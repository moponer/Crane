import React, { useMemo, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { cn } from '../../utils';

/** 文件类型图标：颜色取该语言/格式的自有标识色（属于“数据自带色”，不参与主题换色）。 */
const LANGUAGES: Array<{ test: RegExp; label: string; bg: string; fg: string }> = [
  { test: /\.tsx?$/i, label: 'TS', bg: '#3178c6', fg: '#ffffff' },
  { test: /\.(jsx?|mjs|cjs)$/i, label: 'JS', bg: '#f7df1e', fg: '#1f1f1f' },
  { test: /\.json$/i, label: '{}', bg: '#cbcb41', fg: '#1f1f1f' },
  { test: /\.(md|mdx)$/i, label: 'MD', bg: '#519aba', fg: '#ffffff' },
  { test: /\.css$/i, label: 'CSS', bg: '#2965f1', fg: '#ffffff' },
  { test: /\.s[ac]ss$/i, label: 'SCSS', bg: '#c6538c', fg: '#ffffff' },
  { test: /\.html?$/i, label: '<>', bg: '#e34f26', fg: '#ffffff' },
  { test: /\.py$/i, label: 'PY', bg: '#3776ab', fg: '#ffffff' },
  { test: /\.rs$/i, label: 'RS', bg: '#b7410e', fg: '#ffffff' },
  { test: /\.go$/i, label: 'GO', bg: '#00add8', fg: '#ffffff' },
  { test: /\.(ya?ml)$/i, label: 'YML', bg: '#6d8086', fg: '#ffffff' },
  { test: /\.(sh|ps1|bash|zsh)$/i, label: '>_', bg: '#3f3f46', fg: '#ffffff' },
  { test: /\.(toml|ini|conf)$/i, label: 'CFG', bg: '#9c6b3f', fg: '#ffffff' },
  { test: /\.(png|jpe?g|gif|webp|svg|ico)$/i, label: 'IMG', bg: '#8a63d2', fg: '#ffffff' },
];

const DEFAULT_LANG = { label: 'TXT', bg: '#8a8a86', fg: '#ffffff' };

export function languageForPath(path: string) {
  return LANGUAGES.find((entry) => entry.test.test(path)) ?? DEFAULT_LANG;
}

export const FileTypeIcon: React.FC<{ path: string; className?: string }> = ({
  path,
  className,
}) => {
  const meta = languageForPath(path);
  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid size-[18px] shrink-0 place-items-center rounded-[4px] font-mono text-[9px] font-bold leading-none',
        className
      )}
      style={{ backgroundColor: meta.bg, color: meta.fg }}
    >
      {meta.label.length > 2 ? meta.label.slice(0, 2) : meta.label}
    </span>
  );
};

export interface EditChange {
  path: string;
  before: string;
  after: string;
}

const str = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

/** 从工具调用参数里识别“文件编辑/写入”，拿到路径与改前/改后文本。 */
export function extractEditChange(
  toolName: string,
  args: Record<string, unknown> | undefined
): EditChange | null {
  if (!args) return null;
  const lower = toolName.toLowerCase();
  const looksLikeEditor =
    lower.includes('text_editor') ||
    lower.includes('edit') ||
    lower.includes('write') ||
    lower.includes('str_replace');
  if (!looksLikeEditor) return null;

  const path = str(args.path) ?? str(args.file_path) ?? str(args.filePath) ?? str(args.file);
  if (!path) return null;

  const before =
    str(args.old_str) ?? str(args.old_string) ?? str(args.before) ?? str(args.old_content) ?? '';
  const after =
    str(args.new_str) ??
    str(args.new_string) ??
    str(args.after) ??
    str(args.file_text) ??
    str(args.content) ??
    str(args.new_content) ??
    '';
  if (!before && !after) return null;
  return { path, before, after };
}

type DiffRow = {
  kind: 'ctx' | 'add' | 'del';
  oldNo?: number;
  newNo?: number;
  text: string;
};

/** 行级 diff：先裁公共前后缀，中段用 LCS；超长时退化为整段删除+整段新增。 */
export function diffLines(before: string, after: string): DiffRow[] {
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }

  const rows: DiffRow[] = [];
  for (let i = 0; i < start; i += 1) {
    rows.push({ kind: 'ctx', oldNo: i + 1, newNo: i + 1, text: a[i] });
  }

  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const limit = 600;

  if (midA.length * midB.length > limit * limit) {
    midA.forEach((text, i) =>
      rows.push({ kind: 'del', oldNo: start + i + 1, text })
    );
    midB.forEach((text, i) =>
      rows.push({ kind: 'add', newNo: start + i + 1, text })
    );
  } else {
    const dp: number[][] = Array.from({ length: midA.length + 1 }, () =>
      new Array<number>(midB.length + 1).fill(0)
    );
    for (let i = midA.length - 1; i >= 0; i -= 1) {
      for (let j = midB.length - 1; j >= 0; j -= 1) {
        dp[i][j] =
          midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < midA.length && j < midB.length) {
      if (midA[i] === midB[j]) {
        rows.push({ kind: 'ctx', oldNo: start + i + 1, newNo: start + j + 1, text: midA[i] });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        rows.push({ kind: 'del', oldNo: start + i + 1, text: midA[i] });
        i += 1;
      } else {
        rows.push({ kind: 'add', newNo: start + j + 1, text: midB[j] });
        j += 1;
      }
    }
    while (i < midA.length) {
      rows.push({ kind: 'del', oldNo: start + i + 1, text: midA[i] });
      i += 1;
    }
    while (j < midB.length) {
      rows.push({ kind: 'add', newNo: start + j + 1, text: midB[j] });
      j += 1;
    }
  }

  const tailA = endA;
  const tailB = endB;
  const tailLen = Math.min(a.length - tailA, b.length - tailB);
  for (let k = 0; k < tailLen; k += 1) {
    rows.push({
      kind: 'ctx',
      oldNo: tailA + k + 1,
      newNo: tailB + k + 1,
      text: a[tailA + k],
    });
  }
  return rows;
}

export interface FileChangeCardProps {
  path: string;
  before: string;
  after: string;
  defaultExpanded?: boolean;
  error?: string;
  className?: string;
  /** Localized action/file-kind prefix, e.g. "编辑 JS". */
  titlePrefix?: string;
}

/** 文件变更卡片：类型图标 + 路径 + 增删行数；展开是带行号的红绿 diff。 */
export const FileChangeCard: React.FC<FileChangeCardProps> = ({
  path,
  before,
  after,
  defaultExpanded = false,
  error,
  className,
  titlePrefix,
}) => {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const rows = useMemo(() => diffLines(before, after), [before, after]);
  const added = rows.filter((row) => row.kind === 'add').length;
  const removed = rows.filter((row) => row.kind === 'del').length;

  return (
    <div className={cn('w-full overflow-hidden rounded-lg', className)}>
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
        className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-background-secondary/60"
      >
        <FileTypeIcon path={path} />
        {titlePrefix ? (
          <span className="shrink-0 text-xs font-medium text-text-primary">{titlePrefix}</span>
        ) : null}
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-text-primary" title={path}>
          {path}
        </span>
        <span className="shrink-0 font-mono text-xs text-text-success">+{added}</span>
        <span className="shrink-0 font-mono text-xs text-text-danger">-{removed}</span>
        <ChevronRight
          className={cn(
            'size-3.5 shrink-0 text-text-tertiary transition-transform',
            expanded && 'rotate-90'
          )}
        />
      </button>

      {error ? (
        <pre
          role="alert"
          className="mx-3 mb-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-background-danger/10 px-2.5 py-2 font-mono text-[11px] leading-4 text-text-danger"
        >
          {error}
        </pre>
      ) : null}

      {expanded ? (
        <div className="max-h-[420px] overflow-auto rounded-md bg-background-tertiary py-1">
          {rows.map((row, index) => (
            <div
              key={index}
              className={cn(
                'flex items-start font-mono text-[11px] leading-4',
                row.kind === 'add' && 'bg-background-success/10',
                row.kind === 'del' && 'bg-background-danger/10'
              )}
            >
        <span className="w-9 shrink-0 select-none pr-2 text-right text-text-tertiary">
          {row.kind === 'del' ? row.oldNo : row.newNo}
        </span>
        <span
          className={cn(
            'w-4 shrink-0 select-none text-center',
            row.kind === 'add' && 'text-text-success',
            row.kind === 'del' && 'text-text-danger',
            row.kind === 'ctx' && 'text-text-tertiary'
          )}
        >
          {row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : ' '}
        </span>
        <span
          className={cn(
            'min-w-0 flex-1 whitespace-pre-wrap break-all pr-3',
            row.kind === 'add' && 'text-text-success',
            row.kind === 'del' && 'text-text-danger',
            row.kind === 'ctx' && 'text-text-secondary'
          )}
        >
          {row.text || ' '}
        </span>
      </div>
          ))}
        </div>
      ) : null}
    </div>
  );
};
