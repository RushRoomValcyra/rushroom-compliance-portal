-- 0073_template_decide_and_save.sql — Drawing Templates phase 6 ("Decide and Save")
-- ============================================================================
-- docs/DRAWING_TEMPLATES.md §5 (the preview, Save), §6 (History, Restore),
-- §10.1, §12 row 6.
--
-- PUSH THIS BEFORE portal-api: the phase 6 function reads the new columns of
-- drawing_template_changes on every sandbox read.
--
-- No new table (the count stays 35). What changes:
--   drawing_spec_versions     a type version names its Base version; who saved
--                             it; the coverage of the preview it was saved on;
--                             the version a Restore copied. Two versions of one
--                             name may now hold the same content (Restore v1 is
--                             v3 with v1's body), so the unique key on
--                             (organization_id, name, body_sha256) becomes a
--                             plain index. (organization_id, name, version)
--                             stays unique.
--   drawing_template_changes  a Base sandbox (level 'base', no part type),
--                             Restore, put forward, the version it was saved as,
--                             the sample its preview was asked on, what it was
--                             seeded from.
--   drawing_template_items    a preview row belongs to a sandbox and names the
--                             Base version it is asked on; a row that cannot be
--                             drawn is stored Skipped without a CAD file.
--   drawing_render_jobs       mode 'preview' (the sandbox arm's shape).
--                             The patch a preview row names is forgotten when
--                             the patch goes (ON DELETE SET NULL): a previewed
--                             drawing can still be deleted.
--   drawing_template_decide() one Decide, one transaction, under the
--                             organisation's lock: the one-put-forward rules
--                             (the same rule set; a Base change against a type
--                             change) are judged and the state moves together.
--   drawing_template_save()   one Save, one transaction: the versions, the
--                             catalogue rows and pointers (each guarded on the
--                             pointer the caller read) and the sandbox's state.
--                             portal-api computes every value; the function
--                             only writes and raises.
--
-- Re-runnable: IF NOT EXISTS everywhere, every added constraint is dropped
-- first, the function is CREATE OR REPLACE.

-- 1. versions: a type version names its Base; who saved; coverage; Restore ------
ALTER TABLE drawing_spec_versions
  ADD COLUMN IF NOT EXISTS base_version_id          UUID REFERENCES drawing_spec_versions(id),
  ADD COLUMN IF NOT EXISTS change_id                UUID REFERENCES drawing_template_changes(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS saved_by_label           TEXT,
  ADD COLUMN IF NOT EXISTS coverage                 JSONB,
  ADD COLUMN IF NOT EXISTS restored_from_version_id UUID REFERENCES drawing_spec_versions(id);
-- 0068 declared the content key unnamed: found by its columns, whatever its name.
DO $$ DECLARE c TEXT; BEGIN
  FOR c IN SELECT con.conname FROM pg_constraint con
            WHERE con.conrelid = 'drawing_spec_versions'::regclass AND con.contype = 'u'
              AND (SELECT array_agg(a.attname::text ORDER BY a.attname::text) FROM pg_attribute a
                    WHERE a.attrelid = con.conrelid AND a.attnum = ANY (con.conkey)) = ARRAY['body_sha256','name','organization_id']
  LOOP EXECUTE format('ALTER TABLE drawing_spec_versions DROP CONSTRAINT %I', c); END LOOP;
END $$;
CREATE INDEX IF NOT EXISTS idx_drawing_spec_versions_content ON drawing_spec_versions (organization_id, name, body_sha256);
CREATE INDEX IF NOT EXISTS idx_drawing_spec_versions_change  ON drawing_spec_versions (change_id) WHERE change_id IS NOT NULL;

-- 2. the sandbox: a Base sandbox, Restore, put forward, saved --------------------
ALTER TABLE drawing_template_changes
  ADD COLUMN IF NOT EXISTS level              TEXT NOT NULL DEFAULT 'type' CHECK (level IN ('type', 'base')),
  ADD COLUMN IF NOT EXISTS restore_version_id UUID REFERENCES drawing_spec_versions(id),
  ADD COLUMN IF NOT EXISTS put_forward_at     TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS saved_version_id   UUID REFERENCES drawing_spec_versions(id),
  ADD COLUMN IF NOT EXISTS preview_sample     JSONB,
  -- What a sandbox was seeded from, as History's Origin reads it: a drawing's number or a per-part spec's name.
  ADD COLUMN IF NOT EXISTS seed_label         TEXT;
ALTER TABLE drawing_template_changes ALTER COLUMN part_type_id DROP NOT NULL;
ALTER TABLE drawing_template_changes DROP CONSTRAINT IF EXISTS drawing_template_changes_level_shape;
ALTER TABLE drawing_template_changes ADD CONSTRAINT drawing_template_changes_level_shape CHECK ((level = 'type' AND part_type_id IS NOT NULL) OR (level = 'base' AND part_type_id IS NULL));
-- 0071's one-put-forward index keys on part_type_id, which a Base sandbox has none of: its own.
CREATE UNIQUE INDEX IF NOT EXISTS idx_drawing_template_changes_one_base_put_forward ON drawing_template_changes (organization_id) WHERE state = 'put_forward' AND level = 'base';

-- 3. items: a preview row belongs to a sandbox; one that cannot be drawn is stored Skipped without a CAD file
ALTER TABLE drawing_template_items DROP CONSTRAINT IF EXISTS drawing_template_items_part_shape;
ALTER TABLE drawing_template_items ADD CONSTRAINT drawing_template_items_part_shape CHECK (
  purpose = 'catch'
  OR (purpose = 'preview' AND status = 'skipped' AND component_id IS NOT NULL)
  OR (component_id IS NOT NULL AND cad_model_revision_id IS NOT NULL AND cad_file_id IS NOT NULL AND cad_sha256 IS NOT NULL));
ALTER TABLE drawing_template_items DROP CONSTRAINT IF EXISTS drawing_template_items_preview_shape;
ALTER TABLE drawing_template_items ADD CONSTRAINT drawing_template_items_preview_shape CHECK (purpose <> 'preview' OR (change_id IS NOT NULL AND spec_version_id IS NOT NULL));
-- 0070 gave spec_patch_id no ON DELETE. Since this phase a preview row names its
-- drawing's patch and outlives the drawing (it is the Proof), so deleting the
-- drawing (its patches cascade) would be refused by this key. patch_sha256 on
-- the item stays as the record.
ALTER TABLE drawing_template_items DROP CONSTRAINT IF EXISTS drawing_template_items_spec_patch_id_fkey;
ALTER TABLE drawing_template_items ADD CONSTRAINT drawing_template_items_spec_patch_id_fkey
  FOREIGN KEY (spec_patch_id) REFERENCES drawing_spec_patches(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_drawing_template_items_preview ON drawing_template_items (change_id, created_at DESC) WHERE purpose = 'preview';
CREATE INDEX IF NOT EXISTS idx_drawing_template_items_preview_drawing ON drawing_template_items (drawing_id) WHERE purpose = 'preview';

-- 4. the job: mode 'preview' (the purpose and status CHECKs of items have admitted preview / skipped / cancelled since 0070)
ALTER TABLE drawing_render_jobs DROP CONSTRAINT IF EXISTS drawing_render_jobs_mode_check;
ALTER TABLE drawing_render_jobs ADD CONSTRAINT drawing_render_jobs_mode_check CHECK (mode IN ('issue', 'iterate', 'sandbox', 'features', 'catch', 'preview'));
ALTER TABLE drawing_render_jobs DROP CONSTRAINT IF EXISTS drawing_render_jobs_mode_shape;
ALTER TABLE drawing_render_jobs ADD CONSTRAINT drawing_render_jobs_mode_shape CHECK (
  (mode IN ('issue','iterate') AND issue IS NOT NULL AND spec IS NOT NULL AND template_item_id IS NULL AND component_id IS NOT NULL AND cad_model_revision_id IS NOT NULL AND cad_file_id IS NOT NULL)
  OR (mode IN ('sandbox','preview') AND template_item_id IS NOT NULL AND drawing_id IS NULL AND created_drawing = FALSE AND issue IS NULL
     AND spec_patch_id IS NULL AND replaces_revision_id IS NULL AND spec_version_id IS NOT NULL AND component_id IS NOT NULL AND cad_model_revision_id IS NOT NULL AND cad_file_id IS NOT NULL)
  OR (mode = 'features' AND template_item_id IS NOT NULL AND drawing_id IS NULL AND created_drawing = FALSE AND issue IS NULL
     AND spec IS NULL AND spec_patch_id IS NULL AND replaces_revision_id IS NULL AND component_id IS NOT NULL AND cad_model_revision_id IS NOT NULL AND cad_file_id IS NOT NULL)
  OR (mode = 'catch' AND template_item_id IS NOT NULL AND drawing_id IS NULL AND created_drawing = FALSE AND issue IS NULL
     AND spec IS NULL AND spec_patch_id IS NULL AND replaces_revision_id IS NULL));

-- 5. one Save, one transaction ---------------------------------------------------
-- Called only by portal-api (service role) with the session's organisation;
-- every value is computed there. p = { change: { id, rev, saved_version_id,
-- request, expect_base }, versions: [{ id, name, version, body, body_sha256, registered_by,
-- author_user_id, parent_version_id, note, base_version_id, saved_by_label,
-- coverage, restored_from_version_id, expect_current, title, part_type_id }] }
-- (the Base first, then the types). A version whose expect_current is given
-- moves that catalogue pointer, guarded on it; one without creates the type's
-- catalogue row, and raises "name taken" when a row of that name exists.
--
-- Every Save of an organisation is serialised on the Base's catalogue row, so a
-- type Save and a Base Save cannot cross: a type Save holds it FOR SHARE and is
-- refused when the Base is no longer the version it was previewed on
-- (change.expect_base); a Base Save holds it FOR UPDATE and is refused when a
-- type that has a version is missing from its versions (a type saved its first
-- version meanwhile). A sandbox of the other level being put forward is refused
-- too: the one-put-forward rules hold at Save as they do at Decide.
CREATE OR REPLACE FUNCTION drawing_template_save(p_org UUID, p JSONB) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE v JSONB; n INT; lvl TEXT; BEGIN
  SELECT level INTO lvl FROM drawing_template_changes
    WHERE id = (p->'change'->>'id')::uuid AND organization_id = p_org AND state = 'put_forward' AND rev = (p->'change'->>'rev')::int FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'TEMPLATE_SAVE: sandbox moved'; END IF;
  IF lvl = 'base' THEN
    PERFORM 1 FROM drawing_render_specs WHERE organization_id = p_org AND level = 'base' FOR UPDATE;
    IF EXISTS (SELECT 1 FROM drawing_render_specs s WHERE s.organization_id = p_org AND s.level = 'type' AND s.current_version_id IS NOT NULL
                 AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p->'versions') x WHERE x.value->>'name' = s.name)) THEN
      RAISE EXCEPTION 'TEMPLATE_SAVE: types moved'; END IF;
  ELSE
    PERFORM 1 FROM drawing_render_specs WHERE organization_id = p_org AND level = 'base'
      AND current_version_id = (p->'change'->>'expect_base')::uuid FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'TEMPLATE_SAVE: base moved'; END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM drawing_template_changes c WHERE c.organization_id = p_org AND c.state = 'put_forward'
               AND c.id <> (p->'change'->>'id')::uuid AND c.level <> lvl) THEN
    RAISE EXCEPTION 'TEMPLATE_SAVE: crossed'; END IF;
  FOR v IN SELECT value FROM jsonb_array_elements(p->'versions') LOOP
    IF v->>'expect_current' IS NOT NULL THEN
      PERFORM 1 FROM drawing_render_specs WHERE organization_id = p_org AND name = v->>'name'
        AND current_version_id = (v->>'expect_current')::uuid FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'TEMPLATE_SAVE: pointer moved: %', v->>'name'; END IF;
    ELSIF EXISTS (SELECT 1 FROM drawing_render_specs WHERE organization_id = p_org AND name = v->>'name') THEN
      RAISE EXCEPTION 'TEMPLATE_SAVE: name taken: %', v->>'name'; END IF;
    INSERT INTO drawing_spec_versions (id, organization_id, name, version, kind, body, body_sha256, registered_by, origin, author_user_id,
        parent_version_id, note, base_version_id, change_id, saved_by_label, coverage, restored_from_version_id)
    VALUES ((v->>'id')::uuid, p_org, v->>'name', (v->>'version')::int, 'template', v->'body', v->>'body_sha256', v->>'registered_by', 'portal',
        (v->>'author_user_id')::uuid, (v->>'parent_version_id')::uuid, v->>'note', (v->>'base_version_id')::uuid, (p->'change'->>'id')::uuid,
        v->>'saved_by_label', NULLIF(v->'coverage', 'null'::jsonb), (v->>'restored_from_version_id')::uuid);
    IF v->>'expect_current' IS NOT NULL THEN
      UPDATE drawing_render_specs SET current_version_id = (v->>'id')::uuid, template = TRUE WHERE organization_id = p_org AND name = v->>'name';
    ELSE
      INSERT INTO drawing_render_specs (organization_id, name, title, part_numbers, agent, current_version_id, template, level, part_type_id, portal_owned)
      VALUES (p_org, v->>'name', v->>'title', '[]'::jsonb, 'portal', (v->>'id')::uuid, TRUE, 'type', (v->>'part_type_id')::uuid, TRUE);
    END IF;
  END LOOP;
  UPDATE drawing_template_changes SET state = 'saved', saved_version_id = (p->'change'->>'saved_version_id')::uuid,
         request = p->'change'->>'request', rev = rev + 1, updated_at = NOW()
   WHERE id = (p->'change'->>'id')::uuid AND organization_id = p_org;
  GET DIAGNOSTICS n = ROW_COUNT; RETURN jsonb_build_object('ok', n = 1);
END $$;
REVOKE ALL ON FUNCTION drawing_template_save(UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION drawing_template_save(UUID, JSONB) TO service_role;

-- 6. one Decide, one transaction -------------------------------------------------
-- Called only by portal-api (service role) after its own checks (Behind, No
-- Base). The cross rule (a Base change and a type change may not both be put
-- forward) has no index, and two Decides that each read "nothing is put
-- forward" could both write: here they queue on the organisation's advisory
-- lock, and the second one reads the first. → { ok: false } when the sandbox
-- is no longer in play at that rev; raises 'TEMPLATE_DECIDE: crossed' when a
-- sandbox of the same rule set, or of the other level, is put forward.
CREATE OR REPLACE FUNCTION drawing_template_decide(p_org UUID, p_id UUID, p_rev INT) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE lvl TEXT; pt UUID; BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('dtpl_decide:' || p_org::text));
  SELECT level, part_type_id INTO lvl, pt FROM drawing_template_changes
    WHERE id = p_id AND organization_id = p_org AND state = 'sandbox' AND rev = p_rev FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false); END IF;
  IF EXISTS (SELECT 1 FROM drawing_template_changes c WHERE c.organization_id = p_org AND c.state = 'put_forward' AND c.id <> p_id
               AND (c.level <> lvl OR lvl = 'base' OR c.part_type_id = pt)) THEN
    RAISE EXCEPTION 'TEMPLATE_DECIDE: crossed'; END IF;
  UPDATE drawing_template_changes SET state = 'put_forward', put_forward_at = NOW(), rev = rev + 1, updated_at = NOW()
   WHERE id = p_id AND organization_id = p_org;
  RETURN jsonb_build_object('ok', true);
END $$;
REVOKE ALL ON FUNCTION drawing_template_decide(UUID, UUID, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION drawing_template_decide(UUID, UUID, INT) TO service_role;
