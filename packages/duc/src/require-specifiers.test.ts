// SPDX-License-Identifier: Apache-2.0
// The specifiers a module's `require` calls name, in the order they run (#1651), including those a
// function the module makes calls through its capture of `require` (#2128: esutils' `utils.js`, an
// IIFE of `exports.ast = require('./ast')`; a default export that requires a plugin).
import { describe, expect, it } from "vitest";
import { requireSpecifiers } from "./closure.js";
import { liftAtom } from "./lift.js";

describe("requireSpecifiers (#2128)", () => {
  it("reads the top level's requires in order", () => {
    expect(
      requireSpecifiers(liftAtom('var a = require("./a");\nvar b = require("./b");\n')),
    ).toEqual(["./a", "./b"]);
  });

  it("reads a require inside a function the module makes, through its capture", () => {
    expect(
      requireSpecifiers(
        liftAtom(
          "(function () { 'use strict'; exports.ast = require('./ast'); exports.code = require('./code'); }());\n",
        ),
      ),
    ).toEqual(["./ast", "./code"]);
    expect(
      requireSpecifiers(
        liftAtom(
          'var _g = require("./g");\nexports.default = function (r) { return { inherits: require("plug"), g: _g }; };\n',
        ),
      ).sort(),
    ).toEqual(["./g", "plug"]);
  });

  it("not a call of a function's own parameter named require", () => {
    expect(requireSpecifiers(liftAtom('function f(require) { return require("no"); }\n'))).toEqual(
      [],
    );
  });
});
