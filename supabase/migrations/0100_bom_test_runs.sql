-- 0100: the BOM test agent's runs (docs/BOM_TEST_AGENT.md). Matte 2026-12-09.
--
-- The agent (tools/bom-test-agent) runs outside the Gateway, against a throwaway
-- copy, and reports here while it runs, so BOM → Test agent can show its findings
-- live. Nothing in these tables is BOM data: they hold what was expected, what
-- happened, and what to fix. Written only by reportBomTestRun (its own key).

CREATE TABLE IF NOT EXISTS bom_test_runs (
  id               uuid PRIMARY KEY,                 -- chosen by the agent, so its posts are idempotent
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  status           text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'failed')),
  phase            text,
  started_at       timestamptz NOT NULL DEFAULT now(),
  heartbeat_at     timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz,
  commit_sha       text,
  branch           text,
  trigger          text,
  run_url          text,
  data_source      text,
  summary          jsonb NOT NULL DEFAULT '{}'::jsonb,
  inventory        jsonb                              -- what the agent found in the code this run
);
CREATE INDEX IF NOT EXISTS bom_test_runs_org_started ON bom_test_runs (organization_id, started_at DESC);
ALTER TABLE bom_test_runs ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS bom_test_results (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  run_id           uuid NOT NULL REFERENCES bom_test_runs(id) ON DELETE CASCADE,
  result_key       text NOT NULL,                    -- stable across runs: the same check has the same key
  grp              text,
  action           text,
  scenario         text,
  title            text NOT NULL,
  expected         text,
  actual           text,
  status           text NOT NULL CHECK (status IN ('pass', 'fail', 'uncovered', 'skipped')),
  severity         text CHECK (severity IN ('critical', 'high', 'medium', 'low')),
  fix              text,
  source           text,
  recorded_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, result_key)
);
CREATE INDEX IF NOT EXISTS bom_test_results_run_status ON bom_test_results (run_id, status);
ALTER TABLE bom_test_results ENABLE ROW LEVEL SECURITY;
