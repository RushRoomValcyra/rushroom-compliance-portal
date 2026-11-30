// The check line a sheet's QR opens (STEP3 contract §4, §8.3): checkDrawingIssue answers an issue's status and
// its hashes, never a file. Rushroom: any drawing of its organisation. A supplier: within its scope only, and for
// a draft or superseded issue its status and the current released issue only. Anything else is "Not found".
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeDb, loadPortalApi, canRunTs } from "./helpers/portal-api-sim.mjs";

const ORG = "11111111-1111-4111-8111-111111111111";
const D1 = "00000000-0000-4000-8000-0000000000d1";
const D2 = "00000000-0000-4000-8000-0000000000d2";
const skip = !canRunTs && "this node cannot import .ts files";
const RUSHROOM = { role: "rushroom", uid: "u1", email: "mq@rushroom.se", org: ORG };
const SUPPLIER = { role: "supplier", uid: "s-user", sid: "S1", email: "sp@postep.pl", org: ORG };

async function setup() {
  const f = makeDb();
  const org = (r) => ({ organization_id: ORG, ...r });
  f.T("users").push({ id: "u1", email: "mq@rushroom.se" }, { id: "s-user", email: "sp@postep.pl", status: "approved", supplier_id: "S1" });
  f.T("suppliers").push(org({ id: "S1", status: "active", name: "Postęp" }));
  f.T("supplier_components").push(org({ supplier_id: "S1", component_id: "c1", drawings: true, cad: true }));
  f.T("drawings").push(org({ id: D1, drawing_number: "RR-D-12", title: "Side Panel Left", owner_component_id: "c1", current_revision_id: "rG", is_supplier_visible: true, drawing_type: "engineering" }));
  f.T("drawings").push(org({ id: D2, drawing_number: "RR-D-99", title: "Not theirs", owner_component_id: "c9", current_revision_id: "x1", is_supplier_visible: true, drawing_type: "engineering" }));
  f.T("drawing_revisions").push(org({ id: "rE", drawing_id: D1, revision: "E", status: "superseded", released_at: "2026-11-01T10:00:00Z", dimension_list_sha256: "9".repeat(64), pdf_sha256: "8".repeat(64) }));
  f.T("drawing_revisions").push(org({ id: "rF", drawing_id: D1, revision: "F", status: "released", released_at: "2026-11-30T10:00:00Z", dimension_list_sha256: "1a2b3c4d" + "0".repeat(56), pdf_sha256: "3F9A0C1E" + "0".repeat(56) }));
  f.T("drawing_revisions").push(org({ id: "rG", drawing_id: D1, revision: "G", status: "draft", released_at: null }));
  f.T("drawing_revisions").push(org({ id: "x1", drawing_id: D2, revision: "A", status: "released", released_at: "2026-11-30T10:00:00Z" }));
  const call = await loadPortalApi(f.db, RUSHROOM);
  return { ...f, call, as: (s) => { globalThis.__portalSession = s; } };
}

test("Rushroom: the contract's line, the hashes, the current issue", { skip }, async () => {
  const c = await setup();
  c.as(RUSHROOM);
  const r = await c.call("checkDrawingIssue", { drawing_id: D1, issue: "f" });
  assert.equal(r.status, 200, r.error);
  assert.equal(r.line, "RR-D-12 · Issue F · Released 2026-11-30 · current issue G · dl 1a2b3c4d · PDF 3f9a0c1e");
  assert.equal(r.revision_id, "rF");
  assert.equal(r.pdf_sha256, "3f9a0c1e" + "0".repeat(56), "in full, for the hover");
  assert.equal(r.current_issue, "G");
  const draft = await c.call("checkDrawingIssue", { drawing_id: D1, issue: "G" });
  assert.equal(draft.line, "RR-D-12 · Issue G · Draft");
});

test("Not found: an unknown issue, a drawing id that is not a UUID, another organisation's drawing", { skip }, async () => {
  const c = await setup();
  c.as(RUSHROOM);
  for (const body of [{ drawing_id: D1, issue: "Z" }, { drawing_id: "d1", issue: "F" }, { drawing_id: D1 }, {}]) {
    const r = await c.call("checkDrawingIssue", body);
    assert.deepEqual([r.status, r.error], [404, "Not found"], JSON.stringify(body));
  }
  c.as({ ...RUSHROOM, org: "22222222-2222-4222-8222-222222222222" });
  const other = await c.call("checkDrawingIssue", { drawing_id: D1, issue: "F" });
  assert.deepEqual([other.status, other.error], [404, "Not found"]);
});

test("a supplier: its scope only; a draft or superseded issue answers its status and the current released issue only", { skip }, async () => {
  const c = await setup();
  c.as(SUPPLIER);
  const rel = await c.call("checkDrawingIssue", { drawing_id: D1, issue: "F" });
  assert.equal(rel.status, 200, rel.error);
  assert.equal(rel.line, "RR-D-12 · Issue F · Released 2026-11-30 · dl 1a2b3c4d · PDF 3f9a0c1e", "the released issue is the supplier's current one");
  const sup = await c.call("checkDrawingIssue", { drawing_id: D1, issue: "E" });
  assert.equal(sup.status, 200, sup.error);
  assert.deepEqual({ ...sup, status: undefined }, { issue: "E", status: undefined, current_issue: "F" });
  const draft = await c.call("checkDrawingIssue", { drawing_id: D1, issue: "G" });
  // (the sim's answer carries the HTTP status under `status`, so the issue's own status word is read statically below)
  assert.deepEqual({ issue: draft.issue, http: draft.status, current_issue: draft.current_issue }, { issue: "G", http: 200, current_issue: "F" });
  assert.deepEqual(Object.keys(draft).sort(), ["current_issue", "issue", "status"], "nothing else: no number, no title, no hashes");
  assert.equal(draft.line, undefined, "no hashes, no line for a draft");
  const notTheirs = await c.call("checkDrawingIssue", { drawing_id: D2, issue: "A" });
  assert.deepEqual([notTheirs.status, notTheirs.error], [404, "Not found"]);
  c.T("drawings").find((d) => d.id === D1).is_supplier_visible = false;
  const hidden = await c.call("checkDrawingIssue", { drawing_id: D1, issue: "F" });
  assert.deepEqual([hidden.status, hidden.error], [404, "Not found"]);
});

test("the pages: the pair kept across sign-in, one line, Rushroom opens the drawing, a supplier forwarded with the pair", () => {
  const app = readFileSync(new URL("../assets/app.js", import.meta.url), "utf8");
  const sup = readFileSync(new URL("../assets/supplier.js", import.meta.url), "utf8");
  assert.match(app, /const CHECK_KEY = "rushroom_check_issue";/);
  assert.match(app, /sessionStorage\.setItem\(CHECK_KEY, JSON\.stringify\(\{ d: d\.slice\(0, 64\), i: i\.slice\(0, 10\) \}\)\);/);
  assert.match(app, /\n  takeCheckParams\(\);\n/, "read on load, before sign-in");
  assert.match(app, /API\.post\(API\.getToken\(role\), "checkDrawingIssue", \{ drawing_id: c\.d, issue: c\.i \}\)/);
  assert.match(app, /if \(s\.role === "supplier"\) \{ window\.location\.replace\(`\.\/supplier\.html\$\{checkQuery\(\)\}`\); return; \}/);
  assert.match(app, /if \(\(s\.role \|\| "rushroom"\) === "rushroom"\) openCheck\("rushroom"\)/);
  assert.match(app, /await openDrawingSurface\(r\.res\.drawing_id, role, \{ mount, revisionId: r\.res\.revision_id \|\| null \}\);/);
  assert.match(app, /runCheck, checkLineEl,/, "supplier.js reads them through window.Portal");
  assert.match(sup, /const r = await P\.runCheck\(ROLE\);/);
  assert.match(sup, /if \(!preview && P\.runCheck\)/, "an admin's preview never consumes the pair");
  const api = readFileSync(new URL("../supabase/functions/portal-api/index.ts", import.meta.url), "utf8");
  const supplier = api.match(/const SUPPLIER_ACTIONS = new Set\(\[([\s\S]*?)\]\);/)[1];
  assert.ok(supplier.includes('"checkDrawingIssue"'), "a supplier session reaches checkDrawingIssue");
  assert.match(api, /if \(role === "supplier" && r\.status !== "released"\) \{\n\s*return json\(\{ issue: r\.revision, status: r\.status, current_issue \}\);/);
  assert.doesNotMatch(api.slice(api.indexOf('action === "checkDrawingIssue"'), api.indexOf('action === "createDrawing"')), /createSignedUrl|storage_path/, "never a file");
});
