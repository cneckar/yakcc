// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PROMPT_CONTEXT_MARKER, isPersonsPrompt } from "../src/prompt-context.js";
import {
  REUSE_GATE_MARKER,
  REUSE_GATE_MAX_DENIALS,
  REUSE_GATE_NONE,
  agentTranscriptPath,
  isOwnFile,
  isOwnPackage,
  reuseGate,
  shownIds,
} from "../src/reuse-gate.js";
import {
  type SessionEvent,
  appendSessionEvent,
  lookupEvent,
  readSessionEvents,
} from "../src/session-events.js";

const line = (o: unknown) => JSON.stringify(o);
const shown = line({
  type: "attachment",
  attachment: { type: "hook_additional_context", content: [`${PROMPT_CONTEXT_MARKER}; …`] },
});
const user = (text: string) => line({ type: "user", message: { content: text } });
const assistant = (...content: unknown[]) => line({ type: "assistant", message: { content } });
const toolUse = (name: string) => assistant({ type: "tool_use", name, input: {} });
const said = (text: string) => assistant({ type: "text", text });
const denied = (reason: string) =>
  line({
    type: "user",
    message: { content: [{ type: "tool_result", is_error: true, content: reason }] },
  });
const code = "export function solve(x: string): string {\n  return x.trim();\n}\n";
const gate = (transcript: string[], filePath = "/p/solution.ts", text = code) =>
  reuseGate({ transcript: transcript.join("\n"), filePath, code: text });

describe("reuseGate (#1822, DEC-HOOK-REUSE-GATE-001)", () => {
  it("holds a code write after candidates were shown and none was looked at", () => {
    const why = gate([user("write solve"), shown, toolUse("Read")]);
    expect(why).toContain(REUSE_GATE_MARKER);
    expect(why).toContain("yakcc_get_module");
    // Revision 11 (#2346, steward 12-24 10:40): the hold asks for no comment in the code.
    expect(why).toContain("write the code yourself, with no comment about yakcc in it");
    expect(why).not.toContain(REUSE_GATE_NONE);
    expect(why).toMatch(/call yakcc_lookup\(\{ need, examples \}\) once/);
    expect(why).not.toContain("yakcc: skip");
  });

  it("holds a write marked yakcc: skip like any other (#2347: the bypass was taken out)", () => {
    const skipped = `// yakcc: skip the project's own glue\n${code}`;
    expect(
      gate([user("write solve"), shown, toolUse("Read")], "/p/solution.ts", skipped),
    ).toContain(REUSE_GATE_MARKER);
  });

  it("lets it through once a module was fetched", () => {
    expect(gate([shown, toolUse("mcp__yakcc__yakcc_get_module")])).toBeUndefined();
  });

  it("lets it through after a search by need-spec, but not after a prose search (#1854)", () => {
    const find = (input: unknown) =>
      assistant({ type: "tool_use", name: "mcp__yakcc__yakcc_find_modules", input });
    expect(gate([shown, find({ spec: { need: "x", examples: [] } })])).toBeUndefined();
    expect(gate([shown, find({ need: "x" })])).toContain(REUSE_GATE_MARKER);
  });

  const specSearch = assistant({
    type: "tool_use",
    name: "mcp__yakcc__yakcc_find_modules",
    input: { spec: { need: "x", examples: [] } },
  });

  const searchResult = (
    decision: string,
    content: (t: string) => unknown = (t) => t,
    extra: Record<string, unknown> = {},
  ) =>
    line({
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "s1",
            content: content(
              JSON.stringify({ decision, id: "deep-copy", candidates: [], ...extra }),
            ),
          },
        ],
      },
    });
  const idSearch = assistant({
    type: "tool_use",
    id: "s1",
    name: "mcp__yakcc__yakcc_find_modules",
    input: { spec: { need: "x", examples: [] } },
  });

  it("holds the write after a search by need-spec decided a module, until it is fetched (revision 6c)", () => {
    const why = gate([shown, idSearch, searchResult("reuse")]);
    expect(why).toContain(REUSE_GATE_MARKER);
    expect(why).toContain('yakcc_get_module({ id: "deep-copy"');
    expect(
      gate([shown, idSearch, searchResult("reuse", (t) => [{ type: "text", text: t }])]),
    ).toContain("deep-copy");
    expect(
      gate([shown, idSearch, searchResult("reuse"), said(`${REUSE_GATE_NONE}: mine is shorter.`)]),
    ).toContain(REUSE_GATE_MARKER);
    expect(
      gate([shown, idSearch, searchResult("reuse"), toolUse("mcp__yakcc__yakcc_get_module")]),
    ).toBeUndefined();
    expect(gate([shown, idSearch, searchResult("none")])).toBeUndefined();
    expect(
      gate([shown, idSearch, searchResult("reuse", undefined, { caveat: "zone" })]),
    ).toBeUndefined();
    // Held once: after that denial, a NONE that says how the decided module fails goes through.
    const held = gate([shown, idSearch, searchResult("reuse")]) as string;
    expect(held).toMatch(/that write goes through/);
    const none = `// ${REUSE_GATE_NONE}: it writes a local offset, not Z.\n${code}`;
    expect(gate([shown, idSearch, searchResult("reuse")], "/p/solution.ts", none)).toContain(
      REUSE_GATE_MARKER,
    );
    expect(
      gate([shown, idSearch, searchResult("reuse"), denied(held)], "/p/solution.ts", none),
    ).toBeUndefined();
    expect(gate([shown, idSearch, searchResult("ambiguous")])).toBeUndefined();
  });

  it("counts a yakcc_lookup with examples as the search, and holds its decided module until fetched (#2347)", () => {
    const lookup = (input: unknown, id = "l1") =>
      assistant({ type: "tool_use", id, name: "mcp__yakcc__yakcc_lookup", input });
    const looked = (text: string) =>
      line({
        type: "user",
        message: { content: [{ type: "tool_result", tool_use_id: "l1", content: text }] },
      });
    // Looking, with examples, lets a write through; a prose lookup does not.
    expect(
      gate([shown, lookup({ need: "x", examples: [{ args: [1], returns: 1 }] })]),
    ).toBeUndefined();
    expect(gate([shown, lookup({ need: "x" })])).toContain(REUSE_GATE_MARKER);
    // A decided reuse is answered by fetching it.
    const decided = [
      shown,
      lookup({ need: "x", examples: [{ args: [1], returns: 1 }] }),
      looked(
        "Decision — reuse deep-copy: the only candidate that reproduces every example\nFetch it: …",
      ),
    ];
    expect(gate(decided)).toContain("deep-copy");
    expect(gate([...decided, toolUse("mcp__yakcc__yakcc_get_module")])).toBeUndefined();
    // A decision with a caveat is the model's to weigh, and none or unread decides nothing.
    expect(
      gate([
        shown,
        lookup({ need: "x", examples: [{ args: [1], returns: 1 }] }),
        looked("Decision — reuse deep-copy: reproduces every example Caveat: in UTC only\n…"),
      ]),
    ).toBeUndefined();
    expect(
      gate([
        shown,
        lookup({ need: "x", examples: [{ args: [1], returns: 1 }] }),
        looked("Decision — none: no candidate reproduces every example. Write it yourself…"),
      ]),
    ).toBeUndefined();
  });

  it("does not hold a write with the project's own code in the file it writes (#2346 item 5, session 12692)", () => {
    const lookup = assistant({
      type: "tool_use",
      id: "l1",
      name: "mcp__yakcc__yakcc_lookup",
      input: {
        need: "select the groups of the given elements",
        examples: [{ args: [1], returns: 1 }],
      },
    });
    const own = "excalidraw-monorepo/packages/element/src/groups.ts#selectGroupsFromGivenElements";
    const looked = line({
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "l1",
            content: `Decision — reuse ${own}: the only candidate that reproduces every example\nFetch it: …`,
          },
        ],
      },
    });
    const file = "/work/excalidraw/packages/element/src/groups.ts";
    // The fix to the decided function's own file goes through, with no marker.
    expect(gate([shown, lookup, looked], file)).toBeUndefined();
    // Another file of the project is still held until the decided module is fetched.
    expect(
      gate([shown, lookup, looked], "/work/excalidraw/packages/element/src/other.ts"),
    ).toContain(own);
    // A package's module is never the project's own, whatever the path.
    expect(isOwnFile("bytes@3.1.2/index.js#format", "/p/index.js")).toBe(false);
    expect(isOwnFile("@lukeed/ms@2.0.2/dist/index.js#format", "/p/dist/index.js")).toBe(false);
    expect(isOwnFile("@acme/app/src/a.ts#f", "C:\\w\\src\\a.ts")).toBe(true);
    expect(isOwnFile(own, undefined)).toBe(false);
  });

  it("knows a versioned id of the project's own package by its package.json (calcom 29857)", () => {
    const root = mkdtempSync(join(tmpdir(), "own-"));
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ name: "calcom-monorepo", version: "0.0.0" }),
    );
    const file = join(root, "packages", "lib", "getIP.ts");
    expect(isOwnFile("calcom-monorepo@0.0.0/packages/lib/getIP.ts#parseIpFromHeaders", file)).toBe(
      true,
    );
    // Another package's module at the same path, or another file, is not the project's own.
    expect(isOwnFile("other@1.0.0/packages/lib/getIP.ts#parseIpFromHeaders", file)).toBe(false);
    expect(isOwnFile("calcom-monorepo@0.0.0/packages/lib/other.ts#f", file)).toBe(false);
    // With no package.json at that root, a versioned id is a package's.
    expect(isOwnFile("bytes@3.1.2/packages/lib/getIP.ts#f", file)).toBe(false);
    rmSync(root, { recursive: true, force: true });
  });

  it("holds a NONE said without a search by need-spec (#1854, revision 6b)", () => {
    const why = gate([shown, said(`${REUSE_GATE_NONE}: the candidates call node:crypto.`)]);
    expect(why).toContain(REUSE_GATE_MARKER);
    expect(why).toMatch(/a NONE needs a search by need-spec first/);
    expect(
      gate([shown], "/p/solution.ts", `// ${REUSE_GATE_NONE}: isURL accepts IP hosts.\n${code}`),
    ).toMatch(/a NONE needs a search by need-spec first/);
  });

  it("lets a NONE through after a search by need-spec, in the reply or in the code (#1828)", () => {
    expect(gate([shown, specSearch, said(`${REUSE_GATE_NONE}: none decided.`)])).toBe(undefined);
    expect(
      gate([shown, specSearch], "/p/solution.ts", `// ${REUSE_GATE_NONE}: none decided.\n${code}`),
    ).toBe(undefined);
  });

  it("does not count its own denial, which quotes the words, as the model's NONE", () => {
    const first = gate([shown]) as string;
    expect(gate([shown, denied(first)])).toContain(REUSE_GATE_MARKER);
  });

  it(`gives up after ${REUSE_GATE_MAX_DENIALS} denials for the request, so a session is never trapped`, () => {
    const why = gate([shown]) as string;
    const after = Array.from({ length: REUSE_GATE_MAX_DENIALS }, () => denied(why));
    expect(gate([shown, ...after])).toBeUndefined();
  });

  it("starts again for a later request's candidates", () => {
    expect(gate([shown, toolUse("mcp__yakcc__yakcc_get_module"), user("now x"), shown])).toContain(
      REUSE_GATE_MARKER,
    );
  });

  it("does nothing when no candidates were shown, or for a file that is not code", () => {
    expect(gate([user("write solve"), toolUse("Read")])).toBeUndefined();
    expect(gate([shown], "/p/NOTES.md")).toBeUndefined();
    expect(gate([shown], "/p/solution.ts", "// just a comment\n")).toBeUndefined();
  });

  it("reads a transcript tail that starts mid-line", () => {
    expect(gate(['ial line"}', shown])).toContain(REUSE_GATE_MARKER);
  });

  it("asks for no comment in the code in the no-marker arm (#2346 item 2)", () => {
    const before = process.env.YAKCC_ARM;
    process.env.YAKCC_ARM = "no-marker";
    try {
      const plain = gate([shown]);
      expect(plain).toContain(REUSE_GATE_MARKER);
      expect(plain).not.toContain(`// ${REUSE_GATE_NONE}`);
      expect(plain).toMatch(/no comment about yakcc/);
      const lookup = assistant({
        type: "tool_use",
        id: "l1",
        name: "mcp__yakcc__yakcc_lookup",
        input: { need: "x", examples: [{ args: [1], returns: 1 }] },
      });
      const looked = line({
        type: "user",
        message: {
          content: [
            { type: "tool_result", tool_use_id: "l1", content: "Decision — reuse deep-copy: …" },
          ],
        },
      });
      const held = gate([shown, lookup, looked]);
      expect(held).toContain("deep-copy");
      expect(held).not.toContain(`// ${REUSE_GATE_NONE}`);
      // A decline said in the reply, after the hold, lets the write through: nothing in the file.
      expect(
        gate([
          shown,
          lookup,
          looked,
          denied(held ?? ""),
          said(`${REUSE_GATE_NONE}: it drops Maps.`),
        ]),
      ).toBeUndefined();
      // A none from the lookup needs nothing written.
      expect(gate([shown, lookup])).toBeUndefined();
    } finally {
      if (before === undefined) Reflect.deleteProperty(process.env, "YAKCC_ARM");
      else process.env.YAKCC_ARM = before;
    }
  });

  it("holds a request's writes once in the hold-once arm, and a decline in the reply clears it (#2346 item 1)", () => {
    const before = process.env.YAKCC_ARM;
    process.env.YAKCC_ARM = "hold-once";
    try {
      const first = gate([shown]);
      expect(first).toContain(REUSE_GATE_MARKER);
      // One line naming the two ways forward.
      expect(first).not.toContain("\n");
      expect(first).toMatch(/Either call .* or say "yakcc: NONE <the reason>" in your reply/);
      // After one hold, the next write goes through, looked or not.
      expect(gate([shown, denied(first ?? "")])).toBeUndefined();
      // A decline said in the reply clears the request before any hold.
      expect(gate([shown, said(`${REUSE_GATE_NONE}: project logic.`)])).toBeUndefined();
      // A decided module is still named once.
      const lookup = assistant({
        type: "tool_use",
        id: "l1",
        name: "mcp__yakcc__yakcc_lookup",
        input: { need: "x", examples: [{ args: [1], returns: 1 }] },
      });
      const looked = line({
        type: "user",
        message: {
          content: [
            { type: "tool_result", tool_use_id: "l1", content: "Decision — reuse deep-copy: …" },
          ],
        },
      });
      const held = gate([shown, lookup, looked, said(`${REUSE_GATE_NONE}: no.`)]);
      expect(held).toContain("deep-copy");
      expect(gate([shown, lookup, looked, denied(held ?? "")])).toBeUndefined();
    } finally {
      if (before === undefined) Reflect.deleteProperty(process.env, "YAKCC_ARM");
      else process.env.YAKCC_ARM = before;
    }
    // The default arm still holds twice and wants a search before a NONE.
    expect(gate([shown, denied(`${REUSE_GATE_MARKER}: x`)])).toContain(REUSE_GATE_MARKER);
  });
});

describe("gentle-gate: cards that are all the project's own code, and any lookup (#2346, steward 12-23 14:40)", () => {
  const card = (id: string) =>
    `fetch: yakcc_get_module({ id: ${JSON.stringify(id)}, into: "<your file>", append: "<your code>" })`;
  const shownCards = (...ids: string[]) =>
    line({
      type: "attachment",
      attachment: {
        type: "hook_additional_context",
        content: [`${PROMPT_CONTEXT_MARKER}; …\n${ids.map(card).join("\n")}`],
      },
    });
  const withArm = <T>(arm: string | undefined, f: () => T): T => {
    const was = process.env.YAKCC_ARM;
    if (arm === undefined) Reflect.deleteProperty(process.env, "YAKCC_ARM");
    else process.env.YAKCC_ARM = arm;
    try {
      return f();
    } finally {
      if (was === undefined) Reflect.deleteProperty(process.env, "YAKCC_ARM");
      else process.env.YAKCC_ARM = was;
    }
  };
  const root = mkdtempSync(join(tmpdir(), "gentle-"));
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "calcom-monorepo", version: "0.0.0" }),
  );
  const file = join(root, "packages", "lib", "getIP.ts");

  it("reads the shown cards' ids from the context line, escaped or not", () => {
    expect(
      shownIds(shownCards("calcom-monorepo@0.0.0/apps/a.ts#f", "bytes@3.1.2/index.js#format")),
    ).toEqual(["calcom-monorepo@0.0.0/apps/a.ts#f", "bytes@3.1.2/index.js#format"]);
  });

  it("knows the project's own package by a missing version or by the package.json above the file", () => {
    expect(isOwnPackage("excalidraw-monorepo/packages/a.ts#f", file)).toBe(true);
    expect(isOwnPackage("calcom-monorepo@0.0.0/apps/web/x.tsx#BasePhoneInput", file)).toBe(true);
    expect(isOwnPackage("bytes@3.1.2/index.js#format", file)).toBe(false);
    expect(isOwnPackage("calcom-monorepo@0.0.0/a.ts#f", undefined)).toBe(false);
  });

  it("does not hold when every card is the project's own: the default since 12-24, own-cards-hold holds", () => {
    const own = shownCards("calcom-monorepo@0.0.0/packages/lib/isIpInBanlist.ts#isIpInBanlist");
    expect(withArm("own-cards-hold", () => gate([own], file))).toContain(REUSE_GATE_MARKER);
    expect(withArm(undefined, () => gate([own], file))).toBe(undefined);
    expect(withArm("gentle-gate", () => gate([own], file))).toBe(undefined);
    const mixed = shownCards("calcom-monorepo@0.0.0/a.ts#f", "bytes@3.1.2/index.js#format");
    expect(withArm("gentle-gate", () => gate([mixed], file))).toContain(REUSE_GATE_MARKER);
  });

  it("with a card that is not the project's own, decides every write as own-cards-hold does, hold for hold (steward 12-24 14:45)", () => {
    const mixed = shownCards("calcom-monorepo@0.0.0/a.ts#f", "bytes@3.1.2/index.js#format");
    const search = assistant({
      type: "tool_use",
      id: "s1",
      name: "mcp__yakcc__yakcc_lookup",
      input: { need: "x", examples: [{ input: ["a"], output: "a" }] },
    });
    const held = denied(`${REUSE_GATE_MARKER} held`);
    // A session's writes in order: before any search, after a hold, after a search, after a NONE.
    const sessions = [
      [mixed],
      [mixed, held],
      [mixed, held, held],
      [mixed, search],
      [mixed, said("yakcc: NONE no match")],
      [mixed, toolUse("Read"), held, search],
    ];
    const seen = new Set<string>();
    for (const t of sessions)
      for (const [path, text] of [
        [file, code],
        [join(root, "apps", "web", "x.tsx"), code],
        [file, "export const n = 1;\n"],
      ] as const) {
        const now = withArm(undefined, () => gate(t, path, text));
        seen.add(now === undefined ? "pass" : "hold");
        expect(now).toEqual(withArm("own-cards-hold", () => gate(t, path, text)));
      }
    // The comparison covers writes the gate holds and writes it lets through.
    expect([...seen].sort()).toEqual(["hold", "pass"]);
  });

  it("counts a lookup without examples as having looked, only in the arm", () => {
    const lookup = assistant({
      type: "tool_use",
      id: "l1",
      name: "mcp__yakcc__yakcc_lookup",
      input: { need: "x" },
    });
    expect(withArm(undefined, () => gate([shown, lookup]))).toContain(REUSE_GATE_MARKER);
    expect(withArm("gentle-gate", () => gate([shown, lookup]))).toBe(undefined);
    rmSync(root, { recursive: true, force: true });
  });
});

describe("reuseGate from session events (#2957, DEC-HOOK-SESSION-EVENTS-001)", () => {
  const cards: SessionEvent = { e: "cards", at: 1, ids: ["pkg@1.0.0/a.js#a"] };
  const looked = lookupEvent(
    "yakcc_lookup",
    { need: "trim", examples: [{ args: [" a "], returns: "a" }] },
    "Decision — none: no candidate passes every example.",
  );
  const denial = (decided?: boolean): SessionEvent => ({
    e: "denied",
    at: 2,
    ...(decided ? { decided: true } : {}),
  });
  const decide = (events: SessionEvent[], transcript: string[] = [], agentTranscript?: string[]) =>
    reuseGate({
      transcript: transcript.join("\n"),
      filePath: "/p/solution.ts",
      code,
      events,
      ...(agentTranscript !== undefined ? { agentTranscript: agentTranscript.join("\n") } : {}),
    });

  it("a lookup by any agent after the cards lets the write through; none holds it", () => {
    expect(decide([cards])).toContain(REUSE_GATE_MARKER);
    expect(decide([cards, looked])).toBeUndefined();
    expect(decide([cards, { e: "fetch", at: 3, id: "pkg@1.0.0/a.js#a" }])).toBeUndefined();
    // A lookup before the request's cards is another request's.
    expect(decide([looked, cards])).toContain(REUSE_GATE_MARKER);
  });

  it("a later request shown nothing near has no gate, whatever an earlier request was shown", () => {
    const nothingNear: SessionEvent = { e: "cards", at: 5, ids: [], shown: false };
    expect(decide([cards, nothingNear], [shown])).toBeUndefined();
    // A request after it that is shown cards has its gate again.
    expect(decide([cards, nothingNear, cards], [shown])).toContain(REUSE_GATE_MARKER);
  });

  it("does not hold again a file the session was let through for, under a later request's cards (#2960 row 2)", () => {
    const released: SessionEvent = { e: "released", at: 3, file: "/p/solution.ts" };
    // Request 1: looked, wrote solution.ts. Request 2's cards: the same file is not held again...
    expect(decide([cards, looked, released, cards])).toBeUndefined();
    // ...another file is.
    expect(
      reuseGate({
        transcript: "",
        filePath: "/p/other.ts",
        code,
        events: [cards, looked, released, cards],
      }),
    ).toContain(REUSE_GATE_MARKER);
  });

  it("counts the gate's own denials, at most REUSE_GATE_MAX_DENIALS per request, whoever writes", () => {
    expect(decide([cards, denial()])).toContain(REUSE_GATE_MARKER);
    expect(decide([cards, denial(), denial()])).toBeUndefined();
    // A new request's cards start a new count.
    expect(decide([cards, denial(), denial(), cards])).toContain(REUSE_GATE_MARKER);
  });

  it("does not count transcript lines that merely quote the gate's words (gap 1)", () => {
    const quoted = said(`The ${REUSE_GATE_MARKER} said something earlier.`);
    expect(decide([cards], [shown, quoted, quoted])).toContain(REUSE_GATE_MARKER);
  });

  it("holds a decided module until fetched, and a NONE said in a subagent's reply clears it once held", () => {
    const decidedLookup = lookupEvent(
      "yakcc_lookup",
      { need: "trim", examples: [{ args: [" a "], returns: "a" }] },
      "Decision — reuse pkg@1.0.0/a.js#trim: passes every example.",
    );
    expect(decide([cards, decidedLookup])).toContain("your search by need-spec decided");
    const none = said(`${REUSE_GATE_NONE} it trims only spaces`);
    expect(decide([cards, decidedLookup, denial(true)], [], [none])).toBeUndefined();
    expect(decide([cards, decidedLookup, denial(true)], [])).toContain(REUSE_GATE_MARKER);
  });

  it("decides as the transcript does for a single agent: events rebuilt from a transcript agree", () => {
    const lookupUse = assistant({
      type: "tool_use",
      id: "t1",
      name: "mcp__yakcc__yakcc_lookup",
      input: { need: "trim", examples: [{ args: [" a "], returns: "a" }] },
    });
    const result = (text: string) =>
      line({
        type: "user",
        message: { content: [{ type: "tool_result", tool_use_id: "t1", content: text }] },
      });
    const d = denied(`${REUSE_GATE_MARKER}: …`);
    const dd = denied(`${REUSE_GATE_MARKER}: your search by need-spec decided x`);
    const cases: { t: string[]; ev: SessionEvent[] }[] = [
      { t: [shown, toolUse("Read")], ev: [cards] },
      { t: [shown, d], ev: [cards, denial()] },
      { t: [shown, d, d], ev: [cards, denial(), denial()] },
      { t: [shown, lookupUse, result("Decision — none: …")], ev: [cards, looked] },
      {
        t: [shown, lookupUse, result("Decision — reuse pkg@1.0.0/a.js#trim: …")],
        ev: [
          cards,
          lookupEvent(
            "yakcc_lookup",
            { examples: [{ args: [1] }] },
            "Decision — reuse pkg@1.0.0/a.js#trim: …",
          ),
        ],
      },
      {
        t: [
          shown,
          lookupUse,
          result("Decision — reuse pkg@1.0.0/a.js#trim: …"),
          dd,
          said(`${REUSE_GATE_NONE} wrong`),
        ],
        ev: [
          cards,
          lookupEvent(
            "yakcc_lookup",
            { examples: [{ args: [1] }] },
            "Decision — reuse pkg@1.0.0/a.js#trim: …",
          ),
          denial(true),
        ],
      },
      { t: [shown, said(`${REUSE_GATE_NONE} none fits`)], ev: [cards] },
      { t: [shown, toolUse("mcp__yakcc__yakcc_get_module")], ev: [cards, { e: "fetch", at: 3 }] },
    ];
    for (const { t, ev } of cases) expect(decide(ev, t)).toEqual(gate(t));
  });

  it("reads the transcript as before when the events hold no cards", () => {
    expect(decide([looked], [shown, toolUse("Read")])).toEqual(gate([shown, toolUse("Read")]));
  });

  it("appends and reads a session's events, skipping a torn line", () => {
    const dir = mkdtempSync(join(tmpdir(), "session-events-"));
    try {
      expect(readSessionEvents("s", dir)).toBeUndefined();
      appendSessionEvent("s", cards, dir);
      writeFileSync(join(dir, "s.events.jsonl"), '{"e":"look', { flag: "a" });
      writeFileSync(join(dir, "s.events.jsonl"), "\n", { flag: "a" });
      appendSessionEvent("s", looked, dir);
      expect(readSessionEvents("s", dir)?.map((e) => e.e)).toEqual(["cards", "lookup"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the single-agent replay: events and transcript decide alike (#2957 bar 3)", () => {
  // Random single-agent sessions, built step by step as Claude Code and yakcc would record them:
  // each step goes into the transcript and, as the hooks and the MCP server would record it, into
  // the events. At every write both paths must decide alike; a denial is the gate's own answer.
  it("agrees at every write of 3000 random sessions, held writes included", () => {
    let seed = 2957;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    const results = [
      "Decision — none: no candidate passes every example.",
      "Decision — reuse pkg@1.0.0/a.js#trim: passes every example.",
      "Decision — reuse pkg@1.0.0/a.js#trim: passes every example. Caveat: depends on the time zone.",
      '{"decision":"reuse","id":"pkg@1.0.0/a.js#trim"}',
      '{"decision":"none"}',
      "1. pkg › trim\n   id: pkg@1.0.0/a.js#trim",
    ];
    let writes = 0;
    let disagreements = 0;
    let held = 0;
    for (let n = 0; n < 3000; n++) {
      const t: string[] = [user("write solve"), shown];
      const ev: SessionEvent[] = [{ e: "cards", at: 0, ids: [] }];
      for (let step = 0, steps = 1 + rand(12); step < steps; step++) {
        const k = rand(10);
        const id = `t${n}-${step}`;
        if (k === 0) {
          t.push(shown);
          ev.push({ e: "cards", at: step, ids: [] });
        } else if (k === 1) t.push(toolUse("Read"));
        else if (k === 2 || k === 3) {
          const args =
            rand(3) === 0
              ? { need: "trim" }
              : { need: "trim", examples: [{ args: [" a "], returns: "a" }] };
          const text = results[rand(results.length)] as string;
          t.push(
            assistant({ type: "tool_use", id, name: "mcp__yakcc__yakcc_lookup", input: args }),
          );
          t.push(
            line({
              type: "user",
              message: { content: [{ type: "tool_result", tool_use_id: id, content: text }] },
            }),
          );
          ev.push(lookupEvent("yakcc_lookup", args, text, id, step));
        } else if (k === 4) {
          const args = rand(2) === 0 ? { query: "trim" } : { spec: { behavior: "trim" } };
          const text = results[rand(results.length)] as string;
          t.push(
            assistant({
              type: "tool_use",
              id,
              name: "mcp__yakcc__yakcc_find_modules",
              input: args,
            }),
          );
          t.push(
            line({
              type: "user",
              message: { content: [{ type: "tool_result", tool_use_id: id, content: text }] },
            }),
          );
          ev.push(lookupEvent("yakcc_find_modules", args, text, id, step));
        } else if (k === 5) {
          t.push(toolUse("mcp__yakcc__yakcc_get_module"));
          ev.push({ e: "fetch", at: step });
        } else if (k === 6) t.push(said(`${REUSE_GATE_NONE} none fits`));
        else {
          writes++;
          const before = gate(t);
          const after = reuseGate({
            transcript: t.join("\n"),
            filePath: "/p/solution.ts",
            code,
            events: ev,
          });
          // A session with no cards in its events is judged from its transcript: the same call.
          if (before !== after) disagreements++;
          if (before !== undefined) {
            held++;
            t.push(denied(before));
            ev.push({
              e: "denied",
              at: step,
              ...(before.includes("your search by need-spec decided") ? { decided: true } : {}),
            });
          }
        }
      }
    }
    expect(writes).toBeGreaterThan(2500);
    expect(held).toBeGreaterThan(500);
    expect(disagreements).toBe(0);
  });
});

describe("reuseGate without events: a subagent's own transcript (the fallback, #2957)", () => {
  const lookup = assistant({
    type: "tool_use",
    id: "t1",
    name: "mcp__yakcc__yakcc_lookup",
    input: { need: "trim", examples: [{ args: [" a "], returns: "a" }] },
  });
  const sub = (lines: string[]) =>
    reuseGate({
      transcript: [user("write solve"), shown, toolUse("Agent")].join("\n"),
      filePath: "/p/solution.ts",
      code,
      agentTranscript: lines.join("\n"),
    });

  it("reads the writing subagent's own transcript: its lookup lets its write through", () => {
    expect(sub([user("implement solve"), lookup])).toBeUndefined();
    expect(sub([user("implement solve"), toolUse("Read")])).toContain(REUSE_GATE_MARKER);
  });

  it("counts the subagent's denials from its own transcript", () => {
    const d = denied(`${REUSE_GATE_MARKER}: …`);
    expect(sub([user("implement solve"), d])).toContain(REUSE_GATE_MARKER);
    expect(sub([user("implement solve"), d, d])).toBeUndefined();
  });

  it("finds the subagent's transcript where Claude Code writes it", () => {
    expect(agentTranscriptPath("/h/.claude/projects/p/s1.jsonl", "a1")).toBe(
      join("/h/.claude/projects/p", "s1", "subagents", "agent-a1.jsonl"),
    );
  });

  it("tells a turn Claude Code started on its own from the person's prompt", () => {
    expect(isPersonsPrompt("Write a function that formats bytes")).toBe(true);
    expect(isPersonsPrompt("<task-notification>\n<task-id>a1</task-id>")).toBe(false);
    expect(isPersonsPrompt('<cross-session-message from-session="s">hi')).toBe(false);
  });
});
