const base = (process.env.SMOKE_BASE_URL ?? 'https://hermix.cssso.com').replace(/\/$/, '')
const email = process.env.SMOKE_EMAIL ?? 'smoke-models@crane.local'
const password = process.env.SMOKE_PASSWORD
if (!password || password.length < 12) throw new Error('SMOKE_PASSWORD with at least 12 characters is required')

async function api(path, { method = 'GET', token, body } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { origin: base, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`${method} ${path}: HTTP ${response.status} ${text}`)
  return JSON.parse(text)
}

const signup = await api('/api/auth/sign-up/email', { method: 'POST', body: { email, name: 'Model Smoke', password } })
const token = signup.token ?? signup.session?.token
if (!token) throw new Error('missing account token')
const config = await api('/v1/config/models', { token })
if (!Array.isArray(config.items) || !config.freeQuota) throw new Error('invalid model config response')
await api('/v1/config/models', { method: 'PUT', token, body: { defaultModelId: null, allowPaid: false } })
const list = await api('/v1/models', { token })
if (list.object !== 'list' || !Array.isArray(list.data)) throw new Error('invalid OpenAI model list')
console.log(`model config ok; configured=${config.configured}; models=${config.items.length}`)

if (process.env.SMOKE_MODEL_CHAT === '1') {
  const result = await api('/v1/chat/completions', { method: 'POST', token, body: { messages: [{ role: 'user', content: 'Reply with OK only.' }], stream: false } })
  if (!result.choices?.length || !result.usage) throw new Error('chat response missing choices or usage')
  const usage = await api('/v1/config/models/usage', { token })
  if (!usage.items.some(item => item.status === 'succeeded' && Number(item.total_tokens) > 0)) throw new Error('usage was not persisted')
  console.log('Magpie chat and persisted usage: ok')
}
