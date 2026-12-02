---
name: author-adapter
description: Author a self-contained DomainAdapter plugging a new branching state system into @branchwitness/core Z3 formal verification without modifying packages/branchwitness-core.
---

# Skill: `/author-adapter` — Build a 60-Line `DomainAdapter`

Use this workflow to attach any new branching state machine, form engine, or game puzzle to `@branchwitness/core`.

## Procedure

1. **Respect Core Isolation:**
   - Place the adapter under `templates/<name>/` or `apps/<name>/src/adapter/`.
   - Import ONLY from `@branchwitness/core` (or `@branchwitness/core/browser` for browser builds). Never modify `packages/branchwitness-core` for domain-specific rules.
2. **Implement `DomainAdapter<TArtifact, TInputStep, TTrace, TExport>`:**
   - `compileToIR(artifact)`: Map discrete state variables to `IRVar` (`bool` / `int` / `enum`), rules to named `IRClause`s (with concise `label`s for MUS rendering), and step actions to `IRTransition`s (or DAG guards).
   - Use `computeQuotientPartition` from `@branchwitness/core` when contiguous equivalence states can collapse into macro-zones for sub-40 ms BMC solving.
   - `extractInputSteps(witness, ir)`: Convert Z3 models or macro-traces into concrete domain input steps.
   - `replay(artifact, steps)`: Execute the synthesized input steps against a real deterministic interpreter to confirm witnesses concretely.
3. **Verify Against an Independent Exhaustive Oracle:**
   - Add a `fast-check` Correctness Property test (`*.pbt.test.ts`) verifying that `@branchwitness/core` Z3 reachability and soft-lock verdicts match an independent exhaustive BFS oracle across 100+ generated artifacts.
4. **Confirm Boundary Hygiene:**
   - Run `pnpm lint:boundaries` (`node scripts/check-core-boundaries.mjs`) and `pnpm test`.
