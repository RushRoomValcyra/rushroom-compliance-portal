// The Variants page, phase B: maintain the model (docs/PLANNER_MAPPINGS.md
// "Variants page, phase B"). One change at a time:
//
//   previewVariantChange { change }               → what every live key gets before and after
//   saveVariantChange    { change, fingerprint }  → the same preview again; saves only when
//                                                   it is the one the person saw
//
// The rules and the preview are _shared/variant-change-core.mjs. The database
// triggers from 0085 hold the same rules (register, members carry the family's
// attributes, one member per combination), so a bug here cannot break them.
// Every write reaches bom_change_log through its triggers, so Order Operations
// flags the open lines a change touches.
//
// Phase C (family links, Make variants) saves through one database function
// per save (0087: variant_set_family_link, variant_make_variants), so each is
// one transaction.
import { json } from "../../_shared/http.ts";
import { db } from "../../_shared/env.ts";
import { ADMIN_KINDS, CHANGE_KINDS, previewVariantChange } from "../../_shared/variant-change-core.mjs";
import { gatherComponentsImpact, gatherKeysImpact } from "./bom-impact.ts";

export const VARIANT_EDIT_ACTIONS = new Set(["previewVariantChange", "saveVariantChange"]);

type Tdb = (table: string) => any;
type Key = { source_type: string; source_key: string };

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

/** Everything the resolver and the rules read, as rows. */
export async function loadVariantRows(tdb: Tdb) {
  const [mappings, components, edges, groups, members, attributes, values, families, family_groups, offers] = await Promise.all([
    readAll(() => tdb("planner_mappings").select("id, source_type, source_key, match, target_component_id, quantity_rule, fixed_quantity, mapping_revision, is_active").eq("is_active", true).order("id")),
    readAll(() => tdb("bom_components").select("id, part_number, oem_number, name, description, type, unit_of_measure, lifecycle_status, is_stocked, attributes, variant_of_id").order("id")),
    readAll(() => tdb("bom_edges").select("id, parent_id, child_id, child_group_id, slot_sources, variant_condition, quantity, fitting_stage").is("effective_to", null).eq("is_reference", false).order("id")),
    readAll(() => tdb("component_variant_groups").select("id, name, attributes, name_template").order("id")),
    readAll(() => tdb("component_variant_members").select("id, group_id, component_id").order("id")),
    readAll(() => tdb("variant_attributes").select("id, key, label, kind, sort_order").order("id")),
    readAll(() => tdb("variant_attribute_values").select("id, attribute_id, value, label, sort_order, retired_at").order("id")),
    readAll(() => tdb("product_families").select("id, code, name, status").order("id")),
    readAll(() => tdb("product_family_groups").select("id, family_id, group_id").order("id")),
    readAll(() => tdb("product_family_offers").select("id, family_id, attribute_value_id, status").order("id")),
  ]);
  return { mappings, components, edges, groups, members, attributes, values, families, family_groups, offers };
}

/** The live storefront keys: the Gateway's list and what the storefront emits, less storefront only. */
export async function liveKeys(tdb: Tdb, fetchStorefrontKeys: () => Promise<{ ok: boolean; keys: Key[] }>) {
  const [catalog, storefront] = await Promise.all([
    readAll(() => tdb("planner_catalog_entries").select("source_type, source_key, storefront_only").order("source_key")),
    fetchStorefrontKeys(),
  ]);
  const only = new Set(catalog.filter((r: any) => r.storefront_only).map((r: any) => `${r.source_type}:${r.source_key}`));
  const seen = new Map<string, Key>();
  for (const k of [...catalog, ...storefront.keys]) {
    const id = `${k.source_type}:${k.source_key}`;
    if (!only.has(id)) seen.set(id, { source_type: k.source_type, source_key: k.source_key });
  }
  return { keys: [...seen.values()], storefront_ok: storefront.ok };
}

function readChange(body: any) {
  const change = body?.change;
  if (!change || typeof change !== "object" || !CHANGE_KINDS.includes(change.kind)) return null;
  return change;
}

async function preview(tdb: Tdb, change: any, fetchStorefrontKeys: any) {
  const [rows, live] = await Promise.all([loadVariantRows(tdb), liveKeys(tdb, fetchStorefrontKeys)]);
  return { ...previewVariantChange({ rows, change, keys: live.keys }), storefront_ok: live.storefront_ok };
}

/** Carries out the preview's writes. Undoes the earlier ones of this save when a later one fails. */
async function carryOut(tdb: Tdb, writes: any[], ctx: { session: any; organizationId: string }) {
  const undo: (() => Promise<unknown>)[] = [];
  const now = new Date().toISOString();
  const fail = async (message: string) => {
    for (const u of undo.reverse()) { try { await u(); } catch { /* best effort */ } }
    throw new Error(message);
  };
  const created: Record<string, any> = {};
  for (const w of writes) {
    if (w.op === "rpc") {
      // One database function is the whole save (0087); nothing to undo here.
      const { data, error } = await db.rpc(w.fn, { p_org: ctx.organizationId, ...w.args, p_user: ctx.session.uid ?? null });
      if (error) await fail(error.message);
      created[w.fn] = data;
    } else if (w.op === "insert") {
      const { data, error } = await tdb(w.table).insert(w.row).select("id").maybeSingle();
      if (error) await fail(error.message);
      created[w.table] = data?.id;
      undo.push(() => tdb(w.table).delete().eq("id", data.id));
    } else if (w.op === "update") {
      const patch = { ...w.patch };
      if (patch.retired_at === "now") patch.retired_at = now;
      const fields = Object.keys(patch).join(", ");
      const { data: before } = await tdb(w.table).select(fields).eq("id", w.id).maybeSingle();
      const { error } = await tdb(w.table).update(w.table === "bom_components" ? { ...patch, updated_at: now, updated_by: ctx.session.uid ?? null } : patch).eq("id", w.id);
      if (error) await fail(error.message);
      if (before) undo.push(() => tdb(w.table).update(before).eq("id", w.id));
      if (w.history) {
        const c = w.history.component;
        const words = (a: any) => Object.entries(a || {}).map(([k, v]) => `${k}=${v}`).join(", ") || "none";
        const { error: hErr } = await tdb("bom_component_history").insert({
          component_id: c.id, changed_at: now, changed_by: ctx.session.uid ?? null, change_type: "updated",
          part_number: c.part_number, oem_number: c.oem_number, name: c.name, description: c.description,
          type: c.type, lifecycle_status: c.lifecycle_status,
          notes: `Attributes: ${words(w.history.before)} → ${words(w.history.after)}`,
        });
        if (hErr) await fail("History not written");
      }
    } else if (w.op === "delete") {
      let q = tdb(w.table).select("*");
      for (const [k, v] of Object.entries(w.match)) q = q.eq(k, v);
      const { data: gone } = await q.maybeSingle();
      let d = tdb(w.table).delete();
      for (const [k, v] of Object.entries(w.match)) d = d.eq(k, v);
      const { error } = await d;
      if (error) await fail(error.message);
      if (gone) undo.push(() => tdb(w.table).insert(gone));
    } else if (w.op === "supersede") {
      const { error } = await tdb("planner_mappings").update({ is_active: false, superseded_at: now }).eq("id", w.id);
      if (error) await fail(error.message);
      undo.push(() => tdb("planner_mappings").update({ is_active: true, superseded_at: null }).eq("id", w.id));
    } else if (w.op === "insert_base") {
      const { data: rev } = await tdb("planner_mappings").select("mapping_revision")
        .eq("source_type", w.row.source_type).eq("source_key", w.row.source_key).eq("match", "base")
        .order("mapping_revision", { ascending: false }).limit(1).maybeSingle();
      const label = ["All colours (Variants page)", now.slice(0, 10), ctx.session.email ?? null].filter(Boolean).join(" · ").slice(0, 160);
      const { data, error } = await tdb("planner_mappings").insert({
        ...w.row, mapping_revision: rev ? Number(rev.mapping_revision) + 1 : 1, is_active: true,
        release_label: label, created_by: ctx.session.uid ?? null,
      }).select("id").maybeSingle();
      if (error) await fail(error.message);
      created.planner_mappings = data?.id;
    } else {
      await fail(`Unknown write: ${w.op}`);
    }
  }
  return created;
}

const ruleWords = (m: string) => {
  const hit = /(?:variant_(?:register|attributes|family|slot)|BOM_RULE): (.*)$/.exec(m);
  if (hit) return hit[1];
  if (m.includes("BOM cycle detected")) return "That would make a loop: the assembly sits inside the variant group.";
  if (m.includes("component_variant_members_group_id_variant_value_key")) return "An article with that combination already exists. Open the dialog again.";
  if (m.includes("bom_edges_family_unconditional_unique")) return "The assembly already links that variant group. Open the tree again.";
  return m;
};

export async function handleVariantEdit(action: string, body: any, ctx: {
  role: string; isAdmin: boolean; tdb: Tdb; session: any; organizationId: string;
  fetchStorefrontKeys: () => Promise<{ ok: boolean; keys: Key[] }>;
}): Promise<Response> {
  if (ctx.role !== "rushroom") return json({ error: "Rushroom only" }, 403);
  const change = readChange(body);
  if (!change) return json({ error: `change.kind must be one of ${CHANGE_KINDS.join(", ")}` }, 400);
  // The register reaches every storefront key: admins only (Matte, 2026-12-06).
  const adminOnly = ADMIN_KINDS.has(change.kind);
  try {
    const p: any = await preview(ctx.tdb, change, ctx.fetchStorefrontKeys);
    const { writes, ...shown } = p;
    // Retire (Dec 7, decision 6): refused while an open order line holds one of
    // the articles, or a key in the colour. Asked on the preview and again on the
    // save, and refused too when Order Operations cannot answer.
    let retireOrders: any = null;
    if (change.kind === "family_retire" && !shown.problems.length) {
      const articles = shown.family?.retire?.articles || [];
      const names = Object.fromEntries(articles.map((a: any) => [a.id, { name: a.name, part_number: a.part_number }]));
      const [byPart, byKey] = await Promise.all([
        articles.length ? gatherComponentsImpact(articles.map((a: any) => a.id), names) : Promise.resolve({ orders: { status: "ok", lines: [] } }),
        shown.keys.length ? gatherKeysImpact(shown.keys.map((k: any) => ({ source_type: k.source_type, source_key: k.source_key }))) : Promise.resolve({ orders: { status: "ok", lines: [] } }),
      ]);
      const bad = [byPart.orders, byKey.orders].find((o: any) => o.status !== "ok");
      if (bad) {
        shown.problems = [...shown.problems, bad.status === "not_connected"
          ? "Order Operations is not connected, so open orders cannot be checked. Retire needs that check"
          : `Open orders could not be checked (${bad.error || "no answer"}). Try again`];
        retireOrders = bad;
      } else {
        const seen = new Map<string, any>();
        for (const l of [...byPart.orders.lines, ...byKey.orders.lines]) seen.set(`${l.order_id}:${l.order_number}`, l);
        const lines = [...seen.values()];
        retireOrders = { status: "ok", incomplete: false, lines };
        if (lines.length) {
          const numbers = [...new Set(lines.map((l: any) => l.order_number))];
          shown.problems = [...shown.problems, `Open orders still hold it: ${numbers.slice(0, 8).join(", ")}${numbers.length > 8 ? ` and ${numbers.length - 8} more` : ""}. Retire it once they have shipped`];
        }
      }
    }
    if (action === "previewVariantChange") {
      const touched = shown.keys.length ? shown.keys : (shown.family?.keys_using || []);
      const orders = retireOrders
        || (touched.length ? (await gatherKeysImpact(touched.map((k: any) => ({ source_type: k.source_type, source_key: k.source_key })))).orders : null);
      return json({ ...shown, orders, admin_only: adminOnly, can_save: !shown.problems.length && (!adminOnly || ctx.isAdmin) });
    }
    if (adminOnly && !ctx.isAdmin) return json({ error: change.kind.startsWith("family_") ? "Only an admin adds, phases out or retires a family's colours" : "Only an admin changes the attribute register" }, 403);
    if (shown.problems.length) return json({ error: shown.problems.join(". "), problems: shown.problems }, 400);
    if (String(body?.fingerprint ?? "") !== shown.fingerprint) {
      return json({ error: "Something changed since the preview. Look at the new preview before saving.", stale: true }, 409);
    }
    const created = await carryOut(ctx.tdb, writes, { session: ctx.session, organizationId: ctx.organizationId });
    return json({ ok: true, created, keys_changed: shown.keys.length });
  } catch (e: any) {
    return json({ error: ruleWords(String(e?.message || e)) }, 400);
  }
}
