import React, { useState, useEffect, useRef, memo, useMemo, useCallback } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { SKIP, visit } from 'unist-util-visit';
import 'katex/dist/katex.min.css';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneDark } from 'react-syntax-highlighter/dist/esm/styles/prism';
// Improved oneDark theme for better comment contrast and readability
const customOneDarkTheme = {
  ...oneDark,
  'code[class*="language-"]': {
    ...oneDark['code[class*="language-"]'],
    color: '#e6e6e6',
    fontSize: '14px',
  },
  'pre[class*="language-"]': {
    ...oneDark['pre[class*="language-"]'],
    color: '#e6e6e6',
    fontSize: '14px',
  },
  comment: { ...oneDark.comment, color: '#a0a0a0', fontStyle: 'italic' },
  prolog: { ...oneDark.prolog, color: '#a0a0a0' },
  doctype: { ...oneDark.doctype, color: '#a0a0a0' },
  cdata: { ...oneDark.cdata, color: '#a0a0a0' },
};

import { Check, Copy } from './icons';
import { wrapHTMLInCodeBlock } from '../utils/htmlSecurity';
import { BLOCKED_PROTOCOLS } from '../utils/urlSecurity';
import { getTextDirection } from '../utils/textDirection';
import { defineMessages, useIntl } from '../i18n';
import { getInitialWorkingDir } from '../utils/workingDir';
import { usePreviewBase } from '../contexts/PreviewBaseContext';
import { cn } from '../utils';
import { CODE_COLLAPSE_MASK, CodeCollapseBar, useCodeCollapse } from './ui/code-collapse';

const FILE_PATH_EXTENSIONS =
  'mdx?|txt|log|json|jsonc|ya?ml|toml|ini|env|css|scss|less|html?|xml|jsx?|mjs|cjs|tsx?|py|rs|go|java|c|h|cpp|hpp|cs|sh|bash|ps1|sql|graphql|vue|svelte|pdf|png|jpe?g|gif|webp|svg|bmp|xlsx?|docx?|pptx?|csv|rtf|odt|ods|odp|epub|zip|7z|rar|mp4|mp3|wav|mov|avi|mkv|webm';

const INLINE_FILE_PATH_RE = new RegExp(
  `^(?:[A-Za-z]:[\\\\/]|\\.{1,2}[\\\\/]|~[\\\\/]|[\\\\/]|[\\p{L}\\p{N}@._-]+[\\\\/])[^\`\\r\\n]*\\.(?:${FILE_PATH_EXTENSIONS})$`,
  'iu'
);

// Plain absolute paths inside bullets/tables/paragraphs: Windows drive paths,
// POSIX home/system paths and ~ paths. The path may contain Chinese, spaces and
// parentheses; the trailing boundary keeps sentence punctuation out of the link.
const PLAIN_FILE_PATH_RE = new RegExp(
  `(?:[A-Za-z]:[\\\\/]|\\/(?:Users|home|root|tmp|var|opt|mnt|Volumes)\\/|~[\\\\/])[^\`\\r\\n<>|]*?\\.(?:${FILE_PATH_EXTENSIONS})(?=$|[\\s，。；、,.;:!?)\\]}*_》）】》])`,
  'giu'
);

/**
 * Wrap plain local file paths in inline code so the existing MarkdownCode
 * renderer turns them into clickable preview links. Code spans, links and
 * fenced blocks are already typed nodes and are skipped.
 */
function remarkLocalFilePaths() {
  return (tree: unknown) => {
    visit(tree as never, 'text', (node: never, index, parent) => {
      const textNode = node as { value?: unknown };
      const value = typeof textNode.value === 'string' ? textNode.value : '';
      if (!value.includes('/') && !value.includes('\\')) return;

      const parentNode = parent as { type?: string; children?: unknown[] } | undefined;
      if (
        !parentNode ||
        index === undefined ||
        parentNode.type === 'link' ||
        parentNode.type === 'linkReference' ||
        !Array.isArray(parentNode.children)
      ) {
        return;
      }

      const matches = [...value.matchAll(new RegExp(PLAIN_FILE_PATH_RE.source, 'giu'))];
      if (matches.length === 0) return;

      const children: unknown[] = [];
      let lastIndex = 0;
      for (const match of matches) {
        const start = match.index ?? 0;
        const end = start + match[0].length;
        if (start > lastIndex) {
          children.push({ type: 'text', value: value.slice(lastIndex, start) });
        }
        children.push({ type: 'inlineCode', value: match[0] });
        lastIndex = end;
      }
      if (lastIndex < value.length) {
        children.push({ type: 'text', value: value.slice(lastIndex) });
      }

      parentNode.children.splice(index, 1, ...children);
      return [SKIP, index + children.length] as never;
    });
  };
}

const i18n = defineMessages({
  copyCode: {
    id: 'markdownContent.copyCode',
    defaultMessage: 'Copy code',
  },
  failedToOpenLink: {
    id: 'markdownContent.failedToOpenLink',
    defaultMessage: 'Failed to Open Link',
  },
  noApplicationFound: {
    id: 'markdownContent.noApplicationFound',
    defaultMessage: 'No application found to open this link.',
  },
  openFolder: {
    id: 'markdownContent.openFolder',
    defaultMessage: 'Open containing folder',
  },
  openFile: {
    id: 'markdownContent.openFile',
    defaultMessage: 'Open with default app',
  },
  engineError: {
    id: 'markdownContent.engineError',
    defaultMessage:
      'Ran into this error: {detail}\n\nPlease retry if you think this is a transient or recoverable error.',
  },
  engineCompactError: {
    id: 'markdownContent.engineCompactError',
    defaultMessage: 'Ran into this error trying to compact: {detail}',
  },
  compactionComplete: {
    id: 'markdownContent.compactionComplete',
    defaultMessage: 'Compaction complete',
  },
});

// 引擎在 provider 报错时会把英文包装文案直接写进消息正文。
// 这里做渲染层本地化：只匹配固定包装，匹配不上就原样显示。
const ENGINE_ERROR_RE =
  /^Ran into this error:\s*([\s\S]+?)\s*\n\s*\n\s*Please retry if you think this is a transient or recoverable error\.?\s*$/;
const ENGINE_COMPACT_ERROR_RE = /^Ran into this error trying to compact:\s*([\s\S]+?)\.?\s*$/;

function localizeEngineErrorDetail(detail: string): string {
  let text = detail.trim();
  text = text.replace(/^Server error:\s*/i, '服务器错误：');
  text = text.replace(
    /connection lost mid-reply\s*\(ECONNRESET:\s*The socket connection was closed unexpectedly\.?/i,
    '响应中途连接中断（ECONNRESET：连接被意外关闭）'
  );
  text = text.replace(
    /\s*For more information, pass `verbose: true` in the second argument to fetch\(\)/gi,
    ''
  );
  text = text.replace(/\s*\(provider request id:\s*([^)]+)\)/i, '（请求 ID：$1）');
  return text;
}

interface CodeProps extends React.ClassAttributes<HTMLElement>, React.HTMLAttributes<HTMLElement> {
  inline?: boolean;
}

interface MarkdownContentProps {
  content: string;
  className?: string;
}

// Minimal hast node shape; avoids importing @types/hast just for this plugin.
interface HastNode {
  type?: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown> | null;
  children?: HastNode[];
}

// Block-level elements that get their own computed dir so mixed-direction
// markdown (e.g. an English paragraph inside an Arabic message) resolves
// punctuation placement per block instead of inheriting the message direction.
const DIRECTIONAL_BLOCK_TAGS = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'li',
  'blockquote',
  'dd',
  'dt',
  'td',
  'th',
  'figcaption',
  'caption',
  'summary',
]);

function collectText(node: HastNode): string {
  // Code and KaTeX output are language-neutral (both render LTR internally),
  // so they don't vote on the direction of the prose block containing them.
  if (node.type === 'element') {
    if (node.tagName === 'code' || node.tagName === 'pre') return '';
    const classNames = node.properties?.className;
    if (Array.isArray(classNames) && classNames.includes('katex')) return '';
  }
  let text = node.type === 'text' ? (node.value ?? '') : '';
  for (const child of node.children ?? []) {
    // Nested blocks other than paragraphs compute their own direction and
    // don't vote on the parent, so a long sublist can't flip the list item
    // containing it. Prose <p> children still count: loose list items and
    // blockquotes hold their own text in direct <p> children, and their
    // marker/indent side follows the parent's own direction.
    if (
      child.type === 'element' &&
      child.tagName &&
      child.tagName !== 'p' &&
      DIRECTIONAL_BLOCK_TAGS.has(child.tagName)
    ) {
      continue;
    }
    text += collectText(child);
  }
  return text;
}

function applyPerBlockDirection(node: HastNode): void {
  if (node.type === 'element' && node.tagName && DIRECTIONAL_BLOCK_TAGS.has(node.tagName)) {
    const direction = getTextDirection(collectText(node));
    if (direction) {
      node.properties = { ...node.properties, dir: direction };
    }
  }
  for (const child of node.children ?? []) {
    applyPerBlockDirection(child);
  }
}

function rehypePerBlockDirection(): (tree: HastNode) => void {
  return (tree) => {
    if (tree) applyPerBlockDirection(tree);
  };
}

// Terminal-style plain-text rendering: diff patches and log-like output get
// line-based coloring instead of the monochrome fallback, so untagged blocks
// still read like a colored terminal.
type TerminalLineKind = 'add' | 'del' | 'meta' | 'error' | 'warn' | 'info' | 'plain';

function classifyDiffLine(line: string): TerminalLineKind {
  if (/^(\+\+\+|---)/.test(line)) return 'meta';
  if (/^@@/.test(line)) return 'meta';
  if (/^\+/.test(line)) return 'add';
  if (/^-/.test(line)) return 'del';
  return 'plain';
}

function looksLikeDiff(text: string): boolean {
  const lines = text.split('\n').filter((l) => l.trim() !== '');
  if (lines.length === 0) return false;
  const markers = lines.filter((l) => /^(\+|-|@@)/.test(l));
  return markers.length >= Math.max(3, lines.length * 0.4);
}

const TERMINAL_LINE_CLASS: Record<TerminalLineKind, string> = {
  add: 'text-text-success',
  del: 'text-text-danger',
  meta: 'text-text-info',
  error: 'text-text-danger font-medium',
  warn: 'text-text-warning',
  info: 'text-text-secondary',
  plain: 'text-text-primary',
};

function TerminalBlock({ text, isDiff }: { text: string; isDiff: boolean }) {
  const lines = text.split('\n');
  if (isDiff) {
    return (
      <div
        dir="ltr"
        className="w-full bg-background-secondary/50 px-3 py-2 font-mono text-[13px] leading-relaxed"
      >
        {lines.map((line, i) => (
          <div
            key={i}
            className={`whitespace-pre-wrap break-all ${TERMINAL_LINE_CLASS[classifyDiffLine(line)]}`}
          >
            {line || ' '}
          </div>
        ))}
      </div>
    );
  }
  // Log-style output: keep lines in the default color and only tint the
  // level keyword itself, so colored text stays unobtrusive.
  const levelRe = /\b(ERROR|ERR|FATAL|PANIC|WARN|WARNING|INFO|DEBUG|TRACE)\b/i;
  return (
    <div
      dir="ltr"
      className="w-full bg-background-secondary/50 px-3 py-2 font-mono text-[13px] leading-relaxed"
    >
      {lines.map((line, i) => {
        const match = levelRe.exec(line);
        if (!match) {
          return (
            <div key={i} className="whitespace-pre-wrap break-all text-text-primary">
              {line || ' '}
            </div>
          );
        }
        const level = match[1];
        const kind: TerminalLineKind = /^(ERR|ERROR|FATAL|PANIC)$/i.test(level)
          ? 'error'
          : /^(WARN|WARNING)$/i.test(level)
            ? 'warn'
            : 'info';
        return (
          <div key={i} className="whitespace-pre-wrap break-all text-text-primary">
            {line.slice(0, match.index)}
            <span className={TERMINAL_LINE_CLASS[kind]}>{level}</span>
            {line.slice(match.index + level.length)}
          </div>
        );
      })}
    </div>
  );
}

// Memoized CodeBlock component to prevent re-rendering when props haven't changed
const CodeBlock = memo(function CodeBlock({
  language,
  children,
}: {
  language: string;
  children: string;
}) {
  const intl = useIntl();
  const [copied, setCopied] = useState(false);
  const timeoutRef = useRef<number | null>(null);
  const lineCount = useMemo(() => children.replace(/\n$/, '').split('\n').length, [children]);
  const { isLong, expanded, toggle } = useCodeCollapse(lineCount);
  const collapsed = isLong && !expanded;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(children);
      setCopied(true);

      if (timeoutRef.current) {
        window.clearTimeout(timeoutRef.current);
      }

      timeoutRef.current = window.setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error('Failed to copy text: ', err);
    }
  };

  useEffect(() => {
    return () => {
      if (timeoutRef.current) {
        window.clearTimeout(timeoutRef.current);
      }
    };
  }, []);

  // Memoize the SyntaxHighlighter component to prevent re-rendering
  // Only re-render if language or children change
  const memoizedSyntaxHighlighter = useMemo(() => {
    // Untagged blocks fall through Prism with language 'text' and render
    // monochrome. Route diff patches to a colored diff view and other plain
    // text to a terminal-style log view instead.
    if (language === 'text' || language === 'plain' || language === 'plaintext') {
      const isDiff = looksLikeDiff(children);
      const hasLogLevels = /\b(ERROR|WARN|INFO|DEBUG)\b/i.test(children);
      if (isDiff || hasLogLevels) {
        return <TerminalBlock text={children} isDiff={isDiff} />;
      }
    }

    return (
      <SyntaxHighlighter
        style={customOneDarkTheme}
        language={language}
        PreTag="div"
        customStyle={{
          background: 'var(--code-block-background, #282c34)',
          margin: 0,
          width: '100%',
          maxWidth: '100%',
        }}
        codeTagProps={{
          style: {
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-all',
            overflowWrap: 'break-word',
            fontFamily: 'var(--font-mono)',
            fontSize: '14px',
          },
        }}
        // Performance optimizations for SyntaxHighlighter
        showLineNumbers={false} // Disable line numbers for better performance
        wrapLines={false} // Disable line wrapping for better performance
        lineProps={undefined} // Don't add extra props to each line
      >
        {children}
      </SyntaxHighlighter>
    );
  }, [language, children]);

  return (
    <div
      className="relative group w-full"
      dir="ltr"
      onDoubleClick={isLong ? toggle : undefined}
    >
      <button
        onClick={handleCopy}
        className="absolute right-2 bottom-2 p-1.5 rounded-lg bg-gray-700/50 text-gray-300 font-sans text-sm
                 opacity-0 group-hover:opacity-100 transition-opacity duration-200
                 hover:bg-gray-600/50 hover:text-gray-100 z-10"
        title={intl.formatMessage(i18n.copyCode)}
      >
        {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
      </button>
      <div
        className={cn(
          'w-full overflow-x-auto',
          collapsed && 'max-h-72 overflow-y-hidden',
          isLong && expanded && 'max-h-[60vh] overflow-y-auto'
        )}
        style={collapsed ? CODE_COLLAPSE_MASK : undefined}
      >
        {memoizedSyntaxHighlighter}
      </div>
      <CodeCollapseBar
        isLong={isLong}
        expanded={expanded}
        lines={lineCount}
        onToggle={toggle}
        align="left"
      />
    </div>
  );
});

const MarkdownCode = memo(
  React.forwardRef(function MarkdownCode(
    { inline, className, children, ...props }: CodeProps,
    ref: React.Ref<HTMLElement>
  ) {
    const previewBase = usePreviewBase();
    const intl = useIntl();
    const match = /language-(\w+)/.exec(className || '');
    const codeContent = String(children ?? '');

    // react-markdown gives untagged fenced blocks no language-xxx className,
    // so they look like inline code here. Block-level content always ends with
    // a trailing newline, which inline code spans can never contain.
    const isBlockLevelCode = !inline && codeContent.endsWith('\n');

    // 形如路径/文件名的内联代码：渲染为可点击的链接（蓝色 + 下划线），
    // 点击后在右侧预览面板打开。
    // react-markdown v9+ 不再传 `inline`，块级代码以结尾换行区分。
    const trimmed = codeContent.trim();
    const isFilePath = !isBlockLevelCode && INLINE_FILE_PATH_RE.test(trimmed);

    if (isFilePath) {
      const fileName = trimmed.split(/[\\/]/).pop() || trimmed;
      const resolveBase = () => previewBase || getInitialWorkingDir();
      return (
        <button
          type="button"
          dir="ltr"
          title={trimmed}
          onClick={(event) => {
            event.stopPropagation();
            window.dispatchEvent(
              new CustomEvent('crane:preview-file', {
                detail: { path: trimmed, base: resolveBase() },
              })
            );
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
            void window.electron.preview.contextMenu(trimmed, resolveBase(), {
              openFolder: intl.formatMessage(i18n.openFolder),
              openFile: intl.formatMessage(i18n.openFile),
            });
          }}
          className="inline break-all whitespace-pre-wrap font-mono text-[1em] leading-[inherit] text-text-info transition-opacity hover:opacity-80"
        >
          {fileName}
        </button>
      );
    }

    return isBlockLevelCode ? (
      <CodeBlock language={match ? match[1] : 'text'}>{codeContent.replace(/\n$/, '')}</CodeBlock>
    ) : (
      <code
        ref={ref}
        {...props}
        dir="ltr"
        className="break-all bg-inline-code whitespace-pre-wrap font-mono"
      >
        {children}
      </code>
    );
  })
);

// Custom URL transform to preserve deep link URLs (spotify:, vscode:, slack:, etc.)
// React-markdown's default only allows http/https/mailto and strips all other protocols
// We allow all protocols except dangerous ones (javascript:, data:, file:, etc.)
const customUrlTransform = (url: string): string => {
  try {
    const protocol = new URL(url).protocol;
    if (BLOCKED_PROTOCOLS.includes(protocol)) {
      return '';
    }
  } catch {
    // Not a valid URL, allow it (could be relative path)
  }
  return url;
};

const MarkdownContent = memo(function MarkdownContent({
  content,
  className = '',
}: MarkdownContentProps) {
  const intl = useIntl();
  const processedContent = useMemo(() => {
    try {
      const isZh = intl.locale.toLowerCase().startsWith('zh');
      let text = content;
      if (isZh) {
        const wrapped = ENGINE_ERROR_RE.exec(content.trim());
        if (wrapped) {
          text = intl.formatMessage(i18n.engineError, {
            detail: localizeEngineErrorDetail(wrapped[1]),
          });
        } else {
          const compact = ENGINE_COMPACT_ERROR_RE.exec(content.trim());
          if (compact) {
            text = intl.formatMessage(i18n.engineCompactError, {
              detail: localizeEngineErrorDetail(compact[1]),
            });
          } else if (content.trim().toLowerCase() === 'compaction complete') {
            text = intl.formatMessage(i18n.compactionComplete);
          }
        }
      }
      // remark-breaks turns every newline into <br>; trailing newlines then
      // render as empty lines at the end of a message. Trim them so message
      // spacing stays even, regardless of how the model ends its output.
      return wrapHTMLInCodeBlock(text.replace(/\s+$/, ''));
    } catch (error) {
      console.error('Error processing content:', error);
      return content;
    }
  }, [content, intl]);

  const handleOpenExternal = useCallback(
    async (href: string) => {
      try {
        await window.electron.openExternal(href);
      } catch {
        await window.electron.showMessageBox({
          type: 'error',
          buttons: ['OK'],
          title: intl.formatMessage(i18n.failedToOpenLink),
          message: intl.formatMessage(i18n.noApplicationFound),
          detail: href,
        });
      }
    },
    [intl]
  );

  return (
    <div
      className={`w-full overflow-x-hidden prose prose-sm text-start text-text-primary dark:prose-invert max-w-full word-break font-sans
        prose-pre:p-0 prose-pre:m-0 !p-0
        prose-code:break-all prose-code:whitespace-pre-wrap prose-code:font-mono
        prose-a:break-all prose-a:overflow-wrap-anywhere prose-a:text-text-info prose-a:decoration-text-info/50
        prose-table:table prose-table:w-full
        prose-blockquote:text-inherit
        prose-td:border-0 prose-td:p-2
        prose-th:border-0 prose-th:border-b prose-th:border-border-primary prose-th:p-2
        prose-thead:bg-transparent
        prose-tr:border-b prose-tr:border-border-primary
        prose-h1:text-2xl prose-h1:font-semibold prose-h1:mb-2 prose-h1:mt-5 prose-h1:font-sans
        prose-h2:text-xl prose-h2:font-semibold prose-h2:mb-2 prose-h2:mt-4 prose-h2:font-sans
        prose-h3:text-base prose-h3:font-semibold prose-h3:mb-1 prose-h3:mt-3 prose-h3:font-sans
        prose-p:mt-0 prose-p:mb-2 prose-p:font-sans
        prose-ol:my-2 prose-ol:font-sans
        prose-ul:mt-0 prose-ul:mb-3 prose-ul:font-sans
        prose-li:m-0 prose-li:font-sans
        prose-strong:text-inherit prose-strong:font-semibold
        prose-em:not-italic prose-em:text-inherit ${className}`}
    >
      <ReactMarkdown
        urlTransform={customUrlTransform}
        remarkPlugins={[remarkGfm, remarkBreaks, remarkLocalFilePaths, [remarkMath, { singleDollarTextMath: false }]]}
        rehypePlugins={[
          [
            rehypeKatex,
            {
              throwOnError: false,
              errorColor: '#cc0000',
              strict: false,
            },
          ],
          rehypePerBlockDirection,
        ]}
        components={{
          a: (props) => {
            return (
              <a
                {...props}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (!props.href) return;

                  void handleOpenExternal(props.href);
                }}
              />
            );
          },
          code: MarkdownCode,
        }}
      >
        {processedContent}
      </ReactMarkdown>
    </div>
  );
});

export default MarkdownContent;
