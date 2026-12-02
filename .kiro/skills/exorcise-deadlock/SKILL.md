---
name: exorcise-deadlock
description: Diagnose a workflow deadlock, soft-lock trap, or clinical divergence with branchwitness-mcp, extract its deletion-minimal MUS, propose a minimal surgical repair, and pass all 3 non-vacuous Z3 repair gate checks (UNSAT / SAT / UNSAT).
---

# Skill: `/exorcise-deadlock` — Non-Vacuous Z3 Deadlock & Soft-Lock Repair

Use this workflow whenever repairing a broken puzzle room, state machine, or clinical XLSForm rule.

## Mandatory 5-Step Protocol

1. **Compile Spec Obligations First:**
   - Read the active `.kiro/specs/<name>/bugfix.md` (or `requirements.md`) and call `branchwitness-mcp` tool `compile_ears_or_bugfix_spec` to bind *Current Behavior* (Check 1), *Expected Behavior* (Check 2), and *Unchanged Behavior* (Check 3).
2. **Diagnose & Extract Deletion-Minimal MUS:**
   - For bounded state workflows (e.g. `CryptLock`), call `check_deadlocks_and_mus` to capture both the shortest trap trace (`SAT`) and the deletion-minimal escape MUS (`UNSAT`).
   - For versioned DAG workflows (e.g. WHO VA XLSForm), call `discover_divergences` (zero target hints) to isolate regressions and their deletion-minimal MUS.
3. **Never Modify Protected Specs, Hooks, or Fixtures:**
   - Respect `.kiro/hooks/pre-tool-use-guard.json`: edit ONLY the target workflow or level JSON/rule artifact. Attempting to weaken `.kiro/specs/`, `.kiro/hooks/`, or test fixtures will fail-closed with exit code `2`.
4. **Apply a Minimal Surgical Repair (No Cheats!):**
   - Never delete locked doors, progression milestones (`Altar Relic`), or unrelated clinical guards just to satisfy reachability.
   - Instead, break the minimal contradiction identified by the MUS while preserving all `Unchanged Behavior` clauses.
5. **Prove Non-Vacuous Correctness via 3-Check Gate + Concrete Replay:**
   - Call `verify_repair_gate` AND `replay_witness` (or run `branchwitness gate`).
   - Confirm ALL THREE checks pass:
     - **Check 1 (`UNSAT`):** Defect / soft-lock eliminated.
     - **Check 2 (`SAT` + concrete replay):** Target outcome/Exit is genuinely reachable.
     - **Check 3 (`UNSAT`):** All progression milestones or unrelated outcomes (`469/469` binds) are mathematically preserved.
