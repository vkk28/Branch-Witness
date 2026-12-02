import type { ScalarValue, VerdictKind } from "./types.js";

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
