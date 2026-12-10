// Storefront geometry (migration 0098, docs/STOREFRONT_GEOMETRY.md). Matte 2026-12-08.
// ============================================================================
// People (Gateway screen BOM → Storefront geometry):
//   listStorefrontGeometry     the action list (_shared/storefront-geometry-core.mjs) and the
//                              meshes to link to
//   linkStorefrontGeometry     a part IS these meshes, or is not on the storefront (with a reason)
//   unlinkStorefrontGeometry   end a link
//   decideStorefrontGeometry   approve (the sandbox may take it) or reject (keep the storefront)
//                              one part revision on one mesh; refused when the storefront file
//                              changed since it was shown. Approve is admin only.
//   retryGeometryExport        forget a failed or stuck conversion; the worker takes it again
// The geometry worker on the Mac (tools/geometry-worker):
//   reportStorefrontNodes      the meshes it measured in one live storefront GLB
//   pollGeometryExport         claim the next released revision without a conversion
//   geometryUploadUrl          a signed upload for the converted GLB
//   finishGeometryExport       the GLB, the STEP's box, or why it failed
// The sandbox tool (by hand, Johan's step):
//   listGeometrySandbox        the approved changes, with the GLB to download
//   recordGeometrySandbox      in_sandbox / published / withdrawn, with the branch or PR
// Nothing here writes to the storefront.
import { json } from "../../_shared/http.ts";
import { db, DOC_BUCKET } from "../../_shared/env.ts";
import { compareRevision } from "../../_shared/status-core.mjs";
import {
  MODULE_FILES, decisionError, geometryActions, latestReleased, linkError, nodeKey, sandboxReady,
} from "../../_shared/storefront-geometry-core.mjs";

export const STOREFRONT_GEOMETRY_ACTIONS = new Set([
  "listStorefrontGeometry", "linkStorefrontGeometry", "unlinkStorefrontGeometry", "decideStorefrontGeometry",
  "retryGeometryExport", "reportStorefrontNodes", "pollGeometryExport", "geometryUploadUrl",
  "finishGeometryExport", "listGeometrySandbox", "recordGeometrySandbox",
]);

type Tdb = (table: string) => any;
type Ctx = { role: string; isAdmin: boolean; tdb: Tdb; uid: string | null; orgPrefix: string };

async function all(q: any) {
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data || [];
}

const str = (v: unknown, max = 400) => String(v ?? "").trim().slice(0, max);

/** The latest released revision of every part with CAD, with its STEP file. */
async function releasedParts(tdb: Tdb) {
  const modelsQ = all(tdb("cad_models").select("id, component_id").not("component_id", "is", null));
  const revisionsQ = all(tdb("cad_model_revisions").select("id, cad_model_id, revision, status").eq("status", "released"));
  const filesQ = all(tdb("cad_model_files").select("id, cad_model_revision_id, format, storage_path, file_name").eq("format", "step"));
  const [models, revisions, files] = await Promise.all([modelsQ, revisionsQ, filesQ]);
  const latest = latestReleased(revisions, compareRevision);
  const compOf = new Map(models.map((m: any) => [m.id, m.component_id]));
  const ids = [...new Set(latest.map((r: any) => compOf.get(r.cad_model_id)).filter(Boolean))];
  const comps = ids.length ? await all(tdb("bom_components").select("id, name, part_number").in("id", ids)) : [];
  const compBy = new Map(comps.map((c: any) => [c.id, c]));
  const stepBy = new Map(files.map((f: any) => [f.cad_model_revision_id, f]));
  return latest.map((r: any) => {
    const c: any = compBy.get(compOf.get(r.cad_model_id));
    const step: any = stepBy.get(r.id);
    return {
      component_id: compOf.get(r.cad_model_id), name: c?.name || "(part removed)", part_number: c?.part_number || null,
      cad_model_revision_id: r.id, revision: r.revision, step_file_id: step?.id || null,
      step_storage_path: step?.storage_path || null, step_file_name: step?.file_name || null,
    };
  }).filter((p: any) => p.component_id);
}

async function loadAll(tdb: Tdb) {
  const [parts, links, exports, nodes, decisions] = await Promise.all([
    releasedParts(tdb),
    all(tdb("storefront_geometry_links").select("*").eq("is_active", true)),
    all(tdb("cad_geometry_exports").select("*")),
    all(tdb("storefront_geometry_nodes").select("*")),
    all(tdb("storefront_geometry_decisions").select("*")),
  ]);
  return { parts, links, exports, nodes, decisions };
}

export async function handleStorefrontGeometry(action: string, body: any, ctx: Ctx): Promise<Response> {
  const { role, isAdmin, tdb, uid, orgPrefix } = ctx;
  if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);

  try {
    if (action === "listStorefrontGeometry") {
      const data = await loadAll(tdb);
      const result = geometryActions(data);
      const nodes = data.nodes.map((n: any) => ({
        module_file: n.module_file, node_name: n.node_name, extents_mm: n.extents_mm,
        linked: data.links.some((l: any) => !l.not_in_storefront && l.module_file === n.module_file && l.node_name === n.node_name),
      }));
      return json({ ...result, nodes, module_files: MODULE_FILES });
    }

    if (action === "linkStorefrontGeometry") {
      const component_id = str(body.component_id, 64);
      if (!component_id) return json({ error: "component_id required" }, 400);
      const { data: comp } = await tdb("bom_components").select("id").eq("id", component_id).maybeSingle();
      if (!comp) return json({ error: "Part not found" }, 404);
      const nodes = await all(tdb("storefront_geometry_nodes").select("module_file, node_name"));
      const known = new Set(nodes.map((n: any) => nodeKey(n.module_file, n.node_name)));
      const rows: any[] = [];
      if (body.not_in_storefront) {
        const err = linkError({ not_in_storefront: true, reason: body.reason }, known);
        if (err) return json({ error: err }, 400);
        rows.push({ component_id, not_in_storefront: true, reason: str(body.reason, 500), created_by: uid });
      } else {
        const list = Array.isArray(body.links) ? body.links.slice(0, 50) : [];
        if (!list.length) return json({ error: "Choose at least one mesh" }, 400);
        for (const l of list) {
          const input = { module_file: str(l.module_file, 40), node_name: str(l.node_name, 200) };
          const err = linkError(input, known);
          if (err) return json({ error: err }, 400);
          rows.push({ component_id, ...input, created_by: uid });
        }
      }
      // A mesh another part holds: refused before anything of this part is closed.
      if (!body.not_in_storefront) {
        const held = await all(tdb("storefront_geometry_links").select("component_id, module_file, node_name").eq("is_active", true).eq("not_in_storefront", false));
        const mine = new Set(rows.map((r) => nodeKey(r.module_file, r.node_name)));
        if (held.some((h: any) => mine.has(nodeKey(h.module_file, h.node_name)))) return json({ error: "One of those meshes is already linked to a part" }, 409);
      }
      // A "not on the storefront" note and real links do not live side by side.
      await tdb("storefront_geometry_links").update({ is_active: false })
        .eq("component_id", component_id).eq("is_active", true).eq("not_in_storefront", !body.not_in_storefront);
      const { error } = await tdb("storefront_geometry_links").insert(rows);
      if (error) {
        if (/duplicate key|unique/i.test(error.message)) return json({ error: "One of those meshes is already linked to a part" }, 409);
        return json({ error: error.message }, 400);
      }
      return json({ ok: true, linked: rows.length });
    }

    if (action === "unlinkStorefrontGeometry") {
      const link_id = str(body.link_id, 64);
      if (!link_id) return json({ error: "link_id required" }, 400);
      const { error } = await tdb("storefront_geometry_links").update({ is_active: false }).eq("id", link_id);
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true });
    }

    if (action === "decideStorefrontGeometry") {
      const decision = str(body.decision, 20);
      if (decision === "approved" && !isAdmin) return json({ error: "Only an admin can approve a storefront change" }, 403);
      const link_id = str(body.link_id, 64);
      const cad_model_revision_id = str(body.cad_model_revision_id, 64);
      const result = geometryActions(await loadAll(tdb));
      const item: any = result.items.find((i: any) => i.link_id === link_id && i.cad_model_revision_id === cad_model_revision_id) || null;
      const err = decisionError({ decision, node_glb_sha256: str(body.node_glb_sha256, 64), note: body.note }, item);
      if (err) return json({ error: err }, 409);
      const row = {
        link_id, cad_model_revision_id, export_id: item.export_id, decision,
        node_glb_sha256: item.node_glb_sha256, cad_extents_mm: item.cad_extents_mm, node_extents_mm: item.node_extents_mm,
        note: str(body.note, 1000) || null, decided_by: uid, decided_at: new Date().toISOString(),
        sandbox_status: null, sandbox_ref: null, sandbox_at: null,
      };
      const { error } = await tdb("storefront_geometry_decisions").upsert(row, { onConflict: "organization_id,link_id,cad_model_revision_id" });
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true });
    }

    if (action === "retryGeometryExport") {
      const id = str(body.cad_model_revision_id, 64);
      const { error } = await tdb("cad_geometry_exports").delete().eq("cad_model_revision_id", id).neq("status", "done");
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true });
    }

    // ---- the worker -------------------------------------------------------------------------

    if (action === "reportStorefrontNodes") {
      const module_file = str(body.module_file, 40);
      if (!MODULE_FILES.includes(module_file)) return json({ error: `module_file must be one of ${MODULE_FILES.join(", ")}` }, 400);
      const glb_sha256 = str(body.glb_sha256, 64).toLowerCase();
      const glb_url = str(body.glb_url, 400);
      const nodes = body.nodes && typeof body.nodes === "object" ? body.nodes : null;
      if (!/^[0-9a-f]{64}$/.test(glb_sha256) || !glb_url || !nodes) return json({ error: "glb_sha256, glb_url and nodes required" }, 400);
      const at = new Date().toISOString();
      const rows = Object.entries(nodes).slice(0, 2000).map(([node_name, n]: [string, any]) => ({
        module_file, node_name: node_name.slice(0, 200),
        extents_mm: Array.isArray(n?.extents_mm) ? n.extents_mm.slice(0, 3).map(Number) : null,
        primitives: Number(n?.primitives) || 1,
        materials: Array.isArray(n?.materials) ? n.materials.slice(0, 20).map((m: unknown) => String(m).slice(0, 200)) : [],
        animated: n?.animated === true, glb_sha256, glb_url, measured_at: at,
      })).filter((r) => Array.isArray(r.extents_mm) && r.extents_mm.length === 3 && r.extents_mm.every(Number.isFinite));
      if (!rows.length) return json({ error: "No measurable meshes in the report" }, 400);
      const { error } = await tdb("storefront_geometry_nodes").upsert(rows, { onConflict: "organization_id,module_file,node_name" });
      if (error) return json({ error: error.message }, 400);
      // Meshes that are gone from the file go from the list; a link to one shows as mesh_missing.
      const names = new Set(rows.map((r) => r.node_name));
      const old = await all(tdb("storefront_geometry_nodes").select("id, node_name").eq("module_file", module_file));
      const gone = old.filter((o: any) => !names.has(o.node_name)).map((o: any) => o.id);
      if (gone.length) await tdb("storefront_geometry_nodes").delete().in("id", gone);
      return json({ ok: true, nodes: rows.length, removed: gone.length });
    }

    if (action === "pollGeometryExport") {
      const agent = str(body.agent, 200) || "geometry worker";
      const [parts, exports] = await Promise.all([releasedParts(tdb), all(tdb("cad_geometry_exports").select("cad_model_revision_id"))]);
      const done = new Set(exports.map((e: any) => e.cad_model_revision_id));
      const next = parts.find((p: any) => p.step_file_id && !done.has(p.cad_model_revision_id));
      if (!next) return json({ job: null });
      // The claim is the insert: the unique (org, revision) lets one worker win.
      const { data: claimed, error } = await tdb("cad_geometry_exports").insert({
        cad_model_revision_id: next.cad_model_revision_id, step_file_id: next.step_file_id,
        status: "running", claimed_by: agent, claimed_at: new Date().toISOString(),
      }).select("id").maybeSingle();
      if (error) {
        if (/duplicate key|unique/i.test(error.message)) return json({ job: null });
        return json({ error: error.message }, 400);
      }
      const { data: signed, error: signErr } = await db.storage.from(DOC_BUCKET).createSignedUrl(next.step_storage_path, 3600);
      if (signErr || !signed?.signedUrl) {
        await tdb("cad_geometry_exports").update({ status: "failed", error: "STEP file could not be signed for download", finished_at: new Date().toISOString() }).eq("id", claimed.id);
        return json({ job: null });
      }
      return json({ job: {
        export_id: claimed.id, cad_model_revision_id: next.cad_model_revision_id, component_id: next.component_id,
        name: next.name, part_number: next.part_number, revision: next.revision,
        step_url: signed.signedUrl, step_file_name: next.step_file_name,
      } });
    }

    if (action === "geometryUploadUrl") {
      const export_id = str(body.export_id, 64);
      const { data: ex } = await tdb("cad_geometry_exports").select("id, cad_model_revision_id, status").eq("id", export_id).maybeSingle();
      if (!ex || ex.status !== "running") return json({ error: "No running conversion with that id" }, 404);
      const path = `cad/${orgPrefix}geometry/${ex.cad_model_revision_id}/${Date.now()}.glb`;
      const { data, error } = await db.storage.from(DOC_BUCKET).createSignedUploadUrl(path);
      if (error) return json({ error: error.message }, 500);
      return json({ signedUrl: data.signedUrl, path });
    }

    if (action === "finishGeometryExport") {
      const export_id = str(body.export_id, 64);
      const at = new Date().toISOString();
      if (body.ok !== true) {
        const { error } = await tdb("cad_geometry_exports").update({ status: "failed", error: str(body.error, 1000) || "conversion failed", finished_at: at })
          .eq("id", export_id).eq("status", "running");
        if (error) return json({ error: error.message }, 400);
        return json({ ok: true });
      }
      const ext = Array.isArray(body.extents_mm) ? body.extents_mm.map(Number) : [];
      const path = str(body.glb_storage_path, 400);
      if (ext.length !== 3 || !ext.every((v: number) => Number.isFinite(v) && v > 0)) return json({ error: "extents_mm must be three sizes in mm" }, 400);
      if (!path.startsWith(`cad/${orgPrefix}geometry/`)) return json({ error: "glb_storage_path is not one this portal handed out" }, 400);
      const { error } = await tdb("cad_geometry_exports").update({
        status: "done", finished_at: at, glb_storage_path: path, glb_sha256: str(body.glb_sha256, 64).toLowerCase() || null,
        extents_mm: ext, solids: Number(body.solids) || null, error: null,
      }).eq("id", export_id).eq("status", "running");
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true });
    }

    // ---- the sandbox tool --------------------------------------------------------------------

    if (action === "listGeometrySandbox") {
      const data = await loadAll(tdb);
      const ready = sandboxReady(geometryActions(data).items);
      const exportBy = new Map(data.exports.map((e: any) => [e.cad_model_revision_id, e]));
      const out = [];
      for (const r of ready as any[]) {
        const ex: any = exportBy.get(r.cad_model_revision_id);
        const { data: signed } = ex?.glb_storage_path
          ? await db.storage.from(DOC_BUCKET).createSignedUrl(ex.glb_storage_path, 3600)
          : { data: null };
        out.push({ ...r, glb_url: signed?.signedUrl || null, glb_sha256: ex?.glb_sha256 || null });
      }
      return json({ items: out });
    }

    if (action === "recordGeometrySandbox") {
      if (!isAdmin) return json({ error: "Only an admin can record a sandbox step" }, 403);
      const status = str(body.status, 20);
      if (!["in_sandbox", "published", "withdrawn"].includes(status)) return json({ error: "status must be in_sandbox, published or withdrawn" }, 400);
      const ids = Array.isArray(body.decision_ids) ? body.decision_ids.map((x: unknown) => str(x, 64)).filter(Boolean).slice(0, 500) : [];
      const ref = str(body.ref, 400);
      if (!ids.length || !ref) return json({ error: "decision_ids and ref (the branch or pull request) required" }, 400);
      // Only from the state before: approved → in_sandbox → published | withdrawn.
      const from = status === "in_sandbox" ? null : "in_sandbox";
      let q = tdb("storefront_geometry_decisions").update({ sandbox_status: status, sandbox_ref: ref, sandbox_at: new Date().toISOString() })
        .in("id", ids).eq("decision", "approved");
      q = from === null ? q.is("sandbox_status", null) : q.eq("sandbox_status", from);
      const { data, error } = await q.select("id");
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true, updated: (data || []).length, skipped: ids.length - (data || []).length });
    }
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
  return json({ error: `Unknown action ${action}` }, 400);
}
