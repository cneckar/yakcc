// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import type { HttpClient } from "./http-client.js";
import { WARM_UP_ARGS, warmUp } from "./server.js";

const http = {} as HttpClient;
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
    await warmUp([tool("yakcc_lookup", lookups), tool("yakcc_find_modules", others)], http, {});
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
      warmUp([tool("yakcc_lookup", [], true)], http, {}, after),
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
      await warmUp([lookup], http, {}, async () => {
        order.push("emit");
      });
      expect(order).toEqual(["lookup", "emit"]);
    }
  });
});
