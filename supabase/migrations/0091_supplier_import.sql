-- 0091 — Supplier import: OEM numbers, suppliers and costs from a supplier's sheet (functions only).
-- ============================================================================
-- Matte 2026-12-08 ("continue with the build"; "I don't have supplier article
-- numbers? you mean OEM?"). docs/PLANNER_MAPPINGS.md "Supplier import".
--
-- 1. supplier_import_save(p_org, p_items, p_user): the whole save of one
--    import, one transaction. Each item is one article:
--      { component_id, oem_number?, supplier_id?, supplier_name?,
--        unit_cost?, unit_currency?, cost_supplier_id?, cost_supplier_name? }
--    A key that is missing leaves the value alone; nothing is cleared.
--      oem_number  → component_metadata.manufacturer_part_number (the OEM number)
--      supplier_id → component_metadata.preferred_supplier_id (+ the register's name)
--      unit_cost   → component_costs, kind 'actual' (transport and customs kept;
--                    the 0049 trigger writes the cost history)
--    The preview (portal-api previewSupplierImport, _shared/supplier-import-core.mjs)
--    builds the items and shows the end-to-end impact; the save rebuilds them
--    and refuses on a different fingerprint. This function checks the rules
--    again, so a stale or hand-made call cannot break them.
--
-- 2. An article is ready to buy with an OEM number OR a supplier part number,
--    and a cost (Matte's card, 2026-12-08). variant_article_facts and
--    variant_family_list's count read both numbers. The state is still called
--    no_supplier_no in the API; the screens say "Needs OEM no.".
--
-- Nothing in the BOM moves: no link, mapping, attribute or lifecycle changes,
-- so no key resolves differently and bom_change_log gets nothing. A cost
-- reaches Order Operations when it resolves a line (unit_cost per entry, v3+).
-- Re-runnable.

CREATE OR REPLACE FUNCTION supplier_import_save(p_org uuid, p_items jsonb, p_user uuid)
RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  it    jsonb;
  comp  record;
  sup   record;
  sup_id    uuid;
  sup_name  text;
  csup_id   uuid;
  csup_name text;
  n_oem int := 0;
  n_sup int := 0;
  n_cost int := 0;
  cur   text;
  amt   numeric;
BEGIN
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'BOM_RULE: nothing to save';
  END IF;
  IF jsonb_array_length(p_items) > 2000 THEN RAISE EXCEPTION 'BOM_RULE: at most 2000 articles in one import'; END IF;

  FOR it IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    SELECT id, name, lifecycle_status INTO comp FROM bom_components
     WHERE id = (it->>'component_id')::uuid AND organization_id = p_org;
    IF NOT FOUND THEN RAISE EXCEPTION 'BOM_RULE: an article in the import was not found'; END IF;
    IF comp.lifecycle_status IN ('inactive', 'replaced') THEN
      RAISE EXCEPTION 'BOM_RULE: % is %, so the import does not change it', comp.name, comp.lifecycle_status;
    END IF;

    sup_id := NULL; sup_name := NULL;
    IF it ? 'supplier_id' THEN
      SELECT id, name, status INTO sup FROM suppliers WHERE id = (it->>'supplier_id')::uuid AND organization_id = p_org;
      IF NOT FOUND THEN RAISE EXCEPTION 'BOM_RULE: the supplier for % is not in the register', comp.name; END IF;
      IF sup.status = 'inactive' THEN RAISE EXCEPTION 'BOM_RULE: % is inactive in the register', sup.name; END IF;
      sup_id := sup.id; sup_name := sup.name;
    END IF;
    IF it ? 'oem_number' AND (nullif(btrim(it->>'oem_number'), '') IS NULL OR length(it->>'oem_number') > 120) THEN
      RAISE EXCEPTION 'BOM_RULE: the OEM number for % must be 1 to 120 characters', comp.name;
    END IF;

    IF it ? 'oem_number' OR it ? 'supplier_id' THEN
      INSERT INTO component_metadata (organization_id, component_id, manufacturer_part_number,
                                      preferred_supplier_id, preferred_supplier_name, updated_at)
      VALUES (p_org, comp.id,
              CASE WHEN it ? 'oem_number' THEN btrim(it->>'oem_number') END,
              CASE WHEN it ? 'supplier_id' THEN sup_id END,
              CASE WHEN it ? 'supplier_id' THEN sup_name END,
              now())
      ON CONFLICT (component_id) DO UPDATE SET
        manufacturer_part_number = CASE WHEN it ? 'oem_number' THEN EXCLUDED.manufacturer_part_number
                                        ELSE component_metadata.manufacturer_part_number END,
        preferred_supplier_id    = CASE WHEN it ? 'supplier_id' THEN EXCLUDED.preferred_supplier_id
                                        ELSE component_metadata.preferred_supplier_id END,
        preferred_supplier_name  = CASE WHEN it ? 'supplier_id' THEN EXCLUDED.preferred_supplier_name
                                        ELSE component_metadata.preferred_supplier_name END,
        updated_at = now();
      IF it ? 'oem_number' THEN n_oem := n_oem + 1; END IF;
      IF it ? 'supplier_id' THEN n_sup := n_sup + 1; END IF;
    END IF;

    IF it ? 'unit_cost' THEN
      amt := (it->>'unit_cost')::numeric;
      cur := it->>'unit_currency';
      IF amt IS NULL OR amt < 0 THEN RAISE EXCEPTION 'BOM_RULE: the cost for % must be 0 or more', comp.name; END IF;
      IF cur IS NULL OR cur NOT IN ('SEK', 'EUR', 'USD', 'PLN') THEN
        RAISE EXCEPTION 'BOM_RULE: the currency for % must be SEK, EUR, USD or PLN', comp.name;
      END IF;
      csup_id := NULL; csup_name := NULL;
      IF nullif(it->>'cost_supplier_id', '') IS NOT NULL THEN
        SELECT id, name INTO csup_id, csup_name FROM suppliers WHERE id = (it->>'cost_supplier_id')::uuid AND organization_id = p_org;
        IF NOT FOUND THEN RAISE EXCEPTION 'BOM_RULE: the supplier of the cost for % is not in the register', comp.name; END IF;
      END IF;
      INSERT INTO component_costs (organization_id, component_id, kind, unit_cost, unit_currency,
                                   supplier_id, supplier_name, quoted_on, source_note, updated_at, updated_by)
      VALUES (p_org, comp.id, 'actual', amt, cur, csup_id, csup_name, current_date, 'Supplier import', now(), p_user)
      ON CONFLICT (organization_id, component_id, kind) DO UPDATE SET
        unit_cost = EXCLUDED.unit_cost, unit_currency = EXCLUDED.unit_currency,
        supplier_id = coalesce(EXCLUDED.supplier_id, component_costs.supplier_id),
        supplier_name = CASE WHEN EXCLUDED.supplier_id IS NOT NULL THEN EXCLUDED.supplier_name ELSE component_costs.supplier_name END,
        quoted_on = EXCLUDED.quoted_on, source_note = EXCLUDED.source_note,
        source_document_version_id = NULL, evidence = NULL,
        updated_at = now(), updated_by = EXCLUDED.updated_by;
      n_cost := n_cost + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object('articles', jsonb_array_length(p_items), 'oem_numbers', n_oem, 'suppliers', n_sup, 'costs', n_cost);
END $$;

-- 2. Ready to buy: an OEM number or a supplier part number, and a cost.
CREATE OR REPLACE FUNCTION variant_article_facts(p_org uuid)
RETURNS TABLE (component_id uuid, has_supplier_no boolean, has_cost boolean)
LANGUAGE sql STABLE AS $$
  SELECT c.id,
         EXISTS (SELECT 1 FROM component_metadata m WHERE m.component_id = c.id
                    AND (nullif(btrim(m.supplier_part_number), '') IS NOT NULL
                         OR nullif(btrim(m.manufacturer_part_number), '') IS NOT NULL)),
         EXISTS (SELECT 1 FROM component_costs k WHERE k.component_id = c.id AND k.unit_cost > 0)
    FROM bom_components c
   WHERE c.organization_id = p_org
     AND c.id IN (SELECT component_id FROM component_variant_members WHERE organization_id = p_org)
$$;

-- The families list counts the same way (0088's function, only the `sup` line changed).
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
           WHERE organization_id = p_org AND (nullif(btrim(supplier_part_number), '') IS NOT NULL
                                              OR nullif(btrim(manufacturer_part_number), '') IS NOT NULL)),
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

