// DRAWING_CONTROLS §5 step 11a (owner decisions D1-D12, 2026-12-01): the
// portal half of the groundwork for new views. What the engine cannot draw is
// refused in code (contextRefusal) and a stored one is flagged (inertInPatch /
// inertOp, never removed); ops that draw nothing are flagged (a view on a face
// sheet, an add_view no sheet lists, a range knob the view's kind does not
// read); addressCheck refuses a view, sheet or hole class the last render does
// not have; the page lists a pending view or sheet difference without hiding
// the other lines; the Ask prompt names the refusals in the same words.
//
// What this does NOT prove: the engine (drawset fails these views by name: the
// engine proofs, scratchpad engine-step11a), a browser, the server, Postgres.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as M from "../supabase/functions/_shared/drawing-spec-core.mjs";
import * as ATC from "../supabase/functions/_shared/ask-thread-core.mjs";
import * as Sim from "./helpers/ask-thread-sim.mjs";
import { loadPortalApi } from "./helpers/portal-api-sim.mjs";

const r = "";
const app = readFileSync(new URL("../assets/app.js", import.meta.url), "utf8");
const ok = (raw) => { const v = M.validateOp(raw); assert.ok(v.ok, JSON.stringify(v)); return v.ok; };
const PANEL = { panel: true, composed: false, composed_from: "spec" };
const RULED = { panel: true, composed: true, composed_from: "render" };
const DOOR = { panel: false, composed: false, composed_from: "spec" };
const NONE = { panel: null, composed: null, composed_from: null };

const X_EDGE = ok({ op: "add_view", kind: "edge", edge: "x_max", reason: r });
const X_EDGE_MIN = ok({ op: "add_view", kind: "edge", edge: "x_min", reason: r });
const Z_EDGE = ok({ op: "add_view", kind: "edge", edge: "z_min", reason: r });
const Y_EDGE = ok({ op: "add_view", kind: "edge", edge: "y_max", reason: r });
const REAR_SEC = ok({ op: "add_view", kind: "section", through: { D: 2, axis: "X", open_at: "max" }, normal: "x", reason: r });
const BOTTOM_SEC = ok({ op: "add_view", kind: "section", through: { D: 12, axis: "Y" }, normal: "x", reason: r });

const W = {
  x: "a front- or rear-edge view is not built yet (step 11c)",
  z: "z_min and z_max are the panel's faces, not edges",
  sec: "a section through a front- or rear-edge hole is not built yet (step 11c)",
  unlisted: "no sheet lists this view, so it is not drawn; list it on an overview sheet (set_sheet views or add_sheet views)",
};

// The versions viewContext reads its facts from.
const TPL = { id: "vt", kind: "template", body: { tolerances: {} } };
const PART = { id: "vp", kind: "per_part", body: {
  views: [
    { id: "A", kind: "edge", edge: "y_min" },
    { id: "B-B", kind: "section", through: { D: 12, axis: "Y" }, normal: "x" },
    { id: "C-C", kind: "groove_section", groove: 0 },
  ],
  sheets: [
    { sheet: 1, kind: "overview", views: ["A", "B-B", "C-C"] },
    { sheet: 2, kind: "face", y_range: [1300, 2310] },
    { sheet: 3, kind: "face", y_range: [0, 1300] },
  ],
} };
// A render's rows as drawset writes them (labels "overview", "face N", "view A", "section B-B").
const ROWS = [
  { sheet: 1, feature: "outline", kind: "width", value: 580, view: "overview", at: { type: "outline" } },
  { sheet: 1, feature: "H3", kind: "pos_x", value: 41, view: "view A", at: { type: "hole", D: 12, axis: "Y", pos: [41, 9] } },
  { sheet: 1, feature: "H3", kind: "dia", value: 12, view: "section B-B", at: { type: "hole", D: 12, axis: "Y", pos: [41, 9] } },
  { sheet: 1, feature: "outline", kind: "thickness", value: 18, view: "section B-B", at: { type: "outline" } },
  { sheet: 1, feature: "G0", kind: "groove_width", value: 8, view: "section C-C", at: { type: "groove", axis: "Y", offset: 10 } },
  { sheet: 2, feature: "H21", kind: "pos_y", value: 1319, view: "face 2", at: { type: "hole", D: 5, axis: "Z", pos: [41, 1319] } },
  { sheet: 3, feature: "H47", kind: "pos_y", value: 2309, view: "face 3", at: { type: "hole", D: 2, axis: "X", pos: [2309, 5] } },
];

// ----------------------------------------------------------------- 1. refused in code
test("contextRefusal: an edge view on x_min/x_max is needs_code (step 11c), on z_min/z_max house_style; y edges admitted; whatever the drawing", () => {
  for (const ctx of [PANEL, RULED, DOOR, NONE]) {
    assert.deepEqual(M.contextRefusal(X_EDGE, ctx), { reason: `add_view: ${W.x}`, category: "needs_code", lives_in: "drawset.py" });
    assert.deepEqual(M.contextRefusal(X_EDGE_MIN, ctx), { reason: `add_view: ${W.x}`, category: "needs_code", lives_in: "drawset.py" });
    assert.deepEqual(M.contextRefusal(Z_EDGE, ctx), { reason: `add_view: ${W.z}`, category: "house_style", lives_in: "house_rule" });
    assert.deepEqual(M.contextRefusal({ ...Z_EDGE, edge: "z_max" }, ctx).category, "house_style");
    assert.equal(M.contextRefusal(Y_EDGE, ctx), null);
    assert.equal(M.contextRefusal(BOTTOM_SEC, ctx), null);
  }
  // validateOp stays context-free: the refusal (with its category) is contextRefusal's, which every write path calls.
  assert.ok(M.validateOp({ op: "add_view", kind: "edge", edge: "x_max", reason: r }).ok);
  assert.equal(M.HONESTY_WORDS.edge_front_rear, W.x);
  assert.equal(M.HONESTY_WORDS.edge_face, W.z);
  assert.equal(M.HONESTY_WORDS.section_front_rear, W.sec);
});

test("contextRefusal: a section through a front/rear-edge hole (a hole along X) is needs_code; along Y or Z admitted", () => {
  for (const ctx of [PANEL, RULED, DOOR, NONE]) assert.deepEqual(M.contextRefusal(REAR_SEC, ctx), { reason: `add_view: ${W.sec}`, category: "needs_code", lives_in: "drawset.py" });
  assert.deepEqual(M.contextRefusal(ok({ op: "add_view", kind: "section", through: { D: 2, axis: "x" }, reason: r }), PANEL).reason, `add_view: ${W.sec}`, "axis normalised to X");
  assert.equal(M.contextRefusal(ok({ op: "add_view", kind: "section", through: { D: 8, axis: "Z" }, reason: r }), PANEL), null);
  assert.equal(M.contextRefusal(ok({ op: "add_view", kind: "section", through: { D: 8 }, reason: r }), PANEL), null, "no axis: the render decides (addressCheck)");
});

test("stored: inertInPatch flags each refused view whole and removes nothing; inertOp names a stored op the same way", () => {
  const patch = M.emptyPatch(null);
  patch.views.add = [{ kind: "edge", edge: "x_max", scale: 5 }, { kind: "edge", edge: "z_max" }, { kind: "section", through: { D: 2, axis: "X" }, caption: "S" }, { kind: "edge", edge: "y_max" }];
  patch.sheets.set = { 1: { views: ["A", "B-B"] } };
  const before = JSON.stringify(patch);
  for (const ctx of [PANEL, DOOR, NONE]) {
    const inert = M.inertInPatch(patch, ctx);
    assert.deepEqual(inert.filter((x) => /^views\.add/.test(x.key)), [
      { key: "views.add[0]", why: W.x }, { key: "views.add[1]", why: W.z }, { key: "views.add[2]", why: W.sec },
    ]);
  }
  assert.equal(JSON.stringify(patch), before, "nothing removed");
  assert.equal(M.inertOp({ op: "add_view", kind: "edge", edge: "x_min", scale: 5, reason: r }, PANEL), W.x, "the view's own failure before its scale");
  assert.equal(M.inertOp({ op: "add_view", kind: "edge", edge: "z_min", reason: r }, NONE), W.z);
  assert.equal(M.inertOp(REAR_SEC, DOOR), W.sec);
  assert.equal(M.inertOp(Y_EDGE, PANEL), null);
});

// ----------------------------------------------------------------- 2. inert flags
test("viewContext carries the drawing's facts: a template's sheets (1 overview, then face), a per-part body's views and sheets, the render's rows", () => {
  const t = M.viewContext({ version: TPL });
  assert.deepEqual([t.panel, t.facts.template, t.facts.views, t.facts.sheets, t.facts.render], [true, true, null, null, null]);
  const p = M.viewContext({ version: PART, dims: ROWS });
  assert.deepEqual(p.facts.views, { A: "edge", "B-B": "section", "C-C": "groove_section" });
  assert.deepEqual(p.facts.sheets.map((s) => [s.sheet, s.kind]), [[1, "overview"], [2, "face"], [3, "face"]]);
  assert.deepEqual(M.renderFacts(ROWS, true), {
    views: { A: "edge", "B-B": "section", "C-C": "groove_section" }, sheets: { 1: "overview", 2: "face", 3: "face" }, sheet_count: 3,
    holes: [{ D: 12, axis: "Y" }, { D: 12, axis: "Y" }, { D: 5, axis: "Z" }, { D: 2, axis: "X" }],
  });
  assert.deepEqual(M.renderFacts(ROWS, false).views, { A: null, "B-B": null, "C-C": null }, "a section's kind is read on a panel only");
  assert.equal(M.renderFacts([], true), null);
  // A door's labels: "detail D" is a detail; "cup section" names no id.
  assert.deepEqual(M.renderFacts([{ sheet: 2, view: "detail D", at: { type: "hole", D: 35, axis: "Z" } }, { sheet: 2, view: "cup section", at: { type: "hole", D: 35, axis: "Z" } }], false).views, { D: "detail" });
  // addRenderFacts: what portal-ai does once the rows are read.
  const ctx = M.viewContext({ version: TPL });
  assert.equal(M.addRenderFacts(ctx, ROWS), ctx);
  assert.deepEqual(ctx.facts.render.views["B-B"], "section");
});

test("a view listed on a face sheet: refused new (set_sheet on a face sheet, add_sheet face with views), flagged stored; an overview sheet admitted", () => {
  const tpl = M.viewContext({ version: TPL });
  const part = M.viewContext({ version: PART });
  const ON2 = ok({ op: "set_sheet", sheet: 2, views: ["B-B"], reason: r });
  const ON1 = ok({ op: "set_sheet", sheet: 1, views: ["A", "B-B", "C-C", "D-D"], reason: r });
  const want = { reason: "set_sheet: sheet 2 is a face sheet: it draws no views; list B-B on an overview sheet", category: "needs_code", lives_in: "drawset.py" };
  assert.deepEqual(M.contextRefusal(ON2, tpl), want, "a template: every sheet after 1 is a face sheet");
  assert.deepEqual(M.contextRefusal(ON2, part), want, "a per-part spec: its body says so");
  assert.equal(M.contextRefusal(ON1, tpl), null);
  assert.equal(M.contextRefusal(ok({ op: "set_sheet", sheet: 2, scale: 5, reason: r }), tpl), null, "a face sheet's scale is not a view");
  assert.equal(M.contextRefusal(ok({ op: "set_sheet", sheet: 2, views: [], reason: r }), tpl), null, "an empty list lists nothing");
  assert.equal(M.contextRefusal(ON2, PANEL), null, "no facts: unknown, nothing refused");
  const ADD_FACE = ok({ op: "add_sheet", kind: "face", y_range: [0, 500], views: ["B-B"], reason: r });
  assert.deepEqual(M.contextRefusal(ADD_FACE, NONE), { reason: "add_sheet: the added sheet is a face sheet: it draws no views; list B-B on an overview sheet", category: "needs_code", lives_in: "drawset.py" });
  assert.equal(M.contextRefusal(ok({ op: "add_sheet", kind: "overview", views: ["B-B"], reason: r }), NONE), null);
  // A template with sheets added: a number after 1 is judged only from the render's rows (before the adds).
  const added = M.emptyPatch(null); added.sheets.add = [{ kind: "overview", views: ["B-B"] }];
  assert.equal(M.contextRefusal(ON2, M.viewContext({ version: TPL, patch: added })), null);
  assert.deepEqual(M.contextRefusal(ON2, M.viewContext({ version: TPL, patch: added, dims: [...ROWS, { sheet: 4, view: "overview", at: { type: "outline" } }] })).reason, want.reason);
  // Stored: flagged by key, never removed.
  const stored = M.emptyPatch(null);
  stored.sheets.set = { 1: { views: ["A"] }, 2: { views: ["B-B", "C-C"] } };
  stored.sheets.add = [{ kind: "face", y_range: [0, 1], views: ["A"] }, { kind: "overview", views: ["B-B"] }];
  assert.deepEqual(M.inertInPatch(stored, tpl).filter((x) => /^sheets/.test(x.key)), [
    { key: "sheets.add[0].views", why: "the added sheet is a face sheet: it draws no views; list A on an overview sheet" },
  ], "sheets added and no rows read: sheet 2's kind is not claimed");
  assert.deepEqual(M.inertInPatch(stored, M.viewContext({ version: TPL, patch: stored, dims: [...ROWS, { sheet: 4, view: "face 4" }, { sheet: 5, view: "overview" }] })).filter((x) => /^sheets/.test(x.key)), [
    { key: "sheets.set.2.views", why: "sheet 2 is a face sheet: it draws no views; list B-B, C-C on an overview sheet" },
    { key: "sheets.add[0].views", why: "the added sheet is a face sheet: it draws no views; list A on an overview sheet" },
  ]);
  const noAdds = M.emptyPatch(null); noAdds.sheets.set = stored.sheets.set;
  assert.deepEqual(M.inertInPatch(noAdds, tpl), [{ key: "sheets.set.2.views", why: "sheet 2 is a face sheet: it draws no views; list B-B, C-C on an overview sheet" }]);
  assert.equal(M.inertOp(ON2, tpl), "sheet 2 is a face sheet: it draws no views; list B-B on an overview sheet");
});

test("an add_view no sheet lists: flagged on a template whose patch lists no view; a per-part spec mints the id as drawset does (P-S skipped)", () => {
  const tpl = M.viewContext({ version: TPL });
  const p = M.emptyPatch(null);
  p.views.add = [{ kind: "section", through: { D: 12, axis: "Y" } }, { kind: "edge", edge: "y_max" }];
  assert.deepEqual(M.inertInPatch(p, tpl), [{ key: "views.add[0]", why: W.unlisted }, { key: "views.add[1]", why: W.unlisted }]);
  p.sheets.set = { 1: { views: ["A", "B-B", "C-C", "D-D"] } };
  assert.deepEqual(M.inertInPatch(p, tpl), [], "a sheet list in the patch: the derived ids are unknown, so nothing is claimed");
  assert.deepEqual(M.inertInPatch({ views: { add: [{ kind: "edge", edge: "y_max" }] } }, PANEL), [], "no facts: unknown");
  // Per part: A, B-B, C-C exist, so the first add is D-D (a section), the second E (an edge view).
  const part = M.viewContext({ version: PART });
  const q = M.emptyPatch(null);
  q.views.add = [{ kind: "section", through: { D: 12, axis: "Y" } }, { kind: "edge", edge: "y_max" }];
  assert.deepEqual(M.inertInPatch(q, part).map((x) => x.key), ["views.add[0]", "views.add[1]"]);
  q.sheets.set = { 1: { views: ["A", "B-B", "C-C", "D-D"] } };
  assert.deepEqual(M.inertInPatch(q, part).map((x) => x.key), ["views.add[1]"], "D-D listed, E not");
  q.sheets.add = [{ kind: "overview", views: ["E"] }];
  assert.deepEqual(M.inertInPatch(q, part), []);
  q.views.remove = ["E"]; q.sheets.add = [];
  assert.deepEqual(M.inertInPatch(q, part), [], "a removed view is not 'unlisted'");
  // The letters skip P, Q, R and S (the datum letters), as the engine's 11a minting does.
  assert.equal(M.VIEW_LETTERS, "ABCDEFGHJKLMNTUVWXYZ");
  const many = { id: "vm", kind: "per_part", body: { views: [..."ABCDEFGHJKLMN"].map((c) => ({ id: c, kind: "edge", edge: "y_min" })), sheets: [{ sheet: 1, kind: "overview", views: [] }] } };
  const mctx = M.viewContext({ version: many });
  const s = M.emptyPatch(null);
  s.views.add = [{ kind: "edge", edge: "y_max" }];
  s.sheets.set = { 1: { views: ["P"] } };
  assert.deepEqual(M.inertInPatch(s, mctx).map((x) => x.key), ["views.add[0]"], "P is never minted");
  s.sheets.set = { 1: { views: ["T"] } };
  assert.deepEqual(M.inertInPatch(s, mctx), []);
});

test("a range knob the view's kind does not read: x_shown on a plain section refused and flagged; on a groove section admitted; unknown admitted", () => {
  const part = M.viewContext({ version: PART });
  const XS_B = ok({ op: "set_view", id: "B-B", x_shown: 30, reason: r });
  const XS_C = ok({ op: "set_view", id: "C-C", x_shown: 40, reason: r });
  const YS_B = ok({ op: "set_view", id: "B-B", y_max_shown: 80, reason: r });
  const want = { reason: "set_view: x_shown does not apply to a section view", category: "needs_code", lives_in: "portal" };
  assert.deepEqual(M.contextRefusal(XS_B, part), want);
  assert.equal(M.contextRefusal(XS_C, part), null);
  assert.equal(M.contextRefusal(YS_B, part), null);
  assert.deepEqual(M.contextRefusal(ok({ op: "set_view", id: "C-C", y_min_shown: 10, reason: r }), part).reason, "set_view: y_min_shown does not apply to a groove_section view");
  // A template: the kind is read from the render's rows (B-B has hole rows, C-C groove rows).
  assert.equal(M.contextRefusal(XS_B, M.viewContext({ version: TPL })), null, "no rows: unknown");
  assert.deepEqual(M.contextRefusal(XS_B, M.viewContext({ version: TPL, dims: ROWS })), want);
  assert.equal(M.contextRefusal(XS_C, M.viewContext({ version: TPL, dims: ROWS })), null);
  assert.equal(M.contextRefusal(XS_B, PANEL), null, "no facts");
  // Rule 4a keeps its own words on a panel's edge view.
  assert.equal(M.contextRefusal(ok({ op: "set_view", id: "A", x_shown: 30, reason: r }), part).category, "house_style");
  // Stored: flagged with the same words, the key per knob.
  const stored = M.emptyPatch(null);
  stored.views.set = { "B-B": { x_shown: 30, y_max_shown: 80 }, "C-C": { x_shown: 40 } };
  assert.deepEqual(M.inertInPatch(stored, part), [{ key: "views.set.B-B.x_shown", why: "x_shown does not apply to a section view" }]);
  assert.deepEqual(M.inertInPatch(stored, M.viewContext({ version: TPL, dims: ROWS })).map((x) => x.key), ["views.set.B-B.x_shown"]);
  assert.deepEqual(M.inertInPatch(stored, M.viewContext({ version: TPL })), []);
  // When portal-api reads the render's rows: only for a range knob on an id that does not say its kind.
  assert.equal(M.needsRenderFacts(stored), true);
  assert.equal(M.needsRenderFacts({ views: { set: { A: { x_shown: 3 } } } }), false);
  assert.equal(M.needsRenderFacts([XS_B]), true);
  assert.equal(M.needsRenderFacts([ok({ op: "set_view", id: "B-B", scale: 2, reason: r })]), false);
  assert.equal(M.needsRenderFacts(null), false);
});

// ----------------------------------------------------------------- fix pass
test("a section through a Ø with no axis, every hole of it along X: refused and flagged from the render's rows, the same way as axis X", () => {
  const NOAX = ok({ op: "add_view", kind: "section", through: { D: 2 }, normal: "x", reason: r });
  const tpl = M.viewContext({ version: TPL, dims: ROWS });
  assert.deepEqual(M.contextRefusal(NOAX, tpl), { reason: `add_view: ${W.sec}`, category: "needs_code", lives_in: "drawset.py" });
  assert.equal(M.contextRefusal(NOAX, M.viewContext({ version: TPL })), null, "no rows: unknown");
  assert.equal(M.contextRefusal(ok({ op: "add_view", kind: "section", through: { D: 12 }, normal: "x", reason: r }), tpl), null, "Ø12 is along Y");
  const stored = M.emptyPatch(null);
  stored.views.add = [{ kind: "section", through: { D: 2 }, normal: "x" }];
  stored.sheets.set = { 1: { views: ["A", "B-B", "C-C", "D-D"] } };
  assert.deepEqual(M.inertInPatch(stored, tpl), [{ key: "views.add[0]", why: W.sec }]);
  assert.equal(M.inertOp(NOAX, tpl), W.sec);
  assert.equal(M.needsRenderFacts(stored), true, "portal-api reads the rows for it");
  assert.equal(M.needsRenderFacts([NOAX]), true);
  assert.equal(M.needsRenderFacts([BOTTOM_SEC]), false);
});

test("a template's face sheets: sheet 2 always, a later number only up to the render's sheet count; views on a sheet after 1 make portal-api read the rows", () => {
  const on = (sheet) => ok({ op: "set_sheet", sheet, views: ["B-B"], reason: r });
  const tpl = M.viewContext({ version: TPL });
  assert.equal(M.contextRefusal(on(9), tpl), null, "no sheet 9 is known: not called a face sheet");
  assert.equal(M.contextRefusal(on(3), tpl), null);
  const rows = M.viewContext({ version: TPL, dims: ROWS });
  assert.equal(M.contextRefusal(on(3), rows).reason, "set_sheet: sheet 3 is a face sheet: it draws no views; list B-B on an overview sheet");
  assert.equal(M.contextRefusal(on(4), rows), null, "past the render's 3 sheets");
  assert.equal(M.needsRenderFacts([on(2)]), true);
  assert.equal(M.needsRenderFacts([on(1)]), false);
  assert.equal(M.needsRenderFacts([ok({ op: "set_sheet", sheet: 2, scale: 5, reason: r })]), false);
  assert.equal(M.needsRenderFacts({ sheets: { set: { 2: { views: ["B-B"] } } } }), true);
  assert.equal(M.needsRenderFacts({ sheets: { set: { 1: { views: ["B-B"] } } } }), false);
});

// ----------------------------------------------------------------- 3. addressCheck
test("addressCheck: a view id, a sheet or a hole class the last render does not have is refused; unknown is not", () => {
  const sv = (id) => ({ op: "set_view", id, scale: 2, reason: r });
  assert.equal(ATC.addressCheck(sv("B-B"), ROWS, {}), null);
  assert.equal(ATC.addressCheck(sv("D-D"), ROWS, {}), "view D-D is not on this drawing; its views are A, B-B, C-C");
  assert.equal(ATC.addressCheck({ op: "remove_view", id: "E-E", reason: r }, ROWS, {}), "view E-E is not on this drawing; its views are A, B-B, C-C");
  assert.equal(ATC.addressCheck({ op: "remove_view", id: "E", reason: r }, ROWS, {}), null, "an edge view writes rows only per hole: a rendered one can have none, so a letter id is not judged");
  // A view the live patch adds and lists, not rendered yet (the Patch rail shows it pending): on this drawing.
  const pend = M.emptyPatch(null);
  pend.views.add = [{ kind: "section", through: { D: 12, axis: "Y" }, normal: "x" }];
  pend.sheets.set = { 1: { views: ["A", "B-B", "C-C", "D-D"] } };
  assert.equal(ATC.addressCheck(sv("D-D"), ROWS, pend), null);
  assert.equal(ATC.addressCheck({ op: "remove_view", id: "D-D", reason: r }, ROWS, pend), null);
  assert.equal(ATC.addressCheck(sv("F-F"), ROWS, pend), "view F-F is not on this drawing; its views are A, B-B, C-C, D-D");
  const unnamed = M.emptyPatch(null); unnamed.views.add = [{ kind: "section", through: { D: 12, axis: "Y" } }];
  assert.equal(ATC.addressCheck(sv("F-F"), ROWS, unnamed), null, "an added view no sheet names: its minted id is not known here");
  assert.equal(ATC.addressCheck(sv("F-F"), ROWS, { views: { add: [{ id: "F-F", kind: "section", through: { D: 12, axis: "Y" } }] } }), null, "an explicit id");
  assert.equal(ATC.addressCheck(sv("cup"), ROWS, {}), null, "a hand-named id is never judged");
  assert.equal(ATC.addressCheck(sv("D-D"), Sim.DIMS, {}), null, "rows with no view label: unknown");
  assert.equal(ATC.addressCheck(sv("D-D"), [], {}), null);
  const ss = (sheet) => ({ op: "set_sheet", sheet, scale: 5, reason: r });
  assert.equal(ATC.addressCheck(ss(3), ROWS, {}), null);
  assert.equal(ATC.addressCheck(ss(4), ROWS, {}), "sheet 4 is not on this drawing; it has sheets 1–3");
  assert.equal(ATC.addressCheck({ op: "remove_sheet", sheet: 9, reason: r }, ROWS, {}), "sheet 9 is not on this drawing; it has sheets 1–3");
  assert.equal(ATC.addressCheck(ss(2), [ROWS[0]], {}), "sheet 2 is not on this drawing; it has 1 sheet");
  // A sheet the live patch adds is numbered after the drawing's own (drawset apply_patch).
  const addSheet = { sheets: { add: [{ kind: "overview", views: ["A"] }] } };
  assert.equal(ATC.addressCheck({ op: "remove_sheet", sheet: 4, reason: r }, ROWS, addSheet), null);
  assert.equal(ATC.addressCheck(ss(4), ROWS, addSheet), null);
  assert.equal(ATC.addressCheck(ss(5), ROWS, addSheet), "sheet 5 is not on this drawing; it has sheets 1–4");
  assert.equal(ATC.addressCheck(ss(4), [], {}), null);
  const av = (through, kind = "section") => ({ op: "add_view", kind, through, reason: r });
  assert.equal(ATC.addressCheck(av({ D: 12, axis: "Y" }), ROWS, {}), null);
  assert.equal(ATC.addressCheck(av({ D: 12 }), ROWS, {}), null);
  assert.equal(ATC.addressCheck(av({ D: 8, axis: "Y" }), ROWS, {}), "no Ø8 hole along Y on this part");
  assert.equal(ATC.addressCheck(av({ D: 12, axis: "Z" }), ROWS, {}), "no Ø12 hole along Z on this part");
  assert.equal(ATC.addressCheck(av({ D: 35 }), ROWS, {}), "no Ø35 hole on this part");
  assert.equal(ATC.addressCheck(av({ D: 2 }), ROWS, {}), W.sec, "no axis, and the class is only in a front/rear edge");
  assert.equal(ATC.addressCheck(av({ D: 8 }), [], {}), null, "no rows: unknown");
  assert.equal(ATC.addressCheck({ op: "add_view", kind: "edge", edge: "y_min", reason: r }, ROWS, {}), null);
});

// ----------------------------------------------------------------- 4. the page
const grab = (name, indent = "  ") => {
  const m = new RegExp(`\\n${indent}(?:async )?function ${name}\\(`).exec(app);
  assert.ok(m, `${name} missing`);
  return app.slice(m.index, app.indexOf(`\n${indent}}\n`, m.index) + indent.length + 2);
};
const line = (name, indent = "  ") => {
  const m = app.match(new RegExp(`\\n${indent}(const ${name} = .+;)\\n`));
  assert.ok(m, `${name} missing`);
  return m[1];
};
const kit = () => new Function("specCore", `
  ${line("drNum")}
  ${line("drAtWords")}
  ${line("drEdgeWords")}
  const DR_FIELD_WORDS = ${app.match(/\n  const DR_FIELD_WORDS = (\{[^\n]+\});\n/)[1]};
  ${grab("drOpWords")}
  ${grab("drOverrideOp")}
  ${grab("drRevertOps")}
  ${grab("drPendingLines")}
  return { drOpWords, drRevertOps, drPendingLines };
`)(() => M);

test("the page: a pending view or sheet difference shows its own line and no longer hides the other lines", () => {
  const F = kit();
  const acc = M.emptyPatch(null);
  const cur = M.applySpecOps(acc, [
    { op: "set_hole_rule", D: 5, axis: "Z", depth_tol: "+0.2 -0", reason: r },
    { op: "add_pair", D: 12, cc: 448, reason: r },
    { op: "add_view", kind: "section", through: { D: 12, axis: "Y" }, reason: r },
    { op: "set_sheet", sheet: 1, views: ["A", "B-B", "C-C", "D-D"], reason: r },
    { op: "set_view", id: "B-B", scale: 2, reason: r },
    { op: "remove_view", id: "C-C", reason: r },
    { op: "add_sheet", kind: "overview", views: ["D-D"], reason: r },
  ]).patch;
  const texts = F.drPendingLines(acc, cur).map((l) => l.text);
  assert.deepEqual(texts, [
    "Ø5 Z: depth tol +0.2 -0",
    "pair Ø12 c/c 448",
    "view B-B scale 2",
    "section view added through Ø12 Y",
    "view C-C removed",
    "sheet 1 · views A, B-B, C-C, D-D",
    "overview sheet added · views D-D",
  ]);
  assert.ok(F.drPendingLines(acc, cur).every((l) => l.remove === null), "no × on these lines");
  // Undone the other way: the accepted snapshot had them, the latest does not.
  const back = F.drPendingLines(cur, M.applySpecOps(acc, [{ op: "set_hole_rule", D: 5, axis: "Z", depth_tol: "+0.2 -0", reason: r }, { op: "add_pair", D: 12, cc: 448, reason: r }]).patch).map((l) => l.text);
  assert.deepEqual(back, ["view B-B settings undone", "section view no longer added", "view C-C back", "sheet 1 settings undone", "overview sheet no longer added"]);
  // A revert still refuses views and sheets (drawset assigns ids), and still lists the rest when asked to skip them.
  assert.deepEqual(F.drRevertOps(acc, cur), { refused: "views" });
  assert.deepEqual(F.drRevertOps(acc, cur, { views: "skip" }).ops.map((o) => o.op), ["set_hole_rule", "add_pair"]);
  // Only a sheet differs: still listed, and the hole rule line too.
  const onlySheet = M.applySpecOps(acc, [{ op: "set_sheet", sheet: 2, scale: 5, reason: r }, { op: "set_tolerance", kind: "general", tol: "ISO 2768-f", reason: r }]).patch;
  assert.deepEqual(F.drPendingLines(acc, onlySheet).map((l) => l.text), ["general tol ISO 2768-f for all", "sheet 2 scale 5"]);
  assert.deepEqual(F.drPendingLines(acc, acc), []);
  assert.equal(F.drOpWords({ op: "add_view", kind: "edge", edge: "y_max" }), "edge view added on y_max");
});

// ----------------------------------------------------------------- 5. the Ask prompt
const skip = Sim.canRunTs ? false : "this node cannot import .ts (type stripping)";
test("the Ask prompt names the 11a refusals in the core's words and answers 'on another sheet' per D7", { skip }, async () => {
  const H = await Sim.loadAskHandlers();
  const p = H.DRAWING_SPEC_PROMPT_V2;
  assert.ok(p.includes(`a front- or rear-edge view, add_view edge on x_min or x_max ("${W.x}")`));
  assert.ok(p.includes(`a section through a front- or rear-edge hole, a hole along X ("${W.sec}")`));
  assert.ok(p.includes(`an edge view on z_min or z_max is one ("${W.z}")`));
  assert.ok(p.includes("a section with a normal other than x (normal y comes with step 11c)"));
  assert.ok(p.includes("a view listed on a face sheet (a face sheet draws no views; a view is drawn on an overview sheet)"));
  assert.ok(p.includes("One dimension shown on another sheet comes as a view on that sheet that owns the feature, its face then saying \"see sheet N\" (step 11e); until then it is the refusal above."));
  assert.ok(p.includes("18. Ask: \"show the 37 on sheet 2 instead\" or \"drop this dimension\". → refusal needs_code, lives_in drawset.py; one dimension on another sheet comes as a view on that sheet that owns the feature (step 11e). A whole view moves onto an overview sheet with set_sheet views or add_sheet views; a face sheet draws no views."));
  assert.ok(p.includes("An edge view is drawn on y_min or y_max (the bottom and top edges); a view is drawn only where an overview sheet lists it (set_sheet views or add_sheet views)."));
});

// ----------------------------------------------------------------- 6. the Ask, end to end with the model stubbed
test("the Ask: a proposed rear-edge view, a z edge view and a section through a missing hole come back as refusals with their words", { skip }, async () => {
  const H = await Sim.loadAskHandlers();
  const { db, files } = Sim.makeDb();
  const ids = await Sim.seedDrawing(db, files, { spec: "tpl", dims: ROWS });
  const ctx = {
    role: "rushroom", tdb: Sim.tdbOf(db, Sim.ORG), db, apiKey: "test-key", model: "claude-opus-4-8", docBucket: "documents",
    meterAi: async () => {}, session: { uid: "u1" },
    timer: { mark() {}, async track(_a, _b, pr) { return await pr; }, done() {} }, waitUntil: () => {},
  };
  const ops = [
    Sim.modelOp("add_view", { kind: "edge", edge: "x_max" }, "the rear edge"),
    Sim.modelOp("add_view", { kind: "edge", edge: "z_min" }, "the inside face as an edge"),
    Sim.modelOp("add_view", { kind: "section", through: { D: 8, axis: "Y" }, normal: "x" }, "a section through the Ø8"),
    Sim.modelOp("set_view", { id: "B-B", x_shown: 30 }, "show more of B-B"),
    Sim.modelOp("set_sheet", { sheet: 2, views: ["B-B"] }, "B-B on sheet 2"),
    Sim.modelOp("set_view", { id: "D-D", scale: 2 }, "D-D at 2:1"),
    Sim.modelOp("set_view", { id: "B-B", scale: 2 }, "B-B at 2:1"),
  ];
  const m = Sim.installModel([{ answer: { reply: "As asked.", summary: "views", operations: ops, refusals: [], questions: [] } }]);
  try {
    const res = await H.proposeDrawingSpecOps({ drawing_id: ids.drawing, prompt: "views", scope: "drawing", threaded: true, selection: { sheet: 1, entities: [] } }, ctx);
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.deepEqual(body.proposal.operations.map((o) => [o.op, o.id ?? null]), [["set_view", "B-B"]]);
    assert.deepEqual(body.proposal.refusals.map((x) => [x.category, x.lives_in, x.detail]), [
      ["needs_code", "drawset.py", `add_view: ${W.x}`],
      ["house_style", "house_rule", `add_view: ${W.z}`],
      ["needs_code", "portal", "set_view: x_shown does not apply to a section view"],
      ["needs_code", "drawset.py", "set_sheet: sheet 2 is a face sheet: it draws no views; list B-B on an overview sheet"],
      ["ambiguous", "portal", "no Ø8 hole along Y on this part"],
      ["ambiguous", "portal", "view D-D is not on this drawing; its views are A, B-B, C-C"],
    ]);
  } finally { m.restore(); }
});

// ----------------------------------------------------------------- 7. portal-api against the in-memory database
test("portal-api: Apply refuses a rear-edge view and views on a face sheet; getDrawingSpec flags a stored one and keeps it", { skip }, async () => {
  const USER = { role: "rushroom", uid: "u1", email: "mq@rushroom.se", org: Sim.ORG };
  const { db, T, files } = Sim.makeDb();
  const call = await loadPortalApi(db, USER);
  const ids = await Sim.seedDrawing(db, files, { spec: "tpl", dims: ROWS });
  const TOL = { op: "set_tolerance", kind: "outline", tol: "+0 -0.3", reason: r };
  const res = await call("applyDrawingSpecOps", { drawing_id: ids.drawing, parent_seq: 0, ops: [TOL, X_EDGE, ok({ op: "set_sheet", sheet: 2, views: ["B-B"], reason: r }), ok({ op: "set_view", id: "B-B", x_shown: 30, reason: r })] });
  assert.equal(res.status, 200, res.error);
  assert.deepEqual(res.rejected.map((x) => x.reason), [
    `add_view: ${W.x}`,
    "set_sheet: sheet 2 is a face sheet: it draws no views; list B-B on an overview sheet",
    "set_view: x_shown does not apply to a section view",
  ], "the last one judged from the render's rows, read because the op needs them");
  const first = T("drawing_spec_patches").find((p) => p.id === res.patch_id);
  assert.deepEqual(first.operations.map((o) => o.op), ["set_tolerance"]);
  // A template whose patch adds a sheet: sheet 2 is judged from the render's rows, read because the op lists views on it.
  const withAdd = await call("applyDrawingSpecOps", { drawing_id: ids.drawing, parent_seq: first.seq, ops: [ok({ op: "add_sheet", kind: "overview", views: ["B-B"], reason: r })] });
  assert.equal(withAdd.status, 200, withAdd.error);
  const second = T("drawing_spec_patches").find((p) => p.id === withAdd.patch_id);
  const onFace = await call("applyDrawingSpecOps", { drawing_id: ids.drawing, parent_seq: second.seq, ops: [TOL, ok({ op: "set_sheet", sheet: 2, views: ["B-B"], reason: r })] });
  assert.equal(onFace.status, 200, onFace.error);
  assert.deepEqual(onFace.rejected.map((x) => x.reason), ["set_sheet: sheet 2 is a face sheet: it draws no views; list B-B on an overview sheet"]);
  // Back to the first snapshot for the stored checks below.
  T("drawing_spec_patches").splice(0, T("drawing_spec_patches").length, ...T("drawing_spec_patches").filter((p) => p.seq <= first.seq));
  // A patch stored before 11a holds a rear-edge view, unlisted: kept as it is, flagged.
  const old = M.applySpecOps(first.patch, [X_EDGE, { op: "add_view", kind: "edge", edge: "y_max", reason: r }]).patch;
  T("drawing_spec_patches").push({ ...first, id: "OLD", seq: first.seq + 1, parent_id: first.id, patch: old, operations: [X_EDGE], created_at: new Date(Date.now() + 1000).toISOString() });
  const spec = await call("getDrawingSpec", { drawing_id: ids.drawing });
  assert.equal(spec.status, 200, spec.error);
  assert.deepEqual(spec.honesty.inert, [{ key: "views.add[0]", why: W.x }, { key: "views.add[1]", why: W.unlisted }]);
  assert.deepEqual(spec.history.find((h) => h.seq === first.seq + 1).inert, [{ index: 0, why: W.x }]);
  assert.deepEqual(T("drawing_spec_patches").find((p) => p.id === "OLD").patch.views.add.length, 2, "nothing removed");
  assert.deepEqual(Object.keys(spec.honesty).sort(), ["composed", "composed_from", "inert", "panel"], "the facts stay on the server");
});
