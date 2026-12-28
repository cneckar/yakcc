// SPDX-License-Identifier: Apache-2.0
/**
 * What the published CLI gives `@xenova/transformers` in place of `sharp` (the steward, #1667
 * 12-28 06:45). transformers imports `sharp` for its image pipelines, which yakcc never runs: it
 * embeds text. Only its image module reads it, and at load it requires a value that is set, so this
 * is a function. sharp 0.32's install script downloads its binaries from GitHub, and where that is
 * blocked (a proxy, a firewall) `npm install` of the CLI failed whole. The CLI bundles transformers
 * with this module in sharp's place (tsup.config.ts), so npm never installs sharp.
 *
 * Anything that does ask it for an image is refused, by name, rather than given a guess.
 */
export class ImageProcessingUnavailableError extends Error {
  override name = "ImageProcessingUnavailableError";
}

export default function sharp(): never {
  throw new ImageProcessingUnavailableError(
    "yakcc's CLI does not include sharp: transformers' image processing is not available in it, only text embedding",
  );
}
