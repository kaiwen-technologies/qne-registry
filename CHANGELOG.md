# Changelog

Format: [Keep a Changelog](https://keepachangelog.com/). Versioning: SemVer.

## [Unreleased]

### Added
- The build describes each new package (CycloneDX) and itself (SLSA provenance), unsigned.
- `scripts/verify-release.js` tells before a publication whether clients would accept it. The trust vectors shared with `qne` are vendored and tested.
- Engineering governance.
- Listing, publisher, revocation, root and catalog schemas; vendored module manifest contract.
- Module, publisher and pull request validators.
- Deterministic `.wmod` packer, catalog generation and DSSE signing.
- PR validation workflow, unpublished build-and-sign workflow, workflow linter.
