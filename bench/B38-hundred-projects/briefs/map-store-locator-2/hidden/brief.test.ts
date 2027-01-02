import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseCoordinates, openStatus, filterByViewport, fitView, formatDistance,
  countFacets, encodeViewState, decodeViewState,
} from "../src/index.ts";

type View = { center: { lat: number; lng: number }; zoom: number } | null;

// Zoom exactly, center within the stated tolerance.
const view = (v: View, zoom: number, lat: number, lng: number) =>
  assert.ok(
    v !== null && v.zoom === zoom && Math.abs(v.center.lat - lat) < 1e-6 && Math.abs(v.center.lng - lng) < 1e-6,
    JSON.stringify(v),
  );

test("parseCoordinates", () => {
  assert.deepEqual(parseCoordinates("  40.5, -73.25 "), { lat: 40.5, lng: -73.25 });
  assert.deepEqual(parseCoordinates("+10 20"), { lat: 10, lng: 20 });
  assert.deepEqual(parseCoordinates("33.9s , 151.2E"), { lat: -33.9, lng: 151.2 });
  assert.deepStrictEqual(parseCoordinates("0S 0W"), { lat: 0, lng: 0 });
  assert.deepEqual(parseCoordinates("90,-180"), { lat: 90, lng: -180 });
  assert.deepEqual(["91, 0", "-33N 10E", "10E 20N", "10N 20", "1., 2", "1,,2"].map(parseCoordinates), [null, null, null, null, null, null]);
});

test("openStatus", () => {
  const s = [
    { day: 1, open: "09:00", close: "12:00" },
    { day: 1, open: "12:00", close: "17:00" },
    { day: 6, open: "22:00", close: "02:00" },
  ];
  assert.deepEqual(openStatus(s, 1, 540), { open: true, minutesUntilChange: 480 });
  assert.deepEqual(openStatus(s, 1, 1020), { open: false, minutesUntilChange: 7500 });
  assert.deepEqual(openStatus(s, 0, 60), { open: true, minutesUntilChange: 60 });
  assert.deepEqual(openStatus([], 3, 0), { open: false, minutesUntilChange: null });
  const always = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, open: "00:00", close: "24:00" }));
  assert.deepEqual(openStatus(always, 3, 100), { open: true, minutesUntilChange: null });
  assert.deepEqual(openStatus([{ day: 2, open: "08:00", close: "08:00" }], 3, 479), { open: true, minutesUntilChange: 1 });
  assert.throws(() => openStatus(s, 7, 0), RangeError);
  assert.throws(() => openStatus(s, 0, 1440), RangeError);
  assert.throws(() => openStatus([{ day: 0, open: "24:00", close: "02:00" }], 0, 0), RangeError);
  assert.throws(() => openStatus([{ day: 0, open: "9:00", close: "10:00" }], 0, 0), RangeError);
});

test("filterByViewport", () => {
  const p = [{ id: "a", lat: 0, lng: 175 }, { id: "b", lat: 10, lng: -175 }, { id: "c", lat: 0, lng: 0 }];
  const ids = (b: { south: number; west: number; north: number; east: number }) => filterByViewport(p, b).map((x) => x.id);
  assert.deepEqual(ids({ south: -10, north: 10, west: 170, east: -170 }), ["a", "b"]);
  assert.deepEqual(ids({ south: 0, north: 0, west: 0, east: 175 }), ["a", "c"]);
  assert.throws(() => filterByViewport(p, { south: 1, north: 0, west: 0, east: 1 }), RangeError);
});

test("fitView", () => {
  const o = { width: 532, height: 532, padding: 10, maxZoom: 15 };
  assert.equal(fitView([], o), null);
  view(fitView([{ lat: 45, lng: 7 }], o), 15, 45, 7);
  view(fitView([{ lat: 0, lng: 170 }, { lat: 0, lng: -170 }], o), 5, 0, -180);
  view(fitView([{ lat: 0, lng: 0 }, { lat: 60, lng: 0 }], o), 3, 35.264389682754654, 0);
  view(fitView([{ lat: 0, lng: -90 }, { lat: 0, lng: 90 }], o), 2, 0, 0);
  assert.equal(fitView([{ lat: 0, lng: -90 }, { lat: 0, lng: 90 }], { width: 100, height: 100, padding: 0, maxZoom: 5 })!.zoom, 0);
  assert.throws(() => fitView([], { ...o, padding: 266 }), RangeError);
});

test("formatDistance", () => {
  assert.deepEqual([0, 5, 994, 995].map((m) => formatDistance(m, "metric")), ["0 m", "10 m", "990 m", "1.0 km"]);
  assert.deepEqual([9949, 9950, 12500].map((m) => formatDistance(m, "metric")), ["9.9 km", "10 km", "13 km"]);
  assert.deepEqual([100, 305, 1609.344, 20000].map((m) => formatDistance(m, "imperial")), ["330 ft", "0.2 mi", "1.0 mi", "12 mi"]);
  assert.throws(() => formatDistance(-1, "metric"), RangeError);
  assert.throws(() => formatDistance(NaN, "imperial"), RangeError);
});

test("countFacets", () => {
  const p = [
    { id: "1", category: "cafe", tags: ["wifi", "wifi", "patio"] },
    { id: "2", category: "bar", tags: ["patio"] },
    { id: "3", category: "cafe", tags: [] },
  ];
  assert.deepEqual(countFacets(p, { categories: [], tags: [] }), { categories: { cafe: 2, bar: 1 }, tags: { wifi: 1, patio: 2 } });
  assert.deepEqual(countFacets(p, { categories: ["bar", "zoo"], tags: ["wifi"] }), {
    categories: { cafe: 1, bar: 0, zoo: 0 }, tags: { wifi: 0, patio: 0 },
  });
});

const d = { lat: 1, lng: 2, zoom: 3, q: "x", categories: ["d"] };

test("encodeViewState", () => {
  assert.equal(
    encodeViewState({ lat: 51.5, lng: -0.000001, zoom: 12, q: " fish & chips ", categories: ["pub", "a,b", "pub"] }),
    "lat=51.50000&lng=0.00000&z=12&q=fish%20%26%20chips&cat=a%2Cb,pub",
  );
  assert.equal(encodeViewState({ lat: 0, lng: 0, zoom: 0, q: "  ", categories: [] }), "lat=0.00000&lng=0.00000&z=0");
});

test("decodeViewState", () => {
  assert.deepEqual(decodeViewState("", d), d);
  assert.deepEqual(decodeViewState("?lat=10.5&lng=-20&z=22&q=+a%2Bb+&cat=b,a%2Cc,,b,%zz&other=1&z=4", d), {
    lat: 10.5, lng: -20, zoom: 22, q: "a+b", categories: ["a,c", "b"],
  });
  assert.deepEqual(decodeViewState("lat=91&lng=1e2&z=23&q=%E0%A4&lat=5", d), d);
  assert.deepEqual(decodeViewState("q=&cat", d), { ...d, q: "", categories: [] });
});
