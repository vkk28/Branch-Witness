// Reference DomainAdapter: versioned escrow workflow -> BMC StateWorkflowIR.
// States: 0=Created 1=Funded 2=Disputed 3=Closed 4=Refunded, 5=Arbitration (v2 only).
// v1: Disputed -refund-> Refunded -settle-> Closed. v2 routes refund to Arbitration (no exit).
import { E, type DomainAdapter, type Expr, type IRTransition, type ScalarValue, type StateWorkflowIR, type WitnessTraceStep } from "@branchwitness/core/browser";

export interface EscrowWorkflow { id: string; version: "v1" | "v2"; refund: boolean; receipt: boolean }
export interface EscrowTrace { reachedClosed: boolean; steps: string[] }

type BinOp = { left: Expr; right: Expr };
const at = (s: number) => E.eq(E.var("state"), E.int(s));
const rcpt = E.eq(E.var("hasReceipt"), E.bool(true));
const tr = (action: string, guard: IRTransition["guard"], updates: IRTransition["updates"]): IRTransition =>
  ({ id: `t_${action}`, clauseId: `${action}_rule`, label: action, action, guard, updates });

export const EscrowAdapter: DomainAdapter<EscrowWorkflow, string, EscrowTrace> = {
  id: "escrow-reference",
  name: "Escrow Reference Adapter (v1/v2)",

  compileToIR(wf: EscrowWorkflow): StateWorkflowIR {
    const known = wf.version === "v1" || wf.version === "v2";
    const transitions: IRTransition[] = [
      tr("fund", at(0), { state: E.int(1) }),
      ...(wf.receipt ? [tr("issue_receipt", E.and(at(1), E.not(rcpt)), { hasReceipt: E.bool(true) })] : []),
      tr("dispute", at(1), { state: E.int(2) }),
      tr("close", wf.receipt ? E.and(at(1), rcpt) : at(1), { state: E.int(3) }),
      ...(wf.refund ? [tr("refund", at(2), { state: E.int(wf.version === "v2" ? 5 : 4) })] : []),
      tr("settle", at(4), { state: E.int(3), hasReceipt: E.bool(true) }),
    ];
    return {
      id: wf.id, mode: "bmc", horizon: 6,
      vars: [
        { name: "state", type: "int", min: 0, max: 5, initial: 0, role: "state" },
        { name: "hasReceipt", type: "bool", initial: false, role: "state" },
      ],
      clauses: [], initialState: { state: 0, hasReceipt: false }, transitions,
      outcomes: [{ id: "closed", varName: "state", label: "Escrow Closed" }],
      goalExpr: at(3),
      requiredMilestones: wf.receipt ? [{ id: "receipt_mandatory", clauseId: "ms_receipt", label: "Receipt before close", expr: rcpt }] : [],
      unmodeled: known ? [] : [{ id: "version", reason: `Unrecognized escrow version "${String(wf.version)}"` }],
    };
  },

  extractInputSteps(witness: Record<string, ScalarValue> | WitnessTraceStep[]): string[] {
    return Array.isArray(witness) ? witness.map((w) => w.action) : [];
  },

  replay(wf: EscrowWorkflow, steps: string[]): EscrowTrace {
    const ts = EscrowAdapter.compileToIR(wf).transitions ?? [];
    let s: Record<string, ScalarValue> = { state: 0, hasReceipt: false };
    const ev = (e: Expr): ScalarValue => (e.op === "var" ? s[e.name] : (e as { value: ScalarValue }).value);
    const ok = (e: Expr): boolean => (e.op === "and" ? e.args.every(ok) : e.op === "not" ? !ok(e.arg) : ev((e as BinOp).left) === ev((e as BinOp).right));
    for (const a of steps) {
      const t = ts.find((x) => x.action === a && ok(x.guard));
      if (t) s = { ...s, ...Object.fromEntries(Object.entries(t.updates).map(([k, e]) => [k, ev(e)])) };
    }
    return { reachedClosed: s.state === 3, steps };
  },
};
