// Drawing Templates phase 6, the frontend (docs/DRAWING_TEMPLATES.md §5, §6, §12
// row 6; DRAWINGS_TAB_UX.md §17): Decide and Back to sandbox, the preview with
// its bar, chips, table, sample and muted state, the Save modal, the type page
// with its saved rules and version, History with Proof and Restore, the Base
// sandbox. Static guards and the page's two pure helpers; no credentials, no
// network, no DOM. The same page is RUN in drawing-templates-phase6-page.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as RulesCore from "../supabase/functions/_shared/template-rules-core.mjs";
import * as SpecCore from "../supabase/functions/_shared/drawing-spec-core.mjs";
import * as RJC from "../supabase/functions/_shared/render-job-core.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const app = read("assets/app.js");
const css = read("assets/styles.css");
const api = read("supabase/functions/portal-api/index.ts");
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
const p6 = (() => {
  const i = block.indexOf("// ---- Phase 6: Decide and Save");
  assert.ok(i > 0, "the phase 6 block is missing");
  return block.slice(i);
})();

/** The text of every string literal in a piece of source (the phase 5 test's scanner). */
function literals(src) {
  const out = [];
  const stack = [];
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
    if (c === "\n" && q !== "`") { cur = null; q = null; i++; continue; }
    cur += c; i++;
  }
  return out;
}

test("every phase 6 function of the page exists", () => {
  for (const f of ["dtplPvStop", "dtplPvSync", "dtplPvLoad", "dtplPvTake", "dtplPvWatch", "dtplSbDecide", "dtplSbReturn", "dtplPvRequest", "dtplPvAgain", "dtplPvCancel",
    "dtplPvPaint", "dtplPvTable", "dtplPvOpenRow", "dtplPvOpenLoad", "dtplSbSaveModal", "dtplSbBaseLines", "dtplProofModal", "dtplRestoreModal"]) fn(f);
  for (const c of ["DTPL_PV_SECONDS", "dtplPvMinutes", "dtplPvFilter", "dtplPvMuted", "dtplPvPicking"]) assert.ok(p6.includes(`const ${c} = `), c);
  // The phase 6 block stands after Discard, the last of phase 5.
  assert.ok(block.indexOf("function dtplSbDiscard(") < block.indexOf("// ---- Phase 6: Decide and Save"));
});

test("the shell: the preview's slot is first, placed once; the reference slot and the page's one replaceChildren stay at one each", () => {
  const p = fn("dtplSbPaint");
  assert.match(p, /\[S\.decideSlot, S\.renderSlot, S\.refSlot, sh\.tabs, sh\.pane\]/);
  assert.equal(p.split("S.refSlot").length - 1, 1);
  assert.equal(p.split("S.decideSlot").length - 1, 1);
  assert.equal(p.split("host.replaceChildren(").length - 1, 1);
  assert.match(fn("dtplOpenSandbox"), /decideSlot: el\("div", \{ class: "dtpl-pv" \}\)/);
  // A poll moves the head and the table only: the tabs, a form being typed in and the rail stay.
  assert.match(p, /if \(only === "head" && !fresh\) \{ dtplPvPaint\(S\); return; \}/);
  assert.ok(p.indexOf('if (only === "head" && !fresh)') < p.indexOf("const tabs = dtplTabs("), "before the tabs are rebuilt");
  assert.match(fn("dtplOpenSandbox"), /S\.repaintHead = \(\) => \{ if \(here\(\)\) dtplSbPaint\(S, "head"\); \};/);
  assert.match(fn("dtplPvTake"), /if \(moved\) S\.repaint\(\); else S\.repaintHead\(\);/);
  assert.match(fn("dtplPvTake"), /if \(same\) \{ dtplPvWatch\(S\); return; \}/, "the same answer paints nothing again");
});

test("the head: in play Bring up · Render · Decide… · Rename · Discard; put forward Save (or Preview again) · Back to sandbox · Discard", () => {
  const p = fn("dtplSbPaint");
  assert.match(p, /\.\.\.\(put \? \[sumEl, saveBtn, backBtn, discardBtn\] : \[bringBtn, isBase \? null : renderBtn, decideBtn, renameBtn, discardBtn\]\),/);
  // Decide…: btn btn-xs, off with the server's reason on hover and nowhere else.
  assert.match(p, /const decideBtn = el\("button", \{ class: "btn btn-xs", type: "button", title: sb\.decide_refusal \|\| null \}, "Decide…"\);/);
  assert.match(p, /decideBtn\.disabled = !!sb\.decide_refusal;/);
  // Put forward: the title names what it would be saved as; the one-line summary, amber on warn.
  assert.match(p, /const title = put \? `\$\{word\} · "\$\{sb\.name \|\| ""\}" → \$\{to\}`\s*: isBase \? `Base · Sandbox "\$\{sb\.name \|\| ""\}"`\s*: `\$\{t\.name \|\| "Part type"\} · Sandbox "\$\{sb\.name \|\| ""\}"`;/);
  assert.match(p, /class: pv\.warn \? "dtpl-line is-warn" : "muted t-sm" \}, pv\.summary_line\)/);
  // Save: primary, off with the server's reason on hover; once the rules moved after the preview, Preview again stands in its place.
  assert.match(p, /const saveBtn = muted\s*\? el\("button", \{ class: "btn btn-xs btn-primary", type: "button" \}, "Preview again"\)\s*: el\("button", \{ class: "btn btn-xs btn-primary", type: "button", title: why \}, `Save\$\{tgt\.version != null \? ` v\$\{tgt\.version\}` : ""\}…`\);/);
  assert.match(p, /saveBtn\.disabled = !\(pv && pv\.save && pv\.save\.allowed\);/);
  assert.match(p, /"Back to sandbox"/);
  // The target's words: the server's label without the rule set's own name in front.
  const to = new Function("word", "tgt", `${p.match(/const to = .+;/)[0]} return to;`);
  assert.equal(to("Side panel", { label: "Side panel v2 · Base v3", version: 2 }), "v2 · Base v3");
  assert.equal(to("Base", { label: "Base v4", version: 4 }), "v4");
  assert.equal(to("Side panel", { version: 2 }), "v2");
  // A Base sandbox: back to the Base, Rules only, no Render, no Marks / Catch / Render in the rail.
  assert.match(p, /isBase \? "← Base" : `← \$\{t\.name \|\| "Part type"\}`/);
  assert.match(p, /\]\.filter\(\(x\) => !isBase \|\| x\.id === "rules"\), pane, isBase \? "rules" : S\.tab\);/);
  assert.match(p, /\.\.\.\(isBase \? \[\] : \[\s*el\("h4", \{ class: "drawing-rail-h" \}, `Marks \(/);
  assert.match(p, /if \(!isBase\) \{ dtplSbRenderLine\(S\); dtplSbCap\(S\); dtplSbVerdict\(S\); \}/);
  assert.match(fn("dtplSbRequestCatch"), /if \(S\.isBase\) return;/);
  assert.match(fn("dtplOpenSandbox"), /if \(!S\.isBase\) dtplSbShow\(S, /);
  assert.match(fn("dtplOpenSandbox"), /if \(keep \|\| S\.isBase\) return;/);
  // What the seed held that a rule cannot say.
  assert.match(p, /`Not carried \(\$\{lostSeed\.length\}\)`/);
});

test("every write runs under drBusy; nothing asks through a browser dialog", () => {
  const writes = { decideDrawingTemplateSandbox: "dtplSbDecide", returnDrawingTemplateSandbox: "dtplSbReturn", requestDrawingTemplatePreview: "dtplPvRequest",
    cancelDrawingTemplatePreview: "dtplPvCancel", saveDrawingTemplateChange: "dtplSbSaveModal", restoreDrawingTemplateVersion: "dtplRestoreModal" };
  for (const [action, f] of Object.entries(writes)) {
    const hits = [...app.matchAll(new RegExp(`API\\.post\\(token, "${action}"`, "g"))];
    // Phase 8: Preview the rest on the Drawings tab is the one second place (a saved version, not a sandbox).
    const posters = action === "requestDrawingTemplatePreview" ? [f, "dtplDwRest"] : [f];
    assert.equal(hits.length, posters.length, `${action} is posted from ${posters.length} place(s)`);
    for (const g of posters) {
      const src = fn(g);
      const at = src.indexOf(`"${action}"`);
      assert.ok(at > 0, `${action} is posted by ${g}`);
      assert.match(src.slice(Math.max(0, at - 400), at), /await drBusy\(/, `${action} is not under drBusy in ${g}`);
    }
  }
  assert.match(fn("dtplDwRest"), /"requestDrawingTemplatePreview", \{ version_id: T\.versionId, rest: true \}/);
  assert.match(fn("dtplSbDecide"), /"decideDrawingTemplateSandbox", \{ id: S\.id, rev: S\.sb\.rev \}/);
  assert.match(fn("dtplSbReturn"), /"returnDrawingTemplateSandbox", \{ id: S\.id, rev: S\.sb\.rev \}/);
  assert.match(fn("dtplPvRequest"), /"requestDrawingTemplatePreview", \{ id: S\.id, rev: S\.sb\.rev, \.\.\.ask \}/);
  assert.match(fn("dtplRestoreModal"), /"restoreDrawingTemplateVersion", \{ version_id: r\.version_id \}/);
  // A 409's reason is flashed and the sandbox read again.
  for (const f of ["dtplSbDecide", "dtplSbReturn", "dtplPvRequest"]) {
    assert.match(fn(f), /catch \(ex\) \{ S\.flash\(ex\.message\); moved = ex\.status === 409; return false; \}/, f);
    assert.match(fn(f), f === "dtplSbDecide" ? /if \(!res\) \{ if \(moved\) dtplOpenSandbox\(S\.id, \{ keep: true \}\); return; \}/
      : /if \(!res\) \{ if \(moved\) dtplOpenSandbox\(S\.id, \{ keep: true \}\); else dtplSbHeadSettle\(S\); return; \}/, f);
  }
  // Back to sandbox is one call at a time, and a poll never swaps the head from under a button at work.
  assert.match(fn("dtplSbReturn"), /if \(S\.returning\) return;\s*\n\s*S\.returning = true;/);
  assert.match(fn("dtplSbReturn"), /finally \{ S\.returning = false; \}/);
  assert.match(block, /\} else if \(only === "head" && \(sh\.btns \|\| \[\]\)\.some\(\(b\) => b && b\.__drBusy\)\) \{/);
  // Preview again sends what the ticks hold, as the sample bar's own button does; never an older sample.
  assert.match(fn("dtplPvAgain"), /if \(ticked\.length\) return dtplPvRequest\(S, ticked\.length === can\.length \? \{\} : \{ only: ticked \}, btn\);/);
  assert.ok(!/r\.sampled/.test(fn("dtplPvAgain")), "Preview again reads the stored sample");
  assert.doesNotMatch(block, /\bconfirm\(|\balert\(|\bprompt\(/);
});

test("the preview is polled with getDrawingTemplatePreview; one poll of an item stays in the block; leaving stops it", () => {
  assert.equal(block.split('"getDrawingTemplateItem"').length - 1, 1);
  const w = fn("dtplPvWatch");
  assert.match(w, /API\.post\(token, "getDrawingTemplatePreview", \{ id: S\.id \}\)/);
  assert.match(w, /drProgress\(\{ label: "Preview" \}\)/);
  assert.match(w, /drawn \? `Rendering \$\{k \+ 1\} of \$\{n\}` : "Waiting for the worker"/);
  assert.match(w, /"Cancel"/);
  assert.match(w, /else if \(\+\+run\.idle > 40\) \{ run\.lost = true; run\.bar\.fail\("No worker"\); return; \}/, "the idle limit of the catch and the render");
  assert.match(w, /if \(_subTab !== "drawing_templates"\) \{ _dtplPvTimer = setTimeout\(tick, 3000\); return; \}/);
  assert.match(w, /if \(fatal \|\| \+\+run\.misses > 5\)/);
  assert.match(w, /_dtplPvTimer = setTimeout\(tick, drawn \? 3000 : run\.idle > 20 \? 15000 : run\.idle > 8 \? 5000 : 3000\);/);
  assert.match(w, /S\.pvBarSlot\.replaceChildren\(run\.bar\.el\);/, "Cancel leaves when the run ends");
  const stop = fn("dtplStop");
  assert.match(stop, /if \(_dtplPvTimer\) \{ clearTimeout\(_dtplPvTimer\); _dtplPvTimer = null; \}/);
  assert.match(stop, /dtplPvStop\(\);/);
  assert.match(fn("dtplPvStop"), /for \(const v of _dtplPv\) \{ try \{ v\.dispose\(\); \}/);
  assert.match(block, /let _dtplPvTimer = null;/); assert.match(block, /let _dtplPv = \[\];/);
  // Every write that moves the working copy is followed by a read of the preview.
  for (const f of ["dtplSbApply", "dtplSbRemoveOp"]) assert.match(fn(f), /dtplSbRequestCatch\(S, null\);\s*dtplPvSync\(S\);/, f);
});

test("the table: nine columns, the server's words in every cell, one row open at a time", () => {
  const t = fn("dtplPvTable");
  assert.match(t, /dtplTable\(\["", "Part", "CAD", "Drawing", "Issue", "On", "Dimensions", "Effect", "Verify"\],/);
  assert.match(t, /wrap\.firstChild\.classList\.add\("dtpl-try"\);/, "the Try on table's class");
  assert.match(t, /"No parts with CAD\."/);
  assert.match(t, /el\("span", \{ title: r\.drawing_number, style: "white-space:nowrap" \}, `…\$\{String\(r\.drawing_number\)\.slice\(-8\)\}`\)/, "the last 8, the whole number on hover");
  assert.match(t, /r\.issue_status \? drawingStatusChip\(r\.issue_status\) : null/);
  assert.match(t, /`\$\{dims\.before \?\? "—"\} → \$\{dims\.after \?\? "—"\}`/);
  assert.match(t, /const tone = \(t\) => \(t === "warn" \? "is-warn" : t === "muted" \? "muted" : null\);/);
  assert.match(t, /el\("span", \{ class: tone\(e\.tone\), title: e\.title \|\| null \}, e\.text\)/);
  assert.match(t, /"Skipped"/); assert.match(t, /class: "muted" \}, "Not previewed"\)/);
  assert.match(t, /drProgress\(\{ label: "Preview", inline: true \}\)/, "a queued or drawn row carries its own bar");
  assert.match(t, /class: "dtpl-pick"/);
  assert.match(t, /class: "dtpl-pv-group"/);
  assert.match(t, /`\$\{folded \? "▶" : "▼"\} \$\{g\.name \|\| "No part type"\} · \$\{g\.line \|\| ""\}`/);
  assert.match(t, /const quiet = whole\.some\(\(r\) => r\.no_difference === true\) && whole\.every\(\(r\) => r\.state === "fresh" && r\.verdict === "pass" && r\.no_difference !== false\);/, "collapsed when it has no difference; a part without a drawing does not keep it open");
  // A pane only under a row that opens; the one kept for a row that is queued again is let go.
  assert.match(t, /if \(r\.item_id && \(r\.state === "fresh" \|\| r\.state === "stale"\)\) body\.push\(dtplPvOpenRow\(S, r, cols\)\);\s*\n\s*else if \(S\.pvBox && S\.pvBox\.key === r\.key\) \{ dtplPvStop\(\); S\.pvBox = null; \}/);
  assert.match(t, /if \(S\.pvBox && S\.pvBox\.key !== S\.pvOpen\) \{ dtplPvStop\(\); S\.pvBox = null; \}/);
  assert.doesNotMatch(t, /diffDimensionLists|effectWords|ruleEffects/, "the page words nothing itself");
  const o = fn("dtplPvOpenLoad");
  assert.match(o, /"getDrawingTemplatePreviewRow", \{ item_id: box\.item_id \}/);
  assert.match(o, /drSplit\(before\.caption \|\| "Current", cand\.caption \|\| "Candidate"\)/);
  assert.match(o, /drMountSheets\(target, art, \{ name, onSheet: drSyncSheets\(\(\) => pair\[other\]\) \}\)/);
  assert.match(o, /viewer\.setTouched\(rows\.filter\(\(x\) => touched\.has\(drTouchKey\(x\)\)\)\.map\(drEntId\)\.filter\(Boolean\)\)/);
  assert.match(o, /const verify = drVerifyLines\(r\);/);
  assert.match(o, /class: "drawing-meta dtpl-verify"/);
  assert.match(o, /el\("ul", \{ class: "dtpl-diff" \}, lines\.map\(\(l\) => el\("li", \{\}, l\)\)\)/);
  assert.match(o, /_dtplPv\.push\(viewer\);/);
  // The opened row is one answer of the server, which signs the candidate's dimension list with its sheets.
  assert.match(api, /candidate: \{ caption: ask\.candidate_label \?\? "Candidate", pdf: cSigned\.pdf, pngs: cSigned\.pngs, entities: cSigned\.entities, dimensions: cSigned\.dimensions \},/);
  // The markup of the split and of the sheets is still written once.
  assert.equal(app.split('class: "drawing-split"').length - 1, 1);
  assert.equal(app.split("window.PortalViewer.renderSheets(").length - 1, 2);
});

test("chips, the sample and the muted state", () => {
  const p = fn("dtplPvPaint");
  for (const w of ["`All (${rows.length})`", '`Changed (${n("changed")})`', '`Fail (${n("fail") + n("failure")})`', '`No drawing (${n("no_drawing")})`']) assert.ok(p.includes(w), w);
  assert.match(p, /n\("skipped"\) > 0 \? \["skipped", `Skipped \(\$\{n\("skipped"\)\}\)`\] : null,/);
  assert.match(p, /left > 0 \? \["left", `Not previewed \(\$\{left\}\)`\] : null,/);
  assert.match(p, /bomChip\(label, \{ active: S\.pvChip === id,/);
  assert.match(p, /class: "dtpl-chips"/);
  assert.match(p, /class: "dr-strip-head" \}, changes\.flatMap\(/, "the change in words above the table");
  assert.match(p, /class: "cs-bulk"/);
  assert.match(p, /`\$\{ticked\.length\} selected`/);
  assert.match(p, /`Preview on \$\{ticked\.length\} · \$\{dtplPvMinutes\(ticked\)\} min`/);
  assert.match(p, /"All"\)/); assert.match(p, /"Clear"\)/);
  assert.match(p, /"Preview the rest"/);
  assert.match(p, /slot\.classList\.toggle\("is-muted", muted\);/);
  assert.match(p, /ticked\.length === can\.length \? \{\} : \{ only: ticked\.map\(\(r\) => r\.key\) \}/);
  // No sentence on screen for the muted state: the class alone.
  assert.match(css, /\.dtpl-pv \{ padding: 0\.6rem 0\.8rem 0; font-size: var\(--fs-sm\); \}/);
  assert.match(css, /\.dtpl-pv\.is-muted tbody \{ opacity: 0\.45; \}/);
  assert.match(css, /tr\.dtpl-pv-group \{ cursor: pointer;/);
  const added = [...css.matchAll(/^([^\n{]*dtpl-pv[^\n{]*)\{/gm)].map((m) => m[1].trim());
  assert.deepEqual(added, [".dtpl-pv", ".dtpl-pv.is-muted tbody", "tr.dtpl-pv-group"], "three new selectors and no more");
});

test("the chips filter as the server counts; the minutes are render-job-core's", () => {
  const make = new Function(`${p6.slice(p6.indexOf("const DTPL_PV_SECONDS = "), p6.indexOf("// The rules moved after the preview"))}; return { dtplPvFilter, dtplPvMinutes, DTPL_PV_SECONDS };`);
  const { dtplPvFilter, dtplPvMinutes, DTPL_PV_SECONDS } = make();
  assert.deepEqual({ ...DTPL_PV_SECONDS }, { ...RJC.PREVIEW_SECONDS });
  const rows = [];
  for (const state of ["fresh", "stale", "queued", "running", "failed", "skipped", "not_previewed"]) {
    for (const kind of ["drawing", "part"]) for (const verdict of ["pass", "fail", "failure"]) for (const no_difference of [true, false, null]) rows.push({ state, kind, verdict, no_difference });
  }
  const c = RJC.previewCounts(rows);
  const count = (chip) => rows.filter((r) => dtplPvFilter(chip, r)).length;
  assert.equal(count("all"), c.rows);
  assert.equal(count("changed"), c.changed);
  assert.equal(count("fail"), c.fail + c.failure);
  assert.equal(count("none"), c.no_drawing);
  assert.equal(count("skipped"), c.skipped);
  assert.equal(count("left"), c.not_previewed);
  // 51 drawings: 19 minutes, the design's figure (§5.5).
  const fifty = Array.from({ length: 51 }, () => ({ kind: "drawing", state: "not_previewed" }));
  assert.equal(dtplPvMinutes(fifty), 19);
  assert.equal(dtplPvMinutes(fifty), RJC.previewMinutes(RJC.previewEstimateSeconds(fifty)));
  assert.equal(dtplPvMinutes([{ kind: "part" }, { kind: "drawing" }, { kind: "drawing", state: "skipped" }]), 1);
  assert.equal(dtplPvMinutes([]), 1);
});

test("muted: the server's reason, and at once from the fingerprint the page holds", () => {
  const src = p6.slice(p6.indexOf("const dtplPvMuted = "), p6.indexOf("// The preview follows the sandbox"));
  const { dtplPvMuted, dtplPvPicking } = new Function(`${src}; return { dtplPvMuted, dtplPvPicking };`)();
  const fresh = [{ state: "fresh" }];
  const S = (over) => ({ sb: { state: "put_forward", body_sha256: "b" }, pv: { sandbox: { body_sha256: "b" }, rows: fresh, save: { why: null } }, ...over });
  assert.equal(dtplPvMuted(S({})), false);
  assert.equal(dtplPvMuted(S({ pv: { sandbox: { body_sha256: "b" }, rows: fresh, save: { why: "Changed after the preview" } } })), true);
  assert.equal(dtplPvMuted(S({ sb: { state: "put_forward", body_sha256: "c" } })), true, "an Apply mutes before the next read");
  assert.equal(dtplPvMuted(S({ sb: { state: "put_forward", body_sha256: "c" }, pv: { sandbox: { body_sha256: "b" }, rows: [{ state: "queued" }], save: {} } })), false, "nothing drawn yet: nothing to mute");
  assert.equal(dtplPvMuted(S({ sb: { state: "sandbox", body_sha256: "c" } })), false, "in play there is no preview");
  assert.equal(dtplPvMuted({ sb: { state: "put_forward" }, pv: null }), false);
  // The sample bar: more than twelve rows, before anything is drawn or queued.
  assert.equal(dtplPvPicking({ pv: { ask: true, counts: { previewed: 0, running: 0 } } }), true);
  assert.equal(dtplPvPicking({ pv: { ask: true, counts: { previewed: 0, running: 3 } } }), false);
  assert.equal(dtplPvPicking({ pv: { ask: true, counts: { previewed: 2, running: 0 } } }), false);
  assert.equal(dtplPvPicking({ pv: { ask: false, counts: { previewed: 0, running: 0 } } }), false);
  assert.equal(dtplPvPicking({ pv: null }), false);
});

test("Save: the facts modal, the Confirm row only when the server asks for it, never a dialog", () => {
  const m = fn("dtplSbSaveModal");
  assert.match(m, /API\.post\(token, "previewDrawingTemplateSave", \{ id: S\.id \}\)/);
  for (const l of ['S.isBase ? "Base" : "Part type"', '"Changes"', '"Previewed"', '"Verify"', '"Drafts"', '"Released"', '"Restored from"', '"Types"', '"Request"']) assert.ok(m.includes(`el("dt", {}, ${l})`), l);
  assert.match(m, /`\$\{fan\.length\} · each to its next version`/);
  assert.match(m, /const request = el\("input", \{ class: "up-text", type: "text", "aria-label": "Request", maxlength: "400"/);
  assert.match(m, /`Overrides of removed rules \(\$\{lost\.length\}\)`/); assert.match(m, /"Drop"/);
  // The label stands outside its box; Save stays off until the name is typed as written.
  assert.match(m, /el\("label", \{ class: "dtpl-label" \}, `Type \$\{conf\.word\} to confirm`\), typed\]/);
  assert.match(m, /const sync = \(\) => \{ go\.disabled = !!go\.__drBusy \|\| \(typed \? typed\.value\.trim\(\) !== conf\.word : false\) \|\| dropped\.size < lost\.length; \};/);
  assert.match(m, /const conf = f\.confirm && f\.confirm\.word \? f\.confirm : null;/);
  assert.match(m, /cancel, f\.refusal \? null : go,/, "a refusal stands where the button would be");
  assert.match(m, /if \(ex\.status === 409\) \{ moved = \[ex\.message, ex\.body && ex\.body\.reason\]\.filter\(Boolean\)\.join\(" · "\); return false; \}/);
  assert.match(m, /if \(moved\) \{ close\(\); S\.flash\(moved\); dtplOpenSandbox\(S\.id, \{ keep: true \}\); return; \}/);
  assert.match(m, /if \(out\.no_change\) \{ go\.replaceWith\(amber\("No change"\)\); return; \}/);
  assert.match(m, /if \(S\.isBase\) dtplOpenBase\(\); else dtplOpenType\(S\.t\.id \|\| S\.sb\.part_type_id\);/);
  assert.match(m, /id: S\.id, rev: S\.sb\.rev, request: request\.value\.trim\(\),/);
  // Discard: the renders it removes.
  const d = fn("dtplSbDiscard");
  assert.match(d, /el\("dt", \{\}, "Renders"\), el\("dd", \{\}, String\(\(S\.counts && S\.counts\.renders\) \|\| 0\)\),/);
  assert.match(d, /if \(S\.isBase\) dtplOpenBase\(\); else dtplOpenType\(S\.t\.id \|\| sb\.part_type_id\);/);
});

test("the type page, the register and the Base page read the version", () => {
  const t = fn("dtplOpenType");
  assert.match(t, /`On Base v\$\{base\.version\}`/, "before a first version");
  assert.match(t, /el\("dt", \{\}, "Saved"\), el\("dd", \{\}, \[dtplStamp\(ver\.saved_at\)\.slice\(0, 5\), ver\.by\]\.filter\(Boolean\)\.join\(" · "\) \|\| "—"\),/);
  assert.match(t, /el\("dt", \{\}, "Proof"\), el\("dd", \{ class: proofRow\.proof_warn \? "is-warn" : null \}, proofRow\.proof \|\| "—"\),/);
  assert.match(t, /dtplSandboxMenu\(t, sandboxes, \{ drawings \}\)/);
  const r = fn("dtplRegister");
  assert.match(r, /`v\$\{t\.version\}\$\{t\.base_version != null \? ` · Base v\$\{t\.base_version\}` : ""\}`,/);
  assert.match(r, /t\.behind \? el\("span", \{ class: "dtpl-line is-warn dtpl-behind" \}, "Behind"\) : null,/);
  const s = fn("dtplSavedRules");
  assert.match(s, /r\.from === "base" \? \[el\("span", \{ class: "muted t-sm" \}, "from Base"\)\] : \[\]/);
  assert.match(s, /typeof r\.takes === "string" \? r : RC \? RC\.describeRule\(r\)/, "the server's words when it sends them");
  assert.doesNotMatch(s, /API\.post|✎|×/, "read only");
  const b = fn("dtplOpenBase");
  assert.match(b, /dtplHead\(\[el\("strong", \{\}, "Base"\)\], \[dtplSandboxMenu\(null, page\.sandboxes \|\| \[\], \{ base: true \}\)\]\)/);
  assert.match(b, /label: `Types \(\$\{types\.length\}\)`/); assert.match(b, /dtplTable\(\["Name", "Version"\],/);
});

test("the sandbox menu lists both states; a new sandbox takes From on the same row", () => {
  const m = fn("dtplSandboxMenu");
  assert.match(m, /filter\(\(s\) => !s\.state \|\| s\.state === "sandbox" \|\| s\.state === "put_forward"\)/);
  assert.match(m, /s\.state === "put_forward" \? "Put forward" : null, s\.behind \? "Behind" : null,/);
  assert.match(m, /t && t\.retired_at \? null :/);
  const n = fn("dtplSandboxNameModal");
  assert.match(n, /\[el\("label", \{ class: "dtpl-label" \}, "Name"\), input, \.\.\.\(from \? \[el\("label", \{ class: "dtpl-label" \}, "From"\), from\] : \[\]\), btn\]/, "one row, labels outside");
  assert.match(n, /dtplSelect\("From", \[\["", "—"\], \.\.\.seeds\], ""\)/);
  assert.match(n, /\{ from_drawing_id: from\.value\.slice\(2\) \} : \{ from_spec: from\.value\.slice\(2\) \}/);
  assert.match(n, /o\.base \? \{ base: true, name \}/);
  assert.match(n, /dtplOpenSandbox\(id, sb \? \{\} : \{ dropped: Array\.isArray\(res\.dropped\) \? res\.dropped : \[\] \}\)/);
});

test("History: the ten headers, Proof reopens the preview read only, Restore on every row but the current", () => {
  const h = fn("dtplHistory");
  assert.match(h, /\["From", "To", "Version", "Base", "Origin", "By", "Saved", "Request", "Proof", "Restore"\]/);
  assert.match(h, /if \(!r\.proof\) return "—";/);
  assert.match(h, /style: r\.proof_warn \? "color:var\(--amber\)" : null \}, r\.proof\)/, "amber when the proof is partial");
  assert.match(h, /dtplProofModal\(`\$\{word\} v\$\{r\.version\}`, r\.version_id\)/);
  assert.match(h, /r\.version_id === current \|\| \(t && t\.retired_at\) \? null/);
  assert.match(h, /`Restore v\$\{r\.version\}…`/);
  const p = fn("dtplProofModal");
  assert.match(p, /openModal\(`\$\{label\} · Proof`, body\)/);
  assert.match(p, /"getDrawingTemplatePreview", \{ version_id: versionId \}/);
  assert.match(p, /dtplPvTable\(P, Array\.isArray\(pv\.rows\) \? pv\.rows : \[\], \{ readOnly: true, groups: pv\.groups \|\| null \}\)/);
  const r = fn("dtplRestoreModal");
  for (const w of ['"From"', '"To"', '"Rules"', '"Cancel"', '"Restore"']) assert.ok(r.includes(w), w);
  assert.match(r, /dtplOpenSandbox\(res\.sandbox\.id\);/);
  // The Restore modal's Rules is a fact of the History row.
  assert.match(api, /rules: Array\.isArray\(v\.body\?\.rules\) \? v\.body\.rules\.length : 0,/);
});

test("a Base sandbox's lines: a tolerance per row with its label outside the box, the face-sheet order", () => {
  const b = fn("dtplSbBaseLines");
  assert.match(b, /\{ op: "set_tolerance", kind, tol: box\.value\.trim\(\), reason: "" \}/);
  assert.match(b, /\{ op: "set_sheet_plan", face_order: sel\.value, reason: "" \}/);
  assert.match(b, /rows\.push\(el\("dt", \{\}, label\(kind\)\), el\("dd", \{ class: "dtpl-edge-dd" \}, \[box, set\]\)\);/);
  assert.match(b, /"Face sheets"/); assert.match(b, /"Lines"/);
  assert.match(fn("dtplSbRulesPane"), /\.\.\.\(S\.isBase \? dtplSbBaseLines\(S\) : \[\]\),/);
  // The words are the spec core's, and every kind the Base carries has them.
  for (const k of SpecCore.TOLERANCE_KINDS) if (k !== "general") assert.ok(SpecCore.TOLERANCE_WORDS[k], k);
  for (const k of SpecCore.FACE_ORDERS) assert.ok(SpecCore.FACE_ORDER_WORDS[k], k);
  for (const op of ["set_tolerance", "set_sheet_plan"]) assert.ok(RulesCore.BASE_SPEC_OPS.includes(op), op);
  // What the page sends is what the Base takes.
  const out = RulesCore.applyBaseOps({ tolerances: { outline: "+0 -0.5" }, plan: { face_order: "bottom_up" } },
    [{ op: "set_tolerance", kind: "outline", tol: "+0 -0.3", reason: "" }, { op: "set_sheet_plan", face_order: "top_down", reason: "" }]);
  assert.deepEqual(out.body, { tolerances: { outline: "+0 -0.3" }, plan: { face_order: "top_down" } });
});

test("every action the page posts exists in portal-api; every core name it reads is exported", () => {
  const actions = new Set([...block.matchAll(/API\.post\(token, "([A-Za-z]+)"/g)].map((m) => m[1]));
  for (const a of ["decideDrawingTemplateSandbox", "returnDrawingTemplateSandbox", "requestDrawingTemplatePreview", "cancelDrawingTemplatePreview", "getDrawingTemplatePreview",
    "getDrawingTemplatePreviewRow", "previewDrawingTemplateSave", "saveDrawingTemplateChange", "restoreDrawingTemplateVersion"]) assert.ok(actions.has(a), `the page never posts ${a}`);
  for (const a of actions) assert.ok(api.includes(`action === "${a}"`), `portal-api has no ${a}`);
  for (const m of block.matchAll(/\bRC\.([A-Za-z_]+)/g)) assert.ok(m[1] in RulesCore, `RulesCore.${m[1]}`);
  for (const m of block.matchAll(/\bSC\.([A-Za-z_]+)/g)) assert.ok(m[1] in SpecCore, `SpecCore.${m[1]}`);
  for (const n of ["TOLERANCE_KINDS", "TOLERANCE_WORDS", "FACE_ORDERS", "FACE_ORDER_WORDS"]) assert.ok(p6.includes(`SC.${n}`), n);
});

test("one way in on the drawing surface, and no type rule set in the New issue list", () => {
  // Promote at Template scope: the server's words where every other error of the card stands; no new control.
  assert.match(app, /if \(ex\.status === 409 && ex\.body\?\.page === "drawing_templates"\) \{ setMsg\(msg, ex\.message, "error"\); apply\.disabled = false; discard\.disabled = false; return false; \}\s*if \(ex\.status === 409\) \{ await reload\(\); return false; \}/);
  // Promote's Base refusal is the shared gate's (templateScopeGate, ASK_THREAD §4.1 rule 6), with the page named.
  assert.match(api, /if \(!gate\.open\) return json\(\{ error: gate\.reason, page: "drawing_templates" \}, gate\.code === "per_part" \? 400 : 409\);/);
  assert.equal(RJC.BASE_CLOSED_REASON, "Change the Base on Drawing Templates");
  const baseGate = RJC.templateScopeGate({ version: { name: "flat_panel", kind: "template", base_version_id: null }, catalogue: { name: "flat_panel", level: "base", portal_owned: false } });
  assert.deepEqual([baseGate.open, baseGate.code, baseGate.reason], [false, "base", RJC.BASE_CLOSED_REASON]);
  // A part type's rule set is not a spec to issue on: Rebase moves a drawing there (phase 8).
  assert.match(app, /const all = \(res\?\.specs \|\| \[\]\)\.filter\(\(s\) => s\.level !== "type"\);/);
});

test("suppliers get nothing; no key name inside a string the phase 6 page prints", () => {
  assert.doesNotMatch(read("supplier.html"), /dtpl/);
  assert.doesNotMatch(read("assets/supplier.js"), /dtpl|DrawingTemplate/);
  const lits = literals(p6);
  assert.ok(lits.length > 250, `the scanner read the block (${lits.length})`);
  const keys = /body_sha256|decide_refusal|no_difference|item_id|part_type_id|drawing_number|issue_status|on_label|summary_line|estimate_seconds|dropped_overrides|fan_out|rule_set|previewed_warn|verify_warn|base_version|is_reference|component_id|cad_revision|sheets_identical|geometry/i;
  for (const l of lits) assert.doesNotMatch(l, keys, `a key name in a UI string: ${JSON.stringify(l)}`);
  for (const w of ["Preview", "Cancel", "Preview the rest", "Not previewed", "Skipped", "Failed", "No parts with CAD.", "Types", "Request", "Restored from", "Lines", "Face sheets", "Set", "Restore", "Rules", "No change", "No worker"]) {
    assert.ok(lits.includes(w), w);
  }
});
