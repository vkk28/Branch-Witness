/**
 * Interactive Visual Emergency Triage Flowchart Compiler (Screen 1 Live Sandbox Mode in TriageWitness).
 *
 * Lets judges click and edit symptom skip rules live in a visual clinical flowchart and watch
 * @branchwitness/core re-verify reachability and deletion-minimal MUS in <20 ms locally!
 */

import {
  E,
  type DomainAdapter,
  type Expr,
  type IRClause,
  type IROutcome,
  type IRVar,
  type RepairDefect,
  type RepairProposal,
  type ScalarValue,
  type StateWorkflowIR,
  type WitnessTraceStep,
} from "@branchwitness/core/browser";

export interface TriageCondition {
  field: string;
  op: "eq" | "neq";
  value: string;
}

export interface TriageNodeSpec {
  id: string;
  title: string;
  question: string;
  section: "Intake" | "Red Flags" | "Obstetric / Acute" | "Escalation";
  options: string[];
  /** Conjunctive skip-logic conditions required for this triage node to be asked. */
  conditions: TriageCondition[];
  isCriticalOutcome?: boolean;
}

export interface TriageFlowchartSpec {
  id: string;
  name: string;
  nodes: TriageNodeSpec[];
}

export const DEFAULT_EMERGENCY_TRIAGE_FLOW: TriageFlowchartSpec = {
  id: "emergency-triage-live-map",
  name: "Acute Abdominal & Maternal Triage Protocol (Live Editable)",
  nodes: [
    {
      id: "consent_confirmed",
      title: "1. Caregiver / Patient Intake",
      question: "Interview consent obtained & adult patient confirmed?",
      section: "Intake",
      options: ["yes", "no"],
      conditions: [],
    },
    {
      id: "pregnant_now",
      title: "2. Current Pregnancy Check",
      question: "Was the patient currently pregnant (not yet in labour)?",
      section: "Obstetric / Acute",
      options: ["yes", "no", "dk"],
      conditions: [{ field: "consent_confirmed", op: "eq", value: "yes" }],
    },
    {
      id: "recent_loss",
      title: "3. Recent Miscarriage / Abortion",
      question: "Did a pregnancy end in miscarriage or abortion within 6 weeks?",
      section: "Obstetric / Acute",
      options: ["yes", "no", "dk"],
      conditions: [
        { field: "consent_confirmed", op: "eq", value: "yes" },
        { field: "pregnant_now", op: "neq", value: "yes" },
      ],
    },
    {
      id: "sharp_pain_faint",
      title: "4. Ectopic / Hemorrhage Fainting Check",
      question: "Did she faint during sudden sharp lower abdominal pain?",
      section: "Red Flags",
      options: ["yes", "no"],
      // Intentional live-editable contradiction mirroring WHO VA v2.0 Id10304_a!
      conditions: [
        { field: "recent_loss", op: "eq", value: "yes" },
        { field: "pregnant_now", op: "eq", value: "yes" },
      ],
      isCriticalOutcome: true,
    },
    {
      id: "urgent_ob_escalation",
      title: "5. Immediate Obstetric Escalation",
      question: "Trigger Red-Alert Hemorrhage / Ectopic Transfer Protocol?",
      section: "Escalation",
      options: ["yes", "no"],
      conditions: [{ field: "sharp_pain_faint", op: "eq", value: "yes" }],
      isCriticalOutcome: true,
    },
  ],
};

export function compileTriageFlowchartToIR(flow: TriageFlowchartSpec): StateWorkflowIR {
  const vars: IRVar[] = [];
  const clauses: IRClause[] = [];
  const outcomes: IROutcome[] = [];

  for (const node of flow.nodes) {
    const relVar = `rel__${node.id}`;
    vars.push({
      name: node.id,
      type: "enum",
      domain: ["", ...node.options],
      initial: "",
      role: "input",
    });
    vars.push({
      name: relVar,
      type: "bool",
      role: "outcome",
    });

    const condExprs: Expr[] = node.conditions.map((c) =>
      c.op === "eq"
        ? E.eq(E.var(c.field), E.str(c.value))
        : E.neq(E.var(c.field), E.str(c.value))
    );

    if (condExprs.length === 0) {
      clauses.push({
        id: `rel_always_${node.id}`,
        label: `${node.title} is always asked`,
        sourceRef: node.id,
        kind: "guard",
        targetVar: relVar,
        expr: E.eq(E.var(relVar), E.bool(true)),
        trackForMus: false,
      });
    } else {
      node.conditions.forEach((c, idx) => {
        const expr = condExprs[idx];
        clauses.push({
          id: `rule_${node.id}_c${idx + 1}`,
          label: `${node.id} requires ${c.field} ${c.op === "eq" ? "=" : "!="} '${c.value}'`,
          sourceRef: node.id,
          kind: "guard",
          targetVar: relVar,
          expr: E.implies(E.eq(E.var(relVar), E.bool(true)), expr),
          trackForMus: true,
        });
      });

      clauses.push({
        id: `rel_rev_${node.id}`,
        label: `${node.id} shown when all rules hold`,
        sourceRef: node.id,
        kind: "binding",
        targetVar: relVar,
        expr: E.implies(
          condExprs.length === 1 ? condExprs[0] : E.and(...condExprs),
          E.eq(E.var(relVar), E.bool(true))
        ),
        trackForMus: false,
      });

      // Forward-fill axiom
      clauses.push({
        id: `ff_${node.id}`,
        label: `${node.id} can only be answered when visible`,
        sourceRef: node.id,
        kind: "invariant",
        targetVar: node.id,
        expr: E.implies(E.neq(E.var(node.id), E.str("")), E.eq(E.var(relVar), E.bool(true))),
        trackForMus: false,
      });
    }

    outcomes.push({
      id: node.id,
      varName: relVar,
      label: node.title,
      reachExpr: E.eq(E.var(relVar), E.bool(true)),
      sourceRef: node.id,
    });
  }

  return {
    id: flow.id,
    mode: "dag",
    vars,
    clauses,
    outcomes,
  };
}

// ============================================================================
// Concrete flowchart interpreter + DomainAdapter + MUS-guided repair proposals
// ============================================================================

export interface TriageAnswerStep {
  nodeId: string;
  value: string;
}

export interface TriageFlowReplay {
  /** Whether each node is asked once all answers are entered. */
  visible: Record<string, boolean>;
  /** Effective answers (blank for nodes that are not asked). */
  values: Record<string, string>;
  /** Answered nodes that ended up not asked (answers the protocol would discard). */
  hiddenAnswered: string[];
}

/**
 * Runs the flowchart as an interviewer would: a node is asked iff all its conditions hold on the
 * effective (visible) answers. Iterates to a fixpoint so conditions on later nodes also settle.
 */
export function replayTriageFlow(flow: TriageFlowchartSpec, answers: Record<string, string>): TriageFlowReplay {
  const visible: Record<string, boolean> = {};
  const values: Record<string, string> = {};
  for (const n of flow.nodes) {
    visible[n.id] = n.conditions.length === 0;
    values[n.id] = visible[n.id] ? (answers[n.id] ?? "") : "";
  }
  for (let iter = 0; iter <= flow.nodes.length; iter++) {
    let changed = false;
    for (const n of flow.nodes) {
      const vis = n.conditions.every((c) =>
        c.op === "eq" ? (values[c.field] ?? "") === c.value : (values[c.field] ?? "") !== c.value
      );
      const val = vis ? (answers[n.id] ?? "") : "";
      if (vis !== visible[n.id] || val !== values[n.id]) {
        visible[n.id] = vis;
        values[n.id] = val;
        changed = true;
      }
    }
    if (!changed) break;
  }
  const hiddenAnswered = Object.keys(answers).filter((id) => answers[id] !== "" && !visible[id]);
  return { visible, values, hiddenAnswered };
}

function formatCondition(c: TriageCondition): string {
  return `${c.field} ${c.op === "eq" ? "=" : "!="} '${c.value}'`;
}

export function proposeTriageFlowRepairs(
  flow: TriageFlowchartSpec,
  defect: RepairDefect
): RepairProposal<TriageFlowchartSpec>[] {
  if (defect.mode !== "dag") return [];
  const out: RepairProposal<TriageFlowchartSpec>[] = [];
  for (const clause of defect.mus.clauses) {
    const m = clause.id.match(/^rule_(.+)_c(\d+)$/);
    if (!m) continue;
    const node = flow.nodes.find((n) => n.id === m[1]);
    const idx = Number(m[2]) - 1;
    const cond = node?.conditions[idx];
    if (!node || !cond) continue;
    const next = structuredClone(flow);
    next.nodes.find((n) => n.id === node.id)!.conditions.splice(idx, 1);
    const isTarget = node.id === defect.targetOutcomeId;
    out.push({
      id: `drop_${clause.id}`,
      label: `${node.title}: remove the rule ${formatCondition(cond)}`,
      relaxedClauseIds: [clause.id],
      cost: isTarget ? 1 : 2,
      strategy: isTarget ? "target-guard" : "upstream-guard",
      artifact: next,
    });
  }
  return out;
}

export const TriageFlowchartAdapter: DomainAdapter<
  TriageFlowchartSpec,
  TriageAnswerStep,
  TriageFlowReplay,
  string
> = {
  id: "triage-flowchart",
  name: "Triage flowchart interpreter",
  compileToIR: compileTriageFlowchartToIR,
  extractInputSteps(witness: Record<string, ScalarValue> | WitnessTraceStep[]): TriageAnswerStep[] {
    if (Array.isArray(witness)) return [];
    return Object.entries(witness)
      .filter(([, v]) => v !== "" && v !== false)
      .map(([nodeId, v]) => ({ nodeId, value: String(v) }));
  },
  replay(flow, steps) {
    return replayTriageFlow(flow, Object.fromEntries(steps.map((s) => [s.nodeId, s.value])));
  },
  exportArtifact: (flow) => JSON.stringify(flow, null, 2),
  proposeRepairs: (flow, defect) => proposeTriageFlowRepairs(flow, defect),
  isQualifyingReplay(_flow, trace, context) {
    return Boolean(context.targetOutcomeId && trace.visible[context.targetOutcomeId]) && trace.hiddenAnswered.length === 0;
  },
};
