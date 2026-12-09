// Drawing Templates phase 6, the page RUN (docs/DRAWING_TEMPLATES.md §5, §6;
// DRAWINGS_TAB_UX.md §17): the Drawing Templates block of assets/app.js is
// evaluated under node on a small stand-in DOM (tests/helpers/mini-dom.mjs),
// and its API calls go to portal-api itself on an in-memory database
// (tests/helpers/portal-api-sim.mjs). Clicks are real handler calls; what is
// asserted is the text the page then holds.
//
// What this does NOT prove: layout, CSS, the sheet viewer (drMountSheets is
// stood in for), the progress bars' animation (drProgress is stood in for),
// Postgres, the worker, the engine. No browser has shown this page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeDb, loadPortalApi, canRunTs } from "./helpers/portal-api-sim.mjs";
import { makeDom, makeTimers } from "./helpers/mini-dom.mjs";
import { seed, makeWorker, ORG, RULE, RULE2 } from "./helpers/phase6-fixture.mjs";
import * as RulesCore from "../supabase/functions/_shared/template-rules-core.mjs";
import * as SpecCore from "../supabase/functions/_shared/drawing-spec-core.mjs";
import * as RJC from "../supabase/functions/_shared/render-job-core.mjs";

const app = readFileSync(new URL("../assets/app.js", import.meta.url), "utf8");
const grab = (name, indent = "  ") => {
  const m = new RegExp(`\\n${indent}(?:async )?function ${name}\\(`).exec(app);
  assert.ok(m, `${name} missing`);
  return app.slice(m.index, app.indexOf(`\n${indent}}\n`, m.index) + indent.length + 2);
};
const line = (name) => {
  const m = app.match(new RegExp(`\\n  (const ${name} = .+;)\\n`));
  assert.ok(m, `${name} missing`);
  return m[1];
};

/** The Drawing Templates block, alive: its own functions over the real el(),
 *  drBusy, drSplit, drVerifyLines, bomChip and sortValue of app.js. */
function mountPage({ call, dom, timers, dims }) {
  const { document } = dom;
  const i = app.indexOf("// ---- Drawing Templates (docs/DRAWING_TEMPLATES.md, phase 1)");
  const block = app.slice(i, app.indexOf("// Land on the first register", i));
  const seen = { calls: [], inflight: 0, viewers: [], bars: [] };
  const API = {
    post: async (_token, action, body) => {
      seen.inflight++;
      try {
        const r = await call(action, body || {});
        seen.calls.push(action);
        if (r.status !== 200) { const e = new Error(r.error || `Request failed (HTTP ${r.status})`); e.status = r.status; e.body = r; throw e; }
        return r;
      } finally { seen.inflight--; }
    },
  };
  const src = `
    ${grab("el")}
    ${grab("bomChip")}
    ${grab("sortValue")}
    ${grab("drBusy")}
    ${grab("drSplit")}
    ${grab("drVerifyLines")}
    ${line("drSyncSheets")}
    ${line("drTouchKey")}
    ${line("drEntId")}
    const DR_QUEUE_TOP = 8;
    const token = "t", role = "rushroom";
    let partTypes = [], _dtplLoadedAt = 0, _subTab = "drawing_templates";
    // Phase 8: the block assigns the navigation hook the drawing surface calls (declared outside the block in app.js).
    let dtplNavigate = null;
    const drawingTemplatesContentEl = el("div", {});
    document.body.appendChild(drawingTemplatesContentEl);
    // Stand-ins: a bar is its word, a viewer remembers what it was given.
    function drProgress(opts = {}) {
      const node = el("span", { class: "bar" });
      const say = (w) => { node.replaceChildren(w ? "[" + (opts.label || "") + ": " + w + "]" : "[" + (opts.label || "") + "]"); };
      say("");
      const p = { el: node, label: opts.label, state: "run", stage: (f, c, ms, w) => { p.state = "run"; say(w); }, run: () => {}, done: (w) => { p.state = "done"; if (w != null) say(w); },
        fail: (w) => { p.state = "fail"; if (w != null) say(w); }, jump: (v, ok, w) => { p.state = ok ? "done" : "fail"; say(w); }, stop: () => {}, remove: () => { node.remove(); } };
      seen.bars.push(p);
      return p;
    }
    const drLoading = (text) => el("div", { class: "loading" }, text);
    const drJobStage = () => null, drShowJobStage = () => {};
    async function drMountSheets(target, art, opts = {}) {
      const pngs = art && Array.isArray(art.pngs) ? art.pngs.filter(Boolean) : [];
      if (!pngs.length) { target.replaceChildren(el("div", { class: "dtpl-line is-warn" }, "No sheets")); return null; }
      target.replaceChildren(el("div", { class: "sheets" }, "sheets × " + pngs.length));
      const v = { sheet: 1, art, name: opts.name, touched: null, disposed: false, showSheet(n) { v.sheet = n; }, setTouched(ids) { v.touched = ids; }, setRings() {}, dispose() { v.disposed = true; }, entities: { sheets: [] } };
      seen.viewers.push(v);
      return v;
    }
    const drFetchDims = async (url) => dims(url);
    const modals = [];
    function openModal(title, content) {
      const dialog = el("div", { class: "viewer-dialog" }, [el("h3", { class: "viewer-title" }, title), el("div", { class: "modal-body" }, content)]);
      document.body.appendChild(dialog); modals.push(dialog);
      return () => { dialog.remove(); };
    }
    const drawingStatusChip = (s) => el("span", { class: "chip" }, s);
    const actionBtn = (label, key, o = {}) => el("button", { class: "btn btn-sm", type: "button", onclick: o.onClick }, label);
    const hitRowControl = (e) => !!(e.target && (e.target.tagName === "INPUT" || e.target.tagName === "BUTTON"));
    const partTypeSelect = () => el("select", {});
    const openDrawingSurface = () => {};
    const specCore = () => window.PortalSpecCore;
    ${block}
    return { host: drawingTemplatesContentEl, modals, dtplRender, dtplOpenType, dtplOpenBase, dtplOpenSandbox, dtplStop,
      dtplPvFilter, dtplPvMinutes, DTPL_PV_SECONDS, state: dtplState, sandbox: () => _dtplSb, timer: () => _dtplPvTimer, viewersOpen: () => _dtplPv.length };
  `;
  const page = new Function("API", "document", "window", "setTimeout", "clearTimeout", "seen", "dims", "crypto", src)(
    API, document, { PortalRulesCore: RulesCore, PortalSpecCore: SpecCore }, timers.setTimeout, timers.clearTimeout, seen, dims, globalThis.crypto);
  /** Wait until no request is in flight and the promise chains behind them have run. */
  const settle = async () => {
    for (let quiet = 0, n = 0; quiet < 6 && n < 4000; n++) {
      await new Promise((r) => setImmediate(r));
      quiet = seen.inflight === 0 ? quiet + 1 : 0;
    }
  };
  return { ...page, seen, settle };
}

test("the page, run: Decide, the preview, Save, the saved type, an edit after a preview, Back, a Base change, Proof, Restore",
  { skip: !canRunTs && "this node cannot import .ts files" }, async () => {
  const { db, T, files, now } = makeDb();
  const call = await loadPortalApi(db, { role: "rushroom", uid: "u1", email: "mq@rushroom.se", org: ORG });
  await seed({ T, now });
  const work = makeWorker(call, files);
  const dom = makeDom();
  const timers = makeTimers();
  const { text, find } = dom;
  const P = mountPage({ call, dom, timers, dims: (url) => { const p = [...files.keys()].find((k) => String(url).includes(k)); return p ? JSON.parse(files.get(p)) : []; } });
  const host = P.host;
  const btn = (label, root = host) => { const b = find(root, "button", label)[0]; assert.ok(b, `no button "${label}" in: ${text(root).slice(0, 400)}`); return b; };
  const noBtn = (label, root = host) => assert.equal(find(root, "button", label).length, 0, `button "${label}" should not be there`);
  const press = async (label, root = host) => { await btn(label, root).click(); await P.settle(); };
  const head = () => text(host.querySelector(".dtpl-sb-head"));
  const slot = () => host.querySelector(".dtpl-pv");
  const headers = (root) => root.querySelectorAll("th").map(text);
  const modal = () => P.modals.filter((m) => m.isConnected).at(-1);
  const ok = async (action, body) => { const r = await call(action, body); assert.equal(r.status, 200, `${action}: ${r.status} ${r.error}`); return r; };

  // ---- the type page before a first version --------------------------------
  await P.dtplOpenType("T1"); await P.settle();
  assert.match(text(host), /Version On Base v3/);
  assert.match(text(host), /Sandbox ▾ 0/);

  // ---- a sandbox in play: Decide… after Render -----------------------------
  let sb = (await ok("createDrawingTemplateSandbox", { part_type_id: "T1", name: "pins as pairs" })).sandbox;
  sb = (await ok("applyDrawingTemplateOps", { id: sb.id, rev: sb.rev, ops: [{ op: "add_rule", rule: RULE }] })).sandbox;
  await P.dtplOpenSandbox(sb.id); await P.settle();
  assert.match(head(), /^← Side panel Side panel · Sandbox "pins as pairs" Render Decide… Rename Discard$/);
  assert.equal(slot().style.display, "none", "in play there is no preview");
  assert.equal(btn("Decide…").disabled, false);

  // ---- Decide: put forward, the whole preview queued (two rows) -------------
  await press("Decide…");
  assert.equal(P.sandbox().sb.state, "put_forward");
  assert.match(head(), /^← Side panel Side panel · "pins as pairs" → v1 · Base v3 0 of 2 Save v1… Back to sandbox Discard$/);
  assert.equal(btn("Save v1…").disabled, true);
  assert.equal(btn("Save v1…").title, "The preview is still running");
  assert.deepEqual(headers(slot()), ["", "Part", "CAD", "Drawing", "Issue", "On", "Dimensions", "Effect", "Verify"]);
  assert.match(text(slot()), /\[Preview: Waiting for the worker\] Cancel/);
  assert.match(text(slot()), /\+ Lower pair/, "the change in words above the table");
  assert.match(text(slot()), /All \(2\) Changed \(0\) Fail \(0\) No drawing \(1\)/);
  assert.doesNotMatch(text(slot()), /Skipped \(|Not previewed \(/, "those chips only when there is something in them");
  const rowsNow = () => slot().querySelectorAll("tbody tr").map(text);
  assert.deepEqual(rowsNow(), [
    "RR-2 Side Panel Right B …X4VLYLQY A draft Base v3 — [Preview: Queued]",
    "RR-1 Side Panel Left Reference B — — — — [Preview: Queued]",
  ]);
  assert.equal(slot().querySelector("tbody tr td span").title, "", "no title on the part number");
  assert.equal(find(slot(), "span", "…X4VLYLQY")[0].title, "RR-D-202611-X4VLYLQY", "the whole number on hover");
  assert.ok(P.timer(), "the preview is polled");

  // ---- the worker draws one row, the poll reads it ---------------------------
  await work();
  await timers.turn(); await P.settle();
  assert.match(text(slot()), /\[Preview: Waiting for the worker\]|\[Preview: Rendering 2 of 2\]/);
  assert.equal(rowsNow()[0], "▶ RR-2 Side Panel Right B …X4VLYLQY A draft Base v3 5 → 5 Lower pair: 2 now c/c · base default 3 PASS");
  assert.match(head(), /1 of 2 · 1 PASS/);
  await work({ verify: false });
  await timers.turn(); await P.settle();
  assert.equal(P.timer(), null, "no row open: the poll ends");
  assert.match(head(), /2 of 2 · 1 PASS · 1 FAIL Save v1… Back to sandbox Discard$/);
  assert.equal(host.querySelector(".dtpl-sb-head").querySelector("span.is-warn") !== null, true, "the summary is amber with a FAIL in it");
  assert.equal(btn("Save v1…").disabled, false);
  assert.match(rowsNow()[1], /^▶ RR-1 Side Panel Left Reference B — — — — → 5 .*FAIL$/);
  assert.match(text(slot()), /All \(2\) Changed \(1\) Fail \(1\) No drawing \(1\)/, "a part without a drawing is not a changed row");
  noBtn("Cancel");
  // The chips filter by the server's own reading.
  await press("Fail (1)");
  assert.equal(rowsNow().length, 1); assert.match(rowsNow()[0], /Side Panel Left/);
  await press("No drawing (1)");
  assert.match(rowsNow()[0], /Side Panel Left/);
  await press("All (2)");
  assert.equal(rowsNow().length, 2);

  // ---- a row opened: current beside candidate, the checks, the changed rows --
  await slot().querySelectorAll("tbody tr")[0].click(); await P.settle();
  let open = text(slot().querySelectorAll("tbody tr")[1]);
  assert.match(open, /^Issue A · Base v3 sheets × 1 Side panel v1 · Base v3 sheets × 1 Round trip 5 · 0 mismatches Completeness 0 missing Wall flags none Regression OK/);
  assert.equal(P.viewersOpen(), 2, "two viewers, turning together");
  const right = P.seen.viewers.find((v) => v.art.dimensions);
  assert.ok(right && Array.isArray(right.touched), "the changed rows are marked on the candidate's sheets");
  assert.ok(right.touched.length > 0, `touched: ${JSON.stringify(right.touched)}`);
  // One row at a time; a part without a drawing has one pane.
  await slot().querySelectorAll("tbody tr")[2].click(); await P.settle();
  assert.equal(P.seen.viewers.filter((v) => !v.disposed).length, 1, "the first row's viewers were disposed");
  open = text(slot().querySelectorAll("tbody tr")[2]);
  assert.match(open, /^Side panel v1 · Base v3 sheets × 1 Round trip/);
  await slot().querySelectorAll("tbody tr")[1].click(); await P.settle();
  assert.equal(slot().querySelectorAll("tbody tr").length, 2, "closed again");

  // ---- Save: the facts, the name typed because a row fails -------------------
  await press("Save v1…");
  let m = modal();
  assert.equal(text(m.querySelector(".viewer-title")), "Save Side panel v1");
  assert.deepEqual(m.querySelectorAll("dt").map(text), ["Part type", "Changes", "Previewed", "Verify", "Drafts", "Released", "Confirm", "Request"]);
  assert.deepEqual(m.querySelectorAll("dd").map(text).slice(0, 7), ["Side panel v1 · Base v3", "+ Lower pair", "2 of 2 · 1 drawing · 1 part without a drawing", "1 PASS · 1 FAIL", "1 · v1 available", "0", "1 row fails"]);
  assert.match(text(m), /Type Side panel to confirm Cancel Save v1$/);
  assert.equal(btn("Save v1", m).disabled, true, "off until the name is typed");
  const typed = m.querySelectorAll("input").at(-1);
  typed.value = "side panel"; await typed.fire("input");
  assert.equal(btn("Save v1", m).disabled, true, "the exact name");
  typed.value = "Side panel"; await typed.fire("input");
  assert.equal(btn("Save v1", m).disabled, false);
  m.querySelector("dd input").value = "pairs near the bottom";
  await press("Save v1", m);
  assert.equal(m.isConnected, false, "the modal closed");
  assert.equal(P.state.view, "type");
  assert.equal(P.timer(), null);

  // ---- the saved type: version, who, proof; the rules in words; History -------
  let page = text(host);
  assert.match(page, /Version v1 · Base v3 Saved \d\d\/\d\d · mq@rushroom\.se Proof 2 of 2/);
  assert.match(page, /Rules \(1\) 1 Lower pair Ø5, within 100 of the bottom edge · at least 2 c\/c 32 up, pairs, shall be — Base default/);
  assert.match(page, /History \(1\)/);
  const v1 = T("drawing_spec_versions").find((v) => v.name === "side_panel" && v.version === 1);
  assert.deepEqual([v1.note, v1.saved_by_label, v1.coverage.previewed, v1.coverage.confirm], ["pairs near the bottom", "mq@rushroom.se", 2, ["fail"]]);
  await press("History (1)");
  assert.deepEqual(headers(host), ["From", "To", "Version", "Base", "Origin", "By", "Saved", "Request", "Proof", "Restore"]);
  assert.match(text(host.querySelector("tbody tr")), /v1 v3 Drawing Templates mq@rushroom\.se .* pairs near the bottom 2 of 2$/);
  noBtn("Restore v1…");
  // Proof: that preview's rows, read only.
  await press("2 of 2");
  m = modal();
  assert.equal(text(m.querySelector(".viewer-title")), "Side panel v1 · Proof");
  assert.match(text(m), /2 of 2 · 1 PASS · 1 FAIL/);
  assert.equal(m.querySelectorAll("tbody tr").length, 2);
  assert.equal(m.querySelectorAll("input").length, 0, "nothing to tick in a proof");
  m.remove();
  // The register: the type's version and the Base it pins.
  await P.dtplRender(); await P.settle();
  assert.match(text(host), /Side panel .* v1 · Base v3/);

  // ---- v2: an edit after the preview mutes the rows; Preview again; Back -------
  sb = (await ok("createDrawingTemplateSandbox", { part_type_id: "T1", name: "top fixing" })).sandbox;
  sb = (await ok("applyDrawingTemplateOps", { id: sb.id, rev: sb.rev, ops: [{ op: "add_rule", rule: RULE2 }] })).sandbox;
  sb = (await ok("applyDrawingTemplateOps", { id: sb.id, rev: sb.rev, ops: [{ op: "set_edge_band", edge: "front", text: "ABS 1" }] })).sandbox;
  await P.dtplOpenSandbox(sb.id); await P.settle();
  assert.match(text(host.querySelector(".drawing-rail")), /Change \(2\) \+ Top fixing × Edge band on the front edge: ABS 1 ×/);
  await press("Decide…");
  await work(); await work();
  await timers.turn(); await P.settle();
  assert.match(head(), /Side panel · "top fixing" → v2 · Base v3 2 of 2 · 2 PASS Save v2… Back to sandbox Discard$/);
  assert.equal(slot().classList.contains("is-muted"), false);
  // Remove the second change from the rail: the working copy moves under the preview.
  const x = host.querySelector(".drawing-rail").querySelectorAll("button").filter((b) => text(b) === "×")[1];
  await x.click(); await P.settle();
  assert.equal(P.sandbox().sb.state, "put_forward", "still put forward");
  assert.equal(slot().classList.contains("is-muted"), true, "the rows are muted");
  assert.match(head(), /0 of 2 Preview again Back to sandbox Discard$/);
  noBtn("Save v2…");
  assert.equal((await call("saveDrawingTemplateChange", { id: sb.id, rev: P.sandbox().sb.rev })).error, "Preview first");
  await press("Preview again");
  assert.equal(slot().classList.contains("is-muted"), false);
  assert.match(text(slot()), /\[Preview: Waiting for the worker\] Cancel/);
  // Cancelled before a worker took them: the rows are again the ones drawn on the old rules.
  await press("Cancel");
  assert.match(text(slot()), /Not previewed \(2\)/);
  assert.equal(slot().classList.contains("is-muted"), true);
  noBtn("Preview the rest"); noBtn("Cancel");
  await press("Preview again");
  await work(); await work();
  await timers.turn(); await P.settle();
  assert.match(head(), /2 of 2 · 2 PASS Save v2…/);
  // Back to sandbox: in play, the preview leaves the page (the record stays with the server).
  await press("Back to sandbox");
  assert.equal(P.sandbox().sb.state, "sandbox");
  assert.equal(slot().style.display, "none");
  assert.match(head(), /Side panel · Sandbox "top fixing" Render Decide… Rename Discard$/);
  // Decide again shows it without drawing anew: nothing changed.
  await press("Decide…");
  assert.match(head(), /2 of 2 · 2 PASS Save v2…/);
  assert.equal((await call("pollDrawingRenderJob", { agent: "sim" })).job, null, "nothing was queued again");
  await press("Save v2…");
  m = modal();
  assert.deepEqual(m.querySelectorAll("dt").map(text), ["Part type", "Changes", "Previewed", "Verify", "Drafts", "Released", "Request"]);
  assert.equal(text(m.querySelectorAll("dd")[0]), "Side panel v1 → v2 · Base v3");
  assert.doesNotMatch(text(m), /to confirm/, "one click when the proof is whole");
  await press("Save v2", m);
  assert.equal(P.state.view, "type");
  assert.match(text(host), /Version v2 · Base v3/);
  assert.match(text(host), /Rules \(2\) 1 Lower pair .* 2 Top fixing /);

  // ---- another sandbox of the rule set: Decide is off with the reason on hover --
  const a = (await ok("createDrawingTemplateSandbox", { part_type_id: "T1", name: "first" })).sandbox;
  const b = (await ok("createDrawingTemplateSandbox", { part_type_id: "T1", name: "second" })).sandbox;
  await ok("applyDrawingTemplateOps", { id: a.id, rev: a.rev, ops: [{ op: "remove_rule", id: RULE2.id }] });
  await ok("decideDrawingTemplateSandbox", { id: a.id, rev: a.rev + 1 });
  await P.dtplOpenSandbox(b.id); await P.settle();
  assert.equal(btn("Decide…").disabled, true);
  assert.equal(btn("Decide…").title, '"first" is put forward');
  // The type page lists both, the one put forward said so.
  await P.dtplOpenType("T1"); await P.settle();
  await press("Sandbox ▾ 2");
  assert.match(text(host.querySelector(".dtpl-menu")), /second .*first Put forward .*New$/);
  // New sandbox: From on the same row (the type's drawing, the per-part spec).
  await host.querySelectorAll(".dtpl-menu-item").at(-1).click(); await P.settle();
  m = modal();
  assert.match(text(m.querySelector(".dtpl-form-row")), /^Name From — RR-D-202611-X4VLYLQY · Side Panel Right Side panel left Create$/);
  m.remove();
  // History with two versions: Restore on the one that is not current.
  await press("History (2)");
  await press("Restore v1…");
  m = modal();
  assert.equal(text(m.querySelector(".viewer-title")), "Restore v1");
  assert.deepEqual(m.querySelectorAll("dt").map(text), ["From", "To", "Rules"]);
  assert.match(text(m.querySelector("dl")), /^From v1 · \d\d\/\d\d · mq@rushroom\.se To Side panel v3 · Base v3 Rules 1$/);
  await press("Restore", m);
  assert.equal(P.state.view, "sandbox");
  assert.match(head(), /Side panel · Sandbox "Restore v1"/);
  assert.equal(P.sandbox().sb.origin, "restore");
  await ok("discardDrawingTemplateChange", { id: a.id, rev: a.rev + 2 });

  // ---- a change to the Base -----------------------------------------------------
  await P.dtplOpenBase(); await P.settle();
  assert.match(text(host), /Sandbox ▾ 0/);
  assert.match(text(host), /Types \(1\)/);
  await press("Types (1)");
  assert.deepEqual(headers(host), ["Name", "Version"]);
  assert.match(text(host.querySelector("tbody")), /^Side panel v2$/);
  const bs = (await ok("createDrawingTemplateSandbox", { base: true, name: "outline tighter" })).sandbox;
  const mark = P.seen.calls.length;
  await P.dtplOpenSandbox(bs.id); await P.settle();
  assert.match(head(), /^← Base Base · Sandbox "outline tighter" Decide… Rename Discard$/);
  noBtn("Render");
  assert.deepEqual(host.querySelectorAll(".sheet-tab").map(text), ["Rules (0)"], "Rules only");
  const pane = host.querySelector(".dtpl-pane");
  assert.match(text(pane), /^Lines General tolerance Set Outline Set Hole positions Set .* Counterbore depth Set Board thickness Set Edge round Set CTQ positions Set Face sheets top band first bottom band first House style Arrow Text Visible Thin Hidden 3D cover Off Inside face Outside face Set depth groove interrupted see sheet through c\/c count 4x 4× Set Edges Front edge as modelled ✎ /);
  assert.doesNotMatch(text(host.querySelector(".drawing-rail")), /Marks|Catch|Verdict/);
  // One tolerance line set: label outside its box, Set live only when the value moved.
  const dts = pane.querySelectorAll("dt");
  const outline = dts.find((d) => text(d) === "Outline");
  const dd = outline.parentNode.childNodes[outline.parentNode.childNodes.indexOf(outline) + 1];
  const box = dd.querySelector("input"), set = dd.querySelector("button");
  assert.equal(box.value, "+0 -0.5"); assert.equal(set.disabled, true);
  box.value = "+0 -0.3"; await box.fire("input");
  assert.equal(set.disabled, false);
  await set.click(); await P.settle();
  assert.match(text(host.querySelector(".drawing-rail")), /Change \(1\) Outline \+0 \/ −0\.5 → \+0 \/ −0\.3 ×/);
  assert.deepEqual(P.seen.calls.slice(mark), ["getDrawingTemplateSandbox", "applyDrawingTemplateOps"], "a Base sandbox asks for no catch, no render, no reference");
  // The rule row by hand opens on a Base sandbox as on a type's (the Base carries rules too).
  await press("+ Rule");
  assert.match(text(host.querySelector(".dtpl-hand")), /^Name Takes .*Across from .*Up from .*Apply Cancel$/);
  await press("Cancel", host.querySelector(".dtpl-hand"));
  await press("Decide…");
  assert.match(head(), /^← Base Base · "outline tighter" → v4 0 of 3 Save v4… Back to sandbox Discard$/);
  const groups = () => slot().querySelectorAll("tr.dtpl-pv-group").map(text);
  assert.equal(groups().length, 2);
  assert.match(groups()[0], /^▼ Side panel · 2 rows/);
  assert.match(groups()[1], /^▼ No part type · 1 row/);
  // Cancelled before anything was drawn: nothing is previewed, the rest can be asked for.
  await press("Cancel");
  assert.match(text(slot()), /Not previewed \(3\)/);
  assert.equal(slot().classList.contains("is-muted"), false, "nothing was drawn on other rules");
  assert.equal(btn("Save v4…").disabled, true); assert.equal(btn("Save v4…").title, "Preview first");
  await press("Preview the rest");
  assert.match(text(slot()), /\[Preview: Waiting for the worker\] Cancel/);
  await work(); await work(); await work();
  await timers.turn(); await P.settle();
  assert.match(head(), /3 of 3 · 3 PASS Save v4…/);
  // A group folds and unfolds on its line.
  await slot().querySelector("tr.dtpl-pv-group").click(); await P.settle();
  assert.match(groups()[0], /^▶ Side panel/);
  assert.equal(slot().querySelectorAll("tbody tr").length, 3, "the folded group shows its line only");
  await press("Save v4…");
  m = modal();
  assert.equal(text(m.querySelector(".viewer-title")), "Save Base v4");
  assert.deepEqual(m.querySelectorAll("dt").map(text), ["Base", "Changes", "Previewed", "Verify", "Drafts", "Released", "Types", "Request"]);
  assert.equal(text(m.querySelectorAll("dd")[6]), "1 · each to its next version");
  await press("Save v4", m);
  assert.equal(P.state.view, "base");
  assert.match(text(host), /Version v4/);
  const t1v3 = T("drawing_spec_versions").find((v) => v.name === "side_panel" && v.version === 3);
  assert.equal(t1v3.note, "Base v3 → v4", "the type moved in the same act");
  // The other sandbox of the type (Restore v1) now reads Behind in the menu.
  await P.dtplOpenType("T1"); await P.settle();
  assert.match(text(host), /Version v3 · Base v4/);
  await press("Sandbox ▾ 2");
  assert.match(text(host.querySelector(".dtpl-menu")), /Restore v1 Behind /);

  // ---- leaving the page stops the poll and the viewers ----------------------------
  P.dtplStop();
  assert.equal(P.timer(), null); assert.equal(P.viewersOpen(), 0);
});

// ---- with canned answers: what the register above cannot reach (more than twelve rows, a seed, refusals) ----
/** A page over answers the test writes: `answers[action](body)` → the answer, or { status, error }. */
function cannedPage(answers) {
  const dom = makeDom(), timers = makeTimers();
  const asked = [];
  const call = async (action, body) => {
    asked.push([action, body]);
    const f = answers[action];
    assert.ok(f, `the page asked for ${action}`);
    const r = await f(body);
    return { status: 200, ...r };
  };
  const P = mountPage({ call, dom, timers, dims: () => [] });
  const btn = (label, root = P.host) => { const b = dom.find(root, "button", label)[0]; assert.ok(b, `no button "${label}" in: ${dom.text(root).slice(0, 300)}`); return b; };
  return { P, dom, timers, asked, btn, text: dom.text, modal: () => P.modals.filter((m) => m.isConnected).at(-1) };
}
const sandboxOf = (over = {}) => ({
  id: "S1", part_type_id: "T1", level: "type", name: "many rows", state: "put_forward", rev: 4, by_label: "MQ", created_at: "2026-11-28T09:00:00Z", updated_at: "2026-11-28T09:30:00Z",
  operations: [], body: { rules: [], edges: {} }, body_sha256: "a".repeat(64), changes: ["+ Lower pair"], try_component_ids: [], base_version_id: "v3", started_from_version_id: null,
  origin: "page", base: { version_id: "v3", version: 3, label: "Base v3" }, behind: null, decide_refusal: null, target: { label: "Side panel v2 · Base v3", version: 2, from: "v1" }, ...over,
});
const pageOf = (sandbox) => ({ sandbox, part_type: { id: "T1", name: "Side panel" }, parts: [], catch: { item_id: "c", status: "failed", error: "none" }, marks: [], renders: [], saved: null, counts: { renders: 7 } });

test("more than twelve rows: the ticks are the server's sample, the button names the time, a sample is sent as only", async () => {
  const rows = Array.from({ length: 14 }, (_, i) => ({
    key: i < 10 ? `d:${i}` : `p:${i}`, item_id: null, part_type_id: "T1", part_number: `RR-${i}`, name: `Part ${i}`, cad_revision: "B", drawing_number: i < 10 ? `RR-D-2026-${String(i).padStart(8, "0")}` : null,
    issue: i < 10 ? "A" : null, issue_status: i < 10 ? "draft" : null, on_label: i < 10 ? "Side panel v1 · Base v3" : null, kind: i < 10 ? "drawing" : "part",
    dimensions: { before: null, after: null }, effect: i === 13 ? [{ text: "No CAD", tone: "warn" }] : [], verdict: null, verify: i === 13 ? "Skipped" : "Not previewed",
    state: i === 13 ? "skipped" : "not_previewed", reason: i === 13 ? "No CAD" : null, no_difference: null, sampled: false, is_reference: i === 0,
  }));
  const counts = RJC.previewCounts(rows);
  const preview = (over = {}) => ({ sandbox: sandboxOf(), target: sandboxOf().target, changes: ["+ Lower pair"], counts, summary_line: "0 of 14", warn: true, estimate_seconds: 0, ask: true,
    groups: null, rows, stale: false, sample: rows.filter((r) => r.state !== "skipped").map((r) => r.key), save: { allowed: false, why: "Preview first" }, ...over });
  const { P, text, btn, asked, dom } = cannedPage({
    getDrawingTemplateSandbox: () => pageOf(sandboxOf()),
    getDrawingTemplatePreview: () => preview(),
    getDrawingRenderArtifacts: () => ({ pngs: [] }),
    requestDrawingTemplatePreview: (body) => {
      const only = new Set(body.only || rows.map((r) => r.key));
      const next = rows.map((r) => (only.has(r.key) && r.state !== "skipped" ? { ...r, state: "queued", verify: null, sampled: !!body.only } : r));
      return { queued: only.size, skipped: 0, estimate_seconds: 0, preview: preview({ rows: next, counts: RJC.previewCounts(next), save: { allowed: false, why: "The preview is still running" } }) };
    },
  });
  await P.dtplOpenSandbox("S1"); await P.settle();
  const slot = P.host.querySelector(".dtpl-pv");
  const bulk = () => text(slot.querySelector(".cs-bulk"));
  // 9 drawings + 4 parts can be drawn (one row is Skipped): 9 × 22 s + 4 × 12 s… the page's minutes are render-job-core's.
  const can = rows.filter((r) => r.state !== "skipped");
  const mins = (list) => RJC.previewMinutes(RJC.previewEstimateSeconds(list.map((r) => ({ ...r, skip: null }))));
  assert.equal(bulk(), `13 selected Preview on 13 · ${mins(can)} min All Clear`);
  assert.equal(P.dtplPvMinutes(can), mins(can));
  assert.deepEqual({ ...P.DTPL_PV_SECONDS }, { ...RJC.PREVIEW_SECONDS });
  const ticks = slot.querySelectorAll("input.dtpl-pick");
  assert.equal(ticks.length, 14, "a tick on every row");
  assert.equal(ticks.filter((t) => t.checked).length, 13);
  assert.equal(ticks[13].disabled, true, "a row that cannot be drawn cannot be ticked");
  assert.match(text(slot), /Skipped \(1\)/);
  assert.match(text(slot.querySelectorAll("tbody tr")[13]), /No CAD Skipped$/, "the reason in Effect, Skipped in Verify");
  // Clear, then two rows: the time follows the ticks.
  await btn("Clear").click(); await P.settle();
  assert.equal(bulk(), "0 selected Preview on 0 · 1 min All Clear");
  assert.equal(btn("Preview on 0 · 1 min").disabled, true);
  for (const i of [0, 12]) { const t = slot.querySelectorAll("input.dtpl-pick")[i]; t.checked = true; await t.fire("change"); }
  await P.settle();
  assert.equal(bulk(), `2 selected Preview on 2 · ${mins([rows[0], rows[12]])} min All Clear`);
  await btn(`Preview on 2 · ${mins([rows[0], rows[12]])} min`).click(); await P.settle();
  const sent = asked.filter(([a]) => a === "requestDrawingTemplatePreview").at(-1)[1];
  assert.deepEqual([sent.id, sent.rev, sent.only], ["S1", 4, ["d:0", "p:12"]]);
  assert.equal(slot.querySelector(".cs-bulk"), null, "the sample bar leaves once rows are queued");
  assert.match(text(slot), /\[Preview: Waiting for the worker\] Cancel/);
  assert.equal(dom.find(slot, "span", "[Preview: Queued]").length, 2, "a bar on each queued row");
});

test("a seed: what a rule cannot say is listed under the changes; Discard names the renders it removes", async () => {
  const sb = sandboxOf({ state: "sandbox", origin: "drawing", changes: ["+ Ø5 c/c 32"], target: { label: "Side panel v1 · Base v3", version: 1, from: null } });
  const { P, text, btn, modal, asked } = cannedPage({
    getDrawingTemplateSandbox: () => pageOf(sb),
    getDrawingRenderArtifacts: () => ({ pngs: [] }),
    discardDrawingTemplateChange: () => ({ ok: true, renders: 7 }),
    getDrawingTemplate: () => ({ level: "type", base: { version: 3 }, part_type: { id: "T1", name: "Side panel" }, history: [], parts: [], drawings: [], sandboxes: [], rules: [], edges: [] }),
  });
  await P.dtplOpenSandbox("S1", { dropped: [{ what: "Edge names", why: "an edge is named by its word" }, { what: "Ø8 at one place", why: "one hole by coordinate" }] }); await P.settle();
  assert.match(text(P.host.querySelector(".drawing-rail")), /Change \(1\) \+ Ø5 c\/c 32 × Not carried \(2\) Edge names · an edge is named by its word Ø8 at one place · one hole by coordinate Marks/);
  await btn("Discard").click(); await P.settle();
  const m = modal();
  assert.deepEqual(m.querySelectorAll("dt").map(text), ["Changes", "Marks", "Renders", "Started"]);
  assert.equal(text(m.querySelectorAll("dd")[2]), "7");
  await btn("Discard", m).click(); await P.settle();
  assert.deepEqual(asked.filter(([a]) => a === "discardDrawingTemplateChange").map(([, b]) => b), [{ id: "S1", rev: 4 }]);
  assert.equal(P.state.view, "type");
});

test("Save: a refusal stands where the button would; overrides of removed rules are dropped first; a 409 closes, says why and reads again", async () => {
  const rows = [{ key: "d:1", item_id: "i1", part_type_id: "T1", part_number: "RR-1", name: "Left", cad_revision: "B", drawing_number: "RR-D-1", issue: "A", issue_status: "draft", on_label: "Base v3", kind: "drawing",
    dimensions: { before: 5, after: 5 }, effect: [{ text: "No difference", tone: "muted" }, { text: "kept by this drawing 1", tone: "", title: "Ø5 at (37, 58.5) · c/c 32" }], verdict: "pass", verify: "PASS", state: "fresh", reason: null, no_difference: true, sampled: false, is_reference: false }];
  const sb = sandboxOf({ level: "base", part_type_id: null, name: "one rule fewer", target: { label: "Base v4", version: 4, from: "v3" } });
  const preview = { sandbox: sb, target: sb.target, changes: ["− Top fixing"], counts: RJC.previewCounts(rows), summary_line: "1 of 1 · 1 PASS", warn: false, estimate_seconds: 0, ask: false,
    groups: [{ part_type_id: "T1", name: "Side panel", rows: 1, previewed: 1, fail: 0, line: "1 row · no difference", warn: false }], rows, stale: false, sample: ["d:1"], save: { allowed: true, why: null } };
  let facts = { title: "Save Base v4", word: "Base", rule_set: "Base v3 → v4", changes: ["− Top fixing"], previewed: "1 of 1 · 1 drawing · 0 parts without a drawing", previewed_warn: false, verify: "1 PASS", verify_warn: false,
    drafts: "1 · v4 available", released: "0", request: "", restored: "v2", refusal: null, refusal_reason: null, confirm: null,
    fan_out: [{ part_type_id: "T1", name: "Side panel", from: "v2", to: "v3" }], dropped_overrides: [{ part_type_id: "T1", type: "Side panel", rule_id: "r_topfixing", rule: "Top fixing" }], version: 4, rev: 4 };
  let save = () => ({ status: 409, error: "Preview again", reason: "The Base has a newer version" });
  const { P, text, btn, modal, asked, dom } = cannedPage({
    getDrawingTemplateSandbox: () => ({ ...pageOf(sb), part_type: null }),
    getDrawingTemplatePreview: () => preview,
    previewDrawingTemplateSave: () => facts,
    saveDrawingTemplateChange: (b) => save(b),
    listPartTypes: () => ({ part_types: [] }),
    getDrawingTemplate: () => ({ level: "base", base: { version: 4 }, lines: {}, history: [], sandboxes: [], types: [] }),
  });
  await P.dtplOpenSandbox("S1"); await P.settle();
  const slot = P.host.querySelector(".dtpl-pv");
  // A group whose every row reads no difference starts folded; "kept by this drawing" carries its values on hover.
  assert.deepEqual(slot.querySelectorAll("tbody tr").map(text), ["▶ Side panel · 1 row · no difference"]);
  await slot.querySelector("tr.dtpl-pv-group").click(); await P.settle();
  assert.equal(text(slot.querySelectorAll("tbody tr")[1]), "▶ RR-1 Left B …RR-D-1 A draft Base v3 5 → 5 No difference · kept by this drawing 1 PASS");
  assert.equal(dom.find(slot, "span", "kept by this drawing 1")[0].title, "Ø5 at (37, 58.5) · c/c 32");
  assert.equal(dom.find(slot, "span", "No difference")[0].className, "muted");
  await btn("Save v4…").click(); await P.settle();
  let m = modal();
  assert.deepEqual(m.querySelectorAll("dt").map(text), ["Base", "Changes", "Previewed", "Verify", "Drafts", "Released", "Restored from", "Types", "Request"]);
  assert.match(text(m), /Overrides of removed rules \(1\) Side panel · Top fixing Drop/);
  assert.equal(btn("Save v4", m).disabled, true, "off until the override is dropped");
  await btn("Drop", m).click(); await P.settle();
  assert.equal(btn("Save v4", m).disabled, false);
  await btn("Save v4", m).click(); await P.settle();
  assert.deepEqual(asked.filter(([a]) => a === "saveDrawingTemplateChange").at(-1)[1], { id: "S1", rev: 4, request: "", drop: [{ part_type_id: "T1", rule_id: "r_topfixing" }] });
  assert.equal(m.isConnected, false, "a 409 closes the modal");
  assert.match(text(P.host), /Preview again · The Base has a newer version/, "and says why on the page");
  assert.ok(asked.filter(([a]) => a === "getDrawingTemplateSandbox").length >= 2, "and the sandbox is read again");
  // The server's own refusal: no Save button, the words where it would be.
  facts = { ...facts, refusal: "Preview again", refusal_reason: "The Base has a newer version", dropped_overrides: [] };
  await btn("Save v4…").click(); await P.settle();
  m = modal();
  assert.match(text(m), /Preview again · The Base has a newer version Cancel$/);
  assert.equal(dom.find(m, "button", "Save v4").length, 0);
  m.remove();
  // "No change": nothing was written, the modal says so and stays.
  facts = { ...facts, refusal: null, refusal_reason: null };
  save = () => ({ no_change: true });
  await btn("Save v4…").click(); await P.settle();
  m = modal();
  await btn("Save v4", m).click(); await P.settle();
  assert.equal(m.isConnected, true);
  assert.match(text(m), /No change$/);
  assert.equal(dom.find(m, "button", "Save v4").length, 0);
});

test("no worker takes a row: the bar ends No worker after the idle limit and the poll stops; a second session's edit mutes the rows", async () => {
  const mk = (state) => [{ key: "d:1", item_id: state === "queued" ? null : "i1", part_type_id: "T1", part_number: "RR-1", name: "Left", cad_revision: "B", drawing_number: "RR-D-1", issue: "A", issue_status: "draft", on_label: "Base v3", kind: "drawing",
    dimensions: { before: state === "queued" ? null : 5, after: state === "queued" ? null : 5 }, effect: [], verdict: state === "queued" ? null : "pass", verify: state === "queued" ? null : "PASS", state, reason: null, no_difference: state === "queued" ? null : false, sampled: false, is_reference: false }];
  let sb = sandboxOf();
  let rows = mk("queued");
  let why = "The preview is still running";
  const { P, text, btn, timers, dom } = cannedPage({
    getDrawingTemplateSandbox: () => pageOf(sb),
    getDrawingRenderArtifacts: () => ({ pngs: [] }),
    getDrawingTemplatePreview: () => ({ sandbox: sb, target: sb.target, changes: sb.changes, counts: RJC.previewCounts(rows), summary_line: "0 of 1", warn: true, estimate_seconds: 0, ask: false, groups: null, rows, stale: rows[0].state === "stale", sample: ["d:1"], save: { allowed: why === null, why } }),
  });
  await P.dtplOpenSandbox("S1"); await P.settle();
  const slot = () => P.host.querySelector(".dtpl-pv");
  assert.match(text(slot()), /\[Preview: Waiting for the worker\] Cancel/);
  let turns = 0;
  while (P.timer() && turns < 60) { await timers.turn(); await P.settle(); turns++; }
  assert.equal(turns, 40, "forty polls with no worker on any row");
  assert.match(text(slot()), /\[Preview: No worker\] Cancel/, "the bar says so; Cancel is still there for the queued rows");
  assert.equal(P.timer(), null, "the poll stopped");
  assert.match(text(slot()), /\[Preview: Queued\]/, "the row is still queued");
  // Opened again later: a worker has drawn it meanwhile.
  rows = mk("fresh"); why = null;
  await P.dtplOpenSandbox("S1"); await P.settle();
  assert.equal(btn("Save v2…").disabled, false);
  assert.doesNotMatch(text(slot()), /No worker|Cancel/);
  // Another session adds an operation: the next read carries a newer sandbox and stale rows (live proof 15's page side).
  sb = sandboxOf({ rev: 5, body_sha256: "b".repeat(64), changes: ["+ Lower pair", "+ Top fixing"] });
  rows = mk("stale"); why = "Changed after the preview";
  await P.dtplOpenSandbox("S1", { keep: true }); await P.settle();
  assert.equal(slot().classList.contains("is-muted"), true);
  assert.equal(dom.find(P.host, "button", "Save v2…").length, 0);
  assert.ok(btn("Preview again"));
  assert.match(text(P.host.querySelector(".drawing-rail")), /Change \(2\)/, "the page holds the other session's change");
});

// ---- the page on the real portal-api again, one stuck state a test ----------
/** The fixture's register, the page on it, a worker; `gateOn` names an action the test can hold in flight. */
async function livePage({ gateOn = null, before = null } = {}) {
  const made = makeDb();
  const real = await loadPortalApi(made.db, { role: "rushroom", uid: "u1", email: "mq@rushroom.se", org: ORG });
  await seed(made);
  if (before) await before(made);
  const held = { gate: null, sent: 0 };
  const call = async (action, body) => {
    if (action === gateOn) { held.sent++; if (held.gate) await held.gate; }
    return real(action, body);
  };
  const dom = makeDom(), timers = makeTimers();
  const { text, find } = dom;
  const P = mountPage({ call, dom, timers, dims: (url) => { const p = [...made.files.keys()].find((k) => String(url).includes(k)); return p ? JSON.parse(made.files.get(p)) : []; } });
  const host = P.host;
  const btn = (label, root = host) => { const b = find(root, "button", label)[0]; assert.ok(b, `no button "${label}" in: ${text(root).slice(0, 400)}`); return b; };
  const ok = async (action, body) => { const r = await real(action, body); assert.equal(r.status, 200, `${action}: ${r.status} ${r.error}`); return r; };
  const open = async (create, ops) => {
    let sb = (await ok("createDrawingTemplateSandbox", create)).sandbox;
    sb = (await ok("applyDrawingTemplateOps", { id: sb.id, rev: sb.rev, ops })).sandbox;
    await P.dtplOpenSandbox(sb.id); await P.settle();
    return sb;
  };
  return {
    ...made, P, host, text, find, btn, ok, open, timers, held, work: makeWorker(real, made.files),
    press: async (label, root = host) => { await btn(label, root).click(); await P.settle(); },
    head: () => text(host.querySelector(".dtpl-sb-head")), slot: () => host.querySelector(".dtpl-pv"),
    rows: () => host.querySelector(".dtpl-pv").querySelectorAll("tbody tr").map(text),
    modal: () => P.modals.filter((m) => m.isConnected).at(-1),
    calls: (name) => P.seen.calls.filter((c) => c === name).length,
  };
}
const live = { skip: !canRunTs && "this node cannot import .ts files" };

test("a row left open across Preview again shows no pane while it is queued, and its sheets when it is drawn", live, async () => {
  const { P, T, press, open, work, timers, slot, rows, calls, host, text } = await livePage();
  await open({ part_type_id: "T1", name: "top fixing" }, [{ op: "add_rule", rule: RULE2 }, { op: "set_edge_band", edge: "front", text: "ABS 1" }]);
  await press("Decide…");
  await work(); await work();
  await timers.turn(); await P.settle();
  // Open the first row: its sheets.
  await slot().querySelectorAll("tbody tr")[0].click(); await P.settle();
  assert.match(rows()[1], /sheets × 1 .*sheets × 1 Round trip/);
  assert.equal(P.viewersOpen(), 2);
  const loads = calls("getDrawingTemplatePreviewRow");
  // An edit mutes the rows; Preview again queues them anew (another item behind the same row).
  const x = host.querySelector(".drawing-rail").querySelectorAll("button").filter((b) => text(b) === "×")[1];
  await x.click(); await P.settle();
  await press("Preview again");
  assert.deepEqual(rows(), [
    "RR-2 Side Panel Right B …X4VLYLQY A draft Base v3 — [Preview: Queued]",
    "RR-1 Side Panel Left Reference B — — — — [Preview: Queued]",
  ], "no pane under a queued row");
  assert.equal(P.viewersOpen(), 0, "the kept pane was let go");
  assert.equal(calls("getDrawingTemplatePreviewRow"), loads, "nothing was loaded for a row that has no sheets yet");
  assert.doesNotMatch(text(slot()), /No sheets/);
  // Drawn: the row is still the open one, and the pane is loaded for the finished item.
  await work(); await work();
  await timers.turn(); await P.settle();
  assert.match(rows()[0], /^▼ RR-2 .* PASS$/);
  assert.match(rows()[1], /sheets × 1 .*sheets × 1 Round trip 5 · 0 mismatches/);
  assert.equal(calls("getDrawingTemplatePreviewRow"), loads + 1, "one load, of the new item");
  assert.equal(T("drawing_template_items").filter((i) => i.purpose === "preview" && i.status === "done").length, 4);
  P.dtplStop();
});

test("Back to sandbox keeps its busy state through a poll: the same button, off, its bar beside it, one call", live, async () => {
  const { P, press, open, work, timers, btn, head, held, host, text } = await livePage({ gateOn: "returnDrawingTemplateSandbox" });
  await open({ part_type_id: "T1", name: "pins as pairs" }, [{ op: "add_rule", rule: RULE }]);
  await press("Decide…");
  let release; held.gate = new Promise((r) => { release = r; });
  const b1 = btn("Back to sandbox");
  const p1 = b1.click();
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  assert.equal(b1.disabled, true);
  assert.match(head(), /Back to sandbox \[Back to sandbox\] Discard$/, "the bar beside the button");
  // The worker finishes a row and the poll reads it while the call is in flight.
  await work();
  await timers.turn();
  for (let i = 0; i < 60; i++) await new Promise((r) => setImmediate(r));
  const b2 = btn("Back to sandbox");
  assert.equal(b2, b1, "the head was not swapped from under the button");
  assert.deepEqual([b2.disabled, b2.isConnected, !!b2.__drBusy], [true, true, true]);
  assert.match(head(), /1 of 2 · 1 PASS Save v1… Back to sandbox \[Back to sandbox\] Discard$/, "the summary moved in place, the bar stayed");
  await b2.click();          // a second press does nothing: the button is off
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  assert.equal(held.sent, 1, "one call was sent");
  release(); held.gate = null;
  await p1; await P.settle();
  assert.equal(P.sandbox().sb.state, "sandbox");
  assert.equal(held.sent, 1);
  assert.doesNotMatch(text(host), /changed meanwhile|not put forward/, "no error over a page that did go back");
  assert.match(head(), /Sandbox "pins as pairs" Render Decide… Rename Discard$/, "the head is painted again once the call has answered");
  P.dtplStop();
});

test("a preview whose every row is Skipped: Save is on, and asks for the name", live, async () => {
  const { P, T, press, open, head, btn, modal, rows, text } = await livePage({ before: async ({ T }) => {
    const org = (r) => ({ organization_id: ORG, ...r });
    T("part_types").push(org({ id: "T2", key: "door", name: "Door", sort_order: 20, retired_at: null }));
    T("bom_components").push(org({ id: "c5", part_number: "RR-5", name: "Door S", type: "part", part_type_id: "T2" }));
    T("drawings").push(org({ id: "d5", drawing_number: "RR-D-202611-DOOR0001", title: "Door S", owner_component_id: "c5", current_revision_id: "r5", spec_patch_id: null, render_spec: "flat_panel" }));
    T("drawing_revisions").push(org({ id: "r5", drawing_id: "d5", revision: "A", status: "draft", source_cad_file_id: "gone", source_sha256: "5".repeat(64), spec_version_id: "v3", render_job_id: null, created_at: "2026-11-28T09:00:00Z" }));
  } });
  await open({ part_type_id: "T2", name: "bands" }, [{ op: "set_edge_band", edge: "front", text: "EB 1" }]);
  await press("Decide…");
  assert.deepEqual(rows(), ["RR-5 Door S — …DOOR0001 A draft Base v3 — CAD file of Issue A is gone Skipped"]);
  assert.match(head(), /0 of 1 Save v1… Back to sandbox Discard$/);
  assert.deepEqual([btn("Save v1…").disabled, btn("Save v1…").title], [false, ""], "not held on a preview that cannot be made");
  await press("Save v1…");
  const m = modal();
  assert.match(text(m), /0 of 1 previewed/);
  assert.match(text(m), /Type Door to confirm Cancel Save v1$/);
  assert.equal(btn("Save v1", m).disabled, true);
  const typed = m.querySelectorAll("input").at(-1);
  typed.value = "Door"; await typed.fire("input");
  await press("Save v1", m);
  assert.equal(m.isConnected, false);
  const v = T("drawing_spec_versions").find((x) => x.name === "door");
  assert.deepEqual([v.version, v.coverage.previewed, v.coverage.rows, v.coverage.skipped], [1, 0, 1, 1]);
  P.dtplStop();
});

test("Preview again sends what the ticks hold, never an older sample", async () => {
  // Fourteen rows, all drawn on other content (an edit after a whole run); two still carry an old sample's flag.
  const rows = Array.from({ length: 14 }, (_, i) => ({
    key: i < 10 ? `d:${i}` : `p:${i}`, item_id: `it${i}`, part_type_id: "T1", part_number: `RR-${i}`, name: `Part ${i}`, cad_revision: "B", drawing_number: i < 10 ? `RR-D-2026-${String(i).padStart(8, "0")}` : null,
    issue: i < 10 ? "A" : null, issue_status: i < 10 ? "draft" : null, on_label: i < 10 ? "Side panel v1 · Base v3" : null, kind: i < 10 ? "drawing" : "part",
    dimensions: { before: 5, after: 5 }, effect: [], verdict: "pass", verify: "PASS", state: "stale", reason: null, no_difference: null, sampled: i === 2 || i === 11, is_reference: i === 0,
  }));
  const preview = (list) => ({ sandbox: sandboxOf(), target: sandboxOf().target, changes: ["+ Lower pair"], counts: RJC.previewCounts(list), summary_line: "0 of 14", warn: true, estimate_seconds: 0, ask: true,
    groups: null, rows: list, stale: true, sample: list.map((r) => r.key), save: { allowed: false, why: "Changed after the preview" } });
  const { P, btn, asked, text } = cannedPage({
    getDrawingTemplateSandbox: () => pageOf(sandboxOf()),
    getDrawingTemplatePreview: () => preview(rows),
    getDrawingRenderArtifacts: () => ({ pngs: [] }),
    requestDrawingTemplatePreview: () => ({ queued: 14, skipped: 0, estimate_seconds: 0, preview: preview(rows.map((r) => ({ ...r, state: "queued", sampled: false }))) }),
  });
  await P.dtplOpenSandbox("S1"); await P.settle();
  const slot = P.host.querySelector(".dtpl-pv");
  // The ticks open on what the server says was asked; the engineer takes All.
  assert.match(text(slot.querySelector(".cs-bulk")), /^2 selected /);
  await btn("All").click(); await P.settle();
  assert.match(text(slot.querySelector(".cs-bulk")), /^14 selected /);
  // The head's own button asks what the bar beside it says.
  await btn("Preview again").click(); await P.settle();
  const sent = asked.filter(([a]) => a === "requestDrawingTemplatePreview").at(-1)[1];
  assert.deepEqual([sent.id, sent.rev, "only" in sent, "rest" in sent], ["S1", 4, false, false], "every row: no two-row sample from two runs ago");
  P.dtplStop();
});

test("the page, run: the Base sandbox's House style row — one Set, the ops in an order that holds, the shared words on a refusal, the Base page's line",
  { skip: !canRunTs && "this node cannot import .ts files" }, async () => {
  const { db, T, files, now } = makeDb();
  const call = await loadPortalApi(db, { role: "rushroom", uid: "u1", email: "mq@rushroom.se", org: ORG });
  await seed({ T, now });
  const dom = makeDom();
  const timers = makeTimers();
  const { text, find } = dom;
  const P = mountPage({ call, dom, timers, dims: () => [] });
  const host = P.host;
  const ok = async (action, body) => { const r = await call(action, body); assert.equal(r.status, 200, `${action}: ${r.status} ${r.error}`); return r; };
  // The Base page: the line after Sheets, read only, the defaults while the Base has no style.
  await P.dtplOpenBase(); await P.settle();
  assert.match(text(host.querySelector(".dtpl-lines")), /Sheets .* House style arrow 5 · text 6\.2 pt · lines 0\.55 \/ 0\.25 \/ 0\.25 pt Edges /);
  const bs = (await ok("createDrawingTemplateSandbox", { base: true, name: "house style" })).sandbox;
  await P.dtplOpenSandbox(bs.id); await P.settle();
  const row = () => host.querySelector(".dtpl-style");
  const boxes = () => row().querySelectorAll("input");
  const set = () => find(row(), "button", "Set")[0];
  const type = async (values) => { const b = boxes(); for (const [i, v] of Object.entries(values)) { b[i].value = v; await b[i].fire("input"); } };
  // One row: labels outside the boxes, the effective values, Set off until a box moves; the 3D cover select (v505) last.
  assert.equal(text(row()), "Arrow Text Visible Thin Hidden 3D cover Off Inside face Outside face Set");
  assert.deepEqual(boxes().map((b) => b.value), ["5", "6.2", "0.55", "0.25", "0.25"]);
  assert.equal(set().disabled, true);
  await type({ 0: "5.0" });
  assert.equal(set().disabled, true, "the same number is no change");
  await type({ 0: "x" });
  assert.equal(set().disabled, true, "a box that is not a number");
  for (const v of ["0x8", "1e1", "8e0", "0b11", ".8", "8."]) {
    await type({ 0: v });
    assert.equal(set().disabled, true, `${v}: decimal digits only, as the box shows them`);
  }
  await type({ 0: "7,5" });
  assert.equal(set().disabled, false, "a decimal comma reads as a point");
  // Arrow 8 and a heavier outline with heavier thin lines: one Set, one apply, the outline first.
  await type({ 0: "8", 2: "1", 3: "0.5" });
  assert.equal(set().disabled, false);
  const mark = P.seen.calls.length;
  await set().click(); await P.settle();
  assert.deepEqual(P.seen.calls.slice(mark).filter((c) => c === "applyDrawingTemplateOps"), ["applyDrawingTemplateOps"], "one apply");
  assert.deepEqual(P.sandbox().sb.body.style, { arrow: 8, line_thin: 0.5, line_visible: 1 });
  assert.match(text(host.querySelector(".drawing-rail")), /Change \(3\) House style: Visible 0\.55 → 1 × House style: Arrow 5 → 8 × House style: Thin 0\.25 → 0\.5 ×/);
  assert.deepEqual(boxes().map((b) => b.value), ["8", "6.2", "1", "0.5", "0.25"], "the row shows the sandbox's values");
  // A lighter outline with lighter thin lines: the thin lines first, so each step holds.
  await type({ 2: "0.4", 3: "0.3" });
  await set().click(); await P.settle();
  assert.deepEqual(P.sandbox().sb.body.style, { arrow: 8, line_thin: 0.3, line_visible: 0.4 });
  // Out of bounds: the server's shared words where an apply's error shows; nothing moves.
  await type({ 0: "12" });
  await set().click(); await P.settle();
  assert.match(text(host), /style: arrow 12 is outside 3–10 pt/);
  assert.deepEqual(P.sandbox().sb.body.style, { arrow: 8, line_thin: 0.3, line_visible: 0.4 });
  assert.ok(P.seen.bars.some((b) => b.label === "Set"), "the Set button carries a progress bar");
  // Back to the defaults by value: the style key goes.
  await type({ 0: "5", 2: "0.55", 3: "0.25" });
  await set().click(); await P.settle();
  assert.equal(P.sandbox().sb.body.style, undefined);
  // The 3D cover (COVER3D C1): Off by default; Inside face through the same Set; Off again drops the key.
  const cover = () => row().querySelectorAll("select")[0];
  assert.equal(cover().value, "off");
  assert.equal(set().disabled, true);
  cover().value = "inside"; await cover().fire("change");
  assert.equal(set().disabled, false);
  await set().click(); await P.settle();
  assert.deepEqual(P.sandbox().sb.body.style, { cover_3d: "inside" });
  assert.match(text(host.querySelector(".drawing-rail")), /House style: 3D cover Off → Inside face ×/);
  assert.equal(cover().value, "inside", "the row shows the sandbox's choice");
  cover().value = "off"; await cover().fire("change");
  await set().click(); await P.settle();
  assert.equal(P.sandbox().sb.body.style, undefined, "Off is sent as null: the key goes");
});

test("the page, run: the Base sandbox's House style words row — labels are the default words, one Set, dotted keys, null back to the default, a numeric Set keeps the words",
  { skip: !canRunTs && "this node cannot import .ts files" }, async () => {
  const { db, T, files, now } = makeDb();
  const call = await loadPortalApi(db, { role: "rushroom", uid: "u1", email: "mq@rushroom.se", org: ORG });
  await seed({ T, now });
  const dom = makeDom();
  const timers = makeTimers();
  const { text, find } = dom;
  const P = mountPage({ call, dom, timers, dims: () => [] });
  const host = P.host;
  const ok = async (action, body) => { const r = await call(action, body); assert.equal(r.status, 200, `${action}: ${r.status} ${r.error}`); return r; };
  const bs = (await ok("createDrawingTemplateSandbox", { base: true, name: "words" })).sandbox;
  await P.dtplOpenSandbox(bs.id); await P.settle();
  const rows = () => host.querySelectorAll(".dtpl-style");
  const row = () => rows()[1];
  const boxes = () => row().querySelectorAll("input");
  const set = () => find(row(), "button", "Set")[0];
  const type = async (values) => { const b = boxes(); for (const [i, v] of Object.entries(values)) { b[i].value = v; await b[i].fire("input"); } };
  assert.equal(rows().length, 2, "the numeric row, then the words row");
  assert.equal(text(row()), "depth groove interrupted see sheet through c/c count 4x 4× Set");
  assert.deepEqual(boxes().map((b) => b.value), ["depth", "groove", "interrupted", "see sheet", "through", "c/c"]);
  const count = () => row().querySelectorAll("select")[0];
  assert.equal(count().value, "x", "count is a select, 4x by default");
  assert.equal(set().disabled, true);
  await type({ 0: " depth " });
  assert.equal(set().disabled, true, "the same word, trimmed, is no change");
  await type({ 1: "" });
  assert.equal(set().disabled, true, "emptying a box that shows its default word is no change");
  await type({ 1: "groove" });
  // depth → d and see sheet → s.: one Set, one apply, the ops in id order.
  await type({ 0: "d", 3: "s." });
  assert.equal(set().disabled, false);
  const mark = P.seen.calls.length;
  await set().click(); await P.settle();
  assert.deepEqual(P.seen.calls.slice(mark).filter((c) => c === "applyDrawingTemplateOps"), ["applyDrawingTemplateOps"], "one apply");
  assert.deepEqual(P.sandbox().sb.body.style, { words: { depth: "d", see_sheet: "s." } });
  assert.match(text(host.querySelector(".drawing-rail")), /Change \(2\) House style: depth → d × House style: see sheet → s\. ×/);
  assert.deepEqual(boxes().map((b) => b.value), ["d", "groove", "interrupted", "s.", "through", "c/c"], "the row shows the sandbox's words");
  assert.ok(P.seen.bars.some((b) => b.label === "Set"), "the Set button carries a progress bar");
  // A refused word: the server's shared words where an apply's error shows; nothing moves.
  await type({ 1: "grooves" });
  await set().click(); await P.settle();
  assert.match(text(host), /style: words\.groove is longer than groove \(at most 6 characters\)/);
  assert.deepEqual(P.sandbox().sb.body.style, { words: { depth: "d", see_sheet: "s." } });
  // A numeric Set keeps the words.
  const nb = () => rows()[0].querySelectorAll("input");
  nb()[0].value = "8"; await nb()[0].fire("input");
  await find(rows()[0], "button", "Set")[0].click(); await P.settle();
  assert.deepEqual(P.sandbox().sb.body.style, { arrow: 8, words: { depth: "d", see_sheet: "s." } });
  // Back to the default: an empty box and the default word both go as null; Enter acts as Set.
  // One Set swaps two words (depth first in id order meets see_sheet = s. on the way).
  await type({ 0: "s.", 3: "d" });
  await set().click(); await P.settle();
  assert.deepEqual(P.sandbox().sb.body.style, { arrow: 8, words: { depth: "s.", see_sheet: "d" } });
  // Back to the default: an empty box and the default word both go as null; Enter acts as Set.
  await type({ 0: "", 3: "see sheet" });
  await boxes()[0].fire("keydown", { key: "Enter" });
  await P.settle();
  assert.deepEqual(P.sandbox().sb.body.style, { arrow: 8 });
  // The count sign (STEP3 §6.4): × is sent as words.count; x, the default, goes back as null.
  count().value = "\u00D7"; await count().fire("input");
  assert.equal(set().disabled, false);
  await set().click(); await P.settle();
  assert.deepEqual(P.sandbox().sb.body.style, { arrow: 8, words: { count: "\u00D7" } });
  assert.equal(count().value, "\u00D7");
  count().value = "x"; await count().fire("input");
  await set().click(); await P.settle();
  assert.deepEqual(P.sandbox().sb.body.style, { arrow: 8 });
});

// ---- A type's edge band (the recipe prints it on the edge it names, and refuses a type without one) ----------------
test("the page, run: a type sandbox's Edge band row — a box per edge, one Set sends only the changed edges, an emptied box takes the band off", live, async () => {
  const { P, T, ok, host, text, find } = await livePage({});
  const sb = (await ok("createDrawingTemplateSandbox", { part_type_id: "T1", name: "bands" })).sandbox;
  await P.dtplOpenSandbox(sb.id); await P.settle();
  const row = () => host.querySelectorAll(".dtpl-style")[2];
  const box = (k) => row().querySelectorAll("input")[["front", "rear", "bottom", "top"].indexOf(k)];
  const set = () => find(row(), "button", "Set")[0];
  assert.equal(text(row()), "Front edge band Rear edge band Bottom edge band Top edge band Set");
  assert.deepEqual(["front", "rear", "bottom", "top"].map((k) => box(k).value), ["", "", "", ""]);
  assert.equal(set().disabled, true, "off until a box moves");
  box("front").value = "EB 1.2 R1"; await box("front").fire("input");
  box("rear").value = " EB 0.5 R0.5 "; await box("rear").fire("input");
  assert.equal(set().disabled, false);
  const mark = P.seen.calls.length;
  await set().click(); await P.settle();
  assert.deepEqual(P.seen.calls.slice(mark).filter((c) => c === "applyDrawingTemplateOps"), ["applyDrawingTemplateOps"], "one apply");
  assert.deepEqual(P.sandbox().sb.body.edge_band, { front: "EB 1.2 R1", rear: "EB 0.5 R0.5" });
  assert.deepEqual(T("drawing_template_changes").find((c) => c.id === sb.id).operations.map((o) => [o.op, o.edge, o.text]),
    [["set_edge_band", "front", "EB 1.2 R1"], ["set_edge_band", "rear", "EB 0.5 R0.5"]]);
  assert.match(text(host.querySelector(".drawing-rail")), /Edge band on the front edge: EB 1\.2 R1/);
  assert.deepEqual(["front", "rear"].map((k) => box(k).value), ["EB 1.2 R1", "EB 0.5 R0.5"], "the row shows the sandbox's bands");
  assert.equal(set().disabled, true);
  // Only the changed box is sent; emptied, the band comes off.
  box("rear").value = ""; await box("rear").fire("input");
  await set().click(); await P.settle();
  assert.deepEqual(P.sandbox().sb.body.edge_band, { front: "EB 1.2 R1" });
  assert.deepEqual(T("drawing_template_changes").find((c) => c.id === sb.id).operations.slice(-1).map((o) => [o.op, o.edge, o.text]), [["set_edge_band", "rear", null]]);
});

// ---- The 3D cover's face per part type (FACE contract F7-F8, docs/DRAWING_TEMPLATES.md "3D cover") ----------------
// The page on the real portal-api: the select in a TYPE sandbox, one apply, the Change line, the preview's Effect
// (the pump writes each side's effective cover: the Base's on/off + the type's face), ONE Save, the saved type's row.
// The worker here answers identical sheets and identical dimension lists on purpose: the cover is the only difference.
test("the page, run: a type sandbox's '3D cover face' — one row, Set, the Change line, the preview names the face, Save, the saved type", live, async () => {
  const { P, T, files, ok, host, text, find, press, timers, rows, btn, modal } = await livePage({ before: async ({ T }) => {
    // The Base has the cover on, inside face (the sha is the body's own, as a Base Save would store it).
    const v3 = T("drawing_spec_versions").find((v) => v.id === "v3");
    v3.body = { ...v3.body, style: { cover_3d: "inside" } };
    v3.body_sha256 = await SpecCore.canonicalSha(v3.body);
  } });
  const sb = (await ok("createDrawingTemplateSandbox", { part_type_id: "T1", name: "plinth face" })).sandbox;
  await P.dtplOpenSandbox(sb.id); await P.settle();
  const styleRows = () => host.querySelectorAll(".dtpl-style");
  const row = () => styleRows()[0];
  const face = () => row().querySelectorAll("select")[0];
  const set = () => find(row(), "button", "Set")[0];
  // One row, the label outside the box, no other words; a type sandbox has no House style row. The Recipe row follows it (v508),
  // then the Edge band row: a box per edge, one Set.
  assert.equal(styleRows().length, 3);
  assert.equal(text(styleRows()[2]), "Front edge band Rear edge band Bottom edge band Top edge band Set");
  assert.equal(text(styleRows()[1]), "Recipe None Plinth Removable back panel Fixed back panel Loose shelf / top panel Fixed / LED shelf Bottom panel Drawer front Universal plinth Edge-drilled shelf Door Side panel Shared side panel Drawer installation panel Set");
  assert.equal(text(row()), "3D cover face As the Base Inside face Outside face Set");
  assert.equal(face().value, "");
  assert.equal(set().disabled, true, "off until the choice moves");
  face().value = "outside"; await face().fire("change");
  assert.equal(set().disabled, false);
  face().value = ""; await face().fire("change");
  assert.equal(set().disabled, true, "back on the stored choice is no change");
  face().value = "outside"; await face().fire("change");
  const mark = P.seen.calls.length;
  await set().click(); await P.settle();
  assert.deepEqual(P.seen.calls.slice(mark).filter((c) => c === "applyDrawingTemplateOps"), ["applyDrawingTemplateOps"], "one apply");
  assert.equal(P.sandbox().sb.body.cover_3d_face, "outside");
  assert.deepEqual(T("drawing_template_changes").find((c) => c.id === sb.id).operations.map((o) => ({ op: o.op, face: o.face })), [{ op: "set_cover_face", face: "outside" }]);
  assert.match(text(host.querySelector(".drawing-rail")), /Change \(1\) 3D cover face Outside ×/);
  assert.equal(face().value, "outside", "the row shows the sandbox's choice");
  assert.ok(P.seen.bars.some((b) => b.label === "Set"), "the Set button carries a progress bar");
  assert.equal(T("drawing_spec_versions").filter((v) => v.name === "side_panel").length, 0, "Set makes no version: Save does");

  // ---- the preview: identical sheets, identical lists, and still not "no difference" ----
  await press("Decide…");
  const work = async () => {
    let job = null;
    for (let n = 0; n < 20; n++) {
      const poll = await ok("pollDrawingRenderJob", { agent: "sim" });
      job = poll.job;
      if (!job || job.mode === "preview") break;
      await ok("finishDrawingRender", { job_id: job.id, error: "no engine in this test" });
    }
    if (!job) return null;
    const prefix = `drawing-templates/items/${job.template_item_id}/renders/${job.id}/`;
    const side = (s) => ({ exit: 0, verify_ok: true, failure: null, failure_kind: null, spec_body_sha256: s.spec_body_sha256, type_body_sha256: s.type_body_sha256, patch_sha256: job.patch_sha256, sheets: 3, n: 1,
      dimension_list_sha256: "d".repeat(64), verify: { round_trip: { n: 1, mismatches: 0 }, completeness_missing: [], wall_flags: [], regression: "OK" }, unmatched_rules: [], unmatched_overrides: [], misprints: [], unlinked_rows: 0 });
    const dims = JSON.stringify([{ sheet: 2, view: "face 2", feature: "H0", kind: "pos_y", value: 10, text: "10", tol: "±0.2", entity: 0, at: { type: "hole", D: 5, axis: "Z", pos: [37, 10] }, level: "base", rule: null }]);
    const artifacts = { before: null, candidate: { pdf: `${prefix}preview.pdf`, pngs: [`${prefix}set_s1.png`], dimensions: `${prefix}dimensions.json`, entities: `${prefix}entities.json` } };
    const result = { mode: "preview", drawset_version: "sim", source_sha256: job.cad_sha256, sheets_identical: null, geometry_same: null, before: null, candidate: { ...side(job.candidate), base_default: 1, rules: [] }, artifacts };
    files.set(`${prefix}dimensions.json`, dims);
    if (job.before) {
      result.before = side(job.before);
      files.set(`${prefix}before_dimensions.json`, dims);
      artifacts.before = { pngs: [`${prefix}before_set_s1.png`], dimensions: `${prefix}before_dimensions.json` };
      result.sheets_identical = true; result.geometry_same = true;
    }
    await ok("finishDrawingRender", { job_id: job.id, source_sha256: job.cad_sha256, storage_path: artifacts.candidate.pdf, file_name: "preview.pdf", sha256: "f".repeat(64), result });
    return job;
  };
  const jobs = [await work(), await work()];
  const drawn = jobs.find((j) => j && j.before);
  assert.ok(drawn, "the drawing's row has a before side");
  // The type body reaches the worker as stored, the key in it; the Base's style rides in the spec body.
  assert.equal(JSON.parse(drawn.candidate.type_body).cover_3d_face, "outside");
  assert.equal(drawn.before.type_body ?? null, null, "the drawing is on the Base alone today");
  const want = T("drawing_template_items").find((i) => i.id === drawn.template_item_id).request.want;
  assert.deepEqual([want.before.cover, want.candidate.cover], ["inside", "outside"], "each side's effective cover: the Base's on, the type's face");
  await timers.turn(); await P.settle();
  const line = rows().find((r) => /RR-2 /.test(r));
  assert.match(line, /3D cover Inside face → Outside face/);
  assert.doesNotMatch(line, /No difference/);
  const sum = T("drawing_template_items").find((i) => i.id === drawn.template_item_id).summary;
  assert.deepEqual([sum.no_difference, sum.cover], [false, { before: "inside", after: "outside", changed: true }]);

  // ---- ONE Save makes the version; the saved type says the face ----
  await press("Save v1…");
  const m = modal();
  assert.match(text(m), /Changes 3D cover face Outside/);
  const typed = m.querySelectorAll("input").at(-1);
  if (btn("Save v1", m).disabled) { typed.value = "Side panel"; await typed.fire("input"); }
  await press("Save v1", m);
  const v1 = T("drawing_spec_versions").find((v) => v.name === "side_panel" && v.version === 1);
  assert.ok(v1, "the version exists after Save");
  assert.deepEqual(Object.keys(v1.body).sort(), ["cover_3d_face", "edges", "rules"]);
  assert.equal(v1.body.cover_3d_face, "outside");
  assert.equal(v1.body_sha256, await SpecCore.canonicalSha(v1.body));
  assert.match(text(host), /3D cover face Outside face Rules \(0\)/, "the saved type's row, between the edges and the rules");
  // A Base sandbox has "3D cover" in its House style row and no "3D cover face".
  const bs = (await ok("createDrawingTemplateSandbox", { base: true, name: "house" })).sandbox;
  await P.dtplOpenSandbox(bs.id); await P.settle();
  assert.match(text(host), /3D cover Off Inside face Outside face Set/);
  assert.doesNotMatch(text(host), /3D cover face/);
  P.dtplStop();
});
