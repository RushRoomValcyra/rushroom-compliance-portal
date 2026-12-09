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
export function planReplacement({ oldPart, newPart, edges, parents, newDescendants, parentsHoldingNew, oldNames }) {
  // The part's name now and every earlier name (bom_component_history): an assembly named
  // before the part was renamed still carries the old one.
  const names = [oldPart.name, ...(oldNames || [])].filter(Boolean);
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
      else if (parent.lifecycle_status === "inactive" || parent.lifecycle_status === "replaced") {
        blocked = `This assembly is ${parent.lifecycle_status}. Retiring it closes its links (0083); reactivate it first if it is still used.`;
      }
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
      suggested_name: newPart ? suggestRenameLoose(parent.name, names, newPart.name) : null,
      // A: the assembly is found by what it holds. When its name does not mention the part
      // under any of its names, say so: the name will not follow the swap on its own.
      name_mentions_part: names.some((n) => parent.name && (parent.name.includes(n) || findLoose(parent.name, n))),
      lifecycle_status: parent.lifecycle_status ?? null,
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
  // 0099: a variant group alone is allowed too: the new part takes the old one's place in it.
  const groupCount = new Set((request.group_ids || []).map(String)).size;
  if (!edgeIds.length && !mappingCount && !groupCount) return { error: "Choose at least one assembly, planner mapping or variant group." };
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

// ============================================================================
// Guardrails for replacing a part (Matte, 2026-12-05; docs/BOM_CONSISTENCY.md §4-§7).
// "We have to build the replacement of a part with better comparison so that we do
// not miss out assemblies with it not named exactly the same, but have that part plus
// other endings."
// ============================================================================

/** Words of a name, lower case, without punctuation. "S Left-Right / L Middle 388" → s left right l middle 388 */
function words(text) {
  const out = [];
  const re = /[A-Za-z0-9À-ɏ]+/g;
  let m;
  while ((m = re.exec(String(text || "")))) out.push({ w: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length });
  return out;
}

/** Widths and other bare numbers ("388", "388mm") say nothing about which part it is: the loose match skips them. */
function isNoise(w) {
  return /^\d+(mm)?$/.test(w) || w === "mm";
}

/**
 * Where a part's name appears in an assembly's name, loosely: case, spacing, punctuation
 * ("/" or "-"), word order and bare numbers like 388 do not matter. Returns the character
 * span in `text`, or null. The span starts and ends on a word of the part's name, so an
 * ending such as " - Gold Knob Handle" is never inside it.
 */
export function findLoose(text, name) {
  const need = new Map();
  let total = 0;
  for (const t of words(name)) {
    if (isNoise(t.w)) continue;
    need.set(t.w, (need.get(t.w) || 0) + 1);
    total++;
  }
  if (!total) return null;
  const ws = words(text);
  for (let i = 0; i < ws.length; i++) {
    if (!need.has(ws[i].w)) continue;
    const have = new Map();
    let got = 0;
    for (let j = i; j < ws.length; j++) {
      const w = ws[j].w;
      if (need.has(w)) {
        const n = (have.get(w) || 0) + 1;
        if (n > need.get(w)) break;
        have.set(w, n);
        got++;
        if (got === total) return { start: ws[i].start, end: ws[j].end };
      } else if (!isNoise(w)) break;
    }
  }
  return null;
}

/**
 * The new name for an assembly after `oldNames` (the part's name now and every earlier name)
 * is swapped for `newName`: exact first, then loose. The rest of the name, the handle ending
 * included, stays. Null when no old name appears or nothing would change.
 */
export function suggestRenameLoose(parentName, oldNames, newName) {
  const names = [...new Set((Array.isArray(oldNames) ? oldNames : [oldNames]).filter(Boolean))];
  for (const n of names) {
    const exact = suggestRename(parentName, n, newName);
    if (exact) return tidyName(exact);
  }
  for (const n of names) {
    const span = findLoose(parentName, n);
    if (!span) continue;
    const next = tidyName(parentName.slice(0, span.start) + newName + parentName.slice(span.end));
    if (next && next !== parentName) return next;
  }
  return null;
}

/** Spaces collapsed, and a " - " segment that repeats the one before it dropped ("Door - White - White"). */
export function tidyName(name) {
  const parts = String(name || "").replace(/\s+/g, " ").trim().split(" - ");
  const out = [];
  for (const p of parts) if (!out.length || out[out.length - 1].toLowerCase() !== p.toLowerCase()) out.push(p);
  return out.join(" - ");
}

/** One link as text, for comparing contents. Same as contentsFingerprint in bom-consistency-core. */
export function linkKey(e, childId = e.child_id) {
  return [childId, Number(e.quantity) || 0, e.fitting_stage || "", e.is_reference ? 1 : 0,
          e.variant_condition ? JSON.stringify(e.variant_condition) : ""].join("|");
}

function fingerprintOf(keys) {
  return [...keys].sort().join("\n");
}

/**
 * B and E: what a replace leaves behind.
 *
 * - `becomes_identical` (E): an assembly whose contents, after the swap, equal another active
 *   assembly's. Renaming it would give the same part twice under two numbers: merge it instead.
 *   Two chosen assemblies that become equal to each other are reported the same way.
 * - `families` (B): the assemblies that hold the old part, grouped into handle families (the
 *   same contents but for one link). Replacing in one and not the others splits a family, which
 *   is how the 388 / 389 doors of 2026-12-03 came about; the dialog says when that happens.
 *
 * @param {object} input
 * @param {string} input.oldId
 * @param {string|null} input.newId
 * @param {Array<{id,parent_id,child_id,quantity,fitting_stage,is_reference,variant_condition}>} input.edges every active link
 * @param {Record<string,{id,name,part_number,lifecycle_status}>} input.components
 * @param {string[]} input.parentIds the assemblies that hold the old part
 */
export function replaceFallout({ oldId, newId, edges, components, parentIds }) {
  const byParent = new Map();
  for (const e of edges || []) {
    if (!byParent.has(e.parent_id)) byParent.set(e.parent_id, []);
    byParent.get(e.parent_id).push(e);
  }
  const live = (id) => {
    const c = components[id];
    return c && (!c.lifecycle_status || c.lifecycle_status === "active");
  };
  const info = (id) => ({ id, name: components[id]?.name ?? id, part_number: components[id]?.part_number ?? null });
  const holders = new Set(parentIds || []);

  // Fingerprints of every active assembly as it is now.
  const now = new Map();
  for (const [pid, links] of byParent) if (live(pid)) now.set(pid, fingerprintOf(links.map((e) => linkKey(e))));
  const byPrint = new Map();
  for (const [pid, fp] of now) {
    if (!byPrint.has(fp)) byPrint.set(fp, []);
    byPrint.get(fp).push(pid);
  }

  // E: contents after the swap.
  const becomes = [];
  if (newId) {
    const after = new Map();
    for (const pid of holders) {
      const links = byParent.get(pid) || [];
      const fp = fingerprintOf(links.map((e) => linkKey(e, e.child_id === oldId ? newId : e.child_id)));
      after.set(pid, fp);
    }
    for (const [pid, fp] of after) {
      const same = new Set((byPrint.get(fp) || []).filter((id) => id !== pid && !holders.has(id)));
      for (const [other, ofp] of after) if (other !== pid && ofp === fp) same.add(other);
      if (same.size) {
        becomes.push({
          parent: info(pid),
          identical_to: [...same].map(info).sort((a, b) => a.name.localeCompare(b.name)),
        });
      }
    }
  }

  // B: families among the assemblies that hold the old part. Two are in one family when, the
  // old part aside, they differ by at most one link swapped, added or taken away: the same
  // door with another handle, or with none. The dialog says when a family is only partly ticked.
  const rest = new Map();
  for (const pid of holders) {
    const m = new Map();
    for (const e of byParent.get(pid) || []) {
      if (e.child_id === oldId) continue;
      const k = linkKey(e);
      m.set(k, (m.get(k) || 0) + 1);
    }
    rest.set(pid, m);
  }
  const near = (a, b) => {
    let onlyA = 0, onlyB = 0;
    for (const [k, n] of a) onlyA += Math.max(0, n - (b.get(k) || 0));
    for (const [k, n] of b) onlyB += Math.max(0, n - (a.get(k) || 0));
    return onlyA <= 1 && onlyB <= 1;
  };
  const root = new Map([...holders].map((id) => [id, id]));
  const find = (x) => (root.get(x) === x ? x : (root.set(x, find(root.get(x))), root.get(x)));
  const ids = [...holders];
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
    if (near(rest.get(ids[i]), rest.get(ids[j]))) root.set(find(ids[i]), find(ids[j]));
  }
  const groups = new Map();
  for (const id of ids) {
    const r = find(id);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(info(id));
  }
  const families = [...groups.values()].filter((g) => g.length > 1)
    .map((g) => g.sort((a, b) => a.name.localeCompare(b.name)))
    .sort((a, b) => a[0].name.localeCompare(b[0].name))
    .map((members, i) => ({ family: i + 1, members }));

  return { becomes_identical: becomes.sort((a, b) => a.parent.name.localeCompare(b.parent.name)), families };
}
