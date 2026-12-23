export const measure = (x) => (typeof x === "string" ? x.length : Uint8Array.from(x).reverse());
