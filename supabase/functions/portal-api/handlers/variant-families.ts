// Variants at scale, phase 2: the read-only screens (docs/PLANNER_MAPPINGS.md
// "Variants at scale"; Matte's nine decisions of 2026-12-07).
//
//   listProductFamilyPage { search?, status?, gaps_only?, limit?, offset? } → one page of families
//   getProductFamilyGrid  { family_id }                                     → offers, geometries, members
//   listVariantGaps       { state?, family_id?, search?, limit?, offset? }  → articles not ready, one page
//   listVariantNeeds      { family_id? }                                    → cells a live key waits for
//   listFamilyActions     { family_id?, limit?, offset? }                   → what to fix, per family
//                         (also with the service key, for agents: index.ts)
//
// The first three are one database function each (0088), paged and counted in
// SQL, so no screen loads every article. listVariantNeeds runs the resolver
// (contract v4) over the keys a base mapping covers; it is the slow part, and
// the screens ask for it beside the page rather than before it.
import { json } from "../../_shared/http.ts";
import { db } from "../../_shared/env.ts";
import { mappingLookup } from "../../_shared/variant-core.mjs";
import { missingVariants } from "./variant-coverage.ts";
import { liveKeys } from "./variant-edit.ts";
import { familyActions } from "../../_shared/family-actions-core.mjs";

export const VARIANT_FAMILY_ACTIONS = new Set(["listProductFamilyPage", "getProductFamilyGrid", "listVariantGaps", "listVariantNeeds", "listFamilyActions"]);

type Tdb = (table: string) => any;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES = ["draft", "active", "phasing_out", "retired"];
const GAP_STATES = ["no_supplier_no", "no_cost"];

const int = (v: unknown, dflt: number, max: number) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : dflt;
};
const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 80) : null);

async function rpc(fn: string, args: Record<string, unknown>) {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data;
}

export async function handleVariantFamilyAction(action: string, body: any, ctx: {
  role: string; tdb: Tdb; organizationId: string; fetchStorefrontKeys: any;
}): Promise<Response> {
  if (ctx.role !== "rushroom") return json({ error: "Rushroom only" }, 403);
  const org = ctx.organizationId;
  try {
    if (action === "listProductFamilyPage") {
      const status = STATUSES.includes(body?.status) ? body.status : null;
      return json(await rpc("variant_family_list", {
        p_org: org, p_search: text(body?.search), p_status: status, p_gaps_only: body?.gaps_only === true,
        p_limit: int(body?.limit, 50, 200), p_offset: int(body?.offset, 0, 1_000_000),
      }));
    }
    if (action === "getProductFamilyGrid") {
      if (!UUID.test(String(body?.family_id || ""))) return json({ error: "family_id required" }, 400);
      const grid = await familyGrid(ctx.tdb, org, body.family_id);
      if (!grid) return json({ error: "No such product family" }, 404);
      return json(grid);
    }
    if (action === "listFamilyActions") {
      if (body?.family_id && !UUID.test(String(body.family_id))) return json({ error: "family_id is not an id" }, 400);
      return json(await familyActionList(ctx.tdb, org, ctx.fetchStorefrontKeys, {
        familyId: body?.family_id || null, limit: int(body?.limit, 25, 100), offset: int(body?.offset, 0, 1_000_000) }));
    }
    if (action === "listVariantGaps") {
      if (body?.family_id && !UUID.test(String(body.family_id))) return json({ error: "family_id is not an id" }, 400);
      return json(await rpc("variant_gap_list", {
        p_org: org, p_state: GAP_STATES.includes(body?.state) ? body.state : null, p_family: body?.family_id || null,
        p_search: text(body?.search), p_limit: int(body?.limit, 100, 500), p_offset: int(body?.offset, 0, 1_000_000),
      }));
    }
    if (action === "listVariantNeeds") return json(await variantNeeds(ctx.tdb, ctx.fetchStorefrontKeys, body?.family_id || null));
  } catch (ex) {
    return json({ error: ex instanceof Error ? ex.message : String(ex) }, 400);
  }
  return json({ error: `Unknown action ${action}` }, 400);
}

/**
 * The cells a live storefront key waits for: per variant group, the
 * combinations the resolver found no member for, with the keys that wait.
 * Rolled up per product family for the list.
 */
async function variantNeeds(tdb: Tdb, fetchStorefrontKeys: any, familyId: string | null) {
  const [{ data: mappingRows, error: mErr }, live, { data: groups, error: gErr }, { data: links, error: lErr }] = await Promise.all([
    tdb("planner_mappings").select("id, source_type, source_key, match, target_component_id").eq("is_active", true),
    liveKeys(tdb, fetchStorefrontKeys),
    tdb("component_variant_groups").select("id, name"),
    familyId ? tdb("product_family_groups").select("family_id, group_id").eq("family_id", familyId)
             : tdb("product_family_groups").select("family_id, group_id"),
  ]);
  if (mErr || gErr || lErr) throw new Error((mErr || gErr || lErr).message);
  const covers = mappingLookup(mappingRows || []);
  const keys = live.keys.filter((k: any) => covers(k.source_type, k.source_key)?.match === "base");
  const gaps = await missingVariants(tdb, keys, { all: true });
  const groupByName = new Map<string, string>((groups || []).map((g: any) => [g.name, g.id]));
  const inScope = familyId ? new Set<string>((links || []).map((l: any) => l.group_id)) : null;
  // group id → combination code → { attributes, keys }
  const cells = new Map<string, Map<string, { attributes: any; keys: string[] }>>();
  for (const [key, list] of gaps.entries()) {
    for (const g of list as any[]) {
      const gid = groupByName.get(g.family_name);
      if (!gid || (inScope && !inScope.has(gid))) continue;
      const attrs = g.attributes || {};
      const code = Object.keys(attrs).sort().map((k) => `${k}=${attrs[k]}`).join(";");
      if (!cells.has(gid)) cells.set(gid, new Map());
      const byCode = cells.get(gid)!;
      if (!byCode.has(code)) byCode.set(code, { attributes: attrs, keys: [] });
      const cell = byCode.get(code)!;
      if (!cell.keys.includes(key)) cell.keys.push(key);
    }
  }
  const by_group: Record<string, { attributes: any; keys: string[] }[]> = {};
  for (const [gid, byCode] of cells) by_group[gid] = [...byCode.values()];
  const by_family: Record<string, number> = {};
  for (const l of links || []) {
    const n = by_group[l.group_id]?.length || 0;
    if (n) by_family[l.family_id] = (by_family[l.family_id] || 0) + n;
  }
  return { by_group, by_family, keys_checked: keys.length, storefront_ok: live.storefront_ok };
}

/** The family page's data: the grid function's answer plus the register values with their ids. */
async function familyGrid(tdb: Tdb, org: string, familyId: string) {
  const grid = await rpc("variant_family_grid", { p_org: org, p_family: familyId });
  if (!grid?.family) return null;
  // Phase 3: the register values of the attributes the family's geometries vary by,
  // with their ids, so the grid can add a colour, phase it out or create its articles.
  const keys = [...new Set((grid.geometries || []).flatMap((g: any) => g.attributes || []))];
  const { data: attrs, error: aErr } = keys.length
    ? await tdb("variant_attributes").select("id, key, label, sort_order, variant_attribute_values(id, value, label, sort_order, retired_at)").in("key", keys)
    : { data: [], error: null };
  if (aErr) throw new Error(aErr.message);
  const idOf = new Map<string, string>();
  const values = (attrs || []).sort((a: any, b: any) => a.sort_order - b.sort_order).map((a: any) => ({
    key: a.key, label: a.label,
    values: (a.variant_attribute_values || []).sort((x: any, y: any) => x.sort_order - y.sort_order).map((v: any) => {
      idOf.set(`${a.key}=${v.value}`, v.id);
      return { id: v.id, value: v.value, label: v.label, retired: !!v.retired_at };
    }),
  }));
  for (const o of grid.offers || []) o.value_id = idOf.get(`${o.attribute}=${o.value}`) ?? null;
  return { ...grid, register: values };
}

/**
 * What to fix, per product family (Matte 2026-12-08: action oriented): the same
 * list as the family page (family-actions-core.mjs). One family, or a page of the
 * families that are not retired, keeping only those with something to fix.
 * Each item names the fix: Create missing (family_create_missing) for missing
 * articles, the article ids for a missing OEM no. or cost.
 */
export async function familyActionList(tdb: Tdb, org: string, fetchStorefrontKeys: any, opts: { familyId: string | null; limit: number; offset: number }) {
  let families: any[];
  let total: number;
  if (opts.familyId) {
    families = [{ id: opts.familyId }];
    total = 1;
  } else {
    const { data, error, count } = await tdb("product_families").select("id, name", { count: "exact" })
      .neq("status", "retired").order("name").range(opts.offset, opts.offset + opts.limit - 1);
    if (error) throw new Error(error.message);
    families = data || [];
    total = count ?? families.length;
  }
  const [needs, grids] = await Promise.all([
    variantNeeds(tdb, fetchStorefrontKeys, opts.familyId).catch(() => null),
    Promise.all(families.map((f) => familyGrid(tdb, org, f.id))),
  ]);
  const out = [];
  for (const g of grids) {
    if (!g) continue;
    const items = familyActions(g, needs);
    if (items.length || opts.familyId) out.push({ family: { id: g.family.id, name: g.family.name, status: g.family.status }, items });
  }
  return { families: out, total, offset: opts.offset, limit: opts.limit,
    keys_checked: !!needs, storefront_ok: needs ? needs.storefront_ok : false };
}
