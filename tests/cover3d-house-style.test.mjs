// The 3D cover on the Base (COVER3D contract C1-C3, docs/DRAWING_TEMPLATES.md "House style"): the closed-choice
// key style.cover_3d ("off" | "inside" | "outside", default "off"), set only by set_house_style in a Base sandbox.
// "off" is never stored, so the production Base (flat_panel v3, tests/fixtures/base-flat-panel-v3.json) keeps its
// sha 2dd96de4… The cover is an unnumbered page in front: the render panel counts the numbered sheets (its PNGs).
// The shared house-style fixture is NOT changed here: its engine copy in fusion_scripts must stay byte-identical,
// and the engine side of the cover ships after the portal (ROADMAP v505).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const S = await import(new URL("../supabase/functions/_shared/drawing-spec-core.mjs", import.meta.url));
const TRC = await import(new URL("../supabase/functions/_shared/template-rules-core.mjs", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const PROD_BASE = JSON.parse(read("tests/fixtures/base-flat-panel-v3.json"));
const PROD_SHA = "2dd96de4115538b1b2314e49c7ae36772ab23470bcbbb4fd218d6df5ce7cbd98";
const sha = (body) => createHash("sha256").update(S.canonicalJson(body)).digest("hex");
const op = (key, value) => ({ op: "set_house_style", key, value, reason: "" });
const ERR = 'style: cover_3d must be "off", "inside" or "outside"';
const ERR_TEXT = "style: cover_3d must be text";      // both verbatim as the engine's house_style.py words them

test("the key: cover_3d, three choices, default off, words for the select; the five numbers stay numeric", () => {
  assert.equal(S.HOUSE_COVER_KEY, "cover_3d");
  assert.deepEqual([...S.HOUSE_COVER_CHOICES], ["off", "inside", "outside"]);
  assert.equal(S.HOUSE_COVER_DEFAULT, "off");
  assert.deepEqual({ ...S.HOUSE_COVER_WORDS }, { off: "Off", inside: "Inside face", outside: "Outside face" });
  assert.ok(Object.isFrozen(S.HOUSE_COVER_CHOICES) && Object.isFrozen(S.HOUSE_COVER_WORDS));
  assert.deepEqual([...S.HOUSE_STYLE_KEYS], ["arrow", "line_hidden", "line_thin", "line_visible", "text"], "not a numeric key");
  assert.ok(!("cover_3d" in S.HOUSE_STYLE_DEFAULTS) && !("cover_3d" in S.HOUSE_STYLE_BOUNDS));
  assert.deepEqual(Object.keys(S.effectiveHouseStyle({ cover_3d: "inside" })), Object.keys(S.HOUSE_STYLE_DEFAULTS));
});

test("validateHouseStyle: the three choices pass; not text, then not a choice, each with the engine's words", () => {
  for (const v of ["off", "inside", "outside"]) assert.deepEqual(S.validateHouseStyle({ cover_3d: v }), { ok: true, error: null }, v);
  for (const v of ["Inside", "on", "", " inside", "both"]) {
    assert.deepEqual(S.validateHouseStyle({ cover_3d: v }), { ok: false, error: ERR }, JSON.stringify(v));
  }
  for (const v of [true, 1, null, ["inside"], { face: "inside" }]) {
    assert.deepEqual(S.validateHouseStyle({ cover_3d: v }), { ok: false, error: ERR_TEXT }, JSON.stringify(v));
  }
  // Keys are checked sorted: arrow before cover_3d, cover_3d before line_* and text.
  assert.equal(S.validateHouseStyle({ arrow: 12, cover_3d: "x" }).error, "style: arrow 12 is outside 3–10 pt");
  assert.equal(S.validateHouseStyle({ cover_3d: "x", text: 9 }).error, ERR);
  assert.equal(S.validateHouseStyle({ cover_3d: "inside", line_thin: 0.6 }).error, "style: line_thin 0.6 is outside 0.13–0.5 pt");
  assert.deepEqual(S.validateHouseStyle({ cover_3d: "outside", arrow: 8, words: { depth: "d" } }), { ok: true, error: null });
});

test("effective, canonical, the Base line: off is absent; on is stored sorted and named in words", () => {
  assert.equal(S.effectiveHouseCover(null), "off");
  assert.equal(S.effectiveHouseCover({}), "off");
  assert.equal(S.effectiveHouseCover({ cover_3d: "bogus" }), "off");
  assert.equal(S.effectiveHouseCover({ cover_3d: "outside" }), "outside");
  assert.equal(S.canonicalHouseStyle({ cover_3d: "off" }), null);
  assert.deepEqual(S.canonicalHouseStyle({ cover_3d: "inside" }), { cover_3d: "inside" });
  const c = S.canonicalHouseStyle({ text: 7, cover_3d: "outside", arrow: 8, words: { depth: "d" } });
  assert.deepEqual(c, { arrow: 8, cover_3d: "outside", text: 7, words: { depth: "d" } });
  assert.deepEqual(Object.keys(c), ["arrow", "cover_3d", "text", "words"], "sorted, words last");
  const plain = "House style · arrow 5 · text 6.2 pt · lines 0.55 / 0.25 / 0.25 pt";
  assert.equal(S.houseStyleWords({ cover_3d: "off" }), plain, "off adds nothing");
  assert.equal(S.houseStyleWords({ cover_3d: "inside" }), `${plain} · 3D cover inside face`);
  assert.equal(S.describeHouseStyle({ style: { cover_3d: "outside", words: { count: "×" } } }), `${plain} · count × · 3D cover outside face`);
  assert.deepEqual(S.diffHouseStyle(null, { cover_3d: "inside" }), ["House style: 3D cover Off → Inside face"]);
  assert.deepEqual(S.diffHouseStyle({ cover_3d: "inside" }, { cover_3d: "outside", arrow: 8 }),
    ["House style: Arrow 5 → 8", "House style: 3D cover Inside face → Outside face"]);
  assert.deepEqual(S.diffHouseStyle({ cover_3d: "off" }, null), [], "absent ↔ off");
});

test("the production Base flat_panel v3 keeps sha 2dd96de4…: before, after Off, and after Inside then back", () => {
  assert.equal(sha(PROD_BASE), PROD_SHA, "the fixture is the stored Base");
  assert.equal(PROD_BASE.style, undefined);
  assert.equal(sha(TRC.applyBaseOps(PROD_BASE, [op("cover_3d", "off")]).body), PROD_SHA, "Off on a Base without style adds nothing");
  assert.equal(sha(TRC.applyBaseOps(PROD_BASE, [op("cover_3d", null)]).body), PROD_SHA);
  const on = TRC.applyBaseOps(PROD_BASE, [op("cover_3d", "inside")]);
  assert.deepEqual(on.body.style, { cover_3d: "inside" });
  assert.notEqual(sha(on.body), PROD_SHA);
  for (const k of Object.keys(PROD_BASE)) assert.equal(JSON.stringify(on.body[k]), JSON.stringify(PROD_BASE[k]), `${k} moved`);
  assert.equal(sha(TRC.applyBaseOps(on.body, [op("cover_3d", null)]).body), PROD_SHA, "back to Off is the stored Base again");
  assert.equal(sha(TRC.applyBaseOps(on.body, [op("cover_3d", "off")]).body), PROD_SHA);
  assert.equal(PROD_BASE.style, undefined, "the input is never mutated");
});

test("set_house_style cover_3d: the numbers and words ride along, and a numeric or word Set keeps the cover", () => {
  const base = { ...PROD_BASE, style: { arrow: 8, words: { depth: "d" } } };
  assert.deepEqual(TRC.applyBaseOps(base, [op("cover_3d", "outside")]).body.style, { arrow: 8, cover_3d: "outside", words: { depth: "d" } });
  const on = { ...PROD_BASE, style: { cover_3d: "inside" } };
  assert.deepEqual(TRC.applyBaseOps(on, [op("text", 7)]).body.style, { cover_3d: "inside", text: 7 });
  assert.deepEqual(TRC.applyBaseOps(on, [op("arrow", null)]).body.style, { cover_3d: "inside" });
  assert.deepEqual(TRC.applyBaseOps(on, [op("words.groove", "gr")]).body.style, { cover_3d: "inside", words: { groove: "gr" } });
  assert.deepEqual(TRC.applyBaseOps(PROD_BASE, [op("arrow", 8), op("cover_3d", "inside")]).body.style, { arrow: 8, cover_3d: "inside" });
});

test("set_house_style cover_3d: refused with the words; all or nothing", () => {
  assert.deepEqual(TRC.applyBaseOps(PROD_BASE, [op("cover_3d", "both")]), { error: ERR, index: 0 });
  assert.deepEqual(TRC.applyBaseOps(PROD_BASE, [op("cover_3d", true)]), { error: ERR_TEXT, index: 0 });
  assert.deepEqual(TRC.applyBaseOps(PROD_BASE, [op("arrow", 8), op("cover_3d", "INSIDE")]), { error: ERR, index: 1 });
  assert.deepEqual(TRC.applyBaseOps(PROD_BASE, [op("cover", "inside")]), { error: "style: unknown key cover", index: 0 });
});

test("describeBaseOps, compareTemplateVersions and Bring up word the cover; a newer Base that changed it blocks", () => {
  assert.deepEqual(TRC.describeBaseOps(PROD_BASE, [op("cover_3d", "inside"), op("cover_3d", "inside"), op("cover_3d", null)]),
    ["House style: 3D cover Off → Inside face", "No change", "House style: 3D cover Inside face → Off"]);
  assert.deepEqual(TRC.compareTemplateVersions(PROD_BASE, { ...PROD_BASE, style: { cover_3d: "outside" } }), ["House style: 3D cover Off → Outside face"]);
  const newer = { ...PROD_BASE, style: { cover_3d: "outside" } };
  const re = TRC.replayBaseOps(newer, [op("cover_3d", "inside"), op("arrow", 8)], PROD_BASE);
  assert.deepEqual(re.kept, [1]);
  assert.equal(re.blocked.length, 1);
  assert.equal(re.blocked[0].error, "changed in the newer version as well");
  assert.deepEqual(re.body.style, { arrow: 8, cover_3d: "outside" });
  // A newer Base that changed a number only does not block the cover.
  assert.deepEqual(TRC.replayBaseOps({ ...PROD_BASE, style: { arrow: 6 } }, [op("cover_3d", "inside")], PROD_BASE).kept, [0]);
});

test("Base only: a part type's operations and a drawing's patch never take it", () => {
  const r = TRC.applyRuleOps({ rules: [], edges: {} }, [op("cover_3d", "inside")]);
  assert.equal(r.ok, false, "a type sandbox has no style operation");
  assert.match(S.validateOp(op("cover_3d", "inside")).reason, /^unknown op "set_house_style"/);
  assert.ok(!S.TEMPLATE_KEYS.includes("cover_3d") && !S.TEMPLATE_KEYS.includes("style"));
  assert.ok(!S.OPS.includes("set_house_style"));
});

test("page: the House style row carries one '3D cover' select (Off / Inside face / Outside face), same Set, same apply", () => {
  const app = read("assets/app.js");
  const at = app.indexOf("function dtplSbBaseStyle(S)");
  const fn = app.slice(at, app.indexOf("\n    }\n", at));
  assert.match(fn, /dtplSelect\("3D cover", SC\.HOUSE_COVER_CHOICES\.map\(\(v\) => \[v, SC\.HOUSE_COVER_WORDS\[v\]\]\), coverNow\)/);
  assert.match(fn, /dtplField\("3D cover", cover\)/, "the label sits outside the box");
  assert.match(fn, /key: SC\.HOUSE_COVER_KEY, value: cover\.value === SC\.HOUSE_COVER_DEFAULT \? null : cover\.value/, "Off is sent as null");
  assert.equal((fn.match(/dtplSbApply\(/g) || []).length, 1, "one apply for the whole row");
  assert.match(fn, /cover\.addEventListener\("change", sync\)/);
  assert.doesNotMatch(fn, /confirm\(/);
});

test("page: the render panel's Sheets counts the numbered sheets; the unnumbered cover reads '+ 3D cover'", () => {
  const app = read("assets/app.js");
  const at = app.indexOf("const dtplSheetsWords = (sum) => {");
  assert.ok(at > 0);
  const src = app.slice(at, app.indexOf("\n    };\n", at) + 7);
  const words = new Function(`${src}; return dtplSheetsWords;`)();
  const pngs = (n) => ({ pngs: Array.from({ length: n }, (_, i) => `renders/j/x_s${i + 1}.png`) });
  assert.equal(words({ pages: 3, artifacts: pngs(3) }), "3", "cover off: as before");
  assert.equal(words({ pages: 4, artifacts: pngs(3) }), "3 + 3D cover");
  assert.equal(words({ pages: 3, artifacts: null }), "3", "no PNG list: the pages");
  assert.equal(words({ pages: null, artifacts: null }), "—");
  assert.match(app, /el\("dt", \{\}, "Sheets"\), el\("dd", \{\}, rSum && rNow\.verdict !== "failure" \? dtplSheetsWords\(rSum\) : "—"\)/);
  // The viewer files PNG i as sheet i + 1: the cover must never be among the PNGs.
  assert.match(read("assets/viewer.js"), /const url = pngs\[currentSheet - 1\] \|\| null;/);
});

// ---- The Base preview sees the cover (review finding 1) ----------------------------------------------------------
// The cover page is outside the sheet PNGs (sheets_identical) and the dimension list (C5), so a cover-only Base
// change drew every row "no difference". The pump writes each side's cover on want; the summary reads it.
const RJC = await import(new URL("../supabase/functions/_shared/render-job-core.mjs", import.meta.url));
const H = (c) => c.repeat(64);
const SIDE = { exit: 0, verify_ok: true, dimension_list_sha256: H("d"), sheets: 3, n: 1, rules: [] };
const ROW = { feature: "H1", kind: "pos_y", value: 1, text: "1", sheet: 2, view: "face 2", level: "base", rule: null };
const summaryWith = (cover, before = SIDE) => RJC.previewSummary({
  result: { sheets_identical: true, before, candidate: { ...SIDE } },
  beforeRows: before ? [ROW] : null, afterRows: [ROW], cover,
});

test("Base preview: a cover switched on is a difference, named in the Effect, counted as Changed", () => {
  const s = summaryWith({ before: "off", after: "inside" });
  assert.equal(s.no_difference, false, "identical sheets and lists, but the PDF gains a page");
  assert.deepEqual(s.cover, { before: "off", after: "inside", changed: true });
  assert.deepEqual(s.effect, [{ text: "3D cover Off → Inside face", tone: "" }]);
  assert.equal(summaryWith({ before: "inside", after: "outside" }).effect[0].text, "3D cover Inside face → Outside face");
  assert.equal(RJC.previewCounts([{ state: "fresh", kind: "drawing", verdict: "pass", no_difference: s.no_difference }]).changed, 1);
  const item = { change_id: "c1", status: "done", created_at: "2026-12-03", summary: s,
    request: { on_version_id: "v1", drawing_revision_id: "r1", patch_sha256: null, cad_sha256: H("9") } };
  assert.equal(RJC.previewEffect({ items: [item], changeId: "c1", onId: "v1", issueId: "r1", patchSha: null, cadSha: H("9") }), "changes");
});

test("Base preview: the same cover on both sides, an item asked before the cover, a part without a drawing", () => {
  for (const c of [{ before: "off", after: "off" }, { before: "inside", after: "inside" }]) {
    const s = summaryWith(c);
    assert.equal(s.no_difference, true);
    assert.equal(s.cover.changed, false);
    assert.deepEqual(s.effect, [{ text: "No difference", tone: "muted" }]);
  }
  const old = summaryWith(undefined);
  assert.equal(old.no_difference, true, "an item whose want carries no cover reads as before");
  assert.deepEqual(old.cover, { before: null, after: null, changed: false });
  const part = summaryWith({ before: null, after: "inside" }, null);
  assert.equal(part.no_difference, null, "one side: nothing to compare");
  assert.equal(part.cover.changed, false);
  assert.equal(summaryWith({ before: "off", after: "Inside" }).cover.changed, false, "only the three choices count");
});

test("Base preview: the pump writes each side's cover on want, and the finish hands it to previewSummary", () => {
  const api = read("supabase/functions/portal-api/index.ts");
  assert.match(api, /cover: effectiveCover\(candidateSpec\?\.style, isBase \? rowTypeBody : change\.body\) \}/);
  assert.match(api, /beforeCover = effectiveCover\(sides\.spec\?\.style, sides\.type\);/);
  assert.match(api, /cover: \{ before: want\.before\?\.cover \?\? null, after: want\.candidate\?\.cover \?\? null \},/);
});

// ---- The engine's words, read from the engine itself where it is on this machine (review finding 6) ----------------
// The shared house-style fixture has no cover cases, so the two parse words are held level here: against the live
// engine (fusion_scripts) once its cover patch is applied, else skipped. Drift then fails npm test on the owner's Mac.
test("the cover's two parse words equal the live engine's house_style.py, once the engine carries them", (t) => {
  let py = null;
  try { py = readFileSync("/Users/famqvick/Documents/Claude/Projects/VALCYRA Interiors/fusion_scripts/house_style.py", "utf8"); } catch { /* not on this machine */ }
  if (!py || !/^E_COVER_TEXT\s*=/m.test(py)) { t.skip("the live engine has no cover words yet (the engine patch is applied after the portal, ROADMAP v505)"); return; }
  const word = (name) => {
    const m = py.match(new RegExp(`^${name}\\s*=\\s*'([^']*)'\\s*$`, "m")) || py.match(new RegExp(`^${name}\\s*=\\s*"((?:[^"\\\\]|\\\\.)*)"\\s*$`, "m"));
    assert.ok(m, `house_style.py has no plain ${name} string`);
    return m[1];
  };
  assert.equal(S.validateHouseStyle({ cover_3d: 1 }).error, word("E_COVER_TEXT"));
  assert.equal(S.validateHouseStyle({ cover_3d: "Inside" }).error, word("E_COVER_CHOICE"));
});
