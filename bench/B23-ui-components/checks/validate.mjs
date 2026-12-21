import { readFileSync, writeFileSync, mkdirSync, copyFileSync, rmSync, readdirSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";

const BENCH = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const PROJ = process.env.B23_PROJECT ?? "/tmp/b23/proj"; // an installed copy of ../template
const only = process.argv.slice(2);
const tasks = JSON.parse(readFileSync(join(BENCH, "tasks.json"), "utf8")).filter((t) => !only.length || only.includes(t.id));

function stubFor(t) {
  if (t.id === "toast")
    return `export function ToastProvider(_: { children: unknown }) { return null; }\nexport function useToast() { return { show: (_m: string, _o?: { duration?: number }) => {} }; }\n`;
  return `export function ${t.export}(_props: any) { return null; }\n`;
}

function run(id) {
  const out = join(PROJ, `result-${id}.json`);
  rmSync(out, { force: true });
  try {
    execFileSync("npx", ["vitest", "run", `checks/${id}.test.tsx`, "--no-file-parallelism", "--reporter=json", `--outputFile=${out}`], { cwd: PROJ, stdio: "pipe", timeout: 180000 });
  } catch {}
  const r = JSON.parse(readFileSync(out, "utf8"));
  const fails = r.testResults.flatMap((f) => f.assertionResults.filter((a) => a.status !== "passed").map((a) => `${a.title}: ${(a.failureMessages[0] || "").split("\n")[0]}`));
  return { total: r.numTotalTests, passed: r.numPassedTests, failed: r.numTotalTests - r.numPassedTests, fails, suiteError: r.testResults.map((f) => f.message).filter(Boolean).join(" ") };
}

mkdirSync(join(PROJ, "checks"), { recursive: true });
rmSync(join(PROJ, "src", "components"), { recursive: true, force: true });
const rows = [];
for (const t of tasks) {
  const check = readFileSync(join(BENCH, "checks", `${t.id}.test.tsx`), "utf8");
  const expects = (check.match(/\bexpect\(/g) || []).length;
  writeFileSync(join(PROJ, "checks", `${t.id}.test.tsx`), check);
  const target = join(PROJ, "src", t.file);
  mkdirSync(dirname(target), { recursive: true });
  // reference (plus shared helpers in the same folder)
  const refDir = join(BENCH, "checks", "reference", dirname(t.file));
  for (const f of readdirSync(refDir)) copyFileSync(join(refDir, f), join(dirname(target), f));
  const ref = run(t.id);
  // alternate implementation, if any
  let alt = null;
  const altFile = join(BENCH, "checks", "alternates", t.file);
  if (existsSync(altFile)) {
    rmSync(join(PROJ, "src", "components"), { recursive: true, force: true });
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(altFile, target);
    alt = run(t.id);
  }
  // null stub: remove every reference file first so only the stub is importable
  rmSync(join(PROJ, "src", "components"), { recursive: true, force: true });
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, stubFor(t));
  const stub = run(t.id);
  rmSync(join(PROJ, "src", "components"), { recursive: true, force: true });
  rows.push({ id: t.id, expects, ref, alt, stub });
  console.log(`${t.id}: expects=${expects} ref ${ref.passed}/${ref.total} alt ${alt ? alt.passed + "/" + alt.total : "-"} stub failing ${stub.failed}/${stub.total}`);
  for (const f of alt?.fails ?? []) console.log("   ALT FAIL " + f);
  if (alt?.suiteError) console.log("   ALT SUITE " + alt.suiteError.slice(0, 300));
  for (const f of ref.fails) console.log("   REF FAIL " + f);
  if (ref.suiteError) console.log("   REF SUITE " + ref.suiteError.slice(0, 300));
}
writeFileSync(join(PROJ, "validation.json"), JSON.stringify(rows, null, 2));
