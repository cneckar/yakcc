// SPDX-License-Identifier: Apache-2.0
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { selfCommand } from "./self-command.js";

describe("selfCommand: how the printed commands name the CLI", () => {
  const project = join("/", "work", "app");
  it("is the pinned npx form when run from npx's cache, where no yakcc is on the PATH", () => {
    const npx = join("/", "home", "u", ".npm", "_npx", "ab12", "node_modules", ".bin", "yakcc");
    expect(selfCommand(npx, project, "1.2.3")).toBe("npx @yakcc/cli@1.2.3");
    expect(
      selfCommand(
        "C:\\Users\\u\\AppData\\Local\\npm-cache\\_npx\\ab12\\node_modules\\@yakcc\\cli\\dist\\bin.js",
        project,
        "1.2.3",
      ),
    ).toBe("npx @yakcc/cli@1.2.3");
  });
  it("is `npx yakcc` from the project's own install, and `yakcc` from a global one", () => {
    expect(selfCommand(join(project, "node_modules", ".bin", "yakcc"), project, "1.2.3")).toBe(
      "npx yakcc",
    );
    expect(
      selfCommand(
        join("/", "usr", "lib", "node_modules", "@yakcc", "cli", "dist", "bin.js"),
        project,
        "1.2.3",
      ),
    ).toBe("yakcc");
    expect(selfCommand(join("/", "usr", "local", "bin", "yakcc"), project, "1.2.3")).toBe("yakcc");
  });
});
