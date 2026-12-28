// A package whose functions return and throw errors (P1's `invalid`, cneckar/yakcc#2793): what an
// error says is part of what the function computes.
class ParseError extends Error {}
/** An error that names its input, returned. */
function invalid(input) {
  return new RangeError(`Invalid ISO 8601 date: ${JSON.stringify(input)}`);
}
/** The input's length, or a thrown error that names it when the length is odd. */
function evenLength(input) {
  if (input.length % 2 === 1) throw new RangeError(`odd length: ${input.length}`);
  return input.length;
}
/** An error of the package's own class, returned. */
function parseFailure(input) {
  return new ParseError(`cannot parse ${JSON.stringify(input)}`);
}
/** Its length, or, when that is odd, a method it does not have: the engine raises the error. */
function callMissing(input) {
  if (input.length % 2 === 1) return input.missing();
  return input.length;
}
module.exports = { invalid, evenLength, parseFailure, callMissing };
