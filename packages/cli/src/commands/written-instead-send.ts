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
  /** The lookup's example arguments, as it was called with them. */
  readonly examples: readonly (readonly unknown[])[];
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

/** The example arguments a lookup was called with. */
function exampleArgs(input: Record<string, unknown> | undefined): (readonly unknown[])[] {
  const ex = input?.examples;
  if (!Array.isArray(ex)) return [];
  return ex
    .map((e) => (e as { args?: unknown }).args)
    .filter((a): a is unknown[] => Array.isArray(a));
}

/**
 * The writes a session made after a lookup it did not take a module from, in order. A lookup's
 * answer opens the window: `none` names what it ran; any other answer names candidates, declined
 * unless a fetch follows. A fetch closes it (what is written after is the session adapting a module
 * it took), and so does the next lookup's answer, which opens its own.
 */
export function writtenInsteadWrites(transcript: string): WrittenInsteadWrite[] {
  const lookups = new Map<string, Record<string, unknown> | undefined>();
  let open:
    | { decision: "none" | "declined"; candidates: string[]; examples: (readonly unknown[])[] }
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
        // An answer with nothing to decline (an error, an empty index) opens nothing.
        open =
          none || candidates.length > 0
            ? { decision: none ? "none" : "declined", candidates, examples: exampleArgs(input) }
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
  readonly writes: readonly WrittenInsteadWrite[];
  /** Sends one atom with its links; resolves to whether the commons took it. */
  readonly send: (row: BlockTripletRow, links: readonly WrittenInsteadOf[]) => Promise<boolean>;
  readonly now?: () => number;
}

/** Store each write's atoms, link them, and send them with their links. */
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
      let roots: { root: string; name: string }[] = made.atomsCreated.map((a) => ({
        root: a.blockMerkleRoot,
        name: a.atomName,
      }));
      // The edit hook stored it already (it atomizes every write): the stored atom's root.
      if (roots.length === 0 && made.reason === "shave-rejected") {
        try {
          const u = await universalize({ source: w.code }, registry as never, {
            intentStrategy: "static",
            offline: true,
            persist: false,
          });
          const fn = /export\s+(?:async\s+)?function\s+([\w$]+)/.exec(w.code)?.[1] ?? "";
          roots = u.slicePlan
            .filter((e) => e.kind === "pointer" && typeof e.merkleRoot === "string")
            .map((e) => ({ root: String((e as { merkleRoot: string }).merkleRoot), name: fn }));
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
            declinedCode !== undefined && w.examples.length > 0 && name !== ""
              ? checkWrittenInstead({
                  newRoot: root,
                  declinedRoot: declined,
                  reason: "behaviour-differs",
                  newCode: w.code,
                  newName: name,
                  declinedCode,
                  declinedName: declined.slice(declined.lastIndexOf("#") + 1),
                  examples: w.examples,
                  createdAt: now(),
                })
              : {
                  newRoot: root,
                  declinedRoot: declined,
                  reason: "behaviour-differs",
                  status: "unverified" as const,
                  detail: {
                    why:
                      w.examples.length === 0
                        ? "the lookup gave no examples to run both on"
                        : "the candidate's text is not in this project's cache",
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
