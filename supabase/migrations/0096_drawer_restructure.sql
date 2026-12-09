-- 0096 — Drawers follow the door pattern: a stocked box and a stocked front.
-- ============================================================================
-- Decided by Matte 2026-12-09 07:54 UTC (rename sheet "Apply as recommended",
-- https://claude.ai/artifact/UFXrYyKyKmCQgeVMWPKHnw), after his notes of Dec 8:
--   "Drawers follow the door pattern: stocked drawer box + stocked front-with-
--   handle, combined at the hub before delivery." Back and bottom are white
--   today but will come in 3 colours, so they are variant groups from the start.
--   Hettich prices are EUR ex VAT, not landed. "L/R runner, 1 profile set,
--   1 x front fastener set (2 pcs)." Runners are mounted on the installation
--   panels on site, 3 EURO screws per runner; 6 panhead screws hold the bottom;
--   "4 runners per 2 installation panel (universal fit both L/R)".
--
-- Runs after 0095 (the resolver in that release skips retired stocked variants,
-- and the old drawer set variants are retired here).
--
-- Per size (L, M):
--   Prepared L Drawer Box            generic: side profile set, bottom (group),
--                                    back (group), 6 panhead screws, all at the hub
--   Prepared L Drawer Box - Snow White         its stocked variant
--   Prepared L Cutout Drawer Front   generic: front (group, the key's colour),
--                                    grip (group: cutout, colour by grip_from_handle),
--                                    Hospa screws, front fastener set, all at the hub
--   ... - Snow White - Silver / White Cutout Handle   its two stocked variants
--   Prepared L Drawer Set            the key's target (unchanged id): 2 boxes and
--                                    2 fronts (combined at the hub), and on site the
--                                    two runner panels and 8 panel fixing screws
-- Shared by both sizes: Prepared Left / Right Drawer Runner Panel (the universal
-- installation panel, 2 runners and 6 EURO screws, mounted on site).
--
-- The drawer grip group varies by handle_type and handle_colour from now on (was
-- grip_colour), so a front variant reads "... - Silver Cutout Handle" like the
-- doors. The grips get handle_type cutout. The rule grip_from_handle is unchanged.
--
-- Retired (0083 closes the links they hold): the four "COMPLETE Drawer Set"
-- variants, the two "Prepared Drawer Set Excluding Front" assemblies and the two
-- purchased "Drawer Set ex Front" parts they held.
--
-- ASSUMED, not from Matte: the Hospa screws per front are half the old set's
-- (L 3, M 6); the box's bottom and back are fixed Snow White (a slot set to the
-- key's colour when they come in more colours); the box and front links on the
-- set have no stage, so the set is never a single pick article.

CREATE OR REPLACE FUNCTION pg_temp.p96_part_number() RETURNS text LANGUAGE plpgsql AS $$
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

CREATE OR REPLACE FUNCTION pg_temp.p96_id(p_org uuid, p_pn text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE r uuid;
BEGIN
  SELECT id INTO r FROM bom_components WHERE organization_id = p_org AND part_number = p_pn;
  IF r IS NULL THEN RAISE EXCEPTION '0096: % is missing', p_pn; END IF;
  RETURN r;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.p96_type(p_org uuid, p_key text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE r uuid;
BEGIN
  SELECT id INTO r FROM part_types WHERE organization_id = p_org AND key = p_key AND retired_at IS NULL;
  IF r IS NULL THEN RAISE EXCEPTION '0096: part type % is missing', p_key; END IF;
  RETURN r;
END $$;

-- A new component with revision A. The insert trigger writes its history row.
CREATE OR REPLACE FUNCTION pg_temp.p96_new(p_org uuid, p_name text, p_type text, p_make text, p_attrs jsonb,
                                           p_category uuid, p_part_type text, p_main uuid, p_variant_of uuid)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE r uuid;
BEGIN
  INSERT INTO bom_components (organization_id, part_number, name, type, make_or_buy, unit_of_measure,
                              lifecycle_status, category_id, part_type_id, attributes, main_component_id,
                              variant_of_id, notes)
  VALUES (p_org, pg_temp.p96_part_number(), p_name, p_type, p_make, 'ea', 'active', p_category,
          CASE WHEN p_part_type IS NULL THEN NULL ELSE pg_temp.p96_type(p_org, p_part_type) END,
          p_attrs, p_main, p_variant_of, '0096 drawer restructure (2026-12-09)')
  RETURNING id INTO r;
  INSERT INTO bom_component_versions (organization_id, component_id, revision, spec_summary, is_current)
  VALUES (p_org, r, 'A', 'Initial revision', true);
  RETURN r;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.p96_group(p_org uuid, p_name text, p_code text, p_attrs text[], p_column text,
                                             p_part_type text, p_members uuid[])
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE g uuid; m uuid; i int := 0;
BEGIN
  INSERT INTO component_variant_groups (organization_id, name, code, variant_attribute, attributes, column_attribute,
                                        part_type_id, notes)
  VALUES (p_org, p_name, p_code, array_to_string(p_attrs, ', '), p_attrs, p_column,
          pg_temp.p96_type(p_org, p_part_type), '0096 drawer restructure')
  RETURNING id INTO g;
  FOREACH m IN ARRAY p_members LOOP
    i := i + 1;
    INSERT INTO component_variant_members (organization_id, group_id, component_id, variant_value, sort_order)
    VALUES (p_org, g, m, '', i * 10);   -- the trigger writes the code
  END LOOP;
  RETURN g;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.p96_link(p_org uuid, p_parent uuid, p_child uuid, p_group uuid, p_sources jsonb,
                                            p_qty numeric, p_stage text, p_sort int)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO bom_edges (organization_id, parent_id, child_id, child_group_id, slot_sources, quantity, fitting_stage, sort_order)
  VALUES (p_org, p_parent, p_child, p_group, p_sources, p_qty, p_stage, p_sort)
$$;

-- A purchased Hettich part with its OEM number, alternative number and cost.
CREATE OR REPLACE FUNCTION pg_temp.p96_hettich(p_org uuid, p_name text, p_oem text, p_alt text, p_eur numeric, p_category uuid)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE r uuid;
BEGIN
  r := pg_temp.p96_new(p_org, p_name, 'part', 'purchased', '{}'::jsonb, p_category, NULL, NULL, NULL);
  INSERT INTO component_metadata (organization_id, component_id, manufacturer_name, manufacturer_part_number, custom_specs)
  VALUES (p_org, r, 'Hettich', p_oem,
          CASE WHEN p_alt IS NULL THEN NULL ELSE jsonb_build_object('alternative_order_no', p_alt) END);
  INSERT INTO component_costs (organization_id, component_id, unit_cost, unit_currency, kind, supplier_name, quoted_on, source_note)
  VALUES (p_org, r, p_eur, 'EUR', 'actual', 'Hettich', current_date, 'Hettich price from Matte 2026-12-09: EUR ex VAT, not landed');
  RETURN r;
END $$;

-- Close every open link a component holds.
CREATE OR REPLACE FUNCTION pg_temp.p96_close(p_parent uuid) RETURNS void LANGUAGE sql AS $$
  UPDATE bom_edges SET effective_to = current_date WHERE parent_id = p_parent AND effective_to IS NULL
$$;

DO $$
DECLARE
  org uuid;
  ser uuid;
  cutout uuid;
  grips uuid[];
  grip_group uuid;
  cat_drawer uuid;
  cat_screw uuid;
  profile uuid; runner_l uuid; runner_r uuid; fastener uuid;
  panel_l uuid; panel_r uuid;
  d record;
  front uuid; bottom uuid; back uuid; set_gen uuid;
  bottom_group uuid; back_group uuid; front_group uuid;
  box_gen uuid; box_var uuid; front_gen uuid; v uuid; colour text;
  hospa_qty numeric; kh_qty numeric;
  retire uuid[];
  bad text;
  n int;
BEGIN
  FOR org IN SELECT DISTINCT organization_id FROM bom_components WHERE part_number = 'RR-202612-CJXFH7ME' LOOP
    SELECT id INTO ser FROM naming_series WHERE organization_id = org AND is_default;
    IF ser IS NULL THEN RAISE EXCEPTION '0096: the default naming series is missing (0093 first)'; END IF;
    SELECT id INTO cutout FROM naming_terms WHERE organization_id = org AND kind = 'type' AND label = 'Cutout';
    IF cutout IS NULL THEN RAISE EXCEPTION '0096: the naming term Cutout is missing'; END IF;
    IF NOT EXISTS (SELECT 1 FROM variant_attribute_values av JOIN variant_attributes a ON a.id = av.attribute_id
                    WHERE a.organization_id = org AND a.key = 'handle_type' AND av.value = 'cutout') THEN
      RAISE EXCEPTION '0096: handle_type cutout is not in the attribute register';
    END IF;

    -- Preconditions: the drawer BOM is as it was read on 2026-12-09 ------------
    -- The two sets hold exactly their 8 links each.
    SELECT string_agg(p.part_number || ' holds ' || x.n, ', ') INTO bad FROM (
      SELECT parent_id, count(*) n FROM bom_edges WHERE effective_to IS NULL
         AND parent_id IN (pg_temp.p96_id(org, 'RR-202612-CJXFH7ME'), pg_temp.p96_id(org, 'RR-202612-WXE3UQ65'))
       GROUP BY parent_id) x JOIN bom_components p ON p.id = x.parent_id
     WHERE x.n <> 8;
    IF bad IS NOT NULL THEN RAISE EXCEPTION '0096: a drawer set changed since it was read: %', bad; END IF;

    retire := ARRAY[
      pg_temp.p96_id(org, 'RR-202611-WQBACXK2'), pg_temp.p96_id(org, 'RR-202610-Z6ZZ9MF7'),
      pg_temp.p96_id(org, 'RR-202611-CGBW7FFT'), pg_temp.p96_id(org, 'RR-202610-UWEZJQQ2'),
      pg_temp.p96_id(org, 'RR-202609-AA8MEN62'), pg_temp.p96_id(org, 'RR-202609-VH6TG56K'),
      pg_temp.p96_id(org, 'RR-202609-ALVZKBQR'), pg_temp.p96_id(org, 'RR-202609-S6SGGE5W')];

    -- Nothing but the sets and the parts retired here holds what is retired.
    SELECT string_agg(DISTINCT p.part_number, ', ') INTO bad
      FROM bom_edges e JOIN bom_components p ON p.id = e.parent_id
     WHERE e.effective_to IS NULL AND e.child_id = ANY (retire)
       AND NOT (e.parent_id = ANY (retire))
       AND p.part_number NOT IN ('RR-202612-CJXFH7ME', 'RR-202612-WXE3UQ65');
    IF bad IS NOT NULL THEN RAISE EXCEPTION '0096: these also hold a part retired here: %', bad; END IF;

    -- No active key points at what is retired.
    SELECT string_agg(pm.source_key, ', ') INTO bad FROM planner_mappings pm
     WHERE pm.organization_id = org AND pm.is_active AND pm.target_component_id = ANY (retire);
    IF bad IS NOT NULL THEN RAISE EXCEPTION '0096: active keys point at a part retired here: %', bad; END IF;

    -- The grip group varies by grip_colour, and only the two sets link to it.
    grips := ARRAY[pg_temp.p96_id(org, 'RR-202609-8FNSJ533'), pg_temp.p96_id(org, 'RR-202609-252VTB5Z')];
    SELECT id INTO grip_group FROM component_variant_groups WHERE organization_id = org AND code = 'drawer_grip'
       AND attributes = ARRAY['grip_colour'];
    IF grip_group IS NULL THEN RAISE EXCEPTION '0096: the drawer grip group is not as read (code drawer_grip, grip_colour)'; END IF;
    IF (SELECT count(*) FROM component_variant_members WHERE group_id = grip_group) <> 2
       OR (SELECT count(*) FROM component_variant_members WHERE group_id = grip_group AND component_id = ANY (grips)) <> 2 THEN
      RAISE EXCEPTION '0096: the drawer grip group holds other members than the silver and white grips';
    END IF;
    SELECT string_agg(DISTINCT p.part_number, ', ') INTO bad
      FROM bom_edges e JOIN bom_components p ON p.id = e.parent_id
     WHERE e.effective_to IS NULL AND e.child_group_id = grip_group
       AND p.part_number NOT IN ('RR-202612-CJXFH7ME', 'RR-202612-WXE3UQ65');
    IF bad IS NOT NULL THEN RAISE EXCEPTION '0096: these also link to the drawer grip group: %', bad; END IF;

    IF EXISTS (SELECT 1 FROM component_metadata WHERE organization_id = org
                AND manufacturer_part_number IN ('9255307', '9256872', '9256873', '9255838')) THEN
      RAISE EXCEPTION '0096: a Hettich drawer part is already in the register';
    END IF;

    cat_drawer := (SELECT category_id FROM bom_components WHERE id = pg_temp.p96_id(org, 'RR-202609-ALVZKBQR'));
    cat_screw  := (SELECT category_id FROM bom_components WHERE id = pg_temp.p96_id(org, 'RR-202610-VGFA4DAM'));

    -- 1. Part types for the drawer words ----------------------------------------
    INSERT INTO part_types (organization_id, key, name, sheet_family, sort_order, drawn)
    SELECT org, t.key, t.name, 'flat_panel', t.sort_order, t.drawn
      FROM (VALUES ('drawer_front', 'Drawer Front', 80, true), ('drawer_back', 'Drawer Back', 82, true),
                   ('drawer_bottom', 'Drawer Bottom', 84, true), ('drawer_box', 'Drawer Box', 90, false),
                   ('drawer_set', 'Drawer Set', 92, false)) AS t(key, name, sort_order, drawn)
     WHERE NOT EXISTS (SELECT 1 FROM part_types pt WHERE pt.organization_id = org AND pt.key = t.key);

    -- 2. The grip group varies by handle type and colour, like the door handle.
    --    Add the new attributes, switch the group, then drop grip_colour.
    UPDATE bom_components SET attributes = attributes || jsonb_build_object(
             'handle_type', 'cutout', 'handle_colour', attributes ->> 'grip_colour')
     WHERE id = ANY (grips);
    PERFORM pg_temp.p96_close(pg_temp.p96_id(org, 'RR-202612-CJXFH7ME'));   -- closes the grip links too
    PERFORM pg_temp.p96_close(pg_temp.p96_id(org, 'RR-202612-WXE3UQ65'));
    UPDATE component_variant_groups
       SET attributes = ARRAY['handle_type', 'handle_colour'], variant_attribute = 'handle_type, handle_colour',
           column_attribute = 'handle_colour'
     WHERE id = grip_group;
    UPDATE bom_components SET attributes = attributes - 'grip_colour' WHERE id = ANY (grips);

    -- 3. Hettich parts ----------------------------------------------------------
    profile  := pg_temp.p96_hettich(org, 'Drawer Side Profile Set',   '9255307', '9353406', 19.08, cat_drawer);
    runner_l := pg_temp.p96_hettich(org, 'Drawer Runner - Left',      '9256872', '9303780',  9.53, cat_drawer);
    runner_r := pg_temp.p96_hettich(org, 'Drawer Runner - Right',     '9256873', '9303781',  9.53, cat_drawer);
    fastener := pg_temp.p96_hettich(org, 'Drawer Front Fastener Set', '9255838', NULL,       1.36, cat_drawer);

    -- 4. The runner panels, mounted on site; one each per drawer set -----------
    panel_l := pg_temp.p96_new(org, 'Prepared Left Drawer Runner Panel', 'sub_assembly', 'assembled', '{}'::jsonb,
                               cat_drawer, NULL, NULL, NULL);
    panel_r := pg_temp.p96_new(org, 'Prepared Right Drawer Runner Panel', 'sub_assembly', 'assembled', '{}'::jsonb,
                               cat_drawer, NULL, NULL, NULL);
    PERFORM pg_temp.p96_link(org, panel_l, pg_temp.p96_id(org, 'RR-202609-2SLQGP7F'), NULL, NULL, 1, 'site', 10);
    PERFORM pg_temp.p96_link(org, panel_l, runner_l, NULL, NULL, 2, 'site', 20);
    PERFORM pg_temp.p96_link(org, panel_l, pg_temp.p96_id(org, 'RR-202609-9XNJLADJ'), NULL, NULL, 6, 'site', 30);
    PERFORM pg_temp.p96_link(org, panel_r, pg_temp.p96_id(org, 'RR-202609-2SLQGP7F'), NULL, NULL, 1, 'site', 10);
    PERFORM pg_temp.p96_link(org, panel_r, runner_r, NULL, NULL, 2, 'site', 20);
    PERFORM pg_temp.p96_link(org, panel_r, pg_temp.p96_id(org, 'RR-202609-9XNJLADJ'), NULL, NULL, 6, 'site', 30);

    -- 5. Per size ----------------------------------------------------------------
    FOR d IN SELECT * FROM (VALUES
        ('L', 'RR-202612-CJXFH7ME', 'RR-202609-RRZ24MBJ', 'RR-202610-NNNL9KBB', 'RR-202610-X7G6CRRK', 'l_drawer_front'),
        ('M', 'RR-202612-WXE3UQ65', 'RR-202609-JKEDBREJ', 'RR-202610-K4XJYAG5', 'RR-202610-CZSAUYAV', 'm_drawer_front')
      ) AS t(size, set_pn, front_pn, bottom_pn, back_pn, front_code)
    LOOP
      set_gen := pg_temp.p96_id(org, d.set_pn);
      front   := pg_temp.p96_id(org, d.front_pn);
      bottom  := pg_temp.p96_id(org, d.bottom_pn);
      back    := pg_temp.p96_id(org, d.back_pn);
      SELECT id INTO front_group FROM component_variant_groups WHERE organization_id = org AND code = d.front_code;
      IF front_group IS NULL THEN RAISE EXCEPTION '0096: the % drawer front group is missing', d.size; END IF;

      -- The quantities the set held, read from the links just closed.
      SELECT e.quantity INTO hospa_qty FROM bom_edges e WHERE e.parent_id = set_gen AND e.effective_to = current_date
         AND e.child_id = pg_temp.p96_id(org, 'RR-202610-S8KGFUUM') ORDER BY e.id DESC LIMIT 1;
      SELECT e.quantity INTO kh_qty FROM bom_edges e WHERE e.parent_id = set_gen AND e.effective_to = current_date
         AND e.child_id = pg_temp.p96_id(org, 'RR-202610-KH3D8WQB') ORDER BY e.id DESC LIMIT 1;
      IF hospa_qty IS NULL OR kh_qty IS NULL THEN RAISE EXCEPTION '0096: the % set lost its screw links', d.size; END IF;

      -- Names from fields: "L Cutout Drawer Front - Snow White", "L Drawer Bottom - Snow White", ...
      UPDATE bom_components SET name_series_id = ser,
             name_size_id = (SELECT z.id FROM naming_sizes z WHERE z.series_id = ser AND z.label = d.size),
             name_type_id = cutout, part_type_id = pg_temp.p96_type(org, 'drawer_front'),
             name = d.size || ' Cutout Drawer Front - Snow White'
       WHERE id = front;
      UPDATE bom_components SET name_series_id = ser,
             name_size_id = (SELECT z.id FROM naming_sizes z WHERE z.series_id = ser AND z.label = d.size),
             part_type_id = pg_temp.p96_type(org, 'drawer_bottom'), name = d.size || ' Drawer Bottom - Snow White'
       WHERE id = bottom;
      UPDATE bom_components SET name_series_id = ser,
             name_size_id = (SELECT z.id FROM naming_sizes z WHERE z.series_id = ser AND z.label = d.size),
             part_type_id = pg_temp.p96_type(org, 'drawer_back'), name = d.size || ' Drawer Back - Snow White'
       WHERE id = back;
      IF (SELECT count(*) FROM bom_components WHERE id IN (front, bottom, back) AND name_size_id IS NOT NULL) <> 3 THEN
        RAISE EXCEPTION '0096: the naming size % is missing', d.size;
      END IF;

      -- Bottom and back are variant groups, so the next colours slot in.
      bottom_group := pg_temp.p96_group(org, d.size || ' Drawer bottom', lower(d.size) || '_drawer_bottom',
                                        ARRAY['panel_colour'], 'panel_colour', 'drawer_bottom', ARRAY[bottom]);
      back_group   := pg_temp.p96_group(org, d.size || ' Drawer back', lower(d.size) || '_drawer_back',
                                        ARRAY['panel_colour'], 'panel_colour', 'drawer_back', ARRAY[back]);

      -- The box: generic and its Snow White variant.
      box_gen := pg_temp.p96_new(org, 'Prepared ' || d.size || ' Drawer Box', 'sub_assembly', 'assembled', '{}'::jsonb,
                                 cat_drawer, 'drawer_box', bottom, NULL);
      PERFORM pg_temp.p96_link(org, box_gen, profile, NULL, NULL, 1, 'hub', 10);
      PERFORM pg_temp.p96_link(org, box_gen, NULL, bottom_group, '{"panel_colour": {"fixed": "white"}}'::jsonb, 1, 'hub', 20);
      PERFORM pg_temp.p96_link(org, box_gen, NULL, back_group,   '{"panel_colour": {"fixed": "white"}}'::jsonb, 1, 'hub', 30);
      PERFORM pg_temp.p96_link(org, box_gen, pg_temp.p96_id(org, 'RR-202610-VGFA4DAM'), NULL, NULL, 6, 'hub', 40);

      box_var := pg_temp.p96_new(org, 'Prepared ' || d.size || ' Drawer Box - Snow White', 'sub_assembly', 'assembled',
                                 '{"panel_colour": "white"}'::jsonb, cat_drawer, 'drawer_box', bottom, box_gen);
      PERFORM pg_temp.p96_link(org, box_var, profile, NULL, NULL, 1, 'hub', 10);
      PERFORM pg_temp.p96_link(org, box_var, bottom, NULL, NULL, 1, 'hub', 20);
      PERFORM pg_temp.p96_link(org, box_var, back, NULL, NULL, 1, 'hub', 30);
      PERFORM pg_temp.p96_link(org, box_var, pg_temp.p96_id(org, 'RR-202610-VGFA4DAM'), NULL, NULL, 6, 'hub', 40);

      -- The front with its grip: generic and one variant per grip colour.
      front_gen := pg_temp.p96_new(org, 'Prepared ' || d.size || ' Cutout Drawer Front', 'sub_assembly', 'assembled',
                                   '{}'::jsonb, cat_drawer, 'drawer_front', front, NULL);
      PERFORM pg_temp.p96_link(org, front_gen, NULL, front_group, '{"panel_colour": {"key": "color"}}'::jsonb, 1, 'hub', 10);
      PERFORM pg_temp.p96_link(org, front_gen, NULL, grip_group,
        '{"handle_type": {"fixed": "cutout"}, "handle_colour": {"rule": "grip_from_handle"}}'::jsonb, 1, 'hub', 20);
      PERFORM pg_temp.p96_link(org, front_gen, pg_temp.p96_id(org, 'RR-202610-S8KGFUUM'), NULL, NULL, hospa_qty / 2, 'hub', 30);
      PERFORM pg_temp.p96_link(org, front_gen, fastener, NULL, NULL, 1, 'hub', 40);

      FOREACH colour IN ARRAY ARRAY['silver', 'white'] LOOP
        v := pg_temp.p96_new(org, 'Prepared ' || d.size || ' Cutout Drawer Front - Snow White - '
                                  || initcap(colour) || ' Cutout Handle', 'sub_assembly', 'assembled',
                             jsonb_build_object('panel_colour', 'white', 'handle_type', 'cutout', 'handle_colour', colour),
                             cat_drawer, 'drawer_front', front, front_gen);
        PERFORM pg_temp.p96_link(org, v, front, NULL, NULL, 1, 'hub', 10);
        PERFORM pg_temp.p96_link(org, v, (SELECT g FROM unnest(grips) g JOIN bom_components c ON c.id = g
                                           WHERE c.attributes ->> 'handle_colour' = colour), NULL, NULL, 1, 'hub', 20);
        PERFORM pg_temp.p96_link(org, v, pg_temp.p96_id(org, 'RR-202610-S8KGFUUM'), NULL, NULL, hospa_qty / 2, 'hub', 30);
        PERFORM pg_temp.p96_link(org, v, fastener, NULL, NULL, 1, 'hub', 40);
      END LOOP;

      -- The set: what the key points at. Boxes and fronts are stocked and
      -- combined at the hub; their links carry no stage, so the set itself is
      -- never one pick article. The runner panels and their screws go on site.
      UPDATE bom_components SET name = 'Prepared ' || d.size || ' Drawer Set',
             part_type_id = pg_temp.p96_type(org, 'drawer_set'), main_component_id = bottom, category_id = cat_drawer
       WHERE id = set_gen;
      PERFORM pg_temp.p96_link(org, set_gen, box_gen,   NULL, NULL, 2, NULL, 10);
      PERFORM pg_temp.p96_link(org, set_gen, front_gen, NULL, NULL, 2, NULL, 20);
      PERFORM pg_temp.p96_link(org, set_gen, panel_l,   NULL, NULL, 1, 'site', 30);
      PERFORM pg_temp.p96_link(org, set_gen, panel_r,   NULL, NULL, 1, 'site', 40);
      PERFORM pg_temp.p96_link(org, set_gen, pg_temp.p96_id(org, 'RR-202610-KH3D8WQB'), NULL, NULL, kh_qty, 'site', 50);
    END LOOP;

    -- 6. Retire: the old set variants first, then the boxes, then the purchased
    --    sets. 0083 closes the links each holds.
    UPDATE bom_components SET lifecycle_status = 'inactive', replacement_note = '0096: drawers are a stocked box and a stocked front'
     WHERE id = ANY (retire[1:4]);
    UPDATE bom_components SET lifecycle_status = 'inactive', replacement_note = '0096: replaced by Prepared L/M Drawer Box'
     WHERE id = ANY (retire[5:6]);
    UPDATE bom_components SET lifecycle_status = 'inactive', replacement_note = '0096: replaced by the Hettich profile set and runners'
     WHERE id = ANY (retire[7:8]);

    -- Postconditions ------------------------------------------------------------
    SELECT count(*) INTO n FROM bom_edges WHERE effective_to IS NULL AND (child_id = ANY (retire) OR parent_id = ANY (retire));
    IF n <> 0 THEN RAISE EXCEPTION '0096: % open links still touch a retired part', n; END IF;
    SELECT count(*) INTO n FROM bom_edges WHERE effective_to IS NULL
       AND parent_id IN (pg_temp.p96_id(org, 'RR-202612-CJXFH7ME'), pg_temp.p96_id(org, 'RR-202612-WXE3UQ65'));
    IF n <> 10 THEN RAISE EXCEPTION '0096: the two sets hold % open links, expected 10', n; END IF;
    SELECT count(*) INTO n FROM bom_components WHERE organization_id = org AND lifecycle_status = 'active'
       AND variant_of_id IN (SELECT id FROM bom_components WHERE organization_id = org AND name LIKE 'Prepared _ Drawer Box'
                                UNION SELECT id FROM bom_components WHERE organization_id = org AND name LIKE 'Prepared _ Cutout Drawer Front');
    IF n <> 6 THEN RAISE EXCEPTION '0096: % stocked drawer variants, expected 6', n; END IF;
  END LOOP;
END $$;
