# Core logic for a 3D product configurator

Implement the logic behind a browser-based 3D product configurator (a user rotates a model and changes its options). There is no UI or rendering here: only pure functions that take values and return values.

Create `src/index.ts` (TypeScript) and export the functions below from it. You may add other files under `src/`. Use only the language's standard library. The code must run under Node's built-in TypeScript type stripping: use `.ts` extensions in relative imports, `import type` for type-only imports, and no `enum`, `namespace` or constructor parameter properties.

No function may modify its arguments. Where an error is required, throw a `RangeError`. Floating-point results need only be accurate to within 1e-6.

## Data shapes

```ts
type Product = { basePrice: number; options: Option[] };
type Option  = { id: string; default: string; choices: Choice[] };
type Choice  = {
  id: string;
  price: number;                        // integer cents, may be negative
  requires?: Record<string, string[]>;  // option id -> acceptable choice ids
  parts?: Record<string, { visible?: boolean; color?: string }>;
};
type Selection = Record<string, string>; // option id -> choice id
```

You may assume a product is well formed: ids match `[a-z0-9-]+`, option ids are unique, each option has at least one choice with unique ids, `default` names one of them, and `requires` only refers to options listed **earlier** in `options`. `basePrice` is integer cents.

A choice is **allowed** under a selection if, for every entry in its `requires`, the selection has one of the listed choice ids for that option. A choice without `requires` is always allowed. An option absent from the selection satisfies no requirement.

The examples use this product:

```ts
const desk: Product = {
  basePrice: 20000,
  options: [
    { id: "top", default: "oak", choices: [
      { id: "oak",   price: 0,    parts: { tabletop: { color: "#C96" } } },
      { id: "glass", price: 5000, parts: { tabletop: { color: "#aaddee" } } },
    ]},
    { id: "legs", default: "wood", choices: [
      { id: "wood",  price: 0,    requires: { top: ["oak"] } },
      { id: "steel", price: 3000, parts: { legs: { color: "#888888" } } },
    ]},
    { id: "drawer", default: "none", choices: [
      { id: "none",  price: 0 },
      { id: "side",  price: 4500, requires: { top: ["oak"], legs: ["wood"] }, parts: { drawer: { visible: true } } },
    ]},
  ],
};
```

## 1. `resolveSelection(product: Product, requested: Selection): { selection: Selection; changed: string[] }`

Turns any requested selection into a valid one. Process options in product order, checking "allowed" against the choices already resolved for earlier options. For each option take the first of these that applies:

1. the requested choice, if it exists in that option and is allowed;
2. the option's default, if allowed;
3. the first allowed choice in list order.

If no choice is allowed, the option is left out of `selection` altogether.

`changed` lists, in product order, the ids of options for which `requested` had a value that is not the final one (including when the option was left out). Options not mentioned in `requested` are never listed. Keys in `requested` that are not option ids are ignored.

- `resolveSelection(desk, { top: "glass", legs: "wood" })` → `{ selection: { top: "glass", legs: "steel", drawer: "none" }, changed: ["legs"] }`
- `resolveSelection(desk, { drawer: "side" })` → `{ selection: { top: "oak", legs: "wood", drawer: "side" }, changed: [] }`

## 2. `getAvailability(product: Product, selection: Selection, optionId: string): { id: string; available: boolean; missing: string[] }[]`

Reports, for every choice of one option (in list order), whether it is allowed under `selection` exactly as given (do not resolve it first). `missing` lists the ids of the options whose requirement is not met, in product option order; it is empty when `available` is true. An unknown `optionId` is an error.

- `getAvailability(desk, { top: "glass", legs: "steel" }, "drawer")` → `[{ id: "none", available: true, missing: [] }, { id: "side", available: false, missing: ["top", "legs"] }]`
- `getAvailability(desk, { top: "oak" }, "legs")` → `[{ id: "wood", available: true, missing: [] }, { id: "steel", available: true, missing: [] }]`

## 3. `priceSelection(product: Product, selection: Selection, quantity: number): { unit: number; subtotal: number; discount: number; total: number }`

First resolve `selection` as in section 1. `unit` is `basePrice` plus the prices of the resolved choices, but never below 0. `subtotal` is `unit * quantity`. The discount rate is 0% for quantities 1–9, 5% for 10–49 and 10% for 50 or more, applied to the whole subtotal. `discount` is rounded to the nearest cent, halves up. `total` is `subtotal - discount`. A `quantity` that is not a positive integer is an error.

- `priceSelection(desk, { top: "glass", legs: "steel" }, 1)` → `{ unit: 28000, subtotal: 28000, discount: 0, total: 28000 }`
- `priceSelection(desk, { drawer: "side" }, 10)` → `{ unit: 24500, subtotal: 245000, discount: 12250, total: 232750 }`

## 4. `applyOrbit(state: Orbit, input: { dx?: number; dy?: number; wheel?: number }, limits: { minDistance: number; maxDistance: number }): Orbit`

`type Orbit = { yaw: number; pitch: number; distance: number }`, angles in degrees. Returns the new camera orbit after pointer input; missing input fields count as 0.

- `yaw` becomes `yaw - dx * 0.5`, wrapped into the range [0, 360).
- `pitch` becomes `pitch + dy * 0.5`, clamped to [-85, 85].
- `distance` becomes `distance * 1.1 ^ wheel` (positive `wheel` zooms out), then clamped to the limits. Clamping applies even when `wheel` is 0.

It is an error if `minDistance <= 0` or `minDistance > maxDistance`.

- `applyOrbit({ yaw: 10, pitch: 0, distance: 5 }, { dx: 40, dy: 20 }, { minDistance: 1, maxDistance: 10 })` → `{ yaw: 350, pitch: 10, distance: 5 }`
- `applyOrbit({ yaw: 0, pitch: 80, distance: 5 }, { dy: 100, wheel: 2 }, { minDistance: 1, maxDistance: 6 })` → `{ yaw: 0, pitch: 85, distance: 6 }`

## 5. `orbitToPosition(orbit: Orbit, target: [number, number, number]): [number, number, number]`

Converts an orbit to the camera's world position around `target`. The Y axis is up. With yaw 0 and pitch 0 the camera is on the +Z side of the target; yaw 90 puts it on the +X side; positive pitch raises it. The camera is always exactly `distance` from the target.

- `orbitToPosition({ yaw: 90, pitch: 0, distance: 2 }, [1, 1, 1])` → `[3, 1, 1]`
- `orbitToPosition({ yaw: 0, pitch: 30, distance: 10 }, [0, 0, 0])` → `[0, 5, 8.660254037844386]`

## 6. `fitCameraDistance(box: { min: [number, number, number]; max: [number, number, number] }, fovYDeg: number, aspect: number, margin?: number): number`

Returns the distance from the box centre at which a perspective camera sees the whole model. Use the box's bounding sphere (radius = half the box diagonal). `fovYDeg` is the vertical field of view; `aspect` is width / height. The horizontal field of view follows from the perspective projection (the tangent of the horizontal half-angle is the tangent of the vertical half-angle times `aspect`). The sphere must be tangent to (not cross) the edges of the narrower of the two fields of view. The radius is multiplied by `margin` (default 1). A box of zero size gives 0.

Errors: any `max` component below the matching `min`; `fovYDeg` not strictly between 0 and 180; `aspect <= 0`; `margin <= 0`.

- `fitCameraDistance({ min: [-1, -2, -2], max: [1, 2, 2] }, 60, 1)` → `6`
- `fitCameraDistance({ min: [0, 0, 0], max: [2, 4, 4] }, 90, 2, 1.5)` → `6.363961030678928`

## 7. Share codes

### `encodeSelection(product: Product, selection: Selection): string`

Produces `option:choice` pairs joined by `;`, in product option order, including only options whose selected choice exists in that option and differs from its default. Everything else is omitted; `requires` is not considered. With nothing to include, the result is `""`.

- `encodeSelection(desk, { legs: "steel", top: "glass", drawer: "none" })` → `"top:glass;legs:steel"`
- `encodeSelection(desk, { top: "oak", legs: "wood" })` → `""`

### `decodeSelection(product: Product, code: string): Selection`

Reads such a string, optionally preceded by a single `#`. Split on `;`. A segment is ignored if it is not exactly two parts separated by one `:`, or names an unknown option, or a choice that option does not have. If several valid segments name the same option, the last wins. Options not set by the code use their default. The result is then resolved as in section 1 and the resolved selection returned. Bad input never throws.

- `decodeSelection(desk, "#top:glass")` → `{ top: "glass", legs: "steel", drawer: "none" }`
- `decodeSelection(desk, "drawer:side;junk;top:marble")` → `{ top: "oak", legs: "wood", drawer: "side" }`

## 8. `buildScene(product: Product, baseParts: Record<string, Part>, selection: Selection): Record<string, Part>`

`type Part = { visible: boolean; color: string }`. Computes how each mesh part should be drawn. Resolve `selection` as in section 1, start from `baseParts`, then apply the `parts` patches of the resolved choices in product option order. A patch overrides only the properties it contains; later patches win. Patches naming a part that is not in `baseParts` are ignored.

Colours may be given as `#rgb` or `#rrggbb` in any letter case and are returned as lowercase `#rrggbb`. Any other colour string in `baseParts`, or in an applied patch for an existing part, is an error.

With `const base = { tabletop: { visible: true, color: "#FFF" }, legs: { visible: true, color: "#000000" }, drawer: { visible: false, color: "#123456" } }`:

- `buildScene(desk, base, {})` → `{ tabletop: { visible: true, color: "#cc9966" }, legs: { visible: true, color: "#000000" }, drawer: { visible: false, color: "#123456" } }`
- `buildScene(desk, base, { top: "glass" })` → `{ tabletop: { visible: true, color: "#aaddee" }, legs: { visible: true, color: "#888888" }, drawer: { visible: false, color: "#123456" } }`
