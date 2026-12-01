// The Ask thread, the pure part (docs/ASK_THREAD.md §3, §5.2, §5.6).
//
// A thread is the Sends on one drawing that belong together; a turn is one Send
// and its answer (one row of drawing_spec_turns). Everything here is pure and
// importable by node: portal-ai's handler, portal-api's Apply, Promote and
// Discard, and the tests read the same rules. No I/O, no Deno, no fetch.
//
// It imports only from drawing-spec-core.mjs, which is not edited for this:
// the page loads that file.
import {
  SPEC_VOCAB, OPS, validateOp, touchedEntities, atEquals, canonicalJson,
  OPEN_PATCH_STATUSES, renderFacts, HONESTY_WORDS,
} from "./drawing-spec-core.mjs";

// ---------------------------------------------------------------------------
// Constants (§3.7)
// ---------------------------------------------------------------------------
export const ASK_LIMITS = Object.freeze({
  sends: 24, request_chars: 400000, prompt_chars: 2000, marks: 200, rows: 400,
  ops: 60, reply_chars: 600, request_line: 200, call_ms: 120000, pending_ms: 180000,
  max_tokens: 16000, reply_event_ms: 100,
});
/** Fields the server adds to an op for the page; never part of the patch, never sent back to the model. */
export const PAGE_ONLY_OP_FIELDS = Object.freeze(["level", "above_scope", "promotable", "stays_on_drawing", "change"]);
/** Why a thread closed. "added" (0079): a sandbox thread's rule was put in the sandbox by Add (ASK_THREAD §7). */
export const THREAD_CLOSED_REASONS = Object.freeze(["kept", "applied", "discarded", "moved", "legacy", "added"]);
export const TURN_FIELDS = "id, drawing_id, drawing_revision_id, prompt, selection, proposal, scope, accepted, "
  + "created_by, created_at, model, input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens, "
  + "thread_id, thread_seq, thread_key, sent, reply, answered_at, error, thread_base, thread_step_id, "
  + "thread_closed_at, thread_closed_reason, thread_moved, change_id"; // thread_context is deliberately absent: select it alone where needed
/** The texts stored in turn.error. */
export const ASK_ERRORS = Object.freeze({
  timeout: "no answer in time", dead: "no answer", refusal: "The model declined this request",
  max_tokens: "The answer was cut off at the token ceiling; ask for a smaller change",
  unreadable: "The AI reply could not be read; ask again",
  call: "AI request failed", // stored as `AI request failed: <message>`
});
/** The 4xx sentences (§5). */
export const ASK_SENTENCES = Object.freeze({
  scope_required: "scope required: callout, drawing or template",
  callout_needs_mark: "This callout needs a marked dimension; mark one on the sheet or choose This drawing",
  not_found: "Conversation not found",
  closed: "The conversation is closed",
  open_elsewhere: "This drawing has an open conversation",
  pending: "An answer is still being written",
  stale: "The conversation has a newer answer; reload",
  moved: "The drawing changed; the conversation is closed",
  full_sends: "This conversation has reached 24 Sends; apply or discard it",
  full_size: "This conversation is too long to send again; apply or discard it",
  dims_unread: "The dimension list could not be read; try again",
  request_required: "request required: one line of at most 200 characters",
  after_required: "after_turn_id required",
  not_in_answer: "An operation sent is not in the answer it names",
  is_promote: "This answer was given under Template; promote it",
  not_template: "This answer was not given under Template; apply it",
  rendering: "The step is rendering; wait for the render or cancel it",
  rejected: "Some operations could not be applied; nothing was written",
  step_moved: "The step changed under this request; reload the drawing",
  no_match: "the address matches no row of this issue",
  // Step 11a: a view, a sheet or a hole class the last render does not have (addressCheck).
  no_view: "view {id} is not on this drawing; its views are {ids}",
  no_sheet: "sheet {n} is not on this drawing; it has {count}",
  no_hole: "no Ø{D} hole{along} on this part",
  too_many_ops: "split the request",
});
/** Which of the six facts moved, in the chip's words (§3.3). */
export const MOVED_WORDS = Object.freeze({
  revision: "new issue", status: "issue released", render: "candidate kept",
  head: "patch changed", tail: "patch changed", version: "template changed",
});

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const near = (a, b) => isNum(a) && isNum(b) && Math.abs(a - b) < 0.01;
const seqOf = (t) => Number(t && t.thread_seq) || 0;

// ---------------------------------------------------------------------------
// Threads, turns and the base (§3.2, §3.3, §3.6)
// ---------------------------------------------------------------------------
export const threadKey = (drawingId) => `drawing:${drawingId}`;

/** "answered" | "failed" | "pending". A pending turn older than pending_ms reads as failed. */
export function turnState(turn, nowMs, pendingMs = ASK_LIMITS.pending_ms) {
  if (!turn) return "failed";
  if (turn.error) return "failed";
  if (turn.answered_at) return "answered";
  const made = Date.parse(turn.created_at);
  if (Number.isFinite(made) && Number.isFinite(nowMs) && nowMs - made > pendingMs) return "failed";
  return "pending";
}
/** Ids of the pending turns older than pending_ms (no answer, no error recorded yet). */
export function deadTurnIds(turns, nowMs, pendingMs = ASK_LIMITS.pending_ms) {
  return (Array.isArray(turns) ? turns : [])
    .filter((t) => t && !t.error && !t.answered_at && turnState(t, nowMs, pendingMs) === "failed")
    .map((t) => t.id);
}
const bySeq = (turns) => [...(Array.isArray(turns) ? turns : [])].filter(Boolean).sort((a, b) => seqOf(a) - seqOf(b));
/** Answered turns in thread_seq order. */
export function answeredTurns(turns, nowMs, pendingMs = ASK_LIMITS.pending_ms) {
  return bySeq(turns).filter((t) => turnState(t, nowMs, pendingMs) === "answered");
}
export function newestAnswered(turns, nowMs, pendingMs = ASK_LIMITS.pending_ms) {
  const a = answeredTurns(turns, nowMs, pendingMs);
  return a.length ? a[a.length - 1] : null;
}
export function pendingTurn(turns, nowMs, pendingMs = ASK_LIMITS.pending_ms) {
  return bySeq(turns).find((t) => turnState(t, nowMs, pendingMs) === "pending") || null;
}
/** Turns that reached the model (answered, or input_tokens written by a failure after message_start), plus pending ones. */
export function sendsUsed(turns) {
  return (Array.isArray(turns) ? turns : []).filter((t) => t && (
    t.answered_at != null || t.input_tokens != null || (!t.error && t.answered_at == null)
  )).length;
}

/** A thread with nothing pending, nothing answered and no Send left: no card can end it,
 *  so the next Send closes it as discarded. */
export function threadSpent(turns, nowMs, pendingMs = ASK_LIMITS.pending_ms, sends = ASK_LIMITS.sends) {
  return !pendingTurn(turns, nowMs, pendingMs) && !newestAnswered(turns, nowMs, pendingMs) && sendsUsed(turns) >= sends;
}

/** The six facts (§3.3). */
export function baseFacts({ currentRevisionId, revision, head, tail, versionId } = {}) {
  return {
    revision_id: currentRevisionId ?? revision?.id ?? null,
    revision_status: revision ? (revision.status || "draft") : null,
    render_job_id: revision?.render_job_id ?? null,
    head_id: head?.id ?? null,
    tail_seq: tail ? Number(tail.seq) : 0,
    version_id: versionId ?? null,
  };
}

/** Has the state moved? own = { turnIds, headTurnId, tailTurnId, kept }.
 *  → { moved: false } | { moved: true, fact, words, reason: "kept" | "moved" } */
export function compareBase(base, now, own = {}) {
  if (!isObj(base) || !isObj(now)) return { moved: false };
  const ids = new Set((Array.isArray(own.turnIds) ? own.turnIds : []).filter((x) => x != null).map(String));
  const mine = (turnId) => turnId != null && ids.has(String(turnId));
  const same = (a, b) => (a ?? null) === (b ?? null);
  const out = (fact, reason = "moved") => ({ moved: true, fact, words: MOVED_WORDS[fact], reason });
  if (!same(base.revision_id, now.revision_id)) return out("revision");
  if (!same(base.revision_status, now.revision_status)) return out("status");
  if (!same(base.render_job_id, now.render_job_id)) return out("render", own.kept ? "kept" : "moved");
  if (!same(base.version_id, now.version_id)) return out("version");
  if (!same(base.head_id, now.head_id) && !mine(own.headTurnId)) return out("head");
  if (Number(base.tail_seq ?? 0) !== Number(now.tail_seq ?? 0) && !mine(own.tailTurnId)) return out("tail");
  return { moved: false };
}

// ---------------------------------------------------------------------------
// A sandbox's thread (DRAWING_TEMPLATES phase 7, ASK_THREAD §7): keyed by the
// change, with five facts of its own beside the drawing's six.
// ---------------------------------------------------------------------------
/** The thread key of a sandbox (drawing_template_changes.id). */
export const changeThreadKey = (changeId) => `change:${changeId}`;
/** Which sandbox fact moved, in the chip's words. */
export const SANDBOX_MOVED_WORDS = Object.freeze({
  rev: "sandbox changed", state: "sandbox put forward", type_version: "type changed",
  base_version: "Base changed", reference: "reference changed",
});
/** The five facts of a sandbox thread: the sandbox's rev (its 409 guard) and state, the type's current
 *  version, the Base's current version and the reference STEP's sha. */
export function sandboxFacts({ sandbox, typeVersionId, baseVersionId, referenceSha } = {}) {
  return {
    rev: sandbox && sandbox.rev != null ? Number(sandbox.rev) : null,
    state: sandbox?.state ?? null,
    type_version_id: typeVersionId ?? null,
    base_version_id: baseVersionId ?? null,
    reference_sha: referenceSha ? String(referenceSha).toLowerCase() : null,
  };
}
/** Has the sandbox moved under its thread? → { moved: false } | { moved: true, fact, words, reason: "moved" }.
 *  Every fact counts: Add closes its thread as "added" before the rev it moves is ever compared. */
export function compareSandboxBase(base, now) {
  if (!isObj(base) || !isObj(now)) return { moved: false };
  const same = (a, b) => (a ?? null) === (b ?? null);
  const out = (fact) => ({ moved: true, fact, words: SANDBOX_MOVED_WORDS[fact], reason: "moved" });
  if (!same(base.state, now.state)) return out("state");
  if (Number(base.rev ?? NaN) !== Number(now.rev ?? NaN)) return out("rev");
  if (!same(base.type_version_id, now.type_version_id)) return out("type_version");
  if (!same(base.base_version_id, now.base_version_id)) return out("base_version");
  if (!same(base.reference_sha, now.reference_sha)) return out("reference");
  return { moved: false };
}

/** The thread's step: an open patch row whose turn_id is a turn of this thread;
 *  first.thread_step_id wins when it is among them, otherwise the highest seq. */
export function threadStep(first, turns, patches) {
  const ids = new Set((Array.isArray(turns) ? turns : []).filter(Boolean).map((t) => String(t.id)));
  if (first?.id) ids.add(String(first.id));
  const open = (Array.isArray(patches) ? patches : []).filter((p) => p && p.turn_id != null
    && ids.has(String(p.turn_id)) && OPEN_PATCH_STATUSES.includes(p.status));
  if (!open.length) return null;
  const named = first?.thread_step_id ? open.find((p) => p.id === first.thread_step_id) : null;
  if (named) return named;
  return open.reduce((best, p) => (Number(p.seq) > Number(best.seq) ? p : best));
}

// ---------------------------------------------------------------------------
// Operations: identity, subset, difference, address (§3.5)
// ---------------------------------------------------------------------------
/** An op as the patch sees it: validateOp's output minus the page's fields, minus targets. */
export function stripPageFields(op) {
  if (!isObj(op)) return op;
  const s = {};
  for (const [k, v] of Object.entries(op)) {
    // promoted_to: the mark a Promote's carry row puts on an op it sent to the template.
    if (PAGE_ONLY_OP_FIELDS.includes(k) || k === "targets" || k === "dropped" || k === "promoted_to") continue;
    s[k] = v;
  }
  const v = validateOp({ ...s, reason: typeof s.reason === "string" ? s.reason.slice(0, 160) : "" });
  if (v.ok) return typeof s.reason === "string" ? v.ok : (() => { const o = { ...v.ok }; delete o.reason; return o; })();
  return s;
}
const identity = (op) => {
  const s = stripPageFields(op);
  if (!isObj(s)) return canonicalJson(s ?? null);
  const o = { ...s };
  delete o.reason;
  return canonicalJson(o);
};
/** The same proposal op, ignoring reason (and the page's fields and targets). */
export function sameOp(a, b) {
  return identity(a) === identity(b);
}
/** Every sent op is a distinct op of the proposal → { ok: true, positions } | { ok: false, bad } (indices into sent). */
export function opsSubset(sent, proposalOps) {
  const pool = (Array.isArray(proposalOps) ? proposalOps : []).map(identity);
  const used = new Set();
  const positions = [], bad = [];
  (Array.isArray(sent) ? sent : []).forEach((op, i) => {
    const id = identity(op);
    const j = pool.findIndex((p, k) => !used.has(k) && p === id);
    if (j < 0) bad.push(i); else { used.add(j); positions.push(j); }
  });
  return bad.length ? { ok: false, bad } : { ok: true, positions };
}
/** Which positions of proposalOps the step's operations took and left. */
export function takenPositions(proposalOps, stepOps) {
  const pool = (Array.isArray(stepOps) ? stepOps : []).map(identity);
  const used = new Set();
  const taken = [], left = [];
  (Array.isArray(proposalOps) ? proposalOps : []).forEach((op, i) => {
    const id = identity(op);
    const j = pool.findIndex((p, k) => !used.has(k) && p === id);
    if (j < 0) left.push(i); else { used.add(j); taken.push(i); }
  });
  return { taken, left };
}

/** The key of §3.5 per operation: the arg names that say what the op is about, or "all". */
export const OP_KEY_FIELDS = Object.freeze({
  override_dimension: ["kind", "at"], remove_override: ["kind", "at"],
  set_tolerance: ["kind"], remove_tolerance: ["kind"],
  set_hole_rule: ["D", "axis", "only_at"], remove_hole_rule: ["D", "axis", "only_at"],
  set_datum: ["axis"],
  name_edge: ["edge"], set_edge_band: ["edge"],
  add_pair: ["D", "cc"], remove_pair: ["D", "cc"],
  add_ctq: ["label"], remove_ctq: ["label"],
  set_view: ["id"], remove_view: ["id"],
  set_sheet: ["sheet"], remove_sheet: ["sheet"],
  set_inside_face: [], set_from_top_rule: [], set_sheet_plan: [],
  add_view: "all", add_sheet: "all",
});
const round2 = (v) => {
  if (isNum(v)) return Math.round(v * 100) / 100;
  if (Array.isArray(v)) return v.map(round2);
  if (isObj(v)) { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = round2(x); return o; }
  return v;
};
const sortPositions = (pts) => [...pts].sort((a, b) => (Number(a?.[0]) - Number(b?.[0])) || (Number(a?.[1]) - Number(b?.[1])));
/** canonical key of one op: its name and the fields of OP_KEY_FIELDS, numbers to 2 decimals, only_at sorted. */
export function opKey(op) {
  const s = stripPageFields(op);
  if (!isObj(s)) return canonicalJson(["?", s ?? null]);
  const name = String(s.op ?? "");
  const fields = OP_KEY_FIELDS[name];
  const picked = {};
  const keys = fields === "all" ? Object.keys(s).filter((k) => k !== "op" && k !== "reason") : (Array.isArray(fields) ? fields : []);
  for (const k of keys) {
    if (s[k] === undefined) continue;
    let v = round2(s[k]);
    if (k === "only_at" && Array.isArray(v)) v = sortPositions(v);
    picked[k] = v;
  }
  return canonicalJson([name, picked]);
}
/** → { change: Array<"new"|"changed"|null> aligned to nextOps, dropped: stripped prev ops gone }. */
export function diffProposals(prevOps, nextOps) {
  const next = Array.isArray(nextOps) ? nextOps : [];
  if (!Array.isArray(prevOps)) return { change: next.map(() => null), dropped: [] };
  const queues = new Map();
  prevOps.forEach((p) => {
    const k = opKey(p);
    if (!queues.has(k)) queues.set(k, []);
    queues.get(k).push(p);
  });
  const change = next.map((op) => {
    const q = queues.get(opKey(op));
    if (!q || !q.length) return "new";
    const p = q.shift();
    return sameOp(p, op) ? null : "changed";
  });
  const dropped = [];
  for (const q of queues.values()) for (const p of q) dropped.push(stripPageFields(p));
  return { change, dropped };
}

const holeRowsOf = (dims, D, axis) => (Array.isArray(dims) ? dims : []).filter((r) => r && isObj(r.at) && r.at.type === "hole"
  && near(Number(r.at.D), Number(D)) && String(r.at.axis || "").toUpperCase() === String(axis || "").toUpperCase());
const onlyAtSame = (a, b) => {
  if (a == null && b == null) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  const x = sortPositions(a), y = sortPositions(b);
  return x.every((p, i) => near(p[0], y[i][0]) && near(p[1], y[i][1]));
};
/** A letter view id as drawset mints it (A, B-B). Only a section id (B-B) is judged missing:
 *  a section always writes rows, while an edge or detail view (A) writes rows only per hole
 *  (drawset edge_view), so a rendered one can have none. A hand-named id (a door's cup) is never judged. */
const LETTER_VIEW_ID = /^(?:[A-Z]|([A-Z])-\1)$/;
const SECTION_VIEW_ID = /^([A-Z])-\1$/;
/** The view ids the live patch already names but the last render may not draw yet: its
 *  explicit add ids, its set keys and every id a sheet set or add lists. null when an added
 *  view's id is not named anywhere in the patch (drawset mints it; it is not known here). */
function pendingViewIds(patch, rendered) {
  const v = isObj(patch) && isObj(patch.views) ? patch.views : {};
  const sh = isObj(patch) && isObj(patch.sheets) ? patch.sheets : {};
  const ids = new Set(Object.keys(isObj(v.set) ? v.set : {}));
  const adds = (Array.isArray(v.add) ? v.add : []).filter(isObj);
  adds.forEach((a) => { if (a.id != null) ids.add(String(a.id)); });
  const take = (k) => { if (isObj(k) && Array.isArray(k.views)) k.views.forEach((x) => ids.add(String(x))); };
  Object.values(isObj(sh.set) ? sh.set : {}).forEach(take);
  (Array.isArray(sh.add) ? sh.add : []).forEach(take);
  const unnamed = adds.filter((a) => a.id == null).length;
  const named = [...ids].filter((x) => !rendered.includes(x) && !adds.some((a) => String(a.id) === x)).length;
  return unnamed > named ? null : ids;
}
const fill = (t, o) => Object.entries(o).reduce((s, [k, v]) => s.replace(`{${k}}`, String(v)), t);
/** null when the op points at something on this issue, else ASK_SENTENCES.no_match (§3.5 item 1).
 *  Step 11a: a view, sheet or hole class is read from the last render's rows (renderFacts);
 *  when those rows do not show it either way, nothing is refused. */
export function addressCheck(op, dims, patch) {
  const s = stripPageFields(op);
  if (!isObj(s)) return ASK_SENTENCES.no_match;
  const rows = Array.isArray(dims) ? dims : [];
  switch (s.op) {
    case "override_dimension": case "remove_override": {
      const probe = { ...s, reason: typeof s.reason === "string" ? s.reason : "" };
      if (touchedEntities([probe], rows).length > 0) return null;
      if (s.op === "remove_override" && Array.isArray(patch?.overrides)
        && patch.overrides.some((o) => o && o.kind === s.kind && atEquals(o.at, s.at))) return null;
      return ASK_SENTENCES.no_match;
    }
    case "set_hole_rule": case "remove_hole_rule": {
      const holes = holeRowsOf(rows, s.D, s.axis);
      const pts = Array.isArray(s.only_at) ? s.only_at : [];
      const hit = holes.length > 0 && pts.every((p) => holes.some((r) => Array.isArray(r.at.pos) && near(r.at.pos[0], p[0]) && near(r.at.pos[1], p[1])));
      if (hit) return null;
      if (s.op === "remove_hole_rule" && Array.isArray(patch?.features) && patch.features.some((f) => f && near(Number(f.D), Number(s.D))
        && String(f.axis || "").toUpperCase() === String(s.axis || "").toUpperCase() && onlyAtSame(f.only_at ?? null, s.only_at ?? null))) return null;
      return ASK_SENTENCES.no_match;
    }
    case "set_view": case "remove_view": {
      // Judged against the last render's views AND the live patch's pending ones (a view the
      // head adds that is not rendered yet is on this drawing as the Patch rail shows it).
      const f = renderFacts(rows, null);
      const ids = f ? Object.keys(f.views).filter((x) => LETTER_VIEW_ID.test(x)) : [];
      const id = String(s.id);
      if (!ids.length || !SECTION_VIEW_ID.test(id) || ids.includes(id)) return null;
      const pend = pendingViewIds(patch, ids);
      if (pend === null || pend.has(id)) return null;
      const known = [...new Set([...ids, ...[...pend].filter((x) => LETTER_VIEW_ID.test(x))])];
      return fill(ASK_SENTENCES.no_view, { id, ids: known.sort().join(", ") });
    }
    case "set_sheet": case "remove_sheet": {
      // The render's sheets plus the sheets the live patch adds (drawset numbers them after
      // the drawing's own, before any remove: apply_patch).
      const f = renderFacts(rows, null);
      if (!f || !f.sheet_count) return null;
      const adds = isObj(patch) && isObj(patch.sheets) && Array.isArray(patch.sheets.add) ? patch.sheets.add.length : 0;
      const count = f.sheet_count + adds;
      if (!(Number(s.sheet) > count)) return null;
      return fill(ASK_SENTENCES.no_sheet, { n: s.sheet, count: count === 1 ? "1 sheet" : `sheets 1–${count}` });
    }
    case "add_view": {
      if (!isObj(s.through)) return null;
      const f = renderFacts(rows, null);
      if (!f) return null;
      const axis = s.through.axis ? String(s.through.axis).toUpperCase() : null;
      const holes = f.holes.filter((h) => near(h.D, Number(s.through.D)) && (!axis || h.axis === axis));
      if (!holes.length) return fill(ASK_SENTENCES.no_hole, { D: Number(s.through.D), along: axis ? ` along ${axis}` : "" });
      // No axis given, and every hole of the class is drilled into a front or rear edge (along X).
      if (s.kind === "section" && !axis && holes.every((h) => h.axis === "X")) return HONESTY_WORDS.section_front_rear;
      return null;
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Scope, marks and rows (§3.7, §4.1)
// ---------------------------------------------------------------------------
const str = (v, max) => (v === undefined || v === null ? null : String(v).slice(0, max));
const int = (v) => { const n = Number(v); return v !== null && v !== "" && Number.isInteger(n) ? n : null; };
const pair = (v) => (Array.isArray(v) && v.length === 2 && v.every(isNum) ? [v[0], v[1]] : null);
function cutEntity(e) {
  const o = isObj(e) ? e : {};
  let at = null;
  if (isObj(o.at)) { try { const j = JSON.stringify(o.at); if (j.length <= 400) at = JSON.parse(j); } catch { at = null; } }
  return {
    sheet: int(o.sheet), feature: str(o.feature, 80), kind: str(o.kind, 40),
    value: isNum(o.value) ? o.value : null, text: str(o.text, 120), tol: str(o.tol, 40),
    view: str(o.view, 80), at, relation: o.relation === true,
  };
}
/** body.selection cut to known fields: { sheet, entities (≤200), region_model }. Every other key is dropped. */
export function cutSelection(raw) {
  const s = isObj(raw) ? raw : {};
  const entities = (Array.isArray(s.entities) ? s.entities : []).slice(0, ASK_LIMITS.marks).map(cutEntity);
  let region_model = null;
  if (isObj(s.region_model)) {
    const r = s.region_model, x = pair(r.x), y = pair(r.y);
    if (x && y) region_model = { face: str(r.face, 20), view: str(r.view, 80), x, y };
  }
  return { sheet: int(s.sheet), entities, region_model };
}
const entitiesOf = (sel) => (isObj(sel) && Array.isArray(sel.entities) ? sel.entities : []);
const rowId = (r) => `${Number(r?.sheet)}|${String(r?.feature)}|${String(r?.kind)}`;
/** turns = answered turns in order ({scope, selection}); current = {scope, selection} →
 *  { inRun, startsRun, ceiling: [{sheet, feature, kind}] | null } (§4.1 rule 5). */
export function calloutCeiling(turns, current) {
  if (!current || current.scope !== "callout") return { inRun: false, startsRun: false, ceiling: null };
  const list = Array.isArray(turns) ? turns : [];
  const run = [];
  for (let i = list.length - 1; i >= 0 && list[i] && list[i].scope === "callout"; i--) run.unshift(list[i]);
  const startsRun = run.length === 0;
  const all = [...run, current];
  let ceiling = null;
  for (let i = all.length - 1; i >= 0; i--) {
    const ents = entitiesOf(all[i].selection);
    if (ents.length) { ceiling = ents.map((e) => ({ sheet: e.sheet ?? null, feature: e.feature ?? null, kind: e.kind ?? null })); break; }
  }
  return { inRun: true, startsRun, ceiling };
}
/** An override is inside the ceiling when one of the rows it touches is a ceiling row. */
export function insideCeiling(op, ceiling, dims) {
  if (!Array.isArray(ceiling) || !ceiling.length) return false;
  const s = stripPageFields(op);
  if (!isObj(s)) return false;
  const keys = new Set(ceiling.map(rowId));
  return touchedEntities([{ ...s, reason: typeof s.reason === "string" ? s.reason : "" }], dims).some((t) => keys.has(rowId(t)));
}
/** What a selection asks for in full: { all } when nothing is marked and no sheet is in view, else sheets and features. */
function selectionReach(sel) {
  const s = isObj(sel) ? sel : {};
  const features = new Set(entitiesOf(s).map((e) => String(e.feature)));
  const sheet = s.sheet != null && Number.isFinite(Number(s.sheet)) ? Number(s.sheet) : null;
  return { all: !features.size && sheet == null, sheets: sheet == null ? [] : [sheet], features: [...features] };
}
/** The rows a thread has sent: the first turn's selection always (its context is always replayed), plus answered turns'.
 *  → { all, sheets: Set<number>, features: Set<string>, count: rows of dims covered } */
export function rowsSent(firstSelection, answeredSelections, dims) {
  const sheets = new Set(), features = new Set();
  let all = false;
  for (const sel of [firstSelection, ...(Array.isArray(answeredSelections) ? answeredSelections : [])]) {
    if (sel == null) continue;
    const r = selectionReach(sel);
    if (r.all) all = true;
    r.sheets.forEach((x) => sheets.add(x));
    r.features.forEach((x) => features.add(x));
  }
  const rows = Array.isArray(dims) ? dims : [];
  const count = all ? rows.length : rows.filter((r) => sheets.has(Number(r.sheet)) || features.has(String(r.feature))).length;
  return { all, sheets, features, count };
}
/** The rows of `dims` the selection reaches that `sent` does not cover yet. */
export function rowsToSend(sent, selection, dims) {
  const rows = Array.isArray(dims) ? dims : [];
  if (sent?.all) return [];
  const r = selectionReach(selection);
  const covered = (row) => sent && (sent.sheets.has(Number(row.sheet)) || sent.features.has(String(row.feature)));
  const want = r.all ? rows : rows.filter((row) => r.sheets.includes(Number(row.sheet)) || r.features.includes(String(row.feature)));
  return want.filter((row) => !covered(row));
}

// ---------------------------------------------------------------------------
// Text, the stream and the answer (§3.5, §3.8)
// ---------------------------------------------------------------------------
/** The reply cut at the end of its last whole sentence within max; else the last word boundary; else max chars. */
export function cutReply(text, max = ASK_LIMITS.reply_chars) {
  const t = String(text ?? "");
  if (t.length <= max) return t;
  let s = t.slice(0, max);
  if (/[\uD800-\uDBFF]$/.test(s)) s = s.slice(0, -1);
  let end = -1;
  const re = /[.!?…]["'”’)\]]*(?=\s|$)/g;
  let m;
  while ((m = re.exec(s))) end = m.index + m[0].length;
  // A sentence that ends exactly at the cut counts only when the next character of the text starts a new one.
  if (end === s.length && !/^\s/.test(t.slice(s.length))) {
    end = -1; re.lastIndex = 0;
    while ((m = re.exec(s.slice(0, -1)))) end = m.index + m[0].length;
  }
  if (end > 0) return s.slice(0, end).trimEnd();
  const sp = s.search(/\s\S*$/);
  if (sp > 0) return s.slice(0, sp).trimEnd();
  return s;
}

/** The stored answer in the model's own JSON shape: reply, summary, operations ({op, args_json, reason, targets}), refusals, questions. */
export function answerForModel(reply, proposal) {
  const p = isObj(proposal) ? proposal : {};
  const operations = (Array.isArray(p.operations) ? p.operations : []).map((o) => {
    const args = {};
    for (const [k, v] of Object.entries(isObj(o) ? o : {})) {
      if (k === "op" || k === "reason" || k === "targets" || PAGE_ONLY_OP_FIELDS.includes(k)) continue;
      args[k] = v;
    }
    return { op: String(o?.op ?? ""), args_json: JSON.stringify(args), reason: String(o?.reason ?? ""), targets: Array.isArray(o?.targets) ? o.targets.map(String) : [] };
  });
  return JSON.stringify({
    reply: String(reply ?? ""),
    summary: String(p.summary ?? ""),
    operations,
    refusals: Array.isArray(p.refusals) ? p.refusals : [],
    questions: Array.isArray(p.questions) ? p.questions : [],
  });
}

/** Incremental reader of the reply out of an unfinished JSON text.
 *  const r = replyReader(); r.push(piece) → the reply so far, or null while the
 *  first key is unknown or is not "reply". Every character is looked at once. */
export function replyReader() {
  let phase = "open";   // open → key → colon → value → str → done | fail
  let key = "";
  let out = "";
  let esc = "";         // an escape not yet whole (starts with "\\")
  let high = null;      // a high surrogate waiting for its low half
  const emit = (ch) => {
    const c = ch.charCodeAt(0);
    if (ch.length === 1 && c >= 0xd800 && c <= 0xdbff) { if (high) out += high; high = ch; return; }
    if (high) { out += high; high = null; }
    out += ch;
  };
  const step = (ch) => {
    switch (phase) {
      case "open":
        if (/\s/.test(ch)) return;
        phase = ch === "{" ? "keyq" : "fail"; return;
      case "keyq":
        if (/\s/.test(ch)) return;
        phase = ch === '"' ? "key" : "fail"; return;
      case "key":
        if (ch === '"') { phase = key === "reply" ? "colon" : "fail"; return; }
        key += ch;
        if (!"reply".startsWith(key)) phase = "fail";
        return;
      case "colon":
        if (/\s/.test(ch)) return;
        phase = ch === ":" ? "value" : "fail"; return;
      case "value":
        if (/\s/.test(ch)) return;
        phase = ch === '"' ? "str" : "fail"; return;
      case "str":
        if (esc) {
          esc += ch;
          if (esc.length === 2) {
            const m = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" }[ch];
            if (m !== undefined) { emit(m); esc = ""; return; }
            if (ch !== "u") { phase = "fail"; return; }
            return;
          }
          if (esc.length === 6) {
            const hex = esc.slice(2);
            esc = "";
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) { phase = "fail"; return; }
            emit(String.fromCharCode(parseInt(hex, 16)));
          }
          return;
        }
        if (ch === "\\") { esc = "\\"; return; }
        if (ch === '"') { if (high) { out += high; high = null; } phase = "done"; return; }
        emit(ch);
        return;
      default:
        return;
    }
  };
  return {
    push(piece) {
      const s = String(piece ?? "");
      for (let i = 0; i < s.length && phase !== "done" && phase !== "fail"; i++) step(s[i]);
      return this.value();
    },
    value() {
      if (phase === "fail") return null;
      if (phase === "str" || phase === "done") return out;
      return null;
    },
    get done() { return phase === "done"; },
    get failed() { return phase === "fail"; },
  };
}
export function replySoFar(text) {
  return replyReader().push(text);
}

/** Incremental server-sent-events splitter: s.push(textChunk) → [{event, data}]; s.end() → [...].
 *  LF, CR and CRLF line ends; comment lines dropped; data parsed as JSON when it parses. */
export function sseSplitter() {
  let buf = "";
  let name = "";
  let data = [];
  let has = false;
  const out = [];
  const dispatch = () => {
    if (has) {
      const raw = data.join("\n");
      let d = raw;
      try { d = JSON.parse(raw); } catch { d = raw; }
      out.push({ event: name || "message", data: d });
    }
    name = ""; data = []; has = false;
  };
  const line = (l) => {
    if (l === "") { dispatch(); return; }
    if (l[0] === ":") return;
    const i = l.indexOf(":");
    const field = i < 0 ? l : l.slice(0, i);
    let value = i < 0 ? "" : l.slice(i + 1);
    if (value[0] === " ") value = value.slice(1);
    if (field === "event") name = value;
    else if (field === "data") { data.push(value); has = true; }
  };
  const drain = (final) => {
    for (;;) {
      const m = /\r\n|\r|\n/.exec(buf);
      if (!m) break;
      // A lone CR at the very end may be the first half of CRLF: wait for the next chunk.
      if (m[0] === "\r" && m.index === buf.length - 1 && !final) break;
      line(buf.slice(0, m.index));
      buf = buf.slice(m.index + m[0].length);
    }
  };
  return {
    push(chunk) { buf += String(chunk ?? ""); drain(false); return out.splice(0); },
    end() { drain(true); buf = ""; if (has) dispatch(); return out.splice(0); },
  };
}

/** The model's events put together into the unstreamed message. */
export function messageAccumulator() {
  const blocks = [];
  const usage = {};
  const st = { started: false, done: false, error: null, model: null, stop_reason: null, startUsage: null };
  let running = ""; // the text so far, kept as it grows (deltas arrive in block order)
  const textOf = () => blocks.filter((b) => b && b.type === "text").map((b) => b.text).join("");
  return {
    add(ev) {
      const d = isObj(ev?.data) ? ev.data : {};
      const type = d.type || ev?.event;
      if (type === "message_start") {
        st.started = true;
        st.model = d.message?.model ?? st.model;
        Object.assign(usage, isObj(d.message?.usage) ? d.message.usage : {});
        st.startUsage = {
          input_tokens: usage.input_tokens ?? 0, output_tokens: usage.output_tokens ?? 0,
          cache_read_input_tokens: usage.cache_read_input_tokens ?? 0, cache_creation_input_tokens: usage.cache_creation_input_tokens ?? 0,
        };
      } else if (type === "content_block_start") {
        const b = isObj(d.content_block) ? d.content_block : {};
        blocks[Number(d.index) || 0] = { type: b.type, text: b.type === "text" ? String(b.text ?? "") : "" };
        if (b.type === "text" && b.text) running += String(b.text);
      } else if (type === "content_block_delta") {
        const i = Number(d.index) || 0;
        if (d.delta?.type === "text_delta") {
          if (!blocks[i]) blocks[i] = { type: "text", text: "" };
          blocks[i].text += String(d.delta.text ?? "");
          running += String(d.delta.text ?? "");
        }
      } else if (type === "message_delta") {
        if (d.delta && "stop_reason" in d.delta) st.stop_reason = d.delta.stop_reason ?? null;
        if (isObj(d.usage)) for (const [k, v] of Object.entries(d.usage)) if (v != null) usage[k] = v;
      } else if (type === "message_stop") {
        st.done = true;
      } else if (type === "error") {
        st.error = isObj(d.error) ? d.error : (isObj(d) && Object.keys(d).length ? d : { message: String(ev?.data ?? "error") });
      }
    },
    get started() { return st.started; },
    get startUsage() { return st.startUsage; },
    get text() { return running; },
    get error() { return st.error; },
    get done() { return st.done; },
    message() {
      return {
        model: st.model, stop_reason: st.stop_reason,
        usage: {
          input_tokens: usage.input_tokens ?? 0, output_tokens: usage.output_tokens ?? 0,
          cache_read_input_tokens: usage.cache_read_input_tokens ?? 0, cache_creation_input_tokens: usage.cache_creation_input_tokens ?? 0,
        },
        content: [{ type: "text", text: textOf() }],
      };
    },
  };
}

// ---------------------------------------------------------------------------
// The thread as the page reads it (§3.6 of the contract)
// ---------------------------------------------------------------------------
/** first = the turn with thread_seq 1; turns = the thread's turns; patches = the drawing's chain.
 *  closed / moved override the stored ones (a read that finds the thread moved). */
export function threadView({ first, turns, patches, nowMs, closed = undefined, moved = undefined, pendingMs = ASK_LIMITS.pending_ms, sends = ASK_LIMITS.sends } = {}) {
  const all = bySeq(turns);
  const f = first || all.find((t) => seqOf(t) === 1) || null;
  const ids = new Set(all.map((t) => String(t.id)));
  if (f?.id) ids.add(String(f.id));
  const chain = Array.isArray(patches) ? patches : [];
  const stepRow = threadStep(f, all, chain);
  const storedClosed = f && f.thread_closed_at ? (f.thread_closed_reason || "moved") : null;
  const newest = newestAnswered(all, nowMs, pendingMs);
  let newestView = null;
  if (newest) {
    let applied = null;
    if (stepRow && stepRow.turn_id === newest.id) {
      const tp = takenPositions(newest.proposal?.operations, stepRow.operations);
      applied = { seq: Number(stepRow.seq), taken: tp.taken, left: tp.left };
    }
    newestView = { turn_id: newest.id, scope: newest.scope ?? null, proposal: newest.proposal ?? null, applied };
  }
  const mineSteps = chain.filter((p) => p && p.turn_id != null && ids.has(String(p.turn_id)));
  const lastStep = mineSteps.length ? mineSteps.reduce((b, p) => (Number(p.seq) > Number(b.seq) ? p : b)) : null;
  return {
    id: f?.id ?? null, key: f?.thread_key ?? null, created_at: f?.created_at ?? null, created_by: f?.created_by ?? null,
    closed: closed !== undefined ? closed : storedClosed,
    moved: moved !== undefined ? moved : (f?.thread_moved ?? null),
    sends_left: Math.max(0, sends - sendsUsed(all)),
    step: stepRow ? { patch_id: stepRow.id, seq: Number(stepRow.seq), status: stepRow.status, job_id: stepRow.job_id ?? null, turn_id: stepRow.turn_id } : null,
    turns: all.map((t) => {
      const state = turnState(t, nowMs, pendingMs);
      return {
        id: t.id, seq: seqOf(t), scope: t.scope ?? null, prompt: t.prompt ?? null, selection: t.selection ?? null,
        reply: t.reply ?? null, state, error: t.error ?? (state === "failed" ? ASK_ERRORS.dead : null),
        created_at: t.created_at ?? null, answered_at: t.answered_at ?? null, created_by: t.created_by ?? null,
      };
    }),
    newest: newestView,
    request: lastStep ? (lastStep.prompt ?? null) : null,
  };
}

/** Every op of SPEC_VOCAB has a key row (a test asserts it; kept here so a missing row is visible at import). */
export const OP_KEY_MISSING = Object.freeze(OPS.filter((op) => !(op in OP_KEY_FIELDS)).concat(Object.keys(OP_KEY_FIELDS).filter((op) => !(op in SPEC_VOCAB))));
