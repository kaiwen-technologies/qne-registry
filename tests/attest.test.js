// What a build says about its own output is true.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { packageSbom, provenance } from '../scripts/attest.js';
import { buildRelease } from '../scripts/build-release.js';
import { schemaProblems } from '../validators/schema.js';
import { VENDOR_DIR, sha256 } from '../validators/vendor.js';
import { editJson, makeRepository, readZip, tempDir } from './helpers.js';

const NOW = new Date('2026-12-25T00:00:00Z');
const REVISION = 'a'.repeat(40);
const read = (...path) => JSON.parse(readFileSync(join(...path), 'utf8'));

/** @param {string} root @param {any} [previous] */
function build(root, previous = null) {
  const out = join(tempDir(), 'release');
  const { catalog } = buildRelease({ root, out, previous, revision: REVISION, urlBase: 'https://downloads.example.invalid/m', now: NOW });
  return { out, catalog };
}

test('each new package has an SBOM with exactly its files', () => {
  const { out, catalog } = build(makeRepository());
  const releases = catalog.modules.flatMap((m) => m.releases.map((r) => ({ id: m.id, ...r })));
  assert.ok(releases.length >= 2);
  assert.equal(readdirSync(join(out, 'sbom')).length, releases.length);
  for (const { id, version, sha256: digest } of releases) {
    const sbom = read(out, 'sbom', `${id}-${version}.cdx.json`);
    const { component } = sbom.metadata;
    assert.deepEqual([component.name, component.version, component.hashes[0].content], [id, version, digest]);
    const zip = readZip(readFileSync(join(out, 'artifacts', `${id}-${version}.wmod`)));
    const files = sbom.components.filter((c) => c.type === 'file').map((c) => [c.name, c.hashes[0].content]);
    assert.deepEqual(new Map(files), new Map([...zip].map(([name, data]) => [name, sha256(data)])));
    const refs = [component['bom-ref'], ...sbom.components.map((c) => c['bom-ref'])];
    assert.equal(new Set(refs).size, refs.length);
    assert.ok(sbom.dependencies.flatMap((d) => [d.ref, ...d.dependsOn]).every((ref) => refs.includes(ref)));
  }
});

test('the SBOM names the modules that a package needs', () => {
  const manifest = {
    ...read(VENDOR_DIR, 'fixtures/manifests/valid/minimal.json'),
    id: 'official.a', version: '1.0.0', dependencies: { 'official.b': '^1.2' }, optionalIntegrations: { 'official.c': '1' },
  };
  assert.deepEqual(schemaProblems('manifest', manifest), []); // these are the names of the fields
  const sbom = packageSbom({ manifest, entries: [], wmod: Buffer.from('x'), now: NOW });
  assert.deepEqual(sbom.components.map((c) => [c.name, 'scope' in c && c.scope, 'properties' in c && c.properties[0].value]), [
    ['official.b', 'required', '^1.2'], ['official.c', 'optional', '1'],
  ]);
  assert.deepEqual(sbom.dependencies, [{ ref: 'official.a@1.0.0', dependsOn: ['module:official.b', 'module:official.c'] }]);
});

test('the provenance covers the catalog and only the new packages', () => {
  const root = makeRepository();
  const first = build(root);
  const again = build(root);
  for (const name of ['provenance.json', ...readdirSync(join(first.out, 'sbom')).map((n) => join('sbom', n))]) {
    assert.deepEqual(readFileSync(join(first.out, name)), readFileSync(join(again.out, name)), name);
  }
  const [module] = readdirSync(join(root, 'modules/official'));
  editJson(join(root, 'modules/official', module, 'manifest.json'), (m) => { m.version = '9.0.0'; });
  const second = build(root, first.catalog);
  for (const [{ out }, count] of /** @type {const} */ ([[first, 3], [second, 2]])) {
    const { subject, predicate } = read(out, 'provenance.json');
    const names = ['catalog.json', ...readdirSync(join(out, 'artifacts')).map((n) => `artifacts/${n}`)];
    assert.equal(names.length, count);
    assert.deepEqual(new Map(subject.map((s) => [s.name, s.digest.sha256])), new Map(names.map((n) => [n, sha256(readFileSync(join(out, n)))])));
    const { resolvedDependencies } = predicate.buildDefinition;
    assert.equal(resolvedDependencies[0].digest.gitCommit, REVISION);
    // in-toto wants one of these in every descriptor.
    assert.ok(resolvedDependencies.every((d) => d.uri || d.digest || d.content));
  }
  assert.equal(read(second.out, 'provenance.json').predicate.buildDefinition.externalParameters.previousCatalogVersion, 1);
});

test('only a run on GitHub claims to be one', () => {
  const run = (env) => provenance({ subjects: [], revision: REVISION, parameters: {}, now: NOW, env }).predicate.runDetails;
  assert.match(run({}).builder.id, /#local-build$/);
  assert.equal('invocationId' in run({}).metadata, false);
  const github = {
    RUNNER_ENVIRONMENT: 'github-hosted', GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'o/r',
    GITHUB_RUN_ID: '7', GITHUB_RUN_ATTEMPT: '2', QNE_SIGNING_KEY: 'secret',
  };
  assert.match(run({ ...github, RUNNER_ENVIRONMENT: 'self-hosted' }).builder.id, /#local-build$/);
  const { builder, metadata } = run(github);
  assert.match(builder.id, /github-hosted$/);
  assert.equal(metadata.invocationId, 'https://github.com/o/r/actions/runs/7/attempts/2');
  assert.ok(!JSON.stringify([builder, metadata]).includes('secret'));
});
