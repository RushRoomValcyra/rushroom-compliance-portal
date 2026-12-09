// Names built from fields (Matte, 2026-12-08; docs/BOM_CONSISTENCY.md §8).
// One file for portal-api, the tests and the browser (index.html).
//
// A part:              Series · Size · Position · Type · Item · Dimensions · Variant - values
// A Prepared assembly: "Prepared " + its main part's name + the handle ending
//                      ("Prepared L Left/Right Flat Door - Snow White - Gold Knob Handle").
//                      A generic one (it holds a variant group) leaves out its values and the
//                      ending, and the main part's Type word when a variant group chooses that
//                      type ("Prepared L Left/Right Door"; the drawer front keeps Cutout).
//                      An assembly's own part type replaces the main part's Item word
//                      ("Prepared L Drawer Box", main part the L Bottom).
//
// Guards (decided 2026-12-08):
//   1. No two active geometries build the same name: the Variant word tells them apart.
//   2. A released article's name never changes; every word means one thing.
//   3. A stored name that differs from the built one is a finding with a Rename button.
//
// Only components whose naming fields are filled are checked. The rest keep the loose
// check in bom-consistency-core.mjs until the rename batch fills them.

/** Lifecycle statuses that take no part in names or checks. */
const RETIRED = new Set(["inactive", "replaced"]);

/** Attribute kinds whose value a name says after " - ". Types are said by the Type word. */
const VALUE_KINDS = new Set(["colour"]);

/** Attribute keys said in a Prepared assembly's ending, not among its values. */
const HANDLE_KEYS = new Set(["handle_colour", "handle_type"]);

/** Whether a component's naming fields are filled (Item alone also drives Drawing Templates). */
export function hasNamingFields(c) {
  return !!c && !!(c.main_component_id || c.name_series_id || c.name_size_id || c.name_position_id ||
    c.name_type_id || c.name_variant || c.module_depth_mm || c.module_height_mm);
}

/**
 * Index the lists once.
 * @param {{series?:Array, sizes?:Array, terms?:Array, items?:Array, attributes?:Array}} raw
 *   attributes: [{ key, kind, sort_order, values: [{ value, label }] }]
 */
export function namingLists(raw = {}) {
  const byId = (rows) => Object.fromEntries((rows || []).map((r) => [r.id, r]));
  const attributes = [...(raw.attributes || [])].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
    .map((a) => ({ ...a, labels: Object.fromEntries((a.values || []).map((v) => [v.value, v.label])) }));
  return { series: byId(raw.series), sizes: byId(raw.sizes), terms: byId(raw.terms), items: byId(raw.items), attributes };
}

const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

/**
 * The words before " - ". Returns { words, missing } where `missing` lists the fields the
 * name cannot do without (today only the Item).
 * @param {object} c component
 * @param {ReturnType<typeof namingLists>} L
 * @param {{ withoutType?: boolean }} [opts]
 */
export function baseWords(c, L, { withoutType = false, itemId = null } = {}) {
  const words = [];
  const missing = [];
  const series = c.name_series_id ? L.series[c.name_series_id] : null;
  const size = c.name_size_id ? L.sizes[c.name_size_id] : null;
  if (series && !series.is_default && series.code) words.push(series.code);
  if (size) words.push(size.label);
  if (c.name_position_id && L.terms[c.name_position_id]) words.push(L.terms[c.name_position_id].label);
  if (!withoutType && c.name_type_id && L.terms[c.name_type_id]) words.push(L.terms[c.name_type_id].label);
  const itemKey = itemId || c.part_type_id;
  const item = itemKey ? L.items[itemKey] : null;
  if (item) words.push(clean(item.name));
  else missing.push("item");
  // The module the part is made for, only where it is not the size's standard.
  if (c.module_depth_mm && (!size || Number(c.module_depth_mm) !== Number(size.depth_mm))) words.push(`D${c.module_depth_mm}`);
  if (c.module_height_mm && (!size || Number(c.module_height_mm) !== Number(size.height_mm))) words.push(`H${c.module_height_mm}`);
  if (c.name_variant) words.push(clean(c.name_variant));
  return { words, missing };
}

/** The values a name says after " - ": colour and finish labels, in register order. */
export function valueLabels(c, L, { skip = new Set() } = {}) {
  const attrs = c?.attributes && typeof c.attributes === "object" ? c.attributes : {};
  const out = [];
  for (const a of L.attributes) {
    if (!VALUE_KINDS.has(a.kind) || skip.has(a.key)) continue;
    const v = attrs[a.key];
    if (v == null || v === "") continue;
    out.push(a.labels[v] ?? String(v));
  }
  return out;
}

/** The handle ending of a Prepared assembly: "Gold Knob Handle", "No Handle", or null. */
export function handleEnding(c, L) {
  const attrs = c?.attributes && typeof c.attributes === "object" ? c.attributes : {};
  const type = attrs.handle_type;
  if (!type) return null;
  if (type === "none") return "No Handle";
  const label = (key, v) => L.attributes.find((a) => a.key === key)?.labels[v] ?? String(v);
  const colour = attrs.handle_colour ? label("handle_colour", attrs.handle_colour) : null;
  return [colour, label("handle_type", type), "Handle"].filter(Boolean).join(" ");
}

/**
 * The built name of a component, or { name: null, missing } when a field it needs is empty.
 * @param {object} c
 * @param {Record<string,object>} components by id (to read a main part)
 * @param {ReturnType<typeof namingLists>} L
 * @param {{ generic?: boolean }} [opts] generic: the assembly holds a variant-group link
 */
export function buildName(c, components, L, { generic = false } = {}) {
  if (c.main_component_id) {
    const main = components[c.main_component_id];
    if (!main) return { name: null, missing: ["main_part"] };
    // A generic leaves out the Type word only when the main part's type is a variant choice
    // (door_type: cutout or flat); a type that never varies (the drawer front's Cutout) stays.
    const typeIsChoice = L.attributes.some((a) => a.kind === "type" && main.attributes && main.attributes[a.key] != null);
    const { words, missing } = baseWords(main, L, { withoutType: generic && typeIsChoice, itemId: c.part_type_id || null });
    if (missing.length) return { name: null, missing: missing.map((m) => `main_part_${m}`) };
    const parts = ["Prepared " + words.join(" ")];
    if (!generic) {
      parts.push(...valueLabels(main, L, { skip: HANDLE_KEYS }));
      const end = handleEnding(c, L);
      if (end) parts.push(end);
    }
    return { name: parts.join(" - "), missing: [] };
  }
  const { words, missing } = baseWords(c, L);
  if (missing.length) return { name: null, missing };
  return { name: [words.join(" "), ...valueLabels(c, L)].join(" - "), missing: [] };
}

/**
 * The generic assemblies: those that hold a variant-group link, and those that hold a
 * generic (a drawer set holds the generic box and front, 0096). A generic's name leaves
 * the values out.
 * @param {Array<{parent_id:string, child_id?:string|null, child_group_id?:string|null, family_group_id?:string|null}>} edges open links
 * @returns {Set<string>}
 */
export function genericAssemblies(edges) {
  const generic = new Set((edges || []).filter((e) => e.child_group_id || e.family_group_id).map((e) => e.parent_id));
  for (let grew = true; grew;) {
    grew = false;
    for (const e of edges || []) {
      if (e.child_id && generic.has(e.child_id) && !generic.has(e.parent_id)) { generic.add(e.parent_id); grew = true; }
    }
  }
  return generic;
}

/**
 * Guard 1 and guard 3 over the active components whose naming fields are filled.
 * @param {Record<string,object>} components by id
 * @param {ReturnType<typeof namingLists>} L
 * @param {Set<string>} [genericIds] assemblies that hold a variant-group link
 * @returns {{ renames: Array, incomplete: Array, duplicates: Array }}
 *   renames:    stored name ≠ built name (Rename)
 *   incomplete: fields filled but a needed one empty (set it)
 *   duplicates: two or more build the same name (add a Variant word)
 */
export function namingFindings(components, L, genericIds = new Set()) {
  const renames = [];
  const incomplete = [];
  const byBuilt = new Map();
  for (const c of Object.values(components || {})) {
    if (!c || RETIRED.has(c.lifecycle_status) || !hasNamingFields(c)) continue;
    const { name, missing } = buildName(c, components, L, { generic: genericIds.has(c.id) });
    const row = { id: c.id, name: c.name, part_number: c.part_number ?? null };
    if (!name) { incomplete.push({ ...row, missing }); continue; }
    if (name !== c.name) renames.push({ ...row, built_name: name });
    const k = name.toLowerCase();
    if (!byBuilt.has(k)) byBuilt.set(k, { built_name: name, components: [] });
    byBuilt.get(k).components.push(row);
  }
  const byName = (a, b) => String(a.name).localeCompare(String(b.name));
  const duplicates = [...byBuilt.values()].filter((g) => g.components.length > 1)
    .map((g) => ({ ...g, components: g.components.sort(byName) }))
    .sort((a, b) => a.built_name.localeCompare(b.built_name));
  return { renames: renames.sort(byName), incomplete: incomplete.sort(byName), duplicates };
}

/**
 * Release state (decided 2026-12-08): an article is released when a drawing that depicts it
 * has a released revision; a part no drawing depicts is released at its first use in an
 * active assembly. Everything else is a draft, free to change.
 * @param {string[]} componentIds
 * @param {Array<{component_id:string, released:boolean}>} drawingLinks one row per depicting drawing
 * @param {Array<{parent_id:string, child_id:string}>} activeEdges open links of active parents
 * @returns {Record<string, "released"|"draft">}
 */
export function releaseStates(componentIds, drawingLinks, activeEdges) {
  const drawn = new Set();
  const releasedByDrawing = new Set();
  for (const d of drawingLinks || []) {
    drawn.add(d.component_id);
    if (d.released) releasedByDrawing.add(d.component_id);
  }
  const used = new Set((activeEdges || []).map((e) => e.child_id).filter(Boolean));
  const out = {};
  for (const id of componentIds || []) {
    out[id] = releasedByDrawing.has(id) || (!drawn.has(id) && used.has(id)) ? "released" : "draft";
  }
  return out;
}
