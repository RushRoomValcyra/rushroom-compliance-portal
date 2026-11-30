// Hand and twin (STEP3 contract §5, §8.3): setDrawingHand writes the hand of a handed part and pairs its mirror
// drawing both ways; getDrawing reads them back. A stored fact, never derived from part names.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeDb, loadPortalApi, canRunTs } from "./helpers/portal-api-sim.mjs";

const ORG = "11111111-1111-4111-8111-111111111111";
const APP = readFileSync(new URL("../assets/app.js", import.meta.url), "utf8");
const skip = !canRunTs && "this node cannot import .ts files";

async function setup() {
  const f = makeDb();
  for (const [id, n] of [["d1", "RR-D-12"], ["d2", "RR-D-13"], ["d3", "RR-D-14"]]) {
    f.T("drawings").push({ organization_id: ORG, id, drawing_number: n, title: `Panel ${n}`, drawing_type: "engineering", hand: null, twin_drawing_id: null, current_revision_id: null });
  }
  const call = await loadPortalApi(f.db, { role: "rushroom", uid: "u1", email: "mq@rushroom.se", org: ORG });
  return { ...f, call, d: (id) => f.T("drawings").find((x) => x.id === id) };
}

test("setDrawingHand: Left with mirror RR-D-13 pairs both rows, the mirror takes the other hand", { skip }, async () => {
  const c = await setup();
  const r = await c.call("setDrawingHand", { drawing_id: "d1", hand: "left", twin_drawing_id: "d2" });
  assert.equal(r.status, 200, r.error);
  assert.deepEqual({ hand: r.hand, twin: r.twin_drawing_id, number: r.twin_drawing_number }, { hand: "left", twin: "d2", number: "RR-D-13" });
  assert.deepEqual([c.d("d1").hand, c.d("d1").twin_drawing_id], ["left", "d2"]);
  assert.deepEqual([c.d("d2").hand, c.d("d2").twin_drawing_id], ["right", "d1"]);
  const g = await c.call("getDrawing", { drawing_id: "d1" });
  assert.equal(g.status, 200, g.error);
  assert.equal(g.drawing.hand, "left");
  assert.equal(g.drawing.twin_drawing_id, "d2");
  assert.equal(g.drawing.twin_drawing_number, "RR-D-13");
});

test("setDrawingHand: a new mirror lets the old one go (it keeps its hand); clearing clears this row's pair", { skip }, async () => {
  const c = await setup();
  await c.call("setDrawingHand", { drawing_id: "d1", hand: "left", twin_drawing_id: "d2" });
  const r = await c.call("setDrawingHand", { drawing_id: "d1", hand: "left", twin_drawing_id: "d3" });
  assert.equal(r.status, 200, r.error);
  assert.deepEqual([c.d("d2").hand, c.d("d2").twin_drawing_id], ["right", null]);
  assert.deepEqual([c.d("d3").hand, c.d("d3").twin_drawing_id], ["right", "d1"]);
  const clear = await c.call("setDrawingHand", { drawing_id: "d1", hand: null, twin_drawing_id: null });
  assert.equal(clear.status, 200, clear.error);
  assert.deepEqual([c.d("d1").hand, c.d("d1").twin_drawing_id], [null, null]);
  assert.equal(c.d("d3").twin_drawing_id, null, "the mirror lets go too");
  // A hand without a mirror.
  const solo = await c.call("setDrawingHand", { drawing_id: "d1", hand: "right" });
  assert.equal(solo.status, 200, solo.error);
  assert.deepEqual([c.d("d1").hand, c.d("d1").twin_drawing_id], ["right", null]);
});

test("setDrawingHand refuses in words", { skip }, async () => {
  const c = await setup();
  const own = await c.call("setDrawingHand", { drawing_id: "d1", hand: "left", twin_drawing_id: "d1" });
  assert.deepEqual([own.status, own.error], [400, "A drawing is not its own mirror"]);
  const noHand = await c.call("setDrawingHand", { drawing_id: "d1", hand: "", twin_drawing_id: "d2" });
  assert.deepEqual([noHand.status, noHand.error], [400, "A mirror needs a hand"]);
  const bad = await c.call("setDrawingHand", { drawing_id: "d1", hand: "up" });
  assert.deepEqual([bad.status, bad.error], [400, "hand must be left, right or empty"]);
  const gone = await c.call("setDrawingHand", { drawing_id: "nope", hand: "left" });
  assert.deepEqual([gone.status, gone.error], [404, "Drawing not found"]);
  await c.call("setDrawingHand", { drawing_id: "d1", hand: "left", twin_drawing_id: "d2" });
  const taken = await c.call("setDrawingHand", { drawing_id: "d3", hand: "left", twin_drawing_id: "d2" });
  assert.deepEqual([taken.status, taken.error], [409, "RR-D-13 is already the mirror of RR-D-12"]);
  assert.equal(c.d("d3").hand, null, "nothing written on a refusal");
});

test("setDrawingHand is Rushroom's; the Hand row posts it from the drawing detail", () => {
  const api = readFileSync(new URL("../supabase/functions/portal-api/index.ts", import.meta.url), "utf8");
  const at = api.indexOf('action === "setDrawingHand"');
  assert.match(api.slice(at, at + 200), /if \(role !== "rushroom"\) return json\(\{ error: "Rushroom only" \}, 403\);/);
  const supplier = api.match(/const SUPPLIER_ACTIONS = new Set\(\[([\s\S]*?)\]\);/)[1];
  assert.ok(!supplier.includes('"setDrawingHand"'));
  assert.match(APP, /\.\.\.\(role === "rushroom" \? \[el\("dt", \{\}, "Hand"\), el\("dd", \{\}, drHandRow\(token, drawing, opts\.onChange\)\)\] : \[\]\),/);
  const fn = APP.slice(APP.indexOf("function drHandRow("), APP.indexOf("function releaseModal("));
  assert.match(fn, /API\.post\(token, "setDrawingHand", \{ drawing_id: drawing\.id, hand: handSel\.value \|\| null, twin_drawing_id: mirrorSel\.value \|\| null \}\)/);
  assert.match(fn, /filter\(\(x\) => x\.id !== drawing\.id\)/, "the drawing itself is left out of the mirror list");
  assert.match(fn, /el\("option", \{ value: "left" \}, "Left"\), el\("option", \{ value: "right" \}, "Right"\)/);
  assert.match(fn, /el\("span", \{ class: "muted t-sm" \}, "Mirror"\)/, "Mirror labelled outside its box");
  assert.match(fn, /drBusy\(set,/, "Set carries the busy state");
  assert.doesNotMatch(fn, /confirm\(/);
});
