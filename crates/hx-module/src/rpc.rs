//! 宿主 ↔ 模块进程的 RPC（NDJSON JSON-RPC 2.0，stdio）。
//!
//! 这是模块化的**内部协议**，与 MCP 无关：模块作者只面对这四个方法：
//! `initialize` / `tools/list` / `tools/call` / `shutdown`。
//! 宿主再把启用模块的工具汇总成**一个** MCP 端点暴露给 goose。
//!
//! 设计约束：
//! - 传输是行分隔 JSON，和 ACP/MCP 同形，便于用任何语言实现；
//! - 请求按 id 配对，`recv_timeout` 兜住挂死的模块；
//! - 模块退出时把所有等待中的请求立即失败，不留下永久阻塞的调用方。

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::manifest::Entry;

pub const PROTOCOL_VERSION: u64 = 1;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ToolSpec {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default, rename = "inputSchema")]
    pub input_schema: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ModuleInfo {
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub tools: Vec<ToolSpec>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Content {
    #[serde(rename = "type")]
    pub kind: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CallResult {
    #[serde(default)]
    pub content: Vec<Content>,
    #[serde(default, rename = "isError")]
    pub is_error: bool,
}

impl CallResult {
    pub fn text(&self) -> String {
        self.content
            .iter()
            .map(|c| c.text.as_str())
            .collect::<Vec<_>>()
            .join("\n")
    }
}

type Pending = Arc<Mutex<HashMap<u64, Sender<Result<Value, String>>>>>;

pub struct ModuleClient {
    child: Child,
    stdin: ChildStdin,
    pending: Pending,
    next_id: AtomicU64,
    reader: Option<JoinHandle<()>>,
    default_timeout: Duration,
}

impl ModuleClient {
    pub fn spawn(entry: &Entry) -> Result<Self, String> {
        let mut child = Command::new(&entry.command)
            .args(&entry.args)
            .envs(&entry.env)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .map_err(|e| format!("启动 {}: {e}", entry.command))?;
        let stdin = child.stdin.take().ok_or("stdin 未打开")?;
        let stdout = child.stdout.take().ok_or("stdout 未打开")?;
        let pending: Pending = Arc::new(Mutex::new(HashMap::new()));

        let reader_pending = pending.clone();
        let reader = std::thread::spawn(move || {
            let mut lines = BufReader::new(stdout).lines();
            while let Some(Ok(line)) = lines.next() {
                let line = line.trim();
                if line.is_empty() {
                    continue;
                }
                let Ok(value) = serde_json::from_str::<Value>(line) else {
                    tracing::warn!(line, "module rpc: 非法 JSON 行");
                    continue;
                };
                let Some(id) = value.get("id").and_then(Value::as_u64) else {
                    // 通知（无 id）：M1 只记录，不参与请求配对。
                    tracing::debug!(?value, "module rpc: notification");
                    continue;
                };
                let Some(tx) = reader_pending.lock().unwrap().remove(&id) else {
                    continue;
                };
                if let Some(error) = value.get("error") {
                    let message = error
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("module error")
                        .to_string();
                    let _ = tx.send(Err(message));
                } else {
                    let _ = tx.send(Ok(value.get("result").cloned().unwrap_or(Value::Null)));
                }
            }
            // 进程退出：让所有等待方立即失败，而不是永久阻塞。
            let mut map = reader_pending.lock().unwrap();
            for (_, tx) in map.drain() {
                let _ = tx.send(Err("模块进程已退出".to_string()));
            }
        });

        Ok(Self {
            child,
            stdin,
            pending,
            next_id: AtomicU64::new(0),
            reader: Some(reader),
            default_timeout: Duration::from_secs(10),
        })
    }

    pub fn with_timeout(mut self, timeout: Duration) -> Self {
        self.default_timeout = timeout;
        self
    }

    pub fn pid(&self) -> u32 {
        self.child.id()
    }

    /// 进程是否已退出（不阻塞）。退出即回收子进程句柄并返回 true。
    pub fn has_exited(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(Some(_)))
    }

    fn request(&mut self, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let (tx, rx) = mpsc::channel();
        self.pending.lock().unwrap().insert(id, tx);
        let line = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        })
        .to_string();
        if let Err(error) = self
            .stdin
            .write_all(line.as_bytes())
            .and_then(|_| self.stdin.write_all(b"\n"))
            .and_then(|_| self.stdin.flush())
        {
            self.pending.lock().unwrap().remove(&id);
            return Err(format!("写入模块失败: {error}"));
        }
        match rx.recv_timeout(timeout) {
            Ok(result) => result,
            Err(_) => {
                self.pending.lock().unwrap().remove(&id);
                Err(format!("{method} 超时（{}ms）", timeout.as_millis()))
            }
        }
    }

    /// 握手：返回模块自报的名字/版本与工具清单。
    pub fn initialize(&mut self) -> Result<ModuleInfo, String> {
        let result = self.request(
            "initialize",
            json!({ "protocolVersion": PROTOCOL_VERSION, "client": "hx-host" }),
            self.default_timeout,
        )?;
        serde_json::from_value(result).map_err(|e| format!("initialize 响应不合法: {e}"))
    }

    pub fn list_tools(&mut self) -> Result<Vec<ToolSpec>, String> {
        let result = self.request("tools/list", json!({}), self.default_timeout)?;
        let tools = result.get("tools").cloned().unwrap_or(Value::Array(vec![]));
        serde_json::from_value(tools).map_err(|e| format!("tools/list 响应不合法: {e}"))
    }

    pub fn call_tool(
        &mut self,
        name: &str,
        arguments: Value,
        timeout: Duration,
    ) -> Result<CallResult, String> {
        let result = self.request(
            "tools/call",
            json!({ "name": name, "arguments": arguments }),
            timeout,
        )?;
        serde_json::from_value(result).map_err(|e| format!("tools/call 响应不合法: {e}"))
    }

    pub fn shutdown(&mut self) {
        let _ = self.request("shutdown", json!({}), Duration::from_secs(2));
    }
}

impl Drop for ModuleClient {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn call_result_joins_text() {
        let result = CallResult {
            content: vec![
                Content {
                    kind: "text".into(),
                    text: "a".into(),
                },
                Content {
                    kind: "text".into(),
                    text: "b".into(),
                },
            ],
            is_error: false,
        };
        assert_eq!(result.text(), "a\nb");
    }
}
