// Manifest validation: the vendored schema plus the rules in qne
// `crates/core/src/manifest.rs` that a JSON Schema cannot express.
import { parseStrictJson } from './json.js';
import { schemaProblems } from './schema.js';
import { isRange, isVersion } from './semver.js';
import { isSafeRelativePath } from './tree.js';

/**
 * @param {Uint8Array} bytes
 * @returns {{ manifest: any, stage: 'ok' | 'schema' | 'semantic', problems: string[] }}
 */
export function validateManifest(bytes) {
  let manifest;
  try {
    manifest = parseStrictJson(bytes);
  } catch (error) {
    return { manifest: null, stage: 'schema', problems: [`manifest: ${error.message}`] };
  }
  const schema = schemaProblems('manifest', manifest);
  if (schema.length) return { manifest, stage: 'schema', problems: schema };
  // serde reads these two as integers; JSON.parse cannot tell 1.0 from 1.
  if (/"(schemaVersion|dataSchemaVersion)"\s*:\s*\d+[.eE]/.test(Buffer.from(bytes).toString('utf8'))) {
    return { manifest, stage: 'schema', problems: ['manifest: integer fields must be written as integers'] };
  }
  const problems = semanticProblems(manifest);
  return { manifest, stage: problems.length ? 'semantic' : 'ok', problems };
}

function isExactHost(host) {
  const labels = host.split('.');
  const last = labels.at(-1);
  return host.length <= 253 && labels.length >= 2 && /[a-z]/.test(last)
    && !['local', 'localhost', 'internal'].includes(last)
    && labels.every((l) => /^[a-z0-9-]{1,63}$/.test(l) && !l.startsWith('-') && !l.endsWith('-'));
}

/** @returns {string[]} */
function semanticProblems(m) {
  const out = [];
  if (!isVersion(m.version)) out.push('version is not a SemVer version');
  const required = Object.entries(m.dependencies ?? {});
  const optional = Object.entries(m.optionalIntegrations ?? {});
  const ranges = [['sdkRange', m.sdkRange], ['coreRange', m.coreRange], ...required, ...optional];
  for (const [name, range] of ranges) {
    if (!isRange(range)) out.push(`${name}: unsupported version range`);
  }
  if (!isSafeRelativePath(m.runtime.entrypoint)) out.push('runtime.entrypoint is not a safe relative path');
  if (!isSafeRelativePath(m.icon)) out.push('icon is not a safe relative path');
  for (const [id] of [...required, ...optional]) {
    if (id === m.id) out.push('module depends on itself');
  }
  for (const [id] of required) {
    if (Object.hasOwn(m.optionalIntegrations ?? {}, id)) out.push(`${id} is both required and optional`);
  }

  const capabilities = new Set();
  for (const request of m.permissions ?? []) {
    if (capabilities.has(request.capability)) out.push(`${request.capability} is requested twice`);
    capabilities.add(request.capability);
    const hosts = request.hosts ?? [];
    if ((request.capability === 'network.fetch') === (hosts.length === 0)) {
      out.push(`${request.capability}: hosts must be listed for network.fetch and only there`);
    }
    for (const host of hosts) {
      if (!isExactHost(host)) out.push(`${JSON.stringify(host)} is not an exact public host name`);
    }
  }

  const { routes = [], actions = [], widgets = [] } = m.contributes ?? {};
  const ids = (list) => new Set(list.map((c) => c.id));
  const known = { onRoute: ids(routes), onAction: ids(actions), onWidget: ids(widgets) };
  const seen = new Set();
  for (const { id } of [...routes, ...actions, ...widgets]) {
    if (!id.startsWith(`${m.id}.`)) out.push(`${id} is outside the namespace of ${m.id}`);
    if (seen.has(id)) out.push(`${id} is declared twice`);
    seen.add(id);
  }
  const paths = new Set();
  const parents = new Map();
  for (const route of routes) {
    if (paths.has(route.path)) out.push(`route path ${route.path} is declared twice`);
    paths.add(route.path);
    if (route.parentId === undefined) continue;
    parents.set(route.id, route.parentId);
    if (!known.onRoute.has(route.parentId)) out.push(`${route.id} has unknown parent ${route.parentId}`);
  }
  for (const start of parents.keys()) {
    let current = start;
    for (let i = 0; i < parents.size && parents.has(current); i++) current = parents.get(current);
    if (parents.has(current)) out.push(`${start} is in or under a parent cycle`);
  }
  for (const action of actions) {
    if ((action.risk === 'high' || action.risk === 'critical') && !action.requiresConfirmation) {
      out.push(`${action.id} is high risk but not confirmed`);
    }
    if (action.undoActionId && !known.onAction.has(action.undoActionId)) {
      out.push(`${action.id} has unknown undo action ${action.undoActionId}`);
    }
  }
  for (const event of m.activationEvents ?? []) {
    const [kind, id] = event.split(':');
    if (!known[kind].has(id)) out.push(`activation event refers to undeclared ${id}`);
  }
  return out;
}
