//! 宿主 + MCP 端点的端到端测试：用真实子进程模块（hx-echo-module）。

use std::fs;
use std::path::PathBuf;

use hx_module::host::Host;
use hx_module::mcp::handle;
use hx_module::ModuleRegistry;
use serde_json::{json, Value};

fn write_echo_manifest(root: &std::path::Path) {
    let dir = root.join("echo");
    fs::create_dir_all(&dir).unwrap();
    let manifest = json!({
        "id": "echo",
        "name": "回声",
        "version": "0.1.0",
        "kind": "process",
        "entry": {
            "command": env!("CARGO_BIN_EXE_hx-echo-module"),
            "args": []
        },
        "contributes": { "tools": ["echo", "add", "sleep", "boom"] },
        "autostart": true
    });
    fs::write(
        dir.join("module.json"),
        serde_json::to_string_pretty(&manifest).unwrap(),
    )
    .unwrap();
}

fn host_with_echo() -> (tempfile::TempDir, Host, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    write_echo_manifest(tmp.path());
    let registry = ModuleRegistry::scan(tmp.path());
    let mut host = Host::new(registry);
    host.connect_enabled();
    assert!(
        host.errors().is_empty(),
        "connect errors: {:?}",
        host.errors()
    );
    let dir = tmp.path().to_path_buf();
    (tmp, host, dir)
}

fn call(host: &mut Host, request: Value) -> Value {
    handle(host, &request).expect("response")
}

#[test]
fn initialize_and_list_tools() {
    let (_tmp, mut host, _) = host_with_echo();
    let init = call(
        &mut host,
        json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}),
    );
    assert_eq!(init["result"]["protocolVersion"], "2024-11-05");

    let list = call(
        &mut host,
        json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}),
    );
    let names: Vec<&str> = list["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert!(names.contains(&"echo.echo"), "{names:?}");
    assert!(names.contains(&"echo.add"), "{names:?}");
}

#[test]
fn only_declared_tools_are_exposed() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("echo");
    fs::create_dir_all(&dir).unwrap();
    let manifest = json!({
        "id": "echo",
        "name": "回声",
        "version": "0.1.0",
        "kind": "process",
        "entry": {
            "command": env!("CARGO_BIN_EXE_hx-echo-module"),
            "args": []
        },
        "contributes": { "tools": ["echo"] }
    });
    fs::write(
        dir.join("module.json"),
        serde_json::to_string_pretty(&manifest).unwrap(),
    )
    .unwrap();

    let registry = ModuleRegistry::scan(tmp.path());
    let mut host = Host::new(registry);
    host.connect_enabled();
    let names: Vec<&str> = host.tools().iter().map(|tool| tool.name.as_str()).collect();
    assert_eq!(names, vec!["echo.echo"]);
}

#[test]
fn call_tool_through_mcp() {
    let (_tmp, mut host, _) = host_with_echo();
    let response = call(
        &mut host,
        json!({
            "jsonrpc":"2.0","id":3,"method":"tools/call",
            "params": { "name": "echo.echo", "arguments": { "text": "你好" } }
        }),
    );
    assert_eq!(response["result"]["isError"], false);
    assert_eq!(response["result"]["content"][0]["text"], "你好");
}

#[test]
fn unknown_tool_is_error_content_not_crash() {
    let (_tmp, mut host, _) = host_with_echo();
    let response = call(
        &mut host,
        json!({
            "jsonrpc":"2.0","id":4,"method":"tools/call",
            "params": { "name": "echo.nope", "arguments": {} }
        }),
    );
    assert_eq!(response["result"]["isError"], true);
    let text = response["result"]["content"][0]["text"].as_str().unwrap();
    assert!(text.contains("unknown tool"), "{text}");
}

#[test]
fn stopping_module_removes_tools() {
    let (_tmp, mut host, _) = host_with_echo();
    assert!(host.find("echo.echo").is_some());
    host.stop("echo");
    assert!(host.find("echo.echo").is_none());
    let response = call(
        &mut host,
        json!({
            "jsonrpc":"2.0","id":5,"method":"tools/call",
            "params": { "name": "echo.echo", "arguments": { "text": "x" } }
        }),
    );
    assert_eq!(response["result"]["isError"], true);
    assert!(response["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("未运行"));
}

#[test]
fn disabled_module_is_not_exposed() {
    let tmp = tempfile::tempdir().unwrap();
    write_echo_manifest(tmp.path());
    let mut registry = ModuleRegistry::scan(tmp.path());
    registry.set_enabled("echo", false).unwrap();
    let mut host = Host::new(registry);
    host.connect_enabled();
    assert!(host.tools().is_empty());
}

#[test]
fn notifications_get_no_response() {
    let (_tmp, mut host, _) = host_with_echo();
    assert!(handle(
        &mut host,
        &json!({"jsonrpc":"2.0","method":"notifications/initialized"})
    )
    .is_none());
}

#[test]
fn bad_json_reports_parse_error() {
    let (_tmp, mut host, _) = host_with_echo();
    let response = hx_module::mcp::handle_line(&mut host, "{not json").expect("response");
    assert_eq!(response["error"]["code"], -32700);
}
