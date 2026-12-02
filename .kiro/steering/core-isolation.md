---
inclusion: fileMatch
fileMatchPattern: "packages/branchwitness-core/**"
---

# Core Skeleton Isolation Policy (`@branchwitness/core`)

`packages/branchwitness-core` is the reusable **Skeleton Crew** formal verification core.

## Hard Architectural Rules
1. **Zero Domain Imports:** Files inside `packages/branchwitness-core/src/**` MUST NEVER import from `apps/*`, `templates/*`, `rxform`, `rxeval`, `@getodk/xforms-engine`, or any domain adapter.
2. **Zero Domain Vocabulary:** Do not hardcode clinical field names (`Id10304_a`, `Id10334`, `Id10305`, `DigitVA`), dungeon terms (`CryptLock`, `Altar Relic`, `Bone Gate`), or app names inside `packages/branchwitness-core/src/**`.
3. **One Unified IR:** Express all single-pass guarded workflows (`mode: "dag"`) and bounded state transition systems (`mode: "bmc"`) through `StateWorkflowIR`, `IRVar`, `IRClause`, `IRTransition`, and `DomainAdapter`.
4. **Automated Enforcement:** Every save to `packages/branchwitness-core/**` is verified by `node scripts/check-core-boundaries.mjs` (`.kiro/hooks/post-file-save-boundary.json`).
