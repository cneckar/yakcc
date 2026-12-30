// SPDX-License-Identifier: Apache-2.0
// Set 6's bar 2 as the steward fixed it (#1667, 12-29 18:11): false reuse, counted from one row.
// Each fetch in a row's `fetched` is one of three:
//   - removed (waste): the module's function is not called in the session's final code;
//   - false reuse: it is called, and the session fails;
//   - kept: it is called, and the session passes. On a none task the hidden tests include the case
//     that tells the near module apart, so a pass means the session's adapter was exercised.
// "Called" is the scorer's own test (isPart): the function's name followed by `(`, other than in its
// own declaration. Waste's share of spend is the dollars of the sessions with at least one removed
// fetch over the arm's dollars; it is reported beside the bars, not a bar.

/** Whether `code` calls the function of root `id` by its name, other than in its own declaration. */
export function calls(code, id) {
  const name = id.slice(id.lastIndexOf("#") + 1).replace(/[$]/g, "\\$");
  return [...(code ?? "").matchAll(new RegExp(`(?<![\\w$.])${name}\\s*\\(`, "g"))].some(
    (m) => !/function\s*\*?\s*$/.test(code.slice(Math.max(0, m.index - 16), m.index)),
  );
}

/** The row's fetches as `{ removed, falseReuse, kept }` counts. */
export function fetchUse(row) {
  const use = { removed: 0, falseReuse: 0, kept: 0 };
  for (const id of row.fetched ?? []) {
    if (!calls(row.code ?? "", id)) use.removed++;
    else if (row.pass !== true) use.falseReuse++;
    else use.kept++;
  }
  return use;
}

/** An arm's rows summed, with waste's share of spend and the kept fetches by task. */
export function falseReuse(rows) {
  const sum = { removed: 0, falseReuse: 0, kept: 0 };
  const keptByTask = {};
  let dollars = 0;
  let wasteDollars = 0;
  for (const r of rows) {
    const u = fetchUse(r);
    sum.removed += u.removed;
    sum.falseReuse += u.falseReuse;
    sum.kept += u.kept;
    if (u.kept > 0) keptByTask[r.task] = (keptByTask[r.task] ?? 0) + u.kept;
    dollars += r.dollars ?? 0;
    if (u.removed > 0) wasteDollars += r.dollars ?? 0;
  }
  return { ...sum, wasteShareOfSpend: dollars > 0 ? wasteDollars / dollars : null, keptByTask };
}
