// Proposed actions for storefront keys nobody has mapped (Matte 2026-12-06:
// "why cannot the database + AI suggest what to do?"). docs/PLANNER_MAPPINGS.md,
// "Proposed actions".
// ============================================================================
// proposeKeyActions   every unmapped key with what the rules propose: map it to
//                     the assembly its older name maps to, copy a sibling's
//                     assembly in the new colour or size and map it, mark it
//                     storefront only, or leave it open (the AI suggestion or a
//                     person decides). Writes nothing.
// applyKeyProposals   does what was approved. Each item carries the fingerprint
//                     of the proposal that was shown; the proposals are worked
//                     out again and an item whose proposal changed is skipped,
//                     so nothing is applied that the person did not see.
// listKeyProposals    the same list for a nightly agent, on the resolver's
//                     service key (index.ts). Read only: approving stays a person's.
//
// The rules are _shared/key-proposal-core.mjs. Rushroom role only.
import { json } from "../../_shared/http.ts";
import { STOREFRONT_REASON_MAX } from "../../_shared/storefront-only-core.mjs";
import { mappingLookup } from "../../_shared/variant-core.mjs";
import {
  batchCreates, nameKey, proposalSummary, proposalFingerprint, proposeKeyActions,
} from "../../_shared/key-proposal-core.mjs";

export const KEY_PROPOSAL_ACTIONS = new Set(["proposeKeyActions", "applyKeyProposals"]);

/** Items per apply call: each new part is a few round trips, and the function has a time limit. */
export const APPLY_MAX = 40;

type Tdb = (table: string) => any;
type StorefrontFetch = () => Promise<{ ok: boolean; keys: { source_type: string; source_key: string }[]; error: string | null }>;
type Ctx = {
  role: string;
  tdb: Tdb;
  uid: string | null;
  email?: string | null;
  userName?: string | null;
  fetchStorefrontKeys: StorefrontFetch;
  cloneComponentRow: (tdb: Tdb, session: any, srcId: string, name?: string) => Promise<any>;
};

const RETIRED = new Set(["replaced", "obsolete", "withdrawn"]);
const EDGE_COLUMNS = "id, parent_id, child_id, quantity, reference_designator, sort_order, fitting_stage, variant_condition, is_reference";

async function all(q: any) {
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data || [];
}

/** Everything the rules read, loaded once. */
export async function loadProposalInputs(tdb: Tdb, fetchStorefrontKeys: StorefrontFetch) {
  const [catalog, mappings, components, edges, storefront] = await Promise.all([
    all(tdb("planner_catalog_entries").select("source_type, source_key, storefront_only, last_seen_in_orders_at")),
    all(tdb("planner_mappings").select("source_type, source_key, match, target_component_id").eq("is_active", true)),
    all(tdb("bom_components").select("id, name, part_number, type, lifecycle_status").limit(10_000)),
    // A family link (0085) has no child_id: the copy rules walk plain links only.
    all(tdb("bom_edges").select(EDGE_COLUMNS).is("effective_to", null).not("child_id", "is", null).limit(20_000)),
    fetchStorefrontKeys(),
  ]);
  const id = (t: string, k: string) => `${t}:${k}`;
  // A key is mapped by its own mapping or (0085) by a base mapping that covers
  // every colour and handle; a base-covered key missing an article in its
  // colour shows in the BOM check as missing_variant, not as a proposal.
  const covers = mappingLookup(mappings);
  const isMapped = (t: string, k: string) => !!covers(t, k);
  const emitted = new Set(storefront.keys.map((k) => id(k.source_type, k.source_key)));
  const keys: any[] = [];
  const seen = new Set<string>();
  for (const r of catalog) {
    const i = id(r.source_type, r.source_key);
    seen.add(i);
    if (r.storefront_only || isMapped(r.source_type, r.source_key)) continue;
    keys.push({ source_type: r.source_type, source_key: r.source_key, last_seen_in_orders_at: r.last_seen_in_orders_at,
      in_storefront: storefront.ok ? emitted.has(i) : null });
  }
  for (const k of storefront.keys) {
    const i = id(k.source_type, k.source_key);
    if (seen.has(i) || isMapped(k.source_type, k.source_key)) continue;
    keys.push({ ...k, last_seen_in_orders_at: null, in_storefront: true });
  }
  keys.sort((a, b) => a.source_type.localeCompare(b.source_type) || a.source_key.localeCompare(b.source_key));
  // The sibling rules compare key names: only exact mappings name a whole key.
  return { keys, mappings: mappings.filter((m: any) => (m.match ?? "exact") === "exact"), components, edges, storefront };
}

export async function listProposals(tdb: Tdb, fetchStorefrontKeys: StorefrontFetch, keep: string[] = []) {
  const input = await loadProposalInputs(tdb, fetchStorefrontKeys);
  const proposals = proposeKeyActions({ ...input, storefrontKnown: input.storefront.ok, keep });
  return {
    proposals,
    new_parts: batchCreates(proposals).map((c: any) => ({ name: c.name, type: c.type, from_id: c.from_id, from_name: c.from_name })),
    summary: proposalSummary(proposals),
    storefront: { ok: input.storefront.ok, error: input.storefront.error, count: input.storefront.keys.length },
    input,
  };
}

const keepList = (raw: unknown) => Array.isArray(raw) ? raw.map(String).filter((s) => /^[0-9a-f-]{36}$/i.test(s)).slice(0, 500) : [];

async function insertMapping(tdb: Tdb, ctx: Ctx, sourceType: string, sourceKey: string, targetId: string, label: string) {
  const { data: active } = await tdb("planner_mappings").select("id, target_component_id")
    .eq("source_type", sourceType).eq("source_key", sourceKey).eq("match", "exact").eq("is_active", true).maybeSingle();
  if (active) return active.target_component_id === targetId ? null : "The key was mapped meanwhile";
  const { data: last } = await tdb("planner_mappings").select("mapping_revision")
    .eq("source_type", sourceType).eq("source_key", sourceKey).eq("match", "exact")
    .order("mapping_revision", { ascending: false }).limit(1).maybeSingle();
  const { error } = await tdb("planner_mappings").insert({
    source_type: sourceType, source_key: sourceKey, target_component_id: targetId,
    quantity_rule: "cart_quantity", fixed_quantity: null,
    mapping_revision: last ? Number(last.mapping_revision) + 1 : 1,
    is_active: true, release_label: label, supersedes_id: null, created_by: ctx.uid,
  });
  if (error) {
    if (/planner_key_storefront_only/.test(error.message)) return "The key is marked storefront only";
    return error.message;
  }
  await tdb("planner_catalog_entries").upsert(
    { source_type: sourceType, source_key: sourceKey, label: sourceKey, updated_at: new Date().toISOString(), updated_by: ctx.uid },
    { onConflict: "organization_id,source_type,source_key", ignoreDuplicates: true },
  );
  return null;
}

async function markStorefrontOnly(tdb: Tdb, ctx: Ctx, sourceType: string, sourceKey: string, reason: string) {
  const now = new Date().toISOString();
  const mark = {
    storefront_only: true, storefront_only_reason: reason.slice(0, STOREFRONT_REASON_MAX),
    storefront_only_by: ctx.uid, storefront_only_by_name: ctx.userName || ctx.email || null,
    storefront_only_at: now, updated_at: now, updated_by: ctx.uid,
  };
  let { data, error } = await tdb("planner_catalog_entries").update(mark)
    .eq("source_type", sourceType).eq("source_key", sourceKey).select("source_key").maybeSingle();
  if (!error && !data) {
    ({ error } = await tdb("planner_catalog_entries")
      .insert({ source_type: sourceType, source_key: sourceKey, label: sourceKey, created_by: ctx.uid, ...mark }));
  }
  if (error) return /planner_key_mapped/.test(error.message) ? "The key was mapped meanwhile" : error.message;
  return null;
}

/**
 * Creates one planned part: a copy of its source with the new name, the source's
 * links copied with each child resolved, then active. A part another proposal (or
 * a person) made meanwhile under that name is used instead.
 */
async function createPart(tdb: Tdb, ctx: Ctx, cr: any, made: Map<string, string>, byName: Map<string, any>, edgesById: Map<string, any>) {
  const key = nameKey(cr.name);
  if (made.has(key)) return { id: made.get(key)!, created: false };
  const existing = byName.get(key);
  if (existing) { made.set(key, existing.id); return { id: existing.id, created: false }; }
  const resolve = (ref: any) => ref.id ?? made.get(nameKey(ref.name));
  const rows: any[] = [];
  for (const e of cr.edges) {
    const childId = resolve(e.child);
    const src = edgesById.get(e.edge_id);
    if (!childId || !src) return { error: `A part below “${cr.name}” is missing` };
    rows.push({
      child_id: childId, quantity: src.quantity, reference_designator: src.reference_designator,
      sort_order: src.sort_order ?? 0, fitting_stage: src.fitting_stage ?? null,
      variant_condition: src.variant_condition ?? null, is_reference: src.is_reference === true,
    });
  }
  const copy = await ctx.cloneComponentRow(tdb, { uid: ctx.uid }, cr.from_id, cr.name);
  if (copy.error) return { error: `Copying “${cr.from_name}” failed: ${copy.error}` };
  if (rows.length) {
    const { error } = await tdb("bom_edges").insert(rows.map((r) => ({ ...r, parent_id: copy.id })));
    if (error) return { error: `“${cr.name}” was created, but its parts could not be linked: ${error.message}`, id: copy.id };
  }
  // Active, so the resolver uses it; it still needs a supplier and a cost (the result lists it).
  const { error: actErr } = await tdb("bom_components")
    .update({ lifecycle_status: "active", updated_at: new Date().toISOString(), updated_by: ctx.uid }).eq("id", copy.id);
  if (actErr) return { error: `“${cr.name}” was created but could not be set active: ${actErr.message}`, id: copy.id };
  made.set(key, copy.id);
  return { id: copy.id as string, created: true, part_number: copy.part_number as string, name: cr.name };
}

export async function applyProposals(body: any, ctx: Ctx) {
  const items = Array.isArray(body?.items) ? body.items.slice(0, APPLY_MAX) : [];
  if (!items.length) return { status: 400, body: { error: `items required (at most ${APPLY_MAX})` } };
  const { proposals, input } = await listProposals(ctx.tdb, ctx.fetchStorefrontKeys, keepList(body?.keep));
  const byKey = new Map(proposals.map((p: any) => [`${p.source_type}:${p.source_key}`, p]));
  const byName = new Map<string, any>();
  for (const c of input.components) if (!RETIRED.has(c.lifecycle_status) && !byName.has(nameKey(c.name))) byName.set(nameKey(c.name), c);
  const edgesById = new Map<string, any>(input.edges.map((e: any) => [e.id as string, e]));
  const made = new Map<string, string>();
  const label = ["Proposed actions", new Date().toISOString().slice(0, 10), ctx.email ?? null].filter(Boolean).join(" · ").slice(0, 160);
  const results: any[] = [];
  const created: any[] = [];

  for (const item of items) {
    const sourceType = String(item?.source_type ?? ""), sourceKey = String(item?.source_key ?? "");
    const res: any = { source_type: sourceType, source_key: sourceKey };
    results.push(res);
    const p: any = byKey.get(`${sourceType}:${sourceKey}`);
    if (!p) { res.status = "skipped"; res.reason = "The key is mapped or marked meanwhile"; continue; }
    if (p.kind === "open") { res.status = "skipped"; res.reason = "Nothing is proposed for this key"; continue; }
    if (p.kind === "waits") { res.status = "skipped"; res.reason = "A new colour waits for the colour variant model; nothing is copied"; continue; }
    if (String(item?.fingerprint ?? "") !== proposalFingerprint(p)) { res.status = "skipped"; res.reason = "The proposal changed since you looked: check again"; continue; }
    try {
      if (p.kind === "storefront_only") {
        const err = await markStorefrontOnly(ctx.tdb, ctx, sourceType, sourceKey, String(item?.reason || p.reason));
        if (err) { res.status = "failed"; res.reason = err; } else { res.status = "storefront_only"; }
        continue;
      }
      let targetId: string | undefined = p.target?.id;
      if (p.kind === "variant") {
        for (const cr of p.plan.creates) {
          const r: any = await createPart(ctx.tdb, ctx, cr, made, byName, edgesById);
          if (r.error) throw new Error(r.error);
          if (r.created) created.push({ id: r.id, part_number: r.part_number, name: r.name, from_name: cr.from_name });
        }
        const root = p.plan.root;
        targetId = root.id ?? made.get(nameKey(root.name));
      }
      if (!targetId) throw new Error("The assembly to map to is missing");
      const err = await insertMapping(ctx.tdb, ctx, sourceType, sourceKey, targetId, label);
      if (err) { res.status = "failed"; res.reason = err; } else { res.status = "mapped"; res.target_component_id = targetId; }
    } catch (e: any) {
      res.status = "failed"; res.reason = String(e?.message || e);
    }
  }
  return { status: 200, body: { ok: true, results, created, needs_attention: created.map((c) => ({ ...c, note: "needs a supplier and a cost" })) } };
}

export async function handleKeyProposalAction(action: string, body: any, ctx: Ctx): Promise<Response> {
  if (ctx.role !== "rushroom") return json({ error: "Rushroom only" }, 403);
  try {
    if (action === "proposeKeyActions") {
      const { proposals, new_parts, summary, storefront } = await listProposals(ctx.tdb, ctx.fetchStorefrontKeys, keepList(body?.keep));
      return json({ proposals, new_parts, summary, storefront });
    }
    const r = await applyProposals(body, ctx);
    return json(r.body, r.status);
  } catch (e: any) {
    return json({ error: String(e?.message || e) }, 400);
  }
}
