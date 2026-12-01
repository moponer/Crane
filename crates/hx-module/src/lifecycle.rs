//! 模块进程生命周期：启动、停止、崩溃重启与「连续崩溃自动停用」。
//!
//! M1 的范围是**进程级**管理：`process` / `mcp` 模块都先按子进程拉起，
//! 健康判定用「进程仍存活」。MCP 握手、内部 RPC、能力校验是后续增量，
//! 不改变这里的生命周期语义。
//!
//! 崩溃循环判定：进程在 `restart_window`（默认 5s）内退出视为「没起来」；
//! 连续 `max_restarts` 次后标记 `Failed` 并发出 `CrashLoop`，调用方负责把
//! 模块从注册表停用（宿主不直接改注册表，保持单一职责）。

use std::collections::BTreeMap;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use crate::manifest::{Entry, ModuleKind};
use crate::registry::InstalledModule;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Status {
    Running,
    Stopped,
    /// 启动失败（命令不存在/权限不足等）。
    Failed(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    Started {
        id: String,
        pid: u32,
    },
    Restarted {
        id: String,
        attempt: u32,
    },
    Exited {
        id: String,
        code: Option<i32>,
    },
    /// 连续快速退出，已达上限；调用方应停用该模块。
    CrashLoop {
        id: String,
        attempts: u32,
    },
}

struct Runtime {
    entry: Entry,
    child: Option<Child>,
    status: Status,
    restarts: u32,
    started_at: Instant,
}

pub struct Supervisor {
    runtimes: BTreeMap<String, Runtime>,
    max_restarts: u32,
    restart_window: Duration,
}

impl Default for Supervisor {
    fn default() -> Self {
        Self::new(3)
    }
}

impl Supervisor {
    pub fn new(max_restarts: u32) -> Self {
        Self {
            runtimes: BTreeMap::new(),
            max_restarts,
            restart_window: Duration::from_secs(5),
        }
    }

    pub fn status(&self, id: &str) -> Option<&Status> {
        self.runtimes.get(id).map(|rt| &rt.status)
    }

    pub fn is_running(&self, id: &str) -> bool {
        matches!(self.status(id), Some(Status::Running))
    }

    /// 启动一个模块进程。`native` 模块不在这里启动。
    pub fn start(&mut self, module: &InstalledModule) -> Result<u32, String> {
        if module.manifest.kind == ModuleKind::Native {
            return Err(format!(
                "'{}' 是 native 模块，随核心运行",
                module.manifest.id
            ));
        }
        if self.is_running(&module.manifest.id) {
            return Ok(self
                .runtimes
                .get(&module.manifest.id)
                .and_then(|rt| rt.child.as_ref().map(|c| c.id()))
                .unwrap_or(0));
        }
        let entry = module
            .manifest
            .entry
            .clone()
            .ok_or_else(|| format!("'{}' 缺少 entry", module.manifest.id))?;
        let child = spawn(&entry).map_err(|e| format!("启动 {} 失败: {e}", entry.command))?;
        let pid = child.id();
        self.runtimes.insert(
            module.manifest.id.clone(),
            Runtime {
                entry,
                child: Some(child),
                status: Status::Running,
                restarts: 0,
                started_at: Instant::now(),
            },
        );
        Ok(pid)
    }

    pub fn stop(&mut self, id: &str) -> Result<(), String> {
        let Some(rt) = self.runtimes.get_mut(id) else {
            return Ok(());
        };
        if let Some(mut child) = rt.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        rt.status = Status::Stopped;
        Ok(())
    }

    pub fn stop_all(&mut self) {
        let ids: Vec<String> = self.runtimes.keys().cloned().collect();
        for id in ids {
            let _ = self.stop(&id);
        }
    }

    /// 轮询所有运行中的模块。普通退出标记 Stopped；快速退出按策略重启或升级为崩溃循环。
    pub fn poll(&mut self) -> Vec<Event> {
        let mut events = Vec::new();
        let max_restarts = self.max_restarts;
        let restart_window = self.restart_window;
        for (id, rt) in self.runtimes.iter_mut() {
            let Some(child) = rt.child.as_mut() else {
                continue;
            };
            let Ok(Some(status)) = child.try_wait() else {
                continue;
            };
            let code = status.code();
            rt.child = None;
            let quick = rt.started_at.elapsed() < restart_window;
            if !quick {
                rt.status = Status::Stopped;
                events.push(Event::Exited {
                    id: id.clone(),
                    code,
                });
                continue;
            }
            rt.restarts += 1;
            if rt.restarts > max_restarts {
                rt.status = Status::Failed(format!("连续 {} 次启动后退出", rt.restarts));
                events.push(Event::Exited {
                    id: id.clone(),
                    code,
                });
                events.push(Event::CrashLoop {
                    id: id.clone(),
                    attempts: rt.restarts,
                });
                continue;
            }
            match spawn(&rt.entry) {
                Ok(child) => {
                    rt.started_at = Instant::now();
                    rt.status = Status::Running;
                    rt.child = Some(child);
                    events.push(Event::Restarted {
                        id: id.clone(),
                        attempt: rt.restarts,
                    });
                }
                Err(error) => {
                    rt.status = Status::Failed(error.to_string());
                }
            }
        }
        events
    }
}

fn spawn(entry: &Entry) -> std::io::Result<Child> {
    Command::new(&entry.command)
        .args(&entry.args)
        .envs(&entry.env)
        .stdin(Stdio::null())
        // The supervisor only tracks liveness; pipes nobody drains would fill up
        // and block chatty modules after a few kilobytes of output.
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::manifest::ModuleManifest;
    use std::path::PathBuf;

    fn module(entry: Entry) -> InstalledModule {
        InstalledModule {
            manifest: ModuleManifest {
                id: "probe".into(),
                name: "probe".into(),
                version: "0.1.0".into(),
                kind: ModuleKind::Process,
                entry: Some(entry),
                contributes: Default::default(),
                capabilities: Default::default(),
                autostart: false,
                lazy: false,
                engine: None,
            },
            dir: PathBuf::new(),
        }
    }

    #[cfg(windows)]
    fn long_running() -> Entry {
        Entry {
            command: "cmd".into(),
            args: vec![
                "/c".into(),
                "ping".into(),
                "-n".into(),
                "20".into(),
                "127.0.0.1".into(),
            ],
            env: Default::default(),
        }
    }

    #[cfg(not(windows))]
    fn long_running() -> Entry {
        Entry {
            command: "sh".into(),
            args: vec!["-c".into(), "sleep 20".into()],
            env: Default::default(),
        }
    }

    #[cfg(windows)]
    fn exits_immediately() -> Entry {
        Entry {
            command: "cmd".into(),
            args: vec!["/c".into(), "exit".into(), "7".into()],
            env: Default::default(),
        }
    }

    #[cfg(not(windows))]
    fn exits_immediately() -> Entry {
        Entry {
            command: "sh".into(),
            args: vec!["-c".into(), "exit 7".into()],
            env: Default::default(),
        }
    }

    #[test]
    fn starts_and_stops() {
        let mut sup = Supervisor::default();
        let pid = sup.start(&module(long_running())).unwrap();
        assert!(pid > 0);
        assert!(sup.is_running("probe"));
        std::thread::sleep(Duration::from_millis(120));
        assert!(sup.poll().is_empty(), "长进程不应在 120ms 内退出");
        sup.stop("probe").unwrap();
        assert_eq!(sup.status("probe"), Some(&Status::Stopped));
    }

    #[test]
    fn crash_loop_auto_stops() {
        let mut sup = Supervisor::new(1);
        sup.start(&module(exits_immediately())).unwrap();
        let mut events = Vec::new();
        for _ in 0..12 {
            std::thread::sleep(Duration::from_millis(60));
            events.extend(sup.poll());
            if events.iter().any(|e| matches!(e, Event::CrashLoop { .. })) {
                break;
            }
        }
        assert!(
            events.iter().any(|e| matches!(e, Event::CrashLoop { .. })),
            "expected CrashLoop, got {events:?}"
        );
        assert!(matches!(sup.status("probe"), Some(Status::Failed(_))));
    }

    #[test]
    fn missing_command_reports_failure() {
        let mut sup = Supervisor::default();
        let err = sup
            .start(&module(Entry {
                command: "definitely-not-a-real-command-xyz".into(),
                args: vec![],
                env: Default::default(),
            }))
            .unwrap_err();
        assert!(err.contains("失败"), "{err}");
    }

    #[test]
    fn native_module_rejected() {
        let mut sup = Supervisor::default();
        let mut m = module(Entry {
            command: "x".into(),
            args: vec![],
            env: Default::default(),
        });
        m.manifest.kind = ModuleKind::Native;
        assert!(sup.start(&m).is_err());
    }
}
