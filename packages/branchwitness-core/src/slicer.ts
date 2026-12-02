import type {
  ConeStats,
  Expr,
  IRClause,
  IROutcome,
  IRVar,
  StateWorkflowIR,
} from "./types.js";

/** Collect all variable names referenced inside an Expr AST. */
export function extractExprVars(expr: Expr, out: Set<string> = new Set()): Set<string> {
  switch (expr.op) {
    case "bool":
    case "int":
    case "str":
      return out;
    case "var":
      out.add(expr.name);
      return out;
    case "not":
      return extractExprVars(expr.arg, out);
    case "eq":
    case "neq":
    case "lt":
    case "lte":
    case "gt":
    case "gte":
    case "add":
    case "sub":
      extractExprVars(expr.left, out);
      extractExprVars(expr.right, out);
      return out;
    case "implies":
      extractExprVars(expr.premise, out);
      extractExprVars(expr.conclusion, out);
      return out;
    case "ite":
      extractExprVars(expr.cond, out);
      extractExprVars(expr.thenBranch, out);
      extractExprVars(expr.elseBranch, out);
      return out;
    case "and":
    case "or":
      for (const a of expr.args) extractExprVars(a, out);
      return out;
    case "inSet":
      return extractExprVars(expr.expr, out);
  }
}

/** Deterministic canonical string fingerprint for fast syntactic equivalence checks. */
export function fingerprintExpr(expr: Expr): string {
  switch (expr.op) {
    case "bool":
      return `B:${expr.value}`;
    case "int":
      return `I:${expr.value}`;
    case "str":
      return `S:${JSON.stringify(expr.value)}`;
    case "var":
      return `V:${expr.name}`;
    case "not":
      return `!(${fingerprintExpr(expr.arg)})`;
    case "and":
      return `(&&${expr.args.map(fingerprintExpr).join(",")})`;
    case "or":
      return `(||${expr.args.map(fingerprintExpr).join(",")})`;
    case "implies":
      return `(=>${fingerprintExpr(expr.premise)},${fingerprintExpr(expr.conclusion)})`;
    case "ite":
      return `(?${fingerprintExpr(expr.cond)},${fingerprintExpr(expr.thenBranch)},${fingerprintExpr(expr.elseBranch)})`;
    case "inSet":
      return `(in:${fingerprintExpr(expr.expr)}:[${expr.values.map((v) => JSON.stringify(v)).join(",")}])`;
    default:
      return `(${expr.op}:${fingerprintExpr(expr.left)},${fingerprintExpr(expr.right)})`;
  }
}

export interface SlicedDag {
  vars: IRVar[];
  clauses: IRClause[];
  outcome: IROutcome;
  stats: ConeStats;
  fingerprint: string;
}

interface DagIndex {
  clausesByTarget: Map<string, IRClause[]>;
  globalClauses: IRClause[];
  varMap: Map<string, IRVar>;
  outcomeMap: Map<string, IROutcome>;
  clauseRefs: Map<string, Set<string>>;
}

const dagIndexCache = new WeakMap<StateWorkflowIR, DagIndex>();

function getDagIndex(ir: StateWorkflowIR): DagIndex {
  let idx = dagIndexCache.get(ir);
  if (idx) return idx;

  const clausesByTarget = new Map<string, IRClause[]>();
  const globalClauses: IRClause[] = [];
  const clauseRefs = new Map<string, Set<string>>();

  for (const clause of ir.clauses) {
    const refs = extractExprVars(clause.expr);
    if (clause.dependsOn) {
      for (const d of clause.dependsOn) refs.add(d);
    }
    clauseRefs.set(clause.id, refs);

    if (clause.targetVar) {
      const list = clausesByTarget.get(clause.targetVar) ?? [];
      list.push(clause);
      clausesByTarget.set(clause.targetVar, list);
    } else if (clause.kind === "invariant" || clause.kind === "constraint") {
      globalClauses.push(clause);
    }
  }

  idx = {
    clausesByTarget,
    globalClauses,
    varMap: new Map(ir.vars.map((v) => [v.name, v])),
    outcomeMap: new Map(ir.outcomes.map((o) => [o.id, o])),
    clauseRefs,
  };
  dagIndexCache.set(ir, idx);
  return idx;
}

/**
 * Computes the exact backward dependency cone for a target outcome in a DAG IR.
 * Eliminates all unrelated variables and clauses before SMT encoding.
 */
export function sliceDagForOutcome(
  ir: StateWorkflowIR,
  outcomeId: string
): SlicedDag {
  const { clausesByTarget, globalClauses, varMap, outcomeMap, clauseRefs } = getDagIndex(ir);
  const outcome = outcomeMap.get(outcomeId);
  if (!outcome) {
    throw new Error(`Outcome "${outcomeId}" not found in StateWorkflowIR "${ir.id}"`);
  }

  const neededVars = new Set<string>([outcome.varName]);
  if (outcome.reachExpr) {
    extractExprVars(outcome.reachExpr, neededVars);
  }

  const queue: string[] = [...neededVars];
  const keptClauseIds = new Set<string>();
  const keptClauses: IRClause[] = [];

  while (queue.length > 0) {
    const v = queue.shift()!;
    const defining = clausesByTarget.get(v) ?? [];
    for (const c of defining) {
      if (keptClauseIds.has(c.id)) continue;
      keptClauseIds.add(c.id);
      keptClauses.push(c);

      const refs = clauseRefs.get(c.id)!;
      for (const r of refs) {
        if (!neededVars.has(r)) {
          neededVars.add(r);
          queue.push(r);
        }
      }
    }
  }

  // Include any global invariant/constraint touching at least one variable in the cone
  for (const gc of globalClauses) {
    if (keptClauseIds.has(gc.id)) continue;
    const refs = clauseRefs.get(gc.id)!;
    let touches = false;
    for (const r of refs) {
      if (neededVars.has(r)) {
        touches = true;
        break;
      }
    }
    if (touches) {
      keptClauseIds.add(gc.id);
      keptClauses.push(gc);
      for (const r of refs) neededVars.add(r);
    }
  }

  const keptVars: IRVar[] = [];
  for (const name of [...neededVars].sort()) {
    const def = varMap.get(name);
    if (def) keptVars.push(def);
  }

  keptClauses.sort((a, b) => a.id.localeCompare(b.id));

  const fpParts = [
    `O:${outcome.varName}:${outcome.reachExpr ? fingerprintExpr(outcome.reachExpr) : "true"}`,
    ...keptVars.map(
      (v) =>
        `V:${v.name}:${v.type}:${v.min ?? ""}:${v.max ?? ""}:${(v.domain ?? []).join("|")}`
    ),
    ...keptClauses.map((c) => `C:${c.targetVar ?? ""}:${fingerprintExpr(c.expr)}`),
  ];

  return {
    vars: keptVars,
    clauses: keptClauses,
    outcome,
    stats: {
      originalVarCount: ir.vars.length,
      slicedVarCount: keptVars.length,
      originalClauseCount: ir.clauses.length,
      slicedClauseCount: keptClauses.length,
    },
    fingerprint: fpParts.join("\n"),
  };
}

/**
 * Generic domain-agnostic Quotient Graph Partitioner.
 *
 * Collapses contiguous equivalence classes (nodes connected by state-preserving
 * edges) into macro-zones Z_0 .. Z_m, drastically reducing BMC transition
 * horizon and state count without losing any reachable behavior.
 */
export interface QuotientPartitionResult<TNodeId extends string | number> {
  /** Maps each equivalence class ID (0..zoneCount-1) to its member node IDs. */
  zones: Map<number, TNodeId[]>;
  /** Maps each member node ID to its quotient zone ID. */
  nodeToZone: Map<TNodeId, number>;
  zoneCount: number;
}

export function computeQuotientPartition<TNodeId extends string | number>(
  nodes: TNodeId[],
  getSameClassNeighbors: (node: TNodeId) => TNodeId[]
): QuotientPartitionResult<TNodeId> {
  const nodeSet = new Set(nodes);
  const nodeToZone = new Map<TNodeId, number>();
  const zones = new Map<number, TNodeId[]>();
  let nextZoneId = 0;

  for (const start of nodes) {
    if (nodeToZone.has(start)) continue;
    const zoneId = nextZoneId++;
    const members: TNodeId[] = [];
    const queue: TNodeId[] = [start];
    nodeToZone.set(start, zoneId);

    while (queue.length > 0) {
      const cur = queue.shift()!;
      members.push(cur);
      for (const nb of getSameClassNeighbors(cur)) {
        if (nodeSet.has(nb) && !nodeToZone.has(nb)) {
          nodeToZone.set(nb, zoneId);
          queue.push(nb);
        }
      }
    }
    zones.set(zoneId, members);
  }

  return {
    zones,
    nodeToZone,
    zoneCount: nextZoneId,
  };
}
