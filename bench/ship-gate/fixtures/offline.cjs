// SPDX-License-Identifier: Apache-2.0
// Preloaded (`node --require`, through NODE_OPTIONS) into every Node process of a gate step that
// must run with nothing reachable off this machine. Node's fetch does not read the proxy
// variables, so setting them proves nothing; this refuses every connection to a host that is not
// this machine, for fetch, net, http(s) and tls alike, as an unplugged network would.
const net = require("node:net");
const tls = require("node:tls");

const local = (h) => h === undefined || h === "127.0.0.1" || h === "localhost" || h === "::1";
const refuse = (h) => {
  const e = new Error(`offline: refused a connection to ${h}`);
  e.code = "ECONNREFUSED";
  return e;
};

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...a) {
  const o = typeof a[0] === "object" ? a[0] : { port: a[0], host: a[1] };
  if (o.path === undefined && !local(o.host)) {
    process.nextTick(() => this.destroy(refuse(o.host)));
    return this;
  }
  return connect.apply(this, a);
};
const hostOf = (a) =>
  typeof a[0] === "object"
    ? (a[0].host ?? a[0].servername)
    : typeof a[1] === "string"
      ? a[1]
      : undefined;
const guard = (orig) =>
  function (...a) {
    const h = hostOf(a);
    if (!local(h)) {
      const s = new net.Socket();
      process.nextTick(() => s.destroy(refuse(h)));
      return s;
    }
    return orig.apply(this, a);
  };
net.connect = net.createConnection = guard(net.createConnection);
tls.connect = guard(tls.connect);

const fetch = globalThis.fetch;
if (fetch)
  globalThis.fetch = (u, i) => {
    const h = new URL(typeof u === "string" ? u : (u.url ?? String(u))).hostname;
    return local(h)
      ? fetch(u, i)
      : Promise.reject(new TypeError("fetch failed", { cause: refuse(h) }));
  };
