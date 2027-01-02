export type Product = { id: string; name: string; description: string; category: string; price: number; stock: number };
export type CartLine = { productId: string; quantity: number };
export type Query = { text?: string; category?: string; minPrice?: number; maxPrice?: number; inStockOnly?: boolean; sort?: "price-asc" | "price-desc" | "name" };
export type Coupon = { type: "percent" | "fixed"; value: number; minSubtotal?: number };
export type Options = { shippingFee: number; freeShippingThreshold?: number; taxRateBps: number; coupon?: Coupon };
export type Form = { name: string; email: string; address: string; city: string; postalCode: string; country: string };

export function formatPrice(cents: number): string {
  if (!Number.isInteger(cents)) throw new Error("cents must be an integer");
  const a = Math.abs(cents);
  const dollars = String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${cents < 0 ? "-" : ""}$${dollars}.${String(a % 100).padStart(2, "0")}`;
}

const cmp = <T>(a: T, b: T) => (a < b ? -1 : a > b ? 1 : 0);

export function searchProducts(products: Product[], q: Query): Product[] {
  const words = (q.text ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const out = products.filter((p) =>
    words.every((w) => p.name.toLowerCase().includes(w) || p.description.toLowerCase().includes(w)) &&
    (q.category === undefined || p.category === q.category) &&
    (q.minPrice === undefined || p.price >= q.minPrice) &&
    (q.maxPrice === undefined || p.price <= q.maxPrice) &&
    (!q.inStockOnly || p.stock > 0));
  if (q.sort) {
    out.sort((a, b) => {
      const main = q.sort === "name" ? cmp(a.name.toLowerCase(), b.name.toLowerCase())
        : (a.price - b.price) * (q.sort === "price-desc" ? -1 : 1);
      return main || cmp(a.id, b.id);
    });
  }
  return out;
}

export function paginate<T>(items: T[], page: number, pageSize: number) {
  if (!Number.isInteger(pageSize) || pageSize < 1 || !Number.isInteger(page)) throw new Error("bad paging");
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const p = Math.min(Math.max(page, 1), totalPages);
  return { items: items.slice((p - 1) * pageSize, p * pageSize), page: p, pageSize, totalItems: items.length, totalPages };
}

function put(cart: CartLine[], id: string, quantity: number): CartLine[] {
  const line = { productId: id, quantity };
  return cart.some((l) => l.productId === id) ? cart.map((l) => (l.productId === id ? line : l)) : [...cart, line];
}

export function addToCart(cart: CartLine[], product: Product, quantity: number): CartLine[] {
  if (!Number.isInteger(quantity) || quantity < 1 || product.stock === 0) throw new Error("cannot add");
  const have = cart.find((l) => l.productId === product.id)?.quantity ?? 0;
  return put(cart, product.id, Math.min(have + quantity, product.stock));
}

export function setQuantity(cart: CartLine[], product: Product, quantity: number): CartLine[] {
  if (!Number.isInteger(quantity) || quantity < 0) throw new Error("bad quantity");
  if (quantity === 0) return cart.filter((l) => l.productId !== product.id);
  if (product.stock === 0) throw new Error("out of stock");
  return put(cart, product.id, Math.min(quantity, product.stock));
}

export function calculateTotals(cart: CartLine[], products: Product[], o: Options) {
  let subtotal = 0;
  for (const l of cart) {
    const p = products.find((x) => x.id === l.productId);
    if (!p) throw new Error("unknown product");
    subtotal += p.price * l.quantity;
  }
  let discount = 0;
  const c = o.coupon;
  if (c && subtotal >= (c.minSubtotal ?? 0)) {
    discount = c.type === "percent" ? Math.round((subtotal * c.value) / 100) : Math.min(c.value, subtotal);
  }
  const net = subtotal - discount;
  const free = cart.length === 0 || (o.freeShippingThreshold !== undefined && net >= o.freeShippingThreshold);
  const shipping = free ? 0 : o.shippingFee;
  const tax = Math.round((net * o.taxRateBps) / 10000);
  return { subtotal, discount, shipping, tax, total: net + shipping + tax };
}

export function validateCheckout(form: Form) {
  const errors: Record<string, "required" | "invalid"> = {};
  const v = {} as Form;
  for (const k of ["name", "email", "address", "city", "postalCode", "country"] as const) {
    v[k] = form[k].trim();
    if (!v[k]) errors[k] = "required";
  }
  if (v.email && !/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(v.email)) errors.email = "invalid";
  if (v.country && !/^(US|CA)$/i.test(v.country)) errors.country = "invalid";
  const country = v.country.toUpperCase();
  const postal = country === "US" ? /^\d{5}(-\d{4})?$/ : country === "CA" ? /^[a-z]\d[a-z] ?\d[a-z]\d$/i : null;
  if (v.postalCode && postal && !postal.test(v.postalCode)) errors.postalCode = "invalid";
  return { valid: Object.keys(errors).length === 0, errors };
}
