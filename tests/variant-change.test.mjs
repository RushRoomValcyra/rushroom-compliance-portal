// The Variants page, phase B (docs/PLANNER_MAPPINGS.md "Variants page, phase
// B"): each change is previewed against every live key with the resolver, and
// refused when it breaks a rule or gives a key a part in another colour.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  applyVariantChange, previewVariantChange, graphFromRows, keyResult, ADMIN_KINDS, CHANGE_KINDS,
} from "../supabase/functions/_shared/variant-change-core.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");

const C = (id, name, attributes = {}, extra = {}) => ({
  id, part_number: `RR-${id}`, name, type: "part", unit_of_measure: "pcs", lifecycle_status: "active", is_stocked: false, attributes, ...extra,
});

function rows() {
  return {
    attributes: [
      { id: "a1", key: "panel_colour", label: "Panel colour", kind: "colour", sort_order: 1 },
      { id: "a2", key: "handle_type", label: "Handle type", kind: "type", sort_order: 2 },
    ],
    values: [
      { id: "v1", attribute_id: "a1", value: "white", label: "Snow White", sort_order: 1, retired_at: null },
      { id: "v2", attribute_id: "a1", value: "cashmere", label: "Cashmere", sort_order: 2, retired_at: null },
      { id: "v3", attribute_id: "a2", value: "cutout", label: "Cutout", sort_order: 1, retired_at: null },
      { id: "v4", attribute_id: "a2", value: "knob", label: "Knob", sort_order: 2, retired_at: null },
    ],
    components: [
      C("pw", "Side panel White", { panel_colour: "white" }),
      C("pc", "Side panel Cashmere", { panel_colour: "cashmere" }),
      C("hinge", "Hinge"),
      C("gen", "Side assembly", {}, { type: "sub_assembly" }),
      C("wa", "Side assembly White", {}, { type: "sub_assembly" }),
    ],
    groups: [{ id: "f", name: "Side panel", attributes: ["panel_colour"] }],
    members: [{ id: "m1", group_id: "f", component_id: "pw" }],
    edges: [
      { id: "e1", parent_id: "gen", child_id: null, child_group_id: "f", slot_sources: { panel_colour: { key: "color" } }, quantity: 1 },
      { id: "e2", parent_id: "gen", child_id: "hinge", quantity: 2 },
      { id: "e3", parent_id: "wa", child_id: "pw", quantity: 1 },
    ],
    mappings: [
      { id: "mb", source_type: "storefront", source_key: "side", match: "base", target_component_id: "gen", quantity_rule: "cart_quantity", fixed_quantity: null, mapping_revision: 1, is_active: true },
      { id: "mx", source_type: "storefront", source_key: "top_color_white", match: "exact", target_component_id: "wa", quantity_rule: "cart_quantity", fixed_quantity: null, mapping_revision: 1, is_active: true },
    ],
  };
}
const keys = [
  { source_type: "storefront", source_key: "side_color_white" },
  { source_type: "storefront", source_key: "side_color_cashmere" },
  { source_type: "storefront", source_key: "top_color_white" },
  { source_type: "storefront", source_key: "top_color_cashmere" },
];

test("the base graph: White builds, Cashmere waits on the family", () => {
  const g = graphFromRows(rows());
  assert.equal(keyResult(g, keys[0]).status, "builds");
  const c = keyResult(g, keys[1]);
  assert.equal(c.status, "blocks");
  assert.equal(c.blocks[0].reason, "missing_variant");
});

test("adding the Cashmere side panel to the family makes the Cashmere key build, and nothing else changes", () => {
  const p = previewVariantChange({ rows: rows(), change: { kind: "family_add_member", group_id: "f", component_id: "pc" }, keys });
  assert.deepEqual(p.problems, []);
  assert.equal(p.keys.length, 1);
  assert.equal(p.keys[0].source_key, "side_color_cashmere");
  assert.equal(p.keys[0].effect, "now_builds");
  assert.deepEqual(p.keys[0].added.map((a) => a.id).sort(), ["hinge", "pc"]);
  assert.equal(p.writes[0].table, "component_variant_members");
});

test("removing the White member blocks the White key, and the preview says so", () => {
  const p = previewVariantChange({ rows: rows(), change: { kind: "family_remove_member", group_id: "f", component_id: "pw" }, keys });
  assert.deepEqual(p.problems, []);
  assert.equal(p.keys[0].effect, "now_blocks");
  assert.equal(p.counts.now_blocks, 1);
});

test("a member must carry the family's attributes and differ from the others", () => {
  let p = applyVariantChange(rows(), { kind: "family_add_member", group_id: "f", component_id: "hinge" });
  assert.match(p.problems.join(), /has no panel_colour/);
  const r = rows();
  r.components.push(C("pw2", "Side panel White 2", { panel_colour: "white" }));
  p = applyVariantChange(r, { kind: "family_add_member", group_id: "f", component_id: "pw2" });
  assert.match(p.problems.join(), /same panel_colour=white/);
});

test("part attributes come from the register, and a member keeps what its family varies by", () => {
  let p = applyVariantChange(rows(), { kind: "part_attributes", component_id: "pw", attributes: { panel_colour: "beige" } });
  assert.match(p.problems.join(), /beige is not a value of panel_colour/);
  p = applyVariantChange(rows(), { kind: "part_attributes", component_id: "pw", attributes: {} });
  assert.match(p.problems.join(), /has no panel_colour/);
  p = applyVariantChange(rows(), { kind: "part_attributes", component_id: "hinge", attributes: { panel_colour: "white" } });
  assert.deepEqual(p.problems, []);
  assert.equal(p.writes[0].history.after.panel_colour, "white");
});

test("re-colouring a member changes what the keys get, and a part in another colour than the key is refused", () => {
  const p = previewVariantChange({ rows: rows(), change: { kind: "part_attributes", component_id: "pw", attributes: { panel_colour: "cashmere" } }, keys });
  const white = p.keys.find((k) => k.source_key === "side_color_white");
  const cash = p.keys.find((k) => k.source_key === "side_color_cashmere");
  assert.equal(white.effect, "now_blocks");
  assert.equal(cash.effect, "now_builds");
  // top_color_white maps exactly to an assembly holding pw, now Cashmere: wrong colour.
  const top = p.keys.find((k) => k.source_key === "top_color_white");
  assert.equal(top.effect, "recoloured", "the same articles, now in another colour than the key");
  assert.equal(top.wrong_colour[0].has, "cashmere");
  assert.match(p.problems.join(), /another colour/);
});

test("a value is added once, never twice, and retiring one in use is refused", () => {
  let p = applyVariantChange(rows(), { kind: "value_add", attribute_key: "panel_colour", value: "chinchilla_grey", label: "Chinchilla Grey" });
  assert.deepEqual(p.problems, []);
  assert.match(p.notes[0], /1 variant group varies by panel_colour/);
  p = applyVariantChange(rows(), { kind: "value_add", attribute_key: "panel_colour", value: "white", label: "x" });
  assert.match(p.problems.join(), /already a value/);
  p = applyVariantChange(rows(), { kind: "value_add", attribute_key: "panel_colour", value: "Cash Mere", label: "x" });
  assert.match(p.problems.join(), /lower case/);
  p = applyVariantChange(rows(), { kind: "value_update", value_id: "v1", retired: true });
  assert.match(p.problems.join(), /active part/);
  const r = rows();
  r.values.push({ id: "v9", attribute_id: "a1", value: "sky_blue", label: "Sky Blue", sort_order: 9, retired_at: null });
  p = applyVariantChange(r, { kind: "value_update", value_id: "v9", retired: true });
  assert.deepEqual(p.problems, []);
  assert.equal(p.writes[0].patch.retired_at, "now");
  assert.ok(ADMIN_KINDS.has("value_add") && ADMIN_KINDS.has("value_update") && !ADMIN_KINDS.has("part_attributes"));
});

test("a family linked by an assembly keeps its attributes until the link changes", () => {
  const p = applyVariantChange(rows(), { kind: "family_attributes", group_id: "f", attributes: ["panel_colour", "handle_type"] });
  assert.match(p.problems.join(), /link this variant group|links this variant group/);
  const q = applyVariantChange(rows(), { kind: "family_create", name: "Shelf", attributes: ["panel_colour"] });
  assert.deepEqual(q.problems, []);
  assert.equal(q.writes[0].row.name, "Shelf");
});

test("widening a mapping to all colours: the White key keeps its parts, the Cashmere key gets White parts and is refused", () => {
  const p = previewVariantChange({ rows: rows(), change: { kind: "mapping_all_colours", mapping_id: "mx" }, keys });
  const cash = p.keys.find((k) => k.source_key === "top_color_cashmere");
  assert.equal(cash.effect, "now_builds");
  assert.equal(cash.wrong_colour[0].has, "white");
  assert.equal(p.keys.find((k) => k.source_key === "top_color_white"), undefined);
  assert.match(p.problems.join(), /another colour/);
  assert.deepEqual(p.writes.map((w) => w.op), ["supersede", "insert_base"]);
  assert.equal(p.writes[1].row.source_key, "top");
});

test("the fingerprint is the same for the same change and data, and moves when the data does", () => {
  const change = { kind: "family_add_member", group_id: "f", component_id: "pc" };
  const a = previewVariantChange({ rows: rows(), change, keys });
  const b = previewVariantChange({ rows: rows(), change, keys });
  assert.equal(a.fingerprint, b.fingerprint);
  const r = rows();
  r.edges[1] = { ...r.edges[1], quantity: 3 };
  const c = previewVariantChange({ rows: r, change, keys });
  assert.notEqual(a.fingerprint, c.fingerprint);
});

test("wiring: portal-api routes both actions, admin only for the register, and the page uses them", () => {
  const index = read("supabase/functions/portal-api/index.ts");
  assert.match(index, /VARIANT_EDIT_ACTIONS\.has\(action\)/);
  const handler = read("supabase/functions/portal-api/handlers/variant-edit.ts");
  assert.match(handler, /ADMIN_KINDS\.has\(change\.kind\)/);
  assert.match(handler, /fingerprint/);
  const app = read("assets/app.js");
  assert.match(app, /previewVariantChange/);
  assert.match(app, /saveVariantChange/);
  for (const k of CHANGE_KINDS) assert.match(app, new RegExp(`"${k}"`), `the page offers ${k}`);
});
