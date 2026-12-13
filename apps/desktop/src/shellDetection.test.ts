import { describe, expect, it } from 'vitest';

import { detectShell, describeShell, type ShellDetectionDeps } from './shellDetection';

function deps(overrides: Partial<ShellDetectionDeps> & { files?: string[]; whereMap?: Record<string, string[]>; git?: string | null }): ShellDetectionDeps {
  const files = new Set((overrides.files ?? []).map((f) => f.replace(/\\/g, '/')));
  return {
    platform: overrides.platform ?? 'win32',
    env: overrides.env ?? {},
    exists: (candidate) => files.has(candidate.replace(/\\/g, '/')),
    where: (name) => overrides.whereMap?.[name] ?? [],
    gitInstallPath: () => (overrides.git === undefined ? null : overrides.git),
    bundledBashPath: overrides.bundledBashPath,
    bundledShPath: overrides.bundledShPath,
  };
}

describe('detectShell', () => {
  it('优先用自带的 bash', () => {
    const choice = detectShell(
      deps({ files: ['C:/app/resources/bash/usr/bin/bash.exe'], bundledBashPath: 'C:/app/resources/bash/usr/bin/bash.exe' })
    );
    expect(choice.kind).toBe('bash');
    expect(choice.source).toBe('bundled');
  });

  it('其次用 CRANE_BASH', () => {
    const choice = detectShell(deps({ env: { CRANE_BASH: 'D:/tools/bash.exe' }, files: ['D:/tools/bash.exe'] }));
    expect(choice.kind).toBe('bash');
    expect(choice.source).toBe('CRANE_BASH');
  });

  it('用注册表里的 Git 安装路径（支持非 C 盘）', () => {
    const choice = detectShell(
      deps({ git: 'F:/Program Files/Git', files: ['F:/Program Files/Git/usr/bin/bash.exe'] })
    );
    expect(choice.kind).toBe('bash');
    expect(choice.shell.replace(/\\/g, '/')).toBe('F:/Program Files/Git/usr/bin/bash.exe');
    expect(choice.source).toBe('registry');
  });

  it('回退到常见安装路径', () => {
    const choice = detectShell(deps({ files: ['C:/Program Files/Git/usr/bin/bash.exe'] }));
    expect(choice.kind).toBe('bash');
    expect(choice.source).toBe('common-path');
  });

  it('排除 WSL 存根，改用 pwsh 7', () => {
    const choice = detectShell(
      deps({
        whereMap: { bash: ['C:\\Windows\\System32\\bash.exe'], pwsh: [] },
        files: ['C:/Program Files/PowerShell/7/pwsh.exe', 'C:/Windows/System32/bash.exe'],
      })
    );
    expect(choice.kind).toBe('pwsh');
    expect(choice.shell).toBe('C:/Program Files/PowerShell/7/pwsh.exe');
  });

  it('没有 bash / pwsh 时用 powershell 5.1', () => {
    const choice = detectShell(
      deps({
        whereMap: { powershell: ['C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'] },
        files: ['C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'],
      })
    );
    expect(choice.kind).toBe('powershell');
  });

  it('什么都没有时回退 cmd', () => {
    const choice = detectShell(deps({}));
    expect(choice.kind).toBe('cmd');
    expect(choice.source).toBe('fallback');
  });

  it('CRANE_SHELL 显式指定 pwsh 时优先于 bash', () => {
    const choice = detectShell(
      deps({
        env: { CRANE_SHELL: 'C:/Program Files/PowerShell/7/pwsh.exe' },
        files: ['C:/Program Files/PowerShell/7/pwsh.exe', 'C:/Program Files/Git/usr/bin/bash.exe'],
      })
    );
    expect(choice.kind).toBe('pwsh');
    expect(choice.source).toBe('CRANE_SHELL');
  });

  it('CRANE_SHELL 指向 WSL 存根时忽略它', () => {
    const choice = detectShell(
      deps({
        env: { CRANE_SHELL: 'C:\\Windows\\System32\\bash.exe' },
        files: ['C:/Windows/System32/bash.exe', 'C:/Program Files/Git/usr/bin/bash.exe'],
      })
    );
    expect(choice.shell).toBe('C:/Program Files/Git/usr/bin/bash.exe');
    expect(choice.source).not.toBe('CRANE_SHELL');
  });

  it('非 Windows 直接用 bash', () => {
    const choice = detectShell(deps({ platform: 'darwin', env: { SHELL: '/bin/zsh' } }));
    expect(choice.shell).toBe('/bin/zsh');
    expect(choice.source).toBe('default-unix');
  });

  it('没有 bash 时用自带的 busybox sh', () => {
    const choice = detectShell(
      deps({
        files: ['C:/app/resources/shell/sh.exe'],
        bundledShPath: 'C:/app/resources/shell/sh.exe',
      })
    );
    expect(choice.kind).toBe('sh');
    expect(choice.source).toBe('bundled-busybox');
  });

  it('有 bash 时优先 bash，不用 busybox', () => {
    const choice = detectShell(
      deps({
        files: ['C:/Program Files/Git/usr/bin/bash.exe', 'C:/app/resources/shell/sh.exe'],
        bundledBashPath: 'C:/app/resources/bash/usr/bin/bash.exe',
        bundledShPath: 'C:/app/resources/shell/sh.exe',
      })
    );
    expect(choice.kind).toBe('bash');
  });

  it('describeShell 给出可读摘要', () => {
    expect(describeShell({ shell: '/usr/bin/bash', kind: 'bash', source: 'registry' })).toContain('bash');
    expect(describeShell({ shell: 'cmd', kind: 'cmd', source: 'fallback' })).toContain('可能乱码');
  });
});
