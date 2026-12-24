// Deterministic .wmod writer: a ZIP with stored (uncompressed) entries, sorted
// by name, with a fixed timestamp and no platform attributes. Not compressing
// keeps the bytes independent of the zlib version.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { isSafeRelativePath } from '../validators/tree.js';

const DOS_DATE = 0x0021; // 1980-01-01

/** @param {{ name: string, data: Buffer }[]} entries */
export function writeZip(entries) {
  const names = new Set();
  for (const { name } of entries) {
    if (!isSafeRelativePath(name)) throw new Error(`unsafe entry name: ${JSON.stringify(name)}`);
    if (names.has(name.toLowerCase())) throw new Error(`duplicate entry: ${name}`);
    names.add(name.toLowerCase());
  }
  const local = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of [...entries].sort((a, b) => Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)))) {
    const nameBytes = Buffer.from(name);
    // version, flags, method, time, date, crc, sizes, name and extra length
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(DOS_DATE, 8);
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(data.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(nameBytes.length, 22);

    const header = Buffer.alloc(4);
    header.writeUInt32LE(0x04034b50);
    local.push(header, common, nameBytes, data);

    const record = Buffer.alloc(6);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(20, 4);
    const tail = Buffer.alloc(14); // comment, disk, attributes, local header offset
    tail.writeUInt32LE(offset, 10);
    central.push(record, common, tail, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

/** @param {string} dir @param {string[]} files packaged paths from `validateModule` */
export function packModule(dir, files) {
  if (!files.includes('manifest.json')) throw new Error('manifest.json is missing');
  return writeZip(files.map((name) => ({ name, data: readFileSync(join(dir, name)) })));
}
