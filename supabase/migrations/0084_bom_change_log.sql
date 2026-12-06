-- 0084 — A log of every change that can alter an order's BOM (docs/BOM_IMPACT.md, "Orders after a change").
-- ============================================================================
-- Matte, 2026-12-05: "Have we covered every scenario for deletion/adding/changing
-- in the BOM including the storefront keys?" The audit found that an order line
-- in Order Operations never learns of a Gateway change once it has its BOM: the
-- impact panel lists the touched orders, and a person had to press Resolve again
-- on each. Changes made outside a dialog (a script, a database function, a
-- trigger such as 0083's) were not shown anywhere.
--
-- Now the database writes one row per change, whatever path makes it:
--   * bom_edges           insert, update, delete → the assembly (parent) whose contents changed
--   * bom_components      delete, or a change to part number, unit, type or pre-assembly
--                         (is_stocked) → the part itself
--   * component_routing_steps (a part's own operations, family_id null) → the part
--   * planner_mappings    insert, update, delete → the storefront key
--   * planner_catalog_entries storefront_only changed → the storefront key
-- Costs are left out on purpose: an order keeps the cost it resolved with.
--
-- Order Operations reads the log with listBomChanges (its service key), finds the
-- open lines whose BOM holds the part or an assembly above it, or whose
-- configuration holds the key, and flags them: lines not yet released resolve
-- again on their own, released ones wait for a person.
--
-- New table with organization_id: added to TENANT_TABLES in _shared/tenant.ts.

CREATE TABLE IF NOT EXISTS bom_change_log (
  id              bigserial PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  changed_at      timestamptz NOT NULL DEFAULT now(),
  kind            text NOT NULL CHECK (kind IN ('link', 'part', 'operation', 'mapping', 'storefront_only')),
  component_id    uuid,          -- no foreign key: a deleted part is logged too
  source_type     text,
  source_key      text,
  CHECK ((component_id IS NOT NULL) <> (source_key IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS bom_change_log_org_id ON bom_change_log (organization_id, id);

ALTER TABLE bom_change_log ENABLE ROW LEVEL SECURITY;
-- Deny-all like every table: only the edge function (service role) reads it.

COMMENT ON TABLE bom_change_log IS
  'One row per change that can alter an order BOM (0084). Read by Order Operations through listBomChanges to flag open order lines.';

-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_bom_change_log_edge() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    INSERT INTO bom_change_log (organization_id, kind, component_id) VALUES (OLD.organization_id, 'link', OLD.parent_id);
  END IF;
  IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND NEW.parent_id IS DISTINCT FROM OLD.parent_id) THEN
    INSERT INTO bom_change_log (organization_id, kind, component_id) VALUES (NEW.organization_id, 'link', NEW.parent_id);
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_bom_change_log_edge ON bom_edges;
CREATE TRIGGER trg_bom_change_log_edge
  AFTER INSERT OR DELETE OR UPDATE OF parent_id, child_id, quantity, fitting_stage, variant_condition, is_reference, effective_to
  ON bom_edges FOR EACH ROW EXECUTE FUNCTION fn_bom_change_log_edge();

-- ---------------------------------------------------------------------------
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
     OR NEW.is_stocked IS DISTINCT FROM OLD.is_stocked THEN
    INSERT INTO bom_change_log (organization_id, kind, component_id) VALUES (NEW.organization_id, 'part', NEW.id);
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_bom_change_log_component ON bom_components;
CREATE TRIGGER trg_bom_change_log_component
  AFTER UPDATE OR DELETE ON bom_components
  FOR EACH ROW EXECUTE FUNCTION fn_bom_change_log_component();

-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_bom_change_log_operation() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE r record;
BEGIN
  r := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  IF r.component_id IS NOT NULL AND r.family_id IS NULL THEN
    INSERT INTO bom_change_log (organization_id, kind, component_id) VALUES (r.organization_id, 'operation', r.component_id);
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_bom_change_log_operation ON component_routing_steps;
CREATE TRIGGER trg_bom_change_log_operation
  AFTER INSERT OR UPDATE OR DELETE ON component_routing_steps
  FOR EACH ROW EXECUTE FUNCTION fn_bom_change_log_operation();

-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_bom_change_log_mapping() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    INSERT INTO bom_change_log (organization_id, kind, source_type, source_key)
    VALUES (OLD.organization_id, 'mapping', OLD.source_type, OLD.source_key);
  END IF;
  IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND (NEW.source_type, NEW.source_key) IS DISTINCT FROM (OLD.source_type, OLD.source_key)) THEN
    INSERT INTO bom_change_log (organization_id, kind, source_type, source_key)
    VALUES (NEW.organization_id, 'mapping', NEW.source_type, NEW.source_key);
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_bom_change_log_mapping ON planner_mappings;
CREATE TRIGGER trg_bom_change_log_mapping
  AFTER INSERT OR DELETE OR UPDATE OF source_type, source_key, target_component_id, is_active, quantity_rule, fixed_quantity
  ON planner_mappings FOR EACH ROW EXECUTE FUNCTION fn_bom_change_log_mapping();

-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_bom_change_log_storefront_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.storefront_only IS DISTINCT FROM OLD.storefront_only THEN
    INSERT INTO bom_change_log (organization_id, kind, source_type, source_key)
    VALUES (NEW.organization_id, 'storefront_only', NEW.source_type, NEW.source_key);
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_bom_change_log_storefront_only ON planner_catalog_entries;
CREATE TRIGGER trg_bom_change_log_storefront_only
  AFTER UPDATE OF storefront_only ON planner_catalog_entries
  FOR EACH ROW EXECUTE FUNCTION fn_bom_change_log_storefront_only();
