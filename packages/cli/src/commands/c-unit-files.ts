// SPDX-License-Identifier: Apache-2.0
/**
 * A raised C unit's roots as one stored module file (#2130 ask 5): the closure of the roots that
 * emit to TypeScript, with the unit's statics and the C memory, as CommonJS. Stored with the
 * package's behavior (DEC-MCP-BEHAVIOR-BUILD-001), it is what a reader of the commons runs and
 * writes for a C root that reads memory: the root catalog's text for a root holds no statics.
 */
import { collectClosure, resolveGraphRoot } from "@yakcc/compile";
import { emitClosure } from "@yakcc/duc";
import { declaredBigints, stripTypes } from "@yakcc/mcp-registry/behavior";
import type { Registry } from "@yakcc/registry";

/** A stored module file: its code, and which parameters of each export are 64-bit (bigint). */
export interface CUnitFile {
  readonly js: string;
  readonly deps: Readonly<Record<string, string>>;
  readonly bigints?: Readonly<Record<string, readonly boolean[]>>;
}

/** Whether a catalog file is a C or C++ source: its roots read the C memory. */
export const isCSource = (file: string): boolean => /\.(c|h|cc|cpp|cxx|hpp)$/i.test(file);

/**
 * Each C unit file's roots that emit to TypeScript, as one CommonJS module file under the key the
 * module tools read (`<pkg>/<file>`). A root that does not emit (one that needs the C library's
 * startup, or a system call) is left out, and counted. Stops starting units after `budgetMs`.
 */
export async function cUnitFiles(
  registry: Registry,
  pkg: string,
  roots: readonly { readonly file: string; readonly name: string }[],
  budgetMs = 120_000,
): Promise<{
  files: Record<string, CUnitFile>;
  emitted: number;
  refused: number;
  unstarted: number;
}> {
  const start = Date.now();
  const files: Record<string, CUnitFile> = {};
  let emitted = 0;
  let refused = 0;
  let unstarted = 0;
  const byFile = new Map<string, string[]>();
  for (const r of roots)
    if (isCSource(r.file)) byFile.set(r.file, [...(byFile.get(r.file) ?? []), r.name]);
  for (const [file, names] of byFile) {
    if (Date.now() - start > budgetMs) {
      unstarted += names.length;
      continue;
    }
    const ok: Awaited<ReturnType<typeof resolveGraphRoot>>[] = [];
    const okNames: string[] = [];
    for (const name of names) {
      try {
        const ref = await resolveGraphRoot(registry, `${pkg}/${file}#${name}`);
        emitClosure(await collectClosure(registry, [ref]), "ts", { name });
        ok.push(ref);
        okNames.push(name);
      } catch {
        refused++;
      }
    }
    if (ok.length === 0) continue;
    let text: string;
    try {
      const [out] = emitClosure(await collectClosure(registry, ok), "ts", { name: "closure" });
      if (out === undefined) throw new Error("no file");
      text = String(out.contents);
    } catch {
      refused += ok.length;
      continue;
    }
    const module = commonJs(text);
    if (module === null) {
      refused += ok.length;
      continue;
    }
    const bigints: Record<string, boolean[]> = {};
    for (const n of okNames) {
      const b = declaredBigints(text, n);
      if (b !== undefined) bigints[n] = b;
    }
    files[`${pkg}/${file}`] = {
      js: module,
      deps: {},
      ...(Object.keys(bigints).length > 0 ? { bigints } : {}),
    };
    emitted += ok.length;
  }
  return { files, emitted, refused, unstarted };
}

/** An emitted closure's TypeScript as a CommonJS module of its exports; null if it imports. */
export function commonJs(text: string): string | null {
  if (/^import\s/m.test(text)) return null;
  const names: string[] = [];
  const body = text
    .replace(/^export \{([^}]*)\};?[ \t]*\n?/gm, (_m, list: string) => {
      for (const part of list.split(",")) {
        const n = part.trim();
        if (/^[A-Za-z_$][\w$]*$/.test(n)) names.push(n);
      }
      return "";
    })
    .replace(
      /^export (?:(async )?function\*?\s+([A-Za-z_$][\w$]*)|(const|let|class)\s+([A-Za-z_$][\w$]*))/gm,
      (m, _a, fn: string | undefined, _k, v: string | undefined) => {
        names.push((fn ?? v) as string);
        return m.slice("export ".length);
      },
    );
  if (/^export\s/m.test(body)) return null;
  // As the package route stores a file (behavior-build): its definitions in `module.__picked`.
  const unique = [...new Set(names)];
  return `${stripTypes(body)}\nmodule.exports = { ${unique.join(", ")} };\nmodule.__picked = { ${unique.map((n) => `${JSON.stringify(n)}: ${n}`).join(", ")} };\n`;
}
