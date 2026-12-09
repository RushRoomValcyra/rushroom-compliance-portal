// BOM consistency (docs/BOM_CONSISTENCY.md), Matte 2026-12-03: "otherwise the user
// has to do a hell of a job to get the whole chain right".
// ============================================================================
// checkBomConsistency  — storefront keys that miss what their family holds, and
//                        active assemblies with identical contents. Writes nothing.
// previewRenameCascade — after a part is renamed: the assemblies above it whose
//                        names carry the old name, with the new name in its place.
// applyRenames         — renames the chosen assemblies (the update trigger writes
//                        each one's history row).
// matchVariantToGeneric — 0098: a stocked variant takes its generic's links again.
// closeRetiredLinks    — closes the open links of the chosen retired parts (what
//                        the 0083 trigger does on retiring, for older data).
//
// The decisions live in _shared/bom-consistency-core.mjs so the tests can run them.
// Rushroom role only: supplier.html loads the same app.js.
import { json } from "../../_shared/http.ts";
import { db } from "../../_shared/env.ts";
import { ancestorsOf } from "../../_shared/bom-impact-core.mjs";
import { plainEdges } from "../../_shared/variant-core.mjs";
import { genericAssemblies, hasNamingFields, namingFindings, namingLists } from "../../_shared/naming-core.mjs";
import { loadNamingLists, NAMING_FIELDS, releasedIds } from "./naming.ts";
import { bomRuleError } from "./bom-structure.ts";
import { conditionalLinks, identicalAssemblies, keyOutliers, nameMismatches, renameCascade, retiredLinks, retiredTargets, variantDrift } from "../../_shared/bom-consistency-core.mjs";

export const CONSISTENCY_ACTIONS = new Set(["checkBomConsistency", "previewRenameCascade", "applyRenames", "closeRetiredLinks", "matchVariantToGeneric"]);

type Tdb = (table: string) => any;
type Ctx = { role: string; tdb: Tdb; uid: string | null; organizationId: string };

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
  const [links, comps, mappings, members, groupRows] = await Promise.all([
    readAll(() => tdb("bom_edges")
      .select("id, parent_id, child_id, child_group_id, quantity, fitting_stage, is_reference, variant_condition, sort_order")
      .is("effective_to", null).order("id")),
    readAll(() => tdb("bom_components").select(`id, name, part_number, type, lifecycle_status, attributes, part_type_id, variant_of_id, ${NAMING_FIELDS}`).order("id")),
    readAll(() => tdb("planner_mappings").select("id, source_type, source_key, match, target_component_id")
      .eq("is_active", true).order("id")),
    readAll(() => tdb("component_variant_members").select("id, group_id, component_id").order("id")),
    readAll(() => tdb("component_variant_groups").select("id, name, attributes").order("id")),
  ]);
  // A family link (0085) holds every member of its family: the checks walk it
  // as one link to each member (plainEdges in variant-core).
  const edges = plainEdges(links, members);
  const components: Record<string, any> = {};
  for (const c of comps) components[c.id] = c;
  const groups: Record<string, any> = {};
  for (const g of groupRows) groups[g.id] = g;
  return { edges, components, mappings, links, members, groups };
}

/** Every earlier name of every part, from its history rows. */
async function pastNames(tdb: Tdb, components: Record<string, any>) {
  const rows = await readAll(() => tdb("bom_component_history").select("component_id, name").order("id"));
  const out: Record<string, string[]> = {};
  for (const r of rows) {
    const now = components[r.component_id]?.name;
    if (!r.name || !now || r.name === now) continue;
    (out[r.component_id] ??= []).includes(r.name) || out[r.component_id].push(r.name);
  }
  return out;
}

/** Attribute key → value → label, so a name may say "Snow White" for white. */
async function valueLabels(tdb: Tdb) {
  const [attrs, values] = await Promise.all([
    readAll(() => tdb("variant_attributes").select("id, key").order("id")),
    readAll(() => tdb("variant_attribute_values").select("id, attribute_id, value, label").order("id")),
  ]);
  const keyOf: Record<string, string> = {};
  for (const a of attrs) keyOf[a.id] = a.key;
  const out: Record<string, Record<string, string>> = {};
  for (const v of values) if (keyOf[v.attribute_id]) (out[keyOf[v.attribute_id]] ??= {})[v.value] = v.label;
  return out;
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
      const { edges, components, mappings, links, members, groups } = await loadActiveBom(ctx.tdb);
      const keyCounts: Record<string, number> = {};
      for (const m of mappings) keyCounts[m.target_component_id] = (keyCounts[m.target_component_id] || 0) + 1;
      const [past, labels, lists] = await Promise.all([pastNames(ctx.tdb, components), valueLabels(ctx.tdb), loadNamingLists(ctx.tdb)]);
      // An assembly that holds a variant group, or a generic, is generic: its name leaves the values out.
      const generic = genericAssemblies(edges);
      // Step 3 (0097): a released article keeps its name, so its finding offers Copy and change.
      const released = await releasedIds(ctx.organizationId, null);
      const naming = namingFindings(components, namingLists(lists), generic);
      for (const r of naming.renames) r.released = released.has(r.id);
      const mismatches = nameMismatches(edges, components, past, labels).filter((m: any) => !hasNamingFields(components[m.id]))
        .map((m: any) => ({ ...m, released: released.has(m.id) }));
      return json({
        checked_keys: mappings.length,
        key_findings: keyOutliers(mappings, edges, components),
        identical: identicalAssemblies(edges, components, keyCounts),
        // docs/BOM_CONSISTENCY.md §4 and §7
        retired: retiredLinks(edges, components),
        // The loose check only for names not yet built from fields (§8 takes over the rest).
        name_mismatches: mismatches,
        // §8: names built from fields
        naming,
        // §8 and §9
        retired_targets: retiredTargets(mappings, components),
        conditional_links: conditionalLinks(edges, components),
        // 0098: stocked variants that differ from their generic.
        variant_drift: variantDrift(links, components, members, groups),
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
      // A released assembly keeps its name (0097): listed, but not offered for a rename.
      const cands = renameCascade(list, oldName, newName);
      const released = await releasedIds(ctx.organizationId, cands.map((c: any) => c.id));
      return json({ candidates: cands.map((c: any) => ({ ...c, released: released.has(c.id) })) });
    }

    if (action === "matchVariantToGeneric") {
      // 0098: one stocked variant takes its generic's links again, with its own picks.
      const id = body?.component_id ? String(body.component_id) : "";
      if (!id) return json({ error: "component_id required" }, 400);
      const { data, error } = await db.rpc("variant_sync_from_generic", { p_org: ctx.organizationId, p_variant: id, p_user: ctx.uid });
      if (error) return json({ error: bomRuleError(error.message) || error.message }, 400);
      return json({ ok: true, changed: Number(data) || 0 });
    }

    if (action === "closeRetiredLinks") {
      const ids = Array.isArray(body?.component_ids) ? [...new Set(body.component_ids.map(String))] : [];
      if (!ids.length) return json({ error: "Choose at least one retired part." }, 400);
      if (ids.length > 200) return json({ error: "At most 200 parts at a time." }, 400);
      // Only parts that really are retired: an active assembly's links are never closed here.
      const { data: parts, error: pe } = await ctx.tdb("bom_components").select("id")
        .in("id", ids).in("lifecycle_status", ["inactive", "replaced"]);
      if (pe) return json({ error: pe.message }, 400);
      const retired = (parts || []).map((p: any) => p.id);
      if (!retired.length) return json({ ok: true, closed: 0 });
      const today = new Date().toISOString().slice(0, 10);
      const { data, error } = await ctx.tdb("bom_edges").update({ effective_to: today, closed_reason: "retired" })
        .in("parent_id", retired).is("effective_to", null).select("id");
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true, closed: (data || []).length });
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
      if (error) return json({ error: bomRuleError(error.message) ?? error.message, renamed }, 400);
      renamed += (data || []).length;
    }
    return json({ ok: true, renamed });
  } catch (e: any) {
    return json({ error: String(e?.message || e) }, 400);
  }
}
