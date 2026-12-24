// Release metadata and catalog generation. A catalog is only ever derived from
// the previous one: releases and revocations are never altered or dropped.
import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { schemaProblems } from '../validators/schema.js';
import { compareReleases } from '../validators/semver.js';
import { sha256 } from '../validators/vendor.js';

export function releaseMetadata({ manifest, manifestBytes, wmod, urlBase, publishedAt, sourceRevision }) {
  return {
    version: manifest.version,
    sha256: sha256(wmod),
    size: wmod.length,
    url: `${urlBase.replace(/\/$/, '')}/${manifest.id}-${manifest.version}.wmod`,
    manifestSha256: sha256(manifestBytes),
    sdkRange: manifest.sdkRange,
    coreRange: manifest.coreRange,
    platforms: manifest.platforms,
    permissions: manifest.permissions ?? [],
    publishedAt,
    sourceRevision,
  };
}

export function assertCatalog(value, label) {
  const invalid = schemaProblems('catalog', value);
  if (invalid.length) throw new Error(`${label} is invalid: ${invalid.join('; ')}`);
}

const byId = (a, b) => (a.id < b.id ? -1 : 1);

/**
 * @param {{ previous: any, publishers: Map<string, any>, officialPublishers: string[],
 *   candidates: { id: string, publisher: string, category: string, tags: string[], release: any }[],
 *   revocations: any[], now: Date, expiresDays?: number }} input
 *   `previous` is the published catalog, or null for the very first one.
 */
export function buildCatalog({ previous, publishers, officialPublishers, candidates, revocations, now, expiresDays = 14 }) {
  const generatedAt = now.toISOString();
  if (previous) {
    assertCatalog(previous, 'previous catalog');
    if (Date.parse(generatedAt) < Date.parse(previous.generatedAt)) throw new Error('clock is behind the previous catalog');
  }
  const modules = new Map((previous?.modules ?? []).map((m) => [m.id, structuredClone(m)]));
  const touched = new Set();
  for (const { id, publisher, category, tags, release } of candidates) {
    if (touched.has(id)) throw new Error(`${id} appears twice`);
    touched.add(id);
    const module = modules.get(id);
    if (!module) {
      modules.set(id, { id, publisher, category, tags, firstPublishedAt: generatedAt, updatedAt: generatedAt, releases: [release] });
      continue;
    }
    if (module.publisher !== publisher) throw new Error(`${id} cannot change publisher`);
    const published = module.releases.find((r) => r.version === release.version);
    if (published) {
      // Same source gives the same bytes; the original record is kept.
      if (published.sha256 !== release.sha256 || published.manifestSha256 !== release.manifestSha256) {
        throw new Error(`${id} ${release.version} is already published with different content`);
      }
    } else {
      if (module.releases.some((r) => compareReleases(release.version, r.version) <= 0)) {
        throw new Error(`${id} ${release.version} is not higher than the published releases`);
      }
      module.releases.push(release);
    }
    if (!published || module.category !== category || String(module.tags) !== String(tags)) module.updatedAt = generatedAt;
    Object.assign(module, { category, tags });
  }

  const entries = new Map((previous?.publishers ?? []).map((p) => [p.id, p]));
  for (const module of modules.values()) {
    const record = publishers.get(module.publisher);
    if (record) {
      entries.set(module.publisher, {
        id: module.publisher,
        displayName: record.displayName,
        official: officialPublishers.includes(module.publisher),
      });
    }
    if (!entries.has(module.publisher)) throw new Error(`no publisher record for ${module.publisher}`);
    if (module.id.startsWith('official.') !== entries.get(module.publisher).official) {
      throw new Error(`${module.id}: the official namespace and official publishers go together`);
    }
  }

  const revoked = new Map([...(previous?.revocations ?? []), ...revocations].map((r) => [`${r.moduleId} ${r.versions} ${r.revokedAt}`, r]));
  const catalog = {
    schemaVersion: 1,
    version: (previous?.version ?? 0) + 1,
    generatedAt,
    expiresAt: new Date(now.getTime() + expiresDays * 86_400_000).toISOString(),
    publishers: [...entries.values()].sort(byId),
    modules: [...modules.values()].sort(byId),
    revocations: [...revoked.values()],
  };
  assertCatalog(catalog, 'catalog');
  return catalog;
}

/** Readers see the old file or the new one, never a partial write. */
export function writeAtomic(path, bytes) {
  const temp = `${path}.${process.pid}.tmp`;
  try {
    const fd = openSync(temp, 'wx');
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}
