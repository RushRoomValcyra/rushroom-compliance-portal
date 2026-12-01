// Drawing Controls step 9 (DRAWING_TEMPLATES phase 7, "Ask"): the pure cores.
// The census (Q20), the millimetre guard (Q19, D11), the answer's schema and
// its shaping (D12, Q23), suggestPartTypes' enum (Q25), the sandbox thread's
// facts (ask-thread-core) and the probe's counts (template-rules-core, D5).
import { test } from "node:test";
import assert from "node:assert/strict";

const A = await import(new URL("../supabase/functions/_shared/sandbox-ask-core.mjs", import.meta.url));
const C = await import(new URL("../supabase/functions/_shared/ask-thread-core.mjs", import.meta.url));
const R = await import(new URL("../supabase/functions/_shared/template-rules-core.mjs", import.meta.url));

// A marked hole as catch.py's hole_records writes it: Ø5 in the inside face, 105 from the front, 59 up.
const HOLE = { id: "H7", D: 5, kind: "face", drilled: "inside", edge: null, through: false, depth: 12, from: { front: 105, rear: 495, bottom: 59, top: 2141 }, t_from: null, pos: [105, 59], also: [] };
// The engine's candidates for it (candidates_for): round(f,2) for "at", ceil5(59) = 60 for "within".
const CANDS = [
  { select: [{ t: "dia", D: 5 }], counts: { c1: 12, c2: 12 } },
  { select: [{ t: "dia", D: 5 }, { t: "drilled", v: "inside" }], counts: { c1: 10, c2: 10 } },
  { select: [{ t: "dia", D: 5 }, { t: "drilled", v: "inside" }, { t: "column", edge: "front", rank: 2 }], counts: { c1: 5, c2: 5 } },
  { select: [{ t: "dia", D: 5 }, { t: "drilled", v: "inside" }, { t: "place", edge: "front", op: "at", v: 105 }], counts: { c1: 5, c2: 5 } },
  { select: [{ t: "dia", D: 5 }, { t: "drilled", v: "inside" }, { t: "place", edge: "front", op: "at", v: 105 }, { t: "place", edge: "bottom", op: "within", v: 60 }], counts: { c1: 1, c2: 1 } },
];
const rule = (select, measure = {}) => ({ id: "r_aaaaaaaa", name: "Lower pin", select, at_least: 0, measure });
const EDGES = R.DEFAULT_EDGES;

// ------------------------------------------------------------------ the guard
test("guard: the engine's ceil5 candidate passes; a model-invented figure is refused, named", () => {
  const src = A.guardSources({ marks: [{ hole: HOLE }], candidates: CANDS, userTexts: ["these are the lower pins"] });
  const within60 = rule(CANDS[4].select);
  assert.deepEqual(A.guardRule(within60, src), [], "within ceil5(59) = 60 is a figure of the candidates");
  const invented = rule([{ t: "dia", D: 5 }, { t: "place", edge: "bottom", op: "within", v: 70 }]);
  const bad = A.guardRule(invented, src);
  assert.deepEqual(bad, [{ v: 70, where: "term 2 distance" }]);
  // Every hole value counts: D, from.*, depth.
  assert.deepEqual(A.guardRule(rule([{ t: "place", edge: "top", op: "at", v: 2141 }, { t: "near", D: 5, within: 12 }]), src), []);
});

test("guard: a number from a reply is refused, the same number in a user turn accepted; 0.05 is the tolerance", () => {
  const r45 = rule([{ t: "dia", D: 5 }, { t: "place", edge: "bottom", op: "within", v: 45 }]);
  // Only user texts are sources: the caller passes prompts, never replies (a reply that said 45 adds nothing).
  assert.equal(A.guardRule(r45, A.guardSources({ marks: [{ hole: HOLE }], candidates: [], userTexts: ["lower ones"] })).length, 1);
  assert.deepEqual(A.guardRule(r45, A.guardSources({ marks: [{ hole: HOLE }], candidates: [], userTexts: ["lower ones", "within 45 of the bottom"] })), []);
  const src = A.guardSources({ marks: [{ hole: HOLE }] });
  assert.deepEqual(A.guardRule(rule([{ t: "place", edge: "front", op: "at", v: 105.05 }]), src), [], "105.05 is 105 within 0.05");
  assert.equal(A.guardRule(rule([{ t: "place", edge: "front", op: "at", v: 105.06 }]), src).length, 1, "105.06 is not");
  assert.equal(R.PLACE_AT_TOL, 0.05);
});

test("guard: measure.cc.pitch and relation.within are guarded; tolerances, at_least and ranks are exempt", () => {
  const src = A.guardSources({ marks: [{ hole: HOLE }], userTexts: ["c/c 32 up, ±0.1"] });
  const ok = { ...rule([{ t: "dia", D: 5 }, { t: "column", edge: "front", rank: 17 }], { cc: { dir: "up", must: "can", pitch: 32 }, tol: { pos: "±0.3" } }), at_least: 999 };
  assert.deepEqual(A.guardRule(ok, src), []);
  const pitch = rule([{ t: "dia", D: 5 }], { cc: { dir: "up", must: "can", pitch: 37 } });
  assert.deepEqual(A.guardRule(pitch, src), [{ v: 37, where: "c/c pitch" }]);
  const rel = rule([{ t: "dia", D: 5 }], { relation: { to: [{ t: "dia", D: 8 }], within: 61, dir: "up" } });
  assert.deepEqual(A.guardRule(rel, src), [{ v: 8, where: "relation term 1 Ø" }, { v: 61, where: "relation within" }]);
  assert.deepEqual(A.ruleLengths(rule([{ t: "spacing", pitch: 32, dir: "up" }, { t: "place", edge: "bottom", op: "between", v: 10, v2: 59 }])).map((x) => x.v), [32, 10, 59]);
});

test("numbersIn reads his numbers: decimals, a Swedish comma, Ø and ±", () => {
  assert.deepEqual(A.numbersIn("Ø5 at 37,5 and ±0.2, then 100"), [5, 37.5, 0.2, 100]);
  assert.deepEqual(A.numbersIn(""), []);
});

test("review fix: a decimal comma is one number, never its integer and fraction parts", () => {
  assert.deepEqual(A.numbersIn("hålen 37,5 från framkanten"), [37.5]);
  assert.deepEqual(A.numbersIn("hålen ±0,05"), [0.05]);
  assert.deepEqual(A.numbersIn("Ø8,0 pins"), [8]);
  assert.deepEqual(A.numbersIn("5, 8 and 32"), [5, 8, 32], "a list has a space after the comma");
  // Through shapeRuleAnswer: the marked hole is Ø8 at 37.5 from the front edge.
  const hole = { D: 8, from: { front: 37.5 } };
  const ask = (texts, select) => A.shapeRuleAnswer({ reply: "", op: "add_rule", rule_json: JSON.stringify({ name: "Pins", select, at_least: 0 }), refusals: [], questions: [] },
    { edges: R.normaliseEdges(null), sources: A.guardSources({ marks: [{ hole }], userTexts: texts }), id: "r_abcdef12", prompt: "x" });
  for (const [texts, sel] of [
    [["hålen 37,5 från framkanten"], [{ t: "dia", D: 5 }]],
    [["hålen 37,5 från framkanten"], [{ t: "dia", D: 8 }, { t: "place", edge: "front", op: "at", v: 37 }]],
    [["the shelf pins, position ±0,05"], [{ t: "dia", D: 5 }]],
    [["pos ±0,3"], [{ t: "dia", D: 8 }, { t: "spacing", pitch: 3, dir: "up" }]],
    [["Ø8,0 pins"], [{ t: "dia", D: 8 }, { t: "place", edge: "rear", op: "at", v: 0 }]],
  ]) {
    const r = ask(texts, sel);
    assert.equal(r.proposal.rule, null, JSON.stringify(sel));
    assert.deepEqual(r.proposal.refusals.map((x) => x.category), ["not_a_hole_value"]);
  }
  assert.ok(ask(["hålen 37,5 från framkanten"], [{ t: "dia", D: 8 }, { t: "place", edge: "front", op: "at", v: 37.5 }]).proposal.rule, "his 37,5 is 37.5");
});

test("review fix: a figure in the rule's words (name, specifics, mates_with, callout, relation label) is guarded", () => {
  const sources = A.guardSources({ marks: [{ hole: { D: 8, from: { front: 37.5 } } }], userTexts: ["the pins, c/c 32"] });
  const o = { edges: R.normaliseEdges(null), sources, id: "r_abcdef12", prompt: "the pins" };
  const ask = (r) => A.shapeRuleAnswer({ reply: "", op: "add_rule", rule_json: JSON.stringify({ select: [{ t: "dia", D: 8 }], at_least: 0, ...r }), refusals: [], questions: [] }, o);
  const inv = ask({ name: "Ø9 pins 14 deep", specifics: "drill 14 deep, c/c 32", mates_with: "the 6 dowels", measure: { callout: "Ø9×14", across: "front" } });
  assert.equal(inv.proposal.rule, null);
  assert.deepEqual(inv.proposal.refusals.map((x) => x.detail.replace(/ is not.*/, "")),
    ["9 (name)", "14 (name)", "9 (callout)", "14 (callout)", "14 (specifics)", "6 (mates with)"]);
  assert.ok(inv.proposal.refusals.every((x) => x.category === "not_a_hole_value"));
  const lab = ask({ name: "Pins", measure: { relation: { to: [{ t: "dia", D: 8 }], within: 32, dir: "up", label: "CTQ 7" } } });
  assert.deepEqual(lab.proposal.refusals.map((x) => x.detail.replace(/ is not.*/, "")), ["7 (relation label)"]);
  // Words that repeat a source, the rule's own lengths, at_least or its tolerance texts pass.
  const ok = ask({ name: "Ø8 pins c/c 32", specifics: "37,5 from the front", at_least: 2, mates_with: "2 dowels",
    measure: { callout: "Ø8 ±0.1", across: "front", cc: { dir: "up", must: "can", pitch: 32 }, tol: { pos: "±0.1" } } });
  assert.ok(ok.proposal.rule, JSON.stringify(ok.proposal.refusals));
});

test("review fix: measure.relation.to is a second selector, guarded term by term like select", () => {
  const src = A.guardSources({ marks: [{ hole: HOLE }], candidates: CANDS, userTexts: ["these are the lower pins"] });
  const invented = rule([{ t: "dia", D: 5 }], { relation: { to: [{ t: "dia", D: 12.3 }, { t: "place", edge: "rear", op: "at", v: 777 }, { t: "near", D: 9.9, within: 333 }, { t: "spacing", pitch: 44, dir: "up" }, { t: "place", edge: "bottom", op: "between", v: 1, v2: 2 }], within: 60, dir: "up" } });
  assert.deepEqual(A.guardRule(invented, src), [
    { v: 12.3, where: "relation term 1 Ø" }, { v: 777, where: "relation term 2 distance" },
    { v: 9.9, where: "relation term 3 Ø" }, { v: 333, where: "relation term 3 within" },
    { v: 44, where: "relation term 4 spacing" }, { v: 1, where: "relation term 5 distance" }, { v: 2, where: "relation term 5 second distance" },
  ]);
  // A relation to the marked hole's own figures passes.
  assert.deepEqual(A.guardRule(rule([{ t: "dia", D: 5 }], { relation: { to: [{ t: "dia", D: 5 }, { t: "place", edge: "front", op: "at", v: 105 }], within: 59, dir: "up" } }), src), []);
  // shapeRuleAnswer refuses it, naming each figure, and proposes nothing.
  const out = A.shapeRuleAnswer({ reply: "", op: "add_rule", rule_json: JSON.stringify({ name: "x", select: [{ t: "dia", D: 5 }], measure: { relation: { to: [{ t: "dia", D: 8.7 }, { t: "place", edge: "rear", op: "at", v: 123.4 }], within: 37, dir: "up" } } }), refusals: [], questions: [] },
    { edges: EDGES, sources: [5, 37, 32], id: "r_aaaaaaaa", prompt: "p" });
  assert.equal(out.proposal.rule, null);
  assert.deepEqual(out.proposal.refusals.map((r) => r.category), ["not_a_hole_value", "not_a_hole_value"]);
  assert.match(out.proposal.refusals[0].detail, /^8\.7 \(relation term 1 Ø\)/);
});

test("review fix: numbersIn reads a leading-dot decimal as 0.x, never as the integer", () => {
  assert.deepEqual(A.numbersIn("within .5 of the edge"), [0.5]);
  assert.deepEqual(A.numbersIn("Ø 0.5"), [0.5]);
  assert.deepEqual(A.numbersIn("Ø ,5"), [0.5]);
  assert.deepEqual(A.numbersIn("37. Then 1.5"), [37, 1.5]);
});

test("review fix: shall + up is refused only when up holds an edge; an explicit null up is no up", () => {
  const sh = (measure) => A.shapeRuleAnswer({ reply: "", op: "add_rule", rule_json: JSON.stringify({ name: "x", select: [{ t: "dia", D: 5 }], measure }), refusals: [], questions: [] },
    { edges: EDGES, sources: [5, 32], id: "r_aaaaaaaa", prompt: "p" });
  assert.ok(sh({ up: null, cc: { dir: "up", must: "shall", pitch: 32 } }).proposal.rule, "up: null with c/c up shall be is a rule");
  assert.equal(sh({ up: "bottom", cc: { dir: "up", must: "shall", pitch: 32 } }).proposal.refusals[0].category, "shall_and_up");
});

test("review fix: isTrimmedProposal admits the proposal with select terms removed, nothing added or changed", () => {
  const P = { id: "r_aaaaaaaa", name: "Lower pin", at_least: 0, select: [{ t: "dia", D: 5 }, { t: "drilled", v: "inside" }, { t: "place", edge: "bottom", op: "within", v: 60 }], measure: { up: "bottom" } };
  assert.equal(A.isTrimmedProposal(P, P), true);
  assert.equal(A.isTrimmedProposal({ ...P, select: [P.select[0], P.select[2]] }, P), true, "a term removed");
  assert.equal(A.isTrimmedProposal(JSON.parse(JSON.stringify({ measure: P.measure, select: P.select, at_least: 0, name: "Lower pin", id: P.id })), P), true, "key order does not matter");
  assert.equal(A.isTrimmedProposal({ ...P, select: [...P.select, { t: "place", edge: "front", op: "at", v: 999 }] }, P), false, "a term added");
  assert.equal(A.isTrimmedProposal({ ...P, select: [P.select[0], P.select[1], { ...P.select[2], v: 61 }] }, P), false, "a length changed");
  assert.equal(A.isTrimmedProposal({ ...P, select: [P.select[0], P.select[0]] }, P), false, "a term used twice");
  assert.equal(A.isTrimmedProposal({ ...P, select: [P.select[2], P.select[0]] }, P), false, "reordered");
  assert.equal(A.isTrimmedProposal({ ...P, name: "Other" }, P), false);
  assert.equal(A.isTrimmedProposal({ ...P, at_least: 3 }, P), false);
  assert.equal(A.isTrimmedProposal({ ...P, measure: { cc: { dir: "up", must: "can", pitch: 123 } } }, P), false);
  assert.equal(A.isTrimmedProposal({ ...P, id: "r_bbbbbbbb" }, P), false);
  assert.equal(A.isTrimmedProposal(null, P), false);
});

// ------------------------------------------------------------------ the census
const part = (key, holes, status = "ok") => ({ key, status, holes });
const H = (D, drilled, front, bottom, extra = {}) => ({ id: `H${Math.random()}`, D, drilled, through: drilled === "through", from: { front, rear: 600 - front, bottom, top: 2200 - bottom }, ...extra });

test("census: one line per hole group with a count on every part; unread parts named; ordered by Ø", () => {
  const c = A.censusOf([
    part("c1", [H(5, "inside", 37, 59), H(5, "inside", 37, 91), H(8, "through", 300, 1100)]),
    part("c2", [H(5, "inside", 37, 59)]),
    part("c4", [], "no_features"),
  ], { c1: "RR-1", c2: "RR-2", c4: "RR-4" });
  assert.equal(c.refused, null);
  assert.deepEqual(c.lines.map((l) => [l.words, l.counts]), [
    ["Ø5 · in the inside face · blind · nearer the front and bottom edges", { c1: 2, c2: 1, c4: 0 }],
    ["Ø8 · through · nearer the front and bottom edges", { c1: 1, c2: 0, c4: 0 }],
  ]);
  assert.match(A.censusText(c), /^CENSUS \(2 hole groups over 3 parts of the type; not read: RR-4\):\n- Ø5 · in the inside face · blind · nearer the front and bottom edges · RR-1 2 · RR-2 1\n/);
});

test("census: more than 40 lines is refused with the owner's sentence, never cut or sampled", () => {
  const holes = Array.from({ length: 41 }, (_, i) => H(2 + i, "inside", 37, 59));
  const c = A.censusOf([part("c1", holes)]);
  assert.equal(c.lines.length, 41, "every line is kept");
  assert.equal(c.refused, "the parts of this type hold 41 hole groups, more than 40; mark fewer holes or narrow the sentence");
  assert.equal(A.censusOf([part("c1", holes.slice(0, 40))]).refused, null);
});

// ------------------------------------------------------------------ the answer
const answer = (o) => ({ reply: "Here it is.", op: "add_rule", rule_json: "", refusals: [], questions: [], ...o });
const shape = (parsed, extra = {}) => A.shapeRuleAnswer(parsed, { edges: EDGES, id: "r_minted01", prompt: "lower pins", sources: A.guardSources({ marks: [{ hole: HOLE }], candidates: CANDS }), ...extra });

test("shape: a good rule gets the server's id (never the model's), normalised, with its words", () => {
  const raw = { id: "r_model999", level: "base", scope: "type", name: " Lower pin ", select: CANDS[4].select, measure: { up: "bottom", tol: { pos: "± 0.2" } } };
  const s = shape(answer({ rule_json: JSON.stringify(raw) }));
  assert.equal(s.proposal.rule.id, "r_minted01");
  assert.equal(s.proposal.rule.name, "Lower pin");
  assert.equal(s.proposal.rule.level, undefined); assert.equal(s.proposal.rule.scope, undefined);
  assert.equal(s.proposal.rule.measure.tol.pos, "±0.2");
  assert.equal(s.proposal.op, "add_rule");
  assert.equal(s.proposal.words.takes, R.describeRule(s.proposal.rule).takes);
  assert.deepEqual(s.proposal.refusals, []);
});

test("shape: a question proposes nothing; set_rule is refused as needs_code; across and shall+up have their own categories", () => {
  const q = shape(answer({ rule_json: JSON.stringify({ name: "x", select: [{ t: "dia", D: 5 }] }), questions: ["Which column?"] }));
  assert.equal(q.proposal.rule, null); assert.deepEqual(q.proposal.questions, ["Which column?"]);
  const set = shape(answer({ op: "set_rule", rule_json: JSON.stringify({ name: "x", select: [{ t: "dia", D: 5 }] }) }));
  assert.equal(set.proposal.rule, null);
  assert.deepEqual(set.proposal.refusals.map((r) => [r.category, r.detail]), [["needs_code", "changing a rule from the Ask is not built; edit the rule's row"]]);
  const across = shape(answer({ rule_json: JSON.stringify({ name: "x", select: [{ t: "dia", D: 5 }], measure: { cc: { dir: "across", must: "can" } } }) }));
  assert.equal(across.proposal.refusals[0].category, "across_cc");
  const sa = shape(answer({ rule_json: JSON.stringify({ name: "x", select: [{ t: "dia", D: 5 }], measure: { up: "bottom", cc: { dir: "up", must: "shall" } } }) }));
  assert.equal(sa.proposal.refusals[0].category, "shall_and_up");
});

test("shape: a figure the guard does not find is refused not_a_hole_value, naming it; checkRule's errors are needs_code; unknown categories coerced", () => {
  const g = shape(answer({ rule_json: JSON.stringify({ name: "x", select: [{ t: "dia", D: 5 }, { t: "place", edge: "bottom", op: "within", v: 70 }] }) }));
  assert.equal(g.proposal.rule, null);
  assert.equal(g.proposal.refusals[0].category, "not_a_hole_value");
  assert.match(g.proposal.refusals[0].detail, /^70 \(term 2 distance\) is not a value of a marked hole/);
  const bad = shape(answer({ rule_json: JSON.stringify({ name: "x", select: [{ t: "dia", D: 5 }, { t: "dia", D: 5 }] }) }));
  assert.equal(bad.proposal.refusals[0].category, "needs_code");
  assert.match(bad.proposal.refusals[0].detail, /one dia term at most/);
  const junk = shape(answer({ op: "none", refusals: [{ request: "r", category: "value_in_spec", detail: "d" }] }));
  assert.equal(junk.proposal.refusals[0].category, "needs_code", "never value_in_spec");
  const unread = shape(answer({ rule_json: "{not json" }));
  assert.equal(unread.proposal.refusals[0].category, "ambiguous");
});

test("schema: the refusal enum IS the core's list; op is add_rule|set_rule|none; no level, scope or id anywhere", () => {
  const s = A.ruleAnswerSchema();
  assert.deepEqual(s.properties.refusals.items.properties.category.enum, [...A.SANDBOX_REFUSAL_CATEGORIES]);
  assert.deepEqual(A.SANDBOX_REFUSAL_CATEGORIES, ["not_a_hole_value", "house_style", "needs_code", "ambiguous", "across_cc", "shall_and_up"]);
  assert.ok(!A.SANDBOX_REFUSAL_CATEGORIES.includes("value_in_spec"));
  assert.deepEqual(s.properties.op.enum, ["add_rule", "set_rule", "none"]);
  const txt = JSON.stringify(s);
  for (const k of ['"level"', '"scope"', '"id"']) assert.ok(!txt.includes(k), `schema names ${k}`);
  assert.deepEqual(s.required, ["reply", "op", "rule_json", "refusals", "questions"]);
});

test("the replayed answer carries the rule without its id", () => {
  const t = JSON.parse(A.ruleAnswerForModel("ok", { rule: { id: "r_minted01", name: "x", select: [] }, refusals: [], questions: [] }));
  assert.deepEqual(JSON.parse(t.rule_json), { name: "x", select: [] });
  assert.equal(t.op, "add_rule");
  assert.equal(JSON.parse(A.ruleAnswerForModel("q", { rule: null })).op, "none");
});

// ------------------------------------------------------------------ suggestPartTypes
test("suggestPartTypes: the enum is the type keys plus NONE; off-enum, unknown refs and second answers are dropped", () => {
  const types = [{ id: "T1", key: "side_panel", name: "Side panel" }, { id: "T2", key: "shelf", name: "Shelf" }];
  const s = A.partTypeSuggestSchema(types.map((t) => t.key));
  assert.deepEqual(s.properties.suggestions.items.properties.type.enum, ["side_panel", "shelf", "NONE"]);
  const parts = [{ ref: "P1", id: "c1" }, { ref: "P2", id: "c2" }, { ref: "P3", id: "c3" }];
  const out = A.shapeTypeSuggestions({ suggestions: [
    { ref: "P1", type: "shelf", reason: "named a shelf" },
    { ref: "P1", type: "side_panel", reason: "second answer" },
    { ref: "P2", type: "door", reason: "not a type" },
    { ref: "P9", type: "shelf", reason: "not sent" },
  ] }, parts, types);
  assert.deepEqual(out, [
    { component_id: "c1", part_type_id: "T2", part_type_name: "Shelf", reason: "named a shelf" },
    { component_id: "c2", part_type_id: null, part_type_name: null, reason: "" },
    { component_id: "c3", part_type_id: null, part_type_name: null, reason: "" },
  ]);
  assert.equal(A.SUGGEST_MAX_PARTS, 60);
});

test("review fix: a part type keyed none can be suggested; the no-type sentinel is NONE, which no key can be", () => {
  const types = [{ id: "T1", key: "none", name: "None-series" }, { id: "T2", key: "shelf", name: "Shelf" }];
  const s = A.partTypeSuggestSchema(types.map((t) => t.key));
  const en = s.properties.suggestions.items.properties.type.enum;
  assert.deepEqual(en, ["none", "shelf", "NONE"]);
  assert.equal(new Set(en).size, en.length, "no duplicate enum value");
  assert.ok(!/^[a-z][a-z0-9_]{0,59}$/.test(A.NO_TYPE), "0070's key check forbids the sentinel");
  const out = A.shapeTypeSuggestions({ suggestions: [{ ref: "P1", type: "none", reason: "the none series" }, { ref: "P2", type: "NONE", reason: "no fit" }] },
    [{ ref: "P1", id: "c1" }, { ref: "P2", id: "c2" }], types);
  assert.deepEqual(out, [
    { component_id: "c1", part_type_id: "T1", part_type_name: "None-series", reason: "the none series" },
    { component_id: "c2", part_type_id: null, part_type_name: null, reason: "no fit" },
  ]);
});

// ------------------------------------------------------------------ the sandbox thread
test("ask-thread-core: change keys, 'added' among the close reasons, the five sandbox facts", () => {
  assert.equal(C.changeThreadKey("abc"), "change:abc");
  assert.ok(C.THREAD_CLOSED_REASONS.includes("added"));
  const f = C.sandboxFacts({ sandbox: { rev: 3, state: "sandbox" }, typeVersionId: "tv1", baseVersionId: "v3", referenceSha: "AB" });
  assert.deepEqual(f, { rev: 3, state: "sandbox", type_version_id: "tv1", base_version_id: "v3", reference_sha: "ab" });
  assert.deepEqual(C.compareSandboxBase(f, { ...f }), { moved: false });
  assert.deepEqual(C.compareSandboxBase(f, { ...f, rev: 4 }), { moved: true, fact: "rev", words: "sandbox changed", reason: "moved" });
  assert.equal(C.compareSandboxBase(f, { ...f, state: "put_forward" }).fact, "state");
  assert.equal(C.compareSandboxBase(f, { ...f, type_version_id: "tv2" }).fact, "type_version");
  assert.equal(C.compareSandboxBase(f, { ...f, base_version_id: "v4" }).fact, "base_version");
  assert.equal(C.compareSandboxBase(f, { ...f, reference_sha: "cd" }).fact, "reference");
});

// ------------------------------------------------------------------ the probe's counts (D5)
test("probeCounts: net of earlier rules; holes it wins from a rule are named; Base default the rest", () => {
  const p = { status: "ok", rules: [{ id: "r_lowerpair", taken: ["H1"] }, { id: "r_probe001", taken: ["H1", "H2", "H3"], at_least: 4, short: true }],
    base_default: ["H9"], overlaps: [{ hole: "H1", rules: ["r_lowerpair", "r_probe001"] }] };
  const c = R.probeCounts(p, "r_probe001");
  assert.deepEqual(c, { taken: 3, ids: ["H1", "H2", "H3"], from_base_default: 2, from_rules: { r_lowerpair: 1 }, at_least: 4, short: true });
  assert.equal(R.probeLine(c, [{ id: "r_lowerpair", name: "Lower pair" }]), "Takes 3 · 2 from Base default · 1 from Lower pair · at least 4");
  assert.equal(R.probeCounts({ status: "failed" }, "r_probe001"), null);
  assert.equal(R.probeLine(null), "not read");
});
