// Drawing Templates phase 8 — "On the drawing, effectivity": the pure helpers
// (docs/DRAWING_TEMPLATES.md §7, §8; PHASE 8 contract §2, §3.1). No network, no DOM.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as RJC from "../supabase/functions/_shared/render-job-core.mjs";
import * as TRC from "../supabase/functions/_shared/template-rules-core.mjs";
import * as DSC from "../supabase/functions/_shared/drawing-spec-core.mjs";

const SHA = (c) => c.repeat(64);
const BASE3 = { id: "b3", name: "flat_panel", version: 3, kind: "template", change_id: null };
const BASE4 = { id: "b4", name: "flat_panel", version: 4, kind: "template", change_id: "chB" };
const SP1 = { id: "s1", name: "side_panel", version: 1, kind: "template", change_id: "ch1" };
const SP2 = { id: "s2", name: "side_panel", version: 2, kind: "template", change_id: "ch2" };
const SP3 = { id: "s3", name: "side_panel", version: 3, kind: "template", change_id: "ch3" };
const DOOR1 = { id: "d1", name: "door", version: 1, kind: "template", change_id: "chD" };
const LEFT1 = { id: "L1", name: "side_panel_left", version: 1, kind: "part_spec" };
const LEFT2 = { id: "L2", name: "side_panel_left", version: 2, kind: "part_spec" };
const CAT_BASE = { level: "base", part_type_id: null, title: "Flat panel" };
const CAT_SP = { level: "type", part_type_id: "T1", title: "Side panel", type_name: "Side panel" };
const CAT_DOOR = { level: "type", part_type_id: "T2", title: "Door", type_name: "Door" };
const CAT_LEGACY = { level: "legacy", part_type_id: null };
const T1 = { id: "T1", name: "Side panel" };
const T2 = { id: "T2", name: "Door" };
const DRAFT = { id: "I1", revision: "A", status: "draft", source_sha256: SHA("c") };
const RELEASED = { ...DRAFT, status: "released" };
const item = (change_id, over = {}, summary = { verdict: "pass", no_difference: false, sheets_identical: false }) => ({
  change_id, status: "done", created_at: "2026-11-28T10:00:00Z", summary,
  request: { on_version_id: "s1", drawing_revision_id: "I1", patch_sha256: null, cad_sha256: SHA("c"), ...over },
});
const st = (o) => RJC.drawingTemplateState({ issue: DRAFT, on: SP1, onCatalogue: CAT_SP, partType: T1, typeCurrent: SP1, baseCurrent: BASE3, sameNameCurrent: SP1, ...o });

// ---------------------------------------------------------------------------
// rebaseTarget
// ---------------------------------------------------------------------------
test("rebaseTarget: the type's current version, else the Base; per-part by name; R6 per-part onto a type", () => {
  // Typed part, on the Base: across names onto the type's version.
  assert.deepEqual(RJC.rebaseTarget({ on: BASE3, onCatalogue: CAT_BASE, partType: T1, typeCurrent: SP1, baseCurrent: BASE3 }), { target: SP1, across: true, refusal: null });
  // A type with no version: the Base.
  assert.deepEqual(RJC.rebaseTarget({ on: BASE3, onCatalogue: CAT_BASE, partType: T1, typeCurrent: null, baseCurrent: BASE4 }), { target: BASE4, across: false, refusal: null });
  // No type: the Base, even when the drawing sits on a type's rule set (across).
  assert.deepEqual(RJC.rebaseTarget({ on: SP1, onCatalogue: CAT_SP, partType: null, typeCurrent: null, baseCurrent: BASE3 }), { target: BASE3, across: true, refusal: null });
  // Within one rule set.
  assert.deepEqual(RJC.rebaseTarget({ on: SP1, onCatalogue: CAT_SP, partType: T1, typeCurrent: SP2, baseCurrent: BASE3 }), { target: SP2, across: false, refusal: null });
  // Another type now: across onto it.
  assert.deepEqual(RJC.rebaseTarget({ on: SP1, onCatalogue: CAT_SP, partType: T2, typeCurrent: DOOR1, baseCurrent: BASE3 }), { target: DOOR1, across: true, refusal: null });
  // Per-part: by its own name; untyped: no refusal.
  assert.deepEqual(RJC.rebaseTarget({ on: LEFT1, onCatalogue: CAT_LEGACY, partType: null, sameNameCurrent: LEFT2 }), { target: LEFT2, across: false, refusal: null });
  assert.deepEqual(RJC.rebaseTarget({ on: LEFT1, onCatalogue: CAT_LEGACY, partType: T1, typeCurrent: SP1, sameNameCurrent: LEFT2 }), { target: LEFT2, across: false, refusal: null }, "its own name moved: today's rule");
  // R6: per-part on a typed part with nothing newer of its own name.
  assert.deepEqual(RJC.rebaseTarget({ on: LEFT1, onCatalogue: CAT_LEGACY, partType: T1, typeCurrent: SP1, sameNameCurrent: LEFT1 }), { target: LEFT1, across: false, refusal: "per_part_to_type" });
  // A template kind on a legacy catalogue row is per-part (by name).
  assert.equal(RJC.rebaseTarget({ on: { ...BASE3, name: "door_v" }, onCatalogue: CAT_LEGACY, partType: null, sameNameCurrent: null }).target, null);
  assert.deepEqual(RJC.rebaseTarget({ on: null }), { target: null, across: false, refusal: null });
});

// ---------------------------------------------------------------------------
// drawingTemplateState: every state of §2.3
// ---------------------------------------------------------------------------
test("drawingTemplateState: current, no_part_type, per_part (with and without its own move)", () => {
  const cur = st({});
  assert.deepEqual([cur.state, cur.tone, cur.on_words, cur.target, cur.effect, cur.can_rebase], ["current", null, "Side panel v1", null, null, false]);
  const baseCur = st({ on: BASE3, onCatalogue: CAT_BASE, partType: null, typeCurrent: null, sameNameCurrent: BASE3 });
  assert.deepEqual([baseCur.state, baseCur.tone, baseCur.on_words, baseCur.no_part_type], ["no_part_type", "warn", "No part type", true]);
  const pp = st({ on: LEFT1, onCatalogue: CAT_LEGACY, partType: T1, typeCurrent: SP1, sameNameCurrent: LEFT1 });
  assert.deepEqual([pp.state, pp.tone, pp.on_words, pp.can_rebase, pp.refusal, pp.no_part_type], ["per_part", "muted", "side_panel_left v1", false, "per_part_to_type", false]);
  const ppMoved = st({ on: LEFT1, onCatalogue: CAT_LEGACY, partType: null, typeCurrent: null, sameNameCurrent: LEFT2 });
  assert.deepEqual([ppMoved.state, ppMoved.on_words, ppMoved.can_rebase, ppMoved.no_part_type], ["per_part", "side_panel_left v1 · v2 available", true, false]);
  assert.equal(RJC.drawingTemplateState({ on: null }).state, "no_spec");
});

test("drawingTemplateState: a draft behind, toned by its effect; two versions behind reads the target's rows only", () => {
  const notPv = st({ typeCurrent: SP2, sameNameCurrent: SP2 });
  assert.deepEqual([notPv.state, notPv.tone, notPv.effect, notPv.on_words, notPv.can_rebase, notPv.target.label], ["draft_behind", "muted", "not_previewed", "v1 · v2 available · not previewed", true, "Side panel"]);
  const changes = st({ typeCurrent: SP2, previewItems: [item("ch2")] });
  assert.deepEqual([changes.state, changes.tone, changes.effect, changes.on_words], ["draft_behind", "warn", "changes", "v1 · v2 available"]);
  const same = st({ typeCurrent: SP2, previewItems: [item("ch2", {}, { verdict: "pass", no_difference: true })] });
  assert.deepEqual([same.state, same.tone, same.effect], ["draft_behind", "muted", "no_difference"]);
  // On v1 with v3 current: v2's rows say nothing.
  const two = st({ typeCurrent: SP3, previewItems: [item("ch2")] });
  assert.deepEqual([two.effect, two.on_words], ["not_previewed", "v1 · v3 available · not previewed"]);
  // A stale fingerprint (the issue's file, the patch or the On moved) reads not previewed.
  for (const over of [{ cad_sha256: SHA("d") }, { patch_sha256: SHA("e") }, { drawing_revision_id: "I0" }, { on_version_id: "b3" }]) {
    assert.equal(st({ typeCurrent: SP2, previewItems: [item("ch2", over)] }).effect, "not_previewed", JSON.stringify(over));
  }
  // The newest matching row decides.
  const older = item("ch2", {}, { verdict: "pass", no_difference: true });
  const newer = { ...item("ch2"), created_at: "2026-11-28T11:00:00Z" };
  assert.equal(st({ typeCurrent: SP2, previewItems: [older, newer] }).effect, "changes");
  // A failed or skipped row is not a preview.
  assert.equal(st({ typeCurrent: SP2, previewItems: [{ ...item("ch2"), status: "skipped" }] }).effect, "not_previewed");
  // A target with no change (a Mac version) is never previewed.
  assert.equal(st({ typeCurrent: { ...SP2, change_id: null }, previewItems: [item("ch2")] }).effect, "not_previewed");
  // sheets identical and equal lists reads the same as no_difference.
  const ident = { verdict: "pass", sheets_identical: true, before: { dimension_list_sha256: SHA("1") }, candidate: { dimension_list_sha256: SHA("1") } };
  assert.equal(st({ typeCurrent: SP2, previewItems: [item("ch2", {}, ident)] }).effect, "no_difference");
});

test("drawingTemplateState: a fan-out type version reads the Base change's rows", () => {
  const fan = { ...SP2, change_id: "chB" };
  const s = st({ typeCurrent: fan, previewItems: [item("chB", {}, { verdict: "pass", no_difference: true })] });
  assert.deepEqual([s.state, s.effect, s.tone], ["draft_behind", "no_difference", "muted"]);
});

test("drawingTemplateState: on the Base with a typed part; the Base moved under an untyped part", () => {
  const avail = st({ on: BASE3, onCatalogue: CAT_BASE, typeCurrent: SP1, sameNameCurrent: BASE3 });
  assert.deepEqual([avail.state, avail.tone, avail.on_words, avail.can_rebase, avail.across, avail.target.label], ["draft_available_type", "warn", "Base v3 · Side panel v1 available", true, true, "Side panel"]);
  const bb = st({ on: BASE3, onCatalogue: CAT_BASE, partType: null, typeCurrent: null, baseCurrent: BASE4, sameNameCurrent: BASE4,
    previewItems: [item("chB", { on_version_id: "b3" })] });
  assert.deepEqual([bb.state, bb.tone, bb.effect, bb.on_words, bb.can_rebase], ["base_behind", "warn", "changes", "Base v3 · v4 available", true]);
  // A typed part whose type has no version: the Base, base_behind.
  const tv0 = st({ on: BASE3, onCatalogue: CAT_BASE, typeCurrent: null, baseCurrent: BASE4, sameNameCurrent: BASE4 });
  assert.deepEqual([tv0.state, tv0.on_words], ["base_behind", "Base v3 · v4 available · not previewed"]);
  // Never "Type changed" on the Base.
  assert.equal(avail.type_changed, false);
});

test("drawingTemplateState: pending, and the reasons Rebase is blocked", () => {
  const head = { id: "p9", status: "proposed", spec_version_id: "s2", job_id: "j9" };
  const pend = st({ typeCurrent: SP2, liveHead: head, headJob: { id: "j9", status: "running" } });
  assert.deepEqual([pend.state, pend.on_words, pend.candidate, pend.can_rebase], ["draft_pending", "v1 · v2 pending", { job_id: "j9", status: "running", patch_id: "p9" }, false]);
  const across = st({ on: BASE3, onCatalogue: CAT_BASE, typeCurrent: SP1, liveHead: { id: "p9", status: "candidate", spec_version_id: "s1", job_id: "j9" }, headJob: { id: "j9", status: "done" } });
  assert.deepEqual([across.state, across.on_words, across.candidate.status], ["draft_pending", "Base v3 · Side panel v1 pending", "done"]);
  const iter = st({ typeCurrent: SP2, liveHead: { id: "p8", status: "proposed", spec_version_id: "s1" } });
  assert.deepEqual([iter.state, iter.can_rebase, iter.rebase_blocked], ["draft_behind", false, "iteration open"]);
  const job = st({ typeCurrent: SP2, openJob: { id: "j1", status: "requested" } });
  assert.deepEqual([job.can_rebase, job.rebase_blocked], [false, "job open"]);
  // An accepted head is no open step.
  assert.equal(st({ typeCurrent: SP2, liveHead: { id: "p7", status: "accepted", spec_version_id: "s1" } }).can_rebase, true);
});

test("drawingTemplateState: released behind — same, changes, not previewed; never rebased", () => {
  const same = st({ issue: RELEASED, typeCurrent: SP2, previewItems: [item("ch2", {}, { verdict: "pass", no_difference: true })] });
  assert.deepEqual([same.state, same.tone, same.on_words, same.can_rebase], ["released_same", "muted", "v1", false]);
  const ch = st({ issue: RELEASED, typeCurrent: SP2, previewItems: [item("ch2")] });
  assert.deepEqual([ch.state, ch.tone, ch.on_words], ["released_changes", "warn", "v1"]);
  const np = st({ issue: RELEASED, typeCurrent: SP2 });
  assert.deepEqual([np.state, np.tone, np.on_words], ["not_previewed", "muted", "v1 · not previewed"]);
  const acrossNp = st({ issue: RELEASED, on: BASE3, onCatalogue: CAT_BASE, typeCurrent: SP1 });
  assert.deepEqual([acrossNp.state, acrossNp.on_words], ["not_previewed", "Base v3 · not previewed"]);
});

test("drawingTemplateState: Type changed; Keep holds; a second change of type reads Type changed again", () => {
  const onDoor = { on: DOOR1, onCatalogue: CAT_DOOR, partType: T1, typeCurrent: SP1, sameNameCurrent: DOOR1 };
  const tc = st(onDoor);
  assert.deepEqual([tc.state, tc.tone, tc.on_words, tc.type_changed, tc.can_rebase, tc.target.label, tc.across], ["type_changed", "warn", "Type changed", true, true, "Side panel", true]);
  const untyped = st({ ...onDoor, partType: null, typeCurrent: null });
  assert.deepEqual([untyped.state, untyped.target.id], ["type_changed", "b3"], "no type now: the Base is the target");
  const kept = { at: "2026-11-28T12:00:00Z", part_type_id: "T1" };
  const held = st({ ...onDoor, kept, history: [{ changed_at: "2026-11-28T11:00:00Z" }] });
  assert.deepEqual([held.state, held.type_changed], ["draft_behind", false], "kept: it reads as behind its new type");
  const again = st({ ...onDoor, kept, history: [{ changed_at: "2026-11-28T11:00:00Z" }, { changed_at: "2026-11-28T13:00:00Z" }] });
  assert.equal(again.state, "type_changed", "the part changed type after the Keep");
  const other = st({ ...onDoor, partType: T2, typeCurrent: DOOR1, kept: { at: kept.at, part_type_id: "T1" } });
  assert.equal(other.state, "current", "back on its own type: nothing to say");
  const rel = st({ ...onDoor, issue: RELEASED });
  assert.deepEqual([rel.state, rel.can_rebase], ["type_changed", false]);
});

test("drawingTemplateState: a Rebase from Type changed reads pending, with the carry's candidate (fixer 1, 5)", () => {
  // On Door v1, the part now Side panel; the Rebase's carry onto Side panel v1 is open.
  const onDoor = { on: DOOR1, onCatalogue: CAT_DOOR, partType: T1, typeCurrent: SP1, sameNameCurrent: DOOR1 };
  const patches = [
    { id: "p1", seq: 1, status: "accepted", spec_version_id: "d1", created_at: "2026-11-28T10:00:00Z" },
    { id: "p2", seq: 2, status: "candidate", spec_version_id: "s1", job_id: "j2", parent_patch_id: "p1", created_at: "2026-11-28T11:00:00Z" },
  ];
  const s = st({ ...onDoor, patches, accepted: patches[0], headJob: { id: "j2", status: "done" } });
  assert.deepEqual([s.state, s.on_words, s.candidate, s.can_rebase, s.type_changed],
    ["draft_pending", "Door v1 · Side panel v1 pending", { job_id: "j2", status: "done", patch_id: "p2" }, false, true]);
  // Its render still waiting for the worker: pending too, the job's own status passed on.
  const w = st({ ...onDoor, liveHead: patches[1], headJob: { id: "j2", status: "requested" } });
  assert.deepEqual([w.state, w.candidate.status], ["draft_pending", "requested"]);
  // A released issue never reads pending.
  assert.equal(st({ ...onDoor, issue: RELEASED, liveHead: patches[1] }).state, "type_changed");
});

test("drawingStateChips: the four chips and the queueable drafts", () => {
  const rows = [
    { state: "draft_behind", status: "draft", effect: "changes", can_rebase: true },
    { state: "draft_available_type", status: "draft", effect: "not_previewed", can_rebase: true },
    { state: "base_behind", status: "draft", effect: "no_difference", can_rebase: false },
    { state: "type_changed", status: "draft", effect: null, can_rebase: true },
    { state: "type_changed", status: "released", effect: null, can_rebase: false },
    { state: "released_same", status: "released", effect: "no_difference" },
    { state: "released_changes", status: "released", effect: "changes" },
    { state: "not_previewed", status: "released", effect: "not_previewed" },
    { state: "current", status: "draft" }, { state: "draft_pending", status: "draft" },
  ];
  assert.deepEqual(DSC.drawingStateChips(rows), { all: 10, drafts_behind: 4, released_behind: 3, not_previewed: 2, rebase_drafts: 3 });
  assert.deepEqual(DSC.drawingStateChips(null), { all: 0, drafts_behind: 0, released_behind: 0, not_previewed: 0, rebase_drafts: 0 });
});

// ---------------------------------------------------------------------------
// drawingScopeGate
// ---------------------------------------------------------------------------
test("drawingScopeGate: To sandbox on a governed drawing of a typed part; otherwise templateScopeGate's answer", () => {
  const tpl = { name: "flat_panel", kind: "template", base_version_id: null };
  const sb = RJC.drawingScopeGate({ version: tpl, catalogue: { level: "base" }, partType: T1 });
  assert.deepEqual(sb, { open: true, code: null, reason: null, to: "sandbox", type: { id: "T1", name: "Side panel" } });
  const onType = RJC.drawingScopeGate({ version: { name: "side_panel", kind: "template", base_version_id: "b3" }, catalogue: { level: "type", portal_owned: true }, partType: T1 });
  assert.equal(onType.to, "sandbox");
  // Untyped on the Base: closed as today.
  assert.deepEqual(RJC.drawingScopeGate({ version: tpl, catalogue: { level: "base" }, partType: null }), { ...RJC.templateScopeGate({ version: tpl, catalogue: { level: "base" } }), to: null, type: null });
  // A legacy template that may be promoted: Promote.
  const legacy = { name: "door_v", kind: "template", base_version_id: null };
  assert.deepEqual(RJC.drawingScopeGate({ version: legacy, catalogue: { level: "legacy", portal_owned: false }, partType: T1 }), { open: true, code: null, reason: null, to: "promote", type: null });
  // Per-part and none: as the gate.
  assert.equal(RJC.drawingScopeGate({ version: { name: "side_panel_left", kind: "part_spec" }, catalogue: { level: "legacy" }, partType: T1 }).code, "per_part");
  assert.equal(RJC.drawingScopeGate({ version: null, partType: T1 }).code, "none");
  // templateScopeGate itself is unchanged.
  assert.deepEqual(RJC.templateScopeGate({ version: tpl, catalogue: { level: "base" } }), { open: false, code: "base", reason: RJC.BASE_CLOSED_REASON });
});

// ---------------------------------------------------------------------------
// stripForType
// ---------------------------------------------------------------------------
const SIDES = { x_min: "front", x_max: "rear", y_min: "bottom", y_max: "top" };
const PATCH = {
  v: 1, base: { name: "flat_panel", version: 3 },
  pairs: [{ D: 5, cc: 32, on: "face" }, { D: 8, cc: 32 }],
  features: [{ D: 12, axis: "Z", name: "foot bore", depth_tol: "+1 -0" }],
  datums: { y_from_top_within: 60, y: "min" },
  edge_band: { x_min: "EB 1" },
  overrides: [{ kind: "dia", at: { type: "hole", D: 5, axis: "Z", pos: [1, 2] }, tol: "+0.1 -0" }],
  tolerances: { general: "ISO 2768-f" },
};
const seededBody = () => {
  const read = TRC.legacyToRules(PATCH, { sides: SIDES });
  return TRC.applyRuleOps(TRC.emptyRuleBody(), read.ops).body;
};

test("legacyToRules trace: each op and drop names its source entry; without trace the answer is as before", () => {
  const plain = TRC.legacyToRules(PATCH, { sides: SIDES });
  const traced = TRC.legacyToRules(PATCH, { sides: SIDES, trace: true });
  assert.deepEqual(traced.ops.map(({ from, what, ...op }) => op), plain.ops);
  assert.deepEqual(traced.ops.map((o) => o.from), ["pairs[0]", "pairs[1]", "features[0]", "datums.y_from_top_within", "edge_band.x_min"]);
  assert.ok(plain.ops.every((o) => !("from" in o)) && plain.dropped.every((d) => !("from" in d)));
  assert.deepEqual(traced.dropped.map((d) => d.from), ["pairs[1]", "overrides", "tolerances"]);
});

test("stripForType: what the type now says goes; what legacyToRules does not carry stays; unknown sides strip nothing; idempotent", () => {
  const body = seededBody();
  const { patch, stripped } = TRC.stripForType(PATCH, body, { sides: SIDES });
  assert.deepEqual(stripped.map((s) => s.path), ["pairs[0]", "features[0]", "datums.y_from_top_within", "edge_band.x_min"]);
  assert.ok(stripped.find((s) => s.path === "pairs[0]").rule_id.startsWith("r_"));
  assert.equal(stripped.find((s) => s.path === "edge_band.x_min").words, "Edge band on the front edge: EB 1");
  // Ø8 c/c 32 without "on: face" also pairs holes in an edge: the type does not say all of it.
  assert.deepEqual(patch.pairs, [{ D: 8, cc: 32 }]);
  assert.deepEqual(patch.features, []);
  assert.deepEqual(patch.datums, { y: "min" }, "a datum on its default edge is no rule: it stays");
  assert.deepEqual(patch.edge_band, {});
  assert.deepEqual(patch.overrides, PATCH.overrides, "overrides stay on the drawing");
  assert.deepEqual(patch.tolerances, PATCH.tolerances);
  assert.deepEqual(patch.base, PATCH.base);
  // Idempotent.
  const again = TRC.stripForType(patch, body, { sides: SIDES });
  assert.deepEqual([again.patch, again.stripped], [patch, []]);
  // Unknown sides: nothing.
  assert.deepEqual(TRC.stripForType(PATCH, body, {}), { patch: PATCH, stripped: [] });
  assert.deepEqual(TRC.stripForType(PATCH, body, { sides: { x_min: "front" } }).stripped, []);
  // A rule edited on the type (same id, other content) is not the drawing's row any more: it stays.
  const edited = { ...body, rules: body.rules.map((r, i) => (i === 0 ? { ...r, name: "Pin pairs" } : r)) };
  assert.ok(TRC.stripForType(PATCH, edited, { sides: SIDES }).patch.pairs.some((p) => p.D === 5));
  // The y datum stays while the band it places does.
  const noBand = { ...body, rules: body.rules.filter((r) => !/Within 60/.test(r.name)) };
  assert.deepEqual(TRC.stripForType(PATCH, noBand, { sides: SIDES }).patch.datums, { y_from_top_within: 60, y: "min" });
  // The input is never changed.
  assert.equal(PATCH.pairs.length, 2);
});

test("stripForType against the composed type body: a Base rule the type inherits is said by the type; one it switches off is not (fixer 14)", () => {
  const full = seededBody();
  const pairRule = full.rules.find((r) => r.id === TRC.stripForType(PATCH, full, { sides: SIDES }).stripped.find((x) => x.path === "pairs[0]").rule_id);
  // The pair rule lives on the Base the type pins, not in the type's own rules.
  const typeOwn = { ...full, rules: full.rules.filter((r) => r.id !== pairRule.id) };
  const baseBody = { rules: [pairRule] };
  assert.ok(!TRC.stripForType(PATCH, typeOwn, { sides: SIDES }).stripped.some((x) => x.path === "pairs[0]"), "the type's own rules alone do not say it");
  const composed = TRC.stripForType(PATCH, typeOwn, { sides: SIDES, baseBody });
  assert.ok(composed.stripped.some((x) => x.path === "pairs[0]" && x.rule_id === pairRule.id), "inherited from the Base: stripped");
  assert.deepEqual(composed.patch.pairs, [{ D: 8, cc: 32 }]);
  // Switched off on the type: the type does not say it, the drawing keeps it.
  const off = TRC.stripForType(PATCH, { ...typeOwn, off: [pairRule.id] }, { sides: SIDES, baseBody });
  assert.ok(!off.stripped.some((x) => x.path === "pairs[0]"));
  // A type rule of the same id replaces the Base's: an edited one is not the drawing's row.
  const replaced = TRC.stripForType(PATCH, { ...typeOwn, rules: [...typeOwn.rules, { ...pairRule, name: "Pin pairs" }] }, { sides: SIDES, baseBody });
  assert.ok(!replaced.stripped.some((x) => x.path === "pairs[0]"));
});

// ---------------------------------------------------------------------------
// drawing-spec-core
// ---------------------------------------------------------------------------
test("ownSettingsCount: the leaves of the accepted patch, v and base not counted", () => {
  assert.equal(DSC.ownSettingsCount(null), 0);
  assert.equal(DSC.ownSettingsCount(DSC.emptyPatch({ name: "flat_panel", version: 3 })), 6, "views and sheets hold set/add/remove");
  assert.equal(DSC.ownSettingsCount({ v: 1, base: { name: "x" }, pairs: [{}, {}], datums: { y_from_top_within: 60 }, _note: "x", empty: null }), 4);
});

test("ruleBehindRow: type rule, Base default, this drawing, no level", () => {
  const names = { r_pinpairs01: "Pin pairs, front" };
  assert.equal(DSC.ruleBehindRow({ kind: "pos_y", level: "type", rule: "r_pinpairs01" }, names), "from the bottom edge · Pin pairs, front · type");
  assert.equal(DSC.ruleBehindRow({ kind: "pos_x_far", level: "base", rule: null }, names), "from the rear edge · Base default · Base");
  assert.equal(DSC.ruleBehindRow({ kind: "cc", level: "drawing", rule: null }, names), "c/c · this drawing · drawing");
  assert.equal(DSC.ruleBehindRow({ kind: "pos_y", rule: "r_pinpairs01" }, names), null);
  assert.equal(DSC.ruleBehindRow(null, names), null);
  assert.equal(DSC.ruleBehindRow({ kind: "pos_y", level: "type", rule: "r_unknown001" }, {}), "from the bottom edge · r_unknown001 · type");
  assert.deepEqual([...DSC.LEVELS], ["callout", "drawing", "template"], "the scopes stay three (D4)");
});
