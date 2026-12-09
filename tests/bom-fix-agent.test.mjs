// The BOM fix agent's guardrails (tools/bom-fix-agent/guard.mjs, docs/BOM_FIX_AGENT.md).
// Every rule that keeps the fixer inside its lane is held here.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fixAnswer, parseFixReport } from "../supabase/functions/_shared/bom-test-core.mjs";
import { LIMITS, brief, checkDiff, classifyGap, newTestFailures, pickCases, verdict } from "../tools/bom-fix-agent/guard.mjs";

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const gap = (id, extra = {}) => ({ id, status: "fail", title: id, expected: "refused", actual: "200", severity: "high", group: "Retire and restore", scenario: "Delete a part", ...extra });
const pass = (id) => ({ id, status: "pass", title: id });
const rep = (results, inv = {}) => ({ run: { status: "done" }, results, inventory: { actions: Array(5).fill({}), kinds: [], db_functions: Array(3).fill({}), triggers: Array(2).fill({}), ...inv } });
const file = (path, extra = {}) => ({ path, status: "M", added: 3, removed: 1, addedLines: [], ...extra });

test("only gaps in the code are the fix agent's: live data, a stopped run and a broken recipe are a person's", () => {
  assert.equal(classifyGap(gap("delete.part:1")).kind, "code");
  assert.equal(classifyGap(gap("data:keys:missing_variant", { group: "Live data" })).kind, "data");
  assert.equal(classifyGap(gap("run:failed")).kind, "broken_run");
  assert.equal(classifyGap(gap("delete.part:crash")).kind, "recipe");
  assert.equal(classifyGap({ id: "x", status: "uncovered" }).kind, "not_a_gap");
});

test("gaps become cases by scenario, worst first, at most LIMITS.maxCasesPerRun, never from a run that did not finish", () => {
  const results = [gap("a:1", { scenario: "A", severity: "medium" }), gap("b:1", { scenario: "B", severity: "critical" }), gap("b:2", { scenario: "B" }), gap("c:1", { scenario: "C" }), gap("d:1", { scenario: "D" }), gap("data:x", { group: "Live data", scenario: null })];
  const p = pickCases(rep(results));
  assert.equal(p.cases.length, LIMITS.maxCasesPerRun);
  assert.equal(p.cases[0].title, "B"); assert.equal(p.cases[0].gaps.length, 2); assert.equal(p.cases[0].severity, "critical");
  assert.ok(p.left.some((l) => l.id === "data:x")); assert.ok(p.left.some((l) => /at most/.test(l.why)));
  assert.equal(pickCases({ run: { status: "failed" }, results }).cases.length, 0);
  assert.equal(pickCases(rep(results), { skipKeys: [p.cases[0].key] }).cases[0].title, "C");
});

test("the fixer may not touch the judge, itself, workflows, settings, sign-in or tenancy", () => {
  for (const p of ["tools/bom-test-agent/scenarios.mjs", "tools/bom-fix-agent/guard.mjs", "tests/bom-test-agent.test.mjs", "tests/bom-fix-agent.test.mjs", ".github/workflows/test.yml", "netlify.toml", "package.json", "assets/config.js", "supabase/functions/_shared/tenant.ts", "supabase/functions/_shared/auth.ts", "supabase/functions/portal-ai/index.ts", "README.md"]) {
    const r = checkDiff([file(p)]);
    assert.equal(r.ok, false, p); assert.equal(r.violations[0].revert, true, p);
  }
  for (const p of ["supabase/functions/portal-api/index.ts", "supabase/functions/_shared/bom-impact-core.mjs", "assets/app.js", "docs/BOM_IMPACT.md", "tests/bom-impact.test.mjs", "index.html", "CLAUDE.md"]) assert.equal(checkDiff([file(p)]).ok, true, p);
});

test("migrations: only a new one, only with the number handed out, never editing one that exists", () => {
  assert.equal(checkDiff([file("supabase/migrations/0101_guard.sql", { status: "A" })], { migrationNumber: "0101" }).ok, true);
  assert.equal(checkDiff([file("supabase/migrations/0102_guard.sql", { status: "A" })], { migrationNumber: "0101" }).ok, false);
  assert.equal(checkDiff([file("supabase/migrations/0083_retire.sql")]).ok, false);
  assert.equal(checkDiff([file("supabase/migrations/0083_retire.sql", { status: "D" })]).ok, false);
});

test("a migration never drops, empties, switches off a rule, bypasses a lock or changes BOM rows", () => {
  const bad = ["DROP TABLE bom_edges;", "truncate bom_components", "ALTER TABLE bom_edges DISABLE ROW LEVEL SECURITY;", "alter table bom_edges disable trigger all;", "DROP TRIGGER bom_edges_sync ON bom_edges;", "SET LOCAL app.name_lock = 'off';", "set local app.variant_sync to 'off';", "DELETE FROM bom_edges WHERE child_id IS NULL;", "  update planner_mappings set is_active = false;", "set session_replication_role = replica;", "DROP POLICY deny ON bom_edges;"];
  for (const line of bad) { const r = checkDiff([file("supabase/migrations/0101_x.sql", { status: "A", addedLines: [line] })], { migrationNumber: "0101" }); assert.equal(r.ok, false, line); assert.equal(r.violations[0].revert, false, line); }
  const fine = ["CREATE OR REPLACE FUNCTION bom_guard_delete() RETURNS trigger AS $$", "CREATE TRIGGER bom_components_no_delete BEFORE DELETE ON bom_components", "  IF EXISTS (SELECT 1 FROM bom_edges WHERE child_id = OLD.id) THEN RAISE EXCEPTION 'BOM_RULE: in use'; END IF;", "INSERT INTO organizations (id, name) VALUES ('x', 'y') ON CONFLICT DO NOTHING;"];
  assert.equal(checkDiff([file("supabase/migrations/0101_x.sql", { status: "A", addedLines: fine })], { migrationNumber: "0101" }).ok, true);
});

test("code never names a secret, runs a process or builds code from text; a test is never skipped or removed", () => {
  for (const line of ['const k = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");', "eval(body.code)", "new Function(src)()", "new Deno.Command('sh')"]) assert.equal(checkDiff([file("supabase/functions/portal-api/index.ts", { addedLines: [line] })]).ok, false, line);
  assert.equal(checkDiff([file("tests/bom-impact.test.mjs", { addedLines: ['test.skip("x", () => {});'] })]).ok, false);
  assert.equal(checkDiff([file("tests/bom-impact.test.mjs", { addedLines: ['test("x", { skip: true }, () => {});'] })]).ok, false);
  assert.equal(checkDiff([file("tests/bom-impact.test.mjs", { status: "D" })]).ok, false);
  assert.equal(checkDiff([file("tests/bom-impact.test.mjs", { testsBefore: 12, testsAfter: 11 })]).ok, false);
  assert.equal(checkDiff([file("tests/bom-impact.test.mjs", { testsBefore: 12, testsAfter: 13 })]).ok, true);
});

test("a fix is small: over the file or line limit the whole round is discarded", () => {
  const many = Array.from({ length: LIMITS.maxFilesChanged + 1 }, (_, i) => file(`docs/a${i}.md`));
  assert.equal(checkDiff(many).violations.at(-1).revert, false);
  assert.equal(checkDiff([file("assets/app.js", { added: LIMITS.maxLinesChanged, removed: 1 })]).ok, false);
});

test("a fix counts only on the test agent's word: every gap closed, nothing broken, nothing new, nothing removed", () => {
  const cs = { gaps: [gap("d:1"), gap("d:2")] };
  const before = rep([gap("d:1"), gap("d:2"), pass("p:1"), pass("p:2"), gap("data:x")]);
  assert.equal(verdict(before, rep([pass("d:1"), pass("d:2"), pass("p:1"), pass("p:2"), gap("data:x")]), cs).accepted, true);
  const half = verdict(before, rep([pass("d:1"), gap("d:2"), pass("p:1"), pass("p:2")]), cs);
  assert.equal(half.accepted, false); assert.equal(half.still.length, 1);
  const broke = verdict(before, rep([pass("d:1"), pass("d:2"), gap("p:1"), pass("p:2")]), cs);
  assert.equal(broke.accepted, false); assert.equal(broke.regressions[0].id, "p:1");
  assert.equal(verdict(before, rep([pass("d:1"), pass("d:2"), pass("p:2")]), cs).regressions[0].actual, "the check did not run any more");
  assert.equal(verdict(before, rep([pass("d:1"), pass("p:1"), pass("p:2")]), cs).accepted, false, "a gap whose check vanished is not closed");
  assert.equal(verdict(before, rep([pass("d:1"), pass("d:2"), pass("p:1"), pass("p:2"), gap("new:1")]), cs).fresh.length, 1);
  assert.equal(verdict(before, rep([pass("d:1"), pass("d:2"), pass("p:1"), pass("p:2")], { actions: Array(4).fill({}) }), cs).accepted, false, "an action was removed");
  assert.equal(verdict(before, { run: { status: "failed", phase: "Stopped" }, results: [] }, cs).accepted, false);
  assert.deepEqual(newTestFailures(["a", "b"], ["a", "c"]), ["c"]);
});

test("the brief tells the fixer the gap, the rules and, after a refusal, the test agent's own words", () => {
  const cs = { gaps: [gap("d:1", { source: "docs/BOM_CONSISTENCY.md", fix: "Refuse in the server" })] };
  const b1 = brief(cs, { round: 1, migrationNumber: "0101" });
  assert.match(b1, /expected: refused/); assert.match(b1, /0101_<what>\.sql/); assert.match(b1, /tools\/bom-test-agent/); assert.doesNotMatch(b1, /last round/);
  const b2 = brief(cs, { round: 2, migrationNumber: "0101", feedback: { reasons: ["1 of the 1 gaps are still open"], still: [{ title: "d:1", expected: "refused", actual: "200" }], regressions: [], fresh: [], violations: [{ path: "tools/bom-test-agent/scenarios.mjs", why: "the judge" }], tests: ["cache v545"] } });
  assert.match(b2, /was not accepted/); assert.match(b2, /Refused by the guardrails/); assert.match(b2, /cache v545/);
});

test("the runner: the fixer gets no keys, the judge's runs are not posted, pull requests are drafts, nothing merges or deploys", () => {
  const src = read("tools/bom-fix-agent/run.mjs");
  assert.match(src, /const env = \{ PATH: process\.env\.PATH, HOME: process\.env\.HOME/, "the fixer's environment is built from nothing, not copied");
  const fixerEnv = src.slice(src.indexOf("function fixer("), src.indexOf("function putBack("));
  assert.doesNotMatch(fixerEnv, /BOM_TEST_AGENT_KEY|GH_TOKEN|GITHUB_TOKEN|SUPABASE/);
  assert.match(src, /"-F", "draft=true"/);
  assert.doesNotMatch(src, /\/merge\b|supabase (db|functions)|auto_merge/);
  assert.match(src, /BOM_FIX_AGENT.*off/);
  const wf = read(".github/workflows/bom-fix-agent.yml");
  assert.match(wf, /vars\.BOM_FIX_AGENT != 'off'/); assert.doesNotMatch(wf, /SUPABASE_ACCESS_TOKEN|supabase (db|functions)/);
  assert.match(wf, /persist-credentials: false/, "no token on disk for the fixer to find");
  // Matte 2026-12-09: every agent starts from its button only.
  for (const name of ["bom-test-agent", "bom-fix-agent", "bom-review-agent"]) {
    const w = read(`.github/workflows/${name}.yml`);
    assert.match(w, /\n  workflow_dispatch:/, name);
    assert.doesNotMatch(w, /\n  (pull_request|push|schedule|workflow_run):/, `${name} starts only by hand`);
  }
});

test("the Gateway keeps only a clean fix report, and the page gets only what waits for someone", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  assert.match(parseFixReport({ run_id: "x" }).error, /uuid/);
  assert.match(parseFixReport({ run_id: id, cases: [{ key: "k", title: "t", status: "merged" }] }).error, /known status/);
  const p = parseFixReport({ run_id: id, run: { status: "done", url: "javascript:x", dry: false }, left: [{ id: "d", title: "x", why: "y" }], cases: [
    { key: "a", title: "A", status: "fixed", pull_url: "https://github.com/o/r/pull/7", round: 2, gaps: 4, severity: "critical" },
    { key: "b", title: "B", status: "fixed", pull_url: "https://evil.example/pull/7" },
    { key: "c", title: "C", status: "needs_person", why: "not repaired in 3 rounds" }, { key: "d", title: "D", status: "judging", round: 1 }] });
  assert.equal(p.row.run_url, null); assert.equal(p.row.cases[1].pull_url, null, "only a GitHub pull request link is kept");
  const a = fixAnswer({ id, heartbeat_at: new Date().toISOString(), ...p.row });
  assert.deepEqual(a.review.map((c) => c.title), ["A"]); assert.deepEqual(a.needs_person.map((c) => c.title), ["C"]); assert.equal(a.working.length, 0, "a finished run is not working");
  assert.equal(fixAnswer({ id, heartbeat_at: new Date().toISOString(), ...p.row, status: "running" }).working[0].title, "D");
  assert.equal(fixAnswer(null), null);
  const h = read("supabase/functions/portal-api/handlers/bom-test.ts");
  assert.match(h, /BOM_TEST_AGENT_ACTIONS = new Set\(\[[^\]]*"reportBomFixRun"/, "the fix report takes the agent's key, not a session");
  assert.match(read("supabase/functions/_shared/tenant.ts"), /"bom_fix_runs"/);
  assert.match(read("assets/bom-test-agent.js"), /Review the fix/);
});
