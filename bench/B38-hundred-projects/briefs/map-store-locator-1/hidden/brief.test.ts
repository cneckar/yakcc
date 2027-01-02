import { test } from "node:test";
import assert from "node:assert/strict";
import {
  distanceKm, formatDistance, searchPlaces, filterPlaces, sortByDistance,
  placesInBounds, boundsOf, clusterPlaces,
} from "../src/index.ts";

const mk = (id: string, lat = 0, lng = 0, extra: object = {}) =>
  ({ id, name: id, address: "", category: "x", tags: [] as string[], lat, lng, ...extra });
const ids = (ps: { id: string }[]) => ps.map((p) => p.id);
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.001, `${a} != ${b}`);
const o = { lat: 0, lng: 0 };

test("distanceKm values", () => {
  near(distanceKm(o, { lat: 0, lng: 1 }), 111.194927);
  near(distanceKm({ lat: 0, lng: 179.5 }, { lat: 0, lng: -179.5 }), 111.194927);
  near(distanceKm({ lat: 90, lng: 0 }, { lat: -90, lng: 0 }), 20015.086796);
});

test("distanceKm invalid input", () => {
  assert.throws(() => distanceKm({ lat: 91, lng: 0 }, o), RangeError);
  assert.throws(() => distanceKm(o, { lat: 0, lng: NaN }), RangeError);
});

test("formatDistance", () => {
  assert.equal(formatDistance(0.347), "350 m");
  assert.equal(formatDistance(0), "0 m");
  assert.equal(formatDistance(0.998), "1.0 km");
  assert.equal(formatDistance(3.44), "3.4 km");
  assert.equal(formatDistance(9.97), "10 km");
  assert.equal(formatDistance(1234.4), "1234 km");
  assert.throws(() => formatDistance(-1), RangeError);
  assert.throws(() => formatDistance(Infinity), RangeError);
});

test("searchPlaces", () => {
  const ps = [
    mk("a", 0, 0, { name: "Café Luna", address: "1 Main St", tags: ["wifi"] }),
    mk("b", 0, 0, { name: "Book Nook", address: "9 Luna Road", tags: ["quiet"] }),
  ];
  const find = (q: string) => ids(searchPlaces(ps, q));
  assert.deepEqual([find("luna"), find("  CAFE  wifi "), find("lunawifi")], [["a", "b"], ["a"], []]);
  assert.deepEqual([find("nóok"), find("   ")], [["b"], ["a", "b"]]);
});

test("filterPlaces attributes", () => {
  const ps = [
    mk("a", 0, 0, { category: "cafe", tags: ["wifi", "patio"], rating: 4.5 }),
    mk("b", 0, 0, { category: "shop", tags: ["wifi"] }),
  ];
  const by = (f: object) => ids(filterPlaces(ps, f));
  assert.deepEqual([by({ tags: ["wifi"] }), by({ tags: ["wifi", "patio"] })], [["a", "b"], ["a"]]);
  assert.deepEqual(
    [by({ categories: ["cafe", "bar"], minRating: 4.5 }), by({ categories: [], tags: [] })],
    [["a"], ["a", "b"]],
  );
  assert.deepEqual([by({ categories: ["Cafe"] }), by({ minRating: 0 })], [[], ["a"]]);
});

test("filterPlaces opening hours", () => {
  const ps = [
    mk("a", 0, 0, { hours: [{ day: 6, open: 1200, close: 120 }] }),
    mk("b", 0, 0, { hours: [{ day: 1, open: 540, close: 1020 }] }),
    mk("c", 0, 0, { hours: [{ day: 3, open: 600, close: 600 }] }),
    mk("d", 0, 0, { hours: [] }),
  ];
  const at = (day: number, minute: number) => ids(filterPlaces(ps, { openAt: { day, minute } }));
  assert.deepEqual([at(0, 119), at(0, 120), at(1, 540), at(1, 1020)], [["a"], [], ["b"], []]);
  assert.deepEqual([at(4, 599), at(4, 600)], [["c"], []]);
});

test("sortByDistance order and options", () => {
  const ps = [mk("p", 0, 2), mk("q", 0, 1)];
  const r = sortByDistance(ps, o);
  assert.deepEqual(r.map((x) => x.place.id), ["q", "p"]);
  near(r[1].distanceKm, 222.389853);
  assert.equal(r[0].place, ps[1]);
  assert.deepEqual(ids(ps), ["p", "q"]);
  assert.deepEqual(sortByDistance(ps, o, { maxDistanceKm: 150 }).map((x) => x.place.id), ["q"]);
  assert.deepEqual(sortByDistance(ps, o, { limit: 0 }), []);
});

test("sortByDistance ties and errors", () => {
  const tied = [mk("3", 0, 1, { name: "a" }), mk("2", 0, 1, { name: "a" }), mk("1", 0, 1, { name: "Z" })];
  assert.deepEqual(sortByDistance(tied, o, { limit: 2 }).map((x) => x.place.id), ["1", "2"]);
  assert.throws(() => sortByDistance([], { lat: 0, lng: 181 }), RangeError);
  assert.throws(() => sortByDistance([], o, { limit: 1.5 }), RangeError);
});

test("placesInBounds", () => {
  const ps = [mk("p", 0, 175), mk("q", 0, -175), mk("r", 0, 0)];
  assert.deepEqual(ids(placesInBounds(ps, { south: -10, west: 170, north: 10, east: -170 })), ["p", "q"]);
  assert.deepEqual(ids(placesInBounds(ps, { south: 0, west: -10, north: 10, east: 175 })), ["p", "r"]);
});

test("boundsOf", () => {
  assert.equal(boundsOf([]), null);
  assert.deepEqual(boundsOf([mk("a", 10, -5), mk("b", -3, 20)]), { south: -3, west: -5, north: 10, east: 20 });
  assert.deepEqual(boundsOf([mk("a", 1, 2)]), { south: 1, west: 2, north: 1, east: 2 });
});

test("clusterPlaces", () => {
  const a = mk("a", 10, 10), b = mk("b", -40, -100), c = mk("c", 12, 20);
  assert.deepEqual(clusterPlaces([a, b, c], 0, 64), [
    { lat: 11, lng: 15, count: 2, ids: ["a", "c"] },
    { lat: -40, lng: -100, count: 1, ids: ["b"] },
  ]);
  assert.deepEqual(clusterPlaces([a, c], 10, 64), [
    { lat: 10, lng: 10, count: 1, ids: ["a"] },
    { lat: 12, lng: 20, count: 1, ids: ["c"] },
  ]);
  // both clamp into the same cell; the mean uses the original latitudes
  assert.deepEqual(clusterPlaces([mk("n", 90, 10), mk("m", 86, 10)], 5, 64), [
    { lat: 88, lng: 10, count: 2, ids: ["n", "m"] },
  ]);
});

test("clusterPlaces errors", () => {
  assert.throws(() => clusterPlaces([], 1.5, 64), RangeError);
  assert.throws(() => clusterPlaces([], 23, 64), RangeError);
  assert.throws(() => clusterPlaces([], 0, 0), RangeError);
});
