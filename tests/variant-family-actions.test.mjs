// Variants at scale, phase 3 (docs/PLANNER_MAPPINGS.md "Variants at scale,
// phase 3"): Add colour, Create missing and Phase out on a product family.
// Each is previewed against every live key with the resolver and saved by one
// database function (0089, variant_family_save).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { previewVariantChange, CHANGE_KINDS, ADMIN_KINDS } from "../supabase/functions/_shared/variant-change-core.mjs";
import { articleName, planFamilyCells } from "../supabase/functions/_shared/family-change-core.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");

const C = (id, name, attributes = {}, extra = {}) => ({
  id, part_number: `RR-${id}`, name, type: "part", unit_of_measure: "pcs", lifecycle_status: "active", is_stocked: false, attributes, ...extra,
});

// One family, two geometries: a door panel by colour and door type (cutout and
// flat in White), and a handle by type and colour. A generic door links both.
// Cashmere is planned; Green is in the register but not offered.
function rows() {
  return {
    attributes: [
      { id: "a1", key: "panel_colour", label: "Panel colour" },
      { id: "a2", key: "door_type", label: "Door type" },
      { id: "a3", key: "handle_type", label: "Handle type" },
      { id: "a4", key: "handle_colour", label: "Handle colour" },
      { id: "a5", key: "hardware_finish", label: "Hardware finish" },
    ],
    values: [
      { id: "white", attribute_id: "a1", value: "white", label: "Snow White" },
      { id: "cashmere", attribute_id: "a1", value: "cashmere", label: "Cashmere" },
      { id: "green", attribute_id: "a1", value: "green", label: "Green" },
      { id: "old", attribute_id: "a1", value: "old_grey", label: "Old Grey", retired_at: "2026-12-01" },
      { id: "cutout", attribute_id: "a2", value: "cutout", label: "With cutout" },
      { id: "flat", attribute_id: "a2", value: "flat", label: "Flat" },
      { id: "ht_cut", attribute_id: "a3", value: "cutout", label: "Cutout" },
      { id: "ht_knob", attribute_id: "a3", value: "knob", label: "Knob" },
      { id: "silver", attribute_id: "a4", value: "silver", label: "Silver" },
      { id: "steel", attribute_id: "a5", value: "steel", label: "Steel" },
    ],
    components: [
      C("pwc", "M Door - White", { panel_colour: "white", door_type: "cutout" }),
      C("pwf", "M Flat Door - White", { panel_colour: "white", door_type: "flat" }),
      C("hcs", "Cutout handle - Silver", { handle_type: "cutout", handle_colour: "silver" }),
      C("hks", "Knob - Silver", { handle_type: "knob", handle_colour: "silver" }),
      C("back", "Drawer back", { panel_colour: "white" }),
      C("gen", "Prepared Door", {}, { type: "sub_assembly" }),
    ],
    groups: [
      { id: "fp", name: "Door panel", attributes: ["panel_colour", "door_type"] },
      { id: "fh", name: "Door handle", attributes: ["handle_type", "handle_colour"] },
    ],
    members: [
      { id: "m1", group_id: "fp", component_id: "pwc" },
      { id: "m2", group_id: "fp", component_id: "pwf" },
      { id: "m3", group_id: "fh", component_id: "hcs" },
      { id: "m4", group_id: "fh", component_id: "hks" },
    ],
    edges: [
      { id: "e1", parent_id: "gen", child_id: null, child_group_id: "fp", slot_sources: { panel_colour: { key: "color" }, door_type: { rule: "door_type_from_handle" } }, quantity: 1 },
      { id: "e2", parent_id: "gen", child_id: null, child_group_id: "fh", slot_sources: { handle_type: { key: "handle_type" }, handle_colour: { key: "handle_color" } }, quantity: 1 },
      // A part linked on its own keeps its colour (Matte 2026-12-06): never "wrong colour".
      { id: "e3", parent_id: "gen", child_id: "back", quantity: 1 },
    ],
    mappings: [
      { id: "md", source_type: "door", source_key: "door", match: "base", target_component_id: "gen", quantity_rule: "cart_quantity", mapping_revision: 1, is_active: true },
    ],
    families: [{ id: "fam", code: "wardrobe", name: "Wardrobe", status: "active" }],
    family_groups: [{ id: "fg1", family_id: "fam", group_id: "fp" }, { id: "fg2", family_id: "fam", group_id: "fh" }],
    offers: [
      { id: "o1", family_id: "fam", attribute_value_id: "white", status: "active" },
      { id: "o2", family_id: "fam", attribute_value_id: "cashmere", status: "planned" },
      { id: "o3", family_id: "fam", attribute_value_id: "cutout", status: "active" },
      { id: "o4", family_id: "fam", attribute_value_id: "flat", status: "active" },
      { id: "o5", family_id: "fam", attribute_value_id: "ht_cut", status: "active" },
      { id: "o6", family_id: "fam", attribute_value_id: "ht_knob", status: "active" },
      { id: "o7", family_id: "fam", attribute_value_id: "silver", status: "active" },
    ],
  };
}
const keys = [
  { source_type: "door", source_key: "door_color_white_handle_cutout_color_silver" },
  { source_type: "door", source_key: "door_color_white_handle_knob_color_silver" },
  { source_type: "door", source_key: "door_color_cashmere_handle_cutout_color_silver" },
  { source_type: "door", source_key: "door_color_cashmere_handle_knob_color_silver" },
  { source_type: "door", source_key: "door_color_green_handle_knob_color_silver" },
];

test("phase 3 kinds are listed; adding and phasing out a colour is admin only, creating articles is not", () => {
  for (const k of ["family_add_colour", "family_phase_out", "family_create_missing"]) assert.ok(CHANGE_KINDS.includes(k));
  assert.ok(ADMIN_KINDS.has("family_add_colour"));
  assert.ok(ADMIN_KINDS.has("family_phase_out"));
  assert.ok(!ADMIN_KINDS.has("family_create_missing"));
});

test("a missing cell is a row the geometry already has, in the new colour; it never invents a row", () => {
  const p = planFamilyCells(rows(), "fam", { valueId: "cashmere" });
  assert.deepEqual(p.problems, []);
  assert.deepEqual(p.missing.map((c) => [c.group_id, c.code, c.template_id]).sort(), [
    ["fp", "door_type=cutout;panel_colour=cashmere", "pwc"],
    ["fp", "door_type=flat;panel_colour=cashmere", "pwf"],
  ]);
  // The handle geometry does not vary by panel colour: nothing there.
  assert.equal(p.geometries.find((g) => g.group_id === "fh"), undefined);
});

test("names: the sibling's name with its colour swapped, by label or by the value in words", () => {
  const r = rows();
  const g = r.groups[0];
  // "White" is the value in words; its label is "Snow White".
  assert.equal(articleName(r, g, r.components[0], { panel_colour: "cashmere", door_type: "cutout" }), "M Door - Cashmere");
  assert.equal(articleName(r, g, r.components[1], { panel_colour: "cashmere", door_type: "flat" }), "M Flat Door - Cashmere");
  // A name without the colour: base before " - ", then the new label.
  assert.equal(articleName(r, g, { name: "Panel 580 - W", attributes: { panel_colour: "white", door_type: "flat" } }, { panel_colour: "cashmere", door_type: "flat" }), "Panel 580 - Cashmere");
  // The geometry's template wins.
  assert.equal(articleName(r, { ...g, name_template: "M door {door_type} {panel_colour}" }, r.components[0], { panel_colour: "cashmere", door_type: "cutout" }), "M door With cutout Cashmere");
});

test("Create missing: the Cashmere keys build, nothing else moves, one rpc saves it", () => {
  const p = previewVariantChange({ rows: rows(), change: { kind: "family_create_missing", family_id: "fam", value_id: "cashmere" }, keys });
  assert.deepEqual(p.problems, []);
  assert.equal(p.counts.now_builds, 2);
  assert.equal(p.counts.now_blocks + p.counts.changes + p.counts.recoloured + p.counts.wrong_colour, 0);
  assert.deepEqual(p.keys.map((k) => k.source_key).sort(), [
    "door_color_cashmere_handle_cutout_color_silver", "door_color_cashmere_handle_knob_color_silver"]);
  assert.deepEqual(p.family.create.map((c) => [c.name, c.keys.length]).sort(), [["M Door - Cashmere", 1], ["M Flat Door - Cashmere", 1]]);
  assert.equal(p.writes.length, 1);
  assert.equal(p.writes[0].fn, "variant_family_save");
  assert.equal(p.writes[0].args.p_offer, null);
  assert.deepEqual(p.writes[0].args.p_articles.map((a) => a.template_id).sort(), ["pwc", "pwf"]);
  assert.match(p.notes.join(" "), /no supplier article number and no cost/);
});

test("Create missing on a value the family does not offer is refused; so is a cell that is not missing", () => {
  const r = rows();
  assert.match(previewVariantChange({ rows: r, change: { kind: "family_create_missing", family_id: "fam", value_id: "green" }, keys }).problems.join(), /does not offer Green/);
  const p = previewVariantChange({ rows: r, change: { kind: "family_create_missing", family_id: "fam", value_id: "cashmere",
    cells: [{ group_id: "fp", code: "door_type=cutout;panel_colour=white" }] }, keys });
  assert.match(p.problems.join(), /not a missing cell/);
  // A chosen cell limits what is made.
  const one = previewVariantChange({ rows: r, change: { kind: "family_create_missing", family_id: "fam", value_id: "cashmere",
    cells: [{ group_id: "fp", code: "door_type=flat;panel_colour=cashmere" }] }, keys });
  assert.deepEqual(one.problems, []);
  assert.deepEqual(one.family.create.map((c) => c.name), ["M Flat Door - Cashmere"]);
  assert.equal(one.family.skipped, 1);
  assert.equal(one.counts.now_builds, 1);
});

test("Add colour: the offer and its articles in one save; a value no geometry varies by, or a retired one, is refused", () => {
  const p = previewVariantChange({ rows: rows(), change: { kind: "family_add_colour", family_id: "fam", value_id: "green", status: "active" }, keys });
  assert.deepEqual(p.problems, []);
  assert.deepEqual(p.family.offer, { value_id: "green", status: "active", from: null });
  assert.deepEqual(p.family.create.map((c) => c.name).sort(), ["M Door - Green", "M Flat Door - Green"]);
  assert.deepEqual(p.writes[0].args.p_offer, { value_id: "green", status: "active" });
  assert.equal(p.counts.now_builds, 1);   // the one Green key in the list
  // Without creating: the offer only, and no key moves.
  const only = previewVariantChange({ rows: rows(), change: { kind: "family_add_colour", family_id: "fam", value_id: "green", create: false }, keys });
  assert.deepEqual(only.writes[0].args.p_articles, []);
  assert.equal(only.writes[0].args.p_offer.status, "planned");
  assert.equal(only.keys.length, 0);
  assert.match(previewVariantChange({ rows: rows(), change: { kind: "family_add_colour", family_id: "fam", value_id: "steel" }, keys }).problems.join(), /No geometry .* varies by Hardware finish/);
  assert.match(previewVariantChange({ rows: rows(), change: { kind: "family_add_colour", family_id: "fam", value_id: "old" }, keys }).problems.join(), /retired/);
});

test("Phase out: no key changes, the keys still building the colour are listed, and the save sets phasing_out", () => {
  const p = previewVariantChange({ rows: rows(), change: { kind: "family_phase_out", family_id: "fam", value_id: "white" }, keys });
  assert.deepEqual(p.problems, []);
  assert.equal(p.keys.length, 0);
  assert.deepEqual(p.family.offer, { value_id: "white", status: "phasing_out", from: "active" });
  assert.deepEqual(p.family.keys_using.map((k) => k.source_key).sort(), [
    "door_color_white_handle_cutout_color_silver", "door_color_white_handle_knob_color_silver"]);
  assert.deepEqual(p.writes[0].args.p_articles, []);
  // Phasing out a colour the family does not offer is refused.
  assert.match(previewVariantChange({ rows: rows(), change: { kind: "family_phase_out", family_id: "fam", value_id: "green" }, keys }).problems.join(), /does not offer Green/);
});

test("a part linked on its own is not reported in the wrong colour", () => {
  const p = previewVariantChange({ rows: rows(), change: { kind: "family_create_missing", family_id: "fam", value_id: "cashmere" }, keys });
  // The Cashmere keys get the white drawer back through a fixed link; that is deliberate.
  assert.ok(p.keys.every((k) => !k.wrong_colour.length));
});

test("the fingerprint covers the articles, so a different plan cannot be saved with an old preview", () => {
  const a = previewVariantChange({ rows: rows(), change: { kind: "family_create_missing", family_id: "fam", value_id: "cashmere" }, keys });
  const r = rows();
  r.components.find((c) => c.id === "pwf").name = "M Flat Door - White (new)";
  const b = previewVariantChange({ rows: r, change: { kind: "family_create_missing", family_id: "fam", value_id: "cashmere" }, keys });
  assert.notEqual(a.fingerprint, b.fingerprint);
});

test("0089: one function saves it, checks the rules again, and is closed to the browser", () => {
  const sql = read("supabase/migrations/0089_family_colour_actions.sql");
  assert.match(sql, /CREATE OR REPLACE FUNCTION variant_family_save\(/);
  assert.match(sql, /is not an attribute it varies by/);
  assert.match(sql, /does not offer/);
  assert.match(sql, /REVOKE ALL ON FUNCTION variant_family_save\(uuid, uuid, jsonb, jsonb, uuid\) FROM PUBLIC, anon, authenticated/);
  assert.doesNotMatch(sql, /CREATE TABLE/);
});

test("wiring: the grid reads value ids and the page offers the three actions", () => {
  const handler = read("supabase/functions/portal-api/handlers/variant-families.ts");
  assert.match(handler, /o\.value_id = idOf\.get/);
  const edit = read("supabase/functions/portal-api/handlers/variant-edit.ts");
  for (const t of ["product_families", "product_family_groups", "product_family_offers", "name_template"]) assert.ok(edit.includes(t), t);
  const app = read("assets/app.js");
  for (const k of ["family_add_colour", "family_phase_out", "family_create_missing"]) assert.ok(app.includes(`kind: "${k}"`), k);
});

// Retire (Dec 7, decision 6): a colour that is phased out, once no open order holds it.
function withCashmere() {
  const r = rows();
  r.offers.find((o) => o.id === "o2").status = "phasing_out";
  r.components.push(
    C("pcc", "M Door - Cashmere", { panel_colour: "cashmere", door_type: "cutout" }),
    C("pcf", "M Flat Door - Cashmere", { panel_colour: "cashmere", door_type: "flat" }),
    // A stocked variant of the generic in Cashmere, holding the panel.
    C("vc", "Prepared Door - Cashmere Cutout Silver", { panel_colour: "cashmere", door_type: "cutout", handle_type: "cutout", handle_colour: "silver" },
      { type: "sub_assembly", is_stocked: true, variant_of_id: "gen" }),
  );
  r.members.push({ id: "m5", group_id: "fp", component_id: "pcc" }, { id: "m6", group_id: "fp", component_id: "pcf" });
  r.edges.push({ id: "e5", parent_id: "vc", child_id: "pcc", quantity: 1 }, { id: "e6", parent_id: "vc", child_id: "hcs", quantity: 1 });
  return r;
}

test("Retire is admin only and listed", () => {
  assert.ok(CHANGE_KINDS.includes("family_retire"));
  assert.ok(ADMIN_KINDS.has("family_retire"));
});

test("Retire: the family's articles in the colour go inactive, keys in it wait, one rpc saves it", () => {
  const p = previewVariantChange({ rows: withCashmere(), keys, change: { kind: "family_retire", family_id: "fam", value_id: "cashmere" } });
  assert.deepEqual(p.problems, []);
  assert.deepEqual(p.family.retire.articles.map((a) => a.id).sort(), ["pcc", "pcf", "vc"]);
  assert.deepEqual(p.family.offer, { value_id: "cashmere", status: "retired", from: "phasing_out" });
  // The two Cashmere keys built before; now they wait. White keys are untouched.
  assert.deepEqual(p.keys.map((k) => [k.source_key, k.effect]).sort(), [
    ["door_color_cashmere_handle_cutout_color_silver", "now_blocks"],
    ["door_color_cashmere_handle_knob_color_silver", "now_blocks"],
  ]);
  const w = p.writes[0];
  assert.equal(w.fn, "variant_family_retire");
  assert.deepEqual({ ...w.args, p_articles: [...w.args.p_articles].sort() }, { p_family: "fam", p_value: "cashmere", p_articles: ["pcc", "pcf", "vc"] });
});

test("Retire is refused for an offered colour, a retired one, and while an assembly holds an article by a plain link", () => {
  const active = previewVariantChange({ rows: rows(), keys, change: { kind: "family_retire", family_id: "fam", value_id: "white" } });
  assert.match(active.problems.join(" "), /Phase out Snow White first/);
  const r = withCashmere();
  r.components.push(C("kit", "Showroom kit", {}, { type: "sub_assembly" }));
  r.edges.push({ id: "e9", parent_id: "kit", child_id: "pcf", quantity: 1 });
  const held = previewVariantChange({ rows: r, keys, change: { kind: "family_retire", family_id: "fam", value_id: "cashmere" } });
  assert.match(held.problems.join(" "), /RR-kit holds RR-pcf by a plain link/);
  const s = withCashmere();
  s.offers.find((o) => o.id === "o2").status = "retired";
  assert.match(previewVariantChange({ rows: s, keys, change: { kind: "family_retire", family_id: "fam", value_id: "cashmere" } }).problems.join(" "), /already retired/);
  assert.match(previewVariantChange({ rows: s, keys, change: { kind: "family_add_colour", family_id: "fam", value_id: "cashmere" } }).problems.join(" "), /not built yet/);
});

test("Retire keeps an article another family still sells in the colour", () => {
  const r = withCashmere();
  r.families.push({ id: "fam2", code: "hall", name: "Hall", status: "active" });
  r.family_groups.push({ id: "fg3", family_id: "fam2", group_id: "fp" });
  r.offers.push({ id: "o9", family_id: "fam2", attribute_value_id: "cashmere", status: "active" });
  const p = previewVariantChange({ rows: r, keys, change: { kind: "family_retire", family_id: "fam", value_id: "cashmere" } });
  assert.deepEqual(p.family.retire.kept.map((k) => k.id).sort(), ["pcc", "pcf", "vc"]);
  assert.deepEqual(p.family.retire.articles, []);
  assert.equal(p.keys.length, 0);
});

test("0090: one function retires it, checks the rules again, and is closed to the browser; the handler asks Order Operations", () => {
  const sql = read("supabase/migrations/0090_family_retire_colour.sql");
  assert.match(sql, /CREATE OR REPLACE FUNCTION variant_family_retire\(/);
  for (const t of ["phase out % first", "another family still sells", "by a plain link", "lifecycle_status = 'inactive'"]) assert.ok(sql.includes(t), t);
  assert.match(sql, /REVOKE ALL ON FUNCTION variant_family_retire\(uuid, uuid, uuid, uuid\[\], uuid\) FROM PUBLIC, anon, authenticated/);
  assert.doesNotMatch(sql, /CREATE TABLE|ADD COLUMN/i);
  const edit = read("supabase/functions/portal-api/handlers/variant-edit.ts");
  assert.match(edit, /family_retire/);
  assert.match(edit, /gatherComponentsImpact/);
  assert.match(edit, /Open orders still hold it/);
  const app = read("assets/app.js");
  assert.ok(app.includes('kind: "family_retire"'));
  assert.ok(app.includes('kind: "make_variants", generic_id: generic.id, codes: [...chosen]'));
});
