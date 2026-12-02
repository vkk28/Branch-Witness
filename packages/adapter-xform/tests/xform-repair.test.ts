/**
 * XForm text-edit helpers, single-clause candidate proposals for WHO 2022 VA v2.0 Id10304_a,
 * and the triage flowchart adapter (interpreter replay + MUS-guided repair synthesis).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { checkDagReachabilityAndMus, disposeZ3, nodeRepairBackend, synthesizeVerifiedRepairs } from "@branchwitness/core";
import {
  compileXFormXmlToIR,
  DEFAULT_EMERGENCY_TRIAGE_FLOW,
  parseXFormXml,
  proposeXFormRepairs,
  replayTriageFlow,
  rewriteBindRelevant,
  splitXPathConjuncts,
  TriageFlowchartAdapter,
} from "../src/index.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const WHO_V2 = fs.readFileSync(path.join(root, "fixtures/who-va/WHO_VA_2022_2_0.xml"), "utf8");
const TARGET_NS = "/data/consented/illhistory/pregnancy_women/Id10304_a";

afterAll(async () => {
  await disposeZ3();
});

describe("XPath conjunct splitting and bind rewriting", () => {
  it("splits top-level and, flattens parenthesised conjunctions, keeps or/functions atomic", () => {
    expect(splitXPathConjuncts("a = 'x' and b = 'y'")).toEqual(["a = 'x'", "b = 'y'"]);
    expect(splitXPathConjuncts("a and (b and c)")).toEqual(["a", "b", "c"]);
    expect(splitXPathConjuncts("a and (b or c)")).toEqual(["a", "(b or c)"]);
    expect(splitXPathConjuncts("a or b and c")).toEqual(["a or b and c"]);
    expect(splitXPathConjuncts("not(a and b) and /data/band = 'and'")).toEqual(["not(a and b)", "/data/band = 'and'"]);
  });

  it("rewrites (and removes) exactly one bind's relevant attribute, escaping XML", () => {
    const xml = '<h><bind nodeset="/d/q" relevant="a" type="string"/><bind nodeset="/d/r" type="string"/></h>';
    expect(rewriteBindRelevant(xml, "/d/q", "x < 2")).toBe(
      '<h><bind nodeset="/d/q" relevant="x &lt; 2" type="string"/><bind nodeset="/d/r" type="string"/></h>'
    );
    expect(rewriteBindRelevant(xml, "/d/q", null)).toBe('<h><bind nodeset="/d/q" type="string"/><bind nodeset="/d/r" type="string"/></h>');
    expect(rewriteBindRelevant(xml, "/d/r", "a")).toBeNull(); // no relevant attribute to edit
    expect(rewriteBindRelevant(xml, "/d/missing", "a")).toBeNull();
  });
});

describe("WHO 2022 VA v2.0: single-clause candidate patches for Id10304_a", () => {
  it("proposes one edit per relevance conjunct in the 3-clause MUS, each removing exactly that guard", async () => {
    const ir = compileXFormXmlToIR(WHO_V2, "WHO_VA_2022_2_0").ir;
    const reach = await checkDagReachabilityAndMus(ir, "Id10304_a");
    expect(reach.status).toBe("UNSAT");
    const proposals = proposeXFormRepairs(
      { id: "WHO_VA_2022_2_0", xml: WHO_V2 },
      { mode: "dag", targetOutcomeId: "Id10304_a", reach, mus: reach.mus! }
    );
    expect(proposals).toHaveLength(3);
    const onTarget = proposals.filter((p) => p.artifact!.patch!.nodeset === TARGET_NS);
    expect(onTarget).toHaveLength(2);
    for (const p of onTarget) {
      const bind = parseXFormXml(p.artifact!.xml).binds.find((b) => b.nodeset === TARGET_NS)!;
      expect(bind.relevant).toBe(p.artifact!.patch!.after);
      expect(splitXPathConjuncts(bind.relevant!)).toHaveLength(1);
    }
    expect(proposals.find((p) => p.artifact!.patch!.shortName === "Id10334")?.strategy).toBe("upstream-guard");
  });
});

describe("Triage flowchart adapter", () => {
  it("interpreter: forward-fill relevance with discarded hidden answers", () => {
    const r = replayTriageFlow(DEFAULT_EMERGENCY_TRIAGE_FLOW, {
      consent_confirmed: "yes",
      pregnant_now: "yes",
      recent_loss: "yes",
    });
    expect(r.visible.pregnant_now).toBe(true);
    expect(r.visible.recent_loss).toBe(false);
    expect(r.hiddenAnswered).toEqual(["recent_loss"]);
    expect(r.visible.sharp_pain_faint).toBe(false);
  });

  it("synthesis: drops one of the target's contradictory rules (certified), rejects the upstream edit on Check 3", async () => {
    const res = await synthesizeVerifiedRepairs({
      backend: nodeRepairBackend,
      adapter: TriageFlowchartAdapter,
      artifact: DEFAULT_EMERGENCY_TRIAGE_FLOW,
      targetOutcomeId: "sharp_pain_faint",
    });
    expect(res.defectVerdict).toBe("CONFIRMED_DEADLOCK");
    expect(res.candidates.filter((c) => c.status === "CERTIFIED")).toHaveLength(2);
    expect(res.candidates.find((c) => c.strategy === "upstream-guard")?.status).toBe("REJECTED_CHECK3");
    // The downstream escalation node was dead too; it is allowed to come back with the target.
    expect(res.certified?.allowedChangedOutcomes).toEqual(["sharp_pain_faint", "urgent_ob_escalation"]);
    const replay = replayTriageFlow(
      res.certified!.artifact!,
      Object.fromEntries(Object.entries(res.certified!.witnessInputs!).map(([k, v]) => [k, String(v)]))
    );
    expect(replay.visible.sharp_pain_faint).toBe(true);
    expect(replay.hiddenAnswered).toEqual([]);
  });
});
