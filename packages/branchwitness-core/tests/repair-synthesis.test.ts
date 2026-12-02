/**
 * Unit tests for Core's domain-agnostic MUS-guided repair synthesis, IR interpreter and DAG
 * relaxation helpers. Synthetic workflows only (no adapter, no domain vocabulary).
 */
import { afterAll, describe, expect, it } from "vitest";
import {
  dependentOutcomeIds,
  proposeBmcIrRelaxations,
  relaxDagGuardClause,
  synthesizeVerifiedRepairs,
} from "../src/repair-synthesis.js";
import { nodeRepairBackend } from "../src/node-backend.js";
import { evaluateExpr, replayBmcActions } from "../src/replay.js";
import { checkDagReachabilityAndMus } from "../src/solver.js";
import { disposeZ3 } from "../src/z3-runtime.js";
import { E, type StateWorkflowIR } from "../src/types.js";

const at = (z: number) => E.eq(E.var("zone"), E.int(z));
const flag = E.eq(E.var("flag"), E.bool(true));

/**
 * Zones 0 -> 1 is one-way; the flag is only obtainable in zone 0; 1 -> 2 (goal) needs the flag.
 * Entering zone 1 without the flag is a reachable soft-lock. Blockers describe three relaxations:
 * a return edge (fine), "flag anywhere" (fine) and "gate without flag" (bypasses the milestone).
 */
function trapWorkflow(): StateWorkflowIR {
  return {
    id: "synthetic-trap",
    mode: "bmc",
    horizon: 6,
    vars: [
      { name: "zone", type: "int", min: 0, max: 2, initial: 0, role: "state" },
      { name: "flag", type: "bool", initial: false, role: "state" },
    ],
    clauses: [],
    initialState: { zone: 0, flag: false },
    transitions: [
      { id: "t_take", clauseId: "take_rule", label: "take flag", action: "take", guard: E.and(at(0), E.not(flag)), updates: { flag: E.bool(true) } },
      { id: "t_cross", clauseId: "cross_rule", label: "cross one-way", action: "cross", guard: at(0), updates: { zone: E.int(1) } },
      { id: "t_exit", clauseId: "exit_rule", label: "open gate", action: "exit", guard: E.and(at(1), flag), updates: { zone: E.int(2) } },
    ],
    structuralBlockers: [
      {
        id: "one_way_blocks_return",
        label: "one-way edge blocks return",
        relaxedTransition: { id: "t_back", clauseId: "one_way_blocks_return", label: "return", action: "back", guard: at(1), updates: { zone: E.int(0) } },
      },
      {
        id: "flag_only_in_zone0",
        label: "flag only in zone 0",
        relaxedTransition: { id: "t_take_any", clauseId: "flag_only_in_zone0", label: "take anywhere", action: "take_any", guard: E.not(flag), updates: { flag: E.bool(true) } },
      },
      {
        id: "gate_requires_flag",
        label: "gate requires flag",
        relaxedTransition: { id: "t_exit_free", clauseId: "gate_requires_flag", label: "gate without flag", action: "exit_free", guard: at(1), updates: { zone: E.int(2) } },
      },
    ],
    outcomes: [{ id: "goal", varName: "zone" }],
    goalExpr: at(2),
    requiredMilestones: [{ id: "flag_required", clauseId: "ms_flag", label: "flag before goal", expr: flag }],
  };
}

afterAll(async () => {
  await disposeZ3();
});

describe("IR interpreter (solver-independent concrete replay)", () => {
  it("evaluates expressions and replays guarded actions with milestones", () => {
    expect(evaluateExpr(E.ite(E.gt(E.int(3), E.int(2)), E.str("a"), E.str("b")), {})).toBe("a");
    const ir = trapWorkflow();
    const ok = replayBmcActions(ir, ["take", "cross", "exit"]);
    expect(ok.valid).toBe(true);
    expect(ok.goalReached).toBe(true);
    expect(ok.milestones.every((m) => m.satisfied)).toBe(true);
    const blocked = replayBmcActions(ir, ["cross", "exit"]);
    expect(blocked.valid).toBe(false);
    expect(blocked.steps[1].reason).toMatch(/guard_unsatisfied/);
  });
});

describe("synthesizeVerifiedRepairs (BMC)", () => {
  it("certifies the return edge, rejects the milestone bypass on Check 3", async () => {
    const res = await synthesizeVerifiedRepairs({ backend: nodeRepairBackend, ir: trapWorkflow() });
    expect(res.defectFound).toBe(true);
    expect(res.defectVerdict).toBe("CONFIRMED_DEADLOCK");
    expect(res.verdict).toBe("PROVEN_SAFE_SCOPED");
    const byClause = (id: string) => res.candidates.find((c) => c.relaxedClauseIds.includes(id))!;
    expect(byClause("one_way_blocks_return").status).toBe("CERTIFIED");
    expect(byClause("one_way_blocks_return").gate.checks.map((c) => c.actual)).toEqual(["UNSAT", "SAT", "UNSAT"]);
    expect(byClause("one_way_blocks_return").replay?.engine).toBe("ir-interpreter");
    const cheat = byClause("gate_requires_flag");
    expect(cheat.status).toBe("REJECTED_CHECK3");
    expect(cheat.verdict).toBe("CONFIRMED_SPEC_VIOLATION");
    expect(cheat.bypassTrace?.length).toBeGreaterThan(0);
    expect(res.certified).not.toBeNull();
    expect(res.certified!.status).toBe("CERTIFIED");
  });

  it("reports no defect (and no candidates) for a safe workflow", async () => {
    const ir = trapWorkflow();
    const safe: StateWorkflowIR = { ...ir, transitions: [...ir.transitions!, ir.structuralBlockers![0].relaxedTransition!], structuralBlockers: [] };
    const res = await synthesizeVerifiedRepairs({ backend: nodeRepairBackend, ir: safe });
    expect(res.defectFound).toBe(false);
    expect(res.verdict).toBe("PROVEN_SAFE_SCOPED");
    expect(res.candidates).toEqual([]);
  });

  it("falls back to trapped-state guard extensions when there are no structural blockers", async () => {
    const ir = { ...trapWorkflow(), structuralBlockers: [] };
    const res = await synthesizeVerifiedRepairs({ backend: nodeRepairBackend, ir });
    expect(res.defectFound).toBe(true);
    expect(res.candidates.length).toBeGreaterThan(0);
    expect(res.candidates.every((c) => c.strategy === "ir-relaxation")).toBe(true);
    // Every certified candidate keeps the milestone (Check 3 UNSAT) and replays in the interpreter.
    for (const c of res.candidates.filter((x) => x.status === "CERTIFIED")) {
      expect(c.gate.checks[2].actual).toBe("UNSAT");
      expect(c.replay?.qualifies).toBe(true);
    }
    // No duplicate proposals.
    expect(new Set(res.candidates.map((c) => c.id)).size).toBe(res.candidates.length);
  });

  it("proposeBmcIrRelaxations maps blocker ids to relaxed transitions", () => {
    const ir = trapWorkflow();
    const proposals = proposeBmcIrRelaxations(ir, {
      mode: "bmc",
      deadlock: { verdict: "CONFIRMED_DEADLOCK", deadlockKind: "REACHABLE_SOFT_LOCK", goalReachable: true, trapState: { zone: 1, flag: false }, cegarIterations: 1, horizon: 6, solveMs: 0, scopeSummary: "" },
      mus: { clauseIds: ["one_way_blocks_return"], clauses: [], isDeletionMinimal: true, checkedDrops: 1, solveMs: 0 },
    });
    expect(proposals).toHaveLength(1);
    expect(proposals[0].ir!.transitions!.some((t) => t.id === "t_back")).toBe(true);
    expect(proposals[0].ir!.structuralBlockers!.some((b) => b.id === "one_way_blocks_return")).toBe(false);
  });
});

/** Tiny DAG: q2 needs a = 'y' and b = 'y'; b is only asked when a != 'y'; q3 depends on q2. */
function dag(): StateWorkflowIR {
  const rel = (v: string) => E.eq(E.var(`rel__${v}`), E.bool(true));
  const guard = (id: string, target: string, conj: ReturnType<typeof E.eq>) => ({
    id, label: id, kind: "guard" as const, targetVar: `rel__${target}`, expr: E.implies(rel(target), conj), trackForMus: true,
  });
  const ff = (v: string) => ({
    id: `ff_${v}`, label: "ff", kind: "invariant" as const, targetVar: v,
    expr: E.implies(E.neq(E.var(v), E.str("")), rel(v)), trackForMus: false,
  });
  const vars = ["a", "b", "q2", "q3"].flatMap((v) => [
    { name: v, type: "enum" as const, domain: ["", "n", "y"], initial: "", role: "input" as const },
    { name: `rel__${v}`, type: "bool" as const, role: "outcome" as const },
  ]);
  const aY = E.eq(E.var("a"), E.str("y"));
  const bY = E.eq(E.var("b"), E.str("y"));
  const q2Y = E.eq(E.var("q2"), E.str("y"));
  return {
    id: "tiny-dag",
    mode: "dag",
    vars,
    clauses: [
      { id: "rel_always_a", label: "a always", kind: "guard", targetVar: "rel__a", expr: rel("a"), trackForMus: false },
      guard("rel_b_c1", "b", E.neq(E.var("a"), E.str("y"))),
      { id: "rev_b", label: "rev b", kind: "binding", targetVar: "rel__b", expr: E.implies(E.neq(E.var("a"), E.str("y")), rel("b")), trackForMus: false },
      ff("b"),
      guard("rel_q2_c1", "q2", aY),
      guard("rel_q2_c2", "q2", bY),
      { id: "rev_q2", label: "rev q2", kind: "binding", targetVar: "rel__q2", expr: E.implies(E.and(aY, bY), rel("q2")), trackForMus: false },
      ff("q2"),
      guard("rel_q3_c1", "q3", q2Y),
      { id: "rev_q3", label: "rev q3", kind: "binding", targetVar: "rel__q3", expr: E.implies(q2Y, rel("q3")), trackForMus: false },
    ],
    outcomes: ["a", "b", "q2", "q3"].map((v) => ({ id: v, varName: `rel__${v}`, reachExpr: rel(v) })),
  };
}

describe("DAG relaxation helpers", () => {
  it("relaxDagGuardClause drops the guard and its conjunct in the reverse binding", async () => {
    const ir = dag();
    expect((await checkDagReachabilityAndMus(ir, "q2")).status).toBe("UNSAT");
    const relaxed = relaxDagGuardClause(ir, "rel_q2_c1")!;
    expect(relaxed.clauses.some((c) => c.id === "rel_q2_c1")).toBe(false);
    const rev = relaxed.clauses.find((c) => c.id === "rev_q2")!;
    expect(rev.expr.op === "implies" && rev.expr.premise.op).toBe("eq");
    expect((await checkDagReachabilityAndMus(relaxed, "q2")).status).toBe("SAT");
  });

  it("dependentOutcomeIds finds downstream outcomes", () => {
    expect(dependentOutcomeIds(dag(), "q2")).toEqual(["q3"]);
  });

  it("synthesizeVerifiedRepairs (DAG, IR fallback) allows dead dependents to change and rejects upstream edits", async () => {
    const res = await synthesizeVerifiedRepairs({
      backend: nodeRepairBackend,
      ir: dag(),
      targetOutcomeId: "q2",
      // No concrete runtime exists for a raw IR; accept the interpreter-free witness for this unit test.
      replayCandidate: async () => ({ qualifies: true, engine: "test-double" }),
    });
    expect(res.defectFound).toBe(true);
    const status = Object.fromEntries(res.candidates.map((c) => [c.relaxedClauseIds[0], c.status]));
    expect(status.rel_q2_c1).toBe("CERTIFIED");
    expect(status.rel_q2_c2).toBe("CERTIFIED");
    expect(status.rel_b_c1).toBe("REJECTED_CHECK3");
    expect(res.candidates[0].allowedChangedOutcomes).toEqual(["q2", "q3"]);
  });

  it("without any concrete replay, DAG candidates are not certified (UNKNOWN_UNMODELED)", async () => {
    const res = await synthesizeVerifiedRepairs({ backend: nodeRepairBackend, ir: dag(), targetOutcomeId: "q2" });
    const gatePassed = res.candidates.filter((c) => c.gate.passed);
    expect(gatePassed.length).toBeGreaterThan(0);
    expect(gatePassed.every((c) => c.status === "REJECTED_REPLAY" && c.verdict === "UNKNOWN_UNMODELED")).toBe(true);
    expect(res.certified).toBeNull();
  });
});
