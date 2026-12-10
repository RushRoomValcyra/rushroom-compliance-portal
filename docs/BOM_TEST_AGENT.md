# BOM test agent

Matte 2026-12-09: "test every single action that you can do anywhere in this area … dynamically,
which means that if we continue to build on this … it shall understand that and include that in
the test run. Then execute and build a gap report of what was expected and what was the outcome.
Visualise the agent live."

The agent is `tools/bom-test-agent/`. Its findings show on **Product BOM → Test agent**, live
while it runs. It never changes live data: every action runs against a throwaway Gateway.

## What one run does

1. **Reads the code** (`discover.mjs`): every `action === "…"` in portal-api and its handlers
   that reads or writes a BOM table, with its gate (session, Rushroom, admin, service key),
   whether it writes, the database functions it calls and the screen that calls it; every change
   kind in `_shared/*-core.mjs`; every database function and trigger on a BOM table, from the
   migrations. Nothing is listed by hand, so a new action, kind, function or trigger is in the
   next run.
2. **Builds a throwaway Gateway** (`stack.mjs`): a private Postgres built from
   `supabase/migrations`, PostgREST, and the real `portal-api` under Deno, all on 127.0.0.1 with
   keys made up for the run. `assertLocal` refuses any other address. Order Operations, the
   storefront and the AI are not reachable from it.
3. **Copies the live BOM rows in** (`load.mjs`): read once through `bomTestSnapshot` (read only,
   the agent's key) or from a file. The copy is kept as a baseline and put back before every
   scenario.
4. **Checks the copy as it is**: resolves every key in the storefront catalogue (contract v4),
   runs the invariants and the BOM check. What already would go wrong for an order is a finding
   under "Live data".
5. **Generic checks on every action** (`probes.mjs`): no session, a wrong service key, a
   supplier session, a non-admin on an admin action, another tenant, an empty request; a read
   must change nothing. These need no recipe, so a new action gets them the day it exists.
6. **Scenarios** (`scenarios.mjs`): recipes that do what a person does and say what must
   happen, with the rule's source (a migration, a doc section, a decision). After each one the
   agent checks the invariants again and resolves every storefront key again: a key that
   resolves differently without the scenario saying so is a critical gap, because an order
   would receive something else.
7. **Coverage**: an action that changes data, a change kind or a database function that no
   scenario reaches is listed under "No scenario yet". It is never silently skipped.
8. **Reports**: `reportBomTestRun` while it runs (the page), and `gap-report.md` +
   `report.json` at the end. Each gap has: expected, actual, severity, proposed fix, rule from.

A gap does not fail the job. The job fails only when the run cannot finish.

## Severity

| severity | meaning |
|---|---|
| critical | an order receives something else, or history is lost, and nothing says so |
| high | a key does not resolve, or a rule the docs state does not hold |
| medium | data is left in a state the BOM check has to report, or a tool is missing |
| low | no scenario reaches a helper |

## Where it runs

- **GitHub Actions** (`.github/workflows/bom-test-agent.yml`): only by hand since 2026-12-09 (Matte: "We will initiate everything manually from the buttons"; no
  schedule, no start on a push or a pull request)
  (the page has one button per agent: **Start a test run**, **Start a fix run**, **Start a review**, each opening its workflow). About two minutes.
- **How old the list is**: runs start by hand, so the page asks GitHub what changed on main since the run's commit. When
  a migration, a function or the agent itself changed, the page says **Main has changed since this run** with the start
  button beside it. A fix agent or review agent row whose pull request is closed or merged is not shown. A finding is
  never marked done by hand: it leaves the list in the first run after its fix is on main.
- **By hand**: `node tools/bom-test-agent/run.mjs --snapshot rows.json`, with Postgres 15–17,
  `postgrest` and `deno` on the machine (`BOM_TEST_PG_BIN`, `BOM_TEST_POSTGREST`,
  `BOM_TEST_DENO` point at them). `--only <regex>` runs some actions or scenarios.

| variable | what |
|---|---|
| `BOM_TEST_AGENT_KEY` | the agent's key: the edge function secret and the GitHub secret hold the same value, 32 characters or more |
| `BOM_TEST_SNAPSHOT_URL` | the Gateway function to copy the rows from |
| `BOM_TEST_REPORT_URL` | the Gateway function to report to |

The key reads every BOM row of Rushroom's organisation, supplier names and costs included.
Treat it like the service keys. It cannot change BOM data: `reportBomTestRun` writes only
`bom_test_runs` and `bom_test_results`.

## The Gateway side (migration 0100)

| | |
|---|---|
| `bom_test_runs`, `bom_test_results` | a run and what it found; in `TENANT_TABLES`; the latest 30 runs are kept |
| `bomTestSnapshot`, `reportBomTestRun` | the agent's two actions, `BOM_TEST_AGENT_KEY` (handlers/bom-test.ts) |
| `listBomTestRuns`, `getBomTestRun` | the page's two actions, Rushroom only |
| `_shared/bom-test-core.mjs` | what a report may hold, the summary, the order, what the page gets, `SNAPSHOT_TABLES` |
| `assets/bom-test-agent.js` | the page |

The page lists what someone must act on: gaps by severity with expected, actual and fix; gaps
the run before did not have are marked NEW; what the run before had and this one does not is
listed as fixed; then what has no scenario. Passed checks are not listed. It asks every 2 s
while a run reports and every 20 s otherwise. A run that has not reported for 3 minutes shows
as "Stopped reporting".

## Where a finding's fix stands (v551)

`getBomTestRun` gives each gap a `track` (`gapTracks` in `_shared/bom-test-core.mjs`): the newest fix case with the
finding's key (`caseKey`, shared with the fix agent) in the last 10 real fix runs, and the newest review decision on
that case's pull request. The page draws five steps and one line.

| stops or waits at | line |
|---|---|
| Fix, grey | No fix tried |
| Fix, red | Live data: a person decides · The test recipe stopped · The fix agent gave up: why |
| Fix, amber | The fix agent is working |
| Review, amber | Fix waits for a review · Yours to decide: reason |
| Review, red | Rejected by the review agent: reason · The fix pull request was closed (GitHub's answer) |
| Deployed, amber | Merged, not deployed |

## The buttons start the run (v552)

With the secret `BOM_AGENT_GITHUB_TOKEN` set on the functions (a fine-grained GitHub token, this repository only,
Actions: read and write), each button starts its agent's workflow on `main` (`startBomAgent`, admin) and shows
"running" with a link to the run (`bomAgentRuns`, asked every 20 s, every 4 s while one runs). A second start is
refused while one runs. The request names an agent (test, fix, review), never a file or a branch. Without the
secret, or for someone who is not an admin, the buttons open the workflow on GitHub.

## What closes a finding (v553)

Matte 2026-12-09: "it cannot just stale at some review and then nothing happens. I need to know how to close the findings."
A finding closes one way only: the next test run on main no longer finds it. Under its track every finding has a line
**Next: You | Agent | Developer** with the move and its button (`nextAction` in `assets/bom-test-agent.js`):

| where it stands | next |
|---|---|
| no fix tried, or its pull request was closed | Agent: Start a fix run |
| fix waits for a review | Agent: Start a review |
| rejected, pull request still open (advise leaves it open, and the fix agent skips a case with an open pull request) | You: close it, then start a fix run |
| yours to decide / approved | You: decide on, or merge, the pull request |
| merged, not deployed | You: deploy, then Mark as deployed |
| deployed | Agent: Start a test run |
| live data | You: the Product BOM tab that repairs the rows (Variants for missing variants; VALCYRA Studio BOM Link for mappings, Match the generic and Merge) |
| the fix agent gave up, or a recipe stopped | Developer |

A new live-data finding gets its tab in `DATA_NEXT`; without one the line has no button.

The probe "refuses staff who are not admin" read an admin check as the gate of every action below it in a handler, so
getBomTestRun (a read for all Rushroom staff) was reported. `adminGate` in `discover.mjs` gives the check to the action it stands under.

## Adding to it

- **A new BOM action, kind, function or trigger** needs nothing: it is found, gets the generic
  checks, and is listed under "No scenario yet" until a recipe covers it.
- **A recipe** is one entry in `scenarios.mjs`: `covers` (the actions), `kinds`, `dbFunctions`,
  `source` (where the rule is written) and `run(t)`. Pick rows by shape, never by id. `t.must`
  records expected against actual; `t.allowKeys` says which keys may resolve differently.
- **A new BOM table** goes into `SNAPSHOT_TABLES`, or the copy lacks its rows. The test fails
  until it is there.
- **An invariant** is one SQL query in `harness.mjs` that returns the rows that break the rule.

`tests/bom-test-agent.test.mjs` holds the pure rules, and fails when a recipe names an action
or database function that no longer exists.

## First run, 2026-12-09

Run in a cloud container against a copy of the live rows taken the same morning: 106 actions,
20 change kinds, 22 database functions and 37 triggers found, 19 scenarios run; 746 checks passed; 13 gaps
(5 critical, 4 high, 4 medium); 58 things without a scenario. The run against a second
throwaway Gateway as the receiver showed on the page. **Not run:** the GitHub workflow (it
needs the secret), and nothing against the hosted Gateway.

## Not checked: an empty database (2026-12-10)

The run no longer reports that a database built from the migrations alone has no organisation and no registers.
Matte: tenants are removed when the Gateway is rebuilt, so no seed is written. That all migrations apply to an
empty database is still checked.
