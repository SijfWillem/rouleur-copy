# 🚲 Rouleur — Retro Roadbike Route Builder

A zero-install web app for drawing road-cycling routes and exporting **GPX files that import cleanly into any bike computer** — Garmin (Edge), Wahoo (ELEMNT / Bolt / Roam), Hammerhead (Karoo), Sigma, Bryton, and the usual apps (Komoot / RideWithGPS / Strava).

Click points on the map → the route snaps to real roads → export a clean GPX track with elevation. Or hit **Generate 5 loops** and let it plot rides out to a landmark in the country and back.

## Run it

No build step, no server, no API keys. Just open the file:

```bash
open index.html
```

Or serve it locally (recommended — geolocation and some browser APIs are restricted for `file://` pages):

```bash
python3 -m http.server 8000
```

Then visit http://localhost:8000. You need an internet connection (map tiles + routing).

There's also a native **macOS app** (`mac/build.sh` — a WKWebView shell that serves the app from a loopback HTTP server) and a **Windows launcher** (`windows/Rouleur.vbs`, which opens the same files in your default browser).

## How to use

1. **Drag the green START pin** to set where your ride begins (or use place-search /
   "Center on my location"). It's geo-anchored, so it stays put when you pan.
2. **Click the map** to add route points (numbered **1, 2, …**, the last is **F**).
   The route **snaps to roads** between them, starting from START.
3. **Reshape it:** drag any point, drag a faint **+** handle at a segment's midpoint to
   insert a new point there, **click a point** for a **Move / Delete** popup, or
   **right-click** a point to delete it outright.
4. Pick a **riding style** — **Nice road ride 🌿** (the default: avoids towns, traffic,
   noise and traffic lights, favouring smooth tarmac and green/waterside roads), fast
   paved, quiet country roads, safest, **cycling lanes only (strict)**, trekking, gravel,
   or shortest.
5. Tick **Return to start** to close the loop, or **Round off route** to let it re-order
   your points into a sensible loop regardless of the order you clicked them in.
6. Watch live **distance, elevation gain/loss, ride time** and the **climb profile**.
7. Click **Export GPX** — or **🔗 Share route** to copy a link that rebuilds the ride.

**On-map controls (top right):** 🏠 Loop home · 💾 Save · ☕ Stops · 💨 Wind · 🚫 Avoid · ↩︎ Undo · 🗑 Clear.
**Top left:** basemap (🗺️ street / 🛰️ satellite / 🏔️ terrain) and route-line colouring
(🎨 team colour / 📈 steepness / 🪨 road surface).

**KIT (colour schemes):** the swatches under the logo re-theme the **whole app** in the
colours of real Tour de France teams — **Rouleur** (house vintage), **Visma | Lease a
Bike**, **UAE Team Emirates**, **INEOS Grenadiers**, **Soudal Quick-Step**, **EF
Education-EasyPost**, **Red Bull – Bora-Hansgrohe**, plus the **Rose Rockets** wildcard.
A separate **Retro / Modern** switch changes the chrome without changing the colours.
Your pick is remembered.

### 🎲 Generate a country ride

Don't feel like drawing? Let it find and rank rides out into the countryside for you:

1. **Drop the START pin** where you want to begin.
2. Set a **target distance** (slider or type it).
3. Hit **Generate 5 loops**.
4. Each card shows the **shape, distance, destination, traffic lights, distance to
   open road, % tarmac, sights passed, climb and direction** — hover a card to preview
   that ride on the map, then click to load it. The top card is the best-scoring ride.

**How it decides which way to send you.** It first probes six bearings out of town with
short BRouter routes and measures where each one actually breaks free of traffic lights
and built-up streets — no fixed "the countryside is north of here" assumption, since that
varies by city. Bearings whose escape run would eat more than half the target distance are
dropped; the rest are ranked by how cheap the escape was (distance plus a lights penalty).

**How the rides themselves are built.** For each of the best few directions, it plots two
loop shapes — a lean lens and a fatter one, bowing opposite ways — out to a real landmark
or town roughly the right distance along that bearing, and back. The bow means the
outbound and return legs are two different roads, so the ride reads as a teardrop rather
than a there-and-back and barely retraces itself. Every candidate is measured from the
actual BRouter response (traffic lights, road surface, how much is genuinely open road, a
scenery estimate, how much of the route is ridden twice) and scored; distance is a pass/
fail gate on that score, not part of it, since a lovely ride of the wrong length is no use.
The five candidates that pass the gate and score highest are what you see, best first.

Tick **Add scenic cycle detours 🚲** to snap the corridor via-points onto the signed
cycle node-network (`rcn_ref`/`lcn_ref`/`ncn_ref`, e.g. the Dutch *knooppunten*) —
prettier, a little slower. Sights you actually pass get pinned on the map 👁 and counted
on the card.

**Measured from central Amsterdam (52.3702, 4.8952) at a 40 km target**, tuned profile,
two runs:

| km | off target | traffic lights | retrace | open road | destination |
|---|---|---|---|---|---|
| 34.8 | 13% | 5 | 47% | 19% | Broekzijder Molen (S) |
| 38.6 | 4% | 15 | 12% | 29% | Broekzijder Molen (S) |
| 35.7 | 11% | 19 | 40% | 43% | open country (NE) |
| 39.2 | 2% | 22 | 8% | 30% | Poldermolen (N) |
| 42.2 | 6% | 20 | 9% | 29% | Poldermolen (N) |

Generation took 31–36 s cold (well under the 45 s budget) and one of the five crossed the
De Ronde Hoep polder in both runs. The best-scoring ride met the traffic-light target in
one run (5) and missed it by one in the other (7); open-road share and retrace on the
top card did not reliably clear 40%/10% across runs — Amsterdam's escape corridors are
narrow enough that six probes and two shapes each don't always turn up a ride that is
simultaneously quiet, retrace-free, and mostly open road. Every card still shows these
numbers, so a ride that is a little too retraced or a little short on open road is a
visible trade-off, not a hidden one.

### 🚫 Avoid zones

Hit **🚫 Avoid**, then click a spot — a 150 m circle is dropped there and every route
from then on steers around it (BRouter's `nogos` parameter). Click a circle to remove it.

### ☕ Café & water stops

With a route on the map, hit **☕ Stops**. It queries Overpass for cafés, bakeries and
drinking-water taps within 120 m of your route, picks five spread along it, and deals
them as a **swipe deck** — swipe right to pin a stop on your map, left to skip. Details
come from real OSM tags (opening hours, cuisine, outdoor seating, accessibility) and
photos from Wikimedia Commons, labelled "nearby photo" when they aren't of that exact
spot. No invented ratings or reviews.

### 🌤️ Weather & wind

The weather panel shows **temperature, conditions and rain chance**, plus how the route
splits into **head / tail / crosswind** for the current wind direction. **💨 Wind** toggles
a live grid of animated wind arrows across the visible map (Open-Meteo, no key needed).

### 📥 GPX import

**📂 Import an existing GPX file** loads any `.gpx` track, route or waypoint list. The
track is reduced to a handful of shape-preserving waypoints, so you can immediately drag
a point and re-route without losing the imported shape.

### 💾 Saved routes

**💾 Save** stores the ride in your browser (`localStorage`) with its name, distance,
elevation and date. **Load** brings it back for editing or re-export; **✕** deletes it.

Optionally, if `SUPABASE_URL` / `SUPABASE_ANON_KEY` are filled in at the top of
`app.js`, a **Sign in** bar appears and your rides sync to a private per-account table
(row-level security scoped to `auth.uid()`, schema in `supabase/schema.sql`). Left blank
— the default — the app is fully local and the Supabase SDK is never even downloaded.
Rides that haven't reached the cloud are never deleted from your device.

### Niceties
- **Interactive climb profile** — hover the elevation chart and a dot tracks the exact spot on the map, with a "distance · elevation" tooltip. Sustained climbs get **Tour de France–style category badges** (HC…4) from the FIETS coefficient.
- **Road-surface breakdown** — how much of the ride is paved vs gravel, from BRouter's way tags.
- **Cue sheet** — a turn list with distances, also written into the exported GPX.
- **Ride time** — set your pace and get a flat-equivalent estimate that accounts for climbing.
- **Toast notifications** and a **crash screen** for hard failures.
- **Resilient public APIs** — temporary routing/map-data failures are retried; if landmark discovery is busy, loop generation continues with open-country destinations, and failed manual routes get a one-click retry.
- **Remembers you** — last map position/zoom, route name, riding style, loop and auto-order toggles, target distance, cycle-network setting, pace, basemap, route colouring, KIT and mode.

## Get it onto your device
- **Garmin Edge:** drop the `.gpx` in the unit's `Garmin/NewFiles` (or `GPX`) folder over USB, or import as a Course in Garmin Connect.
- **Wahoo ELEMNT / Bolt / Roam:** Wahoo app → **Routes** → **+ / Import** the `.gpx`, then sync.
- **Hammerhead Karoo, Sigma, Bryton, etc.:** import the `.gpx` via each brand's app or file transfer.
- **Or** upload to **Komoot / RideWithGPS / Strava** for richer turn-by-turn cues, then sync to any linked computer.

The exported GPX is a standard GPX 1.1 `<trk>` (track) with `<ele>` elevation on every point — the format bike computers follow for breadcrumb navigation with off-route alerts.

## Keyboard shortcuts
- **Ctrl/Cmd + Z** — undo last point
- **Esc** — cancel a pending Move / Avoid-zone placement, or close the open dialog

## Tech
- [Leaflet](https://leafletjs.com/) with [CARTO Voyager](https://carto.com/basemaps/) base tiles, Esri World Imagery, and [OpenTopoMap](https://opentopomap.org/)
- [BRouter](https://brouter.de/) for road-snapped cycling routing with elevation (free, no key, CORS-enabled). "Nice road ride" and "Cycling lanes only (strict)" each upload a custom BRouter profile derived from their stock `trekking` profile
- [Overpass API](https://overpass-api.de/) for OSM data — landmarks and towns to ride to, café/water stops, and the cycle node-network
- [Nominatim](https://nominatim.org/) for place search · [Open-Meteo](https://open-meteo.com/) for weather and wind · [Wikimedia Commons](https://commons.wikimedia.org/) for stop photos
- `localStorage` for saved routes and preferences; optional [Supabase](https://supabase.com/) for account sync
- Plain HTML/CSS/JS — no framework, no build

### Layout

| File | What's in it |
|---|---|
| `index.html` / `style.css` | markup and the themeable stylesheet |
| `lib.js` | pure logic: geometry, escaping, surface + climb analysis, GPX text, share links. No DOM, no network |
| `app.js` | the map, DOM wiring, network calls, and app state |
| `tests/` | unit tests for `lib.js` |
| `mac/`, `windows/` | the native macOS shell and the Windows launcher |
| `supabase/schema.sql` | the optional cloud-sync table and its row-level-security policies |

`lib.js` and `app.js` are deliberately plain scripts rather than ES modules: `import` is
blocked on `file://` origins, and opening `index.html` directly is a supported way to run
this app.

## Tests

No dependencies and nothing to install — Node's built-in runner:

```bash
node --test tests/*.test.js
```

## Notes & limits
- BRouter and Overpass are free public services — be gentle with them; very long routes and network lookups may take a moment, and Overpass rate-limits rapid repeat queries (the generator then falls back to open-road loops).
- **Nice road ride 🌿** and **Cycling lanes only (strict) 🚲** are custom BRouter profiles (`profiles.js`), not built into the server. The first route you request with either one uploads its profile text to BRouter's public server and caches the id it returns for the rest of the session — so the very first route on a fresh page load is a little slower than the ones after it.
- The **cue sheet is inferred from geometry alone**, so it can't tell a junction from a road bend and its wording ("Bear" vs "Turn") is approximate. BRouter also returns real turn instructions, which would be the better source.
- The exported file carries both a `<trk>` and a cue `<rte>`. That combination isn't verified on real hardware — check on your device before relying on the cues.
- Network-snapped loops trade a little distance precision for nicer routing, since they must pass through fixed cycle junctions.
- If the router is unreachable, the app falls back to straight lines (clearly flagged) so you can still sketch — but those aren't road-snapped, so re-route before relying on the GPX.
- Saved routes live only in the current browser unless you sign in — clearing site data removes them.
- Profiles offered map to BRouter profiles: `fastbike`, `fastbike-lowtraffic`, `safety`, `trekking`, `gravel`, `shortest`, plus the custom **Nice road ride** and strict cycle-lanes profiles.
