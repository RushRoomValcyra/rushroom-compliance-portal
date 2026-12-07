// Variants at scale, phase 3 (docs/PLANNER_MAPPINGS.md "Variants at scale,
// phase 3"): a product family's colours change through one action each.
//
//   family_add_colour     { family_id, value_id, status?: "planned"|"active", cells? }   admin
//   family_phase_out      { family_id, value_id }                                       admin
//   family_create_missing { family_id, value_id?, cells? }
//   family_retire         { family_id, value_id }                                       admin
//                         the offer becomes retired and the family's articles in the
//                         value go inactive (the 0083 trigger closes the links they
//                         hold). Only from planned or phasing out, and refused while
//                         an open order line holds one of them (Dec 7, decision 6:
//                         the handler asks Order Operations).
//
// A cell is one geometry (variant group) × one combination of the attributes it
// varies by. Which cells a geometry has: every combination of its OTHER
// attributes that a live member already has (its rows in the grid), crossed
// with every value the family offers (planned or active) of the attribute in
// question. So adding Cashmere to a door panel that comes as cutout and flat
// makes a cutout and a flat Cashmere door; it never invents a row.
//
// A missing cell becomes a new article: a copy of a sibling in the same row
// (its type, unit, category, part type and stocking), with the new attributes
// and a generated name. Saved by variant_family_save (0089), one transaction.
//
// Pure functions; the preview around them is variant-change-core.mjs.

import { variantCode } from "./variant-core.mjs";

const RETIRED = new Set(["inactive", "replaced"]);
const live = (c) => c && !RETIRED.has(c.lifecycle_status);
const OFFERED = new Set(["planned", "active"]);

export const FAMILY_KINDS = ["family_add_colour", "family_phase_out", "family_create_missing", "family_retire"];
export const FAMILY_ADMIN_KINDS = new Set(["family_add_colour", "family_phase_out", "family_retire"]);
const STILL_SOLD = new Set(["planned", "active", "phasing_out"]);

function label(rows, key, value) {
  const a = rows.attributes.find((x) => x.key === key);
  const v = a && rows.values.find((x) => x.attribute_id === a.id && x.value === value);
  return v?.label || value;
}

function valueById(rows, id) {
  const v = rows.values.find((x) => x.id === id);
  if (!v) return null;
  const a = rows.attributes.find((x) => x.id === v.attribute_id);
  return a ? { ...v, key: a.key, attribute_label: a.label } : null;
}

/** attribute key → Set of values the family offers (planned or active), with an override for one value. */
function offeredSets(rows, familyId, override = null) {
  const out = new Map();
  const add = (key, value) => { if (!out.has(key)) out.set(key, new Set()); out.get(key).add(value); };
  for (const o of rows.offers || []) {
    if (o.family_id !== familyId) continue;
    const v = valueById(rows, o.attribute_value_id);
    if (!v) continue;
    const status = override && override.value_id === o.attribute_value_id ? override.status : o.status;
    if (OFFERED.has(status)) add(v.key, v.value);
  }
  if (override && OFFERED.has(override.status)) {
    const v = valueById(rows, override.value_id);
    if (v) add(v.key, v.value);
  }
  return out;
}

/**
 * A generated name. The group's name template wins ({panel_colour} → its label);
 * otherwise the sibling's name with its label swapped ("M Drawer Front - White" →
 * "M Drawer Front - Cashmere"); otherwise "<geometry> - <labels>".
 */
export function articleName(rows, group, template, attributes) {
  const keys = group.attributes || [];
  if (group.name_template) {
    return group.name_template.replace(/\{([a-z_]+)\}/g, (m, k) => (k in attributes ? label(rows, k, attributes[k]) : m)).trim();
  }
  // The words a name may use for a value: its label ("Snow White"), then the value
  // itself in words ("White"), longest first.
  const words = (k, v) => [...new Set([label(rows, k, v), v.replace(/_/g, " ")])].sort((a, b) => b.length - a.length);
  const changed = keys.filter((k) => template?.attributes?.[k] && template.attributes[k] !== attributes[k]);
  let name = template?.name || "";
  let ok = changed.length > 0;
  for (const k of changed) {
    const lower = name.toLowerCase();
    const hit = words(k, template.attributes[k]).map((w) => [w, lower.lastIndexOf(w.toLowerCase())]).find(([, at]) => at >= 0);
    if (!hit) { ok = false; break; }
    name = name.slice(0, hit[1]) + label(rows, k, attributes[k]) + name.slice(hit[1] + hit[0].length);
  }
  if (ok) return name;
  // "<base> - <old labels>": keep the base, put the new labels after it.
  const dash = (template?.name || "").lastIndexOf(" - ");
  if (dash > 0 && changed.length) return `${template.name.slice(0, dash)} - ${changed.map((k) => label(rows, k, attributes[k])).join(" ")}`;
  return `${group.name} - ${keys.map((k) => label(rows, k, attributes[k])).join(" ")}`;
}

/**
 * The family's cells for one attribute value (or every offered value), with
 * the missing ones planned as articles.
 *
 * @returns { problems, geometries: [{ group_id, name, rows, have, missing: [cell] }], missing: [cell] }
 *   cell = { group_id, group_name, code, attributes, template_id, template_name, name }
 */
export function planFamilyCells(rows, familyId, { valueId = null, override = null } = {}) {
  const problems = [];
  const family = (rows.families || []).find((f) => f.id === familyId);
  if (!family) return { problems: ["The product family was not found"], geometries: [], missing: [] };
  const offered = offeredSets(rows, familyId, override);
  const only = valueId ? valueById(rows, valueId) : null;
  if (valueId && !only) return { problems: ["The value was not found in the register"], geometries: [], missing: [] };
  const byId = new Map(rows.components.map((c) => [c.id, c]));
  const groupIds = (rows.family_groups || []).filter((fg) => fg.family_id === familyId).map((fg) => fg.group_id);
  const geometries = [];
  const missing = [];
  for (const gid of groupIds) {
    const g = rows.groups.find((x) => x.id === gid);
    if (!g || !(g.attributes || []).length) continue;
    const members = rows.members.filter((m) => m.group_id === g.id).map((m) => byId.get(m.component_id)).filter(live);
    const have = new Set(members.map((c) => variantCode(c.attributes || {}, g.attributes)));
    const targets = only ? (g.attributes.includes(only.key) ? [only.key] : []) : g.attributes;
    const geo = { group_id: g.id, name: g.name, rows: 0, have: members.length, missing: [] };
    const seenCell = new Set();
    for (const k of targets) {
      const values = only ? [only.value] : [...(offered.get(k) || [])];
      const others = g.attributes.filter((a) => a !== k);
      // One row per combination of the other attributes a live member has.
      const rowsOf = new Map();
      for (const c of members) {
        const rowCode = variantCode(c.attributes || {}, others);
        const cur = rowsOf.get(rowCode);
        // The copy: prefer an article in an active colour, then the lowest part number.
        if (!cur || (c.part_number || "") < (cur.part_number || "")) rowsOf.set(rowCode, c);
      }
      geo.rows = Math.max(geo.rows, rowsOf.size);
      for (const tpl of rowsOf.values()) {
        for (const value of values) {
          const attributes = { ...Object.fromEntries(g.attributes.map((a) => [a, tpl.attributes?.[a]])), [k]: value };
          if (g.attributes.some((a) => !offered.get(a)?.has(attributes[a]))) continue;   // a value the family does not offer
          const code = variantCode(attributes, g.attributes);
          if (have.has(code) || seenCell.has(code)) continue;
          seenCell.add(code);
          const cell = {
            group_id: g.id, group_name: g.name, code, attributes,
            template_id: tpl.id, template_name: tpl.name, template_part_number: tpl.part_number ?? null,
            name: articleName(rows, g, tpl, attributes),
          };
          geo.missing.push(cell);
          missing.push(cell);
        }
      }
    }
    if (targets.length) geometries.push(geo);
  }
  return { problems, family, geometries, missing };
}

/**
 * What retiring a value in a family takes out of use: the live members of the
 * family's geometries that carry it, and the live stocked variants carrying it
 * whose generic links one of those geometries. An article that another family
 * still sells in the value (planned, active or phasing out) stays.
 *
 * @returns { articles: [{ id, part_number, name, where }], kept: [{ id, part_number, name, family }],
 *            holders: [{ holder, article }] }  holders = live assemblies, not retired with them,
 *            that hold one of the articles by a plain link
 */
export function planRetire(rows, familyId, value) {
  const byId = new Map(rows.components.map((c) => [c.id, c]));
  const famGroups = new Set((rows.family_groups || []).filter((fg) => fg.family_id === familyId).map((fg) => fg.group_id));
  // Other families that still sell the value, and their geometries.
  const otherSelling = new Set((rows.offers || [])
    .filter((o) => o.family_id !== familyId && o.attribute_value_id === value.id && STILL_SOLD.has(o.status)).map((o) => o.family_id));
  const familyName = new Map((rows.families || []).map((f) => [f.id, f.name]));
  const otherGroup = new Map();   // group → a family that still sells the value
  for (const fg of rows.family_groups || []) if (otherSelling.has(fg.family_id) && !otherGroup.has(fg.group_id)) otherGroup.set(fg.group_id, fg.family_id);
  const carries = (c) => live(c) && c.attributes?.[value.key] === value.value;

  const articles = new Map();
  const kept = new Map();
  const groupName = new Map(rows.groups.map((g) => [g.id, g.name]));
  for (const m of rows.members) {
    if (!famGroups.has(m.group_id)) continue;
    const c = byId.get(m.component_id);
    if (!carries(c)) continue;
    const other = rows.members.filter((x) => x.component_id === c.id).map((x) => otherGroup.get(x.group_id)).find(Boolean);
    if (other) kept.set(c.id, { id: c.id, part_number: c.part_number ?? null, name: c.name, family: familyName.get(other) || "another family" });
    else articles.set(c.id, { id: c.id, part_number: c.part_number ?? null, name: c.name, where: groupName.get(m.group_id) });
  }
  for (const c of rows.components) {
    if (!c.variant_of_id || !carries(c) || articles.has(c.id)) continue;
    const linked = rows.edges.filter((e) => e.parent_id === c.variant_of_id && e.child_group_id).map((e) => e.child_group_id);
    if (!linked.some((g) => famGroups.has(g))) continue;
    const other = linked.map((g) => otherGroup.get(g)).find(Boolean);
    const gen = byId.get(c.variant_of_id);
    if (other) kept.set(c.id, { id: c.id, part_number: c.part_number ?? null, name: c.name, family: familyName.get(other) || "another family" });
    else articles.set(c.id, { id: c.id, part_number: c.part_number ?? null, name: c.name, where: `stocked variant of ${gen?.name || "a generic"}` });
  }
  const holders = [];
  for (const e of rows.edges) {
    if (!e.child_id || !articles.has(e.child_id) || articles.has(e.parent_id)) continue;
    const parent = byId.get(e.parent_id);
    if (!live(parent)) continue;
    holders.push({ holder: { id: parent.id, part_number: parent.part_number ?? null, name: parent.name }, article: articles.get(e.child_id) });
  }
  return { articles: [...articles.values()], kept: [...kept.values()], holders };
}

/**
 * One family change applied to a copy of the rows (the caller's clone), with
 * the rpc write that saves it. Mutates `rows`.
 */
export function applyFamilyChange(rows, change) {
  const problems = [];
  const notes = [];
  let writes = [];
  const family = (rows.families || []).find((f) => f.id === change.family_id);
  if (!family) return { problems: ["The product family was not found"], notes, writes, family_plan: null };
  if (family.status === "retired") problems.push(`${family.name} is retired`);
  const value = change.value_id ? valueById(rows, change.value_id) : null;
  if (change.value_id && !value) return { problems: ["The value was not found in the register"], notes, writes, family_plan: null };
  const current = value ? (rows.offers || []).find((o) => o.family_id === family.id && o.attribute_value_id === value.id) : null;

  let offer = null;
  let createAll = false;
  if (change.kind === "family_add_colour") {
    if (!value) problems.push("Choose a value to add");
    const status = change.status === "active" ? "active" : "planned";
    if (value?.retired_at) problems.push(`${value.label} is retired in the register`);
    const used = (rows.family_groups || []).filter((fg) => fg.family_id === family.id)
      .some((fg) => (rows.groups.find((g) => g.id === fg.group_id)?.attributes || []).includes(value?.key));
    if (value && !used) problems.push(`No geometry in ${family.name} varies by ${value.attribute_label || value.key}`);
    if (current?.status === "retired") problems.push(`${value.label} was retired in ${family.name}. Bringing a retired colour back is not built yet`);
    else if (current && current.status === status) notes.push(`${family.name} already offers ${value.label} as ${status}`);
    else offer = { value_id: value?.id, status };
    createAll = change.create !== false;
  } else if (change.kind === "family_phase_out") {
    if (!value) problems.push("Choose a value to phase out");
    else if (!current || !OFFERED.has(current.status)) problems.push(`${family.name} does not offer ${value.label}`);
    else {
      offer = { value_id: value.id, status: "phasing_out" };
      notes.push(`Nothing is deleted. Keys in ${value.label} keep building and open orders keep their articles. Stop selling it on the storefront too.`);
    }
  } else if (change.kind === "family_retire") {
    if (!value) problems.push("Choose a value to retire");
    else if (!current) problems.push(`${family.name} does not offer ${value.label}`);
    else if (current.status === "retired") problems.push(`${value.label} is already retired in ${family.name}`);
    else if (current.status === "active") problems.push(`Phase out ${value.label} first, so the storefront stops selling it, and retire it once its orders have shipped`);
    else offer = { value_id: value.id, status: "retired" };
  } else if (change.kind === "family_create_missing") {
    if (value && (!current || !OFFERED.has(current.status))) problems.push(`${family.name} does not offer ${value.label}; add the colour first`);
    createAll = true;
  }

  let plan = null;
  let make = [];
  if (createAll && !problems.length) {
    plan = planFamilyCells(rows, family.id, { valueId: value?.id ?? null, override: offer });
    problems.push(...plan.problems);
    const wanted = Array.isArray(change.cells) ? new Set(change.cells.map((c) => `${c.group_id}|${c.code}`)) : null;
    if (wanted) for (const w of wanted) if (!plan.missing.some((c) => `${c.group_id}|${c.code}` === w)) problems.push(`${w.split("|")[1].replace(/;/g, ", ")} is not a missing cell`);
    make = plan.missing.filter((c) => !wanted || wanted.has(`${c.group_id}|${c.code}`));
    if (change.kind === "family_create_missing" && !make.length && !problems.length) problems.push("Nothing to create: every offered cell has an article");
  }
  let retire = null;
  if (change.kind === "family_retire" && offer && !problems.length) {
    retire = planRetire(rows, family.id, value);
    for (const h of retire.holders) {
      problems.push(`${h.holder.part_number || h.holder.name} holds ${h.article.part_number || h.article.name} by a plain link. Replace it there first`);
    }
    if (retire.kept.length) notes.push(`${retire.kept.length} article${retire.kept.length === 1 ? " stays" : "s stay"} in use: another family still sells ${value.label}`);
    if (retire.articles.length) notes.push(`${retire.articles.length} article${retire.articles.length === 1 ? " goes" : "s go"} inactive. The links they hold close (kept in history), and costs stay for history.`);
  }
  if (!offer && !make.length && !problems.length) problems.push("Nothing to save");

  const from = current?.status ?? null;
  if (!problems.length && retire) {
    current.status = "retired";
    const gone = new Set(retire.articles.map((a) => a.id));
    for (const c of rows.components) if (gone.has(c.id)) c.lifecycle_status = "inactive";
    // The 0083 trigger closes the links a retired part holds.
    rows.edges = rows.edges.filter((e) => !gone.has(e.parent_id));
    writes = [{ op: "rpc", fn: "variant_family_retire", args: {
      p_family: family.id, p_value: value.id, p_articles: retire.articles.map((a) => a.id),
    } }];
  } else if (!problems.length) {
    if (offer) {
      if (current) current.status = offer.status;
      else (rows.offers ||= []).push({ id: `new:offer`, family_id: family.id, attribute_value_id: offer.value_id, status: offer.status });
    }
    for (const c of make) {
      const tpl = rows.components.find((x) => x.id === c.template_id);
      const id = `new:${c.group_id}:${c.code}`;
      rows.components.push({ ...tpl, id, part_number: null, name: c.name, lifecycle_status: "active",
        attributes: { ...(tpl.attributes || {}), ...c.attributes }, variant_of_id: null });
      rows.members.push({ id: `${id}:m`, group_id: c.group_id, component_id: id });
    }
    if (make.length) {
      notes.push(`${make.length} new article${make.length === 1 ? " has" : "s have"} no supplier article number and no cost yet. Add them on the Gaps tab before ordering.`);
    }
    writes = [{ op: "rpc", fn: "variant_family_save", args: {
      p_family: family.id, p_offer: offer,
      p_articles: make.map((c) => ({ group_id: c.group_id, template_id: c.template_id, name: c.name, attributes: c.attributes })),
    } }];
  }
  return {
    problems, notes, writes,
    family_plan: {
      family: { id: family.id, name: family.name },
      value: value ? { id: value.id, key: value.key, value: value.value, label: value.label } : null,
      offer: offer ? { ...offer, from } : null,
      create: make.map(({ group_id, group_name, code, attributes, name, template_name, template_part_number }) =>
        ({ group_id, group_name, code, attributes, name, template_name, template_part_number })),
      skipped: plan ? plan.missing.length - make.length : 0,
      retire: retire ? { articles: retire.articles, kept: retire.kept } : null,
    },
  };
}
