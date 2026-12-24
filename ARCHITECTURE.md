# Architecture

```
source PR -> validate (untrusted, no secrets) -> human review -> merge
          -> build from the immutable commit (no secrets) -> digest, SBOM, provenance
          -> sign (protected, runs no contributed code) -> release artifact -> signed catalog -> static hosting
```

The client trusts signatures rooted in the Qne core, not the hosting location. Schemas owned by `qne` are vendored with their source commit and digest.
