// The part card's reads in one call (getComponentSummary, card review phase 4,
// 2026-12-07): portal-api runs the card's actions through its own handler and
// answers each by name; the card falls back to separate calls on an older API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeDb, loadPortalApi, canRunTs } from "./helpers/portal-api-sim.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const ORG = "11111111-1111-4111-8111-111111111111";

test("getComponentSummary answers every card read by name, and a failed read does not fail the rest", { skip: !canRunTs && "this node cannot import .ts files" }, async () => {
  const { db, T } = makeDb();
  T("bom_components").push({ id: "c1", organization_id: ORG, part_number: "RR-1", name: "Side Panel Left", type: "part" });
  const call = await loadPortalApi(db, { role: "rushroom", uid: "u1", email: "mq@rushroom.se", org: ORG });
  const r = await call("getComponentSummary", { component_id: "c1" });
  assert.equal(r.status, 200, r.error);
  assert.equal(r.component_id, "c1");
  const names = ["getComponentHistory", "getComponentDocuments", "getComponentMaterials", "getComponentChangelog", "listParentsOf",
    "listComponentImages", "getComponentMetadata", "listComponentVariants", "listDrawings", "listCustomSpecFields", "getComponentCad", "listPartTypes"];
  assert.deepEqual(Object.keys(r.reads).sort(), [...names].sort());
  for (const n of names) assert.ok(r.reads[n] && typeof r.reads[n] === "object", `${n} answered`);
  assert.equal((await call("getComponentSummary", {})).status, 400, "component_id is required");
});

test("the summary runs the reads through the handler itself, so every gate still applies", () => {
  const api = read("supabase/functions/portal-api/index.ts");
  assert.match(api, /const handleRequest = async \(req: Request\): Promise<Response> => \{/);
  assert.match(api, /Deno\.serve\(handleRequest\);/);
  const start = api.indexOf('if (action === "getComponentSummary")');
  const block = api.slice(start, api.indexOf("// --- Stage 4: plan entitlements", start));
  assert.match(block, /await handleRequest\(new Request\(/);
  assert.match(block, /role === "rushroom" \? \{ getComponentCad:/, "CAD and part types only for Rushroom");
  assert.ok(api.indexOf('if (action === "getComponentSummary")') > api.indexOf("const SUPPLIER_ACTIONS"), "after the supplier gate");
  assert.doesNotMatch(api.slice(api.indexOf("const SUPPLIER_ACTIONS"), api.indexOf("const SUPPLIER_WRITES")), /getComponentSummary/, "suppliers do not get it");
});

test("the card opens with one call and falls back on an older portal-api", () => {
  const app = read("assets/app.js");
  const body = app.slice(app.indexOf("async function loadComponentReads("), app.indexOf("async function openComponentDetail("));
  assert.match(body, /API\.post\(token, "getComponentSummary", \{ component_id: componentId \}\)/);
  assert.match(body, /\/Unknown action\/i\.test/);
  const open = app.slice(app.indexOf("async function openComponentDetail("), app.indexOf("async function openComponentDetail(") + 4000);
  assert.match(open, /await loadComponentReads\(token, componentId, role\)/);
  assert.doesNotMatch(open, /API\.post\(token, "getComponentHistory"/, "the separate calls are gone from the card");
});
