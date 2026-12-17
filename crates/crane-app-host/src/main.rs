//! Crane 应用独立运行时（P0 PoC）。
//!
//! 用法：`crane-app-host <app.html>`
//!
//! 用系统 WebView2 打开一个原生窗口：壳页面（`shell.html`）通过 iframe 装载应用 HTML，
//! 把应用发给 `window.parent` 的 JSON-RPC 请求转发到 Rust 侧，并实现 Crane 桌面端
//! 已有的 `crane/fs/*` 宿主桥方法。

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::borrow::Cow;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::UNIX_EPOCH;

use base64::Engine as _;
use serde_json::{json, Value};
use tao::dpi::LogicalSize;
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::window::{ResizeDirection, WindowBuilder};
use wry::http::Response;
use wry::{WebContext, WebViewBuilder};

const SHELL_HTML: &str = include_str!("shell.html");
const MAX_FILE_BYTES: u64 = 256 * 1024 * 1024;
const MAX_TOTAL_BYTES: u64 = 512 * 1024 * 1024;
const IMAGE_EXTS: &[&str] = &["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg"];

enum UserEvent {
    Rpc { id: Value, method: String, params: Value },
    Reply { payload: Value },
    Window(WindowCmd),
}

enum WindowCmd {
    Minimize,
    MaximizeToggle,
    Close,
    Drag,
    Resize(ResizeDirection),
}

/// WebView2 用户数据目录放到 %LOCALAPPDATA%\Crane\AppHost\<应用名>，
/// 避免在 exe 旁边生成 `<exe>.WebView2`（只读目录/分发目录会失败）。
fn webview_data_dir(app_name: &str) -> PathBuf {
    let safe: String = app_name
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let safe = safe.trim();
    let leaf = if safe.is_empty() { "app" } else { safe };
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    let dir = base.join("Crane").join("AppHost").join(leaf);
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn parse_resize_direction(arg: &str) -> Option<ResizeDirection> {
    Some(match arg {
        "North" => ResizeDirection::North,
        "South" => ResizeDirection::South,
        "East" => ResizeDirection::East,
        "West" => ResizeDirection::West,
        "NorthEast" => ResizeDirection::NorthEast,
        "NorthWest" => ResizeDirection::NorthWest,
        "SouthEast" => ResizeDirection::SouthEast,
        "SouthWest" => ResizeDirection::SouthWest,
        _ => return None,
    })
}

struct AppMeta {
    name: String,
    width: f64,
    height: f64,
}

fn parse_meta(html: &str) -> AppMeta {
    let mut meta = AppMeta {
        name: "Crane 应用".to_string(),
        width: 1080.0,
        height: 800.0,
    };
    let marker = "application/ld+json";
    let Some(pos) = html.find(marker) else {
        return meta;
    };
    let Some(start) = html[pos..].find('>').map(|i| pos + i + 1) else {
        return meta;
    };
    let Some(end_rel) = html[start..].find("</script>") else {
        return meta;
    };
    let raw = &html[start..start + end_rel];
    let Ok(v) = serde_json::from_str::<Value>(raw) else {
        return meta;
    };
    if let Some(name) = v.get("name").and_then(|x| x.as_str()).filter(|s| !s.trim().is_empty()) {
        meta.name = name.trim().to_string();
    }
    if let Some(w) = v.get("width").and_then(|x| x.as_f64()).filter(|w| *w >= 320.0) {
        meta.width = w;
    }
    if let Some(h) = v.get("height").and_then(|x| x.as_f64()).filter(|h| *h >= 240.0) {
        meta.height = h;
    }
    meta
}

fn html_response(body: Cow<'static, [u8]>) -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(200)
        .header("Content-Type", "text/html; charset=utf-8")
        .header("Cache-Control", "no-store")
        .body(body)
        .expect("build response")
}

fn plain_response(status: u16, text: &'static str) -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(status)
        .header("Content-Type", "text/plain; charset=utf-8")
        .body(Cow::Borrowed(text.as_bytes()))
        .expect("build response")
}

fn handle_rpc(method: &str, params: &Value) -> Result<Value, String> {
    match method {
        "crane/fs/pick-directory" => {
            let picked = rfd::FileDialog::new().set_title("选择文件夹").pick_folder();
            match picked {
                Some(dir) => {
                    let name = dir
                        .file_name()
                        .map(|n| n.to_string_lossy().to_string())
                        .unwrap_or_else(|| dir.to_string_lossy().to_string());
                    Ok(json!({
                        "canceled": false,
                        "directory": dir.to_string_lossy(),
                        "name": name,
                    }))
                }
                None => Ok(json!({ "canceled": true })),
            }
        }
        "crane/fs/read-directory" => read_directory(params),
        "crane/fs/write-files" => write_files(params),
        "crane/fs/save-file" => save_file(params),
        other => Err(format!("不支持的方法：{other}")),
    }
}

fn read_directory(params: &Value) -> Result<Value, String> {
    let directory = params
        .get("directory")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "缺少 directory 参数".to_string())?;
    let exts: Vec<String> = params
        .get("extensions")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str())
                .map(|s| s.to_lowercase())
                .collect()
        })
        .unwrap_or_default();
    let image_only = params.get("imageOnly").and_then(|v| v.as_bool()).unwrap_or(false);

    let entries = std::fs::read_dir(directory).map_err(|e| format!("无法读取目录：{e}"))?;
    let mut files = Vec::new();
    let mut total: u64 = 0;

    for entry in entries {
        let Ok(entry) = entry else { continue };
        let path = entry.path();
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let ext_dot = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| format!(".{}", e.to_lowercase()))
            .unwrap_or_default();
        let ext_raw = ext_dot.trim_start_matches('.').to_string();
        if !exts.is_empty() && !exts.contains(&ext_dot) {
            continue;
        }
        if image_only && !IMAGE_EXTS.contains(&ext_raw.as_str()) {
            continue;
        }
        let len = meta.len();
        if len > MAX_FILE_BYTES || total + len > MAX_TOTAL_BYTES {
            continue;
        }
        let Ok(bytes) = std::fs::read(&path) else { continue };
        total += bytes.len() as u64;
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        files.push(json!({
            "name": name,
            "size": len,
            "lastModified": mtime,
            "dataBase64": base64::engine::general_purpose::STANDARD.encode(&bytes),
        }));
    }
    Ok(json!({ "ok": true, "files": files }))
}

fn write_files(params: &Value) -> Result<Value, String> {
    let directory = params
        .get("directory")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "缺少 directory 参数".to_string())?;
    let files = params
        .get("files")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "缺少 files 参数".to_string())?;
    let dir = Path::new(directory);
    if !dir.is_dir() {
        return Err(format!("目录不存在：{directory}"));
    }
    let mut written = 0usize;
    for f in files {
        let name = f.get("name").and_then(|v| v.as_str()).unwrap_or("");
        if name.is_empty() || name == "." || name == ".." || name.contains('/') || name.contains('\\') {
            return Err(format!("非法文件名：{name}"));
        }
        let b64 = f.get("base64").and_then(|v| v.as_str()).unwrap_or("");
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|e| format!("解码失败 {name}：{e}"))?;
        std::fs::write(dir.join(name), bytes).map_err(|e| format!("写入失败 {name}：{e}"))?;
        written += 1;
    }
    Ok(json!({ "ok": true, "written": written, "directory": directory }))
}

fn save_file(params: &Value) -> Result<Value, String> {
    let raw_name = params
        .get("suggestedName")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "download".to_string());
    let suggested = Path::new(&raw_name)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "download".to_string());
    let b64 = params
        .get("base64")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "缺少 base64 参数".to_string())?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| format!("解码失败：{e}"))?;

    let mut dialog = rfd::FileDialog::new()
        .set_title("保存文件")
        .set_file_name(&suggested);
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        let downloads = PathBuf::from(profile).join("Downloads");
        if downloads.is_dir() {
            dialog = dialog.set_directory(downloads);
        }
    }
    match dialog.save_file() {
        Some(path) => {
            std::fs::write(&path, &bytes).map_err(|e| format!("写入失败：{e}"))?;
            Ok(json!({ "canceled": false, "filePath": path.to_string_lossy() }))
        }
        None => Ok(json!({ "canceled": true })),
    }
}

/// 读取打包时注入的 `CRANEAPP` PE 资源（type=`CRANEAPP`, name=`APP`, lang=0x0409）。
#[cfg(windows)]
fn read_embedded_app() -> Option<Vec<u8>> {
    use windows_sys::Win32::System::LibraryLoader::{
        FindResourceExW, GetModuleHandleW, LoadResource, LockResource, SizeofResource,
    };

    const LANG_EN_US: u16 = 0x0409;
    let type_w: Vec<u16> = "CRANEAPP".encode_utf16().chain(std::iter::once(0)).collect();
    let name_w: Vec<u16> = "APP".encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        let hmod = GetModuleHandleW(std::ptr::null());
        if hmod.is_null() {
            return None;
        }
        let hres = FindResourceExW(hmod, type_w.as_ptr(), name_w.as_ptr(), LANG_EN_US);
        if hres.is_null() {
            return None;
        }
        let size = SizeofResource(hmod, hres);
        if size == 0 {
            return None;
        }
        let hload = LoadResource(hmod, hres);
        if hload.is_null() {
            return None;
        }
        let ptr = LockResource(hload) as *const u8;
        if ptr.is_null() {
            return None;
        }
        Some(std::slice::from_raw_parts(ptr, size as usize).to_vec())
    }
}

#[cfg(not(windows))]
fn read_embedded_app() -> Option<Vec<u8>> {
    None
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let html: Vec<u8> = match args.get(1) {
        Some(arg) => {
            let app_path = PathBuf::from(arg);
            std::fs::read(&app_path).unwrap_or_else(|e| {
                eprintln!("无法读取应用文件 {}: {e}", app_path.display());
                std::process::exit(1);
            })
        }
        None => read_embedded_app().unwrap_or_else(|| {
            eprintln!("用法: crane-app-host <app.html>（或使用注入 CRANEAPP 资源的独立 exe）");
            std::process::exit(2);
        }),
    };
    let text = String::from_utf8_lossy(&html).to_string();
    let meta = parse_meta(&text);
    let app_html: Arc<Vec<u8>> = Arc::new(html);
    let titlebar_mode = if text.contains("data-crane-titlebar") { "app" } else { "host" };
    let app_name_json = serde_json::to_string(&meta.name)
        .unwrap_or_else(|_| "\"Crane 应用\"".to_string());
    let shell_html: Arc<Vec<u8>> = Arc::new(
        SHELL_HTML
            .replace("__CRANE_APP_JSON__", &app_name_json)
            .replace("__CRANE_TITLEBAR_MODE__", titlebar_mode)
            .into_bytes(),
    );

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    let window = WindowBuilder::new()
        .with_title(&meta.name)
        .with_inner_size(LogicalSize::new(meta.width, meta.height))
        .with_min_inner_size(LogicalSize::new(480.0, 360.0))
        .with_decorations(false)
        .build(&event_loop)
        .expect("创建窗口失败");

    let mut web_context = WebContext::new(Some(webview_data_dir(&meta.name)));
    let html_for_protocol = app_html.clone();
    let shell_for_protocol = shell_html.clone();
    let proxy_for_ipc = proxy.clone();
    let builder = WebViewBuilder::new_with_web_context(&mut web_context)
        .with_url("crane-app://localhost/shell.html")
        .with_custom_protocol("crane-app".into(), move |_webview_id, request| {
            match request.uri().path() {
                "/" | "/shell.html" => {
                    html_response(Cow::Owned(shell_for_protocol.as_ref().clone()))
                }
                "/app.html" => html_response(Cow::Owned(html_for_protocol.as_ref().clone())),
                "/favicon.ico" => plain_response(204, ""),
                _ => plain_response(404, "not found"),
            }
        })
        .with_ipc_handler(move |request: wry::http::Request<String>| {
            let Ok(v) = serde_json::from_str::<Value>(request.body()) else {
                return;
            };
            if let Some(cmd) = v.get("craneWindow").and_then(|c| c.as_str()) {
                let arg = v.get("arg").and_then(|a| a.as_str()).unwrap_or("");
                let window_cmd = match cmd {
                    "minimize" => Some(WindowCmd::Minimize),
                    "maximize-toggle" => Some(WindowCmd::MaximizeToggle),
                    "close" => Some(WindowCmd::Close),
                    "drag" => Some(WindowCmd::Drag),
                    "resize" => parse_resize_direction(arg).map(WindowCmd::Resize),
                    _ => None,
                };
                if let Some(window_cmd) = window_cmd {
                    let _ = proxy_for_ipc.send_event(UserEvent::Window(window_cmd));
                }
                return;
            }
            let id = v.get("id").cloned().unwrap_or(Value::Null);
            let method = v.get("method").and_then(|m| m.as_str()).unwrap_or("").to_string();
            let params = v.get("params").cloned().unwrap_or(Value::Null);
            let _ = proxy_for_ipc.send_event(UserEvent::Rpc { id, method, params });
        })
        .build(&window);

    let webview = match builder {
        Ok(webview) => webview,
        Err(err) => {
            let message = format!(
                "未能启动 WebView2 组件：{err}\n\n本应用依赖系统自带的 Microsoft Edge WebView2 运行时（Windows 10/11 通常已随 Edge 预装）。\n是否打开微软官方下载页面？"
            );
            let choice = rfd::MessageDialog::new()
                .set_title("无法启动应用")
                .set_description(message)
                .set_buttons(rfd::MessageButtons::OkCancel)
                .show();
            if choice == rfd::MessageDialogResult::Ok {
                let _ = std::process::Command::new("cmd")
                    .args([
                        "/C",
                        "start",
                        "",
                        "https://go.microsoft.com/fwlink/p/?LinkId=2124703",
                    ])
                    .spawn();
            }
            std::process::exit(1);
        }
    };

    event_loop.run(move |event, _target, control_flow| {
        let _keep_context = &web_context;
        *control_flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                *control_flow = ControlFlow::Exit;
            }
            Event::UserEvent(UserEvent::Window(cmd)) => match cmd {
                WindowCmd::Minimize => window.set_minimized(true),
                WindowCmd::MaximizeToggle => {
                    let maximized = window.is_maximized();
                    window.set_maximized(!maximized);
                }
                WindowCmd::Close => *control_flow = ControlFlow::Exit,
                WindowCmd::Drag => {
                    let _ = window.drag_window();
                }
                WindowCmd::Resize(direction) => {
                    let _ = window.drag_resize_window(direction);
                }
            },
            Event::UserEvent(UserEvent::Rpc { id, method, params }) => {
                let proxy = proxy.clone();
                std::thread::spawn(move || {
                    let payload = match handle_rpc(&method, &params) {
                        Ok(result) => json!({ "id": id, "result": result }),
                        Err(message) => json!({
                            "id": id,
                            "error": { "code": -32000, "message": message }
                        }),
                    };
                    let _ = proxy.send_event(UserEvent::Reply { payload });
                });
            }
            Event::UserEvent(UserEvent::Reply { payload }) => {
                let js = format!(
                    "window.__craneDeliver && window.__craneDeliver({})",
                    payload.to_string()
                );
                let _ = webview.evaluate_script(&js);
            }
            _ => {}
        }
    });
}
