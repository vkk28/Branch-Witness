/**
 * Renders MUS-guided candidate patches for one unreachable question. Each candidate has been run
 * through the 3-check repair gate and, when it passes, replayed in a real engine. Candidates are
 * previews for the form owner; nothing is applied unless the reviewer chooses to.
 *
 * For a scanned .xlsx workbook, a certified single-edit candidate can be downloaded as a patched
 * workbook. The download is produced only after the patched bytes are compiled back with rxform,
 * re-checked by the 3-check gate against the original workbook and replayed in both engines.
 */
import React from "react";
import type { RepairSynthesisResult, ScalarValue, VerifiedRepairCandidate } from "@branchwitness/core/browser";
import { xformWitnessAnswers, type XFormArtifact, type XFormEngineReplay, type XlsxPatchCheck } from "@branchwitness/adapter-xform";

/** Round-trip verification of one candidate's patched .xlsx (see buildVerifiedPatchedXlsx). */
export interface XlsxDownloadState {
  status: "running" | "ok" | "failed";
  checks: XlsxPatchCheck[];
  cell?: string;
  fileName?: string;
  error?: string;
}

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
  /** Present when the scanned form is an .xlsx workbook. */
  onDownloadXlsx?: (candidate: VerifiedRepairCandidate<XFormArtifact>) => void;
  /** Round-trip verification state per candidate id. */
  xlsxDownloads?: Record<string, XlsxDownloadState>;
}

function isXForm(a: unknown): a is XFormArtifact {
  return Boolean(a && typeof a === "object" && "xml" in (a as object));
}

const Witness: React.FC<{ inputs: Record<string, ScalarValue>; labels: Record<string, string> }> = ({ inputs, labels }) => (
  <dl className="qa qa-compact">
    {/* select_multiple option Booleans are shown as one space-separated answer per question */}
    {Object.entries(xformWitnessAnswers(inputs).answers).map(([k, v]) => (
      <div key={k}>
        <dt>
          {labels[k] ?? <code>{k}</code>} {labels[k] && <code>{k}</code>}
        </dt>
        <dd>{String(v)}</dd>
      </div>
    ))}
  </dl>
);

export function RepairCandidates<T>({
  result,
  labels,
  target,
  onApply,
  applyLabel = "Apply for review",
  onDownloadXlsx,
  xlsxDownloads = {},
}: Props<T>) {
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
                {onDownloadXlsx && c.status === "CERTIFIED" && c.depth === 1 && patch && (
                  <button
                    className="btn"
                    disabled={xlsxDownloads[c.id]?.status === "running"}
                    onClick={() => onDownloadXlsx(c as unknown as VerifiedRepairCandidate<XFormArtifact>)}
                    data-testid="download-patched-xlsx-btn"
                  >
                    {xlsxDownloads[c.id]?.status === "running" ? "Verifying the patched workbook…" : "Download Patched .xlsx (For Owner Review)"}
                  </button>
                )}
              </div>
              {xlsxDownloads[c.id] && xlsxDownloads[c.id].status !== "running" && (
                <div className="cell-detail" data-testid="patched-xlsx-status" data-status={xlsxDownloads[c.id].status}>
                  {xlsxDownloads[c.id].status === "ok" ? (
                    <>
                      Verified workbook downloaded as <code>{xlsxDownloads[c.id].fileName}</code>: only cell{" "}
                      <code>{xlsxDownloads[c.id].cell}</code> of the survey sheet changed.
                    </>
                  ) : (
                    <>Not offered for download: the patched workbook did not pass every check.{xlsxDownloads[c.id].error ? ` ${xlsxDownloads[c.id].error}` : ""}</>
                  )}
                  <ul className="replay-list">
                    {xlsxDownloads[c.id].checks.map((k) => (
                      <li key={k.name}>
                        <span className={`result ${k.passed ? "is-pos" : "is-neg"}`}>{k.passed ? "Pass" : "Fail"}</span>
                        <span className="note">
                          {k.name} · {k.detail}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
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
