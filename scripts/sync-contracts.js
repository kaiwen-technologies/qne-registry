// Vendors the module manifest contract from a local qne checkout.
// Usage: node scripts/sync-contracts.js <path-to-qne> [commit-ish]
// Content comes from git objects, never from the working tree.
import { execFileSync } from 'node:child_process';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { VENDOR_DIR, VENDORED_PATHS, sha256 } from '../validators/vendor.js';

const [qne, ref = 'HEAD'] = process.argv.slice(2);
if (!qne) throw new Error('usage: node scripts/sync-contracts.js <path-to-qne> [commit-ish]');
const git = (...args) => execFileSync('git', ['-C', qne, ...args], { maxBuffer: 16 * 1024 * 1024 });

const commit = git('rev-parse', '--verify', `${ref}^{commit}`).toString().trim();
const paths = git('ls-tree', '-r', '--name-only', commit, '--', ...VENDORED_PATHS)
  .toString().split('\n').filter(Boolean);
// Built beside the target, so a failed sync keeps the old copy.
const next = `${VENDOR_DIR}.${process.pid}.tmp`;
/** @type {Record<string, string>} */
const files = {};
for (const path of paths) {
  const bytes = git('show', `${commit}:${path}`);
  mkdirSync(dirname(join(next, path)), { recursive: true });
  writeFileSync(join(next, path), bytes);
  files[path] = sha256(bytes);
}
const pin = { repository: 'kaiwen-technologies/qne', commit, files };
writeFileSync(join(next, 'PIN.json'), `${JSON.stringify(pin, null, 2)}\n`);
rmSync(VENDOR_DIR, { recursive: true, force: true });
renameSync(next, VENDOR_DIR);
console.log(`vendored ${paths.length} files from ${commit}`);
