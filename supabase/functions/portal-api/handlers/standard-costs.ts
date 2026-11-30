// Standard cost of delivery and installation (Order Operations' item 0077).
// ============================================================================
// listStandardCosts: Order Operations' service action, contract v1. index.ts
// checks the key (operationsServiceRefusal) and passes the seed organisation's
// tdb; this answers every version, oldest first (docs/PLANNER_MAPPINGS.md).
//
// listStandardCostVersions / addStandardCostVersion: the portal's form, for the
// platform owner only (an admin of the seed organisation, index.ts
// isPlatformOwner). It reads and adds in the seed organisation, the same one
// listStandardCosts answers from, so an admin of another organisation can
// neither add versions Order Operations never reads nor see an empty list.
// The table is insert-only (0077);
// a version is replaced by adding one from a later date, never edited.
// The rules live in _shared/standard-costs-core.mjs.
import { json } from "../../_shared/http.ts";
import { RUSHROOM_ORG_ID, makeTdb } from "../../_shared/tenant.ts";
import {
  STANDARD_COST_COLUMNS, checkNewVersion, listStandardCostsAnswer, listStandardCostsRefusal, stockholmToday,
} from "../../_shared/standard-costs-core.mjs";

export const STANDARD_COST_ACTIONS = new Set(["listStandardCostVersions", "addStandardCostVersion"]);

type Ctx = {
  role: string;
  isPlatformOwner: boolean;
  uid: string | null;
};

const today = () => stockholmToday();

async function readVersions(tdb: (table: string) => any) {
  return await tdb("standard_cost_versions").select(STANDARD_COST_COLUMNS)
    .order("valid_from", { ascending: true }).order("currency", { ascending: true });
}

export async function handleListStandardCosts(body: any, tdb: (table: string) => any): Promise<Response> {
  const refusal = listStandardCostsRefusal(body);
  if (refusal) return json(refusal, 400);
  const { data, error } = await readVersions(tdb);
  if (error) return json({ error: "Standard costs are unavailable" }, 502);
  return json(listStandardCostsAnswer(data));
}

export async function handleStandardCostAction(action: string, body: any, ctx: Ctx): Promise<Response> {
  if (ctx.role !== "rushroom" || !ctx.isPlatformOwner) return json({ error: "Platform operators only" }, 403);
  const tdb = makeTdb(RUSHROOM_ORG_ID);

  if (action === "listStandardCostVersions") {
    const { data, error } = await readVersions(tdb);
    if (error) return json({ error: error.message }, 400);
    return json({ ...listStandardCostsAnswer(data), today: today() });
  }

  // addStandardCostVersion
  const existing = await readVersions(tdb);
  if (existing.error) return json({ error: existing.error.message }, 400);
  const checked = checkNewVersion(body, existing.data || [], today());
  if (checked.error) return json({ error: checked.error }, 400);
  const { error } = await tdb("standard_cost_versions").insert({ ...checked.row, created_by: ctx.uid });
  if (error) {
    if (error.code === "23505") return json({ error: `A ${checked.row.currency} version from ${checked.row.valid_from} already exists` }, 409);
    return json({ error: error.message }, 400);
  }
  const { data, error: re } = await readVersions(tdb);
  if (re) return json({ error: re.message }, 400);
  return json({ ...listStandardCostsAnswer(data), today: today() });
}
