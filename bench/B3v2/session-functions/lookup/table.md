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
| 0 | excalidraw/excalidraw#13020 | `getAtomicUnits` | yes | yes | none | [object Object],[object Object] | – |
| 1 | excalidraw/excalidraw#13008 | `renderRemoteSelectionBox` | yes |  | none | [object Object] | – |
| 2 | excalidraw/excalidraw#13008 | `addCollabLassoPoints` | yes |  | none | [object Object] | – |
| 3 | excalidraw/excalidraw#13008 | `createCollabLassoTrail` | yes |  | none | [object Object] | – |
| 4 | excalidraw/excalidraw#12883 | `parseDelimitedText` | yes |  | none | [object Object],[object Object],[object Object] | – |
| 5 | excalidraw/excalidraw#12883 | `readQuotedCell` | no |  | none |  | – |
| 6 | excalidraw/excalidraw#12883 | `readCell` | no |  | none |  | – |
| 7 | excalidraw/excalidraw#12868 | `retryChunkLoad` | yes |  | npm | async-retry@1.3.3 (retry@0.13.1): retries 2, minTimeout 500, factor 3, randomize false; bail unless isModuleLoadError && navigator.onLine; rethrow last error | 12/12 |
| 8 | excalidraw/excalidraw#12852 | `ImageExportModal` | no | yes | none |  | – |
| 9 | excalidraw/excalidraw#12737 | `getTextLineStyle` | yes |  | none |  | – |
| 10 | excalidraw/excalidraw#12737 | `pasteTextAsLines` | yes |  | none |  | – |
| 11 | excalidraw/excalidraw#12737 | `pasteAsSingleText` | yes |  | none |  | – |
| 12 | excalidraw/excalidraw#12737 | `offerSplit` | yes |  | none |  | – |
| 13 | excalidraw/excalidraw#12737 | `offerPasteAsSingle` | yes |  | none |  | – |
| 14 | excalidraw/excalidraw#12712 | `getPastedLines` | yes |  | none | [object Object] | – |
| 15 | excalidraw/excalidraw#12712 | `createTextElement` | no |  | none | [object Object] | – |
| 16 | excalidraw/excalidraw#12712 | `lines` | no | yes | none |  | – |
| 17 | excalidraw/excalidraw#12712 | `splitPastedText` | yes |  | none |  | – |
| 18 | DayuanJiang/next-ai-draw-io#1095 | `requestRecord` | yes |  | none | parent grep for navigator.connection / request timing helpers: none | – |
| 19 | DayuanJiang/next-ai-draw-io#1081 | `pngSizeEstimate` | yes |  | none | pngjs@7 real PNG encode size (npm) | 3/10 |
| 20 | DayuanJiang/next-ai-draw-io#1081 | `fitImages` | yes |  | none | parent components/chat/attachments.ts shrinkImage (createImageBitmap->canvas->JPEG at max 2000px a side) | – |
| 21 | DayuanJiang/next-ai-draw-io#1081 | `fitImageParts` | yes |  | none | – | – |
| 22 | DayuanJiang/next-ai-draw-io#1081 | `fitRequestImages` | yes |  | none | – | – |
| 23 | DayuanJiang/next-ai-draw-io#1081 | `transport` | no | yes | none | – | – |
| 24 | DayuanJiang/next-ai-draw-io#1081 | `transport` | no | yes | none | – | – |
| 25 | DayuanJiang/next-ai-draw-io#1066 | `withoutEarlierThinking` | yes |  | none | ai@6.0.351 pruneMessages({reasoning:'before-last-message'}) (npm) | 9/13 |
| 26 | calcom/cal.diy#30354 | `listBusyEventsWithTitles` | yes |  | none | parent GoogleCalendarSubscription.adapter fetchEvents (events.list pagination) | – |
| 27 | calcom/cal.diy#30354 | `getAvailabilityWithTitles` | yes |  | none | – | – |
| 28 | calcom/cal.diy#30354 | `getAvailabilityForMode` | yes |  | none | – | – |
| 29 | calcom/cal.diy#30354 | `getEventSegmentsForDay` | yes |  | none | parent EventList.tsx filter (dayjs(event.start).isSame(day,'day')); weeklyview/utils/index.ts helpers; date-fns (corpus) has interval primitives only | – |
| 30 | reactive-resume/reactive-resume#4033 | `main` | yes |  | none | – | – |
| 31 | reactive-resume/reactive-resume#4033 | `affectedPackages` | yes |  | npm | pnpm 9.15 selector --filter "...[<base>]" (pnpm -r ls --depth -1 --json) plus 1 line for the session's own global-file rule | 12/12 on file lists affectedPackages receives (12/13 counting an untracked-file case, which tests changedFiles' git ls-files --others, not this function); pnpm alone without the global-file line 10/13 |
| 32 | reactive-resume/reactive-resume#4033 | `boundaryViolations` | yes |  | none | not run: 'turbo boundaries' (turbo.json tags), the tool this task removes | – |
| 33 | reactive-resume/reactive-resume#4033 | `workspacePackages` | yes |  | none | @manypkg/get-packages@3.1.0 getPackagesSync (npm) + 8-line dependency-field wrapper | 3/5 |
| 34 | reactive-resume/reactive-resume#4020 | `fitGroupWidths` | yes |  | none | – | – |
| 35 | reactive-resume/reactive-resume#4001 | `PanelSplitter` | yes |  | none | – | – |
| 36 | reactive-resume/reactive-resume#4002 | `useResumeFileName` | yes |  | none | – | – |
| 37 | reactive-resume/reactive-resume#4003 | `outlineStops` | yes |  | none | – | – |
| 38 | reactive-resume/reactive-resume#4003 | `Divider` | yes | yes | none | parent Divider({label}) at outline.tsx:191 | – |
| 39 | reactive-resume/reactive-resume#4003 | `(anonymous)` | no |  | none | – | – |
| 40 | reactive-resume/reactive-resume#3960 | `formatMonth` | yes | yes | none | parent formatMonth(year:number, ...) at 3a7ed399 dates.ts:235, called as parent formatYearMonth did (Number(yearText)) | 36/88 |
| 41 | reactive-resume/reactive-resume#3941 | `AccountMismatch` | yes |  | none | – | – |
| 42 | reactive-resume/reactive-resume#3941 | `(anonymous)` | no |  | none | – | – |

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
- airi's plain run is still going. Its functions will be listed and looked up in a separate change.
