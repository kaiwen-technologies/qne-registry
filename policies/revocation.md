# Revocation policy

Revoke a release that is malicious, leaks data, has an exploitable flaw or was published without authority.

1. A maintainer adds `revocations/<date>-<module>.json` (`schemas/revocation.v1.schema.json`). `versions` is `*` or a range such as `>=1.0.0, <1.0.3`. The reason is shown to users and must hold no personal data or exploit detail.
2. Merge after review, then build and sign a new catalog.
3. Publish a fixed version under a higher number. Published versions are never replaced.

Revocations are append-only: a catalog keeps every earlier entry. Offline clients do not learn of them until they refresh.

A leaked signing key is not a module revocation: rotate it with a new root signed by the old and new root keys (ADR-0003 in `qne`).
