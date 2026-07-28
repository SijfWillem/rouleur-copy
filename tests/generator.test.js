const test = require("node:test");
const assert = require("node:assert/strict");
const { rankCorridors, pickSecondExit, chooseTurnaround } = require("../lib.js");
const { buildCandidateWaypoints, SHAPE_VARIANTS, haversine } = require("../lib.js");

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

test("pickSecondExit finds a different way home when one is nearly as good", () => {
  const ranked = rankCorridors([probe(0, 2000), probe(180, 2400), probe(20, 2100)], 40000);
  const second = pickSecondExit(ranked);
  assert.equal(second.bearing, 180, "20 deg away is the same road out, 180 is a real alternative");
});

test("pickSecondExit returns null when every alternative is much worse", () => {
  const ranked = rankCorridors([probe(0, 1000), probe(180, 7000)], 40000);
  assert.equal(pickSecondExit(ranked), null);
});

test("pickSecondExit returns null when there is only one corridor", () => {
  assert.equal(pickSecondExit(rankCorridors([probe(0, 1000)], 40000)), null);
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

test("buildCandidateWaypoints threads start, exit, turnaround and home", () => {
  const wps = buildCandidateWaypoints({ start: START, exitPoint: EXIT, turnaround: TURN, variant: SHAPE_VARIANTS[0] });
  assert.equal(wps.length, 7);
  assert.deepEqual(wps[0], START);
  assert.deepEqual(wps[1], EXIT);
  assert.deepEqual(wps[3], TURN);
  assert.deepEqual(wps[5], EXIT, "no alternative given, so home the same way");
  assert.deepEqual(wps[6], START);
});

test("buildCandidateWaypoints returns home via the second exit when given one", () => {
  const other = { lat: 52.40, lon: 4.83 };
  const wps = buildCandidateWaypoints({ start: START, exitPoint: EXIT, turnaround: TURN, exitPoint2: other, variant: SHAPE_VARIANTS[0] });
  assert.deepEqual(wps[5], other);
});

test("buildCandidateWaypoints bows the two legs to opposite sides", () => {
  const wps = buildCandidateWaypoints({ start: START, exitPoint: EXIT, turnaround: TURN, variant: SHAPE_VARIANTS[0] });
  const outVia = wps[2], retVia = wps[4];
  // The vias must straddle the exit->turnaround line, not sit on top of each other.
  assert.ok(haversine(outVia.lat, outVia.lon, retVia.lat, retVia.lon) > 1000);
});

test("the two shape variants differ in fatness and in which way they bow", () => {
  assert.equal(SHAPE_VARIANTS.length, 2);
  const [lean, fat] = SHAPE_VARIANTS;
  assert.ok(fat.lensFrac > lean.lensFrac);
  assert.equal(lean.side * fat.side, -1);
  const a = buildCandidateWaypoints({ start: START, exitPoint: EXIT, turnaround: TURN, variant: lean });
  const b = buildCandidateWaypoints({ start: START, exitPoint: EXIT, turnaround: TURN, variant: fat });
  assert.ok(haversine(a[2].lat, a[2].lon, b[2].lat, b[2].lon) > 500, "variants must give different rides");
});

test("buildCandidateWaypoints keeps the vias out in the country, not back at the pin", () => {
  const wps = buildCandidateWaypoints({ start: START, exitPoint: EXIT, turnaround: TURN, variant: SHAPE_VARIANTS[1] });
  const exitToTurn = haversine(EXIT.lat, EXIT.lon, TURN.lat, TURN.lon);
  for (const via of [wps[2], wps[4]]) {
    assert.ok(haversine(START.lat, START.lon, via.lat, via.lon) > exitToTurn * 0.3,
      "a via that lands next to the start would drag the ride back into town");
  }
});
