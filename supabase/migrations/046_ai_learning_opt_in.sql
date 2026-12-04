-- Require a fresh admin opt-in: legacy enabled=true did not record consent.
-- Apply after 045, with learning workers stopped during the rollout.
BEGIN;
ALTER TABLE public.ai_learning_settings
  ALTER COLUMN enabled SET DEFAULT false,
  ADD COLUMN IF NOT EXISTS opted_in_at timestamptz;

-- Reruns preserve accounts explicitly enabled after this migration.
UPDATE public.ai_learning_settings SET enabled = false WHERE opted_in_at IS NULL;
UPDATE public.ai_learning_jobs SET lock_token = NULL
  WHERE account_id IN (
    SELECT account_id FROM public.ai_learning_settings
    WHERE NOT enabled OR opted_in_at IS NULL
  );

-- The service-only admin RPC is the only application write path for consent.
CREATE OR REPLACE FUNCTION public.claim_ai_learning_job(p_account_id uuid DEFAULT NULL)
RETURNS SETOF public.ai_learning_jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid;
BEGIN
  UPDATE ai_learning_jobs SET status = 'failed', lock_token = NULL,
    last_error = 'Learning interrupted repeatedly. Retry from Business Brain.'
    WHERE status = 'pending' AND attempts >= 5 AND available_at <= now()
      AND (p_account_id IS NULL OR account_id = p_account_id);
  SELECT j.message_id INTO v_id FROM ai_learning_jobs j
    JOIN ai_learning_settings s ON s.account_id = j.account_id AND s.enabled AND s.opted_in_at IS NOT NULL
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
  PERFORM 1 FROM ai_learning_settings WHERE account_id = p_account_id AND enabled AND opted_in_at IS NOT NULL FOR UPDATE;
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
    UPDATE ai_learning_settings SET enabled = (p_action = 'enable'),
      opted_in_at = CASE WHEN p_action = 'enable' THEN now() ELSE NULL END WHERE account_id = p_account_id;
    UPDATE ai_learning_jobs SET lock_token = NULL WHERE account_id = p_account_id;
    IF p_action = 'reset' THEN
      DELETE FROM ai_chat_memories WHERE account_id = p_account_id;
      UPDATE ai_learning_jobs SET status = 'done', last_error = NULL WHERE account_id = p_account_id;
    END IF;
  ELSIF p_action = 'history' THEN
    IF NOT (SELECT (enabled AND opted_in_at IS NOT NULL) FROM ai_learning_settings WHERE account_id = p_account_id) THEN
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
    JOIN ai_learning_settings s ON s.account_id = m.account_id AND s.enabled AND s.opted_in_at IS NOT NULL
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
