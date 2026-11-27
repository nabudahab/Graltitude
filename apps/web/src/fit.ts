import { distance, type Point } from "../../../packages/physics/index.ts";
import type { Streams } from "./streams.ts";

type Value = number | bigint | string | (number | bigint)[];
type Field = { number: number; size: number; type: number; developer?: number };
type Definition = { global: number; little: boolean; fields: Field[] };
type Description = { name: string; units: string; type: number; scale: number; offset: number };
type RecordSample = { native: Record<number, Value>; developer: Record<string, Value>; developerByName: Record<string, Value> };
export type FitField = { name: string; units: string; count: number; number: number; developer?: number };
export type ParsedFit = {
  records: RecordSample[];
  descriptions: Map<string, Description>;
  developerIds: Map<number, Record<number, Value>>;
  crcValid: boolean | null;
  headerCrcValid: boolean | null;
};

export function fitCrc(bytes: Uint8Array) {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xa001 : 0);
  }
  return crc;
}

function numeric(value: Value | undefined): number {
  return typeof value === "number" ? value : typeof value === "bigint" ? Number(value) : NaN;
}

const widths = [1, 1, 1, 2, 2, 4, 4, 1, 4, 8, 1, 2, 4, 1, 8, 8, 8];

function decode(view: DataView, field: Field, pos: number, little: boolean): Value {
  const type = field.type & 31;
  if (type === 7) {
    const bytes = new Uint8Array(view.buffer, view.byteOffset + pos, field.size);
    const end = bytes.indexOf(0);
    return new TextDecoder().decode(end < 0 ? bytes : bytes.subarray(0, end));
  }
  const width = widths[type];
  if (!width || field.size % width) return Array.from(new Uint8Array(view.buffer, view.byteOffset + pos, field.size));
  const values: (number | bigint)[] = [];
  for (let i = pos; i < pos + field.size; i += width) {
    let value: number | bigint;
    switch (type) {
      case 1: value = view.getInt8(i); break;
      case 3: value = view.getInt16(i, little); break;
      case 5: value = view.getInt32(i, little); break;
      case 8: value = view.getFloat32(i, little); break;
      case 9: value = view.getFloat64(i, little); break;
      case 14: value = view.getBigInt64(i, little); break;
      case 15: case 16: value = view.getBigUint64(i, little); break;
      default: value = width === 1 ? view.getUint8(i) : width === 2 ? view.getUint16(i, little) : view.getUint32(i, little);
    }
    const invalid = [255, 127, 255, 32767, 65535, 2147483647, 4294967295, 0, NaN, NaN, 0, 0, 0, 255, 0x7fffffffffffffffn, 0xffffffffffffffffn, 0n][type];
    values.push(value === invalid || (typeof value === "number" && !Number.isFinite(value)) ? NaN : value);
  }
  return values.length === 1 ? values[0] : values;
}

export function parseFit(input: ArrayBuffer | Uint8Array): ParsedFit {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const header = bytes[0];
  if ((header !== 12 && header !== 14) || bytes.length < header ||
      String.fromCharCode(...bytes.subarray(8, 12)) !== ".FIT") throw Error("Invalid FIT header.");
  const end = header + view.getUint32(4, true);
  if (end > bytes.length) throw Error("Truncated FIT data.");
  const result: ParsedFit = {
    records: [], descriptions: new Map(), developerIds: new Map(),
    crcValid: bytes.length >= end + 2 ? fitCrc(bytes.subarray(0, end)) === view.getUint16(end, true) : null,
    headerCrcValid: header === 14 && view.getUint16(12, true) !== 0 ? fitCrc(bytes.subarray(0, 12)) === view.getUint16(12, true) : null,
  };
  const defs = new Map<number, Definition>();
  const pending: { sample: RecordSample; field: Field; pos: number; little: boolean }[] = [];
  let pos = header, timestamp = NaN;
  function need(size: number) {
    if (pos + size > end) throw Error("Truncated FIT record.");
  }
  function byte() { need(1); return bytes[pos++]; }
  while (pos < end) {
    const h = byte(), compressed = !!(h & 128), local = compressed ? (h >> 5) & 3 : h & 15;
    if (!compressed && (h & 64)) {
      byte();
      const architecture = byte();
      if (architecture > 1) throw Error("Invalid FIT definition architecture.");
      const little = architecture === 0;
      need(2);
      const global = view.getUint16(pos, little); pos += 2;
      const fields: Field[] = [];
      const count = byte();
      for (let i = 0; i < count; i++) fields.push({ number: byte(), size: byte(), type: byte() });
      if (h & 32) {
        const count = byte();
        for (let i = 0; i < count; i++) fields.push({ number: byte(), size: byte(), developer: byte(), type: 13 });
      }
      defs.set(local, { global, little, fields });
      continue;
    }
    const def = defs.get(local);
    if (!def) throw Error("FIT data has no local definition.");
    const sample: RecordSample = { native: {}, developer: Object.create(null), developerByName: Object.create(null) };
    if (compressed) {
      const offset = h & 31;
      if (Number.isFinite(timestamp)) {
        timestamp += (offset - (timestamp % 32) + 32) % 32;
        sample.native[253] = timestamp;
      }
    }
    for (const field of def.fields) {
      if (compressed && field.developer === undefined && field.number === 253) continue;
      need(field.size);
      if (field.developer !== undefined) {
        if (def.global === 20) pending.push({ sample, field, pos, little: def.little });
      } else sample.native[field.number] = decode(view, field, pos, def.little);
      pos += field.size;
    }
    const n = sample.native;
    if (Number.isFinite(numeric(n[253]))) timestamp = numeric(n[253]);
    if (def.global === 20) result.records.push(sample);
    if (def.global === 207) result.developerIds.set(numeric(n[3]), n);
    if (def.global === 206) result.descriptions.set(numeric(n[0]) + ":" + numeric(n[1]), {
      name: typeof n[3] === "string" ? n[3] : "",
      units: typeof n[8] === "string" ? n[8] : "",
      type: numeric(n[2]),
      scale: numeric(n[6]) || 1,
      offset: numeric(n[7]) || 0,
    });
  }
  for (const { sample, field, pos, little } of pending) {
    const key = field.developer + ":" + field.number;
    const desc = result.descriptions.get(key);
    sample.developer[key] = decode(view, { ...field, type: desc?.type ?? 13 }, pos, little);
    if (desc?.name) sample.developerByName[desc.name] = sample.developer[key];
  }
  return result;
}

const standard: Record<number, [string, string, number, number]> = {
  253: ["timestamp", "s", 1, 0], 0: ["position_lat", "degrees", 2 ** 31 / 180, 0],
  1: ["position_long", "degrees", 2 ** 31 / 180, 0], 2: ["altitude", "m", 5, 500],
  78: ["enhanced_altitude", "m", 5, 500], 5: ["distance", "m", 100, 0],
  6: ["speed", "m/s", 1000, 0], 73: ["enhanced_speed", "m/s", 1000, 0],
  7: ["power", "W", 1, 0], 13: ["temperature", "°C", 1, 0],
};

function speedFactor(units: string) {
  switch (units.toLowerCase().replace(/\s/g, "")) {
    case "m/s": case "mps": return 1;
    case "km/h": case "kmh": case "kph": return 1 / 3.6;
    case "mph": case "mi/h": return 0.44704;
    default: return NaN;
  }
}

export function fitToStreams(parsed: ParsedFit): { streams: Streams; fields: FitField[]; airspeedSource?: string } {
  const fields = new Map<string, FitField>();
  const time: number[] = [], watts: number[] = [], altitude: number[] = [],
    latlng: [number, number][] = [], distances: number[] = [], speeds: number[] = [], moving: boolean[] = [];
  const start = numeric(parsed.records[0]?.native[253]);
  let previous: Point | undefined;
  for (const sample of parsed.records) {
    for (const [key, value] of Object.entries(sample.native)) {
      const number = Number(key), info = standard[number];
      const id = "native:" + key;
      const field = fields.get(id) ?? { name: info?.[0] ?? key, units: info?.[1] ?? "", number, count: 0 };
      if (!Number.isNaN(value)) field.count++;
      fields.set(id, field);
    }
    for (const [key, value] of Object.entries(sample.developer)) {
      const desc = parsed.descriptions.get(key);
      const [developer, number] = key.split(":").map(Number);
      const field = fields.get(key) ?? { name: desc?.name || key, units: desc?.units ?? "", number, developer, count: 0 };
      if (!Number.isNaN(value)) field.count++;
      fields.set(key, field);
    }
    const get = (key: number) => numeric(sample.native[key]) / standard[key][2] - standard[key][3];
    const prefer = (a: number, b: number) => Number.isFinite(get(a)) ? get(a) : get(b);
    const t = get(253) - start, dt = t - (time.at(-1) ?? 0);
    const p = { lat: get(0), lon: get(1), z: prefer(78, 2), d: get(5) };
    const gpsStep = previous ? distance(previous, p) : 0;
    if (!Number.isFinite(p.d)) p.d = (previous?.d ?? 0) + gpsStep;
    const ds = p.d - (previous?.d ?? p.d);
    const power = get(7), speed = prefer(73, 6);
    time.push(t); watts.push(power); altitude.push(p.z); latlng.push([p.lat, p.lon]); distances.push(p.d);
    speeds.push(Number.isFinite(speed) ? speed : dt > 0 ? ds / dt : NaN);
    moving.push(!!previous && ds > 0 && Number.isFinite(power) && power >= 0);
    previous = p;
  }
  const streams: Streams = {
    time: { data: time }, watts: { data: watts }, altitude: { data: altitude },
    latlng: { data: latlng }, distance: { data: distances }, velocity_smooth: { data: speeds }, moving: { data: moving },
  };
  const candidates = [...fields.entries()].filter(([, f]) =>
    /air.?speed|wind.?speed|head.?wind|relative/i.test(f.name) && Number.isFinite(speedFactor(f.units)) && f.count > 0);
  candidates.sort(([, a], [, b]) => Number(/air.?speed/i.test(b.name)) - Number(/air.?speed/i.test(a.name)) || b.count - a.count);
  for (const [key, field] of candidates) {
    const desc = parsed.descriptions.get(key);
    const relative = /head.?wind|relative/i.test(field.name);
    const data = parsed.records.map((sample, i) => {
      const raw = numeric(field.developer === undefined ? sample.native[field.number] : sample.developer[key]);
      const speed = (raw / (desc?.scale ?? 1) - (desc?.offset ?? 0)) * speedFactor(field.units);
      return relative ? speeds[i] + speed : speed;
    });
    if (!data.some(Number.isFinite)) continue;
    streams.airspeed = { data };
    return { streams, fields: [...fields.values()], airspeedSource: field.name };
  }
  return { streams, fields: [...fields.values()] };
}
