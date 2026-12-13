// SPDX-License-Identifier: Apache-2.0
/**
 * `yakcc commons wanted` (#2033, DEC-FIELD-FEEDBACK-001): the needs no module met, as the list of
 * what to shave next. Each module search that decided nothing recorded an `unmet` event: the
 * need's shape (a hash of its parameter and result types and the effects it asked for), its arity,
 * the reason, and, on this machine only, the readable signature. This groups them by shape, most
 * asked first.
 *
 * What it reads is this machine's funnel files (`<telemetry dir>/funnel/*.jsonl`), in every mode:
 * a `local` or `airgapped` project records them too and sends nothing. The commons' most-asked
 * shapes, across every project that sends, come from the collector (#2035), which does not serve
 * them yet; the command says so rather than show nothing as if nothing were wanted.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { readFunnelEnvelopes } from "@yakcc/hooks-base";
import type { Logger } from "../index.js";

/** One shape, as wanted: how often, the reasons, and when last. */
export interface WantedShape {
  readonly shape: string;
  readonly types?: string;
  readonly arity: number;
  readonly effects?: readonly string[];
  readonly count: number;
  readonly sessions: number;
  readonly reasons: Readonly<Record<string, number>>;
  readonly last: number;
}

/** The unmet needs in the funnel envelopes, grouped by shape, most asked first. */
export function wantedShapes(
  envelopes: ReturnType<typeof readFunnelEnvelopes>["envelopes"],
  since = 0,
): WantedShape[] {
  const by = new Map<
    string,
    {
      types?: string;
      arity: number;
      effects?: string[];
      count: number;
      sessions: Set<string>;
      reasons: Record<string, number>;
      last: number;
    }
  >();
  for (const env of envelopes)
    for (const e of env.events) {
      if (e.kind !== "unmet" || e.t < since || typeof e.shape !== "string") continue;
      const g = by.get(e.shape) ?? {
        arity: typeof e.arity === "number" ? e.arity : 0,
        count: 0,
        sessions: new Set<string>(),
        reasons: {},
        last: 0,
      };
      g.count++;
      g.sessions.add(env.sessionId);
      if (typeof e.types === "string") g.types = e.types;
      if (Array.isArray(e.effects)) g.effects = e.effects.filter((x) => typeof x === "string");
      const reason = typeof e.reason === "string" ? e.reason : "unknown";
      g.reasons[reason] = (g.reasons[reason] ?? 0) + 1;
      g.last = Math.max(g.last, e.t);
      by.set(e.shape, g);
    }
  return [...by]
    .map(([shape, g]) => ({
      shape,
      ...(g.types !== undefined ? { types: g.types } : {}),
      arity: g.arity,
      ...(g.effects !== undefined ? { effects: g.effects } : {}),
      count: g.count,
      sessions: g.sessions.size,
      reasons: g.reasons,
      last: g.last,
    }))
    .sort((a, b) => b.count - a.count || b.last - a.last || (a.shape < b.shape ? -1 : 1));
}

const USAGE = `yakcc commons wanted [--since <iso-date>] [--top <n>] [--json]

The needs no module met on this machine, grouped by shape (parameter and result types, effects),
most asked first: what to shave next. The commons' most-asked shapes come with the collector (#2035).`;

export async function commonsWanted(
  argv: readonly string[],
  logger: Logger,
  opts?: { readonly dir?: string },
): Promise<number> {
  let values: { since?: string; top?: string; json?: boolean; help?: boolean };
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: {
        since: { type: "string" },
        top: { type: "string" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      allowPositionals: false,
      strict: true,
    }));
  } catch (e) {
    logger.error(`error: ${e instanceof Error ? e.message : e}\n${USAGE}`);
    return 1;
  }
  if (values.help === true) {
    logger.log(USAGE);
    return 0;
  }
  const since = values.since !== undefined ? Date.parse(values.since) : 0;
  if (Number.isNaN(since)) {
    logger.error(`error: --since is not a date: ${values.since}`);
    return 1;
  }
  const top = values.top !== undefined ? Number(values.top) : 20;
  if (!Number.isInteger(top) || top < 1) {
    logger.error("error: --top must be a positive whole number");
    return 1;
  }
  const dir =
    opts?.dir ?? process.env.YAKCC_TELEMETRY_DIR ?? join(homedir(), ".yakcc", "telemetry");
  const read = readFunnelEnvelopes(dir);
  const shapes = wantedShapes(read.envelopes, since);
  const commons = "not served yet: the collector reports the commons' most-asked shapes (#2035)";
  if (values.json === true) {
    logger.log(
      JSON.stringify({ local: shapes.slice(0, top), localTotal: shapes.length, commons }, null, 2),
    );
    return 0;
  }
  if (shapes.length === 0) {
    logger.log(
      read.files === 0
        ? `No funnel records in ${join(dir, "funnel")}: no module search has run on this machine yet.`
        : "Every module search on this machine found a module, or gave nothing to take a shape from.",
    );
  } else {
    logger.log(`Needs no module met on this machine, most asked first (${shapes.length} shapes):`);
    for (const s of shapes.slice(0, top)) {
      const reasons = Object.entries(s.reasons)
        .sort((a, b) => b[1] - a[1])
        .map(([r, n]) => `${r} ${n}`)
        .join(", ");
      const effects = s.effects !== undefined ? ` effects [${s.effects.join(", ")}]` : "";
      logger.log(
        `  ${String(s.count).padStart(4)}×  ${s.types ?? `${s.arity} parameters`}${effects}  (${reasons}; ${s.sessions} session${s.sessions === 1 ? "" : "s"})  ${s.shape.slice(0, 12)}`,
      );
    }
    if (shapes.length > top) logger.log(`  … and ${shapes.length - top} more (--top)`);
  }
  logger.log(`From the commons: ${commons}.`);
  return 0;
}
