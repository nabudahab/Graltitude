import { encirclePage } from "./encircle-page.ts";

import { dueImports, publishTerritory, readTerritory, savedProgress, seasonManifest } from "./encircle-territory.ts";

interface Env {
  ENCIRCLE_ASSETS?: Fetcher;
  DB: D1Database;
  APP_URL: string;
  PAGES_APP_URL?: string;
  STRAVA_CALLBACK_URL?: string;
  ENCIRCLE_URL?: string;
  STRAVA_CLIENT_ID: string;
  STRAVA_CLIENT_SECRET: string;
  TOKEN_KEY: string;
  WEBHOOK_SECRET: string;
  ENCIRCLE_IMPORT_KEY?: string;
  ENCIRCLE_STANDBY_KEY?: string;
}
type Tokens = {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  athlete?: { id: number };
};
type Session = {
  id: string;
  athlete: string;
  credentials: string;
  expires: number;
  session_until: number;
};
const now = () => Math.floor(Date.now() / 1000);
const random = () =>
  crypto.randomUUID().replaceAll("-", "") +
  crypto.randomUUID().replaceAll("-", "");
const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
function fail(status: number, message: string): never {
  throw json({ error: message }, status);
}
const bytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const encode = (b: Uint8Array) =>
  btoa(Array.from(b, (c) => String.fromCharCode(c)).join(""));
async function hash(s: string) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)),
    ),
    (n) => n.toString(16).padStart(2, "0"),
  ).join("");
}
async function key(env: Env) {
  return crypto.subtle.importKey(
    "raw",
    bytes(env.TOKEN_KEY),
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"],
  );
}
async function seal(env: Env, value: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await key(env),
    new TextEncoder().encode(value),
  );
  return encode(iv) + "." + encode(new Uint8Array(cipher));
}
async function open(env: Env, value: string) {
  const [iv, cipher] = value.split(".");
  return new TextDecoder().decode(
    await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes(iv) },
      await key(env),
      bytes(cipher),
    ),
  );
}
async function tokens(
  env: Env,
  params: Record<string, string>,
): Promise<Tokens> {
  const r = await fetch("https://www.strava.com/oauth/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: env.STRAVA_CLIENT_ID,
      client_secret: env.STRAVA_CLIENT_SECRET,
      ...params,
    }),
  });
  if (!r.ok)
    fail(401, "Strava authorization expired or was declined. Connect again.");
  return r.json();
}
async function sessionCredentials(e: Env, session: Session) {
  let creds = JSON.parse(await open(e, session.credentials)) as {
    access: string;
    refresh: string;
  };
  if (session.expires < now() + 60) {
    const token = await tokens(e, {
      grant_type: "refresh_token",
      refresh_token: creds.refresh,
    });
    creds = { access: token.access_token, refresh: token.refresh_token };
    await e.DB.prepare(
      "UPDATE sessions SET credentials=?,expires=? WHERE id=? AND credentials=?",
    )
      .bind(
        await seal(e, JSON.stringify(creds)),
        token.expires_at,
        session.id,
        session.credentials,
      )
      .run();
  }
  return creds;
}

const seasonStart = Date.parse("2026-08-01T04:00:00Z") / 1000;
const seasonEnd = Date.parse("2026-12-06T05:00:00Z") / 1000;
const seasonSports = new Set(["Ride", "MountainBikeRide", "GravelRide", "EBikeRide", "EMountainBikeRide", "Handcycle", "Velomobile"]);
type SeasonRide = {id: number; athlete?: {id: number}; start_date: string; sport_type?: string; type?: string; trainer?: boolean; manual?: boolean; private?: boolean; visibility?: string};
function eligible(r: SeasonRide) {
  const started = Date.parse(r.start_date) / 1000;
  return Number.isSafeInteger(r.id) && r.id > 0 && started >= seasonStart && started < seasonEnd &&
    seasonSports.has(r.sport_type || r.type || "") && !r.trainer && !r.manual &&
    r.private !== true && (r.visibility === "everyone" || r.visibility === "followers_only");
}
async function encircleRoute(req: Request, e: Env): Promise<Response> {
  const u = new URL(req.url), path = u.pathname;
  const cookiePath = "/encircle/auth";
  const clear = `encircle_login=; Path=${cookiePath}; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
  if (!e.ENCIRCLE_IMPORT_KEY) fail(503, "Encircle registration is not configured.");
  if (req.method === "GET" || req.method === "HEAD") {
    if (path === "/encircle") {
      u.pathname = "/encircle/";
      return Response.redirect(u.href, 302);
    }
    if (path === "/encircle/" || path.startsWith("/encircle/assets/") || path.startsWith("/encircle/regions/") || path === "/encircle/encircle.svg") {
      if (!e.ENCIRCLE_ASSETS) fail(503, "Dashboard assets unavailable.");
      return e.ENCIRCLE_ASSETS.fetch(req);
    }
    if (path === "/encircle/season") return seasonManifest(e.DB);
    const territory = path.match(/^\/encircle\/territory\/([a-f0-9-]{36})$/);
    if (territory) return readTerritory(e.DB, territory[1]);
    if (path === "/encircle/connect") return encirclePage("Join the territory map", "Connect once to import your public outdoor rides from August 1 through December 5, 2026. Your leaderboard name and scored Indiana squares will appear on the public map.", true);
  }
  if (path === "/encircle/auth/start" && req.method === "POST") {
    if (req.headers.get("Origin") !== u.origin || !req.headers.get("Content-Type")?.startsWith("application/x-www-form-urlencoded"))
      fail(403, "Origin denied.");
    if (Number(req.headers.get("Content-Length")) > 1024) fail(400, "Invalid form.");
    const body = await req.text();
    if (body.length > 1024) fail(400, "Invalid form.");
    const form = new URLSearchParams(body);
    if (form.get("consent") !== "public-season-v1") fail(400, "Consent required.");
    const name = (form.get("name") || "").trim();
    if (!name || name.length > 40) fail(400, "Enter a leaderboard name of up to 40 characters.");
    const nonce = random();
    const login = await seal(e, JSON.stringify({nonce, exp: now() + 600, purpose: "encircle-public-v1", name}));
    const redirect = new URL("https://www.strava.com/oauth/authorize");
    redirect.search = new URLSearchParams({
      client_id: e.STRAVA_CLIENT_ID, redirect_uri: u.origin + "/encircle/auth/callback",
      response_type: "code", scope: "read,activity:read,activity:read_all", state: nonce,
    }).toString();
    return new Response(null, {status: 303, headers: {
      Location: redirect.href,
      "Set-Cookie": `encircle_login=${login}; Path=${cookiePath}; Max-Age=600; Secure; HttpOnly; SameSite=Lax`,
      "Referrer-Policy": "strict-origin", "Cache-Control": "no-store",
    }});
  }
  if (path === "/encircle/auth/callback" && req.method === "GET") {
    const cookie = req.headers.get("Cookie")?.match(/(?:^|; )encircle_login=([^;]+)/)?.[1];
    const declined = () => encirclePage("Connection not completed", "Return to the Encircle link and try again.", false, 400, clear);
    if (!cookie) return declined();
    let login;
    try { login = JSON.parse(await open(e, cookie)); } catch { return declined(); }
    if (login.nonce !== u.searchParams.get("state") || login.exp < now() || login.purpose !== "encircle-public-v1" ||
        !u.searchParams.get("code") || !u.searchParams.get("scope")?.split(",").includes("activity:read_all"))
      return declined();
    const token = await tokens(e, {grant_type: "authorization_code", code: u.searchParams.get("code")!});
    if (!token.athlete || !Number.isSafeInteger(token.athlete.id) || !token.access_token || !token.refresh_token || !Number.isFinite(token.expires_at))
      fail(502, "Invalid Strava authorization response.");
    const athlete = String(token.athlete.id);
    const encrypted = await seal(e, JSON.stringify({access: token.access_token, refresh: token.refresh_token}));
    // An Encircle-only athlete has no usable Graltitude browser session.
    // On conflict, preserve the existing Graltitude session ID and lifetime.
    const rider = crypto.randomUUID();
    await e.DB.batch([
      e.DB.prepare("INSERT INTO sessions VALUES (?,?,?,?,?) ON CONFLICT(athlete) DO UPDATE SET credentials=excluded.credentials,expires=excluded.expires")
        .bind(await hash(random()), athlete, encrypted, token.expires_at, 0),
      e.DB.prepare("INSERT INTO encircle_enrollments VALUES (?,?) ON CONFLICT(athlete) DO UPDATE SET consent_until=excluded.consent_until")
        .bind(athlete, now() + 86400 * 30),
      e.DB.prepare("INSERT INTO encircle_public(athlete,rider,name,generation,queued_at) VALUES(?,?,?,?,unixepoch()) ON CONFLICT(athlete) DO UPDATE SET name=excluded.name,generation=excluded.generation,queued_at=excluded.queued_at,revision=NULL,published_at=0")
        .bind(athlete, rider, login.name, crypto.randomUUID()),
    ]);
    const member = await e.DB.prepare("SELECT rider FROM encircle_public WHERE athlete=?").bind(athlete).first<{rider:string}>();
    const location = new URL("/encircle/", u.origin);
    location.hash = "joined=" + member!.rider;
    return new Response(null, {status:303, headers:{Location:location.href, "Set-Cookie":clear, "Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});

  }
  // Only the organizer's private importer can retrieve any enrolled account's data.
  const authorization = req.headers.get("Authorization");
  const standby = !!e.ENCIRCLE_STANDBY_KEY && authorization === "Bearer " + e.ENCIRCLE_STANDBY_KEY;
  if (req.headers.get("Origin") || (!standby && authorization !== "Bearer " + e.ENCIRCLE_IMPORT_KEY))
    fail(403, "Organizer access required.");
  const publication = path.match(/^\/encircle\/imports\/([a-f0-9-]{36})(\/progress)?$/);
  if (publication && req.method === "POST") return publishTerritory(e.DB, publication[1], req, !!publication[2]);
  if (req.method !== "GET") fail(405, "Method not allowed.");
  if (publication?.[2]) return savedProgress(e.DB, publication[1]);
  if (path === "/encircle/imports") return dueImports(e.DB, standby);
  if (standby && (path === "/encircle/accounts" || u.searchParams.get("public") !== "1")) fail(403, "Public season imports only.");
  if (path === "/encircle/accounts") {
    const rows = await e.DB.prepare("SELECT athlete FROM encircle_enrollments WHERE consent_until>? AND athlete IN (SELECT athlete FROM sessions) ORDER BY athlete")
      .bind(now()).all<{athlete:string}>();
    return json(rows.results.map(r => r.athlete));
  }
  const match = path.match(/^\/encircle\/athletes\/([1-9]\d*)\/(activities|activities\/([1-9]\d*)\/streams)$/);
  if (!match) fail(404, "Unknown endpoint.");
  const session = await e.DB.prepare("SELECT sessions.* FROM sessions JOIN encircle_enrollments USING(athlete) WHERE athlete=? AND consent_until>?" + (standby ? " AND athlete IN (SELECT athlete FROM encircle_public)" : ""))
    .bind(match[1], now()).first<Session>();
  if (!session) fail(404, "Account not connected.");
  const creds = await sessionCredentials(e, session);
  async function get<T>(suffix: string): Promise<T> {
    const result = await fetch("https://www.strava.com/api/v3" + suffix, {headers: {Authorization: "Bearer " + creds.access}});
    if (!result.ok) fail(result.status, "Strava request failed.");
    return result.json();
  }
  const allowed = (ride: SeasonRide) => eligible(ride) && (u.searchParams.get("public") !== "1" || ride.visibility === "everyone");
  const publicOnly = u.searchParams.get("public") === "1";
  if (!match[3]) {
    const page = Number(u.searchParams.get("page"));
    if (!Number.isSafeInteger(page) || page < 1 || page > 200) fail(400, "Invalid page.");
    const rides = await get<SeasonRide[]>(`/athlete/activities?after=${seasonStart-1}&before=${seasonEnd}&per_page=200&page=${page}`);
    if (!Array.isArray(rides)) fail(502, "Invalid activity list.");
    const withTickets = u.searchParams.get("tickets") === "1";
    const exp = now() + 3600;
    // Preserve page boundaries: the importer stops only when the raw page is empty.
    return json(await Promise.all(rides.map(async r => {
      if (!allowed(r)) return {sport_type:"ineligible"};
      const item: {id: number; start_date: string; sport_type: string; ticket?: string} = {id:r.id,start_date:r.start_date,sport_type:r.sport_type || r.type || "Ride"};
      if (withTickets) item.ticket = await seal(e, JSON.stringify({purpose:"encircle-stream-v1",athlete:session.athlete,id:r.id,pub:publicOnly,exp}));
      return item;
    })));
  }
  const prefix = "/activities/" + match[3];
  let verified = false;
  const ticket = u.searchParams.get("ticket");
  if (ticket) {
    try {
      const claim = JSON.parse(await open(e, ticket)) as {purpose?: string; athlete?: string; id?: number; pub?: boolean; exp?: number};
      verified = claim.purpose === "encircle-stream-v1" && claim.athlete === session.athlete &&
        String(claim.id) === match[3] && claim.pub === publicOnly && typeof claim.exp === "number" && claim.exp >= now();
    } catch { /* Fall back to verifying the activity directly with Strava. */ }
  }
  if (!verified) {
    const ride = await get<SeasonRide>(prefix);
    if (String(ride.athlete?.id) !== session.athlete || !allowed(ride)) fail(404, "Ride not eligible.");
  }
  return json(await get(prefix + "/streams?keys=latlng,time&key_by_type=true"));
}
async function route(req: Request, e: Env, appUrl: string, basePath: string): Promise<Response> {
  const u = new URL(req.url),
    path = u.pathname.slice(basePath.length);
  const expected = new URL(appUrl).origin;
  if (req.headers.get("Origin") && req.headers.get("Origin") !== expected)
    fail(403, "Origin denied.");
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });
  if (path === "/auth/start" && req.method === "GET") {
    const challenge = u.searchParams.get("challenge") ?? "";
    if (!/^[0-9a-f]{64}$/.test(challenge))
      fail(400, "Invalid login challenge.");
    if (!/^\d+$/.test(e.STRAVA_CLIENT_ID) || !e.STRAVA_CLIENT_SECRET?.trim())
      fail(503, "Strava sign-in needs the app's numeric Client ID and Client Secret. After updating local settings, restart the API and connect again.");
    const nonce = random();
    const redirect = new URL("https://www.strava.com/oauth/authorize");
    redirect.search = new URLSearchParams({
      client_id: e.STRAVA_CLIENT_ID,
      redirect_uri: (!basePath && e.STRAVA_CALLBACK_URL) || u.origin + basePath + "/auth/callback",
      response_type: "code",
      scope: "read,activity:read,activity:read_all",
      state: nonce,
    }).toString();
    const cookie = await seal(
      e,
      JSON.stringify({ nonce, challenge, basePath, exp: now() + 600 }),
    );
    return new Response(null, {
      status: 302,
      headers: {
        Location: redirect.href,
        "Set-Cookie":
          "login=" +
          cookie +
          `; HttpOnly; Secure; SameSite=Lax; Path=${basePath}/auth; Max-Age=600`,
      },
    });
  }
  if (path === "/auth/callback" && req.method === "GET") {
    const cookie = req.headers
      .get("Cookie")
      ?.match(/(?:^|; )login=([^;]+)/)?.[1];
    if (!cookie)
      fail(400, "Login timed out. Return to Graltitude and reconnect.");
    const login = JSON.parse(await open(e, cookie));
    if (login.nonce !== u.searchParams.get("state") || login.exp < now() || (login.basePath ?? "") !== basePath)
      fail(400, "Login timed out.");
    const back = new URL(appUrl);
    if (
      !u.searchParams.get("code") ||
      !u.searchParams
        .get("scope")
        ?.split(",")
        .some((s) => s === "activity:read" || s === "activity:read_all")
    ) {
      back.hash = "auth=declined";
    } else {
      const token = await tokens(e, {
        grant_type: "authorization_code",
        code: u.searchParams.get("code")!,
      });
      const session = random(),
        handoff = random(),
        athlete = String(token.athlete!.id);
      const encrypted = await seal(
        e,
        JSON.stringify({
          access: token.access_token,
          refresh: token.refresh_token,
        }),
      );
      await e.DB.batch([
        e.DB.prepare("DELETE FROM handoffs WHERE expires < ?").bind(now()),
        e.DB.prepare("INSERT OR REPLACE INTO sessions VALUES (?,?,?,?,?)").bind(
          await hash(session),
          athlete,
          encrypted,
          token.expires_at,
          now() + 86400 * 7,
        ),
        e.DB.prepare("INSERT INTO handoffs VALUES (?,?,?,?)").bind(
          await hash(handoff),
          login.challenge,
          await seal(e, session),
          now() + 120,
        ),
      ]);
      back.hash = "handoff=" + handoff;
    }
    return new Response(null, {
      status: 302,
      headers: {
        Location: back.href,
        "Set-Cookie":
          `login=; Max-Age=0; Path=${basePath}/auth; HttpOnly; Secure; SameSite=Lax`,
        "Referrer-Policy": "no-referrer",
      },
    });
  }
  if (path === "/auth/exchange" && req.method === "POST") {
    const { code, verifier } = await req.json<{
      code: string;
      verifier: string;
    }>();
    const row = await e.DB.prepare(
      "DELETE FROM handoffs WHERE id=? AND challenge=? AND expires>=? RETURNING session",
    )
      .bind(await hash(code), await hash(verifier), now())
      .first<{ session: string }>();
    if (!row) fail(401, "Login handoff expired. Connect again.");
    return json({ session: await open(e, row.session) });
  }
  if (e.WEBHOOK_SECRET && u.pathname === "/events/" + e.WEBHOOK_SECRET) {
    if (
      req.method === "GET" &&
      u.searchParams.get("hub.verify_token") === e.WEBHOOK_SECRET
    )
      return json({ "hub.challenge": u.searchParams.get("hub.challenge") });
    if (req.method === "POST") {
      const v = await req.json<{
        object_type: string;
        owner_id: number;
        updates?: { authorized?: string };
      }>();
      if (v.object_type === "athlete" && v.updates?.authorized === "false") {
        const operations = [e.DB.prepare("DELETE FROM sessions WHERE athlete=?").bind(String(v.owner_id))];
        if (e.ENCIRCLE_IMPORT_KEY) operations.push(e.DB.prepare("DELETE FROM encircle_enrollments WHERE athlete=?").bind(String(v.owner_id)));
        await e.DB.batch(operations);
      }
      return json({ ok: true });
    }
    fail(400, "Invalid event.");
  }
  const bearer = req.headers
    .get("Authorization")
    ?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if (!bearer) fail(401, "Connect Strava to continue.");
  const id = await hash(bearer);
  const session = await e.DB.prepare(
    "SELECT * FROM sessions WHERE id=? AND session_until>?",
  )
    .bind(id, now())
    .first<Session>();
  if (!session) fail(401, "Session expired. Connect again.");
  if (path === "/logout" && req.method === "POST") {
    await e.DB.prepare("DELETE FROM sessions WHERE id=?").bind(id).run();
    return json({ ok: true });
  }
  if (req.method !== "GET") fail(405, "Unsupported method.");
  const creds = await sessionCredentials(e, session);
  // Strava read-limit usage ("15-minute,daily") from the latest response.
  let rateLimit: { usage: string; limit: string } | undefined;
  async function strava<T>(suffix: string): Promise<T> {
    const r = await fetch("https://www.strava.com/api/v3" + suffix, {
      headers: { Authorization: "Bearer " + creds.access },
    });
    const usage = (name: string) =>
      r.headers.get("X-ReadRateLimit-" + name) ??
      r.headers.get("X-RateLimit-" + name);
    if (usage("Usage")) rateLimit = { usage: usage("Usage")!, limit: usage("Limit") ?? "" };
    if (!r.ok)
      fail(
        r.status,
        r.status === 429
          ? "Strava rate limit reached. Try syncing later."
          : "Strava could not return this resource (" + r.status + ").",
      );
    return r.json();
  }
  if (path === "/rides") {
    type Summary = {
      id: number;
      id_str?: string;
      name: string;
      gear_id: string;
      start_date: string;
      start_latlng?: number[];
      distance: number;
      athlete_count: number;
      sport_type: string;
      device_watts?: boolean;
    };
    // Cursor mode pages back through the whole history with ?before=<epoch>.
    // The legacy ?page= mode keeps the old 90-day, 10-page contract.
    const legacy = u.searchParams.has("page");
    const page = Number(u.searchParams.get("page") ?? 1);
    if (legacy && (!Number.isInteger(page) || page < 1 || page > 10))
      fail(400, "Invalid page.");
    const before = u.searchParams.get("before");
    if (before !== null && !/^[1-9]\d{0,10}$/.test(before))
      fail(400, "Invalid cursor.");
    const perPage = legacy ? 50 : 200;
    const all = await strava<Summary[]>(
      legacy
        ? "/athlete/activities?per_page=50&page=" +
            page +
            "&after=" +
            (now() - 90 * 86400)
        : "/athlete/activities?per_page=200" +
            (before ? "&before=" + before : ""),
    );
    const usage = rateLimit;
    const rides = all
      .filter(
        (a) =>
          a.device_watts === true &&
          [
            "Ride",
            "GravelRide",
            "MountainBikeRide",
            "Handcycle",
            "Velomobile",
          ].includes(a.sport_type),
      )
      .map((a) => ({
        id: a.id_str ?? String(a.id),
        name: a.name,
        bike: a.gear_id || "",
        date: a.start_date,
        ...(a.start_latlng?.length === 2
          ? { start: a.start_latlng as [number, number] }
          : {}),
        distance: a.distance,
        group: a.athlete_count > 1,
        deviceWatts: true,
        windows: [],
      }));
    // Resolve equipment observed on this athlete's own rides. Keep ID labels
    // when a page contains more gear than we can look up within the request budget.
    const gear: Record<string, string> = {};
    // Clients send gear they already named so later pages skip those lookups.
    const known = new Set((u.searchParams.get("known") ?? "").split(","));
    const ids = [
      ...new Set(
        rides
          .map((r) => r.bike)
          .filter((id) => /^b\d+$/.test(id) && !known.has(id)),
      ),
    ].slice(0, 15);
    for (const gearId of ids) {
      try {
        gear[gearId] = (await strava<{ name: string }>("/gear/" + gearId)).name;
      } catch (err) {
        if (err instanceof Response && err.status === 429) break;
      }
    }
    const oldest = all.at(-1)?.start_date;
    return json({
      athlete: session.athlete,
      more: (!legacy || page < 10) && all.length === perPage,
      rides,
      gear,
      ...(legacy
        ? {}
        : {
            next: oldest ? Math.floor(Date.parse(oldest) / 1000) : null,
            usage,
          }),
    });
  }
  const ride = path.match(/^\/rides\/(\d+)(\/segment-efforts)?$/);
  if (ride) {
    const prefix = "/activities/" + ride[1];
    const segmentHistory = Boolean(ride[2]);
    type StravaLap = {
      name?: string;
      lap_index?: number;
      start_index: number;
      end_index: number;
      device_watts?: boolean;
    };
    const meta = await strava<{
      athlete: { id: number };
      device_watts?: boolean;
      laps?: StravaLap[];
      segment_efforts?: {
        name?: string;
        segment?: { id: number };
        device_watts?: boolean;
        average_watts: number;
        elapsed_time: number;
        moving_time: number;
        start_date: string;
        start_index: number;
        end_index: number;
      }[];
    }>(prefix + (segmentHistory ? "?include_all_efforts=true" : ""));
    if (String(meta.athlete.id) !== session.athlete)
      fail(403, "Select one of your own rides.");
    if (segmentHistory) {
      const efforts =
        meta.device_watts === true ? (meta.segment_efforts ?? []) : [];
      return json({
        efforts: efforts.flatMap((effort) => {
          const segment = effort?.segment?.id;
          if (
            effort?.device_watts !== true ||
            !segment ||
            !Number.isSafeInteger(segment) ||
            segment < 0 ||
            !Number.isFinite(effort.average_watts) ||
            effort.average_watts <= 25 ||
            !Number.isFinite(effort.elapsed_time) ||
            !Number.isFinite(effort.moving_time) ||
            effort.moving_time <= 0 ||
            effort.moving_time > effort.elapsed_time ||
            effort.elapsed_time - effort.moving_time > 5 ||
            !Number.isFinite(Date.parse(effort.start_date)) ||
            !Number.isInteger(effort.start_index) ||
            !Number.isInteger(effort.end_index) ||
            effort.start_index < 0 ||
            effort.end_index <= effort.start_index
          )
            return [];
          return [{
            segment: String(segment),
            watts: effort.average_watts,
            seconds: effort.elapsed_time,
            date: effort.start_date,
            start: effort.start_index,
            end: effort.end_index,
          }];
        }),
      });
    }
    if (meta.device_watts !== true)
      return json({ eligible: false, issue: "No measured power" });
    const streams = await strava<{ watts?: { data?: unknown } }>(
      prefix +
        "/streams?keys=time,distance,altitude,watts,latlng,velocity_smooth,moving&key_by_type=true",
    ).catch((err: unknown) => {
      if (err instanceof Response && err.status === 404) return null;
      throw err;
    });
    const watts = streams?.watts?.data;
    if (
      !Array.isArray(watts) ||
      !watts.some((w) => Number.isFinite(w) && w >= 0)
    )
      return json({ eligible: false, issue: "No measured power stream" });
    const laps = meta.laps ?? (await strava<StravaLap[]>(prefix + "/laps"));
    if (!Array.isArray(laps)) fail(502, "Strava returned unreadable lap data.");
    // Segment efforts come with the activity; the client scores them as
    // candidate calibration sections.
    const efforts = (meta.segment_efforts ?? []).flatMap((e) =>
      e?.segment?.id && Number.isInteger(e.start_index) && Number.isInteger(e.end_index)
        ? [{ segment: String(e.segment.id), name: e.name, start: e.start_index, end: e.end_index }]
        : [],
    );
    return json({
      ...(efforts.length ? { efforts } : {}),
      streams,
      laps: laps.map((lap) => ({
        name: lap?.name,
        number: lap?.lap_index,
        start: lap?.start_index,
        end: lap?.end_index,
        measured: lap?.device_watts,
      })),
    });
  }
  if (path === "/segments/starred") {
    const page = Number(u.searchParams.get("page") ?? 1);
    if (!Number.isSafeInteger(page) || page < 1)
      fail(400, "Invalid segment page.");
    const items = await strava<
      { id: number; name: string; activity_type: string }[]
    >("/segments/starred?per_page=30&page=" + page);
    return json({
      segments: items
        .filter((s) => s.activity_type === "Ride")
        .map((s) => ({ id: String(s.id), name: s.name })),
      more: items.length === 30,
    });
  }
  const segment = path.match(/^\/segments\/(\d+)$/);
  if (segment) {
    const prefix = "/segments/" + segment[1];
    const metadata = await strava<{ name: string }>(prefix);
    const streams = await strava<Record<string, unknown>>(
      prefix + "/streams?keys=distance,altitude,latlng&key_by_type=true",
    );
    return json({ ...streams, name: metadata.name });
  }
  fail(404, "Unknown endpoint.");
}
export default {
  async fetch(req: Request, env: Env) {
    const url = new URL(req.url);
    if (env.ENCIRCLE_URL && (req.method === "GET" || req.method === "HEAD")) {
      // Encircle's own address opens the map. Its files and sign-in stay under /encircle/.
      if (url.host === new URL(env.ENCIRCLE_URL).host && url.pathname === "/") {
        url.pathname = "/encircle/";
        req = new Request(url, req);
      }
      // Strava accepts one callback domain, so visitors move to it before they sign in.
      // The organizer's importer and the desktop app keep using the workers.dev address.
      else if (url.hostname.endsWith(".workers.dev") && /^\/encircle(\/|\/connect)?$/.test(url.pathname))
        return Response.redirect(new URL(url.pathname === "/encircle/connect" ? url.pathname : "/", env.ENCIRCLE_URL).href, 302);
    }
    const { pathname } = url;
    if (pathname === "/encircle" || pathname.startsWith("/encircle/")) {
      try { return await encircleRoute(req, env); }
      catch (err) { return err instanceof Response ? err : json({error:"Encircle request failed."}, 500); }
    }
    // Each frontend has a fixed return URL, CORS origin and OAuth cookie path.
    const pagesApp = new URL(req.url).pathname.startsWith("/pages/") && env.PAGES_APP_URL;
    const appUrl = pagesApp || env.APP_URL;
    let res: Response;
    try {
      res = await route(req, env, appUrl, pagesApp ? "/pages" : "");
    } catch (err) {
      res =
        err instanceof Response
          ? err
          : json(
              {
                error:
                  "API request failed. Check the Worker configuration and retry.",
              },
              500,
            );
    }
    const headers = new Headers(res.headers);
    headers.set("Cache-Control", "no-store");
    headers.set("Access-Control-Allow-Origin", new URL(appUrl).origin);
    headers.set("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    headers.set("Access-Control-Allow-Headers", "Authorization,Content-Type");
    return new Response(res.body, { status: res.status, headers });
  },
  async scheduled(_event: ScheduledController, env: Env) {
    await env.DB.batch([
      ...(env.ENCIRCLE_IMPORT_KEY ? [
        env.DB.prepare("DELETE FROM encircle_progress WHERE saved<=?").bind(now()-7*86400),
        env.DB.prepare("DELETE FROM encircle_territory WHERE rider IN (SELECT rider FROM encircle_public WHERE published_at<=?)").bind(now()-7*86400),
        env.DB.prepare("DELETE FROM encircle_enrollments WHERE consent_until<=?").bind(now())
      ] : []),
      env.DB.prepare(env.ENCIRCLE_IMPORT_KEY
        ? "DELETE FROM sessions WHERE session_until<=? AND athlete NOT IN (SELECT athlete FROM encircle_enrollments)"
        : "DELETE FROM sessions WHERE session_until<=?").bind(now()),
      env.DB.prepare("DELETE FROM handoffs WHERE expires<=?").bind(now()),
    ]);
  },
};
