export interface Doc { id: string; title: string; text: string; allowedGroups: string[] }
export interface Chunk { docId: string; title: string; index: number; text: string; allowedGroups: string[] }
export interface Result { chunk: Chunk; score: number }
export type ChatEvent = { text: string; channelType: "dm" | "channel"; senderIsBot: boolean };
export type Parsed = { kind: "ignore" } | { kind: "help" } | { kind: "question"; question: string };

export function parseMessage(event: ChatEvent, botId: string): Parsed {
  const mention = `<@${botId}>`;
  if (event.senderIsBot) return { kind: "ignore" };
  if (event.channelType === "channel" && !event.text.includes(mention)) return { kind: "ignore" };
  const q = event.text.split(mention).join(" ").replace(/\s+/g, " ").trim();
  return q === "" || q.toLowerCase() === "help" ? { kind: "help" } : { kind: "question", question: q };
}

const positive = (n: number) => Number.isInteger(n) && n > 0;

export function chunkDocument(doc: Doc, maxChars: number): Chunk[] {
  if (!positive(maxChars)) throw new RangeError("maxChars");
  const paragraphs = doc.text.replace(/\r\n/g, "\n").split(/\n(?:[^\S\n]*\n)+/).map(p => p.trim()).filter(Boolean);
  const units: string[] = [];
  for (const p of paragraphs) {
    if (p.length <= maxChars) { units.push(p); continue; }
    let cur = "";
    for (let w of p.split(/\s+/)) {
      if (w.length > maxChars) {
        if (cur) units.push(cur);
        while (w.length > maxChars) { units.push(w.slice(0, maxChars)); w = w.slice(maxChars); }
        cur = w;
      } else if (!cur) cur = w;
      else if (cur.length + 1 + w.length <= maxChars) cur += " " + w;
      else { units.push(cur); cur = w; }
    }
    if (cur) units.push(cur);
  }
  const texts: string[] = [];
  for (const u of units) {
    const last = texts.length - 1;
    if (last >= 0 && texts[last].length + 2 + u.length <= maxChars) texts[last] += "\n\n" + u;
    else texts.push(u);
  }
  return texts.map((text, index) => ({ docId: doc.id, title: doc.title, index, text, allowedGroups: [...doc.allowedGroups] }));
}

const STOP = new Set("a an and are do does how i in is of on or the to what".split(" "));
const words = (s: string): string[] => s.toLowerCase().match(/[a-z0-9]+/g) ?? [];

export function searchChunks(chunks: Chunk[], query: string, userGroups: string[], limit: number): Result[] {
  if (!Number.isInteger(limit) || limit < 0) throw new RangeError("limit");
  const terms = [...new Set(words(query))].filter(t => !STOP.has(t));
  return chunks
    .filter(c => c.allowedGroups.length === 0 || c.allowedGroups.some(g => userGroups.includes(g)))
    .map(chunk => {
      const body = words(chunk.text);
      const title = new Set(words(chunk.title));
      const score = terms.reduce((s, t) => s + Math.min(3, body.filter(w => w === t).length) + (title.has(t) ? 5 : 0), 0);
      return { chunk, score };
    })
    .filter(r => r.score > 0)
    .sort((x, y) => y.score - x.score
      || (x.chunk.docId < y.chunk.docId ? -1 : x.chunk.docId > y.chunk.docId ? 1 : 0)
      || x.chunk.index - y.chunk.index)
    .slice(0, limit);
}

const HEADER = "Answer using only the sources below. Cite them like [1]. If they do not contain the answer, say you don't know.";

export function buildPrompt(question: string, chunks: Chunk[], maxChars: number): { prompt: string; sources: Chunk[] } {
  const render = (middle: string) => `${HEADER}\n\n${middle}\n\nQuestion: ${question}`;
  const sources: Chunk[] = [];
  const blocks: string[] = [];
  for (const c of chunks) {
    const block = `[${blocks.length + 1}] ${c.title}\n${c.text}`;
    if (render([...blocks, block].join("\n\n")).length <= maxChars) { blocks.push(block); sources.push(c); }
  }
  const prompt = render(blocks.length ? blocks.join("\n\n") : "(no sources found)");
  if (prompt.length > maxChars) throw new RangeError("maxChars");
  return { prompt, sources };
}

export function formatReply(answer: string, sources: Chunk[]): string {
  const ids: string[] = [];
  const titles: string[] = [];
  const text = answer
    .replace(/([ \t]*)\[(\d+)\]/g, (_m, space: string, d: string) => {
      const c = sources[Number(d) - 1];
      if (!c) return "";
      let i = ids.indexOf(c.docId);
      if (i < 0) { i = ids.push(c.docId) - 1; titles.push(c.title); }
      return `${space}[${i + 1}]`;
    })
    .replace(/(\[\d+\])\1+/g, "$1")
    .trim();
  if (!titles.length) return text;
  return `${text}\n\nSources:\n${titles.map((t, i) => `${i + 1}. ${t}`).join("\n")}`;
}

export function checkRateLimit(timestamps: number[], now: number, limit: number, windowMs: number) {
  if (!positive(limit) || !positive(windowMs)) throw new RangeError("limit/windowMs");
  const live = timestamps.filter(t => now - t < windowMs).sort((a, b) => a - b);
  if (live.length < limit) return { allowed: true, timestamps: [...live, now], retryAfterMs: 0 };
  return { allowed: false, timestamps: live, retryAfterMs: live[live.length - limit] + windowMs - now };
}
