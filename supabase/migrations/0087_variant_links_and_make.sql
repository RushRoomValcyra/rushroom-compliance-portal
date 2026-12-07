-- 0087 — Variants page, phase C: family links in the BOM editor, and Make
-- variants on a generic assembly.
-- ============================================================================
-- Design: Claude Doc "Variants settings in the Gateway: design"
-- (https://claude.ai/artifact/N6jcSxhjBgE336YVwuEDVj), phase C, decided by
-- Matte 2026-12-06 (decision 4: Make a variant creates every colour at once).
--
-- Functions only: no new table, no new column, so nothing for TENANT_TABLES.
-- Every statement filters on p_org. portal-api calls them with the session's
-- organisation (saveVariantChange), after its preview: every live storefront
-- key resolved before and after, with a fingerprint the save must match
-- (_shared/variant-change-core.mjs, kinds family_link_set, family_link_remove
-- and make_variants). One function per save, so each save is one transaction.
--
-- The triggers from 0085 still hold every rule: the slot sources
-- (fn_bom_edge_slot_check), cycles through a family (bom_would_cycle), the
-- attribute register on a new variant (bom_component_attributes_check). Every
-- write reaches bom_change_log through its triggers (0084), so Order
-- Operations flags the open lines a save touches.

-- ---------------------------------------------------------------------------
-- 1. Set or remove a family link.
--
--   p_edge  the link to close: a part link becoming a family link, or a family
--           link whose sources change. NULL adds a new link.
--   p_group the family to link. NULL with p_edge removes the link.
--
-- Links stay versioned: the old link closes (effective_to = today) and the
-- new one opens, keeping quantity, stage, sort order, reference designator
-- and In-the-box unless given. Close first, insert second: the cycle trigger
-- must see the ancestry without the old link.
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
            WHEN p_edge IS NULL THEN format('Linked family "%s"', fam.name)
            WHEN old_e.child_id IS NOT NULL THEN format('The link to %s now picks from family "%s"', child, fam.name)
            ELSE format('Family "%s": sources changed', fam.name)
          END);
  RETURN new_id;
END $$;

REVOKE ALL ON FUNCTION variant_set_family_link(uuid, uuid, uuid, uuid, jsonb, numeric, text, uuid) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Make stocked variants of a generic assembly.
--
--   p_variants [{ "name": text, "attributes": {..}, "picks": { "<family link id>": "<member id>" } }]
--
-- Each variant is a new sub-assembly with a new RR- number, variant_of_id =
-- the generic, its attributes and is_stocked, holding a copy of every active
-- link of the generic: a part link as it is, a family link as the member
-- picked for this combination (same quantity, stage, sort order). The resolver
-- (contract v4) then takes the variant from the shelf for exactly that
-- combination. All variants or none.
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
    VALUES (p_org, pn, v ->> 'name', NULL, 'sub_assembly', 'assembled', coalesce(gen.unit_of_measure, 'ea'),
            'active', gen.category_id, gen.part_type_id, v -> 'attributes', p_generic, true,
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
        pick := e.child_id;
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

REVOKE ALL ON FUNCTION variant_make_variants(uuid, uuid, jsonb, uuid) FROM PUBLIC, anon, authenticated;
