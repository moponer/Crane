-- 管理员操作审计：停用、充值、改额度、重置密码都必须留痕。
CREATE TABLE IF NOT EXISTS admin_audit (
  id BIGSERIAL PRIMARY KEY,
  operator TEXT NOT NULL,
  action TEXT NOT NULL,
  target_account TEXT,
  target_device TEXT,
  detail JSONB,
  ip TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_audit_created_idx ON admin_audit(created_at DESC);
CREATE INDEX IF NOT EXISTS admin_audit_target_idx ON admin_audit(target_account, created_at DESC);

-- 会话版本：重置密码或强制下线时自增，旧 session 立即失效。
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 0;

INSERT INTO schema_migrations(version) VALUES ('005_admin_audit') ON CONFLICT DO NOTHING;
