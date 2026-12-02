/**
 * 3-Domain Skeleton Explorer.
 *
 * Shows that three unrelated domains (the host app's two adapters plus the escrow reference
 * adapter from `templates/custom-adapter`) compile to the same `StateWorkflowIR` and are verified
 * by the same, unchanged `@branchwitness/core` primitives running in the host's Z3 WASM worker.
 *
 * Copy is deliberately neutral: this component renders inside both apps, including the clinical one.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  E,
  replayBmcActions,
  synthesizeVerifiedRepairs,
  type BmcDeadlockResult,
  type RepairGateResult,
  type RepairSolverBackend,
  type RepairSynthesisResult,
  type StateWorkflowIR,
} from "@branchwitness/core/browser";
import { EscrowAdapter, type EscrowWorkflow } from "@branchwitness/custom-adapter";

export interface SkeletonDomain {
  id: string;
  /** Plain description of the domain (e.g. "Clinical triage flowchart"). */
  domain: string;
  adapterName: string;
  artifactLabel: string;
  ir: StateWorkflowIR;
}

export interface SkeletonExplorerProps {
  backend: RepairSolverBackend;
  hostDomains: SkeletonDomain[];
  onClose: () => void;
}

const STATE_NAMES = ["Created", "Funded", "Disputed", "Closed", "Refunded", "Arbitration"];

const STYLE = `
.skx-intro { margin: 6px 0 0; color: var(--ink-2); font-size: 13px; line-height: 1.55; }
.skx-table { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 12.5px; }
.skx-table th, .skx-table td { text-align: left; padding: 7px 8px; border-bottom: 1px solid var(--rule); vertical-align: top; }
.skx-table th { font-size: 10.5px; letter-spacing: .06em; text-transform: uppercase; color: var(--ink-3); font-weight: 600; }
.skx-table td.num { font-family: var(--mono); text-align: right; white-space: nowrap; }
.skx-table tr.is-live td { background: var(--pos-soft); }
.skx-controls { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-top: 10px; }
.skx-toggle { display: flex; gap: 8px; align-items: flex-start; padding: 9px 10px; border: 1px solid var(--rule); border-radius: var(--radius, 6px); background: var(--surface); cursor: pointer; font-size: 12.5px; line-height: 1.4; }
.skx-toggle input { margin-top: 2px; }
.skx-toggle small { display: block; color: var(--ink-3); }
.skx-seg { display: inline-flex; border: 1px solid var(--rule-strong); border-radius: var(--radius, 6px); overflow: hidden; }
.skx-seg button { border: 0; background: var(--surface); padding: 6px 12px; font: inherit; font-size: 12.5px; cursor: pointer; color: var(--ink-2); }
.skx-seg button[aria-pressed="true"] { background: var(--ink); color: var(--surface); }
.skx-row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-top: 12px; }
.skx-result { margin-top: 12px; padding: 12px; border: 1px solid var(--rule); border-radius: var(--radius, 6px); background: var(--surface); }
.skx-result h4 { margin: 10px 0 4px; font-size: 11px; letter-spacing: .06em; text-transform: uppercase; color: var(--ink-3); }
.skx-trace { font-family: var(--mono); font-size: 12px; margin: 0; }
.skx-checks { list-style: none; padding: 0; margin: 4px 0 0; font-size: 12.5px; }
.skx-checks li { display: flex; gap: 8px; padding: 4px 0; border-bottom: 1px dashed var(--rule); }
.skx-checks .skx-pass { color: var(--pos); font-family: var(--mono); white-space: nowrap; }
.skx-checks .skx-fail { color: var(--neg); font-family: var(--mono); white-space: nowrap; }
.skx-note { color: var(--ink-3); font-size: 12px; margin: 8px 0 0; }
.skx-details summary { cursor: pointer; font-size: 12.5px; color: var(--ink-2); margin-top: 12px; }
`;

function irStats(ir: StateWorkflowIR) {
  return {
    mode: ir.mode === "bmc" ? `BMC K=${ir.horizon ?? 12}` : "DAG",
    vars: ir.vars.length,
    rules: ir.mode === "bmc" ? (ir.transitions?.length ?? 0) : ir.clauses.length,
    outcomes: ir.outcomes.length,
    milestones: ir.requiredMilestones?.length ?? 0,
  };
}

/** The "repair" mutation from the escrow oracle suite: drop the receipt guard on `close`. */
function withReceiptGuardDropped(ir: StateWorkflowIR): StateWorkflowIR {
  return {
    ...ir,
    id: `${ir.id}-cheat`,
    transitions: (ir.transitions ?? []).map((t) =>
      t.action === "close" ? { ...t, guard: E.eq(E.var("state"), E.int(1)) } : t
    ),
  };
}

function describeTrace(steps: Array<{ action: string; stateAfter: Record<string, unknown> }> | undefined): string {
  if (!steps || steps.length === 0) return "(no steps)";
  return steps.map((s) => `${s.action} → ${STATE_NAMES[Number(s.stateAfter.state)] ?? s.stateAfter.state}`).join("  ·  ");
}

export const SkeletonExplorer: React.FC<SkeletonExplorerProps> = ({ backend, hostDomains, onClose }) => {
  const [version, setVersion] = useState<"v1" | "v2">("v2");
  const [refund, setRefund] = useState(true);
  const [receipt, setReceipt] = useState(true);
  const [cheat, setCheat] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deadlock, setDeadlock] = useState<BmcDeadlockResult | null>(null);
  const [gate, setGate] = useState<RepairGateResult | null>(null);
  const [synthesis, setSynthesis] = useState<RepairSynthesisResult<EscrowWorkflow> | null>(null);
  const runId = useRef(0);

  const workflow: EscrowWorkflow = useMemo(
    () => ({ id: `escrow-${version}${refund ? "-refund" : ""}${receipt ? "-receipt" : ""}`, version, refund, receipt }),
    [version, refund, receipt]
  );
  const ir = useMemo(() => {
    const base = EscrowAdapter.compileToIR(workflow);
    return cheat ? withReceiptGuardDropped(base) : base;
  }, [workflow, cheat]);

  const verify = useCallback(async () => {
    const id = ++runId.current;
    setBusy(true);
    setError(null);
    setSynthesis(null);
    try {
      const d = await backend.checkBmcDeadlocksAndMus(ir);
      const g = await backend.verifyRepairGate({ mode: "bmc", patchedIR: ir });
      if (id !== runId.current) return;
      setDeadlock(d);
      setGate(g);
    } catch (err) {
      if (id === runId.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (id === runId.current) setBusy(false);
    }
  }, [backend, ir]);

  // Re-verify live whenever a parameter changes.
  useEffect(() => {
    void verify();
  }, [verify]);

  const synthesize = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await synthesizeVerifiedRepairs({
        backend,
        adapter: cheat ? undefined : EscrowAdapter,
        artifact: cheat ? undefined : workflow,
        ir: cheat ? ir : undefined,
      });
      setSynthesis(res as RepairSynthesisResult<EscrowWorkflow>);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const winReplay = deadlock?.winningTrace ? replayBmcActions(ir, deadlock.winningTrace.map((s) => s.action)) : null;
  const domains: SkeletonDomain[] = [
    ...hostDomains,
    {
      id: "escrow",
      domain: "Versioned escrow workflow (finance)",
      adapterName: EscrowAdapter.name,
      artifactLabel: `${workflow.id}${cheat ? " (receipt guard dropped)" : ""}`,
      ir,
    },
  ];
  const sharedKeys = [...new Set(domains.flatMap((d) => Object.keys(d.ir)))].sort();
  const rejected = synthesis?.candidates.find((c) => c.status === "REJECTED_CHECK3");

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <style>{STYLE}</style>
      <div
        className="drawer"
        role="dialog"
        aria-modal="true"
        aria-label="3-Domain Skeleton Explorer"
        onClick={(e) => e.stopPropagation()}
        data-testid="skeleton-explorer"
      >
        <div className="drawer-head">
          <h2 className="drawer-title">3-Domain Skeleton Explorer</h2>
          <button className="btn btn-quiet" onClick={onClose} autoFocus>
            Close
          </button>
        </div>
        <div className="drawer-body">
          <p className="skx-intro">
            Three unrelated domains, one adapter each, one intermediate representation. Every row below is a{" "}
            <code>StateWorkflowIR</code> checked by the same <code>@branchwitness/core</code> functions in this
            page&apos;s Z3 5.4.1 WASM worker. Core contains no code specific to any of them.
          </p>

          <h3 className="drawer-h">Same IR, three domains</h3>
          <table className="skx-table" data-testid="skx-ir-table">
            <thead>
              <tr>
                <th>Domain · adapter</th>
                <th>Mode</th>
                <th className="num">Vars</th>
                <th className="num">Rules</th>
                <th className="num">Outcomes</th>
                <th className="num">Milestones</th>
              </tr>
            </thead>
            <tbody>
              {domains.map((d) => {
                const st = irStats(d.ir);
                return (
                  <tr key={d.id} className={d.id === "escrow" ? "is-live" : undefined} data-testid={`skx-domain-${d.id}`}>
                    <td>
                      <strong>{d.domain}</strong>
                      <div className="skx-note" style={{ margin: 0 }}>
                        {d.adapterName} · {d.artifactLabel}
                      </div>
                    </td>
                    <td className="num">{st.mode}</td>
                    <td className="num">{st.vars}</td>
                    <td className="num">{st.rules}</td>
                    <td className="num">{st.outcomes}</td>
                    <td className="num">{st.milestones}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="skx-note">
            Shared IR fields across all three: <code>{sharedKeys.join(", ")}</code>. Rules are guarded transitions in BMC
            mode and clauses in DAG mode.
          </p>

          <h3 className="drawer-h">Third domain, live: escrow v1 → v2</h3>
          <p className="skx-intro">
            In v1 a disputed escrow can be refunded and then settles. In v2 the refund routes to Arbitration, which has
            no exit. With the receipt flag on, closing requires a receipt, and Check 3 of the repair gate protects that
            milestone.
          </p>
          <div className="skx-row">
            <span className="skx-seg" role="group" aria-label="Escrow version">
              {(["v1", "v2"] as const).map((v) => (
                <button key={v} aria-pressed={version === v} onClick={() => setVersion(v)} data-testid={`skx-version-${v}`}>
                  {v}
                </button>
              ))}
            </span>
          </div>
          <div className="skx-controls">
            <label className="skx-toggle">
              <input type="checkbox" checked={refund} onChange={(e) => setRefund(e.target.checked)} data-testid="skx-refund" />
              <span>
                Refund transition
                <small>Disputed → {version === "v2" ? "Arbitration" : "Refunded"}</small>
              </span>
            </label>
            <label className="skx-toggle">
              <input type="checkbox" checked={receipt} onChange={(e) => setReceipt(e.target.checked)} data-testid="skx-receipt" />
              <span>
                Receipt required to close
                <small>adds the protected milestone</small>
              </span>
            </label>
            <label className="skx-toggle" style={{ gridColumn: "1 / -1" }}>
              <input type="checkbox" checked={cheat} onChange={(e) => setCheat(e.target.checked)} data-testid="skx-cheat" />
              <span>
                Apply a bad repair: drop the receipt guard on <code>close</code>
                <small>lets an escrow close without a receipt; Check 3 should reject it</small>
              </span>
            </label>
          </div>

          {error && <p className="skx-note" role="alert">Solver error: {error}</p>}

          {deadlock && gate && (
            <div className="skx-result" data-testid="skx-result" aria-busy={busy}>
              <div className="skx-row" style={{ marginTop: 0 }}>
                <span className={`verdict ${deadlock.verdict === "PROVEN_SAFE_SCOPED" ? "is-pos" : "is-neg"}`} data-testid="skx-verdict">
                  {deadlock.verdict}
                  {deadlock.deadlockKind !== "NONE" ? ` · ${deadlock.deadlockKind}` : ""}
                </span>
                <span className="skx-note" style={{ margin: 0 }}>
                  {deadlock.scopeSummary} · {deadlock.solveMs} ms post-load{busy ? " · re-checking…" : ""}
                </span>
              </div>
              {deadlock.trapTrace && deadlock.trapTrace.length > 0 && (
                <>
                  <h4>Trap trace (Z3 witness)</h4>
                  <p className="skx-trace" data-testid="skx-trap-trace">
                    {describeTrace(deadlock.trapTrace)} · stuck
                  </p>
                </>
              )}
              {deadlock.mus && deadlock.mus.clauses.length > 0 && (
                <>
                  <h4>Deletion-minimal MUS ({deadlock.mus.clauses.length})</h4>
                  <p className="skx-trace">{deadlock.mus.clauses.map((c) => c.label).join(" · ")}</p>
                </>
              )}
              {winReplay && (
                <>
                  <h4>Winning path, replayed outside the solver</h4>
                  <p className="skx-trace">
                    {describeTrace(deadlock.winningTrace)} · IR interpreter:{" "}
                    {winReplay.valid && winReplay.goalReached ? "reaches Closed" : "does not reach Closed"}
                  </p>
                </>
              )}
              <h4>3-check repair gate</h4>
              <ol className="skx-checks" data-testid="skx-gate">
                {gate.checks.map((c) => (
                  <li key={c.checkNumber}>
                    <span className={c.passed ? "skx-pass" : "skx-fail"}>
                      {c.checkNumber} · {c.passed ? "PASS" : "FAIL"} ({c.actual})
                    </span>
                    <span>{c.detail}</span>
                  </li>
                ))}
              </ol>
              <div className="skx-row">
                <button
                  className="btn btn-primary"
                  disabled={busy || deadlock.deadlockKind === "NONE"}
                  onClick={() => void synthesize()}
                  data-testid="skx-synthesize"
                >
                  Synthesize a verified repair
                </button>
                <span className="skx-note" style={{ margin: 0 }}>
                  MUS-guided candidates, each run through the 3-check gate and replayed.
                </span>
              </div>
              {synthesis && (
                <div data-testid="skx-synthesis">
                  <h4>Repair synthesis</h4>
                  <p className="skx-note" style={{ marginTop: 0 }}>
                    {synthesis.scopeSummary} ({synthesis.totalSolveMs} ms post-load)
                  </p>
                  {synthesis.certified ? (
                    <p className="skx-trace">
                      <span className="skx-pass">CERTIFIED</span> {synthesis.certified.label}
                    </p>
                  ) : (
                    <p className="skx-trace">No certified repair within two chained edits.</p>
                  )}
                  {rejected && (
                    <p className="skx-trace">
                      <span className="skx-fail">REJECTED (Check 3)</span> {rejected.label}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          <details className="skx-details">
            <summary>Escrow StateWorkflowIR JSON</summary>
            <pre className="code">{JSON.stringify(ir, null, 2)}</pre>
          </details>
        </div>
      </div>
    </div>
  );
};
