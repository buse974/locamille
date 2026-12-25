import pg from 'pg';
import { config, DEFAULT_SETTINGS } from './config.js';

// BIGINT (tst) -> number : les timestamps unix tiennent largement dans un double.
pg.types.setTypeParser(20, (v) => Number(v));

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 5 });
const query = (text, params) => pool.query(text, params);

const COLS = `"user", device, lat, lon, tst, acc, alt, batt, vel, created_at`;

// ---------- positions ----------
export async function insertPosition(p) {
  await query(
    `INSERT INTO positions ("user", device, lat, lon, tst, acc, alt, batt, vel)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [p.user, p.device, p.lat, p.lon, p.tst, p.acc, p.alt, p.batt, p.vel],
  );
}

export async function lastPosition(user, device) {
  const { rows } = await query(
    `SELECT ${COLS} FROM positions
     WHERE ($1::text IS NULL OR "user" = $1) AND ($2::text IS NULL OR device = $2)
     ORDER BY tst DESC LIMIT 1`,
    [user, device],
  );
  return rows[0] ?? null;
}

export async function track(user, device, since, until = null, limit = 10000) {
  const { rows } = await query(
    `SELECT ${COLS} FROM positions
     WHERE ($1::text IS NULL OR "user" = $1) AND ($2::text IS NULL OR device = $2)
       AND tst >= $3 AND ($4::bigint IS NULL OR tst < $4)
     ORDER BY tst ASC LIMIT $5`,
    [user, device, since, until, limit],
  );
  return rows;
}

// Un téléphone par ligne : dernière position + nom donné (null = jamais nommé).
export async function devices() {
  const { rows } = await query(
    `SELECT DISTINCT ON (p."user", p.device)
            p."user", p.device, p.lat, p.lon, p.tst, p.acc, p.batt, p.vel,
            l.label, l.color,
            (SELECT min(tst) FROM positions f WHERE f."user" = p."user" AND f.device = p.device) AS first_tst
     FROM positions p
     LEFT JOIN device_labels l ON l."user" = p."user" AND l.device = p.device
     ORDER BY p."user", p.device, p.tst DESC`,
  );
  return rows.sort((a, b) => b.tst - a.tst);
}

export async function deviceLabel(user, device) {
  const { rows } = await query(`SELECT label FROM device_labels WHERE "user" = $1 AND device = $2`, [user, device]);
  return rows[0]?.label ?? null;
}

const PALETTE = ['#2F6FDE', '#D6457A', '#1E9E6A', '#E07A1F', '#7B4FD6', '#0E8FB0', '#B8901A', '#C2412D'];

export async function setLabel(user, device, label) {
  const { rows } = await query(`SELECT color FROM device_labels WHERE "user" = $1 AND device = $2`, [user, device]);
  let color = rows[0]?.color;
  if (!color) {
    const used = (await query(`SELECT color FROM device_labels`)).rows.map((r) => r.color);
    color = PALETTE.find((c) => !used.includes(c)) ?? PALETTE[used.length % PALETTE.length];
  }
  await query(
    `INSERT INTO device_labels ("user", device, label, color) VALUES ($1, $2, $3, $4)
     ON CONFLICT ("user", device) DO UPDATE SET label = EXCLUDED.label, updated_at = now()`,
    [user, device, label, color],
  );
  return { user, device, label, color };
}

// ---------- lieux ----------
export async function listPlaces() {
  return (await query(`SELECT id, name, icon, lat, lon, radius, notify FROM places ORDER BY name`)).rows;
}

export async function createPlace(p) {
  const { rows } = await query(
    `INSERT INTO places (name, icon, lat, lon, radius, notify) VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, name, icon, lat, lon, radius, notify`,
    [p.name, p.icon, p.lat, p.lon, p.radius, p.notify],
  );
  return rows[0];
}

export async function updatePlace(id, p) {
  const { rows } = await query(
    `UPDATE places SET name = $2, icon = $3, lat = $4, lon = $5, radius = $6, notify = $7 WHERE id = $1
     RETURNING id, name, icon, lat, lon, radius, notify`,
    [id, p.name, p.icon, p.lat, p.lon, p.radius, p.notify],
  );
  // Rayon ou position changés : l'état « dans / hors » sera recalculé sans notifier.
  await query(`DELETE FROM place_presence WHERE place_id = $1`, [id]);
  return rows[0] ?? null;
}

export async function deletePlace(id) {
  return (await query(`DELETE FROM places WHERE id = $1`, [id])).rowCount > 0;
}

export async function presences(user, device) {
  return (
    await query(`SELECT place_id, inside, since FROM place_presence WHERE "user" = $1 AND device = $2`, [user, device])
  ).rows;
}

export async function setPresence(user, device, placeId, inside, since) {
  await query(
    `INSERT INTO place_presence ("user", device, place_id, inside, since) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT ("user", device, place_id) DO UPDATE SET inside = EXCLUDED.inside, since = EXCLUDED.since`,
    [user, device, placeId, inside, since],
  );
}

export async function insertPlaceEvent(user, device, place, event, tst) {
  await query(
    `INSERT INTO place_events ("user", device, place_id, place_name, event, tst) VALUES ($1, $2, $3, $4, $5, $6)`,
    [user, device, place.id, place.name, event, tst],
  );
}

export async function placeEvents(user, device, since, until = null) {
  return (
    await query(
      `SELECT "user", device, place_id, place_name, event, tst FROM place_events
       WHERE ($1::text IS NULL OR "user" = $1) AND ($2::text IS NULL OR device = $2)
         AND tst >= $3 AND ($4::bigint IS NULL OR tst < $4)
       ORDER BY tst DESC LIMIT 500`,
      [user, device, since, until],
    )
  ).rows;
}

// Lieu où se trouve actuellement chaque téléphone (d'après place_presence).
export async function currentPlaces() {
  return (
    await query(
      `SELECT pp."user", pp.device, pp.since, p.id, p.name, p.icon
       FROM place_presence pp JOIN places p ON p.id = pp.place_id
       WHERE pp.inside`,
    )
  ).rows;
}

// ---------- état des alertes ----------
export async function deviceState(user, device) {
  const { rows } = await query(`SELECT batt_low, stale FROM device_state WHERE "user" = $1 AND device = $2`, [
    user,
    device,
  ]);
  return rows[0] ?? { batt_low: false, stale: false };
}

export async function setDeviceState(user, device, patch) {
  const cur = await deviceState(user, device);
  const next = { ...cur, ...patch };
  await query(
    `INSERT INTO device_state ("user", device, batt_low, stale) VALUES ($1, $2, $3, $4)
     ON CONFLICT ("user", device) DO UPDATE SET batt_low = EXCLUDED.batt_low, stale = EXCLUDED.stale`,
    [user, device, next.batt_low, next.stale],
  );
}

// ---------- réglages ----------
export async function getSettings() {
  const { rows } = await query(`SELECT value FROM settings WHERE key = 'app'`);
  return { ...DEFAULT_SETTINGS, ...(rows[0]?.value ?? {}) };
}

export async function saveSettings(s) {
  await query(
    `INSERT INTO settings (key, value) VALUES ('app', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [JSON.stringify(s)],
  );
  return s;
}

// ---------- géocodage ----------
export async function geocacheGet(keys) {
  if (!keys.length) return new Map();
  const { rows } = await query(`SELECT key, label FROM geocache WHERE key = ANY($1)`, [keys]);
  return new Map(rows.map((r) => [r.key, r.label]));
}

export async function geocachePut(key, label) {
  await query(`INSERT INTO geocache (key, label) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING`, [key, label]);
}

// ---------- rétention ----------
export async function purge(retentionDays) {
  const cutoff = Math.floor(Date.now() / 1000) - retentionDays * 86400;
  const a = await query(`DELETE FROM positions WHERE tst < $1`, [cutoff]);
  const b = await query(`DELETE FROM place_events WHERE tst < $1`, [cutoff]);
  return a.rowCount + b.rowCount;
}
