# Crane 扩展市场

> **本目录已不再是客户端事实源。** 市场已迁至 Crane 云端（`crane-cloud/apps/api` 的
> `/api/v1/marketplace/*`）：账号登录后投稿、管理员在后台审核发布/下架，资产由云端托管
> 并带 sha256 校验。桌面端通过设置 `marketplace.baseUrl`（或 `CRANE_MARKETPLACE_BASE_URL`）
> 指向云端服务，自动同步索引；下架版本会通过 `revoked` 列表让桌面端禁用本机副本。
> 本目录仅作为官方种子的导入源（`crane-cloud/apps/api` 的 `marketplace:import`），
> 其结构与校验脚本仍用于生成云端导入所需条目。

Crane 自有扩展市场的索引仓库段。本目录提供市场服务端的最小可行实现：**纯静态索引，发布 = 提交推送，所有人拉 GitHub raw 即见最新目录**。

客户端消费端有两层：

- 桌面端内置「更多 → 市场」页面：拉取 `index.json` 渲染卡片，点安装后按条目 `install` 字段拼启动命令并直接写入扩展配置
- 底层安装通道：`crane://extension` deeplink，由 `apps/desktop/src/components/settings/extensions/deeplink.ts` 解析（协议必须是 `crane:`，命令走白名单）
- 网络路径：索引与详情统一由主进程 `marketplace:fetch` 取回（域名白名单 + `net.fetch` 走系统代理、Node fetch 直连兜底），渲染层不直接访问公网主机

## 结构

```
marketplace/
├── index.json                     # 总索引：目录清单（客户端首先拉取）
└── extensions/
    ├── crane-notify.json          # 每个扩展一个详情条目
    ├── crane-office.json
    └── crane-web-search.json
```

## 索引格式

`index.json`：

| 字段 | 说明 |
|---|---|
| `marketplace` / `version` | 固定 `crane` / 索引修订号（每次目录变更递增，当前 `6`） |
| `updated_at` | 最后发布日期 |
| `extensions[]` | 目录条目：`id`、`version`、`title`、`description`、`tags`、`type`、`has_ui`、`entry`（详情文件相对路径） |

`extensions[]` 里的 `id` / `name` / `version` / `title` / `description` / `author` / `tags` 必须与详情条目逐字一致，`type` 对应详情的 `install.type`，`has_ui` 对应「详情是否声明了 `ui`」——校验脚本会比对，避免索引与详情漂移。

`extensions/<id>.json`：

- 元数据：`id`、`name`、`version`、`title`、`description`、`author`、`license`、`tags`、`repository`、`readme`
- 安装：`install`（`type` / `cmd` / `args_template` / `timeout` / `note` / `steps`）。`args_template` 里用 `${EXTENSION_DIR}` 占位符代表扩展所在目录，由客户端在安装时替换为真实路径，**不要把本机绝对路径写进索引**
- 一键安装：`install.files`（待下载源文件清单，每项 `path`（相对扩展目录）+ `url`（白名单主机））+ `install_deps`（落盘后是否执行 `npm install --omit=dev`）+ `install_deps_timeout`（秒）。有 `files` 的条目客户端直接一键安装，`steps` 只是没有 `files` 时的兜底说明
- 界面：`ui`（见下节），没有界面的条目不要写这个字段
- 安全：`permissions.recommendation`（建议 `confirm` 或 `always_allow`）
- 兼容：`platforms`、`requirements`

> 不再提供 `deeplink` 字段：deeplink 字符串由客户端根据 `install` 字段现场生成，避免索引里存两份可能不一致的启动命令。

## 界面声明（`ui`）

扩展自带 MCP Apps 面板时，用 `ui.resources` 声明，客户端据此在市场卡片打「设置面板」角标、在安装弹窗里直接告诉用户「装完去『更多 → 应用』打开哪个面板」。

```json
{
  "ui": {
    "resources": [
      {
        "uri": "ui://crane-notify/settings",
        "title": "消息推送设置",
        "path": "ui/settings.html",
        "width": 760,
        "height": 680
      }
    ]
  }
}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `uri` | 是 | 必须以 `ui://` 开头，且与扩展 `resources/list` 里注册的 URI **完全一致**（客户端按它读资源、按它开独立窗口） |
| `title` | 是 | 面板标题，市场角标与「应用」页都用它 |
| `path` | 是 | 面板 HTML 在扩展目录内的相对路径，且**必须同时登记进 `install.files`**，否则装到本机后读不到文件 |
| `width` / `height` | 否 | 独立窗口初始尺寸（200~4000 整数），缺省 800×600 |

配套约定（扩展实现侧）：

- 资源用 `mimeType: "text/html;profile=mcp-app"` 注册；`_meta.ui.prefersBorder` 可选
- 面板里需要调用的工具加 `_meta: { ui: { visibility: ["app"] } }`，这样模型看不到、面板能调，适合配置读写这类不该由 agent 自动触发的操作
- 面板是一个自包含 HTML（内联 CSS/JS 即可），通过 `postMessage` 与本机沙箱代理通信，不需要联网、不需要构建

## 发布流程（当前：静态索引阶段）

1. 扩展代码放 `extensions/<id>/`，自带 `package.json` + README + 冒烟测试
2. 在 `marketplace/extensions/<id>.json` 新增条目，并在 `marketplace/index.json` 的 `extensions[]` 里登记（有面板的记得写 `ui` 与 `has_ui: true`）
3. 提交推送 origin → GitHub raw URL 立即对所有人生效：
   - 索引：`https://raw.githubusercontent.com/moponer/Crane/main/marketplace/index.json`
4. 用户安装：打开「更多 → 市场」，找到该扩展点安装。有条目自带 `files` 清单时一键完成（客户端下载源码 + 自动 `npm install`）；没有 `files` 的旧条目会退化为手填本地扩展目录
5. 提交前跑 `pnpm --dir apps/desktop run marketplace:check` 校验清单与源码是否漂移（`lint:check` 里已包含）：比对 `files` 与 `extensions/<id>/` 实际文件、`url` 是否与 `path` 对应、`index.json` 与详情条目的版本/标题/标签是否一致、`ui.resources` 是否指向已登记的面板文件。加 `--fix`（`marketplace:sync`）可自动修正 url 与缺失条目

## 版本与升级

安装目录按 `<id>@<version>` 隔离，市场页从已配置扩展的启动命令里反解本机版本：

- 索引版本 > 本机版本 → 卡片显示「已安装 x.y.z」，按钮变「更新」
- 版本一致 → 显示「已安装」，按钮禁用
- 装了但命令里没有版本（手工 clone 的旧扩展）→ 仍视为已安装并禁用按钮

升级只新增目录、不删旧目录，旧版本需要手工清理（`extensions/<id>@<旧版本>`，同时确认配置里已指向新路径）。

## 后续演进（独立服务端阶段）

- 第三方提交：当前发布需要仓库写权限，要做开放市场得加提交入口与审核流（PR 审核即审核，或独立 API + 对象存储）
- 下载计数 / 评分

## 当前收录

| id | 版本 | 说明 |
|---|---|---|
| crane-notify | 0.2.1 | 消息推送：11 个工具，钉钉 / 飞书 / 企业微信 / Slack / Telegram / 任意 https webhook，支持 markdown 与多渠道广播；自带可视化设置面板（`ui://crane-notify/settings`） |
| crane-office | 0.5.0 | Office 文档批量处理（docx / xlsx / pptx / pdf），自带预览面板 |
| crane-web-search | 0.1.0 | 联网搜索（无需 API key）+ 网页正文抓取，自带面板 |
