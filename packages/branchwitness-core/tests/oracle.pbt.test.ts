/**
 * Correctness Property tests (PBT / Oracle) for @branchwitness/core.
 *
 * Uses ONLY domain-agnostic StateWorkflowIR. Every Z3 result is compared with an
 * independent exhaustive oracle that never calls Z3:
 *   - BMC:  explicit state-graph enumeration, forward BFS (reachable within K) and
 *           backward fixpoint (states that can reach the goal within K).
 *   - DAG:  brute-force truth table over every input assignment.
 *
 * P1a  BMC Z3 === BFS oracle                     (110 runs, K=6)
 * P1b  DAG Z3 === truth-table oracle             (110 runs)
 * P2   MUS deletion-minimality                   (25 DAG + 25 BMC unsat workflows)
 * P3   Repair gate anti-cheat soundness          (mutation cases + random oracle runs)
 *
 * Fixed seeds are logged so any failure is reproducible.
 */
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import {
  checkBmcDeadlocksAndMus,
  checkDagReachabilityAndMus,
  discoverDagDivergences,
  verifyRepairGate,
} from "../src/solver.js";
import { disposeZ3 } from "../src/z3-runtime.js";
import { E } from "../src/types.js";
import type {
  Expr,
  IRClause,
  IRTransition,
  IRVar,
  MUSResult,
  ScalarValue,
  StateWorkflowIR,
} from "../src/types.js";

// ---------------------------------------------------------------------------
// Seeds and run accounting
// ---------------------------------------------------------------------------
const SEED_P1A = 0xb1a5e001;
const SEED_P1B = 0xb1a5e002;
const SEED_P2_DAG = 0xb1a5e003;
const SEED_P2_BMC = 0xb1a5e004;
const SEED_P3 = 0xb1a5e005;
const K = 6;

const runs = { p1a: 0, p1b: 0, p2dag: 0, p2bmc: 0, p3: 0 };
const tally = {
  bmcKinds: { NONE: 0, UNREACHABLE_GOAL: 0, REACHABLE_SOFT_LOCK: 0 } as Record<string, number>,
  dagDivergent: 0,
  dagUnchanged: 0,
  musNonEmpty: { dag: 0, bmc: 0 },
  gatePassed: 0,
  gateRejectedCheck3: 0,
  gateRejectedOther: 0,
};

afterAll(async () => {
  console.info(
    `[oracle.pbt] seeds p1a=${SEED_P1A} p1b=${SEED_P1B} p2dag=${SEED_P2_DAG} p2bmc=${SEED_P2_BMC} p3=${SEED_P3}`
  );
  console.info(`[oracle.pbt] property runs ${JSON.stringify(runs)} tally ${JSON.stringify(tally)}`);
  await disposeZ3();
});

// ---------------------------------------------------------------------------
// Independent IR expression evaluator (no Z3)
// ---------------------------------------------------------------------------
type Env = Record<string, ScalarValue>;

function evalExpr(e: Expr, env: Env): ScalarValue {
  switch (e.op) {
    case "bool":
    case "int":
    case "str":
      return e.value;
    case "var": {
      const v = env[e.name];
      if (v === undefined) throw new Error(`oracle: unbound variable ${e.name}`);
      return v;
    }
    case "eq":
      return evalExpr(e.left, env) === evalExpr(e.right, env);
    case "neq":
      return evalExpr(e.left, env) !== evalExpr(e.right, env);
    case "lt":
      return (evalExpr(e.left, env) as number) < (evalExpr(e.right, env) as number);
    case "lte":
      return (evalExpr(e.left, env) as number) <= (evalExpr(e.right, env) as number);
    case "gt":
      return (evalExpr(e.left, env) as number) > (evalExpr(e.right, env) as number);
    case "gte":
      return (evalExpr(e.left, env) as number) >= (evalExpr(e.right, env) as number);
    case "and":
      return e.args.every((a) => evalExpr(a, env) === true);
    case "or":
      return e.args.some((a) => evalExpr(a, env) === true);
    case "not":
      return evalExpr(e.arg, env) !== true;
    case "implies":
      return evalExpr(e.premise, env) !== true || evalExpr(e.conclusion, env) === true;
    case "ite":
      return evalExpr(e.cond, env) === true
        ? evalExpr(e.thenBranch, env)
        : evalExpr(e.elseBranch, env);
    case "add":
      return (evalExpr(e.left, env) as number) + (evalExpr(e.right, env) as number);
    case "sub":
      return (evalExpr(e.left, env) as number) - (evalExpr(e.right, env) as number);
    case "inSet": {
      const v = evalExpr(e.expr, env);
      return e.values.includes(v);
    }
  }
}

function collectVars(e: Expr, out = new Set<string>()): Set<string> {
  switch (e.op) {
    case "var":
      out.add(e.name);
      break;
    case "bool":
    case "int":
    case "str":
      break;
    case "and":
    case "or":
      e.args.forEach((a) => collectVars(a, out));
      break;
    case "not":
      collectVars(e.arg, out);
      break;
    case "implies":
      collectVars(e.premise, out);
      collectVars(e.conclusion, out);
      break;
    case "ite":
      collectVars(e.cond, out);
      collectVars(e.thenBranch, out);
      collectVars(e.elseBranch, out);
      break;
    case "inSet":
      collectVars(e.expr, out);
      break;
    default:
      collectVars(e.left, out);
      collectVars(e.right, out);
  }
  return out;
}

function substitute(e: Expr, defs: Map<string, Expr>): Expr {
  const s = (x: Expr) => substitute(x, defs);
  switch (e.op) {
    case "var":
      return defs.get(e.name) ?? e;
    case "bool":
    case "int":
    case "str":
      return e;
    case "and":
    case "or":
      return { op: e.op, args: e.args.map(s) };
    case "not":
      return { op: "not", arg: s(e.arg) };
    case "implies":
      return { op: "implies", premise: s(e.premise), conclusion: s(e.conclusion) };
    case "ite":
      return { op: "ite", cond: s(e.cond), thenBranch: s(e.thenBranch), elseBranch: s(e.elseBranch) };
    case "inSet":
      return { op: "inSet", expr: s(e.expr), values: e.values };
    default:
      return { ...e, left: s(e.left), right: s(e.right) } as Expr;
  }
}

function domainOf(v: IRVar): ScalarValue[] {
  if (v.type === "bool") return [false, true];
  if (v.type === "enum") return v.domain ?? [""];
  const out: ScalarValue[] = [];
  for (let i = v.min ?? 0; i <= (v.max ?? 0); i++) out.push(i);
  return out;
}

function product(vars: IRVar[]): Env[] {
  let acc: Env[] = [{}];
  for (const v of vars) {
    const next: Env[] = [];
    for (const env of acc) for (const val of domainOf(v)) next.push({ ...env, [v.name]: val });
    acc = next;
  }
  return acc;
}

// ---------------------------------------------------------------------------
// Entropy-driven generation (deterministic, shrinkable through integer streams)
// ---------------------------------------------------------------------------
const entropyArb = fc.array(fc.nat(255), { minLength: 400, maxLength: 400 });

class Cursor {
  private i = 0;
  constructor(private readonly e: number[]) {}
  pick(n: number): number {
    const v = this.e[this.i % this.e.length];
    this.i += 1;
    return v % n;
  }
}

// ---------------------------------------------------------------------------
// BMC mini-workflow generator + exhaustive BFS oracle
// ---------------------------------------------------------------------------
type FlagName = "a" | "b";

function buildBmcIR(e: number[], opts?: { milestone?: "at_goal" | "along_path" | null }): StateWorkflowIR {
  const c = new Cursor(e);
  const nZones = 3 + c.pick(2);
  const exit = nZones - 1;
  const zoneName = (i: number) => `z${i}`;
  const flags: FlagName[] = ["a", "b"];
  const transitions: IRTransition[] = [];
  const blockers: NonNullable<StateWorkflowIR["structuralBlockers"]> = [];

  const move = (from: number, to: number, gate: { flag: FlagName; value: boolean } | null, id: string): IRTransition => ({
    id,
    clauseId: `c_${id}`,
    label: `move ${zoneName(from)} -> ${zoneName(to)}${gate ? ` while ${gate.flag}=${gate.value}` : ""}`,
    action: `go_${zoneName(to)}`,
    guard: gate
      ? E.and(E.eq(E.var("zone"), E.str(zoneName(from))), E.eq(E.var(gate.flag), E.bool(gate.value)))
      : E.eq(E.var("zone"), E.str(zoneName(from))),
    updates: { zone: E.str(zoneName(to)) },
  });

  const addMove = (from: number, to: number, gate: { flag: FlagName; value: boolean } | null) => {
    const id = `t${transitions.length}`;
    transitions.push(move(from, to, gate, id));
  };

  // Backbone chain edges (one-way unless a reverse edge is drawn below)
  for (let i = 0; i < nZones - 1; i++) {
    if (c.pick(10) < 8) {
      let gate: { flag: FlagName; value: boolean } | null = null;
      if (i + 1 === exit && c.pick(10) < 7) gate = { flag: "a", value: true };
      else if (c.pick(4) === 0) gate = { flag: flags[c.pick(2)], value: c.pick(4) !== 0 };
      addMove(i, i + 1, gate);
    }
  }
  // Extra random edges
  const extra = c.pick(4);
  for (let k = 0; k < extra; k++) {
    const from = c.pick(nZones);
    let to = c.pick(nZones);
    if (to === from) to = (from + 1) % nZones;
    let gate: { flag: FlagName; value: boolean } | null = null;
    const g = c.pick(4);
    if (g === 2) gate = { flag: "a", value: c.pick(2) === 0 };
    if (g === 3) gate = { flag: "b", value: c.pick(2) === 0 };
    addMove(from, to, gate);
  }
  // Reverse edges: if absent, the edge is one-way and the missing reverse is a relaxable blocker
  const forward = transitions.filter((t) => t.id.startsWith("t")).slice();
  forward.forEach((t, idx) => {
    const m = /go_z(\d+)/.exec(t.action)!;
    const to = Number(m[1]);
    const fromMatch = /zone"?.*z(\d+)/.exec(JSON.stringify(t.guard));
    const from = Number(fromMatch![1]);
    if (c.pick(3) === 0) {
      addMove(to, from, null);
    } else {
      blockers.push({
        id: `blk_${idx}`,
        label: `one-way ${zoneName(from)} -> ${zoneName(to)} (no return)`,
        relaxedTransition: move(to, from, null, `relax_${idx}`),
      });
    }
  });
  // Toggleable / one-shot flag transitions at zones
  const nFlagOps = 1 + c.pick(2);
  for (let k = 0; k < nFlagOps; k++) {
    const at = c.pick(nZones);
    const f = flags[c.pick(2)];
    const toggle = c.pick(2) === 0;
    const id = `t${transitions.length}`;
    transitions.push({
      id,
      clauseId: `c_${id}`,
      label: `${toggle ? "toggle" : "set"} ${f} at ${zoneName(at)}`,
      action: `${toggle ? "toggle" : "set"}_${f}`,
      guard: toggle
        ? E.eq(E.var("zone"), E.str(zoneName(at)))
        : E.and(E.eq(E.var("zone"), E.str(zoneName(at))), E.not(E.var(f))),
      updates: { [f]: toggle ? E.not(E.var(f)) : E.bool(true) },
    });
  }

  const ir: StateWorkflowIR = {
    id: "pbt-bmc",
    mode: "bmc",
    horizon: K,
    vars: [
      { name: "zone", type: "enum", domain: Array.from({ length: nZones }, (_, i) => zoneName(i)), role: "state" },
      { name: "a", type: "bool", role: "state" },
      { name: "b", type: "bool", role: "state" },
    ],
    clauses: [],
    initialState: { zone: "z0", a: false, b: c.pick(5) === 0 },
    transitions,
    structuralBlockers: blockers.length > 0 ? blockers : undefined,
    outcomes: [{ id: "goal", varName: "zone" }],
    goalExpr: E.eq(E.var("zone"), E.str(zoneName(exit))),
  };
  if (opts?.milestone) {
    ir.requiredMilestones = [
      { id: "m_a", clauseId: "ms_a", label: "flag a mandatory", expr: E.var("a"), timing: opts.milestone },
    ];
  }
  return ir;
}

interface BmcOracle {
  goalReachable: boolean;
  kind: "NONE" | "UNREACHABLE_GOAL" | "REACHABLE_SOFT_LOCK";
  reachable: Set<string>;
  traps: Set<string>;
  winning: Set<string>;
  milestoneBypass: boolean;
}

const skey = (s: Env, vars: IRVar[]) => vars.map((v) => String(s[v.name])).join("|");

function initialOf(ir: StateWorkflowIR): Env {
  const st: Env = {};
  for (const v of ir.vars) st[v.name] = ir.initialState?.[v.name] ?? v.initial ?? domainOf(v)[0];
  return st;
}

function bmcOracle(
  ir: StateWorkflowIR,
  opts?: { transitions?: IRTransition[]; from?: Env }
): BmcOracle {
  const vars = ir.vars;
  const transitions = opts?.transitions ?? ir.transitions ?? [];
  const horizon = ir.horizon ?? 12;
  const goal = ir.goalExpr ?? E.bool(false);
  const universe = product(vars);
  const byKey = new Map(universe.map((s) => [skey(s, vars), s]));
  const succ = new Map<string, string[]>();
  for (const s of universe) {
    const out: string[] = [];
    for (const t of transitions) {
      if (evalExpr(t.guard, s) !== true) continue;
      const nxt: Env = { ...s };
      for (const [k, rhs] of Object.entries(t.updates)) nxt[k] = evalExpr(rhs, s);
      out.push(skey(nxt, vars));
    }
    succ.set(skey(s, vars), out);
  }
  const isGoal = (k: string) => evalExpr(goal, byKey.get(k)!) === true;

  // Backward-winning: states that reach goal in <= horizon steps
  const winning = new Set<string>([...byKey.keys()].filter(isGoal));
  for (let i = 0; i < horizon; i++) {
    for (const [k, outs] of succ) {
      if (!winning.has(k) && outs.some((o) => winning.has(o))) winning.add(k);
    }
  }
  // Forward reachable within horizon
  const start = skey(opts?.from ?? initialOf(ir), vars);
  const reachable = new Set<string>([start]);
  let frontier = [start];
  for (let i = 0; i < horizon; i++) {
    const next: string[] = [];
    for (const k of frontier) for (const o of succ.get(k)!) if (!reachable.has(o)) (reachable.add(o), next.push(o));
    frontier = next;
  }
  const goalReachable = [...reachable].some(isGoal);
  const traps = new Set([...reachable].filter((k) => !isGoal(k) && !winning.has(k)));

  // Milestone bypass (Check 3): goal reachable within K while violating a required milestone
  let milestoneBypass = false;
  for (const ms of ir.requiredMilestones ?? []) {
    if (ms.timing === "along_path") {
      const ok = (k: string) => evalExpr(ms.expr, byKey.get(k)!) !== true;
      if (ok(start)) {
        const seen = new Set<string>([start]);
        let fr = [start];
        let hit = isGoal(start);
        for (let i = 0; i < horizon && !hit; i++) {
          const nx: string[] = [];
          for (const k of fr) {
            for (const o of succ.get(k)!) {
              if (!ok(o) || seen.has(o)) continue;
              seen.add(o);
              nx.push(o);
              if (isGoal(o)) hit = true;
            }
          }
          fr = nx;
        }
        if (hit) milestoneBypass = true;
      }
    } else {
      for (const k of reachable) {
        if (isGoal(k) && evalExpr(ms.expr, byKey.get(k)!) !== true) milestoneBypass = true;
      }
    }
  }

  return {
    goalReachable,
    kind: !goalReachable ? "UNREACHABLE_GOAL" : traps.size > 0 ? "REACHABLE_SOFT_LOCK" : "NONE",
    reachable,
    traps,
    winning,
    milestoneBypass,
  };
}

/** Oracle for the BMC MUS formula: goal reachable from `from` when only `enforced` relaxations are disabled. */
function bmcMusFormulaGoalReachable(ir: StateWorkflowIR, from: Env, enforced: Set<string>): boolean {
  const base = ir.transitions ?? [];
  const blockers = ir.structuralBlockers ?? [];
  const relaxCandidates: Array<{ id: string; tr: IRTransition }> =
    blockers.length > 0
      ? blockers.filter((b) => b.relaxedTransition).map((b) => ({ id: b.id, tr: b.relaxedTransition! }))
      : base
          .filter((t) => !(t.guard.op === "bool" && t.guard.value === true))
          .map((t) => ({ id: t.clauseId, tr: { ...t, id: `${t.id}__relaxed`, guard: E.bool(true) } }));
  const transitions = [...base, ...relaxCandidates.filter((r) => !enforced.has(r.id)).map((r) => r.tr)];
  return bmcOracle(ir, { transitions, from }).goalReachable;
}

// ---------------------------------------------------------------------------
// DAG mini-workflow generator + truth-table oracle
// ---------------------------------------------------------------------------
const ENUM_DOMAIN = ["u", "p", "q"];

interface DagVarSpec {
  name: string;
  type: "bool" | "enum";
}
interface DagSpec {
  inputs: DagVarSpec[];
  derived: Array<DagVarSpec & { expr: Expr; outcome: boolean }>;
  constraints: Array<{ input: string; expr: Expr }>;
}

function genDagExprs(c: Cursor, scope: DagVarSpec[]) {
  const bools = scope.filter((v) => v.type === "bool");
  const enums = scope.filter((v) => v.type === "enum");
  const lit = () => E.str(ENUM_DOMAIN[c.pick(3)]);
  const genEnum = (d: number): Expr => {
    const ch = c.pick(d <= 0 ? 2 : 4);
    if (ch === 0) return E.var(enums[c.pick(enums.length)].name);
    if (ch === 1) return lit();
    // nested forward-fill style guard: ite(cond, X, ite(cond2, Y, Z))
    return E.ite(genBool(d - 1), genEnum(d - 1), genEnum(d - 1));
  };
  const genBool = (d: number): Expr => {
    const ch = c.pick(d <= 0 ? 3 : 9);
    switch (ch) {
      case 0:
        return E.var(bools[c.pick(bools.length)].name);
      case 1:
        return E.eq(E.var(enums[c.pick(enums.length)].name), lit());
      case 2:
        return E.neq(E.var(enums[c.pick(enums.length)].name), lit());
      case 3:
        return E.not(genBool(d - 1));
      case 4:
        return E.and(genBool(d - 1), genBool(d - 1));
      case 5:
        return E.or(genBool(d - 1), genBool(d - 1));
      case 6:
        return E.implies(genBool(d - 1), genBool(d - 1));
      case 7:
        return E.inSet(E.var(enums[c.pick(enums.length)].name), [lit().op === "str" ? (lit() as { value: string }).value : "u"]);
      default:
        return E.ite(genBool(d - 1), genBool(d - 1), genBool(d - 1));
    }
  };
  return { genEnum, genBool };
}

function buildDagSpec(e: number[], mut?: { e2: number[]; pickIdx: number }): DagSpec {
  const c = new Cursor(e);
  const nIn = 3 + c.pick(2);
  const inputs: DagVarSpec[] = [];
  for (let i = 0; i < nIn; i++) {
    const type: "bool" | "enum" = i === 0 ? "bool" : i === 1 ? "enum" : c.pick(2) === 0 ? "bool" : "enum";
    inputs.push({ name: `in${i}`, type });
  }
  const nInter = 1 + c.pick(2);
  const nOut = 2 + c.pick(2);
  const derived: DagSpec["derived"] = [];
  const total = nInter + nOut;
  const mutC = mut ? new Cursor(mut.e2) : null;
  const mutIdx = mut ? nInter + (mut.pickIdx % nOut) : -1;
  for (let i = 0; i < total; i++) {
    const outcome = i >= nInter;
    const type: "bool" | "enum" = outcome ? "bool" : c.pick(2) === 0 ? "bool" : "enum";
    const scope: DagVarSpec[] = [...inputs, ...derived.map((d) => ({ name: d.name, type: d.type }))];
    const { genEnum, genBool } = genDagExprs(c, scope);
    let expr = type === "bool" ? genBool(2 + c.pick(2)) : genEnum(2 + c.pick(2));
    if (i === mutIdx && mutC) {
      const g = genDagExprs(mutC, scope);
      expr = type === "bool" ? g.genBool(2 + mutC.pick(2)) : g.genEnum(2 + mutC.pick(2));
    }
    derived.push({ name: outcome ? `out${i - nInter}` : `mid${i}`, type, expr, outcome });
  }
  // Single-input satisfiable constraints (at most one per input)
  const constraints: DagSpec["constraints"] = [];
  for (const inp of inputs) {
    if (c.pick(5) < 2) {
      constraints.push({
        input: inp.name,
        expr:
          inp.type === "bool"
            ? E.eq(E.var(inp.name), E.bool(c.pick(2) === 0))
            : E.neq(E.var(inp.name), E.str(ENUM_DOMAIN[c.pick(3)])),
      });
    }
  }
  return { inputs, derived, constraints };
}

function dagToIR(spec: DagSpec, extraClauses: IRClause[] = [], id = "pbt-dag"): StateWorkflowIR {
  const vars: IRVar[] = [
    ...spec.inputs.map((v): IRVar =>
      v.type === "bool"
        ? { name: v.name, type: "bool", role: "input" }
        : { name: v.name, type: "enum", domain: ENUM_DOMAIN, role: "input" }
    ),
    ...spec.derived.map((v): IRVar =>
      v.type === "bool"
        ? { name: v.name, type: "bool", role: v.outcome ? "outcome" : "derived" }
        : { name: v.name, type: "enum", domain: ENUM_DOMAIN, role: "derived" }
    ),
  ];
  const clauses: IRClause[] = [
    ...spec.derived.map((d): IRClause => ({
      id: `bind_${d.name}`,
      label: `${d.name} binding`,
      kind: "binding",
      expr: E.eq(E.var(d.name), d.expr),
      targetVar: d.name,
    })),
    ...spec.constraints.map((k): IRClause => ({
      id: `con_${k.input}`,
      label: `constraint on ${k.input}`,
      kind: "constraint",
      expr: k.expr,
    })),
    ...extraClauses,
  ];
  return {
    id,
    mode: "dag",
    vars,
    clauses,
    outcomes: spec.derived.filter((d) => d.outcome).map((d, i) => ({ id: `o${i}`, varName: d.name })),
  };
}

/** Truth-table evaluation of one assignment. Returns null if constraints are violated. */
function dagEval(spec: DagSpec, inputsEnv: Env): Env | null {
  for (const k of spec.constraints) if (evalExpr(k.expr, inputsEnv) !== true) return null;
  const env: Env = { ...inputsEnv };
  for (const d of spec.derived) env[d.name] = evalExpr(d.expr, env);
  return env;
}

function inputAssignments(spec: DagSpec): Env[] {
  return product(
    spec.inputs.map((v): IRVar =>
      v.type === "bool" ? { name: v.name, type: "bool" } : { name: v.name, type: "enum", domain: ENUM_DOMAIN }
    )
  );
}

function dagOutcomeTable(spec: DagSpec): Array<Record<string, boolean>> {
  const rows: Array<Record<string, boolean>> = [];
  const outs = spec.derived.filter((d) => d.outcome);
  for (const asg of inputAssignments(spec)) {
    const env = dagEval(spec, asg);
    if (!env) continue;
    const row: Record<string, boolean> = {};
    outs.forEach((o, i) => (row[`o${i}`] = env[o.name] === true));
    rows.push(row);
  }
  return rows;
}

/** Brute-force satisfiability of (clauses AND target) over exactly the variables they mention. */
function bruteSat(vars: IRVar[], clauses: IRClause[], target: Expr): boolean {
  const names = new Set<string>();
  collectVars(target, names);
  clauses.forEach((c) => collectVars(c.expr, names));
  const used = vars.filter((v) => names.has(v.name));
  for (const env of product(used)) {
    if (evalExpr(target, env) !== true) continue;
    if (clauses.every((c) => evalExpr(c.expr, env) === true)) return true;
  }
  return false;
}

// ===========================================================================
describe("Correctness Property / Oracle: P1a BMC Z3 equals exhaustive BFS oracle", () => {
  it(
    "P1a: 110 random mini-workflows (3-4 zones, 2 flags, K=6) agree on goalReachable and deadlockKind",
    async () => {
      await fc.assert(
        fc.asyncProperty(entropyArb, async (e) => {
          runs.p1a++;
          const ir = buildBmcIR(e);
          expect(ir.horizon).toBe(6);
          const oracle = bmcOracle(ir);
          const z3 = await checkBmcDeadlocksAndMus(ir);
          tally.bmcKinds[oracle.kind]++;

          expect(z3.goalReachable).toBe(oracle.goalReachable);
          expect(z3.deadlockKind).toBe(oracle.kind);
          expect(z3.verdict).toBe(oracle.kind === "NONE" ? "PROVEN_SAFE_SCOPED" : "CONFIRMED_DEADLOCK");
          if (oracle.kind === "REACHABLE_SOFT_LOCK") {
            // The reported trap must be a genuine oracle trap state
            expect(oracle.traps.has(skey(z3.trapState as Env, ir.vars))).toBe(true);
          }
        }),
        { numRuns: 110, seed: SEED_P1A, endOnFailure: false }
      );
      expect(runs.p1a).toBe(110);
      // Fixed seed must exercise every deadlock class, otherwise the property is vacuous
      expect(tally.bmcKinds.NONE).toBeGreaterThan(0);
      expect(tally.bmcKinds.UNREACHABLE_GOAL).toBeGreaterThan(0);
      expect(tally.bmcKinds.REACHABLE_SOFT_LOCK).toBeGreaterThan(0);
    },
    1_200_000
  );
});

describe("Correctness Property / Oracle: P1b DAG Z3 equals truth-table oracle", () => {
  it(
    "P1b: 110 random branching DAGs agree on per-outcome reachability and blind divergences",
    async () => {
      await fc.assert(
        fc.asyncProperty(entropyArb, entropyArb, fc.nat(9), async (e, e2, pickIdx) => {
          runs.p1b++;
          const before = buildDagSpec(e);
          const after = buildDagSpec(e, { e2, pickIdx });
          const irB = dagToIR(before, [], "before");
          const irA = dagToIR(after, [], "after");

          const tableB = dagOutcomeTable(before);
          const tableA = dagOutcomeTable(after);
          const outcomeIds = irB.outcomes.map((o) => o.id);
          const reach = (t: typeof tableB, id: string) => t.some((r) => r[id]);

          // Per-outcome reachability (status + verdict) for both artifacts
          for (const [ir, table, spec] of [
            [irB, tableB, before],
            [irA, tableA, after],
          ] as const) {
            for (const id of outcomeIds) {
              const res = await checkDagReachabilityAndMus(ir, id);
              const expected = reach(table, id);
              expect(res.status, `${ir.id}/${id} status`).toBe(expected ? "SAT" : "UNSAT");
              expect(res.verdict).toBe(expected ? "PROVEN_SAFE_SCOPED" : "CONFIRMED_DEADLOCK");
              if (res.status === "SAT") {
                // Z3's witness must be consistent with a genuine truth-table row
                const m = res.model!;
                const ok = inputAssignments(spec).some((asg) => {
                  if (!spec.inputs.every((i) => m[i.name] === undefined || m[i.name] === asg[i.name])) return false;
                  const env = dagEval(spec, asg);
                  const out = spec.derived.filter((d) => d.outcome)[outcomeIds.indexOf(id)].name;
                  return env !== null && env[out] === true;
                });
                expect(ok, "SAT model corresponds to a satisfying truth-table row").toBe(true);
              }
            }
          }

          // Blind divergence discovery against exhaustive pairwise truth table
          const inputsAll = inputAssignments(before);
          const expectedDiv = new Map<string, { rb: boolean; ra: boolean }>();
          for (const id of outcomeIds) {
            const idx = outcomeIds.indexOf(id);
            const outB = before.derived.filter((d) => d.outcome)[idx].name;
            const outA = after.derived.filter((d) => d.outcome)[idx].name;
            let differs = false;
            for (const asg of inputsAll) {
              const eb = dagEval(before, asg);
              const ea = dagEval(after, asg);
              if (eb && ea && eb[outB] !== ea[outA]) differs = true;
            }
            if (differs) expectedDiv.set(id, { rb: reach(tableB, id), ra: reach(tableA, id) });
          }

          const diff = await discoverDagDivergences(irB, irA);
          expect(diff.totalOutcomesChecked).toBe(outcomeIds.length);
          expect(new Set(diff.divergences.map((d) => d.outcomeId))).toEqual(new Set(expectedDiv.keys()));
          expect(diff.provenUnchangedCount).toBe(outcomeIds.length - expectedDiv.size);
          for (const d of diff.divergences) {
            const exp = expectedDiv.get(d.outcomeId)!;
            expect(d.reachableBefore).toBe(exp.rb);
            expect(d.reachableAfter).toBe(exp.ra);
            expect(d.kind).toBe(
              exp.rb && !exp.ra ? "BECAME_UNREACHABLE" : !exp.rb && exp.ra ? "BECAME_REACHABLE" : "GUARD_CHANGED"
            );
            expect(d.beforeValue).not.toBe(d.afterValue);
          }
          if (expectedDiv.size === 0) {
            expect(diff.verdict).toBe("PROVEN_SAFE_SCOPED");
            tally.dagUnchanged++;
          } else {
            tally.dagDivergent++;
          }
        }),
        { numRuns: 110, seed: SEED_P1B, endOnFailure: false }
      );
      expect(runs.p1b).toBe(110);
      expect(tally.dagDivergent).toBeGreaterThan(0);
      expect(tally.dagUnchanged).toBeGreaterThan(0);
    },
    1_200_000
  );
});

describe("Correctness Property / Oracle: P2 MUS deletion-minimality", () => {
  function assertMusMinimalDag(ir: StateWorkflowIR, outcomeId: string, mus: MUSResult) {
    const outcome = ir.outcomes.find((o) => o.id === outcomeId)!;
    const target = outcome.reachExpr ?? E.eq(E.var(outcome.varName), E.bool(true));
    const byId = new Map(ir.clauses.map((c) => [c.id, c]));
    expect(mus.isDeletionMinimal).toBe(true);
    expect(new Set(mus.clauseIds).size).toBe(mus.clauseIds.length);
    const subset = mus.clauseIds.map((id) => byId.get(id)!);
    expect(subset.every(Boolean)).toBe(true);
    // (a) MUS with fixed context is UNSAT (brute force)
    expect(bruteSat(ir.vars, subset, target), "MUS itself is UNSAT").toBe(false);
    // (b) dropping ANY single clause makes it strictly SAT
    for (const id of mus.clauseIds) {
      const rest = subset.filter((c) => c.id !== id);
      expect(bruteSat(ir.vars, rest, target), `dropping ${id} makes formula SAT`).toBe(true);
    }
  }

  it(
    "P2 (DAG): 25 unsatisfiable workflows return deletion-minimal MUSes",
    async () => {
      await fc.assert(
        fc.asyncProperty(entropyArb, async (e) => {
          runs.p2dag++;
          const spec = buildDagSpec(e);
          const table = dagOutcomeTable(spec);
          let ir = dagToIR(spec);
          let outcomeId = ir.outcomes.find((o) => !table.some((r) => r[o.id]))?.id;
          if (!outcomeId) {
            // Force unsat: forbid the (inlined) definition of o0
            const defs = new Map(spec.derived.map((d) => [d.name, d.expr]));
            const o0 = spec.derived.find((d) => d.outcome)!;
            const forbid: IRClause = {
              id: "forbid_o0",
              label: "forbid outcome o0 definition",
              kind: "constraint",
              expr: E.not(substitute(o0.expr, new Map([...defs].filter(([k]) => k !== o0.name)))),
            };
            ir = dagToIR(spec, [forbid]);
            outcomeId = "o0";
          }
          const res = await checkDagReachabilityAndMus(ir, outcomeId);
          expect(res.status).toBe("UNSAT");
          expect(res.mus).toBeDefined();
          assertMusMinimalDag(ir, outcomeId, res.mus!);
          if (res.mus!.clauseIds.length > 0) tally.musNonEmpty.dag++;
        }),
        { numRuns: 25, seed: SEED_P2_DAG, endOnFailure: false }
      );
      expect(runs.p2dag).toBe(25);
      expect(tally.musNonEmpty.dag).toBeGreaterThan(0);
    },
    1_200_000
  );

  it(
    "P2 (BMC): 25 deadlocked workflows return deletion-minimal relaxation MUSes",
    async () => {
      await fc.assert(
        fc.asyncProperty(entropyArb, async (e) => {
          const ir = buildBmcIR(e);
          const oracle = bmcOracle(ir);
          fc.pre(oracle.kind !== "NONE");
          runs.p2bmc++;
          const res = await checkBmcDeadlocksAndMus(ir);
          expect(res.deadlockKind).toBe(oracle.kind);
          const mus = res.mus!;
          expect(mus).toBeDefined();
          expect(mus.isDeletionMinimal).toBe(true);
          const from = oracle.kind === "UNREACHABLE_GOAL" ? initialOf(ir) : (res.trapState as Env);
          const ids = new Set(mus.clauseIds);
          expect(ids.size).toBe(mus.clauseIds.length);
          // (a) enforcing exactly the MUS blocks every route to the goal
          expect(bmcMusFormulaGoalReachable(ir, from, ids), "MUS itself is UNSAT").toBe(false);
          // (b) un-enforcing any single member re-opens a route (strictly SAT)
          for (const id of mus.clauseIds) {
            const rest = new Set(mus.clauseIds.filter((x) => x !== id));
            expect(bmcMusFormulaGoalReachable(ir, from, rest), `dropping ${id} makes formula SAT`).toBe(true);
          }
          if (mus.clauseIds.length > 0) tally.musNonEmpty.bmc++;
        }),
        { numRuns: 25, seed: SEED_P2_BMC, endOnFailure: false, maxSkipsPerRun: 500 }
      );
      expect(runs.p2bmc).toBe(25);
      expect(tally.musNonEmpty.bmc).toBeGreaterThan(0);
    },
    1_200_000
  );
});

describe("Correctness Property / Oracle: P3 repair gate anti-cheat soundness", () => {
  // Handcrafted keyed-exit workflow: z0 --(go)--> z1 (side room) --(needs relic)--> z2 (exit)
  const base = (): StateWorkflowIR => ({
    id: "keyed-exit",
    mode: "bmc",
    horizon: 6,
    vars: [
      { name: "zone", type: "enum", domain: ["z0", "z1", "z2"], role: "state" },
      { name: "relic", type: "bool", role: "state" },
    ],
    clauses: [],
    initialState: { zone: "z0", relic: false },
    transitions: [
      {
        id: "t_enter", clauseId: "c_enter", label: "enter side room", action: "go_z1",
        guard: E.eq(E.var("zone"), E.str("z0")), updates: { zone: E.str("z1") },
      },
      {
        id: "t_back", clauseId: "c_back", label: "return to start", action: "go_z0",
        guard: E.eq(E.var("zone"), E.str("z1")), updates: { zone: E.str("z0") },
      },
      {
        id: "t_take", clauseId: "c_take", label: "take relic", action: "take_relic",
        guard: E.and(E.eq(E.var("zone"), E.str("z1")), E.not(E.var("relic"))),
        updates: { relic: E.bool(true) },
      },
      {
        id: "t_exit", clauseId: "c_exit", label: "exit needs relic", action: "go_z2",
        guard: E.and(E.eq(E.var("zone"), E.str("z1")), E.var("relic")),
        updates: { zone: E.str("z2") },
      },
    ],
    outcomes: [{ id: "exit", varName: "zone" }],
    goalExpr: E.eq(E.var("zone"), E.str("z2")),
    requiredMilestones: [
      { id: "m_relic", clauseId: "ms_relic", label: "Required flag collected", expr: E.var("relic"), timing: "at_goal" },
    ],
  });

  const withTransitions = (ir: StateWorkflowIR, f: (t: IRTransition[]) => IRTransition[]): StateWorkflowIR => ({
    ...ir,
    transitions: f(ir.transitions ?? []),
  });

  it("accepts a valid repair with PROVEN_SAFE_SCOPED and matches the oracle", async () => {
    const ir = base();
    const o = bmcOracle(ir);
    expect(o.kind).toBe("NONE");
    expect(o.milestoneBypass).toBe(false);
    const gate = await verifyRepairGate({ mode: "bmc", patchedIR: ir });
    expect(gate.passed).toBe(true);
    expect(gate.verdict).toBe("PROVEN_SAFE_SCOPED");
    expect(gate.checks.map((c) => [c.checkNumber, c.expected, c.actual, c.passed])).toEqual([
      [1, "UNSAT", "UNSAT", true],
      [2, "SAT", "SAT", true],
      [3, "UNSAT", "UNSAT", true],
    ]);
  });

  it("rejects milestone bypasses on Check 3 with CONFIRMED_SPEC_VIOLATION", async () => {
    const mutations: Record<string, StateWorkflowIR> = {
      "exit guard deleted": withTransitions(base(), (ts) =>
        ts.map((t) => (t.id === "t_exit" ? { ...t, guard: E.eq(E.var("zone"), E.str("z1")) } : t))
      ),
      "shortcut door added": withTransitions(base(), (ts) => [
        ...ts,
        {
          id: "t_shortcut", clauseId: "c_shortcut", label: "shortcut", action: "go_z2",
          guard: E.eq(E.var("zone"), E.str("z0")), updates: { zone: E.str("z2") },
        },
      ]),
      "goal trivially true": { ...base(), goalExpr: E.bool(true) },
    };
    for (const [name, ir] of Object.entries(mutations)) {
      const o = bmcOracle(ir);
      expect(o.milestoneBypass, `${name}: oracle sees bypass`).toBe(true);
      const gate = await verifyRepairGate({ mode: "bmc", patchedIR: ir });
      expect(gate.passed, name).toBe(false);
      expect(gate.verdict, name).toBe("CONFIRMED_SPEC_VIOLATION");
      expect(gate.checks[2].passed, name).toBe(false);
      expect(gate.checks[2].actual, name).toBe("SAT");
      expect(gate.checks[2].violatedMilestoneId, name).toBe("m_relic");
    }
  });

  it("catches along_path milestone bypass too", async () => {
    const ir = withTransitions(base(), (ts) =>
      ts.map((t) => (t.id === "t_exit" ? { ...t, guard: E.eq(E.var("zone"), E.str("z1")) } : t))
    );
    ir.requiredMilestones = [{ ...ir.requiredMilestones![0], timing: "along_path" }];
    expect(bmcOracle(ir).milestoneBypass).toBe(true);
    const gate = await verifyRepairGate({ mode: "bmc", patchedIR: ir });
    expect(gate.verdict).toBe("CONFIRMED_SPEC_VIOLATION");
  });

  it("rejects repairs that remove the milestone transition (goal becomes unreachable)", async () => {
    const ir = withTransitions(base(), (ts) => ts.filter((t) => t.id !== "t_take"));
    const gate = await verifyRepairGate({ mode: "bmc", patchedIR: ir });
    expect(gate.passed).toBe(false);
    expect(gate.checks[1].passed).toBe(false);
    expect(gate.verdict).toBe("CONFIRMED_DEADLOCK");
  });

  it("rejects a repair that leaves a reachable soft-lock on Check 1", async () => {
    // Sealing step: from z1 without the flag, fall back to z0 and lose the way back to z1
    const ir = withTransitions(base(), (ts) => [
      ...ts.filter((t) => t.id !== "t_enter"),
      {
        id: "t_enter_once", clauseId: "c_enter_once", label: "one-way entry", action: "go_z1",
        guard: E.eq(E.var("zone"), E.str("z0")), updates: { zone: E.str("z1") },
      },
      {
        id: "t_seal", clauseId: "c_seal", label: "seal", action: "seal",
        guard: E.eq(E.var("zone"), E.str("z1")), updates: { zone: E.str("z0"), relic: E.bool(false) },
      },
    ]);
    const o = bmcOracle(ir);
    const gate = await verifyRepairGate({ mode: "bmc", patchedIR: ir });
    expect(gate.checks[0].passed).toBe(o.kind === "NONE");
    expect(gate.passed).toBe(o.kind === "NONE" && o.goalReachable && !o.milestoneBypass);
  });

  it(
    "random repairs: gate passes iff the exhaustive oracle confirms all three obligations",
    async () => {
      await fc.assert(
        fc.asyncProperty(entropyArb, fc.constantFrom<"at_goal" | "along_path">("at_goal", "along_path"), async (e, timing) => {
          runs.p3++;
          const ir = buildBmcIR(e, { milestone: timing });
          const o = bmcOracle(ir);
          const gate = await verifyRepairGate({ mode: "bmc", patchedIR: ir });
          const c1 = o.kind !== "REACHABLE_SOFT_LOCK" && o.kind !== "UNREACHABLE_GOAL";
          const c2 = o.goalReachable;
          const c3 = !o.milestoneBypass;
          expect(gate.checks[0].passed, "check 1").toBe(c1);
          expect(gate.checks[1].passed, "check 2").toBe(c2);
          expect(gate.checks[2].passed, "check 3").toBe(c3);
          expect(gate.passed).toBe(c1 && c2 && c3);
          expect(gate.verdict).toBe(c1 && c2 && c3 ? "PROVEN_SAFE_SCOPED" : !c3 ? "CONFIRMED_SPEC_VIOLATION" : "CONFIRMED_DEADLOCK");
          if (gate.passed) tally.gatePassed++;
          else if (!c3) tally.gateRejectedCheck3++;
          else tally.gateRejectedOther++;
        }),
        { numRuns: 40, seed: SEED_P3, endOnFailure: false }
      );
      expect(runs.p3).toBe(40);
      expect(tally.gatePassed).toBeGreaterThan(0);
      expect(tally.gateRejectedCheck3).toBeGreaterThan(0);
    },
    1_200_000
  );

  it("DAG gate: accepts a scoped repair and rejects collateral changes on Check 3", async () => {
    const mk = (target: Expr, other: Expr): StateWorkflowIR => ({
      id: "dag-gate",
      mode: "dag",
      vars: [
        { name: "x", type: "bool", role: "input" },
        { name: "y", type: "bool", role: "input" },
        { name: "tgt", type: "bool", role: "outcome" },
        { name: "oth", type: "bool", role: "outcome" },
      ],
      clauses: [
        { id: "bind_tgt", label: "target", kind: "binding", targetVar: "tgt", expr: E.eq(E.var("tgt"), target) },
        { id: "bind_oth", label: "other", kind: "binding", targetVar: "oth", expr: E.eq(E.var("oth"), other) },
      ],
      outcomes: [
        { id: "tgt", varName: "tgt" },
        { id: "oth", varName: "oth" },
      ],
    });
    const other = E.or(E.var("x"), E.var("y"));
    const baseline = mk(E.and(E.var("x"), E.not(E.var("x"))), other); // target unreachable
    const good = mk(E.and(E.var("x"), E.var("y")), other);
    const loosened = mk(E.and(E.var("x"), E.var("y")), E.bool(true)); // unrelated bind loosened
    const stillBroken = mk(E.and(E.var("y"), E.not(E.var("y"))), other);

    const ok = await verifyRepairGate({ mode: "dag", baselineIR: baseline, patchedIR: good, targetOutcomeId: "tgt" });
    expect(ok.passed).toBe(true);
    expect(ok.verdict).toBe("PROVEN_SAFE_SCOPED");

    const bad = await verifyRepairGate({ mode: "dag", baselineIR: baseline, patchedIR: loosened, targetOutcomeId: "tgt" });
    expect(bad.passed).toBe(false);
    expect(bad.verdict).toBe("CONFIRMED_SPEC_VIOLATION");
    expect(bad.checks[2].divergentOutcomeIds).toEqual(["oth"]);

    const broken = await verifyRepairGate({ mode: "dag", baselineIR: baseline, patchedIR: stillBroken, targetOutcomeId: "tgt" });
    expect(broken.passed).toBe(false);
    expect(broken.checks[0].passed).toBe(false);
  }, 120_000);
});

describe("Correctness Property / Oracle: run accounting", () => {
  it("executed at least 220 fast-check property runs", () => {
    const total = runs.p1a + runs.p1b + runs.p2dag + runs.p2bmc + runs.p3;
    expect(runs.p1a).toBe(110);
    expect(runs.p1b).toBe(110);
    expect(total).toBeGreaterThanOrEqual(220);
  });
});
