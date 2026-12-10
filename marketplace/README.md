# Crane 扩展市场

Crane 自有扩展市场的索引仓库段。本目录提供市场服务端的最小可行实现：**纯静态索引，发布 = 提交推送，所有人拉 GitHub raw 即见最新目录**。

客户端消费端有两层：

- 桌面端内置「更多 → 市场」页面：拉取 `index.json` 渲染卡片，点安装后按条目 `install` 字段拼启动命令并直接写入扩展配置
- 底层安装通道：`crane://extension` deeplink，由 `apps/desktop/src/components/settings/extensions/deeplink.ts` 解析（协议必须是 `crane:`，命令走白名单）
- 网络路径：索引与详情统一由主进程 `marketplace:fetch` 取回（域名白名单 + `net.fetch` 走系统代理、Node fetch 直连兜底），渲染层不直接访问公网主机

## 结构

```
marketplace/
├── index.json                    # 总索引：目录清单（客户端首先拉取）
└── extensions/
    ├── crane-desktop-ops.json    # 每个扩展一个详情条目
    └── crane-notify.json
```

## 索引格式

`index.json`：

| 字段 | 说明 |
|---|---|
| `marketplace` / `version` | 固定 `crane` / 索引修订号（每次目录变更递增，当前 `4`） |
| `updated_at` | 最后发布日期 |
| `extensions[]` | 目录条目：`id`、`version`、`title`、`description`、`tags`、`type`、`entry`（详情文件相对路径） |

`extensions/<id>.json`：

- 元数据：`id`、`name`、`version`、`title`、`description`、`author`、`license`、`tags`、`repository`、`readme`
- 安装：`install`（`type` / `cmd` / `args_template` / `timeout` / `note` / `steps`）。`args_template` 里用 `${EXTENSION_DIR}` 占位符代表扩展所在目录，由客户端在安装时替换为真实路径，**不要把本机绝对路径写进索引**
- 一键安装：`install.files`（待下载源文件清单，每项 `path`（相对扩展目录）+ `url`（白名单主机））+ `install_deps`（落盘后是否执行 `npm install --omit=dev`）+ `install_deps_timeout`（秒）。有 `files` 的条目客户端直接一键安装，`steps` 只是没有 `files` 时的兜底说明
- 安全：`permissions.recommendation`（建议 `confirm` 或 `always_allow`）
- 兼容：`platforms`、`requirements`

> 不再提供 `deeplink` 字段：deeplink 字符串由客户端根据 `install` 字段现场生成，避免索引里存两份可能不一致的启动命令。

## 发布流程（当前：静态索引阶段）

1. 扩展代码放 `extensions/<id>/`，自带 `package.json` + README + 冒烟测试
2. 在 `marketplace/extensions/<id>.json` 新增条目，并在 `marketplace/index.json` 的 `extensions[]` 里登记
3. 提交推送 origin → GitHub raw URL 立即对所有人生效：
   - 索引：`https://raw.githubusercontent.com/moponer/Crane/main/marketplace/index.json`
4. 用户安装：打开「更多 → 市场」，找到该扩展点安装。有条目自带 `files` 清单时一键完成（客户端下载源码 + 自动 `npm install`）；没有 `files` 的旧条目会退化为手填本地扩展目录
5. 提交前跑 `pnpm --dir apps/desktop run marketplace:check` 校验清单与源码是否漂移（`lint:check` 里已包含）：比对 `files` 与 `extensions/<id>/` 实际文件、`url` 是否与 `path` 对应、`index.json` 与详情条目的版本/标题/标签是否一致。加 `--fix`（`marketplace:sync`）可自动修正 url 与缺失条目

## 后续演进（独立服务端阶段）

- 上传/审核工作流（PR 审核即审核，或未来独立 API）
- 版本更新检查（客户端比对本地扩展版本与索引版本，提示升级）
- 下载计数 / 评分

## 当前收录

| id | 版本 | 说明 |
|---|---|---|
| crane-desktop-ops | 0.3.0 | Windows 桌面自动化：22 个工具（窗口查找/状态/缩放、区域与窗口截图、鼠标键盘、UIA 点击、剪贴板、系统信息） |
| crane-notify | 0.1.0 | 消息推送：11 个工具，钉钉 / 飞书 / 企业微信 / Slack / Telegram / 任意 https webhook，支持 markdown 与多渠道广播 |
