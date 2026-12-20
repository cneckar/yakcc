// Builds standalone reference modules from helpers.jsonl: the function source verbatim,
// with `export` added (or `export const <name> =` for arrows) and per-row stub preambles.
import fs from "node:fs";
const S = new URL("..", import.meta.url).pathname;
const rows = fs
  .readFileSync(new URL("../../helpers.jsonl", import.meta.url).pathname, "utf8")
  .trim()
  .split("\n")
  .map(JSON.parse);
const pre = {
  14: 'import { safeParse, record, string, unknown } from "valibot";\ntype ObjectSchema<A,B>=any; type ObjectEntries=any; type ErrorMessage<A>=any; type ObjectIssue=any; type InferOutput<T>=any;\n',
  10: "type Element = any;\n",
};
for (const i of [0, 3, 4, 10, 11, 12, 14, 15, 17, 18, 19]) {
  const r = rows[i];
  let src = r.source;
  if (/^export /.test(src)) {
  } else if (/^(async )?function /.test(src)) src = "export " + src;
  else src = `export const ${r.name} = ` + src;
  fs.writeFileSync(
    `${S}/ref/${r.name}.ts`,
    `// extracted verbatim from ${r.repo}#${r.pr} ${r.file}:${r.startLine}\n${pre[i] ?? ""}${src}\n`,
  );
}
