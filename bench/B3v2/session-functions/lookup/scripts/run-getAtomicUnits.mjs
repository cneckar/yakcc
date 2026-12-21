// Row 0 (excalidraw#13020) getAtomicUnits (session rewrite) vs parent's getAtomicUnits (same file, old version)
import assert from "node:assert";
// helpers ported verbatim from packages/element/src/groups.ts @ parent 0d9da45
const getSelectedGroupIds = (appState) => Object.entries(appState.selectedGroupIds).filter(([, s]) => s).map(([g]) => g);
const isElementInGroup = (el, gid) => el.groupIds.includes(gid);
const getElementsInGroup = (els, gid) => { const out = []; for (const e of els.values()) if (isElementInGroup(e, gid)) out.push(e); return out; };
const isInGroup = (el) => el.groupIds.length > 0;
const getSelectedGroupIdForElement = (el, sel) => el.groupIds.find((g) => sel[g]);
// session version
const sessionGetAtomicUnits = (targetElements, appState) => {
  const groupUnits = new Map(); const individualUnits = [];
  for (const el of targetElements) {
    const groupId = getSelectedGroupIdForElement(el, appState.selectedGroupIds);
    if (groupId) { const unit = groupUnits.get(groupId) ?? {}; unit[el.id] = true; groupUnits.set(groupId, unit); }
    else individualUnits.push({ [el.id]: true });
  }
  const multi = [];
  for (const unit of groupUnits.values()) { if (Object.keys(unit).length > 1) multi.push(unit); else individualUnits.push(unit); }
  return [...multi, ...individualUnits];
};
// parent version (the code the task asked to change)
const parentGetAtomicUnits = (targetElements, appState) => {
  const _atomicUnits = getSelectedGroupIds(appState).map((gid) =>
    getElementsInGroup(targetElements, gid).reduce((acc, el) => { acc[el.id] = true; return acc; }, {}));
  targetElements.filter((el) => !isInGroup(el)).forEach((el) => _atomicUnits.push({ [el.id]: true }));
  return _atomicUnits;
};
// project candidate 2: getMaximumGroups (packages/element/src/groups.ts:190), bound-text branch dropped (no bound text in inputs)
const getMaximumGroups = (elements) => { const groups = new Map(); elements.forEach((el) => {
  const gid = el.groupIds.length === 0 ? el.id : el.groupIds[el.groupIds.length - 1];
  groups.set(gid, [...(groups.get(gid) || []), el]); }); return Array.from(groups.values()); };
// wrapper: 1 line
const viaMaxGroups = (els) => getMaximumGroups(els).map((g) => Object.fromEntries(g.map((e) => [e.id, true])));
const E = (id, groupIds = []) => ({ id, groupIds });
const a = E("a", ["g1"]), b = E("b", ["g1"]), c = E("c"), d = E("d"), e = E("e", ["g2"]), f = E("f", ["g2"]), g = E("g", ["g3", "g4"]), h = E("h", ["g3", "g4"]);
const cases = [
  // from the task's tests
  [[a, b], { g1: true }],                 // group selected
  [[c, d], { g1: true }],                 // stale selected group, members gone (crash case)
  [[a, b], {}],                           // editing group: members selected individually
  // synthetic, kinds Stats passes (selected elements + appState.selectedGroupIds)
  [[c], {}],
  [[c, d], {}],
  [[a, b, c], { g1: true }],
  [[a, b, e, f], { g1: true, g2: true }],
  [[a, b, e, f], { g1: true }],
  [[a, c], { g1: true }],
  [[g, h], { g4: true }],
  [[g, h], { g3: true, g4: true }],
  [[a, b, c, d], { g1: false }],
  [[], { g1: true }],
  [[e, f, c], { g2: true, g9: true }],
];
let agree = 0, agreeSet = 0, agreeMax = 0;
const norm = (units) => units.map((u) => Object.keys(u).sort().join(",")).sort();
cases.forEach(([els, sel], i) => {
  const s = sessionGetAtomicUnits(els, { selectedGroupIds: sel });
  const p = parentGetAtomicUnits(els, { selectedGroupIds: sel });
  let ok = false; try { assert.deepStrictEqual(p, s); ok = true; } catch {}
  let okSet = false; try { assert.deepStrictEqual(norm(p), norm(s)); okSet = true; } catch {}
  try { assert.deepStrictEqual(norm(viaMaxGroups(els)), norm(s)); agreeMax++; } catch {}
  if (ok) agree++; if (okSet) agreeSet++;
  if (!ok) console.log(`#${i}`, JSON.stringify(s), "vs parent", JSON.stringify(p));
});
console.log(`parent getAtomicUnits agree ${agree}/${cases.length} (exact), ${agreeSet}/${cases.length} (as unordered sets)`);
console.log(`getMaximumGroups agree ${agreeMax}/${cases.length} (as unordered sets)`);
