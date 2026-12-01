// Drawing Controls step 9 (DRAWING_TEMPLATES phase 7): portal-ai's
// proposeDrawingRule on a thread keyed change:<sandbox id>, and
// suggestPartTypes on haiku, run under node against the in-memory database
// with the model stubbed: nothing reaches api.anthropic.com.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as Sim from "./helpers/ask-thread-sim.mjs";

const C = await import(new URL("../supabase/functions/_shared/ask-thread-core.mjs", import.meta.url));
const A = await import(new URL("../supabase/functions/_shared/sandbox-ask-core.mjs", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const skip = Sim.canRunTs ? false : "this node cannot import .ts (type stripping)";
let H = null;
const load = async () => (H = H || await Sim.loadAskHandlers());

const ORG = Sim.ORG;
const SHA = (c) => c.repeat(64);
const HOLE = { id: "H7", D: 5, kind: "face", drilled: "inside", edge: null, through: false, depth: 12, from: { front: 105, rear: 495, bottom: 59, top: 2141 }, t_from: null, pos: [105, 59], also: [] };
const HOLE2 = { ...HOLE, id: "H8", from: { front: 105, rear: 495, bottom: 91, top: 2109 }, pos: [105, 91] };
const CAND_WITHIN = [{ t: "dia", D: 5 }, { t: "drilled", v: "inside" }, { t: "place", edge: "front", op: "at", v: 105 }, { t: "place", edge: "bottom", op: "within", v: 60 }];
const CANDS = [{ select: [{ t: "dia", D: 5 }], counts: { c1: 2, c2: 2 } }, { select: CAND_WITHIN, counts: { c1: 1, c2: 1 } }];
const answer = (o = {}) => ({ reply: "The lower pins.", op: "add_rule", rule_json: JSON.stringify({ name: "Lower pin", select: CAND_WITHIN, at_least: 0, measure: { up: "bottom" } }), refusals: [], questions: [], ...o });

/** A type with two parts, a sandbox on it and one done catch with a mark. */
async function env({ holes = [HOLE, HOLE2], level = "type", state = "sandbox", limits } = {}) {
  await load();
  const { db, tables } = Sim.makeDb();
  const T = (n) => { if (!tables.has(n)) tables.set(n, []); return tables.get(n); };
  const org = (r) => ({ organization_id: ORG, ...r });
  T("part_types").push(org({ id: "T1", key: "side_panel", name: "Side panel", reference_component_id: "c1", reference_sha256: SHA("1"), retired_at: null }));
  T("bom_components").push(org({ id: "c1", part_number: "RR-1", name: "Side Panel Left", part_type_id: "T1" }), org({ id: "c2", part_number: "RR-2", name: "Side Panel Right", part_type_id: "T1" }), org({ id: "c9", part_number: "RR-9", name: "Try part", part_type_id: null }));
  T("drawing_render_specs").push(org({ name: "flat_panel", level: "base", current_version_id: "v3", part_type_id: null }));
  T("drawing_template_changes").push(org({ id: "S1", part_type_id: level === "base" ? null : "T1", name: "pins", level, state, rev: 2, body: { rules: [], edges: {} }, body_sha256: SHA("b"), request: null }));
  const parts = [{ key: "c1", status: "ok", holes }, { key: "c2", status: "ok", holes: [HOLE] }, { key: "c9", status: "ok", holes: [HOLE, HOLE, HOLE] }];
  T("drawing_template_items").push(org({ id: "I1", purpose: "catch", change_id: "S1", status: "done", created_at: "2026-12-01T10:00:00Z",
    request: { body_sha256: SHA("b"), mark: { component_id: "c1", hole_id: "H7" } }, summary: { parts, candidates: CANDS, mark: { key: "c1", hole_id: "H7", hole: HOLE } } }));
  const metered = [];
  const waits = [];
  const ctx = {
    role: "rushroom", tdb: Sim.tdbOf(db, ORG), apiKey: "test-key", model: "claude-opus-4-8",
    meterAi: async (m) => { metered.push(m); }, session: { uid: "u1" },
    timer: { mark() {}, async track(_a, _b, p) { return await p; }, done() {} },
    waitUntil: (p) => { waits.push(p); }, limits, newRuleId: () => "r_minted01",
  };
  const turns = () => [...(tables.get("drawing_spec_turns") || [])].sort((a, b) => a.thread_seq - b.thread_seq);
  const ask = async (body) => {
    const res = await H.rule.proposeDrawingRule({ id: "S1", prompt: "these are the lower pins", marks: [{ component_id: "c1", hole_id: "H7" }], ...body }, ctx);
    if ((res.headers.get("content-type") || "").startsWith("text/event-stream")) return { status: res.status, events: await Sim.readEvents(res, C.sseSplitter) };
    return { status: res.status, body: await res.json() };
  };
  return { db, tables, T, ctx, metered, waits, turns, ask };
}

test("a streamed Send: turn, reply, answer; the rule takes the server's id; the turn is a change: thread with no drawing and no scope", { skip }, async () => {
  const E = await env();
  const m = Sim.installModel([{ answer: answer() }]);
  try {
    const r = await E.ask({ stream: true });
    assert.equal(r.status, 200);
    const names = r.events.map((e) => e.event);
    assert.equal(names[0], "turn"); assert.equal(names.at(-1), "answer"); assert.ok(names.includes("reply"));
    assert.deepEqual(r.events[0].data.change_id, "S1");
    const a = r.events.at(-1).data;
    assert.equal(a.proposal.rule.id, "r_minted01", "the server mints the id");
    assert.deepEqual(a.proposal.rule.select, CAND_WITHIN, "within ceil5(59) = 60, the candidate's own figure, passes the guard");
    assert.equal(a.proposal.words.name, "Lower pin");
    assert.equal(a.thread.change_id, "S1"); assert.equal(a.thread.closed, null);
    const t = E.turns()[0];
    assert.equal(t.thread_key, "change:S1"); assert.equal(t.change_id, "S1");
    assert.equal(t.drawing_id, null); assert.equal(t.scope, null);
    assert.deepEqual(t.thread_base, { rev: 2, state: "sandbox", type_version_id: null, base_version_id: "v3", reference_sha: SHA("1") });
    assert.match(t.thread_context, /CENSUS \(1 hole groups over 2 parts of the type\):\n- Ø5 · in the inside face · blind · nearer the front and bottom edges · RR-1 2 · RR-2 1/, "the census counts the type's members only, never a try part");
    assert.match(t.sent, /MARKED HOLES \(1\):\n① Ø5 · 105 from the front edge · 59 up on RR-1 — values: /);
    assert.match(t.sent, /CANDIDATES FOR ①/);
    assert.equal(E.metered.length, 1, "metered once");
    // The request: SCAN_MODEL from the ctx, the rule schema, adaptive thinking, the 1 h cache marks.
    const req = m.requests[0];
    assert.equal(req.model, "claude-opus-4-8"); assert.equal(req.stream, true);
    assert.deepEqual(req.thinking, { type: "adaptive" });
    assert.deepEqual(req.output_config.format.schema, A.ruleAnswerSchema());
    assert.deepEqual(req.system[0].cache_control, { type: "ephemeral", ttl: "1h" });
  } finally { m.restore(); }
});

test("an invented figure is refused not_a_hole_value; a number in a reply does not pass, the same number in his next Send does", { skip }, async () => {
  const E = await env();
  const r45 = JSON.stringify({ name: "Lower pin", select: [{ t: "dia", D: 5 }, { t: "place", edge: "bottom", op: "within", v: 45 }] });
  const m = Sim.installModel([
    { answer: answer({ reply: "Should it be within 45 of the bottom?", op: "none", rule_json: "", questions: ["Within 45 of the bottom?"] }) },
    { answer: answer({ rule_json: r45 }) },
    { answer: answer({ rule_json: r45 }) },
  ]);
  try {
    const a1 = await E.ask({});
    assert.equal(a1.status, 200); assert.equal(a1.body.proposal.rule, null, "a question proposes nothing");
    const a2 = await E.ask({ prompt: "yes, the lower ones", thread_id: a1.body.thread.id, after_turn_id: a1.body.turn_id });
    assert.equal(a2.body.proposal.rule, null);
    assert.deepEqual(a2.body.proposal.refusals.map((x) => x.category), ["not_a_hole_value"]);
    assert.match(a2.body.proposal.refusals[0].detail, /^45 \(term 2 distance\)/);
    const a3 = await E.ask({ prompt: "within 45 of the bottom", thread_id: a1.body.thread.id, after_turn_id: a2.body.turn_id });
    assert.equal(a3.body.proposal.rule.select[1].v, 45, "his own 45 passes");
    // The replayed history: the model's answers in the rule shape, without the id.
    const hist = m.requests[2].messages.filter((x) => x.role === "assistant").map((x) => JSON.parse(x.content[0].text));
    assert.equal(hist.length, 2); assert.equal(hist[1].op, "none");
  } finally { m.restore(); }
});

test("the rule as he left it after × is said on the next Send", { skip }, async () => {
  const E = await env();
  const m = Sim.installModel([{ answer: answer() }, { answer: answer() }]);
  try {
    const a1 = await E.ask({});
    const left = { ...a1.body.proposal.rule, select: a1.body.proposal.rule.select.slice(0, 2) };
    await E.ask({ prompt: "and the others", thread_id: a1.body.thread.id, after_turn_id: a1.body.turn_id, standing_rule: left });
    assert.match(E.turns()[1].sent, /THE RULE AS HE LEFT IT \(he removed terms with ×\): \{"name":"Lower pin","select":\[\{"t":"dia","D":5\},\{"t":"drilled","v":"inside"\}\]/);
  } finally { m.restore(); }
});

test("a census over 40 lines is refused before the model is called", { skip }, async () => {
  const many = Array.from({ length: 41 }, (_, i) => ({ ...HOLE, id: `H${100 + i}`, D: 2 + i })); // Ø5 joins HOLE's group: 41 groups
  const E = await env({ holes: [HOLE, ...many] });
  const m = Sim.installModel([{ answer: answer() }]);
  try {
    const r = await E.ask({});
    assert.equal(r.status, 422);
    assert.equal(r.body.error, "the parts of this type hold 41 hole groups, more than 40; mark fewer holes or narrow the sentence");
    assert.equal(m.calls, 0, "no model call"); assert.equal(E.turns().length, 0, "no turn");
  } finally { m.restore(); }
});

test("no Ask in a Base sandbox or a put-forward one; a mark no catch has read is refused", { skip }, async () => {
  const m = Sim.installModel([{ answer: answer() }]);
  try {
    const b = await (await env({ level: "base" })).ask({});
    assert.equal(b.status, 409); assert.equal(b.body.error, A.SANDBOX_ASK_SENTENCES.base);
    const p = await (await env({ state: "put_forward" })).ask({});
    assert.equal(p.status, 409); assert.equal(p.body.error, A.SANDBOX_ASK_SENTENCES.put_forward);
    const u = await (await env()).ask({ marks: [{ component_id: "c2", hole_id: "H99" }] });
    assert.equal(u.status, 409); assert.equal(u.body.error, A.SANDBOX_ASK_SENTENCES.mark_unread);
    assert.equal(m.calls, 0);
  } finally { m.restore(); }
});

test("several marks: every marked hole's values are sources; an earlier mark read only in a part's holes is found", { skip }, async () => {
  const E = await env();
  const r91 = JSON.stringify({ name: "Pins", select: [{ t: "dia", D: 5 }, { t: "place", edge: "bottom", op: "between", v: 59, v2: 91 }] });
  const m = Sim.installModel([{ answer: answer({ rule_json: r91 }) }]);
  try {
    // H8 (an earlier mark) is found only in c1's hole record; H7 (the newest) was carried by the catch.
    const r = await E.ask({ marks: [{ component_id: "c1", hole_id: "H8" }, { component_id: "c1", hole_id: "H7" }] });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.proposal.refusals, []);
    assert.deepEqual(r.body.proposal.rule.select[1], { t: "place", edge: "bottom", op: "between", v: 59, v2: 91 });
  } finally { m.restore(); }
});

test("the thread: one open per sandbox; a sandbox moved under it closes it 'moved'", { skip }, async () => {
  const E = await env();
  const m = Sim.installModel([{ answer: answer() }, { answer: answer() }]);
  try {
    const a1 = await E.ask({});
    const again = await E.ask({});
    assert.equal(again.status, 409); assert.equal(again.body.error, A.SANDBOX_ASK_SENTENCES.open_elsewhere);
    E.T("drawing_template_changes")[0].rev = 3; // a hand edit in another tab
    const moved = await E.ask({ thread_id: a1.body.thread.id, after_turn_id: a1.body.turn_id });
    assert.equal(moved.status, 409); assert.equal(moved.body.thread_closed, "moved"); assert.equal(moved.body.moved, "sandbox changed");
    assert.equal(E.turns()[0].thread_closed_reason, "moved");
  } finally { m.restore(); }
});

test("review fix: the newest mark's hole found only in a part record (no catch carried it yet) waits for its catch", { skip }, async () => {
  const E = await env();
  const m = Sim.installModel([{ answer: answer() }]);
  try {
    // c2/H7 exists in c2's part record, but no catch carried the mark c2/H7: it has no candidates yet.
    const r = await E.ask({ marks: [{ component_id: "c2", hole_id: "H7" }] });
    assert.equal(r.status, 409); assert.equal(r.body.error, A.SANDBOX_ASK_SENTENCES.mark_unread);
    assert.deepEqual(r.body.mark, { component_id: "c2", hole_id: "H7" });
    assert.equal(m.calls, 0, "no model call"); assert.equal(E.turns().length, 0);
  } finally { m.restore(); }
});

test("review fix: done probes newer than the sandbox's own catch never hide it (left out in the query, before the limit)", { skip }, async () => {
  const E = await env();
  for (let n = 0; n < 12; n++) {
    E.T("drawing_template_items").push({ organization_id: Sim.ORG, id: `P${n}`, purpose: "catch", change_id: "S1", status: "done", created_at: `2026-12-01T11:${String(n).padStart(2, "0")}:00Z`,
      request: { body_sha256: SHA("b"), mark: null, probe_rule: { id: "r_x", name: "x", select: [{ t: "dia", D: 5 }] } }, summary: { parts: [{ key: "c1", status: "ok", holes: [] }], candidates: [] } });
  }
  const m = Sim.installModel([{ answer: answer() }]);
  try {
    const r = await E.ask({});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.proposal.refusals, []);
    assert.match(E.turns()[0].sent, /CANDIDATES FOR ①/, "the mark's catch and candidates are still read");
  } finally { m.restore(); }
});

test("review fix: an invented length inside measure.relation.to is refused not_a_hole_value", { skip }, async () => {
  const E = await env();
  const rel = JSON.stringify({ name: "Lower pin", select: CAND_WITHIN, at_least: 0,
    measure: { relation: { to: [{ t: "dia", D: 8.4 }, { t: "place", edge: "bottom", op: "at", v: 811 }], within: 60, dir: "up" } } });
  const m = Sim.installModel([{ answer: answer({ rule_json: rel }) }]);
  try {
    const r = await E.ask({});
    assert.equal(r.status, 200);
    assert.equal(r.body.proposal.rule, null, "nothing is proposed");
    assert.deepEqual(r.body.proposal.refusals.map((x) => x.category), ["not_a_hole_value", "not_a_hole_value"]);
    assert.match(r.body.proposal.refusals[0].detail, /^8\.4 \(relation term 1 Ø\)/);
    assert.match(r.body.proposal.refusals[1].detail, /^811 \(relation term 2 distance\)/);
  } finally { m.restore(); }
});

test("review fix: his 37,5 is 37.5, never 37 and 5: a model's 37 is refused not_a_hole_value", { skip }, async () => {
  const E = await env();
  const m = Sim.installModel([{ answer: answer({ rule_json: JSON.stringify({ name: "Pins", select: [{ t: "dia", D: 5 }, { t: "place", edge: "front", op: "at", v: 37 }], at_least: 0 }) }) }]);
  try {
    const r = await E.ask({ prompt: "hålen 37,5 från framkanten" });
    assert.equal(r.status, 200);
    assert.equal(r.body.proposal.rule, null);
    assert.deepEqual(r.body.proposal.refusals.map((x) => x.category), ["not_a_hole_value"]);
    assert.match(r.body.proposal.refusals[0].detail, /^37 \(term 2 distance\)/);
  } finally { m.restore(); }
});

// ------------------------------------------------------------------ suggestPartTypes
async function suggestEnv() {
  await load();
  const { db, tables } = Sim.makeDb();
  const T = (n) => { if (!tables.has(n)) tables.set(n, []); return tables.get(n); };
  const org = (r) => ({ organization_id: ORG, ...r });
  T("part_types").push(org({ id: "T1", key: "side_panel", name: "Side panel", retired_at: null }), org({ id: "T2", key: "shelf", name: "Shelf", retired_at: null }), org({ id: "T3", key: "old", name: "Old", retired_at: "2026-11-01T00:00:00Z" }));
  T("bom_components").push(org({ id: "c1", part_number: "RR-1", name: "Side Panel Left", part_type_id: "T1" }),
    org({ id: "u1", part_number: "RR-202609-3T39YDLW", name: "Top Panel M", description: "wraps M Shelf", part_type_id: null }),
    org({ id: "u2", part_number: "RR-77", name: "Plinth", part_type_id: null }));
  const metered = [];
  const ctx = { role: "rushroom", tdb: Sim.tdbOf(db, ORG), apiKey: "test-key", model: "claude-haiku-4-5-20251001", meterAi: async (m) => { metered.push(m); } };
  return { ctx, metered, T, run: async (body) => { const res = await H.suggest.suggestPartTypes(body, ctx); return { status: res.status, body: await res.json() }; } };
}

test("suggestPartTypes: haiku, one unstreamed call, the non-retired keys as the enum; off-enum dropped; typed parts skipped; metered; nothing written", { skip }, async () => {
  const E = await suggestEnv();
  const m = Sim.installMessage([{ answer: { suggestions: [{ ref: "P1", type: "shelf", reason: "wraps a shelf" }, { ref: "P2", type: "old", reason: "retired" }] } }]);
  try {
    const r = await E.run({ component_ids: ["u1", "u2", "c1"] });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.suggestions, [
      { component_id: "u1", part_type_id: "T2", part_type_name: "Shelf", reason: "wraps a shelf" },
      { component_id: "u2", part_type_id: null, part_type_name: null, reason: "" },
    ]);
    assert.deepEqual(r.body.skipped, ["c1"]);
    const req = m.requests[0];
    assert.equal(req.model, "claude-haiku-4-5-20251001"); assert.equal(req.stream, undefined); assert.equal(req.thinking, undefined);
    assert.deepEqual(req.output_config.format.schema.properties.suggestions.items.properties.type.enum, ["side_panel", "shelf", "NONE"]);
    assert.match(req.messages[0].content[0].text, /P1\. RR-202609-3T39YDLW · Top Panel M · wraps M Shelf/);
    assert.match(req.messages[0].content[0].text, /- side_panel: Side panel \(parts: Side Panel Left\)/);
    assert.equal(E.metered.length, 1);
    assert.equal(E.T("bom_components").find((c) => c.id === "u1").part_type_id, null, "nothing is assigned");
  } finally { m.restore(); }
  const big = await E.run({ component_ids: Array.from({ length: 61 }, (_, i) => `x${i}`) });
  assert.equal(big.status, 400);
  const none = await E.run({ component_ids: [] });
  assert.equal(none.status, 400);
  E.ctx.role = "supplier";
  assert.equal((await E.run({ component_ids: ["u1"] })).status, 403);
});

// ------------------------------------------------------------------ statics
test("static: the dispatch lines pin the models; neither handler imports env.ts; the schema enum is the core's", { skip }, async () => {
  const ai = read("supabase/functions/portal-ai/index.ts");
  assert.match(ai, /if \(action === "proposeDrawingRule"\) \{\n    return await proposeDrawingRule\(body, \{\n      role, tdb, apiKey: ANTHROPIC_API_KEY, timer, model: SCAN_MODEL, meterAi, session,/);
  assert.match(ai, /if \(action === "suggestPartTypes"\) \{\n    return await suggestPartTypes\(body, \{\n      role, tdb, apiKey: ANTHROPIC_API_KEY, model: META_MODEL, meterAi,/);
  for (const f of ["drawing-rule.ts", "part-type-suggest.ts"]) {
    const src = read(`supabase/functions/portal-ai/handlers/${f}`);
    assert.doesNotMatch(src, /from "[^"]*env\.ts"/, `${f} imports env.ts`);
    assert.doesNotMatch(src, /claude-(opus|haiku|sonnet)/, `${f} names a model; the dispatch line passes it`);
  }
  await load();
  assert.deepEqual(H.rule.RULE_REFUSAL_ENUM, [...A.SANDBOX_REFUSAL_CATEGORIES]);
  const api = read("supabase/functions/portal-api/index.ts");
  const supplier = api.match(/const SUPPLIER_ACTIONS = new Set\(\[([\s\S]*?)\]\)/)[1];
  for (const a of ["proposeDrawingRule", "suggestPartTypes", "discardDrawingRuleThread"]) assert.ok(!supplier.includes(`"${a}"`), `${a} is a supplier action`);
  const heavy = read("assets/api.js");
  assert.match(heavy, /"proposeDrawingRule",/); assert.match(heavy, /"suggestPartTypes",/);
});
