// SPDX-License-Identifier: Apache-2.0
/**
 * V8's BigInt library as the runtime links it (#1516): V8 12.4's `src/bigint` shaved
 * (`atoms/shave-v8.ts`), and the C library it calls (memcpy, memset, memmove, abort) shaved from
 * musl, with their statics. `scripts/shave-v8-bigint.ts` writes it as `atoms/v8-bigint.ts`; a test
 * checks that file is what this gives. Needs clang.
 */
import { type ShavedAtomSource, shavedAtom } from "../atoms/shave-math.js";
import { shaveV8BigInt } from "../atoms/shave-v8.js";
import type { StaticDef } from "../raise-c.js";
import { shaveMusl } from "./c-musl.js";

export function shaveV8BigIntLibrary(): {
  readonly atoms: ReadonlyMap<string, ShavedAtomSource>;
  readonly statics: ReadonlyMap<string, StaticDef>;
  readonly refused: readonly string[];
} {
  const unit = shaveV8BigInt();
  const libc = shaveMusl(["memcpy", "memset", "memmove", "abort"]);
  const sorted = <T>(m: Iterable<[string, T]>): Map<string, T> =>
    new Map([...m].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return {
    atoms: sorted([...libc.atoms, ...unit.atoms].map(([k, a]) => [k, shavedAtom(a)])),
    statics: sorted([...libc.units.flatMap((u) => [...u.statics]), ...unit.statics]),
    refused: [...libc.refused, ...[...unit.refused].map(([k, r]) => `${k}: ${r}`), ...libc.missing],
  };
}

/**
 * A shaved library as the TypeScript of a generated `atoms/<name>.ts`: its atoms and statics, the
 * atoms in parts of under 900 KB each (`atoms/<name>-<i>.ts`; the linter takes files to 1 MiB),
 * which the main file joins, and an atom's source longer than that in pieces its part joins
 * (`atoms/<name>-source-<j>.ts`). Each file's path, and its text.
 */
export function atomLibrarySource(
  lib: {
    readonly atoms: ReadonlyMap<string, ShavedAtomSource>;
    readonly statics: ReadonlyMap<string, StaticDef>;
  },
  o: {
    name: string;
    header: string;
    atoms: string;
    atomsDoc: string;
    statics: string;
    staticsDoc: string;
  },
): [string, string][] {
  const value = (v: unknown): string =>
    JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? `__big:${x}` : x)).replace(
      /"__big:(-?[0-9]+)"/g,
      "$1n",
    );
  // Lines in parts of under 900 KB each.
  const chunk = (lines: readonly string[]): string[][] => {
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
  };
  // An atom's source too long for a part is in pieces, each its own file (`<name>-source-<j>.ts`),
  // which its part joins.
  const pieces: string[] = [];
  /** Each such atom's line, and the pieces it joins. */
  const piecesOf = new Map<string, string[]>();
  const sourceOf = (source: string): string[] => {
    if (JSON.stringify(source).length <= 900_000) return [];
    const names: string[] = [];
    for (let at = 0; at < source.length; ) {
      let end = Math.min(source.length, at + 400_000);
      // (Not between a surrogate pair's halves.)
      if (end < source.length && /[\uD800-\uDBFF]/.test(source[end - 1] as string)) end--;
      const piece = JSON.stringify(source.slice(at, end));
      if (piece.length > 900_000) throw new Error(`a piece of an atom's source is ${piece.length}`);
      names.push(`SOURCE_${pieces.length}`);
      pieces.push(piece);
      at = end;
    }
    return names;
  };
  const atomParts = chunk(
    [...lib.atoms].map(([n, a]) => {
      const names = sourceOf(a.source);
      const source = names.length > 0 ? names.join(" + ") : JSON.stringify(a.source);
      const line = `  ${JSON.stringify(n)}: { source: ${source}, externals: ${JSON.stringify(a.externals)} },`;
      if (names.length > 0) piecesOf.set(line, names);
      return line;
    }),
  );
  const staticParts = chunk(
    [...lib.statics].map(([k, d]) => `  ${JSON.stringify(k)}: ${value(d)},`),
  );
  const head = `// SPDX-License-Identifier: Apache-2.0
${o.header}`;
  const files: [string, string][] = [];
  const imports: string[] = [];
  pieces.forEach((piece, j) => {
    files.push([
      `${o.name}-source-${j}.ts`,
      `${head}

/** Piece ${j} of an atom's source too long for one part of ${o.atoms} (\`${o.name}.ts\`). */
export const SOURCE_${j} = ${piece};
`,
    ]);
  });
  atomParts.forEach((lines, i) => {
    const sources = lines
      .flatMap((l) => piecesOf.get(l) ?? [])
      .map((s) => `import { ${s} } from "./${o.name}-source-${s.slice("SOURCE_".length)}.js";\n`)
      .sort()
      .join("");
    files.push([
      `${o.name}-${i}.ts`,
      `${head}
import type { ShavedAtomSource } from "./shave-math.js";
${sources}
/** Part ${i} of ${o.atoms} (\`${o.name}.ts\`). */
export const PART_${i}: Readonly<Record<string, ShavedAtomSource>> = {
${lines.join("\n")}
};
`,
    ]);
    imports.push(`import { PART_${i} } from "./${o.name}-${i}.js";`);
  });
  staticParts.forEach((lines, i) => {
    files.push([
      `${o.name}-statics-${i}.ts`,
      `${head}
import type { StaticDef } from "../raise-c.js";

/** Part ${i} of ${o.statics} (\`${o.name}.ts\`). */
export const STATICS_${i}: Readonly<Record<string, StaticDef>> = {
${lines.join("\n")}
};
`,
    ]);
    imports.push(`import { STATICS_${i} } from "./${o.name}-statics-${i}.js";`);
  });
  files.push([
    `${o.name}.ts`,
    `${head}
import type { StaticDef } from "../raise-c.js";
import type { ShavedAtomSource } from "./shave-math.js";
${imports.sort().join("\n")}

/** ${o.atomsDoc} */
export const ${o.atoms}: Readonly<Record<string, ShavedAtomSource>> = {
${atomParts.map((_, i) => `  ...PART_${i},`).join("\n")}
};

/** ${o.staticsDoc} */
export const ${o.statics}: Readonly<Record<string, StaticDef>> = {
${staticParts.map((_, i) => `  ...STATICS_${i},`).join("\n")}
};
`,
  ]);
  return files;
}

/** The library as the TypeScript of `atoms/v8-bigint.ts`. */
export function v8BigIntLibrarySource(
  lib: ReturnType<typeof shaveV8BigIntLibrary>,
): [string, string][] {
  return atomLibrarySource(lib, {
    name: "v8-bigint",
    header: `// GENERATED by scripts/shave-v8-bigint.ts from vendor/v8/src/bigint (V8 12.4.254.21, through
// src/atoms/v8/bigint.cc) and vendor/musl (memcpy, memset, memmove, abort; musl 1.2.5). Do not
// edit: shave again. (#1516)`,
    atoms: "V8_BIGINT_ATOM_SOURCES",
    atomsDoc: "V8's BigInt library's atoms, shaved, with the C library's they call: by name.",
    statics: "V8_BIGINT_STATICS",
    staticsDoc: "Their statics (V8's constants, the Platform's vtable, musl's state), by key.",
  });
}
