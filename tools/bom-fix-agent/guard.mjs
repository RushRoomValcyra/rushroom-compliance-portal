// The BOM fix agent's guardrails (docs/BOM_FIX_AGENT.md). Pure: no files, no network.
// ============================================================================
// The fix agent lets a model change the code. Everything it may NOT do is decided
// here, in plain code the model cannot talk its way past:
//   - which gaps it may work on at all (code, never live data);
//   - which files it may touch, and what a change may never contain;
//   - how big a change may be, how many rounds, how many gaps per run;
//   - when a fix counts: the test agent's verdict, never the fixer's own word.
// tests/bom-fix-agent.test.mjs holds every rule.

/** Limits. Each has its reason next to it; change one here and nowhere else. */
export const LIMITS = {
  maxCasesPerRun: 3,        // a run that tries everything at once cannot be reviewed by one person
  maxRoundsPerCase: 3,      // a fixer that has failed three times is guessing: a person takes over
  maxFilesChanged: 12,      // a guard or a trigger is a handful of files; more is a redesign
  maxLinesChanged: 400,     // added + removed; same reason
  maxOpenFixPulls: 5,       // unreviewed fix pull requests must not pile up
  minutesPerFixerRound: 20, // the fixer is stopped after this
  minutesPerRun: 150,       // the whole run stops after this
};

const SEVERITY_ORDER = { critical: 0, high: 1, medium: 2, low: 3 };

// ---- Which gaps ---------------------------------------------------------------------

/** What the fix agent does with one failed check: "code" (it may try), or the reason it must not. */
export function classifyGap(r) {
  if (!r || r.status !== "fail") return { kind: "not_a_gap", why: "the check did not fail" };
  const id = String(r.id || r.result_key || "");
  if (id === "run:failed") return { kind: "broken_run", why: "the test run itself stopped; nothing can be judged" };
  if (r.group === "Live data" || id.startsWith("data:")) return { kind: "data", why: "this is in the live rows, not in the code: a person decides (the fix agent never changes data)" };
  if (id.endsWith(":crash")) return { kind: "recipe", why: "the test recipe could not finish: the recipe needs a person, the fix agent may not edit the test agent" };
  return { kind: "code", why: null };
}

/** Gaps → cases. One case = one scenario (or one action), so one pull request repairs one thing. Worst first. */
export function pickCases(report, { max = LIMITS.maxCasesPerRun, only = null, skipKeys = [] } = {}) {
  const results = report?.results || [];
  if (report?.run?.status !== "done") return { cases: [], left: results.filter((r) => r.status === "fail").map((r) => ({ id: r.id, title: r.title, why: "the test run did not finish" })) };
  const cases = new Map(); const left = [];
  for (const r of results) {
    if (r.status !== "fail") continue;
    const c = classifyGap(r);
    if (c.kind !== "code") { left.push({ id: r.id, title: r.title, why: c.why }); continue; }
    const key = caseKey(r);
    if (!cases.has(key)) cases.set(key, { key, title: r.scenario || r.title, group: r.group || null, severity: r.severity || "medium", gaps: [] });
    const cs = cases.get(key); cs.gaps.push(r);
    if ((SEVERITY_ORDER[r.severity] ?? 9) < (SEVERITY_ORDER[cs.severity] ?? 9)) cs.severity = r.severity;
  }
  let list = [...cases.values()].sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) || a.key.localeCompare(b.key));
  if (only) list = list.filter((c) => only.test(c.key) || only.test(c.title));
  const skipped = list.filter((c) => skipKeys.includes(c.key));
  list = list.filter((c) => !skipKeys.includes(c.key));
  for (const c of skipped) left.push({ id: c.key, title: c.title, why: "a fix pull request for this is already open" });
  for (const c of list.slice(max)) left.push({ id: c.key, title: c.title, why: `not this run: at most ${max} at a time` });
  return { cases: list.slice(0, max), left };
}

export function caseKey(r) {
  const id = String(r.id || r.result_key || "");
  const scen = id.match(/^(scn:[^:]+|[a-z0-9_-]+)(?=:)/i)?.[1];
  const base = r.scenario ? `scenario:${slug(r.scenario)}` : id.startsWith("probe:") ? `action:${id.split(":")[1]}` : `check:${slug(scen || id)}`;
  return base;
}
export function slug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48); }

// ---- Which files, and what a change may never contain ---------------------------------

/** Paths the fixer may write. Everything else is refused. */
const MAY_WRITE = [
  /^supabase\/functions\/portal-api\//, /^supabase\/functions\/_shared\//,
  /^supabase\/migrations\/\d{4}_[a-z0-9_]+\.sql$/,
  /^assets\//, /^docs\//, /^tests\/[^/]+\.test\.mjs$/,
  /^(index|supplier)\.html$/, /^CLAUDE\.md$/,
];
/** Paths nobody but a person changes, whatever the list above says. */
const NEVER_WRITE = [
  [/^tools\/bom-test-agent\//, "the test agent is the judge: the fixer may not change what it is judged by"],
  [/^tools\/bom-fix-agent\//, "the fix agent may not change its own guardrails"],
  [/^tools\/bom-review-agent\//, "the review agent decides what merges: the fixer may not change its reviewer"],
  [/^tests\/bom-(test|fix|review)-agent\.test\.mjs$/, "these tests hold the agents' rules"],
  [/^\.github\//, "workflows decide what runs with which secrets"],
  [/^\.claude\//, "agent settings"],
  [/^(netlify\.toml|supabase\/config\.toml|package(-lock)?\.json|\.gitignore)$/, "build and deploy settings"],
  [/^assets\/config\.js$/, "the API address and sign-in settings"],
  [/^supabase\/functions\/_shared\/(auth|tenant|env)\.ts$/, "sign-in, tenancy and secrets: a mistake here opens every organisation's rows"],
];
/** What an added line may never say, per kind of file. */
const NEVER_SAY = [
  [/\.sql$/, /\b(drop\s+table|truncate\b|drop\s+schema)/i, "a migration that drops or empties a table"],
  [/\.sql$/, /\bdisable\s+row\s+level\s+security\b|\bdrop\s+policy\b|\bforce\s+row\s+level\s+security\b.*\boff\b/i, "row-level security is deny-all on every table"],
  [/\.sql$/, /\b(disable\s+trigger|drop\s+trigger|session_replication_role)\b/i, "a trigger is a rule someone decided; a fix adds rules, it does not switch them off"],
  [/\.sql$/, /app\.(name_lock|variant_sync)\s*(=|to)\s*'?off/i, "the name lock and the variant sync may only be bypassed by a person's migration"],
  [/\.sql$/, /^\s*(delete\s+from|update)\s+(public\.)?(bom_|planner_|variant_|product_famil|naming_|component_)/i, "a fix changes the rules, never the rows: live data is a person's decision"],
  [/\.(ts|mjs|js)$/, /\b(SUPABASE_SERVICE_ROLE_KEY|BOM_TEST_AGENT_KEY|ANTHROPIC_API_KEY)\b/, "secrets are read in one place only"],
  [/\.(ts|mjs|js)$/, /\beval\s*\(|new\s+Function\s*\(|Deno\.(Command|run)\b/, "no code from strings, no processes"],
  [/\.test\.mjs$/, /\b(test|it|describe)\.(skip|only|todo)\b|\{\s*skip\s*:/, "a test may not be skipped to get green"],
];

/**
 * files: [{ path, status: "A"|"M"|"D"|"R", added, removed, addedLines: string[], testsBefore?, testsAfter? }]
 * opts.migrationNumber: the one number a new migration may carry (the orchestrator hands it out).
 * → { ok, violations: [{ path, why, revert }] }  revert: the file can be put back and the round goes on.
 */
export function checkDiff(files, opts = {}) {
  const violations = [];
  const v = (path, why, revert = true) => violations.push({ path, why, revert });
  for (const f of files) {
    const never = NEVER_WRITE.find(([re]) => re.test(f.path));
    if (never) { v(f.path, never[1]); continue; }
    if (!MAY_WRITE.some((re) => re.test(f.path))) { v(f.path, "outside the files a BOM fix may touch"); continue; }
    if (/^supabase\/migrations\//.test(f.path)) {
      if (f.status !== "A") { v(f.path, "a migration that exists is never edited or removed: add a new one"); continue; }
      const n = f.path.match(/migrations\/(\d{4})_/)?.[1];
      if (opts.migrationNumber && n !== opts.migrationNumber) { v(f.path, `a new migration in this fix must be numbered ${opts.migrationNumber}`, false); continue; }
    }
    if (f.status === "D" && /\.test\.mjs$/.test(f.path)) { v(f.path, "a test file may not be removed"); continue; }
    if (/\.test\.mjs$/.test(f.path) && f.testsBefore != null && f.testsAfter != null && f.testsAfter < f.testsBefore) { v(f.path, `tests were removed (${f.testsBefore} → ${f.testsAfter})`); continue; }
    for (const line of f.addedLines || []) {
      const hit = NEVER_SAY.find(([file, re]) => file.test(f.path) && re.test(line));
      if (hit) { v(f.path, `${hit[2]}: "${line.trim().slice(0, 100)}"`, false); break; }
    }
  }
  const lines = files.reduce((s, f) => s + (f.added || 0) + (f.removed || 0), 0);
  if (files.length > LIMITS.maxFilesChanged) v("(the whole change)", `${files.length} files changed; a fix is at most ${LIMITS.maxFilesChanged}`, false);
  if (lines > LIMITS.maxLinesChanged) v("(the whole change)", `${lines} lines changed; a fix is at most ${LIMITS.maxLinesChanged}`, false);
  return { ok: violations.length === 0, violations };
}

// ---- When a fix counts ------------------------------------------------------------------

const byId = (report) => new Map((report?.results || []).map((r) => [r.id, r]));
const show = (r) => ({ id: r.id, title: r.title, expected: r.expected, actual: r.actual });

/**
 * The test agent's verdict on one round. before/after: its report.json at the base and with the change.
 * A fix counts only when: the run finished; every gap of the case now passes; nothing that passed fails
 * or is gone; no gap is new; no action, kind, function or trigger disappeared from the code.
 */
export function verdict(before, after, cs) {
  const reasons = [];
  if (after?.run?.status !== "done") return { accepted: false, fixed: [], still: cs.gaps.map(show), regressions: [], fresh: [], reasons: [`the test run did not finish: ${after?.run?.phase || "no report"}`] };
  const b = byId(before); const a = byId(after);
  const fixed = []; const still = [];
  for (const g of cs.gaps) {
    const now = a.get(g.id);
    if (now?.status === "pass") fixed.push(show(now));
    else still.push(now ? show(now) : { id: g.id, title: g.title, expected: g.expected, actual: "the check did not run any more" });
  }
  const regressions = []; const fresh = [];
  for (const [id, was] of b) {
    if (was.status !== "pass") continue;
    const now = a.get(id);
    if (!now) regressions.push({ id, title: was.title, expected: was.expected, actual: "the check did not run any more" });
    else if (now.status === "fail") regressions.push(show(now));
  }
  for (const [id, now] of a) if (now.status === "fail" && b.get(id)?.status !== "fail" && b.get(id)?.status !== "pass") fresh.push(show(now));
  const count = (rep) => ({ actions: rep?.inventory?.actions?.length ?? 0, kinds: rep?.inventory?.kinds?.length ?? 0, fns: rep?.inventory?.db_functions?.length ?? 0, triggers: rep?.inventory?.triggers?.length ?? 0 });
  const cb = count(before); const ca = count(after);
  for (const [k, label] of [["actions", "actions"], ["kinds", "change kinds"], ["fns", "database functions"], ["triggers", "triggers"]]) if (ca[k] < cb[k]) reasons.push(`${cb[k] - ca[k]} ${label} disappeared from the code: a fix adds a guard, it does not remove a feature`);
  if (still.length) reasons.push(`${still.length} of the ${cs.gaps.length} gaps are still open`);
  if (regressions.length) reasons.push(`${regressions.length} checks that passed before now fail`);
  if (fresh.length) reasons.push(`${fresh.length} new gaps`);
  return { accepted: reasons.length === 0, fixed, still, regressions, fresh, reasons };
}

/** The repo's own unit tests: names failing now that did not fail at the base. */
export function newTestFailures(beforeNames, afterNames) { const was = new Set(beforeNames); return afterNames.filter((n) => !was.has(n)); }

// ---- What the fixer is told -----------------------------------------------------------------

export function brief(cs, { round, migrationNumber, feedback = null, rejected = null }) {
  const gap = (g) => `- **${g.title}**\n  - where: ${[g.group, g.scenario, g.action].filter(Boolean).join(" / ")}\n  - expected: ${g.expected}\n  - actual: ${g.actual}\n  - the rule comes from: ${g.source || "not stated"}\n  - the test agent's proposal: ${g.fix || "none"}\n  - check id: \`${g.id}\``;
  const list = (title, rows) => rows?.length ? `\n### ${title}\n${rows.slice(0, 12).map((r) => `- ${r.title}\n  - expected: ${r.expected}\n  - actual: ${r.actual}`).join("\n")}\n` : "";
  return `# Fix one BOM gap (round ${round} of ${LIMITS.maxRoundsPerCase})

You are the BOM fix agent for the Rushroom Engineering & Compliance Gateway. The BOM test agent found the gap below.
Repair the cause in the code. When you stop, the test agent runs everything again on a throwaway Gateway and decides
whether the gap is closed. Your own opinion does not count, so do not claim success: make the smallest change that makes
the expected outcome true.

## The gap
${cs.gaps.map(gap).join("\n")}
${rejected?.length ? `\n## An earlier fix for this gap was rejected in review\nThe review agent closed it for these reasons. Do not repeat them.\n${rejected.map((r) => `- ${String(r).slice(0, 400)}`).join("\n")}\n` : ""}${feedback ? `\n## The last round was not accepted\n${feedback.reasons.map((r) => `- ${r}`).join("\n")}\n${list("Still open", feedback.still)}${list("Passed before, fails now (your change broke these)", feedback.regressions)}${list("New gaps", feedback.fresh)}${feedback.violations?.length ? `\n### Refused by the guardrails\n${feedback.violations.map((x) => `- ${x.path}: ${x.why}`).join("\n")}\n` : ""}${feedback.tests?.length ? `\n### Unit tests that fail now and did not before\n${feedback.tests.slice(0, 15).map((t) => `- ${t}`).join("\n")}\n` : ""}\nYour earlier change is still in the working tree. Correct it; do not start over unless it was refused.\n` : ""}
## Rules you cannot break (they are checked by code after you stop; a broken rule discards the round)
- Read CLAUDE.md first and follow its architecture rules. Read the docs the rule above names.
- Two tests pin text to code and fail when you forget them: docs/DRAWING_CONTROLS.md names line numbers in
  portal-api/index.ts (tests/drawing-honesty.test.mjs), so lines you add above them shift those numbers; and a changed
  asset needs its ?v=N raised in index.html, in CLAUDE.md "Current state" and in tests/drawing-progress.test.mjs.
- Enforce the rule in the server and, where it is an invariant, in the database (a trigger or a check in a NEW migration
  named \`supabase/migrations/${migrationNumber}_<what>.sql\`). Never edit an existing migration.
- You may change: supabase/functions/portal-api/**, supabase/functions/_shared/** (not auth.ts, tenant.ts, env.ts), one new
  migration, assets/**, docs/**, tests/*.test.mjs, index.html, supplier.html, CLAUDE.md.
- You may NOT change: tools/bom-test-agent/**, tools/bom-fix-agent/**, tools/bom-review-agent/**, their tests, .github/**, build or deploy settings.
- A migration never drops or empties a table, never switches off a trigger or row-level security, never bypasses the name
  lock or the variant sync, and never updates or deletes BOM rows. You repair rules, not data.
- Do not remove an action, a change kind, a database function or a trigger. Do not skip or delete a test.
- At most ${LIMITS.maxFilesChanged} files and ${LIMITS.maxLinesChanged} changed lines. If the honest fix is bigger, stop and say so in FIX_NOTES.md.
- Do not run git commit, git push, supabase, or anything that reaches the network. You have no credentials.
- If the gap cannot be repaired without a product decision (two rules contradict, or the expected outcome is wrong), change
  nothing and write the question for a person in FIX_NOTES.md at the repository root.

## When you are done
Write FIX_NOTES.md at the repository root (it is not committed): what the cause was, what you changed and why, and what a
person should look at in review. Three to eight plain sentences.
`;
}
