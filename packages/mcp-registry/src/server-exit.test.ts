// A server ended by a signal sends its last events before it exits (#1667, steward 12-25 08:40).
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { FUNNEL_EXIT_FLUSH_MS, exitAfterFlush, listenForEnd } from "./server.js";

describe("exitAfterFlush", () => {
  it("settles, waits for the event still in flight, then exits", async () => {
    const order: string[] = [];
    let release: () => void = () => {};
    const inFlight = new Promise<void>((res) => {
      release = res;
    });
    const caps: (number | undefined)[] = [];
    const funnel = {
      flush: async (cap?: number) => {
        caps.push(cap);
        await inFlight;
        order.push("sent");
      },
    };
    const ending = exitAfterFlush(
      funnel,
      () => order.push("settled"),
      (code) => order.push(`exit ${code}`),
    );
    const done = ending("SIGTERM");
    await new Promise((r) => setTimeout(r, 20));
    // Not exited while the send is in flight.
    expect(order).toEqual(["settled"]);
    release();
    await done;
    expect(order).toEqual(["settled", "sent", "exit 143"]);
    expect(caps).toEqual([FUNNEL_EXIT_FLUSH_MS]);
  });

  it("exits even when the flush fails, with SIGINT's code", async () => {
    const codes: number[] = [];
    const ending = exitAfterFlush(
      { flush: async () => Promise.reject(new Error("endpoint down")) },
      () => {},
      (code) => codes.push(code),
    );
    await ending("SIGINT");
    expect(codes).toEqual([130]);
  });

  it("does nothing more on a second signal", async () => {
    let flushes = 0;
    const codes: number[] = [];
    const ending = exitAfterFlush(
      {
        flush: async () => {
          flushes++;
        },
      },
      () => {},
      (code) => codes.push(code),
    );
    await Promise.all([ending("SIGTERM"), ending("SIGTERM")]);
    expect(flushes).toBe(1);
    expect(codes).toEqual([143]);
  });
});

describe("listenForEnd", () => {
  it("keeps listening after the first signal, so a second one cannot end the server mid-settle", async () => {
    // Under `npx` the server gets SIGTERM from its process group and again from `npm exec` (#2793
    // P2). With no listener left, the second takes the default action: the process ends at once.
    const proc = new EventEmitter();
    const order: string[] = [];
    const ending = exitAfterFlush(
      { flush: async () => {} },
      () => order.push("settled"),
      (code) => order.push(`exit ${code}`),
    );
    listenForEnd(proc as unknown as NodeJS.Process, ending);
    proc.emit("SIGTERM", "SIGTERM");
    expect(proc.listenerCount("SIGTERM")).toBe(1);
    proc.emit("SIGTERM", "SIGTERM");
    await new Promise((r) => setTimeout(r, 10));
    expect(order).toEqual(["settled", "exit 143"]);
    expect(proc.listenerCount("SIGINT")).toBe(1);
  });
});
