-- 0088 — Variants at scale, phase 1: product families, their geometries and offers.
-- ============================================================================
-- Decided by Matte 2026-12-07 (Claude Doc "Variants at scale: product families,
-- geometries and the colour grid", https://claude.ai/artifact/NC1hM4AHeC6J2JwX4RjMmq,
-- all nine recommendations approved). docs/PLANNER_MAPPINGS.md "Variants at scale".
--
-- Additive for everything the resolver reads: no link, mapping, member, part
-- attribute or assembly changes here, so every storefront key resolves exactly
-- as before (contract v1-v4). What changes:
--
--   1. The test product families "Model A" and "Model B" are deleted
--      (decision 1), with the one test work order, the one membership and the
--      one routing step that point at them.
--   2. The BOM node type product_family (PROP-015 "Dynamic BOM", 0 rows) is
--      retired, so "product family" means one thing (decision 7).
--   3. product_families gains code (never renamed), status and sort order.
--   4. product_family_groups: the geometries a family uses. A variant group is
--      one geometry (decision 2); a geometry can be shared by families.
--   5. product_family_offers: what a family is sold in, one row per attribute
--      value, planned -> active -> phasing_out -> retired (decision 3).
--   6. component_variant_groups gains code, name_template (phase 3 generates
--      member names from it, decision 4), part_type_id (its drawing template)
--      and column_attribute (the grid's columns).
--   7. Indexes and three read functions for the paged screens (phase 2).
--   8. Seed: "VALCYRA Wardrobe" with today's variant groups. Every value a
--      member carries is offered as active; Cashmere and Chinchilla Grey are
--      planned (model phase 4 needs their supplier article numbers first).
--
-- New tables carry organization_id and are in TENANT_TABLES (_shared/tenant.ts).

-- ---------------------------------------------------------------------------
-- 1. The test families (decision 1). Guarded by name, so a re-run or a copy
--    without them does nothing.
DO $$
DECLARE ids uuid[];
BEGIN
  SELECT coalesce(array_agg(id), '{}') INTO ids FROM product_families WHERE name IN ('Model A', 'Model B');
  IF cardinality(ids) > 0 THEN
    DELETE FROM work_order_steps      WHERE work_order_id IN (SELECT id FROM work_orders WHERE family_id = ANY (ids));
    DELETE FROM work_order_components WHERE work_order_id IN (SELECT id FROM work_orders WHERE family_id = ANY (ids));
    DELETE FROM work_orders           WHERE family_id = ANY (ids);
    DELETE FROM product_families      WHERE id = ANY (ids);   -- members and routing steps cascade
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Retire the node type product_family (decision 7).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM bom_components WHERE type = 'product_family') THEN
    RAISE EXCEPTION '0088: components of type product_family exist; retype them before retiring the type';
  END IF;
END $$;
ALTER TABLE bom_components DROP CONSTRAINT IF EXISTS bom_components_type_check;
ALTER TABLE bom_components ADD CONSTRAINT bom_components_type_check
  CHECK (type IN ('part', 'raw_material', 'sub_assembly', 'phantom_assembly', 'finished_good', 'spare_part'));

-- ---------------------------------------------------------------------------
-- 3. Product families
ALTER TABLE product_families
  ADD COLUMN IF NOT EXISTS code       text,
  ADD COLUMN IF NOT EXISTS status     text NOT NULL DEFAULT 'draft',
  ADD COLUMN IF NOT EXISTS sort_order integer NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
UPDATE product_families SET code = left(regexp_replace(regexp_replace(lower(name), '[^a-z0-9]+', '_', 'g'), '^_+|_+$', '', 'g'), 60)
 WHERE code IS NULL;
ALTER TABLE product_families ALTER COLUMN code SET NOT NULL;
ALTER TABLE product_families DROP CONSTRAINT IF EXISTS product_families_code_format;
ALTER TABLE product_families ADD CONSTRAINT product_families_code_format CHECK (code ~ '^[a-z][a-z0-9_]{0,59}$');
ALTER TABLE product_families DROP CONSTRAINT IF EXISTS product_families_status_check;
ALTER TABLE product_families ADD CONSTRAINT product_families_status_check
  CHECK (status IN ('draft', 'active', 'phasing_out', 'retired'));
CREATE UNIQUE INDEX IF NOT EXISTS product_families_org_code ON product_families (organization_id, code);

-- A code travels into screens, imports and later keys: never renamed.
CREATE OR REPLACE FUNCTION fn_code_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.code IS NOT NULL AND NEW.code IS DISTINCT FROM OLD.code THEN
    RAISE EXCEPTION '%: the code % is never renamed', TG_TABLE_NAME, OLD.code USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_product_families_code ON product_families;
CREATE TRIGGER trg_product_families_code BEFORE UPDATE OF code ON product_families
  FOR EACH ROW EXECUTE FUNCTION fn_code_immutable();

-- ---------------------------------------------------------------------------
-- 4. A family's geometries
CREATE TABLE IF NOT EXISTS product_family_groups (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  family_id       uuid NOT NULL REFERENCES product_families(id) ON DELETE CASCADE,
  group_id        uuid NOT NULL REFERENCES component_variant_groups(id) ON DELETE RESTRICT,
  sort_order      integer NOT NULL DEFAULT 100,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (family_id, group_id)
);
CREATE INDEX IF NOT EXISTS product_family_groups_group ON product_family_groups (group_id);
ALTER TABLE product_family_groups ENABLE ROW LEVEL SECURITY;
CREATE POLICY deny_all ON product_family_groups FOR ALL USING (false);

-- ---------------------------------------------------------------------------
-- 5. What a family is sold in
CREATE TABLE IF NOT EXISTS product_family_offers (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id    uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  family_id          uuid NOT NULL REFERENCES product_families(id) ON DELETE CASCADE,
  attribute_value_id uuid NOT NULL REFERENCES variant_attribute_values(id) ON DELETE RESTRICT,
  status             text NOT NULL DEFAULT 'planned'
                     CHECK (status IN ('planned', 'active', 'phasing_out', 'retired')),
  changed_at         timestamptz NOT NULL DEFAULT now(),
  changed_by         uuid REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (family_id, attribute_value_id)
);
CREATE INDEX IF NOT EXISTS product_family_offers_value ON product_family_offers (attribute_value_id);
ALTER TABLE product_family_offers ENABLE ROW LEVEL SECURITY;
CREATE POLICY deny_all ON product_family_offers FOR ALL USING (false);

-- Family, group, offer and value are one organisation.
CREATE OR REPLACE FUNCTION fn_product_family_link_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE f uuid; o uuid;
BEGIN
  SELECT organization_id INTO f FROM product_families WHERE id = NEW.family_id;
  IF TG_TABLE_NAME = 'product_family_groups' THEN
    SELECT organization_id INTO o FROM component_variant_groups WHERE id = NEW.group_id;
  ELSE
    SELECT a.organization_id INTO o FROM variant_attribute_values v JOIN variant_attributes a ON a.id = v.attribute_id
     WHERE v.id = NEW.attribute_value_id;
  END IF;
  IF f IS DISTINCT FROM NEW.organization_id OR o IS DISTINCT FROM NEW.organization_id THEN
    RAISE EXCEPTION '%: a family and what it links are in one organisation', TG_TABLE_NAME USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_product_family_groups_check ON product_family_groups;
CREATE TRIGGER trg_product_family_groups_check BEFORE INSERT OR UPDATE ON product_family_groups
  FOR EACH ROW EXECUTE FUNCTION fn_product_family_link_check();
DROP TRIGGER IF EXISTS trg_product_family_offers_check ON product_family_offers;
CREATE TRIGGER trg_product_family_offers_check BEFORE INSERT OR UPDATE ON product_family_offers
  FOR EACH ROW EXECUTE FUNCTION fn_product_family_link_check();

-- ---------------------------------------------------------------------------
-- 6. A variant group is a geometry
ALTER TABLE component_variant_groups
  ADD COLUMN IF NOT EXISTS code             text,
  ADD COLUMN IF NOT EXISTS name_template    text,
  ADD COLUMN IF NOT EXISTS part_type_id     uuid REFERENCES part_types(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS column_attribute text;
ALTER TABLE component_variant_groups DROP CONSTRAINT IF EXISTS component_variant_groups_code_format;
ALTER TABLE component_variant_groups ADD CONSTRAINT component_variant_groups_code_format
  CHECK (code IS NULL OR code ~ '^[a-z][a-z0-9_]{0,59}$');
CREATE UNIQUE INDEX IF NOT EXISTS component_variant_groups_org_code
  ON component_variant_groups (organization_id, code) WHERE code IS NOT NULL;
DROP TRIGGER IF EXISTS trg_variant_groups_code ON component_variant_groups;
CREATE TRIGGER trg_variant_groups_code BEFORE UPDATE OF code ON component_variant_groups
  FOR EACH ROW EXECUTE FUNCTION fn_code_immutable();

-- The column attribute is one the group varies by.
CREATE OR REPLACE FUNCTION fn_variant_group_column_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.column_attribute IS NOT NULL AND NOT (NEW.column_attribute = ANY (NEW.attributes)) THEN
    RAISE EXCEPTION 'variant_group: %: % is not an attribute it varies by', NEW.name, NEW.column_attribute USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_variant_group_column_check ON component_variant_groups;
CREATE TRIGGER trg_variant_group_column_check BEFORE INSERT OR UPDATE OF attributes, column_attribute ON component_variant_groups
  FOR EACH ROW EXECUTE FUNCTION fn_variant_group_column_check();

-- Codes and column attributes for today's groups.
UPDATE component_variant_groups g SET code = s.code
  FROM (SELECT id, left(regexp_replace(regexp_replace(lower(name), '[^a-z0-9]+', '_', 'g'), '^_+|_+$', '', 'g'), 60) AS code
          FROM component_variant_groups) s
 WHERE g.id = s.id AND g.code IS NULL AND s.code ~ '^[a-z]';
UPDATE component_variant_groups g SET column_attribute = coalesce(
    (SELECT 'panel_colour' WHERE 'panel_colour' = ANY (g.attributes)),
    (SELECT a.key FROM unnest(g.attributes) WITH ORDINALITY k(key, n)
       JOIN variant_attributes a ON a.organization_id = g.organization_id AND a.key = k.key
      WHERE a.kind = 'colour' ORDER BY k.n LIMIT 1),
    g.attributes[1])
 WHERE g.column_attribute IS NULL AND cardinality(g.attributes) > 0;

-- ---------------------------------------------------------------------------
-- 7. Indexes for search and the read functions
CREATE INDEX IF NOT EXISTS bom_components_name_trgm   ON bom_components USING gin (lower(name) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS bom_components_number_trgm ON bom_components USING gin (lower(part_number) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS bom_components_attributes  ON bom_components USING gin (attributes jsonb_path_ops);
CREATE INDEX IF NOT EXISTS component_variant_members_component ON component_variant_members (component_id);
CREATE INDEX IF NOT EXISTS component_metadata_component ON component_metadata (component_id);
CREATE INDEX IF NOT EXISTS component_costs_component ON component_costs (component_id);

-- One article's readiness: supplier number and a cost.
CREATE OR REPLACE FUNCTION variant_article_facts(p_org uuid)
RETURNS TABLE (component_id uuid, has_supplier_no boolean, has_cost boolean)
LANGUAGE sql STABLE AS $$
  SELECT c.id,
         EXISTS (SELECT 1 FROM component_metadata m WHERE m.component_id = c.id AND nullif(btrim(m.supplier_part_number), '') IS NOT NULL),
         EXISTS (SELECT 1 FROM component_costs k WHERE k.component_id = c.id AND k.unit_cost > 0)
    FROM bom_components c
   WHERE c.organization_id = p_org
     AND c.id IN (SELECT component_id FROM component_variant_members WHERE organization_id = p_org)
$$;

-- The families list, one page. Gap counts come from here; "needed now" comes
-- from the resolver (listVariantNeeds) and is filled in beside it.
CREATE OR REPLACE FUNCTION variant_family_list(p_org uuid, p_search text DEFAULT NULL, p_status text DEFAULT NULL,
                                               p_gaps_only boolean DEFAULT false, p_limit int DEFAULT 50, p_offset int DEFAULT 0)
RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH q AS (SELECT nullif(lower(btrim(coalesce(p_search, ''))), '') AS s),
  fam AS (
    SELECT pf.* FROM product_families pf, q
     WHERE pf.organization_id = p_org
       AND (p_status IS NULL OR pf.status = p_status)
       AND (q.s IS NULL
            OR lower(pf.name) LIKE '%' || q.s || '%' OR pf.code LIKE '%' || q.s || '%'
            OR EXISTS (SELECT 1 FROM product_family_groups fg JOIN component_variant_groups g ON g.id = fg.group_id
                        WHERE fg.family_id = pf.id AND lower(g.name) LIKE '%' || q.s || '%')
            OR EXISTS (SELECT 1 FROM product_family_groups fg JOIN component_variant_members m ON m.group_id = fg.group_id
                         JOIN bom_components c ON c.id = m.component_id
                        WHERE fg.family_id = pf.id AND (lower(c.name) LIKE '%' || q.s || '%' OR lower(c.part_number) LIKE '%' || q.s || '%')))
  ),
  arts AS (
    SELECT DISTINCT fg.family_id, c.id FROM fam
      JOIN product_family_groups fg ON fg.family_id = fam.id
      JOIN component_variant_members m ON m.group_id = fg.group_id
      JOIN bom_components c ON c.id = m.component_id AND c.lifecycle_status NOT IN ('inactive', 'replaced')
  ),
  sup AS (SELECT DISTINCT component_id FROM component_metadata
           WHERE organization_id = p_org AND nullif(btrim(supplier_part_number), '') IS NOT NULL),
  cost AS (SELECT DISTINCT component_id FROM component_costs WHERE organization_id = p_org AND unit_cost > 0),
  art_stats AS (
    SELECT a.family_id, count(*) AS articles,
           count(*) FILTER (WHERE s.component_id IS NULL) AS no_supplier_no,
           count(*) FILTER (WHERE k.component_id IS NULL) AS no_cost
      FROM arts a LEFT JOIN sup s ON s.component_id = a.id LEFT JOIN cost k ON k.component_id = a.id
     GROUP BY a.family_id
  ),
  geo AS (SELECT family_id, count(*) AS geometries FROM product_family_groups WHERE organization_id = p_org GROUP BY family_id),
  off AS (
    SELECT o.family_id,
           count(*) FILTER (WHERE o.status = 'active') AS offers_active,
           count(*) FILTER (WHERE o.status = 'planned') AS offers_planned,
           coalesce(jsonb_agg(x.label ORDER BY x.sort_order, x.label) FILTER (WHERE va.key = 'panel_colour' AND o.status IN ('active', 'planned')), '[]'::jsonb) AS panel_colours
      FROM product_family_offers o JOIN variant_attribute_values x ON x.id = o.attribute_value_id
      JOIN variant_attributes va ON va.id = x.attribute_id
     WHERE o.organization_id = p_org GROUP BY o.family_id
  ),
  rows AS (
    SELECT fam.id, fam.code, fam.name, fam.description, fam.status, fam.sort_order,
           coalesce(geo.geometries, 0) AS geometries,
           coalesce(off.offers_active, 0) AS offers_active, coalesce(off.offers_planned, 0) AS offers_planned,
           coalesce(off.panel_colours, '[]'::jsonb) AS panel_colours,
           coalesce(st.articles, 0) AS articles, coalesce(st.no_supplier_no, 0) AS no_supplier_no, coalesce(st.no_cost, 0) AS no_cost
      FROM fam LEFT JOIN geo ON geo.family_id = fam.id LEFT JOIN off ON off.family_id = fam.id
      LEFT JOIN art_stats st ON st.family_id = fam.id
  ),
  filtered AS (SELECT * FROM rows WHERE NOT p_gaps_only OR no_supplier_no > 0 OR no_cost > 0)
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM filtered),
    'rows', coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.sort_order, r.name)
                        FROM (SELECT * FROM filtered ORDER BY sort_order, name LIMIT least(greatest(p_limit, 1), 200) OFFSET greatest(p_offset, 0)) r), '[]'::jsonb))
$$;

-- One family's grid: offers, geometries and every member with its facts.
-- The browser lays the cells out (at most ~1,500 per family).
CREATE OR REPLACE FUNCTION variant_family_grid(p_org uuid, p_family uuid)
RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH facts AS (SELECT * FROM variant_article_facts(p_org))
  SELECT jsonb_build_object(
    'family', (SELECT jsonb_build_object('id', id, 'code', code, 'name', name, 'description', description, 'status', status)
                 FROM product_families WHERE id = p_family AND organization_id = p_org),
    'offers', coalesce((SELECT jsonb_agg(jsonb_build_object('attribute', a.key, 'value', v.value, 'label', v.label,
                                                            'status', o.status, 'sort_order', v.sort_order, 'changed_at', o.changed_at)
                                         ORDER BY a.sort_order, v.sort_order)
                          FROM product_family_offers o JOIN variant_attribute_values v ON v.id = o.attribute_value_id
                          JOIN variant_attributes a ON a.id = v.attribute_id
                         WHERE o.family_id = p_family AND o.organization_id = p_org), '[]'::jsonb),
    'geometries', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'id', g.id, 'code', g.code, 'name', g.name, 'attributes', to_jsonb(g.attributes),
        'column_attribute', g.column_attribute, 'part_type', pt.name,
        'members', coalesce((SELECT jsonb_agg(jsonb_build_object(
              'id', c.id, 'part_number', c.part_number, 'name', c.name, 'attributes', c.attributes,
              'lifecycle_status', c.lifecycle_status, 'is_stocked', c.is_stocked,
              'has_supplier_no', coalesce(f.has_supplier_no, false), 'has_cost', coalesce(f.has_cost, false))
              ORDER BY c.part_number)
            FROM component_variant_members m JOIN bom_components c ON c.id = m.component_id
            LEFT JOIN facts f ON f.component_id = c.id
           WHERE m.group_id = g.id), '[]'::jsonb))
        ORDER BY fg.sort_order, g.name)
      FROM product_family_groups fg JOIN component_variant_groups g ON g.id = fg.group_id
      LEFT JOIN part_types pt ON pt.id = g.part_type_id
     WHERE fg.family_id = p_family AND fg.organization_id = p_org), '[]'::jsonb))
$$;

-- The work list: articles in a family that are not ready, one page.
-- p_state: 'no_supplier_no' | 'no_cost' | NULL (either).
CREATE OR REPLACE FUNCTION variant_gap_list(p_org uuid, p_state text DEFAULT NULL, p_family uuid DEFAULT NULL,
                                            p_search text DEFAULT NULL, p_limit int DEFAULT 100, p_offset int DEFAULT 0)
RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH facts AS (SELECT * FROM variant_article_facts(p_org)),
  gaps AS (
    SELECT DISTINCT ON (c.id) c.id, c.part_number, c.name, c.attributes, c.is_stocked,
           g.id AS group_id, g.name AS group_name, pf.id AS family_id, pf.name AS family_name,
           NOT f.has_supplier_no AS no_supplier_no, NOT f.has_cost AS no_cost,
           (SELECT m.preferred_supplier_name FROM component_metadata m WHERE m.component_id = c.id LIMIT 1) AS supplier
      FROM product_family_groups fg
      JOIN product_families pf ON pf.id = fg.family_id
      JOIN component_variant_groups g ON g.id = fg.group_id
      JOIN component_variant_members mm ON mm.group_id = g.id
      JOIN bom_components c ON c.id = mm.component_id
      JOIN facts f ON f.component_id = c.id
     WHERE fg.organization_id = p_org
       AND c.lifecycle_status NOT IN ('inactive', 'replaced')
       AND (p_family IS NULL OR pf.id = p_family)
       AND (CASE p_state WHEN 'no_supplier_no' THEN NOT f.has_supplier_no
                         WHEN 'no_cost' THEN NOT f.has_cost
                         ELSE NOT f.has_supplier_no OR NOT f.has_cost END)
       AND (p_search IS NULL OR p_search = '' OR lower(c.name) LIKE '%' || lower(p_search) || '%'
            OR lower(c.part_number) LIKE '%' || lower(p_search) || '%' OR lower(g.name) LIKE '%' || lower(p_search) || '%')
     ORDER BY c.id, pf.sort_order, pf.name
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM gaps),
    'counts', jsonb_build_object('no_supplier_no', (SELECT count(*) FROM gaps WHERE no_supplier_no),
                                 'no_cost', (SELECT count(*) FROM gaps WHERE no_cost)),
    'rows', coalesce((SELECT jsonb_agg(to_jsonb(r)) FROM (
        SELECT * FROM gaps ORDER BY family_name, group_name, part_number
         LIMIT least(greatest(p_limit, 1), 500) OFFSET greatest(p_offset, 0)) r), '[]'::jsonb))
$$;

REVOKE ALL ON FUNCTION variant_article_facts(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION variant_family_list(uuid, text, text, boolean, int, int) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION variant_family_grid(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION variant_gap_list(uuid, text, uuid, text, int, int) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 8. Seed: VALCYRA Wardrobe, from the organisation that holds the variant groups.
DO $$
DECLARE org uuid; fam uuid;
BEGIN
  FOR org IN SELECT DISTINCT organization_id FROM component_variant_groups LOOP
    INSERT INTO product_families (organization_id, code, name, description, status, sort_order)
    VALUES (org, 'wardrobe', 'VALCYRA Wardrobe', 'The S, M and L wardrobe modules sold in VALCYRA Studio', 'active', 10)
    ON CONFLICT (organization_id, code) DO NOTHING;
    SELECT id INTO fam FROM product_families WHERE organization_id = org AND code = 'wardrobe';

    INSERT INTO product_family_groups (organization_id, family_id, group_id, sort_order)
    SELECT org, fam, g.id, (row_number() OVER (ORDER BY g.name))::int * 10
      FROM component_variant_groups g WHERE g.organization_id = org
    ON CONFLICT (family_id, group_id) DO NOTHING;

    -- Every value a live member carries, over the attributes its group varies by: active.
    INSERT INTO product_family_offers (organization_id, family_id, attribute_value_id, status)
    SELECT DISTINCT org, fam, v.id, 'active'
      FROM component_variant_groups g
      JOIN component_variant_members m ON m.group_id = g.id
      JOIN bom_components c ON c.id = m.component_id AND c.lifecycle_status NOT IN ('inactive', 'replaced')
      CROSS JOIN LATERAL unnest(g.attributes) AS k(key)
      JOIN variant_attributes a ON a.organization_id = org AND a.key = k.key
      JOIN variant_attribute_values v ON v.attribute_id = a.id AND v.value = c.attributes ->> k.key
     WHERE g.organization_id = org
    ON CONFLICT (family_id, attribute_value_id) DO NOTHING;

    -- The two colours the storefront sells but no article covers yet: planned.
    INSERT INTO product_family_offers (organization_id, family_id, attribute_value_id, status)
    SELECT org, fam, v.id, 'planned'
      FROM variant_attribute_values v JOIN variant_attributes a ON a.id = v.attribute_id
     WHERE a.organization_id = org AND a.key = 'panel_colour' AND v.value IN ('cashmere', 'chinchilla_grey')
    ON CONFLICT (family_id, attribute_value_id) DO NOTHING;
  END LOOP;
END $$;
