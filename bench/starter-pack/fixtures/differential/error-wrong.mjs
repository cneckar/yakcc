// An emit whose errors are of the package's kinds but say something else.
class ParseError extends Error {}
export function evenLength(input) {
  if (input.length % 2 === 1) throw new RangeError("odd length");
  return input.length;
}
export function parseFailure(input) {
  return new ParseError("cannot parse");
}
// An error of the engine's kind whose message the function chose.
export function callMissing(input) {
  if (input.length % 2 === 1) throw new TypeError("no method");
  return input.length;
}
