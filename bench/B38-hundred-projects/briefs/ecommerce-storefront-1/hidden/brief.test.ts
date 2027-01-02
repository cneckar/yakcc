import { test } from "node:test";
import assert from "node:assert/strict";
import { formatPrice, searchProducts, paginate, addToCart, setQuantity, calculateTotals, validateCheckout } from "../src/index.ts";

const mk = (id: string, name: string, description: string, category: string, price: number, stock: number) =>
  ({ id, name, description, category, price, stock });
const a = mk("a", "Red Mug", "Ceramic cup", "kitchen", 1200, 5);
const b = mk("b", "Blue Shirt", "Soft cotton", "apparel", 2500, 0);
const c = mk("c", "apron", "Red cotton apron", "kitchen", 1200, 2);
const products = [a, b, c];
const ids = (q: Parameters<typeof searchProducts>[1], list = products) => searchProducts(list, q).map((p) => p.id);
const line = (productId: string, quantity: number) => ({ productId, quantity });

test("formatPrice", () => {
  assert.equal(formatPrice(123456), "$1,234.56");
  assert.equal(formatPrice(-5), "-$0.05");
  assert.throws(() => formatPrice(1.5), Error);
});

test("search filters", () => {
  assert.deepEqual(ids({ text: "  RED   cotton " }), ["c"]);
  assert.deepEqual(ids({ text: "mug ceramic" }), ["a"]);
  assert.deepEqual(ids({ category: "Kitchen" }), []);
  assert.deepEqual(ids({ minPrice: 1200, maxPrice: 1200, text: "   " }), ["a", "c"]);
  assert.deepEqual(ids({ inStockOnly: true }), ["a", "c"]);
});

test("search sorting", () => {
  const rev = [c, b, a];
  assert.deepEqual(ids({ sort: "price-desc" }, rev), ["b", "a", "c"]);
  assert.deepEqual(ids({ sort: "price-asc" }, rev), ["a", "c", "b"]);
  assert.deepEqual(ids({ sort: "name" }), ["c", "b", "a"]);
  assert.deepEqual(rev.map((p) => p.id), ["c", "b", "a"]);
});

test("paginate", () => {
  assert.deepEqual(paginate([1, 2, 3, 4, 5], 9, 2), { items: [5], page: 3, pageSize: 2, totalItems: 5, totalPages: 3 });
  assert.deepEqual(paginate([], 0, 10), { items: [], page: 1, pageSize: 10, totalItems: 0, totalPages: 1 });
  assert.throws(() => paginate([1], 1, 0), Error);
  assert.throws(() => paginate([1], 1.5, 2), Error);
});

test("addToCart", () => {
  const cart = [line("a", 4), line("c", 1)];
  assert.deepEqual(addToCart(cart, a, 3), [line("a", 5), line("c", 1)]);
  assert.deepEqual(cart, [line("a", 4), line("c", 1)]);
  assert.deepEqual(addToCart([line("c", 1)], a, 2), [line("c", 1), line("a", 2)]);
  assert.throws(() => addToCart([], a, 0), Error);
  assert.throws(() => addToCart([], b, 1), Error);
});

test("setQuantity", () => {
  const cart = [line("a", 4), line("c", 1)];
  assert.deepEqual(setQuantity(cart, a, 1), [line("a", 1), line("c", 1)]);
  assert.deepEqual(setQuantity(cart, a, 0), [line("c", 1)]);
  assert.deepEqual(setQuantity([], a, 8), [line("a", 5)]);
  assert.deepEqual(setQuantity([line("b", 1)], b, 0), []);
  assert.throws(() => setQuantity([], b, 1), Error);
  assert.throws(() => setQuantity([], a, -1), Error);
});

test("calculateTotals", () => {
  const base = { shippingFee: 599, freeShippingThreshold: 5000, taxRateBps: 825 };
  assert.deepEqual(calculateTotals([line("a", 2), line("b", 1)], products, { ...base, coupon: { type: "percent", value: 10 } }),
    { subtotal: 4900, discount: 490, shipping: 599, tax: 364, total: 5373 });
  // minimum subtotal and free shipping threshold both met exactly
  assert.deepEqual(calculateTotals([line("a", 1)], products, { shippingFee: 599, freeShippingThreshold: 1000, taxRateBps: 0, coupon: { type: "fixed", value: 200, minSubtotal: 1200 } }),
    { subtotal: 1200, discount: 200, shipping: 0, tax: 0, total: 1000 });
  assert.deepEqual(calculateTotals([line("a", 1)], products, { shippingFee: 500, taxRateBps: 0, coupon: { type: "fixed", value: 9999 } }),
    { subtotal: 1200, discount: 1200, shipping: 500, tax: 0, total: 500 });
  assert.deepEqual(calculateTotals([line("a", 1)], products, { shippingFee: 500, taxRateBps: 0, coupon: { type: "percent", value: 50, minSubtotal: 1201 } }),
    { subtotal: 1200, discount: 0, shipping: 500, tax: 0, total: 1700 });
  // 1% of 1250 is 12.5; 1% of the remaining 1237 is 12.37
  const d = mk("d", "D", "", "x", 1250, 0);
  assert.deepEqual(calculateTotals([line("d", 1)], [d], { shippingFee: 0, taxRateBps: 100, coupon: { type: "percent", value: 1 } }),
    { subtotal: 1250, discount: 13, shipping: 0, tax: 12, total: 1249 });
  // tax of exactly half a cent rounds up
  assert.equal(calculateTotals([line("d", 1)], [d], { shippingFee: 0, taxRateBps: 100 }).tax, 13);
  assert.deepEqual(calculateTotals([], products, base), { subtotal: 0, discount: 0, shipping: 0, tax: 0, total: 0 });
  assert.throws(() => calculateTotals([line("zz", 1)], products, base), Error);
});

test("validateCheckout", () => {
  const ok = { name: "Ann", email: "ann@example.com", address: "1 Main St", city: "Springfield", postalCode: " 12345-6789 ", country: "us" };
  assert.deepEqual(validateCheckout(ok), { valid: true, errors: {} });
  assert.deepEqual(validateCheckout({ ...ok, name: "  ", email: "ann@example", postalCode: "12345", country: "CA" }),
    { valid: false, errors: { name: "required", email: "invalid", postalCode: "invalid" } });
  assert.deepEqual(validateCheckout({ ...ok, postalCode: "k1a 0b1", country: "ca" }), { valid: true, errors: {} });
  assert.deepEqual(validateCheckout({ ...ok, email: "a@b..com", country: "FR", postalCode: "???" }).errors, { email: "invalid", country: "invalid" });
  assert.deepEqual(validateCheckout({ ...ok, email: "a@@b.com", address: "", city: "", postalCode: "", country: "" }).errors,
    { email: "invalid", address: "required", city: "required", postalCode: "required", country: "required" });
});
