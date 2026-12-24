import assert from 'node:assert/strict';
import { cpSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { affectedModules } from '../scripts/affected.js';
import { checkPullRequest, permissionDiff } from '../validators/pr.js';
import { printable } from '../validators/repo.js';
import { OWNER, STRANGER, addCommunityModule, editJson, makeRepository, put, tempDir } from './helpers.js';

const COMMUNITY = 'modules/community/alice/counter';

/** base has alice's module; `change` turns a copy into the PR head. */
function pullRequest(change, authorId = STRANGER) {
  const base = makeRepository();
  addCommunityModule(base, 'alice', STRANGER);
  const head = tempDir();
  cpSync(base, head, { recursive: true });
  change(head);
  return checkPullRequest({ base, head, authorId });
}

const bump = (head, dir = COMMUNITY, version = '1.0.1') => editJson(join(head, dir, 'manifest.json'), (m) => { m.version = version; });
const edit = (head, dir = COMMUNITY) => put(join(head, dir, 'ui/main.js'), 'export {};\n');
const fails = (result, pattern) => assert.match(result.problems.join('\n'), pattern);

test('an owner may publish a higher version', () => {
  assert.deepEqual(pullRequest((head) => { edit(head); bump(head); }).problems, []);
});

test('a published version cannot change', () => {
  fails(pullRequest(edit), /need a version higher than 1\.0\.0/);
  fails(pullRequest((head) => { edit(head); bump(head, COMMUNITY, '0.9.0'); }), /higher than/);
  fails(pullRequest((head) => put(join(head, COMMUNITY, 'ui/node_modules/x.js'), '1')), /higher than/);
});

test('only an owner listed on the base branch may change a module or record', () => {
  const change = (head) => { edit(head); bump(head); };
  fails(pullRequest(change, 3000), /does not own publisher alice/);
  // Adding yourself to the record in the same PR grants nothing.
  fails(pullRequest((head) => {
    change(head);
    editJson(join(head, 'publishers/alice.json'), (p) => p.ownerIds.push(3000));
  }, 3000), /not an owner/);
  fails(pullRequest((head) => rmSync(join(head, COMMUNITY), { recursive: true }), 3000), /does not own/);
  fails(pullRequest(change, Number.NaN), /author id is missing/);
});

test('official modules, revocations and policy cannot be taken over by a PR', () => {
  fails(pullRequest((head) => { edit(head, 'modules/official/counter'); bump(head, 'modules/official/counter'); }), /maintainer only/);
  const revocation = { schemaVersion: 1, moduleId: 'official.counter', versions: '*', reason: 'x', revokedAt: '2026-01-01T00:00:00Z' };
  fails(pullRequest((head) => put(join(head, 'revocations/a.json'), revocation)), /only maintainers/);
  assert.deepEqual(pullRequest((head) => put(join(head, 'revocations/a.json'), revocation), OWNER).problems, []);
  // Policy comes from base: the head cannot open the official namespace to itself.
  fails(pullRequest((head) => {
    editJson(join(head, 'policies/publishing.json'), (p) => p.officialPublishers.push('alice'));
    editJson(join(head, COMMUNITY, 'manifest.json'), (m) => { m.runtime.tier = 'trusted'; m.version = '1.0.1'; });
  }), /trusted tier is reserved/);
});

test('revocations are append-only', () => {
  const base = makeRepository();
  put(join(base, 'revocations/a.json'), { schemaVersion: 1, moduleId: 'official.counter', versions: '=1.0.0', reason: 'x', revokedAt: '2026-01-01T00:00:00Z' });
  const head = tempDir();
  cpSync(base, head, { recursive: true });
  rmSync(join(head, 'revocations/a.json'));
  fails(checkPullRequest({ base, head, authorId: OWNER }), /append-only/);
});

test('new permissions are reported', () => {
  const result = pullRequest((head) => {
    bump(head);
    editJson(join(head, COMMUNITY, 'manifest.json'), (m) => {
      m.permissions = [{ capability: 'network.fetch', reasonKey: 'module.name', hosts: ['api.example.com'] }];
    });
  });
  assert.deepEqual(result.problems, []);
  assert.ok(result.notes.includes(`${COMMUNITY}: NEW permission network.fetch api.example.com`));
  assert.deepEqual(permissionDiff({ permissions: [{ capability: 'clipboard.read' }] }, {}), { added: [], removed: ['clipboard.read'] });
});

test('shared changes affect every module, module changes only their own', () => {
  const modules = [COMMUNITY, 'modules/official/counter'];
  assert.equal(affectedModules(['validators/module.js'], modules).all, true);
  assert.equal(affectedModules(['pnpm-lock.yaml'], modules).all, true);
  assert.deepEqual(affectedModules([`${COMMUNITY}/README.md`], modules).modules, [COMMUNITY]);
  assert.deepEqual(affectedModules(['publishers/alice.json'], modules).modules, modules);
  assert.deepEqual(affectedModules(['docs/PUBLISHING.md'], modules).modules, []);
});

test('hostile text cannot issue workflow commands', () => {
  assert.equal(printable('a\n::set-output x'), 'a?: :set-output x');
});
