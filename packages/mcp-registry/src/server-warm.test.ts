// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import type { HttpClient } from "./http-client.js";
import { WARM_UP_ARGS, warmUp } from "./server.js";
import { fetchesQuiet } from "./tools/modules.js";

const http = {} as HttpClient;
const now = async () => {};
const tool = (name: string, calls: unknown[], fail = false) => ({
  name,
  handler: async (args: unknown) => {
    calls.push(args);
    if (fail) throw new Error("cold load failed");
    return [];
  },
});

describe("the server's warm-up lookup (#2347)", () => {
  it("makes one yakcc_lookup call with two examples, and nothing else", async () => {
    const lookups: unknown[] = [];
    const others: unknown[] = [];
    await warmUp(
      [tool("yakcc_lookup", lookups), tool("yakcc_find_modules", others)],
      http,
      {},
      async () => {},
      now,
    );
    expect(lookups).toEqual([WARM_UP_ARGS]);
    expect(others).toEqual([]);
  });

  it("is off with YAKCC_MCP_WARM=0, and when no lookup tool is served", () => {
    const calls: unknown[] = [];
    expect(warmUp([tool("yakcc_lookup", calls)], http, { YAKCC_MCP_WARM: "0" })).toBeUndefined();
    expect(warmUp([tool("yakcc_find_modules", calls)], http, {})).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it("never rejects, whatever the lookup does", async () => {
    const after = async () => {
      throw new Error("no registry");
    };
    await expect(
      warmUp([tool("yakcc_lookup", [], true)], http, {}, after, now),
    ).resolves.toBeUndefined();
  });

  it("then emits every root once, after the lookup, whether or not it succeeded", async () => {
    for (const fail of [false, true]) {
      const order: string[] = [];
      const lookup = {
        name: "yakcc_lookup",
        handler: async () => {
          order.push("lookup");
          if (fail) throw new Error("cold load failed");
          return [];
        },
      };
      await warmUp(
        [lookup],
        http,
        {},
        async () => {
          order.push("emit");
        },
        now,
      );
      expect(order).toEqual(["lookup", "emit"]);
    }
  });

  it("starts only once the fetches have been quiet: nothing is looked up before (#1667 12-27)", async () => {
    const lookups: unknown[] = [];
    let open = () => {};
    const quiet = new Promise<void>((r) => {
      open = r;
    });
    const done = warmUp(
      [tool("yakcc_lookup", lookups)],
      http,
      {},
      async () => {},
      () => quiet,
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(lookups).toEqual([]);
    open();
    await done;
    expect(lookups).toEqual([WARM_UP_ARGS]);
  });

  it("with no fetch running, the fetches are quiet after the quiet time, not before", async () => {
    const t = Date.now();
    await fetchesQuiet(200);
    expect(Date.now() - t).toBeGreaterThanOrEqual(190);
  });
});
