// Drawing Templates phase 1 — the pure helpers (docs/DRAWING_TEMPLATES.md
// §4.5, §5.2, §6). The pump order and its age tie-break, the sandbox title
// block, today's flat_panel v3 in words (the exact lines the Base page shows)
// and the compare lines between v1, v2 and v3.
import { test } from "node:test";
import assert from "node:assert/strict";

const R = await import(new URL("../supabase/functions/_shared/render-job-core.mjs", import.meta.url));
const S = await import(new URL("../supabase/functions/_shared/drawing-spec-core.mjs", import.meta.url));

// flat_panel v3 as the portal holds it (fusion_scripts/specs/flat_panel.yaml).
const V3 = {
  ctq: [], date: null, plan: { face_order: "bottom_up" }, group: "Auto", issue: "A", owner: "VALCYRA AB",
  pairs: [], parts: [], title: null, change: [],
  datums: { x: "min", y: "min", inside_face: "max", y_from_top_within: 0 },
  features: [], set_name: "template", template: "flat_panel",
  tolerances: {
    general: "ISO 2768-m", outline: "+0 -0.5", hole_depth: "+0.3 -0", groove_depth: "+0.3 -0",
    groove_width: "+0.2 -0", pocket_depth: "+0.3 -0", hole_position: "±0.2", edge_bore_depth: "+1 -0",
    counterbore_depth: "+0.3 -0",
  },
  designed_by: "VALCYRA",
};
const { plan: _plan, ...V1 } = V3;                       // v1 = v3 without plan
const V2 = { ...V3, plan: { face_order: "top_down" } };   // v2 = v3 with top_down

test("pickNextItem: purpose order first, then the oldest, then the id; queued only", () => {
  assert.deepEqual(R.ITEM_PUMP_ORDER, ["features", "catch", "preview", "rebase", "reference", "try"]);
  const items = [
    { id: "a", purpose: "reference", status: "queued", created_at: "2026-11-28T10:00:00Z" },
    { id: "b", purpose: "try", status: "queued", created_at: "2026-11-28T09:00:00Z" },
    { id: "c", purpose: "preview", status: "queued", created_at: "2026-11-28T11:00:00Z" },
    { id: "d", purpose: "features", status: "running", created_at: "2026-11-28T08:00:00Z" },
  ];
  assert.equal(R.pickNextItem(items).id, "c", "a preview goes before a reference and a try");
  assert.equal(R.pickNextItem(items.filter((i) => i.id !== "c")).id, "a", "a reference goes before a try, however old the try");
  const same = [
    { id: "y", purpose: "reference", status: "queued", created_at: "2026-11-28T10:00:00Z" },
    { id: "x", purpose: "reference", status: "queued", created_at: "2026-11-28T10:00:00Z" },
    { id: "w", purpose: "reference", status: "queued", created_at: "2026-11-28T10:00:01Z" },
  ];
  assert.equal(R.pickNextItem(same).id, "x", "same age: the lower id");
  assert.equal(R.pickNextItem([{ id: "z", purpose: "reference", status: "cancelled", created_at: "2026-11-28T10:00:00Z" }]), null);
  assert.equal(R.pickNextItem([]), null);
  assert.equal(R.pickNextItem(null), null);
});

test("sandboxTitleBlock: SANDBOX / S and the part's name", () => {
  assert.deepEqual(R.sandboxTitleBlock("Side Panel Left"), { drawing_number: "SANDBOX", issue: "S", title: "Side Panel Left" });
  assert.deepEqual(R.sandboxTitleBlock(null), { drawing_number: "SANDBOX", issue: "S", title: "Reference" });
  assert.deepEqual(R.sandboxTitleBlock("Side Panel Left", "B"), { drawing_number: "SANDBOX", issue: "S", title: "Side Panel Left", cad_revision: "B" });
});

test("describeTemplateBody(v3): the five lines of the Base page, exactly", () => {
  assert.deepEqual(S.describeTemplateBody(V3), {
    title_block: "Owner VALCYRA AB · Designed by VALCYRA · General tolerance ISO 2768-m",
    tolerances: "Outline +0 / −0.5 · Hole positions ±0.2 · Depth of holes in the face +0.3 / −0 · Depth of holes in an edge +1 / −0 · Pocket depth +0.3 / −0 · Groove width +0.2 / −0 · Groove depth +0.3 / −0 · Counterbore depth +0.3 / −0",
    sheets: "Face sheets bottom band first · Views and scales per part",
    edges: "Front edge as modelled · Inside face most blind holes",
    rules: [],
  });
  // No key name, no YAML word reaches a line.
  const text = Object.values(S.describeTemplateBody(V3)).flat().join(" ");
  for (const k of ["flat_panel", "face_order", "bottom_up", "hole_position", "designed_by"]) assert.ok(!text.includes(k), `${k} is shown`);
});

test("describeTemplateBody: a missing plan drops the face-sheet phrase; a missing kind is left out", () => {
  assert.equal(S.describeTemplateBody(V1).sheets, "Views and scales per part");
  const { outline: _o, ...tol } = V3.tolerances;
  assert.ok(!S.describeTemplateBody({ ...V3, tolerances: tol }).tolerances.includes("Outline"));
  assert.equal(S.describeTemplateBody({ ...V3, owner: null }).title_block, "Designed by VALCYRA · General tolerance ISO 2768-m");
});

test("diffTemplateBodies: v1→v3, v2→v3, v3→v3", () => {
  assert.deepEqual(S.diffTemplateBodies(V1, V3), ["+ Face sheets bottom band first"]);
  assert.deepEqual(S.diffTemplateBodies(V2, V3), ["Face sheets top band first → bottom band first"]);
  assert.deepEqual(S.diffTemplateBodies(V3, V3), ["No differences."]);
  assert.deepEqual(S.diffTemplateBodies(V3, V1), ["− Face sheets bottom band first"]);
});

test("diffTemplateBodies: a changed value by subject; keys outside the words are counted", () => {
  const wider = { ...V3, tolerances: { ...V3.tolerances, outline: "+0 -1" } };
  assert.deepEqual(S.diffTemplateBodies(V3, wider), ["Outline +0 / −0.5 → +0 / −1"]);
  assert.deepEqual(S.diffTemplateBodies(V3, { ...V3, unknown_key: 1 }), ["1 other settings changed"]);
  assert.deepEqual(S.diffTemplateBodies(V3, { ...V3, datums: { ...V3.datums, x: "max" } }), ["1 other settings changed"], "datums count as other settings");
  assert.deepEqual(S.diffTemplateBodies(V3, { ...V3, date: "2026-11-28", issue: "B" }), ["No differences."], "per-render facts are not settings");
});

test("diffTemplateBodies: a tolerance kind outside the described list counts as another setting", () => {
  const more = { ...V3, tolerances: { ...V3.tolerances, chamfer: "+0.2 -0" } };
  assert.deepEqual(S.diffTemplateBodies(V3, more), ["1 other settings changed"]);
  assert.deepEqual(S.diffTemplateBodies(more, more), ["No differences."]);
});

test("partTypeChange: not found, unchanged, reference refused, change", () => {
  const side = { id: "t-side", name: "Side panel" };
  assert.deepEqual(R.partTypeChange(null, "t-side", null), { kind: "refused", reason: "Part not found" });
  assert.deepEqual(R.partTypeChange({ part_type_id: "t-side" }, "t-side", side), { kind: "unchanged" });
  assert.deepEqual(R.partTypeChange({ part_type_id: null }, null, null), { kind: "unchanged" });
  assert.deepEqual(R.partTypeChange({}, null, null), { kind: "unchanged" }, "a missing column reads as none");
  assert.deepEqual(R.partTypeChange({ part_type_id: "t-side" }, "t-shelf", side), { kind: "refused", reason: "Reference of part type Side panel" });
  assert.deepEqual(R.partTypeChange({ part_type_id: "t-side" }, null, side), { kind: "refused", reason: "Reference of part type Side panel" }, "a reference cannot be cleared");
  assert.deepEqual(R.partTypeChange({ part_type_id: null }, "t-side", side), { kind: "change", from: null }, "a reference may take its own type");
  assert.deepEqual(R.partTypeChange({ part_type_id: "t-shelf" }, null, null), { kind: "change", from: "t-shelf" });
});

test("sandboxFinishCheck: STEP, template, sheets; a failed verify is a result", () => {
  const A = "a".repeat(64), B = "b".repeat(64), C = "c".repeat(64);
  const sheets = { pdf: "x/sandbox.pdf", pngs: ["x/1.png"] };
  const base = { result: { source_sha256: A, spec_sha256: B }, bodySourceSha: null, itemCadSha: A, versionSha: B, sheets };
  assert.deepEqual(R.sandboxFinishCheck(base), { source: A, verify_ok: true, verify: null });
  assert.deepEqual(R.sandboxFinishCheck({ ...base, itemCadSha: C }), { error: "STEP changed while drawing" });
  assert.deepEqual(R.sandboxFinishCheck({ ...base, result: { spec_sha256: B } }), { error: "STEP changed while drawing" }, "no source sha at all");
  assert.equal(R.sandboxFinishCheck({ ...base, result: { spec_sha256: B }, bodySourceSha: A.toUpperCase() }).source, A, "the body's source sha is the fallback");
  assert.deepEqual(R.sandboxFinishCheck({ ...base, versionSha: C }), { error: "Template changed while drawing" });
  assert.deepEqual(R.sandboxFinishCheck({ ...base, versionSha: null }), { error: "Template changed while drawing" }, "the version is gone");
  assert.equal(R.sandboxFinishCheck({ ...base, result: { source_sha256: A, spec_body_sha256: B } }).verify_ok, true, "spec_body_sha256 is accepted");
  assert.deepEqual(R.sandboxFinishCheck({ ...base, sheets: { pdf: "x.pdf", pngs: [] } }), { error: "No sheets uploaded" });
  assert.deepEqual(R.sandboxFinishCheck({ ...base, sheets: { pdf: null, pngs: ["1.png"] } }), { error: "No sheets uploaded" });
  assert.equal(R.sandboxFinishCheck({ ...base, result: { ...base.result, verify_ok: false } }).verify_ok, false);
  const reg = R.sandboxFinishCheck({ ...base, result: { ...base.result, verify: { regression: "fail" } } });
  assert.equal(reg.verify_ok, false);
  assert.deepEqual(reg.verify, { regression: "fail" });
});

// ----------------------------------------------------------------- phase 5: a sandbox's own render
const SHA_A = "a".repeat(64), SHA_B = "b".repeat(64), SHA_C = "c".repeat(64), SHA_T = "d".repeat(64);

test("sandboxRenderState: the six states; stale by working copy, by Base, by STEP", () => {
  const now = { bodySha: SHA_T, baseVersionId: "base-v3", cadSha: SHA_A };
  const item = (status, over = {}) => ({ status, request: { body_sha256: SHA_T }, spec_version_id: "base-v3", cad_sha256: SHA_A, ...over });
  assert.equal(R.sandboxRenderState(null, now), "none");
  assert.equal(R.sandboxRenderState(undefined), "none");
  assert.equal(R.sandboxRenderState(item("queued"), now), "queued");
  assert.equal(R.sandboxRenderState(item("running"), now), "running");
  assert.equal(R.sandboxRenderState(item("done"), now), "fresh");
  assert.equal(R.sandboxRenderState(item("done", { cad_sha256: SHA_A.toUpperCase() }), now), "fresh", "hex case is not a difference");
  assert.equal(R.sandboxRenderState(item("done", { request: { body_sha256: SHA_B } }), now), "stale", "the working copy moved");
  assert.equal(R.sandboxRenderState(item("done", { spec_version_id: "base-v2" }), now), "stale", "the Base moved");
  assert.equal(R.sandboxRenderState(item("done", { cad_sha256: SHA_C }), now), "stale", "the STEP moved");
  assert.equal(R.sandboxRenderState(item("done", { request: null }), now), "stale", "an item with no fingerprint is never fresh");
  assert.equal(R.sandboxRenderState(item("done"), {}), "stale", "nothing to compare with is not fresh");
  for (const s of ["failed", "cancelled", "skipped"]) assert.equal(R.sandboxRenderState(item(s), now), "failed");
  assert.equal(R.sandboxRenderState(item("weird"), now), "none");
});

// The seed type on Side Panel Left Rev B as drawset bfe9185 answered it (measured 2026-11-28):
// seven rules 8, 9, 9, 4, 3, 1, 2 and 19 holes on the Base default. Places and pairs cut to one rule.
const SEED_RESULT = {
  pages: 3, verify_ok: true, dimension_list_sha256: "c285630c41a568c5150b713e5863f31c7457b0d87f187fc1ea3800bd69454040",
  verify: { round_trip: { mismatches: 0, n: 231 }, completeness_missing: [], wall_flags: [], regression: "OK" },
  type_body_sha256: "98B051FE88AF6460D3A766D42525F68B5576E80800B070B8003D72F597A7B8AC",
  rules: [
    { id: "r_pinfront", name: "Pin pairs, front", level: "type", count: 8, at_least: 2, short: false, cc: { dir: "up", must: "can", pitch: 32 },
      pairs: [["H32", "H31"]], taken: ["H22", "H23", "H27", "H28", "H29", "H30", "H31", "H32"],
      places: [{ D: 5, drilled: "inside", edge: null, from: { bottom: 2150, front: 37, rear: 543, top: 160 }, id: "H22" }] },
    { id: "r_shelffront", name: "Shelf supports, front", level: "type", count: 9, at_least: 2, short: false },
    { id: "r_shelfrear", name: "Shelf supports, rear", level: "type", count: 9, at_least: 2, short: false },
    { id: "r_backpanel", name: "Back panel fixing", level: "type", count: 4, at_least: 2, short: false },
    { id: "r_topfixing", name: "Top fixing", level: "type", count: 3, at_least: 0, short: false },
    { id: "r_adjust", name: "Adjustment hole", level: "type", count: 1, at_least: 0, short: false },
    { id: "r_footbore", name: "Foot bore", level: "type", count: 2, at_least: 0, short: false },
  ],
  base_default: 19, base_default_holes: ["H1", "H2"], rule_findings: [],
  overlaps: [{ hole: "H21", rules: ["r_shelffront", "r_topfixing"] }, { hole: "H25", rules: ["r_shelfrear", "r_topfixing"] }],
  lost_partners: [], not_drawn_yet: [],
  edges: { bottom: "y_min", front: "x_min", inside: "z_max", outside: "z_min", rear: "x_max", top: "y_max",
    reads: { bottom: "as modelled", front: "as modelled", inside: "most blind holes · 48 / 0" } },
  layout: { overlaps: [], sheets: [{ columns: [15, 11], fits: true, pitch: 5.192, row_pitch: 6.5, sheet: 2 }, { columns: [9, 12], fits: true, pitch: 6.5, row_pitch: 6.5, sheet: 3 }] },
  bands_moved: [], rule_rows: { mismatches: [], n: 213 }, shall_be: { findings: [], rules: 0 }, misprints: [],
};

test("sandboxRenderSummary: the measured seed render in its short form", () => {
  const s = R.sandboxRenderSummary(SEED_RESULT);
  assert.equal(s.verdict, "pass");
  assert.equal(s.verify_ok, true);
  assert.equal(s.pages, 3);
  assert.deepEqual(s.rules.map((r) => r.count), [8, 9, 9, 4, 3, 1, 2]);
  assert.deepEqual(s.rules[0], { id: "r_pinfront", name: "Pin pairs, front", level: "type", count: 8, at_least: 2, short: false },
    "places, taken and pairs stay on the job's result");
  assert.equal(s.base_default, 19);
  assert.deepEqual(s.overlaps, SEED_RESULT.overlaps);
  assert.deepEqual(s.edges, { front: "x_min", rear: "x_max", bottom: "y_min", top: "y_max", inside: "z_max", outside: "z_min", error: null,
    reads: { front: "as modelled", bottom: "as modelled", inside: "most blind holes · 48 / 0" } });
  assert.deepEqual(s.layout, { sheets: [{ sheet: 2, fits: true }, { sheet: 3, fits: true }], overlaps: 0 });
  assert.equal(s.rule_rows_mismatches, 0);
  assert.deepEqual(s.shall_be_findings, []);
  assert.equal(s.failure, null);
  assert.equal(s.failure_kind, null);
  assert.equal(s.type_body_sha256, SEED_RESULT.type_body_sha256.toLowerCase());
  assert.ok(!("base_default_holes" in s) && !("bands_moved" in s));
  assert.ok(JSON.stringify(s).length < 2500, "short enough for an item row");
});

test("sandboxRenderSummary: a failed verify with a rule finding; what was resolved and not drawn, in words", () => {
  const s = R.sandboxRenderSummary({
    ...SEED_RESULT, verify_ok: false,
    rules: [{ ...SEED_RESULT.rules[0], at_least: 99, short: true }, ...SEED_RESULT.rules.slice(1)],
    rule_findings: ["Pin pairs, front: found 8, at least 99"],
    not_drawn_yet: [
      { rule: "r_pinfront", property: "cc", holes: ["H22", "H23"], reason: "the two holes lie on two sheet bands" },
      { rule: "r_footbore", property: "tol.depth", holes: ["H3"], reason: "" },
      { rule: null, property: "something_new", holes: [], reason: "x" },
    ],
    lost_partners: [{ rule: "r_pinfront", source: null, to: "r_topfixing", n: 1, drawn_cc: 0, holes: [{ hole: "H22", left: "H23", still_drawn: false }], text: "Pin pairs, front loses 1 c/c partner to Top fixing" }],
    rule_rows: { n: 213, mismatches: ["ROW a", "ROW b"] }, shall_be: { rules: 1, findings: ["Sixes: c/c 32 not met"] }, misprints: [{}, {}],
    layout: { sheets: [{ sheet: 2, fits: false }], overlaps: [{}, {}, {}] },
  });
  assert.equal(s.verdict, "fail");
  assert.equal(s.verify_ok, false);
  assert.equal(s.rules[0].short, true);
  assert.deepEqual(s.rule_findings, ["Pin pairs, front: found 8, at least 99"]);
  assert.deepEqual(s.not_drawn_yet.map((x) => x.text), [
    "Pin pairs, front · c/c · 2 holes: the two holes lie on two sheet bands",
    "Foot bore · depth tolerance · 1 hole",
    "Base default · measure · 0 holes: x",
  ]);
  assert.deepEqual(s.lost_partners, [{ rule: "r_pinfront", to: "r_topfixing", n: 1, drawn_cc: 0, text: "Pin pairs, front loses 1 c/c partner to Top fixing" }]);
  assert.equal(s.rule_rows_mismatches, 2);
  assert.deepEqual(s.shall_be_findings, ["Sixes: c/c 32 not met"]);
  assert.equal(s.misprints, 2);
  assert.deepEqual(s.layout, { sheets: [{ sheet: 2, fits: false }], overlaps: 3 });
  // a regression FAIL alone is a fail too
  assert.equal(R.sandboxRenderSummary({ verify: { regression: "FAIL" } }).verdict, "fail");
});

test("sandboxRenderSummary: the engine's exit 4, a result with no rule keys, and oversize lists cut", () => {
  const f = R.sandboxRenderSummary({
    failure: "cannot tell the inside face: 40 / 38", failure_kind: "edges", verify_ok: false, artifacts: null,
    rule_findings: ["cannot tell the inside face: 40 / 38"], edges: { error: "cannot tell the inside face: 40 / 38" }, type_body_sha256: SHA_T,
  });
  assert.equal(f.verdict, "failure");
  assert.equal(f.failure, "cannot tell the inside face: 40 / 38");
  assert.equal(f.failure_kind, "edges");
  assert.equal(f.verify_ok, false);
  assert.equal(f.edges.error, "cannot tell the inside face: 40 / 38");
  assert.equal(f.edges.front, null);
  assert.deepEqual(f.rules, []);
  assert.equal(f.pages, null);
  // a whitespace failure is no failure
  assert.equal(R.sandboxRenderSummary({ failure: "  ", verify_ok: true }).verdict, "pass");

  const bare = R.sandboxRenderSummary({ pages: 3, verify_ok: true });
  assert.deepEqual(bare, {
    verdict: "pass", verify_ok: true, verify: null, pages: 3, failure: null, failure_kind: null, rules: [], base_default: null,
    rule_findings: [], overlaps: [], lost_partners: [], not_drawn_yet: [], edges: null, layout: null,
    rule_rows_mismatches: 0, shall_be_findings: [], misprints: 0, type_body_sha256: null,
  });
  assert.equal(R.sandboxRenderSummary(null).verdict, "pass");
  assert.equal(R.sandboxRenderSummary("junk").rules.length, 0);

  const big = R.sandboxRenderSummary({
    rules: Array.from({ length: 80 }, (_, i) => ({ id: `r_${String(i).padStart(6, "0")}`, name: "n".repeat(200), count: i })),
    rule_findings: Array.from({ length: 70 }, () => "x".repeat(900)),
    overlaps: Array.from({ length: 70 }, (_, i) => ({ hole: `H${i}`, rules: ["a", "b"] })),
    lost_partners: Array.from({ length: 70 }, () => ({ text: "t", n: 1 })),
    not_drawn_yet: Array.from({ length: 70 }, () => ({ rule: "r_000001", property: "up", holes: ["H1"], reason: "y".repeat(900) })),
    shall_be: { findings: Array.from({ length: 70 }, () => "z") },
    base_default: ["H1", "H2", "H3"],
  });
  assert.equal(big.rules.length, 60);
  assert.equal(big.rules[0].name.length, 80);
  assert.equal(big.rule_findings.length, 40);
  assert.equal(big.rule_findings[0].length, 300);
  assert.equal(big.overlaps.length, 40);
  assert.equal(big.lost_partners.length, 40);
  assert.equal(big.not_drawn_yet.length, 40);
  assert.ok(big.not_drawn_yet[0].text.length <= 300 && big.not_drawn_yet[0].reason.length <= 300);
  assert.equal(big.shall_be_findings.length, 40);
  assert.equal(big.base_default, 3, "a list of holes is counted");
});

test("sandboxFinishCheck phase 5: the echoed type fingerprint, a named failure, and the checks as before", () => {
  const sheets = { pdf: "p/sandbox.pdf", pngs: ["p/1.png"], dimensions: "p/d.json", entities: "p/e.json" };
  const base = { result: { source_sha256: SHA_A, spec_sha256: SHA_B, type_body_sha256: SHA_T }, itemCadSha: SHA_A, versionSha: SHA_B, sheets };
  // (c) today's three checks, with and without a wanted fingerprint
  assert.deepEqual(R.sandboxFinishCheck({ ...base, wantTypeSha: SHA_T }), { source: SHA_A, verify_ok: true, verify: null });
  assert.deepEqual(R.sandboxFinishCheck({ ...base, wantTypeSha: SHA_T.toUpperCase() }), { source: SHA_A, verify_ok: true, verify: null });
  assert.deepEqual(R.sandboxFinishCheck({ ...base, wantTypeSha: null }), { source: SHA_A, verify_ok: true, verify: null }, "a reference render wants none");
  assert.deepEqual(R.sandboxFinishCheck({ ...base, wantTypeSha: SHA_T, sheets: { pdf: null, pngs: [] } }), { error: "No sheets uploaded" });
  assert.deepEqual(R.sandboxFinishCheck({ ...base, wantTypeSha: SHA_T, itemCadSha: SHA_C }), { error: "STEP changed while drawing" });
  assert.deepEqual(R.sandboxFinishCheck({ ...base, wantTypeSha: SHA_T, versionSha: SHA_C }), { error: "Template changed while drawing" });
  assert.equal(R.sandboxFinishCheck({ ...base, wantTypeSha: SHA_T, result: { ...base.result, verify_ok: false } }).verify_ok, false);
  // (a) the worker echoed another fingerprint, or none (a worker from before phase 5 drew the Base alone)
  const old = "The worker drew without the sandbox's rules; restart the worker";
  assert.equal(R.SANDBOX_OLD_WORKER_ERROR, old);
  assert.deepEqual(R.sandboxFinishCheck({ ...base, wantTypeSha: SHA_C }), { error: old });
  assert.deepEqual(R.sandboxFinishCheck({ ...base, wantTypeSha: SHA_T, result: { source_sha256: SHA_A, spec_sha256: SHA_B } }), { error: old },
    "the old worker's result is complete and passes every other check: only the missing echo stops it");
  assert.deepEqual(R.sandboxFinishCheck({ ...base, wantTypeSha: SHA_T, result: { ...base.result, type_body_sha256: "nope" } }), { error: old });
  // (b) a named failure: no sheets, and that is a result
  const failed = { failure: "cannot tell the inside face: 40 / 38", failure_kind: "edges", source_sha256: SHA_A, spec_sha256: SHA_B, type_body_sha256: SHA_T, verify_ok: false, artifacts: null };
  const none = { pdf: null, pngs: [], dimensions: null, entities: null };
  assert.deepEqual(R.sandboxFinishCheck({ result: failed, itemCadSha: SHA_A, versionSha: SHA_B, sheets: none, wantTypeSha: SHA_T }),
    { source: SHA_A, verify_ok: false, verify: null, failure: true });
  assert.deepEqual(R.sandboxFinishCheck({ result: failed, itemCadSha: SHA_C, versionSha: SHA_B, sheets: none, wantTypeSha: SHA_T }), { error: "STEP changed while drawing" });
  assert.deepEqual(R.sandboxFinishCheck({ result: failed, itemCadSha: SHA_A, versionSha: SHA_C, sheets: none, wantTypeSha: SHA_T }), { error: "Template changed while drawing" });
  assert.deepEqual(R.sandboxFinishCheck({ result: failed, itemCadSha: SHA_A, versionSha: SHA_B, sheets: none, wantTypeSha: SHA_C }), { error: old });
  assert.deepEqual(R.sandboxFinishCheck({ result: { ...failed, failure: "" }, itemCadSha: SHA_A, versionSha: SHA_B, sheets: none, wantTypeSha: SHA_T }), { error: "No sheets uploaded" });
});

test("ITEM_PUMP_ORDER: a sandbox's render goes last, after everything a real change waits on", () => {
  assert.equal(R.ITEM_PUMP_ORDER[R.ITEM_PUMP_ORDER.length - 1], "try");
  const pick = R.pickNextItem([
    { id: "1", purpose: "try", status: "queued", created_at: "2026-11-28T10:00:00Z" },
    { id: "2", purpose: "reference", status: "queued", created_at: "2026-11-28T10:05:00Z" },
    { id: "3", purpose: "catch", status: "queued", created_at: "2026-11-28T10:06:00Z" },
  ]);
  assert.equal(pick.id, "3");
});
