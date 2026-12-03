-- 账户资产：余额只能由 wallet_ledger 推导，禁止裸 UPDATE。
CREATE TABLE IF NOT EXISTS account_wallet (
  account_id TEXT PRIMARY KEY,
  balance_micros BIGINT NOT NULL DEFAULT 0 CHECK (balance_micros >= 0),
  frozen_micros BIGINT NOT NULL DEFAULT 0 CHECK (frozen_micros >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 只追加账本。amount_micros 正数入账、负数出账。
CREATE TABLE IF NOT EXISTS wallet_ledger (
  id BIGSERIAL PRIMARY KEY,
  account_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  amount_micros BIGINT NOT NULL,
  balance_after BIGINT NOT NULL,
  request_id TEXT,
  operator TEXT,
  note TEXT,
  idempotency_key TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wallet_ledger_account_created_idx ON wallet_ledger(account_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS wallet_ledger_idempotency_idx
  ON wallet_ledger(account_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- 账户状态：停用后登录与调用都被拒绝。
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS suspended_reason TEXT;

-- 按账户覆盖每日免费额度；为空时使用全局默认。
ALTER TABLE account_model_settings ADD COLUMN IF NOT EXISTS daily_free_tokens BIGINT;

-- 预扣记录：调用开始先冻结，成功后结算，失败后释放。
ALTER TABLE model_usage ADD COLUMN IF NOT EXISTS reserved_micros BIGINT NOT NULL DEFAULT 0;

INSERT INTO schema_migrations(version) VALUES ('004_wallet') ON CONFLICT DO NOTHING;
