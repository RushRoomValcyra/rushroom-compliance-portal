// Supplier import (docs/PLANNER_MAPPINGS.md "Supplier import"; Matte 2026-12-08).
// ============================================================================
// A supplier's sheet, pasted or uploaded as CSV, loads three things onto our
// articles: the OEM number (the maker's own number, component_metadata.
// manufacturer_part_number), the supplier (from the register) and the unit cost
// (component_costs, kind "actual"). Matte has OEM numbers, not seller order
// numbers, so the sheet's number goes to OEM; Supplier part no. is left alone.
//
// Pure: parse, guess the columns, match each row to one article and say what
// changes. The handler (portal-api/handlers/supplier-import.ts) loads the rows
// this needs and adds the end-to-end impact; one database function,
// supplier_import_save() (0091), writes the plan. An empty cell never clears a
// value: it leaves what is there.

import { supplierForTypedName } from "./supplier-register-core.mjs";
import { ancestorsOf, keysReaching } from "./bom-impact-core.mjs";
import { plainEdges } from "./variant-core.mjs";

export const FIELDS = ["article", "oem", "supplier", "cost", "currency"];
export const FIELD_LABEL = {
  article: "Our article (RR number or name)",
  oem: "OEM number",
  supplier: "Supplier",
  cost: "Unit cost",
  currency: "Currency",
};
export const CURRENCIES = ["SEK", "EUR", "USD", "PLN"];
export const MAX_ROWS = 2000;

// Header words per field, lower case, matched as whole words or prefixes.
const HEADER_WORDS = {
  article: ["rr", "our article", "our part", "part number", "part no", "article number", "artikelnummer", "artikel", "article", "name", "benämning", "description"],
  oem: ["oem", "mpn", "manufacturer part", "manufacturer no", "maker", "item no", "item number", "art.nr", "art nr", "supplier article", "supplier part", "code", "ref"],
  supplier: ["supplier", "leverantör", "vendor", "seller"],
  cost: ["unit cost", "unit price", "cost", "price", "pris", "net", "amount"],
  currency: ["currency", "valuta", "cur", "ccy"],
};

const norm = (s) => String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const text = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

/** The sheet's separator: tab, semicolon or comma, whichever the first lines agree on. */
export function separatorOf(raw) {
  const lines = String(raw || "").split(/\r?\n/).filter((l) => l.trim()).slice(0, 5);
  let best = ",", bestScore = -1;
  for (const sep of ["\t", ";", ","]) {
    const counts = lines.map((l) => splitLine(l, sep).length);
    const min = Math.min(...counts);
    const same = counts.every((c) => c === counts[0]);
    const score = min > 1 ? min + (same ? 100 : 0) : 0;
    if (score > bestScore) { best = sep; bestScore = score; }
  }
  return best;
}

/** One line into cells, with "quoted" cells and "" for a quote inside one. */
function splitLine(line, sep) {
  const out = [];
  let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"' && !cur.trim()) { q = true; cur = ""; }
    else if (ch === sep) { out.push(cur); cur = ""; }
    else cur += ch;
  }
  out.push(cur);
  return out.map(text);
}

/**
 * The pasted text as a header row and data rows. Blank lines are dropped.
 * @returns {{ headers: string[], rows: string[][], separator: string, too_many: boolean }}
 */
export function parseSheet(raw) {
  const sep = separatorOf(raw);
  const lines = String(raw || "").replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return { headers: [], rows: [], separator: sep, too_many: false };
  const headers = splitLine(lines[0], sep);
  const body = lines.slice(1, MAX_ROWS + 1).map((l) => {
    const cells = splitLine(l, sep);
    while (cells.length < headers.length) cells.push("");
    return cells;
  });
  return { headers, rows: body, separator: sep, too_many: lines.length - 1 > MAX_ROWS };
}

/** Which column holds which field, guessed from the header words. null where none fits. */
export function guessColumns(headers) {
  const h = (headers || []).map(norm);
  const taken = new Set();
  const out = {};
  // Most specific first, so "Supplier article no." is the OEM column, not the supplier.
  for (const field of ["currency", "oem", "cost", "supplier", "article"]) {
    let hit = null;
    for (const w of HEADER_WORDS[field]) {
      const i = h.findIndex((x, idx) => !taken.has(idx) && (x === w || x.startsWith(w + " ") || x.startsWith(w + ".") || x.startsWith(w) && w.length > 3 || x.includes(" " + w)));
      if (i >= 0) { hit = i; break; }
    }
    out[field] = hit;
    if (hit != null) taken.add(hit);
  }
  return out;
}

/**
 * "1 234,50", "1,234.50", "12.5 EUR", "SEK 99" → { amount, currency }. NaN when no number.
 * A lone comma is a decimal comma; with both, the last one is the decimal mark.
 */
export function parseCost(cell) {
  let s = text(cell).toUpperCase();
  let currency = null;
  for (const c of CURRENCIES) if (new RegExp(`(^|[^A-Z])${c}([^A-Z]|$)`).test(s)) { currency = c; s = s.replace(c, ""); }
  if (/KR\b|:-/.test(s)) { currency = currency || "SEK"; s = s.replace(/KR\b|:-/g, ""); }
  if (s.includes("€")) { currency = currency || "EUR"; s = s.replace(/€/g, ""); }
  if (s.includes("$")) { currency = currency || "USD"; s = s.replace(/\$/g, ""); }
  s = s.replace(/[\s ']/g, "");
  if (!s) return { amount: NaN, currency };
  const lastComma = s.lastIndexOf(","), lastDot = s.lastIndexOf(".");
  if (lastComma >= 0 && lastDot >= 0) {
    const dec = lastComma > lastDot ? "," : ".";
    s = s.split(dec === "," ? "." : ",").join("").replace(",", ".");
  } else if (lastComma >= 0) {
    s = s.replace(",", ".");
  }
  const amount = /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
  return { amount, currency };
}

/** The register's supplier for a typed name (0076's rule: name or alias, one exact match), never an inactive one. */
export function supplierFor(name, suppliers) {
  const hit = supplierForTypedName(name, suppliers || []);
  return hit && hit.status !== "inactive" ? hit : null;
}

const sameMoney = (a, b) => Math.abs(Number(a) - Number(b)) < 0.00005;

/**
 * What the sheet changes, row by row.
 *
 * @param {object} input
 * @param {string[][]} input.rows           data rows from parseSheet
 * @param {string[]}   [input.headers]      the header row; "Price EUR" gives the cost column a currency
 * @param {object}     input.columns        field → column index (or null)
 * @param {Array}      input.components     active articles: id, part_number, name, variant (bool)
 * @param {Array}      input.metadata       component_id, manufacturer_part_number, preferred_supplier_id, preferred_supplier_name
 * @param {Array}      input.costs          component_costs rows of kind "actual": component_id, unit_cost, unit_currency, supplier_id
 * @param {Array}      input.suppliers      the register: id, name, aliases, status, currency
 * @param {string}     [input.supplier_id]  the supplier for every row when the sheet has no supplier column
 * @param {string}     [input.currency]     the currency when a cost names none
 * @returns {{ items: object[], writes: object[], counts: object, problems: string[] }}
 */
export function planImport({ rows = [], headers = [], columns = {}, components = [], metadata = [], costs = [], suppliers = [], supplier_id = null, currency = null }) {
  const problems = [];
  const col = (f) => (Number.isInteger(columns[f]) && columns[f] >= 0 ? columns[f] : null);
  if (col("article") == null && col("oem") == null) problems.push("Choose the column with our article (RR number or name), or the OEM number");
  if (col("oem") == null && col("cost") == null && col("supplier") == null && !supplier_id) problems.push("Choose at least one column to load: OEM number, supplier or unit cost");
  const fixedSupplier = supplier_id ? (suppliers || []).find((s) => s.id === supplier_id) || null : null;
  if (supplier_id && !fixedSupplier) problems.push("That supplier is not in the register");
  const costHeader = col("cost") == null ? "" : String(headers[col("cost")] || "").toUpperCase();
  const headerCurrency = CURRENCIES.find((c) => new RegExp(`(^|[^A-Z])${c}([^A-Z]|$)`).test(costHeader)) || null;
  const fallbackCurrency = CURRENCIES.includes(currency) ? currency : (fixedSupplier?.currency && CURRENCIES.includes(fixedSupplier.currency) ? fixedSupplier.currency : null);

  const byNumber = new Map(), byName = new Map(), byOem = new Map();
  for (const c of components) {
    if (c.part_number) byNumber.set(norm(c.part_number), c);
    const n = norm(c.name);
    byName.set(n, [...(byName.get(n) || []), c]);
  }
  const metaOf = new Map(metadata.map((m) => [m.component_id, m]));
  for (const m of metadata) {
    const o = norm(m.manufacturer_part_number);
    if (o) byOem.set(o, [...(byOem.get(o) || []), m.component_id]);
  }
  const compOf = new Map(components.map((c) => [c.id, c]));
  const costOf = new Map(costs.map((k) => [k.component_id, k]));
  const supplierName = (id) => (suppliers || []).find((s) => s.id === id)?.name ?? null;

  const items = [];
  const seen = new Map();
  rows.forEach((cells, i) => {
    const cell = (f) => (col(f) == null ? "" : text(cells[col(f)]));
    const item = { row: i + 2, ref: cell("article") || cell("oem"), status: "same", fields: [], notes: [] };
    items.push(item);
    if (!cells.some((x) => text(x))) { item.status = "skip"; return; }

    // Match: our number, then the exact name, then an OEM number already on file.
    let comp = null;
    const ref = cell("article");
    if (ref) {
      comp = byNumber.get(norm(ref)) || null;
      if (!comp) {
        const named = byName.get(norm(ref)) || [];
        if (named.length > 1) { item.status = "ambiguous"; item.notes.push(`${named.length} articles are called "${ref}"`); return; }
        comp = named[0] || null;
      }
    } else if (cell("oem")) {
      const ids = byOem.get(norm(cell("oem"))) || [];
      if (ids.length > 1) { item.status = "ambiguous"; item.notes.push(`${ids.length} articles have OEM number ${cell("oem")}`); return; }
      comp = ids.length ? compOf.get(ids[0]) || null : null;
    }
    if (!comp) { item.status = "unmatched"; item.notes.push(ref ? `No active article "${ref}"` : "No article has this OEM number yet. Add a column with our article"); return; }
    item.component = { id: comp.id, part_number: comp.part_number || null, name: comp.name, variant: !!comp.variant };
    if (seen.has(comp.id)) { item.status = "error"; item.notes.push(`Same article as row ${seen.get(comp.id)}`); return; }
    seen.set(comp.id, item.row);

    const meta = metaOf.get(comp.id) || {};
    const cost = costOf.get(comp.id) || null;
    const write = { component_id: comp.id };
    const errors = [];

    const oem = cell("oem");
    if (oem && ref) {
      if (oem.length > 120) errors.push("OEM number is longer than 120 characters");
      else if (text(meta.manufacturer_part_number) !== oem) {
        item.fields.push({ field: "oem", before: text(meta.manufacturer_part_number) || null, after: oem });
        write.oem_number = oem;
      }
    }

    let supplier = fixedSupplier;
    const typed = cell("supplier");
    if (typed) {
      supplier = supplierFor(typed, suppliers);
      if (!supplier) errors.push(`Supplier "${typed}" is not in the register. Add it on the Suppliers tab first`);
    }
    if (supplier && meta.preferred_supplier_id !== supplier.id) {
      item.fields.push({ field: "supplier", before: meta.preferred_supplier_id ? supplierName(meta.preferred_supplier_id) || meta.preferred_supplier_name || null : meta.preferred_supplier_name || null, after: supplier.name });
      write.supplier_id = supplier.id;
      write.supplier_name = supplier.name;
    }

    const rawCost = cell("cost");
    if (rawCost) {
      const p = parseCost(rawCost);
      const cur = (cell("currency") || "").toUpperCase() || p.currency || headerCurrency || (supplier?.currency && CURRENCIES.includes(supplier.currency) ? supplier.currency : null) || fallbackCurrency;
      if (!Number.isFinite(p.amount) || p.amount < 0) errors.push(`"${rawCost}" is not a cost`);
      else if (!cur) errors.push("No currency: add a currency column or choose one");
      else if (!CURRENCIES.includes(cur)) errors.push(`Currency ${cur} is not one of ${CURRENCIES.join(", ")}`);
      else {
        const amount = Math.round(p.amount * 10000) / 10000;
        const costSupplier = supplier?.id ?? cost?.supplier_id ?? null;
        if (!cost || !sameMoney(cost.unit_cost, amount) || cost.unit_currency !== cur || (supplier && cost.supplier_id !== supplier.id)) {
          item.fields.push({ field: "cost", before: cost ? `${Number(cost.unit_cost)} ${cost.unit_currency}` : null, after: `${amount} ${cur}` });
          write.unit_cost = amount;
          write.unit_currency = cur;
          write.cost_supplier_id = costSupplier;
          write.cost_supplier_name = costSupplier ? supplierName(costSupplier) : null;
        }
      }
    }

    if (errors.length) { item.status = "error"; item.notes.push(...errors); item.fields = []; return; }
    if (!item.fields.length) { item.status = "same"; return; }
    item.status = item.fields.every((f) => f.before == null) ? "new" : "change";
    item.write = write;
  });

  const writes = items.filter((it) => it.write).map((it) => it.write);
  const counts = { rows: items.filter((it) => it.status !== "skip").length };
  for (const s of ["new", "change", "same", "unmatched", "ambiguous", "error"]) counts[s] = items.filter((it) => it.status === s).length;
  counts.oem = writes.filter((w) => "oem_number" in w).length;
  counts.supplier = writes.filter((w) => "supplier_id" in w).length;
  counts.cost = writes.filter((w) => "unit_cost" in w).length;
  counts.not_variant = items.filter((it) => it.write && !it.component.variant).length;
  return { items, writes, counts, problems };
}

/** FNV-1a over the plan and what it overwrites: a save carries the preview's. */
export function importFingerprint(plan) {
  const s = JSON.stringify(plan.items.filter((it) => it.write).map((it) => [it.write, it.fields]));
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
}

/**
 * The end-to-end reach of the articles whose cost changes (Matte's rule,
 * docs/BOM_IMPACT.md): every assembly above them, whose cost roll-up moves,
 * and every live storefront key whose BOM reaches them, through plain links,
 * variant groups (family links) and stocked variants alike. An OEM number or
 * supplier change moves no cost, so it reaches nothing here.
 *
 * @param {object} input
 * @param {Array} input.writes      from planImport
 * @param {Array} input.edges       active, non-reference bom_edges (child_id or child_group_id)
 * @param {Array} input.members     component_variant_members
 * @param {Array} input.components  id, name, part_number, variant_of_id
 * @param {Array} input.mappings    active planner_mappings
 */
export function importImpact({ writes = [], edges = [], members = [], components = [], mappings = [] }) {
  const costed = writes.filter((w) => "unit_cost" in w).map((w) => w.component_id);
  const flat = plainEdges(edges, members, components.filter((c) => c.variant_of_id));
  const byId = Object.fromEntries(components.map((c) => [c.id, c]));
  const assemblies = new Map();
  const keys = new Map();
  for (const id of costed) {
    const anc = ancestorsOf(id, flat);
    for (const [aid, a] of anc) {
      const prev = assemblies.get(aid);
      assemblies.set(aid, { id: aid, name: byId[aid]?.name ?? aid, part_number: byId[aid]?.part_number ?? null, depth: Math.min(prev?.depth ?? 99, a.depth), articles: (prev?.articles || 0) + 1 });
    }
    for (const k of keysReaching(id, anc, mappings, byId)) {
      const code = `${k.source_type}:${k.source_key}`;
      const prev = keys.get(code);
      keys.set(code, { source_type: k.source_type, source_key: k.source_key, match: k.match, target: k.target, articles: (prev?.articles || 0) + 1 });
    }
  }
  const list = [...assemblies.values()].sort((a, b) => a.depth - b.depth || String(a.name).localeCompare(String(b.name)));
  const keyList = [...keys.values()].sort((a, b) => `${a.source_type}:${a.source_key}`.localeCompare(`${b.source_type}:${b.source_key}`));
  return { costed, assemblies: list, keys: keyList };
}
