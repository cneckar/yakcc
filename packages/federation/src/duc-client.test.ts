// SPDX-License-Identifier: Apache-2.0
//
// An error from the commons reads as one line, whatever answered (#1886).

import { describe, expect, it } from "vitest";
import { DucClientError, createDucClient, errorBodySummary } from "./duc-client.js";

const PROXY_TIMEOUT = `<!DOCTYPE html>
<!--[if lt IE 7]> <html class="no-js ie6 oldie" lang="en-US"> <![endif]-->
<html class="no-js" lang="en-US"><head>
<title>registry.yakcc.com | 504: Gateway time-out</title>
</head><body>${"<div>filler</div>".repeat(500)}</body></html>`;

describe("errorBodySummary", () => {
  it("names an HTML error page by its title", () => {
    expect(errorBodySummary(PROXY_TIMEOUT)).toBe(
      "(HTML page: registry.yakcc.com | 504: Gateway time-out)",
    );
    expect(errorBodySummary("<html><body>x</body></html>")).toBe("(HTML page)");
  });

  it("keeps a short text answer and cuts a long one", () => {
    expect(errorBodySummary(' {"error":"busy"} ')).toBe('{"error":"busy"}');
    const long = errorBodySummary("x".repeat(1000));
    expect(long).toHaveLength(301);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("createDucClient", () => {
  it("a proxy's timeout page becomes a one-line error with its status", async () => {
    const client = createDucClient("https://commons.test", {
      fetch: async () => new Response(PROXY_TIMEOUT, { status: 504 }),
    });
    const err = await client.listSpecs().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DucClientError);
    expect((err as DucClientError).status).toBe(504);
    expect((err as DucClientError).message).toBe(
      "/v1/duc/specs: 504 (HTML page: registry.yakcc.com | 504: Gateway time-out)",
    );
  });
});
