// SPDX-License-Identifier: Apache-2.0
// #1366's acceptance for V8's Torque and CSA built-ins (DEC-DUC-V8-BUILTIN-GRAPHS-001): V8's own
// Array.prototype.lastIndexOf (Torque) and Array.prototype.indexOf (CSA), raised from the graphs
// V8's compiler builds and written as C++ by raise-turbofan.ts, run inside Node on Node's own heap
// (its arrays, strings and numbers, its roots and its runtime functions), equal Node's on generated
// arrays, search values and start indices.
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { type TfGraph, turbofanToCpp } from "./raise-turbofan.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
// The graphs are V8 12.4.254.21's, as Node 22 builds it: no pointer compression, no sandbox.
const config = (process.config as { variables?: Record<string, unknown> }).variables ?? {};
const sameV8 =
  process.versions.v8.startsWith("12.4.254.21") &&
  config.v8_enable_pointer_compression === 0 &&
  config.v8_enable_sandbox === 0 &&
  process.platform === "linux" &&
  process.arch === "x64";

const VENDOR = fileURLToPath(new URL("../vendor/", import.meta.url));
const GRAPHS = join(VENDOR, "v8/torque/graphs");
const ADDON = fileURLToPath(new URL("./__fixtures__/turbofan-node-addon.cc", import.meta.url));
const CASES = fileURLToPath(new URL("./__fixtures__/turbofan-node-cases.ts", import.meta.url));

/** C functions V8's code calls directly, by external reference: Node's exported symbol for each. */
const V8_C_FUNCTIONS: Readonly<Record<string, string>> = {
  search_string_raw_one_one: "_ZN2v88internal15SearchStringRawIKhS2_EElPNS0_7IsolateEPKT_iPKT0_ii",
  search_string_raw_one_two: "_ZN2v88internal15SearchStringRawIKhKtEElPNS0_7IsolateEPKT_iPKT0_ii",
  search_string_raw_two_one: "_ZN2v88internal15SearchStringRawIKtKhEElPNS0_7IsolateEPKT_iPKT0_ii",
  search_string_raw_two_two: "_ZN2v88internal15SearchStringRawIKtS2_EElPNS0_7IsolateEPKT_iPKT0_ii",
  jsarray_array_join_concat_to_sequential_string:
    "_ZN2v88internal7JSArray33ArrayJoinConcatToSequentialStringEPNS0_7IsolateEmlmm",
  smi_lexicographic_compare_function:
    "_ZN2v88internal3Smi20LexicographicCompareEPNS0_7IsolateENS0_6TaggedIS1_EES5_",
  orderedhashmap_gethash_raw: "_ZN2v88internal14OrderedHashMap7GetHashEPNS0_7IsolateEm",
  copy_fast_number_jsarray_elements_to_typed_array:
    "_ZN2v88internal41CopyFastNumberJSArrayElementsToTypedArrayEmmmmm",
  copy_typed_array_elements_to_typed_array:
    "_ZN2v88internal34CopyTypedArrayElementsToTypedArrayEmmmm",
  copy_typed_array_elements_slice: "_ZN2v88internal27CopyTypedArrayElementsSliceEmmmm",
  JSDate_GetField: "_ZN2v88internal6JSDate8GetFieldEPNS0_7IsolateEmm",
  // BigInt arithmetic on digits (V8's src/objects/bigint.cc): each returns void or an int32.
  MutableBigInt_AbsoluteCompare: "_ZN2v88internal29MutableBigInt_AbsoluteCompareEmm",
  RightShiftResultLength: "_ZN2v88internal22RightShiftResultLengthEmjl",
  MutableBigInt_LeftShiftAndCanonicalize:
    "_ZN2v88internal38MutableBigInt_LeftShiftAndCanonicalizeEmml",
  MutableBigInt_RightShiftAndCanonicalize:
    "_ZN2v88internal39MutableBigInt_RightShiftAndCanonicalizeEmmlj",
  MutableBigInt_AbsoluteAddAndCanonicalize:
    "_ZN2v88internal40MutableBigInt_AbsoluteAddAndCanonicalizeEmmm",
  MutableBigInt_AbsoluteDivAndCanonicalize:
    "_ZN2v88internal40MutableBigInt_AbsoluteDivAndCanonicalizeEmmm",
  MutableBigInt_AbsoluteModAndCanonicalize:
    "_ZN2v88internal40MutableBigInt_AbsoluteModAndCanonicalizeEmmm",
  MutableBigInt_AbsoluteMulAndCanonicalize:
    "_ZN2v88internal40MutableBigInt_AbsoluteMulAndCanonicalizeEmmm",
  MutableBigInt_AbsoluteSubAndCanonicalize:
    "_ZN2v88internal40MutableBigInt_AbsoluteSubAndCanonicalizeEmmm",
  MutableBigInt_BitwiseOrNegNegAndCanonicalize:
    "_ZN2v88internal44MutableBigInt_BitwiseOrNegNegAndCanonicalizeEmmm",
  MutableBigInt_BitwiseOrPosNegAndCanonicalize:
    "_ZN2v88internal44MutableBigInt_BitwiseOrPosNegAndCanonicalizeEmmm",
  MutableBigInt_BitwiseOrPosPosAndCanonicalize:
    "_ZN2v88internal44MutableBigInt_BitwiseOrPosPosAndCanonicalizeEmmm",
  MutableBigInt_BitwiseAndNegNegAndCanonicalize:
    "_ZN2v88internal45MutableBigInt_BitwiseAndNegNegAndCanonicalizeEmmm",
  MutableBigInt_BitwiseAndPosNegAndCanonicalize:
    "_ZN2v88internal45MutableBigInt_BitwiseAndPosNegAndCanonicalizeEmmm",
  MutableBigInt_BitwiseAndPosPosAndCanonicalize:
    "_ZN2v88internal45MutableBigInt_BitwiseAndPosPosAndCanonicalizeEmmm",
  MutableBigInt_BitwiseXorNegNegAndCanonicalize:
    "_ZN2v88internal45MutableBigInt_BitwiseXorNegNegAndCanonicalizeEmmm",
  MutableBigInt_BitwiseXorPosNegAndCanonicalize:
    "_ZN2v88internal45MutableBigInt_BitwiseXorPosNegAndCanonicalizeEmmm",
  MutableBigInt_BitwiseXorPosPosAndCanonicalize:
    "_ZN2v88internal45MutableBigInt_BitwiseXorPosPosAndCanonicalizeEmmm",

  try_string_to_index_or_lookup_existing:
    "_ZN2v88internal11StringTable32TryStringToIndexOrLookupExistingEPNS0_7IsolateEm",
};

/** unibrow::Utf16's HasUnpairedSurrogate and ReplaceUnpairedSurrogates (V8's src/strings/unicode.cc). */
const UTF16_C_FUNCTIONS: Readonly<Record<string, string>> = {
  Utf16_HasUnpairedSurrogate: `extern "C" uint64_t yk_v8_cfn_Utf16_HasUnpairedSurrogate(uint64_t a, uint64_t n) {
  const uint16_t* s = (const uint16_t*)a;
  for (uint64_t i = 0; i < n; i++) {
    uint16_t c = s[i];
    if (c >= 0xD800 && c <= 0xDBFF) { if (i + 1 < n && s[i + 1] >= 0xDC00 && s[i + 1] <= 0xDFFF) { i++; continue; } return 1; }
    if (c >= 0xDC00 && c <= 0xDFFF) return 1;
  }
  return 0;
}`,
  Utf16_ReplaceUnpairedSurrogates: `extern "C" uint64_t yk_v8_cfn_Utf16_ReplaceUnpairedSurrogates(uint64_t a, uint64_t b, uint64_t n) {
  const uint16_t* s = (const uint16_t*)a;
  uint16_t* d = (uint16_t*)b;
  for (uint64_t i = 0; i < n; i++) {
    uint16_t c = s[i];
    if (c >= 0xD800 && c <= 0xDBFF && i + 1 < n && s[i + 1] >= 0xDC00 && s[i + 1] <= 0xDFFF) { d[i] = c; d[i + 1] = s[i + 1]; i++; continue; }
    d[i] = (c >= 0xD800 && c <= 0xDFFF) ? 0xFFFD : c;
  }
  return 0;
}`,
};

/** The leaves the raised built-ins name, over Node's own isolate (see the addon's comment). */
function leaves(r: ReturnType<typeof turbofanToCpp>): string {
  const proto = (fn: string): string => {
    const m = new RegExp(`^extern "C" uint64_t ${fn}\\(([^)]*)\\);$`, "m").exec(r.source);
    if (m === null) throw new Error(`no prototype for ${fn}`);
    return (m[1] as string)
      .split(",")
      .map((p) => p.trim().split(" ")[0])
      .join(", ");
  };
  const lines = [
    ...r.roots.map((x) => `extern "C" uint64_t yk_v8_root_${x} = 0;`),
    `static const char* const ROOT_NAMES[] = {${r.roots.map((x) => JSON.stringify(x)).join(", ")}};`,
    `static uint64_t* const ROOT_SLOTS[] = {${r.roots.map((x) => `&yk_v8_root_${x}`).join(", ")}};`,
    ...r.externals.map((x) => `extern "C" uint64_t yk_v8_ext_${x} = 0;`),
    `static const struct { uint64_t* slot; const char* name; } EXTERNALS[] = {${r.externals
      .map((x) => `{&yk_v8_ext_${x}, ${JSON.stringify(x)}}`)
      .join(", ")}, {nullptr, nullptr}};`,
    ...r.builtinValues.map((x) => `extern "C" uint64_t yk_v8_builtin_${x} = 0;`),
    `static const struct { uint64_t* slot; const char* name; } BUILTIN_VALUES[] = {${r.builtinValues
      .map((x) => `{&yk_v8_builtin_${x}, ${JSON.stringify(x)}}, `)
      .join("")}{nullptr, nullptr}};`,
    ...r.heap.map((x) => `extern "C" uint64_t yk_v8_heap_${x} = 0;`),
    // Each is an internalized string (V8 prints `<String[n]: #text>`): the same object as the one
    // Node interns from its text.
    `static const struct { uint64_t* slot; const char* text; } HEAP_STRINGS[] = {${r.heap
      .map((x) => {
        const m = /^<String\[(\d+)\]: #([\s\S]*)>$/.exec(r.heapLabels[x] as string);
        if (m === null) throw new Error(`a heap constant that is not a string: ${r.heapLabels[x]}`);
        return `{&yk_v8_heap_${x}, ${JSON.stringify(m[2])}}`;
      })
      .join(", ")}, {nullptr, nullptr}};`,
    ...r.runtime.map((f) => {
      const symbol = `_ZN2v88internal${`Runtime_${f}`.length}Runtime_${f}EiPmPNS0_7IsolateE`;
      return `namespace v8 { namespace internal { uint64_t Runtime_${f}(int n, uint64_t* a, void* i) { static auto fn = (uint64_t (*)(int, uint64_t*, void*))sym("${symbol}"); return fn(n, a, i); } } }`;
    }),
    ...r.calls.map((c) =>
      // V8's JavaScript call, through Node's (see js_call).
      /^Call_ReceiverIs(Any|NotNullOrUndefined|NullOrUndefined)$/.test(c)
        ? `extern "C" uint64_t V8B_${c}(uint64_t fp, uint64_t function, uint64_t argc, uint64_t context) { return js_call(fp, function, argc, context); }`
        : c === "Construct"
          ? `extern "C" uint64_t V8B_Construct(uint64_t fp, uint64_t target, uint64_t new_target, uint64_t argc, uint64_t context) { return js_construct(fp, target, new_target, argc, context); }`
          : `extern "C" uint64_t V8B_${c}(${proto(`V8B_${c}`)}) { uncovered("built-in ${c}"); }`,
    ),
    ...r.cfunctions.map((c) => {
      const libc = /^libc_(memset|memcpy|memmove|memchr)$/.exec(c)?.[1];
      const ps = proto(`yk_v8_cfn_${c}`);
      if (libc !== undefined)
        return `extern "C" uint64_t yk_v8_cfn_${c}(uint64_t a, uint64_t b, uint64_t n) { return (uint64_t)${libc}((void*)a, ${libc === "memset" || libc === "memchr" ? "(int)b" : "(void*)b"}, (size_t)n); }`;
      // V8's own C++ that its code calls directly (lane:c raises it), Node's exported copy here.
      const v8 = V8_C_FUNCTIONS[c];
      if (v8 !== undefined) {
        const k = ps.split(",").length;
        const as = Array.from({ length: k }, (_, i) => `uint64_t a${i}`).join(", ");
        const args = Array.from({ length: k }, (_, i) => `a${i}`).join(", ");
        return `extern "C" uint64_t yk_v8_cfn_${c}(${as}) { static auto fn = (uint64_t (*)(${ps}))sym("${v8}"); return fn(${args}); }`;
      }
      // V8's C++ for unpaired surrogates (lane:c raises it), as unibrow writes it: not every Node
      // exports these, so the harness has its own.
      const own = UTF16_C_FUNCTIONS[c];
      if (own !== undefined) return own;
      return `extern "C" uint64_t yk_v8_cfn_${c}(${ps}) { uncovered("C function ${c}"); }`;
    }),
  ];
  return `${lines.join("\n")}\n`;
}

const scratch = mkdtempSync(join(tmpdir(), "yakcc-turbofan-node-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe.skipIf(!hasClang || !sameV8)("V8's built-ins, raised, run on Node's own heap", () => {
  let addon = "";

  it("builds the raised built-ins as an addon over Node's isolate", () => {
    const graphs = readdirSync(GRAPHS)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .map((f) => JSON.parse(readFileSync(join(GRAPHS, f), "utf8")) as TfGraph);
    const r = turbofanToCpp(graphs);
    writeFileSync(join(scratch, "builtins.cc"), r.source);
    writeFileSync(join(scratch, "leaves.inc"), leaves(r));
    // The dispatch leaves the set names (a call through a computed target), over dispatch().
    const dispatch = [...r.source.matchAll(/^extern "C" uint64_t yk_v8_call_code_(\d+)\(/gm)].map(
      (m) => Number(m[1]),
    );
    // Calls through a computed C address (compiled regexp code, called with the C ABI): the address.
    const addressed = [
      ...r.source.matchAll(/^extern "C" uint64_t yk_v8_call_address_(\d+)\(/gm),
    ].map((m) => Number(m[1]));
    writeFileSync(
      join(scratch, "dispatch.inc"),
      [
        ...dispatch.map((n) => {
          const ps = Array.from({ length: n }, (_, i) => `uint64_t a${i}`);
          return `extern "C" uint64_t yk_v8_call_code_${n}(uint64_t target, uint64_t fp${ps.map((p) => `, ${p}`).join("")}) { uint64_t a[] = {${Array.from({ length: n }, (_, i) => `a${i}`).join(", ") || "0"}}; return dispatch(target, fp, a, ${n}); }`;
        }),
        ...addressed.map((n) => {
          const ps = Array.from({ length: n }, (_, i) => `uint64_t a${i}`);
          const ts = Array.from({ length: n }, () => "uint64_t").join(", ");
          const as = Array.from({ length: n }, (_, i) => `a${i}`).join(", ");
          // A regular expression's code (nine arguments). The cases run with
          // --regexp-interpret-all, so it is V8's bytecode interpreter's entry, a trampoline that
          // reads the root register C does not set: the interpreter, called directly.
          if (n === 9)
            return `extern "C" uint64_t yk_v8_call_address_9(uint64_t${ps.map((p) => `, ${p}`).join("")}) { static auto match = (uint64_t (*)(${ts}))sym("_ZN2v88internal19IrregexpInterpreter18MatchForCallFromJsEmimmPiiNS0_6RegExp10CallOriginEPNS0_7IsolateEm"); return (uint64_t)(int64_t)(int32_t)match(${as}); }`;
          return `extern "C" uint64_t yk_v8_call_address_${n}(uint64_t target${ps.map((p) => `, ${p}`).join("")}) { return ((uint64_t (*)(${ts}))target)(${as}); }`;
        }),
      ].join("\n"),
    );
    writeFileSync(
      join(scratch, "table.inc"),
      `static const Entry BUILTINS[] = {\n${graphs.map((g) => `  {"${g.builtin}", ${g.params}, (void*)V8B_${g.builtin}},`).join("\n")}\n};\n`,
    );
    copyFileSync(ADDON, join(scratch, "addon.cc"));
    const out = join(scratch, "addon.node");
    execFileSync("clang++", [
      "-std=c++20",
      "-O1",
      "-w",
      "-shared",
      "-fPIC",
      `-I${join(VENDOR, "node/src")}`,
      `-I${join(VENDOR, "v8/include")}`,
      "-DNAPI_VERSION=8",
      "-o",
      out,
      join(scratch, "addon.cc"),
    ]);
    addon = out;
  }, 120_000);

  // The cases run in a Node of their own (src/__fixtures__/turbofan-node-cases.ts): a young
  // generation too large to fill, so no collection moves an object under the raised code.
  it("each method equals Node's on generated receivers and arguments", () => {
    const run = spawnSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "--no-warnings",
        "--expose-gc",
        "--min-semi-space-size=64",
        "--max-semi-space-size=64",
        // Regular expressions as bytecode, run by V8's interpreter (C++), not native code.
        "--regexp-interpret-all",
        CASES,
        addon,
      ],
      { encoding: "utf8", cwd: fileURLToPath(new URL("..", import.meta.url)), maxBuffer: 1 << 26 },
    );
    // A crash names the method it was in (the cases write each one's name as it starts) and how
    // the process ended, with its seed, so a run can be repeated (TURBOFAN_SEED).
    if (run.status !== 0)
      throw new Error(
        `the cases ended with ${run.signal ?? `status ${run.status}`} (${run.stderr.split("\n")[0]}):\n${run.stderr.trim().split("\n").slice(-6).join("\n")}`,
      );
    const out = run.stdout;
    const results = JSON.parse(out.trim().split("\n").pop() as string) as {
      builtin: string;
      ok: boolean;
      error?: string;
    }[];
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(results.length).toBeGreaterThan(80);
  }, 600_000);
});
