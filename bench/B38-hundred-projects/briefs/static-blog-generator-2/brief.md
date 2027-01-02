# Static blog generator core: publishing, URLs, archives, related posts, contents and feed links

Create `src/index.ts` (TypeScript; you may add other files under `src/`). Use only the standard library. All functions are pure: they take values, return values, and must not modify their arguments.

Dates are strings of the form `YYYY-MM-DD`. Except in `selectPublished`, you may assume every date is valid. "Slug order" means ascending plain string comparison (`<`), not locale collation. Within one input list, slugs are unique unless stated otherwise.

## 1. `selectPublished(posts, now, options?)`

- `posts`: array of `{ slug: string; date: string; draft?: boolean }`.
- `now`: a date string.
- `options`: `{ includeDrafts?: boolean; includeFuture?: boolean }`, both default `false`.
- Returns a new array of the same post objects.

Posts with `draft: true` are left out unless `includeDrafts` is true. Posts dated after `now` are left out unless `includeFuture` is true (a post dated exactly `now` is published). The two options are independent. The result is ordered newest first, ties in slug order.

Throw `RangeError` if `now` or the date of any post (including one that would be left out) is not exactly in `YYYY-MM-DD` form or is not a real calendar date (leap years follow the Gregorian rules).

```ts
selectPublished([{slug:"a",date:"2024-01-01"},{slug:"b",date:"2024-03-01"},{slug:"c",date:"2024-02-01",draft:true}], "2024-02-15")
// => [{slug:"a",date:"2024-01-01"}]
selectPublished([{slug:"z",date:"2024-01-01"},{slug:"m",date:"2024-01-01"},{slug:"f",date:"2025-01-01"}], "2024-01-01", {includeFuture:true})
// => [{slug:"f",date:"2025-01-01"},{slug:"m",date:"2024-01-01"},{slug:"z",date:"2024-01-01"}]
```

## 2. `assignPermalinks(posts, pattern)`

- `posts`: array of `{ slug: string; date: string }`. Here slugs may repeat. Slugs contain only `a-z`, `0-9` and `-`.
- Returns `string[]`: one URL path per post, in the same order as the input.

A token in `pattern` is a colon followed by the longest possible non-empty run of the characters `a-z` and `_`. The tokens are `:year` (4 digits), `:month` (2 digits), `:day` (2 digits) and `:slug`; each may appear any number of times. Throw `Error` if the pattern contains any other token, or does not contain `:slug` (even when `posts` is empty).

After substitution the path is normalised: it starts with `/`, ends with `/`, and runs of several slashes become one.

No two posts may get the same path. Posts claim paths from oldest date to newest (same date: input order). Each post takes its normalised path if nobody has claimed it; otherwise it takes the first unclaimed one of the variants with `-2`, `-3`, ... added just before the final `/`.

```ts
assignPermalinks([{slug:"hello",date:"2024-03-05"}], ":year/:month/:day/:slug")
// => ["/2024/03/05/hello/"]
assignPermalinks([{slug:"news",date:"2024-05-01"},{slug:"news",date:"2023-01-01"}], "//posts//:slug/")
// => ["/posts/news-2/", "/posts/news/"]
```

## 3. `buildArchive(posts)`

- `posts`: array of `{ slug: string; date: string }`.
- Returns `Array<{ year: number; count: number; months: Array<{ month: number; count: number; slugs: string[] }> }>`.

Posts are grouped by year, then by month (`month` is 1–12). Only years and months that have posts appear. Years are listed newest first, as are months within a year. Slugs within a month are ordered newest date first, ties in slug order. `count` is the number of posts in that year or month. No posts gives `[]`.

```ts
buildArchive([{slug:"a",date:"2024-01-09"},{slug:"b",date:"2024-01-20"}])
// => [{year:2024,count:2,months:[{month:1,count:2,slugs:["b","a"]}]}]
buildArchive([{slug:"x",date:"2023-12-31"},{slug:"y",date:"2024-02-01"}])
// => [{year:2024,count:1,months:[{month:2,count:1,slugs:["y"]}]},
//     {year:2023,count:1,months:[{month:12,count:1,slugs:["x"]}]}]
```

## 4. `relatedPosts(posts, slug, limit)`

- `posts`: array of `{ slug: string; date: string; tags: string[] }`.
- Returns the slugs (`string[]`) of at most `limit` posts related to the post named `slug`.

Tags are compared after trimming surrounding whitespace and lowercasing. Empty tags are ignored, and a tag repeated within one post counts once. A post is related if it shares at least one tag with the target; the target itself is never listed.

Order the related posts by:
1. more shared tags first;
2. then the rarer shared tag first: for each candidate take, among the tags it shares with the target, the smallest number of posts (in the whole input, target included) carrying that tag; smaller goes first;
3. then newer date first;
4. then slug order.

Throw `Error` if no post has the given slug. Throw `RangeError` if `limit` is not a non-negative integer. A limit of `0` gives `[]`.

```ts
const posts = [
  {slug:"t",date:"2024-01-01",tags:["js","css"]},
  {slug:"a",date:"2024-01-02",tags:["JS"]},
  {slug:"b",date:"2023-01-01",tags:["js","css"]},
  {slug:"c",date:"2022-01-01",tags:["css"]},
  {slug:"d",date:"2024-01-03",tags:["go"]},
  {slug:"e",date:"2021-01-01",tags:["js"]},
];
relatedPosts(posts, "t", 10) // => ["b","c","a","e"]   (css is on 3 posts, js on 4)
relatedPosts(posts, "a", 2)  // => ["t","b"]
```

## 5. `buildToc(markdown, options?)`

- `options`: `{ minLevel?: number; maxLevel?: number }`, defaults `2` and `3`. Throw `RangeError` unless both (after applying defaults) are integers from 1 to 6 with `minLevel <= maxLevel`.
- Returns `TocItem[]`, where `TocItem = { level: number; text: string; anchor: string; children: TocItem[] }`.

Lines end with `\n` or `\r\n`.

**Headings.** A heading is a line that begins (no indentation) with 1–6 `#` followed by at least one space or tab. The number of `#` is its level. Its text is the rest of the line, processed in this order: trim; remove a closing run of `#` that is preceded by a space or tab; replace each inline link `[label](url)` with `label`; delete all backticks and asterisks; trim. A heading whose text ends up empty is ignored entirely.

**Code fences.** A line that begins (no indentation) with three backticks or three tildes opens a code block. The block ends at the next line that begins with the same three characters; if there is none, it runs to the end. Nothing inside a code block is a heading.

**Anchors.** Lowercase the text; delete every character that is not a Unicode letter, Unicode number, space, tab, `-` or `_`; turn each run of spaces, tabs and hyphens into a single `-`; strip leading and trailing `-`. If nothing is left, use `section`. Anchors are unique across **all** headings of the document, including those outside the level range, in document order: if an anchor is already used, take the first unused of `anchor-1`, `anchor-2`, ...

**Tree.** Only headings with levels in the range are listed. Each is a child of the nearest earlier listed heading with a smaller level, or a top-level item if there is none. Document order is kept.

```ts
buildToc("# Title\n## Set *up*\n### The `cli`\n## Set up ##")
// => [{level:2,text:"Set up",anchor:"set-up",children:[
//        {level:3,text:"The cli",anchor:"the-cli",children:[]}]},
//     {level:2,text:"Set up",anchor:"set-up-1",children:[]}]
buildToc("### [Docs](/d) & more!\n```\n## no\n```\n## Next")
// => [{level:3,text:"Docs & more!",anchor:"docs-more",children:[]},
//     {level:2,text:"Next",anchor:"next",children:[]}]
```

## 6. `absolutizeUrls(html, siteUrl, pagePath)`

Makes links in a post's HTML absolute so that it can be put in a feed. Returns the rewritten HTML.

- `siteUrl`: must start with `http://` or `https://`, otherwise throw `Error`. It may include a sub-path (`https://x.org/blog`). Trailing slashes are ignored.
- `pagePath`: the path of the post within the site; must start with `/`, otherwise throw `Error`.

Rewrite the value of every `href="..."` and `src="..."` attribute (lowercase name, preceded by whitespace, no spaces around `=`, double quotes). Everything else, including other attributes such as `data-src`, stays exactly as it was. You may assume such text occurs only inside tags.

Apply the first rule that matches the value:
1. Empty, starting with `//`, or starting with a scheme (a letter, then any letters, digits, `+`, `.` or `-`, then `:`): unchanged.
2. Starting with `#` or `?`: `siteUrl + pagePath + value`.
3. Starting with `/`: `siteUrl + value`.
4. Otherwise it is relative to the directory of `pagePath` (everything up to and including its last `/`). The result is `siteUrl` + the resolved path + the value's query and fragment unchanged. To resolve, apply the path part of the value (before the first `?` or `#`) to that directory: `.` means the current directory and `..` the parent (never going above `/`). A trailing `/`, or a final `.` or `..` segment, leaves the result ending in `/`.

```ts
absolutizeUrls('<a href="/about">A</a> <img src="cat.png">', "https://x.org/blog/", "/2024/hello/")
// => '<a href="https://x.org/blog/about">A</a> <img src="https://x.org/blog/2024/hello/cat.png">'
absolutizeUrls('<a href="#top">T</a> <a href="../other/?q=1">O</a> <a href="mailto:a@b.c">M</a>', "https://x.org", "/2024/hello/")
// => '<a href="https://x.org/2024/hello/#top">T</a> <a href="https://x.org/2024/other/?q=1">O</a> <a href="mailto:a@b.c">M</a>'
```
