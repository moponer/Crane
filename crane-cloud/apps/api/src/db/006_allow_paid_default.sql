-- allow_paid 默认值从 false 改为 true。
--
-- 方案要求"有余额即可用付费模型"，而旧默认值让新用户即使充值也拿到
-- PAID_MODEL_NOT_ENABLED。付费能力应该由余额决定，不由隐藏开关决定；
-- 需要限制某个账号时，管理员显式设为 false 即可。
ALTER TABLE account_model_settings ALTER COLUMN allow_paid SET DEFAULT TRUE;

-- 把历史遗留的 false 一并打开：这些账号是旧默认值造成的，不是管理员的意图。
-- 真正的封禁走 account_wallet 余额为 0，或直接停用账号。
UPDATE account_model_settings SET allow_paid = TRUE WHERE allow_paid = FALSE;

INSERT INTO schema_migrations(version) VALUES ('006_allow_paid_default') ON CONFLICT DO NOTHING;
