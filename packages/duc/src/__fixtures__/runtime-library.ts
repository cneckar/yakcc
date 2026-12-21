import { NOLIBC_CFLAGS } from "../build.js";
// SPDX-License-Identifier: Apache-2.0
/**
 * The native runtime as stored atoms (#2153 Step A): yk.c raised by the C front end for each Linux
 * target of a no-C-library build, as the build raises it (raiseRuntime, with the target's flags and
 * the build's no-C-library flags). `scripts/shave-runtime.ts` writes it as `atoms/runtime*.ts`; a
 * test checks those files are what this gives. Needs clang.
 *
 * The three 64-bit targets raise the same text for all but the functions that name the target's
 * system calls or read its `va_list`, and the same statics: those are one core, each target holding
 * only what differs from it, its file-scope assembly and its weak references. 32-bit arm, whose
 * addresses are 4 bytes, lays out every record otherwise: a set of its own.
 */
import type { RaisedCAtom } from "../emit-llvm-c.js";
import { RUNTIME_ATOMS_ENTRY } from "../native-runtime-atoms.js";
import { type RaisedRuntime, raiseRuntime, runtimeTargetArgs } from "../native.js";
import type { StaticDef } from "../raise-c.js";

/** The targets the stored runtime is for, the 64-bit ones first (the core is x86-64's). */
export const RUNTIME_TARGETS = [
  "x86_64-unknown-linux-gnu",
  "aarch64-unknown-linux-gnu",
  "riscv64-unknown-linux-gnu",
  "armv7-unknown-linux-gnueabihf",
] as const;
export type RuntimeTarget = (typeof RUNTIME_TARGETS)[number];

/** The flags the build raises yk.c with for a target with no C library (linkRuntime's). */
export function runtimeRaiseArgs(target: RuntimeTarget): string[] {
  return [
    ...runtimeTargetArgs(target),
    ...NOLIBC_CFLAGS,
    `-DYK_V8_BIGINT_ENTRY=${RUNTIME_ATOMS_ENTRY}`,
  ];
}

/** yk.c raised for each target. */
export function shaveRuntimeLibrary(): ReadonlyMap<RuntimeTarget, RaisedRuntime> {
  return new Map(RUNTIME_TARGETS.map((t) => [t, raiseRuntime(runtimeRaiseArgs(t))]));
}

/**
 * A value as a TypeScript literal: JSON's, but a bigint as its literal and an array's hole as
 * `undefined` (a signature's `pointees`), as the raise has them.
 */
function value(v: unknown): string {
  if (v === undefined) return "undefined";
  if (typeof v === "bigint") return `${v}n`;
  if (typeof v === "number" && (!Number.isFinite(v) || Object.is(v, -0)))
    return Object.is(v, -0) ? "-0" : String(v);
  if (v instanceof Map || v instanceof Set)
    throw new Error("a Map or Set in the raise: not a literal");
  if (Array.isArray(v)) return `[${v.map(value).join(",")}]`;
  if (v !== null && typeof v === "object")
    return `{${Object.entries(v)
      .filter(([, x]) => x !== undefined)
      .map(([k, x]) => `${JSON.stringify(k)}:${value(x)}`)
      .join(",")}}`;
  return JSON.stringify(v);
}

/** Lines in parts of under 900 KB each (the linter takes files to 1 MiB). */
function chunk(lines: readonly string[]): string[][] {
  const parts: string[][] = [[]];
  let size = 0;
  for (const line of lines) {
    if (size + line.length > 900_000 && (parts[parts.length - 1] as string[]).length > 0) {
      parts.push([]);
      size = 0;
    }
    (parts[parts.length - 1] as string[]).push(line);
    size += line.length + 1;
  }
  return parts;
}

const sorted = <T>(m: Iterable<[string, T]>): [string, T][] =>
  [...m].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

const same = (a: unknown, b: unknown): boolean => value(a) === value(b);

/**
 * The stored runtime as the TypeScript of `atoms/runtime*.ts`, each file's name and text:
 * `runtime-64-<i>.ts` and `runtime-64-statics-<i>.ts` the 64-bit core, `runtime-<arch>.ts` each
 * 64-bit target's own, `runtime-arm-<i>.ts` and `runtime-arm-statics-<i>.ts` 32-bit arm's, and
 * `runtime.ts`, which joins them into each target's raise.
 */
export function runtimeLibrarySource(
  lib: ReadonlyMap<RuntimeTarget, RaisedRuntime>,
  header: string,
): [string, string][] {
  const get = (t: RuntimeTarget): RaisedRuntime => {
    const r = lib.get(t);
    if (r === undefined) throw new Error(`the runtime is not raised for ${t}`);
    return r;
  };
  const core = get("x86_64-unknown-linux-gnu");
  const wide = RUNTIME_TARGETS.filter((t) => t !== "armv7-unknown-linux-gnueabihf");
  for (const t of wide) {
    const r = get(t);
    if ([...r.atoms.keys()].some((n) => !core.atoms.has(n)) || r.atoms.size !== core.atoms.size)
      throw new Error(`${t} raises other functions than x86-64`);
    if (!same(sorted(r.statics), sorted(core.statics)))
      throw new Error(`${t} raises other statics than x86-64`);
  }
  const head = `// SPDX-License-Identifier: Apache-2.0\n${header}`;
  const files: [string, string][] = [];
  const atomLine = ([n, a]: [string, RaisedCAtom]): string =>
    `  ${JSON.stringify(n)}: ${value(a)},`;
  const staticLine = ([k, d]: [string, StaticDef]): string =>
    `  ${JSON.stringify(k)}: ${value(d)},`;
  /** Parts of a record, each a file exporting `<NAME>_<i>`; the names. */
  const parts = (
    file: string,
    name: string,
    type: string,
    lines: readonly string[],
  ): { file: string; name: string }[] =>
    chunk(lines).map((p, i) => {
      files.push([
        `${file}-${i}.ts`,
        `${head}\nimport type { ${type} } from "${type === "RaisedCAtom" ? "../emit-llvm-c.js" : "../raise-c.js"}";\n\nexport const ${name}_${i}: Readonly<Record<string, ${type}>> = {\n${p.join("\n")}\n};\n`,
      ]);
      return { file: `${file}-${i}`, name: `${name}_${i}` };
    });
  // The core, and each target's own: the functions whose raise differs from x86-64's.
  const coreAtoms = parts("runtime-64", "CORE", "RaisedCAtom", sorted(core.atoms).map(atomLine));
  const coreStatics = parts(
    "runtime-64-statics",
    "CORE_STATICS",
    "StaticDef",
    sorted(core.statics).map(staticLine),
  );
  const own = (t: RuntimeTarget): string => t.split("-")[0] as string;
  for (const t of wide) {
    const r = get(t);
    const differ = sorted(r.atoms).filter(([n, a]) => !same(a, core.atoms.get(n)));
    files.push([
      `runtime-${own(t)}.ts`,
      `${head}\nimport type { RaisedCAtom } from "../emit-llvm-c.js";\n\n/** ${t}: its functions whose raise is not x86-64's (the core's). */\nexport const ATOMS: Readonly<Record<string, RaisedCAtom>> = {\n${differ.map(atomLine).join("\n")}\n};\n\n/** Its file-scope assembly. */\nexport const MODULE_ASM: readonly string[] = ${value(r.moduleAsm)};\n\n/** Its weak references. */\nexport const WEAK: readonly string[] = ${value(r.weak)};\n`,
    ]);
  }
  // 32-bit arm, whole.
  const arm = get("armv7-unknown-linux-gnueabihf");
  const armAtoms = parts("runtime-arm", "ARM", "RaisedCAtom", sorted(arm.atoms).map(atomLine));
  const armStatics = parts(
    "runtime-arm-statics",
    "ARM_STATICS",
    "StaticDef",
    sorted(arm.statics).map(staticLine),
  );
  const imports = [
    ...[...coreAtoms, ...coreStatics, ...armAtoms, ...armStatics].map(
      (p) => `import { ${p.name} } from "./${p.file}.js";`,
    ),
    ...wide.map(
      (t) =>
        `import { ATOMS as ${own(t).toUpperCase()}, MODULE_ASM as ${own(t).toUpperCase()}_ASM, WEAK as ${own(t).toUpperCase()}_WEAK } from "./runtime-${own(t)}.js";`,
    ),
  ];
  const spread = (ps: readonly { name: string }[]): string =>
    ps.map((p) => `...${p.name}`).join(", ");
  files.push([
    "runtime.ts",
    `${head}
import type { RaisedCAtom } from "../emit-llvm-c.js";
import type { StaticDef } from "../raise-c.js";
${imports.join("\n")}

/** yk.c raised for a target with no C library: what its freestanding lowering takes. */
export interface StoredRuntime {
  readonly atoms: Readonly<Record<string, RaisedCAtom>>;
  readonly statics: Readonly<Record<string, StaticDef>>;
  readonly moduleAsm: readonly string[];
  readonly weak: readonly string[];
}

const CORE: Readonly<Record<string, RaisedCAtom>> = { ${spread(coreAtoms)} };
const CORE_STATICS: Readonly<Record<string, StaticDef>> = { ${spread(coreStatics)} };

/** The stored runtime of each target, by its triple. */
export const RUNTIME_RAISED: Readonly<Record<string, StoredRuntime>> = {
${wide
  .map(
    (t) =>
      `  ${JSON.stringify(t)}: { atoms: { ...CORE, ...${own(t).toUpperCase()} }, statics: CORE_STATICS, moduleAsm: ${own(t).toUpperCase()}_ASM, weak: ${own(t).toUpperCase()}_WEAK },`,
  )
  .join("\n")}
  "armv7-unknown-linux-gnueabihf": { atoms: { ${spread(armAtoms)} }, statics: { ${spread(armStatics)} }, moduleAsm: ${value(arm.moduleAsm)}, weak: ${value(arm.weak)} },
};
`,
  ]);
  return files;
}
