//! ACP（Agent Client Protocol）客户端骨架。
//!
//! 形态照抄 goose 官方文档（`goose acp` 走 stdio，NDJSON 承载 JSON-RPC）：
//! 我们的应用起一个 `goose acp` 子进程，向它发 `initialize` / `session/new` /
//! `session/prompt`，从 `session/update` 通知里拿流式文本与工具事件。
//!
//! 这一版只做**传输层**：请求/响应按 id 配对、通知按通道分发、权限请求
//! 带 id 广播给 UI（`subscribe_server_requests`）并由调用方回传结果；
//! 没有订阅方或 10 分钟内未回传时自动取消。
//!
//! 设计边界：
//! - 不发明协议字段。字段名以 ACP v1 参考为准：
//!   https://agentclientprotocol.com/protocol/v1/overview
//! - 一个客户端实例对应一个 goose 进程；进程生命周期由调用方持有。
//! - stderr 不解析，原样转发给日志（goose 用它输出诊断）。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{broadcast, oneshot, Mutex};
use tokio::task::JoinHandle;

/// 底座版本（与 `goose.lock.json` 保持一致）。
pub const GOOSE_VERSION: &str = "1.61.1";

/// 请求的默认超时：goose 挂死时调用方不会永久等待。
pub const DEFAULT_REQUEST_TIMEOUT: Duration = Duration::from_secs(120);

/// 找 goose 可执行文件：`GOOSE_BIN` → 仓库/安装包内的 `vendor/goose/<ver>/` → PATH。
///
/// 产品化必须有 vendored 路径：用户机器上不该要求先装 goose CLI。
pub fn resolve_goose_bin() -> String {
    if let Ok(bin) = std::env::var("GOOSE_BIN") {
        let trimmed = bin.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    if let Some(path) = vendored_goose_bin() {
        return path.to_string_lossy().into_owned();
    }
    if cfg!(windows) {
        "goose-acp.exe".to_string()
    } else {
        "goose-acp".to_string()
    }
}

pub fn vendored_goose_bin() -> Option<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        let mut dir = exe.parent().map(Path::to_path_buf);
        while let Some(mut current) = dir {
            roots.push(current.clone());
            if !current.pop() {
                break;
            }
            dir = Some(current);
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        roots.push(cwd);
    }
    roots
        .into_iter()
        .find_map(|root| find_vendored_in(&root, GOOSE_VERSION))
}

fn find_vendored_in(root: &Path, version: &str) -> Option<PathBuf> {
    let name = if cfg!(windows) {
        "goose-acp.exe"
    } else {
        "goose-acp"
    };
    let candidate = root.join("vendor").join("goose").join(version).join(name);
    candidate.is_file().then_some(candidate)
}

/// 服务端 → 客户端的信封分类。
#[derive(Debug, Clone, PartialEq)]
pub enum Incoming {
    /// 某个请求的响应（带 id、无 method）。
    Response { id: u64, result: Value },
    /// 某个请求的错误响应（带 id、error 对象）。
    Error {
        id: u64,
        code: i64,
        message: String,
    },
    /// `session/update` 等通知（带 method、无 id）。
    Notification { method: String, params: Value },
    /// 服务端发起的请求（如 `session/request_permission`，带 method 和 id）。
    ServerRequest {
        id: u64,
        method: String,
        params: Value,
    },
    /// 无法归类的行（保留原文，不静默丢）。
    Unknown,
}

/// 服务端发起的请求。带上 id，调用方才能回传结果。
#[derive(Debug, Clone, PartialEq)]
pub struct ServerRequest {
    pub id: u64,
    pub method: String,
    pub params: Value,
}

/// ACP 权限请求的方法名（v1 用下划线；保留驼峰兼容旧实现）。
pub fn is_permission_method(method: &str) -> bool {
    method == "session/request_permission" || method == "session/requestPermission"
}

/// 构造权限响应：`option_id` 为 `None` 表示取消。
pub fn permission_result(option_id: Option<&str>) -> Value {
    match option_id {
        Some(option_id) => json!({
            "outcome": { "outcome": "selected", "optionId": option_id }
        }),
        None => json!({ "outcome": { "outcome": "cancelled" } }),
    }
}

fn jsonrpc_result(id: u64, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn jsonrpc_error(id: u64, code: i64, message: String) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

/// 把一行 NDJSON 分类。纯函数，便于单测。
pub fn classify_line(line: &str) -> Incoming {
    let Ok(value) = serde_json::from_str::<Value>(line) else {
        return Incoming::Unknown;
    };
    let id = value.get("id").and_then(Value::as_u64);
    let method = value.get("method").and_then(Value::as_str);
    match (id, method) {
        (Some(id), None) => {
            if let Some(error) = value.get("error") {
                Incoming::Error {
                    id,
                    code: error.get("code").and_then(Value::as_i64).unwrap_or(0),
                    message: error
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                }
            } else {
                Incoming::Response {
                    id,
                    result: value.get("result").cloned().unwrap_or(Value::Null),
                }
            }
        }
        (None, Some(method)) => Incoming::Notification {
            method: method.to_string(),
            params: value.get("params").cloned().unwrap_or(Value::Null),
        },
        (Some(id), Some(method)) => Incoming::ServerRequest {
            id,
            method: method.to_string(),
            params: value.get("params").cloned().unwrap_or(Value::Null),
        },
        (None, None) => Incoming::Unknown,
    }
}

struct Shared {
    stdin: Mutex<ChildStdin>,
    pending: Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>,
    /// 等待 UI 回传的权限请求 id → 对应的自动取消任务。应答/连接关闭时
    /// abort 掉，避免已应答的请求还挂着一个 10 分钟的 sleep 任务。
    pending_server_requests: Mutex<HashMap<u64, JoinHandle<()>>>,
    next_id: Mutex<u64>,
}

impl Shared {
    async fn write_json(&self, value: &Value) -> Result<(), String> {
        let line = value.to_string();
        let mut stdin = self.stdin.lock().await;
        stdin
            .write_all(line.as_bytes())
            .await
            .map_err(|e| format!("ACP 写入失败: {e}"))?;
        stdin
            .write_all(b"\n")
            .await
            .map_err(|e| format!("ACP 写入失败: {e}"))
    }
}

/// 一个 `goose acp` 连接。
pub struct AcpClient {
    _child: Child,
    shared: Arc<Shared>,
    /// `session/update` 通知的 `params`。
    updates: broadcast::Sender<Value>,
    /// 服务端发起的请求（权限等），带 id 供调用方回传。
    server_requests: broadcast::Sender<ServerRequest>,
}

impl AcpClient {
    /// 启动 `goose acp`。`bin` 取环境变量 `GOOSE_BIN` 或 PATH 里的 `goose`。
    pub async fn spawn(bin: Option<&str>) -> anyhow::Result<Self> {
        let bin = bin.map(str::to_string).unwrap_or_else(resolve_goose_bin);
        // `goose` CLI 需要 `acp` 子命令；官方 `goose-acp` 独立二进制本身就是 ACP 服务。
        let stem = std::path::Path::new(&bin)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string();
        let needs_subcommand = !stem.starts_with("goose-acp");
        let mut command = Command::new(&bin);
        if needs_subcommand {
            command.arg("acp");
        }
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| {
                anyhow::anyhow!(
                    "启动 {bin} 失败（{e}）。运行 scripts/fetch-goose.ps1 下载底座，\
                     或设置 GOOSE_BIN 指向 goose-acp 可执行文件。"
                )
            })?;
        let stdin = child.stdin.take().expect("piped stdin");
        let stdout = child.stdout.take().expect("piped stdout");

        let (updates, _) = broadcast::channel(256);
        let (server_requests, _) = broadcast::channel(64);
        let shared = Arc::new(Shared {
            stdin: Mutex::new(stdin),
            pending: Mutex::new(HashMap::new()),
            pending_server_requests: Mutex::new(HashMap::new()),
            next_id: Mutex::new(0),
        });

        // 读循环：响应按 id 交给等待方，通知按通道分发。
        let reader_shared = shared.clone();
        let reader_updates = updates.clone();
        let reader_requests = server_requests.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            loop {
                let line = match lines.next_line().await {
                    Ok(Some(line)) => line,
                    Ok(None) => break,
                    Err(error) => {
                        tracing::warn!(%error, "ACP: 读取 stdout 失败");
                        break;
                    }
                };
                let line = line.trim();
                if line.is_empty() {
                    continue;
                }
                match classify_line(line) {
                    Incoming::Response { id, result } => {
                        if let Some(tx) = reader_shared.pending.lock().await.remove(&id) {
                            let _ = tx.send(Ok(result));
                        }
                    }
                    Incoming::Error {
                        id,
                        code,
                        message,
                    } => {
                        if let Some(tx) = reader_shared.pending.lock().await.remove(&id) {
                            let _ = tx.send(Err(format!("ACP 错误 {code}: {message}")));
                        }
                    }
                    Incoming::Notification { method, params } => {
                        if method == "session/update" {
                            let _ = reader_updates.send(params);
                        } else {
                            tracing::debug!(%method, "ACP notification (unhandled)");
                        }
                    }
                    Incoming::ServerRequest { id, method, params } => {
                        // 权限请求需要有订阅方才能让用户选择；没有 UI 订阅时
                        // 保持旧行为（立即取消），避免阻塞整轮对话。
                        if is_permission_method(&method) {
                            let request = ServerRequest { id, method, params };
                            // UI 在 10 分钟内没有回传时自动取消，和壳层审批超时一致。
                            // 任务先 spawn 再登记：登记进 map 才广播，订阅方立即
                            // 回传时能取到 handle 及时 abort，不会撞「请求已结束」。
                            let timeout_shared = reader_shared.clone();
                            let timeout_handle = tokio::spawn(async move {
                                tokio::time::sleep(Duration::from_secs(600)).await;
                                // remove 返回自己的 handle；此处不能 abort 自身，
                                // 取到即说明本轮超时，直接回传取消。
                                if let Some(_self_handle) =
                                    timeout_shared.pending_server_requests.lock().await.remove(&id)
                                {
                                    drop(_self_handle);
                                    let reply = jsonrpc_result(id, permission_result(None));
                                    if let Err(error) = timeout_shared.write_json(&reply).await {
                                        tracing::warn!(%id, %error, "ACP: failed to cancel timed-out permission request");
                                    }
                                }
                            });
                            reader_shared
                                .pending_server_requests
                                .lock()
                                .await
                                .insert(id, timeout_handle);
                            if reader_requests.send(request).is_err() {
                                if let Some(handle) = reader_shared
                                    .pending_server_requests
                                    .lock()
                                    .await
                                    .remove(&id)
                                {
                                    handle.abort();
                                }
                                let reply = jsonrpc_result(id, permission_result(None));
                                if let Err(error) = reader_shared.write_json(&reply).await {
                                    tracing::warn!(%id, %error, "ACP: failed to cancel permission request");
                                }
                            }
                        } else {
                            tracing::warn!(%id, %method, "ACP: unhandled server request");
                            let reply =
                                jsonrpc_error(id, -32601, format!("Method not found: {method}"));
                            let _ = reader_shared.write_json(&reply).await;
                        }
                    }
                    Incoming::Unknown => tracing::warn!(line, "ACP: unknown line"),
                }
            }

            // 子进程退出/管道关闭：让所有等待方立即失败，而不是永久挂起。
            let mut pending = reader_shared.pending.lock().await;
            for (_, tx) in pending.drain() {
                let _ = tx.send(Err("ACP 连接已关闭".to_string()));
            }
            drop(pending);
            for (_, handle) in reader_shared
                .pending_server_requests
                .lock()
                .await
                .drain()
            {
                handle.abort();
            }
        });

        Ok(Self {
            _child: child,
            shared,
            updates,
            server_requests,
        })
    }

    /// 发一个 JSON-RPC 请求并等待响应（默认超时 [`DEFAULT_REQUEST_TIMEOUT`]，
    /// goose 挂死时不会永久等待）。
    pub async fn request(&self, method: &str, params: Value) -> Result<Value, String> {
        self.request_with_timeout(method, params, DEFAULT_REQUEST_TIMEOUT)
            .await
    }

    /// 发一个 JSON-RPC 请求，自定义等待上限。超时后清理 pending 表并报错。
    pub async fn request_with_timeout(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, String> {
        let id = {
            let mut next = self.shared.next_id.lock().await;
            *next += 1;
            *next
        };
        let (tx, rx) = oneshot::channel();
        self.shared.pending.lock().await.insert(id, tx);
        let line = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        {
            if let Err(error) = self.shared.write_json(&line).await {
                self.shared.pending.lock().await.remove(&id);
                return Err(error);
            }
        }
        match tokio::time::timeout(timeout, rx).await {
            Ok(result) => result.map_err(|_| "ACP 连接已关闭".to_string())?,
            Err(_) => {
                self.shared.pending.lock().await.remove(&id);
                Err(format!(
                    "ACP 请求 {method} 超时（{}ms）",
                    timeout.as_millis()
                ))
            }
        }
    }

    /// 协议握手。版本不匹配时不硬失败：把服务端版本回显给调用方判断。
    pub async fn initialize(&self) -> Result<Value, String> {
        self.request(
            "initialize",
            json!({
                "protocolVersion": 1,
                "clientCapabilities": {},
            }),
        )
        .await
    }

    /// 新建会话。`cwd` 必须是机器上的绝对路径。
    pub async fn new_session(&self, cwd: &str) -> Result<String, String> {
        let result = self
            .request(
                "session/new",
                json!({
                    "cwd": cwd,
                    "mcpServers": [],
                }),
            )
            .await?;
        result
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::to_string)
            .ok_or_else(|| format!("session/new 缺少 sessionId: {result}"))
    }

    /// 发一轮 prompt。文本增量走 [`Self::subscribe_updates`]。
    pub async fn prompt(&self, session_id: &str, text: &str) -> Result<Value, String> {
        self.request(
            "session/prompt",
            json!({
                "sessionId": session_id,
                "prompt": [{ "type": "text", "text": text }],
            }),
        )
        .await
    }

    /// 取消当前轮（停止按钮用这个，不杀进程）。
    pub async fn cancel(&self, session_id: &str) -> Result<Value, String> {
        self.request("session/cancel", json!({ "sessionId": session_id }))
            .await
    }

    /// 回传服务端请求（权限选择等）的结果。请求已超时或已被取消时返回错误。
    pub async fn respond(&self, id: u64, result: Value) -> Result<(), String> {
        let handle = self.shared.pending_server_requests.lock().await.remove(&id);
        let Some(handle) = handle else {
            return Err(format!("服务端请求 {id} 已结束或不存在"));
        };
        // 已应答：abort 自动取消任务，不再空等 10 分钟。
        handle.abort();
        self.shared.write_json(&jsonrpc_result(id, result)).await
    }

    /// 回传权限选择；`option_id` 为 `None` 表示取消。
    pub async fn respond_permission(&self, id: u64, option_id: Option<&str>) -> Result<(), String> {
        self.respond(id, permission_result(option_id)).await
    }

    pub fn subscribe_updates(&self) -> broadcast::Receiver<Value> {
        self.updates.subscribe()
    }

    /// 订阅服务端请求（权限等）。收到后必须调用 [`Self::respond`] 或
    /// [`Self::respond_permission`]；10 分钟内未回传会自动取消。
    pub fn subscribe_server_requests(&self) -> broadcast::Receiver<ServerRequest> {
        self.server_requests.subscribe()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_response() {
        let got = classify_line(r#"{"jsonrpc":"2.0","id":7,"result":{"ok":true}}"#);
        assert!(matches!(got, Incoming::Response { id: 7, .. }));
    }

    #[test]
    fn classifies_error_response() {
        let got = classify_line(
            r#"{"jsonrpc":"2.0","id":7,"error":{"code":-32602,"message":"invalid params"}}"#,
        );
        match got {
            Incoming::Error { id, code, message } => {
                assert_eq!(id, 7);
                assert_eq!(code, -32602);
                assert_eq!(message, "invalid params");
            }
            other => panic!("expected Error, got {other:?}"),
        }
    }

    #[test]
    fn classifies_notification() {
        let got = classify_line(
            r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s"}}"#,
        );
        assert!(
            matches!(got, Incoming::Notification { ref method, .. } if method == "session/update")
        );
    }

    #[test]
    fn classifies_server_request() {
        let got = classify_line(
            r#"{"jsonrpc":"2.0","id":3,"method":"session/request_permission","params":{}}"#,
        );
        assert!(matches!(got, Incoming::ServerRequest { id: 3, .. }));
    }

    #[test]
    fn recognizes_permission_methods() {
        assert!(is_permission_method("session/request_permission"));
        assert!(is_permission_method("session/requestPermission"));
        assert!(!is_permission_method("session/update"));
    }

    #[test]
    fn builds_permission_results() {
        assert_eq!(
            permission_result(Some("allow_once")),
            json!({ "outcome": { "outcome": "selected", "optionId": "allow_once" } })
        );
        assert_eq!(
            permission_result(None),
            json!({ "outcome": { "outcome": "cancelled" } })
        );
    }

    #[test]
    fn finds_vendored_binary() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("vendor/goose/1.61.1");
        std::fs::create_dir_all(&dir).unwrap();
        let name = if cfg!(windows) {
            "goose-acp.exe"
        } else {
            "goose-acp"
        };
        std::fs::write(dir.join(name), b"x").unwrap();
        assert!(find_vendored_in(tmp.path(), "1.61.1").is_some());
        assert!(find_vendored_in(tmp.path(), "9.9.9").is_none());
    }

    #[test]
    fn unknown_line_is_not_dropped_silently() {
        assert_eq!(classify_line("not json"), Incoming::Unknown);
        assert_eq!(classify_line(r#"{"jsonrpc":"2.0"}"#), Incoming::Unknown);
    }
}
