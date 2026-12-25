// Would clients accept this release? Run it after signing, before publishing.
// node scripts/verify-release.js --site <dir> --app-root <root envelope in the app>
//   (--first | --previous <published catalog envelope>)
// <dir> holds what will be served: catalog.dsse.json, every root since the one
// in the app as <version>.root.dsse.json, and the new packages in artifacts/.
// It needs no key and changes nothing.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { sha256 } from '../validators/vendor.js';
import { Client, Refused } from './client.js';

const ROOT_FILE = /^([1-9]\d{0,15})\.root\.dsse\.json$/;

/**
 * Plays a new installation and, with `previous`, one that is up to date.
 * @param {{ site: string, appRoot: Uint8Array, previous: Uint8Array | null, now?: Date }} input
 */
export function verifyRelease({ site, appRoot, previous, now = new Date() }) {
  const versions = readdirSync(site).flatMap((name) => ROOT_FILE.exec(name)?.[1] ?? []).map(Number).sort((a, b) => a - b);
  const catalogBytes = readFileSync(join(site, 'catalog.dsse.json'));

  const play = (/** @type {Uint8Array | null} */ held) => {
    const client = new Client(appRoot);
    let waiting = held;
    // The catalog it holds was accepted under one of these roots, when it was new.
    const recall = () => {
      if (!waiting) return;
      const { generatedAt } = JSON.parse(Buffer.from(JSON.parse(Buffer.from(waiting).toString()).payload, 'base64').toString());
      try {
        client.updateCatalog(waiting, new Date(generatedAt));
        waiting = null;
      } catch (error) {
        if (!(error instanceof Refused) || error.code !== 'threshold') throw error;
      }
    };
    recall();
    for (const version of versions) {
      if (version <= client.root.version) continue;
      const expected = client.root.version + 1;
      if (version !== expected) throw new Refused('root-version', `${expected}.root.dsse.json is missing`);
      client.updateRoot(readFileSync(join(site, `${version}.root.dsse.json`)));
      recall();
    }
    if (waiting) throw new Refused('threshold', 'no root here accepts the previous catalog');
    return { catalog: client.updateCatalog(catalogBytes, now), root: client.root };
  };

  const { catalog, root } = play(null);
  if (previous) play(previous);

  const releases = new Map(catalog.modules.flatMap((m) => m.releases.map((r) => [`${m.id}-${r.version}.wmod`, r])));
  const artifacts = join(site, 'artifacts');
  const packages = existsSync(artifacts) ? readdirSync(artifacts) : [];
  for (const name of packages) {
    const bytes = readFileSync(join(artifacts, name));
    const release = releases.get(name);
    if (!release || release.sha256 !== sha256(bytes) || release.size !== bytes.length) {
      throw new Refused('package', `${name} does not match the catalog`);
    }
  }
  const known = new Set(previous ? releaseNames(previous) : []);
  for (const name of releases.keys()) {
    if (!known.has(name) && !packages.includes(name)) throw new Refused('package', `${name} is new but not here`);
  }
  return { version: catalog.version, rootVersion: root.version, expiresAt: catalog.expiresAt, packages: packages.length };
}

function releaseNames(envelope) {
  const { modules } = JSON.parse(Buffer.from(JSON.parse(Buffer.from(envelope).toString()).payload, 'base64').toString());
  return modules.flatMap((m) => m.releases.map((r) => `${m.id}-${r.version}.wmod`));
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href) {
  const text = { type: /** @type {const} */ ('string') };
  const parsed = parseArgs({ options: { site: text, 'app-root': text, previous: text, first: { type: 'boolean' } } });
  const values = /** @type {Record<string, any>} */ (parsed.values);
  if (!values.site || !values['app-root'] || Boolean(values.first) === Boolean(values.previous)) {
    throw new Error('required: --site --app-root and either --first or --previous');
  }
  try {
    const result = verifyRelease({
      site: values.site,
      appRoot: readFileSync(values['app-root']),
      previous: values.previous ? readFileSync(values.previous) : null,
    });
    console.log(`clients accept catalog ${result.version} (root ${result.rootVersion}, ${result.packages} new packages, expires ${result.expiresAt})`);
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    console.error(`clients would refuse this release: ${error.message}`);
    process.exitCode = 1;
  }
}
