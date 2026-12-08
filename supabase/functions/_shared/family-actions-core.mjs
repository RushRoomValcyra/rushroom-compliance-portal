// What a product family needs someone to act on (Matte 2026-12-08: "ACTION
// oriented … the user or Agents need to act on something that is breaking the
// end to end process"). One file for the family page (window.PortalFamilyActions),
// portal-api's listFamilyActions (agents, service key) and the tests.
//
// Only things that break a step of the chain are listed, never counts for their
// own sake:
//   keys_waiting  a live storefront key resolves to no article (an order of it can't be built)
//   missing       a planned colour has no article for a part (it can't go live)
//   no_oem        an article has no OEM or supplier part number (purchasing can't order it)
//   no_cost       an article has no cost (costing can't price it)
//
// familyGrids() is the family page's grid: geometries as rows, the column
// attribute's offered values as columns, each cell a state. A cell is
// "missing" when its colour is offered (planned or active) and no article has it.

const DEAD = new Set(["inactive", "replaced", "retired"]);
export const liveMember = (m) => !!m && !DEAD.has(m.lifecycle_status);
export const attrCode = (attrs, keys) => keys.map((k) => `${k}=${attrs?.[k] ?? ""}`).join(";");

export function familyGrids(g) {
  const offerOf = new Map((g.offers || []).map((o) => [`${o.attribute}=${o.value}`, o]));
  const sections = new Map();
  for (const geo of g.geometries || []) {
    const col = geo.column_attribute || geo.attributes[0] || null;
    if (!sections.has(col)) sections.set(col, []);
    sections.get(col).push(geo);
  }
  return [...sections.entries()].map(([col, geos]) => {
    const offered = (g.offers || []).filter((o) => o.attribute === col && o.status !== "retired").map((o) => o.value);
    const extra = new Set();
    // A value no offer lists still gets a column while a live article carries it.
    for (const geo of geos) for (const m of geo.members) {
      const v = m.attributes?.[col];
      if (v && !offered.includes(v) && liveMember(m)) extra.add(v);
    }
    const cols = col ? [...offered, ...extra] : [null];
    const rows = [];
    for (const geo of geos) {
      const rest = geo.attributes.filter((k) => k !== col);
      const combos = new Map();
      for (const m of geo.members) combos.set(attrCode(m.attributes, rest), Object.fromEntries(rest.map((k) => [k, m.attributes?.[k]])));
      if (!combos.size) combos.set("", {});
      const sorted = [...combos.values()].sort((a, b) => attrCode(a, rest).localeCompare(attrCode(b, rest)));
      for (const combo of sorted) {
        const cells = cols.map((v) => {
          const want = { ...combo, ...(col ? { [col]: v } : {}) };
          const code = attrCode(want, geo.attributes);
          const member = geo.members.find((m) => attrCode(m.attributes, geo.attributes) === code && m.lifecycle_status !== "retired")
            || geo.members.find((m) => attrCode(m.attributes, geo.attributes) === code);
          const offer = v == null ? null : offerOf.get(`${col}=${v}`) || null;
          const wanted = v == null || (!!offer && (offer.status === "active" || offer.status === "planned"));
          let state;
          if (member) state = !liveMember(member) ? "retired" : !member.has_supplier_no ? "supplier" : !member.has_cost ? "cost" : "ready";
          else state = wanted ? "missing" : "none";
          return { v, offer, member, state, code, group: geo.id, keys: geo.attributes };
        });
        rows.push({ geo, rest, combo, cells, work: cells.some((c) => c.state === "supplier" || c.state === "cost" || c.state === "missing") });
      }
    }
    return { col, cols, rows };
  });
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const art = (m) => ({ id: m.id, part_number: m.part_number || null, name: m.name });

/**
 * The family's action list, most blocking first.
 * needs: listVariantNeeds' answer (by_group), or null while it is unknown.
 * Each item: { kind, step, title, count, offer?, keys?, articles?, cells? }.
 */
export function familyActions(g, needs) {
  const grids = familyGrids(g);
  const cells = grids.flatMap((t) => t.rows.flatMap((r) => r.cells));
  const items = [];

  // Missing articles, one item per colour. Keys that wait for them come from the resolver.
  const byOffer = new Map();
  for (const c of cells) {
    if (c.state !== "missing" || !c.offer) continue;
    const id = `${c.offer.attribute}=${c.offer.value}`;
    if (!byOffer.has(id)) byOffer.set(id, { offer: c.offer, cells: [], keys: new Set() });
    const hit = (needs?.by_group?.[c.group] || []).find((x) => attrCode(x.attributes, c.keys) === c.code);
    const entry = byOffer.get(id);
    entry.cells.push({ group: c.group, attributes: Object.fromEntries(c.code.split(";").filter(Boolean).map((p) => p.split("="))) });
    for (const k of hit?.keys || []) entry.keys.add(k);
  }
  for (const e of [...byOffer.values()].sort((a, b) => b.keys.size - a.keys.size || b.cells.length - a.cells.length)) {
    const keys = [...e.keys].sort();
    const label = e.offer.label || e.offer.value;
    // A colour in use with no key waiting breaks nothing: no storefront key asks for that
    // combination (cutout handles come in silver and white only). Planned colours always
    // count: they can't go live without their articles.
    if (!keys.length && e.offer.status !== "planned") continue;
    const step = keys.length
      ? `${plural(keys.length, "storefront key")} can't resolve, so orders of ${keys.length === 1 ? "it" : "them"} can't be built`
      : `${label} can't go live until they exist`;
    items.push({ kind: keys.length ? "keys_waiting" : "missing", step, title: `${plural(e.cells.length, `${label} article`)} not created`,
      count: e.cells.length, offer: { attribute: e.offer.attribute, value: e.offer.value, value_id: e.offer.value_id ?? null, label, status: e.offer.status },
      keys, cells: e.cells });
  }

  const liveArticles = (g.geometries || []).flatMap((geo) => geo.members.filter(liveMember));
  const seen = new Set();
  const uniq = liveArticles.filter((m) => !seen.has(m.id) && seen.add(m.id));
  const noOem = uniq.filter((m) => !m.has_supplier_no);
  const noCost = uniq.filter((m) => !m.has_cost);
  if (noOem.length) items.push({ kind: "no_oem", step: "Purchasing can't order them", title: `${plural(noOem.length, "article")} without an OEM no.`, count: noOem.length, articles: noOem.map(art) });
  if (noCost.length) items.push({ kind: "no_cost", step: "Costing can't price them", title: `${plural(noCost.length, "article")} without a cost`, count: noCost.length, articles: noCost.map(art) });
  return items;
}
