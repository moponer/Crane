#!/usr/bin/env node
/**
 * 把 docx-preview 打包进面板 HTML（单文件面板，避免外部请求）。
 *
 * 为什么内联：MCP App 面板是宿主用 srcdoc / 资源文本加载的单页 HTML，
 * 相对路径的 <script src> 在沙箱 iframe 里不可靠，也可能被网络策略拦。
 * 内联成单一 HTML 最稳，代价是文件变大（~1MB）。
 *
 * 产物：ui/index.html（由 ui/panel.src.html + 内联 bundle 生成）
 * 用法：node scripts/build-panel.mjs [--check]
 *   --check 只校验 ui/index.html 与源文件是否同步（CI / 提交前用）
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const SRC = path.join(root, 'ui/panel.src.html');
const OUT = path.join(root, 'ui/index.html');
const MARKER = '/*DOCX_PREVIEW_BUNDLE*/';

async function bundle() {
  const result = await build({
    stdin: {
      contents: [
        "import * as docxPreview from 'docx-preview';",
        "import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';",
        // 引入 worker 模块会设置 globalThis.pdfjsWorker，pdfjs 据此走同线程 fake worker，
        // 不需要外链 worker 文件（面板是单文件 HTML，在沙箱 iframe 里无法加载相对路径）。
        "import 'pdfjs-dist/legacy/build/pdf.worker.mjs';",
        'window.docxPreview = docxPreview;',
        'window.pdfjsLib = pdfjsLib;',
      ].join('\n'),
      resolveDir: root,
      loader: 'js',
    },
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome110'],
    minify: true,
    write: false,
    legalComments: 'none',
  });
  return result.outputFiles[0].text;
}

async function main() {
  const check = process.argv.includes('--check');
  const template = await fs.readFile(SRC, 'utf8');
  if (!template.includes(MARKER)) {
    throw new Error(`ui/panel.src.html 里找不到占位符 ${MARKER}`);
  }
  const code = await bundle();
  // 防止 bundle 里出现 </script> 提前闭合标签
  const safe = code.replace(/<\/script/gi, '<\\/script');
  // 必须用函数式替换：压缩后的代码里含 `$&`、`$'` 等，字符串替换会被当成特殊替换模式。
  const html = template.replace(MARKER, () => safe);

  if (check) {
    const current = await fs.readFile(OUT, 'utf8').catch(() => null);
    if (current !== html) {
      console.error('ui/index.html 与 panel.src.html 不同步，请运行 node scripts/build-panel.mjs');
      process.exit(1);
    }
    console.log('面板产物已同步');
    return;
  }

  await fs.writeFile(OUT, html, 'utf8');
  const kb = (Buffer.byteLength(html) / 1024).toFixed(0);
  console.log(`已生成 ui/index.html（${kb} KB，含内联 docx-preview 与 pdfjs）`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
