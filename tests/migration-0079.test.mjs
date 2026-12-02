// 0079_sandbox_ask.sql (STEP9 contract §1 item 1): change_id on drawing_spec_turns keyed change:<id>,
// 'added' as a close reason, the 0074 trigger taught the change key. No new table; re-runnable.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const SQL = readFileSync(new URL("../supabase/migrations/0079_sandbox_ask.sql", import.meta.url), "utf8");
const code = SQL.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

test("0079 is the next migration and adds no table", () => {
  const files = readdirSync(new URL("../supabase/migrations/", import.meta.url)).filter((f) => /^\d{4}_/.test(f)).sort();
  // 0080_replace_part_everywhere.sql came after it, so 0079 is no longer the newest; it stays the one after 0078.
  const i = files.indexOf("0079_sandbox_ask.sql");
  assert.ok(i > 0, "0079_sandbox_ask.sql is missing");
  assert.match(files[i - 1], /^0078_/);
  assert.doesNotMatch(code, /CREATE TABLE/i, "no new table: drawing_spec_turns is already in TENANT_TABLES");
});

test("change_id: a column keyed change:<id>, with its index", () => {
  assert.match(code, /ADD COLUMN IF NOT EXISTS change_id UUID REFERENCES drawing_template_changes\(id\) ON DELETE SET NULL;/);
  assert.match(code, /DROP CONSTRAINT IF EXISTS drawing_spec_turns_change_key;/);
  assert.match(code, /CHECK \(change_id IS NULL OR thread_key = 'change:' \|\| change_id::text\)/);
  assert.match(code, /CREATE INDEX IF NOT EXISTS idx_drawing_spec_turns_change\s+ON drawing_spec_turns \(organization_id, change_id, created_at DESC\)\s+WHERE change_id IS NOT NULL;/);
});

test("close reasons: every CHECK naming thread_closed_reason is dropped and the one list gains 'added'", () => {
  assert.match(code, /pg_get_constraintdef\(oid\) LIKE '%thread_closed_reason%'/);
  assert.match(code, /CHECK \(thread_closed_reason IN \('kept', 'applied', 'discarded', 'moved', 'legacy', 'added'\)\)/);
});

test("the trigger keys a row without thread_id by drawing, then change, then legacy", () => {
  assert.match(code, /coalesce\('drawing:' \|\| NEW\.drawing_id::text, 'change:' \|\| NEW\.change_id::text, 'legacy:' \|\| NEW\.id::text\)/);
});
