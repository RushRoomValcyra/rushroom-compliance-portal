-- 0109: Replace everywhere with more than ten links.
--
-- bom_replace_component() looped over the chosen links with FOR ... FOR UPDATE. plpgsql
-- fetches such a loop ten rows at a time, and a row this transaction changed after the
-- loop started is left out of a later fetch. Since 0099 replacing the link on a generic
-- swaps the link in its stocked variants in the same transaction, so with more than ten
-- chosen links the variants' links past the tenth were skipped, the count did not add up,
-- and the save was refused with "a link changed since the preview" (seen 2026-12-09: a
-- fitting held by 3 generics and their 9 stocked variants). The links are now locked and
-- ordered once, before anything changes, and the loop walks that list.
-- Nothing else in the function is changed.

CREATE OR REPLACE FUNCTION bom_replace_component(
  p_org        uuid,
  p_old        uuid,
  p_new        uuid,
  p_edges      uuid[],
  p_mappings   uuid[],
  p_renames    jsonb,
  p_deactivate boolean,
  p_user       uuid,
  p_groups     uuid[])
RETURNS TABLE (replaced int, mappings_moved int, renamed int, deactivated boolean)
LANGUAGE plpgsql AS $$
DECLARE
  old_c   record;
  new_c   record;
  par     record;
  e       record;
  cur     record;
  m       record;
  gr      record;
  r       jsonb;
  k       text;
  n_edges int := 0;
  n_maps  int := 0;
  n_names int := 0;
  n_grps  int := 0;
  parents uuid[] := '{}';
  what    text;
  edge_ids uuid[];
  eid     uuid;
BEGIN
  SELECT * INTO old_c FROM bom_components WHERE id = p_old AND organization_id = p_org;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOM_RULE: the part to replace was not found'; END IF;
  SELECT * INTO new_c FROM bom_components WHERE id = p_new AND organization_id = p_org;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOM_RULE: the replacement part was not found'; END IF;
  IF p_old = p_new THEN RAISE EXCEPTION 'BOM_RULE: a part cannot replace itself'; END IF;
  IF coalesce(array_length(p_edges, 1), 0) = 0 AND coalesce(array_length(p_mappings, 1), 0) = 0
     AND coalesce(array_length(p_groups, 1), 0) = 0 THEN
    RAISE EXCEPTION 'BOM_RULE: choose at least one assembly, variant group or planner mapping';
  END IF;

  what := format('"%s" (%s) with "%s" (%s)', old_c.name, old_c.part_number, new_c.name, new_c.part_number);

  -- Links. Generics first: their change reaches their stocked variants (0099), and a
  -- variant link the sync already swapped counts as done. Close first, insert second:
  -- the cycle trigger is BEFORE INSERT and must see the ancestry without the old link.
  PERFORM 1 FROM bom_edges WHERE id = ANY (p_edges) AND organization_id = p_org FOR UPDATE;
  edge_ids := ARRAY(
    SELECT be.id FROM bom_edges be JOIN bom_components pc ON pc.id = be.parent_id
     WHERE be.id = ANY (p_edges) AND be.organization_id = p_org
     ORDER BY (pc.variant_of_id IS NOT NULL), be.parent_id, be.sort_order, be.id);
  FOREACH eid IN ARRAY edge_ids LOOP
    SELECT * INTO cur FROM bom_edges WHERE id = eid;
    IF cur.child_id <> p_old THEN
      RAISE EXCEPTION 'BOM_RULE: a link changed since the preview. Open the dialog again.';
    END IF;
    IF cur.effective_to IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM bom_edges WHERE parent_id = cur.parent_id AND child_id = p_new
                        AND effective_to IS NULL AND sort_order IS NOT DISTINCT FROM cur.sort_order) THEN
        RAISE EXCEPTION 'BOM_RULE: a link changed since the preview. Open the dialog again.';
      END IF;
    ELSE
      UPDATE bom_edges SET effective_to = current_date WHERE id = eid;
      INSERT INTO bom_edges (organization_id, parent_id, child_id, quantity, reference_designator,
                             variant_condition, sort_order, fitting_stage, is_reference, effective_from)
      VALUES (p_org, cur.parent_id, p_new, cur.quantity, cur.reference_designator,
              cur.variant_condition, cur.sort_order, cur.fitting_stage, cur.is_reference, current_date);
    END IF;
    n_edges := n_edges + 1;
    IF NOT cur.parent_id = ANY (parents) THEN parents := parents || cur.parent_id; END IF;
  END LOOP;
  IF n_edges <> (SELECT count(DISTINCT x) FROM unnest(coalesce(p_edges, '{}')) x) THEN
    RAISE EXCEPTION 'BOM_RULE: a link changed since the preview. Open the dialog again.';
  END IF;

  -- Variant groups: the new part takes the old part's place, with the same values.
  FOR gr IN
    SELECT g.* FROM component_variant_groups g
     WHERE g.id = ANY (coalesce(p_groups, '{}')) AND g.organization_id = p_org
  LOOP
    IF NOT EXISTS (SELECT 1 FROM component_variant_members WHERE group_id = gr.id AND component_id = p_old) THEN
      RAISE EXCEPTION 'BOM_RULE: a variant group changed since the preview. Open the dialog again.';
    END IF;
    IF EXISTS (SELECT 1 FROM component_variant_members WHERE group_id = gr.id AND component_id = p_new) THEN
      RAISE EXCEPTION 'BOM_RULE: "%" is already in the variant group "%"', new_c.name, gr.name;
    END IF;
    FOREACH k IN ARRAY coalesce(gr.attributes, '{}') LOOP
      IF (new_c.attributes ->> k) IS DISTINCT FROM (old_c.attributes ->> k) THEN
        RAISE EXCEPTION 'BOM_RULE: "%" has another % than "%", so it cannot take its place in "%"', new_c.name, k, old_c.name, gr.name;
      END IF;
    END LOOP;
    UPDATE component_variant_members SET component_id = p_new WHERE group_id = gr.id AND component_id = p_old;
    n_grps := n_grps + 1;
  END LOOP;
  IF n_grps <> (SELECT count(DISTINCT x) FROM unnest(coalesce(p_groups, '{}')) x) THEN
    RAISE EXCEPTION 'BOM_RULE: a variant group changed since the preview. Open the dialog again.';
  END IF;

  -- Renames, only of assemblies whose link was replaced. The update trigger
  -- writes their 'updated' history row.
  FOR r IN SELECT * FROM jsonb_array_elements(coalesce(p_renames, '[]'::jsonb))
  LOOP
    IF NOT (r->>'id')::uuid = ANY (parents) THEN
      RAISE EXCEPTION 'BOM_RULE: a rename was asked for an assembly that is not being changed';
    END IF;
    IF length(trim(coalesce(r->>'name', ''))) = 0 THEN CONTINUE; END IF;
    UPDATE bom_components SET name = left(trim(r->>'name'), 255), updated_by = p_user
     WHERE id = (r->>'id')::uuid AND organization_id = p_org AND name IS DISTINCT FROM left(trim(r->>'name'), 255);
    IF FOUND THEN n_names := n_names + 1; END IF;
  END LOOP;

  -- Each changed assembly records what was swapped in it.
  FOR par IN SELECT * FROM bom_components WHERE id = ANY (parents) AND organization_id = p_org
  LOOP
    INSERT INTO bom_component_history (organization_id, component_id, changed_by, change_type, part_number,
                                       oem_number, name, description, type, lifecycle_status, notes)
    VALUES (p_org, par.id, p_user, 'updated', par.part_number, par.oem_number, par.name, par.description,
            par.type, par.lifecycle_status, 'Replaced ' || what);
  END LOOP;

  -- Planner mappings that pointed straight at the old part get a new revision.
  FOR m IN
    SELECT * FROM planner_mappings
     WHERE id = ANY (coalesce(p_mappings, '{}')) AND organization_id = p_org
     FOR UPDATE
  LOOP
    IF m.target_component_id <> p_old OR NOT m.is_active THEN
      RAISE EXCEPTION 'BOM_RULE: a planner mapping changed since the preview. Open the dialog again.';
    END IF;
    UPDATE planner_mappings SET is_active = false, superseded_at = now() WHERE id = m.id;
    INSERT INTO planner_mappings (organization_id, source_type, source_key, target_component_id,
                                  quantity_rule, fixed_quantity, mapping_revision, release_label,
                                  supersedes_id, created_by)
    VALUES (p_org, m.source_type, m.source_key, p_new, m.quantity_rule, m.fixed_quantity,
            (SELECT coalesce(max(mapping_revision), 0) + 1 FROM planner_mappings
              WHERE organization_id = p_org AND source_type = m.source_type AND source_key = m.source_key),
            left(format('Replaced %s with %s', old_c.part_number, new_c.part_number), 160),
            m.id, p_user);
    n_maps := n_maps + 1;
  END LOOP;

  INSERT INTO bom_component_history (organization_id, component_id, changed_by, change_type, part_number,
                                     oem_number, name, description, type, lifecycle_status, notes)
  VALUES (p_org, p_new, p_user, 'updated', new_c.part_number, new_c.oem_number, new_c.name, new_c.description,
          new_c.type, new_c.lifecycle_status,
          format('Replaced "%s" (%s) in %s assembl%s%s', old_c.name, old_c.part_number,
                 coalesce(array_length(parents, 1), 0), CASE WHEN coalesce(array_length(parents, 1), 0) = 1 THEN 'y' ELSE 'ies' END,
                 CASE WHEN n_grps > 0 THEN format(' and %s variant group%s', n_grps, CASE WHEN n_grps = 1 THEN '' ELSE 's' END) ELSE '' END));

  IF p_deactivate AND old_c.lifecycle_status <> 'inactive' THEN
    UPDATE bom_components SET lifecycle_status = 'inactive', updated_by = p_user
     WHERE id = p_old AND organization_id = p_org;
  END IF;
  INSERT INTO bom_component_history (organization_id, component_id, changed_by, change_type, part_number,
                                     oem_number, name, description, type, lifecycle_status, notes)
  VALUES (p_org, p_old, p_user, 'updated', old_c.part_number, old_c.oem_number, old_c.name, old_c.description,
          old_c.type, CASE WHEN p_deactivate THEN 'inactive' ELSE old_c.lifecycle_status END,
          format('Replaced by "%s" (%s) in %s assembl%s%s', new_c.name, new_c.part_number,
                 coalesce(array_length(parents, 1), 0), CASE WHEN coalesce(array_length(parents, 1), 0) = 1 THEN 'y' ELSE 'ies' END,
                 CASE WHEN n_grps > 0 THEN format(' and %s variant group%s', n_grps, CASE WHEN n_grps = 1 THEN '' ELSE 's' END) ELSE '' END));

  RETURN QUERY SELECT n_edges, n_maps, n_names, (p_deactivate AND old_c.lifecycle_status <> 'inactive');
END $$;
