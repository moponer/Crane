# Crane 扩展市场

Crane 自有扩展市场的索引仓库段。客户端消费端（`crane://extension` deeplink 安装通道）已在桌面端现成可用，本目录提供市场服务端的最小可行实现：**纯静态索引，发布 = 提交推送，所有人拉 GitHub raw 即见最新目录**。

## 结构

```
marketplace/
├── index.json                    # 总索引：目录清单（客户端首先拉取）
└── extensions/
    └── crane-desktop-ops.json    # 每个扩展一个详情条目
```

## 索引格式

`index.json`：

| 字段 | 说明 |
|---|---|
| `marketplace` / `version` | 固定 `crane` / `1`（schema 版本） |
| `updated_at` | 最后发布日期 |
| `extensions[]` | 目录条目：`id`、`version`、`title`、`description`、`tags`、`type`、`entry`（详情文件相对路径） |

`extensions/<id>.json`：

- 元数据：`id`、`name`、`version`、`title`、`description`、`author`、`license`、`tags`、`repository`、`readme`
- 安装：`install`（`type` / `cmd` / `args_template` / `timeout` / `steps`）与 `deeplink`（`crane://extension?name=...&cmd=...&arg=...`）
- 安全：`permissions.recommendation`（建议 `confirm` 或 `always_allow`）
- 兼容：`platforms`、`requirements`

## 发布流程（当前：静态索引阶段）

1. 扩展代码放 `extensions/<id>/`，自带 `package.json` + README + 冒烟测试
2. 在 `marketplace/extensions/<id>.json` 新增条目，并在 `marketplace/index.json` 的 `extensions[]` 里登记
3. 提交推送 origin → GitHub raw URL 立即对所有人生效：
   - 索引：`https://raw.githubusercontent.com/moponer/Crane/main/marketplace/index.json`
4. 用户安装：按条目 `install.steps` 准备本地路径，然后点击 `deeplink`（或粘贴到 Crane）一键安装

## 后续演进（独立服务端阶段）

- 上传/审核工作流（PR 审核即审核，或未来独立 API）
- 客户端内置「市场」页面：拉取 `index.json` 渲染目录 + 一键 deeplink 安装
- 版本更新检查（客户端比对本地扩展版本与索引版本，提示升级）
- 下载计数 / 评分

## 当前收录

| id | 版本 | 说明 |
|---|---|---|
| crane-desktop-ops | 0.2.1 | Windows 桌面自动化（窗口/截图/输入/UIA） |
