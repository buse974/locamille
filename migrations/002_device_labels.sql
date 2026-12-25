CREATE TABLE IF NOT EXISTS device_labels (
  "user"      TEXT NOT NULL,
  device      TEXT NOT NULL,
  label       TEXT NOT NULL,
  color       TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY ("user", device)
);
