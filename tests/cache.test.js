const test = require("node:test");
const assert = require("node:assert/strict");
const {
  geoCacheKey, cachedPayload, putCacheEntry, OVERPASS_TTL_MS,
} = require("../lib.js");

// ---------- geoCacheKey ----------
// The old in-memory caches keyed on `lat.toFixed(2),lon.toFixed(2)@round(r/bucket)`.
// That bucketing is what makes a cache hit likely at all, so it has to survive.

test("geoCacheKey buckets starts a hundred-odd metres apart to the same key", () => {
  // Both round to 52.37,4.90 — ~130 m apart in latitude, ~60 m in longitude.
  const a = geoCacheKey("sights", 52.3702, 4.8952, 24000, 3000);
  const b = geoCacheKey("sights", 52.3714, 4.8961, 24000, 3000);
  assert.equal(a, b);
});

test("geoCacheKey misses when the start straddles a grid boundary", () => {
  // Inherent to rounding onto a fixed grid: 4.8948 and 4.8952 are 30 m apart
  // but land in different cells. Worth recording — the cost is one cache miss,
  // and pretending otherwise would make the two tests above look stronger
  // than they are.
  const a = geoCacheKey("sights", 52.37, 4.8948, 24000, 3000);
  const b = geoCacheKey("sights", 52.37, 4.8952, 24000, 3000);
  assert.notEqual(a, b);
});

test("geoCacheKey separates starts in different ~1 km cells", () => {
  const a = geoCacheKey("sights", 52.3702, 4.8952, 24000, 3000);
  const b = geoCacheKey("sights", 52.4102, 4.8952, 24000, 3000);
  assert.notEqual(a, b);
});

test("geoCacheKey separates the three query kinds at the same spot", () => {
  const sights = geoCacheKey("sights", 52.37, 4.89, 24000, 3000);
  const towns = geoCacheKey("towns", 52.37, 4.89, 24000, 3000);
  const network = geoCacheKey("network", 52.37, 4.89, 24000, 3000);
  assert.equal(new Set([sights, towns, network]).size, 3);
});

test("geoCacheKey separates radii that fall in different buckets", () => {
  const small = geoCacheKey("sights", 52.37, 4.89, 24000, 3000);
  const large = geoCacheKey("sights", 52.37, 4.89, 42000, 3000);
  assert.notEqual(small, large);
});

test("geoCacheKey shares a key across radii inside one bucket", () => {
  const a = geoCacheKey("sights", 52.37, 4.89, 24000, 3000);
  const b = geoCacheKey("sights", 52.37, 4.89, 24400, 3000);
  assert.equal(a, b);
});

// ---------- cachedPayload ----------

test("cachedPayload returns the data while the entry is inside its TTL", () => {
  const entry = { at: 1000, data: [{ lat: 52.1, lon: 4.1 }] };
  assert.deepEqual(cachedPayload(entry, 1000 + 5000, 10000), [{ lat: 52.1, lon: 4.1 }]);
});

test("cachedPayload returns null once the entry is older than its TTL", () => {
  const entry = { at: 1000, data: [{ lat: 52.1, lon: 4.1 }] };
  assert.equal(cachedPayload(entry, 1000 + 10001, 10000), null);
});

test("cachedPayload rejects entries written by a clock ahead of ours", () => {
  // A future timestamp would otherwise look fresh forever.
  const entry = { at: 50000, data: [{ lat: 52.1, lon: 4.1 }] };
  assert.equal(cachedPayload(entry, 1000, 10000), null);
});

test("cachedPayload returns null for missing or malformed entries", () => {
  assert.equal(cachedPayload(undefined, 1000, 10000), null);
  assert.equal(cachedPayload(null, 1000, 10000), null);
  assert.equal(cachedPayload({ data: [] }, 1000, 10000), null, "no timestamp");
  assert.equal(cachedPayload({ at: 1000 }, 1000, 10000), null, "no data");
  assert.equal(cachedPayload({ at: "soon", data: [] }, 1000, 10000), null, "bad timestamp");
  assert.equal(cachedPayload({ at: 1000, data: "nope" }, 1000, 10000), null, "data not an array");
});

test("cachedPayload keeps a legitimately empty result", () => {
  // "Overpass says there is nothing here" is a real answer worth caching —
  // re-querying it every time is exactly the 29 s we are trying to avoid.
  assert.deepEqual(cachedPayload({ at: 1000, data: [] }, 1000, 10000), []);
});

test("OVERPASS_TTL_MS is a couple of weeks, not minutes", () => {
  const days = OVERPASS_TTL_MS / 86400000;
  assert.ok(days >= 7 && days <= 60, `expected 7–60 days, got ${days}`);
});

// ---------- putCacheEntry ----------

test("putCacheEntry stores the payload under its key with a timestamp", () => {
  const next = putCacheEntry({}, "sights:52.37,4.89@8", [{ lat: 1, lon: 2 }], 4242, 4);
  assert.deepEqual(next["sights:52.37,4.89@8"], { at: 4242, data: [{ lat: 1, lon: 2 }] });
});

test("putCacheEntry does not mutate the store it was given", () => {
  const store = {};
  putCacheEntry(store, "a", [1], 1, 4);
  assert.deepEqual(store, {});
});

test("putCacheEntry evicts the oldest entry once the cap is reached", () => {
  let store = {};
  store = putCacheEntry(store, "oldest", [1], 100, 3);
  store = putCacheEntry(store, "middle", [2], 200, 3);
  store = putCacheEntry(store, "newest", [3], 300, 3);
  store = putCacheEntry(store, "fourth", [4], 400, 3);

  assert.deepEqual(Object.keys(store).sort(), ["fourth", "middle", "newest"]);
});

test("putCacheEntry refreshing an existing key does not grow the store", () => {
  let store = {};
  store = putCacheEntry(store, "a", [1], 100, 2);
  store = putCacheEntry(store, "b", [2], 200, 2);
  store = putCacheEntry(store, "a", [99], 300, 2);

  assert.equal(Object.keys(store).length, 2);
  assert.deepEqual(store.a, { at: 300, data: [99] });
});

test("putCacheEntry drops malformed neighbours rather than counting them", () => {
  // A half-written or hand-edited localStorage blob should not be able to
  // squeeze out good entries, nor survive as an un-evictable undated record.
  const store = { junk: "not an entry", stale: { data: [1] } };
  const next = putCacheEntry(store, "good", [1], 500, 2);
  assert.deepEqual(Object.keys(next), ["good"]);
});
