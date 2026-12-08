-- Per-account Magpie gateway keys.
--
-- crane-cloud used to call Magpie with one shared gateway key, so every account
-- competed for the same daily token allowance. Each account now gets its own
-- gateway key (10M tokens/day by default) and crane-cloud uses that key for the
-- account's chat requests. The secret is stored encrypted; the plaintext never
-- leaves the API process.
CREATE TABLE IF NOT EXISTS account_gateway_keys (
  account_id TEXT PRIMARY KEY,
  magpie_key_id TEXT NOT NULL,
  magpie_key_secret TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO schema_migrations(version) VALUES ('007_account_gateway_keys') ON CONFLICT DO NOTHING;
