// Test helper: one small register for the phase 6 page test (a Base at v3, a
// part type with two parts, an untyped part with a drawing) and a stand-in for
// the drawing worker's preview job. The same shapes as
// tests/drawing-templates-phase6-sim.test.mjs seeds inline.
import assert from "node:assert/strict";
import { canonicalSha } from "../../supabase/functions/_shared/drawing-spec-core.mjs";

export const ORG = "11111111-1111-4111-8111-111111111111";
export const SHA = (c) => c.repeat(64);
export const RULE = { id: "r_lowerpair", name: "Lower pair", at_least: 2, select: [{ t: "dia", D: 5 }, { t: "place", edge: "bottom", op: "within", v: 100 }], measure: { cc: { dir: "up", pitch: 32, must: "shall" } } };
export const RULE2 = { id: "r_topfixing", name: "Top fixing", at_least: 0, select: [{ t: "dia", D: 8 }], measure: { up: "top" } };

export async function seed({ T, now }) {
  const org = (r) => ({ organization_id: ORG, ...r });
  T("users").push({ id: "u1", email: "mq@rushroom.se" });
  T("part_types").push(org({ id: "T1", key: "side_panel", name: "Side panel", sort_order: 10, sheet_family: "flat", reference_component_id: "c1", reference_cad_model_revision_id: "mr1", reference_cad_file_id: "f1", reference_sha256: SHA("1"), retired_at: null }));
  for (const [id, n, name, type, pt] of [["c1", "RR-1", "Side Panel Left", "part", "T1"], ["c2", "RR-2", "Side Panel Right", "part", "T1"], ["c3", "RR-3", "Shelf", "part", null]]) {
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
  T("drawing_template_items").push(org({ id: "ref1", purpose: "reference", part_type_id: "T1", component_id: "c2", status: "done", created_at: now(), summary: { edges: { front: "x_min", rear: "x_max", bottom: "y_min", top: "y_max" } } }));
}

const dimsOf = (n, rule) => Array.from({ length: n }, (_, i) => ({ sheet: 2, view: "face 2", feature: `H${i}`, kind: i < 2 && rule ? "cc" : "pos_y", value: 10 + i, text: String(10 + i), tol: "±0.2", entity: i, at: { type: "hole", D: 5, axis: "Z", pos: [37, 10 + i] }, level: i < 2 && rule ? "type" : "base", rule: i < 2 && rule ? rule : null }));

/** The worker's part: take what the poll hands out and finish it as run_preview_job would. → the job, or null when the queue is empty. */
export function makeWorker(call, files) {
  return async function work({ verify = true } = {}) {
    // The page's own catch asks for features and a catch first (the pump's order): this worker has no engine and fails them.
    let job = null;
    for (let n = 0; n < 20; n++) {
      const poll = await call("pollDrawingRenderJob", { agent: "sim" });
      assert.equal(poll.status, 200, `poll: ${poll.error}`);
      job = poll.job;
      if (!job || job.mode === "preview") break;
      await call("finishDrawingRender", { job_id: job.id, error: "no engine in this test" });
    }
    if (!job) return null;
    assert.equal(job.mode, "preview");
    const prefix = `drawing-templates/items/${job.template_item_id}/renders/${job.id}/`;
    const side = (s, exit) => ({ exit, verify_ok: exit === 0, failure: null, failure_kind: null, spec_body_sha256: s.spec_body_sha256, type_body_sha256: s.type_body_sha256, patch_sha256: job.patch_sha256, sheets: 3, n: 5, verify: { round_trip: { n: 5, mismatches: 0 }, completeness_missing: [], wall_flags: [], regression: "OK" }, unmatched_rules: [], unmatched_overrides: [], misprints: [], unlinked_rows: 0 });
    const artifacts = { before: null, candidate: { pdf: `${prefix}preview.pdf`, pngs: [`${prefix}set_s1.png`], dimensions: `${prefix}dimensions.json`, entities: `${prefix}entities.json` } };
    const result = { mode: "preview", drawset_version: "sim", source_sha256: job.cad_sha256, sheets_identical: null, geometry_same: null, before: null, candidate: null, artifacts };
    if (job.before) {
      result.before = { ...side(job.before, 0), dimension_list_sha256: SHA("d") };
      files.set(`${prefix}before_dimensions.json`, JSON.stringify(dimsOf(5, null)));
      artifacts.before = { pngs: [`${prefix}before_set_s1.png`], dimensions: `${prefix}before_dimensions.json` };
      result.sheets_identical = false; result.geometry_same = true;
    }
    result.candidate = { ...side(job.candidate, verify ? 0 : 3), dimension_list_sha256: SHA("e"), base_default: 3, rules: [{ id: "r_lowerpair", name: "Lower pair", level: "type", taken: ["H0", "H1"], count: 2, at_least: 2, short: false, cc: { dir: "up" } }] };
    files.set(`${prefix}dimensions.json`, JSON.stringify(dimsOf(5, "r_lowerpair")));
    const fin = await call("finishDrawingRender", { job_id: job.id, source_sha256: job.cad_sha256, storage_path: artifacts.candidate.pdf, file_name: "preview.pdf", sha256: SHA("f"), result });
    assert.equal(fin.status, 200, `finish: ${fin.error}`);
    return job;
  };
}
