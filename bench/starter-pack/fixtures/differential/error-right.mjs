// An emit that returns and throws the errors the package does.
class ParseError extends Error {}
export function invalid(input) {
  return new RangeError(`Invalid ISO 8601 date: ${JSON.stringify(input)}`);
}
export function evenLength(input) {
  if (input.length % 2 === 1) throw new RangeError(`odd length: ${input.length}`);
  return input.length;
}
export function parseFailure(input) {
  return new ParseError(`cannot parse ${JSON.stringify(input)}`);
}
// The same call written another way: the engine's message quotes another expression.
export function callMissing(input) {
  if (input.length % 2 === 1) {
    const m = input.missing;
    return m.call(input);
  }
  return input.length;
}
