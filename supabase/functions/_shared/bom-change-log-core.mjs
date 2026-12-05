// The BOM change log, as Order Operations reads it (migration 0084, docs/BOM_IMPACT.md).
// ============================================================================
// Each row names what changed: a part (or the assembly whose links changed),
// or a storefront key. Order Operations flags the open order lines whose BOM
// holds the part or ANY assembly above it, because a stocked pre-assembly is a
// leaf in an order's BOM and the part inside it never appears there by itself.
// So each part change goes out with the chain above it, nearest first.
//
// One file for portal-api and tests/bom-change-log.test.mjs. No data access.
import { ancestorsOf } from "./bom-impact-core.mjs";

export const BOM_CHANGES_CONTRACT_VERSION = 1;
/** Most rows in one answer; Order Operations asks again from the last id. */
export const BOM_CHANGES_PAGE = 500;

/**
 * Checks listBomChanges' request.
 * @returns {{ afterId: number|null, error?: undefined } | { error: string }}
 */
export function parseBomChangesRequest(body) {
  const allowed = new Set(["action", "contract_version", "after_id"]);
  if (Object.keys(body || {}).some((k) => !allowed.has(k))) return { error: "listBomChanges accepts only contract_version and after_id" };
  if (body.contract_version !== BOM_CHANGES_CONTRACT_VERSION) return { error: `contract_version ${BOM_CHANGES_CONTRACT_VERSION} is required` };
  if (body.after_id === null || body.after_id === undefined) return { afterId: null };
  if (!Number.isSafeInteger(body.after_id) || body.after_id < 0) return { error: "after_id must be a whole number, or null to start from now" };
  return { afterId: body.after_id };
}

/**
 * The answer for one page of the log.
 *
 * @param {Array<{id:number|string, changed_at:string, kind:string, component_id:string|null, source_type:string|null, source_key:string|null}>} rows ordered by id
 * @param {Array<{id:string,parent_id:string,child_id:string}>} edges every active link (only needed when a row names a part)
 * @param {number} lastId the id to ask after next time when there are no rows
 */
export function bomChangesAnswer(rows, edges, lastId) {
  const chains = new Map();
  const chainOf = (id) => {
    if (!chains.has(id)) {
      const anc = ancestorsOf(id, edges || []);
      const above = [...anc.entries()].sort((a, b) => a[1].depth - b[1].depth || a[0].localeCompare(b[0])).map(([a]) => a);
      chains.set(id, [id, ...above]);
    }
    return chains.get(id);
  };
  const changes = (rows || []).map((r) => r.component_id
    ? { id: Number(r.id), changed_at: r.changed_at, kind: r.kind, component_ids: chainOf(r.component_id), source_type: null, source_key: null }
    : { id: Number(r.id), changed_at: r.changed_at, kind: r.kind, component_ids: [], source_type: r.source_type, source_key: r.source_key });
  const last = changes.length ? changes[changes.length - 1].id : Number(lastId) || 0;
  return {
    contract_version: BOM_CHANGES_CONTRACT_VERSION,
    changes,
    last_id: last,
    more: changes.length >= BOM_CHANGES_PAGE,
  };
}
