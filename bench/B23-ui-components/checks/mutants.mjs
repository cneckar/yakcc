import { readFileSync, writeFileSync, mkdirSync, cpSync, rmSync, copyFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const BENCH = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const PROJ = process.env.B23_PROJECT ?? "/tmp/b23/proj"; // an installed copy of ../template
const M = [
  ["confirm-dialog", "ConfirmDialog", "trapTab(e, ref.current);", "", "no focus trap"],
  ["confirm-dialog", "ConfirmDialog", 'if (e.key === "Escape") {', 'if (e.key === "Esc") {', "Escape ignored"],
  ["combobox", "Combobox", "aria-activedescendant={open && active >= 0 ? optId(active) : undefined}", "", "no aria-activedescendant"],
  ["tabs", "Tabs", "ArrowRight: (i + 1) % n", "ArrowRight: Math.min(i + 1, n - 1)", "arrows don't wrap"],
  ["menu-button", "MenuButton", "const close = () => { setOpen(false); buttonRef.current?.focus(); };", "const close = () => { setOpen(false); };", "focus not returned"],
  ["slider", "Slider", "const clamp = (v: number) => Math.min(max, Math.max(min, v));", "const clamp = (v: number) => v;", "no clamping"],
  ["drawer", "Drawer", "restore.current?.focus();", "", "focus not restored"],
  ["tree-view", "TreeView", "else if (v.parent) moveTo(v.parent);", "", "ArrowLeft doesn't go to parent"],
  ["pagination", "Pagination", 'aria-current={n === page ? "page" : undefined}', "", "no aria-current"],
  ["sortable-table", "SortableTable", 'typeof x === "number" && typeof y === "number" ? x - y : ', "", "numbers sorted as strings"],
  ["multi-select-listbox", "MultiSelectListbox", "onChange(ordered(s));", "onChange([...s]);", "values not in option order"],
  ["switch", "Switch", "disabled={disabled}", "", "disabled ignored"],
  ["accordion", "Accordion", "hidden={!expanded}", "", "collapsed panel still shown"],
  ["star-rating", "StarRating", 'aria-label={`${n} ${n === 1 ? "star" : "stars"}`}', "aria-label={`${n}`}", "radios unnamed"],
  ["tooltip", "Tooltip", 'onKeyDown: (e: KeyboardEvent) => { p.onKeyDown?.(e); if (e.key === "Escape") setOpen(false); },', "", "Escape doesn't hide"],
  ["date-picker", "DatePicker", "const close = () => { setOpen(false); toggle.current?.focus(); };", "const close = () => { setOpen(false); };", "focus not returned"],
  ["number-input", "NumberInput", "disabled={max !== undefined && value >= max}", "", "Increase never disabled"],
  ["tag-input", "TagInput", "if (v && !tags.includes(v)) {", "if (v) {", "duplicates added"],
  ["multi-step-form", "MultiStepForm", "if (missing.length) return;", "", "no required validation"],
  ["file-drop-zone", "FileDropZone", "const out = multiple ? ok : ok.slice(0, 1);", "const out = ok;", "ignores multiple=false"],
  ["toast", "Toast", "const t = setTimeout(() => onDismiss(item.id), item.duration);", "const t = setTimeout(() => {}, item.duration);", "never auto-dismisses"],
];
for (const [id, name, from, to, what] of M) {
  rmSync(`${PROJ}/src/components`, { recursive: true, force: true });
  cpSync(`${BENCH}/checks/reference/components`, `${PROJ}/src/components`, { recursive: true });
  const file = `${PROJ}/src/components/${name === "Toast" ? "Toast" : name}.tsx`;
  const src = readFileSync(file, "utf8");
  if (!src.includes(from)) { console.log(`${id}: PATTERN NOT FOUND (${what})`); continue; }
  writeFileSync(file, src.replace(from, to));
  copyFileSync(`${BENCH}/checks/${id}.test.tsx`, `${PROJ}/checks/${id}.test.tsx`);
  const out = `${PROJ}/mut.json`;
  try { execFileSync("npx", ["vitest", "run", `checks/${id}.test.tsx`, "--no-file-parallelism", "--reporter=json", `--outputFile=${out}`], { cwd: PROJ, stdio: "pipe", timeout: 180000 }); } catch {}
  const r = JSON.parse(readFileSync(out, "utf8"));
  console.log(`${id} | ${what} | failing ${r.numTotalTests - r.numPassedTests}/${r.numTotalTests}`);
}
rmSync(`${PROJ}/src/components`, { recursive: true, force: true });
