import type { Ride } from "../../../packages/physics/index.ts";
import { parseFit, fitToStreams } from "./fit.ts";
import { analyzeRide } from "./streams.ts";

export async function importRideFit(file: File, bike: string, group: boolean, choices: Record<string, boolean>): Promise<Ride> {
  const parsed = parseFit(await file.arrayBuffer());
  const { streams, airspeedSource } = fitToStreams(parsed);
  if (!streams.watts?.data.some((v) => v > 0 && Number.isFinite(v)))
    throw Error("This file contains no recorded power. Export a ride recorded with a power meter.");
  const timestamp = Number(parsed.records[0]?.native[253]);
  if (!Number.isFinite(timestamp)) throw Error("Ride timestamps are missing.");
  const date = new Date(Date.UTC(1989, 11, 31) + timestamp * 1000).toISOString();
  const ride = { id: "fit-" + date, date, bike, group, name: file.name, distance: streams.distance?.data.at(-1) ?? 0 };
  const analysis = await analyzeRide(ride, { streams }, choices);
  if (!analysis.windows.length) throw Error(analysis.issue || "No usable moving samples.");
  const issue = [analysis.issue, airspeedSource && "Wind sensor data found (field '" + airspeedSource + "').",
    (parsed.crcValid === false || parsed.headerCrcValid === false) && "FIT checksum mismatch."].filter(Boolean).join(" ");
  return { ...ride, ...analysis, issue: issue || undefined };
}
