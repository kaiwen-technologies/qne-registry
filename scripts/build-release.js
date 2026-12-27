// Packs every releasable module and writes the unsigned catalog. Holds no key.
// node scripts/build-release.js --revision <sha> --url-base <https url> --out <dir>
//   (--first | --previous <catalog envelope> --root <root envelope>) [--expires-days 14]
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { parseStrictJson } from '../validators/json.js';
import { loadRepository, printable } from '../validators/repo.js';
import { sha256 } from '../validators/vendor.js';
import { packageSbom, provenance } from './attest.js';
import { assertCatalog, buildCatalog, releaseMetadata } from './catalog.js';
import { verifyEnvelope } from './dsse.js';
import { readEntries, writeZip } from './pack.js';

/**
 * Writes catalog.json, the new packages in artifacts/, one SBOM for each in sbom/, and provenance.json.
 * `out` appears only when everything succeeded.
 * @param {{ root: string, out: string, previous: any, revision: string, urlBase: string, now?: Date, expiresDays?: number }} input
 */
export function buildRelease({ root, out, previous, revision, urlBase, now = new Date(), expiresDays }) {
  if (existsSync(out)) throw new Error('output directory already exists');
  if (previous) assertCatalog(previous, 'previous catalog');
  const repo = loadRepository(root);
  if (repo.problems.length) throw new Error(`repository is invalid:\n${repo.problems.map(printable).join('\n')}`);
  const temp = `${out}.${process.pid}.tmp`;
  try {
    for (const dir of ['artifacts', 'sbom']) mkdirSync(join(temp, dir), { recursive: true });
    const candidates = [];
    const subjects = [];
    for (const { dir, manifest, listing, files } of repo.modules) {
      if (dir.startsWith('modules/community/') && !repo.policy.communityPublishing) continue;
      // Read once, so that the package and its SBOM describe the same bytes.
      const entries = readEntries(join(root, dir), files);
      const manifestBytes = /** @type {{ data: Buffer }} */ (entries.find((e) => e.name === 'manifest.json')).data;
      const wmod = writeZip(entries);
      const release = releaseMetadata({
        manifest, manifestBytes, wmod, urlBase,
        publishedAt: now.toISOString(), sourceRevision: revision,
      });
      // Only new releases are uploaded and signed against.
      const known = previous?.modules.find((m) => m.id === manifest.id)?.releases.some((r) => r.version === manifest.version);
      if (!known) {
        const name = `${manifest.id}-${manifest.version}`;
        writeFileSync(join(temp, 'artifacts', `${name}.wmod`), wmod);
        writeFileSync(join(temp, 'sbom', `${name}.cdx.json`), json(packageSbom({ manifest, entries, wmod, now })));
        subjects.push({ name: `artifacts/${name}.wmod`, bytes: wmod });
      }
      candidates.push({ id: manifest.id, publisher: manifest.publisher, category: listing.category, tags: listing.tags, release });
    }
    const catalog = buildCatalog({
      previous, candidates, now, expiresDays, publishers: repo.publishers,
      officialPublishers: repo.policy.officialPublishers, revocations: repo.revocations,
    });
    const bytes = Buffer.from(json(catalog));
    writeFileSync(join(temp, 'catalog.json'), bytes);
    subjects.push({ name: 'catalog.json', bytes });
    writeFileSync(join(temp, 'provenance.json'), json(provenance({
      subjects, revision, now, parameters: { urlBase, previousCatalogVersion: previous?.version ?? null },
    })));
    renameSync(temp, out);
    return { catalog, digest: sha256(bytes) };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

const json = (value) => `${JSON.stringify(value)}\n`;

/** The previous catalog is only trusted with valid signatures. */
export function readPublished(envelopePath, rootPath) {
  const load = (path) => JSON.parse(readFileSync(path, 'utf8'));
  // The root file is supplied by the operator and is the trust anchor here.
  const root = JSON.parse(Buffer.from(load(rootPath).payload, 'base64').toString('utf8'));
  verifyEnvelope(load(rootPath), root, 'root');
  return parseStrictJson(verifyEnvelope(load(envelopePath), root, 'catalog'), { maxBytes: 16 * 1024 * 1024 });
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href) {
  const names = ['out', 'revision', 'url-base', 'previous', 'root', 'expires-days'];
  const options = Object.fromEntries(names.map((n) => [n, { type: /** @type {const} */ ('string') }]));
  const { values } = parseArgs({ options: { ...options, first: { type: 'boolean' } } });
  const args = /** @type {Record<string, any>} */ (values);
  if (!args.out || !args.revision || !args['url-base']) throw new Error('required: --out --revision --url-base');
  // Silently starting over would reset the catalog version clients rely on.
  if (Boolean(args.first) === Boolean(args.previous && args.root)) throw new Error('pass either --first or both --previous and --root');
  const { catalog, digest } = buildRelease({
    root: fileURLToPath(new URL('..', import.meta.url)),
    out: args.out,
    previous: args.first ? null : readPublished(args.previous, args.root),
    revision: args.revision,
    urlBase: args['url-base'],
    expiresDays: args['expires-days'] ? Number(args['expires-days']) : undefined,
  });
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `catalog_sha256=${digest}\n`);
  console.log(`catalog version ${catalog.version}, ${catalog.modules.length} modules, sha256 ${digest}`);
}
