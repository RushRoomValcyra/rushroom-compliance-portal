# BOM review agent

Matte, 2026-12-09: "How could we build other agents to control what this fix agent merge and deploys?" and then
"build the review agent". The fix agent (docs/BOM_FIX_AGENT.md) only opens draft pull requests. The review agent
judges each one and sorts it three ways. Only "merge" is merged, and only by this agent. Nothing here deploys.

| verdict | when | what happens |
|---|---|---|
| merge | server code, tests and docs only; small; proven again on main as it is now; a second model, reading it cold, says it enforces a rule that is already written down | marked ready, squash merged, labelled `bom-review-merged`; the test agent is started on main |
| needs Matte | a migration, a page change, a big change, a suspicious line, a new business rule, or the reviewer is unsure | labelled `needs-matte`, a comment says why; it is not judged again unless asked for by number |
| reject | a guardrail broken, a migration number main already holds, a merge conflict, the proof fails on today's main, or the reviewer finds a fault | closed, branch deleted, labelled `bom-review-rejected`; the reasons go into the fix agent's next brief |
| wait | the run broke, advise mode, or today's merges are used | nothing; judged again next run |

## The loop

1. A person presses Start a review (optionally with a pull request number). `.github/workflows/bom-review-agent.yml` starts.
   A pull request opened by Actions starts no workflow of its own, so the review agent runs the unit tests itself.
2. **Job `judge`** (`tools/bom-review-agent/judge.mjs`), read-only token. Per open `bom-fix/*` pull request, at most 3:
   main with the pull request merged in; the file rules; the unit tests and the test agent on main and on the merge,
   same copy of the live rows; then Claude, with Read, Glob and Grep only, answers in a fixed JSON shape. It writes
   `decisions.json`.
3. **Job `act`** (`tools/bom-review-agent/act.mjs`), main's code only. It checks again that the pull request and main
   have not moved, runs the file rules again on GitHub's own file list, then does what was decided. At most one merge a
   run: the next pull request must be proven against the main that merge made.
4. Nothing starts by itself after a merge (Matte 2026-12-09): the test agent, the fix agent and the review agent each start
   from their button.

## The rules

All in `tools/bom-review-agent/rules.mjs`; `tests/bom-review-agent.test.mjs` holds each one.

| rule | what it stops |
|---|---|
| Only an open pull request by `github-actions[bot]`, branch `bom-fix/*`, from this repository, onto main | merging anything a person or a fork opened |
| Merge only: `portal-api/**`, `_shared/**`, `tests/*.test.mjs`, `docs/**`, `CLAUDE.md` | a migration or a page change going live without a person |
| At most 8 files and 250 changed lines to merge | a large change nobody read |
| A line that reads the environment, spawns a process, fetches a URL or names a token goes to a person | code that runs later with keys |
| The fix agent's `checkDiff` runs again | the fix agent's own check being the only one |
| An added migration whose number main already holds is rejected, with the next free number | two files with one number: git merges them, the next `db push` breaks |
| The proof is made again, on main as it is now | a fix that was right yesterday |
| The model can only lower the verdict. Unreadable, unsure or "new rule" is a person | a persuasive pull request talking its way in |
| The exact commit that was judged is merged (`sha=`), never onto a main that moved | a branch changed between judging and merging |
| 3 pull requests a run, 1 merge a run, 3 merges a day, a spend limit per review (`BOM_REVIEW_BUDGET_USD`, default 4) | running away |
| A case rejected twice is left to a person by the fix agent | the two agents arguing forever |
| The fix agent may not change `tools/bom-review-agent/**`, its test or any workflow | the fixer loosening its reviewer |
| Repository variable `BOM_REVIEW_AGENT`: `off`, `advise` (judges and reports its verdicts to the Gateway; never merges, closes, labels or comments), anything else merges | everything |

Known limit: the `judge` job runs the pull request's code (tests, the throwaway Gateway) and then writes
`decisions.json`. Code in a pull request could in theory write that file. So `act` trusts nothing in it about files:
it reads them from GitHub again and applies the same rules, and a migration, a page or a workflow can never be merged
by it. What `act` cannot re-check is the proof and the model's opinion. The `judge` job holds no token that writes and
no Gateway key after the snapshot is fetched.

## What a person does

- **Product BOM → Test agent → Review agent** lists two things only: pull requests left to you ("Decide" opens it),
  and merged fixes that are not live yet ("Mark as deployed" after the deploy line; admin only).
- **Deploy.** A merge of server code is on main, not live. Deploy as CLAUDE.md says; the comment on the pull request
  says which functions.
- **Overrule.** Merge, close or reopen any pull request by hand. Remove the label `needs-matte` to have it judged again.

## Hosted side

Migration 0103, `bom_review_decisions` (one row per pull request and commit). `reportBomReview` takes the test agent's
key (`BOM_TEST_AGENT_KEY`); `markBomReviewDeployed` takes a signed-in admin; `getBomTestRun` answers
`review {decide, deploy}`.

## Not built

A release agent (staging project, deploy, smoke test, rollback). Until then every deploy is a person's.

## What the Gateway shows of a verdict (v551)

Every finding on Product BOM → Test agent carries a track: Found, Fix, Review, Merged, Deployed. A rejected fix
stops at Review in red with the first reason and a link to the pull request; a fix left to Matte waits there in amber.
The verdicts reach the Gateway in `advise` mode too (only a dry run started by hand reports nothing). After a merge
the review agent starts no other agent: the test agent's button does that.
