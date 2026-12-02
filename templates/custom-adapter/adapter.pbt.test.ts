import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { E, checkBmcDeadlocksAndMus, disposeZ3, verifyRepairGate, type StateWorkflowIR } from "@branchwitness/core";
import { EscrowAdapter, type EscrowWorkflow } from "./src/index.js";

/** Mutation = workflow flags + BMC horizon + `cheat` (a repair that drops the receipt guard on `close`). */
type Mutation = EscrowWorkflow & { horizon: number; cheat: boolean };

// Independent oracle: plain-TS exhaustive BFS over (state, hasReceipt). No Z3, no IR.
type S = { s: number; r: boolean };
const key = (x: S) => `${x.s}|${x.r}`;

function succ(m: Mutation, x: S): S[] {
  const out: S[] = [];
  if (x.s === 0) out.push({ s: 1, r: x.r });
  if (x.s === 1 && m.receipt && !x.r) out.push({ s: 1, r: true });
  if (x.s === 1) out.push({ s: 2, r: x.r });
  if (x.s === 1 && (!m.receipt || m.cheat || x.r)) out.push({ s: 3, r: x.r });
  if (x.s === 2 && m.refund) out.push({ s: m.version === "v2" ? 5 : 4, r: x.r });
  if (x.s === 4) out.push({ s: 3, r: true });
  return out;
}

/** All states reachable from `from` in <= k steps (stutter semantics, as in Core's BMC). */
function reach(m: Mutation, from: S, k: number): S[] {
  const seen = new Map<string, S>([[key(from), from]]);
  let frontier = [from];
  for (let i = 0; i < k; i++) {
    const next: S[] = [];
    for (const x of frontier) for (const n of succ(m, x)) if (!seen.has(key(n))) { seen.set(key(n), n); next.push(n); }
    frontier = next;
  }
  return [...seen.values()];
}

function oracle(m: Mutation) {
  const all = reach(m, { s: 0, r: false }, m.horizon);
  const goalReachable = all.some((x) => x.s === 3);
  const trap = all.some((x) => x.s !== 3 && !reach(m, x, m.horizon).some((t) => t.s === 3));
  const kind = !goalReachable ? "UNREACHABLE_GOAL" : trap ? "REACHABLE_SOFT_LOCK" : "NONE";
  const bypass = m.receipt && all.some((x) => x.s === 3 && !x.r);
  const arbitration = all.some((x) => x.s === 5);
  return { goalReachable, kind, bypass, arbitration, gate: kind === "NONE" && goalReachable && !bypass };
}

function build(m: Mutation): StateWorkflowIR {
  const ir = { ...EscrowAdapter.compileToIR(m), horizon: m.horizon };
  if (!m.cheat) return ir;
  const open = E.eq(E.var("state"), E.int(1));
  return { ...ir, transitions: ir.transitions!.map((t) => (t.action === "close" ? { ...t, guard: open } : t)) };
}

const mutation = fc.record({
  id: fc.constant("pbt"),
  version: fc.constantFrom("v1" as const, "v2" as const),
  refund: fc.boolean(),
  receipt: fc.boolean(),
  horizon: fc.integer({ min: 2, max: 8 }),
  cheat: fc.boolean(),
});
const msg = (verdict: string, m: Mutation) => `${verdict} @ BMC K=${m.horizon} ${JSON.stringify(m)}`;

describe("Escrow reference adapter: Correctness Property suite (PBT, Core Z3 vs exhaustive BFS Oracle)", () => {
  afterAll(async () => { await disposeZ3(); });

  it("PBT Properties 1-5: checkBmcDeadlocksAndMus matches BFS oracle over 100 mutations", async () => {
    await fc.assert(
      fc.asyncProperty(mutation, async (m) => {
        const o = oracle(m);
        const r = await checkBmcDeadlocksAndMus(build(m));
        const ctx = msg(r.verdict, m);
        expect(r.deadlockKind, `P1 ${ctx}`).toBe(o.kind); // Property 1
        expect(r.goalReachable, `P2 ${ctx}`).toBe(o.goalReachable); // Property 2
        if (o.kind === "NONE") { // Property 3 (claim scoped to BMC K=N, not global)
          expect(r.verdict, `P3 ${ctx}`).toBe("PROVEN_SAFE_SCOPED");
          expect(r.scopeSummary, `P3 ${ctx}`).toContain(`K=${m.horizon}`);
        } else expect(r.verdict, `P4 ${ctx}`).toBe("CONFIRMED_DEADLOCK"); // Property 4
        if (m.version === "v2" && m.refund && o.arbitration) // Property 5
          expect(r.mus?.clauseIds.length, `P5 ${ctx}`).toBeGreaterThan(0);
      }),
      { numRuns: 100 },
    );
  });

  it("PBT Properties 6-8: verifyRepairGate three checks match BFS oracle over 100 mutations", async () => {
    await fc.assert(
      fc.asyncProperty(mutation, async (m) => {
        const o = oracle(m);
        const g = await verifyRepairGate({ mode: "bmc", patchedIR: build(m) });
        const ctx = msg(g.verdict, m);
        expect(g.checks[0].actual, `P6 ${ctx}`).toBe(o.kind === "NONE" ? "UNSAT" : "SAT");
        expect(g.checks[1].actual, `P7 ${ctx}`).toBe(o.goalReachable ? "SAT" : "UNSAT");
        expect(g.checks[2].actual, `P8 ${ctx}`).toBe(o.bypass ? "SAT" : "UNSAT");
        expect(g.passed, ctx).toBe(o.gate);
        expect(g.verdict, ctx).toBe(o.gate ? "PROVEN_SAFE_SCOPED" : o.bypass ? "CONFIRMED_SPEC_VIOLATION" : "CONFIRMED_DEADLOCK");
        if (g.checks[1].passed && !m.cheat) { // Check 2 witness replays concretely in the adapter's own simulator
          const steps = EscrowAdapter.extractInputSteps(g.checks[1].witnessTrace ?? [], build(m));
          expect(steps.length, `P7 ${ctx}`).toBeGreaterThan(0);
          expect((await EscrowAdapter.replay(m, steps)).reachedClosed, `P7 replay ${ctx}`).toBe(true);
        }
      }),
      { numRuns: 100 },
    );
  });

  it("PBT Property 9: unrecognized version surfaces UNKNOWN_UNMODELED, never safe", () => {
    fc.assert(
      fc.property(fc.string().filter((v) => v !== "v1" && v !== "v2"), fc.boolean(), fc.boolean(), (version, refund, receipt) => {
        const ir = EscrowAdapter.compileToIR({ id: "u", version: version as "v1", refund, receipt });
        expect(ir.unmodeled?.map((u) => u.id)).toEqual(["version"]);
      }),
      { numRuns: 100 },
    );
  });

  it("PBT Property 10: flag-disabled transitions are absent from the compiled IR", () => {
    fc.assert(
      fc.property(mutation, (m) => {
        const actions = EscrowAdapter.compileToIR(m).transitions!.map((t) => t.action);
        expect(actions.includes("issue_receipt")).toBe(m.receipt);
        expect(actions.includes("refund")).toBe(m.refund);
      }),
      { numRuns: 100 },
    );
  });

  it("v2 + refund + receipt at K=6: CONFIRMED_DEADLOCK with a non-empty MUS; v1 is PROVEN_SAFE_SCOPED at K=6", async () => {
    const base = { id: "fixed", refund: true, receipt: true };
    const v2 = await checkBmcDeadlocksAndMus(EscrowAdapter.compileToIR({ ...base, version: "v2" }));
    expect(v2.verdict).toBe("CONFIRMED_DEADLOCK");
    expect(v2.deadlockKind).toBe("REACHABLE_SOFT_LOCK");
    expect(v2.mus?.clauseIds.length).toBeGreaterThan(0);
    const v1 = await checkBmcDeadlocksAndMus(EscrowAdapter.compileToIR({ ...base, version: "v1" }));
    expect(v1.verdict).toBe("PROVEN_SAFE_SCOPED");
    expect(v1.scopeSummary).toContain("K=6");
  });

  it("repair gate rejects a repair that deletes the goal transitions and one that drops the receipt guard", async () => {
    const ir = EscrowAdapter.compileToIR({ id: "r", version: "v1", refund: true, receipt: true });
    const noGoal = { ...ir, transitions: ir.transitions!.filter((t) => t.action !== "close" && t.action !== "settle") };
    const g1 = await verifyRepairGate({ mode: "bmc", patchedIR: noGoal });
    expect(g1.passed).toBe(false);
    expect(g1.verdict).toBe("CONFIRMED_DEADLOCK");
    const g2 = await verifyRepairGate({ mode: "bmc", patchedIR: build({ id: "r", version: "v1", refund: true, receipt: true, horizon: 6, cheat: true }) });
    expect(g2.passed).toBe(false);
    expect(g2.verdict).toBe("CONFIRMED_SPEC_VIOLATION");
  });
});
