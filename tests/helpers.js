// Builds throwaway repositories. Images, LICENSE placeholders, publisher records
// and keys are generated here at run time, so none of them is committed.
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { crc32 } from 'node:zlib';
import { ROOT, editJson, makeModule, publisher, put } from './generate.js';

export * from './generate.js';

export const OWNER = 1000;
export const STRANGER = 2000;
const created = [];
after(() => created.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

export function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'qne-registry-'));
  created.push(dir);
  return dir;
}

/** A repository with one official publisher and both sample modules. */
export function makeRepository() {
  const root = tempDir();
  cpSync(join(ROOT, 'policies'), join(root, 'policies'), { recursive: true });
  put(join(root, 'publishers/qne-official.json'), publisher('qne-official', [OWNER]));
  for (const name of ['counter', 'notes-lite']) makeModule(join(root, 'modules/official', name), name);
  return root;
}

/** Turns the official counter into a community module of `publisherId`. */
export function addCommunityModule(root, publisherId, ownerId) {
  const dir = makeModule(join(root, 'modules/community', publisherId, 'counter'), 'counter');
  put(join(root, 'publishers', `${publisherId}.json`), publisher(publisherId, [ownerId]));
  for (const file of ['manifest.json', 'store/listing.json']) {
    editJson(join(dir, file), (v) => {
      v.publisher = publisherId;
      v[file === 'manifest.json' ? 'id' : 'moduleId'] = `${publisherId}.counter`;
    });
  }
  return dir;
}

/** Reads back the stored-only ZIP the packer writes. */
export function readZip(zip) {
  const end = zip.length - 22;
  if (zip.readUInt32LE(end) !== 0x06054b50) throw new Error('no end of central directory');
  const entries = new Map();
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    const local = zip.readUInt32LE(at + 42);
    const data = zip.subarray(local + 30 + nameLength, local + 30 + nameLength + size);
    if (crc32(data) !== zip.readUInt32LE(at + 16)) throw new Error(`bad checksum: ${name}`);
    entries.set(name, data);
    at += 46 + nameLength;
  }
  return entries;
}
