# Review policy

A green check is necessary, not sufficient (spec 46.3). Someone other than the author reviews every PR; only the owner merges.

Review by hand:

- Any change outside `modules/`: workflows, validators, scripts, schemas, policies, dependencies, `vendor/`. A PR can edit the workflow that checks it.
- A new publisher: confirm the GitHub account and numeric id, and that the name does not imitate another.
- Every `NEW permission` line in the gate output, with its reason text and hosts.
- Module code: remote scripts, obfuscated or minified code, network use, data collection.
- Listing text and images: impersonation, misleading claims.
- `vendor/qne`: regenerate it with `scripts/sync-contracts.js` from the pinned commit and confirm there is no diff. CI cannot do this.

Community publishing stays closed (`communityPublishing: false`) until gate G6 passes.
