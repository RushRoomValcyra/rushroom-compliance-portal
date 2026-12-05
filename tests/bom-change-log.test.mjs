// The BOM change log (migration 0084, docs/BOM_IMPACT.md "Orders after a change"):
// every path that can alter an order's BOM writes a row, and Order Operations
// reads it with listBomChanges to flag the open lines it reaches.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bomChangesAnswer, parseBomChangesRequest, BOM_CHANGES_PAGE } from "../supabase/functions/_shared/bom-change-log-core.mjs";

const sql = readFileSync(new URL("../supabase/migrations/0084_bom_change_log.sql", import.meta.url), "utf8");
const api = readFileSync(new URL("../supabase/functions/portal-api/index.ts", import.meta.url), "utf8");
const tenant = readFileSync(new URL("../supabase/functions/_shared/tenant.ts", import.meta.url), "utf8");

test("the log is tenant scoped and deny-all", () => {
  assert.match(sql, /organization_id uuid NOT NULL REFERENCES organizations/);
  assert.match(sql, /ALTER TABLE bom_change_log ENABLE ROW LEVEL SECURITY/);
  assert.doesNotMatch(sql, /CREATE POLICY/);
  assert.match(tenant, /"bom_change_log"/);
});

test("every table that can alter an order BOM has a trigger", () => {
  for (const table of ["bom_edges", "bom_components", "component_routing_steps", "planner_mappings", "planner_catalog_entries"]) {
    assert.match(sql, new RegExp(`CREATE TRIGGER \\w+\\s+AFTER[^;]*ON ${table}\\s`), table);
  }
  // A link that moves logs both assemblies; a mapping that moves logs both keys.
  assert.match(sql, /NEW\.parent_id IS DISTINCT FROM OLD\.parent_id/);
  assert.match(sql, /\(NEW\.source_type, NEW\.source_key\) IS DISTINCT FROM \(OLD\.source_type, OLD\.source_key\)/);
  // Costs never flag an order: it keeps the cost it resolved with.
  assert.doesNotMatch(sql, /ON component_costs/);
});

test("the request: a contract version, and after_id null to start from now", () => {
  assert.deepEqual(parseBomChangesRequest({ action: "listBomChanges", contract_version: 1, after_id: null }), { afterId: null });
  assert.deepEqual(parseBomChangesRequest({ action: "listBomChanges", contract_version: 1, after_id: 12 }), { afterId: 12 });
  assert.ok(parseBomChangesRequest({ action: "listBomChanges", contract_version: 2, after_id: 1 }).error);
  assert.ok(parseBomChangesRequest({ action: "listBomChanges", contract_version: 1, after_id: -1 }).error);
  assert.ok(parseBomChangesRequest({ action: "listBomChanges", contract_version: 1, after_id: 1, extra: 1 }).error);
});

test("a part change goes out with every assembly above it, nearest first", () => {
  const edges = [
    { id: "e1", parent_id: "prep", child_id: "door" },
    { id: "e2", parent_id: "module", child_id: "prep" },
    { id: "e3", parent_id: "prep", child_id: "hinge" },
  ];
  const rows = [
    { id: 7, changed_at: "t", kind: "link", component_id: "door", source_type: null, source_key: null },
    { id: 8, changed_at: "t", kind: "mapping", component_id: null, source_type: "door", source_key: "door_left_389" },
  ];
  const a = bomChangesAnswer(rows, edges, 6);
  assert.deepEqual(a.changes[0].component_ids, ["door", "prep", "module"]);
  assert.deepEqual(a.changes[1], { id: 8, changed_at: "t", kind: "mapping", component_ids: [], source_type: "door", source_key: "door_left_389" });
  assert.equal(a.last_id, 8);
  assert.equal(a.more, false);
});

test("no rows: the id to ask after next time stays", () => {
  assert.equal(bomChangesAnswer([], [], 41).last_id, 41);
  assert.equal(BOM_CHANGES_PAGE, 500);
});

test("the action needs Order Operations' service key", () => {
  const i = api.indexOf('if (action === "listBomChanges")');
  assert.ok(i > 0);
  assert.match(api.slice(i, i + 400), /operationsServiceRefusal\(req/);
});
