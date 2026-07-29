// Escaping, route colouring, surface + climb analysis. Run with: node --test tests/*.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  escapeHTML, escapeAttr,
  gradientColor, buildGradientSegments,
  classifySurface, computeSurface, buildSurfaceSegments,
  computeCues, computeClimbs,
} = require("../lib.js");

// --- escapeHTML: OSM tag values (place names, opening hours, cuisine) are
// third-party strings that get interpolated into innerHTML. They must not be
// able to inject markup.
test("escapeHTML neutralises markup from OSM names", () => {
  assert.equal(
    escapeHTML(`<img src=x onerror="alert(1)">`),
    "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"
  );
});

test("escapeHTML escapes ampersands without double-escaping the rest", () => {
  assert.equal(escapeHTML("Fish & Chips <Ltd>"), "Fish &amp; Chips &lt;Ltd&gt;");
});

test("escapeHTML treats null/undefined as empty", () => {
  assert.equal(escapeHTML(null), "");
  assert.equal(escapeHTML(undefined), "");
});

test("escapeAttr keeps a quoted attribute from being broken out of", () => {
  const url = `x" onload="alert(1)`;
  assert.ok(!escapeAttr(url).includes('"'), escapeAttr(url));
});

// --- Route colouring. One Leaflet polyline per coordinate *pair* means
// thousands of SVG paths on a long route, so consecutive same-colour pairs
// have to collapse into a single multi-point segment.
const flatCoords = (n, eleAt) =>
  Array.from({ length: n }, (_, i) => [4, 52 + i * 0.001, eleAt(i)]);

test("buildGradientSegments merges a uniformly flat route into one segment", () => {
  const segs = buildGradientSegments(flatCoords(6, () => 10));
  assert.equal(segs.length, 1);
  assert.equal(segs[0].latlngs.length, 6);
  assert.equal(segs[0].color, gradientColor(0));
});

test("buildGradientSegments splits where the gradient band changes and shares the boundary point", () => {
  // flat, flat, then ~18% for the rest
  const eles = [0, 0, 0, 20, 40, 60];
  const segs = buildGradientSegments(flatCoords(6, (i) => eles[i]));
  assert.equal(segs.length, 2);
  assert.equal(segs[0].latlngs.length, 3);
  assert.equal(segs[1].latlngs.length, 4);
  assert.deepEqual(segs[0].latlngs[2], segs[1].latlngs[0], "no visual gap at the join");
  assert.notEqual(segs[0].color, segs[1].color);
});

test("buildGradientSegments does not bridge a pair with missing elevation", () => {
  const eles = [10, 10, null, 10, 10];
  const segs = buildGradientSegments(flatCoords(5, (i) => eles[i]));
  assert.equal(segs.length, 2);
  assert.equal(segs[0].latlngs.length, 2);
  assert.equal(segs[1].latlngs.length, 2);
});

test("buildGradientSegments returns nothing for a route with no elevation", () => {
  assert.deepEqual(buildGradientSegments([[4, 52], [4, 52.001]]), []);
});

test("classifySurface reads OSM way tags", () => {
  assert.equal(classifySurface("surface=asphalt"), "paved");
  assert.equal(classifySurface("highway=track surface=gravel"), "unpaved");
  assert.equal(classifySurface("highway=residential"), "paved", "a residential street is paved by default");
  assert.equal(classifySurface("highway=track"), "unknown", "an untagged track is a guess, not paved");
  assert.equal(classifySurface(""), "unknown");
  assert.equal(classifySurface(null), "unknown");
});

const surfaceMessages = (rows) => [["Longitude", "Latitude", "Distance", "WayTags"], ...rows];

test("computeSurface splits distance across paved and unpaved", () => {
  const s = computeSurface(surfaceMessages([
    ["4000000", "52000000", "1000", "highway=residential"],
    ["4002000", "52000000", "1000", "surface=gravel"],
  ]));
  assert.equal(s.pavedPct, 50);
  assert.equal(s.unpavedPct, 50);
  assert.equal(s.total, 2000);
});

test("computeSurface returns null without usable messages", () => {
  assert.equal(computeSurface(null), null);
  assert.equal(computeSurface([["Longitude", "Latitude", "Distance", "WayTags"]]), null);
});

test("buildSurfaceSegments merges each way's stretch into one polyline", () => {
  const coords = [[4, 52], [4.001, 52], [4.002, 52], [4.003, 52], [4.004, 52]];
  const messages = surfaceMessages([
    ["4002000", "52000000", "200", "highway=residential"],
    ["4004000", "52000000", "200", "surface=gravel"],
  ]);
  const segs = buildSurfaceSegments(coords, messages, { paved: "P", unpaved: "U", unknown: "X" });
  assert.equal(segs.length, 2);
  assert.deepEqual(segs.map((s) => s.color), ["P", "U"]);
  assert.equal(segs[0].latlngs.length, 3);
  assert.equal(segs[1].latlngs.length, 3);
});

test("buildSurfaceSegments returns null when BRouter sent no way tags", () => {
  assert.equal(buildSurfaceSegments([[4, 52], [4.001, 52]], null, {}), null);
});

// --- Cue sheet + climbs
test("computeCues flags the corner of an east-then-north track as a left turn", () => {
  const coords = [];
  for (let i = 0; i < 20; i++) coords.push([4 + i * 0.0001, 52]);
  for (let i = 1; i <= 20; i++) coords.push([4 + 19 * 0.0001, 52 + i * 0.0001]);
  const cues = computeCues(coords);
  assert.equal(cues.length, 1, `got ${JSON.stringify(cues)}`);
  assert.equal(cues[0].dir, "left");
  // Severity ("Bear"/"Turn"/"Sharp") is deliberately not asserted: the 35 m
  // look-ahead/look-back window smooths this genuine 90° corner into ~58°, so
  // it reads as "Bear left". Cues are inferred from geometry alone and can't
  // tell a junction from a bend — see the note in app.js's cue section.
  assert.ok(cues[0].text.endsWith("left"));
  // Corner sits ~0.21 km in; the cue fires just before it, as the window turns.
  assert.ok(cues[0].km > 0.1 && cues[0].km < 0.25, `cue at ${cues[0].km} km`);
});

test("computeCues leaves a straight track alone", () => {
  const coords = Array.from({ length: 40 }, (_, i) => [4 + i * 0.0001, 52]);
  assert.deepEqual(computeCues(coords), []);
});

test("computeClimbs categorises a sustained climb", () => {
  const xs = [], eles = [];
  for (let i = 0; i <= 20; i++) { xs.push(i * 50); eles.push(i * 7.5); } // 1 km, +150 m
  const climbs = computeClimbs(xs, eles);
  assert.equal(climbs.length, 1);
  assert.equal(climbs[0].cat, "4");
  assert.equal(climbs[0].gainM, 150);
});

test("computeClimbs ignores a flat profile", () => {
  const xs = [], eles = [];
  for (let i = 0; i <= 20; i++) { xs.push(i * 50); eles.push(10); }
  assert.deepEqual(computeClimbs(xs, eles), []);
});
