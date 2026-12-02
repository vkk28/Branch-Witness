# Kiro IDE Final Release Verification (BranchWitness v4.0)

Date: 2026-12-02. Run with the `/exorcise-deadlock` skill and `#release-audit.md`, covering checklist items 2, 3 and 4. Items 1 (repo hygiene) and 5 (Playwright `crossOriginIsolated`, `dist/_headers`) were not run in this review.

The `branchwitness-mcp` tools are not exposed directly in this Kiro session. I called them over stdio with a temporary MCP SDK client that launched `node packages/branchwitness-mcp/dist/server.js`, the same command as `.kiro/settings/mcp.json`. The client listed all 5 tools. The server process exited after the run, and the temporary client was deleted.

All timings are local Z3 solve time in Node after the one-time `z3-built.wasm.gz` load.

## 1. Core isolation: PASS

- `node scripts/check-core-boundaries.mjs`: `11 files, 28 imports inspected, 0 domain imports, 0 violations` (exit 0).
- Independent grep of `packages/branchwitness-core/src` for imports from `apps/`, `triage-witness`, `crypt-lock`, `rxform`, `rxeval`, `xforms-engine`, `@branchwitness/cli` and `@branchwitness/mcp`: no matches.
- Grep for domain vocabulary (`Id1030*`, `Id1033*`, `DigitVA`, `CryptLock`, `Altar`, `Relic`, `Bone Gate`, `dungeon`, `lever`, `triage`): no matches.
- The only runtime dependency is `z3-solver@5.4.1`.

## 2. 3-Check repair gate (`verify_repair_gate` via MCP)

| Artifact | Mode / scope | Check 1 | Check 2 | Check 3 | Result |
|---|---|---|---|---|---|
| `WHO_VA_2022_2_0_kiro_review.xml` vs baseline `WHO_VA_2022_2_0.xml`, target `Id10304_a`, allowlist `["Id10304_a"]` | DAG, 470 outcomes | UNSAT (181.7 ms) | SAT (181.7 ms); witness `Id10013=yes, Id10019=female, Id10304=yes, Id10313=dk, Id10334=other, ageInYears2=50, isAdult=1` | UNSAT (175.2 ms); 469/469 other outcomes unchanged, `divergentOutcomeIds: []` | PASS, `PROVEN_SAFE_SCOPED` |
| `room1-kiro-repaired.json` | BMC K=10 | UNSAT (175.6 ms) | SAT (175.6 ms), 4 macro-steps | UNSAT (98.7 ms), `altar_relic_required` mandatory before Exit | PASS, `PROVEN_SAFE_SCOPED` |
| `room1-naive-cheat.json` | BMC K=10 | UNSAT | SAT, 2 steps | **SAT** (27.9 ms): `cross_bone_gate_east_4_3`, then `step_exit_Z1` reaches Exit with `hasRelic=false`, violating `altar_relic_required` | REJECTED, `CONFIRMED_SPEC_VIOLATION` (expected) |

All verdicts and check statuses match the stored receipts in `benchmarks/gate-receipts/`. The receipts were not rewritten. Z3 picks a different but valid Room 1 witness order on different runs: the MCP run gave lever, key, relic, exit gate, and the vitest run gave relic, lever, key, exit gate.

### Concrete replay

- **Room 1 repaired:** I replayed the Check 2 witness with `CryptLockAdapter.replay` (real `CryptEngine`) in a temporary vitest file, since deleted. It is valid, with `reachedExit=true`, `hasRelic=true` and `leverOn=true`. The MCP `replay_witness` tool also returns `valid: true`, but it only re-applies the compiled IR updates and does not run `CryptEngine`.
- **Naive cheat:** an exhaustive `CryptEngine` BFS (10,789 states) confirms that Exit is reachable with `hasRelic=false`, so the Check 3 rejection holds in the real engine. However, `CryptLockAdapter.replay` of the Z3 counterexample fails at step 2, `step_exit_Z1` from (5,3) to (7,5). The adapter's macro-step replay can't concretize a trajectory that the engine itself allows. This is an adapter replay gap, not a gate error.
- **WHO VA:** not replayed in a runtime engine during this review. For XForm artifacts, the MCP `replay_witness` tool returns `confirmed: true` without evaluating the form (`packages/branchwitness-mcp/src/server.ts`, XForm branch). It should not be cited as engine replay evidence.

## 3. Screen 1 copy audit against `honesty-guardrails.md`

### Passing

- **`apps/triage-witness`, no spooky copy:** a grep of `src/` and `index.html` for ghost, haunt, exorcis, spook, curse, crypt, soft-lock, rune and kiroween found 0 matches.
- **`apps/triage-witness`, required framing:**
  - Both trace panels are titled "Replay a family interview — WHO 2022 v1.1 / v2.0" (`App.tsx:455`, `:485`).
  - The patch card is titled "Verified Kiro Patch Preview (For Owner Review)" (`:616`) and cites DigitVA `digitva-13x` (`:419`).
  - The findings badge reads "{n}/{N} binds unchanged · Scoped Z3 UNSAT" (`:435`).
- **`apps/crypt-lock`:** Kiroween copy (Ghost Playtester, Exorcise Soft-Lock, Rune Lock, curse) appears only in this app. The verdict pill reads "Scoped Z3 UNSAT" next to "BMC K={horizon}" (`App.tsx:522-527`).
- **Both apps:** the header timing badges carry a post-load label: "(post-load)" in triage-witness (`:295`) and "ms local solve (post-load)" in crypt-lock (`:352`). Both show a cold-load progress bar with a percentage (triage `:305-316`, crypt `:366-376`).

### Findings (original audit; see Resolution below)

1. **The WASM size figure is inconsistent.** `z3-built.wasm.gz` is 8,940,697 bytes, which is 8.94 MB or 8.53 MiB.
   - Both apps label it "8.53 MB" (triage `:310`, `:793`; crypt `:371`, `:675`). That is the MiB value with the MB unit.
   - `honesty-guardrails.md` and `AGENTS.md` say "9.05 MB", which matches neither.
   - Fix: use "8.94 MB" or "8.53 MiB" everywhere.
2. **Some timing copy lacks the post-load label.**
   - Fixed sub-100 ms claims with no label: triage-witness "re-proves … in <25 ms!" (`:694`) and crypt-lock "Z3 re-proves in <40 ms" (`:488`).
   - Raw ms readouts with no label: triage `:502`, `:651`, `:719`; crypt `:553`, `:619`; crypt status log `:144`, `:156`, `:163`.
3. **The triage patch card claim is unscoped.** "proves via Z3 UNSAT that all 469 other WHO 2022 VA binds stay mathematically untouched" (`:619-621`) has no scope attached. It should add "DAG blind diff across 470 outcomes, Scoped Z3 UNSAT", as `.kiro/specs/who-va-id10304a/bugfix.md` Expected Behavior 5 requires.
4. **The triage verdict badge shows `CONFIRMED_DEADLOCK` for the `Id10304_a` divergence.** The badge (`:433`) renders the core verdict. Core maps `BECAME_UNREACHABLE` to `CONFIRMED_DEADLOCK` (`packages/branchwitness-core/src/solver.ts:656-660`), but the bugfix spec classifies this finding as `CONFIRMED_DIVERGENCE`. This is the known open item that the bugfix spec tracks as core tasks 4.6.
5. **Minor:** a crypt-lock status-log line says "Altar Relic mathematically mandatory!" (`:303`) without K=10. The verdict card on the same screen does show K.

## Summary

- **Core isolation:** passes.
- **Repair gates:** all three results match the release checklist. The WHO VA `Id10304_a` and Room 1 repairs pass UNSAT / SAT / UNSAT. The naive cheat fails Check 3 with a SAT relic-bypass trace. All of these claims are scoped to the DAG cone of 470 outcomes and to BMC K=10.
- **Copy:** the domain tone separation holds. The timing and size labels in findings 1–3 do not yet meet the guardrails. Fix those before release.

## Resolution & Final Sign-Off (2026-12-02)

### Closed

| Finding | Fix | Evidence |
|---|---|---|
| MCP `replay_witness` returned `confirmed: true` for XForms without evaluating | `packages/branchwitness-mcp/src/server.ts` now loads `vendor/rxeval-wasm/pkg-node/rxeval_wasm.js` with `createRequire` and calls `replay_sequence_json`. Short names such as `Id10013` resolve to full `<bind nodeset>` paths. Calculated binds are checked, not overwritten. The response includes `engine: "milkway/rxeval 0.1.2 WASM"`, evaluated `relevant` / `values`, `nonRelevantInputs` and a `qualifies` flag. | Called over stdio on the rebuilt server. A full family-interview path gives `Id10304_a` relevant **true** on `WHO_VA_2022_2_0_kiro_review.xml` and on 1.1.1, and **false** on unpatched 2.0. |
| Adapter could not replay the cheat's Check 3 counterexample | `findFloorPath` in `crypt-engine.ts` now falls back to crossing key tiles (change made before this session) | `CryptLockAdapter.replay` of `cross_bone_gate_east_4_3`, `step_exit_Z1` gives `valid: true`, `reachedExit: true`, `hasRelic: false`. The Room 1 repaired witness still replays (`hasRelic: true`). |
| Size figure (8.53 "MB" / 9.05 MB) | Standardized to `8.53 MiB (8.94 MB)`, 8,940,697 bytes, in both apps, `AGENTS.md`, `honesty-guardrails.md`, `README.md`, `METHODOLOGY.md`, `DEVPOST_SUBMISSION.md`, the DQ-06 label and the `prepare-wasm-assets.mjs` comment | Grep finds no remaining "8.53 MB" or "9.05 MB" in those files. All four `z3-built.wasm.gz` copies are 8,940,697 bytes. |
| Unlabeled timings | Triage-witness MUS badge, gate total, flowchart SAT badges and the `<25 ms` claim now say "post-load". Crypt-lock was relabeled before this session. | Strings are present in the built `dist` bundle |
| Unscoped 469-bind claim | Patch card now reads "proves across the 470-outcome modeled DAG (Scoped Z3 UNSAT) that all 469 other WHO 2022 VA binds remain unchanged." | Present in `dist` |
| `CONFIRMED_DEADLOCK` on the divergence badge | When `kind === "BECAME_UNREACHABLE"`, the badge reads `CONFIRMED_DIVERGENCE · BECAME_UNREACHABLE (CONFIRMED_DEADLOCK)`. This is a UI change only; core still returns `CONFIRMED_DEADLOCK` (core tasks 4.6). | Present in `dist` |

### Verification run

- `pnpm build`: exit 0.
- `pnpm lint:boundaries`: 0 domain imports, 0 violations.
- `pnpm test`: 47/47 passed, 3 files.
- `pnpm verify:e2e`: `passed: true`, `crossOriginIsolated` true on both apps, no page errors.
- `pnpm audit:zero-dq`: 10/10.

### Open after the first resolution (all closed in "Final Closure" below)

1. **The Z3 Check 2 witness for `Id10304_a` is not a genuine path in the real engine.**
   - Replayed in rxeval, the gate's witness gives `Id10304_a` relevant **false** with `qualifies: false` on every form version.
   - It answers `Id10304`, `Id10313` and `Id10334`, but rxeval evaluates all three as non-relevant.
   - It also sets the calculated fields `ageInYears2` and `isAdult` directly. The engine computes `NaN` and `0` from them instead.
   - The DAG cone does not constrain the relevance of the input questions themselves, so the witness satisfies the model but not the form.
   - The Check 2 SAT verdict stands for the modeled DAG only. The genuine path cited above was built by hand. It was not synthesized by Z3.
2. **`apps/crypt-lock` does not type-check.** `tsc --noEmit` reports 7 errors in `App.tsx`, because `DomainAdapter.replay` may return a `Promise`. The errors predate this session and are present in `HEAD`. `vite build` does not type-check, so the build still passes.
3. **Minor:**
   - `vendor/rxeval-wasm/pkg-node/` is git-ignored, so a fresh clone must rebuild it before XForm replay works. The server reports a clear error when it is missing.
   - `.kiro/specs/room2-bridge-lever-softlock-fix/design.md` still says "9.05 MB". It was not edited, since spec files are protected.
   - E2E `randomControlZeroOf220` is `false`, as it is in the committed report. The `passed` flag does not include it.

**First sign-off (superseded):** all six findings from the original audit were closed, and item 1 above was left open.

## Final Closure (2026-12-02)

### 1. The Z3 witness for `Id10304_a` now qualifies in real rxeval

**Root causes.** There were two. The first diagnosis above was partly wrong: `forward_fill` clauses were already in the cone.

- **Calculated nodes were free solver inputs.** Z3 could set `isAdult = "1"` and `ageInYears2 = 50` directly.
- **The core witness minimizer returned assignments that no model satisfies.** In `minimizeDagInputs` (`packages/branchwitness-core/src/solver.ts`), an input already at its default was pinned without checking. If an earlier reset relied on that input becoming non-default, the final witness was unsatisfiable. That is how `Id10304=yes` survived with neither `Id10314` nor `Id10308` answered.

**Fixes.**

- **Calculate compiler.** New `xform-calculate.ts`, in identical copies at `packages/branchwitness-cli/src/` and `apps/triage-witness/src/adapter/`, wired into both XForm compilers.
  - Every `<bind calculate>` becomes `role: "derived"`.
  - `if()` trees, literals and node references are encoded exactly.
  - A non-relevant calculated node is blank.
  - Arithmetic and unsupported functions are opaque and unconstrained, an over-approximation that keeps UNSAT sound. The one exception is XPath NaN propagation: date or number arithmetic over an empty operand yields `'NaN'`, and a relational comparison against NaN is false.
  - A derived node that `relevant` expressions compare both as a number and as a string stays unconstrained.
- **Minimizer.** It now keeps a full Z3 model as the invariant and re-reads the model after every successful reset, so the returned witness always extends to a model. The change is domain-agnostic.
- **Compiler parity.** On all three WHO fixtures, the browser and CLI compilers produce identical derived variables (41), identical inputs and the same SAT/UNSAT status for `Id10304_a`. Input variable order is identical too. Witnesses can differ between runs only in an equally valid choice that Z3 makes. On the patched form one run returned `Id10314=no` and another `Id10314=dk`. Both satisfy `Id10304`'s relevance (`no`, `ref` or `dk`).

**Evidence.** I ran `verify_repair_gate` over MCP stdio, then piped its Check 2 `witnessInputs` unedited into `replay_witness`.

| Form | Engine | `Id10304_a` relevant | `qualifies` | Hidden answered inputs |
|---|---|---|---|---|
| `WHO_VA_2022_2_0_kiro_review.xml` (patched) | milkway/rxeval 0.1.2 WASM | **true** | **true** | none |
| `WHO_VA_2022_1_1.xml` | same | true | true | none |
| `WHO_VA_2022_2_0.xml` (unpatched) | same | false | false | none |

- **Witness (Z3, unedited):** `Id10013=yes, Id10019=undetermined, Id10304=yes, Id10313=yes, Id10314=no, age_group=adult`. It contains no calculated fields. `Id10019=undetermined` is valid: the pregnancy section is shown for `female` or `undetermined`.
- **Gate:** still `PROVEN_SAFE_SCOPED`, with Check 1 UNSAT (210.8 ms), Check 2 SAT (210.8 ms) and Check 3 UNSAT (310.4 ms), 469/469 other outcomes unchanged.
- **Receipt:** `benchmarks/gate-receipts/who-va-id10304a-gate.json` was regenerated from the MCP gate output, not hand-edited. Only the witness and timings changed.

### 2. `apps/crypt-lock` type-checks

The four `CryptLockAdapter.replay(...)` calls in `App.tsx` are now awaited, since `DomainAdapter.replay` may return a Promise. `pnpm --filter @branchwitness/crypt-lock exec tsc --noEmit` exits 0, and so does triage-witness.

### 3. rxeval Node build is trackable

Deleted `vendor/rxeval-wasm/pkg-node/.gitignore`, which wasm-pack had generated as `*`. `git check-ignore` now clears all 5 files (1.19 MB `.wasm`). They show as untracked until committed.

### Final verification (all exit 0)

- `pnpm build`
- `pnpm --filter @branchwitness/crypt-lock exec tsc --noEmit`
- `pnpm lint:boundaries`: 0 domain imports, 0 violations.
- `pnpm test`: 47/47 passed. This includes the Room 1 live-vs-stored receipt checks and the core Z3-vs-oracle PBT suite, both run after the minimizer change.
- `pnpm verify:e2e`: `passed: true`, `crossOriginIsolated` true on both apps, no page errors, WHO repair gate PASSED.
- `pnpm audit:zero-dq`: 10/10.

### Notes (not findings)

- **Slower WHO timings.** The derived clauses enlarge the WHO cone from 45 to 66 variables. The E2E triage badge measured MUS 23.81 ms and diff 385.89 ms post-load. The previous run measured 12.15 ms and 268.93 ms. `README.md` still cites "12.3–14.2 ms".
- **Historical records.** `benchmarks/KIRO_RELEASE_AUDIT.md` and the original tables above still quote the old witness as a record of that run. `.kiro/specs/` was left untouched as instructed, including the old witness in `who-va-id10304a/bugfix.md` and "9.05 MB" in `room2-bridge-lever-softlock-fix/design.md`.
- **Random-sampling flag.** E2E `randomControlZeroOf220` is still `false`, as in the committed report. The `passed` flag does not include it.

**Final sign-off:** all actionable findings are closed and verified green. The scoped claims hold: BMC K=10 for CryptLock, and the DAG cone of 470 modeled outcomes for WHO VA. The Check 2 witness Z3 synthesizes for `Id10304_a` is now a qualifying family-interview path in the real rxeval engine.
