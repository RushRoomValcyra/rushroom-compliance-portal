// Storefront geometry: the rules that decide what a person or the sandbox tool must act on
// (docs/STOREFRONT_GEOMETRY.md). Pure functions, no I/O: the handler loads the rows, the
// tests feed small copies. Matte 2026-12-08.
//
// A released CAD revision is converted to GLB by the geometry worker (STEP → GLB, and the
// STEP's own box in mm). The storefront's meshes are measured in its live GLBs. A part is
// linked to the meshes it IS. Then:
//   sizes match            nothing to do
//   sizes differ           a person approves (the sandbox may take it) or rejects (keep the storefront)
//   approved               waits for the sandbox tool (Johan)
//   in the sandbox         waits for Johan to publish or withdraw
// Sizes are compared sorted, because Fusion is Z up and the storefront Y up, and a panel
// may be modelled lying down: 764 × 512 × 18 and 764 × 18 × 512 are the same shelf.

export const MODULE_FILES = ["Wardrobe_400mm", "Wardrobe_600mm", "Wardrobe_800mm"];

/** Below this every axis counts as equal. ASSUMED: the storefront's meshes are rounded to
 *  0.1 mm and Fusion's panels to whole mm; 0.5 mm says "the same panel". */
export const SIZE_TOLERANCE_MM = 0.5;

/** A change above this on any axis is flagged as large: more than a trim or an edge band. ASSUMED. */
export const LARGE_CHANGE_MM = 10;

/** A proposal (unlinked part → mesh) needs every axis within this. ASSUMED. */
export const PROPOSE_TOLERANCE_MM = 1.5;

/** A conversion still running after this is shown as stuck. ASSUMED. */
export const EXPORT_STUCK_MINUTES = 30;

/** The worker counts as away after this; waiting conversions are then shown. ASSUMED. */
export const WORKER_AWAY_MINUTES = 60;

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** [x, y, z] → [big, mid, small], or null when it is not three finite numbers. */
export function sortedExtents(ext) {
  if (!Array.isArray(ext) || ext.length !== 3 || ext.some((v) => num(v) === null || v < 0)) return null;
  return [...ext].sort((a, b) => b - a);
}

/** Compare a part's box with a mesh's box. verdict null = one of them cannot be read. */
export function compareExtents(cad, node, tolerance = SIZE_TOLERANCE_MM) {
  const a = sortedExtents(cad);
  const b = sortedExtents(node);
  if (!a || !b) return { verdict: null, deltas: null, max_delta_mm: null, large: false };
  const deltas = a.map((v, i) => Math.round((v - b[i]) * 10) / 10);
  const max = Math.max(...deltas.map(Math.abs));
  return {
    verdict: max <= tolerance ? "match" : "differs",
    deltas,
    max_delta_mm: max,
    large: max > LARGE_CHANGE_MM,
  };
}

/** Meshes whose size matches a part's box, best first. Linked meshes are left out. */
export function proposeNodes(cadExtents, nodes, takenKeys = new Set(), tolerance = PROPOSE_TOLERANCE_MM) {
  const out = [];
  for (const n of nodes || []) {
    const key = nodeKey(n.module_file, n.node_name);
    if (takenKeys.has(key)) continue;
    const c = compareExtents(cadExtents, n.extents_mm, tolerance);
    if (c.verdict === "match") out.push({ module_file: n.module_file, node_name: n.node_name, max_delta_mm: c.max_delta_mm });
  }
  return out.sort((x, y) => x.max_delta_mm - y.max_delta_mm || x.module_file.localeCompare(y.module_file) || x.node_name.localeCompare(y.node_name, "en", { numeric: true }));
}

export const nodeKey = (moduleFile, nodeName) => `${moduleFile}\u0000${nodeName}`;

/** What can go wrong in a mesh swap, said before anyone approves it. */
export function swapWarnings(node) {
  const w = [];
  if (!node) return w;
  if ((node.primitives || 1) > 1 || (node.materials || []).length > 1) {
    w.push({ code: "materials", text: `The mesh has ${(node.materials || []).length || node.primitives} materials (${(node.materials || []).join(", ")}); the swap in Blender must keep them` });
  }
  if (node.animated) w.push({ code: "animated", text: "The mesh moves (door or drawer); the animation stays on the object, only the shape is swapped" });
  return w;
}

/** Validate one link request. Returns an error string, or null. */
export function linkError(input, knownNodes) {
  if (!input || typeof input !== "object") return "Nothing to link";
  if (input.not_in_storefront) {
    const r = String(input.reason ?? "").trim();
    return r ? null : "Say why the part is not on the storefront";
  }
  if (!MODULE_FILES.includes(input.module_file)) return `Module file must be one of ${MODULE_FILES.join(", ")}`;
  const name = String(input.node_name ?? "").trim();
  if (!name) return "Choose a mesh";
  if (knownNodes && !knownNodes.has(nodeKey(input.module_file, name))) return `${input.module_file} has no mesh named ${name}`;
  return null;
}

const minutesSince = (iso, now) => (iso ? (now - Date.parse(iso)) / 60000 : Infinity);

/**
 * The action list. Only rows somebody must act on; a matching size, a rejected change and a
 * published one are not listed.
 *
 * parts:     released CAD revisions, the latest released letter per part:
 *            { component_id, name, part_number, cad_model_revision_id, revision, step_file_id }
 * links:     active storefront_geometry_links rows
 * exports:   cad_geometry_exports rows
 * nodes:     storefront_geometry_nodes rows
 * decisions: storefront_geometry_decisions rows
 */
export function geometryActions({ parts = [], links = [], exports = [], nodes = [], decisions = [], now = Date.now() } = {}) {
  const nodeBy = new Map(nodes.map((n) => [nodeKey(n.module_file, n.node_name), n]));
  const exportBy = new Map(exports.map((e) => [e.cad_model_revision_id, e]));
  const linksBy = new Map();
  for (const l of links) {
    if (l.is_active === false) continue;
    if (!linksBy.has(l.component_id)) linksBy.set(l.component_id, []);
    linksBy.get(l.component_id).push(l);
  }
  const taken = new Set(links.filter((l) => l.is_active !== false && !l.not_in_storefront).map((l) => nodeKey(l.module_file, l.node_name)));
  const decisionBy = new Map(decisions.map((d) => [`${d.link_id}\u0000${d.cad_model_revision_id}`, d]));
  const workerSeen = [
    ...nodes.map((n) => n.measured_at),
    ...exports.map((e) => e.finished_at || e.claimed_at),
  ].filter(Boolean).sort().pop() || null;
  const workerAway = minutesSince(workerSeen, now) > WORKER_AWAY_MINUTES;

  const items = [];
  let waiting = 0;
  for (const p of parts) {
    const part = { component_id: p.component_id, name: p.name, part_number: p.part_number || null, revision: p.revision, cad_model_revision_id: p.cad_model_revision_id };
    const ex = exportBy.get(p.cad_model_revision_id);
    if (!p.step_file_id) { items.push({ kind: "no_step", ...part }); continue; }
    if (!ex) { waiting++; continue; }
    if (ex.status === "failed") { items.push({ kind: "export_failed", ...part, error: ex.error || "conversion failed" }); continue; }
    if (ex.status === "running") {
      if (minutesSince(ex.claimed_at, now) > EXPORT_STUCK_MINUTES) items.push({ kind: "export_stuck", ...part, claimed_by: ex.claimed_by, claimed_at: ex.claimed_at });
      else waiting++;
      continue;
    }
    const pl = linksBy.get(p.component_id) || [];
    if (!pl.length) {
      items.push({ kind: "unlinked", ...part, extents_mm: ex.extents_mm, proposals: proposeNodes(ex.extents_mm, nodes, taken) });
      continue;
    }
    for (const l of pl) {
      if (l.not_in_storefront) continue;
      const node = nodeBy.get(nodeKey(l.module_file, l.node_name));
      const where = { link_id: l.id, module_file: l.module_file, node_name: l.node_name };
      if (!node) { if (nodes.some((n) => n.module_file === l.module_file)) items.push({ kind: "mesh_missing", ...part, ...where }); continue; }
      const cmp = compareExtents(ex.extents_mm, node.extents_mm);
      const d = decisionBy.get(`${l.id}\u0000${p.cad_model_revision_id}`);
      const current = d && d.node_glb_sha256 === node.glb_sha256;
      if (d && d.decision === "approved" && d.sandbox_status === "in_sandbox") {
        items.push({ kind: "in_sandbox", ...part, ...where, decision_id: d.id, sandbox_ref: d.sandbox_ref, sandbox_at: d.sandbox_at });
        continue;
      }
      if (d && d.sandbox_status === "published") continue;
      if (cmp.verdict === "match") continue;
      if (current && d.decision === "rejected") continue;
      if (current && d.decision === "approved" && !d.sandbox_status) {
        items.push({ kind: "approved", ...part, ...where, decision_id: d.id, decided_at: d.decided_at, ...cmp, cad_extents_mm: ex.extents_mm, node_extents_mm: node.extents_mm, warnings: swapWarnings(node) });
        continue;
      }
      items.push({
        kind: "differs", ...part, ...where, ...cmp,
        cad_extents_mm: ex.extents_mm, node_extents_mm: node.extents_mm, node_glb_sha256: node.glb_sha256,
        export_id: ex.id, warnings: swapWarnings(node),
        // A decision made against an older storefront file: shown so it is not lost.
        earlier: d && !current ? { decision: d.decision, decided_at: d.decided_at } : null,
      });
    }
  }
  items.sort((a, b) => (KIND_ORDER[a.kind] - KIND_ORDER[b.kind]) || String(a.name).localeCompare(String(b.name), "en", { numeric: true }) || String(a.node_name || "").localeCompare(String(b.node_name || ""), "en", { numeric: true }));
  return { items, waiting: workerAway ? waiting : 0, worker_seen_at: workerSeen, worker_away: workerAway };
}

/** Order on screen: what blocks first, what waits on someone else last. */
export const KIND_ORDER = {
  export_failed: 0, export_stuck: 1, no_step: 2, mesh_missing: 3, differs: 4, unlinked: 5, approved: 6, in_sandbox: 7,
};

/** The rows the sandbox tool may take: approved, not yet in a sandbox, and still about the
 *  storefront file and part revision that were compared. */
export function sandboxReady(items) {
  return (items || []).filter((i) => i.kind === "approved");
}

/** Check a decision request against the item it was made on. Returns an error string, or null. */
export function decisionError(input, item) {
  if (!["approved", "rejected"].includes(input?.decision)) return "Decision must be approved or rejected";
  if (!item) return "That change is no longer waiting for a decision";
  if (item.kind !== "differs") return "That change is no longer waiting for a decision";
  if (input.node_glb_sha256 !== item.node_glb_sha256) return "The storefront file changed since you looked; reload and compare again";
  if (input.decision === "approved" && item.large && !String(input.note ?? "").trim()) {
    return `The size changes by ${item.max_delta_mm} mm; say why it is right before approving`;
  }
  return null;
}

/** The latest released revision per CAD model. revisions: rows with cad_model_id, revision, status. */
export function latestReleased(revisions, compare) {
  const best = new Map();
  for (const r of revisions || []) {
    if (r.status !== "released") continue;
    const b = best.get(r.cad_model_id);
    if (!b || compare(r.revision, b.revision) > 0) best.set(r.cad_model_id, r);
  }
  return [...best.values()];
}
