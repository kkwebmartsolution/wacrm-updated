import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

export function Skeleton({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      aria-hidden="true"
      {...props}
      className={cn(
        'bg-muted animate-pulse rounded-md motion-reduce:animate-none',
        className
      )}
    />
  );
}
