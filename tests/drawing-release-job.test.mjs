// Release facts on paper (DRAWING_CONTROLS §5 step 3, STEP3 contract §1, §8.2, §8.3): an issue whose render
// stamped its facts (title-block form 2) is released by a short `release` job; the row stays a draft until
// finishDrawingRender, which writes released_at = the request's time, the stamped file and its sha, and the
// SUPERSEDED copy beside the issue it replaces. Hand uploads and issues drawn before step 3 flip as before.
// Handler-level: portal-api under node against the in-memory database (tests/helpers/portal-api-sim.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeDb, loadPortalApi, canRunTs } from "./helpers/portal-api-sim.mjs";

const ORG = "11111111-1111-4111-8111-111111111111";
const D1 = "00000000-0000-4000-8000-0000000000d1";
const HEX = (c) => c.repeat(64);
const API_SRC = readFileSync(new URL("../supabase/functions/portal-api/index.ts", import.meta.url), "utf8");
const RUSHROOM = { role: "rushroom", uid: "u1", email: "mq@rushroom.se", org: ORG };
const STAMP = { article: "RR-202609-G26N4P8A", hand: "left", twin: null, why: "Move the pin row 32 up", why_more: 0,
  url: `https://engineeringcompliance.netlify.app/?d=${D1}&i=B`, dl_sha8: "1a2b3c4d", status: "draft" };

/** d1: Issue A released (a file, its sha), Issue B a draft drawn by render J-B. `form` 2 = stamped at render.
 *  `checked`: J-B was drawn after step 7 and carries its overlaps (none); false = drawn before overlap checks. */
function seed({ T, now }, { form = 2, bHandUpload = false, aFile = "drawings/d1/a.pdf", aStamped = false, checked = true } = {}) {
  const org = (r) => ({ organization_id: ORG, ...r });
  T("users").push({ id: "u1", email: "mq@rushroom.se", name: "Mathias Q" });
  T("bom_components").push(org({ id: "c1", part_number: "RR-202609-G26N4P8A", name: "Side Panel Left" }));
  T("drawings").push(org({ id: D1, drawing_number: "RR-D-12", title: "Side Panel Left", owner_component_id: "c1", current_revision_id: "rB", drawing_type: "engineering", status: "draft", hand: "left", twin_drawing_id: null }));
  T("drawing_revisions").push(org({ id: "rA", drawing_id: D1, revision: "A", status: "released", storage_path: aFile, file_name: "RR-D-12 Issue A.pdf", pdf_sha256: HEX("a"), released_at: "2026-11-01T10:00:00Z", created_at: now() }));
  if (aStamped) {
    // Issue A was drawn on form 2 and released through a release job: its file prints Approved, no watermark.
    T("drawing_revisions").find((r) => r.id === "rA").render_job_id = "J-A";
    T("drawing_render_jobs").push(org({ id: "J-A", mode: "issue", drawing_id: D1, issue: "A", status: "done", component_id: "c1", requested_at: now(),
      result: { title_block_form: 2, stamp: { ...STAMP }, pdf_clean_sha256: HEX("9"), artifacts: { pdf: `drawings/${D1}/renders/J-A/RR-D-12 Issue A.pdf` } } }));
  }
  T("drawing_revisions").push(org({ id: "rB", drawing_id: D1, revision: "B", status: "draft", storage_path: `drawings/${D1}/renders/J-B/RR-D-12 Issue B.draft.pdf`, file_name: "RR-D-12 Issue B.pdf", pdf_sha256: HEX("d"), render_job_id: bHandUpload ? null : "J-B",
    // A hand upload pins nothing (insertDrawingRevision): with a pin and no render it would read as a deleted render (step 7).
    dimension_list_sha256: bHandUpload ? null : HEX("1"), created_at: now() }));
  T("drawing_render_jobs").push(org({ id: "J-B", mode: "issue", drawing_id: D1, issue: "B", status: "done", component_id: "c1", requested_at: now(),
    result: { title_block_form: form === 2 ? 2 : undefined, stamp: form === 2 ? { ...STAMP } : undefined, pdf_clean_sha256: form === 2 ? HEX("c") : undefined,
      artifacts: { pdf: `drawings/${D1}/renders/J-B/RR-D-12 Issue B.pdf`, pdf_draft: `drawings/${D1}/renders/J-B/RR-D-12 Issue B.draft.pdf` },
      ...(checked ? { text_overlaps: [], text_overlaps_n: 0 } : {}) } }));
}

async function setup(opts) {
  const f = makeDb();
  seed(f, opts);
  const call = await loadPortalApi(f.db, RUSHROOM);
  const ok = async (action, body) => { const r = await call(action, body); assert.equal(r.status, 200, `${action}: ${r.status} ${r.error}`); return r; };
  return { ...f, call, ok, row: (id) => f.T("drawing_revisions").find((r) => r.id === id) };
}

const release = (c) => c.call("setDrawingRevisionStatus", { drawing_revision_id: "rB", status: "released" });

/** The worker's side of a release job: claim it, then finish it with the two stamped files. */
async function workRelease(c, { superseded = true, result = null } = {}) {
  const polled = await c.ok("pollDrawingRenderJob", { agent: "test worker" });
  const j = polled.job;
  assert.equal(j.mode, "release");
  const dir = `drawings/${D1}/renders/${j.job_id}/`;
  const res = result || {
    released: { storage_path: `${dir}RR-D-12 Issue B.pdf`, sha256: HEX("e"), file_name: "RR-D-12 Issue B.pdf" },
    superseded: superseded ? { storage_path: `${dir}RR-D-12 Issue A SUPERSEDED.pdf`, sha256: HEX("f"), file_name: "RR-D-12 Issue A SUPERSEDED.pdf" } : null,
    drawset_version: "test",
  };
  return { job: j, fin: await c.call("finishDrawingRender", { job_id: j.job_id, result: res }) };
}

test("a form-2 issue is released by a job: the row stays a draft, the poll hands the worker the clean PDF, the frozen facts and Approved", { skip: !canRunTs && "this node cannot import .ts files" }, async () => {
  const c = await setup();
  const r = await release(c);
  assert.equal(r.status, 200, r.error);
  assert.equal(r.queued, true);
  assert.equal(r.status, 200);
  assert.equal(c.row("rB").status, "draft", "the row is untouched until the job finishes");
  assert.equal(c.row("rA").status, "released");
  const job = c.T("drawing_render_jobs").find((j) => j.id === r.job_id);
  assert.equal(job.mode, "release");
  assert.equal(job.revision_id, "rB");
  assert.deepEqual(job.params, { storage_path: c.row("rB").storage_path, render_job_id: "J-B", prior_revision_id: "rA",
    approved: { name: "Mathias Q", date: job.requested_at.slice(0, 10) } });
  assert.deepEqual(job.steps.map((s) => [s.key, s.status]), [["claim", "pending"], ["download", "pending"], ["render", "skipped"],
    ["verify", "skipped"], ["stamp", "pending"], ["upload", "pending"], ["register", "pending"]]);
  // Asked again while it runs: refused with the issue's words.
  const again = await release(c);
  assert.equal(again.status, 409);
  assert.equal(again.error, "Issue B is being released");
  // The worker claims it.
  const p = await c.ok("pollDrawingRenderJob", { agent: "test worker" });
  assert.equal(p.job.mode, "release");
  assert.equal(p.job.issue, "B");
  assert.equal(p.job.file_name, "RR-D-12 Issue B.pdf");
  assert.deepEqual(p.job.base, { url: `https://signed.example/drawings/${D1}/renders/J-B/RR-D-12 Issue B.pdf`, sha256: HEX("c") });
  assert.deepEqual(p.job.stamp, { ...STAMP, status: "released", approved: job.params.approved });
  assert.deepEqual(p.job.supersede, { revision_id: "rA", issue: "A", url: "https://signed.example/drawings/d1/a.pdf", sha256: HEX("a"), file_name: "RR-D-12 Issue A SUPERSEDED.pdf" });
});

test("finish: released_at is the request's time, the stamped file and its sha land on the row, the prior issue keeps its file and gets the SUPERSEDED copy", { skip: !canRunTs && "this node cannot import .ts files" }, async () => {
  const c = await setup();
  const r = await release(c);
  const requestedAt = c.T("drawing_render_jobs").find((j) => j.id === r.job_id).requested_at;
  const { job, fin } = await workRelease(c);
  assert.equal(fin.status, 200, fin.error);
  const b = c.row("rB"), a = c.row("rA");
  assert.equal(b.status, "released");
  assert.equal(b.released_at, requestedAt, "released_at = the request time, not the finish");
  assert.equal(b.released_by, "u1");
  assert.equal(b.storage_path, `drawings/${D1}/renders/${job.job_id}/RR-D-12 Issue B.pdf`);
  assert.equal(b.pdf_sha256, HEX("e"));
  assert.equal(a.status, "superseded");
  assert.equal(a.storage_path, "drawings/d1/a.pdf", "the released file is never rewritten");
  assert.equal(a.pdf_sha256, HEX("a"));
  assert.equal(a.superseded_storage_path, `drawings/${D1}/renders/${job.job_id}/RR-D-12 Issue A SUPERSEDED.pdf`);
  assert.equal(a.superseded_pdf_sha256, HEX("f"));
  const done = c.T("drawing_render_jobs").find((j) => j.id === job.job_id);
  assert.equal(done.status, "done");
  assert.equal(done.result.mode, "release");
  assert.equal(done.result.superseded_revision, "A");
  assert.equal(c.T("drawings")[0].current_revision_id, "rB");
  // drawingFileUrl: the superseded copy for Rushroom.
  const url = await c.ok("drawingFileUrl", { drawing_revision_id: "rA" });
  assert.match(url.url, /Issue A SUPERSEDED\.pdf$/);
});

test("finish is refused when the issue moved: no longer current, no longer a draft, another file; a file outside the job's folder", { skip: !canRunTs && "this node cannot import .ts files" }, async () => {
  for (const [label, mutate, words] of [
    ["another file", (c) => { c.row("rB").storage_path = `drawings/${D1}/other.pdf`; }, "Issue B changed while it was being released; release it again"],
    ["not a draft", (c) => { c.row("rB").status = "released"; }, "Issue B is no longer a draft"],
    ["not current", (c) => { c.T("drawing_revisions").push({ organization_id: ORG, id: "rC", drawing_id: D1, revision: "C", status: "draft", created_at: "2026-11-30T00:00:00Z" }); }, "Issue B is no longer the current issue"],
  ]) {
    const c = await setup();
    await release(c);
    const polled = await c.ok("pollDrawingRenderJob", { agent: "test worker" });
    mutate(c);
    const dir = `drawings/${D1}/renders/${polled.job.job_id}/`;
    const fin = await c.call("finishDrawingRender", { job_id: polled.job.job_id, result: {
      released: { storage_path: `${dir}RR-D-12 Issue B.pdf`, sha256: HEX("e"), file_name: "RR-D-12 Issue B.pdf" }, superseded: null } });
    const job = c.T("drawing_render_jobs").find((j) => j.id === polled.job.job_id);
    assert.equal(job.status, "failed", label);
    assert.equal(job.error, words, label);
    assert.equal(c.row("rA").status, "released", `${label}: the prior issue stays released`);
    assert.notEqual(c.row("rB").pdf_sha256, HEX("e"), `${label}: the stamped file is not taken`);
    void fin;
  }
  const c = await setup();
  await release(c);
  const { fin } = await workRelease(c, { result: { released: { storage_path: `drawings/${D1}/renders/J-B/x.pdf`, sha256: HEX("e"), file_name: "x.pdf" } } });
  const job = c.T("drawing_render_jobs").find((j) => j.mode === "release");
  assert.equal(job.status, "failed");
  assert.equal(job.error, "the released file is not under this release's folder");
  assert.equal(c.row("rB").status, "draft");
  void fin;
});

test("hand uploads and unstamped (form 1) issues flip at once, unstamped, as before; one drawn before step 7 is refused", { skip: !canRunTs && "this node cannot import .ts files" }, async () => {
  // Step 7 (D5): a form-1 render from before step 3 also predates the overlap check, so it no longer flips.
  const old = await setup({ form: 1, checked: false });
  const refused = await release(old);
  assert.equal(refused.status, 409);
  assert.equal(refused.error, "Issue B was drawn before overlap checks; render it again before release");
  assert.equal(old.row("rB").status, "draft");
  for (const opts of [{ bHandUpload: true }, { bHandUpload: true, checked: false }, { form: 1 }]) {
    const c = await setup(opts);
    const r = await release(c);
    assert.equal(r.status, 200, r.error);
    assert.equal(r.queued, undefined);
    assert.equal(r.status, 200);
    assert.equal(c.row("rB").status, "released");
    assert.equal(c.row("rA").status, "superseded");
    assert.equal(c.row("rA").superseded_storage_path, undefined);
    assert.equal(c.T("drawing_render_jobs").filter((j) => j.mode === "release").length, 0);
  }
});

test("a render, Keep and a second release are refused while a release is open; the release waits for a running render", { skip: !canRunTs && "this node cannot import .ts files" }, async () => {
  const c = await setup();
  c.T("drawing_render_jobs").push({ organization_id: ORG, id: "J-run", mode: "iterate", drawing_id: D1, issue: "B", status: "running", requested_at: new Date().toISOString(), claimed_at: new Date().toISOString(), steps: [],
    spec_patch_id: "p1", replaces_revision_id: "rB", result: { artifacts: { pdf: `drawings/${D1}/renders/J-run/cand.pdf` } } });
  const busy = await release(c);
  assert.equal(busy.status, 409);
  assert.equal(busy.error, "A render of this drawing is running; release it after that");
  c.T("drawing_render_jobs").find((j) => j.id === "J-run").status = "done";
  const r = await release(c);
  assert.equal(r.queued, true);
  const keep = await c.call("acceptDrawingIteration", { job_id: "J-run" });
  assert.equal(keep.status, 409);
  assert.equal(keep.error, "Issue B is being released");
  // A render of the drawing meets the same words (static: a full render request needs a CAD revision and a spec).
  const req = API_SRC.slice(API_SRC.indexOf('action === "requestDrawingRender"'), API_SRC.indexOf('action === "requestDrawingRender"') + 12000);
  assert.match(req, /if \(openJobs!\[0\]\.mode === "release"\) return json\(\{ error: `Issue \$\{openJobs!\[0\]\.issue\} is being released`/);
});

test("the releasing user needs a name or an email: else the release is refused with the words", { skip: !canRunTs && "this node cannot import .ts files" }, async () => {
  const c = await setup();
  Object.assign(c.T("users")[0], { name: null, email: null });
  const r = await release(c);
  assert.equal(r.status, 400);
  assert.equal(r.error, "The releasing user has no name or email");
  assert.equal(c.T("drawing_render_jobs").filter((j) => j.mode === "release").length, 0);
});

test("previewRelease: the job plan, the Printed facts and a warning when a frozen fact moved", { skip: !canRunTs && "this node cannot import .ts files" }, async () => {
  const c = await setup();
  const p = await c.ok("previewRelease", { kind: "drawing", revision_id: "rB" });
  assert.equal(p.stamp, "job");
  assert.equal(p.printed.article, STAMP.article);
  assert.equal(p.printed.hand_line, "Left");
  assert.equal(p.printed.why, STAMP.why);
  assert.equal(p.printed.approved.name, "Mathias Q");
  c.T("bom_components")[0].part_number = "RR-202611-NEW";
  const moved = await c.ok("previewRelease", { kind: "drawing", revision_id: "rB" });
  assert.deepEqual(moved.stamp_facts_changed, ["article"]);
  assert.ok((moved.warnings || []).some((w) => (w.code || w) === "stamp_facts_changed"), JSON.stringify(moved.warnings));
  const legacy = await setup({ form: 1 });
  assert.equal((await legacy.ok("previewRelease", { kind: "drawing", revision_id: "rB" })).stamp, "flip");
});

test("static: the release dispatch, the guard before the write, the superseded copy for Rushroom only", () => {
  const rel = API_SRC.slice(API_SRC.indexOf('action === "setDrawingRevisionStatus"'));
  assert.match(rel, /const plan = releasePlan\(/);
  assert.match(rel, /if \(plan\.plan === "job"\)/);
  const file = API_SRC.slice(API_SRC.indexOf('action === "drawingFileUrl"'), API_SRC.indexOf('action === "drawingFileUrl"') + 4000);
  // A supplier leaves through issueSupplierFile (released issues only) before the superseded copy is looked at.
  assert.ok(file.indexOf("issueSupplierFile(") > 0 && file.indexOf("issueSupplierFile(") < file.indexOf("superseded_storage_path"),
    "the superseded copy is served to Rushroom only");
  assert.match(file, /const superseded = rev\.status === "superseded" && rev\.superseded_storage_path;/);
});

test("a flip over a stamped issue still marks it: a supersede-only job stamps its SUPERSEDED copy, nothing else", { skip: !canRunTs && "this node cannot import .ts files" }, async () => {
  for (const opts of [{ bHandUpload: true, aStamped: true }, { form: 1, aStamped: true }]) {
    const c = await setup(opts);
    const r = await release(c);
    assert.equal(r.status, 200, r.error);
    assert.equal(r.queued, undefined, "the release itself flips at once");
    assert.equal(c.row("rB").status, "released");
    assert.equal(c.row("rA").status, "superseded");
    const job = c.T("drawing_render_jobs").find((j) => j.mode === "release");
    assert.ok(job, "a job is queued for A's SUPERSEDED copy");
    assert.equal(r.superseded_copy_job_id, job.id);
    assert.deepEqual(job.params, { supersede_only: true, prior_revision_id: "rA" });
    const p = await c.ok("pollDrawingRenderJob", { agent: "test worker" });
    assert.equal(p.job.supersede_only, true);
    assert.equal(p.job.base, null);
    assert.equal(p.job.stamp, null);
    assert.deepEqual(p.job.supersede, { revision_id: "rA", issue: "A", url: "https://signed.example/drawings/d1/a.pdf", sha256: HEX("a"), file_name: "RR-D-12 Issue A SUPERSEDED.pdf" });
    const dir = `drawings/${D1}/renders/${p.job.job_id}/`;
    // A released file is never taken from this job.
    const bad = await c.call("finishDrawingRender", { job_id: p.job.job_id, result: {
      released: { storage_path: `${dir}x.pdf`, sha256: HEX("e"), file_name: "x.pdf" },
      superseded: { storage_path: `${dir}RR-D-12 Issue A SUPERSEDED.pdf`, sha256: HEX("f"), file_name: "RR-D-12 Issue A SUPERSEDED.pdf" } } });
    void bad;
    assert.equal(c.T("drawing_render_jobs").find((j) => j.id === p.job.job_id).status, "failed");
    assert.equal(c.row("rA").superseded_storage_path, undefined);
    // Again, properly.
    const r2 = c.T("drawing_render_jobs").find((j) => j.id === p.job.job_id);
    Object.assign(r2, { status: "requested", error: null, claimed_at: null, claimed_by: null, steps: job.steps });
    const p2 = await c.ok("pollDrawingRenderJob", { agent: "test worker" });
    const fin = await c.call("finishDrawingRender", { job_id: p2.job.job_id, result: {
      released: null, superseded: { storage_path: `${dir}RR-D-12 Issue A SUPERSEDED.pdf`, sha256: HEX("f"), file_name: "RR-D-12 Issue A SUPERSEDED.pdf" } } });
    assert.equal(fin.status, 200, fin.error);
    assert.equal(c.T("drawing_render_jobs").find((j) => j.id === p2.job.job_id).status, "done");
    assert.equal(c.row("rA").superseded_storage_path, `${dir}RR-D-12 Issue A SUPERSEDED.pdf`);
    assert.equal(c.row("rA").storage_path, "drawings/d1/a.pdf", "the released file is never rewritten");
    assert.equal(c.row("rB").storage_path, `drawings/${D1}/renders/J-B/RR-D-12 Issue B.draft.pdf`, "the flipped issue is untouched");
    const url = await c.ok("drawingFileUrl", { drawing_revision_id: "rA" });
    assert.match(url.url, /Issue A SUPERSEDED\.pdf$/);
  }
});

test("a release job whose worker could not mark the prior file stands: the prior is superseded without a copy, and the reason is kept", { skip: !canRunTs && "this node cannot import .ts files" }, async () => {
  const c = await setup({ aFile: "drawings/d1/a4-scan.pdf" });
  await release(c);
  const { job, fin } = await workRelease(c, { result: null, superseded: false });
  void job;
  assert.equal(fin.status, 200, fin.error);
  const done = c.T("drawing_render_jobs").find((j) => j.mode === "release");
  assert.equal(done.status, "done");
  assert.equal(c.row("rB").status, "released");
  assert.equal(c.row("rA").status, "superseded");
  assert.equal(c.row("rA").superseded_storage_path, undefined);
  const c2 = await setup({ aFile: "drawings/d1/a4-scan.pdf" });
  await release(c2);
  const polled = await c2.ok("pollDrawingRenderJob", { agent: "test worker" });
  const dir = `drawings/${D1}/renders/${polled.job.job_id}/`;
  const fin2 = await c2.call("finishDrawingRender", { job_id: polled.job.job_id, result: {
    released: { storage_path: `${dir}RR-D-12 Issue B.pdf`, sha256: HEX("e"), file_name: "RR-D-12 Issue B.pdf" },
    superseded: null, superseded_error: "stamp: cannot read the PDF (x)" } });
  assert.equal(fin2.status, 200, fin2.error);
  assert.equal(c2.T("drawing_render_jobs").find((j) => j.mode === "release").result.superseded_error, "stamp: cannot read the PDF (x)");
});
