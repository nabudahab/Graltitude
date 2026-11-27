import test from "node:test";
import assert from "node:assert/strict";
import {
  awayFlag,
  awayRides,
  findAreas,
  markAway,
  recencyWeighted,
} from "../apps/web/src/calibration.ts";
import { calm, fitWithAreas, modelAt, watts, type Window } from "../packages/physics/index.ts";

const window = (id: string): Window => ({
  id, ride: id, label: "Flat", speed: 8, grade: 0, watts: 200, duration: 100,
  accel: 0, heading: 0, weather: calm, flags: [],
});
const ride = (id: string, start: [number, number]) => ({
  id, bike: "b1", start, windows: [window(id)],
});

test("rides outside every regular riding area are away", () => {
  const rides = [
    ride("1", [40.42, -86.9]), ride("2", [40.43, -86.91]), ride("3", [40.1, -86.5]),
    ride("4", [40.6, -87.2]), ride("4b", [40.4, -86.8]), ride("5", [45.9, 6.8]), ride("6", [32.0, 35.9]),
  ];
  assert.deepEqual([...awayRides(rides, (r) => r.bike)].sort(), ["5", "6"]);
  const marked = markAway(rides, (r) => r.bike);
  assert.deepEqual(marked[5].windows[0].flags, [awayFlag]);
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

test("two home bases each become an area; only the trip is away", () => {
  const near = (lat: number, lon: number, n: number, prefix: string) =>
    Array.from({ length: n }, (_, i) => ride(prefix + i, [lat + i * 0.01, lon]));
  const rides = [...near(40.4, -86.9, 6, "in"), ...near(31.9, 35.9, 5, "jo"), ride("trip", [45.9, 6.8])];
  const areas = findAreas(rides, (r) => r.bike).get("b1")!;
  assert.equal(areas.length, 2);
  assert.deepEqual(areas.map((a) => a.rides.length), [6, 5]);
  assert.deepEqual([...awayRides(rides, (r) => r.bike)], ["trip"]);
});

test("an area gets its own calibration only when it predicts that area better", () => {
  const mass = 85, crr = 0.005;
  // Home rides at CdA 0.32; rides in the second area are more aero (0.24).
  const rows: Window[] = [];
  const add = (id: string, cda: number, i: number) =>
    [4, 6, 8, 10].forEach((v, k) => {
      const grade = 0.01 * ((i + k) % 4);
      const w = { ...window(id + ":" + k), ride: id, speed: v, grade, duration: 120 };
      w.watts = watts(v, grade, mass, cda, crr) * (1 + 0.01 * (((i * 7 + k) % 5) - 2));
      rows.push(w);
    });
  for (let i = 0; i < 8; i++) add("home" + i, 0.32, i);
  for (let i = 0; i < 6; i++) add("aero" + i, 0.24, i);
  const area = (id: string, center: [number, number], prefix: string, n: number) =>
    ({ id, center, rides: Array.from({ length: n }, (_, i) => prefix + i) });
  const model = fitWithAreas(rows, mass, crr, [
    area("home", [40.4, -86.9], "home", 8),
    area("aero", [47.0, -122.0], "aero", 6),
  ])!;
  const aero = model.areas!.find((a) => a.id === "aero")!;
  assert.ok(aero.used, JSON.stringify(aero));
  assert.ok(Math.abs(aero.model!.cda - 0.24) < 0.02);
  assert.equal(modelAt(model, { lat: 47.1, lon: -122.1 }).area?.id, "aero");
  assert.equal(modelAt(model, { lat: 25, lon: 55 }).model, model, "elsewhere uses the shared model");
});
