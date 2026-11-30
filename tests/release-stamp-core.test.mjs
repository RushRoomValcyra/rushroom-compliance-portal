// release-stamp-core.mjs (DRAWING_CONTROLS §5 step 3, STEP3 contract §3, §4, §8.2): the pure rules behind the
// release facts on paper — the issue's "why", the stamp facts frozen at render, the Approved cell, the release
// plan (job or flip), the finish guard, the QR URL and the check line.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as R from "../supabase/functions/_shared/release-stamp-core.mjs";

const D = "00000000-0000-4000-8000-0000000000d1";
const HEX = "c".repeat(64);

test("issueUrl: the portal origin, the drawing id and the issue letter; nothing else", () => {
  assert.equal(R.PORTAL_ORIGIN, "https://engineeringcompliance.netlify.app");
  assert.equal(R.issueUrl(D, "b"), `https://engineeringcompliance.netlify.app/?d=${D}&i=B`);
  assert.equal(R.issueUrl("", "B"), null);
  assert.equal(R.issueUrl(D, ""), null);
});

test("cutWhy: at most 200 code points, cut at a space with …", () => {
  assert.equal(R.cutWhy("  Move   the pin row  "), "Move the pin row");
  assert.equal(R.cutWhy(""), null);
  const exact = "a".repeat(200);
  assert.equal(R.cutWhy(exact), exact);
  const long = `${"word ".repeat(60)}end`;
  const cut = R.cutWhy(long);
  assert.ok([...cut].length <= 200, [...cut].length);
  assert.ok(cut.endsWith("…"));
  assert.ok(!cut.endsWith(" …"));
  // Code points, not UTF-16 units: an emoji counts once.
  const wide = "😀".repeat(201);
  assert.equal([...R.cutWhy(wide)].length, 200);
});

test("whyChain stops before the previous issue's patch and survives a cycle or a gap", () => {
  const rows = [{ id: "p1", parent_id: null }, { id: "p2", parent_id: "p1" }, { id: "p3", parent_id: "p2" }, { id: "p4", parent_id: "p3" }];
  assert.deepEqual(R.whyChain(rows, "p4", "p2").map((r) => r.id), ["p4", "p3"]);
  assert.deepEqual(R.whyChain(rows, "p4", null).map((r) => r.id), ["p4", "p3", "p2", "p1"]);
  assert.deepEqual(R.whyChain([{ id: "a", parent_id: "b" }, { id: "b", parent_id: "a" }], "a", null).map((r) => r.id), ["a", "b"]);
  assert.deepEqual(R.whyChain([{ id: "a", parent_id: "gone" }], "a", null).map((r) => r.id), ["a"]);
  assert.deepEqual(R.whyChain(rows, null, null), []);
});

test("issueWhy: the newest dialogue request; discarded and failed skipped; why_more counts the rest; the template request only as a fallback", () => {
  const d = (prompt, status = "applied") => ({ origin: "dialogue", prompt, status });
  assert.deepEqual(R.issueWhy([d("Move the pin row 32 up"), d("Add a c/c"), d("older")], "the template change"), { why: "Move the pin row 32 up", why_more: 2 });
  assert.deepEqual(R.issueWhy([d("gone", "discarded"), d("broken", "failed"), { origin: "page", prompt: "a page edit" }, d("kept")], null), { why: "kept", why_more: 0 });
  assert.deepEqual(R.issueWhy([d("  ")], "Rename depth"), { why: "Rename depth", why_more: 0 });
  assert.deepEqual(R.issueWhy([], null), { why: null, why_more: 0 });
  assert.equal([...R.issueWhy([d("x ".repeat(150))], null).why].length <= 200, true);
});

test("stampFacts: a missing fact is null; the twin only with a hand; the URL of the issue", () => {
  const full = R.stampFacts({ component: { part_number: " RR-1 " }, drawing: { id: D, hand: "right" }, twin: { drawing_number: "RR-D-13" },
    why: { why: "Move it", why_more: 3 }, issue: "C" });
  assert.deepEqual(full, { article: "RR-1", hand: "right", twin: "RR-D-13", why: "Move it", why_more: 3, url: R.issueUrl(D, "C") });
  assert.deepEqual(R.stampFacts({ drawing: { id: D, hand: null }, twin: { drawing_number: "RR-D-13" }, issue: "A" }),
    { article: null, hand: null, twin: null, why: null, why_more: 0, url: R.issueUrl(D, "A") });
  assert.deepEqual(R.stampFacts({ why: { why: "", why_more: 4 } }), { article: null, hand: null, twin: null, why: null, why_more: 0, url: null });
  assert.equal(R.handLine("left", null), "Left");
  assert.equal(R.handLine("right", "RR-D-13"), "Right, mirror RR-D-13");
  assert.equal(R.handLine(null, "RR-D-13"), null);
});

test("approvedLine: the name, else the email, else the refusal; the UTC day", () => {
  assert.deepEqual(R.approvedLine({ name: " Mathias Q ", email: "mq@rushroom.se" }, "2026-11-30T23:30:00-02:00"), { name: "Mathias Q", date: "2026-12-01" });
  assert.deepEqual(R.approvedLine({ name: "", email: "mq@rushroom.se" }, "2026-11-30T10:00:00Z"), { name: "mq@rushroom.se", date: "2026-11-30" });
  assert.deepEqual(R.approvedLine({ name: null, email: null }, "2026-11-30T10:00:00Z"), { error: R.APPROVER_MISSING });
  assert.equal(R.APPROVER_MISSING, "The releasing user has no name or email");
  assert.deepEqual(R.approvedLine(null, "2026-11-30"), { error: R.APPROVER_MISSING });
  assert.deepEqual(R.approvedLine({ name: "x" }, "not a date"), { error: "The release has no date" });
});

test("releasePlan: a job only for a done form-2 render that stamped and kept its clean PDF; supersede only a .pdf", () => {
  const rev = { id: "rB", render_job_id: "J" };
  const job = { id: "J", status: "done", result: { title_block_form: 2, stamp: {}, artifacts: { pdf: "drawings/d/renders/J/x.pdf" }, pdf_clean_sha256: HEX } };
  const prior = { id: "rA", storage_path: "drawings/d/a.PDF" };
  assert.deepEqual(R.releasePlan({ rev, renderJob: job, prior }), { plan: "job", supersede: prior });
  assert.deepEqual(R.releasePlan({ rev, renderJob: job, prior: { id: "rA", storage_path: "drawings/d/a.dwg" } }), { plan: "job", supersede: null });
  assert.deepEqual(R.releasePlan({ rev, renderJob: job, prior: null }), { plan: "job", supersede: null });
  const flip = { plan: "flip", supersede: null };
  assert.deepEqual(R.releasePlan({ rev: { id: "rB", render_job_id: null }, renderJob: job, prior }), flip, "a hand upload");
  assert.deepEqual(R.releasePlan({ rev: { ...rev, render_job_id: "other" }, renderJob: job, prior }), flip, "another render");
  for (const bad of [{ status: "failed" }, { result: { ...job.result, title_block_form: 1 } }, { result: { ...job.result, stamp: null } },
    { result: { ...job.result, artifacts: {} } }, { result: { ...job.result, pdf_clean_sha256: "abc" } }]) {
    assert.deepEqual(R.releasePlan({ rev, renderJob: { ...job, ...bad }, prior }), flip, JSON.stringify(bad));
  }
  // A flip that replaces a stamped issue (it prints Approved) still names it, for its SUPERSEDED copy.
  const stampedPrior = { id: "rA", storage_path: "drawings/d/renders/JA/a.pdf", render_job_id: "JA" };
  const priorRenderJob = { ...job, id: "JA" };
  const hand = { id: "rB", render_job_id: null };
  assert.deepEqual(R.releasePlan({ rev: hand, renderJob: null, prior: stampedPrior, priorRenderJob }), { plan: "flip", supersede: stampedPrior });
  assert.deepEqual(R.releasePlan({ rev: hand, renderJob: null, prior: stampedPrior, priorRenderJob: { ...priorRenderJob, result: { ...job.result, title_block_form: 1 } } }), flip);
  assert.deepEqual(R.releasePlan({ rev: hand, renderJob: null, prior: { ...stampedPrior, storage_path: "a.dwg" }, priorRenderJob }), flip);
  assert.equal(R.stampedRender(stampedPrior, priorRenderJob), true);
  assert.equal(R.stampedRender({ ...stampedPrior, render_job_id: "x" }, priorRenderJob), false);
});

test("releaseFinishGuard: three refusals, in words", () => {
  const row = { id: "rB", revision: "B", status: "draft", storage_path: "s", render_job_id: "J" };
  const job = { issue: "B", params: { storage_path: "s", render_job_id: "J" } };
  assert.deepEqual(R.releaseFinishGuard({ row, currentId: "rB", job }), { ok: true });
  assert.deepEqual(R.releaseFinishGuard({ row, currentId: "rC", job }), { error: "Issue B is no longer the current issue" });
  assert.deepEqual(R.releaseFinishGuard({ row: null, currentId: "rB", job }), { error: "Issue B is no longer the current issue" });
  assert.deepEqual(R.releaseFinishGuard({ row: { ...row, status: "released" }, currentId: "rB", job }), { error: "Issue B is no longer a draft" });
  assert.deepEqual(R.releaseFinishGuard({ row: { ...row, storage_path: "t" }, currentId: "rB", job }), { error: "Issue B changed while it was being released; release it again" });
  assert.deepEqual(R.releaseFinishGuard({ row: { ...row, render_job_id: "K" }, currentId: "rB", job }), { error: "Issue B changed while it was being released; release it again" });
});

test("stampFactsChanged: article, hand and twin only", () => {
  assert.deepEqual(R.stampFactsChanged({ article: "a", hand: "left", twin: null, why: "x" }, { article: "b", hand: "left", twin: "RR-D-13", why: "y" }), ["article", "twin"]);
  assert.deepEqual(R.stampFactsChanged(null, null), []);
});

test("releaseFile and releasePathOk: under drawings/<drawing>/renders/<job>/ only, a sha and a name", () => {
  const ok = { storage_path: "drawings/d1/renders/j1/x.pdf", sha256: HEX.toUpperCase(), file_name: " x.pdf " };
  assert.deepEqual(R.releaseFile(ok, "d1", "j1", "released"), { storage_path: "drawings/d1/renders/j1/x.pdf", sha256: HEX, file_name: "x.pdf" });
  assert.deepEqual(R.releaseFile({ ...ok, storage_path: "drawings/d1/renders/j2/x.pdf" }, "d1", "j1", "released"), { error: "the released file is not under this release's folder" });
  assert.deepEqual(R.releaseFile({ ...ok, storage_path: "drawings/d1/renders/j1/../x.pdf" }, "d1", "j1", "released"), { error: "the released file is not under this release's folder" });
  assert.deepEqual(R.releaseFile({ ...ok, sha256: "x" }, "d1", "j1", "superseded"), { error: "the superseded file has no sha256" });
  assert.deepEqual(R.releaseFile({ ...ok, file_name: "" }, "d1", "j1", "released"), { error: "the released file has no name" });
  assert.deepEqual(R.releaseFile(null, "d1", "j1", "released"), { error: "the release result has no released file" });
  assert.equal(R.releasePathOk("drawings/d1/renders/j1/", "d1", "j1"), false);
});

test("checkLine: the contract's line; a missing part left out; the current issue only when it differs", () => {
  assert.equal(R.checkLine({ drawing_number: "RR-D-12", issue: "F", status: "released", released_at: "2026-11-30T10:00:00Z", current_issue: "G",
    dimension_list_sha8: "1a2b3c4d", pdf_sha8: "3f9a0c1e" }), "RR-D-12 · Issue F · Released 2026-11-30 · current issue G · dl 1a2b3c4d · PDF 3f9a0c1e");
  assert.equal(R.checkLine({ drawing_number: "RR-D-12", issue: "G", status: "draft", current_issue: "G" }), "RR-D-12 · Issue G · Draft");
  assert.equal(R.checkLine({ drawing_number: "RR-D-12", issue: "E", status: "superseded", current_issue: "G" }), "RR-D-12 · Issue E · Superseded · current issue G");
  assert.equal(R.checkLine(null), "");
});

test("docs: dl is honest about display words, Q2 is declined everywhere, a flip still marks a stamped issue", async () => {
  const { readFileSync } = await import("node:fs");
  const dc = readFileSync(new URL("../docs/DRAWING_CONTROLS.md", import.meta.url), "utf8");
  const sm = readFileSync(new URL("../docs/STATUS_MODEL.md", import.meta.url), "utf8");
  const rm = readFileSync(new URL("../docs/ROADMAP.md", import.meta.url), "utf8");
  const hash = dc.slice(dc.indexOf("*The hash, honestly:*"), dc.indexOf("*The QR and the check line:*"));
  assert.doesNotMatch(hash, /printed row texts/, "dl does not cover the printed display words");
  assert.match(hash, /key-word form/);
  assert.match(hash, /does not prove the House style display words/);
  const row = (name) => dc.split("\n").find((l) => l.startsWith(`| ${name} |`)) || "";
  assert.match(row("Decimal separator"), /Declined 2026-11-30/);
  assert.doesNotMatch(row("Font"), /Polish glyphs needed/);
  for (const l of dc.split("\n").filter((x) => /Polish drawings to Postęp|decimal separator chosen by the/.test(x))) {
    assert.match(l, /declined/i, l.slice(0, 120));
  }
  assert.match(row('Change lines / issue "why"'), /at most two lines/);
  assert.match(dc, /supersede_only/);
  assert.match(sm, /supersede_only/);
  // Engine before portal: the new words must be known to the engine before the portal offers them.
  const order = rm.slice(rm.indexOf("Deploy order, engine first"));
  assert.ok(order.indexOf("engine-step3.patch") < order.indexOf("supabase db push") && order.indexOf("worker.py") < order.indexOf("functions deploy"), "engine and worker before the portal");
});

test("layoutGate is exported here and refuses an engine render that printed one text over another (step 7)", () => {
  assert.equal(typeof R.layoutGate, "function");
  const g = R.layoutGate({ rev: { revision: "F", render_job_id: "j" },
    renderJob: { id: "j", status: "done", result: { text_overlaps: [{ sheet: 3, a: "c/c 96", b: "35 ±0.2" }], text_overlaps_n: 1 } } });
  assert.equal(g.error, "sheet 3: '35 ±0.2' prints over 'c/c 96'");
  assert.deepEqual(R.layoutGate({ rev: { revision: "A", render_job_id: null } }), { skip: true });
});
