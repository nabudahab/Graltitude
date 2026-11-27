import { gravity } from "../../../packages/physics/index.ts";
import type { Streams } from "./streams.ts";

// A power meter that drops out records 0 W while the rider keeps pedalling.
// Coasting must lose speed or height: even a slippery, heavy rider (CdA 0.15,
// Crr 0.002, 120 kg) loses energy to drag and rolling resistance. A run of
// zeros that loses clearly less energy per kg than that had propulsion the
// meter did not record.
const minimumRun = 10, // s; smoothed speed lags through brief coasting
  tolerance = 3, // J/kg of unexplained energy before calling it a dropout
  rho = 1.2,
  slipperyCdA = 0.15,
  lowCrr = 0.002,
  heavyMass = 120;

// Per-sample mask: true where power is missing because the meter dropped out.
export function dropoutMask(s: Streams): boolean[] {
  const t = s.time?.data ?? [],
    d = s.distance?.data ?? [],
    z = s.altitude?.data ?? [],
    p = s.watts?.data ?? [],
    v = s.velocity_smooth?.data;
  const mask = new Array<boolean>(t.length).fill(false);
  const speed = (i: number) =>
    v && Number.isFinite(v[i]) ? v[i] : i > 0 ? (d[i] - d[i - 1]) / Math.max(1, t[i] - t[i - 1]) : 0;
  let i = 1;
  while (i < t.length) {
    if (p[i] > 0 || !(t[i] - t[i - 1] <= 8)) {
      i++;
      continue;
    }
    // A run of zero (or missing) power without recording gaps.
    let j = i;
    while (j + 1 < t.length && !(p[j + 1] > 0) && t[j + 1] - t[j] <= 8) j++;
    const a = i - 1,
      b = j;
    if (t[b] - t[a] >= minimumRun) {
      const distance = d[b] - d[a],
        rise = z[b] - z[a],
        mean = distance / (t[b] - t[a]);
      const losses = lowCrr * gravity + (0.5 * rho * slipperyCdA * mean * mean) / heavyMass;
      const needed = gravity * rise + losses * distance;
      const available = (speed(a) ** 2 - speed(b) ** 2) / 2;
      if (mean > 1 && Number.isFinite(needed) && needed - available > tolerance)
        for (let k = i; k <= j; k++) mask[k] = true;
    }
    i = j + 1;
  }
  return mask;
}

export function dropoutSeconds(s: Streams, mask = dropoutMask(s), from = 1, to = mask.length - 1) {
  const t = s.time?.data ?? [];
  let seconds = 0;
  for (let i = Math.max(1, from); i <= to; i++) if (mask[i]) seconds += t[i] - t[i - 1];
  return seconds;
}
