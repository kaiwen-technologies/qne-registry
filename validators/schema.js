import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { VENDOR_DIR } from './vendor.js';

const own = fileURLToPath(new URL('../schemas', import.meta.url));
const ajv = new Ajv2020({ allErrors: true, strict: false });
const load = (path) => JSON.parse(readFileSync(path, 'utf8'));
ajv.addSchema(load(join(own, 'common.v1.schema.json')));

const paths = {
  manifest: join(VENDOR_DIR, 'schemas/module-manifest.v1.schema.json'),
  listing: join(own, 'listing.v1.schema.json'),
  publisher: join(own, 'publisher.v1.schema.json'),
  revocation: join(own, 'revocation.v1.schema.json'),
  root: join(own, 'root.v1.schema.json'),
  catalog: join(own, 'catalog.v1.schema.json'),
};
const compiled = new Map();

/**
 * @param {keyof typeof paths} name
 * @param {unknown} value
 * @returns {string[]} problems
 */
export function schemaProblems(name, value) {
  let validate = compiled.get(name);
  if (!validate) compiled.set(name, (validate = ajv.compile(load(paths[name]))));
  if (validate(value)) return [];
  return validate.errors.slice(0, 20).map((e) => `${name}${e.instancePath} ${e.message}`);
}
