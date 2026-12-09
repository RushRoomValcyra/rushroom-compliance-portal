// What both the fix agent and the review agent use to judge a change (docs/BOM_FIX_AGENT.md,
// docs/BOM_REVIEW_AGENT.md): the test agent on a throwaway Gateway, the repo's unit tests, and
// the list of what a change touched. Code under judgement never gets a key or a token.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", maxBuffer: 64 << 20 }).trim();
export const tryGit = (cwd, ...a) => { try { return git(cwd, ...a); } catch { return ""; } };

// Verification runs are not posted to the Gateway as test runs: the page's "latest run" stays the real one.
export function judgeEnv(portBase) {
  const env = { ...process.env, BOM_TEST_PORT_BASE: String(portBase) };
  for (const k of ["BOM_TEST_REPORT_URL", "BOM_TEST_SNAPSHOT_URL", "BOM_TEST_AGENT_KEY", "GITHUB_STEP_SUMMARY", "GH_TOKEN", "GITHUB_TOKEN", "ANTHROPIC_API_KEY"]) delete env[k];
  return env;
}
export function testAgent(dir, snapshot, outDir, portBase) {
  const r = spawnSync("node", [join(dir, "tools/bom-test-agent/run.mjs"), "--snapshot", snapshot, "--out", outDir], { cwd: dir, env: judgeEnv(portBase), encoding: "utf8", maxBuffer: 256 << 20, timeout: 25 * 60_000 });
  writeFileSync(join(outDir, "..", `${outDir.split("/").pop()}.log`), `${r.stdout || ""}\n${r.stderr || ""}`);
  const file = join(outDir, "report.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { run: { status: "failed", phase: (r.stderr || r.error?.message || "the test agent wrote no report").split("\n").filter(Boolean).slice(-1)[0] }, results: [] };
}
export function unitFailures(dir) {
  const files = readdirSync(join(dir, "tests")).filter((f) => f.endsWith(".test.mjs")).map((f) => join("tests", f));
  const r = spawnSync("node", ["--test", ...files], { cwd: dir, env: judgeEnv(0), encoding: "utf8", maxBuffer: 256 << 20, timeout: 20 * 60_000 });
  return [...(r.stdout || "").matchAll(/^not ok \d+ - (.*)$/gm)].map((m) => m[1].trim());
}

// ---- What the fixer touched ---------------------------------------------------------------------
export function changedFiles(dir, base) {
  git(dir, "add", "-A");
  const status = git(dir, "diff", "--cached", "--name-status", "--no-renames", base).split("\n").filter(Boolean).map((l) => l.split("\t"));
  const stat = Object.fromEntries(git(dir, "diff", "--cached", "--numstat", "--no-renames", base).split("\n").filter(Boolean).map((l) => { const [a, r, p] = l.split("\t"); return [p, { added: Number(a) || 0, removed: Number(r) || 0 }]; }));
  const tests = (text) => (text.match(/^\s*(test|it)\(/gm) || []).length;
  return status.map(([st, path]) => {
    const f = { path, status: st, ...(stat[path] || { added: 0, removed: 0 }) };
    f.addedLines = st === "D" ? [] : tryGit(dir, "diff", "--cached", "-U0", "--no-renames", base, "--", path).split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).map((l) => l.slice(1));
    if (/\.test\.mjs$/.test(path) && st === "M") { f.testsBefore = tests(tryGit(dir, "show", `${base}:${path}`)); f.testsAfter = tests(readFileSync(join(dir, path), "utf8")); }
    return f;
  });
}
