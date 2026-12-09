-- 0101: the BOM fix agent's runs (docs/BOM_FIX_AGENT.md). Matte 2026-12-09.
--
-- The fix agent (tools/bom-fix-agent, GitHub Actions) takes the gaps the BOM test
-- agent found, repairs the code in a branch of its own, and lets the test agent
-- judge the repair. It never touches this database's BOM rows. Here it only says
-- what it is doing, so BOM → Test agent can show which fixes wait for a person.
-- Written only by reportBomFixRun (the test agent's key).

CREATE TABLE IF NOT EXISTS bom_fix_runs (
  id               uuid PRIMARY KEY,                 -- chosen by the agent, so its posts are idempotent
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  status           text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'failed')),
  phase            text,
  started_at       timestamptz NOT NULL DEFAULT now(),
  heartbeat_at     timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz,
  commit_sha       text,
  run_url          text,
  dry              boolean NOT NULL DEFAULT false,
  cases            jsonb NOT NULL DEFAULT '[]'::jsonb,   -- one per gap group: status, round, pull request
  left_out         jsonb NOT NULL DEFAULT '[]'::jsonb    -- gaps that are a person's, with the reason
);
CREATE INDEX IF NOT EXISTS bom_fix_runs_org_started ON bom_fix_runs (organization_id, started_at DESC);
ALTER TABLE bom_fix_runs ENABLE ROW LEVEL SECURITY;
