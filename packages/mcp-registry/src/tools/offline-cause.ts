// SPDX-License-Identifier: Apache-2.0
/**
 * Why the commons was not asked, or why the project's registry has nothing to search, in words the
 * agent can pass on (#1667 01-02 05:30). The owner's agent reported "airgapped, no module index":
 * `YAKCC_AIRGAP=1` was left in the shell from earlier testing, and nothing said so or how to undo
 * it. The environment is named when it is the cause, else the project file's mode, else the
 * command that seeds the registry.
 */
import { networkMode } from "@yakcc/contracts";

export function offlineCause(
  env: NodeJS.ProcessEnv = process.env,
  dir: string = process.cwd(),
): string {
  const project = networkMode(dir, {});
  if (env.YAKCC_AIRGAP === "1" || env.YAKCC_AIRGAPPED === "1") {
    const name = env.YAKCC_AIRGAP === "1" ? "YAKCC_AIRGAP" : "YAKCC_AIRGAPPED";
    return `${name}=1 is set in the environment yakcc's MCP server runs in, so nothing was fetched and the commons was not asked; the project itself is ${project} in .yakccrc.json. Unset ${name} where the agent is started, run \`yakcc init\` again to seed the registry if it is empty, and restart the agent`;
  }
  if (env.YAKCC_LOCAL === "1" && project === "global")
    return "YAKCC_LOCAL=1 is set in the environment yakcc's MCP server runs in, so the commons was not asked. Unset it where the agent is started, or run `yakcc init` to seed the project's registry with the starter pack";
  if (project === "airgapped")
    return "this project is airgapped in .yakccrc.json, so `yakcc init` fetched no starter pack and the commons was not asked. `yakcc init --global` peers with the commons and seeds the registry; `yakcc init --local` seeds it and sends nothing";
  if (project === "local")
    return "this project is local in .yakccrc.json, so the commons was not asked. `yakcc init` seeds the project's registry with the starter pack and keeps it local; `yakcc init --global` also peers with the commons";
  return "the project's registry has no starter pack. Run `yakcc init` to seed it";
}
