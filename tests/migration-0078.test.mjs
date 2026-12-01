// 0078_release_facts.sql (STEP3 contract §8.1): hand and twin on drawings, the stored file's sha and the
// superseded copy on drawing_revisions, mode 'release' on drawing_render_jobs. No new table; re-runnable.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const SQL = readFileSync(new URL("../supabase/migrations/0078_release_facts.sql", import.meta.url), "utf8");
const code = SQL.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

test("0078 follows 0077 and adds no table", () => {
  // Step 9 added 0079_sandbox_ask.sql after it, so 0078 is no longer the newest; it stays the one after 0077.
  const files = readdirSync(new URL("../supabase/migrations/", import.meta.url)).filter((f) => /^\d{4}_/.test(f)).sort();
  const i = files.indexOf("0078_release_facts.sql");
  assert.ok(i > 0, "0078_release_facts.sql is present");
  assert.match(files[i - 1], /^0077_/);
  assert.doesNotMatch(code, /CREATE TABLE/i, "no new table: every column lands on an org-scoped table already in TENANT_TABLES");
});

test("drawings: hand (left | right) and twin_drawing_id, a twin needs a hand and is never itself", () => {
  assert.match(code, /ALTER TABLE drawings ADD COLUMN IF NOT EXISTS hand TEXT NULL;/);
  assert.match(code, /ALTER TABLE drawings ADD COLUMN IF NOT EXISTS twin_drawing_id UUID NULL REFERENCES drawings\(id\) ON DELETE SET NULL;/);
  assert.match(code, /CHECK \(hand IS NULL OR hand IN \('left', 'right'\)\)/);
  assert.match(code, /CHECK \(twin_drawing_id IS NULL OR \(hand IS NOT NULL AND twin_drawing_id <> id\)\)/);
  assert.match(code, /CREATE INDEX IF NOT EXISTS idx_drawings_twin ON drawings \(organization_id, twin_drawing_id\);/);
});

test("drawing_revisions: pdf_sha256 and the superseded copy", () => {
  for (const c of ["pdf_sha256 CHAR\\(64\\)", "superseded_storage_path TEXT", "superseded_pdf_sha256 CHAR\\(64\\)"]) {
    assert.match(code, new RegExp(`ALTER TABLE drawing_revisions ADD COLUMN IF NOT EXISTS ${c};`), c);
  }
});

test("drawing_render_jobs: revision_id, params, mode 'release' in the check and its shape, one open release per issue", () => {
  assert.match(code, /ADD COLUMN IF NOT EXISTS revision_id UUID REFERENCES drawing_revisions\(id\) ON DELETE CASCADE;/);
  assert.match(code, /ADD COLUMN IF NOT EXISTS params JSONB;/);
  assert.match(code, /CHECK \(mode IN \('issue', 'iterate', 'sandbox', 'features', 'catch', 'preview', 'release'\)\)/);
  assert.match(code, /OR \(mode = 'release' AND drawing_id IS NOT NULL AND revision_id IS NOT NULL AND issue IS NOT NULL AND template_item_id IS NULL\s+AND created_drawing = FALSE AND spec IS NULL AND spec_patch_id IS NULL AND replaces_revision_id IS NULL\)\);/);
  assert.match(code, /CREATE UNIQUE INDEX IF NOT EXISTS idx_drawing_render_jobs_one_open_release\s+ON drawing_render_jobs \(revision_id\) WHERE mode = 'release' AND status IN \('requested', 'running'\);/);
  // The earlier branches are kept word for word (0073's shape): an issue, a sandbox, a preview, features, catch.
  for (const m of ["mode IN \\('issue','iterate'\\)", "mode IN \\('sandbox','preview'\\)", "mode = 'features'", "mode = 'catch'"]) assert.match(code, new RegExp(m), m);
});

test("re-runnable: every constraint is dropped before it is added; every column and index IF NOT EXISTS", () => {
  for (const m of code.matchAll(/ADD CONSTRAINT (\w+)/g)) {
    assert.ok(code.indexOf(`DROP CONSTRAINT IF EXISTS ${m[1]}`) >= 0 && code.indexOf(`DROP CONSTRAINT IF EXISTS ${m[1]}`) < m.index, m[1]);
  }
  for (const m of code.matchAll(/ADD COLUMN (?!IF NOT EXISTS)/g)) assert.fail(`ADD COLUMN without IF NOT EXISTS at ${m.index}`);
  for (const m of code.matchAll(/CREATE (?:UNIQUE )?INDEX (?!IF NOT EXISTS)/g)) assert.fail(`CREATE INDEX without IF NOT EXISTS at ${m.index}`);
});
