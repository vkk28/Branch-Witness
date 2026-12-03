/**
 * select_multiple (`<select>`) vs select_one (`<select1>`) semantics in the shared XForm compiler:
 * per-option Booleans, `count-selected`, choice-list typos, forward fill, dynamic itemsets, and
 * witnesses serialized as space-separated answers that the real rxeval engine accepts.
 */
import { afterAll, describe, expect, it } from "vitest";
import { checkDagReachabilityAndMus, disposeZ3, scanDagReachability } from "@branchwitness/core";
import {
  compileXFormXmlToIR,
  MULTI_SELECT_SEP,
  parseXFormXml,
  xformWitnessAnswers,
} from "@branchwitness/adapter-xform";
import { replayWitnessInRxEvalNode } from "../src/xform-replay.js";

afterAll(async () => {
  await disposeZ3();
});

/** A small XForm with a select_multiple `sym` (static itemset), a select_one `one`, and a dynamic select. */
function form(binds: string): string {
  return `<?xml version="1.0"?>
<h:html xmlns="http://www.w3.org/2002/xforms" xmlns:h="http://www.w3.org/1999/xhtml" xmlns:jr="http://openrosa.org/javarosa" xmlns:odk="http://www.opendatakit.org/xforms">
  <h:head>
    <h:title>sm</h:title>
    <model odk:xforms-version="1.0.0">
      <instance>
        <data id="sm">
          <consent/><sym/><one/><dyn/><both/><two_plus/><all_four/><pig/><only_a/><a_and_b_exact/><dyn_z/><meta><instanceID/></meta>
        </data>
      </instance>
      <instance id="symptoms">
        <root>
          <item><label>Fever</label><name>fever</name></item>
          <item><label>Cough</label><name>cough</name></item>
          <item><label>Rash</label><name>rash</name></item>
        </root>
      </instance>
      <instance id="places">
        <root>
          <item><label>Home</label><name>home</name><region>n</region></item>
          <item><label>Clinic</label><name>clinic</name><region>s</region></item>
        </root>
      </instance>
      <bind nodeset="/data/consent" type="string"/>
      <bind nodeset="/data/sym" type="string" relevant=" /data/consent  = 'yes'"/>
      <bind nodeset="/data/one" type="string"/>
      <bind nodeset="/data/dyn" type="string"/>
      ${binds}
      <bind jr:preload="uid" nodeset="/data/meta/instanceID" readonly="true()" type="string"/>
    </model>
  </h:head>
  <h:body>
    <select1 ref="/data/consent"><label>Consent</label><item><label>Yes</label><value>yes</value></item><item><label>No</label><value>no</value></item></select1>
    <select ref="/data/sym"><label>Symptoms</label><itemset nodeset="instance('symptoms')/root/item"><value ref="name"/><label ref="label"/></itemset></select>
    <select1 ref="/data/one"><label>One</label><item><label>A</label><value>a</value></item><item><label>B</label><value>b</value></item></select1>
    <select ref="/data/dyn"><label>Dynamic</label><itemset nodeset="instance('places')/root/item[region = 'n']"><value ref="name"/><label ref="label"/></itemset></select>
    <input ref="/data/both"><label>both</label></input>
    <input ref="/data/two_plus"><label>two plus</label></input>
    <input ref="/data/all_four"><label>all four</label></input>
    <input ref="/data/pig"><label>pig</label></input>
    <input ref="/data/only_a"><label>only a</label></input>
    <input ref="/data/a_and_b_exact"><label>a and b exact</label></input>
    <input ref="/data/dyn_z"><label>dyn z</label></input>
  </h:body>
</h:html>`;
}

const XML = form(`
      <bind nodeset="/data/both" type="string" relevant="selected( /data/sym , 'fever') and selected( /data/sym , 'cough')"/>
      <bind nodeset="/data/two_plus" type="string" relevant="count-selected( /data/sym ) &gt;= 2 and not(selected( /data/sym , 'rash'))"/>
      <bind nodeset="/data/all_four" type="string" relevant="count-selected( /data/sym ) &gt; 3"/>
      <bind nodeset="/data/pig" type="string" relevant="selected( /data/sym , 'pig')"/>
      <bind nodeset="/data/only_a" type="string" relevant="selected( /data/one , 'a') and selected( /data/one , 'b')"/>
      <bind nodeset="/data/a_and_b_exact" type="string" relevant=" /data/sym  = 'fever' and selected( /data/sym , 'cough')"/>
      <bind nodeset="/data/dyn_z" type="string" relevant="selected( /data/dyn , 'zzz') and /data/consent  = 'no' and selected( /data/sym , 'fever')"/>`);

describe("select_multiple modeling", () => {
  const { ir, summary } = compileXFormXmlToIR(XML, "sm");

  it("parses <select> and <select1> separately and resolves static vs dynamic itemsets", () => {
    expect(summary.selects["/data/sym"]).toEqual({ kind: "select", choices: ["fever", "cough", "rash"], static: true });
    expect(summary.selects["/data/one"]).toEqual({ kind: "select1", choices: ["a", "b"], static: true });
    expect(summary.selects["/data/dyn"]).toMatchObject({ kind: "select", static: false });
    expect(ir.vars.map((v) => v.name)).toEqual(expect.arrayContaining([`sym${MULTI_SELECT_SEP}fever`, `sym${MULTI_SELECT_SEP}cough`, `sym${MULTI_SELECT_SEP}rash`]));
  });

  it("two options of one select_multiple can both be ticked (SAT), unlike a select_one (UNSAT)", async () => {
    const both = await checkDagReachabilityAndMus(ir, "both");
    expect(both.status).toBe("SAT");
    const one = await checkDagReachabilityAndMus(ir, "only_a");
    expect(one.status).toBe("UNSAT");
  });

  it("count-selected is the number of ticked options, bounded by a static list", async () => {
    const two = await checkDagReachabilityAndMus(ir, "two_plus");
    expect(two.status).toBe("SAT");
    expect(two.minimizedInputs).toMatchObject({ "sym#fever": true, "sym#cough": true });
    expect(two.minimizedInputs?.["sym#rash"]).toBeUndefined();
    expect((await checkDagReachabilityAndMus(ir, "all_four")).status).toBe("UNSAT");
  });

  it("an option missing from a static choice list can never be ticked (choice-code typo)", async () => {
    const r = await checkDagReachabilityAndMus(ir, "pig");
    expect(r.status).toBe("UNSAT");
    expect(r.mus?.clauses.map((c) => c.id)).toEqual(["rel_pig_c1"]);
  });

  it("whole-value equality means exactly that option, so it conflicts with ticking another", async () => {
    expect((await checkDagReachabilityAndMus(ir, "a_and_b_exact")).status).toBe("UNSAT");
  });

  it("forward fill: options of a hidden select_multiple stay unticked", async () => {
    // dyn_z needs consent = 'no', but sym (and so sym#fever) is only answerable when consent = 'yes'.
    const r = await checkDagReachabilityAndMus(ir, "dyn_z");
    expect(r.status).toBe("UNSAT");
    const relaxed = form(`
      <bind nodeset="/data/both" type="string"/><bind nodeset="/data/two_plus" type="string"/><bind nodeset="/data/all_four" type="string"/>
      <bind nodeset="/data/pig" type="string"/><bind nodeset="/data/only_a" type="string"/><bind nodeset="/data/a_and_b_exact" type="string"/>
      <bind nodeset="/data/dyn_z" type="string" relevant="selected( /data/dyn , 'zzz')"/>`);
    // A dynamic itemset is not assumed complete, so an unknown option stays possible.
    expect((await checkDagReachabilityAndMus(compileXFormXmlToIR(relaxed, "sm2").ir, "dyn_z")).status).toBe("SAT");
  });

  it("serializes ticked options as one space-separated answer in choice order", () => {
    const out = xformWitnessAnswers({ consent: "yes", "sym#cough": true, "sym#fever": true, "sym#rash": false, sym: "__multi__" }, parseXFormXml(XML));
    expect(out).toEqual({ answers: { consent: "yes", sym: "fever cough" }, unresolved: [] });
    expect(xformWitnessAnswers({ "dyn#__unlisted__": true }, XML).unresolved).toHaveLength(1);
  });

  it("the multi-option witness replays in milkway/rxeval: the question is shown and no answer is discarded", async () => {
    for (const target of ["both", "two_plus"]) {
      const r = await checkDagReachabilityAndMus(ir, target);
      const [rx] = await replayWitnessInRxEvalNode(XML, r.minimizedInputs ?? {}, target);
      expect(rx.targetVisible).toBe(true);
      expect(rx.hiddenAnswered).toEqual([]);
      expect(rx.skipped).toEqual([]);
    }
    // Real negative: ticking only fever keeps `both` hidden in the engine.
    const [neg] = await replayWitnessInRxEvalNode(XML, { consent: "yes", "sym#fever": true }, "both");
    expect(neg.targetVisible).toBe(false);
  });

  it("scan reports exactly the impossible questions", async () => {
    const scan = await scanDagReachability(ir);
    expect(scan.unreachable.map((u) => u.outcomeId).sort()).toEqual(["a_and_b_exact", "all_four", "dyn_z", "only_a", "pig"]);
  });
});
