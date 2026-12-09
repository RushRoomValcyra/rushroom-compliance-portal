// Names built from fields (docs/BOM_CONSISTENCY.md §8, Matte 2026-12-08).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  namingLists, buildName, namingFindings, hasNamingFields, releaseStates, handleEnding,
} from "../supabase/functions/_shared/naming-core.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

const rawLists = {
  series: [{ id: "w", code: null, is_default: true }, { id: "hw", code: "HW", is_default: false }],
  sizes: [
    { id: "L", series_id: "w", label: "L", width_mm: 800, depth_mm: 580, height_mm: 2314 },
    { id: "S", series_id: "w", label: "S", width_mm: 400, depth_mm: 580, height_mm: 2314 },
    { id: "hS", series_id: "hw", label: "S", width_mm: 450, depth_mm: 350, height_mm: 2000 },
  ],
  terms: [
    { id: "lr", kind: "position", label: "Left/Right" }, { id: "mid", kind: "position", label: "Middle" },
    { id: "flat", kind: "type", label: "Flat" }, { id: "cut", kind: "type", label: "Cutout" },
    { id: "led", kind: "type", label: "LED" },
  ],
  items: [{ id: "door", name: "Door" }, { id: "shelf", name: "Shelf" }, { id: "side", name: "Side Panel" }],
  attributes: [
    { key: "panel_colour", kind: "colour", sort_order: 1, values: [{ value: "white", label: "Snow White" }] },
    { key: "handle_colour", kind: "colour", sort_order: 2, values: [{ value: "gold", label: "Gold" }] },
    { key: "handle_type", kind: "type", sort_order: 7, values: [{ value: "knob", label: "Knob" }, { value: "none", label: "No handle" }] },
    { key: "door_type", kind: "type", sort_order: 8, values: [{ value: "flat", label: "Flat" }] },
  ],
};
const L = namingLists(rawLists);

const door = { id: "d1", name: "L Left/Right Flat Door - Snow White", name_size_id: "L", name_position_id: "lr",
  name_type_id: "flat", part_type_id: "door", attributes: { panel_colour: "white", door_type: "flat" } };
const comps = { d1: door };

test("a part's name is built in field order, values after ' - '", () => {
  assert.equal(buildName(door, comps, L).name, "L Left/Right Flat Door - Snow White");
});

test("the default series adds no word, another series adds its code", () => {
  const p = { id: "x", name_size_id: "hS", name_series_id: "hw", part_type_id: "shelf" };
  assert.equal(buildName(p, {}, L).name, "HW S Shelf");
});

test("dimensions appear only when off the size's standard module", () => {
  const std = { id: "a", name_size_id: "S", module_depth_mm: 580, part_type_id: "side" };
  const shallow = { id: "b", name_size_id: "S", module_depth_mm: 380, part_type_id: "side" };
  assert.equal(buildName(std, {}, L).name, "S Side Panel");
  assert.equal(buildName(shallow, {}, L).name, "S Side Panel D380");
});

test("the Variant word comes last before the values", () => {
  const p = { id: "v", name_position_id: "mid", part_type_id: "side", name_variant: "Drill B", attributes: { panel_colour: "white" } };
  assert.equal(buildName(p, {}, L).name, "Middle Side Panel Drill B - Snow White");
});

test("a part without an Item cannot be built", () => {
  const r = buildName({ id: "n", name_size_id: "L" }, {}, L);
  assert.equal(r.name, null);
  assert.deepEqual(r.missing, ["item"]);
});

test("a Prepared assembly is named after its main part, with the handle ending", () => {
  const a = { id: "p1", main_component_id: "d1", attributes: { handle_type: "knob", handle_colour: "gold", panel_colour: "white" } };
  assert.equal(buildName(a, comps, L).name, "Prepared L Left/Right Flat Door - Snow White - Gold Knob Handle");
  const none = { id: "p2", main_component_id: "d1", attributes: { handle_type: "none" } };
  assert.equal(buildName(none, comps, L).name, "Prepared L Left/Right Flat Door - Snow White - No Handle");
  assert.equal(handleEnding({ attributes: {} }, L), null);
});

test("a generic Prepared assembly leaves out the Type word, values and ending", () => {
  const g = { id: "g", main_component_id: "d1", attributes: {} };
  assert.equal(buildName(g, comps, L, { generic: true }).name, "Prepared L Left/Right Door");
});

test("a generic keeps a Type word no variant group chooses (the drawer front's Cutout)", () => {
  const front = { id: "f", name_size_id: "L", name_type_id: "cut", part_type_id: "dfront", attributes: { panel_colour: "white" } };
  const L2 = namingLists({ ...rawLists, items: [...rawLists.items, { id: "dfront", name: "Drawer Front" }] });
  const g = { id: "gf", main_component_id: "f", attributes: {} };
  assert.equal(buildName(g, { f: front }, L2, { generic: true }).name, "Prepared L Cutout Drawer Front");
  const v = { id: "vf", main_component_id: "f", attributes: { panel_colour: "white", handle_type: "knob", handle_colour: "gold" } };
  assert.equal(buildName(v, { f: front }, L2).name, "Prepared L Cutout Drawer Front - Snow White - Gold Knob Handle");
});

test("an assembly's own part type replaces the main part's Item word", () => {
  const bottom = { id: "b", name_size_id: "L", part_type_id: "shelf", attributes: { panel_colour: "white" } };
  const L2 = namingLists({ ...rawLists, items: [...rawLists.items, { id: "box", name: "Drawer Box" }] });
  const box = { id: "bx", main_component_id: "b", part_type_id: "box", attributes: {} };
  assert.equal(buildName(box, { b: bottom }, L2).name, "Prepared L Drawer Box - Snow White");
  assert.equal(buildName(box, { b: bottom }, L2, { generic: true }).name, "Prepared L Drawer Box");
});

test("a Prepared assembly whose main part lacks an Item reports it", () => {
  const a = { id: "p", main_component_id: "q" };
  assert.deepEqual(buildName(a, { q: { id: "q" } }, L).missing, ["main_part_item"]);
});

test("only components with naming fields are checked", () => {
  assert.equal(hasNamingFields({ part_type_id: "side" }), false); // Item alone drives Drawing Templates
  assert.equal(hasNamingFields({ name_size_id: "L" }), true);
  const f = namingFindings({ x: { id: "x", name: "Left Side Panel - White", part_type_id: "side" } }, L);
  assert.deepEqual(f, { renames: [], incomplete: [], duplicates: [] });
});

test("findings: rename, incomplete, duplicates; retired parts are left out", () => {
  const all = {
    d1: { ...door, name: "L Left/Right Flat Door - White" },
    d2: { ...door, id: "d2", name: "L Left/Right Flat Door - Snow White" },
    n: { id: "n", name: "Something", name_size_id: "L" },
    r: { ...door, id: "r", name: "old", lifecycle_status: "inactive" },
  };
  const f = namingFindings(all, L);
  assert.deepEqual(f.renames.map((r) => [r.id, r.built_name]), [["d1", "L Left/Right Flat Door - Snow White"]]);
  assert.deepEqual(f.incomplete.map((r) => r.id), ["n"]);
  assert.equal(f.duplicates.length, 1);
  assert.deepEqual(f.duplicates[0].components.map((c) => c.id).sort(), ["d1", "d2"]);
});

test("release: a released drawing releases; an undrawn part is released by its first use", () => {
  const s = releaseStates(["a", "b", "c", "d"],
    [{ component_id: "a", released: true }, { component_id: "b", released: false }],
    [{ parent_id: "p", child_id: "b" }, { parent_id: "p", child_id: "c" }]);
  assert.deepEqual(s, { a: "released", b: "draft", c: "released", d: "draft" });
});

test("migration 0093 adds the lists to TENANT_TABLES and changes no name", () => {
  const sql = read("supabase/migrations/0093_naming_fields.sql").replace(/^\s*--.*$/gm, "");
  assert.doesNotMatch(sql, /UPDATE\s+bom_components/i);
  assert.doesNotMatch(sql, /\bbom_edges\b|\bplanner_mappings\b/);
  const tenant = read("supabase/functions/_shared/tenant.ts");
  for (const t of ["naming_series", "naming_sizes", "naming_terms"]) assert.match(tenant, new RegExp(`"${t}"`));
});
