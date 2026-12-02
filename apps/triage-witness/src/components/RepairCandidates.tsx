/**
 * Renders MUS-guided candidate patches for one unreachable question. Each candidate has been run
 * through the 3-check repair gate and, when it passes, replayed in a real engine. Candidates are
 * previews for the form owner; nothing is applied unless the reviewer chooses to.
 */
import React from "react";
import type { RepairSynthesisResult, ScalarValue, VerifiedRepairCandidate } from "@branchwitness/core/browser";
import type { XFormArtifact, XFormEngineReplay } from "@branchwitness/adapter-xform";

const STATUS_TEXT: Record<VerifiedRepairCandidate["status"], string> = {
  CERTIFIED: "VERIFIED CANDIDATE PATCH (FOR OWNER REVIEW)",
  REJECTED_CHECK1: "REJECTED · CHECK 1 (still unreachable)",
  REJECTED_CHECK2: "REJECTED · CHECK 2 (no qualifying interview)",
  REJECTED_CHECK3: "REJECTED · CHECK 3 (changes other questions)",
  REJECTED_REPLAY: "REJECTED · ENGINE REPLAY",
};

interface Props<T> {
  result: RepairSynthesisResult<T>;
  labels: Record<string, string>;
  target: string;
  onApply?: (candidate: VerifiedRepairCandidate<T>) => void;
  applyLabel?: string;
}

function isXForm(a: unknown): a is XFormArtifact {
  return Boolean(a && typeof a === "object" && "xml" in (a as object));
}

const Witness: React.FC<{ inputs: Record<string, ScalarValue>; labels: Record<string, string> }> = ({ inputs, labels }) => (
  <dl className="qa qa-compact">
    {Object.entries(inputs).map(([k, v]) => (
      <div key={k}>
        <dt>
          {labels[k] ?? <code>{k}</code>} {labels[k] && <code>{k}</code>}
        </dt>
        <dd>{String(v)}</dd>
      </div>
    ))}
  </dl>
);

export function RepairCandidates<T>({ result, labels, target, onApply, applyLabel = "Apply for review" }: Props<T>) {
  if (!result.defectFound) {
    return (
      <p className="note" data-testid="repair-results">
        Nothing to repair: {result.scopeSummary}.
      </p>
    );
  }
  return (
    <div className="repairs" data-testid="repair-results">
      <p className="note">
        {result.scopeSummary} · {result.totalSolveMs} ms post-load. Each candidate removes one clause of the
        deletion-minimal MUS; Check 3 requires every other question that could be asked before to behave exactly as
        before (Scoped Z3 UNSAT over the modeled DAG).
      </p>
      <ol className="repair-list">
        {result.candidates.map((c) => {
          const patch = isXForm(c.artifact) ? c.artifact.patch : undefined;
          const engines = Array.isArray(c.replay?.detail) ? (c.replay!.detail as XFormEngineReplay[]) : null;
          const tone = c.status === "CERTIFIED" ? "is-pos" : c.status === "REJECTED_CHECK3" ? "is-neg" : "";
          return (
            <li key={c.id} className={`repair ${tone}`} data-testid="repair-candidate" data-status={c.status}>
              <div className="repair-head">
                <span className={`verdict ${tone}`}>{STATUS_TEXT[c.status]}</span>
                {onApply && c.status === "CERTIFIED" && (
                  <button className="btn" onClick={() => onApply(c)} data-testid="apply-repair-btn">
                    {applyLabel}
                  </button>
                )}
              </div>
              <div className="cell-title">{c.label}</div>
              {patch && (
                <pre className="diff" aria-label="Candidate relevance change">
                  <span className="diff-line diff-meta">{`--- ${patch.nodeset}`}</span>
                  <span className="diff-line diff-del">{`- relevant="${patch.before}"`}</span>
                  <span className="diff-line diff-add">
                    {patch.after ? `+ relevant="${patch.after}"` : "+ (relevant removed: always asked within its group)"}
                  </span>
                </pre>
              )}
              <div className="cell-detail">
                Checks {c.gate.checks.map((k) => `${k.checkNumber}: ${k.actual}`).join(" · ")} — {c.summary}
              </div>
              {(c.status === "CERTIFIED" || c.status === "REJECTED_REPLAY") && c.witnessInputs && (
                <>
                  <div className="cell-detail" style={{ marginTop: 8 }}>
                    {c.status === "CERTIFIED" ? (
                      <>
                        Qualifying interview (Z3 witness) that now reaches <code>{target}</code>:
                      </>
                    ) : (
                      <>
                        Z3&apos;s interview for this candidate. The real engines do not reproduce it (an answer the model
                        treats as visible is hidden in the engine), so the candidate is not certified:
                      </>
                    )}
                  </div>
                  <Witness inputs={c.witnessInputs} labels={labels} />
                </>
              )}
              {engines && engines.length > 0 && (
                <ul className="replay-list">
                  {engines.map((e) => (
                    <li key={e.engineLabel}>
                      <span className={`result ${e.targetVisible ? "is-pos" : "is-neg"}`}>
                        {e.targetVisible ? `${target} shown` : `${target} hidden`}
                      </span>
                      <span className="note">
                        {e.engineLabel} ·{" "}
                        {e.hiddenAnswered.length === 0 ? "every answer stays relevant" : `discards ${e.hiddenAnswered.join(", ")}`} ·{" "}
                        {e.elapsedMs} ms
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {c.replay && !engines && (
                <div className="cell-detail">
                  Concrete replay in {c.replay.engine}: {c.replay.qualifies ? `${target} is asked and every answer stays relevant` : "did not qualify"}
                </div>
              )}
              {c.status === "REJECTED_CHECK3" && c.divergentOutcomeIds && c.divergentOutcomeIds.length > 0 && (
                <div className="cell-detail">
                  Would also change: {c.divergentOutcomeIds.slice(0, 8).join(", ")}
                  {c.divergentOutcomeIds.length > 8 ? ` and ${c.divergentOutcomeIds.length - 8} more` : ""}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
