# Nice Ride Generator Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make "drop a pin → generate rides" produce road-bike loops that leave the built-up area quickly, barely stop, stay on tarmac, and are ranked best-first.

**Architecture:** A tuned BRouter profile does the routing preference work (avoid town/traffic/lights, prefer signed cycle routes and smooth tarmac). Every quality metric is then read out of the routing response we already paid for — `WayTags`, `NodeTags`, `NodeCost` — so scoring costs no extra network requests. The generator becomes three phases: probe 6 bearings to find where open road actually starts, build candidate loops that begin at those exit points, score and rank them.

**Tech Stack:** Plain ES5-compatible browser JavaScript (no build, no bundler, no framework), BRouter's `.brf` profile DSL, Node's built-in `node:test` runner, Leaflet 1.9.4.

**Spec:** `docs/superpowers/specs/2026-07-28-nice-ride-generator-design.md`

## Global Constraints

- **No ES modules in web files.** `import`/`export` is blocked on `file://` origins and opening `index.html` directly is a supported way to run this app. Every new web file is a classic `<script>`, exposing top-level `function`/`const` declarations, with a `if (typeof module !== "undefined" && module.exports)` tail so Node can require it. Node-only developer scripts that the browser never loads (e.g. `tests/fixtures/capture.mjs`) may use ESM freely.
- **No new runtime or dev dependencies.** No `package.json`. Tests run with `node --test tests/*.test.js`.
- **All distances are metres.** Matches `state.distance` and `haversine`. Only display converts to km.
- **BRouter and Overpass are free public services.** Reuse `fetchReliable`; never more than 3 concurrent routing requests.
- **localStorage keys stay `pedalplotter.routes.v1` / `pedalplotter.prefs.v1`.** Existing saved routes and prefs must keep working.
- **Every new pure function goes in `lib.js`** and must be added to its `module.exports` tail.
- **`mac/build.sh` must copy every web file it bundles.** It lists files explicitly; a new file that isn't added there ships a broken Mac app.
- Profile ids referenced in code: `niceroad` (new default) and `cyclelanes` (existing).

## File Structure

| File | Responsibility |
|---|---|
| `profiles.js` *(create)* | BRouter profile sources as string constants: `CYCLELANES_BRF` (moved verbatim from `app.js`), `NICE_ROAD_BRF` (new), `CUSTOM_PROFILES` registry |
| `lib.js` *(modify)* | New pure functions: `parseWayTags`, `classifyWay`, `analyseRoute`, `retraceFraction`, `scoreRide`, `withinDistanceGate`, `rankCorridors`, `chooseTurnaround`, `buildCandidateWaypoints`, `migrateProfilePref`, `SCORE_WEIGHTS`, `SHAPE_VARIANTS`. (`pickSecondExit` was added in Task 7 and removed again at integration — see Task 9.) |
| `tests/fixtures/capture.mjs` *(create)* | Regenerates the fixtures from live BRouter. Network required, run on demand only |
| `tests/fixtures/*.json` *(create)* | Committed real BRouter `messages` arrays so tests stay offline and fast |
| `tests/analysis.test.js` *(create)* | Tests for `classifyWay` / `analyseRoute` / `retraceFraction` / `scoreRide` |
| `tests/generator.test.js` *(create)* | Tests for corridor ranking, turnaround choice, waypoint building, prefs migration |
| `app.js` *(modify)* | Profile registry, escape probing, rewritten `generateLoops`, card facts, escape-leg preview, prefs migration call |
| `index.html` *(modify)* | `profiles.js` script tag, new "Nice road ride" dropdown option |
| `style.css` *(modify)* | Card facts line, best-ride badge, escape-leg preview colour |
| `mac/build.sh` *(modify)* | Bundle `profiles.js` |
| `README.md` *(modify)* | Rewrite the generator section with the measured numbers |

---

### Task 1: `profiles.js` with the tuned road-bike profile

**Files:**
- Create: `profiles.js`
- Modify: `app.js` (remove `CYCLELANES_BRF`, generalise `resolveProfileParam`)
- Modify: `index.html` (script tag)
- Modify: `mac/build.sh`

**Interfaces:**
- Consumes: nothing.
- Produces: `CYCLELANES_BRF` (string), `NICE_ROAD_BRF` (string), `CUSTOM_PROFILES` (`{ cyclelanes: string, niceroad: string }`), and in `app.js` a generalised `resolveProfileParam(profileValue) -> Promise<string>` plus `customProfileIds` (`{[name]: string}`).

- [ ] **Step 1: Create `profiles.js` and move the existing profile into it**

Cut the `const CYCLELANES_PROFILE_ID = "cyclelanes";` line and the entire `const CYCLELANES_BRF = \`...\`;` template literal out of `app.js` (currently ~330 lines starting at the `// "Cycling lanes only (strict)"` comment) and paste the BRF **verbatim** into a new `profiles.js` with this wrapper:

```js
/* Rouleur — BRouter routing profiles.
 *
 * BRouter's public server accepts a one-off custom profile per
 * https://github.com/abrensch/brouter : POST the .brf source, get a generated
 * id back, then use that id like any named profile.
 *
 * These live as string constants rather than .brf files on purpose: fetch() is
 * blocked on file:// origins, and opening index.html directly is a supported
 * way to run this app.
 *
 * Loaded as a plain <script> before lib.js and app.js.
 */

const CYCLELANES_BRF = `...verbatim from app.js...`;

const NICE_ROAD_BRF = `...see Step 2...`;

// Profile select values that are custom uploads rather than BRouter built-ins.
const CUSTOM_PROFILES = {
  cyclelanes: CYCLELANES_BRF,
  niceroad: NICE_ROAD_BRF,
};

if (typeof module !== "undefined" && module.exports) {
  module.exports = { CYCLELANES_BRF, NICE_ROAD_BRF, CUSTOM_PROFILES };
}
```

- [ ] **Step 2: Add `NICE_ROAD_BRF`**

Start from a **copy of `CYCLELANES_BRF`** and apply exactly these changes. Everything else stays byte-identical.

Header comment — replace the leading `# *** Cycling lanes only (strict) ***` block with:

```
# *** Nice road ride ***
# *** Based on BRouter's stock "trekking" profile, tuned for road bikes:
# *** avoid towns, traffic, noise and traffic lights; prefer signed cycle
# *** routes, smooth tarmac, and green/waterside roads. Measured against
# *** fastbike on an Amsterdam -> polder leg: 1 traffic light instead of 7,
# *** stop-cost 20 instead of 140, 28% open country road instead of 0%.
```

In `---context:global`, change these assignments (keep the existing whitespace style):

| Variable | From | To |
|---|---|---|
| `consider_noise` | `false` | `true` |
| `consider_river` | `false` | `true` |
| `consider_forest` | `false` | `true` |
| `consider_town` | `false` | `true` |
| `consider_traffic` | `false` | `true` |
| `processUnusedTags` | `false` | `true` |

`stick_to_cycleroutes` is **already `true`** and must stay `true` — measured: 1 traffic light with it on, 15 with cycle routes ignored. `ignore_cycleroutes` stays `false`.

In `---context:way`, **delete the strict-mode hard exclusion** (it is the first branch of `assign costfactor`):

```
  #
  # STRICT MODE: hard-exclude anything that isn't dedicated cycling
  # infrastructure, before any of the usual scoring below runs.
  #
  if ( not isdedicatedcycleway ) then 10000

  else if ( and highway= not route=ferry ) then 10000
```

becomes:

```
  if ( and highway= not route=ferry ) then 10000
```

Also in `---context:way`, add the road-bike surface costs immediately **above** `assign costfactor`:

```
#
# Road-bike surface stance: brick and sett are miserable on 25 mm tyres, and
# gravel is out of the question. These are added into costfactor below.
#
assign brick_penalty   = if surface=paving_stones|sett|cobblestone|bricks then 1.5 else 0
assign gravel_penalty  = if isunpaved then 3.0 else 0
```

and add them to the `add` chain inside `assign costfactor`, directly after the existing `add town_penalty` line:

```
  add town_penalty
  add brick_penalty
  add gravel_penalty
```

In `---context:node`, raise the traffic-light cost from 20 to 120 — expensive but not forbidden, so a light is still crossed when there is genuinely no way round:

```
assign initialcost =
       if or highway=traffic_signals and highway=crossing crossing=traffic_signals then 120
```

Finally, extend the `dummyUsage` block in `---context:way` so BRouter reports the scenery classes in `WayTags` (it only reports tags a profile references):

```
assign dummyUsage = smoothness=
assign dummyUsage2 = estimated_town_class=
assign dummyUsage3 = estimated_forest_class=
assign dummyUsage4 = estimated_river_class=
assign dummyUsage5 = estimated_traffic_class=
assign dummyUsage6 = estimated_noise_class=
```

- [ ] **Step 3: Generalise the profile upload cache in `app.js`**

Replace the single-profile cache and `resolveProfileParam` with a registry-driven version:

```js
// Custom profiles (see profiles.js) are uploaded to BRouter's public server on
// first use and referenced by the id it returns. Cached per session, per profile.
const customProfileIds = {};

async function uploadCustomProfile(name) {
  const source = CUSTOM_PROFILES[name];
  const res = await fetchReliable(`${BROUTER}/profile`, { method: "POST", body: source });
  if (!res.ok) throw new Error(`couldn't reach the router to set up ${name} routing (${res.status})`);
  const data = await res.json();
  if (data.error || !data.profileid) throw new Error(data.error || `router rejected the ${name} profile`);
  return data.profileid;
}

// Resolves a `#profile` select value to the string BRouter's `profile=` param
// expects: a no-op for built-in named profiles, a lazy upload for custom ones.
async function resolveProfileParam(profileValue) {
  if (!CUSTOM_PROFILES[profileValue]) return profileValue;
  if (customProfileIds[profileValue]) return customProfileIds[profileValue];
  customProfileIds[profileValue] = await uploadCustomProfile(profileValue);
  return customProfileIds[profileValue];
}
```

In `routeVia`, replace the two `profile === CYCLELANES_PROFILE_ID` checks. The expiry retry becomes:

```js
  } catch (err) {
    // The uploaded custom profile may have expired server-side — re-upload once and retry.
    if (CUSTOM_PROFILES[profile]) {
      customProfileIds[profile] = null;
      resolvedProfile = await resolveProfileParam(profile);
      res = await fetchReliable(`${BROUTER}?lonlats=${lonlats}&profile=${encodeURIComponent(resolvedProfile)}${nogosQS}&alternativeidx=0&format=geojson`);
      if (!res.ok) throw new Error(`router returned ${res.status}`);
      data = await res.json();
    } else throw err;
  }
```

and the no-route error message becomes:

```js
    throw new Error(profile === "cyclelanes"
      ? "no dedicated cycle lane connects these points"
      : "no route found");
```

- [ ] **Step 4: Add the script tag and the build-script line**

`index.html`, before `lib.js`:

```html
  <script src="profiles.js"></script>
```

`mac/build.sh`, extend the existing copy:

```bash
cp "$SRC/index.html" "$SRC/style.css" "$SRC/profiles.js" "$SRC/lib.js" "$SRC/app.js" "$APP/Contents/Resources/web/"
```

- [ ] **Step 5: Verify both profiles still upload and route**

Run:

```bash
node -e "const p=require('./profiles.js'); console.log(Object.keys(p.CUSTOM_PROFILES), p.NICE_ROAD_BRF.length)"
```

Expected: `[ 'cyclelanes', 'niceroad' ]` and a length around 13000.

Then confirm BRouter accepts the new profile and that it beats `fastbike` on the reference leg:

```bash
node -e '
const { NICE_ROAD_BRF } = require("./profiles.js");
const LEG = "4.8952,52.3702|4.9150,52.2750";
const stats = (m) => {
  const h = m[0], iN = h.indexOf("NodeTags"), iC = h.indexOf("NodeCost");
  return { lights: m.slice(1).filter(r => /traffic_signals/.test(r[iN])).length,
           nodeCost: m.slice(1).reduce((a, r) => a + (parseFloat(r[iC]) || 0), 0) };
};
const route = async (p) => {
  const r = await fetch(`https://brouter.de/brouter?lonlats=${LEG}&profile=${p}&alternativeidx=0&format=geojson`);
  const d = await r.json();
  return stats(d.features[0].properties.messages);
};
(async () => {
  const up = await fetch("https://brouter.de/brouter/profile", { method: "POST", body: NICE_ROAD_BRF });
  const { profileid, error } = await up.json();
  if (!profileid) throw new Error("profile rejected: " + error);
  console.log("uploaded as", profileid);
  console.log("fastbike ", await route("fastbike"));
  console.log("niceroad ", await route(profileid));
})();
'
```

Expected: the upload succeeds, and `niceroad` reports **fewer lights and a lower nodeCost** than `fastbike`. If the profile is rejected, the error names the offending line — the `add` chain and the prefix syntax in `assign brick_penalty` are the likely culprits.

- [ ] **Step 6: Verify the app still boots and cycle-lane routing still works**

Serve the app (`preview_start` with the `rouleur` launch config, or `python3 -m http.server 8765`) and in the browser console:

```js
typeof CUSTOM_PROFILES === "object" && typeof NICE_ROAD_BRF === "string"
```

Expected: `true`, and no console errors.

- [ ] **Step 7: Commit**

```bash
git add profiles.js app.js index.html mac/build.sh
git commit -m "Move BRouter profiles to profiles.js and add the nice road-bike profile"
```

---

### Task 2: Capture real BRouter fixtures

**Files:**
- Create: `tests/fixtures/capture.mjs`
- Create: `tests/fixtures/fastbike.json`, `tests/fixtures/lowtraffic.json`, `tests/fixtures/niceroad.json`, `tests/fixtures/outandback.json`

**Interfaces:**
- Consumes: `CUSTOM_PROFILES.niceroad` from Task 1.
- Produces: fixture JSON of shape `{ profile: string, trackLength: number, messages: string[][], coords: number[][] }`, required by Tasks 3–6.

- [ ] **Step 1: Write the capture script**

```js
// Regenerates the BRouter fixtures used by the offline tests. Network required.
// Run on demand only:  node tests/fixtures/capture.mjs
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
const { NICE_ROAD_BRF } = createRequire(import.meta.url)("../../profiles.js");

const HERE = new URL(".", import.meta.url).pathname;
// Amsterdam centre -> the De Ronde Hoep polder: the reference leg from the spec.
const LEG = "4.8952,52.3702|4.9150,52.2750";
// A deliberate there-and-back for the retrace tests.
const OUT_AND_BACK = "4.8952,52.3702|4.9150,52.2750|4.8952,52.3702";

async function route(profile, lonlats = LEG) {
  const url = `https://brouter.de/brouter?lonlats=${lonlats}&profile=${profile}&alternativeidx=0&format=geojson`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${profile}: HTTP ${res.status}`);
  const feature = (await res.json()).features[0];
  return {
    profile,
    trackLength: parseFloat(feature.properties["track-length"]),
    messages: feature.properties.messages,
    coords: feature.geometry.coordinates,
  };
}

async function uploadNiceRoad() {
  const res = await fetch("https://brouter.de/brouter/profile", { method: "POST", body: NICE_ROAD_BRF });
  const data = await res.json();
  if (!data.profileid) throw new Error(`profile rejected: ${data.error}`);
  return data.profileid;
}

const save = (name, data) => {
  writeFileSync(`${HERE}${name}.json`, JSON.stringify(data, null, 1));
  console.log(`${name}.json  ${data.messages.length - 1} rows, ${Math.round(data.trackLength)} m`);
};

const niceId = await uploadNiceRoad();
save("fastbike", await route("fastbike"));
save("lowtraffic", await route("fastbike-lowtraffic"));
save("niceroad", await route(niceId));
save("outandback", await route(niceId, OUT_AND_BACK));
```

- [ ] **Step 2: Run it**

Run: `node tests/fixtures/capture.mjs`
Expected: four lines of output, four JSON files written. Each fixture should have 100+ rows.

- [ ] **Step 3: Sanity-check the captured data matches the spec's measurements**

```bash
node -e '
for (const f of ["fastbike","lowtraffic","niceroad"]) {
  const d = require("./tests/fixtures/" + f + ".json");
  const h = d.messages[0], iN = h.indexOf("NodeTags");
  const lights = d.messages.slice(1).filter(r => /traffic_signals/.test(r[iN])).length;
  console.log(f.padEnd(12), "lights:", lights, " km:", (d.trackLength/1000).toFixed(1));
}'
```

Expected: `niceroad` has clearly fewer lights than `fastbike`, which has fewer than `lowtraffic`. Exact counts will drift from the spec's table as OSM data changes, which is why the tests in Tasks 4 and 6 assert the *ordering* rather than absolute counts. **If the ordering doesn't hold, stop and report it** — it means the profile isn't doing what was measured during design, and Task 1 needs revisiting before building anything on top.

- [ ] **Step 4: Commit**

```bash
git add tests/fixtures
git commit -m "Add real BRouter route fixtures for offline metric tests"
```

---

### Task 3: `classifyWay`

**Files:**
- Modify: `lib.js`
- Create: `tests/analysis.test.js`

**Interfaces:**
- Consumes: nothing.
- Produces: `parseWayTags(str) -> {[key]: string}` and `classifyWay(str) -> { urbanish: boolean, open: boolean, surface: "smooth"|"rough"|"unpaved"|"unknown", forest: number|null, river: number|null }`. Used by `analyseRoute` in Task 4.

- [ ] **Step 1: Write the failing tests**

```js
// tests/analysis.test.js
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

test("classifyWay: an unclassified street with no speed limit is not open road", () => {
  // Measured: town streets tagged `unclassified` carry no maxspeed, and accepting
  // the class alone scored a town route 77% open against a country route's 42%.
  assert.equal(classifyWay("highway=unclassified surface=asphalt").open, false);
  assert.equal(classifyWay("highway=tertiary surface=asphalt maxspeed=50").open, false);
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
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test tests/analysis.test.js`
Expected: FAIL — `parseWayTags is not a function`.

- [ ] **Step 3: Implement in `lib.js`**

Add above the `// ---------- Route colouring ----------` section:

```js
// ---------- Way classification ----------
// BRouter reports each way's tags as a space-separated "k=v k=v" string in the
// messages table. These classifiers turn that into the handful of facts the
// ride scoring needs.
function parseWayTags(tags) {
  const out = {};
  const text = String(tags == null ? "" : tags).trim();
  if (!text) return out;
  for (const part of text.split(/\s+/)) {
    const eq = part.indexOf("=");
    if (eq > 0) out[part.slice(0, eq)] = part.slice(eq + 1);
  }
  return out;
}

// maxspeed comes in many shapes ("60", "NL:30", "30 mph") — take the number.
const speedOf = (value) => {
  const m = /(\d+)/.exec(value || "");
  return m ? +m[1] : null;
};

const SMOOTH_SURFACE = /^(asphalt|concrete|concrete:plates|chipseal|paved)$/;
const ROUGH_SURFACE = /^(paving_stones|sett|cobblestone|bricks|wood|metal)$/;
const UNPAVED_SURFACE = /^(unpaved|gravel|fine_gravel|compacted|ground|dirt|earth|grass|sand|mud|pebblestone|rock|clay)$/;
const BAD_SMOOTHNESS = /^(bad|very_bad|horrible|very_horrible|impassable)$/;
const URBAN_CLASS = new Set(["residential", "living_street", "service"]);
const OPEN_CLASS = new Set(["unclassified", "tertiary", "secondary"]);
const PATH_CLASS = new Set(["cycleway", "path"]);

// Facts about one way. `urbanish` means "still in town" — measured to be far
// more reliable than BRouter's estimated_town_class, which is suppressed on
// riverside roads and so is absent throughout canal cities like Amsterdam.
// `open` means "the kind of road you came out here for".
function classifyWay(tags) {
  const t = parseWayTags(tags);
  const highway = t.highway || "";
  const surface = (t.surface || "").toLowerCase();
  const rough = BAD_SMOOTHNESS.test(t.smoothness || "");

  let grade = "unknown";
  if (UNPAVED_SURFACE.test(surface)) grade = "unpaved";
  else if (ROUGH_SURFACE.test(surface)) grade = "rough";
  else if (SMOOTH_SURFACE.test(surface)) grade = rough ? "rough" : "smooth";
  else if (rough) grade = "rough";

  const speed = speedOf(t.maxspeed);
  const zoneSpeed = speedOf(t["zone:maxspeed"]);
  const urbanish = t.lit === "yes"
    || (speed !== null && speed <= 30)
    || (zoneSpeed !== null && zoneSpeed <= 30)
    || URBAN_CLASS.has(highway)
    || grade === "rough";

  // "Open road" needs an explicit rural speed limit, not just a rural-sounding
  // class: measured on the fixtures, `unclassified` streets inside towns carry
  // no maxspeed tag, so accepting the class alone scored fastbike's town route
  // 77% open against the tuned profile's 42% — backwards. Requiring >= 60 km/h
  // flips it to 18% vs 32%, matching the design measurement.
  // A cycleway needs no speed limit but must not be an urban sidepath, which
  // the urbanish test above (lit, 30-zones, brick) already excludes: measurement
  // showed cycleway share alone is worthless, the worse route had 54% of it.
  const open = !urbanish && (
    (OPEN_CLASS.has(highway) && speed !== null && speed >= 60)
    || (PATH_CLASS.has(highway) && grade === "smooth")
  );

  const classOf = (key) => (t[key] == null ? null : speedOf(t[key]));
  return { urbanish, open, surface: grade, forest: classOf("estimated_forest_class"), river: classOf("estimated_river_class") };
}
```

Add `parseWayTags, classifyWay,` to the `module.exports` tail.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/analysis.test.js`
Expected: PASS, 10 tests.

- [ ] **Step 5: Run the whole suite**

Run: `node --test tests/*.test.js`
Expected: all pass — the 41 existing tests plus the 10 new ones.

- [ ] **Step 6: Commit**

```bash
git add lib.js tests/analysis.test.js
git commit -m "Add way classification for ride scoring"
```

---

### Task 4: `analyseRoute`

**Files:**
- Modify: `lib.js`
- Modify: `tests/analysis.test.js`

**Interfaces:**
- Consumes: `classifyWay` (Task 3), fixtures (Task 2).
- Produces: `analyseRoute(messages) -> { totalM, lights, crossings, nodeCost, nodeCostPerKm, stopsPerKm, escapeM, exitPoint, openFrac, smoothFrac, roughFrac, unpavedFrac, scenery }`. `escapeM`/`exitPoint` are `null` when the route never clears town. Used by `scoreRide` (Task 6), corridor ranking (Task 7) and the generator (Task 9).

**Why `stopsPerKm` exists alongside `nodeCost`:** Task 1 raised the traffic-light node cost from 20 to 120, which makes `nodeCost` **profile-dependent** — measured, the tuned profile's single light costs 120 while `fastbike`'s seven lights cost 140, so the two are not comparable. `nodeCost` stays as reported information (it is BRouter's own verdict on a route within one profile), but the score must use `stopsPerKm = lights / km`, which counts real signal-controlled stops and means the same thing in every profile. Measured on the reference leg: `fastbike` 0.47/km, tuned 0.065/km, `fastbike-lowtraffic` 1.35/km.

- [ ] **Step 1: Write the failing tests**

Append to `tests/analysis.test.js`. Note the light assertions are deliberately
**relative, not absolute**: OSM data changes, so a hard-coded `=== 7` would
turn into a false failure the next time the fixtures are regenerated. The
ordering is the property that actually matters.

```js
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
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test tests/analysis.test.js`
Expected: FAIL — `analyseRoute is not a function`.

- [ ] **Step 3: Implement in `lib.js`**

```js
// ---------- Route analysis ----------
// Everything the ride scoring needs, read out of one BRouter response. No extra
// requests: WayTags carries surface/class/lit/maxspeed and the estimated_*
// scenery classes, NodeTags carries every traffic light and crossing, and
// NodeCost is BRouter's own price for stopping.
const ESCAPE_RUN_M = 1500; // a stretch this long with no lights and nothing urban means you're out

function emptyAnalysis() {
  return {
    totalM: 0, lights: 0, crossings: 0, nodeCost: 0, nodeCostPerKm: 0,
    escapeM: null, exitPoint: null,
    openFrac: 0, smoothFrac: 0, roughFrac: 0, unpavedFrac: 0, scenery: 0,
  };
}

function analyseRoute(messages) {
  if (!messages || messages.length < 2) return emptyAnalysis();
  const header = messages[0];
  const iDist = header.indexOf("Distance");
  const iWay = header.indexOf("WayTags");
  if (iDist < 0 || iWay < 0) return emptyAnalysis();
  const iLon = header.indexOf("Longitude");
  const iLat = header.indexOf("Latitude");
  const iNode = header.indexOf("NodeTags");
  const iNodeCost = header.indexOf("NodeCost");

  const a = emptyAnalysis();
  let openM = 0, smoothM = 0, roughM = 0, unpavedM = 0, sceneryM = 0, sceneryWeighted = 0;
  let runStartM = null, runStartAt = null, runM = 0;
  let prevLat = null, prevLon = null;

  for (let r = 1; r < messages.length; r++) {
    const row = messages[r];
    const d = parseFloat(row[iDist]) || 0;
    const way = classifyWay(row[iWay]);
    const nodeTags = iNode >= 0 ? row[iNode] || "" : "";
    const isLight = nodeTags.indexOf("traffic_signals") >= 0;
    const lat = iLat >= 0 ? parseFloat(row[iLat]) / 1000000 : null;
    const lon = iLon >= 0 ? parseFloat(row[iLon]) / 1000000 : null;

    if (isLight) a.lights++;
    if (nodeTags.indexOf("highway=crossing") >= 0) a.crossings++;
    if (iNodeCost >= 0) a.nodeCost += parseFloat(row[iNodeCost]) || 0;

    const startedAtM = a.totalM;
    a.totalM += d;
    if (way.open) openM += d;
    if (way.surface === "smooth") smoothM += d;
    else if (way.surface === "rough") roughM += d;
    else if (way.surface === "unpaved") unpavedM += d;
    if (way.forest != null || way.river != null) {
      sceneryWeighted += (((way.forest || 0) + (way.river || 0)) / 2) * d;
      sceneryM += d;
    }

    // Walk outward looking for the first sustained stretch that is neither
    // urban nor interrupted; its beginning is where the ride escapes town.
    if (a.escapeM === null) {
      if (!way.urbanish && !isLight) {
        if (runStartM === null) {
          runStartM = startedAtM;
          runStartAt = prevLat != null ? { lat: prevLat, lon: prevLon } : (lat != null ? { lat, lon } : null);
          runM = 0;
        }
        runM += d;
        if (runM >= ESCAPE_RUN_M) {
          a.escapeM = runStartM;
          a.exitPoint = runStartAt;
        }
      } else {
        runStartM = null;
        runStartAt = null;
        runM = 0;
      }
    }
    if (lat != null) { prevLat = lat; prevLon = lon; }
  }

  const km = a.totalM / 1000;
  a.nodeCostPerKm = km > 0 ? a.nodeCost / km : 0;
  // The score uses stopsPerKm, not nodeCost: node costs are set by the active
  // profile (the tuned one prices a light at 120, trekking at 20), so nodeCost
  // cannot be compared between profiles. Counted stops can.
  a.stopsPerKm = km > 0 ? a.lights / km : 0;
  if (a.totalM > 0) {
    a.openFrac = openM / a.totalM;
    a.smoothFrac = smoothM / a.totalM;
    a.roughFrac = roughM / a.totalM;
    a.unpavedFrac = unpavedM / a.totalM;
  }
  a.scenery = sceneryM > 0 ? sceneryWeighted / sceneryM / 6 : 0;
  // An escape run that never ended before the route did doesn't count.
  if (a.escapeM !== null && a.exitPoint === null) a.escapeM = null;
  return a;
}
```

Add `analyseRoute,` to the exports tail.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/analysis.test.js`
Expected: PASS. If the escape test fails with `escapeM === null`, print `analyseRoute(fixture("niceroad").messages)` and check whether `ESCAPE_RUN_M` is simply longer than the fixture's open stretches — the reference leg is only ~15 km, so it should contain one.

- [ ] **Step 5: Commit**

```bash
git add lib.js tests/analysis.test.js
git commit -m "Add route analysis: stops, escape distance, surface and scenery"
```

---

### Task 5: `retraceFraction`

**Files:**
- Modify: `lib.js`
- Modify: `tests/analysis.test.js`

**Interfaces:**
- Consumes: `haversine`.
- Produces: `retraceFraction(coords, cellM = 60) -> number` in 0..1, where `coords` is `[[lon, lat, ele?], ...]`. Used by `scoreRide` (Task 6).

- [ ] **Step 1: Write the failing tests**

```js
const { retraceFraction } = require("../lib.js");

test("retraceFraction is ~1 for a there-and-back", () => {
  // Every metre of road is ridden twice.
  const out = Array.from({ length: 60 }, (_, i) => [4, 52 + i * 0.0005]);
  const there = out.concat(out.slice().reverse());
  assert.ok(retraceFraction(there) > 0.9, retraceFraction(there));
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

test("retraceFraction is ~0 for a clean loop", () => {
  const ring = Array.from({ length: 80 }, (_, i) => {
    const a = (i / 80) * 2 * Math.PI;
    return [4 + 0.02 * Math.cos(a), 52 + 0.02 * Math.sin(a)];
  });
  assert.ok(retraceFraction(ring) < 0.1, retraceFraction(ring));
});

test("retraceFraction on a real out-and-back fixture is high", () => {
  assert.ok(retraceFraction(require("./fixtures/outandback.json").coords) > 0.7);
});

test("retraceFraction on a real one-way route is low", () => {
  assert.ok(retraceFraction(require("./fixtures/niceroad.json").coords) < 0.25);
});

test("retraceFraction handles degenerate input", () => {
  assert.equal(retraceFraction([]), 0);
  assert.equal(retraceFraction([[4, 52]]), 0);
  assert.equal(retraceFraction(null), 0);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test tests/analysis.test.js`
Expected: FAIL — `retraceFraction is not a function`.

- [ ] **Step 3: Implement in `lib.js`**

```js
// How much of a ride is covered twice. Two passes on purpose: counting cells
// first means a there-and-back scores ~1.0 ("all of it is retraced") rather
// than 0.5 ("half the distance was the second pass").
//
// The run-collapsing step is essential, not a nicety. BRouter returns points
// roughly every 18 m, so with 60 m cells about 92% of consecutive points land
// in the SAME cell — and counting those as revisits scored a perfectly straight
// line as 1.000 retraced, and a one-way route as 0.750. Collapsing consecutive
// same-cell entries first means only a genuine later return to a cell counts:
// straight line 0.000, one-way route 0.006, there-and-back 0.986.
function retraceFraction(coords, cellM = 60) {
  if (!coords || coords.length < 2) return 0;
  const degLat = cellM / 111320;
  const degLon = cellM / Math.max(1, 111320 * Math.abs(Math.cos(coords[0][1] * DEG)));
  const key = (c) => `${Math.round(c[1] / degLat)}:${Math.round(c[0] / degLon)}`;

  // Collapse runs: simply travelling through a cell is not revisiting it.
  const counts = new Map();
  let prevKey = null;
  for (const c of coords) {
    const k = key(c);
    if (k !== prevKey) counts.set(k, (counts.get(k) || 0) + 1);
    prevKey = k;
  }

  let total = 0, repeated = 0;
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1], b = coords[i];
    const d = haversine(a[1], a[0], b[1], b[0]);
    total += d;
    if ((counts.get(key(b)) || 0) > 1) repeated += d;
  }
  return total > 0 ? Math.min(1, repeated / total) : 0;
}
```

Add `retraceFraction,` to the exports tail.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/analysis.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib.js tests/analysis.test.js
git commit -m "Add retrace measurement for ride scoring"
```

---

### Task 6: `scoreRide` and the distance gate

**Files:**
- Modify: `lib.js`
- Modify: `tests/analysis.test.js`

**Interfaces:**
- Consumes: `analyseRoute` (Task 4), `retraceFraction` (Task 5).
- Produces: `SCORE_WEIGHTS` (object), `scoreRide({ analysis, retrace }) -> { score, parts }` where `parts` has keys `escape`, `stops`, `tarmac`, `openRoad`, `scenery`, `retrace`; and `withinDistanceGate(distance, targetM, tolerance = 0.15) -> boolean`. Used by the generator (Task 9).

- [ ] **Step 1: Write the failing tests**

```js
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
  assert.equal(clean - doubled, SCORE_WEIGHTS.retrace);
});

test("scoreRide never returns a component outside its weight", () => {
  const analysis = { totalM: 10000, lights: 0, crossings: 0, nodeCost: 0, nodeCostPerKm: 0, stopsPerKm: 0,
    escapeM: 0, exitPoint: { lat: 52, lon: 4 }, openFrac: 5, smoothFrac: 5,
    roughFrac: 0, unpavedFrac: 0, scenery: 5 };
  const { parts } = scoreRide({ analysis, retrace: 0 });
  assert.equal(parts.openRoad, SCORE_WEIGHTS.openRoad);
  assert.equal(parts.scenery, SCORE_WEIGHTS.scenery);
  assert.equal(parts.tarmac, SCORE_WEIGHTS.tarmac);
});

test("scoreRide's stops component uses counted stops, not BRouter's nodeCost", () => {
  // nodeCost is priced by whichever profile ran; stopsPerKm is comparable.
  const base = { totalM: 10000, lights: 0, crossings: 0, nodeCost: 9999, nodeCostPerKm: 999,
    stopsPerKm: 0, escapeM: 0, exitPoint: null, openFrac: 0, smoothFrac: 0, roughFrac: 0, unpavedFrac: 0, scenery: 0 };
  assert.equal(scoreRide({ analysis: base, retrace: 0 }).parts.stops, SCORE_WEIGHTS.stops);
  const stoppy = scoreRide({ analysis: { ...base, stopsPerKm: 1.0 }, retrace: 0 });
  assert.equal(stoppy.parts.stops, 0);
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
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test tests/analysis.test.js`
Expected: FAIL — `scoreRide is not a function`.

- [ ] **Step 3: Implement in `lib.js`**

```js
// ---------- Ride scoring ----------
// Weights are a deliberate statement of what "nice" means for a road bike:
// getting out of town and not stopping matter most. Tune here, in one place.
const SCORE_WEIGHTS = { escape: 30, stops: 25, tarmac: 20, openRoad: 15, scenery: 10, retrace: 15 };
const ESCAPE_FULL_M = 8000;      // escaping in 0 m scores full marks, 8 km scores none
// Traffic lights per km at which the stops score hits zero. Measured on the
// reference leg: tuned profile 0.065/km, fastbike 0.47/km, lowtraffic 1.35/km.
// Deliberately NOT BRouter's nodeCost, which each profile prices differently.
const STOPS_FULL_PER_KM = 1.0;

const clamp01 = (v) => Math.max(0, Math.min(1, v));

function scoreRide({ analysis, retrace = 0 }) {
  const parts = {
    escape: SCORE_WEIGHTS.escape * (analysis.escapeM == null ? 0 : clamp01(1 - analysis.escapeM / ESCAPE_FULL_M)),
    stops: SCORE_WEIGHTS.stops * clamp01(1 - (analysis.stopsPerKm || 0) / STOPS_FULL_PER_KM),
    tarmac: SCORE_WEIGHTS.tarmac * clamp01((analysis.smoothFrac || 0) - 0.5 * (analysis.roughFrac || 0) - 1.5 * (analysis.unpavedFrac || 0)),
    openRoad: SCORE_WEIGHTS.openRoad * clamp01(analysis.openFrac || 0),
    scenery: SCORE_WEIGHTS.scenery * clamp01(analysis.scenery || 0),
    retrace: -SCORE_WEIGHTS.retrace * clamp01(retrace),
  };
  let score = 0;
  for (const k of Object.keys(parts)) score += parts[k];
  return { score, parts };
}

// Distance is a gate, not a score: a lovely ride of the wrong length is no use.
function withinDistanceGate(distance, targetM, tolerance = 0.15) {
  if (!targetM) return true;
  return Math.abs(distance - targetM) / targetM <= tolerance;
}
```

Add `SCORE_WEIGHTS, scoreRide, withinDistanceGate,` to the exports tail.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/analysis.test.js`
Expected: PASS. **If the ranking test fails, stop and report it** — it means the fixtures don't reproduce the spec's measured ordering, and the weights or the fixtures need discussing, not silently adjusting.

- [ ] **Step 5: Run the whole suite**

Run: `node --test tests/*.test.js`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add lib.js tests/analysis.test.js
git commit -m "Add ride scoring with tunable weights"
```

---

### Task 7: Corridor ranking and turnaround choice

**Files:**
- Modify: `lib.js`
- Create: `tests/generator.test.js`

**Interfaces:**
- Consumes: `haversine`, `bearingFrom`, `analyseRoute` output shape.
- Produces:
  - `rankCorridors(probes, targetM) -> [{ bearing, analysis, escapeCost }]` sorted cheapest first, where `probes` is `[{ bearing, analysis }]`.
  - `pickSecondExit(ranked) -> corridor | null` — a genuinely different way home, or null. **Removed at integration**: once the exit point stopped being a waypoint there was no second exit to thread, and the bow geometry alone measured 5% retrace, so this had no consumer. Delete the function and its three tests when reaching Task 9's fix round.
  - `chooseTurnaround({ start, bearing, candidates, wantM, escapeM }) -> candidate | null`.
- Used by the generator (Task 9).

- [ ] **Step 1: Write the failing tests**

```js
// tests/generator.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const { rankCorridors, pickSecondExit, chooseTurnaround } = require("../lib.js");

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
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test tests/generator.test.js`
Expected: FAIL — `rankCorridors is not a function`.

- [ ] **Step 3: Implement in `lib.js`**

```js
// ---------- Escape corridors ----------
// A traffic light on the way out is worth this much extra detour: it is the
// stop-start riding, not the distance, that spoils the first few kilometres.
const LIGHT_COST_M = 400;
// A second way home is only worth it if it isn't much dearer than the best.
const SECOND_EXIT_TOLERANCE = 1.5;
// ...and only if it actually goes somewhere else.
const SECOND_EXIT_MIN_ANGLE = 45;
// Half the ride must not be spent escaping and coming back.
const MAX_ESCAPE_SHARE = 0.5;
const TURNAROUND_SECTOR = 42; // degrees either side of the corridor bearing

function rankCorridors(probes, targetM) {
  return (probes || [])
    .filter((p) => p && p.analysis && p.analysis.escapeM != null)
    .filter((p) => 2 * p.analysis.escapeM <= MAX_ESCAPE_SHARE * targetM)
    .map((p) => ({ ...p, escapeCost: p.analysis.escapeM + (p.analysis.lights || 0) * LIGHT_COST_M }))
    .sort((a, b) => a.escapeCost - b.escapeCost);
}

function pickSecondExit(ranked) {
  if (!ranked || ranked.length < 2) return null;
  const best = ranked[0];
  const budget = best.escapeCost * SECOND_EXIT_TOLERANCE;
  for (let i = 1; i < ranked.length; i++) {
    const c = ranked[i];
    const apart = Math.abs(((c.bearing - best.bearing + 540) % 360) - 180);
    if (c.escapeCost <= budget && apart >= SECOND_EXIT_MIN_ANGLE) return c;
  }
  return null;
}

// The place to ride out to: in the corridor, past the edge of town, and as
// close as possible to the distance that makes the loop come out right.
function chooseTurnaround({ start, bearing, candidates, wantM, escapeM }) {
  let best = null, bestErr = Infinity;
  for (const c of candidates || []) {
    const d = haversine(start.lat, start.lon, c.lat, c.lon);
    if (d <= (escapeM || 0)) continue;
    const b = bearingFrom(start, c);
    if (Math.abs(((b - bearing + 540) % 360) - 180) > TURNAROUND_SECTOR) continue;
    const err = Math.abs(d - wantM);
    if (err < bestErr) { bestErr = err; best = { ...c, d, b }; }
  }
  return best;
}
```

Add `rankCorridors, pickSecondExit, chooseTurnaround,` to the exports tail.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/generator.test.js`
Expected: PASS, 11 tests.

- [ ] **Step 5: Commit**

```bash
git add lib.js tests/generator.test.js
git commit -m "Add escape-corridor ranking and turnaround selection"
```

---

### Task 8: Candidate waypoint building

**Files:**
- Modify: `lib.js`
- Modify: `tests/generator.test.js`

**Interfaces:**
- Consumes: `haversine`, `bearingFrom`, `destPoint`.
- Produces: `SHAPE_VARIANTS` (array of `{ lensFrac, side }`) and `buildCandidateWaypoints({ start, turnaround, variant }) -> [{lat, lon}, ...]` of exactly 5 points: `[start, outVia, turnaround, retVia, start]`. The bow is computed on the **start -> turnaround** axis. The city-exit point is deliberately not a parameter that reaches the output. Used by the generator (Task 9).

- [ ] **Step 1: Write the failing tests**

```js
const { buildCandidateWaypoints, SHAPE_VARIANTS, haversine } = require("../lib.js");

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
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test tests/generator.test.js`
Expected: FAIL — `buildCandidateWaypoints is not a function`.

- [ ] **Step 3: Implement in `lib.js`**

```js
// Two ride shapes per corridor: one lean and bowing one way, one fatter and
// bowing the other, so the five presented options aren't all the same ride.
const SHAPE_VARIANTS = [
  { lensFrac: 0.12, side: 1 },
  { lensFrac: 0.20, side: -1 },
];

// A lens-shaped ride out to the turnaround and back on the other side.
//
// The city-exit point is deliberately NOT a waypoint here. Measured at
// integration: forcing the route through it took a 40 km ride from 3 traffic
// lights to 18. The exit point is discovered by a probe fired along its own
// bearing, so it sits off the line to the turnaround, and the router detours
// across town to touch it. Corridors are for choosing a *direction*; the
// route itself is left free to find its own way out.
function buildCandidateWaypoints({ start, turnaround, variant }) {
  const d = haversine(start.lat, start.lon, turnaround.lat, turnaround.lon);
  const theta = bearingFrom(start, turnaround);
  const width = variant.lensFrac * d;
  const mid = destPoint(start.lat, start.lon, theta, d * 0.5);
  const outVia = destPoint(mid.lat, mid.lon, theta + 90 * variant.side, width);
  const retVia = destPoint(mid.lat, mid.lon, theta - 90 * variant.side, width);
  return [start, outVia, turnaround, retVia, start];
}
```

Add `SHAPE_VARIANTS, buildCandidateWaypoints,` to the exports tail.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/generator.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib.js tests/generator.test.js
git commit -m "Add candidate ride geometry anchored on the city exit point"
```

---

### Task 9: Rewrite the generator

**Files:**
- Modify: `app.js` (replace `generateDestLoop`, `generateOpenCountryLoop`, `generateLoops`)

**Interfaces:**
- Consumes: `rankCorridors`, `chooseTurnaround`, `buildCandidateWaypoints`, `SHAPE_VARIANTS`, `analyseRoute`, `retraceFraction`, `scoreRide`, `withinDistanceGate` from `lib.js`; `snapNear` and `fetchCycleNetwork` (already in `app.js`, previously orphaned by this rewrite); `routeVia`, `fetchSights`, `fetchTowns`, `startPoint`, `destPoint`, `elevGainOf`, `sightsAlong`, `setGen`, `toast`, `renderOptionCard` from `app.js`.
- Produces: `genOptions` entries gaining `analysis`, `score`, `retrace`, `exitPoint`; `probeEscapeCorridors(start, targetM) -> Promise<ranked[]>`.

- [ ] **Step 1: Add the escape probing**

Insert above `generateLoops`:

```js
// ---------- Escape probing ----------
// Ride a short way out along each of six bearings and see where the town
// actually ends. Cheap: the probe response carries everything we need.
const PROBE_BEARINGS = 6;
const PROBE_MAX_M = 8000;
const GENERATE_DEADLINE_MS = 45000;

async function probeEscapeCorridors(start, targetM) {
  const reach = Math.min(PROBE_MAX_M, targetM * 0.25);
  const bearings = Array.from({ length: PROBE_BEARINGS }, (_, i) => (i * 360) / PROBE_BEARINGS);
  const probes = [];
  // Two at a time: BRouter is a free public service.
  for (let i = 0; i < bearings.length; i += 2) {
    const batch = bearings.slice(i, i + 2).map(async (bearing) => {
      const to = destPoint(start.lat, start.lon, bearing, reach);
      try {
        const route = await routeVia([start, to], el.profile.value);
        return { bearing, analysis: analyseRoute(route.messages) };
      } catch (e) {
        return null; // water, no through road — that bearing is simply out
      }
    });
    probes.push(...(await Promise.all(batch)));
  }
  return rankCorridors(probes.filter(Boolean), targetM);
}
```

- [ ] **Step 2: Replace `generateDestLoop` and `generateOpenCountryLoop` with one candidate builder**

Delete both functions and add:

```js
// Route one candidate and measure it. Returns null if it won't route.
// The corridor supplies only a bearing and the escape distance that keeps the
// turnaround beyond town — its exit point is never threaded into the route.
async function routeCandidate({ start, corridor, variant, targetM, places, wantM, networkPoints }) {
  const escapeM = corridor.analysis.escapeM;
  const turnaround = chooseTurnaround({ start, bearing: corridor.bearing, candidates: places, wantM, escapeM })
    || { ...destPoint(start.lat, start.lon, corridor.bearing, wantM), name: null, kind: "attraction" };
  const waypoints = buildCandidateWaypoints({ start, turnaround, variant });
  // "Add scenic cycle detours" — pull the two bow points onto signed cycle
  // junctions when the rider asked for it. Without this the checkbox is dead UI.
  if (networkPoints && networkPoints.length) {
    const tol = 0.6 * haversine(start.lat, start.lon, turnaround.lat, turnaround.lon) * variant.lensFrac + 800;
    waypoints[1] = snapNear(networkPoints, waypoints[1], tol) || waypoints[1];
    waypoints[3] = snapNear(networkPoints, waypoints[3], tol) || waypoints[3];
  }
  let route;
  try { route = await routeVia(waypoints, el.profile.value); }
  catch (e) { return null; }

  const analysis = analyseRoute(route.messages);
  const retrace = retraceFraction(route.coords);
  const { score, parts } = scoreRide({ analysis, retrace });
  return {
    ...route, waypoints, analysis, retrace, score, parts,
    bearing: corridor.bearing,
    // Reported by the route itself, for the card's "x km to open road" fact.
    exitPoint: analysis.exitPoint,
    town: turnaround.name || "open country",
    destKind: turnaround.kind || "town",
    dest: turnaround,
    gain: elevGainOf(route.coords),
  };
}
```

- [ ] **Step 3: Rewrite `generateLoops`**

```js
async function generateLoops() {
  const km = parseFloat(el.genDist.value);
  if (!(km > 0)) { setGen("Enter a target distance first.", true); return; }

  const targetM = km * 1000;
  const start = startPoint();
  const deadline = Date.now() + GENERATE_DEADLINE_MS;

  genOptions = [];
  el.genResults.innerHTML = "";
  clearSights();
  el.genBtn.disabled = true;
  el.genBtn.classList.add("busy");
  bounceStart();
  startGenLoadingAnim(start);
  const finish = () => { el.genBtn.disabled = false; el.genBtn.classList.remove("busy"); stopGenLoadingAnim(); };

  // 1 + 2. Which way is out of town, and where is worth riding to? These are
  // independent, and measured wildly asymmetric: six BRouter probes take about
  // 5 s (1.6 s each, two at a time) while the Overpass places lookup takes
  // ~29 s. Run sequentially they ate the whole 45 s budget and only three
  // candidates ever got routed. Overlapped, the probes hide inside the
  // Overpass wait. The two Overpass calls stay serialised with each other —
  // firing them together trips Overpass's concurrent-request limit.
  setGen(`Probing ${PROBE_BEARINGS} ways out of town…`);
  const [corridors, placeData] = await Promise.all([
    probeEscapeCorridors(start, targetM),
    (async () => {
      let places = [];
      try { places = await fetchSights(start, targetM * 0.6); } catch (e) { /* enhancement only */ }
      if (places.length < 10) {
        try { places = places.concat(await fetchTowns(start, targetM * 0.6)); } catch (e) { /* ditto */ }
      }
      let networkPoints = null;
      if (el.useNetwork.checked) {
        try {
          const np = await fetchCycleNetwork(start, targetM * 0.5);
          if (np.length >= 6) networkPoints = np;
        } catch (e) { /* best-effort: the ride works without it */ }
      }
      return { places, networkPoints };
    })(),
  ]);
  const places = placeData.places;
  const networkPoints = placeData.networkPoints;
  if (corridors.length < 2) {
    finish();
    setGen("Couldn't find a clear way out of town from here — try moving the START pin, or a longer distance.", true);
    toast("No good way out of town from this spot", "error");
    return;
  }
  // 3. Candidates: the best corridors, two shapes each.
  const plan = [];
  for (const corridor of corridors.slice(0, 3)) {
    for (const variant of SHAPE_VARIANTS) plan.push({ corridor, variant });
  }

  const scored = [];
  for (let i = 0; i < plan.length; i++) {
    if (Date.now() > deadline) { setGen("Taking too long — showing what's ready."); break; }
    setGen(`Plotting ride ${i + 1} of ${plan.length}…`);
    const { corridor, variant } = plan[i];
    // Aim the turnaround so the loop lands on target, then correct once.
    let wantM = Math.max(corridor.analysis.escapeM + 1000, targetM * 0.34);
    let candidate = await routeCandidate({ start, corridor, variant, targetM, places, wantM, networkPoints });
    if (candidate && candidate.distance > 0 && !withinDistanceGate(candidate.distance, targetM)) {
      wantM = Math.max(corridor.analysis.escapeM + 1000, Math.min(targetM * 0.55, wantM * targetM / candidate.distance));
      const retry = await routeCandidate({ start, corridor, variant, targetM, places, wantM, networkPoints });
      if (retry && Math.abs(retry.distance - targetM) < Math.abs(candidate.distance - targetM)) candidate = retry;
    }
    if (candidate) scored.push(candidate);
  }

  // 4. Gate on distance, rank on quality, keep the best five.
  let keep = scored.filter((c) => withinDistanceGate(c.distance, targetM));
  let relaxed = false;
  if (!keep.length) { keep = scored.filter((c) => withinDistanceGate(c.distance, targetM, 0.25)); relaxed = true; }
  keep.sort((a, b) => b.score - a.score);
  genOptions = keep.slice(0, 5);

  genOptions.forEach((opt, i) => {
    opt.sights = sightsAlong(opt.coords, places, 200)
      .filter((s) => s.name)
      .sort((a, b) => sightWeight(b.kind) - sightWeight(a.kind))
      .slice(0, 24);
    renderOptionCard(opt, i);
  });

  finish();
  if (!genOptions.length) {
    setGen("Couldn't plot rides here — try another spot or distance.", true);
    toast("No rides found here — try another spot or distance", "error");
    return;
  }
  const best = genOptions[0];
  const escapeKm = best.analysis.escapeM == null ? null : (best.analysis.escapeM / 1000).toFixed(1);
  setGen(`${genOptions.length} ride${genOptions.length > 1 ? "s" : ""} ready, best first`
    + (escapeKm ? ` · open road after ${escapeKm} km` : " · these stay fairly urban")
    + (relaxed ? " · distances are off target here" : ""));
  toast(`Best ride: ${(best.distance / 1000).toFixed(1)} km, ${best.analysis.lights} traffic light${best.analysis.lights === 1 ? "" : "s"}`, "success");
}
```

- [ ] **Step 4: Check it parses and the app still boots**

Run: `node --check app.js`
Expected: no output.

Then load the app in the browser and confirm no console errors.

- [ ] **Step 5: Generate a real ride**

In the browser console, with the map centred on Amsterdam:

```js
startMarker.setLatLng([52.3702, 4.8952]);
el.genDist.value = "40";
await generateLoops();
genOptions.map(o => ({ km: +(o.distance/1000).toFixed(1), score: Math.round(o.score),
  lights: o.analysis.lights, escapeKm: o.analysis.escapeM && +(o.analysis.escapeM/1000).toFixed(1),
  open: Math.round(o.analysis.openFrac*100) + "%", town: o.town }))
```

Expected: up to five options, sorted by descending `score`, the best with few lights and a small `escapeKm`. Record the output — Task 12 checks it against the acceptance criteria.

- [ ] **Step 6: Commit**

```bash
git add app.js
git commit -m "Rewrite the ride generator: escape probes, candidates, quality ranking"
```

---

### Task 10: Show the facts on the cards

**Files:**
- Modify: `app.js` (`renderOptionCard`, `showPreview`, `initMap`)
- Modify: `style.css`

**Interfaces:**
- Consumes: option objects from Task 9 (`analysis`, `score`, `exitPoint`).
- Produces: no new exports. Adds an `escapeLayer` Leaflet polyline.

- [ ] **Step 1: Rewrite `renderOptionCard`**

```js
function renderOptionCard(opt, i) {
  const a = opt.analysis || {};
  const lights = a.lights || 0;
  const escape = a.escapeM == null ? "stays urban" : `${(a.escapeM / 1000).toFixed(1)} km to open road`;
  const card = document.createElement("button");
  card.className = "route-card" + (i === 0 ? " route-best" : "");
  card.dataset.idx = String(i);
  card.innerHTML = `
    <div class="route-thumb">${miniThumb(opt.coords)}</div>
    <div class="route-meta">
      <span class="route-dist">${(opt.distance / 1000).toFixed(1)} km${i === 0 ? '<span class="route-badge">best</span>' : ""}</span>
      <span class="route-sub">${sightEmoji(opt.destKind)} <span class="chip">${escapeHTML(opt.town || "open country")}</span> · ⛰ ${Math.round(opt.gain)} m · ${compass(opt.bearing)}</span>
      <span class="route-facts">🚦 ${lights} · 🛣 ${escape} · ${Math.round((a.smoothFrac || 0) * 100)}% tarmac</span>
    </div>`;
  card.addEventListener("click", () => selectOption(i));
  card.addEventListener("mouseenter", () => showPreview(opt));
  card.addEventListener("mouseleave", hidePreview);
  el.genResults.appendChild(card);
}
```

- [ ] **Step 2: Draw the escape leg in the hover preview**

In `initMap`, next to `previewLayer`:

```js
  // The urban run-out of a previewed ride, so the boring bit is visible first.
  escapeLayer = L.polyline([], { color: "#d9483b", weight: 5, opacity: 0.8, dashArray: "1 6", lineCap: "round" }).addTo(map);
```

Declare `escapeLayer` alongside `previewLayer` in the layer `let` list, and update the preview functions:

```js
function showPreview(opt) {
  previewLayer.setLatLngs(opt.coords.map((c) => [c[1], c[0]]));
  // Highlight start -> exitPoint: everything before the ride gets good.
  const exit = opt.exitPoint;
  if (!exit || !opt.coords.length) { escapeLayer.setLatLngs([]); return; }
  const idx = findCoordIndices([{ lat: exit.lat, lon: exit.lon }], opt.coords)[0];
  escapeLayer.setLatLngs(opt.coords.slice(0, Math.max(2, idx + 1)).map((c) => [c[1], c[0]]));
}
function hidePreview() {
  previewLayer.setLatLngs([]);
  escapeLayer.setLatLngs([]);
}
```

- [ ] **Step 3: Style the facts line and the badge**

Append to the route-option-card section of `style.css`:

```css
/* Measured facts about a generated ride — the reason it ranked where it did. */
.route-facts {
  display: block; margin-top: 3px;
  font-size: 10.5px; letter-spacing: .01em; color: var(--muted);
}
.route-card.route-best { border-color: var(--go); }
.route-badge {
  margin-left: 6px; padding: 1px 6px; border-radius: 999px;
  background: var(--go); color: var(--bg);
  font-size: 9px; font-weight: 700; text-transform: uppercase; letter-spacing: .06em;
  vertical-align: middle;
}
```

- [ ] **Step 4: Verify in the browser**

Reload, generate rides from Amsterdam, then confirm:
- every card shows a `🚦 n · x.x km to open road · nn% tarmac` line
- the first card has a green border and a "best" badge
- hovering a card draws a red dashed stretch from START out to the exit point, with the rest of the loop in the normal preview colour

Take a screenshot to confirm the layout doesn't overflow the sidebar.

- [ ] **Step 5: Commit**

```bash
git add app.js style.css
git commit -m "Show ride quality facts on the generated option cards"
```

---

### Task 11: Make the nice profile the default

**Files:**
- Modify: `index.html` (dropdown option)
- Modify: `lib.js` (`migrateProfilePref`)
- Modify: `app.js` (`applyPrefs`)
- Modify: `tests/generator.test.js`

**Interfaces:**
- Consumes: nothing.
- Produces: `migrateProfilePref(prefs) -> prefs` (new object, never mutates the input).

**A robustness bug this task must also fix, found at integration.** If the
stored `profile` preference names something that is not an `<option>` in the
dropdown, `el.profile.value = p.profile` silently leaves the select's value as
the empty string. Every subsequent routing request then goes out with
`profile=`, BRouter answers **404**, and the entire app appears broken — the
generator reports "couldn't find a clear way out of town", manual routes fall
back to straight lines, and nothing anywhere says why. Observed exactly this
during integration testing.

This is a pre-existing bug, not one this feature introduced, but this task is
where profiles are touched and it becomes much more likely once a profile id is
added and a migration starts rewriting the stored value. `applyPrefs` must
validate the stored profile against the actual options and fall back to the
first one, so a bad or stale preference costs you the default instead of the app.

- [ ] **Step 1: Write the failing tests**

```js
const { migrateProfilePref } = require("../lib.js");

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
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test tests/generator.test.js`
Expected: FAIL — `migrateProfilePref is not a function`.

- [ ] **Step 3: Implement in `lib.js`**

```js
// "Nice road ride" becomes the default riding style — but anyone who has used
// the app before has the old default (fastbike) saved, and applyPrefs would
// restore it, so they'd never see the new behaviour and would reasonably
// conclude it was broken. Move exactly that case across, once, and leave every
// deliberate choice alone.
function migrateProfilePref(prefs) {
  const p = prefs || {};
  if (p.profileMigration === "niceroad-v1") return { ...p };
  const next = { ...p, profileMigration: "niceroad-v1" };
  if (!p.profile || p.profile === "fastbike") next.profile = "niceroad";
  return next;
}
```

Add `migrateProfilePref,` to the exports tail.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test tests/generator.test.js`
Expected: PASS.

- [ ] **Step 5: Wire it into the app**

`index.html` — add as the **first** option of `#profile` so it is the default for new visitors:

```html
            <option value="niceroad">Nice road ride 🌿</option>
```

`app.js` — in `applyPrefs`, run the migration, persist it, and never let a
stored profile that no longer exists leave the select empty:

```js
function applyPrefs() {
  const stored = loadPrefs();
  const p = migrateProfilePref(stored);
  if (p.profile !== stored.profile || p.profileMigration !== stored.profileMigration) {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch {}
  }
  if (p.routeName != null) el.routeName.value = p.routeName;
  // A stored profile that isn't in the dropdown would leave the select's value
  // as "", and every route would then be requested with `profile=` — BRouter
  // answers 404 and the whole app looks broken with nothing explaining why.
  // Fall back to the default instead.
  if (p.profile && [...el.profile.options].some((o) => o.value === p.profile)) {
    el.profile.value = p.profile;
  } else {
    el.profile.value = el.profile.options[0].value;
  }
  // ...rest of the existing body unchanged, reading from `p`
}
```

Verify it in the browser, since it cannot be unit-tested:

```js
localStorage.setItem("pedalplotter.prefs.v1", JSON.stringify({ profile: "no-such-profile" }));
location.reload();
// after reload — must be a real profile, never "":
el.profile.value
```

Add `profileMigration: loadPrefs().profileMigration,` to the object `savePrefs` writes, so saving prefs later doesn't drop the flag and re-trigger the migration.

- [ ] **Step 6: Verify the migration against a real stored preference**

In the browser console:

```js
localStorage.setItem("pedalplotter.prefs.v1", JSON.stringify({ profile: "fastbike", pace: "27" }));
location.reload();
// after reload:
[el.profile.value, JSON.parse(localStorage.getItem("pedalplotter.prefs.v1")).profileMigration, el.paceSlider.value]
```

Expected: `["niceroad", "niceroad-v1", "27"]`.

Then confirm a deliberate choice survives:

```js
el.profile.value = "gravel"; savePrefs(); location.reload();
el.profile.value  // "gravel"
```

- [ ] **Step 7: Commit**

```bash
git add lib.js app.js index.html tests/generator.test.js
git commit -m "Default to the nice road profile, migrating existing preferences once"
```

---

### Task 12: Calibrate against the acceptance criteria, then document

**Files:**
- Modify: `lib.js` (`SCORE_WEIGHTS` only, if calibration requires it)
- Modify: `README.md`

**Interfaces:**
- Consumes: everything above.
- Produces: recorded acceptance numbers; no new interfaces.

- [ ] **Step 1: Run the acceptance check**

Serve the app, then in the browser console:

```js
startMarker.setLatLng([52.3702, 4.8952]);
el.genDist.value = "40";
const t0 = performance.now();
await generateLoops();
const seconds = ((performance.now() - t0) / 1000).toFixed(1);
const inRondeHoep = (o) => o.coords.some(c => c[1] > 52.25 && c[1] < 52.30 && c[0] > 4.87 && c[0] < 4.96);
({
  seconds,
  best: { km: +(genOptions[0].distance/1000).toFixed(1), lights: genOptions[0].analysis.lights,
          escapeKm: genOptions[0].analysis.escapeM && +(genOptions[0].analysis.escapeM/1000).toFixed(1),
          openPct: Math.round(genOptions[0].analysis.openFrac*100),
          tarmacPct: Math.round(genOptions[0].analysis.smoothFrac*100) },
  anyRondeHoep: genOptions.some(inRondeHoep),
  all: genOptions.map(o => ({ score: Math.round(o.score), lights: o.analysis.lights, town: o.town })),
})
```

Acceptance, revised at integration on measured evidence and approved by the
project owner. The original targets (≤2 lights, ≥50% open, ≤5 km escape) were
derived from a **one-way 15 km leg that never returns**; a 40 km loop from
central Amsterdam must cross the city twice, and even the corrected geometry
gives 5 lights. These are the honest targets:

1. best option shows **≤6 traffic lights**
2. best option shows **≥40% open road**
3. best option's **retrace ≤10%** — the bow geometry measured 5%, and a route
   that doubles back on itself is the thing this replaced
4. **at least one** of the five crosses the De Ronde Hoep polder
   (52.25–52.30 N, 4.87–4.96 E) — the owner's named reference ride
5. generation completes in **under 45 s** (measured 28.9 s cold; ignore the
   9.2 s repeat, which only reflects the browser caching identical BRouter URLs)

Also fix while calibrating, carried from Task 9's review as a deferred minor:
`GENERATE_DEADLINE_MS` is only checked inside the per-candidate loop, never
after the probing+places phase. If that phase alone approaches the deadline on
a slow connection, the loop breaks on its first iteration and the rider gets
the same generic "couldn't plot rides here" as a genuinely hopeless start
point — a timeout masquerading as a routing failure. Give it its own message.

`escapeM` is **reported, not gated**: measurement showed it can favour an
arterial blast out of town over a pleasant one, so it informs the rider on the
card rather than deciding which rides qualify.

- [ ] **Step 2: Calibrate if a criterion misses**

Only `SCORE_WEIGHTS`, `ESCAPE_FULL_M`, `STOPS_FULL_PER_KM` and `LIGHT_COST_M` may be adjusted, and only with a reason tied to the observed output:

**Start from these three, measured at the end of Task 9.** All six candidates
were routed by hand from 52.3702, 4.8952 at a 40 km target with the tuned
profile, giving:

| dir | lensFrac | km | off target | passes 15% gate | lights | score |
|---|---|---|---|---|---|---|
| S | 0.12 | 44.3 | 11% | yes | 10 | 42 |
| S | 0.20 | 43.4 | 9% | yes | 7 | 37 |
| N | 0.12 | 59.0 | 48% | no | 37 | 30 |
| N | 0.20 | 59.8 | 49% | no | 31 | 35 |
| NE | 0.12 | 44.4 | 11% | yes | 18 | 46 |
| NE | 0.20 | 48.0 | 20% | no | 11 | 53 |

1. **Every candidate overshoots — not one undershoots.** With `escapeM` ≈ 6–7 km,
   `wantM = max(escapeM + 1000, targetM * 0.34)` resolves to 13.6 km, and a
   bowed there-and-back to 13.6 km measures 44 km against a 40 km target. The
   0.34 factor is simply wrong for this geometry; try ≈ 0.30 and re-measure.
   Fixing this alone should recover the dropped candidates, since three of the
   six are excluded purely for being long.
2. **The stops term is far too lenient: an 18-light ride outscores a 7-light
   one.** At `STOPS_FULL_PER_KM = 1.0`, 18 lights over 44 km (0.41/km) still
   keeps 60% of the stops points. A pleasant country ride measures 0.05–0.16
   lights/km. Try `STOPS_FULL_PER_KM ≈ 0.4` so 0.41/km scores ~0, and check the
   7-light ride then beats the 18-light one.
3. **The best ride is being thrown away by the distance gate.** NE/0.20 scored
   53 — the highest of all six, with 11 lights — and was rejected for being 20%
   long. Once (1) is fixed, re-check whether the 15% gate still discards the
   winner; if it does, that is an argument for widening the default tolerance
   rather than for accepting a worse ride.

Also worth checking, and left open deliberately: **corridor ranking does not
predict ride quality.** The N corridor ranked in the top three on probe escape
cost, then produced 59 km rides with 31–37 lights. A probe 8 km out may simply
not say much about a 40 km loop. If the numbers above cannot be reached by
weights, this is the next thing to question.

| Symptom | Adjustment |
|---|---|
| Best ride has too many lights | lower `STOPS_FULL_PER_KM` (see 2 above), or raise `SCORE_WEIGHTS.stops` |
| Fewer than five options offered | candidates are failing the distance gate — fix the `wantM` factor first (see 1 above) before touching the gate |
| Best ride dawdles in town before escaping | raise `SCORE_WEIGHTS.escape`, or lower `ESCAPE_FULL_M` |
| All five rides head the same way | that is expected and intended — the owner chose "best five, any direction" |
| Rides are pretty but rough | raise `SCORE_WEIGHTS.tarmac` |
| A whole direction produces awful rides | corridor ranking is mispredicting; consider scoring corridors on probe lights per km rather than escape distance |
| No ride reaches the polders | check `wantM` in `generateLoops`; the turnaround may be too close |

Re-run Step 1 after each change. Then re-run `node --test tests/*.test.js` — the fixture ranking test in Task 6 must still pass, since it encodes the measured improvement.

**If the criteria cannot be met by weight tuning, stop and report it rather than relaxing the criteria.**

- [ ] **Step 3: Update the README generator section**

Replace the "🎲 Generate a country ride" section with a description of the real behaviour: escape probing, the quality facts on each card, best-first ordering. Include the measured comparison table from the spec and the acceptance numbers actually observed in Step 1. Add "Nice road ride 🌿" to the riding-styles list, and note in **Notes & limits** that the profile is uploaded to BRouter's public server on first use.

- [ ] **Step 4: Full verification**

```bash
node --test tests/*.test.js
node --check lib.js && node --check app.js && node --check profiles.js
```

Expected: all tests pass, no syntax errors. Confirm the browser console is clean, and take a screenshot of the generated options.

- [ ] **Step 5: Commit**

```bash
git add lib.js README.md
git commit -m "Calibrate ride scoring and document the new generator"
```

---

## Self-Review Notes

Checked against the spec:

- **Profile changes** (`consider_*`, `stick_to_cycleroutes` staying true, surface costs, node cost 120, `dummyUsage`) → Task 1 Step 2, with exact line-level edits.
- **`classifyWay` / `analyseRoute` / `retraceFraction` / `scoreRide` / `SCORE_WEIGHTS`** → Tasks 3–6, each test-first, with the spec's `urbanish` and `open` definitions transcribed including the lit-cycleway counter-example.
- **`escapeM` semantics** (contiguous ≥1500 m, no lights, nothing urbanish, `exitPoint` = first coord, null when never escaping) → Task 4 Step 3.
- **Scenery as a distance-weighted mean of forest+river over 6** → Task 4 Step 3.
- **Corridor gate `2 × escapeM > 0.5 × targetM`** → Task 7, `MAX_ESCAPE_SHARE`, with a test at 20 km vs 40 km.
- **Second exit within 1.5× and genuinely different** → Task 7, `pickSecondExit`, plus a test that a 20° alternative is rejected. **Superseded at integration**: with the exit point no longer a waypoint there is no second exit to thread, and the bow alone measures 5% retrace, so the function was deleted in Task 9's fix round along with its three tests.
- **Two shape variants, lens applied to the exit→turnaround axis** → Task 8.
- **Turnaround beyond the exit point and within ±42°** → Task 7, `chooseTurnaround`.
- **Three phases, ~15 routing calls, ≤3 concurrent, 45 s deadline** → Task 9.
- **Card facts, best-first, escape leg in the preview** → Task 10.
- **Distance gate 15% relaxing to 25% with a label** → Task 9 Step 3 (`relaxed` flag in the status line).
- **Prefs migration** → Task 11.
- **Acceptance criteria and calibration** → Task 12.
- **`mac/build.sh` bundling `profiles.js`** → Task 1 Step 4.
- **Error handling table**: profile fallback is inherited from the existing `routeVia` retry (Task 1 Step 3); probe failures drop corridors (Task 9 Step 1); <2 corridors aborts with a message (Task 9 Step 3) — note this **differs from the spec**, which said fall back to the old sector generator. The old generator is deleted in Task 9, so falling back to it is impossible; an honest failure message is the deliberate substitute.

Two spec deviations, both intentional and noted above:

1. `scoreRide` takes `{ analysis, retrace }` rather than the spec's `{ analysis, distance, targetM, retrace }` — the distance gate is a separate pure function, `withinDistanceGate`, because it is a filter rather than part of the score.
2. The "fewer than 2 corridors" case reports failure instead of falling back to the removed sector generator.
