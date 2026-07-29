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

// Synthetic `messages` tables for exercising analyseRoute's escape scan and
// stop counting with exact, hand-controlled geometry — the real fixtures give
// no control over exactly where an open stretch starts or how long it runs.
const ANALYSIS_HEADER = [
  "Longitude", "Latitude", "Elevation", "Distance", "CostPerKm", "ElevCost",
  "TurnCost", "NodeCost", "InitialCost", "WayTags", "NodeTags", "Time", "Energy",
];
// One `messages` row: `dist` is the length of the segment ending at (lat, lon).
function row({ lat, lon, dist, tags = "", node = "", nodeCost = 0 }) {
  return [
    Math.round(lon * 1000000), Math.round(lat * 1000000), 0, dist,
    0, 0, 0, nodeCost, 0, tags, node, 0, 0,
  ];
}
const table = (rows) => [ANALYSIS_HEADER, ...rows];

test("analyseRoute counts traffic lights from NodeTags", () => {
  // Exact, not just ">0": the fixtures are committed and deterministic, so an
  // off-by-one in the NodeTags matcher (or a Distance/column shift) would
  // slip through a loose inequality. Matches the design measurement exactly
  // (Task 2: fastbike 7 lights).
  const fast = analyseRoute(fixture("fastbike").messages);
  assert.equal(fast.lights, 7);
  assert.equal(fast.crossings, 38);
  assert.equal(typeof fast.lights, "number");
});

test("analyseRoute: the tuned profile stops far less than fastbike", () => {
  const nice = analyseRoute(fixture("niceroad").messages);
  const fast = analyseRoute(fixture("fastbike").messages);
  assert.equal(nice.lights, 1);
  assert.equal(fast.lights, 7);
  assert.ok(nice.stopsPerKm < fast.stopsPerKm, `${nice.stopsPerKm} < ${fast.stopsPerKm}`);
});

test("analyseRoute: stopsPerKm is counted lights per km, unaffected by nodeCost", () => {
  // Not derived from the same formula the implementation uses (that would pass
  // even if the formula were wrong) — a synthetic route with a known light
  // count and known distance, and a deliberately huge nodeCost on each light,
  // to prove stopsPerKm doesn't scale with it.
  const t = table([
    row({ lat: 52.00, lon: 4.00, dist: 1000, tags: "highway=unclassified surface=asphalt maxspeed=60" }),
    row({ lat: 52.01, lon: 4.00, dist: 1000, tags: "highway=residential lit=yes", node: "highway=traffic_signals", nodeCost: 5000 }),
    row({ lat: 52.02, lon: 4.00, dist: 1000, tags: "highway=unclassified surface=asphalt maxspeed=60" }),
    row({ lat: 52.03, lon: 4.00, dist: 1000, tags: "highway=residential lit=yes", node: "highway=traffic_signals", nodeCost: 5000 }),
  ]);
  const a = analyseRoute(t);
  assert.equal(a.lights, 2);
  assert.equal(a.totalM, 4000);
  assert.equal(a.stopsPerKm, 0.5);
  assert.equal(a.nodeCost, 10000, "sanity: the huge nodeCost was actually applied");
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

test("analyseRoute: escapeM latches — a second qualifying open stretch must not move it", () => {
  // ~2000m of open country right after a short town stretch (clears the 1500m
  // threshold early, at 200m in), then an urban interruption with a traffic
  // light, then a SECOND ~2000m open stretch that would also qualify on its
  // own. A regression that keeps scanning after escapeM is set would
  // overwrite it with the second stretch's start (3200m) instead of keeping
  // the first (200m).
  const t = table([
    row({ lat: 52.000, lon: 4.000, dist: 200, tags: "highway=residential lit=yes" }),
    row({ lat: 52.010, lon: 4.000, dist: 1000, tags: "highway=unclassified surface=asphalt maxspeed=60" }),
    row({ lat: 52.020, lon: 4.000, dist: 1000, tags: "highway=unclassified surface=asphalt maxspeed=60" }),
    row({ lat: 52.030, lon: 4.000, dist: 1000, tags: "highway=residential lit=yes", node: "highway=traffic_signals" }),
    row({ lat: 52.040, lon: 4.000, dist: 1000, tags: "highway=unclassified surface=asphalt maxspeed=60" }),
    row({ lat: 52.050, lon: 4.000, dist: 1000, tags: "highway=unclassified surface=asphalt maxspeed=60" }),
  ]);
  const a = analyseRoute(t);
  assert.equal(a.escapeM, 200, "the small early value where the FIRST open stretch begins");
  assert.ok(Math.abs(a.exitPoint.lat - 52.000) < 1e-4 && Math.abs(a.exitPoint.lon - 4.000) < 1e-4);
});

test("analyseRoute: an escape stretch that starts but never reaches 1500m is not an escape", () => {
  // ~800m of open country as the very last thing in the route — a qualifying
  // stretch begins but the route ends before it clears the threshold.
  const t = table([
    row({ lat: 52.000, lon: 4.000, dist: 500, tags: "highway=residential lit=yes" }),
    row({ lat: 52.005, lon: 4.000, dist: 400, tags: "highway=unclassified surface=asphalt maxspeed=60" }),
    row({ lat: 52.010, lon: 4.000, dist: 400, tags: "highway=unclassified surface=asphalt maxspeed=60" }),
  ]);
  const a = analyseRoute(t);
  assert.equal(a.escapeM, null);
  assert.equal(a.exitPoint, null);
});

test("analyseRoute: the tuned profile rides more genuine open road", () => {
  // Exact values, not just an inequality — pinned to the design measurement
  // (Task 4: fastbike 0.183, niceroad 0.323) so a regression in the
  // classifier can't silently narrow the gap while still passing "> ".
  const nice = analyseRoute(fixture("niceroad").messages);
  const fast = analyseRoute(fixture("fastbike").messages);
  assert.ok(Math.abs(fast.openFrac - 0.183) < 0.001, `${fast.openFrac}`);
  assert.ok(Math.abs(nice.openFrac - 0.323) < 0.001, `${nice.openFrac}`);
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

test("analyseRoute: smoothFrac/roughFrac/unpavedFrac sum to ~1 when any distance is graded", () => {
  // Untagged ("unknown") ways must be excluded from the denominator, exactly
  // like scenery already is — otherwise BRouter's tagging gaps get counted as
  // "unpaved" or "rough" and the tarmac score is punished for nothing the
  // route actually did. Real fixture: niceroad is 25.3% untagged.
  const nice = analyseRoute(fixture("niceroad").messages);
  const sum = nice.smoothFrac + nice.roughFrac + nice.unpavedFrac;
  assert.ok(Math.abs(sum - 1) < 1e-9, `sum = ${sum}`);
});

test("analyseRoute: an entirely-untagged route yields 0 for all three surface fractions, no NaN", () => {
  const t = table([
    row({ lat: 52.000, lon: 4.000, dist: 1000, tags: "highway=unclassified" }),
    row({ lat: 52.010, lon: 4.000, dist: 1000, tags: "highway=track" }),
  ]);
  const a = analyseRoute(t);
  assert.equal(a.smoothFrac, 0);
  assert.equal(a.roughFrac, 0);
  assert.equal(a.unpavedFrac, 0);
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

const { retraceFraction } = require("../lib.js");

test("retraceFraction is ~1 for a there-and-back", () => {
  // Every metre of road is ridden twice.
  const out = Array.from({ length: 60 }, (_, i) => [4, 52 + i * 0.0005]);
  const there = out.concat(out.slice().reverse());
  assert.ok(retraceFraction(there) > 0.9, retraceFraction(there));
});

test("retraceFraction is ~0 for a clean loop", () => {
  const ring = Array.from({ length: 80 }, (_, i) => {
    const a = (i / 80) * 2 * Math.PI;
    return [4 + 0.02 * Math.cos(a), 52 + 0.02 * Math.sin(a)];
  });
  assert.ok(retraceFraction(ring) < 0.1, retraceFraction(ring));
});

test("retraceFraction on a real out-and-back fixture is high", () => {
  // Tightened from > 0.7: the real value is 0.986, and the old buggy
  // (pre-run-collapsing) metric's 0.996 also passed the loose > 0.7 form —
  // a threshold that wide wouldn't have caught the regression it exists for.
  assert.ok(retraceFraction(require("./fixtures/outandback.json").coords) > 0.95);
});

test("retraceFraction on a real one-way route is low", () => {
  assert.ok(retraceFraction(require("./fixtures/niceroad.json").coords) < 0.25);
});

test("retraceFraction handles degenerate input", () => {
  assert.equal(retraceFraction([]), 0);
  assert.equal(retraceFraction([[4, 52]]), 0);
  assert.equal(retraceFraction(null), 0);
});

const { scoreRide, withinDistanceGate, SCORE_WEIGHTS } = require("../lib.js");

test("scoreRide ranks the tuned route above fastbike above lowtraffic", () => {
  const of = (name) => scoreRide({ analysis: analyseRoute(fixture(name).messages), retrace: 0 }).score;
  const nice = of("niceroad"), fast = of("fastbike"), low = of("lowtraffic");
  assert.ok(nice > fast, `niceroad ${nice} > fastbike ${fast}`);
  assert.ok(fast > low, `fastbike ${fast} > lowtraffic ${low}`);
});

test("scoreRide gives no escape credit to a ride that never leaves town", () => {
  const analysis = { ...analyseRoute(fixture("niceroad").messages), escapeM: null, exitPoint: null };
  assert.equal(scoreRide({ analysis, retrace: 0 }).parts.escape, 0);
});

test("scoreRide gives full escape credit for escaping immediately", () => {
  const analysis = { ...analyseRoute(fixture("niceroad").messages), escapeM: 0 };
  assert.equal(scoreRide({ analysis, retrace: 0 }).parts.escape, SCORE_WEIGHTS.escape);
});

test("scoreRide penalises retracing", () => {
  const analysis = analyseRoute(fixture("niceroad").messages);
  const clean = scoreRide({ analysis, retrace: 0 }).score;
  const doubled = scoreRide({ analysis, retrace: 1 }).score;
  // Exact to floating-point tolerance: summing nine weighted terms leaves the
  // difference at 23.000000000000004, which is the same number.
  assert.ok(Math.abs((clean - doubled) - SCORE_WEIGHTS.retrace) < 1e-9,
    `${clean - doubled} should be ${SCORE_WEIGHTS.retrace}`);
});

test("scoreRide never returns a component outside its weight (upper clamp)", () => {
  const analysis = { totalM: 10000, lights: 0, crossings: 0, nodeCost: 0, nodeCostPerKm: 0, stopsPerKm: 0,
    escapeM: 0, exitPoint: { lat: 52, lon: 4 }, openFrac: 5, smoothFrac: 5,
    roughFrac: 0, unpavedFrac: 0, scenery: 5 };
  const { parts } = scoreRide({ analysis, retrace: 0 });
  assert.equal(parts.openRoad, SCORE_WEIGHTS.openRoad);
  assert.equal(parts.scenery, SCORE_WEIGHTS.scenery);
  assert.equal(parts.tarmac, SCORE_WEIGHTS.tarmac);
});

test("scoreRide never returns a component below zero (lower clamp)", () => {
  // Deliberately out-of-range surface fractions (as if double-counted) that
  // would drive tarmac negative under the raw formula; openFrac negative too.
  const analysis = { totalM: 10000, lights: 0, crossings: 0, nodeCost: 0, nodeCostPerKm: 0, stopsPerKm: 0,
    escapeM: 0, exitPoint: { lat: 52, lon: 4 }, openFrac: -5, smoothFrac: 0,
    roughFrac: 5, unpavedFrac: 5, scenery: -5 };
  const { parts } = scoreRide({ analysis, retrace: 0 });
  assert.equal(parts.openRoad, 0);
  assert.equal(parts.scenery, 0);
  assert.equal(parts.tarmac, 0);
});

test("scoreRide's stops component uses counted stops, not BRouter's nodeCost", () => {
  // nodeCost is priced by whichever profile ran; stopsPerKm is comparable.
  const base = { totalM: 10000, lights: 0, crossings: 0, nodeCost: 9999, nodeCostPerKm: 999,
    stopsPerKm: 0, escapeM: 0, exitPoint: null, openFrac: 0, smoothFrac: 0, roughFrac: 0, unpavedFrac: 0, scenery: 0 };
  assert.equal(scoreRide({ analysis: base, retrace: 0 }).parts.stops, SCORE_WEIGHTS.stops);
  // The curve is saturating, not clamped to zero: it always keeps a gradient.
  const stoppy = scoreRide({ analysis: { ...base, stopsPerKm: 1.0 }, retrace: 0 });
  const expected = SCORE_WEIGHTS.stops * (1 / (1 + 1.0 / 0.15));
  assert.ok(Math.abs(stoppy.parts.stops - expected) < 1e-9, stoppy.parts.stops);
  assert.ok(stoppy.parts.stops > 0, "even a very stoppy ride keeps some gradient");
  assert.ok(stoppy.parts.stops < SCORE_WEIGHTS.stops * 0.2, "but it is a small fraction of full marks");
});

test("scoreRide: stops term keeps discriminating well past the old 0.4/km saturation point", () => {
  // The old clamp01(1 - stopsPerKm/0.4) scored EVERY candidate above 0.4/km as
  // exactly 0 — a 17-light and a 26-light ride on a similar-length ride were
  // indistinguishable on the feature's headline metric. The new curve must not
  // do that: two rides above the old cutoff must still score differently.
  const base = { totalM: 43000, lights: 0, crossings: 0, nodeCost: 0, nodeCostPerKm: 0, stopsPerKm: 0,
    escapeM: 0, exitPoint: null, openFrac: 0, smoothFrac: 0, roughFrac: 0, unpavedFrac: 0, scenery: 0 };
  const per = (km) => scoreRide({ analysis: { ...base, stopsPerKm: km }, retrace: 0 }).parts.stops;
  assert.ok(per(17 / 43) > per(26 / 43), "a 17-light ride must still beat a 26-light one on stops");
});

test("scoreRide: a 7-light 43 km ride still outscores an 18-light 44 km ride", () => {
  // The original inversion this feature was built to fix, re-verified against
  // the new curve: everything else held equal, fewer lights must win overall.
  const base = { totalM: 0, lights: 0, crossings: 0, nodeCost: 0, nodeCostPerKm: 0,
    escapeM: 3000, exitPoint: { lat: 52, lon: 4 }, openFrac: 0.3, smoothFrac: 0.8,
    roughFrac: 0.1, unpavedFrac: 0.1, scenery: 0.2 };
  const quiet = scoreRide({ analysis: { ...base, stopsPerKm: 7 / 43 }, retrace: 0.1 }).score;
  const stoppy = scoreRide({ analysis: { ...base, stopsPerKm: 18 / 44 }, retrace: 0.1 }).score;
  assert.ok(quiet > stoppy, `7-light ${quiet} > 18-light ${stoppy}`);
});

test("scoreRide punishes gravel harder than brick", () => {
  const base = { totalM: 10000, lights: 0, crossings: 0, nodeCost: 0, nodeCostPerKm: 0, stopsPerKm: 0,
    escapeM: 0, exitPoint: null, openFrac: 0, scenery: 0 };
  const brick = scoreRide({ analysis: { ...base, smoothFrac: 0.8, roughFrac: 0.2, unpavedFrac: 0 }, retrace: 0 });
  const gravel = scoreRide({ analysis: { ...base, smoothFrac: 0.8, roughFrac: 0, unpavedFrac: 0.2 }, retrace: 0 });
  assert.ok(gravel.parts.tarmac < brick.parts.tarmac);
});

test("withinDistanceGate accepts within tolerance and rejects beyond", () => {
  assert.equal(withinDistanceGate(41000, 40000), true);
  assert.equal(withinDistanceGate(47000, 40000), false);
  assert.equal(withinDistanceGate(47000, 40000, 0.25), true);
});

test("retraceFraction is ~0 for a densely-sampled straight line", () => {
  // The test that matters most. BRouter samples roughly every 18 m, so with 60 m
  // cells most consecutive points share a cell. Counting those as revisits scored
  // this exact input 1.000 — ordinary travel read as riding the same road twice.
  const straight = Array.from({ length: 400 }, (_, i) => [4, 52 + i * 0.0002]); // ~22 m apart
  assert.ok(retraceFraction(straight) < 0.05, `got ${retraceFraction(straight)}`);
});

test("retraceFraction barely changes when the same shape is sampled more densely", () => {
  // A measure of the road ridden must not depend on how finely the router
  // happened to report it.
  const ring = (n) => Array.from({ length: n }, (_, i) => {
    const a = (i / n) * 2 * Math.PI;
    return [4 + 0.02 * Math.cos(a), 52 + 0.02 * Math.sin(a)];
  });
  assert.ok(Math.abs(retraceFraction(ring(80)) - retraceFraction(ring(800))) < 0.1);
});
