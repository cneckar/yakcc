// The machine-dependence reruns over every starter-pack root (#2346, steward 21:40 12-24): the
// differential stage's own calls (fixed seed, typed and seeded from the package's examples), on the
// emitted atom, under UTC/en-US, America/St_Johns, Pacific/Chatham, UTC/tr-TR, and UTC/en-US again
// later (a clock read). A root whose outputs differ from the first run's is listed with its input.
import { spawn } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
const M = process.argv[2];
const ts = createRequire(new URL("../../../packages/cli/package.json", import.meta.url))(
  "typescript",
);
const roots = JSON.parse(readFileSync(new URL("../admitted.json", import.meta.url), "utf8")).roots;
const ENVS = {
  base: { TZ: "UTC", LC_ALL: "en_US.UTF-8", LANG: "en_US.UTF-8" },
  tz: { TZ: "America/St_Johns", LC_ALL: "en_US.UTF-8", LANG: "en_US.UTF-8" },
  tz2: { TZ: "Pacific/Chatham", LC_ALL: "en_US.UTF-8", LANG: "en_US.UTF-8" },
  locale: { TZ: "UTC", LC_ALL: "tr_TR.UTF-8", LANG: "tr_TR.UTF-8" },
  later: { TZ: "UTC", LC_ALL: "en_US.UTF-8", LANG: "en_US.UTF-8" },
};
/** `(a: T, b?: U, ...c: V[]) => R` as the generator's declared parameters. */
function declared(sig) {
  const f = ts.createSourceFile("s.ts", `type F = ${sig};`, ts.ScriptTarget.Latest, true)
    .statements[0]?.type;
  if (!f || !ts.isFunctionTypeNode(f)) return undefined;
  const text = (n) => n?.getText() ?? "unknown";
  return JSON.stringify({
    params: f.parameters.map((p) => ({
      type: text(p.type),
      optional: p.questionToken !== undefined || p.initializer !== undefined,
      rest: p.dotDotDotToken !== undefined,
    })),
    returns: text(f.type),
  });
}
const run = (args, env) =>
  new Promise((done) => {
    const p = spawn(process.execPath, args, { env: { ...process.env, ...env } });
    let out = "";
    let err = "";
    const timer = setTimeout(() => p.kill("SIGKILL"), 180_000);
    p.stdout.on("data", (d) => {
      out += d;
    });
    p.stderr.on("data", (d) => {
      err += d;
    });
    p.on("close", () => {
      clearTimeout(timer);
      try {
        done(JSON.parse(out.trim().split("\n").at(-1)));
      } catch {
        done({ ok: false, why: `no result: ${err.split("\n")[0]?.slice(0, 160)}` });
      }
    });
  });
async function one(r) {
  const [id, name] = r.root.split("#");
  const pkgName = r.package.slice(0, r.package.lastIndexOf("@"));
  const file = join(
    M,
    "pkgs",
    r.package.replace(/[^\w.-]+/g, "_"),
    "package",
    id.slice(pkgName.length + 1),
  );
  const edir = join(M, "emit", r.root.replace(/[^\w.-]+/g, "_"));
  const closure = join(
    edir,
    readdirSync(edir).find((f) => f.endsWith(".ts")),
  );
  const params = declared(r.surface?.signature ?? "");
  const args = [
    new URL("machine-differential.mjs", import.meta.url).pathname,
    file,
    name,
    closure,
    ...(params ? [params] : []),
  ];
  const res = {};
  for (const [k, env] of Object.entries(ENVS)) res[k] = await run(args, env);
  const base = res.base.log ?? [];
  const diffs = {};
  for (const k of ["tz", "tz2", "locale", "later"]) {
    const log = res[k].log ?? [];
    const i = base.findIndex(
      (b, j) => log[j] === undefined || b[0] !== log[j][0] || b[1] !== log[j][1],
    );
    if (i >= 0 || log.length !== base.length)
      diffs[k] =
        i >= 0
          ? {
              at: i,
              input: base[i][0].slice(0, 200),
              base: base[i][1].slice(0, 160),
              other: (log[i]?.[1] ?? "(no call)").slice(0, 160),
              sameInput: log[i]?.[0] === base[i][0],
            }
          : { lengths: [base.length, log.length] };
  }
  return {
    root: r.root,
    ok: res.base.ok,
    why: res.base.why,
    calls: base.length,
    admittedExercised: r.differential?.exercised,
    diffs,
  };
}
const out = [];
const queue = [...roots];
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let r = queue.shift(); r; r = queue.shift()) {
      const o = await one(r);
      out.push(o);
      console.log(
        JSON.stringify({ root: o.root, ok: o.ok, calls: o.calls, diffs: Object.keys(o.diffs) }),
      );
    }
  }),
);
writeFileSync(new URL("dynamic.json", import.meta.url), JSON.stringify(out, null, 1));
console.log("DYNDONE");
