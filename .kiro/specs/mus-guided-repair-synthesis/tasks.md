# Implementation Plan: MUS-Guided Repair Synthesis

## Overview

Implementation language: TypeScript. Core gains a domain-agnostic synthesis orchestrator and an IR interpreter; the duplicated compilers move into shared adapter packages; the CLI, MCP server and both apps expose synthesis; a 3-Domain Skeleton Explorer shows the escrow adapter on the same Core. `packages/branchwitness-core` stays free of domain imports and vocabulary. All proof claims are scoped to the checked model (`BMC K=N`, modeled DAG, Scoped Z3 UNSAT).

## Tasks

- [x] 1. Core synthesis and replay
  - [x] 1.1 Add `RepairDefect`, `RepairProposal`, and optional `proposeRepairs` / `isQualifyingReplay` to `DomainAdapter` in `packages/branchwitness-core/src/types.ts`
    - _Requirements: 1.1, 1.4_
  - [x] 1.2 Add `evaluateExpr`, `initialBmcState`, `replayBmcActions` to `packages/branchwitness-core/src/replay.ts`
    - _Requirements: 2.1_
  - [x] 1.3 Implement `synthesizeVerifiedRepairs` with backend injection, IR fallbacks, depth-2 chaining, ranking and status -> Typed_Verdict mapping in `repair-synthesis.ts`; add `nodeRepairBackend`
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7_
  - [x] 1.4 Serialize Web Worker requests in `browser-worker.ts` (fixes "Sort mismatch" under overlapping zero-click requests)
    - _Requirements: 8.1, 8.2_
  - [x] 1.5 Run `node scripts/check-core-boundaries.mjs`: 13 files, 37 imports, 0 domain imports, 0 violations
    - _Requirements: 1.6_
  - [x]* 1.6 Unit tests `packages/branchwitness-core/tests/repair-synthesis.test.ts` (9 tests)
    - **Property 1, 3, 4, 6**

- [x] 2. Shared adapter packages
  - [x] 2.1 Create `packages/adapter-cryptlock` (types, CryptEngine, compiler, presets, repair proposals, share codec); turn `apps/crypt-lock/src/adapter/*` into re-exports
    - _Requirements: 5.1, 5.3_
  - [x] 2.2 Create `packages/adapter-xform` (XForm compiler, calculate encoder, flowchart adapter + interpreter, XForm repair proposals); turn `apps/triage-witness/src/adapter/*` into re-exports
    - _Requirements: 5.2, 5.3_
  - [x] 2.3 Point the CLI artifact loader at the shared packages; delete the CLI's duplicate `xform-calculate.ts`
    - _Requirements: 5.1, 5.2_
  - [x] 2.4 Confirm the WHO v1.1 -> v2.0 CLI diff and scan match the pre-move baseline (verdict, 470/469/469 counts, `Id10304_a`, MUS clause set)
    - **Property 8**
    - _Requirements: 5.4_

- [x] 3. Adapter repair proposals
  - [x] 3.1 CryptLock: MUS clause -> return arch / open gate / reinforce bridge / move item / drop requirement / delete gate, with a 1-4 cost ladder
    - _Requirements: 3.1, 3.5_
  - [x] 3.2 XForm: single-conjunct `relevant` removal with `splitXPathConjuncts`, `rewriteBindRelevant`, and a compile-back guard equality check
    - _Requirements: 4.1_
  - [x] 3.3 Flowchart: single-rule removal and fixpoint interpreter replay
    - _Requirements: 4.4_
  - [x]* 3.4 Tests `packages/adapter-cryptlock/tests/repair-and-share.test.ts` (7) and `packages/adapter-xform/tests/xform-repair.test.ts` (5)
    - **Property 2, 5**

- [x] 4. CLI and MCP
  - [x] 4.1 Add `branchwitness repair [--target] [--write]` and escrow / flowchart artifact loading
    - _Requirements: 6.1, 6.2_
  - [x] 4.2 Move the runner into `packages/branchwitness-cli/src/repair-runner.ts` so CLI and MCP share it
    - _Requirements: 6.1, 6.3_
  - [x] 4.3 Add MCP tool 6 `synthesize_verified_repairs` (read-only, no XForm bodies in output); add it to `autoApprove` in `.kiro/settings/mcp.json` and `power/mcp.json`
    - _Requirements: 6.3, 6.4, 6.5_
  - [x] 4.4 MCP `replay_witness`: CryptEngine tile-by-tile replay next to the IR guard replay, `enginesAgree`
    - _Requirements: 6.6_
  - [x]* 4.5 Tests `packages/branchwitness-cli/tests/cli-release.test.ts`, `packages/branchwitness-mcp/tests/replay-witness.test.ts`, `packages/branchwitness-mcp/tests/synthesize-repairs.test.ts`; `pnpm test:cli-smoke` (9 checks)
    - **Property 7**

- [x] 5. App surfaces
  - [x] 5.1 CryptLock: Synthesize Verified Repair panel; play rejected bypass, then apply and animate the certified repair
    - _Requirements: 3.2, 3.3, 3.4_
  - [x] 5.2 TriageWitness: candidate patches in Check one form and the flowchart editor, "For Owner Review" copy, no spooky metaphors
    - _Requirements: 4.2, 4.5_
  - [x] 5.3 3-Domain Skeleton Explorer in both apps (header button + audit drawer), live escrow parameters, Check 3 on the receipt bypass
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5_
  - [x]* 5.4 Playwright release-feature assertions in `scripts/e2e/release-features.e2e.mjs`

- [x] 6. Evidence
  - [x] 6.1 Record the stdio MCP session across all three domains with `pnpm record:repair-session` -> `benchmarks/kiro-transcripts/06-mus-repair-synthesis.log` and `benchmarks/gate-receipts/mus-repair-synthesis-receipt.json`
    - Room 1: 4 certified, door deletion rejected on Check 3; Room 4: bridge reinforced; WHO `Id10304_a`: 2 certified (rxeval), `Id10334` relaxation rejected on Check 3 (18 outcomes changed); escrow v2: certified, close-without-receipt rejected on Check 3
    - _Requirements: 3.5, 4.3, 6.3_
  - [x] 6.2 Verify `pnpm build`, `tsc --noEmit` on both apps, `pnpm lint:boundaries`, `pnpm test`, `pnpm test:cli-smoke`, `pnpm verify:e2e`, `pnpm audit:zero-dq`

## Notes

- Tasks marked `*` are test tasks.
- Existing `.kiro/specs/*` folders, `.kiro/hooks/*.json`, `.kiro/steering/`, baseline fixtures and existing `*.pbt.test.ts` suites are unchanged by this feature.
