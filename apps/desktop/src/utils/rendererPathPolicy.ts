import os from 'node:os';
import path from 'node:path';

/**
 * 主进程侧的渲染层文件操作路径策略。
 *
 * 渲染层通过 IPC 请求读写文件时，主进程不再接受任意绝对路径，而是把
 * 目标限制在若干"许可根"内：窗口绑定的工作目录、userData、用户主目录，
 * 以及用户在原生对话框里显式选择过的路径。路径比较统一 resolve，并按
 * 平台做大小写归一（Windows 不区分大小写）。
 */

const CASE_INSENSITIVE = process.platform === 'win32';

/** 归一路径，作为许可根 / 比较用的键。 */
export function normalizePathKey(target: string): string {
  const resolved = path.resolve(target);
  return CASE_INSENSITIVE ? resolved.toLowerCase() : resolved;
}

/** target 是否位于 root 内（含相等）。 */
export function isPathInside(target: string, root: string): boolean {
  const normalizedTarget = normalizePathKey(target);
  const normalizedRoot = normalizePathKey(root);
  const rootWithSep = normalizedRoot.endsWith(path.sep)
    ? normalizedRoot
    : normalizedRoot + path.sep;
  return normalizedTarget === normalizedRoot || normalizedTarget.startsWith(rootWithSep);
}

/** target 是否位于任一许可根内（忽略空值）。 */
export function isPathInsideAny(
  target: string,
  roots: ReadonlyArray<string | null | undefined>
): boolean {
  return roots.some((root) => {
    if (typeof root !== 'string' || root.length === 0) return false;
    return isPathInside(target, root);
  });
}

/**
 * 会经 shell 打开、且默认处理器可能直接执行的危险扩展名。
 * 所有走 shell.openPath / openPath 的路径都应先排除这些扩展。
 */
const EXECUTABLE_EXTENSIONS = new Set([
  '.exe',
  '.bat',
  '.cmd',
  '.com',
  '.scr',
  '.ps1',
  '.psm1',
  '.msi',
  '.msp',
  '.mst',
  '.jar',
  '.vbs',
  '.vbe',
  '.js',
  '.jse',
  '.wsf',
  '.wsh',
  '.hta',
  '.cpl',
  '.msc',
  '.lnk',
  '.reg',
  '.scf',
  '.sh',
  '.bash',
  '.zsh',
  '.command',
  '.workflow',
  '.app',
  '.deb',
  '.rpm',
  '.apk',
  '.py',
  '.pyw',
  '.pl',
  '.rb',
  '.lua',
]);

export function hasExecutableExtension(target: string): boolean {
  return EXECUTABLE_EXTENSIONS.has(path.extname(target).toLowerCase());
}

/**
 * preview:open（"在系统中打开"）允许的扩展名白名单。
 *
 * 取舍：预览面板的"Open in system"按钮只应作用于已经能被 preview:read
 * 预览的文件。这里放行图片 / PDF / 文档与常见代码文件，排除脚本类
 * （.js/.ps1/.sh/.py 等）——它们在系统默认处理器里会直接执行，等于把
 * "打开文件"变成"执行文件"。
 */
const PREVIEW_OPEN_SAFE_EXTENSIONS = new Set([
  // 图片
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.bmp',
  // 文档
  '.pdf',
  '.md',
  '.markdown',
  '.txt',
  '.log',
  '.json',
  '.jsonc',
  '.yml',
  '.yaml',
  '.toml',
  '.ini',
  '.env',
  '.css',
  '.scss',
  '.less',
  '.html',
  '.htm',
  '.xml',
  // Office / 电子表格文档（由系统默认应用打开，不在应用内执行）
  '.doc',
  '.docx',
  '.docm',
  '.xls',
  '.xlsx',
  '.xlsm',
  '.ppt',
  '.pptx',
  '.pptm',
  '.odt',
  '.ods',
  '.odp',
  '.csv',
  '.rtf',
  // 代码（不含脚本类执行扩展）
  '.ts',
  '.tsx',
  '.jsx',
  '.rs',
  '.go',
  '.java',
  '.c',
  '.h',
  '.cpp',
  '.hpp',
  '.cs',
  '.sql',
  '.graphql',
  '.vue',
  '.svelte',
]);

export function isSafePreviewOpenExtension(target: string): boolean {
  return PREVIEW_OPEN_SAFE_EXTENSIONS.has(path.extname(target).toLowerCase());
}

/** @ 文件扫描的兜底起点：home 的父目录（Windows 上是 C:\Users，unix 上是 /home、/Users）。 */
export function defaultFileScanRoot(): string {
  return path.dirname(os.homedir());
}
