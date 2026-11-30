// Drawing Templates phase 6 — "Decide and Save", run: portal-api's actions
// against an in-memory database (tests/helpers/portal-api-sim.mjs). Decide →
// the preview through the pump → finish → Save; an edit after a preview;
// Restore; a seed; a change to the Base with its fan-out; One way in; a real
// render on a type version. The worker and Postgres are stood in for: this
// proves the function's own logic, not the engine and not the migration.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb, loadPortalApi, canRunTs } from "./helpers/portal-api-sim.mjs";
import { canonicalSha, canonicalJson } from "../supabase/functions/_shared/drawing-spec-core.mjs";

const ORG = "11111111-1111-4111-8111-111111111111";
const SHA = (c) => c.repeat(64);
const say = () => {};

test("portal-api, phase 6, end to end on an in-memory database", { skip: !canRunTs && "this node cannot import .ts files" }, async () => {
const { db, T, files, now } = makeDb();
const call = await loadPortalApi(db, { role: "rushroom", uid: "u1", email: "mq@rushroom.se", org: ORG });
const ok = async (action, body) => { const r = await call(action, body); assert.equal(r.status, 200, `${action}: ${r.status} ${r.error}`); return r; };

// ---- the register -----------------------------------------------------------
const org = (r) => ({ organization_id: ORG, ...r });
T("users").push({ id: "u1", email: "mq@rushroom.se" });
T("part_types").push(org({ id: "T1", key: "side_panel", name: "Side panel", sort_order: 10, sheet_family: "flat", reference_component_id: "c1", reference_cad_model_revision_id: "mr1", reference_cad_file_id: "f1", reference_sha256: SHA("1"), retired_at: null }));
for (const [id, n, name, type, pt] of [["c1", "RR-1", "Side Panel Left", "part", "T1"], ["c2", "RR-2", "Side Panel Right", "part", "T1"], ["c3", "RR-3", "Shelf", "part", null], ["c4", "RR-4", "Side Panel No CAD", "part", "T1"], ["c9", "RR-9", "A cabinet", "finished_good", null]]) {
  T("bom_components").push(org({ id, part_number: n, name, type, part_type_id: pt }));
}
for (const n of [1, 2, 3]) {
  T("cad_models").push(org({ id: `m${n}`, component_id: `c${n}` }));
  T("cad_model_revisions").push(org({ id: `mr${n}`, cad_model_id: `m${n}`, revision: "B", status: "released" }));
  T("cad_model_files").push(org({ id: `f${n}`, cad_model_revision_id: `mr${n}`, format: "step", sha256: SHA(String(n)), file_name: `p${n}.step`, storage_path: `cad/p${n}.step` }));
}
const BASE_BODY = { owner: "Rushroom AB", tolerances: { general: "ISO 2768-m", outline: "+0 -0.5", hole_position: "±0.2" }, plan: { face_order: "bottom_up" }, datums: { x: "min", y: "min", inside_face: "max", y_from_top_within: 0 } };
for (const v of [1, 2, 3]) {
  const body = { ...BASE_BODY, tolerances: { ...BASE_BODY.tolerances, outline: v === 3 ? "+0 -0.5" : `+0 -0.${v}` } };
  T("drawing_spec_versions").push(org({ id: `v${v}`, name: "flat_panel", version: v, kind: "template", body, body_sha256: await canonicalSha(body), registered_by: "worker", origin: "mac", created_at: now() }));
}
const LEGACY = { parts: [{ step: "x" }], features: [{ D: 12, axis: "Y", name: "foot bore", depth_tol: "+1 -0" }], pairs: [{ D: 5, cc: 32 }] };
T("drawing_spec_versions").push(org({ id: "L1", name: "side_panel_left", version: 1, kind: "part_spec", body: LEGACY, body_sha256: await canonicalSha(LEGACY), origin: "mac", created_at: now() }));
T("drawing_render_specs").push(org({ name: "flat_panel", title: "Flat panel", level: "base", parts: 1, part_numbers: [], current_version_id: "v3", template: true, portal_owned: false, part_type_id: null, agent: "worker", updated_at: now() }));
T("drawing_render_specs").push(org({ name: "side_panel_left", title: "Side panel left", level: "legacy", parts: 1, part_numbers: [], current_version_id: "L1", template: false, portal_owned: false, part_type_id: null, agent: "worker", updated_at: now() }));
const PATCH = { v: 1, base: { name: "flat_panel", version: 3 }, pairs: [{ D: 5, cc: 32 }], datums: { y_from_top_within: 60 }, edge_band: { x_min: "EB 1" }, overrides: [] };
T("drawing_spec_patches").push(org({ id: "p2", drawing_id: "d2", seq: 1, spec_version_id: "v3", patch: PATCH, patch_sha256: await canonicalSha(PATCH), status: "accepted", operations: [] }));
T("drawings").push(org({ id: "d2", drawing_number: "RR-D-202611-X4VLYLQY", title: "Side Panel Right", owner_component_id: "c2", current_revision_id: "r2", spec_patch_id: "p2", render_spec: "flat_panel" }));
T("drawings").push(org({ id: "d3", drawing_number: "RR-D-202611-SHELF001", title: "Shelf", owner_component_id: "c3", current_revision_id: "r3", spec_patch_id: null, render_spec: "flat_panel" }));
T("drawing_revisions").push(org({ id: "r2", drawing_id: "d2", revision: "A", status: "draft", source_cad_file_id: "f2", source_sha256: SHA("2"), spec_version_id: "v3", render_job_id: null, created_at: now() }));
T("drawing_revisions").push(org({ id: "r3", drawing_id: "d3", revision: "A", status: "released", source_cad_file_id: "f3", source_sha256: SHA("3"), spec_version_id: "v3", render_job_id: null, created_at: now() }));
// A reference render of c2 whose summary says where its edges are (the seed reads it).
T("drawing_template_items").push(org({ id: "ref1", purpose: "reference", part_type_id: "T1", component_id: "c2", status: "done", created_at: now(), summary: { edges: { front: "x_min", rear: "x_max", bottom: "y_min", top: "y_max" } } }));

const RULE = { id: "r_lowerpair", name: "Lower pair", at_least: 2, select: [{ t: "dia", D: 5 }, { t: "place", edge: "bottom", op: "within", v: 100 }], measure: { cc: { dir: "up", pitch: 32, must: "shall" } } };
const dimsOf = (n, rule) => Array.from({ length: n }, (_, i) => ({ sheet: 2, view: "face 2", feature: `H${i}`, kind: i < 2 && rule ? "cc" : "pos_y", value: 10 + i, text: String(10 + i), tol: "±0.2", at: { type: "hole", D: 5, axis: "Z", pos: [37, 10 + i] }, level: i < 2 && rule ? "type" : "base", rule: i < 2 && rule ? rule : null }));

/** The worker's part: take what the poll hands out and finish it as run_preview_job would. */
async function work({ verify = true, failure = null } = {}) {
  const poll = await ok("pollDrawingRenderJob", { agent: "sim" });
  const job = poll.job;
  if (!job) return null;
  assert.equal(job.mode, "preview");
  const prefix = `drawing-templates/items/${job.template_item_id}/renders/${job.id}/`;
  const up = await ok("drawingRenderUploadUrl", { job_id: job.id, file_name: "preview.pdf" });
  assert.equal(up.path, `${prefix}preview.pdf`);
  const side = (s, exit) => ({ exit, verify_ok: exit === 0, failure: null, failure_kind: null, spec_body_sha256: s.spec_body_sha256, type_body_sha256: s.type_body_sha256, patch_sha256: job.patch_sha256, sheets: 3, n: 5, verify: { round_trip: { n: 5, mismatches: 0 }, completeness_missing: [], wall_flags: [], regression: "OK" }, unmatched_rules: [], unmatched_overrides: [], misprints: [], unlinked_rows: 0 });
  const artifacts = { before: null, candidate: { pdf: null, pngs: [], dimensions: null, entities: null } };
  const result = { mode: "preview", drawset_version: "sim", source_sha256: job.cad_sha256, sheets_identical: null, geometry_same: null, before: null, candidate: null, artifacts };
  if (job.before) {
    result.before = { ...side(job.before, 0), dimension_list_sha256: SHA("d") };
    files.set(`${prefix}before_dimensions.json`, JSON.stringify(dimsOf(5, null)));
    artifacts.before = { pngs: [`${prefix}before_set_s1.png`], dimensions: `${prefix}before_dimensions.json` };
    result.sheets_identical = false; result.geometry_same = true;
  }
  if (failure) result.candidate = { ...side(job.candidate, 4), failure, failure_kind: "edges", sheets: null, n: null };
  else {
    result.candidate = { ...side(job.candidate, verify ? 0 : 3), dimension_list_sha256: SHA("e"), base_default: 3, rules: [{ id: "r_lowerpair", name: "Lower pair", level: "type", taken: ["H0", "H1"], count: 2, at_least: 2, short: false, cc: { dir: "up" } }] };
    files.set(`${prefix}dimensions.json`, JSON.stringify(dimsOf(5, "r_lowerpair")));
    Object.assign(artifacts.candidate, { pdf: `${prefix}preview.pdf`, pngs: [`${prefix}set_s1.png`], dimensions: `${prefix}dimensions.json`, entities: `${prefix}entities.json` });
  }
  const fin = await call("finishDrawingRender", { job_id: job.id, source_sha256: job.cad_sha256, storage_path: artifacts.candidate.pdf, file_name: "preview.pdf", sha256: SHA("f"), result });
  assert.equal(fin.status, 200, `finish: ${fin.error}`);
  return job;
}

// ---- A. a type's first version ------------------------------------------------
say("\n== A. Side panel, first version ==");
let sb = (await ok("createDrawingTemplateSandbox", { part_type_id: "T1", name: "pins as pairs" })).sandbox;
assert.deepEqual([sb.level, sb.state, sb.base.label, sb.decide_refusal, sb.target.label, sb.target.from], ["type", "sandbox", "Base v3", null, "Side panel v1 · Base v3", null]);
// An empty type saved is "No change": decide, then ask Save's facts.
sb = (await ok("applyDrawingTemplateOps", { id: sb.id, rev: sb.rev, ops: [{ op: "add_rule", rule: RULE }, { op: "set_edge_band", edge: "front", text: "EB 1" }] })).sandbox;
say("changes:", sb.changes);
let d = await ok("decideDrawingTemplateSandbox", { id: sb.id, rev: sb.rev });
sb = d.sandbox;
assert.equal(sb.state, "put_forward");
say("rows:", d.preview.rows.map((r) => `${r.key} ${r.name} ${r.drawing_number ?? "—"} ${r.issue ?? "—"} on ${r.on_label ?? "—"} · ${r.state} · ${r.verify}`));
assert.deepEqual(d.preview.rows.map((r) => [r.key, r.state]), [["d:d2", "queued"], ["p:c1", "queued"]]);
assert.deepEqual([d.preview.ask, d.preview.estimate_seconds, d.preview.save.why], [false, 0, "The preview is still running"]);
assert.deepEqual(d.preview.sample, ["d:d2", "p:c1"]);
// A second sandbox of the same rule set cannot be put forward.
let other = (await ok("createDrawingTemplateSandbox", { part_type_id: "T1", name: "another" })).sandbox;
assert.equal(other.decide_refusal, '"pins as pairs" is put forward');
assert.deepEqual(await call("decideDrawingTemplateSandbox", { id: other.id, rev: other.rev }).then((r) => [r.status, r.error]), [409, '"pins as pairs" is put forward']);
await ok("discardDrawingTemplateChange", { id: other.id, rev: other.rev });

let job = await work();
say("job 1:", job.template_item_id.slice(0, 4), "before", !!job.before, "| candidate title block", JSON.stringify(job.candidate.title_block));
assert.equal(job.before.title_block.template, "Base v3");
assert.equal(job.candidate.title_block.template, "Side panel v1 · Base v3");
assert.equal(job.candidate.title_block.drawing_number, "RR-D-202611-X4VLYLQY");
assert.equal(job.before.type_body, null);
assert.equal(JSON.parse(job.candidate.type_body).rules[0].id, "r_lowerpair");
assert.equal(job.spec_patch, canonicalJson(PATCH));
assert.equal(job.type_body_sha256, sb.body_sha256);
job = await work({ verify: false });
assert.equal(job.before, null);
assert.deepEqual([job.title_block.drawing_number, job.title_block.issue, job.title_block.title, job.title_block.template], ["PREVIEW", "P", "Side Panel Left", "Side panel v1 · Base v3"]);
assert.equal((await ok("pollDrawingRenderJob", { agent: "sim" })).job, null, "the queue is empty");

let pv = await ok("getDrawingTemplatePreview", { id: sb.id });
say("preview:", pv.summary_line, "| warn", pv.warn, "| save", JSON.stringify(pv.save));
for (const r of pv.rows) say("  ", r.name, "|", `${r.dimensions.before ?? "—"} → ${r.dimensions.after ?? "—"}`, "|", r.effect.map((e) => e.text).join(" · "), "|", r.verify);
assert.deepEqual(pv.rows.map((r) => [r.state, r.verify]), [["fresh", "PASS"], ["fresh", "FAIL"]]);
assert.deepEqual([pv.counts.previewed, pv.counts.pass, pv.counts.fail, pv.save.allowed], [2, 1, 1, true]);
const rowOpen = await ok("getDrawingTemplatePreviewRow", { item_id: pv.rows[0].item_id });
say("row open:", rowOpen.before.caption, "|", rowOpen.candidate.caption, "|", rowOpen.head.map((h) => h.text).join(" · "), "|", rowOpen.lines);
assert.equal(rowOpen.before.caption, "Issue A · Base v3");
assert.equal(rowOpen.candidate.caption, "Side panel v1 · Base v3");
assert.ok(rowOpen.candidate.pdf && rowOpen.candidate.pngs.length === 1 && rowOpen.before.pngs.length === 1);
assert.equal(rowOpen.verify.verify.regression, "OK");

let facts = await ok("previewDrawingTemplateSave", { id: sb.id });
say("save facts:", JSON.stringify({ title: facts.title, rule_set: facts.rule_set, previewed: facts.previewed, verify: facts.verify, drafts: facts.drafts, released: facts.released, refusal: facts.refusal, confirm: facts.confirm }));
assert.deepEqual([facts.title, facts.word, facts.rule_set, facts.previewed, facts.verify, facts.drafts, facts.released, facts.refusal], ["Save Side panel v1", "Side panel", "Side panel v1 · Base v3", "2 of 2 · 1 drawing · 1 part without a drawing", "1 PASS · 1 FAIL", "1 · v1 available", "0", null]);
assert.deepEqual(facts.confirm, { word: "Side panel", reasons: ["1 row fails"] });
assert.deepEqual(await call("saveDrawingTemplateChange", { id: sb.id, rev: sb.rev, request: "pairs near the bottom" }).then((r) => [r.status, r.error]), [400, "Type Side panel to confirm"]);
assert.deepEqual(await call("saveDrawingTemplateChange", { id: sb.id, rev: sb.rev - 1, confirm: "Side panel" }).then((r) => [r.status, r.error]), [409, "The sandbox changed meanwhile; reload it"]);
let saved = await ok("saveDrawingTemplateChange", { id: sb.id, rev: sb.rev, request: "pairs near the bottom", confirm: "Side panel" });
say("saved:", JSON.stringify(saved));
assert.deepEqual([saved.version.version, saved.version.label, saved.fan_out], [1, "Side panel v1 · Base v3", []]);
const t1v1 = T("drawing_spec_versions").find((v) => v.id === saved.version.id);
assert.deepEqual([t1v1.name, t1v1.kind, t1v1.base_version_id, t1v1.saved_by_label, t1v1.note, t1v1.coverage.previewed, t1v1.coverage.confirm, t1v1.body_sha256], ["side_panel", "template", "v3", "mq@rushroom.se", "pairs near the bottom", 2, ["fail"], sb.body_sha256]);
const cat = T("drawing_render_specs").find((s) => s.name === "side_panel");
assert.deepEqual([cat.level, cat.portal_owned, cat.part_type_id, cat.title, cat.current_version_id], ["type", true, "T1", "Side panel", t1v1.id]);
assert.equal(T("drawing_template_changes").find((c) => c.id === sb.id).state, "saved");
assert.equal(T("platform_audit").at(-1).action, "drawing_template_saved");
assert.deepEqual(T("drawings").map((x) => [x.id, x.render_spec, x.spec_patch_id]), [["d2", "flat_panel", "p2"], ["d3", "flat_panel", null]], "after Save no drawing has moved");

let page = await ok("getDrawingTemplate", { part_type_id: "T1" });
say("type page:", JSON.stringify(page.part_type.version), "| rules", page.rules.map((r) => `${r.name} (${r.from})`), "| band", JSON.stringify(page.edge_band));
say("history:", page.history.map((h) => `v${h.version} · ${h.base} · ${h.origin} · ${h.by} · ${h.request} · ${h.proof}${h.proof_warn ? " (partial)" : ""}${h.current ? " · current" : ""}`));
assert.deepEqual([page.part_type.version.label, page.history[0].proof, page.history[0].origin, page.history[0].current], ["Side panel v1 · Base v3", "2 of 2", "Drawing Templates", true]);
const list = await ok("listDrawingTemplates");
assert.deepEqual(list.part_types.map((p) => [p.name, p.version, p.base_version, p.behind]), [["Side panel", 1, 3, false]]);
const proof = await ok("getDrawingTemplatePreview", { version_id: t1v1.id });
assert.deepEqual([proof.read_only, proof.rows.length, proof.summary_line, proof.version.label], [true, 2, "2 of 2 · 1 PASS · 1 FAIL", "Side panel v1 · Base v3"]);

// ---- B. an edit while put forward mutes the rows; no change; Restore --------------
say("\n== B. v2, an edit after the preview, Restore v1 ==");
sb = (await ok("createDrawingTemplateSandbox", { part_type_id: "T1", name: "tighter" })).sandbox;
assert.deepEqual([sb.started_from_version_id, sb.target.label, sb.target.from, sb.body.rules.length], [t1v1.id, "Side panel v2 · Base v3", "v1", 1]);
d = await ok("decideDrawingTemplateSandbox", { id: sb.id, rev: sb.rev });
sb = d.sandbox;
assert.equal(d.preview.save.why, "No change");
assert.deepEqual(await call("saveDrawingTemplateChange", { id: sb.id, rev: sb.rev }).then((r) => [r.status, r.no_change]), [200, true]);
// A change while put forward: the queued rows of the old content are cancelled.
sb = (await ok("applyDrawingTemplateOps", { id: sb.id, rev: sb.rev, ops: [{ op: "set_rule", rule: { ...RULE, measure: { ...RULE.measure, tol: { cc: "±0.1" } } } }] })).sandbox;
assert.equal(sb.state, "put_forward");
assert.deepEqual(T("drawing_template_items").filter((i) => i.change_id === sb.id).map((i) => i.status), ["cancelled", "cancelled"]);
let q = await ok("requestDrawingTemplatePreview", { id: sb.id, rev: sb.rev, only: ["d:d2"] });
assert.deepEqual([q.queued, q.skipped, q.estimate_seconds], [1, 0, 22]);
await work();
pv = await ok("getDrawingTemplatePreview", { id: sb.id });
assert.deepEqual(pv.rows.map((r) => [r.key, r.state, r.sampled]), [["d:d2", "fresh", true], ["p:c1", "not_previewed", false]]);
// Another edit: the fresh row reads stale, Save is refused.
sb = (await ok("applyDrawingTemplateOps", { id: sb.id, rev: sb.rev, ops: [{ op: "set_edge_band", edge: "rear", text: "EB 2" }] })).sandbox;
pv = await ok("getDrawingTemplatePreview", { id: sb.id });
say("after an edit:", pv.rows.map((r) => `${r.key} ${r.state}`), JSON.stringify(pv.save), "stale", pv.stale);
assert.deepEqual([pv.rows[0].state, pv.save.allowed, pv.save.why, pv.stale], ["stale", false, "Changed after the preview", true]);
assert.deepEqual(await call("saveDrawingTemplateChange", { id: sb.id, rev: sb.rev, confirm: "Side panel" }).then((r) => [r.status, r.error]), [409, "Preview first"]);
q = await ok("requestDrawingTemplatePreview", { id: sb.id, rev: sb.rev, rest: true });
assert.equal(q.queued, 2);
await work(); await work();
facts = await ok("previewDrawingTemplateSave", { id: sb.id });
assert.deepEqual([facts.rule_set, facts.refusal, facts.confirm, facts.changes], ["Side panel v1 → v2 · Base v3", null, null, ["Lower pair changed", "Edge band on the rear edge: EB 2"]]);
saved = await ok("saveDrawingTemplateChange", { id: sb.id, rev: sb.rev, request: "c/c ±0.1" });
assert.equal(saved.version.version, 2);
assert.deepEqual(await call("restoreDrawingTemplateVersion", { version_id: saved.version.id }).then((r) => [r.status, r.error]), [409, "v2 is the current version"]);
let rs = (await ok("restoreDrawingTemplateVersion", { version_id: t1v1.id })).sandbox;
assert.deepEqual([rs.name, rs.origin, rs.restore_version_id, rs.target.label, rs.operations.length, rs.body_sha256], ["Restore v1", "restore", t1v1.id, "Side panel v3 · Base v3", 0, t1v1.body_sha256]);
d = await ok("decideDrawingTemplateSandbox", { id: rs.id, rev: rs.rev });
say("restore changes:", d.preview.changes);
await work(); await work();
facts = await ok("previewDrawingTemplateSave", { id: rs.id });
assert.deepEqual([facts.restored, facts.refusal], ["v1", null]);
saved = await ok("saveDrawingTemplateChange", { id: rs.id, rev: d.sandbox.rev, request: null });
const t1v3 = T("drawing_spec_versions").find((v) => v.id === saved.version.id);
assert.deepEqual([t1v3.version, t1v3.restored_from_version_id, t1v3.body_sha256 === t1v1.body_sha256], [3, t1v1.id, true], "two versions hold one content");
page = await ok("getDrawingTemplate", { part_type_id: "T1" });
say("history:", page.history.map((h) => `v${h.version} · ${h.origin}`));
assert.deepEqual(page.history.map((h) => h.origin), ["restored from v1", "Drawing Templates", "Drawing Templates"]);

// ---- C. a seed from a drawing's own patch --------------------------------------
say("\n== C. a seed ==");
let seed = await ok("createDrawingTemplateSandbox", { part_type_id: "T1", name: "from Right", from_drawing_id: "d2" });
say("seed changes:", seed.sandbox.changes, "| dropped", JSON.stringify(seed.dropped));
assert.deepEqual([seed.sandbox.origin, seed.sandbox.changes.length], ["drawing", 3]);
assert.deepEqual(await call("createDrawingTemplateSandbox", { part_type_id: "T1", name: "x", from_drawing_id: "d3" }).then((r) => [r.status, r.error]), [400, "Nothing to seed from"]);
const seed2 = await ok("createDrawingTemplateSandbox", { part_type_id: "T1", name: "from the left spec", from_spec: "side_panel_left" });
say("seed from a spec:", seed2.sandbox.changes, "| dropped", JSON.stringify(seed2.dropped));

// ---- D. a change to the Base -----------------------------------------------------
say("\n== D. the Base ==");
let bs = (await ok("createDrawingTemplateSandbox", { base: true, name: "outline tighter" })).sandbox;
assert.deepEqual([bs.level, bs.part_type_id, bs.target.label, bs.body.owner], ["base", null, "Base v4", "Rushroom AB"]);
for (const a of ["requestDrawingTemplateSandboxRender", "requestDrawingTemplateCatch", "getDrawingTemplateSandboxCompare"]) {
  assert.deepEqual(await call(a, { id: bs.id, rev: bs.rev }).then((r) => [r.status, r.error]), [409, "A Base change is drawn by its preview"], a);
}
assert.deepEqual(await call("applyDrawingTemplateOps", { id: bs.id, rev: bs.rev, ops: [{ op: "set_datum", axis: "x", side: "max", reason: "x" }] }).then((r) => [r.status, r.error]), [400, "change 1: Not a change the Base takes"]);
bs = (await ok("applyDrawingTemplateOps", { id: bs.id, rev: bs.rev, ops: [{ op: "set_tolerance", kind: "outline", tol: "+0 -0.3", reason: "tighter" }] })).sandbox;
say("base changes:", bs.changes);
// A type sandbox put forward blocks it, and the other way round.
d = await ok("decideDrawingTemplateSandbox", { id: seed.sandbox.id, rev: seed.sandbox.rev });
bs = (await ok("getDrawingTemplateSandbox", { id: bs.id })).sandbox;
assert.equal(bs.decide_refusal, '"from Right" on Side panel is put forward');
assert.equal((await call("decideDrawingTemplateSandbox", { id: bs.id, rev: bs.rev })).status, 409);
const back = (await ok("returnDrawingTemplateSandbox", { id: seed.sandbox.id, rev: d.sandbox.rev })).sandbox;
assert.equal(back.state, "sandbox");
d = await ok("decideDrawingTemplateSandbox", { id: bs.id, rev: bs.rev });
bs = d.sandbox;
say("groups:", d.preview.groups.map((g) => `${g.name} · ${g.line}`), "| sample", d.preview.sample);
say("rows:", d.preview.rows.map((r) => `${r.key} ${r.name} on ${r.on_label ?? "—"}`));
assert.deepEqual(d.preview.rows.map((r) => r.key), ["d:d2", "p:c1", "d:d3"]);
assert.deepEqual((await ok("getDrawingTemplateSandbox", { id: back.id })).sandbox.decide_refusal, 'A Base change is put forward: "outline tighter"');
job = await work();
assert.deepEqual([JSON.parse(job.candidate.spec_body).tolerances.outline, job.candidate.spec_body_sha256 === bs.body_sha256, JSON.parse(job.candidate.type_body).rules.length, job.candidate.title_block.template, job.before.title_block.template],
  ["+0 -0.3", true, 1, "Side panel v4 · Base v4", "Base v3"]);
await ok("cancelDrawingTemplatePreview", { id: bs.id });
pv = await ok("getDrawingTemplatePreview", { id: bs.id });
say("base preview:", pv.summary_line, pv.groups.map((g) => `${g.name} · ${g.line}`));
facts = await ok("previewDrawingTemplateSave", { id: bs.id });
say("base save facts:", JSON.stringify({ title: facts.title, rule_set: facts.rule_set, previewed: facts.previewed, confirm: facts.confirm, fan_out: facts.fan_out }));
assert.deepEqual([facts.title, facts.rule_set, facts.confirm.word, facts.fan_out], ["Save Base v4", "Base v3 → v4", "Base", [{ part_type_id: "T1", name: "Side panel", from: "v3", to: "v4" }]]);
assert.deepEqual(await call("saveDrawingTemplateChange", { id: bs.id, rev: bs.rev, confirm: "base" }).then((r) => [r.status, r.error]), [400, "Type Base to confirm"]);
saved = await ok("saveDrawingTemplateChange", { id: bs.id, rev: bs.rev, confirm: "Base", request: "outline +0 / −0.3" });
say("base saved:", JSON.stringify(saved));
const v4 = T("drawing_spec_versions").find((v) => v.id === saved.version.id);
const t1v4 = T("drawing_spec_versions").find((v) => v.name === "side_panel" && v.version === 4);
assert.deepEqual([v4.name, v4.version, v4.body.tolerances.outline, v4.body.datums.inside_face, v4.coverage.sampled, v4.coverage.groups.length], ["flat_panel", 4, "+0 -0.3", "max", false, 2]);
assert.deepEqual([t1v4.base_version_id, t1v4.note, t1v4.body_sha256 === t1v3.body_sha256, t1v4.change_id], [v4.id, "Base v3 → v4", true, bs.id]);
assert.equal(T("drawing_render_specs").find((s) => s.name === "flat_panel").current_version_id, v4.id);
assert.equal(T("drawing_render_specs").find((s) => s.name === "side_panel").current_version_id, t1v4.id);
page = await ok("getDrawingTemplate", { base: true });
say("Base history:", page.history.slice(0, 2).map((h) => `v${h.version} · ${h.origin} · ${h.proof}${h.proof_warn ? " (partial)" : ""}`), "| types", JSON.stringify(page.types), "| sandboxes", page.sandboxes.length);
page = await ok("getDrawingTemplate", { part_type_id: "T1" });
assert.equal(page.history[0].origin, "Base v3 → v4");
// The seed sandbox is behind now, on both.
const behind = (await ok("getDrawingTemplateSandbox", { id: back.id })).sandbox;
say("the open type sandbox:", behind.decide_refusal, "|", JSON.stringify(behind.behind && { base: behind.behind.base?.to.label, type: behind.behind.type?.to.label }));
assert.equal(behind.decide_refusal, "Behind Base v4");

// ---- E. One way in ---------------------------------------------------------------
say("\n== E. One way in ==");
const reg = await ok("registerDrawingSpecs", { agent: "sim", specs: [
  { name: "flat_panel", title: "Flat panel", parts: 1, part_numbers: [], template: true, body: { ...BASE_BODY, tolerances: { general: "hand edit" } } },
  { name: "side_panel_left", title: "Side panel left", parts: 1, part_numbers: [], template: false, body: LEGACY },
  { name: "side_panel", title: "A Mac file of that name", parts: 1, part_numbers: [], template: true, body: { rules: [] } },
] });
say("register:", JSON.stringify({ refused: reg.refused, versions_added: reg.versions_added, removed: reg.removed, last_seen: !!reg.last_seen }));
assert.deepEqual([reg.refused, reg.versions_added, reg.removed], [[{ name: "flat_panel", reason: "Change the Base on Drawing Templates" },
  { name: "side_panel", reason: "That name belongs to a part type on Drawing Templates; rename the file" }], [], []]);
assert.equal(T("drawing_render_specs").find((s) => s.name === "flat_panel").current_version_id, v4.id, "the pointer did not move");
assert.equal(T("drawing_spec_versions").filter((v) => v.name === "flat_panel").length, 4, "no version from the Mac's file");
assert.equal(T("drawing_render_specs").find((s) => s.name === "side_panel").agent, "portal", "a portal-owned row is not the worker's");
assert.deepEqual(reg.templates.map((t) => [t.name, t.version]), [["flat_panel", 4]]);
const promo = await call("promoteDrawingSpecOps", { drawing_id: "d2", parent_seq: 1, ops: [{ op: "set_tolerance", kind: "outline", tol: "+0 -0.1", reason: "x" }] });
say("promote:", promo.status, promo.error, promo.page);
assert.deepEqual([promo.status, promo.error, promo.page], [409, "Change the Base on Drawing Templates", "drawing_templates"]);
assert.equal(T("drawing_spec_patches").length, 1, "no patch row was written");
const issue = await call("requestDrawingRender", { component_id: "c2", cad_model_revision_id: "mr2", spec: "side_panel", drawing_id: "d2" });
say("issue on a type:", issue.status, issue.error);
assert.deepEqual([issue.status, issue.error], [400, "Rebase moves a drawing to a part type"]);

// ---- F. the edges: Bring up, a named failure, a skipped row, Discard, a real render on a type version ----
say("\n== F. edges ==");
let up = await ok("bringUpDrawingTemplateSandbox", { id: back.id, rev: behind.rev, drop: (behind.behind.blocked || []).map((b) => b.index) });
say("brought up:", up.sandbox.base.label, "| refusal", up.sandbox.decide_refusal, "| target", up.sandbox.target.label, "| dropped", up.dropped);
assert.deepEqual([up.sandbox.decide_refusal, up.sandbox.target.label, up.sandbox.started_from_version_id], [null, "Side panel v5 · Base v4", t1v4.id]);
// The drawing's file is resent (other bytes) and a part loses its CAD row: one row is Skipped by name, one fails by name.
T("cad_model_files").find((f) => f.id === "f2").sha256 = SHA("9");
d = await ok("decideDrawingTemplateSandbox", { id: back.id, rev: up.sandbox.rev });
say("rows:", d.preview.rows.map((r) => `${r.key} ${r.state} ${r.verify} ${r.reason ?? ""}`));
assert.deepEqual(d.preview.rows.map((r) => [r.key, r.state, r.reason]), [["d:d2", "skipped", "CAD file changed since Issue A"], ["p:c1", "queued", null]]);
assert.equal(T("drawing_template_items").filter((i) => i.change_id === back.id && i.status === "skipped").length, 1, "the skipped row is stored, without a job");
job = await work({ failure: "cannot tell the inside face: 40 / 38" });
pv = await ok("getDrawingTemplatePreview", { id: back.id });
say("after a named failure:", pv.rows.map((r) => `${r.key} ${r.state} ${r.verify}`), pv.summary_line, JSON.stringify(pv.save));
assert.deepEqual([pv.rows[1].state, pv.rows[1].verify, pv.rows[1].verdict, pv.counts.failure, pv.counts.skipped], ["fresh", "cannot tell the inside face: 40 / 38", "failure", 1, 1]);
facts = await ok("previewDrawingTemplateSave", { id: back.id });
say("confirm:", JSON.stringify(facts.confirm));
assert.deepEqual(facts.confirm.reasons, ["1 row fails", "1 of 2 previewed"]);
const got = await ok("getDrawingTemplateSandbox", { id: back.id });
const filesBefore = files.size;
const gone = await ok("discardDrawingTemplateChange", { id: back.id, rev: got.sandbox.rev });
say("discard:", JSON.stringify(gone), "| renders counted before", got.counts.renders, "| files", filesBefore, "→", files.size);
assert.equal(T("drawing_template_changes").find((c) => c.id === back.id).state, "discarded");
// A real render of a drawing ON a type version: the poll hands the Base body, the type body beside it and the line.
T("drawing_revisions").find((r) => r.id === "r2").spec_version_id = t1v4.id;
T("cad_model_files").find((f) => f.id === "f2").sha256 = SHA("2");
T("drawing_render_jobs").push({ organization_id: ORG, id: "J1", mode: "iterate", status: "requested", drawing_id: "d2", component_id: "c2", cad_model_revision_id: "mr2", cad_file_id: "f2", spec: "side_panel", spec_version_id: t1v4.id, spec_patch_id: null, issue: "A", steps: [], requested_at: new Date().toISOString(), created_drawing: false, template_item_id: null });
const real = (await ok("pollDrawingRenderJob", { agent: "sim" })).job;
say("a real job on a type version:", real.mode, "| spec body is the Base's", JSON.parse(real.spec_body).tolerances.outline, "| type rules", JSON.parse(real.type_body).rules.length, "| line", real.title_block.template);
assert.deepEqual([real.spec_body_sha256, real.type_body_sha256, real.title_block.template], [v4.body_sha256, t1v4.body_sha256, "Side panel v4 · Base v4"]);
const old = await call("finishDrawingRender", { job_id: "J1", storage_path: "drawings/d2/renders/J1/x.pdf", file_name: "x.pdf", sha256: SHA("a"), result: { spec_body_sha256: v4.body_sha256, verify_ok: true } });
say("a worker that ignored the type body:", old.job?.status, "|", old.job?.error);
assert.equal(old.job.error, "The worker drew without the type's rules; restart the worker");
// A drawing on the Base alone: no type body in the answer, the line names the Base.
T("drawing_render_jobs").push({ organization_id: ORG, id: "J2", mode: "iterate", status: "requested", drawing_id: "d3", component_id: "c3", cad_model_revision_id: "mr3", cad_file_id: "f3", spec: "flat_panel", spec_version_id: "v3", spec_patch_id: null, issue: "A", steps: [], requested_at: new Date().toISOString(), created_drawing: false, template_item_id: null });
const plain = (await ok("pollDrawingRenderJob", { agent: "sim" })).job;
assert.deepEqual(["type_body" in plain, plain.title_block.template, plain.spec_body_sha256], [false, "Base v3", T("drawing_spec_versions").find((v) => v.id === "v3").body_sha256]);
say("a real job on the Base:", plain.title_block.template, "| type_body in the answer:", "type_body" in plain);

// Discard removes the files of the sandbox's preview.
let ds = (await ok("createDrawingTemplateSandbox", { part_type_id: "T1", name: "to discard" })).sandbox;
ds = (await ok("applyDrawingTemplateOps", { id: ds.id, rev: ds.rev, ops: [{ op: "set_edge_band", edge: "top", text: "EB 3" }] })).sandbox;
d = await ok("decideDrawingTemplateSandbox", { id: ds.id, rev: ds.rev });
await work(); await work();
const n0 = files.size;
const dis = await ok("discardDrawingTemplateChange", { id: ds.id, rev: d.sandbox.rev });
say("discard with files:", JSON.stringify(dis), "| files", n0, "→", files.size);
assert.equal(dis.renders, 2);
assert.ok(files.size < n0);
});
