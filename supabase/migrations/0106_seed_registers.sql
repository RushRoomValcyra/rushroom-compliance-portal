-- 0106 — Seed the Rushroom organisation and the registers that 0085, 0088 and
-- 0093 seeded only when live bom_components rows already existed.
--
-- A fresh database built from migrations alone (the BOM test agent's throwaway
-- Gateway, a local dev stack) had 0 organisations, 0 variant attributes, 0
-- naming series and 0 product families because all three earlier seed blocks
-- ran `FOR org IN SELECT DISTINCT organization_id FROM bom_components …` and
-- found nothing on an empty database.
--
-- This migration is unconditional and idempotent. It never touches data rows
-- (components, edges, mappings); it only inserts the register rows the platform
-- needs to function. The fixed UUID matches RUSHROOM_ORG_ID in portal-api and
-- the row already in seed.sql (which runs only on the hosted project).

DO $$
DECLARE
  org  uuid := '11111111-1111-4111-8111-111111111111';
  a    uuid;
  ser  uuid;
  fam  uuid;
BEGIN

  -- ---- Organisation ----------------------------------------------------------
  INSERT INTO organizations (id, name, slug, status, plan)
  VALUES (org, 'Rushroom AB', 'rushroom', 'active', 'internal')
  ON CONFLICT (id) DO NOTHING;

  -- ---- Variant attribute register (0085) -------------------------------------
  INSERT INTO variant_attributes (organization_id, key, label, kind, sort_order)
  VALUES
    (org, 'panel_colour',      'Panel colour',         'colour', 1),
    (org, 'handle_colour',     'Handle colour',        'colour', 2),
    (org, 'grip_colour',       'Drawer grip colour',   'colour', 3),
    (org, 'back_panel_colour', 'Back panel colour',    'colour', 4),
    (org, 'wire_colour',       'Wire colour',          'colour', 5),
    (org, 'hardware_finish',   'Hardware finish',      'colour', 6),
    (org, 'handle_type',       'Handle type',          'type',   7),
    (org, 'door_type',         'Door type',            'type',   8)
  ON CONFLICT (organization_id, key) DO NOTHING;

  -- panel_colour values
  SELECT id INTO a FROM variant_attributes WHERE organization_id = org AND key = 'panel_colour';
  INSERT INTO variant_attribute_values (organization_id, attribute_id, value, label, sort_order)
  VALUES (org, a, 'white',           'Snow White',      1),
         (org, a, 'cashmere',        'Cashmere',        2),
         (org, a, 'chinchilla_grey', 'Chinchilla Grey', 3)
  ON CONFLICT (attribute_id, value) DO NOTHING;

  -- handle_colour values
  SELECT id INTO a FROM variant_attributes WHERE organization_id = org AND key = 'handle_colour';
  INSERT INTO variant_attribute_values (organization_id, attribute_id, value, label, sort_order)
  VALUES (org, a, 'silver', 'Silver', 1),
         (org, a, 'white',  'White',  2),
         (org, a, 'black',  'Black',  3),
         (org, a, 'gold',   'Gold',   4)
  ON CONFLICT (attribute_id, value) DO NOTHING;

  -- grip_colour values
  SELECT id INTO a FROM variant_attributes WHERE organization_id = org AND key = 'grip_colour';
  INSERT INTO variant_attribute_values (organization_id, attribute_id, value, label, sort_order)
  VALUES (org, a, 'silver', 'Silver', 1),
         (org, a, 'white',  'White',  2)
  ON CONFLICT (attribute_id, value) DO NOTHING;

  -- back_panel_colour values
  SELECT id INTO a FROM variant_attributes WHERE organization_id = org AND key = 'back_panel_colour';
  INSERT INTO variant_attribute_values (organization_id, attribute_id, value, label, sort_order)
  VALUES (org, a, 'light_grey', 'Light Grey', 1)
  ON CONFLICT (attribute_id, value) DO NOTHING;

  -- wire_colour values
  SELECT id INTO a FROM variant_attributes WHERE organization_id = org AND key = 'wire_colour';
  INSERT INTO variant_attribute_values (organization_id, attribute_id, value, label, sort_order)
  VALUES (org, a, 'dark_grey', 'Dark Grey', 1)
  ON CONFLICT (attribute_id, value) DO NOTHING;

  -- hardware_finish values
  SELECT id INTO a FROM variant_attributes WHERE organization_id = org AND key = 'hardware_finish';
  INSERT INTO variant_attribute_values (organization_id, attribute_id, value, label, sort_order)
  VALUES (org, a, 'silver',         'Silver',        1),
         (org, a, 'aluminium',      'Aluminium',     2),
         (org, a, 'white',          'White',         3),
         (org, a, 'opal',           'Opal',          4),
         (org, a, 'polished_steel', 'Polished steel',5)
  ON CONFLICT (attribute_id, value) DO NOTHING;

  -- handle_type values
  SELECT id INTO a FROM variant_attributes WHERE organization_id = org AND key = 'handle_type';
  INSERT INTO variant_attribute_values (organization_id, attribute_id, value, label, sort_order)
  VALUES (org, a, 'cutout', 'Cutout',    1),
         (org, a, 'knob',   'Knob',      2),
         (org, a, 'bar',    'Bar',       3),
         (org, a, 'none',   'No handle', 4)
  ON CONFLICT (attribute_id, value) DO NOTHING;

  -- door_type values
  SELECT id INTO a FROM variant_attributes WHERE organization_id = org AND key = 'door_type';
  INSERT INTO variant_attribute_values (organization_id, attribute_id, value, label, sort_order)
  VALUES (org, a, 'cutout', 'With cutout', 1),
         (org, a, 'flat',   'Flat',        2)
  ON CONFLICT (attribute_id, value) DO NOTHING;

  -- ---- Naming series (0093) --------------------------------------------------
  INSERT INTO naming_series (organization_id, code, name, is_default, sort_order)
  SELECT org, NULL, 'VALCYRA Wardrobe', true, 10
  WHERE NOT EXISTS (SELECT 1 FROM naming_series WHERE organization_id = org AND is_default);

  SELECT id INTO ser FROM naming_series WHERE organization_id = org AND is_default;

  INSERT INTO naming_sizes (organization_id, series_id, label, width_mm, depth_mm, height_mm, sort_order)
  VALUES (org, ser, 'S', 400, 580, 2314, 10),
         (org, ser, 'M', 600, 580, 2314, 20),
         (org, ser, 'L', 800, 580, 2314, 30)
  ON CONFLICT (series_id, label) DO NOTHING;

  INSERT INTO naming_terms (organization_id, kind, label, sort_order)
  SELECT org, t.kind, t.label, t.sort_order
    FROM (VALUES
      ('position', 'Left',      10), ('position', 'Right',    20), ('position', 'Middle',   30),
      ('position', 'Left/Right',40), ('position', 'Top',      50), ('position', 'Bottom',   60),
      ('type',     'Flat',      10), ('type',     'Cutout',   20), ('type',     'Fixed',    30),
      ('type',     'Removable', 40), ('type',     'LED',      50), ('type',     'Recessed', 60)
    ) AS t(kind, label, sort_order)
  WHERE NOT EXISTS (
    SELECT 1 FROM naming_terms n
    WHERE n.organization_id = org AND n.kind = t.kind AND lower(n.label) = lower(t.label)
  );

  -- ---- Product family (0088) -------------------------------------------------
  INSERT INTO product_families (organization_id, code, name, description, status, sort_order)
  VALUES (org, 'wardrobe', 'VALCYRA Wardrobe',
          'The S, M and L wardrobe modules sold in VALCYRA Studio', 'active', 10)
  ON CONFLICT (organization_id, code) DO NOTHING;

END $$;
