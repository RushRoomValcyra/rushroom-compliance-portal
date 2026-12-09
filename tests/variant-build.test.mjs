// The Variants page, phase C (docs/PLANNER_MAPPINGS.md "Variants page, phase
// C"): family links in the BOM editor and Make variants on a generic
// assembly. Each save is previewed against every live key with the resolver,
// and saved by one database function (0087).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { previewVariantChange, planVariants, graphFromRows, keyResult, CHANGE_KINDS, ADMIN_KINDS } from "../supabase/functions/_shared/variant-change-core.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");

const C = (id, name, attributes = {}, extra = {}) => ({
  id, part_number: `RR-${id}`, name, type: "part", unit_of_measure: "pcs", lifecycle_status: "active", is_stocked: false, attributes, ...extra,
});

// A door: a panel family by colour and door type, a handle family by type and
// colour, and a hinge. White cutout + silver cutout handle is stocked already.
function rows() {
  return {
    attributes: [
      { id: "a1", key: "panel_colour", label: "Panel colour" },
      { id: "a2", key: "door_type", label: "Door type" },
      { id: "a3", key: "handle_type", label: "Handle type" },
      { id: "a4", key: "handle_colour", label: "Handle colour" },
    ],
    values: [
      { id: "v1", attribute_id: "a1", value: "white", label: "White" },
      { id: "v2", attribute_id: "a1", value: "cashmere", label: "Cashmere" },
      { id: "v3", attribute_id: "a2", value: "cutout", label: "Cutout" },
      { id: "v4", attribute_id: "a2", value: "flat", label: "Flat" },
      { id: "v5", attribute_id: "a3", value: "cutout", label: "Cutout" },
      { id: "v6", attribute_id: "a3", value: "knob", label: "Knob" },
      { id: "v7", attribute_id: "a4", value: "silver", label: "Silver" },
      { id: "v8", attribute_id: "a4", value: "gold", label: "Gold", retired_at: "2026-12-01" },
    ],
    components: [
      C("pwc", "Door White cutout", { panel_colour: "white", door_type: "cutout" }),
      C("pwf", "Door White flat", { panel_colour: "white", door_type: "flat" }),
      C("hcs", "Cutout handle silver", { handle_type: "cutout", handle_colour: "silver" }),
      C("hks", "Knob silver", { handle_type: "knob", handle_colour: "silver" }),
      C("hinge", "Hinge"),
      C("gen", "Prepared Door", {}, { type: "sub_assembly" }),
      C("v1", "Prepared Door White cutout silver", { panel_colour: "white", door_type: "cutout", handle_type: "cutout", handle_colour: "silver" },
        { type: "sub_assembly", is_stocked: true, variant_of_id: "gen" }),
      C("plain", "Shelf assembly", {}, { type: "sub_assembly" }),
      C("shelf", "Shelf"),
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
      { id: "e1", parent_id: "gen", child_id: null, child_group_id: "fp", slot_sources: { panel_colour: { key: "color" }, door_type: { rule: "door_type_from_handle" } }, quantity: 1, fitting_stage: "site" },
      { id: "e2", parent_id: "gen", child_id: "hinge", quantity: 4, fitting_stage: "site" },
      { id: "e3", parent_id: "gen", child_id: null, child_group_id: "fh", slot_sources: { handle_type: { key: "handle_type" }, handle_colour: { key: "handle_color" } }, quantity: 1, fitting_stage: "hub" },
      { id: "e4", parent_id: "v1", child_id: "pwc", quantity: 1 },
      { id: "e5", parent_id: "v1", child_id: "hinge", quantity: 4 },
      { id: "e6", parent_id: "v1", child_id: "hcs", quantity: 1 },
      { id: "e7", parent_id: "plain", child_id: "shelf", quantity: 1 },
    ],
    mappings: [
      { id: "md", source_type: "door", source_key: "door", match: "base", target_component_id: "gen", quantity_rule: "cart_quantity", mapping_revision: 1, is_active: true },
      { id: "ms", source_type: "interior", source_key: "shelf", match: "exact", target_component_id: "plain", quantity_rule: "cart_quantity", mapping_revision: 1, is_active: true },
    ],
  };
}
const KNOB = "door_type=flat;handle_colour=silver;handle_type=knob;panel_colour=white";
const keys = [
  { source_type: "door", source_key: "door_color_white_handle_cutout_color_silver" },
  { source_type: "door", source_key: "door_color_white_handle_knob_color_silver" },
  { source_type: "door", source_key: "door_color_cashmere_handle_knob_color_silver" },
  { source_type: "interior", source_key: "shelf" },
];

test("phase C kinds are listed and none needs an admin", () => {
  for (const k of ["family_link_set", "family_link_remove", "make_variants"]) {
    assert.ok(CHANGE_KINDS.includes(k));
    assert.ok(!ADMIN_KINDS.has(k));
  }
});

test("the plan finds every combination the families can make, and marks the stocked one", () => {
  const p = planVariants(rows(), "gen");
  assert.deepEqual(p.problems, []);
  const codes = p.variants.map((v) => v.code);
  assert.deepEqual(codes, [
    "door_type=cutout;handle_colour=silver;handle_type=cutout;panel_colour=white",
    "door_type=flat;handle_colour=silver;handle_type=knob;panel_colour=white",
  ]);
  assert.equal(p.variants[0].exists, true);
  assert.equal(p.variants[0].existing.id, "v1");
  assert.equal(p.variants[1].name, "Prepared Door - White Flat Knob Silver");
  assert.deepEqual(p.variants[1].picks, { e1: "pwf", e3: "hks" });
  // Cashmere has no panel yet: those combinations wait. Gold is retired, so it is never tried.
  assert.ok(p.missing.every((m) => m.family === "Door panel" && m.attributes.panel_colour === "cashmere"));
  assert.ok(!p.variants.some((v) => v.code.includes("gold")));
});

test("Make variants makes the ticked combination, and the knob key then takes it from the shelf", () => {
  const p = previewVariantChange({ rows: rows(), change: { kind: "make_variants", generic_id: "gen", codes: [KNOB] }, keys });
  assert.deepEqual(p.problems, []);
  assert.equal(p.keys.length, 1);
  const k = p.keys[0];
  assert.equal(k.source_key, "door_color_white_handle_knob_color_silver");
  assert.equal(k.effect, "changes");
  assert.deepEqual(k.added.map((a) => a.id), ["new:door_type=flat;handle_colour=silver;handle_type=knob;panel_colour=white"]);
  assert.deepEqual(k.removed.map((a) => a.id).sort(), ["hinge", "hks", "pwf"]);
  const made = p.variants.variants.find((v) => !v.exists);
  assert.deepEqual(made.keys, ["door_color_white_handle_knob_color_silver"]);
  const w = p.writes[0];
  assert.equal(w.op, "rpc");
  assert.equal(w.fn, "variant_make_variants");
  assert.equal(w.args.p_variants.length, 1);
  assert.deepEqual(w.args.p_variants[0].attributes, { panel_colour: "white", door_type: "flat", handle_type: "knob", handle_colour: "silver" });
  assert.match(p.notes.join(" "), /wait for a group member/);
});

test("the new variant holds the same parts the generic resolves to (parity)", () => {
  const p = previewVariantChange({ rows: rows(), change: { kind: "make_variants", generic_id: "gen", codes: [KNOB] }, keys });
  const before = keyResult(graphFromRows(rows()), keys[1]).articles.map((a) => `${a.id}x${a.quantity}`).sort();
  const picks = p.writes[0].args.p_variants[0].picks;
  const held = rows().edges.filter((e) => e.parent_id === "gen").map((e) => `${e.child_group_id ? picks[e.id] : e.child_id}x${e.quantity}`).sort();
  assert.deepEqual(held, before);
});

test("nothing to make when every combination is stocked, and a plain assembly has no variants", () => {
  const r = rows();
  r.components.push(C("v2", "Prepared Door White flat knob", { panel_colour: "white", door_type: "flat", handle_type: "knob", handle_colour: "silver" }, { type: "sub_assembly", is_stocked: true, variant_of_id: "gen" }));
  const p = previewVariantChange({ rows: r, change: { kind: "make_variants", generic_id: "gen" }, keys });
  assert.match(p.problems.join(" "), /Nothing to make/);
  const q = previewVariantChange({ rows: rows(), change: { kind: "make_variants", generic_id: "plain" }, keys });
  assert.match(q.problems.join(" "), /holds no variant group/);
});

test("stocked only (Dec 7, decision 5): nothing is made until combinations are ticked", () => {
  const p = previewVariantChange({ rows: rows(), change: { kind: "make_variants", generic_id: "gen" }, keys });
  assert.match(p.problems.join(" "), /Tick the combinations you stock/);
  assert.equal(p.writes.length, 0);
  assert.equal(p.variants.variants.length, 2);   // the list is still there to tick from
  const stocked = previewVariantChange({ rows: rows(), change: { kind: "make_variants", generic_id: "gen", codes: [p.variants.variants[0].code] }, keys });
  assert.match(stocked.problems.join(" "), /already holds/);
  const bogus = previewVariantChange({ rows: rows(), change: { kind: "make_variants", generic_id: "gen", codes: ["panel_colour=pink"] }, keys });
  assert.match(bogus.problems.join(" "), /not a combination/);
});

test("combinations use the colours the product family offers, not the whole register", () => {
  const r = rows();
  r.families = [{ id: "fam", name: "Wardrobe", status: "active" }];
  r.family_groups = [{ id: "fg1", family_id: "fam", group_id: "fp" }, { id: "fg2", family_id: "fam", group_id: "fh" }];
  // The family offers White only; Cashmere is in the register but not offered.
  r.offers = [{ id: "o1", family_id: "fam", attribute_value_id: "v1", status: "active" }];
  const p = planVariants(r, "gen");
  assert.ok(p.missing.every((m) => m.attributes.panel_colour !== "cashmere"), "Cashmere is not tried");
  assert.equal(p.variants.length, 2);
  r.offers.push({ id: "o2", family_id: "fam", attribute_value_id: "v2", status: "planned" });
  assert.ok(planVariants(r, "gen").missing.some((m) => m.attributes.panel_colour === "cashmere"), "a planned colour is tried");
});

test("Make variants refuses a conditional link, and a child that varies by more than the generic", () => {
  const r = rows();
  r.edges[1] = { ...r.edges[1], variant_condition: { handle_type: "knob" } };
  assert.match(planVariants(r, "gen").problems.join(" "), /condition/);
  const s = rows();
  s.edges.push({ id: "e9", parent_id: "gen", child_id: "plain", quantity: 1 });
  s.edges.push({ id: "e10", parent_id: "plain", child_id: null, child_group_id: "fh", slot_sources: { handle_type: { key: "handle_type" }, handle_colour: { key: "handle_color" } }, quantity: 1 });
  // A child that varies by what the generic's own groups decide is held as its own variant (0108).
  assert.doesNotMatch(planVariants(s, "gen").problems.join(" "), /varies/);
  s.groups.push({ id: "gx", name: "Other", attributes: ["finish"] });
  s.edges.push({ id: "e11", parent_id: "plain", child_id: null, child_group_id: "gx", slot_sources: { finish: { fixed: "matt" } }, quantity: 1 });
  assert.match(planVariants(s, "gen").problems.join(" "), /varies by more/);
});

test("a part link becomes a family link, and the preview shows the keys it changes", () => {
  const p = previewVariantChange({ rows: rows(), keys, change: {
    kind: "family_link_set", parent_id: "plain", edge_id: "e7", group_id: "fh",
    slot_sources: { handle_type: { fixed: "knob" }, handle_colour: { fixed: "silver" } },
  } });
  assert.deepEqual(p.problems, []);
  assert.equal(p.keys.length, 1);
  assert.equal(p.keys[0].source_key, "shelf");
  assert.deepEqual(p.keys[0].added.map((a) => a.id), ["hks"]);
  assert.deepEqual(p.keys[0].removed.map((a) => a.id), ["shelf"]);
  assert.deepEqual(p.writes[0].args, { p_parent: "plain", p_edge: "e7", p_group: "fh", p_sources: { handle_type: { fixed: "knob" }, handle_colour: { fixed: "silver" } }, p_quantity: 1, p_stage: null });
});

test("a family link is checked: sources, retired values, duplicates and loops", () => {
  const bad = previewVariantChange({ rows: rows(), keys, change: { kind: "family_link_set", parent_id: "plain", group_id: "fh", slot_sources: { handle_type: { key: "colour" } } } });
  assert.ok(bad.problems.some((x) => /handle_colour has no source/.test(x)));
  assert.ok(bad.problems.some((x) => /the key carries/.test(x)));
  const retired = previewVariantChange({ rows: rows(), keys, change: { kind: "family_link_set", parent_id: "plain", group_id: "fh", slot_sources: { handle_type: { fixed: "knob" }, handle_colour: { fixed: "gold" } } } });
  assert.ok(retired.problems.some((x) => /gold is not a value/.test(x)));
  const dup = previewVariantChange({ rows: rows(), keys, change: { kind: "family_link_set", parent_id: "gen", group_id: "fh", slot_sources: { handle_type: { key: "handle_type" }, handle_colour: { key: "handle_color" } } } });
  assert.ok(dup.problems.some((x) => /already links Door handle/.test(x)));
  const r = rows();
  r.members.push({ id: "m9", group_id: "fh", component_id: "gen" });
  const loop = previewVariantChange({ rows: r, keys, change: { kind: "family_link_set", parent_id: "hinge", group_id: "fh", slot_sources: { handle_type: { fixed: "knob" }, handle_colour: { fixed: "silver" } } } });
  assert.ok(loop.problems.some((x) => /loop/.test(x)));
});

test("changing a family link's sources keeps its place, and an unchanged save changes no key", () => {
  const same = previewVariantChange({ rows: rows(), keys, change: { kind: "family_link_set", parent_id: "gen", edge_id: "e1", group_id: "fp", slot_sources: rows().edges[0].slot_sources } });
  assert.deepEqual(same.problems, []);
  assert.equal(same.keys.length, 0);
  const fixed = previewVariantChange({ rows: rows(), keys, change: { kind: "family_link_set", parent_id: "gen", edge_id: "e1", group_id: "fp", slot_sources: { panel_colour: { fixed: "white" }, door_type: { rule: "door_type_from_handle" } } } });
  // Fixing the panel to White: the Cashmere key would build with a White door. Refused.
  assert.deepEqual(fixed.keys.map((k) => [k.source_key, k.effect]), [["door_color_cashmere_handle_knob_color_silver", "now_builds"]]);
  assert.equal(fixed.counts.wrong_colour, 1);
  assert.match(fixed.problems.join(" "), /another colour than the key asks for/);
});

test("removing a family link previews the keys that lose the part", () => {
  const p = previewVariantChange({ rows: rows(), keys, change: { kind: "family_link_remove", parent_id: "gen", edge_id: "e3" } });
  assert.deepEqual(p.problems, []);
  assert.ok(p.keys.length >= 1);
  assert.equal(p.writes[0].args.p_group, null);
  const notFamily = previewVariantChange({ rows: rows(), keys, change: { kind: "family_link_remove", parent_id: "gen", edge_id: "e2" } });
  assert.match(notFamily.problems.join(" "), /variant group link was not found/);
});

test("the fingerprint covers what the database function would make", () => {
  const a = previewVariantChange({ rows: rows(), keys, change: { kind: "make_variants", generic_id: "gen", codes: [KNOB] } });
  const r = rows();
  r.components.find((c) => c.id === "hks").attributes = { handle_type: "knob", handle_colour: "silver" };
  r.components.push(C("hks2", "Knob silver (new)", { handle_type: "knob", handle_colour: "silver" }));
  r.members = r.members.map((m) => (m.component_id === "hks" ? { ...m, component_id: "hks2" } : m));
  const b = previewVariantChange({ rows: r, keys, change: { kind: "make_variants", generic_id: "gen", codes: [KNOB] } });
  assert.notEqual(a.fingerprint, b.fingerprint);
});

test("migration 0087: two functions, one per save, org-scoped and closed to clients", () => {
  const sql = read("supabase/migrations/0087_variant_links_and_make.sql");
  assert.doesNotMatch(sql, /CREATE TABLE|ADD COLUMN/i);
  for (const fn of ["variant_set_family_link(uuid, uuid, uuid, uuid, jsonb, numeric, text, uuid)", "variant_make_variants(uuid, uuid, jsonb, uuid)"]) {
    assert.ok(sql.includes(`REVOKE ALL ON FUNCTION ${fn} FROM PUBLIC, anon, authenticated`), fn);
  }
  assert.match(sql, /UPDATE bom_edges SET effective_to = current_date/);
  assert.match(sql, /variant_of_id, is_stocked/);
  const handler = read("supabase/functions/portal-api/handlers/variant-edit.ts");
  assert.match(handler, /db\.rpc\(w\.fn, \{ p_org: ctx\.organizationId/);
});

test("a retired stocked variant is never taken from the shelf; the generic builds instead (0095)", () => {
  const live = keyResult(graphFromRows(rows()), keys[0]).articles.map((a) => a.id);
  assert.ok(live.includes("v1"), "the stocked variant is picked while it is live");
  const r = rows();
  r.components.find((c) => c.id === "v1").lifecycle_status = "inactive";
  const after = keyResult(graphFromRows(r), keys[0]).articles.map((a) => a.id).sort();
  assert.ok(!after.includes("v1"));
  assert.deepEqual(after.filter((id) => ["pwc", "hcs", "hinge"].includes(id)).sort(), ["hcs", "hinge", "pwc"]);
});
