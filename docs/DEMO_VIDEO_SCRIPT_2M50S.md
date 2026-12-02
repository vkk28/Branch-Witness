# BranchWitness — 2:50 Demo Video Recording Script

**Target Duration:** ~2:45 (strictly under Devpost's 3:00 cap).
**Audio Rules:** Clean voiceover only (plus CryptLock's own procedural WebAudio SFX if desired). **Zero copyrighted background music and zero third-party trademarks.**
**Pre-Record Setup:**
- Open both live Cloudflare Pages URLs (or `localhost:4174` TriageWitness and `localhost:4173` CryptLock) after cold WASM load has finished, in clean 1440×900 Chrome windows.
- Open Kiro Crew at `http://localhost:5476/apps/branchwitness-watch` in a third tab.
- Open `templates/custom-adapter/src/index.ts` and `benchmarks/gate-receipts/stop-hook-cheat-rejected.log` in VS Code / Kiro IDE.

---

## 0:00 – 0:30 — The Real WHO Problem & Hook (30s)
- **Visual:** Start on **TriageWitness** (`Compare two versions` tab, showing WHO 2022 VA `v1.1` & `v2.0`, 470 binds each).
- **Voiceover:**
  > "Teams maintaining ODK and KoboToolbox surveys for public health rely on hundreds of skip-logic rules. Random testing can't tell the difference between a rare path and an impossible one — a formal proof can. When the World Health Organization updated its 470-rule 2022 Verbal Autopsy survey from v1.1 to v2.0, a critical maternal-mortality follow-up question silently became impossible to ask. A hospital team at AIIMS New Delhi caught it by hand after release, filed issue 94, and WHO later fixed it in commit 3eb71a0."

---

## 0:30 – 1:15 — TriageWitness Finds the Bug, Checks WHO's Real Fix, & Scans One Form (45s)
- **0:30 – 0:48 (Zero-Hint Discovery + Real Dual-Engine Replay):** Click **`Find affected interviews`**. Scroll smoothly to Section 02 (`Id10304_a`, the 6-answer Z3 witness replayed live in both `@getodk/xforms-engine` and `rxeval` WASM, and the 3-Clause Conflict Lock in ~24 ms post-load).
  - **Voiceover:** "Meet BranchWitness — a domain-free Z3 WebAssembly verification core running 100% locally in the browser for zero dollars. With no hint given, TriageWitness compiles both unmodified WHO Excel workbooks in WASM, pinpoints `Id10304_a`, replays Z3's 6-answer family interview in both real form engines, and isolates the exact 3-rule conflict lock."
- **0:48 – 1:05 (Verify WHO's Real `3eb71a0` Fix — Unexpected Side Effect!):** Scroll to Section 05 and click **`Compare with WHO's fix`**. Pause briefly on `Id10304_a` restored + 468/470 unchanged + **`Id10304` flagged**.
  - **Voiceover:** "Checking WHO's actual published fix at commit 3eb71a0 proves `Id10304_a` is reachable again — and catches something unexpected: WHO's commit also changed when `Id10304` itself is asked, flagging that side effect for a reviewer."
- **1:05 – 1:15 (Single-Form Scan):** Click **`Check one form`** tab → click **`Find unreachable questions`** (shows all 470 rules checked in ~2.3 s, isolating `Id10304_a` on v2.0).
  - **Voiceover:** "And because most survey authors only have one form, the single-form scanner checks any uploaded XLSForm for dead questions in about three seconds."

---

## 1:15 – 1:50 — The Exact Same Core in CryptLock (35s)
- **1:15 – 1:30 (Playable Floorplan + Soft-Lock Trace):** Switch tab to **CryptLock**. Move the player with WASD across the One-Way Bone Gate, then click **`Exorcise Soft-Lock`** to animate the Ghost Playtester (9 moves) and the 3-Rune Contradiction Lock.
  - **Voiceover:** "Now here is the exact same zero-domain-import Z3 core — zero lines changed — powering a completely different app: CryptLock, a playable 2D puzzle dungeon verifier. Crossing the one-way gate before pulling the lever traps you forever. Z3 finds the trap trace and highlights the minimal 3-rune contradiction."
- **1:30 – 1:50 (3-Check Anti-Cheat Gate):** Click **`Door-deleting cheat`** (red `GATE REJECTED (exit 2)` on Check 3 — Ghost sprints straight to Exit skipping the Altar Relic), then click **`Kiro surgical patch`** (green `GATE PASSED` — `UNSAT / SAT / UNSAT`).
  - **Voiceover:** "What if a careless fix removes the soft-lock by simply deleting the Exit Gate? Our 3-Check Repair Gate rejects that shortcut control fixture on Check 3 because it bypasses the Altar Relic — while approving Kiro's surgical arch repair that preserves every requirement."

---

## 1:50 – 2:30 — Kiro Integration: Stop Hooks, Replay Story & Kiro Crew (40s)
- **1:50 – 2:12 (Kiro CLI Stop Hook + Honest Replay Engineering Story):** Show `.kiro/` tree & `benchmarks/gate-receipts/stop-hook-cheat-rejected.log` briefly.
  - **Voiceover:** "We wired that same 3-check gate directly into Kiro CLI's `Stop` hook, so an agent literally cannot finish a patch that breaks an invariant, while `PreToolUse` blocks edits to protected specs. Better yet, during Kiro IDE's audit, wiring real `rxeval` WASM replay into our MCP server actually caught two bugs in our own Z3 minimizer and calculated-field encoder — and our 510-run property-based suite verifies Z3 matches exhaustive search with zero mismatches."
- **2:12 – 2:30 (Kiro Crew `branchwitness-watch`):** Switch to Kiro Crew (`http://localhost:5476/apps/branchwitness-watch`). Show the live SHA table (`SwissTPH/WHO-VA` at `3eb71a0`), the cleared historical alert (`fixed upstream`), and the repair-gate table.
  - **Voiceover:** "And our companion Kiro Crew app, BranchWitness Watch, downloads and diffs real upstream WHO workbooks on new commits — clearing the stale alert once WHO fixed issue 94."

---

## 2:30 – 2:48 — Build Your Own Adapter (18s)
- **Visual:** Flash `templates/custom-adapter/src/index.ts` (58 lines, `@branchwitness/core`-only import) and the GitHub README.
- **Voiceover:**
  > "Want to verify your own state machine or workflow? Implement three methods in 58 lines, plug into `@branchwitness/core`, and get Z3 diffs, minimal conflict cores, and 3-check repair gates in the browser. Both live apps and repos are linked below — try them yourself."
