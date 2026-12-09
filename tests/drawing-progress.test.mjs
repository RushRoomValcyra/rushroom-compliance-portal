// The drawings engine's progress contract (docs/DRAWINGS_TAB_UX.md §13.11):
// every click that starts background work shows the upload zone's bar — a
// render job driven by its real stages from the queue on, a short action
// trickling toward 90 and landing on 100 / red. And the pair rules drawset
// reports as unmatched (unmatched_rules or kind "pair") drop with remove_pair.
// Static guards only: no credentials, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const app = read("assets/app.js");
const css = read("assets/styles.css");
const body = (name) => {
  const i = app.indexOf(`function ${name}(`);
  assert.ok(i >= 0, `${name} missing`);
  return app.slice(i, app.indexOf("\n  }\n", i));
};

test("one bar component, the upload zone's look, accessible, cleaned up", () => {
  const p = body("drProgress");
  assert.match(p, /class: "up-progress-bar"/);
  assert.match(p, /class: "up-progress-pct"/);
  assert.match(p, /`up-progress-row dr-progress/, "the upload zone's row, not a new look");
  assert.match(p, /role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": "0"/);
  assert.match(p, /track\.setAttribute\("aria-valuenow"/, "aria-valuenow follows the bar");
  assert.match(p, /"aria-busy": "true"/);
  assert.match(p, /1 - 0\.8 \* Math\.exp\(-t \/ tau\) - 0\.2 \* Math\.exp\(-t \/ \(12 \* tau\)\)/, "a stage creeps toward its cap with a slow tail");
  assert.match(css, /\.dr-progress\[aria-busy="true"\] \.up-progress-bar::after \{[^}]*animation: dr-progress-sheen/, "a running bar visibly lives even near its band's cap");
  assert.match(p, /if \(root\.isConnected\) seen = true;\n\s*else if \(seen \|\| Date\.now\(\) - born > 15000\)/, "the loop ends once the bar left the document");
  assert.match(p, /fail: \(w\) => \{ phase = "fail"; halt\(\);/, "a failure stops the loop: never spinning after an error");
  assert.match(css, /\.dr-progress\.is-error \.up-progress-bar \{ background: var\(--red\); \}/);
  assert.match(css, /\.dr-progress\.is-inline \{/);
});

test("drBusy: disabled at once, one run at a time, 100 on success, red on false or a throw", () => {
  const b = body("drBusy");
  assert.match(b, /if \(btn && btn\.__drBusy\) return false;/);
  assert.match(b, /btn\.__drBusy = true; btn\.__drBar = p; btn\.disabled = true;/);
  assert.match(b, /p\.run\(opts\.ms\)/);
  assert.match(b, /catch \(ex\) \{ p\.fail\(\); p\.remove\(1800\); throw ex; \}/);
  assert.match(b, /if \(out === false\) \{ p\.fail\(\); p\.remove\(1800\); \}\n\s*else \{ p\.done\(\); p\.remove\(900\); \}/);
});

test("render jobs: the bar follows the stages from the queue on, mirrored under the Patch head", () => {
  const s = body("drJobStage");
  assert.match(s, /word: "Queued"/, "a job no worker has claimed still shows a moving bar");
  assert.match(s, /if \(j\.status === "done"\) return \{ phase: "done", at: 100 \}/);
  assert.match(s, /phase: "fail"/);
  // Step 3: the stamp stage between verify and upload (a release job: download, stamp, upload).
  for (const k of ["claim", "download", "render", "verify", "stamp", "upload", "register"]) {
    assert.match(app, new RegExp(`DR_STAGE_WEIGHT = \\{[^}]*${k}:`), k);
    assert.match(app, new RegExp(`DR_STAGE_TAU = \\{[^}]*${k}:`), k);
  }
  assert.match(app, /const DR_STEP_LABELS = \{ claim: "Claim", download: "Download", render: "Render", verify: "Verify", stamp: "Stamp", upload: "Upload", register: "Register" \};/);
  const panel = body("drawingRenderJobPanel");
  assert.match(panel, /\[bar\.el, stepsEl, resultEl, errEl\]/, "the bar sits above the checklist");
  assert.match(panel, /for \(const b of bars\) drShowJobStage\(b, j, fresh\)/);
  assert.match(panel, /if \(\[401, 403, 404\]\.includes\(ex\.status\)\) \{ for \(const b of bars\) b\.fail\(\); return; \}/, "a poll that gives up turns the bar red");
  assert.match(panel, /await new Promise\(\(r\) => setTimeout\(r, 700\)\);/, "the bar lands before the repaint");
  assert.match(app, /if \(layer && drLive\(job\) && job\.mode === "iterate"\) layer\.showJobBar\(panel\.addBar\(\)\)/);
  assert.match(app, /patchJobSlot,\n\s*lines\.length/);
  // The click itself: New issue (the modal's Render) and Re-render / Render.
  assert.match(app, /await drBusy\(renderBtn, async \(\) => \{\n\s*const body = \{ component_id: preset\.component_id/);
  assert.match(app, /const job = await drBusy\(btn, async \(\) => \{\n\s*const j = drUnwrapJob\(await API\.post\(token, "requestDrawingRender"/);
  assert.match(app, /loadBar\.done\(\); loadBar\.remove\(600\);/, "the spec catalogue load shows a bar where Render waits");
});

test("short actions: every one carries the bar at its control", () => {
  // Every postOps call from a control goes through drBusy.
  const calls = app.split("\n").filter((l) => l.includes("postOps(") && !l.includes("async function postOps"));
  assert.ok(calls.length >= 6, `expected the six postOps callers (two forms, the card, Drop, ×, Revert), got ${calls.length}`);
  for (const l of calls) assert.match(l, /drBusy\([a-zA-Z]+, \(\) => postOps\(/, l.trim());
  // Send: the AI call (10–40 s) — a full-width bar under Ask, Enter cannot send twice.
  assert.match(app, /if \(!prompt \|\| sendBtn\.__drBusy\) return;/);
  assert.match(app, /\{ slot: sendBar, ms: 12000, label: "Asking" \}/);
  assert.match(app, /sendBtn,\n\s*\]\),\n\s*sendBar,/);
  // Promote, Discard (the turn), Rebase, Keep / Discard (the candidate), Release, Delete.
  assert.match(app, /await drBusy\(apply, async \(\) => \{\n\s*try \{\n\s*const r = await API\.post\(token, "promoteDrawingSpecOps", \{ drawing_id: drawing\.id, ops: chosen, parent_seq: parentSeq\(\), turn_id: res\.turn_id, after_turn_id: res\.turn_id, request: line, note: line, prompt: line, selection, proposal: pr \}\)/);
  assert.match(app, /await drBusy\(discard, async \(\) => \{\n\s*try \{ if \(res\.turn_id\) await API\.post\(token, "discardDrawingSpecTurn", \{ drawing_id: drawing\.id, turn_id: res\.turn_id, after_turn_id: res\.turn_id \}\)/);
  // A Send whose answer the page lost waits for the turn under the same bar (ASK_THREAD §3.8).
  assert.match(app, /drBusy\(sendBtn, \(\) => recoverTurn\(last\.id\), \{ slot: sendBar, ms: 12000, label: "Asking" \}\)/);
  assert.match(app, /await drBusy\(b, async \(\) => \{\n\s*try \{\n\s*await API\.post\(token, "rebaseDrawingSpec"/);
  assert.match(app, /await drBusy\(btn, async \(\) => \{\n\s*try \{\n\s*await API\.post\(token, action, \{ job_id: job\.id \}\);/);
  assert.match(app, /onclick: \(e\) => finish\("acceptDrawingIteration", buttons, e\.currentTarget\)/);
  assert.match(app, /onclick: \(e\) => finish\("discardDrawingIteration", buttons, e\.currentTarget\)/);
  assert.match(app, /await drBusy\(releaseBtn, async \(\) => \{/);
  assert.match(app, /await drBusy\(deleteBtn, async \(\) => \{/);
  // Loading panes: the surface and the candidate.
  assert.match(app, /setChildren\(host, drLoading\("Loading drawing…"\)\)/);
  // The file pane (an issue in the history, Plain PDF / Sheets), the release
  // and delete previews, Adopt's part list: a bar, never bare "Loading…" text.
  assert.match(app, /setChildren\(fileTarget, drLoading\(`Loading Issue \$\{rev\.revision\}…`\)\)/);
  assert.match(app, /current \? drLoading\("Loading the drawing…"\)/);
  assert.equal((app.match(/const body = el\("div", \{ style: "min-width:min\(640px,88vw\)" \}, drLoading\("Loading…"\)\)/g) || []).length, 2, "release + delete previews");
  assert.match(app, /const box = el\("div", \{\}, drLoading\("Loading parts…"\)\)/);
  assert.doesNotMatch(app, /class: "loading" \}, `Loading Issue/);
  // New drawing Save and Adopt.
  assert.match(app, /await drBusy\(btn, async \(\) => \{ try \{\n\s*const res = await API\.post\(token, "createDrawingWithRevision"/);
  assert.match(app, /const ok = await drBusy\(btn, async \(\) => \{\n\s*try \{ res = await API\.post\(token, "adoptDrawing"/);
  assert.match(app, /drLoading\("Loading the candidate…"\)/);
  // + New issue (upload) moved onto the shared bar.
  assert.match(app, /prog = drProgress\(\{ label: "Upload revision" \}\)/);
});

test("unmatched pair rules: both report shapes read, Drop posts remove_pair, shown in rail, strip and release modal", () => {
  const u = body("drUnmatched");
  assert.match(u, /u\.rule === "pair" \|\| u\.kind === "pair"/, "folded into unmatched_overrides with kind pair");
  assert.match(u, /r\.unmatched_rules/, "or reported apart as unmatched_rules");
  assert.match(app, /\{ op: "remove_pair", D: Number\(u\.D\), cc: Number\(u\.cc\), reason: "" \}/);
  assert.match(app, /editable && drUnmatchedDropOps\(u, headPatch\(\)\) && \(!u\.pair \|\| drPatchHasPair\(headPatch\(\), u\)\)/, "no Drop on a template pair the core would refuse");
  assert.match(app, /const list = drUnmatched\(spec\?\.issue_job\?\.result\);/, "the rail: the issue's job");
  assert.match(app, /const unmatched = drUnmatched\(result\);/, "the strip: the candidate's job");
  assert.match(app, /unmatched\.map\(\(u\) => unmatchedLine\(u, stripErr\)\)/, "the strip's lines carry Drop");
  assert.match(app, /drUnmatched\(\{ unmatched_overrides: p\.unmatched_overrides, unmatched_rules: p\.unmatched_rules \}\)/, "the release modal");
  const api = read("supabase/functions/portal-api/index.ts");
  assert.match(api, /if \(Array\.isArray\(unmatchedRules\)\) specFacts\.unmatched_rules = unmatchedRules;/);
});

test("the dialogue prompt: add_pair covers a face column and an edge; 'make this a c/c' maps to add_pair", () => {
  const src = read("supabase/functions/portal-ai/handlers/drawing-spec.ts");
  assert.match(src, /holes of class D in one column on a face, AND holes of class D along one edge/);
  assert.match(src, /"make this a c\/c"\. → add_pair \{D: 12, cc: 448\}/);
});

test("cache v549 on both shells (api.js 434); the spec core 542, the rules core 508; CLAUDE.md at 549", () => {
  for (const f of ["index.html", "supplier.html"]) {
    const html = read(f);
    // 493: Drawing Controls step 4 (thickness, edge_round, pos_t): app.js changed; styles and viewer move with it (drawing-sheet's guard).
    // 494: the full storefront key check (BOM Mapping Check modal): app.js changed; styles and viewer move with it.
    // 495: "Create anyway" past a name collision runs the whole create path (Create BOM component).
    // 496: Drawing Controls step 7 (overlaps refused at Release): app.js changed; styles and viewer move with it.
    // 497: Drawing Controls step 8 (a hole's position tolerance, a c/c's tolerance and side): app.js changed; styles and viewer move with it.
    // 499: Drawing Controls step 9 (DT phase 7): the sandbox's Ask row and Suggest types; app.js and styles changed, viewer moves with them (498 was the ?part= deep link).
    // 500: Drawing Controls step 11a (groundwork for new views): the pending lines list view and sheet differences; app.js changed, styles and viewer move with it.
    // 501: Replace everywhere (Gateway migration 0080): app.js changed, styles and viewer move with it.
    // 502: Replace everywhere also in the part panel header.
    // 503: the end-to-end impact panel (docs/BOM_IMPACT.md).
    // 504: BOM check, rename cascade and key findings (docs/BOM_CONSISTENCY.md).
    // 505: the 3D cover (COVER3D C1-C2): the Base's House style row gets the "3D cover" select and the render panel counts
    //      numbered sheets; app.js changed, styles and viewer move with it.
    // 506: the 3D cover's face per part type (FACE F7): a type sandbox gets the "3D cover face" select, the saved type its row;
    //      app.js changed, styles and viewer move with it.
    // 507: storefront-only keys (Gateway migration 0082): the BOM Mapping Check marks a key and lists the marked ones;
    //      app.js changed, styles and viewer move with it.
    // 508: a part type's recipe: a type sandbox gets the "Recipe" select, the saved type its row; app.js changed,
    //      styles and viewer move with it.
    // 509: replace guardrails (docs/BOM_CONSISTENCY.md §4-§7): app.js changed, styles and viewer move with it.
    // 510: the third recipe, back_panel_fixed ("Fixed back panel"): app.js's comment changed, styles and viewer move with it.
    // 511: impact on every BOM and key edit, BOM check §8-§9 (Gateway migration 0084): app.js changed, styles and viewer move with it.
    // 512: Proposed actions for unmapped keys in the BOM Mapping Check: app.js changed, styles and viewer move with it.
    // 513: the fourth and fifth recipes, loose_shelf_top_panel ("Loose shelf / top panel") and fixed_led_shelf ("Fixed / LED shelf"): app.js's comment changed, styles and viewer move with it.
    // 514: new colours wait for the colour variant model (phase 0) in Proposed actions: app.js changed, styles and viewer move with it.
    // 515: the sixth recipe, bottom_panel ("Bottom panel"): app.js's comment changed, styles and viewer move with it.
    // 516: colour variants phase 2 (Gateway migration 0086): base mappings count as mapped, the BOM check's "No article in this
    //      colour", families in the BOM tree; app.js changed, styles and viewer move with it. variant-core.mjs ?v=516 is new.
    // 517: the Variants page, phase A (read only; Product BOM → Variants), and the part's read-only Variants card.
    // 518: the Variants page, phase B (values, part attributes, families, All colours; previewVariantChange / saveVariantChange).
    // 519: the Variants page, phase C (family links in the BOM editor, Make variants; 0087).
    // 520: the seventh recipe, drawer_front ("Drawer front"): app.js's comment changed, styles and viewer move with it.
    // 521: the old PROP-035 Variant groups card and its five free-text actions removed: app.js changed, styles and viewer move with it.
    // 522: the part and assembly card simplified (seven tabs, one Save): app.js changed, styles and viewer move with it.
    // 523: the eighth and ninth recipes, universal_plinth ("Universal plinth") and edge_drilled_shelf ("Edge-drilled shelf"): app.js's comment changed, styles and viewer move with it.
    // 524: the card opens with one getComponentSummary call: app.js changed, styles and viewer move with it.
    // 525: "family" renamed "variant group" on the Variants page, the part card and the BOM editor: app.js changed, styles and viewer move with it.
    // 526: product families, the family grid and the gaps list on BOM → Variants (0088).
    // 528: Retire on the family grid and Make variants with ticked combinations (0090): app.js changed, styles and viewer move with it.
    // 529: the tenth recipe, door ("Door"): app.js's comment changed, styles and viewer move with it.
    // 530: the Variants pages redesigned (breadcrumb, four numbers, plain-status grid): app.js and styles changed, viewer moves with them.
    // 531: the family grid fills the card, columns left-aligned and even (Matte): app.js and styles changed, viewer moves with them.
    // 534: the Choices column gone from the families list: app.js and styles changed, viewer moves with them.
    // 535: the family page lists what to fix (family-actions-core.mjs ?v=535): app.js and styles changed.
    // 536: the eleventh recipe, side_panel ("Side panel"): app.js's comment changed, styles and viewer move with it.
    // 537: names built from fields (Gateway migration 0093, naming-core.mjs ?v=537): app.js changed, styles and viewer move with it.
    // 538: a variant group row says where each attribute comes from (the door type follows the handle): app.js changed.
    // 539: the twelfth recipe, side_panel_shared ("Shared side panel"): app.js's comment changed, styles and viewer move with it.
    // 540: assembly names step 2 (Gateway migration 0095, naming-core.mjs ?v=540): the shells move with the name builder.
    // 541: released names locked (Gateway migration 0097, naming-core.mjs ?v=541): Copy and change on the Name fields.
    // 542: the Storefront geometry tab (Gateway migration 0098, storefront-geometry.js ?v=542): app.js changed, styles and viewer move with it.
    // 543: stocked variants follow their generic (Gateway migration 0099, bom-impact-core.mjs ?v=543): the tree row menu, drift in the BOM check.
    // 544: the thirteenth recipe, drawer_installation_panel ("Drawer installation panel", drawing-spec-core.mjs ?v=542): app.js's comment changed, styles and viewer move with it.
    // 545: the BOM test agent tab under Product BOM (bom-test-agent.js, migration 0100): app.js changed, styles and viewer move with it.
    // 546: the Fix agent section on that tab (migration 0101); every asset tag moves together.
    // 548: the Review agent section on that tab (migration 0102).
    // 549: a type sandbox's Edge band row (set_edge_band, one box per edge): app.js changed, styles and viewer move with it.
    for (const a of ["app.js", "styles.css", "viewer.js"]) assert.equal((html.match(new RegExp(`assets/${a}\\?v=(\\d+)`)) || [])[1], "549", `${f}: ${a}`);
    // 434: Drawing Controls step 9 (DT phase 7): proposeDrawingRule and suggestPartTypes routed to portal-ai.
    assert.equal((html.match(/assets\/api\.js\?v=(\d+)/) || [])[1], "434", `${f}: api.js`);
  }
  // 492: release facts on paper (Drawing Controls step 3): the check line, the Hand row, the count select; supplier.js reads the check line.
  assert.equal((read("supplier.html").match(/assets\/supplier\.js\?v=(\d+)/) || [])[1], "492", "supplier.html: supplier.js");
  // Both cores moved with phase 8 (487, kept in step at 488): ownSettingsCount, ruleBehindRow, stripForType; as with the House style (485, 486).
  // 490: the honesty pass (VIEW_KIND_ARGS, viewContext, contextRefusal, inertInPatch); the rules core kept in step.
  // 493: step 4's kinds and pos_t in the spec core; the rules core is untouched and stays 492.
  // 496: step 7's overlap words (OVERLAP_WORDS, textOverlapLines) in the spec core; the rules core stays 492.
  // 497: step 8's kinds pos and cc and the side in the spec core; the rules core moves too (shadowedBy reads tol_level).
  // 500: step 11a's refusals, facts and inert flags (viewContext facts, renderFacts, VIEW_LETTERS) in the spec core; the rules core stays 498.
  // 505: the 3D cover (HOUSE_COVER_*, effectiveHouseCover, its words) in the spec core; the rules core moves too (set_house_style cover_3d).
  // 506: the type's cover face (TYPE_COVER_FACE_*, typeCoverFace, effectiveCover) in the spec core; the rules core moves too (set_cover_face).
  // 508: a part type's recipe (TYPE_RECIPE_*, typeRecipe) in the spec core; the rules core moves too (set_recipe).
  // 510: the third recipe (TYPE_RECIPE_CHOICES, TYPE_RECIPE_WORDS) in the spec core; the rules core stays 508.
  // 513: the fourth and fifth recipes, loose_shelf_top_panel and fixed_led_shelf, in the spec core; the rules core stays 508.
  // 515: the sixth recipe, bottom_panel, in the spec core; the rules core stays 508.
  // 520: the seventh recipe, drawer_front, in the spec core; the rules core stays 508.
  // 522: the eighth and ninth recipes, universal_plinth and edge_drilled_shelf, in the spec core; the rules core stays 508.
  // 527: the tenth recipe, door, in the spec core; the rules core stays 508.
  // 536: the eleventh recipe, side_panel, and the ctq_position tolerance in the spec core; the rules core stays 508.
  // 539: the twelfth recipe, side_panel_shared, in the spec core; the rules core stays 508.
  // 542: the thirteenth recipe, drawer_installation_panel, in the spec core; the rules core stays 508.
  assert.match(read("index.html"), /drawing-spec-core\.mjs\?v=542/);
  // 498: step 9's probeCounts and probeLine (the Ask card's counts before Add) in the rules core; the spec core stays 497.
  assert.match(read("index.html"), /template-rules-core\.mjs\?v=508/);
  // CLAUDE.md moved to 483 with grooves (by the session, not the build agents; GROOVES D16), 484 with cmd/ctrl selection.
  // CLAUDE.md moved to 480 with the Ask build, 481 with the Request redraft, 482 with the offered line (owner: "Deploy and push", 2026-11-29).
  // House style words (486): CLAUDE.md moved by the session, not the build agents.
  // Phase 8 (487): CLAUDE.md moved by the session, not the build agents. 488: the On words amber on the Drawings tab and in the register.
  // 489: the supplier register (0076).
  // 490: the honesty pass (Drawing Controls step 2).
  // 491: Standard costs (Gateway migration 0077, Order Operations' item 0077): the BOM toolbar's admin button and assets/standard-costs.js.
  // 492: release facts on paper (Drawing Controls step 3).
  // 493: Drawing Controls step 4 (CLAUDE.md moved by the session, not the build agents).
  // 494: the full storefront key check. 495: Create anyway (#24).
  // 496: Drawing Controls step 7 (CLAUDE.md moved by the session, not the build agents).
  // 497: Drawing Controls step 8 (moved by the build agent, as the step-8 contract §3.7 asks).
  // 499: Drawing Controls step 9 (after the ?part= deep link took 498).
  // 500: Drawing Controls step 11a (moved by the build agent, as the step-11a contract §2 item 7 asks).
  // 501: Replace everywhere (Gateway migration 0080).
  // 505: the 3D cover (moved by the build agent, as the COVER3D contract's portal piece 6 asks).
  // 506: the 3D cover's face per part type (moved by the build agent, as the FACE contract F10 asks).
  // 508: a part type's recipe. 509: replace guardrails. 510: the third recipe, back_panel_fixed. 511: impact on every BOM edit (0084).
  // 512: Proposed actions for unmapped keys. 513: the fourth and fifth recipes, loose_shelf_top_panel and fixed_led_shelf.
  // 514: new colours wait for the colour variant model (phase 0). 515: the sixth recipe, bottom_panel. 516: colour variants phase 2 (0086).
  // 517: the Variants page, phase A.
  // 520: the seventh recipe, drawer_front. 522: the part and assembly card simplified. 523: the eighth and ninth recipes, universal_plinth and edge_drilled_shelf. 524: the card opens with one call. 528: Retire a colour. 529: the tenth recipe, door. 530: the Variants pages redesigned. 531: the family grid aligned. 532: OEM numbers count as ready. 533: grid column widths and toolbar. 534: no Choices column. 535: the family page lists what to fix. 536: the eleventh recipe, side_panel. 537: names built from fields. 538: the variant group row says where each attribute comes from. 539: the twelfth recipe, side_panel_shared. 540: assembly names step 2. 541: released names locked. 543: stocked variants follow their generic. 544: the thirteenth recipe, drawer_installation_panel. 549: a type's Edge band row.
  assert.match(read("CLAUDE.md"), /Frontend cache version: \?v=549 \(app\.js, viewer\.js, styles\.css; bom-test-agent\.js \?v=551; api\.js \?v=434; bom-impact-core\.mjs \?v=543; variant-core\.mjs \?v=525; family-actions-core\.mjs \?v=535; drawing-spec-core\.mjs \?v=542, template-rules-core\.mjs \?v=508/);
  // The On words are amber where phase 8 prints them outside a container that already tones .is-warn.
  assert.match(read("assets/styles.css"), /\.dtpl-dw \.is-warn, #drawings-panel td\.is-warn \{ color: var\(--amber\); \}/);
});
