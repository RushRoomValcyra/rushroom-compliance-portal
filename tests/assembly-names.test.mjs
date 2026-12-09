// 0095: the names written by the migration are the names the builder makes
// (docs/BOM_CONSISTENCY.md §10, Matte 2026-12-09 "Apply as recommended").
// The fields come from the migration itself; the door variants' attributes are
// the live ones (Dec 9), listed below.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { namingLists, buildName, namingFindings } from "../supabase/functions/_shared/naming-core.mjs";

const sql = readFileSync(new URL("../supabase/migrations/0095_assembly_names.sql", import.meta.url), "utf8");
const rows = (table) => {
  const block = sql.match(new RegExp(`INSERT INTO ${table} VALUES\\n([\\s\\S]*?);\\n`))[1];
  return [...block.matchAll(/\(([^\n]*)\)(?:,|$)/gm)].map((m) =>
    [...m[1].matchAll(/NULL|'((?:[^']|'')*)'/g)].map((v) => (v[0] === "NULL" ? null : v[1].replace(/''/g, "'"))));
};

const L = namingLists({
  series: [{ id: "w", code: null, is_default: true }],
  sizes: ["S", "M", "L"].map((x, i) => ({ id: x, series_id: "w", label: x, width_mm: [400, 600, 800][i], depth_mm: 580, height_mm: 2314 })),
  terms: ["Left", "Right", "Middle", "Left/Right"].map((l) => ({ id: l, kind: "position", label: l }))
    .concat(["Flat", "Cutout", "Fixed", "LED", "Recessed"].map((l) => ({ id: l, kind: "type", label: l }))),
  items: [["shelf", "Shelf"], ["bottom", "Bottom"], ["plinth", "Plinth"], ["back_panel", "Back Panel"], ["side_panel", "Side Panel"], ["door", "Door"]]
    .map(([id, name]) => ({ id, name })),
  attributes: [
    { key: "panel_colour", kind: "colour", sort_order: 1, values: [{ value: "white", label: "Snow White" }] },
    { key: "handle_colour", kind: "colour", sort_order: 2, values: ["silver", "white", "black", "gold"].map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) })) },
    { key: "handle_type", kind: "type", sort_order: 7, values: [["cutout", "Cutout"], ["knob", "Knob"], ["bar", "Bar"], ["none", "No handle"]].map(([value, label]) => ({ value, label })) },
    { key: "door_type", kind: "type", sort_order: 8, values: [{ value: "cutout", label: "With cutout" }, { value: "flat", label: "Flat" }] },
  ],
});

// Live door variants: suffix -> [handle_type, handle_colour].
const VARIANTS = Object.fromEntries(`89P44VRK bar black|EZRD9XPN knob black|LD6FTCEF bar gold|AZFDVP26 knob gold|C7ZKVEWC cutout silver|2GXLKEBL cutout white
7S724C6E bar black|AK5AJULL knob black|QWG3MW25 bar gold|HE4RTZML knob gold|DW9CHUBM cutout silver|GDX7D3XB cutout white
XKEK86TQ bar black|V9NLBUED knob black|WS5SV8LE bar gold|4C6V4DJZ knob gold|H9LZNJAG cutout silver|UQ8PLF49 cutout white
RWY4X46Y bar black|DDA4VGE5 knob black|CJ26NKFR bar gold|9W6TPLPU knob gold|CPJHHWV9 cutout silver|3KW8DJT7 cutout white
4895YU3P bar black|VNW2QCW7 knob black|2HQRXQ6W bar gold|GCCYRAS4 knob gold|TTG5DF7D cutout silver|EUDWSHL4 cutout white`
  .split(/[|\n]/).map((r) => { const [sfx, t, c] = r.trim().split(" "); return [sfx, [t, c]]; }));
const GENERICS = new Set(["R6ETZAMU", "U935ULN2", "Y5Q7AEQC", "6MK3S8GY", "RKFYJNUE"]);
const NO_HANDLE = new Set(["PGDJARKR", "QKMFT7YR", "352SNAXJ", "VAHF9QSG", "KRLB4BRZ"]);

const parts = rows("p95_parts");
const asms = rows("p95_asms");
const comps = {};
for (const [sfx, size, pos, typ, item, variant, built] of parts) {
  const attributes = { panel_colour: "white", ...(item === "door" ? { door_type: typ.toLowerCase() } : {}) };
  comps[sfx] = { id: sfx, built, name: built, name_size_id: size, name_position_id: pos, name_type_id: typ, part_type_id: item, name_variant: variant, attributes };
}
for (const [sfx, main, built] of asms) {
  const v = VARIANTS[sfx];
  const attributes = v ? { panel_colour: "white", door_type: v[0] === "cutout" ? "cutout" : "flat", handle_type: v[0], handle_colour: v[1] }
    : NO_HANDLE.has(sfx) ? { handle_type: "none" } : {};
  comps[sfx] = { id: sfx, built, name: built, main_component_id: main, attributes };
}

test("0095 renames 34 main parts and 56 Prepared assemblies", () => {
  assert.equal(parts.length, 34);
  assert.equal(asms.length, 56);
  assert.equal(new Set([...parts, ...asms].map((r) => r[0])).size, 90);
});

test("every name in 0095 is the name the builder makes from its fields", () => {
  for (const c of Object.values(comps)) {
    assert.equal(buildName(c, comps, L, { generic: GENERICS.has(c.id) }).name, c.built, c.id);
  }
});

test("the names agree with the BOM check: no duplicate, nothing incomplete", () => {
  const f = namingFindings(comps, L, GENERICS);
  assert.deepEqual(f.duplicates, []);
  assert.deepEqual(f.incomplete, []);
});

test("every Variant word passes the widened check", () => {
  const re = /^[A-Z0-9(][A-Za-z0-9/()-]*( [A-Za-z0-9/()-]+)*$/;
  assert.ok(sql.includes(re.source), "the CHECK in 0095 is this pattern");
  for (const [, , , , , variant] of parts) if (variant) assert.match(variant, re);
});
