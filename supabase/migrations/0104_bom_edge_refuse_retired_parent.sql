-- 0104 — Refuse an open bom_edge whose parent is retired (enforces migration 0083).
-- ============================================================================
-- copyAssembly created cloned assemblies with lifecycle_status = 'inactive',
-- then inserted open edges (effective_to IS NULL) where those inactive
-- components were the parent. The trigger from 0083 fires only on
-- UPDATE OF lifecycle_status on bom_components, so a new edge inserted for
-- an already-inactive parent slipped through unchecked.
-- This trigger blocks that path at the INSERT and UPDATE level on bom_edges.
-- The copyAssembly code fix (cloneComponentRow now starts copies as 'active')
-- is the primary repair; this trigger is the database-level invariant guard.

CREATE OR REPLACE FUNCTION fn_bom_edge_refuse_retired_parent() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_status text;
BEGIN
  -- Closed edges are history; only open edges must satisfy the invariant.
  IF NEW.effective_to IS NOT NULL THEN RETURN NEW; END IF;

  SELECT lifecycle_status INTO parent_status
    FROM bom_components
   WHERE id = NEW.parent_id;

  IF parent_status IN ('inactive', 'replaced') THEN
    RAISE EXCEPTION 'A retired part (lifecycle_status = %) cannot hold an open link.',
      parent_status USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  RETURN NEW;
END $$;

CREATE TRIGGER trg_bom_edge_refuse_retired_parent
  BEFORE INSERT OR UPDATE ON bom_edges
  FOR EACH ROW EXECUTE FUNCTION fn_bom_edge_refuse_retired_parent();
