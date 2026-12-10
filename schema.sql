CREATE TABLE IF NOT EXISTS durable_daily (
  account_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  day TEXT NOT NULL,
  requests INTEGER,
  active_seconds REAL,
  duration_gb_seconds REAL,
  outbound_requests INTEGER,
  collected_at TEXT NOT NULL,
  PRIMARY KEY (account_id, scope, day)
) STRICT;
