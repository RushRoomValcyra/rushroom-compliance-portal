// Storefront-only keys (migration 0082, decided by Matte 2026-12-03).
//
// A storefront key is mapped, storefront only or not reviewed yet. These
// rules are pure so the resolver, the service actions and the tests share
// them. docs/PLANNER_MAPPINGS.md, "Storefront-only keys".

export const STOREFRONT_KEYS_CONTRACT_VERSION = 1;
export const STOREFRONT_REPORT_MAX_ITEMS = 2000;
export const STOREFRONT_REASON_MAX = 500;

export const keyIdentity = (row) => `${row.source_type}:${row.source_key}`;

/** The requirements the resolver works on: storefront-only keys left out. */
export function withoutStorefrontOnly(requirements, storefrontOnlyRows) {
  const only = new Set((storefrontOnlyRows || []).map(keyIdentity));
  const kept = [], dropped = [];
  for (const requirement of requirements) (only.has(keyIdentity(requirement)) ? dropped : kept).push(requirement);
  return { kept, dropped };
}

const isoOrNull = (value) => {
  if (value == null || value === "") return null;
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
};

/**
 * Order Operations' report of the keys it has seen. Returns { items } ready
 * for planner_catalog_report_seen(), or { error }.
 */
export function parseStorefrontReport(body, { sourceTypes, keyValid }) {
  if (!Array.isArray(body?.keys) || body.keys.length > STOREFRONT_REPORT_MAX_ITEMS) {
    return { error: `keys must be an array of at most ${STOREFRONT_REPORT_MAX_ITEMS} storefront keys` };
  }
  const items = [];
  const seen = new Set();
  for (const key of body.keys) {
    const source_type = String(key?.source_type ?? "");
    const source_key = String(key?.source_key ?? "").trim();
    const first_seen_at = isoOrNull(key?.first_seen_at);
    const last_seen_at = isoOrNull(key?.last_seen_at);
    if (!sourceTypes.includes(source_type) || !keyValid(source_key) || first_seen_at === undefined || last_seen_at === undefined) {
      return { error: "Every key needs a valid source_type and source_key, and ISO times when seen" };
    }
    let mark = null;
    if (key?.mark != null) {
      const reason = String(key.mark?.reason ?? "").trim();
      const at = isoOrNull(key.mark?.at);
      if (!reason || reason.length > STOREFRONT_REASON_MAX || at === undefined) {
        return { error: `A mark needs a reason of 1 to ${STOREFRONT_REASON_MAX} characters` };
      }
      mark = { reason, by_name: String(key.mark?.by_name ?? "").trim().slice(0, 120) || null, at };
    }
    const identity = `${source_type}:${source_key}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    items.push({ source_type, source_key, first_seen_at, last_seen_at, mark });
  }
  return { items };
}

/** One catalog row as Order Operations copies it. */
export function storefrontKeyForOperations(row, mappedIdentities) {
  return {
    source_type: row.source_type,
    source_key: row.source_key,
    state: row.storefront_only ? "storefront_only" : mappedIdentities.has(keyIdentity(row)) ? "mapped" : "not_reviewed",
    reason: row.storefront_only ? row.storefront_only_reason : null,
    changed_by_name: row.storefront_only_by_name ?? null,
    changed_at: row.storefront_only_at ?? null,
  };
}
