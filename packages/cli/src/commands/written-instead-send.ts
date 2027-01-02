// SPDX-License-Identifier: Apache-2.0
/**
 * What a session wrote instead of reusing, sent to the commons at its end (the steward, #1667 12-29,
 * restated 14:50 UTC 12-31; the owner: contributing is the default, so reuse grows with use).
 *
 * In a `global` project that `init` set up, a function the session wrote after a lookup answered
 * `none`, or after it was shown candidates and fetched none of them, is stored as an atom, linked
 * to the candidates it was written instead of (`written_instead_of`, DEC-REGISTRY-WRITTEN-INSTEAD-
 * OF-001), and sent: the atom and its links, nothing else. Code written with no such lookup before
 * it, or after a fetch, is not sent. `local` and `airgapped` projects send nothing, as before.
 *
 * A link is checked by running both functions where both can be had here: the candidate's text from
 * the project's emitted-roots cache, the examples from the lookup's own call. A candidate that
 * returns other than what the new function returns on one of them is `verified` there; otherwise
 * the link says why it is `unverified`. The commons checks it again before it is shown.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type BlockMerkleRoot, findProjectRc, modeSends, networkMode } from "@yakcc/contracts";
import type { SessionEvent } from "@yakcc/hooks-base";
import type { BlockTripletRow, WrittenInsteadOf } from "@yakcc/registry";

/** Code files, as the reuse gate counts them. */
const CODE_FILE = /\.(?:[cm]?[jt]sx?)$/i;

/** Who records a link from a session's end, as `observedBy` says. */
export const SESSION_END_CHECKER = "yakcc_session_end@1";

/** One write the session made after a lookup it did not take a module from. */
export interface WrittenInsteadWrite {
  readonly filePath: string;
  readonly code: string;
  /** `none`: the lookup decided no candidate does it; `declined`: it showed some, none was fetched. */
  readonly decision: "none" | "declined";
  /** The candidates that lookup showed, by id. */
  readonly candidates: readonly string[];
  /** The lookup's examples, each stating its result or that it throws. */
  readonly examples: readonly LookupExample[];
  /** Which lookup opened the window (its tool call id): at most one function is sent per lookup. */
  readonly lookup: string;
}

/** A lookup's example as the session called it: arguments, and the result or the throw it states. */
export interface LookupExample {
  readonly args: readonly unknown[];
  readonly returns?: unknown;
  readonly throws?: boolean;
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return (content as { text?: unknown }[]).map((c) => String(c.text ?? "")).join("");
  return "";
}

/** The candidate ids a lookup's answer names: its cards' `id:` lines, else its JSON's `id` fields. */
export function candidateIds(answer: string): string[] {
  const ids = [...answer.matchAll(/^\s*id: (\S+)$/gm)].map((m) => m[1] as string);
  if (ids.length === 0)
    for (const m of answer.matchAll(/"id":\s*"([^"]+#[^"]+)"/g)) ids.push(m[1] as string);
  return [...new Set(ids)];
}

/**
 * A lookup's examples, when there is at least one and each states its result or that it throws;
 * otherwise none, and the lookup opens no window (the steward, #1667 16:00 UTC 12-31).
 */
export function statedExamples(input: Record<string, unknown> | undefined): LookupExample[] {
  const ex = input?.examples;
  if (!Array.isArray(ex) || ex.length === 0) return [];
  const out: LookupExample[] = [];
  for (const e of ex as Record<string, unknown>[]) {
    if (e === null || typeof e !== "object" || !Array.isArray(e.args)) return [];
    if ("returns" in e) out.push({ args: e.args, returns: e.returns });
    else if (e.throws === true) out.push({ args: e.args, throws: true });
    else return [];
  }
  return out;
}

/**
 * The code writes a session made after a lookup it did not take a module from, in order: the
 * places a function written instead of the lookup's candidates may be. Only a lookup whose examples
 * each state a result opens a window: `none` names what it ran; any other answer names candidates,
 * declined unless a fetch follows. A fetch closes it (what is written after adapts the module it
 * took), and so does the next lookup's answer. This only reads; which function of these writes, if
 * any, is sent is fittingWrites' decision.
 */
export function writtenInsteadWrites(transcript: string): WrittenInsteadWrite[] {
  const lookups = new Map<string, Record<string, unknown> | undefined>();
  let open:
    | {
        decision: "none" | "declined";
        candidates: string[];
        examples: LookupExample[];
        lookup: string;
      }
    | undefined;
  const out: WrittenInsteadWrite[] = [];
  for (const line of transcript.split("\n")) {
    if (line.trim() === "") continue;
    let entry: { type?: unknown; message?: { content?: unknown } };
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const content = Array.isArray(entry.message?.content) ? entry.message.content : [];
    if (entry.type === "user") {
      for (const r of content as { type?: unknown; tool_use_id?: unknown; content?: unknown }[]) {
        if (r.type !== "tool_result" || !lookups.has(String(r.tool_use_id))) continue;
        const said = resultText(r.content);
        const input = lookups.get(String(r.tool_use_id));
        const candidates = candidateIds(said);
        const none = /Decision — none\b|"decision":\s*"none"/.test(said);
        const examples = statedExamples(input);
        // An answer with nothing to decline (an error, an empty index), or a lookup without
        // examples that state their results, opens nothing.
        open =
          (none || candidates.length > 0) && examples.length > 0
            ? {
                decision: none ? "none" : "declined",
                candidates,
                examples,
                lookup: String(r.tool_use_id),
              }
            : undefined;
      }
      continue;
    }
    if (entry.type !== "assistant") continue;
    for (const c of content as {
      type?: unknown;
      id?: unknown;
      name?: unknown;
      input?: Record<string, unknown>;
    }[]) {
      if (c.type !== "tool_use") continue;
      const name = String(c.name);
      if (/yakcc_(lookup|find_modules)$/.test(name) && typeof c.id === "string") {
        lookups.set(c.id, c.input);
        continue;
      }
      if (/yakcc_get_module$/.test(name)) {
        open = undefined;
        continue;
      }
      if (open === undefined || !/^(Edit|Write|MultiEdit)$/.test(name)) continue;
      const input = c.input ?? {};
      const filePath = typeof input.file_path === "string" ? input.file_path : "";
      if (!CODE_FILE.test(filePath)) continue;
      const texts = [input.content, input.new_string]
        .concat(
          Array.isArray(input.edits)
            ? (input.edits as { new_string?: unknown }[]).map((e) => e.new_string)
            : [],
        )
        .filter((t): t is string => typeof t === "string" && t.trim() !== "");
      for (const code of texts) out.push({ filePath, code, ...open });
    }
  }
  return out;
}

/**
 * The same windows, from the session's events (#2957, DEC-HOOK-SESSION-EVENTS-001): a lookup the
 * MCP server recorded, the writes the edit hook recorded after it by any agent of the session, a
 * fetch closing it. A subagent's writes after the main agent's lookup (the owner's session of 01-02)
 * are paired here; in the main transcript they never were.
 */
export function writtenInsteadFromEvents(events: readonly SessionEvent[]): WrittenInsteadWrite[] {
  let open:
    | {
        decision: "none" | "declined";
        candidates: string[];
        examples: LookupExample[];
        lookup: string;
      }
    | undefined;
  const out: WrittenInsteadWrite[] = [];
  for (const ev of events) {
    if (ev.e === "lookup") {
      const examples = statedExamples(
        ev.examples !== undefined ? { examples: ev.examples } : undefined,
      );
      open =
        (ev.none || ev.candidates.length > 0) && examples.length > 0
          ? {
              decision: ev.none ? "none" : "declined",
              candidates: [...ev.candidates],
              examples,
              lookup: ev.toolUseId ?? `lookup@${ev.at}`,
            }
          : undefined;
    } else if (ev.e === "fetch") open = undefined;
    else if (ev.e === "write" && open !== undefined && CODE_FILE.test(ev.file))
      for (const code of ev.texts) out.push({ filePath: ev.file, code, ...open });
  }
  return out;
}

/** The session's writes after lookups: from its events when they hold a lookup, else its transcript. */
export function sessionWrittenInstead(
  transcript: string,
  events: readonly SessionEvent[] | undefined,
): WrittenInsteadWrite[] {
  return events?.some((e) => e.e === "lookup") === true
    ? writtenInsteadFromEvents(events)
    : writtenInsteadWrites(transcript);
}

/** A write's one function that is sent: pure, reproducing every example of its lookup. */
export interface FittingWrite extends WrittenInsteadWrite {
  readonly name: string;
}

/**
 * Of the writes after each lookup, the first function that is pure and reproduces every one of the
 * lookup's examples in the lookup's own sandbox (written-fits.ts), as only that function and the
 * top-level helpers it reaches; at most one per lookup (the steward, #1667 16:00 UTC 12-31).
 * Everything else the session wrote is not sent.
 */
export async function fittingWrites(
  writes: readonly WrittenInsteadWrite[],
  counts: { refused: number } = { refused: 0 },
): Promise<FittingWrite[]> {
  const { fittingFunction } = await import("@yakcc/mcp-registry/written-fits");
  const done = new Set<string>();
  const out: FittingWrite[] = [];
  for (const w of writes) {
    if (done.has(w.lookup)) continue;
    const r = fittingFunction(w.code, w.examples);
    if ("refused" in r) {
      // The function written for this lookup holds a credential-shaped string: nothing is sent
      // for the lookup, and the refusal is counted.
      counts.refused++;
      done.add(w.lookup);
      continue;
    }
    if (!("fits" in r)) continue;
    done.add(w.lookup);
    out.push({ ...w, code: r.fits.source, name: r.fits.name });
  }
  return out;
}

/** Whether this project sends: `global` (the one authority, networkMode) and set up by `init`. */
export function projectSends(projectRoot: string): boolean {
  return modeSends(networkMode(projectRoot)) && findProjectRc(projectRoot) !== undefined;
}

/** Starts `hook-end --contribute` detached, with the SessionEnd payload on its stdin. */
export function spawnContribute(payload: string): void {
  const bin = process.argv[1];
  if (bin === undefined) return;
  const child = spawn(process.execPath, [bin, "hook-end", "--contribute"], {
    detached: true,
    stdio: ["pipe", "ignore", "ignore"],
    env: process.env,
  });
  child.on("error", () => {});
  child.stdin?.on("error", () => {});
  child.stdin?.end(payload);
  child.unref();
}

/** The project's emitted text of a candidate (emitted-roots.cache.json beside its registry). */
function candidateText(registryPath: string, id: string): string | undefined {
  try {
    const j = JSON.parse(
      readFileSync(join(dirname(registryPath), "emitted-roots.cache.json"), "utf8"),
    ) as { keys?: Record<string, string>; roots?: Record<string, string | null> };
    const key = j.keys?.[id];
    const text = key === undefined ? undefined : j.roots?.[key];
    return typeof text === "string" ? text : undefined;
  } catch {
    return undefined;
  }
}

/** What contributing did, by count: never a name, a path or code. */
export interface ContributeResult {
  readonly writes: number;
  readonly atoms: number;
  readonly links: number;
  readonly verified: number;
  readonly sent: number;
  readonly failed: number;
}

export interface ContributeOptions {
  readonly projectRoot: string;
  readonly registryPath: string;
  /** The functions to send: fittingWrites' answer, one per lookup at most. */
  readonly writes: readonly FittingWrite[];
  /** Sends one atom with its links; resolves to whether the commons took it. */
  readonly send: (row: BlockTripletRow, links: readonly WrittenInsteadOf[]) => Promise<boolean>;
  readonly now?: () => number;
}

/** Store each function as an atom, link it to its lookup's candidates, and send it with its links. */
export async function contributeWrittenInstead(opts: ContributeOptions): Promise<ContributeResult> {
  const now = opts.now ?? Date.now;
  const { openRegistry } = await import("@yakcc/registry");
  const { atomizeEmission } = await import("@yakcc/hooks-base/atomize.js");
  const { universalize } = await import("@yakcc/shave");
  const { checkWrittenInstead } = await import("@yakcc/mcp-registry/written-instead");
  const registry = await openRegistry(opts.registryPath);
  let atoms = 0;
  let links = 0;
  let verified = 0;
  let sent = 0;
  let failed = 0;
  try {
    // An atom written twice in the session is sent once, with every link it earned.
    const byRoot = new Map<string, { name: string; code: string; links: WrittenInsteadOf[] }>();
    for (const w of opts.writes) {
      const made = await atomizeEmission({
        emittedCode: w.code,
        toolName: "Write",
        registry,
        filePath: w.filePath,
      });
      // Only the chosen function: its helpers are not exported, so they are not atoms of their own.
      let roots: { root: string; name: string }[] = made.atomsCreated
        .filter((a) => a.atomName === w.name)
        .map((a) => ({ root: a.blockMerkleRoot, name: w.name }));
      // The edit hook stored it already (it atomizes every write): the stored atom's root.
      if (roots.length === 0 && made.reason === "shave-rejected") {
        try {
          const u = await universalize({ source: w.code }, registry as never, {
            intentStrategy: "static",
            offline: true,
            persist: false,
          });
          // The pointer whose source range holds the chosen function's declaration.
          const at = w.code.search(/^export\s/m);
          roots = u.slicePlan
            .filter(
              (e) =>
                e.kind === "pointer" &&
                typeof e.merkleRoot === "string" &&
                e.sourceRange.start <= at &&
                at < e.sourceRange.end,
            )
            .slice(0, 1)
            .map((e) => ({ root: String((e as { merkleRoot: string }).merkleRoot), name: w.name }));
        } catch {
          roots = [];
        }
      }
      for (const { root, name } of roots) {
        const at = byRoot.get(root) ?? { name, code: w.code, links: [] };
        byRoot.set(root, at);
        for (const declined of w.candidates) {
          if (at.links.some((l) => l.declinedRoot === declined)) continue;
          const declinedCode = candidateText(opts.registryPath, declined);
          const link =
            declinedCode !== undefined
              ? checkWrittenInstead({
                  newRoot: root,
                  declinedRoot: declined,
                  reason: "behaviour-differs",
                  newCode: w.code,
                  newName: name,
                  declinedCode,
                  declinedName: declined.slice(declined.lastIndexOf("#") + 1),
                  examples: w.examples.map((e) => e.args),
                  createdAt: now(),
                })
              : {
                  newRoot: root,
                  declinedRoot: declined,
                  reason: "behaviour-differs",
                  status: "unverified" as const,
                  detail: {
                    why: "the candidate's text is not in this project's cache",
                  },
                  observedBy: SESSION_END_CHECKER,
                  createdAt: now(),
                };
          // Which lookup answer it followed, so the commons can tell a `none` from a decline.
          const kept: WrittenInsteadOf = {
            ...link,
            detail: { ...(link.detail ?? {}), after: w.decision },
          };
          at.links.push(kept);
          await registry.storeWrittenInsteadOf?.(kept);
          links++;
          if (kept.status === "verified") verified++;
        }
      }
    }
    for (const [root, at] of byRoot) {
      atoms++;
      const row = await registry.getBlock(root as BlockMerkleRoot);
      if (row === null) continue;
      if (await opts.send(row, at.links).catch(() => false)) {
        sent++;
        await registry.markBlockSubmitted?.(row.blockMerkleRoot, now()).catch(() => {});
      } else failed++;
    }
  } finally {
    await registry.close();
  }
  return { writes: opts.writes.length, atoms, links, verified, sent, failed };
}
