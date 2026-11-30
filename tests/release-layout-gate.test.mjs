// Overlaps at Release (DRAWING_CONTROLS §5 step 7, STEP7 contract §3): an engine-drawn issue whose sheets print one
// text over another is refused at Release, never at Draft. The words (drawing-spec-core OVERLAP_WORDS), the gate
// (release-stamp-core layoutGate), the bound the portal keeps (render-job-core boundTextOverlaps), the four places
// portal-api asks (the release request, previewRelease, the release job's claim, getDrawingSpec) and the rail.
// Pure, then handler-level against the in-memory database (tests/helpers/portal-api-sim.mjs), then static.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { layoutGate } from "../supabase/functions/_shared/release-stamp-core.mjs";
import { boundTextOverlaps } from "../supabase/functions/_shared/render-job-core.mjs";
import { OVERLAP_WORDS, overlapRefusal, textOverlapLines } from "../supabase/functions/_shared/drawing-spec-core.mjs";
import { makeDb, loadPortalApi, canRunTs } from "./helpers/portal-api-sim.mjs";

const API = readFileSync(new URL("../supabase/functions/portal-api/index.ts", import.meta.url), "utf8");
const APP = readFileSync(new URL("../assets/app.js", import.meta.url), "utf8");
const HEX = (c) => c.repeat(64);
const O = (sheet, a, b) => ({ sheet, a, b });
const CC = O(3, "c/c 96", "35 ±0.2");
const done = (result, id = "j") => ({ id, status: "done", result });
const rendered = (over = {}) => ({ revision: "F", render_job_id: "j", dimension_list_sha256: HEX("1"), geometry_sha256: null, spec_version_id: null, ...over });

// ---------------------------------------------------------------------------
// Pure
// ---------------------------------------------------------------------------

test("the words: sheet, then the text drawn over, then the one under it", () => {
  assert.equal(OVERLAP_WORDS.line(CC), "sheet 3: '35 ±0.2' prints over 'c/c 96'");
  assert.equal(OVERLAP_WORDS.more(4), "+4 more");
  assert.equal(OVERLAP_WORDS.unchecked("F"), "Issue F was drawn before overlap checks; render it again before release");
  assert.equal(OVERLAP_WORDS.unreadable("F"), "Issue F's render cannot be read; render it again before release");
  assert.equal(OVERLAP_WORDS.gone("F"), "Issue F's render record is gone; render it again before release");
});

test("layoutGate, in order: hand upload skipped, record gone, unreadable four ways, unchecked, ok, overlaps", () => {
  // 1. no render, no pins: a hand upload, never checked.
  assert.deepEqual(layoutGate({ rev: { revision: "A", render_job_id: null, dimension_list_sha256: null, geometry_sha256: null, spec_version_id: null } }), { skip: true });
  // 2. no render, a pin: the job row was deleted (render_job_id SET NULL).
  for (const k of ["dimension_list_sha256", "geometry_sha256", "spec_version_id"]) {
    assert.deepEqual(layoutGate({ rev: { revision: "F", render_job_id: null, [k]: "x" } }), { error: OVERLAP_WORDS.gone("F"), state: "gone" }, k);
  }
  // 3. unreadable: missing, another job, not done, no result object.
  const unreadable = { error: OVERLAP_WORDS.unreadable("F"), state: "unreadable" };
  assert.deepEqual(layoutGate({ rev: rendered(), renderJob: null }), unreadable);
  assert.deepEqual(layoutGate({ rev: rendered(), renderJob: done({ text_overlaps: [] }, "other") }), unreadable);
  assert.deepEqual(layoutGate({ rev: rendered(), renderJob: { id: "j", status: "failed", result: { text_overlaps: [] } } }), unreadable);
  assert.deepEqual(layoutGate({ rev: rendered(), renderJob: done(null) }), unreadable);
  // 4. drawn before step 7: no list (absent or not an array) is unknown, never "none".
  const unchecked = { error: OVERLAP_WORDS.unchecked("F"), state: "unchecked" };
  assert.deepEqual(layoutGate({ rev: rendered(), renderJob: done({ pages: 3 }) }), unchecked);
  assert.deepEqual(layoutGate({ rev: rendered(), renderJob: done({ text_overlaps: null, text_overlaps_n: 0 }) }), unchecked);
  assert.deepEqual(layoutGate({ rev: rendered(), renderJob: done({ text_overlaps: {} }) }), unchecked);
  // 5. checked, none.
  assert.deepEqual(layoutGate({ rev: rendered(), renderJob: done({ text_overlaps: [], text_overlaps_n: 0 }) }), { ok: true, state: "ok" });
  // 6. overlaps: the words.
  assert.deepEqual(layoutGate({ rev: rendered(), renderJob: done({ text_overlaps: [CC], text_overlaps_n: 1 }) }),
    { error: "sheet 3: '35 ±0.2' prints over 'c/c 96'", state: "overlaps", lines: ["sheet 3: '35 ±0.2' prints over 'c/c 96'"], more: 0 });
  // No letter: "?".
  assert.equal(layoutGate({ rev: rendered({ revision: null }), renderJob: done({}) }).error, OVERLAP_WORDS.unchecked("?"));
});

test("the refusal names three overlaps, then +R more counting both the deduped rest and the engine's own overflow", () => {
  const five = [1, 2, 3, 4, 5].map((i) => O(2, `a${i}`, `b${i}`));
  const o = textOverlapLines({ text_overlaps: five, text_overlaps_n: 9 });
  assert.equal(o.checked, true);
  assert.equal(o.lines.length, 5);
  assert.equal(o.more, 4, "9 counted, 5 sent");
  assert.equal(overlapRefusal(o), "sheet 2: 'b1' prints over 'a1'; sheet 2: 'b2' prints over 'a2'; sheet 2: 'b3' prints over 'a3' (+6 more)");
  // Fewer than three named, more counted by the engine: still said.
  assert.equal(overlapRefusal(textOverlapLines({ text_overlaps: [CC], text_overlaps_n: 2 })), "sheet 3: '35 ±0.2' prints over 'c/c 96' (+1 more)");
  assert.equal(overlapRefusal(textOverlapLines({ text_overlaps: [CC, O(2, "x", "y")] })), "sheet 3: '35 ±0.2' prints over 'c/c 96'; sheet 2: 'y' prints over 'x'");
  assert.equal(overlapRefusal({ lines: [], more: 3 }), null);
  // Over 40 distinct: 40 lines, the rest in more.
  const many = Array.from({ length: 45 }, (_, i) => O(1, `a${i}`, `b${i}`));
  const m = textOverlapLines({ text_overlaps: many, text_overlaps_n: 45 });
  assert.equal(m.lines.length, 40);
  assert.equal(m.more, 5);
});

test("dedupe on the exact triple; entries without a sheet dropped; unchecked is not empty", () => {
  const o = textOverlapLines({ text_overlaps: [CC, { ...CC }, O(2, "c/c 96", "35 ±0.2"), null, "x", { a: "1", b: "2" }, { sheet: "", a: "1", b: "2" }], text_overlaps_n: 3 });
  assert.deepEqual(o.lines, ["sheet 3: '35 ±0.2' prints over 'c/c 96'", "sheet 2: '35 ±0.2' prints over 'c/c 96'"]);
  assert.equal(o.more, 0, "n below the raw length adds nothing");
  assert.deepEqual(textOverlapLines({}), { checked: false, lines: [], more: 0 });
  assert.deepEqual(textOverlapLines(null), { checked: false, lines: [], more: 0 });
});

test("drawn before step 7: a stored layout.overlaps list is read in place of text_overlaps (owner 2026-11-30); a count only when 0", () => {
  // A composed (guarded) render from before step 7: the padded list the engine already stored.
  const old = { layout: { sheets: [{ sheet: 3, fits: true }], overlaps: [CC] } };
  assert.deepEqual(textOverlapLines(old), { checked: true, lines: ["sheet 3: '35 ±0.2' prints over 'c/c 96'"], more: 0 });
  assert.deepEqual(layoutGate({ rev: rendered(), renderJob: done(old) }),
    { error: "sheet 3: '35 ±0.2' prints over 'c/c 96'", state: "overlaps", lines: ["sheet 3: '35 ±0.2' prints over 'c/c 96'"], more: 0 });
  // Clean: released without a new render (no letter spent).
  assert.deepEqual(layoutGate({ rev: rendered(), renderJob: done({ layout: { sheets: [], overlaps: [] } }) }), { ok: true, state: "ok" });
  assert.deepEqual(layoutGate({ rev: rendered(), renderJob: done({ layout: { overlaps: 0 } }) }), { ok: true, state: "ok" });
  // A count above 0 names no texts: still unchecked. No layout (not guarded, legacy layout): unchecked.
  const unchecked = { error: OVERLAP_WORDS.unchecked("F"), state: "unchecked" };
  assert.deepEqual(layoutGate({ rev: rendered(), renderJob: done({ layout: { overlaps: 2 } }) }), unchecked);
  assert.deepEqual(layoutGate({ rev: rendered(), renderJob: done({ layout: { sheets: [] } }) }), unchecked);
  assert.deepEqual(layoutGate({ rev: rendered(), renderJob: done({ layout: null }) }), unchecked);
  // text_overlaps wins when present, even empty; a text_overlaps that is present but broken never falls back.
  assert.deepEqual(layoutGate({ rev: rendered(), renderJob: done({ text_overlaps: [], text_overlaps_n: 0, layout: { overlaps: [CC] } }) }), { ok: true, state: "ok" });
  assert.deepEqual(layoutGate({ rev: rendered(), renderJob: done({ text_overlaps: null, layout: { overlaps: [] } }) }), unchecked);
});

test("boundTextOverlaps: null when absent (never []), deduped, at most 40 entries of at most 300 characters, the engine's n", () => {
  assert.equal(boundTextOverlaps({}), null);
  assert.equal(boundTextOverlaps({ text_overlaps: null }), null);
  assert.equal(boundTextOverlaps(null), null);
  assert.deepEqual(boundTextOverlaps({ text_overlaps: [] }), { list: [], n: 0 });
  assert.deepEqual(boundTextOverlaps({ text_overlaps: [CC, { ...CC }], text_overlaps_n: 2 }), { list: [CC], n: 2 });
  const long = "x".repeat(400);
  const b = boundTextOverlaps({ text_overlaps: Array.from({ length: 60 }, (_, i) => O(1, `${long}${i}`, "y")), text_overlaps_n: 250 });
  assert.equal(b.list.length, 40);
  assert.equal(b.list[0].a.length, 300);
  assert.equal(b.n, 250);
  assert.equal(boundTextOverlaps({ text_overlaps: [CC], text_overlaps_n: "lots" }).n, 1, "no whole number: the raw length");
  assert.deepEqual(Object.keys(boundTextOverlaps({ text_overlaps: [{ ...CC, extra: 1 }] }).list[0]), ["sheet", "a", "b"]);
});

// ---------------------------------------------------------------------------
// Handler-level
// ---------------------------------------------------------------------------

const ORG = "11111111-1111-4111-8111-111111111111";
const D1 = "00000000-0000-4000-8000-0000000000d1";
const RUSHROOM = { role: "rushroom", uid: "u1", email: "mq@rushroom.se", org: ORG };
const STAMP = { article: "RR-202609-G26N4P8A", hand: "left", twin: null, why: null, why_more: 0, url: null, dl_sha8: "1a2b3c4d", status: "draft" };

/** d1: Issue A released, Issue B a draft drawn by J-B (form 2). `overlaps`: J-B's text_overlaps (null = drawn
 *  before step 7: no key at all). `hand`: B is a hand upload (no render, no pins). */
async function setup({ overlaps = [], hand = false } = {}) {
  const f = makeDb();
  const { T, now } = f;
  const org = (r) => ({ organization_id: ORG, ...r });
  T("users").push({ id: "u1", email: "mq@rushroom.se", name: "Mathias Q" });
  T("bom_components").push(org({ id: "c1", part_number: STAMP.article, name: "Side Panel Left" }));
  T("drawings").push(org({ id: D1, drawing_number: "RR-D-12", title: "Side Panel Left", owner_component_id: "c1", current_revision_id: "rB", drawing_type: "engineering", status: "draft", hand: "left", twin_drawing_id: null }));
  T("drawing_revisions").push(org({ id: "rA", drawing_id: D1, revision: "A", status: "released", storage_path: "drawings/d1/a.pdf", file_name: "RR-D-12 Issue A.pdf", pdf_sha256: HEX("a"), released_at: "2026-11-01T10:00:00Z", created_at: now() }));
  T("drawing_revisions").push(org({ id: "rB", drawing_id: D1, revision: "B", status: "draft", storage_path: `drawings/${D1}/renders/J-B/RR-D-12 Issue B.draft.pdf`, file_name: "RR-D-12 Issue B.pdf", pdf_sha256: HEX("d"),
    render_job_id: hand ? null : "J-B", dimension_list_sha256: hand ? null : HEX("1"), created_at: now() }));
  T("drawing_render_jobs").push(org({ id: "J-B", mode: "issue", drawing_id: D1, issue: "B", status: "done", component_id: "c1", requested_at: now(),
    result: { title_block_form: 2, stamp: { ...STAMP }, pdf_clean_sha256: HEX("c"),
      artifacts: { pdf: `drawings/${D1}/renders/J-B/RR-D-12 Issue B.pdf` },
      ...(overlaps === null ? {} : { text_overlaps: overlaps, text_overlaps_n: overlaps.length }) } }));
  const call = await loadPortalApi(f.db, RUSHROOM);
  const ok = async (action, body) => { const r = await call(action, body); assert.equal(r.status, 200, `${action}: ${r.status} ${r.error}`); return r; };
  return { ...f, call, ok, row: (id) => T("drawing_revisions").find((r) => r.id === id), jobs: () => T("drawing_render_jobs") };
}
const release = (c) => c.call("setDrawingRevisionStatus", { drawing_revision_id: "rB", status: "released" });
const ts = { skip: !canRunTs && "this node cannot import .ts files" };

test("Release is refused with the overlap words before anything is queued, stamped or flipped; a clean render queues", ts, async () => {
  const c = await setup({ overlaps: [CC, O(2, "37 ±0.2", "13.5 ±0.2")] });
  const r = await release(c);
  assert.equal(r.status, 409);
  assert.equal(r.error, "sheet 3: '35 ±0.2' prints over 'c/c 96'; sheet 2: '13.5 ±0.2' prints over '37 ±0.2'");
  assert.equal(c.row("rB").status, "draft");
  assert.equal(c.row("rA").status, "released");
  assert.equal(c.jobs().filter((j) => j.mode === "release").length, 0, "no release job");
  const clean = await setup({ overlaps: [] });
  assert.equal((await release(clean)).queued, true);
});

test("Release: drawn before step 7 is refused with 'render it again'; a hand upload is never checked", ts, async () => {
  const old = await setup({ overlaps: null });
  const r = await release(old);
  assert.equal(r.status, 409);
  assert.equal(r.error, "Issue B was drawn before overlap checks; render it again before release");
  const hand = await setup({ hand: true, overlaps: [CC] });
  const h = await release(hand);
  assert.equal(h.status, 200, h.error);
  assert.equal(hand.row("rB").status, "released", "a hand upload flips as before");
  // A rendered issue whose job row was deleted (render_job_id SET NULL, pins kept): its record is gone.
  const gone = await setup({ overlaps: [] });
  gone.row("rB").render_job_id = null;
  assert.equal((await release(gone)).error, "Issue B's render record is gone; render it again before release");
});

test("previewRelease: the refusal stands where Release would be, with the same words; releaseCheck speaks first", ts, async () => {
  const c = await setup({ overlaps: [CC] });
  const p = await c.ok("previewRelease", { kind: "drawing", revision_id: "rB" });
  assert.equal(p.can_release, false);
  assert.equal(p.refusal, "sheet 3: '35 ±0.2' prints over 'c/c 96'");
  assert.equal(p.refusal, (await release(c)).error, "the modal and the request say the same");
  const released = await c.ok("previewRelease", { kind: "drawing", revision_id: "rA" });
  assert.equal(released.refusal, "Issue A is already released");
  const clean = await setup({ overlaps: [] });
  const q = await clean.ok("previewRelease", { kind: "drawing", revision_id: "rB" });
  assert.equal(q.can_release, true);
  assert.equal(q.refusal, null);
});

test("the release job's claim refuses again, before any URL is signed: a job queued before the gate fails with the words", ts, async () => {
  const c = await setup({ overlaps: [] });
  const r = await release(c);
  assert.equal(r.queued, true);
  // The render's data as a render from before step 7 carries it (queued before the deploy, claimed after).
  delete c.jobs().find((j) => j.id === "J-B").result.text_overlaps;
  const p = await c.ok("pollDrawingRenderJob", { agent: "test worker" });
  assert.equal(p.job, null, "the worker gets nothing to stamp");
  const job = c.jobs().find((j) => j.id === r.job_id);
  assert.equal(job.status, "failed");
  assert.equal(job.error, "Issue B was drawn before overlap checks; render it again before release");
  assert.equal(c.row("rB").status, "draft");
  // With overlaps on the render: the same, in the overlap words.
  const d = await setup({ overlaps: [] });
  const r2 = await release(d);
  d.jobs().find((j) => j.id === "J-B").result.text_overlaps = [CC];
  await d.ok("pollDrawingRenderJob", { agent: "test worker" });
  assert.equal(d.jobs().find((j) => j.id === r2.job_id).error, "sheet 3: '35 ±0.2' prints over 'c/c 96'");
});

test("finish (iterate): the overlaps are kept bounded on the job; absent from the worker means absent here", ts, async () => {
  for (const [sent, want] of [
    [{ text_overlaps: [CC, { ...CC }, O(2, "x".repeat(400), "y")], text_overlaps_n: 3 }, { list: [CC, O(2, "x".repeat(300), "y")], n: 3 }],
    [{}, null],
  ]) {
    const c = await setup({ overlaps: [] });
    c.T("drawing_render_jobs").push({ organization_id: ORG, id: "J-it", mode: "iterate", drawing_id: D1, issue: "B", status: "running", replaces_revision_id: "rB",
      requested_at: new Date().toISOString(), claimed_at: new Date().toISOString(), steps: [] });
    const fin = await c.call("finishDrawingRender", { job_id: "J-it", file_name: "cand.pdf", sha256: HEX("e"),
      result: { ...sent, artifacts: { pdf: `drawings/${D1}/renders/J-it/cand.pdf` } } });
    assert.equal(fin.status, 200, fin.error);
    const res = c.jobs().find((j) => j.id === "J-it").result;
    if (want) {
      assert.deepEqual(res.text_overlaps, want.list);
      assert.equal(res.text_overlaps_n, want.n);
    } else {
      assert.equal("text_overlaps" in res, false);
      assert.equal("text_overlaps_n" in res, false);
    }
  }
});

test("Release: a pin read that fails refuses as 'cannot be read', never as a hand upload", ts, async () => {
  const c = await setup({ overlaps: [CC] });
  c.db.failRead = (table, cols) => (table === "drawing_revisions" && /render_job_id/.test(String(cols)) ? "read timed out" : null);
  const r = await release(c);
  assert.equal(r.status, 409);
  assert.equal(r.error, OVERLAP_WORDS.unreadable("B"));
  assert.equal(c.row("rB").status, "draft", "not flipped");
  assert.equal(c.jobs().filter((j) => j.mode === "release").length, 0);
});

test("finish (release): the gate runs again before the flip; a job claimed before the gate does not release an unchecked render", ts, async () => {
  for (const [mutate, want] of [
    [(res) => { delete res.text_overlaps; delete res.text_overlaps_n; }, OVERLAP_WORDS.unchecked("B")],
    [(res) => { res.text_overlaps = [CC]; res.text_overlaps_n = 1; }, "sheet 3: '35 ±0.2' prints over 'c/c 96'"],
  ]) {
    const c = await setup({ overlaps: [] });
    const r = await release(c);
    assert.equal(r.queued, true);
    const p = await c.ok("pollDrawingRenderJob", { agent: "test worker" });
    assert.equal(p.job.job_id, r.job_id, "claimed while the render was clean");
    mutate(c.jobs().find((j) => j.id === "J-B").result);
    const dir = `drawings/${D1}/renders/${r.job_id}/`;
    await c.call("finishDrawingRender", { job_id: r.job_id, result: {
      released: { storage_path: `${dir}RR-D-12 Issue B.pdf`, sha256: HEX("e"), file_name: "RR-D-12 Issue B.pdf" } } });
    const job = c.jobs().find((j) => j.id === r.job_id);
    assert.equal(job.status, "failed");
    assert.equal(job.error, want);
    assert.equal(c.row("rB").status, "draft", "the row stays a draft");
    assert.equal(c.row("rA").status, "released");
  }
});

test("finish (issue): the new row is current only with its pins; a Release in that moment is checked, and a lost pins write cannot unpin it", ts, async () => {
  const c = await setup({ overlaps: [] });
  c.row("rB").status = "released"; c.row("rA").status = "superseded";
  c.T("drawing_render_jobs").push({ organization_id: ORG, id: "J-C", mode: "issue", drawing_id: D1, issue: "C", status: "running",
    requested_at: new Date().toISOString(), claimed_at: new Date().toISOString(), steps: [] });
  let seen = "never";
  c.db.failWrite = (table, patch) => {
    // The moment the drawing points at the new row: what does a Release read there?
    if (table === "drawings" && patch && "current_revision_id" in patch) {
      const fresh = c.T("drawing_revisions").find((r) => r.id === patch.current_revision_id);
      seen = fresh ? (fresh.render_job_id ?? null) : "missing";
    }
    // A separate pins write after the insert, should one exist, is lost.
    if (table === "drawing_revisions" && patch && "render_job_id" in patch) return "connection reset";
    return null;
  };
  const fin = await c.call("finishDrawingRender", { job_id: "J-C", storage_path: `drawings/${D1}/renders/J-C/RR-D-12 Issue C.pdf`,
    file_name: "RR-D-12 Issue C.pdf", sha256: HEX("f"),
    result: { dimension_list_sha256: HEX("2"), text_overlaps: [CC], text_overlaps_n: 1, artifacts: { pdf: `drawings/${D1}/renders/J-C/RR-D-12 Issue C.pdf` } } });
  assert.equal(fin.status, 200, fin.error);
  assert.equal(seen, "J-C", "pinned by the insert, before it is current");
  const rC = c.T("drawing_revisions").find((r) => r.revision === "C");
  assert.equal(rC.render_job_id, "J-C");
  assert.equal(rC.dimension_list_sha256, HEX("2"));
  rC.status ??= "draft"; // the column's default in the database; the in-memory table has none
  c.db.failWrite = null;
  const r = await c.call("setDrawingRevisionStatus", { drawing_revision_id: rC.id, status: "released" });
  assert.equal(r.status, 409, r.error);
  assert.equal(r.error, "sheet 3: '35 ±0.2' prints over 'c/c 96'");
  assert.equal(rC.status, "draft");
});

test("getDrawingSpec: release_layout on a draft from its render_job_id; null for a hand upload or a released issue", ts, async () => {
  const c = await setup({ overlaps: [CC] });
  const s = await c.ok("getDrawingSpec", { drawing_id: D1 });
  assert.deepEqual(s.release_layout, { state: "overlaps", refusal: "sheet 3: '35 ±0.2' prints over 'c/c 96'", lines: ["sheet 3: '35 ±0.2' prints over 'c/c 96'"], more: 0 });
  // Not the job currentIssueRenderJob would find by letter: render_job_id names none → the record is gone.
  c.row("rB").render_job_id = null;
  assert.equal((await c.ok("getDrawingSpec", { drawing_id: D1 })).release_layout.state, "gone");
  const clean = await setup({ overlaps: [] });
  assert.equal((await clean.ok("getDrawingSpec", { drawing_id: D1 })).release_layout.state, "ok");
  const hand = await setup({ hand: true });
  assert.equal((await hand.ok("getDrawingSpec", { drawing_id: D1 })).release_layout, null);
  const rel = await setup({ overlaps: [CC] });
  rel.row("rB").status = "released";
  assert.equal((await rel.ok("getDrawingSpec", { drawing_id: D1 })).release_layout, null);
});

// ---------------------------------------------------------------------------
// Static
// ---------------------------------------------------------------------------

const block = (name) => {
  const at = API.indexOf(`if (action === "${name}")`);
  assert.ok(at > 0, name);
  const next = API.indexOf("\n  if (action === ", at + 10);
  return API.slice(at, next > 0 ? next : undefined);
};

test("static: setDrawingRevisionStatus gates before the plan, the job and the flip", () => {
  const b = block("setDrawingRevisionStatus");
  const gate = b.indexOf("layoutGate(");
  assert.ok(gate > 0);
  assert.ok(gate < b.indexOf("releasePlan("));
  assert.ok(gate < b.indexOf('insert({\n            mode: "release"'));
  assert.ok(gate < b.indexOf("releaseRevisionRow("));
  assert.match(b, /\.select\("id, storage_path, render_job_id, dimension_list_sha256, geometry_sha256, spec_version_id"\)/);
});

test("static: previewRelease asks the gate outside the never-block try blocks", () => {
  const b = block("previewRelease");
  const at = b.indexOf("releaseLayoutGate(");
  assert.ok(at > 0);
  const before = b.slice(0, at);
  assert.equal((before.match(/\btry \{/g) || []).length, (before.match(/\} catch \{/g) || []).length, "every try before it is closed");
  assert.match(b.slice(at), /verdictNow\.can_release === false \? verdictNow\s*: layout\.error \? \{ can_release: false, refusal: layout\.error \}/);
});

test("static: the release claim gates after supersede_only and before the clean PDF is signed", () => {
  const b = block("pollDrawingRenderJob");
  const gate = b.indexOf("layoutGate(");
  assert.ok(gate > b.indexOf("params.supersede_only === true"));
  assert.ok(gate < b.indexOf("createSignedUrl(res.artifacts.pdf"));
  assert.match(b, /if \("error" in gate\) return await failRelease\(gate\.error as string\);/);
});

test("static: finish keeps the bounded list; getDrawingSpec reads render_job_id, never currentIssueRenderJob", () => {
  assert.match(block("finishDrawingRender"), /const overlapsKept = boundTextOverlaps\(result\);/);
  const g = block("getDrawingSpec");
  assert.match(g, /const g = await releaseLayoutGate\(tdb, cur\.id, cur\.revision \?\? null\);/);
  const fn = API.slice(API.indexOf("async function releaseLayoutGate("), API.indexOf("// Release facts on paper"));
  assert.match(fn, /render_job_id/);
  assert.doesNotMatch(fn, /currentIssueRenderJob/);
});

test("static: the rail's Overlaps copies its neighbours (rail heading, patch lines); no confirm()", () => {
  const fn = APP.slice(APP.indexOf("function paintOverlaps()"), APP.indexOf("// ---- Patch (n)"));
  assert.match(fn, /el\("h4", \{ class: "drawing-rail-h is-warn" \}/);
  assert.match(fn, /class: "dr-patch-line"/);
  assert.match(fn, /spec\?\.release_layout/);
  assert.doesNotMatch(fn, /confirm\(/);
  assert.match(APP, /paintUnmatched\(\); paintOverlaps\(\);/);
  assert.match(APP, /nodes: \[\.\.\.dimsNodes, unmatchedSlot, overlapSlot, patchSlot, specSlot\]/);
});

test("static: the iterate compare strip shows the candidate's overlaps before Keep, in Release's words, after Unmatched overrides", () => {
  const at = APP.indexOf("// Step 7: the candidate's overlaps");
  assert.ok(at > 0, "the strip reads the candidate's overlaps");
  const strip = APP.slice(at, APP.indexOf("paintUnmatched(); paintOverlaps();", at));
  // The same core function the rail and the refusal use, on the candidate job's own result; unchecked shows nothing.
  assert.match(strip, /const ov = specCore\(\)\?\.textOverlapLines \? specCore\(\)\.textOverlapLines\(result\) : \{ checked: false, lines: \[\], more: 0 \};/);
  assert.match(strip, /const overlapLines = ov\.checked \? ov\.lines : \[\];/);
  const paint = strip.slice(strip.indexOf("setChildren(strip,"));
  const heading = paint.indexOf("overlapLines.length ? el(\"div\", { class: \"is-warn\" }, `Overlaps (${overlapLines.length + ov.more})`) : null,");
  assert.ok(heading > 0, "the heading copies its neighbour in the strip");
  assert.match(paint, /\.\.\.overlapLines\.map\(\(l\) => el\("div", \{ class: "dr-patch-line" \}, el\("span", \{ class: "is-warn" \}, l\)\)\)/);
  assert.match(paint, /ov\.more > 0 \? el\("div", \{ class: "dr-patch-line" \}, el\("span", \{ class: "is-warn" \}, `\+\$\{ov\.more\} more`\)\) : null/);
  assert.ok(paint.indexOf("`Unmatched overrides (${unmatched.length})`") < heading, "after Unmatched overrides");
  assert.ok(heading < paint.indexOf('el("div", { class: "dr-strip-actions" }, buttons)'), "before Keep");
  assert.doesNotMatch(strip, /confirm\(/);
});
