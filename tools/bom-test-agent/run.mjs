#!/usr/bin/env node
// The BOM test agent (docs/BOM_TEST_AGENT.md).
//
//   node tools/bom-test-agent/run.mjs --snapshot rows.json [--out dir] [--only regex]
//
// 1. Reads the code and lists every BOM action, change kind, database function
//    and trigger there is today (discover.mjs).
// 2. Builds a throwaway Gateway: a database from the migrations, a copy of the
//    live BOM rows, the real portal-api (stack.mjs, load.mjs). Never the hosted one.
// 3. Runs the generic checks on every action (probes.mjs) and the scenario
//    recipes (scenarios.mjs). After each scenario: the invariants, and the
//    resolver's answer for every key the storefront can send.
// 4. Writes what was expected and what happened (report.json, gap-report.md) and,
//    when BOM_TEST_REPORT_URL is set, shows the run live on the Gateway's
//    BOM → Test agent page.
import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { discover } from "./discover.mjs";
import { startStack, call, REPO, sql } from "./stack.mjs";
import { loadSnapshot, readSnapshotFile, fetchSnapshot, saveBaseline, restoreBaseline, RUSHROOM_ORG } from "./load.mjs";
import { probeAction, makeContext } from "./probes.mjs";
import { INVARIANTS, checkInvariants, resolveAll, diffResolved, makeTools, Stop } from "./harness.mjs";
import { SCENARIOS } from "./scenarios.mjs";
import { summarise, gapReportMarkdown, coverage } from "./report.mjs";

const arg = (name, fallback = null) => { const i = process.argv.indexOf(`--${name}`); return i > -1 ? process.argv[i + 1] : fallback; };
const out = arg("out", join(REPO, "tools/bom-test-agent/out"));
const only = arg("only") ? new RegExp(arg("only")) : null;
const git = (...a) => { try { return execFileSync("git", ["-C", REPO, ...a], { encoding: "utf8" }).trim(); } catch { return ""; } };

const run = {
  id: process.env.BOM_TEST_RUN_ID || randomUUID(), started_at: new Date().toISOString(), finished_at: null, status: "running", phase: "Reading the code",
  commit: process.env.GITHUB_SHA || git("rev-parse", "HEAD"), branch: process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME || git("rev-parse", "--abbrev-ref", "HEAD"),
  trigger: process.env.BOM_TEST_TRIGGER || (process.env.GITHUB_EVENT_NAME ? `GitHub ${process.env.GITHUB_EVENT_NAME}` : "by hand"), url: process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : null,
  data: null,
};
const results = []; let inventory = null; let sent = 0; let flushing = Promise.resolve();

// ---- Live reporting ----------------------------------------------------------------
const reportUrl = process.env.BOM_TEST_REPORT_URL || arg("report-url"); const reportKey = process.env.BOM_TEST_AGENT_KEY || arg("report-key");
async function post(body) {
  if (!reportUrl || !reportKey) return;
  try {
    const r = await fetch(reportUrl, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${reportKey}` }, body: JSON.stringify({ action: "reportBomTestRun", run_id: run.id, ...body }) });
    if (!r.ok) console.error(`report: ${r.status} ${(await r.text()).slice(0, 200)}`);
  } catch (e) { console.error(`report: ${e.message}`); }
}
function flush(extra = {}) {
  const batch = results.slice(sent); sent = results.length;
  flushing = flushing.then(() => post({ run, append: batch, summary: summarise(results), ...extra }));
  return flushing;
}
let lastFlush = 0;
function record(r) {
  results.push({ at: new Date().toISOString(), ...r });
  if (r.status === "fail") console.log(`  GAP  ${r.title}\n       expected: ${r.expected}\n       actual:   ${r.actual}`);
  if (Date.now() - lastFlush > 1500) { lastFlush = Date.now(); flush(); }
}
function phase(p) { run.phase = p; console.log(`\n== ${p}`); lastFlush = Date.now(); flush(); }

let cfg = null;
try {
  // 1. What is there to test?
  inventory = discover(REPO);
  console.log(`${inventory.actions.length} actions, ${inventory.kinds.reduce((s, k) => s + k.kinds.length, 0)} change kinds, ${inventory.db_functions.length} database functions, ${inventory.triggers.length} triggers`);
  await post({ run, inventory: coverage(inventory, SCENARIOS, []), summary: summarise(results) });

  // 2. The throwaway Gateway.
  phase("Building the throwaway Gateway");
  cfg = await startStack({ log: (m) => console.log(`  ${m}`) });
  const fresh = {
    organizations: sql(cfg, "select count(*)::int as n from organizations")[0].n,
    registers: sql(cfg, "select (select count(*) from variant_attributes)::int as attributes, (select count(*) from naming_series)::int as series, (select count(*) from product_families)::int as families")[0],
  };
  record({ id: "fresh:migrations", group: "Fresh database", action: "migrations", title: `All ${cfg.migrations.length} migrations apply to an empty database`, expected: "every migration applies in order", actual: "all applied", status: "pass", source: "CLAUDE.md: schema changes are migration files" });
  record({ id: "fresh:usable", group: "Fresh database", action: "migrations", title: "A database built from the migrations alone can be used",
    expected: "the Rushroom organisation and the registers (attributes, naming lists, product family) exist after the migrations",
    actual: `${fresh.organizations} organisations, ${fresh.registers.attributes} attributes, ${fresh.registers.series} naming series, ${fresh.registers.families} product families`,
    status: fresh.organizations > 0 && fresh.registers.attributes > 0 ? "pass" : "fail", severity: "medium", source: "migrations 0085, 0088, 0093 seed only organisations that already hold live rows",
    fix: "Add a seed (supabase/seed.sql or a migration) that creates the organisation and the registers, so a local or test database works without a copy of live." });

  const snapFile = arg("snapshot") || process.env.BOM_TEST_SNAPSHOT;
  const snapUrl = process.env.BOM_TEST_SNAPSHOT_URL || arg("snapshot-url");
  let snapshot;
  if (snapFile) { snapshot = readSnapshotFile(snapFile); run.data = "a copy of the live BOM rows (file)"; }
  else if (snapUrl && reportKey) { snapshot = await fetchSnapshot(snapUrl, reportKey); run.data = "a copy of the live BOM rows, read just now"; }
  else throw new Error("No data: give --snapshot <file>, or BOM_TEST_SNAPSHOT_URL with BOM_TEST_AGENT_KEY");
  const { loaded } = loadSnapshot(cfg, snapshot);
  console.log(`  copy loaded: ${loaded.bom_components} parts, ${loaded.bom_edges} links, ${loaded.planner_mappings} keys`);
  saveBaseline(cfg);
  const login = await call(cfg, "login", { role: "rushroom", password: cfg.password });
  if (!login.json?.token) throw new Error(`login failed: ${JSON.stringify(login.json)}`);
  const ctx = makeContext(cfg, login.json.token);

  // 3. The copy as it is today: what would already go wrong for an order.
  phase("Checking the live copy before anything is changed");
  const base = await resolveAll(cfg); const baseInv = checkInvariants(cfg);
  const by = {}; for (const [k, v] of Object.entries(base)) (by[v.status] ??= []).push(k.split(":")[1]);
  const fixes = { missing_variant: "Make the missing stocked variant (Variants → Create missing), or mark the key storefront only if it is not sold.", missing_or_inactive_mapping: "Map the key, or mark it storefront only (Planner mappings → Proposed actions)." };
  for (const [status, keys] of Object.entries(by)) {
    if (status === "ok") continue;
    record({ id: `data:keys:${status}`, group: "Live data", action: "resolvePlannerBom", title: `${keys.length} storefront keys do not resolve (${status.replace(/_/g, " ")})`, expected: "every key the storefront can send resolves, or is marked storefront only", actual: keys.sort().join(", "), status: "fail", severity: "high", source: "resolver contract v4, run for every key in planner_catalog_entries", fix: fixes[status] || "Look at the resolver's reason for these keys.", list: keys.sort() });
  }
  for (const inv of INVARIANTS) {
    const v = baseInv[inv.id];
    record({ id: `data:inv:${inv.id}`, group: "Live data", action: "invariant", title: inv.rule, expected: "no row breaks the rule", actual: v.length ? v.slice(0, 12).join("; ") + (v.length > 12 ? ` and ${v.length - 12} more` : "") : "holds", status: v.length ? "fail" : "pass", severity: v.length ? "medium" : null, source: inv.source, fix: v.length ? "Repair these rows; the rule should also be a database constraint or trigger." : null, list: v });
  }
  const check = (await call(cfg, "checkBomConsistency", {}, { token: ctx.admin })).json || {};
  const sections = { variant_drift: ["Stocked variants that differ from their generic", (d) => `${d.variant?.name}: ${(d.diffs || []).map((x) => `${x.kind} ${x.part}`).join(", ")}`, "BOM check → Match the generic"], identical: ["Identical active assemblies", (d) => (d.assemblies || []).map((x) => x.name).join(" = "), "BOM check → Merge"], key_findings: ["Keys that miss what their family holds", (d) => d.source_key || JSON.stringify(d).slice(0, 80), "BOM check → fix the key"], retired_targets: ["Keys that point at a retired part", (d) => d.source_key || JSON.stringify(d).slice(0, 80), "Map the key to the live part"], conditional_links: ["Conditional links", (d) => JSON.stringify(d).slice(0, 80), "Review the condition"], name_mismatches: ["Prepared names that miss their contents", (d) => d.name || JSON.stringify(d).slice(0, 80), "BOM check → Rename"] };
  for (const [k, [title, show, fix]] of Object.entries(sections)) {
    const rows = Array.isArray(check[k]) ? check[k] : [];
    if (rows.length) record({ id: `data:check:${k}`, group: "Live data", action: "checkBomConsistency", title: `${title}: ${rows.length}`, expected: "the BOM check has nothing to act on", actual: rows.slice(0, 8).map(show).join("; ") + (rows.length > 8 ? ` and ${rows.length - 8} more` : ""), status: "fail", severity: "medium", source: "docs/BOM_CONSISTENCY.md", fix, list: rows.map(show) });
  }

  // 4. Every action, generic checks.
  phase(`Generic checks on ${inventory.actions.length} actions`);
  for (const a of inventory.actions) {
    if (only && !only.test(a.name)) continue;
    let rs;
    try { rs = await probeAction(cfg, a, ctx); } catch (e) { restoreBaseline(cfg); rs = [{ id: `probe:${a.name}:crash`, group: "Every action", action: a.name, title: `${a.name}: the checks could not run`, expected: "the checks run", actual: String(e.message).slice(0, 300), status: "fail", severity: "medium", source: "test agent", fix: "Look at the action's answer for an unusual shape." }]; }
    rs.forEach(record);
  }

  // 5. Scenarios.
  phase(`${SCENARIOS.length} scenarios`);
  const called = new Set();
  for (const s of SCENARIOS) {
    if (only && !only.test(s.id)) continue;
    run.phase = `Scenario: ${s.title}`; console.log(`  ${s.id}`);
    restoreBaseline(cfg);
    const t = makeTools(cfg, ctx, s, record);
    try { await s.run(t); }
    catch (e) { if (!(e instanceof Stop)) record({ id: `${s.id}:crash`, group: s.group, action: s.covers[0], scenario: s.title, title: `${s.title}: the scenario could not finish`, expected: "the scenario runs to the end", actual: String(e.stack || e).slice(0, 500), status: "fail", severity: "medium", source: "test agent", fix: "Read the error: either the action's answer changed shape, or the recipe needs updating." }); }
    t.calls.forEach((c) => called.add(c));
    // What every scenario must leave true.
    const inv = checkInvariants(cfg);
    for (const i of INVARIANTS) {
      const fresh2 = inv[i.id].filter((x) => !baseInv[i.id].includes(x));
      record({ id: `${s.id}:inv:${i.id}`, group: s.group, action: s.covers[0], scenario: s.title, title: `After "${s.title}": ${i.rule.charAt(0).toLowerCase()}${i.rule.slice(1)}`, expected: "still true", actual: fresh2.length ? fresh2.slice(0, 5).join("; ") : "still true", status: fresh2.length ? "fail" : "pass", severity: fresh2.length ? "high" : null, source: i.source, fix: fresh2.length ? "Enforce the rule in the database, so no action can leave it broken." : null });
    }
    const changed = diffResolved(base, await resolveAll(cfg));
    const surprise = changed.filter((x) => !t.allowed.some((al) => { try { return al.fn(x); } catch { return false; } }));
    record({ id: `${s.id}:keys`, group: s.group, action: s.covers[0], scenario: s.title, title: `After "${s.title}": only the keys the change reaches resolve differently`, expected: t.allowed.length ? `only: ${t.allowed.map((al) => al.why).join("; ")}` : "no key resolves differently",
      actual: surprise.length ? surprise.slice(0, 5).map((x) => `${x.key.split(":")[1]} ${x.from}→${x.to}${x.removed?.length ? ` −${x.removed[0]}` : ""}${x.added?.length ? ` +${x.added[0]}` : ""}`).join("; ") + (surprise.length > 5 ? ` and ${surprise.length - 5} more` : "") : `${changed.length} keys changed, all expected`,
      status: surprise.length ? "fail" : "pass", severity: surprise.length ? "critical" : null, source: "CLAUDE.md: every BOM change shows its impact end to end", fix: surprise.length ? "An order would receive something else than before without the change saying so. Find why these keys are reached." : null, keys_changed: changed.length });
  }
  restoreBaseline(cfg);

  // 6. What no scenario knows yet.
  phase("Coverage");
  const cov = coverage(inventory, SCENARIOS, [...called]);
  for (const a of cov.actions.filter((x) => !x.covered && x.kind === "write")) record({ id: `cover:action:${a.name}`, group: "No scenario yet", action: a.name, title: `${a.name} has no scenario`, expected: "a scenario says what the action should do and checks it", actual: `only the generic checks ran (${a.kind}${a.ui ? ", on a screen" : ", no screen calls it"})`, status: "uncovered", severity: a.kind === "write" ? "medium" : "low", source: a.where, fix: "Add a recipe in tools/bom-test-agent/scenarios.mjs." });
  for (const k of cov.kinds.filter((x) => !x.covered)) record({ id: `cover:kind:${k.kind}`, group: "No scenario yet", action: k.kind, title: `Change kind ${k.kind} has no scenario`, expected: "a scenario saves this kind and checks the result", actual: "not exercised", status: "uncovered", severity: "medium", source: k.file, fix: "Add a recipe in tools/bom-test-agent/scenarios.mjs." });
  for (const f of cov.db_functions.filter((x) => !x.covered)) record({ id: `cover:fn:${f.name}`, group: "No scenario yet", action: f.name, title: `Database function ${f.name} was not reached`, expected: "a scenario reaches the function through an action", actual: f.called_by.length ? `called by ${f.called_by.slice(0, 3).join(", ")}, which no scenario runs` : "no action calls it", status: "uncovered", severity: "low", source: f.file, fix: f.called_by.length ? "Add a recipe for the action that calls it." : "Check whether the function is still used." });
  inventory = cov;
  run.status = "done"; run.phase = "Done";
} catch (e) {
  run.status = "failed"; run.phase = `Stopped: ${String(e.message).split("\n")[0].slice(0, 200)}`;
  console.error(e);
  record({ id: "run:failed", group: "Run", action: "run", title: "The run stopped", expected: "the run finishes", actual: String(e.message).slice(0, 600), status: "fail", severity: "critical", source: "test agent", fix: "Fix what stopped the run and start it again." });
} finally {
  try { cfg?.stop(); } catch { /* gone */ }
}
run.finished_at = new Date().toISOString();
const summary = summarise(results);
await flush({ inventory: inventory && inventory.actions?.[0]?.covered !== undefined ? inventory : undefined });
await flushing;
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "report.json"), JSON.stringify({ run, summary, inventory, results }, null, 1));
writeFileSync(join(out, "gap-report.md"), gapReportMarkdown({ run, summary, inventory, results }));
if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, gapReportMarkdown({ run, summary, inventory, results }), { flag: "a" });
console.log(`\n${summary.gaps} gaps (${summary.critical} critical, ${summary.high} high), ${summary.uncovered} without a scenario, ${summary.pass} checks passed. Report: ${join(out, "gap-report.md")}`);
process.exit(run.status === "failed" ? 2 : 0);
