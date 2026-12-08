// The family page's "To fix" list and listFamilyActions (Matte 2026-12-08:
// action oriented, no informational counts).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { familyActions, familyGrids } from "../supabase/functions/_shared/family-actions-core.mjs";

const m = (id, colour, door, o = {}) => ({ id, part_number: `RR-${id}`, name: `Door ${colour} ${door}`, lifecycle_status: "active",
  has_supplier_no: true, has_cost: true, attributes: { panel_colour: colour, door_type: door }, ...o });
const grid = (members, offers) => ({
  family: { id: "f1", name: "Wardrobe", status: "active" },
  offers,
  geometries: [{ id: "g1", name: "Door 397", attributes: ["panel_colour", "door_type"], column_attribute: "panel_colour", members }],
});
const OFFERS = [
  { attribute: "panel_colour", value: "white", label: "Snow White", status: "active", value_id: "v1" },
  { attribute: "panel_colour", value: "cashmere", label: "Cashmere", status: "planned", value_id: "v2" },
];

test("a ready family has nothing to fix", () => {
  const g = grid([m("1", "white", "cutout"), m("2", "white", "flat"), m("3", "cashmere", "cutout"), m("4", "cashmere", "flat")], OFFERS);
  assert.deepEqual(familyActions(g, { by_group: {} }), []);
});

test("missing articles: keys waiting come first and name the keys", () => {
  const g = grid([m("1", "white", "cutout"), m("2", "white", "flat")], OFFERS);
  const before = familyActions(g, null);
  assert.equal(before.length, 1);
  assert.equal(before[0].kind, "missing");
  assert.equal(before[0].count, 2);
  assert.match(before[0].step, /Cashmere can't go live/);
  const needs = { by_group: { g1: [{ attributes: { panel_colour: "cashmere", door_type: "flat" }, keys: ["door_397_cashmere_knob"] }] } };
  const after = familyActions(g, needs);
  assert.equal(after[0].kind, "keys_waiting");
  assert.deepEqual(after[0].keys, ["door_397_cashmere_knob"]);
  assert.match(after[0].step, /1 storefront key can't resolve/);
  assert.equal(after[0].offer.value_id, "v2");
});

test("OEM no. and cost gaps list the live articles once, never retired ones", () => {
  const g = grid([m("1", "white", "cutout", { has_supplier_no: false }), m("2", "white", "flat", { has_cost: false }),
    m("3", "cashmere", "cutout", { lifecycle_status: "inactive", has_supplier_no: false }), m("4", "cashmere", "flat")], OFFERS);
  const items = familyActions(g, { by_group: {} });
  assert.deepEqual(items.map((i) => i.kind), ["no_oem", "no_cost"]);
  assert.deepEqual(items[0].articles.map((a) => a.id), ["1"]);
  assert.match(items[0].step, /Purchasing/);
  assert.deepEqual(items[1].articles.map((a) => a.id), ["2"]);
});

test("a retired colour asks for nothing", () => {
  const g = grid([m("1", "white", "cutout")], [OFFERS[0], { ...OFFERS[1], status: "retired" }]);
  assert.deepEqual(familyActions(g, null), []);
  assert.deepEqual(familyGrids(g)[0].cols, ["white"]);
});

test("the family page has no informational counts or sales words", () => {
  const src = fs.readFileSync(new URL("../assets/app.js", import.meta.url), "utf8");
  const page = src.slice(src.indexOf("function productFamilyGrid("), src.indexOf("function variantGapsTab("));
  for (const gone of ["parts made in", "What this family sells", "var-summary", "Sold"]) assert.ok(!page.includes(gone), gone);
  assert.ok(page.includes("FA.familyActions("));
  assert.ok(!/active: "Sold"/.test(src));
});

test("listFamilyActions is served to people and to agents", () => {
  const h = fs.readFileSync(new URL("../supabase/functions/portal-api/handlers/variant-families.ts", import.meta.url), "utf8");
  assert.match(h, /"listFamilyActions"\]\)/);
  const idx = fs.readFileSync(new URL("../supabase/functions/portal-api/index.ts", import.meta.url), "utf8");
  assert.match(idx, /action === "listFamilyActions" && !body\.token && operationsServiceRefusal/);
});

test("a colour in use with an empty cell no key asks for is not listed", () => {
  const g = {
    family: { id: "f1", name: "Wardrobe", status: "active" },
    offers: ["silver", "black"].map((v) => ({ attribute: "handle_colour", value: v, label: v, status: "active", value_id: v })),
    geometries: [{ id: "h", name: "Door handle", attributes: ["handle_type", "handle_colour"], column_attribute: "handle_colour", members: [
      m("1", "x", "x", { attributes: { handle_type: "cutout", handle_colour: "silver" } }),
      m("2", "x", "x", { attributes: { handle_type: "knob", handle_colour: "black" } })] }],
  };
  assert.deepEqual(familyActions(g, null), []);
  assert.deepEqual(familyActions(g, { by_group: {} }), []);
  const waiting = familyActions(g, { by_group: { h: [{ attributes: { handle_type: "knob", handle_colour: "silver" }, keys: ["k1"] }] } });
  assert.equal(waiting.length, 1);
  assert.equal(waiting[0].kind, "keys_waiting");
});
