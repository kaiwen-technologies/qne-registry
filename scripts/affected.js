// Which modules a change touches. Usage: node scripts/affected.js <base-dir> <head-dir>
import { lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { moduleDirs } from '../validators/repo.js';
import { listFiles } from '../validators/tree.js';
import { sha256 } from '../validators/vendor.js';

const SHARED = /^((schemas|validators|scripts|vendor|policies|\.github)\/|(package\.json|pnpm-lock\.yaml|jsconfig\.json|\.gitattributes)$)/;

/**
 * @param {string[]} changed repository paths
 * @param {string[]} modules module directories that exist after the change
 */
export function affectedModules(changed, modules) {
  if (changed.some((path) => SHARED.test(path))) return { all: true, modules };
  const publishers = changed.flatMap((p) => /^publishers\/([^/]+)\.json$/.exec(p)?.[1] ?? []);
  return {
    all: false,
    modules: modules.filter((dir) => changed.some((p) => p.startsWith(`${dir}/`))
      || publishers.some((id) => dir.startsWith(`modules/community/${id}/`) || dir.startsWith('modules/official/'))),
  };
}

/** Paths that differ between two checkouts, and anything in head that is not a plain file. */
export function changedPaths(base, head) {
  const hashes = (root) => {
    const listed = listFiles(root);
    return { problems: listed.problems, map: new Map(listed.files.map((f) => [f.path, sha256(readFileSync(join(root, f.path)))])) };
  };
  const before = hashes(base);
  const after = hashes(head);
  const changed = [...new Set([...before.map.keys(), ...after.map.keys()])]
    .filter((path) => before.map.get(path) !== after.map.get(path)).sort();
  // The root node_modules is skipped above, so a committed one would be invisible.
  if (lstatSync(join(head, 'node_modules'), { throwIfNoEntry: false })) {
    after.problems.push('node_modules must not be committed');
  }
  return { changed, problems: after.problems };
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href) {
  const [base, head] = process.argv.slice(2);
  console.log(JSON.stringify(affectedModules(changedPaths(base, head).changed, moduleDirs(head))));
}
