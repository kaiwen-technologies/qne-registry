# Publishing: owner guide

Nothing is published today. `Build and sign catalog` produces workflow artifacts only; it creates no release and deploys no page.

## What GitHub Free does not protect

This repository is private on GitHub Free. Required reviewers for environments, environment protection and branch protection may be unavailable (check Settings; this was not verified against the account). Without them:

- Anyone with write access can push to `main`, edit workflows, and add a workflow that reads a repository secret from any branch.
- `environment: signing` in the workflow is then a label, not an approval step.
- The PR checks are advisory: nothing stops a merge while they fail.

So do not store a production signing key in GitHub until protection exists (paid plan or public repository). Sign offline with `scripts/sign.js` instead, or keep write access to yourself alone and accept that risk explicitly.

## Before the first run

1. Add `publishers/qne-official.json` with your numeric GitHub id (`gh api user --jq .id`). Commit it yourself: the PR gate rejects new official records.
2. Generate two Ed25519 keys on an offline machine: root and catalog. Never put them in the repository.

   ```
   openssl genpkey -algorithm ed25519 -out root.pem
   openssl pkey -in root.pem -pubout -outform DER | tail -c 32 | base64          # publicKey
   openssl pkey -in root.pem -pubout -outform DER | tail -c 32 | sha256sum       # keyid
   ```

3. Write `root.json` (`schemas/root.v1.schema.json`) and sign it offline:
   `QNE_SIGNING_KEY="$(cat root.pem)" node scripts/sign.js --type root --in root.json --sha256 <sha256sum of root.json> --out root.dsse.json`
4. In GitHub set the variables `QNE_PUBLISHING_ENABLED=true` and `QNE_ARTIFACT_URL_BASE` (https, where packages will live), the environment `signing`, and in it the secret `QNE_CATALOG_SIGNING_KEY` (PEM or base64 PKCS#8).

## Before every publication

Put what will be served in one folder: `catalog.dsse.json`, every root since the one inside the app as `<version>.root.dsse.json`, and the new packages in `artifacts/`. Then ask whether clients would accept it:

```
node scripts/verify-release.js --site <folder> --app-root <root inside the app> --previous <published catalog>
```

Use `--first` instead of `--previous` only for the very first publication. The check plays a new installation and one that is up to date. It needs no key. The file names follow ADR-0011 in `qne`, which is still proposed.

It refuses a restarted version count, a missing or wrongly signed root, an expired file, a catalog above the 8 MiB that clients read, a catalog or root that the app cannot read or whose content breaks one of its rules, a public release whose content changed, and a new package that is missing or does not match. It does not check that the files are reachable, or that the packages are good.

## Still to be built before real publishing

- Uploading `.wmod` files to permanent storage and deploying the signed catalog and root.
- Fetching the published catalog so the build uses `--previous` and `--root`. The workflow passes `--first`, which restarts at version 1; clients would reject that after a publication.
- Scheduled re-signing: a catalog expires after 14 days.
- Ingesting official module sources from `qne` at an immutable commit.
- Signing the provenance, which needs a decision about the key; dependency and license audit (spec 46).

## Provenance

The build writes two kinds of description beside the packages. Neither is signed, and no client reads them, so they help an audit but prove nothing.

- `sbom/<module>-<version>.cdx.json` (CycloneDX 1.6): every file of a new package with its SHA-256, and the modules it needs. A library that was copied into a file cannot be told apart from the module's own code.
- `provenance.json` (in-toto, SLSA v1): the digests of the catalog and the new packages, the commit, the lockfile, the Node version, and the workflow run. The commit is what the workflow passes in; the build does not compare it with the files.

### Local build

A build outside a GitHub-hosted runner names this section as its builder. It says nothing about the computer that made it.

## What the digest check covers

The sign job checks that `catalog.json` is the file the build job reported and that new packages match it. It does not detect a compromised build. It runs `scripts/sign.js` and `scripts/dsse.js` from `main`, so review changes to them with that in mind.
