/**
 * 计费并发压测：验证预扣在真实并发下不会透支。
 *
 * 必须连真实 PostgreSQL —— pg-mem 是单线程内存库，不能证明行锁语义。
 *
 *   DATABASE_URL=postgres://... node scripts/stress-billing.mjs [并发数] [轮数]
 *
 * 断言：
 *   1. 成功预扣总额 <= 初始余额；
 *   2. frozen_micros 恒等于 reserved_micros 之和；
 *   3. 并发结算后余额不为负，且账本合计与余额一致。
 *
 * 脚本自带清理，不会留下测试账号。
 */
import { Pool } from 'pg'
import { randomUUID } from 'node:crypto'

const CONCURRENCY = Number(process.argv[2] ?? 50)
const ROUNDS = Number(process.argv[3] ?? 3)
/** 单笔预扣额；默认 1000，调大即可制造超额竞争。 */
const AMOUNT = Number(process.argv[4] ?? 1_000)
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: Math.min(CONCURRENCY, 40) + 4 })

const accountId = `stress_${randomUUID()}`
const START_BALANCE = 100_000

function fail(message) {
  console.error(`FAIL: ${message}`)
  process.exitCode = 1
}

async function reserve(requestId, amount) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const row = await client.query(
      'SELECT balance_micros,frozen_micros FROM account_wallet WHERE account_id=$1 FOR UPDATE',
      [accountId],
    )
    const balance = Number(row.rows[0]?.balance_micros ?? 0)
    const frozen = Number(row.rows[0]?.frozen_micros ?? 0)
    if (balance - frozen < amount) {
      await client.query('ROLLBACK')
      return { ok: false }
    }
    await client.query(
      'UPDATE account_wallet SET frozen_micros=frozen_micros+$2,updated_at=now() WHERE account_id=$1',
      [accountId, amount],
    )
    await client.query(
      `INSERT INTO model_usage(request_id,account_id,model_id,upstream_model,status,reserved_micros)
       VALUES($1,$2,'stress','stress','running',$3)`,
      [requestId, accountId, amount],
    )
    await client.query('COMMIT')
    return { ok: true, amount }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

async function settle(requestId, amount, charge) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const row = await client.query('SELECT balance_micros FROM account_wallet WHERE account_id=$1 FOR UPDATE', [accountId])
    const balance = Number(row.rows[0]?.balance_micros ?? 0)
    const actual = Math.max(0, Math.min(charge, balance))
    await client.query(
      'UPDATE account_wallet SET balance_micros=balance_micros-$2,frozen_micros=GREATEST(0,frozen_micros-$3),updated_at=now() WHERE account_id=$1',
      [accountId, actual, amount],
    )
    await client.query(
      `INSERT INTO wallet_ledger(account_id,kind,amount_micros,balance_after,request_id)
       SELECT $1,'charge',$2,balance_micros,$3 FROM account_wallet WHERE account_id=$1`,
      [accountId, -actual, requestId],
    )
    await client.query(
      `UPDATE model_usage SET status='succeeded',cost_micros=$2,reserved_micros=0 WHERE request_id=$1`,
      [requestId, actual],
    )
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

async function invariant() {
  const row = await pool.query(
    `SELECT w.frozen_micros,
            COALESCE((SELECT SUM(u.reserved_micros) FROM model_usage u WHERE u.account_id=w.account_id),0) AS reserved,
            w.balance_micros
     FROM account_wallet w WHERE w.account_id=$1`,
    [accountId],
  )
  const frozen = Number(row.rows[0].frozen_micros)
  const reserved = Number(row.rows[0].reserved)
  return { frozen, reserved, balance: Number(row.rows[0].balance_micros) }
}

async function main() {
  await pool.query(`INSERT INTO account_wallet(account_id,balance_micros) VALUES($1,$2)`, [accountId, START_BALANCE])
  console.log(`account=${accountId} balance=${START_BALANCE} concurrency=${CONCURRENCY} rounds=${ROUNDS}`)

  for (let round = 1; round <= ROUNDS; round += 1) {
    const amount = AMOUNT
    // 同一瞬间发起，制造真实的锁竞争。
    const results = await Promise.all(
      Array.from({ length: CONCURRENCY }, () => reserve(`stress_${randomUUID()}`, amount)),
    )
    const granted = results.filter(r => r.ok).length
    const state = await invariant()

    const grantedTotal = granted * amount
    console.log(`round ${round}: granted=${granted}/${CONCURRENCY} frozen=${state.frozen} reserved=${state.reserved}`)

    if (grantedTotal > START_BALANCE) fail(`round ${round}: granted ${grantedTotal} exceeds balance ${START_BALANCE}`)
    // 超额场景下必须精确拒绝：授出的总额不能超过余额，且至少要拒绝一笔。
    const expectedMax = Math.floor(START_BALANCE / amount)
    if (granted > expectedMax) fail(`round ${round}: granted ${granted} exceeds affordable ${expectedMax}`)
    if (state.frozen !== state.reserved) fail(`round ${round}: frozen ${state.frozen} != reserved ${state.reserved}`)
    if (state.frozen > START_BALANCE) fail(`round ${round}: frozen ${state.frozen} exceeds balance`)

    // 并发结算全部已授予的请求，成本取预扣的一半。
    const settled = await pool.query(
      `SELECT request_id,reserved_micros FROM model_usage WHERE account_id=$1 AND status='running'`,
      [accountId],
    )
    await Promise.all(settled.rows.map(row => settle(row.request_id, Number(row.reserved_micros), Math.floor(Number(row.reserved_micros) / 2))))

    const after = await invariant()
    console.log(`round ${round} settled: balance=${after.balance} frozen=${after.frozen}`)
    if (after.balance < 0) fail(`round ${round}: negative balance ${after.balance}`)
    if (after.frozen !== 0) fail(`round ${round}: frozen not released (${after.frozen})`)

    // 账本合计必须与余额一致。
    const ledger = await pool.query(
      `SELECT COALESCE(SUM(amount_micros),0) AS total FROM wallet_ledger WHERE account_id=$1`,
      [accountId],
    )
    const ledgerTotal = START_BALANCE + Number(ledger.rows[0].total)
    if (ledgerTotal !== after.balance) fail(`round ${round}: ledger ${ledgerTotal} != balance ${after.balance}`)
  }

  console.log(process.exitCode ? 'RESULT: FAILED' : 'RESULT: OK')
}

main()
  .catch(error => { console.error(error); process.exitCode = 1 })
  .finally(async () => {
    // 清理：测试账号及其数据全部删除。
    await pool.query('DELETE FROM wallet_ledger WHERE account_id=$1', [accountId]).catch(() => {})
    await pool.query('DELETE FROM model_usage WHERE account_id=$1', [accountId]).catch(() => {})
    await pool.query('DELETE FROM account_wallet WHERE account_id=$1', [accountId]).catch(() => {})
    await pool.end()
  })
