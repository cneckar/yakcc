// SPDX-License-Identifier: Apache-2.0
/**
 * Node's own library run natively (#1331, #1361 P2): a program record of the entry and the builtin
 * modules it requires (per_context/primordials, internal/errors, internal/util, …, read from the
 * vendored v22.23.5 lib), built and run; its output is Node's.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { canRun } from "./__fixtures__/native-harness.js";
import { buildRecord } from "./build.js";
import {
  NODE_BINDINGS,
  NODE_ENV,
  nodeBootProgram,
  nodeLibraryProgram,
  programRecord,
} from "./program.js";

const here = dirname(fileURLToPath(import.meta.url));
const lib = join(here, "../../node-platform/vendor/node-v22.23.5/lib");
const env = { id: NODE_ENV, source: readFileSync(join(here, "__fixtures__/node/env.js"), "utf8") };
const bindings = {
  id: NODE_BINDINGS,
  source: readFileSync(join(here, "__fixtures__/node/bindings.js"), "utf8"),
};
const work = mkdtempSync(join(tmpdir(), "yakcc-node-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const PATH_PROGRAM = `const path = require("path");
const cases = [
  path.join("/a/b", "../c", "d.txt"), path.join("a", "", "./b/", ".."), path.normalize("/x//y/../z/."),
  path.resolve("/root", "a/../b", "c"), path.relative("/a/b/c", "/a/d"), path.relative("/same", "/same"),
  path.dirname("/home/u/f.txt"), path.basename("/home/u/f.txt", ".txt"), path.extname("x.tar.gz"),
  path.extname(".bashrc"), path.isAbsolute("a/b"), path.sep, path.delimiter,
  JSON.stringify(path.parse("/home/u/f.txt")), path.format({ dir: "/d", name: "n", ext: ".e" }),
  path.posix === path, path.win32.join("C:\\\\a", "..", "b"), path.toNamespacedPath("/p"),
];
console.log(cases.join("|"));
`;

describe.skipIf(!canRun("x86_64-linux"))("Node's library, natively (#1331)", () => {
  it("path: its posix and win32 functions", () => {
    const record = nodeLibraryProgram(lib, { id: "main", source: PATH_PROGRAM }, [env]);
    expect(record.modules.map((m) => m.id)).toContain("internal/per_context/primordials");
    const exe = join(work, "path");
    buildRecord(record, exe);
    const r = spawnSync(exe, [], { encoding: "utf8" });
    expect(r.stderr).toBe("");
    const want = spawnSync(process.execPath, ["-e", PATH_PROGRAM], { encoding: "utf8" });
    expect(r.stdout).toBe(want.stdout);
    expect(r.status).toBe(0);
  }, 600_000);

  it("a module's own binding of a platform name, and a top-level return ending the module (#1331)", () => {
    const source = [
      "let queueMicrotask = (f) => f();",
      "const out = [];",
      "queueMicrotask(() => out.push('own'));",
      "queueMicrotask = (f) => { out.push('reassigned'); f(); };",
      "queueMicrotask(() => out.push('ran'));",
      "if (out.length === 3) { console.log(out.join(',') + '|returned'); return; }",
      "console.log('not reached');",
    ].join("\n");
    const record = nodeLibraryProgram(lib, { id: "main", source }, [env]);
    const exe = join(work, "top-return");
    buildRecord(record, exe);
    const r = spawnSync(exe, [], { encoding: "utf8" });
    expect([r.status, r.stderr]).toEqual([0, ""]);
    const file = join(work, "top-return.cjs");
    writeFileSync(file, source);
    const want = spawnSync(process.execPath, [file], { encoding: "utf8" });
    expect(r.stdout).toBe(want.stdout);
    expect(r.stdout).toBe("own,reassigned,ran|returned\n");
  }, 600_000);

  // Node booted as Node boots: the per-context scripts, realm, then main through realm's require.
  it("booted through realm.js: util.format and util.inspect, path, console, events, a library error", () => {
    const record = nodeBootProgram(
      lib,
      { id: "main", source: BOOT_PROGRAM },
      {
        bindings,
        include: ["internal/util/comparisons"],
        // Repeated local runs may reuse lifted modules (unset in CI).
        ...(process.env.YAKCC_LIFT_CACHE !== undefined
          ? { liftCache: process.env.YAKCC_LIFT_CACHE }
          : {}),
      },
    );
    const ids = record.modules.map((m) => m.id);
    expect(ids).toContain("internal/bootstrap/realm");
    expect(ids).toContain("internal/util/inspect");
    const exe = join(work, "boot");
    buildRecord(record, exe);
    const r = spawnSync(exe, [], { encoding: "utf8" });
    const want = spawnSync(process.execPath, ["-e", BOOT_PROGRAM], { encoding: "utf8" });
    expect(r.stderr).toBe(want.stderr);
    expect(r.stdout).toBe(want.stdout);
    expect(r.status).toBe(0);
  }, 1_200_000);
});

const BOOT_PROGRAM = `const util = require("util");
const path = require("path");
console.log(path.join("/a/b", "../c"), path.relative("/x/y", "/x/z/w"));
console.log(util.format("%s=%d %i %f %j %o %%", "k", 42, "7.9", "1.5", { z: [1] }, [2]));
console.log(util.inspect({ a: [1, "x", null, undefined], n: -0, b: 10n, s: Symbol("q"), f() {} }));
console.log(util.inspect(new Map([[1, { b: 2 }], ["k", [3]]])), util.inspect(new Set(["s", 3])));
console.log(util.inspect("str"), util.inspect([1, [2, [3, [4, [5]]]]], { depth: 1 }));
console.log(util.inspect({ nested: { deeper: { deepest: { gone: 1 } } } }));
class Point { constructor(x, y) { this.x = x; this.y = y; } }
console.log(util.inspect(new Point(1, 2)), util.inspect(Promise.resolve(4)), util.inspect(new Error("boom").message));
console.log(util.isDeepStrictEqual({ a: [1, 2] }, { a: [1, 2] }), util.types.isMap(new Map()));
try { path.join(1); } catch (e) { console.log(e.code, e.name, e.message); }
console.log({ a: 1, b: [2, { c: 3 }] }, new Map([[1, "x"]]), [undefined, null], "%s!", "fmt");
console.log(typeof Buffer, Buffer.isBuffer(new Uint8Array(1)), Buffer.isEncoding("hex"), Buffer.isEncoding("nope"));
console.error("to stderr %d", 5);
const EventEmitter = require("events");
const em = new EventEmitter();
const heard = [];
em.on("x", (a) => heard.push(a));
em.once("x", (a) => heard.push("once " + a));
em.prependListener("x", (a) => heard.push("first " + a));
em.emit("x", 1);
em.emit("x", 2);
console.log(heard, em.listenerCount("x"), em.eventNames(), em.emit("none"));
try { em.emit("error", new Error("unhandled")); } catch (e) { console.log(e.message); }
console.dir({ deep: { er: { est: { x: 1 } } } }, { depth: 0 });
`;

describe.skipIf(!canRun("x86_64-linux"))("a user program over Node's library (#1361 P2)", () => {
  it("its requires of Node's modules are the library's, its own module its own", () => {
    const entry = join(here, "__fixtures__/program/node-user/entry.cjs");
    const user = programRecord(entry, join(here, ".."));
    const record = nodeBootProgram(
      lib,
      { id: "main", source: "" },
      {
        bindings,
        user,
        include: ["internal/util/comparisons"],
        ...(process.env.YAKCC_LIFT_CACHE !== undefined
          ? { liftCache: process.env.YAKCC_LIFT_CACHE }
          : {}),
      },
    );
    const ids = record.modules.map((m) => m.id);
    for (const id of ["path", "events", "util", "querystring", user.entry])
      expect(ids).toContain(id);
    const exe = join(work, "node-user");
    buildRecord(record, exe);
    const r = spawnSync(exe, [], { encoding: "utf8" });
    const want = spawnSync(process.execPath, [entry], { encoding: "utf8" });
    expect(r.stderr).toBe(want.stderr);
    expect(r.stdout).toBe(want.stdout);
    expect(r.status).toBe(0);
  }, 1_200_000);

  it("a native addon, linked: a require of its file is its module's exports", () => {
    const entry = join(here, "__fixtures__/program/node-addon/entry.cjs");
    const user = programRecord(entry, join(here, ".."));
    const record = nodeBootProgram(
      lib,
      { id: "main", source: "" },
      {
        bindings,
        user,
        addons: [
          {
            name: "fake_addon.node",
            module: {
              id: "yakcc:addon/fake_addon",
              source: 'module.exports = { hello: (who) => "hello, " + who, answer: 42 };',
            },
          },
        ],
        ...(process.env.YAKCC_LIFT_CACHE !== undefined
          ? { liftCache: process.env.YAKCC_LIFT_CACHE }
          : {}),
      },
    );
    const exe = join(work, "node-addon");
    buildRecord(record, exe);
    const r = spawnSync(exe, [], { encoding: "utf8" });
    expect(r.stderr).toBe("");
    expect(r.stdout).toBe("hello, native 42 true\n");
    expect(r.status).toBe(0);
  }, 1_200_000);

  // (A package's exports resolve through URLs: the url binding's ada, shaved, a slow build.)
  it.skipIf(process.env.YAKCC_SLOW_NATIVE === undefined)(
    "require.resolve and import.meta.resolve: Node's resolution from the module's file",
    async () => {
      const { nodeUrlModule } = await import("./__fixtures__/node/natives.js");
      for (const name of ["entry.cjs", "esm.mjs"]) {
        const entry = join(here, "__fixtures__/program/node-resolve", name);
        const user = programRecord(entry, join(here, ".."));
        const record = nodeBootProgram(
          lib,
          { id: "main", source: "" },
          {
            bindings,
            user,
            natives: [nodeUrlModule()],
            ...(process.env.YAKCC_LIFT_CACHE !== undefined
              ? { liftCache: process.env.YAKCC_LIFT_CACHE }
              : {}),
          },
        );
        const exe = join(work, `node-resolve-${name}`);
        buildRecord(record, exe);
        const r = spawnSync(exe, [], { encoding: "utf8" });
        const want = spawnSync(process.execPath, [entry], { encoding: "utf8" });
        expect(r.stderr, name).toBe(want.stderr);
        expect(r.stdout, name).toBe(want.stdout);
        expect(r.status, name).toBe(0);
      }
    },
    3_600_000,
  );

  it("an ECMAScript program: Node's modules imported (default, named, namespace), CommonJS imported, import.meta", () => {
    const entry = join(here, "__fixtures__/program/node-user-esm/entry.mjs");
    const user = programRecord(entry, join(here, ".."));
    const record = nodeBootProgram(
      lib,
      { id: "main", source: "" },
      {
        bindings,
        user,
        include: ["internal/util/comparisons"],
        ...(process.env.YAKCC_LIFT_CACHE !== undefined
          ? { liftCache: process.env.YAKCC_LIFT_CACHE }
          : {}),
      },
    );
    const ids = record.modules.map((m) => m.id);
    for (const id of ["path", "events", "util"]) expect(ids).toContain(id);
    const exe = join(work, "node-user-esm");
    buildRecord(record, exe);
    const r = spawnSync(exe, [], { encoding: "utf8" });
    const want = spawnSync(process.execPath, [entry], { encoding: "utf8" });
    expect(r.stderr).toBe(want.stderr);
    expect(r.stdout).toBe(want.stdout);
    expect(r.status).toBe(0);
  }, 1_200_000);
});

const TICK_PROGRAM = `const out = [];
const log = (...a) => out.push(a.join(" "));
process.nextTick(() => log("tick 1"));
Promise.resolve().then(() => {
  log("promise 1");
  process.nextTick(() => log("tick from a promise job"));
});
queueMicrotask(() => log("microtask 1"));
process.nextTick((a, b) => {
  log("tick 2", a, b);
  Promise.resolve().then(() => log("promise from a tick"));
  process.nextTick(() => log("tick from a tick"));
}, "x", 7);
log("sync");
const ah = require("async_hooks");
log("ids", ah.executionAsyncId(), ah.triggerAsyncId());
const res = new ah.AsyncResource("THING");
res.runInAsyncScope(() => log("in scope", ah.executionAsyncId() === res.asyncId(), ah.triggerAsyncId() === res.triggerAsyncId()));
log("after scope", ah.executionAsyncId());
const sys = require("sys");
log("sys", typeof sys.format);
process.on("exit", () => console.log(out.join("|")));
`;

describe.skipIf(!canRun("x86_64-linux"))(
  "process.nextTick and async hooks, natively (#1361 P2)",
  () => {
    it("ticks run before promise jobs, again after them; async ids and scopes as Node's", () => {
      const record = nodeBootProgram(
        lib,
        { id: "main", source: TICK_PROGRAM },
        {
          bindings,
          include: ["internal/util/comparisons", "async_hooks", "sys"],
          ...(process.env.YAKCC_LIFT_CACHE !== undefined
            ? { liftCache: process.env.YAKCC_LIFT_CACHE }
            : {}),
        },
      );
      const exe = join(work, "ticks");
      buildRecord(record, exe);
      const r = spawnSync(exe, [], { encoding: "utf8" });
      const want = spawnSync(process.execPath, ["-e", TICK_PROGRAM], { encoding: "utf8" });
      // A warning names the process's id and the program it was run as (node, or this executable).
      const same = (t: string): string =>
        t
          .replace(/\(node:\d+\)/g, "(node:PID)")
          .replace(/`(node|ticks) --trace/g, "`PROGRAM --trace");
      expect(same(r.stderr)).toBe(same(want.stderr));
      expect(r.stdout).toBe(want.stdout);
      expect(r.status).toBe(0);
    }, 1_200_000);
  },
);

const MODULES_PROGRAM = `const out = [];
const punycode = require("punycode");
out.push(punycode.encode("ma\u00f1ana"), punycode.decode("maana-pta"), punycode.toASCII("ma\u00f1ana.com"));
out.push(punycode.toUnicode("xn--maana-pta.com"), punycode.ucs2.decode("\u{1F600}a").join(), punycode.version);
// (domain's run needs process.report: the report binding, a later one.)
const domain = require("domain");
out.push(typeof domain.create, typeof domain.create().run, Object.keys(domain).join());
const vm = require("vm");
out.push(typeof vm.Script, typeof vm.runInNewContext, vm.isContext({}), Object.keys(vm.constants).join());
console.log(out.join("|"));
`;

describe.skipIf(!canRun("x86_64-linux"))("more of Node's modules, natively (#1361 P2)", () => {
  it("punycode, domain and vm load and run as Node's (vm compiling nothing)", () => {
    const record = nodeBootProgram(
      lib,
      { id: "main", source: MODULES_PROGRAM },
      {
        bindings,
        include: ["internal/util/comparisons", "punycode", "domain", "vm"],
        ...(process.env.YAKCC_LIFT_CACHE !== undefined
          ? { liftCache: process.env.YAKCC_LIFT_CACHE }
          : {}),
      },
    );
    const exe = join(work, "modules");
    buildRecord(record, exe);
    const r = spawnSync(exe, [], { encoding: "utf8" });
    const want = spawnSync(process.execPath, ["-e", MODULES_PROGRAM], { encoding: "utf8" });
    const same = (t: string): string =>
      t
        .replace(/\(node:\d+\)/g, "(node:PID)")
        .replace(/`(node|modules) --trace/g, "`PROGRAM --trace");
    expect(same(r.stderr)).toBe(same(want.stderr));
    expect(r.stdout).toBe(want.stdout);
    expect(r.status).toBe(0);
  }, 1_200_000);
});

// fs, os and Buffer over the system-call leaf: stat, realpath, readdir, files read and written, a
// missing file's error, async stat, the machine's names (#1365, #1367).
const FS_PROGRAM = `const fs = require("fs"); const os = require("os");
const out = [];
const t = (name, f) => { try { out.push(name + " " + JSON.stringify(f())); } catch (e) { out.push(name + " ! " + e.code + " " + e.message); } };
t("realpath", () => fs.realpathSync("/proc/self/../self/.."));
t("realpath-missing", () => fs.realpathSync("/nope/x"));
t("stat", () => { const s = fs.statSync("/etc/passwd"); return [s.isFile(), s.size > 0, s.mode.toString(8), s.mtimeMs > 1e12]; });
t("lstat-dir", () => fs.lstatSync("/etc").isDirectory());
t("stat-missing", () => fs.statSync("/nope", { throwIfNoEntry: false }));
t("stat-throw", () => fs.statSync("/nope"));
t("exists", () => [fs.existsSync("/etc"), fs.existsSync("/nope")]);
t("readdir", () => fs.readdirSync("/etc").includes("passwd"));
t("dirents", () => fs.readdirSync("/etc", { withFileTypes: true }).find((d) => d.name === "passwd").isFile());
t("readFile", () => fs.readFileSync("/etc/passwd", "utf8").split("\\n")[0]);
t("readFileBuf", () => fs.readFileSync("/etc/passwd").subarray(0, 4).toString("hex"));
t("os", () => [os.type(), os.homedir(), os.hostname().length > 0, os.tmpdir(), os.EOL]);
const dir = os.tmpdir() + "/yk-fsprobe-" + process.pid;
t("mkdir", () => fs.mkdirSync(dir + "/a/b", { recursive: true }) === dir);
t("write", () => { fs.writeFileSync(dir + "/a/f.txt", "héllo"); return fs.readFileSync(dir + "/a/f.txt", "utf8"); });
t("process", () => [process.cwd(), process.hrtime()[1] >= 0, process.uptime() < 600, typeof process.hrtime.bigint()]);
t("buffer", () => [Buffer.from("héllo €").toString("base64"), Buffer.from("aGk=", "base64").toString()]);
fs.stat("/etc/passwd", (err, s) => console.log("async stat", err, s.isFile()));
console.log(out.join("\\n").replaceAll(String(process.pid), "PID"));
`;

describe.skipIf(!canRun("x86_64-linux"))(
  "fs, os and Buffer over the system-call leaf, as Node's (#1361 P2)",
  () => {
    it("stat, realpath, readdir, read and write, errors, async stat and os give Node's results", () => {
      const record = nodeBootProgram(
        lib,
        { id: "main", source: FS_PROGRAM },
        {
          bindings,
          ...(process.env.YAKCC_LIFT_CACHE !== undefined
            ? { liftCache: process.env.YAKCC_LIFT_CACHE }
            : {}),
        },
      );
      const exe = join(work, "fs");
      buildRecord(record, exe);
      const r = spawnSync(exe, [], { encoding: "utf8" });
      const want = spawnSync(process.execPath, ["-e", FS_PROGRAM], { encoding: "utf8" });
      expect(r.stderr).toBe(want.stderr);
      expect(r.stdout).toBe(want.stdout);
      expect(r.status).toBe(0);
    }, 1_200_000);
  },
);

// URLs through the url binding over ada, shaved (__fixtures__/cxx/node-url.cpp, #1367).
const URL_PROGRAM = `const url = require("url");
const out = [];
const t = (name, f) => { try { out.push(name + " " + JSON.stringify(f())); } catch (e) { out.push(name + " ! " + e.name + " " + e.code + " " + e.message + " " + e.input); } };
t("parse", () => { const u = new URL("https://user:pw@EXAMPLE.com:8080/a/./b/../c?x=1&y=2#frag"); return [u.href, u.origin, u.protocol, u.username, u.password, u.host, u.hostname, u.port, u.pathname, u.search, u.hash]; });
t("base", () => new URL("../d?q", "http://h/a/b/c").href);
t("setters", () => { const u = new URL("http://h/p"); u.pathname = "/x y"; u.search = "a=b c"; u.hash = "h"; u.host = "other:81"; u.protocol = "https"; return u.href; });
t("params", () => { const u = new URL("http://h/?a=1&b=2&a=3"); u.searchParams.append("c", "4 5"); return [u.searchParams.getAll("a"), u.href]; });
t("file", () => [url.fileURLToPath("file:///home/u/a%20b.ts"), url.pathToFileURL("/tmp/x#y?.ts").href]);
t("canParse", () => [URL.canParse("nope"), URL.canParse("a", "http://h/")]);
t("invalid", () => new URL("nope"));
t("idna", () => [url.domainToASCII("münchen.de"), url.domainToUnicode("xn--mnchen-3ya.de"), new URL("http://münchen.de/").host]);
t("format", () => url.format(new URL("http://u:p@xn--mnchen-3ya.de/p?q#h"), { auth: false, search: false, fragment: false, unicode: true }));
console.log(out.join("\\n"));
`;

describe.skipIf(!canRun("x86_64-linux") || process.env.YAKCC_SLOW_NATIVE === undefined)(
  "URLs over ada, shaved, as Node's (#1361 P2)",
  () => {
    it("parse, bases, setters, search params, file paths, IDNA and format give Node's results", async () => {
      const { nodeUrlModule } = await import("./__fixtures__/node/natives.js");
      const record = nodeBootProgram(
        lib,
        { id: "main", source: URL_PROGRAM },
        {
          bindings,
          natives: [nodeUrlModule()],
          ...(process.env.YAKCC_LIFT_CACHE !== undefined
            ? { liftCache: process.env.YAKCC_LIFT_CACHE }
            : {}),
        },
      );
      const exe = join(work, "url");
      buildRecord(record, exe);
      const r = spawnSync(exe, [], { encoding: "utf8" });
      const want = spawnSync(process.execPath, ["-e", URL_PROGRAM], { encoding: "utf8" });
      expect(r.stderr).toBe(want.stderr);
      expect(r.stdout).toBe(want.stdout);
      expect(r.status).toBe(0);
    }, 3_600_000);
  },
);

// Stack traces natively (#1361 P2): the program's frames, by module file, in an error's stack and
// as CallSites to a program's Error.prepareStackTrace (what the bindings package reads).
const STACK_PROGRAM = `function f() { return new Error("boom"); }
const e = f();
const lines = e.stack.split("\\n");
const orig = Error.prepareStackTrace;
Error.prepareStackTrace = (err, sites) => sites.map((s) => [s.getFileName(), s.getLineNumber(), s.isNative()]);
const d = {};
Error.captureStackTrace(d);
const sites = d.stack;
Error.prepareStackTrace = orig;
let thrown;
try { null.x; } catch (err) { thrown = err.stack.split("\\n"); }
console.log(JSON.stringify([lines[0], lines[1], sites[0], thrown[0], thrown.length > 1]));
`;

describe.skipIf(!canRun("x86_64-linux"))("stack traces, natively (#1361 P2)", () => {
  it("an error's stack names its frames' files; Error.prepareStackTrace gets their CallSites", () => {
    const record = nodeBootProgram(
      lib,
      { id: "main", source: STACK_PROGRAM },
      {
        bindings,
        ...(process.env.YAKCC_LIFT_CACHE !== undefined
          ? { liftCache: process.env.YAKCC_LIFT_CACHE }
          : {}),
      },
    );
    const exe = join(work, "stack");
    buildRecord(record, exe);
    const r = spawnSync(exe, [], { encoding: "utf8" });
    expect(r.stderr).toBe("");
    expect(JSON.parse(r.stdout)).toEqual([
      "Error: boom",
      "    at main",
      ["main", null, false],
      "TypeError: Cannot read properties of null (reading 'x')",
      true,
    ]);
  }, 1_200_000);
});

const REJECT_PROGRAM = `const seen = [];
process.on("unhandledRejection", (reason, promise) => {
  seen.push("unhandled " + (reason instanceof Error ? reason.message : String(reason)) + " " + (promise instanceof Promise));
});
process.on("rejectionHandled", () => seen.push("handled later"));
Promise.reject(new Error("first"));
Promise.reject("a string");
const caught = Promise.reject(new Error("caught in time"));
caught.catch(() => seen.push("caught in time"));
process.on("exit", (code) => console.log(seen.join("|"), code));
`;

describe.skipIf(!canRun("x86_64-linux"))("unhandled rejections, as Node's (#1361 P2)", () => {
  it("process's unhandledRejection event for each, none for one handled in time", () => {
    const record = nodeBootProgram(
      lib,
      { id: "main", source: REJECT_PROGRAM },
      {
        bindings,
        include: ["internal/util/comparisons"],
        ...(process.env.YAKCC_LIFT_CACHE !== undefined
          ? { liftCache: process.env.YAKCC_LIFT_CACHE }
          : {}),
      },
    );
    const exe = join(work, "rejections");
    buildRecord(record, exe);
    const r = spawnSync(exe, [], { encoding: "utf8" });
    const want = spawnSync(process.execPath, ["-e", REJECT_PROGRAM], { encoding: "utf8" });
    expect(r.stderr).toBe(want.stderr);
    expect(r.stdout).toBe(want.stdout);
    expect(r.status).toBe(want.status);
  }, 1_200_000);
});

const PORTS_PROGRAM = readFileSync(join(here, "__fixtures__/node/ports.js"), "utf8");

describe.skipIf(!canRun("x86_64-linux"))("ports in one thread, as Node's (#1361 P2)", () => {
  it("MessageChannel and broadcast ports: messages, their ticks and microtasks, receiving, stopping, closing", () => {
    const record = nodeBootProgram(
      lib,
      { id: "main", source: PORTS_PROGRAM },
      {
        bindings,
        ...(process.env.YAKCC_LIFT_CACHE !== undefined
          ? { liftCache: process.env.YAKCC_LIFT_CACHE }
          : {}),
      },
    );
    const exe = join(work, "ports");
    buildRecord(record, exe);
    const r = spawnSync(exe, [], { encoding: "utf8" });
    const want = spawnSync(process.execPath, ["--expose-internals", "-e", PORTS_PROGRAM], {
      encoding: "utf8",
    });
    expect(r.stdout).toBe(want.stdout);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(want.status);
  }, 1_200_000);
});
