// The end-to-end impact of a BOM change (docs/BOM_IMPACT.md): the keys and the
// open orders a change reaches, through any number of assemblies.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ancestorsOf, keysReaching, keyOutcome, ordersTouched, OUTCOME_TEXT } from "../supabase/functions/_shared/bom-impact-core.mjs";

// The door Matte replaced on 2026-12-02: it sits in two Prepared doors, one of
// which is also inside a module. The live keys point at the Prepared doors.
const edges = [
  { id: "e-white", parent_id: "prep-white", child_id: "door" },
  { id: "e-knob", parent_id: "prep-knob", child_id: "door" },
  { id: "e-mod", parent_id: "module", child_id: "prep-knob" },
  { id: "e-mod2", parent_id: "module", child_id: "prep-white" },
  { id: "e-other", parent_id: "prep-white", child_id: "handle" }, // not above the door
];
const components = {
  door: { id: "door", name: "L Middle Door - White", part_number: "RR-1" },
  "prep-white": { id: "prep-white", name: "Prepared Door - White Cut out", part_number: "RR-2" },
  "prep-knob": { id: "prep-knob", name: "Prepared Door - Black Knob", part_number: "RR-3" },
  module: { id: "module", name: "Module L", part_number: "RR-4" },
};
const mappings = [
  { id: "m-white", source_type: "door", source_key: "door_left_cutout_white", target_component_id: "prep-white", mapping_revision: 1 },
  { id: "m-knob", source_type: "door", source_key: "door_left_knob_black", target_component_id: "prep-knob", mapping_revision: 1 },
  { id: "m-mod", source_type: "module", source_key: "L", target_component_id: "module", mapping_revision: 2 },
  { id: "m-direct", source_type: "door", source_key: "door_left_old", target_component_id: "door", mapping_revision: 1 },
  { id: "m-elsewhere", source_type: "door", source_key: "unrelated", target_component_id: "handle", mapping_revision: 1 },
];
const anc = ancestorsOf("door", edges);
const keys = keysReaching("door", anc, mappings, components);
const byKey = Object.fromEntries(keys.map((k) => [k.source_key, k]));

test("every assembly above the part, with the part's links it is reached through", () => {
  assert.deepEqual([...anc.keys()].sort(), ["module", "prep-knob", "prep-white"]);
  assert.deepEqual([...anc.get("prep-white").via], ["e-white"]);
  assert.deepEqual([...anc.get("module").via].sort(), ["e-knob", "e-white"]);
  assert.equal(anc.get("module").depth, 2);
  assert.equal(anc.has("handle"), false);
});

test("a cycle above the part does not loop, and the part is never its own ancestor", () => {
  const a = ancestorsOf("x", [
    { id: "1", parent_id: "y", child_id: "x" },
    { id: "2", parent_id: "z", child_id: "y" },
    { id: "3", parent_id: "y", child_id: "z" },
    { id: "4", parent_id: "x", child_id: "z" },
  ]);
  assert.deepEqual([...a.keys()].sort(), ["y", "z"]);
});

test("finds the keys that reach the part through assemblies, not only those that point straight at it", () => {
  assert.deepEqual(keys.map((k) => k.source_key).sort(), ["L", "door_left_cutout_white", "door_left_knob_black", "door_left_old"]);
  assert.equal(byKey.unrelated, undefined);
  assert.equal(byKey.door_left_old.direct, true);
  assert.equal(byKey.door_left_cutout_white.direct, false);
  assert.deepEqual(byKey.L.chain.map((c) => c.id).at(-1), "door");
  assert.equal(byKey.L.chain[0].id, "module");
  assert.equal(byKey.L.chain.length, 3);
  assert.deepEqual(byKey.L.via_edge_ids, ["e-knob", "e-white"]);
});

test("replace: a key changes only when every way it reaches the part is swapped", () => {
  const swapWhite = { kind: "replace", edges: ["e-white"], mappings: [] };
  assert.equal(keyOutcome(byKey.door_left_cutout_white, swapWhite), "changes");
  assert.equal(keyOutcome(byKey.door_left_knob_black, swapWhite), "stays");
  assert.equal(keyOutcome(byKey.L, swapWhite), "partly");
  assert.equal(keyOutcome(byKey.L, { kind: "replace", edges: ["e-white", "e-knob"] }), "changes");
  assert.equal(keyOutcome(byKey.door_left_old, swapWhite), "stays");
  assert.equal(keyOutcome(byKey.door_left_old, { kind: "replace", edges: [], mappings: ["m-direct"] }), "moves");
});

test("unlink, delete and set inactive", () => {
  assert.equal(keyOutcome(byKey.door_left_cutout_white, { kind: "unlink", edges: ["e-white"] }), "loses");
  assert.equal(keyOutcome(byKey.L, { kind: "unlink", edges: ["e-white"] }), "fewer");
  assert.equal(keyOutcome(byKey.door_left_knob_black, { kind: "unlink", edges: ["e-white"] }), "unaffected");
  assert.equal(keyOutcome(byKey.door_left_old, { kind: "unlink", edges: ["e-white"] }), "unaffected");
  assert.equal(keyOutcome(byKey.door_left_old, { kind: "delete" }), "removed");
  assert.equal(keyOutcome(byKey.L, { kind: "delete" }), "loses");
  assert.equal(keyOutcome(byKey.L, { kind: "inactive" }), "still_resolves");
  for (const k of keys) for (const kind of ["replace", "unlink", "delete", "inactive"]) {
    assert.ok(OUTCOME_TEXT[keyOutcome(k, { kind, edges: ["e-white"] })], `${k.source_key} ${kind}`);
  }
});

test("orders: a line is touched when it holds the part or an assembly the change goes through", () => {
  const lines = [
    { order_number: "VAL-1", components: [{ pim_component_id: "prep-white", quantity: 1 }] },
    { order_number: "VAL-2", components: [{ pim_component_id: "prep-knob", quantity: 2 }] },
    { order_number: "VAL-3", components: [{ pim_component_id: "door", quantity: 1 }] },
  ];
  const names = (ls) => ls.map((l) => l.order_number);
  assert.deepEqual(names(ordersTouched(lines, "door", anc, { kind: "replace", edges: ["e-white"] })), ["VAL-1", "VAL-3"]);
  assert.deepEqual(names(ordersTouched(lines, "door", anc, { kind: "unlink", edges: ["e-knob"] })), ["VAL-2"]);
  assert.deepEqual(names(ordersTouched(lines, "door", anc, { kind: "inactive" })), ["VAL-1", "VAL-2", "VAL-3"]);
});

test("portal-api serves it, role-checked, and the browser gets the same core", () => {
  const index = readFileSync(new URL("../supabase/functions/portal-api/index.ts", import.meta.url), "utf8");
  assert.match(index, /IMPACT_ACTIONS\.has\(action\)/);
  const handler = readFileSync(new URL("../supabase/functions/portal-api/handlers/bom-impact.ts", import.meta.url), "utf8");
  assert.match(handler, /ctx\.role !== "rushroom"/);
  assert.match(handler, /ORDER_OPERATIONS_BOM_USAGE_KEY/);
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /bom-impact-core\.mjs\?v=\d+/);
  assert.match(html, /window\.PortalBomImpact = /);
  assert.doesNotMatch(readFileSync(new URL("../supplier.html", import.meta.url), "utf8"), /bom-impact-core/);
});
