// Proposed actions for unmapped storefront keys (Matte 2026-12-06): the rules
// that say map / copy in a new size / wait (a new colour) / storefront only / open.
// docs/PLANNER_MAPPINGS.md, "Proposed actions".
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  canonicalKey, keyDifference, swapName, variantPlan, proposeKeyActions, batchCreates, proposalSummary, proposalFingerprint,
} from "../supabase/functions/_shared/key-proposal-core.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

// A small copy of the live structure (2026-12-06).
const C = (id, name, type = "part", lifecycle_status = "active") => ({ id, name, type, lifecycle_status });
const components = [
  C("pd", "Prepared M Left/Right Door - White - White Cut out Handle", "sub_assembly"),
  C("dw", "M Left/Right Door - White"),
  C("hw", "Door Handles Cut out - White"),
  C("hg", "Half overlay Hinge"),
  C("pk", "Prepared M Left/Right Door - White - Gold Knob Handle", "sub_assembly"),
  C("kg", "Door Handles Knob - Gold"),
  C("kit", "M Module Common Parts KIT - White", "phantom_assembly"),
  C("pled", "M Prepared LED Shelf - White", "sub_assembly"),
  C("led", "M  LED Shelf - White"),
  C("ins", "Shelf inserts"),
  C("bm", "M Wire Basket - Grey"),
  C("bl", "L Wire Basket - Grey"),
  C("side", "Prepared Left Side Panel - White", "sub_assembly"),
  C("sidep", "Left Side Panel - White"),
  C("sidec", "Left Side Panel - Cashmere"),          // already made by hand
  C("old", "Prepared M Left/Right Door - Cashmere - Black Knob Handle", "sub_assembly", "replaced"),
];
const E = (id, parent_id, child_id, sort_order = 0) => ({ id, parent_id, child_id, quantity: 1, sort_order });
const edges = [
  E("e1", "pd", "dw", 1), E("e2", "pd", "hw", 2), E("e3", "pd", "hg", 3),
  E("e4", "pk", "dw", 1), E("e5", "pk", "kg", 2), E("e6", "pk", "hg", 3),
  E("e7", "kit", "pled"), E("e8", "pled", "led"), E("e9", "pled", "ins"),
  E("e10", "side", "sidep"),
];
const M = (source_type, source_key, target_component_id) => ({ source_type, source_key, target_component_id });
const mappings = [
  M("door", "door_left_588mm_color_white_handle_cutout_color_white", "pd"),
  M("door", "door_right_588mm_color_white_handle_cutout_color_white", "pd"),
  M("door", "door_left_588mm_color_white_handle_knob_color_gold", "pk"),
  M("door", "door_right_588mm_color_white_handle_knob_color_gold", "pk"),
  M("module", "module_m_color_white", "kit"),
  M("interior", "wire_basket_m_color_dark_grey", "bm"),
  M("interior", "wire_basket_l_color_dark_grey", "bl"),
  M("side_panel", "side_left_color_white", "side"),
];
const now = new Date("2026-12-06T10:00:00Z");
const propose = (keys, extra = {}) => proposeKeyActions({ keys, mappings, components, edges, storefrontKnown: true, now, ...extra });
const one = (key, extra) => propose([{ in_storefront: true, ...key }], extra)[0];
// The copy plan on its own. Proposals no longer copy a colour (colour variant
// model, 2026-12-06), but sizes still use the same plan.
const CASHMERE = { dimension: "colour", from: "white", to: "cashmere" };
const planFor = (rootId, change = CASHMERE, keep = []) => variantPlan(rootId, change, { components, edges, keep });

test("older names are spelled the current way", () => {
  assert.equal(canonicalKey("Left_door_389mm_color_0"), "door_left_389mm_color_white");
  assert.equal(canonicalKey("door_left_389mm_color_white_handle_color_silver"), "door_left_389mm_color_white_handle_cutout_color_silver");
  assert.equal(canonicalKey("door_left_389mm_color_white_handle_bygel_color_gold"), "door_left_389mm_color_white_handle_bar_color_gold");
  assert.equal(canonicalKey("Side_left_color_0"), "side_left_color_white");
  // A drawer's handle never said "cutout": its key stays as it is.
  assert.equal(canonicalKey("drawer_set_m_color_white_handle_color_silver"), "drawer_set_m_color_white_handle_color_silver");
});

test("only the panel colour or the size counts as a sibling difference", () => {
  assert.deepEqual(keyDifference("door_left_588mm_color_white_handle_knob_color_gold", "door_left_588mm_color_chinchilla_grey_handle_knob_color_gold"),
    { dimension: "colour", from: "white", to: "chinchilla-grey" });
  assert.deepEqual(keyDifference("wire_basket_m_color_dark_grey", "wire_basket_s_color_dark_grey"), { dimension: "size", from: "m", to: "s" });
  assert.equal(keyDifference("door_left_588mm_color_white_handle_knob_color_gold", "door_left_588mm_color_white_handle_knob_color_black"), null, "a handle colour is not a panel colour");
  assert.equal(keyDifference("door_left_588mm_color_white_handle_knob_color_gold", "door_right_588mm_color_cashmere_handle_knob_color_gold"), null, "two differences");
});

test("names swap the panel colour, never a handle's colour", () => {
  const cashmere = { dimension: "colour", from: "white", to: "cashmere" };
  assert.equal(swapName("Prepared M Left/Right Door - White - White Cut out Handle", cashmere), "Prepared M Left/Right Door - Cashmere - White Cut out Handle");
  assert.equal(swapName("Door Handles Cut out - White", cashmere), null);
  assert.equal(swapName("Half overlay Hinge", cashmere), null);
  assert.equal(swapName("M Wire Basket - Grey", { dimension: "size", from: "m", to: "s" }), "S Wire Basket - Grey");
  assert.equal(swapName("M  LED Shelf - White", { dimension: "size", from: "m", to: "l" }), "L  LED Shelf - White");
});

test("an older name maps to what its current name maps to", () => {
  const p = one({ source_type: "door", source_key: "door_left_588mm_color_white_handle_color_white", in_storefront: false, last_seen_in_orders_at: "2026-12-04" });
  assert.equal(p.kind, "map");
  assert.equal(p.target.id, "pd");
  assert.match(p.reason, /Older name of door_left_588mm_color_white_handle_cutout_color_white/);
});

test("a new panel colour waits for the colour variant model and copies nothing", () => {
  const p = one({ source_type: "door", source_key: "door_left_588mm_color_cashmere_handle_cutout_color_white" });
  assert.equal(p.kind, "waits");
  assert.equal(p.via_key, "door_left_588mm_color_white_handle_cutout_color_white");
  assert.equal(p.plan, undefined, "no copy plan");
  assert.match(p.reason, /Cashmere of .*waits for the colour variant model/);
  const kit = one({ source_type: "module", source_key: "module_m_color_cashmere" });
  assert.equal(kit.kind, "waits");
});

test("the copy plan swaps only the parts that carry the change", () => {
  const plan = planFor("pd");
  assert.deepEqual(plan.creates.map((c) => c.name), ["M Left/Right Door - Cashmere", "Prepared M Left/Right Door - Cashmere - White Cut out Handle"]);
  const root = plan.creates.at(-1);
  assert.deepEqual(root.edges.map((e) => e.child), [{ name: "M Left/Right Door - Cashmere" }, { id: "hw" }, { id: "hg" }],
    "the white cut-out handle and the hinges are reused");
  assert.equal(root.edges[0].edge_id, "e1", "quantity and stage come from the original link");
});

test("the copy plan goes as deep as the change does, and a part that exists is reused", () => {
  assert.deepEqual(planFor("kit").creates.map((c) => c.name), ["M  LED Shelf - Cashmere", "M Prepared LED Shelf - Cashmere", "M Module Common Parts KIT - Cashmere"]);
  const side = planFor("side");
  assert.deepEqual(side.creates.map((c) => c.name), ["Prepared Left Side Panel - Cashmere"]);
  assert.deepEqual(side.creates[0].edges[0].child, { id: "sidec" });
  assert.equal(side.reused[0].id, "sidec");
});

test("a part can be kept as it is", () => {
  const kit = planFor("kit", CASHMERE, ["pled"]);
  assert.deepEqual(kit.creates.map((c) => c.name), ["M Module Common Parts KIT - Cashmere"]);
  assert.deepEqual(kit.creates[0].edges[0].child, { id: "pled" });
});

test("a retired part with the new name is not reused", () => {
  const plan = planFor("pk", { dimension: "colour", from: "white", to: "cashmere" });
  assert.ok(!plan.reused.some((r) => r.id === "old"));
});

test("a new size copies the middle size", () => {
  const p = one({ source_type: "interior", source_key: "wire_basket_s_color_dark_grey" });
  assert.equal(p.kind, "variant");
  assert.equal(p.via_key, "wire_basket_m_color_dark_grey");
  assert.deepEqual(p.plan.creates.map((c) => c.name), ["S Wire Basket - Grey"]);
});

test("a batch with new colours creates no parts", () => {
  const ps = propose([
    { source_type: "door", source_key: "door_left_588mm_color_cashmere_handle_knob_color_gold", in_storefront: true },
    { source_type: "door", source_key: "door_right_588mm_color_cashmere_handle_knob_color_gold", in_storefront: true },
    { source_type: "interior", source_key: "wire_basket_s_color_dark_grey", in_storefront: true },
  ]);
  assert.deepEqual(batchCreates(ps).map((c) => c.name), ["S Wire Basket - Grey"]);
  assert.deepEqual(proposalSummary(ps), { map: 0, variant: 1, waits: 2, storefront_only: 0, open: 0, new_parts: 1 });
});

test("storefront only only for a key the storefront dropped that no open order still holds", () => {
  const quiet = one({ source_type: "interior", source_key: "Hanger", in_storefront: false, last_seen_in_orders_at: "2026-10-06" });
  assert.equal(quiet.kind, "storefront_only");
  assert.match(quiet.reason, /last in an order 2026-10-06/);
  const recent = one({ source_type: "interior", source_key: "skoutdrag_2", in_storefront: false, last_seen_in_orders_at: "2026-11-13" });
  assert.equal(recent.kind, "open", "a person decides while an order may still need it");
  const emitted = one({ source_type: "interior", source_key: "something_new", in_storefront: true });
  assert.equal(emitted.kind, "open");
  const unknown = proposeKeyActions({ keys: [{ source_type: "interior", source_key: "Hanger", in_storefront: false }], mappings, components, edges, storefrontKnown: false, now })[0];
  assert.equal(unknown.kind, "open", "without the storefront's list nothing is called dropped");
});

test("a colour assembly made by hand is not mapped to either: the key still waits", () => {
  const made = [...components, C("new2", "Prepared M Left/Right Door - Cashmere - Gold Knob Handle", "sub_assembly")];
  const p = proposeKeyActions({ keys: [{ source_type: "door", source_key: "door_right_588mm_color_cashmere_handle_knob_color_gold", in_storefront: true }], mappings, components: made, edges, storefrontKnown: true, now })[0];
  assert.equal(p.kind, "waits");
});

test("applying never acts on a key that waits, and the page cannot tick one", () => {
  const handler = read("supabase/functions/portal-api/handlers/key-proposals.ts");
  assert.match(handler, /p\.kind === "waits"\) \{ res\.status = "skipped"/);
  const app = read("assets/app.js");
  assert.match(app, /p\.kind !== "open" && p\.kind !== "waits"/);
});

test("portal-api serves, applies and shows the impact of the proposals", () => {
  const api = read("supabase/functions/portal-api/index.ts");
  const handler = read("supabase/functions/portal-api/handlers/key-proposals.ts");
  assert.match(api, /KEY_PROPOSAL_ACTIONS/);
  assert.match(api, /action === "listKeyProposals"[\s\S]{0,200}operationsServiceRefusal/, "the service action needs the resolver key");
  assert.match(handler, /proposeKeyActions/);
  assert.match(handler, /applyKeyProposals/);
  assert.match(handler, /proposalFingerprint/, "an approval applies only to the plan that was shown");
  assert.doesNotMatch(handler, /jszip|pdf-lib|cellar-service/);
  const impact = read("supabase/functions/portal-api/handlers/bom-impact.ts");
  assert.match(impact, /gatherKeysImpact/, "the batch shows the open orders of every key in it");
  const app = read("assets/app.js");
  assert.match(app, /proposeKeyActions/);
  assert.match(app, /applyKeyProposals/);
  assert.match(app, /previewKeyImpact", \{ keys/, "the batch dialog shows the orders before anything is saved");
});
