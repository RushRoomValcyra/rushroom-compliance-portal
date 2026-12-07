// The Variants page, phase A (read only; docs/PLANNER_MAPPINGS.md "Variants
// page"): the register, coverage per family, generics, and the wiring.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  buildRegister, combinations, buildFamilies, buildGenerics, buildVariantModel,
} from "../supabase/functions/_shared/variant-model-core.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");

const attributes = [
  { id: "a2", key: "door_type", label: "Door type", kind: "type", sort_order: 8 },
  { id: "a1", key: "panel_colour", label: "Panel colour", kind: "colour", sort_order: 1 },
];
const values = [
  { attribute_id: "a1", value: "white", label: "Snow White", sort_order: 1 },
  { attribute_id: "a1", value: "cashmere", label: "Cashmere", sort_order: 2 },
  { attribute_id: "a1", value: "old_grey", label: "Old grey", sort_order: 0, retired_at: "2026-12-01" },
  { attribute_id: "a2", value: "cutout", label: "Cutout", sort_order: 1 },
  { attribute_id: "a2", value: "flat", label: "Flat", sort_order: 2 },
];
const components = [
  { id: "d1", part_number: "RR-1", name: "Door 588 White cutout", lifecycle_status: "active", attributes: { panel_colour: "white", door_type: "cutout" } },
  { id: "d2", part_number: "RR-2", name: "Door 588 White flat", lifecycle_status: "active", attributes: { panel_colour: "white", door_type: "flat" } },
  { id: "d3", part_number: "RR-3", name: "Door 588 Cashmere old", lifecycle_status: "inactive", attributes: { panel_colour: "cashmere", door_type: "flat" } },
  { id: "g", part_number: "RR-G", name: "Prepared Door M Left/Right", lifecycle_status: "active", attributes: {} },
  { id: "v1", part_number: "RR-V1", name: "Prepared Door M Left/Right White knob black", lifecycle_status: "active", variant_of_id: "g", is_stocked: true, attributes: { panel_colour: "white" } },
];
const groups = [{ id: "f", name: "Door panel 588", attributes: ["panel_colour", "door_type"] }];
const members = [{ group_id: "f", component_id: "d1" }, { group_id: "f", component_id: "d2" }, { group_id: "f", component_id: "d3" }];
const edges = [{ parent_id: "g", child_group_id: "f", slot_sources: {}, quantity: 1 }];

test("the register is in order, retired values last and flagged", () => {
  const r = buildRegister(attributes, values);
  assert.deepEqual(r.map((a) => a.key), ["panel_colour", "door_type"]);
  assert.deepEqual(r[0].values.map((v) => v.value), ["white", "cashmere", "old_grey"]);
  assert.equal(r[0].values[2].retired, true);
});

test("combinations use active values only", () => {
  const r = buildRegister(attributes, values);
  assert.equal(combinations(["panel_colour", "door_type"], r).length, 4);
  assert.deepEqual(combinations([], r), []);
});

test("a cell is member, needed (a key blocks) or open", () => {
  const register = buildRegister(attributes, values);
  const needs = [{ family_name: "Door panel 588", attributes: { panel_colour: "cashmere", door_type: "flat" }, source_type: "door", source_key: "door_left_588mm_color_cashmere_handle_knob_color_black" }];
  const [f] = buildFamilies({ groups, members, components, edges, needs, register });
  const cell = (c, t) => f.cells.find((x) => x.values.panel_colour === c && x.values.door_type === t);
  assert.equal(cell("white", "cutout").state, "member");
  assert.equal(cell("white", "cutout").member.part_number, "RR-1");
  // The retired Cashmere door is no article: the key blocks, so the cell is red.
  assert.equal(cell("cashmere", "flat").state, "needed");
  assert.equal(cell("cashmere", "flat").key_count, 1);
  assert.equal(cell("cashmere", "cutout").state, "open");
  assert.equal(f.member_count, 2);
  assert.equal(f.needed_count, 1);
  assert.deepEqual(f.holders.map((h) => h.part_number), ["RR-G"]);
  assert.equal(f.members.find((m) => m.id === "d3").retired, true);
});

test("generics list their stocked variants", () => {
  const [g] = buildGenerics(components);
  assert.equal(g.part_number, "RR-G");
  assert.deepEqual(g.variants.map((v) => v.part_number), ["RR-V1"]);
  assert.equal(g.variants[0].is_stocked, true);
});

test("the model counts parts per value and totals", () => {
  const m = buildVariantModel({ attributes, values, groups, members, components, edges, needs: [] });
  assert.equal(m.register[0].values.find((v) => v.value === "white").parts, 3);
  assert.equal(m.totals.families, 1);
  assert.equal(m.totals.needed, 0);
});

test("wiring: portal-api serves listVariantModel; the page and read-only groups are in app.js", () => {
  const api = read("supabase/functions/portal-api/index.ts");
  assert.match(api, /action === "listVariantModel"/);
  assert.match(api, /loadVariantModel\(tdb, keys\)/);
  const app = read("assets/app.js");
  assert.match(app, /"listVariantModel"/);
  assert.match(app, /id: "variants", label: "Variants"/);
  // The old PROP-035 Variant groups card and its free-text actions are gone
  // (Matte 2026-12-07): families change only through saveVariantChange.
  for (const gone of ["createVariantGroup", "listVariantGroups", "deleteVariantGroup", "addVariantMember", "removeVariantMember"]) {
    assert.doesNotMatch(app, new RegExp(`"${gone}"`));
    assert.doesNotMatch(api, new RegExp(`action === "${gone}"`));
  }
  assert.doesNotMatch(app, /group\.variant_attribute/);
});

test("wording: these are variant groups, never families (Matte 2026-12-07); product families keep the word", () => {
  const app = read("assets/app.js");
  for (const old of ['"New family"', '"Create family"', 'label: "Families"', '"FAMILY")', '"Link a family…"', '}, "fam")', "Family links and stocked variants are made in a migration"]) {
    assert.ok(!app.includes(old), `app.js still says ${old}`);
  }
  assert.match(app, /label: "Variant groups", icon: "layers", build: familiesTab/);
  const core = read("supabase/functions/_shared/variant-change-core.mjs");
  assert.doesNotMatch(core, /"Family not found"|Give the family a name|Choose a family"/);
});
