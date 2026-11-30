-- 0078_release_facts.sql — release facts on paper (DRAWING_CONTROLS §5 step 3)
-- ============================================================================
-- Decided 2026-11-30 (STEP3 contract §1, §5, §8.1). The engine draws a sheet
-- once, while its issue is Draft. drawstamp.py writes the release facts onto a
-- COPY of that PDF: DRAFT and the static facts at render, Approved (one
-- release, one person: Q5 "ONE approval. Dot.") at release, SUPERSEDED on a
-- copy of the issue a release replaces. Nothing is re-rendered at release.
--
--   drawings            hand (left | right) and twin_drawing_id: the mirror
--                       drawing of a handed part. A stored fact, never derived
--                       from part names. A twin needs a hand; a drawing is not
--                       its own twin. setDrawingHand writes both rows.
--   drawing_revisions   pdf_sha256: sha256 of the file at storage_path (the PDF
--                       cannot print its own hash, so it is stored). The issue a
--                       release supersedes gets a stamped copy beside its file:
--                       superseded_storage_path + superseded_pdf_sha256. Its
--                       released file is never rewritten.
--   drawing_render_jobs mode 'release': a short job on the existing queue that
--                       stamps the clean PDF of the issue's render. revision_id
--                       names the issue; params carries what the release froze
--                       (storage_path, render_job_id, prior_revision_id,
--                       approved). The revision row flips to released only
--                       when that job finishes (finishDrawingRender).
--
-- No new table: every column lands on an org-scoped table already in
-- TENANT_TABLES. Old code ignores the new columns. Re-runnable: IF NOT EXISTS
-- everywhere, constraints dropped before they are added.

-- 1. drawings: hand and twin ---------------------------------------------------
ALTER TABLE drawings ADD COLUMN IF NOT EXISTS hand TEXT NULL;
ALTER TABLE drawings ADD COLUMN IF NOT EXISTS twin_drawing_id UUID NULL REFERENCES drawings(id) ON DELETE SET NULL;
ALTER TABLE drawings DROP CONSTRAINT IF EXISTS drawings_hand_check;
ALTER TABLE drawings ADD CONSTRAINT drawings_hand_check CHECK (hand IS NULL OR hand IN ('left', 'right'));
ALTER TABLE drawings DROP CONSTRAINT IF EXISTS drawings_twin_check;
ALTER TABLE drawings ADD CONSTRAINT drawings_twin_check
  CHECK (twin_drawing_id IS NULL OR (hand IS NOT NULL AND twin_drawing_id <> id));
CREATE INDEX IF NOT EXISTS idx_drawings_twin ON drawings (organization_id, twin_drawing_id);

-- 2. drawing_revisions: the stored file's sha and the superseded copy -----------
ALTER TABLE drawing_revisions ADD COLUMN IF NOT EXISTS pdf_sha256 CHAR(64);
ALTER TABLE drawing_revisions ADD COLUMN IF NOT EXISTS superseded_storage_path TEXT;
ALTER TABLE drawing_revisions ADD COLUMN IF NOT EXISTS superseded_pdf_sha256 CHAR(64);

-- 3. drawing_render_jobs: mode 'release' ----------------------------------------
ALTER TABLE drawing_render_jobs ADD COLUMN IF NOT EXISTS revision_id UUID REFERENCES drawing_revisions(id) ON DELETE CASCADE;
ALTER TABLE drawing_render_jobs ADD COLUMN IF NOT EXISTS params JSONB;
ALTER TABLE drawing_render_jobs DROP CONSTRAINT IF EXISTS drawing_render_jobs_mode_check;
ALTER TABLE drawing_render_jobs ADD CONSTRAINT drawing_render_jobs_mode_check
  CHECK (mode IN ('issue', 'iterate', 'sandbox', 'features', 'catch', 'preview', 'release'));
ALTER TABLE drawing_render_jobs DROP CONSTRAINT IF EXISTS drawing_render_jobs_mode_shape;
ALTER TABLE drawing_render_jobs ADD CONSTRAINT drawing_render_jobs_mode_shape CHECK (
  (mode IN ('issue','iterate') AND issue IS NOT NULL AND spec IS NOT NULL AND template_item_id IS NULL AND component_id IS NOT NULL AND cad_model_revision_id IS NOT NULL AND cad_file_id IS NOT NULL)
  OR (mode IN ('sandbox','preview') AND template_item_id IS NOT NULL AND drawing_id IS NULL AND created_drawing = FALSE AND issue IS NULL
     AND spec_patch_id IS NULL AND replaces_revision_id IS NULL AND spec_version_id IS NOT NULL AND component_id IS NOT NULL AND cad_model_revision_id IS NOT NULL AND cad_file_id IS NOT NULL)
  OR (mode = 'features' AND template_item_id IS NOT NULL AND drawing_id IS NULL AND created_drawing = FALSE AND issue IS NULL
     AND spec IS NULL AND spec_patch_id IS NULL AND replaces_revision_id IS NULL AND component_id IS NOT NULL AND cad_model_revision_id IS NOT NULL AND cad_file_id IS NOT NULL)
  OR (mode = 'catch' AND template_item_id IS NOT NULL AND drawing_id IS NULL AND created_drawing = FALSE AND issue IS NULL
     AND spec IS NULL AND spec_patch_id IS NULL AND replaces_revision_id IS NULL)
  OR (mode = 'release' AND drawing_id IS NOT NULL AND revision_id IS NOT NULL AND issue IS NOT NULL AND template_item_id IS NULL
     AND created_drawing = FALSE AND spec IS NULL AND spec_patch_id IS NULL AND replaces_revision_id IS NULL));
-- One open release per issue (the one-open-per-drawing index of 0062 already
-- keeps a release and a render of the same drawing apart).
CREATE UNIQUE INDEX IF NOT EXISTS idx_drawing_render_jobs_one_open_release
  ON drawing_render_jobs (revision_id) WHERE mode = 'release' AND status IN ('requested', 'running');
