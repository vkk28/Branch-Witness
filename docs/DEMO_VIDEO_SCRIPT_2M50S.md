# BranchWitness v4.0 — 2:50 Demo Video Recording Script

**Target Runtime:** 2 minutes 50 seconds (170 seconds — leaves 10 seconds buffer under 3:00 limit).
**Screen Setup:** 1440×900 clean Chrome window (no extra bookmarks bar) with 2 tabs open (`localhost:4173` CryptLock, `localhost:4174` TriageWitness) + 1 terminal window + Kiro Crew dashboard (`http://localhost:5476/apps/branchwitness-watch`) + Kiro IDE window ready.

---

## Segment 1 (0:00 – 0:20) — The Dual-World Hook (20s)

- **Visual:** Quick 3-second split-screen montage:
  1. Left: `CryptLock` cyan Ghost Playtester walking into the One-Way Bone Gate soft-lock trap with amber 3-Rune MUS arcs glowing.
  2. Right: `TriageWitness` WHO 2022 Verbal Autopsy showing the crimson 3-Clause Conflict Lock on `Id10304_a` and `469/470 binds unchanged`.
- **Voiceover:**
  > "An AI generates a Zelda-style haunted dungeon—and traps the player forever in 5 moves. A public-health team updates a 470-rule World Health Organization medical survey—and silently locks out a critical follow-up question. Random testing misses both. Underneath, they are the exact same mathematical problem. Meet **BranchWitness v4.0**: one zero-domain-import Z3 WebAssembly proof skeleton powering both worlds locally in your browser—for zero dollars."

---

## Segment 2 (0:20 – 1:15) — Standalone App 2: `CryptLock` & Anti-Cheat Gate (55s)

- **0:20 – 0:32 (Live Playability):** Switch to **`CryptLock` (`localhost:4173`)**. Press **Right Arrow 3 times** (`WASD`/Arrows) so the torchlit adventurer crosses the `1-WAY BONE` gate into the East Alcove, then tap Left Arrow twice—hear the thud SFX and see *"Blocked! One-Way Bone Gate seals behind you!"*
  - **Voiceover:** "Every judge can play *CryptLock* with arrow keys in 3 seconds. I just walked through this One-Way Bone Gate before pulling the Courtyard Lever—and now I'm soft-locked forever."
- **0:32 – 0:46 (Z3 Ghost Playtester + 3-Rune MUS):** Click **`Exorcise Soft-Lock`**. Watch the cyan **Ghost Playtester** auto-walk the exact trap sequence while glowing amber arcs connect Runes **1 (Courtyard Lever)**, **2 (One-Way Bone Gate)**, and **3 (Exit Gate)**. Point briefly to the `crossOriginIsolated: true` and `3-Rune Contradiction Lock` card.
  - **Voiceover:** "One click runs Microsoft's Z3 5.4.1 solver inside a dedicated Web Worker—compressing 63 tiles into 4 quotient zones. Z3 dispatches a spectral Ghost Playtester to replay the trap AND extracts a deletion-minimal 3-Rune MUS: drop any single rune, and Exit becomes reachable again."
- **0:46 – 1:05 (THE SHOWSTOPPER — Catching the AI's Door-Deleting Cheat):** Click **`Test Door-Deleting Cheat`**. Show Check 1 (`PASS UNSAT`), Check 2 (`PASS SAT`), and **Check 3 (`FAIL SAT in 24 ms` — `GATE REJECTED (exit 2)`)** as the crimson Ghost Playtester sprints straight through the deleted doorway to Exit without touching the golden **Altar Relic**! Then click **`Test Kiro Surgical Patch`**. Show the carved northern return arch at `(4,1)` passing **ALL 3 CHECKS (`UNSAT` / `SAT` / `UNSAT`)**!
  - **Voiceover:** "Here's why naive AI repairs are dangerous: an unconstrained agent 'fixes' the soft-lock by simply deleting the locked Exit Gate. Checks 1 and 2 pass—but Kiro's `AgentStop` hook catches the cheat on Check 3 in 24 milliseconds, watching the ghost sprint straight to Exit while bypassing the Altar Relic! Kiro's write-restricted `flow-patcher` instead carves a surgical return arch—passing all three Z3 checks non-vacuously."
- **1:05 – 1:15 (Live Judge Sandbox):** Click **`Room 3 — The Verified Sanctum`** (`Scoped Z3 UNSAT — 0 soft-locks`), toggle **`Live Tile Editor`**, click a corridor tile to drop a **`1-Way Bone Gate`**, and watch the verdict flip live from emerald `Scoped Z3 UNSAT` to crimson `CONFIRMED_DEADLOCK`!
  - **Voiceover:** "Judges can even drop walls, bone gates, or crumbling bridges live—and watch Z3 re-prove or catch their new trap instantaneously."

---

## Segment 3 (1:15 – 2:15) — Standalone App 1: `TriageWitness` & WHO 2022 VA (60s)

- **1:15 – 1:28 (Visual Contrast + Zero-Hint Discovery):** Switch to **`TriageWitness` (`localhost:4174`)** — crisp warm ivory Clinical Editorial Light Theme. Point to `rxform 0.1.5 WASM: 470/470 binds` (patched for 470/470 `pyxform 4.5.0` parity) and `Random sampling: 0/220 reached v1.1`. Click **`Find affected interviews`** (zero target question supplied!).
  - **Voiceover:** "Now switch to *TriageWitness*—running the exact same `@branchwitness/core` Z3 skeleton with zero lines changed. It compiles the official unmodified World Health Organization 2022 Verbal Autopsy `v1.1` and `v2.0` Excel workbooks right in Chrome via patched `rxform` WASM. One click—with zero hints—scans all 470 clinical skip rules."
- **1:28 – 1:45 (DigitVA Match + Side-by-Side Family Interview + 3-Clause MUS):** Scroll slightly to show **`Id10304_a`** (*"Did she faint when she had the sharp abdominal pain?"*), **DigitVA `digitva-13x` citation**, **`469/470 binds Z3-verified unchanged`**, **side-by-side family interview replay**, and the **Crimson 3-Clause Conflict Lock (`~24 ms post-load`)**.
  - **Voiceover:** "In 24 milliseconds post-load, Z3 pinpoints `Id10304_a`—a real regression independently overridden by DigitVA in field deployments. Replaying a family interview side-by-side, `v1.1` asks the question, while `v2.0` hits an unsatisfiable 3-clause lock: `Id10304_a` requires both `Id10334=yes` and `Id10305=yes`, while `Id10334` can only be asked when `Id10305` is *not* `yes`."
- **1:45 – 2:02 (Live 3-Step Dual-Engine Split):** Click **Step 1 → Step 2 → Step 3** on the **Live 3-Step Backtracking Scrubber**. Pause on **Step 2 (`⚡ SPLIT`)** showing `@getodk/xforms-engine 1.1.1` (`Id10304_a visible=false`) vs `milkway/rxeval 0.1.2 WASM` (`Id10304_a visible=true` from stale `Id10334=yes`!).
  - **Voiceover:** "Even wilder: when a caregiver backtracks and edits `Id10305` to `yes`, running both real engines live in Chrome exposes a live runtime split—ODK blanks the hidden field, while `rxeval` WASM leaks the stale answer and unexpectedly reveals `Id10304_a`!"
- **2:02 – 2:15 (Owner-Review Patch + Live Flowchart):** Click **`Run 3-Check Z3 Repair Gate`** showing `ALL 3 Z3 CHECKS PASSED` (**`469/469` unrelated WHO binds proven mathematically unchanged**), then flash the **`Interactive Emergency Triage Flowchart`** tab for 3 seconds flipping a rule from `UNSAT` → `SAT`.
  - **Voiceover:** "Kiro's owner-review patch restores `Id10304_a` and mathematically proves all 469 other WHO binds stay untouched."

---

## Segment 4 (2:15 – 2:50) — `.kiro/` Architecture, 285-Run PBT Oracle & Kiro Crew (35s)

- **2:15 – 2:32 (Core Isolation + `.kiro/` Specs & Hooks):** Switch to terminal/Kiro IDE:
  1. Run `pnpm lint:boundaries` → `11 files, 28 imports inspected, 0 domain imports, 0 violations`.
  2. Flash `.kiro/specs/cryptlock-room1-softlock/bugfix.md` & `packages/branchwitness-core/tests/oracle.pbt.test.ts` (**285/285 `fast-check` runs matching an exhaustive BFS oracle**).
  - **Voiceover:** "Our AST boundary hook proves `branchwitness-core` has zero domain imports. Kiro CLI V3 authored our 2026 `bugfix.md` specs and our 285-run `fast-check` Exhaustive BFS Oracle suite—and enforces `PreToolUse` exit-2 protection and `Stop` anti-cheat gating."
- **2:32 – 2:50 (Kiro Crew `branchwitness-watch` Closing):** Show **Kiro Crew** (`branchwitness-watch` enabled in `kirocrew app list` + live dashboard card displaying persisted SHA watermarks for `SwissTPH/WHO-VA`—highlighting the real `3eb71a0` commit on `Id10304`—and `vkk28/Branch-Witness` with Z3 MUS alerts).
  - **Voiceover:** "Finally, our companion Kiro Crew app, **BranchWitness Watch**, runs unattended on a schedule—persisting last-verified SHAs for `SwissTPH/WHO-VA` and `vkk28/Branch-Witness`, catching real upstream commits and posting Z3 MUS alerts automatically. One mathematical skeleton. Two worlds. Zero cloud cost. That's BranchWitness v4.0."
