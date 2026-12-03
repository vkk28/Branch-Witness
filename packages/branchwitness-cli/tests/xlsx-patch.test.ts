/**
 * Surgical .xlsx relevant-cell patching with the mandatory round trip (rxform recompile, 3-check
 * gate against the original workbook, real-engine replay) on the official WHO 2022 VA v2.0 workbook.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { disposeZ3, verifyRepairGate } from "@branchwitness/core";
import {
  buildVerifiedPatchedXlsx,
  changedZipEntries,
  parseXFormXml,
  patchXlsxRelevant,
  readZipText,
  splitXPathConjuncts,
  type XFormPatchInfo,
} from "@branchwitness/adapter-xform";
import { convertXlsxBytesViaRxform } from "../src/artifact-loader.js";
import { replayWitnessInRxEvalNode } from "../src/xform-replay.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const XLSX = new Uint8Array(fs.readFileSync(path.join(root, "fixtures/who-va/WHO_VA_2022_2_0.xlsx")));
const NS = "/data/consented/illhistory/pregnancy_women";
const xml = convertXlsxBytesViaRxform(XLSX, "WHO_VA_2022_2_0");

afterAll(async () => {
  await disposeZ3();
});

const targetPatch: XFormPatchInfo = {
  nodeset: `${NS}/Id10304_a`,
  shortName: "Id10304_a",
  before: `selected( ${NS}/Id10334 ,'yes') and selected( ${NS}/Id10305 ,'yes')`,
  after: `selected( ${NS}/Id10305 ,'yes')`,
  removedConjunct: `selected( ${NS}/Id10334 ,'yes')`,
};

const verify = (patch: XFormPatchInfo, allowed?: string[]) =>
  buildVerifiedPatchedXlsx({
    xlsx: XLSX,
    fileName: "WHO_VA_2022_2_0.xlsx",
    patch,
    targetOutcomeId: "Id10304_a",
    allowedChangedOutcomes: allowed,
    convert: convertXlsxBytesViaRxform,
    verifyRepairGate,
    replay: replayWitnessInRxEvalNode,
  });

describe("surgical .xlsx relevant-cell patch", () => {
  it("rewrites exactly one cell of the survey sheet and leaves every other ZIP entry byte-identical", () => {
    const edit = patchXlsxRelevant(XLSX, targetPatch, xml);
    expect(edit).toMatchObject({
      sheetEntry: "xl/worksheets/sheet1.xml",
      cell: "D386",
      row: 386,
      before: "selected(${Id10334},'yes') and selected(${Id10305},'yes')",
      after: "selected(${Id10305},'yes')",
    });
    expect(changedZipEntries(XLSX, edit.bytes)).toEqual(["xl/worksheets/sheet1.xml"]);
    const before = readZipText(XLSX, "xl/worksheets/sheet1.xml")!;
    const after = readZipText(edit.bytes, "xl/worksheets/sheet1.xml")!;
    const cellRe = /<c r="D386"[^>]*?(?:\/>|>[\s\S]*?<\/c>)/;
    expect(after.replace(cellRe, "")).toBe(before.replace(cellRe, ""));
    expect(after.match(cellRe)![0]).toContain("selected(${Id10305},'yes')");
  });

  it("refuses an edit that does not match the workbook's relevance text", () => {
    expect(() => patchXlsxRelevant(XLSX, { ...targetPatch, removedConjunct: `selected( ${NS}/Id10999 ,'yes')` }, xml)).toThrow(
      /could not find/
    );
  });

  it("accepts the patched workbook only after rxform recompile, the 3-check gate, and an rxeval replay", async () => {
    const res = await verify(targetPatch);
    expect(res.checks.map((c) => [c.name, c.passed])).toEqual([
      ["Single-cell edit", true],
      ["Patched workbook compiles (rxform)", true],
      ["Compiled XForm differs only in the edited relevant", true],
      ["3-Check Repair Gate on the patched workbook", true],
      ["Check 2 witness replays in real engines", true],
    ]);
    expect(res.ok).toBe(true);
    expect(res.gate!.checks.map((c) => c.actual)).toEqual(["UNSAT", "SAT", "UNSAT"]);
    expect(res.gate!.checks[2].detail).toContain("469/469");
    expect(res.replay![0].targetVisible).toBe(true);
  });

  it("rejects (and returns no bytes for) an edit that changes other questions: Check 3", async () => {
    // The MUS's upstream clause: drop "Id10305 != yes" from Id10334 (changes when Id10334 is asked).
    const before = parseXFormXml(xml).binds.find((b) => b.nodeset === `${NS}/Id10334`)!.relevant!;
    const parts = splitXPathConjuncts(before);
    const k = parts.findIndex((p) => p.includes("Id10305"));
    const upstream: XFormPatchInfo = {
      nodeset: `${NS}/Id10334`,
      shortName: "Id10334",
      before,
      after: parts.filter((_, i) => i !== k).join(" and "),
      removedConjunct: parts[k],
    };
    const res = await verify(upstream);
    expect(res.checks.slice(0, 3).every((c) => c.passed)).toBe(true); // the edit itself round-trips
    expect(res.checks[3]).toMatchObject({ name: "3-Check Repair Gate on the patched workbook", passed: false });
    expect(res.gate!.checks[2].actual).toBe("SAT");
    expect(res.ok).toBe(false);
    expect(res.bytes).toBeUndefined();
  });

  it("`branchwitness repair --write out.xlsx` writes the verified workbook", () => {
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "bw-xlsx-")), "WHO_VA_2022_2_0_owner_review.xlsx");
    const r = spawnSync(
      process.execPath,
      [path.join(root, "packages/branchwitness-cli/dist/cli.js"), "repair", "fixtures/who-va/WHO_VA_2022_2_0.xlsx", "--target", "Id10304_a", "--write", out],
      { cwd: root, encoding: "utf8", timeout: 300_000 }
    );
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("[PASS] 3-Check Repair Gate on the patched workbook");
    expect(r.stdout).toContain("Wrote verified patched workbook");
    expect(changedZipEntries(XLSX, new Uint8Array(fs.readFileSync(out)))).toEqual(["xl/worksheets/sheet1.xml"]);
  });
});
