// The end-to-end impact of a BOM change, before it is saved.
// ============================================================================
// Matte, 2026-12-02: "if we change something in BOM functionality, we have to
// always review the mapping keys etc. The impact must always be understood end
// to end." Replace everywhere had shown only the storefront keys that point
// straight at the part. The live keys point at a Prepared door one level up,
// so six keys changed and the dialog showed none.
//
// So every change to a part's place in the BOM (replace, unlink, delete, set
// inactive) shows, before Save:
//   - every active storefront key (planner mapping) whose BOM reaches the
//     part, directly or through any number of assemblies, with the chain;
//   - the open orders in Order Operations whose BOM holds the part or any of
//     those assemblies (POST /api/v1/bom-usage, Order Operations item 0086).
//
// One file for portal-api, the browser (window.PortalBomImpact) and the tests.
// No data access: portal-api gathers the edges and mappings.

/** Most levels walked up. Real BOMs are 3–5 deep; this only stops a bad graph. */
export const MAX_DEPTH = 30;

/**
 * Every assembly above the part, with the part's own links ("first-level
 * edges") each one reaches it through.
 *
 * @param {string} partId
 * @param {Array<{id:string,parent_id:string,child_id:string}>} edges active edges at or above the part
 * @returns {Map<string,{via:Set<string>, next:string, depth:number}>}
 *          ancestor id → the first-level edge ids under it, the child one step
 *          nearer the part on a shortest chain, and how many levels up it is
 */
export function ancestorsOf(partId, edges) {
  const byChild = new Map();
  for (const e of edges || []) {
    if (!byChild.has(e.child_id)) byChild.set(e.child_id, []);
    byChild.get(e.child_id).push(e);
  }
  const anc = new Map();
  const viaOf = (id) => (id === partId ? null : anc.get(id)?.via);
  // Breadth first, so `next` and `depth` follow a shortest chain; a node whose
  // via set grows is queued again so its parents learn the new edges too.
  let frontier = [partId];
  for (let depth = 1; frontier.length && depth <= MAX_DEPTH * 2; depth++) {
    const nextFrontier = new Set();
    for (const child of frontier) {
      const childVia = viaOf(child);
      for (const e of byChild.get(child) || []) {
        if (e.parent_id === partId) continue; // a loop back to the part: never an ancestor
        const add = child === partId ? [e.id] : [...childVia];
        let a = anc.get(e.parent_id);
        if (!a) {
          a = { via: new Set(), next: child, depth: (child === partId ? 0 : anc.get(child).depth) + 1 };
          anc.set(e.parent_id, a);
        }
        const before = a.via.size;
        for (const id of add) a.via.add(id);
        if (a.via.size !== before) nextFrontier.add(e.parent_id);
      }
    }
    frontier = [...nextFrontier];
  }
  return anc;
}

/**
 * The storefront keys whose BOM reaches the part.
 *
 * @param {string} partId
 * @param {Map} ancestors from ancestorsOf
 * @param {Array<{id:string,source_type:string,source_key:string,target_component_id:string,mapping_revision?:number}>} mappings active
 * @param {Record<string,{id:string,name:string,part_number?:string}>} components the part and its ancestors
 */
export function keysReaching(partId, ancestors, mappings, components) {
  const info = (id) => {
    const c = (components && components[id]) || {};
    return { id, name: c.name || id, part_number: c.part_number || null };
  };
  const rows = [];
  for (const m of mappings || []) {
    const target = m.target_component_id;
    const direct = target === partId;
    const a = direct ? null : ancestors.get(target);
    if (!direct && !a) continue;
    const chain = [info(target)];
    for (let id = target, guard = 0; id !== partId && guard <= MAX_DEPTH; guard++) {
      id = ancestors.get(id).next;
      chain.push(info(id));
    }
    rows.push({
      mapping_id: m.id,
      source_type: m.source_type,
      source_key: m.source_key,
      // "base" (0085): the key without colour and handle; it covers every colour.
      match: m.match ?? "exact",
      mapping_revision: m.mapping_revision ?? null,
      target: info(target),
      direct,
      via_edge_ids: direct ? [] : [...a.via].sort(),
      chain,
    });
  }
  rows.sort((x, y) => `${x.source_type}:${x.source_key}`.localeCompare(`${y.source_type}:${y.source_key}`));
  return rows;
}

/**
 * What one key's BOM gets after the change.
 *
 * change.kind:
 *   "replace" — change.edges: the part's links being swapped; change.mappings: direct keys being moved
 *   "unlink"  — change.edges: the one link being removed
 *   "delete"  — the part goes, with all its links and the keys that point at it
 *   "inactive"— the part is set inactive (or replaced); nothing in the BOM moves
 *
 * The kinds below are previewed on the ASSEMBLY whose contents change (Matte,
 * 2026-12-05: "cover every scenario"), so every key that reaches the assembly is
 * touched the same way, and so is every open line that holds it or one above it:
 *   "add"     — a part is linked into the assembly (also the new parent of a move)
 *   "quantity"— one link's quantity changes; change.from, change.to
 *   "stage"   — one link's fitting stage changes (hub / site); change.from, change.to
 *   "stocked" — the assembly becomes a stocked pre-assembly (change.to true) or stops being one
 *
 * And one kind is previewed on a storefront key itself:
 *   "mapping" — a key's mapping is created, changes target, or is switched off or on;
 *               change.action: "create" | "retarget" | "off" | "on"
 *
 * @returns {"changes"|"partly"|"stays"|"moves"|"loses"|"fewer"|"removed"|"still_resolves"|"unaffected"}
 */
export function keyOutcome(key, change) {
  const edges = change.edges instanceof Set ? change.edges : new Set(change.edges || []);
  switch (change.kind) {
    case "replace": {
      if (key.direct) {
        const maps = change.mappings instanceof Set ? change.mappings : new Set(change.mappings || []);
        return maps.has(key.mapping_id) ? "moves" : "stays";
      }
      const hit = key.via_edge_ids.filter((id) => edges.has(id)).length;
      if (!hit) return "stays";
      return hit === key.via_edge_ids.length ? "changes" : "partly";
    }
    case "unlink": {
      if (key.direct) return "unaffected";
      const hit = key.via_edge_ids.filter((id) => edges.has(id)).length;
      if (!hit) return "unaffected";
      return hit === key.via_edge_ids.length ? "loses" : "fewer";
    }
    case "delete":
      return key.direct ? "removed" : "loses";
    case "inactive":
      return "still_resolves";
    case "add":
      return "gains";
    case "quantity":
      return "quantity";
    case "stage":
      return "stage";
    case "stocked":
      return change.to ? "picked_whole" : "picked_loose";
    case "match_generic":
      return "matches_generic";
    case "mapping":
      return MAPPING_OUTCOME[change.action] || "unaffected";
    default:
      return "unaffected";
  }
}

const MAPPING_OUTCOME = { create: "starts_resolving", retarget: "new_target", off: "stops_resolving", on: "starts_resolving" };

/** Change kinds previewed on the assembly whose contents change: every key and line above it is touched. */
export const ASSEMBLY_KINDS = new Set(["add", "quantity", "stage", "stocked", "match_generic"]);

/** One plain sentence per outcome, for the panel. */
export const OUTCOME_TEXT = {
  changes: "gets the new part",
  partly: "gets the new part in some places, keeps the old in others",
  stays: "still uses the old part",
  moves: "moves to the new part",
  loses: "loses the part",
  fewer: "has fewer of the part",
  removed: "is deleted, so the key stops resolving",
  still_resolves: "still resolves to this part",
  gains: "gets the new part",
  quantity: "gets a different quantity",
  stage: "is fitted at another stage (hub or site)",
  picked_whole: "is picked as one pre-assembly instead of loose parts",
  picked_loose: "is picked as loose parts instead of one pre-assembly",
  starts_resolving: "starts resolving to this target",
  matches_generic: "gets what the generic holds",
  new_target: "resolves to a new target",
  stops_resolving: "stops resolving: orders with it wait for a mapping",
  unaffected: "unchanged",
};

/** Outcomes that leave the storefront with something to fix. */
export const OUTCOME_WARN = new Set(["stays", "partly", "removed", "still_resolves", "loses", "stops_resolving"]);

/**
 * Which open order lines hold what the change touches.
 *
 * @param {Array<{components:Array<{pim_component_id:string,quantity:number}>}>} lines from Order Operations
 * @param {string} partId
 * @param {Map} ancestors
 * @param {object} change as for keyOutcome
 * @param {string[]} [sameParts] stocked variants of the part (0099): they change with it
 * @returns the lines that hold the part, or an assembly the change reaches it through
 */
export function ordersTouched(lines, partId, ancestors, change, sameParts = []) {
  const edges = change.edges instanceof Set ? change.edges : new Set(change.edges || []);
  const same = new Set(sameParts);
  const reaches = (id) => {
    // The part by itself: an unlink does not touch it. A stocked toggle does:
    // the line holds the pre-assembly whole, or the parts below it.
    if (id === partId || same.has(id)) return change.kind !== "unlink";
    const a = ancestors.get(id);
    if (!a) return false;
    if (change.kind === "delete" || change.kind === "inactive" || ASSEMBLY_KINDS.has(change.kind)) return true;
    return [...a.via].some((e) => edges.has(e));
  };
  return (lines || []).filter((line) => (line.components || []).some((c) => reaches(c.pim_component_id)));
}
