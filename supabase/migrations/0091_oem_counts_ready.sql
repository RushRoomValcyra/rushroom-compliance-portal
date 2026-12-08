-- 0091 — OEM numbers count as ready to buy (functions only).
-- ============================================================================
-- Matte 2026-12-08: he has OEM numbers, not supplier part numbers, and types
-- them in by hand (Specifications tab, component_metadata.manufacturer_part_number).
-- His card: "Should OEM numbers you type in by hand count as ready in the grid?"
-- → "Yes". An article is ready to buy with an OEM number OR a supplier part
-- number, and a cost. variant_article_facts (0088) and variant_family_list's
-- `sup` count read both. The state is still called no_supplier_no in the API;
-- the screens say "Needs OEM no.".
--
-- Nothing in the BOM moves: no link, mapping, part or cost changes, so no key
-- resolves differently, no order line, pick or cost changes, and bom_change_log
-- gets nothing. Only the Variants screens' readiness counts change. Re-runnable.


-- Ready to buy: an OEM number or a supplier part number, and a cost.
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

