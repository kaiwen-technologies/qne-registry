// Writes signed metadata and packages for the sample modules, for checking an
// independent client. Keys are made for this run and never written anywhere.
// Usage: node tests/make-interop.js <new-or-empty-directory>
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { writeAtomic } from '../scripts/atomic.js';
import { buildRelease } from '../scripts/build-release.js';
import { keyId, rawPublicKey } from '../scripts/dsse.js';
import { sha256 } from '../validators/vendor.js';
import { ROOT, makeModule, publisher, put } from './generate.js';

const [target] = process.argv.slice(2);
if (!target) throw new Error('usage: node tests/make-interop.js <directory>');
const out = resolve(target);
if (existsSync(out) && readdirSync(out).length) throw new Error('the output directory is not empty');
mkdirSync(out, { recursive: true });

const newKey = () => {
  const { privateKey } = generateKeyPairSync('ed25519');
  const raw = rawPublicKey(privateKey);
  return {
    id: keyId(raw),
    entry: { algorithm: 'ed25519', publicKey: raw.toString('base64') },
    env: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
  };
};

const work = mkdtempSync(join(tmpdir(), 'qne-interop-'));
try {
  const repo = join(work, 'repo');
  cpSync(join(ROOT, 'policies'), join(repo, 'policies'), { recursive: true });
  put(join(repo, 'publishers/qne-official.json'), publisher('qne-official', [1]));
  for (const name of ['counter', 'notes-lite']) makeModule(join(repo, 'modules/official', name), name);
  const release = join(work, 'release');
  buildRelease({ root: repo, out: release, previous: null, revision: '0'.repeat(40), urlBase: 'https://downloads.example.invalid' });

  const [rootKey, catalogKey] = [newKey(), newKey()];
  const role = (key) => ({ keyIds: [key.id], threshold: 1 });
  put(join(work, 'root.json'), {
    schemaVersion: 1, version: 1, expiresAt: new Date(Date.now() + 365 * 86_400_000).toISOString(),
    keys: { [rootKey.id]: rootKey.entry, [catalogKey.id]: catalogKey.entry },
    roles: { root: role(rootKey), catalog: role(catalogKey) },
  });
  for (const [type, input, key] of /** @type {const} */ ([
    ['root', join(work, 'root.json'), rootKey], ['catalog', join(release, 'catalog.json'), catalogKey],
  ])) {
    execFileSync(process.execPath, [join(ROOT, 'scripts/sign.js'), '--type', type, '--in', input,
      '--sha256', sha256(readFileSync(input)), '--out', join(out, `${type}.dsse.json`)],
    { env: { ...process.env, QNE_SIGNING_KEY: key.env }, stdio: ['ignore', 'ignore', 'inherit'] });
  }
  for (const name of readdirSync(join(release, 'artifacts'))) copyFileSync(join(release, 'artifacts', name), join(out, name));
  // The exact signed bytes, to compare with the decoded payloads.
  writeAtomic(join(out, 'root.json'), readFileSync(join(work, 'root.json')));
  writeAtomic(join(out, 'catalog.json'), readFileSync(join(release, 'catalog.json')));
  console.log(readdirSync(out).sort().join('\n'));
} finally {
  rmSync(work, { recursive: true, force: true });
}
