/**
 * Interactive Visual Emergency Triage Flowchart Compiler (Screen 1 Live Sandbox Mode in TriageWitness).
 *
 * Lets judges click and edit symptom skip rules live in a visual clinical flowchart and watch
 * @branchwitness/core re-verify reachability and deletion-minimal MUS in <20 ms locally!
 */

import {
  E,
  type Expr,
  type IRClause,
  type IROutcome,
  type IRVar,
  type StateWorkflowIR,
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
