// SPDX-License-Identifier: Apache-2.0
//
// stats-funnel.ts: `yakcc stats --funnel [--since] [--until] [--by model|client|prompt|arm]
// [--weekly | --arms] [--json]` (#2032, #2034). The reuse funnel of this machine's sessions, in any network mode:
// the north stars as @yakcc/contracts computes them (north-stars.ts), the same computation the
// lab benchmarks report, over the funnel events @yakcc/hooks-base recorded and reads back.
//
// No JSONL is parsed here (DEC-CLI-STATS-READER-SEAM-001): readFunnelEnvelopes reads, funnelReport
// computes, and this file only formats.
//
// --json schema (funnel v1, additive-forward): { version, kind: "funnel", generatedAt, window,
// by, files, skippedLines, groups: [{ segment, report }] } and, with --weekly,
// { ..., weeks: { previous, current }, groups: [{ segment, previous, current, drift }] }, and,
// with --arms, { ..., kind: "funnel-arms", window, baseline, baselineReport, unassigned,
// arms: [{ arm, report, metrics: { <id>: { verdict, delta, threshold, floor, floorMeasured } } }] }.

import {
  type ArmMetric,
  type FunnelReport,
  type FunnelSession,
  METRICS,
  type Ratio,
  SEGMENTS,
  type Segment,
  compareArms,
  drift,
  floorOf,
  funnelReport,
  funnelReportBy,
  segmentOf,
  sessionsFromEnvelopes,
  withinWindow,
} from "@yakcc/contracts";
import { readFunnelEnvelopes } from "@yakcc/hooks-base";
import { resolveTelemetryDir } from "@yakcc/hooks-base/telemetry.js";
import type { Logger } from "../index.js";

const FUNNEL_JSON_VERSION = 1;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export interface FunnelOptions {
  readonly since: number | null;
  readonly until: number | null;
  readonly by: Segment | null;
  readonly weekly: boolean;
  /** Each arm against the default arm over the window (#2034). */
  readonly arms?: boolean;
  readonly json: boolean;
  /** The end of the latest week, for --weekly; now by default (a test gives its own). */
  readonly now?: number;
}

export function parseSegment(raw: string | undefined): Segment | null | "invalid" {
  if (raw === undefined) return null;
  return (SEGMENTS as readonly string[]).includes(raw) ? (raw as Segment) : "invalid";
}

const fmt = (r: Ratio | undefined, kind: "share" | "mean"): string => {
  if (r === undefined) return "—";
  if (r.value === null) return r.missing !== undefined ? `— (no ${r.missing} events)` : "—";
  const v = kind === "share" ? `${(r.value * 100).toFixed(1)}%` : r.value.toFixed(2);
  return `${v} (${r.num}/${r.den})`;
};

function groupsOf(
  sessions: readonly FunnelSession[],
  by: Segment | null,
): { segment: string; sessions: FunnelSession[] }[] {
  if (by === null) return [{ segment: "all", sessions: [...sessions] }];
  const m = new Map<string, FunnelSession[]>();
  for (const s of sessions) {
    const k = segmentOf(s.context, by);
    const g = m.get(k);
    if (g === undefined) m.set(k, [s]);
    else g.push(s);
  }
  return [...m.entries()]
    .map(([segment, ss]) => ({ segment, sessions: ss }))
    .sort((a, b) => b.sessions.length - a.sessions.length || a.segment.localeCompare(b.segment));
}

function printReport(report: FunnelReport, logger: Logger): void {
  logger.log(`  sessions ${report.sessions}, events ${report.events}`);
  let star = "";
  for (const m of METRICS) {
    if (m.star !== star) {
      star = m.star;
      logger.log(`  ${star}`);
    }
    logger.log(`    ${m.id.padEnd(38)} ${fmt(report.metrics[m.id], m.kind)}`);
  }
  const codes = (name: string, c: Readonly<Record<string, number>>) => {
    const entries = Object.entries(c).sort((a, b) => b[1] - a[1]);
    if (entries.length > 0)
      logger.log(`  ${name}: ${entries.map(([k, n]) => `${k} ${n}`).join(", ")}`);
  };
  codes("decisions", report.codes.decisions);
  codes("why NONE", report.codes.noneReasons);
  codes("said", report.codes.said);
  codes("gate held", report.codes.gateHeld);
  codes("tool errors", report.codes.toolErrors);
  // The project's own roots, in no rate above (#1667 12-23 14:40 ruling 3).
  const own = report.own;
  if (own.decided + own.fetched + own.kept > 0)
    logger.log(
      `  the project's own code, in no reuse rate: decided ${own.decided}, fetched ${own.fetched}, ownKept ${own.kept}`,
    );
}

export function statsFunnel(options: FunnelOptions, logger: Logger): number {
  const dir = resolveTelemetryDir();
  const read = readFunnelEnvelopes(dir);
  const all = sessionsFromEnvelopes(read.envelopes);
  const generatedAt = new Date().toISOString();

  if (options.weekly) {
    const end = options.until ?? options.now ?? Date.now();
    const current = withinWindow(all, end - WEEK_MS, end);
    const previous = withinWindow(all, end - 2 * WEEK_MS, end - WEEK_MS);
    const segments = new Set([
      ...groupsOf(previous, options.by).map((g) => g.segment),
      ...groupsOf(current, options.by).map((g) => g.segment),
    ]);
    const prevBy = new Map(groupsOf(previous, options.by).map((g) => [g.segment, g.sessions]));
    const curBy = new Map(groupsOf(current, options.by).map((g) => [g.segment, g.sessions]));
    const groups = [...segments].map((segment) => {
      const p = funnelReport(prevBy.get(segment) ?? []);
      const c = funnelReport(curBy.get(segment) ?? []);
      const d = Object.fromEntries(
        METRICS.map((m) => {
          const f = floorOf(m.id);
          const pm = p.metrics[m.id];
          const cm = c.metrics[m.id];
          const r =
            pm !== undefined && cm !== undefined
              ? drift(pm, cm, m.kind, f.floor)
              : { verdict: "no-value" as const, delta: null, threshold: null };
          return [m.id, { ...r, floor: f.floor, floorMeasured: f.measured }];
        }),
      );
      return { segment, previous: p, current: c, drift: d };
    });
    const weeks = {
      previous: {
        since: new Date(end - 2 * WEEK_MS).toISOString(),
        until: new Date(end - WEEK_MS).toISOString(),
      },
      current: { since: new Date(end - WEEK_MS).toISOString(), until: new Date(end).toISOString() },
    };
    if (options.json) {
      logger.log(
        JSON.stringify(
          {
            version: FUNNEL_JSON_VERSION,
            kind: "funnel-weekly",
            generatedAt,
            weeks,
            by: options.by ?? "all",
            files: read.files,
            skippedLines: read.skippedLines,
            groups,
          },
          null,
          2,
        ),
      );
      return 0;
    }
    logger.log(
      `yakcc funnel, week to ${weeks.current.until.slice(0, 10)} against the week before (docs/FIELD-REPORT.md)`,
    );
    if (groups.length === 0) {
      logger.log("No funnel events in the last two weeks.");
      return 0;
    }
    for (const g of groups) {
      logger.log("");
      logger.log(
        `${options.by ?? "all"}: ${g.segment}  (sessions ${g.previous.sessions} → ${g.current.sessions})`,
      );
      logger.log(
        `  ${"metric".padEnd(38)} ${"previous".padEnd(18)} ${"current".padEnd(18)} verdict`,
      );
      for (const m of METRICS) {
        const d = g.drift[m.id];
        const verdict =
          d === undefined
            ? ""
            : d.verdict === "drift"
              ? `DRIFT (${d.delta !== null && d.delta > 0 ? "+" : ""}${d.delta?.toFixed(3)})`
              : d.verdict;
        logger.log(
          `  ${m.id.padEnd(38)} ${fmt(g.previous.metrics[m.id], m.kind).padEnd(18)} ${fmt(g.current.metrics[m.id], m.kind).padEnd(18)} ${verdict}${d !== undefined && !d.floorMeasured && d.verdict === "drift" ? " (default floor)" : ""}`,
        );
      }
    }
    return 0;
  }

  const sessions = withinWindow(all, options.since ?? undefined, options.until ?? undefined);
  if (options.arms === true) return printArms(sessions, options, read, generatedAt, logger);
  const groups =
    options.by === null
      ? [{ segment: "all", report: funnelReport(sessions) }]
      : funnelReportBy(sessions, options.by);
  const window = {
    since: options.since !== null ? new Date(options.since).toISOString() : null,
    until: options.until !== null ? new Date(options.until).toISOString() : null,
  };
  if (options.json) {
    logger.log(
      JSON.stringify(
        {
          version: FUNNEL_JSON_VERSION,
          kind: "funnel",
          generatedAt,
          window,
          by: options.by ?? "all",
          files: read.files,
          skippedLines: read.skippedLines,
          groups,
        },
        null,
        2,
      ),
    );
    return 0;
  }
  if (sessions.length === 0) {
    if (read.files === 0) {
      logger.log("No funnel events yet.");
      logger.log("");
      logger.log(
        "They are recorded on this machine by the yakcc MCP server and hooks as you work, in any network mode.",
      );
    } else logger.log("No funnel events in this window.");
    return 0;
  }
  logger.log(
    `yakcc funnel: ${sessions.length} session(s)${window.since !== null ? ` since ${window.since}` : ""}${window.until !== null ? ` until ${window.until}` : ""}${read.skippedLines > 0 ? ` (${read.skippedLines} unreadable line(s) skipped)` : ""}`,
  );
  for (const g of groups) {
    logger.log("");
    logger.log(`${options.by ?? "all"}: ${g.segment}`);
    printReport(g.report, logger);
  }
  return 0;
}

const verdictText = (m: ArmMetric): string =>
  m.verdict === "differs"
    ? `DIFFERS (${m.delta !== null && m.delta > 0 ? "+" : ""}${m.delta?.toFixed(3)})${m.floorMeasured ? "" : " (default floor)"}`
    : m.verdict;

function printArms(
  sessions: readonly FunnelSession[],
  options: FunnelOptions,
  read: { files: number; skippedLines: number },
  generatedAt: string,
  logger: Logger,
): number {
  const r = compareArms(sessions);
  const window = {
    since: options.since !== null ? new Date(options.since).toISOString() : null,
    until: options.until !== null ? new Date(options.until).toISOString() : null,
  };
  if (options.json) {
    logger.log(
      JSON.stringify(
        {
          version: FUNNEL_JSON_VERSION,
          kind: "funnel-arms",
          generatedAt,
          window,
          files: read.files,
          skippedLines: read.skippedLines,
          ...r,
        },
        null,
        2,
      ),
    );
    return 0;
  }
  logger.log(
    `yakcc funnel by experiment arm, each against ${r.baseline} over the same window (docs/FIELD-REPORT.md)`,
  );
  if (r.unassigned > 0) logger.log(`${r.unassigned} session(s) in no arm are left out.`);
  if (r.arms.length === 0) {
    logger.log(
      r.baselineReport.sessions === 0
        ? "No sessions in an arm in this window."
        : `Only ${r.baseline} has sessions in this window: nothing to compare it with.`,
    );
    return 0;
  }
  for (const a of r.arms) {
    logger.log("");
    logger.log(
      `arm: ${a.arm} against ${r.baseline}  (sessions ${a.report.sessions} against ${r.baselineReport.sessions})`,
    );
    logger.log(`  ${"metric".padEnd(38)} ${r.baseline.padEnd(18)} ${a.arm.padEnd(18)} verdict`);
    for (const m of METRICS) {
      const v = a.metrics[m.id];
      logger.log(
        `  ${m.id.padEnd(38)} ${fmt(r.baselineReport.metrics[m.id], m.kind).padEnd(18)} ${fmt(a.report.metrics[m.id], m.kind).padEnd(18)} ${v === undefined ? "" : verdictText(v)}`,
      );
    }
  }
  return 0;
}
