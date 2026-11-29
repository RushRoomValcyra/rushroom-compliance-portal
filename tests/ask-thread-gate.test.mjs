// Template scope offered only where it can execute (docs/ASK_THREAD.md §4.1 rule 6):
// one gate, templateScopeGate in _shared/render-job-core.mjs, for Promote,
// getDrawingSpec and every Send naming Template.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as Sim from "./helpers/ask-thread-sim.mjs";

const R = await import(new URL("../supabase/functions/_shared/render-job-core.mjs", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("templateScopeGate: none, per-part, a type by level / portal_owned / base_version_id, the Base, a template that may be promoted", () => {
  const tpl = { name: "shelf_tpl", kind: "template", base_version_id: null };
  assert.deepEqual(R.templateScopeGate({ version: null }), { open: false, code: "none", reason: "The drawing has no governed spec yet; render an issue from a registered template first" });
  assert.deepEqual(R.templateScopeGate(), R.templateScopeGate({ version: null }));
  const pp = R.templateScopeGate({ version: { name: "side_panel_left", kind: "per_part" }, catalogue: { level: "legacy" } });
  assert.deepEqual(pp, { open: false, code: "per_part", reason: "side_panel_left is a per-part spec, not a template; migrate the drawing to flat_panel first" });
  for (const [version, catalogue] of [[tpl, { level: "type" }], [tpl, { level: "legacy", portal_owned: true }], [{ ...tpl, base_version_id: "vb" }, null]]) {
    assert.deepEqual(R.templateScopeGate({ version, catalogue }), { open: false, code: "type", reason: R.TYPE_CLOSED_REASON });
  }
  assert.deepEqual(R.templateScopeGate({ version: { ...tpl, name: "flat_panel" }, catalogue: { level: "base" } }), { open: false, code: "base", reason: R.BASE_CLOSED_REASON });
  assert.deepEqual(R.templateScopeGate({ version: { ...tpl, name: "flat_panel" }, catalogue: null }), { open: false, code: "base", reason: R.BASE_CLOSED_REASON }, "no catalogue row: the name decides");
  assert.deepEqual(R.templateScopeGate({ version: { ...tpl, name: "flat_panel" }, catalogue: { level: "legacy" } }), { open: true, code: null, reason: null }, "a catalogue row that says otherwise wins over the name");
  assert.deepEqual(R.templateScopeGate({ version: tpl, catalogue: { level: "legacy", portal_owned: false } }), { open: true, code: null, reason: null });
});

test("BASE_SPEC_NAME in render-job-core equals portal-api's own literal", () => {
  const api = read("supabase/functions/portal-api/index.ts");
  const m = api.match(/const BASE_SPEC_NAME = "([^"]+)";/);
  assert.ok(m, "portal-api declares BASE_SPEC_NAME");
  assert.equal(R.BASE_SPEC_NAME, m[1]);
});

test("portal-ai's handler calls the gate and has no copy of it", () => {
  const src = read("supabase/functions/portal-ai/handlers/drawing-spec.ts");
  assert.match(src, /import \{ templateScopeGate \} from "\.\.\/\.\.\/_shared\/render-job-core\.mjs";/);
  assert.match(src, /templateScopeGate\(\{ version: \{ name: version\.name, kind: version\.kind, base_version_id: version\.base_version_id \?\? null \}, catalogue: cat \?\? null \}\)/);
  assert.doesNotMatch(src, /BASE_CLOSED_REASON|TYPE_CLOSED_REASON|=== "flat_panel"/, "no second copy of the test");
  assert.doesNotMatch(src, /before promoting/, "the per-part sentence is portal-api's");
});

// ---- the handler's side on fixtures (the portal-api side is ask-thread-api.test.mjs) ----
const skip = Sim.canRunTs ? false : "this node cannot import .ts (type stripping)";
let H = null;
const ctxOf = (db) => ({ role: "rushroom", tdb: Sim.tdbOf(db, Sim.ORG), db, apiKey: "k", model: "claude-opus-4-8", docBucket: "documents",
  meterAi: async () => {}, session: { uid: "u1" }, waitUntil: () => {} });
const send = async (ctx, ids, body) => {
  const res = await H.proposeDrawingSpecOps({ drawing_id: ids.drawing, prompt: "general to f", scope: "template", threaded: true, selection: { sheet: 2, entities: [] }, ...body }, ctx);
  return { status: res.status, body: await res.json() };
};

test("a Send naming Template on the Base is 400 with Promote's sentence and stores no turn", { skip }, async () => {
  H = H || await Sim.loadAskHandlers();
  const { db, files, tables } = Sim.makeDb();
  const ids = await Sim.seedDrawing(db, files, { spec: "base" });
  const m = Sim.installModel([{}]);
  try {
    const r = await send(ctxOf(db), ids, {});
    assert.equal(r.status, 400); assert.equal(r.body.error, R.BASE_CLOSED_REASON);
    assert.equal((tables.get("drawing_spec_turns") || []).length, 0); assert.equal(m.calls, 0);
    // a part type's rule set, by the version's base_version_id
    tables.get("drawing_spec_versions")[0].base_version_id = ids.base;
    tables.get("drawing_render_specs")[0].level = "legacy";
    const t = await send(ctxOf(db), ids, {});
    assert.equal(t.status, 400); assert.equal(t.body.error, R.TYPE_CLOSED_REASON);
    // a per-part spec: the per-part sentence (also for the page of v479)
    const v = tables.get("drawing_spec_versions")[0];
    Object.assign(v, { kind: "per_part", base_version_id: null, name: "side_panel_left" });
    const p = await send(ctxOf(db), ids, { threaded: undefined });
    assert.equal(p.status, 400); assert.equal(p.body.error, "side_panel_left is a per-part spec, not a template; migrate the drawing to flat_panel first");
    assert.equal(m.calls, 0);
  } finally { m.restore(); }
});

test("the gate is taken on the head's version when the pinned one differs", { skip }, async () => {
  H = H || await Sim.loadAskHandlers();
  const { db, files } = Sim.makeDb();
  const ids = await Sim.seedDrawing(db, files, { spec: "base" });            // pinned: the Base (closed)
  const open = { id: "v0000000-0000-4000-8000-0000000000f1", organization_id: Sim.ORG, name: "shelf_tpl", version: 1, kind: "template", body: {}, base_version_id: null };
  await db.from("drawing_spec_versions").insert(open);
  await db.from("drawing_render_specs").insert({ organization_id: Sim.ORG, name: "shelf_tpl", level: "legacy", portal_owned: false, current_version_id: open.id });
  // the live head is a step rebased onto the open template
  await db.from("drawing_spec_patches").insert({ id: "p0000000-0000-4000-8000-000000000001", organization_id: Sim.ORG, drawing_id: ids.drawing, seq: 1, status: "proposed", spec_version_id: open.id, patch: {}, operations: [], origin: "carry", created_at: "2026-11-25T10:00:00Z", turn_id: null });
  const m = Sim.installModel([{ answer: { reply: "General tolerance to f.", summary: "General ISO 2768-f", operations: [Sim.modelOp("set_tolerance", { kind: "general", tol: "ISO 2768-f" })], refusals: [], questions: [] } }]);
  try {
    const r = await send(ctxOf(db), ids, {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.proposal.operations[0].promotable, true);
    // and the other way round: the head on the Base, the pin on the open template
    const { db: db2, files: f2, tables: t2 } = Sim.makeDb();
    const ids2 = await Sim.seedDrawing(db2, f2, { spec: "tpl" });
    await db2.from("drawing_spec_versions").insert({ ...open, id: "v0000000-0000-4000-8000-0000000000f2", name: "flat_panel", kind: "template" });
    await db2.from("drawing_render_specs").insert({ organization_id: Sim.ORG, name: "flat_panel", level: "base", portal_owned: false, current_version_id: "v0000000-0000-4000-8000-0000000000f2" });
    await db2.from("drawing_spec_patches").insert({ id: "p0000000-0000-4000-8000-000000000002", organization_id: Sim.ORG, drawing_id: ids2.drawing, seq: 1, status: "proposed", spec_version_id: "v0000000-0000-4000-8000-0000000000f2", patch: {}, operations: [], origin: "carry", created_at: "2026-11-25T10:00:00Z", turn_id: null });
    const c = await send(ctxOf(db2), ids2, {});
    assert.equal(c.status, 400); assert.equal(c.body.error, R.BASE_CLOSED_REASON, "pinned on an open template, the head on the Base: closed");
    assert.equal((t2.get("drawing_spec_turns") || []).length, 0);
  } finally { m.restore(); }
});
