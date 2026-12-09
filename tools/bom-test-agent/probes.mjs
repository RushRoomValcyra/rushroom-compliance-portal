// Checks every discovered action gets, whether or not a scenario knows it.
// They come from the code's own rules (CLAUDE.md "Architecture rules"):
// no session, no entry; another tenant sees and changes nothing; a request
// with nothing in it changes nothing and never crashes; reading never writes.
import { createHmac } from "node:crypto";
import { call, sql } from "./stack.mjs";
import { RUSHROOM_ORG, OTHER_ORG, fingerprint, diffFingerprint, restoreBaseline } from "./load.mjs";

export function forgeSession(cfg, payload) {
  const p = Buffer.from(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url");
  return `${p}.${createHmac("sha256", cfg.tokenSecret).update(p).digest("base64url")}`;
}

// Tables that record that something was looked at, not BOM state.
const NOISE = /(_audit|^ai_usage|_log$|_seen$|^login_|^sessions?$|^rate_|^cellar_cache$)/;
export function stateTables(cfg) { return cfg.baselineTables.map((x) => x.t).filter((t) => !NOISE.test(t)); }

/** A real Rushroom id for a parameter name, so "another tenant" has something to aim at. */
export function sampleIds(cfg) {
  const one = (q) => sql(cfg, q)[0]?.id || null;
  const org = `organization_id='${RUSHROOM_ORG}'`;
  const s = {
    component: one(`select id from bom_components where ${org} and lifecycle_status='active' and type='part' order by id limit 1`),
    assembly: one(`select parent_id as id from bom_edges where ${org} and effective_to is null order by parent_id limit 1`),
    edge: one(`select id from bom_edges where ${org} and effective_to is null and child_id is not null order by id limit 1`),
    mapping: one(`select id from planner_mappings where ${org} and is_active order by id limit 1`),
    group: one(`select id from component_variant_groups where ${org} order by id limit 1`),
    family: one(`select id from product_families where ${org} order by id limit 1`),
    generic: one(`select variant_of_id as id from bom_components where ${org} and variant_of_id is not null order by 1 limit 1`),
  };
  s.partNumbers = sql(cfg, `select part_number from bom_components where ${org}`).map((r) => r.part_number);
  return s;
}
export function aimedBody(action, ids) {
  const body = {};
  for (const p of action.params) {
    if (/^(edge_id)$/.test(p)) body[p] = ids.edge;
    else if (/^(mapping_id)$/.test(p)) body[p] = ids.mapping;
    else if (/^(group_id|variant_group_id)$/.test(p)) body[p] = ids.group;
    else if (/^(family_id|product_family_id)$/.test(p)) body[p] = ids.family;
    else if (/^(generic_id)$/.test(p)) body[p] = ids.generic;
    else if (/^(parent_id|new_parent_id|assembly_id|root_id|target_id)$/.test(p)) body[p] = ids.assembly;
    else if (/_ids$/.test(p)) body[p] = [/mapping/.test(p) ? ids.mapping : /group/.test(p) ? ids.group : ids.component];
    else if (/_id$/.test(p) || p === "id") body[p] = ids.component;
  }
  return body;
}

const short = (j) => { const s = JSON.stringify(j ?? null); return s.length > 220 ? `${s.slice(0, 220)}…` : s; };

export async function probeAction(cfg, action, ctx) {
  const out = [];
  const add = (check, expected, ok, actual, extra = {}) => out.push({
    id: `probe:${action.name}:${check}`, group: "Every action", action: action.name, title: `${action.name}: ${check}`,
    expected, actual, status: ok ? "pass" : "fail", source: extra.source || "CLAUDE.md, Architecture rules", severity: ok ? null : (extra.severity || "high"), fix: ok ? null : (extra.fix || null),
    where: `${action.file}:${action.line}`,
  });
  const tables = stateTables(cfg);
  const svc = action.gate === "service_key";
  const before = fingerprint(cfg, tables);
  let dirty = false;
  const changed = () => { const d = diffFingerprint(before, fingerprint(cfg, tables)); if (d.length) dirty = true; return d; };

  // 1. Nobody: no session and no key.
  let r = await call(cfg, action.name, aimedBody(action, ctx.ids));
  let d = changed();
  add("refuses a caller with no session", svc ? "401 or 503 without the service key, nothing changed" : "401, nothing changed",
    [401, 403, 503].includes(r.status) && !d.length, `${r.status} ${short(r.json)}${d.length ? `; changed ${d.join(", ")}` : ""}`,
    { severity: "critical", fix: "Check the session (or service key) before the action does anything." });
  if (svc) {
    r = await call(cfg, action.name, aimedBody(action, ctx.ids), { headers: { authorization: "Bearer not-the-key" } });
    d = changed();
    add("refuses a wrong service key", "401, nothing changed", r.status === 401 && !d.length, `${r.status} ${short(r.json)}`, { severity: "critical" });
    // A signed-in person is not a service.
    r = await call(cfg, action.name, aimedBody(action, ctx.ids), { token: ctx.admin });
    d = changed();
    add("refuses a signed-in person without the key", "401, nothing changed", r.status === 401 && !d.length, `${r.status} ${short(r.json)}`, { severity: "high" });
  } else {
    // 2. A supplier session is not Rushroom staff.
    if (action.gate === "rushroom" || action.gate === "admin") {
      r = await call(cfg, action.name, aimedBody(action, ctx.ids), { token: ctx.supplier });
      d = changed();
      add("refuses a supplier session", "401 or 403, nothing changed", [401, 403].includes(r.status) && !d.length, `${r.status} ${short(r.json)}${d.length ? `; changed ${d.join(", ")}` : ""}`,
        { severity: "critical", fix: "Gate the action on role === \"rushroom\"." });
    }
    if (action.gate === "admin") {
      r = await call(cfg, action.name, aimedBody(action, ctx.ids), { token: ctx.staff });
      d = changed();
      add("refuses staff who are not admin", "403, nothing changed", [401, 403].includes(r.status) && !d.length, `${r.status} ${short(r.json)}`, { severity: "high", fix: "Gate the action on session.admin." });
    }
    // 3. Another tenant, aiming at Rushroom's ids: sees nothing, changes nothing.
    r = await call(cfg, action.name, aimedBody(action, ctx.ids), { token: ctx.other });
    d = changed();
    const text = JSON.stringify(r.json ?? "");
    const leak = ctx.ids.partNumbers.find((pn) => pn && text.includes(pn));
    add("another tenant sees and changes nothing", "no Rushroom row in the answer, no Rushroom row changed", r.status < 500 && !leak && !d.filter((t) => t !== "organizations").length,
      `${r.status}${leak ? `; answer holds ${leak}` : ""}${d.length ? `; changed ${d.join(", ")}` : ""}${r.status >= 500 ? ` ${short(r.json)}` : ""}`,
      { severity: leak || d.length ? "critical" : "medium", source: "CLAUDE.md: every table is tenant scoped (TENANT_TABLES)", fix: leak || d.length ? "Read and write through the tenant-scoped client (tdb), never the bare service client." : "Answer 4xx for ids the tenant does not hold." });
    if (dirty) { restoreBaseline(cfg); dirty = false; }
    // 4. An empty request from an admin: a clear 4xx or a harmless answer, never a crash.
    const b2 = fingerprint(cfg, tables);
    r = await call(cfg, action.name, {}, { token: ctx.admin });
    const d2 = diffFingerprint(b2, fingerprint(cfg, tables));
    add("an empty request does not crash", "an answer below 500", r.status < 500, `${r.status} ${short(r.json)}`, { severity: "medium", fix: "Validate the request and answer 400 with what is missing.", source: "Gateway convention: 400 with the missing field" });
    if (action.kind === "read") {
      add("reading changes nothing", "no table changed", !d2.length, d2.length ? `changed ${d2.join(", ")}` : "no change", { severity: "high", fix: "Move the write out of the read action.", source: "Action name says read (list/get/preview/check/resolve)" });
    } else if (action.params.length && d2.length) {
      add("an empty request changes nothing", "no table changed", false, `changed ${d2.join(", ")}`, { severity: "medium", fix: "Require the parameters before writing." });
    }
    if (d2.length) restoreBaseline(cfg);
  }
  if (dirty) restoreBaseline(cfg);
  return out;
}

export function makeContext(cfg, adminToken) {
  return {
    admin: adminToken,
    staff: forgeSession(cfg, { role: "rushroom", admin: false, org: RUSHROOM_ORG }),
    supplier: forgeSession(cfg, { role: "supplier", admin: false, org: RUSHROOM_ORG }),
    other: forgeSession(cfg, { role: "rushroom", admin: true, org: OTHER_ORG }),
    ids: sampleIds(cfg),
  };
}
