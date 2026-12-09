# BOM fix agent

Matte, 2026-12-09: "build an agent, which the previous agent can work together with. This new agent shall
solve the issues that the testing agent found. Then, iterate with each other until successful. Needs
guardrails so it doesnt freak out." It runs in GitHub Actions with Claude Code (Matte's choice the same day).

The two agents have one job each, and neither does the other's:

| | BOM test agent (docs/BOM_TEST_AGENT.md) | BOM fix agent |
|---|---|---|
| does | runs every BOM action on a throwaway Gateway and says expected against actual | changes the code so that expected becomes actual |
| may change | nothing | code, in a branch of its own |
| decides | whether a gap is closed | nothing: its own opinion never counts |

## The loop

1. The nightly test agent run on main finishes, or a person presses Start a fix run. `.github/workflows/bom-fix-agent.yml` starts.
   With repository variable `BOM_FIX_AGENT=auto` it also starts after every test run on main (a merge of server code).
2. `tools/bom-fix-agent/run.mjs` runs the test agent once on the code as it is, on one copy of the live rows that every
   later round also uses. That is the "before".
3. `pickCases` groups the gaps into cases, one per scenario, worst first. Gaps in the live rows, a run that did not
   finish and a recipe that crashed are never cases: they are listed for a person.
4. Per case, in a git worktree and branch of its own (`bom-fix/<case>-<sha>`), up to three rounds:
   1. The fixer (Claude Code, headless) gets a brief: the gap as the test agent wrote it, the rules, and from round 2
      the test agent's own words on why the last round was refused.
   2. `checkDiff` reads what the fixer touched. A file it may not touch is put back; forbidden content or a change
      that is too big discards the round.
   3. The unit tests and the test agent run on the changed code. `verdict` compares with the "before".
5. Accepted: one commit, pushed, and a **draft** pull request with what was expected, what happened, what changed and
   what a person must do (deploy order, if a migration or a function changed). Not accepted after three rounds: the
   case is marked "needs a person" with the reason, and nothing is pushed.
6. The next test agent run on main, after a person merged the fix, shows the gap under "Fixed since the run before".

## The guardrails

All of them are code (`tools/bom-fix-agent/guard.mjs`, `run.mjs`), checked after the fixer stops. None is a request
in the prompt alone. `tests/bom-fix-agent.test.mjs` holds each one.

| guardrail | what it stops |
|---|---|
| The fixer never changes `tools/bom-test-agent/**`, `tools/bom-fix-agent/**`, their tests or `.github/**` | repairing the judge, or its own limits, instead of the code |
| Nor build settings, `assets/config.js`, `_shared/auth.ts`, `tenant.ts`, `env.ts`, portal-ai, portal-cellar | touching sign-in, tenancy or anything outside the BOM |
| A migration is new, has the number it was handed, and never drops, empties, switches off a trigger or row-level security, bypasses the name lock or the variant sync, or updates or deletes BOM rows | repairing data instead of rules; rewriting history |
| No secret names, no process spawning, no code built from text; no test skipped, removed or deleted | hiding a failure |
| At most 12 files and 400 changed lines per fix | a rewrite dressed as a fix |
| At most 3 cases a run, 3 rounds a case, 20 minutes a round, 150 minutes a run, a spend limit per round (`BOM_FIX_BUDGET_USD`, default 8) | running away in time or money |
| At most 5 open fix pull requests; a case with an open pull request is not taken again | piling up work nobody reviewed |
| Accepted only when every gap of the case is closed, nothing that passed fails or disappears, no new gap, no action, change kind, function or trigger is gone, and no unit test fails that passed before | a fix that breaks something else, or "fixes" by removing |
| The fixer's environment holds only the Anthropic key: no GitHub token (the checkout keeps none on disk), no Gateway key | pushing, merging, or reaching the hosted Gateway |
| The orchestrator only ever opens a draft pull request. There is no merge, deploy or database command in it | anything reaching production without a person |
| It starts only after the nightly test run or by hand (every run on main with `BOM_FIX_AGENT=auto`), never after a pull request's run | the two agents starting each other in a circle |
| Repository variable `BOM_FIX_AGENT=off` | everything: the job does not start |

Known limit: the fixer's `Bash` is narrowed to running tests and reading git, but a test file it writes is code that
runs. It runs without any key or token, on a runner that is thrown away.

## The review agent

Since 2026-12-09 the draft pull requests are judged by the BOM review agent (docs/BOM_REVIEW_AGENT.md). A rejected pull
request is closed, and its reasons are in the fixer's next brief for that case (`rejections` in `run.mjs`). A case
rejected twice is left to a person. The fixer may not change the review agent.

## What a person does

- **Review the draft pull request.** The test agent has confirmed the gap is closed; it has not judged whether the
  fix is the right product decision.
- **Deploy before merge** when the pull request says so (CLAUDE.md, "Commands I use to deploy").
- Checks do not start by themselves on a pull request opened by GitHub Actions. Marking it ready, or pushing to it,
  starts them.
- **"Needs a person"** on BOM → Test agent means three rounds were not enough, or the fixer asked a question
  (FIX_NOTES). The reason is on the row.

## Where it shows

BOM → Test agent, section "Fix agent", only when something waits: a fix to review, a case that needs a person, or
what it is repairing right now. `bom_fix_runs` (0101), written by `reportBomFixRun` with the test agent's key; read
through `getBomTestRun` (`fix`). The rounds in which the test agent judges a fix are not posted as test runs.

## Setting it up

1. Repository secret `ANTHROPIC_API_KEY`. `BOM_TEST_AGENT_KEY` is already there.
2. Settings → Actions → General → "Allow GitHub Actions to create and approve pull requests".
3. Migration 0101 and the three functions deployed.
4. Optional repository variables: `BOM_FIX_BUDGET_USD`, `BOM_FIX_MODEL`, `BOM_FIX_AGENT=off`.

## By hand

    node tools/bom-fix-agent/run.mjs --snapshot <copy.json> --dry --only "delete a part"

`--dry` pushes nothing and writes the patch to the out folder. `BOM_FIX_CMD` replaces the fixer (the tests of the
loop use a script). `--baseline <report.json>` reuses a test agent report as the "before".

## State, 2026-12-09

The loop, the guardrails and the verdict are exercised with a stand-in fixer on a copy of the live rows (the
"Delete a part" case: a round that edits the judge and half-fixes is refused, a round that forgets a pinned doc is
refused with the failing test named, the third is accepted). **Claude Code as the fixer has not run yet**: it needs
the secret. The first real run is the test of the brief.
