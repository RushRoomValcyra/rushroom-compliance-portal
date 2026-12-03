// Storefront-only keys (migration 0082, Matte 2026-12-03): the mark lives here,
// next to the planner mappings; Order Operations reports the keys it sees and
// copies the marks back. Static and pure, no credentials.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  parseStorefrontReport, storefrontKeyForOperations, withoutStorefrontOnly, STOREFRONT_REPORT_MAX_ITEMS,
} from "../supabase/functions/_shared/storefront-only-core.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const api = read("supabase/functions/portal-api/index.ts");
const app = read("assets/app.js");
const sql = read("supabase/migrations/0082_storefront_only_keys.sql").split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const block = (name) => {
  const start = api.indexOf(`if (action === "${name}")`);
  assert.ok(start > 0, `${name} not found`);
  return api.slice(start, api.indexOf("\n  }\n", start));
};
const opts = { sourceTypes: ["module", "interior", "door", "side_panel", "cover"], keyValid: (k) => /^[A-Za-z0-9][A-Za-z0-9._:*\/-]{0,159}$/.test(k) };

test("0082 follows 0081 and adds no table", () => {
  const files = readdirSync(new URL("../supabase/migrations/", import.meta.url)).filter((f) => /^\d{4}_/.test(f)).sort();
  const i = files.indexOf("0082_storefront_only_keys.sql");
  assert.ok(i > 0);
  assert.match(files[i - 1], /^0081_/);
  assert.doesNotMatch(sql, /CREATE TABLE/i, "the marks are columns on planner_catalog_entries, already in TENANT_TABLES");
});

test("a key is never both mapped and storefront only, in the database", () => {
  assert.match(sql, /BEFORE INSERT OR UPDATE OF is_active ON planner_mappings/);
  assert.match(sql, /BEFORE INSERT OR UPDATE OF storefront_only ON planner_catalog_entries/);
  assert.match(sql, /planner_key_storefront_only/);
  assert.match(sql, /planner_key_mapped/);
  assert.match(sql, /CHECK \(NOT storefront_only OR length\(btrim/);
});

test("an earlier mark from Order Operations is adopted once, never over a decision or a mapping", () => {
  const fn = sql.slice(sql.indexOf("planner_catalog_report_seen"));
  assert.match(fn, /NOT c\.storefront_only AND c\.storefront_only_at IS NULL/);
  assert.match(fn, /NOT EXISTS \([\s\S]*planner_mappings m[\s\S]*m\.is_active\)/);
  assert.match(fn, /least\(coalesce\(c\.first_seen_in_orders_at/);
  assert.match(fn, /greatest\(coalesce\(c\.last_seen_in_orders_at/);
});

test("the resolver leaves storefront-only keys out", () => {
  const { kept, dropped } = withoutStorefrontOnly(
    [{ source_type: "interior", source_key: "wardrobe_empty", quantity: 1 }, { source_type: "door", source_key: "door_a", quantity: 2 }],
    [{ source_type: "interior", source_key: "wardrobe_empty" }],
  );
  assert.deepEqual(kept.map((r) => r.source_key), ["door_a"]);
  assert.deepEqual(dropped.map((r) => r.source_key), ["wardrobe_empty"]);
  const r = block("resolvePlannerBom");
  assert.ok(r.indexOf("withoutStorefrontOnly(") < r.indexOf("resolvePlannerGraph("), "the filter runs before resolving");
  assert.match(r, /\.eq\("storefront_only", true\)/);
});

test("Order Operations' report is validated and bounded", () => {
  assert.equal(parseStorefrontReport({ keys: "x" }, opts).error !== undefined, true);
  assert.ok(parseStorefrontReport({ keys: Array(STOREFRONT_REPORT_MAX_ITEMS + 1).fill({}) }, opts).error);
  assert.ok(parseStorefrontReport({ keys: [{ source_type: "feet_x", source_key: "a" }] }, opts).error);
  assert.ok(parseStorefrontReport({ keys: [{ source_type: "door", source_key: "a b" }] }, opts).error);
  assert.ok(parseStorefrontReport({ keys: [{ source_type: "door", source_key: "a", first_seen_at: "not a date" }] }, opts).error);
  assert.ok(parseStorefrontReport({ keys: [{ source_type: "door", source_key: "a", mark: { reason: " " } }] }, opts).error);
  const ok = parseStorefrontReport({ keys: [
    { source_type: "interior", source_key: " Wardrobe_empty ", first_seen_at: "2026-11-01T00:00:00Z", last_seen_at: null, mark: { reason: "Visual only", by_name: "Mathias", at: "2026-12-02T08:14:22Z" } },
    { source_type: "interior", source_key: "Wardrobe_empty" },
  ] }, opts);
  assert.equal(ok.items.length, 1, "a key reported twice counts once");
  assert.deepEqual(ok.items[0], { source_type: "interior", source_key: "Wardrobe_empty", first_seen_at: "2026-11-01T00:00:00.000Z", last_seen_at: null,
    mark: { reason: "Visual only", by_name: "Mathias", at: "2026-12-02T08:14:22.000Z" } });
});

test("Order Operations gets each key's state", () => {
  const mapped = new Set(["door:door_a"]);
  assert.equal(storefrontKeyForOperations({ source_type: "door", source_key: "door_a" }, mapped).state, "mapped");
  assert.equal(storefrontKeyForOperations({ source_type: "door", source_key: "door_b" }, mapped).state, "not_reviewed");
  const only = storefrontKeyForOperations({ source_type: "interior", source_key: "x", storefront_only: true, storefront_only_reason: "Visual only", storefront_only_by_name: "M", storefront_only_at: "t" }, mapped);
  assert.deepEqual(only, { source_type: "interior", source_key: "x", state: "storefront_only", reason: "Visual only", changed_by_name: "M", changed_at: "t" });
});

test("the service actions use the operations key and the seed organization", () => {
  const b = block("reportStorefrontKeys\" || action === \"listStorefrontKeys");
  assert.match(b, /operationsServiceRefusal\(req, /);
  assert.match(b, /makeTdb\(RUSHROOM_ORG_ID\)/);
  assert.match(b, /planner_catalog_report_seen/);
  assert.match(b, /p_org: RUSHROOM_ORG_ID/);
});

test("staff mark a key with a reason; a mapped key is refused", () => {
  const b = block("setStorefrontOnly");
  assert.match(b, /role !== "rushroom"/);
  assert.match(b, /Say why the key is storefront only/);
  assert.match(b, /Deactivate the mapping first/);
  assert.match(b, /\.update\(mark\)/, "an existing row keeps its label");
});

test("storefront-only keys are no gap in the BOM Mapping Check, and are listed apart", () => {
  const b = block("checkPlannerBomGaps");
  assert.match(b, /filter\(\(r: any\) => !r\.storefront_only\)/);
  assert.match(b, /storefront_only: storefrontOnly/);
  assert.match(b, /in_orders/);
  assert.match(app, /"setStorefrontOnly"/);
  assert.match(app, /"Storefront only…"/);
  assert.match(app, /"Include again"/);
  assert.match(app, /"in orders"/);
});

test("mapping a storefront-only key says what to do", () => {
  assert.match(block("savePlannerMapping"), /planner_key_storefront_only/);
  assert.match(block("activatePlannerMapping"), /planner_key_storefront_only/);
});
