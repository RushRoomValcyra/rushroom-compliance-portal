-- 0090 — Variants at scale: retire a colour in a product family (function only).
-- ============================================================================
-- Matte 2026-12-07 ("go"), after phase 3 (0089). Design: Claude Doc "Variants
-- at scale" (https://claude.ai/artifact/NC1hM4AHeC6J2JwX4RjMmq), action
-- "Retire colour" and decision 6: allowed only when no open order line holds
-- an article of it. docs/PLANNER_MAPPINGS.md "Retire a colour".
--
--   variant_family_retire(p_org, p_family, p_value, p_articles, p_user)
--     the family's offer of p_value becomes retired, and each article in
--     p_articles goes inactive. The 0083 trigger then closes the links an
--     inactive article holds (closed_reason 'retired', kept in history), and
--     the 0009 trigger writes each article's history row.
--
-- The preview (portal-api previewVariantChange, _shared/family-change-core.mjs
-- planRetire) chooses the articles, shows every live key before and after,
-- and asks Order Operations for open lines holding the articles or the keys;
-- the save asks again and refuses on a different fingerprint. The database
-- cannot see Order Operations, so that check lives in portal-api only. This
-- function checks the rest again, so a stale or hand-made call cannot break it:
--   - the offer is planned or phasing out (an offered colour is phased out
--     first, so the storefront stops selling it);
--   - each article is live, carries the value, and is a member of one of the
--     family's geometries or a stocked variant of a generic that links one;
--   - no other family still sells the value (planned, active or phasing out)
--     through a geometry the article is in;
--   - no live assembly outside the list holds an article by a plain link.
-- Nothing is deleted. Costs, links and history stay.

CREATE OR REPLACE FUNCTION variant_family_retire(
  p_org      uuid,
  p_family   uuid,
  p_value    uuid,
  p_articles uuid[],
  p_user     uuid)
RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  fam   record;
  val   record;
  off   record;
  c     record;
  h     record;
  out   jsonb := '[]'::jsonb;
  ids   uuid[] := coalesce(p_articles, '{}');
BEGIN
  SELECT * INTO fam FROM product_families WHERE id = p_family AND organization_id = p_org;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOM_RULE: the product family was not found'; END IF;
  SELECT v2.*, a2.key AS attr_key INTO val
    FROM variant_attribute_values v2 JOIN variant_attributes a2 ON a2.id = v2.attribute_id
   WHERE v2.id = p_value AND a2.organization_id = p_org;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOM_RULE: the value was not found in the register'; END IF;
  SELECT * INTO off FROM product_family_offers
   WHERE family_id = p_family AND attribute_value_id = p_value FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOM_RULE: % does not offer %', fam.name, val.label; END IF;
  IF off.status = 'retired' THEN RAISE EXCEPTION 'BOM_RULE: % is already retired in %', val.label, fam.name; END IF;
  IF off.status = 'active' THEN
    RAISE EXCEPTION 'BOM_RULE: phase out % first, so the storefront stops selling it', val.label;
  END IF;

  FOR c IN SELECT * FROM bom_components WHERE id = ANY (ids) FOR UPDATE LOOP
    IF c.organization_id <> p_org OR c.lifecycle_status IN ('inactive', 'replaced') THEN
      RAISE EXCEPTION 'BOM_RULE: % is no longer live; open the dialog again', coalesce(c.part_number, c.name);
    END IF;
    IF (c.attributes ->> val.attr_key) IS DISTINCT FROM val.value THEN
      RAISE EXCEPTION 'BOM_RULE: % is not %', coalesce(c.part_number, c.name), val.label;
    END IF;
    IF NOT EXISTS (
         SELECT 1 FROM component_variant_members m
           JOIN product_family_groups fg ON fg.group_id = m.group_id AND fg.family_id = p_family
          WHERE m.component_id = c.id)
       AND NOT EXISTS (
         SELECT 1 FROM bom_edges e
           JOIN product_family_groups fg ON fg.group_id = e.child_group_id AND fg.family_id = p_family
          WHERE c.variant_of_id IS NOT NULL AND e.parent_id = c.variant_of_id AND e.effective_to IS NULL) THEN
      RAISE EXCEPTION 'BOM_RULE: % is not one of %''s articles', coalesce(c.part_number, c.name), fam.name;
    END IF;
    IF EXISTS (
         SELECT 1 FROM component_variant_members m
           JOIN product_family_groups fg ON fg.group_id = m.group_id AND fg.family_id <> p_family
           JOIN product_family_offers o ON o.family_id = fg.family_id AND o.attribute_value_id = p_value
          WHERE m.component_id = c.id AND o.status IN ('planned', 'active', 'phasing_out')) THEN
      RAISE EXCEPTION 'BOM_RULE: another family still sells % in %', coalesce(c.part_number, c.name), val.label;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM bom_components WHERE id = ANY (ids)) <> cardinality(ids) THEN
    RAISE EXCEPTION 'BOM_RULE: an article was not found; open the dialog again';
  END IF;

  SELECT p.part_number AS holder, x.part_number AS article INTO h
    FROM bom_edges e
    JOIN bom_components p ON p.id = e.parent_id
    JOIN bom_components x ON x.id = e.child_id
   WHERE e.child_id = ANY (ids) AND NOT (e.parent_id = ANY (ids))
     AND e.effective_to IS NULL AND coalesce(e.is_reference, false) = false
     AND p.lifecycle_status NOT IN ('inactive', 'replaced')
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'BOM_RULE: % holds % by a plain link; replace it there first', h.holder, h.article;
  END IF;

  UPDATE product_family_offers SET status = 'retired', changed_at = now(), changed_by = p_user WHERE id = off.id;
  -- The 0083 trigger closes the links each one holds; 0009 writes its history.
  UPDATE bom_components SET lifecycle_status = 'inactive', updated_at = now(), updated_by = p_user
   WHERE id = ANY (ids);
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'part_number', part_number, 'name', name) ORDER BY part_number), '[]')
    INTO out FROM bom_components WHERE id = ANY (ids);
  UPDATE product_families SET updated_at = now() WHERE id = p_family;
  RETURN jsonb_build_object('offer', jsonb_build_object('value', val.value, 'attribute', val.attr_key, 'status', 'retired'),
                            'articles', out);
END $$;

REVOKE ALL ON FUNCTION variant_family_retire(uuid, uuid, uuid, uuid[], uuid) FROM PUBLIC, anon, authenticated;
