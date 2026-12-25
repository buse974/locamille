CREATE TABLE IF NOT EXISTS positions (
  id          BIGSERIAL PRIMARY KEY,
  "user"      TEXT NOT NULL,
  device      TEXT NOT NULL,
  lat         DOUBLE PRECISION NOT NULL,
  lon         DOUBLE PRECISION NOT NULL,
  tst         BIGINT NOT NULL,
  acc         REAL,
  alt         REAL,
  batt        SMALLINT,
  vel         REAL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS positions_user_device_tst ON positions ("user", device, tst DESC);
CREATE INDEX IF NOT EXISTS positions_created_at ON positions (created_at);

CREATE TABLE IF NOT EXISTS zone_events (
  id          BIGSERIAL PRIMARY KEY,
  "user"      TEXT NOT NULL,
  device      TEXT NOT NULL,
  event       TEXT NOT NULL CHECK (event IN ('enter', 'leave')),
  tst         BIGINT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS zone_events_user_device_tst ON zone_events ("user", device, tst DESC);
