// The release check agrees with the app, and refuses what clients would.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { cpSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildRelease } from '../scripts/build-release.js';
import { Client, Refused } from '../scripts/client.js';
import { PAYLOAD_TYPES, keyId, pae, rawPublicKey, signEnvelope } from '../scripts/dsse.js';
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
  assert.equal(root((r) => { r.expiresAt = '2098-02-30T00:00:00Z'; }), 'malformed');
  assert.equal(root((r) => { r.expiresAt = '2096-02-29T23:59:59.5Z'; }), 'accept');

  // One key replaced by other bytes, under the id that fits them.
  const withKey = (raw, publicKey = Buffer.from(raw).toString('base64')) => root((r) => {
    delete r.keys[catalogKey.id];
    r.keys[keyId(raw)] = { algorithm: 'ed25519', publicKey };
    r.roles.catalog.keyIds = [keyId(raw)];
  });
  const raw = Buffer.from(catalogKey.entry.publicKey, 'base64');
  assert.equal(withKey(raw), 'accept');
  const point = (first, rest, last) => Buffer.from([first, ...Array(30).fill(rest), last]);
  const unusable = {
    identity: point(1, 0, 0), 'identity, sign set': point(1, 0, 0x80), 'order 4': point(0, 0, 0),
    'order 2': point(0xec, 0xff, 0x7f), 'identity written as p + 1': point(0xee, 0xff, 0x7f),
    'order 8': Buffer.from('c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a', 'hex'),
    'the other order 8': Buffer.from('26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05', 'hex'),
    'not on the curve': point(2, 0, 0),
  };
  for (const [name, value] of Object.entries(unusable)) assert.equal(withKey(value), 'invalid', name);
  // The last two bits before "=" have to be zero.
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const text = catalogKey.entry.publicKey;
  assert.equal(withKey(raw, `${text.slice(0, 42)}${letters[letters.indexOf(text[42]) + 1]}=`), 'invalid');

  assert.equal(code(bytes({ ...good, signatures: [signature, { ...signature, keyid: 5 }] })), 'malformed');
  /** Signs text that JSON.stringify would not write. */
  const written = (type, value, key, from, to) => {
    const changed = JSON.stringify(value).replace(from, to);
    assert.notEqual(changed, JSON.stringify(value));
    return code(bytes(signEnvelope(PAYLOAD_TYPES[type], Buffer.from(changed), key.privateKey)), type);
  };
  assert.equal(written('root', next, rootKey, '"threshold":1', '"threshold":1.0'), 'malformed');
  assert.equal(written('catalog', first.catalog, catalogKey, '"version":1,', '"version":1e0,'), 'malformed');
  assert.equal(written('catalog', first.catalog, catalogKey, /"displayName":"/, '"displayName":"\\ud800'), 'malformed');
  assert.equal(written('catalog', first.catalog, catalogKey, /"displayName":"/, '"displayName":"1.5 \\ud83d\\ude00 '), 'accept');
});

test('a signature with a point of small order does not count', () => {
  const { appRoot, catalogKey, first } = published();
  const payload = bytes(first.catalog);
  // Only the owner of the key can make one: R is the identity and S = H(R, A, M) * a.
  const little = (raw) => BigInt(`0x${Buffer.from(raw).reverse().toString('hex')}`);
  const sha512 = (...parts) => createHash('sha512').update(Buffer.concat(parts)).digest();
  const seed = catalogKey.privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32);
  const half = sha512(seed).subarray(0, 32);
  half[0] &= 248;
  half[31] = (half[31] & 127) | 64;
  const r = Buffer.from([1, ...Array(31).fill(0)]);
  const publicKey = Buffer.from(catalogKey.entry.publicKey, 'base64');
  const message = pae(PAYLOAD_TYPES.catalog, payload);
  const order = 2n ** 252n + 27742317777372353535851937790883648493n;
  const s = (little(sha512(r, publicKey, message)) * little(half)) % order;
  const signature = Buffer.concat([r, Buffer.from(s.toString(16).padStart(64, '0'), 'hex').reverse()]);
  assert.ok(verify(null, message, createPublicKey(catalogKey.privateKey), signature), 'OpenSSL accepts it');
  const envelope = {
    payloadType: PAYLOAD_TYPES.catalog, payload: payload.toString('base64'),
    signatures: [{ keyid: catalogKey.id, sig: signature.toString('base64') }],
  };
  assert.throws(() => new Client(appRoot).updateCatalog(bytes(envelope), NOW), (error) => error instanceof Refused && error.code === 'threshold');
});

test('a signed catalog that the app cannot read is refused', () => {
  const { appRoot, catalogKey, first } = published();
  const code = (change) => {
    const catalog = structuredClone(first.catalog);
    change(catalog);
    try {
      new Client(appRoot).updateCatalog(bytes(signed('catalog', catalog, catalogKey)), NOW);
    } catch (error) {
      if (error instanceof Refused) return error.code;
      throw error;
    }
    return 'accept';
  };
  const release = (change) => code((c) => change(c.modules[0].releases[0], c));
  const revoke = (versions) => code((c) => {
    c.revocations.push({ moduleId: 'official.gone', versions, reason: 'bad', revokedAt: c.generatedAt });
  });
  assert.equal(code(() => {}), 'accept');
  assert.equal(revoke('<2.0.0'), 'accept');
  assert.equal(revoke('all'), 'malformed');
  assert.equal(release((r) => { r.sdkRange = '>=0.1.0 <2.0.0'; }), 'malformed');
  assert.equal(release((r) => { r.coreRange = '1 || 2'; }), 'malformed');
  assert.equal(code((c) => { c.publishers.push(c.publishers[0]); }), 'invalid');
  assert.equal(code((c) => { c.modules.push(c.modules[0]); }), 'invalid');
  assert.equal(code((c) => { c.modules[0].publisher = 'ghost'; }), 'invalid');
  assert.equal(release((r, c) => { c.modules[0].releases.push(r); }), 'invalid');
  assert.equal(release((r) => { r.url = 'https://user@example.com/a'; }), 'malformed');
  const never = '2026-02-30T00:00:00Z';
  for (const change of [
    (c) => { c.generatedAt = never; }, (c) => { c.expiresAt = '2098-04-31T00:00:00Z'; },
    (c) => { c.modules[0].firstPublishedAt = never; }, (c) => { c.modules[0].updatedAt = never; },
    (c) => { c.modules[0].releases[0].publishedAt = never; },
    (c) => { c.revocations.push({ moduleId: 'official.gone', versions: '1', reason: 'bad', revokedAt: never }); },
  ]) assert.equal(code(change), 'malformed', String(change));
});

test('a publication goes on after the root in the app has expired', () => {
  const { rootKey, catalogKey, second, previous } = published();
  const now = later(1);
  // It expired before the previous catalog was made, which the second root accepted.
  const expired = rootDocument(1, rootKey, catalogKey, later(-1).toISOString());
  const appRoot = bytes(signed('root', expired, rootKey));
  const input = { site: second.site, appRoot, previous, now };
  refused('root-expired', input);
  put(join(second.site, '2.root.dsse.json'), signed('root', rootDocument(2, rootKey, catalogKey), rootKey));
  assert.equal(verifyRelease(input).rootVersion, 2);
});

test('a release that is already public cannot change', () => {
  const { second, appRoot, previous, catalogKey } = published();
  const input = { site: second.site, appRoot, previous, now: later(1) };
  for (const [field, value] of [['sha256', '0'.repeat(64)], ['size', 1], ['manifestSha256', '0'.repeat(64)]]) {
    const catalog = structuredClone(second.catalog);
    const old = catalog.modules.flatMap((m) => m.releases).find((r) => r.version !== '9.0.0');
    old[field] = value;
    put(join(second.site, 'catalog.dsse.json'), signed('catalog', catalog, catalogKey));
    refused('package', input);
  }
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
