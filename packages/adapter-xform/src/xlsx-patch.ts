/**
 * Surgical `.xlsx` patching for XLSForm repair candidates, with a mandatory round-trip check.
 *
 * `patchXlsxRelevant` rewrites exactly one cell: the `relevant` cell of the question a candidate
 * edits, in the `survey` worksheet XML. Every other ZIP entry (other sheets, shared strings, styles,
 * translations, formulas, media) is copied byte-for-byte in its original compressed form; only the
 * survey worksheet entry is re-deflated. The new cell value is an inline string, so a shared string
 * that other cells may reuse is never modified.
 *
 * `buildVerifiedPatchedXlsx` is the soundness gate around it: the rewritten workbook bytes are
 * compiled back to an XForm with rxform, checked to differ from the original compilation only in
 * that one `relevant` attribute, run through the 3-Check Repair Gate against the ORIGINAL workbook's
 * IR, and the Check 2 witness is replayed in real XForm engine(s) on the compiled patched workbook.
 * Only then are the bytes returned, so a reviewer downloads exactly the artifact that was verified.
 */
import { deflateSync, inflateSync, strFromU8, strToU8 } from "fflate";
import type { RepairGateInput, RepairGateResult } from "@branchwitness/core/browser";
import { compileXFormXmlToIR, parseXFormXml } from "./xlsform-compiler.js";
import { rewriteBindRelevant, splitXPathConjuncts, type XFormEngineReplay, type XFormPatchInfo, type XFormReplayFn } from "./xform-repair.js";

// ------------------------------------------------------------------------------------------------
// Minimal ZIP container surgery (no ZIP64; XLSForm workbooks are far below 4 GiB).
// ------------------------------------------------------------------------------------------------

interface ZipEntry {
  name: string;
  cd: Uint8Array; // raw central directory record
  localOffset: number;
  localEnd: number; // end of compressed data (+ data descriptor)
  method: number;
  compressedSize: number;
  flags: number;
}

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function readZip(buf: Uint8Array): { entries: ZipEntry[]; comment: Uint8Array } {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (u32(buf, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a ZIP / .xlsx file (no end of central directory)");
  const count = u16(buf, eocd + 10);
  const cdOffset = u32(buf, eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new Error("ZIP64 workbooks are not supported");
  const comment = buf.slice(eocd + 22, eocd + 22 + u16(buf, eocd + 20));
  const entries: ZipEntry[] = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (u32(buf, p) !== 0x02014b50) throw new Error("corrupt ZIP central directory");
    const flags = u16(buf, p + 8);
    const method = u16(buf, p + 10);
    const compressedSize = u32(buf, p + 20);
    const nameLen = u16(buf, p + 28);
    const extraLen = u16(buf, p + 30);
    const commentLen = u16(buf, p + 32);
    const localOffset = u32(buf, p + 42);
    const name = strFromU8(buf.subarray(p + 46, p + 46 + nameLen));
    const cdLen = 46 + nameLen + extraLen + commentLen;
    if (u32(buf, localOffset) !== 0x04034b50) throw new Error(`corrupt ZIP local header for ${name}`);
    const dataStart = localOffset + 30 + u16(buf, localOffset + 26) + u16(buf, localOffset + 28);
    let localEnd = dataStart + compressedSize;
    if (flags & 0x8) localEnd += u32(buf, localEnd) === 0x08074b50 ? 16 : 12; // data descriptor
    entries.push({ name, cd: buf.slice(p, p + cdLen), localOffset, localEnd, method, compressedSize, flags });
    p += cdLen;
  }
  return { entries, comment };
}

function entryData(buf: Uint8Array, e: ZipEntry): Uint8Array {
  const dataStart = e.localOffset + 30 + u16(buf, e.localOffset + 26) + u16(buf, e.localOffset + 28);
  const raw = buf.subarray(dataStart, dataStart + e.compressedSize);
  if (e.method === 0) return raw.slice();
  if (e.method === 8) return inflateSync(raw);
  throw new Error(`unsupported ZIP compression method ${e.method} in ${e.name}`);
}

/** Rebuilds the ZIP with `replace` entries re-deflated; all other entries are copied byte-for-byte. */
function rewriteZip(buf: Uint8Array, entries: ZipEntry[], comment: Uint8Array, replace: Map<string, Uint8Array>): Uint8Array {
  const parts: Uint8Array[] = [];
  const cds: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const content = replace.get(e.name);
    let local: Uint8Array;
    const cd = e.cd.slice();
    const cdv = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
    if (content === undefined) {
      local = buf.subarray(e.localOffset, e.localEnd);
    } else {
      const data = deflateSync(content, { level: 6 });
      const crc = crc32(content);
      const nameBytes = strToU8(e.name);
      local = new Uint8Array(30 + nameBytes.length + data.length);
      const lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, e.flags & ~0x8 & 0x0800, true); // keep only the UTF-8 name flag; no data descriptor
      lv.setUint16(8, 8, true);
      lv.setUint16(10, u16(e.cd, 12), true); // mod time
      lv.setUint16(12, u16(e.cd, 14), true); // mod date
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, content.length, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      local.set(nameBytes, 30);
      local.set(data, 30 + nameBytes.length);
      cdv.setUint16(8, e.flags & ~0x8 & 0x0800, true);
      cdv.setUint16(10, 8, true);
      cdv.setUint32(16, crc, true);
      cdv.setUint32(20, data.length, true);
      cdv.setUint32(24, content.length, true);
    }
    cdv.setUint32(42, offset, true);
    parts.push(local);
    cds.push(cd);
    offset += local.length;
  }
  const cdStart = offset;
  const cdSize = cds.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22 + comment.length);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdStart, true);
  ev.setUint16(20, comment.length, true);
  eocd.set(comment, 22);
  const out = new Uint8Array(cdStart + cdSize + eocd.length);
  let p = 0;
  for (const part of [...parts, ...cds, eocd]) {
    out.set(part, p);
    p += part.length;
  }
  return out;
}

// ------------------------------------------------------------------------------------------------
// SpreadsheetML helpers
// ------------------------------------------------------------------------------------------------

const unescapeXml = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&");
const escapeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Text of an `<si>` / `<is>` body: every `<t>` run, excluding phonetic `<rPh>` runs. */
function richText(body: string): string {
  return [...body.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>|<t\b[^>]*\/>/g)]
    .map((m) => unescapeXml(m[1] ?? ""))
    .join("");
}

function columnIndex(ref: string): number {
  const letters = /^([A-Z]+)/.exec(ref)?.[1] ?? "";
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function columnLetters(index: number): string {
  let s = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

interface SheetCell {
  ref: string;
  col: number;
  start: number;
  end: number;
  attrs: string;
  body: string | null;
}

interface SheetRow {
  index: number;
  cells: SheetCell[];
}

function parseRows(sheetXml: string): SheetRow[] {
  const rows: SheetRow[] = [];
  const rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
  let rm: RegExpExecArray | null;
  let nextRow = 1;
  while ((rm = rowRe.exec(sheetXml)) !== null) {
    const index = Number(/\br="(\d+)"/.exec(rm[1])?.[1] ?? nextRow);
    nextRow = index + 1;
    const cells: SheetCell[] = [];
    if (rm[2] !== undefined) {
      const bodyStart = rm.index + rm[0].indexOf(">") + 1;
      const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
      let cm: RegExpExecArray | null;
      let nextCol = 0;
      while ((cm = cellRe.exec(rm[2])) !== null) {
        const ref = /\br="([A-Z]+\d+)"/.exec(cm[1])?.[1] ?? `${columnLetters(nextCol)}${index}`;
        const col = columnIndex(ref);
        nextCol = col + 1;
        cells.push({ ref, col, start: bodyStart + cm.index, end: bodyStart + cm.index + cm[0].length, attrs: cm[1], body: cm[2] ?? null });
      }
    }
    rows.push({ index, cells });
  }
  return rows;
}

function cellText(c: SheetCell | undefined, shared: string[]): string {
  if (!c || c.body === null) return "";
  const t = /\bt="([^"]+)"/.exec(c.attrs)?.[1];
  if (t === "inlineStr") return richText(/<is>([\s\S]*?)<\/is>/.exec(c.body)?.[1] ?? "");
  const v = /<v>([\s\S]*?)<\/v>/.exec(c.body)?.[1];
  if (v === undefined) return "";
  if (t === "s") return shared[Number(v)] ?? "";
  return unescapeXml(v);
}

const resolveTarget = (target: string, base: string) =>
  target.startsWith("/") ? target.slice(1) : `${base}/${target}`.replace(/[^/]+\/\.\.\//g, "");

export interface XlsxRelevantEdit {
  /** The patched workbook bytes. */
  bytes: Uint8Array;
  /** ZIP entry of the survey worksheet (the only entry rewritten). */
  sheetEntry: string;
  /** Cell that was rewritten, e.g. "H152". */
  cell: string;
  /** Spreadsheet row number of the question. */
  row: number;
  /** XLSForm `name` of the edited question. */
  name: string;
  /** XLSForm relevance text before and after (`${name}` references kept as written). */
  before: string;
  after: string;
}

/**
 * Rewrites the `relevant` cell of the question `patch.nodeset` in an XLSForm workbook, removing the
 * conjunct `patch.removedConjunct` (matched against the XLSForm text with `${name}` references
 * resolved through `compiledXml`, the workbook's own compiled XForm). Throws when the edit cannot be
 * expressed as that single cell change.
 */
export function patchXlsxRelevant(xlsx: Uint8Array, patch: XFormPatchInfo, compiledXml: string): XlsxRelevantEdit {
  const { entries, comment } = readZip(xlsx);
  const byName = new Map(entries.map((e) => [e.name, e]));
  const text = (name: string) => {
    const e = byName.get(name);
    return e ? strFromU8(entryData(xlsx, e)) : null;
  };
  const workbook = text("xl/workbook.xml");
  const rels = text("xl/_rels/workbook.xml.rels");
  if (!workbook || !rels) throw new Error("not an .xlsx workbook (xl/workbook.xml missing)");
  const sheetTag = [...workbook.matchAll(/<sheet\b[^>]*>/g)].map((m) => m[0]).find((t) => /\bname="survey"/i.test(t));
  if (!sheetTag) throw new Error("the workbook has no 'survey' sheet");
  const rid = /\br:id="([^"]+)"|\b[\w]+:id="([^"]+)"/.exec(sheetTag);
  const relId = rid?.[1] ?? rid?.[2];
  const relTag = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((t) => new RegExp(`\\bId="${relId}"`).test(t));
  const target = relTag ? /\bTarget="([^"]+)"/.exec(relTag)?.[1] : undefined;
  if (!target) throw new Error("could not resolve the survey worksheet");
  const sheetEntry = resolveTarget(target, "xl");
  const sheetXml = text(sheetEntry);
  if (sheetXml === null) throw new Error(`worksheet ${sheetEntry} missing from the workbook`);
  const sstTag = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((t) => /sharedStrings"/.test(t));
  const sstPath = sstTag ? resolveTarget(/\bTarget="([^"]+)"/.exec(sstTag)![1], "xl") : "xl/sharedStrings.xml";
  const sstXml = text(sstPath) ?? "";
  const shared = [...sstXml.matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)].map((m) => richText(m[1] ?? ""));

  const rows = parseRows(sheetXml);
  const header = rows.find((r) => r.cells.some((c) => cellText(c, shared).trim() !== ""));
  if (!header) throw new Error("empty survey sheet");
  const colOf = (...names: string[]) =>
    header.cells.find((c) => names.includes(cellText(c, shared).trim().toLowerCase()))?.col;
  const typeCol = colOf("type");
  const nameCol = colOf("name");
  const relCol = colOf("relevant", "relevance", "bind::relevant");
  if (typeCol === undefined || nameCol === undefined || relCol === undefined) {
    throw new Error("survey sheet has no type / name / relevant column");
  }

  // Locate the question's row by its full group path (the XForm nodeset without the root element).
  const wanted = patch.nodeset.split("/").filter(Boolean).slice(1).join("/");
  const stack: string[] = [];
  const matches: SheetRow[] = [];
  for (const r of rows) {
    if (r.index <= header.index) continue;
    const get = (col: number) => cellText(r.cells.find((c) => c.col === col), shared).trim();
    const type = get(typeCol).toLowerCase().replace(/_/g, " ");
    const name = get(nameCol);
    if (/^end (group|repeat)\b/.test(type)) {
      stack.pop();
      continue;
    }
    if (!name) continue;
    if ([...stack, name].join("/") === wanted) matches.push(r);
    if (/^begin (group|repeat)\b/.test(type)) stack.push(name);
  }
  if (matches.length !== 1) throw new Error(`expected one survey row for ${patch.nodeset}, found ${matches.length}`);
  const row = matches[0];
  const cell = row.cells.find((c) => c.col === relCol);
  if (!cell || cell.body === null) throw new Error(`question ${patch.shortName} has no relevant cell`);
  if (/<f\b/.test(cell.body)) throw new Error(`relevant cell ${cell.ref} holds a spreadsheet formula; not edited`);
  const before = cellText(cell, shared);

  // Map the XLSForm conjuncts onto the compiled XForm's conjuncts.
  const pathOf = new Map<string, string>();
  for (const b of parseXFormXml(compiledXml).binds) if (!pathOf.has(b.shortName)) pathOf.set(b.shortName, b.nodeset);
  const norm = (s: string) => s.replace(/\s+/g, "");
  const asXPath = (s: string) => s.replace(/\$\{([^}]+)\}/g, (m, n: string) => pathOf.get(n.trim()) ?? m);
  const xlsParts = splitXPathConjuncts(before);
  const xformParts = splitXPathConjuncts(patch.before);
  if (xlsParts.length !== xformParts.length) {
    throw new Error(`relevance of ${patch.shortName} has ${xlsParts.length} conjunct(s) in the workbook and ${xformParts.length} in the XForm`);
  }
  const k = xlsParts.findIndex((p) => norm(asXPath(p)) === norm(patch.removedConjunct));
  if (k < 0) throw new Error(`could not find "${patch.removedConjunct}" in the workbook relevance "${before}"`);
  const after = xlsParts.filter((_, i) => i !== k).join(" and ");

  const keep = cell.attrs.replace(/\s+t="[^"]*"/, "");
  const newCell = after
    ? `<c${keep} t="inlineStr"><is><t xml:space="preserve">${escapeXml(after)}</t></is></c>`
    : `<c${keep}/>`;
  const newSheet = sheetXml.slice(0, cell.start) + newCell + sheetXml.slice(cell.end);
  const bytes = rewriteZip(xlsx, entries, comment, new Map([[sheetEntry, strToU8(newSheet)]]));
  return { bytes, sheetEntry, cell: cell.ref, row: row.index, name: patch.shortName, before, after };
}

/** ZIP entry names whose stored bytes differ between two workbooks (for tests and reports). */
export function changedZipEntries(a: Uint8Array, b: Uint8Array): string[] {
  const za = readZip(a);
  const zb = readZip(b);
  const raw = (buf: Uint8Array, e: ZipEntry) => buf.subarray(e.localOffset, e.localEnd);
  const mapB = new Map(zb.entries.map((e) => [e.name, e]));
  const out: string[] = [];
  for (const e of za.entries) {
    const f = mapB.get(e.name);
    if (!f) {
      out.push(e.name);
      continue;
    }
    const x = raw(a, e);
    const y = raw(b, f);
    if (x.length !== y.length || x.some((v, i) => v !== y[i])) out.push(e.name);
  }
  for (const e of zb.entries) if (!za.entries.some((x) => x.name === e.name)) out.push(e.name);
  return out;
}

/** Uncompressed text of one ZIP entry (for tests and reports). */
export function readZipText(xlsx: Uint8Array, name: string): string | null {
  const { entries } = readZip(xlsx);
  const e = entries.find((x) => x.name === name);
  return e ? strFromU8(entryData(xlsx, e)) : null;
}

// ------------------------------------------------------------------------------------------------
// Round-trip verification
// ------------------------------------------------------------------------------------------------

export interface XlsxPatchCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface VerifiedXlsxPatch {
  /** True only when every check passed; `bytes` is then the exact verified artifact. */
  ok: boolean;
  bytes?: Uint8Array;
  edit?: Omit<XlsxRelevantEdit, "bytes">;
  checks: XlsxPatchCheck[];
  gate?: RepairGateResult;
  replay?: XFormEngineReplay[];
  patchedXml?: string;
}

export interface VerifiedXlsxPatchOptions {
  xlsx: Uint8Array;
  fileName: string;
  /** The certified candidate's single relevance edit (`XFormArtifact.patch`). */
  patch: XFormPatchInfo;
  targetOutcomeId: string;
  /** Outcomes the gate allows to change (the candidate's own allowlist). Defaults to the target. */
  allowedChangedOutcomes?: string[];
  /** rxform: XLSForm bytes -> XForm XML (WASM in the browser, Node build in the CLI). */
  convert: (bytes: Uint8Array, fallbackName: string) => Promise<string> | string;
  verifyRepairGate: (input: RepairGateInput) => Promise<RepairGateResult>;
  replay: XFormReplayFn;
}

/**
 * Builds the patched workbook and accepts it only if (1) the rewritten bytes compile with rxform,
 * (2) the compiled XForm differs from the original compilation only in the edited `relevant`
 * attribute, (3) the 3-Check Repair Gate passes (UNSAT / SAT / UNSAT) for the patched workbook's
 * IR against the original workbook's IR, and (4) the Check 2 witness replays in every real engine
 * the host provides: the target is shown and no answer is discarded or skipped.
 */
export async function buildVerifiedPatchedXlsx(opts: VerifiedXlsxPatchOptions): Promise<VerifiedXlsxPatch> {
  const checks: XlsxPatchCheck[] = [];
  const fail = (name: string, detail: string, extra: Partial<VerifiedXlsxPatch> = {}): VerifiedXlsxPatch => {
    checks.push({ name, passed: false, detail });
    return { ok: false, checks, ...extra };
  };
  const base = opts.fileName.replace(/\.[^.]+$/, "");
  let originalXml: string;
  try {
    originalXml = await opts.convert(opts.xlsx, base);
  } catch (err) {
    return fail("Original workbook compiles", err instanceof Error ? err.message : String(err));
  }
  let edit: XlsxRelevantEdit;
  try {
    edit = patchXlsxRelevant(opts.xlsx, opts.patch, originalXml);
  } catch (err) {
    return fail("Single-cell edit", err instanceof Error ? err.message : String(err));
  }
  const { bytes, ...editInfo } = edit;
  checks.push({
    name: "Single-cell edit",
    passed: true,
    detail: `${editInfo.sheetEntry} cell ${editInfo.cell} (row ${editInfo.row}, ${editInfo.name}); all other workbook parts byte-identical`,
  });

  let patchedXml: string;
  try {
    patchedXml = await opts.convert(bytes, base);
  } catch (err) {
    return fail("Patched workbook compiles (rxform)", err instanceof Error ? err.message : String(err), { edit: editInfo });
  }
  checks.push({ name: "Patched workbook compiles (rxform)", passed: true, detail: `${parseXFormXml(patchedXml).bindCount} binds` });

  // (2) The compiled XForm must equal the original compilation with only this bind's relevant changed.
  const compiledRel = parseXFormXml(patchedXml).binds.find((b) => b.nodeset === opts.patch.nodeset)?.relevant ?? null;
  const expectedXml = rewriteBindRelevant(originalXml, opts.patch.nodeset, compiledRel);
  const relMatches = (compiledRel ?? "").replace(/\s+/g, "") === (opts.patch.after ?? "").replace(/\s+/g, "");
  if (!relMatches || expectedXml !== patchedXml) {
    return fail(
      "Compiled XForm differs only in the edited relevant",
      !relMatches ? `compiled relevant is "${compiledRel ?? "(none)"}", expected "${opts.patch.after ?? "(none)"}"` : "other parts of the compiled XForm changed",
      { edit: editInfo, patchedXml }
    );
  }
  checks.push({
    name: "Compiled XForm differs only in the edited relevant",
    passed: true,
    detail: `${opts.patch.nodeset}: relevant="${compiledRel ?? "(removed)"}"`,
  });

  // (3) 3-Check Repair Gate: the downloaded workbook's IR against the original workbook's IR.
  const baselineIR = compileXFormXmlToIR(originalXml, base).ir;
  const patchedIR = compileXFormXmlToIR(patchedXml, `${base}_owner_review`).ir;
  const gate = await opts.verifyRepairGate({
    mode: "dag",
    baselineIR,
    patchedIR,
    targetOutcomeId: opts.targetOutcomeId,
    allowedChangedOutcomes: opts.allowedChangedOutcomes ?? [opts.targetOutcomeId],
  });
  checks.push({
    name: "3-Check Repair Gate on the patched workbook",
    passed: gate.passed,
    detail: gate.checks.map((c) => `Check ${c.checkNumber}: ${c.actual}`).join(" · "),
  });
  if (!gate.passed) return { ok: false, checks, gate, edit: editInfo, patchedXml };

  // (4) Concrete replay of the Check 2 witness on the patched workbook's XForm.
  const witness = gate.checks[1].witnessInputs ?? {};
  const replay = await opts.replay(patchedXml, witness, opts.targetOutcomeId);
  const qualifies =
    replay.length > 0 && replay.every((e) => e.targetVisible && e.hiddenAnswered.length === 0 && e.skipped.length === 0);
  checks.push({
    name: "Check 2 witness replays in real engines",
    passed: qualifies,
    detail: replay
      .map((e) => `${e.engineLabel}: ${opts.targetOutcomeId} ${e.targetVisible ? "shown" : "hidden"}${e.hiddenAnswered.length ? `, discards ${e.hiddenAnswered.join(", ")}` : ""}`)
      .join(" · "),
  });
  if (!qualifies) return { ok: false, checks, gate, replay, edit: editInfo, patchedXml };
  return { ok: true, bytes, edit: editInfo, checks, gate, replay, patchedXml };
}
