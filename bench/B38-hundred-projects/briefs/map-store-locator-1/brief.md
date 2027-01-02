# Location finder core logic (TypeScript)

Implement the pure logic behind a map-based location finder. Create `src/index.ts` and export the eight functions below from it (you may add other files under `src/`). Use only the TypeScript/JavaScript standard library. The code must run directly under Node's built-in TypeScript type stripping: use `.ts` extensions in relative imports, `import type` for type-only imports, and no `enum`, `namespace` or constructor parameter properties.

No function may modify its arguments. Functions that return places return the original place objects.

## Shared types (export them too)

```ts
type LatLng = { lat: number; lng: number };            // degrees
type Period = { day: number; open: number; close: number };
type Place = {
  id: string; name: string; address: string; category: string; tags: string[];
  lat: number; lng: number; rating?: number; hours?: Period[];
};
type Bounds = { south: number; west: number; north: number; east: number };
```

A **valid coordinate** has finite `lat` in [-90, 90] and finite `lng` in [-180, 180]. Places passed in are always valid.

## 1. `distanceKm(a: LatLng, b: LatLng): number`

Great-circle distance in kilometres on a sphere of radius 6371 km. The result is not rounded (accuracy within 0.001 km is enough). Throws `RangeError` if either argument is not a valid coordinate.

- `distanceKm({lat:0,lng:0}, {lat:0,lng:1})` → `111.1949…`
- `distanceKm({lat:0,lng:179.5}, {lat:0,lng:-179.5})` → `111.1949…` (the short way round)
- `distanceKm({lat:90,lng:0}, {lat:-90,lng:0})` → `20015.0868…`

## 2. `formatDistance(km: number): string`

Throws `RangeError` if `km` is negative or not finite. "Rounding" means to the nearest value, halves up.

1. Take metres (`km * 1000`) rounded to the nearest 10. If that is below 1000, return `"<metres> m"`.
2. Otherwise, if `km` rounded to one decimal is below 10, return it with exactly one decimal: `"<x.y> km"`.
3. Otherwise return `km` rounded to a whole number: `"<n> km"` (no thousands separators).

- `formatDistance(0.347)` → `"350 m"`
- `formatDistance(0)` → `"0 m"`
- `formatDistance(0.998)` → `"1.0 km"`
- `formatDistance(9.97)` → `"10 km"`
- `formatDistance(1234.4)` → `"1234 km"`

## 3. `searchPlaces(places: Place[], query: string): Place[]`

Text search. Matching ignores letter case and diacritics (`"cafe"` matches `"Café"`, and `"CAFÉ"` matches `"cafe"`). The query is split on runs of whitespace into terms; leading and trailing whitespace is ignored. A place matches when **every** term is a substring of at least one of its `name`, `address`, or one of its `tags`. Different terms may match different fields, but a single term cannot span two fields. A query with no terms matches every place. Input order is kept.

For places `A = {name:"Café Luna", address:"1 Main St", tags:["wifi"]}` and `B = {name:"Book Nook", address:"9 Luna Road", tags:["quiet"]}` (other fields omitted here):

- `searchPlaces([A,B], "luna")` → `[A, B]`
- `searchPlaces([A,B], "  CAFE  wifi ")` → `[A]`
- `searchPlaces([A,B], "lunawifi")` → `[]`

## 4. `filterPlaces(places: Place[], filters: Filters): Place[]`

```ts
type Filters = {
  categories?: string[]; tags?: string[]; minRating?: number;
  openAt?: { day: number; minute: number };
};
```

Returns, in input order, the places that pass **all** given filters. An omitted filter does not restrict anything.

- `categories`: the place's category is one of them. An empty array does not restrict.
- `tags`: the place has every one of them. An empty array does not restrict.
- Category and tag comparisons are exact (case-sensitive).
- `minRating`: the place has a rating `>= minRating`. Places without a rating fail, even when `minRating` is 0.
- `openAt`: the place is open at that moment. `day` is 0 (Sunday) to 6 (Saturday), `minute` is minutes after midnight, 0–1439. Places with no `hours` (missing or empty) fail.

Opening periods: `day` is the day the period starts, `open` is 0–1439, `close` is 0–1440. A period includes its opening minute and excludes its closing minute. If `close > open` it lies within that day. If `close <= open` it runs past midnight and ends at `close` on the following day (day 6 is followed by day 0); so `close == open` means 24 hours starting at `open`. A place is open if any of its periods covers the moment.

For `A = {category:"cafe", tags:["wifi","patio"], rating:4.5, hours:[{day:6,open:1200,close:120}]}` and `B = {category:"shop", tags:["wifi"]}`:

- `filterPlaces([A,B], {tags:["wifi"]})` → `[A, B]`
- `filterPlaces([A,B], {categories:["cafe","bar"], minRating:4.5})` → `[A]`
- `filterPlaces([A,B], {openAt:{day:0,minute:119}})` → `[A]`
- `filterPlaces([A,B], {openAt:{day:0,minute:120}})` → `[]`

## 5. `sortByDistance(places: Place[], origin: LatLng, options?: { maxDistanceKm?: number; limit?: number }): { place: Place; distanceKm: number }[]`

Pairs each place with its distance from `origin` (as in `distanceKm`) and sorts nearest first. Places at exactly equal distance are ordered by `name`, then by `id`, both compared by plain string code-unit order (so `"Z"` comes before `"a"`). `maxDistanceKm` keeps only places with distance `<=` it. `limit` then keeps at most that many of the nearest; 0 gives `[]`. Throws `RangeError` if `origin` is not a valid coordinate (even when `places` is empty), or if `limit` is given and is not a non-negative integer.

With `origin = {lat:0,lng:0}`, `P` at (lat 0, lng 2) and `Q` at (lat 0, lng 1):

- `sortByDistance([P,Q], origin)` → `[{place:Q, distanceKm:111.1949…}, {place:P, distanceKm:222.3899…}]`
- `sortByDistance([P,Q], origin, {maxDistanceKm:150})` → `[{place:Q, distanceKm:111.1949…}]`

## 6. `placesInBounds(places: Place[], bounds: Bounds): Place[]`

The places inside the map viewport, edges included, in input order. Latitude must be in [`south`, `north`]. If `west <= east`, longitude must be in [`west`, `east`]. If `west > east` the viewport crosses the antimeridian: longitude must be `>= west` or `<= east`.

With `P` at (0, 175), `Q` at (0, -175), `R` at (0, 0), given as (lat, lng):

- `placesInBounds([P,Q,R], {south:-10,west:170,north:10,east:-170})` → `[P, Q]`
- `placesInBounds([P,Q,R], {south:-10,west:-10,north:10,east:175})` → `[P, R]`

## 7. `boundsOf(places: Place[]): Bounds | null`

The box used to fit the map to results: minimum and maximum latitude and longitude of the places. No antimeridian handling. Returns `null` for an empty array.

- `boundsOf([])` → `null`
- places at (lat 10, lng -5) and (lat -3, lng 20) → `{south:-3, west:-5, north:10, east:20}`
- one place at (lat 1, lng 2) → `{south:1, west:2, north:1, east:2}`

## 8. `clusterPlaces(places: Place[], zoom: number, radiusPx: number): Cluster[]`

```ts
type Cluster = { lat: number; lng: number; count: number; ids: string[] };
```

Grid-based marker clustering in Web Mercator pixel space. At `zoom`, the world is a square of `W = 256 * 2^zoom` pixels:

- `x = (lng + 180) / 360 * W`
- `y = (0.5 - ln((1 + s) / (1 - s)) / (4π)) * W`, where `s = sin(latitude in radians)` and the latitude is first clamped to [-85.05112878, 85.05112878].

The grid has square cells of side `radiusPx` starting at pixel (0, 0); a point is in cell `(floor(x / radiusPx), floor(y / radiusPx))`. All places in the same cell form one cluster (a lone place is a cluster of count 1). Neighbouring cells are never merged.

A cluster's `lat` and `lng` are the arithmetic means of its members' original (unclamped) latitudes and longitudes. `ids` lists members in input order. Clusters are ordered by the position of their first member in the input. Throws `RangeError` if `zoom` is not an integer from 0 to 22, or `radiusPx` is not a finite number greater than 0.

With `a` at (lat 10, lng 10), `b` at (lat -40, lng -100), `c` at (lat 12, lng 20), where the letter is the id:

- `clusterPlaces([a,b,c], 0, 64)` → `[{lat:11,lng:15,count:2,ids:["a","c"]}, {lat:-40,lng:-100,count:1,ids:["b"]}]`
- `clusterPlaces([a,c], 10, 64)` → `[{lat:10,lng:10,count:1,ids:["a"]}, {lat:12,lng:20,count:1,ids:["c"]}]`
