/**
 * Lazily loaded wrapper for the 3-Domain Skeleton Explorer: keeps the explorer and the sister
 * app's grid-room adapter out of the first-paint bundle.
 */
import React, { useMemo } from "react";
import type { RepairSolverBackend } from "@branchwitness/core/browser";
import {
  compileTriageFlowchartToIR,
  TriageFlowchartAdapter,
  type TriageFlowchartSpec,
} from "@branchwitness/adapter-xform";
import { CryptLockAdapter, ROOM_1_SOFTLOCK } from "@branchwitness/adapter-cryptlock";
import { SkeletonExplorer, type SkeletonDomain } from "@branchwitness/skeleton-explorer";

const ExplorerDrawer: React.FC<{ backend: RepairSolverBackend; flow: TriageFlowchartSpec; onClose: () => void }> = ({
  backend,
  flow,
  onClose,
}) => {
  const domains: SkeletonDomain[] = useMemo(
    () => [
      {
        id: "triage-flowchart",
        domain: "Clinical triage flowchart",
        adapterName: TriageFlowchartAdapter.name,
        artifactLabel: flow.name,
        ir: compileTriageFlowchartToIR(flow),
      },
      {
        id: "cryptlock",
        domain: "2D grid puzzle (sister app CryptLock)",
        adapterName: "CryptLock grid-room adapter",
        artifactLabel: `${ROOM_1_SOFTLOCK.width}x${ROOM_1_SOFTLOCK.height} room, Room 1 preset`,
        ir: CryptLockAdapter.compileToIR(ROOM_1_SOFTLOCK),
      },
    ],
    [flow]
  );
  return <SkeletonExplorer backend={backend} hostDomains={domains} onClose={onClose} />;
};

export default ExplorerDrawer;
