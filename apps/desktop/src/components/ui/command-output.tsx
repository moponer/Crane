import React, { useMemo } from 'react';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneDark, oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { cn } from '../../utils';
import { useOptionalTheme } from '../../contexts/ThemeContext';
import { CODE_COLLAPSE_MASK, CodeCollapseBar, useCodeCollapse } from './code-collapse';

const dangerPattern = /\b(error|exception|failed|failure|fatal|panic|refused|ECONNREFUSED)\b/i;
const warningPattern = /\b(warn|warning|deprecated|timeout|timed out)\b/i;
const successPattern = /\b(ok|success|passed|pass|done|✅|✔)\b/i;

function lineClass(line: string): string {
  if (!line.trim()) return 'text-text-tertiary';
  if (dangerPattern.test(line)) return 'text-text-danger';
  if (warningPattern.test(line)) return 'text-text-warning';
  if (successPattern.test(line)) return 'text-text-success';
  return 'text-text-primary';
}

/**
 * 命令输出可能只是日志，也可能是整份源码。只在信号足够强时按代码高亮，
 * 避免把普通日志染色成代码。
 */
function detectLanguage(text: string): string | null {
  const sample = text.slice(0, 8000);
  const trimmed = sample.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      JSON.parse(trimmed);
      return 'json';
    } catch {
      // Not JSON; keep looking.
    }
  }

  const count = (patterns: RegExp[]) => patterns.reduce((total, pattern) => total + (pattern.test(sample) ? 1 : 0), 0);

  const javascript = count([
    /(?:^|\n)\s*['"]use strict['"]\s*;?/,
    /\b(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=/,
    /\bfunction\s*[A-Za-z_$]*\s*\(/,
    /=>/,
    /\b(?:require|import)\s*\(/,
    /\bmodule\.exports\b/,
    /\b(?:document|window)\./,
    /\baddEventListener\s*\(/,
    /\bconsole\.(?:log|error|warn)\s*\(/,
  ]);
  if (javascript >= 3) return 'javascript';

  const python = count([
    /(?:^|\n)\s*def\s+\w+\s*\(/,
    /(?:^|\n)\s*from\s+[\w.]+\s+import\s+/,
    /(?:^|\n)\s*import\s+[\w.]+/,
    /(?:^|\n)\s*class\s+\w+.*:/,
    /\bprint\(/,
  ]);
  if (python >= 2) return 'python';

  const go = count([
    /(?:^|\n)\s*package\s+\w+/,
    /(?:^|\n)\s*func\s+/,
    /\b:=\s*/,
    /(?:^|\n)\s*import\s+\(/,
  ]);
  if (go >= 2) return 'go';

  const rust = count([
    /(?:^|\n)\s*fn\s+\w+/,
    /(?:^|\n)\s*(?:let mut|impl|use)\s+/,
    /println!\(/,
    /->\s*Result</,
  ]);
  if (rust >= 2) return 'rust';

  const sql = count([
    /(?:^|\n)\s*SELECT\b[\s\S]*\bFROM\b/i,
    /(?:^|\n)\s*INSERT\s+INTO\b/i,
    /(?:^|\n)\s*UPDATE\s+\w+\s+SET\b/i,
    /(?:^|\n)\s*CREATE\s+TABLE\b/i,
  ]);
  if (sql >= 1) return 'sql';

  const shell = count([
    /^#!\/(?:usr\/)?bin\/(?:ba|z|da)?sh/,
    /(?:^|\n)\s*(?:sudo|apt-get|apt|brew|npm|pnpm|yarn|git)\s+\S+/,
    /(?:^|\n)\s*export\s+[A-Z_][A-Z0-9_]*=/,
  ]);
  if (shell >= 2) return 'bash';

  return null;
}

export interface CommandOutputProps {
  text: string;
  className?: string;
}

/** 命令输出：行号 + 代码高亮；长输出可双击或点底部按钮收起。 */
export const CommandOutput: React.FC<CommandOutputProps> = ({ text, className }) => {
  const theme = useOptionalTheme()?.resolvedTheme ?? 'light';
  const normalized = text.replace(/\r\n/g, '\n').replace(/\n+$/, '');
  const lines = normalized.split('\n');
  const language = useMemo(() => detectLanguage(normalized), [normalized]);
  const { isLong, expanded, toggle } = useCodeCollapse(lines.length);
  const collapsed = isLong && !expanded;
  const prismTheme = theme === 'dark' ? oneDark : oneLight;

  return (
    <div
      className={cn('group relative min-w-0 font-mono text-[11px] leading-4', className)}
      onDoubleClick={isLong ? toggle : undefined}
    >
      <div
        className={cn(
          'overflow-x-auto',
          collapsed && 'max-h-72 overflow-y-hidden',
          // 展开也限制在视口内滚动，否则 800 行会把页面拉成上万像素。
          isLong && expanded && 'max-h-[60vh] overflow-y-auto'
        )}
        style={collapsed ? CODE_COLLAPSE_MASK : undefined}
      >
        {language ? (
          <SyntaxHighlighter
            language={language}
            style={prismTheme}
            PreTag="div"
            showLineNumbers
            wrapLongLines
            customStyle={{
              margin: 0,
              padding: 0,
              background: 'transparent',
              fontSize: '11px',
              lineHeight: '1rem',
            }}
            lineNumberStyle={{
              minWidth: '2rem',
              paddingRight: '0.5rem',
              textAlign: 'right',
              color: 'var(--color-text-tertiary)',
              userSelect: 'none',
            }}
            codeTagProps={{ style: { fontFamily: 'var(--font-mono)', fontSize: '11px' } }}
          >
            {normalized}
          </SyntaxHighlighter>
        ) : (
          <div>
            {lines.map((line, index) => (
              <div key={index} className="flex">
                <span className="w-8 shrink-0 select-none pr-2 text-right text-text-tertiary">
                  {index + 1}
                </span>
                <span className={cn('min-w-0 flex-1 whitespace-pre-wrap break-all pr-3', lineClass(line))}>
                  {line || ' '}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
      <CodeCollapseBar isLong={isLong} expanded={expanded} lines={lines.length} onToggle={toggle} />
    </div>
  );
};
