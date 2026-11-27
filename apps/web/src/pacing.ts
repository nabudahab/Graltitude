import { pacingBin, pacingEdges, type PacingStats } from "../../../packages/physics/index.ts";
import { dropoutMask } from "./dropouts.ts";
import type { Streams } from "./streams.ts";

// How this ride's power varied with grade, relative to its average moving
// power. Grades use a ±50 m baseline; meter dropouts and stops are skipped.
export function ridePacing(s: Streams): PacingStats | undefined {
  const t = s.time?.data ?? [],
    d = s.distance?.data ?? [],
    z = s.altitude?.data ?? [],
    p = s.watts?.data ?? [],
    moving = s.moving?.data;
  if (t.length < 2 || d.length !== t.length || z.length !== t.length || p.length !== t.length) return undefined;
  const dropped = dropoutMask(s);
  const use = (i: number) =>
    t[i] - t[i - 1] <= 8 && moving?.[i] !== false && !dropped[i] && Number.isFinite(p[i]) && d[i] > d[i - 1];
  let energy = 0,
    seconds = 0;
  for (let i = 1; i < t.length; i++)
    if (use(i)) {
      energy += Math.max(0, p[i]) * (t[i] - t[i - 1]);
      seconds += t[i] - t[i - 1];
    }
  if (seconds < 600 || energy <= 0) return undefined;
  const mean = energy / seconds;
  const stats: PacingStats = {
    seconds: new Array(pacingEdges.length + 1).fill(0),
    relative: new Array(pacingEdges.length + 1).fill(0),
  };
  let lo = 0,
    hi = 0;
  for (let i = 1; i < t.length; i++) {
    while (lo < i && d[i] - d[lo] > 50) lo++;
    while (hi < t.length - 1 && d[hi] - d[i] < 50) hi++;
    if (!use(i) || d[hi] - d[lo] < 50) continue;
    const bin = pacingBin((z[hi] - z[lo]) / (d[hi] - d[lo])),
      dt = t[i] - t[i - 1];
    stats.seconds[bin] += dt;
    stats.relative[bin] += (Math.max(0, p[i]) / mean) * dt;
  }
  return stats;
}
