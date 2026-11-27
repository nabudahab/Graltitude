import test from "node:test";
import assert from "node:assert/strict";
import { findSections } from "../apps/web/src/sections.ts";
import { analyzeRide, included, type Streams } from "../apps/web/src/streams.ts";
import { calm } from "../packages/physics/index.ts";

// 1 Hz ride: 180 s flat north at 8 m/s, a 20 s right turn, 200 s of 4% climb
// east at 5 m/s, then 100 s coasting down a -4% road. Altitude is quantized to
// 0.2 m as barometric recorders report it.
function ride(): Streams {
  const time: number[] = [], distance: number[] = [], altitude: number[] = [],
    watts: number[] = [], latlng: [number, number][] = [], speed: number[] = [];
  let lat = 45, lon = 7, d = 0, z = 100;
  const m = 111320, c = Math.cos((45 * Math.PI) / 180);
  for (let t = 0; t <= 500; t++) {
    let v = 8, heading = 0, g = 0, p = 200;
    if (t > 180 && t <= 200) [v, heading, p] = [6, ((t - 180) / 20) * 90, 150];
    else if (t > 200 && t <= 400) [v, heading, g, p] = [5, 90, 0.04, 250];
    else if (t > 400) [v, heading, g, p] = [12, 90, -0.04, 0];
    if (t > 0) {
      lat += (v * Math.cos((heading * Math.PI) / 180)) / m;
      lon += (v * Math.sin((heading * Math.PI) / 180)) / (m * c);
      d += v;
      z += v * g;
    }
    time.push(t);
    distance.push(d);
    altitude.push(Math.round(z * 5) / 5);
    watts.push(p);
    latlng.push([lat, lon]);
    speed.push(v);
  }
  const data = <T>(x: T[]) => ({ data: x });
  return {
    time: data(time),
    distance: data(distance),
    altitude: data(altitude),
    watts: data(watts),
    latlng: data(latlng),
    velocity_smooth: data(speed),
    moving: data(time.map(() => true)),
  };
}

test("finds the straight flat and the steady climb, not the turn or the coast", () => {
  const sections = findSections(ride());
  assert.deepEqual(
    sections.map((s) => s.label.split(" · ")[0]),
    ["Flat", "Steady climb"],
  );
  const [flat, climb] = sections;
  assert.ok(flat.end <= 185, "flat stops before the turn");
  assert.ok(climb.start >= 195 && climb.end <= 405, "climb excludes turn and coast");
});

test("a repeated Strava segment on the climb is preferred over the auto section", () => {
  const effort = { segment: "77", name: "Hill", start: 205, end: 395 };
  const repeated = findSections(ride(), [effort], { "77": 5 });
  assert.equal(repeated.find((s) => s.start >= 195)?.segment, "77");
  assert.match(repeated.find((s) => s.segment)!.label, /^Segment · Hill · /);
});

test("rejects segments that turn or coast", () => {
  const across = { segment: "1", start: 150, end: 260 }; // spans the turn
  const downhill = { segment: "2", start: 400, end: 500 }; // coasting
  assert.ok(!findSections(ride(), [across, downhill]).some((s) => s.segment));
});

test("analysis uses sections by default and they need no review", async () => {
  const { windows } = await analyzeRide(
    { id: "9", date: "2026-06-01T10:00:00Z", group: false },
    { streams: ride(), laps: [{ start: 0, end: 500 }] },
    {},
    async () => calm,
  );
  assert.equal(windows.length, 2);
  assert.ok(windows.every((w) => w.id.startsWith("9:section:")));
  assert.ok(windows.every((w) => included(w, {})), JSON.stringify(windows.map((w) => w.flags)));
  const lapWindows = (
    await analyzeRide(
      { id: "9", date: "2026-06-01T10:00:00Z", group: false },
      { streams: ride(), laps: [{ start: 0, end: 500 }] },
      {},
      async () => calm,
      { mode: "laps" },
    )
  ).windows;
  assert.deepEqual(lapWindows.map((w) => w.label), ["Lap 1"]);
});

test("a climb ridden on far too little power flags the whole ride", async () => {
  const streams = ride();
  // 30 W up the 4% climb at 5 m/s: gravity alone needs ~100 W for 50 kg.
  streams.watts!.data = streams.watts!.data.map((p, i) => (i > 200 && i <= 400 ? 30 : p));
  const { windows, issue } = await analyzeRide(
    { id: "9", date: "2026-06-01T10:00:00Z", group: false },
    { streams },
    {},
    async () => calm,
  );
  const climb = windows.find((w) => w.grade > 0.02)!;
  const flat = windows.find((w) => w.grade < 0.01)!;
  assert.ok(climb.flags.includes("Power too low for this climb"));
  assert.ok(flat.flags.includes("Power on this ride looks unreliable"));
  assert.match(issue!, /motor assistance/);
  assert.ok(!windows.some((w) => included(w, {})));
});

test("hairpin climbs on implausible power are caught without sections", async () => {
  const { impossibleClimb } = await import("../apps/web/src/streams.ts");
  const streams = ride();
  assert.equal(impossibleClimb(streams), false);
  streams.watts!.data = streams.watts!.data.map((p, i) => (i > 200 && i <= 400 ? 30 : p));
  assert.equal(impossibleClimb(streams), true);
});

test("meter dropouts are told apart from coasting and kept out of sections", async () => {
  const { dropoutMask } = await import("../apps/web/src/dropouts.ts");
  const clean = ride();
  // The last 100 s coast downhill at 0 W: physically plausible, not a dropout.
  assert.ok(!dropoutMask(clean).some(Boolean));
  // Zeros for 40 s mid-climb at steady speed: the rider kept climbing.
  const broken = ride();
  broken.watts!.data = broken.watts!.data.map((p, i) => (i > 280 && i <= 320 ? 0 : p));
  const mask = dropoutMask(broken);
  assert.ok(mask[300] && !mask[250] && !mask[450]);
  const sections = findSections(broken);
  assert.ok(sections.every((s) => s.end <= 280 || s.start >= 320), JSON.stringify(sections));
  const { issue } = await analyzeRide(
    { id: "9", date: "2026-06-01T10:00:00Z", group: false },
    { streams: broken },
    {},
    async () => calm,
  );
  assert.doesNotMatch(issue ?? "", /too low for at least one climb/);
});

test("recorded airspeed replaces forecast wind in drag", async () => {
  const analyze = async (streams: Streams) =>
    (await analyzeRide({ id: "9", date: "2026-06-01T10:00:00Z", group: false }, { streams }, {}, async () => calm)).windows;
  const [still] = await analyze(ride());
  const windy = ride();
  // A 3 m/s headwind the forecast missed, seen by the wind sensor.
  windy.airspeed = { data: windy.velocity_smooth!.data.map((v) => v + 3) };
  const [measured] = await analyze(windy);
  assert.equal(measured.measuredWind, 1);
  assert.equal(still.measuredWind, undefined);
  const ratio = measured.terms!.aero / still.terms!.aero;
  assert.ok(Math.abs(ratio - (11 / 8) ** 2) < 0.02, String(ratio));
});
