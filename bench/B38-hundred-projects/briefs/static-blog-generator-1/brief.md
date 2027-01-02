# Static blog generator: core logic

Implement the pure logic at the heart of a static blog generator that turns Markdown posts into a site with tags, pagination and feeds.

Create one file, `src/index.ts`, in TypeScript, and export the functions below from it. Use only the standard library. The file is run directly by Node, which strips the types, so use only erasable TypeScript syntax (no `enum`, no `namespace`, no constructor parameter properties). All functions are pure: they do not read files or the clock, and they do not modify their arguments.

In the examples, strings are written as JavaScript string literals, so `\n` means a newline.

## 1. Front matter

`parseFrontMatter(source: string): { data: Record<string, string | boolean | string[]>; body: string }`

- First, every `\r\n` in the source is treated as `\n` (this also applies to the returned body).
- Front matter exists only if the very first line is exactly `---`. Otherwise `data` is `{}` and `body` is the whole source.
- The front matter ends at the next line that is exactly `---`. If there is no such line, throw an `Error`.
- `body` is everything after the closing line and its newline, unchanged (leading blank lines are kept). It is `""` if nothing follows.
- Between the two delimiters, lines that are empty or only whitespace are ignored. Every other line must contain a `:`, otherwise throw an `Error`. The key is the text before the first `:`, trimmed; an empty key throws an `Error`. The value is the rest of the line, trimmed. A repeated key keeps the last value.
- Value types, checked in this order:
  1. Starts with `[` and ends with `]`: a list of strings. Split the inside at every comma, trim each item, remove one pair of matching surrounding quotes (`"` or `'`) if present, then drop empty items. `[]` gives an empty list.
  2. Surrounded by a pair of matching quotes (`"…"` or `'…'`): the string inside, as is.
  3. Exactly `true` or `false`: a boolean.
  4. Anything else, including nothing: a string.

Examples:

- `parseFrontMatter("---\ntitle: Hello: World\ntags: [a, 'b c']\ndraft: true\n---\nText\n")` returns `{ data: { title: "Hello: World", tags: ["a", "b c"], draft: true }, body: "Text\n" }`
- `parseFrontMatter("# Just text")` returns `{ data: {}, body: "# Just text" }`

## 2. Slugs

`slugify(text: string): string`

Apply in order: remove accents (Unicode NFD decomposition, then delete the characters U+0300 to U+036F); lowercase; delete the apostrophes `'` and `’`; replace every run of characters other than `a-z` and `0-9` with a single `-`; remove leading and trailing `-`. If nothing is left, return `"untitled"`.

- `slugify("Crème Brûlée: A How-To!")` returns `"creme-brulee-a-how-to"`
- `slugify("Don't Panic")` returns `"dont-panic"`

`uniqueSlugs(titles: string[]): string[]`

Returns one slug per title, in the same order, with no two equal. Going through the titles in order, take `slugify(title)`; if an earlier title already received that slug, append `-2`, or `-3`, and so on, using the first result that no earlier title has received.

- `uniqueSlugs(["Hello", "hello!", "Hello"])` returns `["hello", "hello-2", "hello-3"]`
- `uniqueSlugs(["A", "A", "A 2"])` returns `["a", "a-2", "a-2-2"]`

## 3. Markdown to HTML

`renderMarkdown(markdown: string): string`

A small Markdown subset. `\r\n` is treated as `\n`. The output is the HTML of each block, joined with `\n`, with no trailing newline. Input with no blocks gives `""`.

Blocks:

- **Fenced code**: a line starting with three backticks opens it; the rest of that line, trimmed, is the language. It closes at the next line that is three backticks (trailing whitespace allowed), or at the end of the input. Output is `<pre><code class="language-LANG">`, then each content line escaped and followed by `\n`, then `</code></pre>`. With no language, the opening tag is just `<code>`. No Markdown is processed inside, and blank lines are kept.
- **Heading**: one to six `#` at the start of the line, followed by at least one space. Gives `<hN>text</hN>`, with the text trimmed. Seven or more `#`, or no space, is ordinary paragraph text.
- **List**: consecutive lines starting with `- ` (hyphen, space) form `<ul><li>first</li><li>second</li></ul>`, with each item's text trimmed and no newlines between the tags.
- **Blank lines** (empty or only whitespace) end the current paragraph or list and produce no output.
- **Paragraph**: any other consecutive lines. Trim each, join them with one space, and wrap in `<p>…</p>`.

A fence, heading or list line ends a paragraph or list without needing a blank line between.

Inline formatting applies to heading, list item and paragraph text:

- In all text, including code and link URLs, `&`, `<`, `>` and `"` become `&amp;`, `&lt;`, `&gt;` and `&quot;`. Apostrophes are left alone.
- `` `code` `` (non-empty) becomes `<code>code</code>`. Nothing inside a code span is treated as formatting. Code spans take priority over everything else.
- `[text](url)` becomes `<a href="url">text</a>`. The text is non-empty and has no `]`; the URL is non-empty and has no spaces or `)`. The text may contain other inline formatting; the URL is never formatted.
- `**text**` becomes `<strong>text</strong>`, and `*text*` becomes `<em>text</em>`. The text between the markers is non-empty and contains no `*` of its own (asterisks inside a code span or a link URL do not count). It may contain code spans and links.
- A backtick, bracket or asterisk that does not form one of these constructs stays as it is. You need not handle emphasis nested in or overlapping other emphasis, or backticks inside URLs.

Examples:

- `renderMarkdown("# Hi *there*\n\nSee [the **docs**](/d?a=1&b=2)\nnow.")` returns `"<h1>Hi <em>there</em></h1>\n<p>See <a href=\"/d?a=1&amp;b=2\">the <strong>docs</strong></a> now.</p>"`
- ``renderMarkdown("- `a<b`\n- two\n```js\nx = \"*y*\";\n```")`` returns `"<ul><li><code>a&lt;b</code></li><li>two</li></ul>\n<pre><code class=\"language-js\">x = &quot;*y*&quot;;\n</code></pre>"`

## 4. Excerpts

`makeExcerpt(html: string, maxLength: number): string`

Turns rendered HTML into a plain-text summary.

1. Replace each `</li>` with a space and delete every other tag (`<` up to the next `>`).
2. Decode `&lt;`, `&gt;`, `&quot;` and `&amp;`, in a single pass (`&amp;lt;` becomes `&lt;`).
3. Collapse every run of whitespace to one space and trim.
4. If the text's length is at most `maxLength`, return it. Otherwise return the longest run of whole words from the start whose length is at most `maxLength - 1`, followed by `…` (the single character U+2026). If not even the first word fits, return the first `maxLength - 1` characters followed by `…`.

Throw a `RangeError` if `maxLength` is not a positive integer.

- `makeExcerpt("<p>The <em>quick</em> brown fox</p>", 12)` returns `"The quick…"`
- `makeExcerpt("<ul><li>a &amp; b</li><li>c</li></ul>", 50)` returns `"a & b c"`

## 5. Choosing and ordering posts

`publishedPosts(posts: Post[], options: { now: string; includeDrafts?: boolean }): Post[]`

where `type Post = { slug: string; title: string; date: string; tags: string[]; draft?: boolean }`.

Dates and `now` are valid `YYYY-MM-DD` strings. Returns a new array without posts dated after `now` (a post dated `now` is included) and without posts where `draft` is `true`, unless `includeDrafts` is `true`. `includeDrafts` does not bring in future posts. Order: newest date first; equal dates by title ascending; equal titles by slug ascending. Titles and slugs are compared by plain string comparison (`<`), not by locale.

With `a = {slug:"a", title:"Zed", date:"2024-01-02", tags:[]}`, `b = {slug:"b", title:"Apple", date:"2024-01-02", tags:[]}`, `c = {slug:"c", title:"New", date:"2024-02-01", tags:[], draft:true}`:

- `publishedPosts([a, b, c], { now: "2024-03-01" })` returns `[b, a]`
- `publishedPosts([a, b, c], { now: "2024-03-01", includeDrafts: true })` returns `[c, b, a]`

## 6. Tag index

`buildTagIndex(posts: Post[]): { tag: string; slug: string; posts: Post[] }[]`

- Tags are grouped by `slugify(tag)`, so `"Node JS"` and `"node-js"` are the same tag.
- `tag` is the first spelling met (posts in input order, tags in their listed order), trimmed.
- Tags that are empty or only whitespace are ignored.
- A post appears at most once under a tag. Posts under a tag keep their input order. Drafts are not filtered out here.
- Entries are sorted by number of posts, largest first, then by `slug` ascending.

Examples (other post fields omitted here):

- For `p = {…, tags:["Node JS"]}` and `q = {…, tags:["web", "node-js"]}`, `buildTagIndex([p, q])` returns `[{ tag: "Node JS", slug: "node-js", posts: [p, q] }, { tag: "web", slug: "web", posts: [q] }]`
- For `r = {…, tags:["b", " A ", "a", "  "]}`, `buildTagIndex([r])` returns `[{ tag: "A", slug: "a", posts: [r] }, { tag: "b", slug: "b", posts: [r] }]`

## 7. Pagination

`paginate<T>(items: T[], perPage: number, basePath: string): { number: number; totalPages: number; items: T[]; url: string; prevUrl: string | null; nextUrl: string | null }[]`

- Splits the items, in order, into pages of `perPage`; the last may be shorter. Page numbers start at 1. With no items there is still one page, with `items: []`.
- `basePath` is normalised to start and end with a `/`, and every run of `/` becomes one. `""` and `"/"` both give `"/"`.
- Page 1's `url` is the normalised base; page N (N ≥ 2) is the base followed by `page/N/`.
- `prevUrl` is the url of page N−1 and `nextUrl` that of page N+1, or `null` where there is no such page.
- Throw a `RangeError` if `perPage` is not a positive integer.

Examples:

- `paginate([1, 2, 3], 2, "blog")` returns `[{ number: 1, totalPages: 2, items: [1, 2], url: "/blog/", prevUrl: null, nextUrl: "/blog/page/2/" }, { number: 2, totalPages: 2, items: [3], url: "/blog/page/2/", prevUrl: "/blog/", nextUrl: null }]`
- `paginate([], 5, "/")` returns `[{ number: 1, totalPages: 1, items: [], url: "/", prevUrl: null, nextUrl: null }]`

## 8. RSS feed

`renderRssFeed(site: { title: string; url: string; description: string }, posts: { slug: string; title: string; date: string; excerpt: string }[], limit?: number): string`

`limit` defaults to 10. Returns these lines joined with `\n`, with no indentation and no trailing newline:

```
<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
<channel>
<title>SITE TITLE</title>
<link>BASE/</link>
<description>SITE DESCRIPTION</description>
<item>
<title>POST TITLE</title>
<link>BASE/posts/SLUG/</link>
<guid>BASE/posts/SLUG/</guid>
<pubDate>DATE</pubDate>
<description>EXCERPT</description>
</item>
</channel>
</rss>
```

- `BASE` is `site.url` with all trailing `/` removed.
- There is one `<item>` block for each of the first `limit` posts, in the order given (the function does not sort or filter). With no posts or a limit of 0 there are no item blocks.
- `DATE` is midnight UTC of the post's date in the form `Tue, 05 Mar 2024 00:00:00 GMT`.
- All inserted text, including URLs, is XML-escaped: `&`, `<`, `>`, `"`, `'` become `&amp;`, `&lt;`, `&gt;`, `&quot;`, `&apos;`.
- Throw a `RangeError` if `limit` is not a non-negative integer, or if the date of an included post is not a real calendar date in `YYYY-MM-DD` form.

Examples:

- `renderRssFeed({ title: "A & B", url: "https://x.test/", description: "d" }, [])` returns `"<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<rss version=\"2.0\">\n<channel>\n<title>A &amp; B</title>\n<link>https://x.test/</link>\n<description>d</description>\n</channel>\n</rss>"`
- `renderRssFeed({ title: "T", url: "https://x.test", description: "d" }, [{ slug: "hi", title: "Hi", date: "2024-03-05", excerpt: "<ok>" }])` returns `"<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<rss version=\"2.0\">\n<channel>\n<title>T</title>\n<link>https://x.test/</link>\n<description>d</description>\n<item>\n<title>Hi</title>\n<link>https://x.test/posts/hi/</link>\n<guid>https://x.test/posts/hi/</guid>\n<pubDate>Tue, 05 Mar 2024 00:00:00 GMT</pubDate>\n<description>&lt;ok&gt;</description>\n</item>\n</channel>\n</rss>"`
