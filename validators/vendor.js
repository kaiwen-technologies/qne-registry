import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listFiles } from './tree.js';

export const VENDOR_DIR = fileURLToPath(new URL('../vendor/qne', import.meta.url));
export const VENDORED_PATHS = ['schemas/module-manifest.v1.schema.json', 'fixtures/manifests', 'fixtures/trust'];

/** @param {string | Uint8Array} bytes */
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * Detects edits to vendored files that did not go through the sync script.
 * It cannot prove the pin matches qne: CI has no access to that repository.
 * @returns {string[]} problems
 */
export function verifyVendor(dir = VENDOR_DIR) {
  if (!existsSync(join(dir, 'PIN.json'))) return ['vendor/qne/PIN.json is missing'];
  const pin = JSON.parse(readFileSync(join(dir, 'PIN.json'), 'utf8'));
  const problems = [];
  if (!/^[0-9a-f]{40}$/.test(pin.commit)) problems.push('vendor pin has no full commit id');
  const present = new Set(listFiles(dir).files.map((f) => f.path));
  present.delete('PIN.json');
  for (const [path, digest] of Object.entries(pin.files)) {
    if (!present.delete(path)) problems.push(`vendored file is missing: ${path}`);
    else if (sha256(readFileSync(join(dir, path))) !== digest) {
      problems.push(`vendored file was modified: ${path}`);
    }
  }
  for (const path of present) problems.push(`unpinned file in vendor/qne: ${path}`);
  return problems;
}
