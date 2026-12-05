-- 0083 — Retiring an assembly closes its links (docs/BOM_CONSISTENCY.md §4).
-- ============================================================================
-- Matte, 2026-12-05: "it is still assemblies with the old door, but with other
-- handles inside". Seven assemblies set to replaced or inactive kept their open
-- links, so where-used still listed them under the door, Replace everywhere
-- offered them, and nothing said they were retired. Their links were closed by
-- hand the same day.
--
-- Now the database does it, whatever path changes the status (the status
-- dialog, Replace everywhere with "retire the old part", a script):
--   * active/flagged → inactive/replaced: every open link the part holds closes
--     (effective_to = today, closed_reason 'retired'). The links stay in
--     bom_edges as history, as every other move does.
--   * inactive/replaced → active/flagged: the links closed by the latest
--     retirement open again as new rows (closed_reason becomes 'restored', so
--     they are not restored twice). A link that would break a rule or make a
--     loop stops the status change with the rule's own message.
-- Links where the retired part is the CHILD are not touched: an active assembly
-- that still holds a retired part is a finding in the BOM check, for a person
-- to decide (replace it, or reactivate the part).
--
-- No new table, so nothing for TENANT_TABLES.

ALTER TABLE bom_edges ADD COLUMN IF NOT EXISTS closed_reason text
  CHECK (closed_reason IS NULL OR closed_reason IN ('retired', 'restored'));

COMMENT ON COLUMN bom_edges.closed_reason IS
  'Why a closed link closed, when a trigger closed it: retired (its parent was set inactive or replaced), restored (reopened as a new row when the parent was reactivated).';

CREATE OR REPLACE FUNCTION fn_bom_component_retire_links() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  n        int := 0;
  last_day date;
  was_out  boolean := OLD.lifecycle_status IN ('inactive', 'replaced');
  is_out   boolean := NEW.lifecycle_status IN ('inactive', 'replaced');
BEGIN
  IF was_out = is_out THEN RETURN NEW; END IF;

  IF is_out THEN
    UPDATE bom_edges SET effective_to = current_date, closed_reason = 'retired'
     WHERE parent_id = NEW.id AND organization_id = NEW.organization_id AND effective_to IS NULL;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n > 0 THEN
      INSERT INTO bom_component_history (organization_id, component_id, changed_by, change_type, part_number,
                                         oem_number, name, description, type, lifecycle_status, notes)
      VALUES (NEW.organization_id, NEW.id, NEW.updated_by, 'updated', NEW.part_number, NEW.oem_number, NEW.name,
              NEW.description, NEW.type, NEW.lifecycle_status,
              format('Set %s: %s link%s closed, kept in history', NEW.lifecycle_status, n, CASE WHEN n = 1 THEN '' ELSE 's' END));
    END IF;
    RETURN NEW;
  END IF;

  -- Reactivated: reopen what the latest retirement closed.
  SELECT max(effective_to) INTO last_day FROM bom_edges
   WHERE parent_id = NEW.id AND organization_id = NEW.organization_id AND closed_reason = 'retired';
  IF last_day IS NULL THEN RETURN NEW; END IF;

  INSERT INTO bom_edges (organization_id, parent_id, child_id, quantity, reference_designator,
                         variant_condition, sort_order, fitting_stage, is_reference, effective_from)
  SELECT e.organization_id, e.parent_id, e.child_id, e.quantity, e.reference_designator,
         e.variant_condition, e.sort_order, e.fitting_stage, e.is_reference, current_date
    FROM bom_edges e
   WHERE e.parent_id = NEW.id AND e.organization_id = NEW.organization_id
     AND e.closed_reason = 'retired' AND e.effective_to = last_day
     -- Someone may have linked the same thing again by hand meanwhile.
     AND NOT EXISTS (SELECT 1 FROM bom_edges a
                      WHERE a.parent_id = e.parent_id AND a.child_id = e.child_id AND a.effective_to IS NULL
                        AND a.variant_condition IS NOT DISTINCT FROM e.variant_condition);
  GET DIAGNOSTICS n = ROW_COUNT;
  UPDATE bom_edges SET closed_reason = 'restored'
   WHERE parent_id = NEW.id AND organization_id = NEW.organization_id
     AND closed_reason = 'retired' AND effective_to = last_day;
  IF n > 0 THEN
    INSERT INTO bom_component_history (organization_id, component_id, changed_by, change_type, part_number,
                                       oem_number, name, description, type, lifecycle_status, notes)
    VALUES (NEW.organization_id, NEW.id, NEW.updated_by, 'updated', NEW.part_number, NEW.oem_number, NEW.name,
            NEW.description, NEW.type, NEW.lifecycle_status,
            format('Set %s: %s link%s closed on %s opened again', NEW.lifecycle_status, n,
                   CASE WHEN n = 1 THEN '' ELSE 's' END, last_day));
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_bom_component_retire_links ON bom_components;
CREATE TRIGGER trg_bom_component_retire_links
  AFTER UPDATE OF lifecycle_status ON bom_components
  FOR EACH ROW EXECUTE FUNCTION fn_bom_component_retire_links();

-- The seven assemblies whose links were closed by hand on 2026-12-05 count as
-- retired, so reactivating one of them brings its links back.
UPDATE bom_edges e SET closed_reason = 'retired'
  FROM bom_components p
 WHERE p.id = e.parent_id AND p.lifecycle_status IN ('inactive', 'replaced')
   AND e.effective_to = DATE '2026-12-05' AND e.closed_reason IS NULL;

-- Backstop: any retired part that still holds open links now closes them.
UPDATE bom_edges e SET effective_to = current_date, closed_reason = 'retired'
  FROM bom_components p
 WHERE p.id = e.parent_id AND p.lifecycle_status IN ('inactive', 'replaced') AND e.effective_to IS NULL;
