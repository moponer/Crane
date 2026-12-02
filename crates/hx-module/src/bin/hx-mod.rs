//! `hx-mod`：模块系统的命令行验证工具（不依赖 GPUI）。
//!
//! 用法：
//! ```text
//! hx-mod <模块目录> list
//! hx-mod <模块目录> enable  <id>
//! hx-mod <模块目录> disable <id>
//! hx-mod <模块目录> run     <id> [秒数]
//! hx-mod <模块目录> install-local  <目录>
//! hx-mod <模块目录> install-zip    <zip 文件>
//! hx-mod <模块目录> install-url    <url> [sha256]
//! hx-mod <模块目录> install-github <owner/repo> <资产通配> [sha256]
//! hx-mod <模块目录> uninstall <id>
//! ```

use std::time::Duration;

use hx_module::{ModuleRegistry, Supervisor};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.len() < 2 {
        eprintln!(
            "用法: hx-mod <模块目录> list|enable|disable|run|install-local|install-zip|install-url|install-github|uninstall ..."
        );
        std::process::exit(2);
    }
    let dir = &args[0];
    let cmd = args[1].as_str();
    let mut registry = ModuleRegistry::scan(dir);
    for warning in registry.warnings() {
        eprintln!("[warn] {warning}");
    }

    match cmd {
        "list" => {
            let items = registry.list();
            if items.is_empty() {
                println!("（{dir} 下没有模块）");
                return;
            }
            for module in items {
                let enabled = registry.is_enabled(&module.manifest.id);
                let tools = module.manifest.namespaced_tools();
                println!(
                    "{:<12} {:<8} {:<9} {}  {}",
                    module.manifest.id,
                    module.manifest.version,
                    match module.manifest.kind {
                        hx_module::ModuleKind::Native => "native",
                        hx_module::ModuleKind::Process => "process",
                        hx_module::ModuleKind::Mcp => "mcp",
                    },
                    if enabled { "启用" } else { "停用" },
                    tools.join(", ")
                );
            }
        }
        "enable" | "disable" => {
            let id = args.get(2).cloned().unwrap_or_default();
            registry
                .set_enabled(&id, cmd == "enable")
                .unwrap_or_else(|e| {
                    eprintln!("{e}");
                    std::process::exit(1);
                });
            println!("{id}: {}", if cmd == "enable" { "启用" } else { "停用" });
        }
        "install-local" | "install-zip" | "install-url" | "install-github" => {
            let downloader = hx_module::HttpDownloader::new();
            let installer = hx_module::Installer::new(dir.clone(), &downloader);
            let target = args.get(2).cloned().unwrap_or_default();
            let source = match cmd {
                "install-local" => hx_module::Source::LocalDir(target.clone().into()),
                "install-zip" => hx_module::Source::LocalZip(target.clone().into()),
                "install-url" => hx_module::Source::Url {
                    url: target,
                    sha256: args.get(3).cloned(),
                },
                _ => hx_module::Source::Github {
                    repo: target,
                    asset: args.get(3).cloned().unwrap_or_default(),
                    sha256: args.get(4).cloned(),
                },
            };
            match installer.install(&source) {
                Ok(record) => println!(
                    "已安装 {} {}（{}）",
                    record.id, record.version, record.source
                ),
                Err(error) => {
                    eprintln!("{error}");
                    std::process::exit(1);
                }
            }
        }
        "uninstall" => {
            let id = args.get(2).cloned().unwrap_or_default();
            let downloader = hx_module::HttpDownloader::new();
            let installer = hx_module::Installer::new(dir.clone(), &downloader);
            match installer.uninstall(&id) {
                Ok(()) => println!("{id}: 已卸载"),
                Err(error) => {
                    eprintln!("{error}");
                    std::process::exit(1);
                }
            }
        }
        "run" => {
            let id = args.get(2).cloned().unwrap_or_default();
            let secs: u64 = args.get(3).and_then(|s| s.parse().ok()).unwrap_or(2);
            let Some(module) = registry.get(&id).cloned() else {
                eprintln!("模块 '{id}' 不存在");
                std::process::exit(1);
            };
            let mut sup = Supervisor::default();
            match sup.start(&module) {
                Ok(pid) => println!("{id}: 已启动 pid={pid}"),
                Err(e) => {
                    eprintln!("{e}");
                    std::process::exit(1);
                }
            }
            let deadline = std::time::Instant::now() + Duration::from_secs(secs);
            while std::time::Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(150));
                for event in sup.poll() {
                    println!("{event:?}");
                }
            }
            println!("状态: {:?}", sup.status(&id));
            let _ = sup.stop(&id);
        }
        other => {
            eprintln!("未知命令: {other}");
            std::process::exit(2);
        }
    }
}
