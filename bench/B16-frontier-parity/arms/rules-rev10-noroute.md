<!--
# B18/B16 arm `no-route` (#2347, owner 12-22 23:50): revision 10 as merged, without the size route. Rule 2
# loses "of more than about 15 lines" (and "many" before rules), rule 3 loses "Small code, or". Nothing
# else changes. Paired with YAKCC_ARM=no-route, which drops the same words from yakcc_lookup's description.
-->
<!--
# Authority: DEC-V3-DISCOVERY-D4-001 — this file is the live prompt agents receive; a change here changes agent behavior (see docs/INTEGRATION.md).
# Revision: 10 (#2347, steward 12-22 14:35 and 15:35): rule 2's three glue lines out, they cost small tasks 10% on B18; one line in their place keeps the fetched module (B18 S3 +0.078 [+0.02, +0.13], small cost 0.90; B16 -0.020 [-0.067, +0.013]). Revision 9 (#2347): the rules cut to routing, from 2,530 tokens to about 400. One call, yakcc_lookup, searches, runs the candidates on the task's examples and decides; how to call it is in its description. Rule 3 no longer says "When unsure, write it" (it was a way out of the gate: B16 sessions wrote past its two holds without one lookup), and rule 2 asks for the standard in the need. Rule 2 says what to do with a fetched module, revision 8's "write the glue around it": without it, B16 sessions on the compact surface rewrote fetched modules whose behaviour differs from the task in one case, national IDs 30/45 against 37/45 with it (#2347). Rule 2 names kinds of work in the plan's words only, nothing narrower: a rule naming B16's own tasks would tune the rules to B16 (steward, #2347). A bypass, "// yakcc: skip", was tried and taken out: B16 sessions wrote the national-ID checks under it instead of fetching (#2347). Earlier: Revision 8 (#1854 H4) atom details left to the tools' descriptions; Revision 7 (#1854 H4) append; Revision 6 (#1854) need-spec search; Revision 5 (#1822) shown modules used at any size; Revision 4 (#1705) emission guide; Revision 3 (#1569) route by size (docs/decisions/DEC-V3-DISCOVERY-D4-001.md)
-->
# yakcc

You have yakcc: a library of tested, dependency-free TypeScript you can reuse instead of writing.

1. If the request arrives with yakcc modules listed and one does what is asked, fetch it with
   `yakcc_get_module({ id, into, append })` and call it, whatever its size. Do not copy it by hand.
2. Before writing a generic function, whatever its size (a format, a standard, a parser, a hash
   or checksum, or an algorithm with rules you would have to work out), call
   `yakcc_lookup` once with the need in one sentence and two example calls taken from the task;
   name the standard in the need. `reuse` → fetch it. `none` → write it, starting with
   `// yakcc: NONE <the reason>`. Do not search again with a broader query.
   Do not rewrite a module you fetched. If it differs from the task in one case, handle that case in
   your own code around the call.
3. This project's own logic: write it now, with no yakcc call. If the edit hook holds a write, make
   the call it names.
4. If yakcc is unreachable, write the code and say REGISTRY_UNREACHABLE.
