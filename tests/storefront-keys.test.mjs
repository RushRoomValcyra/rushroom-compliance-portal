// Full storefront key check — static, no credentials.
//
// The BOM mapping check used to cover only keys saved from pasted carts, so a key the
// storefront can emit but no cart had shown yet was never reported. It now also checks
// the storefront's published list (valcyra-site /se/artikelnycklar.json).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const api = readFileSync(join(root, "supabase/functions/portal-api/index.ts"), "utf8");
const app = readFileSync(join(root, "assets/app.js"), "utf8");
const suggest = readFileSync(join(root, "supabase/functions/portal-ai/handlers/planner-mapping-suggest.ts"), "utf8");

function gapCheck() {
  const m = api.match(/if \(action === "checkPlannerBomGaps"\) \{[\s\S]*?\n  \}\n/);
  assert.ok(m, "checkPlannerBomGaps not found");
  return m[0];
}

test("the gap check fetches the storefront's key list alongside the catalog", () => {
  const g = gapCheck();
  assert.ok(g.includes("fetchStorefrontKeys()"), "the storefront list is not fetched");
  assert.ok(/in_storefront/.test(g) && /in_catalog/.test(g), "gaps do not say where a key came from");
  assert.ok(/not_emitted/.test(g), "saved keys the storefront no longer emits are not reported");
});

test("an unreachable storefront list never fails the check", () => {
  const m = api.match(/async function fetchStorefrontKeys[\s\S]*?\n\}\n/);
  assert.ok(m, "fetchStorefrontKeys not found");
  assert.ok(/AbortSignal\.timeout\(/.test(m[0]), "the fetch has no timeout");
  assert.ok(/catch \(ex\)[\s\S]*ok: false/.test(m[0]), "a failed fetch is not caught");
  assert.ok(/plannerKeyValid\(source_key\)/.test(m[0]), "keys from the storefront are not validated");
});

test("the modal says which lists it checked, and warns when the storefront list is missing", () => {
  assert.ok(/Couldn't fetch the storefront's key list/.test(app));
  assert.ok(/"not in a cart yet"/.test(app), "keys no cart has shown are not marked");
});

test("storefront-only gaps get AI suggestions too", () => {
  assert.ok(/suggestPlannerMappings", \{ keys: grouped\.no_mapping/.test(app));
  assert.ok(/Array\.isArray\(body\?\.keys\)/.test(suggest));
});

test("Create anyway past a name collision runs the whole create path, mapping included", () => {
  // It used to create the component and stop: never mapped, dialog stuck on "Creating component…".
  const m = app.match(/async function doCreate\(withMapping, forceCreate = false\)[\s\S]*?\n      \}\n/);
  assert.ok(m, "doCreate(withMapping, forceCreate) not found");
  assert.ok(/force_create: true/.test(m[0]), "force_create is not sent from the main path");
  assert.ok(/doCreate\(withMapping, true\)/.test(m[0]), "Create anyway does not re-run doCreate");
  assert.equal((m[0].match(/"addComponent"/g) || []).length, 1, "a second addComponent call bypasses the mapping step");
});
