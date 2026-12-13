# Disclosure: a build during the G-haiku run (#2001)

From about 22:51:35 to 22:52:09 UTC on 2026-12-12, `packages/mcp-registry/dist` held a change from
#2008: after a `none` decision, `yakcc_find_modules`' note says to spec-search each part a library
call could do. The change was not meant for this run, and the old build was restored at 22:52:09.

An MCP server loads that build once, when it starts. Three G-haiku sessions started a server in or
next to that window, so each may have been given the new note, and only after a search that decided
`none`:

- `mac-address-valid`, server started 22:51:38
- `lat-long-valid`, server started 22:51:44
- `ean-valid`, server started 22:52:08

Their rows are kept as they are and reported with this note. No row was dropped or rerun.
