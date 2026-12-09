-- 0103: the BOM review agent's decisions (docs/BOM_REVIEW_AGENT.md). Matte 2026-12-09.
--
-- The review agent (tools/bom-review-agent, GitHub Actions) judges the fix agent's pull
-- requests: merge, leave to Matte, or reject. It never touches this database's BOM rows
-- and never deploys. Here it only says what it decided, so BOM → Test agent can show the
-- two things a person must do: decide a pull request it left to Matte, and deploy what it
-- merged. Written by reportBomReview (the test agent's key); deployed_at by a person.

CREATE TABLE IF NOT EXISTS bom_review_decisions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  pull_number      integer NOT NULL,
  pull_url         text NOT NULL,
  head_sha         text NOT NULL,                      -- the exact commit that was judged
  title            text NOT NULL,
  verdict          text NOT NULL CHECK (verdict IN ('merge', 'needs_matte', 'reject')),
  reasons          jsonb NOT NULL DEFAULT '[]'::jsonb,
  deploy           text,                               -- what a merge needs deployed; NULL = nothing
  merged_sha       text,
  run_url          text,
  decided_at       timestamptz NOT NULL DEFAULT now(),
  resolved_at      timestamptz,                        -- needs_matte: the pull request is no longer open
  deployed_at      timestamptz,                        -- merge: a person said it is deployed
  deployed_by      text,
  UNIQUE (organization_id, pull_number, head_sha)
);
CREATE INDEX IF NOT EXISTS bom_review_decisions_org_decided ON bom_review_decisions (organization_id, decided_at DESC);
ALTER TABLE bom_review_decisions ENABLE ROW LEVEL SECURITY;
