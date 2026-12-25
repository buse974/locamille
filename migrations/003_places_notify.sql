-- Lieux enregistrés (maison, collège, club…)
CREATE TABLE IF NOT EXISTS places (
  id          SERIAL PRIMARY KEY,
  name        TEXT NOT NULL,
  icon        TEXT NOT NULL DEFAULT '📍',
  lat         DOUBLE PRECISION NOT NULL,
  lon         DOUBLE PRECISION NOT NULL,
  radius      INTEGER NOT NULL DEFAULT 120,
  notify      BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- État courant « dans / hors du lieu » par téléphone (sert à détecter entrées et sorties)
CREATE TABLE IF NOT EXISTS place_presence (
  "user"      TEXT NOT NULL,
  device      TEXT NOT NULL,
  place_id    INTEGER NOT NULL REFERENCES places(id) ON DELETE CASCADE,
  inside      BOOLEAN NOT NULL,
  since       BIGINT NOT NULL,
  PRIMARY KEY ("user", device, place_id)
);

CREATE TABLE IF NOT EXISTS place_events (
  id          BIGSERIAL PRIMARY KEY,
  "user"      TEXT NOT NULL,
  device      TEXT NOT NULL,
  place_id    INTEGER REFERENCES places(id) ON DELETE SET NULL,
  place_name  TEXT NOT NULL,
  event       TEXT NOT NULL CHECK (event IN ('enter', 'leave')),
  tst         BIGINT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS place_events_user_device_tst ON place_events ("user", device, tst DESC);

-- Alertes déjà envoyées (pour ne pas répéter)
CREATE TABLE IF NOT EXISTS device_state (
  "user"      TEXT NOT NULL,
  device      TEXT NOT NULL,
  batt_low    BOOLEAN NOT NULL DEFAULT false,
  stale       BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY ("user", device)
);

CREATE TABLE IF NOT EXISTS settings (
  key         TEXT PRIMARY KEY,
  value       JSONB NOT NULL
);

-- Cache du géocodage inverse (coordonnées arrondies à ~100 m)
CREATE TABLE IF NOT EXISTS geocache (
  key         TEXT PRIMARY KEY,
  label       TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TABLE IF EXISTS zone_events;
