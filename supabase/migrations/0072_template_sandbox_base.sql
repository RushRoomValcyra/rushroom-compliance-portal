-- 0072_template_sandbox_base.sql — Drawing Templates phase 5 ("The sandbox draws")
-- ============================================================================
-- docs/DRAWING_TEMPLATES.md §4.4 (Render, Try on, Compare, Bring up), §12 row 5.
--
-- A sandbox must know the Base version it was made on: its renders are drawn
-- on that version (the fingerprint of a render is the working copy + this
-- version + the STEP bytes), and when the Base gets a newer version the
-- sandbox reads "Behind vN" and offers Bring up. One column; no new table.
--
-- The backfill's assumption: no sandbox recorded its Base before this
-- migration, so every existing sandbox reads as made on TODAY's Base (the
-- current version of the organisation's level 'base' template). None of them
-- therefore reads "Behind" on the day this is applied, whatever Base version
-- was current when it was created. A sandbox of an organisation with no Base
-- keeps NULL (never behind; its first Render is refused with "No Base").
--
-- The index serves the sandbox page's read of the newest render per part
-- (purpose 'try' items of one sandbox). No CHECK changes: purpose 'try' and
-- status 'skipped' have been admitted since 0070, and a try item satisfies
-- drawing_template_items_part_shape as it is.
--
-- Re-runnable: IF NOT EXISTS, and the UPDATE only touches rows still NULL.

ALTER TABLE drawing_template_changes
  ADD COLUMN IF NOT EXISTS base_version_id UUID REFERENCES drawing_spec_versions(id);

UPDATE drawing_template_changes c SET base_version_id = s.current_version_id
  FROM drawing_render_specs s
 WHERE s.organization_id = c.organization_id AND s.level = 'base' AND c.base_version_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_drawing_template_items_try
  ON drawing_template_items (change_id, component_id, created_at DESC) WHERE purpose = 'try';
