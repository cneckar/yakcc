// SPDX-License-Identifier: Apache-2.0
/**
 * A text's lines, each marked when it starts inside a template literal. Such a line is the
 * string's content: an emitter that indents, filters or moves the lines of a text it composes must
 * leave it as it is, or the string changes (lane:core, #1667 01-02 11:10: less-loader's
 * `${options.additionalData}\n${data}` came out with two spaces after its line break).
 */
import { ts } from "ts-morph";

export interface CodeLine {
  readonly line: string;
  /** The line starts inside a template literal. */
  readonly literal: boolean;
}

/** The offsets where a template literal's text starts and ends, from the compiler's tree. */
function templateSpans(text: string): (readonly [number, number])[] {
  const sf = ts.createSourceFile("lines.ts", text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const spans: (readonly [number, number])[] = [];
  const visit = (n: ts.Node): void => {
    if (
      ts.isNoSubstitutionTemplateLiteral(n) ||
      n.kind === ts.SyntaxKind.TemplateHead ||
      n.kind === ts.SyntaxKind.TemplateMiddle ||
      n.kind === ts.SyntaxKind.TemplateTail
    ) {
      const start = n.getStart(sf);
      if (text.slice(start, n.getEnd()).includes("\n")) spans.push([start, n.getEnd()]);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return spans;
}

/** `text`'s lines, each with whether it starts inside a template literal. */
export function codeLines(text: string): CodeLine[] {
  const lines = text.split("\n");
  if (!text.includes("`")) return lines.map((line) => ({ line, literal: false }));
  const spans = templateSpans(text);
  let at = 0;
  return lines.map((line) => {
    const start = at;
    at += line.length + 1;
    return { line, literal: spans.some(([s, e]) => start > s && start < e) };
  });
}

/** `text` with `f` applied to each line that does not start inside a template literal. */
export function mapCodeLines(text: string, f: (line: string) => string): string {
  return codeLines(text)
    .map(({ line, literal }) => (literal ? line : f(line)))
    .join("\n");
}

/** `text` with only the lines `keep` holds, and every line inside a template literal. */
export function filterCodeLines(text: string, keep: (line: string) => boolean): string {
  return codeLines(text)
    .filter(({ line, literal }) => literal || keep(line))
    .map(({ line }) => line)
    .join("\n");
}
