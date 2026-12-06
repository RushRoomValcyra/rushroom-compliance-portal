// BOM structure rules (PROP-067) — static, no credentials.
//
// Which parent may hold which child lives in the database (migration 0040),
// with two mirrors: the API (so the move picker only offers what the database
// accepts) and the browser (so +child routes bought items through the
// "what is this child?" dialog). Three copies of one rule drift unless
// something checks them — this file does, over every type × sourcing × link.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const sql = read("supabase/migrations/0040_bom_structure_rules.sql");
// PROP-068 rewords the matrix and lifts the Hub/Site ban on In-the-box links.
const sql41 = read("supabase/migrations/0041_in_the_box.sql");
// PROP-069: the latest definition of the rule.
const sql42 = read("supabase/migrations/0042_two_ways_to_add_to_a_part.sql");
const handler = read("supabase/functions/portal-api/handlers/bom-structure.ts");
const api = read("supabase/functions/portal-api/index.ts");
const app = read("assets/app.js");
const rulesJs = read("assets/bom-structure.js");

const TYPES = ["part", "raw_material", "spare_part", "sub_assembly", "phantom_assembly", "finished_good", "product_family"];
const SOURCING = ["purchased", "manufactured", "assembled", "subcontracted"];

// The decisions, restated independently (docs/BOM_LOGIC_REVIEW.html §0b, §2).
// PROP-069: a part's children no longer depend on its Sourcing.
function decided(type, mob, ref) {
  if (type === "finished_good") return false;                                      // Q7
  if (["part", "raw_material", "spare_part"].includes(type)) return ref;           // In the box only
  if (type === "sub_assembly") return mob === "purchased" ? ref : !ref;           // bought complete → In the box
  return !ref;                                                                     // Kit, Dynamic BOM: real children
}

function browserRule() {
  const sandbox = { window: {}, document: {} };
  vm.runInNewContext(rulesJs, sandbox);
  return sandbox.window.PortalBomRules.childRule;
}

async function serverRule() {
  // The handler imports Deno-only modules; lift out the pure function alone.
  const fn = handler.match(/export function bomChildRule[\s\S]*?\n}\n/);
  assert.ok(fn, "bomChildRule not found in handlers/bom-structure.ts");
  // CI runs Node 20, which cannot load .ts. The types are only on the
  // signature line, so strip them there and load plain JavaScript.
  const [sig, ...body] = fn[0].split("\n");
  const m = sig.match(/^export function bomChildRule\(([^)]*)\)[^{]*\{$/);
  assert.ok(m, `unexpected signature: ${sig}`);
  const params = m[1].split(",").map((p) => p.split(":")[0].trim()).join(", ");
  const js = [`export function bomChildRule(${params}) {`, ...body].join("\n");
  assert.ok(!/:\s*(string|boolean|number)\b/.test(body.join("\n")), "types in the body — this stripper only handles the signature");
  const dir = mkdtempSync(join(tmpdir(), "bomrule-"));
  const file = join(dir, "rule.mjs");
  writeFileSync(file, js);
  return (await import(file)).bomChildRule;
}

test("browser and API apply the decided matrix to every combination", async () => {
  const js = browserRule();
  const ts = await serverRule();
  for (const t of TYPES) for (const m of SOURCING) for (const r of [false, true]) {
    const want = decided(t, m, r);
    assert.equal(js(t, m, r) === null, want, `browser: ${t} / ${m} / ${r ? "reference" : "fitted"}`);
    assert.equal(ts(t, m, r) === null, want, `API: ${t} / ${m} / ${r ? "reference" : "fitted"}`);
    assert.equal(js(t, m, r), ts(t, m, r), `browser and API word ${t} / ${m} differently`);
  }
});

test("the database refuses with the same four sentences", () => {
  // The latest definition of bom_child_rule is the one in force.
  const sqlMsgs = [...sql42.matchAll(/THEN '([^']+)'/g)].map((m) => m[1].replace(/''/g, "'")).sort();
  const jsMsgs = [...rulesJs.matchAll(/return "([^"]+)";/g)].map((m) => m[1]).sort();
  assert.equal(sqlMsgs.length, 4, "bom_child_rule should have four refusals");
  assert.deepEqual(sqlMsgs, jsMsgs, "SQL and browser messages differ");
  assert.ok(/WHEN p_type = 'finished_good'/.test(sql));
  assert.ok(/p_type IN \('part', 'raw_material', 'spare_part', 'sub_assembly'\)/.test(sql));
});

test("0040 adds the reference flag, both CHECKs and both triggers", () => {
  assert.ok(/ADD COLUMN IF NOT EXISTS is_reference BOOLEAN NOT NULL DEFAULT false/.test(sql));
  assert.ok(/CHECK \(NOT is_reference OR fitting_stage IS NULL\)/.test(sql), "a reference child must not carry Hub/Site");
  assert.ok(/CHECK \(type <> 'finished_good' OR make_or_buy = 'purchased'\)/.test(sql));
  assert.ok(/BEFORE INSERT OR UPDATE OF parent_id, is_reference, effective_to ON bom_edges/.test(sql),
    "the link trigger must cover insert, re-parent, re-flag and re-open");
  assert.ok(/BEFORE UPDATE OF type, make_or_buy ON bom_components/.test(sql));
  assert.ok(/IF NEW\.effective_to IS NOT NULL THEN RETURN NEW;/.test(sql), "closing a link must always be allowed");
});

test("In the box may carry Hub/Site (PROP-068)", () => {
  assert.ok(/DROP CONSTRAINT IF EXISTS bom_edges_reference_unstaged;/.test(sql41));
  assert.ok(!/ADD CONSTRAINT bom_edges_reference_unstaged/.test(sql41), "0041 must not put the ban back");
  const stage = api.match(/if \(action === "setEdgeFittingStage"\) \{[\s\S]*?\n  \}\n/)[0];
  assert.ok(!/is_reference/.test(stage), "the stage setter still refuses In-the-box links");
  assert.ok(sql41.includes("REVOKE ALL ON FUNCTION bom_child_rule(text, text, boolean) FROM PUBLIC, anon, authenticated;"));
});

test("0040 refuses to switch on over data that breaks the rule", () => {
  assert.ok(/RAISE EXCEPTION '0040: existing links break the BOM structure rules/.test(sql));
});

test("the new functions are as closed as the tables (RLS is deny-all)", () => {
  for (const fn of ["bom_wrap_in_prepared(uuid, uuid, uuid, boolean, text, uuid)", "bom_child_rule(text, text, boolean)"]) {
    assert.ok(sql.includes(`REVOKE ALL ON FUNCTION ${fn} FROM PUBLIC, anon, authenticated;`), `${fn} is callable by anon`);
    assert.ok(sql.includes(`GRANT EXECUTE ON FUNCTION ${fn} TO service_role;`));
  }
  assert.ok(/WHERE id = p_part AND organization_id = p_org/.test(sql), "the wrap must be scoped to the caller's org");
});

test("addBomEdge no longer carries its own type guard", () => {
  const block = api.match(/if \(action === "addBomEdge"\) \{[\s\S]*?\n  \}\n/);
  assert.ok(block);
  assert.ok(!/Only assemblies can have children/.test(block[0]));
  assert.ok(!/ASSEMBLY_TYPES/.test(block[0]));
  assert.ok(/is_reference: is_reference === true/.test(block[0]));
});

test("is_reference survives every path that copies a link", () => {
  const move = api.match(/if \(action === "moveComponentToParent"\) \{[\s\S]*?\n  \}\n/)[0];
  assert.ok(/fitting_stage: edge\.fitting_stage \?\? null,/.test(move), "a move must keep Hub/Site");
  // The kind of link is kept unless the move itself changes it (onto a part →
  // In the box; out of a box into an assembly → real child).
  assert.ok(/is_reference: typeof as_reference === "boolean" \? as_reference : edge\.is_reference === true/.test(move),
    "a move must keep the In-the-box flag unless told otherwise");
  const copy = api.match(/if \(action === "copyAssembly"\) \{[\s\S]*?\n  \}\n/)[0];
  assert.ok(/is_reference: e\.is_reference === true/.test(copy));
  const mat = api.match(/if \(action === "materialiseConfiguration"\) \{[\s\S]*?\n  \}\n/)[0];
  assert.equal((mat.match(/is_reference: e\.is_reference === true/g) || []).length, 2);
});

test("Order Operations never receives a reference child as a pick line", () => {
  // fitting_stage came with contract v2 (pre-assembly eligibility); the In-the-box filter must stay.
  assert.ok(/resolverTdb\("bom_edges"\)\.select\("parent_id, child_id(, child_group_id, slot_sources, variant_condition)?, quantity(, fitting_stage)?"\)\.is\("effective_to", null\)\.eq\("is_reference", false\)/.test(api));
});

test("the tree reads the flag, and Sourcing is never assumed", () => {
  assert.ok(/"id, parent_id, child_id, (child_group_id, slot_sources, )?quantity, reference_designator, variant_condition, sort_order, fitting_stage, is_reference"/.test(api));
  assert.ok(/"id, part_number, name, type, make_or_buy, category_id, unit_of_measure/.test(api), "getBom nodes need Sourcing and Category for the edit form");
  assert.ok(!/nodeData\?\.make_or_buy \|\| "purchased"/.test(app), "the edit form defaults Sourcing to Purchased again");
  assert.ok(/Choose its Sourcing: purchased, manufactured, assembled or subcontracted\./.test(api), "addComponent accepts a missing Sourcing");
});

test("the pages load the rules before app.js", () => {
  for (const page of ["index.html", "supplier.html"]) {
    const html = read(page);
    const rules = html.indexOf("assets/bom-structure.js");
    const appAt = html.indexOf("assets/app.js");
    assert.ok(rules > 0 && rules < appAt, `${page}: bom-structure.js must load before app.js`);
  }
});

// ---- Create-child safety (fix 2026-10-07) ------------------------------------
// "Create new" under L LED Profile (Part + Assembled) created the part, had the
// link refused, and a second press collided on the same part number — leaving
// an orphan and hiding the real reason behind a duplicate-key error.

test("the add-child dialog asks the rule before it writes anything", () => {
  const submit = app.slice(app.indexOf("function openAddChildModal"), app.indexOf("PROP-036 option 3"));
  const check = submit.indexOf("R.childRule(parentNode.type, parentNode.make_or_buy, isReference)");
  const create = submit.indexOf('API.post(token, "addComponent"');
  assert.ok(check > 0 && create > 0 && check < create, "the rule must be checked before the part is created");
});

test("a part created on a failed press is reused, never created twice", () => {
  assert.ok(/if \(mode === "new" && createdNew\) \{[\s\S]*?batch\[0\]\.childId = createdNew\.id;/.test(app));
  assert.ok(/createdNew = \{ id: r\.id, part_number: r\.part_number/.test(app));
  assert.ok(/part_number_key/.test(app), "a duplicate part number must read as a sentence, not a Postgres error");
});

// ---- PROP-069: two ways to add to a part ------------------------------------

test("+child on a part opens the two-item menu, on the Parts list and in trees", () => {
  const sandbox = { window: {}, document: {} };
  vm.runInNewContext(rulesJs, sandbox);
  const R = sandbox.window.PortalBomRules;
  for (const mob of ["purchased", "assembled", "manufactured", "subcontracted"]) {
    assert.equal(R.takesInTheBox({ type: "part", make_or_buy: mob }), true, `a ${mob} part must get the menu`);
  }
  assert.equal(R.takesInTheBox({ type: "sub_assembly", make_or_buy: "purchased" }), true);
  assert.equal(R.takesInTheBox({ type: "sub_assembly", make_or_buy: "assembled" }), false);
  assert.ok(/R\.takesInTheBox\(comp\)[\s\S]*?R\.openAddMenu\(/.test(app), "Parts-list +child does not open the menu");
  assert.ok(/boughtComplete\s*\? window\.PortalBomRules\.openAddMenu\(/.test(app), "tree-row +child does not open the menu");
});

test("the menu has exactly the two options, and the old dialogs are gone", () => {
  const items = rulesJs.match(/option\("[^"]+", "[^"]+", "([^"]+)"/g) || [];
  assert.deepEqual(items.map((m) => m.match(/"([^"]+)"$/)[1]), ["In the box", "Prepared assembly"]);
  for (const gone of ["openChildIntent", "openCannotHold", "needsTypeOrSourcing", "showFixes"]) {
    assert.ok(!rulesJs.includes(gone) && !app.includes(gone), `${gone} is still referenced`);
  }
});

test("a Prepared assembly can be made from any part, whatever its Sourcing", () => {
  assert.ok(/IF NOT \(part\.type IN \('part', 'raw_material', 'spare_part'\)/.test(sql42));
  assert.ok(!/part\.make_or_buy <> 'purchased'/.test(sql42), "0042 still demands a Purchased part");
  assert.ok(sql42.includes("REVOKE ALL ON FUNCTION bom_wrap_in_prepared(uuid, uuid, uuid, boolean, text, uuid) FROM PUBLIC, anon, authenticated;"));
  assert.ok(/RAISE EXCEPTION '0042: existing links break the simplified rule/.test(sql42));
});

// ---- PROP-070: In the box is visible and filterable --------------------------

test("the list knows how much each part holds In the box", () => {
  const list = api.match(/if \(action === "listComponents"\) \{[\s\S]*?\n  \}\n/)[0];
  assert.ok(/select\("parent_id, is_reference"\)/.test(list));
  assert.ok(/box_count: boxCount\[c\.id\] \|\| 0/.test(list));
});

test("In the box has its own colour in the tree and the list", () => {
  assert.ok(/const BOX = \{ colour: "#8a6d3b"/.test(app), "no dedicated In-the-box colour");
  assert.ok(/edgeRef \? boxBadge\("▢ IN THE BOX"/.test(app), "tree rows lost the box badge");
  assert.ok(/background:\$\{BOX\.tint\}/.test(app), "In-the-box tree rows are not tinted");
  assert.ok(/comp\.box_count \? boxBadge\(`▢ In the box · \$\{comp\.box_count\}`/.test(app), "list rows do not show their box contents");
});

test("an In the box filter chip combines with the category", () => {
  assert.ok(/const boxOnlyByTab = \{/.test(app));
  assert.ok(/if \(boxOnlyByTab\[activeTab\]\) items = items\.filter\(\(c\) => \(c\.box_count \|\| 0\) > 0\);/.test(app));
  // applied after the category filter, not instead of it
  const cat = app.indexOf("items = items.filter((c) => curCategory() === \"none\"");
  const box = app.indexOf("if (boxOnlyByTab[activeTab]) items = items.filter");
  assert.ok(cat > 0 && box > cat);
});

// ---- Move explains itself (kept when PROP-071's label was removed) ----------

test("Move can put a row under any other row in the structure (2026-10-07)", () => {
  const targets = api.match(/if \(action === "listMoveTargets"\) \{[\s\S]*?\n  \}\n/)[0];
  assert.ok(/takes: \{\s*fitted: bomChildRule\(c\.type, c\.make_or_buy, false\) === null,\s*box: bomChildRule\(c\.type, c\.make_or_buy, true\) === null,/.test(targets),
    "targets must say which kinds of child they take");
  assert.ok(/\(c\.takes\.fitted \|\| c\.takes\.box\)/.test(targets), "parts are still filtered out of Move");
  const modal = app.slice(app.indexOf("function openMoveModal"), app.indexOf("// --- Resizable dialogs"));
  assert.ok(/if \(!isRef && t\.box\) return !!wbsOf\(c\.id\);/.test(modal), "a part is offered only where it sits in this structure");
  assert.ok(/window\.PortalBomRules\.openTwoWays\(\{[\s\S]*?onInTheBox: \(\) => move\(target\.id, true\)/.test(modal), "onto a part, In the box is not offered");
  assert.ok(/onCreated: \(w\) => move\(w\.id, false\)/.test(modal), "onto a part, the Prepared assembly is not built in place");
  assert.ok(/tree\.parentOf\[target\.id\]/.test(modal), "the wrapper is not built where the part sits");
  assert.ok(/Moving onto a part asks: In the box, or a Prepared assembly built where it sits\./.test(app));
  assert.ok(/fromPos: posNum, edgeRef, parentOf \}/.test(app));
});

test("+child and Move share one two-way menu", () => {
  assert.ok(/function openTwoWays\(/.test(rulesJs));
  assert.ok(/function openAddMenu\([\s\S]*?openTwoWays\(\{/.test(rulesJs), "+child no longer uses the shared menu");
  assert.ok(/const done = \(w\) => \(onCreated \? onCreated\(w\) : onAddTo && onAddTo\(w, \{ reference: false \}\)\);/.test(rulesJs));
});
test("the 'part being prepared' mark is gone everywhere (decided 2026-10-07)", () => {
  // Fitted (nothing / Hub / Site) already says where value is added.
  const sql44 = read("supabase/migrations/0044_drop_prepared_part.sql");
  assert.ok(/ALTER TABLE bom_edges DROP COLUMN IF EXISTS is_prepared_part;/.test(sql44));
  assert.ok(sql44.indexOf("CREATE OR REPLACE FUNCTION bom_wrap_in_prepared") < sql44.indexOf("DROP COLUMN"),
    "the wrap function must stop using the column before it is dropped");
  assert.ok(sql44.includes("REVOKE ALL ON FUNCTION bom_wrap_in_prepared(uuid, uuid, uuid, boolean, text, uuid) FROM PUBLIC, anon, authenticated;"));
  for (const [name, src] of [["portal-api", api], ["app.js", app]]) {
    assert.ok(!src.includes("is_prepared_part"), `${name} still reads the dropped column`);
  }
  assert.ok(!app.includes("BEING PREPARED"));
});

test("Move never offers the row's own assembly as 'Use …' (a silent no-op)", () => {
  // 2026-10-07: moving the hinge onto the door offered "Use Prepared S Middle
  // Door …" — the assembly the hinge was already in — and nothing happened.
  assert.ok(/exclude: currentParent \? \[currentParent\.id\] : \[\]/.test(app));
  assert.ok(/&& !exclude\.includes\(p\.id\)/.test(rulesJs), "openWrap ignores exclude");
  assert.ok(/are already together in \$\{currentParent\.name\}/.test(app), "no explanation when they already share an assembly");
});
