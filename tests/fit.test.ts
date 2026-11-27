import assert from "node:assert/strict";
import test from "node:test";
import { fitCrc, parseFit, fitToStreams } from "../apps/web/src/fit.ts";
import { importRideFit } from "../apps/web/src/rideFit.ts";
import { importRideFile } from "../apps/web/src/rideGpx.ts";

type Field = [number, number, number];
function integer(value: number, size: number, little = true) {
  const bytes = Array.from({ length: size }, (_, i) => (value >>> (8 * i)) & 255);
  return little ? bytes : bytes.reverse();
}
function fixture(name?: string, units = "m/s", big = false, headerSize = 14) {
  const bytes: number[] = [];
  const definition = (local: number, global: number, fields: Field[], dev: Field[] = []) => {
    bytes.push(64 | local | (dev.length ? 32 : 0), 0, +big, ...integer(global, 2, !big), fields.length, ...fields.flat());
    if (dev.length) bytes.push(dev.length, ...dev.flat());
  };
  const write = (value: number, size: number) => bytes.push(...integer(value, size, !big));
  const string = (s: string, size: number) => bytes.push(...Array.from({ length: size }, (_, i) => s.charCodeAt(i) || 0));
  if (name) {
    definition(1, 207, [[3, 1, 2]]);
    bytes.push(1, 0);
    definition(1, 206, [[0, 1, 2], [1, 1, 2], [2, 1, 2], [3, 24, 7], [8, 8, 7]]);
    bytes.push(1, 0, 9, 0x84);
    string(name, 24); string(units, 8);
  }
  definition(0, 20, [[253, 4, 0x86], [0, 4, 0x85], [1, 4, 0x85], [2, 2, 0x84], [5, 4, 0x86], [6, 2, 0x84], [7, 2, 0x84], [13, 1, 1], [99, 1, 2], [78, 4, 0x86], [73, 4, 0x86]], name ? [[9, 2, 0]] : []);
  const start = 1100000030;
  for (let i = 0; i < 5; i++) {
    bytes.push(i ? 128 | ((start + i) & 31) : 0);
    if (!i) write(start, 4);
    write(2 ** 29 + i * 800, 4); write(-(2 ** 29), 4);
    write(3000, 2); write(i * 800, 4); write(7000, 2);
    write(i === 2 ? 65535 : 200, 2); write(-5, 1); write(42, 1);
    write(i === 1 ? 0xffffffff : 3100, 4); write(8000, 4);
    if (name) write(i === 3 ? 65535 : units === "km/h" ? 36 : 10, 2);
  }
  const header = [headerSize, 0x20, 0, 0, ...integer(bytes.length, 4), 46, 70, 73, 84];
  if (headerSize === 14) header.push(...integer(fitCrc(Uint8Array.from(header)), 2));
  const body = Uint8Array.from([...header, ...bytes]);
  return Uint8Array.from([...body, ...integer(fitCrc(body), 2)]);
}

test("standard FIT fields, invalid values, compressed timestamps and unknown fields", () => {
  for (const big of [false, true]) {
    const parsed = parseFit(fixture(undefined, "m/s", big, big ? 12 : 14));
    assert.equal(parsed.crcValid, true);
    const { streams, fields } = fitToStreams(parsed);
    assert.deepEqual(streams.time?.data, [0, 1, 2, 3, 4]);
    assert.deepEqual(streams.latlng?.data[0], [45, -45]);
    assert.deepEqual(streams.altitude?.data, [120, 100, 120, 120, 120]);
    assert.deepEqual(streams.distance?.data, [0, 8, 16, 24, 32]);
    assert.deepEqual(streams.velocity_smooth?.data, [8, 8, 8, 8, 8]);
    assert.deepEqual(streams.watts?.data, [200, 200, NaN, 200, 200]);
    assert.equal(parsed.records[0].native[13], -5);
    assert.equal(parsed.records[0].native[99], 42);
    assert.equal(fields.find(f => f.name === "power")?.count, 4);
    assert.equal(streams.airspeed, undefined);
  }
});

test("developer airspeed metadata and speed units", () => {
  for (const [name, units] of [["air_speed", "m/s"], ["wind speed", "km/h"], ["relative headwind", "m/s"]]) {
    const parsed = parseFit(fixture(name, units));
    const { streams, fields, airspeedSource } = fitToStreams(parsed);
    assert.equal(airspeedSource, name);
    assert.equal(parsed.records[0].developerByName[name], units === "km/h" ? 36 : 10);
    const expected = name.includes("relative") ? 18 : 10;
    assert.deepEqual(streams.airspeed?.data, [expected, expected, expected, NaN, expected]);
    assert.equal(fields.find(f => f.name === name)?.count, 4);
  }
});

test("checksum mismatch is reported without rejecting records", () => {
  const bytes = fixture();
  bytes[bytes.length - 1] ^= 1;
  assert.equal(parseFit(bytes).crcValid, false);
  assert.equal(parseFit(bytes.subarray(0, -2)).crcValid, null);
});

test("FIT import produces analyzable windows and identifies wind sensor", async (t) => {
  t.mock.method(globalThis, "fetch", async () => { throw Error("offline"); });
  const file = new File([fixture("air_speed")], "ride.fit");
  const ride = await importRideFit(file, "road", false, {});
  assert.equal(ride.distance, 32);
  assert.equal(ride.windows.length, 1);
  assert.equal(ride.windows[0].watts, 200);
  assert.match(ride.issue ?? "", /Wind sensor data found \(field 'air_speed'\)/);
  const detected = await importRideFile(new File([fixture()], "ride.bin"), "road", false, {});
  assert.equal(detected.id, ride.id);
});
