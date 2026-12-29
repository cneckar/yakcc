// SPDX-License-Identifier: Apache-2.0
// Capped work in a process of its own, started with its own heap flag (lane:native's proposal of
// #1667 12-28, the steward's step 3 of 12-29 08:45).
//
// A heap cap on a worker thread does not hold in the server: `yakcc mcp` runs with
// `--max-old-space-size` (mcp-relaunch.ts), and V8 gives every isolate that flag's limit whatever
// a worker's `resourceLimits` say (with `--max-old-space-size=8192` a worker given 512 MB had a
// limit of 8,240 MB; #1667 12-27 14:45). Uncapped, V8 does not collect, so a worker on `xxh64`'s
// 1,387 lines reached 1,135 MB of mostly garbage where under its limit it peaks at 416 MB
// (lane:native, 12-28 07:20). cneckar/yakcc#2770 set the flag to 0 at run time while a capped
// worker started; changing a V8 flag in a process with live isolates corrupted the heap: in a loop
// of the gate's `server-memory` sequence the server crashed in 4 of its first 12 runs with the flip
// (`malloc.c: assertion failed`, `corrupted double-linked list`, exit 129) and in none without it
// (lane:c, #1667 12-29). A child process is started with its own `--max-old-space-size`, which V8
// applies as it creates the child's heap: the cap holds, and no flag changes in the server.
//
// The child is the same script a worker thread ran (warm-worker, readable-worker): `jobPort()`
// gives it the messages and its start data whichever way it was started.
import { type ChildProcess, fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parentPort, workerData } from "node:worker_threads";

/** `node`'s own arguments without any heap-size flag: the child gets its own. */
function argsWithoutHeapFlag(execArgv: readonly string[]): string[] {
  return execArgv.filter((a) => !/^--max[-_]old[-_]space[-_]size(=|$)/.test(a));
}

/** The capped children running now: the server ends them when it ends. */
const live = new Set<ChildProcess>();
let endingChildren = false;

/**
 * Ends every capped child with the server (the steward, #1667 12-29 10:10: "the server ends its
 * children, none is left behind"). An `exit` listener runs on every exit the server makes itself,
 * a signal's included (exitAfterFlush); a child whose server crashed ends when its channel closes
 * (jobPort).
 */
function endChildrenOnExit(): void {
  if (endingChildren) return;
  endingChildren = true;
  process.once("exit", () => {
    for (const child of live) child.kill("SIGKILL");
  });
}

/**
 * Starts `url` (a worker script that reads its messages through `jobPort()`) in a process of its own
 * whose old generation is capped at `heapMb`, and sends it `data` as its start data. Messages go both
 * ways by structured clone (`serialization: "advanced"`), as a worker's do. Past its cap V8 ends the
 * child (`exit` with SIGABRT or code 134: `endedPastCap`).
 */
export function forkCapped(
  url: URL,
  heapMb: number,
  data?: unknown,
  execArgv: readonly string[] = process.execArgv,
): ChildProcess {
  const child = fork(fileURLToPath(url), [], {
    // After the parent's own arguments, so that this limit is the last one given; NODE_OPTIONS is
    // read before the command line, so a limit there does not override it.
    execArgv: [...argsWithoutHeapFlag(execArgv), `--max-old-space-size=${heapMb}`],
    serialization: "advanced",
    // stdout is the MCP server's protocol: the child writes nothing there.
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  live.add(child);
  child.once("exit", () => live.delete(child));
  endChildrenOnExit();
  child.send({ start: data ?? null });
  return child;
}

/** Whether a child's exit is V8 ending it past its heap cap (an abort: SIGABRT, or 134 from a shell). */
export function endedPastCap(code: number | null, signal: NodeJS.Signals | null): boolean {
  return signal === "SIGABRT" || code === 134;
}

/** Lets the server exit while `child` runs: it is not waited for, and it ends with the server. */
export function unrefChild(child: ChildProcess): void {
  child.unref();
  (child.channel as { unref?: () => void } | undefined)?.unref?.();
}

/** A worker script's side: its start data and messages, from a worker thread or a capped child. */
export interface JobPort {
  /** The start data: `workerData` in a thread, the first message in a child. */
  readonly data: Promise<unknown>;
  on(listener: (message: unknown) => void): void;
  post(message: unknown): void;
}

export function jobPort(): JobPort | null {
  if (parentPort !== null) {
    const port = parentPort;
    return {
      data: Promise.resolve(workerData),
      on: (listener) => port.on("message", listener),
      post: (message) => port.postMessage(message),
    };
  }
  if (typeof process.send !== "function") return null;
  const send = process.send.bind(process);
  const listeners: ((message: unknown) => void)[] = [];
  // Messages that came before the script listened (a job sent with the start data) wait for it.
  const early: unknown[] = [];
  let started: (data: unknown) => void = () => {};
  const data = new Promise<unknown>((resolve) => {
    started = resolve;
  });
  let haveStart = false;
  process.on("message", (m: unknown) => {
    if (!haveStart && typeof m === "object" && m !== null && "start" in m) {
      haveStart = true;
      started((m as { start: unknown }).start);
      return;
    }
    if (listeners.length === 0) early.push(m);
    else for (const l of listeners) l(m);
  });
  // The server gone (ended, or crashed): nothing is left to answer.
  process.on("disconnect", () => process.exit(0));
  return {
    data,
    on: (listener) => {
      listeners.push(listener);
      for (const m of early.splice(0)) listener(m);
    },
    post: (message) => {
      send(message as Parameters<typeof send>[0]);
    },
  };
}
