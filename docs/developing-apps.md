# Crane 应用开发手册（Agent 必读）

面向在本仓库工作、需要创建或修改「Crane 应用」（Apps 页里的 HTML 应用）的 agent 和开发者。
**结论先行：迭代应用不需要重启主程序，也不要去替换 app.asar。**

## 1. 应用是什么、存在哪里

Crane 应用 = 一个自包含的 HTML 文件（可含内联 CSS/JS），由引擎的 `apps` 平台扩展管理：

- 用户创建/迭代的应用：存放在引擎数据目录 `apps/<name>.html`（Rust 侧
  `Paths::in_data_dir("apps")`），不参与打包，改了即时生效。
- 内置默认应用：编译进引擎（如 clock，`include_str!`），改它才需要重编引擎。
- 扩展自带的面板：由 MCP 扩展以 `ui://` 资源提供（如 crane-notify 的设置页）。

应用通过聊天里的 `apps` 扩展工具管理：`create_app` / `iterate_app` / `list_apps` /
`delete_app`（`engine/goose/crates/goose/src/agents/platform_extensions/apps.rs`）。

## 2. 迭代链路（已验证存在，直接用）

1. 用户在聊天里说改什么 → 模型调 `iterate_app` → 引擎把新 HTML 写进数据目录。
2. 引擎发 `app_updated` 平台事件（`app_created` / `app_deleted` 同理）。
3. 渲染层 `src/utils/platform_events.ts` 收到事件：
   - `app_created` → 自动打开应用窗口；
   - `app_updated` → `window.electron.refreshApp` → 主进程 `refresh-app`（`src/main.ts`）
     把打开中的应用窗口 reload；
   - `app_deleted` → 关闭对应窗口。
4. 窗口重载后 `McpAppRenderer` 经 ACP 从扩展重读最新 HTML，用户无需任何手动操作。

因此：**改应用 = 在聊天里说改什么，开着的窗口自己刷新。** 一次重启都不需要。

## 3. 什么改动才需要重启/重编

| 改动对象 | 需要做什么 |
| --- | --- |
| 应用 HTML（应用本体） | 不重启，事件自动 reload |
| 引擎 Rust 代码（含内置默认应用） | `pnpm --dir apps/desktop run engine:build`，重开会话 |
| 主进程/渲染层 TS（窗口壳、桥、Apps 页本身） | dev 模式重跑 `start-gui`；安装版需要重打包 |

## 4. 禁止事项（agent 自觉问题的高发区）

- **不要通过替换 `app.asar` 来更新一个应用。** 那是安装版整体发版的手法，
  需要重启主程序，且会覆盖安装目录。应用迭代走第 2 节的链路。
- 应用 UI 顶部必须自带 `data-crane-titlebar` 标题栏元素（无边框窗口约定，
  导入/打包时强制校验），见 `docs/build-app-exe.md`。
- 新应用命名：小写 + 连字符，不与现有应用重名（引擎会自动查重）。
- 应用窗口是 sandbox iframe，宿主能力通过 postMessage 桥调用
  （`crane/fs`、`crane/dialog` 等，清单见 `docs/build-app-exe.md`）。

## 5. 常见坑

- 安装版和 dev 共用 userData，dev 前先退出安装版（缓存抢占 `0x5`）。
- 应用列表页（AppsView）无会话时读引擎磁盘缓存；带会话的 list 才会刷新缓存。
  改完应用后若列表没变，开一个聊天会话再进 Apps 页即可。
- `refresh-app` 只刷新已打开且同名注册的应用窗口；窗口没开就直接开新窗口，读到的就是最新内容。
