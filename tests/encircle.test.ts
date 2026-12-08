import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import worker from "../apps/api/src/index.ts";

test("Encircle shares the callback host and token office without replacing Graltitude sessions", async (t) => {
  const db = new DatabaseSync(":memory:");
  for (const name of ["0001_sessions.sql", "0002_encircle.sql"]) {
    db.exec(readFileSync(new URL("../apps/api/migrations/" + name, import.meta.url), "utf8"));
  }
  t.after(() => db.close());
  const binding = {
    prepare(sql: string) {
      return {bind(...args: (string|number)[]) {
        const q = db.prepare(sql);
        return {first: async () => q.get(...args), run: async () => q.run(...args),
          all: async () => ({results: q.all(...args)})};
      }};
    },
    async batch(ops: {run: () => Promise<unknown>}[]) {
      for (const op of ops) await op.run();
    },
  };
  const env = {
    DB: binding, APP_URL: "http://127.0.0.1:4177/", PAGES_APP_URL: "https://owner.github.io/Graltitude/",
    STRAVA_CALLBACK_URL: "http://127.0.0.1:4177/auth/callback", STRAVA_CLIENT_ID: "123",
    STRAVA_CLIENT_SECRET: "fixture", TOKEN_KEY: Buffer.alloc(32, 1).toString("base64"),
    WEBHOOK_SECRET: "hook-test", ENCIRCLE_IMPORT_KEY: "organizer-test",
  } as unknown as Parameters<typeof worker.fetch>[1];
  const origin = "https://api.example";
  const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(origin + path, init), env);
  const auth = {Authorization: "Bearer organizer-test"};
  assert.equal((await call("/encircle")).status, 200);
  assert.equal((await call("/encircle/accounts")).status, 403);
  assert.equal((await call("/encircle/accounts", {headers:{...auth, Origin:origin}})).status, 403);
  assert.deepEqual(await (await call("/encircle/accounts", {headers:auth})).json(), []);
  const originHeaders = {Origin: origin, "Content-Type":"application/x-www-form-urlencoded"};
  assert.equal((await call("/encircle/auth/start", {method:"POST", headers:originHeaders, body:"consent=no"})).status, 400);
  const start = await call("/encircle/auth/start", {method:"POST", headers:originHeaders, body:"consent=yes"});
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
  t.mock.method(globalThis, "fetch", async (input: RequestInfo|URL) => {
    const u = new URL(String(input));
    if (u.pathname === "/oauth/token") return Response.json({access_token:"fixture-access",refresh_token:"fixture-refresh",expires_at:expires,athlete:{id:7}});
    if (u.pathname.endsWith("/athlete/activities")) {
      assert.equal(u.searchParams.get("after"),String(Date.parse("2026-08-01T04:00:00Z")/1000-1));
      return Response.json([eligible,{...eligible,id:13,visibility:"only_me"},{...eligible,id:14,start_date:"2026-12-06T05:00:00Z"}]);
    }
    if (u.pathname.endsWith("/activities/12")) return Response.json(eligible);
    if (u.pathname.endsWith("/activities/13")) return Response.json({...eligible,id:13,visibility:"only_me"});
    if (u.pathname.endsWith("/activities/12/streams")) return Response.json({latlng:{data:[[1,2],[3,4]]}});
    throw Error("Unexpected upstream call");
  });
  const finish = await call(callback,{headers:{Cookie:cookie}});
  assert.equal(finish.status,200);
  assert.match(await finish.text(),/Strava connected/);
  const row = db.prepare("SELECT * FROM sessions WHERE athlete='7'").get()!;
  assert.equal(row.id,"existing-session");
  assert.equal(row.session_until,expires);
  assert.notEqual(row.credentials,"old");
  assert.ok(!String(row.credentials).includes("fixture-refresh"));
  assert.deepEqual(await (await call("/encircle/accounts",{headers:auth})).json(),["7"]);
  assert.equal((await call("/encircle/athletes/8/activities?page=1",{headers:auth})).status,404);
  const list = await (await call("/encircle/athletes/7/activities?page=1",{headers:auth})).json();
  assert.deepEqual(list,[{id:12,start_date:eligible.start_date,sport_type:"Ride"},{sport_type:"ineligible"},{sport_type:"ineligible"}]);
  assert.equal((await call("/encircle/athletes/7/activities/12/streams",{headers:auth})).status,200);
  assert.equal((await call("/encircle/athletes/7/activities/13/streams",{headers:auth})).status,404);
  const pages = await call("/pages/auth/start?challenge="+"a".repeat(64));
  assert.equal(new URL(pages.headers.get("location")!).searchParams.get("redirect_uri"),origin+"/pages/auth/callback");
  const portable = await call("/auth/start?challenge="+"a".repeat(64));
  assert.equal(new URL(portable.headers.get("location")!).searchParams.get("redirect_uri"),env.STRAVA_CALLBACK_URL);
  await call("/events/hook-test",{method:"POST",body:JSON.stringify({object_type:"athlete",owner_id:7,updates:{authorized:"false"}})});
  assert.deepEqual(await (await call("/encircle/accounts",{headers:auth})).json(),[]);
});
