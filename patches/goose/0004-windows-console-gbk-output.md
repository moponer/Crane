# Goose 引擎补丁 0004 — Windows 控制台输出按 GB18030 回退解码

- 目标文件：`crates/goose/src/agents/platform_extensions/developer/shell.rs`
- 应用时间：2026-11-29（补齐文档：2026-11-30）
- 生效方式：编译期改动，必须重编 `goose.exe`。
- 依赖：`encoding_rs`（workspace 已有；`crates/goose/Cargo.toml` 中已声明）。

## 问题

Windows 控制台（`cmd.exe` / 中文代码页 936）输出的是 GBK/GB18030 字节，
上游 shell 工具用 `String::from_utf8_lossy` 解码，中文会变成 `�`。
另外 `cmd` 默认代码页下，管道输出也常是 GBK。

## 改法

在 `shell.rs` 增加控制台行解码函数，所有逐行输出（流式与最终收集）都走它：

```rust
/// Windows 控制台默认按本地代码页输出（中文系统为 GBK），这里先按 UTF-8 解码，
/// 失败再按 GB18030（GBK 超集）解码，避免中文变成 U+FFFD 乱码。
fn decode_console_line(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(text) => text.to_string(),
        Err(_) => {
            #[cfg(windows)]
            {
                let (decoded, _, _) = encoding_rs::GB18030.decode(bytes);
                decoded.into_owned()
            }
            #[cfg(not(windows))]
            {
                String::from_utf8_lossy(bytes).into_owned()
            }
        }
    }
}
```

调用点：`collect_tagged_lines` 的 `Ok(line) => decode_console_line(&line)`；
最终非流式收集路径同样处理。

## 重放步骤

1. 拉取 goose v1.61.1（commit `66a0e6c`）源码到 `third_party/goose`。
2. 应用 0001–0003。
3. 在 `shell.rs` 增加上述函数并替换解码调用点（注意 `encoding_rs` 依赖已存在）。
4. 按 `goose.lock.json` 的 build_command 重编，替换 `crane-engine.exe`。

## 验证

- `echo 中文测试`、`dir` 输出在 Windows 中文系统下不再乱码。
- `cargo check -p goose` 通过。
