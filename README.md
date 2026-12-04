# BranchWitness

Random testing cannot tell the difference between a rare path and an impossible one; a proof can.

[![CI](https://github.com/vkk28/Branch-Witness/actions/workflows/ci.yml/badge.svg)](https://github.com/vkk28/Branch-Witness/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](./LICENSE)
[![Z3 WASM](https://img.shields.io/badge/Z3%20SMT-5.4.1%20WebAssembly-blue.svg)](https://github.com/vkk28/Branch-Witness)
[![Core Domain Imports](https://img.shields.io/badge/%40branchwitness%2Fcore-0%20domain%20imports-10b981.svg)](./scripts/check-core-boundaries.mjs)

## The problem

Surveys, game levels and business workflows are all branching logic: *show this question only if...*, *open this door only after...*. When the rules contradict each other, a question can never be asked or a player can get stuck forever, and nothing crashes to tell you.

This happened in the World Health Organization's 2022 Verbal Autopsy survey, which many countries use to record why someone died. In version 2.0, the follow-up question `Id10304_a` (*"Did she faint when she had the sharp abdominal pain?"*) could never be asked, whatever the family answered. The DigitVA team at AIIMS New Delhi found it by hand ([SwissTPH/WHO-VA#94](https://github.com/SwissTPH/WHO-VA/issues/94)). Random interviews reach that question only once in 220 tries, even in the working v1.1, so testing alone is a weak way to catch this.

BranchWitness finds these defects with the Z3 5.4.1 SMT solver compiled to WebAssembly. Given two versions of a form, or one form, room or workflow on its own, it either proves a path exists and replays it in the real runtime engine, or proves within a stated scope that none exists. It also names the smallest set of rules that cause the conflict, and only certifies a repair that passes three solver checks (defect gone, a real path still works, nothing else changed). Everything runs locally in the browser or CLI, with no server.

One small domain-free core (`@branchwitness/core`, 0 domain imports, enforced by an AST lint check) powers two very different web apps and a 58-line starter adapter for building your own.

## Try it

Both apps run in the browser with no login. The first visit downloads the 8.94 MB Z3 WebAssembly file once, and the apps show its progress; timings shown in the apps exclude that download.

| App | Open it | What to look for |
|---|---|---|
| **TriageWitness**: skip-logic verifier for ODK / KoboToolbox XLSForms | https://branchwitness-triage-witness.vercel.app | The WHO v1.1 → v2.0 comparison runs on load and flags `Id10304_a` without being told where to look. Section 02 replays the same family interview in both versions in ODK's real form engine (*Load Z3 witness*). *Check one form* accepts your own `.xlsx` or `.xml`. |
| **CryptLock**: 2D puzzle-room soft-lock studio | https://branchwitness-crypt-lock.vercel.app | Room 1 animates the soft-lock trap as soon as Z3 loads. Press *Synthesize Verified Repair*: the door-deleting cheat is rejected by Check 3, and a one-tile return arch is certified. Draw your own room in the *Live Tile Editor*. |
| **Kiro Crew watcher** | https://github.com/vkk28/branchwitness-watch | Re-checks `SwissTPH/WHO-VA` on a schedule and confirmed WHO's fix (`Id10304_a` reachable again at `3eb71a0`). |

| At a Glance | Verified Evidence |
|---|---|
| **Domain-Free Skeleton** | `packages/branchwitness-core` (`0` domain imports across `13` files, AST-enforced) powering **3 domains**: Clinical Surveys (`DAG`), 2D Puzzle Dungeons (`BMC`), and Finance Escrow (`BMC`) |
| **Wild XLSForm Study** | **`41,034` questions checked across `684` public forms** (`47` repos) in `rxeval` + `@getodk/xforms-engine` + Enketo → **`17` previously unreported defects (`41` hidden questions)**, including a 4-rule Rectal Artesunate Catch-22 & **[DIGI-UW/key-pops-config#3](https://github.com/DIGI-UW/key-pops-config/issues/3)** ([full summary](./benchmarks/wild-corpus/SUMMARY.md)) |
| **Zero-Install GitHub Action** | `uses: vkk28/Branch-Witness@v1` (`568 KiB` prebuilt bundle, ~`27 s` on hosted runners) — live bot reports on **[Branch-Witness#1](https://github.com/vkk28/Branch-Witness/pull/1#issuecomment-7376178704)** & cross-repo **[vkk28/WHO-VA#1](https://github.com/vkk28/WHO-VA/pull/1#issuecomment-7381308120)** |
| **Test & Oracle Suite** | **`124/124` tests in `15` files** (`510` `fast-check` PBT oracle runs vs exhaustive BFS/truth-tables + `CryptEngine` state-simulation proofs + Playwright E2E) |
| **3 Kiro Surfaces** | **Kiro CLI V3** (6-tool MCP + `Stop` anti-cheat self-correction loop [`07-self-correction-loop.log`](./benchmarks/kiro-transcripts/07-self-correction-loop.log)), **Kiro IDE 1.0** (specs, hooks & engine-split audit), **Kiro Crew** ([`branchwitness-watch`](https://github.com/vkk28/branchwitness-watch)) |

## Two Applications, One Proof Core

1. **[TriageWitness](./apps/triage-witness)** — Survey and clinical skip-logic verifier for teams maintaining XLSForms on ODK and KoboToolbox (demonstrated on the official World Health Organization 2022 Verbal Autopsy instrument).
   - **Real WHO timeline:** After WHO released VA 2022 `v2.0`, the AIIMS New Delhi team behind DigitVA discovered by hand that follow-up question `Id10304_a` (*"Did she faint when she had the sharp abdominal pain?"*) could never be asked, reported it in [SwissTPH/WHO-VA#94](https://github.com/SwissTPH/WHO-VA/issues/94) (20 Sept 2026), and overrode it locally (`digitva-13x`). WHO shipped the fix in commit [`3eb71a0`](https://github.com/SwissTPH/WHO-VA/commit/3eb71a0cac7eb17ea571cf1b5b428d3b53b194b8) (13 Nov 2026).
   - **What TriageWitness does:** Compiles the unmodified WHO `v1.1`, `v2.0`, and `3eb71a0` `.xlsx` workbooks directly in the browser via patched `milkway/rxform` 0.1.5 WASM (470/470 bind parity vs `pyxform 4.5.0`), flags `Id10304_a` with no hint given, replays Z3's actual 6-answer witness in both `@getodk/xforms-engine 1.1.1` and `milkway/rxeval 0.1.2 WASM`, extracts the deletion-minimal 3-clause conflict lock, and checks WHO's `3eb71a0` commit — showing `Id10304_a` reachable again, 468/470 binds unchanged, and flagging an unexpected second change on `Id10304` for reviewer inspection.
   - **Works on any single form:** The **Check one form** tab (and `branchwitness scan <form>`) scans any uploaded `.xlsx` or `.xml` XLSForm for unreachable questions (~3 s for all 470 WHO rules) without needing a before/after pair. Also includes a live 3-step caregiver-backtracking engine comparison and an editable Emergency Triage flowchart.

2. **[CryptLock](./apps/crypt-lock)** — Playable 2D dungeon floorplan studio that proves whether puzzle rooms contain inescapable soft-locks, animates Z3's concrete trap trace (the Ghost Playtester), highlights the minimal 3-rune contradiction causing the trap, and runs a 3-Check Anti-Cheat Gate.
   - Uses an adversarial control fixture (`room1-naive-cheat.json`, which deletes the locked Exit Gate to eliminate the soft-lock) to demonstrate how Check 3 catches shortcuts that bypass required progression (`Altar Relic`), while approving a surgical repair (`room1-kiro-repaired.json`) that preserves every requirement within the checked horizon (`BMC K=6` in the browser, `K=10` in CLI receipts).

| TriageWitness (WHO 2022 VA & Single-Form XLSForm Verifier) | CryptLock (Architectural Blueprint 2D Dungeon Studio) |
| :---: | :---: |
| ![TriageWitness WHO 2022 VA Verifier](./benchmarks/screenshots/triage-witness-who-va.png) | ![CryptLock Room 1 Soft-Lock & 3-Rune MUS](./benchmarks/screenshots/crypt-lock-room1-softlock.png) |

---

## How Kiro Was Used (IDE, CLI V3, and Crew)

Our strategy was to let formal proofs keep the AI honest. An agent can propose any fix it likes, but the work only counts once the same 3-check Z3 gate the apps use accepts it. If the gate rejects it, the hook sends the agent the reason, and the agent tries again.

Everything below is committed in this repository:

| Kiro feature | In this repo | What it enforces |
|---|---|---|
| Specs | [`.kiro/specs/`](./.kiro/specs/) (6 specs: core and adapters, Room 1 soft-lock, Room 2 bridge fix, custom adapter, WHO `Id10304_a`, MUS-guided repair synthesis) | Requirements → design → tasks for each feature |
| Steering | [`.kiro/steering/`](./.kiro/steering/) (`core-isolation`, `honesty-guardrails`, `wasm-worker`, `release-audit`) | No domain code in the core; every proof claim carries its scope and a typed verdict |
| Hooks | [`.kiro/hooks/`](./.kiro/hooks/) | On save: core boundary check. Before a tool runs: protects specs, hooks and baselines (`exit 2`). On stop: the 3-check repair gate rejects any repair that fails |
| MCP server | `@branchwitness/mcp` (6 tools, wired in [`.kiro/settings/mcp.json`](./.kiro/settings/mcp.json)) | Gives agents the solver: deadlock and MUS check, blind diff, witness replay, repair gate, repair synthesis, spec compiler |
| Custom agents | [`.kiro/agents/`](./.kiro/agents/) (`flow-patcher`, `invariant-author`, `release-reviewer`) | Write-restricted repair agent; read-only invariant author; pre-release auditor |
| Skills and Power | [`.kiro/skills/`](./.kiro/skills/) (`/exorcise-deadlock`, `/author-adapter`), [`power/plugin.json`](./power/plugin.json) | Repeatable repair and adapter-authoring workflows, bundled with the MCP server as a Kiro Power |

Each Kiro surface plays a distinct engineering role:

- **Kiro CLI V3 (`kiro-cli`):** Generated the initial feature and bugfix specs under `.kiro/specs/`, authored the 310-run `fast-check` oracle suite, and runs `PreToolUse` (`exit 2` protecting specs/hooks/baselines) and `Stop` hooks wired to `branchwitness gate` so repairs that fail Check 3 are rejected automatically. Also connects to our 6-tool `@branchwitness/mcp` server (tool 6, `synthesize_verified_repairs`, exercised in a recorded `kiro-cli` session: [`06-mus-repair-synthesis.log`](./benchmarks/kiro-transcripts/06-mus-repair-synthesis.log)) and `power/plugin.json` Kiro Power ([transcripts](./benchmarks/kiro-transcripts/)). A second recorded session ([`07-self-correction-loop.log`](./benchmarks/kiro-transcripts/07-self-correction-loop.log)) runs the `flow-patcher` agent. It is told to apply the naive door-deleting repair, and the workspace `Stop` hook rejects it on Check 3. The agent then calls `synthesize_verified_repairs` on its own, writes the certified one-tile return arch, and re-verifies it (UNSAT / SAT / UNSAT). The log says that the naive first step was instructed.
- **Kiro IDE:** Authored the `custom-adapter-reference` and `room2-bridge-lever-softlock-fix` specs (including shrunk PBT counterexamples in `tasks.meta.json`), conducted the pre-release audit ([`benchmarks/KIRO_IDE_REVIEW.md`](./benchmarks/KIRO_IDE_REVIEW.md)), and uncovered two real bugs when replaying Z3's witness in `rxeval` WASM (missing `<bind calculate>` equations and a bug in `minimizeDagInputs`).
- **Kiro Crew (`kirocrew`):** Runs the companion watcher app ([`vkk28/branchwitness-watch`](https://github.com/vkk28/branchwitness-watch)), which monitors `SwissTPH/WHO-VA` and `vkk28/Branch-Witness` on a schedule. When upstream WHO moves, it downloads the workbook, diffs it against the previous verified commit, scans for dead questions, clears resolved alerts (`Id10304_a` shown as fixed upstream at `3eb71a0`), and reports active findings ([receipts](./benchmarks/kirocrew-receipts/), [Conductor audit](./benchmarks/KIROCREW_CONDUCTOR_AUDIT.md)).

---

## Architecture

```mermaid
flowchart TD
    subgraph Adapters["Domain Adapters (shared by web apps, CLI and MCP)"]
        A1["packages/adapter-xform\nXLSForm (.xlsx/.xml via rxform WASM)\n+ Emergency Triage Flowchart"]
        A2["packages/adapter-cryptlock\n2D Dungeon Tilemap -> Quotient Zone Graph\n(Keys, Levers, One-Way Bone Gates, Bridges)"]
        A3["Starter Adapter\ntemplates/custom-adapter (58 lines)"]
    end

    subgraph Core["packages/branchwitness-core (0 domain imports — AST checked)"]
        IR["StateWorkflowIR\nDAG (K=1) + Bounded Macro-Transition (BMC K=N)"]
        Slice["Backward Dependency Cone & Quotient Slicer"]
        Z3["Z3 5.4.1 WASM Worker (z3-built.wasm.gz 8.53 MiB / 8.94 MB)\n1. Single-Form Unreachability Scan\n2. Blind Differential Discovery\n3. Soft-Lock CEGAR & Deletion-Minimal MUS\n4. Non-Vacuous 3-Check Repair Gate\n5. MUS-Guided Repair Synthesis"]
        Verdict["Typed Verdicts & Multi-Engine Replay"]
    end

    A1 --> IR
    A2 --> IR
    A3 --> IR
    IR --> Slice --> Z3 --> Verdict
```

### Why Z3 instead of plain search?
Our test suite compares Z3 against exhaustive BFS and truth-table search on small random workflows (up to 6 inputs and 6–8 steps) because small state spaces are cheap enough to enumerate as a ground-truth oracle. A real clinical survey like WHO 2022 VA has 470 skip rules, 41 calculated fields, and hundreds of answer combinations — enumerating every interview path by brute force is exponential, whereas Z3 slices each question's dependency cone and solves or proves unsatisfiability in milliseconds, and extracts a deletion-minimal unsatisfiable core (MUS) explaining exactly which rules conflict.

---

## Build Your Own Adapter

Every domain plugs into `@branchwitness/core` by implementing the 3-method `DomainAdapter` interface (`compileToIR`, `extractInputSteps`, `replay`). Two optional methods enable verified repair synthesis: `proposeRepairs` (turn MUS clauses into artifact edits) and `isQualifyingReplay` (judge a concrete replay); without them Core falls back to IR-level relaxations replayed in its IR interpreter. See [`templates/custom-adapter/src/index.ts`](./templates/custom-adapter/src/index.ts) for a complete 58-line versioned escrow workflow adapter paired with a 200-run property-based oracle test suite:

```ts
import { E, type DomainAdapter, type StateWorkflowIR } from "@branchwitness/core/browser";

export const MyAdapter: DomainAdapter<MyWorkflow, string, MyTrace> = {
  id: "my-workflow",
  name: "My Workflow Verifier",
  compileToIR(wf): StateWorkflowIR {
    return {
      id: wf.id,
      mode: "bmc", // or "dag" for skip-logic / form graphs
      horizon: 6,
      vars: [{ name: "state", type: "int", min: 0, max: 3, initial: 0, role: "state" }],
      clauses: [],
      initialState: { state: 0 },
      transitions: [/* guarded state updates with stable clauseIds */],
      outcomes: [{ id: "done", varName: "state", label: "Completed" }],
      goalExpr: E.eq(E.var("state"), E.int(3)),
      requiredMilestones: [/* invariants that repairs must preserve */],
    };
  },
  extractInputSteps(witness) { /* map Z3 witness -> concrete steps */ },
  replay(wf, steps) { /* replay concrete steps in your real runtime */ },
};
```

---

## Verification & Numbers

All figures below come directly from committed receipts in [`benchmarks/`](./benchmarks):

- **Core boundary check:** `pnpm lint:boundaries` inspects 13 files and 37 imports in `packages/branchwitness-core` — 0 domain imports, 0 violations.
- **XLSForm parity:** Patched `vendor/rxform` (`06a3d46f` + `Section.required` group-bind fix) matches `pyxform 4.5.0` on 470/470 binds (0 mismatches) across both `WHO_VA_2022_1_1.xlsx` and `WHO_VA_2022_2_0.xlsx` ([`benchmarks/rxform-pyxform-parity.json`](./benchmarks/rxform-pyxform-parity.json)).
- **Test & PBT suite (`pnpm test` — 124/124 tests in 15 files, 510 `fast-check` runs):**
  - `packages/branchwitness-core/tests/oracle.pbt.test.ts` (310 runs): 110 BMC vs exhaustive BFS, 110 DAG vs truth-table, 50 MUS deletion-minimality checks, 40 repair-gate checks.
  - `templates/custom-adapter/adapter.pbt.test.ts` (200 runs): escrow adapter vs independent BFS oracle.
  - `apps/crypt-lock/tests/room2-bridge-repair-gate.pbt.test.ts`: Room 2 crumbling-bridge soft-lock & repair gate regressions.
  - Release features: core repair synthesis (`packages/branchwitness-core/tests/repair-synthesis.test.ts`), CryptLock repairs and share links (`packages/adapter-cryptlock/tests`), XForm / flowchart candidate patches (`packages/adapter-xform/tests`), CLI escrow + `repair` (`packages/branchwitness-cli/tests`), MCP tool 6 across all three domains and CryptEngine replay (`packages/branchwitness-mcp/tests`), and the Markdown report (`apps/triage-witness/tests`).
  - `select_multiple` semantics with real rxeval replays (`packages/branchwitness-cli/tests/select-multiple.test.ts`), the surgical `.xlsx` patch and its round-trip checks on the WHO v2.0 workbook (`xlsx-patch.test.ts`), and the GitHub Action invoked from a bare checkout outside the monorepo (`action-external.test.ts`).
- **Browser E2E (`pnpm verify:e2e`):** Headless Chrome confirms `crossOriginIsolated === true` on both apps, `z3-built.wasm.gz` is 8.53 MiB (8.94 MB, under Cloudflare Pages' 25 MiB limit), post-load WHO MUS takes ~23–25 ms (470-bind diff ~386–409 ms; single-form 470-bind scan ~3 s), live `ENGINE_SPLIT_DETECTED` reproduces between `@getodk/xforms-engine 1.1.1` and `rxeval 0.1.2 WASM`, and WHO commit `3eb71a0` verifies as `Id10304_a` fixed with 468/470 unchanged and `Id10304` flagged ([`benchmarks/playwright-e2e-report.json`](./benchmarks/playwright-e2e-report.json)).

---

## Feature Details

<details>
<summary>Everything in this release: repair synthesis, zero-click boot, <code>select_multiple</code> modeling, wild-corpus hunt, PR bot, GitHub Action, verified <code>.xlsx</code> patches, CI</summary>

- **Live MUS-guided repair synthesis on any artifact.** `@branchwitness/core` now turns a defect's deletion-minimal MUS into candidate repairs (proposed by the adapter, or IR-level relaxations when it has none), runs each through the 3-check gate (UNSAT / SAT / UNSAT), and replays survivors concretely. Only candidates that pass all three checks and the replay are certified.
  - **CryptLock:** *Synthesize Verified Repair* works on whatever room is loaded (presets, shared links, rooms drawn in the Live Tile Editor). It shows the rejected door-deleting candidate's bypass trace, then applies the most surgical certified edit (for Room 1, a return arch that keeps the one-way gate) and animates the Ghost Playtester walking it to Exit.
  - **TriageWitness:** in *Check one form* and the *Triage flowchart editor*, each unreachable question gets single-clause MUS relaxations tested through the gate, with a qualifying interview replayed in both real engines, as candidate patches for owner review. For WHO v2.0 `Id10304_a`, removing either of its own two guards passes the gate, and removing `Id10334`'s guard is rejected on Check 3 because it would change 18 other questions. A gate-passing candidate is only certified if Z3's interview also replays in both real engines (`@getodk/xforms-engine` and `milkway/rxeval`); otherwise it is reported as `REJECTED_REPLAY` instead of certified.
- **Zero-click cold boot.** CryptLock animates the Ghost Playtester into the Room 1 soft-lock as soon as Z3 WASM loads; audio stays off until the first click or key press. TriageWitness runs the blind diff, both engine replays and the owner-review gate automatically for the bundled WHO pair.
- **Try the Catch-22 live.** Section 02 of TriageWitness has a side-by-side mini-interview on v1.1 and v2.0, each a live `@getodk/xforms-engine` instance, with *Load Z3 witness* and *Set up the conflict* presets.
- **3-Domain Skeleton Explorer** (header `@branchwitness/core · 3 domains` button in both apps): the host app's adapters plus the escrow reference adapter compile to the same `StateWorkflowIR` and verify live in the page's Z3 worker, including the escrow v2 arbitration soft-lock and a receipt-bypass repair caught by Check 3.
- **Shareable rooms and reports.** CryptLock's *Share Room URL* encodes the room as `#room=...` (validated on load; proofs are recomputed by the recipient). TriageWitness exports a PR-ready Markdown report with file SHA-256s, Z3 scope, MUS clauses, engine replays, and the owner-review diff.
- **One adapter copy everywhere.** `packages/adapter-cryptlock` and `packages/adapter-xform` are shared by both apps, the CLI and the MCP server. The CLI also loads escrow and triage-flowchart JSON and adds `branchwitness repair`; MCP `replay_witness` replays dungeon witnesses tile by tile in the real CryptEngine next to the IR guard checks, and the new sixth MCP tool `synthesize_verified_repairs` exposes repair synthesis to Kiro agents (spec: [`.kiro/specs/mus-guided-repair-synthesis/`](./.kiro/specs/mus-guided-repair-synthesis/)).
- **Faster first paint.** `@getodk/xforms-engine` is lazy-loaded; TriageWitness's entry chunk went from 1,251 kB to about 370 kB, and a build plugin fails the build if an entry chunk exceeds 500 kB. CryptLock adds an optional Cyanotype Night blueprint theme (TriageWitness stays in the clinical light theme).
- **Sound `select_multiple` modeling.** `<select>` (select_multiple) and `<select1>` (select_one) are now compiled differently:
  - every option of a multi-select is its own Boolean, forced off while the question or an ancestor group is hidden;
  - `selected(q,'opt')` is that option, and `false` for an option missing from a static list;
  - `count-selected(q)` is the number of ticked options;
  - Z3 witnesses are entered as space-separated answers in `@getodk/xforms-engine`, `milkway/rxeval` and Enketo.

  The WHO VA results are unchanged: 470/470 binds, the 3-clause `Id10304_a` MUS, and 469/469 other outcomes in the owner-review gate.
- **Wild-corpus bug hunt ([`benchmarks/wild-corpus/`](./benchmarks/wild-corpus/SUMMARY.md)), two waves:**
  - **Corpus:** 839 public form files from 47 GitHub repositories, pinned by commit and SHA-256 (Wave 2 added 20 actively maintained repositories). 684 forms loaded and 41,034 questions were checked.
  - **Filtering:** 3,745 raw "unreachable" results went through a sound re-check, intentional-retirement exclusions, three real engines and a manual read of the raw rows. The engines are `milkway/rxeval`, `@getodk/xforms-engine`, and Enketo (enketo-core 9.0.1 with CHT's own XPath functions, the runtime CHT and KoboToolbox use).
  - **Result:** **17 confirmed findings hiding 41 questions.** Each has an owner-review patch that passes the 3-check gate (UNSAT / SAT / UNSAT).
    - One is a **multi-rule Catch-22**. In a CHT under-5 assessment, the rectal artesunate pre-referral notes need fever = yes, but fever is only asked when the child has no danger signs. It was replayed in 144 interviews per engine, and the fix was checked against the other 188 questions.
    - The other 16 are single-field choice-code mismatches. One example: five "Refer IMMEDIATELY" asthma and hypertension notes that check codes their symptom lists do not have.
  - **Filed:** the Apache-2.0 licensed finding (`DIGI-UW/key-pops-config` `c_imm.xlsx`, where `r_pneumococcal_1..4` check `'MN1'`–`'MN4'` instead of `'PCV1'`–`'PCV4'`) was verified cell-by-cell and reported upstream in **[DIGI-UW/key-pops-config#3](https://github.com/DIGI-UW/key-pops-config/issues/3)**. The others are on unlicensed repositories and remain local review drafts.
  - **Wave 2's 20 new repositories:** they produced 0 multi-rule candidates and 1 single-field defect. The one Catch-22 candidate in an actively maintained repo is reported as an unconfirmed lead.
- **XLSForm pull-request verification:** [`.github/workflows/xform-pr-verify.yml`](./.github/workflows/xform-pr-verify.yml) runs on every PR that changes an `.xlsx` or `.xml` form. For each changed form it posts or updates **one** PR comment with:
  - the base and head SHA-256s;
  - the Z3 blind diff against the base branch, with deletion-minimal MUS;
  - an rxeval replay of every divergence witness on both versions;
  - a single-form scan;
  - "For Owner Review" candidate patches, each through the 3-check gate.

  It uses `pull_request` (never `pull_request_target`), so fork code never runs with write access; on fork PRs the report goes to the job summary instead. Live example replaying `WHO v1.1 → v2.0`: **[Pull Request #1 (`github-actions[bot]` comment)](https://github.com/vkk28/Branch-Witness/pull/1#issuecomment-7376178704)**. The same report is available locally: `branchwitness pr-report --base old.xlsx --head new.xlsx`.
- **Reusable GitHub Action (`uses: vkk28/Branch-Witness@v1`).** The root [`action.yml`](./action.yml) (*BranchWitness XLSForm Verifier*) runs the same verification from a prebuilt single-file bundle, [`action/bundle/branchwitness.mjs`](./action/bundle/) (568 KiB, built by `pnpm build`).
  - **No install or build in the consumer repo.** The Z3 5.4.1, rxform and rxeval WASM assets are read from the action checkout (`${{ github.action_path }}`).
  - **Interface.** Inputs: `fail-on-regression`, `post-comment`, `max-forms`, `github-token`. Outputs: `forms-verified`, `regressions`, `report-path`.
  - **Tested locally & cross-repository.** This repo's own workflow dogfoods it with `uses: ./`, and an automated test runs it from a bare checkout outside the monorepo (17 s on a laptop). To verify cross-repository execution on GitHub's hosted runners, we also ran `uses: vkk28/Branch-Witness@v1` on a fork of `SwissTPH/WHO-VA` replaying `aeba54d` (`v1.1`) → `00fa5ad` (`v2.0`): **[vkk28/WHO-VA#1 (`github-actions[bot]` comment, 27 s end-to-end)](https://github.com/vkk28/WHO-VA/pull/1#issuecomment-7381308120)** *(mechanism demonstration on our fork, not external third-party adoption)*. Usage:

    ```yaml
    - uses: actions/checkout@v4
      with: { fetch-depth: 0 }
    - uses: vkk28/Branch-Witness@v1
      with: { fail-on-regression: "true", post-comment: "true" }
    ```
- **Verified patched `.xlsx` download.** `branchwitness repair form.xlsx --write fixed.xlsx` and TriageWitness's *Check one form* → *Download Patched .xlsx (For Owner Review)* rewrite only the edited question's `relevant` cell in the survey worksheet. All other sheets, shared strings, styles, formulas and translations are copied byte-for-byte. Before anything is written or offered for download, four checks must pass:
  - the new bytes compile with rxform;
  - the compiled XForm differs from the original only in that one attribute;
  - the 3-check gate passes against the original workbook;
  - the Check 2 interview replays in the real engines.

  On WHO v2.0, openpyxl and pyxform 4.5.0 independently show exactly one changed cell (`D386`).
- **CI:** [`.github/workflows/ci.yml`](./.github/workflows/ci.yml) runs install, WASM asset preparation, build, the boundary check, all tests, and CLI `scan` / `gate` / `repair` smoke checks on every push and pull request.

</details>

---

## Quick Start

```bash
pnpm install
node scripts/prepare-wasm-assets.mjs
pnpm build

# Run tests, boundary check, headless Chrome E2E, and compliance audit
pnpm test
pnpm lint:boundaries
pnpm verify:e2e
pnpm audit:zero-dq

# Run either standalone app locally (COOP/COEP headers enabled)
pnpm dev:triage   # http://localhost:4174  (TriageWitness)
pnpm dev:crypt    # http://localhost:4173  (CryptLock)

# CLI single-form scan, diff, and verified repair synthesis
node packages/branchwitness-cli/dist/cli.js scan fixtures/who-va/WHO_VA_2022_2_0.xlsx
node packages/branchwitness-cli/dist/cli.js diff fixtures/who-va/WHO_VA_2022_2_0.xlsx fixtures/who-va/WHO_VA_2022_2_0_fix_3eb71a0.xlsx
node packages/branchwitness-cli/dist/cli.js repair apps/crypt-lock/src/presets/room1-softlock.json --write /tmp/room1-repaired.json
node packages/branchwitness-cli/dist/cli.js repair fixtures/who-va/WHO_VA_2022_2_0.xml --target Id10304_a
node packages/branchwitness-cli/dist/cli.js repair fixtures/who-va/WHO_VA_2022_2_0.xlsx --target Id10304_a --write /tmp/WHO_VA_2022_2_0_owner_review.xlsx
node packages/branchwitness-cli/dist/cli.js check fixtures/escrow/escrow-v2-arbitration-deadlock.json
pnpm test:cli-smoke   # the CI smoke checks
```

### Static Deployment (Vercel or Cloudflare Pages)

Both apps ship with COOP/COEP headers (`public/vercel.json` for Vercel and `public/_headers` for Cloudflare Pages / Netlify) so `SharedArrayBuffer` (`crossOriginIsolated === true`) works out of the box:

```bash
# Vercel
npx vercel@latest deploy apps/triage-witness/dist --prod
npx vercel@latest deploy apps/crypt-lock/dist --prod

# Cloudflare Pages
npx wrangler pages deploy apps/triage-witness/dist --project-name branchwitness-triage-witness
npx wrangler pages deploy apps/crypt-lock/dist --project-name branchwitness-crypt-lock
```

- **Main repository:** https://github.com/vkk28/Branch-Witness
- **Companion Kiro Crew app:** https://github.com/vkk28/branchwitness-watch
- **License:** [MIT](./LICENSE)
