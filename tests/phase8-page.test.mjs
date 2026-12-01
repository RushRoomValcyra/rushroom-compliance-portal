// Drawing Templates phase 8, the page RUN ("On the drawing, effectivity";
// docs/DRAWING_TEMPLATES.md §7, §8, §10.2). The pieces of assets/app.js phase 8
// touches are evaluated under node on tests/helpers/mini-dom.mjs, over the real
// el(), drBusy, bomChip and the shared cores: the Drawings tab of a type page
// and of the Base page (the Drawing Templates block), the rail's Spec group
// (between "begin/end: the Spec group (phase 8)"), the Ask slot's Type scope
// and To sandbox card (between "begin/end: the Ask thread"), the From form, the
// Unmatched list, the Render modal and the release modal's spec facts.
//
// The server is SCRIPTED here to the phase 8 contract's shapes (getDrawingTemplate
// drawings[] / chips / rebase_drafts, getDrawingSpec's template_state, part_type,
// scope_gate, rule_names, own_settings; rebaseDrawingTemplateDrafts,
// getDrawingTemplateRebase, keepDrawingType, promoteDrawingSpecOps to:"sandbox").
// The server's own answers are tested by tests/phase8-api.test.mjs.
//
// What this does NOT prove: layout, CSS, a browser, the server, the worker, the
// engine, Postgres. drProgress is stood in for (a bar is its words).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeDom, makeTimers } from "./helpers/mini-dom.mjs";
import { PHASE8_TYPE_ROWS, PHASE8_BASE_ROWS, phase8Chips, phase8Spec } from "./helpers/phase6-fixture.mjs";
import * as RulesCore from "../supabase/functions/_shared/template-rules-core.mjs";
import * as SpecCore from "../supabase/functions/_shared/drawing-spec-core.mjs";
import * as RJC from "../supabase/functions/_shared/render-job-core.mjs";

const app = readFileSync(new URL("../assets/app.js", import.meta.url), "utf8");
const grab = (name, indent = "  ") => {
  const m = new RegExp(`\\n${indent}(?:async )?function ${name}\\(`).exec(app);
  assert.ok(m, `${name} missing`);
  return app.slice(m.index, app.indexOf(`\n${indent}}\n`, m.index) + indent.length + 2);
};
const line = (name, indent = "  ") => {
  const m = app.match(new RegExp(`\\n${indent}(const ${name} = .+;)\\n`));
  assert.ok(m, `${name} missing`);
  return m[1];
};
const between = (a, b) => {
  const i = app.indexOf(a);
  assert.ok(i > 0, `${a} missing`);
  const j = app.indexOf(b, i);
  assert.ok(j > i, `${b} missing`);
  return app.slice(i, j);
};

/** A scripted portal: script[action](body) → the answer's JSON, or { status, error }. */
function makeServer(script = {}) {
  const srv = { script, calls: [], inflight: 0 };
  srv.of = (action) => srv.calls.filter((c) => c.action === action);
  srv.API = {
    getToken: () => "t",
    post: async (_token, action, body) => {
      srv.inflight++;
      try {
        srv.calls.push({ action, body: body || {} });
        const h = srv.script[action];
        const r = typeof h === "function" ? await h(body || {}) : h || {};
        if (r.status && r.status !== 200) { const e = new Error(r.error || `HTTP ${r.status}`); e.status = r.status; e.body = r; throw e; }
        return r;
      } finally { srv.inflight--; }
    },
  };
  srv.settle = async () => {
    for (let quiet = 0, n = 0; quiet < 6 && n < 2000; n++) {
      await new Promise((r) => setImmediate(r));
      quiet = srv.inflight === 0 ? quiet + 1 : 0;
    }
  };
  return srv;
}
/** drProgress stood in for: a bar is its label and its words. */
const BAR = `
    function drProgress(opts = {}) {
      const node = el("span", { class: "bar" });
      const say = (w) => { node.replaceChildren(w ? "[" + (opts.label || "") + ": " + w + "]" : "[" + (opts.label || "") + "]"); };
      say("");
      const p = { el: node, label: opts.label, state: "run", stage: (f, c, ms, w) => { p.state = "run"; say(w); }, run: () => {}, done: (w) => { p.state = "done"; if (w != null) say(w); },
        fail: (w) => { p.state = "fail"; if (w != null) say(w); }, jump: (v, ok, w) => { p.state = ok ? "done" : "fail"; say(w); }, stop: () => { p.state = "gone"; }, remove: () => { node.remove(); } };
      seen.bars.push(p);
      return p;
    }`;

// ---------------------------------------------------------------------------
// The Drawings tab: the Drawing Templates block, alive (as the phase 6 page test mounts it).
function mountTemplates({ srv, dom, timers }) {
  const { document } = dom;
  const i = app.indexOf("// ---- Drawing Templates (docs/DRAWING_TEMPLATES.md, phase 1)");
  const block = app.slice(i, app.indexOf("// Land on the first register", i));
  const seen = { bars: [], surfaces: [], modals: [], renderModals: [], subTabs: [] };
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
    let partTypes = [], _dtplLoadedAt = 1, _subTab = "drawing_templates";
    let dtplNavigate = null;
    function showSubTab(id) { _subTab = id; seen.subTabs.push(id); }
    const drawingTemplatesContentEl = el("div", {});
    document.body.appendChild(drawingTemplatesContentEl);
    ${BAR}
    const drLoading = (text) => el("div", { class: "loading" }, text);
    const drJobStage = () => null, drShowJobStage = () => {};
    async function drMountSheets() { return null; }
    const drFetchDims = async () => [];
    function openModal(title, content) {
      const dialog = el("div", { class: "viewer-dialog" }, [el("h3", { class: "viewer-title" }, title), el("div", { class: "modal-body" }, content)]);
      document.body.appendChild(dialog); seen.modals.push(dialog);
      return () => { dialog.remove(); };
    }
    const drawingStatusChip = (s) => el("span", { class: "chip" }, s);
    const actionBtn = (label, key, o = {}) => el("button", { class: "btn btn-sm", type: "button", onclick: o.onClick }, label);
    const hitRowControl = (e) => !!(e.target && (e.target.tagName === "INPUT" || e.target.tagName === "BUTTON"));
    const partTypeSelect = () => el("select", {});
    const openDrawingSurface = (id) => { seen.surfaces.push(id); };
    const drawingRenderModal = (r, preset, opts) => { seen.renderModals.push({ preset, opts }); };
    const specCore = () => window.PortalSpecCore;
    ${block}
    return { host: drawingTemplatesContentEl, dtplOpenType, dtplOpenBase, dtplStop, state: dtplState, nav: () => dtplNavigate, timer: () => _dtplRbTimer };
  `;
  const page = new Function("API", "document", "window", "setTimeout", "clearTimeout", "seen", "crypto", src)(
    srv.API, document, { PortalRulesCore: RulesCore, PortalSpecCore: SpecCore }, timers.setTimeout, timers.clearTimeout, seen, globalThis.crypto);
  return { ...page, seen };
}

const typePage = (rows = PHASE8_TYPE_ROWS) => ({
  part_type: { id: "T1", key: "side_panel", name: "Side panel", parts: rows.length, retired_at: null, reference: null, last_item: null,
    version: { id: "tv2", version: 2, base_version: 3, saved_at: "2026-11-29T08:00:00Z", by: "mq" } },
  base: { version: 3 }, parts: [], sandboxes: [], rules: [], edges: null, edge_band: [],
  history: [{ version_id: "tv2", version: 2, current: true, base_version: 3 }, { version_id: "tv1", version: 1, base_version: 3 }],
  drawings: rows, chips: phase8Chips(rows), rebase_drafts: rows.filter((r) => r.status === "draft" && r.can_rebase).length,
});
const basePage = (rows = PHASE8_BASE_ROWS) => ({
  base: { version: 4, origin: "mac", drawings: rows.length }, lines: {}, types: [{ id: "T1", name: "Side panel", version: 2 }], sandboxes: [],
  history: [{ version_id: "v4", version: 4, current: true }],
  drawings: rows, chips: phase8Chips(rows), rebase_drafts: rows.filter((r) => r.status === "draft" && r.can_rebase).length,
});

function setupTemplates(script) {
  const srv = makeServer(script);
  const dom = makeDom();
  const timers = makeTimers();
  const P = mountTemplates({ srv, dom, timers });
  const { text, find } = dom;
  const host = P.host;
  const btn = (label, root = host) => { const b = find(root, "button", label)[0]; assert.ok(b, `no button "${label}" in: ${text(root).slice(0, 600)}`); return b; };
  const press = async (label, root = host) => { await btn(label, root).click(); await srv.settle(); };
  const tab = (label) => host.querySelectorAll(".sheet-tab").find((b) => text(b).startsWith(label));
  const rowsNow = () => host.querySelector(".dtpl-dw").querySelectorAll("tbody tr");
  const rowOf = (number) => rowsNow().find((tr) => text(tr).startsWith(number));
  return { srv, dom, timers, P, text, find, host, btn, press, tab, rowsNow, rowOf };
}

test("the type page's Drawings tab: the columns, the chips, every §2.3 state's On words, tone and acts", async () => {
  const S = setupTemplates({ getDrawingTemplate: () => typePage() });
  const { P, srv, text, host, tab, rowsNow, rowOf, find } = S;
  await P.dtplOpenType("T1"); await srv.settle();
  assert.equal(text(tab("Drawings")), `Drawings (${PHASE8_TYPE_ROWS.length})`, "the tab keeps its label");
  await tab("Drawings").click(); await srv.settle();
  const dw = host.querySelector(".dtpl-dw");
  assert.deepEqual(dw.querySelectorAll("th").map(text), ["Drawing", "Part", "Issue", "Status", "On", "Own settings"]);
  // Chips: All (13) · Drafts behind (5) · Released behind (3) · Not previewed (2); the toolbar acts.
  assert.match(text(dw.querySelector(".dtpl-chips")), /^All \(13\) Drafts behind \(5\) Released behind \(3\) Not previewed \(2\)$/);
  // Preview the rest stands beside Rebase drafts while a row is not previewed (the phase 6 pin allows this second post).
  assert.ok(S.btn("Preview the rest", dw));
  assert.ok(S.btn("Rebase drafts (4)", dw), "B, C, E and F can be rebased (B2 has a job open)");
  // One line per state: Drawing · Part · Issue · Status · On (+ acts) · Own settings.
  const want = {
    "RR-D-A": "RR-D-A Side Panel A A draft Side panel v2 —",
    "RR-D-B": "RR-D-B Side Panel B A draft v1 · v2 available Rebase 2",
    "RR-D-C": "RR-D-C Side Panel C A draft v1 · v2 available · not previewed Rebase —",
    "RR-D-D": "RR-D-D Side Panel D A draft v1 · v2 pending Keep Discard 231 → 231 · 2 tolerances changed —",
    "RR-D-D2": "RR-D-D2 Side Panel D2 A draft v1 · v2 pending [Render: Rendering] —",
    "RR-D-E": "RR-D-E Side Panel Right A draft Base v3 · Side panel v2 available Rebase 5",
    "RR-D-F": "RR-D-F Side Panel F A draft Type changed Rebase Keep —",
    "RR-D-B2": "RR-D-B2 Side Panel B2 A draft v1 · v2 available Rebase —",
    "RR-D-G": "RR-D-G Side Panel G A released v1 —",
    "RR-D-H": "RR-D-H Side Panel H A released v1 New issue —",
    "RR-D-I": "RR-D-I Side Panel I A released v1 · not previewed —",
    "RR-D-J": "RR-D-J Side Panel J A released Type changed New issue —",
    "RR-D-K": "RR-D-K Side Panel Left A draft side_panel_left v1 1",
  };
  assert.equal(rowsNow().length, 13);
  for (const [n, words] of Object.entries(want)) assert.equal(text(rowOf(n)), words, n);
  // Tone: amber by effect `changes` and on Type changed; muted on no difference / not previewed / per-part.
  const onTone = (n) => rowOf(n).querySelectorAll("td")[4].querySelector("span").className;
  for (const n of ["RR-D-B", "RR-D-E", "RR-D-F", "RR-D-H", "RR-D-J"]) assert.equal(onTone(n), "is-warn", n);
  for (const n of ["RR-D-C", "RR-D-G", "RR-D-I", "RR-D-K"]) assert.equal(onTone(n), "muted", n);
  assert.equal(onTone("RR-D-A"), "", "current: no tone");
  // A blocked Rebase is there, disabled, with its reason as its title.
  const blocked = find(rowOf("RR-D-B2"), "button", "Rebase")[0];
  assert.equal(blocked.disabled, true); assert.equal(blocked.title, "job open");
  // The candidate's words under the On text, muted.
  assert.equal(text(rowOf("RR-D-D").querySelector("td div span.muted")), "231 → 231 · 2 tolerances changed");
  // The row opens the drawing.
  await rowOf("RR-D-A").click();
  assert.deepEqual(P.seen.surfaces, ["dA"]);

  // ---- the chips filter by the contract's definitions
  const chip = (label) => find(dw, "span", label)[0] || dw.querySelector(".dtpl-chips").children.find((c) => text(c) === label);
  await chip("Drafts behind (5)").click(); await srv.settle();
  assert.deepEqual(rowsNow().map((tr) => text(tr).split(" ")[0]), ["RR-D-B", "RR-D-C", "RR-D-E", "RR-D-F", "RR-D-B2"]);
  await chip("Released behind (3)").click(); await srv.settle();
  assert.deepEqual(rowsNow().map((tr) => text(tr).split(" ")[0]), ["RR-D-G", "RR-D-H", "RR-D-J"]);
  await chip("Not previewed (2)").click(); await srv.settle();
  assert.deepEqual(rowsNow().map((tr) => text(tr).split(" ")[0]), ["RR-D-C", "RR-D-I"]);
  await chip("All (13)").click(); await srv.settle();
  assert.equal(rowsNow().length, 13);
});

test("Rebase drafts (n): one bar 'Rebasing 1 of 2', polled every 1.5 s, the tab read again at the end; skipped reasons in words", async () => {
  let polls = 0;
  const S = setupTemplates({
    getDrawingTemplate: () => typePage(),
    rebaseDrawingTemplateDrafts: () => ({ queued: [{ drawing_id: "dB", item_id: "i1" }, { drawing_id: "dE", item_id: "i2" }], skipped: [{ drawing_id: "dC", reason: "iteration open" }] }),
    getDrawingTemplateRebase: (b) => {
      polls++;
      const item = (id, status, job_status) => ({ item_id: id, drawing_id: id === "i1" ? "dB" : "dE", status, error: null, job_id: status === "done" ? `J${id}` : null, job_status, words: null });
      if (polls === 1) return { items: [item("i1", "queued", null), item("i2", "queued", null)] };
      if (polls === 2) return { items: [item("i1", "done", "done"), item("i2", "done", "running")] };
      assert.deepEqual(b.item_ids, ["i1", "i2"]);
      return { items: [item("i1", "done", "done"), item("i2", "done", "done")] };
    },
  });
  const { P, srv, text, host, timers, tab } = S;
  await P.dtplOpenType("T1"); await srv.settle();
  await tab("Drawings").click(); await srv.settle();
  await S.press("Rebase drafts (4)");
  assert.deepEqual(srv.of("rebaseDrawingTemplateDrafts").map((c) => c.body), [{ part_type_id: "T1" }]);
  const dw = () => host.querySelector(".dtpl-dw");
  assert.match(text(dw()), /\[Rebase: Rebasing 1 of 2\]/);
  assert.match(text(dw()), /RR-D-C: iteration open/, "a skipped draft says why");
  assert.ok(P.timer(), "the run is polled");
  await timers.turn(); await srv.settle();
  assert.match(text(dw()), /\[Rebase: Rebasing 1 of 2\]/, "nothing ended yet");
  await timers.turn(); await srv.settle();
  assert.match(text(dw()), /\[Rebase: Rebasing 2 of 2\]/, "one render ended");
  const reads = srv.of("getDrawingTemplate").length;
  await timers.turn(); await srv.settle();
  assert.equal(srv.of("getDrawingTemplate").length, reads + 1, "the tab is read again when every render ended");
  assert.equal(P.state.view, "type");
  assert.ok(host.querySelector(".dtpl-dw"), "and the Drawings tab stays in front");
  assert.equal(P.timer(), null, "the poll ends");

  // A row's Rebase is Rebase drafts of that one drawing.
  srv.script.rebaseDrawingTemplateDrafts = () => ({ queued: [{ drawing_id: "dB", item_id: "i9" }], skipped: [] });
  await S.find(S.rowOf("RR-D-B"), "button", "Rebase")[0].click(); await srv.settle();
  assert.deepEqual(srv.of("rebaseDrawingTemplateDrafts").at(-1).body, { drawing_ids: ["dB"] });
  assert.match(text(dw()), /\[Rebase: Rebasing 1 of 1\]/);
  P.dtplStop();
  assert.equal(P.timer(), null, "leaving the page stops the poll");

  // A refusal is said in the server's words.
  srv.script.rebaseDrawingTemplateDrafts = { status: 409, error: "No draft is behind" };
  await P.dtplOpenType("T1"); await srv.settle();
  await tab("Drawings").click(); await srv.settle();
  await S.press("Rebase drafts (4)");
  assert.match(text(dw()), /No draft is behind/);
});

test("Preview the rest: the current version, rest:true, one bar 'Rendering k of n' that follows the tab's not-previewed count, the tab read again", async () => {
  let left = 2;
  const S = setupTemplates({
    getDrawingTemplate: () => ({ ...typePage(), chips: { ...phase8Chips(PHASE8_TYPE_ROWS), not_previewed: left } }),
    requestDrawingTemplatePreview: () => ({ queued: 2, skipped: 0, version_id: "tv2", rows: 2 }),
  });
  const { P, srv, text, host, timers, tab } = S;
  await P.dtplOpenType("T1"); await srv.settle();
  await tab("Drawings").click(); await srv.settle();
  await S.press("Preview the rest");
  assert.deepEqual(srv.of("requestDrawingTemplatePreview").map((c) => c.body), [{ version_id: "tv2", rest: true }]);
  const dw = () => host.querySelector(".dtpl-dw");
  assert.match(text(dw()), /\[Preview: Rendering 1 of 2\]/);
  await timers.turn(); await srv.settle();
  assert.match(text(dw()), /\[Preview: Rendering 1 of 2\]/, "nothing measured yet");
  left = 1;
  await timers.turn(); await srv.settle();
  assert.match(text(dw()), /\[Preview: Rendering 2 of 2\]/, "one measured");
  left = 0;
  const reads = srv.of("getDrawingTemplate").length;
  await timers.turn(); await srv.settle();
  assert.equal(srv.of("getDrawingTemplate").length, reads + 2, "the last poll, then the tab read again");
  assert.ok(host.querySelector(".dtpl-dw"), "the Drawings tab stays in front");
  assert.equal(P.timer(), null, "the poll ends");
  assert.equal(S.find(dw(), "button", "Preview the rest").length, 0, "nothing left to preview: no button");

  // A refusal is the server's words; nothing is polled.
  left = 2;
  P.dtplStop(); await P.dtplOpenType("T1", { tab: "drawings" }); await srv.settle();
  srv.script.requestDrawingTemplatePreview = () => { const e = new Error("v2 is no longer current"); e.status = 409; throw e; };
  await S.press("Preview the rest");
  assert.match(text(dw()), /v2 is no longer current/);
  assert.equal(P.timer(), null);
});

test("the row acts: Keep / Discard a carry's render, Keep after a type change, New issue on a released issue", async () => {
  const S = setupTemplates({
    getDrawingTemplate: () => typePage(),
    acceptDrawingIteration: () => ({ ok: true }), discardDrawingIteration: () => ({ ok: true }), keepDrawingType: () => ({ ok: true, state: "current" }),
    getComponentCad: () => ({ cad_model: { current_revision: "B" }, revisions: [{ id: "mrH", revision: "B", status: "released", files: [{ format: "step" }] }] }),
  });
  const { P, srv, tab, rowOf, find } = S;
  const open = async () => { await P.dtplOpenType("T1"); await srv.settle(); await tab("Drawings").click(); await srv.settle(); };
  await open();
  await find(rowOf("RR-D-D"), "button", "Keep")[0].click(); await srv.settle();
  assert.deepEqual(srv.of("acceptDrawingIteration").map((c) => c.body), [{ job_id: "JD" }]);
  await open();
  await find(rowOf("RR-D-D"), "button", "Discard")[0].click(); await srv.settle();
  assert.deepEqual(srv.of("discardDrawingIteration").map((c) => c.body), [{ job_id: "JD" }]);
  await open();
  await find(rowOf("RR-D-F"), "button", "Keep")[0].click(); await srv.settle();
  assert.deepEqual(srv.of("keepDrawingType").map((c) => c.body), [{ drawing_id: "dF" }]);
  await open();
  await find(rowOf("RR-D-H"), "button", "New issue")[0].click(); await srv.settle();
  assert.deepEqual(srv.of("getComponentCad").at(-1).body, { component_id: "cH" });
  const m = P.seen.renderModals.at(-1);
  assert.equal(m.preset.revision.id, "mrH");
  assert.equal(m.preset.drawing_id, "dH");
  assert.deepEqual(m.preset.part_type, { id: "T1", name: "Side panel" }, "the issue takes the type's version");
  // Every act read the tab again (Drawings in front).
  assert.ok(srv.of("getDrawingTemplate").length >= 7);
});

test("fixer 6/17: Rebase drafts (n) shows on the server's real page shape (no chips, no rebase_drafts)", async () => {
  const bare = () => { const p = typePage(); delete p.chips; delete p.rebase_drafts; return p; };
  const S = setupTemplates({ getDrawingTemplate: () => bare() });
  const { P, srv, host, tab } = S;
  await P.dtplOpenType("T1"); await srv.settle();
  await tab("Drawings").click(); await srv.settle();
  assert.ok(S.btn("Rebase drafts (4)", host.querySelector(".dtpl-dw")), "counted from the rows by drawingStateChips");
  const B = setupTemplates({ getDrawingTemplate: () => { const p = basePage(); delete p.chips; delete p.rebase_drafts; return p; } });
  await B.P.dtplOpenBase(); await B.srv.settle();
  await B.tab("Drawings").click(); await B.srv.settle();
  assert.ok(B.btn("Rebase drafts (2)", B.host.querySelector(".dtpl-dw")));
});

test("fixer 1/2/9/20: a carry's render waiting for the worker has a bar that follows its job; an ended one offers Discard", async () => {
  const pend = (status) => ({ drawing_id: "dP", drawing_number: "RR-D-P", title: "RR-D-P", part: { id: "cP", name: "Side Panel P", part_number: "RR-30" },
    issue: "A", status: "draft", template_label: "Door v1 · Side panel v1 pending", state: "draft_pending", tone: null,
    on_words: "Door v1 · Side panel v1 pending", effect: null, own_settings: 0, candidate: { job_id: "JP", status, words: null, patch_id: "pP" },
    can_rebase: false, rebase_blocked: null, type_name: "Side panel" });
  let jobStatus = "requested";
  let candStatus = "requested";
  const S = setupTemplates({
    getDrawingTemplate: () => typePage([pend(candStatus)]),
    getDrawingRenderJob: (b) => (assert.deepEqual(b, { job_id: "JP" }), { job: { id: "JP", status: jobStatus } }),
    discardDrawingIteration: () => ({ ok: true }),
  });
  const { P, srv, text, timers, tab, rowOf, find } = S;
  await P.dtplOpenType("T1"); await srv.settle();
  await tab("Drawings").click(); await srv.settle();
  // "requested" is how a render job waits for the worker: the bar, no Keep, no Type-changed Keep.
  assert.equal(text(rowOf("RR-D-P")), "RR-D-P Side Panel P A draft Door v1 · Side panel v1 pending [Render: Queued] —");
  const bar = P.seen.bars.at(-1);
  // The bar follows the job: polled, Rendering once claimed, done and the tab read again when it ends.
  await timers.turn(); await srv.settle();
  assert.equal(srv.of("getDrawingRenderJob").length, 1);
  jobStatus = "running";
  await timers.turn(); await srv.settle();
  assert.match(text(rowOf("RR-D-P")), /\[Render: Rendering\]/);
  const reads = srv.of("getDrawingTemplate").length;
  jobStatus = "done"; candStatus = "done";
  await timers.turn(); await srv.settle();
  assert.equal(bar.state, "done", "the bar ends");
  assert.equal(srv.of("getDrawingTemplate").length, reads + 1, "the tab is read again");
  assert.deepEqual(find(rowOf("RR-D-P"), "button").map(text), ["Keep", "Discard"], "the carry's own Keep / Discard");
  assert.equal(timers.size, 0, "nothing left to poll");
  // A timed-out or cancelled render: Discard, no bar.
  for (const st of ["timed_out", "cancelled"]) {
    candStatus = st;
    await P.dtplOpenType("T1"); await srv.settle();
    await tab("Drawings").click(); await srv.settle();
    assert.deepEqual(find(rowOf("RR-D-P"), "button").map(text), ["Discard"], st);
  }
  await find(rowOf("RR-D-P"), "button", "Discard")[0].click(); await srv.settle();
  assert.deepEqual(srv.of("discardDrawingIteration").map((c) => c.body), [{ job_id: "JP" }]);
  // Leaving the page stops the row poll.
  candStatus = "requested";
  await P.dtplOpenType("T1"); await srv.settle();
  await tab("Drawings").click(); await srv.settle();
  assert.ok(timers.size > 0);
  P.dtplStop();
  assert.equal(timers.size, 0, "dtplStop clears the row poll");
});

test("fixer 9: Rebase drafts' watch counts a timed-out render as ended", async () => {
  const S = setupTemplates({
    getDrawingTemplate: () => typePage(),
    rebaseDrawingTemplateDrafts: () => ({ queued: [{ drawing_id: "dB", item_id: "i1" }], skipped: [] }),
    getDrawingTemplateRebase: () => ({ items: [{ item_id: "i1", drawing_id: "dB", status: "done", error: null, job_id: "J1", job_status: "timed_out", words: null }] }),
  });
  const { P, srv, timers, tab } = S;
  await P.dtplOpenType("T1"); await srv.settle();
  await tab("Drawings").click(); await srv.settle();
  await S.press("Rebase drafts (4)");
  const reads = srv.of("getDrawingTemplate").length;
  await timers.turn(1500); await srv.settle();
  assert.equal(srv.of("getDrawingTemplate").length, reads + 1, "the run is over: the tab is read again");
  assert.equal(P.timer(), null);
});

test("the Base page: a Drawings tab after Types, grouped by type, No part type last", async () => {
  const S = setupTemplates({ getDrawingTemplate: (b) => (assert.deepEqual(b, { base: true }), basePage()) });
  const { P, srv, text, host, tab } = S;
  await P.dtplOpenBase(); await srv.settle();
  assert.deepEqual(host.querySelectorAll(".sheet-tab").map(text), ["Lines", "Types (1)", "Drawings (3)", "History (1)"]);
  await tab("Drawings").click(); await srv.settle();
  const dw = host.querySelector(".dtpl-dw");
  assert.deepEqual(dw.querySelectorAll("tbody tr").map(text), [
    "Side panel",
    "RR-D-E Side Panel Right A draft Base v3 · Side panel v2 available Rebase 5",
    "No part type",
    "RR-D-S Shelf A draft Base v3 · v4 available Rebase —",
    "RR-D-N Plinth A released No part type —",
  ]);
  assert.equal(dw.querySelectorAll("tr.dtpl-pv-group").length, 2);
  assert.ok(S.btn("Rebase drafts (2)", dw));
  srv.script.rebaseDrawingTemplateDrafts = () => ({ queued: [], skipped: [{ drawing_id: "dS", reason: "current" }] });
  await S.press("Rebase drafts (2)");
  assert.deepEqual(srv.of("rebaseDrawingTemplateDrafts")[0].body, { base: true });
  assert.match(text(dw), /RR-D-S: current/);
});

test("dtplNavigate: from a drawing to its type page (a rule row selected), to a sandbox", async () => {
  const S = setupTemplates({
    getDrawingTemplate: () => ({ ...typePage(), rules: [{ id: "r_lowerpair", name: "Lower pair", takes: "Ø5 within 100 of the bottom edge", measured: "c/c up" }] }),
    getDrawingTemplateSandbox: () => ({ status: 404, error: "Sandbox not found" }),
  });
  const { P, srv, host } = S;
  assert.equal(typeof P.nav(), "function", "assigned by the block");
  await P.nav()({ part_type_id: "T1", rule_id: "r_lowerpair" }); await srv.settle();
  assert.equal(P.state.view, "type"); assert.equal(P.state.typeId, "T1");
  const sel = host.querySelectorAll(".dtpl-rule").filter((r) => r.classList.contains("is-selected"));
  assert.equal(sel.length, 1, "the rule row asked for stands selected");
  assert.equal(sel[0].getAttribute("data-rule"), "r_lowerpair");
  await P.nav()({ part_type_id: "T1", change_id: "ch1" }); await srv.settle();
  assert.equal(P.state.view, "sandbox"); assert.equal(P.state.sandboxId, "ch1");
});

// ---------------------------------------------------------------------------
// The rail's Spec group (between its markers), alive.
const SPEC_GROUP = between("      // ---- begin: the Spec group (phase 8)", "      // ---- end: the Spec group (phase 8)");
function mountSpecGroup({ spec, editable = true, head = null, script = {} }) {
  const srv = makeServer(script);
  const dom = makeDom();
  const seen = { bars: [], went: [], reloads: 0 };
  const src = `
    ${grab("el")}
    ${grab("drBusy")}
    ${BAR}
    const token = "t", drawing = { id: "d2", drawing_number: "RR-D-202611-X4VLYLQY", owner_component_id: "c2" };
    const editable = ${editable ? "true" : "false"};
    const core = window.PortalSpecCore;
    const state = { latest: spec.latest, head: ${head ? "head" : "spec.head"}, history: [] };
    const parentSeq = () => (state.latest ? Number(state.latest.seq) || 0 : 0);
    const _drSurfaceReopen = new Map();
    const reload = async () => { seen.reloads++; };
    const patchErr = el("div", {});
    const setMsg = (node, text) => { node.textContent = text || ""; };
    const drToTemplates = (node, where) => { seen.went.push(where); };
    function paint() {
      ${SPEC_GROUP}
      return specGroup;
    }
    return { paint, patchErr, reopen: _drSurfaceReopen };
  `;
  const g = new Function("API", "document", "window", "spec", "head", "seen", src)(srv.API, dom.document, { PortalSpecCore: SpecCore }, spec, head, seen);
  const dl = () => { const n = dom.document.createElement("dl"); for (const x of g.paint()) n.appendChild(x); dom.document.body.appendChild(n); return n; };
  return { srv, dom, g, seen, dl, text: dom.text, find: dom.find };
}
/** dt → dd text, in order. */
const facts = (text, dl) => { const out = []; const kids = dl.children; for (let i = 0; i < kids.length; i += 2) out.push(`${text(kids[i])}: ${text(kids[i + 1])}`); return out; };

test("the rail's Spec group: Part type → · Version (state words, Rebase, Keep) · Base · Own settings", async () => {
  // On the Base, the part's type has a version: across names.
  let R = mountSpecGroup({ spec: phase8Spec(), script: { rebaseDrawingSpec: () => ({ ok: true }) } });
  let dl = R.dl();
  assert.deepEqual(facts(R.text, dl), ["Part type: Side panel →", "Version: Base v3 Side panel v1 available Rebase", "Base: v3", "Own settings: 2"]);
  await R.find(dl, "button", "Side panel →")[0].click();
  assert.deepEqual(R.seen.went, [{ part_type_id: "T1" }], "the type page, through dtplNavigate");
  await R.find(dl, "button", "Rebase")[0].click(); await R.srv.settle();
  assert.deepEqual(R.srv.of("rebaseDrawingSpec")[0].body, { drawing_id: "d2", parent_seq: 1 }, "the same call as before: the server picks the target");
  assert.equal(R.seen.reloads, 1);
  // The carry onto the target is open: pending, no Rebase.
  R = mountSpecGroup({ spec: phase8Spec({ pending: { spec_version_id: "tv1" } }) });
  assert.deepEqual(facts(R.text, R.dl()).slice(1, 2), ["Version: Base v3 Side panel v1 pending"]);
  // Within one rule set: the short form, the same-name path of phase 6.
  const within = { state: "draft_behind", tone: "warn", on: { name: "side_panel", label: "Side panel", version: 1, id: "tv1" }, target: { name: "side_panel", label: "Side panel", version: 2, id: "tv2" }, effect: "changes", can_rebase: true };
  R = mountSpecGroup({ spec: phase8Spec({ template_state: within, template: { name: "side_panel", version: 1, kind: "template", current_version: 2, current_version_id: "tv2", drift: true, on_versions: { 1: 3, 2: 1 } } }) });
  assert.deepEqual(facts(R.text, R.dl()), ["Part type: Side panel →", "Version: v1 v2 available Rebase 1 on v2 · 3 on v1", "Base: v3", "Own settings: 2"]);
  // Rebase blocked (a job open): the words stay, no button.
  R = mountSpecGroup({ spec: phase8Spec({ template_state: { ...within, can_rebase: false, rebase_blocked: "job open" }, template: { name: "side_panel", version: 1, kind: "template", current_version: 2, current_version_id: "tv2", drift: true } }) });
  assert.deepEqual(facts(R.text, R.dl()).slice(1, 2), ["Version: v1 v2 available"]);
  // Type changed: amber, Rebase and Keep (keepDrawingType).
  const changed = { state: "type_changed", tone: "warn", on: { name: "side_panel", label: "Side panel", version: 1, id: "tv1" }, target: { name: "door", label: "Door", version: 1, id: "dv1" }, effect: null, type_changed: true, can_rebase: true };
  R = mountSpecGroup({ spec: phase8Spec({ template_state: changed, part_type: { id: "T2", name: "Door", key: "door" }, template: { name: "side_panel", version: 1, kind: "template", current_version: 1, current_version_id: "tv1", drift: false } }), script: { keepDrawingType: () => ({ ok: true, state: "current" }) } });
  dl = R.dl();
  assert.deepEqual(facts(R.text, dl), ["Part type: Door →", "Version: Side panel v1 Type changed Rebase Keep", "Base: v3", "Own settings: 2"]);
  assert.equal(dl.querySelector("dd span.is-warn") && R.text(dl.querySelectorAll("dd")[1].querySelector("span.is-warn")), "Type changed");
  await R.find(dl, "button", "Keep")[0].click(); await R.srv.settle();
  assert.deepEqual(R.srv.of("keepDrawingType")[0].body, { drawing_id: "d2" });
  assert.equal(R.seen.reloads, 1);
  // No part type: amber; a per-part spec of an untyped part keeps its own name.
  const perPart = { state: "per_part", tone: "muted", on: { name: "side_panel_left", label: "side_panel_left", version: 1, id: "L1" }, target: null, effect: null, can_rebase: false };
  R = mountSpecGroup({ spec: phase8Spec({ part_type: null, template_state: perPart, own_settings: 0, template: { name: "side_panel_left", version: 1, kind: "part_spec", current_version: 1, current_version_id: "L1", drift: false } }) });
  dl = R.dl();
  assert.deepEqual(facts(R.text, dl), ["Part type: No part type", "Version: side_panel_left v1", "Base: v3", "Own settings: —"]);
  assert.equal(dl.querySelectorAll("dd")[0].querySelector("span").className, "is-warn");
  // A released issue takes no Rebase and no Keep.
  R = mountSpecGroup({ editable: false, spec: phase8Spec() });
  assert.deepEqual(facts(R.text, R.dl()).slice(1, 2), ["Version: Base v3 Side panel v1 available"]);
  // An older server (no template_state): today's words.
  const old = phase8Spec({ template_state: null, template: { name: "flat_panel", version: 2, kind: "template", origin: "portal", current_version: 3, current_version_id: "v3", drift: true } });
  delete old.part_type; delete old.own_settings; delete old.base;
  R = mountSpecGroup({ spec: old });
  assert.deepEqual(facts(R.text, R.dl()), ["Part type: —", "Version: flat_panel v2 · promoted v3 available Rebase", "Base: —", "Own settings: 2"]);
});

test("the rail reads the server's own state function (render-job-core.drawingTemplateState) for Right, Left and a type change", () => {
  assert.equal(typeof RJC.drawingTemplateState, "function", "render-job-core.drawingTemplateState (BUILDER SERVER)");
  const base = { id: "v3", name: "flat_panel", version: 3, kind: "template" };
  const tv1 = { id: "tv1", name: "side_panel", version: 1, kind: "template", change_id: "ch1" };
  const T1 = { id: "T1", name: "Side panel" };
  const issue = { id: "r2", revision: "A", status: "draft", source_sha256: "2".repeat(64) };
  // Side Panel Right (M4): on the Base, its type has v1.
  let ts = RJC.drawingTemplateState({ issue, on: base, onCatalogue: { level: "base" }, partType: T1, typeCurrent: tv1, typeName: "Side panel", baseCurrent: base, sameNameCurrent: base, previewItems: [] });
  assert.equal(ts.state, "draft_available_type");
  let R = mountSpecGroup({ spec: phase8Spec({ template_state: ts }) });
  assert.deepEqual(facts(R.text, R.dl()).slice(0, 2), ["Part type: Side panel →", "Version: Base v3 Side panel v1 available Rebase"]);
  // Side Panel Left: its per-part spec, untouched (M5 is phase 9): no Rebase.
  const L1 = { id: "L1", name: "side_panel_left", version: 1, kind: "part_spec" };
  ts = RJC.drawingTemplateState({ issue, on: L1, onCatalogue: { level: "legacy" }, partType: T1, typeCurrent: tv1, typeName: "Side panel", baseCurrent: base, sameNameCurrent: L1 });
  assert.equal(ts.state, "per_part");
  R = mountSpecGroup({ spec: phase8Spec({ template_state: ts, template: { name: "side_panel_left", version: 1, kind: "part_spec", current_version: 1, current_version_id: "L1", drift: false } }) });
  assert.deepEqual(facts(R.text, R.dl()).slice(0, 2), ["Part type: Side panel →", "Version: side_panel_left v1"]);
  // On Side panel v1, the part now a Door with no version: Type changed, onto the Base.
  ts = RJC.drawingTemplateState({ issue, on: tv1, onCatalogue: { level: "type", part_type_id: "T1", type_name: "Side panel" }, partType: { id: "T2", name: "Door" }, typeCurrent: null, baseCurrent: base, sameNameCurrent: tv1 });
  assert.equal(ts.state, "type_changed");
  R = mountSpecGroup({ spec: phase8Spec({ template_state: ts, part_type: { id: "T2", name: "Door" }, template: { name: "side_panel", version: 1, kind: "template", current_version: 1, current_version_id: "tv1", drift: false } }) });
  assert.deepEqual(facts(R.text, R.dl()).slice(0, 2), ["Part type: Door →", "Version: Side panel v1 Type changed Rebase Keep"]);
});

// ---------------------------------------------------------------------------
// The Ask slot: Type scope and To sandbox.
const ASK = between("    // ---- begin: the Ask thread", "    // ---- end: the Ask thread");
function mountAsk({ spec, script }) {
  const srv = makeServer(script);
  const dom = makeDom();
  const timers = makeTimers();
  const seen = { bars: [], went: [], reloads: 0 };
  const DIMS = [{ sheet: 1, feature: "H1", kind: "pos_y", value: 37, text: "37", tol: "±0.2", view: "face", at: { type: "hole", D: 5, axis: "Z", pos: [37, 10] }, level: "type", rule: "r_lowerpair" }];
  const src = `
    ${grab("el")}
    ${grab("setChildren")}
    ${grab("drBusy")}
    ${grab("drOpWords")}
    ${grab("drPatchStatusChip")}
    ${grab("drWhen")}
    ${line("DR_PATCH_TONE")}
    ${line("drNum")}
    ${line("drAtWords")}
    ${line("drEdgeWords")}
    ${line("drDimKey")}
    ${line("drTouchKey")}
    const specCore = () => window.PortalSpecCore;
    ${BAR}
    const DR_QUEUE_TOP = 8;
    const drLoading = (text) => el("div", { class: "loading" }, text);
    function openModal() { return () => {}; }
    const _drSurfaceReopen = new Map();
    const drToTemplates = (node, where) => { seen.went.push(where); };
    const token = "t", drawing = { id: "d2", drawing_number: "RR-D-202611-X4VLYLQY", owner_component_id: "c2" }, dims = DIMS;
    const editable = true;
    const core = specCore();
    const state = { latest: spec.latest, head: spec.head, history: [], sel: new Set(), region: null, sheets: null, scope: null, scopeChosen: false, touched: new Set() };
    const parentSeq = () => (state.latest ? Number(state.latest.seq) || 0 : 0);
    const setMsg = (node, text) => { node.textContent = text || ""; node.style.display = text ? "" : "none"; };
    const reload = async () => { seen.reloads++; };
    const markTouched = () => {}, paintPatch = () => {}, paintSpec = () => {}, syncRender = () => {};
    async function postOps() { return false; }
    const promptSlot = el("div", {});
    const patchErr = el("div", {});
    const rowEls = [], canOpen = () => false, openForm = () => {};
    document.body.appendChild(promptSlot);
    ${ASK}
    paintPrompt();
    return { promptSlot, state };
  `;
  const P = new Function("API", "document", "window", "setTimeout", "clearTimeout", "seen", "spec", "DIMS", src)(
    srv.API, dom.document, { PortalSpecCore: SpecCore, PortalRulesCore: RulesCore }, timers.setTimeout, timers.clearTimeout, seen, spec, DIMS);
  return { srv, dom, timers, P, seen, text: dom.text, find: dom.find };
}
const TPL_OP = { op: "set_tolerance", kind: "hole_position", tol: "±0.1", reason: "class", level: "template", above_scope: false, promotable: true, stays_on_drawing: false, targets: [], change: null };
const askSpec = (o = {}) => ({
  ...phase8Spec(o),
  thread: { id: "th1", closed: null, moved: null, sends_left: 22, step: null,
    turns: [{ id: "t1", seq: 1, scope: "template", prompt: "pin pairs as a rule", selection: null, reply: "One rule.", state: "answered", error: null, created_at: "2026-11-29T08:00:00Z" }],
    newest: { turn_id: "t1", scope: "template", proposal: { summary: "Hole position ±0.1", operations: [TPL_OP], refusals: [], questions: [], dropped: [] }, applied: null } },
  threads_closed: 0,
});

test("the Ask slot on a typed drawing: Type scope; the card's To sandbox writes a sandbox, never the drawing; the catch on this part", async () => {
  const sandboxAnswer = {
    to: "sandbox", change_id: "ch1", sandbox: { id: "ch1", name: "RR-D-202611-X4VLYLQY", created: true }, part_type_id: "T1",
    rules: [{ id: "r_new1", words: "Lower pair: Ø5 within 100 of the bottom edge, c/c up" }],
    not_carried: [{ what: "datum y from top within 60", why: "not a rule" }], catch: { item_id: "ci1" }, catch_refused: null,
  };
  let catchPolls = 0;
  // template_scope keeps its phase 6 value (Promote closed on a type's or the Base's rule set); the gate opens Type.
  const A = mountAsk({ spec: { ...askSpec(), template_scope: { open: false, code: "base", reason: "Change the Base on Drawing Templates" } }, script: {
    promoteDrawingSpecOps: () => sandboxAnswer,
    getDrawingTemplateCatch: () => (++catchPolls === 1 ? { item: { status: "queued" }, job: null }
      : { item: { status: "done", summary: { parts: [{ key: "c9", status: "ok", rules: [{ id: "r_new1", taken: ["H1"] }], base_default: [] }, { key: "c2", status: "ok", rules: [{ id: "r_new1", taken: ["H1", "H2", "H3"] }], base_default: ["H4", "H5"] }] } }, job: null }),
  } });
  const { P, srv, text, find, timers, seen } = A;
  const root = P.promptSlot;
  const scopeBtns = root.querySelectorAll(".dr-scope-btn").map(text);
  assert.deepEqual(scopeBtns, ["This callout", "This drawing", "Type Side panel"]);
  assert.equal(find(root, "button", "Type Side panel")[0].disabled, false);
  const card = root.querySelector(".dr-card-ops").closest(".dr-card");
  assert.ok(find(card, "button", "To sandbox")[0], `the card's primary: ${text(card)}`);
  assert.equal(find(card, "button", "Promote to flat_panel v4").length, 0, "Promote is not offered on a typed drawing");
  await find(card, "button", "To sandbox")[0].click(); await srv.settle();
  const body = srv.of("promoteDrawingSpecOps")[0].body;
  assert.equal(body.to, "sandbox");
  assert.equal(body.drawing_id, "d2"); assert.equal(body.parent_seq, 1); assert.equal(body.turn_id, "t1");
  assert.deepEqual(body.ops.map((o) => o.op), ["set_tolerance"]);
  assert.equal(seen.reloads, 0, "nothing on the drawing moved: no repaint");
  assert.equal(srv.of("applyDrawingSpecOps").length, 0, "no patch row");
  const out = text(card);
  assert.match(out, /RR-D-202611-X4VLYLQY → Lower pair: Ø5 within 100 of the bottom edge, c\/c up datum y from top within 60: not a rule \[Catch: Queued\]/);
  assert.equal(card.querySelectorAll(".dr-patch-line span.muted").map(text).join(), "datum y from top within 60: not a rule", "not carried, muted");
  await find(card, "button", "RR-D-202611-X4VLYLQY →")[0].click();
  assert.deepEqual(seen.went, [{ part_type_id: "T1", change_id: "ch1" }], "the link opens the sandbox");
  await timers.turn(); await srv.settle();
  assert.match(text(card), /\[Catch: Waiting for the worker\]/);
  await timers.turn(); await srv.settle();
  assert.match(text(card), /Takes 3 here/, "the count on this drawing's part");
  assert.deepEqual(srv.of("getDrawingTemplateCatch").map((c) => c.body.item_id), ["ci1", "ci1"]);

  // The STEP moved since the issue: no catch, the reason in amber; a 422 says what could not be a rule.
  const B = mountAsk({ spec: askSpec(), script: { promoteDrawingSpecOps: () => ({ ...sandboxAnswer, catch: null, catch_refused: "The STEP changed since this issue was drawn" }) } });
  const bCard = B.P.promptSlot.querySelector(".dr-card-ops").closest(".dr-card");
  await B.find(bCard, "button", "To sandbox")[0].click(); await B.srv.settle();
  assert.equal(B.text(bCard.querySelector("span.is-warn")), "The STEP changed since this issue was drawn");
  const C = mountAsk({ spec: askSpec(), script: { promoteDrawingSpecOps: () => ({ status: 422, error: "Nothing here can be a rule of Side panel", not_carried: [{ what: "datum y", why: "not a rule" }] }) } });
  const cCard = C.P.promptSlot.querySelector(".dr-card-ops").closest(".dr-card");
  await C.find(cCard, "button", "To sandbox")[0].click(); await C.srv.settle();
  assert.match(C.text(cCard), /Nothing here can be a rule of Side panel · datum y: not a rule/);
  assert.equal(C.seen.reloads, 0);
});

test("the Ask slot on an untyped drawing: the Template scope and Promote stand as before", () => {
  const A = mountAsk({ spec: askSpec({ part_type: null, scope_gate: { open: true, code: null, reason: null, to: "promote", type: null } }), script: {} });
  const root = A.P.promptSlot;
  assert.deepEqual(root.querySelectorAll(".dr-scope-btn").map(A.text), ["This callout", "This drawing", "Template flat_panel v3"]);
  const card = root.querySelector(".dr-card-ops").closest(".dr-card");
  assert.ok(A.find(card, "button", "Promote to flat_panel v4")[0]);
  assert.equal(A.find(card, "button", "To sandbox").length, 0);
});

// ---------------------------------------------------------------------------
// The From form: the rule behind the row above the select.
test("the From form reads the rule behind the row (level, rule) above its select; a row without level keeps today's form", () => {
  assert.equal(typeof SpecCore.ruleBehindRow, "function", "drawing-spec-core.ruleBehindRow (BUILDER SERVER)");
  const dom = makeDom();
  const src = `
    ${grab("el")}
    ${grab("setChildren")}
    ${line("drEdgeWords")}
    ${line("drDimKey")}
    const POS_FORM = { pos_y: "pos_y", pos_y_top: "pos_y", pos_x: "pos_x", pos_x_far: "pos_x" };
    const core = window.PortalSpecCore;
    const spec = { rule_names: { r_lowerpair: "Lower pair" } };
    const edgeNames = () => ({}), datumSide = () => "min", closeForm = () => {}, drBusy = async () => true, postOps = async () => true, setMsg = () => {};
    const composedNow = () => false, ovNow = () => null;
    let openRow = null;
    ${grab("openFromForm", "    ")}
    return openFromForm;
  `;
  const openFromForm = new Function("document", "window", src)(dom.document, { PortalSpecCore: SpecCore });
  const form = (r) => {
    const tbody = dom.document.createElement("tbody");
    const tr = dom.document.createElement("tr");
    tbody.appendChild(tr); dom.document.body.appendChild(tbody);
    openFromForm(tr, r);
    return tbody.querySelector("tr.dr-dim-form");
  };
  const at = { type: "hole", D: 5, axis: "Z", pos: [37, 10] };
  const f1 = form({ sheet: 1, feature: "H1", kind: "pos_y", at, level: "type", rule: "r_lowerpair" });
  const ruleLine = f1.querySelector("span.muted");
  assert.ok(ruleLine, "a rule line");
  assert.equal(dom.text(ruleLine), SpecCore.ruleBehindRow({ kind: "pos_y", level: "type", rule: "r_lowerpair" }, { r_lowerpair: "Lower pair" }));
  assert.match(dom.text(ruleLine), / · Lower pair · type$/);
  assert.match(dom.text(form({ sheet: 1, feature: "H2", kind: "pos_y", at, level: "base", rule: null }).querySelector("span.muted")), / · Base default · Base$/);
  assert.equal(form({ sheet: 1, feature: "H3", kind: "pos_y", at }).querySelector("span.muted"), null, "no level: no line");
  assert.match(dom.text(f1), /From/, "the select and Apply stay");
});

// ---------------------------------------------------------------------------
// Drawing Controls §5 step 4: a pos_t / pos_t_far row's From picks a face.
test("step 4: the From form of a row through the thickness offers Inside face | Outside face and posts pos_t with the face", async () => {
  const dom = makeDom();
  const posted = [];
  const src = `
    ${grab("el")}
    ${grab("setChildren")}
    ${line("drEdgeWords")}
    ${line("drDimKey")}
    ${app.match(/\n    (const POS_FORM = .+;)\n/)[1]}
    const core = window.PortalSpecCore;
    const spec = { rule_names: {} };
    const edgeNames = () => ({}), datumSide = () => "min", closeForm = () => {}, setMsg = () => {};
    const drBusy = async (btn, fn) => fn();
    const postOps = async (ops) => { posted.push(...ops); return true; };
    const composedNow = () => false, ovNow = () => null;
    let openRow = null;
    ${grab("openFromForm", "    ")}
    return openFromForm;
  `;
  const openFromForm = new Function("document", "window", "posted", src)(dom.document, { PortalSpecCore: SpecCore }, posted);
  const form = (r) => {
    const tbody = dom.document.createElement("tbody");
    const tr = dom.document.createElement("tr");
    tbody.appendChild(tr); dom.document.body.appendChild(tbody);
    openFromForm(tr, r);
    return tbody.querySelector("tr.dr-dim-form");
  };
  const at = { type: "hole", D: 2, axis: "X", pos: [2309, 5] };
  const f = form({ sheet: 3, feature: "H47", kind: "pos_t", value: 13, at });
  const sel = f.querySelector("select");
  assert.deepEqual(sel.querySelectorAll("option").map((o) => [o.attrs.value, dom.text(o)]), [["inside", "Inside face"], ["outside", "Outside face"]]);
  assert.equal(sel.querySelectorAll("option").find((o) => o.attrs.selected).attrs.value, "inside", "a pos_t row is from the inside face now");
  assert.match(dom.text(f), /From/);
  const apply = f.querySelectorAll("button").find((b) => dom.text(b) === "Apply");
  sel._value = "outside"; sel.onchange();
  assert.equal(apply.disabled, false);
  await apply.onclick();
  assert.deepEqual(posted, [{ op: "override_dimension", at, kind: "pos_t", from: "outside", reason: "" }]);
  assert.ok(SpecCore.validateOp(posted[0]).ok, "the op the form posts is one the core admits");
  const far = form({ sheet: 3, feature: "H47", kind: "pos_t_far", value: 5, at }).querySelector("select");
  assert.equal(far.querySelectorAll("option").find((o) => o.attrs.selected).attrs.value, "outside", "a pos_t_far row is from the outside face now");
});

// The face words hold only on a composed drawing: without rules a pos_t row is
// measured from the model's zero face, so a drawing not composed, or of unknown
// composition (honesty null, or composed null), keeps the depth tolerance form.
test("step 4: a pos_t row opens the From form only when the drawing is known to be composed", () => {
  const isPosRowSrc = app.match(/\n    (const isPosRow = \(r\) => [\s\S]+?;)\n/)[1];
  const make = (honesty) => new Function("state", `${app.match(/\n    (const POS_FORM = .+;)\n/)[1]}\n${isPosRowSrc}\nreturn isPosRow;`)({ honesty });
  const at = { type: "hole", D: 2, axis: "X", pos: [2309, 5] };
  for (const kind of ["pos_t", "pos_t_far"]) {
    assert.equal(make({ composed: true })({ kind, at }), true, `${kind}: composed`);
    assert.equal(make({ composed: false })({ kind, at }), false, `${kind}: drawn without rules`);
    assert.equal(make({ composed: null })({ kind, at }), false, `${kind}: composition unknown`);
    assert.equal(make(null)({ kind, at }), false, `${kind}: no honesty`);
  }
  // pos_x / pos_y keep their From form whatever the composition.
  for (const honesty of [null, { composed: null }, { composed: false }, { composed: true }]) {
    assert.equal(make(honesty)({ kind: "pos_y", at }), true);
    assert.equal(make(honesty)({ kind: "pos_x_far", at }), true);
  }
});

// DRAWINGS_TAB_UX's From and Strip rows say what the form does through the thickness.
test("step 4: DRAWINGS_TAB_UX's From row names the face form, its gate and its op; the Strip row the pos_t swap", () => {
  const ux = readFileSync(new URL("../docs/DRAWINGS_TAB_UX.md", import.meta.url), "utf8");
  const row = (name) => ux.split("\n").find((l) => l.startsWith(`| **${name}**`)) || "";
  const from = row("From");
  assert.match(from, /`pos_t`, `pos_t_far`/);
  assert.match(from, /\*\*Inside face\*\* · \*\*Outside face\*\*/);
  assert.match(from, /kind: pos_t, from: inside \\\| outside/);
  assert.match(from, /known to be composed \(`honesty\.composed === true`\)/);
  assert.match(from, /unknown composition the row keeps its edge-bore depth tolerance form/);
  assert.match(ux.split("\n").find((l) => l.startsWith("| Strip |")) || "", /`pos_t` ↔ `pos_t_far`/);
});

test("step 4: the words of a pos_t op, a tolerance that printed nowhere, and its Drop", () => {
  const src = `
    ${line("drNum")}
    ${line("drAtWords")}
    ${line("drEdgeWords")}
    ${grab("drOpWords")}
    const drUnmatchedWords = ${app.match(/\n  const drUnmatchedWords = ([\s\S]+?\);)\n/)[1]}
    const drUnmatchedDropOp = ${app.match(/\n  const drUnmatchedDropOp = ([\s\S]+?\);)\n/)[1]}
    return { drOpWords, drUnmatchedWords, drUnmatchedDropOp, drEdgeWords };
  `;
  const F = new Function("specCore", src)(() => SpecCore);
  const at = { type: "hole", D: 2, axis: "X", pos: [2309, 5] };
  assert.equal(F.drOpWords({ op: "override_dimension", at, kind: "pos_t", from: "outside" }), "pos_t from outside face on Ø2 at (2309, 5)");
  assert.equal(F.drOpWords({ op: "override_dimension", at, kind: "pos_t", from: "inside" }), "pos_t from inside face on Ø2 at (2309, 5)");
  assert.equal(F.drOpWords({ op: "override_dimension", at, kind: "pos_y", from: "max" }), "pos_y from top edge on Ø2 at (2309, 5)", "pos_y unchanged");
  assert.equal(F.drEdgeWords("pos_x", "min"), "left edge");
  const tolU = { at: null, kind: "edge_round", tolerance: true, reason: "the STEP has no edge round" };
  assert.equal(F.drUnmatchedWords(tolU), "Edge round — the STEP has no edge round");
  assert.equal(F.drUnmatchedWords({ at: null, kind: "thickness", tolerance: true, reason: "no section of this drawing dimensions the board thickness" }),
    "Board thickness — no section of this drawing dimensions the board thickness");
  assert.deepEqual(F.drUnmatchedDropOp(tolU, { tolerances: { edge_round: "±0.3" } }), { op: "remove_tolerance", kind: "edge_round", reason: "" });
  assert.equal(F.drUnmatchedDropOp(tolU, { tolerances: { thickness: "±0.3" } }), null, "set on the type or the Base: no Drop");
  assert.equal(F.drUnmatchedDropOp(tolU, null), null);
  const ovU = { at, kind: "pos_t", reason: "this drawing is drawn without rules: a position through the thickness is measured from the model's zero face" };
  assert.match(F.drUnmatchedWords(ovU), /^pos_t on Ø2 at \(2309, 5\) — this drawing is drawn without rules/);
  assert.deepEqual(F.drUnmatchedDropOp(ovU, null), { op: "remove_override", at, kind: "pos_t", reason: "" });
});

// ---------------------------------------------------------------------------
// Unmatched: a type rule that took nothing is a link to the rule.
test("Unmatched: a type rule that took nothing is named as a link to it on the type page; Drop stays on overrides", async () => {
  const dom = makeDom();
  const seen = { went: [] };
  const UN = between("    const unmatchedLine = (u, errNode) =>", "    // ---- Patch (n): one line per difference");
  const src = `
    ${grab("el")}
    ${grab("setChildren")}
    ${grab("drUnmatched")}
    ${line("drNum")}
    ${line("drAtWords")}
    const specCore = () => window.PortalSpecCore;
    const drUnmatchedWords = (u) => (u.pair ? "pair Ø" + u.D : (u.kind || "") + " — " + (u.reason || ""));
    const drUnmatchedDropOps = (u) => (u.pair ? null : [{ op: "remove_override" }]);
    const drPatchHasPair = () => false;
    const headPatch = () => null, dropUnmatched = () => {};
    const editable = true, dims = [{}];
    const patchErr = el("div", {}), unmatchedSlot = el("div", {});
    document.body.appendChild(unmatchedSlot);
    const drToTemplates = (node, where) => { seen.went.push(where); };
    ${UN}
    return { paintUnmatched, unmatchedSlot };
  `;
  const spec = {
    part_type: { id: "T1", name: "Side panel" }, rule_names: { r_lowerpair: "Lower pair", r_top: "Top fixing" },
    issue_job: { result: {
      unmatched_overrides: [{ kind: "depth", at: { type: "hole", D: 8 }, reason: "no Ø8 hole" }],
      unmatched_rules: [{ rule: "pair", D: 5, cc: 32, reason: "no two holes" }],
      rules: [{ id: "r_lowerpair", name: "Lower pair", level: "type", count: 0, at_least: 2, short: true }, { id: "r_top", name: "Top fixing", level: "type", count: 1, at_least: 2, short: true }, { id: "r_ok", name: "OK", level: "type", count: 4, at_least: 2, short: false }, { id: "r_b", name: "B", level: "base", count: 0, at_least: 0 }],
    } },
  };
  const U = new Function("document", "window", "spec", "seen", src)(dom.document, { PortalSpecCore: SpecCore }, spec, seen);
  U.paintUnmatched();
  const t = dom.text(U.unmatchedSlot);
  assert.equal(t, "Unmatched overrides (4) depth — no Ø8 hole Drop pair Ø5 Lower pair matched nothing Top fixing takes 1, at least 2");
  await dom.find(U.unmatchedSlot, "button", "Lower pair")[0].click();
  assert.deepEqual(seen.went, [{ part_type_id: "T1", rule_id: "r_lowerpair" }]);
  // An untyped drawing: the overrides alone, as before.
  const U2 = new Function("document", "window", "spec", "seen", src)(dom.document, { PortalSpecCore: SpecCore }, { ...spec, part_type: null }, seen);
  U2.paintUnmatched();
  assert.equal(dom.text(U2.unmatchedSlot), "Unmatched overrides (2) depth — no Ø8 hole Drop pair Ø5");
});

// ---------------------------------------------------------------------------
// The Render modal: Part type from the part.
function mountRenderModal(preset, script) {
  const srv = makeServer(script);
  const dom = makeDom();
  const seen = { bars: [], modals: [] };
  const src = `
    ${grab("el")}
    ${grab("drBusy")}
    ${BAR}
    const DR_WORKER_STALE_MS = 3600000;
    const drUnwrapJobs = (r) => (r && r.jobs) || [];
    const drUnwrapJob = (r) => (r && r.job) || r;
    function openModal(title, content) {
      const dialog = el("div", { class: "viewer-dialog" }, [el("h3", { class: "viewer-title" }, title), el("div", { class: "modal-body" }, content)]);
      document.body.appendChild(dialog); seen.modals.push(dialog);
      return () => { dialog.remove(); };
    }
    ${grab("drawingRenderModal")}
    return drawingRenderModal;
  `;
  const drawingRenderModal = new Function("API", "document", "seen", src)(srv.API, dom.document, seen);
  const requested = [];
  drawingRenderModal("rushroom", preset, { onRequested: (j) => requested.push(j) });
  return { srv, dom, seen, requested, modal: () => seen.modals.at(-1), text: dom.text, find: dom.find };
}
const SPECS = () => ({ last_seen: new Date().toISOString(), specs: [
  { name: "flat_panel", level: "base", version: 3, parts: 1, part_numbers: [], template: true },
  { name: "side_panel", level: "type", part_type_id: "T1", version: 1, parts: 1, part_numbers: [], template: true },
  { name: "side_panel_left", level: "legacy", version: 1, parts: 1, part_numbers: ["RR-1"], template: false },
] });
const PRESET = (o) => ({ component_id: "c2", part_number: "RR-2", component_name: "Side Panel Right", revision: { id: "mr2", revision: "B" }, drawing_id: "d2",
  drawings: [{ id: "d2", drawing_number: "RR-D-202611-X4VLYLQY", title: "Side Panel Right", render_spec: "flat_panel" }], ...o });

test("the Render modal: a typed part reads 'Part type Side panel v1' and sends no spec; an untyped part may choose a type", async () => {
  let M = mountRenderModal(PRESET({ part_type: { id: "T1", name: "Side panel" } }), {
    listDrawingSpecs: SPECS, listDrawingRenderJobs: { jobs: [] }, requestDrawingRender: { job: { id: "J9" } },
  });
  await M.srv.settle();
  assert.match(M.text(M.modal()), /Part type Side panel v1/);
  assert.equal(M.modal().querySelector("select") && M.modal().querySelectorAll("select").length, 1, "only the Drawing select");
  await M.find(M.modal(), "button", "Render")[0].click(); await M.srv.settle();
  assert.deepEqual(M.srv.of("requestDrawingRender")[0].body, { component_id: "c2", cad_model_revision_id: "mr2", drawing_id: "d2" }, "no spec: the type's version is the server's");
  assert.deepEqual(M.requested, [{ id: "J9" }]);
  assert.equal(M.srv.of("listPartTypes").length, 0);
  // A type with no version yet: the Base.
  M = mountRenderModal(PRESET({ part_type: { id: "T2", name: "Door" } }), { listDrawingSpecs: SPECS, listDrawingRenderJobs: { jobs: [] } });
  await M.srv.settle();
  assert.match(M.text(M.modal()), /Part type Base v3/);
  // A part with no type: the types above the per-part specs; choosing one sends part_type_id.
  M = mountRenderModal(PRESET({ part_type: null, part_number: "RR-1" }), {
    listDrawingSpecs: SPECS, listDrawingRenderJobs: { jobs: [] }, requestDrawingRender: { job: { id: "J8" } },
    listPartTypes: { part_types: [{ id: "T1", name: "Side panel", retired_at: null }, { id: "T0", name: "Old", retired_at: "2026-01-01" }] },
  });
  await M.srv.settle();
  const sel = M.modal().querySelectorAll("select")[1];
  assert.deepEqual(sel.children.map(M.text), ["Side panel (part type)", "flat_panel (template)", "side_panel_left"], "no retired type; the type-level spec stays out of the list");
  sel.value = "type:T1";
  await M.find(M.modal(), "button", "Render")[0].click(); await M.srv.settle();
  assert.deepEqual(M.srv.of("requestDrawingRender")[0].body, { component_id: "c2", cad_model_revision_id: "mr2", part_type_id: "T1", drawing_id: "d2" });
  // Not known here (the CAD Models register): today's select, no types asked for.
  M = mountRenderModal(PRESET({ part_number: "RR-1" }), { listDrawingSpecs: SPECS, listDrawingRenderJobs: { jobs: [] }, requestDrawingRender: { job: { id: "J7" } } });
  await M.srv.settle();
  assert.equal(M.srv.of("listPartTypes").length, 0);
  assert.deepEqual(M.modal().querySelectorAll("select")[1].children.map(M.text), ["flat_panel (template)", "side_panel_left"]);
  M.modal().querySelectorAll("select")[1].value = "side_panel_left";
  await M.find(M.modal(), "button", "Render")[0].click(); await M.srv.settle();
  assert.equal(M.srv.of("requestDrawingRender")[0].body.spec, "side_panel_left", "legacy specs stay selectable");
});

// ---------------------------------------------------------------------------
// The release modal's spec facts: by stored effect, never a gate.
test("the release modal: 'template changed since' on effect changes, muted 'not previewed', Type changed, No part type", () => {
  const dom = makeDom();
  const ROWS = between("      const specRows = [];", "      const dl = el(\"dl\", { class: \"drawing-meta\" }, [");
  const src = `
    ${grab("el")}
    ${grab("drUnmatched")}
    ${line("drNum")}
    ${line("drAtWords")}
    const specCore = () => window.PortalSpecCore;
    const drUnmatchedWords = (u) => u.kind || "pair";
    const line = (kids) => el("span", {}, kids.filter(Boolean));
    const lines = (kids) => el("div", {}, kids);
    const dash = () => el("span", { class: "muted" }, "—");
    const kind = "drawing", sup = null;
    ${ROWS}
    return specRows;
  `;
  const rows = (p) => {
    const dl = dom.document.createElement("dl");
    for (const n of new Function("document", "window", "p", src)(dom.document, { PortalSpecCore: SpecCore }, p)) dl.appendChild(n);
    return dl;
  };
  const sp = { name: "side_panel", version: 1, patch_seq: null, current_version: 2 };
  let dl = rows({ spec: sp, warnings: ["template_drift"], can_release: true });
  assert.match(dom.text(dl), /^Spec side_panel v1 template changed since \(v2\)/);
  dl = rows({ spec: sp, warnings: ["template_not_previewed"], can_release: true });
  assert.match(dom.text(dl), /^Spec side_panel v1 not previewed vs previous/);
  assert.equal(dl.querySelector("dd").querySelectorAll("span.muted").map(dom.text).includes("not previewed"), true, "muted, not amber");
  dl = rows({ spec: sp, warnings: ["type_changed", "no_part_type"], can_release: true });
  assert.match(dom.text(dl), /^Spec side_panel v1 Type changed Part type No part type vs previous/);
  assert.equal(dl.querySelectorAll("span.is-warn").map(dom.text).join("|"), "Type changed|No part type");
});

test("the register's Template column: the On words, toned; and the static names the page relies on", () => {
  assert.match(app, /const tplTd = isRushroom \? el\("td", \{\}, d\.template_label \|\| "—"\) : null;/);
  assert.match(app, /if \(tplTd && d\.template_tone\) tplTd\.className = d\.template_tone === "warn" \? "is-warn" : d\.template_tone === "muted" \? "muted" : "";/);
  // dtplNavigate is declared where both the Drawing Templates block and the drawing surface see it.
  const decl = app.indexOf("\n  let dtplNavigate = null;");
  assert.ok(decl > 0 && decl < app.indexOf("// ---- Drawing Templates (docs/DRAWING_TEMPLATES.md, phase 1)"));
  assert.ok(decl < app.indexOf("\n  function drawingSpecLayer(ctx) {"));
  // The phase 6 pins of the rail's same-name path stand inside the Spec group.
  assert.match(SPEC_GROUP, /const pend = spec\?\.pending \|\| null;/);
  assert.match(SPEC_GROUP, /"rebaseDrawingSpec", \{ drawing_id: drawing\.id, parent_seq: parentSeq\(\) \}/);
  // No confirm() in what phase 8 added.
  for (const name of ["dtplDrawingsTab", "dtplDwActs", "dtplDwRebase", "dtplDwNewIssue", "paintToSandbox"]) {
    assert.doesNotMatch(grab(name, "    "), /confirm\(/, name);
  }
});

test("fixer 22: drToTemplates closes the drawing's modal, brings CAD & Drawings forward, then opens the place", () => {
  const dom = makeDom();
  const order = [];
  const TOP = '[role="tab"][aria-controls="drawings-panel"]';
  let top = null;
  // mini-dom reads no attribute selectors: the top tab is answered by its selector.
  const doc = Object.create(dom.document);
  doc.querySelector = (sel) => (sel === TOP ? top : dom.document.querySelector(sel));
  const make = new Function("document", `${grab("el")}\n${grab("drToTemplates")}\nlet dtplNavigate = null;\nreturn { el, drToTemplates, setNav: (f) => { dtplNavigate = f; } };`);
  const M = make(doc);
  const close = M.el("button", { class: "btn", type: "button", onclick: () => order.push("close") }, "Close");
  const inner = M.el("span", {}, "Lower pair");
  dom.document.body.appendChild(M.el("div", { class: "viewer-overlay" }, [M.el("div", { class: "viewer-head" }, [close]), M.el("div", {}, inner)]));
  top = M.el("button", { role: "tab", "aria-controls": "drawings-panel", "aria-selected": "false", onclick: () => order.push("top") }, "CAD & Drawings");
  M.setNav((where) => order.push(["go", where]));
  M.drToTemplates(inner, { part_type_id: "T1", rule_id: "r1" });
  assert.deepEqual(order, ["close", "top", ["go", { part_type_id: "T1", rule_id: "r1" }]]);
  // Already on CAD & Drawings, outside a modal: only the navigation.
  order.length = 0;
  top.setAttribute("aria-selected", "true");
  M.drToTemplates(M.el("span", {}, "x"), { base: true });
  assert.deepEqual(order, [["go", { base: true }]]);
});
