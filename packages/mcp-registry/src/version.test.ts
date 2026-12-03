// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MCP_SERVER_VERSION } from "./version.js";

describe("the MCP server's version (#1653)", () => {
  it("is the package's", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      version: string;
    };
    expect(MCP_SERVER_VERSION).toBe(pkg.version);
  });
});
