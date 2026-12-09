// Storefront geometry (Matte 2026-12-08): released CAD → the storefront's meshes, checked and
// approved before anything moves. docs/STOREFRONT_GEOMETRY.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  compareExtents, proposeNodes, geometryActions, decisionError, linkError, latestReleased, sandboxReady,
  nodeKey, swapWarnings, WORKER_AWAY_MINUTES,
} from "../supabase/functions/_shared/storefront-geometry-core.mjs";
import { compareRevision } from "../supabase/functions/_shared/status-core.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const NOW = Date.parse("2026-12-08T19:00:00Z");
const recent = "2026-12-08T18:50:00Z";

// Copies of the live storefront 800 module (measured 2026-12-08) and the Gateway's L shelf.
const N = (node_name, extents_mm, extra = {}) => ({ module_file: "Wardrobe_800mm", node_name, extents_mm, glb_sha256: "s1", measured_at: recent, primitives: 1, materials: ["CCL Laminated Panel"], animated: false, ...extra });
const nodes = [
  N("Shelf_1", [764, 18, 512]), N("Shelf_2", [764, 18, 512]), N("Shelf_5", [764, 18, 578]),
  N("Left_door 389mm", [389, 2269, 18], { animated: true }),
  N("Side_left", [18, 2314, 580], { primitives: 2, materials: ["CCL Laminated Panel", "Drill_holes"] }),
];
const part = (component_id, name, rev = "r1", extra = {}) => ({ component_id, name, part_number: null, cad_model_revision_id: rev, revision: "B", step_file_id: "f-" + rev, ...extra });
const done = (rev, extents_mm, extra = {}) => ({ id: "x-" + rev, cad_model_revision_id: rev, status: "done", extents_mm, claimed_at: recent, finished_at: recent, ...extra });

test("sizes are compared sorted: a panel lying down is the same panel", () => {
  assert.equal(compareExtents([764, 512, 18], [764, 18, 512]).verdict, "match");
  assert.equal(compareExtents([764, 512.4, 18], [764, 18, 512]).verdict, "match");
  const c = compareExtents([764, 512, 18], [764, 18, 578]);
  assert.equal(c.verdict, "differs");
  assert.deepEqual(c.deltas, [0, -66, 0]);
  assert.equal(c.max_delta_mm, 66);
  assert.equal(c.large, true);
  assert.equal(compareExtents([764, 515, 18], [764, 18, 512]).large, false);
  assert.equal(compareExtents(null, [1, 2, 3]).verdict, null);
  assert.equal(compareExtents([1, 2], [1, 2, 3]).verdict, null);
});

test("proposals: meshes of the same size, linked ones left out", () => {
  const p = proposeNodes([764, 512, 18], nodes);
  assert.deepEqual(p.map((x) => x.node_name), ["Shelf_1", "Shelf_2"]);
  const taken = new Set([nodeKey("Wardrobe_800mm", "Shelf_1")]);
  assert.deepEqual(proposeNodes([764, 512, 18], nodes, taken).map((x) => x.node_name), ["Shelf_2"]);
});

test("action list: unlinked part with proposals, a match is silent, a difference waits for a person", () => {
  const parts = [part("shelf", "L Shelf - White", "r1"), part("fixed", "L Fixed Shelf - White", "r2")];
  const exports = [done("r1", [764, 512, 18]), done("r2", [764, 512, 18])];
  // nothing linked: both are unlinked, with the two 512 shelves proposed
  let r = geometryActions({ parts, exports, nodes, now: NOW });
  assert.deepEqual(r.items.map((i) => i.kind), ["unlinked", "unlinked"]);
  assert.equal(r.items[0].proposals.length, 2);
  // shelf → Shelf_1 (same size), fixed shelf → Shelf_5 (578 deep on the storefront)
  const links = [
    { id: "l1", component_id: "shelf", module_file: "Wardrobe_800mm", node_name: "Shelf_1", is_active: true },
    { id: "l2", component_id: "fixed", module_file: "Wardrobe_800mm", node_name: "Shelf_5", is_active: true },
  ];
  r = geometryActions({ parts, exports, nodes, links, now: NOW });
  assert.equal(r.items.length, 1);
  const d = r.items[0];
  assert.equal(d.kind, "differs");
  assert.equal(d.node_name, "Shelf_5");
  assert.equal(d.max_delta_mm, 66);
  assert.equal(d.node_glb_sha256, "s1");
});

test("a decision counts only for the storefront file it was made on", () => {
  const parts = [part("fixed", "L Fixed Shelf - White", "r2")];
  const exports = [done("r2", [764, 512, 18])];
  const links = [{ id: "l2", component_id: "fixed", module_file: "Wardrobe_800mm", node_name: "Shelf_5", is_active: true }];
  const base = { parts, exports, nodes, links, now: NOW };
  const rejected = [{ id: "d1", link_id: "l2", cad_model_revision_id: "r2", decision: "rejected", node_glb_sha256: "s1" }];
  assert.equal(geometryActions({ ...base, decisions: rejected }).items.length, 0);
  // the storefront file changed: the old reject no longer holds, the row is back with a note
  const changed = nodes.map((n) => ({ ...n, glb_sha256: "s2" }));
  const r = geometryActions({ ...base, nodes: changed, decisions: rejected });
  assert.equal(r.items[0].kind, "differs");
  assert.equal(r.items[0].earlier.decision, "rejected");
  // approved → waits for the sandbox; then in the sandbox; published leaves the list
  const approved = [{ id: "d1", link_id: "l2", cad_model_revision_id: "r2", decision: "approved", node_glb_sha256: "s1" }];
  assert.equal(geometryActions({ ...base, decisions: approved }).items[0].kind, "approved");
  assert.equal(sandboxReady(geometryActions({ ...base, decisions: approved }).items).length, 1);
  const inSandbox = [{ ...approved[0], sandbox_status: "in_sandbox", sandbox_ref: "geometry-sandbox/2026-12-09" }];
  assert.equal(geometryActions({ ...base, decisions: inSandbox }).items[0].kind, "in_sandbox");
  assert.equal(sandboxReady(geometryActions({ ...base, decisions: inSandbox }).items).length, 0);
  const published = [{ ...approved[0], sandbox_status: "published" }];
  assert.equal(geometryActions({ ...base, decisions: published }).items.length, 0);
});

test("conversions: failed and stuck are shown, waiting only when the worker is away", () => {
  const parts = [part("a", "A", "r1"), part("b", "B", "r2"), part("c", "C", "r3"), part("d", "D", "r4", { step_file_id: null })];
  const exports = [
    { id: "x1", cad_model_revision_id: "r1", status: "failed", error: "the STEP file could not be read", claimed_at: recent, finished_at: recent },
    { id: "x2", cad_model_revision_id: "r2", status: "running", claimed_at: "2026-12-08T17:00:00Z" },
  ];
  const r = geometryActions({ parts, exports, nodes, now: NOW });
  assert.deepEqual(r.items.map((i) => i.kind), ["export_failed", "export_stuck", "no_step"]);
  assert.equal(r.waiting, 0);                       // r3 waits, but the worker was seen 10 min ago
  const away = geometryActions({ parts, exports: [], nodes: [], now: NOW });
  assert.equal(away.worker_away, true);
  assert.equal(away.waiting, 3);
  assert.ok(WORKER_AWAY_MINUTES >= 30);
});

test("a link to a mesh that left the storefront file, and a part not on the storefront", () => {
  const parts = [part("a", "A", "r1"), part("b", "Drawer back", "r2")];
  const exports = [done("r1", [764, 512, 18]), done("r2", [700, 100, 12])];
  const links = [
    { id: "l1", component_id: "a", module_file: "Wardrobe_800mm", node_name: "Shelf_9", is_active: true },
    { id: "l2", component_id: "b", not_in_storefront: true, reason: "inside the drawer", is_active: true },
  ];
  const r = geometryActions({ parts, exports, nodes, links, now: NOW });
  assert.deepEqual(r.items.map((i) => [i.kind, i.node_name]), [["mesh_missing", "Shelf_9"]]);
});

test("decision guardrails: fresh file, still waiting, and a reason for a large change", () => {
  const item = { kind: "differs", node_glb_sha256: "s1", large: true, max_delta_mm: 66 };
  assert.match(decisionError({ decision: "maybe" }, item), /approved or rejected/);
  assert.match(decisionError({ decision: "approved", node_glb_sha256: "s1" }, null), /no longer waiting/);
  assert.match(decisionError({ decision: "approved", node_glb_sha256: "s0" }, item), /storefront file changed/);
  assert.match(decisionError({ decision: "approved", node_glb_sha256: "s1" }, item), /66 mm/);
  assert.equal(decisionError({ decision: "approved", node_glb_sha256: "s1", note: "Shelves cut to 512 on Dec 4" }, item), null);
  assert.equal(decisionError({ decision: "rejected", node_glb_sha256: "s1" }, item), null);
});

test("links: module files, known meshes, a reason for not on the storefront", () => {
  const known = new Set([nodeKey("Wardrobe_800mm", "Shelf_1")]);
  assert.equal(linkError({ module_file: "Wardrobe_800mm", node_name: "Shelf_1" }, known), null);
  assert.match(linkError({ module_file: "Wardrobe_900mm", node_name: "Shelf_1" }, known), /must be one of/);
  assert.match(linkError({ module_file: "Wardrobe_800mm", node_name: "Shelf_9" }, known), /no mesh named/);
  assert.match(linkError({ not_in_storefront: true, reason: " " }, known), /Say why/);
  assert.equal(linkError({ not_in_storefront: true, reason: "inside the drawer" }, known), null);
});

test("swap warnings: several materials (drill holes) and moving parts", () => {
  assert.deepEqual(swapWarnings(nodes[4]).map((w) => w.code), ["materials"]);
  assert.deepEqual(swapWarnings(nodes[3]).map((w) => w.code), ["animated"]);
  assert.deepEqual(swapWarnings(nodes[0]), []);
});

test("latest released letter per model; drafts never count", () => {
  const revs = [
    { cad_model_id: "m", revision: "A", status: "released" }, { cad_model_id: "m", revision: "B", status: "released" },
    { cad_model_id: "m", revision: "C", status: "draft" }, { cad_model_id: "n", revision: "A", status: "draft" },
  ];
  assert.deepEqual(latestReleased(revs, compareRevision).map((r) => `${r.cad_model_id}${r.revision}`), ["mB"]);
});

test("wiring: tables are tenant-scoped, actions dispatched in portal-api, nothing heavy imported", () => {
  const tenant = read("supabase/functions/_shared/tenant.ts");
  for (const t of ["storefront_geometry_links", "storefront_geometry_nodes", "cad_geometry_exports", "storefront_geometry_decisions"]) {
    assert.ok(tenant.includes(`"${t}"`), `${t} missing from TENANT_TABLES`);
  }
  const index = read("supabase/functions/portal-api/index.ts");
  assert.ok(index.includes("STOREFRONT_GEOMETRY_ACTIONS.has(action)"));
  const handler = read("supabase/functions/portal-api/handlers/storefront-geometry.ts");
  assert.ok(!/jszip|pdf-lib|cellar-service/.test(handler));
  // approving and recording a sandbox step are admin only
  assert.match(handler, /decision === "approved" && !isAdmin/);
  assert.match(handler, /recordGeometrySandbox[\s\S]*?if \(!isAdmin\)/);
});
