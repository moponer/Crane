//! Hermix Next — GPUI 外壳（M0 骨架）。
//!
//! 目标（见 `docs/notes/proposed/architecture/2026-11-28-engine-replacement-goose-acp.md`）：
//! - UI：GPUI，零 WebView2（没有 HTML/JS 引擎，也就没有 WebView2 依赖）。
//! - 引擎：`goose acp` 子进程，经 `hx-acp` 通信。
//!
//! 当前里程碑只验证「窗口能起、中文能显示、GPUI 在 Windows 上可用」。
//! 聊天 UI / 事件接线 / 输入法（G1）是下一步，按门槛逐项过。

use gpui::{
    div, prelude::*, px, size, App, Application, Bounds, Context, Render, Window, WindowBounds,
    WindowOptions,
};

struct Root {
    status: String,
}

impl Render for Root {
    fn render(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .size_full()
            .flex()
            .flex_col()
            .items_center()
            .justify_center()
            .gap_2()
            .child(div().text_xl().child("Hermix Next"))
            .child(div().text_sm().child(self.status.clone()))
            .child(
                div()
                    .text_sm()
                    .child("M0 骨架：GPUI 窗口 + ACP 客户端；聊天界面尚未接线"),
            )
    }
}

fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .init();

    let goose = std::env::var("GOOSE_BIN").unwrap_or_else(|_| "goose".to_string());
    let status = format!("goose: {goose}（ACP 客户端已就绪，等待接线）");

    Application::new().run(move |cx: &mut App| {
        let bounds = Bounds::centered(None, size(px(960.0), px(640.0)), cx);
        if let Err(error) = cx.open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                ..Default::default()
            },
            {
                let status = status.clone();
                move |_window, cx| cx.new(|_| Root { status })
            },
        ) {
            eprintln!("打开 GPUI 窗口失败: {error}");
            std::process::exit(1);
        }
        cx.activate(true);
    });
}
