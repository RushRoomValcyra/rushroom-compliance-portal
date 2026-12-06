// Keys covered by a base mapping (0085, docs/PLANNER_MAPPINGS.md "Variants").
// ============================================================================
// A base mapping covers every colour and handle of a key. Whether a given key
// builds depends on there being an article in its colour in every family on the
// way down; the resolver (contract v4) says which family has none
// (missing_variant). The BOM Mapping Check and Proposed actions ask here, so a
// Cashmere door is never shown as mapped while it would block the order line.
import { resolvePlannerGraph } from "../../_shared/planner-resolver-core.mjs";
import { preAssemblyEligibility } from "../../_shared/assembly-inputs-core.mjs";
import { buildVariantModel } from "../../_shared/variant-model-core.mjs";

type Tdb = (table: string) => any;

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

/** What the resolver reads, as the planner endpoint loads it (contract v4). */
export async function loadVariantGraph(tdb: Tdb) {
  const [mappings, components, edges, groups, members, handles] = await Promise.all([
    readAll(() => tdb("planner_mappings").select("id, source_type, source_key, match, target_component_id, quantity_rule, fixed_quantity, mapping_revision").eq("is_active", true).order("id")),
    readAll(() => tdb("bom_components").select("id, part_number, name, type, unit_of_measure, lifecycle_status, is_stocked, attributes, variant_of_id").order("id")),
    readAll(() => tdb("bom_edges").select("id, parent_id, child_id, child_group_id, slot_sources, variant_condition, quantity, fitting_stage").is("effective_to", null).eq("is_reference", false).order("id")),
    readAll(() => tdb("component_variant_groups").select("id, name, attributes").order("id")),
    readAll(() => tdb("component_variant_members").select("id, group_id, component_id").order("id")),
    readAll(() => tdb("variant_attributes").select("key, variant_attribute_values(value)").eq("key", "handle_type").order("key")),
  ]);
  const byId = new Map(components.map((c: any) => [c.id, c]));
  const families = groups.map((g: any) => ({
    id: g.id, name: g.name, attributes: g.attributes || [],
    members: members.filter((m: any) => m.group_id === g.id).map((m: any) => byId.get(m.component_id))
      .filter((c: any) => c && !["inactive", "replaced"].includes(c.lifecycle_status))
      .map((c: any) => ({ component_id: c.id, attributes: c.attributes || {} })),
  }));
  const values = (handles[0]?.variant_attribute_values || []).map((v: any) => v.value);
  const preAssemblyIds = new Set(preAssemblyEligibility({ components, edges }).keys());
  return { mappings, components, edges, families, handleTypes: values.length ? values : undefined, preAssemblyIds };
}

/**
 * For each key, the first missing_variant the resolver meets, or nothing when
 * the key builds. Map "source_type:source_key" → { family_name, attributes }.
 */
export async function missingVariants(tdb: Tdb, keys: { source_type: string; source_key: string }[], { all = false } = {}) {
  const out = new Map<string, any>();
  if (!keys.length) return out;
  const graph = await loadVariantGraph(tdb);
  for (const k of keys) {
    const r = resolvePlannerGraph({
      requirements: [{ source_type: k.source_type, source_key: k.source_key, quantity: 1 }],
      mappings: graph.mappings, components: graph.components, edges: graph.edges,
      maxDepth: 12, maxExpansions: 5000, contractVersion: 4,
      preAssemblyIds: graph.preAssemblyIds, families: graph.families, handleTypes: graph.handleTypes,
    });
    const misses = (r.unresolved_requirements || []).filter((u: any) => u.reason === "missing_variant");
    if (all) { if (misses.length) out.set(`${k.source_type}:${k.source_key}`, misses.map((m: any) => ({ family_name: m.family_name ?? null, attributes: m.attributes ?? null }))); continue; }
    const miss = misses[0];
    if (miss) out.set(`${k.source_type}:${k.source_key}`, { family_name: miss.family_name ?? null, attributes: miss.attributes ?? null });
  }
  return out;
}

/**
 * The Variants page, phase A (read only; docs/PLANNER_MAPPINGS.md "Variants
 * page"). The register, the families with coverage, and the generics with
 * their stocked variants. `keys` are the keys a base mapping covers; the ones
 * that block (missing_variant) mark their cell as needed.
 */
export async function loadVariantModel(tdb: Tdb, keys: { source_type: string; source_key: string }[]) {
  const [attributes, values, groups, members, components, edges] = await Promise.all([
    readAll(() => tdb("variant_attributes").select("id, key, label, kind, sort_order").order("id")),
    readAll(() => tdb("variant_attribute_values").select("id, attribute_id, value, label, sort_order, retired_at").order("id")),
    readAll(() => tdb("component_variant_groups").select("id, name, attributes").order("id")),
    readAll(() => tdb("component_variant_members").select("id, group_id, component_id").order("id")),
    readAll(() => tdb("bom_components").select("id, part_number, name, type, lifecycle_status, is_stocked, attributes, variant_of_id").order("id")),
    readAll(() => tdb("bom_edges").select("id, parent_id, child_group_id, slot_sources, quantity").is("effective_to", null).not("child_group_id", "is", null).order("id")),
  ]);
  // Every family a key blocks on, not only the first, so each gap is counted.
  const gaps = await missingVariants(tdb, keys, { all: true });
  const needs = [...gaps.entries()].flatMap(([id, list]) => {
    const i = id.indexOf(":");
    return (list as any[]).map((g) => ({ source_type: id.slice(0, i), source_key: id.slice(i + 1), family_name: g.family_name, attributes: g.attributes }));
  });
  return buildVariantModel({ attributes, values, groups, members, components, edges, needs });
}
