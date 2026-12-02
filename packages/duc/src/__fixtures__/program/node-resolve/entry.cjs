// require.resolve, as sqlite-vec finds its loadable extension: Node's CommonJS resolution from the
// requiring module's file (a relative file, a package through its exports, a builtin; a missing
// module's MODULE_NOT_FOUND).
const path = require("node:path");
const rel = (p) => (path.isAbsolute(p) ? path.relative(__dirname, p) : p);
let missing;
try {
  require.resolve("no-such-package-anywhere/x.js");
} catch (e) {
  missing = `${e.code} ${e.message.split("\n")[0]}`;
}
console.log(
  rel(require.resolve("./entry.cjs")),
  rel(require.resolve("fast-check")),
  require.resolve("node:path"),
  missing,
);
