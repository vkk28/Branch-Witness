/**
 * XForm DomainAdapter + MUS-guided single-clause repair proposals.
 *
 * For an unreachable question, every clause of its deletion-minimal MUS that is one conjunct of
 * some question's `relevant` expression becomes one candidate patch: the same XForm with that
 * single conjunct removed. Core then decides, with the 3-Check Repair Gate and a concrete replay
 * in real XForm engines, which candidates are acceptable. Proposals are text edits of the XForm
 * XML; nothing is applied to a deployed form. Output is a patch preview for the form owner.
 */
import type {
  DomainAdapter,
  RepairDefect,
  RepairGateResult,
  RepairProposal,
  ScalarValue,
  StateWorkflowIR,
  WitnessTraceStep,
} from "@branchwitness/core/browser";
import { compileXFormXmlToIR, parseXFormXml } from "./xlsform-compiler.js";

export interface XFormPatchInfo {
  nodeset: string;
  shortName: string;
  before: string;
  /** New `relevant` text, or null when the attribute is removed (question always relevant). */
  after: string | null;
  removedConjunct: string;
}

export interface XFormArtifact {
  id: string;
  xml: string;
  /** Present on proposals: the single relevance edit that produced this XForm. */
  patch?: XFormPatchInfo;
}

/** Result of replaying one witness in one real XForm engine. */
export interface XFormEngineReplay {
  engineLabel: string;
  /** Whether the target question is relevant after all answers are entered (forward-fill order). */
  targetVisible: boolean;
  /** Answered questions that ended up non-relevant (answers the form would discard). */
  hiddenAnswered: string[];
  /** Witness inputs with no matching bind in the form (not entered). */
  skipped: string[];
  elapsedMs: number;
}

export type XFormReplayFn = (
  xml: string,
  inputs: Record<string, ScalarValue>,
  targetShortName: string
) => Promise<XFormEngineReplay[]>;

export interface XFormReplayStep {
  answers: Record<string, ScalarValue>;
  target?: string;
}

export interface XFormReplayTrace {
  target?: string;
  engines: XFormEngineReplay[];
}

const WORD_CHAR = /[A-Za-z0-9_./:-]/;

/** Index of the parenthesis closing the one at `open`, honouring quotes; -1 if unbalanced. */
function matchingParen(text: string, open: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    else if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Splits an XPath expression into its top-level `and` conjuncts with the same flattening as the
 * compiler's IR (`a and (b and c)` -> [a, b, c]). Expressions with a top-level `or` are atomic.
 */
export function splitXPathConjuncts(text: string): string[] {
  const src = text.trim();
  const cuts: Array<{ start: number; end: number }> = [];
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (depth === 0) {
      for (const kw of ["and", "or"]) {
        if (
          src.startsWith(kw, i) &&
          !WORD_CHAR.test(src[i - 1] ?? " ") &&
          !WORD_CHAR.test(src[i + kw.length] ?? " ")
        ) {
          if (kw === "or") return [src];
          cuts.push({ start: i, end: i + kw.length });
        }
      }
    }
  }
  const parts: string[] = [];
  let from = 0;
  for (const c of cuts) {
    parts.push(src.slice(from, c.start).trim());
    from = c.end;
  }
  parts.push(src.slice(from).trim());
  return parts.flatMap((p) => {
    if (p.startsWith("(") && matchingParen(p, 0) === p.length - 1) {
      const inner = splitXPathConjuncts(p.slice(1, -1));
      if (inner.length > 1) return inner;
    }
    return [p];
  });
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Rewrites (or removes) the `relevant` attribute of the single `<bind>` with this nodeset. */
export function rewriteBindRelevant(xml: string, nodeset: string, relevant: string | null): string | null {
  const re = /<bind\s+([^>]+?)\/>/g;
  let found: { start: number; end: number; tag: string } | null = null;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const ns = /\bnodeset="([^"]*)"/.exec(m[1])?.[1];
    if (ns !== nodeset) continue;
    if (found) return null; // ambiguous: more than one bind for this nodeset
    found = { start: m.index, end: m.index + m[0].length, tag: m[0] };
  }
  if (!found || !/\srelevant="[^"]*"/.test(found.tag)) return null;
  const nextTag = found.tag.replace(/\srelevant="[^"]*"/, relevant ? ` relevant="${escapeAttr(relevant)}"` : "");
  return xml.slice(0, found.start) + nextTag + xml.slice(found.end);
}

function guardLabels(ir: StateWorkflowIR, shortName: string): string[] {
  const prefix = `rel_${shortName}_c`;
  return ir.clauses
    .filter((c) => c.id.startsWith(prefix) && /^\d+$/.test(c.id.slice(prefix.length)))
    .map((c) => c.label.replace(/^\S+ requires /, ""))
    .sort();
}

/**
 * One candidate per MUS clause `rel_<question>_c<k>`: remove conjunct k from that question's
 * `relevant`. Each candidate is checked to compile to exactly the original guards minus the
 * removed one; candidates that cannot be expressed as such a single-bind edit are skipped.
 */
export function proposeXFormRepairs(artifact: XFormArtifact, defect: RepairDefect): RepairProposal<XFormArtifact>[] {
  if (defect.mode !== "dag") return [];
  const summary = parseXFormXml(artifact.xml, artifact.id);
  const originalIR = compileXFormXmlToIR(artifact.xml, artifact.id).ir;
  const out: RepairProposal<XFormArtifact>[] = [];

  for (const clause of defect.mus.clauses) {
    const m = clause.id.match(/^rel_(.+)_c(\d+)$/);
    if (!m || !clause.sourceRef) continue;
    const shortName = m[1];
    const k = Number(m[2]) - 1;
    const bind = summary.binds.find((b) => b.nodeset === clause.sourceRef);
    if (!bind?.relevant) continue;
    const parts = splitXPathConjuncts(bind.relevant);
    if (k < 0 || k >= parts.length) continue;
    const remaining = parts.filter((_, i) => i !== k);
    const after = remaining.length === 0 ? null : remaining.join(" and ");
    const xml = rewriteBindRelevant(artifact.xml, bind.nodeset, after);
    if (!xml) continue;

    // Sanity check: the edit must remove exactly this one compiled guard and nothing else.
    const patchedIR = compileXFormXmlToIR(xml, artifact.id).ir;
    const before = guardLabels(originalIR, shortName);
    const removedLabel = clause.label.replace(/^\S+ requires /, "");
    const idx = before.indexOf(removedLabel);
    if (idx < 0) continue;
    const expected = before.filter((_, i) => i !== idx);
    if (JSON.stringify(expected) !== JSON.stringify(guardLabels(patchedIR, shortName))) continue;

    const isTarget = shortName === defect.targetOutcomeId;
    out.push({
      id: `drop_${clause.id}`,
      label: `${shortName}: remove "${parts[k]}" from its relevance`,
      relaxedClauseIds: [clause.id],
      cost: isTarget ? 1 : 2,
      strategy: isTarget ? "target-guard" : "upstream-guard",
      artifact: {
        id: `${artifact.id}+drop_${clause.id}`,
        xml,
        patch: { nodeset: bind.nodeset, shortName, before: bind.relevant, after, removedConjunct: parts[k] },
      },
    });
  }
  return out;
}

/** Concrete-replay hook for `synthesizeVerifiedRepairs`: runs the Check 2 witness in real engines. */
export function xformReplayVerifier(replayFn: XFormReplayFn) {
  return async (input: {
    artifact?: XFormArtifact;
    gate: RepairGateResult;
    targetOutcomeId?: string;
  }) => {
    const inputs = input.gate.checks[1].witnessInputs;
    if (!input.artifact || !inputs || !input.targetOutcomeId) return null;
    const engines = await replayFn(input.artifact.xml, inputs, input.targetOutcomeId);
    return {
      qualifies:
        engines.length > 0 &&
        engines.every((e) => e.targetVisible && e.hiddenAnswered.length === 0 && e.skipped.length === 0),
      engine: engines.map((e) => e.engineLabel).join(" + "),
      detail: engines,
    };
  };
}

/** XForm DomainAdapter. Concrete replay needs a runtime engine, injected by the host (browser or Node). */
export function createXFormAdapter(
  replayFn?: XFormReplayFn
): DomainAdapter<XFormArtifact, XFormReplayStep, XFormReplayTrace, string> {
  return {
    id: "xform",
    name: "ODK XForm adapter",
    compileToIR: (artifact) => compileXFormXmlToIR(artifact.xml, artifact.id).ir,
    extractInputSteps: (witness: Record<string, ScalarValue> | WitnessTraceStep[]) =>
      Array.isArray(witness) ? [] : [{ answers: witness }],
    async replay(artifact, steps) {
      const step = steps[0];
      if (!replayFn || !step) return { target: step?.target, engines: [] };
      const target = step.target ?? Object.keys(step.answers)[0];
      return { target, engines: target ? await replayFn(artifact.xml, step.answers, target) : [] };
    },
    exportArtifact: (artifact) => artifact.xml,
    proposeRepairs: (artifact, defect) => proposeXFormRepairs(artifact, defect),
  };
}
