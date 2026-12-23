export const convert = (x) =>
  typeof x === "string" ? x.toUpperCase() : Uint8Array.from(x).reverse();
