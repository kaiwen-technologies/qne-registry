// Repository layout, publisher records, namespaces and revocations.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseStrictJson } from './json.js';
import { impersonators } from './names.js';
import { validateModule } from './module.js';
import { schemaProblems } from './schema.js';
import { isRange } from './semver.js';
import { listFiles } from './tree.js';

const PLACEHOLDERS = new Set(['.gitkeep', 'README.md']);

export function loadPolicy(root) {
  return parseStrictJson(readFileSync(join(root, 'policies/publishing.json')));
}

/** Reads `<root>/<folder>/*.json` as records of one schema. */
function loadRecords(root, folder, schema, problems) {
  const records = [];
  const dir = join(root, folder);
  if (!existsSync(dir)) return records;
  const listed = listFiles(dir);
  problems.push(...listed.problems.map((p) => `${folder}: ${p}`));
  for (const { path } of listed.files) {
    if (PLACEHOLDERS.has(path)) continue;
    const name = `${folder}/${path}`;
    if (path.includes('/') || !path.endsWith('.json')) {
      problems.push(`unexpected file: ${name}`);
      continue;
    }
    try {
      const value = parseStrictJson(readFileSync(join(root, name)));
      const invalid = schemaProblems(schema, value);
      if (invalid.length) problems.push(...invalid.map((p) => `${name}: ${p}`));
      else records.push({ file: path.slice(0, -5), value });
    } catch (error) {
      problems.push(`${name}: ${error.message}`);
    }
  }
  return records;
}

export function loadPublishers(root, problems) {
  const publishers = new Map();
  for (const { file, value } of loadRecords(root, 'publishers', 'publisher', problems)) {
    if (file !== value.publisherId) problems.push(`publishers/${file}.json: file name differs from publisherId`);
    else if (file === 'official') problems.push('publisher id "official" is reserved');
    else publishers.set(file, value);
  }
  return publishers;
}

export function loadRevocations(root, problems) {
  return loadRecords(root, 'revocations', 'revocation', problems).map(({ file, value }) => {
    if (value.versions !== '*' && !isRange(value.versions)) {
      problems.push(`revocations/${file}.json: unsupported version range`);
    }
    const { schemaVersion, ...revocation } = value;
    return revocation;
  });
}

/** Module directories, relative to the root: community/<publisher>/<name> and official/<name>. */
export function moduleDirs(root, problems = []) {
  const found = [];
  const children = (path) => {
    const dir = join(root, path);
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true }).filter((e) => !PLACEHOLDERS.has(e.name)).flatMap((e) => {
      if (e.isDirectory()) return [`${path}/${e.name}`];
      problems.push(`unexpected entry: ${path}/${e.name}`);
      return [];
    });
  };
  for (const top of children('modules')) {
    if (top === 'modules/official') found.push(...children(top));
    else if (top === 'modules/community') for (const publisher of children(top)) found.push(...children(publisher));
    else problems.push(`unexpected directory: ${top}`);
  }
  return found.sort();
}

/** Who may publish what. `dir` is as returned by `moduleDirs`. */
export function namespaceProblems(dir, manifest, publishers, policy) {
  const parts = dir.split('/');
  const official = parts[1] === 'official';
  const problems = [];
  if (!publishers.has(manifest.publisher)) problems.push(`no publisher record for ${manifest.publisher}`);
  if (policy.officialPublishers.includes(manifest.publisher) !== official) {
    problems.push(official ? 'modules/official needs an official publisher' : 'official publishers do not use modules/community');
  }
  if (!official && parts[2] !== manifest.publisher) problems.push('publisher differs from its directory');
  // Also reserves "official." and stops two publishers claiming one id.
  const expected = `${official ? 'official' : manifest.publisher}.${parts.at(-1)}`;
  if (manifest.id !== expected) problems.push(`module id must be ${expected}`);
  if (manifest.runtime.tier === 'trusted' && !official) problems.push('the trusted tier is reserved for official publishers');
  return problems;
}

/**
 * @param {string} root
 * @param {{ only?: string[], policy?: any }} [options] limit module validation to `only`; `policy` overrides the one in root
 */
export function loadRepository(root, { only, policy = loadPolicy(root) } = {}) {
  /** @type {string[]} */
  const problems = [];
  const publishers = loadPublishers(root, problems);
  const revocations = loadRevocations(root, problems);
  const names = [...publishers.values()].map((p) => ({ id: p.publisherId, displayName: p.displayName }));
  for (const id of impersonators(names, policy.officialPublishers)) {
    problems.push(`publishers/${id}.json: displayName is too close to an official publisher's`);
  }
  const modules = moduleDirs(root, problems).filter((dir) => !only || only.includes(dir)).map((dir) => {
    const result = validateModule(join(root, dir));
    const found = [...result.problems];
    if (result.manifest && result.listing) found.push(...namespaceProblems(dir, result.manifest, publishers, policy));
    problems.push(...found.map((p) => `${dir}: ${p}`));
    return { dir, ...result };
  });
  return { policy, publishers, revocations, modules, problems };
}

/** Makes hostile file names safe to print: no line breaks or workflow commands. */
export const printable = (text) => String(text).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '?').replaceAll('::', ': :').slice(0, 500);
