import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire(import.meta.url);

test('patched decoder works with the CommonJS router parser', () => {
  const query = require('query-string');
  assert.equal(query.parse('q=a%20b').q, 'a b');
  assert.equal(query.parse('q=%E0%A4%A').q, '%E0%A4%A');
  assert.equal(query.stringify({ q: 'a b' }), 'q=a%20b');
  assert.equal(Object.getPrototypeOf(query.parse('__proto__=ignored')), null);
});

test('the updated Metro image-size default import accepts existing PNG assets', () => {
  const { default: imageSize } = require('image-size');
  const result = imageSize(readFileSync(new URL('../../assets/images/app-icon/openfy-light.png', import.meta.url)));
  assert.equal(result.width, 1024);
  assert.equal(result.height, 1024);
});

test('updated build dependencies retain UUID, glob, minimatch and XML APIs', () => {
  const { v4, validate } = require('uuid');
  assert.equal(validate(v4()), true);
  const expoRequire = createRequire(require.resolve('expo/package.json'));
  const cliRequire = createRequire(expoRequire.resolve('@expo/cli/package.json'));
  const { globSync } = cliRequire('glob');
  assert.ok(globSync('package.json').includes('package.json'));
  const globRequire = createRequire(cliRequire.resolve('glob'));
  const { minimatch } = globRequire('minimatch');
  assert.equal(minimatch('package.json', '*.json'), true);
  const plist = cliRequire('@expo/plist').default;
  const built = plist.build({ Name: 'Openfy', Enabled: true });
  assert.deepEqual({ ...plist.parse(built) }, { Name: 'Openfy', Enabled: true });
});
