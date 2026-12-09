#!/usr/bin/env node
// The BOM fix agent (docs/BOM_FIX_AGENT.md). Works together with the BOM test agent.
//
//   node tools/bom-fix-agent/run.mjs --snapshot rows.json [--baseline report.json] [--only regex]
//                                     [--max 3] [--dry] [--out dir]
//
// 1. The test agent runs on the code as it is (the baseline), on a throwaway Gateway.
// 2. guard.mjs picks the gaps that are in the code (never live data), worst first.
// 3. Per gap, in its own git worktree and branch: the fixer (a model; BOM_FIX_CMD) changes the
//    code, guard.mjs checks what it touched, the unit tests and the test agent run again, and
//    guard.mjs reads the verdict. Not accepted: the fixer gets the test agent's words back and
//    tries again, at most LIMITS.maxRoundsPerCase times. Then a person takes over.
// 4. An accepted fix becomes a DRAFT pull request. This agent never merges, never deploys and
//    never reaches the hosted database: it has no credentials for any of that.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { LIMITS, brief, checkDiff, newTestFailures, pickCases, slug, verdict } from "./guard.mjs";
import { fixReportMarkdown, pullBody } from "./report.mjs";
import { changedFiles, git, testAgent, tryGit, unitFailures } from "./judge.mjs";
import { LABELS, REVIEW_LIMITS, readComment } from "../bom-review-agent/rules.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const arg = (name, fallback = null) => { const i = process.argv.indexOf(`--${name}`); return i > -1 ? (process.argv[i + 1] ?? true) : fallback; };
const flag = (name) => process.argv.includes(`--${name}`);
const out = resolve(arg("out", join(REPO, "tools/bom-fix-agent/out")));
const dry = flag("dry");
const started = Date.now();
const deadline = started + LIMITS.minutesPerRun * 60_000;
const work = mkdtempSync(join(tmpdir(), "bom-fix-"));
const log = (m) => console.log(`[fix] ${m}`);

const run = { id: process.env.BOM_FIX_RUN_ID || randomUUID(), status: "running", phase: "Starting", started_at: new Date().toISOString(), finished_at: null,
  commit: tryGit(REPO, "rev-parse", "HEAD"), url: process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : null, dry };
const state = { run, cases: [], left: [] };

// ---- Live reporting: the same page as the test agent --------------------------------------
const reportUrl = process.env.BOM_TEST_REPORT_URL; const reportKey = process.env.BOM_TEST_AGENT_KEY;
async function report() {
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "fix-report.json"), JSON.stringify(state, null, 1));
  if (!reportUrl || !reportKey) return;
  try {
    const cases = state.cases.map((c) => ({ key: c.key, title: c.title, severity: c.severity, status: c.status, round: c.round, gaps: c.gaps.length, why: c.why || null, pull_url: c.pull_url || null, branch: c.pushed ? c.branch : null }));
    const r = await fetch(reportUrl, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${reportKey}` }, body: JSON.stringify({ action: "reportBomFixRun", run_id: run.id, run, cases, left: state.left.slice(0, 60) }) });
    if (!r.ok) console.error(`report: ${r.status} ${(await r.text()).slice(0, 200)}`);
  } catch (e) { console.error(`report: ${e.message}`); }
}
const phase = async (p) => { run.phase = p; log(p); await report(); };

// ---- The fixer --------------------------------------------------------------------------------
// It gets the brief and a working tree. It does not get the keys, the token or the network tools.
const DEFAULT_FIXER = `claude -p "Read the file $BOM_FIX_BRIEF and do exactly what it says." --tools "Read,Edit,Write,Glob,Grep,Bash" --allowedTools "Read" "Edit" "Write" "Glob" "Grep" "Bash(node --test:*)" "Bash(git diff:*)" "Bash(git status:*)" "Bash(git log:*)" "Bash(ls:*)" --max-budget-usd "\${BOM_FIX_BUDGET_USD:-8}"\${BOM_FIX_MODEL:+ --model "$BOM_FIX_MODEL"}`;
function fixer(dir, briefFile) {
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, LANG: process.env.LANG || "C.UTF-8", BOM_FIX_BRIEF: briefFile, CI: "1" };
  for (const k of ["ANTHROPIC_API_KEY", "BOM_FIX_BUDGET_USD", "BOM_FIX_MODEL", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE"]) if (process.env[k]) env[k] = process.env[k];
  const r = spawnSync("bash", ["-c", process.env.BOM_FIX_CMD || DEFAULT_FIXER], { cwd: dir, env, encoding: "utf8", maxBuffer: 64 << 20, timeout: LIMITS.minutesPerFixerRound * 60_000 });
  return { ok: r.status === 0, timedOut: r.error?.code === "ETIMEDOUT", tail: `${r.stdout || ""}\n${r.stderr || ""}`.trim().split("\n").slice(-15).join("\n") };
}

function putBack(dir, base, f) {
  if (f.status === "A") { tryGit(dir, "rm", "-f", "--cached", "--", f.path); try { unlinkSync(join(dir, f.path)); } catch { /* gone */ } }
  else git(dir, "checkout", base, "--", f.path);
}

// ---- GitHub: only ever a draft pull request -------------------------------------------------------
const ghRepo = process.env.GITHUB_REPOSITORY || tryGit(REPO, "remote", "get-url", "origin").replace(/^.*[:/]([^/:]+\/[^/]+?)(\.git)?$/, "$1");
function gh(...a) { return execFileSync("gh", ["api", ...a], { encoding: "utf8", env: process.env }); }
// The checkout keeps no token on disk (persist-credentials: false), so the fixer cannot read one out of .git/config.
// The token is handed to this one push only.
function pushBranch(dir, branch) {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const auth = token ? ["-c", `http.https://github.com/.extraheader=AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`] : [];
  execFileSync("git", ["-C", dir, ...auth, "push", "-q", "origin", branch], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}
function openFixPulls() {
  try { return JSON.parse(gh(`repos/${ghRepo}/pulls?state=open&per_page=100`)).filter((p) => p.head.ref.startsWith("bom-fix/")).map((p) => p.head.ref); }
  catch (e) { if (dry) return []; throw new Error(`open pull requests could not be read: ${e.message.split("\n")[0]}`); }
}

// What the review agent (docs/BOM_REVIEW_AGENT.md) said about earlier fixes for a case: its reasons go into the brief.
function rejections(key) {
  try {
    const closed = JSON.parse(gh(`repos/${ghRepo}/pulls?state=closed&base=main&per_page=100`)).filter((p) => !p.merged_at && p.head.ref.startsWith(`bom-fix/${slug(key)}-`) && (p.labels || []).some((l) => l.name === LABELS.reject));
    const reasons = closed.slice(0, 3).flatMap((p) => JSON.parse(gh(`repos/${ghRepo}/issues/${p.number}/comments?per_page=50`)).map(readComment).filter((c) => c?.verdict === "reject").flatMap((c) => c.reasons));
    return { count: closed.length, reasons };
  } catch { return { count: 0, reasons: [] }; }
}

// ---- The run ------------------------------------------------------------------------------------------
try {
  if (String(process.env.BOM_FIX_AGENT || "").toLowerCase() === "off") { run.status = "off"; throw new Error("switched off (repository variable BOM_FIX_AGENT=off)"); }
  if (git(REPO, "status", "--porcelain", "--untracked-files=no")) throw new Error("the working tree has uncommitted changes; the fix agent starts from a clean commit");
  const base = run.commit;
  let snapshot = arg("snapshot") || process.env.BOM_TEST_SNAPSHOT;
  if (!snapshot) {
    if (!process.env.BOM_TEST_SNAPSHOT_URL || !reportKey) throw new Error("no data: give --snapshot <file>, or BOM_TEST_SNAPSHOT_URL with BOM_TEST_AGENT_KEY");
    const { fetchSnapshot } = await import("../bom-test-agent/load.mjs");
    snapshot = join(work, "snapshot.json");                      // one copy for every round, so before and after are judged on the same rows
    writeFileSync(snapshot, JSON.stringify({ snapshot: await fetchSnapshot(process.env.BOM_TEST_SNAPSHOT_URL, reportKey) }), { mode: 0o600 });
  }
  snapshot = resolve(snapshot);

  await phase("The test agent runs on the code as it is");
  let before;
  if (arg("baseline")) before = JSON.parse(readFileSync(resolve(arg("baseline")), "utf8"));
  else { mkdirSync(join(work, "base"), { recursive: true }); before = testAgent(REPO, snapshot, join(work, "base"), 54339); }
  const open = openFixPulls();
  const room = Math.max(0, LIMITS.maxOpenFixPulls - open.length);
  const picked = pickCases(before, { max: Math.min(Number(arg("max", LIMITS.maxCasesPerRun)), LIMITS.maxCasesPerRun, dry ? 99 : room), only: arg("only") ? new RegExp(arg("only"), "i") : null,
    skipKeys: pickCases(before, { max: 999 }).cases.map((c) => c.key).filter((k) => open.some((ref) => ref.startsWith(`bom-fix/${slug(k)}-`))) });
  state.left = picked.left;
  if (!dry && room === 0) state.left.unshift({ id: "limit", title: "No new fixes this run", why: `${open.length} fix pull requests are waiting for review (at most ${LIMITS.maxOpenFixPulls})` });
  state.cases = picked.cases.map((c) => ({ ...c, status: "waiting", round: 0, rounds: [] }));
  for (const cs of state.cases) { const r = rejections(cs.key); cs.rejected = r.reasons;
    if (r.count >= REVIEW_LIMITS.maxRejectionsPerCase) { cs.drop = true; state.left.push({ id: cs.key, title: cs.title, why: `the review agent rejected ${r.count} fixes for this: a person takes over` }); } }
  state.cases = state.cases.filter((c) => !c.drop);
  if (!state.cases.length) { log("nothing for the fix agent to do"); }
  const baseTests = state.cases.length ? unitFailures(REPO) : [];
  const lastMigration = Math.max(...readdirSync(join(REPO, "supabase/migrations")).map((f) => Number(f.slice(0, 4)) || 0));

  for (const [i, cs] of state.cases.entries()) {
    if (Date.now() > deadline) { cs.status = "needs_person"; cs.why = `the run's time (${LIMITS.minutesPerRun} minutes) was used up before this gap`; continue; }
    cs.branch = `bom-fix/${slug(cs.key)}-${base.slice(0, 7)}`;
    cs.migration = String(lastMigration + 1 + i).padStart(4, "0");
    const dir = join(work, `case-${i}`);
    tryGit(REPO, "branch", "-D", cs.branch);
    git(REPO, "worktree", "add", "-q", "-b", cs.branch, dir, base);
    let feedback = null;
    try {
      for (let round = 1; round <= LIMITS.maxRoundsPerCase; round++) {
        cs.status = "fixing"; cs.round = round;
        await phase(`Fixing "${cs.title}", round ${round} of ${LIMITS.maxRoundsPerCase}`);
        const briefFile = join(work, `case-${i}-round-${round}.md`);
        writeFileSync(briefFile, brief(cs, { round, migrationNumber: cs.migration, feedback, rejected: cs.rejected }));
        const fx = fixer(dir, briefFile);
        const notesFile = join(dir, "FIX_NOTES.md");
        if (existsSync(notesFile)) { cs.notes = readFileSync(notesFile, "utf8").slice(0, 4000); unlinkSync(notesFile); }
        let files = changedFiles(dir, base);
        const guard = checkDiff(files, { migrationNumber: cs.migration });
        const entry = { round, fixer: fx.ok ? "finished" : fx.timedOut ? "stopped: out of time" : "stopped with an error", violations: guard.violations, files: files.map((f) => f.path) };
        cs.rounds.push(entry);
        if (guard.violations.some((v) => !v.revert)) {                // the whole round is thrown away
          git(dir, "reset", "-q", "--hard", base); git(dir, "clean", "-qfd");
          feedback = { reasons: ["the guardrails refused the change, and it was discarded"], violations: guard.violations };
          entry.verdict = feedback.reasons; continue;
        }
        for (const v of guard.violations) putBack(dir, base, files.find((f) => f.path === v.path));
        files = changedFiles(dir, base);
        if (!files.length) {
          if (cs.notes && /\?/.test(cs.notes)) { cs.status = "needs_person"; cs.why = "the fixer changed nothing and asks a question (see its notes)"; break; }
          feedback = { reasons: [fx.ok ? "nothing was changed" : `the fixer stopped before changing anything: ${fx.tail.split("\n").slice(-2).join(" ")}`], violations: guard.violations };
          entry.verdict = feedback.reasons; continue;
        }
        cs.status = "judging";
        await phase(`Judging "${cs.title}", round ${round}: unit tests and the test agent`);
        const tests = newTestFailures(baseTests, unitFailures(dir));
        const outDir = join(work, `case-${i}-after-${round}`); mkdirSync(outDir, { recursive: true });
        const after = testAgent(dir, snapshot, outDir, 54439 + i * 20 + round * 4);
        const v = verdict(before, after, cs);
        if (tests.length) v.reasons.push(`${tests.length} unit tests fail now that did not before`);
        entry.verdict = v.reasons.length ? v.reasons : ["accepted"]; entry.fixed = v.fixed.length; entry.still = v.still.length; entry.regressions = v.regressions.length; entry.fresh = v.fresh.length;
        if (v.accepted && !tests.length) { cs.status = "fixed"; cs.files = files.map((f) => f.path); cs.lines = files.reduce((s, f) => s + f.added + f.removed, 0); cs.after = { gaps: after.summary?.gaps, pass: after.summary?.pass }; break; }
        feedback = { ...v, tests, violations: guard.violations };
      }
      if (cs.status === "fixing" || cs.status === "judging") { cs.status = "needs_person"; cs.why = `not repaired in ${LIMITS.maxRoundsPerCase} rounds: ${(cs.rounds.at(-1)?.verdict || []).join("; ")}`; }
      if (cs.status === "fixed") {
        git(dir, "add", "-A");
        git(dir, "-c", "user.name=BOM fix agent", "-c", "user.email=bom-fix-agent@users.noreply.github.com", "commit", "-q", "-m", `BOM fix agent: ${cs.title}\n\nGap found by the BOM test agent; the same agent confirmed the repair on a throwaway Gateway.\n${cs.gaps.map((g) => `- ${g.title}`).join("\n")}`);
        if (!dry) {
          pushBranch(dir, cs.branch); cs.pushed = true;
          const bodyFile = join(work, `case-${i}-pull.md`); writeFileSync(bodyFile, pullBody(cs, { before, base, run }));
          const pull = JSON.parse(gh("-X", "POST", `repos/${ghRepo}/pulls`, "-f", `title=BOM fix agent: ${cs.title}`.slice(0, 120), "-f", `head=${cs.branch}`, "-f", `base=${process.env.BOM_FIX_BASE || "main"}`, "-F", "draft=true", "-F", `body=@${bodyFile}`));
          cs.pull_url = pull.html_url;
          try { gh("-X", "POST", `repos/${ghRepo}/issues/${pull.number}/labels`, "-f", "labels[]=bom-fix-agent"); } catch { /* the label is a convenience */ }
        } else { cs.patch = join(out, `${slug(cs.key)}.patch`); mkdirSync(out, { recursive: true }); writeFileSync(cs.patch, git(dir, "format-patch", "-1", "--stdout")); }
      }
    } catch (e) { cs.status = "needs_person"; cs.why = `the fix agent stopped: ${String(e.message).split("\n")[0].slice(0, 200)}`; }
    finally { tryGit(REPO, "worktree", "remove", "--force", dir); if (!cs.pushed) tryGit(REPO, "branch", "-D", cs.branch); await report(); }
  }
  run.status = "done"; run.phase = "Done";
} catch (e) {
  if (run.status !== "off") { run.status = "failed"; console.error(e); }
  run.phase = `Stopped: ${String(e.message).split("\n")[0].slice(0, 200)}`;
} finally {
  run.finished_at = new Date().toISOString();
  if (!flag("keep")) rmSync(work, { recursive: true, force: true }); else log(`kept ${work}`);
}
await report();
const md = fixReportMarkdown(state);
writeFileSync(join(out, "fix-report.md"), md);
if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, md, { flag: "a" });
log(`${state.cases.filter((c) => c.status === "fixed").length} fixed, ${state.cases.filter((c) => c.status === "needs_person").length} need a person. ${run.phase}`);
process.exit(run.status === "failed" ? 2 : 0);
