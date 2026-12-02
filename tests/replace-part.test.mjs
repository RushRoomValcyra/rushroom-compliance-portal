// Replace a part everywhere it is used (migration 0080) — static, no credentials.
//
// Swapping one part for another used to mean opening every assembly by hand,
// and Delete was the tempting shortcut: it hard-deletes the links, so the
// assemblies silently lose the part.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { costDelta, planReplacement, plannedCost, suggestRename, validateReplaceRequest } from "../supabase/functions/_shared/replace-part-core.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const handler = read("supabase/functions/portal-api/handlers/replace-component.ts");
const api = read("supabase/functions/portal-api/index.ts");
const sql = read("supabase/migrations/0080_replace_part_everywhere.sql");
const app = read("assets/app.js");

const OLD = { id: "old", name: "L Middle Door - White", type: "part", category_id: "doors" };
const NEW = { id: "new", name: "L Middle Door - White v2", type: "part", category_id: "doors", lifecycle_status: "approved" };
const parents = {
  a1: { id: "a1", name: "Prepared L Middle Door - White - No Handle", part_number: "RR-A1" },
  a2: { id: "a2", name: "Prepared L Middle Door - White - Knob", part_number: "RR-A2" },
  a3: { id: "a3", name: "Wardrobe module", part_number: "RR-A3" },
};
const edges = [
  { id: "e1", parent_id: "a1", quantity: 2, variant_condition: null, is_reference: false, fitting_stage: "hub" },
  { id: "e2", parent_id: "a2", quantity: 1, variant_condition: null, is_reference: false },
  { id: "e3", parent_id: "a3", quantity: 1, variant_condition: { colour: "white" }, is_reference: false },
];

test("every link can be replaced when nothing stands in the way, and keeps its quantity and stage", () => {
  const p = planReplacement({ oldPart: OLD, newPart: NEW, edges, parents, newDescendants: ["new"], parentsHoldingNew: [] });
  assert.equal(p.replaceable, 3);
  assert.deepEqual(p.warnings, []);
  const a1 = p.rows.find((r) => r.edge_id === "e1");
  assert.equal(a1.quantity, 2);
  assert.equal(a1.fitting_stage, "hub");
  assert.equal(p.rows.find((r) => r.edge_id === "e3").conditional, true);
});

test("a link is blocked when it would loop, or the assembly already holds the replacement", () => {
  const p = planReplacement({ oldPart: OLD, newPart: NEW, edges, parents, newDescendants: ["new", "a2"], parentsHoldingNew: ["a1", "a3"] });
  const by = Object.fromEntries(p.rows.map((r) => [r.edge_id, r.blocked]));
  assert.match(by.e1, /already holds/);
  assert.match(by.e2, /loop/);
  // A conditional link may sit beside an unconditional one (bom_edges_unconditional_unique is partial).
  assert.equal(by.e3, null);
  assert.equal(p.replaceable, 1);
});

test("the preview without a replacement lists where it is used and blocks nothing", () => {
  const p = planReplacement({ oldPart: OLD, newPart: null, edges, parents, newDescendants: [], parentsHoldingNew: [] });
  assert.equal(p.rows.length, 3);
  assert.ok(p.rows.every((r) => r.blocked === null && r.suggested_name === null));
});

test("warnings: another type, another category, an inactive replacement", () => {
  const p = planReplacement({
    oldPart: OLD, newPart: { ...NEW, type: "sub_assembly", category_id: null, lifecycle_status: "inactive" },
    edges, parents, newDescendants: ["new"], parentsHoldingNew: [],
  });
  assert.equal(p.warnings.length, 3);
});

test("an assembly named after the old part is offered the new name; others are not", () => {
  assert.equal(suggestRename(parents.a1.name, OLD.name, NEW.name), "Prepared L Middle Door - White v2 - No Handle");
  assert.equal(suggestRename(parents.a3.name, OLD.name, NEW.name), null);
  assert.equal(suggestRename("X", "X", "X"), null);
});

test("costs: actual before estimate, and no change shown across currencies", () => {
  const o = plannedCost([{ kind: "estimated", unit_cost: 90, unit_currency: "SEK" }, { kind: "actual", unit_cost: 100, unit_currency: "SEK" }]);
  assert.deepEqual(o, { unit_cost: 100, currency: "SEK", kind: "actual" });
  const n = plannedCost([{ kind: "estimated", unit_cost: 120, unit_currency: "SEK" }]);
  assert.deepEqual(costDelta(2, o, n), { amount: 40, currency: "SEK" });
  assert.equal(costDelta(2, o, { unit_cost: 10, currency: "EUR" }), null);
  assert.equal(plannedCost([]), null);
});

test("the replace call may only write links from the plan, and only rename their assemblies", () => {
  const p = planReplacement({ oldPart: OLD, newPart: NEW, edges, parents, newDescendants: ["new", "a2"], parentsHoldingNew: [] });
  assert.match(validateReplaceRequest(p, { edge_ids: [] }).error, /at least one/);
  assert.match(validateReplaceRequest(p, { edge_ids: ["e2"] }).error, /no longer be replaced/);
  assert.match(validateReplaceRequest(p, { edge_ids: ["e1"], renames: [{ id: "a3", name: "x" }] }).error, /not being changed/);
  const ok = validateReplaceRequest(p, { edge_ids: ["e1", "e1", "e3"], renames: [{ id: "a1", name: " New name " }] });
  assert.deepEqual(ok, { edge_ids: ["e1", "e3"], renames: [{ id: "a1", name: "New name" }] });
});

test("the handler refuses any role but Rushroom first, and is dispatched with the session's org", () => {
  const fn = handler.slice(handler.indexOf("export async function handleReplaceAction"));
  assert.match(fn.split("\n")[1], /if \(ctx\.role !== "rushroom"\) return json\(\{ error: "Not authorised" \}, 403\);/);
  assert.match(api, /if \(REPLACE_ACTIONS\.has\(action\)\) \{\s*return await handleReplaceAction\(action, body, \{ role, tdb, organizationId,/);
  assert.match(handler, /db\.rpc\("bom_replace_component"/);
});

test("the write is one database function, scoped to the org, closed to the browser", () => {
  assert.match(sql, /CREATE OR REPLACE FUNCTION bom_replace_component\(/);
  assert.match(sql, /REVOKE ALL ON FUNCTION bom_replace_component\([^)]*\) FROM PUBLIC, anon, authenticated;/);
  // Close first: the cycle trigger is BEFORE INSERT.
  assert.ok(sql.indexOf("UPDATE bom_edges SET effective_to = current_date") < sql.indexOf("INSERT INTO bom_edges"));
  // Everything the link carries comes across.
  for (const col of ["quantity", "reference_designator", "variant_condition", "sort_order", "fitting_stage", "is_reference"]) {
    assert.match(sql, new RegExp(`e\\.${col}`), `${col} is not carried to the new link`);
  }
  // Old links are closed, never deleted; the old part is never deleted either.
  assert.doesNotMatch(sql, /DELETE FROM/);
  assert.match(sql, /WHERE id = ANY \(p_edges\) AND organization_id = p_org/);
});

test("the dialog is reachable from the part panel and from both delete dialogs", () => {
  assert.match(app, /function replaceEverywhereModal\(comp, token, opts = \{\}\)/);
  // Both delete dialogs are one function since the impact panel (docs/BOM_IMPACT.md); each passes the way to Replace.
  assert.equal((app.match(/"Replace it in these instead…"/g) || []).length, 1);
  assert.equal((app.match(/onReplace: \(\) => replaceEverywhereModal\(/g) || []).length, 2);
  assert.match(app, /"Replace everywhere…"/);
  assert.match(app, /API\.post\(token, "previewReplaceComponent"/);
  assert.match(app, /API\.post\(token, "replaceComponentEverywhere"/);
});
