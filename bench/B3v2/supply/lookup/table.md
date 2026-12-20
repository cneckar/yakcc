# B3 v2 supply lookup (#2232 step 3): 20 outermost helpers

Rule fixed before the lookup: corpus (B18's 18 packages, 3,143 modules) / npm package the corpus lacks / project-specific. Equivalence shown only by running reference and candidate on the same inputs; wrapper <= 15 lines.

| # | repo | PR | function | column | candidate | wrapper lines | inputs | agree |
|---|---|---|---|---|---|---|---|---|
| 1 | moeru-ai/airi | #3706 | `springEasing` | project | none (tried tailwindcss-spring@1.0.1 generateEase) | 4 | 4 | 0/4 |
| 2 | moeru-ai/airi | #3701 | `texts` | project | - | - | - | - |
| 3 | moeru-ai/airi | #3701 | `texts` | project | - | - | - | - |
| 4 | moeru-ai/airi | #3689 | `trackUploadEnd` | project | - | - | - | - |
| 5 | moeru-ai/airi | #3683 | `resolveCoverUrl` | project | - | - | - | - |
| 6 | moeru-ai/airi | #3666 | `useDrawerPush` | project | - | - | - | - |
| 7 | reactive-resume/reactive-resume | #3889 | `readPdfImport` | project | - | - | - | - |
| 8 | reactive-resume/reactive-resume | #3875 | `pageUnderPointer` | project | - | - | - | - |
| 9 | excalidraw/excalidraw | #12177 | `FileDropOverlay` | project | - | - | - | - |
| 10 | moeru-ai/airi | #3373 | `installBillingFixtures` | project | - | - | - | - |
| 11 | DayuanJiang/next-ai-draw-io | #890 | `canonicalizeElement` | project | none (tried xml-c14n@0.0.6 exc-c14n) | 3 | 8 draw.io <root> subtrees + 8 pairs, built from the cases the file's doc comments name | raw 0/8; equality verdicts 5/8 |
| 12 | DayuanJiang/next-ai-draw-io | #878 | `detectCharset` | project | none (tried html-encoding-sniffer@7.0.0) | 4 | 18 synthetic | decoder encoding 14/18; raw string 12/18 |
| 13 | excalidraw/excalidraw | #12063 | `snapScrollToDevicePixels` | project | - | - | - | - |
| 14 | reactive-resume/reactive-resume | #3830 | `useFloatingToolbarSpace` | project | - | - | - | - |
| 15 | moeru-ai/airi | #3511 | `parseComponentProps` | project | none (tried valibot@1.6.0 looseObject+safeParse) | 6 | 7 | 6/7 |
| 16 | moeru-ai/airi | #3493 | `reportedLocation` | project | - | - | - | - |
| 17 | reactive-resume/reactive-resume | #3784 | `NavigationFocus` | project | - | - | - | - |
| 18 | DayuanJiang/next-ai-draw-io | #600 | `isPrivateUrl` | npm | ipaddr.js@2.5.0 IPv4.parse(h).range() (+ IPv4.isValidFourPartDecimal) | 6 | 39 synthetic URLs of the two kinds the call sites pass | 39/39 |
| 19 | excalidraw/excalidraw | #11258 | `midpoint` | npm | fractional-indexing@3.2.0 generateKeyBetween | 3 | 25 distinct | 25/25 |
| 20 | DayuanJiang/next-ai-draw-io | #512 | `replaceHistoricalToolInputs` | project | - | - | - | - |

Rows with a candidate tried that failed keep column "project" and list the tried candidate in lookup.jsonl notes.

## Counts

- corpus: 0
- npm: 2
- project: 18
- **columns 1+2: 2 / 20** (bar: 5). One of the two (isPrivateUrl) is borderline: without it, 1/20.

## Notes per row

1. **springEasing** (moeru-ai/airi#3706): Closest npm: tailwindcss-spring@1.0.1 src/spring.js#generateEase (same bounce/perceptual-duration spring physics, zeta=1-bounce), 4-line wrapper. 0/4 same output and 0/4 same duration (e.g. 0.45,520 -> ref 1290 ms / 61 stops vs 1058 ms / 38 stops): different settle rule and Douglas-Peucker stops. spring-easing (CSSSpringEasing) takes mass/stiffness/damping and also simplifies stops. Corpus: nothing. scripts/run-springEasing.mjs Inputs: 4 (the 4 call sites: transition-bud.vue:26, morph-island.vue:32-34).
2. **texts** (moeru-ai/airi#3701): Arrow returning one English prompt template (profile import instructions). No call sites. Prompt text is project content; nothing to run against.
3. **texts** (moeru-ai/airi#3701): Arrow returning the Chinese version of the same prompt template. No call sites. Project content.
4. **trackUploadEnd** (moeru-ai/airi#3689): WHATWG ReadableStream pass-through that resolves `ended` on done/error/cancel. Generic in kind, but no corpus export and no npm export found with this contract: end-of-stream / Node stream.finished are for Node streams (and builtin), not a wrapped web stream returned with a promise. Not run: no candidate to run.
5. **resolveCoverUrl** (moeru-ai/airi#3683): Validates a cover URL against the app's own route /v1/announcements/<id>/cover under a base path; app policy. No corpus/npm equivalent.
6. **useDrawerPush** (moeru-ai/airi#3666): Vue composable (useRafFn/useEventListener, getBoundingClientRect on the drawer); UI behaviour, cannot be run meaningfully outside the app.
7. **readPdfImport** (reactive-resume/reactive-resume#3889): Dynamic-imports the project's own modules (./pdf-analysis, @reactive-resume/import, @reactive-resume/resume) and builds the project's import result shape.
8. **pageUnderPointer** (reactive-resume/reactive-resume#3875): DOM hit-test over the editor's rendered page canvases/figures (nearest by L1 box distance); depends on the editor's DOM layout. No npm/corpus export; not run (no candidate).
9. **FileDropOverlay** (excalidraw/excalidraw#12177): JSX map callback rendering the drop overlay's SVG file icons (classifier named it after FileDropOverlay). UI component content.
10. **installBillingFixtures** (moeru-ai/airi#3373): Playwright route fixtures for the app's billing endpoints; test-scenario data.
11. **canonicalizeElement** (DayuanJiang/next-ai-draw-io#890): Tried xml-c14n@0.0.6 exclusive C14N on @xmldom/xmldom (3-line wrapper). Output format differs on all 8, and c14n keeps whitespace-only text, so pretty-printed vs compact trees are judged different (3/8 verdicts disagree) - exactly what the gate must ignore. No corpus export. Stub: xmldom supplies the Element. scripts/run-canonicalizeElement.mjs Inputs: 8 draw.io <root> subtrees + 8 pairs, built from the cases the file's doc comments name (attribute order, pretty-printed whitespace) plus real edits; call site edit-gate.ts:72 only compares fingerprints with !==.
12. **detectCharset** (DayuanJiang/next-ai-draw-io#878): Tried html-encoding-sniffer@7.0.0 (transportLayerEncodingLabel from the same header regex, defaultEncoding UTF-8, maxPrescanBytes 4096; 4-line wrapper). Agrees on the 14 ordinary cases (raw labels like iso-8859-1 vs windows-1252 resolve to the same TextDecoder encoding). Disagrees on 4 inputs any user-supplied page can produce: quoted header charset with meta big5, unknown header label with a meta charset, meta charset=utf-16, UTF-8 BOM against a header. Not equivalent under the rule (candidate is arguably more correct). Generic in kind, but nothing equivalent. scripts/run-detectCharset.mjs Inputs: 18 synthetic (Content-Type, HTML bytes) pairs of the kind the one call site (parse-url/route.ts:101) gets from fetch; no tests exist.
13. **snapScrollToDevicePixels** (excalidraw/excalidraw#12063): Rounds appState.scrollX/Y to the device-pixel grid (zoom*scale) and returns the same object when unchanged; typed on Excalidraw's appState shape. No export does this (lodash round rounds to decimal places, not to 1/devicePixels). Not run: no candidate.
14. **useFloatingToolbarSpace** (reactive-resume/reactive-resume#3830): React hook (useState/useCallback ref, ResizeObserver, getComputedStyle) measuring the app's floating toolbar; cannot be run meaningfully without a DOM/React render.
15. **parseComponentProps** (moeru-ai/airi#3511): Tried valibot@1.6.0 looseObject(schema.entries) + safeParse (keeps unknown keys; 6-line wrapper). Fails the test 'keeps object-level schema actions': pipe(object, maxEntries(1)) must throw, the candidate returns the object. The only <=15-line wrapper that passes is the reference's own composition of valibot primitives (record check + safeParse(schema) + merge extras), which is the function itself, not a lookup hit. Corpus has zod, which cannot take a valibot schema. scripts/run-parseComponentProps.mjs Inputs: 7: all 5 parseComponentProps calls in the PR's index.test.ts + the 2 non-record values that test passes to safeParse (['Tokyo'], 'Tokyo') serialized as JSON, since the call site pages/index.vue:121 passes a string.
16. **reportedLocation** (moeru-ai/airi#3493): Analytics path policy: strip query/hash, map desktop hash routes and file:// to the app origin. App-specific routing rules; no equivalent export.
17. **NavigationFocus** (reactive-resume/reactive-resume#3784): React component (TanStack useRouterState + useEffect + requestAnimationFrame focusing the app's h1/main after navigation); needs a router and DOM.
18. **isPrivateUrl** (DayuanJiang/next-ai-draw-io#600): BORDERLINE: the wrapper keeps the reference's hostname policy (localhost, ::1, metadata.google.internal, .local/.internal/.localhost suffixes) and the catch-all; ipaddr.js replaces the IPv4 parsing and the private/loopback/link-local range table. Drop-in private-ip@3.0.2 (2-line wrapper) is 37/39: it also blocks 0.0.0.0 and 100.64.0.0/10, which the reference allows. Corpus: validator isIP/isIPRange only validate syntax. scripts/run-isPrivateUrl.mjs Inputs: 39 synthetic URLs of the two kinds the call sites pass (parse-url/route.ts:31 page URL, validate-model/route.ts:52 model base URL): public sites/providers, local model servers, every branch of the reference, common SSRF spellings; no tests exist.
19. **midpoint** (excalidraw/excalidraw#11258): Excalidraw vendors fractional-indexing; this midpoint is the npm package's internal midpoint restyled (the diff is only template strings and else-branch flattening). midpoint itself is not exported, so the wrapper calls generateKeyBetween('a0'+a, b==null ? 'a1' : 'a0'+b, digits).slice(2). Base 10 was not driven: excalidraw's validateOrderKey rejects the head letter unless it is in digits, so its callers use BASE_62. scripts/run-midpoint.mjs Inputs: 25 distinct (a, b, digits) captured at midpoint's 4 call sites (index.ts:234 x2, :250 x2, :258 x17, :267 x10) by driving excalidraw's own generateKeyBetween/generateNKeysBetween (upstream file at the merge commit, call-site lines rewritten to log) over appends, repeated inserts, N-key fills and the largest/smallest integer keys; no tests for this row.
20. **replaceHistoricalToolInputs** (DayuanJiang/next-ai-draw-io#512): Outermost of 3 rows (with '(anonymous)' and 'replacedContent'). Rewrites AI-SDK message history: drops tool calls with empty input and replaces display_diagram/edit_diagram inputs with the app's placeholder text. App tool names and prompt text; nothing equivalent.

## Scripts (in scripts/)

- mkref.mjs: extracts reference functions verbatim from helpers.jsonl into ref/*.ts (adds export; stubs: valibot imports and type aliases for parseComponentProps, `type Element = any` for canonicalizeElement).
- run-midpoint.mjs, run-isPrivateUrl.mjs, run-detectCharset.mjs, run-parseComponentProps.mjs, run-canonicalizeElement.mjs, run-springEasing.mjs: one comparison each. Run with `node --experimental-strip-types --no-warnings scripts/<file>` from this directory (node 22; node_modules is a symlink to npm/node_modules).
- build-output.mjs: writes lookup.jsonl and table.md.
- upstream/: excalidraw-fi-index.ts (excalidraw packages/fractional-indexing/src/index.ts at 3004c642), next-parse-url-route.ts and next-edit-gate.ts (call-site context), fetched from raw.githubusercontent.com.

Corpus search: export names in bench/B18-claude-code-session/.cache/module-index.cache.json (non-zod) were grepped for private/charset/encod/midpoint/fraction/spring/eas/canonical/stream/location/url/ip/snap/round/loose/passthrough; hits (validator isURL/isIP/isIPRange, lodash assign helpers, etc.) do not do any of the 20 jobs.

## Files here

`lookup.jsonl` has one row per function. `scripts/` holds the runs. Run them with `node --experimental-strip-types --no-warnings scripts/<f>` from a directory that holds `ref/`, which `scripts/mkref.mjs` writes from `../helpers.jsonl`, and `npm/`, the candidates installed with npm. The reference test files and call-site files are not copied here: they are the projects' own code, reachable at the merge commits in `helpers.jsonl`.
