import React, { type ReactNode } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { cn } from '../../utils';
import { Button } from './button';
import { Skeleton } from './skeleton';

export interface EmptyStateProps {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  align?: 'center' | 'start';
  className?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon,
  title,
  description,
  action,
  align = 'center',
  className,
}) => (
  <div
    className={cn(
      'flex flex-col gap-2 py-14',
      align === 'center' ? 'items-center text-center' : 'items-start text-left',
      className
    )}
  >
    {icon ? <div className="mb-1 text-text-tertiary">{icon}</div> : null}
    <p className="text-sm font-medium text-text-primary">{title}</p>
    {description ? (
      <p className="max-w-md text-xs leading-5 text-text-secondary">{description}</p>
    ) : null}
    {action ? <div className="mt-2">{action}</div> : null}
  </div>
);

export interface ErrorStateProps {
  message: ReactNode;
  onRetry?: () => void;
  retryLabel?: string;
  inline?: boolean;
  className?: string;
}

export const ErrorState: React.FC<ErrorStateProps> = ({
  message,
  onRetry,
  retryLabel = 'Retry',
  inline = false,
  className,
}) => {
  if (inline) {
    return (
      <p className={cn('flex items-center gap-2 text-xs text-text-danger', className)}>
        <AlertCircle className="size-4 shrink-0" />
        <span>{message}</span>
      </p>
    );
  }

  return (
    <div className={cn('flex flex-col items-center gap-3 py-16 text-center', className)}>
      <AlertCircle className="size-6 text-text-danger" />
      <p className="text-sm text-text-primary">{message}</p>
      {onRetry ? (
        <Button variant="outline" size="sm" onClick={onRetry}>
          {retryLabel}
        </Button>
      ) : null}
    </div>
  );
};

export interface LoadingStateProps {
  variant?: 'rows' | 'grid' | 'spinner';
  rows?: number;
  label?: string;
  className?: string;
}

export const LoadingState: React.FC<LoadingStateProps> = ({
  variant = 'rows',
  rows = 3,
  label = 'Loading',
  className,
}) => {
  if (variant === 'spinner') {
    return (
      <div
        role="status"
        aria-label={label}
        className={cn('flex items-center gap-2 py-6 text-text-tertiary', className)}
      >
        <Loader2 className="size-4 animate-spin" />
        <span className="text-xs">{label}</span>
      </div>
    );
  }

  const items = Array.from({ length: rows });
  return (
    <div role="status" aria-label={label} className={cn('flex flex-col gap-2', className)}>
      {items.map((_, index) => (
        <div key={index} className="flex items-center gap-3 rounded-lg px-3 py-2.5">
          <Skeleton className="size-9 shrink-0 rounded-md" />
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className="h-3.5 w-1/3" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        </div>
      ))}
    </div>
  );
};
