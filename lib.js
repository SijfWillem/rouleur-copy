/* Rouleur — pure helpers (no DOM, no network, no Leaflet).
 *
 * Loaded as a plain <script> before app.js, so its top-level functions are
 * ordinary globals there. Deliberately NOT an ES module: `import` is blocked
 * on file:// origins, and "just open index.html" is a supported way to run
 * this app (the Windows launcher relies on it).
 *
 * The tail of this file exports the same names for Node, so `node --test
 * tests/` can exercise everything here without a browser or a build step.
 */

// ---------- Geometry ----------
const EARTH_R = 6371000;
const DEG = Math.PI / 180;

function haversine(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * DEG, dLon = (lon2 - lon1) * DEG;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * DEG) * Math.cos(lat2 * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.sqrt(a));
}

// Destination point given start, bearing (deg), and distance (m) — great-circle.
function destPoint(lat, lon, bearingDeg, distM) {
  const deg = 180 / Math.PI;
  const d = distM / EARTH_R, br = bearingDeg * DEG, p1 = lat * DEG, l1 = lon * DEG;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(br));
  const l2 = l1 + Math.atan2(
    Math.sin(br) * Math.sin(d) * Math.cos(p1),
    Math.cos(d) - Math.sin(p1) * Math.sin(p2)
  );
  return { lat: p2 * deg, lon: ((l2 * deg + 540) % 360) - 180 };
}

// Initial bearing (deg, 0..360) from start to point p.
function bearingFrom(start, p) {
  const deg = 180 / Math.PI;
  const f1 = start.lat * DEG, f2 = p.lat * DEG, dl = (p.lon - start.lon) * DEG;
  const y = Math.sin(dl) * Math.cos(f2);
  const x = Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl);
  return (Math.atan2(y, x) * deg + 360) % 360;
}

const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const compass = (deg) => COMPASS[Math.round(((deg % 360) + 360) % 360 / 45) % 8];

// ---------- Escaping ----------
// OSM tag values (place names, opening hours, cuisine) and account emails are
// third-party strings that end up inside innerHTML and Leaflet tooltips, both
// of which render markup. Everything interpolated from outside this app goes
// through here first.
const HTML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHTML = (s) => (s == null ? "" : String(s).replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]));
// Same rules; a separate name so quoted-attribute call sites read clearly.
const escapeAttr = escapeHTML;

// ---------- Elevation ----------
// BRouter occasionally returns points with no elevation (e.g. at waypoint
// junctions). Carry the last known value forward (and back-fill any leading
// gaps) so stats, the profile, and the GPX stay continuous. Returns null only
// if there is no elevation data at all (e.g. straight-line fallback).
function filledElevations(coords) {
  const out = new Array(coords.length).fill(null);
  let last = null;
  for (let i = 0; i < coords.length; i++) {
    if (coords[i][2] != null) last = coords[i][2];
    out[i] = last;
  }
  const firstKnown = out.find((v) => v != null);
  if (firstKnown == null) return null;
  for (let i = 0; i < out.length && out[i] == null; i++) out[i] = firstKnown;
  return out;
}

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

const SMOOTH_SURFACE_WAY = /^(asphalt|concrete|concrete:plates|chipseal|paved)$/;
const ROUGH_SURFACE_WAY = /^(paving_stones|sett|cobblestone|bricks|wood|metal)$/;
const UNPAVED_SURFACE_WAY = /^(unpaved|gravel|fine_gravel|compacted|ground|dirt|earth|grass|sand|mud|pebblestone|rock|clay)$/;
const BAD_SMOOTHNESS = /^(bad|very_bad|horrible|very_horrible|impassable)$/;
const URBAN_CLASS = new Set(["residential", "living_street", "service"]);
const OPEN_CLASS = new Set(["unclassified", "tertiary", "secondary"]);
const PATH_CLASS = new Set(["cycleway", "path"]);
// Ways a road bike has no business on. Measured on a real winning candidate:
// 2.0 km of highway=pedestrian and 1.4 km of footway, both invisible to the
// score because they're often paved and so escaped the surface penalty.
const UNRIDABLE_CLASS = new Set(["pedestrian", "footway", "steps", "bridleway", "corridor"]);
// On a footway or in a pedestrian zone, cycling is only legal where a bicycle
// tag says so — in the Netherlands an untagged `highway=footway` is a voetpad
// you may not ride. Measured on one real candidate: of 3.4 km of footway and
// pedestrian zone, 1.1 km was not legally rideable (716 m explicitly
// `bicycle=no`, 380 m untagged) while 2.3 km was permitted.
const BIKE_ALLOWED = /^(yes|permissive|designated|official)$/;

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
  if (UNPAVED_SURFACE_WAY.test(surface)) grade = "unpaved";
  else if (ROUGH_SURFACE_WAY.test(surface)) grade = "rough";
  else if (SMOOTH_SURFACE_WAY.test(surface)) grade = rough ? "rough" : "smooth";
  else if (rough) grade = "rough";

  const speed = speedOf(t.maxspeed);
  const zoneSpeed = speedOf(t["zone:maxspeed"]);
  // "Actually in a built-up area", by the tags that say so.
  const builtUp = t.lit === "yes"
    || (speed !== null && speed <= 30)
    || (zoneSpeed !== null && zoneSpeed <= 30)
    || URBAN_CLASS.has(highway);
  // `urbanish` is the escape scan's question — "have we broken out into open
  // country yet?" — and a rough lane answers no, so it stays folded in here.
  // It is deliberately NOT the city-kilometres metric: billing a rural cobbled
  // lane as town would penalise it twice over, once as urban and again as
  // rough surface, under a name that doesn't describe it. `builtUp` is the one
  // urbanFrac uses.
  const urbanish = builtUp || grade === "rough";

  // A cycleway is only "open road" when it isn't an urban sidepath: measurement
  // showed cycleway share alone is worthless, the worse route had 54% of it.
  // "Open road" needs an explicit rural speed limit, not just a rural-sounding
  // class: measured on the fixtures, `unclassified` streets inside towns carry
  // no maxspeed tag, so accepting the class alone scored fastbike's town route
  // 77% open against the tuned profile's 42% — backwards. Requiring >= 60 km/h
  // flips it to 18% vs 32%, matching the design measurement.
  const open = !urbanish && (
    (OPEN_CLASS.has(highway) && speed !== null && speed >= 60)
    || (PATH_CLASS.has(highway) && grade === "smooth")
  );

  const classOf = (key) => (t[key] == null ? null : speedOf(t[key]));
  const unridable = UNRIDABLE_CLASS.has(highway);
  return {
    urbanish, builtUp, open, surface: grade,
    unridable,
    // A route you are not allowed to ride is broken, not merely unpleasant, so
    // it is measured separately from `unridable` and priced far higher.
    illegal: unridable && !BIKE_ALLOWED.test(t.bicycle || ""),
    forest: classOf("estimated_forest_class"),
    river: classOf("estimated_river_class"),
  };
}

// ---------- Route analysis ----------
// Everything the ride scoring needs, read out of one BRouter response. No extra
// requests: WayTags carries surface/class/lit/maxspeed and the estimated_*
// scenery classes, NodeTags carries every traffic light and crossing, and
// NodeCost is BRouter's own price for stopping.
const ESCAPE_RUN_M = 1500; // a stretch this long with no lights and nothing urban means you're out

function emptyAnalysis() {
  return {
    totalM: 0, lights: 0, expectedStops: 0, crossings: 0, crossingsPerKm: 0,
    nodeCost: 0, nodeCostPerKm: 0, stopsPerKm: 0,
    escapeM: null, exitPoint: null,
    openFrac: 0, urbanFrac: 0, unridableFrac: 0, illegalFrac: 0,
    smoothFrac: 0, roughFrac: 0, unpavedFrac: 0,
    scenery: 0, greenFrac: 0, waterFrac: 0,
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
  let openM = 0, smoothM = 0, roughM = 0, unpavedM = 0, urbanM = 0, unridableM = 0, illegalM = 0;
  let forestM = 0, forestWeighted = 0, riverM = 0, riverWeighted = 0;
  let runStartM = null, runStartAt = null, runM = 0;
  let prevLat = null, prevLon = null;

  for (let r = 1; r < messages.length; r++) {
    const row = messages[r];
    const d = parseFloat(row[iDist]) || 0;
    const way = classifyWay(row[iWay]);
    const nodeTags = iNode >= 0 ? row[iNode] || "" : "";
    // Any signal at all — what the escape scan cares about, since a light of
    // any kind means you haven't left town yet.
    const isLight = nodeTags.indexOf("traffic_signals") >= 0;
    const isCrossing = nodeTags.indexOf("highway=crossing") >= 0;
    // A signalised crossing is a light, not an additional plain crossing; it
    // used to be counted as both.
    const isSignalCrossing = isCrossing && nodeTags.indexOf("crossing=traffic_signals") >= 0;
    const isSignalJunction = nodeTags.indexOf("highway=traffic_signals") >= 0;
    // `traffic_signals:direction=forward|backward` means the signal governs one
    // direction of travel only, and BRouter's messages never say which way we
    // traverse the way — its own NodeCost charges every signal at full price
    // (measured: 120 at all 15 signal nodes of a real Amsterdam ride), so it
    // can't resolve this either. Half a stop is the honest expected value.
    // `lights` still reports every signal node, so nothing is hidden.
    const isDirectional = nodeTags.indexOf("traffic_signals:direction") >= 0;
    const lat = iLat >= 0 ? parseFloat(row[iLat]) / 1000000 : null;
    const lon = iLon >= 0 ? parseFloat(row[iLon]) / 1000000 : null;

    if (isSignalJunction || isSignalCrossing) {
      a.lights++;
      a.expectedStops += isSignalJunction && isDirectional ? 0.5 : 1;
    }
    if (isCrossing && !isSignalCrossing) a.crossings++;
    if (iNodeCost >= 0) a.nodeCost += parseFloat(row[iNodeCost]) || 0;

    const startedAtM = a.totalM;
    a.totalM += d;
    if (way.open) openM += d;
    if (way.builtUp) urbanM += d;
    if (way.unridable) unridableM += d;
    if (way.illegal) illegalM += d;
    if (way.surface === "smooth") smoothM += d;
    else if (way.surface === "rough") roughM += d;
    else if (way.surface === "unpaved") unpavedM += d;
    // Forest and river are averaged over their OWN tagged distance. Treating a
    // missing component as class 0 (what this used to do) punished a route for
    // BRouter's tagging gaps: measured on real candidates, ~46% of distance
    // carries no forest class, which dragged every ride into the same 0.57-0.68
    // band and left the term unable to discriminate.
    if (way.forest != null) { forestWeighted += way.forest * d; forestM += d; }
    if (way.river != null) { riverWeighted += way.river * d; riverM += d; }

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
  // Direction-discounted, so the score reflects the stops you actually make
  // rather than every signal node the route passes.
  a.stopsPerKm = km > 0 ? a.expectedStops / km : 0;
  a.crossingsPerKm = km > 0 ? a.crossings / km : 0;
  if (a.totalM > 0) {
    a.openFrac = openM / a.totalM;
    a.urbanFrac = urbanM / a.totalM;
    a.unridableFrac = unridableM / a.totalM;
    a.illegalFrac = illegalM / a.totalM;
  }
  // smoothFrac/roughFrac/unpavedFrac are proportions of GRADED distance only —
  // ways with no explicit smooth/rough/unpaved surface tag ("unknown") are
  // excluded from both numerator and denominator, mirroring `scenery` below.
  // Otherwise a route is punished for BRouter's tagging gaps, not its surface:
  // on the niceroad fixture 25.3% of distance is untagged, which without this
  // fix drags "% tarmac" down to 62% for a route the surface panel calls 99%
  // paved, 0% unpaved.
  const gradedM = smoothM + roughM + unpavedM;
  if (gradedM > 0) {
    a.smoothFrac = smoothM / gradedM;
    a.roughFrac = roughM / gradedM;
    a.unpavedFrac = unpavedM / gradedM;
  }
  a.greenFrac = forestM > 0 ? forestWeighted / forestM / 6 : 0;
  a.waterFrac = riverM > 0 ? riverWeighted / riverM / 6 : 0;
  // Forest-dominant. Measured across five real Amsterdam candidates,
  // estimated_river_class sits at 6 over 38 of 41.5 km — in the Netherlands
  // you are almost always near water, so it is very nearly a constant and can
  // barely rank anything. Greenness varies 1-6 and does the actual work; water
  // stays in as a genuine but smaller pleasure.
  a.scenery = SCENERY_GREEN_SHARE * a.greenFrac + (1 - SCENERY_GREEN_SHARE) * a.waterFrac;
  // An escape run that never ended before the route did doesn't count.
  if (a.escapeM !== null && a.exitPoint === null) a.escapeM = null;
  return a;
}

// ---------- Route colouring ----------
function gradientColor(pct) {
  const a = Math.abs(pct);
  if (a < 2) return "#6bbf59";
  if (a < 4) return "#c7d94a";
  if (a < 6) return "#f0a02c";
  if (a < 9) return "#e9642e";
  if (a < 12) return "#d9483b";
  return "#7a1f3d";
}

const latlngOf = (c) => [c[1], c[0]];

// Colour the line by steepness. Consecutive pairs in the same gradient band
// collapse into ONE multi-point segment: a long route is thousands of coords,
// and one Leaflet polyline per pair means thousands of SVG paths.
function buildGradientSegments(coords) {
  const runs = [];
  let cur = null;
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1], b = coords[i];
    if (a[2] == null || b[2] == null) { cur = null; continue; }
    const dist = haversine(a[1], a[0], b[1], b[0]);
    if (dist < 1) { cur = null; continue; }
    const color = gradientColor(((b[2] - a[2]) / dist) * 100);
    if (cur && cur.color === color) cur.latlngs.push(latlngOf(b));
    else { cur = { color, latlngs: [latlngOf(a), latlngOf(b)] }; runs.push(cur); }
  }
  return runs;
}

const PAVED_SURFACE = /^(asphalt|paved|concrete|paving_stones|sett|metal|wood|chipseal)/;
const UNPAVED_SURFACE = /^(unpaved|gravel|fine_gravel|compacted|ground|dirt|earth|grass|sand|mud|pebblestone|cobblestone|rock|clay)/;
const PAVED_BY_DEFAULT = /highway=(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|service|cycleway)/;

// "paved" | "unpaved" | "unknown" from a BRouter WayTags string. An explicit
// surface= wins; otherwise a road class that is paved almost everywhere is
// treated as paved, and anything else stays honestly unknown.
function classifySurface(tags) {
  const t = (tags || "").toLowerCase();
  const m = t.match(/surface=([a-z_:]+)/);
  const surf = m ? m[1] : null;
  if (surf && PAVED_SURFACE.test(surf)) return "paved";
  if (surf && UNPAVED_SURFACE.test(surf)) return "unpaved";
  if (!surf && PAVED_BY_DEFAULT.test(t)) return "paved";
  return "unknown";
}

// Break the route down by road surface using BRouter's WayTags, so you can see
// how much is well-paved vs gravel/unpaved.
function computeSurface(messages) {
  if (!messages || messages.length < 2) return null;
  const header = messages[0];
  const wIdx = header.indexOf("WayTags");
  const dIdx = header.indexOf("Distance");
  if (wIdx < 0 || dIdx < 0) return null;
  const totals = { paved: 0, unpaved: 0, unknown: 0 };
  for (let r = 1; r < messages.length; r++) {
    totals[classifySurface(messages[r][wIdx])] += parseFloat(messages[r][dIdx]) || 0;
  }
  const total = totals.paved + totals.unpaved + totals.unknown;
  if (total <= 0) return null;
  return {
    total, pavedM: totals.paved, unpavedM: totals.unpaved,
    pavedPct: Math.round(totals.paved / total * 100),
    unpavedPct: Math.round(totals.unpaved / total * 100),
    unknownPct: Math.round(totals.unknown / total * 100),
  };
}

// BRouter's `messages` rows are a sparse subset of `coords` — one row per
// point where the underlying way (and its tags) changes, not one per polyline
// vertex. Match each row to the coords index it lands on so the full (smooth)
// line can be split into accurately-coloured stretches. Like the gradient
// version, adjacent same-colour stretches merge into one polyline.
function buildSurfaceSegments(coords, messages, colors) {
  if (!messages || messages.length < 2) return null;
  const header = messages[0];
  const wIdx = header.indexOf("WayTags");
  const lonIdx = header.indexOf("Longitude");
  const latIdx = header.indexOf("Latitude");
  if (wIdx < 0 || lonIdx < 0 || latIdx < 0) return null;

  let ci = 0;
  const boundaries = []; // { idx, color }
  for (let r = 1; r < messages.length; r++) {
    const lon = parseFloat(messages[r][lonIdx]) / 1000000;
    const lat = parseFloat(messages[r][latIdx]) / 1000000;
    while (ci < coords.length - 1 &&
           (Math.abs(coords[ci][0] - lon) > 0.00002 || Math.abs(coords[ci][1] - lat) > 0.00002)) {
      ci++;
    }
    boundaries.push({ idx: ci, color: colors[classifySurface(messages[r][wIdx])] });
  }
  if (!boundaries.length) return null;

  const runs = [];
  let cur = null, prevIdx = 0;
  for (const b of boundaries) {
    for (let i = Math.max(prevIdx, 1); i <= b.idx && i < coords.length; i++) {
      if (cur && cur.color === b.color && cur.endIdx === i - 1) {
        cur.latlngs.push(latlngOf(coords[i]));
        cur.endIdx = i;
      } else {
        cur = { color: b.color, latlngs: [latlngOf(coords[i - 1]), latlngOf(coords[i])], endIdx: i };
        runs.push(cur);
      }
    }
    prevIdx = b.idx + 1;
  }
  return runs.map(({ color, latlngs }) => ({ color, latlngs }));
}

// ---------- Waypoint ordering ----------
// "Round off route" mode: reorders `points` ({lat, lon}) into a short
// path/loop starting at `anchor`, ignoring the order they were given in — so
// it doesn't matter what sequence you clicked them in. Nearest-neighbour
// construction followed by 2-opt refinement (removes crossings); fast and
// plenty good for the handful of points a rider places by hand.
function orderPointsByProximity(anchor, points, closeLoop) {
  if (points.length < 2) return points.slice();
  const dist = (a, b) => haversine(a.lat, a.lon, b.lat, b.lon);

  const remaining = points.slice();
  const order = [];
  let cur = anchor;
  while (remaining.length) {
    let bi = 0, bd = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const d = dist(cur, remaining[i]);
      if (d < bd) { bd = d; bi = i; }
    }
    cur = remaining.splice(bi, 1)[0];
    order.push(cur);
  }

  const tourLen = (seq) => {
    let d = dist(anchor, seq[0]);
    for (let i = 1; i < seq.length; i++) d += dist(seq[i - 1], seq[i]);
    if (closeLoop) d += dist(seq[seq.length - 1], anchor);
    return d;
  };

  let best = order, bestLen = tourLen(order);
  let improved = true, guard = 0;
  while (improved && guard++ < 200) {
    improved = false;
    for (let i = 0; i < best.length - 1 && !improved; i++) {
      for (let j = i + 1; j < best.length; j++) {
        const next = best.slice(0, i).concat(best.slice(i, j + 1).reverse(), best.slice(j + 1));
        const len = tourLen(next);
        if (len < bestLen - 1e-6) { best = next; bestLen = len; improved = true; break; }
      }
    }
  }
  return best;
}

// ---------- Track -> editable waypoints ----------
// Perpendicular distance from p to segment a-b, in a local metres plane.
function perpDistance(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  if (dx === 0 && dy === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

// Ramer–Douglas–Peucker, iterative so a long track can't blow the stack.
function rdpKeep(pts, tolerance) {
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    if (b - a < 2) continue;
    let bi = -1, bd = 0;
    for (let i = a + 1; i < b; i++) {
      const d = perpDistance(pts[i], pts[a], pts[b]);
      if (d > bd) { bd = d; bi = i; }
    }
    if (bi > 0 && bd > tolerance) { keep[bi] = 1; stack.push([a, bi], [bi, b]); }
  }
  return pts.filter((_, i) => keep[i] === 1);
}

// Reduce an imported GPX track ([[lon,lat,ele?],...]) to a handful of
// shape-preserving waypoints, so the route stays editable: nudge one point and
// the re-route still follows the imported ride instead of collapsing to a
// straight start->finish. Tolerance widens until the result fits maxPoints.
function simplifyToWaypoints(coords, maxPoints = 12) {
  const toWp = (c) => ({ lat: c[1], lon: c[0] });
  if (coords.length <= 2 || maxPoints <= 2) {
    return [toWp(coords[0]), toWp(coords[coords.length - 1])];
  }
  const mPerDegLat = 111132;
  const mPerDegLon = 111320 * Math.cos(coords[0][1] * DEG);
  const pts = coords.map((c) => ({ x: c[0] * mPerDegLon, y: c[1] * mPerDegLat, lat: c[1], lon: c[0] }));

  let tolerance = 25, kept = rdpKeep(pts, tolerance);
  for (let guard = 0; kept.length > maxPoints && guard < 40; guard++) {
    tolerance *= 1.8;
    kept = rdpKeep(pts, tolerance);
  }
  if (kept.length > maxPoints) { // pathological zigzag — fall back to even spacing
    const step = (kept.length - 1) / (maxPoints - 1);
    kept = Array.from({ length: maxPoints }, (_, i) => kept[Math.round(i * step)]);
  }
  return kept.map((p) => ({ lat: p.lat, lon: p.lon }));
}

// ---------- Cue sheet ----------
function computeCues(coords) {
  if (!coords || coords.length < 6) return [];
  const cum = [0];
  for (let i = 1; i < coords.length; i++) {
    cum.push(cum[i - 1] + haversine(coords[i - 1][1], coords[i - 1][0], coords[i][1], coords[i][0]));
  }
  const brg = (i, j) => bearingFrom({ lat: coords[i][1], lon: coords[i][0] }, { lat: coords[j][1], lon: coords[j][0] });
  const idxAt = (from, dist, dir) => {
    let i = from, acc = 0;
    while (i + dir >= 0 && i + dir < coords.length && acc < dist) {
      acc += haversine(coords[i][1], coords[i][0], coords[i + dir][1], coords[i + dir][0]);
      i += dir;
    }
    return i;
  };
  const cues = [];
  let lastDist = -999;
  const span = 35;
  for (let i = 2; i < coords.length - 2; i++) {
    const a = idxAt(i, span, -1), b = idxAt(i, span, 1);
    if (a === i || b === i) continue;
    const ang = ((brg(i, b) - brg(a, i) + 540) % 360) - 180; // + = right
    if (Math.abs(ang) < 35) continue;
    if (cum[i] - lastDist < 90) continue;
    lastDist = cum[i];
    const dir = ang > 0 ? "right" : "left";
    const sev = Math.abs(ang) > 112 ? "Sharp " : Math.abs(ang) < 55 ? "Bear " : "Turn ";
    cues.push({ km: cum[i] / 1000, dir, text: sev + dir, lat: coords[i][1], lon: coords[i][0] });
  }
  return cues;
}

// ---------- Climb categorisation ----------
// Tour de France–style categories from the FIETS coefficient
// (gain_m^2 / (length_m * 10)), scored over each sustained uphill stretch.
const CLIMB_CATS = [
  { min: 8, cat: "HC", color: "#d9483b" },
  { min: 6, cat: "1", color: "#e9642e" },
  { min: 4.5, cat: "2", color: "#edb03a" },
  { min: 3, cat: "3", color: "#6bbf59" },
  { min: 1.5, cat: "4", color: "#4aa3ff" },
];

function computeClimbs(xs, eles) {
  const n = eles.length;
  if (n < 6) return [];
  const smooth = eles.map((_, i) => {
    const a = Math.max(0, i - 2), b = Math.min(n - 1, i + 2);
    let sum = 0, count = 0;
    for (let j = a; j <= b; j++) { sum += eles[j]; count++; }
    return sum / count;
  });

  // Mark each inter-point span as "climbing" when its gradient clears a
  // minimum threshold (Strava-style), then merge spans separated by only a
  // short non-climbing gap so one climb with a brief flat/dip isn't split.
  const minGrade = 2.5, maxGapM = 200;
  const spans = [];
  for (let i = 0; i < n - 1; i++) {
    const d = xs[i + 1] - xs[i];
    if (d <= 0) continue;
    const grade = ((smooth[i + 1] - smooth[i]) / d) * 100;
    spans.push({ i, j: i + 1, climbing: grade >= minGrade, d });
  }

  const runs = [];
  let cur = null;
  for (const s of spans) {
    if (s.climbing) {
      if (!cur) cur = { startI: s.i, endI: s.j, gapM: 0 };
      else { cur.endI = s.j; cur.gapM = 0; }
    } else if (cur) {
      cur.gapM += s.d;
      if (cur.gapM > maxGapM) { runs.push(cur); cur = null; }
      else { cur.endI = s.j; } // bridge the small gap, keep extending
    }
  }
  if (cur) runs.push(cur);

  const climbs = [];
  for (const r of runs) {
    const gain = eles[r.endI] - eles[r.startI];
    const lengthM = xs[r.endI] - xs[r.startI];
    if (gain < 20 || lengthM < 200) continue;
    const coeff = (gain * gain) / (lengthM * 10);
    const tier = CLIMB_CATS.find((c) => coeff >= c.min);
    if (!tier) continue; // below Cat 4 — not worth a badge
    climbs.push({
      startX: xs[r.startI], endX: xs[r.endI], peakIdx: r.endI,
      gainM: Math.round(gain), lengthKm: +(lengthM / 1000).toFixed(1),
      gradePct: +((gain / lengthM) * 100).toFixed(1),
      cat: tier.cat, color: tier.color,
    });
  }
  return climbs;
}

// ---------- Saved-route reconciliation ----------
// Cloud sync must never be able to destroy a ride that only exists locally
// (an upload can fail). Cloud rows win for routes present in both, local-only
// routes are carried over untouched, and `synced` records which rides have a
// copy in the account.
function reconcileSavedRoutes(cloudItems, localItems) {
  const cloud = (cloudItems || []).map((item) => ({ ...item, synced: true }));
  const cloudIds = new Set(cloud.map((i) => i.id));
  const localOnly = (localItems || []).filter((i) => !cloudIds.has(i.id));
  return [...cloud, ...localOnly].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

// What may stay on disk after signing out: rides that are safe in the account
// are cleared (shared-device privacy), rides that exist nowhere else are kept.
function unsyncedRoutes(items) {
  return (items || []).filter((i) => i.synced !== true);
}

// ---------- GPX ----------
// GPX 1.1 <trk> with <ele> on every point — the format bike computers follow
// for breadcrumb navigation. Turn cues ride along as a <rte> of named points.
function buildGPXDocument({ name, coords, eles, cues, time }) {
  const safeName = escapeHTML(name);
  const trkpts = coords.map((c, i) => {
    const ele = eles ? `<ele>${eles[i].toFixed(1)}</ele>` : "";
    return `      <trkpt lat="${c[1].toFixed(7)}" lon="${c[0].toFixed(7)}">${ele}</trkpt>`;
  }).join("\n");

  const rte = (cues && cues.length) ? `
  <rte>
    <name>${safeName} — cues</name>
${cues.map((c) => `    <rtept lat="${c.lat.toFixed(7)}" lon="${c.lon.toFixed(7)}"><name>${escapeHTML(c.text)}</name><type>${escapeHTML(c.dir)}</type></rtept>`).join("\n")}
  </rte>` : "";

  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Rouleur"
     xmlns="http://www.topografix.com/GPX/1/1"
     xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
     xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">
  <metadata>
    <name>${safeName}</name>
    <time>${time}</time>
  </metadata>
  <trk>
    <name>${safeName}</name>
    <type>cycling</type>
    <trkseg>
${trkpts}
    </trkseg>
  </trk>${rte}
</gpx>
`;
}

// ---------- Share links ----------
// Only the waypoints travel in the URL (not the full polyline), so the link
// stays short; opening it re-routes through BRouter to rebuild the ride.
function encodeRoutePayload(payload) {
  return btoa(encodeURIComponent(JSON.stringify(payload)));
}

function decodeRouteHash(hash) {
  try {
    const d = JSON.parse(decodeURIComponent(atob(hash)));
    if (!Array.isArray(d.s) || !Array.isArray(d.w)) return null;
    return {
      start: { lat: d.s[0], lon: d.s[1] },
      waypoints: d.w.map((p) => ({ lat: p[0], lon: p[1] })),
      loop: !!d.l, profile: d.p || "fastbike", name: d.n || "Shared ride",
    };
  } catch (e) { return null; }
}

// ---------- Ride quality metrics ----------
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

// ---------- Ride scoring ----------
// Weights are a deliberate statement of what "nice" means for a road bike:
// getting out of town and not stopping matter most. Tune here, in one place.
// escapeM is a reported fact, not a gate (see rankCorridors) — it can favour
// an arterial blast out of town over a pleasant ride (measured: an arterial
// scores 12.79 escape points against a tuned profile's 6.27), so it carries
// the smallest weight of the positive components rather than the largest.
// The freed points went to openRoad and retrace, the two components the
// acceptance criteria actually measure (>=40% open, <=10% retrace).
// Total of the positive components: 15+25+20+22+10 = 92; retrace is a
// separate 23-point penalty, not a slice of the same 100.
// Rewards are positive, annoyances negative. Rebalanced rather than extended:
// `urban` had to come out of `openRoad`'s share, because `open` is *defined* as
// `!urbanish && ...`, so rewarding open road and penalising town were already
// measuring two sides of one property — stacking both at full weight would
// double-count it. Everything except the two new penalties and scenery is
// unchanged.
const SCORE_WEIGHTS = {
  escape: 15,
  stops: 25,        // still the single biggest concern: stop-start riding ruins a ride
  tarmac: 20,
  openRoad: 14,     // was 22; `urban` now carries the other half of this signal
  scenery: 18,      // was 10 — raised, but deliberately still under stops and tarmac
  retrace: 23,
  urban: 20,        // city/built-up kilometres, previously measured and discarded
  crossings: 10,    // annoyance rather than a full stop, so cheaper than `stops`
  unridable: 8,     // legal but no place for a road bike: a real cost, a mild one
  illegal: 30,      // a stretch you may not ride at all — see ILLEGAL_FULL_FRAC
};
// Crossings per km at which the crossing penalty is fully paid. Measured on real
// candidates: 0.67-1.08/km, so this leaves headroom above the observed range.
const CROSSINGS_FULL_PER_KM = 1.5;
// Share of distance on unridable ways at which that penalty is fully paid. A
// tenth of a ride on footpaths is already a ruined ride, so this bites early.
const UNRIDABLE_FULL_FRAC = 0.15;
// Share of distance on ways cycling isn't permitted on at which that penalty is
// fully paid. Set ABOVE the observed range, not below it: measured illegal
// shares on real routes are 1.8-2.7%, so a 2% ceiling maxed out every realistic
// candidate and the term stopped ranking anything — the same saturation mistake
// STOPS_HALF_PER_KM warns about above. 5% keeps a gradient across the range
// that actually occurs.
//
// The real fix for illegal ways is the routing profile, which now prices
// foot-only access at 300 instead of stock trekking's 4 (see profiles.js) so
// BRouter stops treating a bicycle=no footway as a cheap shortcut. This term is
// the backstop for the residue BRouter genuinely can't avoid: it should prefer
// a clean route, not declare an otherwise-lovely ride worthless over 274 m.
const ILLEGAL_FULL_FRAC = 0.05;
// How much of the scenery term greenness carries, versus water. See analyseRoute.
const SCENERY_GREEN_SHARE = 0.7;
const ESCAPE_FULL_M = 8000;      // escaping in 0 m scores full marks, 8 km scores none
// Traffic lights per km at which the stops score hits half marks. Measured on
// the reference leg: tuned profile 0.065/km, fastbike 0.47/km, lowtraffic
// 1.35/km. Deliberately NOT BRouter's nodeCost, which each profile prices
// differently.
// A linear clamp01(1 - stopsPerKm/FULL) saturates at zero above FULL, so
// every candidate past that point scores identically on the feature's
// headline metric — a 17-light and a 26-light ride are indistinguishable.
// 1 / (1 + stopsPerKm/HALF) never flattens: it always keeps a gradient
// toward fewer lights, however bad the ride already is. A pleasant country
// ride measures 0.05-0.16 lights/km, so 0.15 is the point where the term
// gives up exactly half its marks.
const STOPS_HALF_PER_KM = 0.15;

const clamp01 = (v) => Math.max(0, Math.min(1, v));

function scoreRide({ analysis, retrace = 0 }) {
  const parts = {
    escape: SCORE_WEIGHTS.escape * (analysis.escapeM == null ? 0 : clamp01(1 - analysis.escapeM / ESCAPE_FULL_M)),
    stops: SCORE_WEIGHTS.stops * (1 / (1 + (analysis.stopsPerKm || 0) / STOPS_HALF_PER_KM)),
    tarmac: SCORE_WEIGHTS.tarmac * clamp01((analysis.smoothFrac || 0) - 0.5 * (analysis.roughFrac || 0) - 1.5 * (analysis.unpavedFrac || 0)),
    openRoad: SCORE_WEIGHTS.openRoad * clamp01(analysis.openFrac || 0),
    scenery: SCORE_WEIGHTS.scenery * clamp01(analysis.scenery || 0),
    retrace: -SCORE_WEIGHTS.retrace * clamp01(retrace),
    urban: -SCORE_WEIGHTS.urban * clamp01(analysis.urbanFrac || 0),
    crossings: -SCORE_WEIGHTS.crossings
      * clamp01((analysis.crossingsPerKm || 0) / CROSSINGS_FULL_PER_KM),
    unridable: -SCORE_WEIGHTS.unridable
      * clamp01((analysis.unridableFrac || 0) / UNRIDABLE_FULL_FRAC),
    illegal: -SCORE_WEIGHTS.illegal
      * clamp01((analysis.illegalFrac || 0) / ILLEGAL_FULL_FRAC),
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

// ---------- Escape corridors ----------
// A traffic light on the way out is worth this much extra detour: it is the
// stop-start riding, not the distance, that spoils the first few kilometres.
const LIGHT_COST_M = 400;
// Half the ride must not be spent escaping and coming back.
const MAX_ESCAPE_SHARE = 0.5;
const TURNAROUND_SECTOR = 42; // degrees either side of the corridor bearing

function rankCorridors(probes, targetM) {
  const list = (probes || []).filter((p) => p && p.analysis);
  const escaped = list.filter((p) => p.analysis.escapeM != null);
  if (!escaped.length) {
    // Nothing cleared within the probe distance at all — every bearing stayed
    // urban for its whole probed reach. Rather than hard-failing (there is
    // nothing to gate on distance-cost when nothing escaped), keep the best
    // of what was tried anyway, ranked by probe lights per km, so the
    // generator can still produce rides — honestly reported as staying urban
    // — instead of refusing outright. escapeCost stays null so callers can
    // tell this is the fallback ranking, not a real escape cost.
    return list
      .map((p) => ({ ...p, escapeCost: null }))
      .sort((a, b) => (a.analysis.stopsPerKm || 0) - (b.analysis.stopsPerKm || 0));
  }
  return escaped
    .filter((p) => 2 * p.analysis.escapeM <= MAX_ESCAPE_SHARE * targetM)
    .map((p) => ({ ...p, escapeCost: p.analysis.escapeM + (p.analysis.lights || 0) * LIGHT_COST_M }))
    .sort((a, b) => a.escapeCost - b.escapeCost);
}

// The places worth riding out to: in the corridor, past the edge of town, and
// ranked by closeness to the distance that makes the loop come out right.
// Returns up to `limit` candidates, best first — so callers can spread
// several ride shapes across more than one destination instead of every
// shape sharing the single best-scoring place.
function chooseTurnarounds({ start, bearing, candidates, wantM, escapeM, limit = 1 }) {
  const scored = [];
  for (const c of candidates || []) {
    const d = haversine(start.lat, start.lon, c.lat, c.lon);
    if (d <= (escapeM || 0)) continue;
    const b = bearingFrom(start, c);
    if (Math.abs(((b - bearing + 540) % 360) - 180) > TURNAROUND_SECTOR) continue;
    scored.push({ ...c, d, b, err: Math.abs(d - wantM) });
  }
  scored.sort((a, b) => a.err - b.err);
  return scored.slice(0, limit).map(({ err, ...rest }) => rest);
}

// Thin wrapper kept for existing callers/tests: just the single best pick.
function chooseTurnaround(args) {
  return chooseTurnarounds({ ...args, limit: 1 })[0] || null;
}

// ---------- Google Maps hand-off ----------
// A Maps URL cannot carry a real ride. Google's documented cap is three
// intermediate waypoints on mobile browsers (nine elsewhere), and this exists
// for phones, so three is the budget — Google then re-routes between those five
// points by its own preferences, which are usually the direct, busy roads this
// app is built to avoid. Treat the result as "roughly where the ride goes",
// never as the ride: the GPX export and the #r= share link are the lossless
// paths. Callers must say so in the UI.
const GMAPS_MAX_WAYPOINTS = 3;
const GMAPS_URL_LIMIT = 2048; // Google's documented per-request maximum

// About a metre of precision; more just eats the URL budget.
const gmapsCoord = (lat, lon) =>
  `${Math.round(lat * 1e5) / 1e5},${Math.round(lon * 1e5) / 1e5}`;

// `n` interior points spaced evenly by distance along the route.
//
// Deliberately not simplifyToWaypoints: with only three points to spend, what
// matters is that they are spread right around the ride, not that they sit on
// its sharpest corners. Shape simplifiers also degenerate on a loop, where the
// first and last point coincide and there is no baseline to measure deviation
// from — the risk being three points bunched on one side, which would describe
// a there-and-back rather than a loop.
function evenlySpacedPoints(coords, n) {
  if (!coords || coords.length < 3 || !(n >= 1)) return [];
  const cum = [0];
  for (let i = 1; i < coords.length; i++) {
    cum.push(cum[i - 1] + haversine(coords[i - 1][1], coords[i - 1][0], coords[i][1], coords[i][0]));
  }
  const total = cum[cum.length - 1];
  if (!(total > 0)) return [];

  const want = Math.min(Math.floor(n), coords.length - 2);
  const out = [], used = new Set();
  for (let k = 1; k <= want; k++) {
    const target = (total * k) / (want + 1);
    let idx = 1, best = Infinity;
    // Interior only: the endpoints are already origin and destination.
    for (let i = 1; i < coords.length - 1; i++) {
      const d = Math.abs(cum[i] - target);
      if (d < best) { best = d; idx = i; }
    }
    if (used.has(idx)) continue;
    used.add(idx);
    out.push({ lat: coords[idx][1], lon: coords[idx][0] });
  }
  return out;
}

// A Google Maps directions link approximating `coords`, or null if there is no
// route. A loop comes back with origin === destination, which Maps handles.
function googleMapsDirUrl(coords, { maxWaypoints = GMAPS_MAX_WAYPOINTS } = {}) {
  if (!coords || coords.length < 2) return null;
  const first = coords[0], last = coords[coords.length - 1];
  const params = [
    "api=1",
    `origin=${gmapsCoord(first[1], first[0])}`,
    `destination=${gmapsCoord(last[1], last[0])}`,
  ];
  const via = evenlySpacedPoints(coords, maxWaypoints);
  if (via.length) {
    // Encoded pipe: a raw one in a query string is not portable.
    params.push(`waypoints=${via.map((p) => gmapsCoord(p.lat, p.lon)).join("%7C")}`);
  }
  params.push("travelmode=bicycling");
  const url = `https://www.google.com/maps/dir/?${params.join("&")}`;
  // Five rounded coordinates is ~130 characters, so this is a guard rather than
  // an expected path — but a silently truncated URL would be worse.
  return url.length <= GMAPS_URL_LIMIT ? url : null;
}

// ---------- Cached Overpass answers ----------
// Landmarks, towns and cycle-network junctions are the generator's single
// biggest cost: measured at ~29 s of a 45 s budget, for data that is identical
// for every rider starting in the same place and changes on the timescale of
// OSM edits, not rides. Keying it onto a coarse grid and keeping it across
// sessions turns that 29 s into ~0 for every generation after the first in a
// region. These helpers are the pure half; app.js owns the localStorage I/O.

// Landmarks don't move. Long enough to survive a season of riding from the
// same address, short enough that new OSM data shows up eventually.
const OVERPASS_TTL_MS = 21 * 24 * 60 * 60 * 1000;

// A cache key from a start point and a radius, on a ~1 km grid (2 decimal
// places) and in `bucketM`-wide radius buckets. Two rides from the same
// address at the same target distance share a key; a start on the far side of
// a grid boundary does not, which costs one miss and no correctness.
function geoCacheKey(kind, lat, lon, radiusM, bucketM) {
  return `${kind}:${lat.toFixed(2)},${lon.toFixed(2)}@${Math.round(radiusM / bucketM)}`;
}

// The stored payload if the entry is well-formed and inside its TTL, else null.
// An entry timestamped in the future is rejected rather than trusted forever —
// that's a clock change or a hand-edited blob, not a fresh answer.
function cachedPayload(entry, nowMs, ttlMs) {
  if (!entry || !Number.isFinite(entry.at) || !Array.isArray(entry.data)) return null;
  const age = nowMs - entry.at;
  if (age < 0 || age > ttlMs) return null;
  return entry.data;
}

// Store `data` under `key`, dropping the oldest entries past `maxEntries` and
// any malformed neighbour. Returns a new store; never mutates the one given,
// so a failed write can't leave a half-updated cache behind.
function putCacheEntry(store, key, data, nowMs, maxEntries) {
  const next = {};
  for (const [k, v] of Object.entries(store || {})) {
    if (k === key) continue;
    if (v && Number.isFinite(v.at) && Array.isArray(v.data)) next[k] = v;
  }
  next[key] = { at: nowMs, data };
  const keys = Object.keys(next);
  const over = keys.length - Math.max(1, maxEntries);
  if (over > 0) {
    keys.sort((a, b) => next[a].at - next[b].at);
    for (const k of keys.slice(0, over)) delete next[k];
  }
  return next;
}

// ---------- Bounded-concurrency fan-out ----------
// Run `worker` over `items`, at most `concurrency` at a time, preserving input
// order. A rejected worker becomes null rather than abandoning its batch-mates.
// `shouldStop` is checked before each batch, so a deadline ends the run between
// batches and the caller keeps whatever finished.
//
// Batches rather than a rolling window: BRouter is a free public service and
// the ceiling on requests in flight wants to be obvious, not emergent.
async function runInBatches(items, concurrency, worker, { shouldStop } = {}) {
  const size = Math.max(1, Math.floor(concurrency) || 1);
  const out = [];
  for (let i = 0; i < items.length; i += size) {
    if (shouldStop && shouldStop()) break;
    const batch = items.slice(i, i + size).map((item, j) =>
      Promise.resolve().then(() => worker(item, i + j)).catch(() => null));
    out.push(...(await Promise.all(batch)));
  }
  return out;
}

// ---------- Candidate ride geometry ----------
// Three ride shapes per corridor: lean, fatter, and a third fatter still —
// so the presented options aren't all the same ride. The third exists because
// a run's winning candidate at lensFrac 0.12 on a ~12 km axis bows only ~1.4 km
// off-line, not enough to force the router onto a distinct road for the
// return leg (measured 47% retrace); 0.32 pushes the bow far enough off-axis
// that outbound and return can genuinely diverge.
const SHAPE_VARIANTS = [
  { lensFrac: 0.12, side: 1 },
  { lensFrac: 0.20, side: -1 },
  { lensFrac: 0.32, side: 1 },
];

// One entry per (corridor, shape) pair the generator will route — i.e. the
// search breadth. `maxCorridors` and `turnaroundRanks` are the knobs worth
// turning once routing is no longer serial: more corridors widens where a ride
// can head, more turnaround ranks stops every shape on one corridor riding out
// to the same landmark and coming back a near-duplicate.
function buildCandidatePlan({ corridors, variants, maxCorridors, turnaroundRanks }) {
  const ranks = Math.max(1, turnaroundRanks || 1);
  const plan = [];
  for (const corridor of (corridors || []).slice(0, maxCorridors)) {
    (variants || []).forEach((variant, i) => {
      plan.push({ corridor, variant, turnaroundRank: i % ranks });
    });
  }
  return plan;
}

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

// ---------- Riding-style default migration ----------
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

// Node (tests) only — in a browser `module` is undefined and this is skipped.
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    haversine, destPoint, bearingFrom, compass,
    escapeHTML, escapeAttr,
    filledElevations,
    parseWayTags, classifyWay,
    analyseRoute,
    gradientColor, buildGradientSegments,
    classifySurface, computeSurface, buildSurfaceSegments,
    orderPointsByProximity, simplifyToWaypoints,
    computeCues, CLIMB_CATS, computeClimbs,
    reconcileSavedRoutes, unsyncedRoutes,
    buildGPXDocument, encodeRoutePayload, decodeRouteHash,
    retraceFraction,
    SCORE_WEIGHTS, scoreRide, withinDistanceGate,
    rankCorridors, chooseTurnaround, chooseTurnarounds,
    SHAPE_VARIANTS, buildCandidateWaypoints, buildCandidatePlan,
    OVERPASS_TTL_MS, geoCacheKey, cachedPayload, putCacheEntry,
    GMAPS_MAX_WAYPOINTS, evenlySpacedPoints, googleMapsDirUrl,
    runInBatches,
    migrateProfilePref,
  };
}
