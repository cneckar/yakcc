// Whether a stored root agrees with a new root on the new root's own stored tests (#2793, the
// steward's condition on `--promote`, 22:45 12-28): a root is kept out as equivalent to a stored
// one only if the two also agree there. Admission keeps those tests balanced across the root's
// distinct answers (measure.mjs `storedTests`), so they hold both answers of a predicate.
//
//   node agree.mjs <tests.json> <twin closure.ts> <twin name>
//
// Prints one JSON line: { tests, used, agreed, first? }. `used` counts the tests whose arguments
// decode exactly from the differential's key; one carrying a mark (`[undefined]`, `[Date …]`, a
// BigInt written `<n>n`, a non-finite number) is not run, so it is neither an agreement nor not.
// An outcome is compared as differential.mjs compares it: the result's key, or a throw by its
// kind and message, two engine-raised messages of the same kind agreeing.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** V8's own messages, as differential.mjs lists them (ENGINE_MESSAGES). */
const ENGINE = [
  /^.+ is not iterable( \(cannot read property Symbol\(Symbol\.iterator\)\))?$/,
  /^.+ is not a function( or its return value is not iterable)?$/,
  /^.+ is not a constructor$/,
  /^.+ is not defined$/,
  /^Cannot read properties of (undefined|null) \(reading '.*'\)$/s,
  /^Cannot set properties of (undefined|null) \(setting '.*'\)$/s,
  /^Cannot destructure /,
  /^Cannot create property '.*' on /s,
  /^Cannot access '.*' before initialization$/,
  /^Assignment to constant variable\.$/,
  /^Cannot convert (undefined or null|a Symbol value|a BigInt value|object) to /,
  /^Cannot mix BigInt and other types/,
];

/** A result's key, as differential.mjs writes it (`key` over `comparable`). */
function key(value) {
  const seen = new WeakSet();
  return JSON.stringify(value, (_, v) => {
    if (typeof v === "bigint") return `${v}n`;
    if (typeof v === "number" && !Number.isFinite(v)) return String(v);
    if (v === undefined) return "[undefined]";
    if (typeof v === "function") return "[function]";
    if (typeof v === "object" && v !== null) {
      if (seen.has(v)) return "[cycle]";
      seen.add(v);
      if (v instanceof RegExp) return `[RegExp ${String(v)}]`;
      if (v instanceof Error) return `[${v.constructor?.name ?? "Error"}: ${v.message}]`;
      if (v instanceof Date) return `[Date ${v.getTime()}]`;
      if (v instanceof Map) return ["[Map]", ...v];
      if (v instanceof Set) return ["[Set]", ...v];
      if (ArrayBuffer.isView(v))
        return ["[bytes]", ...new Uint8Array(v.buffer, v.byteOffset, v.byteLength)];
    }
    return v;
  });
}

/** A call's arguments back from their key, or undefined when the key holds a mark. */
function decode(text) {
  let exact = true;
  const value = JSON.parse(text, (_, x) => {
    if (
      typeof x === "string" &&
      (/^\[.*\]$/s.test(x) || /^-?\d+n$/.test(x) || /^(NaN|-?Infinity)$/.test(x))
    )
      exact = false;
    return x;
  });
  return exact && Array.isArray(value) ? value : undefined;
}

function outcome(f, xs) {
  try {
    return { text: key(f(...xs)) };
  } catch (e) {
    const kind = e?.constructor?.name ?? typeof e;
    const message = e instanceof Error ? e.message : String(e);
    return { text: `threw ${kind}: ${message}`, kind, message };
  }
}

function agrees(stored, got) {
  if (stored === got.text) return true;
  if (got.kind === undefined) return false;
  const m = /^threw (\S+): (.*)$/s.exec(stored);
  return (
    m !== null &&
    m[1] === got.kind &&
    ENGINE.some((r) => r.test(m[2])) &&
    ENGINE.some((r) => r.test(got.message))
  );
}

const [testsFile, closure, name] = process.argv.slice(2);
const tests = JSON.parse(readFileSync(testsFile, "utf8"));
const m = await import(pathToFileURL(closure).href);
const exported = Object.values(m).filter((v) => typeof v === "function");
const f = m[name] ?? (exported.length === 1 ? exported[0] : undefined);
if (typeof f !== "function") {
  console.log(
    JSON.stringify({ tests: tests.length, used: 0, agreed: 0, why: `no function ${name}` }),
  );
  process.exit(0);
}
let used = 0;
let agreed = 0;
let first;
for (const t of tests) {
  const xs = decode(t.args);
  if (xs === undefined) continue;
  used++;
  const got = outcome(f, xs);
  if (agrees(t.outcome, got)) agreed++;
  else first ??= { args: t.args, stored: t.outcome, twin: got.text.slice(0, 200) };
}
console.log(JSON.stringify({ tests: tests.length, used, agreed, ...(first ? { first } : {}) }));
