// The pull request gate. `base` is the trusted checkout; `head` is data only.
// Ownership, policy and schemas come from base, so a PR cannot grant itself rights.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { affectedModules, changedPaths } from '../scripts/affected.js';
import { parseStrictJson } from './json.js';
import { loadPolicy, loadPublishers, loadRepository, moduleDirs } from './repo.js';
import { compareReleases, isReleaseVersion, isVersion } from './semver.js';

function manifestAt(root, dir) {
  const path = join(root, dir, 'manifest.json');
  if (!existsSync(path)) return null;
  try {
    return parseStrictJson(readFileSync(path));
  } catch {
    return null;
  }
}

/** One line per capability, or per host for network access. */
function grants(manifest) {
  return new Set((Array.isArray(manifest?.permissions) ? manifest.permissions : [])
    .flatMap((p) => (Array.isArray(p?.hosts) && p.hosts.length ? p.hosts.map((h) => `${p.capability} ${h}`) : [`${p?.capability}`])));
}

export function permissionDiff(before, after) {
  const [a, b] = [grants(before), grants(after)];
  return { added: [...b].filter((g) => !a.has(g)).sort(), removed: [...a].filter((g) => !b.has(g)).sort() };
}

/**
 * @param {{ base: string, head: string, authorId: number }} input
 * @returns {{ problems: string[], notes: string[] }}
 */
export function checkPullRequest({ base, head, authorId }) {
  const problems = [];
  const notes = [];
  if (!Number.isSafeInteger(authorId) || authorId < 1) return { problems: ['PR author id is missing'], notes };

  const diff = changedPaths(base, head);
  problems.push(...diff.problems);
  // Do not open anything in a tree that contains links.
  if (problems.length) return { problems, notes };

  const policy = loadPolicy(base);
  const trusted = loadPublishers(base, problems);
  const proposed = loadPublishers(head, []);
  const owns = (publisher) => (trusted.get(publisher) ?? proposed.get(publisher))?.ownerIds.includes(authorId) === true;
  const maintainer = policy.officialPublishers.some((id) => trusted.get(id)?.ownerIds.includes(authorId));
  const inBase = moduleDirs(base);
  const inHead = moduleDirs(head);
  const allDirs = [...new Set([...inBase, ...inHead])];

  for (const path of diff.changed) {
    const record = /^publishers\/([^/]+)\.json$/.exec(path)?.[1];
    if (record !== undefined) {
      if (!trusted.has(record)) {
        notes.push(`new publisher ${record}: a maintainer must verify the identity`);
        if (policy.officialPublishers.includes(record)) problems.push(`${path}: official publisher records are added by the owner`);
      }
      if (!owns(record)) problems.push(`${path}: author ${authorId} is not an owner`);
    } else if (path.startsWith('revocations/')) {
      if (existsSync(join(base, path))) problems.push(`${path}: revocations are append-only`);
      else if (!maintainer) problems.push(`${path}: only maintainers add revocations`);
    } else if (path.startsWith('modules/')) {
      const dir = allDirs.find((d) => path.startsWith(`${d}/`));
      if (dir === undefined) {
        if (!maintainer) problems.push(`${path}: not inside a module`);
      } else if (dir.startsWith('modules/community/')) {
        const publisher = dir.split('/')[2];
        if (policy.officialPublishers.includes(publisher) || !owns(publisher)) {
          problems.push(`${path}: author ${authorId} does not own publisher ${publisher}`);
        }
      } else if (!maintainer) problems.push(`${path}: modules/official is maintainer only`);
    } else notes.push(`${path}: repository tooling or documentation, needs maintainer review`);
  }

  const affected = affectedModules(diff.changed, inHead);
  problems.push(...loadRepository(head, { only: affected.modules, policy }).problems);
  if (!policy.communityPublishing && affected.modules.some((d) => d.startsWith('modules/community/'))) {
    notes.push('community publishing is closed: these modules are validated but not released');
  }

  for (const dir of allDirs.filter((d) => diff.changed.some((p) => p.startsWith(`${d}/`)))) {
    const before = inBase.includes(dir) ? manifestAt(base, dir) : null;
    const after = inHead.includes(dir) ? manifestAt(head, dir) : null;
    if (before && after && isVersion(before.version)) {
      // A merged version is immutable, so every change needs a higher one.
      if (!isReleaseVersion(after.version) || !isReleaseVersion(before.version)
        || compareReleases(after.version, before.version) <= 0) {
        problems.push(`${dir}: changed files need a version higher than ${before.version}`);
      }
    }
    const { added, removed } = permissionDiff(before, after);
    for (const grant of added) notes.push(`${dir}: NEW permission ${grant}`);
    for (const grant of removed) notes.push(`${dir}: removed permission ${grant}`);
  }
  return { problems, notes };
}
