//! 宿主 RPC 与真实子进程模块的端到端测试。

use std::collections::BTreeMap;
use std::time::Duration;

use hx_module::manifest::Entry;
use hx_module::rpc::ModuleClient;
use serde_json::json;

fn client() -> ModuleClient {
    let entry = Entry {
        command: env!("CARGO_BIN_EXE_hx-echo-module").to_string(),
        args: vec![],
        env: BTreeMap::new(),
    };
    ModuleClient::spawn(&entry).expect("spawn echo module")
}

#[test]
fn initialize_lists_tools_and_calls_them() {
    let mut client = client();
    let info = client.initialize().expect("initialize");
    assert_eq!(info.name, "echo");
    assert_eq!(info.version, "0.1.0");
    assert!(info.tools.iter().any(|t| t.name == "echo"));

    let tools = client.list_tools().expect("tools/list");
    assert_eq!(tools.len(), 5);

    let result = client
        .call_tool(
            "echo",
            json!({ "text": "你好，模块" }),
            Duration::from_secs(2),
        )
        .expect("tools/call echo");
    assert!(!result.is_error);
    assert_eq!(result.text(), "你好，模块");

    let sum = client
        .call_tool("add", json!({ "a": 2, "b": 3 }), Duration::from_secs(2))
        .expect("tools/call add");
    assert_eq!(sum.text(), "5");
}

#[test]
fn module_error_surfaces_as_err() {
    let mut client = client();
    client.initialize().unwrap();
    let error = client
        .call_tool("boom", json!({}), Duration::from_secs(2))
        .unwrap_err()
        .to_string();
    assert!(error.contains("boom"), "{error}");
}

#[test]
fn unknown_method_is_reported() {
    let mut client = client();
    client.initialize().unwrap();
    // 直接走私有 request 不现实；用未知工具名触发错误路径。
    let error = client
        .call_tool("nope", json!({}), Duration::from_secs(2))
        .unwrap_err()
        .to_string();
    assert!(error.contains("unknown tool"), "{error}");
}

#[test]
fn slow_tool_times_out_without_hanging() {
    let mut client = client();
    client.initialize().unwrap();
    let error = client
        .call_tool("sleep", json!({ "ms": 800 }), Duration::from_millis(80))
        .unwrap_err()
        .to_string();
    assert!(error.contains("超时"), "{error}");
    // 超时后仍可继续调用（连接未坏）。
    let result = client
        .call_tool(
            "echo",
            json!({ "text": "still alive" }),
            Duration::from_secs(2),
        )
        .expect("call after timeout");
    assert_eq!(result.text(), "still alive");
}

#[test]
fn shutdown_exits_module() {
    let mut client = client();
    client.initialize().unwrap();
    client.shutdown();
    // 进程退出后请求应失败，而不是永久阻塞。
    let error = client
        .call_tool("echo", json!({ "text": "x" }), Duration::from_millis(300))
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("退出") || error.contains("超时") || error.contains("写入"),
        "{error}"
    );
}
