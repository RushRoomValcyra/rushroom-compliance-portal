// Colour variant model, phase 1 (docs/PLANNER_MAPPINGS.md "Variants",
// migration 0085): the key parser, slot sources, and resolver contract v4.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { resolvePlannerGraph } from "../supabase/functions/_shared/planner-resolver-core.mjs";
import {
  parseStorefrontKey, slotSourceProblems, resolveSlotValues, variantCode, conditionHolds, pickMember,
} from "../supabase/functions/_shared/variant-core.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");

// ── The key parser, on every key grammar the storefront sends today ─────────
test("parseStorefrontKey splits every storefront key grammar", () => {
  const cases = [
    ["door_left_588mm_color_cashmere_handle_knob_color_gold", "door_left_588mm", { color: "cashmere", handle_type: "knob", handle_color: "gold" }],
    ["door_right_580mm_color_chinchilla_grey_handle_cutout_color_silver", "door_right_580mm", { color: "chinchilla_grey", handle_type: "cutout", handle_color: "silver" }],
    ["door_left_380mm_color_white_handle_bar_color_black", "door_left_380mm", { color: "white", handle_type: "bar", handle_color: "black" }],
    ["drawer_set_m_color_chinchilla_grey_handle_color_silver", "drawer_set_m", { color: "chinchilla_grey", handle_color: "silver" }],
    ["drawer_l_color_white_handle_color_white", "drawer_l", { color: "white", handle_color: "white" }],
    ["removable_panel_back_full_l_color_light_grey", "removable_panel_back_full_l", { color: "light_grey" }],
    ["wire_basket_set_s_color_dark_grey", "wire_basket_set_s", { color: "dark_grey" }],
    ["cover_depth_left_color_chinchilla_grey", "cover_depth_left", { color: "chinchilla_grey" }],
    ["module_m_color_white", "module_m", { color: "white" }],
    ["back_panel", "back_panel", {}],
    ["skoutdrag_skenor_2", "skoutdrag_skenor_2", {}],
    ["led_ramp_l", "led_ramp_l", {}],
  ];
  for (const [key, base, attributes] of cases) assert.deepEqual(parseStorefrontKey(key), { base, attributes }, key);
});

test("the old numeric colour keys are matched exactly only", () => {
  for (const key of ["Cover_color_0", "side_middle_color_0", "Left_door_588mm_color_0", "Drawer_800_color_0"]) {
    assert.equal(parseStorefrontKey(key), null, key);
  }
});

// ── Slot sources ────────────────────────────────────────────────────────────
test("a slot needs one known source per family attribute", () => {
  const reg = new Map([["back_panel_colour", new Set(["light_grey"])]]);
  assert.deepEqual(slotSourceProblems(["panel_colour", "door_type"], { panel_colour: { key: "color" }, door_type: { rule: "door_type_from_handle" } }), []);
  assert.deepEqual(slotSourceProblems(["back_panel_colour"], { back_panel_colour: { fixed: "light_grey" } }, reg), []);
  assert.match(slotSourceProblems(["panel_colour"], {}).join(), /panel_colour has no source/);
  assert.match(slotSourceProblems(["panel_colour"], { panel_colour: { key: "colour" } }).join(), /carries color/);
  assert.match(slotSourceProblems(["panel_colour"], { panel_colour: { rule: "guess" } }).join(), /no rule named guess/);
  assert.match(slotSourceProblems(["back_panel_colour"], { back_panel_colour: { fixed: "pink" } }, reg).join(), /pink is not a value/);
  assert.match(slotSourceProblems(["panel_colour"], { panel_colour: { key: "color" }, wire_colour: { fixed: "x" } }).join(), /wire_colour is not an attribute/);
  assert.match(slotSourceProblems(["panel_colour"], { panel_colour: { key: "color", fixed: "white" } }).join(), /one of key, fixed, rule or parent/);
});

test("the door type and grip rules follow decision 4 and the site's ladgreppKulor", () => {
  const door = (key) => resolveSlotValues(["door_type"], { door_type: { rule: "door_type_from_handle" } }, { key }).values.door_type;
  assert.equal(door({ handle_type: "cutout" }), "cutout");
  assert.equal(door({ handle_type: "knob" }), "flat");
  assert.equal(door({ handle_type: "bar" }), "flat");
  assert.equal(door({ handle_type: "none" }), "flat");
  const grip = (key) => resolveSlotValues(["grip_colour"], { grip_colour: { rule: "grip_from_handle" } }, { key }).values.grip_colour;
  assert.equal(grip({ handle_type: "cutout", handle_color: "white" }), "white");
  assert.equal(grip({ handle_type: "knob", handle_color: "gold" }), "silver");
  assert.equal(grip({ handle_color: "white" }), "white");
  assert.equal(grip({}), "silver");
});

test("slot values come from the key, a fixed value or the parent, and a gap is named", () => {
  const r = resolveSlotValues(["panel_colour", "hardware_finish", "back_panel_colour"],
    { panel_colour: { parent: "panel_colour" }, hardware_finish: { key: "color" }, back_panel_colour: { fixed: "light_grey" } },
    { key: { color: "white" }, parent: { panel_colour: "cashmere" } });
  assert.deepEqual(r, { values: { panel_colour: "cashmere", hardware_finish: "white", back_panel_colour: "light_grey" }, missing: [] });
  assert.deepEqual(resolveSlotValues(["handle_colour"], { handle_colour: { key: "handle_color" } }, { key: {} }).missing, ["handle_colour"]);
});

test("variant codes are canonical, conditions accept a value or a list", () => {
  assert.equal(variantCode({ panel_colour: "white", door_type: "cutout" }), "door_type=cutout;panel_colour=white");
  assert.equal(variantCode({ panel_colour: "white", door_type: "cutout", x: 1 }, ["panel_colour"]), "panel_colour=white");
  assert.ok(conditionHolds(null, {}));
  assert.ok(conditionHolds({ handle_type: ["knob", "bar"] }, { handle_type: "bar" }));
  assert.ok(!conditionHolds({ handle_type: ["knob", "bar"] }, { handle_type: "cutout" }));
  assert.ok(!conditionHolds({ handle_type: "knob" }, {}));
  const members = [{ component_id: "a", attributes: { panel_colour: "white", door_type: "cutout" } }];
  assert.equal(pickMember(members, ["panel_colour", "door_type"], { door_type: "cutout", panel_colour: "white" }).component_id, "a");
  assert.equal(pickMember(members, ["panel_colour", "door_type"], { door_type: "flat", panel_colour: "white" }), null);
});

// ── Resolver v4 on a door like the live one ─────────────────────────────────
const part = (id, name, attributes = {}) => ({ id, part_number: `RR-${id}`, name, type: "part", unit_of_measure: "pcs", attributes });
const components = [
  { id: "door-m", part_number: "RR-DOOR-M", name: "Prepared M Left/Right Door", type: "sub_assembly", unit_of_measure: "pcs" },
  part("panel-white-cutout", "M Left/Right Door - White", { panel_colour: "white", door_type: "cutout" }),
  part("panel-white-flat", "M Left/Right Door flat - White", { panel_colour: "white", door_type: "flat" }),
  part("panel-cash-flat", "M Left/Right Door flat - Cashmere", { panel_colour: "cashmere", door_type: "flat" }),
  part("cutout-silver", "Door Handles Cut out - Silver", { handle_type: "cutout", handle_colour: "silver" }),
  part("knob-gold", "Door Handles Knob - Gold", { handle_type: "knob", handle_colour: "gold" }),
  part("hinge", "Half overlay Hinge", { hardware_finish: "polished_steel" }),
];
const families = [
  { id: "fam-panel", name: "M Left/Right Door panel", attributes: ["panel_colour", "door_type"], members: [
    { component_id: "panel-white-cutout", attributes: { panel_colour: "white", door_type: "cutout" } },
    { component_id: "panel-white-flat", attributes: { panel_colour: "white", door_type: "flat" } },
    { component_id: "panel-cash-flat", attributes: { panel_colour: "cashmere", door_type: "flat" } },
  ] },
  { id: "fam-handle", name: "Door handle", attributes: ["handle_type", "handle_colour"], members: [
    { component_id: "cutout-silver", attributes: { handle_type: "cutout", handle_colour: "silver" } },
    { component_id: "knob-gold", attributes: { handle_type: "knob", handle_colour: "gold" } },
  ] },
];
const edges = [
  { parent_id: "door-m", child_id: null, child_group_id: "fam-panel", quantity: 1, slot_sources: { panel_colour: { key: "color" }, door_type: { rule: "door_type_from_handle" } } },
  { parent_id: "door-m", child_id: null, child_group_id: "fam-handle", quantity: 1, variant_condition: { handle_type: ["cutout", "knob", "bar"] }, slot_sources: { handle_type: { key: "handle_type" }, handle_colour: { key: "handle_color" } } },
  { parent_id: "door-m", child_id: "hinge", quantity: 2 },
];
const baseMapping = { id: "map-base", source_type: "door", source_key: "door_left_588mm", match: "base", target_component_id: "door-m", quantity_rule: "cart_quantity", fixed_quantity: null, mapping_revision: 1 };
const resolve = (keys, extra = {}) => resolvePlannerGraph({
  requirements: keys.map((source_key) => ({ source_type: "door", source_key, quantity: 1 })),
  mappings: [baseMapping, ...(extra.mappings || [])], components: [...components, ...(extra.components || [])],
  edges, families, maxDepth: 10, maxExpansions: 1000, contractVersion: 4, preAssemblyIds: extra.preAssemblyIds || new Set(),
});

test("v4 resolves a cashmere knob door through one generic assembly", () => {
  const r = resolve(["door_left_588mm_color_cashmere_handle_knob_color_gold"]);
  assert.equal(r.status, "resolved");
  assert.deepEqual(r.bom_entries.map((e) => [e.pim_component_id, e.quantity]).sort(), [["hinge", 2], ["knob-gold", 1], ["panel-cash-flat", 1]]);
  assert.equal(r.mapping_evidence.records[0].match, "base");
  const tree = r.assembly_tree[0];
  assert.deepEqual(tree.key_attributes, { color: "cashmere", handle_type: "knob", handle_color: "gold" });
  assert.equal(tree.root.variant_code, "door_type=flat;handle_colour=gold;handle_type=knob;panel_colour=cashmere");
  const panel = tree.root.children.find((c) => c.pim_component_id === "panel-cash-flat");
  assert.deepEqual(panel.family, { id: "fam-panel", name: "M Left/Right Door panel" });
  assert.deepEqual(panel.attributes, { panel_colour: "cashmere", door_type: "flat" });
});

test("a cutout door takes the cutout panel and the cutout handle", () => {
  const r = resolve(["door_left_588mm_color_white_handle_cutout_color_silver"]);
  assert.equal(r.status, "resolved");
  assert.deepEqual(r.bom_entries.map((e) => e.pim_component_id).sort(), ["cutout-silver", "hinge", "panel-white-cutout"]);
});

test("a door with no handle skips the handle link by its condition", () => {
  const r = resolve(["door_left_588mm_color_white_handle_none_color_white"]);
  assert.equal(r.status, "resolved");
  assert.deepEqual(r.bom_entries.map((e) => e.pim_component_id).sort(), ["hinge", "panel-white-flat"]);
});

test("a missing member holds the key as missing_variant and picks nothing of it", () => {
  const r = resolve(["door_left_588mm_color_chinchilla_grey_handle_knob_color_gold", "door_left_588mm_color_white_handle_cutout_color_silver"]);
  assert.equal(r.status, "partially_resolved");
  assert.deepEqual(r.unresolved_requirements, [{
    source_type: "door", source_key: "door_left_588mm_color_chinchilla_grey_handle_knob_color_gold", quantity: 1,
    reason: "missing_variant", family_id: "fam-panel", family_name: "M Left/Right Door panel",
    attributes: { panel_colour: "chinchilla_grey", door_type: "flat" },
  }]);
  // The hinges and the knob of the held door are not on the pick list.
  assert.deepEqual(r.bom_entries.map((e) => [e.pim_component_id, e.quantity]).sort(), [["cutout-silver", 1], ["hinge", 2], ["panel-white-cutout", 1]]);
  assert.equal(r.assembly_tree.length, 1);
  const only = resolve(["door_left_588mm_color_chinchilla_grey_handle_knob_color_gold"]);
  assert.equal(only.status, "needs_mapping");
});

test("an exact mapping wins over the base mapping", () => {
  const r = resolve(["door_left_588mm_color_white_handle_cutout_color_silver"], {
    mappings: [{ id: "map-exact", source_type: "door", source_key: "door_left_588mm_color_white_handle_cutout_color_silver", target_component_id: "hinge", quantity_rule: "fixed", fixed_quantity: 4, mapping_revision: 3 }],
  });
  assert.equal(r.mapping_evidence.records[0].match, "exact");
  assert.deepEqual(r.bom_entries.map((e) => [e.pim_component_id, e.quantity]), [["hinge", 4]]);
});

test("a stocked materialised variant is taken from the shelf for its combination only", () => {
  const stocked = { id: "door-m-cash-knob", part_number: "RR-STOCK", name: "Prepared M Left/Right Door", type: "sub_assembly", unit_of_measure: "pcs", is_stocked: true, variant_of_id: "door-m",
    attributes: { panel_colour: "cashmere", door_type: "flat", handle_type: "knob", handle_colour: "gold" } };
  const extra = { components: [stocked], preAssemblyIds: new Set([stocked.id]) };
  const r = resolve(["door_left_588mm_color_cashmere_handle_knob_color_gold"], extra);
  assert.deepEqual(r.bom_entries.map((e) => [e.pim_component_id, e.quantity, !!e.pre_assembly]), [["door-m-cash-knob", 1, true]]);
  assert.equal(r.assembly_tree[0].root.variant_of, "door-m");
  const other = resolve(["door_left_588mm_color_white_handle_cutout_color_silver"], extra);
  assert.deepEqual(other.bom_entries.map((e) => e.pim_component_id).sort(), ["cutout-silver", "hinge", "panel-white-cutout"]);
});

// 0107: a module kit holds the bottom through its variant group and the generic
// Prepared assemblies. One kit line could not say the colour, so the kit's parts land.
test("a generic Kit is one pick line: the kit article in the key's colour, or the key waits", () => {
  const kitParts = [
    { id: "kit", part_number: "RR-KIT", name: "M Module Common Parts Kit", type: "phantom_assembly", unit_of_measure: "pcs" },
    { id: "kit-white", part_number: "RR-KIT-W", name: "M Module Common Parts Kit - Snow White", type: "phantom_assembly", unit_of_measure: "pcs", variant_of_id: "kit", attributes: { panel_colour: "white" } },
    { id: "kit-old", part_number: "RR-KIT-O", name: "M Module Common Parts Kit - Chinchilla Grey", type: "phantom_assembly", unit_of_measure: "pcs", variant_of_id: "kit", attributes: { panel_colour: "chinchilla_grey" }, lifecycle_status: "inactive" },
    { id: "plain-kit", part_number: "RR-PLAIN", name: "Screw Kit", type: "phantom_assembly", unit_of_measure: "pcs" },
    part("bottom-white", "M Bottom - Snow White", { panel_colour: "white" }),
    part("bottom-grey", "M Bottom - Chinchilla Grey", { panel_colour: "chinchilla_grey" }),
    part("screw", "Confirmat Screw"),
  ];
  const colour = { panel_colour: { key: "color" } };
  const run = (key) => resolvePlannerGraph({
    requirements: [{ source_type: "module", source_key: key, quantity: 2 }],
    mappings: [
      { id: "m-kit", source_type: "module", source_key: "module_m", match: "base", target_component_id: "kit", quantity_rule: "cart_quantity", fixed_quantity: null, mapping_revision: 1 },
      { id: "m-plain", source_type: "module", source_key: "screws", match: "exact", target_component_id: "plain-kit", quantity_rule: "cart_quantity", fixed_quantity: null, mapping_revision: 1 },
    ],
    components: kitParts,
    families: [{ id: "g-bottom", name: "M Bottom", attributes: ["panel_colour"], members: [
      { component_id: "bottom-white", attributes: { panel_colour: "white" } }, { component_id: "bottom-grey", attributes: { panel_colour: "chinchilla_grey" } }] }],
    edges: [
      { parent_id: "kit", child_id: null, child_group_id: "g-bottom", quantity: 1, slot_sources: colour },
      { parent_id: "kit", child_id: "screw", quantity: 2 },
      { parent_id: "kit-white", child_id: "bottom-white", quantity: 1 },
      { parent_id: "kit-white", child_id: "screw", quantity: 2 },
      { parent_id: "plain-kit", child_id: "screw", quantity: 8 },
    ],
    maxDepth: 10, maxExpansions: 1000, contractVersion: 4,
  });
  const lines = (r) => r.bom_entries.map((e) => [e.pim_component_id, e.quantity]).sort();
  // White: the White kit article, one line, never its parts.
  assert.deepEqual(lines(run("module_m_color_white")), [["kit-white", 2]]);
  // Grey: the panel exists but the kit article does not (the old one is retired), so the key waits.
  const grey = run("module_m_color_chinchilla_grey");
  assert.equal(grey.unresolved_requirements[0].reason, "missing_variant");
  assert.equal(grey.unresolved_requirements[0].family_name, "M Module Common Parts Kit");
  assert.deepEqual(grey.unresolved_requirements[0].attributes, { panel_colour: "chinchilla_grey" });
  assert.deepEqual(grey.bom_entries, []);
  // A kit with no variant group is one pick line, as before.
  assert.deepEqual(lines(run("screws")), [["plain-kit", 2]]);
});

test("v1-v3 never read base mappings, family links or conditions", () => {
  for (const contractVersion of [1, 2, 3]) {
    const r = resolvePlannerGraph({
      requirements: [{ source_type: "door", source_key: "door_left_588mm_color_white_handle_cutout_color_silver", quantity: 1 }],
      mappings: [baseMapping], components, edges, families, maxDepth: 10, maxExpansions: 1000, contractVersion,
    });
    assert.equal(r.status, "needs_mapping", `v${contractVersion}`);
    assert.equal(r.unresolved_requirements[0].reason, "missing_or_inactive_mapping");
    assert.ok(!("_slot_edges" in r));
  }
});

test("v4 answers exactly as v3 for a BOM without variants", () => {
  const plain = {
    requirements: [{ source_type: "module", source_key: "module_m_color_white", quantity: 2 }, { source_type: "door", source_key: "Left_door_588mm_color_0", quantity: 1 }],
    mappings: [
      { id: "m1", source_type: "module", source_key: "module_m_color_white", target_component_id: "asm", quantity_rule: "cart_quantity", fixed_quantity: null, mapping_revision: 1 },
      { id: "m2", source_type: "door", source_key: "Left_door_588mm_color_0", target_component_id: "hinge", quantity_rule: "fixed", fixed_quantity: 2, mapping_revision: 1 },
    ],
    components: [{ id: "asm", part_number: "RR-ASM", name: "Prepared M", type: "sub_assembly", unit_of_measure: "pcs" }, ...components],
    edges: [{ parent_id: "asm", child_id: "panel-white-cutout", quantity: 1 }, { parent_id: "asm", child_id: "hinge", quantity: 4, variant_condition: null }],
    maxDepth: 10, maxExpansions: 1000,
  };
  const v3 = resolvePlannerGraph({ ...plain, contractVersion: 3 });
  const { _slot_edges, ...v4 } = resolvePlannerGraph({ ...plain, contractVersion: 4 });
  assert.deepEqual(_slot_edges, []);
  const strip = (r) => JSON.parse(JSON.stringify({ ...r, contract_version: 0 }, (k, v) => (k === "match" || k === "key_attributes" ? undefined : v)));
  assert.deepEqual(strip(v4), strip(v3));
  assert.deepEqual(v4.mapping_evidence.records.map((r) => r.match), ["exact", "exact"]);
});

// ── portal-api and the migration ────────────────────────────────────────────
test("portal-api accepts contract v4 and loads families, base mappings and family links", () => {
  const api = read("supabase/functions/portal-api/index.ts");
  for (const fragment of ["[1, 2, 3, 4].includes(body.contract_version)", "child_group_id", "slot_sources", "variant_condition", "source_key, match, target_component_id", "component_variant_members", "variant_of_id", "_slot_edges"]) {
    assert.ok(api.includes(fragment), `resolver handler lacks ${fragment}`);
  }
});

test("0085 is additive and guards what the resolver relies on", () => {
  const sql = read("supabase/migrations/0085_colour_variant_model.sql");
  for (const fragment of [
    "CREATE TABLE IF NOT EXISTS variant_attributes", "CREATE TABLE IF NOT EXISTS variant_attribute_values",
    "ADD COLUMN IF NOT EXISTS attributes jsonb", "ADD COLUMN IF NOT EXISTS variant_of_id",
    "ALTER COLUMN child_id DROP NOT NULL", "ADD COLUMN IF NOT EXISTS child_group_id", "ADD COLUMN IF NOT EXISTS slot_sources",
    "ADD COLUMN IF NOT EXISTS match", "bom_edges_child_or_family", "ENABLE ROW LEVEL SECURITY",
    "bom_attributes_problem", "fn_variant_member_code", "fn_bom_edge_slot_check", "bom_would_cycle",
  ]) assert.ok(sql.includes(fragment), `0085 lacks ${fragment}`);
  assert.ok(!/\bDROP TABLE\b|\bDELETE FROM\b/i.test(sql), "0085 deletes nothing");
  const tenant = read("supabase/functions/_shared/tenant.ts");
  for (const t of ["variant_attributes", "variant_attribute_values"]) assert.ok(tenant.includes(`"${t}"`), `${t} not in TENANT_TABLES`);
});

test("the colours from the marked sheet are in 0085 for every part it lists", () => {
  const sql = read("supabase/migrations/0085_colour_variant_model.sql");
  for (const [pn, attrs] of [
    ["RR-202609-W68GT36Q", '"door_type": "cutout", "panel_colour": "white"'],
    ["RR-202609-297MRK8S", '"handle_colour": "silver", "handle_type": "cutout"'],
    ["RR-202611-S4ZHQME6", '"handle_colour": "gold", "handle_type": "knob"'],
    ["RR-202611-77LLEUGN", '"handle_colour": "gold", "handle_type": "bar"'],
    ["RR-202609-8FNSJ533", '"grip_colour": "silver"'],
    ["RR-202609-H7PVFJGA", '"hardware_finish": "polished_steel"'],
    ["RR-202610-CZSAUYAV", '"panel_colour": "white"'],
    ["RR-202611-E3TYLTRS", '"wire_colour": "dark_grey"'],
  ]) assert.ok(sql.includes(`('${pn}', '{${attrs}}')`), `${pn} lacks ${attrs}`);
});

// ── Phase 2 (migration 0086): base coverage and plain links ─────────────────
import { mappingFor, mappingLookup, plainEdges } from "../supabase/functions/_shared/variant-core.mjs";
import { preAssemblyEligibility } from "../supabase/functions/_shared/assembly-inputs-core.mjs";

test("a base mapping covers the key in every colour and handle; the exact one wins", () => {
  const mappings = [
    { id: "b", source_type: "door", source_key: "door_left_580mm", match: "base" },
    { id: "e", source_type: "door", source_key: "door_left_580mm_color_white_handle_cutout_color_silver", match: "exact" },
    { id: "d", source_type: "interior", source_key: "drawer_set_m", match: "base" },
  ];
  const look = mappingLookup(mappings);
  for (const [type, key, id, match] of [
    ["door", "door_left_580mm_color_cashmere_handle_knob_color_gold", "b", "base"],
    ["door", "door_left_580mm_color_white_handle_cutout_color_silver", "e", "exact"],
    ["interior", "drawer_set_m_color_chinchilla_grey", "d", "base"],
  ]) {
    assert.deepEqual(mappingFor(type, key, mappings), { mapping: mappings.find((m) => m.id === id), match }, key);
    assert.equal(look(type, key)?.mapping.id, id, key);
    assert.equal(look(type, key)?.match, match, key);
  }
  // Another width, another source type, or the bare base key: not covered.
  assert.equal(look("door", "door_left_588mm_color_white_handle_knob_color_black"), null);
  assert.equal(look("cover", "door_left_580mm_color_white"), null);
  assert.equal(look("door", "door_left_580mm"), null, "a base mapping is not itself a storefront key");
  // A mapping row without match is exact (rows from before 0085).
  assert.equal(mappingLookup([{ source_type: "module", source_key: "M" }])("module", "M")?.match, "exact");
});

test("plainEdges expands a family link to its members and hangs variants under the generic", () => {
  const edges = [
    { id: "e1", parent_id: "G", child_id: "plate", quantity: 4 },
    { id: "e2", parent_id: "G", child_id: null, child_group_id: "fam", quantity: 1 },
  ];
  const out = plainEdges(edges, [{ group_id: "fam", component_id: "white" }, { group_id: "fam", component_id: "flat" }], [{ id: "V", variant_of_id: "G" }]);
  assert.deepEqual(out.map((e) => [e.id, e.parent_id, e.child_id]), [
    ["e1", "G", "plate"], ["e2", "G", "white"], ["e2", "G", "flat"], ["variant:V", "G", "V"],
  ]);
  assert.equal(out[1].family_group_id, "fam");
  assert.equal(out[3].variant, true);
  assert.ok(out.every((e) => e.child_id), "no link without a child is left");
});

test("a generic assembly is never built ahead; its stocked variants are", () => {
  const components = [
    { id: "G", type: "sub_assembly", lifecycle_status: "active", is_stocked: false },
    { id: "V", type: "sub_assembly", lifecycle_status: "active", is_stocked: false, variant_of_id: "G" },
    { id: "S", type: "sub_assembly", lifecycle_status: "active", is_stocked: false },
    { id: "p", type: "part", lifecycle_status: "active" },
  ];
  const edges = [
    { parent_id: "G", child_id: "p", fitting_stage: "hub" },
    { parent_id: "G", child_id: null, child_group_id: "fam", fitting_stage: "hub" },
    { parent_id: "V", child_id: "p", fitting_stage: "hub" },
    { parent_id: "S", child_id: null, child_group_id: "fam", fitting_stage: "hub" },
  ];
  const eligible = preAssemblyEligibility({ components, edges });
  assert.ok(!eligible.has("G"), "the generic (variant_of target, family link) is eligible");
  assert.ok(eligible.has("V"), "the stocked variant is not eligible");
  assert.ok(!eligible.has("S"), "an assembly whose only hub link is a family link is eligible");
});

test("migration 0086 converts behind the parity rules it states", () => {
  const sql = read("supabase/migrations/0086_white_onto_families.sql");
  for (const name of ["'Door handle'", "'Drawer grip'", "' Drawer front'", "Door panel 580 (M Middle)", "M Middle Flat Door - White"]) {
    assert.ok(sql.includes(name), `0086 does not create the family "${name}"`);
  }
  assert.match(sql, /door_type_from_handle/, "the generic doors do not pick cutout or flat from the handle");
  assert.match(sql, /grip_from_handle/, "the drawer sets do not pick the grip from the handle");
  assert.match(sql, /match = 'base'|'base'/, "0086 adds no base mappings");
  assert.match(sql, /contract v4|contract_version 4|v4/i, "0086 does not say Order Operations must read contract v4 first");
  // Matte 2026-12-06: "we only sell them 2 and 2. so should be 2" — the L silver set holds two boxes.
  assert.match(sql, /RR-202611-WQBACXK2[\s\S]{0,200}RR-202609-AA8MEN62/, "0086 does not correct the L silver drawer set");
  assert.match(sql, /VALUES \(org, e\.parent_id, e\.child_id, 2,/, "0086 does not reopen the L silver set's box link with quantity 2");
});

test("everything that asks whether a key is mapped knows base mappings", () => {
  const api = read("supabase/functions/portal-api/index.ts");
  const proposals = read("supabase/functions/portal-api/handlers/key-proposals.ts");
  const suggest = read("supabase/functions/portal-ai/handlers/planner-mapping-suggest.ts");
  const app = read("assets/app.js");
  assert.match(api, /const covers = mappingLookup\(mappings\);/, "the BOM check");
  assert.match(api, /missingVariants\(tdb,/, "the BOM check does not ask the resolver for a missing article");
  assert.match(api, /const covers = mappingLookup\(mappedRes\.data/, "listStorefrontKeys");
  assert.match(proposals, /mappingLookup\(mappings\)/, "Proposed actions");
  assert.match(suggest, /mappingLookup\(active\)/, "the AI mapping suggester");
  assert.match(app, /PortalVariantCore\.mappingLookup/, "the key list in the browser");
  assert.match(read("index.html"), /variant-core\.mjs\?v=525/);
  // A base mapping edited stays a base mapping.
  assert.match(api, /const match = prior\?\.match \?\? "exact";/);
});
