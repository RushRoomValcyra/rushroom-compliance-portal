// HOUSE STYLE on the Base — the shared fixture (tests/fixtures/house-style-contract.json) that the
// portal core and the engine (fusion_scripts/proofs/types/house_style_contract.json, house_style.py)
// both read: defaults, bounds, accepted styles with their canonical form, effective values and words,
// refused styles with their exact words. When the engine checkout is on this machine its copy must be
// byte-identical. Then the Base operation set_house_style, its CHANGE lines, Bring up and the page words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const S = await import(new URL("../supabase/functions/_shared/drawing-spec-core.mjs", import.meta.url));
const TRC = await import(new URL("../supabase/functions/_shared/template-rules-core.mjs", import.meta.url));
const FIXTURE = new URL("./fixtures/house-style-contract.json", import.meta.url);
const fixtureBytes = readFileSync(FIXTURE);
const F = JSON.parse(fixtureBytes.toString("utf8"));

const ENGINE_COPY = process.env.VALCYRA_ENGINE_HOUSE_STYLE
  || "/Users/famqvick/Documents/Claude/Projects/VALCYRA Interiors/fusion_scripts/proofs/types/house_style_contract.json";
const engineSkip = existsSync(ENGINE_COPY) ? false : `engine copy absent (${ENGINE_COPY})`;

test("fixture: defaults, bounds, keys and words are the core's", () => {
  assert.deepEqual({ ...S.HOUSE_STYLE_DEFAULTS }, F.defaults);
  assert.deepEqual(JSON.parse(JSON.stringify(S.HOUSE_STYLE_BOUNDS)), F.bounds);
  assert.deepEqual([...S.HOUSE_STYLE_KEYS], Object.keys(F.defaults).sort(), "the keys, sorted");
  assert.deepEqual({ ...S.HOUSE_STYLE_WORDS }, { arrow: "Arrow", text: "Text", line_visible: "Visible", line_thin: "Thin", line_hidden: "Hidden" });
  assert.equal(S.houseStyleWords(null), "House style · arrow 5 · text 6.2 pt · lines 0.55 / 0.25 / 0.25 pt");
});

test("fixture: every accepted style validates, canonicalises, fills in and reads as its words", () => {
  assert.ok(F.accepted.length >= 6);
  for (const a of F.accepted) {
    const tag = JSON.stringify(a.style);
    assert.deepEqual(S.validateHouseStyle(a.style), { ok: true, error: null }, tag);
    assert.deepEqual(S.canonicalHouseStyle(a.style), a.canonical, tag);
    if (a.canonical) assert.deepEqual(Object.keys(a.canonical), Object.keys(a.canonical).sort(), `${tag}: canonical keys sorted`);
    assert.deepEqual(S.effectiveHouseStyle(a.style), a.effective, tag);
    assert.equal(S.houseStyleWords(a.style), a.words, tag);
  }
});

test("fixture: every refused style is refused with exactly its words", () => {
  assert.ok(F.refused.length >= 9);
  for (const r of F.refused) assert.deepEqual(S.validateHouseStyle(r.style), { ok: false, error: r.error }, JSON.stringify(r.style));
  const must = [[], { colour: 1 }, { arrow: "8" }, { arrow: true }, { arrow: 8.25 }, { arrow: 12 }, { text: 4.9 }, { line_thin: 0.6 }, { line_visible: 0.35, line_thin: 0.4 }];
  const have = new Set(F.refused.map((r) => S.canonicalJson(r.style)));
  for (const m of must) assert.ok(have.has(S.canonicalJson(m)), `the fixture refuses ${JSON.stringify(m)}`);
});

test("beyond the fixture: the first error wins in key order; decimals before bounds; hidden against visible; not an object", () => {
  const cases = [
    ["8", "style: not an object"],
    [{ arrow: "8", colour: 1 }, "style: arrow must be a number"],
    [{ line_thin: 0.125 }, "style: line_thin takes at most 2 decimals"],
    [{ line_visible: 0.4, line_hidden: 0.45 }, "style: line_hidden must not be heavier than line_visible"],
    [{ arrow: 1e-7 }, "style: arrow takes at most 1 decimals"],
  ];
  for (const [style, error] of cases) assert.deepEqual(S.validateHouseStyle(style), { ok: false, error }, JSON.stringify(style));
  assert.deepEqual(S.canonicalHouseStyle({ arrow: 5, text: 7 }), { text: 7 });
  assert.equal(S.houseStyleWords({ arrow: 5, text: 7 }), "House style · arrow 5 · text 7 pt · lines 0.55 / 0.25 / 0.25 pt");
});

test("validateHouseStyle: NaN and infinities are not numbers; bounds are inclusive", () => {
  for (const v of [NaN, Infinity, -Infinity, null]) assert.equal(S.validateHouseStyle({ arrow: v }).error, "style: arrow must be a number");
  for (const [k, b] of Object.entries(F.bounds)) {
    const lo = { [k]: b.min }, hi = { [k]: b.max };
    if (k === "line_visible") lo.line_thin = lo.line_hidden = b.min;      // a light outline takes light thin and hidden lines
    assert.equal(S.validateHouseStyle(lo).ok, true, `${k} ${b.min}`);
    assert.equal(S.validateHouseStyle(hi).ok, true, `${k} ${b.max}`);
  }
});

test("the engine's copy of the fixture is byte-identical", { skip: engineSkip }, () => {
  assert.ok(readFileSync(ENGINE_COPY).equals(fixtureBytes), `${ENGINE_COPY} differs from tests/fixtures/house-style-contract.json`);
});

// ---------------------------------------------------------------- the words of a body
const BASE = {
  owner: "Rushroom AB", tolerances: { general: "ISO 2768-m", outline: "+0 -0.5" }, plan: { face_order: "bottom_up" },
  datums: { x: "min", y: "min" }, rules: [],
};

test("diffTemplateBodies: one line per key whose effective value differs; absent and all-defaults read the same", () => {
  assert.deepEqual(S.diffTemplateBodies(BASE, { ...BASE, style: { arrow: 8 } }), ["House style: Arrow 5 → 8"]);
  assert.deepEqual(S.diffTemplateBodies({ ...BASE, style: { arrow: 8, text: 7.5 } }, BASE), ["House style: Arrow 8 → 5", "House style: Text 7.5 → 6.2"]);
  assert.deepEqual(S.diffTemplateBodies(BASE, { ...BASE, style: { ...F.defaults } }), ["No differences."], "absent ↔ all defaults");
  assert.deepEqual(S.diffTemplateBodies(BASE, { ...BASE, style: { line_thin: 0.3, line_visible: 0.7 } }),
    ["House style: Visible 0.55 → 0.7", "House style: Thin 0.25 → 0.3"]);
  assert.deepEqual(S.diffTemplateBodies(BASE, { ...BASE, style: { arrow: 8 }, unknown_key: 1 }), ["House style: Arrow 5 → 8", "1 other settings changed"], "style is not another setting");
});

test("describeHouseStyle: the Base page's line, always present; describeTemplateBody keeps its five lines", () => {
  assert.equal(S.describeHouseStyle(BASE), "House style · arrow 5 · text 6.2 pt · lines 0.55 / 0.25 / 0.25 pt");
  assert.equal(S.describeHouseStyle({ ...BASE, style: { text: 7.5 } }), "House style · arrow 5 · text 7.5 pt · lines 0.55 / 0.25 / 0.25 pt");
  assert.deepEqual(Object.keys(S.describeTemplateBody({ ...BASE, style: { arrow: 8 } })), ["title_block", "tolerances", "sheets", "edges", "rules"]);
});

test("LIVES_IN names the Base's House style; no style op enters the AI vocabulary or the template keys", () => {
  assert.ok(S.LIVES_IN.includes("base_house_style"));
  assert.ok(!S.OPS.includes("set_house_style"));
  assert.equal(S.OP_LEVEL.set_house_style, undefined);
  assert.ok(!S.TEMPLATE_KEYS.includes("style"));
  assert.match(S.validateOp({ op: "set_house_style", key: "arrow", value: 8, reason: "" }).reason, /^unknown op "set_house_style"/, "a drawing's patch never takes it");
});

// ---------------------------------------------------------------- the Base operation
const op = (key, value) => ({ op: "set_house_style", key, value, reason: "" });

test("set_house_style: canonical storage, every other key byte-equal, back to the default drops the key", () => {
  assert.deepEqual([...TRC.BASE_STYLE_OPS], ["set_house_style"]);
  assert.deepEqual([...TRC.BASE_SPEC_OPS], ["set_tolerance", "set_sheet_plan"], "the tolerance ops are untouched");
  const r = TRC.applyBaseOps(BASE, [op("arrow", 8)]);
  assert.deepEqual(r.body.style, { arrow: 8 });
  for (const k of Object.keys(BASE)) assert.equal(JSON.stringify(r.body[k]), JSON.stringify(BASE[k]), `${k} moved`);
  assert.deepEqual(Object.keys(r.body), [...Object.keys(BASE), "style"]);
  assert.equal(BASE.style, undefined, "the input is never mutated");
  const two = TRC.applyBaseOps(r.body, [op("text", 7.5), op("line_visible", 0.7)]);
  assert.deepEqual(two.body.style, { arrow: 8, line_visible: 0.7, text: 7.5 });
  assert.deepEqual(Object.keys(two.body.style), ["arrow", "line_visible", "text"], "sorted");
  // Back to 5 (by value or by null) on a Base with no other style key: the body equals the start.
  assert.equal(S.canonicalJson(TRC.applyBaseOps(r.body, [op("arrow", 5)]).body), S.canonicalJson(BASE));
  assert.equal(S.canonicalJson(TRC.applyBaseOps(r.body, [op("arrow", null)]).body), S.canonicalJson(BASE));
  assert.equal(S.canonicalJson(TRC.applyBaseOps(BASE, [op("arrow", 5)]).body), S.canonicalJson(BASE), "a default on a Base without style adds nothing");
});

test("set_house_style: refused with the shared words; all or nothing", () => {
  assert.deepEqual(TRC.applyBaseOps(BASE, [op("arrow", 12)]), { error: "style: arrow 12 is outside 3–10 pt", index: 0 });
  assert.deepEqual(TRC.applyBaseOps(BASE, [op("arrow", "8")]), { error: "style: arrow must be a number", index: 0 });
  assert.deepEqual(TRC.applyBaseOps(BASE, [op("arrow", 8.25)]), { error: "style: arrow takes at most 1 decimals", index: 0 });
  assert.deepEqual(TRC.applyBaseOps(BASE, [op("colour", 1)]), { error: "style: unknown key colour", index: 0 });
  assert.deepEqual(TRC.applyBaseOps(BASE, [op("line_thin", 0.6)]), { error: "style: line_thin 0.6 is outside 0.13–0.5 pt", index: 0 });
  // Each op is checked on the body it lands on: lighter outline after lighter thin lines holds, the other order does not
  // (the page's Set row sends the ops in the order that holds).
  const heavy = TRC.applyBaseOps(BASE, [op("line_visible", 1.0), op("line_thin", 0.5)]).body;
  assert.deepEqual(TRC.applyBaseOps(heavy, [op("line_thin", 0.3), op("line_visible", 0.4)]).body.style, { line_thin: 0.3, line_visible: 0.4 });
  assert.deepEqual(TRC.applyBaseOps(heavy, [op("line_visible", 0.4), op("line_thin", 0.3)]), { error: "style: line_thin must not be heavier than line_visible", index: 0 });
  assert.deepEqual(TRC.applyBaseOps(BASE, [op("line_visible", 0.35), op("line_thin", 0.4)]), { error: "style: line_thin must not be heavier than line_visible", index: 1 });
  assert.deepEqual(TRC.applyBaseOps(BASE, [op("line_hidden", 0.45), op("line_visible", 0.4)]), { error: "style: line_hidden must not be heavier than line_visible", index: 1 });
});

test("describeBaseOps: the CHANGE line is the body difference; the same value is No change", () => {
  assert.deepEqual(TRC.describeBaseOps(BASE, [op("arrow", 8), op("arrow", 8), op("arrow", null)]),
    ["House style: Arrow 5 → 8", "No change", "House style: Arrow 8 → 5"]);
  assert.deepEqual(TRC.compareTemplateVersions(BASE, { ...BASE, style: { text: 7 } }), ["House style: Text 6.2 → 7"]);
});

test("replayBaseOps: a House style key the newer Base changed as well is blocked; another key goes through", () => {
  const newer = { ...BASE, style: { arrow: 6 } };
  const ops = [op("arrow", 8), op("text", 7)];
  const re = TRC.replayBaseOps(newer, ops, BASE);
  assert.deepEqual(re.kept, [1]);
  assert.equal(re.blocked.length, 1);
  assert.equal(re.blocked[0].index, 0);
  assert.equal(re.blocked[0].error, "changed in the newer version as well");
  assert.match(re.blocked[0].line, /^House style: Arrow 6 → 8$/);
  assert.deepEqual(re.body.style, { arrow: 6, text: 7 });
  // absent ↔ all defaults is no change in the newer Base
  assert.deepEqual(TRC.replayBaseOps({ ...BASE, style: { ...F.defaults } }, ops, BASE).kept, [0, 1]);
});

// ---------------------------------------------------------------- the page and portal-api (static)
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("page: the House style row sits after the Base's Lines, one Set, one apply, no confirm; the Base page shows the line after Sheets", () => {
  const app = read("assets/app.js");
  assert.match(app, /\.\.\.\(S\.isBase \? dtplSbBaseLines\(S\) : \[\]\),\n\s*\.\.\.\(S\.isBase \? dtplSbBaseStyle\(S\) : \[\]\),/);
  const at = app.indexOf("function dtplSbBaseStyle(S)");
  assert.ok(at > 0);
  const fn = app.slice(at, app.indexOf("\n    }\n", at));
  assert.match(fn, /el\("h4", \{ class: "drawing-rail-h" \}, "House style"\)/);
  assert.match(fn, /op: "set_house_style", key: k, value: num\(box\.value\), reason: ""/);
  assert.equal((fn.match(/dtplSbApply\(/g) || []).length, 1, "one apply for every changed box");
  assert.match(fn, /dtplSbApply\(S, ops, \{ btn: set \}\)/, "the Set button carries the progress bar");
  assert.doesNotMatch(fn, /confirm\(/);
  assert.match(app, /el\("dt", \{\}, "Sheets"\), el\("dd", \{\}, L\.sheets \|\| "—"\),\n\s*el\("dt", \{\}, "House style"\)/);
  const api = read("supabase/functions/portal-api/index.ts");
  assert.match(api, /sheets: describe\.sheets, house_style: describeHouseStyle\(base\.version\?\.body \?\? \{\}\)/);
});
