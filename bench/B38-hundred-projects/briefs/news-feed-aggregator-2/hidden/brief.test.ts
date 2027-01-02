import { test } from "node:test";
import assert from "node:assert/strict";
import { nextPoll, selectDueFeeds, makeExcerpt, mergeArticles, pruneArticles, buildTimeline, pageAfter } from "../src/index.ts";

const cfg = { minSec: 300, maxSec: 86400 };

test("nextPoll success", () => {
  assert.deepEqual(nextPoll({ intervalSec: 901, failures: 2 }, { kind: "updated" }, 1000, cfg), { intervalSec: 450, failures: 0, nextPollAt: 1450 });
  assert.deepEqual(nextPoll({ intervalSec: 301, failures: 1 }, { kind: "unchanged" }, 0, cfg), { intervalSec: 451, failures: 0, nextPollAt: 451 });
  assert.equal(nextPoll({ intervalSec: 400, failures: 0 }, { kind: "updated" }, 0, cfg).intervalSec, 300);
});

test("nextPoll errors", () => {
  assert.deepEqual(nextPoll({ intervalSec: 900, failures: 1 }, { kind: "error" }, 1000, cfg), { intervalSec: 900, failures: 2, nextPollAt: 4600 });
  assert.deepEqual(nextPoll({ intervalSec: 100, failures: 0 }, { kind: "error", retryAfterSec: 100000 }, 5, cfg), { intervalSec: 100, failures: 1, nextPollAt: 100005 });
  assert.equal(nextPoll({ intervalSec: 900, failures: 20 }, { kind: "error", retryAfterSec: 10 }, 0, cfg).nextPollAt, 86400);
  assert.throws(() => nextPoll({ intervalSec: 1, failures: 0 }, { kind: "updated" }, 0, { minSec: 10, maxSec: 5 }), RangeError);
  assert.throws(() => nextPoll({ intervalSec: 1, failures: 0 }, { kind: "updated" }, 0, { minSec: 0, maxSec: 5 }), RangeError);
});

const feed = (id: string, url: string, nextPollAt: number, priority = 0) => ({ id, url, nextPollAt, priority });

test("selectDueFeeds", () => {
  const feeds = [feed("a", "https://x.com/1", 50), feed("b", "https://X.com:8080/2", 10), feed("c", "https://y.com/", 100, 5), feed("d", "https://z.com/", 101, 9)];
  assert.deepEqual(selectDueFeeds(feeds, 100, { limit: 10, perHost: 1 }), ["c", "b"]);
  assert.deepEqual(selectDueFeeds(feeds, 100, { limit: 1, perHost: 2 }), ["c"]);
  const odd = [feed("b", "https://a.x.com/", 1), feed("B", "https://x.com/", 1), feed("0", "not a url", 0, 9)];
  assert.deepEqual(selectDueFeeds(odd, 1, { limit: 5, perHost: 1 }), ["B", "b"]);
  assert.throws(() => selectDueFeeds([], 0, { limit: 1, perHost: 0 }), RangeError);
});

test("makeExcerpt cleaning", () => {
  assert.equal(makeExcerpt("<p>Fish &amp; <b>chip</b>s</p><p>Today</p>", 50), "Fish & chips Today");
  assert.equal(makeExcerpt("a<!-- <p> -->b<SCRIPT>x()</SCRIPT>c<br/>d<style>p{}", 50), "abc d");
  assert.equal(makeExcerpt("1 < 2 &amp;lt; &#65;&#X42; &bogus; &#xD800;&nbsp;&nbsp;z", 80), "1 < 2 &lt; AB &bogus; &#xD800; z");
  assert.equal(makeExcerpt("&lt;&gt;&quot;&apos;&AMP;&#0;&#1114112; a <b", 80), "<>\"'&AMP;&#0;&#1114112; a <b");
});

test("makeExcerpt truncation", () => {
  assert.equal(makeExcerpt("Hello, wonderful world", 12), "Hello…");
  assert.equal(makeExcerpt("one two three", 8), "one two…");
  assert.equal(makeExcerpt("abcdefgh", 4), "abc…");
  assert.equal(makeExcerpt("😀😀😀", 3), "😀😀😀");
  assert.throws(() => makeExcerpt("a", 0), RangeError);
});

const stored = { id: "a", title: "T", content: "C", publishedAt: null, firstSeenAt: 100, updatedAt: 100, revision: 1, read: true };
const inc = (id: string, title: string, content: string, publishedAt: number | null = null) => ({ id, title, content, publishedAt });

test("mergeArticles", () => {
  assert.deepEqual(mergeArticles([stored], [inc("a", "T", "C2", 90)], 500), {
    articles: [{ ...stored, content: "C2", publishedAt: 90, updatedAt: 500, revision: 2 }], added: [], updated: ["a"],
  });
  assert.deepEqual(mergeArticles([stored], [inc("a", " T ", "C\n", 90)], 500), { articles: [{ ...stored, publishedAt: 90 }], added: [], updated: [] });
  assert.equal(mergeArticles([stored], [inc("a", "New", "C")], 500).articles[0].read, false);
  assert.equal(mergeArticles([{ ...stored, publishedAt: 7 }], [inc("a", "T", "C", 90)], 500).articles[0].publishedAt, 7);
  const r = mergeArticles([stored], [inc("n", "1", "1"), inc("m", "m", "m"), inc("n", "2", "2")], 500);
  assert.deepEqual(r.added, ["n", "m"]);
  assert.deepEqual(r.articles.map((a) => [a.id, a.title, a.revision]), [["a", "T", 1], ["n", "2", 1], ["m", "m", 1]]);
});

const art = (id: string, publishedAt: number | null, read = true, starred = false, firstSeenAt = 0) => ({ id, feedId: "f", publishedAt, read, starred, firstSeenAt });
const ids = (a: { id: string }[]) => a.map((x) => x.id);

test("pruneArticles", () => {
  const list = [art("a", 850), art("b", 850, false), art("c", 900)];
  assert.deepEqual(ids(pruneArticles(list, 1000, { maxAgeSec: 100, maxPerFeed: 5 })), ["b", "c"]);
  assert.deepEqual(ids(pruneArticles(list, 1000, { maxAgeSec: 100, maxPerFeed: 1 })), ["c"]);
  const more = [art("s", 1, true, true), art("z", 2000, true, false, 950), art("y", null, true, false, 950), art("u", 799, false)];
  assert.deepEqual(ids(pruneArticles(more, 1000, { maxAgeSec: 100, maxPerFeed: 1 })), ["s", "y"]);
  assert.throws(() => pruneArticles([], 0, { maxAgeSec: -1, maxPerFeed: 1 }), RangeError);
});

test("buildTimeline", () => {
  const t = (id: string, feedId: string, publishedAt: number) => ({ id, feedId, publishedAt });
  const list = [t("b1", "B", 20), t("a3", "A", 30), t("a1", "A", 50), t("a2", "A", 40)];
  assert.deepEqual(ids(buildTimeline(list, { maxConsecutive: 2 })), ["a1", "a2", "b1", "a3"]);
  assert.deepEqual(ids(buildTimeline(list, { maxConsecutive: 1 })), ["a1", "b1", "a2", "a3"]);
  assert.deepEqual(ids(list), ["b1", "a3", "a1", "a2"]);
  assert.throws(() => buildTimeline(list, { maxConsecutive: 1.5 }), RangeError);
});

test("pageAfter", () => {
  const list = [{ id: "a", publishedAt: 10 }, { id: "b", publishedAt: 20 }, { id: "c", publishedAt: 10 }];
  assert.deepEqual(pageAfter(list, null, 2), { ids: ["b", "a"], nextCursor: "10:a" });
  assert.deepEqual(pageAfter(list, "10:a", 2), { ids: ["c"], nextCursor: null });
  assert.deepEqual(pageAfter(list, "15:gone:x", 5), { ids: ["a", "c"], nextCursor: null });
  assert.throws(() => pageAfter(list, "abc", 1), Error);
  assert.throws(() => pageAfter(list, null, 0), RangeError);
});
