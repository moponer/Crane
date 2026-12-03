CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS remote_devices (
  device_id TEXT PRIMARY KEY,
  owner_account TEXT NOT NULL,
  descriptor JSONB NOT NULL,
  revoked_at TIMESTAMPTZ,
  last_seen_at BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS remote_devices_account_role_idx ON remote_devices(owner_account, revoked_at, device_id);

CREATE TABLE IF NOT EXISTS remote_credentials (
  device_id TEXT PRIMARY KEY REFERENCES remote_devices(device_id) ON DELETE CASCADE,
  access_hash TEXT UNIQUE NOT NULL,
  access_expires_at BIGINT NOT NULL,
  refresh_hash TEXT UNIQUE NOT NULL,
  refresh_expires_at BIGINT NOT NULL,
  recovery_refresh_hash TEXT UNIQUE,
  recovery_nonce TEXT,
  recovery_access_expires_at BIGINT,
  recovery_refresh_expires_at BIGINT,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS remote_memberships (
  account_id TEXT NOT NULL,
  host_device_id TEXT NOT NULL REFERENCES remote_devices(device_id) ON DELETE CASCADE,
  client_device_id TEXT NOT NULL REFERENCES remote_devices(device_id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(host_device_id, client_device_id),
  CHECK(host_device_id <> client_device_id)
);
CREATE INDEX IF NOT EXISTS remote_memberships_client_idx ON remote_memberships(account_id, client_device_id, host_device_id);
CREATE INDEX IF NOT EXISTS remote_memberships_host_idx ON remote_memberships(account_id, host_device_id, client_device_id);

INSERT INTO schema_migrations(version) VALUES ('001_remote') ON CONFLICT DO NOTHING;
