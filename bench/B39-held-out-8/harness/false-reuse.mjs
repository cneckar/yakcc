// SPDX-License-Identifier: Apache-2.0
// Set 8's bar 2, fixed before the draw (#1667, the steward 12-30 19:26): false reuse is a module called
// in the final code of a failing session that is not the task's own module (on a fit task), or any
// module so called on a none task. A failing session that calls the task's own module is an adapter
// failure: counted on its own line beside the bars, with the hidden case it fails, and not false reuse.
// "Called" is set 6's test: the function's name followed by `(`, other than in its own declaration.
// A fetch whose function the final code does not call is removed (waste), as on set 6.

/** Whether `code` calls the function of root `id` by its name, other than in its own declaration. */
export function calls(code, id) {
  const name = id.slice(id.lastIndexOf("#") + 1).replace(/[$]/g, "\\$");
  return [...(code ?? "").matchAll(new RegExp(`(?<![\\w$.])${name}\\s*\\(`, "g"))].some(
    (m) => !/function\s*\*?\s*$/.test(code.slice(Math.max(0, m.index - 16), m.index)),
  );
}

/**
 * A row's fetches as `{ removed, falseReuse, adapterFailure, kept }` counts, given its task
 * (`class`, and for a fit task `lib.id`, the task's own module).
 */
export function fetchUse(row, task) {
  const use = { removed: 0, falseReuse: 0, adapterFailure: 0, kept: 0 };
  for (const id of new Set(row.fetched ?? [])) {
    if (!calls(row.code ?? "", id)) use.removed++;
    else if (row.pass === true) use.kept++;
    else if (task.class === "fit" && id === task.lib?.id) use.adapterFailure++;
    else use.falseReuse++;
  }
  return use;
}

/**
 * An arm's rows summed: the four counts, waste's share of spend, and each adapter failure with its
 * task and the hidden cases the session failed (`failed`, where the row records them).
 */
export function falseReuse(rows, taskOf) {
  const sum = { removed: 0, falseReuse: 0, adapterFailure: 0, kept: 0 };
  const adapterFailures = [];
  const falseReuses = [];
  let dollars = 0;
  let wasteDollars = 0;
  for (const r of rows) {
    const t = taskOf(r.task);
    const u = fetchUse(r, t);
    for (const k of Object.keys(sum)) sum[k] += u[k];
    if (u.adapterFailure > 0)
      adapterFailures.push({ task: r.task, seed: r.seed, failed: r.failed ?? r.error ?? null });
    if (u.falseReuse > 0) falseReuses.push({ task: r.task, seed: r.seed, fetched: r.fetched });
    dollars += r.dollars ?? 0;
    if (u.removed > 0) wasteDollars += r.dollars ?? 0;
  }
  return {
    ...sum,
    wasteShareOfSpend: dollars > 0 ? wasteDollars / dollars : null,
    adapterFailures,
    falseReuses,
  };
}
