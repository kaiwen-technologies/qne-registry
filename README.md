# Qne Registry

The module registry and automated source-first publishing pipeline for Qne.

**Status: pre-alpha engineering.** No catalog is published and community submissions are not open.

```
pnpm install --frozen-lockfile
pnpm test        # types, workflow lint, tests
pnpm validate    # repository content and the vendored contract
node tests/make-interop.js <empty-dir>   # signed sample set for checking a client; throwaway keys
```

| Path | Content |
|---|---|
| `schemas/` | listing, publisher, revocation, root and catalog v1 |
| `vendor/qne/` | module manifest schema and fixtures, pinned by commit and SHA-256 |
| `validators/` | module, manifest, repository and pull request checks |
| `scripts/` | pack, catalog, sign, PR gate, contract sync |
| `publishers/`, `modules/`, `revocations/` | registry content |

Module layout follows spec 40; runtime files are static and live in `ui/`. Examples: `tests/fixtures/`.

[Publishing](docs/PUBLISHING.md) - [Decisions](docs/adr/README.md) - [Review](policies/review.md) - [Revocation](policies/revocation.md)
