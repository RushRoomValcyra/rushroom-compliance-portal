-- 0108 — A variant holds the variants of what its generic holds.
-- ============================================================================
-- Matte 2026-12-09: one kit article per colour. A module kit holds Prepared
-- assemblies that are generic themselves since 0107 (LED shelf, fixed back
-- panel, plinth). Until now a stocked variant could hold only fixed parts, so
-- a kit article could not be made, and the White kit would be listed as
-- different from its generic.
--
-- The rule: where a generic links a child that varies, its variant holds that
-- child's variant for the same values.
--   1. variant_child_pick(child, variant): the child's live variant whose
--      values the variant has, else the child itself.
--   2. variant_twin_edge(): a variant's link to a child's variant is the twin
--      of the generic's link to that child.
--   3. The sync (0099) and Match the generic use the pick.
--   4. variant_child_materialise(): Make variants makes the child's variant
--      when it does not exist yet (same values, members picked from its variant
--      groups), so one Make variants on a kit makes the kit article and the
--      Prepared assemblies in that colour. It refuses when a group has no
--      article in the colour (Variants → Create missing first).
--   5. variant_make_variants(): the variant has its generic's type (a Kit's
--      variant is a Kit, one pick line), and only an assembly is stocked.
-- Functions only. Writes no data.

CREATE OR REPLACE FUNCTION variant_child_pick(p_child uuid, p_variant uuid)
RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT coalesce((
    SELECT c.id FROM bom_components c JOIN bom_components v ON v.id = p_variant
     WHERE c.variant_of_id = p_child AND c.lifecycle_status NOT IN ('inactive', 'replaced')
       AND c.attributes <> '{}'::jsonb AND v.attributes @> c.attributes
     ORDER BY c.id LIMIT 1), p_child)
$$;

CREATE OR REPLACE FUNCTION variant_twin_edge(p_variant uuid, p_sort int, p_child uuid, p_group uuid)
RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT ve.id
    FROM bom_edges ve
   WHERE ve.parent_id = p_variant AND ve.effective_to IS NULL
     AND ((p_child IS NOT NULL AND (ve.child_id = p_child
            OR ve.child_id IN (SELECT id FROM bom_components WHERE variant_of_id = p_child)))
       OR (p_group IS NOT NULL AND ve.child_id IN (SELECT component_id FROM component_variant_members WHERE group_id = p_group)))
   ORDER BY (ve.sort_order IS NOT DISTINCT FROM p_sort) DESC, ve.sort_order, ve.id
   LIMIT 1
$$;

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
        pick := variant_child_pick(NEW.child_id, v.id);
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
      pick := variant_child_pick(g.child_id, v.id);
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
    pick := CASE WHEN g.child_group_id IS NOT NULL THEN variant_pick_member(g.child_group_id, v.id) ELSE variant_child_pick(g.child_id, v.id) END;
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

-- The child of a generic, as a variant holds it: its existing variant for the
-- variant's values, a new one when the child varies and has none, else the child.
CREATE OR REPLACE FUNCTION variant_child_materialise(p_org uuid, p_child uuid, p_variant uuid, p_user uuid)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  pick   uuid := variant_child_pick(p_child, p_variant);
  child  record;
  holder record;
  keys   text[];
  attrs  jsonb;
  label  text;
  pn     text;
  new_id uuid;
  e      record;
  m      uuid;
  gname  text;
BEGIN
  IF pick <> p_child THEN RETURN pick; END IF;
  SELECT array_agg(DISTINCT k) INTO keys
    FROM bom_edges x JOIN component_variant_groups g ON g.id = x.child_group_id, unnest(g.attributes) k
   WHERE x.parent_id = p_child AND x.effective_to IS NULL;
  IF keys IS NULL THEN RETURN p_child; END IF;          -- a fixed part or assembly
  SELECT * INTO child FROM bom_components WHERE id = p_child AND organization_id = p_org;
  SELECT * INTO holder FROM bom_components WHERE id = p_variant;
  IF NOT (holder.attributes ?& keys) THEN
    RAISE EXCEPTION 'BOM_RULE: "%" varies by more than "%" does. Make its variants first.', child.name, holder.name;
  END IF;
  SELECT jsonb_object_agg(k, holder.attributes -> k) INTO attrs FROM unnest(keys) k;
  SELECT string_agg(coalesce(vv.label, holder.attributes ->> k), ' ' ORDER BY k) INTO label
    FROM unnest(keys) k
    LEFT JOIN variant_attributes va ON va.organization_id = p_org AND va.key = k
    LEFT JOIN variant_attribute_values vv ON vv.attribute_id = va.id AND vv.value = holder.attributes ->> k;

  LOOP
    pn := 'RR-' || to_char(now(), 'YYYYMM') || '-' ||
          (SELECT string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + floor(random() * 32)::int, 1), '')
             FROM generate_series(1, 8));
    EXIT WHEN NOT EXISTS (SELECT 1 FROM bom_components WHERE part_number = pn);
  END LOOP;
  INSERT INTO bom_components (organization_id, part_number, name, description, type, make_or_buy, unit_of_measure,
                              lifecycle_status, category_id, part_type_id, attributes, variant_of_id, is_stocked,
                              notes, updated_by)
  VALUES (p_org, pn, child.name || ' - ' || label, NULL, child.type, 'assembled', coalesce(child.unit_of_measure, 'ea'),
          'active', child.category_id, child.part_type_id, attrs, p_child, child.type <> 'phantom_assembly',
          format('Made from "%s" (%s) with "%s"', child.name, child.part_number, holder.name), p_user)
  RETURNING id INTO new_id;
  INSERT INTO bom_component_versions (organization_id, component_id, revision, spec_summary, is_current)
  VALUES (p_org, new_id, 'A', 'Initial revision', true);

  FOR e IN SELECT * FROM bom_edges WHERE parent_id = p_child AND organization_id = p_org AND effective_to IS NULL
            ORDER BY sort_order, id LOOP
    IF e.variant_condition IS NOT NULL THEN
      RAISE EXCEPTION 'BOM_RULE: "%" has links with a condition; a variant cannot hold a condition', child.name;
    END IF;
    IF e.child_group_id IS NOT NULL THEN
      m := variant_pick_member(e.child_group_id, new_id);
      IF m IS NULL THEN
        SELECT name INTO gname FROM component_variant_groups WHERE id = e.child_group_id;
        RAISE EXCEPTION 'BOM_RULE: "%" has no article in % for "%". Create the missing articles first.', gname, label, child.name;
      END IF;
    ELSE
      m := variant_child_materialise(p_org, e.child_id, new_id, p_user);
    END IF;
    INSERT INTO bom_edges (organization_id, parent_id, child_id, quantity, reference_designator,
                           variant_condition, sort_order, fitting_stage, is_reference, effective_from)
    VALUES (p_org, new_id, m, e.quantity, e.reference_designator, NULL, e.sort_order, e.fitting_stage,
            e.is_reference, current_date);
  END LOOP;
  INSERT INTO bom_component_history (organization_id, component_id, changed_by, change_type, part_number,
                                     oem_number, name, description, type, lifecycle_status, notes)
  VALUES (p_org, child.id, p_user, 'updated', child.part_number, child.oem_number, child.name, child.description,
          child.type, child.lifecycle_status, format('Made the variant %s (%s) with "%s"', label, pn, holder.name));
  RETURN new_id;
END $$;
REVOKE ALL ON FUNCTION variant_child_materialise(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION variant_child_pick(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION variant_make_variants(
  p_org      uuid,
  p_generic  uuid,
  p_variants jsonb,
  p_user     uuid)
RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  gen   record;
  v     jsonb;
  e     record;
  pick  uuid;
  pn    text;
  new_id uuid;
  out   jsonb := '[]'::jsonb;
  n_fam int;
BEGIN
  SELECT * INTO gen FROM bom_components WHERE id = p_generic AND organization_id = p_org;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOM_RULE: the generic assembly was not found'; END IF;
  IF gen.lifecycle_status IN ('inactive', 'replaced') THEN
    RAISE EXCEPTION 'BOM_RULE: "%" is retired', gen.name;
  END IF;
  SELECT count(*) INTO n_fam FROM bom_edges
   WHERE parent_id = p_generic AND organization_id = p_org AND effective_to IS NULL AND child_group_id IS NOT NULL;
  IF n_fam = 0 THEN RAISE EXCEPTION 'BOM_RULE: "%" holds no family, so it has no variants', gen.name; END IF;
  IF jsonb_typeof(p_variants) <> 'array' OR jsonb_array_length(p_variants) = 0 THEN
    RAISE EXCEPTION 'BOM_RULE: no variants to make';
  END IF;

  FOR v IN SELECT * FROM jsonb_array_elements(p_variants) LOOP
    IF coalesce(v ->> 'name', '') = '' OR jsonb_typeof(v -> 'attributes') <> 'object' OR jsonb_typeof(v -> 'picks') <> 'object' THEN
      RAISE EXCEPTION 'BOM_RULE: each variant needs a name, attributes and picks';
    END IF;
    -- One variant per combination: the resolver could not choose between two.
    IF EXISTS (SELECT 1 FROM bom_components c
                WHERE c.organization_id = p_org AND c.variant_of_id = p_generic
                  AND c.lifecycle_status NOT IN ('inactive', 'replaced')
                  AND c.attributes = v -> 'attributes') THEN
      RAISE EXCEPTION 'BOM_RULE: "%" already has a variant for %; open the dialog again', gen.name, v -> 'attributes';
    END IF;

    LOOP  -- same format as addComponent: RR-YYYYMM-XXXXXXXX
      pn := 'RR-' || to_char(now(), 'YYYYMM') || '-' ||
            (SELECT string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + floor(random() * 32)::int, 1), '')
               FROM generate_series(1, 8));
      EXIT WHEN NOT EXISTS (SELECT 1 FROM bom_components WHERE part_number = pn);
    END LOOP;
    INSERT INTO bom_components (organization_id, part_number, name, description, type, make_or_buy, unit_of_measure,
                                lifecycle_status, category_id, part_type_id, attributes, variant_of_id, is_stocked,
                                notes, updated_by)
    VALUES (p_org, pn, v ->> 'name', NULL, gen.type, 'assembled', coalesce(gen.unit_of_measure, 'ea'),
            'active', gen.category_id, gen.part_type_id, v -> 'attributes', p_generic, gen.type <> 'phantom_assembly',
            format('Made from "%s" (%s) on the Variants page', gen.name, gen.part_number), p_user)
    RETURNING id INTO new_id;
    INSERT INTO bom_component_versions (organization_id, component_id, revision, spec_summary, is_current)
    VALUES (p_org, new_id, 'A', 'Initial revision', true);

    FOR e IN SELECT * FROM bom_edges
              WHERE parent_id = p_generic AND organization_id = p_org AND effective_to IS NULL
              ORDER BY sort_order, id LOOP
      IF e.child_group_id IS NOT NULL THEN
        pick := (v -> 'picks' ->> e.id::text)::uuid;
        IF pick IS NULL THEN
          RAISE EXCEPTION 'BOM_RULE: "%" changed since the preview; open the dialog again', gen.name;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM component_variant_members m
                        WHERE m.group_id = e.child_group_id AND m.component_id = pick AND m.organization_id = p_org) THEN
          RAISE EXCEPTION 'BOM_RULE: a picked part is no longer in its family; open the dialog again';
        END IF;
      ELSE
        pick := variant_child_materialise(p_org, e.child_id, new_id, p_user);
      END IF;
      INSERT INTO bom_edges (organization_id, parent_id, child_id, quantity, reference_designator,
                             variant_condition, sort_order, fitting_stage, is_reference, effective_from)
      VALUES (p_org, new_id, pick, e.quantity, e.reference_designator,
              e.variant_condition, e.sort_order, e.fitting_stage, e.is_reference, current_date);
    END LOOP;
    -- Every pick must be a link of the generic: a stale preview stops here.
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(v -> 'picks') k
                WHERE NOT EXISTS (SELECT 1 FROM bom_edges ge
                                   WHERE ge.id::text = k AND ge.parent_id = p_generic AND ge.effective_to IS NULL
                                     AND ge.child_group_id IS NOT NULL)) THEN
      RAISE EXCEPTION 'BOM_RULE: "%" changed since the preview; open the dialog again', gen.name;
    END IF;

    out := out || jsonb_build_object('id', new_id, 'part_number', pn, 'name', v ->> 'name');
  END LOOP;

  INSERT INTO bom_component_history (organization_id, component_id, changed_by, change_type, part_number,
                                     oem_number, name, description, type, lifecycle_status, notes)
  VALUES (p_org, gen.id, p_user, 'updated', gen.part_number, gen.oem_number, gen.name, gen.description,
          gen.type, gen.lifecycle_status,
          format('Made %s stocked variant%s', jsonb_array_length(out), CASE WHEN jsonb_array_length(out) = 1 THEN '' ELSE 's' END));
  RETURN out;
END $$;
