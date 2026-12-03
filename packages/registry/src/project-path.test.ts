// SPDX-License-Identifier: Apache-2.0
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findProjectRoot, projectRegistryPath } from "./project-path.js";

describe("projectRegistryPath (#1653)", () => {
  const project = (rc?: object): string => {
    const root = mkdtempSync(join(tmpdir(), "yakcc-project-"));
    if (rc !== undefined) writeFileSync(join(root, ".yakccrc.json"), JSON.stringify(rc));
    return root;
  };

  it("is .yakcc/registry.sqlite in the working directory when there is no rc file", () => {
    const root = project();
    expect(projectRegistryPath(root, {})).toBe(join(root, ".yakcc", "registry.sqlite"));
  });

  it("honors registry.path in .yakccrc.json, relative to the file", () => {
    const root = project({ version: 1, registry: { path: "data/reg.sqlite" } });
    expect(projectRegistryPath(root, {})).toBe(join(root, "data", "reg.sqlite"));
  });

  it("finds the rc file from a subdirectory", () => {
    const root = project({ version: 1, registry: { path: "data/reg.sqlite" } });
    const sub = join(root, "src", "deep");
    mkdirSync(sub, { recursive: true });
    expect(findProjectRoot(sub)).toBe(root);
    expect(projectRegistryPath(sub, {})).toBe(join(root, "data", "reg.sqlite"));
  });

  it("defaults beside the rc file when it names no path", () => {
    const root = project({ version: 1 });
    const sub = join(root, "src");
    mkdirSync(sub);
    expect(projectRegistryPath(sub, {})).toBe(join(root, ".yakcc", "registry.sqlite"));
  });

  it("puts YAKCC_REGISTRY_PATH first", () => {
    const root = project({ version: 1, registry: { path: "data/reg.sqlite" } });
    expect(projectRegistryPath(root, { YAKCC_REGISTRY_PATH: "/x/y.sqlite" })).toBe("/x/y.sqlite");
  });
});
