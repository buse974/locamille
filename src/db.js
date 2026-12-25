import pg from 'pg';
import { config } from './config.js';

// BIGINT (tst) -> number : les timestamps unix tiennent largement dans un double.
pg.types.setTypeParser(20, (v) => Number(v));

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 5 });

const COLS = `"user", device, lat, lon, tst, acc, alt, batt, vel, created_at`;

export async function insertPosition(p) {
  await pool.query(
    `INSERT INTO positions ("user", device, lat, lon, tst, acc, alt, batt, vel)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [p.user, p.device, p.lat, p.lon, p.tst, p.acc, p.alt, p.batt, p.vel],
  );
}

export async function lastPosition(user, device) {
  const { rows } = await pool.query(
    `SELECT ${COLS} FROM positions
     WHERE ($1::text IS NULL OR "user" = $1) AND ($2::text IS NULL OR device = $2)
     ORDER BY tst DESC LIMIT 1`,
    [user, device],
  );
  return rows[0] ?? null;
}

export async function track(user, device, since, limit = 5000) {
  const { rows } = await pool.query(
    `SELECT ${COLS} FROM positions
     WHERE ($1::text IS NULL OR "user" = $1) AND ($2::text IS NULL OR device = $2)
       AND tst >= $3
     ORDER BY tst ASC LIMIT $4`,
    [user, device, since, limit],
  );
  return rows;
}

export async function devices() {
  const { rows } = await pool.query(
    `SELECT "user", device, max(tst) AS last_tst, count(*)::int AS points
     FROM positions GROUP BY "user", device ORDER BY last_tst DESC`,
  );
  return rows;
}

export async function insertZoneEvent(user, device, event, tst) {
  await pool.query(
    `INSERT INTO zone_events ("user", device, event, tst) VALUES ($1, $2, $3, $4)`,
    [user, device, event, tst],
  );
}

export async function zoneEvents(user, device, since) {
  const { rows } = await pool.query(
    `SELECT "user", device, event, tst FROM zone_events
     WHERE ($1::text IS NULL OR "user" = $1) AND ($2::text IS NULL OR device = $2)
       AND tst >= $3
     ORDER BY tst DESC LIMIT 200`,
    [user, device, since],
  );
  return rows;
}

export async function purge(retentionDays) {
  const cutoff = Math.floor(Date.now() / 1000) - retentionDays * 86400;
  const a = await pool.query(`DELETE FROM positions WHERE tst < $1`, [cutoff]);
  const b = await pool.query(`DELETE FROM zone_events WHERE tst < $1`, [cutoff]);
  return a.rowCount + b.rowCount;
}
