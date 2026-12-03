CREATE TABLE IF NOT EXISTS account_model_settings (
  account_id TEXT PRIMARY KEY,
  default_model_id TEXT,
  allow_paid BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS model_usage (
  request_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  upstream_model TEXT NOT NULL,
  status TEXT NOT NULL,
  prompt_tokens BIGINT NOT NULL DEFAULT 0,
  completion_tokens BIGINT NOT NULL DEFAULT 0,
  cached_tokens BIGINT NOT NULL DEFAULT 0,
  total_tokens BIGINT NOT NULL DEFAULT 0,
  cost_micros BIGINT NOT NULL DEFAULT 0,
  error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS model_usage_account_created_idx ON model_usage(account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS model_usage_account_model_idx ON model_usage(account_id, model_id, created_at);

CREATE TABLE IF NOT EXISTS model_quota_daily (
  account_id TEXT NOT NULL,
  quota_date DATE NOT NULL,
  requests_used BIGINT NOT NULL DEFAULT 0,
  tokens_used BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(account_id, quota_date)
);

INSERT INTO schema_migrations(version) VALUES ('002_models') ON CONFLICT DO NOTHING;
