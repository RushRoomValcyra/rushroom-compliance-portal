// The 3D cover's face per part type (FACE contract F1-F8, owner 2026-12-03; docs/DRAWING_TEMPLATES.md "3D cover").
// ONE key in a PART TYPE's body, cover_3d_face "inside" | "outside"; absent = the type follows the Base. It only
// chooses the face: the Base's style.cover_3d alone says whether a cover is drawn. The key is omitted when unset, so
// a type body saved before it keeps its sha. The Base and a drawing's patch refuse it by name, in the engine's words.
//
// The real type body used for the sha proof is tools/drawing-worker/fixtures/seed_from_left_patch.json (keys rules,
// edges, edge_band): tests/fixtures holds no type body. The page itself is run in drawing-templates-phase6-page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const S = await import(new URL("../supabase/functions/_shared/drawing-spec-core.mjs", import.meta.url));
const TRC = await import(new URL("../supabase/functions/_shared/template-rules-core.mjs", import.meta.url));
const RJC = await import(new URL("../supabase/functions/_shared/render-job-core.mjs", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const sha = (body) => createHash("sha256").update(S.canonicalJson(body)).digest("hex");
const SEED = JSON.parse(read("tools/drawing-worker/fixtures/seed_from_left_patch.json"));
const SEED_SHA = "facfb5a2518f8fd165396d5e56f70d969f43845d038fd30886b28cf53dea0599";
const EMPTY_SHA = "7f13b1baec699e20f5fc80252f4de4892a3c2541db9f4a17f997623e882ff5de";
const PROD_BASE = JSON.parse(read("tests/fixtures/base-flat-panel-v3.json"));
const face = (v) => ({ op: "set_cover_face", face: v });
// The four refusals, verbatim as the engine's drawset.py words them (Set.__init__).
const IN_BASE = "cover_3d_face: lives in a part type, not the Base";
const IN_PATCH = "cover_3d_face: lives in a part type, not a drawing's patch";
const NOT_TEXT = "cover_3d_face must be text";
const NOT_CHOICE = 'cover_3d_face must be "inside" or "outside"';

test("the key: cover_3d_face, two choices, not a House style key, the four refusals in the engine's words", () => {
  assert.equal(S.TYPE_COVER_FACE_KEY, "cover_3d_face");
  assert.deepEqual([...S.TYPE_COVER_FACE_CHOICES], ["inside", "outside"]);
  assert.ok(Object.isFrozen(S.TYPE_COVER_FACE_CHOICES));
  assert.equal(S.TYPE_COVER_FACE_OP, "set_cover_face");
  assert.deepEqual([S.TYPE_COVER_FACE_IN_BASE_ERROR, S.TYPE_COVER_FACE_IN_PATCH_ERROR, S.TYPE_COVER_FACE_TEXT_ERROR, S.TYPE_COVER_FACE_ERROR],
    [IN_BASE, IN_PATCH, NOT_TEXT, NOT_CHOICE]);
  // Not text first, then not a choice. "off" is the Base's word, never a type's.
  for (const v of ["inside", "outside"]) assert.equal(S.typeCoverFaceError(v), null, v);
  for (const v of ["off", "", "Inside", " inside", "front", "both"]) assert.equal(S.typeCoverFaceError(v), NOT_CHOICE, JSON.stringify(v));
  for (const v of [true, 1, null, undefined, ["inside"], { face: "inside" }]) assert.equal(S.typeCoverFaceError(v), NOT_TEXT, JSON.stringify(v));
  // It stays out of style: the Base's style refuses it as any unknown key, on both sides.
  assert.equal(S.validateHouseStyle({ cover_3d_face: "outside" }).error, "style: unknown key cover_3d_face");
  assert.ok(!S.HOUSE_STYLE_KEYS.includes("cover_3d_face") && !S.TEMPLATE_KEYS.includes("cover_3d_face"));
  assert.ok(!S.OPS.includes("set_cover_face"), "not in the drawing Ask's vocabulary (it feeds the AI schema)");
});

test("F1: the Base alone says on or off; when on, the type's face stands in; unset follows the Base", () => {
  const T = (v) => ({ rules: [], cover_3d_face: v });
  assert.equal(S.typeCoverFace(T("outside")), "outside");
  for (const b of [null, {}, { rules: [] }, T("off"), T("Outside"), T(true), T(null)]) assert.equal(S.typeCoverFace(b), null);
  // Base off or absent: no cover, whatever the type says.
  for (const style of [undefined, null, {}, { cover_3d: "off" }, { cover_3d: "bogus" }]) {
    for (const t of [null, T("inside"), T("outside")]) assert.equal(S.effectiveCover(style, t), "off");
  }
  assert.equal(S.effectiveCover({ cover_3d: "inside" }, T("outside")), "outside");
  assert.equal(S.effectiveCover({ cover_3d: "outside" }, T("inside")), "inside");
  assert.equal(S.effectiveCover({ cover_3d: "inside" }, T("inside")), "inside");
  assert.equal(S.effectiveCover({ cover_3d: "inside" }, null), "inside", "no type: the Base's face");
  assert.equal(S.effectiveCover({ cover_3d: "outside" }, { rules: [] }), "outside", "a type that says nothing");
  assert.equal(S.effectiveCover({ cover_3d: "inside" }, T("front")), "inside", "a value the engine would refuse is not a face");
});

test("F2: unset = no key. A real type body and the empty body keep their sha; set then As the Base returns it", () => {
  assert.equal(sha(SEED), SEED_SHA, "tools/drawing-worker/fixtures/seed_from_left_patch.json as stored");
  assert.deepEqual(Object.keys(SEED).sort(), ["edge_band", "edges", "rules"]);
  assert.equal(sha(TRC.normaliseRuleBody(SEED)), SEED_SHA, "normalise does not add the key");
  assert.equal(sha(TRC.emptyRuleBody()), EMPTY_SHA);
  for (const [body, want] of [[SEED, SEED_SHA], [TRC.emptyRuleBody(), EMPTY_SHA]]) {
    const on = TRC.applyRuleOps(body, [face("outside")]);
    assert.equal(on.ok, true);
    assert.equal(on.body.cover_3d_face, "outside");
    assert.notEqual(sha(on.body), want);
    const { cover_3d_face: _, ...rest } = on.body;
    assert.equal(sha(rest), want, "the key is the only thing that moved");
    const off = TRC.applyRuleOps(on.body, [face(null)]);
    assert.equal(off.ok, true);
    assert.ok(!("cover_3d_face" in off.body));
    assert.equal(sha(off.body), want, "As the Base: the body is what it was before the key existed");
    assert.equal(sha(TRC.applyRuleOps(body, [face(null)]).body), want, "As the Base on a body without it changes nothing");
    assert.equal(sha(TRC.applyRuleOps(body, [face("outside"), face("inside"), face(null)]).body), want);
  }
  // Every other operation carries the key along (normaliseRuleBody runs on start, apply and answer).
  const kept = TRC.applyRuleOps({ ...SEED, cover_3d_face: "inside" }, [{ op: "set_edge_band", edge: "top", text: "ABS 1" }]);
  assert.equal(kept.body.cover_3d_face, "inside");
  // A stored value that is not a choice is not carried (the engine would refuse it at render).
  for (const v of ["front", true, null, ""]) assert.ok(!("cover_3d_face" in TRC.normaliseRuleBody({ rules: [], cover_3d_face: v })), JSON.stringify(v));
});

test("the operation: set_cover_face in RULE_OPS; bad values and extra keys refused; all or nothing", () => {
  assert.ok(TRC.RULE_OPS.includes("set_cover_face"));
  assert.deepEqual(TRC.checkRuleOp(face("inside")), []);
  assert.deepEqual(TRC.checkRuleOp(face(null)), []);
  assert.deepEqual(TRC.checkRuleOp(face("front")), [NOT_CHOICE]);
  assert.deepEqual(TRC.checkRuleOp(face("off")), [NOT_CHOICE]);
  assert.deepEqual(TRC.checkRuleOp(face(true)), [NOT_TEXT]);
  assert.deepEqual(TRC.checkRuleOp({ op: "set_cover_face" }), [NOT_TEXT], "face is required: null says As the Base");
  assert.deepEqual(TRC.checkRuleOp({ ...face("inside"), value: "x" }), ["set_cover_face: unknown keys value"]);
  const bad = TRC.applyRuleOps(SEED, [{ op: "set_edge_band", edge: "top", text: "ABS 1" }, face("both")]);
  assert.deepEqual([bad.ok, bad.errors], [false, [{ index: 1, error: NOT_CHOICE }]]);
});

test("F3: the Base refuses it by name, first; a Base body is left as it was", () => {
  for (const o of [face("outside"), face(null), face("front"), { op: "set_house_style", key: "arrow", value: 6, cover_3d_face: "outside" }]) {
    assert.deepEqual(TRC.applyBaseOps(PROD_BASE, [o]), { error: IN_BASE, index: 0 }, JSON.stringify(o));
  }
  assert.deepEqual(TRC.applyBaseOps(PROD_BASE, [{ op: "set_house_style", key: "cover_3d", value: "inside", reason: "" }, face("outside")]), { error: IN_BASE, index: 1 });
  const r = TRC.replayBaseOps(PROD_BASE, [face("outside")], PROD_BASE);
  assert.deepEqual([r.kept, r.blocked.map((b) => b.error)], [[], [IN_BASE]]);
  assert.equal(sha(r.body), sha(PROD_BASE));
  // style.cover_3d_face through the Base's own style operation: an unknown style key, as on the engine.
  assert.equal(TRC.applyBaseOps(PROD_BASE, [{ op: "set_house_style", key: "cover_3d_face", value: "outside", reason: "" }]).error, "style: unknown key cover_3d_face");
});

test("F3: a drawing's patch refuses it by name; nothing is applied", () => {
  assert.deepEqual(S.validateOp(face("outside")), { reason: IN_PATCH });
  assert.deepEqual(S.validateOp({ op: "set_type_cover", cover_3d_face: "outside" }), { reason: IN_PATCH });
  const r = S.applySpecOps(S.emptyPatch(null), [face("outside")]);
  assert.deepEqual(r.rejected.map((x) => x.reason), [IN_PATCH]);
  assert.ok(!JSON.stringify(r.patch).includes("cover_3d_face"));
  assert.equal(S.promoteTemplate(PROD_BASE, [face("outside")]).rejected[0].reason, IN_PATCH);
  // Any other unknown op reads as before.
  assert.match(S.validateOp({ op: "set_house_style", key: "cover_3d", value: "inside" }).reason, /^unknown op "set_house_style"; the vocabulary is /);
});

test("words: the Change line, Compare, the saved type's row; a body's other settings are not miscounted", () => {
  assert.deepEqual(TRC.describeRuleOps(SEED, [face("outside"), face("inside"), face(null)]),
    ["3D cover face Outside", "3D cover face Inside", "3D cover face As the Base"]);
  const out = { ...SEED, cover_3d_face: "outside" }, inn = { ...SEED, cover_3d_face: "inside" };
  assert.deepEqual(TRC.diffRuleBodies(SEED, out), [{ text: "3D cover face As the Base → Outside", kind: "cover" }]);
  assert.deepEqual(TRC.compareTemplateVersions(SEED, out), ["3D cover face As the Base → Outside"]);
  assert.deepEqual(TRC.compareTemplateVersions(out, inn), ["3D cover face Outside → Inside"]);
  assert.deepEqual(TRC.compareTemplateVersions(inn, SEED), ["3D cover face Inside → As the Base"]);
  assert.deepEqual(TRC.compareTemplateVersions(out, out), ["No differences."]);
  assert.deepEqual(S.diffTemplateBodies(SEED, out), ["No differences."], "said once, by diffRuleBodies: never '1 other settings changed'");
  assert.equal(TRC.describeRuleBody(out, PROD_BASE).cover_face, "outside");
  assert.equal(TRC.describeRuleBody(SEED, PROD_BASE).cover_face, null);
  assert.equal(TRC.coverFaceWords("inside"), "Inside");
  assert.equal(TRC.coverFaceWords(null), "As the Base");
});

test("Bring up: the face replays; one the newer version changed as well is listed, not overwritten", () => {
  const ok = TRC.replayRuleOps(SEED, [face("outside")], SEED);
  assert.deepEqual([ok.kept, ok.blocked, ok.body.cover_3d_face], [[0], [], "outside"]);
  const newer = { ...SEED, cover_3d_face: "inside" };
  const r = TRC.replayRuleOps(newer, [face("outside"), { op: "set_edge_band", edge: "top", text: "ABS 1" }], SEED);
  assert.deepEqual(r.kept, [1]);
  assert.deepEqual(r.blocked, [{ index: 0, line: "3D cover face Outside", error: "changed in the newer version as well" }]);
  assert.equal(r.body.cover_3d_face, "inside", "the newer version's face stands");
  assert.deepEqual(TRC.replayRuleOps(newer, [face("outside")], newer).kept, [0], "the same start: nothing to conflict with");
  assert.deepEqual(TRC.replayRuleOps(newer, [face("outside")]).kept, [0], "no old start: as before");
  // Both sides chose the SAME face: nothing to settle, so no conflict line for a change that is already true.
  const same = TRC.replayRuleOps({ ...SEED, cover_3d_face: "outside" }, [face("outside")], SEED);
  assert.deepEqual([same.kept, same.blocked, same.body.cover_3d_face], [[0], [], "outside"]);
  const back = TRC.replayRuleOps(SEED, [face(null)], newer);
  assert.deepEqual([back.kept, back.blocked, "cover_3d_face" in back.body], [[0], [], false], "both took the face away");
  // Judged against the body so far: a sandbox that went inside then outside, on a newer start that says outside.
  const two = TRC.replayRuleOps({ ...SEED, cover_3d_face: "outside" }, [face("inside"), face("outside")], SEED);
  assert.deepEqual([two.kept, two.blocked.map((x) => [x.index, x.line]), two.body.cover_3d_face], [[1], [[0, "3D cover face Inside"]], "outside"]);
});

// ---- F8: the preview says it. The pump writes effectiveCover of each side on want; the summary compares them. ----
const H = (c) => c.repeat(64);
const SIDE = { exit: 0, verify_ok: true, dimension_list_sha256: H("d"), sheets: 3, n: 1, rules: [] };
const ROW = { feature: "H1", kind: "pos_y", value: 1, text: "1", sheet: 2, view: "face 2", level: "base", rule: null };
const summaryOf = (beforeStyle, beforeType, afterStyle, afterType) => RJC.previewSummary({
  result: { sheets_identical: true, before: { ...SIDE }, candidate: { ...SIDE } }, beforeRows: [ROW], afterRows: [ROW],
  cover: { before: S.effectiveCover(beforeStyle, beforeType), after: S.effectiveCover(afterStyle, afterType) },
});

test("F8: a type preview whose only change is the face is a difference, named in the Effect", () => {
  const on = { cover_3d: "inside" };
  const s = summaryOf(on, SEED, on, { ...SEED, cover_3d_face: "outside" });
  assert.equal(s.no_difference, false, "identical sheets and lists; the cover page shows the other face");
  assert.deepEqual(s.cover, { before: "inside", after: "outside", changed: true });
  assert.deepEqual(s.effect, [{ text: "3D cover Inside face → Outside face", tone: "" }]);
  assert.equal(RJC.previewCounts([{ state: "fresh", kind: "drawing", verdict: "pass", no_difference: s.no_difference }]).changed, 1);
  // Back to As the Base under a Base that shows the outside.
  assert.equal(summaryOf({ cover_3d: "outside" }, { ...SEED, cover_3d_face: "inside" }, { cover_3d: "outside" }, SEED).effect[0].text, "3D cover Inside face → Outside face");
});

test("F8 with F1: the type's face under a Base with the cover off changes nothing; the same face is no difference", () => {
  for (const style of [undefined, {}, { cover_3d: "off" }]) {
    const s = summaryOf(style, SEED, style, { ...SEED, cover_3d_face: "outside" });
    assert.equal(s.no_difference, true);
    assert.deepEqual(s.cover, { before: "off", after: "off", changed: false });
    assert.deepEqual(s.effect, [{ text: "No difference", tone: "muted" }]);
  }
  // The type names the face the Base already shows: the page drawn is the same.
  assert.equal(summaryOf({ cover_3d: "inside" }, SEED, { cover_3d: "inside" }, { ...SEED, cover_3d_face: "inside" }).no_difference, true);
});

test("F8: a Base preview reads each row's type — a Base face change does not move a type that says its own", () => {
  const typed = { ...SEED, cover_3d_face: "outside" };
  // Base inside → outside: a row on a silent type moves, a row on the plinth type does not.
  assert.equal(summaryOf({ cover_3d: "inside" }, SEED, { cover_3d: "outside" }, SEED).effect[0].text, "3D cover Inside face → Outside face");
  assert.equal(summaryOf({ cover_3d: "inside" }, typed, { cover_3d: "outside" }, typed).no_difference, true);
  // Base off → inside: the typed row gains a cover with the TYPE's face.
  assert.equal(summaryOf(undefined, typed, { cover_3d: "inside" }, typed).effect[0].text, "3D cover Off → Outside face");
  assert.equal(summaryOf({ cover_3d: "inside" }, typed, { cover_3d: "off" }, typed).effect[0].text, "3D cover Outside face → Off");
});

test("static: the pump writes the effective cover of each side; the type page answers cover_face; no handler names the op", () => {
  const api = read("supabase/functions/portal-api/index.ts");
  assert.match(api, /beforeCover = effectiveCover\(sides\.spec\?\.style, sides\.type\);/);
  assert.match(api, /cover: effectiveCover\(candidateSpec\?\.style, isBase \? rowTypeBody : change\.body\) \},/);
  assert.doesNotMatch(api, /effectiveHouseCover\(/, "no place left that reads the Base's cover alone");
  assert.match(api, /cover_face = described\.cover_face \?\? null;/);
  // History: each version's row answers the face it says, and the Restore modal names it when set.
  assert.match(api, /cover_face: typeCoverFace\(v\.body\),\n\s*current: v\.id === top,/);
  assert.match(read("assets/app.js"), /\.\.\.\(r\.cover_face \? \[el\("dt", \{\}, "3D cover face"\), el\("dd", \{\}, SC\.HOUSE_COVER_WORDS\[r\.cover_face\] \|\| r\.cover_face\)\] : \[\]\),/);
  assert.doesNotMatch(api, /set_cover_face/, "it rides applyRuleOps and ONE drawing_template_save like any type change");
  for (const f of ["portal-ai/index.ts", "portal-cellar/index.ts"]) assert.doesNotMatch(read(`supabase/functions/${f}`), /set_cover_face|cover_3d_face/);
  // No migration: the key lives in the JSON body.
  assert.doesNotMatch(read("supabase/migrations/0073_template_decide_and_save.sql"), /cover_3d/);
});

test("page, static: one select in a TYPE sandbox, the neighbour's row, no confirm, no words of explanation", () => {
  const app = read("assets/app.js");
  assert.match(app, /edgeSlot,\n\s*\.\.\.\(!S\.isBase \? dtplSbTypeCover\(S\) : \[\]\),\n\s*\.\.\.\(!S\.isBase \? dtplSbTypeRecipe\(S\) : \[\]\),\n\s*\.\.\.\(!S\.isBase \? dtplSbTypeBands\(S\) : \[\]\),\n\s*el\("h4", \{ class: "drawing-rail-h" \}, `Rules \(\$\{rules\.length\}\)`\),/, "a type sandbox only, between the edges and the rules (the Recipe row follows it since v508, the Edge band row since v549)");
  const at = app.indexOf("function dtplSbTypeCover(S)");
  const fn = app.slice(at, app.indexOf("\n    }\n", at));
  assert.match(fn, /dtplSelect\("3D cover face", \[\["", "As the Base"\], \.\.\.SC\.TYPE_COVER_FACE_CHOICES\.map\(\(v\) => \[v, SC\.HOUSE_COVER_WORDS\[v\]\]\)\], now\)/);
  assert.match(fn, /el\("div", \{ class: "dr-row dtpl-style" \}, \[dtplField\("3D cover face", face\), set\]\)/, "one row, the label outside the box, the House style row's classes");
  assert.match(fn, /dtplSbApply\(S, \[\{ op: SC\.TYPE_COVER_FACE_OP, face: face\.value \|\| null \}\], \{ btn: set \}\)/, "As the Base is sent as null; Set carries the bar (drBusy)");
  assert.equal((fn.match(/dtplSbApply\(/g) || []).length, 1);
  assert.doesNotMatch(fn, /confirm\(|class: "muted|t-sm/);
  const saved = app.slice(app.indexOf("function dtplSavedRules(target, page)"), app.indexOf("function dtplRuleRow("));
  assert.match(saved, /el\("dt", \{\}, "3D cover face"\), el\("dd", \{\}, face\)/);
});

// ---- The engine's words, read from the engine itself where it is on this machine ---------------------------------
// The engine ships FIRST this time (a new optional key an older engine would ignore), so once its patch is applied
// to the live checkout this runs on the owner's Mac and any drift in the four refusals fails npm test. Until then
// it is skipped. It also holds the refusal that must not move (F4): a top-level cover_3d in a type.
test("the four refusals equal the live engine's drawset.py, once the engine carries the key", (t) => {
  let py = null;
  try { py = readFileSync("/Users/famqvick/Documents/Claude/Projects/VALCYRA Interiors/fusion_scripts/drawset.py", "utf8"); } catch { /* not on this machine */ }
  if (!py || !py.includes("cover_3d_face")) { t.skip("the live engine has no cover_3d_face yet (the engine patch is applied before the portal deploys, ROADMAP v506)"); return; }
  const lit = (words) => py.includes(`'${words}'`) || py.includes(`"${words}"`) || py.includes(`'${words.replace(/'/g, "\\'")}'`) || py.includes(`"${words.replace(/"/g, '\\"')}"`);
  for (const words of [IN_BASE, IN_PATCH, NOT_TEXT, NOT_CHOICE]) assert.ok(lit(words), `drawset.py has no string ${JSON.stringify(words)}`);
  assert.ok(lit("cover_3d: lives in the Base's House style (style.cover_3d), not a part type"), "F4: the older refusal stays");
});
