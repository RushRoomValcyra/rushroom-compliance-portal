// Supplier import (docs/PLANNER_MAPPINGS.md "Supplier import"; Matte 2026-12-08).
//
//   previewSupplierImport { text, columns?, supplier_id?, currency? }
//       → the sheet's headers and guessed columns, every row with what it
//         changes, the counts, the end-to-end impact and a fingerprint.
//   saveSupplierImport    { text, columns, supplier_id?, currency?, fingerprint }
//       → builds the same plan again; saves only when the fingerprint matches,
//         with one database function, supplier_import_save() (0091).
//
// Writes nothing until Save. The sheet's number is the OEM number (the maker's
// own, component_metadata.manufacturer_part_number); Supplier part no. is left
// alone. An empty cell leaves the value as it is.
import { json } from "../../_shared/http.ts";
import { db } from "../../_shared/env.ts";
import { FIELDS, guessColumns, importFingerprint, importImpact, MAX_ROWS, parseSheet, planImport } from "../../_shared/supplier-import-core.mjs";
import { gatherComponentsImpact } from "./bom-impact.ts";

export const SUPPLIER_IMPORT_ACTIONS = new Set(["previewSupplierImport", "saveSupplierImport"]);

type Tdb = (table: string) => any;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TEXT = 2_000_000;
/** Rows shown in the preview; the counts and the save cover every row. */
const SHOW_ROWS = 500;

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

const ruleWords = (m: string) => {
  const hit = /BOM_RULE: (.*)$/.exec(m);
  return hit ? hit[1] : m;
};

function columnsFrom(body: any, headers: string[]) {
  const guessed = guessColumns(headers);
  if (!body?.columns || typeof body.columns !== "object") return guessed;
  const out: Record<string, number | null> = {};
  for (const f of FIELDS) {
    const v = body.columns[f];
    out[f] = Number.isInteger(v) && v >= 0 && v < headers.length ? v : null;
  }
  return out;
}

async function buildPlan(tdb: Tdb, body: any) {
  const raw = typeof body?.text === "string" ? body.text : "";
  if (!raw.trim()) throw new Error("Paste the sheet, or choose a CSV file");
  if (raw.length > MAX_TEXT) throw new Error("The sheet is larger than 2 MB. Split it in two");
  const sheet = parseSheet(raw);
  if (!sheet.headers.length || !sheet.rows.length) throw new Error("The sheet needs a header row and at least one row under it");
  const columns = columnsFrom(body, sheet.headers);
  const supplierId = typeof body?.supplier_id === "string" && UUID.test(body.supplier_id) ? body.supplier_id : null;

  const [components, members, metadata, costs, suppliers] = await Promise.all([
    readAll(() => tdb("bom_components").select("id, part_number, name, lifecycle_status, variant_of_id").order("id")),
    readAll(() => tdb("component_variant_members").select("group_id, component_id").order("id")),
    readAll(() => tdb("component_metadata").select("component_id, manufacturer_part_number, preferred_supplier_id, preferred_supplier_name").order("component_id")),
    readAll(() => tdb("component_costs").select("component_id, unit_cost, unit_currency, supplier_id").eq("kind", "actual").order("component_id")),
    readAll(() => tdb("suppliers").select("id, name, aliases, status, currency").order("name")),
  ]);
  const memberIds = new Set(members.map((m: any) => m.component_id));
  const live = components.filter((c: any) => !["inactive", "replaced"].includes(c.lifecycle_status))
    .map((c: any) => ({ ...c, variant: memberIds.has(c.id) }));
  const plan = planImport({
    rows: sheet.rows, headers: sheet.headers, columns, components: live, metadata, costs, suppliers,
    supplier_id: supplierId, currency: typeof body?.currency === "string" ? body.currency.toUpperCase() : null,
  });
  return { sheet, columns, plan, components, members, suppliers };
}

export async function handleSupplierImport(action: string, body: any, ctx: { role: string; tdb: Tdb; organizationId: string; uid: string | null }): Promise<Response> {
  if (ctx.role !== "rushroom") return json({ error: "Rushroom only" }, 403);
  try {
    const { sheet, columns, plan, components, members, suppliers } = await buildPlan(ctx.tdb, body);
    const fingerprint = importFingerprint(plan);

    if (action === "previewSupplierImport") {
      // End to end (Matte 2026-12-02): the assemblies whose cost roll-up moves,
      // the keys whose BOM reaches a re-costed article, and the open order lines
      // that hold one. Only a cost reaches anything; nothing in the BOM moves.
      let impact: any = { costed: [], assemblies: [], keys: [] };
      let orders: any = null;
      if (plan.counts.cost) {
        const [edges, mappings] = await Promise.all([
          readAll(() => ctx.tdb("bom_edges").select("id, parent_id, child_id, child_group_id").is("effective_to", null).eq("is_reference", false).order("id")),
          readAll(() => ctx.tdb("planner_mappings").select("id, source_type, source_key, match, target_component_id, mapping_revision").eq("is_active", true).order("id")),
        ]);
        impact = importImpact({ writes: plan.writes, edges, members, components, mappings });
        const names = Object.fromEntries(components.map((c: any) => [c.id, c]));
        orders = (await gatherComponentsImpact(impact.costed, names).catch((e: any) => ({ orders: { status: "failed", error: String(e?.message || e) } }))).orders;
      }
      const shown = plan.items.filter((it: any) => it.status !== "skip" && it.status !== "same").slice(0, SHOW_ROWS);
      return json({
        headers: sheet.headers, columns, too_many: sheet.too_many, max_rows: MAX_ROWS,
        sample: sheet.rows.slice(0, 3),
        counts: plan.counts, problems: plan.problems,
        items: shown, items_hidden: plan.items.filter((it: any) => it.status !== "skip" && it.status !== "same").length - shown.length,
        impact: { assemblies: impact.assemblies.slice(0, 50), assemblies_total: impact.assemblies.length, keys: impact.keys.slice(0, 100), keys_total: impact.keys.length },
        orders,
        suppliers: suppliers.filter((s: any) => s.status !== "inactive").map((s: any) => ({ id: s.id, name: s.name, currency: s.currency || null })),
        fingerprint, can_save: !plan.problems.length && plan.writes.length > 0,
      });
    }

    if (action === "saveSupplierImport") {
      if (plan.problems.length) return json({ error: plan.problems.join(". "), problems: plan.problems }, 400);
      if (!plan.writes.length) return json({ error: "Nothing to save: every matched row is already as the sheet says" }, 400);
      if (String(body?.fingerprint ?? "") !== fingerprint) {
        return json({ error: "Something changed since the preview. Look at the new preview before saving.", stale: true }, 409);
      }
      const { data, error } = await db.rpc("supplier_import_save", { p_org: ctx.organizationId, p_items: plan.writes, p_user: ctx.uid });
      if (error) return json({ error: ruleWords(error.message) }, 400);
      return json({ ok: true, saved: data });
    }
  } catch (e: any) {
    return json({ error: ruleWords(String(e?.message || e)) }, 400);
  }
  return json({ error: `Unknown action ${action}` }, 400);
}
