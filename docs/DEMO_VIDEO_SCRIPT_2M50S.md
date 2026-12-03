# BranchWitness — 2:48 Demo Video Production Script (AI-Agent & Remotion/Playwright Ready)

## Global Production Constraints (Strict Devpost Compliance)
- **Target Runtime:** `2:48` (`168 seconds` — strictly under Devpost's `3:00` hard cap; judges stop scoring after `3:00`).
- **Resolution & Viewport:** `1920×1080` (or `1440×900` @ `2x` deviceScaleFactor), `60 fps`, clean browser chrome (no bookmarks bar, no personal browser tabs).
- **Audio Rules:** Crisp, natural human-paced narration (`~148–155 WPM`, ~`415` words total) + optional subtle procedural SFX from CryptLock itself. **ZERO copyrighted background music and ZERO third-party logos/trademarks.**
- **Epistemic & Copy Guardrails:**
  - Never say *"100% bug-free globally"* — keep claims scoped (`Scoped Z3 UNSAT`, `470 modeled rules`, `BMC K=6 / K=10`).
  - Never use spooky metaphors (*"Ghost"*, *"Exorcise"*, *"Curse"*) while showing **TriageWitness**; reserve spooky Kiroween vocabulary strictly for **CryptLock**.
- **Pre-Warming Tip for Automated Browser Capture:** Wait until `z3-built.wasm.gz` (`8.53 MiB`) has loaded in IndexedDB/cache on the first visit, or capture cold-boot from the exact moment `[data-testid="cryptlock-canvas"]` has `data-ghost-tiles > 1` so zero spinner dead-air eats into the 168 seconds.

---

## Live URLs & Local Fallbacks for Capture Agent
- **CryptLock:** `https://branchwitness-crypt-lock.vercel.app` (local: `http://localhost:4173`)
- **TriageWitness:** `https://branchwitness-triage-witness.vercel.app` (local: `http://localhost:4174`)
- **Cross-Repo GitHub Action PR Comment:** `https://github.com/vkk28/WHO-VA/pull/1#issuecomment-7381308120`
- **Filed Wild Bug Report (`DIGI-UW#3`):** `https://github.com/DIGI-UW/key-pops-config/issues/3`
- **Wild Corpus Summary (`41,034` questions):** `https://github.com/vkk28/Branch-Witness/blob/main/benchmarks/wild-corpus/SUMMARY.md`
- **Self-Correction Transcript:** `https://github.com/vkk28/Branch-Witness/blob/main/benchmarks/kiro-transcripts/07-self-correction-loop.log`
- **Kiro Crew Companion Watcher:** `https://github.com/vkk28/branchwitness-watch` (or local Crew UI `http://localhost:5476/apps/branchwitness-watch`)

---

## Scene-by-Scene Shot List, Automation Selectors & Narration

### Scene 1 (`0:00 – 0:22` · `22s`) — The Hook: Invisible Deadlocks in Life-Critical Surveys & Games
- **Visual / Capture Actions:**
  1. `0:00 – 0:11`: Split-screen or fast cut:
     - Left / Shot A: Open `https://branchwitness-triage-witness.vercel.app` (`[data-testid="discovery-results"]` already populated on zero-click boot showing `CONFIRMED_DEADLOCK` on `Id10304_a` in WHO 2022 Verbal Autopsy `v2.0`).
     - Right / Shot B: Open `https://branchwitness-crypt-lock.vercel.app` — capture the **zero-click cold boot** where the Ghost Playtester automatically walks across the One-Way Bone Gate into the East Alcove trap (`[data-testid="viewport"][data-ghost-kind="trap"]`) with `3-Rune Contradiction Lock` highlighted.
  2. `0:11 – 0:22`: Overlay a clean lower-third callout card:
     `Microsoft Z3 5.4.1 in WebAssembly · $0 Server Cost · 0 Domain Imports in @branchwitness/core`
- **Narration (56 words):**
  > "Random testing can't tell the difference between a rare path and an impossible one — a mathematical proof can. When the World Health Organization updated its 470-rule Verbal Autopsy survey to v2.0, a maternal-mortality question silently became impossible to ask. That exact same graph bug traps players in puzzle games. Meet BranchWitness: client-side Z3 formal verification in WebAssembly."

---

### Scene 2 (`0:22 – 0:58` · `36s`) — CryptLock: Catching an AI Reward-Hacking Cheat & Synthesizing a Verified Fix
- **Visual / Capture Actions (on `https://branchwitness-crypt-lock.vercel.app`):**
  1. `0:22 – 0:36`: Click **`Synthesize Verified Repair`** (`[data-testid="synthesize-repair-btn"]`).
     - Wait for `[data-testid="repair-synthesis-results"]`.
     - Highlight the red `REJECTED · CHECK 3 (ANTI-CHEAT)` card (*"Delete the Exit Gate at (7,4)"*) while the canvas first animates the **rejected cheat's bypass trace** sprinting straight to Exit without collecting the Altar Relic!
  2. `0:36 – 0:50`: Watch CryptLock automatically apply the lowest-cost `CERTIFIED · UNSAT / SAT / UNSAT + REPLAY` candidate (*"Carve a return arch at (4,2) linking Zone 1 back to Zone 0, keeping the One-Way Bone Gate"*) and animate the Ghost Playtester collecting the Lever, Iron Key, and Altar Relic before unlocking Exit (`[data-testid="verdict-card"]` turns green `PROVEN_SAFE_SCOPED`).
  3. `0:50 – 0:58`: Click the moon icon (`[data-testid="theme-toggle"]`) to flash **Cyanotype Night** blueprint mode and click **`Share Room URL`** (`[data-testid="share-room-btn"]`) showing `#room=...` in the URL bar, then switch back to light mode.
- **Narration (89 words):**
  > "Here in CryptLock, crossing a one-way gate before pulling the courtyard lever soft-locks the room. Watch what happens when we ask Z3 to synthesize a repair from the minimal three-rune conflict. A naive AI fix deletes the locked Exit Gate — removing the soft-lock, but letting players skip the mandatory Altar Relic. Check 3 of our Anti-Cheat Gate catches that shortcut with a concrete bypass trace, rejects it, and certifies a one-tile return arch instead — replaying every step in the real game engine."

---

### Scene 3 (`0:58 – 1:46` · `48s`) — TriageWitness: WHO Catch-22 Live, 18-Question Collateral Catch, & Patched `.xlsx` Download
- **Visual / Capture Actions (on `https://branchwitness-triage-witness.vercel.app`):**
  1. `0:58 – 1:16`: Scroll smoothly to Section 02 (**Try the Catch-22 live**, `[data-testid="live-interview"]`).
     - Click **`Load Z3 witness`** (`[data-testid="live-load-witness"]`) — zoom in on the side-by-side live `@getodk/xforms-engine` comparison: `v1.1` shows **`ASKED`** (`[data-testid="live-before-Id10304_a"]`) while `v2.0` shows **`LOCKED OUT`** (`[data-testid="live-after-Id10304_a"]`).
     - Click **`Set up the conflict`** (`[data-testid="live-load-conflict"]`), toggle `Id10305` `no` → `yes` (`[data-testid="live-answer-Id10305-yes"]`), and show `Id10334` immediately flipping to `hidden` so `Id10304_a` stays locked either way.
  2. `1:16 – 1:34`: Click the **`Check one form`** tab (`[data-testid="tab-single-form"]`) → click **`Find unreachable questions`** (`[data-testid="scan-form-btn"]`) → once `Id10304_a` appears (`~2.2 s` for 470 rules), click **`Test MUS relaxations through the 3-check gate`** (`[data-testid="synthesize-repair-Id10304_a"]`).
     - Highlight the **2 green `VERIFIED CANDIDATE PATCH (FOR OWNER REVIEW)`** cards (`UNSAT / SAT / UNSAT`, replayed in both `@getodk/xforms-engine` and `milkway/rxeval` WASM) AND the **red `REJECTED · CHECK 3` card** (*"Id10334: Would also change 18 other questions"*).
  3. `1:34 – 1:46`: Click **`Download Patched .xlsx (For Owner Review)`** (`[data-testid="download-patched-xlsx-btn"]`).
     - Show the green confirmation banner (`[data-testid="patched-xlsx-status"]`: *"rxform recompiled · Check 1: UNSAT · Check 2: SAT · Check 3: UNSAT · only cell D386 of the survey sheet changed"*).
- **Narration (118 words):**
  > "Now switch to TriageWitness — powered by the exact same zero-domain-import Z3 core. Without a single hint, it compiles WHO's 470-rule Excel workbooks in Rust WebAssembly and pinpoints `Id10304_a`. In our side-by-side live ODK interview, Z3's six-answer witness asks the question in v1.1 and locks it out in v2.0 — toggling pregnancy status either way keeps it trapped. Scanning v2.0 alone, BranchWitness tests each clause of the conflict lock: two single-clause edits on `Id10304_a` pass all three checks, while relaxing upstream question `Id10334` is rejected on Check 3 because it would silently alter eighteen other clinical questions. One click exports a byte-preserving patched Excel workbook, re-verified end to end before download."

---

### Scene 4 (`1:46 – 2:20` · `34s`) — Real-World Impact: 41,034 Wild Questions Scanned, Live Bug Filed, & 27-Second GitHub Action
- **Visual / Capture Actions:**
  1. `1:46 – 2:00`: Show `benchmarks/wild-corpus/SUMMARY.md` on GitHub (`41,034` questions checked across `684` forms from `47` repos; `98.6%` false-positive filter across `rxeval`, `@getodk/xforms-engine`, and Enketo → **`17` previously unreported defects hiding `41` questions**, highlighting the **4-rule Rectal Artesunate severe-malaria Catch-22**).
  2. `2:00 – 2:09`: Cut to live GitHub issue **`DIGI-UW/key-pops-config#3`** (`https://github.com/DIGI-UW/key-pops-config/issues/3`) showing the pneumococcal vaccine review notes checking meningococcal codes `MN1`–`MN4`.
  3. `2:09 – 2:20`: Cut to live cross-repo Pull Request **`vkk28/WHO-VA#1`** (`https://github.com/vkk28/WHO-VA/pull/1#issuecomment-7381308120`) — show the 2-step `uses: vkk28/Branch-Witness@v1` workflow completing in **`27 seconds`** with `github-actions[bot]` posting the MUS, `rxeval` replay, and owner-review diff while blocking the broken merge.
- **Narration (86 words):**
  > "To test whether this works beyond known bugs, we scanned forty-one thousand questions across six hundred eighty-four public XLSForms, verifying survivors in three real form engines including Enketo. After filtering out ninety-eight point six percent of raw solver hits, BranchWitness uncovered seventeen previously unreported defects hiding forty-one questions — including a four-rule pediatric malaria Catch-22 and an immunization bug we reported upstream at DIGI-UW issue 3. And any repository on GitHub can add our prebuilt `Branch-Witness@v1` Action in six lines of YAML — catching regressions on pull requests in twenty-seven seconds."

---

### Scene 5 (`2:20 – 2:48` · `28s`) — 3-Domain Skeleton Explorer & Kiro Self-Correction Loop
- **Visual / Capture Actions:**
  1. `2:20 – 2:33`: Back in either web app, click **`@branchwitness/core · 3 domains`** (`[data-testid="open-skeleton-explorer"]`).
     - Show the 3 rows compiling to `StateWorkflowIR` (**Clinical DAG**, **2D Dungeon BMC**, and **Finance Escrow BMC** — `58`-line starter adapter). Click `Apply a bad repair: drop the receipt guard` (`[data-testid="skx-cheat"]`) so `3 · FAIL` flashes red, or click `Synthesize a verified repair` (`[data-testid="skx-synthesize"]`).
  2. `2:33 – 2:48`: Quick 3-panel montage of Kiro surfaces + closing title card:
     - `07-self-correction-loop.log`: `flow-patcher` rejected by Kiro's `Stop` hook (`exit 2` on Check 3) → calls MCP Tool #6 `synthesize_verified_repairs` → passes `UNSAT / SAT / UNSAT`.
     - Kiro Crew `branchwitness-watch` monitoring upstream `SwissTPH/WHO-VA` commits + `124/124` passing tests (`510` PBT oracle runs).
     - Final Title Card (`2:43 – 2:48`): **BranchWitness** · Live Vercel URLs + `github.com/vkk28/Branch-Witness`.
- **Narration (68 words):**
  > "Open the 3-Domain Skeleton Explorer in either header to watch clinical flowcharts, 2D dungeons, and a fifty-eight-line finance escrow workflow compile to the exact same IR. Across Kiro IDE, Kiro Crew's upstream watcher, and Kiro CLI — where our Stop hook blocks cheating edits and guides agents through our six-tool MCP server — every proof is backed by a hundred twenty-four tests and real engine replay. Try both live demos below."
