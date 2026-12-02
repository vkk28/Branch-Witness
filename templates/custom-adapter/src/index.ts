/**
 * 60-Line Starter DomainAdapter — "Plug your state machine into Z3 in 1 file."
 *
 * Models an order/escrow approval workflow where an unintended refund deadlock
 * can arise if payment is captured without a refund transition. Zero edits to
 * `@branchwitness/core` required!
 */
import {
  E,
  type DomainAdapter,
  type IRTransition,
  type ScalarValue,
  type StateWorkflowIR,
  type WitnessTraceStep,
} from "@branchwitness/core";

export interface EscrowWorkflow {
  id: string;
  allowDisputeRefund: boolean;
  requireReceiptBeforeClose: boolean;
}

export const EscrowAdapter: DomainAdapter<EscrowWorkflow, string, { reachedClosed: boolean; steps: string[] }> = {
  id: "escrow-starter",
  name: "Escrow State-Machine Starter Adapter",

  compileToIR(wf: EscrowWorkflow): StateWorkflowIR {
    // States: 0=Created, 1=Funded, 2=Disputed, 3=Closed
    const transitions: IRTransition[] = [
      { id: "t_fund", clauseId: "fund_rule", label: "Fund escrow", action: "fund", guard: E.eq(E.var("state"), E.int(0)), updates: { state: E.int(1) } },
      { id: "t_receipt", clauseId: "receipt_rule", label: "Issue receipt", action: "issue_receipt", guard: E.and(E.eq(E.var("state"), E.int(1)), E.eq(E.var("hasReceipt"), E.bool(false))), updates: { hasReceipt: E.bool(true) } },
      { id: "t_dispute", clauseId: "dispute_rule", label: "Open dispute", action: "open_dispute", guard: E.eq(E.var("state"), E.int(1)), updates: { state: E.int(2) } },
      {
        id: "t_close",
        clauseId: "close_rule",
        label: "Close escrow",
        action: "close",
        guard: wf.requireReceiptBeforeClose
          ? E.and(E.eq(E.var("state"), E.int(1)), E.eq(E.var("hasReceipt"), E.bool(true)))
          : E.eq(E.var("state"), E.int(1)),
        updates: { state: E.int(3) },
      },
      ...(wf.allowDisputeRefund
        ? [{ id: "t_refund", clauseId: "refund_rule", label: "Resolve dispute via refund", action: "refund_and_close", guard: E.eq(E.var("state"), E.int(2)), updates: { state: E.int(1) } }]
        : []),
    ];

    return {
      id: wf.id,
      mode: "bmc",
      horizon: 6,
      vars: [
        { name: "state", type: "int", min: 0, max: 3, initial: 0, role: "state" },
        { name: "hasReceipt", type: "bool", initial: false, role: "state" },
      ],
      clauses: [],
      initialState: { state: 0, hasReceipt: false },
      transitions,
      outcomes: [{ id: "closed", varName: "state", label: "Escrow Closed" }],
      goalExpr: E.eq(E.var("state"), E.int(3)),
      requiredMilestones: [{ id: "receipt_mandatory", clauseId: "ms_receipt", label: "Receipt required before close", expr: E.eq(E.var("hasReceipt"), E.bool(true)) }],
    };
  },

  extractInputSteps(witness: Record<string, ScalarValue> | WitnessTraceStep[]): string[] {
    return Array.isArray(witness) ? witness.map((w) => w.action) : [];
  },

  replay(wf: EscrowWorkflow, steps: string[]) {
    let state = 0;
    let hasReceipt = false;
    for (const s of steps) {
      if (s === "fund" && state === 0) state = 1;
      else if (s === "issue_receipt" && state === 1) hasReceipt = true;
      else if (s === "open_dispute" && state === 1) state = 2;
      else if (s === "refund_and_close" && state === 2 && wf.allowDisputeRefund) state = 1;
      else if (s === "close" && state === 1 && (!wf.requireReceiptBeforeClose || hasReceipt)) state = 3;
    }
    return { reachedClosed: state === 3, steps };
  },
};
