// Drawing Templates phase 5, the frontend (docs/DRAWING_TEMPLATES.md §4.4, §12
// row 5): Render with the working copy, the render line and the sheets above
// the tabs, Try on renders, the Compare tab, Behind and Bring up, and the
// shared split / sheets / diff-head builders both drawing surfaces use.
// Static guards: no credentials, no network, no DOM. The pure rules the page
// reads (renderStateNow, renderVerdictWords, renderRuleNotes, describeDiffHead)
// are unit-tested in template-rules-core.test.mjs and drawing-spec-core.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as RulesCore from "../supabase/functions/_shared/template-rules-core.mjs";
import * as SpecCore from "../supabase/functions/_shared/drawing-spec-core.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const app = read("assets/app.js");
const css = read("assets/styles.css");
const fn = (name, indent = "    ") => {
  const m = new RegExp(`\\n${indent}(?:async )?function ${name}\\(`).exec(app);
  assert.ok(m, `${name} missing`);
  return app.slice(m.index, app.indexOf(`\n${indent}}\n`, m.index));
};
const block = (() => {
  const i = app.indexOf("// ---- Drawing Templates (docs/DRAWING_TEMPLATES.md, phase 1)");
  assert.ok(i > 0, "the Drawing Templates block is missing");
  return app.slice(i, app.indexOf("// Land on the first register", i));
})();

/** The text of every string literal in a piece of source: "…", '…' and the
 *  literal parts of `…` (not what stands inside ${ }). Comments are skipped. */
function literals(src) {
  const out = [];
  const stack = [];           // "tpl" while inside ${ } of a template
  let i = 0, cur = null, q = null;
  const n = src.length;
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (q === null) {
      if (c === "/" && d === "/") { i = src.indexOf("\n", i); if (i < 0) break; continue; }
      if (c === "/" && d === "*") { i = src.indexOf("*/", i) + 2; continue; }
      if (c === '"' || c === "'" || c === "`") { q = c; cur = ""; i++; continue; }
      if (c === "{" && stack.length) stack.push("{");
      if (c === "}" && stack.length) { const top = stack.pop(); if (top === "tpl") { q = "`"; cur = ""; } }
      i++; continue;
    }
    if (c === "\\") { cur += src.slice(i, i + 2); i += 2; continue; }
    if (q === "`" && c === "$" && d === "{") { out.push(cur); cur = null; q = null; stack.push("tpl"); i += 2; continue; }
    if (c === q) { out.push(cur); cur = null; q = null; i++; continue; }
    if (c === "\n" && q !== "`") { cur = null; q = null; i++; continue; }   // a stray quote in a regex: give the line up
    cur += c; i++;
  }
  return out;
}

test("literals(): the scanner reads strings and template text, not code", () => {
  assert.deepEqual(literals('a("x y", r.body_sha256, `n ${r.rule_findings ? "in" : `deep ${k}`} tail`); // "not this"\nb(\'z\')'),
    ["x y", "n ", "in", "deep ", "", " tail", "z"]);
});

test("every phase 5 function of the page exists", () => {
  for (const f of ["dtplCmpStop", "dtplSbRenderLine", "dtplSbCap", "dtplSbVerdict", "dtplSbShow", "dtplSbBars", "dtplSbDropBars", "dtplSbAllOver",
    "dtplSbRequestRender", "dtplSbEnqueue", "dtplSbNextRender", "dtplSbComparePane", "dtplSbCompareLoad", "dtplSbBringUp", "dtplSbBringUpModal"]) fn(f);
  for (const f of ["drSplit", "drMountSheets"]) fn(f, "  ");
  for (const c of ["dtplStamp", "dtplDot", "dtplSbRender", "dtplSbRenderState", "dtplSbAlive", "dtplSbTab", "dtplSbRenderOf"]) assert.ok(block.includes(`const ${c} = `), c);
  assert.match(app, /\n  const drSyncSheets = \(other\) => \(n\) => \{ const o = other\(\); if \(o && Number\(o\.sheet\) !== Number\(n\)\) o\.showSheet\(n\); \};/);
});

test("every RulesCore and SpecCore name the page reads is exported by its core", () => {
  for (const m of block.matchAll(/\bRC\.([A-Za-z_]+)/g)) assert.ok(m[1] in RulesCore, `RulesCore.${m[1]}`);
  for (const n of ["renderStateNow", "renderHasSheets", "renderVerdictWords", "renderRuleNotes"]) assert.ok(block.includes(`RC.${n}(`), `the page reads ${n}`);
  for (const n of ["describeDiffHead", "diffDimensionLists", "describeAt", "describeRowKind"]) assert.equal(typeof SpecCore[n], "function", n);
});

test("Render: posts requestDrawingTemplateSandboxRender with the page's rev; the head button is primary, first of the right group, off while the reference is drawn", () => {
  const rq = fn("dtplSbRequestRender");
  assert.match(rq, /"requestDrawingTemplateSandboxRender", \{ id: S\.id, rev: S\.sb\.rev, \.\.\.\(ids && ids\.length \? \{ component_ids: want \} : \{\}\) \}/);
  assert.match(rq, /if \(ex\.status === 409 && ex\.body && ex\.body\.rev != null\) dtplOpenSandbox\(S\.id, \{ keep: true \}\);/, "a stale page is read again");
  assert.match(rq, /S\.asking\.has\(c\) \|\| S\.rowBars\.has\(c\)/, "a second click cannot ask twice");
  assert.doesNotMatch(rq, /\bconfirm\(/);
  const paint = fn("dtplSbPaint");
  assert.match(paint, /class: "btn btn-xs btn-primary", type: "button", onclick: \(\) => dtplSbRequestRender\(S, null\) \}, "Render"\)/);
  assert.match(paint, /renderBtn\.disabled = !t\.reference \|\| !refKey \|\| S\.rowBars\.has\(refKey\) \|\| S\.asking\.has\(refKey\);/);
  // Phase 6 added Decide… after Render, and the preview's slot above the render line.
  assert.match(paint, /\[bringBtn, isBase \? null : renderBtn, decideBtn, renameBtn, discardBtn\]/, "Bring up before Render, Render first of the standing group");
  assert.match(paint, /\[S\.decideSlot, S\.renderSlot, S\.refSlot, sh\.tabs, sh\.pane\]/, "the render line stands above the sheet");
  // No automatic render: an operation asks for a catch and nothing else.
  for (const f of ["dtplSbApply", "dtplSbRemoveOp", "dtplSbTake"]) assert.doesNotMatch(fn(f), /dtplSbRequestRender/, f);
  assert.match(fn("dtplSbApply"), /dtplSbRequestCatch\(S, null\);/);
});

test("the render bar: one poll (dtplWatchItem, no copy) on its own timer; both timers and the compare viewers are cleared on leave", () => {
  const w = fn("dtplWatchItem");
  assert.match(w, /const o = where && where\.nodeType \? \{ slot: where \} : \(where \|\| \{\}\);/, "the reference still passes its slot");
  assert.match(w, /const p = o\.bar \|\| drProgress\(\{ label: o\.label \|\| "Reference" \}\);/);
  assert.match(w, /const alive = o\.alive \|\| \(\(\) => p\.el\.isConnected\);/);
  assert.match(w, /it\.status === "failed" \|\| it\.status === "cancelled" \|\| it\.status === "skipped"/, "a skipped item ends the poll");
  assert.match(w, /if \(fatal \|\| \+\+misses > 5\) \{ p\.fail\(ex\.message\); if \(o\.onLost\) o\.onLost\(ex\.message\); return; \}/);
  assert.equal(block.split('"getDrawingTemplateItem"').length - 1, 1, "one poll of an item in the whole block");
  const next = fn("dtplSbNextRender");
  assert.match(next, /dtplWatchItem\(watched, \{\s*label: "Render", bar: fan, timerKey: "render", alive: \(\) => dtplSbAlive\(S\),/);
  assert.match(next, /`Rendering \$\{k \+ 1\} of \$\{n\}`/);
  assert.match(next, /S\.renders\.set\(q\.component_id, dtplSbRenderOf\(it\)\);/);
  assert.match(next, /if \(S\.queue\[0\] !== q \|\| q\.item_id !== watched \|\| it\.id !== watched\)/, "an item replaced while watched is not taken for the render");
  const stop = fn("dtplStop");
  assert.match(stop, /if \(_dtplRenderTimer\) \{ clearTimeout\(_dtplRenderTimer\); _dtplRenderTimer = null; \}/);
  assert.match(stop, /dtplCmpStop\(\);/);
  assert.match(fn("dtplCmpStop"), /for \(const v of _dtplCmp\) \{ try \{ v\.dispose\(\); \}/);
  assert.match(fn("dtplSbBars"), /drProgress\(\{ label: "Render", inline: true \}\)/);
  assert.match(fn("dtplSbRequestRender"), /drProgress\(\{ label: "Render all" \}\)/);
});

test("the render line: name · Rev · verdict from the core's words; Not rendered, amber when a stale render exists", () => {
  const l = fn("dtplSbRenderLine");
  assert.match(l, /RC\.renderVerdictWords\(r, state, dtplStamp\(r && r\.finished_at\)\)/);
  assert.match(l, /`Rev \$\{r\.cad_revision\}`/);
  assert.match(l, /class: state === "stale" \? "is-warn" : "muted" \}, "Not rendered"\)/);
  assert.match(l, /class: "dr-strip-head"/);
  assert.match(l, /if \(S\.topBar\)/, "the bar stands in the slot while the reference is drawn");
  // 28/11 10:14
  const stamp = new Function(`${block.slice(block.indexOf("const dtplStamp = "), block.indexOf("const dtplDot = "))}; return dtplStamp;`)();
  assert.equal(stamp(new Date(2026, 10, 28, 10, 14).toISOString()), "28/11 10:14");
  assert.equal(stamp(new Date(2026, 0, 3, 9, 5).toISOString()), "03/01 09:05");
  assert.equal(stamp(null), "");
  assert.match(fn("dtplSbPaint"), /dtplSbRenderLine\(S\); dtplSbCap\(S\); dtplSbVerdict\(S\);/, "every repaint re-reads the render against the rules now");
  assert.match(block, /RC\.renderStateNow\(r, \{ bodySha: S\.sb\.body_sha256, baseVersionId: S\.sb\.base_version_id \}\)/);
});

test("the sheets: S.viewer and S.ents are those of the sheet shown; the old viewer is disposed; a failure leaves what is shown", () => {
  const s = fn("dtplSbShow");
  assert.match(s, /if \(_dtplSheets\) \{ try \{ _dtplSheets\.dispose\(\); \}/);
  assert.match(s, /S\.viewer = null; S\.ents = null;/, "nothing is placed with the previous sheet's entities while the next loads");
  assert.match(s, /S\.viewer = viewer; S\.ents = viewer \? viewer\.entities : null;\s*dtplSbRings\(S\);/);
  assert.match(s, /onReady: \(viewer, ents\) => \{ if \(seq !== S\.showSeq\) return; S\.viewer = viewer; S\.ents = ents; dtplSbRings\(S\); \}/);
  assert.match(s, /onPaperClick: kind === "render" \? \(at\) => dtplSbClick\(S, at\) : null,/, "marks are made on the reference only");
  assert.match(s, /"getDrawingRenderArtifacts", \{ job_id: jobId \}/);
  assert.match(s, /else if \(S\.shown && S\.shown\.kind !== "part"\) \{ dtplSbCap\(S\); dtplSbVerdict\(S\); return; \}/, "no sheets from the newest render: what is shown stays");
  assert.match(s, /if \(seq !== S\.showSeq \|\| !dtplSbAlive\(S\)\) \{ if \(viewer\) viewer\.dispose\(\); return; \}/, "an older answer arriving late is dropped");
  const cap = fn("dtplSbCap");
  assert.match(cap, /"Before the last change"/); assert.match(cap, /"← Reference"/);
  const v = fn("dtplSbVerdict");
  assert.match(v, /dtplWarn\("Verification failed"\)/);
  assert.match(v, /drVerifyLines\(\{ verify: sum\.verify \}\)/);
  // Phase 7: the Ask's proposal rings from its probe catch, of the same part.
  assert.match(fn("dtplSbRings"), /const refOut = askOut \|\| dtplSbOut\(S, onPart\);/, "rings from the catch of the part whose sheet is shown");
  assert.match(fn("dtplSbRings"), /const askOut = askRule \? dtplAskOut\(S, onPart\) : null;/);
  assert.match(fn("dtplShowReference"), /await drMountSheets\(target, art, \{/);
});

test("Rules tab and rail: catch → drawn in amber where they differ, the render's lines, Render and Not drawn in the rail", () => {
  const r = fn("dtplSbRulesPane");
  assert.match(r, /dtplSbRenderState\(S, rr\) === "fresh" \? RC\.renderRuleNotes\(rr\.summary, rules, counts\) : null/, "a stale render's numbers are not shown");
  assert.match(r, /short: shortOf\.get\(r\.id\) \|\| !!\(drawn\(r\.id\) && drawn\(r\.id\)\.differs\)/);
  assert.match(r, /below: under\(r\.id\)/);
  assert.match(r, /notes && notes\.base \? notes\.base\.text/);
  const p = fn("dtplSbPaint");
  for (const w of ['"Render"', '"Verdict"', '"Rendered"', '"Sheets"', '"On"', '"Not rendered"']) assert.ok(p.includes(w), w);
  assert.match(p, /`Not drawn \(\$\{notDrawn\.length\}\)`/);
  assert.match(p, /`Base v\$\{rNow\.base_version\}`/);
});

test("Try on: [+ Part] [Render all], a Render column, a button per row with CAD, a rendered row opens its sheets", () => {
  const t = fn("dtplSbTryPane");
  assert.match(t, /el\("div", \{ class: "dtpl-add" \}, \[addBtn, allBtn\]\), S\.allSlot, slot,/);
  assert.match(t, /onclick: \(\) => dtplSbRequestRender\(S, withCad, \{ all: true \}\) \}, "Render all"\)/);
  assert.match(t, /const withCad = S\.parts\.filter\(\(c\) => c\.cad_sha256\)\.map\(\(c\) => c\.component_id\);/);
  assert.match(t, /el\("th", \{ class: "num" \}, "Base default"\), el\("th", \{\}, "Render"\), el\("th", \{\}\),/);
  assert.match(t, /const rowBtn = c\.cad_sha256 \? el\("button", \{ class: "btn btn-xs", type: "button", onclick: \(\) => dtplSbRequestRender\(S, \[c\.component_id\]\) \}, "Render"\) : null;/);
  assert.match(t, /words \? words\.text : "—"/);
  assert.match(t, /const opens = !!\(RC && RC\.renderHasSheets\(r\)\) && state === "fresh";/);
  assert.match(t, /if \(!hitRowControl\(e\)\) dtplSbShow\(S, c\.is_reference \? \{ kind: "reference" \} : \{ kind: "part", component_id: c\.component_id \}\);/);
  assert.match(t, /colspan: rules\.length \+ 1/, "the phase 2 state cells keep their span");
  assert.match(css, /\.dtpl-try-render \{ white-space: nowrap; \}/);
});

test("Compare: a third tab, the server's lines printed, both panes on the shared split and sheets, touched amber on the right", () => {
  const p = fn("dtplSbPaint");
  assert.match(p, /\{ id: "compare", label: "Compare", build: \(p\) => \{ dtplSbTab\(S, "compare"\); dtplSbComparePane\(S, p\); \} \}/);
  assert.match(block, /const dtplSbTab = \(S, id\) => \{ S\.tab = id; S\.refSlot\.style\.display = id === "compare" \? "none" : ""; \};/, "the sheet above steps aside");
  const pane = fn("dtplSbComparePane");
  assert.match(pane, /if \(S\.cmp && S\.cmp\.key === key\) \{ p\.append\(S\.cmp\.el\); return; \}/, "a repaint does not load the two sets of sheets again");
  assert.match(pane, /drLoading\("Loading the compare…"\)/);
  const c = fn("dtplSbCompareLoad");
  assert.match(c, /"getDrawingTemplateSandboxCompare", \{ id: S\.id \}/);
  assert.match(c, /drSplit\(saved \? saved\.label \|\| "Saved" : savedBase, words\.cap\)/, "the caption words the render shown");
  assert.match(c, /el\("ul", \{ class: "dtpl-diff" \}, lines\.map\(\(l\) => el\("li", \{\}, l\)\)\)/, "the differing rows are printed as the server worded them");
  assert.match(c, /const lines = Array\.isArray\(r\.lines\) \? r\.lines : \[\];/);
  assert.match(c, /drMountSheets\(target, art, \{ name, onSheet: drSyncSheets\(\(\) => pair\[other\]\) \}\)/);
  assert.match(c, /viewer\.setTouched\(rows\.filter\(\(x\) => touched\.has\(drTouchKey\(x\)\)\)\.map\(drEntId\)\.filter\(Boolean\)\)/);
  assert.match(c, /_dtplCmp\.push\(viewer\);/);
  assert.match(c, /"Not rendered"/); assert.match(c, /`No reference render on \$\{savedBase\}`/);
  assert.doesNotMatch(c, /diffDimensionLists/, "the page builds no diff of its own for a sandbox: the server's is the one");
  assert.doesNotMatch(c, /"Keep"|"Discard"|"Save"/, "no buttons but Render");
});

test("Behind and Bring up: the head says it, the facts modal lists what no longer fits with Drop, never a browser dialog", () => {
  const p = fn("dtplSbPaint");
  assert.match(p, /ahead\.version != null \? `Behind v\$\{ahead\.version\}` : "Behind"/);
  assert.match(p, /const ahead = sb\.behind \? \(\(sb\.behind\.base \|\| sb\.behind\.type \|\| \{\}\)\.to \|\| null\) : null;/);
  const b = fn("dtplSbBringUp");
  assert.match(b, /"bringUpDrawingTemplateSandbox", \{ id: S\.id, rev: sb\.rev \}/);
  assert.match(b, /await drBusy\(btn, async \(\) =>/, "under its bar");
  assert.match(b, /await dtplOpenSandbox\(S\.id, \{ keep: true \}\);\s*dtplSbRequestCatch\(S, null\);/);
  assert.match(b, /if \(lost\.length\) \{ dtplSbBringUpModal\(S, lost\); return; \}/);
  const m = fn("dtplSbBringUpModal");
  assert.match(m, /openModal\(`Bring up "\$\{sb\.name \|\| "Sandbox"\}"`/);
  for (const w of ['"From"', '"To"', '"Changes"', '"Drop"', '"Cancel"', '"Bring up"']) assert.ok(m.includes(w), w);
  assert.match(m, /go\.disabled = dropped\.size < lost\.length;/, "disabled until every lost change is dropped");
  assert.match(m, /"bringUpDrawingTemplateSandbox", \{ id: S\.id, rev: sb\.rev, drop: \[\.\.\.dropped\] \}/);
  assert.match(m, /if \(ex\.status === 409\) \{ moved = true;/);
  for (const f of [b, m, fn("dtplSbRequestRender"), fn("dtplSbCompareLoad")]) assert.doesNotMatch(f, /\bconfirm\(|\balert\(|\bprompt\(/);
  assert.doesNotMatch(block, /\bconfirm\(/);
});

test("one implementation: the drawing surface's Compare is built from the same split, sheets and diff head", () => {
  const mc = fn("mountCompare");
  assert.match(mc, /const split = drSplit\(`Issue \$\{letter\}`, "Candidate"\);/);
  assert.match(mc, /for \(const h of core\.describeDiffHead\(core\.diffDimensionLists\(dims, candDims\)\)\)/);
  assert.match(mc, /await drMountSheets\(candTarget, art, \{/);
  assert.match(mc, /onSheet: drSyncSheets\(\(\) => state\.sheets\),/);
  assert.doesNotMatch(mc, /measured from the other edge|tol_changed|datum_swaps/, "no copy of the strip's words is left in app.js");
  assert.ok(!app.includes("measured from the other"), "the words live in the spec core only");
  assert.match(mc, /geometry same as Issue/, "the geometry segment stays with the drawing surface");
  // The release modal's "vs Issue" row: the same head, without the totals and the added / removed segment.
  const m = app.match(/const vs = c && sc \? sc\.describeDiffHead\(\{ counts: c \}\)\.slice\(1\)\.filter\(\(h\) => !(\/.+\/)\.test\(h\.text\)\) : \[\];/);
  assert.ok(m, "the release modal reads describeDiffHead");
  const cutRe = new Function(`return ${m[1]};`)();
  const row = (c) => SpecCore.describeDiffHead({ counts: c }).slice(1).filter((h) => !cutRe.test(h.text)).map((h) => [h.text, h.warn]);
  assert.deepEqual(row({ a: 148, b: 153, tol_changed: 1, value_changed: 2, datum_swaps: 3, face_swaps: 0, added: 8, removed: 3 }),
    [["1 tolerance changed", false], ["2 values changed", true], ["3 dimensions measured from the other edge", false]], "as the row read up to v477");
  assert.deepEqual(row({ tol_changed: 0, value_changed: 0, datum_swaps: 0, face_swaps: 2, added: 2, removed: 2 }),
    [["0 tolerances changed", false], ["0 values changed", false], ["2 dimensions measured from the other face", false]]);
  assert.equal(app.split('class: "drawing-split"').length - 1, 1, "the split's markup is written once");
  assert.equal(app.split("window.PortalViewer.renderSheets(").length - 1, 2, "sheets are mounted by drMountSheets and by the drawing surface's own current-issue pane only");
  assert.match(app, /\n  const drAtWords = \(at\) => \{ const c = specCore\(\); return c \? c\.describeAt\(at\) : ""; \};/);
});

test("the portal learns phase 4's kinds: the touched key folds the thickness pair, the tolerance kinds follow, titles are words", () => {
  const key = new Function(`${app.match(/\n  (const drTouchKey = .+;)\n/)[1]} return drTouchKey;`)();
  assert.equal(key({ sheet: 1, feature: "h", kind: "pos_t_far" }), key({ sheet: 1, feature: "h", kind: "pos_t" }));
  assert.equal(key({ sheet: 1, feature: "h", kind: "pos_x_far" }), "1|h|pos_x");
  assert.equal(key({ sheet: 2, feature: "h", kind: "pos_y_top" }), "2|h|pos_y");
  assert.equal(key({ sheet: 2, feature: "h", kind: "ctq_across" }), "2|h|ctq_across");
  const tk = new Function("specCore", `${fn("drToleranceKindFor", "  ")}\n  }\n return drToleranceKindFor;`)(() => SpecCore);
  for (const k of ["pos_x_far", "ctq", "ctq_across", "pos_y_top"]) assert.equal(tk({ kind: k }), "hole_position", k);
  for (const k of ["pos_t", "pos_t_far"]) assert.equal(tk({ kind: k }), "edge_bore_depth", k);
  // Drawing Controls §5 step 4: the board thickness row (feature outline:N) opens Board thickness, not Outline;
  // an edge round row opens Edge round; the outline's own rows keep Outline.
  assert.equal(tk({ kind: "thickness", feature: "outline:1" }), "thickness");
  assert.equal(tk({ kind: "thickness", feature: "outline" }), "thickness");
  assert.equal(tk({ kind: "edge_round", feature: "rounds:0" }), "edge_round");
  assert.equal(tk({ kind: "W", feature: "outline" }), "outline");
  assert.equal(tk({ kind: "corner_round", feature: "rounds:1" }), null, "a corner blend has no tolerance kind yet");
  assert.match(app, /el\("td", \{ class: "mono", title: kindWords\(r\.kind\) \|\| null \}/, "the Kind cell says the kind in words on hover");
  assert.match(app, /title: kindList\.map\(\(\[k, n\]\) => `\$\{kindWords\(k\)\} ×\$\{n\}`\)\.join\(", "\) \|\| null/, "and so does the selection chip");
  // the words follow THIS drawing's datums and edge names (describeRowKind's context)
  assert.match(app, /const kindWords = \(kind\) => drKindWords\(kind, \{ datums: \{ x: datumSide\("x"\), y: datumSide\("y"\) \}, edge_names: edgeNames\(\) \}\);/);
  assert.match(app, /const drKindWords = \(kind, ctx\) => \{ const c = specCore\(\); return c && c\.describeRowKind \? c\.describeRowKind\(kind, ctx\) : ""; \};/);
  assert.equal(SpecCore.describeRowKind("pos_t_far"), "from the outside face");
  assert.equal(SpecCore.describeRowKind("ctq_across"), "relation across");
});

test("no key name inside a string the phase 5 page prints", () => {
  const i = block.indexOf("// ---- Phase 5: the sandbox draws");
  assert.ok(i > 0, "the phase 5 block is missing");
  const src = [block.slice(i), fn("dtplSbRenderLine"), fn("dtplSbTryPane"), fn("dtplSbRulesPane"), fn("dtplSbPaint")].join("\n");
  const lits = literals(src);
  assert.ok(lits.length > 200, "the scanner read the block");
  const keys = /rule_findings|not_drawn_yet|lost_partners|base_default|pos_t_far|pos_x_far|ctq_across|body_sha256|type_body|is_reference|component_id|x_min|x_max/;
  for (const l of lits) assert.doesNotMatch(l, keys, `a key name in a UI string: ${JSON.stringify(l)}`);
  for (const w of ["Render", "Render all", "Not rendered", "Before the last change", "← Reference", "Verification failed", "Compare", "Bring up", "Drop", "No reference render on ", "Rows not read"]) {
    assert.ok(lits.includes(w), w);
  }
});

// ---- after review ----
test("the reference: a render the engine refused by name shows its reason, never a job without sheets", () => {
  const r = fn("dtplShowReference");
  const guard = r.indexOf('if (item.summary && item.summary.verdict === "failure") { slot.replaceChildren(dtplWarn(item.summary.failure || "Not drawn")); return; }');
  assert.ok(guard > 0, "summary.failure is read");
  assert.ok(guard < r.indexOf('"getDrawingRenderArtifacts"'), "before any artefact is asked for");
});

test("Compare: a pane left while it loads is dropped, not kept on 'Loading the sheets…'", () => {
  const c = fn("dtplSbCompareLoad");
  assert.match(c, /const left = \(\) => \{ if \(box\.isConnected\) return false; if \(S\.cmp === cmp\) S\.cmp = null; return true; \};/);
  assert.ok(c.indexOf("if (left()) return;") > c.indexOf('"getDrawingTemplateSandboxCompare"'), "checked after the compare call");
  assert.match(c, /if \(!target\.isConnected\) \{ if \(S\.cmp === cmp\) S\.cmp = null; return; \}/, "after the artefacts");
  assert.match(c, /if \(!viewer\) \{ if \(!target\.isConnected && S\.cmp === cmp\) S\.cmp = null; return; \}/, "after the sheets: null on the page is 'No sheets' and is kept");
  const pane = fn("dtplSbComparePane");
  assert.match(pane, /const busy = refKey && \(S\.rowBars\.has\(refKey\) \|\| S\.asking\.has\(refKey\)\) \? "busy" : "";/, "the Render button's state is part of the key");
  assert.match(pane, /\(S\.saved \|\| \{\}\)\.job_id \|\| "", busy\]\.join\("\|"\)/);
  // The same flow, run: Compare, Rules while it loads, Compare again.
  const S = { cmp: null };
  const cmp = S.cmp = { key: "k" };
  const box = { isConnected: false }, target = { isConnected: false };
  const left = new Function("box", "S", "cmp", `${c.match(/const left = .+;/)[0]} return left;`)(box, S, cmp);
  assert.equal(left(), true); assert.equal(S.cmp, null, "the next visit loads again");
  S.cmp = cmp; box.isConnected = true;
  assert.equal(left(), false); assert.equal(S.cmp, cmp, "a pane on the page is kept");
  void target;
});

test("Compare: the line is the newest render's own words, a list that was not read is said so, no saved side names the Base", () => {
  const c = fn("dtplSbCompareLoad");
  assert.match(c, /RC\.compareWords\(sbx, mine, state, dtplStamp\(mine && mine\.finished_at\)\)/);
  assert.match(c, /if \(words\.line\) \{/);
  assert.match(c, /el\("span", \{\}, words\.line\.text\), again\]/);
  assert.match(c, /el\("div", \{ class: "muted", style: "padding:1rem" \}, words\.empty\)/);
  assert.doesNotMatch(c, /state === "fresh" && state === "fresh"|const fresh = /, "the caption no longer reads the newest item's state");
  assert.match(c, /const unread = !!\(r && r\.rows_missing\);/);
  assert.match(c, /unread \? \[el\("div", \{ class: "dtpl-line is-warn" \}, "Rows not read"\)\]/);
  assert.match(c, /if \(side === "right" && !unread\) \{/, "no amber on a list that was not read");
  assert.match(c, /r && r\.saved_pending \? `Drawing the reference on \$\{savedBase\}` : `No reference render on \$\{savedBase\}`/);
  assert.match(fn("dtplSbComparePane"), /dtplSbCompareLoad\(S, S\.cmp, state, mine\);/);
});

test("a render with no worker ends: the watch gives up after its idle count, and a lost poll leaves no dead control", () => {
  const w = fn("dtplWatchItem");
  assert.match(w, /let misses = 0, idle = 0;/);
  assert.match(w, /if \(o\.idleMax && \+\+idle > o\.idleMax\) \{ p\.fail\("No worker"\); if \(o\.onLost\) o\.onLost\("No worker"\); return; \}/);
  assert.match(w, /if \(job\) \{ idle = 0; drShowJobStage\(p, job, false\); \}/);
  assert.match(w, /again\(job \|\| !o\.idleMax \? 3000 : idle > 20 \? 15000 : idle > 8 \? 5000 : 3000\);/, "the catch's back-off; the reference watch is as it was");
  const n = fn("dtplSbNextRender");
  assert.match(n, /alive: \(\) => dtplSbAlive\(S\), idleMax: 40,/);
  const lost = n.slice(n.indexOf("onLost: (words) => {"), n.indexOf("}, (it) => {"));
  const flash = lost.indexOf("S.flash(words);"), paint = lost.indexOf("S.repaint();"), open = lost.indexOf("dtplOpenSandbox(S.id, { keep: true });");
  assert.ok(flash > 0 && paint > flash && open > paint, "repaint after the flash and before the reload, so Render is live whether or not the reload answers");
  assert.match(fn("dtplOpenSandbox"), /if \(keep\) \{ keep\.flash\(ex\.message\); if \(keep\.repaint\) keep\.repaint\(\); return; \}/);
});

test("a skipped item does not replace a render that still matches the rules on the page", () => {
  const n = fn("dtplSbNextRender");
  assert.match(n, /if \(!\(it\.status === "skipped" && before && dtplSbRenderState\(S, before\) === "fresh"\)\) S\.renders\.set\(q\.component_id, dtplSbRenderOf\(it\)\);/);
});

// §7 on the page: content from the live head, the seq from the tail.
test("the drawing surface reads patch content from the live head; only parent_seq reads the tail", () => {
  const layer = app.slice(app.indexOf("\n  function drawingSpecLayer(ctx) {"), app.indexOf("\n    return {\n      nodes: [...dimsNodes, unmatchedSlot, patchSlot, specSlot],"));
  assert.ok(layer.length > 5000, "drawingSpecLayer found");
  assert.match(layer, /head: spec\?\.head \|\| null,/);
  assert.match(layer, /headBody: spec\?\.head_template\?\.body \|\| null,/);
  assert.match(layer, /const headPatch = \(\) => \(state\.head && state\.head\.patch\) \|\| null;/);
  assert.doesNotMatch(layer, /state\.latest\?\.patch|state\.latest\.patch/, "no patch content is read from the chain's tail");
  assert.match(layer, /const parentSeq = \(\) => \(state\.latest \? Number\(state\.latest\.seq\) \|\| 0 : 0\);/);
  assert.match(layer, /const proposed = \(\) => \(state\.head && state\.head\.status === "proposed" \? state\.head : null\);/, "Render is offered for the live proposed row");
  assert.match(layer, /const lines = headSeq\(\) > acceptedSeq\(\) && headPatch\(\) \? drPendingLines\(acceptedPatch\(\), headPatch\(\), state\.honesty\) : \[\];/, "a dead tail lists nothing as pending");
  assert.match(layer, /state\.head = state\.latest;/, "after Apply the new row is both");
  assert.match(layer, /drRevertOps\(headPatch\(\), to\)/);
  assert.match(layer, /const isHead = state\.head && Number\(state\.head\.seq\) === seq;/);
  assert.match(layer, /const tmplBody = \(\) => \(state\.headBody \?\? spec\?\.head_template\?\.body \?\? spec\?\.template\?\.body \?\? \{\}\);/);
  assert.match(layer, /const edgeNames = \(\) => \(\{ \.\.\.\(tmplBody\(\)\.edge_names \|\| \{\}\), \.\.\.\(\(headPatch\(\) \|\| \{\}\)\.edge_names \|\| \{\}\) \}\);/);
  assert.match(layer, /const datumSide = \(axis\) => \(\(headPatch\(\) \|\| \{\}\)\.datums \|\| \{\}\)\[axis\] \|\| \(tmplBody\(\)\.datums \|\| \{\}\)\[axis\] \|\| "min";/);
  // Run: accepted P1 (y min), discarded P2 (y max) — the page reads what the server builds on.
  const spec = { latest: { seq: 2, status: "discarded", patch: { datums: { y: "max" } } }, head: { seq: 1, status: "accepted", patch: { datums: { y: "min" } } }, template: { body: {} } };
  const state = { latest: spec.latest, head: spec.head, headBody: null };
  const mk = new Function("state", "spec", `
    ${layer.match(/const headPatch = .+;/)[0]}
    ${layer.match(/const tmplBody = .+;/)[0]}
    ${layer.match(/const datumSide = .+;/)[0]}
    return datumSide;`);
  assert.equal(mk(state, spec)("y"), "min");
  // an open carry on a newer version: the promoted datum is read from the head's body
  const carry = { latest: { seq: 2 }, head: { seq: 2, status: "proposed", patch: { datums: {} } }, template: { body: { datums: { x: "min" } } }, head_template: { body: { datums: { x: "max" } } } };
  assert.equal(mk({ latest: carry.latest, head: carry.head, headBody: carry.head_template.body }, carry)("x"), "max");
});

test("Rebase is not offered again while its carry is open; a 409 is said in words", () => {
  const layer = app.slice(app.indexOf("\n    function paintSpec() {"), app.indexOf("\n    function openHistory() {"));
  assert.match(layer, /const pend = spec\?\.pending \|\| null;/);
  assert.match(layer, /\(pend && pend\.spec_version_id === t\.current_version_id\)/);
  assert.match(layer, /`v\$\{t\.current_version\} \$\{rebaseOpen \? "pending" : "available"\}`/);
  assert.match(layer, /t\.drift && t\.current_version != null && editable && !rebaseOpen\s*\n\s*\? el\("button"/);
  assert.match(layer, /if \(ex\.status === 409\) \{ _drSurfaceReopen\.set\(drawing\.id, \{ error: ex\.message, form: null \}\); await reload\(\); return false; \}/);
});
