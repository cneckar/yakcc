// import.meta.resolve, as sqlite-vec's ECMAScript entry finds its loadable extension: Node's ESM
// resolution from the module's URL (a relative file, a package through its exports, a builtin).
const here = new URL(".", import.meta.url).href;
const rel = (u) =>
  u.startsWith(here) ? u.slice(here.length) : u.replace(/^.*\/node_modules\//, "…/");
let missing;
try {
  import.meta.resolve("no-such-package-anywhere");
} catch (e) {
  missing = e.code;
}
console.log(
  rel(import.meta.resolve("./entry.cjs")),
  rel(import.meta.resolve("fast-check")),
  import.meta.resolve("node:path"),
  missing,
  Object.keys(import.meta)
    .sort()
    .join(","),
);
