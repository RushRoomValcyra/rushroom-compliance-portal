// A part type's recipe (owner 2026-12-05; docs/DRAWING_TEMPLATES.md "Recipe").
// ONE key in a PART TYPE's body, recipe, the name of a family recipe the engine holds. Present, the engine draws
// the part with that recipe instead of the type's rules. The key is omitted when unset, so a type body saved
// before it keeps its sha. The Base and a drawing's patch refuse it by name, in the engine's words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";

const S = await import(new URL("../supabase/functions/_shared/drawing-spec-core.mjs", import.meta.url));
const TRC = await import(new URL("../supabase/functions/_shared/template-rules-core.mjs", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const sha = (body) => createHash("sha256").update(S.canonicalJson(body)).digest("hex");
const SEED = JSON.parse(read("tools/drawing-worker/fixtures/seed_from_left_patch.json"));
const SEED_SHA = "facfb5a2518f8fd165396d5e56f70d969f43845d038fd30886b28cf53dea0599";
const PROD_BASE = JSON.parse(read("tests/fixtures/base-flat-panel-v3.json"));
const recipe = (v) => ({ op: "set_recipe", recipe: v });
// The first three are the engine's drawset.py words verbatim.
const IN_BASE = "recipe: lives in a part type, not the Base";
const IN_PATCH = "recipe: lives in a part type, not a drawing's patch";
const NOT_TEXT = "recipe must be text";
const unknown = (v) => `recipe: no recipe named ${JSON.stringify(v)} (the portal has: plinth, back_panel_removable, back_panel_fixed, loose_shelf_top_panel, fixed_led_shelf, bottom_panel, drawer_front, universal_plinth, edge_drilled_shelf, door, side_panel, side_panel_shared, drawer_installation_panel)`;

test("the key: recipe, the five recipes the engine holds, the refusals", () => {
  assert.equal(S.TYPE_RECIPE_KEY, "recipe");
  assert.deepEqual([...S.TYPE_RECIPE_CHOICES], ["plinth", "back_panel_removable", "back_panel_fixed", "loose_shelf_top_panel", "fixed_led_shelf", "bottom_panel", "drawer_front", "universal_plinth", "edge_drilled_shelf", "door", "side_panel", "side_panel_shared", "drawer_installation_panel"]);
  assert.ok(Object.isFrozen(S.TYPE_RECIPE_CHOICES) && Object.isFrozen(S.TYPE_RECIPE_WORDS));
  for (const v of S.TYPE_RECIPE_CHOICES) assert.ok(S.TYPE_RECIPE_WORDS[v], `${v} has words`);
  assert.equal(S.TYPE_RECIPE_OP, "set_recipe");
  assert.deepEqual([S.TYPE_RECIPE_IN_BASE_ERROR, S.TYPE_RECIPE_IN_PATCH_ERROR, S.TYPE_RECIPE_TEXT_ERROR], [IN_BASE, IN_PATCH, NOT_TEXT]);
  for (const v of S.TYPE_RECIPE_CHOICES) assert.equal(S.typeRecipeError(v), null, v);
  for (const v of ["", "Plinth", " plinth", "shelf", "../plinth"]) assert.equal(S.typeRecipeError(v), unknown(v), JSON.stringify(v));
  for (const v of [true, 1, null, undefined, ["plinth"], { recipe: "plinth" }]) assert.equal(S.typeRecipeError(v), NOT_TEXT, JSON.stringify(v));
  assert.equal(S.typeRecipeWords("plinth"), "Plinth");
  assert.equal(S.typeRecipeWords("back_panel_removable"), "Removable back panel");
  assert.equal(S.typeRecipeWords("back_panel_fixed"), "Fixed back panel");
  assert.equal(S.typeRecipeWords("loose_shelf_top_panel"), "Loose shelf / top panel");
  assert.equal(S.typeRecipeWords("fixed_led_shelf"), "Fixed / LED shelf");
  assert.equal(S.typeRecipeWords("bottom_panel"), "Bottom panel");
  assert.equal(S.typeRecipeWords("drawer_front"), "Drawer front");
  assert.equal(S.typeRecipeWords("universal_plinth"), "Universal plinth");
  assert.equal(S.typeRecipeWords("edge_drilled_shelf"), "Edge-drilled shelf");
  assert.equal(S.typeRecipeWords("door"), "Door");
  assert.equal(S.typeRecipeWords("side_panel"), "Side panel");
  assert.equal(S.typeRecipeWords(null), "None");
  // Not a House style key, not a template key, not in the drawing Ask's vocabulary.
  assert.equal(S.validateHouseStyle({ recipe: "plinth" }).error, "style: unknown key recipe");
  assert.ok(!S.HOUSE_STYLE_KEYS.includes("recipe") && !S.TEMPLATE_KEYS.includes("recipe"));
  assert.ok(!S.OPS.includes("set_recipe"));
});

test("typeRecipe reads only a recipe the portal has", () => {
  const T = (v) => ({ rules: [], recipe: v });
  assert.equal(S.typeRecipe(T("plinth")), "plinth");
  for (const b of [null, {}, { rules: [] }, T("Plinth"), T("shelf"), T(true), T(null), T("")]) assert.equal(S.typeRecipe(b), null);
});

test("the type sandbox sets and clears it; unset leaves the body, and its sha, as before the key", () => {
  assert.equal(sha(TRC.normaliseRuleBody(SEED)), SEED_SHA, "the seed's sha is the pinned one");
  const on = TRC.applyRuleOps(SEED, [recipe("plinth")]);
  assert.ok(on.ok);
  assert.equal(on.body.recipe, "plinth");
  const { recipe: _, ...rest } = on.body;
  assert.equal(sha(rest), SEED_SHA, "nothing else in the body moved");
  const off = TRC.applyRuleOps(on.body, [recipe(null)]);
  assert.ok(off.ok && !("recipe" in off.body));
  assert.equal(sha(off.body), SEED_SHA);
  // Another operation keeps it; the 3D cover face sits beside it.
  const kept = TRC.applyRuleOps({ ...SEED, recipe: "plinth" }, [{ op: "set_cover_face", face: "outside" }]);
  assert.deepEqual([kept.body.recipe, kept.body.cover_3d_face], ["plinth", "outside"]);
  for (const v of ["shelf", true, null, ""]) assert.ok(!("recipe" in TRC.normaliseRuleBody({ rules: [], recipe: v })), JSON.stringify(v));
});

test("the operation is checked: text, a known recipe, no stray keys", () => {
  assert.deepEqual(TRC.checkRuleOp(recipe("plinth")), []);
  assert.deepEqual(TRC.checkRuleOp(recipe(null)), []);
  assert.deepEqual(TRC.checkRuleOp(recipe("shelf")), [unknown("shelf")]);
  assert.deepEqual(TRC.checkRuleOp(recipe(7)), [NOT_TEXT]);
  assert.deepEqual(TRC.checkRuleOp({ op: "set_recipe", recipe: "plinth", name: "x" }), ["set_recipe: unknown keys name"]);
  assert.ok(TRC.RULE_OPS.includes("set_recipe"));
  const bad = TRC.applyRuleOps(SEED, [recipe("shelf")]);
  assert.equal(bad.ok, false);
});

test("in words: the operation, and two bodies compared", () => {
  assert.equal(TRC.describeRuleOp(recipe("plinth")), "Recipe Plinth");
  assert.equal(TRC.describeRuleOp(recipe(null)), "Recipe None");
  const d = TRC.diffRuleBodies(SEED, { ...SEED, recipe: "back_panel_removable" });
  assert.deepEqual(d, [{ text: "Recipe None → Removable back panel", kind: "recipe" }]);
  assert.deepEqual(TRC.diffRuleBodies({ ...SEED, recipe: "plinth" }, { ...SEED, recipe: "plinth" }), []);
  assert.equal(TRC.describeRuleBody({ ...SEED, recipe: "plinth" }, {}).recipe, "plinth");
  assert.equal(TRC.describeRuleBody(SEED, {}).recipe, null);
});

test("the Base refuses it by name: the operation, and the key on any Base operation", () => {
  for (const o of [recipe("plinth"), recipe(null), recipe("shelf"), { op: "set_house_style", key: "arrow", value: 6, recipe: "plinth" }]) {
    assert.equal(TRC.applyBaseOps(PROD_BASE, [o]).error, IN_BASE, JSON.stringify(o));
  }
  assert.equal(TRC.applyBaseOps(PROD_BASE, [{ op: "set_house_style", key: "recipe", value: "plinth", reason: "" }]).error, "style: unknown key recipe");
});

test("a drawing's patch refuses it by name", () => {
  assert.deepEqual(S.validateOp(recipe("plinth")), { reason: IN_PATCH });
  assert.deepEqual(S.validateOp({ op: "set_type_recipe", recipe: "plinth" }), { reason: IN_PATCH });
});

test("a sandbox replayed on a newer version: a recipe both sides changed is listed, the same recipe applies", () => {
  const ok = TRC.replayRuleOps(SEED, [recipe("plinth")], SEED);
  assert.deepEqual([ok.kept, ok.blocked, ok.body.recipe], [[0], [], "plinth"]);
  const newer = { ...SEED, recipe: "back_panel_removable" };
  const r = TRC.replayRuleOps(newer, [recipe("plinth")], SEED);
  assert.deepEqual(r.kept, []);
  assert.deepEqual(r.blocked.map((x) => [x.index, x.line, x.error]), [[0, "Recipe Plinth", "changed in the newer version as well"]]);
  assert.equal(r.body.recipe, "back_panel_removable", "the newer version's recipe stands");
  const same = TRC.replayRuleOps({ ...SEED, recipe: "plinth" }, [recipe("plinth")], SEED);
  assert.deepEqual([same.kept, same.blocked, same.body.recipe], [[0], [], "plinth"]);
});

test("the page and the API carry it; the heavy functions do not know it", () => {
  const app = read("assets/app.js");
  assert.match(app, /function dtplSbTypeRecipe\(S\)/);
  assert.match(app, /dtplSbApply\(S, \[\{ op: SC\.TYPE_RECIPE_OP, recipe: recipe\.value \|\| null \}\]/);
  assert.match(app, /\.\.\.\(!S\.isBase \? dtplSbTypeRecipe\(S\) : \[\]\)/);
  const api = read("supabase/functions/portal-api/index.ts");
  assert.match(api, /recipe: typeRecipe\(v\.body\)/);
  assert.match(api, /edge_band, cover_face, recipe \}\)/);
  for (const f of ["portal-ai/index.ts", "portal-cellar/index.ts"]) assert.doesNotMatch(read(`supabase/functions/${f}`), /set_recipe|TYPE_RECIPE/);
});

test("the worker's version reads the recipe files, so a recipe edit shows as -dirty", () => {
  const w = read("tools/drawing-worker/worker.py");
  const m = w.match(/^RENDER_FILES = \(([^)]*)\)/m);
  assert.ok(m, "RENDER_FILES is one line");
  for (const f of ['"recipe_kit.py"', '"recipes"']) assert.ok(m[1].includes(f), f);
});

test("every recipe the portal offers exists in the engine, when the engine is on this machine", (t) => {
  const dir = "/Users/famqvick/Documents/Claude/Projects/VALCYRA Interiors/fusion_scripts/recipes";
  if (!existsSync(dir)) { t.skip("the live engine has no recipes folder yet (the engine branch is merged before the portal deploys)"); return; }
  for (const v of S.TYPE_RECIPE_CHOICES) assert.ok(existsSync(`${dir}/${v}.py`), `${v}.py`);
});
