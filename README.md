# BranchWitness

Random testing cannot tell the difference between a rare path and an impossible one; a proof can.

BranchWitness is a client-side formal verification skeleton built on Microsoft's Z3 5.4.1 SMT solver in WebAssembly. Every check runs locally in the browser or CLI with zero server cost. A single domain-free core (`@branchwitness/core`, zero domain imports, enforced by an AST lint check) powers two very different standalone web apps plus a 58-line starter adapter for building your own.

[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](./LICENSE)
[![Z3 WASM](https://img.shields.io/badge/Z3%20SMT-5.4.1%20WebAssembly-blue.svg)](https://github.com/vkk28/Branch-Witness)
[![Core Domain Imports](https://img.shields.io/badge/%40branchwitness%2Fcore-0%20domain%20imports-10b981.svg)](./scripts/check-core-boundaries.mjs)

**Live Demos (100% Client-Side, No Login):**
- **TriageWitness (WHO 2022 VA & Single-Form XLSForm Verifier):** https://branchwitness-triage-witness.vercel.app
- **CryptLock (2D Dungeon Soft-Lock & Anti-Cheat Studio):** https://branchwitness-crypt-lock.vercel.app
- **Companion Kiro Crew Watcher Repo:** https://github.com/vkk28/branchwitness-watch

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

## Architecture

```mermaid
flowchart TD
    subgraph Adapters["Domain Adapters (No Shared Domain Code)"]
        A1["TriageWitness Adapter\nXLSForm (.xlsx/.xml via rxform WASM)\n+ Emergency Triage Flowchart"]
        A2["CryptLock Adapter\n2D Dungeon Tilemap -> Quotient Zone Graph\n(Keys, Levers, One-Way Bone Gates, Bridges)"]
        A3["Starter Adapter\ntemplates/custom-adapter (58 lines)"]
    end

    subgraph Core["packages/branchwitness-core (0 domain imports — AST checked)"]
        IR["StateWorkflowIR\nDAG (K=1) + Bounded Macro-Transition (BMC K=N)"]
        Slice["Backward Dependency Cone & Quotient Slicer"]
        Z3["Z3 5.4.1 WASM Worker (z3-built.wasm.gz 8.53 MiB / 8.94 MB)\n1. Single-Form Unreachability Scan\n2. Blind Differential Discovery\n3. Soft-Lock CEGAR & Deletion-Minimal MUS\n4. Non-Vacuous 3-Check Repair Gate"]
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

Every domain plugs into `@branchwitness/core` by implementing the 3-method `DomainAdapter` interface (`compileToIR`, `extractInputSteps`, `replay`). See [`templates/custom-adapter/src/index.ts`](./templates/custom-adapter/src/index.ts) for a complete 58-line versioned escrow workflow adapter paired with a 200-run property-based oracle test suite:

```ts
import { E, type DomainAdapter, type StateWorkflowIR } from "@branchwitness/core";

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

## How Kiro Was Used (IDE, CLI V3, and Crew)

Each Kiro surface plays a distinct engineering role:

- **Kiro CLI V3 (`kiro-cli`):** Generated the initial feature and bugfix specs under `.kiro/specs/`, authored the 310-run `fast-check` oracle suite, and runs `PreToolUse` (`exit 2` protecting specs/hooks/baselines) and `Stop` hooks wired to `branchwitness gate` so repairs that fail Check 3 are rejected automatically. Also connects to our 5-tool `@branchwitness/mcp` server and `power/plugin.json` Kiro Power ([transcripts](./benchmarks/kiro-transcripts/)).
- **Kiro IDE:** Authored the `custom-adapter-reference` and `room2-bridge-lever-softlock-fix` specs (including shrunk PBT counterexamples in `tasks.meta.json`), conducted the pre-release audit ([`benchmarks/KIRO_IDE_REVIEW.md`](./benchmarks/KIRO_IDE_REVIEW.md)), and uncovered two real bugs when replaying Z3's witness in `rxeval` WASM (missing `<bind calculate>` equations and a bug in `minimizeDagInputs`).
- **Kiro Crew (`kirocrew`):** Runs the companion watcher app ([`vkk28/branchwitness-watch`](https://github.com/vkk28/branchwitness-watch)), which monitors `SwissTPH/WHO-VA` and `vkk28/Branch-Witness` on a schedule. When upstream WHO moves, it downloads the workbook, diffs it against the previous verified commit, scans for dead questions, clears resolved alerts (`Id10304_a` shown as fixed upstream at `3eb71a0`), and reports active findings ([receipts](./benchmarks/kirocrew-receipts/), [Conductor audit](./benchmarks/KIROCREW_CONDUCTOR_AUDIT.md)).

---

## Verification & Numbers

All figures below come directly from committed receipts in [`benchmarks/`](./benchmarks):

- **Core boundary check:** `pnpm lint:boundaries` inspects 11 files and 28 imports in `packages/branchwitness-core` — 0 domain imports, 0 violations.
- **XLSForm parity:** Patched `vendor/rxform` (`06a3d46f` + `Section.required` group-bind fix) matches `pyxform 4.5.0` on 470/470 binds (0 mismatches) across both `WHO_VA_2022_1_1.xlsx` and `WHO_VA_2022_2_0.xlsx` ([`benchmarks/rxform-pyxform-parity.json`](./benchmarks/rxform-pyxform-parity.json)).
- **Test & PBT suite (`pnpm test` — 47/47 tests passing, 510 `fast-check` runs):**
  - `packages/branchwitness-core/tests/oracle.pbt.test.ts` (310 runs): 110 BMC vs exhaustive BFS, 110 DAG vs truth-table, 50 MUS deletion-minimality checks, 40 repair-gate checks.
  - `templates/custom-adapter/adapter.pbt.test.ts` (200 runs): escrow adapter vs independent BFS oracle.
  - `apps/crypt-lock/tests/room2-bridge-repair-gate.pbt.test.ts`: Room 2 crumbling-bridge soft-lock & repair gate regressions.
- **Browser E2E (`pnpm verify:e2e`):** Headless Chrome confirms `crossOriginIsolated === true` on both apps, `z3-built.wasm.gz` is 8.53 MiB (8.94 MB, under Cloudflare Pages' 25 MiB limit), post-load WHO MUS takes ~23–25 ms (470-bind diff ~386–409 ms; single-form 470-bind scan ~3 s), live `ENGINE_SPLIT_DETECTED` reproduces between `@getodk/xforms-engine 1.1.1` and `rxeval 0.1.2 WASM`, and WHO commit `3eb71a0` verifies as `Id10304_a` fixed with 468/470 unchanged and `Id10304` flagged ([`benchmarks/playwright-e2e-report.json`](./benchmarks/playwright-e2e-report.json)).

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

# CLI single-form scan and diff
node packages/branchwitness-cli/dist/cli.js scan fixtures/who-va/WHO_VA_2022_2_0.xlsx
node packages/branchwitness-cli/dist/cli.js diff fixtures/who-va/WHO_VA_2022_2_0.xlsx fixtures/who-va/WHO_VA_2022_2_0_fix_3eb71a0.xlsx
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
