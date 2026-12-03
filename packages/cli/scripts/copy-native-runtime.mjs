#!/usr/bin/env node
/**
 * copy-native-runtime.mjs
 *
 * Copies the native runtime's sources (packages/duc/runtime) into this package as runtime/, so the
 * published CLI can run `yakcc build --native`. The lowering compiles runtime/yk.c with clang for
 * each build and finds it beside the bundle (`../runtime/yk.c` from dist/); without this copy the
 * command lowered the whole program and then failed at the last step.
 */
import { cp, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CLI_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(CLI_ROOT, "..", "duc", "runtime");
const dest = join(CLI_ROOT, "runtime");
await rm(dest, { recursive: true, force: true });
await cp(source, dest, { recursive: true });
process.stdout.write("[copy-native-runtime] copied runtime/\n");
