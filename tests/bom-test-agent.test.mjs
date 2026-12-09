// The BOM test agent (docs/BOM_TEST_AGENT.md, migration 0100): its pure rules, and that
// what it reads from the code still matches the code. No network, no database.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  SNAPSHOT_TABLES, STALE_AFTER_MS, cleanResult, pageAnswer, parseReport, runState, sortGaps, summarise,
} from "../supabase/functions/_shared/bom-test-core.mjs";
import { discover } from "../tools/bom-test-agent/discover.mjs";
import { SCENARIOS } from "../tools/bom-test-agent/scenarios.mjs";
import { coverage, gapReportMarkdown } from "../tools/bom-test-agent/report.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const RUN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const fail = (id, severity, extra = {}) => ({ id, title: id, status: "fail", severity, ...extra });

test("a report needs a run id and well-formed results", () => {
  assert.match(parseReport({}).error, /run_id/);
  assert.match(parseReport({ run_id: RUN, run: { status: "paused" } }).error, /run.status/);
  assert.match(parseReport({ run_id: RUN, append: [{ id: "a", title: "t", status: "green" }] }).error, /every result/);
  assert.match(parseReport({ run_id: RUN, append: Array.from({ length: 401 }, (_, i) => ({ id: `a${i}`, title: "t", status: "pass" })) }).error, /at most/);
  const ok = parseReport({ run_id: RUN.toUpperCase(), run: { status: "done", url: "javascript:alert(1)", commit: "abc" }, append: [fail("a", "critical")] });
  assert.equal(ok.runId, RUN);
  assert.equal(ok.run.run_url, null, "only https links are kept");
  assert.equal(ok.results[0].severity, "critical");
});

test("a gap without a severity counts as medium, and long text is cut", () => {
  const r = cleanResult({ id: "a", title: "t", status: "fail", actual: "x".repeat(9000) });
  assert.equal(r.severity, "medium");
  assert.equal(r.actual.length, 4000);
  assert.equal(cleanResult({ id: "a", title: "t", status: "pass" }).severity, null);
});

test("the summary counts gaps by severity and the gaps come worst first", () => {
  const rs = [fail("b", "medium"), fail("a", "critical"), { id: "p", title: "p", status: "pass" }, { id: "u", title: "u", status: "uncovered" }, fail("c", "high")];
  assert.deepEqual(summarise(rs), { total: 5, pass: 1, gaps: 3, uncovered: 1, skipped: 0, critical: 1, high: 1, medium: 1, low: 0 });
  assert.deepEqual(sortGaps(rs).map((r) => r.id), ["a", "c", "b"]);
});

test("a run that went quiet is shown as stopped, not as running", () => {
  const now = Date.parse("2026-12-09T12:00:00Z");
  assert.equal(runState({ status: "running", heartbeat_at: new Date(now - 1000).toISOString() }, now), "running");
  assert.equal(runState({ status: "running", heartbeat_at: new Date(now - STALE_AFTER_MS - 1).toISOString() }, now), "stopped");
  assert.equal(runState({ status: "done", heartbeat_at: new Date(0).toISOString() }, now), "done");
});

test("the page marks gaps the run before did not have, and lists what got fixed", () => {
  const run = { id: RUN, status: "done", heartbeat_at: new Date().toISOString(), inventory: { counts: { actions: 3 } } };
  const rows = [{ result_key: "old", title: "old", status: "fail", severity: "high" }, { result_key: "new", title: "new", status: "fail", severity: "critical" }, { result_key: "u", title: "u", status: "uncovered" }];
  const a = pageAnswer(run, rows, ["old", "gone"]);
  assert.deepEqual(a.gaps.map((g) => [g.id, g.is_new]), [["new", true], ["old", false]]);
  assert.deepEqual(a.fixed, ["gone"]);
  assert.equal(a.uncovered.length, 1);
  assert.deepEqual(pageAnswer({ ...run, status: "running" }, rows, ["old", "gone"]).fixed, [], "nothing counts as fixed before the run has finished");
  assert.equal(pageAnswer(run, rows, null).gaps.every((g) => !g.is_new), true, "the first run has nothing to compare with");
});

test("every table in the copy exists and belongs to an organisation", () => {
  const sql = readdirSync(join(ROOT, "supabase/migrations")).filter((f) => f.endsWith(".sql")).map((f) => read(`supabase/migrations/${f}`)).join("\n");
  for (const t of SNAPSHOT_TABLES) assert.match(sql, new RegExp(`CREATE TABLE (IF NOT EXISTS )?(public\\.)?${t}\\b`, "i"), `${t} is not created by any migration`);
  assert.equal(new Set(SNAPSHOT_TABLES).size, SNAPSHOT_TABLES.length);
});

test("the copy holds every BOM table the discovery finds", () => {
  const inv = discover(ROOT);
  // Written by triggers or by the agent itself, or history the scenarios do not start from.
  const derived = /^(bom_change_log|bom_component_history|bom_test_|planner_mapping_revisions|planner_.*(audit|log|seen)|.*_history$)/;
  const missing = inv.bom_tables.filter((t) => !SNAPSHOT_TABLES.includes(t) && !derived.test(t));
  assert.deepEqual(missing, [], "add the table to SNAPSHOT_TABLES in _shared/bom-test-core.mjs, or the throwaway copy lacks its rows");
});

test("the agent's tables are tenant tables, and its actions are wired", () => {
  const tenant = read("supabase/functions/_shared/tenant.ts");
  for (const t of ["bom_test_runs", "bom_test_results"]) assert.match(tenant, new RegExp(`"${t}"`));
  const api = read("supabase/functions/portal-api/index.ts");
  const agentAt = api.indexOf("BOM_TEST_AGENT_ACTIONS.has(action)"); const pageAt = api.indexOf("BOM_TEST_ACTIONS.has(action)");
  assert.ok(agentAt > 0 && pageAt > agentAt, "the agent's key-guarded actions are answered before the session ones");
  const handler = read("supabase/functions/portal-api/handlers/bom-test.ts");
  assert.match(handler, /BOM_TEST_AGENT_KEY/);
  assert.doesNotMatch(handler, /OPERATIONS_PIM_RESOLVER_KEY/, "the agent has its own key");
  assert.match(handler, /role !== "rushroom"/);
  assert.match(read("index.html"), /assets\/bom-test-agent\.js\?v=\d+/);
  assert.doesNotMatch(read("supplier.html"), /bom-test-agent\.js/);
});

test("the discovery reads the actions from the code, and the scenarios name real ones", () => {
  const inv = discover(ROOT);
  const names = new Set(inv.actions.map((a) => a.name));
  for (const known of ["addBomEdge", "deleteComponent", "replaceComponentEverywhere", "saveVariantChange", "resolvePlannerBom", "checkBomConsistency", "listBomChanges"]) assert.ok(names.has(known), `${known} was not found`);
  assert.ok(inv.actions.length >= 100);
  for (const s of SCENARIOS) for (const a of s.covers) assert.ok(names.has(a), `scenario ${s.id} covers ${a}, which is not an action any more: update the recipe`);
  const fns = new Set(inv.db_functions.map((f) => f.name));
  for (const s of SCENARIOS) for (const f of s.dbFunctions || []) assert.ok(fns.has(f), `scenario ${s.id} names database function ${f}, which is gone`);
  assert.equal(new Set(SCENARIOS.map((s) => s.id)).size, SCENARIOS.length);
});

test("an action without a scenario is listed, never silently skipped", () => {
  const inv = discover(ROOT);
  const cov = coverage(inv, SCENARIOS, []);
  assert.equal(cov.actions.length, inv.actions.length);
  const pretend = { ...inv, actions: [...inv.actions, { ...inv.actions[0], name: "brandNewBomAction", kind: "write" }] };
  const c2 = coverage(pretend, SCENARIOS, []);
  assert.equal(c2.actions.find((a) => a.name === "brandNewBomAction").covered, false);
  assert.equal(c2.counts.writes, cov.counts.writes + 1);
});

test("the gap report says expected, actual and the proposed fix for every gap", () => {
  const md = gapReportMarkdown({
    run: { started_at: "2026-12-09T10:00:00Z", commit: "abcdef123", branch: "main", status: "done", data: "copy" },
    summary: summarise([fail("a", "critical")]), inventory: null,
    results: [fail("a", "critical", { group: "BOM tree", action: "deleteComponent", expected: "refused", actual: "200", fix: "Guard it" })],
  });
  for (const part of ["## Critical", "**Expected:** refused", "**Actual:** 200", "**Proposed fix:** Guard it"]) assert.ok(md.includes(part), part);
});

test("the page says when main has moved since the run, and drops pull requests that are closed", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../assets/bom-test-agent.js", import.meta.url), "utf8");
  const win = { PortalAPI: {}, fetch: () => {} };
  new Function("window", "document", src)(win, {});
  const { githubState, stillOpen } = win.PortalBomTest;
  const calls = [];
  const fetcher = (files) => async (url) => { calls.push(url); return { ok: true, json: async () => (url.includes("/compare/") ? { files } : [{ number: 74 }, { number: 78 }]) }; };
  const moved = await githubState("abc1234", fetcher([{ filename: "docs/X.md" }, { filename: "supabase/functions/portal-api/index.ts" }]));
  assert.equal(moved.changed, true);
  assert.ok(calls.some((u) => u.endsWith("/compare/abc1234...main")));
  assert.equal((await githubState("abc1234", fetcher([{ filename: "docs/X.md" }, { filename: ".github/workflows/bom-fix-agent.yml" }]))).changed, false, "docs and workflows are not what the agent tests");
  const rows = [{ title: "a", pull_url: "https://github.com/o/r/pull/73" }, { title: "b", pull_url: "https://github.com/o/r/pull/74" }, { title: "c" }];
  assert.deepEqual(stillOpen(rows, moved).map((r) => r.title), ["b", "c"]);
  assert.equal(stillOpen(rows, null).length, 3, "without GitHub's answer nothing is dropped");
  await assert.rejects(githubState("abc1234", async () => ({ ok: false, status: 403 })));
  assert.match(src, /Main has changed since this run/);
});

test("each finding says where its fix stands: found, fix, review, merged, deployed", async () => {
  const { gapTracks, caseKey } = await import("../supabase/functions/_shared/bom-test-core.mjs");
  const guard = await import("../tools/bom-fix-agent/guard.mjs");
  assert.equal(guard.caseKey, caseKey, "the fix agent and the page group findings by the same key");
  const PR = (n) => `https://github.com/o/r/pull/${n}`;
  const gaps = [
    { id: "scn:retire:a", scenario: "Retire a group member", group: "Variants" },
    { id: "scn:copy:a", scenario: "Copy an assembly", group: "BOM tree" },
    { id: "probe:getBomTestRun:staff", group: "Access" },
    { id: "data:keys:missing", group: "Live data" },
    { id: "scn:x:crash", scenario: "Broken recipe" },
    { id: "scn:new:a", scenario: "Never tried" },
    { id: "scn:hard:a", scenario: "Too hard" },
    { id: "scn:live:a", scenario: "Being fixed" },
  ];
  const now = Date.parse("2026-12-09T16:00:00Z");
  const runs = [
    { status: "running", started_at: "2026-12-09T15:55:00Z", heartbeat_at: "2026-12-09T15:59:30Z", cases: [{ key: "scenario:being-fixed", status: "fixing", round: 2 }, { key: "scenario:too-hard", status: "needs_person", why: "three rounds, still failing", round: 3 }] },
    { status: "done", started_at: "2026-12-09T13:00:00Z", cases: [
      { key: "scenario:retire-a-group-member", status: "fixed", pull_url: PR(74), round: 1 },
      { key: "scenario:copy-an-assembly", status: "fixed", pull_url: PR(76), round: 1 },
      { key: "action:getBomTestRun", status: "fixed", pull_url: PR(78), round: 1 },
      { key: "scenario:too-hard", status: "fixed", pull_url: PR(1), round: 1 }] },
  ];
  const reviews = [
    { pull_url: PR(74), verdict: "reject", reasons: ["the guard is only in one action", "second"] },
    { pull_url: PR(76), verdict: "merge", merged_sha: "a".repeat(40), deploy: "portal-api", deployed_at: null },
  ];
  const t = gapTracks(gaps, runs, reviews, now);
  assert.deepEqual([t["scn:retire:a"].fix.state, t["scn:retire:a"].review.state], ["done", "rejected"]);
  assert.deepEqual([t["scn:copy:a"].review.state, t["scn:copy:a"].merged, t["scn:copy:a"].deployed], ["merged", true, false]);
  assert.deepEqual([t["probe:getBomTestRun:staff"].fix.pull_url, t["probe:getBomTestRun:staff"].review.state], [PR(78), "none"]);
  assert.equal(t["data:keys:missing"].fix.state, "data");
  assert.equal(t["scn:x:crash"].fix.state, "recipe");
  assert.equal(t["scn:new:a"].fix.state, "none");
  assert.deepEqual([t["scn:hard:a"].fix.state, t["scn:hard:a"].fix.why], ["failed", "three rounds, still failing"], "the newest case wins over an older fix");
  assert.equal(t["scn:live:a"].fix.state, "working");
  assert.equal(gapTracks(gaps, [{ ...runs[0], heartbeat_at: "2026-12-09T10:00:00Z", started_at: "2026-12-09T09:00:00Z" }], [], now)["scn:live:a"].fix.state, "none", "a run that went silent is not working");

  // The page's reading of a track.
  const { readFileSync } = await import("node:fs");
  const win = { PortalAPI: {}, fetch: () => {} };
  new Function("window", "document", readFileSync(new URL("../assets/bom-test-agent.js", import.meta.url), "utf8"))(win, {});
  const { trackView } = win.PortalBomTest; const states = (v) => v.steps.map((s) => s.state).join(" ");
  const rejected = trackView(t["scn:retire:a"], null);
  assert.equal(states(rejected), "done done stop todo todo");
  assert.match(rejected.note, /^Rejected by the review agent: the guard is only in one action \(\+1\)$/);
  assert.equal(rejected.link, PR(74));
  assert.equal(states(trackView(t["scn:copy:a"], null)), "done done done done wait");
  assert.equal(states(trackView(t["probe:getBomTestRun:staff"], { open: new Set([78]) })), "done done wait todo todo");
  assert.match(trackView(t["probe:getBomTestRun:staff"], { open: new Set() }).note, /pull request was closed/);
  assert.equal(states(trackView(t["data:keys:missing"], null)), "done stop todo todo todo");
  assert.equal(states(trackView(t["scn:new:a"], null)), "done todo todo todo todo");
  assert.equal(states(trackView(null, null)), "done todo todo todo todo");
});

test("a button starts its agent on main, shows it running, and falls back to GitHub without the token", async () => {
  const { AGENT_WORKFLOWS, agentRunning } = await import("../supabase/functions/_shared/bom-test-core.mjs");
  const { readFileSync, existsSync } = await import("node:fs");
  for (const f of Object.values(AGENT_WORKFLOWS)) assert.ok(existsSync(new URL(`../.github/workflows/${f}`, import.meta.url)), f);
  assert.deepEqual(agentRunning({ workflow_runs: [{ status: "completed", html_url: "https://github.com/o/r/actions/runs/1" }] }), { running: false, url: null, started_at: null });
  const going = agentRunning({ workflow_runs: [{ status: "completed" }, { status: "in_progress", html_url: "https://github.com/o/r/actions/runs/2", run_started_at: "2026-12-09T17:00:00Z" }] });
  assert.deepEqual(going, { running: true, url: "https://github.com/o/r/actions/runs/2", started_at: "2026-12-09T17:00:00Z" });
  assert.equal(agentRunning({ workflow_runs: [{ status: "queued", html_url: "javascript:alert(1)" }] }).url, null);
  assert.equal(agentRunning(null).running, false);

  const h = readFileSync(new URL("../supabase/functions/portal-api/handlers/bom-test.ts", import.meta.url), "utf8");
  assert.match(h, /if \(!isAdmin\) return json\(\{ error: "Admins only" \}, 403\);\s+const agent/, "only an admin starts an agent");
  assert.match(h, /JSON\.stringify\(\{ ref: "main" \}\)/, "always main, never a branch from the request");
  assert.match(h, /Object\.hasOwn\(AGENT_WORKFLOWS, agent\)/, "an agent by name, never a file from the request");
  assert.match(h, /if \(now\?\.running\) return json\(\{ error: "It is already running"/);
  assert.ok(!/BOM_AGENT_GITHUB_TOKEN[^\n]*json\(/.test(h.replace(/length < 20\)[^\n]*/, "")), "the token is never sent back");

  const win = { PortalAPI: {}, fetch: () => {} };
  new Function("window", "document", readFileSync(new URL("../assets/bom-test-agent.js", import.meta.url), "utf8"))(win, {});
  const { agentButton } = win.PortalBomTest; const fix = ["Start a fix run", "bom-fix-agent.yml", false, "fix", "Fix run"];
  const idle = { configured: true, can_start: true, agents: { fix: { running: false } } };
  assert.equal(agentButton(fix, null).kind, "link");
  assert.equal(agentButton(fix, { configured: false }).kind, "link");
  assert.match(agentButton(fix, { configured: false }).href, /actions\/workflows\/bom-fix-agent\.yml$/);
  assert.equal(agentButton(fix, { ...idle, can_start: false }).kind, "link", "someone who may not start gets the link");
  assert.equal(agentButton(fix, idle).kind, "start");
  assert.equal(agentButton(fix, idle, 1000, 5000).kind, "starting");
  assert.equal(agentButton(fix, idle, 1000, 1000 + 91000).kind, "start", "a start GitHub never showed is offered again");
  const run = agentButton(fix, { ...idle, agents: { fix: { running: true, url: "https://github.com/o/r/actions/runs/2" } } });
  assert.deepEqual([run.kind, run.label, run.href], ["running", "Fix run running", "https://github.com/o/r/actions/runs/2"]);
});

test("every finding says whose move it is and what closes it", async () => {
  const { readFileSync } = await import("node:fs");
  const win = { PortalAPI: {}, fetch: () => {} };
  new Function("window", "document", readFileSync(new URL("../assets/bom-test-agent.js", import.meta.url), "utf8"))(win, {});
  const { nextAction } = win.PortalBomTest; const PR = (n) => `https://github.com/o/r/pull/${n}`;
  const g = (id, track, group = "Replace everywhere") => ({ id, group, track });
  const done = (n, review = "none", more = {}) => ({ fix: { state: "done", pull_url: PR(n) }, review: { state: review, reasons: [] }, merged: false, deployed: false, ...more });
  const open = { open: new Set([74, 78, 79]) };
  assert.deepEqual(nextAction(g("s:1", { fix: { state: "none" } }), open), { who: "Agent", text: "", act: { agent: "fix" } });
  assert.deepEqual(nextAction(g("s:2", done(79)), open).act, { agent: "review" });
  // In advise the rejected pull request stays open, and the fix agent skips a case with an open pull request.
  assert.deepEqual(nextAction(g("s:3", done(74, "rejected")), open), { who: "You", text: "Close #74, then start a fix run", act: { href: PR(74) } });
  assert.deepEqual(nextAction(g("s:3", done(74, "rejected")), { open: new Set() }).act, { agent: "fix" }, "closed: the fix agent tries again");
  assert.match(nextAction(g("s:4", done(78, "needs_matte")), open).text, /^Decide on #78$/);
  assert.match(nextAction(g("s:5", done(78, "approved")), open).text, /^Merge #78$/);
  assert.equal(nextAction(g("s:6", done(76, "merged", { merged: true })), open).text, "Deploy, then mark as deployed");
  assert.deepEqual(nextAction(g("s:7", done(76, "merged", { merged: true, deployed: true })), open).act, { agent: "test" }, "only the next test run closes a finding");
  assert.equal(nextAction(g("s:8", { fix: { state: "working" } }), open), null, "nobody's move while the fix agent works");
  assert.equal(nextAction(g("s:9", { fix: { state: "failed" } }), open).who, "Developer");
  assert.equal(nextAction(g("fresh:usable", { fix: { state: "none" } }, "Fresh database"), open).who, "You");
  // Live data closes in the Gateway: each finding names the tab that repairs it.
  const data = { fix: { state: "data" } };
  assert.deepEqual(nextAction(g("data:keys:missing_variant", data, "Live data"), open).act, { tab: "Variants" });
  for (const id of ["data:keys:missing_or_inactive_mapping", "data:check:variant_drift", "data:check:identical"]) assert.deepEqual(nextAction(g(id, data, "Live data"), open).act, { tab: "VALCYRA Studio BOM Link" }, id);
  assert.equal(nextAction(g("data:new", data, "Live data"), open).act, null);
  const app = readFileSync(new URL("../assets/app.js", import.meta.url), "utf8");
  for (const tab of ["VALCYRA Studio BOM Link", "Variants"]) assert.ok(app.includes(`label: "${tab}"`), `Product BOM has the tab ${tab}`);
});

test("an admin check is read as the gate of the action it stands under", () => {
  const by = Object.fromEntries(discover(ROOT).actions.map((a) => [a.name, a.gate]));
  assert.equal(by.getBomTestRun, "rushroom", "a read for all Rushroom staff (docs/BOM_TEST_AGENT.md), not admin");
  assert.equal(by.listBomTestRuns, "rushroom");
  assert.ok(Object.values(by).filter((x) => x === "admin").length >= 2, "real admin actions are still found");
});
