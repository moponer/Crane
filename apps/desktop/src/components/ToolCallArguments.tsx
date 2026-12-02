import { useState } from 'react';
import Expand from './ui/Expand';
import MarkdownContent from './MarkdownContent';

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

    return (
      <div className="mb-2 font-sans text-sm">
        <div
          className={`flex flex-row items-stretch ${
            !isExpanded && needsExpansion ? 'min-w-0 truncate' : ''
          }`}
        >
          <button
            onClick={() => needsExpansion && toggleKey(key)}
            className={`flex min-w-[140px] text-left text-text-secondary ${
              needsExpansion ? 'cursor-pointer' : 'cursor-default'
            }`}
          >
            <span className="font-medium text-text-info/80">{key}</span>
          </button>
          <div
            className={`flex w-full items-stretch ${
              !isExpanded && needsExpansion ? 'min-w-0 truncate' : ''
            }`}
          >
            {isExpanded ? (
              showCode ? (
                <div className="min-w-0 flex-1 overflow-hidden rounded-md">
                  <MarkdownContent
                    content={'```' + language + '\n' + text + '\n```'}
                    className="max-w-full overflow-x-auto"
                  />
                </div>
              ) : (
                <pre
                  className={`max-w-full overflow-x-auto whitespace-pre-wrap font-mono text-xs ${valueTone(value)}`}
                >
                  {text}
                </pre>
              )
            ) : (
              <button
                onClick={() => needsExpansion && toggleKey(key)}
                className={`text-left font-mono text-xs ${valueTone(value)} ${
                  needsExpansion ? 'min-w-0 cursor-pointer truncate' : 'cursor-default'
                }`}
              >
                {text.split('\n')[0]}
              </button>
            )}
            {needsExpansion && (
              <button
                onClick={() => toggleKey(key)}
                className="flex grow flex-row items-stretch pr-2 text-text-secondary"
              >
                <div className="min-w-2 grow" />
                <Expand size={5} isExpanded={isExpanded} />
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="my-2">
      {Object.entries(args).map(([key, value]) => (
        <div key={key}>{renderValue(key, value)}</div>
      ))}
    </div>
  );
}
