-- 0085 — Colour variant model, phase 1: attribute register, colours on parts,
-- families, family links, base-key mappings and stocked variants.
-- ============================================================================
-- Decided by Matte 2026-12-06 (Claude Doc "BOM colour variant model",
-- https://claude.ai/artifact/TmN1HHPtKyxawiFTDwfaeF; docs/PLANNER_MAPPINGS.md
-- "Variants"). One article number per thing we buy or hold on a shelf;
-- assemblies stop being copied per colour. An assembly links to a FAMILY of
-- parts, and the resolver (contract v4) picks the member from the colour and
-- handle in the storefront key.
--
-- Additive only. No link, mapping or assembly changes here: White resolves as
-- before for v1-v3 and v4 until phase 2 converts it behind a parity check. The
-- one data change is the colour of each part, from the colour sheet Matte
-- marked on 2026-12-06 (https://claude.ai/artifact/Sg2T9wN89TrgPwNHGzYNhb).
--
--   1. variant_attributes / variant_attribute_values: the register. Code reads
--      a colour from here and from a part's attributes, never from its name. A
--      value is never renamed or reused.
--   2. bom_components.attributes: the part's colour role(s) and value(s), e.g.
--      {"panel_colour": "white", "door_type": "cutout"}; validated against the
--      register. bom_components.variant_of_id: a stocked assembly built ahead in
--      one combination points at its generic assembly.
--   3. component_variant_groups.attributes: what a family varies by. A member's
--      variant_value becomes the code of its attributes, so two members can
--      never share a combination.
--   4. bom_edges.child_group_id + slot_sources: a link to a family. Each family
--      attribute takes its value from the key (color, handle_type,
--      handle_color), a fixed value, a rule, or the value resolved above it.
--   5. planner_mappings.match: 'base' matches the key without its colour and
--      handle tokens. An exact mapping always wins.
--   6. The change log (0084) also logs family links, membership and attributes.
--
-- New tables carry organization_id and are in TENANT_TABLES (_shared/tenant.ts).

-- ---------------------------------------------------------------------------
-- 1. The register
CREATE TABLE IF NOT EXISTS variant_attributes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  key             text NOT NULL CHECK (key ~ '^[a-z][a-z_]*$'),
  label           text NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('colour', 'type')),
  sort_order      integer NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, key)
);
ALTER TABLE variant_attributes ENABLE ROW LEVEL SECURITY;
CREATE POLICY deny_all ON variant_attributes FOR ALL USING (false);

CREATE TABLE IF NOT EXISTS variant_attribute_values (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  attribute_id    uuid NOT NULL REFERENCES variant_attributes(id) ON DELETE RESTRICT,
  value           text NOT NULL CHECK (value ~ '^[a-z][a-z_]*$'),   -- the storefront token where there is one
  label           text NOT NULL,
  sort_order      integer NOT NULL DEFAULT 0,
  retired_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (attribute_id, value)
);
ALTER TABLE variant_attribute_values ENABLE ROW LEVEL SECURITY;
CREATE POLICY deny_all ON variant_attribute_values FOR ALL USING (false);

-- A key or value travels into parts, links, keys and orders: never renamed.
-- Two functions: PL/pgSQL resolves NEW.key even where the other table's branch is not taken.
CREATE OR REPLACE FUNCTION fn_variant_attribute_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.key IS DISTINCT FROM OLD.key THEN
    RAISE EXCEPTION 'variant_register: the attribute % is never renamed; add a new one', OLD.key USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION fn_variant_value_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.value IS DISTINCT FROM OLD.value OR NEW.attribute_id IS DISTINCT FROM OLD.attribute_id THEN
    RAISE EXCEPTION 'variant_register: the value % is never renamed or moved; retire it and add a new one', OLD.value USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_variant_attributes_immutable BEFORE UPDATE ON variant_attributes
  FOR EACH ROW EXECUTE FUNCTION fn_variant_attribute_immutable();
CREATE TRIGGER trg_variant_attribute_values_immutable BEFORE UPDATE ON variant_attribute_values
  FOR EACH ROW EXECUTE FUNCTION fn_variant_value_immutable();

-- ---------------------------------------------------------------------------
-- 2. Attributes on parts, and stocked variants
ALTER TABLE bom_components
  ADD COLUMN IF NOT EXISTS attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS variant_of_id uuid REFERENCES bom_components(id) ON DELETE RESTRICT;
ALTER TABLE bom_components
  ADD CONSTRAINT bom_components_attributes_object CHECK (jsonb_typeof(attributes) = 'object'),
  ADD CONSTRAINT bom_components_variant_not_self CHECK (variant_of_id IS NULL OR variant_of_id <> id);
CREATE UNIQUE INDEX IF NOT EXISTS bom_components_one_variant_per_combination
  ON bom_components (organization_id, variant_of_id, attributes) WHERE variant_of_id IS NOT NULL;

-- Words when the attributes do not fit the register, else null.
CREATE OR REPLACE FUNCTION bom_attributes_problem(p_org uuid, p_attrs jsonb) RETURNS text
LANGUAGE plpgsql STABLE AS $$
DECLARE k text; v jsonb;
BEGIN
  FOR k, v IN SELECT * FROM jsonb_each(coalesce(p_attrs, '{}'::jsonb)) LOOP
    IF jsonb_typeof(v) <> 'string' THEN RETURN format('%s must be a word', k); END IF;
    IF NOT EXISTS (SELECT 1 FROM variant_attributes a WHERE a.organization_id = p_org AND a.key = k) THEN
      RETURN format('%s is not in the attribute register', k);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM variant_attribute_values x JOIN variant_attributes a ON a.id = x.attribute_id
                   WHERE a.organization_id = p_org AND a.key = k AND x.value = v #>> '{}') THEN
      RETURN format('%s is not a value of %s', v #>> '{}', k);
    END IF;
  END LOOP;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION fn_bom_component_attributes_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE msg text; g record;
BEGIN
  msg := bom_attributes_problem(NEW.organization_id, NEW.attributes);
  IF msg IS NOT NULL THEN
    RAISE EXCEPTION 'variant_attributes: %: %', NEW.name, msg USING ERRCODE = '23514';
  END IF;
  IF NEW.variant_of_id IS NOT NULL THEN
    SELECT organization_id, name INTO g FROM bom_components WHERE id = NEW.variant_of_id;
    IF g.organization_id IS DISTINCT FROM NEW.organization_id THEN
      RAISE EXCEPTION 'variant_attributes: %: its generic assembly is in another organisation', NEW.name USING ERRCODE = '23514';
    END IF;
    IF NEW.attributes = '{}'::jsonb THEN
      RAISE EXCEPTION 'variant_attributes: %: a variant of % needs the combination it holds', NEW.name, g.name USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_bom_component_attributes_check
  BEFORE INSERT OR UPDATE OF attributes, variant_of_id ON bom_components
  FOR EACH ROW EXECUTE FUNCTION fn_bom_component_attributes_check();

-- ---------------------------------------------------------------------------
-- 3. Families (the PROP-035 tables, unused until now: 0 rows on 2026-12-06)
ALTER TABLE component_variant_groups
  ADD COLUMN IF NOT EXISTS attributes text[] NOT NULL DEFAULT '{}';

-- "door_type=cutout;panel_colour=white": the member's code over the family's attributes.
CREATE OR REPLACE FUNCTION bom_variant_code(p_attrs jsonb, p_keys text[]) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(string_agg(k || '=' || (p_attrs ->> k), ';' ORDER BY k), '')
    FROM unnest(p_keys) AS k
$$;

CREATE OR REPLACE FUNCTION fn_variant_group_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE k text;
BEGIN
  FOREACH k IN ARRAY NEW.attributes LOOP
    IF NOT EXISTS (SELECT 1 FROM variant_attributes a WHERE a.organization_id = NEW.organization_id AND a.key = k) THEN
      RAISE EXCEPTION 'variant_family: %: % is not in the attribute register', NEW.name, k USING ERRCODE = '23514';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_variant_group_check BEFORE INSERT OR UPDATE OF attributes ON component_variant_groups
  FOR EACH ROW EXECUTE FUNCTION fn_variant_group_check();

-- A changed family re-codes its members (and refuses a clash).
CREATE OR REPLACE FUNCTION fn_variant_group_recode() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE component_variant_members SET variant_value = variant_value WHERE group_id = NEW.id;
  RETURN NULL;
END $$;
CREATE TRIGGER trg_variant_group_recode AFTER UPDATE OF attributes ON component_variant_groups
  FOR EACH ROW EXECUTE FUNCTION fn_variant_group_recode();

CREATE OR REPLACE FUNCTION fn_variant_member_code() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE g record; c record; k text;
BEGIN
  SELECT organization_id, name, attributes INTO g FROM component_variant_groups WHERE id = NEW.group_id;
  SELECT organization_id, name, attributes INTO c FROM bom_components WHERE id = NEW.component_id;
  IF g.organization_id IS DISTINCT FROM NEW.organization_id OR c.organization_id IS DISTINCT FROM NEW.organization_id THEN
    RAISE EXCEPTION 'variant_family: a member and its family are in one organisation' USING ERRCODE = '23514';
  END IF;
  IF cardinality(g.attributes) > 0 THEN
    FOREACH k IN ARRAY g.attributes LOOP
      IF NOT (c.attributes ? k) THEN
        RAISE EXCEPTION 'variant_family: %: % has no % yet', g.name, c.name, k USING ERRCODE = '23514';
      END IF;
    END LOOP;
    NEW.variant_value := bom_variant_code(c.attributes, g.attributes);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_variant_member_code BEFORE INSERT OR UPDATE ON component_variant_members
  FOR EACH ROW EXECUTE FUNCTION fn_variant_member_code();

-- A part whose attributes change is re-coded in every family it is in.
CREATE OR REPLACE FUNCTION fn_bom_component_recode_members() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE component_variant_members SET variant_value = variant_value WHERE component_id = NEW.id;
  RETURN NULL;
END $$;
CREATE TRIGGER trg_bom_component_recode_members AFTER UPDATE OF attributes ON bom_components
  FOR EACH ROW WHEN (OLD.attributes IS DISTINCT FROM NEW.attributes)
  EXECUTE FUNCTION fn_bom_component_recode_members();

-- ---------------------------------------------------------------------------
-- 4. Family links
ALTER TABLE bom_edges ALTER COLUMN child_id DROP NOT NULL;
ALTER TABLE bom_edges
  ADD COLUMN IF NOT EXISTS child_group_id uuid REFERENCES component_variant_groups(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS slot_sources jsonb;
ALTER TABLE bom_edges
  ADD CONSTRAINT bom_edges_child_or_family CHECK ((child_id IS NULL) <> (child_group_id IS NULL)),
  ADD CONSTRAINT bom_edges_family_has_sources CHECK ((slot_sources IS NULL) = (child_group_id IS NULL));
CREATE UNIQUE INDEX IF NOT EXISTS bom_edges_family_unconditional_unique
  ON bom_edges (parent_id, child_group_id)
  WHERE child_group_id IS NOT NULL AND variant_condition IS NULL AND effective_to IS NULL;
CREATE INDEX IF NOT EXISTS idx_bom_edges_child_group ON bom_edges (child_group_id) WHERE child_group_id IS NOT NULL AND effective_to IS NULL;

-- Each family attribute has exactly one known source. Mirrors
-- slotSourceProblems() in _shared/variant-core.mjs.
CREATE OR REPLACE FUNCTION fn_bom_edge_slot_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE g record; k text; s jsonb; kind text; v text;
BEGIN
  IF NEW.child_group_id IS NULL THEN RETURN NEW; END IF;
  SELECT organization_id, name, attributes INTO g FROM component_variant_groups WHERE id = NEW.child_group_id;
  IF g.organization_id IS DISTINCT FROM NEW.organization_id THEN
    RAISE EXCEPTION 'variant_slot: the family is in another organisation' USING ERRCODE = '23514';
  END IF;
  IF cardinality(g.attributes) = 0 THEN
    RAISE EXCEPTION 'variant_slot: %: the family varies by nothing yet', g.name USING ERRCODE = '23514';
  END IF;
  IF jsonb_typeof(NEW.slot_sources) <> 'object' THEN
    RAISE EXCEPTION 'variant_slot: %: sources are one per attribute', g.name USING ERRCODE = '23514';
  END IF;
  FOR k IN SELECT jsonb_object_keys(NEW.slot_sources) LOOP
    IF NOT k = ANY (g.attributes) THEN
      RAISE EXCEPTION 'variant_slot: %: % is not an attribute of the family', g.name, k USING ERRCODE = '23514';
    END IF;
  END LOOP;
  FOREACH k IN ARRAY g.attributes LOOP
    s := NEW.slot_sources -> k;
    IF s IS NULL OR jsonb_typeof(s) <> 'object' OR (SELECT count(*) FROM jsonb_object_keys(s)) <> 1 THEN
      RAISE EXCEPTION 'variant_slot: %: % needs one source: key, fixed, rule or parent', g.name, k USING ERRCODE = '23514';
    END IF;
    SELECT key, value #>> '{}' INTO kind, v FROM jsonb_each(s);
    IF kind = 'key' AND v NOT IN ('color', 'handle_type', 'handle_color') THEN
      RAISE EXCEPTION 'variant_slot: %: the key carries color, handle_type and handle_color, not %', g.name, v USING ERRCODE = '23514';
    ELSIF kind = 'rule' AND v NOT IN ('door_type_from_handle', 'grip_from_handle') THEN
      RAISE EXCEPTION 'variant_slot: %: no rule named %', g.name, v USING ERRCODE = '23514';
    ELSIF kind = 'fixed' AND bom_attributes_problem(NEW.organization_id, jsonb_build_object(k, v)) IS NOT NULL THEN
      RAISE EXCEPTION 'variant_slot: %: %', g.name, bom_attributes_problem(NEW.organization_id, jsonb_build_object(k, v)) USING ERRCODE = '23514';
    ELSIF kind = 'parent' AND NOT EXISTS (SELECT 1 FROM variant_attributes a WHERE a.organization_id = NEW.organization_id AND a.key = v) THEN
      RAISE EXCEPTION 'variant_slot: %: % is not in the attribute register', g.name, v USING ERRCODE = '23514';
    ELSIF kind NOT IN ('key', 'fixed', 'rule', 'parent') THEN
      RAISE EXCEPTION 'variant_slot: %: % needs one source: key, fixed, rule or parent', g.name, k USING ERRCODE = '23514';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_bom_edge_slot_check
  BEFORE INSERT OR UPDATE OF child_group_id, slot_sources ON bom_edges
  FOR EACH ROW EXECUTE FUNCTION fn_bom_edge_slot_check();

-- Cycles: a family link reaches every member of the family. Would linking
-- p_child (or the members of p_group) under p_parent close a loop?
CREATE OR REPLACE FUNCTION bom_would_cycle(p_parent uuid, p_child uuid, p_group uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  WITH RECURSIVE targets AS (
    SELECT p_child AS node WHERE p_child IS NOT NULL
    UNION SELECT m.component_id FROM component_variant_members m WHERE m.group_id = p_group
  ), ancestors AS (
    SELECT p_parent AS node
    UNION
    SELECT be.parent_id
      FROM bom_edges be
      JOIN ancestors a ON be.child_id = a.node
                       OR be.child_group_id IN (SELECT m.group_id FROM component_variant_members m WHERE m.component_id = a.node)
     WHERE be.effective_to IS NULL
  )
  SELECT EXISTS (SELECT 1 FROM ancestors a JOIN targets t ON t.node = a.node)
$$;

CREATE OR REPLACE FUNCTION fn_check_bom_cycle()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF bom_would_cycle(NEW.parent_id, NEW.child_id, NEW.child_group_id) THEN
    RAISE EXCEPTION 'BOM cycle detected: component % is already an ancestor of %',
      coalesce(NEW.child_id::text, 'a member of family ' || NEW.child_group_id::text), NEW.parent_id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION fn_variant_member_cycle() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE e record;
BEGIN
  FOR e IN SELECT parent_id FROM bom_edges WHERE child_group_id = NEW.group_id AND effective_to IS NULL LOOP
    IF bom_would_cycle(e.parent_id, NEW.component_id, NULL) THEN
      RAISE EXCEPTION 'BOM cycle detected: component % is already an ancestor of %', NEW.component_id, e.parent_id;
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_variant_member_cycle BEFORE INSERT OR UPDATE OF component_id, group_id ON component_variant_members
  FOR EACH ROW EXECUTE FUNCTION fn_variant_member_cycle();

-- ---------------------------------------------------------------------------
-- 5. Base-key mappings
ALTER TABLE planner_mappings
  ADD COLUMN IF NOT EXISTS match text NOT NULL DEFAULT 'exact';
ALTER TABLE planner_mappings
  ADD CONSTRAINT planner_mappings_match CHECK (match IN ('exact', 'base')),
  -- A base is the key without its tokens: it carries no _color_ or _handle_.
  ADD CONSTRAINT planner_mappings_base_has_no_tokens CHECK (match = 'exact' OR source_key !~ '_(color|handle)_');
ALTER TABLE planner_mappings DROP CONSTRAINT IF EXISTS planner_mappings_revision_unique;
ALTER TABLE planner_mappings
  ADD CONSTRAINT planner_mappings_revision_unique UNIQUE (organization_id, source_type, source_key, match, mapping_revision);
DROP INDEX IF EXISTS planner_mappings_one_active_source;
CREATE UNIQUE INDEX planner_mappings_one_active_source
  ON planner_mappings (organization_id, source_type, source_key, match)
  WHERE is_active;

-- Storefront only (0082) is about one key; a base mapping covers many keys and
-- never blocks or is blocked by a mark.
CREATE OR REPLACE FUNCTION planner_mappings_not_storefront_only()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.is_active AND NEW.match = 'exact' AND EXISTS (
    SELECT 1 FROM planner_catalog_entries c
    WHERE c.organization_id = NEW.organization_id
      AND c.source_type = NEW.source_type AND c.source_key = NEW.source_key
      AND c.storefront_only
  ) THEN
    RAISE EXCEPTION 'planner_key_storefront_only: % % is marked storefront only; include it again before mapping it', NEW.source_type, NEW.source_key
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION planner_catalog_storefront_only_unmapped()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.storefront_only AND EXISTS (
    SELECT 1 FROM planner_mappings m
    WHERE m.organization_id = NEW.organization_id
      AND m.source_type = NEW.source_type AND m.source_key = NEW.source_key
      AND m.is_active AND m.match = 'exact'
  ) THEN
    RAISE EXCEPTION 'planner_key_mapped: % % has an active mapping; deactivate it before marking the key storefront only', NEW.source_type, NEW.source_key
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- 7. The register and each part's colour, from the marked colour sheet.
--    Seeded for the organisation that holds these parts (Rushroom); a fresh
--    database gets the tables empty.
DO $$
DECLARE org uuid; a uuid; r record; v record; n int;
BEGIN
  FOR org IN SELECT DISTINCT organization_id FROM bom_components WHERE part_number = 'RR-202609-W68GT36Q' LOOP
    FOR r IN SELECT * FROM (VALUES
      ('panel_colour', 'Panel colour', 'colour', 1),
      ('handle_colour', 'Handle colour', 'colour', 2),
      ('grip_colour', 'Drawer grip colour', 'colour', 3),
      ('back_panel_colour', 'Back panel colour', 'colour', 4),
      ('wire_colour', 'Wire colour', 'colour', 5),
      ('hardware_finish', 'Hardware finish', 'colour', 6),
      ('handle_type', 'Handle type', 'type', 7),
      ('door_type', 'Door type', 'type', 8)
    ) AS t(key, label, kind, sort_order) LOOP
      INSERT INTO variant_attributes (organization_id, key, label, kind, sort_order)
      VALUES (org, r.key, r.label, r.kind, r.sort_order) ON CONFLICT (organization_id, key) DO NOTHING;
    END LOOP;
    FOR v IN SELECT * FROM (VALUES
      ('panel_colour', 'white', 'Snow White', 1), ('panel_colour', 'cashmere', 'Cashmere', 2), ('panel_colour', 'chinchilla_grey', 'Chinchilla Grey', 3),
      ('handle_colour', 'silver', 'Silver', 1), ('handle_colour', 'white', 'White', 2), ('handle_colour', 'black', 'Black', 3), ('handle_colour', 'gold', 'Gold', 4),
      ('grip_colour', 'silver', 'Silver', 1), ('grip_colour', 'white', 'White', 2),
      ('back_panel_colour', 'light_grey', 'Light Grey', 1),
      ('wire_colour', 'dark_grey', 'Dark Grey', 1),
      ('hardware_finish', 'silver', 'Silver', 1), ('hardware_finish', 'aluminium', 'Aluminium', 2), ('hardware_finish', 'white', 'White', 3),
      ('hardware_finish', 'opal', 'Opal', 4), ('hardware_finish', 'polished_steel', 'Polished steel', 5),
      ('handle_type', 'cutout', 'Cutout', 1), ('handle_type', 'knob', 'Knob', 2), ('handle_type', 'bar', 'Bar', 3), ('handle_type', 'none', 'No handle', 4),
      ('door_type', 'cutout', 'With cutout', 1), ('door_type', 'flat', 'Flat', 2)
    ) AS t(key, value, label, sort_order) LOOP
      SELECT id INTO a FROM variant_attributes WHERE organization_id = org AND key = v.key;
      INSERT INTO variant_attribute_values (organization_id, attribute_id, value, label, sort_order)
      VALUES (org, a, v.value, v.label, v.sort_order) ON CONFLICT (attribute_id, value) DO NOTHING;
    END LOOP;

    -- Every part with a colour on the sheet. Parts marked "no colour" keep {}.
    -- The door panels in the BOM today are the cutout doors (decision 4); the
    -- flat doors are new articles, created in phase 2.
    UPDATE bom_components c SET attributes = s.attrs::jsonb
      FROM (VALUES
    ('RR-202609-6YUHT58W', '{"panel_colour": "white"}'),
    ('RR-202609-34T7CJKW', '{"panel_colour": "white"}'),
    ('RR-202611-8C25W94Z', '{"panel_colour": "white"}'),
    ('RR-202611-2SWTQFSA', '{"panel_colour": "white"}'),
    ('RR-202611-CU5DRAXK', '{"panel_colour": "white"}'),
    ('RR-202611-KAX3RJ3A', '{"panel_colour": "white"}'),
    ('RR-202611-KTT4NN8V', '{"panel_colour": "white"}'),
    ('RR-202611-ALEL3CHR', '{"panel_colour": "white"}'),
    ('RR-202611-4AMNSK4J', '{"panel_colour": "white"}'),
    ('RR-202611-RJWMDA48', '{"panel_colour": "white"}'),
    ('RR-202609-SKLRVYC5', '{"panel_colour": "white"}'),
    ('RR-202609-RRZ24MBJ', '{"panel_colour": "white"}'),
    ('RR-202609-2XJV8PJK', '{"panel_colour": "white"}'),
    ('RR-202609-8QADT64A', '{"panel_colour": "white"}'),
    ('RR-202609-5TFEW7WH', '{"panel_colour": "white"}'),
    ('RR-202610-4P7X39HH', '{"door_type": "cutout", "panel_colour": "white"}'),
    ('RR-202609-AJPDGV6Q', '{"panel_colour": "white"}'),
    ('RR-202609-LVQGYNFJ', '{"panel_colour": "white"}'),
    ('RR-202609-7WSSCV56', '{"panel_colour": "white"}'),
    ('RR-202609-G26N4P8A', '{"panel_colour": "white"}'),
    ('RR-202609-LBG8Z7DY', '{"panel_colour": "white"}'),
    ('RR-202609-RY2CD364', '{"panel_colour": "white"}'),
    ('RR-202609-JKEDBREJ', '{"panel_colour": "white"}'),
    ('RR-202609-L325ZQQF', '{"panel_colour": "white"}'),
    ('RR-202609-T837SYTR', '{"panel_colour": "white"}'),
    ('RR-202609-W68GT36Q', '{"door_type": "cutout", "panel_colour": "white"}'),
    ('RR-202609-44FK4ZJK', '{"door_type": "cutout", "panel_colour": "white"}'),
    ('RR-202609-QVFJ5PSJ', '{"panel_colour": "white"}'),
    ('RR-202609-6KKHRFST', '{"panel_colour": "white"}'),
    ('RR-202609-3T39YDLW', '{"panel_colour": "white"}'),
    ('RR-202609-BC3QZGRD', '{"panel_colour": "white"}'),
    ('RR-202609-W5TK6ZGW', '{"panel_colour": "white"}'),
    ('RR-202609-7UCQ55KY', '{"panel_colour": "white"}'),
    ('RR-202609-VCE2BEZB', '{"panel_colour": "white"}'),
    ('RR-202609-NR298GGY', '{"panel_colour": "white"}'),
    ('RR-202609-LX72LX95', '{"door_type": "cutout", "panel_colour": "white"}'),
    ('RR-202609-4Y6HG8PL', '{"door_type": "cutout", "panel_colour": "white"}'),
    ('RR-202609-8VDLC4KG', '{"panel_colour": "white"}'),
    ('RR-202609-EAENZJBN', '{"panel_colour": "white"}'),
    ('RR-202609-ZVNBVUMX', '{"panel_colour": "white"}'),
    ('RR-202609-53YLCR7D', '{"panel_colour": "white"}'),
    ('RR-202609-297MRK8S', '{"handle_colour": "silver", "handle_type": "cutout"}'),
    ('RR-202609-GMGNL8JT', '{"handle_colour": "white", "handle_type": "cutout"}'),
    ('RR-202611-ZFYQ3S3N', '{"handle_colour": "black", "handle_type": "bar"}'),
    ('RR-202611-77LLEUGN', '{"handle_colour": "gold", "handle_type": "bar"}'),
    ('RR-202611-DRGJ9VCE', '{"handle_colour": "black", "handle_type": "knob"}'),
    ('RR-202611-S4ZHQME6', '{"handle_colour": "gold", "handle_type": "knob"}'),
    ('RR-202609-8FNSJ533', '{"grip_colour": "silver"}'),
    ('RR-202609-252VTB5Z', '{"grip_colour": "white"}'),
    ('RR-202609-8FY7V5M7', '{"back_panel_colour": "light_grey"}'),
    ('RR-202609-EYN3KY98', '{"back_panel_colour": "light_grey"}'),
    ('RR-202609-PELPX7XQ', '{"back_panel_colour": "light_grey"}'),
    ('RR-202609-ZAP8EQ3P', '{"back_panel_colour": "light_grey"}'),
    ('RR-202609-N9BW83WU', '{"back_panel_colour": "light_grey"}'),
    ('RR-202609-Y2NRPBKK', '{"back_panel_colour": "light_grey"}'),
    ('RR-202609-6XW2XT6P', '{"back_panel_colour": "light_grey"}'),
    ('RR-202609-MCKABHGC', '{"back_panel_colour": "light_grey"}'),
    ('RR-202609-XMDAR5HN', '{"back_panel_colour": "light_grey"}'),
    ('RR-202609-DTYJVE2E', '{"back_panel_colour": "light_grey"}'),
    ('RR-202609-DKGJPZFV', '{"back_panel_colour": "light_grey"}'),
    ('RR-202609-DY7DY2VG', '{"back_panel_colour": "light_grey"}'),
    ('RR-202611-E3TYLTRS', '{"wire_colour": "dark_grey"}'),
    ('RR-202611-MRJMNN6R', '{"wire_colour": "dark_grey"}'),
    ('RR-202610-A5BJBSZX', '{"hardware_finish": "silver"}'),
    ('RR-202610-3B7QUKVY', '{"hardware_finish": "aluminium"}'),
    ('RR-202609-ALVZKBQR', '{"hardware_finish": "white"}'),
    ('RR-202609-9K5ALEB9', '{"hardware_finish": "aluminium"}'),
    ('RR-202610-5Y2R96Q7', '{"hardware_finish": "aluminium"}'),
    ('RR-202610-6BSE99UJ', '{"hardware_finish": "silver"}'),
    ('RR-202610-WDN4ZF38', '{"hardware_finish": "aluminium"}'),
    ('RR-202609-S6SGGE5W', '{"hardware_finish": "white"}'),
    ('RR-202609-WQHWDTQ4', '{"hardware_finish": "aluminium"}'),
    ('RR-202610-SWFRQRBV', '{"hardware_finish": "opal"}'),
    ('RR-202610-5S4UDYFL', '{"hardware_finish": "silver"}'),
    ('RR-202610-B2DDJWDF', '{"hardware_finish": "aluminium"}'),
    ('RR-202609-LJHEDZUB', '{"hardware_finish": "aluminium"}'),
    ('RR-202609-UCGKWTMZ', '{"hardware_finish": "white"}'),
    ('RR-202609-S2BVETHJ', '{"hardware_finish": "polished_steel"}'),
    ('RR-202609-UB3W5M9T', '{"hardware_finish": "polished_steel"}'),
    ('RR-202609-MWLLCW6D', '{"hardware_finish": "polished_steel"}'),
    ('RR-202609-H7PVFJGA', '{"hardware_finish": "polished_steel"}'),
    ('RR-202610-X7G6CRRK', '{"panel_colour": "white"}'),
    ('RR-202610-NNNL9KBB', '{"panel_colour": "white"}'),
    ('RR-202610-CZSAUYAV', '{"panel_colour": "white"}'),
    ('RR-202610-K4XJYAG5', '{"panel_colour": "white"}'),
    ('RR-202609-VVAES5KL', '{"hardware_finish": "white"}')
      ) AS s(part_number, attrs)
     WHERE c.organization_id = org AND c.part_number = s.part_number;
    GET DIAGNOSTICS n = ROW_COUNT;
    RAISE NOTICE '0085: register seeded and % parts given their colour', n;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 6. The change log (0084) learns the new paths. After the seed above on
--    purpose: giving today's parts their colour changes no order's BOM.
CREATE OR REPLACE FUNCTION fn_bom_change_log_component() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    INSERT INTO bom_change_log (organization_id, kind, component_id) VALUES (OLD.organization_id, 'part', OLD.id);
    RETURN NULL;
  END IF;
  IF NEW.part_number IS DISTINCT FROM OLD.part_number
     OR NEW.unit_of_measure IS DISTINCT FROM OLD.unit_of_measure
     OR NEW.type IS DISTINCT FROM OLD.type
     OR NEW.is_stocked IS DISTINCT FROM OLD.is_stocked
     OR NEW.attributes IS DISTINCT FROM OLD.attributes
     OR NEW.variant_of_id IS DISTINCT FROM OLD.variant_of_id THEN
    INSERT INTO bom_change_log (organization_id, kind, component_id) VALUES (NEW.organization_id, 'part', NEW.id);
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_bom_change_log_edge ON bom_edges;
CREATE TRIGGER trg_bom_change_log_edge
  AFTER INSERT OR DELETE OR UPDATE OF parent_id, child_id, child_group_id, slot_sources, quantity, fitting_stage, variant_condition, is_reference, effective_to
  ON bom_edges FOR EACH ROW EXECUTE FUNCTION fn_bom_change_log_edge();

DROP TRIGGER IF EXISTS trg_bom_change_log_mapping ON planner_mappings;
CREATE TRIGGER trg_bom_change_log_mapping
  AFTER INSERT OR DELETE OR UPDATE OF source_type, source_key, match, target_component_id, is_active, quantity_rule, fixed_quantity
  ON planner_mappings FOR EACH ROW EXECUTE FUNCTION fn_bom_change_log_mapping();

-- A member joining, leaving or re-coded changes what every link to its family
-- picks: each assembly holding such a link is logged.
CREATE OR REPLACE FUNCTION fn_bom_change_log_member() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record;
BEGIN
  r := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  INSERT INTO bom_change_log (organization_id, kind, component_id)
  SELECT DISTINCT e.organization_id, 'link', e.parent_id
    FROM bom_edges e
   WHERE e.effective_to IS NULL
     AND (e.child_group_id = r.group_id OR (TG_OP = 'UPDATE' AND e.child_group_id = OLD.group_id));
  RETURN NULL;
END $$;
CREATE TRIGGER trg_bom_change_log_member
  AFTER INSERT OR DELETE OR UPDATE OF group_id, component_id, variant_value ON component_variant_members
  FOR EACH ROW EXECUTE FUNCTION fn_bom_change_log_member();

COMMENT ON COLUMN bom_components.attributes IS 'Colour role(s) and other variant attributes of this article, from the register (0085). Read this, never the name.';
COMMENT ON COLUMN bom_components.variant_of_id IS 'A stocked assembly built ahead in one combination: its generic assembly (0085).';
COMMENT ON COLUMN bom_edges.child_group_id IS 'A link to a family instead of a part; the resolver (v4) picks the member (0085).';
COMMENT ON COLUMN bom_edges.slot_sources IS 'Per family attribute: {"key": color|handle_type|handle_color} | {"fixed": value} | {"rule": name} | {"parent": attribute} (0085).';
COMMENT ON COLUMN planner_mappings.match IS 'exact: the whole key. base: the key without its colour and handle tokens; an exact mapping wins (0085).';
