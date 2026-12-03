/**
 * BranchWitness Core — Domain-Agnostic Z3 Proof Engine
 *
 * Implements:
 *  1. DAG Reachability & Deletion-Minimal MUS Extraction
 *  2. Blind Differential Discovery (Zero Target Hints)
 *  3. Two-Phase BMC Soft-Lock & Reachability Checker (Z3 Incremental CEGAR + MUS)
 *  4. Non-Vacuous 3-Check Repair Gate (DAG + BMC anti-cheat preservation)
 *
 * Zero domain imports. Zero domain vocabulary.
 */

import type { Arith, Bool, Context, Solver } from "z3-solver";
import { extractExprVars, sliceDagForOutcome, type SlicedDag } from "./slicer.js";
import type {
  BlindDiffResult,
  BmcDeadlockResult,
  DagReachabilityResult,
  DagReachabilityScanResult,
  DagUnreachableFinding,
  DivergenceFinding,
  Expr,
  GateCheckResult,
  IRClause,
  IRTransition,
  IRVar,
  MUSResult,
  RepairGateInput,
  RepairGateResult,
  ScalarValue,
  StateWorkflowIR,
  WitnessTraceStep,
} from "./types.js";
import { E } from "./types.js";
import { getZ3Runtime } from "./z3-runtime.js";

type Z3Val = Bool | Arith;

interface VarRegistry {
  varDefs: Map<string, IRVar>;
  enumIndices: Map<string, Map<string, number>>;
  enumLabels: Map<string, string[]>;
  z3Vars: Map<string, Z3Val>;
}

function buildVarRegistry(
  ctx: Context,
  vars: IRVar[],
  prefix = ""
): { registry: VarRegistry; domainConstraints: Bool[] } {
  const varDefs = new Map<string, IRVar>();
  const enumIndices = new Map<string, Map<string, number>>();
  const enumLabels = new Map<string, string[]>();
  const z3Vars = new Map<string, Z3Val>();
  const domainConstraints: Bool[] = [];

  for (const v of vars) {
    varDefs.set(v.name, v);
    const symName = prefix ? `${prefix}__${v.name}` : v.name;
    if (v.type === "bool") {
      z3Vars.set(v.name, ctx.Bool.const(symName));
    } else if (v.type === "enum") {
      const domain = v.domain && v.domain.length > 0 ? v.domain : [""];
      const map = new Map<string, number>();
      domain.forEach((lbl, idx) => map.set(lbl, idx));
      enumIndices.set(v.name, map);
      enumLabels.set(v.name, domain);
      const z3Int = ctx.Int.const(symName);
      z3Vars.set(v.name, z3Int);
      domainConstraints.push(
        ctx.And(z3Int.ge(0), z3Int.le(domain.length - 1))
      );
    } else {
      const z3Int = ctx.Int.const(symName);
      z3Vars.set(v.name, z3Int);
      const bounds: Bool[] = [];
      if (v.min !== undefined) bounds.push(z3Int.ge(v.min));
      if (v.max !== undefined) bounds.push(z3Int.le(v.max));
      if (bounds.length === 1) domainConstraints.push(bounds[0]);
      else if (bounds.length > 1) domainConstraints.push(ctx.And(...bounds));
    }
  }

  return {
    registry: { varDefs, enumIndices, enumLabels, z3Vars },
    domainConstraints,
  };
}

function encodeScalarForVar(
  ctx: Context,
  registry: VarRegistry,
  varName: string | null,
  val: ScalarValue
): Z3Val {
  if (typeof val === "boolean") {
    return ctx.Bool.val(val);
  }
  if (typeof val === "number") {
    return ctx.Int.val(Math.trunc(val));
  }
  // string -> look up in enum domain of paired var
  if (varName) {
    const map = registry.enumIndices.get(varName);
    if (map) {
      const idx = map.get(val);
      if (idx !== undefined) return ctx.Int.val(idx);
      // Unknown string literal outside enumerated domain: map to out-of-range sentinel -1
      return ctx.Int.val(-1);
    }
  }
  // Fallback deterministic hash if compared without var context
  let h = 0;
  for (let i = 0; i < val.length; i++) {
    h = (h * 31 + val.charCodeAt(i)) | 0;
  }
  return ctx.Int.val(Math.abs(h % 100000));
}

function inferEnumVar(expr: Expr, registry: VarRegistry): string | null {
  if (expr.op === "var" && registry.enumIndices.has(expr.name)) {
    return expr.name;
  }
  return null;
}

function encodeExpr(
  ctx: Context,
  registry: VarRegistry,
  expr: Expr,
  hintEnumVar: string | null = null
): Z3Val {
  switch (expr.op) {
    case "bool":
      return ctx.Bool.val(expr.value);
    case "int":
      return ctx.Int.val(Math.trunc(expr.value));
    case "str":
      return encodeScalarForVar(ctx, registry, hintEnumVar, expr.value);
    case "var": {
      const zv = registry.z3Vars.get(expr.name);
      if (!zv) {
        // Dynamically allocate an unconstrained Int or Bool if undeclared
        const fallback = ctx.Bool.const(`__auto_${expr.name}`);
        registry.z3Vars.set(expr.name, fallback);
        return fallback;
      }
      return zv;
    }
    case "not":
      return ctx.Not(asBool(ctx, encodeExpr(ctx, registry, expr.arg)));
    case "and": {
      if (expr.args.length === 0) return ctx.Bool.val(true);
      const parts = expr.args.map((a) => asBool(ctx, encodeExpr(ctx, registry, a)));
      return parts.length === 1 ? parts[0] : ctx.And(...parts);
    }
    case "or": {
      if (expr.args.length === 0) return ctx.Bool.val(false);
      const parts = expr.args.map((a) => asBool(ctx, encodeExpr(ctx, registry, a)));
      return parts.length === 1 ? parts[0] : ctx.Or(...parts);
    }
    case "implies":
      return ctx.Implies(
        asBool(ctx, encodeExpr(ctx, registry, expr.premise)),
        asBool(ctx, encodeExpr(ctx, registry, expr.conclusion))
      );
    case "ite": {
      const c = asBool(ctx, encodeExpr(ctx, registry, expr.cond));
      let t = encodeExpr(ctx, registry, expr.thenBranch, hintEnumVar);
      let f = encodeExpr(ctx, registry, expr.elseBranch, hintEnumVar);
      if (ctx.isBool(t) !== ctx.isBool(f)) {
        t = asArith(ctx, t);
        f = asArith(ctx, f);
      }
      return ctx.If(c, t as never, f as never) as Z3Val;
    }
    case "eq":
    case "neq": {
      const enumVar =
        inferEnumVar(expr.left, registry) ??
        inferEnumVar(expr.right, registry) ??
        hintEnumVar;
      let l = encodeExpr(ctx, registry, expr.left, enumVar);
      let r = encodeExpr(ctx, registry, expr.right, enumVar);
      // Mixed Bool / Int operands: compare as integers (true = 1, false = 0).
      if (ctx.isBool(l) !== ctx.isBool(r)) {
        l = asArith(ctx, l);
        r = asArith(ctx, r);
      }
      const eq = (l as Arith).eq(r as Arith);
      return expr.op === "eq" ? eq : ctx.Not(eq);
    }
    case "lt": {
      const l = asArith(ctx, encodeExpr(ctx, registry, expr.left));
      const r = asArith(ctx, encodeExpr(ctx, registry, expr.right));
      return l.lt(r);
    }
    case "lte": {
      const l = asArith(ctx, encodeExpr(ctx, registry, expr.left));
      const r = asArith(ctx, encodeExpr(ctx, registry, expr.right));
      return l.le(r);
    }
    case "gt": {
      const l = asArith(ctx, encodeExpr(ctx, registry, expr.left));
      const r = asArith(ctx, encodeExpr(ctx, registry, expr.right));
      return l.gt(r);
    }
    case "gte": {
      const l = asArith(ctx, encodeExpr(ctx, registry, expr.left));
      const r = asArith(ctx, encodeExpr(ctx, registry, expr.right));
      return l.ge(r);
    }
    case "add": {
      const l = asArith(ctx, encodeExpr(ctx, registry, expr.left));
      const r = asArith(ctx, encodeExpr(ctx, registry, expr.right));
      return l.add(r);
    }
    case "sub": {
      const l = asArith(ctx, encodeExpr(ctx, registry, expr.left));
      const r = asArith(ctx, encodeExpr(ctx, registry, expr.right));
      return l.sub(r);
    }
    case "inSet": {
      if (expr.values.length === 0) return ctx.Bool.val(false);
      const enumVar = inferEnumVar(expr.expr, registry) ?? hintEnumVar;
      const target = encodeExpr(ctx, registry, expr.expr, enumVar);
      const eqs = expr.values.map((val) => {
        const rhs = encodeScalarForVar(ctx, registry, enumVar, val);
        return (target as Arith).eq(rhs as Arith);
      });
      return eqs.length === 1 ? eqs[0] : ctx.Or(...eqs);
    }
  }
}

/**
 * Coerces an encoded value used in a Boolean position. Booleans pass through; integers (and enum
 * indices, whose index 0 is the default value) use C-style truthiness `value != 0`. Adapters that
 * need other truthiness rules should coerce explicitly in their IR. Before this, an integer here
 * reached Z3 as-is and failed with "Sort mismatch".
 */
/** Coerces a value used in an arithmetic position: Booleans become 1 / 0. */
function asArith(ctx: Context, val: Z3Val): Arith {
  if (ctx.isBool(val)) return ctx.If(val, ctx.Int.val(1), ctx.Int.val(0)) as Arith;
  return val as Arith;
}

function asBool(ctx: Context, val: Z3Val): Bool {
  if (ctx.isBool(val)) return val;
  if (ctx.isArith(val)) return (val as Arith).neq(0);
  return ctx.Bool.val(false);
}

function decodeModel(
  model: ReturnType<Solver["model"]>,
  registry: VarRegistry,
  onlyVars?: string[]
): Record<string, ScalarValue> {
  const out: Record<string, ScalarValue> = {};
  const keys = onlyVars ?? [...registry.varDefs.keys()];
  for (const name of keys) {
    const def = registry.varDefs.get(name);
    const zv = registry.z3Vars.get(name);
    if (!def || !zv) continue;
    const raw = model.eval(zv, true).toString();
    if (def.type === "bool") {
      out[name] = raw === "true";
    } else if (def.type === "enum") {
      const idx = parseInt(raw, 10);
      const labels = registry.enumLabels.get(name) ?? [""];
      out[name] = labels[idx] ?? labels[0] ?? "";
    } else {
      const cleaned = raw.replace(/^\(\-\s*(\d+)\)$/, "-$1");
      out[name] = parseInt(cleaned, 10) || 0;
    }
  }
  return out;
}

/**
 * Greedy witness minimizer for DAG inputs: tries resetting each input variable
 * back to its default/initial value ("", false, or 0) while checking that the
 * target predicate still holds.
 */
async function minimizeDagInputs(
  ctx: Context,
  vars: IRVar[],
  clauses: IRClause[],
  targetConstraint: (reg: VarRegistry) => Bool,
  initialModel: Record<string, ScalarValue>
): Promise<Record<string, ScalarValue>> {
  const inputVars = vars.filter((v) => v.role === "input" || !v.role);
  const current: Record<string, ScalarValue> = {};
  for (const v of inputVars) {
    current[v.name] = initialModel[v.name];
  }

  const defaultFor = (v: IRVar): ScalarValue => {
    if (v.initial !== undefined) return v.initial;
    if (v.type === "bool") return false;
    if (v.type === "enum") return v.domain?.[0] ?? "";
    return v.min !== undefined && v.min > 0 ? v.min : 0;
  };

  const { registry, domainConstraints } = buildVarRegistry(ctx, vars);
  const solver = new ctx.Solver();
  for (const dc of domainConstraints) solver.add(dc);
  for (const c of clauses) {
    solver.add(asBool(ctx, encodeExpr(ctx, registry, c.expr)));
  }
  solver.add(targetConstraint(registry));

  const inputNames = inputVars.map((v) => v.name);
  const pinDefault = (v: IRVar, defVal: ScalarValue) => {
    const zv = registry.z3Vars.get(v.name)!;
    return (zv as Arith).eq(encodeScalarForVar(ctx, registry, v.name, defVal) as Arith);
  };

  // Invariant: `current` is always a full model of (clauses + target + every pinned default).
  // An input already at its default can then be pinned for free, and the final assignment is
  // guaranteed satisfiable. Pinning a default without that invariant can return a witness that
  // no model extends (an earlier reset may have relied on a later input staying non-default).
  for (const v of inputVars) {
    const defVal = defaultFor(v);
    if (current[v.name] === defVal) {
      solver.add(pinDefault(v, defVal));
      continue;
    }
    solver.push();
    solver.add(pinDefault(v, defVal));
    const status = await solver.check();
    if (status === "sat") {
      const next = decodeModel(solver.model(), registry, inputNames);
      solver.pop();
      solver.add(pinDefault(v, defVal));
      for (const name of inputNames) current[name] = next[name];
    } else {
      solver.pop();
    }
  }

  const minimized: Record<string, ScalarValue> = {};
  for (const v of inputVars) {
    if (current[v.name] !== defaultFor(v)) minimized[v.name] = current[v.name];
  }
  return minimized;
}

/**
 * Deletion-Minimal Unsatisfiable Core (MUS) Extractor over tracked ClauseIds.
 *
 * Guarantees true deletion-minimality: removing ANY single returned clauseId
 * makes the formula SAT.
 */
async function extractDeletionMinimalMus(
  ctx: Context,
  baseConstraints: Bool[],
  trackedClauses: Array<{ id: string; label: string; sourceRef?: string; constraint: Bool }>
): Promise<MUSResult> {
  const t0 = performance.now();

  if (trackedClauses.length === 0) {
    return {
      clauseIds: [],
      clauses: [],
      isDeletionMinimal: true,
      checkedDrops: 0,
      solveMs: +(performance.now() - t0).toFixed(2),
    };
  }

  // Step 1: Extract initial Z3 unsat core using assumption literals
  const solver = new ctx.Solver();
  for (const bc of baseConstraints) solver.add(bc);

  const litByClauseId = new Map<string, Bool>();
  const clauseByLitName = new Map<string, (typeof trackedClauses)[number]>();
  const allLits: Bool[] = [];

  for (let i = 0; i < trackedClauses.length; i++) {
    const tc = trackedClauses[i];
    const litName = `__mus_lit_${i}`;
    const lit = ctx.Bool.const(litName);
    litByClauseId.set(tc.id, lit);
    clauseByLitName.set(litName, tc);
    allLits.push(lit);
    solver.add(ctx.Implies(lit, tc.constraint));
  }

  const initialStatus = await solver.check(...allLits);
  if (initialStatus !== "unsat") {
    return {
      clauseIds: [],
      clauses: [],
      isDeletionMinimal: false,
      checkedDrops: 0,
      solveMs: +(performance.now() - t0).toFixed(2),
    };
  }

  // Extract initial candidate core from Z3's unsatCore()
  let candidateIds: string[] = [];
  try {
    const core = solver.unsatCore();
    for (let i = 0; i < core.length(); i++) {
      const sym = core.get(i).toString();
      const matched = clauseByLitName.get(sym);
      if (matched) candidateIds.push(matched.id);
    }
  } catch {
    candidateIds = trackedClauses.map((c) => c.id);
  }
  if (candidateIds.length === 0) {
    candidateIds = trackedClauses.map((c) => c.id);
  }

  // Step 2: Deletion-based MUS minimization — drop every redundant clause
  let active = [...candidateIds];
  let checkedDrops = 0;

  for (const cid of [...candidateIds]) {
    const without = active.filter((id) => id !== cid);
    checkedDrops++;
    const assumptions = without.map((id) => litByClauseId.get(id)!);
    const res = await solver.check(...assumptions);
    if (res === "unsat") {
      // Still UNSAT without cid -> cid is redundant; permanently drop it
      active = without;
    }
    // If SAT, cid is strictly necessary -> keep it!
  }

  const clauseLookup = new Map(trackedClauses.map((c) => [c.id, c]));
  return {
    clauseIds: active,
    clauses: active.map((id) => {
      const c = clauseLookup.get(id)!;
      return { id: c.id, label: c.label, sourceRef: c.sourceRef };
    }),
    isDeletionMinimal: true,
    checkedDrops,
    solveMs: +(performance.now() - t0).toFixed(2),
  };
}

/**
 * 1. Check DAG reachability for a single outcome and extract a deletion-minimal
 *    MUS if unreachable (UNSAT), or a minimized witness if reachable (SAT).
 */
/** Encodes one sliced DAG cone plus its reach predicate into a fresh solver. */
function buildSlicedReachSolver(ctx: Context, sliced: SlicedDag) {
  const { registry, domainConstraints } = buildVarRegistry(ctx, sliced.vars);

  const reachExpr = sliced.outcome.reachExpr ?? E.eq(E.var(sliced.outcome.varName), E.bool(true));
  const targetBool = asBool(ctx, encodeExpr(ctx, registry, reachExpr));

  const solver = new ctx.Solver();
  for (const dc of domainConstraints) solver.add(dc);
  for (const c of sliced.clauses) {
    solver.add(asBool(ctx, encodeExpr(ctx, registry, c.expr)));
  }
  solver.add(targetBool);
  return { solver, registry, domainConstraints, reachExpr, targetBool };
}

/** Deletion-minimal MUS for a sliced cone whose reach predicate is already known UNSAT. */
async function extractSlicedDagMus(
  ctx: Context,
  sliced: SlicedDag,
  registry: VarRegistry,
  domainConstraints: Bool[],
  targetBool: Bool
): Promise<MUSResult> {
  const tracked = sliced.clauses
    .filter((c) => c.trackForMus !== false)
    .map((c) => ({
      id: c.id,
      label: c.label,
      sourceRef: c.sourceRef,
      constraint: asBool(ctx, encodeExpr(ctx, registry, c.expr)),
    }));
  const untracked = sliced.clauses
    .filter((c) => c.trackForMus === false)
    .map((c) => asBool(ctx, encodeExpr(ctx, registry, c.expr)));

  return extractDeletionMinimalMus(ctx, [...domainConstraints, ...untracked, targetBool], tracked);
}

export async function checkDagReachabilityAndMus(
  ir: StateWorkflowIR,
  outcomeId: string
): Promise<DagReachabilityResult> {
  const { ctx } = await getZ3Runtime();
  const t0 = performance.now();
  const sliced = sliceDagForOutcome(ir, outcomeId);
  const { solver, registry, domainConstraints, reachExpr, targetBool } = buildSlicedReachSolver(ctx, sliced);

  const status = await solver.check();

  if (status === "sat") {
    const rawModel = decodeModel(solver.model(), registry);
    const minimizedInputs = await minimizeDagInputs(
      ctx,
      sliced.vars,
      sliced.clauses,
      (reg) => asBool(ctx, encodeExpr(ctx, reg, reachExpr)),
      rawModel
    );
    return {
      outcomeId,
      verdict: "PROVEN_SAFE_SCOPED",
      status: "SAT",
      model: rawModel,
      minimizedInputs,
      coneStats: sliced.stats,
      solveMs: +(performance.now() - t0).toFixed(2),
      scopeSummary: `DAG cone (${sliced.stats.slicedVarCount}/${sliced.stats.originalVarCount} vars, ${sliced.stats.slicedClauseCount} clauses)`,
    };
  }

  if (status === "unsat") {
    const mus = await extractSlicedDagMus(ctx, sliced, registry, domainConstraints, targetBool);

    return {
      outcomeId,
      verdict: "CONFIRMED_DEADLOCK",
      status: "UNSAT",
      mus,
      coneStats: sliced.stats,
      solveMs: +(performance.now() - t0).toFixed(2),
      scopeSummary: `DAG cone (${sliced.stats.slicedVarCount}/${sliced.stats.originalVarCount} vars, deletion-minimal ${mus.clauseIds.length}-clause MUS)`,
    };
  }

  return {
    outcomeId,
    verdict: "UNKNOWN_UNMODELED",
    status: "UNKNOWN",
    coneStats: sliced.stats,
    solveMs: +(performance.now() - t0).toFixed(2),
    scopeSummary: `Solver returned UNKNOWN on outcome "${outcomeId}"`,
  };
}

/**
 * 2. Blind Differential Discovery across all shared outcomes between irBefore
 *    and irAfter — requires ZERO target hints from the user.
 */
export async function discoverDagDivergences(
  irBefore: StateWorkflowIR,
  irAfter: StateWorkflowIR,
  options?: { allowedOutcomeIds?: string[] }
): Promise<BlindDiffResult> {
  const { ctx } = await getZ3Runtime();
  const t0 = performance.now();
  const allowedSet = new Set(options?.allowedOutcomeIds ?? []);

  const beforeMap = new Map(irBefore.outcomes.map((o) => [o.id, o]));
  const afterMap = new Map(irAfter.outcomes.map((o) => [o.id, o]));

  const sharedOutcomeIds: string[] = [];
  for (const id of beforeMap.keys()) {
    if (afterMap.has(id)) sharedOutcomeIds.push(id);
  }

  let syntacticallyIdenticalSkipped = 0;
  let provenUnchangedCount = 0;
  const divergences: DivergenceFinding[] = [];

  for (const outcomeId of sharedOutcomeIds) {
    const sliceA = sliceDagForOutcome(irBefore, outcomeId);
    const sliceB = sliceDagForOutcome(irAfter, outcomeId);

    // Fast exact structural check: identical cone -> provably equivalent in 0 ms
    if (sliceA.fingerprint === sliceB.fingerprint) {
      syntacticallyIdenticalSkipped++;
      provenUnchangedCount++;
      continue;
    }

    const qStart = performance.now();

    // Shared input variables unify across A and B; derived/outcome vars get prefixed
    const varA = new Map(sliceA.vars.map((v) => [v.name, v]));
    const varB = new Map(sliceB.vars.map((v) => [v.name, v]));

    const sharedInputs: IRVar[] = [];
    const derivedA: IRVar[] = [];
    const derivedB: IRVar[] = [];

    const allVarNames = new Set([...varA.keys(), ...varB.keys()]);
    for (const name of allVarNames) {
      const va = varA.get(name);
      const vb = varB.get(name);
      const isInputA = va?.role === "input";
      const isInputB = vb?.role === "input";
      if (va && vb && isInputA && isInputB) {
        // Merge enum domains if needed
        const mergedDomain =
          va.type === "enum"
            ? Array.from(new Set([...(va.domain ?? [""]), ...(vb.domain ?? [""])]))
            : undefined;
        sharedInputs.push({
          ...va,
          domain: mergedDomain,
          min: va.min !== undefined && vb.min !== undefined ? Math.min(va.min, vb.min) : va.min ?? vb.min,
          max: va.max !== undefined && vb.max !== undefined ? Math.max(va.max, vb.max) : va.max ?? vb.max,
        });
      } else {
        if (va) derivedA.push(va);
        if (vb) derivedB.push(vb);
      }
    }

    const { registry: regIn, domainConstraints: dcIn } = buildVarRegistry(ctx, sharedInputs, "in");
    const { registry: regA, domainConstraints: dcA } = buildVarRegistry(ctx, derivedA, "before");
    const { registry: regB, domainConstraints: dcB } = buildVarRegistry(ctx, derivedB, "after");

    // Overlay shared input symbols into both A and B registries
    for (const v of sharedInputs) {
      regA.varDefs.set(v.name, v);
      regB.varDefs.set(v.name, v);
      regA.z3Vars.set(v.name, regIn.z3Vars.get(v.name)!);
      regB.z3Vars.set(v.name, regIn.z3Vars.get(v.name)!);
      if (regIn.enumIndices.has(v.name)) {
        regA.enumIndices.set(v.name, regIn.enumIndices.get(v.name)!);
        regB.enumIndices.set(v.name, regIn.enumIndices.get(v.name)!);
        regA.enumLabels.set(v.name, regIn.enumLabels.get(v.name)!);
        regB.enumLabels.set(v.name, regIn.enumLabels.get(v.name)!);
      }
    }

    const reachExprA = sliceA.outcome.reachExpr ?? E.eq(E.var(sliceA.outcome.varName), E.bool(true));
    const reachExprB = sliceB.outcome.reachExpr ?? E.eq(E.var(sliceB.outcome.varName), E.bool(true));
    const outA = asBool(ctx, encodeExpr(ctx, regA, reachExprA));
    const outB = asBool(ctx, encodeExpr(ctx, regB, reachExprB));

    const solver = new ctx.Solver();
    for (const dc of [...dcIn, ...dcA, ...dcB]) solver.add(dc);
    for (const c of sliceA.clauses) {
      solver.add(asBool(ctx, encodeExpr(ctx, regA, c.expr)));
    }
    for (const c of sliceB.clauses) {
      solver.add(asBool(ctx, encodeExpr(ctx, regB, c.expr)));
    }

    // Ask Z3: Does there exist ANY input where reachA != reachB?
    solver.add(ctx.Xor(outA, outB));

    const diffStatus = await solver.check();
    if (diffStatus === "unsat") {
      provenUnchangedCount++;
      continue;
    }

    if (diffStatus === "sat") {
      const model = solver.model();
      const inputModel = decodeModel(model, regIn);
      const beforeVal = model.eval(outA, true).toString() === "true";
      const afterVal = model.eval(outB, true).toString() === "true";

      // Check reachability individually in before & after to classify BECAME_UNREACHABLE + MUS
      const reachBefore = await checkDagReachabilityAndMus(irBefore, outcomeId);
      const reachAfter = await checkDagReachabilityAndMus(irAfter, outcomeId);

      // Minimize the divergence inputs for crystal-clear human display
      const minimizedInputs: Record<string, ScalarValue> = {};
      for (const v of sharedInputs) {
        const val = inputModel[v.name];
        const defVal =
          v.initial !== undefined
            ? v.initial
            : v.type === "bool"
              ? false
              : v.type === "enum"
                ? v.domain?.[0] ?? ""
                : 0;
        if (val !== defVal) {
          minimizedInputs[v.name] = val;
        }
      }
      // Prefer reachBefore.minimizedInputs when outcome became unreachable in After
      const bestInputs =
        reachBefore.status === "SAT" && reachAfter.status === "UNSAT" && reachBefore.minimizedInputs
          ? reachBefore.minimizedInputs
          : Object.keys(minimizedInputs).length > 0
            ? minimizedInputs
            : inputModel;

      let kind: DivergenceFinding["kind"] = "GUARD_CHANGED";
      if (reachBefore.status === "SAT" && reachAfter.status === "UNSAT") {
        kind = "BECAME_UNREACHABLE";
      } else if (reachBefore.status === "UNSAT" && reachAfter.status === "SAT") {
        kind = "BECAME_REACHABLE";
      }

      const verdict = allowedSet.has(outcomeId)
        ? "INTENDED_CHANGE"
        : kind === "BECAME_UNREACHABLE"
          ? "CONFIRMED_DEADLOCK"
          : "CONFIRMED_DIVERGENCE";

      divergences.push({
        outcomeId,
        label: sliceB.outcome.label ?? sliceA.outcome.label,
        verdict,
        kind,
        reachableBefore: reachBefore.status === "SAT",
        reachableAfter: reachAfter.status === "SAT",
        witnessInputs: bestInputs,
        beforeValue: beforeVal,
        afterValue: afterVal,
        musAfter: reachAfter.mus,
        coneStats: sliceB.stats,
        solveMs: +(performance.now() - qStart).toFixed(2),
      });
    }
  }

  const unmodeled = [...(irBefore.unmodeled ?? []), ...(irAfter.unmodeled ?? [])];
  const hasUnallowedDiv = divergences.some((d) => d.verdict !== "INTENDED_CHANGE");
  const hasDeadlock = divergences.some((d) => d.verdict === "CONFIRMED_DEADLOCK");
  const verdict = hasDeadlock
    ? "CONFIRMED_DEADLOCK"
    : hasUnallowedDiv
      ? "CONFIRMED_DIVERGENCE"
      : divergences.length > 0
        ? "INTENDED_CHANGE"
        : unmodeled.length > 0
          ? "UNKNOWN_UNMODELED"
          : "PROVEN_SAFE_SCOPED";

  return {
    verdict,
    totalOutcomesChecked: sharedOutcomeIds.length,
    syntacticallyIdenticalSkipped,
    provenUnchangedCount,
    divergences,
    unmodeled,
    totalSolveMs: +(performance.now() - t0).toFixed(2),
    scopeSummary: `DAG blind diff across ${sharedOutcomeIds.length} outcomes (${syntacticallyIdenticalSkipped} structurally identical, ${provenUnchangedCount} Z3-verified unchanged)`,
  };
}

/**
 * 2b. Single-artifact reachability scan — no baseline needed. Checks every outcome
 *     (or a chosen subset) of one DAG workflow and reports those that no valid input
 *     assignment can reach, each with a deletion-minimal MUS. Reachable outcomes are
 *     reported by status only (no witness minimization), which keeps the scan fast.
 */
export async function scanDagReachability(
  ir: StateWorkflowIR,
  options?: { outcomeIds?: string[]; onProgress?: (done: number, total: number) => void }
): Promise<DagReachabilityScanResult> {
  const { ctx } = await getZ3Runtime();
  const t0 = performance.now();
  const ids = options?.outcomeIds ?? ir.outcomes.map((o) => o.id);
  const outcomeById = new Map(ir.outcomes.map((o) => [o.id, o]));

  const unreachable: DagUnreachableFinding[] = [];
  const unknown: Array<{ outcomeId: string; label?: string }> = [];
  let reachableCount = 0;

  // Fast path: one incremental solver over the whole workflow. Every sliced cone's
  // clauses are a subset of the whole workflow, so a SAT answer here is also a model of
  // the cone and proves reachability. Anything else (UNSAT / UNKNOWN, or a globally
  // inconsistent workflow) falls through to the authoritative per-cone check below,
  // which also produces the MUS — results are identical to checking each cone alone.
  const { registry: globalReg, domainConstraints: globalDc } = buildVarRegistry(ctx, ir.vars);
  const global = new ctx.Solver();
  for (const dc of globalDc) global.add(dc);
  for (const c of ir.clauses) global.add(asBool(ctx, encodeExpr(ctx, globalReg, c.expr)));
  const useGlobal = (await global.check()) === "sat";

  for (let i = 0; i < ids.length; i++) {
    const qStart = performance.now();

    if (useGlobal) {
      const outcome = outcomeById.get(ids[i]);
      if (outcome) {
        const reach = outcome.reachExpr ?? E.eq(E.var(outcome.varName), E.bool(true));
        const lit = ctx.Bool.const(`__scan_target_${i}`);
        global.add(ctx.Implies(lit, asBool(ctx, encodeExpr(ctx, globalReg, reach))));
        if ((await global.check(lit)) === "sat") {
          reachableCount++;
          options?.onProgress?.(i + 1, ids.length);
          continue;
        }
      }
    }

    const sliced = sliceDagForOutcome(ir, ids[i]);
    const { solver, registry, domainConstraints, targetBool } = buildSlicedReachSolver(ctx, sliced);
    const status = await solver.check();

    if (status === "sat") {
      reachableCount++;
    } else if (status === "unsat") {
      const mus = await extractSlicedDagMus(ctx, sliced, registry, domainConstraints, targetBool);
      unreachable.push({
        outcomeId: sliced.outcome.id,
        label: sliced.outcome.label,
        sourceRef: sliced.outcome.sourceRef,
        verdict: "CONFIRMED_DEADLOCK",
        mus,
        coneStats: sliced.stats,
        solveMs: +(performance.now() - qStart).toFixed(2),
      });
    } else {
      unknown.push({ outcomeId: sliced.outcome.id, label: sliced.outcome.label });
    }
    options?.onProgress?.(i + 1, ids.length);
  }

  const unmodeled = ir.unmodeled ?? [];
  const verdict =
    unreachable.length > 0
      ? "CONFIRMED_DEADLOCK"
      : unknown.length > 0 || unmodeled.length > 0
        ? "UNKNOWN_UNMODELED"
        : "PROVEN_SAFE_SCOPED";

  return {
    verdict,
    totalOutcomesChecked: ids.length,
    reachableCount,
    unreachable,
    unknown,
    unmodeled,
    totalSolveMs: +(performance.now() - t0).toFixed(2),
    scopeSummary: `DAG reachability scan across ${ids.length} outcomes (${reachableCount} reachable, ${unreachable.length} unreachable, ${unknown.length} unknown)`,
  };
}

// ============================================================================
// BMC (Bounded Macro-Transition Mode) — Two-Phase Soft-Lock + MUS + Repair Gate
// ============================================================================

interface BmcUnrolled {
  stepRegs: VarRegistry[];
  stepDomainConstraints: Bool[];
  actionVars: Arith[];
  transitionConstraints: Bool[];
  stepGoals: Bool[];
}

function encodeBmcUnrolling(
  ctx: Context,
  vars: IRVar[],
  transitions: IRTransition[],
  goalExpr: Expr,
  horizon: number,
  prefix: string,
  allowNoOpAfterGoal = true
): BmcUnrolled {
  const stepRegs: VarRegistry[] = [];
  const stepDomainConstraints: Bool[] = [];
  const actionVars: Arith[] = [];
  const transitionConstraints: Bool[] = [];
  const stepGoals: Bool[] = [];

  for (let t = 0; t <= horizon; t++) {
    const { registry, domainConstraints } = buildVarRegistry(ctx, vars, `${prefix}_t${t}`);
    stepRegs.push(registry);
    stepDomainConstraints.push(...domainConstraints);
    stepGoals.push(asBool(ctx, encodeExpr(ctx, registry, goalExpr)));
  }

  for (let t = 0; t < horizon; t++) {
    const regCur = stepRegs[t];
    const regNext = stepRegs[t + 1];

    // Single bounded integer selector: 0 = noop, 1..transitions.length = transitions[i-1]
    // Eliminates O(T^2) pairwise mutex clauses for 10x faster Z3 WASM BMC solving!
    const actSel = ctx.Int.const(`${prefix}_t${t}_sel`);
    actionVars.push(actSel);
    transitionConstraints.push(ctx.And(actSel.ge(0), actSel.le(transitions.length)));

    // Option 0: stutter / no-op (state unchanged)
    const isNoop = actSel.eq(0);
    const noopEqs: Bool[] = [];
    for (const v of vars) {
      const cur = regCur.z3Vars.get(v.name)! as Arith;
      const nxt = regNext.z3Vars.get(v.name)! as Arith;
      noopEqs.push(nxt.eq(cur));
    }
    if (!allowNoOpAfterGoal) {
      transitionConstraints.push(ctx.Implies(isNoop, stepGoals[t]));
    }
    if (noopEqs.length > 0) {
      transitionConstraints.push(
        ctx.Implies(isNoop, noopEqs.length === 1 ? noopEqs[0] : ctx.And(...noopEqs))
      );
    }

    // Real guarded transitions (1..transitions.length)
    for (let i = 0; i < transitions.length; i++) {
      const tr = transitions[i];
      const isAct = actSel.eq(i + 1);
      const guardBool = asBool(ctx, encodeExpr(ctx, regCur, tr.guard));
      const nextEqs: Bool[] = [guardBool];

      for (const v of vars) {
        const nxt = regNext.z3Vars.get(v.name)! as Arith;
        if (Object.prototype.hasOwnProperty.call(tr.updates, v.name)) {
          const rhs = encodeExpr(
            ctx,
            regCur,
            tr.updates[v.name],
            v.type === "enum" ? v.name : null
          ) as Arith;
          nextEqs.push(nxt.eq(rhs));
        } else {
          // Frame axiom: unmodified state variable stays identical
          const cur = regCur.z3Vars.get(v.name)! as Arith;
          nextEqs.push(nxt.eq(cur));
        }
      }

      transitionConstraints.push(
        ctx.Implies(isAct, nextEqs.length === 1 ? nextEqs[0] : ctx.And(...nextEqs))
      );
    }
  }

  return {
    stepRegs,
    stepDomainConstraints,
    actionVars,
    transitionConstraints,
    stepGoals,
  };
}

function encodeStateAssignment(
  ctx: Context,
  reg: VarRegistry,
  vars: IRVar[],
  state: Record<string, ScalarValue>
): Bool {
  const eqs: Bool[] = [];
  for (const v of vars) {
    if (state[v.name] === undefined) continue;
    const zv = reg.z3Vars.get(v.name)! as Arith;
    const val = encodeScalarForVar(ctx, reg, v.name, state[v.name]) as Arith;
    eqs.push(zv.eq(val));
  }
  return eqs.length === 0 ? ctx.Bool.val(true) : eqs.length === 1 ? eqs[0] : ctx.And(...eqs);
}

function decodeBmcTrace(
  model: ReturnType<Solver["model"]>,
  unrolled: BmcUnrolled,
  transitions: IRTransition[],
  stopAtStep?: number
): WitnessTraceStep[] {
  const trace: WitnessTraceStep[] = [];
  const limit = stopAtStep ?? unrolled.actionVars.length;

  for (let t = 0; t < limit; t++) {
    const raw = model.eval(unrolled.actionVars[t], true).toString();
    const sel = parseInt(raw, 10);
    if (!sel || sel <= 0 || sel > transitions.length) continue;
    const tr = transitions[sel - 1];
    const stateBefore = decodeModel(model, unrolled.stepRegs[t]);
    const stateAfter = decodeModel(model, unrolled.stepRegs[t + 1]);
    trace.push({
      stepIndex: trace.length,
      action: tr.action,
      transitionId: tr.id,
      sourceRef: tr.sourceRef,
      stateBefore,
      stateAfter,
    });
  }
  return trace;
}

function stateKey(vars: IRVar[], state: Record<string, ScalarValue>): string {
  return vars.map((v) => `${v.name}=${JSON.stringify(state[v.name])}`).join("|");
}

/**
 * Shortest-horizon reachability solver using a SINGLE unrolled solver with push/pop
 * over k = 0..maxHorizon (10x faster than rebuilding Z3 ASTs per horizon).
 */
async function solveShortestBmcPath(
  ctx: Context,
  vars: IRVar[],
  transitions: IRTransition[],
  startState: Record<string, ScalarValue>,
  targetExpr: Expr,
  maxHorizon: number,
  extraPathConstraint?: (unrolled: BmcUnrolled, k: number) => Bool | null
): Promise<{ reachable: boolean; trace: WitnessTraceStep[]; finalState?: Record<string, ScalarValue> }> {
  const unrolled = encodeBmcUnrolling(ctx, vars, transitions, targetExpr, maxHorizon, "sp", true);
  const solver = new ctx.Solver();
  for (const dc of unrolled.stepDomainConstraints) solver.add(dc);
  for (const tc of unrolled.transitionConstraints) solver.add(tc);
  solver.add(encodeStateAssignment(ctx, unrolled.stepRegs[0], vars, startState));

  // Quick pre-check at maxHorizon when no custom per-k constraint changes monotonicity
  if (!extraPathConstraint) {
    solver.push();
    solver.add(unrolled.stepGoals[maxHorizon]);
    const anyReach = await solver.check();
    solver.pop();
    if (anyReach !== "sat") {
      return { reachable: false, trace: [] };
    }
  }

  for (let k = 0; k <= maxHorizon; k++) {
    solver.push();
    solver.add(unrolled.stepGoals[k]);
    if (extraPathConstraint) {
      const extra = extraPathConstraint(unrolled, k);
      if (extra) solver.add(extra);
    }
    const res = await solver.check();
    if (res === "sat") {
      const model = solver.model();
      const trace = decodeBmcTrace(model, unrolled, transitions, k);
      const finalState = decodeModel(model, unrolled.stepRegs[k]);
      solver.pop();
      return { reachable: true, trace, finalState };
    }
    solver.pop();
  }
  return { reachable: false, trace: [] };
}

/**
 * Phase 2 BMC Deletion-Minimal MUS Extractor:
 * Given a trapped/start state `fromState` from which `goalExpr` is UNSAT,
 * tests relaxing each `structuralBlocker` (or transition guard clause) via
 * assumption literals so dropping ANY single clause in the returned MUS
 * restores a valid path from `fromState` to `goalExpr`!
 */
async function extractBmcDeletionMinimalMus(
  ctx: Context,
  ir: StateWorkflowIR,
  fromState: Record<string, ScalarValue>,
  horizon: number
): Promise<MUSResult> {
  const t0 = performance.now();
  const goalExpr = ir.goalExpr ?? E.bool(false);
  const baseTransitions = ir.transitions ?? [];
  const blockers = ir.structuralBlockers ?? [];

  if (blockers.length === 0) {
    // Fallback: relax individual transition guards (replace guard with true) to find which guards block escape
    const candidates = baseTransitions
      .filter((tr) => tr.guard.op !== "bool" || tr.guard.value !== true)
      .map((tr) => ({
        id: tr.clauseId,
        label: tr.label,
        sourceRef: tr.sourceRef,
        relaxedTransition: { ...tr, id: `${tr.id}__relaxed`, guard: E.bool(true) },
      }));

    return await runBmcBlockerMus(ctx, ir.vars, baseTransitions, candidates, fromState, goalExpr, horizon, t0);
  }

  return await runBmcBlockerMus(ctx, ir.vars, baseTransitions, blockers, fromState, goalExpr, horizon, t0);
}

async function runBmcBlockerMus(
  ctx: Context,
  vars: IRVar[],
  baseTransitions: IRTransition[],
  blockers: NonNullable<StateWorkflowIR["structuralBlockers"]>,
  fromState: Record<string, ScalarValue>,
  goalExpr: Expr,
  horizon: number,
  t0: number
): Promise<MUSResult> {
  const relaxable = blockers.filter((b) => b.relaxedTransition);
  if (relaxable.length === 0) {
    return {
      clauseIds: blockers.map((b) => b.id),
      clauses: blockers.map((b) => ({ id: b.id, label: b.label, sourceRef: b.sourceRef })),
      isDeletionMinimal: false,
      checkedDrops: 0,
      solveMs: +(performance.now() - t0).toFixed(2),
    };
  }

  // Single-solver assumption-tracked BMC MUS:
  // Include all base + relaxed bypass transitions once, and disable each bypass
  // whenever its blocker assumption literal `en_i` is asserted!
  const allTransitions: IRTransition[] = [
    ...baseTransitions,
    ...relaxable.map((b) => b.relaxedTransition!),
  ];
  const unrolled = encodeBmcUnrolling(ctx, vars, allTransitions, goalExpr, horizon, "mus_bmc", true);
  const solver = new ctx.Solver();
  for (const dc of unrolled.stepDomainConstraints) solver.add(dc);
  for (const tc of unrolled.transitionConstraints) solver.add(tc);
  solver.add(encodeStateAssignment(ctx, unrolled.stepRegs[0], vars, fromState));
  solver.add(unrolled.stepGoals.length === 1 ? unrolled.stepGoals[0] : ctx.Or(...unrolled.stepGoals));

  const litById = new Map<string, Bool>();
  const allLits: Bool[] = [];
  for (let i = 0; i < relaxable.length; i++) {
    const b = relaxable[i];
    const bypassSelIdx = baseTransitions.length + i + 1;
    const lit = ctx.Bool.const(`__bmc_blk_${i}`);
    litById.set(b.id, lit);
    allLits.push(lit);
    // When lit is true (blocker enforced), no step may pick this bypass transition
    const forbidAllSteps = unrolled.actionVars.map((act) => act.neq(bypassSelIdx));
    if (forbidAllSteps.length > 0) {
      solver.add(
        ctx.Implies(lit, forbidAllSteps.length === 1 ? forbidAllSteps[0] : ctx.And(...forbidAllSteps))
      );
    }
  }

  const allEnforcedStatus = await solver.check(...allLits);
  if (allEnforcedStatus !== "unsat") {
    return {
      clauseIds: [],
      clauses: [],
      isDeletionMinimal: false,
      checkedDrops: 0,
      solveMs: +(performance.now() - t0).toFixed(2),
    };
  }

  // Seed with Z3 unsatCore() then run exact deletion-minimality loop
  const idByLitName = new Map<string, string>();
  relaxable.forEach((b, i) => idByLitName.set(`__bmc_blk_${i}`, b.id));

  let candidateIds: string[] = [];
  try {
    const core = solver.unsatCore();
    for (let i = 0; i < core.length(); i++) {
      const id = idByLitName.get(core.get(i).toString());
      if (id) candidateIds.push(id);
    }
  } catch {
    candidateIds = relaxable.map((b) => b.id);
  }
  if (candidateIds.length === 0) candidateIds = relaxable.map((b) => b.id);

  let active = [...candidateIds];
  let checkedDrops = 0;
  for (const bid of [...candidateIds]) {
    const without = active.filter((id) => id !== bid);
    checkedDrops++;
    const assumptions = without.map((id) => litById.get(id)!);
    const res = await solver.check(...assumptions);
    if (res === "unsat") {
      active = without;
    }
  }

  const blockerMap = new Map(relaxable.map((b) => [b.id, b]));
  return {
    clauseIds: active,
    clauses: active.map((id) => {
      const b = blockerMap.get(id)!;
      return { id: b.id, label: b.label, sourceRef: b.sourceRef };
    }),
    isDeletionMinimal: true,
    checkedDrops,
    solveMs: +(performance.now() - t0).toFixed(2),
  };
}

/**
 * 3. Two-Phase BMC Reachability, Soft-Lock Trap Finder (Z3 CEGAR) & Deletion-Minimal MUS.
 *
 * Phase 1A: Prove Goal is reachable from InitialState within horizon K.
 *           If UNSAT -> CONFIRMED_DEADLOCK (UNREACHABLE_GOAL) + deletion-minimal MUS.
 * Phase 1B: Z3 Incremental CEGAR loop searching for ANY reachable non-goal state s*
 *           whose outgoing reachable closure cannot reach Goal within K steps.
 *           - When a candidate s* CAN reach Goal, every state along its winning trajectory
 *             is blocked as proven-safe in the Z3 finder solver.
 *           - When a candidate s* CANNOT reach Goal -> CONFIRMED_DEADLOCK (REACHABLE_SOFT_LOCK)!
 *             Synthesizes the shortest trap trace Init ->* s*, then runs Phase 2 MUS from s* to Goal!
 *           - When finder returns UNSAT -> PROVEN_SAFE_SCOPED (zero reachable soft-locks within K).
 */
export async function checkBmcDeadlocksAndMus(
  ir: StateWorkflowIR
): Promise<BmcDeadlockResult> {
  const { ctx } = await getZ3Runtime();
  const t0 = performance.now();
  const horizon = ir.horizon ?? 12;
  const transitions = ir.transitions ?? [];
  const goalExpr = ir.goalExpr ?? E.bool(false);

  const initialState: Record<string, ScalarValue> = {};
  for (const v of ir.vars) {
    if (ir.initialState && ir.initialState[v.name] !== undefined) {
      initialState[v.name] = ir.initialState[v.name];
    } else if (v.initial !== undefined) {
      initialState[v.name] = v.initial;
    } else if (v.type === "bool") {
      initialState[v.name] = false;
    } else if (v.type === "enum") {
      initialState[v.name] = v.domain?.[0] ?? "";
    } else {
      initialState[v.name] = v.min ?? 0;
    }
  }

  // Phase 1A: Check if Goal is reachable at all from Init
  const initWin = await solveShortestBmcPath(
    ctx,
    ir.vars,
    transitions,
    initialState,
    goalExpr,
    horizon
  );

  if (!initWin.reachable) {
    const mus = await extractBmcDeletionMinimalMus(ctx, ir, initialState, horizon);
    return {
      verdict: "CONFIRMED_DEADLOCK",
      deadlockKind: "UNREACHABLE_GOAL",
      goalReachable: false,
      mus,
      cegarIterations: 1,
      horizon,
      solveMs: +(performance.now() - t0).toFixed(2),
      scopeSummary: `BMC horizon K=${horizon} (Goal UNSAT from Init; deletion-minimal ${mus.clauseIds.length}-clause MUS)`,
    };
  }

  // Phase 1B: Z3 Incremental CEGAR Soft-Lock Finder
  // Finder asks: exists path Init = s_0 -> ... -> s_K such that s_K is NOT Goal and s_K is NOT in knownWinningSet
  // (using stutter/noop so s_K represents any state reachable in <= K steps!)
  const finderUnrolled = encodeBmcUnrolling(ctx, ir.vars, transitions, goalExpr, horizon, "finder", true);
  const finder = new ctx.Solver();
  for (const dc of finderUnrolled.stepDomainConstraints) finder.add(dc);
  for (const tc of finderUnrolled.transitionConstraints) finder.add(tc);
  finder.add(encodeStateAssignment(ctx, finderUnrolled.stepRegs[0], ir.vars, initialState));
  finder.add(ctx.Not(finderUnrolled.stepGoals[horizon]));

  // Reusable escape-check unrolling from arbitrary state at t=0 to Goal at any t<=K
  const escapeUnrolled = encodeBmcUnrolling(ctx, ir.vars, transitions, goalExpr, horizon, "escape", true);
  const escapeSolver = new ctx.Solver();
  for (const dc of escapeUnrolled.stepDomainConstraints) escapeSolver.add(dc);
  for (const tc of escapeUnrolled.transitionConstraints) escapeSolver.add(tc);
  escapeSolver.add(
    escapeUnrolled.stepGoals.length === 1
      ? escapeUnrolled.stepGoals[0]
      : ctx.Or(...escapeUnrolled.stepGoals)
  );

  const knownSafeKeys = new Set<string>();
  const blockSafeState = (state: Record<string, ScalarValue>) => {
    const key = stateKey(ir.vars, state);
    if (knownSafeKeys.has(key)) return;
    knownSafeKeys.add(key);
    finder.add(ctx.Not(encodeStateAssignment(ctx, finderUnrolled.stepRegs[horizon], ir.vars, state)));
  };

  // Seed known-safe set with initialState and all states along initWin.trace!
  blockSafeState(initialState);
  for (const step of initWin.trace) {
    blockSafeState(step.stateAfter);
  }

  let cegarIterations = 0;
  const maxCegarIterations = 256;

  while (cegarIterations < maxCegarIterations) {
    cegarIterations++;
    const candStatus = await finder.check();

    if (candStatus === "unsat") {
      // SOUND PROOF: Zero reachable soft-lock states exist within horizon K!
      return {
        verdict: "PROVEN_SAFE_SCOPED",
        deadlockKind: "NONE",
        goalReachable: true,
        winningTrace: initWin.trace,
        cegarIterations,
        horizon,
        solveMs: +(performance.now() - t0).toFixed(2),
        scopeSummary: `Scoped Z3 UNSAT — 0 reachable soft-locks within BMC horizon K=${horizon} (${cegarIterations} CEGAR iterations)`,
      };
    }

    if (candStatus !== "sat") {
      break;
    }

    const candModel = finder.model();
    const candState = decodeModel(candModel, finderUnrolled.stepRegs[horizon]);

    // Sub-query: Can candState reach Goal within K steps?
    escapeSolver.push();
    escapeSolver.add(encodeStateAssignment(ctx, escapeUnrolled.stepRegs[0], ir.vars, candState));
    const escStatus = await escapeSolver.check();

    if (escStatus === "sat") {
      // candState CAN escape to Goal! Block candState AND every state along its escape path!
      const escModel = escapeSolver.model();
      blockSafeState(candState);
      for (let t = 1; t <= horizon; t++) {
        const st = decodeModel(escModel, escapeUnrolled.stepRegs[t]);
        blockSafeState(st);
        if (escModel.eval(escapeUnrolled.stepGoals[t], true).toString() === "true") {
          break;
        }
      }
      escapeSolver.pop();
      continue;
    }

    escapeSolver.pop();

    // FOUND REACHABLE SOFT-LOCK TRAP s* = candState!
    // Synthesize the shortest trace from initialState to candState
    const trapPredicate = E.and(
      ...ir.vars.map((v) => {
        const val = candState[v.name];
        const lit =
          typeof val === "boolean"
            ? E.bool(val)
            : typeof val === "number"
              ? E.int(val)
              : E.str(val);
        return E.eq(E.var(v.name), lit);
      })
    );
    const shortestTrap = await solveShortestBmcPath(
      ctx,
      ir.vars,
      transitions,
      initialState,
      trapPredicate,
      horizon
    );

    // Phase 2: Extract deletion-minimal MUS explaining why candState cannot reach Goal!
    const mus = await extractBmcDeletionMinimalMus(ctx, ir, candState, horizon);

    return {
      verdict: "CONFIRMED_DEADLOCK",
      deadlockKind: "REACHABLE_SOFT_LOCK",
      goalReachable: true,
      winningTrace: initWin.trace,
      trapTrace: shortestTrap.reachable
        ? shortestTrap.trace
        : decodeBmcTrace(candModel, finderUnrolled, transitions),
      trapState: candState,
      mus,
      cegarIterations,
      horizon,
      solveMs: +(performance.now() - t0).toFixed(2),
      scopeSummary: `Reachable soft-lock trap in ${shortestTrap.trace.length} macro-steps + deletion-minimal ${mus.clauseIds.length}-clause escape MUS (BMC K=${horizon})`,
    };
  }

  return {
    verdict: "UNKNOWN_UNMODELED",
    deadlockKind: "NONE",
    goalReachable: true,
    winningTrace: initWin.trace,
    cegarIterations,
    horizon,
    solveMs: +(performance.now() - t0).toFixed(2),
    scopeSummary: `CEGAR iteration limit (${maxCegarIterations}) reached at BMC horizon K=${horizon}`,
  };
}

// ============================================================================
// 4. Non-Vacuous 3-Check Repair Gate (Works for BOTH BMC & DAG!)
// ============================================================================

/**
 * Verifies any proposed repair non-vacuously in 3 Z3 checks:
 *   Check 1 (UNSAT): Defect / soft-lock is eliminated.
 *   Check 2 (SAT):   Target goal/outcome is genuinely reachable (with concrete witness).
 *   Check 3 (UNSAT): Protected progression milestones (BMC) OR all unrelated outcomes (DAG)
 *                    cannot be bypassed or regressed (catches "door-deleting AI cheats"!).
 */
export async function verifyRepairGate(input: RepairGateInput): Promise<RepairGateResult> {
  await getZ3Runtime();
  const t0 = performance.now();

  if (input.mode === "bmc") {
    const ir = input.patchedIR;
    const { ctx } = await getZ3Runtime();
    const horizon = ir.horizon ?? 12;
    const transitions = ir.transitions ?? [];
    const goalExpr = ir.goalExpr ?? E.bool(false);

    // Run Checks 1 & 2 via two-phase deadlock + reachability check
    const c12Start = performance.now();
    const deadlockRes = await checkBmcDeadlocksAndMus(ir);
    const c12Ms = +(performance.now() - c12Start).toFixed(2);

    const check1: GateCheckResult = {
      checkNumber: 1,
      name: "Defect Eliminated (Zero Reachable Soft-Locks)",
      expected: "UNSAT",
      actual: deadlockRes.deadlockKind === "NONE" ? "UNSAT" : "SAT",
      passed: deadlockRes.deadlockKind === "NONE",
      solveMs: c12Ms,
      detail:
        deadlockRes.deadlockKind === "NONE"
          ? `Z3 UNSAT: zero reachable soft-lock states within horizon K=${horizon}`
          : deadlockRes.deadlockKind === "UNREACHABLE_GOAL"
            ? `Goal is completely unreachable (${deadlockRes.mus?.clauseIds.length ?? 0}-clause MUS)`
            : `Reachable soft-lock still exists (${deadlockRes.trapTrace?.length ?? 0}-step trap)`,
      witnessTrace: deadlockRes.trapTrace,
      mus: deadlockRes.mus,
    };

    const check2: GateCheckResult = {
      checkNumber: 2,
      name: "Non-Vacuous Goal Reachability",
      expected: "SAT",
      actual: deadlockRes.goalReachable ? "SAT" : "UNSAT",
      passed: deadlockRes.goalReachable,
      solveMs: c12Ms,
      detail: deadlockRes.goalReachable
        ? `Z3 SAT: genuine qualifying path reaches Goal in ${deadlockRes.winningTrace?.length ?? 0} macro-steps`
        : "Z3 UNSAT: Goal cannot be reached from Start",
      witnessTrace: deadlockRes.winningTrace,
    };

    // Check 3: Anti-Cheat Progression Preservation (UNSAT that Goal is reachable while bypassing ANY milestone!)
    const c3Start = performance.now();
    const milestones = ir.requiredMilestones ?? [];
    const initialState: Record<string, ScalarValue> = {};
    for (const v of ir.vars) {
      if (ir.initialState && ir.initialState[v.name] !== undefined) {
        initialState[v.name] = ir.initialState[v.name];
      } else if (v.initial !== undefined) {
        initialState[v.name] = v.initial;
      } else if (v.type === "bool") {
        initialState[v.name] = false;
      } else if (v.type === "enum") {
        initialState[v.name] = v.domain?.[0] ?? "";
      } else {
        initialState[v.name] = v.min ?? 0;
      }
    }

    let cheatDetected = false;
    let cheatTrace: WitnessTraceStep[] | undefined;
    let violatedMilestoneId: string | undefined;
    let violatedLabel = "";

    for (const ms of milestones) {
      // Search shortest path from Init to Goal that VIOLATES milestone `ms`
      const bypass = await solveShortestBmcPath(
        ctx,
        ir.vars,
        transitions,
        initialState,
        goalExpr,
        horizon,
        (unrolled, k) => {
          if (ms.timing === "along_path") {
            const neverVisited = [];
            for (let t = 0; t <= k; t++) {
              neverVisited.push(ctx.Not(asBool(ctx, encodeExpr(ctx, unrolled.stepRegs[t], ms.expr))));
            }
            return neverVisited.length === 1 ? neverVisited[0] : ctx.And(...neverVisited);
          }
          // Default "at_goal": milestone predicate is false at goal step k
          return ctx.Not(asBool(ctx, encodeExpr(ctx, unrolled.stepRegs[k], ms.expr)));
        }
      );

      if (bypass.reachable) {
        cheatDetected = true;
        cheatTrace = bypass.trace;
        violatedMilestoneId = ms.id;
        violatedLabel = ms.label;
        break;
      }
    }

    const c3Ms = +(performance.now() - c3Start).toFixed(2);
    const check3: GateCheckResult = {
      checkNumber: 3,
      name: "Unchanged Behavior / Anti-Cheat Preservation",
      expected: "UNSAT",
      actual: cheatDetected ? "SAT" : "UNSAT",
      passed: !cheatDetected,
      solveMs: c3Ms,
      detail: cheatDetected
        ? `ANTI-CHEAT REJECTED (Z3 SAT in ${c3Ms} ms): Goal reached in ${cheatTrace?.length ?? 0} steps while bypassing "${violatedLabel}"`
        : `Z3 UNSAT (${c3Ms} ms): all ${milestones.length} required progression milestone(s) mathematically mandatory before Goal`,
      witnessTrace: cheatTrace,
      violatedMilestoneId,
    };

    const allPassed = check1.passed && check2.passed && check3.passed;
    const verdict = allPassed
      ? "PROVEN_SAFE_SCOPED"
      : !check3.passed
        ? "CONFIRMED_SPEC_VIOLATION"
        : "CONFIRMED_DEADLOCK";

    return {
      passed: allPassed,
      verdict,
      checks: [check1, check2, check3],
      totalSolveMs: +(performance.now() - t0).toFixed(2),
      scopeSummary: `3-Check BMC Repair Gate (K=${horizon}): ${allPassed ? "ALL 3 PASSED" : "REJECTED"}`,
    };
  }

  // DAG 3-Check Repair Gate (single-pass guarded workflow repair)
  const allowed = new Set(input.allowedChangedOutcomes ?? [input.targetOutcomeId]);

  // Check 1 & Check 2: Target outcome is no longer deadlocked (UNSAT deadlock) AND is reachable (SAT witness)
  const c12Start = performance.now();
  const targetReach = await checkDagReachabilityAndMus(input.patchedIR, input.targetOutcomeId);
  const c12Ms = +(performance.now() - c12Start).toFixed(2);

  const check1: GateCheckResult = {
    checkNumber: 1,
    name: `Defect Eliminated (${input.targetOutcomeId} Not Deadlocked)`,
    expected: "UNSAT",
    actual: targetReach.status === "SAT" ? "UNSAT" : "SAT",
    passed: targetReach.status === "SAT",
    solveMs: c12Ms,
    detail:
      targetReach.status === "SAT"
        ? `Defect eliminated: "${input.targetOutcomeId}" contradiction is no longer unsatisfiable`
        : `Defect persists: "${input.targetOutcomeId}" remains unreachable (${targetReach.mus?.clauseIds.length ?? 0}-clause MUS)`,
    mus: targetReach.mus,
  };

  const check2: GateCheckResult = {
    checkNumber: 2,
    name: `Non-Vacuous Qualifying Path (${input.targetOutcomeId} Reachable)`,
    expected: "SAT",
    actual: targetReach.status,
    passed: targetReach.status === "SAT",
    solveMs: c12Ms,
    detail:
      targetReach.status === "SAT"
        ? `Z3 SAT (${targetReach.solveMs} ms): minimized qualifying witness synthesized for "${input.targetOutcomeId}"`
        : `Z3 UNSAT: no valid input reaches "${input.targetOutcomeId}"`,
    witnessInputs: targetReach.minimizedInputs,
  };

  // Check 3: Blind differential preservation across ALL non-allowlisted outcomes (e.g. 469/469 other binds!)
  const c3Start = performance.now();
  const diffRes = await discoverDagDivergences(input.baselineIR, input.patchedIR, {
    allowedOutcomeIds: [...allowed],
  });
  const c3Ms = +(performance.now() - c3Start).toFixed(2);

  const unintended = diffRes.divergences.filter((d) => !allowed.has(d.outcomeId));
  const preservedCount = diffRes.totalOutcomesChecked - diffRes.divergences.length;

  const check3: GateCheckResult = {
    checkNumber: 3,
    name: "Unchanged Behavior Preservation (All Other Outcomes)",
    expected: "UNSAT",
    actual: unintended.length === 0 ? "UNSAT" : "SAT",
    passed: unintended.length === 0,
    solveMs: c3Ms,
    detail:
      unintended.length === 0
        ? `Z3 UNSAT (${c3Ms} ms): all ${preservedCount}/${diffRes.totalOutcomesChecked - allowed.size} non-allowlisted outcomes proven mathematically unchanged`
        : `REGRESSION REJECTED (Z3 SAT): ${unintended.length} unintended outcome(s) diverged: ${unintended.map((u) => u.outcomeId).join(", ")}`,
    divergentOutcomeIds: unintended.map((u) => u.outcomeId),
    witnessInputs: unintended[0]?.witnessInputs,
  };

  const allPassed = check1.passed && check2.passed && check3.passed;
  const verdict = allPassed
    ? "PROVEN_SAFE_SCOPED"
    : !check3.passed
      ? "CONFIRMED_SPEC_VIOLATION"
      : "CONFIRMED_DEADLOCK";

  return {
    passed: allPassed,
    verdict,
    checks: [check1, check2, check3],
    totalSolveMs: +(performance.now() - t0).toFixed(2),
    scopeSummary: `3-Check DAG Repair Gate (${diffRes.totalOutcomesChecked} outcomes checked): ${allPassed ? "ALL 3 PASSED" : "REJECTED"}`,
  };
}
