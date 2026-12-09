-- 0107 — Covers, shelves, side panels and modules onto variant groups.
-- ============================================================================
-- Matte 2026-12-09 ("yes. do it."). Doors and drawers follow the wardrobe's
-- colour since 0086 and 0096. Everything else was White only: a storefront key
-- in Chinchilla Grey or Cashmere for a cover, a shelf, a side panel or a module
-- had no mapping and no way to get one.
--
-- What this does, per organisation that has the parts:
--   1. 28 variant groups, one per panel geometry (attribute panel_colour), each
--      with its Snow White article as the only member, joined to the product
--      family VALCYRA Wardrobe. Variants → Create missing then makes the
--      Chinchilla Grey and Cashmere articles; this migration makes no article
--      in a new colour.
--   2. 16 Prepared assemblies (shelves, side panels, LED shelves, fixed back
--      panels, plinths, the BeautyBox fixed shelf) get a generic above them:
--      the same links, with the panel as a variant-group link whose colour
--      comes from the key. The Snow White assembly becomes its stocked variant
--      and keeps its links, its number and every key that points at it.
--   3. The four module kits (S, M, L, BeautyBox) get a generic above them too:
--      the bottom and the BeautyBox panels are variant-group links, the
--      Prepared assemblies inside are the generics of step 2. One kit article
--      per colour (Matte 2026-12-09): the Snow White kit is the generic's kit
--      article and keeps its number, name and links. The resolver (contract
--      v4) answers a module key with the kit article in the key's colour, one
--      pick line, and holds the key while that article does not exist.
--   4. The seven cover panels had no assembly: each gets a structural one
--      holding one variant-group link, so a key has something to point at.
--   5. 17 base mappings replace the 17 exact White ones (cover, cover bottom,
--      shelf, side panel, module, BeautyBox). The LED ramp keys and the
--      removable back panel keys carry no wardrobe colour and stay as they are.
--
-- Every White key resolves to the same pick lines as before. Nothing is deleted
-- and no existing link is changed: the generics are new rows. docs/PLANNER_MAPPINGS.md "Panels onto variant groups".

CREATE TEMP TABLE p107_parts (pn text PRIMARY KEY, grp text NOT NULL, code text NOT NULL, sort int NOT NULL) ON COMMIT DROP;
INSERT INTO p107_parts VALUES
  ('RR-202609-ZVNBVUMX', 'S Shelf',                 's_shelf',                 10),
  ('RR-202609-3T39YDLW', 'M Shelf',                 'm_shelf',                 20),
  ('RR-202609-7WSSCV56', 'L Shelf',                 'l_shelf',                 30),
  ('RR-202609-G26N4P8A', 'Left Side Panel',         'left_side_panel',         40),
  ('RR-202609-53YLCR7D', 'Middle Side Panel',       'middle_side_panel',       50),
  ('RR-202609-BC3QZGRD', 'Right Side Panel',        'right_side_panel',        60),
  ('RR-202609-W5TK6ZGW', 'S Bottom',                's_bottom',                70),
  ('RR-202609-RY2CD364', 'M Bottom',                'm_bottom',                80),
  ('RR-202609-SKLRVYC5', 'L Bottom',                'l_bottom',                90),
  ('RR-202609-NR298GGY', 'S LED Shelf',             's_led_shelf',            100),
  ('RR-202609-LBG8Z7DY', 'M LED Shelf',             'm_led_shelf',            110),
  ('RR-202609-5TFEW7WH', 'L LED Shelf',             'l_led_shelf',            120),
  ('RR-202609-7UCQ55KY', 'S Fixed Back Panel',      's_fixed_back_panel',     130),
  ('RR-202609-L325ZQQF', 'M Fixed Back Panel',      'm_fixed_back_panel',     140),
  ('RR-202609-2XJV8PJK', 'L Fixed Back Panel',      'l_fixed_back_panel',     150),
  ('RR-202609-8VDLC4KG', 'S Plinth',                's_plinth',               160),
  ('RR-202609-QVFJ5PSJ', 'M Plinth',                'm_plinth',               170),
  ('RR-202609-AJPDGV6Q', 'L Plinth',                'l_plinth',               180),
  ('RR-202609-8QADT64A', 'L Fixed Shelf',           'l_fixed_shelf',          190),
  ('RR-202609-6YUHT58W', 'BB Narrow Shelf',         'bb_narrow_shelf',        200),
  ('RR-202609-34T7CJKW', 'BB Universal Plinths',    'bb_universal_plinths',   210),
  ('RR-202611-4AMNSK4J', 'Cover Panel Top',         'cover_panel_top',        220),
  ('RR-202611-2SWTQFSA', 'Cover Panel Bottom',      'cover_panel_bottom',     230),
  ('RR-202611-KTT4NN8V', 'Cover Panel Left',        'cover_panel_left',       240),
  ('RR-202611-ALEL3CHR', 'Cover Panel Right',       'cover_panel_right',      250),
  ('RR-202611-CU5DRAXK', 'Cover Panel Depth Left',  'cover_panel_depth_left', 260),
  ('RR-202611-KAX3RJ3A', 'Cover Panel Depth Right', 'cover_panel_depth_right',270),
  ('RR-202611-8C25W94Z', 'Cover Bottom',            'cover_bottom',           280);

-- The Prepared assemblies that get a generic above them, and the key base (if
-- any) that moves to that generic.
CREATE TEMP TABLE p107_asm (pn text PRIMARY KEY, source_type text, base text) ON COMMIT DROP;
INSERT INTO p107_asm VALUES
  ('RR-202609-JYH8L6TW', 'interior',   'shelf_s'),
  ('RR-202609-PGNBPUK6', 'interior',   'shelf_m'),
  ('RR-202609-NUVAFFRR', 'interior',   'shelf_l'),
  ('RR-202609-DEFPG54X', 'side_panel', 'side_left'),
  ('RR-202609-7C4GCN8M', 'side_panel', 'side_middle'),
  ('RR-202609-WWQTVTEA', 'side_panel', 'side_right'),
  ('RR-202609-UJ884EKT', NULL, NULL),
  ('RR-202609-KYELQLWH', NULL, NULL),
  ('RR-202609-4457HA2M', NULL, NULL),
  ('RR-202610-VPD4JKD5', NULL, NULL),
  ('RR-202610-VQFKYK33', NULL, NULL),
  ('RR-202610-AB529UAL', NULL, NULL),
  ('RR-202610-QQ8C7FEW', NULL, NULL),
  ('RR-202610-XEYYF2G6', NULL, NULL),
  ('RR-202610-GDNNHNLL', NULL, NULL),
  ('RR-202610-S56RUF52', NULL, NULL);

CREATE TEMP TABLE p107_kits (pn text PRIMARY KEY, source_type text NOT NULL, base text NOT NULL) ON COMMIT DROP;
INSERT INTO p107_kits VALUES
  ('RR-202609-EJD62TB7', 'module',   'module_s'),
  ('RR-202609-5B9QQWZC', 'module',   'module_m'),
  ('RR-202609-UJZSAXEK', 'module',   'module_l'),
  ('RR-202609-4NYASM93', 'interior', 'beautybox');

-- The cover panels: a key pointed straight at the part.
CREATE TEMP TABLE p107_covers (pn text PRIMARY KEY, source_type text NOT NULL, base text NOT NULL) ON COMMIT DROP;
INSERT INTO p107_covers VALUES
  ('RR-202611-4AMNSK4J', 'cover',    'cover_top'),
  ('RR-202611-2SWTQFSA', 'cover',    'cover_bottom'),
  ('RR-202611-KTT4NN8V', 'cover',    'cover_side_left'),
  ('RR-202611-ALEL3CHR', 'cover',    'cover_side_right'),
  ('RR-202611-CU5DRAXK', 'cover',    'cover_depth_left'),
  ('RR-202611-KAX3RJ3A', 'cover',    'cover_depth_right'),
  ('RR-202611-8C25W94Z', 'interior', 'cover_bottom');

CREATE OR REPLACE FUNCTION pg_temp.p107_part_number() RETURNS text LANGUAGE plpgsql AS $$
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

-- The exact White key under a base moves to a base mapping on p_target.
CREATE OR REPLACE FUNCTION pg_temp.p107_remap(p_org uuid, p_type text, p_base text, p_old uuid, p_target uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE m record; n int := 0; rule text;
BEGIN
  FOR m IN SELECT * FROM planner_mappings pm
            WHERE pm.organization_id = p_org AND pm.source_type = p_type AND pm.is_active AND pm.match = 'exact'
              AND pm.source_key ~ ('^' || p_base || '_color_')
            FOR UPDATE
  LOOP
    IF m.target_component_id <> p_old THEN
      RAISE EXCEPTION '0107: %:% maps to another article than the one read', p_type, m.source_key;
    END IF;
    rule := m.quantity_rule || '/' || coalesce(m.fixed_quantity::text, '');
    UPDATE planner_mappings SET is_active = false, deactivated_at = now() WHERE id = m.id;
    n := n + 1;
  END LOOP;
  IF n <> 1 THEN RAISE EXCEPTION '0107: %:% has % exact keys, expected the White one', p_type, p_base, n; END IF;
  INSERT INTO planner_mappings (organization_id, source_type, source_key, match, target_component_id,
                                quantity_rule, fixed_quantity, mapping_revision, release_label)
  VALUES (p_org, p_type, p_base, 'base', p_target, split_part(rule, '/', 1), nullif(split_part(rule, '/', 2), '')::numeric,
          1, '0107: panels onto variant groups');
END $$;

DO $$
DECLARE
  org      uuid;
  fam      uuid;
  bad      text;
  n        int;
  p        record;
  a        record;
  e        record;
  new_grp  uuid;
  gen      uuid;
  slot     jsonb := '{"panel_colour": {"key": "color"}}'::jsonb;
BEGIN
  -- The data moves here are the release of new names and links, not edits by hand.
  PERFORM set_config('app.name_lock', 'off', true);
  PERFORM set_config('app.variant_sync', 'off', true);

  FOR org IN SELECT DISTINCT organization_id FROM bom_components WHERE part_number = 'RR-202609-ZVNBVUMX' LOOP
    -- ── Preconditions: the data is as it was read on 2026-12-09 ────────────
    SELECT id INTO fam FROM product_families WHERE organization_id = org AND code = 'wardrobe' AND status <> 'retired';
    IF fam IS NULL THEN RAISE EXCEPTION '0107: the product family wardrobe is missing (0088 first)'; END IF;
    IF NOT EXISTS (SELECT 1 FROM variant_attribute_values v JOIN variant_attributes x ON x.id = v.attribute_id
                    WHERE x.organization_id = org AND x.key = 'panel_colour' AND v.value = 'white' AND v.retired_at IS NULL) THEN
      RAISE EXCEPTION '0107: panel_colour white is not in the attribute register';
    END IF;

    CREATE TEMP TABLE p107_part ON COMMIT DROP AS
      SELECT t.pn, t.grp, t.code, t.sort, c.id, c.part_type_id, c.category_id, NULL::uuid AS group_id
        FROM p107_parts t LEFT JOIN bom_components c ON c.organization_id = org AND c.part_number = t.pn;
    SELECT string_agg(pn, ', ') INTO bad FROM p107_part WHERE id IS NULL;
    IF bad IS NOT NULL THEN RAISE EXCEPTION '0107: missing parts: %', bad; END IF;
    SELECT string_agg(c.part_number, ', ') INTO bad FROM p107_part t JOIN bom_components c ON c.id = t.id
     WHERE c.lifecycle_status IN ('inactive', 'replaced') OR c.attributes IS DISTINCT FROM '{"panel_colour": "white"}'::jsonb
        OR EXISTS (SELECT 1 FROM component_variant_members m WHERE m.component_id = c.id);
    IF bad IS NOT NULL THEN RAISE EXCEPTION '0107: these parts changed since they were read: %', bad; END IF;
    SELECT string_agg(t.code, ', ') INTO bad FROM p107_part t
      JOIN component_variant_groups g ON g.organization_id = org AND (g.code = t.code OR g.name = t.grp);
    IF bad IS NOT NULL THEN RAISE EXCEPTION '0107: variant groups already exist: %', bad; END IF;

    CREATE TEMP TABLE p107_a ON COMMIT DROP AS
      SELECT t.pn, t.source_type, t.base, c.id, c.name, NULL::uuid AS generic_id
        FROM p107_asm t LEFT JOIN bom_components c ON c.organization_id = org AND c.part_number = t.pn;
    CREATE TEMP TABLE p107_k ON COMMIT DROP AS
      SELECT t.pn, t.source_type, t.base, c.id, c.name, NULL::uuid AS generic_id
        FROM p107_kits t LEFT JOIN bom_components c ON c.organization_id = org AND c.part_number = t.pn;
    SELECT string_agg(pn, ', ') INTO bad FROM (SELECT pn, id FROM p107_a UNION ALL SELECT pn, id FROM p107_k) x WHERE id IS NULL;
    IF bad IS NOT NULL THEN RAISE EXCEPTION '0107: missing assemblies: %', bad; END IF;
    SELECT string_agg(c.part_number, ', ') INTO bad FROM bom_components c
     WHERE c.id IN (SELECT id FROM p107_a UNION ALL SELECT id FROM p107_k)
       AND (c.lifecycle_status <> 'active' OR c.variant_of_id IS NOT NULL OR c.attributes <> '{}'::jsonb
            OR c.name NOT LIKE '% - Snow White'
            OR EXISTS (SELECT 1 FROM bom_edges x WHERE x.parent_id = c.id AND x.effective_to IS NULL AND x.child_group_id IS NOT NULL));
    IF bad IS NOT NULL THEN RAISE EXCEPTION '0107: these assemblies changed since they were read: %', bad; END IF;
    SELECT string_agg(c.part_number, ', ') INTO bad FROM bom_components c
     WHERE (c.id IN (SELECT id FROM p107_a) AND c.type <> 'sub_assembly')
        OR (c.id IN (SELECT id FROM p107_k) AND c.type <> 'phantom_assembly');
    IF bad IS NOT NULL THEN RAISE EXCEPTION '0107: these assemblies changed type: %', bad; END IF;
    -- Nothing else holds one of the parts or one of the assemblies.
    SELECT string_agg(DISTINCT h.part_number, ', ') INTO bad FROM bom_edges x JOIN bom_components h ON h.id = x.parent_id
     WHERE x.organization_id = org AND x.effective_to IS NULL
       AND (x.child_id IN (SELECT id FROM p107_part) OR x.child_id IN (SELECT id FROM p107_a))
       AND x.parent_id NOT IN (SELECT id FROM p107_a UNION ALL SELECT id FROM p107_k);
    IF bad IS NOT NULL THEN RAISE EXCEPTION '0107: these also hold a part or an assembly moved here: %', bad; END IF;
    SELECT string_agg(t.pn, ', ') INTO bad FROM p107_covers t JOIN p107_part c ON c.pn = t.pn
     WHERE EXISTS (SELECT 1 FROM bom_edges x WHERE x.child_id = c.id AND x.effective_to IS NULL);
    IF bad IS NOT NULL THEN RAISE EXCEPTION '0107: a cover panel is held by an assembly: %', bad; END IF;

    -- ── 1. One variant group per geometry, in the wardrobe family ──────────
    FOR p IN SELECT * FROM p107_part ORDER BY sort LOOP
      INSERT INTO component_variant_groups (organization_id, name, code, variant_attribute, attributes, column_attribute,
                                            part_type_id, notes)
      VALUES (org, p.grp, p.code, 'panel_colour', ARRAY['panel_colour'], 'panel_colour', p.part_type_id,
              '0107 panels onto variant groups')
      RETURNING id INTO new_grp;
      INSERT INTO component_variant_members (organization_id, group_id, component_id, variant_value, sort_order)
      VALUES (org, new_grp, p.id, '', 10);   -- the trigger writes the code
      INSERT INTO product_family_groups (organization_id, family_id, group_id, sort_order)
      VALUES (org, fam, new_grp, 1000 + p.sort);
      UPDATE p107_part SET group_id = new_grp WHERE id = p.id;
    END LOOP;

    -- ── 2. A generic above each Prepared assembly; White is its stocked variant
    FOR a IN SELECT t.pn, c.* FROM p107_a t JOIN bom_components c ON c.id = t.id ORDER BY t.pn LOOP
      INSERT INTO bom_components (organization_id, part_number, name, description, type, make_or_buy, unit_of_measure,
                                  lifecycle_status, category_id, part_type_id, attributes, main_component_id,
                                  name_series_id, name_size_id, name_position_id, name_type_id, name_variant,
                                  module_depth_mm, module_height_mm, notes)
      VALUES (org, pg_temp.p107_part_number(), regexp_replace(a.name, ' - Snow White$', ''), a.description, a.type,
              a.make_or_buy, a.unit_of_measure, 'active', a.category_id, a.part_type_id, '{}'::jsonb, a.main_component_id,
              a.name_series_id, a.name_size_id, a.name_position_id, a.name_type_id, a.name_variant,
              a.module_depth_mm, a.module_height_mm, '0107 panels onto variant groups (2026-12-09)')
      RETURNING id INTO gen;
      INSERT INTO bom_component_versions (organization_id, component_id, revision, spec_summary, is_current)
      VALUES (org, gen, 'A', 'Initial revision', true);
      n := 0;
      FOR e IN SELECT x.*, t.group_id FROM bom_edges x LEFT JOIN p107_part t ON t.id = x.child_id
                WHERE x.parent_id = a.id AND x.effective_to IS NULL ORDER BY x.sort_order, x.id LOOP
        IF e.child_id IS NULL OR e.variant_condition IS NOT NULL THEN
          RAISE EXCEPTION '0107: % holds a link this migration does not copy', a.part_number;
        END IF;
        INSERT INTO bom_edges (organization_id, parent_id, child_id, child_group_id, slot_sources, quantity,
                               fitting_stage, sort_order, is_reference, reference_designator)
        VALUES (org, gen,
                CASE WHEN e.group_id IS NULL THEN e.child_id END, e.group_id,
                CASE WHEN e.group_id IS NULL THEN NULL ELSE slot END,
                e.quantity, e.fitting_stage, e.sort_order, e.is_reference, e.reference_designator);
        IF e.group_id IS NOT NULL THEN n := n + 1; END IF;
      END LOOP;
      IF n <> 1 THEN RAISE EXCEPTION '0107: % holds % of the panels, expected one', a.part_number, n; END IF;
      UPDATE bom_components SET variant_of_id = gen, attributes = '{"panel_colour": "white"}'::jsonb WHERE id = a.id;
      UPDATE p107_a SET generic_id = gen WHERE id = a.id;
    END LOOP;

    -- ── 3. A generic above each kit; the White kit is its kit article ──────
    -- One kit article per colour (Matte 2026-12-09): a module is one pick line.
    FOR a IN SELECT t.pn, c.* FROM p107_k t JOIN bom_components c ON c.id = t.id ORDER BY t.pn LOOP
      INSERT INTO bom_components (organization_id, part_number, name, description, type, make_or_buy, unit_of_measure,
                                  lifecycle_status, category_id, part_type_id, attributes, notes)
      VALUES (org, pg_temp.p107_part_number(), regexp_replace(a.name, ' - Snow White$', ''), a.description, a.type,
              a.make_or_buy, a.unit_of_measure, 'active', a.category_id, a.part_type_id, '{}'::jsonb,
              '0107 panels onto variant groups (2026-12-09)')
      RETURNING id INTO gen;
      INSERT INTO bom_component_versions (organization_id, component_id, revision, spec_summary, is_current)
      VALUES (org, gen, 'A', 'Initial revision', true);
      n := 0;
      FOR e IN SELECT x.*, t.group_id, s.generic_id FROM bom_edges x
                 LEFT JOIN p107_part t ON t.id = x.child_id
                 LEFT JOIN p107_a s ON s.id = x.child_id
                WHERE x.parent_id = a.id AND x.effective_to IS NULL ORDER BY x.sort_order, x.id LOOP
        IF e.child_id IS NULL OR e.variant_condition IS NOT NULL THEN
          RAISE EXCEPTION '0107: % holds a link this migration does not copy', a.part_number;
        END IF;
        INSERT INTO bom_edges (organization_id, parent_id, child_id, child_group_id, slot_sources, quantity,
                               fitting_stage, sort_order, is_reference, reference_designator)
        VALUES (org, gen,
                CASE WHEN e.group_id IS NULL THEN coalesce(e.generic_id, e.child_id) END, e.group_id,
                CASE WHEN e.group_id IS NULL THEN NULL ELSE slot END,
                e.quantity, e.fitting_stage, e.sort_order, e.is_reference, e.reference_designator);
        IF e.group_id IS NOT NULL OR e.generic_id IS NOT NULL THEN n := n + 1; END IF;
      END LOOP;
      IF n < 3 THEN RAISE EXCEPTION '0107: the kit % holds % of the links to move, expected at least 3', a.part_number, n; END IF;
      IF NOT EXISTS (SELECT 1 FROM bom_edges x WHERE x.parent_id = gen AND x.child_group_id IS NOT NULL) THEN
        RAISE EXCEPTION '0107: the kit % holds no panel of its own, so its colour could not be read from the key', a.part_number;
      END IF;
      UPDATE bom_components SET variant_of_id = gen, attributes = '{"panel_colour": "white"}'::jsonb WHERE id = a.id;
      UPDATE p107_k SET generic_id = gen WHERE id = a.id;
    END LOOP;

    -- ── 4. A structural assembly for each cover panel, and its key ─────────
    -- An assembly, not a Kit: a Kit that holds a variant group is answered with a kit
    -- article (step 3), and a cover's article is the panel itself.
    FOR a IN SELECT t.source_type, t.base, c.* FROM p107_covers t JOIN p107_part c ON c.pn = t.pn ORDER BY c.sort LOOP
      INSERT INTO bom_components (organization_id, part_number, name, type, make_or_buy, unit_of_measure,
                                  lifecycle_status, category_id, part_type_id, attributes, notes)
      VALUES (org, pg_temp.p107_part_number(), a.grp, 'sub_assembly', 'assembled', 'ea', 'active', a.category_id,
              a.part_type_id, '{}'::jsonb, '0107 panels onto variant groups (2026-12-09)')
      RETURNING id INTO gen;
      INSERT INTO bom_component_versions (organization_id, component_id, revision, spec_summary, is_current)
      VALUES (org, gen, 'A', 'Initial revision', true);
      INSERT INTO bom_edges (organization_id, parent_id, child_id, child_group_id, slot_sources, quantity, sort_order)
      VALUES (org, gen, NULL, a.group_id, slot, 1, 10);
      PERFORM pg_temp.p107_remap(org, a.source_type, a.base, a.id, gen);
    END LOOP;

    -- ── 5. The other keys: shelves, side panels and modules to their generic
    FOR a IN SELECT * FROM p107_a WHERE base IS NOT NULL ORDER BY pn LOOP
      PERFORM pg_temp.p107_remap(org, a.source_type, a.base, a.id, a.generic_id);
    END LOOP;
    FOR a IN SELECT * FROM p107_k ORDER BY pn LOOP
      PERFORM pg_temp.p107_remap(org, a.source_type, a.base, a.id, a.generic_id);
    END LOOP;

    -- ── Postconditions ─────────────────────────────────────────────────────
    SELECT count(*) INTO n FROM component_variant_groups g JOIN p107_part t ON t.group_id = g.id
      JOIN component_variant_members m ON m.group_id = g.id AND m.component_id = t.id
      JOIN product_family_groups fg ON fg.group_id = g.id AND fg.family_id = fam;
    IF n <> 28 THEN RAISE EXCEPTION '0107: % variant groups with their White member in the family, expected 28', n; END IF;
    SELECT count(*) INTO n FROM bom_components c
      JOIN (SELECT id, generic_id FROM p107_a UNION ALL SELECT id, generic_id FROM p107_k) t ON t.id = c.id
     WHERE c.variant_of_id = t.generic_id AND c.attributes = '{"panel_colour": "white"}'::jsonb;
    IF n <> 20 THEN RAISE EXCEPTION '0107: % White variants, expected 20', n; END IF;
    -- Each generic holds what its White variant holds, the panel through its group.
    SELECT string_agg(t.pn, ', ') INTO bad FROM p107_a t
     WHERE (SELECT count(*) FROM bom_edges x WHERE x.parent_id = t.id AND x.effective_to IS NULL)
        <> (SELECT count(*) FROM bom_edges x WHERE x.parent_id = t.generic_id AND x.effective_to IS NULL)
        OR (SELECT count(*) FROM bom_edges x WHERE x.parent_id = t.generic_id AND x.effective_to IS NULL AND x.child_group_id IS NOT NULL) <> 1;
    IF bad IS NOT NULL THEN RAISE EXCEPTION '0107: a generic does not match its White variant: %', bad; END IF;
    -- A generic kit holds no White article; the White kit holds what it held.
    SELECT count(*) INTO n FROM bom_edges x
     WHERE x.parent_id IN (SELECT generic_id FROM p107_k) AND x.effective_to IS NULL
       AND (x.child_id IN (SELECT id FROM p107_part) OR x.child_id IN (SELECT id FROM p107_a));
    IF n <> 0 THEN RAISE EXCEPTION '0107: % generic kit links point at a White article', n; END IF;
    SELECT string_agg(t.pn, ', ') INTO bad FROM p107_k t
     WHERE (SELECT count(*) FROM bom_edges x WHERE x.parent_id = t.id AND x.effective_to IS NULL)
        <> (SELECT count(*) FROM bom_edges x WHERE x.parent_id = t.generic_id AND x.effective_to IS NULL);
    IF bad IS NOT NULL THEN RAISE EXCEPTION '0107: a generic kit does not match its White kit: %', bad; END IF;
    SELECT count(*) INTO n FROM planner_mappings pm
     WHERE pm.organization_id = org AND pm.is_active AND pm.match = 'base' AND pm.release_label = '0107: panels onto variant groups';
    IF n <> 17 THEN RAISE EXCEPTION '0107: % base mappings, expected 17', n; END IF;

    DROP TABLE p107_part; DROP TABLE p107_a; DROP TABLE p107_k;
  END LOOP;
END $$;
