//! `hx-mcp-bridge`：把模块宿主包装成一个 MCP server（stdio）。
//!
//! goose 的 `session/new.mcpServers` 只认识「命令行启动的 MCP server」，
//! 所以宿主在进程内时，由这个桥接进程替它出面：
//!
//! ```text
//! goose ──stdin/stdout──▶ hx-mcp-bridge ──RPC──▶ 各模块进程
//! ```
//!
//! M1 的桥接进程自己持有模块宿主（扫描 + 连接 + 路由）；等 GPUI 应用内
//! 的宿主服务起来后，这里会改成「连本机宿主」的薄代理，协议不变。
//!
//! 用法：
//! ```text
//! hx-mcp-bridge --modules <模块目录>
//! ```

use std::io::{BufRead, Write};

use hx_module::mcp::handle_line;
use hx_module::{Host, ModuleRegistry};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut dir = "modules".to_string();
    let mut i = 0;
    while i < args.len() {
        if args[i] == "--modules" {
            if let Some(value) = args.get(i + 1) {
                dir = value.clone();
            }
            i += 2;
            continue;
        }
        i += 1;
    }

    let registry = ModuleRegistry::scan(&dir);
    for warning in registry.warnings() {
        eprintln!("[hx-mcp-bridge] {warning}");
    }
    let mut host = Host::new(registry);
    host.connect_enabled();
    for (id, error) in host.errors() {
        eprintln!("[hx-mcp-bridge] 模块 {id} 未能连接: {error}");
    }

    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        if let Some(response) = handle_line(&mut host, &line) {
            let _ = stdout.write_all(response.to_string().as_bytes());
            let _ = stdout.write_all(b"\n");
            let _ = stdout.flush();
        }
    }
    host.stop_all();
}
