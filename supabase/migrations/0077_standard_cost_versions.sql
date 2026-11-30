-- 0077_standard_cost_versions.sql — the standard cost of delivery and installation, dated
-- ============================================================================
-- Order Operations' item 0077 (its decision 0019: what things should cost lives
-- here; what was charged and spent lives in Order Operations). One row is one
-- version of the inputs, in force from valid_from until the next version of the
-- same currency. Order Operations reads every version with listStandardCosts
-- (contract v1, docs/PLANNER_MAPPINGS.md) and works out per order:
--   round(installer_hourly_rate_minor × installers_per_team × team_day_hours
--         ÷ installations_per_team_day)
--
-- Push BEFORE deploying portal-api: `supabase db push --remote`. Re-runnable.
--
-- One new table (36). It carries organization_id and is in TENANT_TABLES.
-- RLS is deny-all like every table here; portal-api lets the platform owner
-- (an admin of the seed organisation) read and add the seed organisation's
-- versions, and Order Operations' key read them.
--
-- Insert-only: a version is never changed or removed. A new version from a
-- later date replaces it from that date. It goes only with its organisation
-- (the cascade runs inside the parent's delete, so pg_trigger_depth() > 1).
-- Deleting a user who added a version nulls created_by (ON DELETE SET NULL, a
-- nested UPDATE): that one change is let through, so the user's delete is not
-- refused; any other change to the row still is.
-- ============================================================================

CREATE TABLE IF NOT EXISTS standard_cost_versions (
  id                          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id             UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  currency                    CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  valid_from                  DATE NOT NULL,
  installer_hourly_rate_minor INTEGER NOT NULL CHECK (installer_hourly_rate_minor > 0),
  installers_per_team         INTEGER NOT NULL CHECK (installers_per_team > 0 AND installers_per_team <= 20),
  team_day_hours              NUMERIC(4,2) NOT NULL CHECK (team_day_hours > 0 AND team_day_hours <= 24),
  installations_per_team_day  INTEGER NOT NULL CHECK (installations_per_team_day > 0 AND installations_per_team_day <= 20),
  created_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by                  UUID REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (organization_id, currency, valid_from)
);
ALTER TABLE standard_cost_versions ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION standard_cost_versions_insert_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN RETURN OLD; END IF;
  IF TG_OP = 'UPDATE' AND pg_trigger_depth() > 1 AND NEW.created_by IS NULL
     AND (to_jsonb(NEW) - 'created_by') = (to_jsonb(OLD) - 'created_by') THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'standard_cost_versions is insert-only — add a version from a later date instead';
END $$;

DROP TRIGGER IF EXISTS standard_cost_versions_insert_only ON standard_cost_versions;
CREATE TRIGGER standard_cost_versions_insert_only BEFORE UPDATE OR DELETE ON standard_cost_versions
  FOR EACH ROW EXECUTE FUNCTION standard_cost_versions_insert_only();

-- The first version (Mathias, 2026-11-29): 700 SEK per installer-hour excl. VAT,
-- two installers, an 8-hour net day, two installations a day — 5,600 SEK per order.
INSERT INTO standard_cost_versions (organization_id, currency, valid_from, installer_hourly_rate_minor,
  installers_per_team, team_day_hours, installations_per_team_day)
SELECT o.id, 'SEK', DATE '2026-01-01', 70000, 2, 8, 2
FROM organizations o
WHERE o.id = '11111111-1111-4111-8111-111111111111'
ON CONFLICT (organization_id, currency, valid_from) DO NOTHING;
