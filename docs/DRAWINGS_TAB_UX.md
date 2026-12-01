# The Drawings tab — rename and UI/UX proposal

Status: PROPOSAL, 2026-11-25. Nothing here is built. Three independent
reviews of the tab (daily engineering use, release control and the supplier
boundary, PLM information architecture) were synthesised into this list; the
evidence lines point at the code as it stands (`assets/app.js`,
`renderDrawings` from line 12112).

## 1 What the tab is

The top-level tab called **Drawings** holds four things: the CAD Models
register (3D source, Rev letters), the Drawings register (controlled 2D
documents, Issue letters), the Surgery Templates register (physical jigs,
each a drawing of type `surgery_template` with faces and QR codes) and the
change-order test agent. The word "Drawings" then appears three times before
the first table row: the tab, the sub-tab, the card heading. Nobody looking
for a Fusion model or a jig has a reason to click "Drawings".

## 2 The name

| Candidate | Case | Verdict |
|---|---|---|
| **CAD & Drawings** | Literal. Names the two registers it holds. What an engineer says ("skicka CAD och ritningar"). Honest today with no other move. | **Recommended now** |
| **Engineering** | The department word; the owner of CAD, drawings and the BOM. Honest only once the Product BOM leaves "As Operated" (ROADMAP already flags that misfiling). Then: Parts · CAD Models · Drawings · Surgery Templates. | Recommended as the second step |
| Product Definition | PLM umbrella (Windchill/Teamcenter sense). Covers the BOM too, but abstract to a supplier and longer than every sibling tab. | Possible, not preferred |
| Design Data / Engineering Data | PLM-tool speak. Nobody at a furniture company calls a drawing "data". | No |
| Technical Documentation | In a CE portal this means the Annex IV technical file, which is the As Operated side. Misleads. | No |

Sub-tabs in data-flow order, since a drawing is made from a CAD revision:
**CAD Models · Drawings · Surgery Templates**, landing on CAD Models.
`supplier.html` keeps "Drawings": for a supplier the tab is only released
drawings, and nothing else should be offered there (see §4).

## 3 Structure

1. **One sub-tab bar, not three stacked ones.** Surgery Templates becomes a
   sub-tab. Today it is a chip in the row "Engineering | Surgery Templates |
   All" under the Drawings register, where selecting it throws the table
   away and renders a different screen with different objects. "All" (jig
   drawings mixed into the drawing list) is deleted; a template's own card
   already links its drawing. The chip "Engineering" goes with it, which also
   frees the word for the top tab later.
2. **No card heading repeating the sub-tab name.** The count moves into the
   toolbar ("51 models").
3. **The test agent lives with its subject.** The robot button moves from
   the sub-tab bar into the CAD Models toolbar beside Refresh, with the word
   "Test agent" next to the icon, and its panel mounts inside the CAD
   Models register. Today it is an unlabeled icon that opens above whichever
   register is showing, turns Release-green when active, and is visible
   while looking at surgery templates where it means nothing.

## 4 What the supplier gets

Today the supplier shell renders the Drawings | CAD Models bar, the Surgery
Templates chip, six status chips and the Free drawings chip, and the server
refuses or empties all of them (`listCadModels`, `listSurgeryTemplates` are
Rushroom-only; a supplier's `listDrawings` returns released issues only). A
supplier can click five things that only fail. For the supplier role: one
register, no sub-tab bar, no type bar, no status chips, no Free drawings
chip; columns Number · Title · Issue · Belongs to · Supplier drawing no.

## 5 The registers

### CAD Models

| Today | Proposed |
|---|---|
| ▶ · Part no. · Component · Formats · Rev · Status · Preview / Release / Fusion | ▶ · Part no. · Part · **Rev** (letter + chip, "F Released · G Draft" when two facts) · **Drawings** (each depicting drawing: number + released issue, then the §5.4 warning chips) · **Supplier sees** (Rev C, or —) · Updated · Preview / Fusion |
| Formats column (badges) | Inside the expanded row only; the register answers "is there a STEP" by the Preview button being enabled |
| Status column | Dropped: the chip in the Rev cell is the status |
| No sort, server order, cached | Sortable headers (the Drawings register already has the sorter), default newest update first, reload on window focus so a send from Fusion shows up without Refresh |
| Status filter Draft / Released | The five statuses, same chip row as Drawings |
| Amber notice paragraph explaining auto-stamp and release | Removed |

This makes the CAD register the part-centric coherence view STATUS_MODEL
§7 promises and §5.4 says should be here. `listCadModels` must return the
depicting drawings and `statusSummary` per model (the same helper
`getComponentCad` uses). The warnings exist today and are thrown away: the
expanded row calls `getComponentCad`, receives `summary`, and never reads it.

### Drawings

| Today | Proposed |
|---|---|
| Number · Title · Issue · Status · Belongs to · Supplier no. · Used on · Supplier (Yes/No) | Number · Title · **Issue** (letter + chip) · **Part** (name + part no.; "+2" only when used on more than one; "free" when unowned) · **Supplier sees** (Issue B, or —) |
| Search matches number and title only | Search matches number, title, part name, part number, supplier drawing no. in both registers, same placeholder |
| "Supplier" Yes/No | Replaced by the derived fact: a drawing with the flag on but no released issue is invisible to the supplier, and the column says Yes today |
| "Supplier no." / "Supplier ID" / "Supplier drawing number" (three names, one field) | "Supplier drawing no." everywhere; "Supplier issue" for their revision |
| "Belongs to · #2" | The counter goes; the drawing's role (depicts / installation / wiring) is the fact worth showing if any |
| Empty-state paragraphs | "No drawings." |

The drawing surface rail gains one row, **Made from**: "CAD Rev B ·
1a2b3c4d" when the issue records its source STEP (`source_cad_file_id` /
`source_sha256`), nothing otherwise. The portal stores this fact and no
screen shows it.

## 6 Release

- **The row button.** A green primary Release sits on every draft row in a
  register of 51 drafts, and CAD goes draft → released in one native
  `confirm()`. Proposed: Release leaves the main row and lives in the
  expanded revision group, where the letter, chip, files and stamps are
  visible; it is not the primary colour.
- **A release modal with facts, not a confirm().** One fact per line, labels
  outside: Rev · Files (or "none") · Supersedes · Drawings of this part (each
  with its released issue) · Warnings (§5.4 chips) · Supplier will see. The
  data is one `getComponentCad` call the button already makes. The same
  modal serves drawing release from the surface.
- **Zero files.** The server lets a revision be released with no file
  (ROADMAP records the same for drawings). Proposed: refuse server-side.
- **Same discipline in both registers.** A drawing row gets the same
  expandable revision group as a CAD row (letter, chip, who/when, Mark
  checked / approved / released). Today one register releases in one click
  and the other in three screens.

## 7 Vocabulary and copy

- One chip set for both registers: All · Draft · Checked · Approved ·
  Released · Superseded, reading the current revision.
- "Part" as the heading in both registers (not "Component").
- Letters bare in cells, the word only in the header ("Issue" / "Rev").
- Drawing copy that says "Rev A" or "advances the revision letter of every
  part" is deleted (it also describes a model that no longer exists).
- Every `.notice` paragraph on the tab is removed; the amber class is
  reserved for the §5.4 warnings and a failed load. Empty states are a noun
  phrase.

## 8 New drawing modal

Three stacked steps with helper sentences and a review step that collects
projection angle, sheet size and scale, which no screen displays (ROADMAP
calls this the "accepted and displayed nowhere" pattern). Proposed: keep the
order part → file → review, lay the review as one row (Title · Supplier
drawing no. · Supplier issue · Supplier), labels above, "Free drawing" as a
bare checkbox, and drop the three undisplayed fields from the form and the
AI schema unless a place is chosen to show them.

## 9 Order of work

| Step | Scope | Effort |
|---|---|---|
| A | Rename the tab; one sub-tab bar with Surgery Templates; remove headings, notices, help copy; supplier shell reduced to its register; test agent into the CAD toolbar | small, frontend only |
| B | CAD register: Drawings + Supplier sees + Updated columns, sort, five-status filter, focus reload; `listCadModels` returns depicting drawings and summary | medium, frontend + portal-api |
| C | Drawings register: columns, search, Supplier sees, one name per field; "Made from" in the rail; `listDrawings` returns the owner's part number | small, frontend + portal-api |
| D | Release: modal with facts, button out of the main row, zero-file refusal, revision group on drawing rows | medium, frontend + portal-api |
| E | New drawing modal as one row; drop undisplayed fields | small |

A, B and C can go in one release. D changes behaviour and deserves its own.

## 10 Decision and contract — 2026-11-25

Decided by ziirvass: **CAD & Drawings**, steps A + B + C in one release.
`supplier.html` keeps "Drawings". Release (D) and the modal (E) wait.

### API additions (portal-api), backwards compatible — fields added, none removed

**`listCadModels`** — every row additionally carries:

| field | meaning |
|---|---|
| `drawings` | the drawings linked to the model's part through `drawing_components`: `[{ id, drawing_number, title, role, current_revision, current_status, released_revision, is_supplier_visible }]`, depicting first, then by number |
| `warnings` | `statusSummary({ drawings, cad }).warnings` for the part, the same computation `getComponentCad` makes: `[{ code, text, drawing_id? }]` |
| `supplier_sees` | the released Rev letter, or `null` (what a supplier may build from) |
| `updated_at` | the newest `created_at` among the model's revisions and files, else the model's `created_at` |
| `current_revision_id` | id of the current revision (saves the register one `getComponentCad` per release) |

Three more queries in total, not per model: `drawing_components` for all
component ids, `drawings` for those ids, `drawing_revisions` for those ids.

**`listDrawings`** — every row additionally carries `owner_part_number`
(the owner component's part number, `""` when free) and `supplier_sees`:
the released issue letter when `is_supplier_visible` and a released issue
exists, else `null`. The supplier role already receives released issues
only; for them `supplier_sees` equals `revision`.

**`getDrawing`** — every revision additionally carries `source_cad`:
`{ cad_revision, file_name, sha_short }` when `source_cad_file_id` resolves
to a `cad_model_files` row (its `cad_model_revisions.revision`), else when
`source_sha256` matches a file's `sha256`, else `null`. `sha_short` is the
first eight hex characters.

### Frontend (assets/app.js, index.html, supplier.html), cache v456

A. `index.html` tab text "CAD & Drawings" (ids unchanged). Rushroom shell:
one sub-tab bar CAD Models · Drawings · Surgery Templates, landing on CAD
Models; the type bar (Engineering / Surgery Templates / All) is deleted and
the Drawings register shows `drawing_type !== "surgery_template"` only;
Surgery Templates renders the existing template screen in its own content
element. Supplier shell: the drawings register alone, no sub-tab bar, no
status chips, no Free drawings chip, columns Number · Title · Issue · Part ·
Supplier drawing no. No `h3` headings inside the cards; counts in the
toolbar ("51 models", "3 drawings"). The test-agent button moves into the
CAD Models toolbar beside Refresh, labelled "Test agent" with the icon, not
primary-coloured when open; its panel mounts at the top of the CAD Models
content. Every `.notice` paragraph on the tab goes; empty states are "No CAD
models.", "No drawings.", "No templates.", "No revisions.". Part-card
cross-references say "CAD & Drawings".

B. CAD register columns: ▶ · Part no. · Part · Rev · Drawings · Supplier
sees · Updated · actions (Preview · Release · Fusion, unchanged for now).
Rev cell: letter + chip, two facts when `released_revision` differs from
`current_revision` ("F Released · G Draft"), no separate Status column.
Drawings cell: one line per drawing, `drawing_number` + released issue
letter (or "—"), then the `warnings` as amber chips (`statusWarningChip`).
Supplier sees: "Rev C" or "—". Updated: date, tabular. Sortable headers
(reuse the Drawings `head(label, key)` pattern), default `updated_at`
descending. Status filter chips: the five statuses, same row builder as the
Drawings register. Formats appear in the expanded row only. Both registers
reload when the window regains focus (`visibilitychange` → visible) if they
were loaded more than 30 s ago.

C. Drawings register columns: Number · Title · Issue (letter + chip, two
facts when needed) · Part (owner name, then part number in the mono style
the CAD register uses; "+N" when `parts_count > 1`; "free" when unowned) ·
Supplier sees ("Issue B" or "—"). Search matches number, title, owner name,
owner part number and supplier drawing number; placeholder "Search…" in
both registers. One name per field: "Supplier drawing no." and "Supplier
issue" in the rail and the New drawing modal; the rail visibility checkbox
is labelled "Supplier", label outside the box. Drawing surface rail gains
"Made from" → "CAD Rev B · 1a2b3c4d" when `source_cad` is set, nothing
otherwise. Capitalise statuses in the test-agent select. Letters bare in
cells, the word in the header.

## 11 Step D — release discipline (contract, 2026-11-25)

Decided by ziirvass: build D. CAD keeps the draft → released shortcut
(STATUS_MODEL §5.1: the Fusion flow has no checker); the UI stops making it
the primary action on the register, and every release, CAD or drawing, goes
through one modal that lays out the facts.

### API additions (portal-api), Rushroom only

**`previewRelease`** `{ kind: "cad" | "drawing", revision_id }` → the facts
the modal shows, computed with the same rules the release uses:

```
{
  kind, word: "Rev" | "Issue",
  object: { id, part_number, component_name, drawing_number?, title? },
  revision: { id, revision, status, created_at, checked_at, checked_by, approved_at, approved_by,
              files: [{ format, file_name, sha8, fusion_version }] },   // a drawing has one file
  can_release: boolean, refusal: string | null,   // "Issue B is not the current revision; C is",
                                                  // "Cannot go from draft to released", "Rev B has no file"
  supersedes: { id, revision, released_at } | null,
  related: kind == "cad"
    ? { drawings: [{ id, drawing_number, title, role, current_revision, current_status, released_revision,
                     made_from: { cad_revision, sha8 } | null }] }   // of the part; made_from = the released issue's source
    : { cad: { current_revision, current_status, released_revision, this_issue_made_from: { cad_revision, sha8 } | null } | null },
  warnings_now: [{ code, text, drawing_id? }],      // statusSummary today
  warnings_after: [{ code, text, drawing_id? }],    // statusSummary with this revision released (pure recomputation)
  supplier_now:   { cad_released_revision, drawings: [{ drawing_number, released_revision }] },
  supplier_after: { ... same shape, as it would be after the release }
}
```
`refusal` carries exactly the text the release would answer with; the modal
shows it in place of the Release button. `warnings_after` and
`supplier_after` are computed by feeding `statusSummary` / the supplier
view the revision list with this revision's status set to `released` and
the previously released one to `superseded`; nothing is written.

**Zero-file refusal** in `releaseRevisionRow` (so `releaseCadRevision`,
`setCadRevisionStatus`, `releaseCadModel`, `setDrawingRevisionStatus`,
`setDrawingStatus` and `registerCadRevision { release: true }` all get it): a
CAD revision with no file rows → 400 "Rev B has no file"; a drawing
revision without `storage_path` → 400 "Issue B has no file".

### Frontend (assets/app.js, v458)

- **One release modal**, `releaseModal(kind, revision_id, { onDone })`,
  `openModal` titled "Release Rev B · <part number> <part name>" / "Release
  Issue B · <drawing number> <title>". A `dl` with labels outside the values:
  Revision (letter, chip, checked/approved who+when when stamped) · Files
  (format badge + name + sha8, or "none") · Supersedes (letter + released
  date, or "—") · Drawings of this part (CAD: one line per drawing: number ·
  released issue or "—" · "made from Rev X" when known) / CAD of this part
  (drawing: released Rev and whether this issue was made from it) ·
  Warnings (the `warnings_after` chips, "none" when empty) · Supplier will
  see (`supplier_now` → `supplier_after`, "nothing" when empty). Buttons:
  Release (`btn-primary`) · Cancel. When `can_release` is false the Release
  button is replaced by the refusal text. Release posts `releaseCadRevision
  { cad_model_revision_id }` or `setDrawingRevisionStatus { drawing_revision_id,
  status: "released" }`, closes, calls onDone. Errors in a red line in the
  modal. No `confirm()` anywhere in the drawings/CAD code.
- **CAD register**: Release leaves the main row (Preview · Fusion remain).
  In the expanded revision group the current revision shows Release as
  `btn btn-xs` (not primary) when `canTransition` allows it, opening the
  modal; a released or superseded revision shows no button.
- **Drawings register**: every row gets the ▶ expander the CAD register has
  (Rushroom only). The group, loaded with `getDrawing` on first expand, lists
  one line per issue: letter · chip · who/when (checked, approved, released
  stamps) · file name · Open (the surface at that issue). The current issue
  carries its transitions as `btn btn-xs`: Mark checked / Mark approved /
  Back to draft, and Release through the modal. Clicking number or title
  still opens the surface.
- **Drawing surface**: the "Mark released" action opens the same modal; the
  other transitions stay direct.
- After a release both registers reload silently and an expanded row stays
  expanded.

## 12 Three states, and step E (contract, 2026-11-25)

Decided by ziirvass: "as few statuses as possible, without losing control".
Checked and Approved go. A revision is **Draft · Released · Superseded**, on
drawings and on CAD alike, and the controls that stop a bad release are the
ones built today: the release modal with the facts, the zero-file refusal,
the released-by stamp and the Change Log. The day a second engineer reviews
another's drawing, the honest form is a "Reviewed by" stamp on the issue,
not a state. Found while testing step D: a draft issue reading "Approved
25/11/2026 · Checked 25/11/2026" — what five states cost in a company of one.

### Rules (STATUS_MODEL §5.1 replaced)

| From | To | Who | Effect |
|---|---|---|---|
| draft | released | rushroom | `released_at/by`; the previously released revision → superseded; refused without a file, refused unless current |
| released | superseded | automatic | never by hand |
| superseded | — | | terminal |

`canTransition(kind, from, to)` in `status-core.mjs` has exactly these for
both kinds. `setDrawingRevisionStatus` / `setDrawingStatus` /
`setCadRevisionStatus` answer 400 "Cannot go from draft to checked" for the
retired words. The enum `drawing_status` keeps its five values (no row uses
checked or approved; dropping values is a later migration with the 0063
clean-up). The `checked_*` / `approved_*` columns stay, unwritten.

### Frontend

- Filter chips in both registers: All · Draft · Released · Superseded.
- The issue group (Drawings register) and the CAD revision group: no Mark
  checked / Mark approved / Back to draft; the current draft revision has
  Release (through the modal) only.
- The drawing surface rail: the same.
- The release modal's Revision line shows the chip and the created date;
  no checked/approved stamps.
- `REVISION_TRANSITIONS` in app.js mirrors the new table.
- Vocabulary: three words on screen, Draft · Released · Superseded;
  `drawingStatusChip` / `drawingStatusLabel` keep rendering the two retired
  words for any old row a future import might carry.

### Step E — the New drawing modal

One modal, three moments, no sentences:

1. **Part** — the part search and list as today (preselected and skipped
   when opened from a part), plus a bare checkbox **Free drawing**, label
   outside the box. Next.
2. **File** — the drop zone; the file is uploaded and read on landing as
   today. The "PDF or image…" sentence goes; the step pill row stays as the
   only orientation.
3. **Review** — ONE row, labels above the controls, in this order: Title ·
   Supplier drawing no. · Supplier issue · Supplier (checkbox). The
   confidence badge stays on a label when the AI read the field. Save.
   Projection angle, sheet size and scale are removed from the form, from
   `createDrawingWithRevision`'s accepted body, and from
   `extractDrawingMeta`'s key list and prompt in portal-ai (the columns stay
   on `drawings`, unwritten, until the 0063 clean-up). The identity note
   ("The drawing number and revision letter are assigned…") and the free
   drawing explanation are deleted.

Context line at the top of steps 2 and 3: "Drawing for <part name>" or
"Free drawing", as a plain label.

## 13 Dynamic drawings, layer 1 — the Dimensions table, Render, Compare, Keep (contract, 2026-11-26)

Decided by ziirvass (`docs/DYNAMIC_DRAWINGS.md` §4.1, §6, §7 Phase 3; the
eleven §9 decisions as recommended). Layer 1 is one form writing one
operation: pick a dimension row on a draft, set a tolerance or a name, render
the same draft again, compare, keep. No AI, no viewer change, no new letter.
Everything in this section is Rushroom only; §13.6 is the supplier's whole
share of it; §13.8 (Phase 4) adds the sheet as the second way in. Server contract: `getDrawingSpec`, `applyDrawingSpecOps`,
`requestDrawingRender { mode: "iterate" }`, `acceptDrawingIteration`,
`discardDrawingIteration`, `getDrawingRenderArtifacts` in portal-api (commit
e6e91cf). Frontend: `openDrawingSurface` in assets/app.js, styles.css, cache
v467 on index.html and supplier.html.

### 13.1 Entry — the one render button, text by status

The rail keeps one button in the slot "New issue from CAD" held. Its text is
decided by the current issue's status and stated before the click; the user
never picks a letter.

| Current issue | Button | Posts | Result |
|---|---|---|---|
| draft C with `render_job_id` | **Re-render Issue C (draft)** | `requestDrawingRender { component_id, cad_model_revision_id, drawing_id, mode: "iterate", spec_patch_id }` | the candidate replaces C's file on Keep; still C, still Draft |
| released B (or superseded with a released current) | **New issue D from CAD** | `requestDrawingRender { …, mode: "issue", drawing_id }` as today | draft D; the accepted patch travels (origin `carry`) |
| draft without `render_job_id` (hand-uploaded) | **New issue from CAD** as today | mode `issue` | unchanged behaviour |

Rules: **Re-render** is enabled only while **Patch (n)** holds a proposed
step (the server answers 409 "only a proposed patch renders" otherwise);
`cad_model_revision_id` is the current issue's **Made from** revision when
recorded, else the part's current CAD revision; `spec_patch_id` is the latest
proposed seq. While a render job is open the button is disabled, as today.

### 13.2 The Dimensions section

Under **Issues** in the rail, heading **Dimensions (233)** — the count from
the current issue's `dimensions.json` (`artifacts.dimensions_url` of
`getDrawingSpec`). An issue without a sidecar (a render before Phase 1, a
hand-uploaded PDF) shows **No dimensions.** and nothing else of §13.2–13.5.

| Column | Source | Notes |
|---|---|---|
| Sheet | `row.sheet` | bare number |
| Feature | `row.feature` | the drawset feature text ("Ø5 at (37, 58.5)") |
| Kind | `row.kind` | mono |
| Value (from STEP) | `row.value` | read-only; the label carries "from STEP" — the one place the no-typed-values rule is visible |
| Tol | `row.tol` | "—" when none; the template or kind tolerance is **not** filled in here |
| View | `row.view` | the view id |

Filter: one input above the table, placeholder **Search…** (same as the
registers), matching Feature · Kind · Tol · View; the heading count does
not change with the filter.

**The one-row form.** Clicking a row on a **draft** issue opens one row
directly under it, labels above the controls, in this order:

| Row kind | Form | Op posted |
|---|---|---|
| `dia` | **Tolerance** · **Name** · Apply · Cancel | `override_dimension { at, kind, tol?, name? }` |
| `depth` · `groove_width` · `groove_depth` · `pocket_depth` | **Tolerance** · Apply · Cancel | `override_dimension { at, kind, tol }` |
| any other kind in `TOLERANCE_KINDS` (`outline`, `hole_position`, `hole_depth`, `edge_bore_depth`, `counterbore_depth`, `thickness`, `edge_round`, …; a board thickness row opens `thickness`, not `outline`, since DRAWING_CONTROLS §5 step 4) | **Tolerance for all pocket_depth** (the row's kind) · Apply · Cancel | `set_tolerance { kind, tol }` |
| a kind in neither list | nothing opens | — |

Tolerance is typed as drawset prints it (`±0.2`, `+0.5 -0`); the validator's
`parseTolerance` is the only check and its refusal is the red line. Every op
carries `reason` = the Patch line in words (§13.3). Apply posts
`applyDrawingSpecOps { drawing_id, ops: [op], parent_seq, origin: "click" }`
with `parent_seq` = the latest seq the surface loaded (0 when none).
Cancel closes the row. One form open at a time. Clicking a row on a
**released** or **superseded** issue opens nothing.

| Answer | On screen |
|---|---|
| 200 `{ seq, patch, rejected, touched }` | the form closes; Patch (n) gains the line; `touched` rows turn amber |
| 200 with `rejected[]` | the refusal reason in red under the form, the form stays |
| 400 `parent_seq required` / "no governed spec yet" | the text in red under the form |
| 409 stale parent | the surface repaints (`paint()`), the form reopens with its values, the text in red; from × or Revert (no form) the text stands under the Patch lines |

### 13.3 Patch (n)

Under the table, heading **Patch (3)** — what the latest snapshot holds on
top of the accepted one: the diff of `getDrawingSpec.latest.patch` against
`patch.patch`, keyed by kind (tolerances) and by `(at, kind)` (overrides).
The server composes every new seq on the latest row whatever its status
(`applyDrawingSpecOps`), so a candidate left by Edit, a failed render and a
discarded step stay in the lines until × or Keep clears them — nothing rides
into the next Render unseen. One line per difference in words, then **×**:

| Op | Line |
|---|---|
| `override_dimension` tol | "depth tol +0.5 −0 on Ø5 at (37, 58.5)" |
| `override_dimension` name | "name Hinge cup on Ø35 at (22, 100)" |
| `set_tolerance` | "pocket_depth tol ±0.2 for all" |
| `remove_override` | "remove depth tol on Ø5 at (37, 58.5)" |

**×** never deletes a row (the chain is append-only): on an
`override_dimension` line it posts the accepted override again when the
accepted patch had one at that address (the server merges it in place), then
clears with `{ <field>: null }` any field the accepted one lacks, so the entry
keeps its row in `overrides[]`; else `remove_override { at, kind }`; on a
`set_tolerance` line it posts `set_tolerance { kind, tol }` with the kind's
value from the accepted patch, or is absent when the accepted patch has none
for that kind; on a "remove …" line (an accepted override the latest
snapshot lacks) it posts that override again. A difference the one-row form
cannot make (a hole rule, a pair, a datum) lists without ×. The rows a line touches stay amber until the next Keep or
Discard. **Render** sits to the right of the heading and is the §13.1
Re-render button's twin: same post, same job panel; the heading reads
**Patch (0)** and Render is disabled when nothing is proposed.

### 13.4 Render and Compare

Render mounts the existing job panel (`drawingRenderJobPanel`,
`_drSurfaceJobs` continuity) in the rail's job slot: Claim · Download ·
Render · Verify · Upload · Register, the last reading **Candidate ready**
when `job.mode = "iterate"`. On done the file pane splits in two iframes,
captions as plain labels: **Issue C** (the current PDF) left, **Candidate**
(`getDrawingRenderArtifacts { job_id }.pdf`) right. Under the pane, in this
order:

1. **The strip.** "233 → 233 · 2 tolerances changed · 0 values changed ·
   geometry same as Issue C" — `diffDimensionLists(current, candidate)`
   keyed `(at | feature) + kind` (`PortalDrawingSpecCore` loaded the way
   `cost-math.mjs` is, else the copy in app.js naming the source);
   `counts.a → counts.b`, `tol_changed`, `value_changed`; "1 tolerance
   changed" in the singular; "+2 added · 1 removed" appended only when
   non-zero. The issue named is the one on the left. Geometry:
   `geometry_sha256` equal → "geometry same as Issue C"; different →
   "geometry differs from Issue C" in amber. A non-zero `value_changed` is
   amber: datums or the STEP moved, not a tolerance.
2. **Verification**, a `dl` with labels outside, from `job.result.verify`:
   Round trip (`round_trip`, "0 mismatches") · Completeness
   (`completeness_missing`, "0 missing") · Wall flags (`wall_flags`, "none"
   or the flags) · Regression (`regression`, "OK"). A non-zero, non-empty or
   FAIL value is amber.
3. **Unmatched overrides (n)**, amber, one line per `job.result.unmatched_overrides`
   entry in the §13.3 words; absent when none.
4. Buttons: **Keep** (`btn-primary`) · **Discard** · **Edit**. Keep stands
   on every `done` job — an amber verification line (a wall flag, a mismatch)
   is drawset's report on a passing render and never withholds it; only a
   `failed` job has no Keep. The compare mounted is the **newest** candidate
   (the job this session rendered when it is done, else the last of `open`);
   Edit dismisses that job alone, so a later render still gets its strip.

| Button | Posts | Then |
|---|---|---|
| Keep | `acceptDrawingIteration { job_id }` | `paint()`: the PDF reloads, **Made from** and the pins read the candidate, the letter and the Draft chip are unchanged, the history gains "#4 · click · 2 tolerances · 14:32", Patch (0) |
| Discard | `discardDrawingIteration { job_id }` | the candidate's files are removed (`files_removed`), the history line keeps the seq with status Discarded, the pane closes, Patch (0) |
| Edit | nothing | the pane closes; the candidate stays in the history as Candidate; the table's next Apply builds on its seq (`parent_seq` = its seq) |

A job that failed verification (`status = failed`, the Verify step red)
shows the strip, the verification lines and **Discard · Edit** only.
Errors from Keep or Discard (409 "was kept meanwhile", "Patch seq 5 was
accepted after this candidate") are the red line under the buttons; the
surface repaints on 409.

### 13.5 The Spec section

A rail section **Spec**, a `dl` with labels outside the values, from
`getDrawingSpec`:

| Label | Value | Rule |
|---|---|---|
| Template | "flat_panel v2" (`template.name`, `template.version`) | "—" when `template` is null (a legacy name-only render) |
| | "v3 available" amber after the version when `template.drift` | **Rebase** beside it is Phase 6 (a `carry` row on the new base); in v467 the amber text stands alone |
| Patch | "#4 · 6 ops" (`patch.seq`, the op count of `patch.operations`) | "—" when no accepted patch |
| History | one line per `history[]` row: "#4 · click · 2 tolerances · 14:32", then the status chip | origin words: click · dialogue · carry · hand; status words below |
| | **Revert** on an accepted, discarded, candidate or failed row that is not the latest | a new seq, never a delete, whose ops — rebuilt in the browser from the two snapshots (`drRevertOps`: remove before re-add where the server merges) — remake that row's patch; posted as ordinary `click` ops. Only the snapshots the server handed over (`patch`, `latest`, `open`) can be rebuilt; where they cannot (snapshot not loaded, a tolerance / datum / edge name that must go away, views, sheets) the button is disabled and carries the reason as its title |

Clicking Template shows the body read-only when the surface has it; v467
has `body_sha256` only, so the line is text. History is collapsed to the
last three lines with "all (12)" opening the rest.

Patch status words, one chip set, the `drawingStatusChip` colours reused:
**Proposed** (written, not rendered) · **Candidate** (rendered and verified,
compare open or left by Edit) · **Accepted** (the draft's file) ·
**Discarded** · **Failed** (render or verification failed; the draft
untouched). Amber is used for `drift`, a changed value, a different
geometry, a failed verification line and unmatched overrides — nothing else
in §13.

### 13.6 What a supplier sees

Nothing. The supplier shell (`supplier.html`) renders its one register of
released, supplier-visible issues (§4) and the released PDF through
`supplierFileUrl`. No Dimensions section, no Patch, no Spec, no Render,
no candidate, no PNG sheet, no sidecar: none of the §13 actions is in
`SUPPLIER_ACTIONS`, each answers 403 "Rushroom only", and a draft, iterated
or not, does not exist for a supplier. The `?v=467` bump on supplier.html is
cache hygiene, not a feature.

### 13.7 Vocabulary added

| Word | Where |
|---|---|
| Dimensions (n) · Value (from STEP) · Tol · View | the table |
| Tolerance · Name · Tolerance for all <kind> · Apply · Cancel | the form |
| Patch (n) · Render · × | the patch list |
| Re-render Issue C (draft) · New issue D from CAD | the entry button |
| Candidate ready | the job panel's last step |
| Issue C · Candidate | the split pane captions |
| n → m · k tolerances changed · v values changed · geometry same as Issue C / geometry differs from Issue C | the strip |
| Round trip · Completeness · Wall flags · Regression | verification |
| Unmatched overrides (n) | the amber list |
| 1 · 2 · 3 · Fit · 100% · Plain PDF · Sheets | the sheet bar (§13.8) |
| n selected · kind ×k · <face> face, x a–b, y c–d · × | the selection chips (§13.8) |
| Keep · Discard · Edit | compare buttons |
| Spec · Template · Patch · History · v3 available · Rebase · Revert | the Spec section |
| Proposed · Candidate · Accepted · Discarded · Failed | patch status chips |
| No dimensions. | empty state |

### 13.8 The sheet — PNG sheets, the overlay, the marquee (Phase 4, 2026-11-26, v469)

The second way to the same control (`DYNAMIC_DRAWINGS.md` §6 "The sheet",
§7 Phase 4). When the **current** issue was made by a render job and its job
left sheet PNGs and an entities sidecar (`getDrawingSpec.artifacts.png_urls`,
`entities_url`), the file pane shows the PNGs instead of the PDF iframe:
`PortalViewer.renderSheets` in `assets/viewer.js`. Any other file — an older
issue, a hand-uploaded PDF, a render before Phase 1 — takes the iframe path
unchanged. The PDF stays the artefact of record; **⤓ Download** still hands
it out.

| Element | Rule |
|---|---|
| Bar | tabs **1 · 2 · 3 · 4** (one per sheet), then **Fit** / **100%** (one button, the zoom it switches to on the next click is not stated; the active state marks 100%), then **Plain PDF** |
| Plain PDF | the iframe as before with one button **Sheets** above it; the choice is kept per drawing for the session |
| Overlay | an SVG in paper mm over the PNG (`viewBox` = `size_mm`, y flipped, strokes do not scale); the frame drawset draws at (20, 10) → (W−10, H−10) is drawn faintly on every sheet as the calibration box |
| Box | one rect per sidecar entity; a box with linked rows (`features` non-empty) outlines faintly and takes the pointer; hover outlines it in the accent and shows its text (native title); an unlinked box shows its text on hover and nothing else |
| Click | selects the box's linked rows (`row.entity` = the entity's index on `row.sheet`): the table narrows to them, the first scrolls into view and, on a draft, opens the §13.2 form — the same form, the same op |
| Shift-click | adds the box's rows to the selection; no form moves |
| Marquee | a drag draws a dashed rectangle; on release every box it touches is selected and the rectangle is kept, mapped through the sheet's face view to model coordinates |
| Chips | under the Search box: "4 selected · pos_y ×4", then the model rectangle "inside face, x 40–120, y 300–380" when the marquee crossed a face view, then **×** (clears; the table widens again) |
| Row → sheet | clicking a table row lights its box (and turns the sheet to it) whether or not the row opens a form |
| Touched | a box whose rows the patch touched is amber, like its rows |
| Compare | when the current issue shows sheets, **Candidate** shows the candidate's PNGs with the same overlay from the candidate's sidecar, the touched boxes amber; the two panes turn to the same sheet together; a candidate box selects its rows in the one table. A candidate without PNGs falls back to its PDF as in §13.4 |

The marquee's model rectangle is drawset's inverse of its own face-view
transform (`REC.view`: paper x = ox + (sx·x − p0)·s, paper y = oy +
(y − ya)·s); a marquee on a sheet with no face view, or outside its bbox,
keeps no rectangle. Nothing of this is in `SUPPLIER_ACTIONS` or
`supplier.html` (§13.6); the `?v=469` on supplier.html is cache hygiene.

### 13.9 The dialogue — Scope · Ask · the card · Promote (Phase 5, 2026-11-27, v470; v471 after the first-patch fix)

Decided in `docs/DRAWING_DIALOGUE.md` (its seven §9 decisions as recommended).
Under the selection chips in the Dimensions section, on a **draft** issue,
Rushroom only. Server contract: `proposeDrawingSpecOps` (portal-ai, SCAN_MODEL),
`applyDrawingSpecOps` with `origin: "dialogue"` and `turn_id`,
`promoteDrawingSpecOps`, `discardDrawingSpecTurn`, `getDrawingSpecVersion`
(portal-api); migration 0069; the worker mirrors `specs/<name>.yaml`.

| Element | Contract |
|---|---|
| **Scope** | label outside, one segmented row: **This callout · This drawing · Template flat_panel v1**. *This callout* is enabled only while the chips hold a selection and is preselected when something is marked; otherwise *This drawing*. *Template* is disabled on a per-part spec with the reason as its title ("side_panel_left is a per-part spec: migrate to flat_panel first"). The scope is a **ceiling** the engineer sets; the model never proposes a level |
| **Ask** | one input, placeholder **Ask…**, ≤ 2000 characters, Enter or **Send**; disabled while the call runs; an error in red under it |
| Send | `proposeDrawingSpecOps { drawing_id, prompt, scope, selection: { sheet, entities[], region_model }, parent_seq }` — the marked rows travel with their `at`; the marquee's model rectangle when there is one |
| **The card** | **Operations**: one line per admitted op in the Patch (n) wording, a checkbox (on), the reason in grey, the level badge (*callout · drawing · template*); under Template scope an op below its ceiling reads "stays on this drawing" in grey. **Stays code** (amber): "request — category · lives_in: detail" (categories needs_code · house_style · value_in_spec · not_in_step · ambiguous · relation · scope). **Questions**: one sentence each |
| **Apply** | the checked ops → `applyDrawingSpecOps` (`origin: "dialogue"`, `turn_id`, prompt, selection, proposal); touched rows and boxes amber; Patch (n) gains the lines; Render as in §13.3. Under Template scope with a template-level op checked the button reads **Promote to flat_panel v2** and posts `promoteDrawingSpecOps`: a new immutable version (`origin = portal`), this drawing carried onto it (`origin = carry`, status proposed), the surface repaints on the new version; other drawings show "v2 available" |
| **Discard** | `discardDrawingSpecTurn { turn_id }`; the card closes; the turn stays as declined. A card with no operations (refusals and questions only) shows Discard alone — no greyed Apply (v473). Under This callout an operation without an address is listed unticked; Apply wakes when it is ticked (v474) |
| **From** (layer 1) | a position row on a hole (`pos_x`, `pos_x_far`, `pos_y`, `pos_y_top`) opens **From** [edge] · Apply · Cancel instead of a tolerance: the edge names come from the template and the patch ("front edge", "top edge"), the current edge is preselected, Apply posts `override_dimension { at, kind: pos_x \| pos_y, from }`. Since DRAWING_CONTROLS §5 step 4 a row through the thickness (`pos_t`, `pos_t_far`) on an edge bore opens **From** [face] · Apply · Cancel with the fixed choices **Inside face** · **Outside face** (not edge names; `pos_t` preselects Inside face, `pos_t_far` Outside face) and posts `override_dimension { at, kind: pos_t, from: inside \| outside }` — only on a drawing known to be composed (`honesty.composed === true`); on one drawn without rules or of unknown composition the row keeps its edge-bore depth tolerance form, since there it is measured from the model's zero face. Since step 8 (2026-11-30, not deployed), on a drawing known to be composed only, the same one row also carries **Tolerance** (the hole's position tolerance, posted as `override_dimension { at, kind: pos, tol }` and printed on every position row of that hole) and, on a `pos_y` / `pos_y_top` row of a face sheet, **Side** [— · Left · Right] (rides on `kind: pos_y` as `side`); a c/c row opens **Tolerance** · **Side** · Apply · Cancel, one `override_dimension { at, kind: cc, tol?, side? }`. Stored values fill the boxes; an unchanged form posts nothing. Not composed or unknown: no new control. A CTQ row opens nothing of its own, as before |
| Patch lines | "pos_y from top edge on Ø5 at (41, 1319)" · "sheets from the bottom" · a removed datum reads "remove pos_y datum on …"; × works as for any override; the sheet plan lists without ×. × on a kind-tolerance line the accepted patch has no value for posts `remove_tolerance` ("general tol back to the template"), found missing in the live proof: until then such a line could only be replaced, never unset. Revert can take a tolerance away the same way |
| Spec | Template reads "flat_panel v2 · promoted" when the pinned version came from a turn, then "3 on v2 · 48 on v1" in grey under it |
| Strip | a per-dimension datum move is one row gone and one new at the same address with the kind swapped (`pos_y` → `pos_y_top`, `pos_x` → `pos_x_far`, and since DRAWING_CONTROLS §5 step 4 `pos_t` ↔ `pos_t_far` on an edge bore): the strip says "k dimensions measured from the other edge" and counts only the rest as added / removed (amber). `geometry_sha256` moves on such a swap — truthfully: a dimension measured from the other edge is a different dimension |
| History | a promotion's seq reads "#7 · carry · 1 op · 1 promoted"; a dialogue seq "#8 · dialogue · 2 tolerances" |

Vocabulary added: **Scope · This callout · This drawing · Template · Ask… ·
Send · Operations · Stays code · Questions · Apply · Promote to flat_panel v2 ·
Discard · stays on this drawing · From · from the top edge / from the bottom
edge / from the left edge / from the right edge · sheets from the bottom /
from the top · k dimensions measured from the other edge · promoted · n on vN**.

What a supplier sees: nothing (§13.6 holds; none of the five actions is in
`SUPPLIER_ACTIONS`, portal-ai denies suppliers by default).

### 13.10 Carry-forward, Rebase, the release facts (Phase 6, 2026-11-27, v472)

| Element | Contract |
|---|---|
| **Unmatched overrides (n)** | above Patch (n) on a draft, amber heading, when the current issue's render reported overrides whose feature is no longer where it was or a relation row: one line each "depth on Ø5 at (37, 58.5) — no such feature in the STEP" with **Drop** (`remove_override`, an ordinary op: Patch (n) gains the line, Render as usual). The list comes from `getDrawingSpec.issue_job.result.unmatched_overrides`; a New issue from CAD after a CAD change is where it shows first |
| **Rebase** | beside "vN available" in the Spec section, on a draft only: posts `rebaseDrawingSpec { drawing_id, parent_seq }` → a `carry` row with the latest snapshot on the template's current version (no ops, prompt "rebase flat_panel v3 → v4"), status proposed; the surface repaints, Render renders it as a candidate, the strip diffs it like any step, Keep moves the pins. 409 "vN is the current version" when nothing drifted; 409 on a released current issue ("New issue from CAD renders the next letter on the current template") |
| New issue from CAD | unchanged (Phase 2): the accepted patch travels as a `carry` row onto the template's current version; the first render after a CAD change lists its unmatched overrides as above |
| Edits on a released issue | `applyDrawingSpecOps`, `promoteDrawingSpecOps` and `rebaseDrawingSpec` answer 409 "Issue B is released; render the next letter from CAD and edit that"; the rail already opens no form on a released issue |
| **Release modal** (drawing) | three rows after Supersedes, from `previewRelease`: **Spec** "flat_panel v3 + patch #2 · 1 ops" with amber "template changed since (v4)" (`template_drift`) and "iteration open" (`iteration_open`), or amber "not recorded" (`spec_not_recorded`), or "—"; **vs Issue B** "k tolerances changed · v values changed (amber when > 0) · d dimensions measured from the other edge · geometry same / geometry differs (amber)", "—" without a superseded issue or a sidecar; **Unmatched overrides** "0" or the amber lines. Facts only: `can_release` is unchanged by any of them (§9 decisions 7 and 8) |

Vocabulary added: **Unmatched overrides (n) · Drop · Rebase · Spec · vs Issue B ·
template changed since (vN) · iteration open · not recorded · geometry same /
geometry differs**.

### 13.11 Progress — every background action shows a bar (2026-11-27, v475)

Asked 2026-11-27: "when there is a background work being done, there must be a
progress bar … the user has zero chance to understand if a pressed button worked
or not." One component, `drProgress`, in the upload zone's look
(`.up-progress-row` · `.up-progress` · `.up-progress-bar` · `.up-progress-pct`);
nothing new to learn, no explanatory text — a bar, the percentage, at most one
stage word.

| Work | Contract |
|---|---|
| **Render job** (New issue from CAD, Re-render, Render under Patch) | the bar sits above the stage checklist from the first paint of the job. The queue owns 0–8% ("Queued" while no worker has claimed it); the steps share the rest by weight (Claim 1 · Download 2 · Render 6 · Verify 2 · Upload 2 · Register / Candidate 1). A running step creeps through its band, goal = floor + (cap − floor)·(1 − 0.8·e^(−t/τ) − 0.2·e^(−t/12τ)), τ per step (Render 25 s), and every running bar carries a moving sheen, so a long stage — a job still queued with no worker included — never stands still even after its number has eased close to the band's cap; a gap between two polls creeps into the next band. Done → 100, then the surface repaints 0.7 s later; failed / timed out / cancelled → red at the step that failed, its word beside it; a poll that gives up (401/403/404) → red. An iterate job's bar is mirrored under the Patch head while it runs. A finished job seen on a repaint stands at 100 (or red) without animating |
| **The click that starts a job** | the modal's Render and the rail's Re-render / Render carry the short-action bar for the request itself; the job's bar takes over from the queue on. The New issue modal shows the bar beside Render while the spec catalogue loads; red with "No drawing worker" / "No spec for this part" |
| **Short actions** — Send (Ask), Apply (both forms), the card's Apply / Promote and Discard, ×, Drop, Rebase, Revert, Keep, Discard, Release, Delete, Download, Supplier, New drawing Save, Adopt | `drBusy(button, run)`: the button is disabled at once (a double click or a second Enter cannot fire twice); a small bar stands right after it, trickling toward 90% (τ 2.5 s); it lands on 100 and fades when the call answers, turns red and fades when it fails (the error text is where it was). Send is the long one (10–40 s): its bar spans the row under Ask, τ 12 s |
| **Loading panes** | the surface ("Loading drawing…"), the file pane ("Loading the drawing…", and "Loading Issue X…" on a click in the issue history or on Plain PDF / Sheets), the candidate ("Loading the candidate…"), the release and delete previews (`previewRelease` / `previewDelete`, "Loading…") and Adopt's part list ("Loading parts…") show the bar under the text; + New issue's upload fills 0–80 from the real upload, 80–96 while the revision is recorded, 100 on the answer |
| **Clean-up** | each bar runs one requestAnimationFrame loop that ends on done, on failure, and as soon as the bar has left the document (a repaint, the modal closed); nothing keeps spinning after an error |
| **Accessibility** | `role="progressbar"` with `aria-valuemin` 0, `aria-valuemax` 100 and `aria-valuenow` following the bar; `aria-busy` true while it runs |

**Unmatched pair rules (same release).** drawset reports a pair rule that met no
two holes either as `result.unmatched_rules: [{ rule: "pair", D, cc, reason }]` or
folded into `result.unmatched_overrides` with `kind: "pair"`; both are read. They
list as "pair Ø8 c/c 32 — reason" in Unmatched overrides (n) on the rail (the
current issue's job), in the compare strip (the candidate's job — the strip's
lines now carry Drop too) and in the release modal (`previewRelease` passes
`unmatched_rules`). Drop posts `remove_pair { D, cc, reason: "" }` through
applyDrawingSpecOps. Drop shows only on a pair the drawing's own latest patch
carries (`drPatchHasPair`): `remove_pair` removes only a patch pair, so a pair rule
that lives in the template body lists without Drop — a button whose click could
never succeed is not offered; changing the template's pairs goes through Ask at
Template scope.


### 13.12 The Ask thread — a conversation that ends in one proposal (built 2026-11-29, v480; not deployed; run under node and mini-dom only, never in a browser or against the deployed functions)

Decided in `docs/ASK_THREAD.md` (the owner, 2026-11-29; decisions 1a–6a, **7b**, 8a,
**9b**, 10a, 11a). Replaces the one-way Send of §13.9; everything §13.9 says about
the card's lines, the level badge, Stays code and Questions stands. Same place in the
rail (under the selection chips, above the Dimensions table), draft issue, Rushroom
only. Server contract: `proposeDrawingSpecOps` (portal-ai; `threaded: true`, may
answer as a stream), `applyDrawingSpecOps` / `promoteDrawingSpecOps` /
`discardDrawingSpecTurn` with `turn_id`, `after_turn_id`, `request`, and the two new
reads `getDrawingSpecTurnState` and `listDrawingSpecThreads` (portal-api); migration
0074 (columns on `drawing_spec_turns`, no new table).

```
 Scope                                         [Open] Threads (2)
 [This callout|This drawing|Template]
 Ask
 [                                    ] [Send]
 ▓▓▓▓▓▓▓▓░░░░░░░ Asking 57%
            tighten depth on these  [callout]
 Both Ø8 depths now +0.3 -0.1.
 Earlier (2)
 ┌──────────────────────────────────────┐
 │ Operations                  [callout] │
 │ [x] depth on Ø8 (569, 811)  [new] … │
 │ Dropped (1)                          │
 │ Request                              │
 │ [Tighten depth on t…] [Apply] [Disc] │
 └──────────────────────────────────────┘
```

| Element | Contract |
|---|---|
| **Scope** | as §13.9, and never locked (decision 7b): it is what the NEXT Send carries. While no thread is open the page moves it as today (`syncScope`); in an open thread only the engineer's click moves it, and a thread painted from the server sets it to the newest answer's scope. *This callout* is enabled while something is marked **or** the newest answer was given under This callout. *Template* is enabled when `getDrawingSpec.template_scope.open`; otherwise disabled with `template_scope.reason` as its title. A function without `template_scope` (v479) → the button reads `spec.template` as before |
| **The chip and Threads (n)** | at the right end of the Scope row: **Open**, or **Applied #n** while the thread has a step; from `thread_last`: **Kept #n**, or **Closed** with the cause as its title (the moved words, "discarded", "promoted"). **Threads (n)** is a link when `threads_closed > 0`; it opens a modal like History (Time · Request or the first words · chip), the list behind a loading bar; a thread opens to its exchanges and its last card, read-only |
| **Ask** | a two-row field, placeholder **Ask…**, ≤ 2000 characters; Enter sends, Shift+Enter is a new line; **Send**. The bar is §13.11's, under the row, "Asking", τ 12 s, from Send until `answer` or `error` |
| Send | `proposeDrawingSpecOps { drawing_id, prompt, scope, selection, parent_seq, threaded: true, thread_id, after_turn_id, unticked, stream }`. `unticked` = the 0-based positions unticked on the card, without the ops offered unticked as above scope. `stream` is the constant `DR_ASK_STREAM`; off → `API.post`, one JSON answer, painted once (decision 9a) |
| **The conversation** | between the error line and the card. The newest exchange is shown; **Earlier (n)** opens the older ones in place in a `.dr-dims-wrap`, newest first. The engineer's line is a `.dr-card` at the right, at most 80 % wide, with the scope badge (`.dr-level`) and, on a failed turn, the chip **Failed** (the error as its title). The reply is plain text at the `.dr-card-summary` size at the left, never markup |
| **While a Send is in flight** | the words stand at once; the scope buttons, the Ask field, Send and the card's Apply / Discard / Request are disabled. On `reply` the reply's text is set to the text so far (≤ 600 characters). On `answer` the exchange and the card are painted from the answer object, with no surface reload. On `error` the reply is removed, the exchange reads Failed, the words go back in the field and the error stands in red |
| **A lost answer** | a stream that ends with neither `answer` nor `error`, or a thread painted with a pending turn (a reload, a second tab): the words and the bar; `getDrawingSpecTurnState` every 3 s for at most 180 s; then one `reload()`. It stops when the surface is left. Nothing streams after a recovery |
| **The card** | one card: the standing proposal. The scope it was given under is a badge at the right of its first heading; Apply or **Promote to … vN** is read from the answer's scope, never from the control. An op new or changed since the previous answer carries **new** / **changed** (`.dr-level`); ops the new answer dropped are **Dropped (n)** (`.dr-refused`, the ops as its title); each op's full address is its title. After an Apply of part of the proposal the ops the step left out are painted unticked |
| **Request** | label outside, then one row that never wraps (`.dr-row.dr-request-row`, `flex-wrap: nowrap`): the field (`flex: 1; min-width: 0`, the whole line as its title, ≤ 200 characters), **Apply**, **Discard**. Prefilled with the answer's `summary` when every operation is offered ticked, else with the offered ticked operations' own words (v482: the summary names the whole proposal); no placeholder, so an empty field looks empty (v482); an operation offered unticked because it is wider than the marked callout says so on hover ("Wider than the marked callout — tick to include"). A ticked set that differs from the one offered redrafts it from the ticked operations' own words (`; `-joined, ≤ 200), back to the summary when the offered set is ticked again; he may edit it, and Apply waits while it is empty (v481, 2026-11-29: an emptied field with the summary as its greyed placeholder read as filled in). Apply is disabled while the field is empty, nothing is ticked, or (after an Apply) the ticks are as applied. A card with nothing to apply offers Discard alone. No dialog: the field and the button are the confirmation |
| Apply | `applyDrawingSpecOps { …ops, origin: "dialogue", turn_id, after_turn_id, request, prompt: request, selection, proposal }` through `postOps` (its bar, its 409 repaint); then `reload()` |
| Promote | `promoteDrawingSpecOps { drawing_id, ops, parent_seq, turn_id, after_turn_id, request, note: request, prompt: request, selection, proposal }`; a 409 with `page: "drawing_templates"` stays in red on the card; any other 409 repaints |
| Discard | `discardDrawingSpecTurn { drawing_id, turn_id, after_turn_id }`; then `reload()` (the thread closes as discarded) |
| **409 from Send** | `thread_full`: the sentence in red, Send disabled with it as its title, no reload. Any other: the surface repaints (`_drSurfaceReopen` with `ask`), the words back in the field and the sentence in red under it |
| **Closed** | a thread that closes while on screen (an answer whose `thread.closed` is set) stays as it was with the chip **Closed** or **Kept #n**; the card loses Apply and the Request row; the next Send opens a new thread and the closed one goes to Threads (n). After a reload a closed thread is not in the rail |
| **An issue that takes no edit** | released, or no dimension list: Scope, Ask, Send and the card are not painted; the chip and Threads (n) are, so the conversations behind a released issue can be read |
| **History** | a dialogue step carries its confirmed request (`prompt`, sent by `getDrawingSpec.history`) as its hover, in the Spec section and in the History modal, and a **Thread** link that opens Threads (n) on its thread; none when that thread is the one on the rail |

CSS: placement only (`.dr-ask*`, `.dr-ask-chips`, `.dr-card-h-scope`,
`.dr-request-row`, the textarea's `resize: none`); no new colour, border or type size.
`api.js` gains `callStream` / `API.postStream` beside `call()` (untouched): a refusal,
or a function that answers JSON, is read as `call()` reads it; a stream is decoded
across pieces (Ø is two bytes), cut at blank lines (LF or CRLF), comments dropped;
it resolves with `answer`, rejects with `error` (code `stream`) or, with neither,
code `dropped`. A connection that fails before the headers, and a 5xx that is not the
function's JSON, are `dropped` too: the page reads the thread once, and gives the words
back only when the thread does not hold the Send.

**Vocabulary added:** **thread** (one conversation on one drawing, open until Apply's
Keep, Promote, Discard or a move of the drawing's state); **standing proposal** (the
newest answer's whole proposal: the one card); **reply** (the model's words above
the card); **Request** (the line stored as the step's prompt); **Earlier (n)**;
**Threads (n)**; **Dropped (n)**; **Open**, **Applied #n**, **Closed**, **Kept #n**,
**Failed** (chips); the scope badge on each exchange and on the card.

## 14 Drawing Templates, phase 1 — the sub-tab, the register, the pages, part type on parts (contract, 2026-11-28, v476)

Design: `docs/DRAWING_TEMPLATES.md` §4, §6, §12 row 1. Phase 1 builds the part
types, the page and the reference render; rules, sandboxes, Save and Restore
come later (§12). Everything here is Rushroom only: the sub-tab is only in
the Rushroom sub-tab bar, no `dtpl*` function is reachable from
`supplier.html`, and every new action answers 403 to a supplier. In code,
nothing new is named `template…` or `tpl…` (the Surgery Templates register
owns those names): sub-tab id `drawing_templates`, prefix `dtpl` / `dtpl-`.

| Element | Contract |
|---|---|
| **Sub-tab** | CAD Models · Drawings · **Drawing Templates** · Surgery Templates. Loaded on first visit (`listDrawingTemplates` + `listPartTypes { include_retired }`) under `drLoading`; a return to the window after 30 s reloads the register when it is the view in front (a type or Base page is left alone) |
| **Register** | the Drawings register's look: count, `+ Part type`, Refresh, Search, chips, sortable heads. Columns **Name · Reference · Parts · Drawings · Version**. First row **Base** (Reference —, Parts —, its drawings, `v3`) → the Base page; one row per type by sort order then name (Reference `<part number> Rev <rev>` or —, Version — in phase 1) → the type page; last row **No part type** with the untyped count (parts and raw materials only) → the in-place list. Chips copy the category chips: **All (n)** · **Per-part specs (n)** (the legacy per-part specs, Name · Title · Drawings, read only) · **Retired (n)** only when a type is retired |
| **+ Part type** | one row in a modal: `Name [ ] [Create]`; Create under `drBusy`; a 409 ("A part type with that name exists") shows under the row and the modal stays open |
| **No part type** | in place, with `← Drawing Templates`: the untyped parts, ticked, `<n> selected · Part type [—▾] [Assign] [Clear]` (the `.cs-bulk` bar); Assign posts `setComponentPartType { component_ids }` under `drBusy`, the list reloads, a refused part reads one amber line `<part number>: <reason>` |
| **Type page** | the drawing surface: `.drawing-head` (`← Drawing Templates`, the name, **Rename**, **Retire** / **Restore**; a refusal — "Part type has parts" — reads as an amber line under the head). Left: the reference above the tabs **Parts (n) · Drawings (n) · History (n)** — Parts: Part number · Name · Drawing (yes / —); Drawings: Number · Title · Issue · Status · Template, a row opens the drawing; History: §6 (no rows for a type in phase 1). Rail: **Version** `On Base v3` · **Reference** `<part number> <name> · Rev <rev>` + **Choose** (**Change** when set; none on a retired type) · **Parts** count · **History** `No versions` |
| **The reference** | Choose opens the picker: Search, then **Part number · Name · Revision · Released** from `listPartTypeReferenceCandidates`; one click posts `setPartTypeReference` under `drBusy` (the bar above the table; a 409 shows above it and the modal stays). The page reopens with the item queued: `drProgress` polled through `getDrawingTemplateItem` every 3 s, "Waiting for the worker" until the pump has given it a job, then the job's stages (`drJobStage`; the last step of a sandbox job reads **Finishing**). Done → the sheets through `PortalViewer.renderSheets` from `getDrawingRenderArtifacts`; `verify_ok false` → amber **Verification failed** above the sheets, which still show; failed → the error in amber. The poll stops on done / failed / cancelled and when the page is left |
| **Base page** | the same surface without a reference. Tabs **Lines · History (n)**. Lines: Title block · Tolerances · Sheets · Edges · Rules (n) with the server's lines verbatim and "No rules." for none. Rail: **Version** `v3 · portal` · Saved · By (or —) · **Drawings** count. Never YAML, never a key name (`flat_panel`, `face_order`, `bottom_up`) |
| **History** | **From · To** radios, then **Version · Base · Origin · By · Saved · Request · Proof · Restore** (Base —, Proof —, Restore empty in phase 1). Previous → newest is compared on open; any two radios post `compareDrawingTemplateVersions` and print its lines under the table (`Compare v1 → v3`, then `+ Face sheets bottom band first`, unstyled) with the bar while it runs |
| **Part type on parts** | Properties panel: **Part type** under Category, `—` plus the types that are not retired; Save (now under `drBusy`) adds `setComponentPartType` only when the value changed, and a refusal ("Reference of part type Side panel") shows in the Save error and keeps the old value. Parts list (Parts tab): the type as a badge after the category badge; a chip row under the category chips **All · <type> (n) · No part type**; a tick box per row and the bulk bar `<n> selected · Part type [—▾] [Assign] [Clear]` (Assign with — clears the type). Change Log: `part_type_changed` reads **part type changed**, coloured as an edit, the note "Part type: none → Side panel" |
| **Template column** | Drawings register, Rushroom only, after Issue: `template_label` ("Base v3", "<spec> v2") or —; sortable |

Vocabulary added: **Drawing Templates · Base · Part type · No part type ·
Per-part specs · Retired · Reference · Choose / Change · On Base vN ·
Waiting for the worker · Finishing · Verification failed · Lines · Compare ·
Template**.

## 15 Drawing Templates, phase 2 — sandboxes, rules, the catch (contract, 2026-11-28, v477)

Design: `docs/DRAWING_TEMPLATES.md` §3, §3.9, §4.3, §4.4, §12 row 2. Words come from
`_shared/template-rules-core.mjs` (`describeRule`, `describeHole`, `describeEdges`,
`describeRuleOps`), so a rule reads the same on every page.

| where | what |
|---|---|
| **Type page** | `Sandbox ▾ n` in the head: the type's sandboxes (name · who · age) and **New** (a one-row name modal). A first tab **Rules**: EDGES rows (label · words), RULES (n), BASE DEFAULT; read-only, no pencil |
| **Sandbox page** | amber head `<Type> · Sandbox "<name>"`, **Rename**, **Discard** (facts modal: changes · marks · started; no `confirm()`). Tabs **Rules · Try on**. The reference sheets on top |
| **Rules** | EDGES with a pencil (one row: a select per edge, an Ø box where the test needs one). One line per rule: n · name · takes · measured · count on the reference (amber when under "at least") · ✎ · ×; overlap lines under it ("loses 1 hole to Top fixing"); drag to reorder. `+ Rule`. BASE DEFAULT with its count. Findings in amber |
| **The hand row** | one row, labels above the boxes: Name · Takes (a kind select and its boxes per term, `+` adds a term) · Across from · Up from · c/c · c/c dir · c/c is (— / can be / shall be) · `+` (one box at a time: Position ±, c/c ±, Ø tolerance, Depth tolerance, Thickness from, Callout name, At least, Mates with) · Specifics · **Apply** · **Cancel**. `checkRule` runs before Apply |
| **Rings and marks** | clicking a rule (or BASE DEFAULT) rings its holes on the face sheet. Clicking a hole marks it: a numbered chip worded by place ("① Ø5 · 105 from the front edge · 59 up"), a catch with the mark, then Takes filled with the narrowest candidate and the others as chips with their counts |
| **Rail** | CHANGE (n) with × per operation · Marks · the Catch bar (queued → running → done, re-run) · By / Started / Changed |
| **Try on** | `+ Part` (any part with a released STEP); one row per part: Part · CAD · a count per rule · Base default; `Assign <type>` on a part of another type or none; amber rows "No CAD", "no features yet", "failed: <reason>" |
| **Progress** | every operation runs under the button's bar; every catch shows the Catch bar from the click on and polls `getDrawingTemplateCatch` every 1.5 s |

## 16 Drawing Templates, phase 5 — the sandbox draws (contract, 2026-11-28, v478)

Design: `docs/DRAWING_TEMPLATES.md` §4.4, §7, §12 row 5 and its "As built in phase 5" block.
Words come from `_shared/template-rules-core.mjs` (`renderVerdictWords`, `renderRuleNotes`,
`compareWords`) and `_shared/drawing-spec-core.mjs` (`describeDiffHead`, `describeDiffRows`,
`describeRowKind`), so a render and a diff read the same on every page.

| where | what |
|---|---|
| **Sandbox head** | **Render** (the reference with the working copy). `Behind vN` and **Bring up** when the Base under the sandbox has a newer version |
| **Render line** | above the sheets: the Render bar while queued or drawing ("Waiting for the worker", then the engine's stages; "No worker" after about six minutes), then `<part> · Rev B · PASS · 28/11 10:14`, `FAIL · …`, the engine's named failure, the error, or "Not rendered" (amber once the rules moved on) |
| **Sheets** | the sandbox's own render of the reference when it has one, else the reference on the Base alone. Captions: "Before the last change" (drawn on other rules), "Previous render" (the newest left no sheets). A failed verification lists the engine's checks and findings above the sheets. Rings and marks work on the rendered sheet |
| **Tabs** | **Rules · Try on · Compare** |
| **Rules** | a rule's count reads `9 → 8` where the drawing differs from the catch; findings, overlaps and "not drawn yet" from the render under the rule they name |
| **Try on** | **Render** per row and **Render all** (its own bar, "Rendering 2 of 5"); the Render cell reads `PASS · 28/11 10:14` / `FAIL · …` / the named failure / `—`; a rendered row opens its sheets, `← Reference` goes back |
| **Compare** | left the saved state (`Base v3`), right `Sandbox` (or `Sandbox · before the last change`), sheets turning together, the differing rows amber on the right. Under them the diff head and one line per group of rows, in words. "Not rendered" with **Render** when there is nothing fresh; the newest render's error or named failure in its place when that is why. "No reference render on Base v4" (or "Drawing the reference on Base v4") when the reference has no render on the sandbox's Base; "Rows not read" when a dimension list could not be read |
| **Bring up** | one click under its bar when nothing is lost. Otherwise a facts modal: From · To · Changes, each change that no longer fits with **Drop**; **Bring up** is disabled until every one is dropped. No `confirm()` |
| **Drawing surface** | the Dimensions rail's kind title and the selection chip say the kind in words, by this drawing's datums and edge names ("from the top edge" for a y datum at max; an edge's own name wins). The Template line reads `v2 pending` and offers no **Rebase** while a carry on the current version is open; a refused Rebase says why |

## 17 Drawing Templates, phase 6 — Decide and Save (contract, 2026-11-28, v479)

Design: `docs/DRAWING_TEMPLATES.md` §5, §6, §12 row 6 and its "As built in phase 6" block. The
rows, their state, the Effect, the refusals and the Save facts are the server's words
(`getDrawingTemplatePreview`, `previewDrawingTemplateSave`; `effectWords`, `diffRuleBodies` in
`_shared/template-rules-core.mjs`); the page filters, ticks and paints. Every write runs under
its button's bar; nothing asks through `confirm()`.

| where | what |
|---|---|
| **Sandbox head, in play** | `Bring up` · `Render` · **Decide…** · `Rename` · `Discard`. Decide… is off, with the reason on hover only, while the sandbox may not be put forward ("Behind Base v4", `"<name>" is put forward`, `A Base change is put forward: "<name>"`); a refusal at the click is flashed |
| **Sandbox head, put forward** | title `Side panel · "pins as pairs" → v2 · Base v3`; the preview in one line, `3 of 3 · 3 PASS` (amber when a row fails or not every row is previewed); **Save v2…** (primary; off with the server's reason on hover: "The preview is still running", "Preview first", "No change"), **Back to sandbox**, `Discard`. Once the rules moved after the preview, **Preview again** stands where Save was |
| **The preview** | above the render line and the sheets, in the same pane; the tabs stay below it. The run's bar, "Rendering 2 of 3", with **Cancel** beside it while rows are queued or drawn; it ends and leaves; "No worker" after the idle limit (the rows stay queued) |
| **Change line** | what the change does, in words, joined by `·`, above the chips: edge bands and names never reach a dimension row |
| **Chips** | `All (3)` · `Changed (2)` · `Fail (0)` · `No drawing (1)`; `Skipped (n)` and `Not previewed (n)` only when there is one. **Preview the rest** at the right after a sample or a cancel |
| **Sample** (more than 12 rows, before a run) | one bar: `51 selected` · **Preview on 51 · 19 min** · `All` · `Clear`, a tick on every row (all ticked for a type, the stratified sample for the Base; a row that cannot be drawn cannot be ticked); the minutes follow the ticks |
| **Table** | (open) · Part · CAD · Drawing · Issue · On · Dimensions · Effect · Verify. Drawing: the last 8 characters, the whole number on hover, `—` for a part without one. Issue: the letter and its status chip. Dimensions `233 → 233`, `— → 354`. Effect: per rule, amber where the server says so, "No difference" muted, "kept by this drawing 1" with the values on hover. Verify: `PASS`, `FAIL` amber, the engine's named failure amber, `Skipped` (the reason amber in Effect), `Not previewed` muted, `Failed` amber (the error in Effect); a queued or drawn row shows its own bar. Empty: "No parts with CAD." |
| **Group rows** (a Base change) | one line per type, `▶ Side panel · 3 rows · no difference` (amber when a row fails or is not previewed), folded when every row reads no difference; last **No part type** |
| **A row opened** | one at a time. The current sheets beside the candidate's, captioned `Issue A · Base v3` and `Side panel v2 · Base v3`, turning together, the changed rows amber on the right; a part without a drawing has one pane. Under them the engine's four checks, its findings in amber, the diff head and one line per group of changed rows |
| **Muted** | after an edit the rows were drawn on other rules: the table is dimmed, no sentence; a single row drawn on other content (a new issue of that drawing) is dimmed alone |
| **Save modal** | the `releaseModal` skeleton, titled `Save Side panel v2`. `Part type` (or `Base`) `Side panel v1 → v2 · Base v3` · `Changes` · `Previewed` `3 of 3 · 2 drawings · 1 part without a drawing` · `Verify` `3 PASS` · `Drafts` `2 · v2 available` · `Released` · `Restored from` (only then) · `Types` `3 · each to its next version` (the Base) · `Confirm` (only then: why the name is asked, "1 row fails · 2 of 3 previewed") · `Request` (a box). `Overrides of removed rules (n)` with **Drop** per line. Foot: a refusal in amber where the button would be; with a Confirm row `Type Side panel to confirm` and its box, Save off until the name is typed exactly; `Cancel` · **Save v2**. A 409 closes the modal, says why on the page and reads the sandbox again; "No change" is said in the modal |
| **Discard modal** | gains `Renders` (how many render folders go with it) |
| **Base sandbox** | back `← Base`; title `Base · Sandbox "<name>"`; one tab, Rules. Group **Lines** first: one row per tolerance line, the label outside its box, **Set** live once the value moved (`General tolerance`, `Outline`, `Hole positions`, …), and `Face sheets` (top band first / bottom band first); then Edges and Rules as on a type. No Render, Try on, Compare, Marks or Catch |
| **Sandbox menu** | lists sandboxes in play and put forward (`Put forward`, `Behind` before who and age); on the Base page too. **New** on a type: `Name` and `From` on one row (`—`, the type's drawings, the per-part specs); after a seed, `Not carried (n)` under the Change rail lists what a rule cannot say |
| **Type page** | rail Version: `v2 · Base v3` (amber `Behind` when its Base is not the current one), `Saved 28/11 · MQ`, `Proof 3 of 3`; before a first version `On Base v3`. Rules tab: the saved rules in words, a Base rule marked `from Base`, the edge bands. Register: Version `v2 · Base v3`, amber `Behind` |
| **History** (type and Base) | From · To · Version · Base · Origin · By · Saved · Request · Proof · Restore. Proof: a button `3 of 3` (amber when partial) opening `Side panel v2 · Proof`, that preview's rows read only under the same figure (`1 of 2 · 1 PASS · 1 not previewed`, amber, for a sampled Save; a Base version's rows grouped by type); `—` without one. Restore: `Restore v1…` on every row but the current, never on a retired type: `From` `v1 · 28/11 · MQ` · `To` `Side panel v4 · Base v3` · `Rules` `7`, `Cancel` · **Restore**, which opens the sandbox |
| **Base page** | the sandbox menu in the head; a tab `Types (n)`: Name · Version (the types a Base Save moves) |
| **Drawing surface** | Promote at Template scope on the Base shows the server's "Change the Base on Drawing Templates" where the card's errors show (on a part type's rule set: "Change the part type on Drawing Templates"); no new control. The New issue list leaves out a part type's rule set |

Vocabulary added: **Decide… · Put forward · Back to sandbox · Preview · Preview again · Preview
the rest · Preview on n · m min · Changed · Fail · No drawing · Skipped · Not previewed · No
difference · kept by this drawing · Save vN… · Type <name> to confirm · No change · Proof ·
Restore vN… · Restored from · Lines · Set · Types · Not carried · from Base**.

Not in this phase: Ask, rail lines on the drawing surface, To sandbox, Rebase across names,
Rebase drafts, the Template column's "available / pending" for types (phases 7-8).

## 18 Drawing Templates, phase 7 — Ask on a sandbox, Suggest types (contract, 2026-12-01, v499; built, not deployed)

Design: `docs/DRAWING_TEMPLATES.md` §3.9 and "As built in phase 7"; `docs/ASK_THREAD.md` §7;
owner decisions DRAWING_CONTROLS §6 Q19-Q26. The look is the drawing rail's Ask (§13.12):
`.dr-prompt`, `.dr-ask`, `.dr-card`, the `.dtpl-cand` pills. Run under node on the stand-in DOM
only (`tests/sandbox-ask-page.test.mjs`); no browser has shown it.

| where | what |
|---|---|
| **Ask (sandbox rail, top)** | a type's sandbox in play only; none on a Base sandbox or a put-forward one. Heading `ASK` with the thread's chip at its right: **Open**, **Added**, or **Closed** (the cause as its title). The marks as numbered pills worded by place, each with ×. One row: the sentence box (no label inside, no placeholder) and **Send**; Enter sends. The bar under the row, "Asking", from Send until the answer AND the probe's counts are there |
| **The exchange** | his line at the right, the reply at the left as it is written (600 characters at most); older ones behind **Earlier (n)**; a Send stored and lost reads **Failed** |
| **The card** | the rule's name; what it takes and how it is measured (`describeRule`); its terms as pills with × (× widens the rule and probes again under the same bar); "Takes n · m from Base default" on the reference; the members' counts `<part number> n` in one wrapping line (amber when short or not read, the part's line as the title); **Try on** in its own muted group; "<rule> loses n holes to <this rule>" per earlier rule; refusals in amber `category: detail`; questions muted. **Add** (off until the counts are there) and **Discard** in one row. A click on the card rings what the probe takes (`is-rule`) |
| **Add** | one `add_rule` with the marks, as the hand row's Apply; CHANGE gains `+ <rule>`; the chip reads Added; the card leaves. A second Send starts a new thread |
| **Discard** | the thread closes `discarded`; the sandbox does not move; the marks stay. No `confirm()` |
| **Closed by an edit** | a hand edit, a removed change, Bring up or Decide closes an open Ask; the chip reads Closed, the card loses its buttons |
| **No part type** | **Suggest types** in the head (`drBusy`): up to 60 parts per press; a fourth column **Suggested** holds one pill per part (the type's name, the reason as its title; `—` for none). Rows stay unticked; a click on a pill ticks its row and sets the bulk bar's type. **Assign** stays his |

Vocabulary added: **Ask · Send · Added · Closed · Earlier (n) · Add · Try on · Suggest types ·
Suggested**.
