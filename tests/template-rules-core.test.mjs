// Drawing Templates phase 2 — the rule vocabulary (docs/DRAWING_TEMPLATES.md §3, §4.4).
// Shapes, words and operations; the selector itself is evaluated by the engine.
import { test } from "node:test";
import assert from "node:assert/strict";

const C = await import(new URL("../supabase/functions/_shared/template-rules-core.mjs", import.meta.url));

const PIN = {
  id: "r_pinpair", name: "Pin pairs, front", at_least: 2,
  select: [{ t: "dia", D: 5 }, { t: "place", edge: "front", op: "at", v: 37 }],
  measure: { across: "front", up: "bottom", cc: { pitch: 32, dir: "up", must: "can" } },
};
const TOP = { id: "r_topfix", name: "Top fixing", select: [{ t: "place", edge: "top", op: "within", v: 60 }], measure: { up: "top" } };

test("checkRule: the seed rules of §3.7 hold; bad shapes are named", () => {
  assert.deepEqual(C.checkRule(PIN, C.DEFAULT_EDGES), []);
  assert.deepEqual(C.checkRule(TOP), []);
  assert.ok(C.checkRule({ ...PIN, id: "x" }).some((e) => /id/.test(e)));
  assert.ok(C.checkRule({ ...PIN, name: " " }).some((e) => /name/.test(e)));
  assert.ok(C.checkRule({ ...PIN, select: [{ t: "dia", D: 0 }] }).some((e) => /diameter/.test(e)));
  assert.ok(C.checkRule({ ...PIN, select: [{ t: "dia", D: 5 }, { t: "dia", D: 8 }] }).some((e) => /one dia/.test(e)));
  assert.ok(C.checkRule({ ...PIN, select: [{ t: "place", edge: "x_min", op: "at", v: 3 }] }).some((e) => /edge/.test(e)));
  assert.ok(C.checkRule({ ...PIN, select: [{ t: "place", edge: "top", op: "between", v: 400, v2: 100 }] }).some((e) => /v2/.test(e)));
  assert.ok(C.checkRule({ ...PIN, select: [{ t: "drilled", v: "edge" }] }).some((e) => /names the edge/.test(e)));
  assert.ok(C.checkRule({ ...PIN, select: [{ t: "column", edge: "bottom", rank: 1 }] }).some((e) => /column/.test(e)));
  assert.ok(C.checkRule({ ...PIN, measure: { across: "top" } }).some((e) => /across/.test(e)));
  assert.ok(C.checkRule({ ...PIN, measure: { cc: { dir: "across", must: "can" } } }).some((e) => /Open decision 3/.test(e)));
  assert.ok(C.checkRule({ ...PIN, measure: { up: "bottom", cc: { dir: "up", must: "shall", pitch: 32 } } }).some((e) => /one or the other/.test(e)));
  assert.ok(C.checkRule({ ...PIN, measure: { tol: { pos: "0.1" } } }).some((e) => /bare number/.test(e)));
  assert.ok(C.checkRule({ ...PIN, measure: { only_at: [[1, 2]] } }).some((e) => /unknown keys/.test(e)));
  assert.ok(C.checkRule(PIN, { inside: { test: "opens_class" } }).some((e) => /diameter of the class/.test(e)));
});

test("describeRule: the words of §3.7", () => {
  const d = C.describeRule(PIN);
  assert.equal(d.takes, "Ø5, 37 from the front edge · at least 2");
  assert.equal(d.measured, "across from the front edge · up from the bottom edge · c/c 32 up, pairs, can be");
  assert.equal(C.describeRule(TOP).takes, "within 60 of the top edge");
  assert.equal(C.describeRule({ id: "r_aaaaaa", name: "x", select: [] }).measured, "from the Base default");
  assert.equal(C.describeRule({ id: "r_aaaaaa", name: "x", select: [], measure: { cc: { dir: "up", must: "shall", pitch: null } } }).measured,
    "c/c as modelled up, pairs, shall be");
  assert.equal(C.describeTerm({ t: "near", D: 35, within: 30 }), "within 30 of a Ø35");
  assert.equal(C.describeTerm({ t: "column", edge: "rear", rank: 1 }), "in the column nearest the rear edge");
  assert.equal(C.describeTerm({ t: "row", edge: "bottom", rank: 2 }), "in the 2nd row from the bottom edge");
  assert.equal(C.describeTerm({ t: "drilled", v: "edge", edge: "bottom" }), "into the bottom edge");
  assert.equal(C.describeTerm({ t: "drilled", v: "neither" }), "opening on neither face");
  assert.equal(C.describeSelect([{ t: "drilled", v: "face" }, { t: "place", edge: "top", op: "within", v: 60 }]), "in a face, within 60 of the top edge");
  assert.equal(C.describeTerm({ t: "place", edge: "bottom", op: "between", v: 100, v2: 400 }), "between 100 and 400 from the bottom edge");
});

test("describeHole: by place, never by coordinates", () => {
  assert.equal(C.describeHole({ D: 5, drilled: "inside", from: { front: 105, rear: 475, bottom: 59, top: 1941 }, pos: [105, 59] }),
    "Ø5 · 105 from the front edge · 59 up");
  assert.equal(C.describeHole({ D: 5, drilled: "inside", from: { front: 41, rear: 539, bottom: 1950, top: 12 } }),
    "Ø5 · 41 from the front edge · 12 from the top edge");
  assert.equal(C.describeHole({ D: 12, drilled: "edge", edge: "bottom", from: { front: 41, rear: 489, bottom: 0, top: 2000 } }),
    "Ø12 · into the bottom edge · 41 from the front edge");
  assert.equal(C.describeHole({ D: 2, drilled: "neither", from: { front: 20, rear: 560, bottom: 1999, top: 1 } }),
    "Ø2 · 20 from the front edge · 1 from the top edge · opening on neither face");
});

test("edges: defaults, checks and words", () => {
  assert.deepEqual(C.normaliseEdges(null), { front: { test: "as_modelled" }, bottom: { test: "as_modelled" }, inside: { test: "most_blind" } });
  assert.deepEqual(C.checkEdges({ inside: { test: "opens_class", D: 35 }, front: { test: "nearest_class", D: 35 } }), []);
  assert.ok(C.checkEdges({ rear: { test: "as_modelled" } }).some((e) => /unknown edge/.test(e)));
  assert.ok(C.checkEdges({ bottom: { test: "most_blind" } }).length);
  const words = C.describeEdges({ front: { test: "nearest_class", D: 35 }, inside: { test: "opens_class", D: 35 } }).map((r) => `${r.label} · ${r.words}`);
  assert.deepEqual(words, ["Front edge · nearest the Ø35 holes", "Bottom edge · as modelled", "Inside face · where the Ø35 holes open"]);
});

test("applyRuleOps: add, set, reorder, remove, edges; all or nothing", () => {
  let r = C.applyRuleOps(C.emptyRuleBody(), [{ op: "add_rule", rule: PIN }, { op: "add_rule", rule: TOP }]);
  assert.ok(r.ok);
  assert.deepEqual(r.body.rules.map((x) => x.id), ["r_pinpair", "r_topfix"]);
  assert.equal(r.body.rules[1].at_least, 0);
  const two = r.body;
  r = C.applyRuleOps(two, [{ op: "reorder_rules", ids: ["r_topfix", "r_pinpair"] }]);
  assert.deepEqual(r.body.rules.map((x) => x.id), ["r_topfix", "r_pinpair"]);
  assert.equal(C.applyRuleOps(two, [{ op: "reorder_rules", ids: ["r_topfix"] }]).ok, false);
  r = C.applyRuleOps(two, [{ op: "set_rule", rule: { ...TOP, measure: { up: "top", tol: { pos: "+-0.1" } } } }]);
  assert.equal(r.body.rules[1].measure.tol.pos, "±0.1");
  // A bad second op leaves the body untouched and names its index.
  r = C.applyRuleOps(two, [{ op: "remove_rule", id: "r_topfix" }, { op: "add_rule", rule: PIN }]);
  assert.equal(r.ok, false);
  assert.equal(r.errors[0].index, 1);
  assert.equal(two.rules.length, 2);
  r = C.applyRuleOps(two, [{ op: "set_edges", edges: { inside: { test: "opens_class", D: 35 } } }]);
  assert.deepEqual(r.body.edges.inside, { test: "opens_class", D: 35 });
  assert.deepEqual(r.body.edges.front, { test: "as_modelled" });
  assert.equal(C.applyRuleOps(two, [{ op: "set_datum" }]).ok, false);
});

test("describeRuleOps: the CHANGE list", () => {
  const ops = [
    { op: "add_rule", rule: PIN }, { op: "add_rule", rule: TOP },
    { op: "set_rule", rule: { ...TOP, name: "Top fixing" } }, { op: "reorder_rules", ids: ["r_topfix", "r_pinpair"] },
    { op: "set_edges", edges: { inside: { test: "most_blind" } } }, { op: "remove_rule", id: "r_pinpair" },
  ];
  assert.deepEqual(C.describeRuleOps(C.emptyRuleBody(), ops), [
    "+ Pin pairs, front", "+ Top fixing", "Top fixing changed", "Rules reordered", "Inside face · most blind holes", "− Pin pairs, front",
  ]);
});

test("catchCounts and overlapLines: the later rule wins", () => {
  const part = {
    status: "ok", rules: [{ id: "r_pinpair", taken: ["H1", "H2", "H3"] }, { id: "r_topfix", taken: ["H3"] }],
    base_default: ["H9"], overlaps: [{ hole: "H3", rules: ["r_topfix", "r_pinpair"] }],
  };
  assert.deepEqual(C.catchCounts(part), { base_default: 1, r_pinpair: 3, r_topfix: 1 });
  assert.equal(C.catchCounts({ status: "failed" }), null);
  assert.deepEqual(C.overlapLines(part, [PIN, TOP]), { r_pinpair: ["loses 1 hole to Top fixing"] });
});

test("ruleIdFrom and mm", () => {
  assert.equal(C.ruleIdFrom("A1B2-C3D4-E5"), "r_a1b2c3d4e5");
  assert.equal(C.ruleIdFrom("ab"), null);
  assert.equal(C.mm(12.5), "12.5"); assert.equal(C.mm(0.333), "0.33"); assert.equal(C.mm(37), "37");
});

// Phase 4 (Engine II, item 10): a relation between two groups, today's CTQ, as a rule (§3.3 last paragraph).
const CTQ = {
  id: "r_ctqrear", name: "CTQ", at_least: 2,
  select: [{ t: "dia", D: 8 }, { t: "place", edge: "rear", op: "at", v: 11 }],
  measure: { relation: { to: [{ t: "dia", D: 5 }, { t: "place", edge: "rear", op: "at", v: 91 }], within: 60, dir: "up", label: "CTQ" } },
};

test("relation: the CTQ rule holds, reads in words, and its bad shapes are named", () => {
  assert.deepEqual(C.checkRule(CTQ, C.DEFAULT_EDGES), []);
  assert.equal(C.describeRule(CTQ).measured, "CTQ to the nearest Ø5, 91 from the rear edge, within 60 in height");
  const rel = (change) => ({ ...CTQ, measure: { relation: { ...CTQ.measure.relation, ...change } } });
  assert.equal(C.describeRule(rel({ dir: "across", within: 12.5, label: "Fit" })).measured, "Fit to the nearest Ø5, 91 from the rear edge, within 12.5 across");
  // a named direction, never a distance in the plane: "within 60" alone is refused
  assert.ok(C.checkRule(rel({ dir: undefined })).some((e) => /dir up \(in height\) or across/.test(e)));
  assert.ok(C.checkRule(rel({ dir: "plane" })).some((e) => /dir up/.test(e)));
  assert.ok(C.checkRule(rel({ within: 0 })).some((e) => /within must be a distance above 0/.test(e)));
  assert.ok(C.checkRule(rel({ to: [] })).some((e) => /at least one term/.test(e)));
  assert.ok(C.checkRule(rel({ to: [{ t: "dia", D: 0 }] })).some((e) => /relation term 1: dia/.test(e)));
  assert.ok(C.checkRule(rel({ label: " " })).some((e) => /relation label/.test(e)));
  assert.ok(C.checkRule(rel({ about: "H3" })).some((e) => /relation: unknown keys about/.test(e)));
  assert.ok(C.checkRule({ ...CTQ, measure: { relation: "CTQ" } }).some((e) => /relation must be an object/.test(e)));
  // beside the other parts of a measure, and through the operations
  assert.deepEqual(C.checkRule({ ...CTQ, measure: { across: "rear", up: "bottom", relation: CTQ.measure.relation } }), []);
  const noLabel = rel({}); delete noLabel.measure.relation.label;
  assert.deepEqual(C.checkRule(noLabel), []);
  assert.equal(C.describeRule(noLabel).measured, "CTQ to the nearest Ø5, 91 from the rear edge, within 60 in height");
  const r = C.applyRuleOps(C.emptyRuleBody(), [{ op: "add_rule", rule: PIN }, { op: "add_rule", rule: noLabel }]);
  assert.ok(r.ok);
  assert.equal(r.body.rules[1].measure.relation.label, "CTQ");
  assert.deepEqual(r.body.rules[1].measure.relation.to, CTQ.measure.relation.to);
  assert.equal(r.body.rules[0].measure.relation, undefined);       // a rule without a relation is untouched
  assert.deepEqual(C.RELATION_DIRS, ["up", "across"]);
});

test("normaliseRuleBody: a type body keeps its edge bands by edge word, through apply too", () => {
  const body = { rules: [PIN], edges: C.DEFAULT_EDGES, edge_band: { front: " EB 1.2 R1 ", rear: "EB 0.4", left: "no such edge", top: "", bottom: 7 } };
  assert.deepEqual(C.normaliseRuleBody(body).edge_band, { front: "EB 1.2 R1", rear: "EB 0.4" });
  const r = C.applyRuleOps(body, []);
  assert.ok(r.ok);
  assert.deepEqual(r.body.edge_band, { front: "EB 1.2 R1", rear: "EB 0.4" });
  const r2 = C.applyRuleOps(body, [{ op: "remove_rule", id: PIN.id }]);
  assert.ok(r2.ok);
  assert.deepEqual(r2.body.edge_band, { front: "EB 1.2 R1", rear: "EB 0.4" });
  // additive: a body without it has exactly the keys it always had
  assert.deepEqual(Object.keys(C.normaliseRuleBody({ rules: [PIN] })), ["rules", "edges"]);
  assert.deepEqual(Object.keys(C.normaliseRuleBody({ rules: [], edge_band: { left: "x" } })), ["rules", "edges"]);
  assert.deepEqual(Object.keys(C.emptyRuleBody()), ["rules", "edges"]);
  assert.deepEqual(C.BAND_EDGES, ["front", "rear", "bottom", "top"]);
});

// ----------------------------------------------------------------- phase 5: Bring up
const SHELF = { id: "r_shelff", name: "Shelf supports, front", select: [{ t: "dia", D: 5 }], measure: { across: "front" } };
const add = (rule) => ({ op: "add_rule", rule });

test("replayRuleOps: every operation kept on the start it was made on", () => {
  const ops = [add(PIN), add(TOP), { op: "set_rule", rule: { ...PIN, at_least: 4 } }, { op: "reorder_rules", ids: ["r_topfix", "r_pinpair"] },
    { op: "set_edges", edges: { inside: { test: "as_modelled" } } }];
  const r = C.replayRuleOps(C.emptyRuleBody(), ops);
  assert.deepEqual(r.kept, [0, 1, 2, 3, 4]);
  assert.deepEqual(r.blocked, []);
  assert.deepEqual(r.body, C.applyRuleOps(C.emptyRuleBody(), ops).body, "the same body applyRuleOps builds in one go");
  assert.deepEqual(C.replayRuleOps(C.emptyRuleBody(), []), { body: C.emptyRuleBody(), kept: [], blocked: [] });
  assert.deepEqual(C.replayRuleOps(null, null), { body: C.emptyRuleBody(), kept: [], blocked: [] });
});

test("replayRuleOps: an operation whose rule is gone is listed in words; the later ones still apply", () => {
  // The sandbox was made on a version holding PIN and TOP; the new version has TOP only.
  const ops = [{ op: "set_rule", rule: { ...PIN, at_least: 4 } }, { op: "remove_rule", id: "r_pinpair" }, add(SHELF),
    { op: "set_rule", rule: { ...TOP, at_least: 1 } }];
  const newStart = C.applyRuleOps(C.emptyRuleBody(), [add(TOP)]).body;
  const r = C.replayRuleOps(newStart, ops);
  assert.deepEqual(r.kept, [2, 3]);
  assert.deepEqual(r.blocked, [
    { index: 0, line: "Pin pairs, front changed", error: "no rule r_pinpair" },
    { index: 1, line: "− a rule", error: "no rule r_pinpair" },
  ]);
  assert.deepEqual(r.body.rules.map((x) => [x.id, x.at_least]), [["r_topfix", 1], ["r_shelff", 0]]);
});

test("replayRuleOps: an added rule whose id the new version already holds, and a reorder that no longer lists every rule", () => {
  const newStart = C.applyRuleOps(C.emptyRuleBody(), [add(PIN), add(SHELF)]).body;
  const r = C.replayRuleOps(newStart, [add(PIN), add(TOP), { op: "reorder_rules", ids: ["r_topfix", "r_pinpair"] }]);
  assert.deepEqual(r.kept, [1]);
  assert.deepEqual(r.blocked, [
    { index: 0, line: "+ Pin pairs, front", error: "rule r_pinpair exists" },
    { index: 2, line: "Rules reordered", error: "reorder_rules must list every rule once" },
  ]);
  assert.deepEqual(r.body.rules.map((x) => x.id), ["r_pinpair", "r_shelff", "r_topfix"]);
  // a malformed operation is blocked, not thrown
  assert.equal(C.replayRuleOps(newStart, [{ op: "nope" }]).blocked.length, 1);
});

test("sandboxBehind: the Base only, the type only, both, neither", () => {
  const b3 = { id: "b3", version: 3 }, b4 = { id: "b4", version: 4 }, t1 = { id: "t1", version: 1 }, t2 = { id: "t2", version: 2 };
  assert.equal(C.sandboxBehind({ baseVersionId: "b3", baseCurrent: b3, startedFromVersionId: null, typeCurrent: null }), null);
  assert.equal(C.sandboxBehind({ baseVersionId: "b3", baseCurrent: b3, startedFromVersionId: "t1", typeCurrent: t1 }), null);
  assert.deepEqual(C.sandboxBehind({ baseVersionId: "b3", baseVersion: 3, baseCurrent: b4, startedFromVersionId: null, typeCurrent: null }),
    { base: { from: { id: "b3", version: 3 }, to: b4 }, type: null });
  assert.deepEqual(C.sandboxBehind({ baseVersionId: "b4", baseCurrent: b4, startedFromVersionId: "t1", startedFromVersion: 1, typeCurrent: t2 }),
    { base: null, type: { from: { id: "t1", version: 1 }, to: t2 } });
  assert.deepEqual(C.sandboxBehind({ baseVersionId: "b3", baseVersion: 3, baseCurrent: b4, startedFromVersionId: "t1", startedFromVersion: 1, typeCurrent: t2 }),
    { base: { from: { id: "b3", version: 3 }, to: b4 }, type: { from: { id: "t1", version: 1 }, to: t2 } });
  // a type that got its first version after the sandbox was started
  assert.deepEqual(C.sandboxBehind({ baseVersionId: "b3", baseCurrent: b3, startedFromVersionId: null, typeCurrent: t1 }),
    { base: null, type: { from: { id: null, version: null }, to: t1 } });
  // a sandbox from before its Base was recorded is not behind; neither is one with no Base at all
  assert.equal(C.sandboxBehind({ baseVersionId: null, baseCurrent: b4, startedFromVersionId: null, typeCurrent: null }), null);
  assert.equal(C.sandboxBehind({ baseVersionId: "b3", baseCurrent: null }), null);
  assert.equal(C.sandboxBehind(), null);
});

// ---- Phase 5: a sandbox render as the page reads it --------------------------
const SUM = {
  verdict: "pass", verify_ok: true, pages: 3, base_default: 19, base_version_id: "base-3",
  rules: [{ id: "r_pinpair", name: "Pin pairs, front", count: 8 }, { id: "r_topfix", name: "Top fixing", count: 1 }],
  rule_findings: [], overlaps: [], lost_partners: [], not_drawn_yet: [], edges: null,
  rule_rows_mismatches: 0, shall_be_findings: [], misprints: 0,
};
const REN = { item_id: "i1", component_id: "c1", state: "fresh", status: "done", verdict: "pass", failure: null, error: null,
  job_id: "j1", body_sha256: "aaa", summary: SUM, finished_at: "2026-11-28T09:14:00Z" };

test("renderStateNow: the page's fingerprint has the last word on fresh", () => {
  const now = { bodySha: "aaa", baseVersionId: "base-3" };
  assert.equal(C.renderStateNow(null, now), "none");
  assert.equal(C.renderStateNow(undefined), "none");
  assert.equal(C.renderStateNow({ state: "odd" }, now), "none");
  assert.equal(C.renderStateNow(REN, now), "fresh");
  assert.equal(C.renderStateNow(REN, { bodySha: "bbb", baseVersionId: "base-3" }), "stale", "an operation was applied since");
  assert.equal(C.renderStateNow(REN, { bodySha: "aaa", baseVersionId: "base-4" }), "stale", "the sandbox was brought up since");
  assert.equal(C.renderStateNow(REN, {}), "fresh", "nothing to compare with: the server's word stands");
  assert.equal(C.renderStateNow(REN), "fresh");
  for (const s of ["queued", "running", "stale", "failed"]) assert.equal(C.renderStateNow({ ...REN, state: s }, now), s);
  // A render with no fingerprint recorded is not turned stale by the page.
  assert.equal(C.renderStateNow({ ...REN, body_sha256: null, summary: null }, { bodySha: "bbb", baseVersionId: "base-4" }), "fresh");
});

test("renderHasSheets: drawn with a verdict, passed or not; a named failure has none", () => {
  assert.equal(C.renderHasSheets(REN), true);
  assert.equal(C.renderHasSheets({ ...REN, verdict: "fail" }), true);
  assert.equal(C.renderHasSheets({ ...REN, verdict: "failure" }), false);
  assert.equal(C.renderHasSheets({ ...REN, job_id: null }), false);
  assert.equal(C.renderHasSheets({ ...REN, verdict: null }), false);
  assert.equal(C.renderHasSheets(null), false);
});

test("renderVerdictWords: PASS and FAIL with the stamp, the named failure, the item's error, nothing while there is no render to speak of", () => {
  assert.deepEqual(C.renderVerdictWords(REN, "fresh", "28/11 10:14"), { text: "PASS · 28/11 10:14", warn: false });
  assert.deepEqual(C.renderVerdictWords(REN, "fresh", ""), { text: "PASS", warn: false });
  assert.deepEqual(C.renderVerdictWords({ ...REN, verdict: "fail" }, "fresh", "28/11 10:14"), { text: "FAIL · 28/11 10:14", warn: true });
  assert.deepEqual(C.renderVerdictWords({ ...REN, verdict: "failure", failure: "cannot tell the inside face: 40 / 38" }, "fresh", "28/11 10:14"),
    { text: "cannot tell the inside face: 40 / 38", warn: true });
  assert.deepEqual(C.renderVerdictWords({ ...REN, verdict: "failure", failure: null }, "fresh", "x"), { text: "Not drawn", warn: true });
  assert.deepEqual(C.renderVerdictWords({ ...REN, error: "the sandbox was closed" }, "failed", "x"), { text: "the sandbox was closed", warn: true });
  assert.deepEqual(C.renderVerdictWords({ ...REN, error: null }, "failed", "x"), { text: "Failed", warn: true });
  for (const s of ["none", "stale", "queued", "running"]) assert.equal(C.renderVerdictWords(REN, s, "x"), null, s);
  assert.equal(C.renderVerdictWords(null, "fresh", "x"), null);
  assert.equal(C.renderVerdictWords({ ...REN, verdict: null }, "fresh", "x"), null);
});

test("renderRuleNotes: a count equal to the catch stays a number; one that differs reads catch → drawn", () => {
  const rules = [PIN, TOP];
  const same = C.renderRuleNotes(SUM, rules, { r_pinpair: 8, r_topfix: 1, base_default: 19 });
  assert.deepEqual(same.counts, { r_pinpair: { text: "8", differs: false }, r_topfix: { text: "1", differs: false } });
  assert.deepEqual(same.base, { text: "19", differs: false });
  assert.deepEqual([same.below, same.lines, same.not_drawn], [{}, [], []]);
  const off = C.renderRuleNotes(SUM, rules, { r_pinpair: 9, r_topfix: 1, base_default: 18 });
  assert.deepEqual(off.counts.r_pinpair, { text: "9 → 8", differs: true });
  assert.deepEqual(off.base, { text: "18 → 19", differs: true });
  // No catch yet: the drawn count alone. No render count: the catch's alone. Neither: nothing.
  assert.deepEqual(C.renderRuleNotes(SUM, rules, null).counts.r_pinpair, { text: "8", differs: false });
  assert.deepEqual(C.renderRuleNotes({ ...SUM, rules: [], base_default: null }, rules, { r_pinpair: 9, base_default: 2 }),
    { counts: { r_pinpair: { text: "9", differs: false } }, base: { text: "2", differs: false }, below: {}, lines: [], not_drawn: [] });
  assert.deepEqual(C.renderRuleNotes(null, rules, null), { counts: {}, base: null, below: {}, lines: [], not_drawn: [] });
  assert.deepEqual(C.renderRuleNotes({}, rules, null), { counts: {}, base: null, below: {}, lines: [], not_drawn: [] });
});

test("renderRuleNotes: findings go under the rule they name, the rest are lines; what is not drawn yet is listed apart", () => {
  const rules = [PIN, { ...TOP, name: "Pin pairs" }];
  const sum = {
    ...SUM,
    rule_findings: ["Pin pairs, front: found 8, at least 99", "Pin pairs: found 0, at least 1", "the sheet plan does not fit", ""],
    lost_partners: [{ rule: "r_pinpair", to: "r_topfix", n: 1, text: "Pin pairs, front loses 1 partner to Pin pairs" }, { rule: "r_gone", text: "a rule that left" }, { rule: "r_topfix" }],
    overlaps: [{ hole: "h1", rules: ["r_pinpair", "r_topfix"] }],
    edges: { front: "x_min", error: "cannot tell the inside face: 40 / 38" },
    shall_be_findings: ["c/c shall be 32, drawn 31.8"],
    rule_rows_mismatches: 2, misprints: 1,
    not_drawn_yet: [{ rule: "r_pinpair", text: "Pin pairs, front · c/c · 2 holes: across the thickness" }, { rule: "x" }],
  };
  const n = C.renderRuleNotes(sum, rules, null);
  assert.deepEqual(n.below, {
    r_pinpair: ["Pin pairs, front: found 8, at least 99", "Pin pairs, front loses 1 partner to Pin pairs", "loses 1 hole to Pin pairs"],
    r_topfix: ["Pin pairs: found 0, at least 1"],
  }, "the longest name that starts the finding owns it");
  assert.deepEqual(n.lines, [
    "the sheet plan does not fit", "a rule that left", "cannot tell the inside face: 40 / 38", "c/c shall be 32, drawn 31.8",
    "2 rows differ from what the rules resolve", "1 misprint",
  ]);
  assert.deepEqual(n.not_drawn, ["Pin pairs, front · c/c · 2 holes: across the thickness"]);
  // No rule list (the line under a sheet): every finding is a line of its own.
  const flat = C.renderRuleNotes({ ...sum, rule_rows_mismatches: 1, misprints: 3 }, [], null);
  assert.deepEqual(flat.below, {});
  assert.ok(flat.lines.includes("Pin pairs, front: found 8, at least 99"));
  assert.ok(flat.lines.includes("Pin pairs, front loses 1 partner to Pin pairs"));
  assert.ok(flat.lines.includes("1 row differs from what the rules resolve"));
  assert.ok(flat.lines.includes("3 misprints"));
  // Never a key name in what is printed.
  for (const l of [...n.lines, ...Object.values(n.below).flat(), ...n.not_drawn]) assert.doesNotMatch(l, /rule_findings|not_drawn_yet|x_min|r_pinpair/);
});

test("renderRuleNotes on the measured seed shape: seven rules 8, 9, 9, 4, 3, 1, 2 and 19 on the Base default, no amber", () => {
  const counts = [8, 9, 9, 4, 3, 1, 2];
  const rules = counts.map((_, i) => ({ id: `r_seed0${i}`, name: `Rule ${i + 1}` }));
  const sum = { ...SUM, rules: rules.map((r, i) => ({ id: r.id, name: r.name, count: counts[i] })), base_default: 19 };
  const caught = Object.fromEntries([...rules.map((r, i) => [r.id, counts[i]]), ["base_default", 19]]);
  const n = C.renderRuleNotes(sum, rules, caught);
  assert.deepEqual(rules.map((r) => n.counts[r.id].text), counts.map(String));
  assert.ok(rules.every((r) => !n.counts[r.id].differs) && !n.base.differs);
  assert.equal(n.base.text, "19");
});

// ---- after review: Bring up never replays over a rule the newer version also changed ----
test("replayRuleOps with the old start: an operation on a rule both sides changed is listed, not replayed", () => {
  const v1 = C.applyRuleOps(C.emptyRuleBody(), [add({ ...PIN, at_least: 2 }), add(TOP)]).body;
  const v2 = C.applyRuleOps(v1, [{ op: "set_rule", rule: { ...PIN, at_least: 6 } }]).body;
  const rename = { op: "set_rule", rule: { ...PIN, at_least: 2, name: "Pins renamed" } };
  // without the old start (as before): the newer version's edit is silently taken back out
  const blind = C.replayRuleOps(v2, [rename]);
  assert.deepEqual(blind.blocked, []);
  // with it: listed, and the newer version's rule stands
  const r = C.replayRuleOps(v2, [rename], v1);
  assert.deepEqual(r.kept, []);
  assert.equal(r.blocked.length, 1);
  assert.equal(r.blocked[0].index, 0);
  assert.equal(r.blocked[0].error, "changed in the newer version as well");
  assert.equal(r.blocked[0].line, "Pins renamed changed");
  assert.equal(r.body.rules.find((x) => x.id === PIN.id).at_least, 6, "v2's edit is not reverted");
  // a remove of that rule is listed too, and every later operation on it
  const rm = C.replayRuleOps(v2, [rename, { op: "remove_rule", id: PIN.id }], v1);
  assert.deepEqual(rm.blocked.map((b) => b.index), [0, 1]);
  assert.ok(rm.body.rules.some((x) => x.id === PIN.id));
});

test("replayRuleOps with the old start: a rule the newer version left alone is still replayed; the same start blocks nothing", () => {
  const v1 = C.applyRuleOps(C.emptyRuleBody(), [add(PIN), add(TOP)]).body;
  const v2 = C.applyRuleOps(v1, [{ op: "set_rule", rule: { ...PIN, at_least: 6 } }]).body;
  const topOp = { op: "set_rule", rule: { ...TOP, name: "Top fixing 2" } };
  const r = C.replayRuleOps(v2, [topOp, { op: "set_edges", edges: { inside: { test: "as_modelled" } } }], v1);
  assert.deepEqual(r.kept, [0, 1]);
  assert.deepEqual(r.blocked, []);
  assert.equal(r.body.rules.find((x) => x.id === TOP.id).name, "Top fixing 2");
  // a Base-only Bring up: the start is the same one
  const ops = [{ op: "set_rule", rule: { ...PIN, at_least: 4 } }, { op: "remove_rule", id: TOP.id }];
  assert.deepEqual(C.replayRuleOps(v1, ops, v1), C.replayRuleOps(v1, ops));
  assert.deepEqual(C.replayRuleOps(v1, ops, v1).blocked, []);
  assert.deepEqual(C.replayRuleOps(v1, ops, null), C.replayRuleOps(v1, ops));
});

test("replayRuleOps: after an add that is blocked because the id is taken, later operations on that id are listed too", () => {
  const theirs = { ...TOP, id: "r_shared1", name: "Theirs" };
  const mine = { ...PIN, id: "r_shared1", name: "Mine" };
  const start = C.applyRuleOps(C.emptyRuleBody(), [add(theirs)]).body;
  const r = C.replayRuleOps(start, [add(mine), { op: "set_rule", rule: { ...mine, at_least: 3 } }, { op: "remove_rule", id: "r_shared1" }], C.emptyRuleBody());
  assert.deepEqual(r.kept, []);
  assert.deepEqual(r.blocked.map((b) => b.index), [0, 1, 2]);
  assert.equal(r.body.rules.find((x) => x.id === "r_shared1").name, "Theirs", "the other side's rule is not edited or removed");
});

// ---- Compare's words: the caption from the render shown, the line from the newest render ----
test("compareWords: a failed newer render does not caption valid sheets 'before the last change'; a named failure is said", () => {
  const shownFresh = { item_id: "i1", state: "fresh", verdict: "pass" };
  const shownStale = { item_id: "i1", state: "stale", verdict: "pass" };
  const pass = { item_id: "i1", verdict: "pass", error: null, failure: null };
  // the render shown is the newest and fresh: nothing to say
  assert.deepEqual(C.compareWords(shownFresh, pass, "fresh", "28/11 10:14"), { cap: "Sandbox", line: null, empty: "Not rendered" });
  // the newest attempt failed (the worker, not the rules): the sheets shown are still of these rules
  const failed = { item_id: "i2", verdict: null, error: "The worker drew without the sandbox's rules; restart the worker" };
  assert.deepEqual(C.compareWords(shownFresh, failed, "failed", ""),
    { cap: "Sandbox", line: { text: "The worker drew without the sandbox's rules; restart the worker", warn: true }, empty: "Not rendered" });
  // the rules moved on: the sheets are from before, and nothing is rendered
  assert.deepEqual(C.compareWords(shownStale, pass, "stale", ""), { cap: "Sandbox · before the last change", line: { text: "Not rendered", warn: true }, empty: "Not rendered" });
  // the newest render is a named failure after a change: the reason, over the earlier sheets
  const refused = { item_id: "i3", verdict: "failure", failure: "cannot tell the inside face: 40 / 38" };
  assert.deepEqual(C.compareWords(shownStale, refused, "fresh", ""),
    { cap: "Sandbox · before the last change", line: { text: "cannot tell the inside face: 40 / 38", warn: true }, empty: "Not rendered" });
  // nothing with sheets at all and the newest is a named failure: the pane says why
  assert.deepEqual(C.compareWords(null, refused, "fresh", ""),
    { cap: "Sandbox", line: { text: "cannot tell the inside face: 40 / 38", warn: true }, empty: "cannot tell the inside face: 40 / 38" });
  // never rendered, queued, running
  for (const st of ["none", "queued", "running"]) {
    assert.deepEqual(C.compareWords(null, null, st, ""), { cap: "Sandbox", line: { text: "Not rendered", warn: true }, empty: "Not rendered" }, st);
  }
});

// ---- Grooves (GROOVES contract A, B; §3.2, §3.3, §3.7 rule 9) ----
const GROOVE9 = {
  id: "r_backgroove", name: "Back panel groove", at_least: 0,
  select: [{ t: "feature", v: "groove", edge: "rear" }],
  measure: { thickness: "inside", tol: { width: "+0.2 -0", depth: "+0.3 -0" } },
};

test("grooves: the vocabulary — feature last in TERM_KINDS, FEATURE_KINDS, GROOVE_TOL_KEYS; TOL_KEYS unchanged", () => {
  assert.equal(C.TERM_KINDS[C.TERM_KINDS.length - 1], "feature");
  assert.deepEqual([...C.TERM_KINDS], ["dia", "drilled", "through", "place", "column", "row", "spacing", "near", "feature"]);
  assert.deepEqual([...C.FEATURE_KINDS], ["groove"]);
  assert.deepEqual([...C.GROOVE_TOL_KEYS], ["width", "depth", "offset"]);
  assert.deepEqual([...C.TOL_KEYS], ["pos", "cc", "dia", "depth"]);
  assert.equal(C.isGrooveRule(GROOVE9), true);
  assert.equal(C.isGrooveRule(PIN), false);
  assert.equal(C.isGrooveRule({ select: [] }), false, "an empty select stays any hole");
});

test("grooves: rule 9 holds and reads as the contract words", () => {
  assert.deepEqual(C.checkRule(GROOVE9, C.DEFAULT_EDGES), []);
  assert.equal(C.describeTerm(GROOVE9.select[0]), "the groove in the rear edge");
  assert.equal(C.describeSelect(GROOVE9.select), "the groove in the rear edge");
  const d = C.describeRule(GROOVE9);
  assert.equal(d.takes, "the groove in the rear edge");
  assert.equal(d.measured, "from the inside face · width +0.2 -0 · depth +0.3 -0");
  // Order is thickness, width, depth, offset whatever the key order of tol.
  const all = { ...GROOVE9, measure: { thickness: "outside", tol: { offset: "±0.1", depth: "+0.3 -0", width: "+0.2 -0" } } };
  assert.equal(C.describeRule(all).measured, "from the outside face · width +0.2 -0 · depth +0.3 -0 · offset ±0.1");
  assert.equal(C.describeRule({ ...GROOVE9, measure: {} }).measured, "from the Base default");
  assert.equal(C.describeTerm({ t: "feature", v: "groove", edge: "front" }), "the groove in the front edge");
  // normaliseRule canonicalises a groove tolerance.
  assert.equal(C.normaliseRule({ ...GROOVE9, measure: { tol: { offset: "+-0.1" } } }).measure.tol.offset, C.normaliseRule({ ...GROOVE9, measure: { tol: { offset: "±0.1" } } }).measure.tol.offset);
});

test("grooves: every refusal of the B table is named", () => {
  const g = (measure, select = GROOVE9.select) => C.checkRule({ ...GROOVE9, select, measure });
  const has = (errs, s) => assert.ok(errs.some((e) => e.includes(s)), `${s} in ${JSON.stringify(errs)}`);
  has(g({}, [{ t: "feature", v: "pocket", edge: "rear" }]), "feature: v must be groove");
  has(g({}, [{ t: "feature", v: "groove", edge: "inside" }]), "feature: the groove names its edge: front, rear, bottom, top");
  has(g({}, [{ t: "feature", v: "groove" }]), "feature: the groove names its edge");
  has(g({}, [{ t: "feature", v: "groove", edge: "rear" }, { t: "dia", D: 5 }]), "a groove rule takes one term: the groove and its edge");
  has(g({}, [{ t: "dia", D: 5 }, { t: "feature", v: "groove", edge: "rear" }]), "a groove rule takes one term");
  has(g({ across: "front" }), "groove rule: across is for holes");
  has(g({ up: "bottom" }), "groove rule: up is for holes");
  has(g({ cc: { dir: "up", must: "can", pitch: 32 } }), "groove rule: cc is for holes");
  has(g({ callout: "A" }), "groove rule: callout is for holes");
  has(g({ relation: { to: [{ t: "dia", D: 5 }], within: 60, dir: "up" } }), "groove rule: relation is for holes");
  for (const k of ["pos", "cc", "dia"]) has(g({ tol: { [k]: "±0.1" } }), `tolerance "${k}" on a groove: width, depth, offset`);
  // On a hole rule, width and offset are refused with the existing words; depth keeps its hole meaning.
  for (const k of ["width", "offset"]) has(C.checkRule({ ...PIN, measure: { tol: { [k]: "±0.1" } } }), `tolerance "${k}": pos, cc, dia, depth`);
  assert.deepEqual(C.checkRule({ ...PIN, measure: { tol: { depth: "+0.5 -0" } } }), []);
  has(C.checkRule({ ...PIN, measure: { relation: { to: [{ t: "feature", v: "groove", edge: "rear" }], within: 60, dir: "up" } } }), "relation: to takes holes, not a groove");
  has(g({}, [{ t: "feature", v: "groove", edge: "rear", D: 5 }]), "feature: unknown keys D");
  // The one-dia/drilled/through check is untouched.
  has(C.checkRule({ ...PIN, select: [{ t: "dia", D: 5 }, { t: "dia", D: 8 }] }), "one dia term at most");
});

test("grooves: describeFeature words a catch record", () => {
  const rec = { id: "G0", kind: "groove", edge: "rear", width: 6.0, depth: 6.0, offset: { inside: 6.0, outside: 6.0 }, along: "up", breaks: [] };
  assert.equal(C.describeFeature(rec), "groove in the rear edge · width 6 · depth 6 · 6 from the inside face");
  assert.equal(C.describeFeature({ ...rec, width: 6.004, depth: 8, offset: { inside: 3, outside: 9 } }), "groove in the rear edge · width 6 · depth 8 · 3 from the inside face");
  assert.equal(C.describeFeature(null), "?");
});

test("grooves: overlapLines words a groove overlap apart from hole overlaps", () => {
  const rules = [{ id: "r_a", name: "A" }, { id: "r_b", name: "B" }];
  const one = C.overlapLines({ overlaps: [{ feature: "G0", rules: ["r_a", "r_b"] }] }, rules);
  assert.deepEqual(one, { r_a: ["loses 1 groove to B"] });
  const two = C.overlapLines({ overlaps: [{ feature: "G0", rules: ["r_a", "r_b"] }, { feature: "G1", rules: ["r_b", "r_a"] }, { hole: "H3", rules: ["r_a", "r_b"] }] }, rules);
  assert.deepEqual(two, { r_a: ["loses 1 hole to B", "loses 2 grooves to B"] });
  // Hole overlaps word exactly as before.
  assert.deepEqual(C.overlapLines({ overlaps: [{ hole: "H1", rules: ["r_a", "r_b"] }, { hole: "H2", rules: ["r_a", "r_b"] }] }, rules), { r_a: ["loses 2 holes to B"] });
  // A catch with G takes counts them like holes; renderRuleNotes takes a groove overlap.
  assert.deepEqual(C.catchCounts({ status: "ok", rules: [{ id: "r_backgroove", taken: ["G0"] }], base_default: ["H1"] }), { base_default: 1, r_backgroove: 1 });
  const notes = C.renderRuleNotes({ rules: [{ id: "r_a", count: 1 }], overlaps: [{ feature: "G0", rules: ["r_a", "r_b"] }] }, rules, null);
  assert.deepEqual(notes.below, { r_a: ["loses 1 groove to B"] });
});

test("grooves: diffRuleBodies counts a width or offset change as a tolerance, not another setting", () => {
  const from = { rules: [GROOVE9] };
  const to = { rules: [{ ...GROOVE9, measure: { thickness: "inside", tol: { width: "+0.3 -0", depth: "+0.3 -0", offset: "±0.1" } } }] };
  const lines = C.diffRuleBodies(from, to).map((l) => l.text);
  assert.ok(lines.includes("Back panel groove  width +0.2 -0 → +0.3 -0"), JSON.stringify(lines));
  assert.ok(lines.includes("Back panel groove  offset — → ±0.1"), JSON.stringify(lines));
  assert.ok(!lines.some((l) => /other setting/.test(l)), JSON.stringify(lines));
  const added = C.diffRuleBodies({ rules: [] }, from).map((l) => l.text);
  assert.deepEqual(added, ["+ Back panel groove  the groove in the rear edge · from the inside face · width +0.2 -0 · depth +0.3 -0"]);
});

test("grooves: an away_from_groove edge reads opposite the groove", () => {
  const rows = C.describeEdges({ front: { test: "away_from_groove" } });
  assert.equal(rows.find((r) => r.key === "front").words, "opposite the groove");
});
