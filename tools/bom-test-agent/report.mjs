// Turns a run's results into the summary the page shows and the gap report.
// Pure: no database, no network (tests/bom-test-agent.test.mjs).
import { summarise, sortGaps } from "../../supabase/functions/_shared/bom-test-core.mjs";
export { summarise, sortGaps };

/** Which discovered things a scenario covers. `called` = actions scenarios really called. */
export function coverage(inventory, scenarios, called) {
  const calledSet = new Set(called);
  const named = new Set(scenarios.flatMap((s) => s.covers || []));
  const kindsNamed = new Set(scenarios.flatMap((s) => s.kinds || []));
  const fnsNamed = new Set(scenarios.flatMap((s) => s.dbFunctions || []));
  const actions = inventory.actions.map((a) => ({ name: a.name, kind: a.kind, gate: a.gate, ui: (a.ui || []).length > 0, where: a.where || `${a.file}:${a.line}`, rpcs: a.rpcs || [], covered: calledSet.has(a.name) || (called.length === 0 && named.has(a.name)) }));
  const coveredActions = new Set(actions.filter((a) => a.covered).map((a) => a.name));
  const kinds = []; const seen = new Set();
  for (const k of inventory.kinds) {
    if (!/KINDS$/.test(k.export || "") || /SLOT_SOURCE/.test(k.export)) continue;
    for (const kind of k.kinds) { if (seen.has(kind)) continue; seen.add(kind); kinds.push({ kind, file: k.file, covered: kindsNamed.has(kind) }); }
  }
  const db_functions = inventory.db_functions.filter((f) => !f.returns_trigger).map((f) => ({ name: f.name, file: f.migration, called_by: f.called_by || [], covered: (fnsNamed.has(f.name) || (f.called_by || []).some((a) => coveredActions.has(a))) }));
  return { generated_from: inventory.generated_from, actions, kinds, db_functions, counts: { actions: actions.length, actions_covered: actions.filter((a) => a.covered).length, writes: actions.filter((a) => a.kind === "write").length, writes_covered: actions.filter((a) => a.kind === "write" && a.covered).length, kinds: kinds.length, kinds_covered: kinds.filter((k) => k.covered).length, db_functions: db_functions.length, db_functions_covered: db_functions.filter((f) => f.covered).length, triggers: inventory.triggers.length } };
}

const cell = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");

export function gapReportMarkdown({ run, summary, inventory, results }) {
  const gaps = sortGaps(results);
  const L = [];
  L.push(`# BOM test agent: gap report`, "");
  L.push(`Run ${run.started_at.slice(0, 16).replace("T", " ")} UTC, commit ${String(run.commit).slice(0, 7)} on ${run.branch}. Data: ${run.data || "none"}. ${run.status === "done" ? "The run finished." : `The run did not finish: ${run.phase}`}`, "");
  L.push(`**${summary.gaps} gaps** (${summary.critical} critical, ${summary.high} high, ${summary.medium} medium, ${summary.low} low). ${summary.pass} checks passed. ${summary.uncovered} things have no scenario yet.`, "");
  if (inventory?.counts) L.push(`Found in the code: ${inventory.counts.actions} actions, all with the generic checks; ${inventory.counts.writes} of them change data (${inventory.counts.writes_covered} with a scenario), ${inventory.counts.kinds} change kinds (${inventory.counts.kinds_covered}), ${inventory.counts.db_functions} database functions (${inventory.counts.db_functions_covered} reached), ${inventory.counts.triggers} triggers.`, "");
  let last = null;
  for (const g of gaps) {
    if (g.severity !== last) { L.push(`## ${g.severity.charAt(0).toUpperCase()}${g.severity.slice(1)}`, ""); last = g.severity; }
    L.push(`### ${g.title}`, "");
    L.push(`- **Where:** ${g.group}${g.scenario ? `, scenario "${g.scenario}"` : ""}${g.action ? `, \`${g.action}\`` : ""}`);
    L.push(`- **Expected:** ${g.expected}`);
    L.push(`- **Actual:** ${g.actual}`);
    if (g.fix) L.push(`- **Proposed fix:** ${g.fix}`);
    if (g.source) L.push(`- **Rule from:** ${g.source}`);
    L.push("");
  }
  const unc = results.filter((r) => r.status === "uncovered");
  if (unc.length) {
    L.push(`## No scenario yet`, "", "These exist in the code and got the generic checks only.", "", "| What | Kind | Where |", "|---|---|---|");
    for (const u of unc) L.push(`| ${cell(u.action)} | ${cell(u.actual)} | ${cell(u.source)} |`);
    L.push("");
  }
  const sk = results.filter((r) => r.status === "skipped");
  if (sk.length) { L.push(`## Skipped`, ""); for (const s of sk) L.push(`- ${s.title}: ${s.actual}`); L.push(""); }
  return L.join("\n");
}
