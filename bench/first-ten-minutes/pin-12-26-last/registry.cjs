// A one-package npm registry for the @yakcc scope: serves the packed CLI as @yakcc/cli@<version>.
// usage: node registry.cjs <tgz> <port-file>
const http = require("node:http"), fs = require("node:fs"), crypto = require("node:crypto");
const [tgz, portFile] = process.argv.slice(2);
const buf = fs.readFileSync(tgz);
const pkg = JSON.parse(require("node:child_process").execFileSync("tar", ["-xzOf", tgz, "package/package.json"]));
const shasum = crypto.createHash("sha1").update(buf).digest("hex");
const integrity = "sha512-" + crypto.createHash("sha512").update(buf).digest("base64");
const srv = http.createServer((req, res) => {
  const base = `http://127.0.0.1:${srv.address().port}`;
  const u = decodeURIComponent(req.url);
  if (u.endsWith(".tgz")) { res.writeHead(200, { "content-type": "application/octet-stream" }); return res.end(buf); }
  if (u.replace(/^\//, "") === pkg.name) {
    const v = { ...pkg, _id: `${pkg.name}@${pkg.version}`, dist: { tarball: `${base}/cli-${pkg.version}.tgz`, shasum, integrity } };
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ name: pkg.name, "dist-tags": { latest: pkg.version, alpha: pkg.version }, versions: { [pkg.version]: v } }));
  }
  res.writeHead(404); res.end("{}");
});
srv.listen(0, "127.0.0.1", () => fs.writeFileSync(portFile, String(srv.address().port)));
