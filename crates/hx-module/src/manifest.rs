//! 模块清单（module.json）。
//!
//! 模块与传输无关：一个模块由「清单 + 实现 + 贡献点」组成。
//! `kind` 决定宿主怎么启动它：
//! - `native`：随核心编译，只能在运行时启停；
//! - `process`：独立进程，宿主通过内部 RPC 调用（可独立更新）；
//! - `mcp`：外部现成 MCP server，宿主作为适配器托管。
//!
//! 校验只做「能安全启动」的最低限度：id/version 合法、process/mcp 有入口、
//! 工具名干净且不重复。能力声明在这里只做**形状校验**（不允许空项/通配/相对路径），
//! 真正的运行时隔离需要 OS 级沙箱，尚未落地。

use std::collections::BTreeMap;
use std::path::{Component, Path};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ModuleKind {
    Native,
    Process,
    Mcp,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Contributions {
    #[serde(default)]
    pub tools: Vec<String>,
    #[serde(default)]
    pub views: Vec<String>,
    #[serde(default)]
    pub services: Vec<String>,
    #[serde(default)]
    pub commands: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Capabilities {
    /// 允许访问的目录（`workspace` / 绝对路径）。
    #[serde(default)]
    pub fs: Vec<String>,
    /// 允许访问的主机（空 = 无网络）。
    #[serde(default)]
    pub net: Vec<String>,
    /// 允许启动的外部程序（空 = 不允许）。
    #[serde(default)]
    pub exec: Vec<String>,
}

impl Capabilities {
    pub fn summary(&self) -> String {
        let fs = if self.fs.is_empty() {
            "无".to_string()
        } else {
            self.fs.join(", ")
        };
        let net = if self.net.is_empty() {
            "无".to_string()
        } else {
            self.net.join(", ")
        };
        let exec = if self.exec.is_empty() {
            "无".to_string()
        } else {
            self.exec.join(", ")
        };
        format!("文件: {fs} · 网络: {net} · 进程: {exec}")
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModuleManifest {
    pub id: String,
    pub name: String,
    pub version: String,
    pub kind: ModuleKind,
    #[serde(default)]
    pub entry: Option<Entry>,
    #[serde(default)]
    pub contributes: Contributions,
    #[serde(default)]
    pub capabilities: Capabilities,
    /// 应用启动时是否自动拉起（与「启用/停用」是两件事）。
    #[serde(default)]
    pub autostart: bool,
    /// 首次调用时才启动（省内存）。
    #[serde(default)]
    pub lazy: bool,
    /// 兼容的核心版本范围（semver req），空 = 不限制。
    #[serde(default)]
    pub engine: Option<String>,
}

impl ModuleManifest {
    pub fn validate(&self) -> Result<(), String> {
        if !valid_id(&self.id) {
            return Err(format!(
                "id '{}' 不合法：只能用小写字母/数字/-/_，首尾必须是字母或数字，长度 2..=48",
                self.id
            ));
        }
        if self.name.trim().is_empty() {
            return Err("name 不能为空".into());
        }
        if semver::Version::parse(&self.version).is_err() {
            return Err(format!("version '{}' 不是合法 semver", self.version));
        }
        if let Some(req) = &self.engine {
            if semver::VersionReq::parse(req).is_err() {
                return Err(format!("engine '{req}' 不是合法 semver 范围"));
            }
        }
        match self.kind {
            ModuleKind::Native => {}
            ModuleKind::Process | ModuleKind::Mcp => match &self.entry {
                Some(entry) if !entry.command.trim().is_empty() => {}
                _ => return Err("process/mcp 模块必须提供 entry.command".into()),
            },
        }
        let mut seen = std::collections::BTreeSet::new();
        for tool in &self.contributes.tools {
            if !valid_tool(tool) {
                return Err(format!("tool '{tool}' 不合法：只能用小写字母/数字/_/-"));
            }
            if !seen.insert(tool.clone()) {
                return Err(format!("tool '{tool}' 重复声明"));
            }
        }
        self.validate_capabilities()?;
        Ok(())
    }

    fn validate_capabilities(&self) -> Result<(), String> {
        let mut seen = std::collections::BTreeSet::new();
        for entry in &self.capabilities.fs {
            if entry.trim().is_empty() {
                return Err("capabilities.fs 不能包含空项".into());
            }
            if !seen.insert(entry.clone()) {
                return Err(format!("capabilities.fs '{entry}' 重复声明"));
            }
            if entry == "workspace" {
                continue;
            }
            let path = Path::new(entry);
            if entry.contains('*')
                || path
                    .components()
                    .any(|component| component == Component::ParentDir)
            {
                return Err(format!(
                    "capabilities.fs '{entry}' 不合法：不允许通配或 .."
                ));
            }
            if !path.is_absolute() {
                return Err(format!(
                    "capabilities.fs '{entry}' 必须是 workspace 或绝对路径"
                ));
            }
        }

        let mut seen = std::collections::BTreeSet::new();
        for host in &self.capabilities.net {
            if host.trim().is_empty() || host.contains('*') {
                return Err(format!("capabilities.net '{host}' 不合法：必须写具体主机"));
            }
            if host
                .chars()
                .any(|c| c.is_whitespace() || c == '/' || c == '\\')
            {
                return Err(format!(
                    "capabilities.net '{host}' 不合法：不能包含空白或路径"
                ));
            }
            if !seen.insert(host.clone()) {
                return Err(format!("capabilities.net '{host}' 重复声明"));
            }
        }

        let mut seen = std::collections::BTreeSet::new();
        for program in &self.capabilities.exec {
            if program.trim().is_empty() || program.contains('*') {
                return Err(format!(
                    "capabilities.exec '{program}' 不合法：必须写具体程序名"
                ));
            }
            if program.contains('/') || program.contains('\\') {
                return Err(format!(
                    "capabilities.exec '{program}' 不合法：只能写程序名，不能带路径"
                ));
            }
            if !seen.insert(program.clone()) {
                return Err(format!("capabilities.exec '{program}' 重复声明"));
            }
        }
        Ok(())
    }

    /// 工具在 agent 侧的命名空间：`模块.工具`。
    pub fn namespaced_tools(&self) -> Vec<String> {
        self.contributes
            .tools
            .iter()
            .map(|tool| format!("{}.{}", self.id, tool))
            .collect()
    }
}

pub(crate) fn valid_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    if bytes.len() < 2 || bytes.len() > 48 {
        return false;
    }
    let ok = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_';
    if !bytes.iter().all(|b| ok(*b)) {
        return false;
    }
    let alnum = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
    alnum(bytes[0]) && alnum(bytes[bytes.len() - 1])
}

fn valid_tool(tool: &str) -> bool {
    !tool.is_empty()
        && tool
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base(kind: ModuleKind) -> ModuleManifest {
        ModuleManifest {
            id: "office".into(),
            name: "办公文档".into(),
            version: "0.3.1".into(),
            kind,
            entry: None,
            contributes: Contributions::default(),
            capabilities: Capabilities::default(),
            autostart: false,
            lazy: false,
            engine: None,
        }
    }

    #[test]
    fn process_requires_entry() {
        let m = base(ModuleKind::Process);
        assert!(m.validate().unwrap_err().contains("entry.command"));
        let mut m = m;
        m.entry = Some(Entry {
            command: "hx-office".into(),
            args: vec![],
            env: Default::default(),
        });
        assert!(m.validate().is_ok());
    }

    #[test]
    fn native_does_not_require_entry() {
        assert!(base(ModuleKind::Native).validate().is_ok());
    }

    #[test]
    fn rejects_bad_id_and_version() {
        let mut m = base(ModuleKind::Native);
        m.id = "Office".into();
        assert!(m.validate().is_err());
        m.id = "-office".into();
        assert!(m.validate().is_err());
        m.id = "office".into();
        m.version = "v1".into();
        assert!(m.validate().is_err());
    }

    #[test]
    fn namespaces_tools() {
        let mut m = base(ModuleKind::Process);
        m.entry = Some(Entry {
            command: "x".into(),
            args: vec![],
            env: Default::default(),
        });
        m.contributes.tools = vec!["docx_read".into(), "xlsx_read".into()];
        assert!(m.validate().is_ok());
        assert_eq!(
            m.namespaced_tools(),
            vec!["office.docx_read", "office.xlsx_read"]
        );
    }

    #[test]
    fn rejects_duplicate_tools() {
        let mut m = base(ModuleKind::Native);
        m.contributes.tools = vec!["read".into(), "read".into()];
        assert!(m.validate().unwrap_err().contains("重复"));
    }

    #[test]
    fn validates_capability_shapes() {
        let mut m = base(ModuleKind::Native);
        m.capabilities.fs = vec![
            "workspace".into(),
            std::env::temp_dir().to_string_lossy().into_owned(),
        ];
        m.capabilities.net = vec!["api.example.com:443".into()];
        m.capabilities.exec = vec!["pandoc".into()];
        assert!(m.validate().is_ok());

        m.capabilities.net = vec!["*".into()];
        assert!(m.validate().unwrap_err().contains("net"));

        m.capabilities.net = vec!["api.example.com".into()];
        m.capabilities.fs = vec!["relative/dir".into()];
        assert!(m.validate().unwrap_err().contains("fs"));

        m.capabilities.fs = vec!["workspace".into()];
        m.capabilities.exec = vec!["C:\\bin\\pandoc.exe".into()];
        assert!(m.validate().unwrap_err().contains("exec"));

        m.capabilities.exec = vec!["pandoc".into(), "pandoc".into()];
        assert!(m.validate().unwrap_err().contains("重复"));
    }
}
