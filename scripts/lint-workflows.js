// Fails on workflow constructs that would give untrusted code privileges.
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from 'yaml';

const PINNED = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+@[0-9a-f]{40}$/;

/** @param {string} text @returns {string[]} problems */
export function lintWorkflow(text) {
  const workflow = parse(text);
  const problems = [];
  const on = workflow.on ?? {};
  const triggers = typeof on === 'string' ? [on] : Array.isArray(on) ? on : Object.keys(on);
  for (const banned of ['pull_request_target', 'workflow_run']) {
    if (triggers.includes(banned)) problems.push(`${banned} is not allowed`);
  }
  const untrusted = triggers.includes('pull_request');
  if (untrusted && /\bsecrets\b/.test(JSON.stringify(workflow))) problems.push('pull request workflows must not use secrets');
  const permissions = (value, where) => {
    if (typeof value !== 'object' || value === null) problems.push(`${where}: explicit permissions map required`);
    else if (untrusted && Object.values(value).some((v) => v === 'write')) problems.push(`${where}: write permission on pull requests`);
  };
  permissions(workflow.permissions, 'workflow');
  for (const [name, job] of Object.entries(workflow.jobs ?? {})) {
    if (job.permissions !== undefined) permissions(job.permissions, name);
    if (job.uses) problems.push(`${name}: reusable workflows are not allowed`);
    if (!job['timeout-minutes']) problems.push(`${name}: timeout-minutes is required`);
    if (!/^ubuntu-|^windows-/.test(String(job['runs-on']))) problems.push(`${name}: use a GitHub-hosted runner`);
    for (const step of job.steps ?? []) {
      if (step.uses !== undefined) {
        const line = text.split('\n').find((l) => l.includes(step.uses)) ?? '';
        if (!PINNED.test(step.uses) || !/# v\d/.test(line)) {
          problems.push(`${name}: pin ${step.uses} to a commit SHA with a version comment`);
        }
        if (step.uses.startsWith('actions/checkout@') && step.with?.['persist-credentials'] !== false) {
          problems.push(`${name}: checkout needs persist-credentials: false`);
        }
      }
      // Expressions are pasted into the script text; pass values through env.
      if (`${step.run ?? ''}${step.with?.script ?? ''}`.includes('${{')) problems.push(`${name}: no \${{ }} inside run or script`);
    }
  }
  return problems;
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href) {
  const dir = fileURLToPath(new URL('../.github/workflows', import.meta.url));
  const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
  const problems = files.flatMap((f) => lintWorkflow(readFileSync(join(dir, f), 'utf8')).map((p) => `${f}: ${p}`));
  for (const problem of problems) console.error(`- ${problem}`);
  console.log(`${files.length} workflows, ${problems.length} problems`);
  process.exitCode = problems.length || files.length === 0 ? 1 : 0;
}
