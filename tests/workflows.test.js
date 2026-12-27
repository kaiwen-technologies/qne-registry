import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lintWorkflow } from '../scripts/lint-workflows.js';

const SHA = 'a'.repeat(40);
const good = `
on: pull_request
permissions:
  contents: read
jobs:
  a:
    runs-on: ubuntu-24.04
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@${SHA} # v1.0.0
        with:
          persist-credentials: false
      - run: echo ok
`;

test('a restrained workflow passes', () => assert.deepEqual(lintWorkflow(good), []));

const bad = {
  'pull_request_target': good.replace('on: pull_request', 'on: [pull_request_target]'),
  'a tag instead of a SHA': good.replace(SHA, 'v4'),
  'a SHA without a version comment': good.replace(' # v1.0.0', ''),
  'event data in run': good.replace('echo ok', 'echo "${{ github.event.pull_request.title }}"'),
  'multi-line run': good.replace('echo ok', '|\n          echo ${{ github.head_ref }}'),
  'no permissions': good.replace('permissions:\n  contents: read\n', ''),
  'write permission': good.replace('contents: read', 'contents: write'),
  'a secret on pull requests': good.replace('echo ok', 'echo ok\n        env:\n          K: ${{ secrets.KEY }}'),
  'persisted credentials': good.replace('persist-credentials: false', 'fetch-depth: 0'),
  'no timeout': good.replace('    timeout-minutes: 5\n', ''),
  'a self-hosted runner': good.replace('ubuntu-24.04', 'self-hosted'),
};

for (const [name, text] of Object.entries(bad)) {
  test(`rejects ${name}`, () => assert.notDeepEqual(lintWorkflow(text), []));
}
