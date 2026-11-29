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

// ---- Phase 8 (docs/DRAWING_TEMPLATES.md §7; PHASE8 contract §2.3, §3.2) -----
// The Drawings tab's rows as getDrawingTemplate answers them, one typed drawing
// in each §2.3 state, for the page test (tests/phase8-page.test.mjs). The shapes
// are the contract's; the server's own answer is tested by phase8-api.
const part = (id, name, part_number) => ({ id, name, part_number });
const row = (o) => ({
  drawing_id: o.id, drawing_number: o.number, title: o.title ?? o.number, part: o.part, issue: o.issue ?? "A", status: o.status ?? "draft",
  template_label: o.on_words, state: o.state, tone: o.tone ?? null, on_words: o.on_words, effect: o.effect ?? null,
  own_settings: o.own ?? 0, candidate: o.candidate ?? null, can_rebase: !!o.can_rebase, rebase_blocked: o.rebase_blocked ?? null,
  type_name: o.type_name === undefined ? "Side panel" : o.type_name,
});
/** The type page of Side panel (current v2, Base v3): every state a typed drawing can be in. */
export const PHASE8_TYPE_ROWS = [
  row({ id: "dA", number: "RR-D-A", part: part("cA", "Side Panel A", "RR-10"), state: "current", on_words: "Side panel v2", own: 0 }),
  row({ id: "dB", number: "RR-D-B", part: part("cB", "Side Panel B", "RR-11"), state: "draft_behind", tone: "warn", effect: "changes", on_words: "v1 · v2 available", can_rebase: true, own: 2 }),
  row({ id: "dC", number: "RR-D-C", part: part("cC", "Side Panel C", "RR-12"), state: "draft_behind", tone: "muted", effect: "not_previewed", on_words: "v1 · v2 available · not previewed", can_rebase: true }),
  row({ id: "dD", number: "RR-D-D", part: part("cD", "Side Panel D", "RR-13"), state: "draft_pending", on_words: "v1 · v2 pending",
    candidate: { job_id: "JD", status: "done", words: "231 → 231 · 2 tolerances changed" } }),
  row({ id: "dD2", number: "RR-D-D2", part: part("cD2", "Side Panel D2", "RR-14"), state: "draft_pending", on_words: "v1 · v2 pending",
    candidate: { job_id: "JD2", status: "running", words: null } }),
  row({ id: "dE", number: "RR-D-E", part: part("cE", "Side Panel Right", "RR-2"), state: "draft_available_type", tone: "warn", effect: "changes", on_words: "Base v3 · Side panel v2 available", can_rebase: true, own: 5 }),
  row({ id: "dF", number: "RR-D-F", part: part("cF", "Side Panel F", "RR-15"), state: "type_changed", tone: "warn", on_words: "Type changed", can_rebase: true }),
  row({ id: "dB2", number: "RR-D-B2", part: part("cB2", "Side Panel B2", "RR-16"), state: "draft_behind", tone: "warn", effect: "changes", on_words: "v1 · v2 available", can_rebase: false, rebase_blocked: "job open" }),
  row({ id: "dG", number: "RR-D-G", part: part("cG", "Side Panel G", "RR-17"), status: "released", state: "released_same", tone: "muted", effect: "no_difference", on_words: "v1" }),
  row({ id: "dH", number: "RR-D-H", part: part("cH", "Side Panel H", "RR-18"), status: "released", state: "released_changes", tone: "warn", effect: "changes", on_words: "v1" }),
  row({ id: "dI", number: "RR-D-I", part: part("cI", "Side Panel I", "RR-19"), status: "released", state: "not_previewed", tone: "muted", effect: "not_previewed", on_words: "v1 · not previewed" }),
  row({ id: "dJ", number: "RR-D-J", part: part("cJ", "Side Panel J", "RR-20"), status: "released", state: "type_changed", tone: "warn", on_words: "Type changed" }),
  row({ id: "dK", number: "RR-D-K", part: part("c1", "Side Panel Left", "RR-1"), state: "per_part", tone: "muted", on_words: "side_panel_left v1", own: 1 }),
];
/** The Base page (Base v4): a Base-on drawing of an untyped part, one with no type, a typed one. */
export const PHASE8_BASE_ROWS = [
  row({ id: "dS", number: "RR-D-S", part: part("c3", "Shelf", "RR-3"), state: "base_behind", tone: "muted", effect: "no_difference", on_words: "Base v3 · v4 available", can_rebase: true, type_name: null }),
  row({ id: "dN", number: "RR-D-N", part: part("cN", "Plinth", "RR-30"), status: "released", state: "no_part_type", tone: "warn", on_words: "No part type", type_name: null }),
  row({ id: "dE", number: "RR-D-E", part: part("cE", "Side Panel Right", "RR-2"), state: "draft_available_type", tone: "warn", effect: "changes", on_words: "Base v3 · Side panel v2 available", can_rebase: true, own: 5, type_name: "Side panel" }),
];
/** The chips over rows, by the contract's §2.3 definitions (the server counts them; this is the page's expectation). */
export function phase8Chips(rows) {
  const draft = (r) => r.status === "draft";
  return {
    all: rows.length,
    drafts_behind: rows.filter((r) => draft(r) && ["draft_behind", "draft_available_type", "base_behind", "type_changed"].includes(r.state)).length,
    released_behind: rows.filter((r) => !draft(r) && ["released_changes", "released_same", "type_changed"].includes(r.state)).length,
    not_previewed: rows.filter((r) => r.effect === "not_previewed").length,
  };
}
/** getDrawingSpec's phase 8 keys for one drawing (contract §3.2). */
export function phase8Spec(o = {}) {
  const ts = o.template_state === undefined ? {
    state: "draft_available_type", tone: "warn",
    on: { name: "flat_panel", label: "Base", version: 3, id: "v3" }, target: { name: "side_panel", label: "Side panel", version: 1, id: "tv1" },
    effect: "changes", type_changed: false, no_part_type: false, candidate: null, can_rebase: true, rebase_blocked: null,
  } : o.template_state;
  return {
    template: o.template ?? { name: "flat_panel", version: 3, kind: "template", origin: "mac", spec_version_id: "v3", current_version: 3, current_version_id: "v3", drift: false, on_versions: {} },
    template_scope: { open: true, code: null, reason: null },
    part_type: o.part_type === undefined ? { id: "T1", name: "Side panel", key: "side_panel" } : o.part_type,
    template_state: ts,
    base: { version: 3, id: "v3" },
    own_settings: o.own_settings ?? 2,
    scope_gate: o.scope_gate ?? { open: true, code: null, reason: null, to: "sandbox", type: { id: "T1", name: "Side panel" } },
    rule_names: o.rule_names ?? { r_lowerpair: "Lower pair" },
    pending: o.pending ?? null,
    latest: o.latest ?? { patch_id: "p2", seq: 1, status: "accepted", patch: {} },
    head: o.head ?? { patch_id: "p2", seq: 1, status: "accepted", patch: {} },
    patch: o.patch ?? { patch_id: "p2", seq: 1, status: "accepted", patch: { v: 1, pairs: [{ D: 5, cc: 32 }], datums: { y_from_top_within: 60 } } },
    history: [],
  };
}
