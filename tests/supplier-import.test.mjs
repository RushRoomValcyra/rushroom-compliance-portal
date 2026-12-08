// Supplier import (0091, Matte 2026-12-08): OEM numbers, suppliers and costs
// from a supplier's sheet, previewed end to end before one database save.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  guessColumns, importFingerprint, importImpact, parseCost, parseSheet, planImport, separatorOf, supplierFor,
} from "../supabase/functions/_shared/supplier-import-core.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

const HETTICH = { id: "s-h", name: "Hettich", aliases: ["Hettich Marketing- und Vertriebs GmbH"], status: "active", currency: "EUR" };
const OLD = { id: "s-o", name: "Old Supplier", aliases: [], status: "inactive" };
const components = [
  { id: "a", part_number: "RR-1001", name: "Door 580 Cashmere", variant: true },
  { id: "b", part_number: "RR-1002", name: "Door 580 Chinchilla Grey", variant: true },
  { id: "c", part_number: "RR-2000", name: "Hinge plate", variant: false },
  { id: "d", part_number: "RR-2001", name: "Hinge plate", variant: false },
];

test("the sheet: tab, semicolon or comma, quoted cells, header row", () => {
  assert.equal(separatorOf("a\tb\tc\n1\t2\t3"), "\t");
  assert.equal(separatorOf("a;b;c\n1;2,5;3"), ";");
  assert.equal(separatorOf("a,b\n1,2"), ",");
  const s = parseSheet('﻿Article,OEM,Price\n"RR-1001","H ""9""",2.5\n\nRR-1002,H-2\n');
  assert.deepEqual(s.headers, ["Article", "OEM", "Price"]);
  assert.deepEqual(s.rows, [["RR-1001", 'H "9"', "2.5"], ["RR-1002", "H-2", ""]]);
});

test("columns are guessed from the header words; the supplier's article number is the OEM number", () => {
  assert.deepEqual(guessColumns(["Our article", "OEM no.", "Supplier", "Price", "Currency"]),
    { currency: 4, oem: 1, cost: 3, supplier: 2, article: 0 });
  const g = guessColumns(["Part no", "Description", "Supplier article no.", "Unit price EUR"]);
  assert.equal(g.article, 0);
  assert.equal(g.oem, 2);
  assert.equal(g.cost, 3);
  assert.equal(g.supplier, null);
});

test("costs: decimal comma, thousands, a currency in the cell", () => {
  assert.deepEqual(parseCost("1 234,50"), { amount: 1234.5, currency: null });
  assert.deepEqual(parseCost("1,234.50 EUR"), { amount: 1234.5, currency: "EUR" });
  assert.deepEqual(parseCost("99 kr"), { amount: 99, currency: "SEK" });
  assert.deepEqual(parseCost("€2,35"), { amount: 2.35, currency: "EUR" });
  assert.ok(Number.isNaN(parseCost("on request").amount));
});

test("a supplier links by name or alias, never an inactive one", () => {
  assert.equal(supplierFor("HETTICH", [HETTICH])?.id, "s-h");
  assert.equal(supplierFor("Hettich Marketing- und Vertriebs GmbH", [HETTICH])?.id, "s-h");
  assert.equal(supplierFor("Old Supplier AB", [OLD]), null);
});

test("every row gets a status; an empty cell changes nothing; the plan is fingerprinted", () => {
  const sheet = parseSheet([
    "Article\tOEM\tSupplier\tPrice\tCurrency",
    "RR-1001\tH-9071274\tHettich\t2,35\t",          // new: OEM, supplier, cost (EUR from the supplier)
    "Door 580 Chinchilla Grey\t\t\t3\tSEK",          // cost changes; OEM left alone
    "RR-2000\tP-1\t\t\t",                             // same
    "Hinge plate\tX\t\t1\tSEK",                      // two articles have this name
    "RR-9999\tY\t\t1\tSEK",                          // not found
    "RR-1001\tH-1\t\t1\tSEK",                        // the same article twice
    "RR-2001\tP-2\tNobody AB\t1\tSEK",               // supplier not in the register
    "RR-2001\tP-2\t\tabc\tSEK",                      // a duplicate again, and not a cost
  ].join("\n"));
  const plan = planImport({
    rows: sheet.rows, headers: sheet.headers, columns: guessColumns(sheet.headers), components,
    metadata: [{ component_id: "c", manufacturer_part_number: "P-1" }, { component_id: "b", manufacturer_part_number: "CG-1" }],
    costs: [{ component_id: "b", unit_cost: 2.9, unit_currency: "SEK", supplier_id: null }],
    suppliers: [HETTICH, OLD],
  });
  const st = plan.items.map((i) => i.status);
  assert.deepEqual(st, ["new", "change", "same", "ambiguous", "unmatched", "error", "error", "error"]);
  const [a, b] = plan.items;
  assert.deepEqual(a.write, { component_id: "a", oem_number: "H-9071274", supplier_id: "s-h", supplier_name: "Hettich",
    unit_cost: 2.35, unit_currency: "EUR", cost_supplier_id: "s-h", cost_supplier_name: "Hettich" });
  assert.deepEqual(b.write, { component_id: "b", unit_cost: 3, unit_currency: "SEK", cost_supplier_id: null, cost_supplier_name: null });
  assert.deepEqual(b.fields, [{ field: "cost", before: "2.9 SEK", after: "3 SEK" }]);
  assert.match(plan.items[6].notes.join(" "), /not in the register/);
  assert.equal(plan.counts.new, 1);
  assert.equal(plan.counts.change, 1);
  assert.equal(plan.counts.cost, 2);
  assert.equal(plan.writes.length, 2);
  assert.match(importFingerprint(plan), /^[0-9a-f]{8}$/);
  // Another value on file makes another fingerprint: a stale preview cannot save.
  const again = planImport({ rows: sheet.rows, headers: sheet.headers, columns: guessColumns(sheet.headers), components,
    metadata: [{ component_id: "c", manufacturer_part_number: "P-1" }], costs: [], suppliers: [HETTICH, OLD] });
  assert.notEqual(importFingerprint(again), importFingerprint(plan));
});

test("a sheet without our article matches on an OEM number already on file", () => {
  const plan = planImport({ rows: [["P-1", "4"]], headers: ["OEM", "Price SEK"], columns: { oem: 0, cost: 1 }, components,
    metadata: [{ component_id: "c", manufacturer_part_number: "P-1" }], costs: [], suppliers: [] });
  assert.equal(plan.items[0].component.id, "c");
  assert.deepEqual(plan.items[0].write, { component_id: "c", unit_cost: 4, unit_currency: "SEK", cost_supplier_id: null, cost_supplier_name: null });
});

test("a plan needs a column to match on and one to load", () => {
  assert.match(planImport({ rows: [["x"]], columns: { cost: 0 } }).problems.join(), /our article/);
  assert.match(planImport({ rows: [["x"]], columns: { article: 0 } }).problems.join(), /at least one column/);
});

test("end to end: a re-costed article reaches the assemblies and keys above it, through variant groups too", () => {
  const writes = [{ component_id: "a", unit_cost: 1, unit_currency: "SEK" }, { component_id: "c", oem_number: "Z" }];
  const r = importImpact({
    writes,
    edges: [
      { id: "e1", parent_id: "door-asm", child_group_id: "g-doors" },     // a family link holds every door colour
      { id: "e2", parent_id: "module", child_id: "door-asm" },
      { id: "e3", parent_id: "other", child_id: "c" },                     // c changes only its OEM number
    ],
    members: [{ group_id: "g-doors", component_id: "a" }, { group_id: "g-doors", component_id: "b" }],
    components: [...components, { id: "door-asm", name: "Door assembly" }, { id: "module", name: "Module 580" }, { id: "other", name: "Other" }],
    mappings: [
      { id: "m1", source_type: "part", source_key: "module_m", match: "base", target_component_id: "module" },
      { id: "m2", source_type: "part", source_key: "other_key", target_component_id: "other" },
    ],
  });
  assert.deepEqual(r.costed, ["a"]);
  assert.deepEqual(r.assemblies.map((x) => x.id), ["door-asm", "module"]);
  assert.deepEqual(r.keys.map((k) => k.source_key), ["module_m"]);
});

test("one database function saves it; ready counts an OEM or a supplier part number", () => {
  const sql = read("supabase/migrations/0091_supplier_import.sql");
  assert.match(sql, /CREATE OR REPLACE FUNCTION supplier_import_save\(p_org uuid, p_items jsonb, p_user uuid\)/);
  assert.match(sql, /ON CONFLICT \(organization_id, component_id, kind\)/);
  assert.match(sql, /'actual', amt, cur/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION variant_article_facts[\s\S]*manufacturer_part_number/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION variant_family_list[\s\S]*OR nullif\(btrim\(manufacturer_part_number\), ''\) IS NOT NULL/);
  assert.doesNotMatch(sql, /\bDELETE\b|\bDROP\b/);
});

test("wired: portal-api dispatches both actions, the save checks the fingerprint, the page sits under Variants", () => {
  const idx = read("supabase/functions/portal-api/index.ts");
  assert.match(idx, /SUPPLIER_IMPORT_ACTIONS\.has\(action\)/);
  const h = read("supabase/functions/portal-api/handlers/supplier-import.ts");
  assert.match(h, /"previewSupplierImport", "saveSupplierImport"/);
  assert.match(h, /String\(body\?\.fingerprint \?\? ""\) !== fingerprint/);
  assert.match(h, /db\.rpc\("supplier_import_save"/);
  assert.match(h, /gatherComponentsImpact/);
  assert.doesNotMatch(h, /\.(insert|update|upsert|delete)\(/, "every write goes through supplier_import_save");
  const app = read("assets/app.js");
  assert.match(app, /\{ id: "supplier-import", label: "Import from a supplier sheet", build: \(\) => supplierImportPage\(token\) \}/);
  assert.match(app, /API\.post\(token, "previewSupplierImport"/);
  assert.match(app, /API\.post\(token, "saveSupplierImport", \{ \.\.\.body\(\), columns: state\.columns, fingerprint: state\.preview\.fingerprint \}\)/);
  assert.match(app, /supplier: "Needs OEM no\."/);
});
