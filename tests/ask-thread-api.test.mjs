// The Ask thread, portal-api's side (docs/ASK_THREAD.md §5.3, §5.6): Apply,
// Promote and Discard on a turn of a thread, Keep, the reads the page paints a
// thread from, and the two new actions. Run: portal-api's actions against the
// in-memory database of tests/helpers/portal-api-sim.mjs, with turns stored the
// way portal-ai's handler stores them (and, in the last tests, stored by that
// handler itself with the model's stream recorded). No network, no Postgres:
// this proves the function's own logic, not the migration.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import * as Sim from "./helpers/ask-thread-sim.mjs";
import { loadPortalApi } from "./helpers/portal-api-sim.mjs";
import { ASK_SENTENCES, ASK_ERRORS, threadKey } from "../supabase/functions/_shared/ask-thread-core.mjs";
import { BASE_CLOSED_REASON, TYPE_CLOSED_REASON } from "../supabase/functions/_shared/render-job-core.mjs";

const skip = Sim.canRunTs ? false : "this node cannot import .ts (type stripping)";
const ORG = Sim.ORG;
const USER = { role: "rushroom", uid: "u1", email: "mq@rushroom.se", org: ORG };

// One portal-api for the file, over whichever in-memory database the test stands up.
const holder = { db: null };
const proxyDb = {
  from: (t) => holder.db.from(t),
  storage: { from: (b) => holder.db.storage.from(b) },
  rpc: (...a) => holder.db.rpc(...a),
};
let callApi = null;
let H = null;

async function stage({ spec = "tpl", accepted = false } = {}) {
  if (!callApi) callApi = await loadPortalApi(proxyDb, USER);
  const { db, T, files, tables } = Sim.makeDb();
  holder.db = db;
  const ids = await Sim.seedDrawing(db, files, { spec });
  if (accepted) {
    // A kept step the drawing stands on: the base's live head.
    T("drawing_spec_patches").push({ id: "P0", organization_id: ORG, drawing_id: ids.drawing, seq: 1, parent_id: null, spec_version_id: ids.version,
      patch: { v: 1, base: { name: ids.name, version: 3 }, overrides: [] }, patch_sha256: "x", operations: [], origin: "click", status: "accepted",
      turn_id: null, job_id: null, created_at: "2026-11-20T11:00:00Z", prompt: null });
    T("drawings")[0].spec_patch_id = "P0";
  }
  const call = (action, body = {}) => callApi(action, body);
  const ok = async (action, body = {}) => { const r = await call(action, body); assert.equal(r.status, 200, `${action}: ${r.status} ${r.error}`); return r; };
  return { db, T, files, tables, ids, call, ok };
}

// ---- turns as portal-ai's handler stores them ---------------------------------
const page = (op, extra = {}) => ({ level: "drawing", above_scope: false, promotable: false, stays_on_drawing: false, targets: [], change: null, ...op, ...extra });
const TOL_F = { op: "set_tolerance", kind: "general", tol: "ISO 2768-f", reason: "finer" };
const TOL_C = { op: "set_tolerance", kind: "outline", tol: "+0 -0.3", reason: "tighter" };
const DEPTH = { op: "override_dimension", at: Sim.HOLE8_LO, kind: "depth", tol: "+0.5 -0", reason: "deeper pocket" };
// A section keeps its own scale; an edge view's is refused on a template (rule 4a).
const VIEW_SCALE = { op: "set_view", id: "B-B", scale: 5, reason: "bigger" };
const VIEW_NOTHING = { op: "set_view", id: "A", reason: "nothing to set" };
const MARKS = { sheet: 2, entities: [Sim.mark(Sim.DIMS[1])], region_model: null };
const iso = (ms) => new Date(ms).toISOString();

/** A thread stored directly. spec: [{ scope, ops, state: "answered"|"pending"|"failed", age_s }]. → { first, turns } (ids) */
async function seedThread(s, specs, { base = {}, key = null } = {}) {
  const { db, ids } = s;
  const firstId = randomUUID();
  const out = [];
  const facts = { revision_id: ids.rev, revision_status: "draft", render_job_id: ids.job, head_id: null, tail_seq: 0, version_id: ids.version, ...base };
  for (let i = 0; i < specs.length; i++) {
    const t = specs[i];
    const id = i === 0 ? firstId : randomUUID();
    const made = Date.now() - (t.age_s ?? (specs.length - i) * 10) * 1000;
    const state = t.state || "answered";
    const ops = (t.ops || []).map((o) => page(o, t.scope === "template" && o.op === "set_tolerance" ? { level: "template", promotable: true } : o.op === "override_dimension" ? { level: "callout" } : {}));
    const row = {
      id, organization_id: ORG, drawing_id: ids.drawing, drawing_revision_id: ids.rev, thread_id: firstId, thread_seq: i + 1,
      thread_key: key || threadKey(ids.drawing), prompt: t.prompt || `ask ${i + 1}`, selection: t.selection ?? MARKS, sent: `SCOPE CHOSEN BY THE ENGINEER: ${t.scope || "drawing"}\nREQUEST:\nask ${i + 1}`,
      scope: t.scope || "drawing", accepted: null, created_by: "u1", created_at: iso(made),
      reply: state === "answered" ? "Done as asked." : null,
      proposal: state === "answered" ? { summary: t.summary || `change ${i + 1}`, operations: ops, refusals: [], questions: [], dropped: [] } : null,
      answered_at: state === "answered" ? iso(made + 5000) : null,
      error: state === "failed" ? "AI request failed: Overloaded" : null,
      model: state === "answered" ? "claude-opus-4-8" : null, input_tokens: state === "answered" ? 100 : null,
      thread_base: i === 0 ? facts : null, thread_context: i === 0 ? "DRAWING RR-0001" : null,
    };
    const { error } = await db.from("drawing_spec_turns").insert(row);
    assert.equal(error, null, error?.message);
    out.push(id);
  }
  return { first: firstId, turns: out };
}
const turnRow = (s, id) => s.T("drawing_spec_turns").find((t) => t.id === id);
const patchesOf = (s) => s.T("drawing_spec_patches").filter((p) => p.drawing_id === s.ids.drawing);
const applyBody = (s, turn, ops, extra = {}) => ({
  drawing_id: s.ids.drawing, ops, origin: "dialogue", parent_seq: patchesOf(s).reduce((m, p) => Math.max(m, Number(p.seq)), 0),
  turn_id: turn, after_turn_id: turn, request: "Deeper pocket on H6", prompt: "from the page", selection: { sheet: 9 }, proposal: { summary: "from the page" }, ...extra,
});
/** A step's render: an iterate job, done, with its candidate's files in storage. */
function renderStep(s, patchId, { status = "done" } = {}) {
  const job = `J-${patchId}`;
  const prefix = `drawings/${s.ids.drawing}/renders/${job}/`;
  s.T("drawing_render_jobs").push({ id: job, organization_id: ORG, drawing_id: s.ids.drawing, mode: "iterate", status, spec_patch_id: patchId, replaces_revision_id: s.ids.rev,
    spec_version_id: s.ids.version, requested_at: new Date().toISOString(), claimed_at: new Date().toISOString(), steps: [],
    result: status === "done" ? { artifacts: { pdf: `${prefix}c.pdf`, pngs: [`${prefix}s1.png`], dimensions: null, entities: null }, file_name: "c.pdf" } : null });
  s.files.set(`${prefix}c.pdf`, "%PDF"); s.files.set(`${prefix}s1.png`, "png");
  const p = s.T("drawing_spec_patches").find((x) => x.id === patchId);
  Object.assign(p, { job_id: job, status: status === "done" ? "candidate" : p.status });
  return { job, prefix };
}
const filesUnder = (s, prefix) => [...s.files.keys()].filter((k) => k.startsWith(prefix));

// ---------------------------------------------------------------------------
test("Apply on the newest answered turn: the row carries the confirmed request, the stored proposal and that turn's marks; the step is noted", { skip }, async () => {
  const s = await stage();
  const th = await seedThread(s, [{ scope: "callout", ops: [DEPTH, TOL_C] }]);
  const r = await s.ok("applyDrawingSpecOps", applyBody(s, th.first, [{ op: "override_dimension", at: Sim.HOLE8_LO, kind: "depth", tol: "+0.5 -0", reason: "edited by nobody" }], { request: "  Deeper\npocket  on H6 " }));
  const row = patchesOf(s).find((p) => p.id === r.patch_id);
  assert.equal(row.prompt, "Deeper pocket on H6", "the confirmed request, folded to one line");
  assert.deepEqual(row.proposal, turnRow(s, th.first).proposal, "the stored proposal, not what the browser sent");
  assert.deepEqual(row.selection, MARKS, "that turn's marks");
  assert.equal(row.turn_id, th.first);
  assert.equal(row.origin, "dialogue");
  assert.deepEqual(r.thread, { id: th.first, step: { patch_id: row.id, seq: 1 } });
  assert.equal(turnRow(s, th.first).accepted, true);
  assert.equal(turnRow(s, th.first).thread_step_id, row.id);
  assert.equal(turnRow(s, th.first).thread_closed_at, null, "Apply leaves the thread open");
  assert.deepEqual(r.rejected, []);
});

test("Apply refuses: no request, an older turn, a stale after_turn_id, a pending turn; a failed turn after the newest answered one does not count", { skip }, async () => {
  const s = await stage();
  const th = await seedThread(s, [{ ops: [TOL_C] }, { ops: [TOL_F] }, { state: "failed" }]);
  const before = patchesOf(s).length;
  for (const request of [undefined, "", "   ", "x".repeat(201)]) {
    const r = await s.call("applyDrawingSpecOps", applyBody(s, th.turns[1], [TOL_F], { request }));
    assert.deepEqual([r.status, r.error], [400, ASK_SENTENCES.request_required], JSON.stringify(request));
  }
  const old = await s.call("applyDrawingSpecOps", applyBody(s, th.turns[0], [TOL_C]));
  assert.deepEqual([old.status, old.error], [409, ASK_SENTENCES.stale]);
  assert.equal(old.thread.id, th.first, "the 409 carries the thread to repaint");
  assert.equal(old.thread.newest.turn_id, th.turns[1]);
  const after = await s.call("applyDrawingSpecOps", applyBody(s, th.turns[1], [TOL_F], { after_turn_id: th.turns[0] }));
  assert.deepEqual([after.status, after.error], [409, ASK_SENTENCES.stale]);
  assert.equal(patchesOf(s).length, before, "nothing written");
  // The newest answered turn, a failed one after it: accepted.
  const r = await s.ok("applyDrawingSpecOps", applyBody(s, th.turns[1], [TOL_F]));
  assert.equal(patchesOf(s).find((p) => p.id === r.patch_id).turn_id, th.turns[1]);

  const p = await stage();
  const tp = await seedThread(p, [{ ops: [TOL_F] }, { state: "pending", age_s: 5 }]);
  const pend = await p.call("applyDrawingSpecOps", applyBody(p, tp.first, [TOL_F]));
  assert.deepEqual([pend.status, pend.error], [409, ASK_SENTENCES.pending]);
  assert.equal(pend.thread.turns[1].state, "pending");
  // Past 180 s the pending turn is failed, written, and the Apply goes through.
  turnRow(p, tp.turns[1]).created_at = iso(Date.now() - 181000);
  await p.ok("applyDrawingSpecOps", applyBody(p, tp.first, [TOL_F]));
  assert.equal(turnRow(p, tp.turns[1]).error, ASK_ERRORS.dead);
});

test("Apply: an operation not in the stored proposal is 400; one applySpecOps rejects writes nothing; a promotable one from a Template answer is a Promote", { skip }, async () => {
  const s = await stage();
  const th = await seedThread(s, [{ scope: "callout", ops: [DEPTH, VIEW_NOTHING] }]);
  const mutated = { ...DEPTH, at: { ...Sim.HOLE8_LO, pos: [569, 812] } };
  const bad = await s.call("applyDrawingSpecOps", applyBody(s, th.first, [DEPTH, mutated]));
  assert.deepEqual([bad.status, bad.error, bad.rejected.map((r) => [r.index, r.reason])], [400, ASK_SENTENCES.not_in_answer, [[1, ASK_SENTENCES.not_in_answer]]]);
  const twice = await s.call("applyDrawingSpecOps", applyBody(s, th.first, [DEPTH, DEPTH]));
  assert.deepEqual([twice.status, twice.rejected.map((r) => r.index)], [400, [1]], "an operation of the answer is taken once");
  const rej = await s.call("applyDrawingSpecOps", applyBody(s, th.first, [DEPTH, VIEW_NOTHING]));
  assert.deepEqual([rej.status, rej.error], [400, ASK_SENTENCES.rejected]);
  assert.match(rej.rejected[0].reason, /nothing to set/);
  assert.equal(patchesOf(s).length, 0, "no row for a rejected step");
  assert.equal(turnRow(s, th.first).accepted, null);
  assert.equal(turnRow(s, th.first).thread_closed_at, null, "the thread stays open");

  const t = await stage();
  const tt = await seedThread(t, [{ scope: "template", ops: [TOL_F, VIEW_SCALE] }]);
  const promo = await t.call("applyDrawingSpecOps", applyBody(t, tt.first, [TOL_F]));
  assert.deepEqual([promo.status, promo.error], [400, ASK_SENTENCES.is_promote]);
  // The same answer's operation that stays on the drawing is applied.
  await t.ok("applyDrawingSpecOps", applyBody(t, tt.first, [VIEW_SCALE]));
});

test("Apply after a Discard of the head (last number unchanged, live head changed) is 409 and closes the thread as moved", { skip }, async () => {
  const s = await stage();
  s.T("drawing_spec_patches").push({ id: "P1", organization_id: ORG, drawing_id: s.ids.drawing, seq: 1, parent_id: null, spec_version_id: s.ids.version,
    patch: { v: 1, base: { name: s.ids.name, version: 3 } }, patch_sha256: "x", operations: [], origin: "click", status: "proposed", turn_id: null, job_id: null, created_at: "2026-11-21T10:00:00Z" });
  const th = await seedThread(s, [{ ops: [TOL_F] }], { base: { head_id: "P1", tail_seq: 1 } });
  s.T("drawing_spec_patches")[0].status = "discarded";
  const r = await s.call("applyDrawingSpecOps", applyBody(s, th.first, [TOL_F]));
  assert.deepEqual([r.status, r.error, r.moved], [409, ASK_SENTENCES.moved, "patch changed"]);
  assert.equal(patchesOf(s).length, 1, "nothing written");
  const f = turnRow(s, th.first);
  assert.ok(f.thread_closed_at);
  assert.deepEqual([f.thread_closed_reason, f.thread_moved], ["moved", "patch changed"]);
  // A closed thread is closed for every act.
  const again = await s.call("applyDrawingSpecOps", applyBody(s, th.first, [TOL_F]));
  assert.deepEqual([again.status, again.error, again.thread_closed, again.moved], [409, ASK_SENTENCES.closed, "moved", "patch changed"]);
  const prom = await s.call("promoteDrawingSpecOps", { ...applyBody(s, th.first, [TOL_F]), note: "x" });
  assert.deepEqual([prom.status, prom.error], [409, ASK_SENTENCES.closed]);
  const disc = await s.call("discardDrawingSpecTurn", { drawing_id: s.ids.drawing, turn_id: th.first, after_turn_id: th.first });
  assert.deepEqual([disc.status, disc.error], [409, ASK_SENTENCES.closed]);
});

test("A second Apply in the thread discards the first step and its candidate and builds on the same parent; a second Apply that is rejected leaves both", { skip }, async () => {
  const s = await stage({ accepted: true });
  const th = await seedThread(s, [{ ops: [TOL_C] }, { ops: [TOL_C, VIEW_SCALE, VIEW_NOTHING] }], { base: { head_id: "P0", tail_seq: 1 } });
  // The first step comes from the first answer; a later Send answered meanwhile.
  turnRow(s, th.turns[1]).answered_at = null;
  turnRow(s, th.turns[1]).error = "AI request failed: x";
  const a1 = await s.ok("applyDrawingSpecOps", applyBody(s, th.first, [TOL_C]));
  turnRow(s, th.turns[1]).answered_at = new Date().toISOString();
  turnRow(s, th.turns[1]).error = null;
  const { prefix } = renderStep(s, a1.patch_id);
  // Rejected: the first step and its candidate are as they were.
  const rej = await s.call("applyDrawingSpecOps", applyBody(s, th.turns[1], [TOL_C, VIEW_NOTHING]));
  assert.deepEqual([rej.status, rej.error], [400, ASK_SENTENCES.rejected]);
  assert.equal(patchesOf(s).find((p) => p.id === a1.patch_id).status, "candidate");
  assert.equal(filesUnder(s, prefix).length, 2);
  // Accepted: the first step is discarded, its files go, the new one stands on P0.
  const a2 = await s.ok("applyDrawingSpecOps", applyBody(s, th.turns[1], [TOL_C, VIEW_SCALE]));
  const [p1, p2] = [a1.patch_id, a2.patch_id].map((id) => patchesOf(s).find((p) => p.id === id));
  assert.equal(p1.status, "discarded");
  assert.deepEqual(filesUnder(s, prefix), [], "the candidate's files removed");
  assert.deepEqual([p1.parent_id, p2.parent_id], ["P0", "P0"], "built on the same parent");
  assert.equal(p2.seq, 3);
  assert.deepEqual(p2.patch.tolerances, { outline: "+0 -0.3" }, "from the parent's patch, not the discarded step's");
  assert.equal(turnRow(s, th.first).thread_step_id, p2.id);
});

test("Apply while the step's render is running is 409 and discards nothing", { skip }, async () => {
  const s = await stage();
  const th = await seedThread(s, [{ ops: [TOL_C] }, { ops: [TOL_F] }]);
  turnRow(s, th.turns[1]).answered_at = null; turnRow(s, th.turns[1]).error = "x";
  const a1 = await s.ok("applyDrawingSpecOps", applyBody(s, th.first, [TOL_C]));
  turnRow(s, th.turns[1]).answered_at = new Date().toISOString(); turnRow(s, th.turns[1]).error = null;
  renderStep(s, a1.patch_id, { status: "running" });
  const r = await s.call("applyDrawingSpecOps", applyBody(s, th.turns[1], [TOL_F]));
  assert.deepEqual([r.status, r.error], [409, ASK_SENTENCES.rendering]);
  assert.equal(patchesOf(s).find((p) => p.id === a1.patch_id).status, "proposed");
  assert.equal(patchesOf(s).length, 1);
  const d = await s.call("discardDrawingSpecTurn", { drawing_id: s.ids.drawing, turn_id: th.turns[1], after_turn_id: th.turns[1] });
  assert.deepEqual([d.status, d.error], [409, ASK_SENTENCES.rendering]);
  assert.equal(turnRow(s, th.first).thread_closed_at, null);
});

test("Promote: a turn that is not Template's is 400; a refused Promote leaves the step and its candidate; one that succeeds replaces the step and closes as applied", { skip }, async () => {
  const s = await stage();
  const th = await seedThread(s, [{ scope: "drawing", ops: [TOL_C] }, { scope: "template", ops: [TOL_F, VIEW_SCALE] }]);
  const second = turnRow(s, th.turns[1]);
  const [ans, err] = [second.answered_at, second.error];
  second.answered_at = null; second.error = "x";
  const not = await s.call("promoteDrawingSpecOps", { ...applyBody(s, th.first, [TOL_C]), note: "x" });
  assert.deepEqual([not.status, not.error], [400, ASK_SENTENCES.not_template]);
  const a1 = await s.ok("applyDrawingSpecOps", applyBody(s, th.first, [TOL_C]));
  Object.assign(second, { answered_at: new Date().toISOString(), error: err });
  const { prefix } = renderStep(s, a1.patch_id);
  const unchanged = () => {
    assert.equal(patchesOf(s).find((p) => p.id === a1.patch_id).status, "candidate");
    assert.equal(filesUnder(s, prefix).length, 2);
    assert.equal(s.T("drawing_spec_versions").length, 1, "no version written");
    assert.equal(turnRow(s, th.first).thread_closed_at, null);
  };
  // Nothing promotable.
  const none = await s.call("promoteDrawingSpecOps", { ...applyBody(s, th.turns[1], [VIEW_SCALE]), note: "x" });
  assert.deepEqual([none.status], [400]);
  assert.match(none.error, /nothing to promote/);
  unchanged();
  // The gate: the template is a type's rule set now.
  const cat = s.T("drawing_render_specs")[0];
  cat.portal_owned = true;
  const gated = await s.call("promoteDrawingSpecOps", { ...applyBody(s, th.turns[1], [TOL_F]), note: "x" });
  assert.deepEqual([gated.status, gated.error, gated.page], [409, TYPE_CLOSED_REASON, "drawing_templates"]);
  unchanged();
  cat.portal_owned = false;
  // Promoted: the step is discarded with its files, the carry row stands on its parent, the thread is closed as applied.
  const pr = await s.ok("promoteDrawingSpecOps", { ...applyBody(s, th.turns[1], [TOL_F, VIEW_SCALE], { request: "Finer general tolerance" }), note: "from the page" });
  assert.equal(patchesOf(s).find((p) => p.id === a1.patch_id).status, "discarded");
  assert.deepEqual(filesUnder(s, prefix), []);
  const carry = patchesOf(s).find((p) => p.id === pr.patch_id);
  assert.deepEqual([carry.origin, carry.parent_id, carry.prompt, carry.turn_id], ["carry", null, "Finer general tolerance", th.turns[1]]);
  assert.deepEqual(carry.proposal, second.proposal);
  const v = s.T("drawing_spec_versions").find((x) => x.id === pr.version.id);
  assert.equal(v.note, "Finer general tolerance", "the note is the confirmed request");
  const f = turnRow(s, th.first);
  assert.deepEqual([f.thread_closed_reason, f.thread_step_id, !!f.thread_closed_at], ["applied", carry.id, true]);
  assert.equal(second.accepted, true);
  assert.deepEqual(pr.thread, { id: th.first, step: { patch_id: carry.id, seq: carry.seq }, closed: "applied" });
  void ans;
});

test("Discard on the card: drawing and after_turn_id required; an older turn is 409; it discards the step, declines the newest answer and closes the thread", { skip }, async () => {
  const s = await stage();
  const th = await seedThread(s, [{ ops: [TOL_C] }, { ops: [TOL_F] }]);
  const r0 = await s.call("discardDrawingSpecTurn", { turn_id: th.turns[1], after_turn_id: th.turns[1] });
  assert.deepEqual([r0.status, r0.error], [400, "drawing_id required"]);
  const r1 = await s.call("discardDrawingSpecTurn", { drawing_id: "d-other", turn_id: th.turns[1], after_turn_id: th.turns[1] });
  assert.deepEqual([r1.status, r1.error], [404, ASK_SENTENCES.not_found]);
  const r2 = await s.call("discardDrawingSpecTurn", { drawing_id: s.ids.drawing, turn_id: th.turns[1] });
  assert.deepEqual([r2.status, r2.error], [400, ASK_SENTENCES.after_required]);
  const r3 = await s.call("discardDrawingSpecTurn", { drawing_id: s.ids.drawing, turn_id: th.first, after_turn_id: th.first });
  assert.deepEqual([r3.status, r3.error], [409, ASK_SENTENCES.stale]);
  assert.equal(turnRow(s, th.first).thread_closed_at, null);
  // Apply the newest, render it, then discard the card: the step goes, an applied true stays.
  const a = await s.ok("applyDrawingSpecOps", applyBody(s, th.turns[1], [TOL_F]));
  const { prefix } = renderStep(s, a.patch_id);
  const d = await s.ok("discardDrawingSpecTurn", { drawing_id: s.ids.drawing, turn_id: th.turns[1], after_turn_id: th.turns[1] });
  assert.deepEqual([d.ok, d.discarded, d.thread_closed], [true, true, "discarded"]);
  assert.equal(patchesOf(s).find((p) => p.id === a.patch_id).status, "discarded");
  assert.deepEqual(filesUnder(s, prefix), []);
  assert.equal(turnRow(s, th.turns[1]).accepted, true, "an applied turn keeps true");
  assert.equal(turnRow(s, th.first).accepted, null, "only the newest answer is declined");
  assert.equal(turnRow(s, th.first).thread_closed_reason, "discarded");
  // Not applied: the newest answer is declined.
  const t = await stage();
  const tt = await seedThread(t, [{ ops: [TOL_F] }]);
  await t.ok("discardDrawingSpecTurn", { drawing_id: t.ids.drawing, turn_id: tt.first, after_turn_id: tt.first });
  assert.equal(turnRow(t, tt.first).accepted, false);
});

test("A legacy turn, an unknown turn and no turn take today's path: no request, no after_turn_id, no thread checks", { skip }, async () => {
  const s = await stage();
  const legacy = await seedThread(s, [{ ops: [TOL_F] }]);
  Object.assign(turnRow(s, legacy.first), { thread_closed_at: new Date().toISOString(), thread_closed_reason: "legacy" });
  const v479 = { drawing_id: s.ids.drawing, ops: [TOL_F], origin: "dialogue", parent_seq: 0, turn_id: legacy.first, prompt: "as typed on v479", selection: { sheet: 2, entities: [] }, proposal: { summary: "browser's" } };
  const r = await s.ok("applyDrawingSpecOps", v479);
  const row = patchesOf(s).find((p) => p.id === r.patch_id);
  assert.deepEqual([row.prompt, row.selection, row.proposal], ["as typed on v479", { sheet: 2, entities: [] }, { summary: "browser's" }]);
  assert.equal(r.thread, undefined);
  assert.equal(turnRow(s, legacy.first).accepted, true);
  // A second Apply on the same legacy turn: today's path has no "newest" rule.
  await s.ok("applyDrawingSpecOps", { ...v479, parent_seq: 1 });
  // The legacy Discard, turn_id alone.
  const l2 = await seedThread(s, [{ ops: [TOL_F] }], { key: `legacy:${randomUUID()}` });
  Object.assign(turnRow(s, l2.first), { thread_closed_at: new Date().toISOString(), thread_closed_reason: "legacy" });
  const d = await s.ok("discardDrawingSpecTurn", { turn_id: l2.first });
  assert.deepEqual([d.ok, d.discarded, d.thread_closed], [true, true, undefined]);
  assert.equal(turnRow(s, l2.first).accepted, false);
  const d2 = await s.ok("discardDrawingSpecTurn", { turn_id: legacy.first });
  assert.deepEqual([d2.ok, d2.discarded], [true, false], "an applied legacy turn stays accepted");
  // An unknown turn id and no turn id.
  const u = await s.ok("applyDrawingSpecOps", { ...v479, turn_id: randomUUID(), parent_seq: 2 });
  assert.equal(patchesOf(s).find((p) => p.id === u.patch_id).prompt, "as typed on v479");
  const click = await s.ok("applyDrawingSpecOps", { drawing_id: s.ids.drawing, ops: [TOL_C], parent_seq: 3 });
  const crow = patchesOf(s).find((p) => p.id === click.patch_id);
  assert.deepEqual([crow.origin, crow.turn_id, crow.prompt], ["click", null, null]);
  const ud = await s.ok("discardDrawingSpecTurn", { turn_id: randomUUID() });
  assert.deepEqual([ud.ok, ud.discarded], [true, false]);
  // The v479 Promote with a legacy turn.
  const t = await stage();
  const lt = await seedThread(t, [{ scope: "template", ops: [TOL_F] }]);
  Object.assign(turnRow(t, lt.first), { thread_closed_at: new Date().toISOString(), thread_closed_reason: "legacy" });
  const p = await t.ok("promoteDrawingSpecOps", { drawing_id: t.ids.drawing, ops: [TOL_F], parent_seq: 0, turn_id: lt.first, note: "v479 note", prompt: "v479 prompt" });
  assert.equal(patchesOf(t).find((x) => x.id === p.patch_id).prompt, "v479 prompt");
  assert.equal(p.thread, undefined);
});

test("getDrawingSpecTurnState: pending, answered, failed and failed by age; 400 and 404; nothing written", { skip }, async () => {
  const s = await stage();
  const th = await seedThread(s, [{ ops: [TOL_F] }, { state: "failed" }, { state: "pending", age_s: 3 }]);
  const old = (await seedThread(s, [{ state: "pending", age_s: 200 }], { key: `drawing:${s.ids.drawing}-x` })).first;
  const snap = JSON.stringify([...s.tables]);
  const st = async (turn_id, drawing_id = s.ids.drawing) => (await s.call("getDrawingSpecTurnState", { drawing_id, turn_id }));
  assert.deepEqual(await st(th.first), { turn_id: th.first, state: "answered", status: 200 });
  assert.deepEqual(await st(th.turns[1]), { turn_id: th.turns[1], state: "failed", status: 200 });
  assert.deepEqual(await st(th.turns[2]), { turn_id: th.turns[2], state: "pending", status: 200 });
  assert.deepEqual(await st(old, `${s.ids.drawing}-x`), { turn_id: old, state: "failed", status: 200 }, "failed by age");
  assert.deepEqual([(await st(old)).status, (await st(old)).error], [404, ASK_SENTENCES.not_found], "another drawing's turn");
  assert.equal((await st(randomUUID())).status, 404);
  assert.equal((await s.call("getDrawingSpecTurnState", { drawing_id: s.ids.drawing })).status, 400);
  assert.equal(JSON.stringify([...s.tables]), snap, "nothing written");
  assert.equal((await callApi("getDrawingSpecTurnState", { drawing_id: s.ids.drawing, turn_id: th.first })).status, 200);
});

test("Keep closes the thread as kept; the rail's Discard leaves it open and the thread applies again", { skip }, async () => {
  const s = await stage();
  const th = await seedThread(s, [{ ops: [TOL_C] }]);
  const a1 = await s.ok("applyDrawingSpecOps", applyBody(s, th.first, [TOL_C]));
  const { job, prefix } = renderStep(s, a1.patch_id);
  await s.ok("discardDrawingIteration", { job_id: job });
  assert.equal(turnRow(s, th.first).thread_closed_at, null, "the rail's Discard leaves the thread open");
  assert.deepEqual(filesUnder(s, prefix), []);
  const spec = await s.ok("getDrawingSpec", { drawing_id: s.ids.drawing });
  assert.equal(spec.thread?.id, th.first, "the thread is still painted");
  assert.equal(spec.thread.step, null, "and has no step");
  // The thread applies again: the discarded step at the tail is its own.
  const a2 = await s.ok("applyDrawingSpecOps", applyBody(s, th.first, [TOL_C]));
  const r2 = renderStep(s, a2.patch_id);
  const kept = await s.call("acceptDrawingIteration", { job_id: r2.job });
  assert.equal(kept.status, 200, kept.error);
  const f = turnRow(s, th.first);
  assert.deepEqual([f.thread_closed_reason, f.thread_step_id, !!f.thread_closed_at], ["kept", a2.patch_id, true]);
  const after = await s.ok("getDrawingSpec", { drawing_id: s.ids.drawing });
  assert.equal(after.thread, null);
  assert.deepEqual([after.thread_last.id, after.thread_last.closed, after.thread_last.step_seq, after.threads_closed], [th.first, "kept", 2, 1]);
});

test("getDrawingSpec: the open thread, a moved thread reported closed with nothing written, the last closed one, the count; legacy threads left out", { skip }, async () => {
  const s = await stage();
  const legacy = await seedThread(s, [{ ops: [TOL_F] }]);
  Object.assign(turnRow(s, legacy.first), { thread_closed_at: new Date().toISOString(), thread_closed_reason: "legacy" });
  const empty = await s.ok("getDrawingSpec", { drawing_id: s.ids.drawing });
  assert.deepEqual([empty.thread, empty.thread_last, empty.threads_closed], [null, null, 0], "a legacy thread is no conversation");
  assert.deepEqual(empty.template_scope, { open: true, code: null, reason: null });
  const done = await seedThread(s, [{ ops: [TOL_C], prompt: "first conversation, a long opening line that goes on for more than eighty characters in all" }]);
  Object.assign(turnRow(s, done.first), { thread_closed_at: "2026-11-29T08:00:00Z", thread_closed_reason: "discarded" });
  const th = await seedThread(s, [{ scope: "callout", ops: [DEPTH] }, { state: "pending", age_s: 2 }]);
  const spec = await s.ok("getDrawingSpec", { drawing_id: s.ids.drawing });
  assert.equal(spec.thread.id, th.first);
  assert.deepEqual(spec.thread.turns.map((t) => t.state), ["answered", "pending"]);
  assert.equal(spec.thread.newest.scope, "callout");
  assert.equal(spec.thread.sends_left, 22);
  assert.deepEqual([spec.thread_last.id, spec.thread_last.closed, spec.thread_last.closed_at, spec.threads_closed], [done.first, "discarded", "2026-11-29T08:00:00Z", 1]);
  // The issue released under the open thread: reported closed, nothing written.
  s.T("drawing_revisions")[0].status = "released";
  const snap = JSON.stringify([...s.tables]);
  const moved = await s.ok("getDrawingSpec", { drawing_id: s.ids.drawing });
  assert.equal(moved.thread, null);
  assert.deepEqual([moved.thread_last.id, moved.thread_last.closed, moved.thread_last.moved, moved.thread_last.closed_at, moved.threads_closed], [th.first, "moved", "issue released", null, 2]);
  const list = await s.ok("listDrawingSpecThreads", { drawing_id: s.ids.drawing });
  assert.deepEqual(list.threads.map((t) => [t.id, t.closed]), [[th.first, "moved"], [done.first, "discarded"]], "newest first, legacy left out");
  assert.equal(list.threads[1].first_words.length, 80);
  assert.deepEqual(list.threads[0].turns.map((t) => t.seq), [1, 2]);
  assert.equal(JSON.stringify([...s.tables]), snap, "the reads wrote nothing");
  assert.equal((await s.call("listDrawingSpecThreads", {})).status, 400);
  assert.equal((await s.call("getDrawingSpecTurnState", { drawing_id: s.ids.drawing, turn_id: th.turns[1] })).state, "pending");
});

// ---- with portal-ai's handler storing the turns -------------------------------
const ctxOf = (db) => ({ role: "rushroom", tdb: Sim.tdbOf(db, ORG), db, apiKey: "k", model: "claude-opus-4-8", docBucket: "documents",
  meterAi: async () => {}, session: { uid: "u1" }, waitUntil: () => {} });
const send = async (s, body) => {
  const res = await H.proposeDrawingSpecOps({ drawing_id: s.ids.drawing, prompt: "deeper pocket on H6", scope: "callout", threaded: true, selection: MARKS, parent_seq: 0, ...body }, ctxOf(s.db));
  return { status: res.status, body: await res.json() };
};

test("the handler and portal-api give the same gate answer on one fixture", { skip }, async () => {
  H = H || await Sim.loadAskHandlers();
  const answer = { reply: "General tolerance to f.", summary: "General ISO 2768-f", operations: [Sim.modelOp("set_tolerance", { kind: "general", tol: "ISO 2768-f" })], refusals: [], questions: [] };
  const cases = [
    ["tpl", null, { open: true, code: null, reason: null }],
    ["base", null, { open: false, code: "base", reason: BASE_CLOSED_REASON }],
    ["part", null, { open: false, code: "per_part", reason: "side_panel_left is a per-part spec, not a template; migrate the drawing to flat_panel first" }],
    ["tpl", (s) => { s.T("drawing_spec_versions")[0].base_version_id = s.ids.base; }, { open: false, code: "type", reason: TYPE_CLOSED_REASON }],
  ];
  for (const [spec, tweak, want] of cases) {
    const s = await stage({ spec });
    if (tweak) tweak(s);
    const got = (await s.ok("getDrawingSpec", { drawing_id: s.ids.drawing })).template_scope;
    assert.deepEqual(got, want, spec);
    const m = Sim.installModel([{ answer }]);
    try {
      const r = await send(s, { scope: "template", selection: { sheet: 1, entities: [] } });
      if (want.open) assert.equal(r.status, 200, JSON.stringify(r.body));
      else assert.deepEqual([r.status, r.body.error], [400, want.reason], spec);
    } finally { m.restore(); }
  }
});

test("end to end: a Send stored by the handler, Apply of part of it, the next Send told what the step took and left, a second Apply, Discard", { skip }, async () => {
  H = H || await Sim.loadAskHandlers();
  const s = await stage();
  const first = { reply: "Deeper pocket at H6, and the outline tighter.", summary: "Deeper H6, tighter outline",
    operations: [Sim.modelOp("override_dimension", { at: Sim.HOLE8_LO, kind: "depth", tol: "+0.5 -0" }, "deeper pocket"), Sim.modelOp("set_tolerance", { kind: "outline", tol: "+0 -0.3" }, "tighter")], refusals: [], questions: [] };
  const second = { reply: "Both pockets deeper.", summary: "Deeper H6 and H9",
    operations: [Sim.modelOp("override_dimension", { at: Sim.HOLE8_LO, kind: "depth", tol: "+0.5 -0" }, "deeper pocket"), Sim.modelOp("override_dimension", { at: Sim.HOLE8_HI, kind: "depth", tol: "+0.5 -0" }, "deeper pocket")], refusals: [], questions: [] };
  const m = Sim.installModel([{ answer: first }, { answer: second }]);
  try {
    const a = await send(s, {});
    assert.equal(a.status, 200, JSON.stringify(a.body));
    const ops = a.body.proposal.operations;
    // The page strips its fields and sends only the ticked op.
    const ticked = (({ level, above_scope, promotable, stays_on_drawing, change, targets, ...rest }) => rest)(ops[0]);
    const ap = await s.ok("applyDrawingSpecOps", applyBody(s, a.body.turn_id, [ticked], { request: "Deeper pocket on H6" }));
    const spec = await s.ok("getDrawingSpec", { drawing_id: s.ids.drawing });
    assert.equal(spec.thread.id, a.body.thread.id);
    assert.deepEqual(spec.thread.newest.applied, { seq: ap.seq, taken: [0], left: [1] }, "the repaint shows the left-out operation unticked");
    assert.equal(spec.thread.request, "Deeper pocket on H6");
    // The next Send names the newest answer; its message says what the step took and left.
    const b = await send(s, { thread_id: a.body.thread.id, after_turn_id: a.body.turn_id, prompt: "and H9 too", selection: { sheet: 2, entities: [Sim.mark(Sim.DIMS[1]), Sim.mark(Sim.DIMS[3])], region_model: null }, parent_seq: ap.seq });
    assert.equal(b.status, 200, JSON.stringify(b.body));
    const lastUser = m.requests[1].messages.at(-1).content.map((c) => c.text).join("\n");
    assert.match(lastUser, new RegExp(`step #${ap.seq}`));
    assert.match(lastUser, /left out/);
    // Apply the second answer: the first step is replaced.
    const strip = (o) => (({ level, above_scope, promotable, stays_on_drawing, change, targets, ...rest }) => rest)(o);
    const ap2 = await s.ok("applyDrawingSpecOps", applyBody(s, b.body.turn_id, b.body.proposal.operations.map(strip), { request: "Deeper H6 and H9" }));
    assert.equal(patchesOf(s).find((p) => p.id === ap.patch_id).status, "discarded");
    assert.equal(patchesOf(s).find((p) => p.id === ap2.patch_id).parent_id, null);
    // An Apply naming the first answer now is stale.
    const stale = await s.call("applyDrawingSpecOps", applyBody(s, a.body.turn_id, [ticked]));
    assert.deepEqual([stale.status, stale.error], [409, ASK_SENTENCES.stale]);
    // Discard on the card closes it; the next read shows it as the last thread.
    await s.ok("discardDrawingSpecTurn", { drawing_id: s.ids.drawing, turn_id: b.body.turn_id, after_turn_id: b.body.turn_id });
    const end = await s.ok("getDrawingSpec", { drawing_id: s.ids.drawing });
    assert.deepEqual([end.thread, end.thread_last.closed, end.thread_last.request, end.threads_closed], [null, "discarded", "Deeper H6 and H9", 1]);
    // A new Send opens a new thread.
    const c = await send(s, { parent_seq: ap2.seq });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.notEqual(c.body.thread.id, a.body.thread.id);
  } finally { m.restore(); }
});

test("static: the new actions sit after getDrawingRenderArtifacts, are not heavy, and liveHead( is still called twice", () => {
  const src = readFileSync(new URL("../supabase/functions/portal-api/index.ts", import.meta.url), "utf8");
  const art = src.indexOf('if (action === "getDrawingRenderArtifacts") {');
  const banner = src.indexOf("// Drawing Templates phase 1 (docs/DRAWING_TEMPLATES.md §4, §6, §10.2).");
  for (const a of ["getDrawingSpecTurnState", "listDrawingSpecThreads"]) {
    const at = src.indexOf(`if (action === "${a}") {`);
    assert.ok(at > art && at < banner, `${a} is placed after getDrawingRenderArtifacts`);
  }
  assert.equal((src.match(/\bliveHead\(/g) || []).length, 2);
  assert.match(src, /import \{[^}]*\bcompareBase\b[^}]*\} from "\.\.\/_shared\/ask-thread-core\.mjs";/s);
  const heavy = readFileSync(new URL("../assets/api.js", import.meta.url), "utf8");
  assert.ok(!/HEAVY_ROUTES[^\n]*(getDrawingSpecTurnState|listDrawingSpecThreads)/.test(heavy));
  // The legacy rule: the thread path is taken only for a turn whose thread is not legacy.
  assert.match(src, /if \(first\.thread_closed_reason === "legacy"\) return null;/);
});

// ---- review fixes (2026-11-29) --------------------------------------------------
test("a Discard that lands while a Send reads the dimension list: the Send is 409 closed, its turn failed and uncounted, no model call", { skip }, async () => {
  H = H || await Sim.loadAskHandlers();
  const s = await stage();
  const one = { reply: "Deeper.", summary: "Deeper H6", operations: [Sim.modelOp("override_dimension", { at: Sim.HOLE8_LO, kind: "depth", tol: "+0.5 -0" }, "deeper")], refusals: [], questions: [] };
  const m = Sim.installModel([{ answer: one }, { answer: one }]);
  try {
    const a = await send(s, {});
    assert.equal(a.status, 200, JSON.stringify(a.body));
    // The other tab's Discard runs while this Send downloads the dimension file: after its checks, before its insert.
    let discarded = null;
    const db = { ...s.db, from: (t) => s.db.from(t), rpc: (...x) => s.db.rpc(...x), storage: { from: (b) => ({ download: async (p) => {
      if (!discarded) discarded = await s.call("discardDrawingSpecTurn", { drawing_id: s.ids.drawing, turn_id: a.body.turn_id, after_turn_id: a.body.turn_id });
      return s.db.storage.from(b).download(p);
    } }) } };
    const res = await H.proposeDrawingSpecOps({ drawing_id: s.ids.drawing, prompt: "and the outline", scope: "callout", threaded: true, selection: MARKS, parent_seq: 0,
      thread_id: a.body.thread.id, after_turn_id: a.body.turn_id }, ctxOf(db));
    const b = await res.json();
    assert.equal(discarded.status, 200, JSON.stringify(discarded));
    assert.deepEqual([res.status, b.error, b.thread_closed], [409, ASK_SENTENCES.closed, "discarded"]);
    assert.equal(m.calls, 1, "the model is not called for a closed thread");
    const seq2 = s.T("drawing_spec_turns").find((t) => t.thread_id === a.body.thread.id && t.thread_seq === 2);
    assert.deepEqual([seq2.error, seq2.answered_at ?? null, seq2.input_tokens ?? null], [ASK_SENTENCES.closed, null, null], "recorded as failed, not counted");
    assert.equal((await s.call("getDrawingSpecTurnState", { drawing_id: s.ids.drawing, turn_id: seq2.id })).state, "failed");
  } finally { m.restore(); }
});

test("a thread closed while the model writes: the answer says closed, as stored", { skip }, async () => {
  H = H || await Sim.loadAskHandlers();
  const s = await stage();
  const one = { reply: "Deeper.", summary: "Deeper H6", operations: [Sim.modelOp("override_dimension", { at: Sim.HOLE8_LO, kind: "depth", tol: "+0.5 -0" }, "deeper")], refusals: [], questions: [] };
  let firstId = null;
  const m = Sim.installModel([{ answer: one }, { answer: one, before: () => {
    Object.assign(turnRow(s, firstId), { thread_closed_at: new Date().toISOString(), thread_closed_reason: "discarded", thread_moved: null });
  } }]);
  try {
    const a = await send(s, {});
    firstId = a.body.thread.id;
    const b = await send(s, { thread_id: firstId, after_turn_id: a.body.turn_id, prompt: "and the outline" });
    assert.equal(b.status, 200, JSON.stringify(b.body));
    assert.deepEqual([b.body.thread.closed, b.body.thread.moved], ["discarded", null]);
  } finally { m.restore(); }
});

test("a thread whose 24 Sends all failed with nothing answered: the Send in it closes it as discarded, a Send without it opens a new thread", { skip }, async () => {
  H = H || await Sim.loadAskHandlers();
  const one = { reply: "Deeper.", summary: "Deeper H6", operations: [Sim.modelOp("override_dimension", { at: Sim.HOLE8_LO, kind: "depth", tol: "+0.5 -0" }, "deeper")], refusals: [], questions: [] };
  const spent = async () => {
    const s = await stage();
    const th = await seedThread(s, Array.from({ length: 24 }, () => ({ state: "failed", age_s: 60 })));
    for (const id of [th.first, ...th.turns.slice(1)]) Object.assign(turnRow(s, id), { error: ASK_ERRORS.refusal, input_tokens: 900 });
    const spec = await s.ok("getDrawingSpec", { drawing_id: s.ids.drawing });
    assert.deepEqual([spec.thread.id, spec.thread.newest, spec.thread.sends_left], [th.first, null, 0]);
    return { s, th };
  };
  const m = Sim.installModel([{ answer: one }]);
  try {
    // In the thread: 409 closed, the thread closed as discarded, the model not called.
    const A = await spent();
    const a = await send(A.s, { thread_id: A.th.first, after_turn_id: null, scope: "drawing", selection: null });
    assert.deepEqual([a.status, a.body.error, a.body.thread_closed], [409, ASK_SENTENCES.closed, "discarded"]);
    assert.equal(turnRow(A.s, A.th.first).thread_closed_reason, "discarded");
    assert.equal(m.calls, 0);
    const next = await send(A.s, { thread_id: null, after_turn_id: null, scope: "drawing", selection: null });
    assert.equal(next.status, 200, JSON.stringify(next.body));
    assert.notEqual(next.body.thread.id, A.th.first);
    // Without the thread: no open_elsewhere; the spent thread is closed and the new one starts.
    const B = await spent();
    const b = await send(B.s, { thread_id: null, after_turn_id: null, scope: "drawing", selection: null });
    assert.equal(b.status, 200, JSON.stringify(b.body));
    assert.equal(turnRow(B.s, B.th.first).thread_closed_reason, "discarded");
    // A thread with Sends left is still the other tab's.
    const C = await stage();
    await seedThread(C, [{ state: "failed", age_s: 60 }]);
    const c = await send(C, { thread_id: null, after_turn_id: null, scope: "drawing", selection: null });
    assert.deepEqual([c.status, c.body.error], [409, ASK_SENTENCES.open_elsewhere]);
  } finally { m.restore(); }
});

test("after a Promote the thread's record shows the promoted operations as taken; History carries a dialogue step's request", { skip }, async () => {
  const s = await stage();
  const th = await seedThread(s, [{ scope: "template", ops: [TOL_F, VIEW_SCALE] }]);
  const pr = await s.ok("promoteDrawingSpecOps", { ...applyBody(s, th.first, [TOL_F, VIEW_SCALE], { request: "Finer general tolerance" }), note: "x" });
  const carry = patchesOf(s).find((p) => p.id === pr.patch_id);
  assert.ok(carry.operations.some((o) => o.promoted_to), "the carry row marks what it promoted");
  const list = await s.ok("listDrawingSpecThreads", { drawing_id: s.ids.drawing });
  assert.deepEqual(list.threads[0].newest.applied, { seq: Number(carry.seq), taken: [0, 1], left: [] });
  const s2 = await stage();
  const th2 = await seedThread(s2, [{ scope: "callout", ops: [DEPTH] }]);
  const ap = await s2.ok("applyDrawingSpecOps", applyBody(s2, th2.first, [DEPTH], { request: "Deeper pocket on H6" }));
  const spec = await s2.ok("getDrawingSpec", { drawing_id: s2.ids.drawing });
  const h = spec.history.find((x) => x.patch_id === ap.patch_id);
  assert.deepEqual([h.origin, h.prompt, h.turn_id], ["dialogue", "Deeper pocket on H6", th2.first]);
});
