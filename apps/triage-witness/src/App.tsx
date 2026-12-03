import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  BookOpen,
  Boxes,
  Download,
  ExternalLink,
  GitCompare,
  Lock,
  Play,
  RotateCcw,
  ScanSearch,
  ShieldCheck,
  Terminal,
  Upload,
  Wand2,
  X,
} from "lucide-react";
import {
  E,
  extractExprVars,
  synthesizeVerifiedRepairs,
  Z3WorkerClient,
  type BlindDiffResult,
  type DagReachabilityResult,
  type DagReachabilityScanResult,
  type DifferentialReplayResult,
  type DivergenceFinding,
  type RepairGateResult,
  type RepairSynthesisResult,
  type ScalarValue,
  type StateWorkflowIR,
  type VerifiedRepairCandidate,
  type Z3WorkerProgress,
} from "@branchwitness/core/browser";
import {
  buildVerifiedPatchedXlsx,
  createXFormAdapter,
  TriageFlowchartAdapter,
  xformReplayVerifier,
  type XFormArtifact,
} from "@branchwitness/adapter-xform";
import { LiveInterview } from "./components/LiveInterview";
import { RepairCandidates, type XlsxDownloadState } from "./components/RepairCandidates";
import { buildVerificationReport, sha256Hex } from "./report/markdown-report";

const ExplorerDrawer = lazy(() => import("./components/ExplorerDrawer"));
import {
  compileTriageFlowchartToIR,
  DEFAULT_EMERGENCY_TRIAGE_FLOW,
  type TriageFlowchartSpec,
} from "./adapter/triage-flowchart";
import { compileXFormXmlToIR, parseXFormXml, type ParsedXFormSummary } from "./adapter/xlsform-compiler";
import {
  convertXlsxBytesInBrowser,
  replayWitnessInEngines,
  runLiveDualEngineBacktrackSplit,
  runRandomSamplingControl,
  WHO_3_STEP_BACKTRACK,
  type WitnessEngineReplay,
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
  /** SHA-256 and size of the uploaded / fixture file bytes (.xlsx or .xml). */
  beforeSha256: string;
  afterSha256: string;
  beforeBytes: number;
  afterBytes: number;
  /** Original workbook bytes when the form came from an .xlsx (for the patched .xlsx download). */
  beforeXlsx?: Uint8Array;
  afterXlsx?: Uint8Array;
  beforeFileName?: string;
  afterFileName?: string;
}

/** Single-form scan: which questions can never be asked, with the XForm kept for repair synthesis. */
interface ScanRun {
  form: string;
  xml: string;
  result: DagReachabilityScanResult;
  /** The scanned .xlsx workbook, when the form is one (enables the verified patched .xlsx download). */
  xlsx?: { bytes: Uint8Array; fileName: string };
}


const XFORM_ADAPTER = createXFormAdapter(replayWitnessInEngines);
const XFORM_REPLAY = xformReplayVerifier(replayWitnessInEngines);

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

const TARGET_ID = "Id10304_a";

/** Same one-line relevance change as OWNER_REVIEW_DIFF, applied to the v2.0 XForm text. */
function buildOwnerReviewPatchXml(xmlAfter: string): string {
  return xmlAfter.replace(
    `relevant="selected( /data/consented/illhistory/pregnancy_women/Id10334 ,'yes') and selected( /data/consented/illhistory/pregnancy_women/Id10305 ,'yes')"`,
    `relevant="selected( /data/consented/illhistory/pregnancy_women/Id10304 ,'yes')"`
  );
}

/** WHO's published fix for SwissTPH/WHO-VA#94 (byte-identical copy of the upstream workbook). */
const WHO_FIX = {
  sha: "3eb71a0cac7eb17ea571cf1b5b428d3b53b194b8",
  short: "3eb71a0",
  date: "13 Nov 2026",
  fixtureUrl: "/fixtures/WHO_VA_2022_2_0_fix_3eb71a0.xlsx",
  label: "WHO 2022 VA v2.0 + WHO fix 3eb71a0 (.xlsx)",
  commitUrl: "https://github.com/SwissTPH/WHO-VA/commit/3eb71a0cac7eb17ea571cf1b5b428d3b53b194b8",
  issueUrl: "https://github.com/SwissTPH/WHO-VA/issues/94",
};

interface CompiledForm {
  label: string;
  xml: string;
  rxformMs: number;
  bindCount: number;
  xlsx?: { bytes: Uint8Array; fileName: string };
}

interface WhoFixComparison {
  fromRelease: BlindDiffResult;
  fromKiroPatch: BlindDiffResult;
  /** Whether Kiro's patch and WHO's fix use byte-identical `relevant` text for the target. */
  targetExpressionMatches: boolean;
  /** Minimized witness for the target in WHO's fixed form (complete, unlike a diff witness). */
  targetWitness: DagReachabilityResult;
  totalMs: number;
}

/** Reads an uploaded .xml as text, or converts an .xlsx with rxform WASM in the browser. */
async function readFormFile(
  file: File
): Promise<{ xml: string; elapsedMs: number; sha256: string; bytes: number; xlsx?: Uint8Array }> {
  const buf = new Uint8Array(await file.arrayBuffer());
  const sha256 = await sha256Hex(buf);
  if (file.name.toLowerCase().endsWith(".xml")) {
    return { xml: new TextDecoder().decode(buf), elapsedMs: 0, sha256, bytes: buf.byteLength };
  }
  const conv = await convertXlsxBytesInBrowser(buf, file.name.replace(/\.[^.]+$/, ""));
  return { xml: conv.xml, elapsedMs: conv.elapsedMs, sha256, bytes: buf.byteLength, xlsx: buf };
}

/** Variables referenced by the given clauses (minus internal relevance flags), for the live interview. */
function varsOfClauses(ir: StateWorkflowIR, clauseIds: string[]): string[] {
  const ids = new Set(clauseIds);
  const out = new Set<string>();
  for (const c of ir.clauses) {
    if (!ids.has(c.id)) continue;
    for (const v of extractExprVars(c.expr)) if (!v.startsWith("rel__")) out.add(v);
  }
  return [...out];
}

function downloadText(filename: string, text: string | Uint8Array, mime: string) {
  const url = URL.createObjectURL(new Blob([text as BlobPart], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Short field name -> English question label, from the XForm's itext. */
function labelsByShortName(summary: ParsedXFormSummary): Record<string, string> {
  const out: Record<string, string> = {};
  for (const b of summary.binds) {
    if (b.label && !out[b.shortName]) out[b.shortName] = b.label;
  }
  return out;
}

const RELEASE_LABELS = {
  before: "WHO 2022 Verbal Autopsy v1.1 (.xlsx)",
  after: "WHO 2022 Verbal Autopsy v2.0 (.xlsx)",
};

/** The `relevant` attribute of a question's bind, by short field name. */
function relevanceOf(xml: string, shortName: string): string | undefined {
  return parseXFormXml(xml).binds.find((b) => b.shortName === shortName)?.relevant;
}

/** Plain-language reading of "v2.0 release -> WHO fix", derived only from the diff result. */
function readWhoFix(diff: BlindDiffResult): string {
  const target = diff.divergences.find((d) => d.outcomeId === TARGET_ID);
  const others = diff.divergences.filter((d) => d.outcomeId !== TARGET_ID).map((d) => d.outcomeId);
  const parts: string[] = [];
  if (target?.kind === "BECAME_REACHABLE") {
    parts.push(`WHO's fix makes ${TARGET_ID} reachable again, which is what issue #94 asked for.`);
  } else if (!target) {
    parts.push(`WHO's fix does not change ${TARGET_ID}.`);
  } else {
    parts.push(`WHO's fix changes ${TARGET_ID} (${target.kind}).`);
  }
  if (others.length > 0) {
    parts.push(
      `The same commit also changes when ${others.join(", ")} ${others.length === 1 ? "is" : "are"} asked. BranchWitness can't judge intent; it flags the change so a reviewer can confirm it.`
    );
  } else {
    parts.push("Nothing else changes.");
  }
  parts.push(`${diff.provenUnchangedCount} of ${diff.totalOutcomesChecked} outcomes are proven unchanged.`);
  return parts.join(" ");
}

/** Plain-language reading of "Kiro's patch -> WHO fix". */
function readKiroVsWhoFix(diff: BlindDiffResult, sameExpression: boolean): string {
  if (diff.divergences.some((d) => d.outcomeId === TARGET_ID)) {
    return `Kiro's patch and WHO's fix treat ${TARGET_ID} differently in at least one modeled interview.`;
  }
  const others = diff.divergences.filter((d) => d.outcomeId !== TARGET_ID).map((d) => d.outcomeId);
  const head =
    `Kiro's patch and WHO's fix agree on ${TARGET_ID} in every modeled interview (Scoped Z3 UNSAT)` +
    (sameExpression ? ", and both use the same relevance expression." : ", though their relevance expressions are written differently.");
  return others.length === 0
    ? `${head} No other outcome differs.`
    : `${head} They differ only on ${others.join(", ")}, which WHO also changed and the patch left as it was.`;
}

function describeChange(d: DivergenceFinding): string {
  if (d.kind === "BECAME_REACHABLE") return "can be asked again";
  if (d.kind === "BECAME_UNREACHABLE") return "can no longer be asked";
  return d.beforeValue && !d.afterValue
    ? "asked under different conditions (example: asked before, not after)"
    : !d.beforeValue && d.afterValue
      ? "asked under different conditions (example: asked after, not before)"
      : "asked under different conditions";
}

/** A witness as "question = answer" rows; labels are optional English question text. */
const WitnessRows: React.FC<{
  inputs: Record<string, ScalarValue>;
  labels: Record<string, string>;
}> = ({ inputs, labels }) => (
  <>
    {Object.entries(inputs).map(([name, value]) => {
      const label = labels[name];
      return (
        <div key={name}>
          <dt>
            {label ?? <code>{name}</code>}
            {label && !label.includes(`(${name})`) && (
              <>
                {" "}
                <code>{name}</code>
              </>
            )}
          </dt>
          <dd>{String(value)}</dd>
        </div>
      );
    })}
  </>
);

/** One line per engine: did the replayed witness show the target, and were any answers discarded? */
const EngineReplayLine: React.FC<{ replays: WitnessEngineReplay[] | null; expectVisible: boolean; target: string }> = ({
  replays,
  expectVisible,
  target,
}) => {
  if (!replays) return <p className="replay-line note">Replaying these answers in both real engines…</p>;
  return (
    <ul className="replay-list">
      {replays.map((r) => {
        const agrees = r.targetVisible === expectVisible && r.hiddenAnswered.length === 0;
        return (
          <li key={r.engineLabel}>
            <span className={`result ${r.targetVisible ? "is-pos" : "is-neg"}`}>
              {r.targetVisible ? `${target} shown` : `${target} hidden`}
            </span>
            <span className="note">
              {r.engineLabel} ·{" "}
              {agrees ? "agrees with Z3" : <strong className="result is-neg">disagrees with Z3</strong>} ·{" "}
              {r.hiddenAnswered.length === 0 ? "every answer stays relevant" : `discards ${r.hiddenAnswered.join(", ")}`}
              {r.skipped.length > 0 ? ` · not in form: ${r.skipped.join(", ")}` : ""} · {r.elapsedMs} ms
            </span>
          </li>
        );
      })}
    </ul>
  );
};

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

  const [activeTab, setActiveTab] = useState<"who-va" | "single-form" | "triage-map">("who-va");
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
  const [explorerOpen, setExplorerOpen] = useState(false);

  // Zero-click: the bundled WHO pair is compared automatically once, after both WASM loads finish.
  const autoRanRef = useRef(false);
  const diffRunningRef = useRef(false);
  const [interviewFields, setInterviewFields] = useState<string[]>([]);
  const [livePreset, setLivePreset] = useState<Record<string, ScalarValue>>({});

  // MUS-guided candidate patches (single-form scan and flowchart editor)
  const [scanRepairs, setScanRepairs] = useState<Record<string, RepairSynthesisResult<XFormArtifact>>>({});
  const [flowRepairs, setFlowRepairs] = useState<Record<string, RepairSynthesisResult<TriageFlowchartSpec>>>({});
  const [repairRunning, setRepairRunning] = useState<string | null>(null);
  const [repairError, setRepairError] = useState<string | null>(null);
  const [xlsxDownloads, setXlsxDownloads] = useState<Record<string, XlsxDownloadState>>({});

  // Real Z3 witness for the finding, replayed in both engines on v1.1 and v2.0
  const [fieldLabels, setFieldLabels] = useState<Record<string, string>>({});
  const [witnessReplay, setWitnessReplay] = useState<{
    before: WitnessEngineReplay[] | null;
    after: WitnessEngineReplay[] | null;
    error?: string;
  } | null>(null);

  // WHO's published fix (3eb71a0), loaded on demand
  const [whoFixForm, setWhoFixForm] = useState<CompiledForm | null>(null);
  const [whoFixComparison, setWhoFixComparison] = useState<WhoFixComparison | null>(null);
  const [runningWhoFix, setRunningWhoFix] = useState(false);
  const [whoFixError, setWhoFixError] = useState<string | null>(null);

  // Single-form scan (no baseline)
  const [scanSource, setScanSource] = useState<"before" | "after" | "who-fix" | "upload">("after");
  const [scanUpload, setScanUpload] = useState<CompiledForm | null>(null);
  const [scanResult, setScanResult] = useState<ScanRun | null>(null);
  const [scanProgress, setScanProgress] = useState<{ done: number; total: number } | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanLabels, setScanLabels] = useState<Record<string, string>>({});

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
        const [h1, h2] = await Promise.all([sha256Hex(new Uint8Array(b1)), sha256Hex(new Uint8Array(b2))]);
        const c1 = await convertXlsxBytesInBrowser(new Uint8Array(b1), "WHO_VA_2022_1_1");
        const c2 = await convertXlsxBytesInBrowser(new Uint8Array(b2), "WHO_VA_2022_2_0");
        const s1 = compileXFormXmlToIR(c1.xml, "WHO_VA_2022_1_1").summary;
        const s2 = compileXFormXmlToIR(c2.xml, "WHO_VA_2022_2_0").summary;

        if (!cancelled) {
          setWorkbookPair({
            beforeLabel: RELEASE_LABELS.before,
            afterLabel: RELEASE_LABELS.after,
            xmlBefore: c1.xml,
            xmlAfter: c2.xml,
            rxformBeforeMs: c1.elapsedMs,
            rxformAfterMs: c2.elapsedMs,
            bindCountBefore: s1.bindCount,
            bindCountAfter: s2.bindCount,
            beforeSha256: h1,
            afterSha256: h2,
            beforeBytes: b1.byteLength,
            afterBytes: b2.byteLength,
            beforeXlsx: new Uint8Array(b1),
            afterXlsx: new Uint8Array(b2),
            beforeFileName: "WHO_VA_2022_1_1.xlsx",
            afterFileName: "WHO_VA_2022_2_0.xlsx",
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
    if (!client || !workbookPair || diffRunningRef.current) return;
    diffRunningRef.current = true;
    setRunningDiff(true);
    setWitnessReplay(null);
    try {
      const before = compileXFormXmlToIR(workbookPair.xmlBefore, workbookPair.beforeLabel);
      const after = compileXFormXmlToIR(workbookPair.xmlAfter, workbookPair.afterLabel);
      setFieldLabels({ ...labelsByShortName(before.summary), ...labelsByShortName(after.summary) });
      const res = await client.discoverDagDivergences(before.ir, after.ir);
      setDiffResult(res);
      // Live mini-interview: the target's witness plus, for every question in the MUS, the answers
      // Z3 needs to show that question in the updated form (so each conflicting rule can be toggled).
      const top = res.divergences[0];
      let conflict: Record<string, ScalarValue> = {};
      let fields: string[] = [];
      if (top) {
        const byId = new Map(after.ir.outcomes.map((o) => [o.id, o]));
        const musQuestions = varsOfClauses(after.ir, top.musAfter?.clauseIds ?? []).filter((v) => byId.has(v));
        if (musQuestions.length > 0) {
          // One Z3 query: an updated-form interview in which every question of the MUS is visible at once.
          const jointIR: StateWorkflowIR = {
            ...after.ir,
            outcomes: [
              ...after.ir.outcomes,
              {
                id: "__all_mus_questions_visible",
                varName: byId.get(musQuestions[0])!.varName,
                reachExpr: E.and(...musQuestions.map((q) => E.eq(E.var(byId.get(q)!.varName), E.bool(true)))),
              },
            ],
          };
          const joint = await client.checkDagReachabilityAndMus(jointIR, "__all_mus_questions_visible");
          conflict = joint.minimizedInputs ?? {};
        }
        fields = [...new Set([...Object.keys(top.witnessInputs), ...Object.keys(conflict), ...musQuestions])];
      }
      setLivePreset(conflict);
      setInterviewFields(fields);

      // Run real 2-engine live backtracking scrubber (@getodk/xforms-engine vs rxeval WASM)
      setRunningSplit(true);
      try {
        const splitRes = await runLiveDualEngineBacktrackSplit(workbookPair.xmlAfter);
        setDualReplay(splitRes);
      } finally {
        setRunningSplit(false);
      }

      // Replay Z3's own witness for the first finding in both real engines, on both versions
      const finding = res.divergences[0];
      if (finding) {
        setWitnessReplay({ before: null, after: null });
        try {
          const [replayBefore, replayAfter] = await Promise.all([
            replayWitnessInEngines(workbookPair.xmlBefore, finding.witnessInputs, finding.outcomeId),
            replayWitnessInEngines(workbookPair.xmlAfter, finding.witnessInputs, finding.outcomeId),
          ]);
          setWitnessReplay({ before: replayBefore, after: replayAfter });
        } catch (err) {
          setWitnessReplay({ before: null, after: null, error: err instanceof Error ? err.message : String(err) });
        }
      }
    } finally {
      diffRunningRef.current = false;
      setRunningDiff(false);
    }
  }, [workbookPair]);

  /** Fetches and compiles WHO's fixed workbook once (rxform WASM, in the browser). */
  const loadWhoFixForm = useCallback(async (): Promise<CompiledForm> => {
    if (whoFixForm) return whoFixForm;
    const resp = await fetch(WHO_FIX.fixtureUrl);
    if (!resp.ok) throw new Error(`Could not load ${WHO_FIX.fixtureUrl} (${resp.status})`);
    const fixBytes = new Uint8Array(await resp.arrayBuffer());
    const conv = await convertXlsxBytesInBrowser(fixBytes, "WHO_VA_2022_2_0_fix_3eb71a0");
    const form: CompiledForm = {
      label: WHO_FIX.label,
      xml: conv.xml,
      rxformMs: conv.elapsedMs,
      bindCount: compileXFormXmlToIR(conv.xml, "WHO_VA_2022_2_0_fix_3eb71a0").summary.bindCount,
      xlsx: { bytes: fixBytes, fileName: "WHO_VA_2022_2_0_fix_3eb71a0.xlsx" },
    };
    setWhoFixForm(form);
    return form;
  }, [whoFixForm]);

  const handleCompareWithWhoFix = useCallback(async () => {
    const client = workerClientRef.current;
    if (!client || !workbookPair) return;
    setRunningWhoFix(true);
    setWhoFixError(null);
    try {
      const t0 = performance.now();
      const fix = await loadWhoFixForm();
      const fixCompiled = compileXFormXmlToIR(fix.xml, "WHO_VA_2022_2_0_fix_3eb71a0");
      const { ir: releaseIR } = compileXFormXmlToIR(workbookPair.xmlAfter, "WHO_VA_2022_2_0");
      const { ir: kiroIR } = compileXFormXmlToIR(
        buildOwnerReviewPatchXml(workbookPair.xmlAfter),
        "WHO_VA_2022_2_0_owner_review"
      );
      setFieldLabels((prev) => ({ ...labelsByShortName(fixCompiled.summary), ...prev }));
      const fromRelease = await client.discoverDagDivergences(releaseIR, fixCompiled.ir);
      const fromKiroPatch = await client.discoverDagDivergences(kiroIR, fixCompiled.ir);
      const targetWitness = await client.checkDagReachabilityAndMus(fixCompiled.ir, TARGET_ID);
      const kiroRel = relevanceOf(buildOwnerReviewPatchXml(workbookPair.xmlAfter), TARGET_ID);
      setWhoFixComparison({
        fromRelease,
        fromKiroPatch,
        targetExpressionMatches: kiroRel !== undefined && kiroRel === relevanceOf(fix.xml, TARGET_ID),
        targetWitness,
        totalMs: +(performance.now() - t0).toFixed(1),
      });
    } catch (err) {
      setWhoFixError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningWhoFix(false);
    }
  }, [workbookPair, loadWhoFixForm]);

  const handleScanForm = useCallback(async () => {
    const client = workerClientRef.current;
    if (!client || !workbookPair) return;
    setScanError(null);
    setScanResult(null);
    setScanProgress({ done: 0, total: 0 });
    try {
      let form: { label: string; xml: string; xlsx?: { bytes: Uint8Array; fileName: string } };
      const pairXlsx = (bytes: Uint8Array | undefined, fileName: string | undefined) =>
        bytes && fileName ? { bytes, fileName } : undefined;
      if (scanSource === "before")
        form = { label: workbookPair.beforeLabel, xml: workbookPair.xmlBefore, xlsx: pairXlsx(workbookPair.beforeXlsx, workbookPair.beforeFileName) };
      else if (scanSource === "after")
        form = { label: workbookPair.afterLabel, xml: workbookPair.xmlAfter, xlsx: pairXlsx(workbookPair.afterXlsx, workbookPair.afterFileName) };
      else if (scanSource === "who-fix") form = await loadWhoFixForm();
      else if (scanUpload) form = scanUpload;
      else throw new Error("Choose a .xlsx or .xml file to check first.");

      const compiled = compileXFormXmlToIR(form.xml, form.label);
      setScanLabels(labelsByShortName(compiled.summary));
      const result = await client.scanDagReachability(compiled.ir, {
        onProgress: (done, total) => setScanProgress({ done, total }),
      });
      setScanResult({ form: form.label, xml: form.xml, result, xlsx: form.xlsx });
      setScanRepairs({});
      setXlsxDownloads({});
    } catch (err) {
      setScanError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanProgress(null);
    }
  }, [workbookPair, scanSource, scanUpload, loadWhoFixForm]);

  const handleVerifyOwnerReviewPatch = useCallback(async () => {
    const client = workerClientRef.current;
    if (!client || !workbookPair) return;
    setRunningGate(true);
    try {
      const patchedXml = buildOwnerReviewPatchXml(workbookPair.xmlAfter);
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

  // Zero-click on cold boot: once Z3 WASM and the bundled WHO .xlsx pair are ready, run the blind
  // diff, both engine replays, and the owner-review repair gate so Sections 02-04 are populated.
  useEffect(() => {
    if (!wasmReady || !workbookPair || autoRanRef.current) return;
    if (workbookPair.beforeLabel !== RELEASE_LABELS.before || workbookPair.afterLabel !== RELEASE_LABELS.after) return;
    autoRanRef.current = true;
    void (async () => {
      await handleFindAffectedInterviews();
      await handleVerifyOwnerReviewPatch();
    })();
  }, [wasmReady, workbookPair, handleFindAffectedInterviews, handleVerifyOwnerReviewPatch]);

  /** MUS-guided single-clause relaxations for one unreachable question in the scanned form. */
  const handleSynthesizeScanRepair = useCallback(
    async (outcomeId: string) => {
      const client = workerClientRef.current;
      if (!client || !scanResult) return;
      setRepairRunning(outcomeId);
      setRepairError(null);
      try {
        const result = await synthesizeVerifiedRepairs({
          backend: client,
          adapter: XFORM_ADAPTER,
          artifact: { id: scanResult.form, xml: scanResult.xml },
          targetOutcomeId: outcomeId,
          replayCandidate: XFORM_REPLAY,
        });
        setScanRepairs((prev) => ({ ...prev, [outcomeId]: result }));
      } catch (err) {
        setRepairError(err instanceof Error ? err.message : String(err));
      } finally {
        setRepairRunning(null);
      }
    },
    [scanResult]
  );

  /**
   * "Download Patched .xlsx (For Owner Review)": rewrites only the edited question's relevant cell in
   * the scanned workbook, compiles the new bytes with rxform WASM, re-runs the 3-check gate against
   * the original workbook's IR, and replays the Check 2 witness in @getodk/xforms-engine and rxeval.
   * The file is offered only when every check passes, so the download is the verified artifact.
   */
  const handleDownloadPatchedXlsx = useCallback(
    async (outcomeId: string, c: VerifiedRepairCandidate<XFormArtifact>) => {
      const client = workerClientRef.current;
      const patch = c.artifact?.patch;
      if (!client || !scanResult?.xlsx || !patch) return;
      const key = `${outcomeId}::${c.id}`;
      const { bytes, fileName } = scanResult.xlsx;
      const outName = `${fileName.replace(/\.xlsx$/i, "")}_owner_review.xlsx`;
      setXlsxDownloads((prev) => ({ ...prev, [key]: { status: "running", checks: [] } }));
      try {
        const res = await buildVerifiedPatchedXlsx({
          xlsx: bytes,
          fileName,
          patch,
          targetOutcomeId: outcomeId,
          allowedChangedOutcomes: c.allowedChangedOutcomes,
          convert: async (b, name) => (await convertXlsxBytesInBrowser(b, name)).xml,
          verifyRepairGate: (input) => client.verifyRepairGate(input),
          replay: replayWitnessInEngines,
        });
        setXlsxDownloads((prev) => ({
          ...prev,
          [key]: { status: res.ok ? "ok" : "failed", checks: res.checks, cell: res.edit?.cell, fileName: res.ok ? outName : undefined },
        }));
        if (res.ok && res.bytes) {
          downloadText(outName, res.bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        }
      } catch (err) {
        setXlsxDownloads((prev) => ({
          ...prev,
          [key]: { status: "failed", checks: [], error: err instanceof Error ? err.message : String(err) },
        }));
      }
    },
    [scanResult]
  );

  /** Same synthesis for a locked node in the live triage flowchart (replayed in the flowchart interpreter). */
  const handleSynthesizeFlowRepair = useCallback(
    async (nodeId: string) => {
      const client = workerClientRef.current;
      if (!client) return;
      setRepairRunning(nodeId);
      setRepairError(null);
      try {
        const result = await synthesizeVerifiedRepairs({
          backend: client,
          adapter: TriageFlowchartAdapter,
          artifact: triageFlow,
          targetOutcomeId: nodeId,
        });
        setFlowRepairs((prev) => ({ ...prev, [nodeId]: result }));
      } catch (err) {
        setRepairError(err instanceof Error ? err.message : String(err));
      } finally {
        setRepairRunning(null);
      }
    },
    [triageFlow]
  );

  const applyFlowRepair = (c: VerifiedRepairCandidate<TriageFlowchartSpec>) => {
    if (!c.artifact) return;
    setTriageFlow(structuredClone(c.artifact));
    setFlowRepairs({});
  };

  const handleExportReport = async () => {
    if (!workbookPair || !diffResult) return;
    const md = buildVerificationReport({
      generatedAt: new Date().toISOString(),
      z3Version: "5.4.1",
      appUrl: window.location.origin,
      forms: [
        {
          role: "Baseline",
          label: workbookPair.beforeLabel,
          sha256: workbookPair.beforeSha256,
          bytes: workbookPair.beforeBytes,
          binds: workbookPair.bindCountBefore,
          rxformMs: workbookPair.rxformBeforeMs,
        },
        {
          role: "Updated",
          label: workbookPair.afterLabel,
          sha256: workbookPair.afterSha256,
          bytes: workbookPair.afterBytes,
          binds: workbookPair.bindCountAfter,
          rxformMs: workbookPair.rxformAfterMs,
        },
      ],
      diff: diffResult,
      labels: fieldLabels,
      witnessReplay: witnessReplay ? { before: witnessReplay.before, after: witnessReplay.after } : null,
      dualReplay,
      ownerReviewDiff: isWhoReleasePair ? OWNER_REVIEW_DIFF : undefined,
      ownerReviewGate: isWhoReleasePair ? patchGateResult : undefined,
      synthesizedRepairs: Object.entries(scanRepairs).map(([outcomeId, result]) => ({ outcomeId, result })),
    });
    const stamp = new Date().toISOString().slice(0, 10);
    downloadText(`branchwitness-verification-report-${stamp}.md`, md, "text/markdown;charset=utf-8");
  };

  // Single-form upload for the "Check one form" tab
  const handleScanUpload = async (file: File) => {
    setScanError(null);
    try {
      const { xml, elapsedMs, xlsx } = await readFormFile(file);
      const { summary } = compileXFormXmlToIR(xml, file.name);
      setScanUpload({
        label: file.name,
        xml,
        rxformMs: elapsedMs,
        bindCount: summary.bindCount,
        xlsx: xlsx ? { bytes: xlsx, fileName: file.name } : undefined,
      });
      setScanRepairs({});
      setScanSource("upload");
      setScanResult(null);
    } catch (err) {
      setScanError(`Could not read ${file.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // Upload custom .xlsx or .xml form pair
  const handleFileUpload = async (slot: "before" | "after", file: File) => {
    const { xml, elapsedMs, sha256, bytes, xlsx } = await readFormFile(file);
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
        beforeSha256: sha256,
        afterSha256: sha256,
        beforeBytes: bytes,
        afterBytes: bytes,
      };
      return slot === "before"
        ? {
            ...base,
            beforeLabel: file.name,
            xmlBefore: xml,
            rxformBeforeMs: elapsedMs,
            bindCountBefore: summary.bindCount,
            beforeSha256: sha256,
            beforeBytes: bytes,
            beforeXlsx: xlsx,
            beforeFileName: file.name,
          }
        : {
            ...base,
            afterLabel: file.name,
            xmlAfter: xml,
            rxformAfterMs: elapsedMs,
            bindCountAfter: summary.bindCount,
            afterSha256: sha256,
            afterBytes: bytes,
            afterXlsx: xlsx,
            afterFileName: file.name,
          };
    });
    setDiffResult(null);
    setPatchGateResult(null);
    setDualReplay(null);
    setWitnessReplay(null);
    setWhoFixComparison(null);
    setInterviewFields([]);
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

  // Candidate patches are tied to the exact flowchart they were computed for.
  useEffect(() => {
    setFlowRepairs({});
  }, [triageFlow]);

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
  const witnessEntries = Object.keys(primaryFinding?.witnessInputs ?? {});
  const isWhoReleasePair =
    workbookPair?.beforeLabel === RELEASE_LABELS.before && workbookPair?.afterLabel === RELEASE_LABELS.after;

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

            <div className="masthead-actions">
              <button
                className="btn sister-link"
                onClick={() => setExplorerOpen(true)}
                title="Open the 3-Domain Skeleton Explorer: three adapters, one StateWorkflowIR, one unchanged core"
                data-testid="open-skeleton-explorer"
              >
                <span className="sister-core">@branchwitness/core</span>
                <Boxes size={13} strokeWidth={1.75} />
                <span>3 domains</span>
              </button>
              <a
                className="btn sister-link"
                href="https://branchwitness-crypt-lock.vercel.app"
                target="_blank"
                rel="noreferrer"
                title="Open sister app CryptLock — powered by the same @branchwitness/core Z3 WASM skeleton"
                data-testid="sister-app-link"
              >
                <span className="sister-core">@branchwitness/core</span>
                <span>CryptLock</span>
                <ExternalLink size={12} strokeWidth={1.75} />
              </a>
              <button className="btn" onClick={() => setAuditOpen(true)} data-testid="open-audit-btn">
                <Terminal size={14} strokeWidth={1.75} />
                Formal Proof &amp; Engine Audit
              </button>
            </div>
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
              Compare two versions
            </button>
            <button
              className="tab"
              role="tab"
              aria-selected={activeTab === "single-form"}
              onClick={() => setActiveTab("single-form")}
              data-testid="tab-single-form"
            >
              Check one form
            </button>
            <button
              className="tab"
              role="tab"
              aria-selected={activeTab === "triage-map"}
              onClick={() => setActiveTab("triage-map")}
              data-testid="tab-triage-map"
            >
              Triage flowchart editor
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
                    {runningDiff ? "Running Z3 Blind Diff (470 binds)..." : diffResult ? "Re-run comparison" : "Find affected interviews"}
                  </button>
                  <button
                    className="btn"
                    disabled={!diffResult || runningDiff}
                    onClick={() => void handleExportReport()}
                    data-testid="export-report-btn"
                    title="PR-ready summary: file SHA-256, Z3 scope, MUS clauses, engine replays, owner-review diff"
                  >
                    <Download size={14} strokeWidth={1.75} />
                    Export Markdown Report (.md)
                  </button>
                  <span className="note">
                    {loadingForms
                      ? "Compiling WHO .xlsx in rxform WASM…"
                      : !wasmReady
                        ? "Waiting for the solver to finish loading; the WHO pair is then compared automatically."
                        : "Accepts .xlsx or .xml. Z3 checks every modeled outcome; no target field is needed."}
                  </span>
                </div>

                {/* External Clinical Validation Citation (DigitVA) */}
                <aside className="sidenote" data-testid="digitva-citation">
                  <div className="eyebrow">
                    <BookOpen size={13} strokeWidth={1.75} />
                    External clinical validation · DigitVA <code>digitva-13x</code>
                  </div>
                  This defect is real and already documented. On 20 Sep 2026 the AIIMS New Delhi team behind DigitVA
                  reported it upstream before adopting v2.0 (
                  <a href={WHO_FIX.issueUrl} target="_blank" rel="noreferrer">
                    SwissTPH/WHO-VA#94
                  </a>
                  ) and overrode <code>Id10304_a</code>&apos;s relevance back to{" "}
                  <code>selected(Id10304, &apos;yes&apos;)</code> in their deployment. WHO shipped the same fix on{" "}
                  {WHO_FIX.date} in commit{" "}
                  <a href={WHO_FIX.commitUrl} target="_blank" rel="noreferrer">
                    <code>{WHO_FIX.short}</code>
                  </a>
                  . BranchWitness finds it here without being told where to look.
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

                  <p className="plain-english" data-testid="plain-english-summary">
                    <strong>In plain English:</strong>{" "}
                    {primaryFinding.kind === "BECAME_UNREACHABLE" && primaryFinding.musAfter?.clauses.length
                      ? `In the updated instrument, ${primaryFinding.musAfter.clauses.length} skip-logic rules contradict each other (${primaryFinding.musAfter.clauses.map((c) => c.label).join("; ")}), so interviewers following forward-fill order can never reach ${primaryFinding.outcomeId} — while Z3 proves ${diffResult.provenUnchangedCount} of ${diffResult.totalOutcomesChecked} modeled questions behave identically.`
                      : `At least one valid interview answer combination behaves differently on ${primaryFinding.outcomeId} between the baseline and updated instruments, while Z3 proves ${diffResult.provenUnchangedCount} of ${diffResult.totalOutcomesChecked} modeled questions behave identically.`}
                  </p>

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
                      <span className="verdict is-pos">{primaryFinding.outcomeId} ASKED</span>
                      <h3 className="compare-title">Replay a family interview — WHO 2022 v1.1</h3>
                      <p className="compare-sub">
                        A caregiver answering about the deceased. Z3 synthesized these {witnessEntries.length} answers;
                        every other question is left blank.
                      </p>
                      <dl className="qa" data-testid="witness-answers">
                        <WitnessRows inputs={primaryFinding.witnessInputs} labels={fieldLabels} />
                        <div className="qa-target">
                          <dt>→ {fieldLabels[primaryFinding.outcomeId] ?? primaryFinding.outcomeId}</dt>
                          <dd className="status is-pos">asked</dd>
                        </div>
                      </dl>
                      <EngineReplayLine
                        replays={witnessReplay?.before ?? null}
                        expectVisible
                        target={primaryFinding.outcomeId}
                      />
                      {witnessReplay?.error && <p className="replay-line note">Engine replay failed: {witnessReplay.error}</p>}
                    </div>

                    <div className="compare-col">
                      <span className="verdict is-neg">LOCKED OUT (UNSAT)</span>
                      <h3 className="compare-title">Replay a family interview — WHO 2022 v2.0</h3>
                      <p className="compare-sub">
                        The same answers in v2.0 leave <code>{primaryFinding.outcomeId}</code> hidden:
                      </p>
                      <EngineReplayLine
                        replays={witnessReplay?.after ?? null}
                        expectVisible={false}
                        target={primaryFinding.outcomeId}
                      />
                      <p className="compare-sub" style={{ marginTop: 14 }}>
                        And in forward-fill interview order, no valid caregiver answer sequence can ever display it:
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

                  {workbookPair && interviewFields.length > 0 && (
                    <LiveInterview
                      xmlBefore={workbookPair.xmlBefore}
                      xmlAfter={workbookPair.xmlAfter}
                      beforeLabel={isWhoReleasePair ? "v1.1 (baseline)" : "Baseline"}
                      afterLabel={isWhoReleasePair ? "v2.0 (updated)" : "Updated"}
                      target={primaryFinding.outcomeId}
                      questionNames={interviewFields}
                      witness={primaryFinding.witnessInputs}
                      conflictSetup={livePreset}
                      labels={fieldLabels}
                      musLabels={primaryFinding.musAfter?.clauses.map((c) => c.label) ?? []}
                    />
                  )}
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
                    : !wasmReady || loadingForms
                      ? "Runs automatically once the solver and both forms finish loading."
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

            {/* 05 — WHO's published fix (only meaningful for the bundled WHO release pair) */}
            {isWhoReleasePair && (
              <section className="sec" data-testid="who-fix-section">
                <div className="sec-gutter">
                  <span className="sec-num">05</span>
                  <span className="sec-name">Upstream fix</span>
                </div>
                <div>
                  <div className="sec-head">
                    <div>
                      <span className="verdict">
                        SWISSTPH/WHO-VA · COMMIT {WHO_FIX.short.toUpperCase()} · {WHO_FIX.date.toUpperCase()}
                      </span>
                      <h2 className="h-section">Check WHO&apos;s published fix</h2>
                      <p className="lede">
                        WHO fixed{" "}
                        <a href={WHO_FIX.issueUrl} target="_blank" rel="noreferrer">
                          issue #94
                        </a>{" "}
                        in commit{" "}
                        <a href={WHO_FIX.commitUrl} target="_blank" rel="noreferrer">
                          <code>{WHO_FIX.short}</code>
                        </a>
                        . Compare that workbook with the v2.0 release and with Kiro&apos;s patch, across every modeled
                        outcome.
                      </p>
                    </div>
                    <button
                      className="btn"
                      disabled={!wasmReady || !workbookPair || runningWhoFix}
                      onClick={() => void handleCompareWithWhoFix()}
                      data-testid="compare-who-fix-btn"
                    >
                      <GitCompare size={14} strokeWidth={1.75} />
                      {runningWhoFix ? "Comparing in Z3…" : "Compare with WHO's fix"}
                    </button>
                  </div>

                  {whoFixError && (
                    <p className="error-note" role="alert">
                      {whoFixError}
                    </p>
                  )}

                  {whoFixComparison && (
                    <div data-testid="who-fix-results">
                      <div className="gate-summary" style={{ marginTop: 22 }}>
                        <h3 className="sub-h">v2.0 release → WHO fix {WHO_FIX.short}</h3>
                        <span className="note mono">
                          {whoFixComparison.fromRelease.provenUnchangedCount}/
                          {whoFixComparison.fromRelease.totalOutcomesChecked} unchanged · Scoped Z3 UNSAT ·{" "}
                          {whoFixComparison.totalMs} ms post-load
                        </span>
                      </div>
                      <table className="table">
                        <thead>
                          <tr>
                            <th>Question</th>
                            <th>Change</th>
                            <th>Example interview (Z3 witness, fixed form)</th>
                          </tr>
                        </thead>
                        <tbody>
                          {whoFixComparison.fromRelease.divergences.map((d) => (
                            <tr key={d.outcomeId}>
                              <td>
                                <div className="cell-title mono">{d.outcomeId}</div>
                                <div className="cell-detail">{fieldLabels[d.outcomeId] ?? d.label}</div>
                              </td>
                              <td>
                                <span className={`result ${d.kind === "BECAME_REACHABLE" ? "is-pos" : ""}`}>{d.kind}</span>
                                <div className="cell-detail">{describeChange(d)}</div>
                              </td>
                              <td>
                                {d.outcomeId === TARGET_ID && whoFixComparison.targetWitness.minimizedInputs ? (
                                  <dl className="qa qa-compact">
                                    <WitnessRows
                                      inputs={whoFixComparison.targetWitness.minimizedInputs}
                                      labels={fieldLabels}
                                    />
                                  </dl>
                                ) : (
                                  <span className="note">—</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      <p className="reading">{readWhoFix(whoFixComparison.fromRelease)}</p>

                      <h3 className="sub-h" style={{ marginTop: 26 }}>
                        Kiro&apos;s patch → WHO fix {WHO_FIX.short}
                      </h3>
                      <p className="reading" data-testid="kiro-vs-who-fix">
                        {readKiroVsWhoFix(whoFixComparison.fromKiroPatch, whoFixComparison.targetExpressionMatches)}
                      </p>
                    </div>
                  )}
                </div>
              </section>
            )}
          </>
        ) : activeTab === "single-form" ? (
          <>
            {/* 01 — Choose one form */}
            <section className="sec">
              <div className="sec-gutter">
                <span className="sec-num">01</span>
                <span className="sec-name">Form</span>
              </div>
              <div>
                <h2 className="h-display">Find questions that can never be asked</h2>
                <p className="lede">
                  Checks one form on its own, with no earlier version to compare against. For every question, Z3 either
                  finds an answer sequence that shows it or proves that none exists, and then gives the smallest set of
                  rules that conflict.
                </p>

                <fieldset className="choices">
                  <legend className="visually-hidden">Form to check</legend>
                  {(
                    [
                      { key: "before" as const, label: workbookPair?.beforeLabel ?? "Baseline form" },
                      { key: "after" as const, label: workbookPair?.afterLabel ?? "Updated form" },
                      ...(isWhoReleasePair ? [{ key: "who-fix" as const, label: WHO_FIX.label }] : []),
                      { key: "upload" as const, label: scanUpload ? scanUpload.label : "Your own form (.xlsx / .xml)" },
                    ]
                  ).map((opt) => (
                    <label key={opt.key} className={`choice ${scanSource === opt.key ? "is-selected" : ""}`}>
                      <input
                        type="radio"
                        name="scan-source"
                        checked={scanSource === opt.key}
                        onChange={() => setScanSource(opt.key)}
                      />
                      <span className="choice-label">{opt.label}</span>
                      {opt.key === "upload" && (
                        <span className="link-btn">
                          <Upload size={13} strokeWidth={1.75} />
                          {scanUpload ? "Replace" : "Choose file"}
                          <input
                            type="file"
                            accept=".xlsx,.xml"
                            className="visually-hidden"
                            data-testid="scan-upload-input"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              if (f) void handleScanUpload(f);
                            }}
                          />
                        </span>
                      )}
                    </label>
                  ))}
                </fieldset>

                <div className="action-row">
                  <button
                    className="btn btn-primary"
                    disabled={!wasmReady || !workbookPair || scanProgress !== null}
                    onClick={() => void handleScanForm()}
                    data-testid="scan-form-btn"
                  >
                    <ScanSearch size={14} strokeWidth={2} />
                    {scanProgress
                      ? `Checking ${scanProgress.done}/${scanProgress.total || "…"} questions…`
                      : "Find unreachable questions"}
                  </button>
                  <span className="note">One Z3 query per question; a few seconds for a 470-question form (post-load).</span>
                </div>
                {scanProgress && scanProgress.total > 0 && (
                  <div className="progress-track" style={{ maxWidth: 420 }}>
                    <div
                      className="progress-fill"
                      style={{ width: `${Math.round((scanProgress.done / scanProgress.total) * 100)}%` }}
                    />
                  </div>
                )}
                {scanError && (
                  <p className="error-note" role="alert">
                    {scanError}
                  </p>
                )}
              </div>
            </section>

            {/* 02 — Result */}
            {scanResult ? (
              <section className="sec" data-testid="scan-results">
                <div className="sec-gutter">
                  <span className="sec-num">02</span>
                  <span className="sec-name">Result</span>
                </div>
                <div>
                  <span
                    className={`verdict ${
                      scanResult.result.unreachable.length > 0
                        ? "is-neg"
                        : scanResult.result.verdict === "PROVEN_SAFE_SCOPED"
                          ? "is-pos"
                          : ""
                    }`}
                  >
                    {scanResult.result.verdict}
                  </span>
                  <h2 className="h-section">
                    {scanResult.result.unreachable.length === 0
                      ? `Every modeled question in ${scanResult.form} can be asked`
                      : `${scanResult.result.unreachable.length} question${
                          scanResult.result.unreachable.length === 1 ? "" : "s"
                        } in ${scanResult.form} can never be asked`}
                  </h2>

                  <dl className="facts">
                    <div>
                      <dt>Questions checked</dt>
                      <dd>{scanResult.result.totalOutcomesChecked}</dd>
                    </div>
                    <div>
                      <dt>Can be asked</dt>
                      <dd>{scanResult.result.reachableCount}</dd>
                    </div>
                    <div>
                      <dt>Never asked</dt>
                      <dd>
                        {scanResult.result.unreachable.length}
                        {scanResult.result.unknown.length > 0 && (
                          <small>{scanResult.result.unknown.length} unknown (UNKNOWN_UNMODELED)</small>
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt>Solve time</dt>
                      <dd>
                        {scanResult.result.totalSolveMs} ms
                        <small>post-load, all questions</small>
                      </dd>
                    </div>
                  </dl>

                  {scanResult.result.unreachable.length > 0 && (
                    <ol className="dead-list">
                      {scanResult.result.unreachable.map((u) => (
                        <li key={u.outcomeId}>
                          <div className="dead-head">
                            <span className="cell-title mono">{u.outcomeId}</span>
                            <span className="cell-detail">{scanLabels[u.outcomeId] ?? u.label}</span>
                          </div>
                          {u.mus && (
                            <div className="core">
                              <div className="core-head">
                                <h4 className="core-title">
                                  <Lock size={13} strokeWidth={2} />
                                  {u.mus.clauses.length}-Clause Conflict Lock (Deletion-Minimal MUS)
                                </h4>
                                <span className="note mono">{u.solveMs} ms post-load</span>
                              </div>
                              <ol className="core-list">
                                {u.mus.clauses.map((c, idx) => (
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
                            </div>
                          )}
                          <div className="action-row" style={{ marginTop: 10 }}>
                            <button
                              className="btn"
                              disabled={!wasmReady || repairRunning !== null}
                              onClick={() => void handleSynthesizeScanRepair(u.outcomeId)}
                              data-testid={`synthesize-repair-${u.outcomeId}`}
                            >
                              <Wand2 size={14} strokeWidth={1.75} />
                              {repairRunning === u.outcomeId
                                ? "Testing single-clause relaxations…"
                                : "Test MUS relaxations through the 3-check gate"}
                            </button>
                            <span className="note">Each candidate removes one MUS clause; results are for owner review.</span>
                          </div>
                          {scanRepairs[u.outcomeId] && (
                            <RepairCandidates
                              result={scanRepairs[u.outcomeId]}
                              labels={{ ...scanLabels, ...fieldLabels }}
                              target={u.outcomeId}
                              onDownloadXlsx={
                                scanResult.xlsx ? (c) => void handleDownloadPatchedXlsx(u.outcomeId, c) : undefined
                              }
                              xlsxDownloads={Object.fromEntries(
                                Object.entries(xlsxDownloads)
                                  .filter(([k]) => k.startsWith(`${u.outcomeId}::`))
                                  .map(([k, v]) => [k.slice(u.outcomeId.length + 2), v])
                              )}
                            />
                          )}
                        </li>
                      ))}
                    </ol>
                  )}
                  {repairError && (
                    <p className="error-note" role="alert">
                      {repairError}
                    </p>
                  )}

                  {scanResult.result.unknown.length > 0 && (
                    <p className="reading">
                      Z3 returned UNKNOWN for {scanResult.result.unknown.map((u) => u.outcomeId).join(", ")}. These are
                      neither proven reachable nor proven unreachable.
                    </p>
                  )}

                  <p className="note" style={{ marginTop: 18 }}>
                    Scope: {scanResult.result.scopeSummary}. Covers the modeled XForm logic (relevance, calculates,
                    forward-fill answering). Unsupported functions are left unconstrained, so an &ldquo;unreachable&rdquo;
                    result stays sound.
                  </p>
                </div>
              </section>
            ) : (
              <section className="sec is-empty">
                <div className="sec-gutter">
                  <span className="sec-num">02</span>
                  <span className="sec-name">Result</span>
                </div>
                <p className="empty-note">Pick a form and run the check.</p>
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
                          <button
                            className="btn"
                            style={{ marginTop: 8 }}
                            disabled={!wasmReady || repairRunning !== null}
                            onClick={() => void handleSynthesizeFlowRepair(node.id)}
                            data-testid={`synthesize-flow-repair-${node.id}`}
                          >
                            <Wand2 size={14} strokeWidth={1.75} />
                            {repairRunning === node.id ? "Testing relaxations…" : "Test MUS relaxations"}
                          </button>
                          {flowRepairs[node.id] && (
                            <RepairCandidates
                              result={flowRepairs[node.id]}
                              labels={Object.fromEntries(triageFlow.nodes.map((n) => [n.id, n.title]))}
                              target={node.id}
                              onApply={applyFlowRepair}
                              applyLabel="Apply to the flowchart"
                            />
                          )}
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

              <button
                className="btn"
                style={{ marginTop: 16 }}
                onClick={() => {
                  setAuditOpen(false);
                  setExplorerOpen(true);
                }}
              >
                <Boxes size={14} strokeWidth={1.75} />
                Open the 3-Domain Skeleton Explorer
              </button>

              <h3 className="drawer-h">Latest typed proof output</h3>
              <pre className="code">
                {JSON.stringify(
                  {
                    diffResult,
                    witnessReplay,
                    dualReplay,
                    patchGateResult,
                    whoFixComparison,
                    scanResult: scanResult && { form: scanResult.form, result: scanResult.result },
                    candidatePatches: Object.fromEntries(
                      Object.entries(scanRepairs).map(([k, r]) => [
                        k,
                        r.candidates.map((c) => ({ label: c.label, status: c.status, verdict: c.verdict })),
                      ])
                    ),
                  },
                  null,
                  2
                )}
              </pre>
            </div>
          </div>
        </div>
      )}

      {explorerOpen && workerClientRef.current && (
        <Suspense fallback={null}>
          <ExplorerDrawer backend={workerClientRef.current} flow={triageFlow} onClose={() => setExplorerOpen(false)} />
        </Suspense>
      )}
    </>
  );
};
