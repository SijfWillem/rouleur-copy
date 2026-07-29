const test = require("node:test");
const assert = require("node:assert/strict");
const { rankCorridors, chooseTurnaround, chooseTurnarounds } = require("../lib.js");
const { buildCandidateWaypoints, SHAPE_VARIANTS, haversine } = require("../lib.js");
const { migrateProfilePref } = require("../lib.js");

const probe = (bearing, escapeM, lights = 0) => ({ bearing, analysis: { escapeM, lights } });

test("rankCorridors puts the cheapest escape first", () => {
  const ranked = rankCorridors([probe(0, 6000), probe(90, 1500), probe(180, 3000)], 40000);
  assert.deepEqual(ranked.map((c) => c.bearing), [90, 180, 0]);
});

test("rankCorridors drops bearings that never escape", () => {
  const ranked = rankCorridors([probe(0, null), probe(90, 2000)], 40000);
  assert.deepEqual(ranked.map((c) => c.bearing), [90]);
});

test("rankCorridors drops corridors too expensive for the target distance", () => {
  // 6 km out and 6 km back is 12 km of a 20 km ride — that's not a ride.
  assert.deepEqual(rankCorridors([probe(0, 6000)], 20000), []);
  assert.equal(rankCorridors([probe(0, 6000)], 40000).length, 1);
});

test("rankCorridors counts traffic lights against a corridor", () => {
  // Same distance, but one way out has three lights.
  const ranked = rankCorridors([probe(0, 2000, 3), probe(90, 2200, 0)], 40000);
  assert.equal(ranked[0].bearing, 90);
});

// ---------- rankCorridors: fallback when nothing clears ----------
// The spec promises "no corridor clears within the probe distance ->
// continue with the best available" — reachable on ordinary input (a target
// under 6 km, or a start point in a genuinely large town), not just an edge
// case, so it must actually produce a ranking instead of an empty array.
const urbanProbe = (bearing, stopsPerKm) => ({ bearing, analysis: { escapeM: null, lights: 0, stopsPerKm } });

test("rankCorridors falls back to ranking by probe lights per km when nothing escapes", () => {
  const ranked = rankCorridors([urbanProbe(0, 0.9), urbanProbe(90, 0.2), urbanProbe(180, 0.5)], 40000);
  assert.deepEqual(ranked.map((c) => c.bearing), [90, 180, 0], "quietest probed leg first");
  assert.ok(ranked.every((c) => c.escapeCost === null), "fallback entries are not real escape costs");
});

test("rankCorridors: the fallback never fires when at least one corridor genuinely escapes", () => {
  const ranked = rankCorridors([urbanProbe(0, 0.1), probe(90, 2000, 0)], 40000);
  assert.deepEqual(ranked.map((c) => c.bearing), [90], "the real escape wins, the urban one is dropped as usual");
});

test("rankCorridors: the too-expensive filter is not confused with the no-escape fallback", () => {
  // A corridor that DID escape but is too far for the target must still be
  // dropped outright, not treated as "nothing escaped".
  assert.deepEqual(rankCorridors([probe(0, 6000)], 20000), []);
});

test("chooseTurnaround prefers a landmark near the wanted distance", () => {
  const start = { lat: 52.37, lon: 4.895 };
  const candidates = [
    { name: "too close", lat: 52.39, lon: 4.895 },   // ~2 km
    { name: "just right", lat: 52.49, lon: 4.895 },  // ~13 km
    { name: "too far", lat: 52.75, lon: 4.895 },     // ~42 km
  ];
  const pick = chooseTurnaround({ start, bearing: 0, candidates, wantM: 13000, escapeM: 3000 });
  assert.equal(pick.name, "just right");
});

test("chooseTurnaround refuses landmarks inside the escape zone", () => {
  const start = { lat: 52.37, lon: 4.895 };
  const candidates = [{ name: "still in town", lat: 52.38, lon: 4.895 }]; // ~1.1 km
  assert.equal(chooseTurnaround({ start, bearing: 0, candidates, wantM: 12000, escapeM: 3000 }), null);
});

test("chooseTurnaround refuses landmarks outside the corridor", () => {
  const start = { lat: 52.37, lon: 4.895 };
  const candidates = [{ name: "wrong way", lat: 52.27, lon: 4.895 }]; // due south
  assert.equal(chooseTurnaround({ start, bearing: 0, candidates, wantM: 11000, escapeM: 2000 }), null);
});

test("chooseTurnaround tolerates an empty candidate list", () => {
  assert.equal(chooseTurnaround({ start: { lat: 52, lon: 4 }, bearing: 0, candidates: [], wantM: 1e4, escapeM: 0 }), null);
});

// ---------- chooseTurnarounds ----------

const MULTI_START = { lat: 52.37, lon: 4.895 };
const MULTI_CANDIDATES = [
  { name: "too close", lat: 52.39, lon: 4.895 },    // ~2 km — inside the escape zone
  { name: "second best", lat: 52.47, lon: 4.895 },  // ~11 km
  { name: "best", lat: 52.49, lon: 4.895 },          // ~13 km, closest to wantM
  { name: "wrong way", lat: 52.27, lon: 4.895 },     // due south — outside the sector
  { name: "third best", lat: 52.53, lon: 4.895 },    // ~18 km
];

test("chooseTurnarounds orders results by distance error, best first", () => {
  const picks = chooseTurnarounds({ start: MULTI_START, bearing: 0, candidates: MULTI_CANDIDATES, wantM: 13000, escapeM: 3000, limit: 3 });
  assert.deepEqual(picks.map((p) => p.name), ["best", "second best", "third best"]);
});

test("chooseTurnarounds respects the limit", () => {
  const picks = chooseTurnarounds({ start: MULTI_START, bearing: 0, candidates: MULTI_CANDIDATES, wantM: 13000, escapeM: 3000, limit: 1 });
  assert.equal(picks.length, 1);
  assert.equal(picks[0].name, "best");
});

test("chooseTurnarounds still excludes places inside the escape zone and outside the sector", () => {
  const picks = chooseTurnarounds({ start: MULTI_START, bearing: 0, candidates: MULTI_CANDIDATES, wantM: 13000, escapeM: 3000, limit: 10 });
  const names = picks.map((p) => p.name);
  assert.ok(!names.includes("too close"), "inside the escape zone");
  assert.ok(!names.includes("wrong way"), "outside the sector");
  assert.equal(names.length, 3);
});

test("chooseTurnarounds defaults to a single best pick, matching chooseTurnaround", () => {
  const picks = chooseTurnarounds({ start: MULTI_START, bearing: 0, candidates: MULTI_CANDIDATES, wantM: 13000, escapeM: 3000 });
  const single = chooseTurnaround({ start: MULTI_START, bearing: 0, candidates: MULTI_CANDIDATES, wantM: 13000, escapeM: 3000 });
  assert.equal(picks.length, 1);
  assert.deepEqual(picks[0], single);
});

const START = { lat: 52.37, lon: 4.895 };
const EXIT = { lat: 52.33, lon: 4.91 };
const TURN = { lat: 52.20, lon: 4.95 };

test("buildCandidateWaypoints threads start, turnaround and home", () => {
  const wps = buildCandidateWaypoints({ start: START, turnaround: TURN, variant: SHAPE_VARIANTS[0] });
  assert.equal(wps.length, 5);
  assert.deepEqual(wps[0], START);
  assert.deepEqual(wps[2], TURN);
  assert.deepEqual(wps[4], START);
});

test("buildCandidateWaypoints does not thread the ride through the city-exit point", () => {
  // Measured at integration: forcing the route through the probe's exit point
  // took a 40 km ride from 3 traffic lights to 18, because the exit sits off
  // the line to the turnaround and the router detours across town to touch it.
  const wps = buildCandidateWaypoints({ start: START, turnaround: TURN, variant: SHAPE_VARIANTS[0], exitPoint: EXIT });
  assert.equal(wps.length, 5, "an exitPoint argument must be ignored, not threaded");
  for (const wp of wps) assert.notDeepEqual(wp, EXIT);
});

test("buildCandidateWaypoints bows the two legs to opposite sides", () => {
  const wps = buildCandidateWaypoints({ start: START, turnaround: TURN, variant: SHAPE_VARIANTS[0] });
  const outVia = wps[1], retVia = wps[3];
  // The vias must straddle the start->turnaround line, not sit on top of each other.
  assert.ok(haversine(outVia.lat, outVia.lon, retVia.lat, retVia.lon) > 1000);
});

test("there are three shape variants, differing in fatness and in which way they bow", () => {
  assert.equal(SHAPE_VARIANTS.length, 3);
  const [lean, fat] = SHAPE_VARIANTS;
  assert.ok(fat.lensFrac > lean.lensFrac);
  assert.equal(lean.side * fat.side, -1);
  const a = buildCandidateWaypoints({ start: START, turnaround: TURN, variant: lean });
  const b = buildCandidateWaypoints({ start: START, turnaround: TURN, variant: fat });
  assert.ok(haversine(a[1].lat, a[1].lon, b[1].lat, b[1].lon) > 500, "variants must give different rides");
});

test("the third shape variant is fatter still, bowing far enough off-axis to force a distinct return road", () => {
  const third = SHAPE_VARIANTS[2];
  assert.ok(third.lensFrac > SHAPE_VARIANTS[1].lensFrac, "fattest of the three");
  const axis = haversine(START.lat, START.lon, TURN.lat, TURN.lon);
  const wps = buildCandidateWaypoints({ start: START, turnaround: TURN, variant: third });
  const outVia = wps[1], retVia = wps[3];
  assert.ok(haversine(outVia.lat, outVia.lon, retVia.lat, retVia.lon) > axis * 0.32 * 1.5,
    "the bow must be wide enough to plausibly force separate outbound/return roads");
});

test("buildCandidateWaypoints keeps the vias out on the way, not back at the pin", () => {
  const wps = buildCandidateWaypoints({ start: START, turnaround: TURN, variant: SHAPE_VARIANTS[1] });
  const axis = haversine(START.lat, START.lon, TURN.lat, TURN.lon);
  for (const via of [wps[1], wps[3]]) {
    assert.ok(haversine(START.lat, START.lon, via.lat, via.lon) > axis * 0.3,
      "a via that lands next to the start would drag the ride back into town");
  }
});

// ---------- Profile default migration ----------

test("migrateProfilePref moves users off the old fastbike default", () => {
  const out = migrateProfilePref({ profile: "fastbike", pace: "28" });
  assert.equal(out.profile, "niceroad");
  assert.equal(out.profileMigration, "niceroad-v1");
  assert.equal(out.pace, "28", "other preferences are untouched");
});

test("migrateProfilePref leaves a deliberate choice alone", () => {
  assert.equal(migrateProfilePref({ profile: "gravel" }).profile, "gravel");
  assert.equal(migrateProfilePref({ profile: "cyclelanes" }).profile, "cyclelanes");
});

test("migrateProfilePref defaults a first-time visitor to the nice profile", () => {
  assert.equal(migrateProfilePref({}).profile, "niceroad");
});

test("migrateProfilePref runs once and then stops interfering", () => {
  const once = migrateProfilePref({ profile: "fastbike" });
  const twice = migrateProfilePref({ ...once, profile: "fastbike" });
  assert.equal(twice.profile, "fastbike", "a later deliberate switch back must stick");
});

test("migrateProfilePref does not mutate its input", () => {
  const before = { profile: "fastbike" };
  migrateProfilePref(before);
  assert.equal(before.profile, "fastbike");
});

// ---------- buildCandidatePlan ----------
// The plan is what the generator's search breadth actually is: one entry per
// (corridor, shape) pair it will route. Parallel routing only helps if this
// list is allowed to grow, so it has explicit width knobs.
const { buildCandidatePlan } = require("../lib.js");

const corr = (bearing) => ({ bearing, analysis: { escapeM: 2000, lights: 3 } });
const variants = [{ lensFrac: 0.12, side: 1 }, { lensFrac: 0.2, side: -1 }, { lensFrac: 0.32, side: 1 }];

test("buildCandidatePlan pairs every kept corridor with every shape", () => {
  const plan = buildCandidatePlan({
    corridors: [corr(0), corr(90)], variants, maxCorridors: 4, turnaroundRanks: 2,
  });
  assert.equal(plan.length, 6);
  assert.deepEqual(plan.map((p) => p.corridor.bearing), [0, 0, 0, 90, 90, 90]);
  assert.deepEqual(plan.slice(0, 3).map((p) => p.variant), variants);
});

test("buildCandidatePlan caps how many corridors it will ride out along", () => {
  const plan = buildCandidatePlan({
    corridors: [corr(0), corr(60), corr(120), corr(180), corr(240)],
    variants, maxCorridors: 3, turnaroundRanks: 2,
  });
  assert.deepEqual([...new Set(plan.map((p) => p.corridor.bearing))], [0, 60, 120]);
});

test("buildCandidatePlan spreads shapes across turnarounds so they differ", () => {
  // Without this every shape for a corridor rides out to the same place and
  // the extra candidates are near-duplicates.
  const plan = buildCandidatePlan({
    corridors: [corr(0)], variants, maxCorridors: 4, turnaroundRanks: 3,
  });
  assert.deepEqual(plan.map((p) => p.turnaroundRank), [0, 1, 2]);
});

test("buildCandidatePlan cycles turnarounds when there are more shapes than ranks", () => {
  const plan = buildCandidatePlan({
    corridors: [corr(0)], variants, maxCorridors: 4, turnaroundRanks: 2,
  });
  assert.deepEqual(plan.map((p) => p.turnaroundRank), [0, 1, 0]);
});

test("buildCandidatePlan on no corridors plans nothing", () => {
  assert.deepEqual(buildCandidatePlan({ corridors: [], variants, maxCorridors: 4, turnaroundRanks: 2 }), []);
});
