import { distance, type Ride, type Window } from "../../../packages/physics/index.ts";

// Rides starting this far from a bike's usual area often use other equipment
// (rentals, travel bikes, touring loads) or weather the grid represents
// poorly, so their windows need review before they calibrate the bike.
export const awayKm = 100;
export const awayFlag = "Away from this bike's usual area";
// Recent rides count more, so the fit follows equipment and seasonal changes:
// a ride this many days older than the latest has 1/e of its weight.
export const recencyDays = 60;

type Located = Pick<Ride, "id" | "start" | "windows">;

// Ride ids far from the densest cluster of ride starts on each bike. Only
// applied when that cluster holds at least a third of the bike's rides.
export function awayRides<T extends Located>(rides: T[], bikeOf: (r: T) => string) {
  const away = new Set<string>();
  const byBike = new Map<string, T[]>();
  for (const ride of rides)
    if (ride.start) byBike.set(bikeOf(ride), [...(byBike.get(bikeOf(ride)) ?? []), ride]);
  const km = (a: [number, number], b: [number, number]) =>
    distance({ lat: a[0], lon: a[1], z: 0, d: 0 }, { lat: b[0], lon: b[1], z: 0, d: 0 }) / 1000;
  for (const group of byBike.values()) {
    if (group.length < 5) continue;
    let home = group[0].start!,
      best = -1;
    for (const ride of group) {
      const near = group.filter((other) => km(ride.start!, other.start!) <= awayKm).length;
      if (near > best) [home, best] = [ride.start!, near];
    }
    if (best * 3 < group.length) continue;
    for (const ride of group) if (km(ride.start!, home) > awayKm) away.add(ride.id);
  }
  return away;
}

// Adds the away flag to analyzed windows without changing stored rides.
export function markAway<T extends Located>(rides: T[], bikeOf: (r: T) => string): T[] {
  const away = awayRides(rides, bikeOf);
  return rides.map((ride) =>
    away.has(ride.id) && ride.windows.length
      ? {
          ...ride,
          windows: ride.windows.map((w) =>
            w.flags.includes(awayFlag) ? w : { ...w, flags: [...w.flags, awayFlag] },
          ),
        }
      : ride,
  );
}

// Scales window durations, which weight the fit, by ride age.
export function recencyWeighted(rows: { date: string; window: Window }[]) {
  const latest = Math.max(...rows.map((r) => Date.parse(r.date)));
  return rows.map(({ date, window }) => ({
    ...window,
    duration: window.duration * Math.exp(-(latest - Date.parse(date)) / (recencyDays * 86400000)),
  }));
}
