// SPDX-License-Identifier: MIT
// Whether a registry module does a B14 task's job (#1854): the task's reference glue, calling the
// module in place of the target, passes the task's held-out test (B14's scorer).
import { scoreSolution } from "../../B14-module-reuse/harness/lib.mjs";

/** `id` is a module id: `<pkg>@<version>/<sourceFile>#<name>`. */
export function doesJob(task, id) {
  const m = /^(.*?@[\d.]+)\/(.*)#(.*)$/.exec(id);
  if (!m) return { pass: false, error: `unparsed id ${id}` };
  const [, pkg, sourceFile, name] = m;
  const glue = task.referenceGlue.replaceAll(`lib.${task.lib.name}`, `lib.${name}`);
  return scoreSolution(task, glue, {
    file: `${pkg.replace(/@(?=[\d.]+$)/, "-")}/${sourceFile}`,
    name,
  });
}
