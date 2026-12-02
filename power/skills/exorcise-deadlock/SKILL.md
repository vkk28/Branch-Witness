---
name: exorcise-deadlock
description: Diagnose workflow deadlocks, dungeon soft-locks, or XLSForm divergences using branchwitness-mcp, extract a deletion-minimal MUS, apply a minimal repair, and pass all 3 Z3 anti-cheat gate checks.
---

# BranchWitness Power Skill: `/exorcise-deadlock`

1. Compile the active `bugfix.md` / EARS spec via `compile_ears_or_bugfix_spec`.
2. Run `check_deadlocks_and_mus` (bounded state workflows) or `discover_divergences` (versioned DAG workflows) to obtain a minimized witness and deletion-minimal MUS.
3. Patch ONLY the target artifact without modifying specs, hooks, or deleting protected milestones.
4. Run `verify_repair_gate` and `replay_witness` to prove Check 1 (`UNSAT`), Check 2 (`SAT`), and Check 3 (`UNSAT` — zero cheats or regressions) all pass.
