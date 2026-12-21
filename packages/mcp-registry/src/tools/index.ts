/**
 * Tool registry — re-exports all MCP tool modules as a single array.
 *
 * @decision DEC-MCP-TOOLS-REGISTRY-020
 * @title TOOLS array as the single authority for registered tool modules
 * @status decided (wi-944, bite 2)
 * @rationale
 *   The bite-3 stdio server iterates this array to register tools with the MCP
 *   SDK. Keeping a single ordered array here prevents the server from having to
 *   enumerate individual modules. Adding a new tool requires only appending to
 *   this array — no other file needs to change except the server entry in bite 3.
 *   Sacred Practice #12: one authority per operational fact.
 *
 * Implements: yakcc#944
 */

import { checkDuplicatesTool } from "./check-duplicates.js";
import { compileTool } from "./compile.js";
import { emissionGuideTool } from "./emission-guide.js";
import { feedbackTool } from "./feedback.js";
import { getAtom } from "./get-atom.js";
import { getProvenance } from "./get-provenance.js";
import { getShaveStatus } from "./get-shave-status.js";
import { getSpec } from "./get-spec.js";
import { listSpecs } from "./list-specs.js";
import { lookupTool } from "./lookup.js";
import { findModulesTool, getModuleTool } from "./modules.js";
import { referenceTool } from "./reference.js";
import { requestShave } from "./request-shave.js";
import { resolveTool } from "./resolve.js";
import { searchAtoms } from "./search-atoms.js";
import { submitAtom } from "./submit-atom.js";
import type { ToolModule } from "./types.js";

export {
  checkDuplicatesTool,
  makeCheckDuplicatesTool,
} from "./check-duplicates.js";
export { compileTool } from "./compile.js";
export { emissionGuideTool } from "./emission-guide.js";
export { feedbackTool, makeFeedbackTool, parseClaim, parseFeedback } from "./feedback.js";
export { getAtom } from "./get-atom.js";
export { getProvenance } from "./get-provenance.js";
export { getShaveStatus } from "./get-shave-status.js";
export { getSpec } from "./get-spec.js";
export { listSpecs } from "./list-specs.js";
export { LOOKUP_BUDGET_MS, lookupMode, lookupTool, makeLookupTool } from "./lookup.js";
export {
  findModulesTool,
  getModuleTool,
  makeFindModulesTool,
  makeGetModuleTool,
} from "./modules.js";
export { referenceTool } from "./reference.js";
export { requestShave } from "./request-shave.js";
export { resolveTool } from "./resolve.js";
export { searchAtoms } from "./search-atoms.js";
export { submitAtom } from "./submit-atom.js";
export type { ToolModule } from "./types.js";

/**
 * Ordered registry of all 11 tool modules.
 * The bite-3 stdio server iterates this array to register with the MCP SDK.
 * resolveTool added per wi-953 (DEC-HOOK-PROACTIVE-A-001).
 * compileTool added per wi-1007 (DEC-MCP-COMPILE-EXEC-1007-001).
 * referenceTool added per wi-1047 (DEC-COMPOSE-BY-REF-REFERENCE-TOOL-001).
 * findModulesTool and getModuleTool added by lane:reuse (DEC-MCP-MODULES-001).
 * checkDuplicatesTool added by lane:reuse (DEC-MCP-CHECK-DUPLICATES-001).
 * lookupTool added by lane:reuse (DEC-MCP-LOOKUP-001, #2347); what is listed by default is
 * tool-list.ts's DEFAULT_TOOLS.
 */
export const TOOLS: ToolModule[] = [
  lookupTool,
  resolveTool,
  compileTool,
  referenceTool,
  searchAtoms,
  getAtom,
  listSpecs,
  getSpec,
  submitAtom,
  requestShave,
  getShaveStatus,
  getProvenance,
  findModulesTool,
  getModuleTool,
  checkDuplicatesTool,
  emissionGuideTool,
  feedbackTool,
];
