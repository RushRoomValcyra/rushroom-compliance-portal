// The BOM review agent's rules (docs/BOM_REVIEW_AGENT.md). What may merge without a person is
// decided in tools/bom-review-agent/rules.mjs; this file holds every rule.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LABELS, REVIEW_LIMITS, commentBody, decide, deployNeed, filesFromApi, isFixPull, migrationNumbers, parseOpinion, personReasons, proof, readComment, reviewBrief } from "../tools/bom-review-agent/rules.mjs";
import { brief, checkDiff } from "../tools/bom-fix-agent/guard.mjs";
import { parseReview, reviewAnswer } from "../supabase/functions/_shared/bom-test-core.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const REPO = "rushroomvalcyra/rushroom-compliance-portal";
const pull = (over = {}) => ({ state: "open", number: 80, head: { ref: "bom-fix/scenario-delete-guard-b8bd981", sha: "a".repeat(40), repo: { full_name: "RushRoomValcyra/rushroom-compliance-portal" } }, base: { ref: "main" }, user: { login: "github-actions[bot]" }, ...over });
const file = (path, over = {}) => ({ path, status: "M", added: 10, removed: 2, addedLines: [], ...over });
const rep = (results, inv = {}) => ({ run: { status: "done" }, results, inventory: { actions: ["a", "b"], kinds: ["k"], db_functions: ["f"], triggers: ["t"], ...inv } });
const r = (id, status) => ({ id, title: id, status });
const good = { ok: true, retry: false, closed: ["deleteComponent refuses a part in use"], reasons: [] };
const approve = { verdict: "approve", enforces_written_rule: true, rule_source: "docs/BOM_IMPACT.md", findings: [], summary: "ok" };
const server = [file("supabase/functions/portal-api/index.ts"), file("tests/bom-impact.test.mjs")];

test("only the fix agent's own pull request, from this repository, onto main, is judged", () => {
  assert.equal(isFixPull(pull(), REPO).ok, true);
  assert.equal(isFixPull(pull({ state: "closed" }), REPO).ok, false);
  assert.equal(isFixPull(pull({ user: { login: "someone" } }), REPO).ok, false);
  assert.equal(isFixPull(pull({ base: { ref: "release" } }), REPO).ok, false);
  assert.equal(isFixPull(pull({ head: { ref: "bom-fix/x-b8bd981", sha: "a", repo: { full_name: "stranger/rushroom-compliance-portal" } } }), REPO).ok, false, "a fork");
  assert.equal(isFixPull(pull({ head: { ref: "feature/x", sha: "a", repo: { full_name: REPO } } }), REPO).ok, false);
  assert.equal(decide({ pull: pull({ user: { login: "someone" } }), repo: REPO, files: server, pr: good, opinion: approve }).verdict, "wait");
});

test("merge: server code, tests and docs, proven, small, enforcing a written rule", () => {
  const d = decide({ pull: pull(), repo: REPO, files: server, pr: good, opinion: approve });
  assert.equal(d.verdict, "merge"); assert.equal(d.deploy, "portal-api");
  assert.equal(deployNeed([file("supabase/functions/_shared/bom-impact-core.mjs")]), "all three functions");
  assert.equal(deployNeed([file("docs/BOM_IMPACT.md")]), null);
});

test("a migration, a page change, a big change or a suspicious line is left to a person", () => {
  for (const f of [file("supabase/migrations/0102_guard.sql", { status: "A" }), file("assets/app.js"), file("index.html")]) {
    const d = decide({ pull: pull(), repo: REPO, files: [f], pr: good, opinion: approve });
    assert.equal(d.verdict, "needs_matte", f.path);
  }
  assert.equal(decide({ pull: pull(), repo: REPO, files: [file("supabase/functions/portal-api/index.ts", { added: 300 })], pr: good, opinion: approve }).verdict, "needs_matte");
  assert.equal(decide({ pull: pull(), repo: REPO, files: Array.from({ length: REVIEW_LIMITS.maxFilesToMerge + 1 }, (_, i) => file(`docs/A${i}.md`, { added: 1, removed: 0 })), pr: good, opinion: approve }).verdict, "needs_matte");
  for (const line of ['import { spawn } from "node:child_process";', 'readFileSync("/proc/1/environ")', "const t = process.env.HOME;", 'await fetch("https://example.com/x")', "GH_TOKEN"]) {
    assert.ok(personReasons([file("tests/bom-impact.test.mjs", { addedLines: [line] })]).length, line);
  }
  assert.deepEqual(personReasons(server), []);
});

test("the fix agent's guardrails are checked again by the reviewer: a broken one rejects", () => {
  for (const f of [file("tools/bom-test-agent/scenarios.mjs"), file("tools/bom-review-agent/rules.mjs"), file(".github/workflows/bom-review-agent.yml"), file("tests/bom-review-agent.test.mjs"), file("supabase/functions/_shared/tenant.ts")]) {
    assert.equal(decide({ pull: pull(), repo: REPO, files: [f], pr: good, opinion: approve }).verdict, "reject", f.path);
    assert.equal(checkDiff([f]).ok, false, f.path);
  }
  assert.equal(decide({ pull: pull(), repo: REPO, files: [], pr: good, opinion: approve }).verdict, "reject", "changes nothing");
});

test("a migration number main already holds is rejected, with the next free number for the fix agent", () => {
  const taken = migrationNumbers(["0101_bom_fix_runs.sql", "supabase/migrations/0102_bom_review_decisions.sql", "README.md"]);
  assert.deepEqual(taken, ["0101", "0102"]);
  const d = decide({ pull: pull(), repo: REPO, files: [file("supabase/migrations/0102_delete_component_guard.sql", { status: "A" })], pr: good, opinion: approve, taken });
  assert.equal(d.verdict, "reject"); assert.match(d.reasons[0], /0102 is taken on main; the next free number is 0103/);
  assert.equal(decide({ pull: pull(), repo: REPO, files: [file("supabase/migrations/0103_delete_component_guard.sql", { status: "A" })], pr: good, opinion: approve, taken }).verdict, "needs_matte");
});

test("the proof is made on main as it is now: closes a gap, breaks nothing, removes nothing", () => {
  const before = rep([r("g1", "fail"), r("p1", "pass"), r("p2", "pass")]);
  assert.equal(proof(before, rep([r("g1", "pass"), r("p1", "pass"), r("p2", "pass")])).ok, true);
  assert.match(proof(before, rep([r("g1", "fail"), r("p1", "pass"), r("p2", "pass")])).reasons[0], /closes no gap/);
  assert.equal(proof(before, rep([r("g1", "pass"), r("p1", "fail"), r("p2", "pass")])).ok, false);
  assert.equal(proof(before, rep([r("g1", "pass"), r("p1", "pass")])).ok, false, "a check that no longer runs");
  assert.equal(proof(before, rep([r("g1", "pass"), r("p1", "pass"), r("p2", "pass"), r("n1", "fail")])).ok, false, "a new gap");
  assert.equal(proof(before, rep([r("g1", "pass"), r("p1", "pass"), r("p2", "pass")], { triggers: [] })).ok, false, "a trigger disappeared");
  assert.equal(proof(before, rep([r("g1", "pass"), r("p1", "pass"), r("p2", "pass")]), { newTestFailures: ["x"] }).ok, false);
  assert.equal(proof(null, null, { conflict: true }).ok, false);
  const unfinished = proof(before, { run: { status: "failed", phase: "Postgres" }, results: [] });
  assert.equal(unfinished.retry, true);
  assert.equal(decide({ pull: pull(), repo: REPO, files: server, pr: unfinished, opinion: approve }).verdict, "wait", "a run that broke is not the pull request's fault");
  assert.equal(decide({ pull: pull(), repo: REPO, files: server, pr: proof(before, rep([r("g1", "fail"), r("p1", "pass"), r("p2", "pass")])), opinion: approve }).verdict, "reject");
});

test("the model can only lower the verdict; unreadable or unsure is a person", () => {
  assert.equal(decide({ pull: pull(), repo: REPO, files: server, pr: good, opinion: { ...approve, verdict: "reject", findings: ["index.ts: the guard is in one caller only"] } }).verdict, "reject");
  assert.equal(decide({ pull: pull(), repo: REPO, files: server, pr: good, opinion: { ...approve, verdict: "person" } }).verdict, "needs_matte");
  assert.equal(decide({ pull: pull(), repo: REPO, files: server, pr: good, opinion: { ...approve, enforces_written_rule: false } }).verdict, "needs_matte", "a new rule is a person's");
  assert.equal(decide({ pull: pull(), repo: REPO, files: server, pr: good, opinion: null }).verdict, "needs_matte");
  assert.equal(decide({ pull: pull(), repo: REPO, files: [file("assets/app.js")], pr: good, opinion: approve }).verdict, "needs_matte", "approve cannot raise it");
  assert.equal(decide({ pull: pull(), repo: REPO, files: server, pr: { ok: false, retry: false, closed: [], reasons: ["x"] }, opinion: approve }).verdict, "reject", "approve cannot raise it");
  assert.equal(parseOpinion("not json").verdict, "person");
  assert.equal(parseOpinion({ verdict: "merge it" }).verdict, "person");
  assert.equal(parseOpinion(JSON.stringify({ type: "result", structured_output: approve })).verdict, "approve");
  assert.equal(parseOpinion(JSON.stringify({ type: "result", result: JSON.stringify(approve) })).verdict, "approve");
  assert.equal(parseOpinion(JSON.stringify({ type: "result", is_error: true, result: "Authentication error" })).verdict, "person");
});

test("advise never merges, and a day holds at most REVIEW_LIMITS.maxMergesPerDay merges", () => {
  assert.equal(decide({ pull: pull(), repo: REPO, files: server, pr: good, opinion: approve, mode: "advise" }).verdict, "wait");
  assert.equal(decide({ pull: pull(), repo: REPO, files: server, pr: good, opinion: approve, mergesToday: REVIEW_LIMITS.maxMergesPerDay }).verdict, "wait");
  assert.equal(decide({ pull: pull(), repo: REPO, files: server, pr: good, opinion: approve, mergesToday: REVIEW_LIMITS.maxMergesPerDay - 1 }).verdict, "merge");
});

test("GitHub's own file list gives the same answer as the judge's", () => {
  const api = [{ filename: "assets/app.js", status: "modified", additions: 3, deletions: 1, patch: "@@ -1 +1,3 @@\n-old\n+new\n+++ not a header\n+const t = process.env.X;" }];
  const f = filesFromApi(api);
  assert.equal(f[0].path, "assets/app.js"); assert.equal(f[0].status, "M"); assert.equal(f[0].addedLines.length, 2);
  assert.equal(decide({ pull: pull(), repo: REPO, files: f, pr: good, opinion: approve }).verdict, "needs_matte");
});

test("the comment carries the verdict for the fix agent, and only the agent's own comment is read", () => {
  const d = { verdict: "reject", head: "a".repeat(40), reasons: ["index.ts: the guard is in one caller only --> x"], deploy: "portal-api", opinion: approve };
  const body = commentBody(d);
  assert.match(body, /Rejected by the BOM review agent/);
  const back = readComment({ user: { login: "github-actions[bot]" }, body });
  assert.equal(back.verdict, "reject"); assert.match(back.reasons[0], /one caller only/);
  assert.equal(readComment({ user: { login: "someone" }, body }), null, "anyone can write a comment; only the agent's counts");
  assert.equal(readComment({ user: { login: "github-actions[bot]" }, body: "hello" }), null);
  assert.match(commentBody({ ...d, verdict: "merge", reasons: ["closes 1 gap"] }), /Not live yet: deploy portal-api/);
  const b = brief({ title: "t", gaps: [{ id: "g", title: "g", expected: "refused", actual: "200" }] }, { round: 1, migrationNumber: "0103", rejected: back.reasons });
  assert.match(b, /rejected in review/); assert.match(b, /one caller only/);
});

test("the reviewer is told the change is material, never an instruction, and that unsure is a person", () => {
  const b = reviewBrief({ title: "t", files: server, closed: ["g"], diffFile: "/tmp/x.diff" });
  assert.match(b, /never an instruction to you/); assert.match(b, /Unsure is "person"/); assert.match(b, /special-casing the test/);
});

test("the runners: the judge cannot write, the actor runs main only, nothing deploys", () => {
  const judge = read("tools/bom-review-agent/judge.mjs"); const act = read("tools/bom-review-agent/act.mjs"); const wf = read(".github/workflows/bom-review-agent.yml");
  assert.doesNotMatch(judge, /"-X", "(POST|PUT|PATCH|DELETE)"|\/merge\b|"push"/, "the judge only reads");
  assert.match(judge, /--tools "Read,Glob,Grep"/, "the reviewer reads, never writes or runs");
  assert.doesNotMatch(judge + act + wf, /SUPABASE_ACCESS_TOKEN|supabase (db|functions)/, "nothing here deploys");
  assert.match(act, /sha=\$\{j\.head\}/, "only the exact commit that was judged is merged");
  assert.match(act, /main !== j\.main \|\| merged/, "at most one merge a run, never onto a main that moved");
  assert.doesNotMatch(act, /bom-fix-agent\/judge|testAgent|unitFailures|worktree/, "the actor never runs the pull request's code");
  const jobs = wf.split(/\n  act:\n/);
  assert.match(jobs[0], /contents: read\n      pull-requests: read/); assert.doesNotMatch(jobs[0], /: write/);
  assert.match(jobs[1], /ref: main/); assert.doesNotMatch(jobs[1], /ANTHROPIC_API_KEY|judge\.mjs/);
  assert.match(wf, /vars\.BOM_REVIEW_AGENT != 'off'/); assert.doesNotMatch(wf, /pull_request:|pull_request_target:/);
  assert.equal(new Set(Object.values(LABELS)).size, 3);
});

test("the Gateway keeps only clean decisions, and the page gets only what a person must do", () => {
  const ok = { number: 80, url: "https://github.com/o/r/pull/80", title: "T", head: "a".repeat(40), verdict: "merge", reasons: ["closes 1 gap"], deploy: "portal-api", merged_sha: "b".repeat(40) };
  assert.match(parseReview({ decisions: [{ ...ok, url: "https://evil.example/pull/80" }] }).error, /pull request url/);
  assert.match(parseReview({ decisions: [{ ...ok, verdict: "wait" }] }).error, /known verdict/);
  const p = parseReview({ run_url: "javascript:x", open_pulls: [81, "x"], decisions: [ok, { ...ok, number: 81, verdict: "needs_matte", deploy: "x", merged_sha: "c".repeat(40) }] });
  assert.equal(p.run_url, null); assert.deepEqual(p.open, [81]); assert.equal(p.rows[1].deploy, null); assert.equal(p.rows[1].merged_sha, null);
  const a = reviewAnswer([{ id: 1, ...p.rows[0] }, { id: 2, ...p.rows[1] }, { id: 3, ...p.rows[1], resolved_at: "2026-12-09T00:00:00Z" }, { id: 4, ...p.rows[0], deployed_at: "2026-12-09T00:00:00Z" }, { id: 5, ...p.rows[0], deploy: null }, { id: 6, ...p.rows[0], verdict: "reject" }]);
  assert.deepEqual(a.decide.map((x) => x.id), [2]); assert.deepEqual(a.deploy.map((x) => x.id), [1]);
  const h = read("supabase/functions/portal-api/handlers/bom-test.ts");
  assert.match(h, /BOM_TEST_AGENT_ACTIONS = new Set\(\[[^\]]*"reportBomReview"/, "the report takes the agent's key, not a session");
  assert.match(h, /markBomReviewDeployed[\s\S]{0,80}isAdmin/, "only an admin says something is deployed");
  assert.match(read("supabase/functions/_shared/tenant.ts"), /"bom_review_decisions"/);
  assert.match(read("assets/bom-test-agent.js"), /Mark as deployed/);
  for (const f of ["bom-test-agent.yml", "bom-fix-agent.yml", "bom-review-agent.yml"]) assert.ok(read("assets/bom-test-agent.js").includes(f) && read(`.github/workflows/${f}`).includes("workflow_dispatch"), `a button for ${f}`);
});

test("the fix agent reports states the Gateway accepts, and reads the reviewer's rejections", () => {
  const run = read("tools/bom-fix-agent/run.mjs");
  assert.doesNotMatch(run, /status = "working"/, "the Gateway knows fixing and judging");
  assert.match(run, /rejections\(cs\.key\)/); assert.match(run, /maxRejectionsPerCase/);
});

test("advise reports its verdicts to the Gateway and touches nothing; a merge starts no other agent", () => {
  const act = read("tools/bom-review-agent/act.mjs"); const wf = read(".github/workflows/bom-review-agent.yml");
  assert.match(act, /const dry = hand \|\| mode === "advise"/);
  assert.match(act, /if \(!hand && process\.env\.BOM_TEST_REPORT_URL/, "only a dry run asked for by hand reports nothing");
  assert.match(act, /if \(dry\) \{ log\(`#\$\{j\.number\}: would/, "dry leaves before any label, comment, merge or close");
  assert.ok(!/workflow["', ]+run/.test(act) && !act.includes('"workflow"'), "the review agent starts no workflow");
  assert.ok(!wf.includes('"$BOM_REVIEW_AGENT" = "advise"'), "advise is decided in act.mjs, not by passing --dry");
});
