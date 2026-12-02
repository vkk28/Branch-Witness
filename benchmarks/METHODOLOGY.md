# BranchWitness v4.0 — Verification & Benchmark Methodology

This document records the exact pinned versions, verification oracles, measurement methodology, and epistemic scope bounds for all BranchWitness v4.0 claims.

## 1. Pinned Runtime & WebAssembly Toolchain
| Component | Version / Commit | Purpose | Raw Size | Gzipped |
| :--- | :--- | :--- | :---: | :---: |
| **`z3-solver`** | `5.4.1` (npm) | Client-side SMT solver (Web Worker + Node CLI with `killThreads`) | 37.39 MB | **8.53 MiB (8.94 MB)** |
| **`milkway/rxform`** *(patched)* | `0.1.5` @ `06a3d46f` + `Section.required` group-bind patch | Browser `.xlsx` → ODK XForm XML compiler (`470/470` parity vs `pyxform 4.5.0`) | 874 KB | **438.2 KB** |
| **`milkway/rxeval`** | `0.1.2` @ `a1a6ffa3` (`regex` feature) | Rust XForms logic evaluator compiled to WASM | 1.1 MB | **430.8 KB** |
| **`@getodk/xforms-engine`** | `1.1.1` (npm) | Reference reactive ODK XForms runtime in Chrome | — | — |
| **`pyxform`** *(parity oracle)* | `4.5.0` (Python) | Ground-truth parity reference for `vendor/rxform` | — | — |

## 2. Timing Semantics (Epistemic Honesty)
- **Cold Browser Load:** First visit streams `z3-built.wasm.gz` (8.53 MiB (8.94 MB), well under Cloudflare Pages' 25 MiB static asset limit) inside a dedicated Web Worker under `crossOriginIsolated === true` (COOP `same-origin` + COEP `require-corp`) and decompresses via `DecompressionStream('gzip')`. An explicit cold-load progress bar is displayed.
- **Local Solve Time (Post-Load):** All local solve badges report pure Z3 SMT solving & MUS extraction time *after* the one-time WASM load completes:
  - WHO 2022 VA `Id10304_a` 3-clause deletion-minimal MUS in Chrome (66-variable cone including 41 `<bind calculate>` equations): **~23.8 ms** (full 470-bind diff: **~385.9 ms**)
  - WHO 2022 VA Check 2 qualifying `SAT` witness (Node CLI/MCP, verified `qualifies: true` in real `rxeval 0.1.2 WASM`): **~210.8 ms** (full 3-check gate: **~521.2 ms**)
  - `CryptLock` Room 1 Check 3 Anti-Cheat rejection (`SAT` bypassing `Altar Relic`): **~24–29 ms**
  - `CryptLock` Room 2 Impossible Key Cycle (`UNSAT` + deletion-minimal MUS): **~58 ms**

## 3. Correctness Property Testing (`packages/branchwitness-core/tests/oracle.pbt.test.ts`)
Authored and executed via Kiro CLI V3 (`benchmarks/kiro-transcripts/02-pbt-oracle-suite.log`):
- **P1a — BMC Z3 ≡ Exhaustive BFS State-Graph Oracle (`110` `fast-check` runs):** Compares `checkBmcDeadlocksAndMus` against an independent exhaustive BFS state-space enumerator on `goalReachable`, `deadlockKind` (`NONE`, `UNREACHABLE_GOAL`, `REACHABLE_SOFT_LOCK`), and verified trap states (`110/110` exact agreement across `44 NONE`, `52 UNREACHABLE_GOAL`, `14 REACHABLE_SOFT_LOCK`).
- **P1b — DAG Z3 ≡ Exhaustive Truth-Table Oracle (`110` `fast-check` runs):** Compares `checkDagReachabilityAndMus` and `discoverDagDivergences` against a brute-force truth-table evaluator across all input assignments (`110/110` exact agreement).
- **P2 — MUS Deletion-Minimality (`25` DAG + `25` BMC = `50` runs):** Verifies every returned MUS is unsatisfiable on its own and that dropping *any* single `ClauseId` strictly restores satisfiability (`SAT`).
- **P3 — 3-Check Anti-Cheat Gate Soundness (`40` random runs + explicit door-deleting / shortcut / unrelated-outcome regressions):** Verifies every milestone bypass or unintended clinical divergence is rejected on Check 3 (`CONFIRMED_SPEC_VIOLATION`).

## 4. Receipts Directory
- `benchmarks/rxform-pyxform-parity.json` — `470/470` bind parity log for `WHO_VA_2022_1_1.xlsx` & `WHO_VA_2022_2_0.xlsx`
- `benchmarks/kiro-transcripts/` — Verbatim Kiro CLI V3 logs (`01-specs-generation.log`, `02-pbt-oracle-suite.log`, `03-flow-patcher-exorcise.log`)
- `benchmarks/gate-receipts/` — `PreToolUse` `exit 2` block log, `Stop` hook door-deleting cheat rejection log, and passing 3-check JSON receipts for `CryptLock` Room 1 & WHO `Id10304_a`
- `benchmarks/playwright-e2e-report.json` & `benchmarks/screenshots/` — Headless Chrome verification results & screenshots
- `benchmarks/kirocrew-receipts/` — Real `kirocrew app install`, `enable`, `doctor`, cron list, and live stateful SHA watch scans
- `benchmarks/zero-dq-audit.json` — Automated 10-point Zero-Disqualification Audit receipt
