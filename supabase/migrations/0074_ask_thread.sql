-- 0074_ask_thread.sql — the Ask thread
-- ============================================================================
-- Ask thread (docs/ASK_THREAD.md §5.1). Push BEFORE deploying the functions:
-- `supabase db push --remote`. The trigger keeps the deployed v479 portal-ai
-- working. Re-runnable.
--
-- No new table (the count stays 35; TENANT_TABLES does not change). What changes:
--   drawing_spec_turns  a turn belongs to a thread (thread_id = the thread's
--                       first turn, thread_seq its place, thread_key what the
--                       thread is about: drawing:<id>). A turn is pending,
--                       answered or failed (answered_at, error). It keeps the
--                       message exactly as sent (sent), the model's words
--                       (reply) and the cache counts. The first turn carries the
--                       thread: its base (the six facts of §3.3), the opening
--                       context as sent, its step, and when and why it closed.
--   ai_usage_events     the two cache counts, so the ledger holds what the API
--                       reported (§5.2, Metering).
--
-- A row that arrives without thread_id (the portal-ai of v479, which names
-- none of the new columns) is completed by the BEFORE INSERT trigger as a
-- thread of one, closed as 'legacy'. The new handler always sends thread_id.
--
-- Existing rows are backfilled as threads of one, closed as 'legacy'. Every
-- backfill is guarded by `sent IS NULL` as well as by its own column: the new
-- handler writes `sent` on every turn, so a second run never touches a turn of
-- a real thread (a pending turn has answered_at NULL by design).

-- 1. The columns ---------------------------------------------------------------
ALTER TABLE drawing_spec_turns
  ADD COLUMN IF NOT EXISTS thread_id                   UUID,
  ADD COLUMN IF NOT EXISTS thread_seq                  INTEGER CHECK (thread_seq >= 1),
  ADD COLUMN IF NOT EXISTS thread_key                  TEXT,
  ADD COLUMN IF NOT EXISTS sent                        TEXT,
  ADD COLUMN IF NOT EXISTS reply                       TEXT,
  ADD COLUMN IF NOT EXISTS answered_at                 TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS error                       TEXT,
  ADD COLUMN IF NOT EXISTS cache_read_input_tokens     INTEGER,
  ADD COLUMN IF NOT EXISTS cache_creation_input_tokens INTEGER,
  -- on the thread's first turn only
  ADD COLUMN IF NOT EXISTS thread_base                 JSONB,
  ADD COLUMN IF NOT EXISTS thread_context              TEXT,
  ADD COLUMN IF NOT EXISTS thread_step_id              UUID REFERENCES drawing_spec_patches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS thread_closed_at            TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS thread_closed_reason        TEXT
    CHECK (thread_closed_reason IN ('kept', 'applied', 'discarded', 'moved', 'legacy')),
  ADD COLUMN IF NOT EXISTS thread_moved                TEXT;

ALTER TABLE ai_usage_events
  ADD COLUMN IF NOT EXISTS cache_read_input_tokens     INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cache_creation_input_tokens INTEGER NOT NULL DEFAULT 0;

-- 2. The trigger: a row without thread_id is a thread of one, closed as legacy.
--    Created before the backfill and the NOT NULLs, so no insert can fall between.
CREATE OR REPLACE FUNCTION trg_drawing_spec_turn_thread() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.thread_id IS NULL THEN
    NEW.thread_id            := NEW.id;
    NEW.thread_seq           := 1;
    NEW.thread_key           := coalesce('drawing:' || NEW.drawing_id::text, 'legacy:' || NEW.id::text);
    NEW.answered_at          := coalesce(NEW.answered_at, now());
    NEW.thread_closed_at     := now();
    NEW.thread_closed_reason := 'legacy';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_drawing_spec_turn_thread ON drawing_spec_turns;
CREATE TRIGGER trg_drawing_spec_turn_thread
  BEFORE INSERT ON drawing_spec_turns
  FOR EACH ROW EXECUTE FUNCTION trg_drawing_spec_turn_thread();

-- 3. Backfill: every existing turn is a thread of one, answered and closed.
UPDATE drawing_spec_turns SET thread_id = id WHERE thread_id IS NULL;
UPDATE drawing_spec_turns SET thread_seq = 1 WHERE thread_seq IS NULL;
UPDATE drawing_spec_turns
   SET thread_key = coalesce('drawing:' || drawing_id::text, 'legacy:' || id::text)
 WHERE thread_key IS NULL;
UPDATE drawing_spec_turns SET answered_at = created_at
 WHERE answered_at IS NULL AND error IS NULL AND sent IS NULL;
UPDATE drawing_spec_turns SET thread_closed_at = created_at
 WHERE thread_closed_at IS NULL AND sent IS NULL;
UPDATE drawing_spec_turns SET thread_closed_reason = 'legacy'
 WHERE thread_closed_reason IS NULL AND sent IS NULL;

ALTER TABLE drawing_spec_turns ALTER COLUMN thread_id  SET NOT NULL;
ALTER TABLE drawing_spec_turns ALTER COLUMN thread_seq SET NOT NULL;
ALTER TABLE drawing_spec_turns ALTER COLUMN thread_key SET NOT NULL;

-- 4. Constraints: a turn can only point at a thread of its own organisation.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'drawing_spec_turns_org_id_key') THEN
    ALTER TABLE drawing_spec_turns
      ADD CONSTRAINT drawing_spec_turns_org_id_key UNIQUE (organization_id, id);
  END IF;
  -- A first turn references itself; legal, because the RI check runs after the row.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'drawing_spec_turns_thread_fk') THEN
    ALTER TABLE drawing_spec_turns
      ADD CONSTRAINT drawing_spec_turns_thread_fk FOREIGN KEY (organization_id, thread_id)
      REFERENCES drawing_spec_turns (organization_id, id) ON DELETE CASCADE;
  END IF;
END $$;

-- 5. Indexes. idx_drawing_spec_turns_drawing (0068) stays.
-- Two inserts for one place in a thread cannot both be stored (the rule over
-- the seconds of a call is the pending state, §3.6).
CREATE UNIQUE INDEX IF NOT EXISTS idx_drawing_spec_turns_place
  ON drawing_spec_turns (organization_id, thread_id, thread_seq);
-- One open thread per drawing (and per sandbox in Phase 7).
CREATE UNIQUE INDEX IF NOT EXISTS idx_drawing_spec_turns_one_open
  ON drawing_spec_turns (organization_id, thread_key)
  WHERE thread_seq = 1 AND thread_closed_at IS NULL;
-- The list of a drawing's threads, newest first.
CREATE INDEX IF NOT EXISTS idx_drawing_spec_turns_threads
  ON drawing_spec_turns (organization_id, thread_key, created_at DESC)
  WHERE thread_seq = 1;
