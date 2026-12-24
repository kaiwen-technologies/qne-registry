// Validates one module source tree. Everything in it is hostile input.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pngSize, webpSize } from './images.js';
import { parseStrictJson } from './json.js';
import { validateManifest } from './manifest.js';
import { markdownProblems } from './markdown.js';
import { schemaProblems } from './schema.js';
import { isReleaseVersion } from './semver.js';
import { isSafeRelativePath, listFiles } from './tree.js';

export const LIMITS = { files: 1000, file: 5 * 1024 * 1024, total: 20 * 1024 * 1024 };
const KiB = 1024;

/** Top-level entries, and whether their content ships in the package. */
const PACKAGED_FILES = ['manifest.json', 'README.md', 'CHANGELOG.md', 'LICENSE'];
const PACKAGED_DIRS = ['ui', 'locales', 'store', 'migrations'];
const SOURCE_ONLY = ['package.json', 'pnpm-lock.yaml', 'src', 'tests'];
const REQUIRED = ['manifest.json', 'README.md', 'CHANGELOG.md', 'LICENSE', 'store/listing.json'];
const RUNTIME_TYPES = /\.(html|css|js|mjs|json|png|webp|woff2|md)$/;
const LIFECYCLE = ['preinstall', 'install', 'postinstall', 'preprepare', 'prepare', 'postprepare',
  'prepublish', 'prepublishOnly', 'prepack', 'postpack', 'publish', 'postpublish', 'dependencies', 'pnpm:devPreinstall'];

/** @type {Record<string, { read: (b: Buffer) => { width: number, height: number }, width: number, height: number, max: number }>} */
const ASSETS = {
  icon: { read: pngSize, width: 512, height: 512, max: 512 * KiB },
  thumbnail: { read: webpSize, width: 640, height: 360, max: 256 * KiB },
  banner: { read: webpSize, width: 1600, height: 600, max: 1024 * KiB },
  screenshot: { read: webpSize, width: 1280, height: 720, max: 1024 * KiB },
};

export const isPackaged = (path) => PACKAGED_FILES.includes(path) || PACKAGED_DIRS.includes(path.split('/')[0]);

/**
 * @param {string} dir module source directory
 * @returns {{ problems: string[], manifest: any, listing: any, files: string[] }} `files` are the packaged paths
 */
export function validateModule(dir) {
  const { files, problems } = listFiles(dir, { maxEntries: LIMITS.files, skip: new Set() });
  const result = { problems, manifest: null, listing: null, files: [] };
  const sizes = new Map(files.map((f) => [f.path, f.size]));

  let total = 0;
  for (const { path, size } of files) {
    total += size;
    const top = path.split('/')[0];
    if (!isSafeRelativePath(path)) problems.push(`unsafe file name: ${path}`);
    if (size > LIMITS.file) problems.push(`file is larger than ${LIMITS.file} bytes: ${path}`);
    if (![...PACKAGED_FILES, ...PACKAGED_DIRS, ...SOURCE_ONLY].includes(top)) problems.push(`unexpected entry: ${path}`);
    if (/\.svgz?$/i.test(path)) problems.push(`SVG is not allowed: ${path}`);
    else if (PACKAGED_DIRS.includes(top) && !RUNTIME_TYPES.test(path)) problems.push(`file type is not allowed: ${path}`);
  }
  if (total > LIMITS.total) problems.push(`module is larger than ${LIMITS.total} bytes`);
  for (const path of REQUIRED) if (!sizes.has(path)) problems.push(`required file is missing: ${path}`);
  // Nothing below reads a tree that already failed the size or link checks.
  if (problems.length) return result;

  const read = (path) => readFileSync(join(dir, path));
  const json = (path) => {
    try {
      return parseStrictJson(read(path));
    } catch (error) {
      problems.push(`${path}: ${error.message}`);
      return null;
    }
  };

  for (const path of sizes.keys()) {
    if (path.split('/').at(-1) !== 'package.json') continue;
    const pkg = json(path);
    for (const name of LIFECYCLE) {
      if (pkg?.scripts && Object.hasOwn(pkg.scripts, name)) problems.push(`${path}: lifecycle script "${name}" is not allowed`);
    }
  }

  const checked = validateManifest(read('manifest.json'));
  problems.push(...checked.problems);
  const listing = json('store/listing.json');
  const listingProblems = listing === null ? [] : schemaProblems('listing', listing);
  problems.push(...listingProblems);
  if (checked.stage !== 'ok' || listing === null || listingProblems.length) return result;

  const manifest = checked.manifest;
  // Stricter than the manifest contract: see ADR-0001.
  if (!isReleaseVersion(manifest.version)) {
    problems.push('published versions must be plain x.y.z with at most 15 digits per number');
  }
  if (listing.moduleId !== manifest.id) problems.push('listing.moduleId differs from the manifest id');
  if (listing.publisher !== manifest.publisher) problems.push('listing.publisher differs from the manifest publisher');
  if (!sizes.has(manifest.runtime.entrypoint) || !isPackaged(manifest.runtime.entrypoint)) {
    problems.push(`entrypoint is not a packaged file: ${manifest.runtime.entrypoint}`);
  }
  if (manifest.icon !== listing.assets.icon) problems.push('manifest.icon and listing.assets.icon differ');

  const assets = [
    ['icon', listing.assets.icon], ['thumbnail', listing.assets.thumbnail], ['banner', listing.assets.banner],
    ...(listing.assets.screenshots ?? []).map((path) => ['screenshot', path]),
  ];
  const listed = new Set();
  for (const [kind, path] of assets) {
    if (path === undefined) continue;
    listed.add(path);
    const spec = ASSETS[kind];
    if (!isSafeRelativePath(path) || !sizes.has(path)) problems.push(`asset is missing: ${path}`);
    else if ((sizes.get(path) ?? 0) > spec.max) problems.push(`${path} is larger than ${spec.max} bytes`);
    else {
      try {
        const { width, height } = spec.read(read(path));
        if (width !== spec.width || height !== spec.height) {
          problems.push(`${path} is ${width}x${height}, expected ${spec.width}x${spec.height}`);
        }
      } catch (error) {
        problems.push(`${path}: ${error.message}`);
      }
    }
  }
  // An unlisted image would ship without any dimension check.
  for (const path of sizes.keys()) {
    if (path.startsWith('store/') && /\.(png|webp)$/.test(path) && !listed.has(path)) problems.push(`unlisted image: ${path}`);
  }

  if (!listing.locales.includes(listing.defaultLocale)) problems.push('defaultLocale is not in locales');
  if (!Object.hasOwn(listing.descriptions, listing.defaultLocale)) problems.push('the default locale has no description');
  for (const [locale, path] of Object.entries(listing.descriptions)) {
    if (!listing.locales.includes(locale)) problems.push(`description for undeclared locale ${locale}`);
    if (!isSafeRelativePath(path) || !sizes.has(path)) problems.push(`description is missing: ${path}`);
    else if ((sizes.get(path) ?? 0) > 64 * KiB) problems.push(`${path} is larger than 64 KiB`);
  }

  // Every Markdown file that ships may be rendered, not only the descriptions.
  for (const [path, size] of sizes) {
    if (!isPackaged(path) || !/\.md$/i.test(path)) continue;
    if (size > 256 * KiB) problems.push(`${path} is larger than 256 KiB`);
    else problems.push(...markdownProblems(read(path)).map((p) => `${path}: ${p}`));
  }

  // Every key the manifest shows to users must exist in the fallback locale.
  const table = `locales/${listing.defaultLocale}.json`;
  if (!existsSync(join(dir, table))) problems.push(`required file is missing: ${table}`);
  else {
    const strings = json(table);
    const { routes = [], actions = [], widgets = [] } = manifest.contributes ?? {};
    const keys = [manifest.nameKey, ...(manifest.permissions ?? []).map((p) => p.reasonKey),
      ...[...routes, ...actions, ...widgets].map((c) => c.titleKey)];
    for (const key of strings === null ? [] : keys) {
      if (!Object.hasOwn(Object(strings), key) || typeof strings[key] !== 'string') problems.push(`${table} lacks ${key}`);
    }
  }

  return { problems, manifest, listing, files: [...sizes.keys()].filter(isPackaged) };
}
