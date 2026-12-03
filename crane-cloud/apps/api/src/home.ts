import type { FastifyInstance } from 'fastify'

/**
 * Crane Cloud 落地页。
 *
 * 设计约束：
 * - **不把 token 放进 localStorage**。登录靠 Better Auth 签发的 HttpOnly Cookie，
 *   请求走 `credentials:'same-origin'`。这样即使页面有 XSS 也偷不到凭据。
 * - 所有来自服务端的数据一律经 `esc()` 转义后再拼 HTML。
 * - 不使用内联事件属性，避免与 CSP 冲突。
 */
export const cloudHomePage = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#f6f5f2">
<title>Crane Cloud</title>
<style>
:root{font-family:Inter,system-ui,"Microsoft YaHei",sans-serif;color:#202124;background:#f6f5f2}
*{box-sizing:border-box}
body{max-width:960px;margin:0 auto;padding:32px 18px 60px}
h1{font-size:28px;margin:0 0 8px}h2{font-size:18px;margin:0 0 14px}
.muted{color:#666;font-size:13px;line-height:1.6}
.top{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;margin-bottom:24px}
button,.button{border:0;border-radius:7px;background:#2383e2;color:#fff;padding:9px 14px;cursor:pointer;text-decoration:none;display:inline-block;font:inherit}
button.secondary,.button.secondary{background:#e7e4df;color:#202124}
button:disabled{opacity:.5;cursor:default}
section{background:#fff;border:1px solid #e5e2dc;border-radius:12px;padding:20px;margin:14px 0}
label{display:block;font-size:13px;margin:10px 0 4px}
input{width:100%;padding:10px;border:1px solid #d9d5cf;border-radius:7px;font:inherit}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px}
.card{border:1px solid #e7e4df;border-radius:9px;padding:14px}
.card h3{margin:0 0 8px;font-size:15px}
.badge{display:inline-block;font-size:11px;padding:3px 8px;border-radius:10px;background:#eef5ed;color:#0f7b6c}
.badge.off{background:#eee;color:#666}
table{width:100%;border-collapse:collapse;font-size:13px}
td,th{text-align:left;padding:7px;border-bottom:1px solid #eee}
code{word-break:break-all;font-size:12px}
#error{color:#b42318;white-space:pre-wrap}
.hidden{display:none!important}
.actions{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.meter{height:6px;background:#eee;border-radius:3px;overflow:hidden;margin-top:6px}
.meter>span{display:block;height:100%;background:#2383e2}
</style></head><body>
<div class="top"><div><h1>Crane Cloud</h1>
<div class="muted">账号、模型、桌面设备与远程工作流入口。</div></div>
<div class="actions"><a class="button secondary" href="/admin/">管理后台</a></div></div>
<div id="error" role="alert"></div>

<section id="login"><h2>登录 Crane 账号</h2>
<p class="muted">首次使用会自动创建账号。登录凭据只提交到 Crane Cloud，不发送给 Magpie。</p>
<form id="login-form">
<label for="email">邮箱</label><input id="email" type="email" required autocomplete="username">
<label for="password">密码</label><input id="password" type="password" required autocomplete="current-password" minlength="8">
<div class="actions" style="margin-top:16px"><button type="submit" id="login-button">登录 / 注册</button>
<span class="muted">密码至少 8 位，需含字母和数字。</span></div>
</form></section>

<div id="app" class="hidden">
<section><div class="actions" style="justify-content:space-between"><h2 id="welcome">设备</h2>
<button class="secondary" id="logout">退出</button></div>
<p class="muted">同一账号下的桌面端会自动出现在这里，不需要逐台扫码。</p>
<div class="grid" id="devices"></div></section>

<section><h2>余额与额度</h2><div id="wallet"></div></section>

<section><h2>模型</h2><div id="models"></div></section>

<section><h2>最近用量</h2><div id="usage"></div></section>

<section><h2>接入 Crane</h2>
<p class="muted">桌面 OpenAI-compatible provider：</p>
<code>Base URL: https://hermix.cssso.com/v1<br>API Key: 用本页登录的同一个账号，在桌面端登录后自动获取</code>
</section>
</div>

<script>
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num=n=>Number(n??0).toLocaleString();
const yuan=micros=>'¥'+(Number(micros??0)/1000000).toFixed(2);

/** 统一请求：靠 Cookie 认证，不读也不写 localStorage。 */
async function api(path,options={}){
  const r=await fetch(path,{...options,credentials:'same-origin',
    headers:{...(options.headers||{}),...(options.body?{'content-type':'application/json'}:{})}});
  if(r.status===401){showLogin();throw new Error('登录已过期，请重新登录。')}
  const text=await r.text();
  if(!r.ok)throw new Error(path+' HTTP '+r.status+' '+text);
  return text?JSON.parse(text):{};
}

function showLogin(){$('login').classList.remove('hidden');$('app').classList.add('hidden')}
function showApp(){$('login').classList.add('hidden');$('app').classList.remove('hidden')}
function setError(message){$('error').textContent=message||''}

function renderDevices(items){
  $('devices').innerHTML=items.length?items.map(d=>
    '<div class="card"><h3>'+esc(d.name)+'</h3>'+
    '<p class="muted">'+esc(d.platform)+' · '+esc(d.clientVersion||'—')+'</p>'+
    '<span class="badge '+(d.online?'':'off')+'">'+(d.online?'在线':'离线')+'</span></div>').join('')
    :'<p class="muted">还没有桌面 Host。在桌面端登录账号并启用 Remote Host 后会自动出现。</p>';
}

function renderWallet(wallet){
  const quota=wallet.freeQuota||{dailyTokens:0,usedTokens:0,remainingTokens:0};
  const used=Number(quota.usedTokens||0);
  const daily=Number(quota.dailyTokens||0);
  const percent=daily>0?Math.min(100,Math.round(used/daily*100)):0;
  $('wallet').innerHTML=
    '<div class="grid">'+
    '<div class="card"><h3>可用余额</h3><p class="muted">'+yuan(wallet.availableMicros)+'</p></div>'+
    '<div class="card"><h3>今日免费额度</h3><p class="muted">'+num(used)+' / '+num(daily)+' tokens</p>'+
    '<div class="meter"><span style="width:'+percent+'%"></span></div></div>'+
    '<div class="card"><h3>冻结中</h3><p class="muted">'+yuan(wallet.frozenMicros)+'</p></div>'+
    '</div>';
}

function renderModels(models){
  const items=models.items||[];
  $('models').innerHTML=items.length
    ?'<table><thead><tr><th>模型</th><th>公共 ID</th><th>类型</th><th>可用</th></tr></thead><tbody>'+
      items.map(m=>'<tr><td>'+esc(m.name)+(m.id===models.defaultModelId?' <span class="badge">默认</span>':'')+'</td>'+
      '<td><code>'+esc(m.id)+'</code></td><td>'+(m.free?'免费':'付费')+'</td>'+
      '<td>'+(m.available?'<span class="badge">可用</span>':'<span class="badge off">不可用</span>')+'</td></tr>').join('')+
      '</tbody></table>'
    :'<p class="muted">暂无可用模型。</p>';
}

function renderUsage(items){
  $('usage').innerHTML=items.length
    ?'<table><thead><tr><th>模型</th><th>状态</th><th>Tokens</th><th>成本</th><th>时间</th></tr></thead><tbody>'+
      items.map(x=>'<tr><td><code>'+esc(x.model_id)+'</code></td><td>'+esc(x.status)+'</td>'+
      '<td>'+num(x.total_tokens)+'</td><td>'+yuan(x.cost_micros)+'</td>'+
      '<td>'+esc(new Date(Number(x.created_at)).toLocaleString())+'</td></tr>').join('')+
      '</tbody></table>'
    :'<p class="muted">暂无用量记录。</p>';
}

async function load(){
  try{
    const session=await api('/api/auth/get-session');
    if(!session||!session.user){showLogin();return}
    showApp();
    $('welcome').textContent=session.user.name||session.user.email||'我的账号';
    // 各区块独立降级：一个接口挂了不影响其它区块。
    const results=await Promise.allSettled([
      api('/api/v1/account/devices'),
      api('/api/v1/account/wallet'),
      api('/v1/config/models'),
      api('/v1/config/models/usage'),
    ]);
    const [devices,wallet,models,usage]=results;
    if(devices.status==='fulfilled')renderDevices(devices.value.items||[]);
    else $('devices').innerHTML='<p class="muted">设备列表加载失败。</p>';
    if(wallet.status==='fulfilled')renderWallet(wallet.value);
    else $('wallet').innerHTML='<p class="muted">余额加载失败。</p>';
    if(models.status==='fulfilled')renderModels(models.value);
    else $('models').innerHTML='<p class="muted">模型目录加载失败。</p>';
    if(usage.status==='fulfilled')renderUsage(usage.value.items||[]);
    else $('usage').innerHTML='<p class="muted">用量加载失败。</p>';
    setError('');
  }catch(e){setError(e.message)}
}

$('login-form').addEventListener('submit',async e=>{
  e.preventDefault();setError('');
  const email=$('email').value.trim();
  const password=$('password').value;
  const button=$('login-button');
  button.disabled=true;
  try{
    const signIn=await fetch('/api/auth/sign-in/email',{method:'POST',credentials:'same-origin',
      headers:{'content-type':'application/json'},
      body:JSON.stringify({email,password})});
    if(!signIn.ok){
      // 登录即注册：401 时尝试注册，已存在则保留原始错误。
      const signUp=await fetch('/api/auth/sign-up/email',{method:'POST',credentials:'same-origin',
        headers:{'content-type':'application/json'},
        body:JSON.stringify({email,password,name:email})});
      if(!signUp.ok){
        const data=await signIn.json().catch(()=>({}));
        throw new Error(data.message||data.code||'邮箱或密码不正确');
      }
    }
    await load();
  }catch(e){setError(e.message)}
  finally{button.disabled=false}
});

$('logout').addEventListener('click',async()=>{
  try{await fetch('/api/auth/sign-out',{method:'POST',credentials:'same-origin'})}catch{}
  showLogin();
});

load();
</script></body></html>`

export function registerHomeRoute(app: FastifyInstance): void {
  app.get('/', async (_request, reply) =>
    reply
      .type('text/html; charset=utf-8')
      .header('cache-control', 'no-store')
      .send(cloudHomePage))
}
