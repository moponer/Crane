import { readFile, writeFile } from 'node:fs/promises'

const credentials = JSON.parse((await readFile('F:/spiker/ops-mcp/.local/crane-admin.credentials.json', 'utf8')).replace(/^\uFEFF/, ''))
const targets = await fetch('http://127.0.0.1:9222/json/list').then(r => r.json())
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
await call('Page.navigate', { url: 'https://hermix.cssso.com/admin/' })
await new Promise(resolve => setTimeout(resolve, 1200))
await evaluate(`document.getElementById('username').value=${JSON.stringify(credentials.username)};document.getElementById('password').value=${JSON.stringify(credentials.password)};document.querySelector('#login button').click();true`)
await new Promise(resolve => setTimeout(resolve, 1800))
await evaluate(`document.querySelector('[data-view="magpie"]').click();true`)
await new Promise(resolve => setTimeout(resolve, 7000))
const result = await evaluate(`(()=>{const f=document.querySelector('#magpie-frame');return {title:document.querySelector('#view-title')?.textContent,frameSrc:f?.src,frameText:f?.contentDocument?.body?.innerText?.slice(0,1200),frameReady:!!f?.contentDocument?.body}})()`)
console.log(JSON.stringify({ result, errors }, null, 2))
const image = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })
await writeFile('artifacts/crane-admin-console.png', Buffer.from(image.data, 'base64'))
ws.close()
