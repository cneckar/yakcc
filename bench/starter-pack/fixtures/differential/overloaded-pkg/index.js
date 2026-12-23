// A string in, a string out; bytes in, bytes out.
exports.convert = (x) => (typeof x === "string" ? x.toUpperCase() : Uint8Array.from(x).reverse());
// Declared to give a string for a string, but gives its length.
exports.measure = (x) => (typeof x === "string" ? x.length : Uint8Array.from(x).reverse());
