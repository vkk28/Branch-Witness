# BranchWitness v4.0 — Cross-Surface Agent Guide (`AGENTS.md`)

Welcome to **BranchWitness v4.0**, a client-side formal verification skeleton powered by **Z3 5.4.1 in WebAssembly**. This document is loaded alongside `.kiro/steering/` across Kiro IDE, Kiro CLI V3, and Kiro Crew.

## Core Architectural Invariant (Non-Negotiable)

- **`packages/branchwitness-core`** is the **100% domain-agnostic Z3 formal verification skeleton**.
  - It MUST maintain **zero imports** from `apps/*`, `triage-witness`, `crypt-lock`, `rxform`, `rxeval`, `@getodk/xforms-engine`, or any dungeon/clinical vocabulary.
  - Enforced automatically by `.kiro/hooks/post-file-save-boundary.json` and `pnpm lint:boundaries`.
- All domain semantics live strictly in **Domain Adapters** implementing `DomainAdapter<TArtifact, TInputStep, TTrace, TExport>`:
  - `apps/triage-witness` (Clinical Editorial Light Theme — WHO 2022 Verbal Autopsy XLSForm & Visual Emergency Triage Flowchart)
  - `apps/crypt-lock` (Architectural Blueprint Crypt Studio — Playable 2D Dungeon Soft-Lock Verifier)
  - `templates/custom-adapter` (Starter reference adapter)

## Epistemic Honesty & Copy Guardrails

1. **Scoped Proof Claims:** Never claim "100% bug-free globally" without scoping to the checked model and horizon (`DAG` or `BMC K=N`, `Scoped Z3 UNSAT`). Always use the typed verdict enum (`CONFIRMED_DIVERGENCE`, `CONFIRMED_DEADLOCK`, `CONFIRMED_SPEC_VIOLATION`, `PROVEN_SAFE_SCOPED`, `ENGINE_SPLIT_DETECTED`, `INTENDED_CHANGE`, `UNKNOWN_UNMODELED`).
2. **Domain-Respectful Copy in `apps/triage-witness`:** Frame WHO Verbal Autopsy replays strictly as **"Replay a family interview"** (a relative or caregiver answering about the deceased person). NEVER use spooky/haunted metaphors (e.g., *"Ghost Respondent"*) in `apps/triage-witness`. Reserve spooky Kiroween theming (*Ghost Playtester*, *Soft-Lock Curse*, *3-Rune MUS Lock*, *Exorcise Deadlock*) exclusively for `apps/crypt-lock`.
3. **Honest WASM Timing:** Label `<90 ms` badges accurately as local Z3 solve & replay time *after* the one-time 8.53 MiB (8.94 MB) `z3-built.wasm.gz` load (8,940,697 bytes).
4. **Node CLI Pthread Hygiene:** Always invoke `killThreads(api.em)` (or `disposeSolver()`) before exiting `branchwitness-cli` so Z3 WASM worker pthreads never hang hooks or CI.

## Non-Vacuous 3-Check Repair Gate

Every automated repair proposed by Kiro (`flow-patcher` or `/exorcise-deadlock`) MUST pass all three Z3 checks before `Stop` / `AgentStop` allows completion:
1. **Check 1 (Defect Eliminated — `UNSAT`):** The reported soft-lock or unintended divergence is unreachable in the patched artifact.
2. **Check 2 (Non-Vacuous Reachability — `SAT` + Concrete Replay):** At least one genuine qualifying trajectory reaches the target outcome (`Exit` / `Id10304_a`) and replays concretely in the real runtime engine(s).
3. **Check 3 (Unchanged Behavior / Anti-Cheat Preservation — `UNSAT`):** Every protected progression requirement (e.g., `Altar Relic` mandatory before `Exit`) or unrelated clinical bind (`469/469` other WHO VA binds) is mathematically preserved.

## Key Paths

- `.kiro/specs/` — Feature Specs (`requirements.md`, `design.md`, `tasks.md`) and 2026 Bugfix Specs (`bugfix.md`)
- `.kiro/steering/` — `honesty-guardrails.md`, `core-isolation.md`, `wasm-worker.md`, `release-audit.md`
- `.kiro/skills/` — `exorcise-deadlock/SKILL.md`, `author-adapter/SKILL.md`
- `.kiro/hooks/` — `post-file-save-boundary.json`, `pre-tool-use-guard.json`, `stop-repair-gate.json`
- `.kiro/agents/` — `flow-patcher.json`, `invariant-author.json`, `release-reviewer.json`
- `.kiro/settings/mcp.json` — Local stdio MCP wiring for `@branchwitness/mcp`
- `power/plugin.json` — Agent Plugins 1.0 Kiro Power manifest
