//! 安装管线：把模块从本地目录 / zip / URL / GitHub Release 装进模块目录。
//!
//! 与 UI 无关，可单独验收。安全边界在这里，不在 UI：
//! - zip 条目必须落在模块目录内（`enclosed_name`，拒绝 `..` 与绝对路径）；
//! - 清单必须通过 `ModuleManifest::validate`；
//! - 给了 `sha256` 就必须匹配；
//! - 目标是「替换式安装」：旧目录先移入 `.old/`，新目录就位后再清理。
//!
//! 网络只做最简单的阻塞 GET（ureq）；GitHub 走 Releases API。

use std::collections::BTreeMap;
use std::fs;
use std::io::{Cursor, Read, Take};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::manifest::ModuleManifest;

/// 下载抽象：测试用内存实现，生产用 ureq。
pub trait Downloader {
    fn get(&self, url: &str) -> Result<Vec<u8>, String>;
}

/// 下载大小上限（与解压上限对齐）。
const MAX_DOWNLOAD_BYTES: u64 = 512 * 1024 * 1024;

pub struct HttpDownloader {
    agent: ureq::Agent,
}

impl Default for HttpDownloader {
    fn default() -> Self {
        Self::new()
    }
}

impl HttpDownloader {
    pub fn new() -> Self {
        Self {
            agent: ureq::AgentBuilder::new()
                .timeout_connect(Duration::from_secs(30))
                .timeout_read(Duration::from_secs(120))
                .build(),
        }
    }
}

impl Downloader for HttpDownloader {
    fn get(&self, url: &str) -> Result<Vec<u8>, String> {
        let response = self
            .agent
            .get(url)
            .set("User-Agent", "hx-module/0.1")
            .call()
            .map_err(|e| format!("GET {url}: {e}"))?;
        let mut bytes = Vec::new();
        let mut reader: Take<_> = response
            .into_reader()
            .take(MAX_DOWNLOAD_BYTES.saturating_add(1));
        reader
            .read_to_end(&mut bytes)
            .map_err(|e| format!("读取 {url}: {e}"))?;
        if bytes.len() as u64 > MAX_DOWNLOAD_BYTES {
            return Err(format!(
                "下载 {url} 超过上限（{} MiB）",
                MAX_DOWNLOAD_BYTES / 1024 / 1024
            ));
        }
        Ok(bytes)
    }
}

#[derive(Debug, Clone)]
pub enum Source {
    LocalDir(PathBuf),
    LocalZip(PathBuf),
    Url {
        url: String,
        sha256: Option<String>,
    },
    Github {
        repo: String,
        asset: String,
        sha256: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstalledRecord {
    pub id: String,
    pub version: String,
    pub installed_at: u64,
    pub source: String,
    #[serde(default)]
    pub sha256: Option<String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct InstalledFile {
    #[serde(default)]
    modules: BTreeMap<String, InstalledRecord>,
}

pub struct Installer<'a> {
    root: PathBuf,
    downloader: &'a dyn Downloader,
}

impl<'a> Installer<'a> {
    pub fn new(root: impl Into<PathBuf>, downloader: &'a dyn Downloader) -> Self {
        Self {
            root: root.into(),
            downloader,
        }
    }

    pub fn install(&self, source: &Source) -> Result<InstalledRecord, String> {
        match source {
            Source::LocalDir(dir) => self.install_dir(dir),
            Source::LocalZip(zip) => {
                let bytes = fs::read(zip).map_err(|e| format!("读取 {}: {e}", zip.display()))?;
                self.install_zip(&bytes)
            }
            Source::Url { url, sha256 } => {
                let bytes = self.downloader.get(url)?;
                verify_sha256(&bytes, sha256.as_deref())?;
                self.install_zip(&bytes)
            }
            Source::Github {
                repo,
                asset,
                sha256,
            } => {
                let url = github_asset_url(self.downloader, repo, asset)?;
                let bytes = self.downloader.get(&url)?;
                verify_sha256(&bytes, sha256.as_deref())?;
                self.install_zip(&bytes)
            }
        }
    }

    fn install_dir(&self, source: &Path) -> Result<InstalledRecord, String> {
        let staging = self.staging_dir()?;
        copy_dir(source, &staging)?;
        self.finish(staging, format!("local:{}", source.display()), None)
    }

    fn install_zip(&self, bytes: &[u8]) -> Result<InstalledRecord, String> {
        let staging = self.staging_dir()?;
        extract_zip(bytes, &staging)?;
        self.finish(staging, "zip".to_string(), Some(hex_sha256(bytes)))
    }

    /// 校验 → 换位 → 记账。失败时清理 staging，不留下半个模块。
    fn finish(
        &self,
        staging: PathBuf,
        source: String,
        sha256: Option<String>,
    ) -> Result<InstalledRecord, String> {
        let result = self.finish_inner(&staging, source, sha256);
        if result.is_err() {
            let _ = fs::remove_dir_all(&staging);
        }
        result
    }

    fn finish_inner(
        &self,
        staging: &Path,
        source: String,
        sha256: Option<String>,
    ) -> Result<InstalledRecord, String> {
        let package_root = find_package_root(staging)?;
        let manifest_path = package_root.join("module.json");
        let text = fs::read_to_string(&manifest_path)
            .map_err(|e| format!("读取 {}: {e}", manifest_path.display()))?;
        let manifest: ModuleManifest = serde_json::from_str(&text)
            .map_err(|e| format!("{} 解析失败: {e}", manifest_path.display()))?;
        manifest.validate()?;

        let dest = self.root.join(&manifest.id);
        let old = self
            .root
            .join(".old")
            .join(format!("{}-{}", manifest.id, now_secs()));
        if dest.exists() {
            fs::create_dir_all(old.parent().unwrap()).map_err(|e| e.to_string())?;
            fs::rename(&dest, &old).map_err(|e| format!("备份旧版本失败: {e}"))?;
        }
        if let Err(error) = fs::rename(&package_root, &dest) {
            // 回滚：旧版本放回去，避免「更新失败 = 模块消失」。
            if old.exists() {
                if let Err(rollback_error) = fs::rename(&old, &dest) {
                    tracing::warn!(
                        from = %old.display(),
                        to = %dest.display(),
                        %rollback_error,
                        "回滚旧版本失败"
                    );
                }
            }
            return Err(format!("安装到 {} 失败: {error}", dest.display()));
        }
        if staging.exists() {
            let _ = fs::remove_dir_all(staging);
        }
        let _ = fs::remove_dir_all(&old);

        let record = InstalledRecord {
            id: manifest.id.clone(),
            version: manifest.version.clone(),
            installed_at: now_secs(),
            source,
            sha256,
        };
        self.remember(&record)?;
        Ok(record)
    }

    pub fn uninstall(&self, id: &str) -> Result<(), String> {
        if !crate::manifest::valid_id(id) {
            return Err(format!("模块 id '{id}' 不合法，拒绝卸载"));
        }
        let dir = self.root.join(id);
        if dir.exists() {
            fs::remove_dir_all(&dir).map_err(|e| format!("删除 {}: {e}", dir.display()))?;
        }
        let mut file = self.installed_file()?;
        file.modules.remove(id);
        self.write_installed(&file)
    }

    pub fn installed(&self) -> Vec<InstalledRecord> {
        match self.installed_file() {
            Ok(file) => file.modules.into_values().collect(),
            Err(error) => {
                tracing::warn!(%error, "读取安装记录失败");
                Vec::new()
            }
        }
    }

    fn staging_dir(&self) -> Result<PathBuf, String> {
        let dir = self
            .root
            .join(".staging")
            .join(format!("install-{}", now_secs_nanos()));
        fs::create_dir_all(&dir).map_err(|e| format!("创建 staging: {e}"))?;
        Ok(dir)
    }

    fn installed_path(&self) -> PathBuf {
        self.root.join("installed.json")
    }

    /// 读取安装记录。文件不存在 = 空记录；**解析失败**时备份 .bak 后从空记录
    /// 重建（历史数据保留在 .bak 里，不静默丢失）；**读取失败**（权限/占用等
    /// 瞬时错误）时返回错误，绝不用空表覆盖可能完好的文件。
    fn installed_file(&self) -> Result<InstalledFile, String> {
        let path = self.installed_path();
        let text = match fs::read_to_string(&path) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(InstalledFile::default());
            }
            Err(error) => return Err(format!("读取 {}: {error}", path.display())),
        };
        match serde_json::from_str::<InstalledFile>(&text) {
            Ok(file) => Ok(file),
            Err(error) => {
                tracing::warn!(
                    path = %path.display(),
                    %error,
                    "installed.json 解析失败，原文件已备份为 .bak"
                );
                let backup = path.with_extension("json.bak");
                fs::rename(&path, &backup)
                    .map_err(|backup_error| {
                        format!(
                            "备份 {} 失败: {backup_error}（拒绝用空记录覆盖）",
                            path.display()
                        )
                    })?;
                Ok(InstalledFile::default())
            }
        }
    }

    fn remember(&self, record: &InstalledRecord) -> Result<(), String> {
        let mut file = self.installed_file()?;
        file.modules.insert(record.id.clone(), record.clone());
        self.write_installed(&file)
    }

    fn write_installed(&self, file: &InstalledFile) -> Result<(), String> {
        fs::create_dir_all(&self.root).map_err(|e| e.to_string())?;
        let text = serde_json::to_string_pretty(file).map_err(|e| e.to_string())?;
        fs::write(self.installed_path(), text).map_err(|e| format!("写入 installed.json: {e}"))
    }
}

/// 解压后模块可能套了一层目录（GitHub 的 `repo-1.2.3/`）。
fn find_package_root(staging: &Path) -> Result<PathBuf, String> {
    if staging.join("module.json").is_file() {
        return Ok(staging.to_path_buf());
    }
    let mut candidates = Vec::new();
    for entry in fs::read_dir(staging).map_err(|e| e.to_string())?.flatten() {
        let path = entry.path();
        if path.is_dir() && path.join("module.json").is_file() {
            candidates.push(path);
        }
    }
    match candidates.len() {
        1 => Ok(candidates.pop().unwrap()),
        0 => Err("包里没有 module.json".into()),
        _ => Err("包里有多个 module.json，无法确定根目录".into()),
    }
}

fn copy_dir(from: &Path, to: &Path) -> Result<(), String> {
    fs::create_dir_all(to).map_err(|e| e.to_string())?;
    for entry in fs::read_dir(from).map_err(|e| e.to_string())?.flatten() {
        let src = entry.path();
        let dst = to.join(entry.file_name());
        if src.is_dir() {
            copy_dir(&src, &dst)?;
        } else {
            fs::copy(&src, &dst).map_err(|e| format!("复制 {}: {e}", src.display()))?;
        }
    }
    Ok(())
}

fn extract_zip(bytes: &[u8], staging: &Path) -> Result<(), String> {
    const MAX_ENTRIES: usize = 10_000;
    const MAX_TOTAL_UNCOMPRESSED: u64 = 512 * 1024 * 1024;

    let mut archive =
        zip::ZipArchive::new(Cursor::new(bytes)).map_err(|e| format!("zip 解析失败: {e}"))?;
    if archive.len() > MAX_ENTRIES {
        return Err(format!(
            "zip 条目过多（{} 个，上限 {MAX_ENTRIES}）",
            archive.len()
        ));
    }
    let mut total_uncompressed: u64 = 0;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let Some(relative) = entry.enclosed_name() else {
            return Err(format!(
                "zip 条目越界（拒绝 .. 或绝对路径）: {}",
                entry.name()
            ));
        };
        let out = staging.join(relative);
        if entry.is_dir() {
            fs::create_dir_all(&out).map_err(|e| e.to_string())?;
            continue;
        }
        if let Some(parent) = out.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let mut file =
            fs::File::create(&out).map_err(|e| format!("创建 {}: {e}", out.display()))?;
        let written = std::io::copy(&mut entry, &mut file).map_err(|e| e.to_string())?;
        total_uncompressed = total_uncompressed.saturating_add(written);
        if total_uncompressed > MAX_TOTAL_UNCOMPRESSED {
            return Err(format!(
                "zip 解压后体积超过上限（{} MiB）",
                MAX_TOTAL_UNCOMPRESSED / 1024 / 1024
            ));
        }
    }
    Ok(())
}

/// `repo` → `owner/name`；`asset` 支持 `*` 通配（例如 `*windows*.zip`）。
pub fn github_asset_url(
    downloader: &dyn Downloader,
    repo: &str,
    asset: &str,
) -> Result<String, String> {
    let url = format!("https://api.github.com/repos/{repo}/releases/latest");
    let bytes = downloader.get(&url)?;
    let release: Value =
        serde_json::from_slice(&bytes).map_err(|e| format!("GitHub release JSON: {e}"))?;
    pick_asset(&release, asset).ok_or_else(|| {
        format!("{repo} 的最新 release 里没有匹配 '{asset}' 的资产（可在 Release 页确认命名）")
    })
}

pub fn pick_asset(release: &Value, pattern: &str) -> Option<String> {
    release
        .get("assets")?
        .as_array()?
        .iter()
        .find(|asset| {
            asset
                .get("name")
                .and_then(Value::as_str)
                .map(|name| glob_match(pattern, name))
                .unwrap_or(false)
        })
        .and_then(|asset| asset.get("browser_download_url"))
        .and_then(Value::as_str)
        .map(str::to_string)
}

fn glob_match(pattern: &str, name: &str) -> bool {
    let parts: Vec<&str> = pattern.split('*').collect();
    if parts.len() == 1 {
        return pattern == name;
    }
    let mut rest = name;
    for (index, part) in parts.iter().enumerate() {
        if part.is_empty() {
            continue;
        }
        if index == 0 {
            let Some(after) = rest.strip_prefix(part) else {
                return false;
            };
            rest = after;
        } else if index == parts.len() - 1 {
            return rest.ends_with(part);
        } else if let Some(position) = rest.find(part) {
            rest = &rest[position + part.len()..];
        } else {
            return false;
        }
    }
    true
}

fn verify_sha256(bytes: &[u8], expected: Option<&str>) -> Result<(), String> {
    let Some(expected) = expected else {
        return Ok(());
    };
    let actual = hex_sha256(bytes);
    if !actual.eq_ignore_ascii_case(expected) {
        return Err(format!("sha256 不匹配：期望 {expected}，实际 {actual}"));
    }
    Ok(())
}

fn hex_sha256(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for byte in digest {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn now_secs_nanos() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ModuleRegistry;

    struct MemoryDownloader(std::collections::HashMap<String, Vec<u8>>);

    impl Downloader for MemoryDownloader {
        fn get(&self, url: &str) -> Result<Vec<u8>, String> {
            self.0
                .get(url)
                .cloned()
                .ok_or_else(|| format!("no fixture for {url}"))
        }
    }

    fn write_module(dir: &Path, id: &str, version: &str) {
        fs::create_dir_all(dir).unwrap();
        fs::write(
            dir.join("module.json"),
            format!(r#"{{"id":"{id}","name":"{id}","version":"{version}","kind":"native"}}"#),
        )
        .unwrap();
    }

    #[test]
    fn installs_from_local_dir() {
        let src = tempfile::tempdir().unwrap();
        write_module(src.path(), "alpha", "0.1.0");
        let dest = tempfile::tempdir().unwrap();
        let dl = MemoryDownloader(Default::default());
        let installer = Installer::new(dest.path(), &dl);
        let record = installer
            .install(&Source::LocalDir(src.path().to_path_buf()))
            .unwrap();
        assert_eq!(record.id, "alpha");
        assert!(dest.path().join("alpha/module.json").is_file());
        let registry = ModuleRegistry::scan(dest.path());
        assert_eq!(registry.list().len(), 1);
        assert_eq!(installer.installed().len(), 1);
    }

    fn zip_with(entries: &[(&str, &str)]) -> Vec<u8> {
        use std::io::Write;
        let mut buffer = Cursor::new(Vec::new());
        {
            let mut writer = zip::ZipWriter::new(&mut buffer);
            let options = zip::write::SimpleFileOptions::default();
            for (name, content) in entries {
                writer.start_file(*name, options).unwrap();
                writer.write_all(content.as_bytes()).unwrap();
            }
            writer.finish().unwrap();
        }
        buffer.into_inner()
    }

    #[test]
    fn installs_zip_with_single_top_dir() {
        let bytes = zip_with(&[(
            "pkg-1.0/module.json",
            r#"{"id":"beta","name":"beta","version":"1.0.0","kind":"native"}"#,
        )]);
        let dest = tempfile::tempdir().unwrap();
        let dl = MemoryDownloader(Default::default());
        let installer = Installer::new(dest.path(), &dl);
        // LocalZip 走文件；这里直接验证 bytes 路径
        let record = installer.install_zip(&bytes).unwrap();
        assert_eq!(record.id, "beta");
        assert!(dest.path().join("beta/module.json").is_file());
    }

    #[test]
    fn rejects_zip_traversal() {
        let bytes = zip_with(&[("../evil.txt", "x")]);
        let dest = tempfile::tempdir().unwrap();
        let dl = MemoryDownloader(Default::default());
        let installer = Installer::new(dest.path(), &dl);
        let error = installer.install_zip(&bytes).unwrap_err();
        assert!(error.contains("越界"), "{error}");
        assert!(!dest.path().parent().unwrap().join("evil.txt").exists());
    }

    #[test]
    fn rejects_uninstall_id_traversal() {
        let root = tempfile::tempdir().unwrap();
        let victim = root.path().join("victim");
        fs::create_dir_all(&victim).unwrap();
        let modules = root.path().join("modules");
        fs::create_dir_all(&modules).unwrap();
        let dl = MemoryDownloader(Default::default());
        let installer = Installer::new(&modules, &dl);

        let error = installer.uninstall("../victim").unwrap_err();
        assert!(error.contains("不合法"), "{error}");
        assert!(victim.exists());
    }

    #[test]
    fn sha256_mismatch_is_rejected() {
        let bytes = zip_with(&[(
            "module.json",
            r#"{"id":"gamma","name":"gamma","version":"1.0.0","kind":"native"}"#,
        )]);
        let dest = tempfile::tempdir().unwrap();
        let dl = MemoryDownloader(Default::default());
        let installer = Installer::new(dest.path(), &dl);
        let error = installer
            .install(&Source::Url {
                url: "https://example.invalid/x.zip".into(),
                sha256: Some("deadbeef".into()),
            })
            .err();
        // 下载器里没这个 URL，先命中下载失败；用带 fixture 的下载器再验一次。
        assert!(error.unwrap().contains("no fixture"));
        let mut map = std::collections::HashMap::new();
        map.insert("https://example.invalid/x.zip".to_string(), bytes);
        let dl = MemoryDownloader(map);
        let installer = Installer::new(dest.path(), &dl);
        let error = installer
            .install(&Source::Url {
                url: "https://example.invalid/x.zip".into(),
                sha256: Some("deadbeef".into()),
            })
            .unwrap_err();
        assert!(error.contains("sha256"), "{error}");
    }

    #[test]
    fn update_replaces_old_version() {
        let dest = tempfile::tempdir().unwrap();
        let dl = MemoryDownloader(Default::default());
        let installer = Installer::new(dest.path(), &dl);
        let v1 = tempfile::tempdir().unwrap();
        write_module(v1.path(), "delta", "0.1.0");
        installer
            .install(&Source::LocalDir(v1.path().to_path_buf()))
            .unwrap();
        let v2 = tempfile::tempdir().unwrap();
        write_module(v2.path(), "delta", "0.2.0");
        installer
            .install(&Source::LocalDir(v2.path().to_path_buf()))
            .unwrap();
        let registry = ModuleRegistry::scan(dest.path());
        assert_eq!(registry.get("delta").unwrap().manifest.version, "0.2.0");
        assert_eq!(installer.installed().len(), 1);
    }

    #[test]
    fn uninstall_removes_dir_and_record() {
        let dest = tempfile::tempdir().unwrap();
        let dl = MemoryDownloader(Default::default());
        let installer = Installer::new(dest.path(), &dl);
        let src = tempfile::tempdir().unwrap();
        write_module(src.path(), "epsilon", "1.0.0");
        installer
            .install(&Source::LocalDir(src.path().to_path_buf()))
            .unwrap();
        installer.uninstall("epsilon").unwrap();
        assert!(!dest.path().join("epsilon").exists());
        assert!(installer.installed().is_empty());
    }

    #[test]
    fn picks_github_asset_by_glob() {
        let release = serde_json::json!({
            "assets": [
                { "name": "tool-linux.tar.gz", "browser_download_url": "https://x/linux" },
                { "name": "tool-windows-x64.zip", "browser_download_url": "https://x/win" }
            ]
        });
        assert_eq!(
            pick_asset(&release, "*windows*.zip"),
            Some("https://x/win".to_string())
        );
        assert_eq!(pick_asset(&release, "*.msi"), None);
    }

    #[test]
    fn glob_matching() {
        assert!(glob_match("*.zip", "a.zip"));
        assert!(glob_match("a*zip", "a.zip"));
        assert!(!glob_match("*.zip", "a.tar.gz"));
        assert!(!glob_match("*.zip", "zip"));
        assert!(!glob_match("*.zip", "a.zip.bak"));
        assert!(glob_match("exact", "exact"));
        assert!(!glob_match("exact", "exactly"));
    }
}
