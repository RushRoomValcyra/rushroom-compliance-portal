// Variants at scale (0088, Matte 2026-12-07): product families, the family
// grid and the gaps list. Static: the migration's guards, the paged actions
// and the page. Checked against a copy of live data and an 18,000-article
// copy before the PR (docs/PLANNER_MAPPINGS.md "Variants at scale").
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const sql = read("supabase/migrations/0088_product_families_at_scale.sql");
const api = read("supabase/functions/portal-api/index.ts");
const handler = read("supabase/functions/portal-api/handlers/variant-families.ts");
const app = read("assets/app.js");
const tenant = read("supabase/functions/_shared/tenant.ts");

test("the two new tables carry the organisation, deny-all RLS and are tenant tables", () => {
  for (const t of ["product_family_groups", "product_family_offers"]) {
    assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS ${t} \\([\\s\\S]*?organization_id\\s+uuid NOT NULL REFERENCES organizations`, "i"), `${t} lacks organization_id`);
    assert.match(sql, new RegExp(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`), `${t} has no RLS`);
    assert.match(tenant, new RegExp(`"${t}"`), `${t} is not in TENANT_TABLES`);
  }
});

test("every read function is closed to the browser roles and caps its page", () => {
  for (const fn of ["variant_article_facts", "variant_family_list", "variant_family_grid", "variant_gap_list"]) {
    assert.match(sql, new RegExp(`REVOKE ALL ON FUNCTION ${fn}\\([^)]*\\) FROM PUBLIC, anon, authenticated`), `${fn} is not revoked`);
  }
  assert.match(sql, /LIMIT least\(greatest\(p_limit, 1\), 200\)/);
  assert.match(sql, /LIMIT least\(greatest\(p_limit, 1\), 500\)/);
});

test("codes are never renamed, and the Dynamic BOM node type is retired only when nothing uses it", () => {
  assert.match(sql, /CREATE TRIGGER trg_product_families_code BEFORE UPDATE OF code ON product_families/);
  assert.match(sql, /CREATE TRIGGER trg_variant_groups_code BEFORE UPDATE OF code ON component_variant_groups/);
  assert.match(sql, /type = 'product_family'[\s\S]{0,200}RAISE EXCEPTION/);
  assert.doesNotMatch(api, /const COMPONENT_TYPES = \[[^\]]*product_family/);
  assert.doesNotMatch(app, /label: "Dynamic BOMs"/);
  assert.doesNotMatch(app, /\["product_family", "Dynamic BOMs"\]/);
});

test("portal-api serves the four actions, Rushroom only, one database function each for the pages", () => {
  assert.match(api, /if \(VARIANT_FAMILY_ACTIONS\.has\(action\)\) \{\s*return await handleVariantFamilyAction\(/);
  assert.match(handler, /if \(ctx\.role !== "rushroom"\) return json\(\{ error: "Rushroom only" \}, 403\);/);
  // getProductFamilyGrid reads through familyGrid(), shared with listFamilyActions (2026-12-08).
  assert.match(handler, /action === "getProductFamilyGrid"[\s\S]{0,300}familyGrid\(ctx\.tdb, org, body\.family_id\)/);
  assert.match(handler, /async function familyGrid\([\s\S]{0,200}rpc\("variant_family_grid"/);
  for (const [action, fn] of [["listProductFamilyPage", "variant_family_list"], ["listVariantGaps", "variant_gap_list"]]) {
    assert.match(handler, new RegExp(`action === "${action}"[\\s\\S]{0,400}rpc\\("${fn}"`), `${action} does not call ${fn}`);
  }
  // Needed now runs the resolver over the keys a base mapping covers, like listVariantModel.
  assert.match(handler, /covers\(k\.source_type, k\.source_key\)\?\.match === "base"/);
  assert.match(handler, /missingVariants\(tdb, keys, \{ all: true \}\)/);
  // A new family gets a code it can never change.
  assert.match(api, /\.insert\(\{ name: name\.trim\(\), code, description/);
});

test("the page: Product families first, paged lists, the resolver check after the page", () => {
  // Redesign (Matte 2026-12-07): a breadcrumb, no sub-tab row; the other pages sit under More.
  const view = app.slice(app.indexOf("async function variantsView("), app.indexOf("function varMenu("));
  assert.doesNotMatch(view, /subTabs\(/);
  assert.match(view, /class: "var-crumbs", "aria-label": "Breadcrumb"/);
  assert.match(view, /\{ id: "gaps", label: "Articles that need work", build: \(\) => variantGapsTab\(token\) \}/);
  assert.match(view, /\{ id: "families", label: "Variant groups", build: familiesTab \}/);
  assert.match(view, /\{ id: "attributes", label: "Attributes", build: attributesTab \}/);
  assert.match(view, /wrap\.replaceChildren\(productFamiliesTab\(token, nav, needs\)\)/);
  assert.doesNotMatch(app, /label: "Coverage"/);
  for (const a of ["listProductFamilyPage", "getProductFamilyGrid", "listVariantGaps", "listVariantNeeds", "createProductFamily"]) assert.match(app, new RegExp(`"${a}"`));
  // The whole-register model is only asked for by the two pages that use it.
  assert.match(app, /\(modelP \|\|= API\.post\(token, "listVariantModel", \{\}\)\)/);
  // The list and the grid draw first and fill the resolver's numbers when it answers.
  const fams = app.slice(app.indexOf("function productFamiliesTab("), app.indexOf("function productFamilyGrid("));
  assert.ok(fams.indexOf('"listProductFamilyPage"') < fams.indexOf("await needs()"));
  assert.match(fams, /const LIMIT = 25;/);
  assert.match(fams, /work: \{ gaps_only: true \}, active: \{ status: "active" \}, draft: \{ status: "draft" \}, all: \{\}/);
  const grid = app.slice(app.indexOf("function productFamilyGrid("), app.indexOf("function variantGapsTab("));
  assert.ok(grid.indexOf('"getProductFamilyGrid"') < grid.indexOf("needs(), new Promise"));
  assert.match(grid, /const LIMIT = 200;/);
  // Plain words in the cells, no RR number, no per-column action, no × on a choice.
  assert.match(grid, /ready: "Ready", supplier: "Needs OEM no\.", cost: "Needs cost", missing: "Not created"/);
  assert.doesNotMatch(grid, /var-col-act|var-chip-act|"×"/);
  // One primary action, for admins: Add a colour. Phase out and Retire sit in the choice's menu.
  assert.match(grid, /admin \? actionBtn\("Add a colour", null, \{ primary: true/);
  assert.match(grid, /label: `Phase out \$\{o\.label\}`/);
  assert.match(grid, /label: `Retire \$\{o\.label\}`, danger: true/);
});

test("0091: an OEM number or a supplier part number counts as ready (Matte 2026-12-08)", () => {
  const sql = readFileSync(join(root, "supabase/migrations/0091_oem_counts_ready.sql"), "utf8");
  assert.doesNotMatch(sql, /\b(DELETE|DROP|TRUNCATE|UPDATE|INSERT)\b/i);
  for (const fn of ["variant_article_facts", "variant_family_list"]) {
    assert.match(sql, new RegExp(`CREATE OR REPLACE FUNCTION ${fn}\\(`));
  }
  assert.equal((sql.match(/manufacturer_part_number/g) || []).length >= 2, true);
});
