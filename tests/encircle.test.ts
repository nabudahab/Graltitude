import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync, gunzipSync } from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import worker from "../apps/api/src/index.ts";

test("Encircle shares the callback host and token office without replacing Graltitude sessions", async (t) => {
  const db = new DatabaseSync(":memory:");
  for (const name of ["0001_sessions.sql", "0002_encircle.sql", "0003_encircle_territory.sql", "0004_encircle_standby.sql"]) {
    db.exec(readFileSync(new URL("../apps/api/migrations/" + name, import.meta.url), "utf8"));
  }
  t.after(() => db.close());
  const binding = {
    prepare(sql: string) {
      return {bind(...args: any[]) {
        const q = db.prepare(sql);
        args = args.map(x => x instanceof ArrayBuffer ? new Uint8Array(x) : x);
        return {first: async () => q.get(...args), run: async () => q.run(...args),
          raw: async () => q.all(...args).map(x => Object.values(x)), all: async () => ({results: q.all(...args)})};
      }};
    },
    async batch(ops: {run: () => Promise<unknown>}[]) {
      for (const op of ops) await op.run();
    },
  };
  const env = {
    ENCIRCLE_ASSETS: {fetch: () => new Response("Dashboard assets")}, DB: binding, APP_URL: "http://127.0.0.1:4177/", PAGES_APP_URL: "https://owner.github.io/Graltitude/",
    STRAVA_CALLBACK_URL: "http://127.0.0.1:4177/auth/callback", STRAVA_CLIENT_ID: "123",
    STRAVA_CLIENT_SECRET: "fixture", TOKEN_KEY: Buffer.alloc(32, 1).toString("base64"),
    WEBHOOK_SECRET: "hook-test", ENCIRCLE_IMPORT_KEY: "organizer-test", ENCIRCLE_STANDBY_KEY: "standby-test",
  } as unknown as Parameters<typeof worker.fetch>[1];
  const origin = "https://api.example";
  const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(origin + path, init), env);
  const auth = {Authorization: "Bearer organizer-test"};
  assert.equal((await call("/encircle")).status, 302);
  assert.equal(await (await call("/encircle/")).text(), "Dashboard assets");
  assert.match(await (await call("/encircle/connect")).text(), /public map/);
  assert.equal((await call("/encircle/imports")).status, 403);
  assert.equal((await call("/encircle/accounts")).status, 403);
  assert.equal((await call("/encircle/accounts", {headers:{...auth, Origin:origin}})).status, 403);
  assert.deepEqual(await (await call("/encircle/accounts", {headers:auth})).json(), []);
  const originHeaders = {Origin: origin, "Content-Type":"application/x-www-form-urlencoded"};
  assert.equal((await call("/encircle/auth/start", {method:"POST", headers:originHeaders, body:"consent=no"})).status, 400);
  const start = await call("/encircle/auth/start", {method:"POST", headers:originHeaders, body:"consent=public-season-v1&name=Test+Rider"});
  assert.equal(start.status, 303);
  const authorize = new URL(start.headers.get("location")!);
  assert.equal(authorize.searchParams.get("redirect_uri"), origin + "/encircle/auth/callback");
  const cookie = start.headers.get("set-cookie")!.split(";")[0];
  const callback = "/encircle/auth/callback?" + new URLSearchParams({
    state: authorize.searchParams.get("state")!, code:"fixture", scope:"read,activity:read_all"
  });
  assert.equal((await call(callback)).status, 400);
  const expires = Math.floor(Date.now()/1000) + 1000;
  db.prepare("INSERT INTO sessions VALUES(?,?,?,?,?)").run("existing-session", "7", "old", expires, expires);
  const eligible = {id:12, athlete:{id:7}, start_date:"2026-08-01T04:00:00Z", sport_type:"Ride", visibility:"everyone"};
  let activityFetches = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo|URL) => {
    const u = new URL(String(input));
    if (u.pathname === "/oauth/token") return Response.json({access_token:"fixture-access",refresh_token:"fixture-refresh",expires_at:expires,athlete:{id:7}});
    if (u.pathname.endsWith("/athlete/activities")) {
      assert.equal(u.searchParams.get("after"),String(Date.parse("2026-08-01T04:00:00Z")/1000-1));
      return Response.json([eligible,{...eligible,id:13,visibility:"only_me"},{...eligible,id:14,start_date:"2026-12-06T05:00:00Z"}]);
    }
    if (u.pathname.endsWith("/activities/12")) { activityFetches++; return Response.json(eligible); }
    if (u.pathname.endsWith("/activities/13")) return Response.json({...eligible,id:13,visibility:"only_me"});
    if (u.pathname.endsWith("/activities/12/streams")) return Response.json({latlng:{data:[[1,2],[3,4]]}});
    throw Error("Unexpected upstream call");
  });
  const finish = await call(callback,{headers:{Cookie:cookie}});
  assert.equal(finish.status,303);
  assert.match(finish.headers.get("Location")!, /encircle\/#joined=/);
  const [pending] = await (await call("/encircle/season")).json();
  assert.equal(pending.name, "Test Rider");
  assert.equal(pending.version, null);
  const [job] = await (await call("/encircle/imports", {headers:auth})).json();
  const territory = {squares:[[14,15,2]],enclosed:1};
  const standby = {Authorization:"Bearer standby-test"};
  assert.deepEqual(await (await call("/encircle/imports",{headers:standby})).json(),[]);
  assert.equal((await call("/encircle/accounts",{headers:standby})).status,403);
  assert.equal((await call("/encircle/athletes/7/activities?page=1",{headers:standby})).status,403);
  const progress = "/encircle/imports/"+job.generation+"/progress";
  assert.equal(await (await call(progress,{headers:standby})).json(),null);
  assert.equal((await call(progress,{method:"POST",headers:standby,body:gzipSync('{"cursor":3}')})).status,200);
  assert.deepEqual(JSON.parse(gunzipSync(Buffer.from(await (await call(progress,{headers:standby})).arrayBuffer())).toString()),{cursor:3});
  const upload = await call("/encircle/imports/"+job.generation, {method:"POST",headers:auth,body:gzipSync(JSON.stringify(territory))});
  assert.equal(upload.status,200);
  const [published] = await (await call("/encircle/season")).json();
  assert.deepEqual(Object.keys(published).sort(), ["id","name","version"]);
  assert.deepEqual(await (await call("/encircle/imports",{headers:auth})).json(), []);
  const file = await call("/encircle/territory/"+published.version);
  assert.deepEqual(JSON.parse(gunzipSync(Buffer.from(await file.arrayBuffer())).toString()),territory);
  const row = db.prepare("SELECT * FROM sessions WHERE athlete='7'").get()!;
  assert.equal(row.id,"existing-session");
  assert.equal(row.session_until,expires);
  assert.notEqual(row.credentials,"old");
  assert.ok(!String(row.credentials).includes("fixture-refresh"));
  assert.deepEqual(await (await call("/encircle/accounts",{headers:auth})).json(),["7"]);
  assert.equal((await call("/encircle/athletes/8/activities?page=1",{headers:auth})).status,404);
  const list = await (await call("/encircle/athletes/7/activities?page=1",{headers:auth})).json();
  assert.deepEqual(list,[{id:12,start_date:eligible.start_date,sport_type:"Ride"},{sport_type:"ineligible"},{sport_type:"ineligible"}]);
  const ticketed = await (await call("/encircle/athletes/7/activities?page=1&public=1&tickets=1",{headers:auth})).json();
  assert.equal(typeof ticketed[0].ticket, "string");
  assert.equal((await call("/encircle/athletes/7/activities/12/streams?public=1&ticket="+encodeURIComponent(ticketed[0].ticket),{headers:auth})).status,200);
  assert.equal(activityFetches, 0);
  assert.equal((await call("/encircle/athletes/7/activities/13/streams?public=1&ticket="+encodeURIComponent(ticketed[0].ticket),{headers:auth})).status,404);
  assert.equal((await call("/encircle/athletes/7/activities/12/streams",{headers:auth})).status,200);
  assert.equal(activityFetches, 1);
  assert.equal((await call("/encircle/athletes/7/activities/13/streams",{headers:auth})).status,404);
  const pages = await call("/pages/auth/start?challenge="+"a".repeat(64));
  assert.equal(new URL(pages.headers.get("location")!).searchParams.get("redirect_uri"),origin+"/pages/auth/callback");
  const portable = await call("/auth/start?challenge="+"a".repeat(64));
  assert.equal(new URL(portable.headers.get("location")!).searchParams.get("redirect_uri"),env.STRAVA_CALLBACK_URL);
  await call("/events/hook-test",{method:"POST",body:JSON.stringify({object_type:"athlete",owner_id:7,updates:{authorized:"false"}})});
  assert.deepEqual(await (await call("/encircle/accounts",{headers:auth})).json(),[]);
  assert.deepEqual(await (await call("/encircle/season")).json(),[]);
  assert.equal((await call("/encircle/territory/"+published.version)).status,404);
  assert.equal((await call("/encircle/imports/"+job.generation,{method:"POST",headers:auth})).status,409);
});

test("Encircle's own address opens the map and the workers.dev page moves visitors to it", async () => {
  const asked: string[] = [];
  const env = {
    ENCIRCLE_ASSETS: {fetch: (req: Request) => { asked.push(new URL(req.url).pathname); return new Response("Dashboard assets"); }},
    APP_URL: "http://127.0.0.1:4177/", ENCIRCLE_IMPORT_KEY: "organizer-test", ENCIRCLE_URL: "https://encircle.example/",
  } as unknown as Parameters<typeof worker.fetch>[1];
  const call = (url: string, init?: RequestInit) => worker.fetch(new Request(url, init), env);
  assert.equal(await (await call("https://encircle.example/")).text(), "Dashboard assets");
  assert.deepEqual(asked, ["/encircle/"]);
  const old = "https://sync.owner.workers.dev";
  for (const [path, target] of [["/encircle", "/"], ["/encircle/", "/"], ["/encircle/connect", "/encircle/connect"]]) {
    const moved = await call(old + path);
    assert.equal(moved.status, 302);
    assert.equal(moved.headers.get("location"), "https://encircle.example" + target);
  }
  // The importer and local runs stay where they are.
  assert.equal((await call(old + "/encircle/imports")).status, 403);
  assert.equal(await (await call("http://127.0.0.1:8787/encircle/")).text(), "Dashboard assets");
});
