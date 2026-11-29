# Decision Note: 品牌定名 Crane（英文单体，不设中文名）

Status: proposed — 2026-11-29 用户拍板（Crane，无中文别名；图标为一笔水墨飞鸟）；
随 T2 品牌替换落地后本笔记移入 implemented。

## Decision

产品品牌（取代 hermix，与上游 goose 品牌全面切割）：

| 项 | 值 |
|---|---|
| 英文名 | **Crane** |
| 中文名 | **无** —— 中文界面与文案直接用 `Crane`，不做音译/意译，中英文之间留空格 |
| 图标 | **一笔水墨飞鸟**：展翅侧飞，起笔重、收笔飞白 |
| appId | `dev.crane.desktop` |
| 深链 scheme | `crane://` |
| CLI 二进制名 | `crane` |
| 主域名 | `crane.dev`（2026-11-28 查未注册，应尽快注册；`crane.io` 未注册作备选） |
| GitHub org | `crane`（2026-11-28 查 404 = 可用） |

### 为什么是英文单体

- `Crane` 一个词跨语言都能读：界面、包名、域名、日志、引擎自报身份保持同一标识，
  不需要在 17 个语言包里各维护一份译名。
- 上一版 `Woodkite / 木鸢` 被否的直接原因就是中文名拗口（「鸢」书面、不顺口）；
  同时中英两名并存意味着任何文案都要判断「这里该用哪个」。
- 鹤的意象：单足久立、静候，起飞从容——对应「常驻本地、任务来了自己完成」的 agent 性格。

### 归因要求（强制）

- README 首屏注明「基于 aaif-goose/goose v1.61.1 (Apache-2.0) 二次开发」
  并给出修改范围；保留上游 LICENSE，新增 `NOTICE` 说明 fork 来源与改动。
- 品牌面（UI、文档、安装包、关于页、托盘）**零 goose 出现**；
  引擎二进制的发布名是 `crane-engine.exe`（`--version` 显示 `crane`），
  配置/数据目录是 `%APPDATA%\Crane\crane`（首次启动自动从 `Block/goose` 迁移）；
  只有上游源码树、crate 名、`goose.lock.json`、`GOOSE_BINARY` 等**内部事实名**保留
  —— 引擎是上游的引擎，品牌是我们的产品。

### UI 重构范围（T2 范围变更）

- 全量重构：色彩系统、布局、导航、组件、字体层级。
- **冻结到最后阶段**：LLM 输出交互（流式渲染、Markdown 渲染、对话卡片）。
- 先出设计笔记（`proposed/feature/` 或 `proposed/architecture/`）过目后再动代码。

### 跨平台约束（强制）

- 壳层禁用 Windows-only API（老线 winreg/MSVC 假设不带入新线）。
- Rust 侧路径一律走 `dirs` 等跨平台 crate。
- 图标三套：`.ico` / `.icns` / PNG；打包路线 NSIS → dmg → deb/AppImage。
- 身份标识全 ASCII-clean（appId/scheme/CLI 已验）。

### 内部功能命名

T4 已取消（不做 relay、记忆迁移、工作台、预览），内部功能不再起鸟群系名字；
模块名保持 `hx-module` / `hx-mcp-bridge` 这类中性工程名。

### 占用检查记录（2026-11-28，RDAP/GitHub 实测）

- `crane.com` **已被注册**（200）；`.dev` / `.ai` / `.io` 未注册（404）；
  `.app` RDAP 端点连不通，未定。
- GitHub `crane` 组织名可用（404）。
- **未做**：中国商标网正式复核（9/42 类「Crane」）—— 商标注册前必须补。

## Alternatives considered

| 候选 | 否决理由 |
|---|---|
| 木鸢 / Woodkite | 已落地过一版，用户判定中文名拗口，整体重起 |
| 青鸟 / Bluebird | 信使意象好，但双词偏长，且把品牌绑死在蓝色上 |
| 云雀 / Skylark | 轻快，但与「云」系产品易混 |
| 白鹭 / Egret | 气质合，但 `Egret` 与 Egret Engine 撞名 |
| 知更 / Robin | 亲切，但「知更」单独读略生硬 |
| Anser × 雁答 | 故事最强（灰雁属拉丁名 + 读作 answer），但 anser.com 是 AI 应答服务（DispatchMe），语义场撞车且域名被占 |
| 方寸 Fangcun | 国内方寸系游戏工作室在用（商标风险）；英文面仅拼音，出海弱 |
| 雁字 Yanzi | 撞名最低、气质好，但偏写作/创作场景，通用助手下不如 Crane |
| Skein × 雁阵 | skein.co 等多家外包/咨询公司在用；英文词对大众偏生 |
| 开物 Kaiwu × Openwork | OpenWork Labs 是同赛道开源 AI 桌面应用，英文配对直接废弃；拼音出海弱 |
| 鸿鹄 Honghu | 与洪湖市同音；「鸿鹄计划」类命名烂大街 |

检索来源：anser.com（DispatchMe）、skein.co、openworklabs.com（WebSearch，
2026-11-28）；域名 RDAP + GitHub 实测见上节。

## Consequences

- 与上游品牌连续性清零（正是目的）：goose 商标不沾，Apache-2.0 归因义务照尽。
- `crane.com` 已被第三方注册，主域名走 `crane.dev`，需尽快注册；
  appId `dev.crane.desktop` 与之配套（惯例绑定，非硬依赖）。
- 改名波及：`productName` / appId / `crane://` 深链 / userData 目录
  （`%APPDATA%\Crane`）/ 窗口与托盘标题 / 17 个语言包 / 引擎自报身份
  （`crates/goose/src/prompts/system.md`，需重编 `crane-engine.exe` 才生效）。
- 旧 `%APPDATA%\Woodkite` 不自动迁移，测试数据留在原处；模块目录按新用户目录重新同步。
- 无中文名：中文文案统一写 `Crane`，按中英混排规范加空格，避免出现「Crane完成」这类粘连。
- Crane 类别的商标复核未做，正式对外发布前必须补查。
