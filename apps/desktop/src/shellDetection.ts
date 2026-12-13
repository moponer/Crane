/**
 * 选择 shell 的可执行文件。
 *
 * 背景：Windows 默认 `cmd` 的控制台代码页是 OEM（中文 936/GBK），而 PowerShell 5.1
 * 的 `Get-Content` 又按 ANSI 解码 UTF-8 文件——两者都会把中文变成乱码。PowerShell 7
 * 默认 UTF-8，bash（Git Bash / MSYS2）也天然 UTF-8，因此优先用它们。
 *
 * 顺序（可用 CRANE_SHELL 覆盖）：
 *   bash（自带 → CRANE_BASH → 注册表 GitForWindows → 常见路径 → where bash）
 *   → pwsh（PowerShell 7）
 *   → powershell（5.1，最后手段）
 *   → cmd
 *
 * 选择结果会作为 GOOSE_SHELL 传给引擎；引擎按可执行文件名决定调用参数，
 * 并把对应方言写进工具描述，模型据此写命令。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export type ShellKind = 'bash' | 'sh' | 'pwsh' | 'powershell' | 'cmd';

export interface ShellChoice {
  /** 传给引擎的可执行文件（绝对路径或裸名） */
  shell: string;
  kind: ShellKind;
  /** 从哪里找到的，便于排障 */
  source: string;
}

export interface ShellDetectionDeps {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  exists: (candidate: string) => boolean;
  /** `where <name>`，返回候选路径；失败返回空数组 */
  where: (name: string) => string[];
  /** 读取 Git for Windows 安装路径（注册表）；失败返回 null */
  gitInstallPath: () => string | null;
  /** 打包后随应用分发的 bash 目录（可不存在） */
  bundledBashPath?: string;
  /** 打包后随应用分发的 busybox `sh.exe`（无 Git Bash 的机器兜底） */
  bundledShPath?: string;
}

const BASH_CANDIDATES = [
  'C:/Program Files/Git/usr/bin/bash.exe',
  'C:/Program Files (x86)/Git/usr/bin/bash.exe',
  'C:/Program Files/Git/bin/bash.exe',
  'D:/Program Files/Git/usr/bin/bash.exe',
  'E:/Program Files/Git/usr/bin/bash.exe',
  'F:/Program Files/Git/usr/bin/bash.exe',
  'C:/msys64/usr/bin/bash.exe',
  'D:/msys64/usr/bin/bash.exe',
];

const PWSH_CANDIDATES = [
  'C:/Program Files/PowerShell/7/pwsh.exe',
  'C:/Program Files (x86)/PowerShell/7/pwsh.exe',
  'D:/Program Files/PowerShell/7/pwsh.exe',
];

/** WSL 的 bash 存根：不在 Windows 侧执行，必须排除。 */
function isWslStub(candidate: string): boolean {
  return /[\\/]system32[\\/]bash\.exe$/i.test(candidate);
}

function normalize(candidate: string): string {
  return candidate.replace(/\\/g, '/');
}

export function detectShell(deps: ShellDetectionDeps): ShellChoice {
  const { platform, env } = deps;

  if (platform !== 'win32') {
    const explicit = env.CRANE_SHELL?.trim();
    if (explicit) return { shell: explicit, kind: 'bash', source: 'CRANE_SHELL' };
    return { shell: env.SHELL || 'bash', kind: 'bash', source: 'default-unix' };
  }

  // 1) 显式指定优先，但拒绝 WSL 存根
  const explicit = env.CRANE_SHELL?.trim();
  if (explicit) {
    if (!isWslStub(explicit)) {
      const kind: ShellKind = /pwsh/i.test(explicit)
        ? 'pwsh'
        : /powershell/i.test(explicit)
          ? 'powershell'
          : /cmd(\.exe)?$/i.test(explicit)
            ? 'cmd'
            : 'bash';
      return { shell: explicit, kind, source: 'CRANE_SHELL' };
    }
  }

  // 2) bash：自带 → CRANE_BASH → Git 安装目录 → 常见路径 → where
  if (deps.bundledBashPath && deps.exists(deps.bundledBashPath)) {
    return { shell: deps.bundledBashPath, kind: 'bash', source: 'bundled' };
  }
  const envBash = env.CRANE_BASH?.trim();
  if (envBash && deps.exists(envBash)) {
    return { shell: envBash, kind: 'bash', source: 'CRANE_BASH' };
  }
  const gitPath = deps.gitInstallPath();
  if (gitPath) {
    for (const rel of ['usr/bin/bash.exe', 'bin/bash.exe']) {
      const candidate = path.join(gitPath, rel);
      if (deps.exists(candidate)) return { shell: candidate, kind: 'bash', source: 'registry' };
    }
  }
  for (const candidate of BASH_CANDIDATES) {
    if (deps.exists(candidate)) return { shell: candidate, kind: 'bash', source: 'common-path' };
  }
  for (const found of deps.where('bash')) {
    if (!isWslStub(found) && deps.exists(found)) {
      return { shell: found, kind: 'bash', source: 'where' };
    }
  }

  // 3) 自带 busybox sh：没有 Git Bash 的机器也有 POSIX 工具与 UTF-8 语义。
  //    输出是 GBK 字节，引擎的解码器会按 GB18030 还原，不影响中文。
  if (deps.bundledShPath && deps.exists(deps.bundledShPath)) {
    return { shell: deps.bundledShPath, kind: 'sh', source: 'bundled-busybox' };
  }

  // 4) PowerShell 7（UTF-8 默认）
  for (const candidate of PWSH_CANDIDATES) {
    if (deps.exists(candidate)) return { shell: candidate, kind: 'pwsh', source: 'common-path' };
  }
  for (const found of deps.where('pwsh')) {
    if (deps.exists(found)) return { shell: found, kind: 'pwsh', source: 'where' };
  }

  // 5) Windows PowerShell 5.1：能跑，但读 UTF-8 文件要显式 -Encoding UTF8
  for (const found of deps.where('powershell')) {
    if (deps.exists(found)) return { shell: found, kind: 'powershell', source: 'where' };
  }

  return { shell: 'cmd', kind: 'cmd', source: 'fallback' };
}

/** 生产环境依赖：真实文件系统 / where / 注册表。 */
export function createShellDetectionDeps(
  bundledBashPath?: string,
  bundledShPath?: string
): ShellDetectionDeps {
  return {
    platform: process.platform,
    env: process.env as Record<string, string | undefined>,
    exists: (candidate) => {
      try {
        return fs.existsSync(candidate);
      } catch {
        return false;
      }
    },
    where: (name) => {
      try {
        const output = execFileSync('where', [name], { encoding: 'utf8', windowsHide: true });
        return output
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean);
      } catch {
        return [];
      }
    },
    gitInstallPath: () => {
      try {
        const output = execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\GitForWindows', '/v', 'InstallPath'], {
          encoding: 'utf8',
          windowsHide: true,
        });
        const match = /InstallPath\s+REG_\w+\s+(.+)/i.exec(output);
        return match ? normalize(match[1].trim()) : null;
      } catch {
        return null;
      }
    },
    bundledBashPath,
    bundledShPath,
  };
}

/** 一行摘要，用于日志与设置页展示。 */
export function describeShell(choice: ShellChoice): string {
  const label =
    choice.kind === 'bash'
      ? 'bash（POSIX，UTF-8）'
      : choice.kind === 'sh'
        ? 'busybox sh（自带 POSIX 兜底）'
        : choice.kind === 'pwsh'
          ? 'PowerShell 7（UTF-8 默认）'
          : choice.kind === 'powershell'
            ? 'Windows PowerShell 5.1（已注入 UTF-8 默认编码）'
            : 'cmd（OEM 代码页，可能乱码）';
  return `${label} — ${choice.shell}（来源：${choice.source}）`;
}
