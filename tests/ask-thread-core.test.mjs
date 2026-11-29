// The Ask thread's pure rules (docs/ASK_THREAD.md §3, §4, §5.6), offline.
import { test } from "node:test";
import assert from "node:assert/strict";

const C = await import(new URL("../supabase/functions/_shared/ask-thread-core.mjs", import.meta.url));
const S = await import(new URL("../supabase/functions/_shared/drawing-spec-core.mjs", import.meta.url));

const T0 = Date.parse("2026-11-29T10:00:00Z");
const iso = (ms) => new Date(ms).toISOString();
const HOLE = { type: "hole", axis: "Z", D: 8, pos: [569, 811] };
const HOLE_HI = { type: "hole", axis: "Z", D: 8, pos: [569, 2163] };
const DIMS = [
  { sheet: 2, feature: "H6", kind: "depth", value: 13, at: HOLE },
  { sheet: 2, feature: "H6", kind: "pos_y", value: 811, at: HOLE },
  { sheet: 2, feature: "H9", kind: "depth", value: 13, at: HOLE_HI },
  { sheet: 3, feature: "H21", kind: "dia", value: 5, at: { type: "hole", axis: "Z", D: 5, pos: [41, 1319] } },
  { sheet: 3, feature: "H22", kind: "dia", value: 5, at: { type: "hole", axis: "Z", D: 5, pos: [41, 1415] } },
];
const ov = (at, tol = "+0.3 -0.1", reason = "r") => ({ op: "override_dimension", at, kind: "depth", tol, reason });

// ---------------------------------------------------------------- turns and the thread
test("turnState: pending, answered, failed; a pending turn past 180 s reads as failed", () => {
  assert.equal(C.turnState({ created_at: iso(T0) }, T0 + 1000), "pending");
  assert.equal(C.turnState({ created_at: iso(T0), answered_at: iso(T0 + 5) }, T0 + 1e9), "answered");
  assert.equal(C.turnState({ created_at: iso(T0), error: "x" }, T0), "failed");
  assert.equal(C.turnState({ created_at: iso(T0) }, T0 + 180001), "failed");
  assert.equal(C.turnState({ created_at: iso(T0) }, T0 + 180000), "pending", "180 s itself is still pending");
  assert.deepEqual(C.deadTurnIds([{ id: "a", created_at: iso(T0) }, { id: "b", created_at: iso(T0 + 100000) }, { id: "c", created_at: iso(T0), error: "no answer" }], T0 + 200000), ["a"]);
});

test("answered turns skip failed ones; newest and pending; sends count what reached the model", () => {
  const turns = [
    { id: "t3", thread_seq: 3, created_at: iso(T0), answered_at: null },                       // pending
    { id: "t1", thread_seq: 1, created_at: iso(T0), answered_at: iso(T0) },
    { id: "t2", thread_seq: 2, created_at: iso(T0), error: "AI request failed: x", input_tokens: 40 }, // failed after message_start
    { id: "t4", thread_seq: 4, created_at: iso(T0), error: "AI request failed: 500" },            // failed before the model
  ];
  assert.deepEqual(C.answeredTurns(turns, T0).map((t) => t.id), ["t1"]);
  assert.equal(C.newestAnswered(turns, T0).id, "t1");
  assert.equal(C.pendingTurn(turns, T0).id, "t3");
  assert.equal(C.sendsUsed(turns), 3, "answered, failed with input_tokens, pending");
  assert.equal(C.newestAnswered([], T0), null);
});

test("baseFacts: the six facts", () => {
  const f = C.baseFacts({ currentRevisionId: "r1", revision: { id: "r1", status: null, render_job_id: "j1" }, head: { id: "p2" }, tail: { seq: "3" }, versionId: "v1" });
  assert.deepEqual(f, { revision_id: "r1", revision_status: "draft", render_job_id: "j1", head_id: "p2", tail_seq: 3, version_id: "v1" });
  assert.deepEqual(C.baseFacts({}), { revision_id: null, revision_status: null, render_job_id: null, head_id: null, tail_seq: 0, version_id: null });
});

test("compareBase: each of the six facts, in order, with its words", () => {
  const base = { revision_id: "r1", revision_status: "draft", render_job_id: "j1", head_id: "p1", tail_seq: 1, version_id: "v1" };
  assert.deepEqual(C.compareBase(base, { ...base }, {}), { moved: false });
  const cases = [["revision_id", "r2", "revision", "new issue"], ["revision_status", "released", "status", "issue released"], ["render_job_id", "j2", "render", "candidate kept"],
    ["version_id", "v2", "version", "template changed"], ["head_id", "p9", "head", "patch changed"], ["tail_seq", 2, "tail", "patch changed"]];
  for (const [k, v, fact, words] of cases) {
    const r = C.compareBase(base, { ...base, [k]: v }, { turnIds: ["t1"] });
    assert.equal(r.moved, true, k); assert.equal(r.fact, fact); assert.equal(r.words, words); assert.equal(r.reason, "moved");
  }
  // order: a new issue is reported before a moved head
  assert.equal(C.compareBase(base, { ...base, revision_id: "r2", head_id: "p9" }, {}).fact, "revision");
  // Keep of the thread's own candidate: the render job moved, reason kept
  assert.equal(C.compareBase(base, { ...base, render_job_id: "j2" }, { kept: true }).reason, "kept");
});

test("compareBase: the own-step table (never applied, an open step, a discarded or failed step)", () => {
  const base = { revision_id: "r1", revision_status: "draft", render_job_id: "j1", head_id: "p1", tail_seq: 1, version_id: "v1" };
  const own = { turnIds: ["t1", "t2"] };
  // a step that is proposed or candidate: the head and the tail are that step
  assert.equal(C.compareBase(base, { ...base, head_id: "p2", tail_seq: 2 }, { ...own, headTurnId: "t2", tailTurnId: "t2" }).moved, false);
  // a step that was discarded or failed: the head is the base's, the tail is the step
  assert.equal(C.compareBase(base, { ...base, tail_seq: 2 }, { ...own, headTurnId: null, tailTurnId: "t2" }).moved, false);
  // a second Apply: the first step discarded, the second on the same parent
  assert.equal(C.compareBase(base, { ...base, head_id: "p3", tail_seq: 3 }, { ...own, headTurnId: "t2", tailTurnId: "t2" }).moved, false);
  // someone else's step on top: moved
  assert.equal(C.compareBase(base, { ...base, head_id: "p3", tail_seq: 3 }, { ...own, headTurnId: "tX", tailTurnId: "tX" }).fact, "head");
  // a Discard of the head (last number unchanged, live head changed): moved
  assert.equal(C.compareBase(base, { ...base, head_id: null }, { ...own, headTurnId: null, tailTurnId: null }).fact, "head");
  // a live head carrying this thread's turn is adopted even when thread_step_id was never written
  assert.equal(C.compareBase(base, { ...base, head_id: "p7", tail_seq: 7 }, { ...own, headTurnId: "t1", tailTurnId: "t1" }).moved, false);
});

test("threadStep: the open row of this thread; thread_step_id wins, else the highest seq", () => {
  const turns = [{ id: "t1" }, { id: "t2" }];
  const patches = [
    { id: "p1", seq: 1, status: "proposed", turn_id: "t1" },
    { id: "p2", seq: 2, status: "candidate", turn_id: "t2" },
    { id: "p3", seq: 3, status: "discarded", turn_id: "t2" },
    { id: "p4", seq: 4, status: "proposed", turn_id: "other" },
  ];
  assert.equal(C.threadStep({ id: "t1" }, turns, patches).id, "p2");
  assert.equal(C.threadStep({ id: "t1", thread_step_id: "p1" }, turns, patches).id, "p1");
  assert.equal(C.threadStep({ id: "t1", thread_step_id: "p3" }, turns, patches).id, "p2", "a dead step is never the thread's step");
  assert.equal(C.threadStep({ id: "t1" }, turns, [patches[2], patches[3]]), null);
});

// ---------------------------------------------------------------- operations
test("stripPageFields and sameOp: the page's fields, targets and reason do not make an op different", () => {
  const shown = { ...ov(HOLE), level: "callout", above_scope: false, promotable: false, stays_on_drawing: false, change: "new", targets: ["H6"] };
  const s = C.stripPageFields(shown);
  for (const k of [...C.PAGE_ONLY_OP_FIELDS, "targets"]) assert.ok(!(k in s), k);
  assert.ok(C.sameOp(shown, ov(HOLE, "+0.3 -0.1", "another reason")));
  assert.ok(C.sameOp(ov({ ...HOLE, axis: "z" }), ov(HOLE)), "validated: the axis is normalised");
  assert.ok(!C.sameOp(ov(HOLE), ov(HOLE, "+0.2 -0.1")));
});

test("opsSubset: ticked ops are accepted, a changed one is refused, one op cannot be sent twice", () => {
  const proposal = [ov(HOLE), ov(HOLE_HI), { op: "set_tolerance", kind: "general", tol: "ISO 2768-f", reason: "" }];
  assert.deepEqual(C.opsSubset([ov(HOLE_HI, "+0.3 -0.1", "x")], proposal), { ok: true, positions: [1] });
  assert.deepEqual(C.opsSubset([ov(HOLE_HI, "+0.2 -0.1")], proposal), { ok: false, bad: [0] });
  assert.deepEqual(C.opsSubset([ov(HOLE), ov(HOLE)], proposal), { ok: false, bad: [1] });
  assert.deepEqual(C.takenPositions(proposal, [ov(HOLE_HI)]), { taken: [1], left: [0, 2] });
});

test("opKey: a row for every operation of SPEC_VOCAB, and Ø5 and Ø8 hole rules are two keys", () => {
  assert.deepEqual(Object.keys(C.OP_KEY_FIELDS).sort(), [...S.OPS].sort());
  assert.deepEqual(C.OP_KEY_MISSING, []);
  const r5 = { op: "set_hole_rule", D: 5, axis: "Z", depth_tol: "+0.2 -0", reason: "" };
  const r8 = { op: "set_hole_rule", D: 8, axis: "Z", depth_tol: "+0.2 -0", reason: "" };
  assert.notEqual(C.opKey(r5), C.opKey(r8));
  assert.equal(C.opKey({ ...r8, D: 8.0001 }), C.opKey(r8), "numbers to two decimals: 8 and 8.0001 are one key");
  assert.equal(C.opKey({ ...r8, only_at: [[2, 1], [1, 1]] }), C.opKey({ ...r8, only_at: [[1, 1], [2, 1]] }), "only_at positions in a fixed order");
  assert.equal(C.opKey(r8), C.opKey({ ...r8, depth_tol: "+0.1 -0" }), "the key is what the rule is about, not its value");
  const d = C.diffProposals([r5, r8], [r8]);
  assert.deepEqual(d.change, [null]); assert.equal(d.dropped.length, 1); assert.equal(d.dropped[0].D, 5);
  // add_view: every argument is the key
  const v1 = { op: "add_view", kind: "edge", edge: "x_min", reason: "" };
  assert.notEqual(C.opKey(v1), C.opKey({ ...v1, edge: "x_max" }));
});

test("diffProposals: new, changed, dropped; a mutated digit in an address is one dropped and one new", () => {
  assert.deepEqual(C.diffProposals(null, [ov(HOLE)]), { change: [null], dropped: [] });
  const prev = [ov(HOLE), { op: "set_tolerance", kind: "general", tol: "ISO 2768-m", reason: "" }];
  const next = [{ op: "set_tolerance", kind: "general", tol: "ISO 2768-f", reason: "" }, ov({ ...HOLE, pos: [569, 812] }), { op: "set_datum", axis: "x", side: "min", reason: "" }];
  const d = C.diffProposals(prev, next);
  assert.deepEqual(d.change, ["changed", "new", "new"]);
  assert.equal(d.dropped.length, 1); assert.deepEqual(d.dropped[0].at, HOLE);
  assert.ok(!("level" in d.dropped[0]));
  // two ops with one key are compared in order, and both are shown
  const twice = C.diffProposals([ov(HOLE)], [ov(HOLE), ov(HOLE, "+0.1 -0.1")]);
  assert.deepEqual(twice.change, [null, "new"]);
});

test("addressCheck: overrides and hole rules must point at a row of this issue; the two exceptions", () => {
  assert.equal(C.addressCheck(ov(HOLE), DIMS, {}), null);
  assert.equal(C.addressCheck(ov({ ...HOLE, pos: [569, 812] }), DIMS, {}), C.ASK_SENTENCES.no_match);
  const rm = { op: "remove_override", at: { ...HOLE, pos: [1, 1] }, kind: "depth", reason: "" };
  assert.equal(C.addressCheck(rm, DIMS, {}), C.ASK_SENTENCES.no_match);
  assert.equal(C.addressCheck(rm, DIMS, { overrides: [{ at: { ...HOLE, pos: [1, 1] }, kind: "depth", tol: "+0.1 -0" }] }), null, "Drop on an unmatched override");
  const rule = { op: "set_hole_rule", D: 5, axis: "Z", depth_tol: "+0.2 -0", reason: "" };
  assert.equal(C.addressCheck(rule, DIMS, {}), null);
  assert.equal(C.addressCheck({ ...rule, D: 6 }, DIMS, {}), C.ASK_SENTENCES.no_match);
  assert.equal(C.addressCheck({ ...rule, axis: "X" }, DIMS, {}), C.ASK_SENTENCES.no_match);
  assert.equal(C.addressCheck({ ...rule, only_at: [[41, 1319], [41, 1415]] }, DIMS, {}), null);
  assert.equal(C.addressCheck({ ...rule, only_at: [[41, 1319], [41, 9999]] }, DIMS, {}), C.ASK_SENTENCES.no_match, "a position with no hole points at nothing");
  const rmRule = { op: "remove_hole_rule", D: 12, axis: "Z", reason: "" };
  assert.equal(C.addressCheck(rmRule, DIMS, {}), C.ASK_SENTENCES.no_match);
  assert.equal(C.addressCheck(rmRule, DIMS, { features: [{ D: 12, axis: "Z", depth_tol: "+0.1 -0" }] }), null, "a rule that is in the patch");
  assert.equal(C.addressCheck({ op: "set_tolerance", kind: "general", tol: "ISO 2768-f", reason: "" }, [], {}), null, "not checked here");
});

// ---------------------------------------------------------------- marks and scope
test("cutSelection: the nine fields with their lengths, the sheet and the region; everything else dropped", () => {
  const long = "x".repeat(500);
  const sel = C.cutSelection({
    sheet: 2, junk: 1,
    entities: [{ sheet: "3", feature: long, kind: long, value: 12.5, text: long, tol: long, view: long, at: { type: "hole", axis: "Z", D: 8, pos: [1, 2] }, relation: true, extra: "no" },
      { sheet: 1.5, value: "12", at: { big: "y".repeat(500) } }],
    region_model: { face: long, view: long, x: [1, 2], y: [3, 4], extra: 1 },
  });
  assert.deepEqual(Object.keys(sel).sort(), ["entities", "region_model", "sheet"]);
  const [e, f] = sel.entities;
  assert.equal(e.sheet, 3); assert.equal(e.feature.length, 80); assert.equal(e.kind.length, 40); assert.equal(e.text.length, 120);
  assert.equal(e.tol.length, 40); assert.equal(e.view.length, 80); assert.equal(e.value, 12.5); assert.equal(e.relation, true);
  assert.deepEqual(e.at, { type: "hole", axis: "Z", D: 8, pos: [1, 2] }); assert.ok(!("extra" in e));
  assert.equal(f.sheet, null); assert.equal(f.value, null); assert.equal(f.at, null, "an at longer than 400 characters is dropped"); assert.equal(f.relation, false);
  assert.deepEqual(sel.region_model, { face: "x".repeat(20), view: "x".repeat(80), x: [1, 2], y: [3, 4] });
  assert.equal(C.cutSelection({ region_model: { x: [1], y: [1, 2] } }).region_model, null);
  assert.equal(C.cutSelection({ entities: Array.from({ length: 300 }, () => ({})) }).entities.length, 200);
  assert.deepEqual(C.cutSelection(null), { sheet: null, entities: [], region_model: null });
});

test("calloutCeiling: a run's own marks count; This drawing's and an earlier run's do not; fewer marks narrow, none keep", () => {
  const m = (...fs) => ({ entities: fs.map((f) => ({ sheet: 2, feature: f, kind: "depth" })) });
  const none = { entities: [] };
  assert.deepEqual(C.calloutCeiling([], { scope: "drawing", selection: m("H6") }), { inRun: false, startsRun: false, ceiling: null });
  let r = C.calloutCeiling([], { scope: "callout", selection: none });
  assert.equal(r.startsRun, true); assert.equal(r.ceiling, null);
  r = C.calloutCeiling([{ scope: "drawing", selection: m("H6", "H9") }], { scope: "callout", selection: none });
  assert.equal(r.startsRun, true, "a switch to This callout starts a run"); assert.equal(r.ceiling, null, "marks sent under This drawing are no ceiling");
  r = C.calloutCeiling([{ scope: "callout", selection: m("H6", "H9") }], { scope: "callout", selection: none });
  assert.equal(r.startsRun, false); assert.deepEqual(r.ceiling.map((c) => c.feature), ["H6", "H9"], "a Send with none keeps the ceiling");
  r = C.calloutCeiling([{ scope: "callout", selection: m("H6", "H9") }], { scope: "callout", selection: m("H9") });
  assert.deepEqual(r.ceiling.map((c) => c.feature), ["H9"], "fewer marks narrow it");
  r = C.calloutCeiling([{ scope: "callout", selection: m("H6") }, { scope: "drawing", selection: none }], { scope: "callout", selection: m("H9") });
  assert.equal(r.startsRun, true); assert.deepEqual(r.ceiling.map((c) => c.feature), ["H9"], "an earlier run's marks are not carried");
  // a failed turn is never in the list the caller passes (answered turns only): its marks start nothing
  assert.ok(C.insideCeiling(ov(HOLE), [{ sheet: 2, feature: "H6", kind: "depth" }], DIMS));
  assert.ok(!C.insideCeiling(ov(HOLE_HI), [{ sheet: 2, feature: "H6", kind: "depth" }], DIMS));
});

test("rowsSent and rowsToSend: the first selection always, answered ones after; a new sheet's rows once", () => {
  const sent = C.rowsSent({ sheet: 2, entities: [] }, [], DIMS);
  assert.equal(sent.count, 3); assert.ok(sent.sheets.has(2));
  assert.deepEqual(C.rowsToSend(sent, { sheet: 2, entities: [] }, DIMS), []);
  assert.deepEqual(C.rowsToSend(sent, { sheet: 3, entities: [] }, DIMS).map((r) => r.feature), ["H21", "H22"]);
  const after = C.rowsSent({ sheet: 2, entities: [] }, [{ sheet: 3, entities: [] }], DIMS);
  assert.deepEqual(C.rowsToSend(after, { sheet: 3, entities: [] }, DIMS), []);
  assert.equal(C.rowsSent({ sheet: null, entities: [] }, [], DIMS).all, true, "nothing marked and no sheet: every row went out");
});

// ---------------------------------------------------------------- text
test("cutReply: at the end of the last whole sentence within 600; else a word boundary; never mid-sentence", () => {
  assert.equal(C.cutReply("Short."), "Short.");
  const s = "First sentence here. " + "Second sentence runs on and on ".repeat(30);
  const c = C.cutReply(s, 600);
  assert.equal(c, "First sentence here.");
  const words = "word ".repeat(200);
  const w = C.cutReply(words, 600);
  assert.ok(w.length <= 600 && !w.endsWith(" ") && w.endsWith("word"));
  assert.equal(C.cutReply("x".repeat(700), 600).length, 600);
  assert.equal(C.cutReply("A. B.", 4), "A.");
  assert.equal(C.cutReply("Value 3.5 is fine and more words here", 10), "Value 3.5", "a decimal point is not a sentence end");
});

test("answerForModel: the schema's own shape and key order, no page fields, no dropped", () => {
  const proposal = { summary: "s", operations: [{ ...ov(HOLE), level: "callout", above_scope: false, change: "new", targets: ["H6"] }], refusals: [{ request: "r", category: "needs_code", lives_in: "portal", detail: "the address matches no row of this issue" }], questions: [], dropped: [ov(HOLE_HI)] };
  const txt = C.answerForModel("Done.", proposal);
  const j = JSON.parse(txt);
  assert.deepEqual(Object.keys(j), ["reply", "summary", "operations", "refusals", "questions"]);
  assert.deepEqual(Object.keys(j.operations[0]), ["op", "args_json", "reason", "targets"]);
  assert.deepEqual(JSON.parse(j.operations[0].args_json), { at: HOLE, kind: "depth", tol: "+0.3 -0.1" });
  for (const k of [...C.PAGE_ONLY_OP_FIELDS, "dropped"]) assert.ok(!txt.includes(`"${k}"`), k);
  assert.equal(j.refusals[0].detail, C.ASK_SENTENCES.no_match, "the portal's own refusal is replayed");
  assert.equal(C.replySoFar(txt), "Done.");
});

// replySoFar on every prefix of a set of complete answers
const REPLIES = [
  'Both Ø8 depths are now +0.3/-0.1; H6 "stays" as marked.',
  "Backslash \\ and a line\nbreak, ± and a tab\t.",
  "Emoji \u{1F600} written in two halves, and é.",
  "",
];
test("replySoFar: every prefix gives a beginning of the final reply; a first key other than reply gives nothing", () => {
  for (const reply of REPLIES) {
    for (const enc of [JSON.stringify, (o) => JSON.stringify(o).replace(/[\u007f-￿]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")), (o) => JSON.stringify(o, null, 2)]) {
      const full = enc({ reply, summary: "s", operations: [], refusals: [], questions: [] });
      let prev = "";
      for (let i = 0; i <= full.length; i++) {
        const got = C.replySoFar(full.slice(0, i));
        if (got === null) { assert.equal(prev, "", `null only before the reply starts (${i})`); continue; }
        assert.ok(reply.startsWith(got), `prefix ${i} of ${JSON.stringify(full)} gave ${JSON.stringify(got)}`);
        assert.ok(got.startsWith(prev), "the reply only grows");
        assert.ok(!/[\uD800-\uDBFF]$/.test(got), "never half a character");
        prev = got;
      }
      assert.equal(prev, reply);
      // incremental, piece by piece, equals the one-shot
      const r = C.replyReader();
      let inc = null;
      for (let i = 0; i < full.length; i += 3) inc = r.push(full.slice(i, i + 3)) ?? inc;
      assert.equal(inc, reply);
      assert.ok(r.done);
    }
  }
  assert.equal(C.replySoFar('{"summary":"x","reply":"y"}'), null);
  assert.equal(C.replySoFar('{"repl'), null);
  assert.equal(C.replySoFar('{"replyX":"y"}'), null);
  assert.equal(C.replySoFar('{"reply": "ab\\u00'), "ab", "a \\u with fewer than four digits is held back");
  assert.equal(C.replySoFar('{"reply": "ab\\'), "ab", "a lone backslash is held back");
});

// the event splitter at every byte cut
const SSE = 'event: message_start\ndata: {"type":"message_start","message":{"model":"m","usage":{"input_tokens":3}}}\n\n'
  + ": keep-alive\n\n"
  + 'event: content_block_delta\r\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Ø±"}}\r\n\r\n'
  + "event: note\ndata: line one\ndata: line two\n\n"
  + 'event: message_stop\rdata: {"type":"message_stop"}\r\r';
test("sseSplitter: the same events whatever the cut, LF, CR and CRLF; comments dropped; data as JSON or text", () => {
  const whole = C.sseSplitter();
  const ref = [...whole.push(SSE), ...whole.end()];
  assert.deepEqual(ref.map((e) => e.event), ["message_start", "content_block_delta", "note", "message_stop"]);
  assert.equal(ref[1].data.delta.text, "Ø±");
  assert.equal(ref[2].data, "line one\nline two");
  const bytes = new TextEncoder().encode(SSE);
  for (let cut = 0; cut <= bytes.length; cut++) {
    const s = C.sseSplitter();
    const dec = new TextDecoder();
    const got = [...s.push(dec.decode(bytes.slice(0, cut), { stream: true })), ...s.push(dec.decode(bytes.slice(cut), { stream: true })), ...s.push(dec.decode()), ...s.end()];
    assert.deepEqual(got, ref, `cut at byte ${cut}`);
  }
});

test("messageAccumulator: the model's events put together equal the unstreamed message", () => {
  const text = JSON.stringify({ reply: "Ok.", summary: "s", operations: [], refusals: [], questions: [] });
  const events = [
    { event: "message_start", data: { type: "message_start", message: { model: "claude-opus-4-8", usage: { input_tokens: 40, cache_read_input_tokens: 11000, cache_creation_input_tokens: 500, output_tokens: 1 } } } },
    { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } } },
    { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "hmm" } } },
    { event: "content_block_start", data: { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } } },
    { event: "ping", data: { type: "ping" } },
    ...text.match(/.{1,5}/gs).map((t) => ({ event: "content_block_delta", data: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: t } } })),
    { event: "message_delta", data: { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 99 } } },
    { event: "message_stop", data: { type: "message_stop" } },
  ];
  const a = C.messageAccumulator();
  assert.equal(a.started, false);
  for (const e of events) a.add(e);
  assert.ok(a.started && a.done && !a.error);
  assert.deepEqual(a.startUsage, { input_tokens: 40, output_tokens: 1, cache_read_input_tokens: 11000, cache_creation_input_tokens: 500 });
  assert.equal(a.text, text);
  assert.deepEqual(a.message(), {
    model: "claude-opus-4-8", stop_reason: "end_turn",
    usage: { input_tokens: 40, output_tokens: 99, cache_read_input_tokens: 11000, cache_creation_input_tokens: 500 },
    content: [{ type: "text", text }],
  });
  const b = C.messageAccumulator();
  b.add({ event: "error", data: { type: "error", error: { type: "overloaded_error", message: "Overloaded" } } });
  assert.equal(b.error.message, "Overloaded");
});

// ---------------------------------------------------------------- the view
test("threadView: the object the page reads; applied positions when the step came from the newest answer", () => {
  const first = { id: "t1", thread_key: "drawing:d1", thread_seq: 1, created_at: iso(T0), created_by: "u", answered_at: iso(T0), scope: "callout", prompt: "a", reply: "r1",
    proposal: { summary: "s1", operations: [ov(HOLE)] }, thread_closed_at: null };
  const t2 = { id: "t2", thread_seq: 2, created_at: iso(T0 + 1), answered_at: iso(T0 + 2), scope: "drawing", prompt: "b", reply: "r2", proposal: { summary: "s2", operations: [ov(HOLE), ov(HOLE_HI)] } };
  const t3 = { id: "t3", thread_seq: 3, created_at: iso(T0 + 3), error: "AI request failed: x", input_tokens: 5, scope: "drawing", prompt: "c" };
  const patches = [{ id: "p5", seq: 5, status: "proposed", turn_id: "t2", job_id: null, operations: [ov(HOLE_HI)], prompt: "Tighten the upper Ø8" }];
  const v = C.threadView({ first, turns: [t3, first, t2], patches, nowMs: T0 + 10 });
  assert.deepEqual(Object.keys(v), ["id", "key", "created_at", "created_by", "closed", "moved", "sends_left", "step", "turns", "newest", "request"]);
  assert.equal(v.closed, null); assert.equal(v.sends_left, 21);
  assert.deepEqual(v.step, { patch_id: "p5", seq: 5, status: "proposed", job_id: null, turn_id: "t2" });
  assert.deepEqual(v.turns.map((t) => [t.seq, t.state]), [[1, "answered"], [2, "answered"], [3, "failed"]]);
  assert.deepEqual(v.newest.applied, { seq: 5, taken: [1], left: [0] });
  assert.equal(v.newest.turn_id, "t2"); assert.equal(v.newest.scope, "drawing");
  assert.equal(v.request, "Tighten the upper Ø8");
  const moved = C.threadView({ first, turns: [first], patches: [], nowMs: T0, closed: "moved", moved: "patch changed" });
  assert.equal(moved.closed, "moved"); assert.equal(moved.moved, "patch changed"); assert.equal(moved.newest.applied, null); assert.equal(moved.request, null);
  const dead = C.threadView({ first, turns: [first, { id: "t9", thread_seq: 2, created_at: iso(T0) }], patches: [], nowMs: T0 + 200000 });
  assert.equal(dead.turns[1].state, "failed"); assert.equal(dead.turns[1].error, C.ASK_ERRORS.dead);
});

test("the core is pure: no Deno, Node or network APIs", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../supabase/functions/_shared/ask-thread-core.mjs", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.ok(!/\bDeno\b|\bprocess\.|\brequire\(|\bfetch\(|from "node:/.test(src));
  const imports = [...src.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(imports, ["./drawing-spec-core.mjs"]);
});
