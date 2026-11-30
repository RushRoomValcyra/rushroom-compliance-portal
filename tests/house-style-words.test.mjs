// WORDS + LEGEND in the House style — the portal side. The four printed words the Base may rename
// (style.words), read from the same shared fixture as the numbers (tests/fixtures/house-style-contract.json,
// sections word_defaults, word_reserved, word_accepted, word_refused; the engine's copy is checked
// byte-identical by house-style-contract.test.mjs). Then the dotted key words.<id> on set_house_style,
// Bring up, the CHANGE / Compare lines and the Base sandbox row (static).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const S = await import(new URL("../supabase/functions/_shared/drawing-spec-core.mjs", import.meta.url));
const TRC = await import(new URL("../supabase/functions/_shared/template-rules-core.mjs", import.meta.url));
const F = JSON.parse(readFileSync(new URL("./fixtures/house-style-contract.json", import.meta.url), "utf8"));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("fixture: word ids, defaults and the reserved list are the core's; the numeric constants carry no word", () => {
  assert.deepEqual([...S.HOUSE_WORD_KEYS], ["depth", "groove", "interrupted", "see_sheet", "through", "cc", "count"]);
  assert.deepEqual({ ...S.HOUSE_WORD_DEFAULTS }, F.word_defaults);
  assert.deepEqual([...S.HOUSE_WORD_KEYS], Object.keys(F.word_defaults), "the fixture lists the ids in id order");
  assert.deepEqual([...S.HOUSE_WORD_LEGEND_KEYS], ["depth", "groove", "interrupted", "see_sheet", "through", "cc"], "count is a sign, not a word");
  assert.deepEqual([...S.HOUSE_COUNT_SIGNS], ["x", "\u00D7"]);
  assert.deepEqual([...S.HOUSE_WORD_RESERVED], F.word_reserved);
  assert.deepEqual([...F.word_reserved], [...F.word_reserved].sort(), "reserved list sorted");
  assert.ok(Object.isFrozen(S.HOUSE_WORD_DEFAULTS) && Object.isFrozen(S.HOUSE_WORD_RESERVED) && Object.isFrozen(S.HOUSE_WORD_KEYS));
  for (const c of [S.HOUSE_STYLE_KEYS, Object.keys(S.HOUSE_STYLE_DEFAULTS), Object.keys(S.HOUSE_STYLE_BOUNDS), Object.keys(S.HOUSE_STYLE_WORDS)]) {
    assert.ok(!c.includes("words"), "words is not a numeric key");
  }
  assert.deepEqual(Object.keys(S.effectiveHouseStyle({ words: { depth: "d" } })), Object.keys(S.HOUSE_STYLE_DEFAULTS), "effectiveHouseStyle stays the five numbers");
});

test("fixture: every accepted word style validates, canonicalises, fills in, gives its legend and its line", () => {
  assert.ok(F.word_accepted.length >= 6);
  for (const a of F.word_accepted) {
    const tag = JSON.stringify(a.style);
    assert.deepEqual(S.validateHouseStyle(a.style), { ok: true, error: null }, tag);
    assert.deepEqual(S.canonicalHouseStyle(a.style), a.canonical, tag);
    if (a.canonical) {
      assert.deepEqual(Object.keys(a.canonical), Object.keys(a.canonical).sort(), `${tag}: canonical keys sorted`);
      if (a.canonical.words) assert.deepEqual(Object.keys(a.canonical.words), Object.keys(a.canonical.words).sort(), `${tag}: word ids sorted`);
    }
    assert.deepEqual(S.effectiveHouseWords(a.style), a.words_effective, tag);
    assert.deepEqual(S.houseWordLegend(a.style), a.legend, tag);
    assert.equal(S.houseStyleWords(a.style), a.line, tag);
  }
  const must = [{ words: { depth: "d" } }, { words: { ...F.word_defaults } }, { words: {} }, { text: 7.5, words: { depth: "dp.", see_sheet: "s." } },
    { words: { groove: "gr.", interrupted: "int." } }, { words: { depth: "Depth" } }];
  const have = new Set(F.word_accepted.map((a) => S.canonicalJson(a.style)));
  for (const m of must) assert.ok(have.has(S.canonicalJson(m)), `the fixture accepts ${JSON.stringify(m)}`);
});

test("fixture: every refused word style is refused with exactly its words (E1-E11, key order)", () => {
  assert.ok(F.word_refused.length >= 12);
  for (const r of F.word_refused) {
    assert.equal(r.engine, true);
    assert.deepEqual(S.validateHouseStyle(r.style), { ok: false, error: r.error }, JSON.stringify(r.style));
  }
  const prefixes = ["style: words must be an object", "style: unknown word ", " must be text", " is empty", " starts or ends with a space",
    " is longer than ", " may hold only Latin, Greek or Cyrillic letters", " must not hold Ø", " reads as a view or datum letter", " is a word the drawings already print", " both print "];
  for (const p of prefixes) assert.ok(F.word_refused.some((r) => r.error.includes(p)), `the fixture covers ${p.trim()}`);
  const must = [{ words: [] }, { words: "d" }, { arrow: 12, words: { depth: "d8" } }, { line_thin: 0.4, line_visible: 0.35, words: { depth: "d", groove: "d" } }];
  const have = new Set(F.word_refused.map((r) => S.canonicalJson(r.style)));
  for (const m of must) assert.ok(have.has(S.canonicalJson(m)), `the fixture refuses ${JSON.stringify(m)}`);
});

test("E7 is one rule with the engine: no \u21A7 (no glyph in the drawing font), letters only below U+0530 (one Unicode version on both sides)", () => {
  const E7 = 'style: words.depth may hold only Latin, Greek or Cyrillic letters, single spaces and "."';
  const refused = new Set(F.word_refused.filter((r) => r.error === E7).map((r) => r.style.words.depth));
  // U+A7CB is a letter since Unicode 16, U+088F since 17: the engine's Python (15.1) refuses them, so the portal must.
  for (const v of ["\u21A7", "d\uA7CB", "\u088F", "\u6DF1", "\u{1D41D}".repeat(5)]) {
    assert.ok(refused.has(v), `the fixture refuses ${JSON.stringify(v)} with E7`);
    assert.deepEqual(S.validateHouseStyle({ words: { depth: v } }), { ok: false, error: E7 }, JSON.stringify(v));
  }
  for (const v of ["\u03B4", "\u0433\u043B", "sp\u00E5r", "\u0250"]) assert.deepEqual(S.validateHouseStyle({ words: { depth: v } }), { ok: true, error: null }, JSON.stringify(v));
  // every code point below U+0530 that is a letter here is a word character, and none at or above it is
  for (let c = 0x20; c < 0x530; c++) {
    const ch = String.fromCodePoint(c);
    if (!/\p{L}/u.test(ch) || ch === "\u00D8" || ch === "\u00F8" || /^[A-Z]$/.test(ch) || S.HOUSE_WORD_RESERVED.includes(ch.toLowerCase())) continue;
    assert.equal(S.validateHouseStyle({ words: { depth: ch } }).ok, true, `U+${c.toString(16)}`);
  }
  assert.equal(S.validateHouseStyle({ words: { depth: "\u0531" } }).error, E7, "U+0531 (Armenian) is above the range");
});

test("the numeric fixture sections still hold with words absent", () => {
  for (const a of F.accepted) {
    assert.deepEqual(S.effectiveHouseWords(a.style), F.word_defaults);
    assert.deepEqual(S.houseWordLegend(a.style), []);
  }
});

// ---------------------------------------------------------------- the Base operation
const BASE = {
  owner: "Rushroom AB", tolerances: { general: "ISO 2768-m", outline: "+0 -0.5" }, plan: { face_order: "bottom_up" },
  datums: { x: "min", y: "min" }, rules: [],
};
const op = (key, value) => ({ op: "set_house_style", key, value, reason: "" });

test("set_house_style words.<id>: stored canonical, every other key byte-equal, null and the default go back", () => {
  assert.deepEqual([...TRC.BASE_STYLE_OPS], ["set_house_style"], "no new op");
  const r = TRC.applyBaseOps(BASE, [op("words.depth", "d")]);
  assert.deepEqual(r.body.style, { words: { depth: "d" } });
  for (const k of Object.keys(BASE)) assert.equal(JSON.stringify(r.body[k]), JSON.stringify(BASE[k]), `${k} moved`);
  assert.equal(BASE.style, undefined, "the input is never mutated");
  const two = TRC.applyBaseOps(r.body, [op("words.see_sheet", "s."), op("words.groove", "gr.")]);
  assert.deepEqual(two.body.style, { words: { depth: "d", groove: "gr.", see_sheet: "s." } });
  assert.deepEqual(Object.keys(two.body.style.words), ["depth", "groove", "see_sheet"], "sorted");
  // Back to the default by null or by value: the previous body, and with nothing left no style key.
  assert.equal(S.canonicalJson(TRC.applyBaseOps(r.body, [op("words.depth", null)]).body), S.canonicalJson(BASE));
  assert.equal(S.canonicalJson(TRC.applyBaseOps(r.body, [op("words.depth", "depth")]).body), S.canonicalJson(BASE));
  assert.equal(S.canonicalJson(TRC.applyBaseOps(BASE, [op("words.depth", "depth")]).body), S.canonicalJson(BASE), "a default adds nothing");
  assert.equal(S.canonicalJson(TRC.applyBaseOps(two.body, [op("words.groove", null)]).body), S.canonicalJson(TRC.applyBaseOps(r.body, [op("words.see_sheet", "s.")]).body));
  // Words and numbers together: the style keeps both, sorted.
  const both = TRC.applyBaseOps(BASE, [op("text", 7.5), op("words.depth", "dp.")]);
  assert.deepEqual(both.body.style, { text: 7.5, words: { depth: "dp." } });
  assert.deepEqual(Object.keys(both.body.style), ["text", "words"]);
});

test("set_house_style: a numeric Set keeps the stored words; a numeric back-to-default keeps them too", () => {
  const w = TRC.applyBaseOps(BASE, [op("words.depth", "d")]).body;
  const n = TRC.applyBaseOps(w, [op("arrow", 8)]);
  assert.deepEqual(n.body.style, { arrow: 8, words: { depth: "d" } });
  assert.deepEqual(TRC.applyBaseOps(n.body, [op("arrow", null)]).body.style, { words: { depth: "d" } });
  assert.equal(S.canonicalJson(TRC.applyBaseOps(n.body, [op("arrow", null), op("words.depth", null)]).body), S.canonicalJson(BASE));
});

test("set_house_style words.<id>: refused with the shared words; unknown id; all or nothing", () => {
  assert.deepEqual(TRC.applyBaseOps(BASE, [op("words.colour", "c")]), { error: "style: unknown word colour", index: 0 });
  assert.deepEqual(TRC.applyBaseOps(BASE, [op("words.", "c")]), { error: "style: unknown word ", index: 0 });
  assert.deepEqual(TRC.applyBaseOps(BASE, [op("words", "c")]), { error: "style: unknown key words", index: 0 }, "the bare key is no word");
  assert.deepEqual(TRC.applyBaseOps(BASE, [op("words.groove", "grooves")]), { error: "style: words.groove is longer than groove (at most 6 characters)", index: 0 });
  assert.deepEqual(TRC.applyBaseOps(BASE, [op("words.depth", "d8")]), { error: 'style: words.depth may hold only Latin, Greek or Cyrillic letters, single spaces and "."', index: 0 });
  assert.deepEqual(TRC.applyBaseOps(BASE, [op("words.depth", 5)]), { error: "style: words.depth must be text", index: 0 });
  assert.deepEqual(TRC.applyBaseOps(BASE, [op("words.interrupted", "through")]), { error: 'style: words.interrupted "through" is a word the drawings already print', index: 0 });
  assert.deepEqual(TRC.applyBaseOps(BASE, [op("words.depth", "d"), op("words.groove", "d.")]), { error: 'style: words.depth and words.groove both print "d"', index: 1 });
});

test("one Set moves a word from one id to another, or swaps two: E11 is checked at the end of a run of word operations", () => {
  // The page sends one operation per changed box, in id order: depth first, so depth = d meets groove = d on the way.
  const g = TRC.applyBaseOps(BASE, [op("words.groove", "d")]).body;
  const moved = TRC.applyBaseOps(g, [op("words.depth", "d"), op("words.groove", "gr.")]);
  assert.deepEqual(moved, { body: { ...BASE, style: { words: { depth: "d", groove: "gr." } } } });
  const two = TRC.applyBaseOps(BASE, [op("words.depth", "d"), op("words.groove", "g")]).body;
  const swapped = TRC.applyBaseOps(two, [op("words.depth", "g"), op("words.groove", "d")]);
  assert.deepEqual(swapped.body.style, { words: { depth: "g", groove: "d" } });
  assert.deepEqual(TRC.describeBaseOps(two, [op("words.depth", "g"), op("words.groove", "d")]), ["House style: d → g", "House style: g → d"]);
  // The run's end still checks: a run that ends with two ids printing one word is refused at its last operation.
  assert.deepEqual(TRC.applyBaseOps(g, [op("words.depth", "d"), op("words.see_sheet", "s.")]), { error: 'style: words.depth and words.groove both print "d"', index: 1 });
  // A single operation, or a run broken by another operation, checks E11 on that operation.
  assert.deepEqual(TRC.applyBaseOps(g, [op("words.depth", "d")]), { error: 'style: words.depth and words.groove both print "d"', index: 0 });
  assert.deepEqual(TRC.applyBaseOps(g, [op("words.depth", "d"), op("arrow", 8), op("words.groove", "gr.")]), { error: 'style: words.depth and words.groove both print "d"', index: 0 });
  // Every other check still runs on every operation of a run.
  assert.deepEqual(TRC.applyBaseOps(g, [op("words.depth", "d8"), op("words.groove", "gr.")]), { error: 'style: words.depth may hold only Latin, Greek or Cyrillic letters, single spaces and "."', index: 0 });
  // Bring up replays the run the same way; if part of it is blocked, it replays op by op and never leaves a duplicate.
  assert.deepEqual(TRC.replayBaseOps(two, [op("words.depth", "g"), op("words.groove", "d")], two).body.style, { words: { depth: "g", groove: "d" } });
  const newer = { ...two, style: { words: { depth: "d", groove: "gg" } } };
  const re = TRC.replayBaseOps(newer, [op("words.depth", "g"), op("words.groove", "d")], two);
  assert.ok(S.validateHouseStyle(re.body.style).ok, JSON.stringify(re.body.style));
  assert.deepEqual(re.blocked.map((b) => b.index), [1]);
});

test("describeBaseOps / compareTemplateVersions / diffHouseStyle: one line per changed word, after the numbers", () => {
  assert.deepEqual(TRC.describeBaseOps(BASE, [op("words.depth", "d"), op("words.depth", "d"), op("words.depth", null)]),
    ["House style: depth → d", "No change", "House style: d → depth"]);
  assert.deepEqual(S.diffHouseStyle(null, { arrow: 8, words: { see_sheet: "s.", depth: "d" } }),
    ["House style: Arrow 5 → 8", "House style: depth → d", "House style: see sheet → s."]);
  assert.deepEqual(S.diffHouseStyle({ words: { depth: "d" } }, { words: { depth: "dp." } }), ["House style: d → dp."]);
  assert.deepEqual(S.diffHouseStyle(null, { words: { ...F.word_defaults } }), [], "absent ↔ all defaults");
  assert.deepEqual(TRC.compareTemplateVersions(BASE, { ...BASE, style: { words: { groove: "gr." } } }), ["House style: groove → gr."]);
  assert.deepEqual(S.diffTemplateBodies(BASE, { ...BASE, style: { words: {} } }), ["No differences."]);
});

test("replayBaseOps: a word the newer Base renamed as well is blocked; another word and a number go through", () => {
  const newer = { ...BASE, style: { words: { depth: "dp" } } };
  const ops = [op("words.depth", "d"), op("words.groove", "gr."), op("arrow", 8)];
  const re = TRC.replayBaseOps(newer, ops, BASE);
  assert.deepEqual(re.kept, [1, 2]);
  assert.equal(re.blocked.length, 1);
  assert.equal(re.blocked[0].index, 0);
  assert.equal(re.blocked[0].error, "changed in the newer version as well");
  assert.equal(re.blocked[0].line, "House style: dp → d");
  assert.deepEqual(re.body.style, { arrow: 8, words: { depth: "dp", groove: "gr." } });
  // absent ↔ all defaults is no change in the newer Base
  assert.deepEqual(TRC.replayBaseOps({ ...BASE, style: { words: { ...F.word_defaults } } }, ops, BASE).kept, [0, 1, 2]);
  // a numeric change in the newer Base does not block a word
  assert.deepEqual(TRC.replayBaseOps({ ...BASE, style: { arrow: 6 } }, [op("words.depth", "d")], BASE).kept, [0]);
});

test("the Base page line: byte-identical with no word renamed, ' · words …' with one", () => {
  assert.equal(S.describeHouseStyle({ ...BASE, style: { words: { ...F.word_defaults } } }), "House style · arrow 5 · text 6.2 pt · lines 0.55 / 0.25 / 0.25 pt");
  assert.equal(S.describeHouseStyle({ ...BASE, style: { words: { depth: "d", see_sheet: "s." } } }),
    "House style · arrow 5 · text 6.2 pt · lines 0.55 / 0.25 / 0.25 pt · words d = depth, s. = see sheet");
});

test("a part type and a drawing's patch still never take the style (words live inside style)", () => {
  assert.ok(!S.TEMPLATE_KEYS.includes("style"));
  assert.ok(!S.TEMPLATE_KEYS.includes("words"));
  assert.ok(!S.OPS.includes("set_house_style"));
});

// ---------------------------------------------------------------- the page (static)
test("page: the words row follows the numeric row under the same heading; one Set, one apply, dotted key, no confirm", () => {
  const app = read("assets/app.js");
  assert.match(app, /\.\.\.\(S\.isBase \? dtplSbBaseStyle\(S\) : \[\]\),\n\s*\.\.\.\(S\.isBase \? dtplSbBaseWords\(S\) : \[\]\),/);
  const at = app.indexOf("function dtplSbBaseWords(S)");
  assert.ok(at > app.indexOf("function dtplSbBaseStyle(S)"));
  const fn = app.slice(at, app.indexOf("\n    }\n", at));
  assert.match(fn, /op: "set_house_style", key: `words\.\$\{k\}`/);
  assert.match(fn, /v === "" \|\| v === SC\.HOUSE_WORD_DEFAULTS\[k\] \? null : v/, "empty or the default is sent as null");
  assert.match(fn, /\(box\.value\.trim\(\) \|\| SC\.HOUSE_WORD_DEFAULTS\[k\]\) !== now\[k\]/, "an empty box is its default word when Set compares");
  assert.match(fn, /SC\.HOUSE_WORD_KEYS\.map/, "the boxes in id order");
  assert.match(fn, /dtplField\(label\(k\), box\)/, "labels outside the boxes");
  assert.match(fn, /const label = \(k\) => \(k === "count" \? "count" : SC\.HOUSE_WORD_DEFAULTS\[k\]\)/, "the default words label the six boxes, count its select");
  assert.match(fn, /if \(k === "count"\) return \[k, dtplSelect\("count", \(SC\.HOUSE_COUNT_SIGNS/, "count is a select of the closed choice");
  assert.match(fn, /\[v, `4\$\{v\}`\]/, "the options read 4x and 4\u00D7");
  assert.match(fn, /box\.style\.width = "5rem"/);
  assert.match(fn, /el\("div", \{ class: "dr-row dtpl-style" \}/);
  assert.equal((fn.match(/dtplSbApply\(/g) || []).length, 1);
  assert.match(fn, /dtplSbApply\(S, ops, \{ btn: set \}\)/, "the Set button carries the progress bar");
  assert.match(fn, /e\.key === "Enter"/);
  assert.doesNotMatch(fn, /confirm\(|placeholder|num\(|el\("h4"/);
});
