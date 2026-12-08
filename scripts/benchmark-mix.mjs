// Reproducible CPU benchmark; no native audio, device, network, or app storage.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { performance } from 'node:perf_hooks';

const source = 'services/mix/mixTimeline.ts';
const load = async (code) => import('data:text/javascript;base64,' +
  Buffer.from(stripTypeScriptTypes(code)).toString('base64'));
const current = await load(readFileSync(source, 'utf8'));
const baseline = process.argv[2] ? await load(execFileSync('git', ['show', process.argv[2] + ':' + source], { encoding: 'utf8' })) : null;
const tracks = [{ spotifyId: 'source', duration_ms: 60000 }];
const round = (api, count, singleLane) => {
  let clips = Array.from({ length: 192 }, (_, i) => ({
    id: 'c' + i, trackId: 'source', sourceStartMs: 0, sourceEndMs: 1000, volume: 1, lane: singleLane ? 0 : i % 8,
  }));
  let seed = 173;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed >>> 8; };
  const times = [];
  const start = performance.now();
  for (let i = 0; i < count; i++) {
    const clip = clips[random() % clips.length];
    const before = performance.now();
    const lane = singleLane ? 0 : random() % 8;
    const position = random() % 600000;
    clips = api.placeMixClip(clips, clip.id, lane, position);
    api.validateMixClips(clips, tracks);
    times.push(performance.now() - before);
  }
  const elapsed = performance.now() - start;
  times.sort((a,b) => a-b);
  return { elapsedMs: +elapsed.toFixed(2), p95Ms: +times[Math.ceil(count*.95)-1].toFixed(4) };
};
for (const singleLane of [false, true]) {
  const names = baseline ? [['baseline', baseline], ['current', current]] : [['current', current]];
  for (const [, api] of names) round(api, 1000, singleLane);
  const results = {};
  for (let i = 0; i < 3; i++) {
    for (const [name, api] of i % 2 ? [...names].reverse() : names) {
      (results[name] ??= []).push(round(api, 10000, singleLane));
    }
  }
  for (const [name, runs] of Object.entries(results)) {
    const median = key => runs.map(run => run[key]).sort((a,b) => a-b)[1];
    console.log(JSON.stringify({ name, lanes: singleLane ? 1 : 8, clips: 192, operationsPerRun: 10000, runs, medianElapsedMs: median('elapsedMs'), medianP95Ms: median('p95Ms') }));
  }
}
