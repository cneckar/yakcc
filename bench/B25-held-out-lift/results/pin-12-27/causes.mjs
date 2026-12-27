// SPDX-License-Identifier: Apache-2.0
// How each session of set 1 on the pin ended, from the transcripts' yakcc calls: the lookups' decisions,
// whether a uuid session's examples held the true output (the task's case 1, lowercase, as the spec
// asks), and what it fetched.  node causes.mjs yakcc-calls.jsonl rows.jsonl
import { readFileSync } from "node:fs";
const L = readFileSync(process.argv[2], "utf8").trim().split("\n").map(JSON.parse);
// RFC 9562: v6 holds the 60-bit timestamp high bits first; v1 holds time_low, time_mid, then time_high.
const v6ToV1 = (u) => {
  const h = String(u).toLowerCase().replaceAll("-", "");
  if (!/^[0-9a-f]{12}6[0-9a-f]{19}$/.test(h)) return null;
  const ts = h.slice(0, 12) + h.slice(13, 16);
  const r = h.slice(16);
  return `${ts.slice(7)}-${ts.slice(3, 7)}-1${ts.slice(0, 3)}-${r.slice(0, 4)}-${r.slice(4)}`;
};
if (v6ToV1("1EC9414C-232A-6B00-B3C8-9E6BDECED846") !== "c232ab00-9414-11ec-b3c8-9e6bdeced846")
  throw new Error("v6ToV1");
for (const task of ["uuid-v6-to-v1", "set-cookie-parse", "duration-parts"]) {
  const tally = {};
  for (const l of L.filter((x) => x.task === task)) {
    const looks = l.yakccCalls.filter((c) => c.tool === "yakcc_lookup");
    const fetched = l.yakccCalls
      .filter((c) => c.tool === "yakcc_get_module" && !c.isError)
      .map((c) => c.input.id);
    const decs = looks.map((c) => /Decision — (\w+)/.exec(String(c.answer))?.[1] ?? "?");
    let wrong = "";
    if (task === "uuid-v6-to-v1") {
      // Each example on a v6 UUID: is its expected output the true conversion (lowercase, as the spec asks)?
      const ex = looks
        .flatMap((c) => c.input.examples || [])
        .filter((e) => typeof e.returns === "string" && v6ToV1(e.args?.[0]) !== null);
      wrong =
        ex.length === 0
          ? " no-uuid-examples"
          : ex.every((e) => e.returns === v6ToV1(e.args[0]))
            ? " right"
            : ex.every((e) => e.returns.toLowerCase() === v6ToV1(e.args[0]))
              ? " uppercase"
              : " wrong-conversion";
    }
    const k = `lookups=${looks.length} [${decs.join(",")}]${wrong} fetched=${fetched.length ? fetched.map((f) => f.split("#")[0].split("/")[0]).join("+") : "none"}`;
    tally[k] = (tally[k] || 0) + 1;
  }
  console.log(task, JSON.stringify(tally, null, 1));
}
