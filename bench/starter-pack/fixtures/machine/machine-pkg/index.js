// Functions whose answers depend on the machine, and one whose answer does not (machine.test.mjs).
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
module.exports = { double, hourOf, grouped, upper, stamped };
