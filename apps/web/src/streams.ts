import {
  bearing,
  calm,
  efficiency,
  gravity,
  measuredAero,
  powerTerms,
  type Point,
  type Ride,
  type Weather,
  type Window,
} from "../../../packages/physics/index.ts";
import { weatherAt } from "./weather.ts";
import { findSections, type EffortRef } from "./sections.ts";
import { dropoutMask, dropoutSeconds } from "./dropouts.ts";
import { ridePacing } from "./pacing.ts";

type Stream<T> = { data: T[]; original_size?: number };
export type Streams = Partial<
  Record<
    "time" | "distance" | "altitude" | "watts" | "velocity_smooth",
    Stream<number>
  >
> & {
  moving?: Stream<boolean>;
  airspeed?: Stream<number>;
  latlng?: Stream<[number, number]>;
};
export type Lap = {
  name?: string;
  number?: number;
  start: number;
  end: number;
  measured?: boolean;
};
export type RideDetail = {
  eligible?: boolean;
  streams?: Streams;
  laps?: Lap[];
  efforts?: EffortRef[];
  issue?: string;
};
export type AnalysisOptions = {
  // "sections" (default) calibrates on steady sections found in the ride and
  // falls back to laps when there are none; "laps" uses the recorded laps.
  // Held-out tests on real rides favoured sections even when laps existed.
  mode?: "laps" | "sections";
  // Times each Strava segment appears across analyzed rides.
  repeats?: Record<string, number>;
};
type Analysis = Pick<Ride, "windows" | "issue" | "pacing">;

export function previouslyExcluded(
  unit: Window,
  choices: Record<string, boolean>,
) {
  return unit.legacyChoiceIds?.some((id) => choices[id] === false) ?? false;
}

export function included(unit: Window, choices: Record<string, boolean>) {
  return (
    choices[unit.id] ??
    (!unit.flags.length && !previouslyExcluded(unit, choices))
  );
}

export function excludedFromHistory(
  effort: Pick<Lap, "start" | "end">,
  ride: Pick<Ride, "id" | "windows">,
  choices: Record<string, boolean>,
) {
  const whole = ride.id + ":whole";
  const lapPrefix = ride.id + ":lap:";
  const legacyPrefix = ride.id + "-";
  function overlaps(id: string) {
    if (id === whole) return true;
    if (!id.startsWith(lapPrefix)) return false;
    const [start, end] = id.slice(lapPrefix.length).split("-").map(Number);
    return start < effort.end && end > effort.start;
  }
  return Object.entries(choices).some(([id, keep]) => {
    if (keep) return false;
    if (overlaps(id)) return true;
    // Until a ride is analyzed, the extent of an old exclusion is unknown.
    if (ride.windows.length || !id.startsWith(legacyPrefix)) return false;
    const index = id.slice(legacyPrefix.length);
    return /^\d+$/.test(index) && Number(index) < effort.end;
  }) || ride.windows.some((window) =>
    choices[window.id] === undefined &&
    previouslyExcluded(window, choices) &&
    overlaps(window.id),
  );
}

function legacyExclusions(
  ride: string,
  choices: Record<string, boolean>,
  time: number[],
) {
  const prefix = ride + "-";
  return Object.entries(choices).flatMap(([key, included]) => {
    if (
      included ||
      !key.startsWith(prefix) ||
      !/^\d+$/.test(key.slice(prefix.length))
    )
      return [];
    // Old choices were keyed by starting stream index. Reconstruct only an
    // explicitly excluded range, including its last (possibly irregular) step.
    const start = Number(key.slice(prefix.length));
    let end = start;
    while (end < time.length - 1 && time[end] - time[start] < 60) end++;
    return [{ start, end, key }];
  });
}

export async function analyzeRide(
  ride: Pick<Ride, "id" | "date" | "group">,
  detail: RideDetail,
  choices: Record<string, boolean>,
  lookupWeather = weatherAt,
  options: AnalysisOptions = {},
): Promise<Analysis> {
  const windows: Window[] = [];
  const streams = detail.streams;
  if (detail.issue || !streams)
    return { windows, issue: detail.issue || "Ride streams are missing." };
  const time = streams.time?.data;
  if (
    !time ||
    time.length < 2 ||
    time.some((t, i) => !Number.isFinite(t) || (i > 0 && t <= time[i - 1]))
  )
    return { windows, issue: "Ride timestamps are missing or out of order." };
  for (const key of ["watts", "distance", "altitude", "latlng"] as const) {
    if (!streams[key]?.data?.length)
      return {
        windows,
        issue:
          key === "watts"
            ? "Measured power stream missing."
            : "Missing " + key + " stream.",
      };
  }
  // Lap indices refer to the original stream. Independently sampled or
  // cropped streams cannot be paired sample by sample.
  for (const [key, stream] of Object.entries(streams)) {
    if (!stream) continue;
    if (
      stream.data.length !== time.length ||
      (stream.original_size != null && stream.original_size !== time.length)
    )
      return {
        windows,
        issue:
          "The " + key + " stream does not align with the recorded samples.",
      };
  }
  const last = time.length - 1;
  const notes = new Set<string>();
  const sections =
    (options.mode ?? "sections") === "sections"
      ? findSections(streams, detail.efforts, options.repeats)
      : [];
  if (sections.length) {
    for (const section of sections) {
      const result = await summarizeUnit(ride, streams, time, section.start, section.end, lookupWeather);
      if (typeof result === "string") {
        notes.add(section.label + " — " + result);
        continue;
      }
      windows.push({
        ...result,
        ride: ride.id,
        id: ride.id + ":section:" + section.start + "-" + section.end,
        label: section.label,
        ...(section.segment ? { segment: section.segment } : {}),
      });
    }
    if (windows.length) return finish(windows, notes, streams);
  }
  if (options.mode !== "laps")
    notes.add("No steady sections found (straight, constant-grade stretches of a minute or more with steady pedalling), so the recorded laps are shown.");
  const hasLaps = !!detail.laps?.length;
  const ranges = hasLaps ? detail.laps! : [{ start: 0, end: last }];
  const excluded = legacyExclusions(ride.id, choices, time);
  let previousEnd = -1;
  for (const [index, lap] of ranges.entries()) {
    const lapLabel = "Lap " + (lap.number ?? index + 1);
    const label = !hasLaps
      ? "Whole ride"
      : lap.name && lap.name !== lapLabel
        ? lapLabel + " · " + lap.name
        : lapLabel;
    if (
      !Number.isInteger(lap.start) ||
      !Number.isInteger(lap.end) ||
      lap.start < 0 ||
      lap.end > last ||
      lap.end < lap.start ||
      lap.start < previousEnd
    ) {
      notes.add(label + " has invalid or overlapping stream boundaries.");
      continue;
    }
    // Power at sample i belongs to the step ending there. Adjacent inclusive
    // Strava ranges therefore assign the connecting step to the second lap.
    const start =
      previousEnd >= 0 && lap.start === previousEnd + 1
        ? previousEnd
        : lap.start;
    if (start > Math.max(0, previousEnd))
      notes.add("Recorded time outside lap boundaries was omitted.");
    previousEnd = lap.end;
    if (lap.measured === false) {
      notes.add(label + " has no measured power.");
      continue;
    }
    const id = hasLaps
      ? ride.id + ":lap:" + lap.start + "-" + lap.end
      : ride.id + ":whole";
    const result = await summarizeUnit(
      ride,
      streams,
      time,
      start,
      lap.end,
      lookupWeather,
    );
    if (typeof result === "string") {
      notes.add(label + " — " + result);
      continue;
    }
    windows.push({
      ...result,
      ride: ride.id,
      id,
      label,
      legacyChoiceIds: excluded
        .filter((old) => old.start < lap.end && old.end > start)
        .map((old) => old.key),
    });
  }
  if (hasLaps && previousEnd < last)
    notes.add("Recorded time outside lap boundaries was omitted.");
  return finish(windows, notes, streams);
}

export const impossiblePower = "Power too low for this climb";
export const suspectRide = "Power on this ride looks unreliable";
const minimumMass = 50;
// Any two minutes that climb 20 m or more need at least the energy to lift a
// 50 kg rider and bike, less the kinetic energy they carried in. Independent
// of road shape, so hairpin climbs that never form sections are checked too.
export function impossibleClimb(s: Streams, dropped = dropoutMask(s)) {
  const t = s.time?.data ?? [], z = s.altitude?.data ?? [], p = s.watts?.data ?? [],
    d = s.distance?.data ?? [], v = s.velocity_smooth?.data;
  let start = 0, energy = 0, glitch = false;
  for (let i = 1; i < t.length; i++) {
    const dt = t[i] - t[i - 1];
    // Blocks restart at recording gaps, where altitude can jump legitimately.
    if (dt > 8) {
      [start, energy, glitch] = [i, 0, false];
      continue;
    }
    if (Number.isFinite(p[i])) energy += Math.max(0, p[i]) * dt;
    // Altimeter jumps and meter dropouts explain a shortfall without
    // implying that the recorded power itself is wrong.
    if (!(Math.abs(z[i] - z[i - 1]) <= 5) || dropped[i]) glitch = true;
    if (t[i] - t[start] < 120) continue;
    const rise = z[i] - z[start];
    const kinetic = v && Number.isFinite(v[i]) && Number.isFinite(v[start]) ? (v[i] ** 2 - v[start] ** 2) / 2 : 0;
    const needed = minimumMass * (gravity * rise + kinetic);
    // Below 2 m/s the rider may be walking the bike.
    const riding = (d[i] - d[start]) / (t[i] - t[start]) >= 2;
    if (!glitch && riding && rise >= 20 && energy * efficiency < 0.8 * needed) return true;
    [start, energy, glitch] = [i, 0, false];
  }
  return false;
}
// One physically impossible stretch makes the whole ride suspect: motor
// assistance or a faulty meter also lowers power where it can't be seen.
function finish(windows: Window[], notes: Set<string>, streams?: Streams): Analysis {
  const dropped = streams ? dropoutMask(streams) : [];
  const lost = streams ? dropoutSeconds(streams, dropped) : 0;
  if (lost >= 60) {
    const t = streams!.time!.data;
    let riding = 0;
    for (let i = 1; i < t.length; i++) if (t[i] - t[i - 1] <= 8) riding += t[i] - t[i - 1];
    notes.add(
      `The power meter dropped out for ${Math.round(lost / 60)} min (${Math.round((100 * lost) / Math.max(1, riding))}% of riding). Those stretches are left out of calibration.`,
    );
  }
  if (windows.some((w) => w.flags.includes(impossiblePower)) || (streams && impossibleClimb(streams, dropped))) {
    for (const w of windows)
      if (!w.flags.includes(impossiblePower)) w.flags.push(suspectRide);
    notes.add("Recorded power is too low for at least one climb even where the meter was sending data (motor assistance, a lift, or a meter reading low?).");
    return { windows, issue: [...notes].join(" ") || undefined };
  }
  const pacing = streams && ridePacing(streams);
  return { windows, issue: [...notes].join(" ") || undefined, ...(pacing ? { pacing } : {}) };
}

async function summarizeUnit(
  ride: Pick<Ride, "date" | "group">,
  s: Streams,
  time: number[],
  start: number,
  end: number,
  lookupWeather: typeof weatherAt,
) {
  const flags = new Set<string>(ride.group ? ["Possible drafting"] : []);
  const terms = { aero: 0, rolling: 0, load: 0 };
  if (!s.moving) flags.add("Moving status missing");
  const lost = dropoutSeconds(s, dropoutMask(s), start + 1, end);
  if (lost > 0) flags.add(`Power meter dropped out (${lost} s)`);
  const speeds = s.velocity_smooth?.data;
  const position = (i: number): Point => ({
    lat: s.latlng!.data[i]?.[0],
    lon: s.latlng!.data[i]?.[1],
    d: s.distance!.data[i],
    z: s.altitude!.data[i],
  });
  let duration = 0,
    distance = 0,
    elevation = 0,
    energy = 0,
    squaredWatts = 0;
  let kinetic = 0,
    acceleratingSeconds = 0,
    firstHeading: number | undefined;
  let omitted = 0,
    measuredSeconds = 0;
  // Equal distance bins avoid a tiny final bin amplifying altitude quantization.
  const length = position(end).d - position(start).d;
  const binSize = length / Math.max(1, Math.ceil(length / 100));
  let binDistance = 0, binElevation = 0;
  let minGrade = Infinity,
    maxGrade = -Infinity;
  let weather: Weather = calm,
    firstWeather: Weather | undefined;
  let weatherKey = "";
  let singleWeatherCell = true;
  const epoch = Date.parse(ride.date);
  for (let i = start + 1; i <= end; i++) {
    const dt = time[i] - time[i - 1];
    const a = position(i - 1),
      b = position(i);
    const ds = b.d - a.d,
      dz = b.z - a.z,
      power = s.watts!.data[i];
    if (dt > 8 || s.moving?.data[i] === false) continue;
    if (
      ![power, a.d, b.d, a.z, b.z, a.lat, a.lon, b.lat, b.lon].every(
        Number.isFinite,
      ) ||
      ds < 0 ||
      power < 0
    )
      return "incomplete power, elevation, distance or GPS samples.";
    if (ds === 0) continue;
    const speed = ds / dt,
      grade = dz / ds,
      midpoint = (a.d + b.d) / 2;
    // Approximately 30 m centered GPS baseline, truncated at effort ends.
    let before = i - 1, after = i;
    while (before > start && midpoint - position(before).d < 15) before--;
    while (after < end && position(after).d - midpoint < 15) after++;
    const from = position(before), to = position(after);
    const validHeading = [from.lat, from.lon, to.lat, to.lon].every(Number.isFinite)
      && (from.lat !== to.lat || from.lon !== to.lon);
    const heading = validHeading ? bearing(from, to) : bearing(a, b);
    if (power < 10 && grade < -0.02) {
      omitted += dt;
      continue;
    }
    const when = new Date(epoch + time[i] * 1000);
    const key = [
      b.lat.toFixed(1),
      b.lon.toFixed(1),
      Math.floor(when.getTime() / 3600000),
    ].join("/");
    if (key !== weatherKey) {
      if (weatherKey) singleWeatherCell = false;
      weatherKey = key;
      try {
        weather = await lookupWeather(b, when, true);
        if (weather.gust > 7 || weather.gust - weather.wind > 4)
          flags.add("Gusty");
        if (weather.wet) flags.add("Wet surface");
      } catch {
        weather = calm;
        flags.add("Weather unknown");
      }
    }
    const v0 = speeds?.[i - 1],
      v1 = speeds?.[i];
    let kineticChange = 0;
    if (
      v0 != null &&
      v1 != null &&
      Number.isFinite(v0) &&
      Number.isFinite(v1) &&
      v0 >= 0 &&
      v1 >= 0
    ) {
      kineticChange = (v1 * v1 - v0 * v0) / 2;

    } else flags.add("Speed endpoints missing");
    const step = powerTerms(speed, grade, heading, weather, kineticChange / dt);
    // A wind sensor's airspeed replaces forecast wind where it was recorded.
    const air = s.airspeed?.data[i];
    if (air != null && Number.isFinite(air) && air > -10 && air < 40) {
      step.aero = measuredAero(speed, grade, air, weather.density);
      measuredSeconds += dt;
    }
    // Conservative braking check: even a light rider with high drag and
    // rolling resistance could not dissipate this much kinetic energy.
    // Require strong deceleration and an extra 0.5 W/kg margin for noise.
    if (kineticChange / ds < -0.5 &&
        step.load + 0.035 * step.rolling + 0.9 * Math.max(0, step.aero) / 25
          < power * efficiency / 250 - 0.5) {
      omitted += dt;
      continue;
    }
    firstWeather ??= weather;
    firstHeading ??= heading;
    if (!validHeading) flags.add("Uncertain heading");
    if (Math.abs(((heading - firstHeading + 540) % 360) - 180) > 45)
      flags.add("Changing direction");
    if (Math.abs(kineticChange / ds) > 0.15) acceleratingSeconds += dt;
    terms.aero += step.aero * dt;
    terms.rolling += step.rolling * dt;
    terms.load += step.load * dt;
    duration += dt;
    distance += ds;
    elevation += dz;
    energy += power * dt;
    squaredWatts += power * power * dt;
    kinetic += kineticChange;
    let remaining = ds;
    while (remaining > 0 && binSize > 0) {
      const portion = Math.min(remaining, binSize - binDistance);
      binDistance += portion;
      binElevation += portion * grade;
      remaining -= portion;
      if (binDistance >= binSize - 1e-8) {
        const binGrade = binElevation / binDistance;
        minGrade = Math.min(minGrade, binGrade);
        maxGrade = Math.max(maxGrade, binGrade);
        binDistance = binElevation = 0;
      }
    }
  }
  if (!duration || !energy)
    return "no usable moving samples with measured power.";
  if (binDistance > 1e-8) {
    minGrade = Math.min(minGrade, binElevation / binDistance);
    maxGrade = Math.max(maxGrade, binElevation / binDistance);
  }
  if (omitted) flags.add("Descending/braking omitted (" + omitted + " s)");
  const elapsed = time[end] - time[start];
  if (duration < elapsed)
    flags.add(duration + " of " + elapsed + (omitted ? " s modeled (stops, gaps or braking)" : " s modeled (stops or gaps)"));
  const watts = energy / duration,
    speed = distance / duration,
    grade = elevation / distance;
  if (duration < 45) flags.add("Short effort");
  if (speed < 2 || watts <= 25) flags.add("Low speed or power");
  if (Math.abs(grade) >= 0.22) flags.add("Steep grade");
  // Even a 50 kg rider and bike must supply gravity and kinetic power on a
  // climb. Far less than that means assistance, a lift or a faulty meter.
  const climbing = (terms.load / duration) * minimumMass;
  if (climbing > 50 && watts * efficiency < 0.8 * climbing)
    flags.add(impossiblePower);
  if (
    Math.sqrt(Math.max(0, squaredWatts / duration - watts ** 2)) >
    0.3 * watts
  )
    flags.add("Variable power");
  const accel = kinetic / distance;
  if (Math.abs(accel) > 0.04 || acceleratingSeconds > duration * 0.1)
    flags.add("Acceleration");
  return {
    speed,
    grade,
    watts,
    accel,
    duration,
    flags: [...flags],
    terms: {
      aero: terms.aero / duration,
      rolling: terms.rolling / duration,
      load: terms.load / duration,
    },
    heading: firstHeading!,
    weather: firstWeather!,
    ...(measuredSeconds ? { measuredWind: measuredSeconds / duration } : {}),
    steadyClimb:
      minGrade >= 0.02 && maxGrade - minGrade < 0.01 && singleWeatherCell,
  };
}
