#!/usr/bin/env node
/**
 * copy-discovery-prompt.mjs
 *
 * Copies docs/system-prompts/yakcc-discovery.md into dist/ so the published package carries the
 * prompt that `yakcc init` copies into a project (#1653; src/lib/discovery-prompt.ts reads it).
 */
import { copyFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CLI_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(CLI_ROOT, "..", "..", "docs", "system-prompts", "yakcc-discovery.md");
await copyFile(source, join(CLI_ROOT, "dist", "yakcc-discovery.md"));
process.stdout.write("[copy-discovery-prompt] copied yakcc-discovery.md\n");
