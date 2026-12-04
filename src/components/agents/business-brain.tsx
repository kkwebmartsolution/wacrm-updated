'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Brain, Trash2, RefreshCw, History } from 'lucide-react';
import { toast } from 'sonner';
import { useCan } from '@/hooks/use-can';
import { useAuth } from '@/hooks/use-auth';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from '@/components/ui/card';
import { ContentSkeleton } from '@/components/ui/loading-skeleton';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';

interface BrainData {
  enabled: boolean;
  total: number;
  pending: number;
  failed: number;
  processed: number;
  config: { provider: string; model: string; is_active: boolean } | null;
  memories: {
    id: string;
    kind: string;
    content: string;
    evidence: string;
    conversation_id: string;
    source_created_at: string;
    model: string;
  }[];
}

export function BusinessBrain() {
  const { accountId } = useAuth();
  // Remount on account changes so memory from a previous account is never displayed.
  return <BrainPanel key={accountId ?? 'none'} />;
}

function BrainPanel() {
  const canEdit = useCan('edit-settings');
  const [data, setData] = useState<BrainData | null>(null);
  const [error, setError] = useState('');
  const [setupRequired, setSetupRequired] = useState(false);
  const pollingPaused = useRef(false);
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(0);
  const [resetOpen, setResetOpen] = useState(false);
  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await fetch(`/api/ai/learning?page=${page}`, { signal });
        const json = await res.json().catch(() => null);
        if (signal?.aborted) return;
        const needsSetup = json?.code === 'learning_setup_required';
        pollingPaused.current =
          needsSetup || res.status === 401 || res.status === 403;
        setSetupRequired(needsSetup);
        if (!res.ok)
          throw new Error(
            json?.error || 'Could not load Business Brain. Please retry.'
          );
        if (!json)
          throw new Error('Could not load Business Brain. Please retry.');
        if (!signal?.aborted) {
          setData(json);
          setError('');
        }
      } catch (err) {
        if (!signal?.aborted) {
          setData(null);
          setError(
            err instanceof Error ? err.message : 'Could not load Business Brain'
          );
        }
      }
    },
    [page]
  );
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    const timer = setInterval(() => {
      if (!pollingPaused.current) void load(controller.signal);
    }, 10000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [load]);

  async function act(action: string, id?: string) {
    setBusy(true);
    try {
      const res = await fetch('/api/ai/learning', {
        method: id ? 'DELETE' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(id ? { id } : { action }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok)
        throw new Error(json?.error || 'Could not update Business Brain');
      if (!json) throw new Error('Could not update Business Brain');
      toast.success(
        action === 'history'
          ? `${json.queued} previous team replies queued for learning`
          : action === 'reset'
            ? 'Memory cleared and learning paused'
            : id
              ? 'Memory forgotten'
              : 'Business Brain updated'
      );
      setResetOpen(false);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setBusy(false);
    }
  }

  if (!data && !error) return <ContentSkeleton variant="cards" />;
  return (
    <div className="space-y-5">
      {error && (
        <div
          role="alert"
          className="border-destructive/30 text-destructive rounded-lg border p-4 text-sm"
        >
          {setupRequired ? (
            <div className="space-y-2">
              <p className="font-medium">Business Brain setup is pending</p>
              <p>
                {canEdit
                  ? 'Apply database migrations through 046_ai_learning_opt_in.sql, then retry.'
                  : 'Ask your account administrator to complete the Business Brain database setup.'}
              </p>
            </div>
          ) : (
            error
          )}
          <Button
            variant="outline"
            className="ml-3"
            onClick={() => void load()}
          >
            Retry
          </Button>
        </div>
      )}
      {data && (
        <>
          <Card>
            <CardHeader>
              <div className="flex items-start justify-between gap-4">
                <div className="space-y-2">
                  <CardTitle className="flex items-center gap-2">
                    <Brain className="text-primary size-5" /> Business Brain
                  </CardTitle>
                  <CardDescription>
                    When enabled by an admin, your account learns reusable
                    answers and communication style from your team&apos;s chats.
                    Learned memory improves automatic replies, AI drafts and
                    playground answers.
                  </CardDescription>
                </div>
                <Switch
                  aria-label="Enable conversation learning"
                  checked={data.enabled}
                  disabled={!canEdit || busy}
                  onCheckedChange={(enabled) =>
                    void act(enabled ? 'enable' : 'pause')
                  }
                />
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-muted-foreground text-sm">
                {data.enabled
                  ? 'Learning is on'
                  : 'Learning and use of learned memory are paused'}{' '}
                ·{' '}
                {data.config
                  ? `Brain model: ${data.config.provider} / ${data.config.model}`
                  : 'Configure your AI model in Setup to start learning.'}
              </p>
              {data.config && !data.config.is_active && (
                <p className="text-sm text-amber-600">
                  Enable your AI agent in Setup to process queued chats.
                </p>
              )}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[
                  ['Memories', data.total],
                  ['Replies reviewed', data.processed],
                  ['Queued', data.pending],
                  ['Failed', data.failed],
                ].map(([label, value]) => (
                  <div
                    key={label}
                    className="border-border rounded-lg border p-3"
                  >
                    <p className="text-2xl font-semibold">{value}</p>
                    <p className="text-muted-foreground text-xs">{label}</p>
                  </div>
                ))}
              </div>
              <p className="text-muted-foreground text-xs">
                Learning is off by default. Once an admin enables it, new team
                replies are learned using your configured model. Customer
                messages provide context; AI/bot replies are excluded as
                evidence. Your instructions and knowledge base take priority.
                Learning uses AI tokens and your usual wallet billing. Memories
                older than 180 days are excluded from replies.
              </p>
              {canEdit && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    disabled={busy || !data.enabled || !data.config?.is_active}
                    onClick={() => void act('history')}
                  >
                    <History className="size-4" /> Learn previous chats (up to
                    200 replies)
                  </Button>
                  <Button
                    variant="outline"
                    disabled={
                      busy ||
                      !data.enabled ||
                      !data.pending ||
                      !data.config?.is_active
                    }
                    onClick={() => void act('process')}
                  >
                    <RefreshCw className="size-4" /> Process next batch
                  </Button>
                  {data.failed > 0 && (
                    <Button
                      variant="outline"
                      disabled={busy || !data.enabled}
                      onClick={() => void act('retry')}
                    >
                      Retry failed
                    </Button>
                  )}
                  <Button
                    variant="destructive"
                    disabled={busy}
                    onClick={() => setResetOpen(true)}
                  >
                    Forget all &amp; pause
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
          <div className="space-y-3">
            <h2 className="text-lg font-semibold">Learned from your team</h2>
            {data.memories.length === 0 ? (
              <p className="border-border text-muted-foreground rounded-lg border border-dashed p-8 text-center text-sm">
                No memories on this page yet. Send a helpful team reply or queue
                previous chats to begin.
              </p>
            ) : (
              data.memories.map((memory) => (
                <Card key={memory.id}>
                  <CardContent className="space-y-3 pt-5">
                    <div className="flex items-start justify-between gap-4">
                      <div className="space-y-1">
                        <p className="text-muted-foreground text-xs font-medium uppercase">
                          {memory.kind === 'faq'
                            ? 'Business answer'
                            : 'Reply style'}
                        </p>
                        <p className="text-sm whitespace-pre-wrap">
                          {memory.content}
                        </p>
                      </div>
                      {canEdit && (
                        <Button
                          aria-label="Forget this memory"
                          size="icon"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => void act('delete', memory.id)}
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      )}
                    </div>
                    <blockquote className="border-border text-muted-foreground border-l-2 pl-3 text-sm">
                      {memory.evidence}
                    </blockquote>
                    <div className="text-muted-foreground flex flex-wrap gap-3 text-xs">
                      <span>
                        {new Date(
                          memory.source_created_at
                        ).toLocaleDateString()}
                      </span>
                      <span>{memory.model}</span>
                      <Link
                        className="text-primary underline"
                        href={`/inbox?c=${encodeURIComponent(memory.conversation_id)}`}
                      >
                        View source conversation
                      </Link>
                    </div>
                  </CardContent>
                </Card>
              ))
            )}
            <div className="flex items-center justify-between">
              <Button
                variant="outline"
                disabled={page === 0 || busy}
                onClick={() => setPage((p) => p - 1)}
              >
                Previous
              </Button>
              <span className="text-muted-foreground text-xs">
                Page {page + 1}
              </span>
              <Button
                variant="outline"
                disabled={(page + 1) * 20 >= data.total || busy}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
              </Button>
            </div>
          </div>
        </>
      )}
      <Dialog open={resetOpen} onOpenChange={setResetOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Forget learned chat memory?</DialogTitle>
            <DialogDescription>
              This removes this account&apos;s learned memories, stops pending
              learning and pauses the Business Brain. Your chats and manually
              added knowledge base stay available.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setResetOpen(false)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => void act('reset')}
            >
              {busy ? 'Forgetting…' : 'Forget all & pause'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
