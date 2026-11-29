import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  addPacing,
  calm,
  type Bike,
  type Course,
  type PacingStats,
  type Ride,
  type Weather,
  type Window,
} from "../../../packages/physics/index";
import type { Results } from "./compute";
import type { PlannedCourse } from "./course";
import PhysicsWorker from "./engine.worker.ts?worker&inline";
import { api, apiBase, clearSession, connect, resume } from "./api";
import { importRideFile } from "./rideGpx";
import { SegmentImport } from "./SegmentImport";
import { TargetPower, TargetTime } from "./TargetPower";
import { useSegmentHistory, type SegmentObservation } from "./useSegmentHistory";
import { courseWeather } from "./weather";
import {
  analyzeRide,
  excludedFromHistory,
  included,
  previouslyExcluded,
  type RideDetail,
} from "./streams";
import { findAreas, markAway, recencyWeighted } from "./calibration";
import "./style.css";

type Prefs = {
  choices: Record<string, boolean>;
  assign: Record<string, string>;
  mass: Record<string, number>;
  crr: Record<string, number>;
  extra: Bike[];
  // Calibrate on recorded laps instead of automatically found steady sections.
  laps?: boolean;
};
const blank = (): Prefs => ({
  choices: {},
  assign: {},
  mass: {},
  crr: {},
  extra: [],
});
const portable = import.meta.env.MODE === "portable";
const localOwner = "local-files";
function readPrefs(owner: string): Prefs {
  try {
    return {
      ...blank(),
      ...JSON.parse(localStorage.getItem("graltitude/" + owner) || "{}"),
    };
  } catch {
    return blank();
  }
}
function duration(s: number) {
  return (
    Math.floor(Math.round(s) / 60) +
    ":" +
    String(Math.round(s) % 60).padStart(2, "0")
  );
}
const place = ([lat, lon]: [number, number]) =>
  `${Math.abs(lat).toFixed(1)}°${lat >= 0 ? "N" : "S"} ${Math.abs(lon).toFixed(1)}°${lon >= 0 ? "E" : "W"}`;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const selected = (r: Window, p: Prefs) => included(r, p.choices);
function Mark() {
  return (
    <svg
      width="32"
      height="26"
      viewBox="0 0 40 30"
      fill="none"
      aria-hidden="true"
    >
      <path d="M2 24 15 5l8 12 5-7 10 14H27L15 9 5 24z" fill="currentColor" />
    </svg>
  );
}
function Profile({ course }: { course: Course }) {
  const points = course.points,
    end = points.at(-1)!,
    low = points.reduce((v, p) => Math.min(v, p.z), Infinity),
    high = points.reduce((v, p) => Math.max(v, p.z), -Infinity);
  const line = points
    .map(
      (p, i) =>
        (i ? "L" : "M") +
        (8 + (284 * p.d) / end.d).toFixed(1) +
        " " +
        (88 - (70 * (p.z - low)) / (high - low || 1)).toFixed(1),
    )
    .join(" ");
  return (
    <svg
      className="profile"
      viewBox="0 0 300 105"
      role="img"
      aria-label={
        course.name +
        " elevation profile, " +
        Math.round(end.z - points[0].z) +
        " metres net gain"
      }
    >
      <defs>
        <pattern id="grid" width="28" height="23" patternUnits="userSpaceOnUse">
          <path d="M28 0H0V23" fill="none" stroke="#376353" strokeWidth=".9" />
        </pattern>
      </defs>
      <rect width="300" height="100" fill="url(#grid)" />
      <path d={line + " L292 97H8Z"} fill="#a3c480" opacity=".18" />
      <path
        d={line}
        fill="none"
        stroke="#d9f5ab"
        strokeWidth="2.5"
        strokeLinejoin="round"
      />
    </svg>
  );
}
function NumberSetting({
  label,
  value,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <label>
      {label}
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        onBlur={() => {
          const n = Number(text);
          if (text.trim() && Number.isFinite(n) && n >= min && n <= max)
            onChange(n);
          else setText(String(value));
        }}
      />
    </label>
  );
}
function App() {
  const [owner, setOwner] = useState(localOwner),
    [loadedRides, setRides] = useState<Ride[]>([]),
    [bikes, setBikes] = useState<Bike[]>([]);
  const [active, setActive] = useState<string[]>([]),
    [prefs, setPrefs] = useState(() => readPrefs(localOwner));
  const [fileBike, setFileBike] = useState(""),
    [groupFiles, setGroupFiles] = useState(false);
  const [openRide, setOpenRide] = useState(""),
    [status, setStatus] = useState(""),
    [busy, setBusy] = useState(false),
    [live, setLive] = useState(false);
  const [course, setCourse] = useState<PlannedCourse | null>(null),
    [power, setPower] = useState(220),
    // Plan from a power and predict the time, or from a time and solve the power.
    [goal, setGoal] = useState<"power" | "time">("power"),
    [targetSeconds, setTargetSeconds] = useState(15 * 60),
    [speed, setSpeed] = useState(30),
    [weather, setWeather] = useState<Weather[]>([calm]),
    [when, setWhen] = useState("");
  const [useHistory, setUseHistory] = useState(true);
  const [results, setResults] = useState<Results>([]),
    [newBike, setNewBike] = useState("");
  const [tab, setTab] = useState<"rides" | "plan">("rides"),
    [more, setMore] = useState(false),
    [cursor, setCursor] = useState<number | null>(null),
    [since, setSince] = useState(""),
    [paging, setPaging] = useState<string | null>(null);
  const cancelPaging = useRef(false);
  const engine = useRef<Worker | null>(null),
    busyRef = useRef(false),
    ridesWithoutPower = useRef(new Set<string>()),
    // Strava segment → analyzed rides that include an effort on it.
    segmentRides = useRef(new Map<string, Set<string>>());
  const allBikes = useMemo(
    () => [...bikes, ...prefs.extra],
    [bikes, prefs.extra],
  );
  const bikeFor = (r: Ride) => prefs.assign[r.id] ?? r.bike;
  // Loaded rides with windows from away rides flagged for review.
  const rides = useMemo(
    () => markAway(loadedRides, (r) => prefs.assign[r.id] ?? r.bike),
    [loadedRides, prefs.assign],
  );
  // Each bike's power-by-grade habits, summed over its analyzed rides.
  const pacingByBike = useMemo(() => {
    const byBike: Record<string, PacingStats> = {};
    for (const r of loadedRides) {
      if (!r.pacing) continue;
      const bike = prefs.assign[r.id] ?? r.bike;
      byBike[bike] = addPacing(byBike[bike], r.pacing);
    }
    return byBike;
  }, [loadedRides, prefs.assign]);
  // Places each bike is ridden regularly, for area-specific calibration.
  const areas = useMemo(
    () => findAreas(loadedRides, (r) => prefs.assign[r.id] ?? r.bike),
    [loadedRides, prefs.assign],
  );
  const historyRides = useMemo(
    () => rides.filter(
      (ride) =>
        /^\d+$/.test(ride.id) &&
        !ride.group &&
        active.includes(prefs.assign[ride.id] ?? ride.bike),
      ),
    [rides, active, prefs.assign],
  );
  const { search: history, retry: retryHistory } = useSegmentHistory(
    course,
    historyRides,
    live && useHistory,
  );
  const observations = history?.observations;
  const historyComplete =
    history && !history.error && history.checked === historyRides.length;
  const historyByBike = useMemo(() => {
    if (!observations?.length) return undefined;
    const byRide = new Map(historyRides.map((ride) => [ride.id, ride]));
    const byBike: Record<string, SegmentObservation[]> = {};
    for (const effort of observations) {
      const ride = byRide.get(effort.ride);
      if (!ride || excludedFromHistory(effort, ride, prefs.choices)) continue;
      const bike = prefs.assign[ride.id] ?? ride.bike;
      (byBike[bike] ??= []).push(effort);
    }
    return byBike;
  }, [observations, historyRides, prefs.assign, prefs.choices]);
  const shown = rides.filter((r) => active.includes(bikeFor(r)) || !bikeFor(r));
  const pendingRides = shown.filter((r) => !r.windows.length && !r.issue);
  const hasWorkspace = live || rides.length > 0;
  useEffect(() => {
    try {
      localStorage.setItem("graltitude/" + owner, JSON.stringify(prefs));
    } catch {
      /* storage unavailable in private browsing */
    }
  }, [owner, prefs]);
  useEffect(() => {
    engine.current = new PhysicsWorker();
    engine.current.onmessage = (e) => setResults(e.data);
    engine.current.onerror = () =>
      setStatus("The simulation worker failed. Reload to retry.");
    return () => engine.current?.terminate();
  }, []);
  useEffect(() => {
    const rows = rides.flatMap((r) =>
      r.windows
        .filter((w) => selected(w, prefs))
        .map((w) => ({ bike: bikeFor(r), date: r.date, window: w })),
    );
    engine.current?.postMessage({
      type: "fit",
      bikes: allBikes
        .filter((b) => active.includes(b.id))
        .map((b) => ({
          id: b.id,
          mass: prefs.mass[b.id] ?? b.mass,
          crr: prefs.crr[b.id] ?? 0.005,
          rows: recencyWeighted(rows.filter((r) => r.bike === b.id)),
          areas: areas.get(b.id) ?? [],
        })),
    });
  }, [rides, allBikes, prefs, active, areas]);
  useEffect(() => {
    engine.current?.postMessage({
      type: "plan",
      plan: {
        course,
        power,
        targetSeconds: goal === "time" ? targetSeconds : undefined,
        speed,
        weather,
        segmentHistory: historyByBike,
        pacing: pacingByBike,
      },
    });
  }, [course, power, goal, targetSeconds, speed, weather, historyByBike, pacingByBike]);
  async function run(fn: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setStatus("");
    try {
      await fn();
    } catch (e) {
      setStatus(errText(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  // Bikes seen so far, kept in a ref so consecutive pages in one loop see them.
  const knownBikes = useRef<Bike[]>([]);
  // Load one page of activities older than `before` (or the newest page).
  async function load(before?: number) {
    const first = before === undefined;
    const known = first ? [] : knownBikes.current;
    const query = first
      ? ""
      : "?before=" +
        before +
        "&known=" +
        encodeURIComponent(known.map((b) => b.id).join(","));
    const data = await api<{
      athlete: string;
      more: boolean;
      next: number | null;
      usage?: { usage: string; limit: string };
      rides: (Ride & { deviceWatts: boolean })[];
      gear: Record<string, string>;
    }>("/rides" + query);
    const eligible = data.rides.filter(
      (r) => r.deviceWatts === true && !ridesWithoutPower.current.has(r.id),
    );
    const fresh = [
      ...new Set(
        eligible
          .map((r) => r.bike)
          .filter((id) => id && !known.some((b) => b.id === id)),
      ),
    ];
    const added: Bike[] = fresh.map((id) => ({
      id,
      name: data.gear[id] || id,
      mass: 85,
    }));
    knownBikes.current = [...known, ...added];
    if (first) {
      const settings = readPrefs(data.athlete);
      setOwner(data.athlete);
      setPrefs(settings);
      setActive([...added, ...settings.extra].map((b) => b.id));
      setOpenRide("");
    } else setActive((old) => [...old, ...added.map((b) => b.id)]);
    setBikes(knownBikes.current);
    setLive(true);
    setRides((old) =>
      first
        ? eligible
        : [
            ...old,
            ...eligible.filter((r) => !old.some((k) => k.id === r.id)),
          ],
    );
    const next = data.more ? data.next : null;
    setMore(next != null);
    setCursor(next);
    return { next, usage: data.usage };
  }
  // Keep paging back until the oldest loaded activity predates `date`.
  async function loadSince(date: string) {
    const target = Date.parse(date + "T00:00:00Z") / 1000;
    let next = cursor;
    cancelPaging.current = false;
    try {
      while (next != null && next > target && !cancelPaging.current) {
        setPaging(new Date(next * 1000).toISOString().slice(0, 10));
        const page = await load(next);
        next = page.next;
        // Strava read limit is reported as "15-minute,daily" usage and limits.
        const [used, daily] = (page.usage?.usage ?? "").split(",").map(Number);
        const [limit, dailyLimit] = (page.usage?.limit ?? "")
          .split(",")
          .map(Number);
        if (used >= limit - 10 || daily >= dailyLimit - 20) {
          setStatus(
            "Paused near Strava's request limit. Wait 15 minutes, then continue.",
          );
          break;
        }
      }
    } finally {
      setPaging(null);
    }
  }
  useEffect(() => {
    if (portable && !apiBase) return;
    void run(async () => {
      if (await resume()) {
        try {
          await load();
        } catch (e) {
          clearSession();
          throw e;
        }
      }
    });
  }, []);
  async function importFiles(files: File[]) {
    const name = fileBike.trim();
    if (!name || !files.length) return;
    const bikeId = "local:" + name.toLowerCase();
    const added = new Map<string, Ride>();
    const messages: string[] = [];
    for (const file of files) {
      setStatus("Reading " + file.name + "…");
      try {
        const ride = await importRideFile(
          file,
          bikeId,
          groupFiles,
          prefs.choices,
        );
        if (rides.some((r) => r.id === ride.id) || added.has(ride.id))
          messages.push(file.name + " is already in this workspace.");
        else added.set(ride.id, ride);
      } catch (e) {
        messages.push(file.name + " — " + errText(e));
      }
    }
    if (added.size) {
      if (!bikes.some((b) => b.id === bikeId))
        setBikes((old) => [...old, { id: bikeId, name, mass: 85 }]);
      setActive((old) => (old.includes(bikeId) ? old : [...old, bikeId]));
      setRides((old) => [...old, ...added.values()]);
      setOpenRide(added.values().next().value!.id);
      messages.unshift(
        `Imported ${added.size} ${added.size === 1 ? "ride" : "rides"}. Check the efforts you want to use for calibration.`,
      );
    }
    setStatus(messages.join(" "));
  }
  async function analyze(r: Ride) {
    setStatus("Reviewing " + r.name + "…");
    const data = await api<RideDetail>("/rides/" + r.id);
    for (const effort of data.efforts ?? []) {
      const seen = segmentRides.current.get(effort.segment) ?? new Set<string>();
      segmentRides.current.set(effort.segment, seen.add(r.id));
    }
    if (data.eligible === false) {
      ridesWithoutPower.current.add(r.id);
      setRides((prev) => prev.filter((x) => x.id !== r.id));
      setStatus(r.name + " was excluded because measured power is unavailable.");
      return;
    }
    const repeats = Object.fromEntries(
      [...segmentRides.current].map(([segment, seen]) => [segment, seen.size]),
    );
    const analysis = await analyzeRide(r, data, prefs.choices, undefined, {
      mode: prefs.laps ? "laps" : "sections",
      repeats,
    });
    setRides((prev) =>
      prev.map((x) => (x.id === r.id ? { ...x, ...analysis } : x)),
    );
    setStatus("");
  }
  function include(windows: Window[], checked: boolean) {
    setPrefs((p) => ({
      ...p,
      choices: {
        ...p.choices,
        ...Object.fromEntries(windows.map((w) => [w.id, checked])),
      },
    }));
  }
  function chooseCourse(c: PlannedCourse) {
    setCourse(c);
    setWeather([calm]);
    setStatus("");
  }
  async function forecast() {
    if (!when || !course?.located)
      throw Error("Load a route and choose a departure time first.");
    setWeather(await courseWeather(course, new Date(when), false));
  }
  const total = shown.reduce(
    (n, r) => n + r.windows.filter((w) => selected(w, prefs)).length,
    0,
  );
  const gain = course?.points.reduce(
    (n, p, i, a) => n + (i ? Math.max(0, p.z - a[i - 1].z) : 0),
    0,
  ) ?? 0;
  const importer = (
    <SegmentImport live={live} busy={busy} run={run} choose={chooseCourse} />
  );
  return (
    <>
      <header>
        <div className="bar">
          <a className="brand" href={portable ? "#root" : "./"}>
            <Mark /> Graltitude
          </a>
          <span className="mode">
            <i />
            {live ? "Strava workspace" : rides.length ? "Local ride files" : "Not connected"}
          </span>
          {apiBase && (
            <button
              className="connect"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  if (live) {
                    try {
                      await api("/logout", {});
                    } finally {
                      clearSession();
                      location.reload();
                    }
                  } else await connect();
                })
              }
            >
              {live ? "Sign out" : "Connect with Strava"} ↗
            </button>
          )}
        </div>
      </header>
      <main>
        <div className="intro">
          <div>
            <div className="kicker">CYCLING PHYSICS</div>
            <h1>Graltitude</h1>
            <p>Calibrate your bikes and plan the next climb.</p>
          </div>
          <div className="tabset" aria-label="Workspace view">
            {(
              [
                ["rides", "Calibration"],
                ["plan", "Segment planner"],
              ] as const
            ).map(([id, label]) => (
              <button
                aria-pressed={tab === id}
                onClick={() => setTab(id)}
                key={id}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        {status && (
          <div role="status" className="notice">
            {status}
          </div>
        )}
        <div className="layout">
          <div className="work">
            {!live && tab === "rides" && (
              <section className="panel">
                <h2>{apiBase ? "Sync your Strava rides" : "Add your rides"}</h2>
                {apiBase ? (
                  <p>Select <b>Connect with Strava</b> and authorize activity access.
                    Graltitude loads recent rides with recorded power and groups them by bike.</p>
                ) : portable && (
                  <p>In the extracted Graltitude folder, open <b>Strava for Windows.cmd</b>,{" "}
                    <b>Strava for Mac.command</b> or <b>Strava for Linux.sh</b>.
                    Then select <b>Connect with Strava</b> in the browser.</p>
                )}
                <details open={apiBase ? undefined : true}>
                  <summary>Import GPX or FIT ride files</summary>
                  <p>
                    Open a ride on the Strava website and choose{" "}
                    <b>… → Export GPX</b>, or choose original Garmin/Wahoo FIT files. Pick files recorded with a power meter
                    on the same bike.
                  </p>
                  <label className="field">
                    Bike name
                    <input
                      value={fileBike}
                      onChange={(e) => setFileBike(e.target.value)}
                    />
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={groupFiles}
                      onChange={(e) => setGroupFiles(e.target.checked)}
                    />{" "}
                    Group rides
                  </label>
                  <div className="actions">
                    <label className="file">
                      Choose ride files
                      <input
                        type="file"
                        accept=".gpx,.fit"
                        multiple
                        disabled={busy || !fileBike.trim()}
                        onChange={(e) => {
                          const files = Array.from(e.currentTarget.files ?? []);
                          e.currentTarget.value = "";
                          void run(() => importFiles(files));
                        }}
                      />
                    </label>
                  </div>
                  <small>
                    Ride files stay on this laptop. Weather lookups use rounded
                    locations and dates. Reopen the files after closing the app.
                  </small>
                </details>
              </section>
            )}
            {hasWorkspace && <section className="panel">
              <div className="head">
                <h2>Your bikes</h2>
                <small>{active.length} selected</small>
              </div>
              <div className="bikes">
                {allBikes.map((b) => (
                  <label
                    className={"bike " + (active.includes(b.id) ? "on" : "")}
                    key={b.id}
                  >
                    <input
                      type="checkbox"
                      checked={active.includes(b.id)}
                      onChange={(e) =>
                        setActive((a) =>
                          e.target.checked
                            ? [...a, b.id]
                            : a.filter((v) => v !== b.id),
                        )
                      }
                    />
                    <span>
                      <strong>{b.name}</strong>
                      <small>
                        {rides.filter((r) => bikeFor(r) === b.id).length} rides
                      </small>
                    </span>
                  </label>
                ))}
              </div>
              {live && (
                <details>
                  <summary>Add a bike</summary>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!newBike.trim()) return;
                      const b = {
                        id: crypto.randomUUID(),
                        name: newBike.trim(),
                        mass: 85,
                      };
                      setPrefs((p) => ({ ...p, extra: [...p.extra, b] }));
                      setActive((a) => [...a, b.id]);
                      setNewBike("");
                    }}
                  >
                    <input
                      aria-label="New bike name"
                      placeholder="Bike name"
                      value={newBike}
                      onChange={(e) => setNewBike(e.target.value)}
                    />
                    <button>Add</button>
                  </form>
                </details>
              )}
            </section>}
            {tab === "rides" && hasWorkspace && (
              <section className="panel">
                <div className="head">
                  <div>
                    <div className="kicker">RIDE SELECTION</div>
                    <h2>Calibration rides</h2>
                  </div>
                  <small>
                    {total} {total === 1 ? "effort" : "efforts"} in use
                  </small>
                </div>
                {live && (
                  <>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={!!prefs.laps}
                      onChange={(e) => {
                        const laps = e.target.checked;
                        setPrefs((p) => ({ ...p, laps }));
                        // Re-analysis is needed to switch window types.
                        if (apiBase)
                          setRides((old) =>
                            old.map((r) => ({ ...r, windows: [], issue: undefined })),
                          );
                      }}
                    />
                    Use recorded laps instead of steady sections (for planned
                    field tests)
                  </label>
                  <div className="actions">
                    <button
                      disabled={busy || !pendingRides.length}
                      onClick={() =>
                        run(async () => {
                          for (const ride of pendingRides) await analyze(ride);
                        })
                      }
                    >
                      Analyze selected bikes
                    </button>
                    <button disabled={busy} onClick={() => run(async () => void (await load()))}>
                      Refresh list
                    </button>
                  </div>
                  </>
                )}
                {!shown.length && (
                  <p className="empty">
                    {live
                      ? "No rides with measured power for the selected bikes on the loaded pages."
                      : "No rides for the selected bikes."}
                  </p>
                )}
                {shown.map((r) => {
                  const used = r.windows.filter((w) =>
                      selected(w, prefs),
                    ).length,
                    expanded = openRide === r.id,
                    flags = [...new Set(r.windows.flatMap((w) => w.flags))];
                  return (
                    <article className="ride" key={r.id}>
                      <div className="rideRow">
                        <input
                          aria-label={"Include all efforts from " + r.name}
                          type="checkbox"
                          ref={(el) => {
                            if (el)
                              el.indeterminate =
                                used > 0 && used < r.windows.length;
                          }}
                          checked={used > 0 && used === r.windows.length}
                          disabled={!r.windows.length}
                          onChange={(e) => include(r.windows, e.target.checked)}
                        />
                        <button
                          className="rideTitle"
                          onClick={() => setOpenRide(expanded ? "" : r.id)}
                          aria-expanded={expanded}
                        >
                          <strong>{r.name}</strong>
                          <small>
                            {new Date(r.date).toLocaleDateString(undefined, {
                              month: "short",
                              day: "numeric",
                            })}{" "}
                            · {(r.distance / 1000).toFixed(1)} km ·{" "}
                            {allBikes.find((b) => b.id === bikeFor(r))?.name ||
                              "Unassigned"}
                          </small>
                        </button>
                        <span
                          className={
                            "pill " +
                            (r.issue || flags.length || r.group ? "warn" : "")
                          }
                        >
                          {r.issue
                            ? r.windows.length
                              ? "Review"
                              : "Unavailable"
                            : r.group
                              ? "Group ride"
                              : flags.length
                                ? "Review"
                                : r.windows.length
                                  ? "Ready"
                                  : "Unreviewed"}
                        </span>
                      </div>
                      {expanded && (
                        <div className="intervals">
                          <label>
                            Bike{" "}
                            <select
                              value={bikeFor(r)}
                              onChange={(e) =>
                                setPrefs((p) => ({
                                  ...p,
                                  assign: {
                                    ...p.assign,
                                    [r.id]: e.target.value,
                                  },
                                }))
                              }
                            >
                              <option value="">Unassigned</option>
                              {allBikes.map((b) => (
                                <option key={b.id} value={b.id}>
                                  {b.name}
                                </option>
                              ))}
                            </select>
                          </label>
                          {r.issue && <p>{r.issue}</p>}
                          {!r.windows.length && live && (
                            <button
                              disabled={busy}
                              onClick={() => run(() => analyze(r))}
                            >
                              Analyze ride
                            </button>
                          )}
                          {r.windows.map((w) => (
                            <label className="interval" key={w.id}>
                              <input
                                type="checkbox"
                                checked={selected(w, prefs)}
                                onChange={(e) => include([w], e.target.checked)}
                              />
                              <span>
                                {w.label}
                                {w.segment &&
                                  (segmentRides.current.get(w.segment)?.size ?? 0) > 1 &&
                                  " · ridden " +
                                    segmentRides.current.get(w.segment)!.size +
                                    "×"}{" "}
                                · {Math.round(w.watts)} W avg ·{" "}
                                {(w.grade * 100).toFixed(1)}% avg grade
                                <small>
                                  {w.flags.length > 0 &&
                                    w.flags.join(" · ") + " · "}
                                  {prefs.choices[w.id] === undefined &&
                                    previouslyExcluded(w, prefs.choices) &&
                                    "Previously excluded effort · "}
                                  {w.duration} s
                                </small>
                              </span>
                            </label>
                          ))}
                        </div>
                      )}
                    </article>
                  );
                })}
                {more && (
                  <div className="history-controls">
                    <button
                      disabled={busy}
                      onClick={() => run(async () => void (await load(cursor!)))}
                    >
                      Load older rides
                    </button>
                    <label>
                      Load rides since
                      <input
                        type="date"
                        value={since}
                        max={new Date().toISOString().slice(0, 10)}
                        onChange={(e) => setSince(e.target.value)}
                      />
                    </label>
                    <button
                      disabled={busy || !since}
                      onClick={() => run(() => loadSince(since))}
                    >
                      Load
                    </button>
                  </div>
                )}
                {paging && (
                  <p role="status">
                    Loading rides before {paging}…{" "}
                    <button onClick={() => (cancelPaging.current = true)}>
                      Cancel
                    </button>
                  </p>
                )}
              </section>
            )}
            {tab === "plan" && (
              <section className="panel">
                {importer}
                {course && (
                  <>
                    <p className="current-segment" role="status">
                      Planning for <strong>{course.name}</strong> ·{" "}
                      <a href="#prediction">View prediction</a>
                    </p>
                    <label className="field">
                      Departure time (local)
                      <input
                        type="datetime-local"
                        value={when}
                        onChange={(e) => {
                          setWhen(e.target.value);
                          setWeather([calm]);
                        }}
                        disabled={busy}
                      />
                    </label>
                    <div className="actions">
                      <button
                        disabled={busy || !course.located || !when}
                        onClick={() => run(forecast)}
                      >
                        Use forecast
                      </button>
                      <button disabled={busy} onClick={() => setWeather([calm])}>
                        Use still air
                      </button>
                    </div>
                    <small>
                      {weather.length > 1
                        ? "Open-Meteo forecast applied at three route locations."
                        : "Still air · 1.225 kg/m³ air density"}
                    </small>
                    <p className="muted">
                      Predictions assume uninterrupted riding at your average
                      power, shifted across grades the way you usually pace.
                      Speeds are limited through corners and to your usual top
                      descending speed.
                    </p>
                  </>
                )}
              </section>
            )}
            {active.length > 0 && <section className="panel">
              <div className="head">
                <h2>Bike setup</h2>
                <small>Per selected bike</small>
              </div>
              {allBikes
                .filter((b) => active.includes(b.id))
                .map((b) => (
                  <div className="setup" key={b.id}>
                    <strong>{b.name}</strong>
                    <NumberSetting
                      label="Rider + bike + kit (kg)"
                      value={prefs.mass[b.id] ?? b.mass}
                      min={25}
                      max={250}
                      step={0.1}
                      onChange={(value) =>
                        setPrefs((p) => ({
                          ...p,
                          mass: { ...p.mass, [b.id]: value },
                        }))
                      }
                    />
                    <NumberSetting
                      label="Default rolling resistance (Crr)"
                      value={prefs.crr[b.id] ?? 0.005}
                      min={0.001}
                      max={0.035}
                      step={0.001}
                      onChange={(value) =>
                        setPrefs((p) => ({
                          ...p,
                          crr: { ...p.crr, [b.id]: value },
                        }))
                      }
                    />
                  </div>
                ))}
              <small>
                The model uses the mass you enter. It estimates rolling
                resistance from your rides when it can separate it from air
                drag. Otherwise it uses your default.
              </small>
            </section>}
          </div>
          <aside>
            {!course ? (
              <section className="predict" id="prediction">
                <div className="head">
                  <div className="kicker">SEGMENT PREDICTION</div>
                </div>
                {tab === "rides" ? importer : (
                  <a href="#segment-import">
                    Import a segment to predict your time
                  </a>
                )}
              </section>
            ) : <section className="predict" id="prediction">
              <div className="head">
                <div className="kicker">SEGMENT PREDICTION</div>
                <button
                  className="import-shortcut"
                  onClick={() => {
                    setTab("plan");
                    requestAnimationFrame(() =>
                      document.getElementById("segment-import")?.focus(),
                    );
                  }}
                >
                  Import segment
                </button>
              </div>
              <h2>{course.name}</h2>
              <Profile course={course} />
              <div className="stats">
                <span>
                  <b>{(course.points.at(-1)!.d / 1000).toFixed(1)}</b> km
                </span>
                <span>
                  <b>{Math.round(gain)}</b> m gain
                </span>
              </div>
              <div className="tabset goal" aria-label="Plan from">
                {(
                  [
                    ["power", "Power → time"],
                    ["time", "Time → power"],
                  ] as const
                ).map(([id, label]) => (
                  <button aria-pressed={goal === id} onClick={() => setGoal(id)} key={id}>
                    {label}
                  </button>
                ))}
              </div>
              {goal === "power" ? (
                <TargetPower value={power} onChange={setPower} />
              ) : (
                <TargetTime value={targetSeconds} onChange={setTargetSeconds} />
              )}
              {live && course.stravaId && (
                <div className="segment-history">
                  <label className="interval">
                    <input
                      type="checkbox"
                      checked={useHistory}
                      onChange={(event) => setUseHistory(event.target.checked)}
                    />
                    Use my efforts on this segment
                  </label>
                  {useHistory && (
                    <>
                      <small role="status">
                        {history?.error
                          ? history.error
                          : (history?.checked ?? 0) < historyRides.length
                            ? `Searching synced rides (${history?.checked ?? 0} of ${historyRides.length})…`
                            : !active.length
                              ? "Select a bike to search its rides."
                              : "Matching solo efforts with recorded power and similar weather get the most weight."}
                        {!!history?.missingWeather &&
                          ` Weather unavailable for ${history.missingWeather} matching ${history.missingWeather === 1 ? "effort" : "efforts"}.`}
                      </small>
                      {(history?.error || (historyComplete && history.missingWeather > 0)) && (
                        <button className="import-shortcut" onClick={retryHistory}>
                          Retry search
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
              {results.map((r) => (
                <div className="timing" key={r.id}>
                  <span>{allBikes.find((b) => b.id === r.id)?.name}</span>
                  {"power" in r ? (
                    <>
                      <strong>{r.power != null ? Math.round(r.power) + " W" : "—"}</strong>
                      <small>
                        {r.power != null
                          ? `To finish in ${duration(targetSeconds)}, average about ${Math.round(r.power)} W.`
                          : `${duration(targetSeconds)} is out of reach even at 2000 W.`}
                      </small>
                      {r.powerRange?.[0] != null && r.powerRange[1] != null && (
                        <small>
                          Likely {Math.round(r.powerRange[0])}–{Math.round(r.powerRange[1])} W,
                          from this bike's typical speed error.
                        </small>
                      )}
                    </>
                  ) : (
                    <>
                      <strong>{r.seconds != null ? duration(r.seconds) : "—"}</strong>
                      {r.seconds != null && (
                        <small>
                          Averaging {power} W, you're predicted to finish in {duration(r.seconds)}.
                        </small>
                      )}
                      {r.range && (
                        <small>
                          Likely {duration(r.range[0])}–{duration(r.range[1])}, from this
                          bike's typical speed error.
                        </small>
                      )}
                    </>
                  )}
                  {"area" in r && r.area && (
                    <small>
                      Using the calibration from your rides around{" "}
                      {place(r.area.center)}, which predicts speed there more
                      accurately.
                    </small>
                  )}
                  {live && course.stravaId && useHistory && r.model &&
                    (r.historyEfforts || historyComplete) && (
                      <small>
                        {r.historyEfforts
                          ? `Weighted using ${r.historyEfforts} past ${r.historyEfforts === 1 ? "effort" : "efforts"} on this segment`
                          : "Using bike calibration. No comparable segment efforts found."}
                      </small>
                    )}
                  {!r.model && (
                    <small>
                      Select more usable laps or rides to fit this bike.
                    </small>
                  )}
                </div>
              ))}
              {!active.length && <p>Select a bike to predict its time.</p>}
            </section>}
            {active.length > 0 && <section className="panel model">
              <div className="kicker">NEUTRAL CONDITIONS</div>
              <h2>Flat-ground power</h2>
              <label className="slider">
                <span>
                  Target speed <b>{speed} km/h</b>
                </span>
                <input
                  type="range"
                  min="15"
                  max="50"
                  value={speed}
                  onChange={(e) => setSpeed(+e.target.value)}
                />
              </label>
              {results.map((r) => (
                <div className="readout" key={r.id}>
                  <small>{allBikes.find((b) => b.id === r.id)?.name}</small>
                  <strong>{r.model ? Math.round(r.flat!) + " W" : "—"}</strong>
                  {r.model && (
                    <small>
                      CdA {r.model.cda.toFixed(3)} m² · Crr{" "}
                      {r.model.crr.toFixed(4)}
                      {r.model.assumedCrr ? " (bike setup default)" : " (from rides)"}
                    </small>
                  )}
                </div>
              ))}
            </section>}
            {active.length > 0 && <section className="panel">
              <h2>Calibration and accuracy</h2>
              <p className="check">
                Each bike uses all its selected efforts. To check accuracy, we
                take out one ride at a time and predict it from the other rides.
              </p>
              {results.map((r) => (
                <p className="check" key={r.id}>
                  <b>{allBikes.find((b) => b.id === r.id)?.name}</b>
                  <br />
                  {r.model ? (
                    <>
                      Calibrated with {r.model.calibrationRides}{" "}
                      {r.model.calibrationRides === 1 ? "ride" : "rides"}.
                      <br />
                      {r.model.heldOutRides
                        ? `Speeds predicted from recorded power were off by ${r.model.speedErrorPct.toFixed(1)}% on average across ${r.model.heldOutRides} ${r.model.heldOutRides === 1 ? "ride" : "rides"} checked.`
                        : "Select another usable ride to check accuracy."}
                    </>
                  ) : "Select usable efforts from this bike to calibrate it."}
                  {r.model?.timingErrorPct != null &&
                    " Average time error on steady climbs was " +
                      r.model.timingErrorPct.toFixed(1) +
                      "%."}
                  {r.model?.assumedCrr &&
                    " Add a sheltered loop at several speeds to separate drag from rolling resistance."}
                  {r.model?.areas?.map((a) => (
                    <span key={a.id}>
                      <br />
                      Around {place(a.center)} ({a.rides.length} rides):{" "}
                      {a.areaError == null
                        ? `shared calibration, ${a.sharedError.toFixed(1)}% speed error there.`
                        : a.used
                          ? `own calibration, ${a.areaError.toFixed(1)}% speed error there vs ${a.sharedError.toFixed(1)}% shared.`
                          : `shared calibration, ${a.sharedError.toFixed(1)}% speed error there vs ${a.areaError.toFixed(1)}% from its own rides.`}
                    </span>
                  ))}
                </p>
              ))}
              <small>
                Segment time and power ranges apply the average speed error
                from these checks. Calibration chooses drag and rolling resistance that
                best predict your speed from your power, the same direction
                as planning.
              </small>
            </section>}
          </aside>
        </div>
      </main>
      <footer>
        <span>Graltitude</span>
        {portable && apiBase === "." && <a href="/desktop/settings">Strava settings</a>}
        <span>
          {live && "Powered by Strava · "}
          <a href="https://open-meteo.com/">Weather by Open-Meteo</a>
        </span>
      </footer>
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
