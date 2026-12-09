// Released names locked (migration 0097, docs/BOM_CONSISTENCY.md §10 "Step 4", Matte 2026-12-08/09).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const sql = read("supabase/migrations/0097_name_lock.sql");
const naming = read("supabase/functions/portal-api/handlers/naming.ts");
const app = read("assets/app.js");

test("one release rule, in the database", () => {
  assert.match(sql, /CREATE OR REPLACE FUNCTION component_is_released\(p_id uuid\)/);
  assert.match(sql, /role = 'depicts'/);
  assert.match(sql, /released_at IS NOT NULL/i);
  assert.match(sql, /component_variant_members/);
  assert.match(sql, /planner_mappings/);
  assert.match(sql, /NOT IN \('inactive', ?'replaced'\)/);
  // No JavaScript copy of the rule.
  assert.doesNotMatch(read("supabase/functions/_shared/naming-core.mjs"), /export function releaseStates/);
  assert.match(naming, /component_released_ids/);
});

test("the trigger guards name, naming fields, Item and attributes, with a bypass", () => {
  assert.match(sql, /CREATE TRIGGER trg_bom_name_lock\s+BEFORE UPDATE OF name, attributes, part_type_id/);
  for (const col of ["name_series_id", "name_size_id", "name_position_id", "name_type_id", "module_depth_mm", "module_height_mm", "name_variant", "main_component_id"])
    assert.match(sql, new RegExp(col), col);
  assert.match(sql, /current_setting\('app\.name_lock', true\), ''\) = 'off'/);
  assert.match(sql, /BOM_RULE: % \(%\) is released/);
  assert.match(sql, /NEW\.attributes, '\{\}'::jsonb\) @> coalesce\(OLD\.attributes/);
});

test("Copy and change is one database function, reached from the screen", () => {
  assert.match(sql, /CREATE OR REPLACE FUNCTION component_copy_and_change\(/);
  assert.match(sql, /REVOKE ALL ON FUNCTION component_copy_and_change/);
  assert.match(naming, /"copyAndChange"/);
  assert.match(app, /"copyAndChange"/);
  assert.match(app, /replaceEverywhereModal\(\{ id: componentId, name: current\.name \}, token, \{\s*replacement: r\.copy/);
});

test("renames skip released assemblies", () => {
  assert.match(app, /filter\(\(c\) => !c\.released\)/);
  assert.match(app, /r\.suggested_name && !r\.released && state\.edges\.has/);
  assert.match(read("supabase/functions/portal-api/handlers/replace-component.ts"), /A released assembly keeps its name/);
});
