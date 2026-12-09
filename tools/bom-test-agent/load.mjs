// Data for the throwaway Gateway: a copy of the live BOM rows (a snapshot from
// the bomTestSnapshot action, or a file), kept as a baseline the runner goes
// back to before every scenario. Nothing here writes anywhere but 127.0.0.1.
import { readFileSync } from "node:fs";
import { psql, sql } from "./stack.mjs";

export const RUSHROOM_ORG = "11111111-1111-4111-8111-111111111111";
export const OTHER_ORG = "22222222-2222-4222-8222-222222222222";

const q = (s) => `'${String(s).replace(/'/g, "''")}'`;

function columns(cfg, table) {
  return sql(cfg, `select column_name from information_schema.columns where table_schema='public' and table_name=${q(table)} and is_generated='NEVER' order by ordinal_position`).map((r) => r.column_name);
}

/** Put snapshot rows in. Triggers are off: the rows are history, not new changes. */
export function loadSnapshot(cfg, snapshot) {
  const tables = new Set(sql(cfg, "select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE'").map((r) => r.table_name));
  const skipped = []; const loaded = {};
  let script = "set session_replication_role = replica;\n";
  for (const [table, rows] of Object.entries(snapshot)) {
    if (!tables.has(table)) { skipped.push(table); continue; }
    if (!Array.isArray(rows) || !rows.length) { loaded[table] = 0; continue; }
    const cols = columns(cfg, table).map((c) => `"${c}"`).join(", ");
    const key = table === "organizations" ? "id" : "organization_id";
    script += `delete from public."${table}" where ${key} = ${q(RUSHROOM_ORG)};\n`;
    script += `insert into public."${table}" (${cols}) overriding system value select ${cols} from jsonb_populate_recordset(null::public."${table}", ${q(JSON.stringify(rows))}::jsonb);\n`;
    loaded[table] = rows.length;
  }
  // A second tenant, to prove nothing crosses over.
  script += `insert into public.organizations (id, name) values (${q(OTHER_ORG)}, 'Other tenant (test)') on conflict (id) do nothing;\n`;
  psql(cfg, cfg.db, ["-1", "-f", "-"], script);
  return { loaded, skipped };
}

export function readSnapshotFile(path) {
  const j = JSON.parse(readFileSync(path, "utf8"));
  return j.snapshot || j;
}

/** Fetch the live rows through the read-only, key-guarded bomTestSnapshot action. */
export async function fetchSnapshot(url, key) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ action: "bomTestSnapshot" }) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.snapshot) throw new Error(`bomTestSnapshot failed (${res.status}): ${j.error || "no snapshot"}`);
  return j.snapshot;
}

// ---- Baseline: every public table copied aside, so a scenario starts clean ----
export function saveBaseline(cfg) {
  const tables = sql(cfg, "select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 1").map((r) => r.table_name);
  let script = "drop schema if exists bom_test_base cascade; create schema bom_test_base;\n";
  for (const t of tables) script += `create table bom_test_base."${t}" as table public."${t}";\n`;
  psql(cfg, cfg.db, ["-1", "-f", "-"], script);
  cfg.baselineTables = tables.map((t) => ({ t, cols: columns(cfg, t).map((c) => `"${c}"`).join(", ") }));
}

export function restoreBaseline(cfg) {
  let script = "set session_replication_role = replica;\n";
  script += `truncate ${cfg.baselineTables.map((x) => `public."${x.t}"`).join(", ")};\n`;
  for (const { t, cols } of cfg.baselineTables) if (cols) script += `insert into public."${t}" (${cols}) overriding system value select ${cols} from bom_test_base."${t}";\n`;
  psql(cfg, cfg.db, ["-1", "-f", "-"], script);
}

/** One hash per table: what changed between two points. */
export function fingerprint(cfg, tables) {
  const out = {};
  const parts = tables.map((t) => `select ${q(t)} as t, count(*)::int as n, coalesce(md5(string_agg(md5(x::text), '' order by md5(x::text))), '') as h from public."${t}" x`);
  for (const r of sql(cfg, parts.join(" union all "))) out[r.t] = `${r.n}:${r.h}`;
  return out;
}
export function diffFingerprint(a, b) { return Object.keys(b).filter((t) => a[t] !== b[t]); }
