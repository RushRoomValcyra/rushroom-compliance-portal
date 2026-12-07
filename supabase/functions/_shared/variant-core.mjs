// Colour variant model, phase 1 (docs/PLANNER_MAPPINGS.md "Variants"; design:
// Claude Doc "BOM colour variant model", decided by Matte 2026-12-06).
//
// Pure functions shared by the resolver (contract v4), the impact preview and
// the BOM check. No database, no HTTP. Code reads a part's colour from its
// attributes, never from its name.
//
// The storefront key grammar (valcyra-site partKeys.js), from its end:
//   <base>[_color_<colour>][_handle_[<handle type>_]color_<handle colour>]
// e.g. door_left_588mm_color_cashmere_handle_knob_color_gold
//      drawer_set_m_color_white_handle_color_silver
//      removable_panel_back_full_l_color_light_grey
// The key's own words are kept as they are: color, handle_type, handle_color.
// A slot says which of them feeds which attribute of its family, because the
// first colour token means the panel colour on a door but the wire colour on a
// basket.

export const KEY_TOKENS = ["color", "handle_type", "handle_color"];
export const DEFAULT_HANDLE_TYPES = ["cutout", "knob", "bar", "none"];

const VALUE = "[a-z][a-z_]*?";

// Split a storefront key into its base and the attribute tokens it carries.
// Returns null when the key carries a token that is not a word (the old
// numeric `_color_0` keys): such a key is only ever matched exactly.
export function parseStorefrontKey(sourceKey, { handleTypes = DEFAULT_HANDLE_TYPES } = {}) {
  const key = String(sourceKey ?? "");
  if (!key) return null;
  const types = handleTypes.map((t) => t.replace(/[^a-z_]/g, "")).filter(Boolean).join("|");
  const re = new RegExp(
    `^(?<base>.+?)(?:_color_(?<color>${VALUE}))?(?:_handle_(?:(?<type>${types})_)?color_(?<hcolor>${VALUE}))?$`,
  );
  const m = re.exec(key);
  if (!m) return null;
  const { base, color, type, hcolor } = m.groups;
  if (/_color_/.test(base) || /_handle_/.test(base)) return null; // a token that is not a word, e.g. _color_0
  const attributes = {};
  if (color) attributes.color = color;
  if (type) attributes.handle_type = type;
  if (hcolor) attributes.handle_color = hcolor;
  return { base, attributes };
}

// Rules a slot may name for an attribute's value. Each reads the key's tokens
// and the attributes resolved further up the tree, and returns a value or null.
export const SLOT_RULES = {
  // Decision 4 (Matte 2026-12-06): a door with the milled cutout takes the
  // cutout handle; any other handle (and none) goes on a flat door.
  door_type_from_handle: ({ key }) => (key.handle_type ? (key.handle_type === "cutout" ? "cutout" : "flat") : null),
  // The drawer grip: the cutout colour when the doors have cutouts, otherwise
  // silver (valcyra-site ladgreppKulor). A drawer key carries the grip colour
  // with no handle type; a door key carries the type.
  grip_from_handle: ({ key }) => {
    if (key.handle_type && key.handle_type !== "cutout") return "silver";
    return key.handle_color || "silver";
  },
};

export const SLOT_SOURCE_KINDS = ["key", "fixed", "rule", "parent"];

// Validate one slot's sources against its family's attributes. Returns a list
// of problems in words (empty when fine). `register` maps attribute key → Set of
// values (optional; when given, fixed values are checked against it).
export function slotSourceProblems(familyAttributes, sources, register = null) {
  const problems = [];
  const src = sources && typeof sources === "object" && !Array.isArray(sources) ? sources : null;
  if (!src) return ["a slot needs a source for each attribute of its variant group"];
  for (const attr of familyAttributes) {
    const s = src[attr];
    if (!s || typeof s !== "object") { problems.push(`${attr} has no source`); continue; }
    const kinds = Object.keys(s);
    if (kinds.length !== 1 || !SLOT_SOURCE_KINDS.includes(kinds[0])) { problems.push(`${attr}: the source is one of key, fixed, rule or parent`); continue; }
    const [kind] = kinds; const v = s[kind];
    if (typeof v !== "string" || !v) { problems.push(`${attr}: ${kind} needs a name`); continue; }
    if (kind === "key" && !KEY_TOKENS.includes(v)) problems.push(`${attr}: the key carries ${KEY_TOKENS.join(", ")}, not ${v}`);
    if (kind === "rule" && !SLOT_RULES[v]) problems.push(`${attr}: no rule named ${v}`);
    if (kind === "fixed" && register?.get(attr) && !register.get(attr).has(v)) problems.push(`${attr}: ${v} is not a value of ${attr}`);
  }
  for (const attr of Object.keys(src)) if (!familyAttributes.includes(attr)) problems.push(`${attr} is not an attribute of the variant group`);
  return problems;
}

// The value of each family attribute for one slot. Returns { values, missing }:
// missing lists attributes whose source gave nothing (the key lacks the token,
// or no parent resolved it).
export function resolveSlotValues(familyAttributes, sources, { key = {}, parent = {} } = {}) {
  const values = {}; const missing = [];
  for (const attr of familyAttributes) {
    const s = sources?.[attr] || {};
    let v = null;
    if (s.key) v = key[s.key] ?? null;
    else if (s.fixed) v = s.fixed;
    else if (s.rule) v = SLOT_RULES[s.rule] ? SLOT_RULES[s.rule]({ key, parent }) : null;
    else if (s.parent) v = parent[s.parent] ?? null;
    if (v == null || v === "") missing.push(attr); else values[attr] = v;
  }
  return { values, missing };
}

// One canonical code per attribute combination: "door_type=cutout;panel_colour=white".
// It is the member's variant_value in component_variant_members, so two members
// of a family can never share a combination.
export function variantCode(attributes, only = null) {
  const keys = Object.keys(attributes || {}).filter((k) => !only || only.includes(k)).sort();
  return keys.map((k) => `${k}=${attributes[k]}`).join(";");
}

// Does a link's variant_condition hold? null → always. Each entry is a value or
// a list of allowed values; the context holds the key's tokens and the
// attributes resolved above.
export function conditionHolds(condition, context) {
  if (condition == null) return true;
  if (typeof condition !== "object" || Array.isArray(condition)) return false;
  return Object.entries(condition).every(([k, want]) => {
    const have = context[k];
    if (have == null) return false;
    return Array.isArray(want) ? want.map(String).includes(String(have)) : String(want) === String(have);
  });
}

// The member of a family whose attributes equal the resolved values on every
// attribute the family varies by.
export function pickMember(members, familyAttributes, values) {
  const code = variantCode(values, familyAttributes);
  return members.find((m) => variantCode(m.attributes || {}, familyAttributes) === code) || null;
}

/**
 * The active mapping that covers one storefront key, as the resolver (v4)
 * picks it: the exact mapping when there is one, otherwise the base mapping
 * for the key without its colour and handle tokens. Returns
 * { mapping, match: "exact" | "base" } or null. Everything that asks "is this
 * key mapped?" goes through here, so a key covered by a base mapping is never
 * reported as unmapped.
 */
export function mappingFor(sourceType, sourceKey, mappings, { handleTypes = DEFAULT_HANDLE_TYPES } = {}) {
  let exact = null, base = null;
  const parsed = parseStorefrontKey(sourceKey, { handleTypes });
  const baseKey = parsed && parsed.base !== sourceKey ? parsed.base : null;
  for (const m of mappings || []) {
    if (m.source_type !== sourceType) continue;
    const match = m.match ?? "exact";
    if (match === "exact" && m.source_key === sourceKey) exact = m;
    else if (match === "base" && baseKey && m.source_key === baseKey) base = m;
  }
  if (exact) return { mapping: exact, match: "exact" };
  if (base) return { mapping: base, match: "base" };
  return null;
}

/** A lookup built once for many keys: (sourceType, sourceKey) → mappingFor(). */
export function mappingLookup(mappings, opts = {}) {
  const exact = new Map(), base = new Map();
  for (const m of mappings || []) {
    const id = `${m.source_type}:${m.source_key}`;
    if ((m.match ?? "exact") === "base") base.set(id, m); else exact.set(id, m);
  }
  return (sourceType, sourceKey) => {
    const e = exact.get(`${sourceType}:${sourceKey}`);
    if (e) return { mapping: e, match: "exact" };
    const parsed = parseStorefrontKey(sourceKey, opts);
    if (!parsed || parsed.base === sourceKey) return null;
    const b = base.get(`${sourceType}:${parsed.base}`);
    return b ? { mapping: b, match: "base" } : null;
  };
}

/**
 * Plain parent → child links for code that walks the structure without
 * resolving a key (impact, change log, checks): a family link becomes one link
 * to each member, and a stocked variant hangs under its generic assembly
 * (a key mapped to the generic takes it off the shelf). Each edge keeps its
 * own id; a variant link gets id "variant:<variant id>" and `variant: true`,
 * a member link keeps the family link's id and `family_group_id`.
 *
 * @param edges     active links, with child_id or child_group_id
 * @param members   [{ group_id, component_id }]
 * @param variants  [{ id, variant_of_id }] (components with variant_of_id)
 */
export function plainEdges(edges, members = [], variants = []) {
  const byGroup = new Map();
  for (const m of members || []) byGroup.set(m.group_id, [...(byGroup.get(m.group_id) || []), m.component_id]);
  const out = [];
  for (const e of edges || []) {
    if (e.child_id) { out.push(e); continue; }
    for (const child of byGroup.get(e.child_group_id) || []) out.push({ ...e, child_id: child, family_group_id: e.child_group_id });
  }
  for (const v of variants || []) {
    if (v.variant_of_id) out.push({ id: `variant:${v.id}`, parent_id: v.variant_of_id, child_id: v.id, quantity: 1, fitting_stage: null, variant: true });
  }
  return out;
}
