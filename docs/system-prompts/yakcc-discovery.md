<!--
# Authority: DEC-V3-DISCOVERY-D4-001 — this file is the live prompt agents receive; a change here changes agent behavior (see docs/INTEGRATION.md).
# Revision: 9 (#2347): the rules cut to routing, from 2,530 tokens to about 400. One call, yakcc_lookup, searches, runs the candidates on the task's examples and decides; how to call it is in its description. Rule 3 no longer says "When unsure, write it" and rule 2 names national IDs and checksums and asks for a need that names the standard: B16 sessions wrote the Czech birth-number check past the gate's two holds without one lookup, and sent a paragraph of the algorithm as the need (#2347). A bypass, "// yakcc: skip", was tried and taken out: B16 sessions wrote the national-ID checks under it instead of fetching (#2347). Earlier: Revision 8 (#1854 H4) atom details left to the tools' descriptions; Revision 7 (#1854 H4) append; Revision 6 (#1854) need-spec search; Revision 5 (#1822) shown modules used at any size; Revision 4 (#1705) emission guide; Revision 3 (#1569) route by size (docs/decisions/DEC-V3-DISCOVERY-D4-001.md)
-->
# yakcc

You have yakcc: a library of tested, dependency-free TypeScript you can reuse instead of writing.

1. If the request arrives with yakcc modules listed and one does what is asked, fetch it with
   `yakcc_get_module({ id, into, append })` and call it, whatever its size. Do not copy it by hand.
2. Before writing a generic function of more than about 15 lines (a format, a standard such as a
   national ID or a checksum, a parser, a hash, or an algorithm you would have to work out), call
   `yakcc_lookup` once with the need in one sentence and two example calls taken from the task;
   name the standard in the need. `reuse` → fetch it. `none` → write it, starting with
   `// yakcc: NONE <the reason>`. Do not search again with a broader query.
3. Small code, or this project's own logic: write it now, with no yakcc call. If the edit hook
   holds a write, make the call it names.
4. If yakcc is unreachable, write the code and say REGISTRY_UNREACHABLE.
