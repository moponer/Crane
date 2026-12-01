use etcetera::{choose_app_strategy, AppStrategy, AppStrategyArgs};
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::Once;

pub struct Paths;

// 引擎品牌化（2026-11-29）：配置/数据目录从上游 `Block/goose` 迁到 `Crane/crane`。
// 目录名是用户可见的（%APPDATA%\Crane\crane），因此随品牌改；crate 名与
// `GOOSE_*` 环境变量不动，保持与上游合并成本最小。
const LEGACY_TOP: &str = "Block";
const LEGACY_AUTHOR: &str = "Block";
const LEGACY_APP: &str = "goose";
const TOP: &str = "dev.crane";
const AUTHOR: &str = "Crane";
const APP: &str = "crane";

static MIGRATE_LEGACY: Once = Once::new();

impl Paths {
    fn get_dir(dir_type: DirType) -> PathBuf {
        if let Some(base) = Self::path_root() {
            match dir_type {
                DirType::Config => base.join("config"),
                DirType::Data => base.join("data"),
                DirType::State => base.join("state"),
                DirType::Plugins => base.join(".agents").join("plugins"),
                DirType::Agents => base.join(".agents").join("agents"),
                DirType::AgentsHome => base.join(".agents"),
            }
        } else {
            MIGRATE_LEGACY.call_once(Self::migrate_legacy_dirs);
            let strategy = Self::current_strategy();
            match dir_type {
                DirType::Config => strategy.config_dir(),
                DirType::Data => strategy.data_dir(),
                DirType::State => strategy.state_dir().unwrap_or(strategy.data_dir()),
                DirType::Plugins => strategy.home_dir().join(".agents").join("plugins"),
                DirType::Agents => strategy.home_dir().join(".agents").join("agents"),
                DirType::AgentsHome => strategy.home_dir().join(".agents"),
            }
        }
    }

    fn current_strategy() -> impl AppStrategy {
        choose_app_strategy(AppStrategyArgs {
            top_level_domain: TOP.to_string(),
            author: AUTHOR.to_string(),
            app_name: APP.to_string(),
        })
        .expect("Crane requires a home dir")
    }

    fn legacy_strategy() -> Option<impl AppStrategy> {
        choose_app_strategy(AppStrategyArgs {
            top_level_domain: LEGACY_TOP.to_string(),
            author: LEGACY_AUTHOR.to_string(),
            app_name: LEGACY_APP.to_string(),
        })
        .ok()
    }

    /// 首次以新品牌启动时，把旧 `goose` 的 config/data/state 目录整体改名到
    /// `crane` 下，保留会话、密钥与 provider 配置。同名目录已存在则不覆盖。
    fn migrate_legacy_dirs() {
        let Some(legacy) = Self::legacy_strategy() else {
            return;
        };
        let current = Self::current_strategy();
        let pairs = [
            (legacy.config_dir(), current.config_dir()),
            (legacy.data_dir(), current.data_dir()),
            (
                legacy.state_dir().unwrap_or_else(|| legacy.data_dir()),
                current.state_dir().unwrap_or_else(|| current.data_dir()),
            ),
        ];
        for (old, new) in pairs {
            if old == new || new.exists() || !old.exists() {
                continue;
            }
            if let Some(parent) = new.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            match std::fs::rename(&old, &new) {
                Ok(()) => {
                    // 迁移后清掉空的旧目录壳（如 %APPDATA%\Block\goose）；非空则保留。
                    let _ = std::fs::remove_dir(&old);
                }
                Err(err) => {
                    tracing::warn!(
                        error = %err,
                        from = %old.display(),
                        to = %new.display(),
                        "failed to migrate legacy goose directory"
                    );
                }
            }
        }
    }

    pub(crate) fn path_root() -> Option<PathBuf> {
        Self::validated_path_root(std::env::var_os("GOOSE_PATH_ROOT"))
    }

    fn validated_path_root(value: Option<OsString>) -> Option<PathBuf> {
        value.map(PathBuf::from).filter(|path| path.is_absolute())
    }

    pub fn config_dir() -> PathBuf {
        Self::get_dir(DirType::Config)
    }

    pub fn data_dir() -> PathBuf {
        Self::get_dir(DirType::Data)
    }

    pub fn state_dir() -> PathBuf {
        Self::get_dir(DirType::State)
    }

    pub fn plugins_dir() -> PathBuf {
        Self::get_dir(DirType::Plugins)
    }

    pub fn agents_dir() -> PathBuf {
        Self::get_dir(DirType::Agents)
    }

    pub fn agents_home_dir() -> PathBuf {
        Self::get_dir(DirType::AgentsHome)
    }

    pub fn in_agents_home_dir(subpath: &str) -> PathBuf {
        Self::agents_home_dir().join(subpath)
    }

    pub fn in_state_dir(subpath: &str) -> PathBuf {
        Self::state_dir().join(subpath)
    }

    pub fn in_config_dir(subpath: &str) -> PathBuf {
        Self::config_dir().join(subpath)
    }

    pub fn in_data_dir(subpath: &str) -> PathBuf {
        Self::data_dir().join(subpath)
    }
}

enum DirType {
    Config,
    Data,
    State,
    Plugins,
    Agents,
    AgentsHome,
}

#[cfg(test)]
mod tests {
    use super::Paths;
    use std::ffi::OsString;

    #[test]
    fn path_root_requires_an_absolute_path() {
        assert_eq!(Paths::validated_path_root(None), None);
        assert_eq!(Paths::validated_path_root(Some(OsString::new())), None);
        assert_eq!(
            Paths::validated_path_root(Some(OsString::from("relative/root"))),
            None
        );

        let absolute = std::env::current_dir()
            .unwrap()
            .join("nonexistent-goose-root");
        assert_eq!(
            Paths::validated_path_root(Some(absolute.clone().into_os_string())),
            Some(absolute)
        );
    }
}
