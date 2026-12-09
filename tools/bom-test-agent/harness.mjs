// What a scenario gets to work with, and the checks that follow every scenario:
// the invariants the BOM must keep, and the resolver's answer for every key the
// storefront can send (what Order Operations would receive).
import { call, sql, exec } from "./stack.mjs";
import { RUSHROOM_ORG, restoreBaseline } from "./load.mjs";

const ORG = `organization_id='${RUSHROOM_ORG}'`;
const short = (j, n = 260) => { const s = typeof j === "string" ? j : JSON.stringify(j ?? null); return s.length > n ? `${s.slice(0, n)}…` : s; };

// ---- Invariants: one query each, a row is a violation --------------------------
export const INVARIANTS = [
  { id: "stocked_variant_holds_group", rule: "A stocked variant never holds a variant group", source: "migration 0099",
    q: `select v.name from bom_edges e join bom_components v on v.id=e.parent_id where e.${ORG} and e.effective_to is null and e.child_group_id is not null and v.variant_of_id is not null` },
  { id: "retired_holds_links", rule: "A retired part holds no open links", source: "migration 0083",
    q: `select c.name from bom_edges e join bom_components c on c.id=e.parent_id where e.${ORG} and e.effective_to is null and c.lifecycle_status in ('inactive','replaced') group by c.name` },
  { id: "mapped_and_storefront_only", rule: "A key is mapped or storefront only, never both", source: "migration 0082",
    q: `select m.source_key from planner_mappings m join planner_catalog_entries c on c.organization_id=m.organization_id and c.source_type=m.source_type and c.source_key=m.source_key where m.${ORG} and m.is_active and c.storefront_only` },
  { id: "two_active_mappings", rule: "One active mapping per key and match", source: "docs/PLANNER_MAPPINGS.md",
    q: `select source_type||':'||source_key as name from planner_mappings where ${ORG} and is_active group by source_type, source_key, match having count(*)>1` },
  { id: "link_shape", rule: "A link holds a part or a variant group, never both and never neither", source: "migration 0085",
    q: `select id::text as name from bom_edges where ${ORG} and effective_to is null and ((child_id is null) = (child_group_id is null))` },
  { id: "cycle", rule: "No assembly holds itself", source: "portal-api addBomEdge",
    q: `with recursive w(root, node, depth) as (select parent_id, child_id, 1 from bom_edges where ${ORG} and effective_to is null and child_id is not null
          union all select w.root, e.child_id, w.depth+1 from w join bom_edges e on e.parent_id=w.node and e.effective_to is null and e.child_id is not null where w.depth < 12 and w.node <> w.root)
        select distinct c.name from w join bom_components c on c.id=w.root where w.node=w.root` },
  { id: "variant_of_variant", rule: "A stocked variant is a variant of a generic, not of another variant", source: "migration 0085",
    q: `select v.name from bom_components v join bom_components g on g.id=v.variant_of_id where v.${ORG} and g.variant_of_id is not null` },
  { id: "active_mapping_retired_target", rule: "An active key points at an active part", source: "docs/BOM_CONSISTENCY.md §8",
    q: `select m.source_key as name from planner_mappings m join bom_components c on c.id=m.target_component_id where m.${ORG} and m.is_active and c.lifecycle_status in ('inactive','replaced')` },
  { id: "live_link_to_retired", rule: "A live assembly holds no retired part", source: "docs/BOM_CONSISTENCY.md §6",
    q: `select p.name||' holds '||c.name as name from bom_edges e join bom_components c on c.id=e.child_id join bom_components p on p.id=e.parent_id where e.${ORG} and e.effective_to is null and c.lifecycle_status in ('inactive','replaced') and p.lifecycle_status='active'` },
];
export function checkInvariants(cfg) {
  const out = {};
  for (const inv of INVARIANTS) out[inv.id] = sql(cfg, inv.q).map((r) => r.name).sort();
  return out;
}

// ---- The resolver for every key the storefront can send ------------------------
export function catalogKeys(cfg) {
  return sql(cfg, `select source_type, source_key from planner_catalog_entries where ${ORG} and not storefront_only order by 1,2`);
}
export async function resolveKey(cfg, k, quantity = 1, version = 4) {
  const r = await call(cfg, "resolvePlannerBom", { contract_version: version, ...(version >= 3 ? { cost_currency: "SEK" } : {}), requirements: [{ source_type: k.source_type, source_key: k.source_key, quantity }] }, { headers: { authorization: `Bearer ${cfg.opsKey}` } });
  const j = r.json || {};
  if (r.status !== 200) return { status: `http ${r.status}: ${j.error || ""}`, lines: [], cost: null, target: null };
  const un = (j.unresolved_requirements || [])[0];
  const lines = (j.bom_entries || []).map((e) => `${e.quantity} × ${e.part_number} ${e.component_name}${e.pre_assembly ? " (stocked)" : ""}`).sort();
  const cost = (j.bom_entries || []).reduce((s, e) => s + (e.unit_cost?.amount_minor ?? 0) * e.quantity, 0);
  return { status: un ? un.reason : "ok", lines, cost, target: j.mapping_evidence?.records?.[0]?.target_component_id || null, raw: j };
}
export async function resolveAll(cfg, keys = catalogKeys(cfg)) {
  const out = {}; const q = [...keys];
  await Promise.all(Array.from({ length: 8 }, async () => { while (q.length) { const k = q.shift(); const r = await resolveKey(cfg, k); delete r.raw; out[`${k.source_type}:${k.source_key}`] = r; } }));
  return out;
}
export function diffResolved(a, b) {
  const changed = [];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[k], y = b[k];
    if (!x || !y) { changed.push({ key: k, from: x?.status ?? "not in catalogue", to: y?.status ?? "not in catalogue", lines: false }); continue; }
    const same = x.status === y.status && x.lines.join("|") === y.lines.join("|");
    if (!same) changed.push({ key: k, from: x.status, to: y.status, lines: x.lines.join("|") !== y.lines.join("|"), added: y.lines.filter((l) => !x.lines.includes(l)), removed: x.lines.filter((l) => !y.lines.includes(l)) });
  }
  return changed.sort((p, q2) => p.key.localeCompare(q2.key));
}

// ---- A scenario's tools ---------------------------------------------------------
export function makeTools(cfg, ctx, scenario, sink) {
  let n = 0;
  const t = {
    cfg, ids: ctx.ids, org: RUSHROOM_ORG, allowed: [], calls: [],
    sql: (q) => sql(cfg, q),
    one: (q) => sql(cfg, q)[0] ?? null,
    /** Raw SQL, for setting a stage the screens cannot make (old data, a race). */
    exec: (q) => exec(cfg, q),
    async api(action, body = {}, who = "admin") {
      const r = await call(cfg, action, body, { token: ctx[who] });
      t.calls.push(action); return r;
    },
    async svc(action, body = {}) { const r = await call(cfg, action, body, { headers: { authorization: `Bearer ${cfg.opsKey}` } }); t.calls.push(action); return r; },
    resolve: (source_type, source_key, quantity = 1, version = 4) => resolveKey(cfg, { source_type, source_key }, quantity, version),
    /** One expectation. `ok` false = a gap between what should happen and what did. */
    expect(title, expected, ok, actual, o = {}) {
      sink({ id: `${scenario.id}:${++n}`, group: scenario.group, action: o.action || scenario.covers[0], scenario: scenario.title, title, expected,
        actual: short(actual), status: ok ? "pass" : "fail", source: o.source || scenario.source, severity: ok ? null : (o.severity || scenario.severity || "high"), fix: ok ? null : (o.fix || null) });
      return ok;
    },
    /** A call that must succeed; a failure is reported and stops the scenario. */
    async must(action, body, what, who = "admin") {
      const r = await t.api(action, body, who);
      if (r.status !== 200 || r.json?.error) { t.expect(what || `${action} is accepted`, "200", false, `${r.status} ${short(r.json)}`, { action }); throw new Stop(); }
      return r.json;
    },
    /** A call that must be refused, with nothing saved. */
    async refused(action, body, what, o = {}) {
      const r = await t.api(action, body, o.who || "admin");
      return t.expect(what, `refused (4xx)${o.because ? `: ${o.because}` : ""}`, r.status >= 400 && r.status < 500, `${r.status} ${short(r.json)}`, { action, ...o });
    },
    /** Keys whose resolver answer may change in this scenario. */
    allowKeys(fn, why) { t.allowed.push({ fn, why }); },
    skip(why) { sink({ id: `${scenario.id}:skip`, group: scenario.group, action: scenario.covers[0], scenario: scenario.title, title: scenario.title, expected: "the scenario runs", actual: why, status: "skipped", source: scenario.source, severity: null, fix: null }); throw new Stop(); },
    reset() { restoreBaseline(cfg); },
  };
  return t;
}
export class Stop extends Error {}
export const openLinks = (parent) => `select e.id, e.child_id, e.child_group_id, e.quantity::float as quantity, e.fitting_stage, e.sort_order, c.name from bom_edges e left join bom_components c on c.id=e.child_id where e.parent_id='${parent}' and e.effective_to is null order by e.sort_order, e.id`;
