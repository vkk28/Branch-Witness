# Custom Reference Adapter (`templates/custom-adapter`)

A `DomainAdapter` for `@branchwitness/core` in under 70 lines of TypeScript, with no changes to `packages/branchwitness-core`. See [`src/index.ts`](./src/index.ts).

It models a versioned escrow workflow: Created, Funded, Disputed, Closed, Refunded, plus Arbitration in `v2`.

- **v1:** Disputed can be refunded, and a refunded escrow settles to Closed.
- **v2:** the refund transition still exists, but it routes Disputed to Arbitration, which has no exit. A refund deadlock appears that `v1` does not have.
- **Flags:** `refund` and `receipt` add or omit the refund and receipt transitions. With `receipt` on, closing requires a receipt, and the repair gate checks that milestone.
- **Unknown version:** the compiled IR carries an `unmodeled` entry, so the result is `UNKNOWN_UNMODELED`, not safe.

## Verification

[`adapter.pbt.test.ts`](./adapter.pbt.test.ts) is a `fast-check` Correctness Property suite. For 100 generated mutations each (version, refund, receipt, repair that drops the receipt guard, BMC horizon 2 to 8) it compares Core against an independent exhaustive BFS oracle:

- `checkBmcDeadlocksAndMus`: `deadlockKind`, `goalReachable`, and the verdict (`PROVEN_SAFE_SCOPED` or `CONFIRMED_DEADLOCK`).
- `verifyRepairGate`: the three checks (UNSAT, SAT with concrete replay, UNSAT) and the gate verdict (`PROVEN_SAFE_SCOPED`, `CONFIRMED_DEADLOCK`, or `CONFIRMED_SPEC_VIOLATION`).

`PROVEN_SAFE_SCOPED` applies only to this escrow model within the checked horizon (`BMC K=N`, Scoped Z3 UNSAT). It does not claim global correctness.

Run from the repository root: `pnpm test` (or `pnpm test:pbt`). To scaffold your own adapter and oracle suite, invoke `/author-adapter` in Kiro.
