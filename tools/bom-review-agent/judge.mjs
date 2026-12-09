#!/usr/bin/env node
// The BOM review agent, part 1: judge (docs/BOM_REVIEW_AGENT.md). READ ONLY.
//
//   node tools/bom-review-agent/judge.mjs [--pull 81] [--snapshot rows.json] [--out dir]
//
// For each open pull request of the fix agent (at most REVIEW_LIMITS.maxPullsPerRun):
//   1. main with the pull request merged in, in a worktree of its own;
//   2. what it touches, against rules.mjs and the fix agent's guardrails;
//   3. the proof, made here: unit tests and the test agent on main and on the merge, same rows;
//   4. a model reads the change cold (read-only tools, no keys but its own). It can only lower the verdict.
// It writes decisions.json and nothing else. It runs the pull request's code, so this job holds no token
// that can write: act.mjs, in a job of its own that runs main's code only, does what was decided.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { newTestFailures } from "../bom-fix-agent/guard.mjs";
import { changedFiles, git, testAgent, tryGit, unitFailures } from "../bom-fix-agent/judge.mjs";
import { LABELS, OPINION_SCHEMA, REVIEW_LIMITS, decide, isFixPull, migrationNumbers, parseOpinion, proof, reviewBrief } from "./rules.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const arg = (name, fallback = null) => { const i = process.argv.indexOf(`--${name}`); return i > -1 ? (process.argv[i + 1] ?? true) : fallback; };
const out = resolve(arg("out", join(REPO, "tools/bom-review-agent/out")));
const work = mkdtempSync(join(tmpdir(), "bom-review-"));
const log = (m) => console.log(`[review] ${m}`);
const ghRepo = process.env.GITHUB_REPOSITORY || tryGit(REPO, "remote", "get-url", "origin").replace(/^.*[:/]([^/:]+\/[^/]+?)(\.git)?$/, "$1");
const gh = (...a) => JSON.parse(execFileSync("gh", ["api", ...a], { encoding: "utf8", env: process.env, maxBuffer: 64 << 20 }));
const mode = String(process.env.BOM_REVIEW_AGENT || "merge").toLowerCase();
const taken = migrationNumbers(readdirSync(join(REPO, "supabase/migrations")));
const state = { main: tryGit(REPO, "rev-parse", "HEAD"), mode, started_at: new Date().toISOString(), decisions: [], note: null };

// The reviewer: reads, never writes, never runs anything. Its only key is its own.
const DEFAULT_REVIEWER = `claude -p "Read the file $BOM_REVIEW_BRIEF and do exactly what it says." --tools "Read,Glob,Grep" --allowedTools "Read" "Glob" "Grep" --output-format json --json-schema "$BOM_REVIEW_SCHEMA" --max-budget-usd "\${BOM_REVIEW_BUDGET_USD:-4}"\${BOM_REVIEW_MODEL:+ --model "$BOM_REVIEW_MODEL"}`;
function reviewer(dir, briefFile) {
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, LANG: process.env.LANG || "C.UTF-8", CI: "1", BOM_REVIEW_BRIEF: briefFile, BOM_REVIEW_SCHEMA: JSON.stringify(OPINION_SCHEMA) };
  for (const k of ["ANTHROPIC_API_KEY", "BOM_REVIEW_BUDGET_USD", "BOM_REVIEW_MODEL", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE"]) if (process.env[k]) env[k] = process.env[k];
  const r = spawnSync("bash", ["-c", process.env.BOM_REVIEW_CMD || DEFAULT_REVIEWER], { cwd: dir, env, encoding: "utf8", maxBuffer: 64 << 20, timeout: 15 * 60_000 });
  return parseOpinion((r.stdout || "").trim().split("\n").filter(Boolean).pop() || null);
}

try {
  if (mode === "off") throw Object.assign(new Error("switched off (repository variable BOM_REVIEW_AGENT=off)"), { quiet: true });
  if (git(REPO, "status", "--porcelain", "--untracked-files=no")) throw new Error("the working tree has uncommitted changes; the review starts from a clean main");
  const one = arg("pull") ? Number(arg("pull")) : null;
  let pulls = one ? [gh(`repos/${ghRepo}/pulls/${one}`)] : gh(`repos/${ghRepo}/pulls?state=open&base=main&per_page=100`);
  pulls = pulls.filter((p) => isFixPull(p, ghRepo).ok);
  // A pull request left to Matte is not judged again by itself: he decides, or asks for it by number.
  if (!one) pulls = pulls.filter((p) => !(p.labels || []).some((l) => l.name === LABELS.needs_matte));
  pulls = pulls.sort((a, b) => a.number - b.number).slice(0, REVIEW_LIMITS.maxPullsPerRun);
  if (!pulls.length) { state.note = "no fix pull request waits for review"; log(state.note); }
  else {
    let snapshot = arg("snapshot") || process.env.BOM_TEST_SNAPSHOT;
    if (!snapshot) {
      if (!process.env.BOM_TEST_SNAPSHOT_URL || !process.env.BOM_TEST_AGENT_KEY) throw new Error("no data: give --snapshot <file>, or BOM_TEST_SNAPSHOT_URL with BOM_TEST_AGENT_KEY");
      const { fetchSnapshot } = await import("../bom-test-agent/load.mjs");
      snapshot = join(work, "snapshot.json");
      writeFileSync(snapshot, JSON.stringify({ snapshot: await fetchSnapshot(process.env.BOM_TEST_SNAPSHOT_URL, process.env.BOM_TEST_AGENT_KEY) }), { mode: 0o600 });
    }
    snapshot = resolve(snapshot);
    log("the test agent runs on main as it is");
    mkdirSync(join(work, "base"), { recursive: true });
    const before = arg("baseline") ? JSON.parse(readFileSync(resolve(arg("baseline")), "utf8")) : testAgent(REPO, snapshot, join(work, "base"), 55339);
    const baseTests = unitFailures(REPO);
    for (const [i, pull] of pulls.entries()) {
      log(`#${pull.number} ${pull.title}`);
      const d = { number: pull.number, url: pull.html_url, title: pull.title, head: pull.head.sha, main: state.main };
      const dir = join(work, `pull-${pull.number}`);
      try {
        git(REPO, "fetch", "-q", "origin", `+refs/pull/${pull.number}/head:refs/remotes/review/${pull.number}`);
        if (git(REPO, "rev-parse", `refs/remotes/review/${pull.number}`) !== pull.head.sha) throw new Error("the branch moved while it was fetched");
        git(REPO, "worktree", "add", "-q", "--detach", dir, state.main);
        let conflict = false;
        try { git(dir, "-c", "user.name=BOM review agent", "-c", "user.email=bom-review-agent@users.noreply.github.com", "merge", "-q", "--no-ff", "--no-commit", pull.head.sha); } catch { conflict = true; }
        let files = []; let pr; let opinion = null;
        if (conflict) pr = proof(null, null, { conflict });
        else {
          files = changedFiles(dir, state.main);
          const early = decide({ pull, repo: ghRepo, files, pr: { ok: true, closed: [], reasons: [] }, opinion: { verdict: "approve", enforces_written_rule: true, findings: [], rule_source: "" }, mode, taken });
          if (early.verdict === "reject") pr = { ok: false, retry: false, closed: [], reasons: early.reasons };   // refused by the guardrails: its code is not run
          else {
            const tests = newTestFailures(baseTests, unitFailures(dir));
            const outDir = join(work, `after-${pull.number}`); mkdirSync(outDir, { recursive: true });
            pr = proof(before, testAgent(dir, snapshot, outDir, 55439 + i * 20), { newTestFailures: tests });
            if (pr.ok) {
              const diffFile = join(work, `pull-${pull.number}.diff`); writeFileSync(diffFile, git(dir, "diff", "--cached", state.main));
              const briefFile = join(work, `pull-${pull.number}.md`); writeFileSync(briefFile, reviewBrief({ title: pull.title, files, closed: pr.closed, diffFile }));
              opinion = reviewer(dir, briefFile);
            }
          }
        }
        Object.assign(d, decide({ pull, repo: ghRepo, files, pr, opinion, mode, taken }), { files: files.map((f) => ({ path: f.path, status: f.status, added: f.added, removed: f.removed })), closed: pr.closed, opinion });
      } catch (e) { Object.assign(d, { verdict: "wait", reasons: [`the review stopped: ${String(e.message).split("\n")[0].slice(0, 200)}`], deploy: null, files: [], closed: [], opinion: null }); }
      finally { tryGit(REPO, "worktree", "remove", "--force", dir); }
      log(`#${pull.number}: ${d.verdict} (${d.reasons.join("; ").slice(0, 300)})`);
      state.decisions.push(d);
    }
  }
} catch (e) {
  state.note = `Stopped: ${String(e.message).split("\n")[0].slice(0, 200)}`; state.failed = !e.quiet; if (!e.quiet) console.error(e); else log(state.note);
} finally { if (!process.argv.includes("--keep")) rmSync(work, { recursive: true, force: true }); }
state.finished_at = new Date().toISOString();
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "decisions.json"), JSON.stringify(state, null, 1));
process.exit(state.failed ? 2 : 0);
