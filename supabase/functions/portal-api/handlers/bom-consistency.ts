// BOM consistency (docs/BOM_CONSISTENCY.md), Matte 2026-12-03: "otherwise the user
// has to do a hell of a job to get the whole chain right".
// ============================================================================
// checkBomConsistency  — storefront keys that miss what their family holds, and
//                        active assemblies with identical contents. Writes nothing.
// previewRenameCascade — after a part is renamed: the assemblies above it whose
//                        names carry the old name, with the new name in its place.
// applyRenames         — renames the chosen assemblies (the update trigger writes
//                        each one's history row).
//
// The decisions live in _shared/bom-consistency-core.mjs so the tests can run them.
// Rushroom role only: supplier.html loads the same app.js.
import { json } from "../../_shared/http.ts";
import { ancestorsOf } from "../../_shared/bom-impact-core.mjs";
import { identicalAssemblies, keyOutliers, renameCascade } from "../../_shared/bom-consistency-core.mjs";

export const CONSISTENCY_ACTIONS = new Set(["checkBomConsistency", "previewRenameCascade", "applyRenames"]);

type Tdb = (table: string) => any;
type Ctx = { role: string; tdb: Tdb; uid: string | null };

/** PostgREST answers at most 1000 rows per request: read in pages. */
const PAGE = 1000;

async function readAll(build: () => any): Promise<any[]> {
  const out: any[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build().range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...(data || []));
    if (!data || data.length < PAGE) return out;
  }
}

/** The whole active BOM of the organisation: every active link, part and storefront key. */
export async function loadActiveBom(tdb: Tdb) {
  const [edges, comps, mappings] = await Promise.all([
    readAll(() => tdb("bom_edges")
      .select("id, parent_id, child_id, quantity, fitting_stage, is_reference, variant_condition")
      .is("effective_to", null).order("id")),
    readAll(() => tdb("bom_components").select("id, name, part_number, type, lifecycle_status").order("id")),
    readAll(() => tdb("planner_mappings").select("id, source_type, source_key, target_component_id")
      .eq("is_active", true).order("id")),
  ]);
  const components: Record<string, any> = {};
  for (const c of comps) components[c.id] = c;
  return { edges, components, mappings };
}

/** Key findings for the whole organisation; the impact panel filters them to its keys. */
export async function keyFindings(tdb: Tdb) {
  const { edges, components, mappings } = await loadActiveBom(tdb);
  return keyOutliers(mappings, edges, components);
}

export async function handleConsistencyAction(action: string, body: any, ctx: Ctx): Promise<Response> {
  if (ctx.role !== "rushroom") return json({ error: "Not authorised" }, 403);
  try {
    if (action === "checkBomConsistency") {
      const { edges, components, mappings } = await loadActiveBom(ctx.tdb);
      const keyCounts: Record<string, number> = {};
      for (const m of mappings) keyCounts[m.target_component_id] = (keyCounts[m.target_component_id] || 0) + 1;
      return json({
        checked_keys: mappings.length,
        key_findings: keyOutliers(mappings, edges, components),
        identical: identicalAssemblies(edges, components, keyCounts),
      });
    }

    if (action === "previewRenameCascade") {
      const partId = body?.component_id ? String(body.component_id) : "";
      const oldName = String(body?.old_name ?? "").trim();
      const newName = String(body?.new_name ?? "").trim();
      if (!partId || !oldName || !newName) return json({ error: "component_id, old_name and new_name required" }, 400);
      const { edges, components } = await loadActiveBom(ctx.tdb);
      const anc = ancestorsOf(partId, edges);
      const list = [...anc.entries()].map(([id, a]) => ({
        id, name: components[id]?.name ?? id, part_number: components[id]?.part_number ?? null,
        lifecycle_status: components[id]?.lifecycle_status ?? null, depth: a.depth,
      }));
      return json({ candidates: renameCascade(list, oldName, newName) });
    }

    // applyRenames
    const renames = Array.isArray(body?.renames) ? body.renames : [];
    const clean = renames
      .map((r: any) => ({ id: String(r?.id ?? ""), name: String(r?.name ?? "").trim().slice(0, 255) }))
      .filter((r: any) => r.id && r.name);
    if (!clean.length) return json({ error: "Choose at least one assembly to rename." }, 400);
    if (clean.length > 200) return json({ error: "At most 200 renames at a time." }, 400);
    let renamed = 0;
    for (const r of clean) {
      const { data, error } = await ctx.tdb("bom_components")
        .update({ name: r.name, updated_at: new Date().toISOString(), updated_by: ctx.uid })
        .eq("id", r.id).neq("name", r.name).select("id");
      if (error) return json({ error: error.message, renamed }, 400);
      renamed += (data || []).length;
    }
    return json({ ok: true, renamed });
  } catch (e: any) {
    return json({ error: String(e?.message || e) }, 400);
  }
}
