/**
 * 账号投稿：把本地扩展目录收集成投稿 payload（base64 + sha256），
 * 并以账号 Bearer 提交到 Crane 云端。token 只在主进程使用，渲染层不可见。
 *
 * 收集规则与云端 assetPathSchema 一致：只收相对路径的常规文件，
 * 跳过 node_modules / .git 等目录，大小与总量上限与云端对齐。
 */

import { createHash } from 'node:crypto';
import type { Dirent } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

export const MAX_FILE_BYTES = 512 * 1024;
export const MAX_TOTAL_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 200;

const SKIP_DIRS = new Set(['node_modules', '.git', '.DS_Store', 'dist', 'out']);

export interface CollectedFile {
  path: string;
  content_base64: string;
  sha256: string;
}

export interface SubmissionManifestInput {
  id: string;
  name: string;
  version: string;
  title: string;
  description: string;
  author?: string;
  tags?: string[];
  cmd?: string;
  argsTemplate?: string[];
  installDeps?: boolean;
}

export class SubmitError extends Error {
  constructor(
    message: string,
    readonly code: string
  ) {
    super(message);
    this.name = 'SubmitError';
  }
}

/** 递归收集目录下的常规文件（有预算上限），返回相对路径列表。 */
async function walk(dir: string, base: string, collected: string[], depth: number): Promise<void> {
  if (depth > 16) throw new SubmitError('directory nesting too deep', 'SUBMIT_DIR_TOO_DEEP');
  let entries: Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (error) {
    throw new SubmitError(`cannot read directory: ${String(error)}`, 'SUBMIT_DIR_UNREADABLE');
  }
  for (const entry of entries) {
    if (collected.length >= MAX_FILES) {
      throw new SubmitError(`too many files (max ${MAX_FILES})`, 'SUBMIT_TOO_MANY_FILES');
    }
    if (SKIP_DIRS.has(entry.name)) continue;
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walk(absolute, base, collected, depth + 1);
      continue;
    }
    if (!entry.isFile()) continue;
    collected.push(path.relative(base, absolute).replace(/\\/g, '/'));
  }
}

/** 收集目录为投稿文件列表；超限抛 SubmitError，不静默截断。 */
export async function collectExtensionFiles(extensionDir: string): Promise<CollectedFile[]> {
  const absoluteDir = path.resolve(extensionDir);
  const relativePaths: string[] = [];
  await walk(absoluteDir, absoluteDir, relativePaths, 0);
  if (relativePaths.length === 0) {
    throw new SubmitError('extension directory is empty', 'SUBMIT_DIR_EMPTY');
  }
  relativePaths.sort();
  const files: CollectedFile[] = [];
  let total = 0;
  for (const relativePath of relativePaths) {
    const buffer = await fs.readFile(path.join(absoluteDir, relativePath));
    if (buffer.length > MAX_FILE_BYTES) {
      throw new SubmitError(`file too large: ${relativePath}`, 'SUBMIT_FILE_TOO_LARGE');
    }
    total += buffer.length;
    if (total > MAX_TOTAL_BYTES) {
      throw new SubmitError(`total payload too large (max ${MAX_TOTAL_BYTES} bytes)`, 'SUBMIT_PAYLOAD_TOO_LARGE');
    }
    files.push({
      path: relativePath,
      content_base64: buffer.toString('base64'),
      sha256: createHash('sha256').update(buffer).digest('hex'),
    });
  }
  return files;
}

export interface SubmitPayload {
  id: string;
  name: string;
  version: string;
  title: string;
  description: string;
  author?: string;
  tags?: string[];
  type: 'stdio';
  install: {
    type: 'stdio';
    cmd?: string;
    args_template?: string[];
    install_deps?: boolean;
  };
  files: CollectedFile[];
}

/** 组装投稿 payload；文件清单里必须包含 package.json 或入口文件之外的任意文件均可。 */
export function buildSubmission(
  manifest: SubmissionManifestInput,
  files: CollectedFile[]
): SubmitPayload {
  const payload: SubmitPayload = {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    title: manifest.title,
    description: manifest.description,
    ...(manifest.author ? { author: manifest.author } : {}),
    ...(manifest.tags?.length ? { tags: manifest.tags } : {}),
    type: 'stdio',
    install: {
      type: 'stdio',
      ...(manifest.cmd ? { cmd: manifest.cmd } : {}),
      ...(manifest.argsTemplate?.length ? { args_template: manifest.argsTemplate } : {}),
      ...(manifest.installDeps ? { install_deps: true } : {}),
    },
    files,
  };
  return payload;
}

export interface SubmitResult {
  id: string;
  version: string;
  status: string;
}

/** 以账号 Bearer 提交投稿；返回 201 表示进入审核队列。 */
export async function submitToCloud(
  baseUrl: string,
  token: string,
  payload: SubmitPayload
): Promise<SubmitResult> {
  let response: Response;
  try {
    response = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/v1/marketplace/submissions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    throw new SubmitError(String(error), 'SUBMIT_NETWORK');
  }
  const body = await response.text();
  if (response.status === 201) {
    return JSON.parse(body) as SubmitResult;
  }
  let code = `SUBMIT_HTTP_${response.status}`;
  try {
    const parsed = JSON.parse(body) as { error?: { code?: string } };
    if (parsed.error?.code) code = parsed.error.code;
  } catch {
    // 非 JSON 错误体，保留 HTTP 状态码。
  }
  throw new SubmitError(body.slice(0, 600) || code, code);
}
