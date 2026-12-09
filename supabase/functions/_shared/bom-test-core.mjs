/* Rushroom AB — Engineering & Compliance Platform: the BOM test agent's pure rules
 * (docs/BOM_TEST_AGENT.md, migration 0100).
 *
 * Pure functions, no DOM, no network, no Deno/Node APIs. ONE file for three users:
 *   - portal-api (handlers/bom-test.ts: what a report may hold, what the page gets)
 *   - the agent (tools/bom-test-agent: the same summary and order in its gap report)
 *   - the tests (tests/bom-test-agent.test.mjs)
 */

export const RESULT_STATUSES = ["pass", "fail", "uncovered", "skipped"];
export const SEVERITIES = ["critical", "high", "medium", "low"];
export const RUN_STATUSES = ["running", "done", "failed"];
const RANK = { critical: 0, high: 1, medium: 2, low: 3 };

/** A run that has not reported for this long is not running any more. */
export const STALE_AFTER_MS = 3 * 60 * 1000;
export const MAX_RESULTS_PER_REPORT = 400;
export const KEEP_RUNS = 30;

/**
 * The tables a copy of the live BOM is made of (bomTestSnapshot). Read only.
 * A new BOM table goes here, or the throwaway copy lacks its rows:
 * tests/bom-test-agent.test.mjs compares this list with the migrations.
 */
export const SNAPSHOT_TABLES = [
  "organizations", "part_categories", "part_types", "suppliers", "currency_rates",
  "bom_components", "bom_component_versions", "component_metadata", "component_costs", "supplier_components",
  "standard_cost_versions", "component_routing_steps", "bom_edges",
  "variant_attributes", "variant_attribute_values", "component_variant_groups", "component_variant_members",
  "product_families", "product_family_groups", "product_family_offers", "product_family_members",
  "family_attributes", "family_attribute_values", "saved_configurations",
  "naming_series", "naming_sizes", "naming_terms",
  "planner_catalog_entries", "planner_mappings",
  "cad_models", "cad_model_revisions", "drawings", "drawing_revisions", "drawing_components",
  "storefront_geometry_links", "storefront_geometry_nodes", "cad_geometry_exports", "storefront_geometry_decisions",
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const text = (v, max) => (v == null ? null : String(v).slice(0, max));

export function summarise(results) {
  const s = { total: results.length, pass: 0, gaps: 0, uncovered: 0, skipped: 0, critical: 0, high: 0, medium: 0, low: 0 };
  for (const r of results) {
    if (r.status === "pass") s.pass++;
    else if (r.status === "fail") { s.gaps++; s[SEVERITIES.includes(r.severity) ? r.severity : "medium"]++; }
    else if (r.status === "uncovered") s.uncovered++;
    else if (r.status === "skipped") s.skipped++;
  }
  return s;
}

/** Gaps only, worst first: the order of the page and of the gap report. */
export function sortGaps(results) {
  return results.filter((r) => r.status === "fail").sort((a, b) =>
    (RANK[a.severity] ?? 2) - (RANK[b.severity] ?? 2)
    || String(a.group ?? "").localeCompare(String(b.group ?? ""))
    || String(a.id ?? "").localeCompare(String(b.id ?? "")));
}

/** One result as the database keeps it, or null when it cannot be kept. */
export function cleanResult(r) {
  if (!r || typeof r !== "object") return null;
  const key = text(r.id, 300); const title = text(r.title, 400);
  if (!key || !title || !RESULT_STATUSES.includes(r.status)) return null;
  return {
    result_key: key, grp: text(r.group, 120), action: text(r.action, 120), scenario: text(r.scenario, 200), title,
    expected: text(r.expected, 2000), actual: text(r.actual, 4000), status: r.status,
    severity: r.status === "fail" ? (SEVERITIES.includes(r.severity) ? r.severity : "medium") : (SEVERITIES.includes(r.severity) ? r.severity : null),
    fix: text(r.fix, 2000), source: text(r.source, 400),
  };
}

/** What reportBomTestRun accepts. { error } or { runId, run, results, inventory, summary }. */
export function parseReport(body) {
  const b = body && typeof body === "object" ? body : {};
  if (!UUID.test(String(b.run_id || ""))) return { error: "run_id must be a uuid" };
  const r = b.run && typeof b.run === "object" ? b.run : {};
  if (r.status != null && !RUN_STATUSES.includes(r.status)) return { error: "run.status must be running, done or failed" };
  const append = b.append == null ? [] : b.append;
  if (!Array.isArray(append)) return { error: "append must be a list" };
  if (append.length > MAX_RESULTS_PER_REPORT) return { error: `append holds at most ${MAX_RESULTS_PER_REPORT} results` };
  const results = [];
  for (const x of append) { const c = cleanResult(x); if (!c) return { error: "every result needs id, title and a status of pass, fail, uncovered or skipped" }; results.push(c); }
  const run = {
    status: r.status || "running", phase: text(r.phase, 300),
    commit_sha: text(r.commit, 64), branch: text(r.branch, 200), trigger: text(r.trigger, 120),
    run_url: /^https:\/\//.test(String(r.url || "")) ? text(r.url, 500) : null, data_source: text(r.data, 200),
    started_at: isTime(r.started_at) ? r.started_at : null, finished_at: isTime(r.finished_at) ? r.finished_at : null,
  };
  const summary = b.summary && typeof b.summary === "object" && !Array.isArray(b.summary) ? b.summary : null;
  const inventory = b.inventory && typeof b.inventory === "object" && !Array.isArray(b.inventory) ? b.inventory : null;
  return { runId: String(b.run_id).toLowerCase(), run, results, inventory, summary };
}
function isTime(v) { return typeof v === "string" && !Number.isNaN(Date.parse(v)); }

/** running | done | failed | stopped (said it was running, then went quiet). */
export function runState(run, now = Date.now()) {
  if (run.status !== "running") return run.status;
  return now - Date.parse(run.heartbeat_at) > STALE_AFTER_MS ? "stopped" : "running";
}

/**
 * What the page shows for one run: the gaps, worst first, each marked new when the
 * run before did not have it; what has no scenario; and what the run before had
 * that this one no longer has (fixed). Passed checks are counted, never listed.
 */
export function pageAnswer(run, rows, previousFailKeys = null, now = Date.now()) {
  const shape = (r) => ({ id: r.result_key, group: r.grp, action: r.action, scenario: r.scenario, title: r.title, expected: r.expected, actual: r.actual, status: r.status, severity: r.severity, fix: r.fix, source: r.source });
  const all = rows.map(shape);
  const before = previousFailKeys ? new Set(previousFailKeys) : null;
  const gaps = sortGaps(all).map((g) => ({ ...g, is_new: before ? !before.has(g.id) : false }));
  const now_failing = new Set(gaps.map((g) => g.id));
  return {
    run: {
      id: run.id, state: runState(run, now), phase: run.phase, started_at: run.started_at, finished_at: run.finished_at, heartbeat_at: run.heartbeat_at,
      commit: run.commit_sha, branch: run.branch, trigger: run.trigger, url: run.run_url, data: run.data_source,
    },
    summary: summarise(all),
    counts: run.inventory?.counts || null,
    gaps,
    uncovered: all.filter((r) => r.status === "uncovered"),
    skipped: all.filter((r) => r.status === "skipped"),
    fixed: before && run.status === "done" ? [...before].filter((k) => !now_failing.has(k)) : [],
  };
}

// ---- The fix agent's report (migration 0101, docs/BOM_FIX_AGENT.md) ----------------------------
export const FIX_CASE_STATUSES = ["waiting", "fixing", "judging", "fixed", "needs_person"];
const MAX_FIX_CASES = 20; const MAX_LEFT_OUT = 60;
const pullUrl = (v) => (/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(String(v || "")) ? String(v) : null);

/** What reportBomFixRun accepts. { error } or { runId, row }. */
export function parseFixReport(body) {
  const b = body && typeof body === "object" ? body : {};
  if (!UUID.test(String(b.run_id || ""))) return { error: "run_id must be a uuid" };
  const r = b.run && typeof b.run === "object" ? b.run : {};
  if (r.status != null && !RUN_STATUSES.includes(r.status)) return { error: "run.status must be running, done or failed" };
  if (!Array.isArray(b.cases ?? []) || !Array.isArray(b.left ?? [])) return { error: "cases and left must be lists" };
  if ((b.cases || []).length > MAX_FIX_CASES) return { error: `cases holds at most ${MAX_FIX_CASES}` };
  const cases = [];
  for (const c of b.cases || []) {
    const key = text(c?.key, 300); const title = text(c?.title, 400);
    if (!key || !title || !FIX_CASE_STATUSES.includes(c.status)) return { error: "every case needs key, title and a known status" };
    cases.push({ key, title, status: c.status, severity: SEVERITIES.includes(c.severity) ? c.severity : "medium",
      round: Math.max(0, Math.min(99, Number(c.round) || 0)), gaps: Math.max(0, Math.min(999, Number(c.gaps) || 0)),
      why: text(c.why, 1000), pull_url: pullUrl(c.pull_url), branch: text(c.branch, 200) });
  }
  const left_out = (b.left || []).slice(0, MAX_LEFT_OUT).map((l) => ({ id: text(l?.id, 300), title: text(l?.title, 400), why: text(l?.why, 600) })).filter((l) => l.title);
  return { runId: String(b.run_id).toLowerCase(), started_at: isTime(r.started_at) ? r.started_at : null, row: {
    status: r.status || "running", phase: text(r.phase, 300), commit_sha: text(r.commit, 64),
    run_url: /^https:\/\//.test(String(r.url || "")) ? text(r.url, 500) : null, dry: r.dry === true,
    finished_at: isTime(r.finished_at) ? r.finished_at : null, cases, left_out } };
}

/**
 * What the page shows of the fix agent: only what waits for someone. A pull request to
 * review, a case it could not repair, and what it is doing right now. A dry run opens
 * nothing, so it shows nothing to review.
 */
export function fixAnswer(run, now = Date.now()) {
  if (!run) return null;
  const state = runState(run, now); const cases = Array.isArray(run.cases) ? run.cases : [];
  return { id: run.id, state, phase: state === "running" ? run.phase : null, started_at: run.started_at, commit: run.commit_sha, run_url: run.run_url,
    review: cases.filter((c) => c.status === "fixed" && c.pull_url).map((c) => ({ title: c.title, severity: c.severity, pull_url: c.pull_url, round: c.round, gaps: c.gaps })),
    needs_person: cases.filter((c) => c.status === "needs_person").map((c) => ({ title: c.title, severity: c.severity, why: c.why, round: c.round })),
    working: state === "running" ? cases.filter((c) => c.status === "fixing" || c.status === "judging").map((c) => ({ title: c.title, status: c.status, round: c.round })) : [] };
}

// ---- The review agent's decisions (migration 0103, docs/BOM_REVIEW_AGENT.md) --------------------
export const REVIEW_VERDICTS = ["merge", "needs_matte", "reject"];
const MAX_DECISIONS = 20;
const sha = (v) => (/^[0-9a-f]{7,64}$/i.test(String(v || "")) ? String(v).toLowerCase() : null);

/** What reportBomReview accepts. { error } or { rows, open, run_url }. open: the fix pull requests still open (null = unknown). */
export function parseReview(body) {
  const b = body && typeof body === "object" ? body : {};
  if (!Array.isArray(b.decisions ?? [])) return { error: "decisions must be a list" };
  if ((b.decisions || []).length > MAX_DECISIONS) return { error: `decisions holds at most ${MAX_DECISIONS}` };
  if (b.open_pulls != null && !Array.isArray(b.open_pulls)) return { error: "open_pulls must be a list or null" };
  const run_url = /^https:\/\//.test(String(b.run_url || "")) ? text(b.run_url, 500) : null;
  const rows = [];
  for (const d of b.decisions || []) {
    const n = Number(d?.number); const url = pullUrl(d?.url); const head = sha(d?.head); const title = text(d?.title, 400);
    if (!Number.isInteger(n) || n < 1 || !url || !head || !title || !REVIEW_VERDICTS.includes(d.verdict)) return { error: "every decision needs number, a GitHub pull request url, head, title and a known verdict" };
    rows.push({ pull_number: n, pull_url: url, head_sha: head, title, verdict: d.verdict,
      reasons: (Array.isArray(d.reasons) ? d.reasons : []).map((r) => text(r, 500)).filter(Boolean).slice(0, 10),
      deploy: d.verdict === "merge" ? text(d.deploy, 60) : null, merged_sha: d.verdict === "merge" ? sha(d.merged_sha) : null, run_url });
  }
  const open = b.open_pulls == null ? null : b.open_pulls.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 200);
  return { rows, open, run_url };
}

/** What the page shows of the review agent: a pull request Matte must decide, and a merge that is not deployed. Nothing else. */
export function reviewAnswer(rows) {
  const list = Array.isArray(rows) ? rows : [];
  return {
    decide: list.filter((r) => r.verdict === "needs_matte" && !r.resolved_at).map((r) => ({ id: r.id, title: r.title, pull_url: r.pull_url, reasons: r.reasons || [] })),
    deploy: list.filter((r) => r.verdict === "merge" && r.merged_sha && r.deploy && !r.deployed_at).map((r) => ({ id: r.id, title: r.title, pull_url: r.pull_url, deploy: r.deploy })),
  };
}

// ---- Where each finding's fix stands (Matte 2026-12-09: "visuals are very good for humans") ------
// A finding belongs to a fix case by this key (the fix agent groups gaps the same way: tools/bom-fix-agent/guard.mjs).
export function slug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48); }
export function caseKey(r) {
  const id = String(r.id || r.result_key || "");
  const scen = id.match(/^(scn:[^:]+|[a-z0-9_-]+)(?=:)/i)?.[1];
  return r.scenario ? `scenario:${slug(r.scenario)}` : id.startsWith("probe:") ? `action:${id.split(":")[1]}` : `check:${slug(scen || id)}`;
}

/**
 * One track per finding: found → fix → review → merged → deployed, and why it stopped.
 * fixRuns: the fix agent's real runs, newest first (cases). reviews: bom_review_decisions, newest first.
 * The newest case with the finding's key wins; the newest decision on that case's pull request wins.
 *   fix.state     none | data | recipe | working | failed | done      (data, recipe: not the fix agent's to repair)
 *   review.state  none | approved | merged | needs_matte | rejected
 */
export function gapTracks(gaps, fixRuns, reviews, now = Date.now()) {
  const runs = Array.isArray(fixRuns) ? fixRuns : []; const cases = new Map();
  for (const run of runs) {
    const live = runState(run, now) === "running";
    for (const c of Array.isArray(run.cases) ? run.cases : []) if (c?.key && !cases.has(c.key)) cases.set(c.key, { ...c, live });
  }
  const byPull = new Map();
  for (const r of Array.isArray(reviews) ? reviews : []) if (r?.pull_url && !byPull.has(r.pull_url)) byPull.set(r.pull_url, r);
  const out = {};
  for (const g of gaps) {
    const id = String(g.id || "");
    const t = { fix: { state: "none", why: null, pull_url: null, round: 0 }, review: { state: "none", reasons: [] }, merged: false, deployed: false };
    if (g.group === "Live data" || id.startsWith("data:")) t.fix = { ...t.fix, state: "data" };
    else if (id.endsWith(":crash")) t.fix = { ...t.fix, state: "recipe" };
    else {
      const c = cases.get(caseKey(g));
      if (c) {
        if (c.status === "fixed" && c.pull_url) t.fix = { state: "done", why: null, pull_url: c.pull_url, round: c.round || 0 };
        else if (c.status === "needs_person") t.fix = { state: "failed", why: c.why || null, pull_url: null, round: c.round || 0 };
        else if (c.live && (c.status === "fixing" || c.status === "judging" || c.status === "waiting")) t.fix = { state: "working", why: null, pull_url: null, round: c.round || 0 };
      }
      const d = t.fix.pull_url ? byPull.get(t.fix.pull_url) : null;
      if (d) {
        t.review = { state: d.verdict === "reject" ? "rejected" : d.verdict === "needs_matte" ? "needs_matte" : d.merged_sha ? "merged" : "approved", reasons: d.reasons || [] };
        t.merged = !!d.merged_sha; t.deployed = !!d.merged_sha && (!d.deploy || !!d.deployed_at);
      }
    }
    out[id] = t;
  }
  return out;
}

// ---- Starting an agent from its button (Matte 2026-12-09: "trigger the start by the button directly") ------
// The three agents and their workflow files. A start names an agent, never a file or a branch: the run is always main's.
export const AGENT_WORKFLOWS = { test: "bom-test-agent.yml", fix: "bom-fix-agent.yml", review: "bom-review-agent.yml" };
const GOING = ["queued", "in_progress", "waiting", "requested", "pending"];
/** From GitHub's list of a workflow's runs: is one going, and where. */
export function agentRunning(list) {
  const run = (Array.isArray(list?.workflow_runs) ? list.workflow_runs : []).find((r) => GOING.includes(r?.status));
  return run ? { running: true, url: /^https:\/\/github\.com\//.test(String(run.html_url || "")) ? run.html_url : null, started_at: run.run_started_at || run.created_at || null } : { running: false, url: null, started_at: null };
}
