import { test } from "node:test";
import assert from "node:assert/strict";
import { weatherAt } from "../apps/web/src/weather.ts";
import { calculate } from "../apps/web/src/compute.ts";
import { calm, gravity, watts, type Model } from "../packages/physics/index.ts";

test("weather interpolates vectors and conditions across midnight and corrects density", async (t) => {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    const day = url.searchParams.get("start_date")!;
    calls.push(day);
    const first = day === "2026-01-01";
    return Response.json({
      elevation: 100,
      hourly: {
        time: [day + (first ? "T23:00" : "T00:00")],
        wind_speed_10m: [10],
        wind_direction_10m: [first ? 350 : 10],
        wind_gusts_10m: [first ? 12 : 16],
        temperature_2m: [first ? 10 : 20],
        surface_pressure: [first ? 1000 : 980],
        precipitation: [first ? 0.2 : 0],
      },
    });
  });
  const p = { lat: 45, lon: 7, z: 1000, d: 0 };
  const when = new Date("2026-01-01T23:30:00Z");
  const w = await weatherAt(p, when, false);
  assert.ok(Math.abs(w.wind - 10 * Math.cos(Math.PI / 18)) < 1e-9);
  assert.ok(Math.min(w.direction, 360 - w.direction) < 1e-9);
  assert.equal(w.gust, 14);
  assert.equal(w.wet, true);
  const gridDensity = 99000 / (287.05 * 288.15);
  assert.ok(Math.abs(w.density - gridDensity * Math.exp(-gravity * 900 / (287.05 * 288.15))) < 1e-9);
  for (const z of [NaN, Infinity, -501, 9001, 100]) {
    assert.ok(Math.abs((await weatherAt({ ...p, z }, when, false)).density - gridDensity) < 1e-9);
  }
  const exact = await weatherAt(p, new Date("2026-01-02T00:00:00Z"), false);
  assert.equal(exact.wet, false);
  assert.equal(exact.gust, 16);
  assert.deepEqual(calls, ["2026-01-01", "2026-01-02"]);
});

test("flat power uses mean forecast density without wind", () => {
  const model: Model = {
    mass: 84, cda: 0.32, crr: 0.006, assumedCrr: false,
    speedErrorPct: 0, calibrationRides: 1, heldOutRides: 0, timingErrorPct: null,
  };
  const job = { course: null, power: 200, speed: 36, weather: [
    { ...calm, density: 1, wind: 20 },
    { ...calm, density: 0.8, wind: 10 },
  ] };
  const bikes = [{ id: "bike", model }];
  assert.equal(calculate(bikes, job)[0].flat,
    watts(10, 0, model.mass, model.cda, model.crr, 0, { ...calm, density: 0.9 }));
  assert.equal(calculate(bikes, { ...job, weather: [] })[0].flat,
    watts(10, 0, model.mass, model.cda, model.crr));
});
