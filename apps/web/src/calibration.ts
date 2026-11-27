import {
  distance,
  minimumAreaRides,
  type Area,
  type Ride,
  type Window,
} from "../../../packages/physics/index.ts";

// Rides starting this far from every area where a bike is ridden regularly
// often use other equipment (rentals, travel bikes, touring loads) or weather
// the grid represents poorly, so their windows need review first.
export const awayKm = 100;
export const awayFlag = "Away from this bike's usual area";
// Recent rides count more, so the fit follows equipment and seasonal changes:
// a ride this many days older than the latest has 1/e of its weight.
export const recencyDays = 60;

type Located = Pick<Ride, "id" | "start" | "windows">;

const km = (a: [number, number], b: [number, number]) =>
  distance({ lat: a[0], lon: a[1], z: 0, d: 0 }, { lat: b[0], lon: b[1], z: 0, d: 0 }) / 1000;

// Areas where a bike is ridden regularly: repeatedly take the ride start with
// the most other starts within awayKm, and keep groups of minimumAreaRides.
export function findAreas<T extends Located>(rides: T[], bikeOf: (r: T) => string) {
  const byBike = new Map<string, T[]>();
  for (const ride of rides)
    if (ride.start) byBike.set(bikeOf(ride), [...(byBike.get(bikeOf(ride)) ?? []), ride]);
  const areas = new Map<string, Area[]>();
  for (const [bike, group] of byBike) {
    let left = group;
    const found: Area[] = [];
    while (left.length >= minimumAreaRides) {
      let center = left[0],
        best = 0;
      for (const ride of left) {
        const near = left.filter((o) => km(ride.start!, o.start!) <= awayKm).length;
        if (near > best) [center, best] = [ride, near];
      }
      if (best < minimumAreaRides) break;
      const members = left.filter((o) => km(center.start!, o.start!) <= awayKm);
      left = left.filter((o) => !members.includes(o));
      const mean = (k: 0 | 1) => members.reduce((s, r) => s + r.start![k], 0) / members.length;
      found.push({
        id: bike + ":" + found.length,
        center: [mean(0), mean(1)],
        rides: members.map((r) => r.id),
      });
    }
    areas.set(bike, found);
  }
  return areas;
}

// Rides outside every area of a bike that has one: trips where rentals,
// travel bikes or loaded touring setups are likely.
export function awayRides<T extends Located>(rides: T[], bikeOf: (r: T) => string) {
  const away = new Set<string>();
  const areas = findAreas(rides, bikeOf);
  for (const ride of rides) {
    const own = areas.get(bikeOf(ride)) ?? [];
    if (ride.start && own.length && !own.some((a) => a.rides.includes(ride.id))) away.add(ride.id);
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
