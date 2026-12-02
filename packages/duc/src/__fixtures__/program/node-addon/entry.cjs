// A program loading a native addon by its file's path (as the bindings package does): natively the
// addon linked into the program (nodeBootProgram's addons), its exports as process.dlopen gives them.
const path = require("node:path");
const addon = require(path.join(__dirname, "build", "Release", "fake_addon.node"));
let missing;
try {
  require(path.join(__dirname, "build", "Release", "other.node"));
} catch (e) {
  missing = e instanceof Error;
}
console.log(addon.hello("native"), addon.answer, missing);
