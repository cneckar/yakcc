// The emitted atom, as the package computes it.
function double(n) {
  return n * 2;
}
function hourOf(n) {
  return new Date(Math.trunc(n) * 60000).getHours();
}
function grouped(n) {
  return Math.trunc(n).toLocaleString();
}
function upper(s) {
  return s.toLocaleUpperCase();
}
function stamped(n) {
  return n + (Date.now() % 1000);
}
export { double, hourOf, grouped, upper, stamped };
