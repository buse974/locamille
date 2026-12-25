const num = (name, def) => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`${name} doit être un nombre (reçu "${raw}")`);
  return n;
};
const str = (name, def = null) => {
  const raw = process.env[name];
  return raw === undefined || raw.trim() === '' ? def : raw.trim();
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
  // Ancien réglage : s'il est renseigné et qu'aucun lieu n'existe, crée le lieu « Maison » au démarrage.
  legacyHome:
    homeLat !== null && homeLon !== null
      ? { lat: homeLat, lon: homeLon, radius: num('HOME_RADIUS_M', 150) }
      : null,
  // URL publique de la carte, utilisée comme lien dans les notifications.
  appUrl: str('APP_URL'),
  ntfy: {
    url: str('NTFY_URL'), // ex. https://ntfy.example.org
    topic: str('NTFY_TOPIC', 'locamille'),
    token: str('NTFY_TOKEN'),
  },
  // Géocodage inverse des arrêts sans lieu enregistré : "nominatim" (OpenStreetMap) ou "off".
  geocoder: str('GEOCODER', 'nominatim'),
};

// Réglages modifiables depuis l'interface (valeurs par défaut, surchargées par la table settings).
export const DEFAULT_SETTINGS = {
  staleMinutes: num('STALE_MINUTES', 45),
  notifyPlaces: true,
  notifyBattery: true,
  batteryThreshold: 15,
  notifyStale: true,
};
