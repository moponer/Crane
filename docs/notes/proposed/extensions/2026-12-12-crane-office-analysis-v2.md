# crane-office 决策分析 v2（按你选定的方案）

> 日期：2026-12-12 · 状态：**分析（未实现）** · 你的选择：全格式(docx/xlsx/pptx/pdf) + 纯 Node + 预览接近 Word 像素级 + 支持页码域/页眉图片/奇偶不同 + `.bak` 备份

## 1. 先说一个必须澄清的矛盾

> **「纯 Node」 + 「预览接近 Word 像素级」二者不能同时由纯 JS 满足。**

原因：真正的 Word 像素级渲染依赖排版引擎，纯 JS 库做不到。可选引擎如下：

| 渲染方案 | 保真度 | 依赖/体积 | 平台 | 与“纯 Node”关系 |
|---|---|---|---|---|
| A. `docx-preview`（浏览器端 JS 渲染） | 中（结构对，复杂排版/浮动图/分栏有偏差） | 纯前端，0 额外 | 全平台 | ✅ 纯 JS，但**非像素级** |
| B. **Word COM 自动化**（`Word.Application`） | **接近/等于 Word**（就是 Word 在渲染） | 需目标机**装有 Microsoft Word** | 仅 Windows | 处理内核仍可纯 Node，仅预览调用 COM |
| C. LibreOffice headless（`soffice --convert-to pdf`） | 高（约 LibreOffice 级，接近 Word） | +300–500MB 运行时 | 全平台 | ❌ 非纯 Node，需内嵌外部二进制 |
| D. OnlyOffice DocumentServer | 很高 | 需服务端/容器，重 | 服务端 | ❌ |

**建议（推荐组合）**：
- **处理内核保持纯 Node**（jszip + XML 直接改，自包含、可打单 exe）。
- **预览采用“分层回退”**：
  1. 目标机是 Windows 且装了 Word → 用 **Word COM** 导出 PDF/PNG 做预览（≈像素级，零额外体积）；
  2. 没装 Word → 回退 `docx-preview`（尽力而为，明确标注“近似预览”）；
  3. 可选：给“需要跨机一致”的用户提供 **LibreOffice 版**作为可选依赖（非默认）。

> 换句话说：**要像素级，就必须借外部渲染器**（Word COM 或 LibreOffice）。请你在下面二选一确认，我再据此定架构。

## 2. 全格式范围下的处理技术（纯 Node 内核）

| 格式 | 读 | 改 | 预览 |
|---|---|---|---|
| docx | 解压 + XML 解析正文/header/footer | 直接改 `word/document.xml`、`header*.xml`、`footer*.xml`（run 级替换） | Word COM / docx-preview |
| xlsx | `exceljs`/`sheetjs` 读单元格、样式 | `exceljs` 写单元格/样式/公式 | Word COM 导 PNG，或 `exceljs`→HTML 渲染 |
| pptx | `jszip` + XML 读 slide 文本 | 直接改 `ppt/slides/slideN.xml` 文本 run | LibreOffice / 逐页转图 |
| pdf | `pdfjs-dist` 抽取文本/页 | `pdf-lib` 做页面级编辑（合并/删除/加水印）；**文本重排极难** | 浏览器原样内嵌预览（最稳） |

> 说明：**pdf 的“编辑文本”是天坑**（PDF 本质是排版定稿）。建议 pdf 一期只做「抽取/合并/拆分/加水印/预览」，不做“像 Word 一样改正文”。这点需你确认。

## 3. 边界需求（你要求必须支持）

- **页码/日期等域**：改纯文本时不碰 `<w:fldSimple>`/`<w:instrText>`；只重写普通 `<w:t>`。若替换命中跨到域边界 → 警告并跳过该处，不破坏域。
- **页眉图片**：图片在 `word/media` + `rel`，替换文本时不动 media/rels，天然保留。
- **奇偶不同 / 首页不同页眉**：按 `sectPr` 的 `headerReference`/`footerReference` 的 `type`（default/first/even）逐一定位，配合 `titlePg`、`settings.xml` 的 `evenAndOddHeaders` 开关。
- **run 级拆分**：段落内拼接 run 文本做匹配，再回填；必要时合并相邻同格式 run。
- **备份**：每个被改文件旁生成 `xxx.docx.bak`（`.bak` 同名）。

## 4. 工作量重估（全格式 + 像素级预览，显著变大）

| 模块 | 估时 |
|---|---|
| docx 内核（run 替换、header/footer、域/图片保留） | 1.5–2 天 |
| xlsx 读写（exceljs） | 1 天 |
| pptx 文本编辑（XML） | 1 天 |
| pdf 抽取/合并/水印/预览（不做正文重排） | 1 天 |
| 预览引擎（Word COM 封装 + docx-preview 回退） | 1–1.5 天 |
| MCP App 面板（多格式列表/批量/结果/预览） | 1.5–2 天 |
| 市场 manifest + 发布 + 测试（含真实成套文件验收） | 1 天 |

≈ **7.5–9.5 天**（相比 MVP 翻倍）。建议**分批交付**：docx（含预览引擎）→ xlsx → pptx → pdf。

## 5. 建议里程碑（在“全做”范围内分阶段）

- **M1**：docx 全套 + 预览引擎（Word COM + 回退）+ 面板骨架上架。 → 先可用。
- **M2**：xlsx 读写。
- **M3**：pptx 文本编辑。
- **M4**：pdf 抽取/合并/水印/预览。
- 每阶段都能独立发布一版扩展。

## 6. 需要你最后确认的点

1. **渲染引擎**（关键）：选 **Word COM（Windows+Office，零体积，推荐）** 还是 **内置 LibreOffice（跨机一致但 +数百MB、非纯 Node）**？
2. **PDF 边界**：pdf 一期只做「抽取/合并/拆分/水印/预览」，**不做正文重排**，可以吗？
3. **分批**：同意按 M1→M4 分阶段交付（先 docx 可用），而不是一次性全上吗？
