-- 0105_delete_component_guard.sql
-- Enforce: a part that was ever used (held by an assembly as a child, targeted
-- by an active mapping, or placed in a variant group) must be retired instead
-- of deleted. The same guard runs in the server (portal-api deleteComponent)
-- before any write; this trigger is the invariant backstop for every code path.
--
-- No new table, so nothing for TENANT_TABLES.

CREATE OR REPLACE FUNCTION fn_bom_component_delete_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  edge_count    integer;
  mapping_count integer;
  variant_count integer;
BEGIN
  -- Any link where this part was ever a child (open or historical) means it was used.
  SELECT count(*) INTO edge_count
    FROM bom_edges
   WHERE child_id = OLD.id AND organization_id = OLD.organization_id;
  IF edge_count > 0 THEN
    RAISE EXCEPTION 'BOM_RULE: retire it or replace it first; the part and its links stay';
  END IF;

  -- An active key still maps to this part.
  SELECT count(*) INTO mapping_count
    FROM planner_mappings
   WHERE target_component_id = OLD.id
     AND organization_id = OLD.organization_id
     AND is_active;
  IF mapping_count > 0 THEN
    RAISE EXCEPTION 'BOM_RULE: an active key points at this part; retire or remap it first';
  END IF;

  -- The part is a member of a variant group.
  SELECT count(*) INTO variant_count
    FROM component_variant_members
   WHERE component_id = OLD.id
     AND organization_id = OLD.organization_id;
  IF variant_count > 0 THEN
    RAISE EXCEPTION 'BOM_RULE: this part is in a variant group; remove it first';
  END IF;

  RETURN OLD;
END;
$$;

CREATE TRIGGER bom_component_delete_guard
  BEFORE DELETE ON bom_components
  FOR EACH ROW EXECUTE FUNCTION fn_bom_component_delete_guard();
