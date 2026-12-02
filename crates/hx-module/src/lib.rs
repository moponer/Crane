//! 模块系统：清单、注册表、进程生命周期。
//!
//! M1 的核心层。与 UI/ACP 无关，可单独测试：
//! - [`manifest`]：`module.json` 的类型与校验；
//! - [`registry`]：扫描模块目录、启用/停用（持久化）、工具命名空间；
//! - [`lifecycle`]：进程模块的启停、崩溃重启、连续崩溃自动停用。

pub mod host;
pub mod install;
pub mod lifecycle;
pub mod manifest;
pub mod mcp;
pub mod registry;
pub mod rpc;

pub use host::{Host, HostTool};
pub use install::{Downloader, HttpDownloader, InstalledRecord, Installer, Source};
pub use lifecycle::{Event, Status, Supervisor};
pub use manifest::{Capabilities, Contributions, Entry, ModuleKind, ModuleManifest};
pub use registry::{InstalledModule, ModuleRegistry};
pub use rpc::{CallResult, ModuleClient, ModuleInfo, ModuleRpcError, ToolSpec};
