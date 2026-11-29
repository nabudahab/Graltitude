import { test } from "node:test";
import assert from "node:assert/strict";
import {
  calm,
  gravity,
  efficiency,
  powerTerms,
  fit,
  watts,
  simulate,
  type Window,
  type Model,
} from "../packages/physics/index.ts";
import { makeCourse } from "../apps/web/src/course.ts";
const mass = 84,
  cda = 0.32,
  crr = 0.006;
function row(speed: number, id: string, grade = 0.035): Window {
  const weather = { ...calm, wind: 1.3, direction: 45 };
  return {
    id,
    ride: id,
    label: "Whole ride",
    accel: 0,
    heading: 25,
    duration: 90,
    watts: watts(speed, grade, mass, cda, crr, 25, weather),
    flags: [],
    grade,
    speed,
    weather,
  };
}
test("recovers known coefficients with separate ride holdouts", () => {
  const result = fit(
    [4, 6, 8, 10, 12].map((v, i) => row(v, String(i))),
    mass,
    0.005,
  )!;
  assert.ok(Math.abs(result.cda - cda) < 1e-8);
  assert.ok(Math.abs(result.crr - crr) < 1e-8);
  assert.equal(result.assumedCrr, false);
  assert.equal(result.calibrationRides, 5);
  assert.equal(result.heldOutRides, 5);
  assert.ok(result.speedErrorPct < 1e-4);
  assert.ok(result.timingErrorPct !== null && result.timingErrorPct < 0.001);
});
test("one-speed data uses the declared Crr and no empty selection produces a fit", () => {
  assert.equal(fit([], mass, crr), null);
  const result = fit([row(6, "r"), row(6, "r")], mass, crr)!;
  assert.equal(result.assumedCrr, true);
  assert.equal(result.calibrationRides, 1);
  assert.equal(result.heldOutRides, 0);
  assert.ok(Math.abs(result.cda - cda) < 1e-8);
});
const model: Model = {
  mass,
  cda,
  crr,
  speedErrorPct: 0,
  calibrationRides: 1,
  heldOutRides: 0,
  timingErrorPct: null,
  assumedCrr: false,
};
test("prediction inverts measured power and responds to wind direction", () => {
  const route = {
    name: "North",
    located: true,
    points: [
      { lat: 45, lon: 7, z: 100, d: 0 },
      { lat: 45.01, lon: 7, z: 160, d: 1000 },
    ],
  };
  const power = watts(5, 0.06, mass, cda, crr);
  const sec = simulate(route, model, power);
  assert.ok(Math.abs(sec - 200) < 0.001);
  assert.ok(simulate(route, model, power, [{ ...calm, wind: 4 }]) > sec);
  assert.ok(
    simulate(route, model, power, [{ ...calm, wind: 4, direction: 180 }]) < sec,
  );
});
test("aerodynamic power uses rider-height wind in both components", () => {
  const speed = 10;
  const wind = 4;
  const reduced = wind * 0.65;
  for (const direction of [0, 90, 180]) {
    const angle = direction * Math.PI / 180;
    const along = speed + reduced * Math.cos(angle);
    const expected = 0.5 * calm.density * Math.hypot(along, reduced * Math.sin(angle)) * along * speed;
    assert.ok(Math.abs(watts(speed, 0, 0, 1, 0, 0, { ...calm, wind, direction }) * 0.975 - expected) < 1e-9);
  }
});
test("rolling terrain carries downhill momentum into the next climb", () => {
  const route = {
    name: "Rollers",
    located: true,
    points: Array.from({ length: 11 }, (_, i) => ({
      lat: 45 + i * 0.00045,
      lon: 7,
      d: i * 50,
      z: i % 2 ? 94 : 100,
    })),
  };
  // Each isolated constant-grade segment starts at steady speed, equivalent
  // to the previous model's independent steady-state sum.
  const oldSeconds = route.points.slice(1).reduce(
    (sum, point, i) =>
      sum + simulate({ ...route, points: [route.points[i], point] }, model, 220),
    0,
  );
  assert.ok(simulate(route, model, 220) < oldSeconds);
});
test("a 25% wall remains finite at low power and after a descent", () => {
  const route = {
    name: "Wall",
    located: true,
    points: [
      { lat: 45, lon: 7, z: 100, d: 0 },
      { lat: 45.001, lon: 7, z: 85, d: 100 },
      { lat: 45.002, lon: 7, z: 110, d: 200 },
    ],
  };
  for (const power of [1, 220]) {
    const seconds = simulate(route, model, power);
    assert.ok(Number.isFinite(seconds) && seconds >= 200 / (60 / 3.6));
  }
});
test("distance-weighted elevation smoothing suppresses noise without changing net elevation", () => {
  const points = Array.from({ length: 21 }, (_, i) => ({
    lat: 45 + i * 0.00009,
    lon: 7,
    d: 100 + i * 10,
    z: 100 + i / 2 + (i === 0 || i === 20 ? 0 : i % 2 ? 4 : -4),
  }));
  const course = makeCourse("Noisy climb", points);
  assert.equal(course.points[0].z, points[0].z);
  assert.equal(course.points.at(-1)!.z, points.at(-1)!.z);
  assert.deepEqual(course.points.map((p) => p.d), [0, 50, 100, 150, 200]);
  for (const point of course.points)
    assert.ok(Math.abs(point.z - (100 + point.d * 0.05)) < 0.5);
});

test("horizontal speed gives exact gravitational work and rolling power", () => {
  const v = 5, grade = 0.3;
  const terms = powerTerms(v, grade, 0, calm, 0);
  assert.equal(terms.rolling, gravity * v);
  assert.equal(terms.load, gravity * v * grade);
  assert.ok(Math.abs(terms.aero - 0.5 * calm.density * (v * Math.hypot(1, grade)) ** 3) < 1e-10);
  assert.ok(Math.abs(watts(v, grade, mass, cda, crr) * efficiency -
    (mass * (terms.load + crr * terms.rolling) + cda * terms.aero)) < 1e-10);
});

test("wheel inertia affects only kinetic work in fit and validation", () => {
  const rows = [4, 6, 8, 10, 12].map((v, i) => {
    const r = row(v, String(i));
    r.accel = 0.1 * (i % 2 ? -1 : 1);
    r.watts += (mass + 1.2) * r.accel * v / efficiency;
    return r;
  });
  const result = fit(rows, mass, crr)!;
  assert.ok(Math.abs(result.cda - cda) < 1e-8);
  assert.ok(Math.abs(result.crr - crr) < 1e-8);
  assert.ok(result.speedErrorPct < 1e-4);
});

test("pacing redistributes power without changing its time average", async () => {
  const { simulatePaced, pacingFrom, pacingEdges } = await import("../packages/physics/index.ts");
  const climb = {
    name: "Climb", located: true,
    points: [
      { lat: 45, lon: 7, z: 100, d: 0 },
      { lat: 45.01, lon: 7, z: 160, d: 1000 },
    ],
  };
  // A uniform curve changes nothing.
  const flat = { seconds: pacingEdges.map(() => 1000).concat(1000), relative: pacingEdges.map(() => 1300).concat(1300) };
  assert.ok(Math.abs(simulatePaced(climb, model, 250, [calm], pacingFrom(flat)) - simulate(climb, model, 250)) < 0.01);
  // Pushing harder uphill and easing downhill is faster over rollers at the
  // same average power.
  const rollers = {
    name: "Rollers", located: true,
    points: Array.from({ length: 21 }, (_, i) => ({ lat: 45 + i * 0.0018, lon: 7, d: i * 200, z: 100 + (i % 2) * 10 })),
  };
  const pace = (g: number) => (g > 0.01 ? 1.4 : g < -0.01 ? 0.4 : 1);
  assert.ok(simulatePaced(rollers, model, 220, [calm], pace) < simulate(rollers, model, 220));
});

test("corners and a rider's top speed slow descents", async () => {
  const { topSpeedFrom } = await import("../packages/physics/index.ts");
  // 1 km at -8%, straight versus zig-zagging every 50 m.
  const descent = (zigzag: boolean) => ({
    name: "Descent", located: true,
    points: Array.from({ length: 21 }, (_, i) => ({
      lat: 45 + i * 0.00045, lon: 7 + (zigzag && i % 2 ? 0.0004 : 0), d: i * 50, z: 200 - i * 4,
    })),
  });
  const straight = simulate(descent(false), model, 150);
  assert.ok(simulate(descent(true), model, 150) > straight * 1.2);
  assert.ok(simulate(descent(false), model, 150, [calm], { topSpeed: 40 / 3.6 }) > straight);
  assert.equal(topSpeedFrom({ seconds: [], relative: [], topSpeeds: [15, 14] }), undefined);
  assert.equal(topSpeedFrom({ seconds: [], relative: [], topSpeeds: [15, 14, 16.5] }), 15);
});

test("calibrates on speed so unexplained speed changes do not shrink drag", () => {
  // Steady power at several levels and grades; the recorded speed differs from
  // the model's by up to ±6% (unforecast wind, surface, position).
  const rows: Window[] = [];
  const truth = { cda: 0.3, crr: 0.005, mass: 93 };
  const speedFor = (power: number, grade: number) => {
    let lo = 0.3, hi = 30;
    for (let k = 0; k < 60; k++) {
      const v = (lo + hi) / 2;
      if (watts(v, grade, truth.mass, truth.cda, truth.crr) > power) hi = v;
      else lo = v;
    }
    return (lo + hi) / 2;
  };
  let i = 0;
  for (const grade of [0, 0, 0.01, 0.03, 0.06])
    for (const power of [140, 180, 220, 260, 300])
      for (const noise of [-0.06, -0.02, 0.02, 0.06]) {
        const speed = speedFor(power, grade) * (1 + noise);
        rows.push({
          id: String(i), ride: String(i++ % 12), label: "Steady", accel: 0, heading: 0,
          duration: 120, watts: power, flags: [], grade, speed, weather: calm,
        });
      }
  const model = fit(rows, truth.mass, 0.005)!;
  assert.equal(model.assumedCrr, false);
  assert.ok(Math.abs(model.cda - truth.cda) < 0.02, `CdA ${model.cda}`);
  assert.ok(Math.abs(model.crr - truth.crr) < 0.001, `Crr ${model.crr}`);
  assert.ok(model.speedErrorPct > 3 && model.speedErrorPct < 6, `error ${model.speedErrorPct}`);
});
