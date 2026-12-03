// Replace a part everywhere it is used (where-used replace).
// ============================================================================
// Pure rules, shared by portal-api and the tests. No data access here: the API
// gathers the links, the parents and the new part's descendants, and this file
// decides which links can be re-pointed and why the others cannot.
//
// The write itself is one database function, bom_replace_component()
// (migration 0080), so the old links close and the new ones open together or
// not at all. The checks here are the preview; the database checks again.

/** Unit cost a part is planned at: the actual cost when there is one, else the estimate. */
export function plannedCost(costRows) {
  const rows = Array.isArray(costRows) ? costRows : [];
  const pick = rows.find((r) => r.kind === "actual" && r.unit_cost != null)
    || rows.find((r) => r.kind === "estimated" && r.unit_cost != null);
  if (!pick) return null;
  return { unit_cost: Number(pick.unit_cost), currency: pick.unit_currency || "SEK", kind: pick.kind };
}

/** Cost change for one link: quantity × (new − old). Null when either cost is missing or currencies differ. */
export function costDelta(quantity, oldCost, newCost) {
  if (!oldCost || !newCost || oldCost.currency !== newCost.currency) return null;
  const q = Number(quantity) || 0;
  return { amount: Math.round(q * (newCost.unit_cost - oldCost.unit_cost) * 100) / 100, currency: oldCost.currency };
}

/** A parent named after the old part ("Prepared L Middle Door - White - …") gets the new part's name in its place.
 *  Null when the old name does not appear, or the result would not change. */
export function suggestRename(parentName, oldName, newName) {
  if (!parentName || !oldName || !newName || oldName === newName) return null;
  if (!parentName.includes(oldName)) return null;
  const next = parentName.split(oldName).join(newName).trim();
  return next && next !== parentName ? next : null;
}

/**
 * Decide, link by link, whether the old part can be swapped for the new one.
 *
 * @param {object} input
 * @param {{id:string,name:string,type:string,category_id?:string|null}} input.oldPart
 * @param {{id:string,name:string,type:string,category_id?:string|null,lifecycle_status?:string}|null} input.newPart
 * @param {Array<{id:string,parent_id:string,quantity:number,variant_condition:any,is_reference:boolean,fitting_stage?:string|null,reference_designator?:string|null}>} input.edges
 *        active links whose child is the old part
 * @param {Record<string, {id:string,name:string,part_number?:string,type?:string}>} input.parents
 * @param {Set<string>|string[]} input.newDescendants  the new part and everything below it
 * @param {Set<string>|string[]} input.parentsHoldingNew parents that already hold the new part unconditionally
 * @returns {{rows: Array<object>, warnings: string[], replaceable: number}}
 */
export function planReplacement({ oldPart, newPart, edges, parents, newDescendants, parentsHoldingNew }) {
  const below = new Set(newDescendants || []);
  const holding = new Set(parentsHoldingNew || []);
  const warnings = [];
  if (newPart) {
    if (newPart.id === oldPart.id) warnings.push("The replacement is the same part.");
    if (newPart.type && oldPart.type && newPart.type !== oldPart.type) {
      warnings.push(`Different type: “${oldPart.name}” is ${oldPart.type}, “${newPart.name}” is ${newPart.type}.`);
    }
    if ((newPart.category_id || null) !== (oldPart.category_id || null)) {
      warnings.push("The replacement is in a different category.");
    }
    if (newPart.lifecycle_status === "inactive" || newPart.lifecycle_status === "obsolete") {
      warnings.push(`The replacement is ${newPart.lifecycle_status}.`);
    }
  }

  const rows = (edges || []).map((e) => {
    const parent = (parents && parents[e.parent_id]) || { id: e.parent_id, name: e.parent_id };
    let blocked = null;
    if (newPart) {
      if (newPart.id === oldPart.id) blocked = "Same part.";
      else if (e.parent_id === newPart.id) blocked = "This assembly is the replacement itself.";
      else if (below.has(e.parent_id)) blocked = "This assembly sits inside the replacement, so the swap would make a loop.";
      else if (e.variant_condition == null && holding.has(e.parent_id)) {
        blocked = "This assembly already holds the replacement. Change its quantity there instead.";
      }
    }
    return {
      edge_id: e.id,
      parent_id: e.parent_id,
      parent_name: parent.name,
      parent_part_number: parent.part_number || null,
      quantity: Number(e.quantity),
      fitting_stage: e.fitting_stage ?? null,
      reference_designator: e.reference_designator ?? null,
      is_reference: e.is_reference === true,
      conditional: e.variant_condition != null,
      variant_condition: e.variant_condition ?? null,
      blocked,
      suggested_name: newPart ? suggestRename(parent.name, oldPart.name, newPart.name) : null,
    };
  });
  rows.sort((a, b) => String(a.parent_name).localeCompare(String(b.parent_name)));
  return { rows, warnings, replaceable: rows.filter((r) => !r.blocked).length };
}

/** What the replace call may write: only links that are in the plan and not blocked, only renames of their parents. */
export function validateReplaceRequest(plan, request) {
  const allowed = new Map(plan.rows.filter((r) => !r.blocked).map((r) => [r.edge_id, r]));
  const edgeIds = [...new Set((request.edge_ids || []).map(String))];
  // Keys only is allowed (0081): merging two identical assemblies that nothing holds
  // moves their storefront keys and nothing else.
  const mappingCount = new Set((request.mapping_ids || []).map(String)).size;
  if (!edgeIds.length && !mappingCount) return { error: "Choose at least one assembly or planner mapping." };
  const refused = edgeIds.filter((id) => !allowed.has(id));
  if (refused.length) return { error: "One or more of the chosen links can no longer be replaced. Open the dialog again." };
  const parentIds = new Set(edgeIds.map((id) => allowed.get(id).parent_id));
  const renames = [];
  for (const r of request.renames || []) {
    const name = String(r?.name ?? "").trim().slice(0, 255);
    if (!r?.id || !name) continue;
    if (!parentIds.has(String(r.id))) return { error: "A rename was asked for an assembly that is not being changed." };
    renames.push({ id: String(r.id), name });
  }
  return { edge_ids: edgeIds, renames };
}
