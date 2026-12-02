/**
 * BranchWitness Core — Domain-Agnostic Types & StateWorkflowIR
 *
 * Strictly zero domain imports or vocabulary. Any branching state workflow
 * (acyclic guarded logic or bounded macro-transition state system) compiles
 * to StateWorkflowIR.
 */

export type VerdictKind =
  | "CONFIRMED_DIVERGENCE"
  | "CONFIRMED_DEADLOCK"
  | "CONFIRMED_SPEC_VIOLATION"
  | "PROVEN_SAFE_SCOPED"
  | "ENGINE_SPLIT_DETECTED"
  | "INTENDED_CHANGE"
  | "UNKNOWN_UNMODELED";

export type ScalarValue = boolean | number | string;

export type Expr =
  | { op: "bool"; value: boolean }
  | { op: "int"; value: number }
  | { op: "str"; value: string }
  | { op: "var"; name: string }
  | { op: "eq"; left: Expr; right: Expr }
  | { op: "neq"; left: Expr; right: Expr }
  | { op: "lt"; left: Expr; right: Expr }
  | { op: "lte"; left: Expr; right: Expr }
  | { op: "gt"; left: Expr; right: Expr }
  | { op: "gte"; left: Expr; right: Expr }
  | { op: "and"; args: Expr[] }
  | { op: "or"; args: Expr[] }
  | { op: "not"; arg: Expr }
  | { op: "implies"; premise: Expr; conclusion: Expr }
  | { op: "ite"; cond: Expr; thenBranch: Expr; elseBranch: Expr }
  | { op: "add"; left: Expr; right: Expr }
  | { op: "sub"; left: Expr; right: Expr }
  | { op: "inSet"; expr: Expr; values: ScalarValue[] };

export interface IRVar {
  name: string;
  type: "bool" | "int" | "enum";
  /** For enum variables: ordered discrete values (index 0 is default/unset if present). */
  domain?: string[];
  /** For int variables: inclusive lower bound. */
  min?: number;
  /** For int variables: inclusive upper bound. */
  max?: number;
  /** Optional default/initial value. */
  initial?: ScalarValue;
  /** Role helps minimizer shrink irrelevant inputs first. */
  role?: "input" | "derived" | "state" | "outcome";
}

export type ClauseKind =
  | "guard"
  | "binding"
  | "transition"
  | "invariant"
  | "goal"
  | "progression"
  | "constraint";

export interface IRClause {
  /** Unique ClauseId tracked as a Z3 assumption literal for MUS extraction. */
  id: string;
  /** Concise explanation displayed when this clause appears in an MUS. */
  label: string;
  /** Optional opaque pointer back to the adapter's artifact element. */
  sourceRef?: string;
  kind: ClauseKind;
  /** The SMT constraint expression. */
  expr: Expr;
  /** For DAG mode: the variable defined or guarded by this clause. */
  targetVar?: string;
  /** Optional explicit dependency list (merged with AST variable references). */
  dependsOn?: string[];
  /** Whether this clause participates in assumption tracking for MUS extraction. */
  trackForMus?: boolean;
}

export interface IRTransition {
  id: string;
  /** Named clauseId used when isolating blocking rules in an MUS. */
  clauseId: string;
  label: string;
  /** Action label emitted in synthesized witness traces. */
  action: string;
  /** Optional source coordinate/reference for visual highlighting. */
  sourceRef?: string;
  /** Precondition over state at step t. */
  guard: Expr;
  /** State updates at step t+1. Unmentioned vars obey the frame axiom v_{t+1} = v_t. */
  updates: Record<string, Expr>;
  /**
   * Optional clauseIds representing structural preconditions/blockers that disable
   * reverse or alternative motion (used to enrich MUS explanations when UNSAT).
   */
  blockingClauseIds?: string[];
}

export interface IROutcome {
  id: string;
  varName: string;
  label?: string;
  /** Optional explicit reachability predicate; defaults to varName == true. */
  reachExpr?: Expr;
  /** Optional metadata preserved across diffs. */
  sourceRef?: string;
}

export interface IRMilestone {
  id: string;
  clauseId: string;
  label: string;
  /** Predicate over state that must be true when Goal is reached (or along the path). */
  expr: Expr;
  /**
   * "at_goal": must hold at the step Goal is reached (e.g., collected flag == true).
   * "along_path": must hold at some step <= goalStep.
   */
  timing?: "at_goal" | "along_path";
}

export interface UnmodeledFeature {
  id: string;
  reason: string;
  sourceRef?: string;
}

export interface StateWorkflowIR {
  id: string;
  mode: "dag" | "bmc";
  /** Bounded model checking horizon K (for mode === "bmc"). */
  horizon?: number;
  vars: IRVar[];
  clauses: IRClause[];
  /** Initial state assignment for BMC mode. */
  initialState?: Record<string, ScalarValue>;
  /** Guarded macro-transitions for BMC mode. */
  transitions?: IRTransition[];
  /** Structural rule metadata that explains why certain transitions do NOT exist (for MUS). */
  structuralBlockers?: Array<{
    id: string;
    label: string;
    sourceRef?: string;
    /** Relaxing this blocker enables this hypothetical bypass transition during MUS minimality check! */
    relaxedTransition?: IRTransition;
    /** Or relaxing this blocker replaces/drops a clause constraint. */
    blocksClauseId?: string;
  }>;
  /** Named target outcomes for DAG blind differential discovery and reachability. */
  outcomes: IROutcome[];
  /** Goal state predicate for BMC mode. */
  goalExpr?: Expr;
  /** Protected progression milestones verified by Check 3 of the repair gate. */
  requiredMilestones?: IRMilestone[];
  /** Features outside the decidable model scope, surfaced honestly as UNKNOWN_UNMODELED. */
  unmodeled?: UnmodeledFeature[];
}

export interface ConeStats {
  originalVarCount: number;
  slicedVarCount: number;
  originalClauseCount: number;
  slicedClauseCount: number;
}

export interface MUSResult {
  clauseIds: string[];
  clauses: Array<{ id: string; label: string; sourceRef?: string }>;
  isDeletionMinimal: boolean;
  checkedDrops: number;
  solveMs: number;
}

export interface WitnessTraceStep {
  stepIndex: number;
  action: string;
  transitionId?: string;
  sourceRef?: string;
  stateBefore?: Record<string, ScalarValue>;
  stateAfter: Record<string, ScalarValue>;
}

export interface DagReachabilityResult {
  outcomeId: string;
  verdict: VerdictKind;
  status: "SAT" | "UNSAT" | "UNKNOWN";
  model?: Record<string, ScalarValue>;
  minimizedInputs?: Record<string, ScalarValue>;
  mus?: MUSResult;
  coneStats: ConeStats;
  solveMs: number;
  scopeSummary: string;
}

export interface DivergenceFinding {
  outcomeId: string;
  label?: string;
  verdict: VerdictKind;
  kind: "BECAME_UNREACHABLE" | "BECAME_REACHABLE" | "GUARD_CHANGED";
  reachableBefore: boolean;
  reachableAfter: boolean;
  witnessInputs: Record<string, ScalarValue>;
  beforeValue: ScalarValue;
  afterValue: ScalarValue;
  musAfter?: MUSResult;
  coneStats: ConeStats;
  solveMs: number;
}

export interface BlindDiffResult {
  verdict: VerdictKind;
  totalOutcomesChecked: number;
  syntacticallyIdenticalSkipped: number;
  provenUnchangedCount: number;
  divergences: DivergenceFinding[];
  unmodeled: UnmodeledFeature[];
  totalSolveMs: number;
  scopeSummary: string;
}

/** An outcome that no valid input assignment can reach in a single artifact. */
export interface DagUnreachableFinding {
  outcomeId: string;
  label?: string;
  sourceRef?: string;
  verdict: VerdictKind;
  mus?: MUSResult;
  coneStats: ConeStats;
  solveMs: number;
}

/** Single-artifact scan: reachability of every (or selected) outcome in one DAG workflow. */
export interface DagReachabilityScanResult {
  verdict: VerdictKind;
  totalOutcomesChecked: number;
  reachableCount: number;
  unreachable: DagUnreachableFinding[];
  unknown: Array<{ outcomeId: string; label?: string }>;
  unmodeled: UnmodeledFeature[];
  totalSolveMs: number;
  scopeSummary: string;
}

export interface BmcDeadlockResult {
  verdict: VerdictKind;
  deadlockKind: "NONE" | "UNREACHABLE_GOAL" | "REACHABLE_SOFT_LOCK";
  goalReachable: boolean;
  winningTrace?: WitnessTraceStep[];
  trapTrace?: WitnessTraceStep[];
  trapState?: Record<string, ScalarValue>;
  mus?: MUSResult;
  cegarIterations: number;
  horizon: number;
  solveMs: number;
  scopeSummary: string;
}

export interface GateCheckResult {
  name: string;
  checkNumber: 1 | 2 | 3;
  expected: "UNSAT" | "SAT";
  actual: "UNSAT" | "SAT" | "UNKNOWN";
  passed: boolean;
  solveMs: number;
  detail: string;
  witnessTrace?: WitnessTraceStep[];
  witnessInputs?: Record<string, ScalarValue>;
  violatedMilestoneId?: string;
  divergentOutcomeIds?: string[];
  mus?: MUSResult;
}

export interface RepairGateResult {
  passed: boolean;
  verdict: VerdictKind;
  checks: [GateCheckResult, GateCheckResult, GateCheckResult];
  totalSolveMs: number;
  scopeSummary: string;
}

export interface BmcRepairGateInput {
  mode: "bmc";
  patchedIR: StateWorkflowIR;
}

export interface DagRepairGateInput {
  mode: "dag";
  baselineIR: StateWorkflowIR;
  patchedIR: StateWorkflowIR;
  targetOutcomeId: string;
  /** Outcomes explicitly allowed to change in the repair (defaults to [targetOutcomeId]). */
  allowedChangedOutcomes?: string[];
}

export type RepairGateInput = BmcRepairGateInput | DagRepairGateInput;

/** The defect a repair must remove, as reported by Core (input to MUS-guided repair proposals). */
export type RepairDefect =
  | {
      mode: "bmc";
      deadlock: BmcDeadlockResult;
      mus: MUSResult;
    }
  | {
      mode: "dag";
      targetOutcomeId: string;
      reach: DagReachabilityResult;
      mus: MUSResult;
    };

/**
 * One candidate repair proposed by an adapter (artifact-level edit) or by Core's
 * IR-level fallback. Every proposal is verified by the 3-Check Repair Gate plus a
 * concrete replay before it can be reported as certified.
 */
export interface RepairProposal<TArtifact = unknown> {
  id: string;
  /** Human description of the edit. */
  label: string;
  /** MUS clauseIds this edit relaxes. */
  relaxedClauseIds: string[];
  /** Relative edit size; lower is more surgical. Used only for ranking. */
  cost: number;
  /** Free-form strategy tag (e.g. "surgical", "naive"), shown to reviewers. */
  strategy?: string;
  /** Artifact-level edit; compiled with `adapter.compileToIR`. */
  artifact?: TArtifact;
  /** IR-level edit, used when no artifact edit is available. */
  ir?: StateWorkflowIR;
}

/** Strict plug-in contract for all Domain Adapters. */
export interface DomainAdapter<TArtifact, TInputStep, TTrace, TExport = unknown> {
  readonly id: string;
  readonly name: string;
  compileToIR(artifact: TArtifact): StateWorkflowIR;
  extractInputSteps(
    witness: Record<string, ScalarValue> | WitnessTraceStep[],
    ir: StateWorkflowIR
  ): TInputStep[];
  replay(artifact: TArtifact, steps: TInputStep[]): Promise<TTrace> | TTrace;
  exportArtifact?(artifact: TArtifact): TExport;
  /**
   * Optional: turn each MUS clause of a defect into concrete artifact edits.
   * Core verifies every proposal; adapters never decide whether a repair is valid.
   */
  proposeRepairs?(
    artifact: TArtifact,
    defect: RepairDefect,
    ir: StateWorkflowIR
  ): RepairProposal<TArtifact>[];
  /**
   * Optional: decide whether a concrete replay of a Check 2 witness is a genuine
   * qualifying run in the real runtime (goal reached, protected milestones held).
   */
  isQualifyingReplay?(
    artifact: TArtifact,
    trace: TTrace,
    context: { targetOutcomeId?: string; ir: StateWorkflowIR }
  ): boolean;
}

/** Expression builder helpers to keep adapters concise and readable. */
export const E = {
  bool: (value: boolean): Expr => ({ op: "bool", value }),
  int: (value: number): Expr => ({ op: "int", value }),
  str: (value: string): Expr => ({ op: "str", value }),
  var: (name: string): Expr => ({ op: "var", name }),
  eq: (left: Expr, right: Expr): Expr => ({ op: "eq", left, right }),
  neq: (left: Expr, right: Expr): Expr => ({ op: "neq", left, right }),
  lt: (left: Expr, right: Expr): Expr => ({ op: "lt", left, right }),
  lte: (left: Expr, right: Expr): Expr => ({ op: "lte", left, right }),
  gt: (left: Expr, right: Expr): Expr => ({ op: "gt", left, right }),
  gte: (left: Expr, right: Expr): Expr => ({ op: "gte", left, right }),
  and: (...args: Expr[]): Expr => ({ op: "and", args }),
  or: (...args: Expr[]): Expr => ({ op: "or", args }),
  not: (arg: Expr): Expr => ({ op: "not", arg }),
  implies: (premise: Expr, conclusion: Expr): Expr => ({
    op: "implies",
    premise,
    conclusion,
  }),
  ite: (cond: Expr, thenBranch: Expr, elseBranch: Expr): Expr => ({
    op: "ite",
    cond,
    thenBranch,
    elseBranch,
  }),
  add: (left: Expr, right: Expr): Expr => ({ op: "add", left, right }),
  sub: (left: Expr, right: Expr): Expr => ({ op: "sub", left, right }),
  inSet: (expr: Expr, values: ScalarValue[]): Expr => ({
    op: "inSet",
    expr,
    values,
  }),
};
