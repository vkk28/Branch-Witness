# BranchWitness v4.0

> *"An AI generates a Zelda-style haunted dungeon—and traps the player forever in 5 moves. A public-health team updates a 470-rule World Health Organization medical survey—and silently locks out a critical follow-up question. Random testing misses both. Underneath, they are the exact same mathematical problem."*

[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](./LICENSE)
[![Z3 WASM](https://img.shields.io/badge/Z3%20SMT-5.4.1%20WebAssembly-blue.svg)](https://github.com/vkk28/Branch-Witness)
[![Core Domain Imports](https://img.shields.io/badge/%40branchwitness%2Fcore-0%20domain%20imports-10b981.svg)](./scripts/check-core-boundaries.mjs)

**BranchWitness v4.0** is a **\$0-runtime, 100% client-side formal verification skeleton** powered by Microsoft's **Z3 5.4.1 SMT solver in WebAssembly**. It pairs two radically different standalone browser applications on the **exact same zero-domain-import proof core (`@branchwitness/core`)**:

1. **[`apps/crypt-lock` ("CryptLock")](./apps/crypt-lock)** — **Torchlit Obsidian 2D Haunted Dungeon Studio:** Playable in 3 seconds with WASD/Arrow keys + procedural WebAudio SFX + live tile editor + spectral cyan **Ghost Playtester** + glowing amber **3-Rune MUS Lock** + live **Kiro AgentStop Anti-Cheat Gate** catching an unconstrained AI's "door-deleting cheat" in ~24 ms.
2. **[`apps/triage-witness` ("TriageWitness")](./apps/triage-witness)** — **Clinical Editorial WHO 2022 Verbal Autopsy & Triage Verifier:** Compiles unmodified official **WHO 2022 VA `v1.1` & `v2.0` `.xlsx` workbooks (`470` binds each)** in Chrome via patched **`rxform` 0.1.5 WASM (`470/470` parity vs `pyxform 4.5.0`)**, blindly discovers the **DigitVA-corroborated `Id10304_a` clinical lockout** with a **12–19 ms deletion-minimal 3-Clause Conflict Lock**, proves **`469/469` other binds unchanged**, and runs a **live 3-step dual-engine backtracking split** (`@getodk/xforms-engine` 1.1.1 vs `milkway/rxeval` 0.1.2 WASM).

| CryptLock (Torchlit Obsidian Dungeon Studio) | TriageWitness (Clinical Editorial Light Theme) |
| :---: | :---: |
| ![CryptLock Room 1 Soft-Lock & 3-Rune MUS](./benchmarks/screenshots/crypt-lock-room1-softlock.png) | ![TriageWitness WHO 2022 VA & Dual-Engine Split](./benchmarks/screenshots/triage-witness-who-va.png) |

---

## Architecture — One Zero-Domain-Import Skeleton (`@branchwitness/core`)

```mermaid
flowchart TD
    subgraph Adapters["Domain Adapters (Zero Shared Domain Code)"]
        A1["TriageWitness Adapter\nXLSForm (.xlsx/.xml via rxform WASM)\n+ Visual Emergency Triage Flowchart"]
        A2["CryptLock Adapter\n2D Dungeon Tilemap -> Quotient Zone Graph\n(Keys, Levers, One-Way Bone Gates, Bridges)"]
        A3["Starter Adapter\ntemplates/custom-adapter (60 lines)"]
    end

    subgraph Core["packages/branchwitness-core (0 domain imports — AST enforced)"]
        IR["StateWorkflowIR\nDAG (K=1) + Bounded Macro-Transition (BMC K=N)"]
        Slice["Backward Dependency Cone & Quotient Partitioner"]
        Z3["Z3 5.4.1 WASM Worker (z3-built.wasm.gz 8.53 MB)\n1. Blind Differential Discovery\n2. Two-Phase Soft-Lock CEGAR & Deletion-Minimal MUS\n3. Non-Vacuous 3-Check Anti-Cheat Repair Gate"]
        Verdict["Typed Verdict Enum & Multi-Engine Differential Replay"]
    end

    A1 --> IR
    A2 --> IR
    A3 --> IR
    IR --> Slice --> Z3 --> Verdict
```

---

## Verified Benchmarks & Receipts (Zero Synthetic Claims)

Every number below is backed by committed receipts in [`benchmarks/`](./benchmarks):

- **Core Isolation:** `node scripts/check-core-boundaries.mjs` → `11 files, 28 imports inspected, 0 domain imports, 0 violations`.
- **XLSForm Parity:** `vendor/rxform` (`06a3d46f` + `Section.required` group-bind patch) → **`470/470` bind parity (`0` mismatches)** vs `pyxform 4.5.0` on both `WHO_VA_2022_1_1.xlsx` & `WHO_VA_2022_2_0.xlsx` ([`benchmarks/rxform-pyxform-parity.json`](./benchmarks/rxform-pyxform-parity.json)).
- **Property-Based Oracle Equivalence (`fast-check` via Kiro CLI V3):** **`285/285` runs passed (0 failures)** in [`packages/branchwitness-core/tests/oracle.pbt.test.ts`](./packages/branchwitness-core/tests/oracle.pbt.test.ts):
  - `110/110` BMC random workflows: Z3 ≡ Exhaustive BFS State-Graph Oracle (`44 NONE`, `52 UNREACHABLE_GOAL`, `14 REACHABLE_SOFT_LOCK`).
  - `110/110` DAG random workflows: Z3 ≡ Exhaustive Truth-Table Oracle (`99` divergences, `11` identical).
  - `50/50` MUS runs (`25` DAG + `25` BMC): 100% deletion-minimal (dropping any single clause flips `UNSAT` → `SAT`).
  - `40+` 3-Check Anti-Cheat Gate runs: every door-deletion / shortcut / unrelated-bind regression caught on Check 3.
- **Browser WASM & Headless Chrome E2E:** `crossOriginIsolated === true` on both apps, `z3-built.wasm.gz` **8.53 MB** (`< 25 MiB` Cloudflare Pages limit) streamed via `DecompressionStream('gzip')`, WHO 3-clause MUS in **12.3–14.2 ms** post-load, Anti-Cheat Check 3 rejection in **24–29 ms**, live `ENGINE_SPLIT_DETECTED` between `@getodk/xforms-engine 1.1.1` & `rxeval 0.1.2 WASM` ([`benchmarks/playwright-e2e-report.json`](./benchmarks/playwright-e2e-report.json)).

---

## Distinct, Non-Overlapping Kiro Architecture (IDE + CLI V3 + Crew)

Every Kiro surface serves a distinct architectural role (we intentionally skip Kiro Web to avoid checkbox tourism):

| Kiro Surface | Architectural Role in BranchWitness v4.0 |
| :--- | :--- |
| **Kiro CLI V3 (`kiro-cli`)** | Synchronous, fail-closed engineering gate: generated all 5 `.kiro/specs/` Feature & 2026 `bugfix.md` specs, authored & ran the 285-run `fast-check` Exhaustive BFS Oracle suite, enforced `PreToolUse` (`exit 2`) write protection, and executed `flow-patcher` `/exorcise-deadlock` + `Stop` 3-Check Z3 Anti-Cheat Gate ([transcripts](./benchmarks/kiro-transcripts/)). |
| **Kiro Crew (`kirocrew`)** | Resident stateful background watcher ([`branchwitness-watch`](../branchwitness-watch)): installed & enabled in Kiro Crew 0.14.0 (`app.json` + MIT `LICENSE` + scheduled cron + dashboard UI card), persists last-verified upstream SHAs for `SwissTPH/WHO-VA` and `vkk28/Branch-Witness`, and posts Z3 deletion-minimal MUS alerts ([receipts](./benchmarks/kirocrew-receipts/)). |
| **Kiro IDE** | Interactive human spec review (`requirements.md`, `bugfix.md`, `design.md`, `tasks.md`), Kiro Power (`power/plugin.json`), and **Kiro Reviewer** (*"Fix until clean"*) release sign-off. |

---

## Quick Start & Cloudflare Pages Deploy

```bash
# Install dependencies & prepare gzipped Z3/rxform/rxeval WASM + COOP/COEP _headers
pnpm install
node scripts/prepare-wasm-assets.mjs

# Build all packages & both standalone web apps
pnpm build

# Run 285-run fast-check Exhaustive BFS Oracle PBT suite + core boundary check
pnpm test
pnpm lint:boundaries

# Run both standalone apps locally (COOP/COEP enabled automatically)
pnpm dev:crypt    # http://localhost:4173  (CryptLock)
pnpm dev:triage   # http://localhost:4174  (TriageWitness)

# Run headless Chrome Playwright E2E + Zero-Disqualification Audit
pnpm verify:e2e
pnpm audit:zero-dq

# Deploy both standalone apps to Cloudflare Pages ($0 static hosting, <25 MiB assets + _headers)
npx wrangler pages deploy apps/crypt-lock/dist --project-name branchwitness-crypt-lock
npx wrangler pages deploy apps/triage-witness/dist --project-name branchwitness-triage-witness
```

- **Repository:** https://github.com/vkk28/Branch-Witness
- **Companion Kiro Crew App:** `branchwitness-watch` (`app.json` at root, MIT licensed)
- **License:** [MIT](./LICENSE)
