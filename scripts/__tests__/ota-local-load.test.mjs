import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { request } from 'node:http';
import { createExpoUpdateServer } from '../temporary-expo-update-server.mjs';

test('local OTA load and request validation using only synthetic assets', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'openfy-load-'));
  let server;
  try {
    await mkdir(path.join(directory, 'assets'));
    await writeFile(path.join(directory, 'assets/bundle.js'), 'synthetic bundle');
    await writeFile(path.join(directory, 'assets/cover.png'), Buffer.alloc(4096, 1));
    const files = { bundle: 'assets/bundle.js', assets: [{ path: 'assets/cover.png', ext: 'png' }] };
    await writeFile(path.join(directory, 'metadata.json'), JSON.stringify({ fileMetadata: { ios: files, android: files } }));
    server = await createExpoUpdateServer({ directory, runtimeVersion: 'test', expoConfig: { name: 'Openfy' } });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    const headers = { 'x-forwarded-host': 'local-test.trycloudflare.com', 'expo-platform': 'ios', 'expo-protocol-version': '1', 'expo-runtime-version': 'test' };
    const cases = [
      ['/health', {}, 200], ['/api/manifest', { headers }, 200],
      ['/api/assets?platform=ios&asset=assets%2Fcover.png', {}, 200],
      ['/api/assets?platform=ios&asset=..%2Fmetadata.json', {}, 400],
      ['/api/manifest', { headers: { ...headers, 'x-forwarded-host': 'invalid.example' } }, 400],
      ['/api/manifest', { headers: { ...headers, 'expo-runtime-version': 'other' } }, 404],
      ['/api/assets?platform=ios&asset=missing.png', {}, 404],
      ['/health', { method: 'POST' }, 405],
    ];
    for (const concurrency of [1, 8, 32, 64]) {
      const count = 256, times = []; let cursor = 0, failures = 0;
      const start = performance.now();
      await Promise.all(Array.from({ length: concurrency }, async () => {
        while (cursor < count) {
          const [url, options, expected] = cases[cursor++ % cases.length];
          const before = performance.now();
          try {
            const response = await fetch(origin + url, { ...options, signal: AbortSignal.timeout(10000) });
            await response.arrayBuffer();
            if (response.status !== expected) failures++;
          } catch { failures++; }
          times.push(performance.now() - before);
        }
      }));
      const elapsed = performance.now() - start;
      times.sort((a,b) => a-b);
      console.log('OTA_LOAD ' + JSON.stringify({ concurrency, requests: count, failures, elapsedMs: Math.round(elapsed), rps: Math.round(count * 1000 / elapsed), p95Ms: +times[Math.ceil(count*.95)-1].toFixed(2) }));
      assert.equal(failures, 0);
    }
    for (const target of ['//[invalid', '/health?' + 'x'.repeat(8192)]) {
      const status = await new Promise((resolve, reject) => {
        const req = request(origin, { path: target }, res => { res.resume(); resolve(res.statusCode); });
        req.on('error', reject); req.end();
      });
      assert.equal(status, 400);
    }
    assert.equal((await fetch(origin + '/health')).status, 200);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
