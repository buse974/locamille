const num = (name, def) => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`${name} doit être un nombre (reçu "${raw}")`);
  return n;
};

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL manquant');
}

const homeLat = num('HOME_LAT', null);
const homeLon = num('HOME_LON', null);

export const config = {
  port: num('PORT', 3000),
  databaseUrl: process.env.DATABASE_URL,
  retentionDays: num('RETENTION_DAYS', 30),
  trackHours: num('TRACK_HOURS', 6),
  staleMinutes: num('STALE_MINUTES', 30),
  home:
    homeLat !== null && homeLon !== null
      ? { lat: homeLat, lon: homeLon, radius: num('HOME_RADIUS_M', 150) }
      : null,
};
