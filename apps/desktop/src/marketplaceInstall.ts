import { createHash } from 'node:crypto';
import path from 'node:path';

/**
 * 市场扩展一键安装：把条目里列出的源文件下载到本机目录，视需要执行依赖安装。
 * 所有 IO 都通过参数注入，便于单测；不做任何隐式网络或文件操作。
 */

export interface MarketplaceInstallFile {
  /** 相对安装目录的路径，统一用 / 分隔。 */
  path: string;
  /** 文件内容地址，必须走主进程的白名单通道拉取。 */
  url: string;
  /** 期望的 sha256 十六进制摘要；提供时下载后必须一致。 */
  sha256?: string;
}

export interface MarketplaceInstallInput {
  id: string;
  version: string;
  files?: MarketplaceInstallFile[];
  /** 安装目录内需要执行 npm install 时置为 true。 */
  installDeps?: boolean;
  /** 依赖安装超时（毫秒），默认 180s。 */
  installDepsTimeoutMs?: number;
}

export interface MarketplaceInstallIO {
  /** 安装根目录的绝对路径。 */
  root: string;
  /** 拉取文件正文；非 200 或网络失败时抛错。 */
  fetchText: (url: string) => Promise<string>;
  mkdir: (dir: string) => Promise<void>;
  writeFile: (file: string, data: string) => Promise<void>;
  removeDir: (dir: string) => Promise<void>;
  /** 在 dir 内执行命令，返回退出码与输出。 */
  runCommand: (
    dir: string,
    command: string,
    args: string[],
    timeoutMs: number
  ) => Promise<{ code: number; stdout: string; stderr: string }>;
  /** 单文件下载超时（毫秒），默认 20s。 */
  downloadTimeoutMs?: number;
}

export interface MarketplaceInstallResult {
  dir: string;
  fileCount: number;
  depsInstalled: boolean;
}

/** 只保留安全字符，避免 id / version 里的 .. 或分隔符逃出安装根目录。 */
export function sanitizeSegment(value: string): string {
  const cleaned = value
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+/, '')
    .replace(/[-.]+$/, '');
  if (!cleaned) {
    throw new Error(`invalid path segment: ${JSON.stringify(value)}`);
  }
  return cleaned;
}

/** 形如 <root>/<id>@<version>，同一扩展的不同版本互不覆盖。 */
export function resolveInstallDir(root: string, id: string, version: string): string {
  return path.join(root, `${sanitizeSegment(id)}@${sanitizeSegment(version)}`);
}

/**
 * 解析条目里的相对路径，拒绝绝对路径、盘符与 `..`，
 * 保证写入的文件一定落在安装目录内。
 */
export function resolveTargetPath(installDir: string, relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, '/').trim();
  if (!normalized || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    throw new Error(`install file path must be relative: ${relativePath}`);
  }
  const segments = normalized.split('/');
  if (segments.some((segment) => segment === '..' || segment === '.' || segment === '')) {
    throw new Error(`install file path is not allowed: ${relativePath}`);
  }
  const target = path.resolve(installDir, ...segments);
  const base = path.resolve(installDir) + path.sep;
  if (!target.startsWith(base)) {
    throw new Error(`install file path escapes install dir: ${relativePath}`);
  }
  return target;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  }) as Promise<T>;
}

export async function installMarketplacePackage(
  input: MarketplaceInstallInput,
  io: MarketplaceInstallIO
): Promise<MarketplaceInstallResult> {
  const files = input.files ?? [];
  if (files.length === 0) {
    throw new Error('marketplace entry has no install files');
  }

  const dir = resolveInstallDir(io.root, input.id, input.version);
  const downloadTimeoutMs = io.downloadTimeoutMs ?? 20_000;
  const depsTimeoutMs = input.installDepsTimeoutMs ?? 180_000;

  // 先校验全部路径，避免写到一半才发现某个文件非法。
  const planned = files.map((file) => ({
    url: file.url,
    target: resolveTargetPath(dir, file.path),
    sha256: file.sha256?.toLowerCase(),
    displayPath: file.path,
  }));

  await io.removeDir(dir);

  try {
    for (const item of planned) {
      await io.mkdir(path.dirname(item.target));
      const body = await withTimeout(io.fetchText(item.url), downloadTimeoutMs, `download ${item.url}`);
      if (item.sha256) {
        // 下载即校验，不落盘未验证内容；失败走统一的半成品清理。
        const digest = createHash('sha256').update(body, 'utf8').digest('hex');
        if (digest !== item.sha256) {
          throw new Error(
            `sha256 mismatch for ${item.displayPath}: expected ${item.sha256}, got ${digest}`
          );
        }
      }
      await io.writeFile(item.target, body);
    }

    let depsInstalled = false;
    if (input.installDeps) {
      const result = await io.runCommand(
        dir,
        'npm',
        ['install', '--omit=dev', '--no-audit', '--no-fund'],
        depsTimeoutMs
      );
      if (result.code !== 0) {
        const detail = (result.stderr || result.stdout || '').trim().slice(0, 600);
        throw new Error(
          `npm install failed (exit ${result.code})${detail ? `: ${detail}` : ''}`
        );
      }
      depsInstalled = true;
    }

    return { dir, fileCount: planned.length, depsInstalled };
  } catch (error) {
    // 失败时清掉半成品，避免留下半装的目录被当成已安装。
    await io.removeDir(dir).catch(() => undefined);
    throw error;
  }
}
