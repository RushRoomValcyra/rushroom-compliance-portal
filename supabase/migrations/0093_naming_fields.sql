-- 0093 — Names built from fields, step 1: the fields, the lists, nothing renamed.
-- ============================================================================
-- Decided by Matte 2026-12-08 (Claude Doc "Names built from fields",
-- https://claude.ai/artifact/XWPM8wN7p8PNrQXDZsCVH3, guards 1-3 and the seven
-- pre-build items). docs/BOM_CONSISTENCY.md §8.
--
-- A part's name is built from fields:
--   Series · Size · Position · Type · Item · Dimensions · Variant - values
-- and a Prepared assembly's name from the main part it prepares. This migration
-- only adds the places to record those fields and the short admin lists they
-- pick from. No component, link, mapping, member or name changes, so every
-- storefront key resolves exactly as before and no order line is touched.
--
--   1. naming_series: a size series. Each has its own S, M, L (and XS, XL …).
--      The default series (today's wardrobe) has no code and adds no word.
--   2. naming_sizes: one label per standard module of a series (W × D × H).
--      A label never changes meaning: never renamed, never re-measured.
--   3. naming_terms: the Position and Type words. Never renamed (retire and add).
--   4. part_types.drawn: the Item list is the part types; Items that are not
--      drawn (Drawer Set, LED Profile Set …) stay out of Drawing Templates.
--   5. bom_components: the naming fields, the main part of a Prepared assembly
--      and the supplier's own description.
--
-- New tables carry organization_id and are in TENANT_TABLES (_shared/tenant.ts).
-- The name fields are not in the 0084 change log (it logs part number, unit,
-- type and stocking only), so filling them flags no open order line.

-- ---------------------------------------------------------------------------
-- 1. Size series
CREATE TABLE IF NOT EXISTS naming_series (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  code             text CHECK (code IS NULL OR code ~ '^[A-Z][A-Z0-9]{0,5}$'),
  name             text NOT NULL CHECK (length(btrim(name)) > 0),
  is_default       boolean NOT NULL DEFAULT false,
  sort_order       integer NOT NULL DEFAULT 100,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  -- The default series is the one whose code is left out of names.
  CHECK (is_default = (code IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS naming_series_org_code ON naming_series (organization_id, code) WHERE code IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS naming_series_org_default ON naming_series (organization_id) WHERE is_default;
ALTER TABLE naming_series ENABLE ROW LEVEL SECURITY;
CREATE POLICY deny_all ON naming_series FOR ALL USING (false);

-- ---------------------------------------------------------------------------
-- 2. Sizes: one label = one standard module of its series
CREATE TABLE IF NOT EXISTS naming_sizes (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  series_id        uuid NOT NULL REFERENCES naming_series(id) ON DELETE CASCADE,
  label            text NOT NULL CHECK (label ~ '^([0-9]*X+[SL]|[SML])$'),
  width_mm         integer NOT NULL CHECK (width_mm > 0),
  depth_mm         integer NOT NULL CHECK (depth_mm > 0),
  height_mm        integer NOT NULL CHECK (height_mm > 0),
  sort_order       integer NOT NULL DEFAULT 100,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (series_id, label)
);
ALTER TABLE naming_sizes ENABLE ROW LEVEL SECURITY;
CREATE POLICY deny_all ON naming_sizes FOR ALL USING (false);

-- ---------------------------------------------------------------------------
-- 3. Position and Type words
CREATE TABLE IF NOT EXISTS naming_terms (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  kind             text NOT NULL CHECK (kind IN ('position', 'type')),
  label            text NOT NULL CHECK (label ~ '^[A-Z0-9][A-Za-z0-9/-]*( [A-Za-z0-9/-]+)*$' AND length(label) <= 40),
  sort_order       integer NOT NULL DEFAULT 100,
  retired_at       timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS naming_terms_org_kind_label ON naming_terms (organization_id, kind, lower(label));
ALTER TABLE naming_terms ENABLE ROW LEVEL SECURITY;
CREATE POLICY deny_all ON naming_terms FOR ALL USING (false);

-- Every name word means one thing (guard 2): a size is never renamed or
-- re-measured, a term never renamed. A wrong word is retired and a new one added.
CREATE OR REPLACE FUNCTION fn_naming_word_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.label IS DISTINCT FROM OLD.label THEN
    RAISE EXCEPTION '%: the word % is never renamed', TG_TABLE_NAME, OLD.label USING ERRCODE = '23514';
  END IF;
  IF TG_TABLE_NAME = 'naming_sizes' AND (NEW.width_mm, NEW.depth_mm, NEW.height_mm, NEW.series_id)
     IS DISTINCT FROM (OLD.width_mm, OLD.depth_mm, OLD.height_mm, OLD.series_id) THEN
    RAISE EXCEPTION 'naming_sizes: % always means the same module', OLD.label USING ERRCODE = '23514';
  END IF;
  IF TG_TABLE_NAME = 'naming_terms' AND NEW.kind IS DISTINCT FROM OLD.kind THEN
    RAISE EXCEPTION 'naming_terms: % keeps its kind', OLD.label USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_naming_sizes_immutable ON naming_sizes;
CREATE TRIGGER trg_naming_sizes_immutable BEFORE UPDATE ON naming_sizes
  FOR EACH ROW EXECUTE FUNCTION fn_naming_word_immutable();
DROP TRIGGER IF EXISTS trg_naming_terms_immutable ON naming_terms;
CREATE TRIGGER trg_naming_terms_immutable BEFORE UPDATE ON naming_terms
  FOR EACH ROW EXECUTE FUNCTION fn_naming_word_immutable();

-- A series code is never renamed either.
CREATE OR REPLACE FUNCTION fn_naming_series_code_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.code IS DISTINCT FROM OLD.code THEN
    RAISE EXCEPTION 'naming_series: the code % is never renamed', coalesce(OLD.code, '(none)') USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_naming_series_code ON naming_series;
CREATE TRIGGER trg_naming_series_code BEFORE UPDATE ON naming_series
  FOR EACH ROW EXECUTE FUNCTION fn_naming_series_code_immutable();

-- Series and size are one organisation.
CREATE OR REPLACE FUNCTION fn_naming_size_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM naming_series s WHERE s.id = NEW.series_id AND s.organization_id = NEW.organization_id) THEN
    RAISE EXCEPTION 'naming_sizes: series and size belong to different organisations' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_naming_size_check ON naming_sizes;
CREATE TRIGGER trg_naming_size_check BEFORE INSERT ON naming_sizes
  FOR EACH ROW EXECUTE FUNCTION fn_naming_size_check();

-- ---------------------------------------------------------------------------
-- 4. Item = part type. Items nobody draws stay out of Drawing Templates.
ALTER TABLE part_types ADD COLUMN IF NOT EXISTS drawn boolean NOT NULL DEFAULT true;

-- ---------------------------------------------------------------------------
-- 5. The naming fields on a part or assembly
ALTER TABLE bom_components
  ADD COLUMN IF NOT EXISTS name_series_id       uuid REFERENCES naming_series(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS name_size_id         uuid REFERENCES naming_sizes(id)  ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS name_position_id     uuid REFERENCES naming_terms(id)  ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS name_type_id         uuid REFERENCES naming_terms(id)  ON DELETE RESTRICT,
  -- The module the part is made for, when it is not the size's standard
  -- (D380 for a shallow carcass). Never the panel's own measurement.
  ADD COLUMN IF NOT EXISTS module_depth_mm      integer CHECK (module_depth_mm > 0),
  ADD COLUMN IF NOT EXISTS module_height_mm     integer CHECK (module_height_mm > 0),
  -- Required when two geometries would otherwise build the same name (guard 1).
  ADD COLUMN IF NOT EXISTS name_variant         text CHECK (name_variant IS NULL OR name_variant ~ '^[A-Z0-9][A-Za-z0-9/-]*( [A-Za-z0-9/-]+)*$'),
  -- A Prepared assembly names itself after the part it prepares.
  ADD COLUMN IF NOT EXISTS main_component_id    uuid REFERENCES bom_components(id) ON DELETE RESTRICT,
  -- The supplier's own words for a bought part. Never part of the name.
  ADD COLUMN IF NOT EXISTS supplier_description text;
ALTER TABLE bom_components DROP CONSTRAINT IF EXISTS bom_components_main_not_self;
ALTER TABLE bom_components ADD CONSTRAINT bom_components_main_not_self CHECK (main_component_id IS DISTINCT FROM id);

-- The fields point at the right kind of word in the same organisation, and a
-- size belongs to the series. A part with a size and no series takes the default.
CREATE OR REPLACE FUNCTION fn_bom_naming_fields_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s_series uuid;
BEGIN
  IF NEW.name_size_id IS NOT NULL THEN
    SELECT series_id INTO s_series FROM naming_sizes WHERE id = NEW.name_size_id AND organization_id = NEW.organization_id;
    IF s_series IS NULL THEN
      RAISE EXCEPTION 'bom_components: size not found in this organisation' USING ERRCODE = '23514';
    END IF;
    IF NEW.name_series_id IS NULL THEN
      NEW.name_series_id := s_series;
    ELSIF NEW.name_series_id <> s_series THEN
      RAISE EXCEPTION 'bom_components: the size belongs to another series' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.name_series_id IS NOT NULL AND NOT EXISTS
     (SELECT 1 FROM naming_series WHERE id = NEW.name_series_id AND organization_id = NEW.organization_id) THEN
    RAISE EXCEPTION 'bom_components: series not found in this organisation' USING ERRCODE = '23514';
  END IF;
  IF NEW.name_position_id IS NOT NULL AND NOT EXISTS
     (SELECT 1 FROM naming_terms WHERE id = NEW.name_position_id AND organization_id = NEW.organization_id AND kind = 'position') THEN
    RAISE EXCEPTION 'bom_components: position must be a Position word' USING ERRCODE = '23514';
  END IF;
  IF NEW.name_type_id IS NOT NULL AND NOT EXISTS
     (SELECT 1 FROM naming_terms WHERE id = NEW.name_type_id AND organization_id = NEW.organization_id AND kind = 'type') THEN
    RAISE EXCEPTION 'bom_components: type must be a Type word' USING ERRCODE = '23514';
  END IF;
  IF NEW.main_component_id IS NOT NULL AND NOT EXISTS
     (SELECT 1 FROM bom_components WHERE id = NEW.main_component_id AND organization_id = NEW.organization_id) THEN
    RAISE EXCEPTION 'bom_components: main part not found in this organisation' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_bom_naming_fields_check ON bom_components;
CREATE TRIGGER trg_bom_naming_fields_check
  BEFORE INSERT OR UPDATE OF name_series_id, name_size_id, name_position_id, name_type_id, main_component_id, organization_id
  ON bom_components FOR EACH ROW EXECUTE FUNCTION fn_bom_naming_fields_check();

CREATE INDEX IF NOT EXISTS bom_components_main_component ON bom_components (main_component_id) WHERE main_component_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 6. Seed per organisation that has components: the wardrobe series (no code),
--    its S, M and L modules, and the Position and Type words in use today.
DO $$
DECLARE org uuid; ser uuid;
BEGIN
  FOR org IN SELECT DISTINCT organization_id FROM bom_components LOOP
    INSERT INTO naming_series (organization_id, code, name, is_default, sort_order)
    SELECT org, NULL, 'VALCYRA Wardrobe', true, 10
     WHERE NOT EXISTS (SELECT 1 FROM naming_series WHERE organization_id = org AND is_default);
    SELECT id INTO ser FROM naming_series WHERE organization_id = org AND is_default;

    INSERT INTO naming_sizes (organization_id, series_id, label, width_mm, depth_mm, height_mm, sort_order)
    VALUES (org, ser, 'S', 400, 580, 2314, 10), (org, ser, 'M', 600, 580, 2314, 20), (org, ser, 'L', 800, 580, 2314, 30)
    ON CONFLICT (series_id, label) DO NOTHING;

    INSERT INTO naming_terms (organization_id, kind, label, sort_order)
    SELECT org, t.kind, t.label, t.sort_order
      FROM (VALUES ('position', 'Left', 10), ('position', 'Right', 20), ('position', 'Middle', 30),
                   ('position', 'Left/Right', 40), ('position', 'Top', 50), ('position', 'Bottom', 60),
                   ('type', 'Flat', 10), ('type', 'Cutout', 20), ('type', 'Fixed', 30),
                   ('type', 'Removable', 40), ('type', 'LED', 50), ('type', 'Recessed', 60)) AS t(kind, label, sort_order)
     WHERE NOT EXISTS (SELECT 1 FROM naming_terms n WHERE n.organization_id = org AND n.kind = t.kind AND lower(n.label) = lower(t.label));
  END LOOP;
END $$;
