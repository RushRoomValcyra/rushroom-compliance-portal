# Ask thread, Phase 0: one real conversation

`docs/ASK_THREAD.md` §11.2 Phase 0, run as decision 11 (a): a script the owner runs on the Mac with
his own key. It answers the three things the design rests on and nobody has seen (§12), the
streaming question of decision 9 (b), and what an answer looks like when the scope changes between two
Sends (decision 7 (b)).

## Run

```
cd /Users/famqvick/Developer/rushroom-compliance-portal
node tools/ask-thread-phase0/run.mjs --dry          # builds and prints the requests; no network, writes nothing
node tools/ask-thread-phase0/run.mjs                # the run; needs ANTHROPIC_API_KEY in this shell
```

Node 20 or later, no install. The key is read from the environment, sent only to
`api.anthropic.com`, and never printed or written (the results file is refused if it would hold it).

## What it sends

Five calls to `claude-opus-4-8`, about a minute or two in all:

| call | what |
|---|---|
| 1 to 3 | a three-turn thread on one drawing: user / assistant / user, the assistant turns being the model's own earlier answers **written back as our JSON** (cut, validated and address-checked as the engineer would see them, no thinking replayed). Schema = `PROPOSAL_SCHEMA` with `reply` added first and required. Three cache marks with `ttl: "1h"`: after the system block, after the opening context, at the end of the newest message. `max_tokens` 16000. **Each of the three is sent with `stream: true`** (decision 9 (b), §3.4, §8.3), and `reply` is read out of the unfinished JSON as it arrives. **Each user message begins with its SCOPE line** and the opening context holds none (decision 7 (b), §3.4): callout, then drawing, then drawing, so the scope changes on the second Send and that message says so in a second line |
| 4, 5 | today's request exactly as the handler sends it (unstreamed, one mark, default lifetime, no `reply`, 4000, the scope in the block), twice: does today's single mark give a cache read at all (§3.4) |

Nothing is a copy that can drift. The system prompt, the schema, the row wording, the model, thinking,
effort and API version are read out of `supabase/functions/portal-ai/handlers/drawing-spec.ts` and
`_shared/env.ts` as text, the vocabulary, the validator and the address matching come from
`_shared/drawing-spec-core.mjs`, and the script stops with `STOPPED: …` if any of it is not where it
expects. The Base is `fusion_scripts/specs/flat_panel.yaml`. The conversation: two Ø8 depth rows marked,
"tighten depth on these to +0.3/-0.1" under This callout, then "no, only the upper one …" under This
drawing, then a request that is a CAD change (a refusal is expected, with the proposal kept).
`--scope a,b,c` chooses the three scopes; `--ask1/2/3` the words.

Three things here are this script's own wording, because the code that will fix them does not exist yet:

- The system prompt is version 1 as it is today. Version 2 (the conversation rules of §4.2, which tell
  the model to work the proposal out again under a new scope and to say so) is not written; what `reply`
  is for is said only in the schema field's description. Read the answers with that in mind.
- The SCOPE line uses today's label (`SCOPE CHOSEN BY THE ENGINEER: …`). The second line on a change,
  `THE SCOPE CHANGED SINCE YOUR LAST ANSWER: from … to …`, is this script's wording.
- An operation whose address matches no dimension row is replayed as a portal refusal with the detail
  §3.5 gives ("the address matches no row of this issue"); its category (`ambiguous`) is this script's choice.

## The dimension list

It needs a `<set>_dimensions.json` written by `drawset.py`. It looks, in order, at `--dims <path>`,
`$ASK_PHASE0_DIMS`, `/tmp/ask-thread-phase0/`, `fusion_scripts/proofs/` and `/private/tmp/proof/`
(the template render of 2026-11-26, gone after a restart). To write one (24 s, checked 2026-11-29):

```
cd "/Users/famqvick/Documents/Claude/Projects/VALCYRA Interiors/fusion_scripts"
/Users/famqvick/.venvs/valcyra-draw/bin/python drawset.py specs/flat_panel.yaml \
  --step step/VALCYRA_RevB_Side_Panel_Left_RR-202609-G26N4P8A.step \
  --title "Side Panel Left" --number RR-202609-G26N4P8A \
  --out /tmp/ask-thread-phase0 --png /tmp/ask-thread-phase0
```

This is a local render of the Base on the Rev B STEP, not a production drawing's list: the drawing
line in the context says `PHASE0-LOCAL` unless `--number` and `--title` are given.

## What it prints and writes

Per call: accepted, or the API's error verbatim; `stop_reason`; input, cache-write, cache-read and
output tokens; seconds; whether the pieces of text put together parse as the schema's object; the reply,
request line, operations, refusals and questions. For each streamed call also: seconds to the first
event, to the first piece of text, the reply's first and last piece and how many pieces it came in,
and the end. Then the verdicts:

- our JSON accepted as the assistant turns (calls 2 and 3)?
- every answer valid against the schema? is `reply` the first key of every answer?
- the answer under the changed scope: valid, how many operations, and whether its reply names the scope
  (a word search; whether it is the whole proposal and says what the scope did is for a reader)
- a cache write on call 1, cache reads > 0 on call 2 and on call 3, and did call 3 read more than call 2
  (the thread itself cached, with the earlier answers replayed without their thinking)?
- seconds to the end per call, the median and the longest, and whether the longest is under the
  120-second stop of §3.6. "Near" is flagged from 90 s; that line is this script's, the document names none.
  (The 30-second line of an earlier draft of §8.3 is gone and is not evaluated.)
- streamed with the strict schema and adaptive thinking: accepted? seconds to the first piece of text
  (the silent part); does the reply arrive in pieces or in a lump; is it complete before the answer
  ends; is what was read while it came the final reply?
- does today's single mark write on a first call and read on a second? **This can come out NOT SHOWN:**
  calls 1 to 3 mark the same system text minutes earlier, and if the first of today's two calls already
  reads, nothing is learnt about today's own mark. Then wait an hour and run `--only-today`.
- an estimate of what the run cost
- **BEFORE PHASE 1**: whichever of decision 11's conditions the script saw (assistant turns refused,
  streaming refused, `reply` not first, the reply in one lump, a call past 120 s)

The same, with every answer in full, goes to `tools/ask-thread-phase0/phase0-results-<time>.json`
(`--out` to choose; `--save-bodies` adds the request bodies). **Exit code 0 when none of those
conditions was seen, 1 when one was**, 2 when the script could not run. No cache reads is not one of
them (decision 11: acceptable). If a call gives no usable answer, a stand-in of the same shape is
replayed so the later calls still test acceptance; the verdict says when that happened. A second run
within the hour finds the first run's cache entries: call 1 then reads instead of writing, and says so.

## What it costs

About 6,000 input tokens a call by character count (the real counts are what the run reports). At list
price, $5 and $25 per million tokens in and out, a one-hour cache write at twice input and a read at a
tenth: roughly **20 to 50 cents** for the five calls, most of it output and thinking; with no cache
working at all, still under a dollar. `--skip-today` leaves out calls 4 and 5; `--only-today` sends only
those two; `--no-stream` sends the three turns unstreamed, and decision 9 (b) is then not measured.

## What it does not touch

No database, no storage, no edge function, no deploy. **Nothing is written to production and nothing is
recorded in `ai_usage_events`**: the spend shows only on the Anthropic account of the key used. The
numbers are meant to be pasted into `docs/ASK_THREAD.md` §8 and §12.

`ASK_PHASE0_MOCK_URL=http://127.0.0.1:<port>/…` points the script at a stand-in server on this Mac to
test its own plumbing; only a 127.0.0.1 address is taken and the real key is never sent to it.
