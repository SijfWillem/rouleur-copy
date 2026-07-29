// Saved-route reconciliation, GPX output, share links. Run with: node --test tests/*.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  reconcileSavedRoutes, unsyncedRoutes,
  buildGPXDocument, decodeRouteHash, encodeRoutePayload,
} = require("../lib.js");

// --- Cloud sync must never be able to delete a ride that only exists locally.
// The old flow overwrote localStorage with whatever the cloud returned, so a
// failed upload silently destroyed the local copy.
test("reconcileSavedRoutes keeps a local route the cloud does not have", () => {
  const cloud = [{ id: "a", name: "Synced", createdAt: 2 }];
  const local = [{ id: "a", name: "Synced", createdAt: 2 }, { id: "b", name: "Local only", createdAt: 3 }];
  const merged = reconcileSavedRoutes(cloud, local);
  assert.deepEqual(merged.map((r) => r.id), ["b", "a"], "newest first, local-only survives");
});

test("reconcileSavedRoutes marks cloud-backed routes as synced and local-only ones as not", () => {
  const merged = reconcileSavedRoutes(
    [{ id: "a", createdAt: 1 }],
    [{ id: "b", createdAt: 2 }]
  );
  const byId = Object.fromEntries(merged.map((r) => [r.id, r]));
  assert.equal(byId.a.synced, true);
  assert.notEqual(byId.b.synced, true);
});

test("reconcileSavedRoutes prefers the cloud copy of a route present in both", () => {
  const merged = reconcileSavedRoutes(
    [{ id: "a", name: "Cloud name", createdAt: 1 }],
    [{ id: "a", name: "Stale local name", createdAt: 1 }]
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0].name, "Cloud name");
});

test("unsyncedRoutes is what survives sign-out", () => {
  const kept = unsyncedRoutes([
    { id: "a", synced: true },
    { id: "b" },
    { id: "c", synced: false },
  ]);
  assert.deepEqual(kept.map((r) => r.id), ["b", "c"]);
});

// --- GPX
const coords = [[4.0, 52.0, 10], [4.001, 52.0, 12], [4.002, 52.0, 11]];

test("buildGPXDocument escapes the route name", () => {
  const gpx = buildGPXDocument({ name: `Ride & <b>Co</b>`, coords, eles: [10, 12, 11], cues: [], time: "2026-01-01T00:00:00Z" });
  assert.ok(gpx.includes("Ride &amp; &lt;b&gt;Co&lt;/b&gt;"));
  assert.ok(!gpx.includes("<b>Co</b>"));
});

test("buildGPXDocument writes one trkpt per coordinate, with elevation", () => {
  const gpx = buildGPXDocument({ name: "Ride", coords, eles: [10, 12, 11], cues: [], time: "2026-01-01T00:00:00Z" });
  assert.equal((gpx.match(/<trkpt /g) || []).length, 3);
  assert.equal((gpx.match(/<ele>/g) || []).length, 3);
});

test("buildGPXDocument omits elevation entirely when there is none", () => {
  const gpx = buildGPXDocument({ name: "Ride", coords, eles: null, cues: [], time: "2026-01-01T00:00:00Z" });
  assert.ok(!gpx.includes("<ele>"));
});

test("buildGPXDocument only emits a cue <rte> when there are cues", () => {
  const bare = buildGPXDocument({ name: "Ride", coords, eles: null, cues: [], time: "2026-01-01T00:00:00Z" });
  assert.ok(!bare.includes("<rte>"));
  const withCues = buildGPXDocument({
    name: "Ride", coords, eles: null, time: "2026-01-01T00:00:00Z",
    cues: [{ lat: 52, lon: 4, text: "Turn left", dir: "left" }],
  });
  assert.ok(withCues.includes("<rte>"));
  assert.ok(withCues.includes("Turn left"));
});

// --- Share links
test("a share payload survives a round trip through the URL hash", () => {
  const payload = {
    s: [52.37, 4.895], w: [[52.38, 4.9], [52.39, 4.91]],
    l: 1, p: "fastbike", n: "Sunday spin",
  };
  const decoded = decodeRouteHash(encodeRoutePayload(payload));
  assert.deepEqual(decoded, {
    start: { lat: 52.37, lon: 4.895 },
    waypoints: [{ lat: 52.38, lon: 4.9 }, { lat: 52.39, lon: 4.91 }],
    loop: true, profile: "fastbike", name: "Sunday spin",
  });
});

test("share links survive non-ASCII route names", () => {
  const decoded = decodeRouteHash(encodeRoutePayload({ s: [52, 4], w: [], l: 0, p: "gravel", n: "Café ronde 🚲" }));
  assert.equal(decoded.name, "Café ronde 🚲");
});

test("decodeRouteHash rejects junk instead of throwing", () => {
  assert.equal(decodeRouteHash("not-base64!!"), null);
  assert.equal(decodeRouteHash(encodeRoutePayload({ nope: true })), null);
});
