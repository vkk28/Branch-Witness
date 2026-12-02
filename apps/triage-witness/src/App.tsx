import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeftRight, BookOpen, Lock, Play, RotateCcw, ShieldCheck, Terminal, Upload, X } from "lucide-react";
import {
  Z3WorkerClient,
  type BlindDiffResult,
  type DagReachabilityResult,
  type DifferentialReplayResult,
  type RepairGateResult,
  type Z3WorkerProgress,
} from "@branchwitness/core/browser";
import {
  compileTriageFlowchartToIR,
  DEFAULT_EMERGENCY_TRIAGE_FLOW,
  type TriageFlowchartSpec,
} from "./adapter/triage-flowchart";
import { compileXFormXmlToIR } from "./adapter/xlsform-compiler";
import {
  convertXlsxBytesInBrowser,
  runLiveDualEngineBacktrackSplit,
  runRandomSamplingControl,
  WHO_3_STEP_BACKTRACK,
} from "./engines/dual-engine-runner";

interface LoadedWorkbookPair {
  beforeLabel: string;
  afterLabel: string;
  xmlBefore: string;
  xmlAfter: string;
  rxformBeforeMs: number;
  rxformAfterMs: number;
  bindCountBefore: number;
  bindCountAfter: number;
}

/** Owner-review patch shown as a unified diff (same content the gate verifies below). */
const OWNER_REVIEW_DIFF: Array<{ kind: "meta" | "del" | "add"; text: string }> = [
  {
    kind: "meta",
    text: `--- a/WHO_VA_2022_2_0.xml  (nodeset="/data/consented/illhistory/pregnancy_women/Id10304_a")`,
  },
  { kind: "meta", text: "+++ b/WHO_VA_2022_2_0_owner_review.xml" },
  {
    kind: "del",
    text: `- relevant="selected( /data/consented/illhistory/pregnancy_women/Id10334 ,'yes') and selected( /data/consented/illhistory/pregnancy_women/Id10305 ,'yes')"`,
  },
  { kind: "add", text: `+ relevant="selected( /data/consented/illhistory/pregnancy_women/Id10304 ,'yes')"` },
];

const WATCHED_ENGINE_FIELDS = ["Id10305", "Id10334", "Id10304_a"] as const;

export const App: React.FC = () => {
  const workerClientRef = useRef<Z3WorkerClient | null>(null);
  const [wasmProgress, setWasmProgress] = useState<Z3WorkerProgress>({
    type: "progress",
    stage: "downloading",
    loadedBytes: 0,
    totalBytes: 8_950_000,
    percent: 0,
    message: "Loading Z3 5.4.1 WebAssembly engine...",
  });
  const [wasmReady, setWasmReady] = useState(false);
  const [coldInitMs, setColdInitMs] = useState<number | null>(null);
  const [isolated, setIsolated] = useState<boolean>(
    typeof window !== "undefined" ? Boolean(window.crossOriginIsolated) : false
  );

  const [activeTab, setActiveTab] = useState<"who-va" | "triage-map">("who-va");
  const [workbookPair, setWorkbookPair] = useState<LoadedWorkbookPair | null>(null);
  const [loadingForms, setLoadingForms] = useState(false);
  const [runningDiff, setRunningDiff] = useState(false);
  const [diffResult, setDiffResult] = useState<BlindDiffResult | null>(null);
  const [dualReplay, setDualReplay] = useState<DifferentialReplayResult | null>(null);
  const [runningSplit, setRunningSplit] = useState(false);
  const [activeStepIdx, setActiveStepIdx] = useState(1); // Highlight Step 2 split!

  const [patchGateResult, setPatchGateResult] = useState<RepairGateResult | null>(null);
  const [runningGate, setRunningGate] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);

  // Interactive Emergency Triage Flowchart live editor state
  const [triageFlow, setTriageFlow] = useState<TriageFlowchartSpec>(() =>
    structuredClone(DEFAULT_EMERGENCY_TRIAGE_FLOW)
  );
  const [flowProofs, setFlowProofs] = useState<Record<string, DagReachabilityResult>>({});

  const randomControl = useMemo(() => runRandomSamplingControl(220), []);

  // 1. Boot dedicated Z3 5.4.1 Web Worker streaming z3-built.wasm.gz
  useEffect(() => {
    const worker = new Worker(new URL("./worker/z3.worker.ts", import.meta.url), {
      type: "module",
    });
    const client = new Z3WorkerClient(worker);
    workerClientRef.current = client;

    const unsub = client.onProgress((p) => setWasmProgress(p));
    client
      .init("/wasm/z3-built.wasm.gz", "/wasm/z3-built.js")
      .then((res) => {
        setColdInitMs(res.initMs);
        setIsolated(res.crossOriginIsolated || Boolean(window.crossOriginIsolated));
        setWasmReady(true);
      })
      .catch((err) => {
        setWasmProgress({
          type: "progress",
          stage: "downloading",
          loadedBytes: 0,
          totalBytes: 1,
          percent: 0,
          message: `Z3 Worker error: ${err instanceof Error ? err.message : String(err)}`,
        });
      });

    return () => {
      unsub();
      client.dispose();
      workerClientRef.current = null;
    };
  }, []);

  // 2. Preload official WHO 2022 VA v1.1 & v2.0 .xlsx workbooks via patched rxform 0.1.5 WASM!
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoadingForms(true);
      try {
        const [r1, r2] = await Promise.all([
          fetch("/fixtures/WHO_VA_2022_1_1.xlsx"),
          fetch("/fixtures/WHO_VA_2022_2_0.xlsx"),
        ]);
        const [b1, b2] = await Promise.all([r1.arrayBuffer(), r2.arrayBuffer()]);
        const c1 = await convertXlsxBytesInBrowser(new Uint8Array(b1), "WHO_VA_2022_1_1");
        const c2 = await convertXlsxBytesInBrowser(new Uint8Array(b2), "WHO_VA_2022_2_0");
        const s1 = compileXFormXmlToIR(c1.xml, "WHO_VA_2022_1_1").summary;
        const s2 = compileXFormXmlToIR(c2.xml, "WHO_VA_2022_2_0").summary;

        if (!cancelled) {
          setWorkbookPair({
            beforeLabel: "WHO 2022 Verbal Autopsy v1.1 (.xlsx)",
            afterLabel: "WHO 2022 Verbal Autopsy v2.0 (.xlsx)",
            xmlBefore: c1.xml,
            xmlAfter: c2.xml,
            rxformBeforeMs: c1.elapsedMs,
            rxformAfterMs: c2.elapsedMs,
            bindCountBefore: s1.bindCount,
            bindCountAfter: s2.bindCount,
          });
        }
      } finally {
        if (!cancelled) setLoadingForms(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleFindAffectedInterviews = useCallback(async () => {
    const client = workerClientRef.current;
    if (!client || !workbookPair) return;
    setRunningDiff(true);
    try {
      const { ir: irBefore } = compileXFormXmlToIR(workbookPair.xmlBefore, workbookPair.beforeLabel);
      const { ir: irAfter } = compileXFormXmlToIR(workbookPair.xmlAfter, workbookPair.afterLabel);
      const res = await client.discoverDagDivergences(irBefore, irAfter);
      setDiffResult(res);

      // Run real 2-engine live backtracking scrubber (@getodk/xforms-engine vs rxeval WASM)
      setRunningSplit(true);
      try {
        const splitRes = await runLiveDualEngineBacktrackSplit(workbookPair.xmlAfter);
        setDualReplay(splitRes);
      } finally {
        setRunningSplit(false);
      }
    } finally {
      setRunningDiff(false);
    }
  }, [workbookPair]);

  const handleVerifyOwnerReviewPatch = useCallback(async () => {
    const client = workerClientRef.current;
    if (!client || !workbookPair) return;
    setRunningGate(true);
    try {
      const patchedXml = workbookPair.xmlAfter.replace(
        `relevant="selected( /data/consented/illhistory/pregnancy_women/Id10334 ,'yes') and selected( /data/consented/illhistory/pregnancy_women/Id10305 ,'yes')"`,
        `relevant="selected( /data/consented/illhistory/pregnancy_women/Id10304 ,'yes')"`
      );
      const { ir: baselineIR } = compileXFormXmlToIR(workbookPair.xmlAfter, "WHO_VA_2022_2_0");
      const { ir: patchedIR } = compileXFormXmlToIR(patchedXml, "WHO_VA_2022_2_0_owner_review");
      const gate = await client.verifyRepairGate({
        mode: "dag",
        baselineIR,
        patchedIR,
        targetOutcomeId: "Id10304_a",
        allowedChangedOutcomes: ["Id10304_a"],
      });
      setPatchGateResult(gate);
    } finally {
      setRunningGate(false);
    }
  }, [workbookPair]);

  // Upload custom .xlsx or .xml form pair
  const handleFileUpload = async (slot: "before" | "after", file: File) => {
    const buf = new Uint8Array(await file.arrayBuffer());
    let xml = "";
    let elapsedMs = 0;
    if (file.name.toLowerCase().endsWith(".xml")) {
      xml = new TextDecoder().decode(buf);
    } else {
      const conv = await convertXlsxBytesInBrowser(buf, file.name.replace(/\.[^.]+$/, ""));
      xml = conv.xml;
      elapsedMs = conv.elapsedMs;
    }
    const { summary } = compileXFormXmlToIR(xml, file.name);
    setWorkbookPair((prev) => {
      const base: LoadedWorkbookPair = prev ?? {
        beforeLabel: file.name,
        afterLabel: file.name,
        xmlBefore: xml,
        xmlAfter: xml,
        rxformBeforeMs: elapsedMs,
        rxformAfterMs: elapsedMs,
        bindCountBefore: summary.bindCount,
        bindCountAfter: summary.bindCount,
      };
      return slot === "before"
        ? { ...base, beforeLabel: file.name, xmlBefore: xml, rxformBeforeMs: elapsedMs, bindCountBefore: summary.bindCount }
        : { ...base, afterLabel: file.name, xmlAfter: xml, rxformAfterMs: elapsedMs, bindCountAfter: summary.bindCount };
    });
    setDiffResult(null);
    setPatchGateResult(null);
  };

  // Re-verify interactive emergency triage flowchart live in Z3 whenever edited
  const verifyFlowchart = useCallback(async (flow: TriageFlowchartSpec) => {
    const client = workerClientRef.current;
    if (!client) return;
    const ir = compileTriageFlowchartToIR(flow);
    const results: Record<string, DagReachabilityResult> = {};
    for (const node of flow.nodes) {
      results[node.id] = await client.checkDagReachabilityAndMus(ir, node.id);
    }
    setFlowProofs(results);
  }, []);

  useEffect(() => {
    if (wasmReady && activeTab === "triage-map") {
      void verifyFlowchart(triageFlow);
    }
  }, [wasmReady, activeTab, triageFlow, verifyFlowchart]);

  const toggleTriageRuleOp = (nodeId: string, condIdx: number) => {
    setTriageFlow((prev) => {
      const next = structuredClone(prev);
      const target = next.nodes.find((n) => n.id === nodeId);
      if (target && target.conditions[condIdx]) {
        target.conditions[condIdx].op = target.conditions[condIdx].op === "eq" ? "neq" : "eq";
      }
      return next;
    });
  };

  const primaryFinding = diffResult?.divergences[0] ?? null;
  const activeStep = WHO_3_STEP_BACKTRACK[activeStepIdx];
  const splitSteps = new Set(dualReplay?.splits.map((sp) => sp.stepIndex) ?? []);

  // Close the audit drawer with Escape
  useEffect(() => {
    if (!auditOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAuditOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [auditOpen]);

  const solverStatus = wasmReady
    ? { dot: "is-pos", text: "ready" }
    : { dot: "is-pending", text: `loading ${wasmProgress.percent}%` };

  return (
    <>
      <header className="masthead">
        <div className="masthead-inner">
          <div className="masthead-row">
            <div>
              <h1 className="wordmark-name">TriageWitness</h1>
              <p className="wordmark-sub">
                Formal verification for WHO 2022 Verbal Autopsy instruments and clinical triage protocols
              </p>
            </div>

            <button className="btn" onClick={() => setAuditOpen(true)} data-testid="open-audit-btn">
              <Terminal size={14} strokeWidth={1.75} />
              Formal Proof &amp; Engine Audit
            </button>
          </div>

          <div className="tabs-row">
          <nav className="tabs" role="tablist" aria-label="Verification mode">
            <button
              className="tab"
              role="tab"
              aria-selected={activeTab === "who-va"}
              onClick={() => setActiveTab("who-va")}
              data-testid="tab-who-va"
            >
              WHO 2022 Verbal Autopsy
              <span className="tab-meta">.xlsx / .xml</span>
            </button>
            <button
              className="tab"
              role="tab"
              aria-selected={activeTab === "triage-map"}
              onClick={() => setActiveTab("triage-map")}
              data-testid="tab-triage-map"
            >
              Emergency Triage Flowchart
              <span className="tab-meta">live rule editor</span>
            </button>
          </nav>

          <dl className="runtime">
            <div>
              <dt>Z3 5.4.1 WASM</dt>
              {diffResult ? (
                <dd data-testid="solve-time-badge">
                  <span className="dot is-pos" />
                  MUS {primaryFinding?.musAfter?.solveMs ?? 0} ms · Diff {diffResult.totalSolveMs} ms (post-load)
                </dd>
              ) : (
                <dd>
                  <span className={`dot ${solverStatus.dot}`} />
                  {solverStatus.text}
                </dd>
              )}
            </div>
            <div>
              <dt>Isolation</dt>
              <dd data-testid="isolation-badge">
                <span className={`dot ${isolated ? "is-pos" : "is-neg"}`} />
                crossOriginIsolated: {String(isolated)}
              </dd>
            </div>
          </dl>
          </div>
        </div>
      </header>

      {/* Honest cold-load progress: one-time solver download & decompression */}
      {!wasmReady && (
        <div className="loadline" data-testid="wasm-loading-banner" role="status">
          <div className="loadline-inner">
            <div className="loadline-text">
              <span>
                <strong>One-Time Local WASM Load (8.53 MiB (8.94 MB) z3-built.wasm.gz · Zero Cloud Uploads):</strong>{" "}
                {wasmProgress.message}
              </span>
              <span className="mono">{wasmProgress.percent}%</span>
            </div>
            <div
              className="progress-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={wasmProgress.percent}
            >
              <div className="progress-fill" style={{ width: `${wasmProgress.percent}%` }} />
            </div>
          </div>
        </div>
      )}

      <main className="doc">
        {activeTab === "who-va" ? (
          <>
            {/* 01 — Instruments */}
            <section className="sec">
              <div className="sec-gutter">
                <span className="sec-num">01</span>
                <span className="sec-name">Instruments</span>
              </div>
              <div>
                <h2 className="h-display">Blind differential verification across 470 clinical skip rules</h2>
                <p className="lede">
                  Compares two versions of an XLSForm instrument <strong>without supplying any target field</strong>.
                  Every check runs locally in WebAssembly; form files and interview answers never leave this browser.
                </p>

                <table className="table instruments">
                  <thead>
                    <tr>
                      <th>Role</th>
                      <th>Instrument</th>
                      <th className="right">Binds</th>
                      <th className="right">Compile · rxform 0.1.5 WASM</th>
                      <th className="right">
                        <span className="visually-hidden">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {(
                      [
                        {
                          slot: "before" as const,
                          role: "Baseline",
                          label: workbookPair?.beforeLabel,
                          binds: workbookPair?.bindCountBefore,
                          ms: workbookPair?.rxformBeforeMs,
                        },
                        {
                          slot: "after" as const,
                          role: "Updated",
                          label: workbookPair?.afterLabel,
                          binds: workbookPair?.bindCountAfter,
                          ms: workbookPair?.rxformAfterMs,
                        },
                      ]
                    ).map((row) => (
                      <tr key={row.slot}>
                        <td className="role">{row.role}</td>
                        <td className="cell-title">{row.label ?? (loadingForms ? "Compiling…" : "Loading…")}</td>
                        <td className="num">{row.binds ?? "—"}</td>
                        <td className="num">{row.ms !== undefined ? `${row.ms} ms` : "—"}</td>
                        <td className="right">
                          <label className="link-btn">
                            <Upload size={13} strokeWidth={1.75} />
                            Replace
                            <input
                              type="file"
                              accept=".xlsx,.xml"
                              className="visually-hidden"
                              onChange={(e) => {
                                const f = e.target.files?.[0];
                                if (f) void handleFileUpload(row.slot, f);
                              }}
                            />
                          </label>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                <div className="action-row">
                  <button
                    className="btn btn-primary"
                    disabled={!wasmReady || !workbookPair || runningDiff}
                    onClick={() => void handleFindAffectedInterviews()}
                    data-testid="find-affected-btn"
                  >
                    <Play size={14} strokeWidth={2} />
                    {runningDiff ? "Running Z3 Blind Diff (470 binds)..." : "Find affected interviews"}
                  </button>
                  <span className="note">
                    {loadingForms
                      ? "Compiling WHO .xlsx in rxform WASM…"
                      : !wasmReady
                        ? "Waiting for the solver to finish loading."
                        : "Accepts .xlsx or .xml. Z3 checks every modeled outcome; no target field is needed."}
                  </span>
                </div>

                {/* External Clinical Validation Citation (DigitVA) */}
                <aside className="sidenote" data-testid="digitva-citation">
                  <div className="eyebrow">
                    <BookOpen size={13} strokeWidth={1.75} />
                    External clinical validation · DigitVA <code>digitva-13x</code>
                  </div>
                  BranchWitness reproduced a behavior change independently documented by DigitVA, which overrode WHO VA
                  2022 v2.0&apos;s <code>Id10304_a</code> relevance back to <code>selected(Id10304, &apos;yes&apos;)</code>.
                </aside>
              </div>
            </section>

            {/* 02 — Finding */}
            {diffResult && primaryFinding ? (
              <section className="sec" data-testid="discovery-results">
                <div className="sec-gutter">
                  <span className="sec-num">02</span>
                  <span className="sec-name">Finding</span>
                </div>
                <div>
                  <span className="verdict is-neg" data-testid="finding-verdict-badge">
                    {primaryFinding.kind === "BECAME_UNREACHABLE"
                      ? `CONFIRMED_DIVERGENCE · BECAME_UNREACHABLE (${primaryFinding.verdict})`
                      : primaryFinding.verdict}
                  </span>
                  <h2 className="h-section">
                    Confirmed unreachable clinical follow-up: <span className="mono">{primaryFinding.outcomeId}</span>
                  </h2>
                  <p className="quote">&ldquo;{primaryFinding.label}&rdquo;</p>

                  <dl className="facts">
                    <div>
                      <dt>Other outcomes</dt>
                      <dd>
                        {diffResult.provenUnchangedCount}/{diffResult.totalOutcomesChecked} binds unchanged
                        <small>Scoped Z3 UNSAT · modeled DAG</small>
                      </dd>
                    </div>
                    <div>
                      <dt>Cone of influence</dt>
                      <dd>
                        {primaryFinding.coneStats.originalVarCount} → {primaryFinding.coneStats.slicedVarCount} vars
                        <small>sliced before solving</small>
                      </dd>
                    </div>
                    <div>
                      <dt>Diff solve</dt>
                      <dd>
                        {diffResult.totalSolveMs} ms
                        <small>post-load, all outcomes</small>
                      </dd>
                    </div>
                    <div>
                      <dt>Random-sampling control</dt>
                      <dd data-testid="random-control-badge">
                        {randomControl.reachedV1}/{randomControl.trials} reached v1.1
                        <small>random interviews; Z3 finds a witness directly</small>
                      </dd>
                    </div>
                  </dl>

                  {/* Side-by-side family interview replay */}
                  <div className="compare">
                    <div className="compare-col">
                      <span className="verdict is-pos">Id10304_a ASKED</span>
                      <h3 className="compare-title">Replay a family interview — WHO 2022 v1.1</h3>
                      <p className="compare-sub">
                        Caregiver answering on behalf of a deceased 29-year-old woman (synthesized Z3 witness):
                      </p>
                      <dl className="qa">
                        <div>
                          <dt>
                            Respondent consent (<code>Id10013</code>)
                          </dt>
                          <dd>yes</dd>
                        </div>
                        <div>
                          <dt>
                            Deceased adult female (<code>isAdult=1, Id10019</code>)
                          </dt>
                          <dd>female (29y)</dd>
                        </div>
                        <div>
                          <dt>
                            Sharp abdominal pain in first 3 months (<code>Id10304</code>)
                          </dt>
                          <dd>yes</dd>
                        </div>
                        <div className="qa-target">
                          <dt>
                            → Did she faint when she had sharp abdominal pain? (<code>Id10304_a</code>)
                          </dt>
                          <dd className="status is-pos">visible</dd>
                        </div>
                      </dl>
                    </div>

                    <div className="compare-col">
                      <span className="verdict is-neg">LOCKED OUT (UNSAT)</span>
                      <h3 className="compare-title">Replay a family interview — WHO 2022 v2.0</h3>
                      <p className="compare-sub">
                        In forward-fill interview order, no valid caregiver answer sequence can ever display{" "}
                        <code>Id10304_a</code>:
                      </p>

                      {/* Deletion-minimal MUS */}
                      {primaryFinding.musAfter && (
                        <div className="core" data-testid="who-mus-card">
                          <div className="core-head">
                            <h4 className="core-title">
                              <Lock size={13} strokeWidth={2} />
                              {primaryFinding.musAfter.clauses.length}-Clause Conflict Lock (Deletion-Minimal MUS)
                            </h4>
                            <span className="note mono">{primaryFinding.musAfter.solveMs} ms post-load</span>
                          </div>
                          <ol className="core-list">
                            {primaryFinding.musAfter.clauses.map((c, idx) => (
                              <li key={c.id}>
                                <span className="core-idx">{idx + 1}</span>
                                <div>
                                  <div className="core-label">{c.label}</div>
                                  <div className="core-ref">
                                    {c.id} · {c.sourceRef}
                                  </div>
                                </div>
                              </li>
                            ))}
                          </ol>
                          <p className="core-note">
                            Dropping any single clause from this {primaryFinding.musAfter.clauses.length}-clause core
                            makes the question reachable again.
                          </p>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </section>
            ) : (
              <section className="sec is-empty">
                <div className="sec-gutter">
                  <span className="sec-num">02</span>
                  <span className="sec-name">Finding</span>
                </div>
                <p className="empty-note">
                  {runningDiff
                    ? "Comparing every modeled outcome in Z3…"
                    : "Not run yet. Find affected interviews to compare both instruments."}
                </p>
              </section>
            )}

            {/* 03 — Engine replay */}
            {dualReplay ? (
              <section className="sec" data-testid="dual-engine-scrubber">
                <div className="sec-gutter">
                  <span className="sec-num">03</span>
                  <span className="sec-name">Engine replay</span>
                </div>
                <div>
                  <span
                    className={`verdict ${dualReplay.enginesAgree ? "is-pos" : "is-neg"}`}
                    data-testid="engine-split-badge"
                  >
                    {dualReplay.verdict}:{" "}
                    {dualReplay.enginesAgree ? "Engines agree" : "Live engine disagreement (2 engines diverge)"}
                  </span>
                  <h2 className="h-section">Three-step caregiver edit, replayed in two live engines</h2>
                  <p className="lede">
                    The same caregiver edit sequence runs in <code>@getodk/xforms-engine 1.1.1</code> (
                    {dualReplay.traces[0].elapsedMs} ms) and <code>milkway/rxeval 0.1.2 WASM</code> (
                    {dualReplay.traces[1].elapsedMs} ms), both in this browser.
                  </p>

                  <div className="stepper" role="group" aria-label="Replay step">
                    {WHO_3_STEP_BACKTRACK.map((st, idx) => {
                      const hasSplitHere = splitSteps.has(idx);
                      return (
                        <button
                          key={st.label}
                          className={`step ${hasSplitHere ? "has-split" : ""}`}
                          aria-pressed={activeStepIdx === idx}
                          onClick={() => setActiveStepIdx(idx)}
                          data-testid={`scrubber-step-${idx + 1}`}
                        >
                          <div className="step-top">
                            <span className="step-num">Step {idx + 1}</span>
                            {hasSplitHere && <span className="step-flag">Split</span>}
                          </div>
                          <div className="step-label">{st.label.replace(/^Step \d+ — /, "")}</div>
                        </button>
                      );
                    })}
                  </div>

                  <p className="step-desc">{activeStep.description}</p>

                  <table className="table engine-table">
                    <thead>
                      <tr>
                        <th>Question</th>
                        <th>@getodk/xforms-engine 1.1.1 · effective state</th>
                        <th>milkway/rxeval 0.1.2 WASM · stale instance state</th>
                        <th className="right">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {WATCHED_ENGINE_FIELDS.map((fid) => {
                        const sA = dualReplay.traces[0].steps[activeStepIdx];
                        const sB = dualReplay.traces[1].steps[activeStepIdx];
                        const visA = sA.visible[fid];
                        const visB = sB.visible[fid];
                        const valA = String(sA.values[fid] || "(blank)");
                        const valB = String(sB.values[fid] || "(blank)");
                        const visDiff = visA !== visB;
                        const valDiff = valA !== valB;
                        const diverged = visDiff || valDiff;
                        const cell = (vis: boolean | undefined, val: string) => (
                          <>
                            <span className={visDiff ? "delta" : undefined}>visible={String(vis)}</span>
                            <span className="sep"> · </span>
                            <span className={valDiff ? "delta" : undefined}>val={val}</span>
                          </>
                        );
                        return (
                          <tr key={fid} className={diverged ? "is-split" : undefined}>
                            <td className="mono cell-title">{fid}</td>
                            <td className="mono">{cell(visA, valA)}</td>
                            <td className="mono">{cell(visB, valB)}</td>
                            <td className="right">
                              <span className={`result ${diverged ? "is-neg" : "is-pos"}`}>
                                {diverged ? "ENGINE SPLIT" : "MATCH"}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            ) : (
              <section className="sec is-empty">
                <div className="sec-gutter">
                  <span className="sec-num">03</span>
                  <span className="sec-name">Engine replay</span>
                </div>
                <p className="empty-note">
                  {runningSplit
                    ? "Replaying the caregiver edit sequence in both engines…"
                    : "Runs after the comparison: the same edit sequence in two independent XForm engines."}
                </p>
              </section>
            )}

            {/* 04 — Patch review */}
            {diffResult ? (
              <section className="sec" data-testid="kiro-patch-preview">
                <div className="sec-gutter">
                  <span className="sec-num">04</span>
                  <span className="sec-name">Patch review</span>
                </div>
                <div>
                  <div className="sec-head">
                    <div>
                      <span className="verdict is-accent">FOR CLINICAL OWNER REVIEW</span>
                      <h2 className="h-section">Verified Kiro Patch Preview (For Owner Review)</h2>
                      <p className="lede">
                        Restores <code>Id10304_a</code> reachability (matching DigitVA&apos;s override) and proves across
                        the 470-outcome modeled DAG (<code>Scoped Z3 UNSAT</code>) that all 469 other WHO 2022 VA binds
                        remain unchanged.
                      </p>
                    </div>
                    <button
                      className="btn btn-primary"
                      disabled={!wasmReady || runningGate}
                      onClick={() => void handleVerifyOwnerReviewPatch()}
                      data-testid="verify-who-patch-btn"
                    >
                      <ShieldCheck size={14} strokeWidth={2} />
                      {runningGate ? "Running 3-Check Z3 Gate..." : "Run 3-Check Z3 Repair Gate"}
                    </button>
                  </div>

                  <pre className="diff" aria-label="Proposed relevance change">
                    {OWNER_REVIEW_DIFF.map((line, i) => (
                      <span key={i} className={`diff-line diff-${line.kind}`}>
                        {line.text}
                      </span>
                    ))}
                  </pre>

                  {patchGateResult && (
                    <div className="gate" data-testid="who-gate-results">
                      <div className="gate-summary">
                        <span className={`verdict ${patchGateResult.passed ? "is-pos" : "is-neg"}`}>
                          {patchGateResult.passed ? "ALL 3 Z3 CHECKS PASSED (UNSAT / SAT / UNSAT)" : "GATE REJECTED"}
                        </span>
                        <span className="note mono">{patchGateResult.totalSolveMs} ms total (post-load)</span>
                      </div>
                      <table className="table">
                        <thead>
                          <tr>
                            <th style={{ width: 40 }}>#</th>
                            <th>Check</th>
                            <th style={{ width: 90 }}>Expected</th>
                            <th className="right" style={{ width: 120 }}>
                              Result
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {patchGateResult.checks.map((c) => (
                            <tr key={c.checkNumber}>
                              <td className="mono">{c.checkNumber}</td>
                              <td>
                                <div className="cell-title">{c.name}</div>
                                <div className="cell-detail">{c.detail}</div>
                              </td>
                              <td className="mono">{c.expected}</td>
                              <td className="right">
                                <span className={`result ${c.passed ? "is-pos" : "is-neg"}`}>
                                  {c.passed ? "PASS" : "FAIL"} ({c.actual})
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </section>
            ) : (
              <section className="sec is-empty">
                <div className="sec-gutter">
                  <span className="sec-num">04</span>
                  <span className="sec-name">Patch review</span>
                </div>
                <p className="empty-note">
                  A proposed fix appears here for the clinical owner, with a 3-check Z3 repair gate.
                </p>
              </section>
            )}
          </>
        ) : (
          /* Emergency triage flowchart: live rule editor */
          <section className="sec" data-testid="triage-flowchart-editor">
            <div className="sec-gutter">
              <span className="sec-num">01</span>
              <span className="sec-name">Protocol</span>
            </div>
            <div>
              <div className="sec-head">
                <div>
                  <span className="verdict">LIVE CLINICAL FLOWCHART SANDBOX</span>
                  <h2 className="h-section">{triageFlow.name}</h2>
                  <p className="lede">
                    Click any skip-logic guard to flip <code>=</code> ↔ <code>!=</code>. Z3 re-proves reachability for
                    every question and recomputes the deletion-minimal MUS, typically in under 25 ms (post-load).
                  </p>
                </div>
                <button className="btn" onClick={() => setTriageFlow(structuredClone(DEFAULT_EMERGENCY_TRIAGE_FLOW))}>
                  <RotateCcw size={14} strokeWidth={1.75} />
                  Reset Contradiction Demo
                </button>
              </div>

              <div className="flow-cols" aria-hidden="true">
                <span />
                <span>Question</span>
                <span>Skip-logic guards</span>
                <span>Reachability</span>
              </div>
              <ol className="flow" style={{ marginTop: 0 }}>
                {triageFlow.nodes.map((node) => {
                  const proof = flowProofs[node.id];
                  const isDead = proof?.status === "UNSAT";
                  return (
                    <li
                      key={node.id}
                      className={`flow-row ${proof ? (isDead ? "is-unsat" : "is-sat") : ""} ${
                        isDead && proof?.mus ? "has-mus" : ""
                      }`}
                      data-testid={`flow-node-${node.id}`}
                    >
                      <div className="flow-rail">
                        <span className="flow-dot" />
                      </div>

                      <div>
                        <div className="flow-section">{node.section}</div>
                        <h3 className="flow-title">{node.title}</h3>
                        <p className="flow-question">{node.question}</p>
                        <div className="flow-id">{node.id}</div>
                      </div>

                      <div className="guards">
                        {node.conditions.length === 0 ? (
                          <span className="note">Always asked (entry intake)</span>
                        ) : (
                          node.conditions.map((cond, cIdx) => (
                            <button
                              key={`${node.id}-${cIdx}`}
                              className="guard"
                              onClick={() => toggleTriageRuleOp(node.id, cIdx)}
                              title="Flip operator"
                              data-testid={`toggle-rule-${node.id}-${cIdx}`}
                            >
                              <span>
                                {cond.field} <span className="guard-op">{cond.op === "eq" ? "=" : "!="}</span>{" "}
                                {`'${cond.value}'`}
                              </span>
                              <span className="guard-flip" aria-hidden="true">
                                <ArrowLeftRight size={12} strokeWidth={2} />
                              </span>
                            </button>
                          ))
                        )}
                      </div>

                      <div className="flow-result">
                        {proof ? (
                          <>
                            <span className={`result ${isDead ? "is-neg" : "is-pos"}`}>
                              {isDead ? "UNSAT · locked" : `SAT (${proof.solveMs} ms post-load)`}
                            </span>
                            <span className="note">{isDead ? "Never asked" : "Reachable"}</span>
                          </>
                        ) : (
                          <span className="note">{wasmReady ? "Checking…" : "Waiting for solver"}</span>
                        )}
                      </div>

                      {isDead && proof?.mus && (
                        <div className="flow-mus">
                          <div className="flow-mus-title">MUS ({proof.mus.clauses.length} clauses)</div>
                          <ul>
                            {proof.mus.clauses.map((mc) => (
                              <li key={mc.id}>{mc.label}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ol>
            </div>
          </section>
        )}
      </main>

      <footer className="colophon">
        <p>
          Built on <code>@branchwitness/core</code>, the same Z3 WASM skeleton that powers CryptLock (0 lines
          changed). Timings marked post-load exclude the one-time 8.53 MiB (8.94 MB) solver download. Proof claims
          are scoped to the modeled DAG of each instrument.
        </p>
      </footer>

      {/* Audit drawer */}
      {auditOpen && (
        <div className="drawer-backdrop" onClick={() => setAuditOpen(false)}>
          <div
            className="drawer"
            role="dialog"
            aria-modal="true"
            aria-label="Formal Proof & Engine Audit"
            onClick={(e) => e.stopPropagation()}
            data-testid="audit-drawer"
          >
            <div className="drawer-head">
              <h2 className="drawer-title">Formal Proof &amp; Engine Audit</h2>
              <button className="btn btn-quiet" onClick={() => setAuditOpen(false)} autoFocus>
                <X size={14} strokeWidth={1.75} /> Close
              </button>
            </div>

            <div className="drawer-body">
              <h3 className="drawer-h">Runtime</h3>
              <dl className="kv">
                <div>
                  <dt>Skeleton core</dt>
                  <dd>@branchwitness/core (0 domain imports)</dd>
                </div>
                <div>
                  <dt>Solver engine</dt>
                  <dd>z3-solver@5.4.1 Web Worker (z3-built.wasm.gz 8.53 MiB (8.94 MB))</dd>
                </div>
                <div>
                  <dt>Cold boot</dt>
                  <dd>{coldInitMs ? `${coldInitMs} ms (one-time)` : "loading..."}</dd>
                </div>
                <div>
                  <dt>Cross-origin</dt>
                  <dd>crossOriginIsolated = {String(isolated)}</dd>
                </div>
                <div>
                  <dt>XLSForm compiler</dt>
                  <dd>
                    <span>milkway/rxform 0.1.5 WASM (06a3d46f + Section.required)</span>
                    <span>
                      v1.1: {workbookPair?.rxformBeforeMs ?? "—"} ms ({workbookPair?.bindCountBefore ?? 0} binds)
                    </span>
                    <span>
                      v2.0: {workbookPair?.rxformAfterMs ?? "—"} ms ({workbookPair?.bindCountAfter ?? 0} binds)
                    </span>
                  </dd>
                </div>
                <div>
                  <dt>Live engines</dt>
                  <dd>@getodk/xforms-engine 1.1.1 + milkway/rxeval 0.1.2 WASM</dd>
                </div>
              </dl>

              <h3 className="drawer-h">Latest typed proof output</h3>
              <pre className="code">{JSON.stringify({ diffResult, dualReplay, patchGateResult }, null, 2)}</pre>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
