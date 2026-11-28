# Drawing worker

Renders the portal's drawing jobs with `drawset.py` on the Mac that has the
geometry kernel. Contract: `docs/DRAWING_RENDER.md` §5.

## Start

```
cd tools/drawing-worker
cp config.example.json config.json        # once; edit paths if they differ
python3 worker.py
```

Stops with Ctrl-C: the job in hand finishes first; a second Ctrl-C aborts it
(the portal gets `finishDrawingRender { error: "worker stopped by hand" }`).

Needs: Fusion connected to the portal (the add-in's `config.json` holds the
session token; `PORTAL_TOKEN` in the environment overrides it), the drawset
folder with `drawset.py` and `specs/*.yaml`, and the `~/.venvs/valcyra-draw`
venv. Without a token the worker refuses to start. The loop itself runs on
the system `python3` with the standard library; the venv python is shelled
out to for drawset and, when `pyyaml` is not importable, for YAML.

## What it does

Every `poll_seconds`: `pollDrawingRenderJob`. On a job: `download` →
`render` → `verify` → `upload` → `finishDrawingRender`, each step reported
before and after. A job has a `mode`: `issue` (a new letter, as always),
`iterate` (a candidate for the current draft; nothing on the drawing changes
until the engineer presses Keep — `docs/DYNAMIC_DRAWINGS.md` §3.7),
`sandbox` (a reference render, no drawing; below), or `features` / `catch`
(a part type's rules evaluated by `catch.py`, no render; below).

- `render` takes the spec body from the job (`spec_body`, the portal's copy
  of the template or spec as a JSON string, `docs/DYNAMIC_DRAWINGS.md` §3.2)
  and no longer opens `specs/<name>.yaml` — the file is read only for a
  portal that sends no body. `build_temp_spec` overlays the STEP path and
  the title-block facts as before; the job's `spec_patch` (a JSON string or
  null) is written under `patch:` in the temp YAML and merged by drawset
  after `derive_template`. drawset runs with `--png <tmp>/png` so sheet PNGs
  exist. The exact `spec_body` and `spec_patch` strings are sha256-hashed as
  received and echoed; the worker never canonicalises JSON and interprets
  nothing in the patch.
- `verify` reads drawset's `DRAWSET_SUMMARY` line (exit code 3 = rendered,
  verification failed, the summary names the first reason; `geometry_sha256`
  travels with `dimension_list_sha256`), records `summary.artifacts` (local
  pdf, pngs, `<set>_dimensions.json`, `<set>_entities.json`) and
  `unmatched_overrides`, and falls back to the prose block for a drawset
  without a summary. A patched job on a drawset that prints no summary fails
  here ("drawset predates spec patches") rather than rendering the unpatched
  template as a silent no-op.
- `upload`: mode `issue` uploads the PDF through `docUploadUrl` as today
  (that path stays the revision's `storage_path`) **and** uploads the PDF,
  every sheet PNG, `dimensions.json` and `entities.json` through
  `drawingRenderUploadUrl { job_id, file_name }` into
  `drawings/<drawing_id>/renders/<job_id>/`. Mode `iterate` does only the
  `renders/` uploads; the candidate PDF's `renders/` path is what
  `finishDrawingRender` receives as `storage_path`.
- `finishDrawingRender.result` carries `pages`, `drawset_version`,
  `verify_ok`, `dimension_list_sha256`, `geometry_sha256`,
  `spec_body_sha256`, `patch_sha256` (echoed), `verify { round_trip,
  completeness_missing, wall_flags, regression }`, `unmatched_overrides` and
  `artifacts { pdf, pngs[], dimensions, entities }` (storage paths).

On start and every 5 min: `registerDrawingSpecs` from `specs/*.yaml` (name =
file stem, title, number of parts, the RR numbers in the parts' STEP file
names, `template`, and `body` = the parsed YAML as a JSON object; the portal
keeps every distinct body as an immutable version and computes
`body_sha256` itself). Specs with more than one part are registered but
refused at render ("spec has N parts; a render job draws one part").

### Mode `sandbox` (a part type's reference render)

`docs/DRAWING_TEMPLATES.md` §4. The portal hands out a sandbox job from a
template item when no real job is waiting, so real work is always taken first.
The job draws a part on a template version and writes no drawing.

- Refused at claim, before download: a mode other than `issue`, `iterate`,
  `sandbox`, `features`, `catch` (`Unknown mode <m>`); a sandbox job without `spec_body`
  (`Sandbox needs a spec_body`) or with a patch (`Sandbox takes no patch`).
- The title block is `SANDBOX` / `S` with the CAD revision letter, so the
  change line reads `From CAD Rev <letter>`; drawset runs with the same flags
  as for an issue, regression pass included.
- A failed verdict (exit 3, `pass: false`, regression `FAIL`) is a result:
  `verify` is reported **failed** with the reason, the sheets are still
  uploaded and `result.verify_ok` is `false`. Missing sidecars, PNGs or PDF
  and any other exit code fail the job as for an issue.
- `upload` goes through `drawingRenderUploadUrl` only, the PDF as
  `sandbox.pdf` (the portal files it under
  `drawing-templates/items/<item>/renders/<job>/`); never `docUploadUrl`.
  `storage_path` is that artefact PDF.
- The worker reports `download`, `render`, `verify`, `upload` and never
  `register`; the portal writes that step in `finishDrawingRender`.

Behaviour test (stdlib, no network): `python3 tools/drawing-worker/test_worker_sandbox.py`
(also run by `node --test tests/`).

### A sandbox's own render (mode `sandbox` with a type body)

`docs/DRAWING_TEMPLATES.md` §4.4, §5.3 (phase 5). In a sandbox, Render draws a part with the Base
**and the sandbox's working copy** (its rules and edges) as the type body. The job is still mode
`sandbox`; the poll answer adds three fields: `purpose` (`reference` | `try`), `type_body` (the
working copy as a canonical JSON **string**; `null` for a reference render) and `type_body_sha256`.

- `type_body` on a job that does not draw (features, catch) is refused at claim
  (`Features takes no type body`); one that is not a string, or comes without `type_body_sha256`:
  `Type body without its fingerprint`. Since phase 6 an issue or iterate job carries one too when
  the drawing is on a type version (below).
- In `render` the string is hashed exactly as received and must equal `type_body_sha256`
  (`type body differs from its fingerprint`, before drawset runs). It is written **byte for byte**
  to `<temp>/type.json` (never re-serialised, never YAML, **never under `specs/`**: the next
  registration would read it back as a Mac spec) and handed to the engine on the same command line
  as before plus `--type <temp>/type.json`. No `--no-regression`: the engine still builds twice.
- In `verify` the summary's `type_body_sha256` (the engine's hash of the file it read) must equal
  it: `the engine drew another type body`.
- The finish result carries `type_body_sha256` and the per-rule keys of `DRAWSET_SUMMARY`: `rules`
  (with places, taken and pairs), `base_default`, `base_default_holes`, `rule_findings`, `overlaps`,
  `lost_partners`, `not_drawn_yet`, `edges`, `layout`, `bands_moved`, `rule_rows`, `shall_be`,
  `misprints`. The `verify` step's `data` carries the counts only (`rules`, `base_default`,
  `findings`). The portal refuses a sandbox render whose result does not echo the fingerprint
  (`The worker drew without the sandbox's rules; restart the worker`): that is what a worker
  started before this change answers, since it ignores `type_body` and draws the Base alone.
- A failed verdict (exit 3) is a result as for the reference render; the reason shown is the first
  rule finding in the engine's words (`Pin pairs, front: found 8, at least 99`), then
  `n rows differ from what the rules resolve`, the first "shall be" finding, `n misprints`, and
  only then the regression line.
- **Exit 4** is the engine's named failure before any sheet (`failure` and `failure_kind` in the
  summary: an edge test that cannot tell, a rule the selector cannot evaluate). In mode `sandbox`
  WITH a type body (a sandbox's own render) that is a **result**: `render` is reported `failed` with the reason, `verify`
  and `upload` `skipped`, nothing is uploaded, and the worker calls `finishDrawingRender { job_id,
  source_sha256, result: { failure, failure_kind, rule_findings, edges, type_body_sha256,
  spec_sha256, spec_body_sha256, source_sha256, drawset_version, verify_ok: false, artifacts: null
  } }` with no `storage_path`, `file_name` or `sha256`. In mode `issue` / `iterate`, and in mode
  `sandbox` with no type body (the reference on the Base alone), exit 4 fails the job with the
  reason in words (no traceback tail): a done item without sheets must never stand as a type's
  reference.

Tests: `python3 tools/drawing-worker/test_worker_sandbox.py` (a fake engine that takes `--type`),
and `python3 tools/drawing-worker/test_worker_type.py` — the **real** engine through the worker on
Side Panel Left Rev B and Side Panel Shared Rev F with `proofs/types/side_panel_seed.json` (four
renders, about 40 s; skipped when the venv, `drawset.py`, the seed or a STEP is missing). It writes
nothing into the drawset folder.

### Modes `features` and `catch` (a part type's rules, no render)

`docs/DRAWING_TEMPLATES.md` §3.9, §10.3 item 13. The catch answers "which holes
does each rule take, on the reference and on every part": it needs the STEP's
raw features and no views, so it runs `catch.py` in the drawset folder (with
the venv python) instead of `drawset.py`.

- `features`: the poll carries `id`, `template_item_id`, `step_url`,
  `step_file_name`, `cad_sha256`. `download` as for a render (sha checked);
  `render` = `catch.py features <STEP> --out features.json` (the engine's
  sha of the file must equal the download's); `verify` and `upload` are
  reported **skipped**. Then `finishDrawingRender { job_id, result: { mode:
  "features", features_format, features, cad_sha256, drawset_version } }`;
  the portal caches the features per (CAD file, sha, `features_format`).
- `catch`: the poll carries `id`, `template_item_id` and `catch_input` (the
  rules, the edges, the Base datums, every part with its cached features or
  null, and an optional mark; an object, a JSON string is read too).
  `download` is **skipped**; `render` = `catch.py catch catch_input.json
  --out catch.json`; `verify` and `upload` **skipped**. Then
  `finishDrawingRender { job_id, result: { mode: "catch", catch: <catch.py's
  answer>, drawset_version } }`. A part without features is the engine's
  `no_features`, a failed edge test its `failed` with the reason: both are
  results, not job errors.
- Refused at claim: either mode without `template_item_id` or with a patch,
  `features` without `step_url`, `catch` without a `catch_input` object.
  A `catch.py` exit other than 0 (malformed input, a missing STEP) fails the
  job with its last stderr lines, as a drawset failure does.
- No regression pass, no PDF, nothing uploaded, nothing written to `specs/`.
  `drawset_version` also turns `-dirty` when `catch.py` or `step2d.py`
  differ from HEAD (only for these modes; an issue's version is unchanged).

Behaviour test (stdlib, a fake `catch.py`; one test runs the real one on the
Rev B STEP when the venv and the drawset folder are there):
`python3 tools/drawing-worker/test_worker_catch.py`.

### A preview row (mode `preview`), the title block line, one way in

`docs/DRAWING_TEMPLATES.md` §5.3, §5.5, decisions 8 and 11 (phase 6). A sandbox that is put forward is
drawn on every drawing and every part of its type before it can be saved. One job is one row.

- **The poll** carries `candidate` `{ spec_body, spec_body_sha256, type_body | null,
  type_body_sha256 | null, title_block }` and, when the row has a drawing, `before` (the same five:
  what the drawing is on now). `spec_patch` / `patch_sha256` at the top level are the drawing's own
  patch, **one for both sides**; a part without a drawing has neither a `before` nor a patch.
  Refused at claim: `Preview needs a candidate`, `Preview needs a template_item_id`,
  `Preview needs a step_url`, `Preview's current side has no spec_body`,
  `Type body without its fingerprint` (either side).
- **render** runs the engine once per side, `before` first, both from the one downloaded STEP, each
  in its own folder: `<temp>/before/` and `<temp>/candidate/` hold that side's temp spec, its
  `type.json` (byte for byte, never under `specs/`), `out/`, `png/` and the engine's stdout. The
  command line is the one above. Exit 0, 3 and 4 are **results**; a crash, a timeout (300 s a
  side), an exit 4 without its reason, or an engine that echoes another type fingerprint fail the
  job (`candidate: the engine drew another type body`). Detail: `before 9 s · candidate 10 s`, or
  `… · candidate not drawn: <reason>` with the step `failed`.
- **verify** reads, per side that drew, the summary, the `.sources.json` sidecar and the STEP sha
  (`before: sidecar STEP sha differs from the registry`). `sheets_identical` compares the two
  sets of sheet PNGs pixel by pixel with the **title block's change column masked** (it names the
  template and so differs by design; the rest of the block, the general tolerance cell included,
  is compared): a small numpy + PIL script run with the venv python, the loop
  itself stays standard library only. `None` when a side has no sheets, `False` when the number
  of sheets or a sheet's size differs. `geometry_same` compares the engine's two geometry shas;
  that sha covers (feature, kind, value) of every row, so it is `False` as soon as a hole is
  measured from another edge: it says "the same numbers of the same kinds", not "the same part"
  (the STEP sha says that). The step is `passed` when the candidate passes, else `failed` with its
  reason, **and the job goes on**.
- **upload**, whatever the verdict, nothing from a side that was not drawn: the candidate's
  `preview.pdf`, `<set>_sN.png`, `dimensions.json`, `entities.json`; the current side's
  `before_<set>_sN.png` and `before_dimensions.json`. `drawingRenderUploadUrl` only, never
  `docUploadUrl`. `skipped` when neither side drew.
- **finish**: `finishDrawingRender { job_id, source_sha256, storage_path: <candidate pdf | null>,
  file_name: "preview.pdf", sha256, result }`, `result = { mode: "preview", drawset_version,
  source_sha256, verify_ok (the candidate's), sheets_identical, sheets_compare: [{ sheet, same,
  differing_px, masked_px }], geometry_same, spec_body_sha256, type_body_sha256, patch_sha256 (the
  candidate's), before: side | null, candidate: side, artifacts: { before: { pngs, dimensions } |
  null, candidate: { pdf, pngs, dimensions, entities } } }`. A side: `{ exit, verify_ok, failure,
  failure_kind, reason, spec_body_sha256, type_body_sha256, patch_sha256, dimension_list_sha256,
  geometry_sha256, sheets, n, verify: { round_trip, completeness_missing, wall_flags, regression },
  unmatched_overrides, unmatched_rules, misprints, unlinked_rows, seconds }` plus every per-rule key
  above (present, `null` when the engine named none). `failure` is set only for exit 4; `reason`
  is the one line of a failed verify. A fingerprint that was not sent comes back `null`.
- **A type body on a real render.** An issue or iterate job of a drawing that is on a type version
  carries `type_body` + `type_body_sha256` beside the Base's `spec_body`; it is drawn as a sandbox's
  render is and the finish result echoes `type_body_sha256` (the portal fails the job without it:
  `The worker drew without the type's rules; restart the worker`). Exit 4 there fails the job.
- **The title block names the template.** `title_block.template` (`Side panel v2 · Base v3`,
  `Base v3`; absent for a legacy per-part spec) is printed in the change column under
  `From CAD Rev B · b5dcc866`, by the temp spec's `change` lines: no engine change, no new flag.
  One line up to 28 characters; longer, one line per ` · ` part, each cut to 28 with the NAME
  shortened and the version kept (`Adjustable shelf with p… v12`).
- **One way in.** Once the Base (`flat_panel`) has a version in the portal, `registerDrawingSpecs`
  makes none from the Mac's file and answers `refused: [{ name, reason }]`. The worker still sends
  every file (the portal decides). It logs `flat_panel: change the Base on Drawing Templates; the
  file is put back` as a warning when the file differs from the portal's current version (a hand
  edit), at DEBUG otherwise, and the mirror writes the portal's version back (the edited file is
  kept as `.bak`). The mirrored file's header says so. Per-part specs stay the Mac's.

Tests: `python3 tools/drawing-worker/test_worker_preview.py` (a fake engine, 43 tests, 2 s) and
`python3 tools/drawing-worker/test_worker_preview_real.py` — the **real** engine and the real pixel
compare on Side Panel Left Rev B and Side Panel Shared Rev F (nine renders, about three minutes;
skipped when the venv, `drawset.py`, a type body or a STEP is missing). Its case (d) is M3 offline
and records a finding: a type seeded from the left patch does **not** read "No difference" on
Side Panel Left today, because composing Base + type moves ten rows whatever the type holds (eight
c/c rows gain the Base's ±0.2; the two Ø2 in the top edge are measured from the other face).

**Restart the worker before the first Decide.** A worker started before preview mode refuses the
job at claim (`Unknown mode preview`); the row reads `The worker is from before previews; restart
the worker` and the preview must be asked for again.

The "claimed" log line names the part on template jobs (it printed `?` for
sandbox jobs): sandbox and features name the title block's part name or the
job's component, catch names the template item, the number of parts and rules.

**Restart the worker before the first catch is asked for.** A worker started
before these modes refuses the job at claim (`Unknown mode features`); the
item fails and the catch must be asked for again.

**Restart the worker before the first Render in a sandbox.** A worker started
before the type body ignores it, draws the Base alone and uploads that; the
portal refuses the result (`The worker drew without the sandbox's rules;
restart the worker`), so nothing wrong is shown, and the render must be asked
for again after the restart.

**Restart the worker before the first reference is chosen.** A worker
started before sandbox mode claims the job, renders it and only then fails
at upload with `unknown job mode 'sandbox'`; the item fails and the
reference must be chosen again.

## Writes

| where | what |
|---|---|
| `tools/drawing-worker/worker.log` | every poll error, claim, step, finish; drawset's stdout/stderr at DEBUG (gitignored) |
| `$TMPDIR/drawing-worker-*/type.json` | a sandbox's working copy, exactly the string the poll carried, for `--type`. Removed with the folder; never under `specs/` |
| `$TMPDIR/drawing-worker-*/before/`, `…/candidate/` (preview) | per side: the temp spec, `type.json` when that side has a type, `out/`, `png/`, `drawset.stdout.txt` / `drawset.stderr.txt`. Removed when the job is done; kept when it fails |
| `specs/flat_panel.yaml` (+ `.bak`) | the mirror: the portal's current Base version, written back when the file differs from it |
| `$TMPDIR/drawing-worker-*/` (features / catch) | the STEP (features), `features.json` or `catch_input.json` + `catch.json`. Removed when done, kept on failure |
| `$TMPDIR/drawing-worker-*/` | the STEP, the temp spec (with `patch:` when the job carries one), `out/` with the PDF, `.sources.json`, `<set>_dimensions.json` and `<set>_entities.json`, `png/` with one PNG per sheet, `drawset.stdout.txt` / `drawset.stderr.txt`. Removed when the job is done; kept when it fails (the log names the folder) |
| the portal | mode `issue`: the PDF under the documents bucket (`docUploadUrl`) and the issue on the drawing (`finishDrawingRender`); every mode: the PDF, the sheet PNGs, `dimensions.json` and `entities.json` under `drawings/<drawing_id>/renders/<job_id>/` (`drawingRenderUploadUrl`) (mode `sandbox`: `drawing-templates/items/<item>/renders/<job_id>/`, no drawing); the spec catalogue with bodies (`registerDrawingSpecs`) |

Nothing is written into the drawset folder.

## Check without the portal

```
python3 worker.py --catalogue                    # the registerDrawingSpecs body (with each spec's parsed body), from the real specs
python3 worker.py --dry-spec side_panel_left     # the temp spec that spec would render with
python3 worker.py --dry-spec doors_m             # "would fail at render: spec has 2 parts; ..."
```

## config.json

| key | meaning |
|---|---|
| `portal_url` | portal-api function URL |
| `token_file` | the add-in's `config.json`, relative to this folder |
| `drawset_dir` | folder with `drawset.py`, `catch.py` and `specs/` |
| `python` | the venv interpreter drawset runs with |
| `poll_seconds` | poll interval |
