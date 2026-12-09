// Retiring a part must not change what an order receives (docs/BOM_CONSISTENCY.md §6).
// A part is not retired while
//   (a) a live assembly still holds it through a plain link, or
//   (b) it is the only live article for its values in a variant group that an open
//       family link uses.
// Replace everywhere moves the links and the group first; the links it moves and the
// groups it swaps are passed in and do not count. Retire a colour (variant_family_retire)
// has its own rule and does not come through here.
import { variantCode } from "../../_shared/variant-core.mjs";

const RETIRED = ["inactive", "replaced"];

export async function retireRefusal(tdb: any, componentId: string, moved: { edgeIds?: string[]; groupIds?: string[] } = {}): Promise<string | null> {
  const movedEdges = new Set(moved.edgeIds || []), swapped = new Set(moved.groupIds || []);
  const { data: links, error: e1 } = await tdb("bom_edges").select("id, parent_id").eq("child_id", componentId).is("effective_to", null);
  if (e1) return e1.message;
  const left = (links || []).filter((l: any) => !movedEdges.has(l.id));
  if (left.length) {
    const { data: parents, error: e2 } = await tdb("bom_components").select("id, name, lifecycle_status").in("id", [...new Set(left.map((l: any) => l.parent_id))]);
    if (e2) return e2.message;
    const live = (parents || []).filter((p: any) => !RETIRED.includes(p.lifecycle_status));
    if (live.length) {
      const names = live.slice(0, 3).map((p: any) => p.name).join(", ");
      return `Still held by ${live.length} live ${live.length === 1 ? "assembly" : "assemblies"} (${names}${live.length > 3 ? ", …" : ""}). Replace it everywhere or remove it from them first.`;
    }
  }
  const { data: mem, error: e3 } = await tdb("component_variant_members").select("group_id").eq("component_id", componentId);
  if (e3) return e3.message;
  const groupIds = (mem || []).map((m: any) => m.group_id).filter((id: string) => !swapped.has(id));
  if (!groupIds.length) return null;
  const { data: used } = await tdb("bom_edges").select("child_group_id").in("child_group_id", groupIds).is("effective_to", null);
  const usedIds = [...new Set((used || []).map((u: any) => u.child_group_id))];
  if (!usedIds.length) return null;
  const { data: groups } = await tdb("component_variant_groups").select("id, name, attributes").in("id", usedIds);
  const { data: all } = await tdb("component_variant_members").select("group_id, component_id").in("group_id", usedIds);
  const { data: parts } = await tdb("bom_components").select("id, attributes, lifecycle_status").in("id", [...new Set((all || []).map((m: any) => m.component_id))]);
  const partById = new Map((parts || []).map((p: any) => [p.id, p]));
  const mine: any = partById.get(componentId);
  for (const g of groups || []) {
    const by = Array.isArray(g.attributes) ? g.attributes : [];
    const code = variantCode(mine?.attributes || {}, by);
    const other = (all || []).some((m: any) => {
      if (m.group_id !== g.id || m.component_id === componentId) return false;
      const p: any = partById.get(m.component_id);
      return p && !RETIRED.includes(p.lifecycle_status) && variantCode(p.attributes || {}, by) === code;
    });
    if (!other) return `It is the only article for its values in the variant group ${g.name}, which live assemblies use. Replace it everywhere with the variant group ticked, or add another article with the same values first.`;
  }
  return null;
}
