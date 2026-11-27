import { bearing, type Point } from "../../../packages/physics/index.ts";
import type { Streams } from "./streams.ts";
import { dropoutMask } from "./dropouts.ts";

// A Strava segment effort inside this ride, by stream index.
export type EffortRef = {
  segment: string;
  name?: string;
  start: number;
  end: number;
};
export type Section = {
  start: number;
  end: number;
  label: string;
  segment?: string;
  score: number;
};

// Calibration sections should hold heading, grade and power steady so the
// window average represents the physics, and stay short enough that wind
// and weather are roughly constant across them.
const baseline = 50, // m on each side for smoothed grade and heading
  maxStep = 3, // s; longer steps are gaps
  minSpeed = 3, // m/s
  minSeconds = 60,
  maxAutoSeconds = 300,
  maxSegmentSeconds = 600,
  minDistance = 300,
  headingTolerance = 25,
  segmentHeadingTolerance = 30,
  gradeRange = 0.02,
  segmentGradeRange = 0.03,
  maxCoasting = 0.1,
  maxPowerCv = 0.25,
  // Change in kinetic energy as a share of rider work (assuming ~80 kg).
  maxKineticShare = 0.08;

function angle(a: number, b: number) {
  return Math.abs(((a - b + 540) % 360) - 180);
}

export function findSections(
  s: Streams,
  efforts: EffortRef[] = [],
  repeats: Record<string, number> = {},
): Section[] {
  const t = s.time?.data ?? [],
    d = s.distance?.data ?? [],
    z = s.altitude?.data ?? [],
    p = s.watts?.data ?? [],
    ll = s.latlng?.data ?? [],
    v = s.velocity_smooth?.data,
    moving = s.moving?.data;
  if (![d, z, p, ll].every((x) => x.length === t.length) || t.length < 2) return [];
  const n = t.length;
  const point = (i: number): Point => ({ lat: ll[i]?.[0], lon: ll[i]?.[1], z: z[i], d: d[i] });
  // Centered ±50 m grade and heading suppress altitude steps and GPS jitter.
  const grade = new Float64Array(n).fill(NaN),
    heading = new Float64Array(n).fill(NaN);
  let lo = 0,
    hi = 0;
  for (let i = 0; i < n; i++) {
    while (lo < i && d[i] - d[lo] > baseline) lo++;
    if (hi < i) hi = i;
    while (hi < n - 1 && d[hi] - d[i] < baseline) hi++;
    const span = d[hi] - d[lo];
    if (span >= baseline && Number.isFinite(z[hi]) && Number.isFinite(z[lo]))
      grade[i] = (z[hi] - z[lo]) / span;
    const a = point(lo),
      b = point(hi);
    if ([a.lat, a.lon, b.lat, b.lon].every(Number.isFinite) && (a.lat !== b.lat || a.lon !== b.lon))
      heading[i] = (bearing(a, b) + 360) % 360;
  }
  // Power meter dropouts end sections and disqualify segment efforts.
  const dropped = dropoutMask(s);
  // Sample i is the step from i - 1 to i.
  const usable = (i: number) => {
    const dt = t[i] - t[i - 1],
      ds = d[i] - d[i - 1];
    return (
      dt > 0 &&
      dt <= maxStep &&
      moving?.[i] !== false &&
      !dropped[i] &&
      Number.isFinite(p[i]) &&
      p[i] >= 0 &&
      Number.isFinite(grade[i]) &&
      Number.isFinite(heading[i]) &&
      ds / dt >= minSpeed &&
      // Hard braking or sprinting: kinetic change above 0.3 J/kg per metre.
      !(v && Math.abs(v[i] ** 2 - v[i - 1] ** 2) / 2 > 0.3 * ds)
    );
  };
  // Shared quality checks; returns a score or null when unsuitable.
  function quality(start: number, end: number, headingLimit: number, gradeLimit: number) {
    const seconds = t[end] - t[start],
      meters = d[end] - d[start];
    if (seconds < minSeconds || meters < minDistance) return null;
    let x = 0,
      y = 0,
      count = 0,
      bad = 0,
      coasting = 0,
      energy = 0,
      squared = 0,
      gMin = Infinity,
      gMax = -Infinity;
    for (let i = start + 1; i <= end; i++) {
      if (dropped[i]) return null;
      if (!usable(i)) {
        bad++;
        continue;
      }
      const dt = t[i] - t[i - 1];
      x += Math.cos((heading[i] * Math.PI) / 180);
      y += Math.sin((heading[i] * Math.PI) / 180);
      count++;
      if (p[i] < 10) coasting++;
      energy += p[i] * dt;
      squared += p[i] * p[i] * dt;
      gMin = Math.min(gMin, grade[i]);
      gMax = Math.max(gMax, grade[i]);
    }
    if (!count || bad > 0.05 * (end - start) || coasting > maxCoasting * count) return null;
    if (gMax - gMin > gradeLimit) return null;
    const mean = (Math.atan2(y, x) * 180) / Math.PI;
    for (let i = start + 1; i <= end; i++)
      if (usable(i) && angle(heading[i], mean) > headingLimit) return null;
    const watts = energy / seconds;
    // Low but real power stays in, so impossibly low climbs can be flagged.
    if (watts < 20) return null;
    const cv = Math.sqrt(Math.max(0, squared / seconds - watts * watts)) / watts;
    if (cv > maxPowerCv) return null;
    if (v && Number.isFinite(v[start]) && Number.isFinite(v[end])) {
      const kinetic = (80 * Math.abs(v[end] ** 2 - v[start] ** 2)) / 2;
      if (kinetic > maxKineticShare * energy) return null;
    }
    return seconds * (1 - cv);
  }
  function describe(start: number, end: number) {
    const meters = d[end] - d[start],
      g = (z[end] - z[start]) / meters;
    const kind = g >= 0.02 ? "Steady climb" : g <= -0.01 ? "Steady descent" : Math.abs(g) < 0.01 ? "Flat" : "Steady road";
    return kind + " · " + (meters / 1000).toFixed(1) + " km · " + (g * 100).toFixed(1) + "%";
  }

  const candidates: Section[] = [];
  // Grow straight, constant-grade runs and cut them at five minutes.
  for (let i = 1; i < n; ) {
    if (!usable(i)) {
      i++;
      continue;
    }
    const start = i - 1,
      reference = heading[i];
    let gMin = grade[i],
      gMax = grade[i],
      j = i;
    for (; j < n; j++) {
      if (!usable(j) || angle(heading[j], reference) > headingTolerance) break;
      const lower = Math.min(gMin, grade[j]),
        upper = Math.max(gMax, grade[j]);
      if (upper - lower > gradeRange) break;
      gMin = lower;
      gMax = upper;
      if (t[j] - t[start] >= maxAutoSeconds) {
        j++;
        break;
      }
    }
    const end = j - 1;
    const score = end > start ? quality(start, end, headingTolerance, gradeRange) : null;
    if (score) candidates.push({ start, end, label: describe(start, end), score });
    i = Math.max(j, i + 1);
  }
  // Repeated Strava segments are preferred: the same road ridden in other
  // wind and at other speeds helps separate drag from rolling resistance.
  for (const effort of efforts) {
    const { start, end } = effort;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end >= n || end <= start) continue;
    if (t[end] - t[start] > maxSegmentSeconds) continue;
    const score = quality(start, end, segmentHeadingTolerance, segmentGradeRange);
    if (!score) continue;
    const times = repeats[effort.segment] ?? 1;
    candidates.push({
      start,
      end,
      segment: effort.segment,
      label: "Segment · " + (effort.name || effort.segment) + " · " + describe(start, end).split(" · ").slice(1).join(" · "),
      score: score * (1 + 0.25 * Math.min(times - 1, 4)),
    });
  }
  // Highest scores first, without overlap.
  const chosen: Section[] = [];
  for (const c of candidates.sort((a, b) => b.score - a.score))
    if (!chosen.some((o) => c.start < o.end && c.end > o.start)) chosen.push(c);
  return chosen.sort((a, b) => a.start - b.start);
}
