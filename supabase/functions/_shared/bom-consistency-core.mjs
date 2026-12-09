// BOM consistency: the checks that keep the chain right without fixing it by hand
// (Matte, 2026-12-03; docs/BOM_CONSISTENCY.md).
//
// 1. Names above a renamed part: an assembly named after the part follows the new name.
// 2. Identical assemblies: two active assemblies with the same contents are one part twice.
// 3. Storefront keys against their family: a door key whose BOM lacks what every other
//    key of the same width (or the same handle) holds points at the wrong part.
//
// One file for portal-api, the browser (window.PortalBomConsistency) and the tests.

import { findLoose, suggestRename, suggestRenameLoose } from "./replace-part-core.mjs";

export { suggestRename };

/** Deepest walk below a key's target before giving up (cycles are refused by a trigger anyway). */
export const MAX_DEPTH = 30;
/** A family needs this many keys before an outlier means anything. */
export const MIN_FAMILY = 3;
/**
 * A part is expected in a family when at least this share of its keys reach it. Half, not
 * a clear majority: on 2026-12-03 the 580 mm keys were split 6 / 4 / 2 between three doors,
 * and only half reached the right one.
 */
export const EXPECTED_SHARE = 1 / 2;

/**
 * door_left_389mm_color_white_handle_knob_color_gold → parts of the key.
 * handleType is null for the old keys without one (handle_color_white).
 */
export function parseDoorKey(key) {
  const m = /^door_(left|right)_(\d+)mm_color_([a-z0-9]+)_handle(?:_([a-z]+))?_color_([a-z0-9]+)$/.exec(String(key || ""));
  if (!m) return null;
  return { side: m[1], width: m[2], color: m[3], handleType: m[4] || null, handleColor: m[5] };
}

/**
 * The families a key belongs to: its door (width and colour), and, when it names a handle
 * type, its handle (type and colour). Each family also says what varies inside it (`across`):
 * the handle within a door family, the door width within a handle family. A part is only
 * expected when keys from at least two of those values reach it, so a cut-out part, which
 * only cut-out keys hold, is never expected of a knob door, and a door, which only one width
 * holds, never of a handle. Keys without a handle type are the old cut-out keys.
 */
export function keyFamilies(sourceKey) {
  const k = parseDoorKey(sourceKey);
  if (!k) return [];
  const type = k.handleType || "cutout";
  const fams = [{ id: `door:${k.width}:${k.color}`, label: `${k.width} mm ${k.color} doors`, across: type }];
  if (k.handleType) fams.push({ id: `handle:${k.handleType}:${k.handleColor}`, label: `${k.handleColor} ${k.handleType} handles`, across: k.width });
  return fams;
}

/** Every part below `rootId` through active edges, the root included. edges: [{parent_id, child_id}]. */
export function partsBelow(rootId, childrenOf) {
  const seen = new Set([rootId]);
  let frontier = [rootId];
  for (let d = 0; frontier.length && d < MAX_DEPTH; d++) {
    const next = [];
    for (const id of frontier) for (const c of childrenOf.get(id) || []) {
      if (!seen.has(c)) { seen.add(c); next.push(c); }
    }
    frontier = next;
  }
  return seen;
}

export function childrenIndex(edges) {
  const idx = new Map();
  for (const e of edges || []) {
    if (!idx.has(e.parent_id)) idx.set(e.parent_id, []);
    idx.get(e.parent_id).push(e.child_id);
  }
  return idx;
}

/**
 * Keys that miss what the rest of their family holds.
 *
 * @param {Array<{id:string,source_type:string,source_key:string,target_component_id:string}>} mappings active
 * @param {Array<{parent_id:string,child_id:string}>} edges active
 * @param {Record<string,{id:string,name:string,part_number?:string}>} components
 * @returns {Array<{mapping_id,source_key,target,family,expected:Array<{id,name,part_number}>}>}
 */
export function keyOutliers(mappings, edges, components) {
  const kids = childrenIndex(edges);
  const below = new Map();
  const holds = (m) => {
    if (!below.has(m.target_component_id)) below.set(m.target_component_id, partsBelow(m.target_component_id, kids));
    return below.get(m.target_component_id);
  };
  const fams = new Map();
  for (const m of mappings || []) {
    if (m.source_type && m.source_type !== "door") continue;
    for (const f of keyFamilies(m.source_key)) {
      if (!fams.has(f.id)) fams.set(f.id, { label: f.label, keys: [] });
      fams.get(f.id).keys.push({ ...m, across: f.across });
    }
  }
  const out = [];
  for (const [, fam] of fams) {
    if (fam.keys.length < MIN_FAMILY) continue;
    const count = new Map();
    const spread = new Map();
    for (const m of fam.keys) for (const id of holds(m)) {
      if (id === m.target_component_id) continue;
      count.set(id, (count.get(id) || 0) + 1);
      if (!spread.has(id)) spread.set(id, new Set());
      spread.get(id).add(m.across);
    }
    const expected = [...count]
      .filter(([id, n]) => n >= fam.keys.length * EXPECTED_SHARE && n < fam.keys.length && spread.get(id).size >= 2)
      .map(([id]) => id);
    if (!expected.length) continue;
    for (const m of fam.keys) {
      const missing = expected.filter((id) => !holds(m).has(id));
      if (!missing.length) continue;
      const t = components[m.target_component_id] || { id: m.target_component_id, name: m.target_component_id };
      out.push({
        mapping_id: m.id,
        source_key: m.source_key,
        target: { id: t.id, name: t.name, part_number: t.part_number || null },
        family: fam.label,
        family_size: fam.keys.length,
        expected: missing.map((id) => {
          const c = components[id] || { id, name: id };
          return { id, name: c.name, part_number: c.part_number || null };
        }).sort((a, b) => a.name.localeCompare(b.name)),
      });
    }
  }
  return out.sort((a, b) => a.source_key.localeCompare(b.source_key) || a.family.localeCompare(b.family));
}

/** What an assembly holds, as one string: same contents, same fingerprint. */
export function contentsFingerprint(links) {
  return (links || [])
    .map((e) => [e.child_id, Number(e.quantity) || 0, e.fitting_stage || "", e.is_reference ? 1 : 0,
                 e.variant_condition ? JSON.stringify(e.variant_condition) : ""].join("|"))
    .sort()
    .join("\n");
}

/**
 * Active assemblies that hold exactly the same thing.
 *
 * @param {Array<{id,parent_id,child_id,quantity,fitting_stage,is_reference,variant_condition}>} edges active
 * @param {Record<string,{id,name,part_number,lifecycle_status}>} components
 * @param {Record<string,number>} [keyCounts] active storefront keys per component
 * @returns {Array<{assemblies: Array<{id,name,part_number,keys}>}>} groups of two or more, the one with most keys first
 */
export function identicalAssemblies(edges, components, keyCounts = {}) {
  const byParent = new Map();
  for (const e of edges || []) {
    if (!byParent.has(e.parent_id)) byParent.set(e.parent_id, []);
    byParent.get(e.parent_id).push(e);
  }
  const groups = new Map();
  for (const [pid, links] of byParent) {
    const c = components[pid];
    if (!c || (c.lifecycle_status && c.lifecycle_status !== "active")) continue;
    const fp = contentsFingerprint(links);
    if (!groups.has(fp)) groups.set(fp, []);
    groups.get(fp).push({ id: pid, name: c.name, part_number: c.part_number || null, keys: keyCounts[pid] || 0 });
  }
  // A generic and its own stocked variants hold the same parts while a variant group has one
  // member. They are not copies: merging them would take the stocked variant away (Matte 2026-12-09).
  const base = (id) => components[id]?.variant_of_id || id;
  return [...groups.values()]
    .filter((g) => new Set(g.map((a) => base(a.id))).size > 1)
    .map((g) => ({ assemblies: g.sort((a, b) => b.keys - a.keys || a.name.localeCompare(b.name)) }))
    .sort((a, b) => a.assemblies[0].name.localeCompare(b.assemblies[0].name));
}

/**
 * Assemblies above a renamed part whose names carry the old name, with the new name in its place.
 * ancestors: [{id,name,part_number,depth}]
 */
export function renameCascade(ancestors, oldName, newName) {
  return (ancestors || [])
    .map((a) => ({ ...a, suggested_name: suggestRenameLoose(a.name, [oldName], newName) }))
    .filter((a) => a.suggested_name)
    .sort((a, b) => (a.depth || 0) - (b.depth || 0) || a.name.localeCompare(b.name));
}

// ============================================================================
// Retired parts and names that no longer say what an assembly holds (Matte, 2026-12-05;
// docs/BOM_CONSISTENCY.md §4 and §7).
// ============================================================================

const RETIRED = new Set(["inactive", "replaced"]);
export const isRetired = (c) => !!c && RETIRED.has(c.lifecycle_status);

/**
 * Two kinds of link that should not be open:
 * - `in_live`: an active assembly still holds a retired part. Replace it, or reactivate the part.
 * - `retired_holding`: a retired part still holds open links. Since 0083 retiring closes them;
 *   older data, or a status set outside the trigger, can still have some. Fix: Close links.
 */
export function retiredLinks(edges, components) {
  const info = (id) => ({ id, name: components[id]?.name ?? id, part_number: components[id]?.part_number ?? null,
                          lifecycle_status: components[id]?.lifecycle_status ?? null });
  const inLive = new Map();
  const holding = new Map();
  for (const e of edges || []) {
    const p = components[e.parent_id];
    const c = components[e.child_id];
    if (isRetired(p)) {
      if (!holding.has(e.parent_id)) holding.set(e.parent_id, { ...info(e.parent_id), edge_ids: [] });
      holding.get(e.parent_id).edge_ids.push(e.id);
    } else if (isRetired(c)) {
      if (!inLive.has(e.child_id)) inLive.set(e.child_id, { part: info(e.child_id), assemblies: [] });
      inLive.get(e.child_id).assemblies.push(info(e.parent_id));
    }
  }
  const byName = (a, b) => a.name.localeCompare(b.name);
  return {
    in_live: [...inLive.values()].map((x) => ({ ...x, assemblies: x.assemblies.sort(byName) }))
      .sort((a, b) => byName(a.part, b.part)),
    retired_holding: [...holding.values()].sort(byName),
  };
}

/** Only assemblies named like this are expected to carry a part's name. */
export const NAMED_PREFIX = /^prepared\b/i;

/** Lower-case words of a text, without punctuation. */
const nameWords = (t) => String(t || "").toLowerCase().match(/[a-z0-9\u00c0-\u024f]+/g) || [];

/** Attribute keys whose value a name must say (a colour or a finish), as against a type such as door_type. */
const SAYS_VALUE = /colou?r|finish/;

/** The words a value can be written with in a name: its code ("chinchilla_grey") and its label ("Snow White"). */
function valueWords(key, value, labels) {
  const label = labels?.[key]?.[value] ?? "";
  return new Set([...nameWords(String(value).replace(/_/g, " ")), ...nameWords(label)]);
}

/**
 * Whether an assembly's name says that it holds `child` (Matte, 2026-12-08). Variant-aware:
 * a part's own attribute values (colour, door type, handle type) are left out of its name
 * before the loose match, so "Prepared M Left/Right Door - White - Black Bar Handle" holds
 * "M Left/Right Flat Door - White": the flat door type is said by the handle ending.
 * - A plain link must also have the part's colour or finish in the name (a White
 *   assembly holding a Cashmere door is still flagged).
 * - A family link (0085) holds every member on purpose: the generic name only has to
 *   say the member's name without its values ("Prepared L Left/Right Door").
 */
export function nameSays(parentName, child, { family = false, labels = {} } = {}) {
  const n = child?.name;
  if (!n || !parentName) return false;
  if (parentName.includes(n) || findLoose(parentName, n)) return true;
  const attrs = child.attributes && typeof child.attributes === "object" ? child.attributes : {};
  const strip = new Set();
  for (const [k, v] of Object.entries(attrs)) if (v != null) for (const w of valueWords(k, v, labels)) strip.add(w);
  if (!strip.size) return false;
  const base = nameWords(n).filter((w) => !strip.has(w));
  if (!base.length || !findLoose(parentName, base.join(" "))) return false;
  if (family) return true;
  const said = new Set(nameWords(parentName));
  return Object.entries(attrs).every(([k, v]) =>
    v == null || !SAYS_VALUE.test(k) || [...valueWords(k, v, labels)].some((w) => said.has(w)));
}

/**
 * Prepared assemblies whose name mentions none of the parts they hold, under any name those
 * parts have had (nameSays: the parts' attribute values aside, and a family link counts by
 * its members' shared name). When the name carries an earlier name of one of them, the
 * suggestion swaps in the part's name now (the ending, such as " - Gold Knob Handle", stays).
 *
 * @param {Array} edges active, family links walked as one link per member (plainEdges)
 * @param {Record<string,object>} components with `attributes`
 * @param {Record<string,string[]>} [pastNames] earlier names per component id
 * @param {Record<string,Record<string,string>>} [labels] attribute key → value → label
 */
export function nameMismatches(edges, components, pastNames = {}, labels = {}) {
  const kids = new Map();
  for (const e of edges || []) {
    if (e.variant) continue; // a stocked variant points at its generic; it is not held by it
    if (!kids.has(e.parent_id)) kids.set(e.parent_id, []);
    kids.get(e.parent_id).push({ id: e.child_id, family: !!e.family_group_id });
  }
  const out = [];
  for (const [pid, held] of kids) {
    const p = components[pid];
    if (!p || isRetired(p) || !NAMED_PREFIX.test(p.name || "")) continue;
    if (held.some((h) => nameSays(p.name, components[h.id], { family: h.family, labels }))) continue;
    const children = held.map((h) => h.id);
    let suggested = null;
    let because = null;
    for (const cid of children) {
      const now = components[cid]?.name;
      const s = now ? suggestRenameLoose(p.name, pastNames[cid] || [], now) : null;
      if (s) { suggested = s; because = { id: cid, name: now, part_number: components[cid]?.part_number ?? null }; break; }
    }
    out.push({
      id: pid, name: p.name, part_number: p.part_number ?? null,
      holds: [...new Set(children)].map((cid) => components[cid]?.name ?? cid).sort(),
      suggested_name: suggested, renamed_part: because,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// ============================================================================
// Keys that point at a retired part, and links with a condition the resolver ignores
// (Matte, 2026-12-05; docs/BOM_CONSISTENCY.md §8 and §9).
// ============================================================================

/**
 * Active keys whose target is inactive or replaced. Orders with the key still resolve to the
 * retired part. Fix: point the key at the part that replaced it (Replace everywhere moves keys).
 */
export function retiredTargets(mappings, components) {
  const out = [];
  for (const m of mappings || []) {
    const t = components[m.target_component_id];
    if (!isRetired(t)) continue;
    out.push({ mapping_id: m.id, source_type: m.source_type, source_key: m.source_key,
      target: { id: m.target_component_id, name: t.name ?? m.target_component_id, part_number: t.part_number ?? null,
                lifecycle_status: t.lifecycle_status } });
  }
  return out.sort((a, b) => a.source_key.localeCompare(b.source_key));
}

/**
 * Open links with a variant_condition. The planner resolver does not read conditions, so such a
 * link is always picked, whatever the order says. None existed on 2026-12-05.
 */
export function conditionalLinks(edges, components) {
  const name = (id) => components[id]?.name ?? id;
  return (edges || [])
    .filter((e) => e.variant_condition != null && String(e.variant_condition).trim() !== "" &&
      !(typeof e.variant_condition === "object" && !Array.isArray(e.variant_condition) && Object.keys(e.variant_condition).length === 0))
    .map((e) => ({ edge_id: e.id, parent: name(e.parent_id), child: name(e.child_id), condition: e.variant_condition }))
    .sort((a, b) => a.parent.localeCompare(b.parent) || a.child.localeCompare(b.child));
}

/**
 * Stocked variants that differ from their generic (0099, Matte 2026-12-09). A stocked
 * variant holds its generic's links, with the member of each variant group that its own
 * values pick. Orders take the variant off the shelf, so a difference changes what is
 * picked and built. Since 0099 every edit on a generic reaches its variants; this lists
 * what was left behind before, or done on a variant by hand. Fix: Match the generic
 * (variant_sync_from_generic). The order of the rows is not compared.
 *
 * @param {Array} links open bom_edges with child_id, child_group_id, quantity, fitting_stage, is_reference, sort_order
 * @param {Record<string,object>} components by id (attributes, variant_of_id, lifecycle_status)
 * @param {Array<{group_id,component_id}>} members
 * @param {Record<string,{name,attributes}>} groups by id
 * @returns {Array<{variant, generic, diffs: Array<{kind, part, from?, to?}>}>}
 *   kind: missing | extra | part (another part) | quantity | stage | in_the_box | no_member
 */
export function variantDrift(links, components, members, groups) {
  const byParent = new Map();
  for (const e of links || []) {
    if (!byParent.has(e.parent_id)) byParent.set(e.parent_id, []);
    byParent.get(e.parent_id).push(e);
  }
  const membersOf = new Map();
  for (const m of members || []) {
    if (!membersOf.has(m.group_id)) membersOf.set(m.group_id, []);
    membersOf.get(m.group_id).push(m.component_id);
  }
  const name = (id) => components[id]?.name ?? id;
  const pick = (groupId, variant) => {
    const keys = groups[groupId]?.attributes || [];
    const va = variant.attributes || {};
    if (!keys.every((k) => k in va)) return null;
    return (membersOf.get(groupId) || []).find((id) => {
      const c = components[id];
      return c && !isRetired(c) && keys.every((k) => String((c.attributes || {})[k]) === String(va[k]));
    }) || null;
  };
  // A child that varies is held as its own variant for the same values (0108).
  const variantsOf = new Map();
  for (const c of Object.values(components)) {
    if (c.variant_of_id && !isRetired(c)) variantsOf.set(c.variant_of_id, [...(variantsOf.get(c.variant_of_id) || []), c]);
  }
  const childPick = (childId, variant) => {
    const va = variant.attributes || {};
    const hit = (variantsOf.get(childId) || []).filter((c) => {
      const keys = Object.keys(c.attributes || {});
      return keys.length && keys.every((k) => String(c.attributes[k]) === String(va[k]));
    }).sort((a, b) => String(a.id).localeCompare(String(b.id)))[0];
    return hit ? hit.id : childId;
  };
  const stage = (s) => s || null;
  const out = [];
  for (const v of Object.values(components)) {
    if (!v.variant_of_id || isRetired(v)) continue;
    const gen = components[v.variant_of_id];
    if (!gen || isRetired(gen)) continue;
    const mine = [...(byParent.get(v.id) || [])];
    const used = new Set();
    const diffs = [];
    const sorted = [...(byParent.get(gen.id) || [])].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
    for (const g of sorted) {
      const expected = g.child_group_id ? pick(g.child_group_id, v) : childPick(g.child_id, v);
      const label = g.child_group_id ? (groups[g.child_group_id]?.name ?? "variant group") : name(g.child_id);
      if (g.child_group_id && !expected) diffs.push({ kind: "no_member", part: label });
      const fits = (e) => !used.has(e.id) && (g.child_id ? (e.child_id === g.child_id || components[e.child_id]?.variant_of_id === g.child_id) : (membersOf.get(g.child_group_id) || []).includes(e.child_id));
      const twin = mine.filter(fits).sort((a, b) => Number(b.sort_order === g.sort_order) - Number(a.sort_order === g.sort_order))[0];
      if (!twin) {
        if (expected) diffs.push({ kind: "missing", part: name(expected) });
        continue;
      }
      used.add(twin.id);
      const part = name(expected || twin.child_id);
      if (expected && twin.child_id !== expected) diffs.push({ kind: "part", part, from: name(twin.child_id), to: name(expected) });
      if (Number(twin.quantity) !== Number(g.quantity)) diffs.push({ kind: "quantity", part, from: Number(twin.quantity), to: Number(g.quantity) });
      if (stage(twin.fitting_stage) !== stage(g.fitting_stage)) diffs.push({ kind: "stage", part, from: stage(twin.fitting_stage), to: stage(g.fitting_stage) });
      if (!!twin.is_reference !== !!g.is_reference) diffs.push({ kind: "in_the_box", part, from: !!twin.is_reference, to: !!g.is_reference });
    }
    for (const e of mine) if (!used.has(e.id)) diffs.push({ kind: "extra", part: name(e.child_id) });
    if (diffs.length) {
      out.push({
        variant: { id: v.id, name: v.name, part_number: v.part_number ?? null },
        generic: { id: gen.id, name: gen.name, part_number: gen.part_number ?? null },
        diffs,
      });
    }
  }
  return out.sort((a, b) => a.variant.name.localeCompare(b.variant.name));
}
