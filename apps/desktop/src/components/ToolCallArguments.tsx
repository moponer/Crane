import { useState } from 'react';
import Expand from './ui/Expand';
import MarkdownContent from './MarkdownContent';
import { cn } from '../utils';

export type ToolCallArgumentValue =
  | string
  | number
  | boolean
  | null
  | ToolCallArgumentValue[]
  | { [key: string]: ToolCallArgumentValue };

interface ToolCallArgumentsProps {
  args: Record<string, ToolCallArgumentValue>;
}

function formatValue(value: ToolCallArgumentValue): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null) return JSON.stringify(value, null, 2);
  return String(value);
}

function valueTone(value: ToolCallArgumentValue): string {
  if (typeof value === 'number') return 'text-text-info';
  if (typeof value === 'boolean') return 'text-text-warning';
  if (value === null) return 'text-text-tertiary';
  return 'text-text-primary';
}

function languageForArgument(key: string, value: ToolCallArgumentValue): string {
  if (value !== null && typeof value === 'object') return 'json';
  if (typeof value !== 'string') return 'text';
  const lower = key.toLowerCase();
  if (/(^|_)(command|cmd|script|shell)(_|$)/.test(lower)) return 'bash';
  if (/json/.test(lower)) return 'json';
  if (/(^|_)(content|body|text|payload)(_|$)/.test(lower)) return 'text';
  if (/(^|_)(code|source)(_|$)/.test(lower)) return 'javascript';
  if (/(^|_)(path|file|filename|dir|directory)(_|$)/.test(lower)) return 'text';
  return 'text';
}

export function ToolCallArguments({ args }: ToolCallArgumentsProps) {
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});

  const toggleKey = (key: string) => {
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const renderValue = (key: string, value: ToolCallArgumentValue) => {
    const text = formatValue(value).trim();
    const needsExpansion = text.length > 60 || text.includes('\n');
    const isExpanded = expandedKeys[key];
    const language = languageForArgument(key, value);
    const showCode = isExpanded && (language !== 'text' || text.includes('\n'));
    const toggle = () => needsExpansion && toggleKey(key);

    return (
      <div key={key} className="mb-2 last:mb-0">
        {/* 键在上、值在下：长路径和命令行不再被固定的 140px 键宽挤压。 */}
        <div className="mb-0.5 text-[11px] font-medium uppercase tracking-[0.04em] text-text-tertiary">
          {key}
        </div>
        {isExpanded ? (
          showCode ? (
            <div className="min-w-0 overflow-hidden rounded-md">
              <MarkdownContent
                content={'```' + language + '\n' + text + '\n```'}
                className="max-w-full overflow-x-auto"
              />
            </div>
          ) : (
            <pre
              className={cn(
                'max-w-full overflow-x-auto whitespace-pre-wrap break-all font-mono text-xs leading-5',
                valueTone(value)
              )}
            >
              {text}
            </pre>
          )
        ) : (
          <div className="flex items-start gap-1.5">
            <button
              onClick={toggle}
              className={cn(
                'min-w-0 break-all text-left font-mono text-xs leading-5',
                valueTone(value),
                needsExpansion ? 'cursor-pointer' : 'cursor-default'
              )}
            >
              {text.split('\n')[0]}
            </button>
            {needsExpansion ? (
              <button
                onClick={toggle}
                aria-expanded={isExpanded}
                className="mt-0.5 shrink-0 rounded p-0.5 text-text-tertiary transition-colors hover:text-text-primary"
              >
                <Expand size={5} isExpanded={isExpanded} />
              </button>
            ) : null}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="my-2">
      {Object.entries(args).map(([key, value]) => renderValue(key, value))}
    </div>
  );
}
