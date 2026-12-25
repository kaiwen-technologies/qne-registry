// The release check agrees with the app, and refuses what clients would.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { cpSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildRelease } from '../scripts/build-release.js';
import { Client, Refused } from '../scripts/client.js';
import { PAYLOAD_TYPES, keyId, rawPublicKey, signEnvelope } from '../scripts/dsse.js';
import { verifyRelease } from '../scripts/verify-release.js';
import { VENDOR_DIR } from '../validators/vendor.js';
import { ROOT, editJson, makeRepository, put, tempDir } from './helpers.js';

const NOW = new Date();
const DAY = 86_400_000;
const later = (days) => new Date(NOW.getTime() + days * DAY);
const bytes = (value) => Buffer.from(JSON.stringify(value));

test('the shared trust vectors end like in the app', () => {
  const { cases } = JSON.parse(readFileSync(join(VENDOR_DIR, 'fixtures/trust/vectors.json'), 'utf8'));
  assert.ok(cases.length >= 23);
  for (const { name, now, trustedRoot, steps, expect } of cases) {
    const client = new Client(bytes(trustedRoot));
    let outcome = 'accept';
    steps.forEach(({ kind, envelope }, index) => {
      try {
        if (kind === 'root') client.updateRoot(bytes(envelope));
        else client.updateCatalog(bytes(envelope), new Date(now));
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        assert.equal(index, steps.length - 1, `${name}: early ${error.message}`);
        outcome = error.code;
      }
    });
    assert.equal(outcome, expect, name);
  }
});

function newKey() {
  const { privateKey } = generateKeyPairSync('ed25519');
  const raw = rawPublicKey(privateKey);
  return { privateKey, id: keyId(raw), entry: { algorithm: 'ed25519', publicKey: raw.toString('base64') } };
}

const signed = (type, value, ...keys) => keys.reduce(
  (envelope, key) => signEnvelope(PAYLOAD_TYPES[type], bytes(value), key.privateKey, envelope),
  /** @type {any} */ (undefined),
);

function rootDocument(version, rootKey, catalogKey, expiresAt = '2099-01-01T00:00:00Z') {
  return {
    schemaVersion: 1, version, expiresAt,
    keys: { [rootKey.id]: rootKey.entry, [catalogKey.id]: catalogKey.entry },
    roles: { root: { keyIds: [rootKey.id], threshold: 1 }, catalog: { keyIds: [catalogKey.id], threshold: 1 } },
  };
}

/** Two releases, the second with a new version of one module. */
function published() {
  const [rootKey, catalogKey] = [newKey(), newKey()];
  const repository = makeRepository();
  const release = (previous, now) => {
    const out = join(tempDir(), 'release');
    const { catalog } = buildRelease({
      root: repository, out, previous, revision: 'a'.repeat(40), urlBase: 'https://downloads.example.invalid/m', now,
    });
    put(join(out, 'catalog.dsse.json'), signed('catalog', catalog, catalogKey));
    return { site: out, catalog };
  };
  const first = release(null, NOW);
  const [module] = readdirSync(join(repository, 'modules/official'));
  editJson(join(repository, 'modules/official', module, 'manifest.json'), (m) => { m.version = '9.0.0'; });
  put(join(repository, 'modules/official', module, 'CHANGELOG.md'), '# Changelog\n\n## 9.0.0\n\n- Newer.\n');
  const second = release(first.catalog, later(1));
  const read = (site) => readFileSync(join(site, 'catalog.dsse.json'));
  return {
    rootKey, catalogKey, first, second,
    appRoot: bytes(signed('root', rootDocument(1, rootKey, catalogKey), rootKey)),
    previous: read(first.site),
  };
}

const refused = (code, input) => assert.throws(
  () => verifyRelease(input),
  (error) => error instanceof Refused && error.code === code,
);

test('a first release and an update are accepted', () => {
  const { first, second, appRoot, previous } = published();
  assert.equal(verifyRelease({ site: first.site, appRoot, previous: null, now: NOW }).version, 1);
  const result = verifyRelease({ site: second.site, appRoot, previous, now: later(1) });
  assert.deepEqual([result.version, result.rootVersion, result.packages], [2, 1, 1]);
});

test('starting over, expiry and a missing or changed package are refused', () => {
  const { first, second, appRoot, previous, catalogKey } = published();
  const now = later(1);
  const input = { site: second.site, appRoot, previous, now };
  // What `--first` would do after a publication.
  const restarted = { ...second.catalog, version: 1 };
  const site = tempDir();
  cpSync(second.site, site, { recursive: true });
  put(join(site, 'catalog.dsse.json'), signed('catalog', restarted, catalogKey));
  refused('version-reused', { ...input, site });
  refused('catalog-expired', { ...input, now: later(15) });
  refused('threshold', { ...input, previous: bytes(signed('catalog', first.catalog, newKey())) });

  const [name] = readdirSync(join(second.site, 'artifacts'));
  put(join(second.site, 'artifacts', name), 'other bytes');
  refused('package', input);
  rmSync(join(second.site, 'artifacts', name));
  refused('package', input);
});

test('every root since the one in the app has to be there', () => {
  const { rootKey, catalogKey, second, appRoot, previous } = published();
  const now = later(1);
  const { site, catalog } = second;
  const [nextRoot, nextCatalog] = [newKey(), newKey()];
  const input = { site, appRoot, previous, now };
  put(join(site, 'catalog.dsse.json'), signed('catalog', catalog, nextCatalog));
  refused('threshold', input);

  const two = rootDocument(2, nextRoot, catalogKey);
  const three = rootDocument(3, nextRoot, nextCatalog);
  put(join(site, '3.root.dsse.json'), signed('root', three, nextRoot));
  refused('root-version', input);
  put(join(site, '2.root.dsse.json'), signed('root', two, nextRoot));
  refused('threshold', input); // the old key did not agree
  put(join(site, '2.root.dsse.json'), signed('root', two, rootKey, nextRoot));
  assert.equal(verifyRelease(input).rootVersion, 3);

  put(join(site, '4.root.dsse.json'), signed('root', rootDocument(4, nextRoot, nextCatalog, NOW.toISOString()), nextRoot));
  refused('root-expired', input);
});

test('an envelope is read as strictly as in the app', () => {
  const { appRoot, rootKey, catalogKey, first } = published();
  const good = signed('catalog', first.catalog, catalogKey);
  const accepts = (value, type = 'catalog') => {
    const client = new Client(appRoot);
    return type === 'root' ? client.updateRoot(value) : client.updateCatalog(value, NOW);
  };
  const code = (value, type) => {
    try {
      accepts(value, type);
    } catch (error) {
      if (error instanceof Refused) return error.code;
      throw error;
    }
    return 'accept';
  };
  assert.equal(code(bytes(good)), 'accept');
  const [signature] = good.signatures;
  const malformed = [
    { ...good, extra: 1 },
    { ...good, payload: `${good.payload}\n` },
    { ...good, payload: good.payload.replace(/^./, '-') },
    { ...good, signatures: [{ ...signature, sig: signature.sig.slice(4) }] },
    { ...good, signatures: Array(33).fill(signature) },
    null,
    [],
  ];
  for (const value of malformed) assert.equal(code(bytes(value)), 'malformed');
  assert.equal(code(Buffer.from(JSON.stringify(good).replace('{', '{"payload":"",'))), 'malformed');
  assert.equal(code(Buffer.alloc(8 * 1024 * 1024 + 1, ' ')), 'too-large');

  const next = rootDocument(2, rootKey, catalogKey);
  const root = (change) => {
    const value = structuredClone(next);
    change(value);
    return code(bytes(signed('root', value, rootKey)), 'root');
  };
  assert.equal(root(() => {}), 'accept');
  assert.equal(root((r) => { r.roles.catalog.threshold = 2; }), 'invalid');
  assert.equal(root((r) => { r.roles.catalog.keyIds = ['0'.repeat(64)]; }), 'invalid');
  assert.equal(root((r) => { r.keys[catalogKey.id] = newKey().entry; }), 'invalid');
  assert.equal(root((r) => { r.version = 3; }), 'root-version');
});

test('the command says what clients would do', () => {
  const { first, appRoot } = published();
  const rootPath = join(tempDir(), 'root.dsse.json');
  put(rootPath, appRoot);
  const run = (...args) => spawnSync(process.execPath, [join(ROOT, 'scripts/verify-release.js'), ...args], { encoding: 'utf8' });
  const args = ['--site', first.site, '--app-root', rootPath];
  const good = run(...args, '--first');
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /clients accept catalog 1/);
  assert.notEqual(run(...args).status, 0);
  rmSync(join(first.site, 'artifacts'), { recursive: true });
  const bad = run(...args, '--first');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /clients would refuse this release: package/);
});
