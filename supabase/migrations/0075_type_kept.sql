-- 0075_type_kept.sql — a draft kept on its old rule set after its part changed type
-- ============================================================================
-- Drawing Templates phase 8 (docs/DRAWING_TEMPLATES.md §4.6, §7 "Type changed").
-- Push BEFORE deploying the functions: `supabase db push --remote`. Re-runnable.
--
-- No new table (the count stays 35; TENANT_TABLES does not change: `drawings`
-- is already in it). No function is replaced (drawing_template_save stays as
-- 0073). RLS: `drawings` is already deny-all; nothing to add.
--
-- The Keep is a fact on the drawing: it holds while the part still has the
-- type it had when kept (portal-api reads it with the part's
-- part_type_changed history; a later change of type reads Type changed again).
-- ============================================================================

-- 0075: a draft whose part changed type, kept on its old rule set (DRAWING_TEMPLATES §4.6, §7 "Type changed").
-- The Keep is a fact on the drawing: it holds while the part still has the type it had when kept.
ALTER TABLE drawings
  ADD COLUMN IF NOT EXISTS type_kept_at           TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS type_kept_part_type_id UUID REFERENCES part_types(id) ON DELETE SET NULL;
ALTER TABLE drawings DROP CONSTRAINT IF EXISTS drawings_type_kept_shape;
ALTER TABLE drawings ADD CONSTRAINT drawings_type_kept_shape CHECK (type_kept_at IS NOT NULL OR type_kept_part_type_id IS NULL);
