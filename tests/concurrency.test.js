const test = require("node:test");
const assert = require("node:assert/strict");
const { runInBatches } = require("../lib.js");

const tick = (ms) => new Promise((r) => setTimeout(r, ms));

test("runInBatches returns one result per item, in input order", async () => {
  const out = await runInBatches([1, 2, 3, 4, 5], 2, async (n) => n * 10);
  assert.deepEqual(out, [10, 20, 30, 40, 50]);
});

test("runInBatches keeps input order when workers finish out of order", async () => {
  // First item is the slowest, so completion order is the reverse of input order.
  const out = await runInBatches([30, 20, 10], 3, async (ms) => {
    await tick(ms);
    return ms;
  });
  assert.deepEqual(out, [30, 20, 10]);
});

test("runInBatches passes the item's original index to the worker", async () => {
  const seen = [];
  await runInBatches(["a", "b", "c"], 2, async (item, i) => { seen.push([item, i]); });
  assert.deepEqual(seen.sort(), [["a", 0], ["b", 1], ["c", 2]]);
});

test("runInBatches never runs more than `concurrency` workers at once", async () => {
  let inFlight = 0, peak = 0;
  await runInBatches([1, 2, 3, 4, 5, 6, 7], 3, async () => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await tick(5);
    inFlight--;
  });
  assert.equal(peak, 3, `peak concurrency was ${peak}`);
});

test("runInBatches treats a nonsense concurrency as one at a time", async () => {
  let inFlight = 0, peak = 0;
  await runInBatches([1, 2, 3], 0, async () => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await tick(5);
    inFlight--;
  });
  assert.equal(peak, 1);
});

test("runInBatches stops before the next batch when shouldStop turns true", async () => {
  const ran = [];
  const out = await runInBatches([1, 2, 3, 4, 5, 6], 2, async (n) => { ran.push(n); return n; }, {
    shouldStop: () => ran.length >= 2,
  });
  // First batch of two runs; the check before batch two ends it.
  assert.deepEqual(ran, [1, 2]);
  assert.deepEqual(out, [1, 2], "returns only what actually ran");
});

test("runInBatches runs nothing when shouldStop is true from the start", async () => {
  const ran = [];
  const out = await runInBatches([1, 2, 3], 2, async (n) => { ran.push(n); }, {
    shouldStop: () => true,
  });
  assert.deepEqual(ran, []);
  assert.deepEqual(out, []);
});

test("runInBatches preserves nulls so the caller can filter them", async () => {
  const out = await runInBatches([1, 2, 3], 2, async (n) => (n === 2 ? null : n));
  assert.deepEqual(out, [1, null, 3]);
});

test("runInBatches turns a rejected worker into null instead of losing the batch", async () => {
  const out = await runInBatches([1, 2, 3], 3, async (n) => {
    if (n === 2) throw new Error("no route found");
    return n;
  });
  assert.deepEqual(out, [1, null, 3]);
});

test("runInBatches on an empty list resolves to an empty list", async () => {
  assert.deepEqual(await runInBatches([], 4, async () => 1), []);
});
