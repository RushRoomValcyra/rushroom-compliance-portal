-- 0079_sandbox_ask.sql — Ask on Drawing Templates (DRAWING_TEMPLATES phase 7,
-- Drawing Controls step 9; docs/ASK_THREAD.md §7, decided 2026-12-01).
-- ============================================================================
-- Push BEFORE deploying the functions: `supabase db push --remote`. Re-runnable.
-- Strictly first: ask-thread-core's TURN_FIELDS now selects change_id, so every
-- drawing Ask read (portal-ai and portal-api) answers 400 "column does not exist"
-- if a function ships before this column does.
--
-- No new table (TENANT_TABLES does not change): a sandbox Ask is a thread on
-- drawing_spec_turns, keyed `change:<sandbox id>`, exactly as a drawing's is
-- keyed `drawing:<id>`. The tenant scoping of the new column comes through the
-- table's own organization_id (makeTdb filters every read of it).
--
--   change_id             the sandbox the turn talks about (drawing_template_changes).
--                         drawing_id stays NULL on such a turn; scope stays NULL
--                         (the page has no scope control: the rule set is the one open).
--   thread_closed_reason  gains 'added': Add put the thread's rule in the sandbox.
--
-- A sandbox Send always sets thread_id and thread_key itself (as a drawing Send
-- does), so the 0074 trigger never fires for it; the trigger is nevertheless
-- taught the change key, so a row without thread_id that names a sandbox is
-- keyed by it rather than as legacy:<id>.

-- 1. The column -------------------------------------------------------------------
ALTER TABLE drawing_spec_turns
  ADD COLUMN IF NOT EXISTS change_id UUID REFERENCES drawing_template_changes(id) ON DELETE SET NULL;

-- A turn about a sandbox is keyed by it (a NULL change_id, as after SET NULL, passes).
ALTER TABLE drawing_spec_turns DROP CONSTRAINT IF EXISTS drawing_spec_turns_change_key;
ALTER TABLE drawing_spec_turns
  ADD CONSTRAINT drawing_spec_turns_change_key
  CHECK (change_id IS NULL OR thread_key = 'change:' || change_id::text);

-- The threads of a sandbox, newest first (the one-open index of 0074 already
-- covers `change:` keys: it is on (organization_id, thread_key)).
CREATE INDEX IF NOT EXISTS idx_drawing_spec_turns_change
  ON drawing_spec_turns (organization_id, change_id, created_at DESC)
  WHERE change_id IS NOT NULL;

-- 2. The close reasons: 'added' joins them. The CHECK of 0074 was declared
--    inline, so its name is Postgres's; every CHECK on the table that names
--    thread_closed_reason is dropped and the one list is added under a fixed name.
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'drawing_spec_turns'::regclass AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%thread_closed_reason%'
  LOOP
    EXECUTE format('ALTER TABLE drawing_spec_turns DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE drawing_spec_turns
  ADD CONSTRAINT drawing_spec_turns_thread_closed_reason_check
  CHECK (thread_closed_reason IN ('kept', 'applied', 'discarded', 'moved', 'legacy', 'added'));

-- 3. The 0074 trigger, taught the change key (only a row without thread_id meets it).
CREATE OR REPLACE FUNCTION trg_drawing_spec_turn_thread() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.thread_id IS NULL THEN
    NEW.thread_id            := NEW.id;
    NEW.thread_seq           := 1;
    NEW.thread_key           := coalesce('drawing:' || NEW.drawing_id::text, 'change:' || NEW.change_id::text, 'legacy:' || NEW.id::text);
    NEW.answered_at          := coalesce(NEW.answered_at, now());
    NEW.thread_closed_at     := now();
    NEW.thread_closed_reason := 'legacy';
  END IF;
  RETURN NEW;
END $$;
