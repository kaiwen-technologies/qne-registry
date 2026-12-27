// Header and container checks only. Pixel data is not decoded.

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** @param {Buffer} b @returns {{ width: number, height: number }} */
export function pngSize(b) {
  if (b.length < 45 || !b.subarray(0, 8).equals(PNG)) throw new Error('not a PNG file');
  let offset = 8;
  let size = { width: 0, height: 0 };
  while (offset + 12 <= b.length) {
    const length = b.readUInt32BE(offset);
    const type = b.toString('latin1', offset + 4, offset + 8);
    if (offset + 12 + length > b.length) throw new Error('PNG chunk is truncated');
    if (offset === 8) {
      if (type !== 'IHDR' || length !== 13) throw new Error('PNG does not start with IHDR');
      size = { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    } else if (type === 'IHDR') throw new Error('PNG has two headers');
    if (type === 'acTL') throw new Error('animated PNG is not allowed');
    offset += 12 + length;
    if (type === 'IEND') {
      if (offset !== b.length) throw new Error('data after the end of the PNG');
      return size;
    }
  }
  throw new Error('PNG has no end chunk');
}

/** @param {Buffer} b @returns {{ width: number, height: number }} */
export function webpSize(b) {
  if (b.length < 20 || b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP') {
    throw new Error('not a WebP file');
  }
  if (b.readUInt32LE(4) + 8 !== b.length) throw new Error('WebP length does not match the file');
  let offset = 12;
  let canvas;
  let image;
  while (offset + 8 <= b.length) {
    const type = b.toString('latin1', offset, offset + 4);
    const length = b.readUInt32LE(offset + 4);
    const data = b.subarray(offset + 8, offset + 8 + length);
    if (data.length !== length) throw new Error('WebP chunk is truncated');
    if (type === 'ANIM' || type === 'ANMF') throw new Error('animated WebP is not allowed');
    if (type === 'VP8X') {
      if (offset !== 12 || length !== 10) throw new Error('bad WebP extended header');
      canvas = { width: data.readUIntLE(4, 3) + 1, height: data.readUIntLE(7, 3) + 1 };
    } else if (type === 'VP8 ' || type === 'VP8L') {
      if (image) throw new Error('WebP has two images');
      image = type === 'VP8 ' ? lossy(data) : lossless(data);
    }
    offset += 8 + length + (length % 2);
  }
  if (!image) throw new Error('WebP has no image data');
  if (canvas && (canvas.width !== image.width || canvas.height !== image.height)) {
    throw new Error('WebP canvas and image dimensions differ');
  }
  return image;
}

function lossy(d) {
  if (d.length < 10 || (d[0] & 1) !== 0 || d.readUIntBE(3, 3) !== 0x9d012a) {
    throw new Error('bad WebP frame header');
  }
  return { width: d.readUInt16LE(6) & 0x3fff, height: d.readUInt16LE(8) & 0x3fff };
}

function lossless(d) {
  if (d.length < 5 || d[0] !== 0x2f) throw new Error('bad WebP lossless header');
  const bits = d.readUInt32LE(1);
  return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
}
