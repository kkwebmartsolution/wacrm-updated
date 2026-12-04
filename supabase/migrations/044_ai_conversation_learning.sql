-- Account-private, evidence-backed chat memory. Apply after migration 043.
-- Model work is durable and retryable; message delivery never waits for it.
BEGIN;
CREATE TABLE IF NOT EXISTS public.ai_learning_settings (
  account_id uuid PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS public.ai_learning_jobs (
  message_id uuid PRIMARY KEY REFERENCES public.messages(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  lock_token uuid,
  available_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_learning_jobs_pending ON public.ai_learning_jobs(available_at)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS ai_learning_jobs_account ON public.ai_learning_jobs(account_id, status);
CREATE TABLE IF NOT EXISTS public.ai_chat_memories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  source_message_id uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('faq', 'style')),
  content text NOT NULL CHECK (length(content) BETWEEN 8 AND 500),
  evidence text NOT NULL CHECK (length(evidence) BETWEEN 8 AND 600),
  provider text NOT NULL,
  model text NOT NULL,
  source_created_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  search_text tsvector GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED
);
CREATE INDEX IF NOT EXISTS ai_chat_memories_account ON public.ai_chat_memories(account_id, source_created_at DESC);
CREATE INDEX IF NOT EXISTS ai_chat_memories_search ON public.ai_chat_memories USING gin(search_text);
ALTER TABLE public.ai_learning_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_learning_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_chat_memories ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.ai_learning_settings, public.ai_learning_jobs, public.ai_chat_memories TO authenticated;
GRANT ALL ON public.ai_learning_settings, public.ai_learning_jobs, public.ai_chat_memories TO service_role;
-- Writes go through authenticated server routes / service-only RPCs.
DROP POLICY IF EXISTS ai_learning_settings_read ON public.ai_learning_settings;
CREATE POLICY ai_learning_settings_read ON public.ai_learning_settings FOR SELECT TO authenticated
  USING (public.is_account_member(account_id));
DROP POLICY IF EXISTS ai_learning_jobs_read ON public.ai_learning_jobs;
CREATE POLICY ai_learning_jobs_read ON public.ai_learning_jobs FOR SELECT TO authenticated
  USING (public.is_account_member(account_id));
DROP POLICY IF EXISTS ai_chat_memories_read ON public.ai_chat_memories;
CREATE POLICY ai_chat_memories_read ON public.ai_chat_memories FOR SELECT TO authenticated
  USING (public.is_account_member(account_id));

CREATE OR REPLACE FUNCTION public.enqueue_ai_chat_learning() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_account uuid;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- Read/delivery receipts do not retrain. Edited/retracted evidence is forgotten.
    IF NEW.content_text IS NOT DISTINCT FROM OLD.content_text
       AND NEW.sender_type = OLD.sender_type AND NEW.is_ai_reply = OLD.is_ai_reply
       AND NEW.content_type = OLD.content_type AND NEW.conversation_id = OLD.conversation_id
       AND (NEW.status IN ('sent','delivered','read')) = (OLD.status IN ('sent','delivered','read')) THEN RETURN NEW; END IF;
    DELETE FROM ai_chat_memories WHERE source_message_id = NEW.id;
    DELETE FROM ai_learning_jobs WHERE message_id = NEW.id;
  END IF;
  IF NEW.sender_type <> 'agent' OR NEW.is_ai_reply OR NEW.content_type <> 'text'
     OR NEW.status NOT IN ('sent', 'delivered', 'read') OR length(trim(coalesce(NEW.content_text, ''))) < 8
     THEN RETURN NEW; END IF;
  SELECT account_id INTO v_account FROM conversations WHERE id = NEW.conversation_id;
  INSERT INTO ai_learning_settings(account_id) VALUES (v_account) ON CONFLICT DO NOTHING;
  INSERT INTO ai_learning_jobs(message_id, account_id)
    SELECT NEW.id, v_account WHERE (SELECT enabled FROM ai_learning_settings WHERE account_id = v_account)
    ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS messages_ai_chat_learning ON public.messages;
CREATE TRIGGER messages_ai_chat_learning AFTER INSERT OR UPDATE ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.enqueue_ai_chat_learning();

-- Leases prevent duplicate work across simultaneous requests / cron processes.
CREATE OR REPLACE FUNCTION public.claim_ai_learning_job(p_account_id uuid DEFAULT NULL)
RETURNS SETOF public.ai_learning_jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid;
BEGIN
  UPDATE ai_learning_jobs SET status = 'failed', lock_token = NULL,
    last_error = 'Learning interrupted repeatedly. Retry from Business Brain.'
    WHERE status = 'pending' AND attempts >= 5 AND available_at <= now()
      AND (p_account_id IS NULL OR account_id = p_account_id);
  SELECT j.message_id INTO v_id FROM ai_learning_jobs j
    JOIN ai_learning_settings s ON s.account_id = j.account_id AND s.enabled
    JOIN ai_configs c ON c.account_id = j.account_id AND c.is_active
    WHERE j.status = 'pending' AND j.available_at <= now() AND j.attempts < 5
      AND (p_account_id IS NULL OR j.account_id = p_account_id)
    ORDER BY j.available_at, j.created_at
    FOR UPDATE OF j SKIP LOCKED LIMIT 1;
  RETURN QUERY UPDATE ai_learning_jobs SET lock_token = gen_random_uuid(), attempts = attempts + 1,
    available_at = now() + interval '5 minutes'
    WHERE message_id = v_id RETURNING *;
END $$;

CREATE OR REPLACE FUNCTION public.finish_ai_learning_job(
  p_account_id uuid, p_message_id uuid, p_token uuid, p_source_text text,
  p_memories jsonb, p_provider text, p_model text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_source messages; v_item jsonb;
BEGIN
  -- Serialize with pause/reset; an in-flight model cannot resurrect forgotten data.
  PERFORM 1 FROM ai_learning_settings WHERE account_id = p_account_id AND enabled FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM ai_learning_jobs WHERE message_id = p_message_id AND account_id = p_account_id
    AND lock_token = p_token AND status = 'pending' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT m.* INTO v_source FROM messages m JOIN conversations c ON c.id = m.conversation_id
    WHERE m.id = p_message_id AND c.account_id = p_account_id AND m.sender_type = 'agent'
      AND NOT m.is_ai_reply AND m.content_type = 'text' AND m.status IN ('sent','delivered','read')
      AND m.content_text = p_source_text;
  IF NOT FOUND THEN RETURN false; END IF;
  IF jsonb_typeof(p_memories) <> 'array' OR jsonb_array_length(p_memories) > 3 THEN
    RAISE EXCEPTION 'Invalid learned memories';
  END IF;
  DELETE FROM ai_chat_memories WHERE source_message_id = p_message_id AND account_id = p_account_id;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_memories) LOOP
    INSERT INTO ai_chat_memories(account_id, source_message_id, conversation_id, kind, content, evidence, provider, model, source_created_at)
      VALUES (p_account_id, p_message_id, v_source.conversation_id, v_item->>'kind', v_item->>'content',
        v_item->>'evidence', p_provider, p_model, v_source.created_at);
  END LOOP;
  UPDATE ai_learning_jobs SET status = 'done', lock_token = NULL, last_error = NULL
    WHERE message_id = p_message_id AND account_id = p_account_id;
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION public.manage_ai_chat_learning(p_account_id uuid, p_action text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_count integer := 0;
BEGIN
  INSERT INTO ai_learning_settings(account_id) VALUES (p_account_id) ON CONFLICT DO NOTHING;
  PERFORM 1 FROM ai_learning_settings WHERE account_id = p_account_id FOR UPDATE;
  IF p_action IN ('enable', 'pause', 'reset') THEN
    UPDATE ai_learning_settings SET enabled = (p_action = 'enable') WHERE account_id = p_account_id;
    UPDATE ai_learning_jobs SET lock_token = NULL WHERE account_id = p_account_id;
    IF p_action = 'reset' THEN
      DELETE FROM ai_chat_memories WHERE account_id = p_account_id;
      UPDATE ai_learning_jobs SET status = 'done', last_error = NULL WHERE account_id = p_account_id;
    END IF;
  ELSIF p_action = 'history' THEN
    IF NOT (SELECT enabled FROM ai_learning_settings WHERE account_id = p_account_id) THEN
      RAISE EXCEPTION 'Enable learning first';
    END IF;
    -- Bounded, repeatable batches; already processed or forgotten sources stay excluded.
    INSERT INTO ai_learning_jobs(message_id, account_id)
      SELECT m.id, p_account_id FROM messages m JOIN conversations c ON c.id = m.conversation_id
      WHERE c.account_id = p_account_id AND m.sender_type = 'agent' AND NOT m.is_ai_reply
        AND m.content_type = 'text' AND m.status IN ('sent','delivered','read') AND length(trim(m.content_text)) >= 8
        AND NOT EXISTS (SELECT 1 FROM ai_learning_jobs j WHERE j.message_id = m.id)
      ORDER BY m.created_at DESC, m.id LIMIT 200 ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_count = ROW_COUNT;
  ELSIF p_action = 'retry' THEN
    UPDATE ai_learning_jobs SET status = 'pending', attempts = 0, available_at = now(), last_error = NULL
      WHERE account_id = p_account_id AND (status = 'failed' OR (status = 'pending' AND attempts >= 5));
    GET DIAGNOSTICS v_count = ROW_COUNT;
  ELSE RAISE EXCEPTION 'Unknown learning action'; END IF;
  RETURN v_count;
END $$;

-- Invoker rights + explicit membership check protect retrieval via the public RPC API too.
CREATE OR REPLACE FUNCTION public.match_ai_chat_memories(p_account_id uuid, p_query text)
RETURNS TABLE(content text, kind text, source_created_at timestamptz)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  WITH query AS (
    -- OR terms: natural customer questions contain words absent from concise lessons.
    SELECT websearch_to_tsquery('simple', regexp_replace(left(p_query, 1000), '\s+', ' OR ', 'g')) AS terms
  )
  SELECT m.content, m.kind, m.source_created_at FROM ai_chat_memories m
    JOIN ai_learning_settings s ON s.account_id = m.account_id AND s.enabled
    CROSS JOIN query q
    WHERE m.account_id = p_account_id
      AND (auth.role() = 'service_role' OR is_account_member(p_account_id))
      AND m.source_created_at > now() - interval '180 days'
      AND (m.kind = 'style' OR m.search_text @@ q.terms)
    ORDER BY (m.kind = 'faq') DESC,
      ts_rank(m.search_text, q.terms) DESC,
      m.source_created_at DESC LIMIT 6;
$$;
REVOKE ALL ON FUNCTION public.enqueue_ai_chat_learning() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.claim_ai_learning_job(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_ai_learning_job(uuid, uuid, uuid, text, jsonb, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.manage_ai_chat_learning(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.match_ai_chat_memories(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_ai_learning_job(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.finish_ai_learning_job(uuid, uuid, uuid, text, jsonb, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.manage_ai_chat_learning(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.match_ai_chat_memories(uuid, text) TO authenticated, service_role;

-- Expose the new tables/functions to Supabase REST immediately after commit.
NOTIFY pgrst, 'reload schema';
COMMIT;
