---
inclusion: manual
---

# BranchWitness v4.0 Release Audit Checklist (`#release-audit.md`)

When invoked for pre-release or submission review, verify EVERY item with concrete tool output:

1. **Zero-DQ Repo Hygiene:**
   - Root `LICENSE` (MIT) exists and is tracked in Git.
   - `.kiro/` is NOT ignored in `.gitignore` and contains tracked `specs/`, `steering/`, `skills/`, `hooks/`, `agents/`, and `settings/mcp.json`.
   - `package.json`, `power/plugin.json`, and `README.md` point to `https://github.com/vkk28/Branch-Witness`.
2. **Core Skeleton Isolation:**
   - Run `node scripts/check-core-boundaries.mjs` -> confirm `0 domain imports, 0 violations`.
3. **3-Check Non-Vacuous Repair Gate:**
   - Confirm WHO 2022 VA `Id10304_a` repair passes Check 1 (`UNSAT`), Check 2 (`SAT`), Check 3 (`UNSAT` — all 469 other binds preserved).
   - Confirm `CryptLock` Room 1 repair passes Check 1 (`UNSAT`), Check 2 (`SAT`), Check 3 (`UNSAT` — `Altar Relic` mandatory before `Exit`).
   - Confirm the naive "door-deleting AI cheat" fixture FAILS Check 3 (`SAT` counterexample trace bypassing `Altar Relic`).
4. **Honesty & Domain Copy Audit:**
   - Verify `apps/triage-witness` has zero spooky/ghost copy and frames WHO replays strictly as **"Replay a family interview"**.
   - Verify both apps display scoped Z3 badges (`Scoped Z3 UNSAT`) and honest cold-load WASM progress copy.
5. **WASM & Browser Readiness:**
   - Confirm `crossOriginIsolated === true` in Playwright headless Chrome for both `apps/crypt-lock` and `apps/triage-witness`.
   - Confirm `dist/_headers` includes COOP/COEP and `z3-built.wasm.gz` is < 25 MiB.
