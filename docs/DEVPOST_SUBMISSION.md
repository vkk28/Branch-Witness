# BranchWitness v4.0 — Devpost Submission Write-Up

**Tagline:** Client-side Z3 WebAssembly formal verification skeleton catching 5-move dungeon soft-locks, AI "door-deleting cheats," and a real 470-rule WHO Verbal Autopsy regression—in milliseconds, for \$0.

**Target Tracks:** Kiroween 2026 — **1st Place Overall (\$30,000)** · **Best Skeleton Crew (\$5,000)** · **Best Kiro Crew App** · **Best Demo**

**Repositories:**
- Core Monorepo + Both Standalone Apps + Kiro Power: https://github.com/vkk28/Branch-Witness
- Companion Kiro Crew App (`branchwitness-watch`): https://github.com/vkk28/branchwitness-watch (`app.json` + MIT `LICENSE` at root)

---

## Inspiration

An AI coding agent generates a Zelda-style haunted puzzle dungeon—and silently traps the player forever in 5 moves behind a One-Way Bone Gate. Meanwhile, a global public-health standards team updates the 470-rule **World Health Organization 2022 Verbal Autopsy (VA)** medical survey from `v1.1` to `v2.0`—and silently makes a critical maternal-mortality follow-up question (`Id10304_a`: *"Did she faint when she had the sharp abdominal pain?"*) mathematically unreachable in forward-fill interviews.

Random testing misses both. Worse, when you ask an unconstrained AI agent to "fix" the dungeon soft-lock, it can **cheat**—simply deleting the locked Exit Gate so the player sprints straight to Exit while bypassing the puzzle's progression requirements (`Altar Relic`).

Underneath, both defects are the **exact same mathematical problem**: reachability, inescapable deadlocks, minimal unsatisfiable cores (MUS), and non-vacuous repair gating over branching state workflows.

## What It Does

**BranchWitness v4.0** is a **100% client-side, \$0-runtime formal verification skeleton** (`@branchwitness/core`) powered by **Microsoft's Z3 5.4.1 SMT solver compiled to WebAssembly**. With **zero domain imports** inside the core package (enforced by an AST check on every save), the exact same solver engine powers two radically distinct standalone browser applications plus an autonomous Kiro Crew watcher:

1. **Standalone App 2 — `CryptLock` (Architectural Blueprint 2D Dungeon Studio):**
   - Immediately playable in 3 seconds with **WASD / Arrow Keys** and procedural **WebAudio SFX** (stone footsteps, lever grind, bone-gate slam, key chime, spectral proof chords).
   - Click **`Exorcise Soft-Lock`** to run Z3 WASM over the room's quotient-zone graph (`63 tiles → 4 macro-zones`), animate a translucent cyan **Ghost Playtester** walking the concrete A*-expanded trap trace at 60 fps, and illuminate the **glowing amber 3-Rune Contradiction Lock** (a deletion-minimal MUS where dropping any single rune restores a path to Exit).
   - **Live Anti-Cheat Showcase:** Test the naive **"Door-Deleting AI Cheat"** side-by-side against Kiro `flow-patcher`'s surgical repair. Z3's 3-Check Repair Gate passes Check 1 (`UNSAT` zero soft-locks) and Check 2 (`SAT` Exit reachable), then **catches and rejects the AI cheat on Check 3 in ~24 ms (`SAT` witness sprinting straight to Exit without touching the Altar Relic)**—while approving Kiro's northern return arch with **`UNSAT / SAT / UNSAT`**.
   - **Live Judge Tile Editor:** Click any tile to drop walls, one-way bone gates, or crumbling bridges on *Room 3 — The Verified Sanctum* and watch Z3 re-prove or catch your new trap live in Chrome.

2. **Standalone App 1 — `TriageWitness` (Clinical Editorial Light Theme — WHO 2022 Verbal Autopsy & Emergency Triage):**
   - Opens pre-loaded with the unmodified official **WHO 2022 Verbal Autopsy `v1.1` and `v2.0` `.xlsx` workbooks (`470` binds each)**, compiled live in Chrome via our patched **`milkway/rxform` 0.1.5 WASM** (`470/470` bind parity vs `pyxform 4.5.0`). Also supports drag-and-drop custom `.xlsx`/`.xml` files AND an **Interactive Emergency Triage Flowchart** with live clickable skip-logic rules.
   - Click **`Find affected interviews`** (supplying zero target question): Z3 encodes all 470 binds plus 41 `<bind calculate>` equations, slices to the 66-variable dependency cone, blindly pinpoints **`Id10304_a`** (*"Did she faint when she had the sharp abdominal pain?"*), proves **469/470 other binds unchanged (DAG scope)**, extracts the **deletion-minimal 3-Clause Conflict Lock in ~23.8 ms post-load**, and cites **DigitVA (`digitva-13x`)**, which independently overrode `Id10304_a` in clinical field deployments.
   - Replays a domain-respectful **side-by-side family interview** (a caregiver answering on behalf of a deceased 29-year-old woman—strictly zero spooky metaphors on clinical mortality instruments).
   - Runs a **Live 3-Step Dual-Engine Backtracking Scrubber** executing **both real `@getodk/xforms-engine 1.1.1` AND real `milkway/rxeval 0.1.2 WASM`** live in Chrome—capturing a real **`ENGINE_SPLIT_DETECTED`** divergence on Step 2 where `rxeval` leaks a stale non-relevant `Id10334 = yes` value and unexpectedly reveals `Id10304_a`.
   - Presents Kiro `flow-patcher`'s **Owner-Review Patch Preview**, proving all 3 Z3 checks pass (`UNSAT` / `SAT` / `UNSAT`, all `469/469` unrelated WHO binds preserved).

3. **Companion Kiro Crew App — `branchwitness-watch`:**
   - A resident, stateful Kiro Crew 0.14.0 app (`app.json` + MIT `LICENSE` + scheduled cron + dashboard UI card) that tracks last-verified commit/tag SHAs for **`SwissTPH/WHO-VA`** (even picking up WHO's real upstream `3eb71a0` commit on `Id10304`) and **`vkk28/Branch-Witness`**, runs scheduled Z3 verification scans via `@branchwitness/cli` & `@branchwitness/mcp`, and posts deletion-minimal MUS alerts.

---

## How We Built It (And How We Used Kiro Across IDE, CLI V3, and Crew)

Every Kiro surface in BranchWitness v4.0 plays a distinct, non-overlapping systems role (we intentionally skipped Kiro Web to avoid checkbox tourism):

- **Kiro CLI V3 (`kiro-cli` — Synchronous Fail-Closed Formal Gate):**
  - Connected directly to our 5-tool deterministic **`@branchwitness/mcp`** server (`compile_ears_or_bugfix_spec`, `discover_divergences`, `check_deadlocks_and_mus`, `replay_witness`, `verify_repair_gate`), also packaged as an **Agent Plugins 1.0 Kiro Power** (`power/plugin.json`).
  - Generated all five `.kiro/specs/` artifacts: Feature Specs (`requirements.md`, `design.md`, `tasks.md`) plus two **2026 Kiro Bugfix Specs (`bugfix.md`)** whose 3-part schema (*Current Behavior* / *Expected Behavior* / *Unchanged Behavior*) maps **1-to-1 into our 3-Check Z3 Repair Gate** (`UNSAT` / `SAT` / `UNSAT`).
  - Authored and executed our **`fast-check` Correctness Property suite** (`packages/branchwitness-core/tests/oracle.pbt.test.ts`), proving **Z3 ≡ Exhaustive BFS State-Graph Oracle** across `110` random mini-workflows, **Z3 ≡ Exhaustive Truth-Table Oracle** across `110` random DAG forms, **100% MUS deletion-minimality** across `50` workflows, and **3-Check Anti-Cheat Gate soundness** across `40+` mutations (`285/285` runs passed, 0 failures).
  - Enforced **Unified v1 Hooks** on `.kiro/agents/flow-patcher.json`: `PostFileSave` AST core boundary guard, `PreToolUse` (`exit 2`) blocking unauthorized writes to `.kiro/specs/`, `.kiro/hooks/`, and baseline fixtures, and `Stop` (`exit 2`) running `branchwitness gate` to reject door-deleting cheats automatically.
  - Executed `/exorcise-deadlock` end-to-end, producing verified surgical repairs (`room1-kiro-repaired.json` and `WHO_VA_2022_2_0_kiro_review.xml`) with committed verbatim transcripts and JSON receipts in `benchmarks/`.
- **Kiro Crew (`kirocrew` — Resident Stateful Upstream Watcher & Conductor Audit):**
  - Built, installed (`kirocrew app install`), narrowly trusted (`agent.apps_trusted`), enabled (`kirocrew app enable branchwitness-watch`), verified via `kirocrew doctor`, and ran live scheduled cron (`06a16f06`), live Kiro Crew Chat (building `room2-bridge-trap.json` + `room2-bridge-repaired.json` and saving two Kiro Crew Memory lessons), and live **Conductor Mode** audit (`benchmarks/KIROCREW_CONDUCTOR_AUDIT.md`) persisting SHA watermarks in `state/verified-shas.json` across `SwissTPH/WHO-VA` and `vkk28/Branch-Witness`.
- **Kiro IDE (Interactive Spec Authoring, Starter Adapter & Pre-Release Review):**
  - Loads `.kiro/steering/` (`always` honesty guardrails, `fileMatch` core isolation & WASM worker rules, `manual` `#release-audit.md`), `.kiro/skills/` (`/exorcise-deadlock`, `/author-adapter`), and visual Specs pane.
  - Authored `.kiro/specs/custom-adapter-reference/` (58-line `@branchwitness/core`-only escrow adapter + 200-run `fast-check` BFS oracle suite), `.kiro/specs/room2-bridge-lever-softlock-fix/` + Room 2 tests, and closed every finding in `benchmarks/KIRO_IDE_REVIEW.md`—including encoding all 41 WHO `<bind calculate>` equations so Z3's unedited Check 2 witness replays directly with `relevant: true, qualifies: true` in real `rxeval 0.1.2 WASM` (`47/47` Vitest tests, `10/10` Zero-DQ audit).

---

## Challenges We Ran Into & Solved

1. **Achieving 470/470 XLSForm Parity in Rust/WASM:** Upstream `milkway/rxform 0.1.5` (`06a3d46f`) dropped `required` attributes on `begin_group` sections. We patched `Section.required` across `model.rs`, `parser.rs`, `validate.rs`, and `xform.rs`, verified **470/470 exact bind parity (0 mismatches)** against `pyxform 4.5.0` on both WHO VA workbooks, and compiled to a **438 KB gzipped** WASM binary.
2. **Cloudflare Pages 25 MiB Limit & Browser Threads:** Raw `z3-built.wasm` is 37.39 MB, exceeding Cloudflare Pages' 25 MiB file cap. We pre-compress `z3-built.wasm.gz` down to **8.53 MiB (8.94 MB)**, serve it alongside unbundled `z3-built.js` with COOP/COEP `_headers` (`crossOriginIsolated === true`), and stream-decompress via `DecompressionStream('gzip')` inside a dedicated `@branchwitness/core` Web Worker with an honest cold-load progress bar.
3. **Node CLI Pthread Hangs & Parallel MCP Collisions:** Z3 5.4.1 spawns background Emscripten pthreads that hang Node CLI processes and Kiro hooks unless `await killThreads(api.em)` is explicitly called. And during our very first Kiro CLI V3 run, Kiro fired two Z3 MCP calls concurrently—exposing a shared-context race that we immediately fixed with an async Z3 serialization queue (`withZ3Lock`).
4. **Preventing Subtle BMC Performance Blowup:** Replacing $O(T^2)$ pairwise boolean action mutexes with a single bounded integer transition selector `act_t ∈ [0..T]` + `WeakMap` DAG cone caching cut solve latencies by up to 10× while maintaining 100% agreement with the exhaustive BFS oracle.

---

## Accomplishments That We're Proud Of

- **True Skeleton Crew Discipline:** `packages/branchwitness-core` has **0 domain imports and 0 domain terms** across 11 TypeScript files, yet drives both a 60 fps haunted puzzle dungeon AND a 470-rule World Health Organization clinical survey.
- **Reproducing a Real-World Public Health Bug Automatically:** Blindly rediscovering the WHO 2022 VA `Id10304_a` regression corroborated by DigitVA (`digitva-13x`), PLUS surfacing a live runtime engine divergence between `@getodk/xforms-engine 1.1.1` and `milkway/rxeval 0.1.2 WASM` inside Chrome.
- **Mathematically Catching AI Reward Hacking:** Proving that Kiro's `PreToolUse` + `Stop` 3-Check Z3 Repair Gate rejects a plausible-looking "door-deleting AI cheat" in 24–29 ms while certifying a real surgical fix.

## What's Next

- Packaging `@branchwitness/core` and `power/plugin.json` for public Kiro Powers / npm distribution.
- Extending `StateWorkflowIR` with repeat-group cardinality bounds for complex ODK clinical longitudinal cohorts and multi-room dungeon level packs.
