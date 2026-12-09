// Names built from fields, step 1 (Matte 2026-12-08; docs/BOM_CONSISTENCY.md §8).
// ============================================================================
// getNamingLists      — series, sizes, Position and Type words, Items (part types)
//                       and the attribute register, for the part card and the lists.
// getComponentNaming  — one component's fields, its built name, release state and
//                       the active components that would build the same name.
// saveComponentNaming — the naming fields of one component. The name itself is not
//                       touched: the BOM check offers Rename when it differs.
// saveNamingWord      — admin: add a series, a size or a Position/Type word, or retire
//                       a word. Words are never renamed (0093 triggers).
// copyAndChange       — a new article from this one with the naming fields changed
//                       (step 3, 0097): a released article's name never changes.
//
// The Item is the part type and is set with setComponentPartType (it writes history).
// The decisions live in _shared/naming-core.mjs so the tests and the browser share them.
import { json } from "../../_shared/http.ts";
import { db } from "../../_shared/env.ts";
import { bomRuleError } from "./bom-structure.ts";
import { buildName, genericAssemblies, hasNamingFields, namingLists } from "../../_shared/naming-core.mjs";

export const NAMING_ACTIONS = new Set(["getNamingLists", "getComponentNaming", "saveComponentNaming", "saveNamingWord", "copyAndChange"]);

type Tdb = (table: string) => any;
type Ctx = { role: string; isAdmin: boolean; tdb: Tdb; uid: string | null; organizationId: string };

/**
 * The released articles among `ids` (all of the organisation's when null). The rule lives
 * in one place, component_is_released() in migration 0097, and the name lock uses it too.
 */
export async function releasedIds(organizationId: string, ids: string[] | null): Promise<Set<string>> {
  if (ids && !ids.length) return new Set();
  const { data, error } = await db.rpc("component_released_ids", { p_org: organizationId, p_ids: ids });
  if (error) throw new Error(error.message);
  return new Set((data || []).map((r: any) => (typeof r === "string" ? r : r.component_released_ids)));
}

export const NAMING_FIELDS =
  "name_series_id, name_size_id, name_position_id, name_type_id, module_depth_mm, module_height_mm, name_variant, main_component_id, supplier_description";

const PAGE = 1000;
async function readAll(build: () => any): Promise<any[]> {
  const out: any[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build().range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...(data || []));
    if (!data || data.length < PAGE) return out;
  }
}

/** The raw lists, as namingLists() takes them. */
export async function loadNamingLists(tdb: Tdb) {
  const [series, sizes, terms, items, attrs, values] = await Promise.all([
    readAll(() => tdb("naming_series").select("id, code, name, is_default, sort_order").order("sort_order").order("id")),
    readAll(() => tdb("naming_sizes").select("id, series_id, label, width_mm, depth_mm, height_mm, sort_order").order("sort_order").order("id")),
    readAll(() => tdb("naming_terms").select("id, kind, label, sort_order, retired_at").order("sort_order").order("id")),
    readAll(() => tdb("part_types").select("id, key, name, sort_order, drawn, retired_at").order("sort_order").order("id")),
    readAll(() => tdb("variant_attributes").select("id, key, label, kind, sort_order").order("sort_order").order("id")),
    readAll(() => tdb("variant_attribute_values").select("attribute_id, value, label, sort_order").order("sort_order").order("id")),
  ]);
  const attributes = attrs.map((a: any) => ({
    key: a.key, label: a.label, kind: a.kind, sort_order: a.sort_order,
    values: values.filter((v: any) => v.attribute_id === a.id).map((v: any) => ({ value: v.value, label: v.label })),
  }));
  return { series, sizes, terms, items, attributes };
}

const FIELD_KEYS = ["name_series_id", "name_size_id", "name_position_id", "name_type_id", "module_depth_mm",
  "module_height_mm", "name_variant", "main_component_id", "supplier_description"] as const;

/** A clean patch from the request: ids as text or null, millimetres as whole numbers, words trimmed. */
function fieldPatch(raw: any): { patch: Record<string, unknown>; error?: string } {
  const patch: Record<string, unknown> = {};
  for (const k of FIELD_KEYS) {
    if (!raw || !(k in raw)) continue;
    const v = raw[k];
    if (v == null || v === "") { patch[k] = null; continue; }
    if (k === "module_depth_mm" || k === "module_height_mm") {
      const n = Number(v);
      if (!Number.isInteger(n) || n <= 0 || n > 10000) return { patch, error: "Millimetres must be a whole number above 0" };
      patch[k] = n;
    } else if (k === "name_variant") {
      const w = String(v).replace(/\s+/g, " ").trim();
      if (!/^[A-Z0-9][A-Za-z0-9/-]*( [A-Za-z0-9/-]+)*$/.test(w) || w.length > 40)
        return { patch, error: "The Variant word starts with a capital or a digit and holds letters, digits, / and -" };
      patch[k] = w;
    } else if (k === "supplier_description") {
      patch[k] = String(v).trim().slice(0, 500) || null;
    } else {
      patch[k] = String(v);
    }
  }
  return { patch };
}

/** One component's built name and the active components that build the same one. */
async function naming(tdb: Tdb, organizationId: string, id: string) {
  const lists = namingLists(await loadNamingLists(tdb));
  const comps = await readAll(() => tdb("bom_components")
    .select(`id, name, part_number, type, lifecycle_status, attributes, part_type_id, ${NAMING_FIELDS}`).order("id"));
  const byId: Record<string, any> = {};
  for (const c of comps) byId[c.id] = c;
  const c = byId[id];
  if (!c) return null;
  const openLinks = await readAll(() => tdb("bom_edges").select("parent_id, child_id, child_group_id")
    .is("effective_to", null).order("id"));
  const generic = genericAssemblies(openLinks);
  const built = buildName(c, byId, lists, { generic: generic.has(id) });
  const same = !built.name ? [] : Object.values(byId).filter((o: any) => o.id !== id && hasNamingFields(o) &&
      !["inactive", "replaced"].includes(o.lifecycle_status) &&
      buildName(o, byId, lists, { generic: generic.has(o.id) }).name?.toLowerCase() === built.name!.toLowerCase())
    .map((o: any) => ({ id: o.id, name: o.name, part_number: o.part_number }));

  const { data: kids } = await tdb("bom_edges").select("child_id").eq("parent_id", id).is("effective_to", null).not("child_id", "is", null);
  const state = (await releasedIds(organizationId, [id])).has(id) ? "released" : "draft";

  const fields: Record<string, unknown> = { part_type_id: c.part_type_id ?? null };
  for (const k of FIELD_KEYS) fields[k] = c[k] ?? null;
  return {
    id, name: c.name, attributes: c.attributes || {}, fields, filled: hasNamingFields(c), generic: generic.has(id),
    // What it holds, with their fields: the main part is picked from these and the preview builds from them.
    held: [...new Set((kids || []).map((e: any) => e.child_id))].map((k) => byId[k]).filter(Boolean)
      .map((k: any) => ({ id: k.id, name: k.name, part_number: k.part_number, attributes: k.attributes || {},
        part_type_id: k.part_type_id ?? null, ...Object.fromEntries(FIELD_KEYS.map((f) => [f, k[f] ?? null])) })),
    built_name: built.name, missing: built.missing, same_name: same, release_state: state,
  };
}

export async function handleNamingAction(action: string, body: any, ctx: Ctx): Promise<Response> {
  if (ctx.role !== "rushroom") return json({ error: "Not authorised" }, 403);
  try {
    if (action === "getNamingLists") return json(await loadNamingLists(ctx.tdb));

    if (action === "getComponentNaming") {
      const id = String(body?.component_id ?? "").trim();
      if (!id) return json({ error: "component_id required" }, 400);
      const out = await naming(ctx.tdb, ctx.organizationId, id);
      return out ? json(out) : json({ error: "Part not found" }, 404);
    }

    if (action === "saveComponentNaming") {
      const id = String(body?.component_id ?? "").trim();
      if (!id) return json({ error: "component_id required" }, 400);
      const { patch, error } = fieldPatch(body?.fields);
      if (error) return json({ error }, 400);
      if (!Object.keys(patch).length) return json({ error: "Nothing to save" }, 400);
      if (patch.main_component_id === id) return json({ error: "An assembly cannot be its own main part" }, 400);
      if (patch.main_component_id) {
        // The main part must be held by this assembly: the name says what it prepares.
        const { data: held } = await ctx.tdb("bom_edges").select("id").eq("parent_id", id)
          .eq("child_id", patch.main_component_id).is("effective_to", null).limit(1);
        if (!(held || []).length) return json({ error: "Choose a part this assembly holds" }, 400);
      }
      // A size change without a series takes the size's series (the 0093 trigger does the same).
      if ("name_size_id" in patch && !("name_series_id" in patch)) patch.name_series_id = null;
      const { data, error: uErr } = await ctx.tdb("bom_components")
        .update({ ...patch, updated_at: new Date().toISOString(), updated_by: ctx.uid }).eq("id", id).select("id");
      if (uErr) return json({ error: bomRuleError(uErr.message) ?? uErr.message }, 400);
      if (!(data || []).length) return json({ error: "Part not found" }, 404);
      return json({ ok: true, ...(await naming(ctx.tdb, ctx.organizationId, id)) });
    }

    if (action === "copyAndChange") return await copyAndChange(body, ctx);

    // saveNamingWord (admin)
    if (!ctx.isAdmin) return json({ error: "Only an admin changes the naming lists" }, 403);
    const kind = String(body?.kind ?? "");
    if (kind === "retire" || kind === "restore") {
      const wid = String(body?.id ?? "");
      const { data, error } = await ctx.tdb("naming_terms")
        .update({ retired_at: kind === "retire" ? new Date().toISOString() : null }).eq("id", wid).select("id");
      if (error) return json({ error: error.message }, 400);
      if (!(data || []).length) return json({ error: "Word not found" }, 404);
      return json({ ok: true });
    }
    if (kind === "position" || kind === "type") {
      const label = String(body?.label ?? "").replace(/\s+/g, " ").trim();
      if (!/^[A-Z0-9][A-Za-z0-9/-]*( [A-Za-z0-9/-]+)*$/.test(label) || label.length > 40)
        return json({ error: "A word starts with a capital or a digit and holds letters, digits, / and -" }, 400);
      const { data, error } = await ctx.tdb("naming_terms").insert({ kind, label, sort_order: Number(body?.sort_order) || 100, created_by: ctx.uid }).select("id");
      if (error) return json({ error: /duplicate|unique/i.test(error.message) ? `${label} is already in the list` : error.message }, 400);
      return json({ ok: true, id: data?.[0]?.id });
    }
    if (kind === "size") {
      const label = String(body?.label ?? "").trim().toUpperCase();
      const mm = ["width_mm", "depth_mm", "height_mm"].map((k) => Number(body?.[k]));
      if (!/^([0-9]*X+[SL]|[SML])$/.test(label)) return json({ error: "A size is S, M, L, XS, XL, XXL …" }, 400);
      if (mm.some((n) => !Number.isInteger(n) || n <= 0)) return json({ error: "Width, depth and height in whole millimetres" }, 400);
      const { data, error } = await ctx.tdb("naming_sizes").insert({
        series_id: String(body?.series_id ?? ""), label, width_mm: mm[0], depth_mm: mm[1], height_mm: mm[2],
        sort_order: Number(body?.sort_order) || 100, created_by: ctx.uid,
      }).select("id");
      if (error) return json({ error: /duplicate|unique/i.test(error.message) ? `${label} is already in this series` : error.message }, 400);
      return json({ ok: true, id: data?.[0]?.id });
    }
    if (kind === "series") {
      const code = String(body?.code ?? "").trim().toUpperCase();
      const name = String(body?.name ?? "").trim();
      if (!/^[A-Z][A-Z0-9]{0,5}$/.test(code)) return json({ error: "A series code is 1-6 capitals or digits, starting with a capital" }, 400);
      if (!name) return json({ error: "Name the series" }, 400);
      const { data, error } = await ctx.tdb("naming_series").insert({ code, name, is_default: false, created_by: ctx.uid }).select("id");
      if (error) return json({ error: /duplicate|unique/i.test(error.message) ? `${code} is already a series` : error.message }, 400);
      return json({ ok: true, id: data?.[0]?.id });
    }
    return json({ error: "Unknown kind" }, 400);
  } catch (e: any) {
    return json({ error: String(e?.message || e) }, 400);
  }
}

/**
 * Copy and change (0097): a new article with the changed naming fields, the same contents
 * and a name built from the fields. The old article is not touched; Replace everywhere
 * moves holders and keys afterwards, with its own preview.
 */
async function copyAndChange(body: any, ctx: Ctx): Promise<Response> {
  const id = String(body?.component_id ?? "").trim();
  if (!id) return json({ error: "component_id required" }, 400);
  const { patch, error } = fieldPatch(body?.fields);
  if (error) return json({ error }, 400);
  if (body?.fields && "part_type_id" in body.fields) patch.part_type_id = body.fields.part_type_id ? String(body.fields.part_type_id) : null;
  if ("name_size_id" in patch && !("name_series_id" in patch)) patch.name_series_id = null;

  const lists = namingLists(await loadNamingLists(ctx.tdb));
  const comps = await readAll(() => ctx.tdb("bom_components")
    .select(`id, name, part_number, type, lifecycle_status, attributes, part_type_id, ${NAMING_FIELDS}`).order("id"));
  const byId: Record<string, any> = {};
  for (const c of comps) byId[c.id] = c;
  const src = byId[id];
  if (!src) return json({ error: "Part not found" }, 404);
  const openLinks = await readAll(() => ctx.tdb("bom_edges").select("parent_id, child_id, child_group_id")
    .is("effective_to", null).order("id"));
  const generic = genericAssemblies(openLinks).has(id);
  if (patch.main_component_id && !openLinks.some((e: any) => e.parent_id === id && e.child_id === patch.main_component_id))
    return json({ error: "Choose a part this assembly holds" }, 400);

  const draft = { ...src, ...patch, id: "__copy__" };
  const built = buildName(draft, { ...byId, __copy__: draft }, lists, { generic });
  if (!built.name) return json({ error: `The new name is missing ${built.missing.map((m: string) => m.replace(/_/g, " ")).join(", ")}` }, 400);
  if (built.name.toLowerCase() === String(src.name).toLowerCase())
    return json({ error: "Change a naming field: the new article would get the same name" }, 400);
  // The source may build the same name (its name differs from its fields): the copy is
  // then the right-named article, and Replace everywhere moves holders and keys to it.
  const genericIds = genericAssemblies(openLinks);
  const twin = comps.find((o: any) => o.id !== id && !["inactive", "replaced"].includes(o.lifecycle_status) &&
    (String(o.name).toLowerCase() === built.name!.toLowerCase() || (hasNamingFields(o) &&
      buildName(o, byId, lists, { generic: genericIds.has(o.id) }).name?.toLowerCase() === built.name!.toLowerCase())));
  if (twin) return json({ error: `${twin.part_number} ${twin.name} already has that name: use it instead of a copy` }, 400);

  const { data, error: rErr } = await db.rpc("component_copy_and_change", {
    p_org: ctx.organizationId, p_src: id, p_fields: patch, p_name: built.name, p_user: ctx.uid,
  });
  if (rErr) return json({ error: bomRuleError(rErr.message) ?? rErr.message }, 400);
  return json({ ok: true, copy: data, from: { id, name: src.name, part_number: src.part_number } });
}
