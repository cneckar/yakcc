import { createCipheriv, createDecipheriv } from "node:crypto";

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const has = (o: object, k: string) => Object.hasOwn(o, k);

export function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  text.split("\n").forEach((raw, i) => {
    const line = raw.replace(/\r$/, "");
    if (/^\s*(#|$)/.test(line)) return;
    const fail = () => new Error(`Invalid syntax on line ${i + 1}`);
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=(.*)$/.exec(line);
    if (!m) throw fail();
    const rest = m[2]!;
    const body = rest.replace(/^[ \t]+/, "");
    let value: string;
    if (body[0] === '"' || body[0] === "'") {
      const q = /^(?:"((?:\\.|[^"\\])*)"|'([^']*)')\s*(?:#.*)?$/.exec(body);
      if (!q) throw fail();
      const esc: Record<string, string> = { n: "\n", r: "\r", t: "\t", "\\": "\\", '"': '"' };
      value = q[1] !== undefined ? q[1].replace(/\\(.)/g, (s, c) => esc[c] ?? s) : q[2]!;
    } else {
      value = rest.replace(/[ \t]#.*$/, "").replace(/^[ \t]+|[ \t]+$/g, "");
    }
    out[m[1]!] = value;
  });
  return out;
}

export function formatDotenv(vars: Record<string, string>): string {
  const esc: Record<string, string> = { "\\": "\\\\", '"': '\\"', "\n": "\\n", "\r": "\\r", "\t": "\\t" };
  return Object.keys(vars).sort().map((k) => {
    if (!NAME.test(k)) throw new Error(`Invalid name: ${k}`);
    const v = vars[k]!;
    const s = /^[A-Za-z0-9_./:@-]*$/.test(v) ? v : `"${v.replace(/[\\"\n\r\t]/g, (c) => esc[c]!)}"`;
    return `${k}=${s}\n`;
  }).join("");
}

function checkKey(key: Uint8Array) {
  if (key.length !== 32) throw new Error("Key must be 32 bytes");
}

export function encryptSecret(plaintext: string, key: Uint8Array, iv: Uint8Array, context: string): string {
  checkKey(key);
  if (iv.length !== 12) throw new Error("IV must be 12 bytes");
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(context, "utf8"));
  const data = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return ["v1", Buffer.from(iv).toString("base64"), c.getAuthTag().toString("base64"), data.toString("base64")].join(":");
}

export function decryptSecret(token: string, key: Uint8Array, context: string): string {
  checkKey(key);
  const parts = token.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") throw new Error("Malformed token");
  const [iv, tag, data] = parts.slice(1).map((p) => Buffer.from(p, "base64"));
  if (iv!.length !== 12 || tag!.length !== 16) throw new Error("Malformed token");
  const d = createDecipheriv("aes-256-gcm", key, iv!);
  d.setAAD(Buffer.from(context, "utf8"));
  d.setAuthTag(tag!);
  return Buffer.concat([d.update(data!), d.final()]).toString("utf8");
}

export interface Stage {
  extends?: string;
  vars: Record<string, string | null>;
}

export function resolveStage(stages: Record<string, Stage>, name: string): Record<string, string> {
  const chain: Stage[] = [];
  const seen = new Set<string>();
  let cur: string | undefined = name;
  while (cur !== undefined) {
    if (seen.has(cur)) throw new Error(`Inheritance cycle at ${cur}`);
    if (!has(stages, cur)) throw new Error(`Unknown stage: ${cur}`);
    seen.add(cur);
    const s: Stage = stages[cur]!;
    chain.unshift(s);
    cur = s.extends;
  }
  const out: Record<string, string> = {};
  for (const s of chain) {
    for (const [k, v] of Object.entries(s.vars)) {
      if (v === null) delete out[k];
      else out[k] = v;
    }
  }
  return out;
}

export function interpolate(vars: Record<string, string>): Record<string, string> {
  const done = new Map<string, string>();
  const active = new Set<string>();
  const resolve = (name: string): string => {
    if (done.has(name)) return done.get(name)!;
    if (!has(vars, name)) throw new Error(`Undefined reference: ${name}`);
    if (active.has(name)) throw new Error(`Reference cycle at ${name}`);
    active.add(name);
    const v = vars[name]!.replace(/\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, r) => (r === undefined ? "$" : resolve(r)));
    active.delete(name);
    done.set(name, v);
    return v;
  };
  return Object.fromEntries(Object.keys(vars).map((k) => [k, resolve(k)]));
}

export type Command = "set" | "get" | "list" | "rm" | "run";
export interface ParsedArgs {
  command: Command;
  stage: string;
  args: string[];
  reveal: boolean;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const counts: Record<Command, number> = { set: 2, get: 1, list: 0, rm: 1, run: 0 };
  if (argv[0] === undefined || !has(counts, argv[0])) throw new Error("Unknown command");
  const command = argv[0] as Command;
  let stage = "dev";
  let reveal = false;
  const args: string[] = [];
  let rest: string[] | undefined;
  const setStage = (v: string | undefined) => {
    if (v === undefined || !/^[a-z][a-z0-9-]*$/.test(v)) throw new Error("Invalid stage");
    stage = v;
  };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") {
      rest = argv.slice(i + 1);
      break;
    }
    if (a === "--stage" || a === "-s") setStage(argv[++i]);
    else if (a.startsWith("--stage=")) setStage(a.slice(8));
    else if (a === "--reveal" && (command === "get" || command === "list")) reveal = true;
    else if (a.startsWith("-")) throw new Error(`Unknown option: ${a}`);
    else args.push(a);
  }
  if (command === "run") {
    if (args.length || !rest?.length) throw new Error("Usage: run [options] -- command");
    return { command, stage, args: rest, reveal };
  }
  args.push(...(rest ?? []));
  if (args.length !== counts[command]) throw new Error("Wrong number of arguments");
  return { command, stage, args, reveal };
}

export function buildEnv(
  parent: Record<string, string | undefined>,
  secrets: Record<string, string>,
  options: { preserve?: boolean } = {},
): { env: Record<string, string>; conflicts: string[] } {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(parent)) if (v !== undefined) env[k] = v;
  const conflicts: string[] = [];
  for (const [k, v] of Object.entries(secrets)) {
    if (has(env, k)) {
      if (env[k] !== v) conflicts.push(k);
      if (options.preserve) continue;
    }
    env[k] = v;
  }
  return { env, conflicts: conflicts.sort() };
}

export function formatList(vars: Record<string, string>, reveal: boolean): string {
  const names = Object.keys(vars).sort();
  const width = Math.max(0, ...names.map((n) => n.length));
  return names.map((n) => {
    const v = vars[n]!;
    const chars = [...v];
    let shown: string;
    if (!chars.length) shown = "(empty)";
    else if (reveal) shown = v.replace(/\n/g, "\\n").replace(/\r/g, "\\r");
    else shown = chars.length >= 12 ? "****" + chars.slice(-4).join("") : "****";
    return `${n.padEnd(width)}  ${shown}`;
  }).join("\n");
}
