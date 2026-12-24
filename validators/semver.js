import { readFileSync } from 'node:fs';

// The registry never evaluates ranges; it only guarantees that what it publishes
// parses the same way in Rust's `semver` crate, which the client uses. npm
// `semver` reads the same strings differently (bare "1.2.3", comma lists), so it
// is deliberately not used.

/** The pattern the catalog schema applies, so a release cannot fail there later. */
const RELEASE = new RegExp(JSON.parse(readFileSync(new URL('../schemas/common.v1.schema.json', import.meta.url), 'utf8')).$defs.releaseVersion.pattern);
export const isReleaseVersion = (text) => RELEASE.test(text);

const NUM = '(0|[1-9]\\d*)';
const PRE_ID = '(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)';
const PRE = `(?:-${PRE_ID}(?:\\.${PRE_ID})*)`;
const BUILD = '(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)';
const VERSION = new RegExp(`^${NUM}\\.${NUM}\\.${NUM}${PRE}?${BUILD}?$`);
const COMPARATOR = new RegExp(`^(?:>=|<=|=|>|<|~|\\^)? *${NUM}(?:\\.${NUM}(?:\\.${NUM}${PRE}?)?)?$`);
const U64_MAX = 2n ** 64n - 1n;
const fits = (parts) => parts.every((p) => p === undefined || BigInt(p) <= U64_MAX);

/** What Rust `Version::parse` accepts. */
export function isVersion(text) {
  const m = VERSION.exec(text);
  return m !== null && fits(m.slice(1, 4));
}

/**
 * A subset of Rust `VersionReq`: comma-separated comparators with an optional
 * operator. Wildcards and build metadata are rejected, although Rust takes them.
 */
export function isRange(text) {
  const parts = text.split(',');
  return parts.length <= 32 && parts.every((part) => {
    // Rust allows spaces around comparators, not tabs or newlines.
    const m = COMPARATOR.exec(part.replace(/^ +| +$/g, ''));
    return m !== null && fits(m.slice(1, 4));
  });
}

/** Release versions are plain x.y.z (ADR-0001), so comparison is numeric. */
export function compareReleases(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(BigInt));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}
