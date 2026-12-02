//! 模块宿主：把启用模块的工具汇总成一个命名空间，并路由调用。
//!
//! 这一步只做「进程 + RPC + 路由」，不涉及 MCP 传输；`mcp` 模块把这里
//! 的能力翻译成 MCP 响应，goose 只看到**一个** MCP 端点。
//!
//! 生命周期策略（M1.5）：
//! - `refresh()`（tools/list 前调用）：重扫注册表——新装懒连接、停用/卸载摘除、
//!   清单版本变化只重启该模块（替换二进制 / 升级）；
//! - `call()` 前死亡检测：进程退出按「有限重启」处理，窗口期内反复退出
//!   超过上限判 CrashLoop，自动停用（state.json）并写 crash.json 留痕。

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::manifest::ModuleKind;
use crate::registry::ModuleRegistry;
use crate::rpc::{CallResult, ModuleClient, ModuleRpcError};

/// 进程在窗口期内退出视为「没起来」，累计超过上限判 CrashLoop。
const RESTART_WINDOW: Duration = Duration::from_secs(5);
const MAX_QUICK_RESTARTS: u32 = 3;

#[derive(Debug, Clone)]
pub struct HostTool {
    /// agent 侧名字：`模块.工具`。
    pub name: String,
    pub module: String,
    pub tool: String,
    pub description: String,
    pub input_schema: Value,
}

pub struct Host {
    registry: ModuleRegistry,
    clients: HashMap<String, ModuleClient>,
    tools: Vec<HostTool>,
    /// 模块连接/握手失败原因（模块页展示）。
    errors: HashMap<String, String>,
    /// 各模块进程的启动时刻（判 quick-exit 用）。
    spawned_at: HashMap<String, Instant>,
    /// restart_window 内的快速退出计数。
    quick_exits: HashMap<String, u32>,
    /// 已连接模块的清单版本（检测「替换二进制/升级」）。
    connected_version: HashMap<String, String>,
}

impl Host {
    pub fn new(registry: ModuleRegistry) -> Self {
        Self {
            registry,
            clients: HashMap::new(),
            tools: Vec::new(),
            errors: HashMap::new(),
            spawned_at: HashMap::new(),
            quick_exits: HashMap::new(),
            connected_version: HashMap::new(),
        }
    }

    pub fn registry(&self) -> &ModuleRegistry {
        &self.registry
    }

    pub fn errors(&self) -> &HashMap<String, String> {
        &self.errors
    }

    /// 连接所有「已启用且非 native」的模块，收集工具。
    /// 单个模块失败只记录，不影响其他模块。
    pub fn connect_enabled(&mut self) {
        let targets: Vec<(String, crate::manifest::Entry, String, Vec<String>)> = self
            .registry
            .list()
            .into_iter()
            .filter(|m| self.registry.is_enabled(&m.manifest.id))
            .filter(|m| m.manifest.kind != ModuleKind::Native)
            .filter_map(|m| {
                m.manifest.entry.clone().map(|entry| {
                    (
                        m.manifest.id.clone(),
                        entry,
                        m.manifest.version.clone(),
                        m.manifest.contributes.tools.clone(),
                    )
                })
            })
            .collect();
        for (id, entry, version, allowed) in targets {
            self.connect_one(&id, &entry, &version, &allowed);
        }
    }

    fn connect_one(
        &mut self,
        id: &str,
        entry: &crate::manifest::Entry,
        version: &str,
        allowed: &[String],
    ) {
        self.spawned_at.insert(id.to_string(), Instant::now());
        let mut client = match ModuleClient::spawn(entry) {
            Ok(client) => client,
            Err(error) => {
                self.errors.insert(id.to_string(), error);
                return;
            }
        };
        match client.initialize() {
            Ok(info) => {
                self.tools.retain(|tool| tool.module != id);
                let allowed: HashSet<&str> = allowed.iter().map(String::as_str).collect();
                for tool in info.tools {
                    // 清单里的 contributes.tools 是模块对外暴露的唯一契约：
                    // 模块进程自己多报的工具不暴露给 agent。
                    if !allowed.contains(tool.name.as_str()) {
                        tracing::warn!(
                            module = id,
                            tool = %tool.name,
                            "module reported a tool that is not declared in contributes.tools"
                        );
                        continue;
                    }
                    self.tools.push(HostTool {
                        name: format!("{id}.{}", tool.name),
                        module: id.to_string(),
                        tool: tool.name,
                        description: tool.description,
                        input_schema: tool.input_schema,
                    });
                }
                self.clients.insert(id.to_string(), client);
                self.connected_version
                    .insert(id.to_string(), version.to_string());
                // 注意：这里**不**清 quick_exits —— 重启成功不等于恢复，
                // 计数只在「活过窗口期后的死亡」（handle_dead 慢速分支）或显式 stop 时重置。
                self.errors.remove(id);
                tracing::info!(module = id, tools = self.tools.len(), "module connected");
            }
            Err(error) => {
                self.errors.insert(id.to_string(), error);
            }
        }
    }

    /// 重扫注册表并对齐连接（幂等，开销 = 一次目录扫描 + 读 state.json）：
    /// - 新装且启用的模块 → 懒连接；
    /// - 已停用/已卸载的模块 → 断开并摘除工具；
    /// - 清单版本变化 → 只重启该模块。
    pub fn refresh(&mut self) {
        self.registry = ModuleRegistry::scan(self.registry.root().to_path_buf());
        // 先把「需要的模块」收集成值，避免在迭代注册表的同时可变借用 self。
        let wanted: Vec<(String, Option<crate::manifest::Entry>, String, Vec<String>)> = self
            .registry
            .list()
            .into_iter()
            .filter(|m| self.registry.is_enabled(&m.manifest.id))
            .filter(|m| m.manifest.kind != ModuleKind::Native)
            .map(|m| {
                (
                    m.manifest.id.clone(),
                    m.manifest.entry.clone(),
                    m.manifest.version.clone(),
                    m.manifest.contributes.tools.clone(),
                )
            })
            .collect();
        let mut wanted_ids: HashSet<String> = HashSet::new();
        for (id, entry, version, allowed) in wanted {
            wanted_ids.insert(id.clone());
            let stale = self
                .connected_version
                .get(&id)
                .map(|v| *v != version)
                .unwrap_or(false);
            if stale {
                self.stop(&id);
            }
            if !self.clients.contains_key(&id) {
                if let Some(entry) = entry {
                    self.connect_one(&id, &entry, &version, &allowed);
                }
            }
        }
        let drop_ids: Vec<String> = self
            .clients
            .keys()
            .filter(|id| !wanted_ids.contains(*id))
            .cloned()
            .collect();
        for id in drop_ids {
            self.stop(&id);
        }
    }

    pub fn tools(&self) -> &[HostTool] {
        &self.tools
    }

    pub fn find(&self, name: &str) -> Option<&HostTool> {
        self.tools.iter().find(|tool| tool.name == name)
    }

    /// 调用命名空间工具（`office.docx_read`）。调用前做死亡检测与有限重启；
    /// 调用中管道断裂/进程退出同样按死亡处理，并对本次调用原位重试一次。
    pub fn call(
        &mut self,
        name: &str,
        arguments: Value,
        timeout: Duration,
    ) -> Result<CallResult, String> {
        let (module, tool) = name
            .split_once('.')
            .ok_or_else(|| format!("工具名 '{name}' 缺少命名空间（模块.工具）"))?;
        self.ensure_alive(module)?;
        let client = self
            .clients
            .get_mut(module)
            .ok_or_else(|| format!("模块 '{module}' 未运行"))?;
        match client.call_tool(tool, arguments.clone(), timeout) {
            Ok(result) => Ok(result),
            // 管道断开（写入失败）或进程退出（pending 失败）：进程刚死，
            // try_wait 有窗口竞态，统一按死亡处理并重试一次。
            Err(ModuleRpcError::WriteFailed(_) | ModuleRpcError::ProcessExited) => {
                self.handle_dead(module)?;
                let client = self
                    .clients
                    .get_mut(module)
                    .ok_or_else(|| format!("模块 '{module}' 未运行"))?;
                client
                    .call_tool(tool, arguments, timeout)
                    .map_err(|e| e.to_string())
            }
            Err(error) => Err(error.to_string()),
        }
    }

    /// 调用前检查模块进程：已退出则原位重启（其他模块不受影响）。
    fn ensure_alive(&mut self, module: &str) -> Result<(), String> {
        let dead = match self.clients.get_mut(module) {
            Some(client) => client.has_exited(),
            None => return Err(format!("模块 '{module}' 未运行")),
        };
        if dead {
            self.handle_dead(module)?;
        }
        Ok(())
    }

    /// 处理模块进程死亡：清理 + 有限重启；窗口期内反复退出累计超过上限 →
    /// 自动停用（state.json + crash.json 留痕）。
    fn handle_dead(&mut self, module: &str) -> Result<(), String> {
        // 清掉死亡进程与其工具
        if let Some(mut client) = self.clients.remove(module) {
            client.shutdown();
        }
        self.tools.retain(|tool| tool.module != module);
        let started = self.spawned_at.remove(module).unwrap_or_else(Instant::now);
        if started.elapsed() < RESTART_WINDOW {
            let attempts = {
                let count = self.quick_exits.entry(module.to_string()).or_insert(0);
                *count += 1;
                #[cfg(test)]
                eprintln!(
                    "[handle_dead] {module} quick-exit count={count} elapsed={:?}",
                    started.elapsed()
                );
                *count
            };
            if attempts > MAX_QUICK_RESTARTS {
                self.quick_exits.remove(module);
                self.disable_for_crash(module, attempts);
                return Err(format!(
                    "模块 '{module}' 窗口期内连续快速退出 {attempts} 次（上限 {MAX_QUICK_RESTARTS}），已自动停用"
                ));
            }
        } else {
            // 活过窗口期才死：正常重启，计数归零
            #[cfg(test)]
            eprintln!(
                "[handle_dead] {module} slow-exit (elapsed={:?}), reset",
                started.elapsed()
            );
            self.quick_exits.remove(module);
        }
        // 原位重启
        let target = self.registry.get(module).map(|m| {
            (
                m.manifest.entry.clone(),
                m.manifest.version.clone(),
                m.manifest.contributes.tools.clone(),
            )
        });
        if let Some((Some(entry), version, allowed)) = target {
            tracing::warn!(module, "module exited, restarting");
            self.connect_one(module, &entry, &version, &allowed);
        }
        if self.clients.contains_key(module) {
            Ok(())
        } else {
            Err(self
                .errors
                .get(module)
                .cloned()
                .unwrap_or_else(|| format!("模块 '{module}' 重启失败")))
        }
    }

    /// CrashLoop 后自动停用：state.json 落盘 + crash.json 留痕（模块页据此展示
    /// 「异常 · 已自动停用」）。宿主不弹 UI，提示由壳读 crash.json 呈现。
    fn disable_for_crash(&mut self, module: &str, attempts: u32) {
        tracing::warn!(module, "module crash-looped, auto-disabling");
        if let Err(error) = self.registry.set_enabled(module, false) {
            tracing::error!(module, %error, "auto-disable failed");
        }
        let path = self.registry.root().join("crash.json");
        let mut merged = match std::fs::read_to_string(&path) {
            Ok(text) => match serde_json::from_str::<Value>(&text) {
                Ok(value) => value,
                Err(error) => {
                    tracing::warn!(
                        path = %path.display(),
                        %error,
                        "crash.json 解析失败，原文件已备份为 .bak"
                    );
                    let _ = std::fs::rename(&path, path.with_extension("json.bak"));
                    json!({})
                }
            },
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => json!({}),
            // 读失败（权限/占用等）：保留原内容，不做任何写入。
            Err(error) => {
                tracing::warn!(
                    path = %path.display(),
                    %error,
                    "crash.json 读取失败，保留原内容不写入"
                );
                return;
            }
        };
        if let Value::Object(map) = &mut merged {
            map.insert(
                module.to_string(),
                json!({
                    "at": std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_millis())
                        .unwrap_or(0),
                    "reason": format!(
                        "CrashLoop：窗口期内连续快速退出 {attempts} 次（上限 {MAX_QUICK_RESTARTS}）"
                    ),
                }),
            );
        }
        match serde_json::to_string_pretty(&merged) {
            Ok(text) => {
                if let Err(error) = std::fs::write(&path, text) {
                    tracing::warn!(path = %path.display(), %error, "crash.json 写入失败");
                }
            }
            Err(error) => {
                tracing::warn!(path = %path.display(), %error, "crash.json 序列化失败");
            }
        }
    }

    /// 停用一个模块：断开进程并移除其工具（注册表状态另行持久化）。
    pub fn stop(&mut self, id: &str) {
        if let Some(mut client) = self.clients.remove(id) {
            client.shutdown();
        }
        self.tools.retain(|tool| tool.module != id);
        self.spawned_at.remove(id);
        self.quick_exits.remove(id);
    }

    pub fn stop_all(&mut self) {
        let ids: Vec<String> = self.clients.keys().cloned().collect();
        for id in ids {
            self.stop(&id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_namespace_is_rejected() {
        let tmp = tempfile::tempdir().unwrap();
        let mut host = Host::new(ModuleRegistry::scan(tmp.path()));
        let error = host
            .call(
                "no_namespace",
                serde_json::json!({}),
                Duration::from_secs(1),
            )
            .unwrap_err();
        assert!(error.contains("命名空间"), "{error}");
    }
}
