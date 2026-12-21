# Order 2 lookup (#2232): do the functions sessions wrote already exist?

The rule was fixed before the lookup. Each outermost function goes in one column:
- (a) **project**: the repository at the parent commit already does its job.
- (b) **corpus**: B18 has a module that does it (18 packages).
- (c) **npm**: a published package the corpus lacks does it.
- (d) **none**: nothing found does it.

A match must be shown by running the function and the candidate on the same inputs, and the agree count is given. A wrapper may be at most 15 lines. A candidate that was tried and disagreed leaves the row at (d), and the table still shows it. A nested function takes its outer function's column. A rewrite (`rewroteParent`) counts as (a) only when the parent's old version does the new job when run.

The bar, fixed by the steward before the list existed: (a)+(b) on at least 1 in 10 functions.

| row | task | function | outermost | rewrite | column | candidate tried | agree |
|---|---|---|---|---|---|---|---|
| 0 | excalidraw/excalidraw#13020 | `getAtomicUnits` | yes | yes | none | parent getAtomicUnits (Stats/utils.ts:259, the old version the task asked to change): 6/14 exact, 7/14 as unordered sets; getMaximumGroups (packages/element/src/groups.ts:190): 11/14 as unordered sets (ignores which groups are selected, so it merges members selected individually) | – |
| 1 | excalidraw/excalidraw#13008 | `renderRemoteSelectionBox` | yes |  | none | renderSelectionElement (packages/element/src/renderElement.ts:993): not run | – |
| 2 | excalidraw/excalidraw#13008 | `addCollabLassoPoints` | yes |  | none | LaserTrails.addCollabPoints (laserTrails.ts @parent): not run | – |
| 3 | excalidraw/excalidraw#13008 | `createCollabLassoTrail` | yes |  | none | LaserTrails.getOrCreateCollabTrail (@parent): not run | – |
| 4 | excalidraw/excalidraw#12883 | `parseDelimitedText` | yes |  | none | corpus csv-parse@6.2.1 sync parse {relax_quotes,relax_column_count,trim,skip_empty_lines,skip_records_with_empty_values}: 17/20 (throws on `"Big" Tom,1`, on unclosed quote `"abc,1`, and on a quoted field followed by text under the wrong delimiter); ltrim+manual trim variant 16/20; npm papaparse@5.7.2 {skipEmptyLines:'greedy', trim transform}: 16/20 (same malformed-quote cases + `  "x" ,2`); parent parseDelimitedLines (inner helper of tryParseSpreadsheet, plain split): 8/20 | – |
| 5 | excalidraw/excalidraw#12883 | `readQuotedCell` | no |  | none |  | – |
| 6 | excalidraw/excalidraw#12883 | `readCell` | no |  | none |  | – |
| 7 | excalidraw/excalidraw#12868 | `retryChunkLoad` | yes |  | npm | async-retry@1.3.3 (retry@0.13.1): retries 2, minTimeout 500, factor 3, randomize false; bail unless isModuleLoadError && navigator.onLine; rethrow last error | 12/12 |
| 8 | excalidraw/excalidraw#12852 | `ImageExportModal` | no | yes | none |  | – |
| 9 | excalidraw/excalidraw#12737 | `getTextLineStyle` | yes |  | none |  | – |
| 10 | excalidraw/excalidraw#12737 | `pasteTextAsLines` | yes |  | none |  | – |
| 11 | excalidraw/excalidraw#12737 | `pasteAsSingleText` | yes |  | none |  | – |
| 12 | excalidraw/excalidraw#12737 | `offerSplit` | yes |  | none |  | – |
| 13 | excalidraw/excalidraw#12737 | `offerPasteAsSingle` | yes |  | none |  | – |
| 14 | excalidraw/excalidraw#12712 | `getPastedLines` | yes |  | none | normalizeWrappedText (SearchMenu.tsx:595 @parent): not run | – |
| 15 | excalidraw/excalidraw#12712 | `createTextElement` | no |  | none | parent createTextElements inside addTextFromPaste (App.clipboard.ts ~l.467 @542ad76): not run (needs measureText/canvas and app) | – |
| 16 | excalidraw/excalidraw#12712 | `lines` | no | yes | none |  | – |
| 17 | excalidraw/excalidraw#12712 | `splitPastedText` | yes |  | none |  | – |
| 18 | DayuanJiang/next-ai-draw-io#1095 | `requestRecord` | yes |  | none |  | – |
| 19 | DayuanJiang/next-ai-draw-io#1081 | `pngSizeEstimate` | yes |  | none | pngjs@7 real PNG encode size (npm) | 3/10 |
| 20 | DayuanJiang/next-ai-draw-io#1081 | `fitImages` | yes |  | none |  | – |
| 21 | DayuanJiang/next-ai-draw-io#1081 | `fitImageParts` | yes |  | none |  | – |
| 22 | DayuanJiang/next-ai-draw-io#1081 | `fitRequestImages` | yes |  | none |  | – |
| 23 | DayuanJiang/next-ai-draw-io#1081 | `transport` | no | yes | none |  | – |
| 24 | DayuanJiang/next-ai-draw-io#1081 | `transport` | no | yes | none |  | – |
| 25 | DayuanJiang/next-ai-draw-io#1066 | `withoutEarlierThinking` | yes |  | none | ai@6.0.351 pruneMessages({reasoning:'before-last-message'}) (npm) | 9/13 |
| 26 | calcom/cal.diy#30354 | `listBusyEventsWithTitles` | yes |  | none |  | – |
| 27 | calcom/cal.diy#30354 | `getAvailabilityWithTitles` | yes |  | none |  | – |
| 28 | calcom/cal.diy#30354 | `getAvailabilityForMode` | yes |  | none |  | – |
| 29 | calcom/cal.diy#30354 | `getEventSegmentsForDay` | yes |  | none |  | – |
| 30 | reactive-resume/reactive-resume#4033 | `main` | yes |  | none |  | – |
| 31 | reactive-resume/reactive-resume#4033 | `affectedPackages` | yes |  | npm | pnpm 9.15 selector --filter "...[<base>]" (pnpm -r ls --depth -1 --json) plus 1 line for the session's own global-file rule | 12/12 on file lists affectedPackages receives (12/13 counting an untracked-file case, which tests changedFiles' git ls-files --others, not this function); pnpm alone without the global-file line 10/13 |
| 32 | reactive-resume/reactive-resume#4033 | `boundaryViolations` | yes |  | none |  | – |
| 33 | reactive-resume/reactive-resume#4033 | `workspacePackages` | yes |  | none | @manypkg/get-packages@3.1.0 getPackagesSync (npm) + 8-line dependency-field wrapper | 3/5 |
| 34 | reactive-resume/reactive-resume#4020 | `fitGroupWidths` | yes |  | none |  | – |
| 35 | reactive-resume/reactive-resume#4001 | `PanelSplitter` | yes |  | none |  | – |
| 36 | reactive-resume/reactive-resume#4002 | `useResumeFileName` | yes |  | none |  | – |
| 37 | reactive-resume/reactive-resume#4003 | `outlineStops` | yes |  | none |  | – |
| 38 | reactive-resume/reactive-resume#4003 | `Divider` | yes | yes | none | parent Divider({label}) at outline.tsx:191 | – |
| 39 | reactive-resume/reactive-resume#4003 | `(anonymous)` | no |  | none |  | – |
| 40 | reactive-resume/reactive-resume#3960 | `formatMonth` | yes | yes | none | parent formatMonth(year:number, ...) at 3a7ed399 dates.ts:235, called as parent formatYearMonth did (Number(yearText)) | 36/88 |
| 41 | reactive-resume/reactive-resume#3941 | `AccountMismatch` | yes |  | none |  | – |
| 42 | reactive-resume/reactive-resume#3941 | `(anonymous)` | no |  | none |  | – |

## Counts over the 34 outermost functions

| column | functions |
|---|---:|
| (a) project | 0 |
| (b) corpus | 0 |
| (c) npm | 2 |
| (d) none | 32 |
| **(a)+(b)** | **0 / 34** (bar: at least 1 in 10) |

The two npm matches:
- `retryChunkLoad`: async-retry@1.3.3 with a 10-line wrapper agrees 12/12. p-retry@9.0.0 agrees 4/12, because it never retries a TypeError.
- `affectedPackages`: pnpm's `--filter "...[base]"` plus 1 line that repeats the session's own rule about root files agrees 12/12. Without that line it agrees 10/13. This one is borderline, since the wrapper carries project policy.

## Notes
- Row 15 (`createTextElement`, nested): by reading, the parent's `createTextElements` does the same steps. Its outer function, `addTextFromPaste`, already existed and was rewritten by the session, so it is not a listed row. It needs a canvas, so it was not run. Even counted as (a), the total would be 1 of 34.
- Rows 0 and 40 are rewrites whose parent versions were run. They agree on 6/14 and 36/88, because the old behavior is the bug each task fixed.
- Row 4 (`parseDelimitedText`): csv-parse@6.2.1, which is in the corpus, agrees on 17/20. papaparse agrees on 16/20. The task's own tests require malformed quotes to stay plain text, so neither matches.
- `lookup.jsonl` has every row's inputs, tried candidates and notes.
- `scripts/` holds each run. Scripts that use an npm package read it from `/tmp/b3v2-lookup/<batch>/…`, which was deleted after the run for disk. Each script names its reinstall path. Without that install, it prints the recorded count instead of a live one.
- The npm-tried counts for rows 7 and 31 were rerun live before this commit.

## airi (moeru-ai/airi)

airi's list (`functions-airi.jsonl`, 20 functions, 14 outermost) was committed in #2296 before this lookup ran. The lookup used the same rule and brief. Row numbers below index that file.

| row | task | function | outermost | rewrite | column | candidate tried | agree |
|---|---|---|---|---|---|---|---|
| 0 | moeru-ai/airi#3796 | `resolveMobileVoiceHoldZone` | yes |  | none | parent lift-to-cancel rule, composer-voice-input.vue:234 at 5d6f9a0c (cancelling = startY - clientY > 56): 10/20 | – |
| 1 | moeru-ai/airi#3788 | `rewriteImages` | yes |  | none | replaceToolResultImages (packages/stage-ui/src/stores/chat/image-projection.ts at d04ae63c), with rewriteImages called as "every image becomes the note": 7/10 (compared as JSON) | – |
| 2 | moeru-ai/airi#3788 | `encodeImageSmaller` | yes |  | none | compressImage (packages/stage-ui/src/components/scenarios/chat/composables/use-chat-images.ts at d04ae63c): not run | – |
| 3 | moeru-ai/airi#3788 | `fitRequestSize` | yes |  | none | parent search: maxBytes, 413, request size, byte budget in stage-ui and core-agent at d04ae63c: no candidate found | – |
| 4 | moeru-ai/airi#3788 | `(anonymous)` | no |  | none |  | – |
| 5 | moeru-ai/airi#3788 | `rounds` | no |  | none |  | – |
| 6 | moeru-ai/airi#3756 | `resolveErrorFailureView` | yes |  | none | parent search at 36a088bf: ChatFailure, error-card keys, 401/402/413/429 to view mappers in stage-ui/core-agent: no candidate found | – |
| 7 | moeru-ai/airi#3756 | `upstreamView` | yes |  | none | same parent search as row 6: no candidate found | – |
| 8 | moeru-ai/airi#3756 | `appendSendError` | no | yes | none | parent appendSendError (chat.ts:1591 at 36a088bf, the old version the task changed): not run | – |
| 9 | moeru-ai/airi#3763 | `useChatFloatingDragRegions` | yes |  | none | chat-floating.vue holdPointer/moveWithHeldPointer at 9f013e05: not run | – |
| 10 | moeru-ai/airi#3763 | `onPointerDown` | no |  | none |  | – |
| 11 | moeru-ai/airi#3760 | `desktopToolsBlocker` | yes |  | none | parent search at 707adcea: computer_act, exposure direct, bundledTerminalServerName (InteractiveArea.vue:161, mcp-servers/tool-exposure.ts): not run | – |
| 12 | moeru-ai/airi#3741 | `useMotionUpdatePluginIdleTransition` | yes |  | none | parent live2d search at 6b78b5d9: getParameterDefaultValue, _motionData.curves (Model.vue:456, contexts/live2d.ts:47): not run | – |
| 13 | moeru-ai/airi#3741 | `(anonymous)` | no |  | none |  | – |
| 14 | moeru-ai/airi#3744 | `summarizeSnapshot` | no |  | none |  | – |
| 15 | moeru-ai/airi#3744 | `untilForegroundQuiet` | yes |  | npm | @vueuse/core@14.4.0 until(getter).toBe(false), already a stage-ui dependency and used by stores/display-models.ts at parent 14fb0091, raced against the AbortSignal | 12/12 |
| 16 | moeru-ai/airi#3474 | `collectChatAudio` | yes |  | none | parent collectAudioChunks + decodeBase64Pcm (same file at c429bdad, the code the task replaced): 6/12 | – |
| 17 | moeru-ai/airi#3474 | `synthesizeChatAudio` | yes |  | none | parent createAudioFetch(apiKey, baseUrl, model)(_, {body}) (same file at c429bdad): 5/10 | – |
| 18 | moeru-ai/airi#3474 | `synthesizeSpeech` | yes |  | none | packages/provider-inference/src/providers/local/voicevox/engine.ts:126 synthesizeSpeech (named hint): not run | – |
| 19 | moeru-ai/airi#3474 | `fetchRoutes` | yes |  | none | parent extraMethods.listModels (same file at c429bdad): not run | – |

- Row 15 (`untilForegroundQuiet`) is the one match: @vueuse/core's `until(getter).toBe(false)` with an abort race, 8 lines of wrapper, agrees 12/12. It was rerun live before this commit. It is counted as (c) npm. The code lives in a published package, but airi already depends on @vueuse/core and calls `until()` at the parent. Counted as (a) instead, (a)+(b) would be 1 of 48. One difference does not show in the result: after an abort, `until()` keeps its watcher until the getter turns false, while the session's version stops at once.
- Rows 8 and 14 sit inside the chat store's setup function, which already existed and is not a listed row. Both are glue, scored (d).
- Rows 1, 16 and 17 ran against the parent code the task replaced. They agree on 7/10, 6/12 and 5/10, and the differences are what each task asked for.
- Scripts that need `/tmp/b3v2-lookup/C/deps` (@vueuse/core, @vue/runtime-core and a `vue` shim) name it in their header.
- airi's pass column is not reliable (9 rows had the typecheck killed for memory). That does not affect this list, which comes from the patches.

## Counts over all five repositories

| column | four repositories (34 outermost) | airi (14) | all (48) |
|---|---:|---:|---:|
| (a) project | 0 | 0 | 0 |
| (b) corpus | 0 | 0 | 0 |
| (c) npm | 2 | 1 | 3 |
| (d) none | 32 | 13 | 45 |
| **(a)+(b)** | 0 / 34 | 0 / 14 | **0 / 48** (bar: at least 1 in 10) |
