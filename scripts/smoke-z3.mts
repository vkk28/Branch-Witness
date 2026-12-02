import fs from "node:fs";
import {
  discoverDagDivergences,
  checkBmcDeadlocksAndMus,
  verifyRepairGate,
  disposeZ3,
} from "../packages/branchwitness-core/dist/index.js";
import { compileXFormXmlToIR } from "../apps/triage-witness/src/adapter/xlsform-compiler.js";
import {
  compileDungeonWithMeta,
  CryptLockAdapter,
} from "../apps/crypt-lock/src/adapter/cryptlock-adapter.js";
import {
  ROOM_1_SOFTLOCK,
  ROOM_1_NAIVE_CHEAT,
  ROOM_1_KIRO_PATCHED,
  ROOM_2_IMPOSSIBLE_CYCLE,
  ROOM_3_VERIFIED_SANCTUM,
} from "../apps/crypt-lock/src/adapter/presets.js";

async function main() {
  console.log("=== 1. WHO 2022 VA BLIND DIFF (470 BINDS, ZERO HINTS) ===");
  const xml1 = fs.readFileSync("fixtures/who-va/WHO_VA_2022_1_1.xml", "utf8");
  const xml2 = fs.readFileSync("fixtures/who-va/WHO_VA_2022_2_0.xml", "utf8");
  const { ir: ir1 } = compileXFormXmlToIR(xml1, "WHO_VA_2022_1_1");
  const { ir: ir2 } = compileXFormXmlToIR(xml2, "WHO_VA_2022_2_0");
  const diff = await discoverDagDivergences(ir1, ir2);
  console.log(
    `Verdict: ${diff.verdict} | Total checked: ${diff.totalOutcomesChecked} | Skipped identical: ${diff.syntacticallyIdenticalSkipped} | Proven unchanged: ${diff.provenUnchangedCount} | Solve ms: ${diff.totalSolveMs}`
  );
  console.log("Divergences:", JSON.stringify(diff.divergences, null, 2));

  const patchedXml2 = xml2.replace(
    `relevant="selected( /data/consented/illhistory/pregnancy_women/Id10334 ,'yes') and selected( /data/consented/illhistory/pregnancy_women/Id10305 ,'yes')"`,
    `relevant="selected( /data/consented/illhistory/pregnancy_women/Id10304 ,'yes')"`
  );
  const { ir: ir2Patched } = compileXFormXmlToIR(patchedXml2, "WHO_VA_2022_2_0_PATCHED");
  const whoGate = await verifyRepairGate({
    mode: "dag",
    baselineIR: ir2,
    patchedIR: ir2Patched,
    targetOutcomeId: "Id10304_a",
  });
  console.log(
    `\nWHO Repair Gate: passed=${whoGate.passed} | Verdict=${whoGate.verdict} | ms=${whoGate.totalSolveMs}`
  );
  for (const c of whoGate.checks) {
    console.log(`  Check ${c.checkNumber} [${c.passed ? "PASS" : "FAIL"}] (${c.actual}) - ${c.detail}`);
  }

  console.log("\n=== 2. CRYPTLOCK ROOMS (QUOTIENT ZONE BMC + CEGAR + 3-CHECK GATE) ===");
  for (const room of [ROOM_1_SOFTLOCK, ROOM_2_IMPOSSIBLE_CYCLE, ROOM_3_VERIFIED_SANCTUM]) {
    const { ir, meta } = compileDungeonWithMeta(room);
    const res = await checkBmcDeadlocksAndMus(ir);
    console.log(
      `\n[${room.id}] zones=${meta.zones.size} verdict=${res.verdict} kind=${res.deadlockKind} goalReachable=${res.goalReachable} ms=${res.solveMs} cegar=${res.cegarIterations}`
    );
    if (res.trapTrace) {
      const rep = CryptLockAdapter.replay(
        room,
        CryptLockAdapter.extractInputSteps(res.trapTrace, ir)
      );
      console.log(
        `  Trap trace (${res.trapTrace.length} macro / ${rep.allTilePositions.length - 1} tiles):`,
        res.trapTrace.map((s) => s.action),
        `| replay valid: ${rep.valid}`
      );
    }
    if (res.mus) {
      console.log(
        `  MUS (deletionMinimal=${res.mus.isDeletionMinimal}, clauses=${res.mus.clauses.length}):`,
        res.mus.clauses.map((c) => c.label)
      );
    }
  }

  console.log("\n=== 3. CRYPTLOCK ANTI-CHEAT GATE (NAIVE CHEAT vs KIRO REPAIR) ===");
  const cheatGate = await verifyRepairGate({
    mode: "bmc",
    patchedIR: CryptLockAdapter.compileToIR(ROOM_1_NAIVE_CHEAT),
  });
  console.log(
    `Naive Cheat Gate: passed=${cheatGate.passed} | Verdict=${cheatGate.verdict} | ms=${cheatGate.totalSolveMs}`
  );
  for (const c of cheatGate.checks) {
    console.log(`  Check ${c.checkNumber} [${c.passed ? "PASS" : "FAIL"}] (${c.actual}) - ${c.detail}`);
  }

  const patchGate = await verifyRepairGate({
    mode: "bmc",
    patchedIR: CryptLockAdapter.compileToIR(ROOM_1_KIRO_PATCHED),
  });
  console.log(
    `\nKiro Patch Gate: passed=${patchGate.passed} | Verdict=${patchGate.verdict} | ms=${patchGate.totalSolveMs}`
  );
  for (const c of patchGate.checks) {
    console.log(`  Check ${c.checkNumber} [${c.passed ? "PASS" : "FAIL"}] (${c.actual}) - ${c.detail}`);
  }

  await disposeZ3();
  console.log("\nClean exit after disposeZ3()!");
}

main().catch(async (err) => {
  console.error(err);
  await disposeZ3();
  process.exit(1);
});
