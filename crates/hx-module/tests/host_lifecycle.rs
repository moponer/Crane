//! 宿主生命周期（M1.5）端到端：refresh 对齐 / 停用摘除 / 崩溃有限重启 + 自动停用 / 版本变更只重启该模块。

use std::fs;
use std::path::Path;

use hx_module::host::Host;
use hx_module::mcp::handle;
use hx_module::ModuleRegistry;
use serde_json::{json, Value};

fn write_manifest(root: &Path, id: &str, version: &str) {
    let dir = root.join(id);
    fs::create_dir_all(&dir).unwrap();
    let manifest = json!({
        "id": id,
        "name": id,
        "version": version,
        "kind": "process",
        "entry": { "command": env!("CARGO_BIN_EXE_hx-echo-module"), "args": [] },
        "contributes": { "tools": ["echo", "add", "sleep", "boom", "die"] },
        "autostart": true
    });
    fs::write(
        dir.join("module.json"),
        serde_json::to_string_pretty(&manifest).unwrap(),
    )
    .unwrap();
}

fn tools_list(host: &mut Host, id: u64) -> Vec<String> {
    let response = handle(
        host,
        &json!({"jsonrpc":"2.0","id":id,"method":"tools/list","params":{}}),
    )
    .expect("response");
    response["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str().map(str::to_string))
        .collect()
}

fn call_tool(host: &mut Host, id: u64, name: &str) -> Value {
    handle(
        host,
        &json!({
            "jsonrpc":"2.0","id":id,"method":"tools/call",
            "params": { "name": name, "arguments": {} }
        }),
    )
    .expect("response")
}

#[test]
fn refresh_lazy_connects_new_module_and_removal_drops_it() {
    let tmp = tempfile::tempdir().unwrap();
    let registry = ModuleRegistry::scan(tmp.path());
    let mut host = Host::new(registry);
    host.connect_enabled();
    assert!(tools_list(&mut host, 1).is_empty());

    // 新装一个模块（模拟安装落盘）→ 下一次 tools/list 就该有它
    write_manifest(tmp.path(), "late", "0.1.0");
    let names = tools_list(&mut host, 2);
    assert!(names.contains(&"late.echo".to_string()), "{names:?}");

    // 卸载（目录删除）→ 下一次 tools/list 摘除
    fs::remove_dir_all(tmp.path().join("late")).unwrap();
    assert!(tools_list(&mut host, 3).is_empty());
}

#[test]
fn disable_between_lists_hides_tools() {
    let tmp = tempfile::tempdir().unwrap();
    write_manifest(tmp.path(), "echo", "0.1.0");
    let registry = ModuleRegistry::scan(tmp.path());
    let mut host = Host::new(registry);
    host.connect_enabled();
    assert!(tools_list(&mut host, 1).contains(&"echo.echo".to_string()));

    // 外部（hx-mod / 模块页）改 state.json → 停用
    let mut registry2 = ModuleRegistry::scan(tmp.path());
    registry2.set_enabled("echo", false).unwrap();
    assert!(!tools_list(&mut host, 2).contains(&"echo.echo".to_string()));

    // 重新启用 → 回来
    let mut registry3 = ModuleRegistry::scan(tmp.path());
    registry3.set_enabled("echo", true).unwrap();
    assert!(tools_list(&mut host, 3).contains(&"echo.echo".to_string()));
}

#[test]
fn crash_restarts_then_auto_disables() {
    let tmp = tempfile::tempdir().unwrap();
    write_manifest(tmp.path(), "echo", "0.1.0");
    let registry = ModuleRegistry::scan(tmp.path());
    let mut host = Host::new(registry);
    host.connect_enabled();

    // die #1：调用本身报「进程已退出」，宿主随后原位重启
    let r1 = call_tool(&mut host, 1, "echo.die");
    assert_eq!(r1["result"]["isError"], true, "{}", r1);
    let r2 = call_tool(&mut host, 2, "echo.echo");
    assert_eq!(r2["result"]["isError"], false, "重启后调用应成功: {}", r2);
    assert!(
        ModuleRegistry::scan(tmp.path()).is_enabled("echo"),
        "单次死亡不应停用"
    );

    // 窗口期内连续 die 超过上限 → CrashLoop 自动停用
    let mut last = Value::Null;
    for id in 3..10 {
        last = call_tool(&mut host, id, "echo.die");
        if last["result"]["content"][0]["text"]
            .as_str()
            .unwrap_or("")
            .contains("已自动停用")
        {
            break;
        }
    }
    let text = last["result"]["content"][0]["text"].as_str().unwrap_or("");
    assert!(
        text.contains("已自动停用"),
        "应在窗口期内触发自动停用: {} state={}",
        last,
        fs::read_to_string(tmp.path().join("state.json")).unwrap_or_default()
    );
    assert!(
        !ModuleRegistry::scan(tmp.path()).is_enabled("echo"),
        "CrashLoop 后应写入 state.json 停用 (state={})",
        fs::read_to_string(tmp.path().join("state.json")).unwrap_or_default()
    );
    let marker = fs::read_to_string(tmp.path().join("crash.json")).unwrap();
    assert!(marker.contains("echo"), "crash.json 缺少留痕: {marker}");
    // 再列工具：不再暴露已停用模块
    assert!(!tools_list(&mut host, 99).contains(&"echo.echo".to_string()));
}

#[test]
fn version_bump_restarts_only_that_module() {
    let tmp = tempfile::tempdir().unwrap();
    write_manifest(tmp.path(), "alpha", "0.1.0");
    write_manifest(tmp.path(), "bravo", "0.1.0");
    let registry = ModuleRegistry::scan(tmp.path());
    let mut host = Host::new(registry);
    host.connect_enabled();

    let list = tools_list(&mut host, 1);
    assert!(
        list.contains(&"alpha.echo".to_string()) && list.contains(&"bravo.echo".to_string()),
        "初始: {list:?} errors={:?}",
        host.errors()
    );

    // a 升级（改清单版本，模拟替换二进制后的新包）
    write_manifest(tmp.path(), "alpha", "0.2.0");
    let _ = tools_list(&mut host, 2); // refresh 在这里发生

    // 两个模块都还在（b 未被动过，a 已被重启）
    let list = tools_list(&mut host, 3);
    assert!(
        list.contains(&"alpha.echo".to_string()) && list.contains(&"bravo.echo".to_string()),
        "升级后: {list:?} errors={:?} state={}",
        host.errors(),
        fs::read_to_string(tmp.path().join("state.json")).unwrap_or_default()
    );
    // b 的调用照常（会话不断）
    let response = call_tool(&mut host, 4, "bravo.add");
    // b.add 需要 arguments，这里只验证桥未断（非「未运行」错误）
    let text = response["result"]["content"][0]["text"]
        .as_str()
        .unwrap_or("");
    assert!(!text.contains("未运行"), "{response}");
}
