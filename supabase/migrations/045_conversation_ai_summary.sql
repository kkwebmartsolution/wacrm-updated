-- Stores an automatically maintained AI summary per conversation so the
-- human team can scan what the AI agent discussed with the customer without
-- reading the full message thread.
ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS ai_summary text,
  ADD COLUMN IF NOT EXISTS ai_summary_updated_at timestamptz;

