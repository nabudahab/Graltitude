// Public responses contain only game aliases and scored grid squares. Raw activities
// and their Strava identifiers stay behind the organizer credential.
const cutoff = () => Math.floor(Date.now() / 1000);
const current = " FROM encircle_public p JOIN encircle_enrollments e USING(athlete) JOIN sessions s USING(athlete) WHERE consent_until>?";
const maxAge = 7 * 86400;
const reply = (data: unknown, status = 200) => Response.json(data, {status, headers: {"Cache-Control":"no-store"}});

export async function seasonManifest(db: D1Database) {
  const riders = await db.prepare("SELECT rider AS id, name, CASE WHEN published_at>? THEN revision END AS version" + current + " ORDER BY rider")
    .bind(cutoff() - maxAge, cutoff()).all();
  return reply(riders.results);
}

export async function dueImports(db: D1Database, standby: boolean) {
  // Give the existing PostgreSQL host first chance. A hosted runner takes over
  // delayed signups and overdue refreshes when the local machine is unavailable.
  const grace = standby ? 180 : 0;
  const jobs = await db.prepare("SELECT athlete, rider, generation" + current + " AND queued_at<=? AND (revision IS NULL OR published_at<?) ORDER BY published_at, rider")
    .bind(cutoff(), cutoff() - grace, cutoff() - 86400 - grace).all();
  return reply(jobs.results);
}

export async function readTerritory(db: D1Database, version: string) {
  const rows = await db.prepare("SELECT data FROM encircle_territory t JOIN encircle_public p USING(rider) JOIN encircle_enrollments e USING(athlete) JOIN sessions s USING(athlete) WHERE revision=? AND consent_until>? AND published_at>? ORDER BY part")
    .bind(version, cutoff(), cutoff() - maxAge).raw<[ArrayBuffer | number[]]>();
  if (!rows.length) return reply({error:"Territory is being refreshed."}, 404);
  return compressedReply(rows);
}

function compressedReply(rows: [ArrayBuffer | number[]][]) {
  const compressed = new Blob(rows.map(([data]) => new Uint8Array(data)));
  return new Response(compressed.stream(), {headers: {"Content-Type":"application/json","Content-Encoding":"gzip","Cache-Control":"no-store"}, encodeBody:"manual"});
}

export async function savedProgress(db: D1Database, generation: string) {
  const rows = await db.prepare("SELECT data FROM encircle_progress t JOIN encircle_public p USING(rider) JOIN encircle_enrollments e USING(athlete) WHERE generation=? AND consent_until>? AND saved>? ORDER BY part")
    .bind(generation, cutoff(), cutoff()-maxAge).raw<[ArrayBuffer | number[]]>();
  return rows.length ? compressedReply(rows) : reply(null);
}

export async function publishTerritory(db: D1Database, generation: string, req: Request, progress: boolean) {
  const row = await db.prepare("SELECT rider" + current + " AND generation=?").bind(cutoff(), generation).first<{rider:string}>();
  if (!row) return reply({error:"Enrollment changed."}, 409);
  const data = await req.arrayBuffer();
  const bytes = new Uint8Array(data);
  if (data.byteLength > 8 * 1024 * 1024 || bytes[0] !== 31 || bytes[1] !== 139) return reply({error:"Invalid territory file."}, 400);
  // Match the generation on every write. A reconnect or withdrawal racing this
  // upload must never resurrect obsolete scores. D1 runs a batch atomically.
  const table = progress ? "encircle_progress" : "encircle_territory";
  const statements = [db.prepare(`DELETE FROM ${table} WHERE rider IN (SELECT rider FROM encircle_public WHERE generation=?)`).bind(generation)];
  const chunkSize = 256 * 1024;
  for (let offset = 0; offset < data.byteLength; offset += chunkSize) {
    const insert = progress
      ? "INSERT INTO encircle_progress(rider,part,data,saved) SELECT rider,?,?,unixepoch() FROM encircle_public WHERE generation=?"
      : "INSERT INTO encircle_territory(rider,part,data) SELECT rider,?,? FROM encircle_public WHERE generation=?";
    statements.push(db.prepare(insert)
      .bind(offset / chunkSize, data.slice(offset, offset + chunkSize), generation));
  }
  if (!progress) {
    statements.push(db.prepare("DELETE FROM encircle_progress WHERE rider IN (SELECT rider FROM encircle_public WHERE generation=?)").bind(generation));
    // Rotate the job token so an overlapping runner cannot overwrite the winner.
    statements.push(db.prepare("UPDATE encircle_public SET revision=?,published_at=?,generation=? WHERE generation=?")
      .bind(crypto.randomUUID(), cutoff(), crypto.randomUUID(), generation));
  }
  await db.batch(statements);
  return reply({ok:true});
}
