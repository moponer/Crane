//! 把 Crane 应用 HTML 注入预编译的 `crane-app-host.exe`，产出单文件独立 exe。
//!
//! 用法：`crane-app-pack <app.html> --out <exe> --template <crane-app-host.exe> [--icon <ico>] [--name <名称>]`
//!
//! 写入的 PE 资源：
//! - 自定义类型 `CRANEAPP` / 名称 `APP` / lang 0x0409：应用 HTML 原文（运行时用 FindResourceExW 读取）
//! - `RT_ICON`（3）+ `RT_GROUP_ICON`（14，id=1）：来自 .ico
//! - `RT_VERSION`（16，id=1）：FileDescription=应用名、ProductName=Crane 应用、版本 1.0.0.0
//!
//! 纯 Win32 UpdateResourceW 实现，不依赖 Node / 第三方库。

use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use windows_sys::Win32::System::LibraryLoader::{
    BeginUpdateResourceW, EndUpdateResourceW, UpdateResourceW,
};

const LANG_EN_US: u16 = 0x0409;
const CODEPAGE_UNICODE: u16 = 1200;
const RT_ICON: usize = 3;
const RT_GROUP_ICON: usize = 14;
const RT_VERSION: usize = 16;

fn to_wide(s: &str) -> Vec<u16> {
    let mut v: Vec<u16> = OsStr::new(s).encode_wide().collect();
    v.push(0);
    v
}

fn wide_bytes(s: &str) -> Vec<u8> {
    let mut out = Vec::new();
    for unit in s.encode_utf16() {
        out.extend_from_slice(&unit.to_le_bytes());
    }
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

fn pad4(buf: &mut Vec<u8>) {
    while buf.len() % 4 != 0 {
        buf.push(0);
    }
}

fn set_u16(buf: &mut [u8], pos: usize, val: u16) {
    buf[pos..pos + 2].copy_from_slice(&val.to_le_bytes());
}

fn set_u32(buf: &mut [u8], pos: usize, val: u32) {
    buf[pos..pos + 4].copy_from_slice(&val.to_le_bytes());
}

/// 生成一个 `StringTable`：lang/codepage 名字（如 040904b0）+ 键值对。
fn build_string_table(lang: u16, codepage: u16, values: &[(&str, &str)]) -> Vec<u8> {
    let mut buf = Vec::new();
    let start = buf.len();
    buf.extend_from_slice(&[0u8; 6]);
    let lang_cp = format!("{lang:04x}{codepage:04x}");
    buf.extend_from_slice(&wide_bytes(&lang_cp));
    pad4(&mut buf);

    for (key, value) in values {
        let child_start = buf.len();
        buf.extend_from_slice(&[0u8; 6]);
        buf.extend_from_slice(&wide_bytes(key));
        pad4(&mut buf);
        buf.extend_from_slice(&wide_bytes(value));
        pad4(&mut buf);
        let child_len = buf.len() - child_start;
        let value_len = value.encode_utf16().count() as u16 + 1;
        set_u16(&mut buf, child_start, child_len as u16);
        set_u16(&mut buf, child_start + 2, value_len);
        set_u16(&mut buf, child_start + 4, 1);
    }

    let total = buf.len() - start;
    set_u16(&mut buf, start, total as u16);
    set_u16(&mut buf, start + 2, 0);
    set_u16(&mut buf, start + 4, 1);
    buf
}

fn build_string_file_info(tables: &[Vec<u8>]) -> Vec<u8> {
    let mut buf = Vec::new();
    let start = buf.len();
    buf.extend_from_slice(&[0u8; 6]);
    buf.extend_from_slice(&wide_bytes("StringFileInfo"));
    pad4(&mut buf);
    for table in tables {
        buf.extend_from_slice(table);
    }
    let total = buf.len() - start;
    set_u16(&mut buf, start, total as u16);
    set_u16(&mut buf, start + 2, 0);
    set_u16(&mut buf, start + 4, 1);
    buf
}

fn build_var_file_info(lang: u16, codepage: u16) -> Vec<u8> {
    let mut buf = Vec::new();
    let start = buf.len();
    buf.extend_from_slice(&[0u8; 6]);
    buf.extend_from_slice(&wide_bytes("VarFileInfo"));
    pad4(&mut buf);

    let child_start = buf.len();
    buf.extend_from_slice(&[0u8; 6]);
    buf.extend_from_slice(&wide_bytes("Translation"));
    pad4(&mut buf);
    buf.extend_from_slice(&lang.to_le_bytes());
    buf.extend_from_slice(&codepage.to_le_bytes());
    let child_len = buf.len() - child_start;
    set_u16(&mut buf, child_start, child_len as u16);
    set_u16(&mut buf, child_start + 2, 4);
    set_u16(&mut buf, child_start + 4, 0);

    let total = buf.len() - start;
    set_u16(&mut buf, start, total as u16);
    set_u16(&mut buf, start + 2, 0);
    set_u16(&mut buf, start + 4, 1);
    buf
}

/// 生成完整的 VS_VERSIONINFO 数据块。
fn build_version_info(app_name: &str, original_filename: &str) -> Vec<u8> {
    let values: Vec<(&str, &str)> = vec![
        ("FileDescription", app_name),
        ("ProductName", "Crane 应用"),
        ("FileVersion", "1.0.0.0"),
        ("ProductVersion", "1.0.0.0"),
        ("OriginalFilename", original_filename),
    ];
    let table = build_string_table(LANG_EN_US, CODEPAGE_UNICODE, &values);
    let string_file_info = build_string_file_info(&[table]);
    let var_file_info = build_var_file_info(LANG_EN_US, CODEPAGE_UNICODE);

    let mut buf = Vec::new();
    let start = buf.len();
    buf.extend_from_slice(&[0u8; 6]);
    buf.extend_from_slice(&wide_bytes("VS_VERSION_INFO"));
    pad4(&mut buf);

    // VS_FIXEDFILEINFO (52 bytes)
    let fixed_start = buf.len();
    buf.extend_from_slice(&[0u8; 52]);
    set_u32(&mut buf, fixed_start, 0xFEEF04BD); // signature
    set_u32(&mut buf, fixed_start + 4, 0x00010000); // struct version
    set_u32(&mut buf, fixed_start + 8, 0x00010000); // fileVersionMS = 1.0
    set_u32(&mut buf, fixed_start + 12, 0); // fileVersionLS = 0.0
    set_u32(&mut buf, fixed_start + 16, 0x00010000); // productVersionMS = 1.0
    set_u32(&mut buf, fixed_start + 20, 0); // productVersionLS = 0.0
    set_u32(&mut buf, fixed_start + 24, 0x3F); // fileFlagsMask
    set_u32(&mut buf, fixed_start + 28, 0); // fileFlags
    set_u32(&mut buf, fixed_start + 32, 0x00040004); // VOS_NT_WINDOWS32
    set_u32(&mut buf, fixed_start + 36, 1); // VFT_APP
    set_u32(&mut buf, fixed_start + 40, 0); // subtype
    set_u32(&mut buf, fixed_start + 44, 0); // fileDateMS
    set_u32(&mut buf, fixed_start + 48, 0); // fileDateLS

    buf.extend_from_slice(&string_file_info);
    buf.extend_from_slice(&var_file_info);

    let total = buf.len() - start;
    set_u16(&mut buf, start, total as u16);
    set_u16(&mut buf, start + 2, 52);
    set_u16(&mut buf, start + 4, 0);
    buf
}

struct IcoImage {
    width: u8,
    height: u8,
    color_count: u8,
    planes: u16,
    bit_count: u16,
    bytes: Vec<u8>,
}

fn parse_ico(data: &[u8]) -> Result<Vec<IcoImage>, String> {
    if data.len() < 6 {
        return Err("图标文件太小".into());
    }
    let reserved = u16::from_le_bytes([data[0], data[1]]);
    let kind = u16::from_le_bytes([data[2], data[3]]);
    let count = u16::from_le_bytes([data[4], data[5]]) as usize;
    if reserved != 0 || kind != 1 || count == 0 {
        return Err("不是有效的 .ico 文件".into());
    }
    if data.len() < 6 + count * 16 {
        return Err("图标目录不完整".into());
    }
    let mut images = Vec::with_capacity(count);
    for i in 0..count {
        let base = 6 + i * 16;
        let width = data[base];
        let height = data[base + 1];
        let color_count = data[base + 2];
        let planes = u16::from_le_bytes([data[base + 4], data[base + 5]]);
        let bit_count = u16::from_le_bytes([data[base + 6], data[base + 7]]);
        let size = u32::from_le_bytes([data[base + 8], data[base + 9], data[base + 10], data[base + 11]])
            as usize;
        let offset = u32::from_le_bytes([
            data[base + 12],
            data[base + 13],
            data[base + 14],
            data[base + 15],
        ]) as usize;
        if offset + size > data.len() {
            return Err("图标图像数据越界".into());
        }
        images.push(IcoImage {
            width,
            height,
            color_count,
            planes,
            bit_count,
            bytes: data[offset..offset + size].to_vec(),
        });
    }
    Ok(images)
}

fn build_group_icon(images: &[IcoImage]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(&0u16.to_le_bytes()); // reserved
    out.extend_from_slice(&1u16.to_le_bytes()); // type = icon
    out.extend_from_slice(&(images.len() as u16).to_le_bytes());
    for (idx, img) in images.iter().enumerate() {
        out.push(img.width);
        out.push(img.height);
        out.push(img.color_count);
        out.push(0); // reserved
        out.extend_from_slice(&img.planes.to_le_bytes());
        out.extend_from_slice(&img.bit_count.to_le_bytes());
        out.extend_from_slice(&(img.bytes.len() as u32).to_le_bytes());
        out.extend_from_slice(&((idx + 1) as u16).to_le_bytes()); // icon id
    }
    out
}

struct Args {
    html: PathBuf,
    out: PathBuf,
    template: PathBuf,
    icon: Option<PathBuf>,
    name: String,
}

fn parse_args() -> Result<Args, String> {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    if argv.is_empty() {
        return Err("用法: crane-app-pack <app.html> --out <exe> --template <crane-app-host.exe> [--icon <ico>] [--name <名称>]".into());
    }
    let mut html: Option<PathBuf> = None;
    let mut out: Option<PathBuf> = None;
    let mut template: Option<PathBuf> = None;
    let mut icon: Option<PathBuf> = None;
    let mut name: Option<String> = None;
    let mut i = 0;
    while i < argv.len() {
        match argv[i].as_str() {
            "--out" => {
                i += 1;
                out = argv.get(i).map(PathBuf::from);
            }
            "--template" => {
                i += 1;
                template = argv.get(i).map(PathBuf::from);
            }
            "--icon" => {
                i += 1;
                icon = argv.get(i).map(PathBuf::from);
            }
            "--name" => {
                i += 1;
                name = argv.get(i).cloned();
            }
            other => {
                if html.is_none() {
                    html = Some(PathBuf::from(other));
                } else {
                    return Err(format!("多余的参数：{other}"));
                }
            }
        }
        i += 1;
    }
    let html = html.ok_or_else(|| "缺少应用 HTML 路径".to_string())?;
    let out = out.ok_or_else(|| "缺少 --out".to_string())?;
    let template = template.ok_or_else(|| "缺少 --template".to_string())?;
    let fallback_name = html
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "Crane 应用".to_string());
    Ok(Args {
        html,
        out,
        template,
        icon,
        name: name.filter(|s| !s.trim().is_empty()).unwrap_or(fallback_name),
    })
}

fn update_resource(
    handle: *mut core::ffi::c_void,
    res_type: *const u16,
    res_name: *const u16,
    data: &[u8],
) -> bool {
    unsafe {
        UpdateResourceW(
            handle,
            res_type,
            res_name,
            LANG_EN_US,
            data.as_ptr() as *const core::ffi::c_void,
            data.len() as u32,
        ) != 0
    }
}

fn run() -> Result<(), String> {
    let args = parse_args()?;
    let html = std::fs::read(&args.html)
        .map_err(|e| format!("无法读取应用 HTML {}: {e}", args.html.display()))?;
    if !args.template.is_file() {
        return Err(format!("找不到运行时模板 {}", args.template.display()));
    }
    if let Some(parent) = args.out.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("无法创建输出目录 {}: {e}", parent.display()))?;
        }
    }
    std::fs::copy(&args.template, &args.out)
        .map_err(|e| format!("复制模板到 {} 失败: {e}", args.out.display()))?;

    let out_file_name = args
        .out
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "app.exe".to_string());

    let icon_images = match &args.icon {
        Some(icon_path) => {
            let icon_data = std::fs::read(icon_path)
                .map_err(|e| format!("无法读取图标 {}: {e}", icon_path.display()))?;
            Some(parse_ico(&icon_data)?)
        }
        None => None,
    };

    let out_w = to_wide(&args.out.to_string_lossy());
    let handle = unsafe { BeginUpdateResourceW(out_w.as_ptr(), 0) };
    if handle.is_null() {
        return Err(format!(
            "无法打开 {} 以写入资源，文件是否被占用？",
            args.out.display()
        ));
    }

    let mutate = || -> Result<(), String> {
        let type_app: Vec<u16> = to_wide("CRANEAPP");
        let name_app: Vec<u16> = to_wide("APP");
        if !update_resource(handle, type_app.as_ptr(), name_app.as_ptr(), &html) {
            return Err("写入 CRANEAPP 资源失败".into());
        }

        if let Some(images) = &icon_images {
            for (idx, img) in images.iter().enumerate() {
                let id = (idx + 1) as usize as *const u16;
                if !update_resource(handle, RT_ICON as *const u16, id, &img.bytes) {
                    return Err(format!("写入图标节点 {} 失败", idx + 1));
                }
            }
            let group = build_group_icon(images);
            if !update_resource(
                handle,
                RT_GROUP_ICON as *const u16,
                1usize as *const u16,
                &group,
            ) {
                return Err("写入图标组失败".into());
            }
        }

        let version = build_version_info(&args.name, &out_file_name);
        if !update_resource(handle, RT_VERSION as *const u16, 1usize as *const u16, &version) {
            return Err("写入版本信息失败".into());
        }
        Ok(())
    };

    let result = mutate();
    if let Err(err) = &result {
        unsafe {
            EndUpdateResourceW(handle, 1);
        }
        return Err(err.clone());
    }
    if unsafe { EndUpdateResourceW(handle, 0) } == 0 {
        return Err("提交 PE 资源更新失败".into());
    }

    // 可选代码签名：设置 CRANE_SIGNTOOL（signtool.exe 路径）后，用 CRANE_SIGN_ARGS 的
    // 参数（如 "sign /fd sha256 /tr http://timestamp.digicert.com /td sha256 /f cert.pfx /p 密码"）
    // 对产物签名；未设置时跳过。
    if let Some(signtool) = std::env::var_os("CRANE_SIGNTOOL") {
        if !signtool.is_empty() {
            let extra = std::env::var("CRANE_SIGN_ARGS").unwrap_or_default();
            let cmdline = format!(
                "/C \"\"{}\" {} \"{}\"\"",
                Path::new(&signtool).display(),
                extra.trim(),
                args.out.display()
            );
            let mut command = std::process::Command::new("cmd");
            {
                use std::os::windows::process::CommandExt;
                command.raw_arg(cmdline);
            }
            let status = command
                .status()
                .map_err(|e| format!("调用签名工具失败：{e}"))?;
            if !status.success() {
                return Err(format!(
                    "代码签名失败（signtool 退出码 {:?}）",
                    status.code()
                ));
            }
        }
    }
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("[crane-app-pack] ERROR: {err}");
            ExitCode::FAILURE
        }
    }
}
