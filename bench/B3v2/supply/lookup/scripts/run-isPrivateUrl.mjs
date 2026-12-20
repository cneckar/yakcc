// isPrivateUrl (next-ai-draw-io #600) vs ipaddr.js IPv4 range() (7-line wrapper), and private-ip (drop-in, 2 lines).
// No tests exist. Call sites: app/api/parse-url/route.ts:31 isPrivateUrl(url) on a user-supplied page URL,
// app/api/validate-model/route.ts:52 isPrivateUrl(baseUrl) on a user-supplied model API base URL.
// Inputs are synthetic URLs of those two kinds: public pages / provider base URLs, local model servers
// (Ollama, LM Studio), each branch of the reference, and common SSRF spellings that a user can type.
import ipaddr from "ipaddr.js";
import privateIp from "private-ip";
const S = new URL("..", import.meta.url).pathname;
const { isPrivateUrl } = await import(S + "ref/isPrivateUrl.ts");

const cand = (u) => {
  try {
    const h = new URL(u).hostname.toLowerCase();
    if (
      ["localhost", "::1", "metadata.google.internal"].includes(h) ||
      /\.(local|internal|localhost)$/.test(h)
    )
      return true;
    if (!ipaddr.IPv4.isValidFourPartDecimal(h)) return false;
    return ["private", "loopback", "linkLocal"].includes(ipaddr.IPv4.parse(h).range());
  } catch {
    return true;
  }
};
const cand2 = (u) => {
  try {
    const h = new URL(u).hostname.toLowerCase();
    return h === "localhost" || /\.(local|internal|localhost)$/.test(h) || privateIp(h) === true;
  } catch {
    return true;
  }
};

const inputs = [
  "https://example.com/article",
  "https://en.wikipedia.org/wiki/Diagram",
  "https://api.openai.com/v1",
  "https://api.anthropic.com",
  "https://openrouter.ai/api/v1",
  "https://generativelanguage.googleapis.com/v1beta",
  "http://localhost:11434/v1",
  "http://LOCALHOST:1234/v1",
  "http://127.0.0.1:8080",
  "http://127.1.2.3",
  "http://10.0.0.5:8000/v1",
  "http://172.16.0.1",
  "http://172.31.255.255",
  "http://172.32.0.1",
  "http://172.15.0.1",
  "http://192.168.1.10:11434",
  "http://192.169.0.1",
  "http://169.254.169.254/latest/meta-data/",
  "http://169.254.1.1",
  "http://metadata.google.internal/computeMetadata/v1/",
  "http://printer.local",
  "http://svc.internal:8080",
  "http://app.localhost:3000",
  "http://8.8.8.8",
  "http://1.1.1.1",
  "not a url",
  "",
  "ftp://192.168.0.1/file",
  "http://2130706433/",
  "http://0x7f.0.0.1/",
  "http://127.0.0.1.nip.io",
  "http://0.0.0.0:3000",
  "http://100.64.0.1",
  "http://[::1]:3000",
  "http://[fd00::1]/",
  "http://[::ffff:127.0.0.1]/",
  "http://224.0.0.1",
  "http://999.1.1.1",
  "http://user:pass@10.1.2.3/",
];
let a = 0,
  b = 0;
for (const u of inputs) {
  const r = isPrivateUrl(u),
    c = cand(u),
    c2 = cand2(u);
  if (r === c) a++;
  if (r === c2) b++;
  if (r !== c || r !== c2)
    console.log("DIFF", JSON.stringify(u), "ref", r, "ipaddr", c, "private-ip", c2);
}
console.log(
  `isPrivateUrl: ipaddr.js wrapper ${a}/${inputs.length} same; private-ip wrapper ${b}/${inputs.length} same`,
);
