# Architecture

```
source PR -> validate (untrusted, no secrets) -> human review -> merge
          -> build from the immutable commit (no secrets) -> digest, SBOM, provenance
          -> sign (protected, runs no contributed code) -> release artifact -> signed catalog -> static hosting
```

The client trusts signatures rooted in the Qne core, not the hosting location. Schemas owned by `qne` are vendored with their source commit and digest.

| Stage | Code |
|---|---|
| validate | `validators/`, `scripts/check-pr.js` (base code, head files) |
| pack | `scripts/pack.js` |
| catalog | `scripts/catalog.js`, `scripts/build-release.js` |
| describe | `scripts/attest.js`: SBOM of each new package, provenance of the build, both unsigned |
| sign | `scripts/sign.js`, `scripts/dsse.js` (Node built-ins only) |
| check | `scripts/verify-release.js`, `scripts/client.js`: would clients accept it? |

Release upload, catalog hosting and signed provenance are not built. See `docs/PUBLISHING.md`.
