# Nice ride generator — design

**Date:** 2026-07-28
**Status:** approved, ready for implementation planning

## Problem

Rouleur's headline feature is "drop a pin, get nice road-bike rides". It doesn't
deliver that. Generated rides leave the pin along whatever BRouter thinks is
fastest, which in a city means arterials and traffic lights, and they wander
through suburbs before finding open road.

The root cause is the objective function. `generateDestLoop` scores candidates
on **distance error alone**:

```js
const err = Math.abs(route.distance - targetM) / targetM;
if (err < bestErr) { bestErr = err; best = {...} }
```

Nothing in the generator knows about traffic lights, road surface, or whether
the ride has left the built-up area. Destinations are chosen by distance band
and compass sector only; via-points are placed geometrically at ±90° off the
midpoint. A landmark 8 km away in a neighbouring suburb is treated exactly like
one 8 km out in the polders.

## Goals

1. Rides get out of the built-up area quickly and deliberately, and the ride
   card says how far that took.
2. Minimal stop-start riding: few traffic lights, crossings and give-ways
   anywhere on the ride.
3. Smooth tarmac. Brick, sett and gravel are actively avoided — road-bike tyres.
4. Prefer green and waterside roads where the router can tell, and prefer the
   signed regional cycle network — measured to be the low-stop asphalt option
   in the reference area, and the user's named reference ride (De Ronde Hoep)
   is one.
5. The five presented options are the five *best* rides, ranked, in any
   direction.

## Non-goals

- No external route services. No API keys, no accounts, no scraping. BRouter
  and OpenStreetMap only. (Checked: no keyless "nice routes near this pin" API
  exists. cycle.travel, The Ride Atlas and BikeGPX are websites with GPX
  downloads; OpenRouteService needs a key; Strava/Komoot/RideWithGPS need OAuth
  and restrict redistribution.)
- Not building a nice-road segment graph and stitching loops from it. Higher
  ceiling, much bigger build — revisit only if scoring proves insufficient.
- No hill-seeking. The reference riding area is flat; not asked for.
- Not explicitly routing knooppunt-to-knooppunt as a backbone. The profile
  *prefers* the signed network (measured below — it is the low-stop asphalt
  option here), but chaining specific junctions stays the existing "scenic
  cycle detours" opt-in.

## Evidence

Measured before designing — Amsterdam centre (4.8952, 52.3702) to the polders
(4.9300, 52.2700), identical endpoints, three profiles:

| profile | km | min | lights | crossings | nodeCost | open 60/80 road | asphalt |
|---|---|---|---|---|---|---|---|
| `fastbike` (current generator default) | 14.9 | 42 | 7 | 38 | 140 | 0% | 62% |
| `fastbike-lowtraffic` ("Quiet country roads") | 14.1 | 40 | 19 | 37 | 380 | 0% | 54% |
| trekking + `consider_town/traffic/forest/river` | 15.9 | 44 | **1** | **11** | **20** | **28%** | 55% |

One extra kilometre and two minutes buys one traffic light instead of seven,
a third of the crossings, and 28% of the ride on open country road instead of
none. Note that the profile currently labelled "Quiet country roads" is the
*worst* option for stop-start riding.

### Signed cycle routes are a feature, not a problem

The user named **De Ronde Hoep** as their reference for a nice ride. It is a
signed regional route: 58 `rcn` knooppunten relations run through that polder.
The 871 ways carrying them are **465 asphalt vs 128 brick and only 2 gravel**,
and **458 of 871 are car-free** (`highway=cycleway` or `motor_vehicle=no`).

Amsterdam centre → the polder (4.9150, 52.2750), same tuned profile, cycle-route
preference toggled:

| | km | lights | nodeCost | asphalt | brick | cycleway | rural 60/80 |
|---|---|---|---|---|---|---|---|
| `stick_to_cycleroutes=true` | 15.3 | **1** | **20** | 57% | 16% | 18% | 28% |
| `ignore_cycleroutes=true` | 15.5 | **15** | **300** | 57% | 23% | 54% | 12% |

So the profile **prefers signed routes** (`stick_to_cycleroutes = true`,
`ignore_cycleroutes = false`). The surface costs still reject the ~16% brick
stretches, which is the right division of labour: route membership doesn't
decide quality, surface and stops do.

Note the trap in the last two columns. Ignoring signed routes yields *more*
`highway=cycleway` (54% vs 18%) — but the urban-sidepath kind that halts at
every junction, hence 15 lights. "Is it a cycleway" says nothing on its own;
"is it lit / 30 km/h / brick" is what separates an urban sidepath from a polder
lane.

Two assumptions were tested and **disproven**:

- **`estimated_town_class` is unusable here.** BRouter suppresses it on roads
  tagged with `estimated_river_class`/`estimated_forest_class`. Every central
  Amsterdam street carries `estimated_river_class=6` (canals), so town class is
  absent from the response. The reliable "still in town" signature is instead
  `lit=yes`, `maxspeed<=30`, `zone:maxspeed<=30`, `highway=residential|living_street|service`,
  and `surface=paving_stones|sett|cobblestone`.
- **"Urban fraction" is a bad quality signal.** The *better* route scored
  higher on it (39% vs 14%), because avoiding arterials means using quiet
  residential lanes. Only a time-ordered escape measure and open-road share
  capture the intent, so urban fraction is deliberately not scored.

Confirmed available in the routing response, at no extra request cost:

- `WayTags` — `highway`, `surface`, `smoothness`, `maxspeed`, `lit`, and (with
  `processUnusedTags` plus a `dummyUsage` reference) `estimated_forest_class`,
  `estimated_river_class`, `estimated_noise_class`, `estimated_traffic_class`.
- `NodeTags` — every `highway=traffic_signals`, `highway=crossing`,
  `crossing=traffic_signals`, `traffic_calming`.
- `NodeCost` — BRouter's own cost for stopping (420 total on one probe leg).
  Reported for information only, **not** used for scoring: the tuned profile
  prices a traffic light at 120 where stock profiles use 20, so `nodeCost` is
  profile-dependent and cannot be compared between profiles. Scoring counts
  actual lights per km instead.

This is why scoring needs no second data source: the metrics ride along inside
a response the generator already pays for.

## Architecture

```
generateLoops()
 ├ Phase 1 · Escape probes
 │    6 bearings, every 60°, each a single route:
 │      start → destPoint(bearing, max(2×ESCAPE_RUN_M, min(8 km, 0.25 × target)))
 │    (the floor exists so a short target still probes far enough to clear the
 │    1500 m escape-run threshold at all — below it no probe could qualify by
 │    construction)
 │    analyseRoute() on each → escapeM + exitPoint
 │    ⇒ corridors ranked by escape cost. If NOT ONE bearing escaped town at
 │      all within its probe reach, rank the raw probes by lights/km instead
 │      and use those — an honest "stays urban" fallback rather than an empty
 │      list. Otherwise, corridors whose escape is too expensive for the
 │      target are dropped: reject when 2 × escapeM > 0.5 × targetM (otherwise
 │      a 20 km ride would be nothing but getting out of town and back)
 ├ Phase 2 · Candidates
 │    best 3 corridors × 3 shape variants, spread across the top 2 turnarounds
 │    per corridor (chooseTurnarounds, ranked by |distance − wantM|):
 │      [start, outVia, turnaround, retVia, start]
 │    outVia / retVia bow off the start→turnaround axis.
 │    The 3 variants are {lensFrac 0.12, bow left}, {lensFrac 0.20, bow
 │    right} and {lensFrac 0.32, bow left} — lean, fat, fatter still. Variants
 │    0 and 2 ride to the best-scoring turnaround, variant 1 to the runner-up,
 │    so not every shape shares one destination
 │    turnaround: a landmark or town when Overpass provides one that is
 │    *beyond the edge of town* (farther from start than the corridor's
 │    escapeM) and within ±42° of the corridor bearing; else a synthetic
 │    point on that bearing
 │    optionally snap the two bow points onto signed cycle junctions, when
 │    the rider ticks "Add scenic cycle detours"
 │    analyseRoute + scoreRide each; Newton-step the turnaround distance to
 │    converge on the target
 └ Phase 3 · Rank
      sort by score, keep the best 5, render cards best-first
```

**The exit point is never a waypoint.** This was the design's central mistake,
found only by running the whole thing end to end. Threading the ride through the
probe's measured exit point was supposed to make the escape deliberate; instead
it made rides far worse, because the exit is discovered by a probe fired along
its *own* bearing and therefore sits off the line to the turnaround — so the
router detours across town to touch it. Splitting one generated candidate into
its legs:

| leg | km | traffic lights |
|---|---|---|
| start → exit only | 6.3 | 1 |
| exit → turnaround only | 6.0 | 0 |
| start → turnaround → start, no vias at all | 24.6 | 3 |
| as generated, exit threaded in | 39.7 | 14 |
| start → exit → turn → exit → start | 36.0 | 18 |

Rows three and five share a turnaround and differ only in whether the exit is
forced: 3 lights becomes 18. Corridors therefore choose a *direction* only, and
the route is left free to find its own way out. Measured on the corrected
geometry: 5 lights, 39% open road, 5% retrace, composite 43 against the old 38.
A "second exit" for the homeward leg lost its purpose along with the waypoint
and was removed; the bow alone gets retrace to 5%.

Request budget: ~6 probes + ~6 candidates + ~3 distance retries ≈ **15 routing
calls**, the same as today's 5 sectors × 3 attempts. At most 2–3 concurrent —
BRouter is a free public service. Overpass is still called once for landmark
names: cached, non-blocking, degrading to "open country" as it does today.

## Components

### `profiles.js` (new)

Plain script holding BRouter profile sources as string constants:
`CYCLELANES_BRF` (moved verbatim out of `app.js`) and `NICE_ROAD_BRF` (new).
Rationale: `app.js` currently embeds 330 lines of a foreign language; a second
profile would make it 660. It stays a string constant rather than a `.brf` file
because `fetch()` is blocked on `file://` origins and opening `index.html`
directly is a supported way to run this app.

`NICE_ROAD_BRF`, derived from BRouter's `trekking` base:

- `consider_town`, `consider_traffic`, `consider_noise` → true
- `consider_forest`, `consider_river` → true
- `stick_to_cycleroutes` → **true**, `ignore_cycleroutes` → false (measured: 1
  traffic light instead of 15 — see evidence above)
- `processUnusedTags` → true, plus `dummyUsage` assignments referencing
  `estimated_forest_class`, `estimated_river_class`, `estimated_noise_class`,
  `estimated_traffic_class` so they are reported in `WayTags`
- surface: heavy cost on unpaved/gravel/sand/ground; real cost on
  `paving_stones`/`sett`/`cobblestone`; preference for `asphalt` and
  `smoothness=good|excellent`
- node context: `highway=traffic_signals` initial cost raised from 20 to ~120 —
  expensive but not forbidden, so a light is still crossed when unavoidable
- way costs: prefer `unclassified`/`tertiary`; mild penalty on `residential`
  and on `primary`/`trunk`

Starting values, calibrated during implementation against the acceptance
criteria below.

### `lib.js` additions (pure, unit-tested)

| Function | Contract |
|---|---|
| `classifyWay(tags)` | `{ urbanish, open, surface: "smooth"\|"rough"\|"unpaved"\|"unknown", forest, river }` from one `WayTags` string |
| `analyseRoute(messages)` | `{ totalM, lights, crossings, nodeCost, nodeCostPerKm, stopsPerKm, escapeM, exitPoint, openFrac, smoothFrac, roughFrac, unpavedFrac, scenery }` |
| `retraceFraction(coords)` | share of distance on 60 m grid cells visited more than once |
| `scoreRide({ analysis, retrace })` | `{ score, parts }` |
| `SCORE_WEIGHTS` | the weights below, in one place, tunable |

All distances are **metres**, matching the rest of the codebase (`state.distance`,
`haversine`); only display converts to km. `nodeCostPerKm` is
`nodeCost / (totalM / 1000)`.

`escapeM` is the cumulative distance, walking the route from its start, at the
beginning of the first **contiguous ≥1500 m** stretch containing no
traffic-light node and no `urbanish` segment. `exitPoint` is that stretch's
first coordinate — a real point on the road, reported on the card as the "x km
to open road" fact, but **never threaded back in as a waypoint** (see below —
forcing the route through it made things worse). If no such stretch exists,
both are `null` and the candidate counts as "never escapes".

`scenery` is the distance-weighted mean of `estimated_forest_class` and
`estimated_river_class` **over the tagged distance only**, divided by 6 to land
in 0–1. Segments carrying neither tag are excluded from both numerator and
denominator rather than counted as zero — otherwise a route would be punished
for BRouter's tagging gaps rather than for being ugly. A profile that does not
request those tags at all (any stock profile) therefore scores 0, which is
correct: nothing is known about its scenery. Measured: 99.8% of the reference
leg is tagged under the tuned profile, 0% under `fastbike`.

`smoothFrac` / `roughFrac` / `unpavedFrac` follow the same rule: each is a
proportion of **graded distance only** (`smoothM + roughM + unpavedM`), not of
`totalM`. Ways with no explicit smooth/rough/unpaved surface tag ("unknown")
are excluded from both numerator and denominator. Without this, the niceroad
fixture's 25.3% untagged distance dragged the card's "% tarmac" fact down to
62% for a route the surface panel calls 99% paved, 0% unpaved; with it, 83%.

`urbanish` is true when any of: `lit=yes`, `maxspeed<=30`, `zone:maxspeed<=30`,
`highway` in {`residential`, `living_street`, `service`}, or `surface` in
{`paving_stones`, `sett`, `cobblestone`}.

`open` is true when **not** `urbanish` **and** either:

- `highway` in {`unclassified`, `tertiary`, `secondary`} **carrying an explicit
  `maxspeed` of 60 km/h or more** — `primary`/`trunk` excluded as busy. The
  speed requirement was added during implementation on measured evidence: town
  streets tagged `unclassified` carry no `maxspeed`, and accepting the class
  alone scored a town route 77% open against a country route's 42% — backwards.
  Requiring ≥60 flips it to 18% vs 32%; or
- `highway` in {`cycleway`, `path`} **and** `surface` in {`asphalt`,
  `concrete`, `concrete:plates`} — the car-free asphalt polder lanes, which are
  the best road-bike surface in the reference area (18% of the winning route).

The `urbanish` test is what keeps this honest: an urban sidepath is normally
`lit=yes` or alongside a 30 zone or brick-surfaced, so it fails the first
condition. Measurement showed `highway=cycleway` alone is worthless as a
quality signal — the *worse* route had 54% cycleway against the better one's
18%.

### Scoring

```
escape     15 × clamp(1 − escapeM/8000, 0, 1)                  escapeM null → 0
stops      25 × 1 / (1 + stopsPerKm/0.15)                       traffic lights per km
tarmac     20 × clamp(smoothFrac − 0.5×roughFrac − 1.5×unpavedFrac, 0, 1)
openRoad   22 × openFrac
scenery    10 × scenery
retrace   −23 × retraceFraction
```

Positive components total 92 (15+25+20+22+10); retrace is a separate penalty,
not a slice of the same 100. `escape` carries the smallest weight of the
positive components deliberately: it is a reported fact, not a gate, and can
favour an arterial blast out of town over a pleasant ride (measured: an
arterial scores 12.79 escape points against a tuned profile's 6.27), so the
points it used to carry (30, the largest weight of any component) went to
`openRoad` and `retrace` instead — the two components the acceptance criteria
actually measure.

`stops` uses a saturating curve, not a linear clamp: a linear
`clamp(1 − stopsPerKm/FULL, 0, 1)` scores every candidate above `FULL` as
exactly zero, so a 17-light and a 26-light ride become indistinguishable on
the feature's headline metric. `1/(1+stopsPerKm/HALF)` never flattens — it
always keeps a gradient toward fewer lights, however bad the ride already is.
`HALF = 0.15` is the point at which a pleasant country ride's 0.05–0.16
lights/km gives up half its marks.

Distance gate, applied after the Newton retries and before scoring: reject
candidates more than 15% from target. If that leaves nothing, relax to 25% and
label the actual distance on the card.

### `app.js` changes

- `resolveProfileParam` generalised: the single `cycleLanesProfileId` cache
  becomes a map keyed by profile name, over a `CUSTOM_PROFILES` registry
  (`{ cyclelanes: CYCLELANES_BRF, niceroad: NICE_ROAD_BRF }`). The existing
  re-upload-once-on-expiry retry in `routeVia` applies to both.
- Generator section replaced: `probeEscapeCorridors()`,
  `buildCandidateWaypoints()`, rewritten `generateLoops()`. The old
  `generateDestLoop` / `generateOpenCountryLoop` distance-only search is
  removed; `buildTownLoopWaypoints`' lens geometry is reused for the
  out-in-the-country vias.
- `renderOptionCard` gains the facts line: `🚦 1 · 2.4 km to open road · 96% tarmac`,
  best-first ordering, badge on the top card.
- Hover preview draws the escape leg (start → exitPoint) in a distinct colour,
  so the urban part is visible before committing.
- Progress text reflects the phases: "Probing 6 ways out of town…",
  "Plotting ride 3 of 6…".

### `index.html` / `style.css`

New riding-style option **"Nice road ride 🌿"**, made the default, so manually
drawn routes benefit too. `profiles.js` script tag before `lib.js`. Card-facts
and escape-leg styling.

### `mac/build.sh`

Bundle `profiles.js` alongside `lib.js` and `app.js`.

## Error handling

| Failure | Behaviour |
|---|---|
| Profile upload rejected / BRouter unreachable | Fall back to stock `trekking`, toast the user. Scoring still works; only the `estimated_*` scenery signals go missing, and since that affects every candidate equally the ranking stays valid |
| Custom profile expired server-side | Existing re-upload-once retry in `routeVia` |
| A probe bearing won't route (water, no through road) | Corridor dropped. If fewer than 2 corridors route at all (almost no bearing works, e.g. mostly surrounded by water), generation fails outright with an explicit message — there is no sector-based fallback generator to hand off to (it was removed when the corridor-based generator replaced it) |
| No corridor escapes town within the (floored) probe distance | `rankCorridors` falls back to ranking the raw probes by lights/km instead of returning nothing; generation proceeds normally and the status line reads "N rides ready, best first · these stay fairly urban" |
| Nothing inside the 15% distance gate | Relax to 25%, label the real distance on the card |
| Overpass landmark lookup fails | Unchanged: cards read "open country" |
| Slow overall | New ~45 s generation deadline: present whatever has scored, rather than hanging |
| No candidate at all | Existing "Couldn't plot rides here" message |

## Testing

**Unit** (`node --test tests/*.test.js`), using real captured BRouter responses trimmed
to their `messages` arrays in `tests/fixtures/`:

- `analyseRoute(fastbike).lights === 7`; `analyseRoute(tuned).lights === 1`
- `analyseRoute(tuned).escapeM` is a number; `openFrac` ≈ 0.28
- `scoreRide(tuned) > scoreRide(fastbike) > scoreRide(lowtraffic)`
- `retraceFraction`: ≈1.0 on an out-and-back, ≈0 on a clean loop
- `classifyWay`: brick street → `urbanish` + `rough`; 60 km/h unclassified
  asphalt → `open` + `smooth`; unlit asphalt cycleway → `open`; **lit** asphalt
  cycleway → not `open` (urban sidepath); empty tags → all false/unknown
- Edge cases: empty `messages`, response with no `NodeTags` values, response
  without the `estimated_*` columns (scenery → 0, no crash)

**Acceptance** (live network, verified in the browser after implementation, and
reported back with the actual numbers — not part of `node --test`, which must
stay offline and fast):

From 52.3702, 4.8952 with a 40 km target:

1. The winning option shows **≤6 traffic lights**.
2. The winning option shows **≥40% open road**.
3. The winning option's **retrace ≤10%**.
4. At least one of the five crosses the De Ronde Hoep polder
   (52.25–52.30 N, 4.87–4.96 E) — the user's named reference for a nice ride.
5. Generation completes in under 45 s. Task 12 measured **31.1 s and 35.7 s**
   cold on the finished generator (an earlier 28.9 s figure came from before
   the candidate-diversity fix wave added a third shape variant and a second
   turnaround per corridor, and is stale). An even earlier 13.6 s figure came
   from a pre-fix run and a repeat run measured 9.2 s only because the browser
   had the identical BRouter URLs cached — neither of those is a fair
   baseline either. Most of the elapsed time is the Overpass places lookup,
   which the probes hide inside via `Promise.all`.

These numbers were revised at integration, with the owner's approval. The
original targets (≤2 lights, ≥50% open, ≤5 km escape) were derived from the
reference **one-way** leg — which never has to come home. Any 40 km loop from
central Amsterdam crosses the city twice, and even the corrected geometry gives
5 lights, so the original bar was unreachable by construction rather than by
poor tuning. `escapeM` moved from a gate to a reported fact for the same honesty
reason: measurement showed it can favour an arterial blast out of town over a
pleasant ride, so it belongs on the card, not in the qualification.

If the weights don't produce this, they get calibrated until they do — and if
calibration can't reach it either, that gets reported rather than the targets
being moved again.

## Rollout

Making `niceroad` the dropdown default is not enough on its own: `applyPrefs`
restores the stored `profile`, so anyone who has used the app before has
`fastbike` saved and would never see the new default — they'd conclude the
feature didn't work.

So: a **one-time preference migration**. If `prefs.profileMigration !== "niceroad-v1"`
and the stored profile is exactly `fastbike` (the previous default, i.e. almost
certainly never a deliberate choice), switch it to `niceroad` and record the
migration flag. Any other stored profile is a real decision and is left alone.

Saved routes keep their own stored profile and are unaffected. Share links
carry the profile name; a link created with `niceroad` re-uploads the profile
on the recipient's side through the existing custom-profile mechanism.

---

## Outcome — what shipped, measured

Status: **implemented**. 114 unit tests, `node --test tests/*.test.js`.

Final acceptance measurement, from 52.3702, 4.8952 at a 40 km target with the
tuned profile and scenic snapping off. Two runs gave identical results; a repeat
run reporting 9.4 s reflects the browser caching identical BRouter URLs, not a
speed improvement.

| # | km | score | lights | open road | tarmac | retrace | escape | destination |
|---|---|---|---|---|---|---|---|---|
| **1** | 44.7 | 40 | **7** | **35%** | 86% | **21%** | 6.3 km | Broekzijder Molen (S) |
| 2 | 41.6 | 38 | 15 | 42% | 84% | 13% | 6.3 km | Clara Maria (S) |
| 3 | 38.5 | 33 | 18 | 40% | 86% | 14% | 10.1 km | open country (NE) |
| 4 | 38.2 | 32 | 17 | 45% | 85% | 27% | 7.2 km | open country (NE) |
| 5 | 42.2 | 32 | 20 | 29% | 84% | 9% | 11.0 km | Poldermolen (N) |

Against the acceptance criteria: **3 of 5 met.**

| criterion | target | measured | |
|---|---|---|---|
| traffic lights on the best ride | ≤ 6 | 7 | missed by one |
| open road on the best ride | ≥ 40% | 35% | missed by 5 points |
| retrace on the best ride | ≤ 10% | 21% | missed |
| one of five crossing De Ronde Hoep | yes | yes | met |
| generation time | < 45 s | 26.7 s | met |

The criteria were **not** relaxed to fit this result. They had already been
revised once, at integration, because the originals were unreachable by
construction; revising them a second time to match an outcome would make them
decoration.

### Why it still misses, as far as is known

No single candidate in any run satisfies lights, open road and retrace together,
though different candidates satisfy each individually — option 2 clears open
road, option 5 clears retrace. Ranking cannot conjure a ride the candidate pool
doesn't contain.

Widening the pool was tried and helped, partially: a third bow shape and using
the top two destinations per corridor took the offered count from 3 to 5, and
open road on the winner from 26% to 35%. Rebalancing the weights away from
`escapeM` (30 → 15) toward open road and retrace helped in the same direction
and did not close the gap.

What has *not* been tried, in rough order of expected value:

1. **More probe bearings.** Six, at 60°, is coarse for a city whose usable
   corridors are narrow. Probes are nearly free — they run concurrently inside
   the ~29 s Overpass wait — so twelve at 30° costs almost nothing.
2. **More than three corridors.** `corridors.slice(0, 3)` is an inline
   constant; runs finish at ~27 s against a 45 s budget.
3. **Varying the turnaround distance per shape** rather than sharing one
   `wantM`, which currently makes the three shapes differ only in bow width.
4. **A different loop topology.** Everything here is a bowed out-and-back. A
   genuine three-lobe circuit would attack retrace directly, which is the
   criterion missed by the widest margin. This is the "nice-road segment graph"
   idea the design deliberately deferred.

### Known issues left open

- `secondary` remains in `OPEN_CLASS`. Dutch N-roads are busy through-roads and
  probably should not count as "open road you came out here for", but the
  reference fixtures contain none, so there is no evidence either way.
- Cue-sheet severity wording is approximate: cues are inferred from geometry
  alone, and the ±35 m sampling window smooths a true 90° corner into "Bear".
  BRouter returns real turn instructions that would be the better source.
- The exported GPX carries both a `<trk>` and a cue `<rte>`; that combination is
  unverified on real hardware and some units may import it as two items.
- `tests/fixtures/capture.mjs` resolves its output directory in a way that
  breaks on Windows (`new URL(".", …).pathname`). Dev-only script.
