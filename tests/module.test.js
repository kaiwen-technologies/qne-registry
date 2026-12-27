// Hostile module sources. Each case starts from a valid module and breaks one thing.
import assert from 'node:assert/strict';
import { rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pngSize, webpSize } from '../validators/images.js';
import { markdownProblems } from '../validators/markdown.js';
import { validateModule } from '../validators/module.js';
import { loadRepository } from '../validators/repo.js';
import { writeZip } from '../scripts/pack.js';
import { STRANGER, addCommunityModule, editJson, makeModule, makeRepository, png, put, tempDir, webp } from './helpers.js';

const manifest = (change) => (dir) => editJson(join(dir, 'manifest.json'), change);
const listing = (change) => (dir) => editJson(join(dir, 'store/listing.json'), change);
const file = (path, content) => (dir) => put(join(dir, path), content);

test('both sample modules are valid and ship no source-only files', () => {
  for (const name of ['counter', 'notes-lite']) {
    const dir = makeModule(tempDir(), name);
    put(join(dir, 'tests/a.test.js'), '');
    const result = validateModule(dir);
    assert.deepEqual(result.problems, []);
    assert.ok(result.files.includes('ui/index.html') && !result.files.includes('tests/a.test.js'));
  }
});

/** @type {Record<string, [(dir: string) => void, RegExp]>} */
const hostile = {
  'oversized image header': [file('store/icon.png', png(1, 1, { width: 60000, height: 60000 })), /60000x60000/],
  'wrong thumbnail size': [file('store/thumbnail.webp', webp(641, 360)), /641x360/],
  'PNG with trailing data': [file('store/icon.png', Buffer.concat([png(512, 512), Buffer.from('x')])), /after the end/],
  'renamed image type': [file('store/thumbnail.webp', png(640, 360)), /not a WebP/],
  'image over the byte limit': [file('store/icon.png', Buffer.alloc(512 * 1024 + 1)), /larger than 524288/],
  'unlisted image': [file('store/extra.webp', webp(1, 1)), /unlisted image/],
  'nine screenshots': [listing((l) => { l.assets.screenshots = Array.from({ length: 9 }, (_, i) => `store/s${i}.webp`); }), /more than 8/],
  'asset outside store': [listing((l) => { l.assets.icon = '../icon.png'; }), /pattern/],
  'asset traversal': [listing((l) => { l.assets.icon = 'store/../icon.png'; }), /asset is missing/],
  'SVG': [file('ui/logo.svg', '<svg/>'), /SVG/],
  'native binary': [file('ui/helper.dll', 'MZ'), /file type/],
  'unknown top level entry': [file('.npmrc', 'x=1'), /unexpected entry/],
  'hidden node_modules': [file('ui/node_modules/x.exe', 'MZ'), /file type/],
  'HTML in Markdown': [file('store/descriptions/en.md', 'Hi <img src=x onerror=alert(1)>'), /raw HTML/],
  'HTML in README': [file('README.md', '<img src=x onerror=alert(1)>'), /README\.md: raw HTML/],
  'script link in CHANGELOG': [file('CHANGELOG.md', '[x](javascript:alert(1))'), /CHANGELOG\.md: links must/],
  'image in packaged ui Markdown': [file('ui/help/a.md', '![x](https://x.io/a.png)'), /ui\/help\/a\.md: images/],
  'script lifecycle hook': [file('package.json', { scripts: { postinstall: 'node steal.js' } }), /postinstall/],
  'nested lifecycle hook': [file('src/package.json', { scripts: { prepare: 'x' } }), /prepare/],
  'insecure link': [listing((l) => { l.links.repository = 'http://example.com'; }), /pattern/],
  'javascript link': [listing((l) => { l.links.issues = 'javascript:alert(1)'; }), /pattern/],
  'missing default description': [listing((l) => { l.defaultLocale = 'tr'; }), /default locale/],
  'missing fallback string': [file('locales/en.json', {}), /lacks module\.name/],
  'missing license file': [(dir) => rmSync(join(dir, 'LICENSE')), /required file is missing: LICENSE/],
  'entrypoint not shipped': [manifest((m) => { m.runtime.entrypoint = 'src/index.html'; }), /entrypoint is not a packaged file/],
  'traversal entrypoint': [manifest((m) => { m.runtime.entrypoint = '../x.html'; }), /safe relative path/],
  'prerelease version': [manifest((m) => { m.version = '1.0.0-beta.1'; }), /plain x\.y\.z/],
  'listing spoofs another publisher': [listing((l) => { l.publisher = 'someone'; }), /differs from the manifest publisher/],
};

for (const [name, [breakIt, expected]] of Object.entries(hostile)) {
  test(`rejects ${name}`, () => {
    const dir = makeModule(tempDir(), 'counter');
    breakIt(dir);
    assert.match(validateModule(dir).problems.join('\n'), expected);
  });
}

test('rejects links inside a module without following them', (t) => {
  const dir = makeModule(tempDir(), 'counter');
  try {
    symlinkSync(tempDir(), join(dir, 'ui/outside'), 'junction');
  } catch {
    return t.skip('links cannot be created here');
  }
  assert.match(validateModule(dir).problems.join('\n'), /symbolic link/);
});

test('the Markdown subset refuses HTML, images and non-https targets', () => {
  const bad = ['<script>1</script>', '<!-- x -->', '<javascript:alert(1)>', '![a](https://x.io/a.png)', '[a](javascript:alert(1))',
    '[a](javascript\\:alert(1))', '[a](&#106;avascript:1)', '[a]( https://x.io)', '[a](//x.io)', '[a]: https://x.io', '[a]:\n x',
    'see http://x.io', 'see www.x.io', 'mailto:a@x.io',
    '_www.evil.example_', '*www.evil.example*', 'a@evil.example', '<1@evil.example>', '<a@localhost>', 'ftp://x.io'];
  for (const text of bad) assert.notDeepEqual(markdownProblems(Buffer.from(text)), [], text);
  assert.deepEqual(markdownProblems(Buffer.from('# T\n\n2 < 3, see [docs](https://www.x.io/a).\n')), []);
});

test('truncated and animated images are rejected', () => {
  assert.throws(() => pngSize(png(4, 4).subarray(0, 40)));
  assert.throws(() => webpSize(webp(4, 4).subarray(0, 24)), /length/);
  const animated = webp(4, 4);
  animated.write('ANMF', 12);
  assert.throws(() => webpSize(animated), /animated/);
});

test('publisher spoofing and namespace grabbing are rejected', () => {
  const root = makeRepository();
  addCommunityModule(root, 'mallory', STRANGER);
  assert.deepEqual(loadRepository(root).problems, []);
  /** @type {[(m: any) => void, RegExp][]} */
  const cases = [
    [(m) => { m.publisher = 'qne-official'; }, /official publishers do not use modules\/community/],
    [(m) => { m.id = 'official.counter'; }, /module id must be mallory\.counter/],
    [(m) => { m.runtime.tier = 'trusted'; }, /trusted tier is reserved/],
  ];
  for (const [change, expected] of cases) {
    const copy = makeRepository();
    const target = addCommunityModule(copy, 'mallory', STRANGER);
    editJson(join(target, 'manifest.json'), change);
    assert.match(loadRepository(copy).problems.join('\n'), expected);
  }
});

test('the ZIP writer refuses traversal and colliding names', () => {
  const data = Buffer.from('x');
  for (const name of ['../evil', 'a/../../evil', '/etc/passwd', 'C:/x', 'a\\b', 'con.txt']) {
    assert.throws(() => writeZip([{ name, data }]), /unsafe/, name);
  }
  assert.throws(() => writeZip([{ name: 'A.js', data }, { name: 'a.js', data }]), /duplicate/);
});
