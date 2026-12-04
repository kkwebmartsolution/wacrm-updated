import { after, NextResponse } from 'next/server';
import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/ai/admin-client';
import { processLearningQueue } from '@/lib/ai/learning';
import {
  isLearningSchemaMissing,
  LEARNING_SETUP_MESSAGE,
} from '@/lib/ai/learning-errors';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';

export const maxDuration = 120;

function databaseError(error: { code?: string }, fallback: string) {
  const setupRequired = isLearningSchemaMissing(error);
  return NextResponse.json(
    {
      error: setupRequired ? LEARNING_SETUP_MESSAGE : fallback,
      code: setupRequired ? 'learning_setup_required' : 'learning_unavailable',
    },
    { status: setupRequired ? 503 : 500 }
  );
}

export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await getCurrentAccount();
    const rawPage = Number(new URL(request.url).searchParams.get('page') ?? 0);
    const page =
      Number.isInteger(rawPage) && rawPage >= 0 ? Math.min(rawPage, 10000) : 0;
    const [settings, memories, pending, failed, processed, config] =
      await Promise.all([
        supabase
          .from('ai_learning_settings')
          .select('enabled, opted_in_at')
          .eq('account_id', accountId)
          .maybeSingle(),
        supabase
          .from('ai_chat_memories')
          .select(
            'id, kind, content, evidence, conversation_id, source_created_at, model',
            { count: 'exact' }
          )
          .eq('account_id', accountId)
          .order('source_created_at', { ascending: false })
          .order('id')
          .range(page * 20, page * 20 + 19),
        supabase
          .from('ai_learning_jobs')
          .select('message_id', { count: 'exact', head: true })
          .eq('account_id', accountId)
          .eq('status', 'pending'),
        supabase
          .from('ai_learning_jobs')
          .select('message_id', { count: 'exact', head: true })
          .eq('account_id', accountId)
          .eq('status', 'failed'),
        supabase
          .from('ai_learning_jobs')
          .select('message_id', { count: 'exact', head: true })
          .eq('account_id', accountId)
          .eq('status', 'done'),
        supabase
          .from('ai_configs')
          .select('provider, model, is_active')
          .eq('account_id', accountId)
          .maybeSingle(),
      ]);
    const failure = [
      settings,
      memories,
      pending,
      failed,
      processed,
      config,
    ].find((r) => r.error)?.error;
    if (failure)
      return databaseError(
        failure,
        'Could not load Business Brain. Please retry.'
      );
    return NextResponse.json({
      enabled: settings.data?.enabled === true && !!settings.data?.opted_in_at,
      memories: memories.data ?? [],
      total: memories.count ?? 0,
      pending: pending.count ?? 0,
      failed: failed.count ?? 0,
      processed: processed.count ?? 0,
      config: config.data,
      page,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin');
    const limit = checkRateLimit(
      `ai-learning:${accountId}:${userId}`,
      RATE_LIMITS.adminAction
    );
    if (!limit.success) return rateLimitResponse(limit);
    const body = await request.json().catch(() => null);
    const action = body?.action;
    if (
      !['enable', 'pause', 'reset', 'history', 'retry', 'process'].includes(
        action
      )
    ) {
      return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
    }
    const db = supabaseAdmin();
    let queued = 0;
    if (action === 'process') {
      // Read-only schema check. Never claim or start work just to test availability.
      const { error } = await db.rpc('match_ai_chat_memories', {
        p_account_id: accountId,
        p_query: '',
      });
      if (error)
        return databaseError(error, 'Could not start learning. Please retry.');
    }
    if (action !== 'process') {
      const { data, error } = await db.rpc('manage_ai_chat_learning', {
        p_account_id: accountId,
        p_action: action,
      });
      if (error) {
        if (error.code !== 'P0001')
          return databaseError(
            error,
            'Could not update learning. Please retry.'
          );
        return NextResponse.json(
          {
            error:
              'Could not update learning. Ensure learning is enabled before importing history.',
          },
          { status: 400 }
        );
      }
      queued = data ?? 0;
    }
    if (['enable', 'history', 'retry', 'process'].includes(action))
      after(async () => {
        await processLearningQueue(accountId, 2);
      });
    return NextResponse.json({ success: true, queued });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin');
    const limit = checkRateLimit(
      `ai-learning:${accountId}:${userId}`,
      RATE_LIMITS.adminAction
    );
    if (!limit.success) return rateLimitResponse(limit);
    const body = await request.json().catch(() => null);
    if (typeof body?.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.id))
      return NextResponse.json({ error: 'Invalid memory ID' }, { status: 400 });
    const { error } = await supabaseAdmin()
      .from('ai_chat_memories')
      .delete()
      .eq('id', body.id)
      .eq('account_id', accountId);
    if (error) return databaseError(error, 'Could not delete memory');
    return NextResponse.json({ success: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
