// Drawing Templates phase 6 — "Decide and Save": the pure helpers
// (docs/DRAWING_TEMPLATES.md §5, §6, §9). No network, no DOM.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import * as RJC from "../supabase/functions/_shared/render-job-core.mjs";
import * as TRC from "../supabase/functions/_shared/template-rules-core.mjs";
import * as DSC from "../supabase/functions/_shared/drawing-spec-core.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SHA = (c) => c.repeat(64);

// ---------------------------------------------------------------------------
// render-job-core
// ---------------------------------------------------------------------------
test("constants: ask above 12 rows, 22 s a drawing and 12 s a part, the preview title", () => {
  assert.equal(RJC.PREVIEW_ASK_ABOVE, 12);
  assert.deepEqual({ ...RJC.PREVIEW_SECONDS }, { drawing: 22, part: 12 });
  assert.deepEqual({ ...RJC.PREVIEW_TITLE }, { drawing_number: "PREVIEW", issue: "P" });
});

test("templateLine: a type version, the Base, and nothing for a legacy spec or no version", () => {
  assert.equal(RJC.templateLine({ kind: "template", level: "type", typeName: "Side panel", version: 2, baseVersion: 3 }), "Side panel v2 · Base v3");
  assert.equal(RJC.templateLine({ kind: "template", level: "base", version: 3 }), "Base v3");
  assert.equal(RJC.templateLine({ kind: "part_spec", level: "legacy", version: 4 }), null);
  assert.equal(RJC.templateLine({ kind: "template", level: "base" }), null);
  assert.equal(RJC.templateLine({ kind: "template", level: "legacy", version: 1 }), null);
});

test("titleBlock carries the template line only when the caller names one", () => {
  assert.ok(!("template" in RJC.titleBlock({ drawing: { drawing_number: "D1", title: "T" }, at: 0 })));
  assert.equal(RJC.titleBlock({ drawing: { drawing_number: "D1" }, at: 0, template: "Base v3" }).template, "Base v3");
});

test("versionSides: a type version is drawn on its Base; any other from its own body", () => {
  const base = { id: "b3", body: { tolerances: { outline: "+0 -0.5" } } };
  assert.deepEqual(RJC.versionSides({ version: { id: "t1", base_version_id: "b3", body: { rules: [] } }, baseVersion: base }), { spec: base.body, type: { rules: [] } });
  assert.deepEqual(RJC.versionSides({ version: base }), { spec: base.body, type: null });
});

const TYPES = [{ id: "T1", name: "Side panel", reference_component_id: "c2" }, { id: "T2", name: "Shelf", reference_component_id: null }];
const step = (n) => ({ cad_model_revision_id: `mr${n}`, revision: "B", cad_file_id: `f${n}`, cad_sha256: SHA(String(n)) });
const facts = () => ({
  types: TYPES,
  parts: [
    { component_id: "c1", part_number: "RR-1", part_type_id: "T1", step: step(1) },
    { component_id: "c2", part_number: "RR-2", part_type_id: "T1", step: step(2) },
    { component_id: "c3", part_number: "RR-3", part_type_id: "T1", step: step(3) },
    { component_id: "c4", part_number: "RR-4", part_type_id: "T2", step: step(4) },
    { component_id: "c5", part_number: "RR-5", part_type_id: null, step: step(5) },
    { component_id: "c6", part_number: "RR-6", part_type_id: null, step: step(6) },
    { component_id: "c7", part_number: "RR-7", part_type_id: null, step: step(7) },
    { component_id: "c8", part_number: "RR-8", part_type_id: null, step: step(8) },
    { component_id: "c9", part_number: "RR-9", part_type_id: "T1", step: null },
  ],
  drawings: [
    { id: "d1", component_id: "c1", current_revision_id: "r1", spec_patch_id: "p1" },
    { id: "d2", component_id: "c2", current_revision_id: "r2", spec_patch_id: null },
    { id: "d5", component_id: "c5", current_revision_id: "r5", spec_patch_id: null },
  ],
  revisions: {
    r1: { id: "r1", revision: "b", status: "draft", source_cad_file_id: "f1", source_sha256: SHA("1") },
    r2: { id: "r2", revision: "A", status: "released", source_cad_file_id: "f2", source_sha256: SHA("2") },
    r5: { id: "r5", revision: "A", status: "draft", source_cad_file_id: "f5", source_sha256: SHA("5") },
  },
  files: Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`f${n}`, { id: `f${n}`, sha256: SHA(String(n)), cad_model_revision_id: `mr${n}`, cad_revision: "B" }])),
  patches: { p1: { id: "p1", patch_sha256: SHA("a") } },
  on: { d1: "v3", d2: "legacy1", d5: "v3" },
  specs: { v3: { id: "v3", kind: "template", parts: 1 }, legacy1: { id: "legacy1", kind: "part_spec", parts: 1 } },
});

test("previewRows, a type: its drawings, then its parts with CAD and no drawing, by part number", () => {
  const rows = RJC.previewRows({ level: "type", typeId: "T1", ...facts() });
  assert.deepEqual(rows.map((r) => r.key), ["d:d1", "d:d2", "p:c3"]);
  const d1 = rows[0];
  assert.deepEqual({ kind: d1.kind, issue: d1.issue, status: d1.issue_status, on: d1.on_version_id, patch: d1.patch_sha256, cad: d1.cad_sha256, rev: d1.cad_revision, skip: d1.skip, ref: d1.is_reference },
    { kind: "drawing", issue: "B", status: "draft", on: "v3", patch: SHA("a"), cad: SHA("1"), rev: "B", skip: null, ref: false });
  assert.equal(rows[1].is_reference, true, "the reference's drawing");
  assert.equal(rows[1].skip, null, "a drawing on a one-part legacy spec is a row of the TYPE's preview");
  assert.deepEqual({ kind: rows[2].kind, drawing: rows[2].drawing_id, file: rows[2].cad_file_id }, { kind: "part", drawing: null, file: "f3" });
  assert.ok(!rows.some((r) => r.component_id === "c9"), "a part without a released STEP and without a drawing is no row");
});

test("previewRows: every skip reason, in words", () => {
  const skipOf = (mutate) => {
    const f = facts(); mutate(f);
    return RJC.previewRows({ level: "type", typeId: "T1", ...f }).find((r) => r.key === "d:d1").skip;
  };
  assert.equal(skipOf((f) => { f.drawings[0].current_revision_id = null; }), "No issue");
  assert.equal(skipOf((f) => { delete f.on.d1; }), "No template recorded on Issue B");
  assert.equal(skipOf((f) => { delete f.files.f1; }), "CAD file of Issue B is gone");
  assert.equal(skipOf((f) => { f.revisions.r1.source_cad_file_id = null; }), "CAD file of Issue B is gone");
  assert.equal(skipOf((f) => { f.files.f1.sha256 = SHA("9"); }), "CAD file changed since Issue B");
  assert.equal(skipOf((f) => { f.revisions.r1.source_sha256 = null; }), "CAD file changed since Issue B");
  assert.equal(skipOf((f) => { f.specs.v3.parts = 2; }), "Two-part set");
  assert.equal(skipOf((f) => { f.revisions.r1.source_cad_file_id = null; f.revisions.r1.source_sha256 = null; }), "No CAD");
});

test("previewRows, the Base: grouped by type name, No part type last, and a drawing on a legacy spec is left out", () => {
  const rows = RJC.previewRows({ level: "base", ...facts() });
  assert.deepEqual(rows.map((r) => r.key), ["p:c4", "d:d1", "p:c3", "d:d5", "p:c6", "p:c7", "p:c8"]);
  assert.ok(!rows.some((r) => r.component_id === "c2"), "the Base does not reach a drawing on a per-part spec, and its part is not a part without a drawing");
  assert.deepEqual(rows.slice(3).map((r) => r.part_type_id), [null, null, null, null]);
});

test("stratifiedSample: the reference first, a type without one gives its first row, every drawing and two parts of No part type", () => {
  const f = facts();
  f.on.d2 = "v3";   // the reference's drawing on the Base, so the Base reaches it
  const rows = RJC.previewRows({ level: "base", ...f });
  assert.deepEqual(rows.map((r) => r.key), ["p:c4", "d:d1", "d:d2", "p:c3", "d:d5", "p:c6", "p:c7", "p:c8"]);
  assert.deepEqual(RJC.stratifiedSample(rows), ["p:c4", "d:d2", "d:d5", "p:c6", "p:c7"]);
  assert.deepEqual(RJC.stratifiedSample(rows, { parts: 1 }), ["p:c4", "d:d2", "d:d5", "p:c6"]);
  const skipped = rows.map((r) => (r.key === "d:d2" ? { ...r, skip: "No issue" } : r));
  assert.deepEqual(RJC.stratifiedSample(skipped).slice(0, 2), ["p:c4", "d:d1"], "a skipped row is never in a sample");
  // The reference without a drawing: its part row.
  const g = facts(); g.drawings = g.drawings.filter((d) => d.id !== "d2");
  assert.deepEqual(RJC.stratifiedSample(RJC.previewRows({ level: "base", ...g })).slice(0, 2), ["p:c4", "p:c2"]);
});

test("the estimate: 51 drawings are 1122 s, 19 minutes; a skipped row costs nothing", () => {
  const rows = Array.from({ length: 51 }, (_, i) => ({ key: `d:${i}`, kind: "drawing", skip: null }));
  assert.equal(RJC.previewEstimateSeconds(rows), 1122);
  assert.equal(RJC.previewMinutes(1122), 19);
  assert.equal(RJC.previewEstimateSeconds([{ kind: "drawing" }, { kind: "part" }, { kind: "drawing", skip: "No issue" }]), 34);
  assert.equal(RJC.previewMinutes(0), 1);
});

const CHANGE = { body_sha256: SHA("b"), base_version_id: "B3", level: "type" };
const ROW = { on_version_id: "v3", drawing_revision_id: "r1", patch_sha256: SHA("a"), cad_sha256: SHA("1") };
test("previewFingerprint: seven values; the type's version only on a Base change", () => {
  const fp = RJC.previewFingerprint({ change: CHANGE, row: ROW, typeVersionId: "T1v2" });
  assert.deepEqual(Object.keys(fp), [...RJC.FINGERPRINT_KEYS]);
  assert.equal(fp.type_version_id, null);
  assert.equal(RJC.previewFingerprint({ change: { ...CHANGE, level: "base" }, row: ROW, typeVersionId: "T1v2" }).type_version_id, "T1v2");
});

test("previewRowState: each state, and stale by each of the seven", () => {
  const fp = RJC.previewFingerprint({ change: { ...CHANGE, level: "base" }, row: ROW, typeVersionId: "T1v2" });
  const item = (status, request = fp) => ({ status, request });
  assert.equal(RJC.previewRowState(null, fp), "not_previewed");
  for (const s of ["queued", "running", "failed", "skipped", "cancelled"]) assert.equal(RJC.previewRowState(item(s), fp), s);
  assert.equal(RJC.previewRowState(item("done"), fp), "fresh");
  for (const k of RJC.FINGERPRINT_KEYS) {
    assert.equal(RJC.previewRowState(item("done", { ...fp, [k]: "other" }), fp), "stale", `${k} moved`);
    assert.equal(RJC.previewRowState(item("skipped", { ...fp, [k]: "other" }), fp), "not_previewed", `a skip of other content says nothing (${k})`);
  }
  assert.equal(RJC.previewRowState(item("running", { ...fp, body_sha256: SHA("c") }), fp), "not_previewed");
});

const WANT = { before: { spec: SHA("1"), type: null, patch: SHA("3") }, candidate: { spec: SHA("1"), type: SHA("2"), patch: SHA("3") } };
const side = (w, more = {}) => ({ exit: 0, verify_ok: true, failure: null, spec_body_sha256: w.spec, type_body_sha256: w.type, patch_sha256: w.patch, ...more });
const RESULT = (more = {}) => ({ source_sha256: SHA("9"), before: side(WANT.before), candidate: side(WANT.candidate), ...more });
const SHEETS = { before: { pngs: ["x"], dimensions: "x" }, candidate: { pdf: "x", pngs: ["x"], dimensions: "x", entities: "x" } };
test("previewFinishCheck: every error, exact, and the three verdicts", () => {
  const check = (result, more = {}) => RJC.previewFinishCheck({ result, want: WANT, itemCadSha: SHA("9"), hasBefore: true, sheets: SHEETS, ...more });
  assert.deepEqual(check({ source_sha256: SHA("9") }), { error: "The worker is from before previews; restart the worker" });
  assert.deepEqual(check(RESULT({ source_sha256: SHA("8") })), { error: "STEP differs from the one the preview asked for" });
  for (const k of ["spec_body_sha256", "type_body_sha256", "patch_sha256"]) {
    assert.deepEqual(check(RESULT({ candidate: side(WANT.candidate, { [k]: SHA("f") }) })), { error: "The worker drew other rules than the preview asked for" }, `candidate ${k}`);
    assert.deepEqual(check(RESULT({ before: side(WANT.before, { [k]: SHA("f") }) })), { error: "The worker drew other rules than the preview asked for" }, `before ${k}`);
  }
  assert.deepEqual(check(RESULT({ before: null })), { error: "The preview has no current side" });
  assert.deepEqual(check(RESULT(), { sheets: { ...SHEETS, candidate: { ...SHEETS.candidate, pngs: [] } } }), { error: "No sheets from the candidate" });
  assert.deepEqual(check(RESULT({ candidate: side(WANT.candidate, { exit: 3, verify_ok: false }) }), { sheets: { ...SHEETS, candidate: { pngs: [] } } }), { error: "No sheets from the candidate" });
  assert.deepEqual(check(RESULT()), { ok: true, verdict: "pass" });
  assert.deepEqual(check(RESULT({ candidate: side(WANT.candidate, { exit: 3, verify_ok: false }) })), { ok: true, verdict: "fail" });
  // A named failure has no sheets and is a result all the same.
  assert.deepEqual(check(RESULT({ candidate: side(WANT.candidate, { exit: 4, verify_ok: false, failure: "cannot tell the inside face: 40 / 38" }) }), { sheets: { before: null, candidate: { pngs: [] } } }),
    { ok: true, verdict: "failure" });
  // A part without a drawing has no current side to ask for.
  assert.deepEqual(RJC.previewFinishCheck({ result: RESULT({ before: null }), want: { before: null, candidate: WANT.candidate }, itemCadSha: SHA("9"), hasBefore: false, sheets: SHEETS }), { ok: true, verdict: "pass" });
});

test("normalisePreviewArtifacts: a path outside the job's folder, in a folder below it, or on the wrong side is dropped", () => {
  const P = "drawing-templates/items/i1/renders/j1/";
  const out = RJC.normalisePreviewArtifacts(P, {
    before: { pngs: [`${P}before_set_s1.png`, `${P}set_s1.png`, "drawings/other/renders/x/before_s1.png"], dimensions: `${P}before_dimensions.json` },
    candidate: { pdf: `${P}preview.pdf`, pngs: [`${P}set_s1.png`, `${P}before_set_s1.png`, `${P}sub/set_s2.png`, `${P}../x.png`], dimensions: `${P}dimensions.json`, entities: "elsewhere/entities.json" },
  });
  assert.deepEqual(out, {
    before: { pngs: [`${P}before_set_s1.png`], dimensions: `${P}before_dimensions.json` },
    candidate: { pdf: `${P}preview.pdf`, dimensions: `${P}dimensions.json`, entities: null, pngs: [`${P}set_s1.png`] },
  });
  assert.equal(RJC.normalisePreviewArtifacts(P, { candidate: {} }).before, null);
});

const hole = (x, y, D = 5) => ({ type: "hole", D, axis: "Z", pos: [x, y] });
const dim = (feature, kind, value, more = {}) => ({ sheet: 2, view: "face 2", feature, kind, value, text: String(value), tol: "±0.2", at: hole(37, value), level: "base", rule: null, ...more });
test("previewSummary: the stored form, its counts, the per-rule rows and the Effect words", () => {
  const at1 = hole(37, 100), at2 = hole(37, 132), at3 = hole(569, 800, 8);
  const before = [
    dim("H1", "pos_y", 100, { at: at1 }), dim("H2", "pos_y", 132, { at: at2 }),
    dim("H3", "pos_x", 569, { at: at3 }), dim("H3", "dia", 8, { at: at3, tol: "" }),
  ];
  const after = [
    dim("H1", "pos_y", 100, { at: at1, level: "type", rule: "r_lowerpair" }),
    dim("H2", "cc", 32, { at: at2, level: "type", rule: "r_lowerpair" }),
    dim("H3", "pos_x_far", 11, { at: at3, level: "type", rule: "r_backpanel" }),
    dim("H3", "dia", 8, { at: at3, tol: "+0.05 -0", level: "drawing", rule: null }),
  ];
  const result = {
    drawset_version: "bfe9185", sheets_identical: false, geometry_same: true,
    before: { ...side(WANT.before), dimension_list_sha256: SHA("d"), sheets: 3, n: 4, verify: { wall_flags: ["a"] }, unmatched_rules: [] },
    candidate: {
      ...side(WANT.candidate), dimension_list_sha256: SHA("e"), sheets: 4, n: 4, verify: { wall_flags: ["a", "b", "c"], regression: "OK" },
      unmatched_rules: [{ D: 12, cc: 448, reason: "no two holes" }], misprints: [], unlinked_rows: 2, base_default: 22,
      shall_be: { rules: 1, findings: ["Rear column: c/c 96 not met at 811 up"] },
      rules: [
        { id: "r_lowerpair", name: "Lower pair", level: "type", taken: ["H1", "H2"], count: 2, at_least: 2, short: false, cc: { dir: "up", pitch: 32, must: "can" }, places: [{ id: "H1" }] },
        { id: "r_backpanel", name: "Back panel fixing", level: "type", taken: ["H3"], count: 1, at_least: 0, short: false },
        { id: "r_top", name: "Top fixing", level: "type", taken: [], count: 0, at_least: 1, short: true },
        { id: "r_base", name: "A Base rule", level: "base", taken: [], count: 0, at_least: 0, short: false },
      ],
    },
  };
  const fp = RJC.previewFingerprint({ change: CHANGE, row: ROW });
  const s = RJC.previewSummary({
    result, beforeRows: before, afterRows: after, fingerprint: fp, changeRuleIds: ["r_lowerpair", "r_backpanel", "r_top"],
    artifacts: SHEETS, rules: [{ id: "r_backpanel", measure: { across: "rear", tol: { dia: "+0.1 -0" } } }],
  });
  assert.equal(s.v, 1);
  assert.deepEqual([s.verdict, s.failure, s.sheets_identical, s.geometry_same, s.no_difference], ["pass", null, false, true, false]);
  assert.deepEqual(s.rows, { before: 4, after: 4 });
  assert.deepEqual(s.sheets, { before: 3, after: 4 });
  assert.deepEqual(s.counts, { changed: 0, tolerances: 1, added: 1, removed: 1, moved: 0, datum_swaps: 1, face_swaps: 0 });
  assert.deepEqual(s.unmatched, { rules: ["Ø12 c/c 448: no two holes"], overrides: [] });
  assert.deepEqual(s.wall_flags, { before: 1, after: 3, new: ["b", "c"] });
  assert.deepEqual([s.misprints, s.unlinked, s.base_default], [0, 2, 22]);
  assert.deepEqual(s.rules.map((r) => [r.id, r.count, r.cc, r.datums]), [
    ["r_lowerpair", 2, "met", ["from the bottom edge"]], ["r_backpanel", 1, null, ["from the rear edge"]], ["r_top", 0, null, []], ["r_base", 0, null, []],
  ]);
  assert.ok(!JSON.stringify(s.rules).includes("places") && !JSON.stringify(s.rules).includes("taken"), "no hole places in the stored row");
  assert.deepEqual(s.shadowed, [{ rule_id: "r_backpanel", rule: "Back panel fixing", at: at3, kind: "dia", text: "Ø8 at (569, 800) · 8" }]);
  assert.deepEqual(s.effect.map((e) => [e.text, e.tone]), [
    ["Lower pair: 1 now c/c", ""], ["Back panel fixing: 1 now from the rear edge", ""], ["Top fixing: takes 0", "warn"],
    ["Rear column: c/c 96 not met at 811 up", "warn"], ["1 tolerance changed", ""],
    ["3 → 4 sheets", ""], ["base default 22", ""], ["1 unmatched", "warn"], ["+2 wall flags", "warn"], ["kept by this drawing 1", ""],
  ]);
  assert.equal(s.effect.at(-1).title, "Ø8 at (569, 800) · 8");
  assert.ok(!s.effect.some((e) => /A Base rule/.test(e.text)), "what another level's rule takes is not this change's news");
  assert.deepEqual(s.fingerprint, fp);
  assert.deepEqual(s.artifacts, SHEETS);
  assert.deepEqual(s.before, { verify_ok: true, exit: 0, dimension_list_sha256: SHA("d"), failure: null });
  assert.equal(s.candidate.verify.wall_flags, 3);
  assert.ok(JSON.stringify(s).length < 4000, "compact");
  assert.ok(!/geometry/.test(JSON.stringify(s.effect)), "never the word geometry in the Effect");
});

test("previewSummary: no difference, a named failure, a part without a drawing, rows not read", () => {
  const same = { ...side(WANT.before), dimension_list_sha256: SHA("d"), sheets: 3, n: 1 };
  const nd = RJC.previewSummary({ result: { sheets_identical: true, before: same, candidate: { ...same, rules: [] } }, beforeRows: [dim("H1", "pos_y", 1)], afterRows: [dim("H1", "pos_y", 1)] });
  assert.equal(nd.no_difference, true);
  assert.deepEqual(nd.effect, [{ text: "No difference", tone: "muted" }]);
  const fail = RJC.previewSummary({ result: { before: null, candidate: { exit: 4, verify_ok: false, failure: "cannot tell the inside face: 40 / 38", failure_kind: "edges" } }, beforeRows: null, afterRows: null });
  assert.deepEqual([fail.verdict, fail.failure_kind, fail.counts, fail.no_difference], ["failure", "edges", null, null]);
  assert.deepEqual(fail.effect, [{ text: "cannot tell the inside face: 40 / 38", tone: "warn" }]);
  const part = RJC.previewSummary({ result: { before: null, sheets_identical: null, candidate: { exit: 0, verify_ok: true, n: 354, sheets: 4, base_default: 22, rules: [] } }, beforeRows: null, afterRows: Array.from({ length: 354 }, (_, i) => dim(`H${i}`, "pos_y", i)) });
  assert.deepEqual(part.rows, { before: null, after: 354 });
  assert.equal(part.no_difference, null, "one side: nothing to compare, neither no difference nor changed");
  // Sheets that differ with equal dimension lists (a general tolerance, printed in the title block alone) are a difference.
  const tol = RJC.previewSummary({ result: { sheets_identical: false, before: same, candidate: { ...same, rules: [] } }, beforeRows: [dim("H1", "pos_y", 1)], afterRows: [dim("H1", "pos_y", 1)] });
  assert.equal(tol.no_difference, false);
  assert.deepEqual(tol.effect, [{ text: "Sheet layout differs", tone: "" }]);
  assert.deepEqual(part.effect, [{ text: "base default 22", tone: "" }]);
  assert.equal(part.wall_flags.before, null);
  const unread = RJC.previewSummary({ result: { sheets_identical: false, before: { ...same, n: 233 }, candidate: { ...same, n: 233, dimension_list_sha256: SHA("e") } }, beforeRows: null, afterRows: [dim("H1", "pos_y", 1)] });
  assert.equal(unread.counts, null, "null = rows not read");
  assert.deepEqual(unread.rows, { before: 233, after: 1 });
  assert.deepEqual(unread.effect, [{ text: "Sheet layout differs", tone: "" }]);
});

test("previewCounts, coverageOf and their words", () => {
  const rows = [
    { state: "fresh", verdict: "pass", kind: "drawing", no_difference: false },
    { state: "fresh", verdict: "fail", kind: "drawing", no_difference: true },
    { state: "fresh", verdict: "failure", kind: "part", no_difference: false },
    { state: "skipped", kind: "drawing" }, { state: "running", kind: "part" }, { state: "queued", kind: "part" },
    { state: "stale", kind: "drawing" }, { state: "not_previewed", kind: "part" }, { state: "failed", kind: "part" }, { state: "cancelled", kind: "part" },
  ];
  const c = RJC.previewCounts(rows);
  assert.deepEqual(c, { rows: 10, previewed: 3, drawings: 2, parts: 1, pass: 1, fail: 1, failure: 1, skipped: 1, not_previewed: 4, running: 2, changed: 1, no_difference: 1, no_drawing: 6 }, "a part without a drawing is never changed");
  // §5.1's own example: two drawings that changed and Side Panel Shared without a drawing read "Changed 2 · No drawing 1".
  const ex = RJC.previewCounts([
    { state: "fresh", verdict: "pass", kind: "drawing", no_difference: false }, { state: "fresh", verdict: "pass", kind: "drawing", no_difference: false },
    { state: "fresh", verdict: "pass", kind: "part", no_difference: null },
  ]);
  assert.deepEqual([ex.changed, ex.no_drawing, ex.no_difference], [2, 1, 0]);
  // A type whose drawings read no difference, with one part without a drawing: nothing changed.
  assert.equal(RJC.previewCounts([{ state: "fresh", verdict: "pass", kind: "drawing", no_difference: true }, { state: "fresh", verdict: "pass", kind: "part", no_difference: false }]).changed, 0);
  const cov = RJC.coverageOf({ counts: c, groups: [{ part_type_id: "T1", name: "Side panel", rows: 1, previewed: 1, fail: 0 }, { part_type_id: null, name: "No part type", rows: 9, previewed: 4, fail: 1 }], sampled: true, confirm: ["fail", "not_all"], baseVersion: 3, drafts: 2, released: 0, at: "2026-11-28T10:00:00.000Z" });
  assert.deepEqual(Object.keys(cov), ["v", "rows", "previewed", "drawings", "parts", "pass", "fail", "failure", "skipped", "not_previewed", "changed", "sampled", "groups", "confirm", "base_version", "drafts", "released", "at"]);
  assert.equal(RJC.coverageWords(cov), "3 of 10");
  assert.equal(RJC.previewedWords(cov), "3 of 10 · 2 drawings · 1 part without a drawing · No part type 4 of 9");
  assert.equal(RJC.previewedWords(RJC.coverageOf({ counts: { rows: 3, previewed: 3, drawings: 2, parts: 1 } })), "3 of 3 · 2 drawings · 1 part without a drawing");
  assert.equal(RJC.coverageWords(null), null);
});

test("saveConfirmReasons: each reason, their order, and the words", () => {
  const full = { rows: 3, previewed: 3, fail: 0, failure: 0 };
  assert.deepEqual(RJC.saveConfirmReasons({ counts: full, nothing: [], catchDiffers: 0 }), []);
  assert.deepEqual(RJC.saveConfirmReasons({ counts: { ...full, fail: 1 } }), ["fail"]);
  assert.deepEqual(RJC.saveConfirmReasons({ counts: { ...full, failure: 1 } }), ["fail"]);
  assert.deepEqual(RJC.saveConfirmReasons({ counts: { ...full, previewed: 2 } }), ["not_all"]);
  assert.deepEqual(RJC.saveConfirmReasons({ counts: full, nothing: [{ id: "r", name: "Lower pair" }] }), ["takes_nothing"]);
  assert.deepEqual(RJC.saveConfirmReasons({ counts: full, catchDiffers: 1 }), ["catch_differs"]);
  assert.deepEqual(RJC.saveConfirmReasons({ counts: { rows: 3, previewed: 2, fail: 1 }, nothing: [{ id: "r" }], catchDiffers: 2 }), ["fail", "not_all", "takes_nothing", "catch_differs"]);
  const ctx = { counts: { rows: 3, previewed: 2, fail: 1, failure: 0 }, nothing: [{ name: "Lower pair" }], catchDiffers: 1 };
  assert.equal(RJC.confirmReasonWords("fail", ctx), "1 row fails");
  assert.equal(RJC.confirmReasonWords("fail", { counts: { fail: 1, failure: 1 } }), "2 rows fail");
  assert.equal(RJC.confirmReasonWords("not_all", ctx), "2 of 3 previewed");
  assert.equal(RJC.confirmReasonWords("takes_nothing", ctx), "Lower pair takes nothing");
  assert.equal(RJC.confirmReasonWords("catch_differs", ctx), "Catch differs on 1 part");
});

test("rulesTakingNothing: 0 in every fresh row; none without a fresh row", () => {
  const rules = [{ id: "a", name: "Lower pair" }, { id: "b", name: "Top fixing" }, { id: "c", name: "Unseen" }];
  assert.deepEqual(RJC.rulesTakingNothing([], rules), []);
  assert.deepEqual(RJC.rulesTakingNothing([
    { rules: [{ id: "a", count: 0 }, { id: "b", count: 0 }] }, { rules: [{ id: "a", count: 0 }, { id: "b", count: 2 }] }, { rules: [] },
  ], rules), [{ id: "a", name: "Lower pair" }]);
});

test("saveChecks: every branch, in order", () => {
  const ok = {
    sandbox: { state: "put_forward", rev: 4, body_sha256: SHA("b"), level: "type" }, askedRev: 4, rebuiltSha: SHA("b"),
    pointers: { type: "t1", base: "b3" }, started: { type: "t1", base: "b3" }, currentBodySha: SHA("a"), emptyBody: false,
    counts: { rows: 3, previewed: 3 }, running: 0, rowsTotal: 3, confirmName: "Side panel", confirmGiven: "", reasons: [], typeName: "Side panel",
  };
  assert.deepEqual(RJC.saveChecks(ok), { ok: true });
  assert.deepEqual(RJC.saveChecks({ ...ok, sandbox: { ...ok.sandbox, state: "sandbox" }, askedRev: 1 }), { status: 409, error: "The sandbox is not put forward" });
  assert.deepEqual(RJC.saveChecks({ ...ok, askedRev: 3, rebuiltSha: SHA("c") }), { status: 409, error: "The sandbox changed meanwhile; reload it", conflict: true });
  assert.deepEqual(RJC.saveChecks({ ...ok, rebuiltSha: SHA("c"), pointers: { type: "t2", base: "b3" } }), { status: 409, error: "Preview again", reason: "The rules changed after they were built" });
  assert.deepEqual(RJC.saveChecks({ ...ok, pointers: { type: "t2", base: "b4" } }), { status: 409, error: "Preview again", reason: "Side panel has a newer version" });
  assert.deepEqual(RJC.saveChecks({ ...ok, pointers: { type: "t1", base: "b4" }, currentBodySha: SHA("b") }), { status: 409, error: "Preview again", reason: "The Base has a newer version" });
  assert.deepEqual(RJC.saveChecks({ ...ok, sandbox: { ...ok.sandbox, level: "base" }, pointers: { type: null, base: "b4" }, started: { type: null, base: "b3" } }),
    { status: 409, error: "Preview again", reason: "The Base has a newer version" });
  // No change beats "Preview first" and a running preview.
  assert.deepEqual(RJC.saveChecks({ ...ok, currentBodySha: SHA("b"), counts: { rows: 3, previewed: 0 }, running: 2 }), { no_change: true });
  assert.deepEqual(RJC.saveChecks({ ...ok, currentBodySha: null, emptyBody: true, pointers: { type: null, base: "b3" }, started: { type: null, base: "b3" }, counts: { rows: 3, previewed: 0 } }), { no_change: true });
  assert.deepEqual(RJC.saveChecks({ ...ok, running: 1 }), { status: 409, error: "The preview is still running" });
  assert.deepEqual(RJC.saveChecks({ ...ok, counts: { rows: 3, previewed: 0 } }), { status: 409, error: "Preview first" });
  assert.deepEqual(RJC.saveChecks({ ...ok, counts: { rows: 0, previewed: 0 }, rowsTotal: 0 }), { ok: true }, "a type with no part with CAD saves without a row");
  // Every row one the register stops (rowsTotal = the rows that CAN be drawn = 0): not "Preview first" for ever, the Confirm row.
  const stopped = { ...ok, counts: RJC.previewCounts([{ kind: "drawing", state: "skipped" }]), rowsTotal: 0 };
  assert.deepEqual(RJC.saveConfirmReasons({ counts: stopped.counts }), ["not_all"]);
  assert.deepEqual(RJC.saveChecks({ ...stopped, reasons: ["not_all"] }), { status: 400, error: "Type Side panel to confirm" });
  assert.deepEqual(RJC.saveChecks({ ...stopped, reasons: ["not_all"], confirmGiven: "Side panel" }), { ok: true });
  assert.equal(RJC.confirmReasonWords("not_all", { counts: stopped.counts }), "0 of 1 previewed");
  // A row that can be drawn and was not (skipped by the pump at run time, or two of three stopped) still asks for a preview.
  assert.deepEqual(RJC.saveChecks({ ...ok, counts: { rows: 3, previewed: 0, skipped: 2 }, rowsTotal: 1, reasons: ["not_all"], confirmGiven: "Side panel" }), { status: 409, error: "Preview first" });
  assert.deepEqual(RJC.saveChecks({ ...ok, counts: { rows: 1, previewed: 0, skipped: 1 }, rowsTotal: 1, reasons: ["not_all"], confirmGiven: "Side panel" }), { status: 409, error: "Preview first" });
  assert.deepEqual(RJC.saveChecks({ ...ok, reasons: ["fail"] }), { status: 400, error: "Type Side panel to confirm" });
  assert.deepEqual(RJC.saveChecks({ ...ok, reasons: ["fail"], confirmGiven: "Side panel" }), { ok: true });
  assert.deepEqual(RJC.saveChecks({ ...ok, sandbox: { ...ok.sandbox, level: "base" }, pointers: { base: "b3" }, started: { base: "b3" }, reasons: ["not_all"], confirmName: "Base", confirmGiven: "base" }),
    { status: 400, error: "Type Base to confirm" });
  // The first Save of a type: no pointer, none started from.
  assert.deepEqual(RJC.saveChecks({ ...ok, pointers: { type: null, base: "b3" }, started: { type: null, base: "b3" }, currentBodySha: null }), { ok: true });
});

test("numbering, registration, origin words, lastSeen", () => {
  assert.equal(RJC.nextVersionNumber([]), 1);
  assert.equal(RJC.nextVersionNumber([{ version: 1 }, { version: 3 }, { version: 2 }]), 4);
  assert.equal(RJC.baseRegistration({ level: "legacy", hasVersions: true }), "open");
  assert.equal(RJC.baseRegistration({ level: "base", hasVersions: false }), "seed");
  assert.equal(RJC.baseRegistration({ level: "base", hasVersions: true }), "closed");
  assert.equal(RJC.BASE_CLOSED_REASON, "Change the Base on Drawing Templates");
  assert.equal(RJC.TYPE_CLOSED_REASON, "Change the part type on Drawing Templates");
  // The Base's catalogue row once the Base has a version: spared by a registration that does not name it, made again when gone.
  assert.deepEqual(RJC.registrationBaseGuard({ baseName: "flat_panel", baseHasVersions: true, baseRowExists: true }), { closed: true, spare: ["flat_panel"], recreate: false });
  assert.deepEqual(RJC.registrationBaseGuard({ baseName: "flat_panel", baseHasVersions: true, baseRowExists: false }), { closed: true, spare: ["flat_panel"], recreate: true });
  assert.deepEqual(RJC.registrationBaseGuard({ baseName: "flat_panel", baseHasVersions: false, baseRowExists: true }), { closed: false, spare: [], recreate: false }, "a Base without a version still follows the Mac's file");
  assert.deepEqual(RJC.registrationBaseGuard({ baseName: "flat_panel", baseHasVersions: false, baseRowExists: false }), { closed: false, spare: [], recreate: false });
  assert.deepEqual(RJC.registrationBaseGuard(), { closed: false, spare: [], recreate: false });
  const nums = { v1: 1 };
  assert.equal(RJC.versionOriginWords({ origin: "portal", change_id: "c", restored_from_version_id: "v1" }, { versionNumbers: nums }), "restored from v1");
  assert.equal(RJC.versionOriginWords({ origin: "portal", change_id: "c", base_version_id: "b4", note: "Base v3 → v4" }), "Base v3 → v4");
  assert.equal(RJC.versionOriginWords({ origin: "portal", change_id: "c", base_version_id: "b4", note: "Base v3 → v4 · 1 override dropped" }), "Base v3 → v4 · 1 override dropped");
  assert.equal(RJC.versionOriginWords({ origin: "portal", change_id: "c" }, { change: { origin: "drawing", seed_label: "side_panel_left" } }), "from side_panel_left");
  assert.equal(RJC.versionOriginWords({ origin: "portal", change_id: "c" }, { change: { origin: "drawing", seed_label: "RR-202609-X4VLYLQY", from_drawing_id: "d1" } }), "from …X4VLYLQY");
  assert.equal(RJC.versionOriginWords({ origin: "mac" }), "Mac");
  assert.equal(RJC.versionOriginWords({ origin: null }), "Mac");
  assert.equal(RJC.versionOriginWords({ origin: "portal", change_id: "c" }, { change: { origin: "page" } }), "Drawing Templates");
  assert.equal(RJC.versionOriginWords({ origin: "portal", promoted_from_drawing_id: "d" }), "from a drawing");
  assert.equal(RJC.lastSeen([{ updated_at: "2026-11-01T00:00:00Z" }, { updated_at: "2026-11-28T00:00:00Z", portal_owned: true }]), "2026-11-01T00:00:00.000Z");
  assert.equal(RJC.lastSeen([{ updated_at: "2026-11-28T00:00:00Z", portal_owned: true }]), null);
});

// ---------------------------------------------------------------------------
// template-rules-core
// ---------------------------------------------------------------------------
const rule = (id, name, more = {}) => ({ id, name, select: [{ t: "dia", D: 5 }], at_least: 0, measure: {}, ...more });
test("set_edge_band: applied, taken back, and in words", () => {
  assert.ok(TRC.RULE_OPS.includes("set_edge_band"));
  assert.deepEqual(TRC.checkRuleOp({ op: "set_edge_band", edge: "front", text: "ABS 1" }), []);
  assert.deepEqual(TRC.checkRuleOp({ op: "set_edge_band", edge: "front", text: null }), []);
  assert.equal(TRC.checkRuleOp({ op: "set_edge_band", edge: "inside", text: "x" }).length, 1);
  assert.equal(TRC.checkRuleOp({ op: "set_edge_band", edge: "front", text: " " }).length, 1);
  const on = TRC.applyRuleOps(TRC.emptyRuleBody(), [{ op: "set_edge_band", edge: "front", text: " ABS 1 " }]);
  assert.deepEqual(on.body.edge_band, { front: "ABS 1" });
  const off = TRC.applyRuleOps(on.body, [{ op: "set_edge_band", edge: "front", text: null }]);
  assert.deepEqual(Object.keys(off.body), ["rules", "edges"], "a body without a band keeps exactly its two keys");
  assert.deepEqual(TRC.describeRuleOps(TRC.emptyRuleBody(), [{ op: "set_edge_band", edge: "front", text: "ABS 1" }, { op: "set_edge_band", edge: "front", text: null }]),
    ["Edge band on the front edge: ABS 1", "Edge band on the front edge removed"]);
});

const BASE = {
  owner: "Rushroom AB", tolerances: { general: "ISO 2768-m", outline: "+0 -0.5" }, plan: { face_order: "bottom_up", bands: 2 },
  datums: { x: "min", y: "min", inside_face: "max", y_from_top_within: 0 }, features: [{ D: 5, axis: "Z", name: "" }], pairs: [{ D: 5, cc: 32 }],
  ctq: [{ a: { D: 8 }, b: { D: 5 }, within: 60, label: "CTQ" }], edge_band: { x_min: "EB 1" },
};
test("applyBaseOps: a rule operation leaves every other key byte-equal; a tolerance and the sheet order go through; a datum is refused", () => {
  assert.deepEqual([...TRC.BASE_SPEC_OPS], ["set_tolerance", "set_sheet_plan"]);
  const r = TRC.applyBaseOps(BASE, [{ op: "add_rule", rule: rule("r_lowerpair", "Lower pair") }]);
  assert.ok(r.body);
  for (const k of ["owner", "tolerances", "plan", "datums", "features", "pairs", "ctq", "edge_band"]) {
    assert.equal(JSON.stringify(r.body[k]), JSON.stringify(BASE[k]), `${k} moved`);
  }
  assert.deepEqual(Object.keys(r.body), [...Object.keys(BASE), "rules"], "only the key the operation writes is new");
  assert.equal(r.body.rules.length, 1);
  assert.equal(BASE.rules, undefined, "the input is not mutated");
  const band = TRC.applyBaseOps(BASE, [{ op: "set_edge_band", edge: "front", text: "ABS 1" }]);
  assert.deepEqual(band.body.edge_band, { x_min: "EB 1", front: "ABS 1" }, "what the stored key holds stays");
  const tol = TRC.applyBaseOps(BASE, [{ op: "set_tolerance", kind: "outline", tol: "+0 -0.3", reason: "tighter" }, { op: "set_sheet_plan", face_order: "top_down", reason: "x" }]);
  assert.equal(tol.body.tolerances.outline, "+0 -0.3");
  assert.deepEqual(tol.body.plan, { face_order: "top_down", bands: 2 });
  assert.equal(JSON.stringify(tol.body.datums), JSON.stringify(BASE.datums));
  assert.deepEqual(TRC.applyBaseOps(BASE, [{ op: "add_rule", rule: rule("r_lowerpair", "Lower pair") }, { op: "set_datum", axis: "x", side: "max", reason: "x" }]),
    { error: "Not a change the Base takes", index: 1 });
  assert.equal(TRC.applyBaseOps(BASE, [{ op: "remove_rule", id: "r_nothere" }]).index, 0);
});

test("describeBaseOps and replayBaseOps", () => {
  const ops = [{ op: "add_rule", rule: rule("r_lowerpair", "Lower pair") }, { op: "set_tolerance", kind: "outline", tol: "+0 -0.3", reason: "x" }, { op: "set_sheet_plan", face_order: "top_down", reason: "x" }];
  assert.deepEqual(TRC.describeBaseOps(BASE, ops), ["+ Lower pair", "Outline +0 / −0.5 → +0 / −0.3", "Face sheets bottom band first → top band first"]);
  const newer = { ...BASE, tolerances: { ...BASE.tolerances, outline: "+0 -0.4" } };
  const re = TRC.replayBaseOps(newer, ops, BASE);
  assert.deepEqual(re.kept, [0, 2]);
  assert.deepEqual(re.blocked.map((b) => [b.index, b.error]), [[1, "changed in the newer version as well"]]);
  assert.equal(re.body.tolerances.outline, "+0 -0.4");
  assert.equal(re.body.plan.face_order, "top_down");
  assert.deepEqual(TRC.replayBaseOps(BASE, ops, BASE).kept, [0, 1, 2]);
});

test("diffRuleBodies: each kind, a reorder alone, equal bodies", () => {
  const a = { rules: [rule("r_aaaaaa", "Back panel fixing", { measure: { tol: { pos: "±0.2" } } }), rule("r_bbbbbb", "Top fixing"), rule("r_cccccc", "Lower pair")] };
  assert.deepEqual(TRC.diffRuleBodies(a, a), []);
  assert.deepEqual(TRC.diffRuleBodies(a, { rules: [a.rules[0], a.rules[2], a.rules[1]] }), [{ text: "Order: Back panel fixing before Lower pair before Top fixing", kind: "reordered" }]);
  const b = {
    rules: [
      rule("r_aaaaaa", "Back panel fixing", { at_least: 2, select: [{ t: "dia", D: 8 }], measure: { across: "rear", tol: { pos: "±0.1" } }, specifics: "new", mates_with: "x" }),
      rule("r_cccccc", "Lower pairs"),
      rule("r_dddddd", "Foot bore", { select: [{ t: "dia", D: 12 }, { t: "drilled", v: "edge", edge: "bottom" }], measure: { callout: "foot bore" } }),
    ],
    edges: { front: { test: "nearest_class", D: 5 } }, edge_band: { front: "ABS 1" },
  };
  assert.deepEqual(TRC.diffRuleBodies(a, b), [
    { text: "+ Foot bore  Ø12, into the bottom edge · name \"foot bore\"", kind: "added" },
    { text: "− Top fixing", kind: "removed" },
    { text: "Back panel fixing  takes Ø5 → Ø8", kind: "changed" },
    { text: "Back panel fixing  at least 0 → 2", kind: "changed" },
    { text: "Back panel fixing  measured from the Base default → across from the rear edge", kind: "changed" },
    { text: "Back panel fixing  position ±0.2 → ±0.1", kind: "changed" },
    { text: "Back panel fixing  specifics changed", kind: "changed" },
    { text: "Back panel fixing: 1 other setting changed", kind: "changed" },
    { text: "Lower pairs  name Lower pair → Lower pairs", kind: "changed" },
    { text: "Front edge: as modelled → nearest the Ø5 holes", kind: "edges" },
    { text: "Edge band on the front edge: — → ABS 1", kind: "edges" },
  ]);
  assert.deepEqual(TRC.diffRuleBodies(null, 7), [], "never throws");
  assert.deepEqual(TRC.diffRuleBodies({ rules: "x" }, { rules: [null, 3] }), []);
});

test("compareTemplateVersions: the body's own lines, then one per rule; and diffTemplateBodies no longer counts a rule key", () => {
  const from = { ...BASE }, to = { ...BASE, tolerances: { ...BASE.tolerances, outline: "+0 -0.3" }, rules: [rule("r_aaaaaa", "Lower pair")], edges: { inside: { test: "as_modelled" } } };
  assert.deepEqual(TRC.compareTemplateVersions(from, to), ["Outline +0 / −0.5 → +0 / −0.3", "+ Lower pair  Ø5 · from the Base default", "Inside face: most blind holes → as modelled"]);
  assert.deepEqual(TRC.compareTemplateVersions(from, from), ["No differences."]);
  assert.deepEqual(DSC.diffTemplateBodies({ rules: [] }, { rules: [rule("r_aaaaaa", "x")], edges: {}, edge_band: { front: "a" }, off: ["r_b"] }), ["No differences."]);
  assert.deepEqual(DSC.diffTemplateBodies({ datums: { x: "min" } }, { datums: { x: "max" } }), ["1 other settings changed"], "a key that is not a rule key still counts");
});

test("describeRuleBody: the type's rules on its Base, as the engine composes them", () => {
  const base = { rules: [rule("r_base01", "Base one"), rule("r_base02", "Base two")] };
  const out = TRC.describeRuleBody({ rules: [rule("r_base02", "Base two, tighter"), rule("r_own001", "Own")], edge_band: { top: "ABS" } }, base);
  assert.deepEqual(out.rules.map((r) => [r.id, r.name, r.from, r.overrides]), [
    ["r_base01", "Base one", "base", false], ["r_base02", "Base two, tighter", "type", true], ["r_own001", "Own", "type", false],
  ]);
  assert.ok(out.rules.every((r) => typeof r.takes === "string" && typeof r.measured === "string"));
  assert.equal(out.edges.length, 3);
  assert.deepEqual(out.edge_band, [{ edge: "top", text: "ABS" }]);
});

test("ruleEffects: an entry belongs to the rule its after row names", () => {
  const at1 = hole(37, 100), at2 = hole(37, 132), at3 = hole(569, 800, 8), at4 = hole(41, 900);
  const before = [dim("H1", "pos_y", 100, { at: at1 }), dim("H2", "pos_y", 132, { at: at2 }), dim("H3", "pos_x", 569, { at: at3 }), dim("H4", "pos_x", 41, { at: at4 })];
  const after = [
    dim("H1", "pos_y", 100, { at: at1, tol: "±0.1", rule: "r_a" }), dim("H2", "cc", 32, { at: at2, rule: "r_a" }),
    dim("H3", "pos_x_far", 11, { at: at3, rule: "r_b" }), dim("H4", "pos_x", 41, { at: at4, rule: "r_b" }), dim("H4", "depth", 13, { at: at4, rule: "r_b" }),
  ];
  assert.deepEqual(TRC.ruleEffects(before, after, [{ id: "r_a", name: "Lower pair", count: 2, at_least: 2 }, { id: "r_b", name: "Back panel fixing", count: 2, at_least: 0 }, { id: "r_c", name: "Top fixing", count: 0, at_least: 1, short: true }]), [
    { id: "r_a", name: "Lower pair", now: [{ words: "c/c", n: 1 }], tolerances: 1, added: 0, takes: 2, at_least: 2, short: false, datum_swaps: 0, face_swaps: 0, rekinded: 1 },
    { id: "r_b", name: "Back panel fixing", now: [{ words: "from the rear edge", n: 1 }], tolerances: 0, added: 1, takes: 2, at_least: 0, short: false, datum_swaps: 1, face_swaps: 0, rekinded: 0 },
    { id: "r_c", name: "Top fixing", now: [], tolerances: 0, added: 0, takes: 0, at_least: 1, short: true, datum_swaps: 0, face_swaps: 0, rekinded: 0 },
  ]);
});

test("shadowedBy: a row of the drawing on a hole a rule takes, per kind family", () => {
  const rules = [{ id: "r_a", name: "A", taken: ["H1"], measure: { across: "rear", up: "top", thickness: "outside", cc: { dir: "up", must: "can" }, tol: { dia: "+0.1 -0", depth: "+1 -0" } } }];
  for (const kind of ["pos_x", "pos_x_far", "pos_y", "pos_y_top", "pos_t", "pos_t_far", "cc", "dia", "depth"]) {
    const got = TRC.shadowedBy([dim("H1", kind, 5, { level: "drawing" })], rules);
    assert.equal(got.length, 1, kind);
    assert.deepEqual([got[0].rule_id, got[0].rule, got[0].kind], ["r_a", "A", kind]);
  }
  assert.deepEqual(TRC.shadowedBy([dim("H1", "pos_y", 5, { level: "drawing" })], [{ id: "r_a", name: "A", taken: ["H1"], measure: { across: "rear" } }]), [], "a kind the rule does not set");
  assert.deepEqual(TRC.shadowedBy([dim("H2", "pos_x", 5, { level: "drawing" })], rules), [], "a hole the rule does not take");
  assert.deepEqual(TRC.shadowedBy([dim("H1", "pos_x", 5, { level: "type" })], rules), [], "not the drawing's own");
  assert.equal(TRC.shadowedBy([dim("H1", "cc", 32, { level: "drawing", at: hole(37, 58.5) })], rules)[0].text, "Ø5 at (37, 58.5) · c/c 32");
});

test("effectWords: each segment, the order, a failure alone, no difference and what the drawing keeps", () => {
  assert.deepEqual(TRC.effectWords({ verdict: "failure", failure: "rear edge not found", effects: [{ name: "x", now: [{ words: "c/c", n: 1 }] }], moved: 3 }), [{ text: "rear edge not found", tone: "warn" }]);
  const kept = [{ text: "Ø5 at (37, 58.5) · c/c 32" }];
  assert.deepEqual(TRC.effectWords({ verdict: "pass", noDifference: true, moved: 4, baseDefault: 22, shadowed: kept }),
    [{ text: "No difference", tone: "muted" }, { text: "kept by this drawing 1", tone: "", title: "Ø5 at (37, 58.5) · c/c 32" }]);
  const all = TRC.effectWords({
    verdict: "pass", noDifference: false,
    effects: [
      { name: "Lower pair", now: [{ words: "c/c", n: 4 }], takes: 4, at_least: 0 },
      { name: "Top fixing", now: [{ words: "from the top edge", n: 2 }], takes: 2, at_least: 0 },
      { name: "Free rule", now: [], takes: 0, at_least: 0 }, { name: "Needed rule", now: [], takes: 0, at_least: 2, short: true },
      { name: "Short rule", now: [], takes: 1, at_least: 2, short: true },
    ],
    shallBe: ["Rear column: c/c 96 not met at 811 up"],
    diffHead: [{ text: "233 → 233", warn: false }, { text: "12 tolerances changed", warn: false }, { text: "0 values changed", warn: false }],
    moved: 4, sheets: { before: 3, after: 4 }, baseDefault: 22, unmatchedNew: 1, wallFlags: { before: 5, after: 40 }, shadowed: kept, sheetsIdentical: false,
  });
  assert.deepEqual(all.map((e) => [e.text, e.tone]), [
    ["Lower pair: 4 now c/c", ""], ["Top fixing: 2 now from the top edge", ""], ["Free rule: takes 0", ""], ["Needed rule: takes 0", "warn"],
    ["Short rule: takes 1, at least 2", "warn"], ["Rear column: c/c 96 not met at 811 up", "warn"], ["12 tolerances changed", ""],
    ["4 moved", ""], ["3 → 4 sheets", ""], ["base default 22", ""], ["1 unmatched", "warn"], ["+35 wall flags", "warn"], ["kept by this drawing 1", ""],
  ]);
  assert.deepEqual(TRC.effectWords({ verdict: "pass", sheetsIdentical: false, wallFlags: { before: 5, after: 5 } }), [{ text: "Sheet layout differs", tone: "" }]);
  assert.deepEqual(TRC.effectWords({ verdict: "pass", sheetsIdentical: false, moved: 2 }), [{ text: "2 moved", tone: "" }], "said only when nothing above says why");
  assert.deepEqual(TRC.effectWords({ verdict: "pass", wallFlags: { before: 9, after: 3 } }), [], "wall flags only when the count rises");
});

test("catchDiffers: a rule's drawn count against its caught count", () => {
  const part = { status: "ok", rules: [{ id: "r_a", taken: ["H1", "H2"] }], base_default: [] };
  assert.equal(TRC.catchDiffers([{ id: "r_a", count: 2 }], part), false);
  assert.equal(TRC.catchDiffers([{ id: "r_a", count: 1 }], part), true);
  assert.equal(TRC.catchDiffers([{ id: "r_a", count: 1 }], null), false, "the part is not in the catch");
  assert.equal(TRC.catchDiffers([{ id: "r_other", count: 1 }], part), false);
});

test("overridesOfRemovedBaseRules and fanOutPlan", () => {
  const before = { rules: [rule("r_base01", "One"), rule("r_base02", "Two")] }, after = { rules: [rule("r_base01", "One")] };
  const types = [
    { part_type_id: "T1", name: "side_panel", title: "Side panel", current: { id: "t1v1", version: 1, body: { rules: [rule("r_base02", "Two, own"), rule("r_own001", "Own")], edges: {} } } },
    { part_type_id: "T2", name: "shelf", title: "Shelf", current: null },
    { part_type_id: "T3", name: "door", title: "Door", current: { id: "t3v4", version: 4, body: { rules: [] } } },
  ];
  const listed = TRC.overridesOfRemovedBaseRules(before, after, types.map((t) => ({ part_type_id: t.part_type_id, name: t.title, body: t.current?.body })));
  assert.deepEqual(listed, [{ part_type_id: "T1", type: "Side panel", rule_id: "r_base02", rule: "Two, own" }]);
  assert.deepEqual(TRC.overridesOfRemovedBaseRules(before, before, []), []);
  const plan = TRC.fanOutPlan({ baseFrom: 3, baseTo: 4, types, drop: [{ part_type_id: "T1", rule_id: "r_base02" }] });
  assert.deepEqual(plan.map((p) => [p.part_type_id, p.name, p.from, p.version, p.note, p.body.rules.map((r) => r.id)]), [
    ["T1", "side_panel", { id: "t1v1", version: 1 }, 2, "Base v3 → v4 · 1 override dropped", ["r_own001"]],
    ["T3", "door", { id: "t3v4", version: 4 }, 5, "Base v3 → v4", []],
  ]);
  const same = TRC.fanOutPlan({ baseFrom: 3, baseTo: 4, types });
  assert.equal(JSON.stringify(same[0].body), JSON.stringify(types[0].current.body), "the body is unchanged");
  assert.equal(types[0].current.body.rules.length, 2, "the input is not mutated");
});

// ---- legacyToRules ---------------------------------------------------------
const LEFT_PATCH = {
  v: 1, base: { name: "flat_panel", version: 1 },
  datums: { inside_face: "max", y_from_top_within: 60 },
  edge_names: { x_min: "front edge", x_max: "rear edge" },
  edge_band: { x_min: "EB 1.2 R1", x_max: "EB 0.8 R0.5", y_min: "EB 0.8 R0.5", y_max: "EB 0.8 R0.5" },
  tolerances: { edge_bore_depth: "+1 -0" },
  features: [
    { D: 5, axis: "Z", name: "" }, { D: 8, axis: "Z", name: "", dia_tol: "+0.05 -0", only_at: [[11, 16]] },
    { D: 12, axis: "Y", name: "foot bore", depth_tol: "+1 -0" },
  ],
  pairs: [{ D: 5, cc: 32 }, { D: 8, cc: 96 }],
  ctq: [{ a: { D: 8, column: "rearmost" }, b: { D: 5, column: "rearmost" }, within: 60, label: "CTQ" }],
  overrides: [],
};
const SIDES = { x_min: "front", x_max: "rear", y_min: "bottom", y_max: "top" };
test("legacyToRules: one to one and class-wide, every op applies, the ids repeat", () => {
  const out = TRC.legacyToRules(LEFT_PATCH, { sides: SIDES });
  assert.deepEqual(TRC.legacyToRules(LEFT_PATCH, { sides: SIDES }), out, "the same input gives the same ops");
  for (const op of out.ops) assert.deepEqual(TRC.checkRuleOp(op), [], JSON.stringify(op));
  const applied = TRC.applyRuleOps(TRC.emptyRuleBody(), out.ops);
  assert.equal(applied.ok, true);
  const words = applied.body.rules.map((r) => { const d = TRC.describeRule(r); return `${d.name} | ${d.takes} | ${d.measured}`; });
  assert.deepEqual(words, [
    "Ø5 c/c 32 | Ø5, in a face | c/c 32 up, pairs, can be",
    "Ø8 c/c 96 | Ø8, in a face | c/c 96 up, pairs, can be",
    "Foot bore, bottom edge | Ø12, into the bottom edge | depth +1 -0 · name \"foot bore\"",
    "Foot bore, top edge | Ø12, into the top edge | depth +1 -0 · name \"foot bore\"",
    "Within 60 of the top edge | in a face, within 60 of the top edge | up from the top edge",
    "CTQ Ø8 to Ø5 | Ø8, in the column nearest the rear edge | CTQ to the nearest Ø5, in the column nearest the rear edge, within 60 in height",
  ]);
  assert.deepEqual(applied.body.edge_band, { front: "EB 1.2 R1", rear: "EB 0.8 R0.5", bottom: "EB 0.8 R0.5", top: "EB 0.8 R0.5" });
  assert.ok(applied.body.rules.every((r) => TRC.RULE_ID.test(r.id)));
  assert.equal(new Set(applied.body.rules.map((r) => r.id)).size, 6);
  assert.deepEqual(out.dropped, [
    { what: "Ø5 c/c 32 in an edge", why: "the rule pairs holes in a face only" },
    { what: "Ø8 c/c 96 in an edge", why: "the rule pairs holes in a face only" },
    { what: "Ø5 holes", why: "nothing a rule says" },
    { what: "Ø8 holes", why: "one hole by coordinate" },
    { what: "the inside face", why: "found per part" },
    { what: "edge names", why: "an edge is named by its word" },
    { what: "1 tolerance line", why: "stays on the drawing" },
  ]);
});

test("legacyToRules lists what a row or the source holds that no rule says: about, on, extra keys, tolerances, tables", () => {
  // The shape of specs/doors_m.yaml: two Ø10 about a Ø35 cup is not "every Ø10 pair".
  const doors = TRC.legacyToRules({
    title: "DOOR M", parts: [{}, {}], change: ["x"], date: "2026-11-24",
    pairs: [{ D: 10, cc: 52, about: { D: 35 } }], features: [{ D: 35, axis: "Z", name: "cup", depth_tol: "+0.2 -0" }],
    datums: { x: "min", y: "min", inside_face: "min" }, tables: [{ rows: [] }], tolerances: { hole_depth: "+1 -0", general: "ISO 2768-m" },
    views: [{}, {}], sheets: [{}],
  }, { sides: SIDES });
  assert.deepEqual(doors.ops.map((o) => o.rule.name), ["Cup"], "no Ø10 rule: a wider one would be a guess");
  assert.deepEqual(doors.dropped, [
    { what: "Ø10 c/c 52 about Ø35", why: "a pair about another hole is not a rule yet" },
    { what: "the inside face", why: "found per part" },
    { what: "1 variant table", why: "not read" },
    { what: "2 tolerance lines", why: "set on the Base" },
    { what: "2 view settings of the drawing", why: "stays on the drawing" },
    { what: "1 sheet settings of the drawing", why: "stays on the drawing" },
  ]);
  // "in a face" carries exactly; a plain pair also pairs edge holes today, which is listed.
  const plain = TRC.legacyToRules({ pairs: [{ D: 8, cc: 32 }] }), face = TRC.legacyToRules({ pairs: [{ D: 8, cc: 32, on: "face" }] });
  assert.deepEqual(plain.ops, face.ops);
  assert.deepEqual(plain.dropped, [{ what: "Ø8 c/c 32 in an edge", why: "the rule pairs holes in a face only" }]);
  assert.deepEqual(face.dropped, []);
  assert.deepEqual(TRC.legacyToRules({ pairs: [{ D: 8, cc: 32, on: "edge" }, { D: 5, cc: 32, on: "face", min: 3 }] }).dropped,
    [{ what: "Ø8 c/c 32", why: "not read" }, { what: "Ø5 c/c 32: 1 other setting", why: "not read" }]);
  // A CTQ row's extra keys are listed; the rule is still made.
  const ctq = TRC.legacyToRules({ ctq: [{ a: { D: 8, column: "rearmost", axis: "Z" }, b: { D: 5 }, within: 60, tol: "±0.1" }] });
  assert.equal(ctq.ops.length, 1);
  assert.deepEqual(ctq.dropped, [{ what: "CTQ Ø8 to Ø5: 2 other settings", why: "not read" }]);
  // An unknown key reaches the list as a count, never by its name; an empty one not at all.
  assert.deepEqual(TRC.legacyToRules({ plan: { face_order: "top_down" }, grooves: [1, 2], foo: "x", bar: {}, baz: [] }).dropped,
    [{ what: "1 sheet plan setting", why: "not read" }, { what: "2 other settings", why: "not read" }]);
});

test("legacyToRules reads face or edge from the part's thickness axis, and datums by the part's own in-plane axes", () => {
  // A part modelled upright: front/rear on x, bottom/top on z, thickness y.
  const upright = TRC.sidesFromEdges({ front: "x_min", rear: "x_max", bottom: "z_min", top: "z_max", inside: "y_max", outside: "y_min" });
  assert.deepEqual(upright, { x_min: "front", x_max: "rear", z_min: "bottom", z_max: "top" });
  const out = TRC.legacyToRules({
    features: [{ D: 8, axis: "Z", name: "dowel", dia_tol: "+0.05 -0" }, { D: 5, axis: "Y", name: "pin" }],
    edge_band: { z_max: "EB 1", y_max: "EB 2" }, datums: { y: "max", y_from_top_within: 60 },
  }, { sides: upright });
  assert.deepEqual(out.ops.filter((o) => o.op === "add_rule").map((o) => [o.rule.name, JSON.stringify(o.rule.select)]), [
    ["Dowel, bottom edge", '[{"t":"dia","D":8},{"t":"drilled","v":"edge","edge":"bottom"}]'],
    ["Dowel, top edge", '[{"t":"dia","D":8},{"t":"drilled","v":"edge","edge":"top"}]'],
    ["Pin", '[{"t":"dia","D":5},{"t":"drilled","v":"face"}]'],
    // y of a patch is the second in-plane model axis (z here): its max is the top edge, so the band lies at the bottom.
    ["From the top edge", '[{"t":"drilled","v":"face"}]'],
    ["Within 60 of the bottom edge", '[{"t":"drilled","v":"face"},{"t":"place","edge":"bottom","op":"within","v":60}]'],
  ]);
  assert.deepEqual(out.ops.filter((o) => o.op === "set_edge_band"), [{ op: "set_edge_band", edge: "top", text: "EB 1" }]);
  assert.deepEqual(out.dropped, [{ what: "edge band EB 2", why: "not on an edge a type names" }]);
  // Without the part's edges no class is called a face class: every one is listed.
  const blind = TRC.legacyToRules({ features: [{ D: 8, axis: "Z", name: "dowel" }, { D: 5, axis: "X", name: "pin" }] });
  assert.deepEqual(blind.ops, []);
  assert.deepEqual(blind.dropped.map((d) => d.why), ["edges not known for this part", "edges not known for this part"]);
  // An `inside` that is not on the third letter, or edges that make no frame, are no sides.
  assert.equal(TRC.sidesFromEdges({ front: "x_min", rear: "x_max", bottom: "z_min", top: "z_max", inside: "z_max" }), null);
  assert.equal(TRC.sidesFromEdges({ front: "x_min", rear: "y_max", bottom: "z_min", top: "z_max" }), null);
  assert.equal(TRC.sidesFromEdges({ front: "x_min", rear: "x_max", bottom: "x_min", top: "x_max" }), null);
});

test("legacyToRules: the band near the far edge lies at the edge that is not the up datum", () => {
  const rules = (src, sides) => TRC.legacyToRules(src, sides ? { sides } : {}).ops.map((o) => [o.rule.name, o.rule.measure, o.rule.select.find((t) => t.t === "place")?.edge ?? null]);
  // y: max with the usual sides: the datum is the top edge, so the band is the BOTTOM one, measured from the bottom.
  assert.deepEqual(rules({ datums: { y: "max", y_from_top_within: 60 } }, SIDES), [
    ["From the top edge", { up: "top" }, null], ["Within 60 of the bottom edge", { up: "bottom" }, "bottom"],
  ]);
  // The same patch on a part whose y max is its bottom: the top band, and no datum rule (bottom is the default).
  assert.deepEqual(rules({ datums: { y: "max", y_from_top_within: 60 } }, { x_min: "front", x_max: "rear", y_min: "top", y_max: "bottom" }), [
    ["Within 60 of the top edge", { up: "top" }, "top"],
  ]);
  // y: max with no edges: neither the band nor the datum is guessed.
  const blind = TRC.legacyToRules({ datums: { y: "max", y_from_top_within: 60 } });
  assert.deepEqual(blind.ops, []);
  assert.deepEqual(blind.dropped, [{ what: "the up datum", why: "edges not known for this part" }, { what: "holes within 60 of the far edge", why: "edges not known for this part" }]);
  // y: min or absent: as before, the top band (the ids of every stored seed stay).
  for (const d of [{ y_from_top_within: 60 }, { y: "min", y_from_top_within: 60 }]) {
    assert.deepEqual(rules({ datums: d }, SIDES), [["Within 60 of the top edge", { up: "top" }, "top"]]);
    assert.deepEqual(rules({ datums: d }), d.y ? [["Within 60 of the top edge", { up: "top" }, "top"]] : [["Within 60 of the top edge", { up: "top" }, "top"]]);
  }
  assert.deepEqual(TRC.legacyToRules({ datums: { y: "mid", y_from_top_within: 60 } }, { sides: SIDES }).dropped.map((x) => x.why), ["not read", "not read"]);
});

test("Compare is over every key: pairs, hole classes and relations of today's form, and a Base rule switched off", () => {
  const b = { tolerances: { general: "ISO 2768-m" }, pairs: [{ D: 5, cc: 32 }], features: [{ D: 12, axis: "Y", name: "foot bore" }], ctq: [{ a: { D: 8 }, b: { D: 5 }, within: 60, label: "CTQ" }] };
  assert.deepEqual(TRC.compareTemplateVersions(b, b), ["No differences."]);
  assert.deepEqual(TRC.compareTemplateVersions(b, { ...b, pairs: [{ D: 5, cc: 64 }] }), ["+ pair Ø5 c/c 64", "− pair Ø5 c/c 32"]);
  assert.deepEqual(TRC.compareTemplateVersions(b, { ...b, pairs: [...b.pairs, { D: 10, cc: 52, about: { D: 35 } }] }), ["+ pair Ø10 c/c 52 about Ø35"]);
  assert.deepEqual(TRC.compareTemplateVersions(b, { ...b, features: [] }), ["− hole class Ø12 foot bore"]);
  assert.deepEqual(TRC.compareTemplateVersions(b, { ...b, ctq: [] }), ["− relation CTQ Ø8 to Ø5 within 60"]);
  assert.deepEqual(TRC.compareTemplateVersions({ pairs: [{ D: 5, cc: 32 }, { D: 8, cc: 96 }] }, { pairs: [{ D: 8, cc: 96 }, { D: 5, cc: 32 }] }), ["Pairs in another order"]);
  const rule = { id: "r_aaaaaaaaaaaa", name: "Pins", at_least: 0, select: [{ t: "dia", D: 5 }], measure: { callout: "pin" } };
  assert.deepEqual(TRC.compareTemplateVersions({ rules: [rule] }, { rules: [rule], off: ["r_aaaaaaaaaaaa"] }), ["Base rule Pins switched off"]);
  assert.deepEqual(TRC.compareTemplateVersions({ rules: [rule], off: ["r_aaaaaaaaaaaa"] }, { rules: [rule] }), ["Base rule Pins switched on again"]);
  assert.deepEqual(TRC.diffLegacyRows(null, undefined), []);
});

test("legacyToRules without the part's edges: a hole class in an edge and the bands are listed, never guessed", () => {
  const out = TRC.legacyToRules(LEFT_PATCH);
  const why = (w) => out.dropped.filter((d) => d.why === w).map((d) => d.what);
  assert.deepEqual(why("edges not known for this part"), ["Ø12 holes \"foot bore\"", "edge band EB 0.8 R0.5", "edge band EB 1.2 R1", "edge band EB 0.8 R0.5", "edge band EB 0.8 R0.5"]);
  assert.equal(out.ops.filter((o) => o.op === "set_edge_band").length, 0);
  assert.equal(out.ops.length, 4, "the two pairs, the top band, the CTQ");
  assert.deepEqual(why("the rule pairs holes in a face only"), ["Ø5 c/c 32 in an edge", "Ø8 c/c 96 in an edge"]);
  // A datum side by the word of its edge; the default edges need no rule.
  const far = TRC.legacyToRules({ datums: { x: "max", y: "min" } }, { sides: SIDES });
  assert.deepEqual(far.ops.map((o) => [o.rule.name, o.rule.measure]), [["From the rear edge", { across: "rear" }]]);
  assert.deepEqual(TRC.legacyToRules({ datums: { x: "max" } }).dropped, [{ what: "the across datum", why: "edges not known for this part" }]);
  assert.deepEqual(TRC.legacyToRules({ overrides: [{ kind: "dia" }], features: [{ D: 5, axis: "Q", name: "x" }], pairs: [{ D: 5 }] }).dropped.map((d) => d.why), ["not read", "not read", "stays on the drawing"]);
  // A class along Z is a face class only on a part whose thickness is Z, which only its edges tell: listed without them.
  assert.deepEqual(TRC.legacyToRules({ features: [{ D: 8, axis: "Z", name: "dowel" }] }).dropped, [{ what: "Ø8 holes \"dowel\"", why: "edges not known for this part" }]);
  assert.deepEqual(TRC.legacyToRules(null), { ops: [], dropped: [] });
});

const ENGINE_PATCH = "/Users/famqvick/Documents/Claude/Projects/VALCYRA Interiors/fusion_scripts/specs/side_panel_left.patch.json";
const FIXTURE = join(root, "tools/drawing-worker/fixtures/seed_from_left_patch.json");
test("the seed fixture exists and is a type body every rule of which holds", () => {
  assert.ok(existsSync(FIXTURE), "tools/drawing-worker/fixtures/seed_from_left_patch.json is missing");
  const body = JSON.parse(readFileSync(FIXTURE, "utf8"));
  assert.deepEqual(Object.keys(body).sort(), ["edge_band", "edges", "rules"]);
  for (const r of body.rules) assert.deepEqual(TRC.checkRule(r, body.edges), []);
  assert.deepEqual(TRC.normaliseRuleBody(body), body, "stored as the core normalises it");
});
test("the seed fixture equals legacyToRules of the engine's left patch", { skip: !existsSync(ENGINE_PATCH) && "the engine repo's specs/side_panel_left.patch.json is not on this disk" }, () => {
  const patch = JSON.parse(readFileSync(ENGINE_PATCH, "utf8"));
  const out = TRC.legacyToRules(patch, { sides: SIDES });
  const applied = TRC.applyRuleOps(TRC.emptyRuleBody(), out.ops);
  assert.equal(applied.ok, true);
  assert.deepEqual(applied.body, JSON.parse(readFileSync(FIXTURE, "utf8")));
});

// ---------------------------------------------------------------------------
// drawing-spec-core
// ---------------------------------------------------------------------------
test("movedRows: the same dimension on another sheet or in another view", () => {
  const a = [dim("H1", "pos_y", 100), dim("H2", "pos_y", 132), dim("H3", "pos_x", 41)];
  assert.equal(DSC.movedRows(a, a), 0);
  assert.equal(DSC.movedRows(a, [dim("H1", "pos_y", 100, { sheet: 3 }), dim("H2", "pos_y", 132, { view: "face 3" }), dim("H3", "pos_x", 41)]), 2);
  assert.equal(DSC.movedRows(a, [dim("H1", "pos_y", 101, { sheet: 3 })]), 0, "another value is a changed row, not a moved one");
  assert.equal(DSC.movedRows([dim("H1", "pos_y", 100), dim("H1", "pos_y", 100, { sheet: 3 })], [dim("H1", "pos_y", 100, { sheet: 3 }), dim("H1", "pos_y", 100)]), 0, "a multiset: order does not move a row");
  assert.equal(DSC.movedRows(null, undefined), 0);
});

test("pickPreviewItem: a cancelled or foreign item does not hide the row's answer; sidesFromEdges", () => {
  const fp = RJC.previewFingerprint({ change: CHANGE, row: ROW });
  const other = { ...fp, body_sha256: SHA("c") };
  const it = (id, status, request = fp) => ({ id, status, request });
  assert.equal(RJC.pickPreviewItem([it(1, "cancelled"), it(2, "queued", other), it(3, "done")], fp).id, 3);
  assert.equal(RJC.pickPreviewItem([it(1, "running"), it(2, "done")], fp).id, 1);
  assert.equal(RJC.pickPreviewItem([it(1, "cancelled"), it(2, "done", other)], fp).id, 2, "the newest done one reads stale");
  assert.equal(RJC.pickPreviewItem([it(1, "cancelled"), it(2, "failed", other)], fp), null);
  assert.equal(RJC.pickPreviewItem([], fp), null);
  assert.deepEqual(TRC.sidesFromEdges({ front: "x_min", rear: "x_max", bottom: "y_min", top: "y_max", inside: "z_max" }), { x_min: "front", x_max: "rear", y_min: "bottom", y_max: "top" });
  assert.deepEqual(TRC.sidesFromEdges({ front: "x_max", rear: "x_min", bottom: "y_min", top: "y_max" }), { x_max: "front", x_min: "rear", y_min: "bottom", y_max: "top" });
  assert.equal(TRC.sidesFromEdges({ front: "x_min" }), null);
  assert.equal(TRC.sidesFromEdges({ front: "x_min", rear: "x_min", bottom: "y_min", top: "y_max" }), null);
  assert.equal(TRC.sidesFromEdges(null), null);
});

test("proofSummaryLine: a version's Proof reads its stored coverage, so a sampled Save never reads as a whole proof", () => {
  const sampled = RJC.coverageOf({ counts: RJC.previewCounts([{ state: "fresh", verdict: "pass", kind: "drawing", no_difference: false }, { state: "not_previewed", kind: "drawing" }]), sampled: true });
  assert.equal(RJC.coverageWords(sampled), "1 of 2");
  assert.deepEqual(RJC.proofSummaryLine(sampled), { text: "1 of 2 · 1 PASS · 1 not previewed", warn: true });
  const whole = RJC.coverageOf({ counts: RJC.previewCounts([{ state: "fresh", verdict: "pass", kind: "drawing" }, { state: "fresh", verdict: "pass", kind: "part" }]) });
  assert.deepEqual(RJC.proofSummaryLine(whole), { text: "2 of 2 · 2 PASS", warn: false });
  const stopped = RJC.coverageOf({ counts: RJC.previewCounts([{ state: "skipped", kind: "drawing" }]) });
  assert.deepEqual(RJC.proofSummaryLine(stopped), { text: "0 of 1 · 1 not previewed", warn: true });
  assert.deepEqual(RJC.proofSummaryLine({ rows: 3, previewed: 3, pass: 1, fail: 1, failure: 1 }), { text: "3 of 3 · 1 PASS · 2 FAIL", warn: true });
  assert.equal(RJC.proofSummaryLine(null), null, "no coverage stored: the caller counts the rows");
});

test("orphanItemPatch: an item left running beside a closed job is closed as failed, after the finish's own moment", () => {
  const now = "2026-11-28T10:10:00.000Z", long = "2026-11-28T10:00:00.000Z", just = "2026-11-28T10:09:50.000Z";
  const item = { id: "i1", status: "running", job_id: "j1" };
  assert.deepEqual(RJC.orphanItemPatch(item, { status: "done", finished_at: long }, now), { status: "failed", error: "the result was not recorded", finished_at: long });
  assert.deepEqual(RJC.orphanItemPatch(item, { status: "failed", error: "render timed out", finished_at: long }, now), { status: "failed", error: "render timed out", finished_at: long });
  assert.deepEqual(RJC.orphanItemPatch(item, { status: "cancelled", finished_at: long }, now), { status: "failed", error: "the result was not recorded", finished_at: long });
  assert.deepEqual(RJC.orphanItemPatch(item, null, now), { status: "failed", error: "the result was not recorded", finished_at: now }, "the job row is gone");
  assert.equal(RJC.orphanItemPatch(item, { status: "running" }, now), null);
  assert.equal(RJC.orphanItemPatch(item, { status: "requested" }, now), null);
  assert.equal(RJC.orphanItemPatch(item, { status: "done", finished_at: just }, now), null, "the finish that closed the job writes the item next");
  assert.equal(RJC.orphanItemPatch({ id: "i2", status: "running", job_id: null }, null, now), null, "an item with no job is the pump's other sweep");
  assert.equal(RJC.orphanItemPatch({ id: "i3", status: "done", job_id: "j1" }, { status: "done", finished_at: long }, now), null);
  // A failed row on the same fingerprint is not previewed: it is offered and queued again.
  assert.notEqual(RJC.previewRowState({ status: "failed", request: { body_sha256: SHA("b") } }, { body_sha256: SHA("b") }), "running");
});

test("withoutRules and the fan-out: only the rules named leave a type's body; with none named the body is unchanged", () => {
  const body = { rules: [{ id: "r_own00000001", name: "Own" }, { id: "r_base00000002", name: "Override" }], edges: { front: "x_min" }, edge_band: {} };
  assert.deepEqual(TRC.withoutRules(body, []), { body, dropped: 0 });
  assert.notEqual(TRC.withoutRules(body, []).body, body, "a copy");
  assert.deepEqual(TRC.withoutRules(body, ["r_base00000002"]), { body: { ...body, rules: [body.rules[0]] }, dropped: 1 });
  assert.deepEqual(TRC.withoutRules(body, new Set(["r_nope"])), { body, dropped: 0 });
  assert.deepEqual(TRC.withoutRules(null, ["x"]), { body: {}, dropped: 0 });
  // A Base change that removes no rule lists no override, and the fan-out over that (empty) list leaves every rule in place.
  const types = [{ part_type_id: "T1", name: "side_panel", title: "Side panel", current: { id: "t2", version: 2, body } }];
  const overrides = TRC.overridesOfRemovedBaseRules({ rules: [{ id: "r_base00000002" }] }, { rules: [{ id: "r_base00000002" }, { id: "r_new000000003" }] }, [{ part_type_id: "T1", name: "Side panel", body }]);
  assert.deepEqual(overrides, []);
  const plan = TRC.fanOutPlan({ baseFrom: 3, baseTo: 4, types, drop: overrides.map((o) => ({ part_type_id: o.part_type_id, rule_id: o.rule_id })) });
  assert.deepEqual(plan[0].body, body);
  assert.equal(plan[0].note, "Base v3 → v4");
});
