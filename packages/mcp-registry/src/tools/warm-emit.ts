// SPDX-License-Identifier: Apache-2.0
// A candidate's runnable text, as a lookup loads it (emittedRoot without `readable`): the key it is
// cached under and the text. Shared by emittedRoot and the warm-up's worker (warm-worker.ts), so the
// two can never key or write a root differently.
import { createHash } from "node:crypto";

/** The cache key of a root's runnable text: its name and the closure the emission reads. */
export function runnableKey(name: string, closure: unknown): string {
  return createHash("sha256")
    .update(name)
    .update("\0")
    .update(JSON.stringify(closure))
    .digest("hex");
}

/** The lowering's text without its exports: the candidates' text only runs. */
export function runnableText(contents: string): string {
  return contents
    .replace(/^export \{[^}]*\};\n?/gm, "")
    .replace(/^export (?=(async )?function |const |let |class )/gm, "");
}

/** One warm-up job's answer: the key, and the text (null where the root lowers to nothing). */
export interface WarmEmitted {
  readonly key: string;
  /** Absent where the key was already cached, so nothing was emitted. */
  readonly out?: string | null;
}

/**
 * A root's key and runnable text, read from an open registry; the emission is skipped where
 * `cached(key)` says the server already holds it.
 */
export async function warmEmit(
  registry: unknown,
  entry: { readonly pkg: string; readonly sourceFile: string; readonly name: string },
  cached: (key: string) => boolean,
): Promise<WarmEmitted> {
  const { collectClosure, resolveGraphRoot } = await import("@yakcc/compile");
  const { emitClosure } = await import("@yakcc/duc");
  const reg = registry as Parameters<typeof resolveGraphRoot>[0];
  const id = `${entry.pkg}/${entry.sourceFile}#${entry.name}`;
  const closure = await collectClosure(reg, [await resolveGraphRoot(reg, id)]);
  const key = runnableKey(entry.name, closure);
  if (cached(key)) return { key };
  const [lowered] = emitClosure(closure, "ts", { name: entry.name });
  return { key, out: lowered === undefined ? null : runnableText(String(lowered.contents)) };
}
