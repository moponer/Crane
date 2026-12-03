ALTER TABLE remote_memberships ADD COLUMN IF NOT EXISTS membership_id TEXT;
UPDATE remote_memberships
SET membership_id='m_' || account_id || '_' || host_device_id || '_' || client_device_id
WHERE membership_id IS NULL;
ALTER TABLE remote_memberships ALTER COLUMN membership_id SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS remote_memberships_membership_id_idx ON remote_memberships(membership_id);
INSERT INTO schema_migrations(version) VALUES ('003_membership_id') ON CONFLICT DO NOTHING;
