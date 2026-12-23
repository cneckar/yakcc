// SPDX-License-Identifier: Apache-2.0
/**
 * What a session spent and what it did, read from its client's own record (#2457), and the
 * computation that turns sessions into the one number the owner's metric asks for: total spend
 * with yakcc over total spend without.
 *
 * One code path for the field and the lab. The SessionEnd hook reads a Claude Code transcript with
 * `transcriptSpend` and records the result in `session.end`; a collector prices it with
 * `sessionDollars` and compares arms with `spendRatio`; a benchmark's analysis reads its sessions'
 * transcripts with the same three functions. A lab figure and a field figure are the same number.
 *
 * Numbers only: token counts, request and tool-call counts, seconds, lines and files counted, and
 * the model id. No prompt, no code, no path.
 *
 * Tokens. Claude Code writes one transcript line per content block, so one API response spans
 * several lines carrying the same `message.id` and the same usage. Usage is summed once per message
 * id (the last line's, which holds the final output count). Where the record holds Claude Code's
 * own running total (a `cost-state` line), that total is used instead: it also counts requests
 * that were retried, which are billed but leave no message (#2457; 9 of 936 B18 sessions).
 */

/** Lines of code in a text: neither blank nor only a comment. One definition for the hooks and this. */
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

/** A session's spend and work, as `session.end` carries it. */
export interface SessionSpend {
  /** False when the record held no usage (a client that exposes none): the token fields are absent. */
  readonly usageKnown: boolean;
  readonly inputTokens?: number;
  readonly cacheReadTokens?: number;
  /** All cache writes; `cacheWrite1hTokens` of them were written for an hour (priced higher). */
  readonly cacheWriteTokens?: number;
  readonly cacheWrite1hTokens?: number;
  readonly outputTokens?: number;
  /** The model with the most output tokens; `models` says how many models answered. */
  readonly model?: string;
  readonly models: number;
  /** API responses (distinct assistant messages). */
  readonly requests: number;
  readonly toolCalls: number;
  /** From the first to the last timestamp in the record. */
  readonly seconds?: number;
  /** Code lines the session wrote (Write contents, Edit and MultiEdit new text), and files it touched. */
  readonly linesWritten: number;
  readonly filesTouched: number;
  /**
   * The client's own total for the session, in its own unit (Claude Code: US dollars), when its
   * record states one. Not the collector's price: it sits beside it, so a stale price table or a
   * charge the tokens do not show is seen (#2457, steward 12-23 02:35).
   */
  readonly clientCost?: number;
  /**
   * Of each token total, the part from requests whose context (input, cache reads and cache
   * writes) was over `LONG_CONTEXT_TOKENS`, which a model with a long-context rate bills at that
   * rate (#2457, 12-23: 28 of 28 such sessions). Counted per message; absent when none was.
   */
  readonly longInputTokens?: number;
  readonly longCacheReadTokens?: number;
  readonly longCacheWriteTokens?: number;
  readonly longCacheWrite1hTokens?: number;
  readonly longOutputTokens?: number;
  /**
   * True when a long request came from a model with no observed long-context rate: it is priced at
   * the normal rate, so the report can show how much spend is uncertain (steward 12-23 08:45).
   * `clientCost` is the check.
   */
  readonly longContextUnpriced?: boolean;
}

/** A request whose context is over this many tokens is billed at its model's long-context rate. */
export const LONG_CONTEXT_TOKENS = 100_000;

interface Usage {
  input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_creation?: { ephemeral_1h_input_tokens?: number };
  output_tokens?: number;
}

const num = (x: unknown): number => (typeof x === "number" && Number.isFinite(x) ? x : 0);

/** A session's spend and work from a Claude Code transcript (JSON lines). */
export function transcriptSpend(transcript: string): SessionSpend {
  const usage = new Map<string, { model: string; u: Usage }>();
  // Claude Code's own running total, which also counts requests it retried (billed, and absent
  // from the messages): the last `cost-state` line's per-model usage, when the record has one.
  let clientTotal: Record<string, Record<string, unknown>> | undefined;
  let clientCost: number | undefined;
  const toolIds = new Set<string>();
  let toolCalls = 0;
  let linesWritten = 0;
  const files = new Set<string>();
  let first: number | undefined;
  let last: number | undefined;
  for (const line of transcript.split("\n")) {
    if (line.trim() === "") continue;
    let e: {
      type?: unknown;
      timestamp?: unknown;
      message?: { id?: unknown; model?: unknown; usage?: Usage; content?: unknown };
    };
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    const t = typeof e.timestamp === "string" ? Date.parse(e.timestamp) : Number.NaN;
    if (Number.isFinite(t)) {
      first = first === undefined ? t : Math.min(first, t);
      last = last === undefined ? t : Math.max(last, t);
    }
    if (e.type === "cost-state") {
      const mu = (e as { modelUsage?: unknown }).modelUsage;
      if (mu !== null && typeof mu === "object")
        clientTotal = mu as Record<string, Record<string, unknown>>;
      const cost = (e as { totalCostUSD?: unknown }).totalCostUSD;
      if (typeof cost === "number" && Number.isFinite(cost)) clientCost = cost;
      continue;
    }
    if (e.type !== "assistant" || e.message === undefined) continue;
    const m = e.message;
    if (typeof m.id === "string" && m.usage !== undefined && typeof m.usage === "object")
      usage.set(m.id, { model: typeof m.model === "string" ? m.model : "", u: m.usage });
    const content = Array.isArray(m.content) ? m.content : [];
    for (const c of content as {
      type?: unknown;
      id?: unknown;
      name?: unknown;
      input?: Record<string, unknown>;
    }[]) {
      if (c.type !== "tool_use") continue;
      // A tool call appears once per id even where a line is repeated.
      if (typeof c.id === "string") {
        if (toolIds.has(c.id)) continue;
        toolIds.add(c.id);
      }
      toolCalls++;
      if (!/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(String(c.name))) continue;
      const input = c.input ?? {};
      const path = input.file_path ?? input.notebook_path;
      if (typeof path === "string") files.add(path);
      const texts = [input.content, input.new_string, input.new_source]
        .concat(
          Array.isArray(input.edits)
            ? (input.edits as { new_string?: unknown }[]).map((x) => x.new_string)
            : [],
        )
        .filter((x): x is string => typeof x === "string");
      for (const x of texts) linesWritten += codeLines(x);
    }
  }
  let longIn = 0;
  let longRead = 0;
  let longWrite = 0;
  let longWrite1h = 0;
  let longOut = 0;
  let unpriced = false;
  for (const { model, u } of usage.values()) {
    const ctx =
      num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens);
    if (ctx <= LONG_CONTEXT_TOKENS) continue;
    longIn += num(u.input_tokens);
    longRead += num(u.cache_read_input_tokens);
    longWrite += num(u.cache_creation_input_tokens);
    longWrite1h += num(u.cache_creation?.ephemeral_1h_input_tokens);
    longOut += num(u.output_tokens);
    if (LONG_CONTEXT_RATES[model] === undefined) unpriced = true;
  }
  const long =
    longIn + longRead + longWrite + longOut > 0
      ? {
          longInputTokens: longIn,
          longCacheReadTokens: longRead,
          longCacheWriteTokens: longWrite,
          longCacheWrite1hTokens: longWrite1h,
          longOutputTokens: longOut,
          ...(unpriced ? { longContextUnpriced: true } : {}),
        }
      : {};
  const work = {
    requests: usage.size,
    toolCalls,
    ...(first !== undefined && last !== undefined
      ? { seconds: Math.round((last - first) / 1000) }
      : {}),
    linesWritten,
    filesTouched: files.size,
    ...(clientCost !== undefined ? { clientCost } : {}),
  };
  if (usage.size === 0 && clientTotal === undefined)
    return { usageKnown: false, models: 0, ...work };
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let cacheWrite1hTokens = 0;
  let outputTokens = 0;
  const outByModel = new Map<string, number>();
  if (clientTotal !== undefined && Object.keys(clientTotal).length > 0) {
    for (const [model, u] of Object.entries(clientTotal)) {
      inputTokens += num(u.inputTokens);
      cacheReadTokens += num(u.cacheReadInputTokens);
      cacheWriteTokens += num(u.cacheCreationInputTokens);
      cacheWrite1hTokens += num(u.cacheCreationEphemeral1hInputTokens);
      outputTokens += num(u.outputTokens);
      outByModel.set(model, (outByModel.get(model) ?? 0) + num(u.outputTokens));
    }
  } else
    for (const { model, u } of usage.values()) {
      inputTokens += num(u.input_tokens);
      cacheReadTokens += num(u.cache_read_input_tokens);
      cacheWriteTokens += num(u.cache_creation_input_tokens);
      cacheWrite1hTokens += num(u.cache_creation?.ephemeral_1h_input_tokens);
      outputTokens += num(u.output_tokens);
      if (model !== "") outByModel.set(model, (outByModel.get(model) ?? 0) + num(u.output_tokens));
    }
  const model = [...outByModel.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  return {
    usageKnown: true,
    inputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    cacheWrite1hTokens,
    outputTokens,
    ...(model !== undefined ? { model } : {}),
    models: outByModel.size,
    ...long,
    ...work,
  };
}

/**
 * The token fields from a usage total the client already summed (Claude Code's result event, which
 * a benchmark row keeps as `usage`): the same shape as a transcript message's usage, so a lab row
 * goes through `sessionDollars` and `spendRatio` exactly as a field `session.end` does.
 */
export function usageSpend(
  usage: unknown,
  model: string | undefined,
): Pick<
  SessionSpend,
  | "usageKnown"
  | "inputTokens"
  | "cacheReadTokens"
  | "cacheWriteTokens"
  | "cacheWrite1hTokens"
  | "outputTokens"
  | "model"
> {
  if (usage === null || typeof usage !== "object") return { usageKnown: false };
  const u = usage as Usage;
  return {
    usageKnown: true,
    inputTokens: num(u.input_tokens),
    cacheReadTokens: num(u.cache_read_input_tokens),
    cacheWriteTokens: num(u.cache_creation_input_tokens),
    cacheWrite1hTokens: num(u.cache_creation?.ephemeral_1h_input_tokens),
    outputTokens: num(u.output_tokens),
    ...(model !== undefined ? { model } : {}),
  };
}

/**
 * Dollars per million tokens, input and output, first-party API (B12's table, as of 2026-11). Cache
 * reads cost 0.1× input, five-minute cache writes 1.25×, hour-long ones 2×. With these, Claude
 * Code's own `total_cost_usd` is reproduced to 0.1% on 927 of 936 B18 sessions. The collector
 * (#2035) owns the table it reports with; a model it does not list has no dollars.
 */
export const MODEL_PRICES: Readonly<
  Record<string, { readonly input: number; readonly output: number }>
> = {
  "claude-fable-5-2": { input: 8, output: 40 },
  "claude-opus-5-5": { input: 4, output: 20 },
  "claude-opus-5-6": { input: 4, output: 20 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-sonnet-5-6": { input: 2, output: 10 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
};

export const CACHE_MULTIPLIERS = { read: 0.1, write5m: 1.25, write1h: 2 } as const;

/**
 * Models billed at a long-context rate, and its multipliers on input (cache reads and writes
 * included) and output, for a request over `LONG_CONTEXT_TOKENS` of context. Fitted on 2,555
 * surviving lab sessions with Claude Code's own total (#2457, 12-23): the small model's 28 sessions
 * with such a request are reproduced to 0.1% at 5x and 5x, and no other threshold or multiplier
 * fits all 28. Only the small model is observed; others are listed once they are measured.
 */
export const LONG_CONTEXT_RATES: Readonly<
  Record<string, { readonly input: number; readonly output: number }>
> = {
  "claude-haiku-5-5": { input: 5, output: 5 },
};

/** A session's dollars at its model's price; undefined without usage or for an unpriced model. */
export function sessionDollars(
  s: Pick<
    SessionSpend,
    | "usageKnown"
    | "model"
    | "inputTokens"
    | "cacheReadTokens"
    | "cacheWriteTokens"
    | "cacheWrite1hTokens"
    | "outputTokens"
    | "longInputTokens"
    | "longCacheReadTokens"
    | "longCacheWriteTokens"
    | "longCacheWrite1hTokens"
    | "longOutputTokens"
  >,
  prices: Readonly<
    Record<string, { readonly input: number; readonly output: number }>
  > = MODEL_PRICES,
  longRates: Readonly<
    Record<string, { readonly input: number; readonly output: number }>
  > = LONG_CONTEXT_RATES,
): number | undefined {
  if (!s.usageKnown || s.model === undefined) return undefined;
  const p = prices[s.model];
  if (p === undefined) return undefined;
  const base = (
    input: number,
    read: number,
    write: number,
    write1h: number,
    output: number,
    ki = 1,
    ko = 1,
  ): number => {
    const w1h = num(write1h);
    const w5m = Math.max(0, num(write) - w1h);
    return (
      ki *
        p.input *
        (num(input) +
          CACHE_MULTIPLIERS.read * num(read) +
          CACHE_MULTIPLIERS.write5m * w5m +
          CACHE_MULTIPLIERS.write1h * w1h) +
      ko * p.output * num(output)
    );
  };
  // The long-context requests are in the totals at the base rate; the rest of their rate on top.
  const r = longRates[s.model];
  const extra =
    r === undefined
      ? 0
      : base(
          num(s.longInputTokens),
          num(s.longCacheReadTokens),
          num(s.longCacheWriteTokens),
          num(s.longCacheWrite1hTokens),
          num(s.longOutputTokens),
          r.input - 1,
          r.output - 1,
        );
  return (
    (base(
      num(s.inputTokens),
      num(s.cacheReadTokens),
      num(s.cacheWriteTokens),
      num(s.cacheWrite1hTokens),
      num(s.outputTokens),
    ) +
      extra) /
    1e6
  );
}

/**
 * Dollars from Claude Code's per-model usage (its result event's `modelUsage`, which a benchmark row
 * keeps): each model priced by `sessionDollars`, summed. Undefined when any model has no price.
 * A total holds no per-request context, so a request over `LONG_CONTEXT_TOKENS` is priced at the
 * base rate here: use `transcriptSpend` and `sessionDollars` where the transcript is kept.
 */
export function modelUsageDollars(
  modelUsage: unknown,
  prices: Readonly<
    Record<string, { readonly input: number; readonly output: number }>
  > = MODEL_PRICES,
): number | undefined {
  if (modelUsage === null || typeof modelUsage !== "object") return undefined;
  let total = 0;
  let any = false;
  for (const [model, raw] of Object.entries(modelUsage as Record<string, unknown>)) {
    if (raw === null || typeof raw !== "object") continue;
    const u = raw as Record<string, unknown>;
    const d = sessionDollars(
      {
        usageKnown: true,
        model,
        inputTokens: num(u.inputTokens),
        cacheReadTokens: num(u.cacheReadInputTokens),
        cacheWriteTokens: num(u.cacheCreationInputTokens),
        cacheWrite1hTokens: num(u.cacheCreationEphemeral1hInputTokens),
        outputTokens: num(u.outputTokens),
      },
      prices,
    );
    if (d === undefined) return undefined;
    total += d;
    any = true;
  }
  return any ? total : undefined;
}

/** A seeded generator (mulberry32): an interval is the same on every run of the same sessions. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One session's dollars for a comparison, and the group it is resampled with (a task, in the lab). */
export interface SpendPoint {
  readonly dollars: number;
  readonly group?: string;
}

export interface SpendRatio {
  readonly sessions: readonly [number, number];
  readonly dollars: readonly [number, number];
  /** (total of A / sessions of A) over (total of B / sessions of B): the ratio of totals scaled by counts. */
  readonly ratio: number | null;
  /** A 95% bootstrap interval: over groups when every point has one, else over sessions. */
  readonly ci95: readonly [number, number] | null;
  readonly resampled: "groups" | "sessions";
}

/**
 * Total spend of arm A over arm B, each divided by its session count (#2457 point 2), with a 95%
 * bootstrap interval. In the field the arms are yakcc and holdout sessions, resampled by session; in
 * a benchmark each point has its task as `group` and whole tasks are resampled (both arms' sessions
 * of a drawn task together), which is the interval the steward asked for (#2347, 12-23).
 */
export function spendRatio(
  a: readonly SpendPoint[],
  b: readonly SpendPoint[],
  opts: { readonly resamples?: number; readonly seed?: number } = {},
): SpendRatio {
  const sum = (xs: readonly SpendPoint[]) => xs.reduce((s, x) => s + x.dollars, 0);
  const ratioOf = (xa: readonly SpendPoint[], xb: readonly SpendPoint[]): number | null => {
    const sb = sum(xb);
    return xa.length === 0 || xb.length === 0 || sb === 0
      ? null
      : sum(xa) / xa.length / (sb / xb.length);
  };
  const ratio = ratioOf(a, b);
  const byGroup = [...a, ...b].every((x) => x.group !== undefined);
  const n = opts.resamples ?? 10000;
  const draw = rng(opts.seed ?? 2457);
  const rs: number[] = [];
  if (ratio !== null) {
    if (byGroup) {
      const groups = [...new Set([...a, ...b].map((x) => x.group as string))];
      const ga = new Map(groups.map((g) => [g, a.filter((x) => x.group === g)]));
      const gb = new Map(groups.map((g) => [g, b.filter((x) => x.group === g)]));
      for (let i = 0; i < n; i++) {
        const ra: SpendPoint[] = [];
        const rb: SpendPoint[] = [];
        for (let k = 0; k < groups.length; k++) {
          const g = groups[Math.floor(draw() * groups.length)] as string;
          ra.push(...(ga.get(g) ?? []));
          rb.push(...(gb.get(g) ?? []));
        }
        const r = ratioOf(ra, rb);
        if (r !== null) rs.push(r);
      }
    } else {
      const pick = (xs: readonly SpendPoint[]) =>
        xs.map(() => xs[Math.floor(draw() * xs.length)] as SpendPoint);
      for (let i = 0; i < n; i++) {
        const r = ratioOf(pick(a), pick(b));
        if (r !== null) rs.push(r);
      }
    }
  }
  rs.sort((x, y) => x - y);
  const q = (p: number) => rs[Math.floor(p * (rs.length - 1))] as number;
  return {
    sessions: [a.length, b.length],
    dollars: [sum(a), sum(b)],
    ratio,
    ci95: rs.length > 0 ? [q(0.025), q(0.975)] : null,
    resampled: byGroup ? "groups" : "sessions",
  };
}
