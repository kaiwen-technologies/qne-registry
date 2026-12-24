# ADR-0001: Publishing rules of the registry

Status: Accepted. Date: 2026-12-24. All of these are reversible and only restrict what may be published.

## Decisions

1. **Module ids.** `modules/community/<publisher>/<name>` must be `<publisher>.<name>`; `modules/official/<name>` must be `official.<name>`. This reserves `official.` and stops two publishers claiming one id.
2. **Official publishers** are listed in `policies/publishing.json`, read from the base branch. A publisher record cannot declare itself official.
3. **Release versions are plain `x.y.z`.** Rust `semver` ranges skip pre-releases, so a revocation such as `*` would miss `1.0.0-beta`. Pre-releases wait for beta channels (spec 39.3).
4. **Version ranges** are comma-separated comparators without wildcards or build metadata (revocations may also use `*`). npm and Rust read other forms differently; the registry never evaluates ranges.
5. **Every change to a merged module needs a higher version**, listing and documentation included.
6. **`.wmod` entries are stored, not deflated,** so bytes do not depend on the zlib version.
7. **No build step yet.** A module ships static files from `ui/`; `src/` is not compiled. A bundler needs its own sandboxed build design (spec 46) first.
8. **The PR gate runs the base branch's code** over the head's files.
9. **Plain JavaScript with JSDoc types.** Node 22.16 does not strip TypeScript types without an experimental flag.
10. **No look-alike names.** An unofficial publisher's display name may not resemble an official one. The check covers common look-alikes, not all of Unicode.
11. **Every packaged Markdown file** follows the restricted subset, which also refuses email addresses.

## Consequences

Publishing TSX modules, pre-releases and compressed packages each needs a new decision.
