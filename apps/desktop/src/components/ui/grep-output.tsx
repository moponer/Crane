import React from 'react';
import { cn } from '../../utils';

export interface GrepMatchLine {
  kind: 'match';
  path: string;
  line: number;
  text: string;
}

export interface GrepPlainLine {
  kind: 'plain';
  text: string;
}

export type GrepLine = GrepMatchLine | GrepPlainLine;

const GREP_LINE_PATTERN = /^(.*?):(\d+): (.*)$/;

/**
 * The engine formats grep hits as `path:line: snippet` and appends a plain
 * `[truncated: ...]` footer. Anything that does not match is kept verbatim so
 * errors and "no matches" messages are not swallowed.
 */
export function parseGrepLines(raw: string): GrepLine[] {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();

  return lines.map((text) => {
    const match = GREP_LINE_PATTERN.exec(text);
    if (!match) return { kind: 'plain', text };
    return { kind: 'match', path: match[1], line: Number(match[2]), text: match[3] };
  });
}

export interface GrepOutputProps {
  text: string;
  className?: string;
}

/** Grep results: file path, line number, and the matching line on a tinted row. */
export const GrepOutput: React.FC<GrepOutputProps> = ({ text, className }) => {
  return (
    <div className={cn('overflow-x-auto font-mono text-[11px] leading-4', className)}>
      {parseGrepLines(text).map((line, index) =>
        line.kind === 'plain' ? (
          <div key={index} className="whitespace-pre-wrap break-all py-0.5 text-text-secondary">
            {line.text || ' '}
          </div>
        ) : (
          <div
            key={index}
            className="flex min-w-0 gap-1 rounded-sm bg-background-secondary px-1 py-0.5"
          >
            <span className="shrink-0 text-text-primary">{line.path}</span>
            <span className="shrink-0 text-text-tertiary">:{line.line}</span>
            <span className="min-w-0 whitespace-pre-wrap break-all text-text-secondary">
              {line.text}
            </span>
          </div>
        )
      )}
    </div>
  );
};
