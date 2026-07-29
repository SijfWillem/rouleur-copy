const test = require("node:test");
const assert = require("node:assert/strict");
const { analyseRoute, scoreRide, SCORE_WEIGHTS } = require("../lib.js");

const HEADER = [
  "Longitude", "Latitude", "Elevation", "Distance", "CostPerKm", "ElevCost",
  "TurnCost", "NodeCost", "InitialCost", "WayTags", "NodeTags", "Time", "Energy",
];
function row({ lat = 52, lon = 4, dist, tags = "", node = "", nodeCost = 0 }) {
  return [
    Math.round(lon * 1000000), Math.round(lat * 1000000), 0, dist,
    0, 0, 0, nodeCost, 0, tags, node, 0, 0,
  ];
}
const table = (rows) => [HEADER, ...rows];
const OPEN = "highway=unclassified surface=asphalt maxspeed=60";
const TOWN = "highway=residential lit=yes surface=asphalt";

// ---------- Directional traffic signals ----------
// `traffic_signals:direction=forward|backward` means the signal governs one
// direction of travel only. BRouter's messages don't say which way we traverse
// the way, and its own NodeCost charges every signal at full price (measured:
// 120 at all 15 signal nodes of a real Amsterdam ride), so the direction cannot
// be resolved from the response. Counting them at half is the honest expected
// value; `lights` keeps the raw node count so nothing is silently lost.

test("expectedStops counts an undirected signal as a full stop", () => {
  const a = analyseRoute(table([
    row({ dist: 1000, tags: OPEN }),
    row({ dist: 1000, tags: TOWN, node: "highway=traffic_signals" }),
  ]));
  assert.equal(a.expectedStops, 1);
  assert.equal(a.lights, 1, "raw node count agrees when nothing is directional");
});

test("expectedStops counts a directional signal as half a stop", () => {
  const a = analyseRoute(table([
    row({ dist: 1000, tags: OPEN }),
    row({ dist: 1000, tags: TOWN, node: "highway=traffic_signals traffic_signals:direction=forward" }),
    row({ dist: 1000, tags: TOWN, node: "highway=traffic_signals traffic_signals:direction=backward" }),
  ]));
  assert.equal(a.expectedStops, 1, "two directional signals average out to one stop");
  assert.equal(a.lights, 2, "but both are still really there");
});

test("expectedStops counts a signalised crossing in full", () => {
  // A signalised crossing on your path stops you whichever way you came.
  const a = analyseRoute(table([
    row({ dist: 1000, tags: OPEN }),
    row({ dist: 1000, tags: TOWN, node: "highway=crossing crossing=traffic_signals bicycle=yes" }),
  ]));
  assert.equal(a.expectedStops, 1);
});

test("a signalised crossing is not double-counted as light and crossing", () => {
  const a = analyseRoute(table([
    row({ dist: 1000, tags: OPEN }),
    row({ dist: 1000, tags: TOWN, node: "highway=crossing crossing=traffic_signals" }),
  ]));
  assert.equal(a.lights, 1, "counted once, as a light");
  assert.equal(a.crossings, 0, "and not again as a plain crossing");
});

test("an unsignalised crossing still counts as a crossing", () => {
  const a = analyseRoute(table([
    row({ dist: 1000, tags: OPEN }),
    row({ dist: 1000, tags: TOWN, node: "highway=crossing crossing=uncontrolled" }),
  ]));
  assert.equal(a.crossings, 1);
  assert.equal(a.lights, 0);
});

test("stopsPerKm is driven by expectedStops, not the raw node count", () => {
  const a = analyseRoute(table([
    row({ dist: 1000, tags: OPEN }),
    row({ dist: 1000, tags: TOWN, node: "highway=traffic_signals traffic_signals:direction=forward" }),
  ]));
  assert.equal(a.expectedStops, 0.5);
  assert.equal(a.totalM, 2000);
  assert.equal(a.stopsPerKm, 0.25);
});

// ---------- Urban kilometres ----------
// `urbanish` was already computed per way and used only to find where the ride
// escapes town; the distance was thrown away. This is the "city km" term.

test("urbanFrac is the share of distance still in town", () => {
  const a = analyseRoute(table([
    row({ dist: 1000, tags: OPEN }),
    row({ dist: 3000, tags: TOWN }),
  ]));
  assert.equal(a.urbanFrac, 0.75);
});

test("urbanFrac is 0 for a ride entirely on open road", () => {
  const a = analyseRoute(table([row({ dist: 1000, tags: OPEN }), row({ dist: 1000, tags: OPEN })]));
  assert.equal(a.urbanFrac, 0);
});

test("crossingsPerKm normalises crossings by distance", () => {
  const a = analyseRoute(table([
    row({ dist: 2000, tags: OPEN, node: "highway=crossing crossing=uncontrolled" }),
    row({ dist: 2000, tags: OPEN, node: "highway=crossing crossing=uncontrolled" }),
  ]));
  assert.equal(a.crossings, 2);
  assert.equal(a.crossingsPerKm, 0.5);
});

// ---------- Ways you shouldn't be riding a road bike on ----------
// Measured on a real "best" ride: 2.0 km of highway=pedestrian and 1.4 km of
// footway, neither penalised by anything.

test("unridableFrac counts pedestrian and footway distance", () => {
  const a = analyseRoute(table([
    row({ dist: 6000, tags: OPEN }),
    row({ dist: 1000, tags: "highway=pedestrian surface=paving_stones" }),
    row({ dist: 1000, tags: "highway=footway surface=asphalt" }),
  ]));
  assert.equal(a.unridableFrac, 0.25);
});

test("unridableFrac counts steps, which are strictly worse", () => {
  const a = analyseRoute(table([
    row({ dist: 900, tags: OPEN }),
    row({ dist: 100, tags: "highway=steps" }),
  ]));
  assert.equal(a.unridableFrac, 0.1);
});

test("unridableFrac leaves a normal cycleway alone", () => {
  const a = analyseRoute(table([
    row({ dist: 1000, tags: "highway=cycleway surface=asphalt" }),
    row({ dist: 1000, tags: OPEN }),
  ]));
  assert.equal(a.unridableFrac, 0);
});

// ---------- Scenery ----------
// Measured on five real Amsterdam candidates: estimated_river_class sits at 6
// over 38 of 41.5 km — it is effectively a constant in the Netherlands and
// cannot discriminate. estimated_forest_class varies 1-6 and covers ~50% of
// distance. So greenness has to carry the term, and a missing component must
// mean "unknown", not "zero" — treating an untagged forest class as 0 was
// dragging every candidate toward the same 0.5-0.7 band.

test("greenFrac averages the forest class over the distance that has one", () => {
  const a = analyseRoute(table([
    row({ dist: 1000, tags: OPEN + " estimated_forest_class=6" }),
    row({ dist: 1000, tags: OPEN + " estimated_forest_class=3" }),
    row({ dist: 2000, tags: OPEN }), // untagged: excluded, not counted as zero
  ]));
  assert.equal(a.greenFrac, 0.75, "mean class 4.5 of 6");
});

test("waterFrac is measured over its own tagged distance, independent of forest", () => {
  const a = analyseRoute(table([
    row({ dist: 1000, tags: OPEN + " estimated_river_class=6" }),
    row({ dist: 1000, tags: OPEN + " estimated_forest_class=1" }),
  ]));
  assert.equal(a.waterFrac, 1, "the river km is class 6 and the other km has no river tag");
  assert.equal(a.greenFrac, 1 / 6, "and vice versa for forest");
});

test("a missing forest class no longer drags scenery down", () => {
  // Both routes are equally green where green is known. The old metric scored
  // the second lower purely because the river-only kilometre contributed a
  // forest class of 0.
  const green = analyseRoute(table([row({ dist: 2000, tags: OPEN + " estimated_forest_class=6" })]));
  const greenPlusRiverOnly = analyseRoute(table([
    row({ dist: 1000, tags: OPEN + " estimated_forest_class=6" }),
    row({ dist: 1000, tags: OPEN + " estimated_river_class=6" }),
  ]));
  assert.equal(green.greenFrac, 1);
  assert.equal(greenPlusRiverOnly.greenFrac, 1);
});

test("scenery is forest-dominant so it can actually discriminate", () => {
  const forest = analyseRoute(table([row({ dist: 1000, tags: OPEN + " estimated_forest_class=6 estimated_river_class=1" })]));
  const water = analyseRoute(table([row({ dist: 1000, tags: OPEN + " estimated_forest_class=1 estimated_river_class=6" })]));
  assert.ok(forest.scenery > water.scenery,
    `forest ${forest.scenery} should beat water ${water.scenery}`);
});

test("scenery still rewards water when greenness is equal", () => {
  const dry = analyseRoute(table([row({ dist: 1000, tags: OPEN + " estimated_forest_class=3 estimated_river_class=1" })]));
  const wet = analyseRoute(table([row({ dist: 1000, tags: OPEN + " estimated_forest_class=3 estimated_river_class=6" })]));
  assert.ok(wet.scenery > dry.scenery, `${wet.scenery} > ${dry.scenery}`);
});

test("scenery stays a 0..1 proportion", () => {
  const best = analyseRoute(table([row({ dist: 1000, tags: OPEN + " estimated_forest_class=6 estimated_river_class=6" })]));
  assert.equal(best.scenery, 1);
  const none = analyseRoute(table([row({ dist: 1000, tags: OPEN })]));
  assert.ok(none.scenery >= 0 && none.scenery <= 1, none.scenery);
});

// ---------- Scoring ----------

test("scoreRide penalises urban kilometres", () => {
  const base = { stopsPerKm: 0.1, smoothFrac: 1, openFrac: 0.5, scenery: 0.5, escapeM: 2000 };
  const rural = scoreRide({ analysis: { ...base, urbanFrac: 0.1 } });
  const urban = scoreRide({ analysis: { ...base, urbanFrac: 0.7 } });
  assert.ok(urban.score < rural.score, `${urban.score} < ${rural.score}`);
});

test("scoreRide penalises pedestrian/footway distance", () => {
  const base = { stopsPerKm: 0.1, smoothFrac: 1, openFrac: 0.5, scenery: 0.5, escapeM: 2000, urbanFrac: 0.2 };
  const clean = scoreRide({ analysis: { ...base, unridableFrac: 0 } });
  const footpaths = scoreRide({ analysis: { ...base, unridableFrac: 0.2 } });
  assert.ok(footpaths.score < clean.score, `${footpaths.score} < ${clean.score}`);
});

test("scoreRide penalises crossings", () => {
  const base = { stopsPerKm: 0.1, smoothFrac: 1, openFrac: 0.5, scenery: 0.5, escapeM: 2000, urbanFrac: 0.2 };
  const few = scoreRide({ analysis: { ...base, crossingsPerKm: 0.2 } });
  const many = scoreRide({ analysis: { ...base, crossingsPerKm: 1.2 } });
  assert.ok(many.score < few.score, `${many.score} < ${few.score}`);
});

test("scenery carries real weight in the score", () => {
  // The whole point of raising it: a markedly prettier ride should be able to
  // win. 0.25 of scenery is the spread measured across real candidates.
  const base = { stopsPerKm: 0.1, smoothFrac: 1, openFrac: 0.5, escapeM: 2000, urbanFrac: 0.3 };
  const plain = scoreRide({ analysis: { ...base, scenery: 0.5 } });
  const pretty = scoreRide({ analysis: { ...base, scenery: 0.75 } });
  assert.ok(pretty.score - plain.score >= 4,
    `0.25 more scenery should be worth >= 4 points, got ${(pretty.score - plain.score).toFixed(2)}`);
});

test("scenery outweighs neither traffic lights nor unpaved surface", () => {
  // "More weight" must not mean "dominant" — a beautiful ride through 30
  // traffic lights is still not the ride we want.
  assert.ok(SCORE_WEIGHTS.scenery < SCORE_WEIGHTS.stops, "stops must still outrank scenery");
  assert.ok(SCORE_WEIGHTS.scenery <= SCORE_WEIGHTS.tarmac, "tarmac must not be outranked by scenery");
});

test("every score component is reported in parts", () => {
  const { score, parts } = scoreRide({
    analysis: { stopsPerKm: 0.2, smoothFrac: 1, openFrac: 0.4, scenery: 0.6, escapeM: 3000, urbanFrac: 0.4, crossingsPerKm: 0.5, unridableFrac: 0.05 },
    retrace: 0.1,
  });
  for (const k of ["escape", "stops", "tarmac", "openRoad", "scenery", "retrace", "urban", "crossings", "unridable"]) {
    assert.equal(typeof parts[k], "number", `parts.${k} missing`);
  }
  const summed = Object.values(parts).reduce((s, v) => s + v, 0);
  assert.ok(Math.abs(summed - score) < 1e-9, `parts must sum to score: ${summed} vs ${score}`);
});

// ---------- Urban must mean "in town", not "bumpy" ----------
// `urbanish` folds in `grade === "rough"` because the escape scan treats a
// rough track as "not yet out in the country". Reusing that flag as the city-km
// metric would bill a rough rural lane as urban AND as bad surface — one defect
// penalised twice, under a name that doesn't describe it.

// A cobbled lane at 60 km/h is the case that matters: `grade` comes out
// "rough", which is what trips the clause. (surface=gravel grades "unpaved"
// instead and so never exercised this — a test that passed for the wrong
// reason.)
const RURAL_COBBLES = "highway=unclassified surface=cobblestone maxspeed=60";

test("a rough rural lane is not counted as urban kilometres", () => {
  const a = analyseRoute(table([
    row({ dist: 1000, tags: OPEN }),
    row({ dist: 1000, tags: RURAL_COBBLES }),
  ]));
  assert.equal(a.urbanFrac, 0, "no lighting, no 30 zone, not a residential class");
});

test("the rough rural lane is still penalised as surface", () => {
  const a = analyseRoute(table([
    row({ dist: 1000, tags: OPEN }),
    row({ dist: 1000, tags: RURAL_COBBLES }),
  ]));
  assert.equal(a.roughFrac, 0.5, "the cobbles are still measured as rough");
});

test("the escape scan still treats a rough lane as not-yet-escaped", () => {
  // The `rough` clause exists for this: escapeM must not latch on cobbles.
  // Splitting urban out of it must not change that behaviour.
  const a = analyseRoute(table([
    row({ lat: 52.00, lon: 4, dist: 1000, tags: TOWN }),
    row({ lat: 52.01, lon: 4, dist: 1600, tags: RURAL_COBBLES }),
  ]));
  assert.equal(a.escapeM, null, "1.6 km of cobbles is not an escape");
});

test("a lit 30 km/h street is counted as urban kilometres", () => {
  const a = analyseRoute(table([
    row({ dist: 1000, tags: "highway=unclassified surface=asphalt maxspeed=60" }),
    row({ dist: 1000, tags: "highway=residential lit=yes maxspeed=30 surface=asphalt" }),
  ]));
  assert.equal(a.urbanFrac, 0.5);
});

// ---------- Legal to ride, versus merely unpleasant ----------
// Measured on a real candidate: of 3.4 km of footway/pedestrian, 716 m was
// footway+bicycle=no and 380 m footway with no bicycle tag (in NL, no cycling)
// while 2.0 km was a pedestrian zone tagged bicycle=yes and 260 m was
// bicycle=permissive. Those are different problems: the first is a route you
// are not allowed to ride, the second is one you'd rather not. Scoring them as
// one number let a genuinely illegal stretch hide behind a "slow" penalty.

test("a footway with bicycle=no is illegal, not merely unpleasant", () => {
  const a = analyseRoute(table([
    row({ dist: 9000, tags: OPEN }),
    row({ dist: 1000, tags: "highway=footway bicycle=no surface=asphalt" }),
  ]));
  assert.equal(a.illegalFrac, 0.1);
  assert.equal(a.unridableFrac, 0.1, "still counted as somewhere you shouldn't ride");
});

test("a footway with no bicycle tag counts as illegal", () => {
  const a = analyseRoute(table([
    row({ dist: 9000, tags: OPEN }),
    row({ dist: 1000, tags: "highway=footway surface=asphalt" }),
  ]));
  assert.equal(a.illegalFrac, 0.1);
});

test("a pedestrian zone tagged bicycle=yes is legal but still unridable", () => {
  const a = analyseRoute(table([
    row({ dist: 9000, tags: OPEN }),
    row({ dist: 1000, tags: "highway=pedestrian bicycle=yes surface=paving_stones" }),
  ]));
  assert.equal(a.illegalFrac, 0, "cycling is permitted here");
  assert.equal(a.unridableFrac, 0.1, "but it is no place for a road bike");
});

test("a footway with bicycle=permissive is legal", () => {
  const a = analyseRoute(table([
    row({ dist: 9000, tags: OPEN }),
    row({ dist: 1000, tags: "highway=footway bicycle=permissive surface=asphalt" }),
  ]));
  assert.equal(a.illegalFrac, 0);
});

test("bicycle=designated on a footway is legal", () => {
  const a = analyseRoute(table([row({ dist: 1000, tags: "highway=footway bicycle=designated surface=asphalt" })]));
  assert.equal(a.illegalFrac, 0);
});

test("a normal road is neither illegal nor unridable", () => {
  const a = analyseRoute(table([row({ dist: 1000, tags: OPEN })]));
  assert.equal(a.illegalFrac, 0);
  assert.equal(a.unridableFrac, 0);
});

test("scoreRide penalises an illegal stretch far harder than a slow one", () => {
  const base = { stopsPerKm: 0.2, smoothFrac: 1, openFrac: 0.4, scenery: 0.6, escapeM: 2000, urbanFrac: 0.4 };
  const slow = scoreRide({ analysis: { ...base, unridableFrac: 0.08, illegalFrac: 0 } });
  const illegal = scoreRide({ analysis: { ...base, unridableFrac: 0.08, illegalFrac: 0.03 } });
  assert.ok(slow.score - illegal.score > 15,
    `1 km of illegal footway should cost far more than being slow, got ${(slow.score - illegal.score).toFixed(1)}`);
});

test("a merely slow ride is not crushed by the unridable penalty", () => {
  // Deliberately mild: 8% of a ride through a legal pedestrian zone must not
  // outweigh having the fewest traffic lights of any candidate.
  const base = { stopsPerKm: 0.2, smoothFrac: 1, openFrac: 0.4, scenery: 0.6, escapeM: 2000, urbanFrac: 0.4 };
  const clean = scoreRide({ analysis: { ...base, unridableFrac: 0 } });
  const slow = scoreRide({ analysis: { ...base, unridableFrac: 0.08 } });
  assert.ok(clean.score - slow.score < 8,
    `8% legal footpath should cost under 8 points, got ${(clean.score - slow.score).toFixed(1)}`);
});
