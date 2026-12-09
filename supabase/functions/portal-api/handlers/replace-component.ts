// Replace a part everywhere it is used (where-used replace).
// ============================================================================
// previewReplaceComponent — every active link to the old part, which of them
//   can take the new part and why not, the planner mappings that point at the
//   old part, and the planned unit cost of both. Writes nothing.
// replaceComponentEverywhere — re-checks the same plan, then hands the chosen
//   links to bom_replace_component() (migration 0080): one transaction.
//   Since 0099 it also takes the variant groups the old part is a member of
//   (group_ids), and a stocked variant follows its generic (variant_of on rows).
//
// The decisions live in _shared/replace-part-core.mjs so the tests can run them.
// Rushroom role only: supplier.html loads the same app.js.
import { json } from "../../_shared/http.ts";
import { db } from "../../_shared/env.ts";
import { bomRuleError } from "./bom-structure.ts";
import { costDelta, planReplacement, plannedCost, replaceFallout, validateReplaceRequest } from "../../_shared/replace-part-core.mjs";
import { loadActiveBom } from "./bom-consistency.ts";
import { releasedIds } from "./naming.ts";

export const REPLACE_ACTIONS = new Set(["previewReplaceComponent", "replaceComponentEverywhere"]);

type Ctx = {
  role: string;
  tdb: (table: string) => any;
  organizationId: string;
  uid: string | null;
};

const COMPONENT_COLS = "id, part_number, name, type, make_or_buy, category_id, lifecycle_status, attributes, variant_of_id";

async function descendantsOf(tdb: Ctx["tdb"], rootId: string): Promise<Set<string>> {
  const seen = new Set<string>([rootId]);
  let frontier = [rootId];
  while (frontier.length) {
    const { data, error } = await tdb("bom_edges").select("child_id").in("parent_id", frontier).is("effective_to", null);
    if (error) throw new Error(error.message);
    const next = (data || []).map((r: any) => r.child_id).filter((id: string) => id && !seen.has(id));
    next.forEach((id: string) => seen.add(id));
    frontier = next;
  }
  return seen;
}

async function buildPlan(tdb: Ctx["tdb"], oldId: string, newId: string | null) {
  const { data: comps, error: ce } = await tdb("bom_components").select(COMPONENT_COLS)
    .in("id", newId ? [oldId, newId] : [oldId]);
  if (ce) throw new Error(ce.message);
  const oldPart = (comps || []).find((c: any) => c.id === oldId);
  if (!oldPart) return { status: 404, error: "Part not found" };
  const newPart = newId ? (comps || []).find((c: any) => c.id === newId) : null;
  if (newId && !newPart) return { status: 404, error: "Replacement not found" };

  const { data: edges, error: ee } = await tdb("bom_edges")
    .select("id, parent_id, quantity, reference_designator, variant_condition, fitting_stage, is_reference, sort_order")
    .eq("child_id", oldId).is("effective_to", null);
  if (ee) throw new Error(ee.message);
  const parentIds = [...new Set((edges || []).map((e: any) => e.parent_id))];
  const parents: Record<string, any> = {};
  if (parentIds.length) {
    const { data: ps, error: pe } = await tdb("bom_components").select(COMPONENT_COLS).in("id", parentIds);
    if (pe) throw new Error(pe.message);
    (ps || []).forEach((p: any) => { parents[p.id] = p; });
  }

  let newDescendants = new Set<string>();
  const holding = new Set<string>();
  if (newPart) {
    newDescendants = await descendantsOf(tdb, newPart.id);
    if (parentIds.length) {
      const { data: hold, error: he } = await tdb("bom_edges").select("parent_id")
        .eq("child_id", newPart.id).in("parent_id", parentIds).is("effective_to", null).is("variant_condition", null);
      if (he) throw new Error(he.message);
      (hold || []).forEach((h: any) => holding.add(h.parent_id));
    }
  }

  // Every name the old part has had, so assemblies named before a rename are still found.
  const { data: hist, error: hErr } = await tdb("bom_component_history").select("name").eq("component_id", oldId);
  if (hErr) throw new Error(hErr.message);
  const oldNames = [...new Set((hist || []).map((h: any) => h.name).filter((n: any) => n && n !== oldPart.name))];

  const plan = planReplacement({ oldPart, newPart, edges: edges || [], parents, newDescendants, parentsHoldingNew: holding, oldNames });
  return { oldPart, newPart, plan, parentIds, oldNames };
}

/**
 * 0099: the variant groups the old part is a member of. The new part can take its place
 * when it is not a member already and has the same values on the group's attributes.
 */
async function variantGroupsOf(tdb: Ctx["tdb"], oldPart: any, newPart: any | null) {
  const { data: mem, error } = await tdb("component_variant_members").select("group_id, variant_value").eq("component_id", oldPart.id);
  if (error) throw new Error(error.message);
  const groupIds = [...new Set((mem || []).map((m: any) => m.group_id))];
  if (!groupIds.length) return [];
  const { data: gs, error: ge } = await tdb("component_variant_groups").select("id, name, attributes").in("id", groupIds);
  if (ge) throw new Error(ge.message);
  const already = new Set<string>();
  if (newPart) {
    const { data: nm, error: ne } = await tdb("component_variant_members").select("group_id").eq("component_id", newPart.id).in("group_id", groupIds);
    if (ne) throw new Error(ne.message);
    (nm || []).forEach((m: any) => already.add(m.group_id));
  }
  const oa = oldPart.attributes || {};
  const na = newPart?.attributes || {};
  return (gs || []).map((g: any) => {
    const keys: string[] = g.attributes || [];
    let blocked: string | null = null;
    if (newPart && already.has(g.id)) blocked = `${newPart.name} is already in it`;
    else if (newPart) {
      const k = keys.find((key) => String(na[key] ?? "") !== String(oa[key] ?? ""));
      if (k) blocked = `${newPart.name} has another ${k.replace(/_/g, " ")}`;
    }
    const value = (mem || []).find((m: any) => m.group_id === g.id)?.variant_value ?? null;
    return { id: g.id, name: g.name, value, blocked };
  }).sort((a: any, b: any) => a.name.localeCompare(b.name));
}

export async function handleReplaceAction(action: string, body: any, ctx: Ctx): Promise<Response> {
  if (ctx.role !== "rushroom") return json({ error: "Not authorised" }, 403);
  const { tdb } = ctx;
  const oldId = body?.component_id ? String(body.component_id) : "";
  const newId = body?.replacement_id ? String(body.replacement_id) : null;
  if (!oldId) return json({ error: "component_id required" }, 400);

  try {
    const built: any = await buildPlan(tdb, oldId, newId);
    if (built.error) return json({ error: built.error }, built.status);
    const { oldPart, newPart, plan, parentIds, oldNames } = built;
    // Step 3 (0097): a released holder keeps its name; the swap is offered, the rename is not.
    const released = await releasedIds(ctx.organizationId, parentIds);

    if (action === "previewReplaceComponent") {
      const { data: maps, error: me } = await tdb("planner_mappings")
        .select("id, source_type, source_key, quantity_rule, fixed_quantity, mapping_revision")
        .eq("target_component_id", oldId).eq("is_active", true);
      if (me) return json({ error: me.message }, 400);

      const ids = newPart ? [oldId, newPart.id] : [oldId];
      const { data: costRows, error: cErr } = await tdb("component_costs")
        .select("component_id, kind, unit_cost, unit_currency").in("component_id", ids);
      if (cErr) return json({ error: cErr.message }, 400);
      const oldCost = plannedCost((costRows || []).filter((r: any) => r.component_id === oldId));
      const newCost = newPart ? plannedCost((costRows || []).filter((r: any) => r.component_id === newPart.id)) : null;

      // B and E (docs/BOM_CONSISTENCY.md §5-§6): siblings left out, and assemblies the swap
      // would turn into copies of another.
      const bom = await loadActiveBom(tdb);
      const fallout = replaceFallout({
        oldId, newId: newPart?.id ?? null, edges: bom.edges, components: bom.components, parentIds,
      });

      const groups = await variantGroupsOf(tdb, oldPart, newPart);
      // A stocked variant of a ticked generic follows it (0099), so the dialog names it.
      const rowsOut = plan.rows.map((r: any) => ({
        ...r,
        released: released.has(r.parent_id),
        variant_of: bom.components[r.parent_id]?.variant_of_id ?? null,
        cost_delta: newPart ? costDelta(r.quantity, oldCost, newCost) : null,
      }));

      return json({
        part: oldPart,
        old_names: oldNames,
        groups,
        fallout,
        replacement: newPart,
        rows: rowsOut,
        warnings: plan.warnings,
        replaceable: plan.replaceable,
        planner_mappings: maps || [],
        costs: { old: oldCost, new: newCost },
      });
    }

    // replaceComponentEverywhere
    if (!newPart) return json({ error: "replacement_id required" }, 400);
    const checked: any = validateReplaceRequest(plan, body);
    if (checked.error) return json({ error: checked.error }, 400);
    const lockedName = checked.renames.find((r: any) => released.has(r.id));
    if (lockedName) return json({ error: "A released assembly keeps its name. Untick its rename; Copy and change makes a new article if the name must change." }, 400);
    const mappingIds = Array.isArray(body.mapping_ids) ? [...new Set(body.mapping_ids.map(String))] : [];
    const groupIds = Array.isArray(body.group_ids) ? [...new Set(body.group_ids.map(String))] : [];
    if (groupIds.length) {
      const groups = await variantGroupsOf(tdb, oldPart, newPart);
      const ok = new Set(groups.filter((g: any) => !g.blocked).map((g: any) => g.id));
      if (groupIds.some((id) => !ok.has(id))) return json({ error: "A variant group changed since the preview. Open the dialog again." }, 400);
    }
    // 0099/0106: refuse if deactivating a part that is still a member of a variant group
    // an open family link uses. The DB trigger (0106) enforces the same; this check gives
    // the user a clear message before the transaction starts.
    if (body.deactivate_old === true) {
      const { data: memRows, error: memErr } = await tdb("component_variant_members").select("group_id").eq("component_id", oldId);
      if (memErr) return json({ error: memErr.message }, 400);
      const unswapped = (memRows || []).map((m: any) => m.group_id).filter((id: string) => !groupIds.includes(id));
      if (unswapped.length > 0) {
        const { data: fl } = await tdb("bom_edges").select("child_group_id").in("child_group_id", unswapped).is("effective_to", null).limit(1);
        if ((fl || []).length > 0) {
          return json({ error: "The old part is still a member of a variant group that live family links use. Tick 'Swap group' in Replace everywhere to move it to the replacement first, or uncheck 'Retire old part'." }, 400);
        }
      }
    }
    const { data, error } = await db.rpc("bom_replace_component", {
      p_org: ctx.organizationId,
      p_old: oldId,
      p_new: newPart.id,
      p_edges: checked.edge_ids,
      p_mappings: mappingIds,
      p_renames: checked.renames,
      p_deactivate: body.deactivate_old === true,
      p_user: ctx.uid,
      p_groups: groupIds,
    });
    if (error) return json({ error: replaceError(error.message) }, 400);
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) return json({ error: "Replace returned no result" }, 500);
    return json({
      ok: true,
      replaced: row.replaced,
      mappings_moved: row.mappings_moved,
      renamed: row.renamed,
      groups_swapped: groupIds.length,
      deactivated: row.deactivated === true,
    });
  } catch (e: any) {
    return json({ error: String(e?.message || e) }, 400);
  }
}

function replaceError(raw: string): string {
  const rule = bomRuleError(raw);
  if (rule) return rule;
  if (raw.includes("bom_edges_unconditional_unique")) return "One of the assemblies already holds the replacement. Open the dialog again.";
  if (raw.includes("BOM cycle detected")) return "The swap would make a loop: one of the assemblies sits inside the replacement.";
  if (raw.includes("planner_mappings_one_active_source")) return "A planner mapping changed since the preview. Open the dialog again.";
  return raw;
}
