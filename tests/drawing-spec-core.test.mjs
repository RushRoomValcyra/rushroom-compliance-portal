// The drawing spec patch's pure rules (docs/DYNAMIC_DRAWINGS.md §3.3, §4.4) — no
// credentials, no network. One module for portal-api, portal-ai, the browser
// and these tests, so the vocabulary and the validator cannot drift apart.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import * as M from "../supabase/functions/_shared/drawing-spec-core.mjs";

const plain = (v) => JSON.parse(JSON.stringify(v));
const r = "";                                                     // an empty reason is admitted
const HOLE = { type: "hole", axis: "Z", D: 5, pos: [37, 58.5] };
const GROOVE = { type: "groove", axis: "X", offset: 12 };
const POCKET = { type: "pocket", at: [100, 40] };

// ----------------------------------------------------------------- parseTolerance
test("parseTolerance: the house forms, canonical spelling", () => {
  assert.deepEqual(M.parseTolerance("±0.2"), { ok: true, form: "sym", text: "±0.2" });
  assert.deepEqual(M.parseTolerance("+/- 0.20"), { ok: true, form: "sym", text: "±0.2" });
  assert.deepEqual(M.parseTolerance("+0.3 -0"), { ok: true, form: "asym", text: "+0.3 -0" });
  assert.deepEqual(M.parseTolerance("+0.1 -0.1"), { ok: true, form: "asym", text: "+0.1 -0.1" });
  assert.deepEqual(M.parseTolerance("+0 -0.5"), { ok: true, form: "asym", text: "+0 -0.5" });
  assert.deepEqual(M.parseTolerance("0 -0.5"), { ok: true, form: "asym", text: "+0 -0.5" });
  assert.deepEqual(M.parseTolerance("+1 −0"), { ok: true, form: "asym", text: "+1 -0" }, "a typographic minus is read as minus");
});

test("parseTolerance: ISO 2768 only for the general tolerance", () => {
  assert.deepEqual(M.parseTolerance("ISO 2768-m", { general: true }), { ok: true, form: "iso", text: "ISO 2768-m" });
  assert.deepEqual(M.parseTolerance("iso 2768-F", { general: true }), { ok: true, form: "iso", text: "ISO 2768-f" });
  const no = M.parseTolerance("ISO 2768-m");
  assert.equal(no.ok, false);
  assert.match(no.reason, /general/);
  assert.equal(M.parseTolerance("ISO 2768-x", { general: true }).ok, false);
});

test("parseTolerance: a bare number is a value and is refused as such", () => {
  for (const bad of ["0.2", " 12 ", "-0.5", "0.2 mm", 0.2, 12]) {
    const p = M.parseTolerance(bad, { general: true });
    assert.equal(p.ok, false, `${JSON.stringify(bad)} accepted`);
    assert.match(p.reason, /bare number/);
  }
  assert.equal(M.parseTolerance("").ok, false);
  assert.equal(M.parseTolerance(null).ok, false);
  assert.equal(M.parseTolerance("+0.3").ok, false, "one-sided without the minus part");
  assert.equal(M.parseTolerance("+0.3 +0.1").ok, false);
});

// ----------------------------------------------------------------- validateOps
test("validateOps: unknown op, unknown key, portal facts, missing reason", () => {
  const v = M.validateOps([
    { op: "set_title", title: "X", reason: r },
    { op: "set_tolerance", kind: "hole_depth", tol: "+0.3 -0", colour: "red", reason: r },
    { op: "set_tolerance", kind: "hole_depth", tol: "+0.3 -0", issue: "C", reason: r },
    { op: "set_tolerance", kind: "hole_depth", tol: "+0.3 -0" },
    { op: "set_tolerance", kind: "hole_depth", tol: "+0.3 -0", reason: "x".repeat(161) },
    "not an op",
  ]);
  assert.equal(v.ok.length, 0);
  assert.equal(v.rejected.length, 6);
  assert.match(v.rejected[0].reason, /unknown op "set_title"/);
  assert.match(v.rejected[1].reason, /unknown key colour/);
  assert.match(v.rejected[2].reason, /issue is a portal fact/);
  assert.match(v.rejected[3].reason, /reason/);
  assert.match(v.rejected[4].reason, /160/);
  assert.match(v.rejected[5].reason, /object/);
});

test("validateOps: no printed value in a tolerance or a name", () => {
  const v = M.validateOps([
    { op: "set_tolerance", kind: "hole_depth", tol: 0.3, reason: r },
    { op: "set_tolerance", kind: "hole_depth", tol: "0.3", reason: r },
    { op: "set_tolerance", kind: "hole_depth", tol: "ISO 2768-m", reason: r },
    { op: "override_dimension", at: HOLE, kind: "dia", name: "35", reason: r },
    { op: "override_dimension", at: HOLE, kind: "dia", name: 35, reason: r },
    { op: "name_edge", edge: "y_max", name: "600", reason: r },
    { op: "set_hole_rule", D: 8, axis: "Z", depth_tol: "13", reason: r },
  ]);
  assert.equal(v.ok.length, 0);
  for (const x of v.rejected) assert.match(x.reason, /bare number|general/, x.reason);
});

test("validateOps: scales, override kinds, name only with dia, required args", () => {
  const v = M.validateOps([
    { op: "set_view", id: "A", scale: 3, reason: r },
    { op: "set_sheet", sheet: 2, scale: 2.5, reason: r },
    { op: "override_dimension", at: HOLE, kind: "pos_x", tol: "±0.1", reason: r },
    { op: "override_dimension", at: HOLE, kind: "depth", name: "hinge cup", tol: "+0.5 -0", reason: r },
    { op: "override_dimension", at: HOLE, kind: "depth", reason: r },
    { op: "override_dimension", at: HOLE, kind: "groove_width", tol: "±0.1", reason: r },
    { op: "override_dimension", at: { type: "hole", axis: "Z", D: 5 }, kind: "dia", name: "x", reason: r },
    { op: "override_dimension", at: { type: "hole", axis: "Z", D: 5, pos: [1, 2], id: "H12" }, kind: "dia", name: "x", reason: r },
    { op: "add_view", kind: "section", through: { D: 8, axis: "Y" }, normal: "y", reason: r },
    { op: "add_view", kind: "edge", reason: r },
    { op: "set_tolerance", kind: "hole_depth", reason: r },
    { op: "add_ctq", a: { D: 8, column: "rearmost" }, b: { D: 5, column: "middle" }, within: 60, label: "CTQ", reason: r },
  ]);
  assert.equal(v.ok.length, 0, JSON.stringify(v.ok));
  const reasons = v.rejected.map((x) => x.reason);
  assert.match(reasons[0], /scale must be one of 1, 2, 5, 10, 20/);
  assert.match(reasons[1], /scale/);
  // A hole's position TOLERANCE is kind pos (DRAWING_CONTROLS §5 step 8, superseding §9 decision 3); pos_x is a datum kind and takes no tol.
  assert.match(reasons[2], /^override_dimension: kind pos_x takes no tol; a hole's position tolerance is kind pos; it applies to every position row of that hole$/);
  assert.match(reasons[3], /name only with kind dia/);
  assert.match(reasons[4], /give tol or name/);
  assert.match(reasons[5], /groove address/);
  assert.match(reasons[6], /at\.pos/);
  assert.match(reasons[7], /unknown key at\.id/);
  assert.match(reasons[8], /normal must be one of x/);
  assert.match(reasons[9], /edge view needs edge/);
  assert.match(reasons[10], /tol is required/);
  assert.match(reasons[11], /column/);
});

test("validateOps: admitted ops come back normalised (canonical tol, upper-case hole axis)", () => {
  const v = M.validateOps([
    { op: "override_dimension", at: { type: "hole", axis: "z", D: 5, pos: [37, 58.5] }, kind: "depth", tol: "+0.50 -0", reason: "hinge cup seats on the floor" },
    { op: "set_tolerance", kind: "general", tol: "iso 2768-f", reason: r },
    { op: "set_hole_rule", D: 8, axis: "z", name: "dowel", only_at: [[37, 58.5]], reason: r },
    { op: "set_view", id: "A", scale: 5, reason: r },
    { op: "add_sheet", kind: "face", y_range: [0, 600], scale: 2, orient: "landscape", reason: r },
    { op: "set_edge_band", edge: "y_max", text: null, reason: r },
  ]);
  assert.equal(v.rejected.length, 0, JSON.stringify(v.rejected));
  assert.equal(v.ok[0].tol, "+0.5 -0");
  assert.equal(v.ok[0].at.axis, "Z");
  assert.equal(v.ok[1].tol, "ISO 2768-f");
  assert.equal(v.ok[2].axis, "Z");
  assert.equal(v.ok[5].text, null);
});

// ----------------------------------------------------------------- applySpecOps
test("applySpecOps: never mutates its input; v:1 and base kept", () => {
  const base = { name: "flat_panel", version: 2 };
  const input = M.emptyPatch(base);
  input.tolerances.hole_depth = "+0.3 -0";
  const frozen = plain(input);
  const { patch, rejected } = M.applySpecOps(input, [
    { op: "set_tolerance", kind: "hole_depth", tol: "+0.5 -0", reason: r },
    { op: "override_dimension", at: HOLE, kind: "dia", name: "hinge cup", reason: r },
  ]);
  assert.deepEqual(plain(input), frozen, "input changed");
  assert.equal(rejected.length, 0);
  assert.equal(patch.v, 1);
  assert.deepEqual(patch.base, base);
  assert.notEqual(patch, input);
  assert.equal(patch.tolerances.hole_depth, "+0.5 -0");
  assert.equal(patch.overrides.length, 1);
});

test("applySpecOps: from null/undefined starts an empty schema-1 snapshot", () => {
  const { patch } = M.applySpecOps(null, []);
  assert.deepEqual(plain(patch), plain(M.emptyPatch(null)));
  assert.deepEqual(Object.keys(patch).sort(), ["base", "ctq", "datums", "edge_band", "edge_names", "features", "overrides", "pairs", "plan", "sheets", "tolerances", "v", "views"]);
});

test("applySpecOps: override_dimension upserts by (at, kind); remove_override removes it", () => {
  let p = M.applySpecOps(null, [
    { op: "override_dimension", at: HOLE, kind: "depth", tol: "+0.5 -0", reason: r },
    { op: "override_dimension", at: { ...HOLE, axis: "z", pos: [37.004, 58.5] }, kind: "depth", tol: "+0.8 -0", reason: "same hole within 0.01" },
    { op: "override_dimension", at: HOLE, kind: "dia", name: "hinge cup", reason: r },
    { op: "override_dimension", at: { ...HOLE, pos: [37, 90] }, kind: "depth", tol: "+0.5 -0", reason: "another hole" },
    { op: "override_dimension", at: GROOVE, kind: "groove_width", tol: "±0.1", reason: r },
    { op: "override_dimension", at: POCKET, kind: "pocket_depth", tol: "+0.2 -0", reason: r },
  ]).patch;
  assert.equal(p.overrides.length, 5);
  assert.deepEqual(p.overrides[0], { at: HOLE, kind: "depth", tol: "+0.8 -0" });
  assert.deepEqual(p.overrides[1], { at: HOLE, kind: "dia", name: "hinge cup" });
  const rm = M.applySpecOps(p, [
    { op: "remove_override", at: HOLE, kind: "depth", reason: r },
    { op: "remove_override", at: { ...HOLE, pos: [1, 1] }, kind: "depth", reason: r },
  ]);
  assert.equal(rm.patch.overrides.length, 4);
  assert.equal(rm.patch.overrides.some((o) => o.kind === "depth" && M.atEquals(o.at, HOLE)), false);
  assert.equal(rm.rejected.length, 1);
  assert.match(rm.rejected[0].reason, /no depth override/);
  assert.equal(p.overrides.length, 5, "the previous snapshot is untouched");
});

test("applySpecOps: set_tolerance, datums and edge ops land on their keys", () => {
  const { patch, rejected } = M.applySpecOps(null, [
    { op: "set_tolerance", kind: "hole_depth", tol: "+0.3 -0", reason: r },
    { op: "set_tolerance", kind: "general", tol: "ISO 2768-f", reason: r },
    { op: "set_inside_face", side: "min", reason: r },
    { op: "set_datum", axis: "y", side: "max", reason: r },
    { op: "set_from_top_rule", within: 60, reason: r },
    { op: "name_edge", edge: "y_max", name: "Top", reason: r },
    { op: "set_edge_band", edge: "y_max", text: "2 mm ABS", reason: r },
    { op: "set_edge_band", edge: "x_min", text: null, reason: r },
  ]);
  assert.equal(rejected.length, 0, JSON.stringify(rejected));
  assert.deepEqual(patch.tolerances, { hole_depth: "+0.3 -0", general: "ISO 2768-f" });
  assert.deepEqual(patch.datums, { inside_face: "min", y: "max", y_from_top_within: 60 });
  assert.deepEqual(patch.edge_names, { y_max: "Top" });
  assert.deepEqual(patch.edge_band, { y_max: "2 mm ABS", x_min: null });
});

test("applySpecOps: set_hole_rule upserts by (D, axis, only_at); remove_hole_rule removes that row only", () => {
  const { patch, rejected } = M.applySpecOps(null, [
    { op: "set_hole_rule", D: 8, axis: "Z", name: "dowel", reason: r },
    { op: "set_hole_rule", D: 8, axis: "Z", depth_tol: "+0.5 -0", reason: "merges into the class row" },
    { op: "set_hole_rule", D: 8, axis: "Z", only_at: [[11, 16]], dia_tol: "+0.05 -0", reason: "a different row: position-specific" },
    { op: "set_hole_rule", D: 8, axis: "Y", name: "edge bore", reason: "a different row: other axis" },
  ]);
  assert.equal(rejected.length, 0, JSON.stringify(rejected));
  assert.equal(patch.features.length, 3);
  assert.deepEqual(patch.features[0], { D: 8, axis: "Z", name: "dowel", depth_tol: "+0.5 -0" });
  assert.deepEqual(patch.features[1], { D: 8, axis: "Z", only_at: [[11, 16]], dia_tol: "+0.05 -0" });
  const rm = M.applySpecOps(patch, [
    { op: "remove_hole_rule", D: 8, axis: "Z", reason: r },
    { op: "remove_hole_rule", D: 12, axis: "Z", reason: r },
  ]);
  assert.equal(rm.patch.features.length, 2);
  assert.equal(rm.patch.features.some((f) => f.name === "dowel"), false);
  assert.ok(rm.patch.features.some((f) => f.only_at), "the only_at row survives");
  assert.equal(rm.rejected.length, 1);
});

test("applySpecOps: pairs and ctq add/remove", () => {
  const { patch, rejected } = M.applySpecOps(null, [
    { op: "add_pair", D: 5, cc: 32, reason: r },
    { op: "add_pair", D: 5, cc: 32, reason: "twice is once" },
    { op: "add_pair", D: 10, cc: 52, about: { D: 35 }, reason: r },
    { op: "add_ctq", a: { D: 8, column: "rearmost" }, b: { D: 5, column: "rearmost" }, within: 60, label: "CTQ", reason: r },
    { op: "add_ctq", a: { D: 5, column: "rearmost" }, b: { D: 5, column: "frontmost" }, within: 0.3, label: "hinge line", reason: r },
  ]);
  assert.equal(rejected.length, 0, JSON.stringify(rejected));
  assert.deepEqual(patch.pairs, [{ D: 5, cc: 32 }, { D: 10, cc: 52, about: { D: 35 } }]);
  assert.equal(patch.ctq.length, 2);
  const rm = M.applySpecOps(patch, [
    { op: "remove_pair", D: 5, cc: 32, reason: r },
    { op: "remove_ctq", label: "CTQ", reason: r },
    { op: "remove_ctq", label: "nope", reason: r },
  ]);
  assert.deepEqual(rm.patch.pairs, [{ D: 10, cc: 52, about: { D: 35 } }]);
  assert.deepEqual(rm.patch.ctq.map((c) => c.label), ["hinge line"]);
  assert.equal(rm.rejected.length, 1);
});

test("applySpecOps: views set/add/remove", () => {
  const { patch, rejected } = M.applySpecOps(null, [
    { op: "set_view", id: "A", scale: 5, reason: r },
    { op: "set_view", id: "A", caption: "VIEW A 1:5", reason: "merges" },
    { op: "add_view", kind: "section", through: { D: 8, axis: "y", open_at: "min" }, normal: "x", scale: 2, reason: r },
    { op: "add_view", kind: "groove_section", groove: 0, scale: 2, x_shown: 30, reason: r },
    { op: "add_view", kind: "detail", around: { D: 35, index: 0 }, box: { x_from_datum: 52, y_half: 34 }, scale: 1, reason: r },
    { op: "set_view", id: "B-B", scale: 1, reason: r },
    { op: "remove_view", id: "B-B", reason: "removing also drops its set entry" },
    { op: "remove_view", id: "B-B", reason: "twice is once" },
  ]);
  assert.equal(rejected.length, 0, JSON.stringify(rejected));
  assert.deepEqual(patch.views.set, { A: { scale: 5, caption: "VIEW A 1:5" } });
  assert.equal(patch.views.add.length, 3);
  assert.deepEqual(patch.views.add[0], { kind: "section", through: { D: 8, axis: "Y", open_at: "min" }, normal: "x", scale: 2 });
  assert.deepEqual(patch.views.remove, ["B-B"]);
  const back = M.applySpecOps(patch, [{ op: "set_view", id: "B-B", scale: 2, reason: "setting it again un-removes it" }]).patch;
  assert.deepEqual(back.views.remove, []);
  assert.deepEqual(back.views.set["B-B"], { scale: 2 });
});

test("applySpecOps: sheets set/add/remove", () => {
  const { patch, rejected } = M.applySpecOps(null, [
    { op: "set_sheet", sheet: 2, scale: 2, y_range: [0, 600], reason: r },
    { op: "set_sheet", sheet: 2, orient: "landscape", reason: "merges" },
    { op: "add_sheet", kind: "face", y_range: [600, 1200], scale: 5, reason: r },
    { op: "add_sheet", kind: "part_sheet", part: 1, reason: r },
    { op: "set_sheet", sheet: 3, scale: 10, reason: r },
    { op: "remove_sheet", sheet: 3, reason: r },
    { op: "remove_sheet", sheet: 3, reason: r },
    { op: "add_sheet", kind: "face", reason: "no y_range" },
    { op: "add_sheet", kind: "part_sheet", reason: "no part" },
  ]);
  assert.equal(rejected.length, 2);
  assert.deepEqual(patch.sheets.set, { "2": { scale: 2, y_range: [0, 600], orient: "landscape" } });
  assert.deepEqual(patch.sheets.add, [{ kind: "face", y_range: [600, 1200], scale: 5 }, { kind: "part_sheet", part: 1 }]);
  assert.deepEqual(patch.sheets.remove, [3]);
});

test("applySpecOps: a rejected op is reported and the admitted ones still apply", () => {
  const { patch, rejected } = M.applySpecOps(null, [
    { op: "set_tolerance", kind: "hole_depth", tol: "0.3", reason: r },
    { op: "set_tolerance", kind: "groove_width", tol: "±0.1", reason: r },
  ]);
  assert.equal(rejected.length, 1);
  assert.deepEqual(patch.tolerances, { groove_width: "±0.1" });
});

// ----------------------------------------------------------------- canonical JSON + sha
test("canonicalJson: keys sorted recursively, arrays in order, stable", () => {
  const a = { b: 1, a: { z: [3, { y: 1, x: 2 }], c: "s" }, n: null, u: undefined };
  const b = { n: null, a: { c: "s", z: [3, { x: 2, y: 1 }] }, b: 1 };
  assert.equal(M.canonicalJson(a), '{"a":{"c":"s","z":[3,{"x":2,"y":1}]},"b":1,"n":null}');
  assert.equal(M.canonicalJson(a), M.canonicalJson(b));
  assert.equal(M.canonicalJson([1, undefined, "x"]), '[1,null,"x"]', "JSON.stringify semantics in arrays");
  assert.equal(M.canonicalJson("s"), '"s"');
  assert.equal(M.canonicalJson(1.5), "1.5");
  assert.equal(JSON.stringify(JSON.parse(M.canonicalJson(a))), M.canonicalJson(a), "round-trips through JSON.parse");
});

test("canonicalSha: a string is hashed as given; an object via canonicalJson (node:crypto as oracle)", async () => {
  const sha = (s) => createHash("sha256").update(s).digest("hex");
  const text = '{"b":1,"a":2}';
  assert.equal(await M.canonicalSha(text), sha(text), "the string is NOT canonicalised");
  assert.equal(await M.canonicalSha({ b: 1, a: 2 }), sha('{"a":2,"b":1}'));
  assert.equal(await M.canonicalSha({ b: 1, a: 2 }), await M.canonicalSha({ a: 2, b: 1 }));
  assert.equal(await M.canonicalSha(""), sha(""));
  assert.match(await M.canonicalSha("x"), /^[0-9a-f]{64}$/);
});

// ----------------------------------------------------------------- diffDimensionLists
const ROWS_A = [
  { sheet: 2, feature: "H12", kind: "depth", value: 13, text: "13", tol: "+0.3 -0", view: "", at: HOLE },
  { sheet: 2, feature: "H12", kind: "dia", value: 5, text: "Ø5", tol: "", view: "", at: HOLE },
  { sheet: 2, feature: "H13", kind: "depth", value: 13, text: "13", tol: "+0.3 -0", view: "", at: { ...HOLE, pos: [37, 90] } },
  { sheet: 1, feature: "outline", kind: "width", value: 600, text: "600", tol: "+0 -0.5", view: "" },
  { sheet: 3, feature: "G0", kind: "groove_width", value: 4, text: "4", tol: "+0.2 -0", view: "", at: GROOVE },
];
test("diffDimensionLists: keyed by (at | feature) + kind; added/removed/value/tol/text", () => {
  const b = [
    // H12 renumbered to H40 after a CAD change — same at, so the same key; tol changed
    { sheet: 2, feature: "H40", kind: "depth", value: 13, text: "13", tol: "+0.5 -0", view: "", at: HOLE },
    { sheet: 2, feature: "H40", kind: "dia", value: 5, text: "Ø5 hinge cup", tol: "", view: "", at: HOLE },
    // H13 moved — a different key: one removed, one added
    { sheet: 2, feature: "H41", kind: "depth", value: 13, text: "13", tol: "+0.3 -0", view: "", at: { ...HOLE, pos: [37, 120] } },
    // outline has no at → keyed by feature; value changed
    { sheet: 1, feature: "outline", kind: "width", value: 598, text: "598", tol: "+0 -0.5", view: "" },
    { sheet: 3, feature: "G0", kind: "groove_width", value: 4, text: "4", tol: "+0.2 -0", view: "", at: GROOVE },
  ];
  const d = M.diffDimensionLists(ROWS_A, b);
  assert.deepEqual(d.counts, { a: 5, b: 5, added: 1, removed: 1, value_changed: 1, tol_changed: 1, text_changed: 1, same: 1, datum_swaps: 0, face_swaps: 0 });
  assert.equal(d.added[0].row.feature, "H41");
  assert.equal(d.removed[0].row.feature, "H13");
  assert.equal(d.tol_changed[0].key, M.canonicalJson(HOLE) + "|depth");
  assert.deepEqual([d.tol_changed[0].before.tol, d.tol_changed[0].after.tol], ["+0.3 -0", "+0.5 -0"]);
  assert.equal(d.text_changed[0].kind, "dia");
  assert.equal(d.value_changed[0].key, "outline|width");
  assert.equal(d.same[0].feature, "G0");
});

test("diffDimensionLists: identical lists are all same; the same (at, kind) on two sheets is paired by sheet", () => {
  const twice = [
    { sheet: 1, feature: "H1", kind: "depth", value: 13, text: "13", tol: "", view: "", at: HOLE },
    { sheet: 2, feature: "H1", kind: "depth", value: 13, text: "13", tol: "", view: "", at: HOLE },
  ];
  const d = M.diffDimensionLists(twice, twice);
  assert.equal(d.counts.same, 2);
  assert.equal(d.counts.a, 2);
  assert.equal(M.diffDimensionLists([], []).counts.same, 0);
});

// ----------------------------------------------------------------- touchedEntities
test("touchedEntities: an override touches its (at, kind) row; a kind tolerance touches every row of the kind", () => {
  const t1 = M.touchedEntities([{ op: "override_dimension", at: { ...HOLE, axis: "z" }, kind: "depth", tol: "+0.5 -0", reason: r }], ROWS_A);
  assert.deepEqual(plain(t1), [{ feature: "H12", kind: "depth", at: HOLE, sheet: 2 }]);
  const t2 = M.touchedEntities([{ op: "set_tolerance", kind: "hole_depth", tol: "+0.5 -0", reason: r }], ROWS_A);
  assert.deepEqual(t2.map((x) => x.feature), ["H12", "H13"]);
  const t3 = M.touchedEntities([{ op: "set_tolerance", kind: "groove_width", tol: "±0.1", reason: r }], ROWS_A);
  assert.deepEqual(t3.map((x) => x.feature), ["G0"]);
  const t4 = M.touchedEntities([{ op: "set_tolerance", kind: "outline", tol: "+0 -0.3", reason: r }], ROWS_A);
  assert.deepEqual(plain(t4), [{ feature: "outline", kind: "width", at: null, sheet: 1 }]);
  assert.deepEqual(M.touchedEntities([{ op: "set_tolerance", kind: "general", tol: "ISO 2768-f", reason: r }], ROWS_A), []);
  assert.deepEqual(M.touchedEntities([{ op: "bogus", reason: r }], ROWS_A), [], "a rejected op touches nothing");
  const t5 = M.touchedEntities([{ op: "set_hole_rule", D: 5, axis: "Z", name: "hinge", reason: r }], ROWS_A);
  assert.deepEqual(t5.map((x) => `${x.feature}/${x.kind}`), ["H12/dia"]);
});

// ----------------------------------------------------------------- static: vocabulary ↔ handlers
test("static: every op in SPEC_VOCAB has a handler in applySpecOps and vice versa", () => {
  const vocab = Object.keys(M.SPEC_VOCAB).sort();
  const handlers = Object.keys(M.OP_HANDLERS).sort();
  assert.deepEqual(handlers, vocab);
  assert.deepEqual([...M.OPS].sort(), vocab);
  // §4.4 names every one of these
  for (const op of ["set_tolerance", "set_inside_face", "set_datum", "set_from_top_rule", "name_edge", "set_edge_band",
    "set_hole_rule", "remove_hole_rule", "override_dimension", "remove_override", "add_pair", "remove_pair",
    "add_ctq", "remove_ctq", "set_view", "add_view", "remove_view", "set_sheet", "add_sheet", "remove_sheet"]) {
    assert.ok(vocab.includes(op), `${op} missing from SPEC_VOCAB`);
  }
  assert.ok(vocab.includes("set_sheet_plan"), "set_sheet_plan missing (DRAWING_DIALOGUE §4.1)");
  assert.ok(vocab.includes("remove_tolerance"), "remove_tolerance missing (a kind tolerance set in error must be unsettable)");
  assert.equal(vocab.length, 22);
  for (const [op, def] of Object.entries(M.SPEC_VOCAB)) {
    assert.ok(Array.isArray(def.required), `${op}.required`);
    for (const k of def.required) assert.ok(k in def.args, `${op}: required ${k} not in args`);
  }
  assert.deepEqual(M.OVERRIDE_KINDS, ["dia", "depth", "groove_width", "groove_depth", "pocket_depth", "pos", "cc"]);
  assert.deepEqual(M.SCALES, [1, 2, 5, 10, 20]);
  assert.deepEqual(M.VIEW_KINDS, ["edge", "section", "groove_section", "detail", "cup_section"]);
  assert.equal(M.SHEET_KINDS.length, 5);
});

// ----------------------------------------------------------------- phase 5: row kinds and a diff in words
const hole = (x, y, D = 5, axis = "Z") => ({ type: "hole", axis, D, pos: [x, y] });
const row = (feature, kind, value, at, extra = {}) => ({ sheet: 2, feature, kind, value, text: String(value), tol: "±0.2", view: "face 2", at, ...extra });

test("ROW_KIND_WORDS names every hole row kind, phase 4's two included; an unknown kind reads 'dimension'", () => {
  assert.ok(Object.isFrozen(M.ROW_KIND_WORDS));
  assert.deepEqual(Object.keys(M.ROW_KIND_WORDS), ["pos", "pos_x", "pos_x_far", "pos_y", "pos_y_top", "pos_t", "pos_t_far", "cc", "dia", "depth", "ctq", "ctq_across", "thickness", "edge_round"]);
  assert.equal(M.describeRowKind("thickness"), "board thickness");
  assert.equal(M.describeRowKind("edge_round"), "edge round");
  assert.equal(M.describeRowKind("pos_t_far"), "from the outside face");
  assert.equal(M.describeRowKind("pos_t"), "from the inside face");
  assert.equal(M.describeRowKind("ctq_across"), "relation across");
  assert.equal(M.describeRowKind("ctq"), "relation in height");
  assert.equal(M.describeRowKind("pos_x_far"), "from the rear edge");
  assert.equal(M.describeRowKind("pocket_cl_radius"), "dimension");
  assert.equal(M.describeRowKind(undefined), "dimension");
  assert.equal(M.describeRowKind("constructor"), "dimension", "never an inherited key");
});

test("POS_SWAP holds the three pairs; a ctq row is in hole_position's blast radius and pos_t is not", () => {
  assert.deepEqual(plain(M.POS_SWAP), { pos_x: ["pos_x", "pos_x_far"], pos_y: ["pos_y", "pos_y_top"], pos_t: ["pos_t", "pos_t_far"] });
  const dims = [
    row("H1", "ctq", 60, hole(41, 100, 8)), row("H2", "ctq_across", 12, hole(41, 200, 8)),
    row("H3", "pos_t", 9, hole(41, 9, 12, "Y")), row("H4", "pos_t_far", 9, hole(489, 9, 12, "Y")), row("H5", "pos_x", 37, hole(37, 58.5)),
  ];
  const t = M.touchedEntities([{ op: "set_tolerance", kind: "hole_position", tol: "±0.1", reason: r }], dims);
  assert.deepEqual(t.map((x) => x.kind), ["ctq", "ctq_across", "pos_x"]);
});

test("describeAt: a hole, a groove, a pocket; '' for none", () => {
  assert.equal(M.describeAt(HOLE), "Ø5 at (37, 58.5)");
  assert.equal(M.describeAt(GROOVE), "groove X at 12");
  assert.equal(M.describeAt(POCKET), "pocket at (100, 40)");
  assert.equal(M.describeAt({ type: "outline", part: 0 }), "");
  assert.equal(M.describeAt(null), "");
  assert.equal(M.describeAt({ type: "hole", D: 5.004, pos: [37.126, 2] }), "Ø5 at (37.13, 2)");
});

test("a thickness swap is a face swap, not an edge swap; swaps lists every pair", () => {
  const a = [row("H3", "pos_t", 9, hole(41, 9, 12, "Y")), row("H7", "pos_x", 41, hole(41, 300)), row("H8", "pos_y", 2118, hole(37, 2118))];
  const b = [row("H3", "pos_t_far", 9, hole(41, 9, 12, "Y")), row("H7", "pos_x_far", 539, hole(41, 300)), row("H8", "pos_y_top", 192, hole(37, 2118))];
  const d = M.diffDimensionLists(a, b);
  assert.equal(d.counts.datum_swaps, 2);
  assert.equal(d.counts.face_swaps, 1);
  assert.deepEqual(d.swaps.map((s) => [s.from, s.to]), [["pos_t", "pos_t_far"], ["pos_x", "pos_x_far"], ["pos_y", "pos_y_top"]]);
  assert.deepEqual(d.swaps[0].at, hole(41, 9, 12, "Y"));
  assert.deepEqual(M.describeDiffHead(d).map((s) => s.text), [
    "3 → 3", "0 tolerances changed", "0 values changed", "2 dimensions measured from the other edge", "1 dimension measured from the other face",
  ]);
  assert.deepEqual(M.describeDiffRows(d).sort(), ["1 position now from the outside face", "1 position now from the rear edge", "1 position now from the top edge"]);
  // and back again
  const back = M.diffDimensionLists(b, a);
  assert.equal(back.counts.face_swaps, 1);
  assert.ok(M.describeDiffRows(back).includes("1 position now from the inside face"));
});

// The strip app.js mountCompare printed inline up to v477, copied here so the extraction is proven equal.
function legacyHead(c) {
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const head = [[`${c.a} → ${c.b}`, false], [`${plural(c.tol_changed, "tolerance")} changed`, false], [`${plural(c.value_changed, "value")} changed`, c.value_changed > 0]];
  const swaps = Number(c.datum_swaps) || 0;
  if (swaps) head.push([`${plural(swaps, "dimension")} measured from the other edge`, false]);
  if (c.added - swaps > 0 || c.removed - swaps > 0) head.push([`+${c.added - swaps} added · ${c.removed - swaps} removed`, true]);
  return head.map(([text, warn]) => ({ text, warn: !!warn }));
}
test("describeDiffHead equals the legacy strip for diffs without a face swap", () => {
  const b = [
    { sheet: 2, feature: "H40", kind: "depth", value: 13, text: "13", tol: "+0.5 -0", view: "", at: HOLE },
    { sheet: 2, feature: "H40", kind: "dia", value: 5, text: "Ø5 hinge cup", tol: "", view: "", at: HOLE },
    { sheet: 2, feature: "H41", kind: "depth", value: 13, text: "13", tol: "+0.3 -0", view: "", at: { ...HOLE, pos: [37, 120] } },
    { sheet: 1, feature: "outline", kind: "width", value: 598, text: "598", tol: "+0 -0.5", view: "" },
    { sheet: 3, feature: "G0", kind: "groove_width", value: 4, text: "4", tol: "+0.2 -0", view: "", at: GROOVE },
  ];
  const swapA = [row("H8", "pos_y", 2118, hole(37, 2118)), row("H9", "pos_y", 100, hole(37, 100))];
  const swapB = [row("H8", "pos_y_top", 192, hole(37, 2118)), row("H9", "pos_y", 100, hole(37, 100), { tol: "±0.1" })];
  for (const [x, y] of [[ROWS_A, b], [ROWS_A, ROWS_A], [swapA, swapB], [[], ROWS_A], [ROWS_A, []]]) {
    const d = M.diffDimensionLists(x, y);
    assert.deepEqual(M.describeDiffHead(d), legacyHead(d.counts));
  }
  assert.deepEqual(M.describeDiffHead(M.diffDimensionLists(ROWS_A, b)), [
    { text: "5 → 5", warn: false }, { text: "1 tolerance changed", warn: false }, { text: "1 value changed", warn: true },
    { text: "+1 added · 1 removed", warn: true },
  ]);
  assert.deepEqual(M.describeDiffHead(null).map((s) => s.text), ["0 → 0", "0 tolerances changed", "0 values changed"]);
});

test("describeDiffRows: every sentence form, singular and plural, the largest group first", () => {
  const a = [
    ...[100, 200, 300].map((y, i) => row(`A${i}`, "pos_y", y, hole(37, y))),             // 3 swapped to the top edge
    row("B0", "pos_x", 41, hole(41, 500)),                                               // 1 swapped to the rear edge
    row("C0", "cc", 32, hole(37, 700)),                                                  // removed
    ...[1, 2].map((i) => row(`D${i}`, "pos_x", 37, hole(37, 800 + i))),                  // tolerance ±0.2 → ±0.1
    row("E0", "pos_y", 58.5, HOLE),                                                      // value 58.5 → 60
    row("F0", "dia", 5, hole(37, 900), { text: "Ø5", tol: "" }),                         // text
    row("G0", "weird_new_kind", 1, hole(1, 1)),                                          // removed, unknown kind
  ];
  const b = [
    ...[100, 200, 300].map((y, i) => row(`A${i}`, "pos_y_top", 2310 - y, hole(37, y))),
    row("B0", "pos_x_far", 539, hole(41, 500)),
    ...[1, 2].map((i) => row(`D${i}`, "pos_x", 37, hole(37, 800 + i), { tol: "±0.1" })),
    row("E0", "pos_y", 60, HOLE),
    row("F0", "dia", 5, hole(37, 900), { text: "Ø5 pin", tol: "" }),
    ...[1, 2, 3].map((i) => row(`N${i}`, "cc", 32, hole(569, 100 * i))),                 // 3 c/c added
    ...[1, 2].map((i) => row(`P${i}`, "pos_x_far", 11, hole(569, 100 * i))),             // 2 from the rear edge added
    row("Q1", "ctq_across", 60, hole(300, 300, 8)),                                      // 1 relation across added
    row("R1", "dia", 8, hole(300, 301, 8), { tol: "" }),                                 // 1 diameter added
  ];
  const d = M.diffDimensionLists(a, b);
  const lines = M.describeDiffRows(d);
  assert.deepEqual(lines, [
    "3 positions now from the top edge",
    "3 c/c added",
    "2 positions from the rear edge added",
    "2 positions from the front edge: ±0.2 → ±0.1",
    "1 position now from the rear edge",
    "1 relation across added",
    "1 diameter added",
    "1 c/c removed",
    "1 dimension removed",
    "Ø5 at (37, 58.5) · from the bottom edge: 58.5 → 60",
    "1 text changed",
  ]);
  for (const l of lines) assert.doesNotMatch(l, /pos_|ctq|_far|weird_new_kind|H\d/, `no key name in "${l}"`);
  // the cap
  assert.deepEqual(M.describeDiffRows(d, { max: 3 }), ["3 positions now from the top edge", "3 c/c added", "2 positions from the rear edge added", "and 8 more"]);
  assert.deepEqual(M.describeDiffRows(M.diffDimensionLists(a, a)), []);
  assert.deepEqual(M.describeDiffRows(null), []);
  // a tolerance that appears or goes; texts in the plural; a value on a row with no address
  const t = M.diffDimensionLists(
    [row("H1", "cc", 32, hole(1, 2), { tol: "" }), { sheet: 1, feature: "outline", kind: "width", value: 600, text: "600", tol: "" },
      row("T1", "dia", 5, hole(5, 5), { text: "a" }), row("T2", "dia", 5, hole(5, 6), { text: "a" })],
    [row("H1", "cc", 32, hole(1, 2), { tol: "±0.05" }), { sheet: 1, feature: "outline", kind: "width", value: 598, text: "598", tol: "" },
      row("T1", "dia", 5, hole(5, 5), { text: "b" }), row("T2", "dia", 5, hole(5, 6), { text: "b" })]);
  assert.deepEqual(M.describeDiffRows(t), ["1 c/c: no tolerance → ±0.05", "dimension: 600 → 598", "2 texts changed"]);
});

test("diffTouchedKeys: the AFTER rows of added, swapped and changed entries, once each", () => {
  const a = [row("A0", "pos_y", 100, hole(37, 100)), row("D1", "pos_x", 37, hole(37, 801)), row("E0", "pos_y", 58.5, HOLE), row("S", "dia", 5, hole(9, 9))];
  const b = [row("A0", "pos_y_top", 2210, hole(37, 100)), row("D1", "pos_x", 37, hole(37, 801), { tol: "±0.1" }), row("E0", "pos_y", 60, HOLE),
    row("S", "dia", 5, hole(9, 9)), row("N1", "cc", 32, hole(569, 100), { sheet: 3 })];
  assert.deepEqual(M.diffTouchedKeys(M.diffDimensionLists(a, b)), [
    { sheet: 2, feature: "A0", kind: "pos_y_top" }, { sheet: 3, feature: "N1", kind: "cc" },
    { sheet: 2, feature: "E0", kind: "pos_y" }, { sheet: 2, feature: "D1", kind: "pos_x" },
  ]);
  assert.deepEqual(M.diffTouchedKeys(null), []);
});

// ---- after review: one added row pairs with one removed row; the edge a kind names follows the datums ----
test("a swap pairs each added row once: a row that went without a replacement is said removed", () => {
  // the same hole printed on two sheets before (keys k and k#2), from the other edge on one sheet after
  const a = [row("H8", "pos_y", 58.5, hole(37, 58.5), { sheet: 1 }), row("H8", "pos_y", 58.5, hole(37, 58.5), { sheet: 2 })];
  const b = [row("H8", "pos_y_top", 2251.5, hole(37, 58.5), { sheet: 1 })];
  const d = M.diffDimensionLists(a, b);
  assert.equal(d.counts.datum_swaps, 1);
  assert.equal(d.swaps.length, 1);
  assert.equal(d.counts.added, 1); assert.equal(d.counts.removed, 2);
  const head = M.describeDiffHead(d);
  assert.deepEqual(head.map((h) => h.text), ["2 → 1", "0 tolerances changed", "0 values changed", "1 dimension measured from the other edge", "+0 added · 1 removed"]);
  assert.equal(head[4].warn, true);
  assert.deepEqual(M.describeDiffRows(d), ["1 position now from the top edge", "1 position from the bottom edge removed"]);
  // the mirror: one removed, two added
  const m = M.diffDimensionLists(b, a);
  assert.equal(m.counts.datum_swaps, 1);
  assert.deepEqual(M.describeDiffHead(m).map((h) => h.text).slice(3), ["1 dimension measured from the other edge", "+1 added · 0 removed"]);
  // two and two still pair fully
  const two = M.diffDimensionLists(a, [...b, row("H8", "pos_y_top", 2251.5, hole(37, 58.5), { sheet: 2 })]);
  assert.equal(two.counts.datum_swaps, 2);
  assert.notEqual(two.swaps[0].after, two.swaps[1].after, "never the same added row twice");
  // the thickness pair the same way
  const t = M.diffDimensionLists(
    [row("H3", "pos_t", 9, hole(41, 9, 12, "Y"), { sheet: 1 }), row("H3", "pos_t", 9, hole(41, 9, 12, "Y"), { sheet: 2 })],
    [row("H3", "pos_t_far", 9, hole(41, 9, 12, "Y"), { sheet: 1 })]);
  assert.equal(t.counts.face_swaps, 1);
  assert.deepEqual(M.describeDiffRows(t), ["1 position now from the outside face", "1 position from the inside face removed"]);
});

test("describeRowKind: the edge follows the list's datums and edge names; a composed render never swaps; no context is as before", () => {
  // no context: today's words
  assert.equal(M.describeRowKind("pos_y"), "from the bottom edge");
  assert.equal(M.describeRowKind("pos_y_top"), "from the top edge");
  assert.equal(M.describeRowKind("pos_x"), "from the front edge");
  assert.equal(M.describeRowKind("pos_x_far"), "from the rear edge");
  assert.equal(M.describeRowKind("nope", { datums: { y: "max" } }), "dimension");
  // datums at min: the same
  assert.equal(M.describeRowKind("pos_y", { datums: { x: "min", y: "min" } }), "from the bottom edge");
  // y = max on a drawing that is not composed: the datum edge is the top
  assert.equal(M.describeRowKind("pos_y", { datums: { y: "max" } }), "from the top edge");
  assert.equal(M.describeRowKind("pos_y_top", { datums: { y: "max" } }), "from the bottom edge");
  // composed: bottom IS the datum edge by definition
  assert.equal(M.describeRowKind("pos_y", { datums: { y: "max" }, composed: true }), "from the bottom edge");
  assert.equal(M.describeRowKind("pos_x", { datums: { x: "max" }, composed: true }), "from the front edge");
  // x never swaps (x = max is refused by the engine where it is not composed)
  assert.equal(M.describeRowKind("pos_x", { datums: { x: "max" } }), "from the front edge");
  // an edge's own name wins, on the side the row starts from
  assert.equal(M.describeRowKind("pos_y", { datums: { y: "max" }, edge_names: { y_max: "hinge edge" } }), "from hinge edge");
  assert.equal(M.describeRowKind("pos_y_top", { datums: { y: "max" }, edge_names: { y_max: "hinge edge" } }), "from the bottom edge");
  assert.equal(M.describeRowKind("pos_y_top", { datums: {}, edge_names: { y_max: "hinge edge" } }), "from hinge edge");
  assert.equal(M.describeRowKind("pos_x_far", { edge_names: { x_max: "rear rail" } }), "from rear rail");
  // other kinds take no context
  assert.equal(M.describeRowKind("pos_t_far", { datums: { y: "max" } }), "from the outside face");
  assert.equal(M.describeRowKind("dia", { datums: { y: "max" } }), "Ø");
});

test("describeDiffRows words a swap with the datums of the after list", () => {
  const a = [row("H8", "pos_y", 2118, hole(37, 2118))], b = [row("H8", "pos_y_top", 192, hole(37, 2118))];
  const d = M.diffDimensionLists(a, b);
  assert.deepEqual(M.describeDiffRows(d), ["1 position now from the top edge"]);
  assert.deepEqual(M.describeDiffRows(d, { datums: { y: "max" } }), ["1 position now from the bottom edge"]);
  assert.deepEqual(M.describeDiffRows(d, { datums: { y: "max" }, composed: true }), ["1 position now from the top edge"]);
  assert.deepEqual(M.describeDiffRows(d, { edge_names: { y_max: "hinge edge" } }), ["1 position now from hinge edge"]);
  const added = M.diffDimensionLists([], [row("H9", "pos_y", 10, hole(37, 10))]);
  assert.deepEqual(M.describeDiffRows(added, { datums: { y: "max" } }), ["1 position from the top edge added"]);
  assert.deepEqual(M.describeDiffRows(added, { edge_names: { y_min: "floor edge" } }), ["1 position from floor edge added"]);
});

// ----------------------------------------------------------------- Drawing Controls §5 step 4
// thickness and edge_round are tolerance kinds; pos_t is a per-dimension face datum.
// No default value anywhere (§6 Q3 open): a kind set nowhere prints nothing new.
const EDGE_HOLE = { type: "hole", axis: "X", D: 2, pos: [2309, 5] };

test("step 4: thickness and edge_round are tolerance kinds after counterbore_depth; pos_t is a position override kind", () => {
  assert.deepEqual(M.TOLERANCE_KINDS.slice(-4, -1), ["counterbore_depth", "thickness", "edge_round"]);
  assert.deepEqual(M.POS_OVERRIDE_KINDS, ["pos_x", "pos_y", "pos_t"]);
  assert.deepEqual(M.SPEC_VOCAB.override_dimension.args.from, ["min", "max", "inside", "outside"]);
  assert.ok(M.SPEC_VOCAB.remove_override.args.kind.includes("pos_t"));
  assert.equal(M.TOLERANCE_WORDS.thickness, "Board thickness");
  assert.equal(M.TOLERANCE_WORDS.edge_round, "Edge round");
});

test("ctq_position: the last tolerance kind, a recipe's CTQ rows; set like any other, governs no rule row", () => {
  assert.equal(M.TOLERANCE_KINDS.at(-1), "ctq_position");
  assert.equal(M.TOLERANCE_WORDS.ctq_position, "CTQ positions");
  const v = M.validateOps([{ op: "set_tolerance", kind: "ctq_position", tol: "±0.1", reason: r }]);
  assert.equal(v.rejected.length, 0);
  assert.deepEqual(v.ok.map((o) => o.tol), ["±0.1"]);
});

test("step 4: set_tolerance thickness / edge_round take the house grammar; the radius is never typed", () => {
  const ok = M.validateOps([
    { op: "set_tolerance", kind: "thickness", tol: "±0.3", reason: r },
    { op: "set_tolerance", kind: "edge_round", tol: "+/- 0.30", reason: r },
    { op: "set_tolerance", kind: "thickness", tol: "+0 -0.3", reason: r },
  ]);
  assert.equal(ok.rejected.length, 0);
  assert.deepEqual(ok.ok.map((o) => o.tol), ["±0.3", "±0.3", "+0 -0.3"]);
  const bad = M.validateOps([
    { op: "set_tolerance", kind: "edge_round", tol: "R1 ±0.3", reason: r },
    { op: "set_tolerance", kind: "thickness", tol: "18", reason: r },
    { op: "set_tolerance", kind: "thickness", tol: "ISO 2768-m", reason: r },
  ]);
  assert.equal(bad.ok.length, 0);
  assert.match(bad.rejected[0].reason, /"R1 ±0\.3" is not a tolerance/);
  assert.match(bad.rejected[1].reason, /bare number/);
  assert.match(bad.rejected[2].reason, /ISO 2768 is the general tolerance only/);
  const { patch } = M.applySpecOps(null, ok.ok.slice(0, 2));
  assert.deepEqual(patch.tolerances, { thickness: "±0.3", edge_round: "±0.3" });
});

test("step 4: override_dimension pos_t takes a face (inside | outside); pos_x / pos_y keep min | max", () => {
  const ok = M.validateOps([
    { op: "override_dimension", at: EDGE_HOLE, kind: "pos_t", from: "outside", reason: r },
    { op: "override_dimension", at: { ...EDGE_HOLE, axis: "y" }, kind: "pos_t", from: "inside", reason: r },
  ]);
  assert.equal(ok.rejected.length, 0);
  assert.deepEqual(plain(ok.ok[0]), { op: "override_dimension", reason: r, at: EDGE_HOLE, kind: "pos_t", from: "outside" });
  const bad = M.validateOps([
    { op: "override_dimension", at: EDGE_HOLE, kind: "pos_t", from: "min", reason: r },
    { op: "override_dimension", at: EDGE_HOLE, kind: "pos_t", reason: r },
    { op: "override_dimension", at: { ...EDGE_HOLE, axis: "Z" }, kind: "pos_t", from: "outside", reason: r },
    { op: "override_dimension", at: EDGE_HOLE, kind: "pos_t", from: "outside", tol: "±0.1", reason: r },
    { op: "override_dimension", at: EDGE_HOLE, kind: "pos_x", from: "inside", reason: r },
    { op: "override_dimension", at: EDGE_HOLE, kind: "depth", from: "outside", tol: "±0.1", reason: r },
  ]);
  assert.equal(bad.ok.length, 0);
  const why = bad.rejected.map((x) => x.reason);
  assert.equal(why[0], "override_dimension: kind pos_t takes from (inside or outside: the face the position through the thickness is measured from)");
  assert.equal(why[1], why[0]);
  assert.equal(why[2], "override_dimension: kind pos_t needs a hole drilled into an edge; a hole in a face has no position through the thickness");
  assert.match(why[3], /kind pos_t takes no tol; a hole's position tolerance is kind pos/);
  assert.equal(why[4], "override_dimension: kind pos_x takes from (min or max: the edge the position is measured from)");
  assert.equal(why[5], "override_dimension: from applies to pos_x, pos_y and pos_t only");
  // upsert by (at, kind) and removal, like every override
  const a = M.applySpecOps(null, [ok.ok[0]]).patch;
  assert.deepEqual(a.overrides, [{ at: EDGE_HOLE, kind: "pos_t", from: "outside" }]);
  assert.deepEqual(M.applySpecOps(a, [{ op: "remove_override", at: EDGE_HOLE, kind: "pos_t", reason: r }]).patch.overrides, []);
});

test("step 4: a pos_t is refused on a drawing known not to be composed; unknown or composed does not refuse", () => {
  const op = M.validateOp({ op: "override_dimension", at: EDGE_HOLE, kind: "pos_t", from: "outside", reason: r }).ok;
  const words = "this drawing is drawn without rules, so a position through the thickness is measured from the model's zero face; set Thickness from on the type's rule";
  assert.equal(M.HONESTY_WORDS.pos_t_not_composed, words);
  assert.deepEqual(M.contextRefusal(op, { panel: true, composed: false }), { reason: `override_dimension: ${words}`, category: "scope", lives_in: "portal" });
  assert.equal(M.contextRefusal(op, { panel: true, composed: null }), null, "unknown never refuses");
  assert.equal(M.contextRefusal(op, { panel: null, composed: null }), null);
  assert.equal(M.contextRefusal(op, { panel: true, composed: true }), null);
  assert.equal(M.contextRefusal(op, null), null);
  const posY = M.validateOp({ op: "override_dimension", at: HOLE, kind: "pos_y", from: "max", reason: r }).ok;
  assert.equal(M.contextRefusal(posY, { panel: true, composed: false }), null, "pos_x / pos_y are not touched");
  // A stored one is flagged, never removed.
  assert.equal(M.inertOp(op, { panel: true, composed: false }), words);
  assert.equal(M.inertOp(op, { panel: true, composed: true }), null);
  const patch = { overrides: [{ at: HOLE, kind: "pos_y", from: "max" }, { at: EDGE_HOLE, kind: "pos_t", from: "outside" }] };
  assert.deepEqual(M.inertInPatch(patch, { panel: true, composed: false }), [{ key: "overrides[1]", why: words }]);
  assert.deepEqual(M.inertInPatch(patch, { panel: true, composed: null }), []);
  assert.deepEqual(M.inertInPatch(patch, { panel: true, composed: true }), []);
  assert.equal(patch.overrides.length, 2);
});

test("step 4: blast radius — thickness and edge_round govern their own rows; outline no longer takes the thickness rows", () => {
  const dims = [
    { sheet: 1, feature: "outline", kind: "W", value: 520, at: null },
    { sheet: 1, feature: "outline:0", kind: "H", value: 2269, at: null },
    { sheet: 2, feature: "outline", kind: "thickness", value: 18, view: "B-B", at: null },
    { sheet: 2, feature: "outline:1", kind: "thickness", value: 18, view: "C-C", at: null },
    { sheet: 3, feature: "rounds:0", kind: "edge_round", value: 1, view: "header", at: null },
    { sheet: 3, feature: "rounds:1", kind: "corner_round", value: 3, at: null },
  ];
  const keys = (ops) => M.touchedEntities(ops, dims).map((t) => `${t.feature}|${t.kind}`);
  assert.deepEqual(keys([{ op: "set_tolerance", kind: "thickness", tol: "±0.3", reason: r }]), ["outline|thickness", "outline:1|thickness"]);
  assert.deepEqual(keys([{ op: "set_tolerance", kind: "outline", tol: "+0 -0.5", reason: r }]), ["outline|W", "outline:0|H"]);
  assert.deepEqual(keys([{ op: "set_tolerance", kind: "edge_round", tol: "±0.3", reason: r }]), ["rounds:0|edge_round"]);
  assert.deepEqual(keys([{ op: "remove_tolerance", kind: "edge_round", reason: r }]), ["rounds:0|edge_round"]);
  const pdims = [
    { sheet: 3, feature: "H47", kind: "pos_t", value: 13, at: EDGE_HOLE },
    { sheet: 3, feature: "H49", kind: "pos_t", value: 5, at: { ...EDGE_HOLE, pos: [2309, 13] } },
  ];
  assert.deepEqual(M.touchedEntities([{ op: "override_dimension", at: EDGE_HOLE, kind: "pos_t", from: "outside", reason: r }], pdims).map((t) => t.feature), ["H47"]);
});

test("step 4: the template words say Board thickness and Edge round; a body without them reads as before", () => {
  const before = { tolerances: { outline: "+0 -0.5" } };
  const after = { tolerances: { outline: "+0 -0.5", thickness: "±0.3", edge_round: "±0.3" } };
  assert.equal(M.describeTemplateBody(after).tolerances, "Outline +0 / −0.5 · Board thickness ±0.3 · Edge round ±0.3");
  assert.equal(M.describeTemplateBody(before).tolerances, "Outline +0 / −0.5");
  assert.deepEqual(M.diffTemplateBodies(before, after), ["+ Board thickness ±0.3", "+ Edge round ±0.3"]);
  assert.deepEqual(M.diffTemplateBodies(after, { tolerances: { ...after.tolerances, thickness: "+0 -0.3" } }), ["Board thickness ±0.3 → +0 / −0.3"]);
  assert.deepEqual(M.diffTemplateBodies(before, before), ["No differences."]);
});
