import React from 'react';
import { cn } from '../../utils';

const dangerPattern = /\b(error|exception|failed|failure|fatal|panic|refused|ECONNREFUSED)\b/i;
const warningPattern = /\b(warn|warning|deprecated|timeout|timed out)\b/i;
const successPattern = /\b(ok|success|passed|pass|done|✅|✔)\b/i;

function lineClass(line: string): string {
  if (!line.trim()) return 'text-text-tertiary';
  if (dangerPattern.test(line)) return 'text-text-danger';
  if (warningPattern.test(line)) return 'text-text-warning';
  if (successPattern.test(line)) return 'text-text-success';
  return 'text-text-secondary';
}

export interface CommandOutputProps {
  text: string;
  className?: string;
}

/** 命令输出：行号 + 语义着色（错误红、警告黄、成功绿），保持等宽紧凑。 */
export const CommandOutput: React.FC<CommandOutputProps> = ({ text, className }) => {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();

  return (
    <div className={cn('overflow-x-auto font-mono text-[11px] leading-4', className)}>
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
  );
};
