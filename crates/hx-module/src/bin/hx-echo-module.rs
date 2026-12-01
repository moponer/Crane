//! 演示模块：实现宿主 RPC 的最小进程模块（echo / add / sleep / boom）。
//!
//! 它证明了「模块 = 独立进程 + 行分隔 JSON-RPC」，与 MCP 无关；
//! 集成测试用它验证 initialize / tools/list / tools/call / 超时 / 未知方法。

use std::io::{BufRead, BufReader, Write};
use std::time::Duration;

use serde_json::{json, Value};

fn main() {
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();
    let mut lines = BufReader::new(stdin.lock()).lines();

    while let Some(Ok(line)) = lines.next() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(request) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let id = request.get("id").cloned().unwrap_or(Value::Null);
        let method = request.get("method").and_then(Value::as_str).unwrap_or("");
        let params = request.get("params").cloned().unwrap_or(Value::Null);

        let reply = match method {
            "initialize" => json!({
                "name": "echo",
                "version": "0.1.0",
                "tools": tools(),
            }),
            "tools/list" => json!({ "tools": tools() }),
            "tools/call" => {
                let name = params.get("name").and_then(Value::as_str).unwrap_or("");
                let arguments = params.get("arguments").cloned().unwrap_or(Value::Null);
                match call(name, &arguments) {
                    Ok(text) => json!({
                        "content": [{ "type": "text", "text": text }],
                        "isError": false,
                    }),
                    Err(message) => {
                        let response = json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "error": { "code": -32602, "message": message },
                        });
                        write_line(&mut stdout, &response);
                        continue;
                    }
                }
            }
            "shutdown" => {
                write_line(
                    &mut stdout,
                    &json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
                );
                return;
            }
            other => {
                let response = json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": { "code": -32601, "message": format!("unknown method '{other}'") },
                });
                write_line(&mut stdout, &response);
                continue;
            }
        };
        write_line(
            &mut stdout,
            &json!({ "jsonrpc": "2.0", "id": id, "result": reply }),
        );
    }
}

fn tools() -> Value {
    json!([
        {
            "name": "echo",
            "description": "原样返回 text",
            "inputSchema": { "type": "object", "properties": { "text": { "type": "string" } } }
        },
        {
            "name": "add",
            "description": "a + b",
            "inputSchema": { "type": "object", "properties": { "a": { "type": "number" }, "b": { "type": "number" } } }
        },
        {
            "name": "sleep",
            "description": "睡 ms 毫秒后返回",
            "inputSchema": { "type": "object", "properties": { "ms": { "type": "integer" } } }
        },
        {
            "name": "boom",
            "description": "总是返回错误（测试错误路径）",
            "inputSchema": { "type": "object" }
        },
        {
            "name": "die",
            "description": "立即退出进程（测试宿主崩溃重启路径）",
            "inputSchema": { "type": "object" }
        }
    ])
}

fn call(name: &str, arguments: &Value) -> Result<String, String> {
    match name {
        "echo" => Ok(arguments
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()),
        "add" => {
            let a = arguments.get("a").and_then(Value::as_f64).unwrap_or(0.0);
            let b = arguments.get("b").and_then(Value::as_f64).unwrap_or(0.0);
            Ok(format!("{}", a + b))
        }
        "sleep" => {
            let ms = arguments.get("ms").and_then(Value::as_u64).unwrap_or(0);
            std::thread::sleep(Duration::from_millis(ms));
            Ok(format!("slept {ms}ms"))
        }
        "boom" => Err("boom: intentional failure".to_string()),
        "die" => std::process::exit(1),
        other => Err(format!("unknown tool '{other}'")),
    }
}

fn write_line(stdout: &mut std::io::Stdout, value: &Value) {
    let _ = stdout.write_all(value.to_string().as_bytes());
    let _ = stdout.write_all(b"\n");
    let _ = stdout.flush();
}
