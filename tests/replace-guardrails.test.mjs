// Guardrails for replacing a part (Matte, 2026-12-05; docs/BOM_CONSISTENCY.md §4-§7).
// Static, no credentials.
//
// "It is still assemblies with the old door, but with other handles inside." Seven
// retired assemblies kept their links, names went stale after a rename, and a replace
// on 2026-12-02 turned six assemblies into copies of existing ones without a word.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { findLoose, planReplacement, replaceFallout, suggestRenameLoose, tidyName } from "../supabase/functions/_shared/replace-part-core.mjs";
import { nameMismatches, renameCascade, retiredLinks } from "../supabase/functions/_shared/bom-consistency-core.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const sql = read("supabase/migrations/0083_retire_closes_links.sql");
const handler = read("supabase/functions/portal-api/handlers/replace-component.ts");
const check = read("supabase/functions/portal-api/handlers/bom-consistency.ts");
const app = read("assets/app.js");

const DOOR = "S Left-Right / L Middle Door - White";

test("A: a part's name is found loosely: case, punctuation, word order and widths do not matter", () => {
  const name = "Prepared Door S Left-Right / L Middle 388 - White - Black Knob Handle";
  assert.ok(findLoose(name, "S Left/Right L Middle Door - White"));
  assert.ok(findLoose(name, "door s left right l middle white"));
  assert.equal(findLoose(name, "M Middle Door - White"), null);
  assert.equal(findLoose("Prepared Gold Knob Handle", "Door Handles Knob - Gold"), null, "every word of the part's name must be there");
});

test("A: the rename keeps the ending and uses the part's earlier names", () => {
  assert.equal(
    suggestRenameLoose("Prepared Door S Left-Right / L Middle 388 - White - Black Knob Handle",
      ["Door S Left-Right / L Middle 388 - White"], DOOR),
    "Prepared S Left-Right / L Middle Door - White - Black Knob Handle");
  assert.equal(
    suggestRenameLoose("Prepared L Middle Door - White - Gold Knob Handle", ["L Middle Door - White"], DOOR),
    "Prepared S Left-Right / L Middle Door - White - Gold Knob Handle");
  assert.equal(suggestRenameLoose("Prepared Hinge Kit", ["L Middle Door - White"], DOOR), null);
  assert.equal(tidyName("Prepared M Left/Right Door - White - White"), "Prepared M Left/Right Door - White");
  // The rename cascade after a Properties save uses the same loose match.
  const c = renameCascade([{ id: "p", name: "Prepared L middle door – white - No Handle", depth: 1 }], "L Middle Door - White", "L Middle Door - Oak");
  assert.equal(c.length, 1);
});

test("A: rows say when the name does not mention the part, and retired holders are refused", () => {
  const plan = planReplacement({
    oldPart: { id: "old", name: DOOR, type: "part" },
    newPart: { id: "new", name: "M Middle Door - White", type: "part" },
    edges: [
      { id: "e1", parent_id: "a", quantity: 1, variant_condition: null },
      { id: "e2", parent_id: "b", quantity: 1, variant_condition: null },
      { id: "e3", parent_id: "c", quantity: 1, variant_condition: null },
    ],
    parents: {
      a: { id: "a", name: `Prepared ${DOOR} - Gold Knob Handle`, lifecycle_status: "active" },
      b: { id: "b", name: "Prepared Narrow Door - White", lifecycle_status: "active" },
      c: { id: "c", name: `Prepared ${DOOR} - No Handle`, lifecycle_status: "replaced" },
    },
    oldNames: ["Narrow Door - White"],
    newDescendants: [], parentsHoldingNew: [],
  });
  const row = (id) => plan.rows.find((r) => r.parent_id === id);
  assert.equal(row("a").name_mentions_part, true);
  assert.equal(row("b").name_mentions_part, true, "an earlier name counts");
  assert.equal(row("b").suggested_name, "Prepared M Middle Door - White");
  assert.match(row("c").blocked, /replaced/);
  assert.equal(plan.replaceable, 2);
});

// Two handle variants on the old door, one on another door; the new door already has a
// gold-knob assembly with the same fittings.
const link = (id, parent, child, qty = 1, stage = "site") => ({ id, parent_id: parent, child_id: child, quantity: qty, fitting_stage: stage, is_reference: false, variant_condition: null });
const EDGES = [
  link("1", "gold", "old"), link("2", "gold", "hinge", 4), link("3", "gold", "knobGold", 1, "hub"),
  link("4", "black", "old"), link("5", "black", "hinge", 4), link("6", "black", "knobBlack", 1, "hub"),
  link("7", "plain", "old"), link("8", "plain", "hinge", 4),
  link("9", "newGold", "new"), link("10", "newGold", "hinge", 4), link("11", "newGold", "knobGold", 1, "hub"),
  link("12", "other", "otherDoor"), link("13", "other", "hinge", 4), link("14", "other", "knobGold", 1, "hub"),
];
const COMPS = Object.fromEntries(["gold", "black", "plain", "newGold", "other", "old", "new", "hinge", "knobGold", "knobBlack", "otherDoor"]
  .map((id) => [id, { id, name: id, part_number: id.toUpperCase(), lifecycle_status: "active" }]));

test("E: an assembly that becomes a copy of another is reported", () => {
  const f = replaceFallout({ oldId: "old", newId: "new", edges: EDGES, components: COMPS, parentIds: ["gold", "black", "plain"] });
  assert.deepEqual(f.becomes_identical.map((b) => [b.parent.id, b.identical_to.map((t) => t.id)]), [["gold", ["newGold"]]]);
  // A retired twin is not a reason to merge.
  const retired = { ...COMPS, newGold: { ...COMPS.newGold, lifecycle_status: "replaced" } };
  assert.equal(replaceFallout({ oldId: "old", newId: "new", edges: EDGES, components: retired, parentIds: ["gold", "black", "plain"] }).becomes_identical.length, 0);
});

test("B: the holders form one handle family, the no-handle variant included", () => {
  const f = replaceFallout({ oldId: "old", newId: "new", edges: EDGES, components: COMPS, parentIds: ["gold", "black", "plain"] });
  assert.equal(f.families.length, 1);
  assert.deepEqual(f.families[0].members.map((m) => m.id).sort(), ["black", "gold", "plain"]);
});

test("C: retiring closes the part's own links and reactivating opens them again", () => {
  assert.match(sql, /AFTER UPDATE OF lifecycle_status ON bom_components/);
  assert.match(sql, /closed_reason = 'retired'/);
  assert.match(sql, /closed_reason = 'restored'/);
  assert.match(sql, /WHERE parent_id = NEW\.id/, "only links the retired part holds, never links that hold it");
  assert.doesNotMatch(sql, /WHERE child_id = NEW\.id/);
});

test("D: the BOM check lists retired parts in use, retired assemblies with links, and names that miss their contents", () => {
  const comps = {
    ...COMPS,
    old: { ...COMPS.old, name: "Narrow Door - White", lifecycle_status: "inactive" },
    gold: { ...COMPS.gold, name: "Prepared Narrow Door - White - Gold Knob" },
    plain: { ...COMPS.plain, name: "Prepared Wide Door - White", lifecycle_status: "replaced" },
    other: { ...COMPS.other, name: "Prepared Wide Door - White - Gold Knob" },
    otherDoor: { ...COMPS.otherDoor, name: "M Door - White" },
  };
  const r = retiredLinks(EDGES, comps);
  assert.deepEqual(r.in_live.map((x) => [x.part.id, x.assemblies.map((a) => a.id)]), [["old", ["black", "gold"]]]);
  assert.deepEqual(r.retired_holding.map((x) => [x.id, x.edge_ids.length]), [["plain", 2]]);

  const n = nameMismatches(EDGES, comps, { otherDoor: ["Wide Door - White"] });
  assert.deepEqual(n.map((x) => [x.id, x.suggested_name]), [["other", "Prepared M Door - White - Gold Knob"]]);
});

test("the preview, the BOM check and the dialog carry the guardrails", () => {
  assert.match(handler, /bom_component_history/);
  assert.match(handler, /replaceFallout/);
  assert.match(check, /closeRetiredLinks/);
  assert.match(check, /in\("lifecycle_status", \["inactive", "replaced"\]\)/, "Close links only touches retired parts");
  assert.match(app, /async function replaceProof/);
  assert.match(app, /"closeRetiredLinks"/);
  assert.match(app, /name_mentions_part === false/);
});

// Matte 2026-12-08: the BOM check flagged 26 of 47 Prepared assemblies whose names were right.
// The name check now leaves a part's attribute values out (colour, door type, handle type) and
// takes a family link as its members' shared name.
test("E: names are checked against the parts' attributes and family links", async () => {
  const { nameSays } = await import("../supabase/functions/_shared/bom-consistency-core.mjs");
  const { plainEdges } = await import("../supabase/functions/_shared/variant-core.mjs");
  const labels = { panel_colour: { white: "Snow White", cashmere: "Cashmere" }, door_type: { flat: "Flat", cutout: "With cutout" },
                   handle_colour: { black: "Black" }, handle_type: { bar: "Bar" } };
  const comps = {
    flatW: { id: "flatW", name: "L Left/Right Flat Door - White", attributes: { door_type: "flat", panel_colour: "white" } },
    cutW: { id: "cutW", name: "L Left/Right Door - White", attributes: { door_type: "cutout", panel_colour: "white" } },
    flatC: { id: "flatC", name: "L Left/Right Flat Door - Cashmere", attributes: { door_type: "flat", panel_colour: "cashmere" } },
    mFlat: { id: "mFlat", name: "M Left/Right Flat Door - White", attributes: { door_type: "flat", panel_colour: "white" } },
    bar: { id: "bar", name: "Door Handles Handlebar - Black", attributes: { handle_type: "bar", handle_colour: "black" } },
    hinge: { id: "hinge", name: "Half overlay Hinge", attributes: { hardware_finish: "polished_steel" } },
    barDoor: { id: "barDoor", name: "Prepared L Left/Right Door - White - Black Bar Handle" },
    generic: { id: "generic", name: "Prepared L Left/Right Door" },
    wrongColour: { id: "wrongColour", name: "Prepared L Left/Right Door - White - Gold Bar Handle" },
    wrongSize: { id: "wrongSize", name: "Prepared S Middle Door - White - Black Bar Handle" },
    wrongGeneric: { id: "wrongGeneric", name: "Prepared M Middle Door" },
  };
  assert.ok(nameSays(comps.barDoor.name, comps.flatW, { labels }), "the flat door type is said by the handle ending");
  assert.ok(!nameSays("Prepared L Left/Right Door - White", comps.flatC, { labels }), "a plain link must have its colour in the name");
  assert.ok(nameSays(comps.generic.name, comps.flatC, { family: true, labels }), "a family link needs no colour");

  const edges = plainEdges([
    { id: "1", parent_id: "barDoor", child_id: "flatW" }, { id: "2", parent_id: "barDoor", child_id: "bar" }, { id: "3", parent_id: "barDoor", child_id: "hinge" },
    { id: "4", parent_id: "generic", child_group_id: "g397" }, { id: "5", parent_id: "generic", child_id: "hinge" },
    { id: "6", parent_id: "wrongColour", child_id: "flatC" }, { id: "7", parent_id: "wrongColour", child_id: "hinge" },
    { id: "8", parent_id: "wrongSize", child_id: "mFlat" }, { id: "9", parent_id: "wrongSize", child_id: "bar" },
    { id: "10", parent_id: "wrongGeneric", child_group_id: "g397" },
  ], [{ group_id: "g397", component_id: "flatW" }, { group_id: "g397", component_id: "cutW" }, { group_id: "g397", component_id: "flatC" }]);
  const n = nameMismatches(edges, comps, {}, labels);
  assert.deepEqual(n.map((x) => x.id).sort(), ["wrongColour", "wrongGeneric", "wrongSize"],
    "right names pass; a wrong colour, size or generic is still flagged");
});

test("a part a live assembly holds is not retired: the status action and Replace everywhere ask the same guard", () => {
  const api = readFileSync(new URL("../supabase/functions/portal-api/index.ts", import.meta.url), "utf8");
  const rep = readFileSync(new URL("../supabase/functions/portal-api/handlers/replace-component.ts", import.meta.url), "utf8");
  const status = api.slice(api.indexOf('if (action === "setComponentStatus")'), api.indexOf('if (action === "bumpComponentVersion")'));
  assert.match(status, /retireRefusal\(tdb, component_id\)/, "setComponentStatus refuses through the guard");
  assert.ok(status.indexOf("retireRefusal") < status.indexOf(".update(patch)"), "before anything is saved");
  assert.match(rep, /retireRefusal\(tdb, oldId, \{ edgeIds: checked\.edge_ids, groupIds \}\)/, "Replace passes the links and groups it moves");
  assert.ok(rep.indexOf("retireRefusal(tdb, oldId") < rep.indexOf('db.rpc("bom_replace_component"'), "before the transaction");
  assert.match(api, /category_id, attributes"\)/, "a duplicate reads the attributes");
  assert.match(api, /attributes: src\.attributes \?\? null/, "and keeps them");
});
