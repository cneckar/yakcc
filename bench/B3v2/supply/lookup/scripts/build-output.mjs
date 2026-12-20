// Writes lookup.jsonl and table.md from the decisions below (the numbers come from scripts/run-*.mjs).
import fs from "node:fs";
const S = new URL("..", import.meta.url).pathname;
const rows = fs
  .readFileSync(new URL("../../helpers.jsonl", import.meta.url).pathname, "utf8")
  .trim()
  .split("\n")
  .map(JSON.parse);
const NONE = { candidate: null, wrapperLines: null, inputs: null, agree: null };
const D = {
  0: {
    column: "project",
    ...NONE,
    tried: "tailwindcss-spring@1.0.1 generateEase",
    wrapperLines: 4,
    inputs: "4 (the 4 call sites: transition-bud.vue:26, morph-island.vue:32-34)",
    agree: "0/4",
    notes:
      "Closest npm: tailwindcss-spring@1.0.1 src/spring.js#generateEase (same bounce/perceptual-duration spring physics, zeta=1-bounce), 4-line wrapper. 0/4 same output and 0/4 same duration (e.g. 0.45,520 -> ref 1290 ms / 61 stops vs 1058 ms / 38 stops): different settle rule and Douglas-Peucker stops. spring-easing (CSSSpringEasing) takes mass/stiffness/damping and also simplifies stops. Corpus: nothing. scripts/run-springEasing.mjs",
  },
  1: {
    column: "project",
    ...NONE,
    notes:
      "Arrow returning one English prompt template (profile import instructions). No call sites. Prompt text is project content; nothing to run against.",
  },
  2: {
    column: "project",
    ...NONE,
    notes:
      "Arrow returning the Chinese version of the same prompt template. No call sites. Project content.",
  },
  3: {
    column: "project",
    ...NONE,
    notes:
      "WHATWG ReadableStream pass-through that resolves `ended` on done/error/cancel. Generic in kind, but no corpus export and no npm export found with this contract: end-of-stream / Node stream.finished are for Node streams (and builtin), not a wrapped web stream returned with a promise. Not run: no candidate to run.",
  },
  4: {
    column: "project",
    ...NONE,
    notes:
      "Validates a cover URL against the app's own route /v1/announcements/<id>/cover under a base path; app policy. No corpus/npm equivalent.",
  },
  5: {
    column: "project",
    ...NONE,
    notes:
      "Vue composable (useRafFn/useEventListener, getBoundingClientRect on the drawer); UI behaviour, cannot be run meaningfully outside the app.",
  },
  6: {
    column: "project",
    ...NONE,
    notes:
      "Dynamic-imports the project's own modules (./pdf-analysis, @reactive-resume/import, @reactive-resume/resume) and builds the project's import result shape.",
  },
  7: {
    column: "project",
    ...NONE,
    notes:
      "DOM hit-test over the editor's rendered page canvases/figures (nearest by L1 box distance); depends on the editor's DOM layout. No npm/corpus export; not run (no candidate).",
  },
  8: {
    column: "project",
    ...NONE,
    notes:
      "JSX map callback rendering the drop overlay's SVG file icons (classifier named it after FileDropOverlay). UI component content.",
  },
  9: {
    column: "project",
    ...NONE,
    notes: "Playwright route fixtures for the app's billing endpoints; test-scenario data.",
  },
  10: {
    column: "project",
    candidate: null,
    tried: "xml-c14n@0.0.6 exc-c14n",
    wrapperLines: 3,
    inputs:
      "8 draw.io <root> subtrees + 8 pairs, built from the cases the file's doc comments name (attribute order, pretty-printed whitespace) plus real edits; call site edit-gate.ts:72 only compares fingerprints with !==",
    agree: "raw 0/8; equality verdicts 5/8",
    notes:
      "Tried xml-c14n@0.0.6 exclusive C14N on @xmldom/xmldom (3-line wrapper). Output format differs on all 8, and c14n keeps whitespace-only text, so pretty-printed vs compact trees are judged different (3/8 verdicts disagree) - exactly what the gate must ignore. No corpus export. Stub: xmldom supplies the Element. scripts/run-canonicalizeElement.mjs",
  },
  11: {
    column: "project",
    candidate: null,
    tried: "html-encoding-sniffer@7.0.0",
    wrapperLines: 4,
    inputs:
      "18 synthetic (Content-Type, HTML bytes) pairs of the kind the one call site (parse-url/route.ts:101) gets from fetch; no tests exist",
    agree: "decoder encoding 14/18; raw string 12/18",
    notes:
      "Tried html-encoding-sniffer@7.0.0 (transportLayerEncodingLabel from the same header regex, defaultEncoding UTF-8, maxPrescanBytes 4096; 4-line wrapper). Agrees on the 14 ordinary cases (raw labels like iso-8859-1 vs windows-1252 resolve to the same TextDecoder encoding). Disagrees on 4 inputs any user-supplied page can produce: quoted header charset with meta big5, unknown header label with a meta charset, meta charset=utf-16, UTF-8 BOM against a header. Not equivalent under the rule (candidate is arguably more correct). Generic in kind, but nothing equivalent. scripts/run-detectCharset.mjs",
  },
  12: {
    column: "project",
    ...NONE,
    notes:
      "Rounds appState.scrollX/Y to the device-pixel grid (zoom*scale) and returns the same object when unchanged; typed on Excalidraw's appState shape. No export does this (lodash round rounds to decimal places, not to 1/devicePixels). Not run: no candidate.",
  },
  13: {
    column: "project",
    ...NONE,
    notes:
      "React hook (useState/useCallback ref, ResizeObserver, getComputedStyle) measuring the app's floating toolbar; cannot be run meaningfully without a DOM/React render.",
  },
  14: {
    column: "project",
    candidate: null,
    tried: "valibot@1.6.0 looseObject+safeParse",
    wrapperLines: 6,
    inputs:
      "7: all 5 parseComponentProps calls in the PR's index.test.ts + the 2 non-record values that test passes to safeParse (['Tokyo'], 'Tokyo') serialized as JSON, since the call site pages/index.vue:121 passes a string",
    agree: "6/7",
    notes:
      "Tried valibot@1.6.0 looseObject(schema.entries) + safeParse (keeps unknown keys; 6-line wrapper). Fails the test 'keeps object-level schema actions': pipe(object, maxEntries(1)) must throw, the candidate returns the object. The only <=15-line wrapper that passes is the reference's own composition of valibot primitives (record check + safeParse(schema) + merge extras), which is the function itself, not a lookup hit. Corpus has zod, which cannot take a valibot schema. scripts/run-parseComponentProps.mjs",
  },
  15: {
    column: "project",
    ...NONE,
    notes:
      "Analytics path policy: strip query/hash, map desktop hash routes and file:// to the app origin. App-specific routing rules; no equivalent export.",
  },
  16: {
    column: "project",
    ...NONE,
    notes:
      "React component (TanStack useRouterState + useEffect + requestAnimationFrame focusing the app's h1/main after navigation); needs a router and DOM.",
  },
  17: {
    column: "npm",
    candidate: "ipaddr.js@2.5.0 IPv4.parse(h).range() (+ IPv4.isValidFourPartDecimal)",
    wrapperLines: 6,
    inputs:
      "39 synthetic URLs of the two kinds the call sites pass (parse-url/route.ts:31 page URL, validate-model/route.ts:52 model base URL): public sites/providers, local model servers, every branch of the reference, common SSRF spellings; no tests exist",
    agree: "39/39",
    notes:
      "BORDERLINE: the wrapper keeps the reference's hostname policy (localhost, ::1, metadata.google.internal, .local/.internal/.localhost suffixes) and the catch-all; ipaddr.js replaces the IPv4 parsing and the private/loopback/link-local range table. Drop-in private-ip@3.0.2 (2-line wrapper) is 37/39: it also blocks 0.0.0.0 and 100.64.0.0/10, which the reference allows. Corpus: validator isIP/isIPRange only validate syntax. scripts/run-isPrivateUrl.mjs",
  },
  18: {
    column: "npm",
    candidate: "fractional-indexing@3.2.0 generateKeyBetween",
    wrapperLines: 3,
    inputs:
      "25 distinct (a, b, digits) captured at midpoint's 4 call sites (index.ts:234 x2, :250 x2, :258 x17, :267 x10) by driving excalidraw's own generateKeyBetween/generateNKeysBetween (upstream file at the merge commit, call-site lines rewritten to log) over appends, repeated inserts, N-key fills and the largest/smallest integer keys; no tests for this row",
    agree: "25/25",
    notes:
      "Excalidraw vendors fractional-indexing; this midpoint is the npm package's internal midpoint restyled (the diff is only template strings and else-branch flattening). midpoint itself is not exported, so the wrapper calls generateKeyBetween('a0'+a, b==null ? 'a1' : 'a0'+b, digits).slice(2). Base 10 was not driven: excalidraw's validateOrderKey rejects the head letter unless it is in digits, so its callers use BASE_62. scripts/run-midpoint.mjs",
  },
  19: {
    column: "project",
    ...NONE,
    notes:
      "Outermost of 3 rows (with '(anonymous)' and 'replacedContent'). Rewrites AI-SDK message history: drops tool calls with empty input and replaces display_diagram/edit_diagram inputs with the app's placeholder text. App tool names and prompt text; nothing equivalent.",
  },
};
const out = [];
rows.forEach((r, i) => {
  if (r.nestedIn) return;
  out.push({ repo: r.repo, pr: r.pr, name: r.name, row: i, ...D[i] });
});
fs.writeFileSync(S + "lookup.jsonl", out.map((o) => JSON.stringify(o)).join("\n") + "\n");
const n = (c) => out.filter((o) => o.column === c).length;
let md = `# B3 v2 supply lookup (#2232 step 3): 20 outermost helpers\n\nRule fixed before the lookup: corpus (B18's 18 packages, 3,143 modules) / npm package the corpus lacks / project-specific. Equivalence shown only by running reference and candidate on the same inputs; wrapper <= 15 lines.\n\n`;
md += `| # | repo | PR | function | column | candidate | wrapper lines | inputs | agree |\n|---|---|---|---|---|---|---|---|---|\n`;
out.forEach(
  (o, k) =>
    (md += `| ${k + 1} | ${o.repo} | #${o.pr} | \`${o.name}\` | ${o.column} | ${o.candidate ?? (o.tried ? `none (tried ${o.tried})` : "-")} | ${o.wrapperLines ?? "-"} | ${o.inputs ? o.inputs.split(/[:;(]/)[0].trim() : "-"} | ${o.agree ?? "-"} |\n`),
);
md += `\nRows with a candidate tried that failed keep column "project" and list the tried candidate in lookup.jsonl notes.\n\n## Counts\n\n- corpus: ${n("corpus")}\n- npm: ${n("npm")}\n- project: ${n("project")}\n- **columns 1+2: ${n("corpus") + n("npm")} / 20** (bar: 5). One of the two (isPrivateUrl) is borderline: without it, 1/20.\n\n## Notes per row\n\n`;
out.forEach(
  (o, k) =>
    (md += `${k + 1}. **${o.name}** (${o.repo}#${o.pr}): ${o.notes}${o.inputs ? ` Inputs: ${o.inputs}.` : ""}\n`),
);
md += `\n## Scripts (in scripts/)\n\n- mkref.mjs: extracts reference functions verbatim from helpers.jsonl into ref/*.ts (adds export; stubs: valibot imports and type aliases for parseComponentProps, \`type Element = any\` for canonicalizeElement).\n- run-midpoint.mjs, run-isPrivateUrl.mjs, run-detectCharset.mjs, run-parseComponentProps.mjs, run-canonicalizeElement.mjs, run-springEasing.mjs: one comparison each. Run with \`node --experimental-strip-types --no-warnings scripts/<file>\` from this directory (node 22; node_modules is a symlink to npm/node_modules).\n- build-output.mjs: writes lookup.jsonl and table.md.\n- upstream/: excalidraw-fi-index.ts (excalidraw packages/fractional-indexing/src/index.ts at 3004c642), next-parse-url-route.ts and next-edit-gate.ts (call-site context), fetched from raw.githubusercontent.com.\n\nCorpus search: export names in bench/B18-claude-code-session/.cache/module-index.cache.json (non-zod) were grepped for private/charset/encod/midpoint/fraction/spring/eas/canonical/stream/location/url/ip/snap/round/loose/passthrough; hits (validator isURL/isIP/isIPRange, lodash assign helpers, etc.) do not do any of the 20 jobs.\n`;
fs.writeFileSync(S + "table.md", md);
console.log(md.split("## Notes")[0]);
