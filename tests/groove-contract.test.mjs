// GROOVES contract F — the shared fixture of groove rules, accepted and refused, that the portal core and
// the engine (fusion_scripts/proofs/types/groove_contract.json) both read. The portal reads all of it,
// the words included; when the engine checkout is on this machine, its copy must be byte-identical and
// every rule of every engine type body must hold under the portal's checkRule.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const C = await import(new URL("../supabase/functions/_shared/template-rules-core.mjs", import.meta.url));
const FIXTURE = new URL("./fixtures/groove-rule-contract.json", import.meta.url);
const fixtureBytes = readFileSync(FIXTURE);
const F = JSON.parse(fixtureBytes.toString("utf8"));

const ENGINE_TYPES = process.env.VALCYRA_ENGINE_TYPES
  || "/Users/famqvick/Documents/Claude/Projects/VALCYRA Interiors/fusion_scripts/proofs/types";
const engineSkip = existsSync(ENGINE_TYPES) ? false : `engine checkout absent (${ENGINE_TYPES})`;

test("fixture: every accepted groove rule holds and reads as its words", () => {
  assert.ok(F.accepted.length >= 3);
  for (const a of F.accepted) {
    assert.deepEqual(C.checkRule(a.rule, C.DEFAULT_EDGES), [], a.rule.id);
    assert.equal(C.isGrooveRule(a.rule), true, a.rule.id);
    const d = C.describeRule(a.rule);
    assert.equal(d.takes, a.words.takes, a.rule.id);
    assert.equal(d.measured, a.words.measured, a.rule.id);
    assert.ok(Array.isArray(a.expect_taken_left_revB), a.rule.id);
    assert.ok(a.expect_taken_left_revB.every((id) => /^G\d+$/.test(id)), "a groove rule takes G ids only");
  }
});

test("fixture: every refused rule is refused with its pinned words", () => {
  assert.ok(F.refused.length >= 7);
  for (const r of F.refused) {
    assert.ok(C.RULE_ID.test(r.rule.id), r.rule.id);
    const errs = C.checkRule(r.rule, C.DEFAULT_EDGES);
    assert.ok(errs.some((e) => e.includes(r.error)), `${r.rule.id}: "${r.error}" in ${JSON.stringify(errs)}`);
  }
});

test("engine copy: groove_contract.json is byte-identical to the portal's fixture", { skip: engineSkip }, () => {
  const p = join(ENGINE_TYPES, "groove_contract.json");
  assert.ok(existsSync(p), `${p} missing`);
  assert.ok(readFileSync(p).equals(fixtureBytes), "the engine's groove_contract.json differs from tests/fixtures/groove-rule-contract.json");
});

// Three pre-grooves engine proof bodies carry ids shorter than RULE_ID allows (r_ + 6-24 characters); the
// engine never checks the id's shape and those files are pinned there, so they are listed here by name.
// Their SHAPE must still hold; any other refusal, or a short id in any other place, fails.
const SHORT_IDS_IN_ENGINE_PROOFS = new Set(["cc_cases.json:r_sixes", "cc_cases.json:r_nines", "edge_hole_datums.json:r_foot"]);
const ID_WORDS = "rule id must look like r_xxxxxx";

test("engine bodies: every rule of every proofs/types body holds under checkRule", { skip: engineSkip }, () => {
  const files = readdirSync(ENGINE_TYPES).filter((f) => f.endsWith(".json") && f !== "groove_contract.json");
  let n = 0;
  const shortSeen = new Set();
  for (const f of files) {
    const body = JSON.parse(readFileSync(join(ENGINE_TYPES, f), "utf8"));
    if (!body || !Array.isArray(body.rules)) continue;
    for (const rule of body.rules) {
      const key = `${f}:${rule && rule.id}`;
      let errs = C.checkRule(rule, body.edges);
      if (SHORT_IDS_IN_ENGINE_PROOFS.has(key) && errs.includes(ID_WORDS)) { shortSeen.add(key); errs = errs.filter((e) => e !== ID_WORDS); }
      assert.deepEqual(errs, [], key);
      n++;
    }
  }
  assert.ok(n > 0, "no rules found in the engine's type bodies");
  // When the engine renames them, this list must shrink with it.
  assert.deepEqual([...shortSeen].sort(), [...SHORT_IDS_IN_ENGINE_PROOFS].sort(), "the short-id list names only what the engine still holds");
});

// ---- A groove through the render's stored summary (sandboxRenderSummary) and the preview ----
const R = await import(new URL("../supabase/functions/_shared/render-job-core.mjs", import.meta.url));
const GROOVE_RULES = [{ id: "r_backgroove", name: "Back panel groove" }, { id: "r_grooveout", name: "Groove from outside" }];

test("render summary: a groove overlap keeps its feature key, so the page reads a groove, not a hole", () => {
  const res = {
    rules: [{ id: "r_backgroove", name: "Back panel groove", count: 1, taken: ["G0"] }, { id: "r_grooveout", name: "Groove from outside", count: 1, taken: ["G0"] }],
    overlaps: [{ feature: "G0", rules: ["r_backgroove", "r_grooveout"] }, { hole: "H3", rules: ["r_backgroove", "r_grooveout"] }],
  };
  const s = R.sandboxRenderSummary(res);
  assert.deepEqual(s.overlaps, [{ feature: "G0", rules: ["r_backgroove", "r_grooveout"] }, { hole: "H3", rules: ["r_backgroove", "r_grooveout"] }]);
  // the render path and the catch path give the same words
  const viaRender = C.renderRuleNotes(s, GROOVE_RULES, null).below;
  const viaCatch = C.overlapLines({ overlaps: res.overlaps }, GROOVE_RULES);
  assert.deepEqual(viaRender.r_backgroove, ["loses 1 hole to Groove from outside", "loses 1 groove to Groove from outside"]);
  assert.deepEqual(viaRender, viaCatch);
});

test("render summary: a groove rule's not drawn yet line counts grooves", () => {
  const s = R.sandboxRenderSummary({
    rules: [{ id: "r_backgroove", name: "Back panel groove", count: 1, taken: ["G0"] }],
    not_drawn_yet: [
      { rule: "r_backgroove", property: "groove", holes: ["G0"], reason: "the sheet plan has no section of this groove: its offset, width and depth are not drawn" },
      { rule: "r_backgroove", property: "groove", holes: ["G0", "G1"], reason: "" },
    ],
  });
  assert.deepEqual(s.not_drawn_yet.map((x) => x.text), [
    "Back panel groove · section · 1 groove: the sheet plan has no section of this groove: its offset, width and depth are not drawn",
    "Back panel groove · section · 2 grooves",
  ]);
  for (const x of s.not_drawn_yet) assert.doesNotMatch(x.text, /hole|measure/);
});

test("preview: a drawing's groove override beats a groove rule (kept by this drawing); the rule's groove rows are its own", () => {
  const at = { type: "groove", axis: "x", offset: 12 };
  const row = (kind, value, extra = {}) => ({ sheet: 1, feature: "G0", kind, value, text: String(value), tol: "", at, ...extra });
  const rule9 = { id: "r_backgroove", name: "Back panel groove", taken: ["G0"], feature: "groove", measure: { thickness: "inside", tol: { width: "+0.2 -0", depth: "+0.3 -0" } } };
  const kept = C.shadowedBy([row("groove_width", 4, { level: "drawing" }), row("groove_depth", 6, { level: "type", rule: "r_backgroove" })], [rule9]);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].kind, "groove_width");
  assert.equal(kept[0].rule_id, "r_backgroove");
  // the select alone says groove too (a rule as the page holds it)
  const bySelect = { ...rule9, feature: undefined, select: [{ t: "feature", kind: "groove" }] };
  assert.equal(C.shadowedBy([row("groove_depth", 6, { level: "drawing" })], [bySelect]).length, 1);
  // a groove rule's thickness does not reach a hole's pos_t, and a hole rule's tol.depth does not reach a groove row
  assert.deepEqual(C.shadowedBy([{ ...row("pos_t", 8, { level: "drawing" }) }], [rule9]), []);
  assert.deepEqual(C.shadowedBy([row("groove_depth", 6, { level: "drawing" })], [{ id: "r_h", name: "H", taken: ["G0"], measure: { tol: { depth: "+0.3 -0" } } }]), []);
  // a groove row the engine attributes to the rule counts as that rule's change
  const before = [row("groove_offset", 8, { datum: "inside face" })];
  const after = [row("groove_offset", 8, { datum: "inside face", tol: "±0.1", level: "type", rule: "r_backgroove" })];
  const eff = C.ruleEffects(before, after, [{ id: "r_backgroove", name: "Back panel groove", count: 1 }]);
  assert.equal(eff[0].tolerances, 1);
});
