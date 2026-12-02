# BranchWitness — Devpost Submission

**Tagline:** Client-side Z3 WebAssembly formal verification skeleton catching unreachable questions in 470-rule WHO medical surveys and soft-locks in 2D puzzle dungeons — locally in the browser, for \$0.

**Live Demos (100% Client-Side, No Login):**
- **TriageWitness (WHO 2022 VA & Single-Form XLSForm Verifier):** https://branchwitness-triage-witness.vercel.app
- **CryptLock (2D Dungeon Soft-Lock & Anti-Cheat Studio):** https://branchwitness-crypt-lock.vercel.app

**Repositories:**
- Core skeleton, both standalone web apps, CLI, MCP server, and Kiro Power: https://github.com/vkk28/Branch-Witness
- Companion Kiro Crew app (`branchwitness-watch`): https://github.com/vkk28/branchwitness-watch

---

## Inspiration

Teams maintaining large surveys on ODK and KoboToolbox for public health and humanitarian work rely on hundreds of interdependent skip-logic rules. Random testing cannot tell the difference between a rare path and an impossible one; a formal proof can.

That exact failure happened in the official World Health Organization 2022 Verbal Autopsy (VA) survey. When WHO updated the 470-rule instrument from `v1.1` to `v2.0`, a maternal-mortality follow-up question (`Id10304_a`: *"Did she faint when she had the sharp abdominal pain?"*) silently became mathematically impossible to reach in forward-fill interviews. On 20 Sept 2026, the AIIMS New Delhi team behind DigitVA discovered the lockout by hand before adopting `v2.0`, filed [SwissTPH/WHO-VA#94](https://github.com/SwissTPH/WHO-VA/issues/94), and overrode the rule in their field deployment (`digitva-13x`). WHO shipped the fix on 13 Nov 2026 in commit [`3eb71a0`](https://github.com/SwissTPH/WHO-VA/commit/3eb71a0cac7eb17ea571cf1b5b428d3b53b194b8).

The exact same mathematical structure shows up in game level design: a top-down puzzle room with levers, keys, and one-way gates looks solvable until a player takes a wrong sequence and becomes permanently trapped — and a naive automated fix can eliminate the trap by deleting a locked door and bypassing a required progression item.

## What It Does

BranchWitness is a client-side formal verification skeleton (`@branchwitness/core`) powered by Microsoft's Z3 5.4.1 SMT solver compiled to WebAssembly. The core package maintains zero domain imports (enforced by an AST boundary check) and drives two standalone browser applications plus a 58-line escrow starter adapter (`templates/custom-adapter`) and a companion Kiro Crew watcher:

### 1. TriageWitness (`apps/triage-witness`) — ODK / WHO 2022 VA & Single-Form Verifier
- **Blind differential discovery:** Compiles unmodified official WHO 2022 VA `v1.1` and `v2.0` `.xlsx` workbooks directly in the browser via patched `milkway/rxform` 0.1.5 WASM (470/470 bind parity vs `pyxform 4.5.0`). With no target field supplied, Z3 finds `Id10304_a`, proves the other 469 binds unchanged in the modeled DAG, and extracts the deletion-minimal 3-clause conflict lock in ~23–25 ms post-load.
- **Real dual-engine family-interview replay:** Displays the actual 6-answer witness Z3 synthesized (`Id10013=yes`, `Id10019=undetermined`, `Id10304=yes`, `Id10313=yes`, `Id10314=no`, `age_group=adult`) and replays it live in both `@getodk/xforms-engine 1.1.1` and `milkway/rxeval 0.1.2 WASM` — confirming both engines show `Id10304_a` on `v1.1` and hide it on `v2.0`.
- **Verifying WHO's published fix (`3eb71a0`):** Compares `v2.0` against WHO's byte-identical upstream workbook at commit `3eb71a0`. TriageWitness proves `Id10304_a` is reachable again and 468 of 470 questions are unchanged — and unexpectedly catches that WHO's commit also altered when `Id10304` (the pain question itself) is asked, flagging that side effect for human review. Comparing Kiro's surgical patch against WHO's fix shows they use the identical expression on `Id10304_a` and differ only on `Id10304`.
- **Single-form unreachability scan (`Check one form` tab & `branchwitness scan`):** Any ODK or KoboToolbox form author can upload a single `.xlsx` or `.xml` form (no before/after pair required) and scan every question for dead branches (~3 s for all 470 WHO binds).
- **Live dual-engine backtracking split & flowchart sandbox:** Replays a 3-step caregiver edit live in both engines to surface an `ENGINE_SPLIT_DETECTED` disagreement where `rxeval` retains a stale non-relevant value (`Id10334=yes`) that `@getodk/xforms-engine` clears, plus an editable Emergency Triage flowchart whose skip rules re-verify live in under 25 ms post-load.

### 2. CryptLock (`apps/crypt-lock`) — Architectural Blueprint 2D Dungeon Studio
- Playable immediately with WASD / Arrow keys and procedural WebAudio SFX, plus a live tile editor.
- Translates a 2D dungeon tilemap into a quotient-zone state machine (`StateWorkflowIR` in `bmc` mode), detects reachable soft-locks, animates Z3's concrete trap trace (the Ghost Playtester, 9 grid moves on Room 1), and highlights the deletion-minimal 3-rune contradiction causing the trap.
- **3-Check Anti-Cheat Repair Gate:** Tests an adversarial control fixture (`room1-naive-cheat.json`, which deletes the locked Exit Gate to remove the soft-lock) alongside Kiro's surgical repair (`room1-kiro-repaired.json`). The control fixture passes Check 1 (zero soft-locks) and Check 2 (Exit reachable), then fails Check 3 (`CONFIRMED_SPEC_VIOLATION`) with a concrete counterexample reaching Exit without collecting the mandatory Altar Relic — while Kiro's repair passes all three checks (`UNSAT` / `SAT` / `UNSAT`).

### 3. BranchWitness Watch (`vkk28/branchwitness-watch`) — Companion Kiro Crew App
- Resident Kiro Crew app (`app.json` + MIT `LICENSE` at root) tracking `SwissTPH/WHO-VA` and `vkk28/Branch-Witness`.
- On upstream changes in `SwissTPH/WHO-VA`, downloads the actual workbook at the new commit and previous verified commit, runs Z3 `diff` and `scan`, clears resolved alerts (marking `Id10304_a` as fixed upstream at `3eb71a0`), and surfaces active findings and repair-gate status in its embedded Kiro Crew dashboard card.

## How We Built It (and How We Used Kiro)

BranchWitness is built around three non-overlapping Kiro surfaces:

- **Kiro CLI V3 (`kiro-cli`):** Generated the core specs under `.kiro/specs/`, authored the 310-run `fast-check` oracle suite (`packages/branchwitness-core/tests/oracle.pbt.test.ts`), and enforces `PreToolUse` (`exit 2` blocking unauthorized edits to specs, hooks, and baseline fixtures) and `Stop` hooks wired to `branchwitness gate` so repairs that fail Check 3 cannot complete. Connects to our 5-tool `@branchwitness/mcp` server and `power/plugin.json` Kiro Power.
- **Kiro IDE:** Authored the `custom-adapter-reference` (58-line escrow adapter + 200-run BFS oracle suite) and `room2-bridge-lever-softlock-fix` specs, ran the pre-release audit (`benchmarks/KIRO_IDE_REVIEW.md`), and led the light-theme UI/UX redesign.
- **Kiro Crew (`kirocrew`):** Runs `branchwitness-watch` on a schedule with stateful SHA watermarks, real upstream workbook diffing, Memory lessons, and a Conductor Mode audit (`benchmarks/KIROCREW_CONDUCTOR_AUDIT.md`).

## Challenges & Real Bugs Caught Along the Way

1. **Replaying Z3's witness in a real form engine exposed two bugs in our own solver:** When we replaced a stubbed XForm replay in `@branchwitness/mcp` with real `rxeval 0.1.2 WASM` evaluation, Z3's Check 2 witness for `Id10304_a` initially returned `qualifies: false`. Debugging showed two root causes: 41 `<bind calculate>` fields were unconstrained inputs rather than derived equations (`xform-calculate.ts` fixed this), and `minimizeDagInputs` in `packages/branchwitness-core/src/solver.ts` pinned default values without re-checking satisfiability. Fixing both made Z3's unedited witness qualify cleanly in both real form engines.
2. **470/470 XLSForm parity in Rust/WASM:** Upstream `milkway/rxform 0.1.5` dropped `required` attributes on `begin_group` sections. Patching `Section.required` across `model.rs`, `parser.rs`, `validate.rs`, and `xform.rs` achieved 470/470 exact bind parity against `pyxform 4.5.0` in a 438 KB gzipped WASM binary.
3. **Cloudflare Pages 25 MiB cap and browser worker threads:** Raw `z3-built.wasm` is 37.39 MB. Pre-compressing to `z3-built.wasm.gz` (8.53 MiB / 8.94 MB), streaming via `DecompressionStream('gzip')` in a Web Worker under COOP/COEP `_headers` (`crossOriginIsolated === true`), and calling `killThreads(api.em)` in Node CLI solved both hosting limits and CLI hang issues.
4. **Why Z3 over brute-force search:** Exhaustive BFS and truth-table search work great as our test oracle on small random workflows (510 `fast-check` runs, 0 disagreements), but fail exponentially on 470-rule clinical forms. Z3 slices each outcome's dependency cone, solves in milliseconds, and returns deletion-minimal conflict explanations.

## What's Next

- Publish `@branchwitness/core` and `branchwitness-power` for community XLSForm and workflow verification.
- Add repeat-group cardinality bounds for longitudinal ODK studies and expand single-form scanning across public humanitarian XLSForm libraries.
