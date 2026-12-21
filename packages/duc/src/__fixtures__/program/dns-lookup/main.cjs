// Name resolution (#2153 Step B): what a native program does with Node's dns, with a C library and
// without one. Each line is the operation's result or the error it threw.
const line = (name, f) => {
  try {
    console.log(name, String(f()));
  } catch (e) {
    console.log(name, "threw", e instanceof Error ? e.message : String(e));
  }
};
// biome-ignore lint/style/useNodejsImportProtocol: the bare name, as programs write it
line("require dns", () => typeof require("dns").lookup);
// biome-ignore lint/style/useNodejsImportProtocol: the bare name, as programs write it
line("require dns/promises", () => typeof require("dns/promises").lookup);
line("require node:dns", () => typeof require("node:dns").lookup);
