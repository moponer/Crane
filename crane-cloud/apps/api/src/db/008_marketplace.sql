-- 扩展市场：投稿、审核、资产与增量同步版本号。
-- 唯一事实源在云端；桌面端不再从 GitHub raw 拉索引。

CREATE TABLE IF NOT EXISTS marketplace_packages (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  author TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  submitted_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS marketplace_packages_status_idx ON marketplace_packages(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS marketplace_packages_owner_idx ON marketplace_packages(submitted_by);

CREATE TABLE IF NOT EXISTS marketplace_versions (
  package_id TEXT NOT NULL,
  version TEXT NOT NULL,
  manifest JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  submitted_by TEXT NOT NULL,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  reject_reason TEXT,
  published_at TIMESTAMPTZ,
  PRIMARY KEY (package_id, version),
  FOREIGN KEY (package_id) REFERENCES marketplace_packages(id)
);
CREATE INDEX IF NOT EXISTS marketplace_versions_status_idx ON marketplace_versions(status, submitted_at DESC);

-- 资产是文本源文件（JS / JSON / HTML / MD），按 sha256 校验完整性。
CREATE TABLE IF NOT EXISTS marketplace_assets (
  package_id TEXT NOT NULL,
  version TEXT NOT NULL,
  path TEXT NOT NULL,
  content TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  PRIMARY KEY (package_id, version, path)
);

-- 每次公开可见的变更插入一行，桌面端用最大 revision 做 ETag / 增量同步。
CREATE TABLE IF NOT EXISTS marketplace_revisions (
  revision BIGSERIAL PRIMARY KEY,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO marketplace_revisions(changed_at) VALUES (now());

INSERT INTO schema_migrations(version) VALUES ('008_marketplace') ON CONFLICT DO NOTHING;
