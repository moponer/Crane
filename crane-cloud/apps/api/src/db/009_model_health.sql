CREATE TABLE IF NOT EXISTS model_health (
  model_id TEXT PRIMARY KEY,
  ok BOOLEAN NOT NULL,
  latency_ms INTEGER,
  error TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO schema_migrations(version) VALUES ('009_model_health') ON CONFLICT DO NOTHING;
