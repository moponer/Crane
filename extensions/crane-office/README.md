# crane-office

Crane 的 Office 文档扩展：**批量改 docx 正文/页眉/页脚、xlsx 单元格、pptx 幻灯片与备注的文本**，
外加 **PDF 的抽取 / 合并 / 拆分 / 加水印**；保留样式、图片、页码域、编号、公式、合并单元格、版式与图表。

docx / pptx 的 ZIP 与 XML 读写零第三方依赖（只用 Node 自带 `node:zlib`）；
xlsx 用 `exceljs`；PDF 用 `pdf-lib` + `pdfjs-dist`。

## 为什么需要它

成套的体系文件（几十上百个 docx）经常要统一改标题、版本号、页眉页脚、落款。手工改既慢又容易漏；用「重排文档」类工具又会破坏格式。本扩展只重写 `<w:t>` 文本节点，其余 XML 原样保留，因此：

- 字体、字号、加粗、对齐 → 保留
- 页眉图片、页脚图片 → 保留
- 页码 / 日期 / 目录等**域代码** → 保留（含域匹配的段落会被跳过并报告）
- 表格、编号、关系 → 不动

## 工具

### docx

| 工具 | 作用 |
|---|---|
| `docx_inspect` | 段落/表格/section 数、各 section 的页眉页脚类型、是否含页码域与图片 |
| `docx_read_text` | 导出正文 + 页眉 + 页脚纯文本（`outlineOnly` 只看段落大纲） |
| `docx_replace` | 字符串/正则替换，`scope` = body / headers / footers / all；**默认 dryRun** |
| `docx_set_header_footer` | 设置某 section 的 `default` / `first` / `even` 页眉或页脚文本 |

### xlsx

| 工具 | 作用 |
|---|---|
| `xlsx_inspect` | 工作表名、行列数、公式数量、首行表头 |
| `xlsx_read` | 读单元格为二维数组；公式标 `f=true` 并给出 `fx` 公式文本；合并从属格留空 |
| `xlsx_replace` | 单元格文本替换，**自动跳过公式格并计数**；`matchWholeCell` 支持整格匹配 |
| `xlsx_write_cells` | 按 `address` 或 `(row, col)` 写值；**拒绝覆盖公式格** |

### 通用

| 工具 | 作用 |
|---|---|
| `docx_batch` | 对整个目录（可递归）批量替换 docx / xlsx / pptx，`kinds` 可限定类型 |
| `office_list_dir` | 面板专用：列出目录里的 docx / xlsx / pptx / pdf |
| `docx_read_binary` | 面板专用：返回 docx 原始字节（base64），供前端渲染 |

### pptx

| 工具 | 作用 |
|---|---|
| `pptx_inspect` | 每页段落/文本片段数、是否含图片/表格/图表、备注数量 |
| `pptx_read` | 导出每页文本与演讲者备注（可按页过滤） |
| `pptx_replace` | 替换幻灯片 / 备注文本（跨 run 安全），`scope` = slides / notes / all |

### pdf（只做非重排操作）

| 工具 | 作用 |
|---|---|
| `pdf_inspect` | 页数、页面尺寸与横竖版、文字量（判断扫描件）、标题/作者 |
| `pdf_extract_text` | 按页抽取文本（扫描件无文字层，会返回空） |
| `pdf_merge` | 多个 PDF 按顺序合并，页面内容原样保留 |
| `pdf_split` | 按页码范围或每页一个拆分 |
| `pdf_watermark` | 每页叠加文字水印（透明度/字号/角度可调），不改原内容 |
| `pdf_read_binary` | 面板专用：返回 PDF 字节，供内嵌预览 |

> PDF 是排版定稿格式，**不做正文重排**（改正文几乎必然破坏版式）。

## 面板

「更多 → 应用」里打开「Office 文档批量处理」：

1. 填目录 → 加载文件列表（docx / xlsx / pptx / pdf 混排，带类型标签）；
2. **docx**：真实渲染预览（页眉图片、表格、页码都在），可切「文本」；**xlsx**：表格预览，
   公式格以 `=公式` 斜体标出、合并单元格不重复；**pptx**：按页的文本卡片 + 备注；
   **pdf**：pdfjs 画布渲染预览（前 30 页）+ 按页文本（扫描件会标注；「文本」标签看全文）；
   选中 PDF 后下方出现「PDF 工具」面板，可直接加水印（覆盖前自动备份）、按范围/每页拆分、与其他 PDF 合并；
3. 填「查找 / 替换」→ 预览里**黄色高亮**命中（docx 高亮文本、xlsx 高亮整格、pptx 高亮命中页、pdf 高亮命中页）；
4. **预览命中** → **执行替换**；docx 写入后自动重新渲染；pdf 不参与替换（只做下面这些操作）；
5. 结果表列出每个文件/工作表的命中数、跳过数、备份位置。

渲染预览由 `docx-preview` 提供，**已内联进 `ui/index.html`**（单个 HTML，无外部请求、无 CDN）。
它是纯前端渲染，不等同 Word 排版引擎：复杂浮动图文、分栏可能与 Word 有细微差异。

### 重新构建面板（仅开发时需要）

```bash
npm i -D docx-preview@0.4.1 esbuild
node scripts/build-panel.mjs          # 生成 ui/index.html
node scripts/build-panel.mjs --check  # 校验产物与源文件同步
```

面板源文件是 `ui/panel.src.html`，`ui/index.html` 是**生成产物**，不要手改。

## 安全约定

- **默认 dryRun**：`docx_replace` / `docx_batch` 不显式传 `dryRun: false` 不会写文件。
- **自动备份**：真正写入前把原文件复制为 `xxx.docx.bak`；若 `.bak` 已存在则加时间戳，不覆盖旧备份。
- **原子写**：先写临时文件再 `rename`，中途失败不会留下半个文件。
- **只支持 `.docx`**：旧版 `.doc`（二进制）直接报错，请先用 Word 另存为 `.docx`。
- **跳过锁文件**：批量时忽略 Word 生成的 `~$xxx.docx`。

## 开发

```bash
cd extensions/crane-office
npm install
node --test test/*.test.mjs     # 内核与文件层测试
npm run fixtures                # 需要 python-docx，仅用于生成测试样本
node src/server.mjs             # 以 MCP stdio 启动
```

测试样本覆盖：跨 run 拆分的中文句子、页码域、首页页眉图片、两个 section、表格。

## 已知边界

- PDF 只做抽取/合并/拆分/水印，不做正文重排与替换；面板渲染预览最多画前 30 页（文本仍可全量抽取）。PDF 含中文水印需要系统里有可嵌入的 .ttf/.otf 中文字体（可用 `CRANE_OFFICE_CJK_FONT` 指定），加密 PDF 会给出明确报错。
- 不处理「跨页眉/页脚与正文之间」的移动式操作，只做文本替换。
- docx 段落内含域代码时，该段落的匹配会被**跳过并计数**（不冒险破坏域）。
- xlsx 公式单元格一律**不替换也不覆盖**，只报告跳过数；公式的缓存结果由 Excel 打开时重算。
- xlsx 只写值，不新增/删除行列、不改样式与图表。
- pptx 只改文本，不改版式、不动图片/图表/动画；面板对 pptx 是**文本预览**，不做图形渲染。
- docx 渲染预览是 `docx-preview` 的前端渲染，复杂浮动图文/分栏可能与 Word 有差异。
- 修订（track changes）标记的文本会按普通文本处理。
- 只支持 `.docx` / `.xlsx` / `.pptx`；`.doc` / `.xls` / `.ppt` 明确报错，请先另存为新格式。
