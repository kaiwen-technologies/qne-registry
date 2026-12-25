// DSSE envelopes with Ed25519 (ADR-0003 in qne). Node built-ins only: the
// signing job runs this without installing anything.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';

export const PAYLOAD_TYPES = {
  root: 'application/vnd.qne.root.v1+json',
  catalog: 'application/vnd.qne.catalog.v1+json',
};
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export function pae(payloadType, payload) {
  return Buffer.concat([Buffer.from(`DSSEv1 ${Buffer.byteLength(payloadType)} ${payloadType} ${payload.length} `), payload]);
}

/** The raw 32 bytes of an Ed25519 public key. */
export function rawPublicKey(key) {
  return createPublicKey(key).export({ type: 'spki', format: 'der' }).subarray(SPKI_PREFIX.length);
}

const P = 2n ** 255n - 19n;
const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
/** The y of every point whose order divides 8. */
const SMALL_ORDER = new Set([0n, 1n, P - 1n,
  2707385501144840649318225287225658788936804267575313519463743609750303402022n,
  55188659117513257062467267217118295137698188065244968500265048394206261417927n]);

function power(base, exponent) {
  let result = 1n;
  for (let b = base % P, e = exponent; e > 0n; e >>= 1n, b = b * b % P) if (e & 1n) result = result * b % P;
  return result;
}

/** Whether these 32 bytes are a point of the curve that can be a key. OpenSSL does not tell. */
export function isUsablePublicKey(raw) {
  if (raw.length !== 32) return false;
  const y = (BigInt(`0x${Buffer.from(raw).reverse().toString('hex')}`) & (2n ** 255n - 1n)) % P;
  if (SMALL_ORDER.has(y)) return false;
  // x² = (y² - 1) / (dy² + 1) has a solution if it is a square (Euler's criterion).
  const square = y * y % P;
  const x2 = (square - 1n + P) * power(D * square + 1n, P - 2n) % P;
  return power(x2, (P - 1n) / 2n) === 1n;
}

export const keyId = (raw) => createHash('sha256').update(raw).digest('hex');

/** Accepts PKCS#8 as PEM or as base64 DER. */
export function loadPrivateKey(text) {
  let key;
  try {
    key = text.includes('-----BEGIN')
      ? createPrivateKey(text)
      : createPrivateKey({ key: Buffer.from(text, 'base64'), format: 'der', type: 'pkcs8' });
  } catch {
    throw new Error('the signing key cannot be read'); // never echo key material
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('the signing key is not Ed25519');
  return key;
}

/** Signs `payload` bytes as they are. Pass `envelope` to add a signature to it. */
export function signEnvelope(payloadType, payload, key, envelope) {
  const encoded = payload.toString('base64');
  if (envelope && (envelope.payloadType !== payloadType || envelope.payload !== encoded)) {
    throw new Error('the existing envelope holds a different payload');
  }
  const keyid = keyId(rawPublicKey(key));
  return {
    payloadType,
    payload: encoded,
    signatures: [
      ...(envelope?.signatures ?? []).filter((s) => s.keyid !== keyid),
      { keyid, sig: sign(null, pae(payloadType, payload), key).toString('base64') },
    ],
  };
}

/**
 * Returns the payload if enough distinct keys of `role` in `root` signed it.
 * The client does its own, strict, verification; this checks what CI produced.
 */
export function verifyEnvelope(envelope, root, role, payloadType = PAYLOAD_TYPES[role]) {
  if (envelope.payloadType !== payloadType) throw new Error('unexpected payload type');
  const payload = Buffer.from(envelope.payload, 'base64');
  const { keyIds, threshold } = root.roles[role];
  const valid = new Set();
  for (const { keyid, sig } of envelope.signatures) {
    if (!keyIds.includes(keyid) || !Object.hasOwn(root.keys, keyid)) continue;
    const raw = Buffer.from(root.keys[keyid].publicKey, 'base64');
    if (keyId(raw) !== keyid) continue;
    const key = createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
    // The first half of a signature is a point as well, and the app is as strict with it.
    if (!isUsablePublicKey(Buffer.from(sig, 'base64').subarray(0, 32))) continue;
    if (verify(null, pae(payloadType, payload), key, Buffer.from(sig, 'base64'))) valid.add(keyid);
  }
  if (threshold < 1 || valid.size < threshold) throw new Error(`${role}: ${valid.size} valid signatures, ${threshold} needed`);
  return payload;
}
