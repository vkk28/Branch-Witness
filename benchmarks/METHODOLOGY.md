# BranchWitness — Verification & Benchmark Methodology

This document records the pinned toolchain versions, verification oracles, measurement methodology, and epistemic scope bounds for all BranchWitness claims.

## 1. Pinned Runtime & WebAssembly Toolchain
| Component | Version / Commit | Purpose | Raw Size | Gzipped |
| :--- | :--- | :--- | :---: | :---: |
| **`z3-solver`** | `5.4.1` (npm) | Client-side SMT solver (Web Worker + Node CLI with `killThreads`) | 37.39 MB | **8.53 MiB (8.94 MB)** |
| **`milkway/rxform`** *(patched)* | `0.1.5` @ `06a3d46f` + `Section.required` group-bind patch | Browser `.xlsx` → ODK XForm XML compiler (`470/470` parity vs `pyxform 4.5.0`) | 874 KB | **438.2 KB** |
| **`milkway/rxeval`** | `0.1.2` @ `a1a6ffa3` (`regex` feature) | Rust XForms logic evaluator compiled to WASM (browser + Node) | 1.19 MB | **430.8 KB** |
| **`@getodk/xforms-engine`** | `1.1.1` (npm) | Reference reactive ODK XForms runtime in Chrome | — | — |
| **`pyxform`** *(parity oracle)* | `4.5.0` (Python) | Ground-truth parity reference for `vendor/rxform` | — | — |

## 2. Upstream WHO 2022 VA Ground-Truth Fixtures
- `fixtures/who-va/WHO_VA_2022_1_1.xlsx` — Official `SwissTPH/WHO-VA` release tag `2022.1.1` (`aeba54d`)
- `fixtures/who-va/WHO_VA_2022_2_0.xlsx` — Official `SwissTPH/WHO-VA` release tag `2022.2.0` (`00fa5ad`), where AIIMS New Delhi / DigitVA reported the `Id10304_a` lockout in [issue #94](https://github.com/SwissTPH/WHO-VA/issues/94) (20 Sept 2026)
- `fixtures/who-va/WHO_VA_2022_2_0_fix_3eb71a0.xlsx` — Byte-identical copy of WHO's upstream fix commit [`3eb71a0`](https://github.com/SwissTPH/WHO-VA/commit/3eb71a0cac7eb17ea571cf1b5b428d3b53b194b8) (13 Nov 2026)
- `fixtures/who-va/WHO_VA_2022_2_0_kiro_review.xml` — Surgical owner-review patch restoring `Id10304_a` while keeping 469/469 other binds unchanged

## 3. Timing Semantics (Epistemic Honesty)
- **Cold Browser Load:** First visit streams `z3-built.wasm.gz` (8.53 MiB / 8.94 MB, 8,940,697 bytes; under Cloudflare Pages' 25 MiB static asset limit) inside a dedicated Web Worker under `crossOriginIsolated === true` (COOP `same-origin` + COEP `require-corp`) and decompresses via `DecompressionStream('gzip')`. An explicit cold-load progress indicator is displayed.
- **Local Solve Time (Post-Load):** All timing badges report local Z3 solving and MUS extraction time *after* the one-time WASM load completes:
  - WHO 2022 VA `Id10304_a` 3-clause deletion-minimal MUS in Chrome (66-variable cone including 41 `<bind calculate>` equations): **~23–25 ms** (full 470-bind diff: **~386–409 ms**)
  - WHO 2022 VA single-form 470-bind unreachability scan (`scanDagReachability` / `branchwitness scan`): **~3 s**
  - WHO 2022 VA Check 2 qualifying `SAT` witness (Node CLI/MCP, replayed `qualifies: true` in real `rxeval 0.1.2 WASM`): **~211 ms** (full 3-check gate: **~521 ms** CLI, **~327 ms** browser)
  - `CryptLock` Room 1 Check 3 Anti-Cheat control rejection (`SAT` bypassing `Altar Relic`): **~16–29 ms** (full 3-check gate: **~174 ms** browser)

## 4. Correctness Property Testing (`pnpm test` — 47/47 tests, 510 `fast-check` runs)
- **`packages/branchwitness-core/tests/oracle.pbt.test.ts` (310 `fast-check` runs, authored via Kiro CLI V3):**
  - P1a — BMC Z3 ≡ Exhaustive BFS State-Graph Oracle (110 runs)
  - P1b — DAG Z3 ≡ Exhaustive Truth-Table Oracle (110 runs)
  - P2 — MUS Deletion-Minimality (25 DAG + 25 BMC = 50 runs)
  - P3 — 3-Check Repair Gate Soundness (40 random runs + explicit shortcut & unrelated-outcome regressions)
- **`templates/custom-adapter/adapter.pbt.test.ts` (200 `fast-check` runs, authored via Kiro IDE):** Compares the 58-line escrow starter adapter against an independent exhaustive BFS oracle across deadlocks and repair gates.
- **`apps/crypt-lock/tests/room2-bridge-repair-gate.pbt.test.ts` (authored via Kiro IDE):** Bug-condition exploration, preservation properties, and 3-check repair gate regressions for the Room 2 crumbling-bridge soft-lock.

## 5. Receipts Directory
- `benchmarks/rxform-pyxform-parity.json` — 470/470 bind parity log for `WHO_VA_2022_1_1.xlsx` & `WHO_VA_2022_2_0.xlsx`
- `benchmarks/kiro-transcripts/` — Verbatim Kiro CLI V3 logs
- `benchmarks/gate-receipts/` — `PreToolUse` `exit 2` block log, `Stop` hook control rejection log, and passing 3-check JSON receipts
- `benchmarks/playwright-e2e-report.json` & `benchmarks/screenshots/` — Headless Chrome E2E results and full-page screenshots
- `benchmarks/KIRO_IDE_REVIEW.md`, `benchmarks/KIRO_INVARIANT_REVIEW.md`, `benchmarks/KIRO_RELEASE_AUDIT.md`, `benchmarks/KIROCREW_CONDUCTOR_AUDIT.md` — Independent audit reports
- `benchmarks/kirocrew-receipts/` — Kiro Crew install, enable, doctor, and stateful upstream watch scan logs
- `benchmarks/zero-dq-audit.json` — Automated 10-point compliance audit receipt
