-- 0086 — Colour variant model, phase 2: White doors and drawer sets onto families.
-- ============================================================================
-- Decided by Matte 2026-12-06 (Claude Doc "BOM colour variant model",
-- https://claude.ai/artifact/TmN1HHPtKyxawiFTDwfaeF, and "ok push phase 2"):
--
--   1. "Grey" becomes "Silver" in part and assembly names where it is the
--      handle or grip colour, and "Dark Grey" for the wire baskets (their
--      wire_colour). Light Grey back panels keep their name.
--   2. Flat doors (no handle cutout), White, one per door width. A knob or a
--      bar is screwed onto a flat door; only the cutout handle goes into a
--      door with a cutout (Matte 16:05 "we will need doors without cutouts
--      also. for all other handles"; decision card 16:16 "Create them now").
--      The knob and bar door assemblies hold the flat door from now on.
--   3. Families: the door panel per width (panel_colour, door_type), the door
--      handle (handle_type, handle_colour), the drawer front per size
--      (panel_colour) and the drawer grip (grip_colour).
--   4. Generic assemblies, one per door width and drawer size, that link to
--      the families. Their part numbers are new random RR- numbers.
--   5. The White assemblies become STOCKED VARIANTS of their generic
--      (variant_of_id + the combination they hold). Doors and drawers are
--      stocked per colour (Matte 15:19), and the resolver (contract v4) takes
--      the variant whose combination the key resolves to off the shelf, so
--      every order line gets the same article numbers as before.
--   6. Base-key mappings for the 12 door bases and the 2 drawer bases; the 76
--      exact mappings they replace are deactivated.
--
-- Not touched: the "No handle" door assemblies (Matte: keep them), and the
-- "Prepared M Left/Right Door - White" panel wrapper. Contract v1-v3 ignore base
-- mappings, so Order Operations must ask for v4 (its PR 180) before this runs.
--
-- The L drawer set with the silver grip held ONE "L Prepared Drawer Set
-- Excluding Front"; the other three sets hold two. Matte 2026-12-06: "we only
-- sell them 2 and 2. so should be 2". 0086 corrects it before the sets become
-- variants (close the link, reopen it with quantity 2), so the key
-- drawer_set_l_color_white_handle_color_silver now picks two.

CREATE OR REPLACE FUNCTION pg_temp.p86_part_number() RETURNS text LANGUAGE plpgsql AS $$
DECLARE pn text;
BEGIN
  LOOP  -- same format as addComponent: RR-YYYYMM-XXXXXXXX
    pn := 'RR-' || to_char(now(), 'YYYYMM') || '-' ||
          (SELECT string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + floor(random() * 32)::int, 1), '')
             FROM generate_series(1, 8));
    EXIT WHEN NOT EXISTS (SELECT 1 FROM bom_components WHERE part_number = pn);
  END LOOP;
  RETURN pn;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.p86_id(p_org uuid, p_pn text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE r uuid;
BEGIN
  SELECT id INTO r FROM bom_components WHERE organization_id = p_org AND part_number = p_pn;
  IF r IS NULL THEN RAISE EXCEPTION '0086: % is missing', p_pn; END IF;
  RETURN r;
END $$;

-- A new component with revision A. The insert trigger writes its history row.
CREATE OR REPLACE FUNCTION pg_temp.p86_new(p_org uuid, p_name text, p_type text, p_make text, p_attrs jsonb, p_like uuid)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE r uuid; src record;
BEGIN
  SELECT * INTO src FROM bom_components WHERE id = p_like;
  INSERT INTO bom_components (organization_id, part_number, name, description, type, make_or_buy, unit_of_measure,
                              lifecycle_status, category_id, part_type_id, attributes, notes)
  VALUES (p_org, pg_temp.p86_part_number(), p_name, NULL, p_type, p_make, coalesce(src.unit_of_measure, 'ea'),
          'active', src.category_id, src.part_type_id, p_attrs,
          '0086 colour variant model, phase 2 (2026-12-06)')
  RETURNING id INTO r;
  INSERT INTO bom_component_versions (organization_id, component_id, revision, spec_summary, is_current)
  VALUES (p_org, r, 'A', 'Initial revision', true);
  RETURN r;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.p86_family(p_org uuid, p_name text, p_attrs text[], p_members uuid[])
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE g uuid; m uuid; i int := 0;
BEGIN
  INSERT INTO component_variant_groups (organization_id, name, variant_attribute, attributes, notes)
  VALUES (p_org, p_name, array_to_string(p_attrs, ', '), p_attrs, '0086 colour variant model, phase 2')
  RETURNING id INTO g;
  FOREACH m IN ARRAY p_members LOOP
    i := i + 1;
    INSERT INTO component_variant_members (organization_id, group_id, component_id, variant_value, sort_order)
    VALUES (p_org, g, m, '', i * 10);   -- the trigger writes the code
  END LOOP;
  RETURN g;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.p86_link(p_org uuid, p_parent uuid, p_child uuid, p_group uuid, p_sources jsonb,
                                            p_qty numeric, p_stage text, p_sort int)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO bom_edges (organization_id, parent_id, child_id, child_group_id, slot_sources, quantity, fitting_stage, sort_order)
  VALUES (p_org, p_parent, p_child, p_group, p_sources, p_qty, p_stage, p_sort)
$$;

CREATE OR REPLACE FUNCTION pg_temp.p86_convert(org uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  handle_family uuid;
  grip_family   uuid;
  w record; d record; v record; e record;
  cut uuid; flat uuid; fam uuid; gen uuid; front_fam uuid;
  plate uuid := pg_temp.p86_id(org, 'RR-202609-MWLLCW6D');
  hinge uuid := pg_temp.p86_id(org, 'RR-202609-H7PVFJGA');
  n int;
BEGIN
  -- 1. Silver and Dark Grey --------------------------------------------------
  UPDATE bom_components SET name = 'Door Handles Cut out - Silver' WHERE id = pg_temp.p86_id(org, 'RR-202609-297MRK8S');
  UPDATE bom_components SET name = 'Drawer front handle - Silver'  WHERE id = pg_temp.p86_id(org, 'RR-202609-8FNSJ533');
  UPDATE bom_components SET name = 'L Wire Basket - Dark Grey'     WHERE id = pg_temp.p86_id(org, 'RR-202611-E3TYLTRS');
  UPDATE bom_components SET name = 'M Wire Basket - Dark Grey'     WHERE id = pg_temp.p86_id(org, 'RR-202611-MRJMNN6R');
  UPDATE bom_components SET name = replace(name, ' - Grey Cut out Handle', ' - Silver Cut out Handle')
   WHERE organization_id = org AND lifecycle_status NOT IN ('replaced', 'inactive') AND name LIKE '% - Grey Cut out Handle';
  UPDATE bom_components SET name = replace(name, ' - Grey Handle', ' - Silver Handle')
   WHERE organization_id = org AND lifecycle_status NOT IN ('replaced', 'inactive') AND name LIKE '%COMPLETE Drawer Set%- Grey Handle';

  -- 3a. The handle and grip families -----------------------------------------
  handle_family := pg_temp.p86_family(org, 'Door handle', ARRAY['handle_type', 'handle_colour'], ARRAY[
    pg_temp.p86_id(org, 'RR-202609-297MRK8S'), pg_temp.p86_id(org, 'RR-202609-GMGNL8JT'),
    pg_temp.p86_id(org, 'RR-202611-DRGJ9VCE'), pg_temp.p86_id(org, 'RR-202611-S4ZHQME6'),
    pg_temp.p86_id(org, 'RR-202611-ZFYQ3S3N'), pg_temp.p86_id(org, 'RR-202611-77LLEUGN')]);
  grip_family := pg_temp.p86_family(org, 'Drawer grip', ARRAY['grip_colour'], ARRAY[
    pg_temp.p86_id(org, 'RR-202609-8FNSJ533'), pg_temp.p86_id(org, 'RR-202609-252VTB5Z')]);

  -- Doors, one width at a time ----------------------------------------------
  FOR w IN SELECT * FROM (VALUES
      -- cutout panel,           generic name,                                   family name,                                    flat door name,                                bases
      ('RR-202609-4Y6HG8PL', 'Prepared S Middle Door',                 'Door panel 380 (S Middle)',                 'S Middle Flat Door - White',                 ARRAY['door_left_380mm', 'door_right_380mm']),
      ('RR-202609-LX72LX95', 'Prepared S Left-Right / L Middle Door',  'Door panel 388/389 (S Left-Right, L Middle)', 'S Left-Right / L Middle Flat Door - White', ARRAY['door_left_388mm', 'door_right_388mm', 'door_left_389mm', 'door_right_389mm']),
      ('RR-202610-4P7X39HH', 'Prepared L Left/Right Door',             'Door panel 397 (L Left/Right)',             'L Left/Right Flat Door - White',             ARRAY['door_left_397mm', 'door_right_397mm']),
      ('RR-202609-44FK4ZJK', 'Prepared M Middle Door',                 'Door panel 580 (M Middle)',                 'M Middle Flat Door - White',                 ARRAY['door_left_580mm', 'door_right_580mm']),
      ('RR-202609-W68GT36Q', 'Prepared M Left/Right Door',             'Door panel 588 (M Left/Right)',             'M Left/Right Flat Door - White',             ARRAY['door_left_588mm', 'door_right_588mm'])
    ) AS t(cut_pn, gen_name, fam_name, flat_name, bases)
  LOOP
    cut := pg_temp.p86_id(org, w.cut_pn);

    -- 2. The flat door
    flat := pg_temp.p86_new(org, w.flat_name, 'part', 'purchased',
                            '{"panel_colour": "white", "door_type": "flat"}'::jsonb, cut);

    -- 3b. The panel family
    fam := pg_temp.p86_family(org, w.fam_name, ARRAY['panel_colour', 'door_type'], ARRAY[cut, flat]);

    -- 4. The generic door: the order and stages of the White assemblies
    gen := pg_temp.p86_new(org, w.gen_name, 'sub_assembly', 'assembled', '{}'::jsonb, NULL);
    PERFORM pg_temp.p86_link(org, gen, NULL, fam,
      '{"panel_colour": {"key": "color"}, "door_type": {"rule": "door_type_from_handle"}}'::jsonb, 1, 'site', 40);
    PERFORM pg_temp.p86_link(org, gen, plate, NULL, NULL, 4, NULL, 50);
    PERFORM pg_temp.p86_link(org, gen, hinge, NULL, NULL, 4, 'site', 60);
    PERFORM pg_temp.p86_link(org, gen, NULL, handle_family,
      '{"handle_type": {"key": "handle_type"}, "handle_colour": {"key": "handle_color"}}'::jsonb, 1, 'hub', 70);

    -- 5. Every White assembly with a handle becomes a stocked variant. They are
    --    found by what they hold (the cutout panel plus one handle), not by name.
    n := 0;
    FOR v IN
      SELECT p.id, p.name, h.attributes AS handle
        FROM bom_components p
        JOIN bom_edges ep ON ep.parent_id = p.id AND ep.child_id = cut AND ep.effective_to IS NULL AND NOT ep.is_reference
        JOIN bom_edges eh ON eh.parent_id = p.id AND eh.effective_to IS NULL AND NOT eh.is_reference
        JOIN component_variant_members hm ON hm.component_id = eh.child_id AND hm.group_id = handle_family
        JOIN bom_components h ON h.id = eh.child_id
       WHERE p.organization_id = org AND p.type = 'sub_assembly'
         AND p.lifecycle_status NOT IN ('replaced', 'inactive')
    LOOP
      n := n + 1;
      IF v.handle ->> 'handle_type' <> 'cutout' THEN
        -- 2. A knob or a bar goes on the flat door. Close first, insert second.
        FOR e IN SELECT * FROM bom_edges WHERE parent_id = v.id AND child_id = cut AND effective_to IS NULL FOR UPDATE LOOP
          UPDATE bom_edges SET effective_to = current_date WHERE id = e.id;
          INSERT INTO bom_edges (organization_id, parent_id, child_id, quantity, reference_designator,
                                 variant_condition, sort_order, fitting_stage, is_reference, effective_from)
          VALUES (org, e.parent_id, flat, e.quantity, e.reference_designator,
                  e.variant_condition, e.sort_order, e.fitting_stage, e.is_reference, current_date);
        END LOOP;
      END IF;
      UPDATE bom_components
         SET variant_of_id = gen,
             attributes = jsonb_build_object(
               'panel_colour', 'white',
               'door_type', CASE WHEN v.handle ->> 'handle_type' = 'cutout' THEN 'cutout' ELSE 'flat' END,
               'handle_type', v.handle ->> 'handle_type',
               'handle_colour', v.handle ->> 'handle_colour')
       WHERE id = v.id;
    END LOOP;
    IF n <> 6 THEN RAISE EXCEPTION '0086: % has % White assemblies with a handle, expected 6', w.cut_pn, n; END IF;

    -- 6. Base mappings, one per door base; the exact ones are deactivated.
    PERFORM pg_temp.p86_base(org, 'door', w.bases, gen);
  END LOOP;

  -- Drawer sets -------------------------------------------------------------
  -- 0. The L set with the silver grip holds two boxes, like the other sets (Matte).
  n := 0;
  FOR e IN SELECT * FROM bom_edges
            WHERE parent_id = pg_temp.p86_id(org, 'RR-202611-WQBACXK2')
              AND child_id = pg_temp.p86_id(org, 'RR-202609-AA8MEN62')
              AND effective_to IS NULL AND NOT is_reference FOR UPDATE LOOP
    n := n + 1;
    IF e.quantity <> 2 THEN
      UPDATE bom_edges SET effective_to = current_date WHERE id = e.id;
      INSERT INTO bom_edges (organization_id, parent_id, child_id, quantity, reference_designator,
                             variant_condition, sort_order, fitting_stage, is_reference, effective_from)
      VALUES (org, e.parent_id, e.child_id, 2, e.reference_designator,
              e.variant_condition, e.sort_order, e.fitting_stage, e.is_reference, current_date);
    END IF;
  END LOOP;
  IF n <> 1 THEN RAISE EXCEPTION '0086: expected one box link in the L silver drawer set, found %', n; END IF;

  FOR d IN SELECT * FROM (VALUES
      ('L', 'RR-202609-RRZ24MBJ', 'RR-202609-AA8MEN62', 'RR-202610-X7G6CRRK', 'RR-202610-NNNL9KBB', 6, 'drawer_set_l'),
      ('M', 'RR-202609-JKEDBREJ', 'RR-202609-VH6TG56K', 'RR-202610-CZSAUYAV', 'RR-202610-K4XJYAG5', 12, 'drawer_set_m')
    ) AS t(size, front_pn, box_pn, back_pn, bottom_pn, screws, base)
  LOOP
    front_fam := pg_temp.p86_family(org, d.size || ' Drawer front', ARRAY['panel_colour'],
                                    ARRAY[pg_temp.p86_id(org, d.front_pn)]);
    gen := pg_temp.p86_new(org, d.size || ' COMPLETE Drawer Set', 'sub_assembly', 'assembled', '{}'::jsonb, NULL);
    PERFORM pg_temp.p86_link(org, gen, pg_temp.p86_id(org, d.box_pn), NULL, NULL, 2, NULL, 10);
    PERFORM pg_temp.p86_link(org, gen, NULL, front_fam, '{"panel_colour": {"key": "color"}}'::jsonb, 2, 'hub', 20);
    PERFORM pg_temp.p86_link(org, gen, NULL, grip_family, '{"grip_colour": {"rule": "grip_from_handle"}}'::jsonb, 2, 'hub', 30);
    PERFORM pg_temp.p86_link(org, gen, pg_temp.p86_id(org, 'RR-202610-S8KGFUUM'), NULL, NULL, d.screws, 'hub', 40);
    PERFORM pg_temp.p86_link(org, gen, pg_temp.p86_id(org, d.bottom_pn), NULL, NULL, 2, 'hub', 50);
    PERFORM pg_temp.p86_link(org, gen, pg_temp.p86_id(org, d.back_pn), NULL, NULL, 2, 'hub', 60);
    PERFORM pg_temp.p86_link(org, gen, pg_temp.p86_id(org, 'RR-202609-2SLQGP7F'), NULL, NULL, 2, 'site', 70);
    PERFORM pg_temp.p86_link(org, gen, pg_temp.p86_id(org, 'RR-202610-KH3D8WQB'), NULL, NULL, 8, 'site', 80);

    n := 0;
    FOR v IN
      SELECT p.id, g.attributes AS grip
        FROM bom_components p
        JOIN bom_edges ef ON ef.parent_id = p.id AND ef.child_id = pg_temp.p86_id(org, d.front_pn) AND ef.effective_to IS NULL AND NOT ef.is_reference
        JOIN bom_edges eg ON eg.parent_id = p.id AND eg.effective_to IS NULL AND NOT eg.is_reference
        JOIN component_variant_members gm ON gm.component_id = eg.child_id AND gm.group_id = grip_family
        JOIN bom_components g ON g.id = eg.child_id
       WHERE p.organization_id = org AND p.type = 'sub_assembly'
         AND p.lifecycle_status NOT IN ('replaced', 'inactive')
    LOOP
      n := n + 1;
      UPDATE bom_components
         SET variant_of_id = gen,
             attributes = jsonb_build_object('panel_colour', 'white', 'grip_colour', v.grip ->> 'grip_colour')
       WHERE id = v.id;
    END LOOP;
    IF n <> 2 THEN RAISE EXCEPTION '0086: the % drawer has % White sets with a grip, expected 2', d.size, n; END IF;

    PERFORM pg_temp.p86_base(org, 'interior', ARRAY[d.base], gen);
  END LOOP;
END $$;

-- 6. A base mapping per base; every exact key under it must resolve to an
--    assembly that is now a variant of the same generic, or the migration stops.
CREATE OR REPLACE FUNCTION pg_temp.p86_base(org uuid, p_type text, p_bases text[], p_gen uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE b text; m record; rule text; n int;
BEGIN
  FOREACH b IN ARRAY p_bases LOOP
    n := 0; rule := NULL;
    FOR m IN
      SELECT pm.*, c.variant_of_id FROM planner_mappings pm JOIN bom_components c ON c.id = pm.target_component_id
       WHERE pm.organization_id = org AND pm.source_type = p_type AND pm.is_active AND pm.match = 'exact'
         AND pm.source_key ~ ('^' || b || '_(color|handle)_')
       FOR UPDATE OF pm
    LOOP
      IF m.variant_of_id IS DISTINCT FROM p_gen THEN
        RAISE EXCEPTION '0086: % maps to an assembly that is not a variant of the new generic', m.source_key;
      END IF;
      IF rule IS NOT NULL AND rule <> m.quantity_rule || '/' || coalesce(m.fixed_quantity::text, '') THEN
        RAISE EXCEPTION '0086: the keys under % have different quantity rules', b;
      END IF;
      rule := m.quantity_rule || '/' || coalesce(m.fixed_quantity::text, '');
      UPDATE planner_mappings SET is_active = false, deactivated_at = now() WHERE id = m.id;
      n := n + 1;
    END LOOP;
    IF n = 0 THEN RAISE EXCEPTION '0086: no exact keys under %', b; END IF;
    INSERT INTO planner_mappings (organization_id, source_type, source_key, match, target_component_id,
                                  quantity_rule, fixed_quantity, mapping_revision, release_label)
    SELECT org, p_type, b, 'base', p_gen, split_part(rule, '/', 1), nullif(split_part(rule, '/', 2), '')::numeric,
           1, left(format('0086: White onto families (%s exact keys)', n), 160);
  END LOOP;
END $$;

DO $$
DECLARE org uuid;
BEGIN
  FOR org IN SELECT DISTINCT organization_id FROM bom_components WHERE part_number = 'RR-202609-W68GT36Q' LOOP
    PERFORM pg_temp.p86_convert(org);
  END LOOP;
END $$;
