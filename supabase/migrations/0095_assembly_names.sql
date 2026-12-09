-- 0095 — Assembly names, step 2: fields filled, names built, a clean sheet for assemblies.
-- ============================================================================
-- Decided by Matte 2026-12-09 ("Apply as recommended" on the Claude Doc
-- "Assembly names, clean sheet", https://claude.ai/artifact/UFXrYyKyKmCQgeVMWPKHnw).
-- Staging Order Operations was wiped first (Dec 8 clean sheet), so no order
-- line holds an old name. docs/BOM_CONSISTENCY.md §10.
--
--   1. The Variant word may carry parentheses: the 388 door is
--      "S Left/Right Cutout Door (L Middle)".
--   2. Part types Back panel / Side panel are said Back Panel / Side Panel
--      (their keys stay; only Drawing Templates and names show them).
--   3. 34 main parts get Size, Position, Type and Item, and the name the
--      builder makes from them (_shared/naming-core.mjs). Colour words come
--      from the register: White is said Snow White.
--   4. 56 Prepared assemblies get their main part and the built name; the five
--      No Handle doors get handle_type none so their name says it.
--   5. hanger_s / _m / _l point at the Rod Seat and Rod Assemblies (hanger +
--      4 EURO screws), so the screws are ordered with every hanger.
--   6. The Module Common Parts kits are tidied to "Kit - Snow White" (free names).
--   7. Prepared M Left/Right Door - White (a panel, no hinges, held by nothing
--      and no key) is retired; 0083 closes the link it holds.
--
-- End to end:
--   Keys and mappings: every mapping points at an id, so no key moves, except
--     the three hanger keys in 5 (new revision, superseded rows kept).
--   Resolver: names are read, never matched; the picked articles are the same.
--     hanger_* now return the Rod Seat assembly; its 4 EURO screws join the order.
--   Orders: none open on staging. Names are not in the 0084 change log.
--   Picking and costing: same parts, plus 4 EURO 10.5 screws per hanger (0.66 SEK each
--     list, not landed) that were missing before.
--   Drawings: the 33 panels now have a part type. Shelf, Door, Plinth, Bottom and
--     Back Panel have no type template, so their drawings keep the Base. The Middle
--     Side Panel joins the Side Panel type and its template from the next render.
--
-- The names below were built by naming-core.mjs from these exact fields and are
-- checked in tests/assembly-names.test.mjs, so the stored name and the built one
-- start equal (no Rename finding). Every suffix must match exactly one component.

-- 1. -------------------------------------------------------------------------
ALTER TABLE bom_components DROP CONSTRAINT IF EXISTS bom_components_name_variant_check;
ALTER TABLE bom_components ADD CONSTRAINT bom_components_name_variant_check
  CHECK (name_variant IS NULL OR name_variant ~ '^[A-Z0-9(][A-Za-z0-9/()-]*( [A-Za-z0-9/()-]+)*$');

-- 2. -------------------------------------------------------------------------
UPDATE part_types SET name = 'Back Panel' WHERE key = 'back_panel' AND name = 'Back panel';
UPDATE part_types SET name = 'Side Panel' WHERE key = 'side_panel' AND name = 'Side panel';

-- 3-7 ------------------------------------------------------------------------
CREATE TEMP TABLE p95_parts (sfx text, size text, pos text, typ text, item text, variant text, built text) ON COMMIT DROP;
INSERT INTO p95_parts VALUES
    ('NR298GGY', 'S', NULL, 'LED', 'shelf', NULL, 'S LED Shelf - Snow White'),
    ('LBG8Z7DY', 'M', NULL, 'LED', 'shelf', NULL, 'M LED Shelf - Snow White'),
    ('5TFEW7WH', 'L', NULL, 'LED', 'shelf', NULL, 'L LED Shelf - Snow White'),
    ('VCE2BEZB', 'S', NULL, 'Fixed', 'shelf', NULL, 'S Fixed Shelf - Snow White'),
    ('T837SYTR', 'M', NULL, 'Fixed', 'shelf', NULL, 'M Fixed Shelf - Snow White'),
    ('8QADT64A', 'L', NULL, 'Fixed', 'shelf', NULL, 'L Fixed Shelf - Snow White'),
    ('ZVNBVUMX', 'S', NULL, NULL, 'shelf', NULL, 'S Shelf - Snow White'),
    ('3T39YDLW', 'M', NULL, NULL, 'shelf', NULL, 'M Shelf - Snow White'),
    ('7WSSCV56', 'L', NULL, NULL, 'shelf', NULL, 'L Shelf - Snow White'),
    ('EAENZJBN', 'S', NULL, 'Recessed', 'shelf', NULL, 'S Recessed Shelf - Snow White'),
    ('6KKHRFST', 'M', NULL, 'Recessed', 'shelf', NULL, 'M Recessed Shelf - Snow White'),
    ('LVQGYNFJ', 'L', NULL, 'Recessed', 'shelf', NULL, 'L Recessed Shelf - Snow White'),
    ('W5TK6ZGW', 'S', NULL, NULL, 'bottom', NULL, 'S Bottom - Snow White'),
    ('RY2CD364', 'M', NULL, NULL, 'bottom', NULL, 'M Bottom - Snow White'),
    ('SKLRVYC5', 'L', NULL, NULL, 'bottom', NULL, 'L Bottom - Snow White'),
    ('8VDLC4KG', 'S', NULL, NULL, 'plinth', NULL, 'S Plinth - Snow White'),
    ('QVFJ5PSJ', 'M', NULL, NULL, 'plinth', NULL, 'M Plinth - Snow White'),
    ('AJPDGV6Q', 'L', NULL, NULL, 'plinth', NULL, 'L Plinth - Snow White'),
    ('7UCQ55KY', 'S', NULL, 'Fixed', 'back_panel', NULL, 'S Fixed Back Panel - Snow White'),
    ('L325ZQQF', 'M', NULL, 'Fixed', 'back_panel', NULL, 'M Fixed Back Panel - Snow White'),
    ('2XJV8PJK', 'L', NULL, 'Fixed', 'back_panel', NULL, 'L Fixed Back Panel - Snow White'),
    ('G26N4P8A', NULL, 'Left', NULL, 'side_panel', NULL, 'Left Side Panel - Snow White'),
    ('BC3QZGRD', NULL, 'Right', NULL, 'side_panel', NULL, 'Right Side Panel - Snow White'),
    ('53YLCR7D', NULL, 'Middle', NULL, 'side_panel', NULL, 'Middle Side Panel - Snow White'),
    ('4P7X39HH', 'L', 'Left/Right', 'Cutout', 'door', NULL, 'L Left/Right Cutout Door - Snow White'),
    ('99NYS9PP', 'L', 'Left/Right', 'Flat', 'door', NULL, 'L Left/Right Flat Door - Snow White'),
    ('W68GT36Q', 'M', 'Left/Right', 'Cutout', 'door', NULL, 'M Left/Right Cutout Door - Snow White'),
    ('VV4NP8BP', 'M', 'Left/Right', 'Flat', 'door', NULL, 'M Left/Right Flat Door - Snow White'),
    ('44FK4ZJK', 'M', 'Middle', 'Cutout', 'door', NULL, 'M Middle Cutout Door - Snow White'),
    ('LNCYTNHH', 'M', 'Middle', 'Flat', 'door', NULL, 'M Middle Flat Door - Snow White'),
    ('4Y6HG8PL', 'S', 'Middle', 'Cutout', 'door', NULL, 'S Middle Cutout Door - Snow White'),
    ('MFN7GNLJ', 'S', 'Middle', 'Flat', 'door', NULL, 'S Middle Flat Door - Snow White'),
    ('LX72LX95', 'S', 'Left/Right', 'Cutout', 'door', '(L Middle)', 'S Left/Right Cutout Door (L Middle) - Snow White'),
    ('ZW8X56CM', 'S', 'Left/Right', 'Flat', 'door', '(L Middle)', 'S Left/Right Flat Door (L Middle) - Snow White');

CREATE TEMP TABLE p95_asms (sfx text, main_sfx text, built text) ON COMMIT DROP;
INSERT INTO p95_asms VALUES
    ('UJ884EKT', 'NR298GGY', 'Prepared S LED Shelf - Snow White'),
    ('KYELQLWH', 'LBG8Z7DY', 'Prepared M LED Shelf - Snow White'),
    ('4457HA2M', '5TFEW7WH', 'Prepared L LED Shelf - Snow White'),
    ('JYH8L6TW', 'ZVNBVUMX', 'Prepared S Shelf - Snow White'),
    ('PGNBPUK6', '3T39YDLW', 'Prepared M Shelf - Snow White'),
    ('NUVAFFRR', '7WSSCV56', 'Prepared L Shelf - Snow White'),
    ('QQ8C7FEW', '8VDLC4KG', 'Prepared S Plinth - Snow White'),
    ('XEYYF2G6', 'QVFJ5PSJ', 'Prepared M Plinth - Snow White'),
    ('GDNNHNLL', 'AJPDGV6Q', 'Prepared L Plinth - Snow White'),
    ('VPD4JKD5', '7UCQ55KY', 'Prepared S Fixed Back Panel - Snow White'),
    ('VQFKYK33', 'L325ZQQF', 'Prepared M Fixed Back Panel - Snow White'),
    ('AB529UAL', '2XJV8PJK', 'Prepared L Fixed Back Panel - Snow White'),
    ('S56RUF52', '8QADT64A', 'Prepared L Fixed Shelf - Snow White'),
    ('DEFPG54X', 'G26N4P8A', 'Prepared Left Side Panel - Snow White'),
    ('WWQTVTEA', 'BC3QZGRD', 'Prepared Right Side Panel - Snow White'),
    ('7C4GCN8M', '53YLCR7D', 'Prepared Middle Side Panel - Snow White'),
    ('R6ETZAMU', '4P7X39HH', 'Prepared L Left/Right Door'),
    ('U935ULN2', 'W68GT36Q', 'Prepared M Left/Right Door'),
    ('Y5Q7AEQC', '44FK4ZJK', 'Prepared M Middle Door'),
    ('6MK3S8GY', '4Y6HG8PL', 'Prepared S Middle Door'),
    ('RKFYJNUE', 'LX72LX95', 'Prepared S Left/Right Door (L Middle)'),
    ('PGDJARKR', '4P7X39HH', 'Prepared L Left/Right Cutout Door - Snow White - No Handle'),
    ('QKMFT7YR', 'W68GT36Q', 'Prepared M Left/Right Cutout Door - Snow White - No Handle'),
    ('352SNAXJ', '44FK4ZJK', 'Prepared M Middle Cutout Door - Snow White - No Handle'),
    ('VAHF9QSG', 'LX72LX95', 'Prepared S Left/Right Cutout Door (L Middle) - Snow White - No Handle'),
    ('KRLB4BRZ', '4Y6HG8PL', 'Prepared S Middle Cutout Door - Snow White - No Handle'),
    ('89P44VRK', '99NYS9PP', 'Prepared L Left/Right Flat Door - Snow White - Black Bar Handle'),
    ('EZRD9XPN', '99NYS9PP', 'Prepared L Left/Right Flat Door - Snow White - Black Knob Handle'),
    ('LD6FTCEF', '99NYS9PP', 'Prepared L Left/Right Flat Door - Snow White - Gold Bar Handle'),
    ('AZFDVP26', '99NYS9PP', 'Prepared L Left/Right Flat Door - Snow White - Gold Knob Handle'),
    ('C7ZKVEWC', '4P7X39HH', 'Prepared L Left/Right Cutout Door - Snow White - Silver Cutout Handle'),
    ('2GXLKEBL', '4P7X39HH', 'Prepared L Left/Right Cutout Door - Snow White - White Cutout Handle'),
    ('7S724C6E', 'VV4NP8BP', 'Prepared M Left/Right Flat Door - Snow White - Black Bar Handle'),
    ('AK5AJULL', 'VV4NP8BP', 'Prepared M Left/Right Flat Door - Snow White - Black Knob Handle'),
    ('QWG3MW25', 'VV4NP8BP', 'Prepared M Left/Right Flat Door - Snow White - Gold Bar Handle'),
    ('HE4RTZML', 'VV4NP8BP', 'Prepared M Left/Right Flat Door - Snow White - Gold Knob Handle'),
    ('DW9CHUBM', 'W68GT36Q', 'Prepared M Left/Right Cutout Door - Snow White - Silver Cutout Handle'),
    ('GDX7D3XB', 'W68GT36Q', 'Prepared M Left/Right Cutout Door - Snow White - White Cutout Handle'),
    ('XKEK86TQ', 'LNCYTNHH', 'Prepared M Middle Flat Door - Snow White - Black Bar Handle'),
    ('V9NLBUED', 'LNCYTNHH', 'Prepared M Middle Flat Door - Snow White - Black Knob Handle'),
    ('WS5SV8LE', 'LNCYTNHH', 'Prepared M Middle Flat Door - Snow White - Gold Bar Handle'),
    ('4C6V4DJZ', 'LNCYTNHH', 'Prepared M Middle Flat Door - Snow White - Gold Knob Handle'),
    ('H9LZNJAG', '44FK4ZJK', 'Prepared M Middle Cutout Door - Snow White - Silver Cutout Handle'),
    ('UQ8PLF49', '44FK4ZJK', 'Prepared M Middle Cutout Door - Snow White - White Cutout Handle'),
    ('RWY4X46Y', 'ZW8X56CM', 'Prepared S Left/Right Flat Door (L Middle) - Snow White - Black Bar Handle'),
    ('DDA4VGE5', 'ZW8X56CM', 'Prepared S Left/Right Flat Door (L Middle) - Snow White - Black Knob Handle'),
    ('CJ26NKFR', 'ZW8X56CM', 'Prepared S Left/Right Flat Door (L Middle) - Snow White - Gold Bar Handle'),
    ('9W6TPLPU', 'ZW8X56CM', 'Prepared S Left/Right Flat Door (L Middle) - Snow White - Gold Knob Handle'),
    ('CPJHHWV9', 'LX72LX95', 'Prepared S Left/Right Cutout Door (L Middle) - Snow White - Silver Cutout Handle'),
    ('3KW8DJT7', 'LX72LX95', 'Prepared S Left/Right Cutout Door (L Middle) - Snow White - White Cutout Handle'),
    ('4895YU3P', 'MFN7GNLJ', 'Prepared S Middle Flat Door - Snow White - Black Bar Handle'),
    ('VNW2QCW7', 'MFN7GNLJ', 'Prepared S Middle Flat Door - Snow White - Black Knob Handle'),
    ('2HQRXQ6W', 'MFN7GNLJ', 'Prepared S Middle Flat Door - Snow White - Gold Bar Handle'),
    ('GCCYRAS4', 'MFN7GNLJ', 'Prepared S Middle Flat Door - Snow White - Gold Knob Handle'),
    ('TTG5DF7D', '4Y6HG8PL', 'Prepared S Middle Cutout Door - Snow White - Silver Cutout Handle'),
    ('EUDWSHL4', '4Y6HG8PL', 'Prepared S Middle Cutout Door - Snow White - White Cutout Handle');

-- Point a key at a new target: close the active row, open the next revision.
CREATE OR REPLACE FUNCTION pg_temp.p95_remap(org uuid, p_type text, p_key text, p_from text, p_to text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE m planner_mappings; to_id uuid;
BEGIN
  SELECT id INTO to_id FROM bom_components WHERE organization_id = org AND part_number = p_to AND lifecycle_status IN ('active', 'flagged');
  IF to_id IS NULL THEN RAISE EXCEPTION '0095: % is not an active component', p_to; END IF;
  SELECT pm.* INTO m FROM planner_mappings pm JOIN bom_components c ON c.id = pm.target_component_id
   WHERE pm.organization_id = org AND pm.source_type = p_type AND pm.source_key = p_key AND pm.is_active
   FOR UPDATE OF pm;
  IF NOT FOUND THEN RAISE EXCEPTION '0095: no active mapping for %', p_key; END IF;
  IF m.target_component_id = to_id THEN RETURN; END IF;
  IF (SELECT part_number FROM bom_components WHERE id = m.target_component_id) <> p_from THEN
    RAISE EXCEPTION '0095: % points at another part than %; it changed since the sheet', p_key, p_from;
  END IF;
  UPDATE planner_mappings SET is_active = false, superseded_at = now() WHERE id = m.id;
  INSERT INTO planner_mappings (organization_id, source_type, source_key, match, target_component_id,
                                quantity_rule, fixed_quantity, mapping_revision, release_label, supersedes_id)
  VALUES (org, m.source_type, m.source_key, m.match, to_id, m.quantity_rule, m.fixed_quantity,
          (SELECT coalesce(max(mapping_revision), 0) + 1 FROM planner_mappings
            WHERE organization_id = org AND source_type = m.source_type AND source_key = m.source_key),
          left(format('0095: %s holds the hanger and its 4 screws', p_to), 160), m.id);
END $$;

DO $$
DECLARE
  org uuid;
  ser uuid;
  bad text;
  n int;
BEGIN
  FOR org IN SELECT DISTINCT organization_id FROM bom_components WHERE part_number = 'RR-202609-W68GT36Q' LOOP
    SELECT id INTO ser FROM naming_series WHERE organization_id = org AND is_default;
    IF ser IS NULL THEN RAISE EXCEPTION '0095: the default naming series is missing (0093 first)'; END IF;

    -- Every suffix names exactly one component of this organisation.
    SELECT string_agg(s.sfx, ', ') INTO bad FROM (
      SELECT sfx FROM p95_parts UNION ALL SELECT sfx FROM p95_asms UNION ALL SELECT main_sfx FROM p95_asms
    ) s
    WHERE (SELECT count(*) FROM bom_components c WHERE c.organization_id = org AND right(c.part_number, 8) = s.sfx) <> 1;
    IF bad IS NOT NULL THEN RAISE EXCEPTION '0095: these part numbers do not match exactly one component: %', bad; END IF;

    -- 3. Main parts: fields, then the built name.
    UPDATE bom_components c SET
      name_series_id   = ser,
      name_size_id     = (SELECT z.id FROM naming_sizes z WHERE z.series_id = ser AND z.label = p.size),
      name_position_id = (SELECT t.id FROM naming_terms t WHERE t.organization_id = org AND t.kind = 'position' AND t.label = p.pos),
      name_type_id     = (SELECT t.id FROM naming_terms t WHERE t.organization_id = org AND t.kind = 'type' AND t.label = p.typ),
      part_type_id     = (SELECT pt.id FROM part_types pt WHERE pt.organization_id = org AND pt.key = p.item),
      name_variant     = p.variant,
      name             = p.built
    FROM p95_parts p
    WHERE c.organization_id = org AND right(c.part_number, 8) = p.sfx;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n <> (SELECT count(*) FROM p95_parts) THEN RAISE EXCEPTION '0095: % main parts updated, expected %', n, (SELECT count(*) FROM p95_parts); END IF;
    IF EXISTS (SELECT 1 FROM p95_parts p JOIN bom_components c ON c.organization_id = org AND right(c.part_number, 8) = p.sfx
                WHERE c.part_type_id IS NULL OR (p.size IS NOT NULL AND c.name_size_id IS NULL)
                   OR (p.pos IS NOT NULL AND c.name_position_id IS NULL) OR (p.typ IS NOT NULL AND c.name_type_id IS NULL)) THEN
      RAISE EXCEPTION '0095: a naming word or part type is missing';
    END IF;

    -- 4. Prepared assemblies: main part, the No Handle doors' handle_type, the built name.
    UPDATE bom_components c SET
      main_component_id = m.id,
      attributes = CASE WHEN a.built LIKE '% - No Handle' THEN coalesce(c.attributes, '{}'::jsonb) || '{"handle_type": "none"}'::jsonb
                        ELSE c.attributes END,
      name = a.built
    FROM p95_asms a
    JOIN bom_components m ON m.organization_id = org AND right(m.part_number, 8) = a.main_sfx
    WHERE c.organization_id = org AND right(c.part_number, 8) = a.sfx;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n <> (SELECT count(*) FROM p95_asms) THEN RAISE EXCEPTION '0095: % assemblies updated, expected %', n, (SELECT count(*) FROM p95_asms); END IF;

    -- A door variant's main part must be the panel it holds.
    SELECT string_agg(c.part_number, ', ') INTO bad
      FROM bom_components c
     WHERE c.organization_id = org AND c.main_component_id IS NOT NULL
       AND right(c.part_number, 8) IN (SELECT sfx FROM p95_asms)
       AND NOT EXISTS (SELECT 1 FROM bom_edges e WHERE e.parent_id = c.id AND e.effective_to IS NULL AND e.child_id = c.main_component_id)
       AND NOT EXISTS (SELECT 1 FROM bom_edges e JOIN component_variant_members gm ON gm.group_id = e.child_group_id
                        WHERE e.parent_id = c.id AND e.effective_to IS NULL AND gm.component_id = c.main_component_id);
    IF bad IS NOT NULL THEN RAISE EXCEPTION '0095: main part not held by: %', bad; END IF;

    -- 5. Hanger keys to the Rod Seat and Rod Assemblies.
    PERFORM pg_temp.p95_remap(org, 'interior', 'hanger_s', 'RR-202610-5S4UDYFL', 'RR-202610-R9EWTELH');
    PERFORM pg_temp.p95_remap(org, 'interior', 'hanger_m', 'RR-202610-6BSE99UJ', 'RR-202610-39HVCBZN');
    PERFORM pg_temp.p95_remap(org, 'interior', 'hanger_l', 'RR-202610-A5BJBSZX', 'RR-202610-7BLACAYW');

    -- 6. Kits (free names).
    UPDATE bom_components SET name = replace(name, 'Module Common Parts KIT - White', 'Module Common Parts Kit - Snow White')
     WHERE organization_id = org AND part_number IN ('RR-202609-EJD62TB7', 'RR-202609-5B9QQWZC', 'RR-202609-UJZSAXEK', 'RR-202609-4NYASM93')
       AND name LIKE '% Module Common Parts KIT - White';

    -- 7. Retire the panel-only door (0083's trigger closes its link).
    IF EXISTS (SELECT 1 FROM planner_mappings pm JOIN bom_components c ON c.id = pm.target_component_id
                WHERE pm.is_active AND c.organization_id = org AND c.part_number = 'RR-202609-H7EEGK5Z')
       OR EXISTS (SELECT 1 FROM bom_edges e JOIN bom_components c ON c.id = e.child_id
                   WHERE e.effective_to IS NULL AND c.organization_id = org AND c.part_number = 'RR-202609-H7EEGK5Z') THEN
      RAISE EXCEPTION '0095: RR-202609-H7EEGK5Z is in use now; it was not when the sheet was agreed';
    END IF;
    UPDATE bom_components SET lifecycle_status = 'inactive'
     WHERE organization_id = org AND part_number = 'RR-202609-H7EEGK5Z' AND lifecycle_status IN ('active', 'flagged');
  END LOOP;
END $$;
