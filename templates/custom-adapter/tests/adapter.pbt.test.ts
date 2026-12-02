import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { checkBmcDeadlocksAndMus, disposeZ3, verifyRepairGate } from "@branchwitness/core";
import { EscrowAdapter, type EscrowWorkflow } from "../src/index.js";

// Independent oracle: plain-TS exhaustive BFS over (state, hasReceipt), no Z3.
type S = { state: number; r: boolean };
const key = (s: S) => `${s.state}|${s.r}`;

function succ(wf: EscrowWorkflow, s: S): S[] {
  const out: S[] = [];
  if (s.state === 0) out.push({ state: 1, r: s.r });
  if (s.state === 1 && !s.r) out.push({ state: 1, r: true });
  if (s.state === 1) out.push({ state: 2, r: s.r });
  if (s.state === 1 && (!wf.requireReceiptBeforeClose || s.r)) out.push({ state: 3, r: s.r });
  if (s.state === 2 && wf.allowDisputeRefund) out.push({ state: 1, r: s.r });
  return out;
}

/** All states reachable from `from` in <= k steps. */
function reach(wf: EscrowWorkflow, from: S, k: number): Map<string, S> {
  const seen = new Map<string, S>([[key(from), from]]);
  let frontier = [from];
  for (let i = 0; i < k; i++) {
    const next: S[] = [];
    for (const s of frontier) for (const n of succ(wf, s)) if (!seen.has(key(n))) { seen.set(key(n), n); next.push(n); }
    frontier = next;
  }
  return seen;
}

function oracle(wf: EscrowWorkflow, k: number) {
  const init: S = { state: 0, r: false };
  const fromInit = [...reach(wf, init, k).values()];
  const goalReachable = fromInit.some((s) => s.state === 3);
  const trap = fromInit.some((s) => s.state !== 3 && ![...reach(wf, s, k).values()].some((t) => t.state === 3));
  const bypass = fromInit.some((s) => s.state === 3 && !s.r);
  const kind = !goalReachable ? "UNREACHABLE_GOAL" : trap ? "REACHABLE_SOFT_LOCK" : "NONE";
  return { goalReachable, kind, bypass, gate: kind === "NONE" && goalReachable && !bypass };
}

describe("Escrow starter adapter PBT: Z3 core vs exhaustive BFS oracle", () => {
  afterAll(async () => { await disposeZ3(); });

  const arb = fc.record({
    allowDisputeRefund: fc.boolean(),
    requireReceiptBeforeClose: fc.boolean(),
    horizon: fc.integer({ min: 2, max: 8 }),
  });

  it("checkBmcDeadlocksAndMus + verifyRepairGate agree with BFS oracle (100 runs)", async () => {
    await fc.assert(
      fc.asyncProperty(arb, async ({ horizon, ...flags }) => {
        const wf: EscrowWorkflow = { id: "pbt", ...flags };
        const ir = { ...EscrowAdapter.compileToIR(wf), horizon };
        const o = oracle(wf, horizon);

        const dl = await checkBmcDeadlocksAndMus(ir);
        expect(dl.deadlockKind).toBe(o.kind);
        expect(dl.goalReachable).toBe(o.goalReachable);

        const gate = await verifyRepairGate({ mode: "bmc", patchedIR: ir });
        expect(gate.checks[0].passed).toBe(o.kind === "NONE");
        expect(gate.checks[1].passed).toBe(o.goalReachable);
        expect(gate.checks[2].passed).toBe(!o.bypass);
        expect(gate.passed).toBe(o.gate);
      }),
      { numRuns: 100 },
    );
  });

  it("Check 3 rejects milestone bypass when requireReceiptBeforeClose is removed", async () => {
    const wf: EscrowWorkflow = { id: "cheat", allowDisputeRefund: true, requireReceiptBeforeClose: false };
    const gate = await verifyRepairGate({ mode: "bmc", patchedIR: EscrowAdapter.compileToIR(wf) });
    expect(gate.checks[2].passed).toBe(false);
    expect(gate.checks[2].actual).toBe("SAT");
    expect(gate.passed).toBe(false);
    expect(gate.verdict).toBe("CONFIRMED_SPEC_VIOLATION");
  });

  it("Safe escrow (refund + receipt required) passes all 3 checks", async () => {
    const wf: EscrowWorkflow = { id: "safe", allowDisputeRefund: true, requireReceiptBeforeClose: true };
    const gate = await verifyRepairGate({ mode: "bmc", patchedIR: EscrowAdapter.compileToIR(wf) });
    expect(gate.checks.map((c) => c.actual)).toEqual(["UNSAT", "SAT", "UNSAT"]);
    expect(gate.passed).toBe(true);
  });
});
