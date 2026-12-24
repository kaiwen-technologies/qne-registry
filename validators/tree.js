// Walking and path safety. Symbolic links are never followed.
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/** Same rule as `is_safe_relative_path` in qne-core. */
export function isSafeRelativePath(path) {
  return typeof path === 'string' && path.length > 0 && path.length <= 240
    && path.split('/').every((part) => part.length > 0 && !part.endsWith('.')
      && /^[A-Za-z0-9._-]+$/.test(part) && !RESERVED.test(part.split('.')[0]));
}

/** Skipped at the root only: deeper down they would be a way to hide files. */
const SKIP = new Set(['.git', 'node_modules']);

/**
 * @param {string} root
 * @param {{ maxEntries?: number, skip?: Set<string> }} [options]
 * @returns {{ files: { path: string, size: number }[], problems: string[] }}
 */
export function listFiles(root, { maxEntries = 20000, skip = SKIP } = {}) {
  /** @type {{ path: string, size: number }[]} */
  const files = [];
  /** @type {string[]} */
  const problems = [];
  let entries = 0;
  const folded = new Set();
  const walk = (dir, prefix) => {
    for (const name of readdirSync(dir).sort()) {
      if (prefix === '' && skip.has(name)) continue;
      if (++entries > maxEntries) return;
      const path = prefix + name;
      const stat = lstatSync(join(dir, name));
      if (folded.has(path.toLowerCase())) problems.push(`names differ only in case: ${path}`);
      folded.add(path.toLowerCase());
      if (stat.isSymbolicLink()) problems.push(`symbolic link is not allowed: ${path}`);
      else if (stat.isDirectory()) walk(join(dir, name), `${path}/`);
      else if (stat.isFile()) files.push({ path, size: stat.size });
      else problems.push(`not a regular file: ${path}`);
    }
  };
  walk(root, '');
  if (entries > maxEntries) problems.push(`more than ${maxEntries} entries`);
  return { files, problems };
}
