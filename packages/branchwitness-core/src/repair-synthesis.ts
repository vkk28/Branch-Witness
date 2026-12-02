/**
 * BranchWitness Core — MUS-Guided Repair Synthesis (domain-agnostic).
 *
 * Given an artifact with a defect (a reachable soft-lock / unreachable goal in BMC mode,
 * or an unreachable outcome in DAG mode), this module:
 *   1. extracts the deletion-minimal MUS of the defect,
 *   2. asks the Domain Adapter to turn each MUS clause into concrete artifact edits
 *      (or falls back to IR-level relaxations when the adapter has none),
 *   3. runs every candidate through the Non-Vacuous 3-Check Repair Gate
 *      (Check 1 UNSAT / Check 2 SAT / Check 3 UNSAT), and
 *   4. concretely replays the Check 2 witness of each surviving candidate in the
 *      adapter's runtime (or the solver-independent IR interpreter).
 *
 * Only candidates that pass all three checks AND the concrete replay are CERTIFIED.
 * Candidates that fail Check 3 are reported as rejected (they reach the goal by
 * bypassing a protected requirement or by changing unrelated outcomes).
 *
 * Pure TypeScript: the solver is injected through `RepairSolverBackend`, so the same
 * orchestration runs in Node (direct Z3 calls) and in the browser (Web Worker RPC).
 * Zero domain imports. Zero domain vocabulary.
 */

import { evaluateExpr, initialBmcState, replayBmcActions } from "./replay.js";
import { extractExprVars, fingerprintExpr, sliceDagForOutcome } from "./slicer.js";
import type {
  BmcDeadlockResult,
  DagReachabilityResult,
  DomainAdapter,
  Expr,
  IRClause,
  IRTransition,
  MUSResult,
  RepairDefect,
  RepairGateInput,
  RepairGateResult,
  RepairProposal,
  ScalarValue,
  StateWorkflowIR,
  VerdictKind,
  WitnessTraceStep,
} from "./types.js";
import { E } from "./types.js";

/** The three solver primitives repair synthesis needs (Node solver module or browser worker client). */
export interface RepairSolverBackend {
  checkBmcDeadlocksAndMus(ir: StateWorkflowIR): Promise<BmcDeadlockResult>;
  checkDagReachabilityAndMus(ir: StateWorkflowIR, outcomeId: string): Promise<DagReachabilityResult>;
  verifyRepairGate(input: RepairGateInput): Promise<RepairGateResult>;
}

/** Outcome of concretely replaying a candidate's Check 2 witness outside the solver. */
export interface ConcreteReplayVerdict {
  qualifies: boolean;
  /** Which runtime replayed the witness (adapter engine name or "ir-interpreter"). */
  engine: string;
  detail?: unknown;
}

export type RepairCandidateStatus =
  | "CERTIFIED"
  | "REJECTED_CHECK1"
  | "REJECTED_CHECK2"
  | "REJECTED_CHECK3"
  | "REJECTED_REPLAY";

export interface VerifiedRepairCandidate<TArtifact = unknown> {
  id: string;
  label: string;
  strategy?: string;
  cost: number;
  relaxedClauseIds: string[];
  /** 1 for a single edit; 2+ when an edit had to be chained with a follow-up edit. */
  depth: number;
  /** Labels of every edit applied, in order (length === depth). */
  chain: string[];
  artifact?: TArtifact;
  patchedIR: StateWorkflowIR;
  gate: RepairGateResult;
  status: RepairCandidateStatus;
  verdict: VerdictKind;
  replay: ConcreteReplayVerdict | null;
  /** Check 2 witness (BMC trace). */
  witnessTrace?: WitnessTraceStep[];
  /** Check 2 witness (DAG input assignment). */
  witnessInputs?: Record<string, ScalarValue>;
  /** Check 3 counterexample: goal reached while bypassing a protected milestone (BMC). */
  bypassTrace?: WitnessTraceStep[];
  /** Check 3 counterexample: outcomes that changed although they were protected (DAG). */
  divergentOutcomeIds?: string[];
  /** DAG only: outcomes the gate allowed to change. */
  allowedChangedOutcomes?: string[];
  summary: string;
}

export interface RepairSynthesisResult<TArtifact = unknown> {
  mode: "bmc" | "dag";
  defectFound: boolean;
  /** Verdict of the original artifact. */
  defectVerdict: VerdictKind;
  defect?: RepairDefect;
  /** PROVEN_SAFE_SCOPED when a certified repair exists, otherwise the original defect verdict. */
  verdict: VerdictKind;
  candidates: VerifiedRepairCandidate<TArtifact>[];
  /** Most surgical certified candidate (lowest depth, then cost, then witness length). */
  certified: VerifiedRepairCandidate<TArtifact> | null;
  gateCalls: number;
  totalSolveMs: number;
  scopeSummary: string;
}

export interface RepairSynthesisOptions<TArtifact, TInputStep, TTrace> {
  backend: RepairSolverBackend;
  adapter?: DomainAdapter<TArtifact, TInputStep, TTrace, unknown>;
  artifact?: TArtifact;
  /** Raw IR (used when no adapter/artifact is given). */
  ir?: StateWorkflowIR;
  /** DAG mode: the unreachable outcome to revive. */
  targetOutcomeId?: string;
  /** DAG mode: Check 3 baseline. Defaults to the original (unpatched) IR. */
  baselineIR?: StateWorkflowIR;
  /**
   * DAG mode: outcomes allowed to change. Defaults to the target plus every outcome that
   * depends on the target and was itself unreachable in the baseline.
   */
  allowedChangedOutcomes?: string[];
  /** Maximum proposals gate-checked per search level (default 8). */
  maxCandidates?: number;
  /** Maximum number of chained edits (default 2). */
  maxDepth?: number;
  /** Custom concrete replay (e.g. real runtime engines). Overrides the adapter/IR default. */
  replayCandidate?: (input: {
    artifact?: TArtifact;
    patchedIR: StateWorkflowIR;
    gate: RepairGateResult;
    targetOutcomeId?: string;
  }) => Promise<ConcreteReplayVerdict | null>;
  /** Progress callback, invoked after each candidate is gate-checked and replayed. */
  onCandidate?: (candidate: VerifiedRepairCandidate<TArtifact>) => void;
}

const EMPTY_MUS: MUSResult = { clauseIds: [], clauses: [], isDeletionMinimal: false, checkedDrops: 0, solveMs: 0 };

function literalFor(value: ScalarValue): Expr {
  return typeof value === "boolean" ? E.bool(value) : typeof value === "number" ? E.int(value) : E.str(value);
}

// ---------------------------------------------------------------------------
// IR-level fallback relaxations (used when an adapter has no proposeRepairs)
// ---------------------------------------------------------------------------

/**
 * BMC: for each MUS clause, either enable the blocker's `relaxedTransition`, or (for a guard
 * clause of an ordinary transition) add a copy of that transition that may also fire from the
 * trapped state. Each proposal is one IR edit; the gate decides whether it is acceptable.
 */
export function proposeBmcIrRelaxations(ir: StateWorkflowIR, defect: RepairDefect): RepairProposal[] {
  if (defect.mode !== "bmc") return [];
  const out: RepairProposal[] = [];
  const blockers = new Map((ir.structuralBlockers ?? []).map((b) => [b.id, b]));
  const trapState = defect.deadlock.trapState ?? initialBmcState(ir);
  for (const clauseId of defect.mus.clauseIds) {
    const blocker = blockers.get(clauseId);
    if (blocker?.relaxedTransition) {
      out.push({
        id: `ir_relax_${clauseId}`,
        label: `Relax: ${blocker.label}`,
        relaxedClauseIds: [clauseId],
        cost: 2,
        strategy: "ir-relaxation",
        ir: {
          ...ir,
          transitions: [...(ir.transitions ?? []), blocker.relaxedTransition],
          structuralBlockers: (ir.structuralBlockers ?? []).filter((b) => b.id !== clauseId),
        },
      });
      continue;
    }
    // Extend original transitions only (never a copy added by an earlier repair step).
    const matching = (ir.transitions ?? []).filter((t) => t.clauseId === clauseId && !t.id.includes("__repair"));
    for (const t of matching) {
      const guardVars = [...extractExprVars(t.guard)].filter((v) => trapState[v] !== undefined).sort();
      const fromTrap: Expr =
        guardVars.length === 0
          ? E.bool(true)
          : E.and(...guardVars.map((v) => E.eq(E.var(v), literalFor(trapState[v]))));
      // Skip no-op copies: the original guard already holds in the trapped state.
      if (evaluateSafe(t.guard, trapState) === true) continue;
      const assignment = guardVars.map((v) => `${v}=${String(trapState[v])}`).join(", ");
      const suffix = guardVars.map((v) => String(trapState[v])).join("_") || "any";
      if ((ir.transitions ?? []).some((x) => x.id === `${t.id}__repair_${suffix}`)) continue;
      const extra: IRTransition = { ...t, id: `${t.id}__repair_${suffix}`, guard: fromTrap };
      out.push({
        id: `ir_extend_${t.id}_${suffix}`,
        label: `Also allow "${t.label}" from the trapped state (${assignment || "any state"})`,
        relaxedClauseIds: [clauseId],
        cost: 1,
        strategy: "ir-relaxation",
        ir: { ...ir, transitions: [...(ir.transitions ?? []), extra] },
      });
    }
  }
  return out;
}

function evaluateSafe(expr: Expr, env: Record<string, ScalarValue>): ScalarValue | undefined {
  try {
    return evaluateExpr(expr, env);
  } catch {
    return undefined;
  }
}

/**
 * DAG: drops one tracked guard clause `target => conj` and removes the matching conjunct from
 * the reverse binding clause(s) of the same target variable, so the relaxed IR stays a
 * consistent "shown iff all remaining guards hold" encoding.
 */
export function relaxDagGuardClause(ir: StateWorkflowIR, clauseId: string): StateWorkflowIR | null {
  const clause = ir.clauses.find((c) => c.id === clauseId);
  if (!clause || clause.expr.op !== "implies" || !clause.targetVar) return null;
  const conj = clause.expr.conclusion;
  const conjFp = fingerprintExpr(conj);
  const clauses: IRClause[] = [];
  for (const c of ir.clauses) {
    if (c.id === clauseId) continue;
    if (c.kind === "binding" && c.targetVar === clause.targetVar && c.expr.op === "implies") {
      const premise = c.expr.premise;
      let nextPremise: Expr = premise;
      if (premise.op === "and") {
        const idx = premise.args.findIndex((a) => fingerprintExpr(a) === conjFp);
        if (idx >= 0) {
          const rest = premise.args.filter((_, i) => i !== idx);
          nextPremise = rest.length === 0 ? E.bool(true) : rest.length === 1 ? rest[0] : E.and(...rest);
        }
      } else if (fingerprintExpr(premise) === conjFp) {
        nextPremise = E.bool(true);
      }
      clauses.push(nextPremise === premise ? c : { ...c, expr: E.implies(nextPremise, c.expr.conclusion) });
      continue;
    }
    clauses.push(c);
  }
  return { ...ir, clauses };
}

export function proposeDagIrRelaxations(ir: StateWorkflowIR, defect: RepairDefect): RepairProposal[] {
  if (defect.mode !== "dag") return [];
  const out: RepairProposal[] = [];
  for (const c of defect.mus.clauses) {
    const relaxed = relaxDagGuardClause(ir, c.id);
    if (!relaxed) continue;
    out.push({
      id: `ir_drop_${c.id}`,
      label: `Drop guard: ${c.label}`,
      relaxedClauseIds: [c.id],
      cost: 1,
      strategy: "ir-relaxation",
      ir: relaxed,
    });
  }
  return out;
}

/** Outcomes whose dependency cone contains the given outcome's variable. */
export function dependentOutcomeIds(ir: StateWorkflowIR, outcomeId: string): string[] {
  const target = ir.outcomes.find((o) => o.id === outcomeId);
  if (!target) return [];
  const out: string[] = [];
  for (const o of ir.outcomes) {
    if (o.id === outcomeId) continue;
    if (sliceDagForOutcome(ir, o.id).vars.some((v) => v.name === target.varName)) out.push(o.id);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

interface SearchNode<TArtifact> {
  artifact?: TArtifact;
  ir: StateWorkflowIR;
  defect: RepairDefect;
  chain: string[];
  chainIds: string[];
  relaxed: string[];
  cost: number;
}

function statusVerdict(status: RepairCandidateStatus, replay: ConcreteReplayVerdict | null): VerdictKind {
  switch (status) {
    case "CERTIFIED":
      return "PROVEN_SAFE_SCOPED";
    case "REJECTED_CHECK3":
      return "CONFIRMED_SPEC_VIOLATION";
    case "REJECTED_REPLAY":
      // Z3 found a qualifying witness but the concrete runtime did not reproduce it.
      return replay ? "ENGINE_SPLIT_DETECTED" : "UNKNOWN_UNMODELED";
    default:
      return "CONFIRMED_DEADLOCK";
  }
}

function rankCandidates<T>(a: VerifiedRepairCandidate<T>, b: VerifiedRepairCandidate<T>): number {
  const len = (c: VerifiedRepairCandidate<T>) =>
    c.witnessTrace?.length ?? Object.keys(c.witnessInputs ?? {}).length;
  return a.depth - b.depth || a.cost - b.cost || len(a) - len(b);
}

/**
 * MUS-guided candidate repair synthesis, verified by the 3-Check Repair Gate and a concrete replay.
 * Works for any adapter / IR in either mode; the backend decides where Z3 runs.
 */
export async function synthesizeVerifiedRepairs<TArtifact, TInputStep, TTrace>(
  opts: RepairSynthesisOptions<TArtifact, TInputStep, TTrace>
): Promise<RepairSynthesisResult<TArtifact>> {
  const t0 = performance.now();
  const { backend, adapter } = opts;
  const maxCandidates = opts.maxCandidates ?? 8;
  const maxDepth = Math.max(1, opts.maxDepth ?? 2);

  const baseIR =
    opts.ir ?? (adapter && opts.artifact !== undefined ? adapter.compileToIR(opts.artifact) : undefined);
  if (!baseIR) throw new Error("synthesizeVerifiedRepairs needs either `ir` or `adapter` + `artifact`.");
  const mode = baseIR.mode;
  const targetOutcomeId = opts.targetOutcomeId;
  if (mode === "dag" && !targetOutcomeId) throw new Error("DAG repair synthesis needs `targetOutcomeId`.");

  const defectOf = async (ir: StateWorkflowIR): Promise<{ defect: RepairDefect | null; verdict: VerdictKind }> => {
    if (ir.mode === "bmc") {
      const deadlock = await backend.checkBmcDeadlocksAndMus(ir);
      if (deadlock.deadlockKind === "NONE") return { defect: null, verdict: deadlock.verdict };
      return { defect: { mode: "bmc", deadlock, mus: deadlock.mus ?? EMPTY_MUS }, verdict: deadlock.verdict };
    }
    const reach = await backend.checkDagReachabilityAndMus(ir, targetOutcomeId!);
    if (reach.status !== "UNSAT") return { defect: null, verdict: reach.verdict };
    return {
      defect: { mode: "dag", targetOutcomeId: targetOutcomeId!, reach, mus: reach.mus ?? EMPTY_MUS },
      verdict: reach.verdict,
    };
  };

  const initial = await defectOf(baseIR);
  const horizonNote = mode === "bmc" ? `BMC K=${baseIR.horizon ?? 12}` : `DAG ${baseIR.outcomes.length} outcomes`;
  if (!initial.defect) {
    return {
      mode,
      defectFound: false,
      defectVerdict: initial.verdict,
      verdict: initial.verdict,
      candidates: [],
      certified: null,
      gateCalls: 0,
      totalSolveMs: +(performance.now() - t0).toFixed(2),
      scopeSummary: `No defect to repair (${horizonNote}): ${initial.verdict}`,
    };
  }

  // DAG Check 3 baseline and allowlist.
  const baselineIR = opts.baselineIR ?? baseIR;
  let allowed: string[] | undefined;
  if (mode === "dag") {
    if (opts.allowedChangedOutcomes) {
      allowed = [...new Set([targetOutcomeId!, ...opts.allowedChangedOutcomes])];
    } else {
      const deadDependents: string[] = [];
      for (const dep of dependentOutcomeIds(baselineIR, targetOutcomeId!)) {
        const r = await backend.checkDagReachabilityAndMus(baselineIR, dep);
        if (r.status === "UNSAT") deadDependents.push(dep);
      }
      allowed = [targetOutcomeId!, ...deadDependents];
    }
  }

  const propose = (node: SearchNode<TArtifact>): RepairProposal<TArtifact>[] => {
    if (adapter?.proposeRepairs && node.artifact !== undefined) {
      return adapter.proposeRepairs(node.artifact, node.defect, node.ir);
    }
    return (
      node.ir.mode === "bmc" ? proposeBmcIrRelaxations(node.ir, node.defect) : proposeDagIrRelaxations(node.ir, node.defect)
    ) as RepairProposal<TArtifact>[];
  };

  const replay = async (
    artifact: TArtifact | undefined,
    patchedIR: StateWorkflowIR,
    gate: RepairGateResult
  ): Promise<ConcreteReplayVerdict | null> => {
    if (opts.replayCandidate) return opts.replayCandidate({ artifact, patchedIR, gate, targetOutcomeId });
    const witness: WitnessTraceStep[] | Record<string, ScalarValue> | undefined =
      mode === "bmc" ? gate.checks[1].witnessTrace : gate.checks[1].witnessInputs;
    if (!witness) return null;
    if (adapter?.isQualifyingReplay && artifact !== undefined) {
      const steps = adapter.extractInputSteps(witness, patchedIR);
      const trace = await adapter.replay(artifact, steps);
      return {
        qualifies: adapter.isQualifyingReplay(artifact, trace, { targetOutcomeId, ir: patchedIR }),
        engine: adapter.name,
        detail: trace,
      };
    }
    if (mode === "bmc" && Array.isArray(witness)) {
      const r = replayBmcActions(patchedIR, witness.map((s) => s.action));
      return {
        qualifies: r.valid && r.goalReached === true && r.milestones.every((m) => m.satisfied),
        engine: r.engine,
        detail: r,
      };
    }
    return null;
  };

  const candidates: VerifiedRepairCandidate<TArtifact>[] = [];
  let gateCalls = 0;
  const seen = new Set<string>();
  let frontier: SearchNode<TArtifact>[] = [
    { artifact: opts.artifact, ir: baseIR, defect: initial.defect, chain: [], chainIds: [], relaxed: [], cost: 0 },
  ];

  for (let depth = 1; depth <= maxDepth && frontier.length > 0; depth++) {
    const next: SearchNode<TArtifact>[] = [];
    for (const node of frontier) {
      const proposals = propose(node)
        .map((p, i) => ({ p, i }))
        .sort((a, b) => a.p.cost - b.p.cost || a.i - b.i)
        .map(({ p }) => p)
        .slice(0, maxCandidates);

      for (const p of proposals) {
        const chainIds = [...node.chainIds, p.id];
        const key = [...chainIds].sort().join("|");
        if (seen.has(key)) continue;
        seen.add(key);

        let patchedIR: StateWorkflowIR;
        try {
          patchedIR = p.artifact !== undefined && adapter ? adapter.compileToIR(p.artifact) : p.ir!;
        } catch {
          continue;
        }
        if (!patchedIR) continue;

        const gate =
          mode === "bmc"
            ? await backend.verifyRepairGate({ mode: "bmc", patchedIR })
            : await backend.verifyRepairGate({
                mode: "dag",
                baselineIR,
                patchedIR,
                targetOutcomeId: targetOutcomeId!,
                allowedChangedOutcomes: allowed,
              });
        gateCalls++;
        const [c1, c2, c3] = gate.checks;

        let status: RepairCandidateStatus;
        let replayVerdict: ConcreteReplayVerdict | null = null;
        if (!c3.passed) status = "REJECTED_CHECK3";
        else if (!c2.passed) status = "REJECTED_CHECK2";
        else if (!c1.passed) status = "REJECTED_CHECK1";
        else {
          replayVerdict = await replay(p.artifact, patchedIR, gate);
          status = replayVerdict?.qualifies ? "CERTIFIED" : "REJECTED_REPLAY";
        }

        const chain = [...node.chain, p.label];
        const summary =
          status === "CERTIFIED"
            ? `Certified: UNSAT / SAT / UNSAT and the witness replays in ${replayVerdict?.engine}`
            : status === "REJECTED_CHECK3"
              ? `Rejected on Check 3: ${c3.detail}`
              : status === "REJECTED_CHECK2"
                ? `Rejected on Check 2: ${c2.detail}`
                : status === "REJECTED_CHECK1"
                  ? `Rejected on Check 1: ${c1.detail}`
                  : replayVerdict
                    ? `Rejected: Z3 witness did not replay as a qualifying run in ${replayVerdict.engine}`
                    : "Not certified: no concrete runtime available to replay the witness";

        const candidate: VerifiedRepairCandidate<TArtifact> = {
          id: chainIds.join("+"),
          label: chain.join(" + "),
          strategy: p.strategy,
          cost: node.cost + p.cost,
          relaxedClauseIds: [...node.relaxed, ...p.relaxedClauseIds],
          depth,
          chain,
          artifact: p.artifact,
          patchedIR,
          gate,
          status,
          verdict: statusVerdict(status, replayVerdict),
          replay: replayVerdict,
          witnessTrace: c2.witnessTrace,
          witnessInputs: c2.witnessInputs,
          bypassTrace: c3.passed ? undefined : c3.witnessTrace,
          divergentOutcomeIds: c3.divergentOutcomeIds,
          allowedChangedOutcomes: allowed,
          summary,
        };
        candidates.push(candidate);
        opts.onCandidate?.(candidate);

        // Partial progress (protected behavior kept, goal reachable, defect still present):
        // chain a follow-up edit at the next depth.
        if (status === "REJECTED_CHECK1" && depth < maxDepth) {
          const followUp = await defectOf(patchedIR);
          if (followUp.defect) {
            next.push({
              artifact: p.artifact,
              ir: patchedIR,
              defect: followUp.defect,
              chain,
              chainIds,
              relaxed: candidate.relaxedClauseIds,
              cost: candidate.cost,
            });
          }
        }
      }
    }
    if (candidates.some((c) => c.status === "CERTIFIED")) break;
    frontier = next.slice(0, 2);
  }

  const certifiedList = candidates.filter((c) => c.status === "CERTIFIED").sort(rankCandidates);
  const certified = certifiedList[0] ?? null;
  const rejectedCheck3 = candidates.filter((c) => c.status === "REJECTED_CHECK3").length;
  return {
    mode,
    defectFound: true,
    defectVerdict: initial.verdict,
    defect: initial.defect,
    verdict: certified ? "PROVEN_SAFE_SCOPED" : initial.verdict,
    candidates,
    certified,
    gateCalls,
    totalSolveMs: +(performance.now() - t0).toFixed(2),
    scopeSummary:
      `MUS-guided repair synthesis (${horizonNote}): ${candidates.length} candidate(s) gate-checked, ` +
      `${certifiedList.length} certified, ${rejectedCheck3} rejected on Check 3` +
      (mode === "dag" ? `; allowed to change: ${allowed?.join(", ")}` : ""),
  };
}
