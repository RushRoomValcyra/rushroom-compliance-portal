// The Variants page, phase A (read only). Design: Claude Doc "Variants settings
// in the Gateway: design" (https://claude.ai/artifact/N6jcSxhjBgE336YVwuEDVj),
// decided by Matte 2026-12-06. docs/PLANNER_MAPPINGS.md "Variants page".
//
// Pure functions: the register, the families with their members and coverage,
// and the generic assemblies with their stocked variants, from rows already
// read. No database, no HTTP. The coverage grid says, for each combination of a
// family's attributes, which member the resolver would pick (pickMember), so
// the page shows exactly what an order gets.

import { pickMember } from "./variant-core.mjs";

const RETIRED = new Set(["inactive", "replaced"]);

/** The register: attributes in order, each with its values (retired ones last, flagged). */
export function buildRegister(attributes = [], values = []) {
  return [...attributes]
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || String(a.key).localeCompare(String(b.key)))
    .map((a) => {
      const vals = values
        .filter((v) => v.attribute_id === a.id)
        .map((v) => ({ id: v.id, value: v.value, label: v.label, retired: !!v.retired_at, sort_order: v.sort_order ?? 0 }))
        .sort((x, y) => Number(x.retired) - Number(y.retired) || x.sort_order - y.sort_order || x.value.localeCompare(y.value));
      return { id: a.id, key: a.key, label: a.label, kind: a.kind, values: vals };
    });
}

/** Every combination of the given attributes' active values, in register order. */
export function combinations(attrs, register) {
  const byKey = new Map(register.map((r) => [r.key, r]));
  let out = [{}];
  for (const k of attrs) {
    const vals = (byKey.get(k)?.values || []).filter((v) => !v.retired).map((v) => v.value);
    const next = [];
    for (const base of out) for (const v of vals) next.push({ ...base, [k]: v });
    out = next;
  }
  return attrs.length ? out : [];
}

const codeOf = (attrs, values) => attrs.map((k) => `${k}=${values?.[k] ?? ""}`).join(";");

/**
 * Families with members, the assemblies that link them, and a coverage cell per
 * combination of their attributes.
 *
 * @param groups      [{ id, name, attributes }]
 * @param members     [{ group_id, component_id }]
 * @param components  [{ id, part_number, name, type, lifecycle_status, attributes, variant_of_id, is_stocked }]
 * @param edges       active links [{ parent_id, child_group_id, slot_sources, quantity }]
 * @param needs       [{ family_name, attributes, source_type, source_key }]: keys that block on a family (missing_variant)
 * @param register    buildRegister() output
 *
 * A cell is "member" (an active article), "needed" (no article and a live key
 * blocks on it), or "open" (no article, no key asks for it: not sold yet, or a
 * combination nobody sells, like a silver knob).
 */
export function buildFamilies({ groups = [], members = [], components = [], edges = [], needs = [], register = [] }) {
  const byId = new Map(components.map((c) => [c.id, c]));
  return [...groups]
    .sort((a, b) => String(a.name).localeCompare(String(b.name)))
    .map((g) => {
      const attrs = Array.isArray(g.attributes) ? g.attributes : [];
      const all = members.filter((m) => m.group_id === g.id).map((m) => byId.get(m.component_id)).filter(Boolean);
      const live = all.filter((c) => !RETIRED.has(c.lifecycle_status));
      const memberRows = all.map((c) => ({
        id: c.id, part_number: c.part_number, name: c.name, lifecycle_status: c.lifecycle_status,
        attributes: c.attributes || {}, retired: RETIRED.has(c.lifecycle_status),
        missing: attrs.filter((k) => !(c.attributes || {})[k]),
      }));
      const holders = edges
        .filter((e) => e.child_group_id === g.id)
        .map((e) => byId.get(e.parent_id))
        .filter(Boolean)
        .map((p) => ({ id: p.id, part_number: p.part_number, name: p.name }))
        .sort((a, b) => a.name.localeCompare(b.name));
      const neededBy = new Map();
      for (const n of needs) {
        if (n.family_name !== g.name || !n.attributes) continue;
        const code = codeOf(attrs, n.attributes);
        neededBy.set(code, [...(neededBy.get(code) || []), `${n.source_type}:${n.source_key}`]);
      }
      const liveMembers = live.map((c) => ({ component_id: c.id, attributes: c.attributes || {} }));
      const cells = combinations(attrs, register).map((values) => {
        const hit = pickMember(liveMembers, attrs, values);
        const keys = neededBy.get(codeOf(attrs, values)) || [];
        const c = hit ? byId.get(hit.component_id) : null;
        return {
          values,
          state: c ? "member" : keys.length ? "needed" : "open",
          member: c ? { id: c.id, part_number: c.part_number, name: c.name } : null,
          keys: keys.slice(0, 20), key_count: keys.length,
        };
      });
      return {
        id: g.id, name: g.name, attributes: attrs,
        members: memberRows, holders, cells,
        member_count: live.length,
        needed_count: cells.filter((c) => c.state === "needed").length,
      };
    });
}

/** Generic assemblies (some component points at them with variant_of_id) and their stocked variants. */
export function buildGenerics(components = []) {
  const byId = new Map(components.map((c) => [c.id, c]));
  const groups = new Map();
  for (const c of components) {
    if (!c.variant_of_id || !byId.has(c.variant_of_id)) continue;
    groups.set(c.variant_of_id, [...(groups.get(c.variant_of_id) || []), c]);
  }
  return [...groups.entries()]
    .map(([id, vs]) => {
      const g = byId.get(id);
      return {
        id, part_number: g.part_number, name: g.name,
        variants: vs
          .map((v) => ({ id: v.id, part_number: v.part_number, name: v.name, attributes: v.attributes || {}, is_stocked: !!v.is_stocked, retired: RETIRED.has(v.lifecycle_status) }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Parts per attribute value, for the register's "used by" count. */
export function valueUse(components = []) {
  const out = {};
  for (const c of components) {
    if (RETIRED.has(c.lifecycle_status)) continue;
    for (const [k, v] of Object.entries(c.attributes || {})) {
      out[k] ??= {};
      out[k][v] = (out[k][v] || 0) + 1;
    }
  }
  return out;
}

/** The whole read-only model the Variants page shows. */
export function buildVariantModel({ attributes, values, groups, members, components, edges, needs }) {
  const register = buildRegister(attributes, values);
  const use = valueUse(components);
  for (const r of register) for (const v of r.values) v.parts = use[r.key]?.[v.value] || 0;
  const families = buildFamilies({ groups, members, components, edges, needs, register });
  return {
    register,
    families,
    generics: buildGenerics(components),
    // Parts that can join a family (phase B): active and carrying attributes.
    candidates: components
      .filter((c) => !RETIRED.has(c.lifecycle_status) && Object.keys(c.attributes || {}).length)
      .map((c) => ({ id: c.id, part_number: c.part_number, name: c.name, attributes: c.attributes }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    totals: {
      attributes: register.length,
      families: families.length,
      members: families.reduce((n, f) => n + f.member_count, 0),
      needed: families.reduce((n, f) => n + f.needed_count, 0),
      parts_with_attributes: components.filter((c) => !RETIRED.has(c.lifecycle_status) && Object.keys(c.attributes || {}).length).length,
    },
  };
}
