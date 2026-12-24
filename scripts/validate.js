// pnpm validate: the whole repository content plus the vendored contract.
import { fileURLToPath } from 'node:url';
import { loadRepository, printable } from '../validators/repo.js';
import { verifyVendor } from '../validators/vendor.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const repo = loadRepository(root);
const problems = [...verifyVendor(), ...repo.problems];
for (const problem of problems) console.error(`- ${printable(problem)}`);
console.log(`${repo.modules.length} modules, ${repo.publishers.size} publishers, ${repo.revocations.length} revocations, ${problems.length} problems`);
process.exitCode = problems.length ? 1 : 0;
