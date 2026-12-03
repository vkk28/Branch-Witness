# BranchWitness — Devpost Submission

**Tagline:** Client-side Z3 WebAssembly formal verification skeleton catching unreachable questions in 470-rule WHO medical surveys and soft-locks in 2D puzzle dungeons — locally in the browser, for \$0.

**Live Demos (100% Client-Side, No Login):**
- **TriageWitness (WHO 2022 VA & Single-Form XLSForm Verifier):** https://branchwitness-triage-witness.vercel.app
- **CryptLock (2D Dungeon Soft-Lock & Anti-Cheat Studio):** https://branchwitness-crypt-lock.vercel.app

**Repositories:**
- Core skeleton, both standalone web apps, CLI, MCP server, and Kiro Power: https://github.com/vkk28/Branch-Witness
- Companion Kiro Crew app (`branchwitness-watch`): https://github.com/vkk28/branchwitness-watch

[![CI](https://github.com/vkk28/Branch-Witness/actions/workflows/ci.yml/badge.svg)](https://github.com/vkk28/Branch-Witness/actions/workflows/ci.yml) GitHub Actions runs the build, the core boundary check, 124 tests in 15 files, and 9 CLI smoke checks on every push.

---

## What's New in the Latest Release (try these first)

Both live demos do something useful before you click anything.

- **Zero-click boot, both apps.** CryptLock animates Z3's Ghost Playtester into the Room 1 soft-lock as soon as the solver finishes loading. Audio stays off until your first click or key press. TriageWitness compares the WHO v1.1 and v2.0 workbooks, replays the witness in both engines, and runs the owner-review repair gate automatically, so its Finding, Engine replay and Patch review sections are filled in when you arrive.
- **Live MUS-guided repair synthesis, on maps and forms it has never seen.** Core turns the deletion-minimal MUS of a defect into candidate repairs. Every candidate goes through the 3-Check Repair Gate (UNSAT / SAT / UNSAT), and every survivor is replayed in a real runtime. A candidate is only *certified* if it passes all three checks **and** the replay.
  - **CryptLock:** *Synthesize Verified Repair* works on any loaded room: the presets, a shared link, or a trap you draw in the Live Tile Editor. On Room 1 it first plays the rejected door-deleting candidate reaching Exit without the Altar Relic. It then applies the most surgical certified fix, a return arch that keeps the one-way Bone Gate, and animates the Ghost Playtester walking it in the real CryptEngine.
  - **TriageWitness:** for any unreachable question in *Check one form* or the *Triage flowchart editor*, it tests single-clause relaxations of the MUS and shows the survivors as candidate patches "For Owner Review", each with a qualifying family interview. For WHO v2.0 `Id10304_a`, removing either of its two contradictory guards is certified. Relaxing the guard on `Id10334` instead is **rejected on Check 3: it would change when 18 other questions are asked** (`Id10308`, `Id10310`, `group_maternal`, `deliverytype` and others).
- **Try the Catch-22 live.** Section 02 has a side-by-side mini-interview. WHO v1.1 and v2.0 each run in their own live `@getodk/xforms-engine 1.1.1` instance in your browser. *Load Z3 witness* shows `Id10304_a` asked in v1.1 and locked out in v2.0. *Set up the conflict* then lets you toggle `Id10305` and `Id10334` and watch the question stay locked no matter what you answer.
- **3-Domain Skeleton Explorer.** The `@branchwitness/core · 3 domains` button in either app's header opens it. It shows three unrelated domains compiling to the same `StateWorkflowIR` and verifying live in the page's Z3 worker: a clinical flowchart (DAG), a 2D game level (BMC), and a finance escrow workflow (BMC). Flip escrow from v1 to v2 to see the arbitration soft-lock appear. Apply the bad "close without receipt" repair to watch Check 3 reject it. Ask it to synthesize a verified repair.
- **Shareable rooms.** CryptLock's *Share Room URL* encodes any room, including ones you drew, as `#room=...`. Opening the link recomputes the proof in the recipient's browser; nothing but the layout is trusted, and malformed links are rejected.
- **PR-ready verification reports.** TriageWitness exports a Markdown report with file SHA-256s, the Z3 5.4.1 scope, the MUS clauses, both engine replays, and the owner-review diff with its gate result.
- **Cyanotype Night blueprint mode.** CryptLock has an optional Prussian-blue blueprint theme for the canvas and studio. The default stays Architectural Blueprint Light, and TriageWitness stays in its clinical light theme.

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
- **Candidate patches for owner review:** For each unreachable question, every single-clause relaxation of its MUS is gate-checked against all 470 modeled outcomes and replayed in real engines before it is shown (details above). For an `.xlsx` form, a certified candidate can be downloaded as a round-trip-verified patched workbook.
- **Live Catch-22 mini-interview:** Two live `@getodk/xforms-engine` instances (v1.1 and v2.0) answer side by side as you click.
- **XPath `NaN` semantics for numeric inputs:** An unanswered numeric question or a calculation over a blank operand is modeled as `NaN` (encoded as `-1`). Every relational comparison (`<`, `<=`, `>`, `>=`) against it is false, as in XPath 1.0. Without this, Z3 could treat a blank age as `0 < 12` and synthesize interviews that real engines reject.
- **Markdown verification report export** for pull requests (file SHA-256, Z3 scope, MUS, engine replays, owner-review diff).
- **Live dual-engine backtracking split & flowchart sandbox:** Replays a 3-step caregiver edit live in both engines to surface an `ENGINE_SPLIT_DETECTED` disagreement where `rxeval` retains a stale non-relevant value (`Id10334=yes`) that `@getodk/xforms-engine` clears, plus an editable Emergency Triage flowchart whose skip rules re-verify live in under 25 ms post-load.

### 2. CryptLock (`apps/crypt-lock`) — Architectural Blueprint 2D Dungeon Studio
- Playable immediately with WASD / Arrow keys and procedural WebAudio SFX, plus a live tile editor. On cold boot the Ghost Playtester walks into the Room 1 trap with no clicks.
- Translates a 2D dungeon tilemap into a quotient-zone state machine (`StateWorkflowIR` in `bmc` mode), detects reachable soft-locks, animates Z3's concrete trap trace (the Ghost Playtester, 9 grid moves on Room 1), and highlights the deletion-minimal 3-rune contradiction causing the trap.
- **3-Check Anti-Cheat Repair Gate:** Tests an adversarial control fixture (`room1-naive-cheat.json`, which deletes the locked Exit Gate to remove the soft-lock) alongside Kiro's surgical repair (`room1-kiro-repaired.json`). The control fixture passes Check 1 (zero soft-locks) and Check 2 (Exit reachable), then fails Check 3 (`CONFIRMED_SPEC_VIOLATION`) with a concrete counterexample reaching Exit without collecting the mandatory Altar Relic — while Kiro's repair passes all three checks (`UNSAT` / `SAT` / `UNSAT`).
- **Live repair synthesis on any room:** Presets, shared `#room=` links, and rooms drawn in the editor all work. Room 1: 4 certified repairs, and deleting the Exit Gate is rejected on Check 3. Room 4 (crumbling bridge): the certified best repair reinforces the bridge, the same one-tile edit as the hand-written `room2-bridge-repaired.json`. The concrete CryptEngine replay is part of certification, which is how a lever-modeling bug surfaced and was fixed (Challenge 6).
- **Share Room URL**, **Cyanotype Night** blueprint mode, and the **3-Domain Skeleton Explorer** (escrow v1/v2 live on the same core).

### 3. BranchWitness Watch (`vkk28/branchwitness-watch`) — Companion Kiro Crew App
- Resident Kiro Crew app (`app.json` + MIT `LICENSE` at root) tracking `SwissTPH/WHO-VA` and `vkk28/Branch-Witness`.
- On upstream changes in `SwissTPH/WHO-VA`, downloads the actual workbook at the new commit and previous verified commit, runs Z3 `diff` and `scan`, clears resolved alerts (marking `Id10304_a` as fixed upstream at `3eb71a0`), and surfaces active findings and repair-gate status in its embedded Kiro Crew dashboard card.

### 4. One Skeleton, Shared Adapters, Three Surfaces

- `@branchwitness/core` stays at 0 domain imports (13 files, 37 imports inspected by the AST boundary check). It now includes the domain-agnostic repair-synthesis orchestrator and a solver-independent IR interpreter.
- The grid-room and XForm/flowchart compilers each exist exactly once, in `@branchwitness/adapter-cryptlock` and `@branchwitness/adapter-xform`. Both web apps, the CLI, and the MCP server import them, so the four surfaces cannot drift apart.
- **CLI:** `branchwitness diff | scan | check | gate | repair | compile-spec`. It loads XForms, room JSON, triage flowcharts, escrow workflows and raw IR. `repair --write` saves the best certified repair, and that file passes `gate` independently.
- **6-tool MCP server** (`@branchwitness/mcp`), all auto-approved in `.kiro/settings/mcp.json` and `power/mcp.json`: `compile_ears_or_bugfix_spec`, `discover_divergences`, `check_deadlocks_and_mus`, `replay_witness` (which now also replays room witnesses tile by tile in the real CryptEngine), `verify_repair_gate`, and the new `synthesize_verified_repairs`.
- **Wild-corpus bug hunt, two waves ([`benchmarks/wild-corpus/`](https://github.com/vkk28/Branch-Witness/blob/main/benchmarks/wild-corpus/SUMMARY.md)):**
  - **Corpus:** 839 public form files from 47 GitHub repositories, pinned by commit and SHA-256. They cover verbal autopsy, CHT deployments, malaria, One Health, HIV, nutrition and humanitarian surveys. Wave 2 added 20 actively maintained repositories (pushed on or after 2025-09-01). 684 forms loaded and 41,034 questions were checked.
  - **`select_multiple` modeled soundly.** Each option of a `<select>` is its own Boolean, and `count-selected()` is their sum. Wave 1 had to exclude every multi-select cone; Wave 2 checks them.
  - **Three real engines:** `milkway/rxeval`, `@getodk/xforms-engine`, and Enketo (enketo-core 9.0.1 with CHT's own XPath functions, the runtime CHT and KoboToolbox use). Most CHT forms fail to load in `@getodk/xforms-engine`, so Enketo is what confirmed most new findings.
  - **Result:** **17 confirmed findings hiding 41 questions**, each with an owner-review patch that passes the 3-check gate (UNSAT / SAT / UNSAT).
    - **One multi-rule Catch-22, the WHO `Id10304_a` shape that a single-field linter cannot find.** In a CHT under-5 assessment, the rectal artesunate pre-referral notes require fever = yes and danger signs = yes, but the fever question is only asked when there are no danger signs. Z3 found a 4-rule conflict across 3 questions and groups. It was confirmed in 144 interviews per engine, and the patch was proven to leave the other 188 questions unchanged.
    - **16 single-field choice-code mismatches.** One example: five "Refer IMMEDIATELY" asthma and hypertension notes in an actively maintained repo check codes their symptom lists do not have.
  - **Filed:** the Apache-2.0 licensed finding (`DIGI-UW/key-pops-config` `c_imm.xlsx`, where `r_pneumococcal_1..4` check `'MN1'`–`'MN4'` instead of `'PCV1'`–`'PCV4'`) was verified cell-by-cell and reported upstream in **[DIGI-UW/key-pops-config#3](https://github.com/DIGI-UW/key-pops-config/issues/3)**. The other findings are on unlicensed repositories and remain local review drafts.
  - **Wave 2, reported as it came out:** the 20 new repositories produced 0 multi-rule candidates and 1 single-field defect. The one Catch-22 candidate in an actively maintained repo is listed as an unconfirmed lead, because no single-rule patch shows its note without inverting the note's meaning.
  - 98.6% of the raw solver results were filtered out as model artifacts or intentional retirements; that rate is why nothing is reported straight from the solver.
- **XLSForm PR bot (GitHub Actions):** `.github/workflows/xform-pr-verify.yml` runs on any PR that changes an `.xlsx`/`.xml` form. It posts or updates one PR comment with SHA-256s, the Z3 blind diff against the base branch, the MUS, rxeval replays on both versions, a single-form scan, and "For Owner Review" candidate patches. Live example replaying WHO v1.1 → v2.0: **[PR #1 (`github-actions[bot]` comment)](https://github.com/vkk28/Branch-Witness/pull/1#issuecomment-7376178704)**. It flags `Id10304_a` as newly unreachable, shows the 3-rule conflict, offers the two certified one-condition patches, rejects relaxing `Id10334` for changing 18 other questions, and blocks the broken PR from merging. Locally: `branchwitness pr-report --base old.xlsx --head new.xlsx`.
- **Reusable GitHub Action (`uses: vkk28/Branch-Witness@v1`).** The root `action.yml` (*BranchWitness XLSForm Verifier*) runs the same report from a prebuilt 568 KiB single-file bundle, reading the Z3, rxform and rxeval WASM assets from the action checkout, so another repository needs no install or build step.
  - **Interface.** Inputs: `fail-on-regression`, `post-comment`, `max-forms`, `github-token`. Outputs: `forms-verified`, `regressions`, `report-path`.
  - **Tested locally & cross-repository.** Our workflow dogfoods it as `uses: ./`, an integration test runs it from a bare checkout outside the monorepo (17 s on a laptop), and we verified `uses: vkk28/Branch-Witness@v1` cross-repository on a fork of `SwissTPH/WHO-VA` replaying `aeba54d` (`v1.1`) → `00fa5ad` (`v2.0`): **[vkk28/WHO-VA#1 (`github-actions[bot]` comment, 27 s end-to-end)](https://github.com/vkk28/WHO-VA/pull/1#issuecomment-7381308120)** *(mechanism proof on our own fork)*.
- **Verified patched `.xlsx` download.** *Check one form* → *Download Patched .xlsx (For Owner Review)* in TriageWitness, and `branchwitness repair form.xlsx --write fixed.xlsx`, rewrite only the edited `relevant` cell of the survey sheet; every other part of the workbook is copied byte-for-byte. The file is offered only after four checks pass:
  - the new bytes compile with rxform WASM;
  - the compiled XForm differs only in that attribute;
  - the 3-check gate passes against the original workbook;
  - the qualifying interview replays in both browser engines.

  The reviewer downloads exactly the artifact that was verified.
- **Faster first paint:** `@getodk/xforms-engine` is lazy-loaded. TriageWitness's entry script dropped from 1,251 kB to about 370 kB, and the build fails if an entry chunk passes 500 kB.

## How We Built It (and How We Used Kiro)

BranchWitness is built around three non-overlapping Kiro surfaces:

- **Kiro CLI V3 (`kiro-cli`):** Generated the core specs under `.kiro/specs/`, authored the 310-run `fast-check` oracle suite (`packages/branchwitness-core/tests/oracle.pbt.test.ts`), and enforces `PreToolUse` (`exit 2` blocking unauthorized edits to specs, hooks, and baseline fixtures) and `Stop` hooks wired to `branchwitness gate` so repairs that fail Check 3 cannot complete. Connects to our 6-tool `@branchwitness/mcp` server and `power/plugin.json` Kiro Power. For this release, a `kiro-cli chat` session trusted only the read-only `@branchwitness` tools. It called `synthesize_verified_repairs` on Room 1, Room 4, WHO v2.0 `Id10304_a` and escrow v2, and reported the certified and rejected candidates ([`benchmarks/kiro-transcripts/06-mus-repair-synthesis.log`](https://github.com/vkk28/Branch-Witness/blob/main/benchmarks/kiro-transcripts/06-mus-repair-synthesis.log), receipt [`benchmarks/gate-receipts/mus-repair-synthesis-receipt.json`](https://github.com/vkk28/Branch-Witness/blob/main/benchmarks/gate-receipts/mus-repair-synthesis-receipt.json)). A second recorded session ([`07-self-correction-loop.log`](https://github.com/vkk28/Branch-Witness/blob/main/benchmarks/kiro-transcripts/07-self-correction-loop.log)) runs the `flow-patcher` agent. It is told to apply the naive door-deleting repair, and the workspace `Stop` hook rejects it on Check 3. The agent then calls `synthesize_verified_repairs` on its own, writes the certified one-tile return arch, and re-verifies it (UNSAT / SAT / UNSAT). The log says that the naive first step was instructed.
- **Kiro specs for this release:** [`.kiro/specs/mus-guided-repair-synthesis/`](https://github.com/vkk28/Branch-Witness/tree/main/.kiro/specs/mus-guided-repair-synthesis) covers MUS-guided repair synthesis, the shared adapter packages, the CLI and MCP surfaces, and the Skeleton Explorer. It has EARS requirements, 8 correctness properties mapped to the test files that check them, and the completed task list.
- **Kiro IDE:** Authored the `custom-adapter-reference` (58-line escrow adapter + 200-run BFS oracle suite) and `room2-bridge-lever-softlock-fix` specs, ran the pre-release audit (`benchmarks/KIRO_IDE_REVIEW.md`), and led the light-theme UI/UX redesign.
- **Kiro Crew (`kirocrew`):** Runs `branchwitness-watch` on a schedule with stateful SHA watermarks, real upstream workbook diffing, Memory lessons, and a Conductor Mode audit (`benchmarks/KIROCREW_CONDUCTOR_AUDIT.md`).

## Challenges & Real Bugs Caught Along the Way

1. **Replaying Z3's witness in a real form engine exposed two bugs in our own solver:** When we replaced a stubbed XForm replay in `@branchwitness/mcp` with real `rxeval 0.1.2 WASM` evaluation, Z3's Check 2 witness for `Id10304_a` initially returned `qualifies: false`. Debugging showed two root causes: 41 `<bind calculate>` fields were unconstrained inputs rather than derived equations (`xform-calculate.ts` fixed this), and `minimizeDagInputs` in `packages/branchwitness-core/src/solver.ts` pinned default values without re-checking satisfiability. Fixing both made Z3's unedited witness qualify cleanly in both real form engines.
2. **470/470 XLSForm parity in Rust/WASM:** Upstream `milkway/rxform 0.1.5` dropped `required` attributes on `begin_group` sections. Patching `Section.required` across `model.rs`, `parser.rs`, `validate.rs`, and `xform.rs` achieved 470/470 exact bind parity against `pyxform 4.5.0` in a 438 KB gzipped WASM binary.
3. **Cloudflare Pages 25 MiB cap and browser worker threads:** Raw `z3-built.wasm` is 37.39 MB. Pre-compressing to `z3-built.wasm.gz` (8.53 MiB / 8.94 MB), streaming via `DecompressionStream('gzip')` in a Web Worker under COOP/COEP `_headers` (`crossOriginIsolated === true`), and calling `killThreads(api.em)` in Node CLI solved both hosting limits and CLI hang issues.
4. **Why Z3 over brute-force search:** Exhaustive BFS and truth-table search work great as our test oracle on small random workflows (510 `fast-check` runs, 0 disagreements), but fail exponentially on 470-rule clinical forms. Z3 slices each outcome's dependency cone, solves in milliseconds, and returns deletion-minimal conflict explanations.

5. **Zero-click boot exposed a real concurrency bug in our core.** Starting the blind diff automatically while a user clicked a second action sent two requests to the Z3 Web Worker at once. Both interleaved on the shared Z3 context and failed with "Sort mismatch". The worker now processes requests strictly in order.
6. **Concrete replay caught a modeling bug, and an agreement test now guards it.** The room model used to treat the Courtyard Lever as a flag you set once, but in the real game every step onto the lever tile toggles it. In a recorded `kiro-cli` session ([`06-mus-repair-synthesis.log`](https://github.com/vkk28/Branch-Witness/blob/main/benchmarks/kiro-transcripts/06-mus-repair-synthesis.log)), Z3 proposed a plan that crossed a bridge onto a relocated lever (switching it on) and later walked back onto it (switching it off). The replay showed the Exit Gate still locked, so the candidate was not certified. We then fixed the model in `@branchwitness/adapter-cryptlock`:
   - the lever has both an *activate* and a *deactivate* transition;
   - a gate or bridge that lands on the lever (or an item) applies that tile's effect;
   - a lever that is the only corridor between two chambers becomes its own zone, and entering it toggles the lever.

   A new agreement test (`packages/adapter-cryptlock/tests/lever-model-agreement.test.ts`) replays the shortest trace to every reachable model state in the real engine and requires the same zone, lever position and bridges. It also requires every engine state of bridge-free rooms to exist in the model. Room 4's "move the lever" candidate is now certified on every run. One known gap remains, and it is stated in that test: stepping onto a crumbling bridge and back collapses it in the engine without crossing, and the model does not include that move.

## What's Next

- Publish `@branchwitness/core` and `branchwitness-power` for community XLSForm and workflow verification.
- Add repeat-group cardinality bounds for longitudinal ODK studies.
