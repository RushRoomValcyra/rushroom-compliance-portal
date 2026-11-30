// Drawing Templates phase 8 — "On the drawing, effectivity", run: portal-api's
// actions against an in-memory database (tests/helpers/portal-api-sim.mjs).
// The state of each drawing (§7), Rebase across names and Keep, Rebase drafts
// through the pump, Keep on Type changed, Preview the rest, the carry after a
// Save, the release facts, the register's Template column, a new issue on a
// typed part, To sandbox; and the static rules (the tier line, not supplier,
// portal-ai's gate). The worker and Postgres are stood in for: this proves the
// function's own logic, not the engine and not migration 0075.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeDb, loadPortalApi, canRunTs } from "./helpers/portal-api-sim.mjs";
import { canonicalSha, ownSettingsCount } from "../supabase/functions/_shared/drawing-spec-core.mjs";
import { legacyToRules, applyRuleOps, emptyRuleBody, sidesFromEdges } from "../supabase/functions/_shared/template-rules-core.mjs";

const ORG = "11111111-1111-4111-8111-111111111111";
const SHA = (c) => c.repeat(64);
const skip = !canRunTs && "this node cannot import .ts files";
const EDGES = { front: "x_min", rear: "x_max", bottom: "y_min", top: "y_max" };
const PATCH = { v: 1, base: { name: "flat_panel", version: 3 }, pairs: [{ D: 5, cc: 32 }], datums: { y_from_top_within: 60 }, edge_band: { x_min: "EB 1" }, overrides: [] };
const BASE_BODY = { owner: "Rushroom AB", tolerances: { general: "ISO 2768-m", outline: "+0 -0.5", hole_position: "±0.2" }, plan: { face_order: "bottom_up" }, datums: { x: "min", y: "min", inside_face: "max", y_from_top_within: 0 } };
// Side panel v1 says what Right's patch says in two of its three entries: the "within 60 of the top" rule and the front band.
const TYPE_BODY = applyRuleOps(emptyRuleBody(), legacyToRules(PATCH, { sides: sidesFromEdges(EDGES) }).ops.filter((op) => op.op !== "add_rule" || op.rule.name.startsWith("Within"))).body;

/** The register: the Base v1-v3, Side panel v1 (saved through change C1), a legacy spec; Left, Right, a shelf, Back (released), Left legacy. */
async function fixture({ typeVersion = true } = {}) {
  const { db, T, files, now } = makeDb();
  const call = await loadPortalApi(db, { role: "rushroom", uid: "u1", email: "mq@rushroom.se", org: ORG });
  const ok = async (action, body) => { const r = await call(action, body); assert.equal(r.status, 200, `${action}: ${r.status} ${r.error} ${r.reason ?? ""}`); return r; };
  const org = (r) => ({ organization_id: ORG, ...r });
  T("users").push({ id: "u1", email: "mq@rushroom.se" });
  T("part_types").push(org({ id: "T1", key: "side_panel", name: "Side panel", sort_order: 10, sheet_family: "flat_panel", reference_component_id: null, retired_at: null }));
  T("part_types").push(org({ id: "T2", key: "door", name: "Door", sort_order: 20, sheet_family: "door", reference_component_id: null, retired_at: null }));
  for (const [id, n, name, pt] of [["c1", "RR-1", "Side Panel Left", "T1"], ["c2", "RR-2", "Side Panel Right", "T1"], ["c3", "RR-3", "Shelf", null], ["c5", "RR-5", "Back", "T1"], ["c6", "RR-6", "Left legacy", "T1"], ["c7", "RR-7", "Side Panel Spare", "T1"]]) {
    T("bom_components").push(org({ id, part_number: n, name, type: "part", part_type_id: pt, oem_number: null, description: null, lifecycle_status: "active" }));
    T("cad_models").push(org({ id: `m${id.slice(1)}`, component_id: id }));
    T("cad_model_revisions").push(org({ id: `mr${id.slice(1)}`, cad_model_id: `m${id.slice(1)}`, revision: "B", status: "released" }));
    T("cad_model_files").push(org({ id: `f${id.slice(1)}`, cad_model_revision_id: `mr${id.slice(1)}`, format: "step", sha256: SHA(id.slice(1)), file_name: `p${id.slice(1)}.step`, storage_path: `cad/p${id.slice(1)}.step` }));
  }
  for (const v of [1, 2, 3]) {
    const body = { ...BASE_BODY, tolerances: { ...BASE_BODY.tolerances, outline: v === 3 ? "+0 -0.5" : `+0 -0.${v}` } };
    T("drawing_spec_versions").push(org({ id: `v${v}`, name: "flat_panel", version: v, kind: "template", body, body_sha256: await canonicalSha(body), registered_by: "worker", origin: "mac", created_at: now() }));
  }
  const LEGACY = { parts: [{ step: "x" }], pairs: [{ D: 5, cc: 32 }] };
  T("drawing_spec_versions").push(org({ id: "L1", name: "side_panel_left", version: 1, kind: "part_spec", body: LEGACY, body_sha256: await canonicalSha(LEGACY), origin: "mac", created_at: now() }));
  T("drawing_render_specs").push(org({ name: "flat_panel", title: "Flat panel", level: "base", parts: 1, part_numbers: [], current_version_id: "v3", template: true, portal_owned: false, part_type_id: null, agent: "worker", updated_at: now() }));
  T("drawing_render_specs").push(org({ name: "side_panel_left", title: "Side panel left", level: "legacy", parts: 1, part_numbers: [], current_version_id: "L1", template: false, portal_owned: false, part_type_id: null, agent: "worker", updated_at: now() }));
  const typeSha = await canonicalSha(TYPE_BODY);
  if (typeVersion) {
    T("drawing_template_changes").push(org({ id: "C1", level: "type", part_type_id: "T1", name: "first rules", state: "saved", saved_version_id: "t1v1", rev: 3, origin: "page", from_drawing_id: null,
      start_body: emptyRuleBody(), operations: [], body: TYPE_BODY, body_sha256: typeSha, base_version_id: "v3", started_from_version_id: null, try_component_ids: [], created_at: now(), updated_at: now() }));
    T("drawing_spec_versions").push(org({ id: "t1v1", name: "side_panel", version: 1, kind: "template", body: TYPE_BODY, body_sha256: typeSha, origin: "portal", registered_by: "mq@rushroom.se", base_version_id: "v3", change_id: "C1", created_at: now() }));
    T("drawing_render_specs").push(org({ name: "side_panel", title: "Side panel", level: "type", parts: 1, part_numbers: [], current_version_id: "t1v1", template: true, portal_owned: true, part_type_id: "T1", agent: "portal", updated_at: now() }));
  }
  T("drawing_spec_patches").push(org({ id: "p2", drawing_id: "d2", seq: 1, spec_version_id: "v3", patch: PATCH, patch_sha256: await canonicalSha(PATCH), status: "accepted", operations: [], origin: "click", created_at: now() }));
  const issueResult = (n) => ({ edges: EDGES, rules: [{ id: "r_x", name: "Pin pairs, front", level: "type" }], source_sha256: SHA(n), artifacts: {} });
  const drawing = (id, comp, rev, status, spec, patch, specName) => {
    T("drawings").push(org({ id, drawing_number: `RR-D-${id.toUpperCase()}`, title: `Drawing ${id}`, owner_component_id: comp, current_revision_id: rev, spec_patch_id: patch, render_spec: specName, drawing_type: "engineering" }));
    T("drawing_components").push(org({ id: `l-${id}`, drawing_id: id, component_id: comp, role: "depicts" }));
    T("drawing_render_jobs").push(org({ id: `J-${id}`, mode: "issue", status: "done", drawing_id: id, component_id: comp, cad_model_revision_id: `mr${comp.slice(1)}`, cad_file_id: `f${comp.slice(1)}`, spec: specName, spec_version_id: spec, issue: "A", result: issueResult(comp.slice(1)), requested_at: now(), finished_at: now(), template_item_id: null }));
    T("drawing_revisions").push(org({ id: rev, drawing_id: id, revision: "A", status, source_cad_file_id: `f${comp.slice(1)}`, source_sha256: SHA(comp.slice(1)), spec_version_id: spec, render_job_id: `J-${id}`, storage_path: `drawings/${id}/a.pdf`, file_name: "a.pdf", created_at: now() }));
  };
  drawing("d2", "c2", "r2", "draft", "v3", "p2", "flat_panel");
  drawing("d3", "c3", "r3", "released", "v3", null, "flat_panel");
  drawing("d5", "c5", "r5", "released", "v3", null, "flat_panel");
  drawing("d6", "c6", "r6", "draft", "L1", null, "side_panel_left");
  return { db, T, files, now, call, ok, org };
}

const stateOf = async (ok, id) => (await ok("getDrawingSpec", { drawing_id: id })).template_state;

test("phase 8: where each drawing stands — getDrawingSpec, the type and Base pages, the register, the release facts", { skip }, async () => {
  const { T, call, ok } = await fixture();
  const spec = await ok("getDrawingSpec", { drawing_id: "d2" });
  assert.deepEqual(spec.part_type, { id: "T1", name: "Side panel", key: "side_panel" });
  assert.deepEqual([spec.template_state.state, spec.template_state.tone, spec.template_state.on_words, spec.template_state.effect, spec.template_state.can_rebase],
    ["draft_available_type", "warn", "Base v3 · Side panel v1 available", "not_previewed", true]);
  assert.deepEqual([spec.base.version, spec.own_settings, spec.own_settings === ownSettingsCount(PATCH)], [3, 3, true]);
  assert.deepEqual([spec.scope_gate.to, spec.scope_gate.open, spec.scope_gate.type], ["sandbox", true, { id: "T1", name: "Side panel" }]);
  assert.deepEqual(spec.rule_names, { r_x: "Pin pairs, front" });
  assert.equal(spec.template_scope.code, "base", "template_scope keeps its value");
  assert.deepEqual([(await stateOf(ok, "d3")).state, (await stateOf(ok, "d3")).on_words], ["no_part_type", "No part type"]);
  const back = await stateOf(ok, "d5");
  assert.deepEqual([back.state, back.tone, back.on_words, back.can_rebase], ["not_previewed", "muted", "Base v3 · not previewed", false]);
  const legacy = await stateOf(ok, "d6");
  assert.deepEqual([legacy.state, legacy.on_words, legacy.refusal], ["per_part", "side_panel_left v1", "per_part_to_type"]);

  // The type page: the drawings of its parts with their state; the Base page: every drawing on the Base or a type, grouped, No part type last.
  const page = await ok("getDrawingTemplate", { part_type_id: "T1" });
  assert.deepEqual(page.drawings.map((d) => [d.drawing_id, d.state, d.on_words, d.own_settings, d.can_rebase, d.issue, d.status]),
    [["d2", "draft_available_type", "Base v3 · Side panel v1 available", 3, true, "A", "draft"], ["d5", "not_previewed", "Base v3 · not previewed", 0, false, "A", "released"],
     ["d6", "per_part", "side_panel_left v1", 0, false, "A", "draft"]]);
  assert.deepEqual(page.drawings[0].part, { id: "c2", part_number: "RR-2", name: "Side Panel Right" });
  const basePage = await ok("getDrawingTemplate", { base: true });
  assert.deepEqual(basePage.drawings.map((d) => [d.drawing_id, d.type_name]), [["d2", "Side panel"], ["d5", "Side panel"], ["d3", null]]);

  // The register's Template column (Rushroom): the On words, the state and its tone.
  const reg = await ok("listDrawings", {});
  const row = (id) => reg.drawings.find((d) => d.id === id);
  assert.deepEqual([row("d2").template_label, row("d2").template_state, row("d2").template_tone], ["Base v3 · Side panel v1 available", "draft_available_type", "warn"]);
  assert.deepEqual([row("d3").template_label, row("d3").template_tone], ["No part type", "warn"]);

  // The release facts: by stored effect, never a gate.
  const before = await ok("previewRelease", { kind: "drawing", revision_id: "r2" });
  assert.ok(before.warnings.includes("template_not_previewed") && !before.warnings.includes("template_drift"), JSON.stringify(before.warnings));
  assert.deepEqual(before.template_effect, { state: "draft_available_type", effect: "not_previewed", target: { label: "Side panel", version: 1 } });
  // A stored preview row of C1 for Right, asked on Right as it is now, that changes the sheets: "template changed since".
  T("drawing_template_items").push({ organization_id: ORG, id: "pv-d2", purpose: "preview", change_id: "C1", drawing_id: "d2", status: "done", created_at: "2026-11-28T11:00:00Z",
    request: { on_version_id: "v3", drawing_revision_id: "r2", patch_sha256: await canonicalSha(PATCH), cad_sha256: SHA("2") }, summary: { verdict: "pass", sheets_identical: false } });
  const after = await ok("previewRelease", { kind: "drawing", revision_id: "r2" });
  assert.ok(after.warnings.includes("template_drift") && !after.warnings.includes("template_not_previewed"), JSON.stringify(after.warnings));
  assert.equal(after.can_release, before.can_release, "the facts never move can_release");
  const shelf = await ok("previewRelease", { kind: "drawing", revision_id: "r3" });
  assert.ok(shelf.warnings.includes("no_part_type"));
  assert.equal((await stateOf(ok, "d2")).effect, "changes");
  // A row asked on another patch is stale: it says nothing.
  T("drawing_template_items").find((i) => i.id === "pv-d2").request.patch_sha256 = SHA("0");
  assert.equal((await stateOf(ok, "d2")).effect, "not_previewed");
  assert.equal((await call("getDrawingTemplate", { part_type_id: "T1" })).status, 200);
});

test("phase 8: Rebase across names (Base v3 → Side panel v1), its refusals R1-R6, and Keep moving render_spec while the letter stays", { skip }, async () => {
  const { T, call, ok, now } = await fixture();
  const refuse = async (body, status, error) => assert.deepEqual(await call("rebaseDrawingSpec", body).then((r) => [r.status, r.error]), [status, error]);
  await refuse({ drawing_id: "d5", parent_seq: 0 }, 409, "Issue A is released; New issue from CAD renders the next letter on the current template");
  await refuse({ drawing_id: "d6", parent_seq: 0 }, 409, "side_panel_left is a per-part spec; moving it to Side panel is M5 (phase 9)");
  await refuse({ drawing_id: "d2", parent_seq: 0 }, 409, "parent_seq 0 is not the latest (1); reload the drawing");
  T("drawing_render_jobs").push({ organization_id: ORG, id: "Jopen", mode: "issue", status: "requested", drawing_id: "d2", component_id: "c2", requested_at: now() });
  await refuse({ drawing_id: "d2", parent_seq: 1 }, 409, "A render is open on this drawing; wait for it or cancel it");
  T("drawing_render_jobs").find((j) => j.id === "Jopen").status = "cancelled";

  const r = await ok("rebaseDrawingSpec", { drawing_id: "d2", parent_seq: 1 });
  assert.deepEqual([r.across, r.base, r.to.id, r.stripped.map((s) => s.path)], [true, { name: "side_panel", version: 1 }, "t1v1", ["datums.y_from_top_within", "edge_band.x_min"]]);
  assert.deepEqual(r.patch.pairs, [{ D: 5, cc: 32 }], "what the type does not say stays on the drawing");
  const carry = T("drawing_spec_patches").find((p) => p.id === r.patch_id);
  assert.deepEqual([carry.origin, carry.status, carry.spec_version_id, carry.prompt, carry.seq], ["carry", "proposed", "t1v1", "rebase Base v3 → Side panel v1", 2]);
  await refuse({ drawing_id: "d2", parent_seq: 2 }, 409, "v1 is pending; Keep or Discard it first");
  assert.deepEqual([(await stateOf(ok, "d2")).state, (await stateOf(ok, "d2")).on_words], ["draft_pending", "Base v3 · Side panel v1 pending"]);

  // The render and the Keep: the pins move, render_spec follows the kept version, the letter stays.
  const job = (await ok("requestDrawingRender", { mode: "iterate", component_id: "c2", cad_model_revision_id: "mr2", drawing_id: "d2", spec_patch_id: r.patch_id })).job;
  assert.deepEqual([job.spec, job.spec_version_id], ["side_panel", "t1v1"]);
  Object.assign(T("drawing_render_jobs").find((j) => j.id === job.id), { status: "done", result: { artifacts: { pdf: `drawings/d2/renders/${job.id}/c.pdf` }, file_name: "c.pdf", source_sha256: SHA("2") } });
  carry.status = "candidate";
  const kept = await ok("acceptDrawingIteration", { job_id: job.id });
  assert.equal(kept.revision, "A");
  const d2 = T("drawings").find((d) => d.id === "d2");
  const r2 = T("drawing_revisions").find((x) => x.id === "r2");
  assert.deepEqual([d2.render_spec, d2.spec_patch_id, r2.revision, r2.status, r2.spec_version_id], ["side_panel", r.patch_id, "A", "draft", "t1v1"]);
  assert.ok(!("status" in d2), "the drawing row carries no status");
  const st = await stateOf(ok, "d2");
  assert.deepEqual([st.state, st.on_words], ["current", "Side panel v1"]);
  await refuse({ drawing_id: "d2", parent_seq: 2 }, 409, "Side panel v1 is the current version; nothing to rebase onto");
});

test("phase 8: Rebase drafts — items through the pump, a carry and an ordinary iterate job each; released never queued; the skip reasons", { skip }, async () => {
  const { T, call, ok, now } = await fixture();
  // A second draft behind, with no patch of its own.
  T("drawings").push({ organization_id: ORG, id: "d7", drawing_number: "RR-D-D7", title: "Spare", owner_component_id: "c7", current_revision_id: "r7", spec_patch_id: null, render_spec: "flat_panel" });
  T("drawing_render_jobs").push({ organization_id: ORG, id: "J-d7", mode: "issue", status: "done", drawing_id: "d7", component_id: "c7", cad_model_revision_id: "mr7", cad_file_id: "f7", spec: "flat_panel", spec_version_id: "v3", issue: "A", result: { edges: EDGES }, requested_at: now(), template_item_id: null });
  T("drawing_revisions").push({ organization_id: ORG, id: "r7", drawing_id: "d7", revision: "A", status: "draft", source_cad_file_id: "f7", source_sha256: SHA("7"), spec_version_id: "v3", render_job_id: "J-d7", created_at: now() });

  const q = await ok("rebaseDrawingTemplateDrafts", { part_type_id: "T1" });
  assert.deepEqual(q.queued.map((x) => x.drawing_id).sort(), ["d2", "d7"]);
  assert.deepEqual(q.skipped.map((s) => [s.drawing_id, s.reason]).sort(), [["d5", "released"], ["d6", "per-part spec"]]);
  assert.deepEqual(await call("rebaseDrawingTemplateDrafts", { drawing_ids: ["d2"] }).then((r) => [r.status, r.skipped]), [200, [{ drawing_id: "d2", reason: "job open" }]], "an item already waiting is not queued twice");
  assert.deepEqual(await call("rebaseDrawingTemplateDrafts", { part_type_id: "T2" }).then((r) => [r.status, r.error]), [409, "No draft is behind"]);
  assert.deepEqual(await call("rebaseDrawingTemplateDrafts", { part_type_id: "T1", base: true }).then((r) => r.status), 400);
  const item2 = T("drawing_template_items").find((i) => i.id === q.queued.find((x) => x.drawing_id === "d2").item_id);
  assert.deepEqual([item2.purpose, item2.spec_version_id, item2.change_id, item2.spec_patch_id, item2.drawing_revision_id, item2.cad_sha256, item2.cad_file_id], ["rebase", "t1v1", "C1", "p2", "r2", SHA("2"), "f2"]);
  // d7 moves after it was queued: its item is skipped by the pump.
  T("drawing_spec_patches").push({ organization_id: ORG, id: "p7", drawing_id: "d7", seq: 1, spec_version_id: "v3", patch: {}, patch_sha256: SHA("7"), status: "proposed", operations: [], origin: "click", created_at: now() });

  // The pump: no job in this poll (the iterate job is real work, handed out by the next).
  assert.equal((await ok("pollDrawingRenderJob", { agent: "sim" })).job, null);
  const done = T("drawing_template_items").find((i) => i.id === item2.id);
  assert.deepEqual([done.status, !!done.job_id, done.summary.stripped.length], ["done", true, 2]);
  const job = T("drawing_render_jobs").find((j) => j.id === done.job_id);
  const carry = T("drawing_spec_patches").find((p) => p.id === done.spec_patch_id);
  assert.deepEqual([job.mode, job.status, job.spec, job.spec_version_id, job.spec_patch_id, job.replaces_revision_id, job.issue, job.template_item_id ?? null],
    ["iterate", "requested", "side_panel", "t1v1", carry.id, "r2", "A", null]);
  assert.deepEqual([carry.origin, carry.status, carry.job_id, carry.patch.base], ["carry", "proposed", job.id, { name: "side_panel", version: 1 }]);
  // The sim's clock is in the past (Postgres stamps requested_at with now()): the job is stamped now, or the timeouts would close it.
  job.requested_at = new Date().toISOString();
  const real = (await ok("pollDrawingRenderJob", { agent: "sim" })).job;
  assert.deepEqual([real.id, real.mode], [job.id, "iterate"], "the next poll hands out the iterate job");
  assert.equal((await ok("pollDrawingRenderJob", { agent: "sim" })).job, null);
  const item7 = T("drawing_template_items").find((i) => i.drawing_id === "d7" && i.purpose === "rebase");
  assert.deepEqual([item7.status, item7.error], ["skipped", "the drawing moved"]);
  const poll = await ok("getDrawingTemplateRebase", { item_ids: [item2.id, item7.id] });
  assert.deepEqual(poll.items.map((i) => [i.drawing_id, i.status, i.job_status, i.error]).sort(), [["d2", "done", "running", null], ["d7", "skipped", null, "the drawing moved"]]);
  assert.deepEqual(await call("rebaseDrawingTemplateDrafts", { drawing_ids: ["d2", "d5"] }).then((r) => r.skipped.map((s) => s.reason).sort()), ["job open", "released"]);
  assert.equal(T("drawing_template_items").filter((i) => i.purpose === "rebase" && i.drawing_id === "d5").length, 0, "a released issue is never queued");
});

test("phase 8: Type changed — derived; Keep stores the fact; a second change of type reads it again; Rebase goes to the new type's rule set", { skip }, async () => {
  const { T, call, ok, now } = await fixture();
  // Right drawn on Side panel v1, then the part becomes a Door (no version: the Base is the target).
  Object.assign(T("drawing_revisions").find((r) => r.id === "r2"), { spec_version_id: "t1v1" });
  Object.assign(T("drawings").find((d) => d.id === "d2"), { render_spec: "side_panel", spec_patch_id: null });
  T("drawing_spec_patches").length = 0;
  T("bom_components").find((c) => c.id === "c2").part_type_id = "T2";
  T("bom_component_history").push({ organization_id: ORG, id: "h1", component_id: "c2", change_type: "part_type_changed", changed_at: "2026-11-28T09:00:00Z" });
  let st = await stateOf(ok, "d2");
  assert.deepEqual([st.state, st.on_words, st.tone, st.type_changed, st.can_rebase], ["type_changed", "Type changed", "warn", true, true]);
  assert.deepEqual(await call("keepDrawingType", { drawing_id: "d6" }).then((r) => [r.status, r.error]), [409, "The drawing is not Type changed"]);
  const kept = await ok("keepDrawingType", { drawing_id: "d2" });
  assert.deepEqual([kept.ok, kept.state.state === "type_changed", kept.state.type_changed], [true, false, false]);
  const d2 = T("drawings").find((d) => d.id === "d2");
  assert.deepEqual([!!d2.type_kept_at, d2.type_kept_part_type_id], [true, "T2"]);
  assert.ok(T("bom_component_history").some((h) => h.component_id === "c2" && h.change_type === "updated" && /^Kept on Side panel v1 after a type change$/.test(h.notes)));
  // A later change of type reads Type changed again.
  T("bom_component_history").push({ organization_id: ORG, id: "h2", component_id: "c2", change_type: "part_type_changed", changed_at: new Date(Date.parse(d2.type_kept_at) + 60000).toISOString() });
  assert.equal((await stateOf(ok, "d2")).state, "type_changed");
  // Rebase from Type changed: onto the Door's rule set, which has no version — the Base.
  const r = await ok("rebaseDrawingSpec", { drawing_id: "d2", parent_seq: 0 });
  assert.deepEqual([r.across, r.base, r.stripped], [true, { name: "flat_panel", version: 3 }, []]);
  // A released issue is not kept: its next issue takes the new rule set.
  Object.assign(T("drawing_revisions").find((x) => x.id === "r5"), { spec_version_id: "t1v1" });
  T("drawings").find((d) => d.id === "d5").render_spec = "side_panel";
  T("bom_components").find((c) => c.id === "c5").part_type_id = "T2";
  assert.equal((await stateOf(ok, "d5")).state, "type_changed");
  assert.deepEqual(await call("keepDrawingType", { drawing_id: "d5" }).then((r) => [r.status, r.error]), [409, "Issue A is released; the next issue takes Base v3"]);
  void now;
});

test("phase 8: Preview the rest of a saved, still-current version; the pump admits the saved change; the three refusals", { skip }, async () => {
  const { T, call, ok } = await fixture();
  const refuse = async (body, error) => assert.deepEqual(await call("requestDrawingTemplatePreview", body).then((r) => [r.status, r.error]), [409, error]);
  await refuse({ version_id: "v2", rest: true }, "v2 is no longer current");
  await refuse({ version_id: "v3", rest: true }, "v3 was not saved through a sandbox; nothing to measure it against");
  const r = await ok("requestDrawingTemplatePreview", { version_id: "t1v1", rest: true });
  assert.deepEqual([r.queued, r.rows, r.change_id], [2, 2, "C1"]);
  const items = T("drawing_template_items").filter((i) => i.purpose === "preview" && i.change_id === "C1");
  assert.deepEqual(items.map((i) => i.drawing_id).sort(), ["d2", "d5"]);
  assert.equal(items[0].request.candidate_label.startsWith("Side panel v1"), true, "measured against the saved version: no number added");
  await refuse({ version_id: "t1v1", rest: true }, "Nothing is left to preview");
  // The pump draws a row of the saved change (it is not skipped as stale).
  const job = (await ok("pollDrawingRenderJob", { agent: "sim" })).job;
  assert.deepEqual([job?.mode, !!job?.candidate], ["preview", true]);
  assert.equal(T("drawing_template_changes").find((c) => c.id === "C1").state, "saved", "the change stays saved");
  assert.equal(T("drawing_spec_versions").find((v) => v.id === "t1v1").coverage ?? null, null, "the version's coverage is not rewritten");
  // A newer version of the type: v1 is no longer current.
  T("drawing_render_specs").find((s) => s.name === "side_panel").current_version_id = "v3";
  await refuse({ version_id: "t1v1", rest: true }, "v1 is no longer current");
});

test("phase 8: To sandbox from the Ask card — a sandbox named after the drawing, reused; no patch row; 422; the mark and the catch; catch refused on a new STEP", { skip }, async () => {
  const { T, call, ok, files } = await fixture();
  void files;
  const patchesBefore = T("drawing_spec_patches").length;
  const ops = [{ op: "add_pair", D: 5, cc: 32, reason: "" }, { op: "set_tolerance", kind: "outline", tol: "+0 -0.1", reason: "" }];
  const without = await call("promoteDrawingSpecOps", { drawing_id: "d2", parent_seq: 1, ops });
  assert.deepEqual([without.status, without.error, without.page], [409, "Change the Base on Drawing Templates", "drawing_templates"], "without `to` the gate answers as before");
  const a = await ok("promoteDrawingSpecOps", { drawing_id: "d2", parent_seq: 1, ops, to: "sandbox", selection: { sheet: 2, entities: [{ feature: "H3" }] } });
  assert.deepEqual([a.to, a.sandbox.name, a.sandbox.created, a.part_type_id, a.rules.map((x) => x.words.length > 0)], ["sandbox", "RR-D-D2", true, "T1", [true]]);
  assert.ok(a.not_carried.length >= 1, JSON.stringify(a.not_carried));
  const sb = T("drawing_template_changes").find((c) => c.id === a.change_id);
  assert.deepEqual([sb.level, sb.origin, sb.from_drawing_id, sb.seed_label, sb.state, sb.started_from_version_id, sb.operations.length], ["type", "drawing", "d2", "RR-D-D2", "sandbox", "t1v1", 1]);
  assert.equal(T("drawing_spec_patches").length, patchesBefore, "no patch row");
  assert.equal(T("drawing_spec_versions").filter((v) => v.name === "side_panel").length, 1, "no version");
  assert.ok(a.catch?.item_id && a.catch_refused === null);
  const mark = T("drawing_template_marks").find((m) => m.change_id === a.change_id);
  assert.deepEqual([mark.component_id, mark.hole_id, mark.cad_sha256, mark.rule_id], ["c2", "H3", SHA("2"), a.rules[0].id]);
  const again = await ok("promoteDrawingSpecOps", { drawing_id: "d2", parent_seq: 1, ops, to: "sandbox", selection: { entities: [] } });
  assert.deepEqual([again.change_id, again.sandbox.created, again.catch], [a.change_id, false, null], "the drawing's open sandbox is reused");
  const none = await call("promoteDrawingSpecOps", { drawing_id: "d2", parent_seq: 1, ops: [ops[1]], to: "sandbox" });
  assert.deepEqual([none.status, none.error], [422, "Nothing here can be a rule of Side panel"]);
  T("cad_model_files").find((f) => f.id === "f2").sha256 = SHA("9");
  const moved = await ok("promoteDrawingSpecOps", { drawing_id: "d2", parent_seq: 1, ops, to: "sandbox", selection: { entities: [{ feature: "H3" }] } });
  assert.deepEqual([moved.catch, moved.catch_refused], [null, "The STEP changed since this issue was drawn"]);
  // A drawing on a per-part spec has no sandbox to go to.
  const legacy = await call("promoteDrawingSpecOps", { drawing_id: "d6", parent_seq: 0, ops, to: "sandbox" });
  assert.equal(legacy.status, 400);
});

test("phase 8: a new issue of a typed part takes its type's version; an untyped part is typed first; another type's spec is refused", { skip }, async () => {
  const { T, call, ok } = await fixture();
  T("drawing_spec_versions").push({ organization_id: ORG, id: "t2v1", name: "door", version: 1, kind: "template", body: { rules: [] }, body_sha256: SHA("d"), origin: "portal", base_version_id: "v3", change_id: null });
  T("drawing_render_specs").push({ organization_id: ORG, name: "door", title: "Door", level: "type", parts: 1, part_numbers: [], current_version_id: "t2v1", template: true, portal_owned: true, part_type_id: "T2" });
  const typed = await ok("requestDrawingRender", { component_id: "c1", cad_model_revision_id: "mr1", title: "Left" });
  assert.deepEqual([typed.job.spec, typed.job.spec_version_id], ["side_panel", "t1v1"]);
  assert.equal(T("drawings").find((d) => d.id === typed.job.drawing_id).render_spec, "side_panel");
  const viaBase = await ok("requestDrawingRender", { component_id: "c7", cad_model_revision_id: "mr7", title: "Spare", spec: "flat_panel" });
  assert.equal(viaBase.job.spec, "side_panel", "the type's version whatever spec was sent");
  assert.deepEqual(await call("requestDrawingRender", { component_id: "c5", cad_model_revision_id: "mr5", title: "x", spec: "door" }).then((r) => [r.status, r.error]),
    [409, "The part is Side panel; its issue takes Side panel v1"]);
  assert.deepEqual(await call("requestDrawingRender", { component_id: "c5", cad_model_revision_id: "mr5", title: "x", spec: "side_panel" }).then((r) => [r.status, r.error]),
    [400, "Rebase moves a drawing to a part type"], "naming the part's own type keeps today's refusal");
  const shelf = await ok("requestDrawingRender", { component_id: "c3", cad_model_revision_id: "mr3", title: "Shelf 2", part_type_id: "T2" });
  assert.deepEqual([shelf.job.spec, T("bom_components").find((c) => c.id === "c3").part_type_id], ["door", "T2"]);
  const h = T("bom_component_history").find((x) => x.component_id === "c3" && x.change_type === "part_type_changed");
  assert.equal(h.notes, "Part type: none → Door");
  const left = await ok("requestDrawingRender", { component_id: "c6", cad_model_revision_id: "mr6", title: "Legacy", spec: "side_panel_left" });
  assert.equal(left.job.spec, "side_panel_left", "a legacy per-part spec by name stays");
});

/** The worker stood in for: one preview job polled, "rendered" and finished; null when none is left. */
function makeWorker(ok, files) {
  const dims = (n, rule) => Array.from({ length: n }, (_, i) => ({ sheet: 2, view: "face 2", feature: `H${i}`, kind: i < 2 && rule ? "cc" : "pos_y", value: 10 + i, text: String(10 + i), tol: "±0.2", at: { type: "hole", D: 5, axis: "Z", pos: [37, 10 + i] }, level: i < 2 && rule ? "type" : "base", rule: i < 2 && rule ? rule : null }));
  return async function work() {
    const job = (await ok("pollDrawingRenderJob", { agent: "sim" })).job;
    if (!job) return null;
    const prefix = `drawing-templates/items/${job.template_item_id}/renders/${job.id}/`;
    await ok("drawingRenderUploadUrl", { job_id: job.id, file_name: "preview.pdf" });
    const side = (s) => ({ exit: 0, verify_ok: true, failure: null, failure_kind: null, spec_body_sha256: s.spec_body_sha256, type_body_sha256: s.type_body_sha256, patch_sha256: job.patch_sha256, sheets: 3, n: 5, verify: { round_trip: { n: 5, mismatches: 0 }, completeness_missing: [], wall_flags: [], regression: "OK" }, unmatched_rules: [], unmatched_overrides: [], misprints: [], unlinked_rows: 0 });
    const artifacts = { before: null, candidate: { pdf: `${prefix}preview.pdf`, pngs: [`${prefix}set_s1.png`], dimensions: `${prefix}dimensions.json`, entities: `${prefix}entities.json` } };
    const result = { mode: "preview", drawset_version: "sim", source_sha256: job.cad_sha256, sheets_identical: null, geometry_same: null, before: null, candidate: { ...side(job.candidate), dimension_list_sha256: SHA("e") }, artifacts };
    files.set(`${prefix}dimensions.json`, JSON.stringify(dims(5, "r")));
    if (job.before) {
      result.before = { ...side(job.before), dimension_list_sha256: SHA("d") };
      files.set(`${prefix}before_dimensions.json`, JSON.stringify(dims(5, null)));
      artifacts.before = { pngs: [`${prefix}before_set_s1.png`], dimensions: `${prefix}before_dimensions.json` };
      result.sheets_identical = false; result.geometry_same = true;
    }
    const fin = await ok("finishDrawingRender", { job_id: job.id, source_sha256: job.cad_sha256, storage_path: artifacts.candidate.pdf, file_name: "preview.pdf", sha256: SHA("f"), result });
    return fin;
  };
}

test("phase 8: Save step 5 — the drawing a sandbox came from gets its carry after the Save; not written while an iteration is open", { skip }, async () => {
  const { T, ok, files } = await fixture({ typeVersion: false });
  const work = makeWorker(ok, files);
  async function saveFrom(drawingId, parentSeq, pair) {
    const to = await ok("promoteDrawingSpecOps", { drawing_id: drawingId, parent_seq: parentSeq, ops: [{ op: "add_pair", ...pair, reason: "" }], to: "sandbox" });
    let sb = (await ok("getDrawingTemplateSandbox", { id: to.change_id })).sandbox;
    const d = await ok("decideDrawingTemplateSandbox", { id: sb.id, rev: sb.rev });
    while (await work());
    sb = (await ok("getDrawingTemplateSandbox", { id: to.change_id })).sandbox;
    const facts = await ok("previewDrawingTemplateSave", { id: sb.id });
    void d;
    return await ok("saveDrawingTemplateChange", { id: sb.id, rev: sb.rev, confirm: facts.confirm?.word ?? undefined, request: "from Right" });
  }
  const saved = await saveFrom("d2", 1, { D: 5, cc: 32 });
  assert.deepEqual([saved.version.version, saved.carry.drawing_id, saved.carry.written, saved.carry.reason], [1, "d2", true, null]);
  const carry = T("drawing_spec_patches").find((p) => p.id === saved.carry.patch_id);
  assert.deepEqual([carry.origin, carry.status, carry.spec_version_id, carry.patch.base.name, carry.seq], ["carry", "proposed", saved.version.id, T("drawing_spec_versions").find((v) => v.id === saved.version.id).name, 2]);
  assert.equal(T("drawing_render_jobs").filter((j) => j.mode === "iterate").length, 0, "the carry is a proposal: no render is queued by the Save");
  // A second Save from Right while that carry is open: the Save stands, the carry is not written.
  const second = await saveFrom("d2", 2, { D: 8, cc: 64 });
  assert.deepEqual([second.version.version, second.carry.written, second.carry.reason], [2, false, "iteration open"]);
});

// ---- fixer: the review's findings ----------------------------------------------------

test("fixer 1/5: after a Rebase from Type changed the drawing reads pending; Keep on Type changed is refused, the carry's Keep is the act", { skip }, async () => {
  const { T, call, ok } = await fixture();
  Object.assign(T("drawing_revisions").find((r) => r.id === "r2"), { spec_version_id: "t1v1" });
  Object.assign(T("drawings").find((d) => d.id === "d2"), { render_spec: "side_panel", spec_patch_id: null });
  T("drawing_spec_patches").length = 0;
  T("bom_components").find((c) => c.id === "c2").part_type_id = "T2";
  assert.equal((await stateOf(ok, "d2")).state, "type_changed");
  const r = await ok("rebaseDrawingSpec", { drawing_id: "d2", parent_seq: 0 });
  const st = await stateOf(ok, "d2");
  assert.deepEqual([st.state, st.on_words, st.candidate?.patch_id, st.can_rebase], ["draft_pending", "Side panel v1 · Base v3 pending", r.patch_id, false]);
  const page = await ok("getDrawingTemplate", { base: true });
  assert.equal(page.drawings.find((d) => d.drawing_id === "d2").state, "draft_pending");
  assert.deepEqual(await call("keepDrawingType", { drawing_id: "d2" }).then((x) => [x.status, x.error]), [409, "The drawing is not Type changed"]);
});

test("fixer 3: Rebase drafts on the Base lists a released issue only when it is behind; 'No draft is behind' is reachable", { skip }, async () => {
  const { T, call, ok } = await fixture();
  const q = await ok("rebaseDrawingTemplateDrafts", { base: true });
  assert.deepEqual(q.queued.map((x) => x.drawing_id), ["d2"]);
  // d5 (released, behind, not previewed) is listed; d3 (released, untyped, current on the Base) is not.
  assert.deepEqual(q.skipped.map((s) => [s.drawing_id, s.reason]), [["d5", "released"]]);
  // Named, a released issue still says "released" whatever its state.
  assert.deepEqual(await call("rebaseDrawingTemplateDrafts", { drawing_ids: ["d3"] }).then((r) => r.skipped), [{ drawing_id: "d3", reason: "released" }]);
  // Only current released issues in scope: the refusal.
  T("drawing_template_items").length = 0;
  T("drawings").splice(0, T("drawings").length, ...T("drawings").filter((d) => d.id === "d3"));
  assert.deepEqual(await call("rebaseDrawingTemplateDrafts", { base: true }).then((r) => [r.status, r.error]), [409, "No draft is behind"]);
});

test("fixer 4/15: a refused new-issue request never types the part; an accepted one does", { skip }, async () => {
  const { T, call, ok, now } = await fixture();
  const c3 = () => T("bom_components").find((c) => c.id === "c3");
  const typedRows = () => T("bom_component_history").filter((h) => h.component_id === "c3" && h.change_type === "part_type_changed").length;
  // Another part's CAD revision.
  assert.equal((await call("requestDrawingRender", { component_id: "c3", cad_model_revision_id: "mr1", title: "x", part_type_id: "T1" })).status, 400);
  // A revision with no STEP.
  T("cad_model_revisions").push({ organization_id: ORG, id: "mr3b", cad_model_id: "m3", revision: "C", status: "draft" });
  assert.equal((await call("requestDrawingRender", { component_id: "c3", cad_model_revision_id: "mr3b", title: "x", part_type_id: "T1" })).status, 400);
  // A render already open on the drawing.
  T("drawing_render_jobs").push({ organization_id: ORG, id: "Jo3", mode: "issue", status: "requested", drawing_id: "d3", component_id: "c3", requested_at: new Date().toISOString() });
  const busy = await call("requestDrawingRender", { component_id: "c3", cad_model_revision_id: "mr3", drawing_id: "d3", part_type_id: "T1" });
  assert.deepEqual([busy.status, /already requested/.test(busy.error)], [400, true]);
  assert.deepEqual([c3().part_type_id, typedRows()], [null, 0], "no refusal typed the part");
  // A retired type is refused before anything is written.
  T("part_types").find((t) => t.id === "T2").retired_at = now();
  assert.deepEqual(await call("requestDrawingRender", { component_id: "c3", cad_model_revision_id: "mr3", title: "x", part_type_id: "T2" }).then((r) => [r.status, r.error]), [409, "Part type is retired"]);
  assert.equal(c3().part_type_id, null);
  // Accepted: typed, with its history row, and the job on the type's version.
  T("drawing_render_jobs").find((j) => j.id === "Jo3").status = "cancelled";
  const okd = await ok("requestDrawingRender", { component_id: "c3", cad_model_revision_id: "mr3", drawing_id: "d3", part_type_id: "T1" });
  assert.deepEqual([okd.job.spec, c3().part_type_id, typedRows()], ["side_panel", "T1", 1]);
});

test("fixer 8: Preview the rest on a Base version takes the typed drawings whose target is its fan-out type version", { skip }, async () => {
  const { T, ok, now } = await fixture();
  // A Base Save (change CB → v4) that fanned out to Side panel v2 (same change_id).
  const body4 = { ...BASE_BODY, tolerances: { ...BASE_BODY.tolerances, outline: "+0 -0.4" } };
  T("drawing_spec_versions").push({ organization_id: ORG, id: "v4", name: "flat_panel", version: 4, kind: "template", body: body4, body_sha256: await canonicalSha(body4), origin: "portal", change_id: "CB", created_at: now() });
  T("drawing_spec_versions").push({ organization_id: ORG, id: "t1v2", name: "side_panel", version: 2, kind: "template", body: TYPE_BODY, body_sha256: await canonicalSha(TYPE_BODY), origin: "portal", base_version_id: "v4", change_id: "CB", created_at: now() });
  T("drawing_template_changes").push({ organization_id: ORG, id: "CB", level: "base", part_type_id: null, name: "base change", state: "saved", saved_version_id: "v4", rev: 3, origin: "page", from_drawing_id: null,
    start_body: BASE_BODY, operations: [], body: body4, body_sha256: await canonicalSha(body4), base_version_id: "v3", started_from_version_id: "v3", try_component_ids: [], created_at: now(), updated_at: now() });
  T("drawing_render_specs").find((s) => s.name === "flat_panel").current_version_id = "v4";
  T("drawing_render_specs").find((s) => s.name === "side_panel").current_version_id = "t1v2";
  assert.equal((await stateOf(ok, "d2")).target.id, "t1v2", "Right's target is the fan-out version");
  const r = await ok("requestDrawingTemplatePreview", { version_id: "v4", rest: true });
  const items = T("drawing_template_items").filter((i) => i.purpose === "preview" && i.change_id === "CB");
  assert.ok(items.some((i) => i.drawing_id === "d2"), `typed Right is previewed: ${JSON.stringify(items.map((i) => i.drawing_id))}`);
  assert.ok(r.rows >= 1);
});

test("fixer 11: a Save from a sandbox seeded from a per-part drawing writes no carry onto the type (R6)", { skip }, async () => {
  const { T, ok, files, now } = await fixture({ typeVersion: false });
  const work = makeWorker(ok, files);
  const LP = { v: 1, base: { name: "side_panel_left", version: 1 }, pairs: [{ D: 5, cc: 32 }] };
  T("drawing_spec_patches").push({ organization_id: ORG, id: "p6", drawing_id: "d6", seq: 1, spec_version_id: "L1", patch: LP, patch_sha256: await canonicalSha(LP), status: "accepted", operations: [], origin: "click", created_at: now() });
  T("drawings").find((d) => d.id === "d6").spec_patch_id = "p6";
  assert.equal((await stateOf(ok, "d6")).state, "per_part");
  const made = await ok("createDrawingTemplateSandbox", { part_type_id: "T1", name: "from Left", from_drawing_id: "d6" });
  let sb = made.sandbox;
  assert.equal(T("drawing_template_changes").find((c) => c.id === sb.id).from_drawing_id, "d6");
  await ok("decideDrawingTemplateSandbox", { id: sb.id, rev: sb.rev });
  while (await work());
  sb = (await ok("getDrawingTemplateSandbox", { id: sb.id })).sandbox;
  const facts = await ok("previewDrawingTemplateSave", { id: sb.id });
  const saved = await ok("saveDrawingTemplateChange", { id: sb.id, rev: sb.rev, confirm: facts.confirm?.word ?? undefined, request: "from Left" });
  assert.deepEqual([saved.carry.drawing_id, saved.carry.written, saved.carry.reason], ["d6", false, "per-part spec"]);
  assert.equal(T("drawing_spec_patches").filter((p) => p.drawing_id === "d6").length, 1, "no carry row on Left");
});

test("fixer 12/13: To sandbox says every op it does not carry — drawing-level, refused, and a tolerance — in true words", { skip }, async () => {
  const { ok } = await fixture();
  const ops = [
    { op: "add_pair", D: 5, cc: 32, reason: "" },
    { op: "set_tolerance", kind: "outline", tol: "+0 -0.1", reason: "" },
    { op: "set_view", id: "A", scale: 5, reason: "" },
    { op: "frobnicate", reason: "" },
  ];
  const a = await ok("promoteDrawingSpecOps", { drawing_id: "d2", parent_seq: 1, ops, to: "sandbox" });
  const nc = a.not_carried;
  assert.ok(nc.some((n) => n.what === "set_view" && n.why === "drawing-level; not a rule"), JSON.stringify(nc));
  assert.ok(nc.some((n) => n.what === "frobnicate" && /unknown op/.test(n.why)), JSON.stringify(nc));
  assert.ok(nc.some((n) => /tolerance/.test(n.what) && n.why === "not a rule of Side panel"), JSON.stringify(nc));
  assert.ok(!nc.some((n) => n.why === "stays on the drawing"), "nothing is written to the drawing on this path");
});

test("fixer 14: a Rebase onto a type strips what the type inherits from the Base it pins", { skip }, async () => {
  const { T, ok } = await fixture();
  // The "within 60 of the top" rule moves from Side panel v1's own rules to Base v3 (the Base v1 pins).
  const t1 = T("drawing_spec_versions").find((v) => v.id === "t1v1");
  const within = t1.body.rules.find((r) => r.name.startsWith("Within"));
  t1.body = { ...t1.body, rules: t1.body.rules.filter((r) => r !== within) };
  T("drawing_spec_versions").find((v) => v.id === "v3").body.rules = [within];
  const r = await ok("rebaseDrawingSpec", { drawing_id: "d2", parent_seq: 1 });
  assert.deepEqual(r.stripped.map((s) => s.path), ["datums.y_from_top_within", "edge_band.x_min"], "inherited from the Base: the type says it");
  assert.equal(r.patch.datums?.y_from_top_within, undefined);
});

test("fixer 16: a Keep across names whose Keep-fact clear fails says so; a database without 0075 is tolerated", { skip }, async () => {
  const setup = async () => {
    const f = await fixture();
    const r = await f.ok("rebaseDrawingSpec", { drawing_id: "d2", parent_seq: 1 });
    const job = (await f.ok("requestDrawingRender", { mode: "iterate", component_id: "c2", cad_model_revision_id: "mr2", drawing_id: "d2", spec_patch_id: r.patch_id })).job;
    Object.assign(f.T("drawing_render_jobs").find((j) => j.id === job.id), { status: "done", result: { artifacts: { pdf: `drawings/d2/renders/${job.id}/c.pdf` }, file_name: "c.pdf", source_sha256: SHA("2") } });
    f.T("drawing_spec_patches").find((p) => p.id === r.patch_id).status = "candidate";
    Object.assign(f.T("drawings").find((d) => d.id === "d2"), { type_kept_at: "2026-11-28T09:00:00Z", type_kept_part_type_id: "T9" });
    return { ...f, job };
  };
  const a = await setup();
  a.db.failWrite = (table, patch) => (table === "drawings" && "type_kept_at" in patch ? "connection reset" : null);
  const bad = await a.call("acceptDrawingIteration", { job_id: a.job.id });
  assert.deepEqual([bad.status, /Keep on Type changed was not ended: connection reset/.test(bad.error)], [500, true]);
  const b = await setup();
  b.db.failWrite = (table, patch) => (table === "drawings" && "type_kept_at" in patch ? "Could not find the 'type_kept_at' column of 'drawings' in the schema cache" : null);
  assert.equal((await b.call("acceptDrawingIteration", { job_id: b.job.id })).status, 200);
  const c = await setup();
  const good = await c.call("acceptDrawingIteration", { job_id: c.job.id });
  const d2 = c.T("drawings").find((d) => d.id === "d2");
  assert.deepEqual([good.status, d2.render_spec, d2.type_kept_at, d2.type_kept_part_type_id], [200, "side_panel", null, null]);
});

test("fixer 18: listCadModels names each part's type; the CAD Models caller hands it to the render modal", { skip }, async () => {
  const { ok } = await fixture();
  const res = await ok("listCadModels", {});
  const of = (id) => res.cad_models.find((m) => m.component_id === id);
  assert.deepEqual([of("c1").part_type, of("c3").part_type], [{ id: "T1", name: "Side panel" }, null]);
  const app = readFileSync(new URL("../assets/app.js", import.meta.url), "utf8");
  const at = app.indexOf("`Drawing from Rev ${rev.revision}`)");
  const call = app.slice(app.lastIndexOf("onclick: () => drawingRenderModal(role, {", at), at);
  assert.match(call, /part_type: "part_type" in m \? m\.part_type : undefined/);
});

// ---- static: the rules every new action follows ----------------------------------
const api = readFileSync(new URL("../supabase/functions/portal-api/index.ts", import.meta.url), "utf8");
const ai = readFileSync(new URL("../supabase/functions/portal-ai/handlers/drawing-spec.ts", import.meta.url), "utf8");
const block = (name) => { const at = api.indexOf(`if (action === "${name}") {`); assert.ok(at > 0, name); const next = api.indexOf("if (action === ", at + 10); return api.slice(at, next); };

test("static: each new action is Rushroom only and none is a supplier action; no new heavy route", () => {
  for (const a of ["rebaseDrawingTemplateDrafts", "getDrawingTemplateRebase", "keepDrawingType"]) {
    assert.match(block(a), /^if \(action === "[a-zA-Z]+"\) \{\n\s+if \(role !== "rushroom"\) return json\(\{ error: "Rushroom only" \}, 403\);/, a);
  }
  const sup = api.match(/const SUPPLIER_ACTIONS = new Set\(\[([\s\S]*?)\]\)/) || api.match(/SUPPLIER_ACTIONS = \[([\s\S]*?)\]/);
  assert.ok(sup, "SUPPLIER_ACTIONS found");
  for (const a of ["rebaseDrawingTemplateDrafts", "getDrawingTemplateRebase", "keepDrawingType"]) assert.ok(!sup[1].includes(`"${a}"`), `${a} is a supplier action`);
  const heavy = readFileSync(new URL("../assets/api.js", import.meta.url), "utf8");
  assert.ok(!/HEAVY_ROUTES[^\n]*(rebaseDrawingTemplateDrafts|getDrawingTemplateRebase|keepDrawingType)/.test(heavy));
});

test("static: portal-ai admits a Template Send To sandbox through drawingScopeGate; the gate itself is unchanged", () => {
  assert.match(ai, /import \{ drawingScopeGate \} from "\.\.\/\.\.\/_shared\/render-job-core\.mjs";/);
  assert.match(ai, /if \(toSandbox\.to !== "sandbox"\) return json\(\{ error: gate\.reason \}, 400\);/);
  assert.match(ai, /templateScopeGate\(\{ version: \{ name: version\.name, kind: version\.kind, base_version_id: version\.base_version_id \?\? null \}, catalogue: cat \?\? null \}\)/);
});

test("static: the pump takes a rebase item before the not-built line; the carry is one helper; the Save writes the carry after its one RPC", () => {
  const pump = api.slice(api.indexOf("async function pumpOneTemplateItem("), api.indexOf("is not built yet"));
  assert.ok(pump.includes('if (item.purpose === "rebase") return await pumpRebaseItem(tdb, item, at, failItem);'));
  const save = block("saveDrawingTemplateChange");
  assert.ok(save.indexOf("carryAfterSave(") > save.indexOf('db.rpc("drawing_template_save"'), "the carry follows the Save");
  const pr = api.slice(api.indexOf("async function pumpRebaseItem("), api.indexOf("async function admitSavedChange("));
  assert.match(pr, /mode: "iterate"/);
  assert.ok(!/template_item_id/.test(pr.slice(pr.indexOf('tdb("drawing_render_jobs").insert('), pr.indexOf("}).select(\"id\")"))), "the iterate job carries no template item (0073:98)");
});
