---
name: author-adapter
description: Implement a 60-line DomainAdapter plugging any custom branching state machine into @branchwitness/core Z3 formal verification.
---

# BranchWitness Power Skill: `/author-adapter`

1. Import `DomainAdapter`, `StateWorkflowIR`, `E`, and `computeQuotientPartition` from `@branchwitness/core` (zero edits to `packages/branchwitness-core`).
2. Compile discrete state variables, guarded transitions (or DAG relevance rules), and milestones to `StateWorkflowIR`.
3. Implement `extractInputSteps` and `replay` for concrete witness playback.
4. Validate Z3 verdicts against an exhaustive BFS oracle in `fast-check` across 100+ generated workflows.
