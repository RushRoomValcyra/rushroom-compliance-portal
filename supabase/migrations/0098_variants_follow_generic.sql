-- 0098: stocked variants follow their generic (Matte 2026-12-09, BOM tree review).
-- docs/PLANNER_MAPPINGS.md "Stocked variants follow their generic".
--
-- A stocked variant (variant_of_id set) holds a copy of its generic's links, with a
-- member picked for each variant-group link (0087). Orders take the stocked variant
-- off the shelf, so an edit made only on the generic never reached an order. The
-- mounting plate on Prepared L Left/Right Door was Site on the generic and had no
-- stage on all six variants.
--
-- 1. variant_twin_edge(): the link in a stocked variant that stands for a link of its
--    generic: same part (or, for a group link, a member of the group), same position first.
-- 2. variant_pick_member(): the member of a group that a stocked variant takes, by its values.
-- 3. trg_bom_edge_variant_sync: every insert, close or change of an open link on an
--    active generic does the same to the same link in each active stocked variant, in
--    the same transaction. Bypass: SET LOCAL app.variant_sync = 'off'.
-- 4. trg_bom_edge_variant_guard: a stocked variant holds parts, never a variant group.
-- 5. variant_sync_from_generic(): makes one stocked variant match its generic again
--    (the BOM check's "Match the generic").
-- 6. bom_replace_component(): Replace everywhere also swaps the old part's membership
--    in the variant groups chosen (p_groups), and a link a sync already replaced counts
--    as done. The 8-argument form stays for the deploy window.
-- 7. fn_bom_component_retire_links() (0083): reactivating an assembly reopens its variant-group
--    links too. It copied child_id only, so reactivating a generic failed on its group links.
-- Writes no data.

-- ---------------------------------------------------------------------------
-- 1 and 2
CREATE OR REPLACE FUNCTION variant_twin_edge(p_variant uuid, p_sort int, p_child uuid, p_group uuid)
RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT ve.id
    FROM bom_edges ve
   WHERE ve.parent_id = p_variant AND ve.effective_to IS NULL
     AND ((p_child IS NOT NULL AND ve.child_id = p_child)
       OR (p_group IS NOT NULL AND ve.child_id IN (SELECT component_id FROM component_variant_members WHERE group_id = p_group)))
   ORDER BY (ve.sort_order IS NOT DISTINCT FROM p_sort) DESC, ve.sort_order, ve.id
   LIMIT 1
$$;

CREATE OR REPLACE FUNCTION variant_pick_member(p_group uuid, p_variant uuid)
RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT m.component_id
    FROM component_variant_groups g
    JOIN bom_components v ON v.id = p_variant
    JOIN component_variant_members m ON m.group_id = g.id
    JOIN bom_components c ON c.id = m.component_id
   WHERE g.id = p_group
     AND (SELECT bool_and(v.attributes ? k) FROM unnest(g.attributes) k)
     AND m.variant_value = bom_variant_code(v.attributes, g.attributes)
     AND c.lifecycle_status NOT IN ('inactive', 'replaced')
   LIMIT 1
$$;

-- Active stocked variants of an assembly.
CREATE OR REPLACE FUNCTION stocked_variants_of(p_generic uuid)
RETURNS SETOF bom_components LANGUAGE sql STABLE AS $$
  SELECT * FROM bom_components
   WHERE variant_of_id = p_generic AND lifecycle_status NOT IN ('inactive', 'replaced')
   ORDER BY name
$$;

-- ---------------------------------------------------------------------------
-- 3. The sync
CREATE OR REPLACE FUNCTION fn_bom_edge_variant_sync() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  gen  record;
  v    record;
  tw   uuid;
  pick uuid;
  gname text;
BEGIN
  IF coalesce(current_setting('app.variant_sync', true), '') = 'off' THEN RETURN NULL; END IF;
  SELECT * INTO gen FROM bom_components WHERE id = NEW.parent_id;
  -- A retired generic leaves its variants alone (0083 closes its links on retiring).
  IF NOT FOUND OR gen.lifecycle_status IN ('inactive', 'replaced') THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM bom_components WHERE variant_of_id = gen.id
                   AND lifecycle_status NOT IN ('inactive', 'replaced')) THEN
    RETURN NULL;
  END IF;

  FOR v IN SELECT * FROM stocked_variants_of(gen.id) LOOP
    IF TG_OP = 'INSERT' THEN
      IF NEW.effective_to IS NOT NULL THEN CONTINUE; END IF;
      -- Already there (a reopen after 0083, or a replace that did the variant first).
      IF variant_twin_edge(v.id, NEW.sort_order, NEW.child_id, NEW.child_group_id) IS NOT NULL THEN CONTINUE; END IF;
      IF NEW.child_group_id IS NOT NULL THEN
        pick := variant_pick_member(NEW.child_group_id, v.id);
        IF pick IS NULL THEN
          SELECT name INTO gname FROM component_variant_groups WHERE id = NEW.child_group_id;
          RAISE EXCEPTION 'BOM_RULE: "%" has no member of "%" for its values. Add the member to the group, or retire the stocked variant first.', v.name, gname;
        END IF;
      ELSE
        pick := NEW.child_id;
      END IF;
      INSERT INTO bom_edges (organization_id, parent_id, child_id, quantity, reference_designator,
                             variant_condition, sort_order, fitting_stage, is_reference, effective_from)
      VALUES (NEW.organization_id, v.id, pick, NEW.quantity, NEW.reference_designator,
              NEW.variant_condition, NEW.sort_order, NEW.fitting_stage, NEW.is_reference, NEW.effective_from);

    ELSIF OLD.effective_to IS NULL THEN
      tw := variant_twin_edge(v.id, OLD.sort_order, OLD.child_id, OLD.child_group_id);
      IF tw IS NULL THEN CONTINUE; END IF;   -- the BOM check shows the difference
      IF NEW.effective_to IS NOT NULL THEN
        UPDATE bom_edges SET effective_to = NEW.effective_to, closed_reason = NEW.closed_reason WHERE id = tw;
      ELSE
        UPDATE bom_edges
           SET quantity = NEW.quantity, fitting_stage = NEW.fitting_stage, sort_order = NEW.sort_order,
               is_reference = NEW.is_reference, reference_designator = NEW.reference_designator,
               variant_condition = NEW.variant_condition
         WHERE id = tw
           AND (quantity, fitting_stage, sort_order, is_reference, reference_designator, variant_condition)
               IS DISTINCT FROM
               (NEW.quantity, NEW.fitting_stage, NEW.sort_order, NEW.is_reference, NEW.reference_designator, NEW.variant_condition);
      END IF;
    END IF;
  END LOOP;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_bom_edge_variant_sync ON bom_edges;
CREATE TRIGGER trg_bom_edge_variant_sync
  AFTER INSERT OR UPDATE OF quantity, fitting_stage, sort_order, is_reference, reference_designator,
                            variant_condition, effective_to ON bom_edges
  FOR EACH ROW EXECUTE FUNCTION fn_bom_edge_variant_sync();

-- ---------------------------------------------------------------------------
-- 4. The guard
CREATE OR REPLACE FUNCTION fn_bom_edge_variant_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p record;
BEGIN
  IF NEW.child_group_id IS NULL OR NEW.effective_to IS NOT NULL THEN RETURN NEW; END IF;
  SELECT name, variant_of_id INTO p FROM bom_components WHERE id = NEW.parent_id;
  IF p.variant_of_id IS NOT NULL THEN
    RAISE EXCEPTION 'BOM_RULE: "%" is a stocked variant: it holds parts, not variant groups. Change its generic instead.', p.name;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_bom_edge_variant_guard ON bom_edges;
CREATE TRIGGER trg_bom_edge_variant_guard
  BEFORE INSERT OR UPDATE OF child_group_id, effective_to ON bom_edges
  FOR EACH ROW EXECUTE FUNCTION fn_bom_edge_variant_guard();

-- ---------------------------------------------------------------------------
-- 5. Match the generic
CREATE OR REPLACE FUNCTION variant_sync_from_generic(p_org uuid, p_variant uuid, p_user uuid)
RETURNS int LANGUAGE plpgsql AS $$
DECLARE
  v     record;
  gen   record;
  g     record;
  t     record;
  pick  uuid;
  gname text;
  kept  uuid[] := '{}';
  tw    uuid;
  rc    int;
  n     int := 0;
BEGIN
  PERFORM set_config('app.variant_sync', 'off', true);
  SELECT * INTO v FROM bom_components WHERE id = p_variant AND organization_id = p_org;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOM_RULE: the stocked variant was not found'; END IF;
  IF v.variant_of_id IS NULL THEN RAISE EXCEPTION 'BOM_RULE: "%" is not a stocked variant', v.name; END IF;
  IF v.lifecycle_status IN ('inactive', 'replaced') THEN RAISE EXCEPTION 'BOM_RULE: "%" is retired', v.name; END IF;
  SELECT * INTO gen FROM bom_components WHERE id = v.variant_of_id AND organization_id = p_org;

  -- Close what does not match first, so the unique (parent, part) index lets the new rows in.
  FOR g IN SELECT * FROM bom_edges WHERE parent_id = gen.id AND effective_to IS NULL ORDER BY sort_order, id LOOP
    IF g.child_group_id IS NOT NULL THEN
      pick := variant_pick_member(g.child_group_id, v.id);
      IF pick IS NULL THEN
        SELECT name INTO gname FROM component_variant_groups WHERE id = g.child_group_id;
        RAISE EXCEPTION 'BOM_RULE: "%" has no member of "%" for its values', v.name, gname;
      END IF;
    ELSE
      pick := g.child_id;
    END IF;
    tw := variant_twin_edge(v.id, g.sort_order, g.child_id, g.child_group_id);
    IF tw IS NULL OR tw = ANY (kept) THEN CONTINUE; END IF;
    SELECT * INTO t FROM bom_edges WHERE id = tw;
    IF t.child_id = pick THEN
      IF (t.quantity, t.fitting_stage, t.sort_order, t.is_reference, t.reference_designator, t.variant_condition)
         IS DISTINCT FROM (g.quantity, g.fitting_stage, g.sort_order, g.is_reference, g.reference_designator, g.variant_condition) THEN
        UPDATE bom_edges SET quantity = g.quantity, fitting_stage = g.fitting_stage, sort_order = g.sort_order,
               is_reference = g.is_reference, reference_designator = g.reference_designator, variant_condition = g.variant_condition
         WHERE id = t.id;
        n := n + 1;
      END IF;
      kept := kept || t.id;
    END IF;
  END LOOP;

  UPDATE bom_edges SET effective_to = current_date
   WHERE parent_id = v.id AND effective_to IS NULL AND NOT id = ANY (kept);
  GET DIAGNOSTICS rc = ROW_COUNT;
  n := n + rc;

  FOR g IN SELECT * FROM bom_edges WHERE parent_id = gen.id AND effective_to IS NULL ORDER BY sort_order, id LOOP
    pick := CASE WHEN g.child_group_id IS NOT NULL THEN variant_pick_member(g.child_group_id, v.id) ELSE g.child_id END;
    IF EXISTS (SELECT 1 FROM bom_edges WHERE id = ANY (kept) AND child_id = pick) THEN CONTINUE; END IF;
    INSERT INTO bom_edges (organization_id, parent_id, child_id, quantity, reference_designator,
                           variant_condition, sort_order, fitting_stage, is_reference, effective_from)
    VALUES (p_org, v.id, pick, g.quantity, g.reference_designator, g.variant_condition, g.sort_order,
            g.fitting_stage, g.is_reference, current_date);
    n := n + 1;
  END LOOP;

  IF n > 0 THEN
    INSERT INTO bom_component_history (organization_id, component_id, changed_by, change_type, part_number,
                                       oem_number, name, description, type, lifecycle_status, notes)
    VALUES (p_org, v.id, p_user, 'updated', v.part_number, v.oem_number, v.name, v.description, v.type,
            v.lifecycle_status, format('Matched to its generic "%s" (%s link%s changed)', gen.name, n, CASE WHEN n = 1 THEN '' ELSE 's' END));
  END IF;
  RETURN n;
END $$;

-- ---------------------------------------------------------------------------
-- 6. Replace everywhere, with the variant groups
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

  -- Links. Generics first: their change reaches their stocked variants (0098), and a
  -- variant link the sync already swapped counts as done. Close first, insert second:
  -- the cycle trigger is BEFORE INSERT and must see the ancestry without the old link.
  FOR e IN
    SELECT be.* FROM bom_edges be JOIN bom_components pc ON pc.id = be.parent_id
     WHERE be.id = ANY (p_edges) AND be.organization_id = p_org
     ORDER BY (pc.variant_of_id IS NOT NULL), be.parent_id, be.sort_order
     FOR UPDATE OF be
  LOOP
    SELECT * INTO cur FROM bom_edges WHERE id = e.id;
    IF cur.child_id <> p_old THEN
      RAISE EXCEPTION 'BOM_RULE: a link changed since the preview. Open the dialog again.';
    END IF;
    IF cur.effective_to IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM bom_edges WHERE parent_id = cur.parent_id AND child_id = p_new
                        AND effective_to IS NULL AND sort_order IS NOT DISTINCT FROM cur.sort_order) THEN
        RAISE EXCEPTION 'BOM_RULE: a link changed since the preview. Open the dialog again.';
      END IF;
    ELSE
      UPDATE bom_edges SET effective_to = current_date WHERE id = e.id;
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

-- The 8-argument form (0081) for a portal-api deployed before this migration's code.
CREATE OR REPLACE FUNCTION bom_replace_component(
  p_org uuid, p_old uuid, p_new uuid, p_edges uuid[], p_mappings uuid[], p_renames jsonb, p_deactivate boolean, p_user uuid)
RETURNS TABLE (replaced int, mappings_moved int, renamed int, deactivated boolean)
LANGUAGE sql AS $$
  SELECT * FROM bom_replace_component(p_org, p_old, p_new, p_edges, p_mappings, p_renames, p_deactivate, p_user, '{}'::uuid[])
$$;

-- ---------------------------------------------------------------------------
-- 7. Reactivating reopens group links too (0083 copied child_id only)
CREATE OR REPLACE FUNCTION fn_bom_component_retire_links() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  n        int := 0;
  last_day date;
  was_out  boolean := OLD.lifecycle_status IN ('inactive', 'replaced');
  is_out   boolean := NEW.lifecycle_status IN ('inactive', 'replaced');
BEGIN
  IF was_out = is_out THEN RETURN NEW; END IF;

  IF is_out THEN
    UPDATE bom_edges SET effective_to = current_date, closed_reason = 'retired'
     WHERE parent_id = NEW.id AND organization_id = NEW.organization_id AND effective_to IS NULL;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n > 0 THEN
      INSERT INTO bom_component_history (organization_id, component_id, changed_by, change_type, part_number,
                                         oem_number, name, description, type, lifecycle_status, notes)
      VALUES (NEW.organization_id, NEW.id, NEW.updated_by, 'updated', NEW.part_number, NEW.oem_number, NEW.name,
              NEW.description, NEW.type, NEW.lifecycle_status,
              format('Set %s: %s link%s closed, kept in history', NEW.lifecycle_status, n, CASE WHEN n = 1 THEN '' ELSE 's' END));
    END IF;
    RETURN NEW;
  END IF;

  -- Reactivated: reopen what the latest retirement closed.
  SELECT max(effective_to) INTO last_day FROM bom_edges
   WHERE parent_id = NEW.id AND organization_id = NEW.organization_id AND closed_reason = 'retired';
  IF last_day IS NULL THEN RETURN NEW; END IF;

  INSERT INTO bom_edges (organization_id, parent_id, child_id, child_group_id, slot_sources, quantity, reference_designator,
                         variant_condition, sort_order, fitting_stage, is_reference, effective_from)
  SELECT e.organization_id, e.parent_id, e.child_id, e.child_group_id, e.slot_sources, e.quantity, e.reference_designator,
         e.variant_condition, e.sort_order, e.fitting_stage, e.is_reference, current_date
    FROM bom_edges e
   WHERE e.parent_id = NEW.id AND e.organization_id = NEW.organization_id
     AND e.closed_reason = 'retired' AND e.effective_to = last_day
     -- Someone may have linked the same thing again by hand meanwhile.
     AND NOT EXISTS (SELECT 1 FROM bom_edges a
                      WHERE a.parent_id = e.parent_id AND a.effective_to IS NULL
                        AND (a.child_id = e.child_id OR a.child_group_id = e.child_group_id)
                        AND a.variant_condition IS NOT DISTINCT FROM e.variant_condition);
  GET DIAGNOSTICS n = ROW_COUNT;
  UPDATE bom_edges SET closed_reason = 'restored'
   WHERE parent_id = NEW.id AND organization_id = NEW.organization_id
     AND closed_reason = 'retired' AND effective_to = last_day;
  IF n > 0 THEN
    INSERT INTO bom_component_history (organization_id, component_id, changed_by, change_type, part_number,
                                       oem_number, name, description, type, lifecycle_status, notes)
    VALUES (NEW.organization_id, NEW.id, NEW.updated_by, 'updated', NEW.part_number, NEW.oem_number, NEW.name,
            NEW.description, NEW.type, NEW.lifecycle_status,
            format('Set %s: %s link%s closed on %s opened again', NEW.lifecycle_status, n,
                   CASE WHEN n = 1 THEN '' ELSE 's' END, last_day));
  END IF;
  RETURN NEW;
END $$;

-- portal-api calls them with the service role; nobody else may.
REVOKE ALL ON FUNCTION bom_replace_component(uuid, uuid, uuid, uuid[], uuid[], jsonb, boolean, uuid, uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION bom_replace_component(uuid, uuid, uuid, uuid[], uuid[], jsonb, boolean, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION variant_sync_from_generic(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
