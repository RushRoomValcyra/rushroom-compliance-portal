// 0096: drawers follow the door pattern. The set the key points at holds a
// generic box and a generic front; each resolves to a stocked variant, and the
// runner panels go on site. Names come from fields; the set is generic because
// it holds generics (genericAssemblies).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { graphFromRows, keyResult } from "../supabase/functions/_shared/variant-change-core.mjs";
import { buildName, genericAssemblies, namingLists } from "../supabase/functions/_shared/naming-core.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sql = readFileSync(join(root, "supabase/migrations/0096_drawer_restructure.sql"), "utf8");

const C = (id, name, attributes = {}, extra = {}) => ({
  id, part_number: `RR-${id}`, name, type: "part", unit_of_measure: "ea", lifecycle_status: "active", is_stocked: false, attributes, ...extra,
});
const E = (id, parent_id, child_id, quantity, fitting_stage, extra = {}) => ({ id, parent_id, child_id, child_group_id: null, slot_sources: null, quantity, fitting_stage, is_reference: false, ...extra });
const W = { panel_colour: "white" };

function rows() {
  const asm = { type: "sub_assembly" };
  return {
    attributes: [{ id: "a1", key: "panel_colour" }, { id: "a2", key: "handle_type" }, { id: "a3", key: "handle_colour" }],
    values: [
      { id: "v1", attribute_id: "a1", value: "white" }, { id: "v2", attribute_id: "a1", value: "cashmere" },
      { id: "v3", attribute_id: "a2", value: "cutout" }, { id: "v4", attribute_id: "a2", value: "knob" },
      { id: "v5", attribute_id: "a3", value: "silver" }, { id: "v6", attribute_id: "a3", value: "white" },
    ],
    components: [
      C("front", "L Cutout Drawer Front - Snow White", W), C("bottom", "L Drawer Bottom - Snow White", W),
      C("back", "L Drawer Back - Snow White", W),
      C("gs", "Drawer front handle - Silver", { handle_type: "cutout", handle_colour: "silver" }),
      C("gw", "Drawer front handle - White", { handle_type: "cutout", handle_colour: "white" }),
      C("profile", "Drawer Side Profile Set"), C("rl", "Drawer Runner - Left"), C("rr", "Drawer Runner - Right"),
      C("fastener", "Drawer Front Fastener Set"), C("panel", "Drawer installation panel UNIVERSAL"),
      C("hospa", "Hospa"), C("panhead", "Panhead"), C("euro", "EURO"), C("kh", "Panel fixing screw"),
      C("boxg", "Prepared L Drawer Box", {}, asm),
      C("boxw", "Prepared L Drawer Box - Snow White", W, { ...asm, variant_of_id: "boxg" }),
      C("frontg", "Prepared L Cutout Drawer Front", {}, asm),
      C("fs", "Prepared L Cutout Drawer Front - Snow White - Silver Cutout Handle", { ...W, handle_type: "cutout", handle_colour: "silver" }, { ...asm, variant_of_id: "frontg" }),
      C("fw", "Prepared L Cutout Drawer Front - Snow White - White Cutout Handle", { ...W, handle_type: "cutout", handle_colour: "white" }, { ...asm, variant_of_id: "frontg" }),
      C("pl", "Prepared Left Drawer Runner Panel", {}, asm), C("pr", "Prepared Right Drawer Runner Panel", {}, asm),
      C("set", "Prepared L Drawer Set", {}, asm),
    ],
    groups: [
      { id: "gfront", name: "L Drawer front", attributes: ["panel_colour"] },
      { id: "gbottom", name: "L Drawer bottom", attributes: ["panel_colour"] },
      { id: "gback", name: "L Drawer back", attributes: ["panel_colour"] },
      { id: "ggrip", name: "Drawer grip", attributes: ["handle_type", "handle_colour"] },
    ],
    members: [
      { id: "m1", group_id: "gfront", component_id: "front" }, { id: "m2", group_id: "gbottom", component_id: "bottom" },
      { id: "m3", group_id: "gback", component_id: "back" }, { id: "m4", group_id: "ggrip", component_id: "gs" },
      { id: "m5", group_id: "ggrip", component_id: "gw" },
    ],
    edges: [
      E("e1", "boxg", "profile", 1, "hub"),
      E("e2", "boxg", null, 1, "hub", { child_group_id: "gbottom", slot_sources: { panel_colour: { fixed: "white" } } }),
      E("e3", "boxg", null, 1, "hub", { child_group_id: "gback", slot_sources: { panel_colour: { fixed: "white" } } }),
      E("e4", "boxg", "panhead", 6, "hub"),
      E("e5", "boxw", "profile", 1, "hub"), E("e6", "boxw", "bottom", 1, "hub"), E("e7", "boxw", "back", 1, "hub"), E("e8", "boxw", "panhead", 6, "hub"),
      E("e9", "frontg", null, 1, "hub", { child_group_id: "gfront", slot_sources: { panel_colour: { key: "color" } } }),
      E("e10", "frontg", null, 1, "hub", { child_group_id: "ggrip", slot_sources: { handle_type: { fixed: "cutout" }, handle_colour: { rule: "grip_from_handle" } } }),
      E("e11", "frontg", "hospa", 3, "hub"), E("e12", "frontg", "fastener", 1, "hub"),
      ...["fs", "fw"].flatMap((v) => [E(`${v}1`, v, "front", 1, "hub"), E(`${v}2`, v, v === "fs" ? "gs" : "gw", 1, "hub"),
        E(`${v}3`, v, "hospa", 3, "hub"), E(`${v}4`, v, "fastener", 1, "hub")]),
      E("p1", "pl", "panel", 1, "site"), E("p2", "pl", "rl", 2, "site"), E("p3", "pl", "euro", 6, "site"),
      E("p4", "pr", "panel", 1, "site"), E("p5", "pr", "rr", 2, "site"), E("p6", "pr", "euro", 6, "site"),
      E("s1", "set", "boxg", 2, null), E("s2", "set", "frontg", 2, null),
      E("s3", "set", "pl", 1, "site"), E("s4", "set", "pr", 1, "site"), E("s5", "set", "kh", 8, "site"),
    ],
    mappings: [{ id: "map", source_type: "interior", source_key: "drawer_set_l", match: "base", target_component_id: "set", quantity_rule: "cart_quantity", is_active: true, mapping_revision: 1 }],
  };
}

const resolve = (key) => {
  const r = keyResult(graphFromRows(rows()), { source_type: "interior", source_key: key });
  return { blocks: r.blocks, articles: Object.fromEntries(r.articles.map((a) => [a.id, a.quantity])) };
};

test("a drawer key takes two stocked boxes and two stocked fronts with the right grip", () => {
  for (const [colour, front] of [["silver", "fs"], ["white", "fw"]]) {
    const r = resolve(`drawer_set_l_color_white_handle_color_${colour}`);
    assert.deepEqual(r.blocks, []);
    assert.deepEqual(r.articles, { boxw: 2, [front]: 2, panel: 2, rl: 2, rr: 2, euro: 12, kh: 8 });
  }
});

test("a colour with no front yet blocks the key instead of half a drawer", () => {
  const r = resolve("drawer_set_l_color_cashmere_handle_color_silver");
  assert.equal(r.blocks[0]?.reason, "missing_variant");
  assert.deepEqual(r.articles, {});
});

test("an assembly that holds a generic is generic", () => {
  const g = genericAssemblies(rows().edges);
  assert.deepEqual([...g].sort(), ["boxg", "frontg", "set"]);
  // plainEdges shape (family_group_id) counts too
  assert.deepEqual([...genericAssemblies([{ parent_id: "a", child_id: "m", family_group_id: "g" }, { parent_id: "b", child_id: "a" }])].sort(), ["a", "b"]);
});

test("the drawer names are the names the builder makes", () => {
  const L = namingLists({
    series: [{ id: "w", code: null, is_default: true }],
    sizes: [{ id: "L", series_id: "w", label: "L", width_mm: 800, depth_mm: 580, height_mm: 2314 }],
    terms: [{ id: "Cutout", kind: "type", label: "Cutout" }],
    items: [["drawer_front", "Drawer Front"], ["drawer_back", "Drawer Back"], ["drawer_bottom", "Drawer Bottom"], ["drawer_box", "Drawer Box"], ["drawer_set", "Drawer Set"]].map(([id, name]) => ({ id, name })),
    attributes: [
      { key: "panel_colour", kind: "colour", sort_order: 1, values: [{ value: "white", label: "Snow White" }] },
      { key: "handle_colour", kind: "colour", sort_order: 2, values: [{ value: "silver", label: "Silver" }, { value: "white", label: "White" }] },
      { key: "handle_type", kind: "type", sort_order: 7, values: [{ value: "cutout", label: "Cutout" }] },
    ],
  });
  const f = { name_series_id: "w", name_size_id: "L" };
  const comps = {
    front: { id: "front", ...f, name_type_id: "Cutout", part_type_id: "drawer_front", attributes: W },
    bottom: { id: "bottom", ...f, part_type_id: "drawer_bottom", attributes: W },
    back: { id: "back", ...f, part_type_id: "drawer_back", attributes: W },
    boxg: { id: "boxg", main_component_id: "bottom", part_type_id: "drawer_box", attributes: {} },
    boxw: { id: "boxw", main_component_id: "bottom", part_type_id: "drawer_box", attributes: W },
    frontg: { id: "frontg", main_component_id: "front", part_type_id: "drawer_front", attributes: {} },
    fs: { id: "fs", main_component_id: "front", part_type_id: "drawer_front", attributes: { ...W, handle_type: "cutout", handle_colour: "silver" } },
    set: { id: "set", main_component_id: "bottom", part_type_id: "drawer_set", attributes: {} },
  };
  const generic = genericAssemblies(rows().edges);
  const name = (id) => buildName(comps[id], comps, L, { generic: generic.has(id) }).name;
  assert.equal(name("front"), "L Cutout Drawer Front - Snow White");
  assert.equal(name("bottom"), "L Drawer Bottom - Snow White");
  assert.equal(name("back"), "L Drawer Back - Snow White");
  assert.equal(name("boxg"), "Prepared L Drawer Box");
  assert.equal(name("boxw"), "Prepared L Drawer Box - Snow White");
  assert.equal(name("frontg"), "Prepared L Cutout Drawer Front");
  assert.equal(name("fs"), "Prepared L Cutout Drawer Front - Snow White - Silver Cutout Handle");
  assert.equal(name("set"), "Prepared L Drawer Set");
  // and the migration writes exactly these
  for (const n of ["' Cutout Drawer Front - Snow White'", "' Drawer Bottom - Snow White'", "' Drawer Back - Snow White'",
    "' Drawer Box'", "' Drawer Box - Snow White'", "' Cutout Drawer Front'", "' Cutout Handle'", "' Drawer Set'"]) {
    assert.ok(sql.includes(n), n);
  }
});

test("0096 keeps the Hettich numbers and prices Matte gave", () => {
  for (const s of ["'9255307', '9353406', 19.08", "'9256872', '9303780',  9.53", "'9256873', '9303781',  9.53", "'9255838', NULL,       1.36"]) {
    assert.ok(sql.includes(s), s);
  }
});
