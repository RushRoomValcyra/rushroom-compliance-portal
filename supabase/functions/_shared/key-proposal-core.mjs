// What to do with a storefront key nobody has mapped yet (Matte 2026-12-06:
// "why cannot the database + AI suggest what to do? create new parts/assemblies,
// map them to store keys"). docs/PLANNER_MAPPINGS.md, "Proposed actions".
//
// For each unmapped key the rules below propose one of:
//   map      the key is an older name of a mapped key (color_0, Left_door_,
//            handle_color_, handle_bygel_): map it to the same assembly
//   variant  a mapped sibling differs in the size only: copy the sibling's
//            assembly with every part named after that size swapped, reusing a
//            part that already has the new name
//   waits    a mapped sibling differs in the panel colour only. Nothing is
//            copied: colours come from the colour variant model (Matte
//            2026-12-06, "BOM variant model: colours without copied
//            assemblies"), which resolves the colour per order instead.
//            Never applied; shown so nobody maps the key by hand to a copy.
//   storefront_only  the storefront no longer emits the key and nothing matches it
//   open     none of the above: the AI suggestion or a person decides
//
// Pure, so portal-api (proposeKeyActions, applyKeyProposals, the service action
// listKeyProposals) and the tests share it. Nothing here writes.

/** Panel colours, as the storefront writes them, and the word our part names use. */
export const PANEL_COLOURS = {
  white: "White",
  cashmere: "Cashmere",
  "chinchilla-grey": "Chinchilla Grey",
};
const MULTI_WORD = ["chinchilla_grey", "dark_grey", "light_grey"];
const SIZES = { s: "S", m: "M", l: "L" };

/** The current spelling of a key: what the storefront wrote before it was renamed. */
export function canonicalKey(key) {
  let k = String(key ?? "").trim().toLowerCase();
  k = k.replace(/^(left|right)_door_/, "door_$1_");
  k = k.replace(/_color_0(?=_|$)/g, "_color_white");
  // Doors only: a drawer's handle is always the cutout and its key never said so.
  if (k.startsWith("door_")) {
    k = k.replace(/_handle_color_/, "_handle_cutout_color_");
    k = k.replace(/_handle_bygel_/, "_handle_bar_");
  }
  return k;
}

/** Tokens, with the multi-word colours kept as one token (chinchilla-grey). */
export function keyTokens(key) {
  let k = canonicalKey(key);
  for (const w of MULTI_WORD) k = k.split(w).join(w.replace("_", "-"));
  return k.split("_");
}

/**
 * How two keys of the same type differ, when it is in one token only and that
 * token is the panel colour (the first color_ before any handle_) or the size.
 * Returns { dimension, from, to } or null.
 */
export function keyDifference(fromKey, toKey) {
  const a = keyTokens(fromKey), b = keyTokens(toKey);
  if (a.length !== b.length) return null;
  const diff = [];
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff.push(i);
  if (diff.length !== 1) return null;
  const i = diff[0];
  const handleAt = a.indexOf("handle");
  if (a[i - 1] === "color" && (handleAt === -1 || i < handleAt) && PANEL_COLOURS[a[i]] && PANEL_COLOURS[b[i]]) {
    return { dimension: "colour", from: a[i], to: b[i] };
  }
  if (SIZES[a[i]] && SIZES[b[i]]) return { dimension: "size", from: a[i], to: b[i] };
  return null;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A part's name in the new colour or size, or null when the name does not carry
 * it. A colour that follows the word "handle" is the handle's colour, not the
 * panel's ("Door Handles Cut out - White"), so it is left alone; only the first
 * panel colour in a name is swapped ("… Door - White - White Cut out Handle").
 */
export function swapName(name, change) {
  const text = String(name ?? "");
  if (change.dimension === "colour") {
    const from = PANEL_COLOURS[change.from], to = PANEL_COLOURS[change.to];
    const m = new RegExp(`\\b${escapeRe(from)}\\b`, "i").exec(text);
    if (!m) return null;
    const handle = /handle/i.exec(text);
    if (handle && handle.index < m.index) return null;
    return text.slice(0, m.index) + to + text.slice(m.index + m[0].length);
  }
  const from = SIZES[change.from], to = SIZES[change.to];
  const m = new RegExp(`(^|[\\s(])${from}(?=[\\s-])`).exec(text);
  if (!m) return null;
  const at = m.index + m[1].length;
  return text.slice(0, at) + to + text.slice(at + 1);
}

export const nameKey = (s) => String(s ?? "").trim().replace(/\s+/g, " ").toLowerCase();
const RETIRED = new Set(["replaced", "obsolete", "withdrawn"]);

/**
 * The copy of `rootId` in the new colour or size. Every part below it whose name
 * carries the colour or size is swapped too, unless it is in `keep`; a part that
 * already has the new name is used as it is. Returns
 *   { root: ref, creates: [{ ref, from_id, name, type, edges: [{ edge_id, child: ref }] }] }
 * with creates ordered children first, or { error } when the root's own name does
 * not carry the change (the copy could not be told apart from the original).
 * A ref is { id } for an existing part or { name } for one this plan creates.
 */
export function variantPlan(rootId, change, { components, edges, keep = [] }) {
  const byId = new Map(components.map((c) => [c.id, c]));
  const byName = new Map();
  for (const c of components) {
    if (RETIRED.has(c.lifecycle_status)) continue;
    const k = nameKey(c.name);
    if (!byName.has(k)) byName.set(k, c);
  }
  const childrenOf = new Map();
  for (const e of edges) {
    if (e.effective_to) continue;
    if (!childrenOf.has(e.parent_id)) childrenOf.set(e.parent_id, []);
    childrenOf.get(e.parent_id).push(e);
  }
  const keepSet = new Set(keep);
  const creates = [];
  const planned = new Map();   // new name → ref
  const memo = new Map();
  const reused = [];

  function node(id, depth) {
    if (memo.has(id)) return memo.get(id);
    const c = byId.get(id);
    if (!c) throw new Error(`Part ${id} is missing`);
    if (depth > 12) throw new Error("The assembly is deeper than 12 levels");
    const newName = keepSet.has(id) && depth > 0 ? null : swapName(c.name, change);
    let ref;
    if (!newName) ref = { id };
    else if (byName.has(nameKey(newName))) {
      const found = byName.get(nameKey(newName));
      ref = { id: found.id };
      reused.push({ from_id: id, id: found.id, name: found.name, lifecycle_status: found.lifecycle_status });
    } else if (planned.has(nameKey(newName))) ref = planned.get(nameKey(newName));
    else {
      ref = { name: newName };
      planned.set(nameKey(newName), ref);
      const kids = (childrenOf.get(id) || [])
        .slice().sort((x, y) => (x.sort_order ?? 0) - (y.sort_order ?? 0))
        .map((e) => ({ edge_id: e.id, child: node(e.child_id, depth + 1), from_child_id: e.child_id }));
      creates.push({ ref, from_id: id, from_name: c.name, name: newName, type: c.type, edges: kids });
    }
    memo.set(id, ref);
    return ref;
  }

  const root = byId.get(rootId);
  if (!root) return { error: "The sibling's assembly no longer exists" };
  if (!swapName(root.name, change)) {
    return { error: `“${root.name}” does not say its ${change.dimension === "colour" ? "colour" : "size"} in the name, so a copy could not be told apart` };
  }
  try {
    const ref = node(rootId, 0);
    // What the copy swaps, for the review: every part below a created one that changes.
    const swaps = [];
    for (const cr of creates) for (const e of cr.edges) {
      if (e.child.id && e.child.id !== e.from_child_id) swaps.push({ from_id: e.from_child_id, from_name: byId.get(e.from_child_id)?.name, to: e.child });
      if (e.child.name) swaps.push({ from_id: e.from_child_id, from_name: byId.get(e.from_child_id)?.name, to: e.child });
    }
    return { root: ref, creates, reused, swaps };
  } catch (ex) {
    return { error: ex.message };
  }
}

/** A short, stable hash, so an approval only applies to the plan that was shown. */
export function fingerprint(value) {
  const s = JSON.stringify(value);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

// The sibling to copy from: a white one first, then the middle size (an S part is
// more like an M than an L), then by key so the choice never flips between runs.
const siblingRank = (k) => (keyTokens(k).includes("white") ? 0 : 2) + (keyTokens(k).includes("m") ? 0 : 1);

/** Old enough that nothing in an open order still needs it: storefront only is safe to propose. */
export const QUIET_DAYS = 30;

/**
 * What an approval means: map the key to the part with this name (creating it as
 * planned if it is not there), or mark it storefront only. Built from the outcome,
 * not the plan, so approving in batches still matches after an earlier batch has
 * created the shared parts (left and right doors share one assembly).
 */
export function proposalFingerprint(p) {
  if (p.kind === "storefront_only") return fingerprint(["storefront_only", p.source_type, p.source_key]);
  if (p.kind === "open" || p.kind === "waits") return fingerprint([p.kind, p.source_type, p.source_key]);
  const name = p.kind === "map" ? p.target?.name : p.plan.creates.at(-1).name;
  return fingerprint(["build", p.source_type, p.source_key, nameKey(name)]);
}

/**
 * One proposal per key. Inputs:
 *   keys        [{ source_type, source_key, in_storefront?, last_seen_in_orders_at? }] (unmapped, not storefront only)
 *   mappings    active [{ source_type, source_key, target_component_id }]
 *   components  [{ id, name, type, lifecycle_status }]
 *   edges       active [{ id, parent_id, child_id, quantity, sort_order, ... }]
 *   storefrontKnown  true when the storefront's own key list was read
 *   keep        part ids a variant keeps as they are
 */
export function proposeKeyActions({ keys, mappings, components, edges, storefrontKnown = false, keep = [], now = new Date() }) {
  const quietBefore = new Date(new Date(now).getTime() - QUIET_DAYS * 86400000).toISOString();
  const byId = new Map(components.map((c) => [c.id, c]));
  const usable = mappings.filter((m) => {
    const c = byId.get(m.target_component_id);
    return c && !RETIRED.has(c.lifecycle_status) && c.lifecycle_status !== "flagged";
  });
  const byCanonical = new Map();
  for (const m of usable) byCanonical.set(`${m.source_type}:${canonicalKey(m.source_key)}`, m);
  const sameType = new Map();
  for (const m of usable) {
    if (!sameType.has(m.source_type)) sameType.set(m.source_type, []);
    sameType.get(m.source_type).push(m);
  }
  const target = (id) => {
    const c = byId.get(id);
    return c ? { id: c.id, name: c.name, part_number: c.part_number ?? null, lifecycle_status: c.lifecycle_status } : { id, name: null };
  };

  const out = [];
  for (const k of keys) {
    const base = { source_type: k.source_type, source_key: k.source_key };
    const lastSeen = k.last_seen_in_orders_at ? String(k.last_seen_in_orders_at).slice(0, 10) : null;
    let p = null;

    // 1. An older name of a mapped key.
    const alias = byCanonical.get(`${k.source_type}:${canonicalKey(k.source_key)}`);
    if (alias && canonicalKey(k.source_key) !== k.source_key) {
      p = { ...base, kind: "map", via_key: alias.source_key, target: target(alias.target_component_id),
        reason: `Older name of ${alias.source_key}, which maps here` };
    }

    // 2. A sibling in another colour or size.
    if (!p) {
      const siblings = (sameType.get(k.source_type) || [])
        .map((m) => ({ m, change: keyDifference(m.source_key, k.source_key) }))
        .filter((s) => s.change)
        .sort((x, y) => siblingRank(x.m.source_key) - siblingRank(y.m.source_key) || x.m.source_key.localeCompare(y.m.source_key));
      let firstError = null;
      // A new panel colour is never copied (colour variant model, phase 0).
      const colour = siblings.find((s) => s.change.dimension === "colour");
      if (colour) {
        p = { ...base, kind: "waits", via_key: colour.m.source_key, change: colour.change,
          reason: `${PANEL_COLOURS[colour.change.to]} of ${colour.m.source_key}: waits for the colour variant model, which picks the colour per order instead of copying assemblies` };
      }
      for (const { m, change } of p ? [] : siblings.filter((s) => s.change.dimension === "size")) {
        const plan = variantPlan(m.target_component_id, change, { components, edges, keep });
        if (plan.error) { firstError = firstError || plan.error; continue; }
        const what = `size ${SIZES[change.to]}`;
        if (plan.root.id) {
          p = { ...base, kind: "map", via_key: m.source_key, target: target(plan.root.id),
            reason: `${what} of ${m.source_key}: the assembly already exists` };
        } else {
          p = { ...base, kind: "variant", via_key: m.source_key, change, from: target(m.target_component_id),
            plan, reason: `${what} of ${m.source_key}: copy ${byId.get(m.target_component_id)?.name}` };
        }
        break;
      }
      if (!p && firstError) p = { ...base, kind: "open", reason: firstError };
    }

    // 3. Nothing matches and the storefront no longer emits it.
    // An old key still in a recent order may be a real part under an old name: a person decides.
    const quiet = !k.last_seen_in_orders_at || new Date(k.last_seen_in_orders_at).toISOString() < quietBefore;
    if (!p && storefrontKnown && k.in_storefront === false && quiet) {
      p = { ...base, kind: "storefront_only",
        reason: `The storefront no longer emits it and no part matches its name${lastSeen ? ` (last in an order ${lastSeen})` : ""}` };
    }

    if (!p) {
      p = { ...base, kind: "open", reason: k.in_storefront === false
        ? `The storefront no longer emits it, but an order had it ${lastSeen ?? "recently"}; no rule matches it`
        : "The storefront emits it and no rule matches it" };
    }
    p.last_seen_in_orders_at = k.last_seen_in_orders_at ?? null;
    p.in_storefront = k.in_storefront ?? null;
    p.fingerprint = proposalFingerprint(p);
    out.push(p);
  }
  return out;
}

/**
 * The parts a batch of variant proposals creates, once each: left and right
 * doors share one assembly, and many assemblies share one new panel.
 */
export function batchCreates(proposals) {
  const seen = new Map();
  for (const p of proposals) {
    if (p.kind !== "variant") continue;
    for (const c of p.plan.creates) if (!seen.has(nameKey(c.name))) seen.set(nameKey(c.name), c);
  }
  return [...seen.values()];
}

/** Counts by kind, for the summary line. */
export function proposalSummary(proposals) {
  const n = { map: 0, variant: 0, waits: 0, storefront_only: 0, open: 0 };
  for (const p of proposals) n[p.kind] = (n[p.kind] || 0) + 1;
  return { ...n, new_parts: batchCreates(proposals).length };
}
