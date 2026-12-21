// Row 25: session withoutEarlierThinking vs ai@6 pruneMessages({reasoning:"before-last-message"}).
// Both are compared as the call site uses them: the result goes through pruneMessages (default empty-message removal).
import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";
const require = createRequire("/tmp/b3v2-lookup/B/ai/package.json");
const { pruneMessages } = require("ai");

function withoutEarlierThinking(messages) {
  let newest = -1;
  messages.forEach((msg, i) => { if (msg.role === "user") newest = i; });
  return messages.map((msg, i) => {
    if (msg.role !== "assistant" || i > newest || !Array.isArray(msg.content)) return msg;
    const content = msg.content.filter((part) => !(part.type === "reasoning" && part.providerOptions?.anthropic));
    return content.length === msg.content.length ? msg : { ...msg, content };
  });
}
// wrapper: 1 line
const candidate = (m) => pruneMessages({ messages: m, reasoning: "before-last-message" });
const session = (m) => pruneMessages({ messages: withoutEarlierThinking(m) });

const R = (t) => ({ type: "reasoning", text: t, providerOptions: { anthropic: { signature: "sig" + t } } });
const Rplain = (t) => ({ type: "reasoning", text: t });
const T = (t) => ({ type: "text", text: t });
const U = (t) => ({ role: "user", content: [T(t)] });
const A = (...p) => ({ role: "assistant", content: p });
const TC = (id) => ({ type: "tool-call", toolCallId: id, toolName: "display_diagram", input: { xml: "<a/>" } });
const TR = (id) => ({ role: "tool", content: [{ type: "tool-result", toolCallId: id, toolName: "display_diagram", output: { type: "text", value: "ok" } }] });
const sys = { role: "system", content: "You draw diagrams" };

const cases = {
  "single user": [U("hi")],
  "user,assistant(R,T),user": [U("a"), A(R("1"), T("x")), U("b")],
  "two earlier turns": [U("a"), A(R("1"), T("x")), U("b"), A(R("2"), T("y")), U("c")],
  "system + turns": [sys, U("a"), A(R("1"), T("x")), U("b")],
  "string-content assistant": [U("a"), { role: "assistant", content: "plain" }, U("b")],
  "earlier tool loop": [U("a"), A(R("1"), TC("t1")), TR("t1"), A(R("2"), T("done")), U("b")],
  "reasoning-only earlier answer": [U("a"), A(R("1")), U("b")],
  "continuation: assistant after last user (tool loop in progress)": [U("a"), A(R("1"), TC("t1")), TR("t1")],
  "continuation 2 steps": [U("a"), A(R("1"), TC("t1")), TR("t1"), A(R("2"), TC("t2")), TR("t2")],
  "last is assistant with reasoning": [U("a"), A(R("1"), T("x"))],
  "earlier non-anthropic reasoning": [U("a"), A(Rplain("1"), T("x")), U("b")],
  "earlier mixed": [U("a"), A(R("1"), Rplain("2"), T("x")), U("b")],
  "no reasoning anywhere": [U("a"), A(T("x")), U("b"), A(T("y")), U("c")],
};
let agree = 0, n = 0;
for (const [name, msgs] of Object.entries(cases)) {
  n++;
  const ok = isDeepStrictEqual(session(structuredClone(msgs)), candidate(structuredClone(msgs)));
  if (ok) agree++; else console.log("DISAGREE:", name);
}
console.log(`agree ${agree}/${n}`);
