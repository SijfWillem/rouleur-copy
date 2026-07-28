const test = require("node:test");
const assert = require("node:assert/strict");
const { rankCorridors, chooseTurnaround } = require("../lib.js");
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

test("the two shape variants differ in fatness and in which way they bow", () => {
  assert.equal(SHAPE_VARIANTS.length, 2);
  const [lean, fat] = SHAPE_VARIANTS;
  assert.ok(fat.lensFrac > lean.lensFrac);
  assert.equal(lean.side * fat.side, -1);
  const a = buildCandidateWaypoints({ start: START, turnaround: TURN, variant: lean });
  const b = buildCandidateWaypoints({ start: START, turnaround: TURN, variant: fat });
  assert.ok(haversine(a[1].lat, a[1].lon, b[1].lat, b[1].lon) > 500, "variants must give different rides");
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
