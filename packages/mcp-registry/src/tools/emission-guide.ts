/**
 * yakcc_emission_guide (#1705): how to write a picked atom into a project and how to emit a new one.
 *
 * @decision DEC-MCP-EMISSION-GUIDE-001
 * @title Composition and atom-emission guidance is fetched when needed, not loaded on every request
 * @status accepted (#1705)
 * @rationale
 *   The discovery prompt is read on every turn of every session. In B14, its fixed input on
 *   each request was what kept the hook path above the routed arm's cost. 2.8k of its 4.1k
 *   tokens were the compose-by-reference and atom-triplet sections, which only a request that
 *   writes a picked atom or a new atom uses. They moved to docs/system-prompts/yakcc-emission.md,
 *   which this tool returns. The prompt tells the model to call it, once in a session, before
 *   either. The text is generated from the markdown (scripts/sync-emission-guide.mjs); a test
 *   checks they agree.
 */
import { EMISSION_GUIDE } from "./emission-guide-text.js";
import type { ToolModule } from "./types.js";

export const emissionGuideTool: ToolModule = {
  name: "yakcc_emission_guide",
  description:
    "How to write an atom you picked into the project (by reference with yakcc_reference, or verbatim with yakcc_compile) and how to emit a new atom triplet. Call it once in a session before doing either.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  async handler() {
    return [{ type: "text", text: EMISSION_GUIDE }];
  },
};
