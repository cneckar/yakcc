// SPDX-License-Identifier: Apache-2.0
/**
 * Node's SHA-256 for canonicalization's structural signatures (#1652): the same digest as the
 * TypeScript one canonical.ts keeps for a native build (#1370), in native code. Imported by the
 * package's Node entry (index.ts) for its effect; useSha256Hex checks the digests agree.
 */
import { createHash } from "node:crypto";
import { useSha256Hex } from "./canonical.js";

useSha256Hex((text) => createHash("sha256").update(text, "utf8").digest("hex"));
