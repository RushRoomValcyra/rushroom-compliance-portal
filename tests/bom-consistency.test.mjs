// BOM consistency (docs/BOM_CONSISTENCY.md): the checks that keep the chain right
// without hand work. Built after the 388/389 doors of 2026-12-03, where three keys
// pointed at the wrong assembly and two families held the same door twice.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import {
  parseDoorKey, keyFamilies, keyOutliers, identicalAssemblies, renameCascade, contentsFingerprint, variantDrift,
} from "../supabase/functions/_shared/bom-consistency-core.mjs";
import { validateReplaceRequest } from "../supabase/functions/_shared/replace-part-core.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("door keys are parsed into side, width, colour and handle", () => {
  assert.deepEqual(parseDoorKey("door_left_389mm_color_white_handle_knob_color_gold"),
    { side: "left", width: "389", color: "white", handleType: "knob", handleColor: "gold" });
  assert.deepEqual(parseDoorKey("door_right_580mm_color_white_handle_color_silver"),
    { side: "right", width: "580", color: "white", handleType: null, handleColor: "silver" });
  assert.equal(parseDoorKey("L"), null);
  assert.deepEqual(keyFamilies("door_left_389mm_color_white_handle_knob_color_gold").map((f) => f.id),
    ["door:389:white", "handle:knob:gold"]);
  assert.deepEqual(keyFamilies("door_left_389mm_color_white_handle_color_silver").map((f) => f.id), ["door:389:white"]);
});

// Four 389 keys; three hold the 389 door, the fourth (the real bug) holds the M door.
// The cut-out part is held by three of them too, but only by cut-out keys, so the knob
// key is not expected to hold it.
// Three gold-knob keys; two hold the gold knob, one a black knob.
const components = {
  d389: { id: "d389", name: "S Left-Right / L Middle Door - White", part_number: "RR-389" },
  d580: { id: "d580", name: "M Middle Door - White", part_number: "RR-580" },
  gold: { id: "gold", name: "Knob Gold", part_number: "RR-G" },
  black: { id: "black", name: "Knob Black", part_number: "RR-B" },
  cut: { id: "cut", name: "Cut-out Silver", part_number: "RR-C" },
  p1: { id: "p1", name: "Prepared 389 Silver" }, p2: { id: "p2", name: "Prepared 389 White" },
  p3: { id: "p3", name: "Prepared 389 Gold Knob" }, p4: { id: "p4", name: "Prepared M Middle Grey" },
  p5: { id: "p5", name: "Prepared 397 Gold Knob" }, p6: { id: "p6", name: "Prepared 580 Gold Knob (wrong)" },
  d397: { id: "d397", name: "L Outer Door" },
};
const edges = [
  ["p1", "d389"], ["p1", "cut"], ["p2", "d389"], ["p2", "cut"], ["p3", "d389"], ["p3", "gold"],
  ["p4", "d580"], ["p4", "cut"], ["p5", "d397"], ["p5", "gold"], ["p6", "d580"], ["p6", "black"],
].map(([parent_id, child_id], i) => ({ id: `e${i}`, parent_id, child_id, quantity: 1 }));
const map = (id, key, target) => ({ id, source_type: "door", source_key: key, target_component_id: target });
const mappings = [
  map("m1", "door_left_389mm_color_white_handle_cutout_color_silver", "p1"),
  map("m2", "door_right_389mm_color_white_handle_cutout_color_white", "p2"),
  map("m3", "door_left_389mm_color_white_handle_knob_color_gold", "p3"),
  map("m4", "door_right_389mm_color_white_handle_cutout_color_grey", "p4"),
  map("m5", "door_left_397mm_color_white_handle_knob_color_gold", "p5"),
  map("m6", "door_right_580mm_color_white_handle_knob_color_gold", "p6"),
];

test("a key that misses what its door family holds is found", () => {
  const out = keyOutliers(mappings, edges, components);
  const wrongDoor = out.find((f) => f.mapping_id === "m4");
  assert.ok(wrongDoor, "the 389 key on the M door is flagged");
  assert.equal(wrongDoor.family, "389 mm white doors");
  assert.deepEqual(wrongDoor.expected.map((e) => e.id), ["d389"]);
  assert.equal(wrongDoor.target.name, "Prepared M Middle Grey");
});

test("a key that misses what its handle family holds is found", () => {
  const out = keyOutliers(mappings, edges, components);
  const wrongHandle = out.find((f) => f.mapping_id === "m6" && f.family === "gold knob handles");
  assert.ok(wrongHandle, "the gold-knob key on a black knob is flagged");
  assert.deepEqual(wrongHandle.expected.map((e) => e.id), ["gold"]);
});

test("right keys and small families are not flagged", () => {
  const out = keyOutliers(mappings, edges, components);
  for (const id of ["m1", "m2", "m3", "m5"]) assert.ok(!out.some((f) => f.mapping_id === id), id);
  // Two keys are not a family.
  assert.deepEqual(keyOutliers(mappings.slice(0, 2), edges, components), []);
  // Module keys are not door keys.
  assert.deepEqual(keyOutliers([{ ...mappings[3], source_type: "module" }, ...mappings.slice(0, 3)], edges, components)
    .filter((f) => f.mapping_id === "m4"), []);
});

test("identical active assemblies are grouped, the one with most keys first", () => {
  const e = [
    { parent_id: "a", child_id: "x", quantity: 1 }, { parent_id: "a", child_id: "y", quantity: 2 },
    { parent_id: "b", child_id: "y", quantity: 2 }, { parent_id: "b", child_id: "x", quantity: 1 },
    { parent_id: "c", child_id: "x", quantity: 1 }, { parent_id: "c", child_id: "y", quantity: 3 },
    { parent_id: "d", child_id: "x", quantity: 1 }, { parent_id: "d", child_id: "y", quantity: 2 },
  ];
  const comps = {
    a: { id: "a", name: "A", lifecycle_status: "active" }, b: { id: "b", name: "B", lifecycle_status: "active" },
    c: { id: "c", name: "C", lifecycle_status: "active" }, d: { id: "d", name: "D", lifecycle_status: "replaced" },
  };
  const groups = identicalAssemblies(e, comps, { b: 5, a: 1 });
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].assemblies.map((x) => x.id), ["b", "a"], "C differs in quantity, D is retired");
  assert.equal(contentsFingerprint([{ child_id: "x", quantity: 1, fitting_stage: "hub" }]) ===
    contentsFingerprint([{ child_id: "x", quantity: 1, fitting_stage: "site" }]), false, "fitting stage counts");
});

test("a generic and its own stocked variant are not identical assemblies", () => {
  const e = [
    { parent_id: "g", child_id: "x", quantity: 1 }, { parent_id: "v", child_id: "x", quantity: 1 },
    { parent_id: "o", child_id: "x", quantity: 1 },
  ];
  const comps = {
    g: { id: "g", name: "Box", lifecycle_status: "active" },
    v: { id: "v", name: "Box - Snow White", lifecycle_status: "active", variant_of_id: "g" },
  };
  assert.equal(identicalAssemblies(e, comps).length, 0, "the generic and its variant alone");
  const withOther = identicalAssemblies(e, { ...comps, o: { id: "o", name: "Other", lifecycle_status: "active" } });
  assert.equal(withOther.length, 1, "a third assembly with the same contents is still a copy");
});

test("a rename offers the new name to the assemblies named after the part", () => {
  const out = renameCascade([
    { id: "p", name: "Prepared S Left-Right Door - White - Gold Knob", depth: 1 },
    { id: "m", name: "Module S", depth: 2 },
    { id: "q", name: "Prepared S Left-Right Door - White - Silver", depth: 1 },
  ], "S Left-Right Door - White", "S Left-Right / L Middle Door - White");
  assert.deepEqual(out.map((c) => [c.id, c.suggested_name]), [
    ["p", "Prepared S Left-Right / L Middle Door - White - Gold Knob"],
    ["q", "Prepared S Left-Right / L Middle Door - White - Silver"],
  ]);
});

test("Replace everywhere takes keys alone (0081)", () => {
  const plan = { rows: [] };
  assert.deepEqual(validateReplaceRequest(plan, { edge_ids: [], mapping_ids: ["m1"] }).edge_ids, []);
  assert.match(validateReplaceRequest(plan, { edge_ids: [], mapping_ids: [] }).error, /assembly, planner mapping or variant group/);
  // 0099: a variant group alone is enough too.
  assert.deepEqual(validateReplaceRequest(plan, { edge_ids: [], group_ids: ["g1"] }).edge_ids, []);
  const sql = read("supabase/migrations/0081_replace_keys_only.sql");
  assert.match(sql, /CREATE OR REPLACE FUNCTION (public\.)?bom_replace_component/);
  assert.match(sql, /array_length\(p_mappings,\s*1\),\s*0\)\s*=\s*0/);
  assert.match(sql, /REVOKE/);
});

test("portal-api dispatches the checks, rushroom only, and the UI uses them", () => {
  const idx = read("supabase/functions/portal-api/index.ts");
  assert.match(idx, /import \{ CONSISTENCY_ACTIONS, handleConsistencyAction \} from "\.\/handlers\/bom-consistency\.ts"/);
  assert.match(idx, /CONSISTENCY_ACTIONS\.has\(action\)/);
  const h = read("supabase/functions/portal-api/handlers/bom-consistency.ts");
  assert.match(h, /ctx\.role !== "rushroom"/);
  assert.match(read("supabase/functions/portal-api/handlers/bom-impact.ts"), /key_findings/);
  const app = read("assets/app.js");
  for (const a of ["checkBomConsistency", "previewRenameCascade", "applyRenames", "keyFindingText"]) assert.match(app, new RegExp(a));
  assert.ok(existsSync(new URL("../docs/BOM_CONSISTENCY.md", import.meta.url)));
});

test("the 580 mm keys of 2026-12-03: half on the middle door is enough to flag the other half", () => {
  const comps = { mid: { id: "mid", name: "M Middle Door - White" }, lr: { id: "lr", name: "M Left/Right Door - White" }, s: { id: "s", name: "S Middle Door - White" } };
  const e = [];
  const m = [];
  const add = (key, door) => {
    const p = `p-${key}`;
    comps[p] = { id: p, name: p };
    e.push({ parent_id: p, child_id: door });
    m.push({ id: key, source_type: "door", source_key: key, target_component_id: p });
  };
  for (const s of ["left", "right"]) for (const c of ["silver", "white"]) add(`door_${s}_580mm_color_white_handle_cutout_color_${c}`, "mid");
  for (const c of ["black", "gold"]) add(`door_right_580mm_color_white_handle_bar_color_${c}`, "mid");
  for (const c of ["black", "gold"]) add(`door_left_580mm_color_white_handle_bar_color_${c}`, "lr");
  for (const c of ["black", "gold"]) add(`door_left_580mm_color_white_handle_knob_color_${c}`, "lr");
  for (const c of ["black", "gold"]) add(`door_right_580mm_color_white_handle_knob_color_${c}`, "s");
  const out = keyOutliers(m, e, comps).filter((f) => f.family === "580 mm white doors");
  assert.equal(out.length, 6);
  assert.ok(out.every((f) => f.expected[0].id === "mid"));
});

test("§8: an active key on a retired part is listed, one on an active part is not", async () => {
  const { retiredTargets } = await import("../supabase/functions/_shared/bom-consistency-core.mjs");
  const comps = {
    old: { id: "old", name: "M Wire Basket - Grey", lifecycle_status: "inactive" },
    neu: { id: "neu", name: "M Wire Basket - Dark Grey", lifecycle_status: "active" },
  };
  const r = retiredTargets([
    { id: "m1", source_type: "part", source_key: "wire_basket_m_color_dark_grey", target_component_id: "old" },
    { id: "m2", source_type: "part", source_key: "wire_basket_l_color_dark_grey", target_component_id: "neu" },
  ], comps);
  assert.equal(r.length, 1);
  assert.equal(r[0].source_key, "wire_basket_m_color_dark_grey");
  assert.equal(r[0].target.lifecycle_status, "inactive");
});

test("§9: a link with a condition is listed; null and {} are no condition", async () => {
  const { conditionalLinks } = await import("../supabase/functions/_shared/bom-consistency-core.mjs");
  const comps = { a: { name: "A" }, b: { name: "B" } };
  const r = conditionalLinks([
    { id: "e1", parent_id: "a", child_id: "b", variant_condition: { handle: "knob" } },
    { id: "e2", parent_id: "a", child_id: "b", variant_condition: null },
    { id: "e3", parent_id: "a", child_id: "b", variant_condition: {} },
  ], comps);
  assert.deepEqual(r.map((x) => x.edge_id), ["e1"]);
});

test("the BOM check returns and shows both", () => {
  const h = readFileSync(new URL("../supabase/functions/portal-api/handlers/bom-consistency.ts", import.meta.url), "utf8");
  assert.match(h, /retired_targets: retiredTargets\(mappings, components\)/);
  assert.match(h, /conditional_links: conditionalLinks\(edges, components\)/);
  const app = readFileSync(new URL("../assets/app.js", import.meta.url), "utf8");
  assert.match(app, /Keys that point at a retired part/);
  assert.match(app, /Links with a condition/);
});

// 0099: a stocked variant must hold what its generic holds, with its own pick per variant group.
test("a stocked variant that differs from its generic is found, field by field", () => {
  const components = {
    gen: { id: "gen", name: "Prepared L Door", lifecycle_status: "active" },
    v1: { id: "v1", name: "Prepared L Door - Knob Gold", lifecycle_status: "active", variant_of_id: "gen", attributes: { handle_type: "knob", handle_colour: "gold" } },
    v2: { id: "v2", name: "Prepared L Door - Knob Black", lifecycle_status: "active", variant_of_id: "gen", attributes: { handle_type: "knob", handle_colour: "black" } },
    plate: { id: "plate", name: "Mounting plate", lifecycle_status: "active" },
    hinge: { id: "hinge", name: "Hinge", lifecycle_status: "active" },
    screw: { id: "screw", name: "Screw", lifecycle_status: "active" },
    gold: { id: "gold", name: "Knob Gold", lifecycle_status: "active", attributes: { handle_type: "knob", handle_colour: "gold" } },
    black: { id: "black", name: "Knob Black", lifecycle_status: "active", attributes: { handle_type: "knob", handle_colour: "black" } },
  };
  const groups = { hg: { id: "hg", name: "Door handle", attributes: ["handle_type", "handle_colour"] } };
  const members = [{ group_id: "hg", component_id: "gold" }, { group_id: "hg", component_id: "black" }];
  const links = [
    { id: "g1", parent_id: "gen", child_id: "plate", quantity: 2, fitting_stage: "site", sort_order: 1 },
    { id: "g2", parent_id: "gen", child_id: "hinge", quantity: 2, fitting_stage: "hub", sort_order: 2 },
    { id: "g3", parent_id: "gen", child_id: null, child_group_id: "hg", quantity: 1, fitting_stage: "hub", sort_order: 3 },
    // v1 matches
    { id: "a1", parent_id: "v1", child_id: "plate", quantity: 2, fitting_stage: "site", sort_order: 1 },
    { id: "a2", parent_id: "v1", child_id: "hinge", quantity: 2, fitting_stage: "hub", sort_order: 2 },
    { id: "a3", parent_id: "v1", child_id: "gold", quantity: 1, fitting_stage: "hub", sort_order: 3 },
    // v2: plate stage missing, hinge missing, wrong knob, an extra screw
    { id: "b1", parent_id: "v2", child_id: "plate", quantity: 2, fitting_stage: null, sort_order: 1 },
    { id: "b3", parent_id: "v2", child_id: "gold", quantity: 1, fitting_stage: "hub", sort_order: 3 },
    { id: "b4", parent_id: "v2", child_id: "screw", quantity: 4, fitting_stage: null, sort_order: 4 },
  ];
  const out = variantDrift(links, components, members, groups);
  assert.equal(out.length, 1);
  assert.equal(out[0].variant.id, "v2");
  assert.equal(out[0].generic.id, "gen");
  const kinds = out[0].diffs.map((d) => `${d.kind}:${d.part}`).sort();
  assert.deepEqual(kinds, ["extra:Screw", "missing:Hinge", "part:Knob Black", "stage:Mounting plate"]);
  // A retired generic or variant is never checked.
  components.gen.lifecycle_status = "inactive";
  assert.equal(variantDrift(links, components, members, groups).length, 0);
});

test("0099: stocked variants follow their generic, and Replace takes the variant groups", () => {
  const sql = read("supabase/migrations/0099_variants_follow_generic.sql");
  assert.match(sql, /CREATE OR REPLACE FUNCTION (public\.)?fn_bom_edge_variant_sync/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION (public\.)?fn_bom_edge_variant_guard/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION (public\.)?variant_sync_from_generic/);
  assert.match(sql, /p_groups\s+uuid\[\]/);
  assert.match(sql, /REVOKE ALL ON FUNCTION variant_sync_from_generic/);
  const h = read("supabase/functions/portal-api/handlers/bom-consistency.ts");
  assert.match(h, /"matchVariantToGeneric"/);
  assert.match(h, /variant_drift: variantDrift\(/);
  const r = read("supabase/functions/portal-api/handlers/replace-component.ts");
  assert.match(r, /p_groups: groupIds/);
  const app = read("assets/app.js");
  assert.match(app, /"matchVariantToGeneric"/);
  assert.match(app, /group_ids: \[\.\.\.state\.groups\]/);
});
