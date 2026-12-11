// Recursion without end through direct calls of module functions (#1961): V8's RangeError, which a
// catch sees, on the main stack and on a generator's, and the program goes on.
function down(n) {
  return down(n + 1) + 1;
}
function ping(n) {
  return pong(n + 1) + 1;
}
function pong(n) {
  return ping(n * 1 + 1) + 1;
}
function caught(f) {
  try {
    f(0);
    return "none";
  } catch (e) {
    return [e instanceof RangeError, e.name, e.message];
  }
}
function* inGenerator() {
  yield caught(down);
  yield caught(ping);
}
console.log(JSON.stringify([caught(down), caught(ping), [...inGenerator()]]));
console.log(JSON.stringify([caught(down), "again"]));
