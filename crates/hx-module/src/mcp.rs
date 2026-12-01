//! 宿主对 goose 暴露的**唯一** MCP 端点。
//!
//! 只实现 MCP 的工具面：`initialize` / `tools/list` / `tools/call` / `ping`。
//! 传输（stdio）由调用方负责，这里只做「一行请求 → 一行响应」的纯函数，
//! 便于单测与后续换成 HTTP/命名管道。
//!
//! 工具失败按 MCP 语义返回 `isError: true`，而不是 JSON-RPC error——
//! 让模型看到失败内容，而不是框架层异常。

use std::time::Duration;

use serde_json::{json, Value};

use crate::host::Host;

pub const MCP_PROTOCOL_VERSION: &str = "2024-11-05";

/// 处理一条 MCP 请求。通知（无 id / `notifications/*`）返回 `None`，无需响应。
pub fn handle_line(host: &mut Host, line: &str) -> Option<Value> {
    let request: Value = match serde_json::from_str(line) {
        Ok(value) => value,
        Err(error) => {
            return Some(error_response(
                Value::Null,
                -32700,
                &format!("parse error: {error}"),
            ));
        }
    };
    handle(host, &request)
}

pub fn handle(host: &mut Host, request: &Value) -> Option<Value> {
    let id = request.get("id").cloned();
    let method = request.get("method").and_then(Value::as_str).unwrap_or("");
    let params = request.get("params").cloned().unwrap_or(Value::Null);

    // 通知不需要响应。
    if method.starts_with("notifications/") {
        return None;
    }
    let id = id.filter(|value| !value.is_null())?;

    let result = match method {
        "initialize" => Ok(json!({
            "protocolVersion": MCP_PROTOCOL_VERSION,
            "serverInfo": { "name": "hx-host", "version": "0.1.0" },
            "capabilities": { "tools": { "listChanged": false } }
        })),
        "ping" => Ok(json!({})),
        "tools/list" => {
            // 每次列工具前对齐注册表：新装懒连接、停用摘除、版本变更只重启该模块。
            host.refresh();
            Ok(json!({
            "tools": host.tools().iter().map(|tool| json!({
                "name": tool.name,
                "description": tool.description,
                "inputSchema": if tool.input_schema.is_null() {
                    json!({ "type": "object" })
                } else {
                    tool.input_schema.clone()
                },
            })).collect::<Vec<_>>()
            }))
        }
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let arguments = params.get("arguments").cloned().unwrap_or(json!({}));
            match host.call(name, arguments, Duration::from_secs(60)) {
                Ok(call) => Ok(json!({
                    "content": call.content.iter().map(|c| json!({
                        "type": c.kind,
                        "text": c.text,
                    })).collect::<Vec<_>>(),
                    "isError": call.is_error,
                })),
                Err(error) => Ok(json!({
                    "content": [{ "type": "text", "text": error }],
                    "isError": true,
                })),
            }
        }
        other => Err((-32601, format!("unknown method '{other}'"))),
    };

    Some(match result {
        Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
        Err((code, message)) => error_response(id, code, &message),
    })
}

fn error_response(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}
