// SPDX-License-Identifier: Apache-2.0
// `yakcc emit` names the package to install for an unlinked `require` of one (#2128: a peer
// dependency, eslint-plugin-flowtype's `eslint`, has no module in the registry).
import { describe, expect, it } from "vitest";
import { missingPackages } from "./emit.js";

const at = { specHash: "a", graphRoot: "b" };

describe("missingPackages", () => {
  it("names each package a bare `require` hole names, once, scoped or not", () => {
    expect(
      missingPackages([
        { atom: at, symbol: 'require("eslint/use-at-your-own-risk")', kind: "unlinked" },
        { atom: at, symbol: 'require("eslint")', kind: "unlinked" },
        { atom: at, symbol: 'require("@babel/core/lib/x")', kind: "unlinked" },
      ]),
    ).toEqual(["eslint", "@babel/core"]);
  });

  it("names none for a relative, computed or non-require hole", () => {
    expect(
      missingPackages([
        { atom: at, symbol: 'require("./util/json")', kind: "unlinked" },
        { atom: at, symbol: "require(<computed>)", kind: "unlinked" },
        { atom: at, symbol: "require", kind: "unlinked" },
        { atom: at, symbol: "exports", kind: "undeclared", spec: "c" },
      ]),
    ).toEqual([]);
  });
});
