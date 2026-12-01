// Drawing Controls step 9 (DRAWING_TEMPLATES phase 7): portal-api's side of
// the sandbox Ask, run against an in-memory database (portal-api-sim): the
// probe catch (D5) and the four readers that must not see it, Add closing the
// thread "added" (Q22), hand edits and the other acts closing it "moved",
// marks kept before a rule exists (rule_id null), the thread's Discard, and
// the turn state read by change.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeDb, loadPortalApi, canRunTs } from "./helpers/portal-api-sim.mjs";
import { seed, ORG, SHA, RULE } from "./helpers/phase6-fixture.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const skip = canRunTs ? false : "this node cannot import .ts files";
const PROBE = { id: "r_probe0001", name: "Lower pin", at_least: 0, select: [{ t: "dia", D: 5 }, { t: "place", edge: "bottom", op: "within", v: 60 }], measure: { up: "bottom" } };

async function env() {
  const { db, T, now } = makeDb();
  await seed({ T, now });
  const call = await loadPortalApi(db, { role: "rushroom", uid: "u1", email: "mq@rushroom.se", org: ORG });
  const ok = async (action, body) => { const r = await call(action, body); assert.equal(r.status, 200, `${action}: ${r.status} ${r.error}`); return r; };
  const sb = (await ok("createDrawingTemplateSandbox", { part_type_id: "T1", name: "ask" })).sandbox;
  const org = (r) => ({ organization_id: ORG, ...r });
  /** An open thread on the sandbox with one answered turn whose proposal is `rule`. */
  const thread = (id, rule, facts) => {
    T("drawing_spec_turns").push(org({ id, thread_id: id, thread_seq: 1, thread_key: `change:${sb.id}`, change_id: sb.id, drawing_id: null, prompt: "these are the lower pins",
      sent: "REQUEST", reply: "Here.", proposal: { op: "add_rule", rule, refusals: [], questions: [] }, answered_at: new Date().toISOString(), error: null, accepted: null,
      created_at: new Date().toISOString(), thread_base: facts, thread_closed_at: null, thread_closed_reason: null, thread_moved: null, scope: null }));
    return T("drawing_spec_turns").find((t) => t.id === id);
  };
  const facts = (rev) => ({ rev, state: "sandbox", type_version_id: null, base_version_id: "v3", reference_sha: SHA("1") });
  return { db, T, now, call, ok, sb, thread, facts, org };
}

test("the probe catch: checked as Add would check it; a probe replaces only probes, a catch only catches; the readers never see a probe", { skip }, async () => {
  const E = await env();
  const id = E.sb.id;
  const bad = await E.call("requestDrawingTemplateCatch", { id, probe_rule: { ...PROBE, select: [{ t: "dia", D: 5 }, { t: "dia", D: 8 }] } });
  assert.equal(bad.status, 400); assert.match(bad.error, /one dia term at most/);
  const p1 = await E.ok("requestDrawingTemplateCatch", { id, probe_rule: PROBE });
  assert.equal(p1.probe, true);
  const own = await E.ok("requestDrawingTemplateCatch", { id });
  assert.equal(own.probe, false);
  const item = (x) => E.T("drawing_template_items").find((i) => i.id === x);
  assert.equal(item(p1.item_id).status, "queued", "the sandbox's own catch does not cancel a probe");
  assert.deepEqual(item(p1.item_id).request.probe_rule.select, PROBE.select);
  const p2 = await E.ok("requestDrawingTemplateCatch", { id, probe_rule: { ...PROBE, select: [{ t: "dia", D: 5 }] } });
  assert.equal(item(p1.item_id).status, "cancelled", "a probe replaces the older probe");
  assert.equal(item(own.item_id).status, "queued", "and leaves the sandbox's own catch");
  // getDrawingTemplateSandbox: the sandbox's own newest catch, never the newer probe.
  const g = await E.ok("getDrawingTemplateSandbox", { id });
  assert.equal(g.catch.item_id, own.item_id);
  assert.equal(item(p2.item_id).request.probe_rule.id, PROBE.id);
  // The pump appends the probe LAST to the sandbox's rules.
  await E.ok("applyDrawingTemplateOps", { id, rev: E.sb.rev, ops: [{ op: "add_rule", rule: RULE }] });
  const p3 = await E.ok("requestDrawingTemplateCatch", { id, probe_rule: PROBE });
  const dup = await E.call("requestDrawingTemplateCatch", { id, probe_rule: { ...PROBE, id: RULE.id } });
  assert.equal(dup.status, 400, "an id the rules hold is refused");
  let seen = null;
  for (let n = 0; n < 30 && !seen; n++) {
    const poll = await E.ok("pollDrawingRenderJob", { agent: "sim" });
    const job = poll.job;
    if (!job) break;
    if (job.mode === "catch" && job.template_item_id === p3.item_id) seen = job.catch_input;
    await E.call("finishDrawingRender", { job_id: job.id, error: "no engine in this test" });
  }
  assert.ok(seen, "the probe's catch job was handed out");
  assert.deepEqual(seen.rules.map((r) => r.id), [RULE.id, PROBE.id], "the probe is last, after every rule of the sandbox");
});

test("probes are left out in the query, before the limit: 30 newer probes never hide the sandbox's own catch (review fix)", { skip }, async () => {
  const E = await env();
  const id = E.sb.id;
  const own = await E.ok("requestDrawingTemplateCatch", { id });
  const ownRow = E.T("drawing_template_items").find((i) => i.id === own.item_id);
  ownRow.status = "done"; ownRow.created_at = "2026-12-01T10:00:00.000Z";
  // Every Send and every × queues a probe; a newer one cancels the queued one. 30 rows, done and cancelled, all newer.
  for (let n = 0; n < 30; n++) {
    E.T("drawing_template_items").push(E.org({ id: `P${n}`, purpose: "catch", change_id: id, status: n % 2 ? "done" : "cancelled", created_at: `2026-12-01T11:${String(n).padStart(2, "0")}:00.000Z`,
      request: { body_sha256: ownRow.request.body_sha256, mark: null, probe_rule: PROBE }, summary: null, error: null, job_id: null, taken_at: null, finished_at: null }));
  }
  const g = await E.ok("getDrawingTemplateSandbox", { id });
  assert.ok(g.catch, "the page still gets its catch");
  assert.equal(g.catch.item_id, own.item_id);
  // A request whose probe_rule is a JSON null is no probe (->> reads it as NULL, as isProbeCatch does).
  E.T("drawing_template_items").push(E.org({ id: "N1", purpose: "catch", change_id: id, status: "done", created_at: "2026-12-01T12:00:00.000Z",
    request: { body_sha256: ownRow.request.body_sha256, mark: null, probe_rule: null }, summary: null, error: null, job_id: null, taken_at: null, finished_at: null }));
  assert.equal((await E.ok("getDrawingTemplateSandbox", { id })).catch.item_id, "N1");
});

test("the Save check and the page's catch reads skip probes (static)", () => {
  const api = read("supabase/functions/portal-api/index.ts");
  assert.match(api, /\.eq\("purpose", "catch"\)\.is\("request->>probe_rule", null\)\)\s*\.order\("created_at", \{ ascending: false \}\)\.limit\(1\);/, "newestOwnCatches filters probes in the query");
  assert.match(api, /const c = \(await newestOwnCatches\(tdb, row\.id, \(q\) => q\.eq\("status", "done"\), "summary, request"\)\)\[0\];/);
  assert.match(api, /const isProbeCatch = \(it: any\) => it\?\.request\?\.probe_rule != null;/);
  assert.match(api, /rules: probe \? \[\.\.\.rb\.rules, probe\] : rb\.rules/);
});

test("Add from the Ask: one add_rule of the newest answer; the thread closes 'added', the turn is accepted, his words join the request", { skip }, async () => {
  const E = await env();
  const id = E.sb.id;
  const t1 = E.thread("t1", PROBE, E.facts(E.sb.rev));
  const other = await E.call("applyDrawingTemplateOps", { id, rev: E.sb.rev, turn_id: "t1", ops: [{ op: "add_rule", rule: { ...PROBE, id: "r_other0001" } }] });
  assert.equal(other.status, 400); assert.equal(other.error, "Add takes the one rule of the newest answer");
  const stale = await E.call("applyDrawingTemplateOps", { id, rev: E.sb.rev, turn_id: "tX", ops: [{ op: "add_rule", rule: PROBE }] });
  assert.equal(stale.status, 409);
  // Review fix: Add checks the rule's body, not only its id. A term added, a length changed, a name changed or a
  // term the proposal never had is refused; nothing is written and the thread stays open.
  const added = { ...PROBE, select: [...PROBE.select, { t: "place", edge: "front", op: "at", v: 999 }] };
  const changed = { ...PROBE, select: [PROBE.select[0], { ...PROBE.select[1], v: 7.7 }] };
  const renamed = { ...PROBE, name: "Other pins" };
  const measured = { ...PROBE, measure: { cc: { dir: "up", must: "can", pitch: 123 } } };
  const swapped = { ...PROBE, select: [{ t: "dia", D: 7.7 }] };
  for (const [what, rule] of [["a term added", added], ["a length changed", changed], ["the name changed", renamed], ["the measure changed", measured], ["a term the proposal never had", swapped]]) {
    const r = await E.call("applyDrawingTemplateOps", { id, rev: E.sb.rev, turn_id: "t1", ops: [{ op: "add_rule", rule }] });
    assert.equal(r.status, 400, what); assert.equal(r.error, "Add takes the one rule of the newest answer", what);
  }
  assert.equal(t1.thread_closed_reason, null, "a refused Add leaves the thread open"); assert.equal(t1.accepted, null);
  // The chips left two terms of three: the rule as he left it is what is added.
  const left = { ...PROBE, select: PROBE.select.slice(0, 1) };
  const add = await E.ok("applyDrawingTemplateOps", { id, rev: E.sb.rev, turn_id: "t1", ops: [{ op: "add_rule", rule: left, marks: [{ component_id: "c1", cad_sha256: SHA("1"), hole_id: "H7", description: "Ø5" }] }] });
  assert.equal(add.thread_closed, "added");
  assert.equal(t1.thread_closed_reason, "added"); assert.equal(t1.accepted, true);
  assert.deepEqual(add.sandbox.body.rules.map((r) => r.select), [left.select]);
  assert.equal(add.sandbox.request, "these are the lower pins");
  assert.deepEqual(add.marks.map((m) => m.rule_id), [PROBE.id]);
  const again = await E.call("applyDrawingTemplateOps", { id, rev: add.sandbox.rev, turn_id: "t1", ops: [{ op: "add_rule", rule: PROBE }] });
  assert.equal(again.status, 409, "a second Add on the closed thread"); assert.equal(again.thread_closed, "added");
});

test("a hand edit, a removed change and the sandbox's Discard close an open thread; the thread's own Discard leaves the sandbox", { skip }, async () => {
  const E = await env();
  const id = E.sb.id;
  const t1 = E.thread("t1", PROBE, E.facts(E.sb.rev));
  const a = await E.ok("applyDrawingTemplateOps", { id, rev: E.sb.rev, ops: [{ op: "add_rule", rule: RULE }] });
  assert.equal(t1.thread_closed_reason, "moved"); assert.equal(t1.thread_moved, "sandbox changed");
  assert.equal(a.thread_closed, undefined);
  const t2 = E.thread("t2", PROBE, E.facts(a.sandbox.rev));
  const r = await E.ok("removeDrawingTemplateOp", { id, rev: a.sandbox.rev, index: 0 });
  assert.equal(t2.thread_closed_reason, "moved");
  const t3 = E.thread("t3", PROBE, E.facts(r.sandbox.rev));
  const stale = await E.call("discardDrawingRuleThread", { id, after_turn_id: "tX" });
  assert.equal(stale.status, 409);
  const d = await E.ok("discardDrawingRuleThread", { id, after_turn_id: "t3" });
  assert.equal(d.thread_closed, "discarded"); assert.equal(t3.thread_closed_reason, "discarded"); assert.equal(t3.accepted, false);
  assert.equal(E.T("drawing_template_changes").find((c) => c.id === id).rev, r.sandbox.rev, "the sandbox did not move");
  assert.equal((await E.call("discardDrawingRuleThread", { id })).status, 409, "no open thread");
  const t4 = E.thread("t4", PROBE, E.facts(r.sandbox.rev));
  await E.ok("discardDrawingTemplateChange", { id, rev: r.sandbox.rev });
  assert.equal(t4.thread_closed_reason, "discarded");
});

test("Bring up, Decide and To sandbox close an open thread 'moved' (static)", () => {
  const api = read("supabase/functions/portal-api/index.ts");
  const block = (a) => { const i = api.indexOf(`if (action === "${a}")`); return api.slice(i, api.indexOf("\n  if (action === ", i + 10)); };
  assert.match(block("bringUpDrawingTemplateSandbox"), /await closeSandboxThread\(tdb, row\.id, "moved", SANDBOX_MOVED_WORDS\.rev\);/);
  assert.match(block("decideDrawingTemplateSandbox"), /await closeSandboxThread\(tdb, row\.id, "moved", SANDBOX_MOVED_WORDS\.state\);/);
  const promote = api.slice(api.indexOf("async function promoteToSandbox("), api.indexOf("async function promoteToSandbox(") + 12000);
  assert.match(promote, /await closeSandboxThread\(tdb, next\.id, "moved", SANDBOX_MOVED_WORDS\.rev\);/);
  assert.match(promote, /await cancelQueuedCatches\(tdb, next\.id, false, at\);/, "To sandbox's catch leaves a probe alone");
  assert.match(block("proposeDrawingRule"), /moved_to: "portal-ai" \}, 421\);/);
  assert.match(block("suggestPartTypes"), /moved_to: "portal-ai" \}, 421\);/);
});

test("marks kept before a rule exists: rule_id null, the sandbox's rev and rules untouched, no twin; its rule later carries it as one row", { skip }, async () => {
  const E = await env();
  const id = E.sb.id;
  const t1 = E.thread("t1", PROBE, E.facts(E.sb.rev));
  const mark = { component_id: "c1", cad_sha256: SHA("1"), hole_id: "H7", description: "Ø5 · 105 from the front edge · 59 up", paper: { sheet: 2, x_mm: 10, y_mm: 20 } };
  const k = await E.ok("applyDrawingTemplateOps", { id, rev: E.sb.rev, ops: [], marks: [mark] });
  assert.equal(k.sandbox.rev, E.sb.rev, "the rev does not move");
  assert.deepEqual(k.marks.map((m) => m.rule_id), [null]);
  await E.ok("applyDrawingTemplateOps", { id, rev: E.sb.rev, ops: [], marks: [mark] });
  assert.equal(E.T("drawing_template_marks").length, 1, "the same mark is kept once");
  assert.equal(t1.thread_closed_at, null, "keeping marks does not close the Ask");
  const bad = await E.call("applyDrawingTemplateOps", { id, rev: E.sb.rev, ops: [], marks: [{ ...mark, cad_sha256: "x" }] });
  assert.equal(bad.status, 400);
  const add = await E.ok("applyDrawingTemplateOps", { id, rev: E.sb.rev, turn_id: "t1", ops: [{ op: "add_rule", rule: PROBE, marks: [mark] }] });
  assert.deepEqual(add.marks.map((m) => m.rule_id), [PROBE.id], "one row, now its rule's");
  assert.equal((await E.call("applyDrawingTemplateOps", { id, rev: add.sandbox.rev, ops: [] })).status, 400, "nothing at all is still refused");
});

test("the page's reads: the open thread with the sandbox, moved when the sandbox moved; a turn's state by change", { skip }, async () => {
  const E = await env();
  const id = E.sb.id;
  assert.deepEqual((await E.ok("getDrawingTemplateSandbox", { id })).ask, { thread: null, moved: null, closed: null });
  E.thread("t1", PROBE, E.facts(E.sb.rev));
  const g = await E.ok("getDrawingTemplateSandbox", { id });
  assert.equal(g.ask.thread.id, "t1"); assert.equal(g.ask.thread.key, `change:${id}`);
  assert.equal(g.ask.thread.newest.proposal.rule.id, PROBE.id);
  E.T("drawing_template_changes").find((c) => c.id === id).rev += 1;
  const m = await E.ok("getDrawingTemplateSandbox", { id });
  assert.deepEqual(m.ask, { thread: null, moved: "sandbox changed" });
  // Review fix: once the thread is closed on the server (here by a hand edit), the page is told the cause for that thread.
  const sb = E.T("drawing_template_changes").find((c) => c.id === id);
  await E.ok("applyDrawingTemplateOps", { id, rev: sb.rev, ops: [{ op: "add_rule", rule: RULE }] });
  const c = await E.ok("getDrawingTemplateSandbox", { id });
  assert.equal(c.ask.thread, null); assert.equal(c.ask.moved, null);
  assert.deepEqual(c.ask.closed, { thread_id: "t1", reason: "moved", moved: "sandbox changed" });
  const s = await E.ok("getDrawingSpecTurnState", { change_id: id, turn_id: "t1" });
  assert.equal(s.state, "answered");
  assert.equal((await E.call("getDrawingSpecTurnState", { change_id: "other", turn_id: "t1" })).status, 404);
});
