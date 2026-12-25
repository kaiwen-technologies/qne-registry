// Describes what a build produced: the parts of each package (CycloneDX) and
// where the packages came from (SLSA provenance). Both are unsigned, so they
// inform but prove nothing.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { sha256 } from '../validators/vendor.js';

const REPOSITORY = 'https://github.com/kaiwen-technologies/qne-registry';
const hashes = (bytes) => [{ alg: 'SHA-256', content: sha256(bytes) }];

/**
 * Every file in the package and every module it needs. Libraries that somebody
 * copied into a file cannot be told apart from the module's own code.
 * @param {{ manifest: any, entries: { name: string, data: Buffer }[], wmod: Buffer, now: Date }} input
 */
export function packageSbom({ manifest, entries, wmod, now }) {
  const self = `${manifest.id}@${manifest.version}`;
  const needs = [
    ...Object.entries(manifest.dependencies ?? {}).map(([id, range]) => ({ id, range, scope: 'required' })),
    ...Object.entries(manifest.optionalIntegrations ?? {}).map(([id, range]) => ({ id, range, scope: 'optional' })),
  ];
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    version: 1,
    metadata: {
      timestamp: now.toISOString(),
      component: { type: 'application', 'bom-ref': self, name: manifest.id, version: manifest.version, hashes: hashes(wmod) },
    },
    components: [
      ...entries.map(({ name, data }) => ({ type: 'file', 'bom-ref': `file:${name}`, name, hashes: hashes(data) })),
      ...needs.map(({ id, range, scope }) => ({
        type: 'application', 'bom-ref': `module:${id}`, name: id, scope, properties: [{ name: 'qne:range', value: range }],
      })),
    ],
    dependencies: [{ ref: self, dependsOn: needs.map(({ id }) => `module:${id}`) }],
  };
}

/**
 * An in-toto statement. `revision` is what the caller says was checked out.
 * @param {{ subjects: { name: string, bytes: Buffer }[], revision: string, parameters: Record<string, unknown>, now: Date, env?: Record<string, string | undefined> }} input
 */
export function provenance({ subjects, revision, parameters, now, env = process.env }) {
  const lockfile = readFileSync(fileURLToPath(new URL('../pnpm-lock.yaml', import.meta.url)));
  const run = env.RUNNER_ENVIRONMENT === 'github-hosted'
    ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}/attempts/${env.GITHUB_RUN_ATTEMPT}`
    : null;
  return {
    _type: 'https://in-toto.io/Statement/v1',
    subject: subjects.map(({ name, bytes }) => ({ name, digest: { sha256: sha256(bytes) } })),
    predicateType: 'https://slsa.dev/provenance/v1',
    predicate: {
      buildDefinition: {
        buildType: `${REPOSITORY}/blob/main/docs/PUBLISHING.md#provenance`,
        externalParameters: parameters,
        resolvedDependencies: [
          { uri: `git+${REPOSITORY}`, digest: { gitCommit: revision } },
          { name: 'pnpm-lock.yaml', digest: { sha256: sha256(lockfile) } },
          { uri: `pkg:generic/node@${process.versions.node}` },
        ],
      },
      runDetails: {
        builder: { id: run ? 'https://github.com/actions/runner/github-hosted' : `${REPOSITORY}/blob/main/docs/PUBLISHING.md#local-build` },
        metadata: { ...(run && { invocationId: run }), startedOn: now.toISOString() },
      },
    },
  };
}
