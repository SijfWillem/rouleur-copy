// Geometry + waypoint helpers. Run with: node --test tests/*.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  haversine, destPoint, bearingFrom, compass,
  filledElevations, orderPointsByProximity, simplifyToWaypoints,
} = require("../lib.js");

test("haversine measures a degree of latitude as ~111.2 km", () => {
  const d = haversine(52, 4, 53, 4);
  assert.ok(Math.abs(d - 111195) < 500, `got ${d}`);
});

test("haversine is zero for the same point", () => {
  assert.equal(haversine(52.37, 4.89, 52.37, 4.89), 0);
});

test("destPoint walks the requested distance along the requested bearing", () => {
  const p = destPoint(52, 4, 90, 5000);
  assert.ok(Math.abs(haversine(52, 4, p.lat, p.lon) - 5000) < 5);
  assert.ok(p.lon > 4, "due-east should increase longitude");
  assert.ok(Math.abs(p.lat - 52) < 0.01, "due-east should barely change latitude");
});

test("bearingFrom reports compass bearings", () => {
  assert.ok(Math.abs(bearingFrom({ lat: 52, lon: 4 }, { lat: 53, lon: 4 })) < 0.5, "north = 0");
  assert.ok(Math.abs(bearingFrom({ lat: 52, lon: 4 }, { lat: 52, lon: 5 }) - 90) < 0.5, "east = 90");
});

test("compass names the eight points and wraps past 360", () => {
  assert.equal(compass(0), "N");
  assert.equal(compass(90), "E");
  assert.equal(compass(225), "SW");
  assert.equal(compass(361), "N");
});

test("filledElevations carries values forward and back-fills leading gaps", () => {
  assert.deepEqual(filledElevations([[0, 0, null], [0, 0, 5], [0, 0, null], [0, 0, 9]]), [5, 5, 5, 9]);
});

test("filledElevations returns null when there is no elevation at all", () => {
  assert.equal(filledElevations([[0, 0], [1, 1]]), null);
});

test("orderPointsByProximity walks a scattered line in order from the anchor", () => {
  const anchor = { lat: 52, lon: 4 };
  const far = { lat: 52.3, lon: 4 };
  const mid = { lat: 52.2, lon: 4 };
  const near = { lat: 52.1, lon: 4 };
  const ordered = orderPointsByProximity(anchor, [far, near, mid], false);
  assert.deepEqual(ordered, [near, mid, far]);
});

test("orderPointsByProximity leaves a single point untouched", () => {
  const pts = [{ lat: 52, lon: 4 }];
  assert.deepEqual(orderPointsByProximity({ lat: 51, lon: 4 }, pts, true), pts);
});

// --- simplifyToWaypoints: turns an imported GPX track into a handful of
// editable waypoints that still describe the original shape. Without it,
// importing a track and then nudging any point re-routes start -> end and
// throws the imported geometry away.
test("simplifyToWaypoints reduces a straight track to its endpoints", () => {
  const coords = Array.from({ length: 100 }, (_, i) => [4, 52 + i * 0.0001]);
  const wps = simplifyToWaypoints(coords, 12);
  assert.equal(wps.length, 2);
  assert.deepEqual(wps[0], { lat: 52, lon: 4 });
  assert.deepEqual(wps[1], { lat: coords[99][1], lon: 4 });
});

test("simplifyToWaypoints keeps the corner of an L-shaped track", () => {
  const coords = [];
  for (let i = 0; i < 40; i++) coords.push([4 + i * 0.0005, 52]);          // east
  for (let i = 1; i <= 40; i++) coords.push([4 + 39 * 0.0005, 52 + i * 0.0005]); // then north
  const wps = simplifyToWaypoints(coords, 12);
  assert.equal(wps.length, 3, `expected start/corner/end, got ${wps.length}`);
  assert.ok(Math.abs(wps[1].lon - (4 + 39 * 0.0005)) < 1e-9);
  assert.ok(Math.abs(wps[1].lat - 52) < 1e-9);
});

test("simplifyToWaypoints never exceeds maxPoints on a wiggly track", () => {
  const coords = Array.from({ length: 400 }, (_, i) => [4 + i * 0.0004, 52 + (i % 2) * 0.0008]);
  const wps = simplifyToWaypoints(coords, 8);
  assert.ok(wps.length <= 8, `got ${wps.length}`);
  assert.ok(wps.length >= 2);
  assert.deepEqual(wps[0], { lat: 52, lon: 4 });
});

test("simplifyToWaypoints handles a track shorter than the budget", () => {
  const wps = simplifyToWaypoints([[4, 52], [4.001, 52.001]], 12);
  assert.equal(wps.length, 2);
});
