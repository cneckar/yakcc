// SPDX-License-Identifier: Apache-2.0
/**
 * What the hook asks the registry, built from the code an agent writes (#1654), and whether the
 * code is worth asking about at all (#1569's route-by-size rule).
 *
 * @decision DEC-HOOK-CODE-INTENT-001
 * @title The hook's query is a description of the code, not the code; small code is not queried
 * @status accepted (#1654)
 * @rationale
 *   The hook passed the written text as the intent, and Layer 1 limits an intent to 20 words, so
 *   nearly every call ended `intent-too-broad` before the registry was asked. The query is now
 *   the declared function's name as words plus its signature, the deterministic part of #1309's
 *   names (the identifier split is root-names.ts's `words`), without a TypeScript parser: the
 *   hook has a few hundred milliseconds. Code of ROUTE_LINES lines or fewer is written, not looked
 *   up (DEC-V3-DISCOVERY-D4-001 revision 2): the hook stays silent on it.
 */

/** Lines of code at or below which code is written, not looked up (B14's routed threshold). */
export const ROUTE_LINES = 15;

/** The lines of code in a text: neither blank nor only a comment. */
export function codeLines(code: string): number {
  let n = 0;
  let inBlock = false;
  for (const raw of code.split("\n")) {
    const line = raw.trim();
    if (inBlock) {
      if (line.includes("*/")) inBlock = false;
      continue;
    }
    if (line === "" || line.startsWith("//")) continue;
    if (line.startsWith("/*")) {
      if (!line.includes("*/")) inBlock = true;
      continue;
    }
    n++;
  }
  return n;
}

/** Split an identifier into lowercase words (as shave's root-names.ts `words`). */
export function words(id: string): string[] {
  return id
    .replace(/[$_]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length > 1);
}

/** A function the code declares, as the hook describes it. */
export interface CodeIntent {
  /** The function's name. */
  readonly name: string;
  /** `name(params): result`, as written. */
  readonly signature: string;
  /** The query: the name's words, then the signature, at most 20 words. */
  readonly query: string;
}

const DECLARATIONS = [
  // function name(params): result {
  /\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)\s*(?::\s*([^{=]+?))?\s*\{/,
  // const name = (params): result =>   |   const name = async (params) =>
  /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?\(([^)]*)\)\s*(?::\s*([^=]+?))?\s*=>/,
  // const name = function (params): result {
  /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?function\s*\*?\s*\(([^)]*)\)\s*(?::\s*([^{]+?))?\s*\{/,
];

/** The first function the code declares, described as a query; undefined when it declares none. */
export function describeCode(code: string): CodeIntent | undefined {
  let best: { index: number; m: RegExpExecArray } | undefined;
  for (const re of DECLARATIONS) {
    const m = re.exec(code);
    if (m !== null && (best === undefined || m.index < best.index)) best = { index: m.index, m };
  }
  if (best === undefined) return undefined;
  const [, name = "", rawParams = "", rawResult] = best.m;
  const params = rawParams.replace(/\s+/g, " ").trim();
  const result = rawResult?.replace(/\s+/g, " ").trim();
  const signature = `${name}(${params})${result ? `: ${result}` : ""}`;
  const paramWords = params
    .split(",")
    .map((p) => p.split(/[:=?]/)[0]?.trim() ?? "")
    .filter(Boolean)
    .flatMap(words);
  const all = [...words(name), ...(paramWords.length > 0 ? ["from", ...paramWords] : [])];
  const query = `${all.slice(0, 12).join(" ")} ${signature}`.split(/\s+/).slice(0, 20).join(" ");
  return { name, signature, query };
}
