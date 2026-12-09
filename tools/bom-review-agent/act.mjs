#!/usr/bin/env node
// The BOM review agent, part 2: act (docs/BOM_REVIEW_AGENT.md). Runs main's code only.
//
//   node tools/bom-review-agent/act.mjs --decisions dir/decisions.json [--dry]
//
// Takes what judge.mjs decided and does it, after checking again what can be checked without
// running anything: the pull request is still the fix agent's, its head is the one that was
// judged, main has not moved, and the files GitHub reports still allow the verdict.
//   merge        mark ready, squash-merge that exact head, delete the branch, start the test agent on main
//   needs_matte  label and comment; the pull request stays a draft
//   reject       comment with the reasons, close, delete the branch
// It never deploys: it has no Supabase login. At most one merge a run (main moves; the rest are judged again).
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { LABELS, REVIEW_LIMITS, commentBody, decide, filesFromApi, isFixPull, migrationNumbers } from "./rules.mjs";

const arg = (name, fallback = null) => { const i = process.argv.indexOf(`--${name}`); return i > -1 ? (process.argv[i + 1] ?? true) : fallback; };
const dry = process.argv.includes("--dry");
const repo = process.env.GITHUB_REPOSITORY;
const ghRaw = (...a) => execFileSync("gh", ["api", ...a], { encoding: "utf8", env: process.env, maxBuffer: 64 << 20 });
const gh = (...a) => JSON.parse(ghRaw(...a) || "null");
const log = (m) => console.log(`[review] ${m}`);
const state = JSON.parse(readFileSync(resolve(arg("decisions")), "utf8"));
const mode = String(process.env.BOM_REVIEW_AGENT || "merge").toLowerCase();
const runUrl = process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}` : null;
const done = []; let merged = false;
const taken = state.decisions?.length ? migrationNumbers(gh(`repos/${repo}/contents/supabase/migrations?ref=main`).map((f) => f.name)) : [];

function label(n, name) { try { ghRaw("-X", "POST", `repos/${repo}/issues/${n}/labels`, "-f", `labels[]=${name}`); } catch { /* a label is a convenience */ } }
function comment(n, d) { const f = `/tmp/bom-review-comment-${n}.md`; writeFileSync(f, commentBody(d)); ghRaw("-X", "POST", `repos/${repo}/issues/${n}/comments`, "-F", `body=@${f}`); }
function mergesToday() {
  const day = new Date().toISOString().slice(0, 10);
  try { return gh("-X", "GET", "search/issues", "-f", `q=repo:${repo} is:pr is:merged label:${LABELS.merge} merged:>=${day}`).total_count || 0; } catch { return REVIEW_LIMITS.maxMergesPerDay; } // cannot count: assume the day is used
}

if (mode === "off" || !repo) log(mode === "off" ? "switched off" : "no repository");
else for (const j of state.decisions || []) {
  const d = { ...j };
  try {
    const pull = gh(`repos/${repo}/pulls/${j.number}`);
    const main = gh(`repos/${repo}/branches/main`).commit.sha;
    if (!isFixPull(pull, repo).ok) { log(`#${j.number}: no longer a fix pull request, left alone`); continue; }
    if (pull.head.sha !== j.head) { d.verdict = "wait"; d.reasons = ["the branch changed after it was judged; it is judged again next run"]; }
    else if (j.verdict === "merge") {
      // Checked again here, from GitHub's own list of files, by code the pull request cannot have touched.
      const again = decide({ pull, repo, files: filesFromApi(gh(`repos/${repo}/pulls/${j.number}/files?per_page=100`)), pr: { ok: true, closed: j.closed || [], reasons: [] }, opinion: j.opinion, mergesToday: mergesToday(), mode, taken });
      if (again.verdict !== "merge") { d.verdict = again.verdict; d.reasons = again.reasons; }
      else if (main !== j.main || merged) { d.verdict = "wait"; d.reasons = ["main moved after it was judged; it is judged again next run"]; }
    }
    if (d.verdict === "wait") { log(`#${j.number}: wait (${d.reasons.join("; ")})`); done.push(d); continue; }
    if (dry) { log(`#${j.number}: would ${d.verdict} (${d.reasons.join("; ")})`); done.push(d); continue; }
    if (d.verdict === "merge") {
      label(j.number, LABELS.merge);
      execFileSync("gh", ["pr", "ready", String(j.number), "--repo", repo], { encoding: "utf8", env: process.env });
      const m = gh("-X", "PUT", `repos/${repo}/pulls/${j.number}/merge`, "-f", "merge_method=squash", "-f", `sha=${j.head}`);
      d.merged_sha = m.sha; merged = true;
      comment(j.number, d);
      try { ghRaw("-X", "DELETE", `repos/${repo}/git/refs/heads/${pull.head.ref}`); } catch { /* the branch can stay */ }
    } else if (d.verdict === "needs_matte") { label(j.number, LABELS.needs_matte); comment(j.number, d); }
    else if (d.verdict === "reject") {
      label(j.number, LABELS.reject); comment(j.number, d);
      ghRaw("-X", "PATCH", `repos/${repo}/pulls/${j.number}`, "-f", "state=closed");
      try { ghRaw("-X", "DELETE", `repos/${repo}/git/refs/heads/${pull.head.ref}`); } catch { /* the branch can stay */ }
    }
    log(`#${j.number}: ${d.verdict}`);
    done.push(d);
  } catch (e) { log(`#${j.number}: stopped: ${String(e.message).split("\n")[0].slice(0, 300)}`); done.push({ ...d, verdict: "wait", reasons: [`the review agent stopped: ${String(e.message).split("\n")[0].slice(0, 200)}`] }); }
}

// The Gateway's page: what waits for Matte, and what is merged but not deployed.
let open = [];
try { open = gh(`repos/${repo}/pulls?state=open&base=main&per_page=100`).filter((p) => isFixPull(p, repo).ok).map((p) => p.number); } catch { open = null; }
if (!dry && process.env.BOM_TEST_REPORT_URL && process.env.BOM_TEST_AGENT_KEY) {
  try {
    const r = await fetch(process.env.BOM_TEST_REPORT_URL, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${process.env.BOM_TEST_AGENT_KEY}` },
      body: JSON.stringify({ action: "reportBomReview", run_id: randomUUID(), run_url: runUrl, open_pulls: open,
        decisions: done.filter((d) => d.verdict !== "wait").map((d) => ({ number: d.number, url: d.url, title: d.title, head: d.head, verdict: d.verdict, reasons: d.reasons, deploy: d.deploy, merged_sha: d.merged_sha || null })) }) });
    if (!r.ok) console.error(`report: ${r.status} ${(await r.text()).slice(0, 200)}`);
  } catch (e) { console.error(`report: ${e.message}`); }
}
// The loop goes on: the test agent runs on the new main, then the fix agent, then this one.
if (merged) { try { execFileSync("gh", ["workflow", "run", "BOM test agent", "--repo", repo, "--ref", "main"], { encoding: "utf8", env: process.env }); } catch (e) { console.error(`the test agent was not started: ${String(e.message).split("\n")[0]}`); } }

const HEAD = { merge: "Merged", needs_matte: "Left to Matte", reject: "Rejected", wait: "Not decided this run" };
const md = [`# BOM review agent`, ``, state.note || `${done.length} judged on main ${String(state.main).slice(0, 7)}${dry ? " (dry: nothing was done)" : ""}.`, ``,
  ...done.flatMap((d) => [`## #${d.number} ${d.title}`, ``, `**${HEAD[d.verdict]}**${d.verdict === "merge" && d.deploy ? `. Not live yet: deploy ${d.deploy}.` : ""}`, ...d.reasons.map((r) => `- ${r}`), ``])].join("\n");
if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, md, { flag: "a" });
console.log(md);
