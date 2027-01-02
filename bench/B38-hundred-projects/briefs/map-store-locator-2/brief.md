# Core logic for a map-based location finder

Create `src/index.ts` and export the eight functions below from it. Use TypeScript and only the standard library (other files under `src/` are allowed). Everything is pure logic: values in, values out. Do not mutate arguments.

Shared shape: `LatLng = { lat: number; lng: number }`, in degrees.

## 1. `parseCoordinates(input: string): LatLng | null`

Recognises a search box entry that is a coordinate pair, latitude first. Leading and trailing whitespace is ignored. A *number* is one or more digits, optionally followed by `.` and one or more digits. The two parts are separated either by one comma with optional whitespace around it, or by whitespace only. Exactly two forms are accepted:

- **Signed:** each part is a number with an optional leading `+` or `-`.
- **Hemisphere:** each part is an unsigned number immediately followed by a letter (either case): `N` or `S` on the first, `E` or `W` on the second. `S` and `W` make the value negative.

Anything else returns `null` (including mixed forms), as does a latitude outside [-90, 90] or a longitude outside [-180, 180] (limits included). A zero result is always `0`, never `-0`.

- `parseCoordinates("  40.5, -73.25 ")` → `{ lat: 40.5, lng: -73.25 }`
- `parseCoordinates("33.9s 151.2E")` → `{ lat: -33.9, lng: 151.2 }`
- `parseCoordinates("10N 20")` → `null`

## 2. `openStatus(schedule, day, minute): { open: boolean; minutesUntilChange: number | null }`

`schedule` is an array of `{ day: number; open: string; close: string }`. `day` is 0–6 (0 = Sunday, 6 = Saturday). `open` is `"HH:MM"` (two digits each, `00:00`–`23:59`). `close` has the same format and may also be `"24:00"`. The arguments `day` (0–6) and `minute` (0–1439, minutes after midnight) give the moment being asked about.

A period includes its opening minute and excludes its closing minute. If `close` is equal to or earlier than `open`, the period runs into the next day (equal times mean 24 hours). Saturday runs into Sunday. The place is open if any period covers the moment; periods may overlap or touch.

`minutesUntilChange` is the smallest positive number of minutes after which `open` would have the other value, treating the week as repeating. Touching or overlapping periods therefore do not count as a change. It is `null` if the status never changes (always closed or always open).

Throw `RangeError` if the `day` or `minute` argument is not an integer in range, or if **any** entry has an invalid `day`, `open` or `close`.

With `s = [{day:1,open:"09:00",close:"12:00"}, {day:1,open:"12:00",close:"17:00"}, {day:6,open:"22:00",close:"02:00"}]`:

- `openStatus(s, 1, 540)` → `{ open: true, minutesUntilChange: 480 }`
- `openStatus(s, 0, 60)` → `{ open: true, minutesUntilChange: 60 }`
- `openStatus([], 3, 0)` → `{ open: false, minutesUntilChange: null }`

## 3. `filterByViewport(places, bounds)`

`places` is an array of objects that have at least `lat` and `lng`. `bounds` is `{ south, west, north, east }`. Return a new array of the places inside the bounds, in their original order, with all edges included. If `west > east`, the viewport crosses the antimeridian: longitudes `>= west` or `<= east` are inside. Longitudes are compared as plain numbers (no special equivalence of -180 and 180). Throw `RangeError` if `south > north`.

- `filterByViewport([{lat:0,lng:175},{lat:0,lng:0}], {south:-10,north:10,west:170,east:-170})` → `[{lat:0,lng:175}]`
- `filterByViewport([{lat:0,lng:175},{lat:0,lng:0}], {south:0,north:0,west:0,east:10})` → `[{lat:0,lng:0}]`

## 4. `fitView(points: LatLng[], options): { center: LatLng; zoom: number } | null`

Chooses the map view that shows all points. `options` is `{ width, height, padding, maxZoom }`: pixel sizes, with `padding` applied on every side, and `maxZoom` a non-negative integer. First, throw `RangeError` if `width - 2*padding` or `height - 2*padding` is not positive (even when there are no points). Then return `null` for no points. Latitudes are within [-85, 85].

Use Web Mercator. In world units from 0 to 1, `x = (lng + 180) / 360` and `y = 0.5 - ln((1 + sin φ) / (1 - sin φ)) / (4π)`, where φ is the latitude in radians. At zoom `z` the world is `256 * 2^z` pixels on each side.

- **Longitude:** use the shortest eastward arc (west end to east end) that contains every point's longitude; it may cross the antimeridian. If two arcs are equally short, use one that does not cross it. The center longitude is the middle of that arc, normalised to [-180, 180).
- **Latitude:** the center latitude is the latitude whose `y` is midway between the smallest and largest `y` of the points.
- **Zoom:** the largest integer from 0 to `maxZoom` at which both the arc's width and the `y` extent, in pixels, are no larger than the padded area. If none fits, use 0.

Center values are compared with a tolerance of 1e-6; do not round them.

With `o = { width: 532, height: 532, padding: 10, maxZoom: 15 }`:

- `fitView([{lat:0,lng:170},{lat:0,lng:-170}], o)` → `{ center: { lat: 0, lng: -180 }, zoom: 5 }`
- `fitView([{lat:0,lng:0},{lat:60,lng:0}], o)` → `{ center: { lat: 35.264390, lng: 0 }, zoom: 3 }`

## 5. `formatDistance(meters: number, units: "metric" | "imperial"): string`

Throw `RangeError` if `meters` is negative or not finite. All rounding is to nearest, with halves going up.

1. Convert to the small unit (metres, or feet where 1 ft = 0.3048 m) and round to the nearest 10. If the result is below 1000, return it as `"N m"` or `"N ft"`.
2. Otherwise convert the **original** distance to the large unit (km, or miles where 1 mi = 1609.344 m). Round it to one decimal. If that is below 10, show exactly one decimal (`"1.0 km"`). Otherwise show the unrounded large-unit value rounded to a whole number (`"13 km"`). Miles use the suffix `mi`.

- `formatDistance(994, "metric")` → `"990 m"`
- `formatDistance(995, "metric")` → `"1.0 km"`
- `formatDistance(100, "imperial")` → `"330 ft"`
- `formatDistance(20000, "imperial")` → `"12 mi"`

## 6. `countFacets(places, selection): { categories: Record<string, number>; tags: Record<string, number> }`

Computes the numbers shown next to filter checkboxes. Each place is `{ id: string; category: string; tags: string[] }`; `selection` is `{ categories: string[]; tags: string[] }`. A place matches the category selection if the selection is empty or contains its category. It matches the tag selection if it has **all** selected tags.

- `categories[c]`: number of places of category `c` that match the tag selection (the category selection is ignored).
- `tags[t]`: number of places having tag `t` that match both selections. A tag repeated on one place counts once.

Each record has a key for every category (or tag) that appears on any place or in the selection, including those whose count is 0. Names are ordinary words (never names such as `__proto__` or `constructor`).

With `p = [{id:"1",category:"cafe",tags:["wifi","patio"]}, {id:"2",category:"bar",tags:["patio"]}]`:

- `countFacets(p, {categories:[],tags:[]})` → `{ categories: { cafe: 1, bar: 1 }, tags: { wifi: 1, patio: 2 } }`
- `countFacets(p, {categories:["bar"],tags:["wifi"]})` → `{ categories: { cafe: 1, bar: 0 }, tags: { wifi: 0, patio: 0 } }`

## 7. `encodeViewState(state): string`

`state` is `{ lat: number; lng: number; zoom: number; q: string; categories: string[] }` with valid numbers. Produce a query string without a leading `?`, with parameters in this order, joined by `&`:

- `lat` and `lng`: exactly five decimals. A value that rounds to zero is written `0.00000`, without a minus sign.
- `z`: the zoom (an integer).
- `q`: the trimmed search text, encoded as by `encodeURIComponent`; omitted if empty after trimming.
- `cat`: the categories (non-empty strings) with duplicates removed, sorted by default string order, each encoded with `encodeURIComponent` and joined with literal commas; omitted if there are none.

Examples:

- `encodeViewState({lat:51.5,lng:-0.000001,zoom:12,q:" fish & chips ",categories:["pub","a,b","pub"]})` → `"lat=51.50000&lng=0.00000&z=12&q=fish%20%26%20chips&cat=a%2Cb,pub"`
- `encodeViewState({lat:0,lng:0,zoom:0,q:"  ",categories:[]})` → `"lat=0.00000&lng=0.00000&z=0"`

## 8. `decodeViewState(query: string, defaults): state`

Reads a query string (a leading `?` is optional) into a state of the shape above. It never throws. Parameters are split on `&`, and each name from its value at the first `=`; with no `=` the value is empty. Names are matched literally, unknown names are ignored, and only the **first** occurrence of a name counts, even if it is invalid. Each field falls back to `defaults` independently when its parameter is missing or invalid.

- `lat`, `lng`: optional `-`, digits, optionally `.` and digits; within [-90, 90] and [-180, 180].
- `z` → `zoom`: digits only, 0 to 22.
- `q`: turn each `+` into a space, then percent-decode, then trim. Malformed encoding is invalid. An empty value is valid and gives `""`.
- `cat` → `categories`: split the raw value on `,`, then decode each piece as for `q` (without trimming). Drop empty and malformed pieces, remove duplicates and sort. A present `cat` is always valid, possibly giving `[]`.

With `d = {lat:1,lng:2,zoom:3,q:"x",categories:["d"]}`:

- `decodeViewState("?lat=10.5&z=23&q=a%2Bb&cat=b,a,,b", d)` → `{lat:10.5,lng:2,zoom:3,q:"a+b",categories:["a","b"]}`
- `decodeViewState("q=&cat", d)` → `{lat:1,lng:2,zoom:3,q:"",categories:[]}`
