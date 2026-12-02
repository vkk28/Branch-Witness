/**
 * "Try the Catch-22 live": a side-by-side mini-interview on the baseline and updated forms, each
 * running in its own real @getodk/xforms-engine instance in this browser. Answers apply to both
 * versions; a question that is hidden in a version cannot be answered there.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RotateCcw, Sparkles } from "lucide-react";
import type { ScalarValue } from "@branchwitness/core/browser";
import {
  createLiveInterview,
  describeLiveQuestions,
  enterInFormOrder,
  type LiveCell,
  type LiveInterviewSession,
} from "../engines/live-interview";

interface LiveInterviewProps {
  xmlBefore: string;
  xmlAfter: string;
  beforeLabel: string;
  afterLabel: string;
  target: string;
  /** Questions to show (witness inputs + every variable in the MUS + target). */
  questionNames: string[];
  witness: Record<string, ScalarValue>;
  /** Z3 witness for an updated-form interview where every MUS question is visible at once. */
  conflictSetup: Record<string, ScalarValue>;
  labels: Record<string, string>;
  /** Deletion-minimal MUS labels for the updated form (plain-language explanation). */
  musLabels: string[];
}

type Snapshot = { before: Record<string, LiveCell>; after: Record<string, LiveCell> };

export const LiveInterview: React.FC<LiveInterviewProps> = ({
  xmlBefore,
  xmlAfter,
  beforeLabel,
  afterLabel,
  target,
  questionNames,
  witness,
  conflictSetup,
  labels,
  musLabels,
}) => {
  const sessions = useRef<{ before: LiveInterviewSession; after: LiveInterviewSession } | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string>("");

  const questions = useMemo(
    () => describeLiveQuestions(xmlAfter, [...questionNames, target]),
    [xmlAfter, questionNames, target]
  );
  const names = useMemo(() => questions.map((q) => q.name), [questions]);

  const refresh = useCallback(() => {
    const s = sessions.current;
    if (!s) return;
    setSnap({ before: s.before.read(names), after: s.after.read(names) });
  }, [names]);

  useEffect(() => {
    let cancelled = false;
    setSnap(null);
    setError(null);
    (async () => {
      try {
        const [before, after] = await Promise.all([createLiveInterview(xmlBefore), createLiveInterview(xmlAfter)]);
        if (cancelled) return;
        sessions.current = { before, after };
        setAnswers({});
        setSnap({ before: before.read(names), after: after.read(names) });
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [xmlBefore, xmlAfter, names]);

  const answer = (name: string, value: string) => {
    const s = sessions.current;
    if (!s) return;
    const inBefore = s.before.answer(name, value);
    const inAfter = s.after.answer(name, value);
    setAnswers((prev) => ({ ...prev, [name]: value }));
    setNote(
      !inBefore && !inAfter
        ? `${name} is hidden in both versions, so the answer was not recorded.`
        : !inBefore || !inAfter
          ? `${name} is hidden in ${!inBefore ? "the baseline" : "the updated"} form, so the answer was recorded in one version only.`
          : ""
    );
    refresh();
  };

  const loadPreset = (preset: Record<string, ScalarValue>, what: string) => {
    const s = sessions.current;
    if (!s) return;
    s.before.reset();
    s.after.reset();
    const w = Object.fromEntries(Object.entries(preset).map(([k, v]) => [k, String(v)]));
    const skippedBefore = enterInFormOrder(s.before, questions, w);
    const skippedAfter = enterInFormOrder(s.after, questions, w);
    setAnswers(w);
    setNote(
      `Loaded ${what} (${Object.keys(w).length} answers, entered in form order).` +
        (skippedAfter.length ? ` Hidden in the updated form, not recorded: ${skippedAfter.join(", ")}.` : "") +
        (skippedBefore.length ? ` Hidden in the baseline, not recorded: ${skippedBefore.join(", ")}.` : "")
    );
    refresh();
  };

  const clearAll = () => {
    const s = sessions.current;
    if (!s) return;
    s.before.reset();
    s.after.reset();
    setAnswers({});
    setNote("");
    refresh();
  };

  const cell = (c: LiveCell | undefined, isTarget: boolean) => {
    if (!c) return <span className="note">…</span>;
    if (!c.inForm) return <span className="note">not in form</span>;
    if (isTarget) {
      return (
        <span className={`result ${c.relevant ? "is-pos" : "is-neg"}`}>{c.relevant ? "ASKED" : "LOCKED OUT"}</span>
      );
    }
    return (
      <span className={c.relevant ? "live-shown" : "live-hidden"}>
        {c.relevant ? `shown${c.value ? ` · ${c.value}` : ""}` : "hidden"}
      </span>
    );
  };

  return (
    <div className="live" data-testid="live-interview">
      <div className="live-head">
        <div>
          <div className="eyebrow">Try the Catch-22 live</div>
          <h3 className="compare-title">Replay a family interview, one answer at a time</h3>
          <p className="compare-sub">
            Answer as the relative or caregiver would. Both versions run in <code>@getodk/xforms-engine 1.1.1</code> in
            this browser and update on every click. A question hidden in a version cannot be answered there.
          </p>
        </div>
        <div className="live-actions">
          <button
            className="btn btn-primary"
            onClick={() => loadPreset(witness, `the Z3 witness that reaches ${target} in the baseline`)}
            disabled={!snap}
            title={`Z3's minimized baseline interview that reaches ${target}`}
            data-testid="live-load-witness"
          >
            <Sparkles size={14} strokeWidth={1.75} />
            Load Z3 witness
          </button>
          {Object.keys(conflictSetup).length > 0 && (
            <button
              className="btn"
              onClick={() =>
                loadPreset(conflictSetup, "a Z3 interview where every conflicting question is visible in the updated form; now toggle them")
              }
              disabled={!snap}
              title="Z3 interview in which every question of the minimal conflict is visible at once in the updated form"
              data-testid="live-load-conflict"
            >
              Set up the conflict
            </button>
          )}
          <button className="btn" onClick={clearAll} disabled={!snap} data-testid="live-clear">
            <RotateCcw size={14} strokeWidth={1.75} />
            Clear answers
          </button>
        </div>
      </div>

      {error && (
        <p className="error-note" role="alert">
          Live engine failed to load: {error}
        </p>
      )}
      {!snap && !error && <p className="note">Loading both forms into @getodk/xforms-engine…</p>}

      {snap && (
        <table className="table live-table">
          <thead>
            <tr>
              <th>Question</th>
              <th>Answer</th>
              <th>{beforeLabel}</th>
              <th>{afterLabel}</th>
            </tr>
          </thead>
          <tbody>
            {questions.map((q) => {
              const isTarget = q.name === target;
              const visibleSomewhere = snap.before[q.name]?.relevant || snap.after[q.name]?.relevant;
              return (
                <tr key={q.name} className={isTarget ? "is-target" : undefined} data-testid={`live-row-${q.name}`}>
                  <td>
                    <div className="cell-title mono">{q.name}</div>
                    <div className="cell-detail">{labels[q.name] ?? q.label ?? ""}</div>
                  </td>
                  <td>
                    {isTarget ? (
                      <span className="note">target question</span>
                    ) : q.kind === "computed" ? (
                      <span className="note">calculated by the form</span>
                    ) : q.kind === "select" ? (
                      <span className="chips">
                        {q.options.map((opt) => (
                          <button
                            key={opt}
                            className="chip"
                            aria-pressed={answers[q.name] === opt}
                            disabled={!visibleSomewhere}
                            onClick={() => answer(q.name, opt)}
                            data-testid={`live-answer-${q.name}-${opt}`}
                          >
                            {opt}
                          </button>
                        ))}
                      </span>
                    ) : (
                      <input
                        className="live-input"
                        type={q.kind === "number" ? "number" : "text"}
                        min={0}
                        value={answers[q.name] ?? ""}
                        disabled={!visibleSomewhere}
                        onChange={(e) => answer(q.name, e.target.value)}
                        aria-label={`Answer ${q.name}`}
                        data-testid={`live-input-${q.name}`}
                      />
                    )}
                  </td>
                  <td data-testid={`live-before-${q.name}`}>{cell(snap.before[q.name], isTarget)}</td>
                  <td data-testid={`live-after-${q.name}`}>{cell(snap.after[q.name], isTarget)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      {note && (
        <p className="note" aria-live="polite" data-testid="live-note">
          {note}
        </p>
      )}
      {musLabels.length > 0 && (
        <p className="reading">
          Why <code>{target}</code> stays locked in the updated form: these {musLabels.length} rules cannot all hold in
          one interview: {musLabels.join("; ")}. Try any combination of answers above.
        </p>
      )}
    </div>
  );
};
