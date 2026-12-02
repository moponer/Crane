//! 模块注册表：扫描模块目录、读写启用状态、列出模块工具。
//!
//! 目录布局（与原型一致）：
//! ```text
//! modules/
//! ├── state.json          # 启用/停用覆盖（不存在 = 全部启用）
//! └── <id>/module.json
//! ```
//! 清单非法不阻断扫描：记录到 `warnings`，其余模块照常可用。

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::manifest::ModuleManifest;

#[derive(Debug, Clone)]
pub struct InstalledModule {
    pub manifest: ModuleManifest,
    pub dir: PathBuf,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct StateFile {
    #[serde(default)]
    enabled: BTreeMap<String, bool>,
}

pub struct ModuleRegistry {
    root: PathBuf,
    modules: BTreeMap<String, InstalledModule>,
    enabled: BTreeMap<String, bool>,
    warnings: Vec<String>,
}

impl ModuleRegistry {
    /// 扫描目录。目录不存在 = 空注册表（不是错误：首次启动就是这样）。
    pub fn scan(root: impl Into<PathBuf>) -> Self {
        let root = root.into();
        let mut reg = Self {
            root: root.clone(),
            modules: BTreeMap::new(),
            enabled: BTreeMap::new(),
            warnings: Vec::new(),
        };
        let state_corrupt = reg.load_state();
        let Ok(read_dir) = fs::read_dir(&root) else {
            return reg;
        };
        for entry in read_dir.flatten() {
            let dir = entry.path();
            if !dir.is_dir() {
                continue;
            }
            let manifest_path = dir.join("module.json");
            let text = match fs::read_to_string(&manifest_path) {
                Ok(text) => text,
                Err(_) => continue,
            };
            let manifest: ModuleManifest = match serde_json::from_str(&text) {
                Ok(manifest) => manifest,
                Err(error) => {
                    reg.warnings
                        .push(format!("{}: 解析失败: {error}", manifest_path.display()));
                    continue;
                }
            };
            if let Err(error) = manifest.validate() {
                reg.warnings
                    .push(format!("{}: {error}", manifest_path.display()));
                continue;
            }
            if reg.modules.contains_key(&manifest.id) {
                reg.warnings.push(format!(
                    "{}: 模块 id '{}' 重复，已忽略",
                    manifest_path.display(),
                    manifest.id
                ));
                continue;
            }
            reg.modules
                .insert(manifest.id.clone(), InstalledModule { manifest, dir });
        }
        // state.json 损坏时取安全方向：全部视为停用，而不是让所有模块
        // 复活为「默认启用」（被 CrashLoop 自动停用的模块尤其不能回来）。
        if state_corrupt {
            let ids: Vec<String> = reg.modules.keys().cloned().collect();
            for id in ids {
                reg.enabled.insert(id, false);
            }
        }
        reg
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn warnings(&self) -> &[String] {
        &self.warnings
    }

    pub fn list(&self) -> Vec<&InstalledModule> {
        self.modules.values().collect()
    }

    pub fn get(&self, id: &str) -> Option<&InstalledModule> {
        self.modules.get(id)
    }

    /// 未显式设置过 = 启用。`autostart` 只决定应用启动时是否拉起，不影响启用状态。
    pub fn is_enabled(&self, id: &str) -> bool {
        self.enabled.get(id).copied().unwrap_or(true)
    }

    pub fn set_enabled(&mut self, id: &str, on: bool) -> Result<(), String> {
        if !self.modules.contains_key(id) {
            return Err(format!("模块 '{id}' 不存在"));
        }
        self.enabled.insert(id.to_string(), on);
        self.save_state()
    }

    /// 已启用模块的工具（命名空间化，agent 侧看到的名字）。
    pub fn tools(&self) -> Vec<String> {
        self.modules
            .iter()
            .filter(|(id, _)| self.is_enabled(id))
            .flat_map(|(_, module)| module.manifest.namespaced_tools())
            .collect()
    }

    fn state_path(&self) -> PathBuf {
        self.root.join("state.json")
    }

    /// 读取启用状态。返回 true 表示 state.json 解析失败（已备份 .bak）。
    /// 读取 IO 错误不算损坏（可能是瞬时问题），保持默认。
    fn load_state(&mut self) -> bool {
        let path = self.state_path();
        let Ok(text) = fs::read_to_string(&path) else {
            return false;
        };
        match serde_json::from_str::<StateFile>(&text) {
            Ok(state) => {
                self.enabled = state.enabled;
                false
            }
            Err(error) => {
                self.warnings.push(format!(
                    "{}: 解析失败: {error}（已备份为 .bak，本次扫描全部模块按停用处理）",
                    path.display()
                ));
                let _ = fs::rename(&path, path.with_extension("json.bak"));
                true
            }
        }
    }

    fn save_state(&self) -> Result<(), String> {
        fs::create_dir_all(&self.root).map_err(|e| format!("创建模块目录失败: {e}"))?;
        let state = StateFile {
            enabled: self.enabled.clone(),
        };
        let text = serde_json::to_string_pretty(&state).map_err(|e| e.to_string())?;
        fs::write(self.state_path(), text).map_err(|e| format!("写入 state.json 失败: {e}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::manifest::{Contributions, ModuleKind};

    fn write_manifest(root: &Path, id: &str, tools: &[&str], valid: bool) {
        let dir = root.join(id);
        fs::create_dir_all(&dir).unwrap();
        let manifest = if valid {
            format!(
                r#"{{"id":"{id}","name":"{id}","version":"0.1.0","kind":"native",
                    "contributes":{{"tools":[{}]}}}}"#,
                tools
                    .iter()
                    .map(|t| format!("\"{t}\""))
                    .collect::<Vec<_>>()
                    .join(",")
            )
        } else {
            r#"{"id":"BAD ID","name":"x","version":"1","kind":"native"}"#.to_string()
        };
        fs::write(dir.join("module.json"), manifest).unwrap();
    }

    #[test]
    fn scans_valid_and_warns_invalid() {
        let tmp = tempfile::tempdir().unwrap();
        write_manifest(tmp.path(), "office", &["docx_read", "xlsx_read"], true);
        write_manifest(tmp.path(), "broken", &[], false);
        let reg = ModuleRegistry::scan(tmp.path());
        assert_eq!(reg.list().len(), 1);
        assert_eq!(reg.list()[0].manifest.kind, ModuleKind::Native);
        assert_eq!(reg.warnings().len(), 1);
        assert_eq!(reg.tools(), vec!["office.docx_read", "office.xlsx_read"]);
    }

    #[test]
    fn enable_disable_persists() {
        let tmp = tempfile::tempdir().unwrap();
        write_manifest(tmp.path(), "office", &["read"], true);
        let mut reg = ModuleRegistry::scan(tmp.path());
        assert!(reg.is_enabled("office"));
        reg.set_enabled("office", false).unwrap();
        assert!(reg.tools().is_empty());

        let reg2 = ModuleRegistry::scan(tmp.path());
        assert!(!reg2.is_enabled("office"));

        let mut reg2 = reg2;
        reg2.set_enabled("office", true).unwrap();
        assert!(ModuleRegistry::scan(tmp.path()).is_enabled("office"));
    }

    #[test]
    fn missing_root_is_empty_not_error() {
        let reg = ModuleRegistry::scan(std::env::temp_dir().join("hx-module-nope-xyz"));
        assert!(reg.list().is_empty());
        assert!(reg.warnings().is_empty());
    }

    #[test]
    fn duplicate_id_keeps_first_and_warns() {
        let tmp = tempfile::tempdir().unwrap();
        // 两个目录声明同一个 id（id 至少 2 字符，见 valid_id）
        write_manifest(tmp.path(), "alpha", &["read"], true);
        let dup = tmp.path().join("b");
        fs::create_dir_all(&dup).unwrap();
        fs::copy(
            tmp.path().join("alpha/module.json"),
            dup.join("module.json"),
        )
        .unwrap();
        let reg = ModuleRegistry::scan(tmp.path());
        assert_eq!(reg.list().len(), 1);
        assert_eq!(reg.warnings().len(), 1);
    }

    #[test]
    fn contributions_default_empty() {
        let c = Contributions::default();
        assert!(c.tools.is_empty() && c.views.is_empty());
    }
}
