// SI units throughout. Wind is the meteorological direction it comes FROM.
export type Weather = {
  wind: number;
  gust: number;
  direction: number;
  density: number;
  wet: boolean;
};
export const calm: Weather = {
  wind: 0,
  gust: 0,
  direction: 0,
  density: 1.225,
  wet: false,
};
export type Point = { lat: number; lon: number; z: number; d: number };
export type Course = { name: string; points: Point[]; located: boolean };
export type Window = {
  id: string;
  ride: string;
  label: string;
  // Mean wheel-power terms over modeled samples. Rolling and load are per kg.
  terms?: { aero: number; rolling: number; load: number };
  legacyChoiceIds?: string[];
  // Strava segment this window follows, when it was chosen from an effort.
  segment?: string;
  // Share of modeled time whose drag used measured airspeed, not forecasts.
  measuredWind?: number;
  steadyClimb?: boolean;
  speed: number;
  grade: number;
  watts: number;
  duration: number;
  accel: number;
  heading: number;
  weather: Weather;
  flags: string[];
};
export type Ride = {
  id: string;
  name: string;
  bike: string;
  date: string;
  distance: number;
  group: boolean;
  // Start [lat, lon], when known.
  start?: [number, number];
  windows: Window[];
  issue?: string;
  // How power varied with grade on this ride, for pacing-aware predictions.
  pacing?: PacingStats;
};
export type Bike = { id: string; name: string; mass: number };
export type Model = {
  cda: number;
  crr: number;
  mass: number;
  assumedCrr: boolean;
  // Held-out mean absolute error of the speed predicted from recorded
  // power, in percent, averaged over rides.
  speedErrorPct: number;
  calibrationRides: number;
  heldOutRides: number;
  timingErrorPct: number | null;
  // Held-out speed error per ride, as [percent × seconds, seconds].
  rideErrors?: Record<string, [number, number]>;
  // Area-specific calibrations, when the rides cluster in several places.
  areas?: AreaModel[];
};
export type Area = { id: string; center: [number, number]; rides: string[] };
export type AreaModel = Area & {
  model: Model | null;
  // Held-out speed error (%) on this area's rides for each calibration.
  sharedError: number;
  areaError: number | null;
  used: boolean;
};
export const gravity = 9.80665,
  efficiency = 0.975;
// Log wind profile: ln(z/z0)/ln(10/z0) gives lower speeds at rider height
// (1–1.5 m) over terrain with roughness z0 ≈ 0.03–0.1 m.
export const riderWindFactor = 0.65;
// Equivalent translational mass of rotating wheels (kg).
export const wheelInertiaMass = 1.2;
const radians = Math.PI / 180;
export function bearing(a: Point, b: Point) {
  const dl = (b.lon - a.lon) * radians,
    p = a.lat * radians,
    q = b.lat * radians;
  return (
    Math.atan2(
      Math.sin(dl) * Math.cos(q),
      Math.cos(p) * Math.sin(q) - Math.sin(p) * Math.cos(q) * Math.cos(dl),
    ) / radians
  );
}
export function distance(a: Point, b: Point) {
  const h =
    Math.sin(((b.lat - a.lat) * radians) / 2) ** 2 +
    Math.cos(a.lat * radians) *
      Math.cos(b.lat * radians) *
      Math.sin(((b.lon - a.lon) * radians) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, h)));
}
function aero(v: number, heading: number, w: Weather) {
  const angle = (heading - w.direction) * radians;
  const wind = w.wind * riderWindFactor;
  const along = v + wind * Math.cos(angle);
  return (
    0.5 * w.density * Math.hypot(along, wind * Math.sin(angle)) * along * v
  );
}
export function watts(
  v: number,
  grade: number,
  mass: number,
  cda: number,
  crr: number,
  heading = 0,
  w = calm,
) {
  // v is horizontal speed; road speed is v / cos(theta).
  const normal = mass * gravity * v;
  return (normal * (grade + crr) + cda * aero(v * Math.hypot(1, grade), heading, w)) / efficiency;
}
// Aerodynamic power per unit CdA from measured airspeed along the direction
// of travel (e.g. a computer's wind sensor) instead of forecast wind. The
// sensor sees only the axial component, so crosswind drag is not included.
export function measuredAero(speed: number, grade: number, airspeed: number, density: number) {
  return 0.5 * density * airspeed * Math.abs(airspeed) * speed * Math.hypot(1, grade);
}
export function powerTerms(
  speed: number,
  grade: number,
  heading: number,
  weather: Weather,
  kineticPowerPerKg: number,
) {
  // Horizontal speed cancels cos(theta) in rolling and gravity.
  const rolling = gravity * speed;
  return {
    aero: aero(speed * Math.hypot(1, grade), heading, weather),
    rolling,
    load: rolling * grade + kineticPowerPerKg,
  };
}
function unitTerms(r: Window) {
  return (
    r.terms ??
    powerTerms(r.speed, r.grade, r.heading, r.weather, r.accel * r.speed)
  );
}
// accel * speed is mean kinetic power per kg. Add the effective wheel
// inertia only to that term, not gravity or rolling.
function loadPower(r: Window, mass: number, load: number) {
  return mass * load + wheelInertiaMass * r.accel * r.speed;
}
// Least-squares power fit with duration weights: the starting point for the
// speed fit. If rolling and aero terms cannot be separated, fix rolling
// resistance to the rider's assumption and fit CdA.
function powerCoefficients(rows: Window[], mass: number, fixedCrr: number) {
  if (!rows.length) return null;
  let aa = 0,
    ab = 0,
    bb = 0,
    ay = 0,
    by = 0;
  for (const r of rows) {
    const terms = unitTerms(r);
    const a = terms.aero,
      b = mass * terms.rolling;
    const y = r.watts * efficiency - loadPower(r, mass, terms.load);
    aa += a * a * r.duration;
    ab += a * b * r.duration;
    bb += b * b * r.duration;
    ay += a * y * r.duration;
    by += b * y * r.duration;
  }
  const det = aa * bb - ab * ab;
  let crr = (by * aa - ay * ab) / det,
    cda = (ay * bb - by * ab) / det;
  const assumedCrr =
    rows.length < 3 ||
    det <= 0.015 * aa * bb ||
    !(crr >= 0.001 && crr <= 0.035 && cda >= 0.12 && cda <= 0.9);
  if (assumedCrr) {
    crr = fixedCrr;
    cda = (ay - crr * ab) / aa;
  }
  return { cda, crr, assumedCrr };
}

// A window's terms at another speed. Stored terms average 1 s samples, so
// the model terms at speed v are scaled by stored / model-at-mean-speed.
type Prepared = { r: Window; aero: number; rolling: number };
function prepare(r: Window): Prepared {
  const stored = unitTerms(r),
    mean = powerTerms(r.speed, r.grade, r.heading, r.weather, r.accel * r.speed);
  const ratio = (a: number, b: number) => (b > 1e-6 && a / b > 0.25 && a / b < 4 ? a / b : 1);
  return { r, aero: ratio(stored.aero, mean.aero), rolling: ratio(stored.rolling, mean.rolling) };
}
function termsAt(p: Prepared, v: number) {
  const r = p.r,
    t = powerTerms(v, r.grade, r.heading, r.weather, r.accel * v);
  return {
    aero: t.aero * p.aero,
    rolling: t.rolling * p.rolling,
    load: unitTerms(r).load * (v / r.speed),
  };
}
function powerAt(p: Prepared, mass: number, cda: number, crr: number, v: number) {
  const t = termsAt(p, v);
  return cda * t.aero + mass * (crr * t.rolling + t.load) + wheelInertiaMass * p.r.accel * v;
}
// Speed at which the model needs the window's recorded power.
function windowSpeed(p: Prepared, mass: number, cda: number, crr: number) {
  const target = p.r.watts * efficiency;
  let lo = 0.3,
    hi = 30;
  if (powerAt(p, mass, cda, crr, lo) >= target) return lo;
  if (powerAt(p, mass, cda, crr, hi) <= target) return hi;
  let v = Math.min(hi, Math.max(lo, p.r.speed));
  for (let k = 0; k < 60; k++) {
    const f = powerAt(p, mass, cda, crr, v) - target;
    if (Math.abs(f) < 1e-6) break;
    if (f > 0) hi = v;
    else lo = v;
    const slope = (powerAt(p, mass, cda, crr, v + 1e-3) - f - target) / 1e-3;
    const next = v - f / slope;
    // Newton steps, with bisection when a step leaves the bracket.
    v = slope > 0 && next > lo && next < hi ? next : (lo + hi) / 2;
    if (hi - lo < 1e-7) break;
  }
  return v;
}
// Rides are planned from power, so CdA and Crr minimise the relative error of
// the speed each window's recorded power predicts. A power fit is attenuated
// by speed changes the model cannot see (wind, surface, position): it
// underestimates drag and moves it into rolling resistance, which makes
// climbs too slow and fast roads too fast.
function coefficients(rows: Window[], mass: number, fixedCrr: number, start?: { cda: number; crr: number; assumedCrr: boolean }) {
  const used = rows.filter((r) => r.speed > 1 && r.watts > 0 && r.duration > 0);
  const initial = start ?? powerCoefficients(used, mass, fixedCrr);
  if (!initial || !used.length) return null;
  const prepared = used.map(prepare);
  const solve = (free: boolean) => {
    let cda = Math.min(0.9, Math.max(0.12, initial.cda)),
      crr = free ? Math.min(0.035, Math.max(0.001, initial.crr)) : fixedCrr;
    for (let it = 0; it < 30; it++) {
      let aa = 0,
        ab = 0,
        bb = 0,
        ar = 0,
        br = 0;
      for (const p of prepared) {
        const v = windowSpeed(p, mass, cda, crr);
        const slope = (powerAt(p, mass, cda, crr, v + 1e-3) - powerAt(p, mass, cda, crr, v - 1e-3)) / 2e-3;
        if (!(slope > 0)) continue;
        const t = termsAt(p, v),
          w = p.r.duration,
          residual = (p.r.speed - v) / p.r.speed;
        const a = -t.aero / slope / p.r.speed,
          b = (-mass * t.rolling) / slope / p.r.speed;
        aa += a * a * w;
        ab += a * b * w;
        bb += b * b * w;
        ar += a * residual * w;
        br += b * residual * w;
      }
      let dc: number, dr: number;
      if (free) {
        const det = aa * bb - ab * ab;
        if (!(det > 0.015 * aa * bb)) return null;
        dc = (ar * bb - br * ab) / det;
        dr = (br * aa - ar * ab) / det;
      } else {
        if (!(aa > 0)) return null;
        dc = ar / aa;
        dr = 0;
      }
      cda += dc;
      crr += dr;
      if (!(cda > 0 && cda < 2 && crr > -0.05 && crr < 0.1)) return null;
      if (Math.abs(dc) < 1e-6 && Math.abs(dr) < 1e-8) break;
    }
    return { cda, crr };
  };
  let fitted = rows.length >= 3 && !initial.assumedCrr ? solve(true) : null;
  let assumedCrr = false;
  if (!fitted || !(fitted.crr >= 0.001 && fitted.crr <= 0.035 && fitted.cda >= 0.12 && fitted.cda <= 0.9)) {
    fitted = solve(false);
    assumedCrr = true;
  }
  if (!fitted || !(fitted.cda >= 0.12 && fitted.cda <= 0.9)) return null;
  return { ...fitted, assumedCrr, mass };
}
// Solve steady speed with the same descent ceiling in validation and planning.
function steadySpeed(
  mass: number,
  cda: number,
  crr: number,
  power: number,
  grade: number,
  heading: number,
  weather: Weather,
) {
  let lo = 0.1,
    hi = 60 / 3.6;
  for (let k = 0; k < 24; k++) {
    const v = (lo + hi) / 2;
    if (watts(v, grade, mass, cda, crr, heading, weather) > power) hi = v;
    else lo = v;
  }
  return (lo + hi) / 2;
}
export function fit(
  rows: Window[],
  mass: number,
  fixedCrr: number,
): Model | null {
  const model = coefficients(rows, mass, fixedCrr);
  if (!model) return null;
  const errors: number[] = [],
    timingErrors: number[] = [];
  const rideErrors: Record<string, [number, number]> = {};
  const rides = new Set(rows.map((r) => r.ride));
  for (const id of rides) {
    // Each ride is predicted from the others, starting from the full fit.
    const other = coefficients(
      rows.filter((r) => r.ride !== id),
      mass,
      fixedCrr,
      model,
    );
    if (!other) continue;
    const held = rows.filter((r) => r.ride === id && r.speed > 1 && r.watts > 0);
    let weighted = 0,
      seconds = 0,
      actualClimbing = 0,
      predictedClimbing = 0;
    for (const r of held) {
      const v = windowSpeed(prepare(r), mass, other.cda, other.crr);
      weighted += (Math.abs(v - r.speed) / r.speed) * 100 * r.duration;
      seconds += r.duration;
      if (
        r.steadyClimb !== false &&
        r.grade >= 0.02 &&
        Math.abs(r.accel) < 0.015 &&
        !r.flags.length
      ) {
        actualClimbing += r.duration;
        predictedClimbing += (r.speed * r.duration) / v;
      }
    }
    if (!seconds) continue;
    errors.push(weighted / seconds);
    rideErrors[id] = [weighted, seconds];
    if (actualClimbing > 0)
      timingErrors.push(Math.abs(predictedClimbing / actualClimbing - 1) * 100);
  }
  return {
    ...model,
    speedErrorPct: errors.length
      ? errors.reduce((a, b) => a + b, 0) / errors.length
      : 0,
    calibrationRides: rides.size,
    heldOutRides: errors.length,
    timingErrorPct: timingErrors.length
      ? timingErrors.reduce((a, b) => a + b, 0) / timingErrors.length
      : null,
    rideErrors,
  };
}
// Fits the shared model and one per area with enough rides. An area model is
// used only when its held-out error on the area's rides beats the shared
// model's there; otherwise flat or sparse areas would get unstable fits.
export const minimumAreaRides = 5;
export function fitWithAreas(
  rows: Window[],
  mass: number,
  fixedCrr: number,
  areas: Area[] = [],
): Model | null {
  const shared = fit(rows, mass, fixedCrr);
  if (!shared) return null;
  const fitted: AreaModel[] = [];
  for (const area of areas) {
    const members = new Set(area.rides);
    const areaRows = rows.filter((r) => members.has(r.ride));
    const rideIds = [...new Set(areaRows.map((r) => r.ride))];
    if (rideIds.length < minimumAreaRides) continue;
    const errors = rideIds.flatMap((id) => {
      const e = shared.rideErrors?.[id];
      return e && e[1] ? [e[0] / e[1]] : [];
    });
    if (!errors.length) continue;
    const sharedError = errors.reduce((a, b) => a + b, 0) / errors.length;
    const model = fit(areaRows, mass, fixedCrr);
    const areaError = model && model.heldOutRides >= 3 ? model.speedErrorPct : null;
    fitted.push({
      ...area,
      model,
      sharedError,
      areaError,
      used: areaError != null && areaError < sharedError,
    });
  }
  return fitted.length ? { ...shared, areas: fitted } : shared;
}
// The calibration for a location: a used area model within radiusKm of the
// point, else the shared model.
export function modelAt(model: Model, at?: { lat: number; lon: number }, radiusKm = 100) {
  if (!at || !model.areas) return { model, area: undefined };
  for (const area of model.areas) {
    const near = distance({ lat: area.center[0], lon: area.center[1], z: 0, d: 0 }, { ...at, z: 0, d: 0 }) <= radiusKm * 1000;
    if (near && area.used && area.model) return { model: area.model, area };
  }
  return { model, area: undefined };
}
const simulationStep = 1,
  minimumSpeed = 0.5,
  brakingSpeed = 60 / 3.6;
// Power multiplier by grade: how a rider redistributes effort over terrain.
export type Pacing = (grade: number) => number;
// Sideways acceleration riders accept through corners (m/s²); held-out
// segment times favoured a cautious value over sporty 2.5–4 m/s².
export const cornerAcceleration = 1.5;
export type SimulationOptions = {
  pacing?: Pacing;
  // Receives the time-weighted sum of pacing multipliers.
  usage?: { weighted: number };
  // The rider's top descending speed (m/s); defaults to 60 km/h.
  topSpeed?: number;
};
export function simulate(
  course: Course,
  model: Model,
  power: number,
  weather: Weather[] = [calm],
  { pacing, usage, topSpeed = brakingSpeed }: SimulationOptions = {},
) {
  let seconds = 0,
    v: number | undefined;
  const effectiveMass = model.mass + wheelInertiaMass;
  // Corner speed limit at each point from the heading change over the mean
  // point spacing: v ≤ √(a / curvature).
  const caps = course.points.map((b, i) => {
    if (i === 0 || i + 1 >= course.points.length) return topSpeed;
    const a = course.points[i - 1],
      c = course.points[i + 1];
    const turn = Math.abs(((bearing(b, c) - bearing(a, b) + 540) % 360) - 180) * radians,
      span = (c.d - a.d) / 2;
    return turn > 0.05 && span > 0
      ? Math.min(topSpeed, Math.max(minimumSpeed, Math.sqrt((cornerAcceleration * span) / turn)))
      : topSpeed;
  });
  for (let i = 1; i < course.points.length; i++) {
    const a = course.points[i - 1],
      b = course.points[i],
      ds = b.d - a.d;
    if (ds <= 0) continue;
    const slope = (b.z - a.z) / ds,
      heading = bearing(a, b);
    const w =
      weather[
        Math.min(
          weather.length - 1,
          Math.floor(((i - 1) * weather.length) / (course.points.length - 1)),
        )
      ] ?? calm;
    const limit = Math.min(caps[i - 1], caps[i]);
    const factor = pacing ? pacing(slope) : 1,
      p = power * factor,
      before = seconds;
    const target = Math.max(
      minimumSpeed,
      steadySpeed(model.mass, model.cda, model.crr, p, slope, heading, w),
    );
    v ??= Math.min(target, limit);
    const steps = Math.ceil(ds / simulationStep),
      step = ds / steps;
    for (let j = 0; j < steps; j++) {
      if (Math.abs(v - target) < 1e-6) {
        seconds += ((steps - j) * step) / v;
        break;
      }
      const force =
        ((p - watts(v, slope, model.mass, model.cda, model.crr, heading, w)) *
          efficiency) / v;
      // Work over distance changes kinetic energy. Bound the explicit step
      // by the local equilibrium to prevent oscillation on slow climbs.
      const speed = Math.sqrt(
        Math.max(0, v * v + (2 * force * step) / effectiveMass),
      );
      const next = Math.min(
        limit,
        Math.min(Math.max(v, target), Math.max(Math.min(v, target), speed)),
      );
      seconds += (2 * step) / (v + next);
      v = next;
    }
    if (usage) usage.weighted += factor * (seconds - before);
  }
  return seconds;
}
// Simulates with pacing while holding time-averaged power at `power`, so the
// curve only redistributes effort between climbs, flats and descents.
export function simulatePaced(
  course: Course,
  model: Model,
  power: number,
  weather: Weather[] = [calm],
  pacing?: Pacing,
  topSpeed?: number,
) {
  if (!pacing) return simulate(course, model, power, weather, { topSpeed });
  let scale = 1,
    seconds = 0;
  for (let k = 0; k < 4; k++) {
    const usage = { weighted: 0 };
    seconds = simulate(course, model, power * scale, weather, { pacing, usage, topSpeed });
    const mean = usage.weighted / seconds;
    if (!(mean > 0)) break;
    scale = 1 / mean;
  }
  return seconds;
}
// Grade bin edges for pacing curves.
export const pacingEdges = [-0.08, -0.05, -0.03, -0.015, -0.005, 0.005, 0.015, 0.03, 0.05, 0.08];
// Per bin: seconds ridden and the time integral of power relative to the
// ride's average.
export type PacingStats = {
  seconds: number[];
  relative: number[];
  // Per ride: 95th percentile speed on descents steeper than 4% (m/s).
  topSpeeds?: number[];
};
export const pacingBin = (grade: number) => pacingEdges.filter((e) => grade >= e).length;
export function addPacing(a: PacingStats | undefined, b: PacingStats): PacingStats {
  if (!a) return { seconds: [...b.seconds], relative: [...b.relative], topSpeeds: [...(b.topSpeeds ?? [])] };
  return {
    seconds: a.seconds.map((x, i) => x + b.seconds[i]),
    relative: a.relative.map((x, i) => x + b.relative[i]),
    topSpeeds: [...(a.topSpeeds ?? []), ...(b.topSpeeds ?? [])],
  };
}
// Typical top descending speed: the median over rides, once three rides
// include enough steep descending.
export function topSpeedFrom(stats: PacingStats | undefined) {
  const speeds = [...(stats?.topSpeeds ?? [])].sort((a, b) => a - b);
  return speeds.length >= 3 ? speeds[speeds.length >> 1] : undefined;
}
// A step curve; bins with little riding stay at 1.
export function pacingFrom(stats: PacingStats | undefined, minSeconds = 600): Pacing | undefined {
  if (!stats) return undefined;
  const curve = stats.seconds.map((t, i) => (t >= minSeconds ? stats.relative[i] / t : 1));
  return (grade) => Math.max(0.05, curve[pacingBin(grade)]);
}
