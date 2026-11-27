import { gravity, type Course, type Point, type Weather } from "../../../packages/physics/index.ts";
type Hourly = {
  time: string[];
  wind_speed_10m: number[];
  wind_direction_10m: number[];
  wind_gusts_10m: number[];
  temperature_2m: number[];
  surface_pressure: number[];
  precipitation: number[];
};
type Forecast = { hourly: Hourly; elevation?: number };
const cache = new Map<string, { data: Promise<Forecast>; expires: number }>();
function forecast(p: Point, day: string, historical: boolean) {
  const host = historical ? "historical-forecast-api" : "api";
  const url = new URL("https://" + host + ".open-meteo.com/v1/forecast");
  url.search = new URLSearchParams({
    latitude: p.lat.toFixed(1),
    longitude: p.lon.toFixed(1),
    start_date: day,
    end_date: day,
    timezone: "GMT",
    wind_speed_unit: "ms",
    hourly:
      "wind_speed_10m,wind_direction_10m,wind_gusts_10m,temperature_2m,surface_pressure,precipitation",
  }).toString();
  const key = url.href;
  if (!cache.has(key) || cache.get(key)!.expires < Date.now())
    cache.set(key, {
      expires: Date.now() + (historical ? 86400000 : 900000),
      data: fetch(url, { signal: AbortSignal.timeout(12000) })
        .then(async (r) => {
          if (!r.ok)
            throw Error("Weather data unavailable for the selected date.");
          return (await r.json()) as Forecast;
        })
        .catch((err) => {
          const entry = cache.get(key);
          if (entry) entry.expires = Date.now() + 60000;
          throw err;
        }),
    });
  return cache.get(key)!.data;
}

export async function weatherAt(
  p: Point,
  when: Date,
  historical: boolean,
): Promise<Weather> {
  const hour = Math.floor(when.getTime() / 3600000) * 3600000;
  const fraction = (when.getTime() - hour) / 3600000;
  async function sample(timestamp: number) {
    const iso = new Date(timestamp).toISOString();
    const { hourly: data, elevation } = await forecast(p, iso.slice(0, 10), historical);
    const i = data.time.indexOf(iso.slice(0, 13) + ":00");
    if (i < 0 || Object.values(data).some((v) => v[i] == null))
      throw Error("Missing hourly weather.");
    const angle = data.wind_direction_10m[i] * Math.PI / 180;
    return {
      u: data.wind_speed_10m[i] * Math.sin(angle),
      v: data.wind_speed_10m[i] * Math.cos(angle),
      gust: data.wind_gusts_10m[i],
      temperature: data.temperature_2m[i] + 273.15,
      pressure: data.surface_pressure[i] * 100,
      elevation,
      wet: data.precipitation[i] > 0.1,
    };
  }
  const a = await sample(hour);
  const b = fraction ? await sample(hour + 3600000) : a;
  const lerp = (x: number, y: number) => x + (y - x) * fraction;
  const u = lerp(a.u, b.u), v = lerp(a.v, b.v);
  const temperature = lerp(a.temperature, b.temperature);
  const pressure = lerp(a.pressure, b.pressure);
  const elevation = a.elevation;
  // Surface pressure is at the rounded coordinates' DEM elevation.
  const corrected = Number.isFinite(p.z) && p.z >= -500 && p.z <= 9000 &&
    elevation !== undefined && Number.isFinite(elevation)
    ? pressure * Math.exp(-gravity * (p.z - elevation) / (287.05 * temperature))
    : pressure;
  return {
    wind: Math.hypot(u, v),
    gust: lerp(a.gust, b.gust),
    direction: (Math.atan2(u, v) * 180 / Math.PI + 360) % 360,
    density: corrected / (287.05 * temperature),
    wet: a.wet,
  };
}

export function courseWeather(
  course: Course,
  when: Date,
  historical: boolean,
  seconds = 0,
) {
  return Promise.all(
    [1 / 6, 1 / 2, 5 / 6].map((fraction) =>
      weatherAt(
        course.points[Math.floor((course.points.length - 1) * fraction)],
        new Date(when.getTime() + seconds * fraction * 1000),
        historical,
      ),
    ),
  );
}
