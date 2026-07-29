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
