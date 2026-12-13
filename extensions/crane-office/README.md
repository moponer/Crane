# crane-office

Crane 的 Office 文档扩展：**批量改 docx 正文、页眉、页脚的文本**，保留样式、图片、页码域与编号，
并能在面板里**真渲染预览**（内联 docx-preview）后高亮改动位置。

零第三方运行时依赖（ZIP 读写只用 Node 自带 `node:zlib`），除 MCP SDK 外不装别的东西。

## 为什么需要它

成套的体系文件（几十上百个 docx）经常要统一改标题、版本号、页眉页脚、落款。手工改既慢又容易漏；用「重排文档」类工具又会破坏格式。本扩展只重写 `<w:t>` 文本节点，其余 XML 原样保留，因此：

- 字体、字号、加粗、对齐 → 保留
- 页眉图片、页脚图片 → 保留
- 页码 / 日期 / 目录等**域代码** → 保留（含域匹配的段落会被跳过并报告）
- 表格、编号、关系 → 不动

## 工具

| 工具 | 作用 |
|---|---|
| `docx_inspect` | 段落/表格/section 数、各 section 的页眉页脚类型、是否含页码域与图片 |
| `docx_read_text` | 导出正文 + 页眉 + 页脚纯文本（`outlineOnly` 只看段落大纲） |
| `docx_replace` | 字符串/正则替换，`scope` = body / headers / footers / all；**默认 dryRun** |
| `docx_set_header_footer` | 设置某 section 的 `default` / `first` / `even` 页眉或页脚文本 |
| `docx_batch` | 对整个目录（可递归）批量替换，返回每文件命中数与失败原因 |
| `docx_list_dir` | 面板专用：列出目录里的 docx |
| `docx_read_binary` | 面板专用：返回 docx 原始字节（base64），供前端渲染 |

## 面板

「更多 → 应用」里打开「Office 文档批量处理」：

1. 填目录 → 加载 docx 列表；
2. 点文件看结构（section、页眉类型、页码域、图片标记），下方**渲染预览**真实还原版式
   （页眉图片、表格、页码都在），可切到「文本」看纯文本；
3. 填「查找 / 替换」，选范围 → 预览里**黄色高亮**命中位置；
4. **预览命中** → **执行替换**；写入后自动重新渲染，立刻看到改后效果；
5. 结果表列出每个文件的命中数、跳过数、备份位置。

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

- 不处理「跨页眉/页脚与正文之间」的移动式操作，只做文本替换。
- 段落内含域代码时，该段落的匹配会被**跳过并计数**（不冒险破坏域）。
- 渲染预览是 `docx-preview` 的前端渲染，复杂浮动图文/分栏可能与 Word 有差异（需要像素级请用 Word 打开确认）。
- 修订（track changes）标记的文本会按普通文本处理。
- 超长文档渲染较慢，可在面板里切「文本」看内容。
