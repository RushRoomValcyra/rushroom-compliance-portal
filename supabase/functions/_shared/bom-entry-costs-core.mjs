// Pure core of the unit cost on each planner BOM entry (resolver contract v3,
// Order Operations' item 0076, docs/PLANNER_MAPPINGS.md). Order Operations
// stores the cost with its BOM snapshot, so an order's COGS stays as it was
// when its BOM was resolved. No HTTP, secrets, database or tenant access.
//
// One unit of an entry costs what the BOM cost view says it costs:
//   - a part with no real children: its landed cost (cost-math.mjs `landed`:
//     unit price × the dated rate, plus transport % and customs %);
//   - anything with real children (a stocked pre-assembly or a Kit, which the
//     resolver keeps as one line): the sum of its children, as `rollup` does;
//     a cost entered on it is ignored. In-the-box children are never followed:
//     the resolver's edges leave them out, and they are inside their parent's price.
// Each part uses what was really paid first, then the estimate, like the
// supplier article list. One estimate anywhere makes the entry "estimated";
// one part without a cost, or without a rate for its currency, makes it null.

import { landed } from "./cost-math.mjs";

export const COST_CURRENCIES = ["SEK", "EUR", "USD", "PLN"];
const PRICE_ORDER = ["actual", "estimated"];

/**
 * The latest rate on or before `onDate` per currency, from currency_rates rows
 * ({ currency, valid_on, rate_to_sek }). SEK is always 1 and never stored.
 */
export function latestRates(rows, onDate) {
  const rates = { SEK: { rate: 1, valid_on: onDate } };
  for (const row of rows || []) {
    const currency = String(row.currency || "").trim().toUpperCase();
    const rate = Number(row.rate_to_sek);
    if (!currency || currency === "SEK" || !(rate > 0) || String(row.valid_on) > onDate) continue;
    const held = rates[currency];
    if (!held || String(row.valid_on) > held.valid_on) rates[currency] = { rate, valid_on: String(row.valid_on) };
  }
  return rates;
}

/** The entries' components and everything below them, whose costs are needed. */
export function componentsBelow(entries, edges) {
  const children = new Map();
  for (const edge of edges || []) children.set(edge.parent_id, [...(children.get(edge.parent_id) || []), edge.child_id]);
  const seen = new Set();
  const stack = (entries || []).map((entry) => entry.pim_component_id);
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(children.get(id) || []));
  }
  return [...seen];
}

/**
 * @param {object} input
 * @param {Array<{ pim_component_id: string }>} input.entries the resolver's bom_entries
 * @param {Array<{ parent_id: string, child_id: string, quantity: number }>} input.edges the resolver's edges (no In-the-box links)
 * @param {Array<object>} input.costs component_costs rows of the entries and everything below them
 * @param {Record<string, { rate: number } | null>} input.rates from latestRates
 * @param {string} input.currency the currency the caller asked for (COST_CURRENCIES)
 * @param {number} [input.maxDepth]
 * @returns {Map<string, { amount_minor: number, currency: string, kind: "actual" | "estimated" } | null>}
 */
export function bomEntryUnitCosts({ entries, edges, costs, rates, currency, maxDepth = 20 }) {
  const children = new Map();
  for (const edge of edges || []) children.set(edge.parent_id, [...(children.get(edge.parent_id) || []), edge]);
  const costOf = new Map();
  for (const row of [...(costs || [])].sort((a, b) => rank(a.kind) - rank(b.kind))) {
    if (!costOf.has(row.component_id)) costOf.set(row.component_id, row);
  }

  // One unit of a component in SEK, and whether an estimate went into it.
  const memo = new Map();
  const unitSEK = (componentId, depth, path) => {
    if (memo.has(componentId)) return memo.get(componentId);
    if (depth > maxDepth || path.has(componentId)) return null;
    const kids = children.get(componentId) || [];
    let result;
    if (!kids.length) {
      const cost = costOf.get(componentId);
      const price = cost ? landed(cost, rates) : null;
      result = price && !price.missing ? { sek: price.landedSEK, estimated: cost.kind !== "actual" } : null;
    } else {
      const nextPath = new Set(path).add(componentId);
      let sek = 0, estimated = false;
      result = { sek: 0, estimated: false };
      for (const edge of kids) {
        const child = unitSEK(edge.child_id, depth + 1, nextPath);
        const quantity = Number(edge.quantity);
        if (!child || !(quantity > 0)) { result = null; break; }
        sek += child.sek * quantity;
        estimated = estimated || child.estimated;
      }
      if (result) result = { sek, estimated };
    }
    memo.set(componentId, result);
    return result;
  };

  const toCurrency = currency === "SEK" ? 1 : rates?.[currency]?.rate > 0 ? 1 / rates[currency].rate : null;
  const out = new Map();
  for (const entry of entries || []) {
    const unit = toCurrency === null ? null : unitSEK(entry.pim_component_id, 0, new Set());
    out.set(entry.pim_component_id, unit
      ? { amount_minor: Math.round(unit.sek * toCurrency * 100), currency, kind: unit.estimated ? "estimated" : "actual" }
      : null);
  }
  return out;
}

function rank(kind) {
  const at = PRICE_ORDER.indexOf(kind);
  return at === -1 ? PRICE_ORDER.length : at;
}
