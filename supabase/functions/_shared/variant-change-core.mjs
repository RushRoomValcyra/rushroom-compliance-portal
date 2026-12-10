// The Variants page, phase B: maintain the model (docs/PLANNER_MAPPINGS.md
// "Variants page, phase B"). Design: Claude Doc "Variants settings in the
// Gateway: design" (https://claude.ai/artifact/N6jcSxhjBgE336YVwuEDVj),
// decided by Matte 2026-12-06.
//
// Pure functions. One change at a time, each previewed end to end before it
// is saved: every live storefront key is resolved before and after the change
// with the resolver itself (contract v4), and the keys whose result changes
// are listed. The save recomputes the same preview and refuses when its
// fingerprint differs from the one the person saw, so nothing reaches an order
// line that was not on screen (the parity rule of 0086).
//
// Change kinds:
//   value_add            { attribute_key, value, label, sort_order? }      admin
//   value_update         { value_id, label?, sort_order?, retired? }      admin
//   part_attributes      { component_id, attributes }
//   family_create        { name, attributes }
//   family_attributes    { group_id, attributes }
//   family_add_member    { group_id, component_id }
//   family_remove_member { group_id, component_id }
//   mapping_all_colours  { mapping_id }
//
// Phase C (build with it), each saved by one database function (0087):
//   family_link_set      { parent_id, edge_id?, group_id, slot_sources, quantity?, fitting_stage? }
//                        a part link becomes a family link, a family link gets new
//                        sources, or a new family link is added
//   family_link_remove   { parent_id, edge_id }
//   make_variants        { generic_id, codes }
//                        stocked variants of a generic assembly: only the
//                        combinations ticked as stocked (Matte, Dec 7 decision 5,
//                        which replaces Dec 6 decision 4 "every colour at once").
//                        Without codes the preview lists the combinations and
//                        saves nothing. Colours come from the product families'
//                        offers (planned or active) where a family offers the
//                        attribute, else from the register.

import { resolvePlannerGraph } from "./planner-resolver-core.mjs";
import { preAssemblyEligibility } from "./assembly-inputs-core.mjs";
import {
  DEFAULT_HANDLE_TYPES, parseStorefrontKey, pickMember, resolveSlotValues, slotSourceProblems, variantCode,
} from "./variant-core.mjs";
import { FAMILY_ADMIN_KINDS, FAMILY_KINDS, applyFamilyChange } from "./family-change-core.mjs";

export const CHANGE_KINDS = [
  "value_add", "value_update", "part_attributes",
  "family_create", "family_attributes", "family_add_member", "family_remove_member",
  "mapping_all_colours",
  "family_link_set", "family_link_remove", "make_variants",
  ...FAMILY_KINDS,
];
/** Kinds that change the register or a family's colours: admins only (Matte, decision 1; Dec 7 decision 8). */
export const ADMIN_KINDS = new Set(["value_add", "value_update", ...FAMILY_ADMIN_KINDS]);

const RETIRED = new Set(["inactive", "replaced"]);
const WORD = /^[a-z][a-z_]*$/;
/** The key's tokens and the part attribute each one must agree with. */
const TOKEN_ROLE = { color: "panel_colour", handle_color: "handle_colour" };

const live = (c) => c && !RETIRED.has(c.lifecycle_status);
const clone = (rows) => ({
  mappings: rows.mappings.map((r) => ({ ...r })),
  components: rows.components.map((r) => ({ ...r, attributes: { ...(r.attributes || {}) } })),
  edges: rows.edges,
  groups: rows.groups.map((r) => ({ ...r, attributes: [...(r.attributes || [])] })),
  members: rows.members.map((r) => ({ ...r })),
  attributes: rows.attributes,
  values: rows.values.map((r) => ({ ...r })),
  families: rows.families || [],
  family_groups: rows.family_groups || [],
  offers: (rows.offers || []).map((r) => ({ ...r })),
});

/** What the resolver reads, from raw rows (the same shape loadVariantGraph builds). */
export function graphFromRows(rows) {
  const byId = new Map(rows.components.map((c) => [c.id, c]));
  const families = rows.groups.map((g) => ({
    id: g.id, name: g.name, attributes: g.attributes || [],
    members: rows.members.filter((m) => m.group_id === g.id).map((m) => byId.get(m.component_id))
      .filter(live).map((c) => ({ component_id: c.id, attributes: c.attributes || {} })),
  }));
  const handleAttr = rows.attributes.find((a) => a.key === "handle_type");
  const types = handleAttr ? rows.values.filter((v) => v.attribute_id === handleAttr.id).map((v) => v.value) : [];
  const preAssemblyIds = new Set(preAssemblyEligibility({ components: rows.components, edges: rows.edges }).keys());
  return {
    mappings: rows.mappings.filter((m) => m.is_active !== false),
    components: rows.components, edges: rows.edges, families,
    handleTypes: types.length ? types : DEFAULT_HANDLE_TYPES, preAssemblyIds,
  };
}

/** One key's result: builds (with its articles) or blocks (with why). */
export function keyResult(graph, key) {
  const r = resolvePlannerGraph({
    requirements: [{ source_type: key.source_type, source_key: key.source_key, quantity: 1 }],
    mappings: graph.mappings, components: graph.components, edges: graph.edges,
    maxDepth: 12, maxExpansions: 5000, contractVersion: 4,
    preAssemblyIds: graph.preAssemblyIds, families: graph.families, handleTypes: graph.handleTypes,
  });
  const blocks = (r.unresolved_requirements || []).map((u) => ({
    reason: u.reason, family_name: u.family_name ?? null, attributes: u.attributes ?? null,
  }));
  const articles = (r.bom_entries || []).map((e) => ({
    id: e.pim_component_id, part_number: e.part_number ?? null, name: e.component_name, quantity: Number(e.quantity),
  }));
  const signature = blocks.length
    ? "blocks:" + blocks.map((b) => `${b.reason}:${b.family_name ?? ""}:${variantCode(b.attributes || {})}`).sort().join("|")
    : "builds:" + articles.map((a) => `${a.id}x${a.quantity}`).sort().join("|");
  return { status: blocks.length ? "blocks" : "builds", blocks, articles, signature };
}

/** Parts in a result whose colour disagrees with the key's own tokens. */
export function wrongColours(graph, key, result) {
  const parsed = parseStorefrontKey(key.source_key, { handleTypes: graph.handleTypes });
  if (!parsed || result.status !== "builds") return [];
  const byId = new Map(graph.components.map((c) => [c.id, c]));
  // Only a part the key's colour picks can be in the wrong colour: a member of a
  // variant group that varies by the role. A part linked on its own keeps the colour
  // it was given on purpose (Matte 2026-12-06: drawer back and bottom stay white).
  const picked = new Set();
  for (const f of graph.families) for (const m of f.members) for (const r of f.attributes) picked.add(`${m.component_id}:${r}`);
  const out = [];
  for (const a of result.articles) {
    const attrs = byId.get(a.id)?.attributes || {};
    for (const [token, role] of Object.entries(TOKEN_ROLE)) {
      const want = parsed.attributes[token];
      if (want && attrs[role] && attrs[role] !== want && picked.has(`${a.id}:${role}`)) out.push({ id: a.id, name: a.name, role, has: attrs[role], key_wants: want });
    }
  }
  return out;
}

const memberCode = (c, attrs) => variantCode(c?.attributes || {}, attrs);

/** Members of a family that would share one combination, by code. */
function clashes(rows, group) {
  const byId = new Map(rows.components.map((c) => [c.id, c]));
  const seen = new Map();
  const out = [];
  if (!(group.attributes || []).length) return out;
  for (const m of rows.members.filter((x) => x.group_id === group.id)) {
    const c = byId.get(m.component_id);
    const code = memberCode(c, group.attributes);
    if (seen.has(code)) out.push(`${seen.get(code).name} and ${c?.name ?? m.component_id} have the same ${code.replace(/;/g, ", ")}`);
    else seen.set(code, c || { name: m.component_id });
  }
  return out;
}

function missingFamilyAttributes(rows, group) {
  const byId = new Map(rows.components.map((c) => [c.id, c]));
  const out = [];
  for (const m of rows.members.filter((x) => x.group_id === group.id)) {
    const c = byId.get(m.component_id);
    for (const k of group.attributes || []) {
      if (!(c?.attributes && k in c.attributes)) out.push(`${c?.name ?? m.component_id} has no ${k} yet`);
    }
  }
  return out;
}

function registerProblems(rows, attrs, { allowRetired = {} } = {}) {
  const out = [];
  for (const [k, v] of Object.entries(attrs || {})) {
    const a = rows.attributes.find((x) => x.key === k);
    if (!a) { out.push(`${k} is not in the attribute register`); continue; }
    if (typeof v !== "string" || !WORD.test(v)) { out.push(`${k} must be a value from the register`); continue; }
    const val = rows.values.find((x) => x.attribute_id === a.id && x.value === v);
    if (!val) out.push(`${v} is not a value of ${k}`);
    else if (val.retired_at && allowRetired[k] !== v) out.push(`${v} is retired`);
  }
  return out;
}

/**
 * The change applied to a copy of the rows, with the reasons it would be
 * refused. Also returns `writes`, the database rows the save makes, so the
 * handler only carries them out. Never touches the input.
 */
export function applyVariantChange(input, change) {
  const rows = clone(input);
  const problems = [];
  const notes = [];
  let writes = [];
  let variants = null;
  let familyPlan = null;
  const kind = change?.kind;
  const byId = new Map(rows.components.map((c) => [c.id, c]));
  const groupOf = (id) => rows.groups.find((g) => g.id === id);

  if (kind === "value_add") {
    const a = rows.attributes.find((x) => x.key === change.attribute_key);
    const value = String(change.value ?? "").trim();
    const label = String(change.label ?? "").trim();
    if (!a) problems.push(`${change.attribute_key} is not in the attribute register`);
    if (!WORD.test(value)) problems.push("The value is lower case letters and _ only (the storefront's token, e.g. cashmere)");
    if (!label) problems.push("Give the value a label");
    if (a && rows.values.some((v) => v.attribute_id === a.id && v.value === value)) problems.push(`${value} is already a value of ${a.key}`);
    if (!problems.length) {
      const row = { id: `new:${value}`, attribute_id: a.id, value, label, sort_order: Number(change.sort_order) || 0, retired_at: null };
      rows.values.push(row);
      writes = [{ table: "variant_attribute_values", op: "insert", row: { attribute_id: a.id, value, label, sort_order: row.sort_order } }];
      const fams = rows.groups.filter((g) => (g.attributes || []).includes(a.key));
      notes.push(fams.length
        ? `${fams.length} variant group${fams.length === 1 ? " varies" : "s vary"} by ${a.key}. None has an article in ${label} yet: Coverage shows the gaps.`
        : `No variant group varies by ${a.key} yet.`);
    }
  } else if (kind === "value_update") {
    const v = rows.values.find((x) => x.id === change.value_id);
    if (!v) problems.push("Value not found");
    else {
      const a = rows.attributes.find((x) => x.id === v.attribute_id);
      const patch = {};
      if (change.label !== undefined) {
        const label = String(change.label ?? "").trim();
        if (!label) problems.push("Give the value a label"); else patch.label = label;
      }
      if (change.sort_order !== undefined) patch.sort_order = Number(change.sort_order) || 0;
      if (change.retired !== undefined) {
        const retire = !!change.retired;
        if (retire && !v.retired_at) {
          const users = rows.components.filter((c) => live(c) && c.attributes?.[a.key] === v.value);
          if (users.length) problems.push(`${users.length} active part${users.length === 1 ? "" : "s"} carry ${v.value}: ${users.slice(0, 5).map((c) => c.name).join(", ")}${users.length > 5 ? " …" : ""}. Change their ${a.key} or retire them first.`);
          const fixed = rows.edges.filter((e) => e.child_group_id && Object.values(e.slot_sources || {}).some((s) => s && s.fixed === v.value));
          if (fixed.length) problems.push(`${fixed.length} variant group link${fixed.length === 1 ? "" : "s"} fix ${a.key} to ${v.value}`);
          patch.retired_at = "now";
        } else if (!retire && v.retired_at) patch.retired_at = null;
      }
      if (!Object.keys(patch).length) problems.push("Nothing to change");
      if (!problems.length) {
        Object.assign(v, patch.retired_at === "now" ? { ...patch, retired_at: "retired" } : patch);
        writes = [{ table: "variant_attribute_values", op: "update", id: v.id, patch }];
      }
    }
  } else if (kind === "part_attributes") {
    const c = byId.get(change.component_id);
    const attrs = change.attributes && typeof change.attributes === "object" && !Array.isArray(change.attributes) ? change.attributes : null;
    if (!c) problems.push("Part not found");
    else if (!attrs) problems.push("attributes must be an object");
    else {
      const clean = Object.fromEntries(Object.entries(attrs).filter(([, v]) => v !== "" && v != null));
      // A retired value the part already carries may stay; a new one may not.
      problems.push(...registerProblems(rows, clean, { allowRetired: c.attributes || {} }));
      if (c.variant_of_id && !Object.keys(clean).length) problems.push(`${c.name} is a stocked variant: it needs the combination it holds`);
      if (c.variant_of_id && rows.components.some((o) => o.id !== c.id && o.variant_of_id === c.variant_of_id && variantCode(o.attributes || {}) === variantCode(clean))) {
        problems.push("Another stocked variant of the same assembly already has these values");
      }
      if (variantCode(clean) === variantCode(c.attributes || {})) problems.push("Nothing to change");
      c.attributes = clean;
      for (const g of rows.groups.filter((g) => rows.members.some((m) => m.group_id === g.id && m.component_id === c.id))) {
        problems.push(...missingFamilyAttributes(rows, g).filter((p) => p.startsWith(c.name)).map((p) => `${g.name}: ${p}`));
        problems.push(...clashes(rows, g).map((p) => `${g.name}: ${p}`));
      }
      if (!problems.length) writes = [{ table: "bom_components", op: "update", id: c.id, patch: { attributes: clean }, history: { component: input.components.find((x) => x.id === c.id), before: input.components.find((x) => x.id === c.id)?.attributes || {}, after: clean } }];
    }
  } else if (kind === "family_create" || kind === "family_attributes") {
    const attrs = Array.isArray(change.attributes) ? [...new Set(change.attributes.map(String))] : null;
    if (!attrs || !attrs.length) problems.push("Choose at least one attribute the variant group varies by");
    for (const k of attrs || []) if (!rows.attributes.some((a) => a.key === k)) problems.push(`${k} is not in the attribute register`);
    if (kind === "family_create") {
      const name = String(change.name ?? "").trim();
      if (!name) problems.push("Give the variant group a name");
      if (rows.groups.some((g) => g.name.toLowerCase() === name.toLowerCase())) problems.push(`A variant group named ${name} exists`);
      if (!problems.length) {
        rows.groups.push({ id: `new:${name}`, name, attributes: attrs });
        writes = [{ table: "component_variant_groups", op: "insert", row: { name, attributes: attrs, variant_attribute: attrs.join(", ") } }];
      }
    } else {
      const g = groupOf(change.group_id);
      if (!g) problems.push("Variant group not found");
      else {
        if (attrs && variantCode(Object.fromEntries(attrs.map((k) => [k, 1]))) === variantCode(Object.fromEntries((g.attributes || []).map((k) => [k, 1])))) problems.push("Nothing to change");
        const used = rows.edges.filter((e) => e.child_group_id === g.id);
        if (used.length) problems.push(`${used.length} assembl${used.length === 1 ? "y links" : "ies link"} this variant group with a source per attribute; change the links first`);
        g.attributes = attrs || [];
        problems.push(...missingFamilyAttributes(rows, g), ...clashes(rows, g));
        if (!problems.length) writes = [{ table: "component_variant_groups", op: "update", id: g.id, patch: { attributes: attrs, variant_attribute: attrs.join(", ") } }];
      }
    }
  } else if (kind === "family_add_member") {
    const g = groupOf(change.group_id);
    const c = byId.get(change.component_id);
    if (!g) problems.push("Variant group not found");
    if (!c) problems.push("Part not found");
    if (g && c) {
      if (!live(c)) problems.push(`${c.name} is ${c.lifecycle_status}`);
      if (rows.members.some((m) => m.group_id === g.id && m.component_id === c.id)) problems.push(`${c.name} is already in ${g.name}`);
      if (!(g.attributes || []).length) problems.push(`${g.name} varies by nothing yet`);
      rows.members.push({ id: `new:${c.id}`, group_id: g.id, component_id: c.id });
      problems.push(...missingFamilyAttributes(rows, g).filter((p) => p.startsWith(c.name)), ...clashes(rows, g));
      if (!problems.length) {
        const sort = 10 * (rows.members.filter((m) => m.group_id === g.id).length);
        writes = [{ table: "component_variant_members", op: "insert", row: { group_id: g.id, component_id: c.id, variant_value: "", sort_order: sort } }];
      }
    }
  } else if (kind === "family_remove_member") {
    const g = groupOf(change.group_id);
    const m = rows.members.find((x) => x.group_id === change.group_id && x.component_id === change.component_id);
    if (!g) problems.push("Variant group not found");
    if (!m) problems.push("Not a member of this variant group");
    if (g && m) {
      rows.members = rows.members.filter((x) => x !== m);
      writes = [{ table: "component_variant_members", op: "delete", match: { group_id: g.id, component_id: m.component_id } }];
    }
  } else if (kind === "mapping_all_colours") {
    const m = rows.mappings.find((x) => x.id === change.mapping_id && x.is_active !== false);
    const handleTypes = graphFromRows(input).handleTypes;
    if (!m) problems.push("Active mapping not found");
    else if ((m.match ?? "exact") !== "exact") problems.push("This mapping already covers all colours");
    else {
      const parsed = parseStorefrontKey(m.source_key, { handleTypes });
      if (!parsed || parsed.base === m.source_key) problems.push("This key carries no colour or handle, so there is nothing to widen");
      else {
        const base = parsed.base;
        const other = rows.mappings.find((x) => x.is_active !== false && x.match === "base" && x.source_type === m.source_type && x.source_key === base);
        if (other && other.target_component_id !== m.target_component_id) problems.push(`${base} is already mapped for all colours to another assembly`);
        const covered = rows.mappings.filter((x) => x.is_active !== false && (x.match ?? "exact") === "exact" && x.id !== m.id && x.source_type === m.source_type && parseStorefrontKey(x.source_key, { handleTypes })?.base === base);
        if (covered.length) notes.push(`${covered.length} other colour${covered.length === 1 ? " keeps its" : "s keep their"} own mapping (an exact mapping wins): ${covered.slice(0, 4).map((x) => x.source_key).join(", ")}${covered.length > 4 ? " …" : ""}`);
        m.is_active = false;
        if (!other) rows.mappings.push({ ...m, id: `new:${base}`, source_key: base, match: "base", is_active: true });
        if (!problems.length) writes = [
          { table: "planner_mappings", op: "supersede", id: m.id },
          ...(other ? [] : [{ table: "planner_mappings", op: "insert_base", row: { source_type: m.source_type, source_key: base, match: "base", target_component_id: m.target_component_id, quantity_rule: m.quantity_rule, fixed_quantity: m.fixed_quantity, supersedes_id: m.id } }]),
        ];
        rows.base_key = base;
      }
    }
  } else if (kind === "family_link_set") {
    const parent = byId.get(change.parent_id);
    const g = groupOf(change.group_id);
    const old = change.edge_id ? rows.edges.find((e) => e.id === change.edge_id) : null;
    if (!live(parent)) problems.push("The assembly was not found or is retired");
    else if (!g) problems.push("Choose a variant group");
    else if (change.edge_id && (!old || old.parent_id !== parent.id)) problems.push("The link was not found under this assembly. Open it again.");
    else {
      if (!g.attributes.length) problems.push(`${g.name} varies by nothing yet. Choose what it varies by on the Variant groups tab.`);
      problems.push(...slotSourceProblems(g.attributes, change.slot_sources, registerSets(rows)));
      for (const [attr, s] of Object.entries(change.slot_sources || {})) {
        if (s?.parent && !rows.attributes.some((a) => a.key === s.parent)) problems.push(`${attr}: ${s.parent} is not in the attribute register`);
      }
      const quantity = change.quantity == null || change.quantity === "" ? Number(old?.quantity ?? 1) : Number(change.quantity);
      if (!(quantity > 0)) problems.push("The quantity must be more than zero");
      const condition = old?.variant_condition ?? null;
      if (condition == null && rows.edges.some((e) => e.parent_id === parent.id && e.child_group_id === g.id && e.id !== old?.id && e.variant_condition == null)) {
        problems.push(`${parent.name} already links ${g.name}. Edit that link instead.`);
      }
      const above = ancestorsOf(rows, parent.id);
      const loop = rows.members.filter((m) => m.group_id === g.id).map((m) => byId.get(m.component_id)).find((c) => c && above.has(c.id));
      if (loop) problems.push(`${loop.name} is in ${g.name} and sits above ${parent.name}: that would make a loop`);
      const members = rows.members.filter((m) => m.group_id === g.id && live(byId.get(m.component_id)));
      if (!members.length) notes.push(`${g.name} has no members yet, so every key through ${parent.name} would wait for one`);
      const stage = change.fitting_stage === undefined ? (old?.fitting_stage ?? null) : (change.fitting_stage || null);
      if (!problems.length) {
        // In the old link's place: the resolver walks links in order.
        const link = {
          id: `new:${parent.id}:${g.id}`, parent_id: parent.id, child_id: null, child_group_id: g.id,
          slot_sources: change.slot_sources, variant_condition: condition, quantity, fitting_stage: stage,
        };
        rows.edges = old ? rows.edges.map((e) => (e.id === old.id ? link : e)) : [...rows.edges, link];
        writes = [{ op: "rpc", fn: "variant_set_family_link", args: {
          p_parent: parent.id, p_edge: old?.id ?? null, p_group: g.id, p_sources: change.slot_sources,
          p_quantity: quantity, p_stage: change.fitting_stage === undefined ? null : (change.fitting_stage || ""),
        } }];
      }
    }
  } else if (kind === "family_link_remove") {
    const parent = byId.get(change.parent_id);
    const old = rows.edges.find((e) => e.id === change.edge_id);
    if (!parent) problems.push("The assembly was not found");
    else if (!old || old.parent_id !== parent.id || !old.child_group_id) problems.push("The variant group link was not found under this assembly. Open it again.");
    else {
      rows.edges = rows.edges.filter((e) => e.id !== old.id);
      writes = [{ op: "rpc", fn: "variant_set_family_link", args: {
        p_parent: parent.id, p_edge: old.id, p_group: null, p_sources: null, p_quantity: null, p_stage: null,
      } }];
    }
  } else if (kind === "make_variants") {
    const plan = planVariants(rows, change.generic_id);
    problems.push(...plan.problems);
    // Stocked combinations only (Dec 7, decision 5): the person ticks them.
    const wanted = new Set(Array.isArray(change.codes) ? change.codes.map(String) : []);
    for (const c of wanted) {
      const v = plan.variants.find((x) => x.code === c);
      if (!v) problems.push(`${c.replace(/;/g, ", ")} is not a combination this assembly makes`);
      else if (v.exists) problems.push(`${v.existing.part_number || v.existing.name} already holds ${c.replace(/;/g, ", ")}`);
      else if (v.retired) problems.push(`${v.retired.part_number || v.retired.name} holds ${c.replace(/;/g, ", ")} and is retired. Set it active again instead of making a second one.`);
    }
    const make = plan.variants.filter((v) => !v.exists && wanted.has(v.code));
    if (!plan.problems.length && !problems.length && !make.length) {
      problems.push(plan.variants.every((v) => v.exists)
        ? "Nothing to make: every combination already has a variant"
        : "Tick the combinations you stock. Make variants makes only those.");
    }
    if (plan.missing.length) {
      notes.push(`${plan.missing.length} combination${plan.missing.length === 1 ? " waits" : "s wait"} for a group member, so no variant is made for ${plan.missing.length === 1 ? "it" : "them"}`);
    }
    if (plan.stray.length) notes.push(`${plan.stray.length} existing variant${plan.stray.length === 1 ? " holds a combination" : "s hold combinations"} the variant groups no longer make`);
    const gen = byId.get(change.generic_id);
    const also = [];
    if (!problems.length) {
      const own = rows.edges.filter((e) => e.parent_id === gen.id);
      for (const v of make) {
        const id = `new:${v.code}`;
        rows.components.push({
          id, part_number: null, name: v.name, type: gen.type ?? "sub_assembly", unit_of_measure: gen.unit_of_measure ?? "ea",
          lifecycle_status: "active", is_stocked: gen.type !== "phantom_assembly", attributes: { ...v.attributes }, variant_of_id: gen.id,
        });
        for (const e of own) {
          rows.edges.push({
            id: `${id}:${e.id}`, parent_id: id, child_id: e.child_group_id ? v.picks[e.id] : childVariant(rows, e.child_id, v.attributes, problems, also), child_group_id: null,
            slot_sources: null, variant_condition: null, quantity: e.quantity, fitting_stage: e.fitting_stage ?? null,
          });
        }
      }
      writes = [{ op: "rpc", fn: "variant_make_variants", args: {
        p_generic: gen.id, p_variants: make.map((v) => ({ name: v.name, attributes: v.attributes, picks: v.picks })),
      } }];
    }
    if (also.length) notes.push(`Also makes ${also.join(", ")}`);
    variants = { ...plan, make: make.map((v) => v.code), also };
  } else if (FAMILY_KINDS.includes(kind)) {
    const r = applyFamilyChange(rows, change);
    problems.push(...r.problems); notes.push(...r.notes); writes = r.writes;
    familyPlan = r.family_plan;
  } else {
    problems.push(`Unknown change: ${kind}`);
  }
  return { rows, problems: [...new Set(problems)], notes, writes, variants, family: familyPlan };
}

/** FNV-1a over a string: the preview's fingerprint. */
export function fingerprint(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
}

/** attribute key → Set of its values that are not retired. */
function registerSets(rows) {
  const out = new Map();
  for (const a of rows.attributes) {
    out.set(a.key, new Set(rows.values.filter((v) => v.attribute_id === a.id && !v.retired_at).map((v) => v.value)));
  }
  return out;
}

function valueLabel(rows, key, value) {
  const a = rows.attributes.find((x) => x.key === key);
  const v = a && rows.values.find((x) => x.attribute_id === a.id && x.value === value);
  return v?.label || value;
}

/** Every assembly above `id` (through part links and family links). */
function ancestorsOf(rows, id) {
  const seen = new Set([id]);
  const queue = [id];
  while (queue.length) {
    const node = queue.shift();
    const groups = new Set(rows.members.filter((m) => m.component_id === node).map((m) => m.group_id));
    for (const e of rows.edges) {
      if ((e.child_id === node || (e.child_group_id && groups.has(e.child_group_id))) && !seen.has(e.parent_id)) {
        seen.add(e.parent_id); queue.push(e.parent_id);
      }
    }
  }
  return seen;
}

/**
 * attribute → Set of values offered (planned or active) by the product
 * families that use any of these variant groups. An attribute no such family
 * offers is left out, so the caller falls back to the register.
 */
export function offeredForGroups(rows, groupIds) {
  const fams = new Set((rows.family_groups || []).filter((fg) => groupIds.includes(fg.group_id)).map((fg) => fg.family_id));
  const out = new Map();
  if (!fams.size) return out;
  const attrKey = new Map((rows.attributes || []).map((a) => [a.id, a.key]));
  const valueOf = new Map((rows.values || []).map((v) => [v.id, v]));
  const seen = new Map();   // attribute → values in any status (the family speaks for it)
  for (const o of rows.offers || []) {
    if (!fams.has(o.family_id)) continue;
    const v = valueOf.get(o.attribute_value_id);
    const k = v && attrKey.get(v.attribute_id);
    if (!k) continue;
    if (!seen.has(k)) seen.set(k, new Set());
    if ((o.status === "planned" || o.status === "active") && !v.retired_at) seen.get(k).add(v.value);
  }
  for (const [k, set] of seen) out.set(k, set);
  return out;
}

const familyLinksOf = (rows, id) => rows.edges.filter((e) => e.parent_id === id && e.child_group_id);

/**
 * A generic's child as a variant with `attrs` holds it (0108,
 * variant_child_materialise): the child's live variant for those values; a new
 * one, added to `rows`, when the child varies and has none; else the child.
 */
function childVariant(rows, childId, attrs, problems, made) {
  const has = rows.components.filter((c) => c.variant_of_id === childId && live(c)).find((c) => {
    const keys = Object.keys(c.attributes || {});
    return keys.length && keys.every((k) => String(c.attributes[k]) === String(attrs[k]));
  });
  if (has) return has.id;
  const links = familyLinksOf(rows, childId);
  if (!links.length) return childId;
  const child = rows.components.find((c) => c.id === childId);
  const groupOf = (e) => rows.groups.find((g) => g.id === e.child_group_id);
  const keys = [...new Set(links.flatMap((e) => groupOf(e)?.attributes || []))].sort();
  if (keys.some((k) => !(k in attrs))) { problems.push(`${child.name} varies by more than its holder does. Make its variants first.`); return childId; }
  const own = Object.fromEntries(keys.map((k) => [k, attrs[k]]));
  const label = keys.map((k) => valueLabel(rows, k, own[k])).join(" ");
  const id = `new:${childId}:${variantCode(own)}`;
  rows.components.push({
    id, part_number: null, name: `${child.name} - ${label}`, type: child.type ?? "sub_assembly", unit_of_measure: child.unit_of_measure ?? "ea",
    lifecycle_status: "active", is_stocked: child.type !== "phantom_assembly", attributes: own, variant_of_id: childId,
  });
  made.push(`${child.name} - ${label}`);
  const byId = new Map(rows.components.map((c) => [c.id, c]));
  for (const e of rows.edges.filter((x) => x.parent_id === childId)) {
    let pick;
    if (e.child_group_id) {
      const g = groupOf(e);
      const members = rows.members.filter((m) => m.group_id === g.id).map((m) => byId.get(m.component_id)).filter(live)
        .map((c) => ({ component_id: c.id, attributes: c.attributes || {} }));
      pick = pickMember(members, g.attributes, own)?.component_id ?? null;
      if (!pick) { problems.push(`${g.name} has no article in ${label} for ${child.name}. Create the missing articles first.`); continue; }
    } else {
      pick = childVariant(rows, e.child_id, own, problems, made);
    }
    rows.edges.push({
      id: `${id}:${e.id}`, parent_id: id, child_id: pick, child_group_id: null, slot_sources: null,
      variant_condition: null, quantity: e.quantity, fitting_stage: e.fitting_stage ?? null,
    });
  }
  return id;
}

/**
 * What Make variants would make for one generic assembly: every combination
 * the key tokens (and the parent's attributes) can give its family links,
 * resolved with the resolver's own rules, one entry per distinct combination.
 *
 * Returns { problems, variants: [{ code, attributes, picks, name, exists, existing }],
 *           missing: [{ family, attributes }], stray: [existing variants no combination makes] }
 */
export function planVariants(rows, genericId) {
  const problems = [];
  const gen = rows.components.find((c) => c.id === genericId);
  if (!live(gen)) return { problems: ["The assembly was not found or is retired"], variants: [], missing: [], stray: [] };
  const links = familyLinksOf(rows, gen.id);
  if (!links.length) return { problems: [`${gen.name} holds no variant group, so it has no variants. Link a variant group first.`], variants: [], missing: [], stray: [] };
  const own = rows.edges.filter((e) => e.parent_id === gen.id);
  if (own.some((e) => e.variant_condition != null)) {
    problems.push(`${gen.name} has links with a condition; a stocked variant cannot hold a condition`);
  }
  for (const e of own.filter((x) => x.child_id)) {
    const child = rows.components.find((c) => c.id === e.child_id);
    // A child that varies is held as its own variant for the same values (0108),
    // so it may vary only by what this assembly's own groups already decide.
    const own_keys = new Set(links.flatMap((l) => rows.groups.find((g) => g.id === l.child_group_id)?.attributes || []));
    const child_keys = child ? familyLinksOf(rows, child.id).flatMap((l) => rows.groups.find((g) => g.id === l.child_group_id)?.attributes || []) : [];
    if (child_keys.some((k) => !own_keys.has(k))) {
      problems.push(`${gen.name} holds ${child.name}, which varies by more than ${gen.name} does. Make its variants first.`);
    }
  }
  const register = registerSets(rows);
  const groups = new Map(rows.groups.map((g) => [g.id, g]));
  const byId = new Map(rows.components.map((c) => [c.id, c]));
  const membersOf = (gid) => rows.members.filter((m) => m.group_id === gid).map((m) => byId.get(m.component_id))
    .filter(live).map((c) => ({ component_id: c.id, attributes: c.attributes || {} }));

  // The dimensions: the key's tokens the links read, and the parent's attributes.
  const direct = new Map();   // token → attributes it feeds straight
  const byRule = new Map();   // token → attributes a rule feeds from it
  const parentAttrs = new Set();
  const addTo = (m, k, v) => m.set(k, [...(m.get(k) || []), v]);
  const ruleTokens = { door_type_from_handle: ["handle_type"], grip_from_handle: ["handle_type", "handle_color"] };
  for (const e of links) {
    for (const [attr, s] of Object.entries(e.slot_sources || {})) {
      if (s?.key) addTo(direct, s.key, attr);
      else if (s?.rule) for (const t of ruleTokens[s.rule] || []) addTo(byRule, t, attr);
      else if (s?.parent) parentAttrs.add(s.parent);
    }
  }
  // The colours a product family offers (planned or active), where a family
  // that uses these groups offers the attribute at all; else the register.
  const offered = offeredForGroups(rows, links.map((e) => e.child_group_id));
  const values = (attr) => [...(offered.get(attr) || register.get(attr) || [])];
  const dims = [];
  for (const token of new Set([...direct.keys(), ...byRule.keys()])) {
    let domain;
    if (direct.has(token)) domain = [...new Set(direct.get(token).flatMap(values))];
    else if (token === "handle_type") domain = [...values("handle_type"), null];
    else domain = [...new Set([...(byRule.get(token) || []).flatMap(values), ...values("handle_colour")]), null];
    dims.push({ kind: "key", name: token, domain });
  }
  for (const attr of parentAttrs) dims.push({ kind: "parent", name: attr, domain: values(attr) });
  const size = dims.reduce((n, d) => n * Math.max(d.domain.length, 1), 1);
  if (size > 5000) return { problems: [...problems, `${gen.name} has ${size} combinations to try; that is too many`], variants: [], missing: [], stray: [] };

  const order = [];
  for (const e of links) for (const a of groups.get(e.child_group_id)?.attributes || []) if (!order.includes(a)) order.push(a);
  const found = new Map();
  const missing = new Map();
  const walk = (i, key, parent) => {
    if (i < dims.length) {
      const d = dims[i];
      for (const v of d.domain) {
        const k = { ...key }; const p = { ...parent };
        if (v != null) (d.kind === "key" ? k : p)[d.name] = v;
        walk(i + 1, k, p);
      }
      return;
    }
    const attributes = {}; const picks = {};
    for (const e of links) {
      const g = groups.get(e.child_group_id);
      if (!g) return;
      const { values: vals, missing: gap } = resolveSlotValues(g.attributes, e.slot_sources, { key, parent });
      if (gap.length) return;   // this combination of tokens is not a key the family reads
      const m = pickMember(membersOf(g.id), g.attributes, vals);
      if (!m) { missing.set(`${g.id}:${variantCode(vals)}`, { family: g.name, attributes: vals }); return; }
      picks[e.id] = m.component_id;
      Object.assign(attributes, vals);
    }
    const code = variantCode(attributes);
    if (!found.has(code)) found.set(code, { code, attributes, picks });
  };
  walk(0, {}, {});

  const existing = rows.components.filter((c) => c.variant_of_id === gen.id && live(c));
  // A retired variant still holds its combination (one article per combination, 0085):
  // it is set active again, never made a second time.
  const retiredVariants = rows.components.filter((c) => c.variant_of_id === gen.id && !live(c));
  const variants = [...found.values()].map((v) => {
    const have = existing.find((c) => variantCode(c.attributes || {}) === v.code);
    const gone = have ? null : retiredVariants.find((c) => variantCode(c.attributes || {}) === v.code);
    const ordered = Object.fromEntries(order.filter((a) => a in v.attributes).map((a) => [a, v.attributes[a]]));
    const name = `${gen.name} - ${Object.entries(ordered).map(([a, x]) => valueLabel(rows, a, x)).join(" ")}`;
    return { ...v, attributes: ordered, name, exists: !!have, existing: have ? { id: have.id, part_number: have.part_number ?? null, name: have.name } : null,
      retired: gone ? { id: gone.id, part_number: gone.part_number ?? null, name: gone.name } : null };
  }).sort((a, b) => a.code.localeCompare(b.code));
  const made = new Set(variants.map((v) => v.code));
  const stray = existing.filter((c) => !made.has(variantCode(c.attributes || {})))
    .map((c) => ({ id: c.id, part_number: c.part_number ?? null, name: c.name, attributes: c.attributes || {} }));
  return { problems, variants, missing: [...missing.values()], stray };
}

/**
 * The preview: every live key resolved before and after. Lists only the keys
 * whose result changes, and refuses a change that would give any key a part in
 * a colour the key did not ask for.
 *
 * @param rows   { mappings, components, edges, groups, members, attributes, values }
 * @param change one of CHANGE_KINDS
 * @param keys   [{ source_type, source_key }] the live storefront keys
 */
export function previewVariantChange({ rows, change, keys = [] }) {
  const applied = applyVariantChange(rows, change);
  const before = graphFromRows(rows);
  const after = graphFromRows(applied.rows);
  const all = new Map(keys.map((k) => [`${k.source_type}:${k.source_key}`, k]));
  const changed = [];
  const sigs = [];
  const counts = { checked: all.size, same: 0, now_builds: 0, now_blocks: 0, changes: 0, recoloured: 0, wrong_colour: 0 };
  for (const k of all.values()) {
    const b = keyResult(before, k);
    const a = keyResult(after, k);
    // The same parts can still change colour when a part is re-coloured.
    const wrongBefore = new Set(wrongColours(before, k, b).map((w) => `${w.id}:${w.role}`));
    const wrong = wrongColours(after, k, a).filter((w) => !wrongBefore.has(`${w.id}:${w.role}`));
    if (a.signature === b.signature && !wrong.length) { counts.same++; continue; }
    const effect = a.signature === b.signature ? "recoloured"
      : b.status === "blocks" && a.status === "builds" ? "now_builds"
      : b.status === "builds" && a.status === "blocks" ? "now_blocks" : "changes";
    counts[effect]++;
    if (wrong.length) counts.wrong_colour++;
    const gone = new Set(b.articles.map((x) => x.id));
    const kept = new Set(a.articles.map((x) => x.id));
    sigs.push([k.source_type, k.source_key, a.signature]);
    changed.push({
      source_type: k.source_type, source_key: k.source_key, effect,
      before: { status: b.status, blocks: b.blocks },
      after: { status: a.status, blocks: a.blocks },
      added: a.articles.filter((x) => !gone.has(x.id)),
      removed: b.articles.filter((x) => !kept.has(x.id)),
      wrong_colour: wrong,
    });
  }
  changed.sort((x, y) => `${x.effect}:${x.source_key}`.localeCompare(`${y.effect}:${y.source_key}`));
  const problems = [...applied.problems];
  if (counts.wrong_colour) problems.push(`${counts.wrong_colour} key${counts.wrong_colour === 1 ? " would get a part" : "s would get parts"} in another colour than the key asks for`);
  const print = fingerprint(JSON.stringify({
    change: { ...change },
    problems,
    keys: sigs.sort((x, y) => `${x[0]}:${x[1]}`.localeCompare(`${y[0]}:${y[1]}`)),
    writes: applied.writes.filter((w) => w.op === "rpc").map((w) => w.args),
  }));
  // Make variants: which keys each new article would serve.
  let variants = null;
  if (applied.variants) {
    const serves = (code) => changed.filter((k) => k.added.some((a) => a.id === `new:${code}`)).map((k) => k.source_key);
    variants = {
      ...applied.variants,
      variants: applied.variants.variants.map(({ picks, ...v }) => ({ ...v, keys: v.exists ? [] : serves(v.code) })),
    };
  }
  // Family actions: which keys each new article would serve.
  let family = null;
  if (applied.family) {
    const serves = (c) => changed.filter((k) => k.added.some((a) => a.id === `new:${c.group_id}:${c.code}`)).map((k) => k.source_key);
    family = { ...applied.family, create: applied.family.create.map((c) => ({ ...c, keys: serves(c) })) };
    // Phase out changes no key. Show the keys that still build articles in the colour,
    // so the person sees what the storefront must stop selling.
    if (change.kind === "family_phase_out" && applied.family.value) {
      const v = applied.family.value;
      // Every article in the colour counts: a key may build a stocked variant (0086) or a fixed part, not only a member.
      const inColour = new Set(rows.components.filter((c) => c.attributes?.[v.key] === v.value).map((c) => c.id));
      family.keys_using = [...all.values()].filter((k) => keyResult(after, k).articles.some((a) => inColour.has(a.id)))
        .map((k) => ({ source_type: k.source_type, source_key: k.source_key }));
    }
  }
  return { kind: change?.kind, problems, notes: applied.notes, counts, keys: changed, writes: applied.writes, variants, family, fingerprint: print };
}
