// validate -> pack -> catalog -> sign -> verify, with keys made for this run.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildRelease, readPublished } from '../scripts/build-release.js';
import { writeAtomic } from '../scripts/atomic.js';
import { buildCatalog } from '../scripts/catalog.js';
import { PAYLOAD_TYPES, keyId, rawPublicKey, signEnvelope, verifyEnvelope } from '../scripts/dsse.js';
import { schemaProblems } from '../validators/schema.js';
import { sha256 } from '../validators/vendor.js';
import { ROOT, STRANGER, addCommunityModule, editJson, makeRepository, put, readZip, tempDir } from './helpers.js';

const REVISION = 'a'.repeat(40);
const URL_BASE = 'https://downloads.example.invalid/m';
const NOW = new Date();
const LATER = new Date(NOW.getTime() + 86_400_000);

function newKey() {
  const { privateKey } = generateKeyPairSync('ed25519');
  const raw = rawPublicKey(privateKey);
  return {
    privateKey,
    id: keyId(raw),
    entry: { algorithm: 'ed25519', publicKey: raw.toString('base64') },
    env: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
  };
}

function rootDocument(rootKey, catalogKey, version = 1) {
  const role = (key) => ({ keyIds: [key.id], threshold: 1 });
  return {
    schemaVersion: 1, version, expiresAt: '2099-01-01T00:00:00Z',
    keys: { [rootKey.id]: rootKey.entry, [catalogKey.id]: catalogKey.entry },
    roles: { root: role(rootKey), catalog: role(catalogKey) },
  };
}

function build(root, previous, now = NOW) {
  const out = join(tempDir(), 'release');
  return { out, ...buildRelease({ root, out, previous, revision: REVISION, urlBase: URL_BASE, now }) };
}

function sign(args, key) {
  return spawnSync(process.execPath, [join(ROOT, 'scripts/sign.js'), ...args], {
    encoding: 'utf8', env: { ...process.env, QNE_SIGNING_KEY: key },
  });
}

test('source to verified signature', () => {
  const [rootKey, catalogKey] = [newKey(), newKey()];
  const repo = makeRepository();
  const first = build(repo, null);
  assert.equal(first.catalog.version, 1);
  assert.deepEqual(first.catalog.modules.map((m) => m.id), ['official.counter', 'official.notes-lite']);
  assert.equal(first.catalog.publishers[0].official, true);

  const root = rootDocument(rootKey, catalogKey);
  assert.deepEqual(schemaProblems('root', root), []);
  const work = tempDir();
  put(join(work, 'root.json'), root);
  /** @type {[string, string, string, ReturnType<typeof newKey>, string[]][]} */
  const signed = [
    ['root', join(work, 'root.json'), sha256(readFileSync(join(work, 'root.json'))), rootKey, []],
    ['catalog', join(first.out, 'catalog.json'), first.digest, catalogKey, ['--artifacts', join(first.out, 'artifacts')]],
  ];
  for (const [type, input, digest, key, extra] of signed) {
    const result = sign(['--type', type, '--in', input, '--sha256', digest, '--out', join(work, `${type}.dsse.json`), ...extra], key.env);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(!result.stdout.includes(key.env));
  }

  // The verifying side: trust the root, then the catalog, then each package.
  const catalog = readPublished(join(work, 'catalog.dsse.json'), join(work, 'root.dsse.json'));
  assert.deepEqual(catalog, first.catalog);
  for (const module of catalog.modules) {
    const [release] = module.releases;
    const wmod = readFileSync(join(first.out, 'artifacts', `${module.id}-${release.version}.wmod`));
    assert.equal(sha256(wmod), release.sha256);
    assert.equal(wmod.length, release.size);
    const entries = readZip(wmod);
    assert.equal(sha256(entries.get('manifest.json')), release.manifestSha256);
    assert.deepEqual([...entries.keys()], [...entries.keys()].sort());
  }

  // Same input, same bytes; an unchanged release keeps its original record.
  const second = build(repo, catalog, LATER);
  assert.equal(second.catalog.version, 2);
  assert.deepEqual(second.catalog.modules, catalog.modules);
  assert.deepEqual(readdirSync(join(second.out, 'artifacts')), []);
  const again = build(repo, null, LATER);
  assert.equal(again.catalog.modules[0].releases[0].sha256, catalog.modules[0].releases[0].sha256);
});

test('published versions are immutable and versions only go up', () => {
  const repo = makeRepository();
  const { catalog } = build(repo, null);
  const main = join(repo, 'modules/official/counter/ui/main.js');
  const version = (v) => editJson(join(repo, 'modules/official/counter/manifest.json'), (m) => { m.version = v; });

  put(main, 'export {};\n');
  assert.throws(() => build(repo, catalog, LATER), /already published with different content/);
  version('0.9.0');
  assert.throws(() => build(repo, catalog, LATER), /not higher/);
  version('1.1.0');
  const next = build(repo, catalog, LATER).catalog;
  assert.deepEqual(next.modules[0].releases.map((r) => r.version), ['1.0.0', '1.1.0']);
  assert.equal(next.modules[0].firstPublishedAt, NOW.toISOString());
  assert.equal(next.modules[0].updatedAt, LATER.toISOString());
  assert.throws(() => build(repo, next, NOW), /clock is behind/);
});

test('removing sources or revocation files never removes published entries', () => {
  const repo = makeRepository();
  put(join(repo, 'revocations/a.json'), { schemaVersion: 1, moduleId: 'official.counter', versions: '*', reason: 'x', revokedAt: '2026-01-01T00:00:00Z' });
  const { catalog } = build(repo, null);
  const next = buildCatalog({ previous: catalog, publishers: new Map(), officialPublishers: ['qne-official'], candidates: [], revocations: [], now: LATER });
  assert.deepEqual([next.modules, next.revocations, next.version], [catalog.modules, catalog.revocations, 2]);
});

test('closed community publishing keeps community modules out of the catalog', () => {
  const repo = makeRepository();
  addCommunityModule(repo, 'alice', STRANGER);
  assert.ok(!build(repo, null).catalog.modules.some((m) => m.id === 'alice.counter'));
  editJson(join(repo, 'policies/publishing.json'), (p) => { p.communityPublishing = true; });
  const { catalog } = build(repo, null);
  assert.equal(catalog.publishers.find((p) => p.id === 'alice').official, false);
});

test('a failed build leaves no output, a failed write leaves the old file', () => {
  const repo = makeRepository();
  put(join(repo, 'modules/official/counter/ui/x.exe'), 'MZ');
  const out = join(tempDir(), 'release');
  assert.throws(() => buildRelease({ root: repo, out, previous: null, revision: REVISION, urlBase: URL_BASE }), /file type/);
  assert.ok(!existsSync(out));
  assert.throws(() => build(makeRepository(), { schemaVersion: 1 }), /previous catalog is invalid/);

  const path = join(tempDir(), 'catalog.json');
  writeAtomic(path, Buffer.from('old'));
  assert.throws(() => writeAtomic(path, /** @type {any} */ ({})));
  assert.equal(readFileSync(path, 'utf8'), 'old');
});

test('signing refuses a wrong digest, a wrong artifact, a bad or missing key', () => {
  const key = newKey();
  const { out, digest } = build(makeRepository(), null);
  const target = join(tempDir(), 'out.json');
  const args = (hash) => ['--type', 'catalog', '--in', join(out, 'catalog.json'), '--sha256', hash, '--out', target,
    '--artifacts', join(out, 'artifacts')];
  const refused = (result, pattern) => { assert.notEqual(result.status, 0); assert.match(result.stderr, pattern); assert.ok(!existsSync(target)); };
  refused(sign(args('0'.repeat(64)), key.env), /expected digest/);
  refused(sign(args(digest), ''), /QNE_SIGNING_KEY is not set/);
  refused(sign(args(digest), 'bm90IGEga2V5'), /cannot be read/);
  const root = rootDocument(key, newKey());
  root.roles.root.threshold = 2;
  const bytes = Buffer.from(JSON.stringify(root));
  put(join(out, 'root.json'), bytes);
  refused(sign(['--type', 'root', '--in', join(out, 'root.json'), '--sha256', sha256(bytes), '--out', target], key.env), /cannot be satisfied/);
  put(join(out, 'artifacts/official.counter-1.0.0.wmod'), 'swapped');
  refused(sign(args(digest), key.env), /artifact does not match/);
});

test('a tampered previous catalog or root is not built upon', () => {
  const [rootKey, catalogKey] = [newKey(), newKey()];
  const { catalog } = build(makeRepository(), null);
  const work = tempDir();
  const [rootPath, catalogPath] = [join(work, 'root.dsse.json'), join(work, 'catalog.dsse.json')];
  const envelope = (type, value, key) => signEnvelope(PAYLOAD_TYPES[type], Buffer.from(JSON.stringify(value)), key.privateKey);
  const swapped = (good, value) => ({ ...good, payload: Buffer.from(JSON.stringify(value)).toString('base64') });
  const root = rootDocument(rootKey, catalogKey);
  const goodRoot = envelope('root', root, rootKey);
  const goodCatalog = envelope('catalog', catalog, catalogKey);
  put(rootPath, goodRoot);
  put(catalogPath, goodCatalog);
  assert.equal(readPublished(catalogPath, rootPath).version, 1);

  put(catalogPath, swapped(goodCatalog, { ...catalog, version: 9 }));
  assert.throws(() => readPublished(catalogPath, rootPath), /catalog: 0 valid signatures/);
  put(catalogPath, goodCatalog);
  put(rootPath, swapped(goodRoot, { ...root, version: 2 }));
  assert.throws(() => readPublished(catalogPath, rootPath), /root: 0 valid signatures/);
});

test('a release cannot change publisher or manifest hash', () => {
  const { catalog } = build(makeRepository(), null);
  const [module] = catalog.modules;
  const publishers = new Map(['qne-official', 'qne-other'].map((id) => [id, { publisherId: id, displayName: id }]));
  const next = (publisher, release) => buildCatalog({
    previous: catalog, publishers, officialPublishers: [...publishers.keys()], revocations: [], now: LATER,
    candidates: [{ id: module.id, publisher, category: module.category, tags: module.tags, release }],
  });
  const [release] = module.releases;
  assert.equal(next('qne-official', release).version, 2);
  assert.throws(() => next('qne-other', release), /cannot change publisher/);
  assert.throws(() => next('qne-official', { ...release, manifestSha256: '0'.repeat(64) }), /different content/);
});

test('the catalog refuses a publisher posing as official', () => {
  const repo = makeRepository();
  addCommunityModule(repo, 'alice', STRANGER);
  editJson(join(repo, 'policies/publishing.json'), (p) => { p.communityPublishing = true; });
  const { catalog } = build(repo, null);
  const publishers = new Map([['alice', { publisherId: 'alice', displayName: 'Qne-0fficial' }]]);
  assert.throws(() => buildCatalog({
    previous: catalog, publishers, officialPublishers: ['qne-official'], candidates: [], revocations: [], now: LATER,
  }), /too close to an official publisher/);
});

test('signing refuses expired metadata and a wrong artifact size', () => {
  const key = newKey();
  const { out, catalog } = build(makeRepository(), null);
  const target = join(tempDir(), 'out.json');
  const attempt = (change, pattern) => {
    const value = structuredClone(catalog);
    change(value);
    const bytes = Buffer.from(JSON.stringify(value));
    const input = join(tempDir(), 'catalog.json');
    put(input, bytes);
    const result = sign(['--type', 'catalog', '--in', input, '--sha256', sha256(bytes), '--out', target,
      '--artifacts', join(out, 'artifacts')], key.env);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, pattern);
    assert.ok(!existsSync(target));
  };
  attempt((c) => { c.expiresAt = '2000-01-01T00:00:00Z'; }, /already expired/);
  attempt((c) => { c.modules[0].releases[0].size += 1; }, /artifact does not match/);
});

test('a key is bound to its id', () => {
  const [rootKey, catalogKey, other] = [newKey(), newKey(), newKey()];
  const root = rootDocument(rootKey, catalogKey);
  root.keys[catalogKey.id] = other.entry;
  const envelope = signEnvelope(PAYLOAD_TYPES.catalog, Buffer.from('{}'), other.privateKey);
  envelope.signatures[0].keyid = catalogKey.id;
  assert.throws(() => verifyEnvelope(envelope, root, 'catalog'), /0 valid signatures/);
});

test('the signer needs nothing but Node built-ins', () => {
  for (const file of ['sign.js', 'dsse.js', 'atomic.js']) {
    for (const [, from] of readFileSync(join(ROOT, 'scripts', file), 'utf8').matchAll(/from '([^']+)'/g)) {
      assert.match(from, /^(node:|\.\/(dsse|atomic)\.js$)/, `${file} imports ${from}`);
    }
  }
});

test('the interoperability set can be produced', () => {
  const out = join(tempDir(), 'set');
  const result = spawnSync(process.execPath, [join(ROOT, 'tests/make-interop.js'), out], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const catalog = readPublished(join(out, 'catalog.dsse.json'), join(out, 'root.dsse.json'));
  for (const module of catalog.modules) {
    assert.equal(sha256(readFileSync(join(out, `${module.id}-1.0.0.wmod`))), module.releases[0].sha256);
  }
});

test('verification needs the threshold of distinct role keys over the exact bytes', () => {
  const [rootKey, catalogKey, other] = [newKey(), newKey(), newKey()];
  const root = rootDocument(rootKey, catalogKey);
  const payload = Buffer.from('{"a":1}');
  const good = signEnvelope(PAYLOAD_TYPES.catalog, payload, catalogKey.privateKey);
  assert.deepEqual(verifyEnvelope(good, root, 'catalog'), payload);
  const bad = [
    signEnvelope(PAYLOAD_TYPES.catalog, payload, other.privateKey),
    signEnvelope(PAYLOAD_TYPES.catalog, payload, rootKey.privateKey),
    { ...good, payload: Buffer.from('{"a":2}').toString('base64') },
    { ...good, payloadType: PAYLOAD_TYPES.root },
  ];
  for (const envelope of bad) assert.throws(() => verifyEnvelope(envelope, root, 'catalog'));
  const two = { ...root, roles: { ...root.roles, catalog: { keyIds: [catalogKey.id, other.id], threshold: 2 } } };
  two.keys = { ...root.keys, [other.id]: other.entry };
  const repeated = { ...good, signatures: [...good.signatures, ...good.signatures] };
  assert.throws(() => verifyEnvelope(repeated, two, 'catalog'), /1 valid signatures, 2 needed/);
  verifyEnvelope(signEnvelope(PAYLOAD_TYPES.catalog, payload, other.privateKey, good), two, 'catalog');
});
