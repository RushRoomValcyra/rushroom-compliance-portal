// portal-ai proposeDrawingSpecOps on the Ask thread (docs/ASK_THREAD.md §5.2, §5.6),
// run under node against the in-memory database, with the model's stream
// recorded and `fetch` stubbed: nothing reaches api.anthropic.com.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as Sim from "./helpers/ask-thread-sim.mjs";

const C = await import(new URL("../supabase/functions/_shared/ask-thread-core.mjs", import.meta.url));
const R = await import(new URL("../supabase/functions/_shared/render-job-core.mjs", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const skip = Sim.canRunTs ? false : "this node cannot import .ts (type stripping)";
let H = null;
const load = async () => (H = H || await Sim.loadAskHandlers());

const { HOLE8_LO, HOLE8_HI, HOLE5, DIMS, mark, modelOp } = Sim;
const D_LO = DIMS[1], D_HI = DIMS[3], D_5 = DIMS[6];
const ovLo = (tol = "+0.3 -0.1") => modelOp("override_dimension", { at: HOLE8_LO, kind: "depth", tol }, "depth tightened", ["H6"]);
const ovHi = (tol = "+0.3 -0.1") => modelOp("override_dimension", { at: HOLE8_HI, kind: "depth", tol }, "depth tightened", ["H9"]);
const answer = (ops, reply = "Done as asked.", extra = {}) => ({ reply, summary: "Tighten the Ø8 depths", operations: ops, refusals: [], questions: [], ...extra });

/** A fresh fixture and a Send function. */
async function env({ spec = "tpl", limits, now } = {}) {
  await load();
  const { db, files, tables } = Sim.makeDb();
  const ids = await Sim.seedDrawing(db, files, { spec });
  const metered = [];
  const waits = [];
  const timings = [];
  const ctx = {
    role: "rushroom", tdb: Sim.tdbOf(db, Sim.ORG), db, apiKey: "test-key", model: "claude-opus-4-8", docBucket: "documents",
    meterAi: async (m) => { metered.push(m); }, session: { uid: "u1" },
    timer: { mark() {}, async track(_a, _b, p) { return await p; }, done: (status, extra) => timings.push({ status, extra, at: Date.now() }) },
    waitUntil: (p) => { waits.push(p); }, limits, now,
  };
  const turns = () => [...(tables.get("drawing_spec_turns") || [])].sort((a, b) => (a.thread_seq - b.thread_seq) || String(a.created_at).localeCompare(String(b.created_at)));
  /** A JSON Send (stream off). → { status, body } */
  const ask = async (body) => {
    const res = await H.proposeDrawingSpecOps({ drawing_id: ids.drawing, prompt: "tighten these", scope: "drawing", threaded: true, selection: { sheet: 2, entities: [] }, ...body }, ctx);
    assert.match(res.headers.get("content-type") || "", /application\/json/);
    return { status: res.status, body: await res.json() };
  };
  /** A streamed Send. → { status, events, res } */
  const askStream = async (body) => {
    const res = await H.proposeDrawingSpecOps({ drawing_id: ids.drawing, prompt: "tighten these", scope: "drawing", threaded: true, selection: { sheet: 2, entities: [] }, stream: true, ...body }, ctx);
    if (!(res.headers.get("content-type") || "").startsWith("text/event-stream")) return { status: res.status, json: await res.json(), res };
    return { status: res.status, events: await Sim.readEvents(res, C.sseSplitter), res };
  };
  return { db, files, tables, ids, ctx, metered, waits, timings, turns, ask, askStream };
}
const lastUserText = (req) => req.messages[req.messages.length - 1].content.at(-1).text;

// ------------------------------------------------------------------ the conversation
test("three Sends: real turns, the scope first in each message, a changed-scope line, and a stored context that stays byte for byte", { skip }, async () => {
  const E = await env();
  // a chain with a kept head (#1) and a non-head step (#2, discarded)
  await E.db.from("drawing_spec_patches").insert([
    { id: "p1", organization_id: Sim.ORG, drawing_id: E.ids.drawing, seq: 1, status: "accepted", spec_version_id: E.ids.version, patch: { tolerances: { general: "ISO 2768-f" } }, operations: [], origin: "click", created_at: "2026-11-21T10:00:00Z", turn_id: null },
    { id: "p2", organization_id: Sim.ORG, drawing_id: E.ids.drawing, seq: 2, status: "discarded", spec_version_id: E.ids.version, patch: {}, operations: [], origin: "click", created_at: "2026-11-21T11:00:00Z", turn_id: null },
  ]);
  E.tables.get("drawings")[0].spec_patch_id = "p1";
  const m = Sim.installModel([{ answer: answer([ovLo()]) }, { answer: answer([ovLo(), ovHi()]) }, { answer: answer([ovHi()]) }]);
  try {
    const a1 = await E.ask({ scope: "callout", selection: { sheet: 2, entities: [mark(D_LO)] } });
    assert.equal(a1.status, 200, JSON.stringify(a1.body));
    const a2 = await E.ask({ scope: "drawing", thread_id: a1.body.thread.id, after_turn_id: a1.body.turn_id });
    assert.equal(a2.status, 200, JSON.stringify(a2.body));
    // things that are not base facts change: the title, a non-head step's status, the dimension file
    E.tables.get("drawings")[0].title = "Renamed";
    E.tables.get("drawing_spec_patches").find((p) => p.id === "p2").status = "failed";
    E.files.set(E.ids.dimsPath, JSON.stringify([...DIMS, { sheet: 2, feature: "H99", kind: "depth", value: 1, at: { type: "hole", axis: "Z", D: 3, pos: [1, 1] } }]));
    const a3 = await E.ask({ scope: "callout", selection: { sheet: 2, entities: [mark(D_HI)] }, thread_id: a1.body.thread.id, after_turn_id: a2.body.turn_id });
    assert.equal(a3.status, 200, JSON.stringify(a3.body));
    const [r1, r2, r3] = m.requests;
    assert.deepEqual(r3.messages.map((x) => x.role), ["user", "assistant", "user", "assistant", "user"]);
    // up to the second cache mark: system + the opening context, identical on Send 1 and Send 3
    assert.equal(JSON.stringify([r3.system, r3.messages[0].content[0]]), JSON.stringify([r1.system, r1.messages[0].content[0]]));
    assert.equal(r3.messages[0].content[1].text, lastUserText(r1), "the first message is replayed as it was sent");
    assert.equal(r3.messages[0].content[1].cache_control, undefined, "the third mark moves to the newest message");
    assert.doesNotMatch(r1.messages[0].content[0].text, /SCOPE/, "the opening context holds no scope");
    assert.match(r1.messages[0].content[0].text, /^DRAWING: RR-0001 — Side panel/);
    assert.match(r1.messages[0].content[0].text, /PATCH NOW \(seq 2\):\n\{"tolerances":\{"general":"ISO 2768-f"\}\}/, "the live head's patch, the tail's number");
    // the scope first in every message; the changed line on the second and the third
    assert.match(lastUserText(r1), /^SCOPE CHOSEN BY THE ENGINEER: callout\n\n/);
    assert.match(lastUserText(r2), /^SCOPE CHOSEN BY THE ENGINEER: drawing\nTHE SCOPE CHANGED SINCE YOUR LAST ANSWER: from callout to drawing\n/);
    assert.match(lastUserText(r3), /^SCOPE CHOSEN BY THE ENGINEER: callout\nTHE SCOPE CHANGED SINCE YOUR LAST ANSWER: from drawing to callout\n/);
    // the replayed answer is the stored one in the schema's shape
    const stored = E.turns();
    assert.deepEqual(stored.map((t) => [t.thread_seq, t.scope, t.thread_id]), [[1, "callout", a1.body.turn_id], [2, "drawing", a1.body.turn_id], [3, "callout", a1.body.turn_id]]);
    assert.equal(r3.messages[1].content[0].text, C.answerForModel(stored[0].reply, stored[0].proposal));
    assert.equal(r3.messages[2].content.at(-1).text, stored[1].sent, "the earlier message is replayed as it was stored");
    // the request: streamed, 16000, three one-hour marks, adaptive thinking, the strict schema with reply first
    assert.equal(r3.stream, true); assert.equal(r3.max_tokens, 16000); assert.deepEqual(r3.thinking, { type: "adaptive" });
    const marks = [...r3.system, ...r3.messages.flatMap((x) => x.content)].filter((b) => b.cache_control);
    assert.equal(marks.length, 3); for (const b of marks) assert.deepEqual(b.cache_control, { type: "ephemeral", ttl: "1h" });
    assert.equal(Object.keys(r3.output_config.format.schema.properties)[0], "reply");
    assert.deepEqual(r3.output_config.format.schema.required, ["reply", "summary", "operations", "refusals", "questions"]);
    assert.equal(r3.system[0].text, H.DRAWING_SPEC_PROMPT_V2);
    // the answer's shape (§5.4)
    assert.deepEqual(Object.keys(a3.body), ["thread", "turn_id", "scope", "reply", "proposal", "usage"]);
    assert.deepEqual(Object.keys(a3.body.thread), ["id", "seq", "step", "sends_left", "closed", "moved"]);
    assert.equal(a3.body.thread.seq, 3); assert.equal(a3.body.thread.sends_left, 21);
    assert.deepEqual(a2.body.proposal.operations.map((o) => o.change), [null, "new"]);
    assert.deepEqual(a3.body.proposal.operations.map((o) => o.change), [null]);
    assert.equal(a3.body.proposal.dropped.length, 1, "H6's override was dropped");
  } finally { m.restore(); }
});

test("rows follow the sheet in view: another sheet's rows go once; a dimension file that cannot be read fails the Send", { skip }, async () => {
  const E = await env();
  const m = Sim.installModel([{ answer: answer([]) }]);
  try {
    const a1 = await E.ask({ selection: { sheet: 2, entities: [] } });
    const a2 = await E.ask({ selection: { sheet: 3, entities: [] }, thread_id: a1.body.thread.id, after_turn_id: a1.body.turn_id });
    assert.match(lastUserText(m.requests[1]), /ROWS NOT SENT BEFORE \(2\):\nsheet 3 · H21 · pos_y/);
    await E.ask({ selection: { sheet: 3, entities: [] }, thread_id: a1.body.thread.id, after_turn_id: a2.body.turn_id });
    assert.doesNotMatch(lastUserText(m.requests[2]), /ROWS NOT SENT BEFORE/, "not repeated");
    // the file goes missing in storage: 502 before anything is stored or called
    E.files.delete(E.ids.dimsPath);
    const n = E.turns().length;
    E.tables.get("drawing_spec_turns").forEach((t) => { t.thread_closed_at = "2026-11-29T00:00:00Z"; t.thread_closed_reason = "discarded"; });
    const r = await E.ask({});
    assert.equal(r.status, 502); assert.equal(r.body.error, C.ASK_SENTENCES.dims_unread);
    assert.equal(E.turns().length, n, "no turn, no context stored"); assert.equal(m.calls, 3);
    E.files.set(E.ids.dimsPath, "{not json");
    assert.equal((await E.ask({})).status, 502, "a file that does not parse is the same");
  } finally { m.restore(); }
});

test("a failed Send: stored and not replayed; the newest answered turn still names the thread; its marks start no run; its rows go out again", { skip }, async () => {
  const E = await env();
  const m = Sim.installModel([{ answer: answer([ovLo()]) }, { answer: answer([]), errorAfter: 3 }, { answer: answer([ovLo()]) }]);
  try {
    const a1 = await E.ask({ selection: { sheet: 2, entities: [] } });
    const f = await E.ask({ scope: "callout", selection: { sheet: 3, entities: [mark(D_5)] }, thread_id: a1.body.thread.id, after_turn_id: a1.body.turn_id });
    assert.equal(f.status, 502); assert.equal(f.body.error, "AI request failed: Overloaded");
    const failed = E.turns()[1];
    assert.equal(failed.error, "AI request failed: Overloaded"); assert.equal(failed.reply ?? null, null); assert.equal(failed.answered_at, null);
    assert.equal(failed.input_tokens, 40, "message_start was seen: its counts are kept");
    // the retry of the This-callout Send with nothing marked: no run was started
    const c = await E.ask({ scope: "callout", selection: { sheet: 3, entities: [] }, thread_id: a1.body.thread.id, after_turn_id: a1.body.turn_id });
    assert.equal(c.status, 400); assert.equal(c.body.error, C.ASK_SENTENCES.callout_needs_mark);
    assert.equal(E.turns().length, 2, "no turn stored");
    const ok = await E.ask({ selection: { sheet: 3, entities: [] }, thread_id: a1.body.thread.id, after_turn_id: a1.body.turn_id });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const req = m.requests[2];
    assert.deepEqual(req.messages.map((x) => x.role), ["user", "assistant", "user"], "the failed turn is not replayed");
    assert.match(lastUserText(req), /ROWS NOT SENT BEFORE \(2\):\nsheet 3 · H21/, "rows that went out only in the failed message go again");
    assert.equal(ok.body.thread.seq, 3);
    assert.equal(ok.body.thread.sends_left, 21, "the failed turn reached the model and counts");
  } finally { m.restore(); }
});

test("one Send at a time: a pending turn blocks, then fails after 180 s; an older turn named is 409; a 25th Send is 409 and the thread stays open", { skip }, async () => {
  let clock = Date.now();
  const E = await env({ now: () => clock });
  const m = Sim.installModel([{ answer: answer([ovLo()]) }]);
  try {
    const a1 = await E.ask({});
    const tid = a1.body.thread.id;
    await E.db.from("drawing_spec_turns").insert({ id: "pending-1", organization_id: Sim.ORG, thread_id: tid, thread_seq: 2, thread_key: `drawing:${E.ids.drawing}`, drawing_id: E.ids.drawing, prompt: "x", scope: "drawing", sent: "x", created_at: new Date(clock).toISOString() });
    const p = await E.ask({ thread_id: tid, after_turn_id: a1.body.turn_id });
    assert.equal(p.status, 409); assert.equal(p.body.error, C.ASK_SENTENCES.pending); assert.equal(p.body.thread.turns[1].state, "pending");
    clock += 181000;
    const a2 = await E.ask({ thread_id: tid, after_turn_id: a1.body.turn_id });
    assert.equal(a2.status, 200, JSON.stringify(a2.body));
    assert.equal(E.turns().find((t) => t.id === "pending-1").error, C.ASK_ERRORS.dead, "the next Send records it");
    const stale = await E.ask({ thread_id: tid, after_turn_id: a1.body.turn_id });
    assert.equal(stale.status, 409); assert.equal(stale.body.error, C.ASK_SENTENCES.stale); assert.equal(stale.body.thread.newest.turn_id, a2.body.turn_id);
    // places 4..25 answered directly in the table: with t1 and a2 that is 24 Sends that reached
    // the model (the dead turn never did and does not count), then the 25th
    let last = a2.body.turn_id;
    for (let s = 4; s <= 25; s++) {
      last = `t-${s}`;
      await E.db.from("drawing_spec_turns").insert({ id: last, organization_id: Sim.ORG, thread_id: tid, thread_seq: s, thread_key: `drawing:${E.ids.drawing}`, drawing_id: E.ids.drawing, prompt: "x", scope: "drawing", sent: "x", reply: "r", proposal: { operations: [] }, created_at: new Date(clock).toISOString(), answered_at: new Date(clock).toISOString() });
    }
    const full = await E.ask({ thread_id: tid, after_turn_id: last });
    assert.equal(full.status, 409); assert.equal(full.body.error, C.ASK_SENTENCES.full_sends); assert.equal(full.body.thread_full, "sends");
    assert.equal(E.turns()[0].thread_closed_at, null, "reaching a limit never closes a thread");
    // a second tab without the thread's id meets the open thread
    const other = await E.ask({});
    assert.equal(other.status, 409); assert.equal(other.body.error, C.ASK_SENTENCES.open_elsewhere); assert.equal(other.body.thread.id, tid);
  } finally { m.restore(); }
});

test("the drawing moves: before the Send it is 409 and closes; during the call the answer is stored and the thread closes", { skip }, async () => {
  const E = await env();
  const patch = (seq, id) => ({ id, organization_id: Sim.ORG, drawing_id: E.ids.drawing, seq, status: "proposed", spec_version_id: E.ids.version, patch: {}, operations: [], origin: "click", created_at: new Date().toISOString(), turn_id: null });
  const m = Sim.installModel([{ answer: answer([ovLo()]) }, { answer: answer([ovLo()]), before: async () => { await E.db.from("drawing_spec_patches").insert(patch(1, "pm1")); } }, { answer: answer([]) }]);
  try {
    const a1 = await E.ask({});
    const a2 = await E.ask({ thread_id: a1.body.thread.id, after_turn_id: a1.body.turn_id });
    assert.equal(a2.status, 200, JSON.stringify(a2.body));
    assert.deepEqual([a2.body.thread.closed, a2.body.thread.moved], ["moved", "patch changed"]);
    assert.ok(E.turns()[1].answered_at, "the answer is stored for the record");
    assert.deepEqual([E.turns()[0].thread_closed_reason, E.turns()[0].thread_moved], ["moved", "patch changed"]);
    // a new thread; then the form's Apply moves the patch before the next Send
    const b1 = await E.ask({});
    assert.equal(b1.status, 200); assert.notEqual(b1.body.thread.id, a1.body.thread.id);
    await E.db.from("drawing_spec_patches").insert(patch(2, "pm2"));
    const calls = m.calls;
    const b2 = await E.ask({ thread_id: b1.body.thread.id, after_turn_id: b1.body.turn_id });
    assert.equal(b2.status, 409); assert.deepEqual([b2.body.error, b2.body.thread_closed, b2.body.moved], [C.ASK_SENTENCES.moved, "moved", "patch changed"]);
    assert.equal(m.calls, calls, "no call");
    const closed = await E.ask({ thread_id: b1.body.thread.id, after_turn_id: b1.body.turn_id });
    assert.equal(closed.status, 409); assert.equal(closed.body.error, C.ASK_SENTENCES.closed); assert.equal(closed.body.thread_closed, "moved");
    assert.equal((await E.ask({ thread_id: "no-such-thread" })).status, 404);
  } finally { m.restore(); }
});

test("an address that matches no row becomes the portal's refusal and is in the replayed answer; the message after a partial Apply names what the step took", { skip }, async () => {
  const E = await env();
  const bad = modelOp("override_dimension", { at: { ...HOLE8_LO, pos: [569, 812] }, kind: "depth", tol: "+0.3 -0.1" }, "typo in the address");
  const m = Sim.installModel([{ answer: answer([ovLo(), ovHi(), bad]) }, { answer: answer([ovHi()]) }]);
  try {
    const a1 = await E.ask({});
    assert.equal(a1.body.proposal.operations.length, 2);
    const refusal = a1.body.proposal.refusals.find((r) => r.detail === C.ASK_SENTENCES.no_match);
    assert.ok(refusal); assert.equal(refusal.lives_in, "portal");
    // Apply of the second op only (as portal-api will write it)
    const op2 = C.stripPageFields(a1.body.proposal.operations[1]);
    await E.db.from("drawing_spec_patches").insert({ id: "ps1", organization_id: Sim.ORG, drawing_id: E.ids.drawing, seq: 1, status: "candidate", spec_version_id: E.ids.version, patch: { overrides: [] }, operations: [op2], origin: "dialogue", prompt: "Tighten the upper Ø8", created_at: new Date().toISOString(), turn_id: a1.body.turn_id, parent_id: null });
    const a2 = await E.ask({ thread_id: a1.body.thread.id, after_turn_id: a1.body.turn_id, unticked: [0] });
    assert.equal(a2.status, 200, JSON.stringify(a2.body));
    const req = m.requests[1];
    assert.ok(req.messages[1].content[0].text.includes(C.ASK_SENTENCES.no_match), "the model sees its op refused");
    const msg = lastUserText(req);
    assert.match(msg, /THE THREAD SINCE YOUR LAST ANSWER: your last proposal was applied as step #1; the step took operations 2 \(override_dimension\) and left out 1 \(override_dimension\); it was rendered/);
    assert.match(msg, /UNTICKED BY THE ENGINEER ON YOUR LAST ANSWER: 1 \(override_dimension\)/);
    assert.deepEqual(a2.body.thread.step, { patch_id: "ps1", seq: 1, status: "candidate" }, "the thread's own step does not move it");
    assert.equal(a2.body.thread.closed, null);
  } finally { m.restore(); }
});

// ------------------------------------------------------------------ the page of v479
test("a Send without threaded is a thread of one, closed as legacy: today's answer, today's scope fallback, never refused for an open thread", { skip }, async () => {
  const E = await env();
  const m = Sim.installModel([{ answer: answer([ovLo()]) }, { answer: answer([ovLo()]) }]);
  try {
    const open = await E.ask({});
    const res = await H.proposeDrawingSpecOps({ drawing_id: E.ids.drawing, prompt: "tighten", selection: { entities: [] }, parent_seq: 0 }, E.ctx);
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.deepEqual(Object.keys(body), ["turn_id", "scope", "proposal", "usage"]);
    assert.equal(body.scope, "drawing", "no scope: This drawing, as today");
    const row = E.turns().find((t) => t.id === body.turn_id);
    assert.deepEqual([row.thread_id, row.thread_seq, row.thread_closed_reason, !!row.thread_closed_at, !!row.answered_at], [row.id, 1, "legacy", true, true]);
    assert.equal(E.turns().find((t) => t.id === open.body.turn_id).thread_closed_at, null, "the open thread is left alone");
    assert.doesNotMatch(lastUserText(m.requests[1]), /SCOPE CHANGED/);
  } finally { m.restore(); }
});

// ------------------------------------------------------------------ metering
test("metering: once per Send with the two cache counts; a broken stream meters what message_start reported", { skip }, async () => {
  const E = await env();
  const m = Sim.installModel([{ answer: answer([]) }, { answer: answer([]), breakAfter: 5 }]);
  try {
    const a1 = await E.ask({});
    assert.equal(E.metered.length, 1);
    assert.deepEqual(E.metered[0].usage, { input_tokens: 40, output_tokens: 321, cache_read_input_tokens: 0, cache_creation_input_tokens: 9000 });
    const row = E.turns()[0];
    assert.deepEqual([row.input_tokens, row.output_tokens, row.cache_read_input_tokens, row.cache_creation_input_tokens], [40, 321, 0, 9000]);
    assert.deepEqual(a1.body.usage, { model: "claude-opus-4-8", input_tokens: 40, output_tokens: 321, cache_read_input_tokens: 0, cache_creation_input_tokens: 9000 });
    const b = await E.ask({ thread_id: a1.body.thread.id, after_turn_id: a1.body.turn_id });
    assert.equal(b.status, 502); assert.equal(b.body.error, "AI request failed: the stream ended before the answer");
    assert.equal(E.metered.length, 2);
    assert.deepEqual(E.metered[1].usage, { input_tokens: 40, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 9000 });
    assert.equal(E.turns()[1].cache_creation_input_tokens, 9000);
  } finally { m.restore(); }
});

test("portal-ai's meterAi: the two cache counts are written, and a Send that read only from the cache still writes a row", () => {
  const src = read("supabase/functions/portal-ai/index.ts");
  const usageOf = src.match(/const usageOf = \(j: any\) => \(\{[\s\S]*?\n\}\);/)[0].replace(/: any/g, "");
  const meter = src.match(/const meterAi = async \(aj: any\) => \{[\s\S]*?\n    \};/)[0].replace(/: any/g, "");
  const rows = [];
  const db = { from: (t) => ({ insert: async (r) => { rows.push([t, r]); return { error: null }; } }) };
  const meterAi = new Function("db", "organizationId", "usagePeriod", "action", "SCAN_MODEL", `${usageOf}\n${meter}\nreturn meterAi;`)(db, "org", () => "2026-11", "proposeDrawingSpecOps", "m");
  return (async () => {
    await meterAi({ usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 11000, cache_creation_input_tokens: 0 } });
    await meterAi({ usage: { input_tokens: 0, output_tokens: 0 } });
    await meterAi({ usage: { input_tokens: 3, output_tokens: 5, cache_read_input_tokens: 7, cache_creation_input_tokens: 11 } });
    assert.equal(rows.length, 2, "all four zero is the only skip");
    assert.deepEqual(rows[0], ["ai_usage_events", { organization_id: "org", period: "2026-11", action: "proposeDrawingSpecOps", input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 11000, cache_creation_input_tokens: 0 }]);
    assert.deepEqual(rows[1][1], { organization_id: "org", period: "2026-11", action: "proposeDrawingSpecOps", input_tokens: 3, output_tokens: 5, cache_read_input_tokens: 7, cache_creation_input_tokens: 11 });
    assert.match(src, /role, tdb, db, apiKey: ANTHROPIC_API_KEY, timer, model: SCAN_MODEL, docBucket: DOC_BUCKET, meterAi, session,/);
  })();
});

// ------------------------------------------------------------------ scope
test("scope: required on a threaded Send; a switch to This callout needs a mark; the second callout run's ceiling", { skip }, async () => {
  const E = await env();
  const m = Sim.installModel([{ answer: answer([ovLo()]) }, { answer: answer([ovLo(), ovHi()]) }, { answer: answer([ovLo(), ovHi(), modelOp("set_tolerance", { kind: "hole_depth", tol: "+0.2 -0" })]) }]);
  try {
    const none = await E.ask({ scope: undefined });
    assert.equal(none.status, 400); assert.equal(none.body.error, C.ASK_SENTENCES.scope_required);
    assert.equal((await E.ask({ scope: "everything" })).status, 400);
    const a1 = await E.ask({ scope: "callout", selection: { sheet: 2, entities: [mark(D_LO)] } });
    assert.deepEqual(a1.body.proposal.operations.map((o) => o.above_scope), [false]);
    const a2 = await E.ask({ scope: "drawing", thread_id: a1.body.thread.id, after_turn_id: a1.body.turn_id });
    const sw = await E.ask({ scope: "callout", thread_id: a1.body.thread.id, after_turn_id: a2.body.turn_id });
    assert.equal(sw.status, 400); assert.equal(sw.body.error, C.ASK_SENTENCES.callout_needs_mark); assert.equal(E.turns().length, 2);
    const a3 = await E.ask({ scope: "callout", selection: { sheet: 2, entities: [mark(D_HI)] }, thread_id: a1.body.thread.id, after_turn_id: a2.body.turn_id });
    const flags = Object.fromEntries(a3.body.proposal.operations.map((o) => [o.at ? o.at.pos[1] : o.op, o.above_scope]));
    assert.deepEqual(flags, { 811: true, 2163: false, set_tolerance: true }, "H6 was marked only in the first run; H9 in this one; a class tolerance reaches past");
    assert.deepEqual(E.turns().map((t) => t.scope), ["callout", "drawing", "callout"]);
  } finally { m.restore(); }
});

test("scope: Template on the Base is refused later in a thread too, and the thread stays open; on a promotable template the flags follow each answer's scope", { skip }, async () => {
  const B = await env({ spec: "base" });
  const ops = [modelOp("set_tolerance", { kind: "general", tol: "ISO 2768-f" }), ovLo()];
  const m = Sim.installModel([{ answer: answer(ops) }]);
  try {
    const b1 = await B.ask({});
    const t = await B.ask({ scope: "template", thread_id: b1.body.thread.id, after_turn_id: b1.body.turn_id });
    assert.equal(t.status, 400); assert.equal(t.body.error, R.BASE_CLOSED_REASON);
    assert.equal(B.turns().length, 1); assert.equal(B.turns()[0].thread_closed_at, null);
    const T = await env({ spec: "tpl" });
    const a1 = await T.ask({ scope: "template" });
    assert.deepEqual(a1.body.proposal.operations.map((o) => [o.promotable, o.stays_on_drawing]), [[true, false], [false, true]]);
    const a2 = await T.ask({ scope: "drawing", thread_id: a1.body.thread.id, after_turn_id: a1.body.turn_id });
    assert.deepEqual(a2.body.proposal.operations.map((o) => [o.promotable, o.stays_on_drawing]), [[false, false], [false, false]]);
    assert.equal(a2.body.scope, "drawing");
  } finally { m.restore(); }
});

// ------------------------------------------------------------------ streaming
test("streaming: turn, then reply events each a beginning of the next, then answer; nothing of an operation before answer; the turn is pending before the call", { skip }, async () => {
  const E = await env();
  const reply = "Both marked depths are tightened to the tolerance you gave, and nothing else on the sheet moves. The lower hole keeps its datum, and the upper hole is measured as before. Render to see it.";
  let pendingSeen = null;
  const m = Sim.installModel([{ answer: answer([ovLo(), ovHi()], reply), piece: 5, chunk: 200, delayMs: 15, before: () => { const t = E.turns()[0]; pendingSeen = t && t.answered_at === null && t.error === null; } }]);
  try {
    const r = await E.askStream({ scope: "callout", selection: { sheet: 2, entities: [mark(D_LO), mark(D_HI)] } });
    assert.equal(r.status, 200);
    assert.equal(pendingSeen, true, "the turn row exists and is pending before the model is called");
    const names = r.events.map((e) => e.event);
    assert.equal(names[0], "turn"); assert.equal(names.at(-1), "answer");
    assert.ok(names.slice(1, -1).every((n) => n === "reply"), names.join(","));
    const replies = r.events.filter((e) => e.event === "reply").map((e) => e.data.text);
    assert.ok(replies.length >= 2, `several reply events (${replies.length})`);
    for (let i = 1; i < replies.length; i++) assert.ok(replies[i].startsWith(replies[i - 1]) && replies[i] !== replies[i - 1]);
    assert.ok(reply.startsWith(replies.at(-1)));
    const before = JSON.stringify(r.events.slice(0, -1));
    for (const bit of ["override_dimension", "args_json", "+0.3 -0.1", "569", "operations"]) assert.ok(!before.includes(bit), bit);
    const turn = r.events[0].data;
    assert.deepEqual(Object.keys(turn), ["thread_id", "turn_id", "seq", "scope"]);
    assert.deepEqual([turn.seq, turn.scope], [1, "callout"]);
    assert.equal(r.events.at(-1).data.turn_id, turn.turn_id);
    assert.equal(r.events.at(-1).data.reply, reply);
    // the timing line is written once, after the task, with the stream's fields
    assert.equal(E.timings.length, 1); assert.equal(E.timings[0].status, 200);
    assert.equal(E.timings[0].extra.stream, true); assert.equal(E.timings[0].extra.reader_gone, false); assert.ok(E.timings[0].extra.first_reply_ms > 0);
    assert.equal(E.waits.length, 1, "the task was handed to waitUntil");
  } finally { m.restore(); }
});

test("streaming: the reader goes away; the answer is still stored and metered, and the timing line comes after the task", { skip }, async () => {
  const E = await env();
  const m = Sim.installModel([{ answer: answer([ovLo()]), piece: 4, chunk: 300, delayMs: 5 }]);
  try {
    const res = await H.proposeDrawingSpecOps({ drawing_id: E.ids.drawing, prompt: "x", scope: "drawing", threaded: true, selection: { sheet: 2, entities: [] }, stream: true }, E.ctx);
    const reader = res.body.getReader();
    await reader.read();                       // the `turn` event
    await reader.cancel();                     // the lid closes
    await Promise.all(E.waits);
    await new Promise((r) => setTimeout(r, 20));
    const row = E.turns()[0];
    assert.ok(row.answered_at && row.reply, "stored");
    assert.equal(E.metered.length, 1, "metered");
    assert.equal(E.timings.length, 1); assert.equal(E.timings[0].extra.reader_gone, true);
    assert.ok(E.timings[0].at >= Date.parse(row.answered_at) - 5, "the timing line is written when the task is done");
  } finally { m.restore(); }
});

test("streaming failures: a broken stream, a model error, max_tokens, a refusal, unreadable JSON, the 120 s stop, a turn already failed", { skip }, async () => {
  const cases = [
    [{ answer: answer([]), breakAfter: 4 }, 502, "AI request failed: the stream ended before the answer"],
    [{ answer: answer([]), errorAfter: 2 }, 502, "AI request failed: Overloaded"],
    [{ answer: answer([]), stop_reason: "max_tokens" }, 502, C.ASK_ERRORS.max_tokens],
    [{ answer: answer([]), stop_reason: "refusal" }, 502, C.ASK_ERRORS.refusal],
    [{ text: "{\"reply\":\"half" }, 502, C.ASK_ERRORS.unreadable],
    [{ answer: answer([]), breakAfter: 3, hang: true }, 504, C.ASK_ERRORS.timeout],
    [{ status: 529, error: "Overloaded" }, 502, "AI request failed: Overloaded"],
  ];
  for (const [entry, status, error] of cases) {
    const E = await env({ limits: { call_ms: 300 } });
    const m = Sim.installModel([entry]);
    try {
      const r = await E.askStream({});
      assert.equal(r.status, 200, error);
      const names = r.events.map((e) => e.event);
      assert.equal(names[0], "turn"); assert.equal(names.at(-1), "error", `${error}: ${names.join(",")}`);
      assert.ok(!names.includes("answer"));
      assert.deepEqual(r.events.at(-1).data, { error, status });
      const row = E.turns()[0];
      assert.equal(row.error, error); assert.equal(row.reply ?? null, null); assert.equal(row.answered_at, null);
    } finally { m.restore(); }
  }
  // an answer that arrives for a turn already recorded as failed is not stored
  const E = await env();
  const m = Sim.installModel([{ answer: answer([ovLo()]), before: () => { E.turns()[0].error = C.ASK_ERRORS.dead; } }]);
  try {
    const r = await E.askStream({});
    assert.deepEqual(r.events.at(-1), { event: "error", data: { error: C.ASK_ERRORS.dead, status: 502 } });
    assert.equal(E.turns()[0].reply ?? null, null); assert.equal(E.turns()[0].answered_at, null);
  } finally { m.restore(); }
});

test("streaming: a refusal before the stream is a plain JSON body; a streamed Send and an unstreamed one store the same rows", { skip }, async () => {
  const E = await env();
  const m = Sim.installModel([{ answer: answer([ovLo(), ovHi()], "Both are tighter now.") }]);
  try {
    const r = await E.askStream({ scope: "callout" });
    assert.equal(r.status, 400); assert.equal(r.json.error, C.ASK_SENTENCES.callout_needs_mark);
    const s = await E.askStream({});
    assert.equal(s.status, 200);
    const closedId = s.events[0].data.thread_id;
    E.turns()[0].thread_closed_at = "2026-11-29T00:00:00Z"; E.turns()[0].thread_closed_reason = "discarded";
    const c = await E.askStream({ thread_id: closedId, after_turn_id: s.events[0].data.turn_id });
    assert.equal(c.status, 409); assert.equal(c.json.error, C.ASK_SENTENCES.closed);
    const U = await env();
    const u = await U.ask({});
    assert.equal(u.status, 200);
    const strip = (t) => { const o = { ...t }; for (const k of ["id", "thread_id", "created_at", "answered_at", "thread_closed_at", "thread_closed_reason", "thread_context"]) delete o[k]; return o; };
    const sRow = strip(E.turns()[0]), uRow = strip(U.turns()[0]);
    assert.deepEqual(sRow, uRow);
    assert.equal(E.turns()[0].thread_context, U.turns()[0].thread_context);
    const sAns = s.events.at(-1).data, uAns = u.body;
    assert.deepEqual({ ...sAns, thread: { ...sAns.thread, id: null }, turn_id: null }, { ...uAns, thread: { ...uAns.thread, id: null }, turn_id: null }, "one answer object for both");
  } finally { m.restore(); }
});

test("static: the pins the earlier tests hold stay; the general part never imports env.ts", () => {
  const src = read("supabase/functions/portal-ai/handlers/drawing-spec.ts");
  const ask = read("supabase/functions/portal-ai/handlers/ask-thread.ts");
  assert.match(src, /const scope = LEVELS\.includes\(body\.scope\) \? String\(body\.scope\) : "drawing";/, "the legacy fallback line");
  assert.match(src, /DRAWING_SPEC_PROMPT_V2/); assert.doesNotMatch(src, /DRAWING_SPEC_PROMPT_V1/);
  assert.doesNotMatch(src + ask, /(?<![.\w])EdgeRuntime\b/, "EdgeRuntime is reached through globalThis, never bare");
  assert.doesNotMatch(ask, /from "[^"]*env\.ts"/);
  assert.match(ask, /\(globalThis as any\)\.EdgeRuntime/);
  const imports = [...ask.matchAll(/from "([^"]+)"/g)].map((x) => x[1]).sort();
  assert.deepEqual(imports, ["../../_shared/ask-thread-core.mjs", "../../_shared/http.ts"]);
  const handler = read("supabase/functions/_shared/handler.ts");
  assert.match(handler, /if \(res\) \{ if \(!isEventStream\(res\)\) timer\.done\(res\.status\); return res; \}/);
  const http = read("supabase/functions/_shared/http.ts");
  assert.match(http, /"Cache-Control": "no-cache, no-transform"/);
  assert.match(http, /: keep-alive\\n\\n/);
});

// Drawing Controls §5 step 4: the prompt teaches the two tolerance kinds and the pos_t face (static; no network).
test("step 4: the prompt carries the pos_t face line, the tolerance-kind rule and worked examples 13-15", () => {
  const src = read("supabase/functions/portal-ai/handlers/drawing-spec.ts");
  assert.match(src, /kind pos_t with from: inside \| outside names the face one edge bore's position through the thickness is measured from \(only on a drawing composed by a type's rules; a face hole has none\)/);
  assert.match(src, /Board thickness and edge round are kind tolerances: set_tolerance kind thickness \/ edge_round; the radius R1 is measured, never typed\./);
  assert.match(src, /a new dimension kind \(board thickness and edge round are not new: they are tolerance kinds\)/);
  assert.match(src, /13\. Ask: "board thickness ±0\.3"\. → set_tolerance \{kind: "thickness", tol: "±0\.3"\}\./);
  assert.match(src, /14\. Ask: "R1 ±0\.3" \(the edge round\)\. → set_tolerance \{kind: "edge_round", tol: "±0\.3"\}/);
  assert.match(src, /15\. Marked: one row "Ø2 at \(2309, 5\) pos_t 13"\. Ask: "measure this edge bore from the outside face"\. → override_dimension \{at: <copied>, kind: "pos_t", from: "outside"\}\./);
});
