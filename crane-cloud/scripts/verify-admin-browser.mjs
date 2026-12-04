import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

/**
 * 用 CDP 驱动一个已开启调试端口的浏览器，验证管理后台能登录并加载 Magpie。
 *
 * 凭据与目标地址都从环境变量读，不写死本机绝对路径：
 *   CRANE_ADMIN_CREDENTIALS 凭据 JSON 路径（含 username/password）
 *   CRANE_ADMIN_URL         管理后台地址，默认线上
 *   CRANE_CDP_ENDPOINT      CDP 端点，默认 127.0.0.1:9222
 */
const credentialsPath = process.env.CRANE_ADMIN_CREDENTIALS
if (!credentialsPath) {
  throw new Error('Set CRANE_ADMIN_CREDENTIALS to the path of a JSON file with {username,password}.')
}
const credentials = JSON.parse((await readFile(credentialsPath, 'utf8')).replace(/^\uFEFF/, ''))
const adminUrl = process.env.CRANE_ADMIN_URL ?? 'https://hermix.cssso.com/admin/'
const cdpEndpoint = process.env.CRANE_CDP_ENDPOINT ?? 'http://127.0.0.1:9222'

const targets = await fetch(`${cdpEndpoint}/json/list`).then(r => r.json())
const target = targets.find(item => item.type === 'page')
if (!target) throw new Error('No Edge page target available')
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }) })
let nextId = 0
const pending = new Map()
const errors = []
ws.addEventListener('message', event => {
  const data = JSON.parse(event.data)
  if (data.id && pending.has(data.id)) {
    const { resolve, reject } = pending.get(data.id)
    pending.delete(data.id)
    if (data.error) reject(new Error(data.error.message))
    else resolve(data.result)
  }
  if (data.method === 'Runtime.exceptionThrown') errors.push(data.params.exceptionDetails?.text ?? 'exception')
  if (data.method === 'Log.entryAdded' && data.params.entry.level === 'error') errors.push(data.params.entry.text)
  if (data.method === 'Network.loadingFailed') errors.push(data.params.errorText)
})
function call(method, params = {}) {
  const id = ++nextId
  return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })) })
}
const evaluate = async expression => (await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value
await call('Page.enable')
await call('Runtime.enable')
await call('Network.enable')
await call('Page.navigate', { url: adminUrl })
await new Promise(resolve => setTimeout(resolve, 1200))
await evaluate(`document.getElementById('username').value=${JSON.stringify(credentials.username)};document.getElementById('password').value=${JSON.stringify(credentials.password)};document.querySelector('#login button').click();true`)
await new Promise(resolve => setTimeout(resolve, 1800))
await evaluate(`document.querySelector('[data-view="magpie"]').click();true`)
await new Promise(resolve => setTimeout(resolve, 7000))
const result = await evaluate(`(()=>{const f=document.querySelector('#magpie-frame');return {title:document.querySelector('#view-title')?.textContent,frameSrc:f?.src,frameText:f?.contentDocument?.body?.innerText?.slice(0,1200),frameReady:!!f?.contentDocument?.body}})()`)
console.log(JSON.stringify({ result, errors }, null, 2))
const image = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })
const shotPath = resolve('artifacts/crane-admin-console.png')
await mkdir(dirname(shotPath), { recursive: true })
await writeFile(shotPath, Buffer.from(image.data, 'base64'))
ws.close()
