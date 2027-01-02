// @decision DEC-CLI-VITEST-CONFIG-002 — workspace-source aliases.
// Original -001 covered @yakcc/seeds; -002 extends to all workspace deps per
// #352 follow-up. See packages/registry/vitest.config.ts DEC-REGISTRY-VITEST-CONFIG-001
// for full rationale on @yakcc/contracts.
// DEC-CLI-HOOK-INTERCEPT-001: telemetry.js sub-path alias added for hook-intercept.ts
// which imports from @yakcc/hooks-base/telemetry.js. The sub-path alias must be
// listed BEFORE the bare @yakcc/hooks-base alias so vite resolves the longer path first.
import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@yakcc/contracts": resolve(__dirname, "../contracts/src/index.ts"),
      "@yakcc/registry": resolve(__dirname, "../registry/src/index.ts"),
      "@yakcc/ir": resolve(__dirname, "../ir/src/index.ts"),
      "@yakcc/compile": resolve(__dirname, "../compile/src/index.ts"),
      "@yakcc/seeds": resolve(__dirname, "../seeds/src/index.ts"),
      "@yakcc/shave": resolve(__dirname, "../shave/src/index.ts"),
      "@yakcc/federation": resolve(__dirname, "../federation/src/index.ts"),
      // Sub-path aliases BEFORE the bare package alias (vite resolves first match).
      "@yakcc/hooks-base/src/import-classifier.js": resolve(
        __dirname,
        "../hooks-base/src/import-classifier.ts",
      ),
      "@yakcc/hooks-base/telemetry.js": resolve(__dirname, "../hooks-base/src/telemetry.ts"),
      "@yakcc/hooks-base/atomize.js": resolve(__dirname, "../hooks-base/src/atomize.ts"),
      "@yakcc/hooks-base": resolve(__dirname, "../hooks-base/src/index.ts"),
      "@yakcc/hooks-claude-code": resolve(__dirname, "../hooks-claude-code/src/index.ts"),
      "@yakcc/variance": resolve(__dirname, "../variance/src/index.ts"),
    },
  },
  test: {
    // A `.props.ts` file holds property definitions; its `.props.test.ts` harness runs them.
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    pool: "forks",
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // A test never sends to the public commons: a global-mode command's sends go to a closed local
    // port and fail at once, as the ship gate's do. (On 2026-12-08 the tests a pull request selected
    // sent their atoms to registry.yakcc.com, which was busy, and each waited out its retries.) A
    // test of the default URL unsets this itself.
    // And `init` does not prove its hook commands by running `npx -y @yakcc/cli@<v>` against the
    // registry (YAKCC_HOOK_VERIFY): that is the ship gate's and the install smoke's, on the packed
    // build; init's tests inject the runner.
    // Nor whether another `yakcc` on this machine's PATH is a different version (YAKCC_PATH_CHECK,
    // path-yakcc.test.ts tests it with a PATH of its own).
    env: {
      YAKCC_COMMONS_URL: "http://127.0.0.1:9",
      YAKCC_HOOK_VERIFY: "off",
      YAKCC_PATH_CHECK: "off",
    },
  },
});
