// SPDX-License-Identifier: Apache-2.0
//
// bench/B10-import-replacement/harness/floor-coverage.mjs
//
// The floor under any slicing of a B10 task's arm A (#1997): the package's functions that run when
// the package side of shave-emit.mjs's check runs, on the same inputs. V8's coverage
// (NODE_V8_COVERAGE) records them; the module's own top level is not counted. No static slicer gets
// below this, since every one of these functions runs.
//
// The inputs mirror check() in shave-emit.mjs; a change to one is a change to the other. The task's
// own import is used where arm A's root is a module of its own (date-fns's and lodash's
// per-function modules).
//
// Usage: node harness/floor-coverage.mjs [--tasks a,b] [--node-modules <dir>]

import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

if (process.env.B10_FLOOR_TASK) {
  await runTask(process.env.B10_FLOOR_NM, process.env.B10_FLOOR_TASK);
} else {
  const { values } = parseArgs({
    options: { tasks: { type: "string" }, "node-modules": { type: "string" } },
  });
  const nm = values["node-modules"] ?? join(ROOT, "node_modules");
  const tasks = values.tasks ? values.tasks.split(",") : readdirSync(join(ROOT, "tasks")).sort();
  const req = createRequire(join(nm, "x.js"));
  // Made outside what is measured, as the check makes them before it compares.
  const token = req("jsonwebtoken").sign({ sub: "u1", n: 2 }, "s3cret", {
    algorithm: "HS256",
    noTimestamp: true,
  });
  const hash = req("bcryptjs").hashSync("pw", 4);
  console.log("| Task | Functions that ran | Files |\n|---|---:|---:|");
  for (const task of tasks) {
    const dir = mkdtempSync(join(tmpdir(), "b10-floor-"));
    try {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url)], {
        env: {
          ...process.env,
          NODE_V8_COVERAGE: dir,
          B10_FLOOR_TASK: task,
          B10_FLOOR_NM: nm,
          B10_TOKEN: token,
          B10_HASH: hash,
        },
        stdio: "inherit",
      });
      const ran = new Map();
      for (const f of readdirSync(dir))
        for (const s of JSON.parse(readFileSync(join(dir, f), "utf8")).result) {
          if (!s.url.includes("/node_modules/")) continue;
          for (const fn of s.functions) {
            const r = fn.ranges[0];
            if (r.startOffset === 0 && fn.functionName === "") continue;
            if (r.count > 0) ran.set(`${s.url}:${r.startOffset}`, s.url);
          }
        }
      console.log(`| ${task} | ${ran.size} | ${new Set(ran.values()).size} |`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

async function runTask(nm, task) {
  const require = createRequire(join(nm, "x.js"));
  const pkgOf = (n) => require(n);
  const q = (f) => {
    try {
      f();
    } catch {}
  };
  switch (task) {
    case "validate-rfc5321-email": {
      const lib = pkgOf("validator");
      for (const s of [
        "a@b.co",
        "foo.bar@example.com",
        "no-at-sign",
        "x@y",
        '"q"@example.com',
        "a@[127.0.0.1]",
        `${"a".repeat(65)}@x.com`,
      ])
        q(() => lib.isEmail(s));
      break;
    }
    case "verify-jwt-hs256":
    case "decode-jwt-header-claims": {
      const jwt = pkgOf("jsonwebtoken");
      // The token is made outside what is measured in the check; here signing runs too, so it is made
      // by a separate process (see the caller) and passed in.
      const token = process.env.B10_TOKEN;
      if (task === "verify-jwt-hs256") {
        q(() => jwt.verify(token, "s3cret"));
        q(() => jwt.verify(token, "nope"));
        q(() => jwt.verify("a.b.c", "s3cret"));
      } else {
        q(() => jwt.decode(token, { complete: true }));
        q(() => jwt.decode(token));
        q(() => jwt.decode("nope"));
      }
      break;
    }
    case "rate-limit-sliding-window": {
      const pThrottle = (await import(pathToFileURL(join(nm, "p-throttle/index.js")).href)).default;
      const t = pThrottle({ limit: 2, interval: 50 })((x) => x * 2);
      await Promise.all([1, 2, 3, 4].map(t));
      break;
    }
    case "parse-rfc3339-datetime":
    case "format-iso-date":
    case "add-business-days": {
      const d = new Date(Date.UTC(2024, 1, 28, 12, 30));
      // The task's own import (date-fns's per-function module, as the task's arm B imports it).
      if (task === "parse-rfc3339-datetime") {
        const { parseISO } = pkgOf("date-fns/parseISO");
        for (const s of [
          "2024-02-28T12:30:00Z",
          "2024-02-28",
          "2024-02-28T12:30:00+05:30",
          "nope",
          "2024-13-01",
        ])
          q(() => String(parseISO(s)));
      } else if (task === "format-iso-date") {
        const { formatISO } = pkgOf("date-fns/formatISO");
        q(() => formatISO(d, { representation: "date" }));
      } else {
        const { addDays } = pkgOf("date-fns/addDays");
        for (const n of [0, 1, 2, -3, 365]) q(() => addDays(d, n));
      }
      break;
    }
    case "cycle-safe-deep-clone": {
      const cloneDeep = pkgOf("lodash/cloneDeep");
      const o = { a: [1, { b: new Date(5) }], m: new Map([[1, { z: 1 }]]) };
      o.self = o;
      cloneDeep(o);
      break;
    }
    case "debounce-with-flush-cancel": {
      const debounce = pkgOf("lodash/debounce");
      const f = debounce(() => {}, 20);
      f(1);
      f(2);
      f.flush();
      f(3);
      f.cancel();
      f(4);
      await new Promise((r) => setTimeout(r, 60));
      break;
    }
    case "semver-range-satisfies": {
      const semver = pkgOf("semver");
      for (const [v, r] of [
        ["1.2.3", ">=1.0.0 <2.0.0"],
        ["2.0.0", ">=1.0.0 <2.0.0"],
        ["3.0.0", "<2.0.0 || >=3.0.0"],
        ["1.2.3-beta.1", "^1.2.3-alpha"],
        ["1.2.3", "~1.2"],
        ["1.0.0", "*"],
        ["v1.2.3", "1.x"],
        ["1.2.3", "^0.1"],
        ["x", "1"],
      ])
        q(() => semver.satisfies(v, r));
      break;
    }
    case "coerce-semver": {
      const semver = pkgOf("semver");
      for (const v of ["v2", "1.2.3.4", "x 3.4 y", "42.6.7.9.3-alpha", "nope", ""])
        q(() => String(semver.coerce(v)));
      break;
    }
    case "bcrypt-verify-constant-time": {
      const bcrypt = pkgOf("bcryptjs");
      const hash = process.env.B10_HASH;
      q(() => bcrypt.compareSync("pw", hash));
      q(() => bcrypt.compareSync("px", hash));
      break;
    }
    case "uuid-v4-generate-validate": {
      const { v4 } = pkgOf("uuid");
      v4();
      break;
    }
    case "nanoid-generate": {
      const { nanoid } = pkgOf("nanoid");
      nanoid();
      break;
    }
    case "validate-string-min-max": {
      const { z } = pkgOf("zod");
      for (const s of ["", "ab", "abcde", "abcdef", 5])
        q(() => z.string().min(2).max(5).safeParse(s).success);
      break;
    }
  }
}
