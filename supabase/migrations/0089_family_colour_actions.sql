-- 0089 — Variants at scale, phase 3: change a family's colours (functions only).
-- ============================================================================
-- Matte 2026-12-07 ("go"), after phases 1 and 2 (0088). Design: Claude Doc
-- "Variants at scale" (https://claude.ai/artifact/NC1hM4AHeC6J2JwX4RjMmq),
-- section "Actions: one per change". docs/PLANNER_MAPPINGS.md "Variants at
-- scale, phase 3".
--
-- One database function is the whole save, so an action is one transaction:
--
--   variant_family_save(p_org, p_family, p_offer, p_articles, p_user)
--     p_offer    { value_id, status } or null: the family's offer of one value
--                becomes planned, active or phasing_out (Add colour, Phase out)
--     p_articles [{ group_id, template_id, name, attributes }]: new articles,
--                one per missing cell (Add colour, Create missing). Each is a
--                copy of a sibling in the same row (template_id) with the new
--                attributes and a generated name, and becomes a member of the
--                geometry's variant group.
--
-- The preview (portal-api previewVariantChange, _shared/variant-change-core.mjs)
-- plans the articles and shows every live key before and after; the save
-- recomputes it and refuses on a different fingerprint. This function checks
-- the rules again, so a stale or hand-made call cannot break them:
--   - the group is one of the family's geometries;
--   - the template is a live member of that group;
--   - the new attributes differ from the template's only in attributes the
--     group varies by, and every value is offered by the family (planned or
--     active, counting p_offer);
--   - the 0085 triggers hold the rest (register values, one member per
--     combination).
-- Nothing is deleted and no link or mapping changes. New articles reach
-- Order Operations through bom_change_log like any other component.

CREATE OR REPLACE FUNCTION variant_family_save(
  p_org      uuid,
  p_family   uuid,
  p_offer    jsonb,
  p_articles jsonb,
  p_user     uuid)
RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  fam    record;
  val    record;
  a      jsonb;
  tpl    record;
  grp    record;
  k      text;
  v      text;
  pn     text;
  new_id uuid;
  st     text;
  out    jsonb := '[]'::jsonb;
  offer_out jsonb := NULL;
BEGIN
  SELECT * INTO fam FROM product_families WHERE id = p_family AND organization_id = p_org;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOM_RULE: the product family was not found'; END IF;
  IF fam.status = 'retired' THEN RAISE EXCEPTION 'BOM_RULE: % is retired', fam.name; END IF;

  -- 1. The offer
  IF p_offer IS NOT NULL AND jsonb_typeof(p_offer) = 'object' THEN
    st := p_offer ->> 'status';
    IF st NOT IN ('planned', 'active', 'phasing_out') THEN
      RAISE EXCEPTION 'BOM_RULE: an offer is planned, active or phasing out here';
    END IF;
    SELECT v2.*, a2.key AS attr_key INTO val
      FROM variant_attribute_values v2 JOIN variant_attributes a2 ON a2.id = v2.attribute_id
     WHERE v2.id = (p_offer ->> 'value_id')::uuid AND a2.organization_id = p_org;
    IF NOT FOUND THEN RAISE EXCEPTION 'BOM_RULE: the value was not found in the register'; END IF;
    IF val.retired_at IS NOT NULL AND st <> 'phasing_out' THEN
      RAISE EXCEPTION 'BOM_RULE: % is retired in the register', val.label;
    END IF;
    INSERT INTO product_family_offers (organization_id, family_id, attribute_value_id, status, changed_at, changed_by)
    VALUES (p_org, p_family, val.id, st, now(), p_user)
    ON CONFLICT (family_id, attribute_value_id)
      DO UPDATE SET status = EXCLUDED.status, changed_at = now(), changed_by = EXCLUDED.changed_by
       WHERE product_family_offers.status IS DISTINCT FROM EXCLUDED.status;
    offer_out := jsonb_build_object('value', val.value, 'attribute', val.attr_key, 'status', st);
  END IF;

  -- 2. The articles
  IF p_articles IS NOT NULL AND jsonb_typeof(p_articles) = 'array' THEN
    FOR a IN SELECT * FROM jsonb_array_elements(p_articles) LOOP
      IF coalesce(btrim(a ->> 'name'), '') = '' OR jsonb_typeof(a -> 'attributes') <> 'object' THEN
        RAISE EXCEPTION 'BOM_RULE: each new article needs a name and attributes';
      END IF;
      SELECT g.* INTO grp FROM component_variant_groups g
        JOIN product_family_groups fg ON fg.group_id = g.id AND fg.family_id = p_family
       WHERE g.id = (a ->> 'group_id')::uuid AND g.organization_id = p_org;
      IF NOT FOUND THEN RAISE EXCEPTION 'BOM_RULE: a geometry is not in %; open the dialog again', fam.name; END IF;
      SELECT c.* INTO tpl FROM bom_components c
        JOIN component_variant_members m ON m.component_id = c.id AND m.group_id = grp.id
       WHERE c.id = (a ->> 'template_id')::uuid AND c.organization_id = p_org
         AND c.lifecycle_status NOT IN ('inactive', 'replaced');
      IF NOT FOUND THEN RAISE EXCEPTION 'BOM_RULE: %: the article to copy is no longer in it; open the dialog again', grp.name; END IF;

      -- Only the attributes the geometry varies by may differ from the copy.
      FOR k IN SELECT jsonb_object_keys(tpl.attributes || (a -> 'attributes')) LOOP
        IF (tpl.attributes -> k) IS DISTINCT FROM (a -> 'attributes' -> k) AND NOT (k = ANY (grp.attributes)) THEN
          RAISE EXCEPTION 'BOM_RULE: %: % is not an attribute it varies by', grp.name, k;
        END IF;
      END LOOP;
      -- Every value it varies by is offered by the family (planned or active).
      FOREACH k IN ARRAY grp.attributes LOOP
        v := a -> 'attributes' ->> k;
        IF v IS NULL THEN RAISE EXCEPTION 'BOM_RULE: %: the new article has no %', grp.name, k; END IF;
        IF NOT EXISTS (
          SELECT 1 FROM product_family_offers o
            JOIN variant_attribute_values x ON x.id = o.attribute_value_id
            JOIN variant_attributes y ON y.id = x.attribute_id
           WHERE o.family_id = p_family AND y.key = k AND x.value = v AND o.status IN ('planned', 'active')) THEN
          RAISE EXCEPTION 'BOM_RULE: % does not offer % %', fam.name, k, v;
        END IF;
      END LOOP;

      LOOP  -- same format as addComponent: RR-YYYYMM-XXXXXXXX
        pn := 'RR-' || to_char(now(), 'YYYYMM') || '-' ||
              (SELECT string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + floor(random() * 32)::int, 1), '')
                 FROM generate_series(1, 8));
        EXIT WHEN NOT EXISTS (SELECT 1 FROM bom_components WHERE part_number = pn);
      END LOOP;
      INSERT INTO bom_components (organization_id, part_number, name, description, type, make_or_buy, unit_of_measure,
                                  lifecycle_status, category_id, part_type_id, attributes, is_stocked, notes,
                                  created_by, updated_by)
      VALUES (p_org, pn, btrim(a ->> 'name'), tpl.description, tpl.type, tpl.make_or_buy, tpl.unit_of_measure,
              'active', tpl.category_id, tpl.part_type_id, tpl.attributes || (a -> 'attributes'), tpl.is_stocked,
              format('Made for %s on the Variants page, from "%s" (%s)', fam.name, tpl.name, tpl.part_number),
              p_user, p_user)
      RETURNING id INTO new_id;
      INSERT INTO bom_component_versions (organization_id, component_id, revision, spec_summary, is_current)
      VALUES (p_org, new_id, 'A', 'Initial revision', true);
      -- The 0085 trigger refuses a second member with the same combination.
      INSERT INTO component_variant_members (organization_id, group_id, component_id)
      VALUES (p_org, grp.id, new_id);

      out := out || jsonb_build_object('id', new_id, 'part_number', pn, 'name', btrim(a ->> 'name'), 'group', grp.name);
    END LOOP;
  END IF;

  IF offer_out IS NULL AND jsonb_array_length(out) = 0 THEN
    RAISE EXCEPTION 'BOM_RULE: nothing to save';
  END IF;
  UPDATE product_families SET updated_at = now() WHERE id = p_family;
  RETURN jsonb_build_object('offer', offer_out, 'articles', out);
END $$;

REVOKE ALL ON FUNCTION variant_family_save(uuid, uuid, jsonb, jsonb, uuid) FROM PUBLIC, anon, authenticated;
