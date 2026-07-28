const test = require("node:test");
const assert = require("node:assert/strict");
const { parseWayTags, classifyWay } = require("../lib.js");

test("parseWayTags splits a BRouter WayTags string into a map", () => {
  assert.deepEqual(parseWayTags("highway=residential surface=asphalt lit=yes"),
    { highway: "residential", surface: "asphalt", lit: "yes" });
  assert.deepEqual(parseWayTags(""), {});
  assert.deepEqual(parseWayTags(null), {});
});

test("classifyWay: an Amsterdam brick street is urbanish, rough, not open", () => {
  const w = classifyWay("highway=residential surface=paving_stones lit=yes maxspeed=30");
  assert.equal(w.urbanish, true);
  assert.equal(w.open, false);
  assert.equal(w.surface, "rough");
});

test("classifyWay: a 60 km/h asphalt polder lane is open and smooth", () => {
  const w = classifyWay("highway=unclassified surface=asphalt maxspeed=60");
  assert.equal(w.urbanish, false);
  assert.equal(w.open, true);
  assert.equal(w.surface, "smooth");
});

test("classifyWay: an unlit asphalt cycleway counts as open road", () => {
  // The car-free polder lanes — the best road-bike surface in the reference area.
  assert.equal(classifyWay("highway=cycleway surface=asphalt").open, true);
});

test("classifyWay: a lit asphalt cycleway is an urban sidepath, not open road", () => {
  // Measured counter-example: the worse route had 54% cycleway, all of this kind.
  const w = classifyWay("highway=cycleway surface=asphalt lit=yes");
  assert.equal(w.urbanish, true);
  assert.equal(w.open, false);
});

test("classifyWay: a 30 zone is urbanish even when written NL:30", () => {
  assert.equal(classifyWay("highway=unclassified surface=asphalt zone:maxspeed=NL:30").urbanish, true);
});

test("classifyWay: gravel is unpaved, and bad smoothness downgrades asphalt", () => {
  assert.equal(classifyWay("highway=track surface=gravel").surface, "unpaved");
  assert.equal(classifyWay("highway=unclassified surface=asphalt smoothness=very_bad").surface, "rough");
});

test("classifyWay: busy primary roads are never open road", () => {
  assert.equal(classifyWay("highway=primary surface=asphalt maxspeed=80").open, false);
});

test("classifyWay reads the scenery classes, null when absent", () => {
  const w = classifyWay("highway=unclassified estimated_forest_class=4 estimated_river_class=6");
  assert.equal(w.forest, 4);
  assert.equal(w.river, 6);
  assert.equal(classifyWay("highway=unclassified").forest, null);
});

test("classifyWay tolerates empty tags", () => {
  const w = classifyWay("");
  assert.equal(w.urbanish, false);
  assert.equal(w.open, false);
  assert.equal(w.surface, "unknown");
});

test("classifyWay: cobblestone is rough, not unpaved", () => {
  assert.equal(classifyWay("highway=residential surface=cobblestone").surface, "rough");
});

test("classifyWay: an unlit rural cobbled lane is not open road", () => {
  const w = classifyWay("highway=unclassified surface=cobblestone");
  assert.equal(w.urbanish, true);
  assert.equal(w.open, false);
});

test("classifyWay: an unclassified street with no speed limit is not open road", () => {
  // Measured: town streets tagged `unclassified` carry no maxspeed, and accepting
  // the class alone scored a town route 77% open against a country route's 42%.
  assert.equal(classifyWay("highway=unclassified surface=asphalt").open, false);
  assert.equal(classifyWay("highway=tertiary surface=asphalt maxspeed=50").open, false);
});

const { analyseRoute } = require("../lib.js");
const fixture = (name) => require(`./fixtures/${name}.json`);

test("analyseRoute counts traffic lights from NodeTags", () => {
  const fast = analyseRoute(fixture("fastbike").messages);
  assert.ok(fast.lights > 0, "the city leg definitely has traffic lights");
  assert.ok(fast.crossings > 0);
  assert.equal(typeof fast.lights, "number");
});

test("analyseRoute: the tuned profile stops far less than fastbike", () => {
  const nice = analyseRoute(fixture("niceroad").messages);
  const fast = analyseRoute(fixture("fastbike").messages);
  assert.ok(nice.lights < fast.lights, `${nice.lights} < ${fast.lights}`);
  assert.ok(nice.stopsPerKm < fast.stopsPerKm, `${nice.stopsPerKm} < ${fast.stopsPerKm}`);
});

test("analyseRoute: stopsPerKm is profile-independent, unlike nodeCost", () => {
  // The tuned profile prices a light at 120 vs trekking's 20, so nodeCost is
  // only meaningful within one profile. stopsPerKm counts actual stops.
  const nice = analyseRoute(fixture("niceroad").messages);
  assert.ok(Math.abs(nice.stopsPerKm - nice.lights / (nice.totalM / 1000)) < 1e-9);
});

test("analyseRoute: total distance matches the route's track-length", () => {
  const f = fixture("niceroad");
  const a = analyseRoute(f.messages);
  assert.ok(Math.abs(a.totalM - f.trackLength) / f.trackLength < 0.02, `${a.totalM} vs ${f.trackLength}`);
});

test("analyseRoute finds where the ride escapes town", () => {
  const a = analyseRoute(fixture("niceroad").messages);
  assert.equal(typeof a.escapeM, "number");
  assert.ok(a.escapeM > 0 && a.escapeM < a.totalM);
  assert.ok(a.exitPoint && typeof a.exitPoint.lat === "number" && typeof a.exitPoint.lon === "number");
});

test("analyseRoute: the tuned profile rides more genuine open road", () => {
  const nice = analyseRoute(fixture("niceroad").messages);
  const fast = analyseRoute(fixture("fastbike").messages);
  assert.ok(nice.openFrac > fast.openFrac, `${nice.openFrac} > ${fast.openFrac}`);
});

test("analyseRoute: escapeM is honest, not flattering — it can favour an arterial route", () => {
  // Measured: fastbike reaches sustained open country at ~4.6 km by taking an
  // arterial, while the tuned profile takes ~6.3 km of quiet streets. That is
  // real, and escapeM must not be fudged to hide it — the arterial pays for it
  // in the stops component (0.49 stops/km vs 0.066), and the composite score in
  // Task 6 is what ranks rides. Within one generation run every candidate shares
  // a profile, so this cross-profile quirk does not affect ranking in the app.
  const nice = analyseRoute(fixture("niceroad").messages);
  const fast = analyseRoute(fixture("fastbike").messages);
  assert.ok(nice.escapeM > fast.escapeM, "documents the measured reality");
  assert.ok(nice.stopsPerKm < fast.stopsPerKm / 5, "and what the tuned profile buys instead");
});

test("analyseRoute: the tuned profile scores far higher on scenery", () => {
  const nice = analyseRoute(fixture("niceroad").messages);
  const fast = analyseRoute(fixture("fastbike").messages);
  assert.ok(nice.scenery > fast.scenery, `${nice.scenery} > ${fast.scenery}`);
});

test("analyseRoute fractions are proportions that never exceed 1", () => {
  const a = analyseRoute(fixture("niceroad").messages);
  for (const k of ["openFrac", "smoothFrac", "roughFrac", "unpavedFrac", "scenery"]) {
    assert.ok(a[k] >= 0 && a[k] <= 1, `${k} = ${a[k]}`);
  }
});

test("analyseRoute reports a scenery score from the estimated_* classes", () => {
  // The tuned profile requests these tags; they are present in its fixture.
  assert.ok(analyseRoute(fixture("niceroad").messages).scenery > 0);
});

test("analyseRoute survives junk input", () => {
  for (const bad of [null, undefined, [], [["Longitude", "Latitude"]]]) {
    const a = analyseRoute(bad);
    assert.equal(a.totalM, 0);
    assert.equal(a.escapeM, null);
    assert.equal(a.lights, 0);
  }
});

test("analyseRoute works when the response has no NodeTags column", () => {
  const src = fixture("fastbike").messages;
  const keep = src[0].filter((c) => c !== "NodeTags" && c !== "NodeCost");
  const idx = keep.map((c) => src[0].indexOf(c));
  const stripped = [keep, ...src.slice(1).map((r) => idx.map((i) => r[i]))];
  const a = analyseRoute(stripped);
  assert.equal(a.lights, 0);
  assert.equal(a.nodeCost, 0);
  assert.ok(a.totalM > 0, "distance still measured");
});
