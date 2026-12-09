// The end-to-end impact of a BOM change (docs/BOM_IMPACT.md).
// ============================================================================
// previewBomImpact — for one part: every assembly above it, every active
//   storefront key whose BOM reaches it (directly or through those assemblies),
//   and the open order lines in Order Operations that hold it or any of those
//   assemblies. Writes nothing. Replace everywhere, unlink, delete and set
//   inactive all show it before Save; which keys and orders a given change
//   touches is decided in the browser with _shared/bom-impact-core.mjs.
//
// Rushroom role only: supplier.html loads the same app.js.
import { json } from "../../_shared/http.ts";
import { ancestorsOf, keysReaching, MAX_DEPTH } from "../../_shared/bom-impact-core.mjs";
import { keyFindings } from "./bom-consistency.ts";
import { mappingFor, plainEdges } from "../../_shared/variant-core.mjs";

export const IMPACT_ACTIONS = new Set(["previewBomImpact", "previewKeyImpact"]);

/** Ids per `.in()` filter, so the request URL stays short. */
const CHUNK = 150;
/** Order Operations takes at most this many ids per call (item 0086). */
const ORDER_IDS_MAX = 200;

type Tdb = (table: string) => any;

function chunks<T>(values: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += CHUNK) out.push(values.slice(i, i + CHUNK));
  return out;
}

async function edgesAbove(tdb: Tdb, partId: string) {
  // Plain links, plus (0085) the family links that hold a part as a member and
  // the generic assembly above each stocked variant: a base key maps to the
  // generic and reaches the part through either (plainEdges in variant-core).
  const edges: { id: string; parent_id: string; child_id: string }[] = [];
  const seen = new Set<string>([partId]);
  let frontier = [partId];
  for (let depth = 0; frontier.length && depth < MAX_DEPTH; depth++) {
    const next: string[] = [];
    for (const part of chunks(frontier)) {
      const [{ data, error }, { data: members, error: me }, { data: variants, error: ve }] = await Promise.all([
        tdb("bom_edges").select("id, parent_id, child_id").in("child_id", part).is("effective_to", null),
        tdb("component_variant_members").select("group_id, component_id").in("component_id", part),
        tdb("bom_components").select("id, variant_of_id").in("id", part).not("variant_of_id", "is", null),
      ]);
      if (error || me || ve) throw new Error((error || me || ve).message);
      const found: any[] = [...(data || [])];
      const groups = [...new Set((members || []).map((m: any) => m.group_id))];
      if (groups.length) {
        const { data: famEdges, error: fe } = await tdb("bom_edges").select("id, parent_id, child_group_id")
          .in("child_group_id", groups).is("effective_to", null);
        if (fe) throw new Error(fe.message);
        found.push(...plainEdges(famEdges || [], members || []));
      }
      found.push(...plainEdges([], [], variants || []));
      for (const e of found) {
        edges.push({ id: e.id, parent_id: e.parent_id, child_id: e.child_id });
        if (!seen.has(e.parent_id)) { seen.add(e.parent_id); next.push(e.parent_id); }
      }
    }
    frontier = next;
  }
  return edges;
}

async function ordersHolding(ids: string[], names: Record<string, any>, sourceKeys: { source_type: string; source_key: string }[] = []) {
  const base = (Deno.env.get("ORDER_OPERATIONS_URL") ?? "").replace(/\/+$/, "");
  const key = Deno.env.get("ORDER_OPERATIONS_BOM_USAGE_KEY") ?? "";
  if (!base || !key) return { status: "not_connected" as const };
  const asked = ids.slice(0, ORDER_IDS_MAX);
  try {
    const res = await fetch(`${base}/api/v1/bom-usage`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      // source_keys: lines whose configuration holds the key (Order Operations item 0089).
      body: JSON.stringify({ contract_version: 1, component_ids: asked, ...(sourceKeys.length ? { source_keys: sourceKeys } : {}) }),
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) throw new Error(`Order Operations answered ${res.status}`);
    const body = await res.json();
    if (!body || !Array.isArray(body.lines)) throw new Error("Unexpected answer from Order Operations");
    return {
      status: "ok" as const,
      // An assembly chain longer than one call takes: say so rather than imply "no orders".
      incomplete: ids.length > asked.length,
      open_lines: Number(body.open_lines) || 0,
      lines_without_bom: Number(body.lines_without_bom) || 0,
      lines: body.lines.map((l: any) => ({
        order_id: l.order_id,
        order_number: l.order_number,
        order_stage: l.order_stage,
        order_url: l.order_url,
        components: (l.components || []).map((c: any) => ({
          pim_component_id: c.pim_component_id,
          quantity: Number(c.quantity),
          name: names[c.pim_component_id]?.name ?? c.pim_component_id,
          part_number: names[c.pim_component_id]?.part_number ?? null,
        })),
        keys: Array.isArray(l.keys) ? l.keys : [],
      })),
    };
  } catch (e: any) {
    return { status: "failed" as const, error: String(e?.message || e) };
  }
}

/** Everything the panel needs for one part. Shared with previewReplaceComponent. */
export async function gatherImpact(tdb: Tdb, partId: string) {
  const edges = await edgesAbove(tdb, partId);
  const ancestors = ancestorsOf(partId, edges);
  const ids = [partId, ...ancestors.keys()];

  const components: Record<string, any> = {};
  const mappings: any[] = [];
  for (const part of chunks(ids)) {
    const [{ data: comps, error: ce }, { data: maps, error: me }] = await Promise.all([
      tdb("bom_components").select("id, name, part_number, type, lifecycle_status").in("id", part),
      tdb("planner_mappings").select("id, source_type, source_key, match, target_component_id, mapping_revision")
        .eq("is_active", true).in("target_component_id", part),
    ]);
    if (ce || me) throw new Error((ce || me).message);
    for (const c of comps || []) components[c.id] = c;
    mappings.push(...(maps || []));
  }
  if (!components[partId]) return null;

  // 0099: a stocked variant follows its generic. A change to a generic, or to a part
  // inside one, reaches the variants too, and orders hold the variants.
  const variantsOfPart: any[] = [];
  for (const part of chunks(ids)) {
    const { data: vs, error: ve } = await tdb("bom_components").select("id, name, part_number, type, lifecycle_status, variant_of_id")
      .in("variant_of_id", part).not("lifecycle_status", "in", "(inactive,replaced)");
    if (ve) throw new Error(ve.message);
    for (const v of vs || []) {
      components[v.id] = v;
      if (v.variant_of_id === partId) { variantsOfPart.push(v); continue; }
      const a = ancestors.get(v.variant_of_id);
      if (a && !ancestors.has(v.id)) ancestors.set(v.id, { depth: a.depth, via: new Set(a.via) });
    }
  }

  const firstLevel = edges.filter((e) => e.child_id === partId);
  // Nearest first, so the order lookup keeps the assemblies that matter most
  // when the chain is longer than one call takes.
  const byDepth = [...ancestors.entries()].sort((a, b) => a[1].depth - b[1].depth);
  const keys = keysReaching(partId, ancestors, mappings, components);
  const keyIds = new Set(keys.map((k: any) => k.mapping_id));
  const [orders, findings] = await Promise.all([
    ordersHolding([partId, ...variantsOfPart.map((v) => v.id), ...byDepth.map(([id]) => id)], components),
    keys.length
      ? keyFindings(tdb).then((all: any[]) => all.filter((f) => keyIds.has(f.mapping_id))).catch(() => null)
      : Promise.resolve([]),
  ]);
  return {
    part: components[partId],
    // The stocked variants of the part, which change with it (0099).
    variants: variantsOfPart.map((v) => ({ id: v.id, name: v.name, part_number: v.part_number ?? null })),
    first_level_edges: firstLevel.map((e) => ({ edge_id: e.id, parent_id: e.parent_id, parent_name: components[e.parent_id]?.name ?? e.parent_id })),
    ancestors: byDepth.map(([id, a]) => ({
      id, name: components[id]?.name ?? id, part_number: components[id]?.part_number ?? null,
      depth: a.depth, via_edge_ids: [...a.via].sort(),
      variant_of: components[id]?.variant_of_id ?? null,
    })),
    keys,
    // Keys among these that miss what the rest of their family holds (docs/BOM_CONSISTENCY.md).
    key_findings: findings,
    orders,
  };
}

/**
 * previewKeyImpact — for one storefront key: its mapping today, and the open
 * order lines whose configuration holds the key (Order Operations item 0089).
 * Shown before a mapping is created, changes target, is switched off or on,
 * and before a key is marked storefront only or unmarked.
 */
export async function gatherKeyImpact(tdb: Tdb, sourceType: string, sourceKey: string) {
  // The mapping the resolver would use: the key's own, else (0085) the base
  // mapping that covers it. A switched-off exact mapping is shown when nothing
  // else covers the key, so it can be switched on again.
  const { data: active, error } = await tdb("planner_mappings")
    .select("id, source_type, source_key, match, target_component_id, is_active, mapping_revision")
    .eq("source_type", sourceType).eq("is_active", true);
  if (error) throw new Error(error.message);
  const covered = mappingFor(sourceType, sourceKey, active || []);
  let m: any = covered?.mapping ?? null;
  if (!m) {
    const { data: maps, error: pe } = await tdb("planner_mappings")
      .select("id, target_component_id, is_active, mapping_revision")
      .eq("source_type", sourceType).eq("source_key", sourceKey).eq("match", "exact")
      .order("mapping_revision", { ascending: false }).limit(1);
    if (pe) throw new Error(pe.message);
    m = (maps || [])[0] || null;
  }
  let targetName: string | null = null;
  if (m?.target_component_id) {
    const { data: c } = await tdb("bom_components").select("name").eq("id", m.target_component_id).maybeSingle();
    targetName = c?.name ?? null;
  }
  const orders: any = await ordersHolding([], {}, [{ source_type: sourceType, source_key: sourceKey }]);
  if (orders.status === "ok") orders.lines = orders.lines.filter((l: any) => l.keys.length);
  return {
    current: m ? {
      mapping_id: m.id, is_active: !!m.is_active, target_component_id: m.target_component_id, target_name: targetName,
      match: covered?.match ?? "exact", ...(covered?.match === "base" ? { base_key: m.source_key } : {}),
    } : null,
    orders,
  };
}

/**
 * The same for a batch of keys (Proposed actions, docs/PLANNER_MAPPINGS.md):
 * the open order lines whose configuration holds any of them. Order Operations
 * takes 200 keys per call, so a bigger batch is asked in turns.
 */
export async function gatherKeysImpact(keys: { source_type: string; source_key: string }[]) {
  const lines: any[] = [];
  let open = 0;
  for (let i = 0; i < keys.length; i += ORDER_IDS_MAX) {
    const orders: any = await ordersHolding([], {}, keys.slice(i, i + ORDER_IDS_MAX));
    if (orders.status !== "ok") return { orders };
    open = Math.max(open, orders.open_lines);
    for (const l of orders.lines) if (l.keys.length) lines.push(l);
  }
  return { orders: { status: "ok", incomplete: false, open_lines: open, lines_without_bom: 0, lines } };
}

/**
 * The open order lines that hold any of these components, asked in turns of
 * ORDER_IDS_MAX. Retire (variant_family_retire) is refused while one does.
 */
export async function gatherComponentsImpact(ids: string[], names: Record<string, any> = {}) {
  const lines: any[] = [];
  let open = 0;
  for (let i = 0; i < ids.length; i += ORDER_IDS_MAX) {
    const orders: any = await ordersHolding(ids.slice(i, i + ORDER_IDS_MAX), names);
    if (orders.status !== "ok") return { orders };
    open = Math.max(open, orders.open_lines);
    for (const l of orders.lines) if (l.components.length) lines.push(l);
  }
  return { orders: { status: "ok", incomplete: false, open_lines: open, lines_without_bom: 0, lines } };
}

export async function handleImpactAction(action: string, body: any, ctx: { role: string; tdb: Tdb }): Promise<Response> {
  if (ctx.role !== "rushroom") return json({ error: "Not authorised" }, 403);
  if (action === "previewKeyImpact" && Array.isArray(body?.keys)) {
    const keys = body.keys.slice(0, 1000).map((k: any) => ({ source_type: String(k?.source_type ?? "").trim(), source_key: String(k?.source_key ?? "").trim() }))
      .filter((k: any) => k.source_type && k.source_key);
    if (!keys.length) return json({ error: "keys required" }, 400);
    return json(await gatherKeysImpact(keys));
  }
  if (action === "previewKeyImpact") {
    const sourceType = String(body?.source_type ?? "").trim();
    const sourceKey = String(body?.source_key ?? "").trim();
    if (!sourceType || !sourceKey) return json({ error: "source_type and source_key required" }, 400);
    try {
      return json(await gatherKeyImpact(ctx.tdb, sourceType, sourceKey));
    } catch (e: any) {
      return json({ error: String(e?.message || e) }, 400);
    }
  }
  const partId = body?.component_id ? String(body.component_id) : "";
  if (!partId) return json({ error: "component_id required" }, 400);
  try {
    const impact = await gatherImpact(ctx.tdb, partId);
    if (!impact) return json({ error: "Part not found" }, 404);
    return json(impact);
  } catch (e: any) {
    return json({ error: String(e?.message || e) }, 400);
  }
}
