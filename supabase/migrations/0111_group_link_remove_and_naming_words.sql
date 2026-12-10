-- 0111: two saves that never worked, found by the BOM test agent (2026-12-10).
--
-- 1. Removing a variant group link (Variants page, family_link_remove) was refused with
--    'record "fam" is not assigned yet': the history note's CASE read fam.name, and plpgsql
--    evaluates every field of an expression before it runs, also in the branch not taken.
--    The group's name is now a plain variable. Nothing else in the function changes.
--
-- 2. Retiring or restoring a naming word (naming_terms) was refused with
--    'record "new" has no field "width_mm"': the shared guard compared NEW.width_mm in an
--    AND, which plpgsql plans for both tables. The size comparison is now inside its own IF.
--
-- Functions only: no table, no row changes.

CREATE OR REPLACE FUNCTION variant_set_family_link(
  p_org      uuid,
  p_parent   uuid,
  p_edge     uuid,
  p_group    uuid,
  p_sources  jsonb,
  p_quantity numeric,
  p_stage    text,
  p_user     uuid)
RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  par   record;
  old_e record;
  fam   record;
  child text;
  new_id uuid;
  fam_name text;
BEGIN
  SELECT * INTO par FROM bom_components WHERE id = p_parent AND organization_id = p_org;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOM_RULE: the assembly was not found'; END IF;
  IF p_edge IS NULL AND p_group IS NULL THEN RAISE EXCEPTION 'BOM_RULE: choose a link or a family'; END IF;
  SELECT * INTO old_e FROM bom_edges WHERE false;   -- all NULL when a new link is added

  IF p_edge IS NOT NULL THEN
    SELECT * INTO old_e FROM bom_edges
     WHERE id = p_edge AND organization_id = p_org AND parent_id = p_parent AND effective_to IS NULL
     FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'BOM_RULE: the link changed since the preview; open it again'; END IF;
    IF old_e.child_id IS NOT NULL THEN
      SELECT format('"%s" (%s)', name, part_number) INTO child FROM bom_components WHERE id = old_e.child_id;
    ELSE
      SELECT format('family "%s"', name) INTO child FROM component_variant_groups WHERE id = old_e.child_group_id;
    END IF;
    UPDATE bom_edges SET effective_to = current_date WHERE id = p_edge;
  END IF;

  IF p_group IS NOT NULL THEN
    SELECT * INTO fam FROM component_variant_groups WHERE id = p_group AND organization_id = p_org;
    IF NOT FOUND THEN RAISE EXCEPTION 'BOM_RULE: the family was not found'; END IF;
    fam_name := fam.name;
    IF p_quantity IS NOT NULL AND p_quantity <= 0 THEN RAISE EXCEPTION 'BOM_RULE: the quantity must be more than zero'; END IF;
    INSERT INTO bom_edges (organization_id, parent_id, child_id, child_group_id, slot_sources, quantity,
                           reference_designator, variant_condition, sort_order, fitting_stage, is_reference, effective_from)
    VALUES (p_org, p_parent, NULL, p_group, p_sources,
            coalesce(p_quantity, old_e.quantity, 1),
            old_e.reference_designator, old_e.variant_condition,
            coalesce(old_e.sort_order, (SELECT coalesce(max(sort_order), 0) + 10 FROM bom_edges
                                         WHERE parent_id = p_parent AND organization_id = p_org AND effective_to IS NULL)),
            CASE WHEN p_stage = '' THEN NULL ELSE coalesce(p_stage, old_e.fitting_stage) END,
            coalesce(old_e.is_reference, false), current_date)
    RETURNING id INTO new_id;
  END IF;

  INSERT INTO bom_component_history (organization_id, component_id, changed_by, change_type, part_number,
                                     oem_number, name, description, type, lifecycle_status, notes)
  VALUES (p_org, par.id, p_user, 'updated', par.part_number, par.oem_number, par.name, par.description,
          par.type, par.lifecycle_status,
          CASE
            WHEN p_group IS NULL THEN format('Removed the link to %s', child)
            WHEN p_edge IS NULL THEN format('Linked family "%s"', fam_name)
            WHEN old_e.child_id IS NOT NULL THEN format('The link to %s now picks from family "%s"', child, fam_name)
            ELSE format('Family "%s": sources changed', fam_name)
          END);
  RETURN new_id;
END $$;

REVOKE ALL ON FUNCTION variant_set_family_link(uuid, uuid, uuid, uuid, jsonb, numeric, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION variant_set_family_link(uuid, uuid, uuid, uuid, jsonb, numeric, text, uuid) TO service_role;

CREATE OR REPLACE FUNCTION fn_naming_word_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.label IS DISTINCT FROM OLD.label THEN
    RAISE EXCEPTION '%: the word % is never renamed', TG_TABLE_NAME, OLD.label USING ERRCODE = '23514';
  END IF;
  IF TG_TABLE_NAME = 'naming_sizes' THEN
    IF (NEW.width_mm, NEW.depth_mm, NEW.height_mm, NEW.series_id)
       IS DISTINCT FROM (OLD.width_mm, OLD.depth_mm, OLD.height_mm, OLD.series_id) THEN
      RAISE EXCEPTION 'naming_sizes: % always means the same module', OLD.label USING ERRCODE = '23514';
    END IF;
  END IF;
  IF TG_TABLE_NAME = 'naming_terms' THEN
    IF NEW.kind IS DISTINCT FROM OLD.kind THEN
      RAISE EXCEPTION 'naming_terms: % keeps its kind', OLD.label USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
