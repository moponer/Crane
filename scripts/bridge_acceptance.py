# -*- coding: utf-8 -*-
"""hx-mcp-bridge 四条验收（HANDOFF T3.3）的端到端驱动。

用法：
    python bridge_acceptance.py [--bridge PATH] [--hx-mod PATH] [--work DIR]

流程：
    1) 本地起 HTTP 服务，`hx-mod install-url` 安装 echo 模块（验收②安装）；
    2) 桥 tools/list 出现新工具（验收②工具可用 + refresh 懒连接）；
    3) `hx-mod disable` → 下一次 tools/list 少一项（验收①停用）；
    4) tools/call echo.die 杀进程 → 桥存活、原位重启；窗口期内连续崩溃
       超过上限 → 自动停用（state.json + crash.json）（验收③崩溃）；
    5) 双模块下升级其中一个（install-url 0.2.0 包）→ 只该模块被重启，
       另一个 PID 不变、桥进程不变（验收④热更新）。
"""
import argparse
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import zipfile
from http.server import HTTPServer, SimpleHTTPRequestHandler

PASS = []
FAIL = []


def check(name, ok, detail=''):
    (PASS if ok else FAIL).append(name)
    print(('PASS ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail else ''))


class Bridge:
    """与 hx-mcp-bridge 子进程的 NDJSON 会话。"""

    def __init__(self, bridge_path, modules_dir):
        self.proc = subprocess.Popen(
            [bridge_path, '--modules', modules_dir],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            encoding='utf-8',
        )
        self.next_id = 0

    def request(self, method, params=None):
        self.next_id += 1
        rid = self.next_id
        line = json.dumps({'jsonrpc': '2.0', 'id': rid, 'method': method,
                           'params': params or {}})
        self.proc.stdin.write(line + '\n')
        self.proc.stdin.flush()
        deadline = time.time() + 30
        while time.time() < deadline:
            resp = json.loads(self.proc.stdout.readline())
            if resp.get('id') == rid:
                return resp.get('result', resp.get('error'))
        raise TimeoutError(method)

    def tools(self):
        result = self.request('tools/list')
        return [t['name'] for t in result.get('tools', [])]

    def call(self, name):
        return self.request('tools/call', {'name': name, 'arguments': {}})

    def close(self):
        try:
            self.proc.stdin.close()
        except Exception:
            pass
        try:
            self.proc.wait(timeout=10)
        except Exception:
            self.proc.kill()


def hx_mod(hx_mod_path, modules_dir, *args):
    out = subprocess.run([hx_mod_path, modules_dir, *args],
                         capture_output=True, text=True, encoding='utf-8')
    return out.returncode == 0, (out.stdout + out.stderr).strip()


def echo_processes():
    out = subprocess.run(['tasklist', '/FI', 'IMAGENAME eq hx-echo-module.exe', '/FO', 'CSV', '/NH'],
                         capture_output=True, text=True)
    pids = []
    for line in out.stdout.splitlines():
        if 'hx-echo-module.exe' in line:
            parts = [p.strip('"') for p in line.split('","')]
            if len(parts) > 1:
                pids.append(parts[1])
    return set(pids)


def make_echo_package(target_zip, echo_exe, module_id, version):
    """打包一个 hx-module 格式的模块 zip（清单 + 实现 exe，绝对路径入口）。"""
    manifest = {
        'id': module_id,
        'name': module_id,
        'version': version,
        'kind': 'process',
        'entry': {'command': echo_exe, 'args': []},
        'contributes': {'tools': ['echo', 'add', 'sleep', 'boom', 'die']},
        'autostart': True,
    }
    with zipfile.ZipFile(target_zip, 'w', zipfile.ZIP_DEFLATED) as zf:
        zf.writestr('module.json', json.dumps(manifest, ensure_ascii=False))
        zf.write(echo_exe, 'hx-echo-module.exe')


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def serve_once(work, filename):
    """起一个临时 HTTP 服务返回 (url, shutdown_fn)。"""
    server = HTTPServer(('127.0.0.1', 0), QuietHandler)

    def run():
        os.chdir(work)
        server.serve_forever()

    t = threading.Thread(target=run, daemon=True)
    t.start()
    port = server.server_address[1]

    def shutdown():
        server.shutdown()
        t.join(timeout=5)

    return f'http://127.0.0.1:{port}/{filename}', shutdown


def main():
    parser = argparse.ArgumentParser()
    default_target = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'target', 'release'))
    parser.add_argument('--bridge', default=os.path.join(default_target, 'hx-mcp-bridge.exe'))
    parser.add_argument('--hx-mod', default=os.path.join(default_target, 'hx-mod.exe'))
    parser.add_argument('--echo-exe', default=os.path.join(default_target, 'hx-echo-module.exe'))
    parser.add_argument('--work', default=None)
    args = parser.parse_args()

    work = args.work or tempfile.mkdtemp(prefix='hx-acceptance-')
    modules_dir = os.path.join(work, 'modules')
    os.makedirs(modules_dir, exist_ok=True)
    echo_exe = os.path.abspath(args.echo_exe)
    assert os.path.exists(echo_exe), f'echo 模块 exe 不存在: {echo_exe}'

    # ── 验收②：安装（URL 来源，走完整下载→校验→换位→记账管线） ──
    pkg = os.path.join(work, 'crane-echo-0.1.0.zip')
    make_echo_package(pkg, echo_exe, 'echo', '0.1.0')
    url, stop_server = serve_once(work, 'crane-echo-0.1.0.zip')
    ok, output = hx_mod(args.hx_mod, modules_dir, 'install-url', url)
    stop_server()
    check('② install-url 安装成功', ok, output)
    ledger = json.load(open(os.path.join(modules_dir, 'installed.json'), encoding='utf-8'))
    check('② 安装台账写入 installed.json', 'echo' in ledger.get('modules', {}))

    # ── 验收②：桥懒连接新装模块，工具可用 ──
    bridge = Bridge(os.path.abspath(args.bridge), modules_dir)
    bridge_pid = bridge.proc.pid
    init = bridge.request('initialize')
    check('桥 initialize 返回 hx-host', init.get('serverInfo', {}).get('name') == 'hx-host')
    tools = bridge.tools()
    check('② 下一次 tools/list 出现新装模块工具', 'echo.echo' in tools, str(tools))
    call = bridge.call('echo.add')
    text = (call.get('content') or [{}])[0].get('text', '')
    # add 无参数默认 0+0=0
    check('② 工具调用返回正常（isError=false）', call.get('isError') is False and text == '0', call)

    # ── 验收①：停用 → 下一次 tools/list 少一项 ──
    ok, output = hx_mod(args.hx_mod, modules_dir, 'disable', 'echo')
    check('① hx-mod disable 成功', ok, output)
    tools = bridge.tools()
    check('① 下一次 tools/list 少一项（同一桥进程内生效）', 'echo.echo' not in tools, str(tools))
    ok, _ = hx_mod(args.hx_mod, modules_dir, 'enable', 'echo')
    tools = bridge.tools()
    check('① 重新启用 → 工具回来', 'echo.echo' in tools, str(tools))

    # ── 验收③：杀模块进程 → 桥存活、有限重启；连续崩溃 → 自动停用并留痕 ──
    r = bridge.call('echo.die')
    check('③ die 调用返回进程退出错误', r.get('isError') is True, json.dumps(r, ensure_ascii=False)[:80])
    r = bridge.call('echo.add')
    check('③ 宿主原位重启后工具照常（桥未断）',
          r.get('isError') is False and bridge.proc.pid == bridge_pid, '')
    state = json.load(open(os.path.join(modules_dir, 'state.json'), encoding='utf-8'))
    enabled_now = state.get('enabled', {}).get('echo')
    check('③ 单次死亡未触发停用', enabled_now in (None, True), json.dumps(state))

    disabled_at = None
    for _ in range(12):
        r = bridge.call('echo.die')
        text = (r.get('content') or [{}])[0].get('text', '')
        if '已自动停用' in text or '未运行' in text:
            disabled_at = text
            break
        time.sleep(0.2)
    check('③ 窗口期内连续崩溃 → 返回「已自动停用」',
          disabled_at is not None and '已自动停用' in disabled_at, disabled_at or '')
    state = json.load(open(os.path.join(modules_dir, 'state.json'), encoding='utf-8'))
    check('③ state.json 已停用该模块', state.get('enabled', {}).get('echo') is False, json.dumps(state))
    crash = json.load(open(os.path.join(modules_dir, 'crash.json'), encoding='utf-8'))
    check('③ crash.json 留痕（模块页据此提示）', 'echo' in crash, json.dumps(crash))
    check('③ 桥进程全程存活（应用未被模块崩溃拖垮）',
          bridge.proc.pid == bridge_pid and bridge.proc.poll() is None)

    # ── 验收④：双模块下升级其中一个 → 只重启该模块，其余 PID 不变 ──
    bridge.close()
    # ③ 把 echo 自动停用了；④ 需要它重新在线（也顺带验证停用状态可恢复）
    ok, output = hx_mod(args.hx_mod, modules_dir, 'enable', 'echo')
    check('④ 重新启用 echo（CrashLoop 停用可恢复）', ok, output)
    pkg_b = os.path.join(work, 'crane-echob-0.1.0.zip')
    make_echo_package(pkg_b, echo_exe, 'echob', '0.1.0')
    url_b, stop_b = serve_once(work, 'crane-echob-0.1.0.zip')
    ok, output = hx_mod(args.hx_mod, modules_dir, 'install-url', url_b)
    stop_b()
    check('④ 安装第二个模块 echob', ok, output)

    bridge = Bridge(os.path.abspath(args.bridge), modules_dir)
    bridge_pid = bridge.proc.pid
    bridge.tools()
    time.sleep(0.3)
    pids_before = echo_processes()
    check('④ 双模块并存（两个 echo 进程）', len(pids_before) >= 2, str(pids_before))

    pkg_a2 = os.path.join(work, 'crane-echo-0.2.0.zip')
    make_echo_package(pkg_a2, echo_exe, 'echo', '0.2.0')
    url_a2, stop_a2 = serve_once(work, 'crane-echo-0.2.0.zip')
    ok, output = hx_mod(args.hx_mod, modules_dir, 'install-url', url_a2)
    stop_a2()
    check('④ install-url 覆盖升级 echo 到 0.2.0', ok, output)

    bridge.tools()  # 触发 refresh：echo 版本变更 → 只重启它
    time.sleep(0.5)
    pids_after = echo_processes()
    tools = bridge.tools()
    check('④ 升级后两模块工具都在', 'echo.echo' in tools and 'echob.echo' in tools, str(tools))
    survivor = pids_before & pids_after
    check('④ 另一模块（echob）PID 不变（未被牵连重启）', len(survivor) >= 1,
          f'before={sorted(pids_before)} after={sorted(pids_after)}')
    check('④ 桥进程未变（会话不断）', bridge.proc.pid == bridge_pid and bridge.proc.poll() is None)

    bridge.close()
    print()
    print(f'==== {len(PASS)} passed, {len(FAIL)} failed ====')
    if FAIL:
        print('FAILED:', ', '.join(FAIL))
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
