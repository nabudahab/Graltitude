import test from "node:test";
import assert from "node:assert/strict";
import {
  awayFlag,
  awayRides,
  markAway,
  recencyWeighted,
} from "../apps/web/src/calibration.ts";
import { calm, type Window } from "../packages/physics/index.ts";

const window = (id: string): Window => ({
  id, ride: id, label: "Flat", speed: 8, grade: 0, watts: 200, duration: 100,
  accel: 0, heading: 0, weather: calm, flags: [],
});
const ride = (id: string, start: [number, number]) => ({
  id, bike: "b1", start, windows: [window(id)],
});

test("rides far from the bike's densest start cluster are away", () => {
  const rides = [
    ride("1", [40.42, -86.9]), ride("2", [40.43, -86.91]), ride("3", [40.1, -86.5]),
    ride("4", [40.6, -87.2]), ride("5", [45.9, 6.8]), ride("6", [32.0, 35.9]),
  ];
  assert.deepEqual([...awayRides(rides, (r) => r.bike)].sort(), ["5", "6"]);
  const marked = markAway(rides, (r) => r.bike);
  assert.deepEqual(marked[4].windows[0].flags, [awayFlag]);
  assert.deepEqual(marked[0].windows[0].flags, []);
  assert.equal(rides[4].windows[0].flags.length, 0, "stored rides are unchanged");
});

test("no away flags without a clear home area or enough rides", () => {
  const scattered = [
    ride("1", [40, -87]), ride("2", [32, 36]), ride("3", [25, 55]),
    ride("4", [34, -118]), ride("5", [47, 10]), ride("6", [45, 7]),
  ];
  assert.equal(awayRides(scattered, (r) => r.bike).size, 0);
  assert.equal(awayRides(scattered.slice(0, 4), (r) => r.bike).size, 0);
});

test("recency weighting keeps the latest ride whole and decays older ones", () => {
  const [old, recent] = recencyWeighted([
    { date: "2026-01-01T00:00:00Z", window: window("old") },
    { date: "2026-03-02T00:00:00Z", window: window("new") },
  ]);
  assert.equal(recent.duration, 100);
  assert.ok(Math.abs(old.duration - 100 * Math.exp(-60 / 60)) < 1e-9);
  assert.deepEqual(recencyWeighted([]), []);
});
