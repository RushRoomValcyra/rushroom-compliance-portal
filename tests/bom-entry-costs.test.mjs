// Resolver contract v3 (Order Operations' item 0076): the unit cost on each
// planner BOM entry, in the currency asked for, as the BOM cost view computes it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { bomEntryUnitCosts, componentsBelow, latestRates } from "../supabase/functions/_shared/bom-entry-costs-core.mjs";
import { resolvePlannerGraph } from "../supabase/functions/_shared/planner-resolver-core.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");

const rates = { SEK: { rate: 1 }, EUR: { rate: 11.5 }, USD: { rate: 10 }, PLN: null };
const cost = (component_id, unit_cost, unit_currency = "SEK", kind = "actual", extra = {}) =>
  ({ component_id, kind, unit_cost, unit_currency, transport_pct: 0, customs_pct: 0, ...extra });
const costsOf = (entries, { edges = [], costs, currency = "SEK", rateTable = rates }) =>
  Object.fromEntries(bomEntryUnitCosts({ entries: entries.map((id) => ({ pim_component_id: id })), edges, costs, rates: rateTable, currency }));

test("a leaf part costs its landed cost: unit × rate, plus transport % and customs %, in minor units", () => {
  const out = costsOf(["leg"], { costs: [cost("leg", 0.76, "EUR", "actual", { transport_pct: 10, customs_pct: 2.5 })] });
  // 0.76 × 11.5 = 8.74 SEK; + 10 % + 2.5 % = 9.8325 SEK → 983 öre
  assert.deepEqual(out.leg, { amount_minor: 983, currency: "SEK", kind: "actual" });
});

test("what was really paid is used before the estimate; an estimate alone says so", () => {
  const out = costsOf(["a", "b"], { costs: [cost("a", 5, "SEK", "estimated"), cost("a", 4), cost("b", 2, "SEK", "estimated")] });
  assert.deepEqual(out.a, { amount_minor: 400, currency: "SEK", kind: "actual" });
  assert.deepEqual(out.b, { amount_minor: 200, currency: "SEK", kind: "estimated" });
});

test("a pre-assembly or Kit kept as one line costs the sum of its children; a cost entered on it is ignored", () => {
  const edges = [{ parent_id: "prepared", child_id: "panel", quantity: 1 }, { parent_id: "prepared", child_id: "pin", quantity: 4 }];
  const out = costsOf(["prepared"], { edges, costs: [cost("prepared", 999), cost("panel", 120), cost("pin", 0.5, "SEK", "estimated")] });
  assert.deepEqual(out.prepared, { amount_minor: 12_200, currency: "SEK", kind: "estimated" });
});

test("no cost, no rate for its currency, or a missing child makes the entry's cost null, never a guess", () => {
  const edges = [{ parent_id: "kit", child_id: "known", quantity: 1 }, { parent_id: "kit", child_id: "unknown", quantity: 1 }];
  const out = costsOf(["bare", "polish", "kit"], { edges, costs: [cost("polish", 10, "PLN"), cost("known", 1)] });
  assert.deepEqual(out, { bare: null, polish: null, kit: null });
});

test("the cost is converted to the currency asked for, and null without a rate for it", () => {
  assert.deepEqual(costsOf(["leg"], { costs: [cost("leg", 115)], currency: "EUR" }).leg, { amount_minor: 1000, currency: "EUR", kind: "actual" });
  assert.equal(costsOf(["leg"], { costs: [cost("leg", 115)], currency: "PLN" }).leg, null);
});

test("the latest rate on or before the day is used, per currency; SEK is always 1", () => {
  const rows = [
    { currency: "EUR", valid_on: "2026-11-01", rate_to_sek: 11.2 },
    { currency: "EUR", valid_on: "2026-11-20", rate_to_sek: 11.5 },
    { currency: "EUR", valid_on: "2026-12-01", rate_to_sek: 99 },
    { currency: "USD", valid_on: "2026-10-01", rate_to_sek: "10.1" },
  ];
  const out = latestRates(rows, "2026-11-29");
  assert.equal(out.SEK.rate, 1);
  assert.deepEqual(out.EUR, { rate: 11.5, valid_on: "2026-11-20" });
  assert.deepEqual(out.USD, { rate: 10.1, valid_on: "2026-10-01" });
  assert.equal(out.PLN, undefined);
});

test("only the entries' components and what is below them are loaded", () => {
  const edges = [{ parent_id: "a", child_id: "b" }, { parent_id: "b", child_id: "c" }, { parent_id: "x", child_id: "y" }];
  assert.deepEqual(componentsBelow([{ pim_component_id: "a" }], edges).sort(), ["a", "b", "c"]);
});

test("v3 walks the graph exactly as v2 and answers as v3", () => {
  const fixture = {
    requirements: [{ source_type: "door", source_key: "D", quantity: 2 }],
    mappings: [{ id: "m", source_type: "door", source_key: "D", target_component_id: "door", quantity_rule: "cart_quantity", fixed_quantity: null, mapping_revision: 1 }],
    components: [
      { id: "door", part_number: "RR-PD", name: "Prepared door", unit_of_measure: "each", type: "sub_assembly" },
      { id: "panel", part_number: "RR-D", name: "Door panel", unit_of_measure: "each", type: "part" },
    ],
    edges: [{ parent_id: "door", child_id: "panel", quantity: 1 }],
    maxDepth: 20, maxExpansions: 100, preAssemblyIds: new Set(["door"]),
  };
  const v2 = resolvePlannerGraph({ ...fixture, contractVersion: 2 });
  const v3 = resolvePlannerGraph({ ...fixture, contractVersion: 3 });
  assert.equal(v3.contract_version, 3);
  assert.deepEqual({ ...v3, contract_version: 2 }, v2);
});

test("the resolver action takes cost_currency with v3 and v4 only and puts a unit_cost on every entry", () => {
  const api = read("supabase/functions/portal-api/index.ts");
  assert.ok(api.includes("![1, 2, 3, 4].includes(body.contract_version)"), "resolver must accept contract_version 1 to 4");
  assert.ok(api.includes("contractVersion >= 3 ? !COST_CURRENCIES.includes(body.cost_currency) : body.cost_currency !== undefined"),
    "v3 and v4 need a known cost_currency and earlier versions refuse one");
  const v3 = api.slice(api.indexOf("if (contractVersion >= 3) {\n      // Unit cost per entry"), api.indexOf("resolved_at: resolution.status"));
  for (const fragment of ['resolverTdb("component_costs")', '.in("component_id", costed)', 'resolverTdb("currency_rates")', "latestRates(", "bomEntryUnitCosts(", "unit_cost: unitCosts.get(entry.pim_component_id) ?? null"]) {
    assert.ok(v3.includes(fragment), `v3 costs lack ${fragment}`);
  }
});
