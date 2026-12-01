// The honesty pass on the vocabulary (docs/DRAWING_CONTROLS.md §5 step 2):
// every op the vocabulary accepts must change the sheet. A NEW op that would
// draw nothing is refused with a reason in plain words (validateOp, context
// free; contextRefusal, against the drawing). A STORED op keeps rendering as
// before and getDrawingSpec names it (honesty, history[].inert).
// Pure core tests, one run of portal-api's actions against the in-memory
// database, and static scans of the call sites.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import * as M from "../supabase/functions/_shared/drawing-spec-core.mjs";
import * as Sim from "./helpers/ask-thread-sim.mjs";
import { loadPortalApi } from "./helpers/portal-api-sim.mjs";

const r = "";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const v1 = (raw) => M.validateOp(raw);

// ----------------------------------------------------------------- 1. context-free validation
test("add_view: a caption on a section-type view is refused and says why; edge and detail keep theirs", () => {
  for (const [kind, extra] of [["section", { through: { D: 8 } }], ["groove_section", { groove: 0 }], ["cup_section", { through: { D: 35 } }]]) {
    const v = v1({ op: "add_view", kind, ...extra, caption: "SECTION X", reason: r });
    assert.ok(v.reason, kind);
    assert.match(v.reason, /prints its own caption/, kind);
    assert.equal(v.reason, `add_view: a ${kind} view prints its own caption (SECTION and its scale); caption applies to edge and detail views`);
  }
  assert.ok(v1({ op: "add_view", kind: "edge", edge: "y_min", caption: "VIEW A", reason: r }).ok);
  assert.ok(v1({ op: "add_view", kind: "detail", around: { D: 35 }, box: { x_from_datum: 52, y_half: 34 }, caption: "hinge", reason: r }).ok);
});

test("add_view: an edge view takes no scale (drawn at its sheet's); edge and detail take no labels", () => {
  const s = v1({ op: "add_view", kind: "edge", edge: "y_min", scale: 5, reason: r });
  assert.equal(s.reason, "add_view: an edge view is drawn at its sheet's scale; change the sheet's scale (set_sheet)");
  // One fact, one wording: the same words set_view uses for labels on an edge view (HONESTY_WORDS.edge_labels).
  assert.equal(v1({ op: "add_view", kind: "edge", edge: "y_min", labels: { z_min: "in" }, reason: r }).reason, "add_view: an edge view prints no face labels; labels apply to sections");
  assert.equal(v1({ op: "add_view", kind: "detail", around: { D: 35 }, box: { x_from_datum: 52, y_half: 34 }, labels: { z_min: "in" }, reason: r }).reason, "add_view: a detail view prints no face labels; labels apply to sections");
  // The generic fall-through takes "an" before a vowel.
  assert.equal(v1({ op: "add_view", kind: "edge", edge: "y_min", x_shown: 30, reason: r }).reason, "add_view: x_shown does not apply to an edge view");
  for (const k of ["through", "groove", "around"]) assert.doesNotMatch(String(v1({ op: "add_view", kind: "edge", edge: "y_min", [k]: 1, reason: r }).reason), / a edge /);
  // What each kind reads, and only that.
  assert.deepEqual(Object.keys(M.VIEW_KIND_ARGS), M.VIEW_KINDS);
  assert.deepEqual([...M.VIEW_KIND_ARGS.edge], ["edge", "caption"]);
  for (const [k, need] of Object.entries(M.VIEW_KIND_REQUIRED)) for (const n of need) assert.ok(M.VIEW_KIND_ARGS[k].includes(n), `${k} takes ${n}`);
  // Section labels and scale are read.
  assert.ok(v1({ op: "add_view", kind: "section", through: { D: 8 }, scale: 2, labels: { z_min: "in" }, reason: r }).ok);
});

test("set_view: a caption on an L-L id is refused (a section); on A and on a hand-named cup it is admitted (D2)", () => {
  const v = v1({ op: "set_view", id: "B-B", caption: "x", reason: r });
  assert.match(v.reason, /B-B is a section/);
  assert.equal(v.reason, "set_view: B-B is a section; a section prints its own caption (SECTION B-B and its scale); caption applies to edge and detail views");
  assert.ok(v1({ op: "set_view", id: "A", caption: "VIEW A 1:10", reason: r }).ok);
  assert.ok(v1({ op: "set_view", id: "cup", caption: "x", reason: r }).ok, "D2: a hand-named door cup view is not caught");
  // No context: name_edge, set_view A scale and a detail stay admitted (drawing-spec-core.test.mjs pins).
  assert.ok(v1({ op: "name_edge", edge: "y_max", name: "Top", reason: r }).ok);
  assert.ok(v1({ op: "set_view", id: "A", scale: 5, reason: r }).ok);
});

// ----------------------------------------------------------------- 2. viewContext
const NAME_OK = () => M.validateOp({ op: "name_edge", edge: "y_max", name: "Top", reason: r }).ok;
const BASE_V3 = { owner: "Rushroom AB", tolerances: { general: "ISO 2768-m", outline: "+0 -0.5", hole_position: "±0.2" }, plan: { face_order: "bottom_up" }, datums: { x: "min", y: "min", inside_face: "max", y_from_top_within: 0 } };
const TPL = { id: "v3", kind: "template", body: BASE_V3 };
const PART = (sheets) => ({ id: "vp", kind: "per_part", body: { sheets } });

test("viewContext: panel — a template; a per-part spec without a door sheet; a door sheet in the body or added by the patch is not", () => {
  assert.equal(M.viewContext({ version: TPL }).panel, true);
  assert.equal(M.viewContext({ version: PART([{ kind: "overview" }, { kind: "face" }]) }).panel, true);
  assert.equal(M.viewContext({ version: PART([{ kind: "door_overview" }, { kind: "hinge_sheet" }]) }).panel, false);
  assert.equal(M.viewContext({ version: PART([{ kind: "overview" }]), patch: { sheets: { set: {}, add: [{ kind: "hinge_sheet" }], remove: [] } } }).panel, false);
});

test("viewContext: composed from the render on this version; else from rules or edges in the type or Base body; no version is null", () => {
  // Step 11a: viewContext also carries the drawing's view and sheet facts; these pins read the three context fields.
  const vc = (a) => { const c = M.viewContext(a); return c.facts === undefined ? c : { panel: c.panel, composed: c.composed, composed_from: c.composed_from }; };
  assert.deepEqual(vc({ version: TPL, job: { spec_version_id: "v3", result: { layout: {} } } }), { panel: true, composed: true, composed_from: "render" });
  assert.deepEqual(vc({ version: TPL, job: { spec_version_id: "v3", result: { layout: null } } }), { panel: true, composed: false, composed_from: "render" });
  // A render on another version: the static fact.
  assert.deepEqual(vc({ version: TPL, job: { spec_version_id: "v2", result: { layout: {} } } }), { panel: true, composed: false, composed_from: "spec" });
  const type = { id: "tv1", kind: "template", body: { rules: [{ id: "r1" }] }, base_version_id: "v3" };
  assert.deepEqual(vc({ version: type, baseBody: BASE_V3 }), { panel: true, composed: true, composed_from: "spec" });
  assert.equal(M.viewContext({ version: { ...type, body: {} }, baseBody: { ...BASE_V3, edges: { front: { test: "as_modelled" } } } }).composed, true, "stated edges in the Base");
  assert.equal(M.viewContext({ version: TPL }).composed, false, "the Base v3 has no rules and no edges");
  // The type's `off` switches Base rules off before deciding, as drawset's compose_rules does (drawset.py:1245-1259).
  const offAll = { id: "tv2", kind: "template", body: { off: ["r1"] }, base_version_id: "v3" };
  assert.deepEqual(vc({ version: offAll, baseBody: { ...BASE_V3, rules: [{ id: "r1" }] } }), { panel: true, composed: false, composed_from: "spec" }, "every Base rule off, no type rule, no edges: not composed");
  assert.equal(M.viewContext({ version: { ...offAll, body: { off: ["r2"] } }, baseBody: { ...BASE_V3, rules: [{ id: "r1" }] } }).composed, true, "a Base rule left on");
  assert.equal(M.viewContext({ version: offAll, baseBody: { ...BASE_V3, rules: [{ id: "r1" }], edges: { front: { test: "as_modelled" } } } }).composed, true, "stated Base edges still compose");
  assert.equal(M.contextRefusal(NAME_OK(), M.viewContext({ version: offAll, baseBody: { ...BASE_V3, rules: [{ id: "r1" }] } })), null, "a name_edge that would print is admitted");
  assert.deepEqual(vc({ version: null }), { panel: null, composed: null, composed_from: null });
  assert.deepEqual(vc({}), { panel: null, composed: null, composed_from: null });
});

// ----------------------------------------------------------------- 3. contextRefusal
const PANEL = { panel: true, composed: false, composed_from: "spec" };
const RULED = { panel: true, composed: true, composed_from: "render" };
const DOOR = { panel: false, composed: false, composed_from: "spec" };
const NONE = { panel: null, composed: null, composed_from: null };
const ok = (raw) => { const v = v1(raw); assert.ok(v.ok, JSON.stringify(v)); return v.ok; };
const DETAIL = ok({ op: "add_view", kind: "detail", around: { D: 35 }, box: { x_from_datum: 52, y_half: 34 }, reason: r });
const CUP = ok({ op: "add_view", kind: "cup_section", through: { D: 35 }, reason: r });
const HINGE = ok({ op: "add_sheet", kind: "hinge_sheet", reason: r });
const NAME = ok({ op: "name_edge", edge: "y_max", name: "Top", reason: r });
const SEC_LABELS = ok({ op: "add_view", kind: "section", through: { D: 8 }, labels: { z_min: "in" }, reason: r });
const SET_LABELS = ok({ op: "set_view", id: "B-B", labels: { z_min: "in" }, reason: r });
const A_SCALE = ok({ op: "set_view", id: "A", scale: 5, reason: r });
const B_SCALE = ok({ op: "set_view", id: "B-B", scale: 5, reason: r });
const A_LABELS = ok({ op: "set_view", id: "A", labels: { z_min: "in" }, reason: r });

test("contextRefusal: each rule refuses with its words, category and lives_in", () => {
  assert.deepEqual(M.contextRefusal(DETAIL, PANEL), { reason: "add_view: a panel has no hinge sheet; a detail view is drawn only on a door's hinge sheet", category: "needs_code", lives_in: "drawset.py" });
  assert.deepEqual(M.contextRefusal(CUP, PANEL), { reason: "add_view: a panel has no cup to section; a cup section is drawn only on a door's hinge sheet", category: "needs_code", lives_in: "drawset.py" });
  assert.deepEqual(M.contextRefusal(HINGE, PANEL), { reason: "add_sheet: a hinge_sheet is a door sheet; a panel is drawn on overview and face sheets", category: "needs_code", lives_in: "drawset.py" });
  for (const kind of M.DOOR_SHEET_KINDS) assert.ok(M.contextRefusal({ op: "add_sheet", kind }, PANEL), kind);
  assert.deepEqual(M.contextRefusal(NAME, RULED), { reason: "name_edge: under the type's rules an edge is named by its word (front, rear, bottom, top); the name would not print", category: "scope", lives_in: "portal" });
  assert.deepEqual(M.contextRefusal(SEC_LABELS, RULED), { reason: "add_view: under the type's rules a section's faces are named by their edge words; labels would not print", category: "scope", lives_in: "portal" });
  assert.deepEqual(M.contextRefusal(SET_LABELS, RULED), { reason: "set_view: under the type's rules a section's faces are named by their edge words; labels would not print", category: "scope", lives_in: "portal" });
  assert.deepEqual(M.contextRefusal(A_LABELS, PANEL), { reason: "set_view: an edge view prints no face labels; labels apply to sections", category: "house_style", lives_in: "house_rule" });
});

test("contextRefusal: rule 4a refuses set_view scale on a panel's edge view; a stored one is flagged, not dropped", () => {
  assert.deepEqual(M.contextRefusal(A_SCALE, PANEL), { reason: "set_view: an edge view is drawn at its sheet's scale; change the sheet's scale (set_sheet)", category: "house_style", lives_in: "house_rule" });
  assert.deepEqual(M.contextRefusal(A_SCALE, RULED), M.contextRefusal(A_SCALE, PANEL), "composed or not");
  assert.equal(M.contextRefusal(ok({ op: "set_view", id: "B-B", scale: 5, reason: r }), PANEL), null, "a section keeps its own scale");
  assert.equal(M.contextRefusal(A_SCALE, DOOR), null);
  assert.equal(M.contextRefusal(A_SCALE, NONE), null);
  // A patch stored before the rule keeps the knob: inertOp names the stored op,
  // inertInPatch names the key, and the snapshot is left as it is.
  assert.equal(M.inertOp(A_SCALE, PANEL), "an edge view is drawn at its sheet's scale; change the sheet's scale (set_sheet)");
  assert.equal(M.inertOp(A_SCALE, DOOR), null);
  const patch = M.applySpecOps(M.emptyPatch(null), [A_SCALE]).patch;
  assert.deepEqual(patch.views.set, { A: { scale: 5 } }, "applySpecOps, context-free, still writes it");
  const before = JSON.stringify(patch);
  assert.deepEqual(M.inertInPatch(patch, PANEL), [{ key: "views.set.A.scale", why: "an edge view is drawn at its sheet's scale; change the sheet's scale (set_sheet)" }]);
  assert.equal(JSON.stringify(patch), before, "nothing removed");
  assert.deepEqual(M.inertInPatch(patch, DOOR), []);
});

test("contextRefusal: a view-range knob on a panel's edge view is refused (edge_view reads none); on a section or a door it is admitted", () => {
  for (const k of ["x_shown", "y_max_shown", "y_min_shown"]) {
    const op = ok({ op: "set_view", id: "A", [k]: 30, reason: r });
    assert.deepEqual(M.contextRefusal(op, PANEL), { reason: "set_view: an edge view draws the whole edge; y_max_shown, y_min_shown and x_shown apply to sections", category: "house_style", lives_in: "house_rule" }, k);
    assert.equal(M.inertOp(op, PANEL), "an edge view draws the whole edge; y_max_shown, y_min_shown and x_shown apply to sections", k);
    assert.equal(M.contextRefusal(op, DOOR), null, `${k} on a door`);
    assert.equal(M.contextRefusal(op, NONE), null, `${k} unknown`);
    assert.equal(M.contextRefusal(ok({ op: "set_view", id: "B-B", [k]: 30, reason: r }), PANEL), null, `${k} on a section`);
  }
  const patch = M.emptyPatch(null);
  patch.views.set = { A: { x_shown: 30, y_max_shown: 100 }, "B-B": { y_min_shown: 10 } };
  assert.deepEqual(M.inertInPatch(patch, PANEL).map((x) => x.key), ["views.set.A.y_max_shown", "views.set.A.x_shown"]);
  assert.deepEqual(M.inertInPatch(patch, DOOR), []);
});

test("contextRefusal: the same ops are admitted on a door, and when composition or panel is unknown", () => {
  for (const op of [DETAIL, CUP, HINGE, A_SCALE, A_LABELS]) assert.equal(M.contextRefusal(op, DOOR), null, op.op);
  for (const op of [NAME, SEC_LABELS, SET_LABELS]) {
    assert.equal(M.contextRefusal(op, PANEL), null, `${op.op} composed false`);
    assert.equal(M.contextRefusal(op, NONE), null, `${op.op} composed null`);
  }
  for (const op of [DETAIL, CUP, HINGE, NAME, A_LABELS]) assert.equal(M.contextRefusal(op, NONE), null, `${op.op} unknown`);
  assert.equal(M.contextRefusal(DETAIL, null), null);
});

// ----------------------------------------------------------------- 4. inertInPatch / inertOp
test("inertInPatch: every key of the table, with the reason words", () => {
  const patch = M.emptyPatch(null);
  patch.views.add = [
    { kind: "detail", around: { D: 35 }, box: { x_from_datum: 52, y_half: 34 }, labels: { z_min: "x" } },
    { kind: "section", through: { D: 8 }, caption: "S" },
    { kind: "edge", edge: "y_min", scale: 5, labels: { z_min: "x" } },
    { kind: "cup_section", through: { D: 35 } },
  ];
  patch.views.set = { "B-B": { caption: "S" }, A: { scale: 2, labels: { z_min: "x" } } };
  patch.edge_names = { y_max: "Top" };
  patch.sheets.add = [{ kind: "overview" }, { kind: "hinge_sheet" }];
  const keys = (ctx) => M.inertInPatch(patch, ctx).map((x) => x.key);
  assert.deepEqual(keys(PANEL), [
    "views.add[0]", "views.add[1].caption", "views.add[2].scale", "views.add[2].labels", "views.add[3]",
    "views.set.B-B.caption", "views.set.A.scale", "views.set.A.labels", "sheets.add[1]",
  ]);
  const ruled = M.inertInPatch(patch, RULED);
  assert.ok(ruled.some((x) => x.key === "edge_names.y_max" && x.why === "under the type's rules an edge is named by its word (front, rear, bottom, top); the name would not print"));
  assert.equal(ruled.find((x) => x.key === "sheets.add[1]").why, "a hinge_sheet is a door sheet; on a panel it switches the type's rules off and a hinge sheet without a detail view fails");
  assert.equal(ruled.find((x) => x.key === "views.add[0]").why, "a panel has no hinge sheet; a detail view is drawn only on a door's hinge sheet");
  assert.equal(M.inertInPatch(patch, PANEL).find((x) => x.key === "views.add[2].labels").why, "an edge view prints no face labels; labels apply to sections");
  assert.equal(M.inertInPatch(patch, PANEL).find((x) => x.key === "views.add[0]").why, "a panel has no hinge sheet; a detail view is drawn only on a door's hinge sheet");
  assert.equal(M.inertInPatch(patch, DOOR).find((x) => x.key === "views.add[0].labels").why, "a detail view prints no face labels; labels apply to sections");
  // A door: only the context-free keys.
  assert.deepEqual(keys(DOOR), ["views.add[0].labels", "views.add[1].caption", "views.add[2].scale", "views.add[2].labels", "views.set.B-B.caption"]);
  assert.deepEqual(M.inertInPatch(null, PANEL), []);
});

test("inertOp: a stored op judged now — the step-2 validator words first, else the context; reasons carry no op prefix", () => {
  assert.equal(M.inertOp({ op: "add_view", kind: "section", through: { D: 8 }, caption: "S", reason: r }, DOOR), "a section view prints its own caption (SECTION and its scale); caption applies to edge and detail views");
  assert.equal(M.inertOp({ op: "set_view", id: "C-C", caption: "S", reason: r }, NONE), "C-C is a section; a section prints its own caption (SECTION C-C and its scale); caption applies to edge and detail views");
  assert.equal(M.inertOp(DETAIL, PANEL), "a panel has no hinge sheet; a detail view is drawn only on a door's hinge sheet");
  assert.equal(M.inertOp(NAME, RULED), "under the type's rules an edge is named by its word (front, rear, bottom, top); the name would not print");
  assert.equal(M.inertOp(NAME, PANEL), null);
  // A carry or promote row's op with keys the vocabulary does not know is not judged inert for that.
  assert.equal(M.inertOp({ op: "set_tolerance", kind: "general", tol: "ISO 2768-f", reason: r, promoted_to: 4 }, PANEL), null);
  assert.equal(M.inertOp(null, PANEL), null);
});

test("the production guard: Side Panel Left- and Right-like ops are not inert and not refused (panel, not composed)", () => {
  const at = { type: "hole", axis: "Z", D: 5, pos: [37, 58.5] };
  const left = [
    { op: "override_dimension", at, kind: "depth", tol: "+0.5 -0", reason: r },
    { op: "override_dimension", at, kind: "pos_y", from: "max", reason: r },
    { op: "remove_override", at, kind: "depth", reason: r },
    { op: "set_tolerance", kind: "general", tol: "ISO 2768-f", reason: r },
    { op: "remove_tolerance", kind: "general", reason: r },
  ];
  const right = [
    { op: "set_sheet_plan", face_order: "bottom_up", reason: r },
    { op: "set_tolerance", kind: "hole_position", tol: "±0.1", reason: r },
    { op: "add_pair", D: 12, cc: 448, reason: r },
  ];
  for (const raw of [...left, ...right]) {
    const op = ok(raw);
    assert.equal(M.contextRefusal(op, PANEL), null, raw.op);
    assert.equal(M.inertOp(op, PANEL), null, raw.op);
  }
  const lp = M.applySpecOps(null, left).patch, rp = M.applySpecOps(null, right).patch;
  assert.deepEqual(M.inertInPatch(lp, PANEL), []);
  assert.deepEqual(M.inertInPatch(rp, PANEL), []);
});

test("R2: a stored snapshot keeps an op the validator now refuses; only the new op is validated", () => {
  const stored = M.emptyPatch({ name: "flat_panel", version: 3 });
  stored.views.add = [{ kind: "section", through: { D: 8, axis: "Y" }, caption: "SECTION B-B" }];
  stored.views.set = { A: { scale: 5 } };
  const { patch, rejected } = M.applySpecOps(stored, [{ op: "set_tolerance", kind: "outline", tol: "+0 -0.3", reason: r }]);
  assert.deepEqual(rejected, []);
  assert.deepEqual(patch.views.add, stored.views.add, "the stored caption rides on");
  assert.deepEqual(patch.views.set, { A: { scale: 5 } });
});

// ----------------------------------------------------------------- portal-api against the in-memory database
const skip = Sim.canRunTs ? false : "this node cannot import .ts (type stripping)";
test("applyDrawingSpecOps refuses a detail and an edge view's scale on a panel by the drawing's context; getDrawingSpec reports honesty and per-row inert, and an old patch holding the scale stays", { skip }, async () => {
  const USER = { role: "rushroom", uid: "u1", email: "mq@rushroom.se", org: Sim.ORG };
  const { db, T, files } = Sim.makeDb();
  const call = await loadPortalApi(db, USER);
  const ids = await Sim.seedDrawing(db, files, { spec: "tpl" });
  const only = await call("applyDrawingSpecOps", { drawing_id: ids.drawing, parent_seq: 0, ops: [DETAIL] });
  assert.equal(only.status, 400);
  assert.equal(only.error, "no operation was admitted");
  assert.deepEqual(only.rejected.map((x) => x.reason), ["add_view: a panel has no hinge sheet; a detail view is drawn only on a door's hinge sheet"]);
  const edge = await call("applyDrawingSpecOps", { drawing_id: ids.drawing, parent_seq: 0, ops: [A_SCALE] });
  assert.deepEqual([edge.status, edge.rejected.map((x) => x.reason)], [400, ["set_view: an edge view is drawn at its sheet's scale; change the sheet's scale (set_sheet)"]], "rule 4a");
  const mixed = await call("applyDrawingSpecOps", { drawing_id: ids.drawing, parent_seq: 0, ops: [{ op: "set_tolerance", kind: "outline", tol: "+0 -0.3", reason: r }, DETAIL, A_SCALE] });
  assert.equal(mixed.status, 200, mixed.error);
  assert.equal(mixed.rejected.length, 2);
  const first = T("drawing_spec_patches").find((p) => p.id === mixed.patch_id);
  assert.deepEqual(first.operations.map((o) => o.op), ["set_tolerance"], "the stored ops are the admitted ones");
  assert.equal(first.patch.views?.set?.A, undefined);
  // A patch stored before rule 4a holds the edge view's scale: it is kept as it is and flagged.
  const oldPatch = M.applySpecOps(first.patch, [A_SCALE]).patch;
  T("drawing_spec_patches").push({ ...first, id: "OLD", seq: first.seq + 1, parent_id: first.id, patch: oldPatch, operations: [A_SCALE], created_at: new Date(Date.now() + 1000).toISOString() });
  const spec = await call("getDrawingSpec", { drawing_id: ids.drawing });
  assert.equal(spec.status, 200, spec.error);
  const row = (seq) => spec.history.find((h) => h.seq === seq);
  assert.deepEqual([row(first.seq).operations.map((o) => o.op), row(first.seq + 1).operations.map((o) => o.op)], [["set_tolerance"], ["set_view"]], "the old op is not dropped");
  assert.deepEqual(row(first.seq + 1).inert, [{ index: 0, why: "an edge view is drawn at its sheet's scale; change the sheet's scale (set_sheet)" }]);
  assert.equal(row(first.seq).inert, undefined, "nothing inert on the new row");
  assert.deepEqual(T("drawing_spec_patches").find((p) => p.id === "OLD").patch.views.set, { A: { scale: 5 } }, "nothing rewritten");
  // The issue's render is on the head's version and wrote no layout: not composed, by the render's own fact.
  assert.deepEqual([spec.honesty.panel, spec.honesty.composed, spec.honesty.composed_from], [true, false, "render"]);
  assert.deepEqual(spec.honesty.inert.map((x) => x.key), ["views.set.A.scale"]);
});

test("promoteDrawingSpecOps refuses a kept (drawing-level) op by the drawing's context, as applyDrawingSpecOps does; the carry row stores only the admitted ones", { skip }, async () => {
  const USER = { role: "rushroom", uid: "u1", email: "mq@rushroom.se", org: Sim.ORG };
  const { db, files } = Sim.makeDb();
  const call = await loadPortalApi(db, USER);
  const ids = await Sim.seedDrawing(db, files, { spec: "tpl" });
  const TOL = { op: "set_tolerance", kind: "general", tol: "ISO 2768-f", reason: r };
  const pr = await call("promoteDrawingSpecOps", { drawing_id: ids.drawing, parent_seq: 0, ops: [TOL, DETAIL, A_SCALE, B_SCALE], note: "x" });
  assert.equal(pr.status, 200, pr.error);
  assert.deepEqual(pr.rejected.map((x) => x.reason), ["add_view: a panel has no hinge sheet; a detail view is drawn only on a door's hinge sheet", "set_view: an edge view is drawn at its sheet's scale; change the sheet's scale (set_sheet)"]);
  assert.deepEqual(pr.kept.map((o) => o.op), ["set_view"]);
  assert.deepEqual(pr.patch.views.add, [], "the refused detail is not in the carry row's patch");
  assert.deepEqual(pr.patch.views.set, { "B-B": { scale: 5 } }, "the refused edge scale is not in it; the section's is");
  const spec = await call("getDrawingSpec", { drawing_id: ids.drawing });
  assert.equal(spec.status, 200, spec.error);
  assert.deepEqual(spec.history[0].operations.map((o) => o.op), ["set_tolerance", "set_view"], "the stored ops are the promoted and the admitted kept ones");
  // Only refusals: the template op still promotes, nothing drawing-level is written.
  const only = await call("promoteDrawingSpecOps", { drawing_id: ids.drawing, parent_seq: spec.history[0].seq, ops: [{ op: "set_tolerance", kind: "outline", tol: "+0 -0.3", reason: r }, CUP], note: "y" });
  assert.equal(only.status, 200, only.error);
  assert.deepEqual(only.kept, []);
  assert.equal(only.rejected.length, 1);
});

// ----------------------------------------------------------------- 5. static: the call sites
const ai = read("supabase/functions/portal-ai/handlers/drawing-spec.ts");
const api = read("supabase/functions/portal-api/index.ts");
const aiIndex = read("supabase/functions/portal-ai/index.ts");
const app = read("assets/app.js");
const block = (src, name) => { const at = src.indexOf(`if (action === "${name}") {`); assert.ok(at > 0, name); return src.slice(at, src.indexOf("\n  if (action === ", at + 10)); };

test("static: shapeAnswer refuses by context after the set_sheet_plan check; the ctx is built once from the version, its Base, the head and the job", () => {
  const shape = ai.slice(ai.indexOf("function shapeAnswer("), ai.indexOf("// The action"));
  const plan = shape.indexOf('op.op === "set_sheet_plan" && version.kind !== "template"');
  const cr = shape.indexOf("contextRefusal(op, viewCtx)");
  assert.ok(plan > 0 && cr > plan, "contextRefusal comes after the set_sheet_plan check");
  assert.match(ai, /const viewCtx = viewContext\(\{ version, baseBody: baseRow\?\.body \?\? null, patch: head\?\.patch \?\? null, job \}\);/);
  assert.match(ai, /scope, version, ctx: viewCtx, dims,/);
});

test("static: applyDrawingSpecOps refuses by context before applySpecOps and stores only the admitted ops; getDrawingSpec answers honesty and history inert", () => {
  const apply = block(api, "applyDrawingSpecOps");
  const cr = apply.indexOf("contextRefusal(op, viewCtx)");
  assert.ok(cr > 0 && cr < apply.indexOf("applySpecOps(basePatch"), "contextRefusal before applySpecOps(basePatch");
  assert.match(apply, /const applied = applySpecOps\(basePatch, admittedOps\);/);
  assert.match(apply, /operations: admittedOps, origin, turn_id,/);
  const get = block(api, "getDrawingSpec");
  assert.match(get, /honesty,\n/);
  assert.match(get, /inert: inertInPatch\(head\?\.patch \?\? null, viewCtx\)/);
  assert.match(get, /\.\.\.\(inert\.length \? \{ inert \} : \{\}\)/);
});

test("static: the page skips name_edge in a revert on a composed drawing, filters refused ops from History, paints does nothing", () => {
  assert.match(app, /function drRevertHere\(r, honesty\) \{\n\s+if \(!r \|\| !Array\.isArray\(r\.ops\) \|\| !honesty\) return r;\n\s+if \(honesty\.composed === true\) return \{ \.\.\.r, ops: r\.ops\.filter\(\(o\) => o\.op !== "name_edge"\) \};/);
  assert.match(app, /drRevertHere\(drRevertOps\(headPatch\(\), to\), state\.honesty\)/);
  const post = app.slice(app.indexOf("async function postOps("), app.indexOf("// ---- Render: the iterate job"));
  assert.match(post, /const refusedKeys = new Set\(rejected\.map/);
  assert.match(post, /valid\.filter\(\(o\) => !refusedKeys\.has\(core\.canonicalJson\(o\)\)\)/);
  assert.match(app, /" · does nothing"/);
  assert.match(app, /`Does nothing here: \$\{inert\.length\}`/);
  assert.match(app, /honesty: spec\?\.honesty \|\| null,/);
});

test("static: extractDrawingMeta's keys are the three the page reads, on META_MODEL", () => {
  const meta = aiIndex.slice(aiIndex.indexOf('action === "extractDrawingMeta"'), aiIndex.indexOf('action === "extractDrawingMeta"') + 6000);
  assert.match(meta, /const KEYS = \["title", "supplier_drawing_number", "supplier_revision"\];/);
  assert.match(meta, /model: META_MODEL/);
  assert.doesNotMatch(meta, /general_tolerance/);
});

// ----------------------------------------------------------------- 6. the card
test("the vocabulary card names what each view kind takes and where detail and cup_section are drawn", () => {
  assert.match(ai, /VIEW_KIND_ARGS/);
  assert.match(ai, /What each view kind takes: \$\{takes\}/);
  assert.match(ai, /detail and cup_section are drawn only on a door's hinge sheet\./);
  assert.match(ai, /\(drawn at its sheet's scale\)/);
});

// ----------------------------------------------------------------- item 7: the mark
test("the Base datums mark: one sentence above buildCatchInput's copy", () => {
  const rj = read("supabase/functions/_shared/render-job-core.mjs");
  assert.ok(rj.includes("// Base datums: x and y are the as-modelled answer of the front and bottom edge tests; inside_face is read only by an as_modelled inside test; without rules or stated edges the derivation decides all three (only y_from_top_within is read)."));
});

test("static: promoteDrawingSpecOps runs contextRefusal on pro.kept before applySpecOps and stores only the admitted kept ops", () => {
  const promo = block(api, "promoteDrawingSpecOps");
  const cr = promo.indexOf("contextRefusal(op, promoCtx)");
  assert.ok(cr > 0 && cr < promo.indexOf("applySpecOps(stripped"), "contextRefusal before applySpecOps(stripped");
  assert.ok(cr < promo.indexOf('tdb("drawing_spec_versions").insert'), "refused before any version row is written");
  assert.match(promo, /applySpecOps\(stripped, kept\)/);
  assert.doesNotMatch(promo, /applySpecOps\(stripped, pro\.kept\)/);
});

test("docs: item 5 (fit on orient) ships in the one engine patch (owner decision 2026-11-30); rule 4a refused; seven cases, 77 in all", () => {
  const dc = read("docs/DRAWING_CONTROLS.md"), dd = read("docs/DYNAMIC_DRAWINGS.md"), rm = read("docs/ROADMAP.md");
  for (const [name, doc] of [["DRAWING_CONTROLS", dc], ["DYNAMIC_DRAWINGS", dd], ["ROADMAP", rm]]) {
    assert.match(doc, /engine-step2-final\.patch/, name);
    assert.doesNotMatch(doc, /engine-step2-item5\.patch|engine-step2\.patch/, name);
    assert.doesNotMatch(doc, /rule 4a held|flagged "does nothing", not refused|flagged, not refused/, name);
  }
  assert.match(dc, /five patch files, one type body and seven new proof cases/);
  assert.match(dc, /`template_top_stub_bands_caption`\): 77 cases in all after it\. The seventh keeps the layout guard's caption branch proven/);
  assert.match(dc, /77 cases in all after it/);
  assert.doesNotMatch(dc, /\b76 cases\b/);
  assert.match(dc, /\*Item 5, fit on orient:\* engine only\. \*\*Built, in the one engine patch\*\*/);
  assert.match(dc, /\*Owner decisions \(2026-11-30\):\*/);
  assert.match(dc, /set_view: an edge view is drawn at its sheet's scale; change the sheet's scale \(set_sheet\)", category `house_style`, lives in `house_rule`/);
  assert.match(dc, /\*\*1\. Build phase 8 \(effectivity and Rebase\); phase 6 is already live — live since v487\/v488\.\*\*/);
  assert.match(dd, /no own scale \(refused, v490, rule 4a/);
  assert.doesNotMatch(dd, /held item 5/);
  assert.match(rm, /expect 77 cases, 0 failed; 15 catch, 11 style, 39 plan proofs, 0 failed/);
  assert.match(rm, /run_plan\.py:1054-1057/);
  assert.doesNotMatch(rm, /refusals carry category `scope`/);
});

test("docs: DRAWING_CONTROLS's honesty-pass line anchors land on the code they name", () => {
  const dc = read("docs/DRAWING_CONTROLS.md");
  const core = read("supabase/functions/_shared/drawing-spec-core.mjs").split("\n");
  const api = read("supabase/functions/portal-api/index.ts").split("\n");
  const ds = read("supabase/functions/portal-ai/handlers/drawing-spec.ts").split("\n");
  const at = (lines, n) => lines[n - 1] ?? "";
  const cite = (re, what) => { const m = dc.match(re); assert.ok(m, `cite not found: ${what}`); return m.slice(1).map(Number); };
  // [doc pattern capturing the cited line(s), file, what each cited line must hold]
  const checks = [
    [/`viewContext` \(`:(\d+)`\)/, core, [/function viewContext\(/]],
    [/`contextRefusal` \(`:(\d+)`\) refuses/, core, [/function contextRefusal\(/]],
    [/rule 1a on a panel \(core `:(\d+)`, words `HONESTY_WORDS\.detail` `:(\d+)`\); a stored one is flagged \(`inertInPatch` `:(\d+)`\)/, core,
      [/op\.kind === "detail".*HONESTY_WORDS\.detail/, /^\s*detail: "a panel has no hinge sheet/, /function inertInPatch\(/]],
    [/rule 1b \(core `:(\d+)`\)/, core, [/op\.kind === "cup_section".*HONESTY_WORDS\.cup_section/]],
    [/`set_view` caption on an `L-L` id \(core `:(\d+)-(\d+)`\)/, core, [/case "set_view":/, /out\.caption !== undefined && SECTION_ID/]],
    [/\(rule 3b, core `:(\d+)`, `:(\d+)`\)/, core, [/add_view.*labels_composed/, /set_view.*labels_composed/]],
    [/`add_view edge scale` `Refused \(v490\)` \(core `:(\d+)`\)/, core, [/k === "scale" && kind === "edge".*edge_scale/]],
    [/`contextRefusal`, core `:(\d+)`\)/, core, [/op\.scale !== undefined.*HONESTY_WORDS\.edge_scale/]],
    [/\(core `:181`, `:(\d+)-(\d+)`\)/, core, [/^function addViewArgWhy\(/, /edge_scale/]],
    [/`VIEW_KIND_ARGS`, core `:(\d+)`\)/, core, [/VIEW_KIND_ARGS = /]],
    [/\(`index\.ts:(\d+)`, `:(\d+)`\)/, api, [/const viewCtx = viewContext\(\{ version: headVersion/, /\.\.\.\(inert\.length \? \{ inert \}/]],
    [/before `applySpecOps` \(`index\.ts:(\d+)`\)/, api, [/contextRefusal\(op, viewCtx\)/]],
    [/after the `set_sheet_plan` check \(`drawing-spec\.ts:(\d+)`, the call at `:(\d+)`\)/, ds, [/op\.op === "set_sheet_plan"/, /contextRefusal\(op, viewCtx\)/]],
  ];
  for (const [re, lines, wants] of checks) {
    const ns = cite(re, re.source);
    assert.equal(ns.length, wants.length, re.source);
    ns.forEach((n, i) => assert.match(at(lines, n), wants[i], `${re.source} → line ${n}: ${at(lines, n).trim()}`));
  }
});
