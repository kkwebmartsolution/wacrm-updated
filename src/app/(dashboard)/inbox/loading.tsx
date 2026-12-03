import { ContentSkeleton } from '@/components/ui/loading-skeleton';
import { Skeleton } from '@/components/ui/skeleton';

export default function Loading() {
  return (
    <div className="flex min-h-[70vh] overflow-hidden rounded-xl border border-border">
      <div className="w-full shrink-0 space-y-4 p-4 md:w-80 md:border-r md:border-border">
        <Skeleton className="h-7 w-32" />
        <Skeleton className="h-10 w-full" />
        <ContentSkeleton rows={7} />
      </div>
      <div className="hidden min-w-0 flex-1 flex-col p-4 md:flex">
        <Skeleton className="h-10 w-48" />
        <div className="flex-1"><ContentSkeleton variant="chat" rows={5} /></div>
        <Skeleton className="h-12 w-full" />
      </div>
    </div>
  );
}
