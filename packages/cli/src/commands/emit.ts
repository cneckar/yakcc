// SPDX-License-Identifier: Apache-2.0
/**
 * `yakcc emit <root>… --target <t> [-o <dir>] [--registry <p>] [--emit obj] [--native-target <t>]
 *   [--export <name>]… [--signature <name>=<in>,<in>:<out>]… [--improved] [--slice-members] [--strict]`
 * (#1651): a registry root and its closure, or the union of several roots' as one library, emitted
 * to a backend: ts, llvm, native, wasm-gc, jvm, python, go or rust.
 *
 * A root is a graph root, a contract (spec hash), `<spec>:<root>`, or a block id (what `yakcc query`
 * prints, #1819), in full or by a prefix that
 * names one, or a root catalog id `<pkg>/<file>#<name>`, which also names the definition's module
 * (#1958). A root that is a module's statements exports the names it declares, or those `--export`
 * chooses; `--signature` gives an export's types where its contract does not (WasmGC, JVM). The
 * closure is collected by following the stored links (collectClosure); a closure
 * with a hole fails with its holes, and a backend that cannot lower a construct refuses. The same
 * roots and target give the same bytes. `--slice-members` leaves out the class members the closure
 * cannot reach (DEC-EMIT-MEMBER-SLICE-001), opt-in until a recorded benchmark shows a task it moves.
 * `--strict` (ts, #2348): the text `tsc --strict` accepts, each declaration it cannot type given
 * `any` (strictTypeScript), or a refusal with the checker's error. TypeScript begins with a header
 * naming each root (hashes, contract, verification) and is recorded in `yakcc.lock.json` beside it.
 * A value TypeScript uses once is written where it is used (inlineSingleUse).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import {
  type ClosureHole,
  ClosureHolesError,
  type GraphRootRef,
  collectClosure,
  graphSubstitutions,
  resolveGraphRoot,
} from "@yakcc/compile";
import {
  EMIT_TARGETS,
  type EmitTarget,
  type StrictReport,
  StrictTypeScriptError,
  closureReaches,
  emitClosure,
  exportedInPlace,
  readableText,
  storedFunctions,
} from "@yakcc/duc";
import { type RegistryOptions, openRegistry } from "@yakcc/registry";
import type { Logger } from "../index.js";
import { LOCK_FILE, lockText, provenanceHeader, rootProvenance } from "./emit-provenance.js";
import { DEFAULT_REGISTRY_PATH } from "./registry-init.js";

export interface EmitOptions {
  readonly embeddings?: RegistryOptions["embeddings"];
}

export async function emit(
  argv: readonly string[],
  logger: Logger,
  opts?: EmitOptions,
): Promise<number> {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...argv],
      options: {
        target: { type: "string", short: "t" },
        out: { type: "string", short: "o" },
        registry: { type: "string", short: "r" },
        name: { type: "string" },
        emit: { type: "string" },
        "native-target": { type: "string" },
        export: { type: "string", multiple: true },
        signature: { type: "string", multiple: true },
        improved: { type: "boolean" },
        "slice-members": { type: "boolean" },
        strict: { type: "boolean" },
      },
      allowPositionals: true,
    });
  } catch (e) {
    logger.error(`error: ${(e as Error).message}`);
    return 1;
  }
  const target = parsed.values.target as string | undefined;
  if (target === undefined || !(EMIT_TARGETS as readonly string[]).includes(target)) {
    logger.error(
      `error: yakcc emit needs --target <${EMIT_TARGETS.join("|")}>${target !== undefined ? ` (got ${target})` : ""}`,
    );
    return 1;
  }
  const emitMode = parsed.values.emit as string | undefined;
  if (emitMode !== undefined && emitMode !== "obj") {
    logger.error(`error: --emit takes obj (got ${emitMode})`);
    return 1;
  }
  const strict = parsed.values.strict === true;
  if (strict && target !== "ts") {
    logger.error(`error: --strict is for --target ts (got ${target})`);
    return 1;
  }
  if (parsed.positionals.length === 0) {
    logger.error("error: yakcc emit needs a root: yakcc emit <root>… --target <t>");
    return 1;
  }
  // `--signature <name>=<in>,<in>:<out>`: an export's types, where its contract does not give them.
  const signatures: Record<string, { inputs: string[]; output?: string }> = {};
  for (const text of (parsed.values.signature as string[] | undefined) ?? []) {
    const m = text.match(/^([A-Za-z_$][\w$]*)=([^:]*)(?::(.+))?$/);
    if (m === null) {
      logger.error(`error: --signature takes <name>=<in>,<in>:<out> (got ${text})`);
      return 1;
    }
    const inputs = (m[2] as string).split(",").filter((t) => t !== "");
    signatures[m[1] as string] = m[3] !== undefined ? { inputs, output: m[3] } : { inputs };
  }
  const chosen = parsed.values.export as string[] | undefined;
  const registryPath = (parsed.values.registry as string | undefined) ?? DEFAULT_REGISTRY_PATH;
  const registry = await openRegistry(registryPath, { embeddings: opts?.embeddings }).catch(
    (err: unknown) => {
      logger.error(`error: failed to open registry at ${registryPath}: ${String(err)}`);
      return null;
    },
  );
  if (registry === null) return 1;
  try {
    const roots: GraphRootRef[] = [];
    for (const text of parsed.positionals) roots.push(await resolveGraphRoot(registry, text));
    // `--improved` (#1694 phase 2): the closure with the improvements the default policy takes
    // (fixes and attestations, checked or better) in place of what they improve.
    const improved =
      parsed.values.improved === true ? await graphSubstitutions(registry, roots) : undefined;
    for (const r of improved?.taken ?? [])
      logger.log(
        `took ${r.improves.slice(0, 12)} → ${r.by.slice(0, 12)}  ${r.kinds.join(", ")} [${r.status}]  id=${r.id.slice(0, 12)}`,
      );
    const closure = await collectClosure(registry, roots, {
      ...(chosen !== undefined ? { exports: chosen } : {}),
      ...(Object.keys(signatures).length > 0 ? { signatures } : {}),
      ...(improved !== undefined ? { substitutions: improved.map } : {}),
      ...(parsed.values["slice-members"] === true ? { sliceMembers: true } : {}),
      onMemberSlice: (slice) => {
        for (const d of slice.dropped)
          logger.log(
            `left out ${d.members.length} member(s) of ${d.className}: ${d.members.join(", ")}`,
          );
        if (slice.refused !== undefined) logger.log(`kept every class member: ${slice.refused}`);
      },
    });
    const out = (parsed.values.out as string | undefined) ?? "yakcc-emit";
    const name = parsed.values.name as string | undefined;
    const nativeTarget = parsed.values["native-target"] as string | undefined;
    const files = emitClosure(closure, target as EmitTarget, {
      ...(name !== undefined ? { name } : {}),
      ...(nativeTarget !== undefined ? { nativeTarget } : {}),
      ...(emitMode === "obj" ? { emit: "obj" as const } : {}),
    });
    // TypeScript is written as a user receives it (readableText, #2348): the same function writes
    // what `yakcc_get_module` puts in a file, so a fetch writes the bytes emit writes. With `--strict`
    // it is checked before anything is written, and the text must lift back to the stored graphs:
    // a refusal leaves no file behind.
    // A surface from a declarations record the body does not type-check against: the text as its
    // contracts type it, and the checker's reason said (DEC-CONTRACT-DECLARATIONS-001 point 6).
    // A strict text that is a fallback (the text without its joins written as returns, or the
    // emitter's) is said on a line of its own, which every check reading `--strict` counts as a
    // strict refusal (the steward, #1667 12-28 19:45).
    const readableOrUndeclared = (f: (typeof files)[number], check: boolean): string => {
      const text = f.contents as string;
      const stored = storedFunctions(f.from ?? closure);
      const said = (report: StrictReport, t: string): string => {
        if (report.budget !== undefined) logger.log(`readable budget: ${f.path}: ${report.budget}`);
        if (report.fallback !== undefined)
          logger.log(
            `strict fallback: ${f.path} is written without the readable rewrites tsc --strict refuses: ${report.fallback}`,
          );
        return t;
      };
      try {
        const report: StrictReport = {};
        return said(report, readableText(text, f.path, stored, check, report));
      } catch (e) {
        if (!(e instanceof StrictTypeScriptError) || f.undeclared === undefined) throw e;
        logger.log(
          `the declared surface does not type-check, written as the contracts state it: ${e.message}`,
        );
        const report: StrictReport = {};
        return said(report, readableText(f.undeclared, f.path, stored, check, report));
      }
    };
    const checked =
      target === "ts"
        ? files.map((f) =>
            f.path.endsWith(".ts") && typeof f.contents === "string"
              ? {
                  ...f,
                  // The roots exported where they are declared (exportedInPlace), as a fetch writes them.
                  contents: exportedInPlace(readableOrUndeclared(f, strict)),
                }
              : f,
          )
        : files;
    // TypeScript carries its provenance (#2348): a header naming each root, and a lock entry.
    const provenance =
      target === "ts"
        ? await Promise.all(
            parsed.positionals.map((text, i) => {
              const ref = roots[i] as GraphRootRef;
              const name = text.includes("#")
                ? text.slice(text.lastIndexOf("#") + 1)
                : (closure.exports[i] ?? closure.exports[0] ?? "root");
              return rootProvenance(registry, text, ref, name);
            }),
          )
        : [];
    const regenerate = [
      "yakcc emit",
      ...parsed.positionals,
      "--target ts",
      ...(strict ? ["--strict"] : []),
      ...(chosen ?? []).map((e) => `--export ${e}`),
      ...(parsed.values["slice-members"] === true ? ["--slice-members"] : []),
      ...(parsed.values.improved === true ? ["--improved"] : []),
    ].join(" ");
    // What the closure reads beyond the language, named in the header (#2348).
    const reaches = target === "ts" ? closureReaches(closure) : [];
    const written = checked.map((f) =>
      target === "ts" && f.path.endsWith(".ts") && typeof f.contents === "string"
        ? { ...f, contents: provenanceHeader(provenance, regenerate, reaches) + f.contents }
        : f,
    );
    for (const f of written) {
      const path = join(out, f.path);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, f.contents);
    }
    if (target === "ts") {
      const lockPath = join(out, LOCK_FILE);
      const entries = written
        .filter((f) => f.path.endsWith(".ts") && typeof f.contents === "string")
        .map((f) => ({ file: f.path, text: f.contents as string, roots: provenance }));
      writeFileSync(lockPath, lockText(lockPath, entries));
    }
    logger.log(
      `emitted ${closure.atoms.length} atom(s) (exports: ${closure.exports.join(", ")}) to ${target}: ${files.map((f) => join(out, f.path)).join(", ")}`,
    );
    return 0;
  } catch (e) {
    if (e instanceof ClosureHolesError) {
      logger.error(`error: ${e.message}`);
      for (const h of e.holes)
        logger.error(
          `  hole: ${h.symbol} in ${h.atom.specHash}:${h.atom.graphRoot} (${h.kind}${h.spec !== undefined ? ` ${h.spec}` : ""})`,
        );
      // A package a `require` names that has no module in the registry (#2128: a peer dependency,
      // eslint-plugin-flowtype's `eslint`): which one to install and shave.
      for (const pkg of missingPackages(e.holes))
        logger.error(
          `  install: ${pkg}: no module of it is in this registry; install it and run \`yakcc shave node_modules/${pkg}\`, then emit again`,
        );
      return 2;
    }
    logger.error(`error: ${(e as Error).message}`);
    return 1;
  } finally {
    await registry.close();
  }
}

/**
 * The packages that unlinked `require("<package>…")` holes name, in order, each once: a bare
 * specifier's package (`@scope/name` or `name`), not a relative path or a computed one.
 */
export function missingPackages(holes: readonly ClosureHole[]): string[] {
  const out: string[] = [];
  for (const h of holes) {
    if (h.kind !== "unlinked") continue;
    const spec = /^require\("(.+)"\)$/.exec(h.symbol)?.[1];
    if (spec === undefined || spec.startsWith(".") || spec.startsWith("/")) continue;
    const parts = spec.split("/");
    const pkg = spec.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] as string);
    if (pkg !== "" && !out.includes(pkg)) out.push(pkg);
  }
  return out;
}
