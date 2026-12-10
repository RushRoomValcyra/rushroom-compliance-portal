-- 0110: Wrap in Prepared works again, and knows about stocked variants.
--
-- Found by the BOM test agent's first scenario for wrapInPrepared (2026-12-10):
--  * bom_wrap_in_prepared() inserted the Prepared assembly without a status, so it got
--    the column default (inactive). Since 0104 a retired part cannot hold an open link,
--    so every wrap was refused: "A retired part (lifecycle_status = inactive) cannot
--    hold an open link." The Prepared assembly is now made active, like every other
--    assembly that starts with links (Matte 2026-12-09: a copy starts active).
--  * With "everywhere" the function walked every holder's link. Since 0099 moving the
--    link on a generic moves it in its stocked variants in the same transaction, so a
--    stocked variant would have been given the Prepared assembly twice. The links are
--    now listed once, generics first, and a link the sync already moved counts as done
--    (the same pattern as 0109 for Replace everywhere).
-- Nothing else in the function is changed. No table, no data.

CREATE OR REPLACE FUNCTION bom_wrap_in_prepared(
  p_org uuid, p_part uuid, p_parent uuid, p_all boolean, p_name text, p_user uuid)
RETURNS TABLE (wrapper_id uuid, wrapper_part_number text, wrapper_name text, relinked int)
LANGUAGE plpgsql AS $$
DECLARE
  part   record;
  e      record;
  w_id   uuid;
  w_pn   text;
  w_name text;
  n      int := 0;
  edge_ids uuid[];
  eid    uuid;
BEGIN
  SELECT * INTO part FROM bom_components WHERE id = p_part AND organization_id = p_org;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'BOM_RULE: component not found';
  END IF;
  IF NOT (part.type IN ('part', 'raw_material', 'spare_part')
          OR (part.type = 'sub_assembly' AND part.make_or_buy = 'purchased')) THEN
    RAISE EXCEPTION 'BOM_RULE: %: only a part, or an assembly we buy complete, gets a Prepared assembly', part.name;
  END IF;
  w_name := coalesce(nullif(trim(p_name), ''), 'Prepared ' || part.name);

  LOOP  -- same format as addComponent: RR-YYYYMM-XXXXXXXX
    w_pn := 'RR-' || to_char(now(), 'YYYYMM') || '-' ||
            (SELECT string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + floor(random() * 32)::int, 1), '')
               FROM generate_series(1, 8));
    EXIT WHEN NOT EXISTS (SELECT 1 FROM bom_components WHERE part_number = w_pn);
  END LOOP;

  INSERT INTO bom_components (organization_id, part_number, name, type, make_or_buy, lifecycle_status, created_by)
  VALUES (p_org, w_pn, w_name, 'sub_assembly', 'assembled', 'active', p_user)
  RETURNING id INTO w_id;
  INSERT INTO bom_component_versions (organization_id, component_id, revision, spec_summary, is_current, created_by)
  VALUES (p_org, w_id, 'A', 'Initial revision', true, p_user);
  INSERT INTO bom_component_history (organization_id, component_id, changed_by, change_type, part_number, name, type, notes)
  VALUES (p_org, w_id, p_user, 'version_bumped', w_pn, w_name, 'sub_assembly', 'Revision A: Initial revision');

  -- The links are listed once, before anything changes, generics before their stocked
  -- variants: the 0099 trigger moves a variant's link when its generic's link moves.
  PERFORM 1 FROM bom_edges
    WHERE child_id = p_part AND organization_id = p_org AND effective_to IS NULL AND NOT is_reference
      AND (p_all OR parent_id = p_parent) FOR UPDATE;
  edge_ids := ARRAY(
    SELECT be.id FROM bom_edges be JOIN bom_components pc ON pc.id = be.parent_id
     WHERE be.child_id = p_part AND be.organization_id = p_org
       AND be.effective_to IS NULL AND NOT be.is_reference
       AND (p_all OR be.parent_id = p_parent)
     ORDER BY (pc.variant_of_id IS NOT NULL), be.parent_id, be.sort_order, be.id);
  FOREACH eid IN ARRAY edge_ids LOOP
    SELECT * INTO e FROM bom_edges WHERE id = eid;
    IF e.effective_to IS NOT NULL THEN
      -- The sync moved it with its generic's link. It must hold the Prepared assembly now.
      IF NOT EXISTS (SELECT 1 FROM bom_edges WHERE parent_id = e.parent_id AND child_id = w_id AND effective_to IS NULL) THEN
        RAISE EXCEPTION 'BOM_RULE: a link changed while the part was wrapped. Try again.';
      END IF;
    ELSE
      UPDATE bom_edges SET effective_to = current_date WHERE id = e.id;
      INSERT INTO bom_edges (organization_id, parent_id, child_id, quantity, reference_designator,
                             variant_condition, sort_order, fitting_stage, effective_from)
      VALUES (p_org, e.parent_id, w_id, e.quantity, e.reference_designator,
              e.variant_condition, e.sort_order, e.fitting_stage, current_date);
    END IF;
    n := n + 1;
  END LOOP;

  INSERT INTO bom_edges (organization_id, parent_id, child_id, quantity, sort_order, effective_from)
  VALUES (p_org, w_id, p_part, 1, 10, current_date);

  INSERT INTO bom_component_history (organization_id, component_id, changed_by, change_type, part_number,
                                     oem_number, name, description, type, lifecycle_status, notes)
  VALUES (p_org, p_part, p_user, 'updated', part.part_number, part.oem_number, part.name, part.description,
          part.type, part.lifecycle_status, format('Wrapped in "%s" (%s)', w_name, w_pn));

  RETURN QUERY SELECT w_id, w_pn, w_name, n;
END $$;

REVOKE ALL ON FUNCTION bom_wrap_in_prepared(uuid, uuid, uuid, boolean, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION bom_wrap_in_prepared(uuid, uuid, uuid, boolean, text, uuid) TO service_role;
