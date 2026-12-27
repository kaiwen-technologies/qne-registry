// Signs one metadata file whose digest is already known.
// QNE_SIGNING_KEY=... node scripts/sign.js --type catalog --in catalog.json
//   --sha256 <hex> --out catalog.dsse.json [--artifacts <dir>] [--append]
// --append adds a signature to an existing envelope (thresholds, root rotation).
// Node built-ins only.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { writeAtomic } from './atomic.js';
import { PAYLOAD_TYPES, keyId, loadPrivateKey, signEnvelope } from './dsse.js';

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const options = Object.fromEntries(['type', 'in', 'sha256', 'out', 'artifacts'].map((n) => [n, { type: /** @type {const} */ ('string') }]));
const { values } = parseArgs({ options: { ...options, append: { type: 'boolean' } } });
const { type, in: input, sha256, out, artifacts, append } = /** @type {Record<string, any>} */ (values);
if (!['root', 'catalog'].includes(type) || !input || !sha256 || !out) {
  throw new Error('required: --type root|catalog --in <file> --sha256 <hex> --out <file>');
}
const secret = process.env.QNE_SIGNING_KEY;
if (!secret) throw new Error('QNE_SIGNING_KEY is not set');
delete process.env.QNE_SIGNING_KEY;

const payload = readFileSync(input);
if (digest(payload) !== sha256) throw new Error('input does not match the expected digest');
const document = JSON.parse(payload.toString('utf8'));
if (document.schemaVersion !== 1 || !Number.isSafeInteger(document.version) || document.version < 1) {
  throw new Error('input is not version 1 metadata');
}
if (!(Date.parse(document.expiresAt) > Date.now())) throw new Error('input is already expired');
if (type === 'root') {
  for (const [id, key] of Object.entries(document.keys)) {
    if (keyId(Buffer.from(key.publicKey, 'base64')) !== id) throw new Error(`key id does not match its public key: ${id}`);
  }
  for (const [role, { keyIds, threshold }] of Object.entries(document.roles)) {
    const known = keyIds.every((id) => Object.hasOwn(document.keys, id));
    if (!known || new Set(keyIds).size !== keyIds.length || !(threshold >= 1 && threshold <= keyIds.length)) {
      throw new Error(`role ${role} cannot be satisfied`);
    }
  }
}
if (artifacts) {
  const releases = new Map(document.modules.flatMap((m) => m.releases.map((r) => [`${m.id}-${r.version}.wmod`, r])));
  for (const name of readdirSync(artifacts)) {
    const bytes = readFileSync(join(artifacts, name));
    const release = releases.get(name);
    if (!release || release.sha256 !== digest(bytes) || release.size !== bytes.length) {
      throw new Error(`artifact does not match the catalog: ${name}`);
    }
  }
}

const existing = append ? JSON.parse(readFileSync(out, 'utf8')) : undefined;
const envelope = signEnvelope(PAYLOAD_TYPES[type], payload, loadPrivateKey(secret), existing);
writeAtomic(out, Buffer.from(`${JSON.stringify(envelope)}\n`));
console.log(`signed ${type} version ${document.version} with key ${envelope.signatures.at(-1).keyid}`);
