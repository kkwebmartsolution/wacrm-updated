import type { SupabaseClient } from '@supabase/supabase-js';

/** Missing migration, settings, or consent must never authorize learning. */
export async function hasLearningConsent(
  db: SupabaseClient,
  accountId: string
): Promise<boolean> {
  try {
    const { data, error } = await db
      .from('ai_learning_settings')
      .select('enabled, opted_in_at')
      .eq('account_id', accountId)
      .maybeSingle();
    return !error && data?.enabled === true && !!data?.opted_in_at;
  } catch {
    return false;
  }
}
