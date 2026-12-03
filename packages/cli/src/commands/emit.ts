// SPDX-License-Identifier: MIT
/**
 * `yakcc emit <root>… --target <t> [-o <dir>] [--registry <p>] [--emit obj] [--native-target <t>]`
 * (#1651): a registry root and its closure, or the union of several roots' as one library, emitted
 * to a backend: ts, llvm, native, wasm-gc, jvm, python, go or rust.
 *
 * A root is a graph root, a contract (spec hash), or `<spec>:<root>`, in full or by a prefix that
 * names one. The closure is collected by following the stored links (collectClosure); a closure
 * with a hole fails with its holes, and a backend that cannot lower a construct refuses. The same
 * roots and target give the same bytes.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { ClosureHolesError, collectClosure, resolveGraphRoot } from "@yakcc/compile";
import { EMIT_TARGETS, type EmitTarget, emitClosure } from "@yakcc/duc";
import { type RegistryOptions, openRegistry } from "@yakcc/registry";
import type { Logger } from "../index.js";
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
  if (parsed.positionals.length === 0) {
    logger.error("error: yakcc emit needs a root: yakcc emit <root>… --target <t>");
    return 1;
  }
  const registryPath = (parsed.values.registry as string | undefined) ?? DEFAULT_REGISTRY_PATH;
  const registry = await openRegistry(registryPath, { embeddings: opts?.embeddings }).catch(
    (err: unknown) => {
      logger.error(`error: failed to open registry at ${registryPath}: ${String(err)}`);
      return null;
    },
  );
  if (registry === null) return 1;
  try {
    const roots = [];
    for (const text of parsed.positionals) roots.push(await resolveGraphRoot(registry, text));
    const closure = await collectClosure(registry, roots);
    const out = (parsed.values.out as string | undefined) ?? "yakcc-emit";
    const name = parsed.values.name as string | undefined;
    const nativeTarget = parsed.values["native-target"] as string | undefined;
    const files = emitClosure(closure, target as EmitTarget, {
      ...(name !== undefined ? { name } : {}),
      ...(nativeTarget !== undefined ? { nativeTarget } : {}),
      ...(emitMode === "obj" ? { emit: "obj" as const } : {}),
    });
    for (const f of files) {
      const path = join(out, f.path);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, f.contents);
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
      return 2;
    }
    logger.error(`error: ${(e as Error).message}`);
    return 1;
  } finally {
    await registry.close();
  }
}
