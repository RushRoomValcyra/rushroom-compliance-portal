// DRAWING_CONTROLS §5 step 8 (owner decisions §6 Q13-Q18, 2026-11-30): one
// hole's position tolerance (override_dimension kind pos), one c/c pair's
// tolerance and side (kind cc), and the side of a height row (kind pos_y side).
// Composed drawings only (Q15). The portal half: the core's op table (§1 of the
// step-8 contract), the honesty refusals, the blast radius, "kept by this
// drawing" (tol_level), the Ask prompt, and the rail's forms and words in
// assets/app.js evaluated on tests/helpers/mini-dom.mjs.
//
// What this does NOT prove: the engine (drawset prints the tolerance, applies
// the side and reports an inapplicable one in unmatched_overrides: the engine
// proofs), a browser, the server, Postgres.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeDom } from "./helpers/mini-dom.mjs";
import * as M from "../supabase/functions/_shared/drawing-spec-core.mjs";
import * as TRC from "../supabase/functions/_shared/template-rules-core.mjs";
import * as ATC from "../supabase/functions/_shared/ask-thread-core.mjs";

const app = readFileSync(new URL("../assets/app.js", import.meta.url), "utf8");
const prompt = readFileSync(new URL("../supabase/functions/portal-ai/handlers/drawing-spec.ts", import.meta.url), "utf8");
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
const r = "";
const plain = (o) => JSON.parse(JSON.stringify(o));
const HOLE = { type: "hole", axis: "Z", D: 5, pos: [37, 2150] };
const PARTNER = { type: "hole", axis: "Z", D: 5, pos: [37, 2182] };
const OTHER = { type: "hole", axis: "Z", D: 8, pos: [569, 811] };
const EDGE_HOLE = { type: "hole", axis: "X", D: 2, pos: [2309, 5] };
const od = (o) => ({ op: "override_dimension", at: HOLE, reason: r, ...o });
const why = (o) => { const v = M.validateOp(od(o)); return v.ok ? null : v.reason; };

// ----------------------------------------------------------------- the op table (contract §1)
test("step 8: the vocabulary: kinds pos and cc, side left | right on override_dimension; remove_override takes them", () => {
  assert.deepEqual(M.OVERRIDE_KINDS.slice(-2), ["pos", "cc"]);
  assert.deepEqual(M.POS_OVERRIDE_KINDS, ["pos_x", "pos_y", "pos_t"], "the datum kinds stay three");
  assert.deepEqual(M.SHEET_SIDES, ["left", "right"]);
  assert.deepEqual(M.SPEC_VOCAB.override_dimension.args.side, ["left", "right"]);
  for (const k of ["pos", "cc"]) {
    assert.ok(M.SPEC_VOCAB.override_dimension.args.kind.includes(k), k);
    assert.ok(M.SPEC_VOCAB.remove_override.args.kind.includes(k), k);
  }
  assert.equal(M.OPS.length, 22, "no new op: step 8 is three shapes of override_dimension");
  assert.equal(M.levelOf("override_dimension"), "callout");
});

test("step 8: kind pos may carry and must carry tol; from, name and side are refused", () => {
  assert.deepEqual(plain(M.validateOp(od({ kind: "pos", tol: "+/- 0.10" })).ok), { op: "override_dimension", reason: r, at: HOLE, kind: "pos", tol: "±0.1" });
  assert.equal(why({ kind: "pos" }), "override_dimension: kind pos takes tol (one hole's position tolerance)");
  assert.equal(why({ kind: "pos", tol: "±0.1", from: "min" }), "override_dimension: from applies to pos_x, pos_y and pos_t only");
  assert.equal(why({ kind: "pos", tol: "±0.1", name: "cup" }), "override_dimension: kind pos takes tol only (one hole's position tolerance)");
  assert.equal(why({ kind: "pos", tol: "±0.1", side: "left" }), "override_dimension: side applies to pos_y and cc only (the side of the sheet a height row or a c/c stands on)");
  assert.equal(why({ kind: "pos", tol: "±0.1", at: { type: "groove", axis: "X", offset: 12 } }), "override_dimension: kind pos needs a hole address");
  assert.match(why({ kind: "pos", tol: "0.1" }), /bare number/, "the house grammar, as every tol");
  // a hole drilled into an edge takes it too: it reaches pos_t / pos_t_far on a composed drawing
  assert.ok(M.validateOp(od({ kind: "pos", tol: "±0.2", at: EDGE_HOLE })).ok);
});

test("step 8: kind cc may carry tol and side and must carry one; from and name are refused", () => {
  assert.ok(M.validateOp(od({ kind: "cc", tol: "±0.05" })).ok);
  assert.ok(M.validateOp(od({ kind: "cc", side: "right" })).ok);
  assert.deepEqual(plain(M.validateOp(od({ kind: "cc", tol: "±0.05", side: "left" })).ok), { op: "override_dimension", reason: r, at: HOLE, kind: "cc", tol: "±0.05", side: "left" });
  assert.equal(why({ kind: "cc" }), "override_dimension: kind cc takes tol (the pair's c/c tolerance) or side (left or right), or both");
  assert.equal(why({ kind: "cc", tol: "±0.05", from: "max" }), "override_dimension: from applies to pos_x, pos_y and pos_t only");
  assert.equal(why({ kind: "cc", name: "pair" }), "override_dimension: kind cc takes tol or side only (a c/c is a relation; it has no name)");
  assert.equal(why({ kind: "cc", side: "beyond" }), "override_dimension: side must be one of left, right", "no beyond (§6 Q16)");
  assert.equal(why({ kind: "cc", tol: "±0.05", column: 2 }), "unknown key column for override_dimension", "no column number (§6 Q16)");
  assert.equal(why({ kind: "cc", tol: "±0.05", sheet: 2 }), "unknown key sheet for override_dimension", "no relocation (§6 Q17)");
  assert.equal(why({ kind: "cc", tol: "±0.05", reference: true }), "unknown key reference for override_dimension", "no reference flag (§6 Q18)");
});

test("step 8: kind pos_y may carry from and side and must carry one; tol is refused with the pos words; name refused", () => {
  assert.ok(M.validateOp(od({ kind: "pos_y", side: "left" })).ok);
  assert.ok(M.validateOp(od({ kind: "pos_y", from: "max" })).ok);
  assert.deepEqual(plain(M.validateOp(od({ kind: "pos_y", from: "max", side: "right" })).ok), { op: "override_dimension", reason: r, at: HOLE, kind: "pos_y", from: "max", side: "right" });
  assert.equal(why({ kind: "pos_y" }), "override_dimension: kind pos_y takes from (min or max: the edge the position is measured from) or side (left or right)");
  const TOL_WORDS = "a hole's position tolerance is kind pos; it applies to every position row of that hole";
  assert.equal(why({ kind: "pos_y", from: "max", tol: "±0.1" }), `override_dimension: kind pos_y takes no tol; ${TOL_WORDS}`);
  assert.equal(why({ kind: "pos_y", side: "left", tol: "±0.1" }), `override_dimension: kind pos_y takes no tol; ${TOL_WORDS}`);
  assert.equal(why({ kind: "pos_y", from: "max", name: "x" }), "override_dimension: kind pos_y takes from or side only");
  assert.equal(why({ kind: "pos_y", from: "inside" }), "override_dimension: kind pos_y takes from (min or max: the edge the position is measured from)");
});

test("step 8: kinds pos_x and pos_t stay as they were; tol gets the pos words; name and side are refused", () => {
  const TOL_WORDS = "a hole's position tolerance is kind pos; it applies to every position row of that hole";
  assert.equal(why({ kind: "pos_x", from: "min", tol: "±0.1" }), `override_dimension: kind pos_x takes no tol; ${TOL_WORDS}`);
  assert.equal(why({ kind: "pos_x", from: "min", name: "x" }), "override_dimension: kind pos_x takes from only");
  assert.equal(why({ kind: "pos_x", from: "min", side: "left" }), "override_dimension: side applies to pos_y and cc only (the side of the sheet a height row or a c/c stands on)");
  assert.equal(why({ kind: "pos_x", side: "left" }), "override_dimension: side applies to pos_y and cc only (the side of the sheet a height row or a c/c stands on)");
  assert.equal(why({ kind: "pos_x" }), "override_dimension: kind pos_x takes from (min or max: the edge the position is measured from)");
  const e = (o) => why({ at: EDGE_HOLE, kind: "pos_t", ...o });
  assert.equal(e({ from: "outside", tol: "±0.1" }), `override_dimension: kind pos_t takes no tol; ${TOL_WORDS}`);
  assert.equal(e({ from: "outside", name: "x" }), "override_dimension: kind pos_t takes from only");
  assert.equal(e({ from: "outside", side: "right" }), "override_dimension: side applies to pos_y and cc only (the side of the sheet a height row or a c/c stands on)");
  assert.equal(e({ from: "outside" }), null);
  // side on the kinds that are not position kinds
  for (const kind of ["dia", "depth"]) assert.match(why({ kind, tol: "±0.1", side: "left" }), /side applies to pos_y and cc only/, kind);
});

test("step 8: one entry per (kind, at): fields merge; remove_override drops the whole entry", () => {
  const p1 = M.applySpecOps(null, [od({ kind: "pos_y", from: "max" }), od({ kind: "pos_y", side: "left" }), od({ kind: "cc", tol: "±0.05" }), od({ kind: "cc", side: "right" }), od({ kind: "pos", tol: "±0.1" })]);
  assert.deepEqual(p1.rejected, []);
  assert.deepEqual(p1.patch.overrides, [
    { at: HOLE, kind: "pos_y", from: "max", side: "left" },
    { at: HOLE, kind: "cc", tol: "±0.05", side: "right" },
    { at: HOLE, kind: "pos", tol: "±0.1" },
  ]);
  const p2 = M.applySpecOps(p1.patch, [{ op: "remove_override", at: HOLE, kind: "cc", reason: r }, od({ kind: "pos", tol: "±0.2" })]).patch;
  assert.deepEqual(p2.overrides, [{ at: HOLE, kind: "pos_y", from: "max", side: "left" }, { at: HOLE, kind: "pos", tol: "±0.2" }]);
});

test("step 8: Promote keeps pos, cc and side on the drawing (callout level, never a template key)", () => {
  const pro = M.promoteTemplate({ tolerances: { hole_position: "±0.3" } }, [od({ kind: "pos", tol: "±0.1" }), od({ kind: "cc", side: "left" }), od({ kind: "pos_y", side: "right" })]);
  assert.equal(pro.promoted.length, 0);
  assert.equal(pro.kept.length, 3);
  assert.deepEqual(pro.body, { tolerances: { hole_position: "±0.3" } });
});

// ----------------------------------------------------------------- honesty (Q15)
test("step 8: on a drawing known not composed pos tol, cc tol and any side are refused in context (scope, portal); unknown or composed refuses nothing", () => {
  const not = { panel: true, composed: false, composed_from: "render" };
  const cases = [
    [od({ kind: "pos", tol: "±0.1" }), M.HONESTY_WORDS.pos_tol_not_composed],
    [od({ kind: "cc", tol: "±0.05" }), M.HONESTY_WORDS.cc_tol_not_composed],
    [od({ kind: "cc", side: "left" }), M.HONESTY_WORDS.side_not_composed],
    [od({ kind: "pos_y", side: "left" }), M.HONESTY_WORDS.side_not_composed],
    [od({ kind: "pos_y", from: "max", side: "left" }), M.HONESTY_WORDS.side_not_composed],
  ];
  for (const [raw, words] of cases) {
    const op = M.validateOp(raw).ok;
    assert.deepEqual(M.contextRefusal(op, not), { reason: `override_dimension: ${words}`, category: "scope", lives_in: "portal" }, JSON.stringify(raw));
    // A pos_y { from, side }: its datum still draws, so the op is not inert (only its side; inertInPatch keys .side).
    assert.equal(M.inertOp(op, not), raw.from !== undefined ? null : words);
    for (const ctx of [{ panel: true, composed: true }, { panel: true, composed: null }, { panel: null, composed: null }, {}]) {
      assert.equal(M.contextRefusal(op, ctx), null, `${JSON.stringify(raw)} under ${JSON.stringify(ctx)}`);
    }
  }
  // A datum on a height row draws without rules, as before (step 4 and earlier).
  assert.equal(M.contextRefusal(M.validateOp(od({ kind: "pos_y", from: "max" })).ok, not), null);
  // The words say why and where it lives instead.
  assert.match(M.HONESTY_WORDS.pos_tol_not_composed, /^this drawing is drawn without rules, so a hole's position tolerance is the Base's hole position tolerance; set Position on the type's rule or Hole positions for all$/);
  assert.equal(M.HONESTY_WORDS.cc_tol_not_composed, "this drawing is drawn without rules, so a c/c prints no tolerance; a c/c tolerance applies on a drawing composed by a type's rules (set c/c on the type's rule)", "the engine's CC_TOL_NOT_COMPOSED: a legacy c/c prints no tolerance");
  assert.doesNotMatch(M.HONESTY_WORDS.cc_tol_not_composed, /Hole positions for all|Base's hole position tolerance/);
  assert.match(M.HONESTY_WORDS.side_not_composed, /a side applies on a drawing composed by a type's rules$/);
});

test("step 8: inertInPatch flags a stored pos tol, cc tol and side on a drawing known not composed, never removes it", () => {
  const patch = { overrides: [
    { at: HOLE, kind: "pos", tol: "±0.1" },
    { at: HOLE, kind: "cc", tol: "±0.05", side: "right" },
    { at: OTHER, kind: "cc", side: "left" },
    { at: HOLE, kind: "pos_y", from: "max", side: "left" },
    { at: OTHER, kind: "pos_y", side: "right" },
    { at: OTHER, kind: "pos_y", from: "max" },
    { at: EDGE_HOLE, kind: "pos_t", from: "outside" },
    { at: HOLE, kind: "depth", tol: "+0.3 -0" },
  ] };
  const before = JSON.stringify(patch);
  assert.deepEqual(M.inertInPatch(patch, { panel: true, composed: false }), [
    { key: "overrides[0]", why: M.HONESTY_WORDS.pos_tol_not_composed },
    { key: "overrides[1]", why: M.HONESTY_WORDS.cc_tol_not_composed },
    { key: "overrides[2]", why: M.HONESTY_WORDS.side_not_composed },
    { key: "overrides[3].side", why: M.HONESTY_WORDS.side_not_composed },
    { key: "overrides[4]", why: M.HONESTY_WORDS.side_not_composed },
    { key: "overrides[6]", why: M.HONESTY_WORDS.pos_t_not_composed },
  ]);
  assert.deepEqual(M.inertInPatch(patch, { panel: true, composed: true }), []);
  assert.deepEqual(M.inertInPatch(patch, { panel: true, composed: null }), []);
  assert.equal(JSON.stringify(patch), before, "read only");
});

// ----------------------------------------------------------------- the blast radius
const DIMS = [
  { sheet: 2, feature: "H22", kind: "pos_x", at: HOLE }, { sheet: 2, feature: "H22", kind: "pos_y_top", at: HOLE },
  { sheet: 2, feature: "H22", kind: "dia", at: HOLE }, { sheet: 2, feature: "H22", kind: "depth", at: HOLE },
  { sheet: 2, feature: "H22", kind: "cc", at: HOLE, partner: "H23" },
  { sheet: 2, feature: "H23", kind: "pos_x", at: PARTNER },
  { sheet: 2, feature: "H17", kind: "pos_x_far", at: OTHER }, { sheet: 2, feature: "H17", kind: "cc", at: OTHER, partner: "H18" },
  { sheet: 3, feature: "H47", kind: "pos_t_far", at: EDGE_HOLE }, { sheet: 1, feature: "H47", kind: "pos_x", at: EDGE_HOLE },
  { sheet: 2, feature: "H20-H26", kind: "ctq", at: { type: "ctq", holes: [HOLE, OTHER] } },
];
const touched = (raw) => M.touchedEntities([od(raw)], DIMS).map((t) => `${t.feature}:${t.kind}`);

test("step 8: rowsForOp: pos reaches every position row of the hole (across, up, through the thickness), never dia, depth, c/c or a CTQ", () => {
  assert.deepEqual(touched({ kind: "pos", tol: "±0.1" }), ["H22:pos_x", "H22:pos_y_top"]);
  assert.deepEqual(touched({ kind: "pos", tol: "±0.1", at: EDGE_HOLE }), ["H47:pos_t_far", "H47:pos_x"]);
  assert.deepEqual(touched({ kind: "pos_y", side: "left" }), ["H22:pos_y_top"], "a side on pos_y: its height row");
});

test("step 8: rowsForOp: cc reaches the pair's c/c row from either hole (the row carries one hole and names its partner)", () => {
  assert.deepEqual(touched({ kind: "cc", tol: "±0.05" }), ["H22:cc"]);
  assert.deepEqual(touched({ kind: "cc", side: "left", at: PARTNER }), ["H22:cc"], "from the partner hole");
  assert.deepEqual(touched({ kind: "cc", tol: "±0.05", at: { ...OTHER, pos: [1, 1] } }), [], "a hole on no drawn row");
  // The Ask's address check goes through the same blast radius.
  assert.equal(ATC.addressCheck(od({ kind: "cc", tol: "±0.05", at: PARTNER }), DIMS, null), null);
  assert.equal(ATC.addressCheck(od({ kind: "pos", tol: "±0.1" }), DIMS, null), null);
  assert.notEqual(ATC.addressCheck(od({ kind: "pos", tol: "±0.1", at: { ...HOLE, pos: [1, 1] } }), DIMS, null), null);
});

// ----------------------------------------------------------------- kept by this drawing
test("step 8: shadowedBy reads tol_level: a drawing pos tol over a rule's tol.pos, a drawing cc tol over tol.cc", () => {
  const dim = (feature, kind, extra) => ({ sheet: 2, feature, kind, value: 41, text: "41", at: HOLE, ...extra });
  const ptolRule = [{ id: "r_low", name: "Lower pair", taken: ["H22"], measure: { tol: { pos: "±0.2", cc: "±0.1" } } }];
  for (const kind of ["pos_x", "pos_x_far", "pos_y", "pos_y_top", "pos_t", "pos_t_far", "cc"]) {
    const got = TRC.shadowedBy([dim("H22", kind, { level: "type", rule: "r_low", tol_level: "drawing", tol_rule: null })], ptolRule);
    assert.equal(got.length, 1, kind);
    assert.deepEqual([got[0].rule_id, got[0].rule, got[0].kind], ["r_low", "Lower pair", kind]);
  }
  // a rule that sets no position tolerance: the drawing's tolerance shadows nothing
  assert.deepEqual(TRC.shadowedBy([dim("H22", "pos_x", { level: "type", tol_level: "drawing" })], [{ id: "r_a", name: "A", taken: ["H22"], measure: { across: "front" } }]), []);
  // a datum the drawing set (level drawing) is not kept by a rule that sets only tol.pos
  assert.deepEqual(TRC.shadowedBy([dim("H22", "pos_x", { level: "drawing", tol_level: "type" })], [{ id: "r_t", name: "T", taken: ["H22"], measure: { tol: { pos: "±0.2" } } }]), []);
  // tol.pos does not reach dia or depth; tol.cc only the c/c
  assert.deepEqual(TRC.shadowedBy([dim("H22", "dia", { tol_level: "drawing" })], ptolRule), []);
  assert.deepEqual(TRC.shadowedBy([dim("H22", "cc", { tol_level: "drawing" })], [{ id: "r_p", name: "P", taken: ["H22"], measure: { tol: { pos: "±0.2" } } }]), []);
  // a hole the rule does not take
  assert.deepEqual(TRC.shadowedBy([dim("H9", "pos_x", { tol_level: "drawing" })], ptolRule), []);
  // a row without tol_level (a render before step 8): unchanged
  assert.deepEqual(TRC.shadowedBy([dim("H22", "pos_x", { level: "type" })], ptolRule), []);
});

// ----------------------------------------------------------------- the prompt
test("step 8: the prompt: one hole's position tolerance is kind pos, a c/c's is kind cc, the side is a hint; relocation and suppression stay refusals", () => {
  assert.doesNotMatch(prompt, /A per-hole POSITION tolerance does not exist/);
  assert.doesNotMatch(prompt, /a per-hole position tolerance \(drawset\.py face_sheet, ptol per sheet\)/);
  assert.match(prompt, /One hole's POSITION tolerance is override_dimension kind pos with tol: it applies to every position row of that hole \(across, up and through the thickness\); there is no tolerance per direction, and kind pos_x \/ pos_y \/ pos_t never take tol\./);
  assert.match(prompt, /One c\/c pair's tolerance is override_dimension kind cc with tol, at either hole of the pair\. A CTQ keeps the Base hole position tolerance\. Both only on a drawing composed by a type's rules\./);
  assert.match(prompt, /override_dimension kind pos_y with side \(that hole's height row\) or kind cc with side \(the pair; both holes move together\)/);
  assert.match(prompt, /moving a text, except the side of a height row or a c\/c \(side above\)/);
  assert.match(prompt, /suppressing one dimension or showing it as a reference; one dimension on another sheet \(only whole views move: set_sheet views or add_sheet views\)/);
  assert.match(prompt, /"tighten the hinge-cup position to ±0\.2"\. → override_dimension \{at: <copied>, kind: "pos", tol: "±0\.2"\}/);
  assert.match(prompt, /"put the c\/c on the other side"\. → override_dimension \{at: <copied>, kind: "cc", side: "left" \| "right"\}/);
  assert.match(prompt, /"show the 37 on sheet 2 instead" or "drop this dimension"\. → refusal needs_code/);
  // the card is generated from SPEC_VOCAB: no hand-written side arg
  assert.match(prompt, /vocabularyCard\(\)/);
  assert.doesNotMatch(prompt, /ARG_TYPE_WORDS[\s\S]{0,2000}\bside:/);
});

// ----------------------------------------------------------------- the rail (assets/app.js)
const wordsKit = () => {
  const src = `
    ${line("drNum")}
    ${line("drAtWords")}
    ${line("drEdgeWords")}
    const DR_FIELD_WORDS = ${app.match(/\n  const DR_FIELD_WORDS = (\{[^\n]+\});\n/)[1]};
    ${grab("drOpWords")}
    ${grab("drOverrideOp")}
    ${grab("drRevertOps")}
    ${grab("drPendingLines")}
    ${grab("drHistoryWords")}
    return { drOpWords, drOverrideOp, drRevertOps, drPendingLines, drHistoryWords };
  `;
  return new Function("specCore", src)(() => M);
};

test("step 8: drOpWords prints every field of an override (a from no longer hides a tol or a side)", () => {
  const F = wordsKit();
  assert.equal(F.drOpWords(od({ kind: "pos_y", from: "max" })), "pos_y from top edge on Ø5 at (37, 2150)", "a datum alone reads as before");
  assert.equal(F.drOpWords(od({ kind: "pos_y", from: "max", side: "left" })), "pos_y from top edge · pos_y on the left side on Ø5 at (37, 2150)");
  assert.equal(F.drOpWords(od({ kind: "pos_y", side: "right" })), "pos_y on the right side on Ø5 at (37, 2150)");
  assert.equal(F.drOpWords(od({ kind: "pos", tol: "±0.1" })), "pos tol ±0.1 on Ø5 at (37, 2150)");
  assert.equal(F.drOpWords(od({ kind: "cc", tol: "±0.05", side: "left" })), "cc tol ±0.05 · cc on the left side on Ø5 at (37, 2150)");
  assert.equal(F.drOpWords(od({ kind: "dia", tol: "+0.1 -0", name: "cup" })), "dia tol +0.1 -0 · name cup on Ø5 at (37, 2150)", "unchanged");
  assert.equal(F.drOpWords(od({ kind: "cc", side: null })), "cc side removed on Ø5 at (37, 2150)");
  assert.equal(F.drHistoryWords({ operations: [od({ kind: "cc", tol: null })] }), "1 removal");
  assert.equal(F.drHistoryWords({ operations: [od({ kind: "pos", tol: "±0.1" }), od({ kind: "cc", side: "left" }), od({ kind: "pos_y", side: "right" }), od({ kind: "pos_y", from: "max" })] }), "1 tolerance · 1 datum · 2 sides");
});

test("step 8: × and Revert copy every field of an override entry (tol, name, from, side)", () => {
  const F = wordsKit();
  const entry = { at: HOLE, kind: "pos_y", from: "max", side: "left" };
  assert.deepEqual(F.drOverrideOp(entry), { op: "override_dimension", at: HOLE, kind: "pos_y", from: "max", side: "left" });
  assert.deepEqual(F.drOverrideOp({ at: HOLE, kind: "cc", tol: "±0.05", side: "right" }), { op: "override_dimension", at: HOLE, kind: "cc", tol: "±0.05", side: "right" });
  assert.deepEqual(F.drOverrideOp({ at: HOLE, kind: "dia", tol: "±0.1", name: "cup" }), { op: "override_dimension", at: HOLE, kind: "dia", tol: "±0.1", name: "cup" });
  // Revert to a snapshot that had the side: the entry comes back whole (removed first: the server merges).
  const rev = F.drRevertOps({ overrides: [{ at: HOLE, kind: "pos_y", from: "max" }] }, { overrides: [entry] });
  assert.deepEqual(rev.ops, [
    { op: "remove_override", at: HOLE, kind: "pos_y", reason: "" },
    { op: "override_dimension", at: HOLE, kind: "pos_y", from: "max", side: "left", reason: "" },
  ]);
  for (const op of rev.ops) assert.ok(M.validateOp(op).ok, JSON.stringify(op));
  // × on a pending change puts the accepted entry back with its side, in place (a merge, no remove).
  const lines = F.drPendingLines({ overrides: [entry] }, { overrides: [{ ...entry, side: "right" }] });
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0].remove, [{ ...F.drOverrideOp(entry), reason: "" }]);
  // A field the pending entry has and the accepted one lacks is cleared in place.
  const extra = F.drPendingLines({ overrides: [{ at: HOLE, kind: "pos_y", from: "max" }] }, { overrides: [entry] });
  assert.deepEqual(extra[0].remove, [{ op: "override_dimension", at: HOLE, kind: "pos_y", from: "max", reason: "" }, { op: "override_dimension", at: HOLE, kind: "pos_y", side: null, reason: "" }]);
  for (const op of extra[0].remove) assert.ok(M.validateOp(op).ok, JSON.stringify(op));
  const gone = F.drPendingLines({ overrides: [{ at: OTHER, kind: "cc", side: "left" }] }, { overrides: [] });
  assert.equal(gone[0].text, "remove cc side on Ø8 at (569, 811)");
  assert.deepEqual(gone[0].remove, [{ op: "override_dimension", at: OTHER, kind: "cc", side: "left", reason: "" }]);
});

// The forms: openFromForm (position rows) and openCcForm (c/c rows) over mini-dom.
const formKit = ({ composed, overrides = [], dims = [] }) => {
  const dom = makeDom();
  const posted = [];
  const src = `
    ${grab("el")}
    ${grab("setChildren")}
    ${line("drEdgeWords")}
    ${line("drDimKey")}
    ${app.match(/\n    (const POS_FORM = .+;)\n/)[1]}
    const core = window.PortalSpecCore;
    const spec = { rule_names: {} };
    const state = { honesty: { composed: ${JSON.stringify(composed)} }, head: { patch: { overrides: ${JSON.stringify(overrides)} } } };
    const headPatch = () => state.head.patch;
    const dims = ${JSON.stringify(dims)};
    const edgeNames = () => ({}), datumSide = () => "min", closeForm = () => {}, setMsg = () => {};
    const drBusy = async (btn, fn) => fn();
    const postOps = async (ops) => { posted.push(...ops); return true; };
    ${app.match(/\n    (const composedNow = .+;)\n/)[1]}
    ${app.match(/\n    (const ovNow = .+;)\n/)[1]}
    ${app.match(/\n    (const isCcRow = .+;)\n/)[1]}
    ${app.match(/\n    (const sideSelect = [\s\S]+?: null\);)\n/)[1]}
    ${app.match(/\n    (const ccPairAts = [\s\S]+?\.map\(\(d\) => d\.at\)\)\];)\n/)[1]}
    let openRow = null;
    ${grab("openFromForm", "    ")}
    ${grab("openCcForm", "    ")}
    return { openFromForm, openCcForm, isCcRow };
  `;
  const F = new Function("document", "window", "posted", src)(dom.document, { PortalSpecCore: M }, posted);
  const open = (fn, row) => {
    const tbody = dom.document.createElement("tbody");
    const tr = dom.document.createElement("tr");
    tbody.appendChild(tr); dom.document.body.appendChild(tbody);
    F[fn](tr, row);
    return tbody.querySelector("tr.dr-dim-form");
  };
  const labels = (f) => f.querySelectorAll("span.form-label").map((s) => dom.text(s));
  const button = (f, t) => f.querySelectorAll("button").find((b) => dom.text(b) === t);
  return { dom, posted, open, labels, button, isCcRow: F.isCcRow };
};

test("step 8: a height row on a composed drawing: From · Tolerance · Side (Left | Right) in one row; Tolerance writes kind pos, Side rides on pos_y", async () => {
  const K = formKit({ composed: true });
  const f = K.open("openFromForm", { sheet: 2, feature: "H22", kind: "pos_y_top", value: 32, at: HOLE, view: "face 2" });
  assert.deepEqual(K.labels(f), ["From", "Tolerance", "Side"], "labels outside the boxes, one row");
  assert.equal(f.querySelectorAll(".dr-row").length, 1);
  const [from, side] = f.querySelectorAll("select");
  assert.deepEqual(side.querySelectorAll("option").map((o) => [o.attrs.value, K.dom.text(o)]), [["", "—"], ["left", "Left"], ["right", "Right"]]);
  const tol = f.querySelector("input");
  const apply = K.button(f, "Apply");
  assert.equal(apply.disabled, true);
  tol.value = "±0.1"; tol.oninput();
  assert.equal(apply.disabled, false);
  side._value = "right"; side.onchange();
  await apply.onclick();
  assert.deepEqual(K.posted, [
    { op: "override_dimension", at: HOLE, kind: "pos_y", side: "right", reason: "" },
    { op: "override_dimension", at: HOLE, kind: "pos", tol: "±0.1", reason: "" },
  ]);
  for (const op of K.posted) assert.ok(M.validateOp(op).ok, JSON.stringify(op));
  assert.equal(from.value, "max", "From unchanged: no from posted");
});

test("step 8: an across row offers Tolerance, no Side; a row off a face sheet has no Side; stored values fill the form and an unchanged one posts nothing", async () => {
  const K = formKit({ composed: true, overrides: [{ at: HOLE, kind: "pos", tol: "±0.1" }, { at: HOLE, kind: "pos_y", side: "left" }] });
  assert.deepEqual(K.labels(K.open("openFromForm", { sheet: 2, feature: "H22", kind: "pos_x", at: HOLE, view: "face 2" })), ["From", "Tolerance"]);
  assert.deepEqual(K.labels(K.open("openFromForm", { sheet: 1, feature: "H22", kind: "pos_y", at: HOLE, view: "view A" })), ["From", "Tolerance"]);
  assert.deepEqual(K.labels(K.open("openFromForm", { sheet: 3, feature: "H47", kind: "pos_t", at: EDGE_HOLE, view: "face 3" })), ["From", "Tolerance"]);
  const f = K.open("openFromForm", { sheet: 2, feature: "H22", kind: "pos_y", at: HOLE, view: "face 2" });
  const tol = f.querySelector("input");
  const side = f.querySelectorAll("select")[1];
  assert.equal(tol.value, "±0.1");
  assert.equal(side.value, "left");
  assert.deepEqual(side.querySelectorAll("option").map((o) => o.attrs.value), ["left", "right"], "a side stored: no blank");
  const apply = K.button(f, "Apply");
  tol.oninput(); side.onchange();
  assert.equal(apply.disabled, true, "nothing changed");
  tol.value = "±0.2"; tol.oninput();
  await apply.onclick();
  assert.deepEqual(K.posted, [{ op: "override_dimension", at: HOLE, kind: "pos", tol: "±0.2", reason: "" }]);
});

test("step 8: not composed or unknown, a position row keeps From only and a c/c row opens no c/c form", () => {
  for (const composed of [false, null]) {
    const K = formKit({ composed });
    assert.deepEqual(K.labels(K.open("openFromForm", { sheet: 2, feature: "H22", kind: "pos_y", at: HOLE, view: "face 2" })), ["From"], String(composed));
    assert.equal(K.isCcRow({ kind: "cc", at: HOLE, view: "face 2" }), false, String(composed));
  }
  const K = formKit({ composed: true });
  assert.equal(K.isCcRow({ kind: "cc", at: HOLE, view: "face 2" }), true);
  assert.equal(K.isCcRow({ kind: "ctq", at: { type: "ctq", holes: [HOLE] } }), false);
});

test("step 8: a c/c row on a composed drawing: Tolerance · Side in one row; one cc op with what changed", async () => {
  const K = formKit({ composed: true });
  const f = K.open("openCcForm", { sheet: 2, feature: "H22", kind: "cc", value: 32, at: HOLE, view: "face 2" });
  assert.deepEqual(K.labels(f), ["Tolerance", "Side"]);
  assert.equal(f.querySelectorAll(".dr-row").length, 1);
  const apply = K.button(f, "Apply");
  assert.equal(apply.disabled, true);
  const tol = f.querySelector("input"), side = f.querySelector("select");
  tol.value = "±0.05"; tol.oninput();
  side._value = "left"; side.onchange();
  await apply.onclick();
  assert.deepEqual(K.posted, [{ op: "override_dimension", at: HOLE, kind: "cc", tol: "±0.05", side: "left", reason: "" }]);
  assert.ok(M.validateOp(K.posted[0]).ok);
  // Side only
  const K2 = formKit({ composed: true, overrides: [{ at: HOLE, kind: "cc", tol: "±0.05" }] });
  const f2 = K2.open("openCcForm", { sheet: 2, feature: "H22", kind: "cc", at: HOLE, view: "face 2" });
  assert.equal(f2.querySelector("input").value, "±0.05");
  const s2 = f2.querySelector("select");
  s2._value = "right"; s2.onchange();
  await K2.button(f2, "Apply").onclick();
  assert.deepEqual(K2.posted, [{ op: "override_dimension", at: HOLE, kind: "cc", side: "right", reason: "" }]);
  // An edge-view c/c (not a face sheet): Tolerance only.
  assert.deepEqual(K.labels(K.open("openCcForm", { sheet: 1, feature: "H4", kind: "cc", at: { type: "hole", axis: "Y", D: 12, pos: [489, 9] }, view: "view A" })), ["Tolerance"]);
});

test("step 8: the rail wiring: a c/c row opens the c/c form before the kind tolerance; pos and cc are not plain override rows; a 409 reopen carries the side", () => {
  assert.match(app, /const isOverrideRow = \(r\) => core\.OVERRIDE_KINDS\.includes\(r\.kind\) && r\.kind !== "pos" && r\.kind !== "cc"/);
  assert.match(app, /if \(isPosRow\(r\)\) return openFromForm\(tr, r, prefill\);\n      if \(isCcRow\(r\)\) return openCcForm\(tr, r, prefill\);/);
  assert.match(app, /isOverrideRow\(r\) \|\| isPosRow\(r\) \|\| isCcRow\(r\) \|\| !!drToleranceKindFor\(r\)/);
  assert.match(app, /from: again\.form\.from, side: again\.form\.side, error: again\.error/);
  assert.match(app, /const ovOp = \(o\) => \{ const d = core\?\.drawableOverride \? core\.drawableOverride\(o, honesty \|\| \{\}\) : o; return d \? drOverrideOp\(d\) : null; \};/);
  assert.match(app, /drPendingLines\(acceptedPatch\(\), headPatch\(\), state\.honesty\)/);
  assert.match(app, /const ops = drUnmatchedDropOps\(u, headPatch\(\)\);\n\s+if \(!ops\) return;\n\s+if \(!\(await drBusy\(btn, \(\) => postOps\(ops, errNode\)\)\)\)/);
  assert.match(app, /op\(drOverrideOp\(o\)\);/);
});

// ----------------------------------------------------------------- review fixes (2026-11-30)
// The engine's step-8 reasons, verbatim (drawset.py :933-948 in engine-step8; FROM_RELATION :2859). An entry carries `field` (side | tol | from) when one field of a multi-field row did nothing.
const ENGINE = {
  SIDE_NOT_COMPOSED: "this drawing is drawn without rules: a height row or a c/c stands on the side of its hole",
  SIDE_NO_FACE: "the hole is not on a face sheet: a side names where a height row or a c/c of a face sheet stands",
  SIDE_NO_STACK: "the hole has no row in a side stack: its height is printed in its callout",
  SIDE_SPLIT: "the two holes of this c/c lie on two sheet bands: they cannot stand on one side",
  SIDE_CONFLICT: "the other hole of this c/c asks for the other side: a c/c needs both holes on one side",
  CC_NO_PAIR: "this hole is not in a c/c pair",
  POS_TOL_RELATION: "every position of this hole is a relation (c/c or CTQ); its tolerance is the relation's",
  NO_FEATURE: "no such feature in the STEP",
  CC_TOL_OTHER: "the other hole of this c/c sets its tolerance, in a later row of the overrides: one c/c prints one tolerance",
  CC_TOL_NOT_COMPOSED: "this drawing is drawn without rules: a c/c prints no tolerance",
  POS_TOL_NOT_COMPOSED: "this drawing is drawn without rules: every position of a hole prints the Base's hole_position tolerance",
  FROM_RELATION: "c/c is a relation between two holes; it has no datum",
};
const dropKit = () => new Function("specCore", `
  ${grab("drOverrideOp")}
  const drUnmatchedDropOp = ${app.match(/\n  const drUnmatchedDropOp = ([\s\S]+?\);)\n/)[1]}
  const drUnmatchedDropOps = ${app.match(/\n  const drUnmatchedDropOps = ([\s\S]+?\n  \};)\n/)[1]}
  return { drUnmatchedDropOps };
`)(() => M);

test("alignment: Drop reads the engine's `field` (side | tol | from): it takes that field away in place and keeps the rest; without `field` the whole entry goes", () => {
  const F = dropKit();
  const run = (head, u) => {
    const ops = F.drUnmatchedDropOps(u, head);
    for (const op of ops) assert.ok(M.validateOp(op).ok, JSON.stringify(op));
    const res = M.applySpecOps(head, ops);
    assert.deepEqual(res.rejected || [], []);
    return { ops, overrides: plain(res.patch.overrides) };
  };
  const head = M.applySpecOps(M.emptyPatch(null), [od({ kind: "pos_y", from: "max", side: "left" }), od({ kind: "cc", tol: "±0.05", side: "right" })]).patch;
  // field side: the datum / the c/c tol stays (drawset.py override_inapplicable(..., 'side'))
  for (const reason of [ENGINE.SIDE_NO_STACK, ENGINE.SIDE_NO_FACE, ENGINE.SIDE_NOT_COMPOSED]) {
    const got = run(head, { at: HOLE, kind: "pos_y", reason, field: "side" });
    assert.deepEqual(got.ops, [{ op: "override_dimension", at: HOLE, kind: "pos_y", side: null, reason: "" }], reason);
    assert.deepEqual(got.overrides.find((o) => o.kind === "pos_y"), { at: HOLE, kind: "pos_y", from: "max" }, "the datum stays");
  }
  for (const reason of [ENGINE.SIDE_SPLIT, ENGINE.SIDE_CONFLICT, ENGINE.CC_NO_PAIR, ENGINE.SIDE_NOT_COMPOSED]) {
    const got = run(head, { at: HOLE, kind: "cc", reason, field: "side" });
    assert.deepEqual(got.overrides.find((o) => o.kind === "cc"), { at: HOLE, kind: "cc", tol: "±0.05" }, `the c/c tol stays: ${reason}`);
  }
  // field tol: the side stays (CC_TOL_OTHER on a {tol, side} row; legacy CC_TOL_NOT_COMPOSED)
  for (const reason of [ENGINE.CC_TOL_OTHER, ENGINE.CC_TOL_NOT_COMPOSED]) {
    const got = run(head, { at: HOLE, kind: "cc", reason, field: "tol" });
    assert.deepEqual(got.ops, [{ op: "override_dimension", at: HOLE, kind: "cc", tol: null, reason: "" }], reason);
    assert.deepEqual(got.overrides.find((o) => o.kind === "cc"), { at: HOLE, kind: "cc", side: "right" }, "the side stays");
  }
  // field from: the side stays
  const got = run(head, { at: HOLE, kind: "pos_y", reason: ENGINE.FROM_RELATION, field: "from" });
  assert.deepEqual(got.overrides.find((o) => o.kind === "pos_y"), { at: HOLE, kind: "pos_y", side: "left" });
  // The legacy render of a cc {tol, side} reports two entries (s8_legacy): Drop one, then the other, empties the row.
  const after = run(head, { at: HOLE, kind: "cc", reason: ENGINE.CC_TOL_NOT_COMPOSED, field: "tol" });
  const headAfter = { ...head, overrides: after.overrides };
  assert.deepEqual(run(headAfter, { at: HOLE, kind: "cc", reason: ENGINE.SIDE_NOT_COMPOSED, field: "side" }).ops, [{ op: "remove_override", at: HOLE, kind: "cc", reason: "" }], "only that field left: the entry goes");
  // No field: the whole entry goes, whatever the reason says (the reason is no longer read).
  assert.deepEqual(run(head, { at: HOLE, kind: "pos_y", reason: ENGINE.SIDE_NO_STACK }).ops, [{ op: "remove_override", at: HOLE, kind: "pos_y", reason: "" }]);
  assert.deepEqual(run(head, { at: HOLE, kind: "cc", reason: ENGINE.SIDE_CONFLICT }).ops, [{ op: "remove_override", at: HOLE, kind: "cc", reason: "" }]);
  assert.deepEqual(run(head, { at: HOLE, kind: "cc", reason: ENGINE.CC_TOL_OTHER }).ops, [{ op: "remove_override", at: HOLE, kind: "cc", reason: "" }]);
  assert.deepEqual(run(head, { at: HOLE, kind: "pos_y", reason: ENGINE.NO_FEATURE }).ops, [{ op: "remove_override", at: HOLE, kind: "pos_y", reason: "" }]);
  const sideOnly = M.applySpecOps(M.emptyPatch(null), [od({ kind: "pos_y", side: "left" })]).patch;
  assert.deepEqual(run(sideOnly, { at: HOLE, kind: "pos_y", reason: ENGINE.SIDE_NO_STACK }).ops, [{ op: "remove_override", at: HOLE, kind: "pos_y", reason: "" }]);
  // A field the stored entry no longer carries (already dropped): nothing to post, the rest is not touched.
  const fromOnly = M.applySpecOps(M.emptyPatch(null), [od({ kind: "pos_y", from: "max" })]).patch;
  assert.equal(F.drUnmatchedDropOps({ at: HOLE, kind: "pos_y", reason: ENGINE.SIDE_NO_STACK, field: "side" }, fromOnly), null);
  assert.equal(F.drUnmatchedDropOps({ pair: true }, head), null);
  assert.doesNotMatch(app.match(/\n  const drUnmatchedDropOps = ([\s\S]+?\n  \};)\n/)[1], /\\bside\\b/, "no guess from the reason");
});

test("review 2: a field Drop keeps the entry's row in overrides[] (the engine's c/c tolerance is the later row's), is never refused on a drawing not composed, and a stale line has no Drop", () => {
  const F = dropKit();
  // BEFORE = [H23 cc {±0.05, left}, H22 cc {±0.1, right}]: the engine prints ±0.1 (overrides[1]).
  const head = M.applySpecOps(M.emptyPatch(null), [od({ kind: "cc", tol: "±0.05", side: "left" }), od({ at: OTHER, kind: "cc", tol: "±0.1", side: "right" })]).patch;
  const ops = F.drUnmatchedDropOps({ at: HOLE, kind: "cc", reason: ENGINE.SIDE_CONFLICT, field: "side" }, head);
  assert.deepEqual(ops, [{ op: "override_dimension", at: HOLE, kind: "cc", side: null, reason: "" }]);
  const after = M.applySpecOps(head, ops);
  assert.deepEqual(after.rejected || [], []);
  assert.deepEqual(plain(after.patch.overrides), [{ at: HOLE, kind: "cc", tol: "±0.05" }, { at: OTHER, kind: "cc", tol: "±0.1", side: "right" }], "H23 stays row 0: H22's ±0.1 still wins");
  // Not composed: the clear is admitted (it adds nothing), so a Drop never shows a refusal.
  for (const u of [{ at: HOLE, kind: "cc", reason: ENGINE.CC_TOL_NOT_COMPOSED, field: "tol" }, { at: HOLE, kind: "cc", reason: ENGINE.SIDE_NOT_COMPOSED, field: "side" }]) {
    for (const op of F.drUnmatchedDropOps(u, head)) {
      const v = M.validateOp(op);
      assert.ok(v.ok, JSON.stringify(op));
      assert.equal(M.contextRefusal(v.ok, { composed: false, panel: true }), null, JSON.stringify(op));
    }
  }
  const py = M.applySpecOps(M.emptyPatch(null), [od({ kind: "pos_y", from: "max", side: "left" })]).patch;
  for (const op of F.drUnmatchedDropOps({ at: HOLE, kind: "pos_y", reason: ENGINE.FROM_RELATION, field: "from" }, py)) assert.equal(M.contextRefusal(M.validateOp(op).ok, { composed: false }), null);
  // A stale line (the field already gone): no Drop button at all, so a click never does nothing.
  assert.match(app, /editable && drUnmatchedDropOps\(u, headPatch\(\)\) && \(!u\.pair \|\| drPatchHasPair\(headPatch\(\), u\)\)/);
});

test("review 2: override_dimension { <field>: null } clears in place; alone, on a field the kind has, on an entry that exists", () => {
  const head = M.applySpecOps(M.emptyPatch(null), [od({ kind: "dia", tol: "±0.1", name: "cup" }), od({ at: OTHER, kind: "pos_y", from: "max", side: "left" })]).patch;
  const clear = (o) => M.validateOp(od(o));
  assert.ok(clear({ kind: "dia", name: null }).ok);
  assert.ok(clear({ kind: "cc", tol: null, side: null }).ok);
  assert.match(clear({ kind: "cc", tol: null, side: "left" }).reason, /cleared \(null\) in an op of its own/);
  assert.match(clear({ kind: "pos_x", side: null }).reason, /kind pos_x has no side to clear/);
  assert.match(clear({ kind: "pos_y", tol: null }).reason, /kind pos_y has no tol to clear/);
  assert.match(clear({ kind: "depth", name: null }).reason, /kind depth has no name to clear/);
  const r = M.applySpecOps(head, [clear({ kind: "dia", tol: null }).ok]);
  assert.deepEqual(plain(r.patch.overrides), [{ at: HOLE, kind: "dia", name: "cup" }, { at: OTHER, kind: "pos_y", from: "max", side: "left" }]);
  // Nothing left: the entry goes, the rest keep their order.
  const r2 = M.applySpecOps(head, [od({ kind: "dia", tol: null, name: null })]);
  assert.deepEqual(plain(r2.patch.overrides), [{ at: OTHER, kind: "pos_y", from: "max", side: "left" }]);
  // No entry: refused like remove_override.
  assert.equal(M.applySpecOps(head, [od({ kind: "cc", side: null })]).rejected.length, 1);
  // A clear is never refused on a drawing not composed, and draws as itself.
  assert.equal(M.contextRefusal(clear({ kind: "cc", tol: null }).ok, { composed: false }), null);
  const c = { at: HOLE, kind: "cc", side: null };
  assert.equal(M.drawableOverride(c, { composed: false }), c);
  assert.equal(M.inertOp(od({ kind: "cc", side: null }), { composed: false }), null);
});

test("alignment: an unmatched entry names its field in plain words", () => {
  const W = new Function("specCore", "drAtWords", "drNum", `
    const DR_FIELD_WORDS = ${app.match(/\n  const DR_FIELD_WORDS = (\{[^\n]+\});\n/)[1]};
    const drUnmatchedWords = ${app.match(/\n  const drUnmatchedWords = ([\s\S]+?\);)\n/)[1]}
    return drUnmatchedWords;
  `)(() => M, () => "Ø5 at (37, 2150)", String);
  assert.equal(W({ at: HOLE, kind: "cc", field: "tol", reason: ENGINE.CC_TOL_OTHER }), `cc tolerance on Ø5 at (37, 2150) — ${ENGINE.CC_TOL_OTHER}`);
  assert.equal(W({ at: HOLE, kind: "pos_y", field: "side", reason: ENGINE.SIDE_NO_STACK }), `pos_y side on Ø5 at (37, 2150) — ${ENGINE.SIDE_NO_STACK}`);
  assert.equal(W({ at: HOLE, kind: "pos_y", field: "from", reason: ENGINE.FROM_RELATION }), `pos_y from on Ø5 at (37, 2150) — ${ENGINE.FROM_RELATION}`);
  assert.equal(W({ at: HOLE, kind: "cc", reason: ENGINE.CC_NO_PAIR }), `cc on Ø5 at (37, 2150) — ${ENGINE.CC_NO_PAIR}`);
});

test("alignment: the compare strip keeps two field entries of one row apart, and portal-api passes them through", async () => {
  const core = readFileSync(new URL("../supabase/functions/_shared/render-job-core.mjs", import.meta.url), "utf8");
  assert.match(core, /JSON\.stringify\(x \?\? null\)\)/, "an override entry is keyed by its whole JSON, field included");
  const api = readFileSync(new URL("../supabase/functions/portal-api/index.ts", import.meta.url), "utf8");
  assert.match(api, /const unmatched = Array\.isArray\(result\.unmatched_overrides\) \? result\.unmatched_overrides\.slice\(0, 200\) : \[\];/);
  const { previewSummary } = await import("../supabase/functions/_shared/render-job-core.mjs");
  const tolE = { at: HOLE, kind: "cc", reason: ENGINE.CC_TOL_NOT_COMPOSED, field: "tol" };
  const sideE = { at: HOLE, kind: "cc", reason: ENGINE.SIDE_NOT_COMPOSED, field: "side" };
  const s = previewSummary({ result: { candidate: { unmatched_overrides: [tolE, sideE] }, before: { unmatched_overrides: [tolE] } } });
  assert.equal(s.unmatched.overrides.length, 1);
  assert.match(s.unmatched.overrides[0], /"field":"side"/);
});

test("review: Side shows only for a hole drilled into the face, never on an edge hole's height row (the engine's SIDE_NO_STACK, case type_seed_left_revB_side_no_stack)", () => {
  const K = formKit({ composed: true });
  // H47 on type_seed_left_revB: a rear-edge hole whose height row stands on face 3.
  assert.deepEqual(K.labels(K.open("openFromForm", { sheet: 3, feature: "H47", kind: "pos_y", value: 2309, at: EDGE_HOLE, view: "face 3" })), ["From", "Tolerance"]);
  assert.deepEqual(K.labels(K.open("openCcForm", { sheet: 3, feature: "H47", kind: "cc", value: 32, at: EDGE_HOLE, view: "face 3" })), ["Tolerance"]);
  assert.deepEqual(K.labels(K.open("openFromForm", { sheet: 2, feature: "H22", kind: "pos_y", at: HOLE, view: "face 2" })), ["From", "Tolerance", "Side"], "a face hole keeps Side");
});

test("review: the c/c form finds the pair's entry on either hole and overwrites it in place", async () => {
  const dims = [{ sheet: 2, feature: "H22", kind: "cc", at: HOLE, partner: "H23", view: "face 2" }, { sheet: 2, feature: "H23", kind: "pos_x", at: PARTNER, view: "face 2" }];
  const K = formKit({ composed: true, overrides: [{ at: PARTNER, kind: "cc", tol: "±0.05", side: "left" }], dims });
  const f = K.open("openCcForm", dims[0]);
  assert.equal(f.querySelector("input").value, "±0.05", "the partner's tol fills the box");
  const side = f.querySelector("select");
  assert.equal(side.value, "left");
  side._value = "right"; side.onchange();
  await K.button(f, "Apply").onclick();
  assert.deepEqual(K.posted, [{ op: "override_dimension", at: PARTNER, kind: "cc", side: "right", reason: "" }], "written on the partner: one entry, no conflict");
  const merged = M.applySpecOps({ ...M.emptyPatch(null), overrides: [{ at: PARTNER, kind: "cc", tol: "±0.05", side: "left" }] }, K.posted).patch.overrides;
  assert.equal(merged.length, 1);
  assert.deepEqual(plain(merged[0]), { at: PARTNER, kind: "cc", tol: "±0.05", side: "right" });
  // Nothing stored on either hole: the row's own hole.
  const K2 = formKit({ composed: true, dims });
  const f2 = K2.open("openCcForm", dims[0]);
  const t2 = f2.querySelector("input"); t2.value = "±0.1"; t2.oninput();
  await K2.button(f2, "Apply").onclick();
  assert.deepEqual(K2.posted, [{ op: "override_dimension", at: HOLE, kind: "cc", tol: "±0.1", reason: "" }]);
});

test("review: on a drawing known not composed, × and Revert put back a pos_y's from without its side; the history does not call it inert", () => {
  const N = { composed: false };
  assert.deepEqual(M.drawableOverride({ at: HOLE, kind: "pos_y", from: "max", side: "left" }, N), { at: HOLE, kind: "pos_y", from: "max" });
  assert.equal(M.drawableOverride({ at: HOLE, kind: "pos_y", side: "left" }, N), null);
  assert.equal(M.drawableOverride({ at: HOLE, kind: "pos", tol: "±0.1" }, N), null);
  assert.equal(M.drawableOverride({ at: HOLE, kind: "cc", tol: "±0.1", side: "left" }, N), null);
  assert.equal(M.drawableOverride({ at: EDGE_HOLE, kind: "pos_t", from: "outside" }, N), null);
  const fromOnly = { at: HOLE, kind: "pos_y", from: "max" };
  assert.equal(M.drawableOverride(fromOnly, N), fromOnly);
  const entry = { at: HOLE, kind: "pos_y", from: "max", side: "left" };
  for (const ctx of [{ composed: true }, {}, { composed: null }]) assert.equal(M.drawableOverride(entry, ctx), entry);
  // the history: the datum draws, so the op is not "does nothing"; a side alone still is
  assert.equal(M.inertOp(od(entry), N), null);
  assert.equal(M.inertOp(od({ kind: "pos_y", side: "left" }), N), M.HONESTY_WORDS.side_not_composed);
  assert.equal(M.inertOp(od({ kind: "pos", tol: "±0.1" }), N), M.HONESTY_WORDS.pos_tol_not_composed);
  // contextRefusal still refuses a NEW { from, side } whole (Q15)
  assert.ok(M.contextRefusal(M.validateOp(od(entry)).ok, N));

  const F = wordsKit();
  const H = new Function("specCore", `${grab("drRevertHere")}\n return drRevertHere;`)(() => M);
  // × on a pending from change: the accepted entry comes back as its from; the server admits every op.
  const lines = F.drPendingLines({ overrides: [entry] }, { overrides: [{ at: HOLE, kind: "pos_y", from: "min", side: "left" }] }, N);
  assert.deepEqual(lines[0].remove, [{ op: "override_dimension", at: HOLE, kind: "pos_y", from: "max", reason: "" }, { op: "override_dimension", at: HOLE, kind: "pos_y", side: null, reason: "" }]);
  for (const op of lines[0].remove) assert.equal(M.contextRefusal(M.validateOp(op).ok, N), null, JSON.stringify(op));
  assert.deepEqual(plain(M.applySpecOps(M.applySpecOps(M.emptyPatch(null), [od({ kind: "pos_y", from: "min", side: "left" })]).patch, lines[0].remove).patch.overrides), [entry].map(({ side: _s, ...r }) => r));
  // composed: the side comes back too
  assert.deepEqual(F.drPendingLines({ overrides: [entry] }, { overrides: [{ ...entry, from: "min" }] }, { composed: true })[0].remove[0], { ...F.drOverrideOp(entry), reason: "" });
  // an accepted pos tol that is gone on a drawing not composed: nothing to put back, no ×
  assert.equal(F.drPendingLines({ overrides: [{ at: HOLE, kind: "pos", tol: "±0.1" }] }, { overrides: [] }, N)[0].remove, null);
  // Revert to a snapshot with { from, side }: the from comes back, the side is left out
  const rev = H(F.drRevertOps({ overrides: [] }, { overrides: [entry, { at: HOLE, kind: "pos", tol: "±0.1" }] }), N);
  assert.deepEqual(rev.ops, [{ op: "override_dimension", at: HOLE, kind: "pos_y", from: "max", reason: "" }]);
  assert.equal(H(F.drRevertOps({ overrides: [] }, { overrides: [entry] }), { composed: true }).ops[0].side, "left");
  assert.equal(H(F.drRevertOps({ overrides: [] }, { overrides: [entry] }), { composed: null }).ops[0].side, "left", "unknown: nothing stripped");
});
