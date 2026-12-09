-- 0106 — Refuse retiring a bom_components row that is still a member of a
-- variant group an open family link uses.
-- ============================================================================
-- bom_replace_component (0099) swaps the group membership BEFORE it sets the
-- old part inactive, so when this trigger fires for a legitimate Replace the
-- old part is already out of component_variant_members and the trigger passes.
-- Only the careless path — deactivate_old=true with group_ids=[] — hits the
-- refusal. The server handler (replace-component.ts) gives the same message
-- before the transaction starts; this trigger is the last-line-of-defence
-- invariant at the data layer.

CREATE OR REPLACE FUNCTION fn_bom_component_check_group_retire()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Only when status is changing TO inactive/replaced FROM an active-like status.
  IF NEW.lifecycle_status NOT IN ('inactive', 'replaced') THEN RETURN NEW; END IF;
  IF OLD.lifecycle_status IN ('inactive', 'replaced') THEN RETURN NEW; END IF;

  IF EXISTS (
    SELECT 1 FROM component_variant_members cvm
    WHERE cvm.component_id = NEW.id
      AND cvm.organization_id = NEW.organization_id
      AND EXISTS (
        SELECT 1 FROM bom_edges be
        WHERE be.child_group_id = cvm.group_id
          AND be.organization_id = NEW.organization_id
          AND be.effective_to IS NULL
      )
  ) THEN
    RAISE EXCEPTION 'BOM_RULE: "%" is a member of a variant group that live family links use. Swap the group in Replace everywhere first, or remove the part from the group before retiring it.', NEW.name;
  END IF;

  RETURN NEW;
END $$;

CREATE TRIGGER trg_bom_component_check_group_retire
  BEFORE UPDATE OF lifecycle_status ON bom_components
  FOR EACH ROW EXECUTE FUNCTION fn_bom_component_check_group_retire();
