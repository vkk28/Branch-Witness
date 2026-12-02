import type { Expr, ScalarValue, StateWorkflowIR, VerdictKind } from "./types.js";

/**
 * Multi-engine concrete trace snapshot used for differential replay verification.
 */
export interface EngineStepSnapshot {
  stepIndex: number;
  label: string;
  values: Record<string, ScalarValue>;
  visible: Record<string, boolean>;
}

export interface EngineTrace {
  engineId: string;
  engineLabel: string;
  steps: EngineStepSnapshot[];
  elapsedMs: number;
}

export interface StepSplitDetail {
  stepIndex: number;
  label: string;
  fieldId: string;
  engineA: { engineId: string; value: ScalarValue | undefined; visible: boolean | undefined };
  engineB: { engineId: string; value: ScalarValue | undefined; visible: boolean | undefined };
  kind: "VISIBILITY_SPLIT" | "VALUE_SPLIT";
}

export interface DifferentialReplayResult {
  verdict: VerdictKind;
  enginesAgree: boolean;
  splits: StepSplitDetail[];
  traces: EngineTrace[];
}

/**
 * Compares two concrete engine traces step-by-step across watched fields.
 * Surfaces ENGINE_SPLIT_DETECTED whenever live runtimes disagree on visibility or values.
 */
export function compareEngineTraces(
  traceA: EngineTrace,
  traceB: EngineTrace,
  watchedFields?: string[]
): DifferentialReplayResult {
  const splits: StepSplitDetail[] = [];
  const stepCount = Math.min(traceA.steps.length, traceB.steps.length);

  for (let i = 0; i < stepCount; i++) {
    const sA = traceA.steps[i];
    const sB = traceB.steps[i];
    const fields =
      watchedFields ??
      Array.from(
        new Set([
          ...Object.keys(sA.visible),
          ...Object.keys(sB.visible),
          ...Object.keys(sA.values),
          ...Object.keys(sB.values),
        ])
      ).sort();

    for (const fieldId of fields) {
      const visA = sA.visible[fieldId];
      const visB = sB.visible[fieldId];
      const valA = sA.values[fieldId];
      const valB = sB.values[fieldId];

      if (visA !== undefined && visB !== undefined && visA !== visB) {
        splits.push({
          stepIndex: i,
          label: sA.label || sB.label,
          fieldId,
          engineA: { engineId: traceA.engineId, value: valA, visible: visA },
          engineB: { engineId: traceB.engineId, value: valB, visible: visB },
          kind: "VISIBILITY_SPLIT",
        });
      } else if (valA !== undefined && valB !== undefined && valA !== valB) {
        splits.push({
          stepIndex: i,
          label: sA.label || sB.label,
          fieldId,
          engineA: { engineId: traceA.engineId, value: valA, visible: visA },
          engineB: { engineId: traceB.engineId, value: valB, visible: visB },
          kind: "VALUE_SPLIT",
        });
      }
    }
  }

  return {
    verdict: splits.length > 0 ? "ENGINE_SPLIT_DETECTED" : "PROVEN_SAFE_SCOPED",
    enginesAgree: splits.length === 0,
    splits,
    traces: [traceA, traceB],
  };
}

// ============================================================================
// Solver-independent IR interpreter (concrete replay of BMC action traces)
// ============================================================================

/** Evaluates an IR expression against a concrete state environment (no solver involved). */
export function evaluateExpr(expr: Expr, env: Record<string, ScalarValue>): ScalarValue {
  switch (expr.op) {
    case "bool":
    case "int":
    case "str":
      return expr.value;
    case "var": {
      const val = env[expr.name];
      if (val === undefined) throw new Error(`Unbound state variable "${expr.name}" during replay`);
      return val;
    }
    case "eq":
      return evaluateExpr(expr.left, env) === evaluateExpr(expr.right, env);
    case "neq":
      return evaluateExpr(expr.left, env) !== evaluateExpr(expr.right, env);
    case "lt":
      return (evaluateExpr(expr.left, env) as number) < (evaluateExpr(expr.right, env) as number);
    case "lte":
      return (evaluateExpr(expr.left, env) as number) <= (evaluateExpr(expr.right, env) as number);
    case "gt":
      return (evaluateExpr(expr.left, env) as number) > (evaluateExpr(expr.right, env) as number);
    case "gte":
      return (evaluateExpr(expr.left, env) as number) >= (evaluateExpr(expr.right, env) as number);
    case "and":
      return expr.args.every((a) => evaluateExpr(a, env) === true);
    case "or":
      return expr.args.some((a) => evaluateExpr(a, env) === true);
    case "not":
      return evaluateExpr(expr.arg, env) !== true;
    case "implies":
      return evaluateExpr(expr.premise, env) !== true || evaluateExpr(expr.conclusion, env) === true;
    case "ite":
      return evaluateExpr(expr.cond, env) === true
        ? evaluateExpr(expr.thenBranch, env)
        : evaluateExpr(expr.elseBranch, env);
    case "add":
      return (evaluateExpr(expr.left, env) as number) + (evaluateExpr(expr.right, env) as number);
    case "sub":
      return (evaluateExpr(expr.left, env) as number) - (evaluateExpr(expr.right, env) as number);
    case "inSet":
      return expr.values.includes(evaluateExpr(expr.expr, env));
  }
}

/** Initial BMC state: explicit `initialState`, then each var's `initial`, then the type default. */
export function initialBmcState(ir: StateWorkflowIR): Record<string, ScalarValue> {
  const state: Record<string, ScalarValue> = {};
  for (const v of ir.vars) {
    if (ir.initialState && ir.initialState[v.name] !== undefined) state[v.name] = ir.initialState[v.name];
    else if (v.initial !== undefined) state[v.name] = v.initial;
    else if (v.type === "bool") state[v.name] = false;
    else if (v.type === "enum") state[v.name] = v.domain?.[0] ?? "";
    else state[v.name] = v.min ?? 0;
  }
  return state;
}

export interface BmcActionReplayStep {
  step: number;
  action: string;
  ok: boolean;
  reason?: string;
  stateAfter: Record<string, ScalarValue>;
}

export interface BmcActionReplay {
  engine: "ir-interpreter";
  /** Every action matched an enabled transition (guards checked step by step). */
  valid: boolean;
  goalReached: boolean | null;
  milestones: Array<{ id: string; label: string; satisfied: boolean }>;
  finalState: Record<string, ScalarValue>;
  steps: BmcActionReplayStep[];
}

/**
 * Replays a sequence of transition actions on a BMC StateWorkflowIR outside the solver:
 * checks each guard against the current state and applies all updates simultaneously.
 */
export function replayBmcActions(ir: StateWorkflowIR, actions: string[]): BmcActionReplay {
  const state = initialBmcState(ir);
  const transitions = ir.transitions ?? [];
  const milestones = ir.requiredMilestones ?? [];
  const seenAlongPath = new Set<string>();
  const recordAlongPath = () => {
    for (const ms of milestones) if (evaluateExpr(ms.expr, state) === true) seenAlongPath.add(ms.id);
  };
  recordAlongPath();

  const steps: BmcActionReplayStep[] = [];
  for (let i = 0; i < actions.length; i++) {
    const act = actions[i];
    const matching = transitions.filter((t) => t.action === act);
    if (matching.length === 0) {
      steps.push({ step: i, action: act, ok: false, reason: "unknown_action", stateAfter: { ...state } });
      break;
    }
    const enabled = matching.find((t) => evaluateExpr(t.guard, state) === true);
    if (!enabled) {
      steps.push({
        step: i,
        action: act,
        ok: false,
        reason: `guard_unsatisfied (${matching[0].label})`,
        stateAfter: { ...state },
      });
      break;
    }
    const next = Object.entries(enabled.updates).map(([k, e]) => [k, evaluateExpr(e, state)] as const);
    for (const [k, val] of next) state[k] = val;
    recordAlongPath();
    steps.push({ step: i, action: act, ok: true, stateAfter: { ...state } });
  }

  return {
    engine: "ir-interpreter",
    valid: steps.length === actions.length && steps.every((s) => s.ok),
    goalReached: ir.goalExpr ? evaluateExpr(ir.goalExpr, state) === true : null,
    milestones: milestones.map((ms) => ({
      id: ms.id,
      label: ms.label,
      satisfied: ms.timing === "along_path" ? seenAlongPath.has(ms.id) : evaluateExpr(ms.expr, state) === true,
    })),
    finalState: state,
    steps,
  };
}
