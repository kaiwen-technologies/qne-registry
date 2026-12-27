// Usage: PR_AUTHOR_ID=<numeric id> node scripts/check-pr.js --base <dir> --head <dir>
import { parseArgs } from 'node:util';
import { checkPullRequest } from '../validators/pr.js';
import { printable } from '../validators/repo.js';

const { values } = parseArgs({ options: { base: { type: 'string' }, head: { type: 'string' } } });
if (!values.base || !values.head) throw new Error('--base and --head are required');
const result = checkPullRequest({ base: values.base, head: values.head, authorId: Number(process.env.PR_AUTHOR_ID) });
for (const note of result.notes) console.log(`note: ${printable(note)}`);
for (const problem of result.problems) console.log(`problem: ${printable(problem)}`);
console.log(`${result.problems.length} problems`);
process.exitCode = result.problems.length ? 1 : 0;
