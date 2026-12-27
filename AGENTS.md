# Qne Registry - agent instructions

This repository holds publisher records, listings, schemas, validators and the pipeline that turns reviewed source into signed packages and a static catalog.

Product authority: sections 39, 40, 45, 46 and 56 of `docs/specifications/MASTER_SPECIFICATION.md` in the `qne` repository. Signing and package trust: ADR-0003 in `qne`.

## Boundaries

- Everything in a pull request is untrusted input, including build scripts, images and file names.
- PR workflows have a read-only token and no secrets. Never use `pull_request_target` to check out or build PR code. Pin every action to a commit SHA.
- Building and signing are separate jobs. Signing never runs contributed code. Keys never enter the repository, a build runner or a log.
- A published version is immutable. A failed build never changes the live catalog.
- Official module source lives in `qne`. Do not copy it here by hand.
- Community publishing stays closed until gate G6 passes.

## Commands

```
pnpm install --frozen-lockfile
pnpm test
pnpm validate
```

## Rules that always apply

- Work on a feature branch. Conventional Commits, small atomic commits, draft PRs.
- No force-push, hard reset, merge, release, visibility change or license choice without the owner's explicit approval.
- Never download model weights, tokenizers, OCR data or datasets, directly or through a dependency's build script or default feature. Mock-based results are never reported as real-model results.
- Never commit secrets, personal data or user databases. Never log payloads, tokens or user text.
- Claim only what was run. A result needs its command and output recorded; anything skipped, blocked or unmeasured is written down as such.
- A change to approved product scope needs the owner's approval. A reversible technical decision needs an ADR.
- Add a dependency only when it is used. Record why in the PR.
