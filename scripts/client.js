// What a Qne client accepts, for checking a release before it is published.
// The rules are those of `crates/package-manager` in qne. It may refuse more than
// the app, never less; vendor/qne/fixtures/trust has cases that both must pass.
import { parseStrictJson } from '../validators/json.js';
import { schemaProblems } from '../validators/schema.js';
import { isRange } from '../validators/semver.js';
import { sha256 } from '../validators/vendor.js';
import { PAYLOAD_TYPES, isUsablePublicKey, keyId, verifyEnvelope } from './dsse.js';

const MAX_BYTES = { root: 64 * 1024, catalog: 8 * 1024 * 1024 };
const MAX_SIGNATURES = 32;

/** `code` is the name that the shared vectors use. */
export class Refused extends Error {
  /** @param {string} code @param {string} [detail] */
  constructor(code, detail) {
    super(detail ? `${code}: ${detail}` : code);
    this.code = code;
  }
}

/** @template T @param {() => T} read @returns {T} */
function wellFormed(read) {
  try {
    return read();
  } catch (error) {
    throw new Refused('malformed', error.message);
  }
}

// Buffer.from ignores what is not base64; Rust does not.
const isBase64 = (value) => typeof value === 'string' && Buffer.from(value, 'base64').toString('base64') === value;
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasOnly = (value, names) => isObject(value) && Object.keys(value).sort().join() === names;

/** @param {Uint8Array} bytes @param {'root' | 'catalog'} type */
function open(bytes, type) {
  const maxBytes = MAX_BYTES[type];
  if (bytes.length > maxBytes) throw new Refused('too-large');
  const envelope = wellFormed(() => parseStrictJson(bytes, { maxBytes, integers: true }));
  if (!hasOnly(envelope, 'payload,payloadType,signatures') || !Array.isArray(envelope.signatures)) {
    throw new Refused('malformed', 'not an envelope');
  }
  if (envelope.payloadType !== PAYLOAD_TYPES[type]) throw new Refused('payload-type');
  const readable = envelope.signatures.length <= MAX_SIGNATURES && isBase64(envelope.payload)
    && envelope.signatures.every((s) => hasOnly(s, 'keyid,sig') && typeof s.keyid === 'string' && isBase64(s.sig) && Buffer.from(s.sig, 'base64').length === 64);
  if (!readable) throw new Refused('malformed', 'unreadable payload or signatures');
  return envelope;
}

// The schema only knows the shape. Date.parse reads February 30 as March 2.
function checkTime(text) {
  const time = new Date(text);
  if (Number.isNaN(time.getTime()) || time.toISOString().slice(0, 19) !== text.slice(0, 19)) {
    throw new Refused('malformed', `${text} does not exist`);
  }
}

/** @param {unknown[]} values @param {string} what */
function checkDistinct(values, what) {
  if (new Set(values).size !== values.length) throw new Refused('invalid', `duplicate ${what}`);
}

/** The rules of a catalog that its schema cannot express. */
function checkCatalog({ generatedAt, expiresAt, publishers, modules, revocations }) {
  const releases = modules.flatMap((m) => m.releases);
  const times = [
    generatedAt, expiresAt, ...modules.flatMap((m) => [m.firstPublishedAt, m.updatedAt]),
    ...releases.map((r) => r.publishedAt), ...revocations.map((r) => r.revokedAt),
  ];
  times.forEach(checkTime);
  for (const range of [...releases.flatMap((r) => [r.sdkRange, r.coreRange]), ...revocations.map((r) => r.versions)]) {
    if (!isRange(range)) throw new Refused('malformed', `${range} is not a version range`);
  }
  checkDistinct(publishers.map((p) => p.id), 'publisher');
  checkDistinct(modules.map((m) => m.id), 'module');
  for (const { id, publisher, releases: own } of modules) {
    if (!publishers.some((p) => p.id === publisher)) throw new Refused('invalid', `${id} has an unknown publisher`);
    checkDistinct(own.map((r) => r.version), `release of ${id}`);
    if (own.some((r) => /^https:\/\/[^/?#]*@/.test(r.url))) throw new Refused('invalid', `${id} has a url with credentials`);
  }
}

/** @param {any} envelope @param {'root' | 'catalog'} type */
function payloadOf(envelope, type) {
  const bytes = Buffer.from(envelope.payload, 'base64');
  const value = wellFormed(() => parseStrictJson(bytes, { maxBytes: MAX_BYTES[type], integers: true }));
  const [problem] = schemaProblems(type, value);
  if (problem) throw new Refused('malformed', problem);
  return value;
}

function checkSignatures(envelope, root, role, payloadType) {
  try {
    verifyEnvelope(envelope, root, role, payloadType);
  } catch (error) {
    throw new Refused('threshold', error.message);
  }
}

/** A root that satisfies its own rules and its own signatures. */
function selfSigned(bytes) {
  const envelope = open(bytes, 'root');
  const root = payloadOf(envelope, 'root');
  checkTime(root.expiresAt);
  for (const [id, { publicKey }] of Object.entries(root.keys)) {
    const raw = Buffer.from(publicKey, 'base64');
    if (!isBase64(publicKey) || !isUsablePublicKey(raw)) throw new Refused('invalid', 'not a usable public key');
    if (keyId(raw) !== id) throw new Refused('invalid', 'keyid is not the SHA-256 of its key');
  }
  for (const { keyIds, threshold } of Object.values(root.roles)) {
    if (!keyIds.every((id) => Object.hasOwn(root.keys, id))) throw new Refused('invalid', 'role lists an unknown key');
    if (threshold > keyIds.length) throw new Refused('invalid', 'threshold cannot be met');
  }
  checkSignatures(envelope, root, 'root', PAYLOAD_TYPES.root);
  return { envelope, root };
}

/** One installation. It only ever moves forward, like the app. */
export class Client {
  /** @param {Uint8Array} embeddedRoot the root that ships inside the app */
  constructor(embeddedRoot) {
    this.root = selfSigned(embeddedRoot).root;
    /** @type {{ version: number, sha256: string } | null} */
    this.floor = null;
  }

  /** @param {Uint8Array} bytes */
  updateRoot(bytes) {
    const { envelope, root } = selfSigned(bytes);
    checkSignatures(envelope, this.root, 'root', PAYLOAD_TYPES.root);
    const expected = this.root.version + 1;
    if (root.version !== expected) throw new Refused('root-version', `expected ${expected}, got ${root.version}`);
    // Only replacing every catalog key lets versions start over.
    const survives = this.root.roles.catalog.keyIds.some((id) => root.roles.catalog.keyIds.includes(id));
    if (!survives) this.floor = null;
    this.root = root;
  }

  /** @param {Uint8Array} bytes @param {Date} now */
  updateCatalog(bytes, now) {
    const envelope = open(bytes, 'catalog');
    if (Date.parse(this.root.expiresAt) <= now.getTime()) throw new Refused('root-expired');
    checkSignatures(envelope, this.root, 'catalog', PAYLOAD_TYPES.catalog);
    const catalog = payloadOf(envelope, 'catalog');
    checkCatalog(catalog);
    const digest = sha256(Buffer.from(envelope.payload, 'base64'));
    if (this.floor && catalog.version < this.floor.version) {
      throw new Refused('rollback', `${catalog.version} is older than ${this.floor.version}`);
    }
    if (this.floor && catalog.version === this.floor.version && digest !== this.floor.sha256) {
      throw new Refused('version-reused', String(catalog.version));
    }
    if (Date.parse(catalog.expiresAt) <= now.getTime()) throw new Refused('catalog-expired');
    this.floor = { version: catalog.version, sha256: digest };
    return catalog;
  }
}
