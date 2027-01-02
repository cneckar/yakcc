# Web clipper: core logic

Implement the core logic of a web clipper, which saves the readable content of a page to a notes service. Create the file `src/index.ts` in TypeScript and export the functions and types below from it. You may add other files under `src/`. Use only the standard library (the global `URL` is available). Everything is pure logic: no network, DOM, files or clock. No function may modify its arguments.

The code is run directly with Node as TypeScript, so use only type syntax that can be erased (no `enum`, `namespace` or parameter properties), write relative imports with the `.ts` extension, and use `import type` for type-only imports.

## Page tree

Pages are given as plain objects:

```ts
export type TextNode = { type: "text"; text: string };
export type ElementNode = {
  type: "element";
  tag: string; // always lowercase
  attrs?: Record<string, string>;
  children: PageNode[];
};
export type PageNode = TextNode | ElementNode;
```

"Collapsing whitespace" below means replacing every run of whitespace (spaces, tabs, newlines) with one space. "Length" means the string's `.length`; surrogate pairs need no special care. "Document order" means depth-first, parent before children, children left to right.

In examples, `el(tag, ...children)` stands for an element without `attrs`, `el(tag, {attrs}, ...children)` for one with them, and a bare string for a text node.

## 1. `cleanUrl(url: string): string`

Returns the URL to store with a clip.

- Throw an `Error` if the string cannot be parsed as an absolute URL, or its scheme is not `http` or `https`.
- The result is normalised as the standard `URL` class does it (lowercase scheme and host, default port removed, empty path becomes `/`).
- Remove tracking query parameters: those whose name starts with `utm_`, or is exactly `fbclid`, `gclid`, `mc_cid` or `mc_eid`. Names are compared case-insensitively, as written (no percent-decoding).
- The other parameters keep their order and their encoding (for example, `%20` stays `%20`). Empty segments such as those in `a=1&&b=2` are dropped. If no parameters remain, there is no `?`.
- Remove the fragment, unless it starts with `#!` or `#/` (these identify pages in some apps).

Examples:
- `cleanUrl("HTTPS://Example.com:443/a?utm_source=x&id=7&fbclid=abc#top")` → `"https://example.com/a?id=7"`
- `cleanUrl("http://example.com?gclid=1#/inbox")` → `"http://example.com/#/inbox"`

## 2. `pickTitle(page: { url: string; ogTitle?: string; documentTitle?: string; heading?: string }): string`

Chooses the note's title. Try `ogTitle`, then `documentTitle`, then `heading`. Each is whitespace-collapsed and trimmed, and the first that is not empty wins.

`documentTitle` alone has its site-name suffix removed: after collapsing and trimming, find the last occurrence of any of the separators `" | "`, `" - "`, `" – "` (en dash) or `" — "` (em dash), spaces included, and drop it and everything after it. Only one suffix is removed. A hyphen without spaces around it is not a separator.

If all three are missing or empty, return the host name of `url` (no port), without a leading `www.`. `url` is then guaranteed to be valid.

Examples:
- `pickTitle({ url: "https://x.com/", documentTitle: "Tips - Part 2 | My Blog" })` → `"Tips - Part 2"`
- `pickTitle({ url: "https://www.example.org:8080/p", ogTitle: "  ", heading: "" })` → `"example.org"`

## 3. `extractMainContent(root: ElementNode): ElementNode`

Finds the readable part of a page.

**Step 1, pruning.** Remove, with all their descendants, elements whose tag is `script`, `style`, `noscript`, `nav`, `header`, `footer`, `aside`, `form`, `iframe` or `button`, elements that have a `hidden` attribute (any value, including empty), and elements with `aria-hidden="true"`. The root itself is never removed. All later steps, and the returned tree, use the pruned tree.

**Step 2, choosing.** The *text length* of an element is the length of all its descendant text, concatenated in order with nothing added, then whitespace-collapsed and trimmed. The root is a candidate like any other element.

1. If there are `article` elements, return the one with the greatest text length.
2. Otherwise, if there are `main` elements, return the first in document order.
3. Otherwise, score every `body`, `div` and `section` element: for each of its **direct** `p` children, take the paragraph's text length minus the text length of each `a` element inside it, and add these up. Return the element with the highest score. If no score is above 0, return the pruned root.

Ties go to the element that comes first in document order.

The returned elements keep their `type`, `tag`, `attrs` (if they had any) and remaining `children`. An element without `attrs` does not gain one.

Examples:
- `extractMainContent(el("body", el("nav", "Menu"), el("div", el("p", "Hello world"))))` → `el("div", el("p", "Hello world"))`
- `extractMainContent(el("body", el("script", "x()"), "Hi"))` → `el("body", "Hi")`

## 4. `toMarkdown(node: PageNode): string`

Converts a tree (a whole article or a selected fragment) to Markdown. It does no pruning and no escaping of Markdown characters.

**Inline content** is text nodes and the elements `a`, `strong`, `b`, `em`, `i`, `code`, `span`, `img` and `br`. Every other element is a **block**. In a container, each run of consecutive inline siblings forms one paragraph, and each block is rendered on its own. Non-empty results are joined with one blank line (`"\n\n"`); empty ones are dropped. The output has no leading or trailing newline. A text or inline node passed directly is rendered as a paragraph.

Inline rules:
- Text is whitespace-collapsed. `br` is a newline.
- `strong`/`b` give `**x**`, `em`/`i` give `*x*`, `code` gives `` `x` ``. Whitespace at the start or end of the content goes outside the markers. If the content is empty or only whitespace, no markers are written (the whitespace remains).
- `a` gives `[x](href)`, with surrounding whitespace handled the same way. Without a non-empty `href` it gives just its content. With empty or whitespace-only content there is no link.
- `img` gives `![alt](src)`; `alt` defaults to empty. Without a non-empty `src` it gives nothing.
- `span`, and any block element found inside inline content, give just their content.
- In the finished paragraph, runs of spaces become one space, spaces next to a newline are removed, and the ends are trimmed.

Blocks:
- `h1`–`h6`: that many `#`, a space, then the content as inline, with any newline turned into a space. Empty headings are dropped.
- `ul` and `ol`: only `li` children are used. An item is `- ` (`ul`) or `1. `, `2. `, … (`ol`) followed by the inline content of the `li`, excluding its `ul`/`ol` children, with newlines turned into spaces. The lines of those nested lists follow the item, each indented by two more spaces. An `li` whose own inline content is empty is skipped entirely, nested lists included, and does not use up a number. Lines are joined with `"\n"`.
- `pre`: all descendant text exactly as it is, with leading and trailing newlines removed, between a line of three backticks before and a line of three backticks after. Dropped if the text is only whitespace.
- `blockquote`: render its children as a container, then prefix every line with `> `; a blank line becomes `>`. Dropped if empty.
- Any other block (`p`, `div`, `section`, `li` outside a list, unknown tags, …) is a container.

Examples:
- `toMarkdown(el("div", el("h2", "Intro"), el("p", "Read ", el("a", {href: "/d"}, "the docs"), el("b", " now "))))` → `"## Intro\n\nRead [the docs](/d) **now**"`
- `toMarkdown(el("ul", el("li", "One", el("ol", el("li", "Sub"))), el("li", "Two")))` → `"- One\n  1. Sub\n- Two"`

## 5. `normalizeTags(input: string): string[]`

Turns what the user typed in the tag box into tags. Split on commas and newlines. For each piece: trim, remove all leading `#` characters, trim again, lowercase, and replace each run of whitespace with `-`. Drop empty results and later duplicates, keeping first-seen order. Return at most the first 10 tags.

Examples:
- `normalizeTags("#Web Dev, news,, NEWS")` → `["web-dev", "news"]`
- `normalizeTags("  ")` → `[]`

## 6. `makeExcerpt(text: string, maxLength: number): string`

Makes the preview line of a note. Throw a `RangeError` unless `maxLength` is an integer of at least 1. Collapse whitespace and trim. If the result is no longer than `maxLength`, return it. Otherwise keep the first `maxLength - 1` characters; if that cut falls inside a word (the next character is not a space), go back to before the last space in the kept part, if there is one. Trim the end and append `…` (a single character, U+2026).

Examples:
- `makeExcerpt("The quick brown fox", 12)` → `"The quick…"`
- `makeExcerpt("Supercalifragilistic", 6)` → `"Super…"`

## 7. `splitNote(text: string, maxLength: number): string[]`

Splits a long clip into parts the notes service will accept. Throw a `RangeError` unless `maxLength` is an integer of at least 1.

- Paragraphs are separated by two or more consecutive `\n`. Paragraphs that are empty or only whitespace are discarded; others are left unchanged unless they must be cut.
- Fill each part with as many whole paragraphs as fit, in order, joined with `"\n\n"` (which counts towards the length).
- A paragraph longer than `maxLength` first closes the current part. It is then cut repeatedly while the remainder is too long: cut at the last whitespace character at index `maxLength` or lower (counting from 0) that has some non-whitespace before it. The piece before it has its end trimmed, and the remainder has its start trimmed. If there is no such character, cut after exactly `maxLength` characters. Each cut piece is its own part. The final remainder starts a new part, which later paragraphs may join.

Examples:
- `splitNote("aaa\n\nbbb\n\nccc", 8)` → `["aaa\n\nbbb", "ccc"]`
- `splitNote("hello big world\n\nok", 10)` → `["hello big", "world\n\nok"]`
