// Drawing Templates phase 6 — the guards, run: portal-api's actions against an
// in-memory database (tests/helpers/portal-api-sim.mjs), one small scenario a
// test. Each is a state the first end-to-end test never reaches: a
// registration that does not name the Base, a part type named like a Mac file,
// a preview whose every row the register stops, a drop list the page did not
// get from the server, a register past 1000 rows, two acts that cross, a
// Discard while a row is being drawn, a torn finish, a sampled Save's Proof.
//
// The worker and Postgres are stood in for: drawing_template_save and
// drawing_template_decide are the helper's JavaScript copies of 0073. This
// proves portal-api's own logic, not the migration.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb, loadPortalApi, canRunTs } from "./helpers/portal-api-sim.mjs";
import { seed, makeWorker, ORG, SHA, RULE, RULE2 } from "./helpers/phase6-fixture.mjs";
import { canonicalSha } from "../supabase/functions/_shared/drawing-spec-core.mjs";

const skip = !canRunTs && "this node cannot import .ts files";
const org = (r) => ({ organization_id: ORG, ...r });

/** The fixture's register, portal-api on it, and the stand-in worker. */
async function stage(opts = {}) {
  const made = makeDb(opts);
  const call = await loadPortalApi(made.db, { role: "rushroom", uid: "u1", email: "mq@rushroom.se", org: ORG });
  await seed(made);
  const ok = async (action, body) => { const r = await call(action, body); assert.equal(r.status, 200, `${action}: ${r.status} ${r.error} ${r.reason ?? ""}`); return r; };
  /** A sandbox with one change, put forward. */
  const putForward = async (create, ops) => {
    let sb = (await ok("createDrawingTemplateSandbox", create)).sandbox;
    sb = (await ok("applyDrawingTemplateOps", { id: sb.id, rev: sb.rev, ops })).sandbox;
    const d = await ok("decideDrawingTemplateSandbox", { id: sb.id, rev: sb.rev });
    return { sb: d.sandbox, preview: d.preview };
  };
  return { ...made, call, ok, putForward, work: makeWorker(call, made.files) };
}
const BAND = [{ op: "set_edge_band", edge: "front", text: "EB 1" }];
const MAC = {
  base: (body) => ({ name: "flat_panel", title: "Flat panel", parts: 1, part_numbers: [], template: true, body }),
  left: { name: "side_panel_left", title: "Side panel left", parts: 1, part_numbers: [], template: false, body: { parts: [{ step: "x" }], pairs: [{ D: 5, cc: 32 }] } },
};

// ---- One way in: the Base's catalogue row ----------------------------------
test("a registration that does not name the Base keeps its row; a row that is gone is made again at the highest version", { skip }, async () => {
  const { T, ok } = await stage();
  const baseRow = () => T("drawing_render_specs").find((s) => s.name === "flat_panel") ?? null;
  const versions = () => T("drawing_spec_versions").filter((v) => v.name === "flat_panel").length;
  // flat_panel.yaml did not parse on the Mac: the list comes without it.
  let reg = await ok("registerDrawingSpecs", { agent: "sim", specs: [MAC.left] });
  assert.deepEqual(reg.removed, [], "the Base's row is not removed");
  assert.equal(baseRow().current_version_id, "v3");
  assert.deepEqual(reg.templates.map((t) => [t.name, t.version]), [["flat_panel", 3]], "the mirror still gets the Base, so the file is written back");
  // An empty specs folder: the legacy spec goes, the Base stays.
  reg = await ok("registerDrawingSpecs", { agent: "sim", specs: [] });
  assert.deepEqual(reg.removed, ["side_panel_left"]);
  assert.ok(baseRow(), "an empty list does not take the Base");
  // An organisation that already lost the row (a registration before this guard): it comes back, with no version made.
  T("drawing_render_specs").splice(T("drawing_render_specs").indexOf(baseRow()), 1);
  assert.equal(baseRow(), null);
  reg = await ok("registerDrawingSpecs", { agent: "second host", specs: [MAC.base({ tolerances: { general: "hand edit" } })] });
  assert.deepEqual([baseRow().level, baseRow().current_version_id, baseRow().template, baseRow().portal_owned, baseRow().title, baseRow().agent],
    ["base", "v3", true, false, "Flat panel", "second host"]);
  assert.deepEqual([reg.refused, reg.versions_added, versions()], [[{ name: "flat_panel", reason: "Change the Base on Drawing Templates" }], [], 3], "never a version from the Mac's file");
  // ... and also when the worker still does not send the file.
  T("drawing_render_specs").splice(T("drawing_render_specs").indexOf(baseRow()), 1);
  reg = await ok("registerDrawingSpecs", { agent: "sim", specs: [MAC.left] });
  assert.deepEqual([baseRow()?.level, baseRow()?.current_version_id, versions()], ["base", "v3", 3]);
  assert.deepEqual(reg.templates.map((t) => t.name), ["flat_panel"]);
  assert.equal((await ok("createDrawingTemplateSandbox", { part_type_id: "T1", name: "after" })).sandbox.base.label, "Base v3", "the Base is there for a sandbox");
});

test("a Base that has no version yet still follows the Mac's file", { skip }, async () => {
  const { T, ok } = await stage();
  T("drawing_spec_versions").splice(0, T("drawing_spec_versions").length);
  T("drawing_render_specs").find((s) => s.name === "flat_panel").current_version_id = null;
  let reg = await ok("registerDrawingSpecs", { agent: "sim", specs: [MAC.left] });
  assert.deepEqual(reg.removed, ["flat_panel"], "not closed: the list is the worker's");
  reg = await ok("registerDrawingSpecs", { agent: "sim", specs: [MAC.base({ tolerances: { general: "ISO 2768-m" } }), MAC.left] });
  assert.deepEqual(reg.versions_added.filter((v) => v.startsWith("flat_panel")), ["flat_panel v1"], "seeded once from the Mac");
  assert.equal(T("drawing_render_specs").find((s) => s.name === "flat_panel").level, "base");
});

// ---- a part type named like a Mac file -------------------------------------
test("a part type whose key equals a spec name saves under a free name, as v1, and the legacy spec is untouched", { skip }, async () => {
  const { T, ok, call, putForward, work } = await stage();
  // The type M3 seeds: "Side panel left", keyed like the Mac's side_panel_left.yaml.
  T("part_types").find((t) => t.id === "T1").key = "side_panel_left";
  const { sb } = await putForward({ part_type_id: "T1", name: "first" }, [{ op: "add_rule", rule: RULE }]);
  await work(); await work();
  const facts = await ok("previewDrawingTemplateSave", { id: sb.id });
  assert.deepEqual([facts.refusal, facts.version], [null, 1]);
  const saved = await ok("saveDrawingTemplateChange", { id: sb.id, rev: sb.rev });
  const v = T("drawing_spec_versions").find((x) => x.id === saved.version.id);
  assert.deepEqual([v.name, v.version, saved.version.label], ["side_panel_left_2", 1, "Side panel v1 · Base v3"], "its own name, numbered from 1");
  const cat = T("drawing_render_specs").find((s) => s.name === "side_panel_left_2");
  assert.deepEqual([cat.level, cat.portal_owned, cat.part_type_id, cat.title], ["type", true, "T1", "Side panel"]);
  const legacy = T("drawing_render_specs").find((s) => s.name === "side_panel_left");
  assert.deepEqual([legacy.level, legacy.current_version_id, T("drawing_spec_versions").filter((x) => x.name === "side_panel_left").length], ["legacy", "L1", 1]);
  const page = await ok("getDrawingTemplate", { part_type_id: "T1" });
  assert.deepEqual(page.history.map((h) => h.version), [1], "History lists the type's own version only");
  // The Mac's file of that name still registers; a second Save goes to the stored name.
  const reg = await ok("registerDrawingSpecs", { agent: "sim", specs: [MAC.base({}), MAC.left] });
  assert.deepEqual(reg.removed, []);
  assert.equal(T("drawing_render_specs").find((s) => s.name === "side_panel_left").level, "legacy");
  const second = await putForward({ part_type_id: "T1", name: "second" }, [{ op: "add_rule", rule: RULE2 }]);
  await work(); await work();
  const again = await ok("saveDrawingTemplateChange", { id: second.sb.id, rev: second.sb.rev });
  assert.deepEqual([T("drawing_spec_versions").find((x) => x.id === again.version.id).name, again.version.version], ["side_panel_left_2", 2]);
  // A new part type never takes a name the catalogue or a stored version bears.
  const keyOf = async (name) => { const r = await ok("createPartType", { name }); return T("part_types").find((t) => t.id === (r.id ?? r.part_type?.id) || t.name === name).key; };
  assert.equal(await keyOf("Side panel left"), "side_panel_left_3", "side_panel_left is the Mac's, side_panel_left_2 the type's rule set");
  assert.equal(await keyOf("Flat panel"), "flat_panel_2", "flat_panel is the Base");
  assert.equal(await keyOf("Back panel"), "back_panel");
  // A Mac file that bears a type's rule set name is told so, and nothing is written for it.
  const clash = await call("registerDrawingSpecs", { agent: "sim", specs: [MAC.base({}), MAC.left, { name: "side_panel_left_2", title: "x", parts: 1, part_numbers: [], template: true, body: { rules: [] } }] });
  assert.deepEqual(clash.refused.map((r) => r.name), ["flat_panel", "side_panel_left_2"]);
  assert.equal(T("drawing_render_specs").find((s) => s.name === "side_panel_left_2").agent, "portal");
});

// ---- a preview whose every row the register stops --------------------------
test("a type whose every row is Skipped is saved through the Confirm row; a row that can be drawn still asks for a preview", { skip }, async () => {
  const { T, ok, call, putForward } = await stage();
  // One part, whose drawing's issue names a CAD file that is gone.
  T("part_types").push(org({ id: "T2", key: "door", name: "Door", sort_order: 20, retired_at: null }));
  T("bom_components").push(org({ id: "c5", part_number: "RR-5", name: "Door S", type: "part", part_type_id: "T2" }));
  T("drawings").push(org({ id: "d5", drawing_number: "RR-D-202611-DOOR0001", title: "Door S", owner_component_id: "c5", current_revision_id: "r5", spec_patch_id: null, render_spec: "flat_panel" }));
  T("drawing_revisions").push(org({ id: "r5", drawing_id: "d5", revision: "A", status: "draft", source_cad_file_id: "gone", source_sha256: SHA("5"), spec_version_id: "v3", render_job_id: null, created_at: "2026-11-28T09:00:00Z" }));
  const { sb, preview } = await putForward({ part_type_id: "T2", name: "bands" }, BAND);
  assert.deepEqual(preview.rows.map((r) => [r.key, r.state, r.reason]), [["d:d5", "skipped", "CAD file of Issue A is gone"]]);
  assert.deepEqual([preview.counts.rows, preview.counts.previewed, preview.counts.skipped, preview.sample], [1, 0, 1, []]);
  assert.deepEqual(preview.save, { allowed: true, why: null }, "nothing can be drawn: Save is not held on a preview that cannot be made");
  assert.equal((await ok("requestDrawingTemplatePreview", { id: sb.id, rev: sb.rev })).queued, 0);
  const facts = await ok("previewDrawingTemplateSave", { id: sb.id });
  assert.deepEqual([facts.refusal, facts.confirm], [null, { word: "Door", reasons: ["0 of 1 previewed"] }]);
  assert.deepEqual(await call("saveDrawingTemplateChange", { id: sb.id, rev: sb.rev }).then((r) => [r.status, r.error]), [400, "Type Door to confirm"]);
  const saved = await ok("saveDrawingTemplateChange", { id: sb.id, rev: sb.rev, confirm: "Door" });
  const v = T("drawing_spec_versions").find((x) => x.id === saved.version.id);
  assert.deepEqual([v.name, v.version, v.coverage.rows, v.coverage.previewed, v.coverage.skipped, v.coverage.confirm], ["door", 1, 1, 0, 1, ["not_all"]]);
  const proof = await ok("getDrawingTemplatePreview", { version_id: v.id });
  assert.deepEqual([proof.summary_line, proof.warn, proof.rows.map((r) => r.verify)], ["0 of 1 · 1 not previewed", true, ["Skipped"]]);

  // Side panel has rows that can be drawn. One skipped by the pump at run time is still such a row: "Preview first".
  const two = await putForward({ part_type_id: "T1", name: "pins" }, [{ op: "add_rule", rule: RULE }]);
  for (const it of T("drawing_template_items").filter((i) => i.change_id === two.sb.id)) Object.assign(it, { status: "skipped", error: "The CAD file changed after the preview was asked" });
  const pv = await ok("getDrawingTemplatePreview", { id: two.sb.id });
  assert.deepEqual([pv.counts.skipped, pv.counts.previewed, pv.save], [2, 0, { allowed: false, why: "Preview first" }]);
  assert.deepEqual(await call("saveDrawingTemplateChange", { id: two.sb.id, rev: two.sb.rev, confirm: "Side panel" }).then((r) => [r.status, r.error]), [409, "Preview first"]);
});

// ---- a part without a drawing is not a changed row -------------------------
test("the counts: a part without a drawing reads No drawing, never Changed", { skip }, async () => {
  const { ok, putForward, work } = await stage();
  const { sb } = await putForward({ part_type_id: "T1", name: "pins" }, [{ op: "add_rule", rule: RULE }]);
  await work(); await work();
  const pv = await ok("getDrawingTemplatePreview", { id: sb.id });
  assert.deepEqual(pv.rows.map((r) => [r.kind, r.no_difference]), [["drawing", false], ["part", null]]);
  assert.deepEqual([pv.counts.changed, pv.counts.no_drawing, pv.counts.no_difference], [1, 1, 0]);
});

// ---- a change to the Base: what is dropped, and what was drawn ---------------
test("a Base Save drops the overrides of the rules it removes and nothing else; the preview drew the type without them", { skip }, async () => {
  const { T, ok, call, putForward, work, now } = await stage();
  // The Base holds a rule; Side panel has a version with an override of it (same id) and a rule of its own.
  const baseRule = { ...RULE2, id: "r_basefixing" };
  const base = T("drawing_spec_versions").find((v) => v.id === "v3");
  base.body = { ...base.body, rules: [baseRule] };
  base.body_sha256 = await canonicalSha(base.body);
  const typeBody = { rules: [{ ...baseRule, name: "Top fixing, side panel" }, RULE], edges: {}, edge_band: {} };
  T("drawing_spec_versions").push(org({ id: "t1", name: "side_panel", version: 1, kind: "template", body: typeBody, body_sha256: await canonicalSha(typeBody), origin: "portal", base_version_id: "v3", created_at: now() }));
  T("drawing_render_specs").push(org({ name: "side_panel", title: "Side panel", level: "type", parts: null, part_numbers: [], current_version_id: "t1", template: true, portal_owned: true, part_type_id: "T1", agent: "portal" }));
  const { sb } = await putForward({ base: true, name: "no top fixing" }, [{ op: "remove_rule", id: "r_basefixing" }]);
  // Every row of the type is drawn on the body the fan-out will write: without the override, with its own rule.
  const job = await work();
  assert.deepEqual(JSON.parse(job.candidate.type_body).rules.map((r) => r.id), ["r_lowerpair"], "the override of the removed rule is not drawn");
  assert.deepEqual(JSON.parse(job.candidate.spec_body).rules ?? [], []);
  await work(); await work();
  const facts = await ok("previewDrawingTemplateSave", { id: sb.id });
  assert.deepEqual(facts.dropped_overrides.map((o) => [o.part_type_id, o.rule_id]), [["T1", "r_basefixing"]]);
  const override = { part_type_id: "T1", rule_id: "r_basefixing" };
  // Not acknowledged: refused. Another rule named: refused, whatever else is in the list.
  assert.deepEqual(await call("saveDrawingTemplateChange", { id: sb.id, rev: sb.rev, confirm: "Base" }).then((r) => [r.status, r.error]), [409, "Drop the overrides of removed rules first"]);
  assert.deepEqual(await call("saveDrawingTemplateChange", { id: sb.id, rev: sb.rev, confirm: "Base", drop: [override, { part_type_id: "T1", rule_id: "r_lowerpair" }] }).then((r) => [r.status, r.error]),
    [400, "Only an override of a removed rule can be dropped"]);
  assert.equal(T("drawing_spec_versions").filter((v) => v.name === "side_panel").length, 1, "nothing was written");
  await ok("saveDrawingTemplateChange", { id: sb.id, rev: sb.rev, confirm: "Base", drop: [override] });
  const t2 = T("drawing_spec_versions").find((v) => v.name === "side_panel" && v.version === 2);
  assert.deepEqual([t2.body.rules.map((r) => r.id), t2.note], [["r_lowerpair"], "Base v3 → v4 · 1 override dropped"]);
  assert.equal(t2.body_sha256, job.candidate.type_body_sha256, "what is saved for the type is what was rendered");
});

test("a Base Save that removes no rule cannot take a rule out of a type", { skip }, async () => {
  const { T, ok, call, putForward, work, now } = await stage();
  const typeBody = { rules: [RULE], edges: {}, edge_band: {} };
  T("drawing_spec_versions").push(org({ id: "t1", name: "side_panel", version: 1, kind: "template", body: typeBody, body_sha256: await canonicalSha(typeBody), origin: "portal", base_version_id: "v3", created_at: now() }));
  T("drawing_render_specs").push(org({ name: "side_panel", title: "Side panel", level: "type", parts: null, part_numbers: [], current_version_id: "t1", template: true, portal_owned: true, part_type_id: "T1", agent: "portal" }));
  const { sb } = await putForward({ base: true, name: "outline" }, [{ op: "set_tolerance", kind: "outline", tol: "+0 -0.3", reason: "" }]);
  await work(); await work(); await work();
  assert.deepEqual(await call("saveDrawingTemplateChange", { id: sb.id, rev: sb.rev, drop: [{ part_type_id: "T1", rule_id: "r_lowerpair" }] }).then((r) => [r.status, r.error]),
    [400, "Only an override of a removed rule can be dropped"]);
  await ok("saveDrawingTemplateChange", { id: sb.id, rev: sb.rev });
  const t2 = T("drawing_spec_versions").find((v) => v.name === "side_panel" && v.version === 2);
  assert.deepEqual([t2.body, t2.note], [typeBody, "Base v3 → v4"], "its body unchanged");
});

// ---- a register past 1000 rows ---------------------------------------------
test("a Base preview reads the whole register in pages: 1,200 parts with CAD give 1,200 more rows", { skip }, async () => {
  const { T, ok } = await stage({ cap: 1000 });
  for (let i = 0; i < 1200; i++) {
    const n = String(i).padStart(4, "0");
    T("bom_components").push(org({ id: `big-c${n}`, part_number: `BIG-${n}`, name: `Panel ${n}`, type: "part", part_type_id: null }));
    T("cad_models").push(org({ id: `big-m${n}`, component_id: `big-c${n}` }));
    T("cad_model_revisions").push(org({ id: `big-r${n}`, cad_model_id: `big-m${n}`, revision: "A", status: "released" }));
    T("cad_model_files").push(org({ id: `big-f${n}`, cad_model_revision_id: `big-r${n}`, format: "step", sha256: SHA("a"), file_name: `${n}.step`, storage_path: `cad/${n}.step` }));
  }
  // Hardware fills the component table too: it is read and left out, and must not push panel parts past a page.
  for (let i = 0; i < 1500; i++) T("bom_components").unshift(org({ id: `hw-${String(i).padStart(4, "0")}`, part_number: `HW-${i}`, name: "Screw", type: "hardware", part_type_id: null }));
  let sb = (await ok("createDrawingTemplateSandbox", { base: true, name: "outline" })).sandbox;
  sb = (await ok("applyDrawingTemplateOps", { id: sb.id, rev: sb.rev, ops: [{ op: "set_tolerance", kind: "outline", tol: "+0 -0.3", reason: "" }] })).sandbox;
  const d = await ok("decideDrawingTemplateSandbox", { id: sb.id, rev: sb.rev });
  const rows = d.preview.rows;
  assert.equal(rows.length, 1203, "the fixture's three rows and every one of the 1,200");
  assert.equal(rows.filter((r) => r.key.startsWith("p:big-")).length, 1200);
  assert.equal(rows.filter((r) => r.state === "skipped").length, 0, "none reads No CAD because its STEP row was cut off");
  assert.equal(d.preview.ask, true, "above twelve rows nothing is queued unasked");
  const none = d.preview.groups.find((g) => g.part_type_id == null);
  assert.equal(none.rows, 1201, "No part type: the shelf's drawing and the 1,200");
});

// ---- two acts that cross -----------------------------------------------------
test("Decide is one act: a Base change and a type change are never both put forward; a put-forward sandbox says so in plain words", { skip }, async () => {
  const { T, db, ok, call, putForward } = await stage();
  const type = (await ok("applyDrawingTemplateOps", await ok("createDrawingTemplateSandbox", { part_type_id: "T1", name: "pins" }).then((r) => ({ id: r.sandbox.id, rev: r.sandbox.rev, ops: BAND })))).sandbox;
  const { sb: base } = await putForward({ base: true, name: "outline" }, [{ op: "set_tolerance", kind: "outline", tol: "+0 -0.3", reason: "" }]);
  // The type sandbox read "nothing is put forward" before the Base's Decide landed: its own check is stale, the function's is not.
  const stale = await call("decideDrawingTemplateSandbox", { id: type.id, rev: type.rev });
  assert.deepEqual([stale.status, stale.error], [409, 'A Base change is put forward: "outline"']);
  // Two Decides that cross: the Base's lands between the type's own check and its write. The function reads again, under the lock.
  const baseRow = T("drawing_template_changes").find((c) => c.id === base.id);
  baseRow.state = "sandbox";
  const rpc = db.rpc;
  db.rpc = async (...a) => { db.rpc = rpc; baseRow.state = "put_forward"; return rpc(...a); };
  let crossed;
  try { crossed = await call("decideDrawingTemplateSandbox", { id: type.id, rev: type.rev }); } finally { db.rpc = rpc; }
  assert.deepEqual([crossed.status, crossed.error], [409, 'A Base change is put forward: "outline"']);
  assert.deepEqual(T("drawing_template_changes").filter((c) => c.state === "put_forward").map((c) => c.id), [base.id], "one is put forward");
  // A second press on a tab that still shows the in-play head: the state in plain words, never its stored name.
  const twice = await call("decideDrawingTemplateSandbox", { id: base.id, rev: base.rev });
  assert.deepEqual([twice.status, twice.error], [409, "The sandbox is put forward"]);
  const bring = await call("bringUpDrawingTemplateSandbox", { id: base.id, rev: base.rev });
  assert.deepEqual([bring.status, bring.error], [409, "The sandbox is put forward"]);
});

test("Save is serialised on the Base: a type Save under which the Base moved, a Base Save a type slipped under, a crossed pair", { skip }, async () => {
  const { T, db, ok, call, putForward, work, now } = await stage();
  const { sb } = await putForward({ part_type_id: "T1", name: "pins" }, [{ op: "add_rule", rule: RULE }]);
  await work(); await work();
  const rpc = db.rpc;
  const between = async (act, body) => { db.rpc = async (...a) => { db.rpc = rpc; await act(); return rpc(...a); }; try { return await call("saveDrawingTemplateChange", body); } finally { db.rpc = rpc; } };
  // The Base's pointer moves after Save read it and before the function runs: refused there, nothing written.
  // (A refused call puts the tables back from a snapshot, as a rolled-back transaction does: rows are found afresh each time.)
  const baseCat = () => T("drawing_render_specs").find((s) => s.name === "flat_panel");
  let r = await between(async () => { baseCat().current_version_id = "v2"; }, { id: sb.id, rev: sb.rev });
  assert.deepEqual([r.status, r.error, r.reason], [409, "Preview again", "The Base has a newer version"]);
  assert.equal(T("drawing_spec_versions").some((v) => v.name === "side_panel"), false);
  baseCat().current_version_id = "v3";
  // Another level put forward meanwhile: refused with which one.
  r = await between(async () => { T("drawing_template_changes").push(org({ id: "x-base", level: "base", part_type_id: null, name: "crossing", state: "put_forward", rev: 2, put_forward_at: now() })); }, { id: sb.id, rev: sb.rev });
  assert.deepEqual([r.status, r.error, r.reason], [409, "Not saved", 'A Base change is put forward: "crossing"']);
  const stray = T("drawing_template_changes").findIndex((c) => c.id === "x-base");
  assert.ok(stray >= 0);
  T("drawing_template_changes").splice(stray, 1);
  await ok("saveDrawingTemplateChange", { id: sb.id, rev: sb.rev });
  assert.equal(T("drawing_spec_versions").find((v) => v.name === "side_panel").base_version_id, "v3");

  // A Base Save: a type gets its first version between the read of the types and the function.
  T("part_types").push(org({ id: "T2", key: "door", name: "Door", sort_order: 20, retired_at: null }));
  const base = await putForward({ base: true, name: "outline" }, [{ op: "set_tolerance", kind: "outline", tol: "+0 -0.3", reason: "" }]);
  await work(); await work(); await work();
  r = await between(async () => {
    T("drawing_spec_versions").push(org({ id: "door1", name: "door", version: 1, kind: "template", body: { rules: [] }, body_sha256: SHA("0"), origin: "portal", base_version_id: "v3", created_at: now() }));
    T("drawing_render_specs").push(org({ name: "door", title: "Door", level: "type", part_numbers: [], current_version_id: "door1", template: true, portal_owned: true, part_type_id: "T2", agent: "portal" }));
  }, { id: base.sb.id, rev: base.sb.rev });
  assert.deepEqual([r.status, r.error, r.reason], [409, "Preview again", "A part type has a newer version"]);
  assert.equal(baseCat().current_version_id, "v3", "the Base did not move without every type");
  // Read again, the fan-out holds both types.
  const saved = await ok("saveDrawingTemplateChange", { id: base.sb.id, rev: base.sb.rev });
  assert.deepEqual(saved.fan_out.map((t) => t.name).sort(), ["Door", "Side panel"]);
  for (const name of ["side_panel", "door"]) {
    const cur = T("drawing_spec_versions").find((v) => v.id === T("drawing_render_specs").find((s) => s.name === name).current_version_id);
    assert.equal(cur.base_version_id, saved.version.id, `${name}'s current version pins the current Base`);
  }
});

// ---- Promote on a part type's rule set ---------------------------------------
test("Promote at Template scope on a drawing that is on a type version is refused before anything is written", { skip }, async () => {
  const { T, call, now } = await stage();
  const TB = { rules: [] };
  T("drawing_spec_versions").push(org({ id: "t1", name: "side_panel", version: 1, kind: "template", body: TB, body_sha256: await canonicalSha(TB), origin: "portal", base_version_id: "v3", change_id: null, created_at: now() }));
  T("drawing_render_specs").push(org({ name: "side_panel", title: "Side panel", level: "type", part_numbers: [], current_version_id: "t1", template: true, portal_owned: true, part_type_id: "T1", agent: "portal" }));
  const P = { v: 1, base: { name: "side_panel", version: 1 }, overrides: [] };
  T("drawing_spec_patches").push(org({ id: "p9", drawing_id: "d9", seq: 1, spec_version_id: "t1", patch: P, patch_sha256: await canonicalSha(P), status: "accepted", operations: [] }));
  T("drawings").push(org({ id: "d9", drawing_number: "RR-D-9", title: "X", owner_component_id: "c1", current_revision_id: "r9", spec_patch_id: "p9", render_spec: "side_panel" }));
  T("drawing_revisions").push(org({ id: "r9", drawing_id: "d9", revision: "A", status: "draft", spec_version_id: "t1", created_at: now() }));
  const before = [T("drawing_spec_versions").length, T("drawing_spec_patches").length];
  const r = await call("promoteDrawingSpecOps", { drawing_id: "d9", parent_seq: 1, ops: [{ op: "set_tolerance", kind: "outline", tol: "+0 -0.1", reason: "x" }] });
  assert.deepEqual([r.status, r.error, r.page], [409, "Change the part type on Drawing Templates", "drawing_templates"]);
  assert.deepEqual([T("drawing_spec_versions").length, T("drawing_spec_patches").length], before, "no version, no patch row");
  assert.equal(T("drawing_render_specs").find((s) => s.name === "side_panel").current_version_id, "t1", "the pointer did not move");
  // The same when the catalogue row is not there to say so: the version's own Base pin does.
  T("drawing_render_specs").splice(T("drawing_render_specs").findIndex((s) => s.name === "side_panel"), 1);
  const bare = await call("promoteDrawingSpecOps", { drawing_id: "d9", parent_seq: 1, ops: [{ op: "set_tolerance", kind: "outline", tol: "+0 -0.1", reason: "x" }] });
  assert.deepEqual([bare.status, bare.error], [409, "Change the part type on Drawing Templates"]);
});

// ---- Discard while a row is being drawn -------------------------------------
test("Discard while a preview row is at the worker: the job is failed, no upload is given, a late finish sweeps the folder", { skip }, async () => {
  const { T, files, ok, call, putForward } = await stage();
  const { sb } = await putForward({ part_type_id: "T1", name: "pins" }, [{ op: "add_rule", rule: RULE }]);
  // The worker takes one row and has not uploaded yet.
  let job = null;
  for (let n = 0; n < 20 && !(job && job.mode === "preview"); n++) {
    job = (await ok("pollDrawingRenderJob", { agent: "sim" })).job;
    if (job && job.mode !== "preview") await call("finishDrawingRender", { job_id: job.id, error: "no engine in this test" });
  }
  assert.equal(job.mode, "preview");
  const prefix = `drawing-templates/items/${job.template_item_id}/renders/${job.id}/`;
  const got = await ok("getDrawingTemplateSandbox", { id: sb.id });
  await ok("discardDrawingTemplateChange", { id: sb.id, rev: got.sandbox.rev });
  const jobRow = T("drawing_render_jobs").find((j) => j.id === job.id);
  assert.deepEqual([jobRow.status, jobRow.error], ["failed", "the sandbox was discarded"]);
  assert.deepEqual(T("drawing_template_items").filter((i) => i.change_id === sb.id && i.purpose === "preview").map((i) => i.status).sort(), ["cancelled", "cancelled"], "the queued row and the one at the worker");
  // The worker goes on: no URL; a file that landed on a URL issued before Discard is swept by its finish.
  const up = await call("drawingRenderUploadUrl", { job_id: job.id, file_name: "preview.pdf" });
  assert.equal(up.status, 409);
  files.set(`${prefix}preview.pdf`, "%PDF"); files.set(`${prefix}set_s1.png`, "png");
  const fin = await call("finishDrawingRender", { job_id: job.id, source_sha256: job.cad_sha256, result: {} });
  assert.deepEqual([fin.status, fin.error], [409, "Job is failed, not running"]);
  assert.deepEqual([...files.keys()].filter((k) => k.startsWith(prefix)), [], "no file left");
  assert.equal(T("drawing_template_items").find((i) => i.id === job.template_item_id).status, "cancelled", "never done under a discarded sandbox");
});

test("a finish that gets in before Discard's own job write still leaves no file and no done row", { skip }, async () => {
  const { T, files, ok, call, putForward } = await stage();
  const { sb } = await putForward({ part_type_id: "T1", name: "pins" }, [{ op: "add_rule", rule: RULE }]);
  let job = null;
  for (let n = 0; n < 20 && !(job && job.mode === "preview"); n++) {
    job = (await ok("pollDrawingRenderJob", { agent: "sim" })).job;
    if (job && job.mode !== "preview") await call("finishDrawingRender", { job_id: job.id, error: "no engine in this test" });
  }
  const prefix = `drawing-templates/items/${job.template_item_id}/renders/${job.id}/`;
  files.set(`${prefix}preview.pdf`, "%PDF");
  // The sandbox reads discarded while the job still reads running (the two writes of Discard, seen in between).
  T("drawing_template_changes").find((c) => c.id === sb.id).state = "discarded";
  assert.equal((await call("drawingRenderUploadUrl", { job_id: job.id, file_name: "x.png" })).error, "the sandbox was discarded");
  const fin = await call("finishDrawingRender", { job_id: job.id, source_sha256: job.cad_sha256, result: {} });
  assert.deepEqual([fin.status, fin.error], [409, "the sandbox was discarded"]);
  assert.deepEqual([T("drawing_render_jobs").find((j) => j.id === job.id).status, T("drawing_template_items").find((i) => i.id === job.template_item_id).status], ["failed", "cancelled"]);
  assert.deepEqual([...files.keys()].filter((k) => k.startsWith(prefix)), []);
});

// ---- a torn finish -----------------------------------------------------------
test("a row left running beside a closed job is closed by the next read and offered again", { skip }, async () => {
  const { T, ok, putForward, work } = await stage();
  const { sb } = await putForward({ part_type_id: "T1", name: "pins" }, [{ op: "add_rule", rule: RULE }]);
  const job = await work(); await work();
  // The job was closed and the item's own write was lost.
  const item = T("drawing_template_items").find((i) => i.id === job.template_item_id);
  Object.assign(item, { status: "running", summary: null, finished_at: null });
  const jobRow = T("drawing_render_jobs").find((j) => j.id === job.id);
  // Within the finish's own moment nothing is touched ...
  jobRow.finished_at = new Date().toISOString();
  let pv = await ok("getDrawingTemplatePreview", { id: sb.id });
  assert.deepEqual([pv.counts.running, pv.save.why], [1, "The preview is still running"]);
  // ... after it the row is closed, and Save is no longer held.
  jobRow.finished_at = new Date(Date.now() - 5 * 60000).toISOString();
  pv = await ok("getDrawingTemplatePreview", { id: sb.id });
  assert.deepEqual([item.status, item.error], ["failed", "the result was not recorded"]);
  assert.deepEqual([pv.counts.running, pv.rows.find((r) => r.key === "d:d2").state, pv.save.allowed], [0, "failed", true]);
  // "Preview the rest" draws it again.
  assert.equal((await ok("requestDrawingTemplatePreview", { id: sb.id, rev: sb.rev, rest: true })).queued, 1);
  await work();
  pv = await ok("getDrawingTemplatePreview", { id: sb.id });
  assert.equal(pv.summary_line, "2 of 2 · 2 PASS");
});

// ---- a sampled Save's Proof, and the sample that was last asked --------------
test("the Proof of a sampled Save reads its coverage; the sample is what was last asked", { skip }, async () => {
  const { T, ok, putForward, work } = await stage();
  const { sb } = await putForward({ part_type_id: "T1", name: "pins" }, [{ op: "add_rule", rule: RULE }]);
  // Decide queued both rows (two is under the limit): take them back, then ask one.
  await ok("cancelDrawingTemplatePreview", { id: sb.id });
  await ok("requestDrawingTemplatePreview", { id: sb.id, rev: sb.rev, only: ["d:d2"] });
  const row = () => T("drawing_template_changes").find((c) => c.id === sb.id);
  assert.deepEqual(row().preview_sample, ["d:d2"]);
  await work();
  let pv = await ok("getDrawingTemplatePreview", { id: sb.id });
  assert.deepEqual([pv.summary_line, pv.rows.map((r) => r.sampled)], ["1 of 2 · 1 PASS", [true, false]]);
  // "Preview the rest" keeps the sample (it is still what was asked); every row asked forgets it.
  await ok("requestDrawingTemplatePreview", { id: sb.id, rev: sb.rev, rest: true });
  assert.deepEqual(row().preview_sample, ["d:d2"]);
  await ok("cancelDrawingTemplatePreview", { id: sb.id });
  const saved = await ok("saveDrawingTemplateChange", { id: sb.id, rev: sb.rev, confirm: "Side panel" });
  const v = T("drawing_spec_versions").find((x) => x.id === saved.version.id);
  assert.deepEqual([v.coverage.previewed, v.coverage.rows, v.coverage.sampled], [1, 2, true]);
  const page = await ok("getDrawingTemplate", { part_type_id: "T1" });
  assert.deepEqual([page.history[0].proof, page.history[0].proof_warn], ["1 of 2", true]);
  const proof = await ok("getDrawingTemplatePreview", { version_id: v.id });
  assert.deepEqual([proof.summary_line, proof.warn, proof.rows.length], ["1 of 2 · 1 PASS · 1 not previewed", true, 1], "the figure of the button that opened it, and amber");

  const next = await putForward({ part_type_id: "T1", name: "more" }, [{ op: "add_rule", rule: RULE2 }]);
  const again = () => T("drawing_template_changes").find((c) => c.id === next.sb.id);
  await ok("cancelDrawingTemplatePreview", { id: next.sb.id });
  await ok("requestDrawingTemplatePreview", { id: next.sb.id, rev: next.sb.rev, only: ["p:c1"] });
  assert.deepEqual(again().preview_sample, ["p:c1"]);
  await ok("cancelDrawingTemplatePreview", { id: next.sb.id });
  const all = await ok("requestDrawingTemplatePreview", { id: next.sb.id, rev: next.sb.rev });
  assert.equal(again().preview_sample, null, "every row asked: the older sample is forgotten");
  assert.deepEqual(all.preview.rows.map((r) => [r.state, r.sampled]), [["queued", false], ["queued", false]]);
});

// ---- a Base version's Proof --------------------------------------------------
test("the Proof of a Base version is grouped as its preview was; a type version it made reads its own group", { skip }, async () => {
  const { T, ok, putForward, work, now } = await stage();
  const typeBody = { rules: [RULE], edges: {}, edge_band: {} };
  T("drawing_spec_versions").push(org({ id: "t1", name: "side_panel", version: 1, kind: "template", body: typeBody, body_sha256: await canonicalSha(typeBody), origin: "portal", base_version_id: "v3", created_at: now() }));
  T("drawing_render_specs").push(org({ name: "side_panel", title: "Side panel", level: "type", parts: null, part_numbers: [], current_version_id: "t1", template: true, portal_owned: true, part_type_id: "T1", agent: "portal" }));
  const { sb } = await putForward({ base: true, name: "outline" }, [{ op: "set_tolerance", kind: "outline", tol: "+0 -0.3", reason: "" }]);
  await work(); await work();
  await ok("cancelDrawingTemplatePreview", { id: sb.id });
  const saved = await ok("saveDrawingTemplateChange", { id: sb.id, rev: sb.rev, confirm: "Base" });
  const proof = await ok("getDrawingTemplatePreview", { version_id: saved.version.id });
  assert.deepEqual([proof.summary_line, proof.warn], ["2 of 3 · 2 PASS · 1 not previewed", true]);
  assert.deepEqual(proof.groups.map((g) => [g.name, g.line, g.warn]), [["Side panel", "2 rows", false], ["No part type", "1 row · 0 of 1 previewed", true]]);
  const t2 = T("drawing_spec_versions").find((v) => v.name === "side_panel" && v.version === 2);
  const typeProof = await ok("getDrawingTemplatePreview", { version_id: t2.id });
  assert.deepEqual([typeProof.summary_line, typeProof.warn, typeProof.rows.length, typeProof.groups], ["2 of 2 · 2 PASS", false, 2, null]);
});
