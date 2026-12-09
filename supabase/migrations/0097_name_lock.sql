-- 0097 — Names built from fields, step 3: a released article's name never changes.
-- ============================================================================
-- Matte 2026-12-08 (guard 2 in https://claude.ai/artifact/XWPM8wN7p8PNrQXDZsCVH3),
-- built 2026-12-09 ("Build as planned"): once an article is released, its name and
-- everything its name is built from stay as they are. A change that keeps fit and
-- function is a new revision with the same number and name. Changing a naming
-- field is a new article: Copy and change, and the old one stays for stock and
-- open orders.
--
-- Released (one rule, here; the server and the screens ask this function):
--   * a drawing that depicts the article has a released revision, or
--   * no drawing depicts it, and it is in use: an open link of an assembly that is
--     not retired holds it (directly, or through a variant group it is a member
--     of), or an active storefront key maps to it (Matte 2026-12-09: a key that
--     points at an assembly is use, like a link).
-- Everything else is a draft and free to change.
--
-- What is locked on a released article: the name; every naming field that is
-- filled (an empty one may still be filled in); every variant attribute it has (a
-- new key may be added); and the Item (part_type_id) once the name is built from
-- fields. Supplier description, notes, costs, lifecycle and links are not.
--
-- A migration that must rename a released article sets, in its own transaction:
--   SET LOCAL app.name_lock = 'off';
--
-- No new table, so nothing for TENANT_TABLES.

CREATE OR REPLACE FUNCTION component_is_released(p_id uuid)
RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT
    EXISTS (
      SELECT 1 FROM drawing_components dc
        JOIN drawing_revisions r ON r.drawing_id = dc.drawing_id AND r.released_at IS NOT NULL
       WHERE dc.component_id = p_id AND dc.role = 'depicts')
    OR (
      NOT EXISTS (SELECT 1 FROM drawing_components dc WHERE dc.component_id = p_id AND dc.role = 'depicts')
      AND (
        EXISTS (
          SELECT 1 FROM bom_edges e JOIN bom_components p ON p.id = e.parent_id
           WHERE e.child_id = p_id AND e.effective_to IS NULL
             AND p.lifecycle_status NOT IN ('inactive', 'replaced'))
        OR EXISTS (
          SELECT 1 FROM component_variant_members m
            JOIN bom_edges e ON e.child_group_id = m.group_id AND e.effective_to IS NULL
            JOIN bom_components p ON p.id = e.parent_id
           WHERE m.component_id = p_id AND p.lifecycle_status NOT IN ('inactive', 'replaced'))
        OR EXISTS (
          SELECT 1 FROM planner_mappings pm WHERE pm.target_component_id = p_id AND pm.is_active)
      )
    );
$$;

-- The released articles among p_ids (all of the organisation's when p_ids is null).
CREATE OR REPLACE FUNCTION component_released_ids(p_org uuid, p_ids uuid[] DEFAULT NULL)
RETURNS SETOF uuid
LANGUAGE sql STABLE AS $$
  SELECT c.id FROM bom_components c
   WHERE c.organization_id = p_org
     AND (p_ids IS NULL OR c.id = ANY (p_ids))
     AND component_is_released(c.id);
$$;

-- A field may be filled in where it was empty (the fields are completed over time, and
-- the BOM check then compares the name with them); a filled field may not change or be
-- emptied. Attributes the same: a new key may be added, an existing one may not change.
CREATE OR REPLACE FUNCTION fn_bom_name_lock()
RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  what text;
BEGIN
  IF coalesce(current_setting('app.name_lock', true), '') = 'off' THEN RETURN NEW; END IF;
  what := CASE
    WHEN NEW.name IS DISTINCT FROM OLD.name THEN 'name'
    WHEN NOT (coalesce(NEW.attributes, '{}'::jsonb) @> coalesce(OLD.attributes, '{}'::jsonb)) THEN 'attributes'
    WHEN (OLD.name_series_id IS NOT NULL AND NEW.name_series_id IS DISTINCT FROM OLD.name_series_id)
      OR (OLD.name_size_id IS NOT NULL AND NEW.name_size_id IS DISTINCT FROM OLD.name_size_id)
      OR (OLD.name_position_id IS NOT NULL AND NEW.name_position_id IS DISTINCT FROM OLD.name_position_id)
      OR (OLD.name_type_id IS NOT NULL AND NEW.name_type_id IS DISTINCT FROM OLD.name_type_id)
      OR (OLD.module_depth_mm IS NOT NULL AND NEW.module_depth_mm IS DISTINCT FROM OLD.module_depth_mm)
      OR (OLD.module_height_mm IS NOT NULL AND NEW.module_height_mm IS DISTINCT FROM OLD.module_height_mm)
      OR (OLD.name_variant IS NOT NULL AND NEW.name_variant IS DISTINCT FROM OLD.name_variant)
      OR (OLD.main_component_id IS NOT NULL AND NEW.main_component_id IS DISTINCT FROM OLD.main_component_id)
      THEN 'naming fields'
    -- The Item is in the name only when the name is built from fields.
    WHEN OLD.part_type_id IS NOT NULL AND NEW.part_type_id IS DISTINCT FROM OLD.part_type_id
      AND (coalesce(OLD.name_series_id, OLD.name_size_id, OLD.name_position_id, OLD.name_type_id,
                    OLD.main_component_id) IS NOT NULL OR OLD.name_variant IS NOT NULL) THEN 'Item'
  END;
  IF what IS NULL OR NOT component_is_released(OLD.id) THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'BOM_RULE: % (%) is released, so its % cannot change. Use Copy and change: it makes a new article, and the old one stays for stock and open orders.',
    OLD.name, OLD.part_number, what;
END $$;

DROP TRIGGER IF EXISTS trg_bom_name_lock ON bom_components;
CREATE TRIGGER trg_bom_name_lock
  BEFORE UPDATE OF name, attributes, part_type_id, name_series_id, name_size_id, name_position_id, name_type_id,
                   module_depth_mm, module_height_mm, name_variant, main_component_id
  ON bom_components FOR EACH ROW EXECUTE FUNCTION fn_bom_name_lock();

-- Copy and change: a new article from a released one, with the fields changed. One
-- transaction: the article, its revision A and a copy of every open link it holds.
-- The name is built by portal-api from the same fields (naming-core.mjs) and passed
-- in. Not copied: drawings, CAD, costs, supplier data, variant-group membership and
-- variant_of_id (the new article has other fields, so it is another article).
-- Called only by portal-api (copyAndChange) with the session's org.
CREATE OR REPLACE FUNCTION component_copy_and_change(
  p_org    uuid,
  p_src    uuid,
  p_fields jsonb,   -- naming fields and part_type_id; a key that is present replaces the source's value
  p_name   text,
  p_user   uuid)
RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  src    record;
  pn     text;
  new_id uuid;
  n      int := 0;
  f      jsonb := coalesce(p_fields, '{}'::jsonb);
  fld    text;
BEGIN
  SELECT * INTO src FROM bom_components WHERE id = p_src AND organization_id = p_org;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOM_RULE: the article to copy was not found'; END IF;
  IF btrim(coalesce(p_name, '')) = '' THEN RAISE EXCEPTION 'BOM_RULE: the new article needs a name'; END IF;
  FOREACH fld IN ARRAY ARRAY(SELECT jsonb_object_keys(f)) LOOP
    IF fld NOT IN ('name_series_id', 'name_size_id', 'name_position_id', 'name_type_id', 'module_depth_mm',
                   'module_height_mm', 'name_variant', 'main_component_id', 'supplier_description', 'part_type_id') THEN
      RAISE EXCEPTION 'BOM_RULE: % is not a naming field', fld;
    END IF;
  END LOOP;

  LOOP  -- same format as addComponent: RR-YYYYMM-XXXXXXXX
    pn := 'RR-' || to_char(now(), 'YYYYMM') || '-' ||
          (SELECT string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + floor(random() * 32)::int, 1), '')
             FROM generate_series(1, 8));
    EXIT WHEN NOT EXISTS (SELECT 1 FROM bom_components WHERE part_number = pn);
  END LOOP;

  INSERT INTO bom_components (organization_id, part_number, name, description, type, make_or_buy, unit_of_measure,
                              lifecycle_status, category_id, part_type_id, attributes, is_stocked, notes,
                              name_series_id, name_size_id, name_position_id, name_type_id, module_depth_mm,
                              module_height_mm, name_variant, main_component_id, supplier_description,
                              created_by, updated_by)
  VALUES (p_org, pn, left(btrim(p_name), 255), src.description, src.type, src.make_or_buy, src.unit_of_measure,
          CASE WHEN src.lifecycle_status IN ('inactive', 'replaced') THEN 'inactive' ELSE src.lifecycle_status END,
          src.category_id,
          CASE WHEN f ? 'part_type_id' THEN nullif(f ->> 'part_type_id', '')::uuid ELSE src.part_type_id END,
          src.attributes, src.is_stocked,
          format('Copy and change of %s (%s)', src.name, src.part_number),
          CASE WHEN f ? 'name_series_id' THEN nullif(f ->> 'name_series_id', '')::uuid ELSE src.name_series_id END,
          CASE WHEN f ? 'name_size_id' THEN nullif(f ->> 'name_size_id', '')::uuid ELSE src.name_size_id END,
          CASE WHEN f ? 'name_position_id' THEN nullif(f ->> 'name_position_id', '')::uuid ELSE src.name_position_id END,
          CASE WHEN f ? 'name_type_id' THEN nullif(f ->> 'name_type_id', '')::uuid ELSE src.name_type_id END,
          CASE WHEN f ? 'module_depth_mm' THEN nullif(f ->> 'module_depth_mm', '')::int ELSE src.module_depth_mm END,
          CASE WHEN f ? 'module_height_mm' THEN nullif(f ->> 'module_height_mm', '')::int ELSE src.module_height_mm END,
          CASE WHEN f ? 'name_variant' THEN nullif(f ->> 'name_variant', '') ELSE src.name_variant END,
          CASE WHEN f ? 'main_component_id' THEN nullif(f ->> 'main_component_id', '')::uuid ELSE src.main_component_id END,
          CASE WHEN f ? 'supplier_description' THEN nullif(f ->> 'supplier_description', '') ELSE src.supplier_description END,
          p_user, p_user)
  RETURNING id INTO new_id;

  INSERT INTO bom_component_versions (organization_id, component_id, revision, spec_summary, is_current)
  VALUES (p_org, new_id, 'A', format('Initial revision — copy and change of %s', src.part_number), true);

  -- What it holds, link for link (family links too). The cycle trigger checks each.
  INSERT INTO bom_edges (organization_id, parent_id, child_id, child_group_id, slot_sources, quantity,
                         reference_designator, variant_condition, sort_order, fitting_stage, is_reference,
                         effective_from)
  SELECT p_org, new_id, e.child_id, e.child_group_id, e.slot_sources, e.quantity,
         e.reference_designator, e.variant_condition, e.sort_order, e.fitting_stage, e.is_reference, current_date
    FROM bom_edges e
   WHERE e.parent_id = p_src AND e.organization_id = p_org AND e.effective_to IS NULL
   ORDER BY e.sort_order, e.id;
  GET DIAGNOSTICS n = ROW_COUNT;

  RETURN jsonb_build_object('id', new_id, 'part_number', pn, 'name', left(btrim(p_name), 255), 'links', n);
END $$;

REVOKE ALL ON FUNCTION component_copy_and_change(uuid, uuid, jsonb, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION component_released_ids(uuid, uuid[]) FROM PUBLIC, anon, authenticated;
