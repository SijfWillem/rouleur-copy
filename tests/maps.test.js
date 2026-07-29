const test = require("node:test");
const assert = require("node:assert/strict");
const { evenlySpacedPoints, googleMapsDirUrl, GMAPS_MAX_WAYPOINTS } = require("../lib.js");

// A 4 km straight line north, one point every 100 m.
const line = (n = 41) => Array.from({ length: n }, (_, i) => [4, 52 + i * 0.0009, 0]);
// A closed square loop, ~1 km a side, back to the start.
const loop = () => {
  const pts = [];
  for (let i = 0; i <= 10; i++) pts.push([4, 52 + i * 0.0009]);
  for (let i = 1; i <= 10; i++) pts.push([4 + i * 0.0015, 52.009]);
  for (let i = 1; i <= 10; i++) pts.push([4.015, 52.009 - i * 0.0009]);
  for (let i = 1; i <= 10; i++) pts.push([4.015 - i * 0.0015, 52]);
  return pts;
};

// ---------- evenlySpacedPoints ----------
// Spacing by cumulative distance rather than shape simplification: with only
// three interior points to spend, what matters is that they are spread right
// around the ride, not that they land on its sharpest corners. On a loop, a
// corner-detecting simplifier can also collapse — start and end coincide, so
// there is no baseline to measure deviation from.

test("evenlySpacedPoints returns the requested number of interior points", () => {
  assert.equal(evenlySpacedPoints(line(), 3).length, 3);
  assert.equal(evenlySpacedPoints(line(), 1).length, 1);
});

test("evenlySpacedPoints spaces them by distance along the route", () => {
  // On a uniform 4 km line, 3 interior points land near 25%, 50% and 75%.
  const [a, b, c] = evenlySpacedPoints(line(), 3);
  assert.ok(Math.abs(a.lat - 52.009) < 0.0006, `first at ${a.lat}`);
  assert.ok(Math.abs(b.lat - 52.018) < 0.0006, `second at ${b.lat}`);
  assert.ok(Math.abs(c.lat - 52.027) < 0.0006, `third at ${c.lat}`);
});

test("evenlySpacedPoints never returns an endpoint", () => {
  const pts = evenlySpacedPoints(line(), 3);
  for (const p of pts) {
    assert.ok(p.lat > 52 && p.lat < 52.036, `${p.lat} should be strictly inside`);
  }
});

test("evenlySpacedPoints spreads around a closed loop instead of collapsing", () => {
  // The failure mode worth guarding: all three points bunched on one side,
  // which would describe a there-and-back rather than a loop.
  const pts = evenlySpacedPoints(loop(), 3);
  assert.equal(pts.length, 3);
  const lons = pts.map((p) => p.lon);
  assert.ok(Math.max(...lons) - Math.min(...lons) > 0.005,
    `points should span the loop's width, got lons ${lons.join(", ")}`);
});

test("evenlySpacedPoints copes with asking for more points than exist", () => {
  const pts = evenlySpacedPoints([[4, 52], [4, 52.001], [4, 52.002]], 9);
  assert.ok(pts.length <= 1, `only one interior point exists, got ${pts.length}`);
});

test("evenlySpacedPoints on a degenerate route returns nothing", () => {
  assert.deepEqual(evenlySpacedPoints([[4, 52]], 3), []);
  assert.deepEqual(evenlySpacedPoints([], 3), []);
});

// ---------- googleMapsDirUrl ----------

test("googleMapsDirUrl builds a bicycling directions link", () => {
  const url = googleMapsDirUrl(line());
  assert.ok(url.startsWith("https://www.google.com/maps/dir/?api=1"), url);
  assert.match(url, /[?&]travelmode=bicycling(&|$)/);
});

test("googleMapsDirUrl uses the route's own start and end", () => {
  const url = googleMapsDirUrl(line());
  // Whole numbers format without a trailing dot, so this is "52,4" not "52.0,4.0".
  assert.match(url, /[?&]origin=52,4(&|$)/);
  assert.match(url, /[?&]destination=52\.036,4(&|$)/);
});

test("googleMapsDirUrl never sends more waypoints than a phone supports", () => {
  // Google's documented cap is three on mobile browsers; exceeding it makes the
  // link fail on exactly the device this feature exists for.
  const url = googleMapsDirUrl(line(400));
  const waypoints = /[?&]waypoints=([^&]*)/.exec(url);
  assert.ok(waypoints, "expected a waypoints parameter");
  const count = decodeURIComponent(waypoints[1]).split("|").filter(Boolean).length;
  assert.equal(count, GMAPS_MAX_WAYPOINTS);
  assert.equal(GMAPS_MAX_WAYPOINTS, 3, "mobile browsers accept three");
});

test("googleMapsDirUrl closes a loop back to the start", () => {
  const coords = loop();
  const url = googleMapsDirUrl(coords);
  const origin = /[?&]origin=([^&]*)/.exec(url)[1];
  const dest = /[?&]destination=([^&]*)/.exec(url)[1];
  assert.equal(origin, dest, "a loop should start and finish in the same place");
});

test("googleMapsDirUrl stays well inside Google's 2048-character limit", () => {
  const url = googleMapsDirUrl(line(5000));
  assert.ok(url.length < 2048, `url was ${url.length} chars`);
});

test("googleMapsDirUrl rounds coordinates to about a metre, not fifteen digits", () => {
  const url = googleMapsDirUrl([[4.123456789, 52.123456789], [4.2, 52.2], [4.3, 52.3]]);
  assert.ok(!/\d\.\d{7}/.test(url), `over-precise coordinate in ${url}`);
  assert.match(url, /origin=52\.12346,4\.12346/);
});

test("googleMapsDirUrl percent-encodes the waypoint separator", () => {
  const url = googleMapsDirUrl(line());
  assert.ok(!url.includes("|"), "a raw pipe must not appear in the query string");
  assert.ok(url.includes("%7C"), "waypoints should be joined with an encoded pipe");
});

test("googleMapsDirUrl omits the waypoints parameter when there are none", () => {
  const url = googleMapsDirUrl([[4, 52], [4, 52.0005]]);
  assert.ok(!/[?&]waypoints=/.test(url), `should have no empty waypoints param: ${url}`);
});

test("googleMapsDirUrl returns null when there is no route", () => {
  assert.equal(googleMapsDirUrl([]), null);
  assert.equal(googleMapsDirUrl([[4, 52]]), null);
  assert.equal(googleMapsDirUrl(null), null);
});
