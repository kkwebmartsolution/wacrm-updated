import type { ReactNode } from 'react';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

type Variant =
  | 'list'
  | 'table'
  | 'cards'
  | 'form'
  | 'chat'
  | 'board'
  | 'calendar'
  | 'editor';

function LoadingRegion({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      role="status"
      aria-label="Loading content"
      className={cn('w-full min-w-0', className)}
    >
      <span className="sr-only">Loading content, please wait.</span>
      <div aria-hidden="true">{children}</div>
    </div>
  );
}

export function ContentSkeleton({
  variant = 'list',
  rows = 4,
  className,
}: {
  variant?: Variant;
  rows?: number;
  className?: string;
}) {
  let content: ReactNode;
  if (variant === 'chat') {
    content = (
      <div className="flex flex-col gap-5 py-4">
        {Array.from({ length: rows }, (_, i) => (
          <div
            key={i}
            className={cn(
              'border-border w-3/4 max-w-sm space-y-2 rounded-xl border p-4',
              i % 2 && 'self-end'
            )}
          >
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-2/3" />
            <Skeleton className="ml-auto h-2 w-10" />
          </div>
        ))}
      </div>
    );
  } else if (variant === 'form') {
    content = (
      <div className="border-border bg-card space-y-5 rounded-xl border p-5">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="space-y-2">
            <Skeleton className="h-3 w-28" />
            <Skeleton className="h-10 w-full" />
          </div>
        ))}
        <Skeleton className="h-10 w-28" />
      </div>
    );
  } else if (variant === 'cards' || variant === 'board') {
    content = (
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 3 }, (_, i) => (
          <div
            key={i}
            className="border-border bg-card space-y-4 rounded-xl border p-5"
          >
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-8 w-1/3" />
            {Array.from({ length: variant === 'board' ? 3 : 1 }, (_, j) => (
              <Skeleton
                key={j}
                className={variant === 'board' ? 'h-28 w-full' : 'h-16 w-full'}
              />
            ))}
          </div>
        ))}
      </div>
    );
  } else if (variant === 'calendar') {
    content = (
      <div className="border-border rounded-xl border p-4">
        <Skeleton className="mb-5 h-6 w-40" />
        <div className="grid grid-cols-7 gap-2">
          {Array.from({ length: 35 }, (_, i) => (
            <Skeleton key={i} className="h-16 sm:h-24" />
          ))}
        </div>
      </div>
    );
  } else if (variant === 'editor') {
    content = (
      <div className="border-border flex min-h-96 gap-4 rounded-xl border p-4">
        <div className="hidden w-48 shrink-0 space-y-3 sm:block">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-12" />
          ))}
        </div>
        <div className="bg-muted/30 flex flex-1 flex-col items-center gap-8 rounded-lg p-8">
          <Skeleton className="h-20 w-40 max-w-full" />
          <Skeleton className="h-28 w-48 max-w-full" />
          <Skeleton className="h-20 w-40 max-w-full" />
        </div>
      </div>
    );
  } else if (variant === 'table') {
    content = (
      <div className="border-border overflow-hidden rounded-xl border">
        <div className="border-border bg-muted/30 grid grid-cols-4 gap-4 border-b p-4">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-4 w-3/4" />
          ))}
        </div>
        {Array.from({ length: rows }, (_, i) => (
          <div
            key={i}
            className="border-border grid grid-cols-4 gap-4 border-b p-4 last:border-0"
          >
            {Array.from({ length: 4 }, (_, j) => (
              <Skeleton
                key={j}
                className={cn('h-4', j % 2 ? 'w-2/3' : 'w-full')}
              />
            ))}
          </div>
        ))}
      </div>
    );
  } else {
    content = (
      <div className="divide-border divide-y">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="flex items-center gap-3 py-4">
            <Skeleton className="size-10 shrink-0 rounded-full" />
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-3 w-5/6" />
            </div>
            <Skeleton className="h-3 w-10" />
          </div>
        ))}
      </div>
    );
  }
  return <LoadingRegion className={className}>{content}</LoadingRegion>;
}

export function PageSkeleton({ variant = 'table' }: { variant?: Variant }) {
  return (
    <div className="w-full space-y-6">
      <LoadingRegion>
        <div className="flex items-center justify-between gap-4">
          <div className="flex-1 space-y-2">
            <Skeleton className="h-7 w-40" />
            <Skeleton className="h-4 w-2/3 max-w-80" />
          </div>
          <Skeleton className="h-10 w-24" />
        </div>
        <div className="mt-6 flex gap-3">
          <Skeleton className="h-10 w-full max-w-sm" />
          <Skeleton className="h-10 w-24" />
        </div>
      </LoadingRegion>
      <ContentSkeleton variant={variant} rows={6} />
    </div>
  );
}

export function AuthSkeleton() {
  return (
    <div className="bg-background flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-md space-y-6">
        <Skeleton className="mx-auto h-10 w-36" />
        <ContentSkeleton variant="form" rows={3} />
      </div>
    </div>
  );
}

export function AppShellSkeleton() {
  return (
    <div className="bg-background flex min-h-screen">
      <aside
        aria-hidden="true"
        className="border-border hidden w-64 shrink-0 space-y-6 border-r p-5 lg:block"
      >
        <Skeleton className="mb-10 h-10 w-36" />
        {Array.from({ length: 9 }, (_, i) => (
          <Skeleton key={i} className="h-9 w-full" />
        ))}
      </aside>
      <div className="min-w-0 flex-1">
        <div
          aria-hidden="true"
          className="border-border flex h-16 items-center justify-between border-b px-6"
        >
          <Skeleton className="h-6 w-32" />
          <Skeleton className="size-9 rounded-full" />
        </div>
        <div className="p-4 sm:p-6">
          <PageSkeleton variant="cards" />
        </div>
      </div>
    </div>
  );
}
