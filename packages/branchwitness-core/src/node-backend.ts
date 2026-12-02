/**
 * Node.js `RepairSolverBackend`: runs repair synthesis directly on the in-process Z3 runtime
 * (CLI, MCP, tests). Browsers pass a `Z3WorkerClient` instead, which has the same methods.
 */
import type { RepairSolverBackend } from "./repair-synthesis.js";
import { checkBmcDeadlocksAndMus, checkDagReachabilityAndMus, verifyRepairGate } from "./solver.js";

export const nodeRepairBackend: RepairSolverBackend = {
  checkBmcDeadlocksAndMus,
  checkDagReachabilityAndMus,
  verifyRepairGate,
};
