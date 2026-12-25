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

// Un téléphone par ligne : dernière position + nom donné (null = jamais nommé).
export async function devices() {
  const { rows } = await pool.query(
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

const PALETTE = ['#2563eb', '#db2777', '#16a34a', '#ea580c', '#7c3aed', '#0891b2', '#ca8a04', '#dc2626'];

export async function setLabel(user, device, label) {
  const { rows } = await pool.query(
    `SELECT color FROM device_labels WHERE "user" = $1 AND device = $2`,
    [user, device],
  );
  let color = rows[0]?.color;
  if (!color) {
    const used = (await pool.query(`SELECT color FROM device_labels`)).rows.map((r) => r.color);
    color = PALETTE.find((c) => !used.includes(c)) ?? PALETTE[used.length % PALETTE.length];
  }
  await pool.query(
    `INSERT INTO device_labels ("user", device, label, color) VALUES ($1, $2, $3, $4)
     ON CONFLICT ("user", device) DO UPDATE SET label = EXCLUDED.label, updated_at = now()`,
    [user, device, label, color],
  );
  return { user, device, label, color };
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
