// SPDX-License-Identifier: Apache-2.0
// Whether a module's text is machine-shaped (criterion 6b, the steward, #1667 14:26 UTC 12-31): every
// module served is verified, but some of their texts read as the emitter wrote them. The lookup card
// and the fetched file's header say so in one line; nothing is said of a readable one.
//
// The rule is the instrument's (bench/starter-pack/readable.mjs, `measure`), on the same text it
// measures, the one a fetch writes: a variable declared under a name that begins with `$` is an
// emitter's name, and more than three of them in the file, or a module replayed whole (a
// `module_<12 hex>` variable), is machine-shaped. TypeScript comes from ts-morph, as in duc: the
// published CLI carries ts-morph, and `typescript` only as a development dependency.

import { ts } from "ts-morph";

/** More generated names than this in a file is machine-shaped (the steward, 14:26). */
export const GENERATED_NAMES_ALLOWED = 3;

/** What the instrument counts in a text: `$` locals, and whether a module is replayed whole. */
export interface TextShape {
  readonly generatedNames: number;
  readonly wrapper: boolean;
  readonly machineShaped: boolean;
}

/** The text's shape, by the instrument's rule. */
export function textShape(text: string): TextShape {
  const sf = ts.createSourceFile(
    "module.ts",
    text,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TS,
  );
  let generatedNames = 0;
  let wrapper = false;
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      if (node.name.text.startsWith("$")) generatedNames++;
      if (/^module_[0-9a-f]{12}$/.test(node.name.text)) wrapper = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return {
    generatedNames,
    wrapper,
    machineShaped: wrapper || generatedNames > GENERATED_NAMES_ALLOWED,
  };
}

/**
 * The one line a card and a fetched file's header carry for a machine-shaped text; undefined for a
 * readable one, of which nothing is said.
 */
export function machineShapedLine(shape: TextShape | undefined): string | undefined {
  if (shape === undefined || !shape.machineShaped) return undefined;
  const names = `${shape.generatedNames} generated name${shape.generatedNames === 1 ? "" : "s"}`;
  return shape.wrapper
    ? `verified; its text is machine-shaped: a module replayed whole, ${names}`
    : `verified; its text is machine-shaped: ${names}`;
}
