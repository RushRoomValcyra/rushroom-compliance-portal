# Drawing controls — what a drafter changes in AutoCAD, and what the portal can change

Date: 2026-11-29. Read-only analysis; nothing in either repo was changed to write it.

Engine = `fusion_scripts/` in the VALCYRA Interiors project (`drawset.py`, `door_dwg.py`, `step2d.py`, `catch.py`).
Portal = this repo: `supabase/functions/_shared/drawing-spec-core.mjs` (called *core*), `template-rules-core.mjs` (*rules*),
`portal-ai/handlers/drawing-spec.ts` (*prompt*), `tools/drawing-worker/worker.py` (*worker*).
Line numbers are HEAD unless marked *wt* (working tree). Both repos carry uncommitted House style work, so some *wt* lines sit 20–30 lines off HEAD.

---

## 1. The answer in five lines

1. Almost everything a drafter touches in AutoCAD's DIMSTYLE is either fixed by house rule (correct) or is the House style now **in build** (arrow size, text height, line weights, Base only). The look is not the main gap.
2. The real gaps are **content on the sheet**: material, board, decor, show face, edge band, grain, Checked/Approved, a DRAFT/SUPERSEDED watermark, notes. A Postęp operator or a goods-in inspector needs these, and today they are absent or blank.
3. The AutoCAD habits an owner misses most are **move this text, put this dimension elsewhere, tolerance this one hole**. All three can be offered as measured *hints*, never as coordinates or typed values. Today they are "code, not spec".
4. Six controls were **accepted but did nothing** (detail view and cup section on panels, section captions, edge names and section labels under rules, Base datums). Step 2 (live since v490, 2026-11-30) refuses each one when it is new, flags a stored one as "does nothing", and marks the Base datums. A control that does nothing is worse than no control.
5. Every Base or type change re-renders all 51 parts, so **effectivity and Rebase (DRAWING_TEMPLATES phase 8)** must come before the Base grows. AutoCAD has no answer to mass change. The portal must have one.

---

## 2. How a change is made today

### The four places a change can live

| Level | Who sets it | How | Reaches |
|---|---|---|---|
| **Callout** | the Ask, scope *This callout* | a patch op addressed to one row (`override_dimension`, tolerance ops), core `:104` | one dimension on one drawing |
| **Drawing** | the Ask, scope *This drawing* | patch ops: views, scale, orient, `y_range`, sheet kinds, `add_pair`, `add_ctq` (core `:94-117`) | one drawing |
| **Part type** (Template) | Drawing Templates page; the Ask can *promote* some drawing ops to Template | rules: selectors, `measure`, tolerances, edges, edge band (`RULE_OPS`, rules `:58`) — form only, the drawing Ask cannot propose a rule | every part of the type |
| **Base** | Drawing Templates → Base, and the Mac's `flat_panel` yaml | sheet plan, outline tolerance, `y_from_top_within`; House style **in build** | every type, every part |

Precedence is drawing override > type rule > Base (`DRAWING_TEMPLATES.md:391`).
The AI never picks the scope. The user picks it with chips (`drawing-spec.ts:124`). A drawing's Ask has no Base scope, by design: "a Base rule reaches every type" (`DRAWING_TEMPLATES.md:1266`). The Base is changed only on the Drawing Templates page and ends in one `drawing_template_save()` (decision 8, phase 6, `:1501`). Base-type asks in a drawing are refused with a pointer: House style asks go to "Drawing Templates → Base → House style" (`drawing-spec.ts:117` *wt*, in build).

### What the prompt can say

Reposition or re-origin one dimension (`pos_x`/`pos_y` from min/max, core `:49`), tolerance a diameter, depth, groove or pocket depth (core `:35-41`), name a hole (`override_dimension dia`, core `:101-104`), add or remove edge views and x-normal sections, change view scale (`SCALES [1,2,5,10,20]`, core `:59`), orientation, sheet split (`y_range`), sheet kinds, add a c/c pair or a CTQ relation between hole groups (core `:106-109`), set datum edges and inside face (core `:97-99`). The `remove_*` ops are in the vocabulary too (core `:96-116`).

### What it refuses, and why

- **A typed value** (`drawing-spec.ts:111`; `BARE_NUMBER`, core `:151`). The drawing must equal the STEP. A drawing that disagrees with its model is the classic source of field failures.
- **Free notes, hole tables, non-filled arrows** (`drawing-spec.ts:118`). One governed path, one house look.
- **Tolerance grammar other than ±, +a −b, or ISO 2768 f/m/c/v** (core `:158-163`). No fits, no GD&T (`DYNAMIC_DRAWINGS.md:875`).
- **Things that are code, not spec** (`drawing-spec.ts:121`): moving a text, suppressing one dimension, a new dimension kind, a dimension between two arbitrary features, a per-hole position tolerance (also `:112`), front/rear edge views, sections with other normals, countersink/cone or slot callouts. The same list names the c/c–CTQ overprint at `face_sheet` right y-stack column 0.

### Verify is the standards checker

AutoCAD's CHECKSTANDARDS checks layer names and styles. Here verify and the mirror read every printed number back and compare it with the STEP (`drawset.py:4403-4404`, `:4680-4685`, `:5123`). That is stronger. It also explains most of the "never" answers below: whatever the prompt can change, verify must still find and read it.

---

## 3. The gap matrix

**Today** codes: `Prompt` (callout, drawing, or promotable to Template) · `Rule` (type rule, form only) · `Base` · `In build` (House style) · `Code` (refused as code, not spec) · `Refused` (house rule) · `Fixed` (hard-coded or derived, no control) · `Not drawn` · `No-op` (accepted, silently does nothing) · `Data` (portal fact, printed).
**Should live**: Callout · Drawing · Type · Base-HS (Base House style) · Base-Sheet (Base sheet / title block, notes) · Data (portal data, per part or type) · Never.
**Value** H/M/L, **Effort** S/M/L.

### 3.1 Dimension style (DIMSTYLE)

| Control | AutoCAD | Today (evidence) | Should live | Value — why | Effort — risk |
|---|---|---|---|---|---|
| Arrowhead type | DIMBLK | `Fixed` closed filled, `door_dwg.py:47-49`; house rule "filled arrows", `drawing-spec.ts:118` | Never | L — one arrow type is ISO 129-1 practice; ticks are architectural | — |
| Arrowhead size | DIMASZ | `In build` — HEAD hard-codes `mutation_scale=5` (`door_dwg.py:48`); Base-HS bounds 3–10 | Base-HS | M — legibility on photocopied A3 at Postęp | S. Text boxes are estimated; re-run the layout guard on a dense part |
| Dimension text height | DIMTXT | `In build` — HEAD `FS=6.2` (`door_dwg.py:25`), `TEXT_H=2.4` (`drawset.py:42`); Base-HS 5–8 pt | Base-HS | M — it also drives how many face bands a part needs | S. `text_len` (`drawset.py:403-404`) grows the boxes, so bigger text can fail composed renders; preview on the densest side panel |
| Caption, title-block, section-letter, CTQ-label sizes | STYLE heights | `Fixed` `drawset.py:361-375`, 9 pt section letters `:3645`, CTQ label 5.5 `:2888`, captions `door_dwg.py:80-82` | Base-HS v2 | L–M — after House style these stay unchanged and the sheet looks half-restyled | S — extend the contract, not the vocabulary |
| Line weights visible / thin / hidden | DIMLWD, LWEIGHT | `In build` — HEAD `LV, LT, LH = 0.55, 0.25, 0.3` (`door_dwg.py:24`), `LH=0.25` (`drawset.py:28`) | Base-HS | M — ISO 128 1:2 ratio; the house look | S. Centre lines 0.2 (`door_dwg.py:74`), section marker 0.25 (`drawset.py:3642`), frame 0.9 (`:341`) stay literals |
| Font | STYLE | `Fixed` Inter, falls back to DejaVu with only a warning (`drawset.py:233-241`); not in the sidecar | Base-HS: record it, fail on fallback; not a prompt | M — a fallback changes glyph widths and therefore the guard result, so two renders of one spec can differ. (Polish glyphs: not needed; Polish words were declined 2026-11-30, Q2 "No Polish.") | S to record + fail; M as a choice |
| Text gap, extension offset/extend | DIMGAP, DIMEXO, DIMEXE | `Fixed` 0.8 / 1.2 / 0.8 (`door_dwg.py:54-64`) | Never | L | — |
| Baseline spacing | DIMDLI | `Fixed` automatic: `PITCH 6.5`, compressed to `PITCH_MIN 4.5` by the guard (`drawset.py:29-30`, `:2633-2638`) | Never as a number; the guard owns it | M — when it fails the render fails, rather than the stack tightening | see build 9, layout hints |
| Fixed-length extension lines | DIMFXL | `Not drawn` | Base-HS (optional) | L | M — touches every face sheet |
| Text placement / alignment | DIMTAD, DIMJUST, DIMTIH | `Fixed` ISO aligned (`drawset.py:198-208`) | Never | L — consistency is the value | — |
| Fit rule for short spans | DIMATFIT, DIMTMOVE | `Fixed` "text beyond arrow" (`drawset.py:407-408`) | Never as a style; a per-row hint (see 3.2) | M | — |
| Text mask | DIMTFILL | `Not drawn` | Base-HS switch | L — only helps in dense hatch | S |
| Precision, zero suppression, round-off | DIMDEC, DIMZIN, DIMRND | `Fixed` rule-based `fmt()`: 0.1, or up to 3 decimals when rounding moves the value more than 0.005; trailing zeros stripped (`drawset.py:326-333`, `door_dwg.py:27-28`) | Never per drawing; the rule beats a fixed DIMDEC | M — "integers only" would print a value that is not the STEP | — |
| Decimal separator | DIMDSEP | `Fixed` point, from `'%.3f'` (`door_dwg.py:28`) | **Declined 2026-11-30 (Q2 "No Polish.")**: the point stays, for every recipient; no separator per recipient is built (it was: data, the recipient's language, see 3.6) | — | — (verify keeps reading the point only) |
| Units | DIMLUNIT | `Fixed` mm (`drawset.py:379`) | Never | — | — |
| Alternate units | DIMALT | `Not drawn` | Never | — | — |
| Measurement scale factor | DIMLFAC | `Not drawn` | Never — prints values unlike the geometry, same intent as "no typed value" (`drawing-spec.ts:111`) | — | — |
| Count prefix ("4x Ø8") | DIMPOST, prefix | `Fixed` count only on edge/section/detail callouts (`drawset.py:975-1001`, `:3040-3052`, `:3563`); face holes get one callout each (`:2697-2700`) | Base-HS (Words). **Built and deployed (2026-11-29):** `depth` may be renamed on the Base (`d`), printed `Ø8 d 13` with one space kept; `↧` (ISO) is not offered, because the drawing font (Inter) has no glyph for it; the count prefix stays open (it touches the number) | M — ISO `Ø8 ↧13` vs "Ø8 depth 13" | M — see Words + Legend |
| Tolerance display | DIMTOL, DIMLIM, DIMTFAC | `Fixed` inline at full height, `13 +0.3 -0` (`drawset.py:1001`, `:1034`) | Never; keep inline | L — readable, and verify parses it | stacked would need verify work |
| Child styles (radial, angular) | dimstyle families | `Fixed` one implicit style | Base-HS, if radial/angular ever exist | L | — |
| Annotative scaling | DIMSCALE, ANNOTATIVE | `Fixed` the engine draws in paper mm | Never — already solved | — | — |

### 3.2 Dimensioning methods and dimension edits

| Control | AutoCAD | Today (evidence) | Should live | Value — why | Effort — risk |
|---|---|---|---|---|---|
| Overall L × W + outline tolerance | DIMLINEAR | `Prompt` derived; outline tolerance promotable / Base (`drawset.py:3364-3367`; `flat_panel.yaml:24`) | as today | — | — |
| Board thickness with tolerance | DIMLINEAR + DIMTOL | **Built and deployed (2026-11-30, step 4):** tolerance kind `thickness` (core `:35-41`), set on a drawing (`set_tolerance`), a type body or the Base (Base Lines row "Board thickness"). The engine prints it after the measured thickness in the edge-bore, groove and cup sections (`18 ±0.3`) and verify checks it; set nowhere, the section prints `18` as before. No default value (§6 Q3: no owner yet). Before: printed with an empty tolerance (`drawset.py:3561`, `:3726`) | Data per part/type (board standard: 18 vs 25 mm, MDF vs chipboard) → Type default; Base only as fallback; drawing override | **H** — depths are toleranced +0.3/−0 from a face on a ±0.2–0.3 board. Without a thickness tolerance a breakout cannot be assigned to the board or to the drilling | S — one tolerance kind; verify already reads the row |
| Baseline from a datum edge | DIMBASELINE | `Fixed` always, y-stack (`drawset.py:2840-2950`) | Base (method) | H — matches the CNC zero | — |
| Chain / c/c | DIMCONTINUE | `Prompt` `add_pair` (core `:106-107`); `Rule` `measure.cc` (rules `:47-48`); c/c across a face not built (rules `:272`) | as today, plus c/c across in rules | M — hinge and 32 mm system | M |
| Ordinate | DIMORDINATE | `Not drawn` | Base (`method: baseline \| ordinate`) | **H** for Postęp — one zero and a number at each hole; removes the stack width that drives face banding and guard failures | L — new layout and verify reader. Ask Postęp first |
| Diameter + depth hole note | DIMDIAMETER + text | `Prompt` derived wording; name via `override_dimension dia` / `set_hole_rule name`; `Rule` `measure.callout` (`drawset.py:975-1043`; core `:101-104`; rules `:263`) | Words on Base-HS (**built and deployed 2026-11-29**: `depth` renamable on the Base; `through` / `into the` stay fixed, they are hashed row text); name at callout/type | H — this is the drilling instruction | see Words |
| Edge round / corner blend / hole-mouth round | DIMRADIUS | **Built and deployed (2026-11-30, step 4):** tolerance kind `edge_round` (core `:35-41`): the tolerance only, the radius is measured from the STEP and never typed (`R1 ±0.3` is refused). The engine prints it after each radius in the door part sheet's leader note (`R1 ±0.3 on all four edges, both faces`) and, when set, as a third header line on a flat panel's overview; a set tolerance on a STEP with no edge round is reported ("the STEP has no edge round"). Corner blends and mouth rounds keep an empty tolerance. Before: printed only on the part sheet as a leader note ("R1 on all four edges…", `drawset.py:4039-4060`), sidecar rows `edge_round`/`corner_round` with empty tolerance (`:4056-4059`); classified in `step2d.py:120-124` | Type/Data: a tolerance kind `edge_round` in `TOLERANCE_KINDS` (core `:35-38`) | **M** — every Rev B panel carries Postęp's R1 since 2026-11-26, and goods-in has no acceptance criterion for it | S — one tolerance kind |
| Countersink / cone / chamfer | DIMANGULAR, leader | **Worse than `Code`**: a cone or other non-plane, non-cylinder face that is not a classified round lands in `other_faces`, and the render **fails** ("neither plane nor cylinder… handle explicitly", `drawset.py:516-517`). Prompt lists it as code (`drawing-spec.ts:121`); only a counterbore depth tolerance exists (core `:37`) | Type (feature class) | M today, **H** the day back-panel or LED-profile fixings get countersinks: a CAD change will then stop the drawing, not merely leave a feature undrawn | M — catch class + callout + verify |
| Slot | — | `Code` (`drawing-spec.ts:121`) | Type | L–M | M |
| Groove width / depth / offset | DIMLINEAR | `Rule` groove tolerances (rules `:52`); `Prompt` tolerances; groove section derived (`drawset.py:3648-3752`) | as today | H — LED line fit; just built (6c93746) | — |
| Angular, aligned, arc, jogged radius | DIMANGULAR etc. | `Code` — "a new dimension kind" (`drawing-spec.ts:121`) | Type, if parts get them; must stay measured | L on rectangular panels; M with a curved front | M each |
| Dimension between feature A and B | DIMLINEAR picks | `Code` (`drawing-spec.ts:121`) | Drawing / Type as a *measured relation*, `add_pair` / `add_ctq` generalised | M — the second most missed AutoCAD move | M |
| Centre marks / crosses | CENTERMARK | `Fixed` face hole = dot `ms 1.2` (`drawset.py:2676`); centre lines only on pockets, section bores, hinge sheet (`:2808`, `:3586-3588`) | Base-HS switch `hole_mark: dot \| cross` | M — an inspector with a rule reads crosses faster on a first-off panel | S |
| Symmetric to a centre line | DIMLINEAR + CL | `Not drawn` | Type (relation "about centre") | L–M — hinge and handle symmetry on doors | M |
| Dimension breaks | DIMBREAK | `Not drawn` | Never — layout and guard own it | L | — |
| Inspection dimension / balloons | DIMINSPECT | `Prompt` CTQ only as a relation between two hole groups (`add_ctq`, core `:108-109`; `drawset.py:1888-1937`) | Base-Sheet numbered balloons from the sidecar; CTQ on a single dimension at type/drawing | **H** — the first-article report and Postęp's check sheet need "#7". The sidecar already holds stable row addresses (`DYNAMIC_DRAWINGS.md:71`) | M — the guard must place balloons |
| Reference dimension "(…)" | parentheses | `Not drawn` | Drawing / Type flag on a row | M — overall sizes that follow from others are otherwise inspected twice | S–M — verify keeps the row |
| Not-to-scale (underlined) | text override | `Not drawn` | Never — impossible when every number is measured; give it a refusal line | — | — |
| Basic (theoretically exact) | DIMTOL basic | `Not drawn` | Comes with GD&T position only | L | — |
| Text override / typed value | DIMTEDIT, Properties | `Refused` (`drawing-spec.ts:111`; `BARE_NUMBER`, core `:151`) | Never | — the drawing would disagree with the model | — |
| Move dimension text | grips, DIMTEDIT | `Code` "moving a text" (`drawing-spec.ts:121`) | Callout *hint* (`side: left\|right\|beyond`, `column: n`), never a coordinate | **H** in owner frustration, M in supplier value | M — guard and verify read hint positions from the Recorder |
| Move dimension line / reorder a stack | grips | `Not drawn` | Never — the engine orders short dims nearest the part | L | — |
| Flip arrow / oblique extension lines | DIMEDIT | `Not drawn` | Never | L | — |
| Suppress one dimension | ERASE | `Code` (`drawing-spec.ts:121`) | Drawing — as *relocation* ("on sheet N instead") or *reference*, never deletion | M — completeness checks every STEP feature, so deletion must stay impossible | M |
| Re-pick one dimension's origin | DIMREASSOCIATE | `Prompt` `override_dimension pos_x\|pos_y from min\|max` (core `:54`, `:110`). **Built and deployed (2026-11-30, step 4):** `pos_t from inside\|outside` on one edge bore (core `:54`, `validateOp`), the face named by the type's inside face and mirrored with the hand; only on a drawing composed by a type's rules (refused on one known not to be: "this drawing is drawn without rules, …; set Thickness from on the type's rule"); a face hole is refused. Before: thickness datum only in rules (`pos_t`, rules `:258-260`) | Callout, **plus `pos_t`** | M — a type rule can flip an edge bore's depth to the outside face, a drawing cannot | S — add `pos_t` to `POS_OVERRIDE_KINDS` |
| Tolerance on one dimension | DIMTOL | `Prompt` dia, depth, groove_*, pocket_depth (core `:41`, `:104`) | as today | — | — |
| Per-hole position tolerance | DIMTOL on position | `Code` — `ptol` per face sheet (`drawing-spec.ts:112`, `:121`); a rule **can** (`TOL_KEYS pos`, rules `:50`) | Callout + Type | **H** — the first thing a hinge or connector supplier asks for. A type can do what a drawing cannot | M — `face_sheet` prints `ptol` per row; verify `_printed_tol` per row |
| Fit codes (Ø8 H9 dowel) | text | `Refused` by grammar (core `:158-163`) | Type feature class + a closed ISO 286 fit list in the grammar | M — dowel fit is what a fitter feels first | S–M |
| Threads, threaded inserts | thread note | `Not drawn` (no "thread" or "insert" in `drawset.py`) | Type feature class | M — insert pull-out is a field complaint | M |
| Space / align dimensions | DIMSPACE, DIMALIGN | `Fixed` automatic | Never | — | — |

### 3.3 Datums and geometric tolerances

| Control | AutoCAD | Today (evidence) | Should live | Value — why | Effort — risk |
|---|---|---|---|---|---|
| Datum edges x/y for all holes | UCS / baseline origin | `Prompt` `set_datum` / `set_inside_face` / `set_from_top_rule`, promotable (core `:97-99`); type edges in the form (`app.js:15835`); Base `y_from_top_within`. **`No-op`**: `derive_template` overwrites Base `datums.x/y/inside_face` (`drawset.py:2141-2151`); composed renders reach them only through `as_modelled` edge tests (`catch.py:32-33`, `:92-135`) | Type (edges) + drawing override. Remove or label the dead Base keys | M — a Base field that does nothing is a governance leak | S — doc/UI |
| Datum feature symbols | GDT datum | `Fixed` drawn on edges rows start from; letters P/Q/R/S (`drawset.py:36`, `:425-439`) | Never as a prompt — derived, so a mark cannot lie | — | — |
| Datum targets | — | `Not drawn` | Never (until warped glass or stone) | L | — |
| Feature control frame (position, flatness, perpendicularity) | TOLERANCE | `Not drawn` — grammar is ±, +a −b, ISO 2768 only (core `:158-163`); GD&T out of scope (`DYNAMIC_DRAWINGS.md:875`) | Base-Sheet first: a warp and diagonal requirement line, readable by verify as a number. Later Type: position frame per hole class against P/Q/R | **H** for long panels — on 2269 mm sides warp and diagonal are what goods-in actually measures. Today P/Q/R/S are referenced by nothing | S as a line; L for real frames |
| ISO 2768-2 H/K/L or a company furniture class | text | `Refused` `RE_ISO [fmcv]` (core `:163`) | Base | M — 2768-1 is written for machined metal; MDF needs a company table | S — grammar + title-block cell |

### 3.4 Annotations, symbols, tables

| Control | AutoCAD | Today (evidence) | Should live | Value — why | Effort — risk |
|---|---|---|---|---|---|
| General NOTES block | MTEXT | `Refused` (`drawing-spec.ts:118`, `:121`). `notes()` exists (`door_dwg.py:105-112`) but drawset does not import it (`drawset.py:26`); the hand-made door drawings had one (`door_dwg.py:324-330`) | Base-Sheet: a **closed note library** picked by id, never typed; optional per type | **H** — "sizes are finished incl. band", "no breakout on show face", "drill from inside face", "ISO 13715 edges" have no home | M — printed region + verify reads ids back |
| Free text / leader note | MTEXT, MLEADER | `Refused` | Never — same governed path as notes | — | — |
| Edge band | text / block | `Prompt` free text via `set_edge_band` (core `:101`) + `Rule` (rules `:58`); overview only, never on face sheets (`drawset.py:3329-3374`); none on the Base. Band follows its edge on a mirrored part (`:3361`) | Data per part/type: a coded band from a band library (thickness, decor, radius, pre-mill) → printed on overview and face + legend | **H** — 0.8–2 mm per edge; cut-vs-finished size is the classic panel dispute | M — portal table + catch for the finished-size statement |
| Edge / face names | text | `No-op` legacy `name_edge` (core `:100`) is forced to edge words under rules (`drawset.py:530-532`) | Never under rules — refuse in validation | L | S |
| Face marking (show face / A) | text | `Prompt` inside face exists (`set_inside_face`); only "VIEW ON <face>" prints (`drawset.py:2977` *wt*) | Data (decor per face) + Base-Sheet print | **H** — drilling from the wrong face is the most expensive panel defect | S–M |
| Grain / decor direction arrow | block | `Not drawn` | Data (decor `directional`) → automatic arrow | M; H the day a woodgrain variant exists — nesting rotates parts | S–M |
| Surface finish / colour code | block | `Not drawn` | Data → title block | M | S |
| Edge condition ISO 13715 | block | `Not drawn` | Base note library | L–M | S |
| Hidden lines | linetype | `Fixed` always dashed (`drawset.py:480-486`) | Base-HS on/off per view type | L–M | S |
| Revision cloud / delta | REVCLOUD | `Not drawn` | Data: automatic from the sidecar diff between issues | **H** — today Postęp diffs every Rev by eye | M — per-row sidecar hash exists |
| Legend | table | **Built and deployed (2026-11-29):** drawn by the engine on every sheet that prints a renamed House style word, one line per word found ("d = depth"), no heading, at the House style text size, on proven-blank pixels (top left → top right → bottom left; none free fails the render by name) | Base-Sheet, automatic: only symbols and words used ("d = depth"); band and hardware entries later | M — explains house symbols to a new operator | S — comes with Words |
| Balloons / parts list | MLEADER, TABLE | `Not drawn`; `tables` read only for door sets (`drawset.py:3775`) | Base-Sheet, with multi-part sets | L now | M |
| Hole table | HOLETABLE | `Refused` (`drawing-spec.ts:118`, `:121`) | Base option: an extra inspection sheet from the sidecar (tag, X, Y, Ø, d, face) | M–H — for 60+ holes it is what inspectors tick. Not the CNC source: Postęp programs from STEP (`ROADMAP.md:15`) | M — verifiable by construction |
| Hardware reference | blocks, tool palettes | `Not drawn` | Data: BOM child linked to a hole class → "Ø35 for <hinge article>" on the callout and legend; never free text | M–H — ties the drilling pattern to the hardware revision | M |
| General-tolerance / band / material tables | TABLE | `Not drawn` | Base-Sheet (2768 ranges) / Data (band, board) | L–M | S each |

### 3.5 Views and sheets

| Control | AutoCAD | Today (evidence) | Should live | Value — why | Effort — risk |
|---|---|---|---|---|---|
| Edge views x/y min/max | VIEWBASE, projected | `Prompt` add/remove/set (`drawset.py:2167-2174`; core `:111-113`) | as today | — | — |
| Front / rear edge view | projected view | `Code` (`drawing-spec.ts:121`) | Type | **H** — cam and dowel bores on those edges are now only words in callouts | M–L |
| Section, normal x | VIEWSECTION | `Prompt` (core `:111`, `normal: ['x']`) | Drawing + Type | — | — |
| Section, other normals | VIEWSECTION | `Code` (`drawing-spec.ts:121`) | Type ("always a section through Ø35") | M–H | L |
| Groove section cut position | VIEWSECTION | `Fixed` mid-length (`drawset.py:3743-3745`) | Callout / Type (`at: end \| at hole`) | M — operators check where the groove meets a hole or ends | S–M |
| Detail view on a panel | VIEWDETAIL | `Refused (v490)`: `contextRefusal` rule 1a on a panel (core `:572`, words `HONESTY_WORDS.detail` `:397`); a stored one is flagged (`inertInPatch` `:613`). Drawn only on the door `hinge_sheet` (`drawset.py:3924-3925`) | Build later as Type/Drawing | M — a 2:1 detail ends layout fights in dense top bands | M build |
| Cup section on a panel | VIEWSECTION | `Refused (v490)`: rule 1b (core `:573`); read only on `hinge_sheet` (`drawset.py:4053-4059`) | Build with section normals | M | — |
| Section caption | text | `Refused (v490)` per view kind in validation: `add_view` takes what `VIEW_KIND_ARGS` lists (core `:164`, `:408-411`); `set_view` caption on an `L-L` id (core `:492-493`). Edge and detail views read it (`drawset.py:3571`, `:4008`) | as today | L | — |
| Section face labels | text | `Refused (v490)` under a type's rules (rule 3b, core `:574`, `:583`); never on an edge or detail view (`VIEW_KIND_ARGS`, core `:164`) | as today | L | — |
| View scale | VIEWEDIT | `Prompt` `SCALES` (core `:59`). An edge view's own scale: `add_view edge scale` `Refused (v490)` (core `:411`); `set_view` scale on a panel's single-letter id `Refused (v490)` too (rule 4a, owner decision 2026-11-30; `contextRefusal`, core `:586`); a stored one keeps rendering and is flagged (`inertInPatch`). Engine: an edge view drawn at its sheet's scale (`engine-step2-final.patch`, not applied) | as today | M — a differing edge scale distorted thickness (`drawset.py:3491-3501`) | — |
| View caption scale text | text | `Fixed` derived (`drawset.py:3391-3406`) | Never typed | — | — |
| Views at type level | — | `Prompt` drawing only: view ids are per part, so they cannot be promoted (core `:130`, OP_LEVEL drawing) | Type, selector-addressed ("section through holes matching rule R") | **H** — 51 parts share one type | M — after rules are proposable and other normals exist |
| Isometric / auxiliary view | VIEWBASE iso | `Not drawn` | Base-Sheet option: an orientation iso on the overview | M — cuts flip errors on the bed | M |
| Broken view | break lines | `Prompt` derived per band at `y_range` (`drawset.py:2472`, `:386-401`) | as today | — | — |
| View placement | MOVE | `Fixed` engine (`drawset.py:3350`, `:3388-3390`) | Never — every text must stay findable by verify | — | — |
| Hatch pattern / scale | HATCH | `Fixed` `'////'`, density not scale-aware (`door_dwg.py:157`; `drawset.py:245`) | Base-HS (scale-aware); material hatch via Data | L | S |
| Section marker style | — | `Fixed` (`drawset.py:3639-3645`) | Base-HS v2 | L | S |
| Sheet split, bands, face order | layouts | `Prompt` `y_range`; `set_sheet_plan` face_order promotable + Base (core `:103`; rules `:758`); bands derived from 245 mm (`drawset.py:2194`) | Type intent: "max N sheets", "split between hole groups" | M | M |
| Sheet kinds | layouts | `Prompt`; door kinds hard-coded to the M door family (`door_dwg.py:20-22`) | Code (door generalisation) | L | L |
| Orientation | VIEWROTATE | `Prompt` `orient` (core `:113-114`). The fit check (item 5 of §5 step 2) is built, not applied: it ships in the one engine patch, `engine-step2-final.patch`, with the plan-proof pin `run_plan.py:1054-1057` moved by owner decision (2026-11-30). Until the patch is applied a patched sheet that overflows still overflows silently. Once applied, only a sheet whose orient, scale or y_range a patch set is checked, and an overflow fails the render by name | Drawing | L–M | — |
| Paper size | PAGESETUP | `Fixed` A3 (`drawset.py:336-343`, `:373`). The create modal's size, scale and projection fields were removed 2026-11-25 (8ccbc18, v459); the extract's unused keys left in v490 (`portal-ai/index.ts:1245`) | Base-Sheet, only if Postęp asks | L | M A2 |
| Frame / margins | — | `Fixed` ISO 5457 (`drawset.py:342`) | Never | — | — |
| Mirror / handed parts | MIRROR, "LH shown" | `Not drawn` as a statement. The engine composes mirror pairs: names survive mirroring (`drawset.py:530-539`), band follows its edge (`:3361`), view on the opposite face (`:3811`); yet Side Panel Left and Right are separate drawings and nothing prints the hand or names the twin | Data: a mirror-pair link → title block "LH; RH = drawing N"; later one drawing for both hands | **H** — wrong hand is scrap on a long side panel | S to print; M for a shared drawing |

### 3.6 Title block, revision, release

| Control | AutoCAD | Today (evidence) | Should live | Value — why | Effort — risk |
|---|---|---|---|---|---|
| Title, drawing no., issue, date, set | attributes / fields | `Data` refused in a patch (core `:68`, `:366-368`) | Data, as today | — | — |
| Owner / designed by | attribute | `Base` the Mac's yaml, no op (`drawset.py:367`, `:377`) | Base-Sheet (portal form) | L | S |
| Checked / Approved | attributes | **Built and deployed 2026-11-30 (step 3):** one `Approved` cell, stamped at release with the releasing user's name (else email) and the UTC day of the request; `Checked by` is gone (form 2) | Data, one Approved cell from `released_by`/`released_at` (Q5, 2026-11-30) | **H** — a released PDF with blank approval fails a supplier's or auditor's first look | S — worker overlay + a portal fact |
| Status watermark DRAFT / SUPERSEDED | — | **Built as stamped (step 3):** DRAFT on every render's stored copy; SUPERSEDED on a copy of the issue a release replaces (its released file is never rewritten), whatever its page size; also when the new issue flips (a hand upload) and the replaced issue was stamped | Data | **H** — a printed Draft must not be machined | S |
| Plot stamp / controlled copy | PLOTSTAMP, fields | **Built as stamped (step 3):** a QR to `?d=<drawing>&i=<issue>` (the check line) and `dl` + 8 hex of the dimension list; the file's sha256 is stored, not printed | Data: QR or short URL to the portal revision + PDF hash | **H** with the watermark — the shop floor can check a paper copy is current | S |
| CAD source Rev + STEP hash | field | `Data` already printed in the change lines: `"From CAD Rev %s · %s" % (rev, sha8)` plus Template/Base version lines (`tools/drawing-worker/worker.py:549`) | as today | — | — |
| Change lines / issue "why" | revision text | `Data` overwritten with provenance on every render (`worker.py:549`); max 7 (`drawset.py:351-354`). **Step 3:** the issue's "why" is stamped beside the title block, from the newest confirmed Ask REQUEST line since the previous issue ("(+n earlier)"), else the template change's request; 200 code points at most, printed on at most two lines: a word wider than a line is broken where it reaches the edge and a longer why is cut with "…" (the portal keeps it whole) | Data: add the issue's "why" from the Ask REQUEST line (`drawing-spec.ts:127`) | M | S–M |
| Revision table (history) | table | `Not drawn` — change lines are never a per-issue history | Data | M | M |
| Material / board / decor / band | attributes | `Not drawn` — no cells (`drawset.py:345-383`); the old door NOTES had it (`door_dwg.py:325`) | Data per part/type, printed, never typed | **H** — without it the drawing is not a complete make-and-accept instruction | M — portal attributes + cell |
| Article no. / mass | attributes | Article no. **built as stamped (step 3)**: the part number, frozen at render; mass `Not drawn` | Data | M–H — Postęp orders and labels by article | S |
| Scale cell | field | `Fixed` derived | Never typed | — | — |
| Projection symbol | block | `Fixed` first angle: narrow end left, circles right (`drawset.py:385-387`), ISO 5456-2 — correct | Never (EU) | — | — |
| Sheet n(N) | field | `Fixed` (`drawset.py:376`) | Words | L | S |
| Standards line (ISO 128 / 129-1 / 5459) | text | `Not drawn` | Base-Sheet | L–M | S |
| Language of printed words | — | `Fixed` English literals (`drawset.py:365-383`, `:2977`, `:3668` *wt*) | **Declined 2026-11-30 (Q2 "No Polish.")**: English only; no recipient language or decimal separator. The term table lives on the Base: seven ids since step 3 (depth, groove, interrupted, see sheet, through, c/c, and the count sign x or ×; DRAWING_TEMPLATES §5.6) | — | — |
| STEP-is-master statement | text | **Built (step 3, title-block form 2):** "STEP is the CNC master, PDF the contract" under the owner cell on every sheet | Base-Sheet line: "STEP is the CNC master; this PDF is the contract" | M — settles which wins in a dispute | S |

### 3.7 Layers, plot, output, workflow

| Control | AutoCAD | Today (evidence) | Should live | Value — why | Effort — risk |
|---|---|---|---|---|---|
| Layers, linetype scale, CTB | LAYER, LTSCALE, CTB | `Fixed` monochrome, literal dashes | Never — PDF-only, black and white | L | — |
| DXF/DWG for CAM | SAVEAS | `Fixed` PDF + PNG only (`drawset.py:4063`, `:4099`) | Data/output option, only if Postęp asks | L | L |
| Undo / remove ops | UNDO, ERASE | `Prompt` `remove_*` in the vocabulary (core `:96-116`); only `remove_rule` and type-sandbox undo are UI-only | as today | — | — |
| Scope choice | — | `Prompt` UI chips; AI never picks (`drawing-spec.ts:124`); no Base scope from a drawing (`DRAWING_TEMPLATES.md:1266`) | as today. A Base Ask exists only on the Drawing Templates Base page (`:1354`) and ends in a Save, never a patch | — | — |
| Type rules from the Ask | — | `Rule` form only. `RULE_OPS` exist (rules `:58`: add_rule, set_rule, remove_rule, reorder_rules, set_edges, set_edge_band), but the drawing Ask's `SPEC_VOCAB` has none (core `:94-117`) | Type via the Ask — designed as DRAWING_TEMPLATES phase 7 (`proposeDrawingRule`, census, guard; `:1379`, `:1502`), not built (`:1636`) | **H** — the richest model is out of the AI's reach | M–L |
| Layout guard | — | `Fixed` overlaps are reported on every render (`text_overlaps`, ink boxes, 0.3 mm; `Set.layout_guard` / `Set.text_overlaps`, `drawset.py:4547-`) and refused at Release (portal), never at Draft; hand uploads not gated; no exemption. c/c-over-CTQ survives on the legacy (no type) section sheets and is refused at their Release (`proofs/README.md:326-328`; `drawing-spec.ts:121`) | Built in step 7 (§5) | **H** — an unreadable number on a released sheet | S–M — no re-pin, no exemption: a new summary key |
| Standards checker | CHECKSTANDARDS | `Fixed` verify + mirror read values back against the STEP (`drawset.py:4403-4404`, `:4680-4685`, `:5123`) | as today | — stronger than AutoCAD's | — |
| Mass change / effectivity | none | `Not drawn` — phase 6 (versions, one Save) is live (0073, deployed 2026-11-28, commit 28da5f5); Rebase and "behind by effect" are phase 8 (`:1503`), live since v487/v488 | Data (phase 8) | **H** — see section 5, step 1 | M |
| Sheet set index / cover | Sheet Set Manager | `Not drawn` | Data, with multi-part sets: drawings, revisions, status | M | M |
| Drawing compare / issue note | DWG Compare | `Not drawn` | Data: changed rows from the sidecar diff, as an issue note to Postęp | M–H — same data as revision deltas | M |

### Count by today state

120 controls listed. Fixed (hard-coded or derived, no control): 37 · Not drawn: 35 · Prompt (callout, drawing or promotable): 19 · Code: 8 · Refused: 6 · No-op (accepted, does nothing): 5, plus the Base datums counted under Prompt = 6 · In build: 3 · Data (already printed): 3 · Rule: 2 · Base: 1 · Render fails: 1 (countersink/cone).
(Rows with two states are counted under the first code in the Today cell.)
After step 2 (v490): the five No-op rows are refused when new (and flagged when stored), so No-op is 0; the Base datums are marked, not removed (x and y are live under a type's rules). The rest of the matrix is not re-counted.

---

## 4. What should never be prompt-able per drawing, and why

The principle: **a drawing is a view of the STEP plus a governed house standard.** A prompt may choose *what to show and how strictly to accept it*. It may never choose *what the part is*, or how the house prints.

| Never | Why |
|---|---|
| A typed value or text override | The drawing must equal the STEP. The drawing that disagrees with its model is the classic source of field failures. |
| A measurement scale factor (DIMLFAC) | Prints values unlike the geometry; it is a typed value in disguise. |
| Not-to-scale dimensions | Impossible when every number is measured. |
| Typed scale text | Drifts from the real view. |
| Deleting a dimension without relocation or reference flag | Completeness (every STEP feature dimensioned) must hold. |
| View or text coordinates | Verify must find every text; a coordinate also breaks on the next CAD rev. Hints (side, column, sheet) are the substitute. |
| Arrow type, units, alternate units, frame, projection, precision rule | One house standard. A per-drawing variant is noise the shop must decode. |
| Free notes and leaders | Replaced by the closed note library: the same words every time, readable back by verify. |
| House look (arrow size, text height, weights) on one drawing | It belongs to the Base House style (**in build**), changed on the Drawing Templates Base page and saved once for all. |
| Material, band, decor, approval, status | Portal facts. Typing them on a drawing creates a second, unsynchronised source of truth. |

---

## 5. Proposed order of builds

Smallest high-value first, with the dependencies the critic found put in place.

**0. House style — live since v485.** Arrow size, text height, three line weights; Base only.
- *Unlocks:* "make the arrows bigger", "thicker outline" on the Drawing Templates Base page.
- *Risks / close-out:* preview the densest side panel, not a sparse one (text height feeds `text_len` and the guard). Record the font in the sidecar and fail on fallback. Plan v2 (caption, title-block, section-letter sizes; centre crosses; hidden on/off; hatch density) so a restyle is not half-applied. Its release depends on step 1.

**1. Build phase 8 (effectivity and Rebase); phase 6 is already live — live since v487/v488.**
- *Unlocks:* any Base or type change after House style can show which released drawings are behind, and reissue them as drafts.
- *Why first:* House style, Words, notes and title-block cells each touch all 51 drawings. Without it nobody can see what a mass change did. This is the PLM mass-change problem; AutoCAD has no answer, the portal must.
- *Risk:* none new; it is already designed (`DRAWING_TEMPLATES.md:1503`).

**2. Honesty pass on the vocabulary (S).**
- *Changes:* refuse `add_view` `detail` and `cup_section` on panels; refuse `caption` per view kind in validation (not only in the prompt); refuse `name_edge` and `set_view labels` on rule-driven drawings; pin an edge view's scale to its sheet; re-check fit on `orient`; remove the dead create-modal fields; mark or remove the dead Base `datums.x/y/inside_face`.
- *Unlocks:* nothing new to prompt, but every accepted ask now changes the sheet.
- *Risk:* old patches that carry these ops must be migrated or flagged.
- **Built 2026-11-29; live since v490 (2026-11-30).** The engine half is one patch (`engine-step2-final.patch`), applied and committed in fusion_scripts the same day. As built:
  - *The drawing's context* (`drawing-spec-core.mjs`): `viewContext` (`:547`) says whether the drawing is a **panel** (a template version, or a per-part spec with no door sheet) and whether it is **composed** under a type's rules (the render's `result.layout` when that render is on the head's version, else rules or stated edges in the type or Base body; unknown never refuses). `contextRefusal` (`:563`) refuses a NEW op; `validateOp` stays context-free. Called in portal-ai `shapeAnswer` after the `set_sheet_plan` check (`drawing-spec.ts:404`) and in portal-api `applyDrawingSpecOps` before `applySpecOps` (`index.ts:12071`).
  - *Item 1, detail and cup section on panels:* "a panel has no hinge sheet; a detail view is drawn only on a door's hinge sheet"; "a panel has no cup to section; a cup section is drawn only on a door's hinge sheet". Door sheet kinds on a panel too (decision D1): "a hinge_sheet is a door sheet; a panel is drawn on overview and face sheets".
  - *Item 2, caption per view kind:* `add_view` takes what `VIEW_KIND_ARGS` lists (core `:164`): "a section view prints its own caption (SECTION and its scale); caption applies to edge and detail views". `set_view` caption on an `L-L` id: "B-B is a section; a section prints its own caption (SECTION B-B and its scale); …". A hand-named door `cup` view is not caught (D2).
  - *Item 3, edge names and labels under a type's rules:* "under the type's rules an edge is named by its word (front, rear, bottom, top); the name would not print"; "under the type's rules a section's faces are named by their edge words; labels would not print". `labels` is no longer taken by an edge or detail view. Revert skips `name_edge` on a composed drawing instead of being refused (D3; `app.js:18419`).
  - *Item 4, edge view scale:* `add_view edge scale` refused: "an edge view is drawn at its sheet's scale; change the sheet's scale (set_sheet)". `set_view` labels on a panel's single-letter id refused: "an edge view prints no face labels; labels apply to sections". `set_view` scale on a panel's single-letter id refused (rule 4a, owner decision 2026-11-30): "set_view: an edge view is drawn at its sheet's scale; change the sheet's scale (set_sheet)", category `house_style`, lives in `house_rule`; a stored one keeps rendering and is flagged (`inertInPatch`), never dropped. The two Ask-thread tests that applied `set_view A scale 5` now apply `set_view B-B scale 5` (a section keeps its own scale), with the same intent. Engine: an edge view is drawn at its sheet's scale, and a caption ending in a scale gets the sheet's (engine patch).
  - *Item 5, fit on orient:* engine only. **Built, in the one engine patch** (`engine-step2-final.patch`): it moves the legacy plan-proof pin `run_plan.py:1054-1057` (`plan:layout_guard`), by owner decision (2026-11-30): the one-band overflow now fails by the fit check's words, exit 4, no file left. The guard's caption branch keeps a proof of its own, the new case `template_top_stub_bands_caption`. Until the patch is applied, a patched orient, scale or y_range that overflows overflows silently, as before. Once applied: only a sheet whose orient, scale or y_range a patch set is checked; an overflow fails the render with kind `layout`, "sheet N does not fit: … ; it fits <orient> at 1:S".
  - *Item 6, the dead create-modal fields:* the modal fields left on 2026-11-25 (8ccbc18, v459); this step removed the five unused extract keys (`portal-ai/index.ts:1245`). `createDrawing` and `notes` stay (D6, D7).
  - *Item 7, the Base datums:* marked, not removed (D8): "Base datums: x and y are the as-modelled answer of the front and bottom edge tests; inside_face is read only by an as_modelled inside test; without rules or stated edges the derivation decides all three (only y_from_top_within is read)." (`render-job-core.mjs:548`; DRAWING_TEMPLATES.md M0 row.)
  - *The honesty flag:* `getDrawingSpec` answers `honesty: { panel, composed, composed_from, inert: [{ key, why }] }` on the live head's patch, and `inert: [{ index, why }]` on a history row when non-empty (`index.ts:11915`, `:11970`). The History shows a muted " · does nothing" with the reason on hover; the rail shows "Does nothing here: n". A stored op is never refused, replayed or removed.
  - *Engine patch and proof cases:* one patch, `engine-step2-final.patch`, carries `drawset.py` (items 4 and 5 and the item 7 docstring), `proofs/run.py` (a `datums` case key), `proofs/run_plan.py` (the moved `layout_guard` pin), `proofs/README.md`, five patch files, one type body and seven new proof cases (`template_left_edge_scale_5`, `template_left_sheet1_scale_20`, `base_datums_x_max_template_left_revB`, `base_inside_face_min_type_seed_left_revB`, `template_left_sheet1_landscape`, `template_left_sheet1_landscape_20`, `template_top_stub_bands_caption`): 77 cases in all after it. The seventh keeps the layout guard's caption branch proven: the moved pin was its only proof, and the fit check measures only the picture, so a patched band that fits can still push its rows into the caption (`expect_failure` "… 9.2 mm into the caption at the top of the sheet"; with the caption check removed in a scratch mutant the case renders and fails). Its suite in a scratch copy: 77 cases, 0 failed; 15 catch, 11 style and 39 plan proofs, 0 failed; the oracle Side Panel Left Rev F still d8471e84.
  - *Owner decisions (2026-11-30):* (1) item 5: "update the proof" — the `layout_guard` pin moves to the fit check's words and item 5 ships in the engine patch; (2) rule 4a: "refuse it" — `set_view` scale on a panel's edge view is refused, the Ask-thread pins move to a section id; (3) rules 3a/3b: "keep scope" — the "under the type's rules" refusals keep category `scope`, no code change.
  - *After review (same day):* Promote runs the same context refusal on the ops it keeps at drawing level before any version or carry row is written (`index.ts`, `promoteDrawingSpecOps`); a view-range knob (`y_max_shown`, `y_min_shown`, `x_shown`) on a panel's single-letter id is refused, "an edge view draws the whole edge; y_max_shown, y_min_shown and x_shown apply to sections" (`edge_view` reads none of them), and flagged in a stored patch; the static composed fact applies the type's `off` to the Base rules first, as `compose_rules` does (`drawset.py:1245-1259`); labels on an added edge or detail view say "an edge view prints no face labels; labels apply to sections" ("a detail view …"), the words `set_view` already used.

**3. Release facts on paper + Words, with one proof re-pin (S + M).**
- *Release facts:* Checked/Approved from `released_by`/`released_at`; DRAFT/SUPERSEDED watermark; QR/short URL + PDF hash; article no.; mirror hand and twin; the issue's "why" from the Ask REQUEST line next to provenance; "STEP is the CNC master, PDF the contract". (CAD Rev and STEP hash are already printed, `worker.py:549`.)
- *Words + Legend:* a term table on the Base (`depth → d` or `↧`, "through", "c/c", `n/N`), an automatic legend listing only what is used. ~~A language + decimal separator chosen by the recipient (supplier) at issue time~~: **declined 2026-11-30 (Q2 "No Polish.")**, English only.
- *Unlocks:* "use the ISO depth symbol" on the Drawing Templates Base page. (~~Polish drawings to Postęp~~: declined, Q2.)
- *Risks:* verify reads callout text and `_printed_tol` (`drawset.py:451-465`), so the parser must read through the same table; the dimension-list hash must stay word-independent. New release text must stay out of the regions verify reads. Do both together so proofs are re-pinned once.
- *Words + Legend: live since v486* (DRAWING_TEMPLATES §5.6 "Words and legend"): a Base term table of four words (`depth`, `groove`, `interrupted`, `see_sheet`; a word never grows, holds no digit or tolerance character and is no word the drawings already print), set with `set_house_style words.<id>`, and the automatic legend. With no word renamed nothing moves. *Since step 3:* `through`, `c/c` and the count sign are built (below); language and decimal separator per recipient are declined (Q2).
- **Built and deployed 2026-11-30** (portal 3a64bf8, v492; engine bd15e9b). Owner decisions in force: Q2 "No Polish." (English only), Q5 "ONE approval. Dot." (one release action, one person, printed once as Approved). As built:
  - *The design: stamp, never re-render.* The engine draws a sheet once, while its issue is Draft. A new engine tool, `drawstamp.py`, writes the release facts onto a **copy** of that PDF. At render (issue and iterate) the worker stamps DRAFT and the static facts onto the stored file; the clean PDF stays under the job's `renders/<job>/` folder as `artifacts.pdf`, the stamped copy is `artifacts.pdf_draft`. At release a short job of mode `release` on the existing queue stamps the clean PDF with the facts frozen at render plus `Approved <name>, <date>` and no watermark, and stamps SUPERSEDED onto a copy of the issue it replaces. *Why:* a re-render at release could draw a different sheet from the one reviewed (a Base or type change in between); the stamp keeps the reviewed geometry byte for byte and only adds words.
  - *The sheet: title-block form 2* (engine, every render): `Checked by` → `Article no.`, `Approved by` → `Approved`, a `Hand` cell, and the line "STEP is the CNC master, PDF the contract". The sidecar carries `title_block_form: 2`; the worker stamps only form 2. This is the one proof re-pin: every PNG pin moved once (the list is in the engine patch's `proofs/README.md`).
  - *What the stamp prints* (STEP3 contract §3): DRAFT (render) or SUPERSEDED (copy) watermark; the article no. (the part number); the hand line ("Left", "Right, mirror RR-D-13"); `Why: <request> (+n earlier)` on at most two lines (a word wider than a line is broken; a longer why is cut with "…", never refused); `dl` + 8 hex; a QR; at release `Approved <name>, <date>`. A missing fact prints nothing. The facts are frozen at render; the release preview warns `stamp_facts_changed` when the article, hand or twin moved since (information, never a block).
  - *The hash, honestly:* the printed `dl` is the first 8 hex of `dimension_list_sha256`, the sha256 of the drawset sidecar's dimension rows (sheet, feature, kind, value, text, tol, view). It proves a paper copy carries the same dimensions, values and tolerances as the issue on record, and the same row texts in their key-word form (`through`, `c/c`, the count sign `x`). It does not prove the House style display words: a sheet that prints `thru`, `cc 32` or `4×` carries the same `dl` as one that prints `through`, `c/c 32` or `4x`; a renamed word shows on paper through the legend and in the provenance's House style line. It does not prove the line work, the layout or the file. A PDF cannot print its own hash and drawset's bytes are not stable, so the file's sha256 is stored (`drawing_revisions.pdf_sha256`) and shown on the check line (8 hex, in full on hover). A word rename never moves `dl`.
  - *The QR and the check line:* `https://engineeringcompliance.netlify.app/?d=<drawing_id>&i=<issue>`; never a session, token or name. index.html and supplier.html keep the pair across sign-in and show one line from `checkDrawingIssue`: `RR-D-12 · Issue F · Released 2026-11-30 · current issue G · dl 1a2b3c4d · PDF 3f9a0c1e`. Rushroom then opens the drawing; a supplier sees its own scope only, and for a draft or superseded issue only its status and the current released issue.
  - *Hand and twin:* `drawings.hand` (left | right) and `twin_drawing_id`, a stored fact set on the drawing detail (Hand · Mirror · Set, `setDrawingHand`, both rows paired). Q6 stays open; the twin reference is printed for today's two-drawing practice.
  - *Release:* an issue whose render stamped its facts releases through the job; the row flips only when it finishes, with `released_at` = the request time and `released_by` = the person who asked. Hand uploads and issues drawn before step 3 flip at once, unstamped, as before. When such a flip replaces an issue whose own file was stamped (it prints Approved and no watermark), a release job with `supersede_only` stamps that issue's SUPERSEDED copy and nothing else; the flip does not wait for it, and while it is open the drawing takes no render or second release. SUPERSEDED goes on any page size; a replaced file the stamp cannot read (encrypted, damaged) does not hold the release: the job finishes, `superseded_error` says why, and that issue is served its released file, as before step 3. Migration `0078_release_facts.sql` (no new table).
  - *Words:* `through`, `c/c` (`cc`) and the count sign (`count`: `x` or `×`, a closed choice with no legend line) join the Base term table: seven ids. The engine keeps the display word apart from the key word in row text, link, verify and run_plan. New proof cases (77 → 83): `left_revF_words`, `type_cc_cases_words`, `base_words_cc_too_long`, `base_words_count_choice`, `base_words_through_reserved`, `base_words_through_cc_same`, and the stamp proof `run_stamp`.
  - *Not built:* stamping a hand upload's own release (Approved, the facts; its SUPERSEDED copy is made when a later release replaces it); re-stamping issues released before step 3; a revision history table; material and band cells (step 5); a printed URL text.

**4. Tolerance kinds `thickness`, `edge_round`, and `pos_t` override (S).**
- *Changes:* add both to `TOLERANCE_KINDS` (core `:35-38`), defaults from part/type data (board standard), Base only as fallback; add `pos_t` to `POS_OVERRIDE_KINDS` (core `:49`).
- *Unlocks:* "board thickness ±0.3", "R1 ±0.3", "measure this edge bore from the outside face".
- *Risk:* low; verify already reads these rows.
- **Built and deployed 2026-11-30** (engine 25dc269, portal 88b6f02, v493). Owner decision in force: Q3 is **answered as "nobody, yet"**, so step 4 ships the kinds with **no default value** anywhere (code, Base, type, `specs/*.yaml`). As built:
  - *The kinds:* `thickness` and `edge_round` follow `counterbore_depth` in `TOLERANCE_KINDS` (core `:35-41`) and take the grammar of every non-general kind (`±0.3`, `+0.2 -0.1`, `+0 -0.3`). `edge_round` carries the tolerance only: the radius is measured from the STEP, so `R1 ±0.3` is refused by the grammar. Words: "Board thickness", "Edge round" (`TOLERANCE_WORDS`); row kinds "board thickness", "edge round" (`ROW_KIND_WORDS`).
  - *Where a value lives, and the order:* drawing patch `tolerances` > type body `tolerances` > Base `tolerances` (the engine's existing merge). Part data has no board field yet (`component_metadata.base_material` is free text, `part_types` has no board), so "part data first" resolves to nothing until step 5. A type body's line is honoured by the engine and shown in the type's words and History, but has no editor (ROADMAP Discovered While Building). The Base Lines editor gains the rows "Board thickness" and "Edge round" with empty boxes: setting one is the owner's act and moves every drawing the Base reaches.
  - *What prints:* the thickness tolerance after the measured thickness in the edge-bore, groove and cup sections (`18 ±0.3`); the edge-round tolerance after each radius in a door's part-sheet note (`R1 ±0.3 on all four edges, both faces`), and on a flat panel's overview as a third header line, only when set and the STEP has rounds. Set nowhere, nothing new prints and every drawing renders byte-identically (oracle `left_revF` `dl d8471e84`). A set tolerance that prints nowhere on a drawing is reported in the render's unmatched list ("no section of this drawing dimensions the board thickness", "the STEP has no edge round"); the rail names it by its words and offers Drop only when the drawing's own patch sets it. Verify checks every thickness and edge-round row's tolerance against the merged spec and its printed text.
  - *`pos_t`:* `override_dimension {at, kind: "pos_t", from: "inside"|"outside"}` on one edge bore. `from` names a face (`FACES`), not a side: the words follow the hand, so the same ask gives the same numbers on Left and Right. Refused in validation: `from` min|max, a face hole (axis Z), a `tol` or `name`. Refused in context on a drawing known not to be composed (`HONESTY_WORDS.pos_t_not_composed`, category `scope`); a stored one there is flagged, never removed. The row form of a `pos_t` / `pos_t_far` row offers From = Inside face | Outside face only on a drawing known to be composed (`honesty.composed === true`); on one not composed, or of unknown composition, it keeps the edge-bore depth tolerance, since without rules the row is measured from the model's zero face and the face words would not be true. The engine applies it on a composed drawing only, through the plan's thickness slot at level `drawing` (a rule-made across c/c gives way; a pair the patch made keeps its c/c).
  - *No migration, no new table, no worker change.* The engine half is one patch (`engine-step4.patch`, built in a scratch copy, not applied); its proof cases take the suite from 83 to 95 cases with no legacy case re-pinned (the engine handover lists them). Cache v493 on app.js, styles.css, viewer.js (moved together, as the shells' guard requires) and drawing-spec-core.mjs.

**5. Material, finish, band, hardware as portal data, printed (M).**
- *Changes:* part/type attributes (board + standard, decor per face, show face, coded band from a band library, directional decor, hardware article per hole class) → title-block cells, band symbols on face sheets, grain arrow, finished-size statement, "Ø35 for <article>".
- *Unlocks:* prompts against the library only ("band the front edge with EB-12"), never free text. The drawing becomes a complete make-and-accept contract.
- *Risk:* a new table needs `organization_id` and a `TENANT_TABLES` entry; data entry for 51 parts.

**6. Closed note library (M) — after step 5.**
- *Changes:* notes picked by id on the Drawing Templates Base page, optionally per type: finished sizes incl. band, no breakout on show face, drill from inside face, ISO 13715 edges, warp ≤ x mm/m and diagonal difference ≤ y as a numeric requirement verify can read. Note ids reference face data, not words.
- *Unlocks:* "add the deburr note" on the Base page; a home for flatness and squareness before real GD&T.
- *Why after 5:* "drill from inside face" prints nothing verifiable without show-face data.

**7. Fail overlaps on Release (S–M).**
- *Unlocks:* the safety net steps 8 and 10 need, since both place new text.
- *Risk:* pinned legacy sheets need re-pinning or an explicit exemption. *(As built: neither. The finding is a new summary key, so no pin moves; the legacy sheets that print over themselves are refused at Release, and no exemption exists.)*
- **Built 2026-11-30 (not deployed).** The rule: an engine-drawn issue whose sheets print one text over another cannot be released. A Draft is never refused: it renders and shows the overlaps so they can be fixed first. No override button, no exemption list. As built (STEP7 contract D1-D8):
  - *D1, the engine reports.* Every successful render (exit 0 or 3) carries `text_overlaps` `[{sheet, a, b}]` (at most 200; `b` was drawn over `a`) and `text_overlaps_n` (all pairs found). Not under `layout` (which `viewContext` reads as "composed") and not under `overlaps` (the rule overlaps). Absent on a named failure (exit 4) and on every render made before step 7. No PDF, PNG, `dl`, sidecar or pinned field moves; the oracle `left_revF` stays `dl d8471e84`.
  - *D2, one test, tightened once with proof.* A pair counts when the two texts' **ink boxes** overlap by 0.3 mm on both axes. The ink box is the recorder's box less its 1 mm end padding on `dimh`, `leader` (x) and `dimv` (y); `text` and `datum` keep their box. `layout.overlaps` on a composed render comes from the same function. The census: this drops exactly one hit, a false positive (the `right` sheet 2 corner `'37 ±0.2'` / `'13.5 ±0.2'`, whose whole overlap is end padding), and adds none.
  - *D3, the gate sits in the portal, three times.* At the request (`setDrawingRevisionStatus` released, before the release plan, the open-job check, the job insert and the flip; `previewRelease`, whose verdict shows the same words in place of the Release button) and at the release job's claim (`pollDrawingRenderJob`, after `supersede_only` and before any URL is signed; a refusal fails the job with the words and the row stays a draft). And at the release job's finish (`finishDrawingRender` mode release, after `releaseFinishGuard` and before the flip): a job claimed before the gate was deployed is still checked, so a render with unknown overlaps is not released; a refusal fails the job, the stamped files under `renders/<job>/` stay unused and the row stays a draft. The worker's release mode does not change. A request reads the revision's pins and refuses as "cannot be read" when that read fails (never a hand upload by default). An issue render's pins are written by the same insert that makes the new issue current (`insertDrawingRevision` `pins`), so no Release can find a rendered issue unpinned.
  - *D4, the key.* Only `drawing_revisions.render_job_id`; never `currentIssueRenderJob`, whose letter fallback can name another job.
  - *D5, unknown refuses.* A render with no `text_overlaps` (drawn before step 7) is read from the `layout.overlaps` list it already stored when it ran the layout guard (composed, or a non-default House style): the same pairs from the same recorded texts, measured on the padded boxes, so it can only name more pairs, never fewer (owner decision 2026-11-30, Q12; `textOverlapLines`, a count there clears only at 0). One with neither (a legacy layout, form-1 renders from before step 3 that used to flip) is refused: "Issue F was drawn before overlap checks; render it again before release". A render row that cannot be read (missing, another job, not done, no result): "Issue F's render cannot be read; render it again before release".
  - *D6, hand uploads are never blocked.* A revision with `render_job_id`, `dimension_list_sha256`, `geometry_sha256` and `spec_version_id` all null is a hand upload (it passes no pins to `insertDrawingRevision`): not checked, it flips as before. A rendered issue whose job row was deleted (render_job_id SET NULL, pins kept): "Issue F's render record is gone; render it again before release".
  - *D7, no migration.* The portal keeps the list on `drawing_render_jobs.result` (jsonb), bounded by `boundTextOverlaps` (`render-job-core.mjs`): deduped on the exact (sheet, a, b), at most 40 entries, `a`/`b` at most 300 characters, `text_overlaps_n` the engine's count. Absent from the worker's result → absent on the job (never `[]`, which means "checked, none"). No new table.
  - *D8, the worker.* `RULE_SUMMARY_KEYS` gains `text_overlaps`, `text_overlaps_n` (`worker.py:185`): copied into the finish result of issue, iterate and sandbox renders, and onto both preview sides (null when absent).
  - *The words* (`drawing-spec-core.mjs` `OVERLAP_WORDS`, one source for the server and the page): `sheet 3: '35 ±0.2' prints over 'c/c 96'`. The refusal names the first three, joined with "; ", then `(+n more)` for every one not named (the deduped rest and the engine's own overflow beyond its list). `layoutGate` (`release-stamp-core.mjs`) decides, in order: hand upload skip · gone · unreadable · unchecked · ok · overlaps.
  - *Where it shows.* The drawing rail, after Unmatched overrides: **Overlaps (n)** in the rail's amber heading with one line per overlap (or the one "render it again" line), only on a current draft that Release would refuse (`getDrawingSpec.release_layout`, `{ state, refusal, lines, more }`; state `ok | overlaps | unchecked | unreadable | gone`, null for a hand upload or a non-draft). The iterate compare strip lists the candidate's overlaps beside its unmatched lines, so a fix is seen before Keep. The release modal shows the refusal where the Release button stands (no code change there). No buttons; nothing is confirmed by `confirm()`.
  - *Census* (confirmed from the real summaries: the patched engine's own `text_overlaps` on every render of the full suite, script `census7c.py`; on all 81 renders it equals the ink test run over the same render's entity sidecar, and on composed renders `layout.overlaps` equals it. First taken over the stored sidecars at engine 25dc269 with `census7.py` / `census7b.py`): of the 75 legacy cases that render, 42 print 55 pairs and 33 are clean; the padded test would have found 56.

    | Words | Cases |
    |---|---|
    | sheet 3: '34 ±0.2' prints over 'c/c 96' | `left_revB` and 17 kin (`pair_448` ×4, `pair_999`, `pos_t_not_composed`, `side_pair_8` ×7, `side_pair_9`), `synthetic2_pair_7`, `synthetic2_pairs_32_5`, `synthetic2_spec_rule` |
    | sheet 3: '35 ±0.2' prints over 'c/c 96' | `left_revF` (oracle), `left_revF_edge_round_tol`, `left_revF_thickness_tol`, `right`, `shared` |
    | sheet 3: '35 ±0.2' prints over 'cc 96' | `left_revF_words` |
    | sheet 2: '34 ±0.2' prints over 'c/c 96' | `template_left_revB`, `_side_pair_8`, `_side_pair_9`, `template_left_edge_scale_5`, `template_left_sheet1_landscape_20`, `template_left_sheet1_scale_20`, `base_datums_x_max_template_left_revB` |
    | sheet 2: '35 ±0.2' prints over 'c/c 96' | `template_left_revF`, `_pair_480`, `_pair_999` |
    | the CTQ row drawn twice (over itself, sheets 2 and 3) + c/c | `left_revB_ctq_row_twice` |
    | sheet 2: two 'Ø5 depth 14' leaders over 'Ø5 depth 10' and 'Ø2 depth 8', + sheet 3 c/c | the five `synthetic_side_*` cases |
    | sheet 3: 'Ø15 depth 12 +0.3 -0' prints over 'Ø5 depth 14 +0.3 -0' (and its mirror) | `type_seed_left_revB_pos_t_outside`, `type_seed_mirror_right_revB_pos_t_outside` (composed, new since step 4) |
    | clean | every other composed `type_*` case, every `base_style_*` and `base_words_*` case, every `doors_m*` case |

    These are proof fixtures, not register drawings; no release proof reaches the portal gate, so none needs an exemption and none gets one.
  - *False positives (checked).* A text against its own leader, extension or dimension line is never flagged (lines are not recorded). Stacked notes at house pitch leave 0.9-1.1 mm. No recorded text holds a newline. The one false-positive class found, end padding, is removed by D2 with proof (`right_overlaps`). Left as they are: `text_len` is an estimate; a text callout keeps its padding (a callout and a CTQ label look the same to the recorder); a datum box includes its triangle. No census hit comes from these.
  - *Not checked:* plain `ax.text` (captions, the title line, edge-band labels, the groove note), lines, door_dwg internals (a door sheet records 1-17 texts) and the release stamp's own text. "No overlaps" means none among recorded texts.
  - *Proof:* the engine patch `engine-step7.patch` (six new cases, 95 → 101, none of the legacy pins moved; its handover lists them and the mutants); portal `tests/release-layout-gate.test.mjs` (the gate's order and words, the bound, the four sites against the in-memory database, and the static order); worker `test_worker_sandbox.py` (an issue result carries the keys when the engine sent them, and lacks them when it did not). Cache v496.
  - *Owner decisions 2026-11-30* (§6 Q10-Q12): legacy layouts stay refused (draw under the type); the step-4 `pos_t` outside-face overprint stays refused until the engine places that leader clear; a composed draft from before step 7 is released on its stored `layout.overlaps`, only one with no stored list must be rendered again.
  - *Deploy order is load-bearing.* The engine patch and the new `worker.py` must be live on the Mac before the portal: a portal without them sees no `text_overlaps` on any new render and refuses every engine-drawn release with "render it again".

**8. Per-hole position tolerance and layout hints at drawing level (M).**
- *Changes:* `ptol` per row in `face_sheet`, verify per row; row hints `side`, `column`; relocation ("on sheet N instead") and a reference flag in place of suppression.
- *Unlocks:* "tighten the hinge-cup position to ±0.2", "put the c/c on the other side", "show this on sheet 2": the three AutoCAD habits owners miss most, without coordinates.

**9. Rules from the Ask — DRAWING_TEMPLATES phase 7 (M–L).**
- *Unlocks:* type-level tolerances and hole names per hole group, proposed by the AI and previewed by match set (census) across all parts of the type.
- *Risk:* a rule reaches many parts; the census and guard are the protection. Point to the phase 7 design; do not re-specify it.

**10. Inspection layer (M).**
- *Changes:* numbered balloons and a characteristic list from the sidecar (with a 100 % / first-off column as data); CTQ on a single dimension; revision deltas and an issue note from the sidecar diff.
- *Unlocks:* "mark the cam-bore depth as CTQ", "show what changed since Rev A"; a first-article report for Postęp keyed to "#n".

**11. New views (L).**
- *Changes:* front/rear edge views, sections with y/z normals, panel `cup_section`, groove-section cut position, detail views on panels, optional iso; then selector-addressed views at type level.
- *Unlocks:* "always a section through the Ø35 cup" across all 51 parts (needs step 9 too); "show that edge", "enlarge this".

**12. Feature classes: countersink/cone, slot, thread/insert, fit codes (M).**
- *Unlocks:* countersunk fixings no longer fail the render (`drawset.py:516-517`); "Ø8 H9".
- *Note:* move this ahead of step 8 the day a countersink appears in Postęp's CAD.

**13. Dimensioning method switch (L) — only after asking Postęp.** Base `method: baseline | ordinate`; optional hole-table inspection sheet from the sidecar.

**14. GD&T frames, A2, DXF, sheet-set cover (L, on supplier demand).**

---

## 6. Open questions for the owner

1. **Postęp's inspectors:** do they want ordinate dimensions, a hole table, or numbered balloons? This decides steps 10 and 13, the largest pieces of work.
2. **Language:** does Postęp want Polish words on the drawing, and comma decimals? If yes, step 3 carries real value now; if no, Words can wait. **Decided 2026-11-30: "No Polish." English only; language and decimal separator per recipient are declined, not pending.**
3. **Board tolerance:** what are the agreed thickness tolerances per board (18/25 mm, MDF/chipboard), and who owns that table — the portal or the supplier's spec? **Answered 2026-11-30: "Nobody, yet. We have not the CAD in such granularity yet."** No owner and no values until the CAD carries board-level data; step 4's kinds stay without a default, and step 5's board data waits on the same CAD.
4. **Panel acceptance:** what warp (mm/m) and diagonal difference do you accept on the 2269 mm sides? A number is needed before the requirement line can be printed and verified.
5. **Approval:** should Checked and Approved be two people (four-eyes) or one release action printed twice? The revision row today has one `released_by`. **Decided 2026-11-30: "ONE approval. Dot." One release action, one person, printed once as Approved (name and date from the revision); no Checked field, no four-eyes.**
6. **Handed parts:** keep Left and Right as two drawings with a printed twin reference, or move to one drawing for both hands? *Still open;* a twin reference is printed for today's two-drawing practice (step 3).
7. **House style release:** is it acceptable to hold its release until phase 8 can show which released drawings are behind, or should it ship to drafts only first?
8. **Countersinks:** are countersunk screws planned for the back panel or LED profiles? If yes, step 12 jumps the queue, because today such a part fails to render.
9. **Note library:** who may add a note to the library — you only, or anyone with Base access? It is a controlled vocabulary and needs an owner.
10. **Legacy layouts at Release (step 7).** Every legacy (no type) Left, Right or Shared render prints the CTQ row over `c/c 96` on its section sheet (the oracle Side Panel Left Rev F is one), so such a drawing is refused at Release and no control fixes it (moving a text is `needs_code`, `drawing-spec.ts:121`). Remedy: draw it under its type (the composed layouts are clean in the census, except a Side Panel with `pos_t` measured from the outside face: Q11), or a later engine fix that re-pins the legacy PNGs (forbidden in step 7; your call). Not checked against production rows: is any register drawing (Side Panel Left/Right Rev B, the 51 Postęp parts) still drawn without its type's rules? **Decided 2026-11-30: strict.** A drawing on the legacy layout is released only once drawn under its type; no exemption, no legacy re-pin.
11. **`pos_t` from the outside face (step 4) overprints (step 7).** On a composed Side Panel it places the H52 leader onto H16's, so such a draft is refused at Release. Remedy today: drop that override. Fix the leader placement in the engine next (ROADMAP Discovered While Building)? **Decided 2026-11-30: strict;** the engine fix of that leader's placement comes before step 8.
12. **Drafts drawn before step 7.** **Decided 2026-11-30: the softer rule.** A pre-step-7 render that stored `layout.overlaps` (composed, or a non-default House style) is judged on that list (padded, so stricter, never laxer); only one with no stored list must be rendered again, which takes the next letter.
