import assert from 'node:assert/strict';
import { appendFileSync, cpSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { validateManifest } from '../validators/manifest.js';
import { isRange, isVersion } from '../validators/semver.js';
import { isSafeRelativePath } from '../validators/tree.js';
import { VENDOR_DIR, verifyVendor } from '../validators/vendor.js';
import { put, tempDir } from './helpers.js';

const fixtures = join(VENDOR_DIR, 'fixtures/manifests');

test('the vendored contract matches its pin', () => assert.deepEqual(verifyVendor(), []));

test('editing, removing or adding a vendored file is detected', () => {
  for (const tamper of [
    (dir) => appendFileSync(join(dir, 'schemas/module-manifest.v1.schema.json'), ' '),
    (dir) => rmSync(join(dir, 'fixtures/manifests/valid/full.json')),
    (dir) => put(join(dir, 'fixtures/manifests/valid/extra.json'), '{}'),
  ]) {
    const dir = tempDir();
    cpSync(VENDOR_DIR, dir, { recursive: true });
    tamper(dir);
    assert.equal(verifyVendor(dir).length, 1);
  }
});

for (const [folder, stage] of [['valid', 'ok'], ['invalid-schema', 'schema'], ['invalid-semantic', 'semantic']]) {
  test(`shared ${folder} manifests end at stage "${stage}"`, () => {
    const names = readdirSync(join(fixtures, folder));
    assert.ok(names.length > 0);
    for (const name of names) {
      const result = validateManifest(readFileSync(join(fixtures, folder, name)));
      assert.equal(result.stage, stage, `${name}: ${result.problems.join('; ')}`);
    }
  });
}

test('manifests that serde_json reads differently from JSON.parse are rejected', () => {
  const text = readFileSync(join(fixtures, 'valid/minimal.json'), 'utf8');
  const bad = [
    text.replace('"publisher"', '"publisher": "other", "publisher"'),
    text.replace('"publisher"', '"publisher": "other", "publi\\u0073her"'),
    `\uFEFF${text}`,
    text.replace('"version": "1.0.0"', '"version": "1.0.0-01"'),
    text.replace('"^0.1"', '"^0.1 <1"'),
    text.replace('"schemaVersion": 1', '"schemaVersion": 1.0'),
  ];
  for (const variant of bad) assert.notEqual(validateManifest(Buffer.from(variant)).stage, 'ok');
  assert.notEqual(validateManifest(Buffer.from([0x7b, 0xff, 0x7d])).stage, 'ok');
});

test('the catalog describes permissions exactly like the manifest contract', () => {
  const load = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
  const release = load('../schemas/catalog.v1.schema.json').properties.modules.items.properties.releases.items;
  assert.deepEqual(release.properties.permissions, load('../vendor/qne/schemas/module-manifest.v1.schema.json').properties.permissions);
});

test('ranges are limited to what Rust semver parses the same way', () => {
  for (const ok of ['^1.0', '1', '>=0.1.0, <0.2.0', '=1.2.3', '~1.2.3-rc.1', '>= 1.0 , < 2']) assert.ok(isRange(ok), ok);
  const rejected = ['', '1.0 2.0', '>=1 <2', '^1 || ^2', '1.0.0 - 2.0.0', '1.x', '1.*', '*', 'v1.0',
    '01.0', '1,', '^1.0.0+build', '1.0-alpha', '>=\t1', '99999999999999999999'];
  for (const bad of rejected) assert.ok(!isRange(bad), bad);
  assert.ok(isVersion('1.0.0-alpha.1+x'));
  assert.ok(!isVersion('1.0.0-a..b'));
});

test('unsafe paths are rejected like in qne-core', () => {
  for (const bad of ['', '/a', 'a//b', '../a', 'a/../b', './a', 'a\\b', 'c:/a', 'a/', 'nul', 'x/COM1.js', 'a.', 'a b', 'a\0b']) {
    assert.ok(!isSafeRelativePath(bad), bad);
  }
  assert.ok(isSafeRelativePath('ui/index.html'));
});
