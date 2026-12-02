-- 0080 — Replace a part everywhere it is used (where-used replace).
-- ============================================================================
-- Swapping one part for another used to mean opening every assembly, unlinking
-- the old part and linking the new one by hand. Deleting the old part was the
-- tempting shortcut, and it hard-deletes the links: the assemblies silently
-- lose the part, with no history.
--
-- One function, so it is one transaction: the chosen links close and their
-- replacements open, the planner mappings move to new revisions, the chosen
-- assemblies are renamed and the old part is set inactive — all of it or none.
-- Called only by portal-api (replaceComponentEverywhere) with the session's org.
--
-- No new table, so nothing for TENANT_TABLES. Every statement filters on p_org.
--
-- Each link keeps quantity, reference designator, variant condition, sort
-- order, fitting stage and In-the-box. Only the child changes. Closed links
-- stay in bom_edges with effective_to = today, as every other move does.

CREATE OR REPLACE FUNCTION bom_replace_component(
  p_org        uuid,
  p_old        uuid,
  p_new        uuid,
  p_edges      uuid[],
  p_mappings   uuid[],
  p_renames    jsonb,      -- [{ "id": <parent uuid>, "name": "<new name>" }]
  p_deactivate boolean,
  p_user       uuid)
RETURNS TABLE (replaced int, mappings_moved int, renamed int, deactivated boolean)
LANGUAGE plpgsql AS $$
DECLARE
  old_c   record;
  new_c   record;
  par     record;
  e       record;
  m       record;
  r       jsonb;
  n_edges int := 0;
  n_maps  int := 0;
  n_names int := 0;
  parents uuid[] := '{}';
  what    text;
BEGIN
  SELECT * INTO old_c FROM bom_components WHERE id = p_old AND organization_id = p_org;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOM_RULE: the part to replace was not found'; END IF;
  SELECT * INTO new_c FROM bom_components WHERE id = p_new AND organization_id = p_org;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOM_RULE: the replacement part was not found'; END IF;
  IF p_old = p_new THEN RAISE EXCEPTION 'BOM_RULE: a part cannot replace itself'; END IF;
  IF coalesce(array_length(p_edges, 1), 0) = 0 THEN
    RAISE EXCEPTION 'BOM_RULE: choose at least one assembly';
  END IF;

  what := format('"%s" (%s) with "%s" (%s)', old_c.name, old_c.part_number, new_c.name, new_c.part_number);

  -- Links. Close first, insert second: the cycle trigger is BEFORE INSERT and
  -- must see the ancestry without the old link. A link that changed since the
  -- preview (closed, moved, re-pointed) stops the whole replace.
  FOR e IN
    SELECT * FROM bom_edges
     WHERE id = ANY (p_edges) AND organization_id = p_org
     ORDER BY parent_id, sort_order
     FOR UPDATE
  LOOP
    IF e.child_id <> p_old OR e.effective_to IS NOT NULL THEN
      RAISE EXCEPTION 'BOM_RULE: a link changed since the preview. Open the dialog again.';
    END IF;
    UPDATE bom_edges SET effective_to = current_date WHERE id = e.id;
    INSERT INTO bom_edges (organization_id, parent_id, child_id, quantity, reference_designator,
                           variant_condition, sort_order, fitting_stage, is_reference, effective_from)
    VALUES (p_org, e.parent_id, p_new, e.quantity, e.reference_designator,
            e.variant_condition, e.sort_order, e.fitting_stage, e.is_reference, current_date);
    n_edges := n_edges + 1;
    IF NOT e.parent_id = ANY (parents) THEN parents := parents || e.parent_id; END IF;
  END LOOP;
  IF n_edges <> (SELECT count(DISTINCT x) FROM unnest(p_edges) x) THEN
    RAISE EXCEPTION 'BOM_RULE: a link changed since the preview. Open the dialog again.';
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
  -- Close first: only one active mapping per source key is allowed.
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

  -- Both parts record the swap.
  INSERT INTO bom_component_history (organization_id, component_id, changed_by, change_type, part_number,
                                     oem_number, name, description, type, lifecycle_status, notes)
  VALUES (p_org, p_new, p_user, 'updated', new_c.part_number, new_c.oem_number, new_c.name, new_c.description,
          new_c.type, new_c.lifecycle_status,
          format('Replaced "%s" (%s) in %s assembl%s', old_c.name, old_c.part_number,
                 array_length(parents, 1), CASE WHEN array_length(parents, 1) = 1 THEN 'y' ELSE 'ies' END));

  IF p_deactivate AND old_c.lifecycle_status <> 'inactive' THEN
    -- The update trigger writes the lifecycle change; the note below says why.
    UPDATE bom_components SET lifecycle_status = 'inactive', updated_by = p_user
     WHERE id = p_old AND organization_id = p_org;
  END IF;
  INSERT INTO bom_component_history (organization_id, component_id, changed_by, change_type, part_number,
                                     oem_number, name, description, type, lifecycle_status, notes)
  VALUES (p_org, p_old, p_user, 'updated', old_c.part_number, old_c.oem_number, old_c.name, old_c.description,
          old_c.type, CASE WHEN p_deactivate THEN 'inactive' ELSE old_c.lifecycle_status END,
          format('Replaced by "%s" (%s) in %s assembl%s', new_c.name, new_c.part_number,
                 array_length(parents, 1), CASE WHEN array_length(parents, 1) = 1 THEN 'y' ELSE 'ies' END));

  RETURN QUERY SELECT n_edges, n_maps, n_names, (p_deactivate AND old_c.lifecycle_status <> 'inactive');
END $$;

-- portal-api calls it with the service role; nobody else may.
REVOKE ALL ON FUNCTION bom_replace_component(uuid, uuid, uuid, uuid[], uuid[], jsonb, boolean, uuid) FROM PUBLIC, anon, authenticated;
