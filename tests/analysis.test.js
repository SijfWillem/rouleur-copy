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
