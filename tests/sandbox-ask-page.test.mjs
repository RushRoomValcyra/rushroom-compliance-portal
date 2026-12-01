// Drawing Controls step 9 (DRAWING_TEMPLATES phase 7), the page RUN: the
// Drawing Templates block of assets/app.js evaluated under node on the small
// stand-in DOM (tests/helpers/mini-dom.mjs). Its portal-api calls go to
// portal-api itself on an in-memory database (portal-api-sim); its two
// portal-ai calls go to the real handlers (proposeDrawingRule streamed,
// suggestPartTypes unstreamed) on the same database, with the model stubbed:
// nothing reaches api.anthropic.com.
//
// What this does NOT prove: layout, CSS, the sheet viewer and its rings
// (drMountSheets is stood in for), the bars' animation (drProgress is stood in
// for), Postgres, the worker, the engine (the catches are finished by hand),
// api.js's SSE reader (the stream is read with the core's splitter). No
// browser has shown this row.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadPortalApi, canRunTs } from "./helpers/portal-api-sim.mjs";
import * as Sim from "./helpers/ask-thread-sim.mjs";
import { makeDom, makeTimers } from "./helpers/mini-dom.mjs";
import { seed, ORG, SHA, RULE } from "./helpers/phase6-fixture.mjs";
import * as RulesCore from "../supabase/functions/_shared/template-rules-core.mjs";
import * as SpecCore from "../supabase/functions/_shared/drawing-spec-core.mjs";

const C = await import(new URL("../supabase/functions/_shared/ask-thread-core.mjs", import.meta.url));
const app = readFileSync(new URL("../assets/app.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../assets/styles.css", import.meta.url), "utf8");
const skip = canRunTs ? false : "this node cannot import .ts files";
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
const body = (name) => {
  const i = app.indexOf(`function ${name}(`);
  assert.ok(i >= 0, `${name} missing`);
  return app.slice(i, app.indexOf("\n    }\n", i));
};

const HOLE = { id: "H7", D: 5, kind: "face", drilled: "inside", edge: null, through: false, depth: 12, from: { front: 105, rear: 495, bottom: 59, top: 2141 }, t_from: null, pos: [105, 59], also: [] };
const HOLE2 = { ...HOLE, id: "H8", from: { front: 105, rear: 495, bottom: 91, top: 2109 }, pos: [105, 91] };
const WITHIN = [{ t: "dia", D: 5 }, { t: "drilled", v: "inside" }, { t: "place", edge: "front", op: "at", v: 105 }, { t: "place", edge: "bottom", op: "within", v: 60 }];
const CANDS = [{ select: [{ t: "dia", D: 5 }], counts: { c1: 2, c2: 2 } }, { select: WITHIN, counts: { c1: 1, c2: 1 } }];
const answer = (o = {}) => ({ reply: "The lower pins.", op: "add_rule", rule_json: JSON.stringify({ name: "Lower pin", select: WITHIN, at_least: 0, measure: { up: "bottom" } }), refusals: [], questions: [], ...o });

/** The block, alive, as the phase 6 page test mounts it; API.postStream reaches portal-ai's handler. */
function mountPage({ call, ai, dom, timers }) {
  const { document } = dom;
  const i = app.indexOf("// ---- Drawing Templates (docs/DRAWING_TEMPLATES.md, phase 1)");
  const block = app.slice(i, app.indexOf("// Land on the first register", i));
  const seen = { calls: [], inflight: 0, bodies: [] };
  const fail = (r) => { const e = new Error(r.error || `Request failed (HTTP ${r.status})`); e.status = r.status; e.body = r; return e; };
  const API = {
    post: async (_token, action, b) => {
      seen.inflight++;
      try {
        seen.calls.push(action); seen.bodies.push([action, b || {}]);
        const r = action in ai ? await ai[action](b || {}) : await call(action, b || {});
        if (r.status !== 200) throw fail(r);
        return r;
      } finally { seen.inflight--; }
    },
    // api.js callStream's contract: events to onEvent, the answer returned, an error event thrown as code "stream".
    postStream: async (_token, action, b, onEvent) => {
      seen.inflight++;
      try {
        seen.calls.push(action); seen.bodies.push([action, b || {}]);
        const res = await ai[action](b || {});
        if (!(res.headers.get("content-type") || "").startsWith("text/event-stream")) {
          const data = await res.json();
          if (res.status !== 200) throw fail({ ...data, status: res.status });
          return data;
        }
        let answerData, failed = null;
        for (const ev of await Sim.readEvents(res, C.sseSplitter)) {
          onEvent(ev.event, ev.data);
          if (ev.event === "answer") answerData = ev.data;
          if (ev.event === "error") failed = ev.data;
        }
        if (failed) { const e = fail(failed); e.code = "stream"; throw e; }
        return answerData;
      } finally { seen.inflight--; }
    },
  };
  const src = `
    ${grab("el")}
    ${grab("bomChip")}
    ${line("LETTER_KEYS")}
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
    let dtplNavigate = null;
    const drawingTemplatesContentEl = el("div", {});
    document.body.appendChild(drawingTemplatesContentEl);
    function drProgress(opts = {}) {
      const node = el("span", { class: "bar" });
      const say = (w) => { node.replaceChildren(w ? "[" + (opts.label || "") + ": " + w + "]" : "[" + (opts.label || "") + "]"); };
      say("");
      const p = { el: node, label: opts.label, state: "run", stage: (f, c, ms, w) => { p.state = "run"; say(w); }, run: () => {}, done: (w) => { p.state = "done"; if (w != null) say(w); },
        fail: (w) => { p.state = "fail"; if (w != null) say(w); }, jump: (v, ok, w) => { p.state = ok ? "done" : "fail"; say(w); }, stop: () => {}, remove: () => { node.remove(); } };
      seen.bars = seen.bars || [];
      seen.bars.push(p);
      return p;
    }
    const drLoading = (text) => el("div", { class: "loading" }, text);
    const drJobStage = () => null, drShowJobStage = () => {};
    async function drMountSheets(target, art, opts = {}) { target.replaceChildren(el("div", { class: "dtpl-line is-warn" }, "No sheets")); return null; }
    const drFetchDims = async () => [];
    const modals = [];
    function openModal(title, content) {
      const dialog = el("div", { class: "viewer-dialog" }, [el("h3", { class: "viewer-title" }, title), el("div", { class: "modal-body" }, content)]);
      document.body.appendChild(dialog); modals.push(dialog);
      return () => { dialog.remove(); };
    }
    const drawingStatusChip = (s) => el("span", { class: "chip" }, s);
    const actionBtn = (label, key, o = {}) => el("button", { class: "btn btn-sm", type: "button", onclick: o.onClick }, label);
    const hitRowControl = (e) => !!(e.target && (e.target.tagName === "INPUT" || e.target.tagName === "BUTTON"));
    const partTypeSelect = (v) => { const s = el("select", {}); s.value = v || ""; return s; };
    const openDrawingSurface = () => {};
    const specCore = () => window.PortalSpecCore;
    ${block}
    return { host: drawingTemplatesContentEl, modals, dtplOpenSandbox, dtplUntypedList, dtplStop, state: dtplState, sandbox: () => _dtplSb, askTimer: () => _dtplAskTimer };
  `;
  const page = new Function("API", "document", "window", "setTimeout", "clearTimeout", "seen", "crypto", src)(
    API, document, { PortalRulesCore: RulesCore, PortalSpecCore: SpecCore }, timers.setTimeout, timers.clearTimeout, seen, globalThis.crypto);
  const settle = async () => {
    for (let quiet = 0, n = 0; quiet < 6 && n < 4000; n++) {
      await new Promise((r) => setImmediate(r));
      quiet = seen.inflight === 0 ? quiet + 1 : 0;
    }
  };
  return { ...page, seen, settle };
}

/** One register (the phase 6 fixture), portal-api and portal-ai on one database. */
async function env() {
  const { db, T, now } = Sim.makeDb();
  await seed({ T, now });
  const call = await loadPortalApi(db, { role: "rushroom", uid: "u1", email: "mq@rushroom.se", org: ORG });
  const H = await Sim.loadAskHandlers();
  const metered = [];
  const ctx = (model) => ({
    role: "rushroom", tdb: Sim.tdbOf(db, ORG), apiKey: "test-key", model, meterAi: async (m) => { metered.push(m); }, session: { uid: "u1" },
    timer: { mark() {}, async track(_a, _b, p) { return await p; }, done() {} }, waitUntil: () => {},
  });
  const ai = {
    proposeDrawingRule: (b) => H.rule.proposeDrawingRule(b, ctx("claude-opus-4-8")),
    suggestPartTypes: async (b) => { const res = await H.suggest.suggestPartTypes(b, ctx("claude-haiku-4-5-20251001")); return { status: res.status, ...(await res.json()) }; },
  };
  const dom = makeDom();
  const timers = makeTimers();
  const P = mountPage({ call, ai, dom, timers });
  const ok = async (action, b) => { const r = await call(action, b); assert.equal(r.status, 200, `${action}: ${r.status} ${r.error}`); return r; };
  return { db, T, call, ok, P, dom, timers, metered, ai };
}

/** The worker's part, by hand: the newest queued catch of the sandbox finished with `summary` (a probe or its own). */
function finishCatch(T, changeId, { probe, summary, mark }) {
  const it = T("drawing_template_items").filter((x) => x.purpose === "catch" && x.change_id === changeId && x.status === "queued" && !!(x.request && x.request.probe_rule) === probe).at(-1);
  assert.ok(it, `no queued ${probe ? "probe" : "catch"}`);
  it.status = "done"; it.finished_at = new Date().toISOString();
  // A click's catch carries its mark (dtplSbRequestCatch); the candidates are that mark's.
  if (mark) it.request = { ...it.request, mark };
  it.summary = typeof summary === "function" ? summary(it) : summary;
  return it;
}
/** What the engine would answer for a probe: the probe rule last, taking `taken` on c1 and nothing read on c2. */
const probeSummary = (taken) => (it) => {
  const id = it.request.probe_rule.id;
  return { parts: [
    { key: "c1", status: "ok", holes: [HOLE, HOLE2], rules: [{ id, taken, at_least: 0, short: false }], base_default: [], overlaps: [] },
    { key: "c2", status: "no_features" },
  ] };
};

test("the sandbox's Ask, run: the row, a Send streamed, the card with its probe counts, × on a term, Add closing the thread 'added'; then Discard",
  { skip }, async () => {
  const E = await env();
  const { P, dom, timers, T } = E;
  const { text, find } = dom;
  const host = P.host;
  const btn = (label, root = host) => { const b = find(root, "button", label)[0]; assert.ok(b, `no button "${label}" in: ${text(root).slice(0, 600)}`); return b; };
  const rail = () => host.querySelector(".drawing-rail");
  const ask = () => host.querySelector(".dtpl-ask");
  const card = () => host.querySelector(".dtpl-ask-card");

  const sb0 = (await E.ok("createDrawingTemplateSandbox", { part_type_id: "T1", name: "pins" })).sandbox;
  // RR-3 (untyped) is tried on: counted apart from the members, muted.
  const sb = (await E.ok("setDrawingTemplateTryParts", { id: sb0.id, rev: sb0.rev, component_ids: ["c3"] })).sandbox;
  await P.dtplOpenSandbox(sb.id); await P.settle();
  // The sandbox's own catch (queued on open), finished by hand with the reference's holes and the mark's candidates.
  finishCatch(T, sb.id, { probe: false, summary: { parts: [{ key: "c1", status: "ok", holes: [HOLE, HOLE2], rules: [], base_default: ["H7", "H8"], overlaps: [] }, { key: "c2", status: "ok", holes: [HOLE], rules: [], base_default: ["H7"], overlaps: [] }], candidates: CANDS, mark: { key: "c1", hole_id: "H7", hole: HOLE } }, mark: { component_id: "c1", hole_id: "H7" } });
  await P.dtplOpenSandbox(sb.id, { keep: true }); await P.settle();

  // ---- the row: Ask at the top of the rail, above Change; one row, the sentence and Send ----
  const r0 = text(rail());
  assert.match(r0, /^ASK|^Ask/);
  assert.ok(r0.indexOf("Ask") < r0.indexOf("Change (0)"), "Ask above Change");
  assert.ok(ask().querySelector(".dr-request-row input"), "the sentence box in a one-row form");
  assert.equal(ask().querySelector(".dr-request-row input").getAttribute("placeholder"), null, "an empty field looks empty");
  btn("Send", ask());

  // ---- a mark (the click's pick, made by hand here) shows as a numbered chip ----
  const S = P.sandbox();
  S.picks.push({ n: 1, component_id: "c1", cad_sha256: SHA("1"), hole_id: "H7", hole: HOLE, description: RulesCore.describeHole(HOLE), paper: { sheet: 1, x_mm: 10, y_mm: 10, view: "face" } });
  S.repaint();
  assert.match(text(ask().querySelector(".dtpl-ask-marks")), /^1 Ø5 · 105 from the front edge/);
  assert.match(text(rail()), /Marks \(1\)/);

  // ---- Send: the marks kept (rule_id null), the turn streamed, the probe queued under the same bar ----
  const m = Sim.installModel([{ answer: answer() }]);
  try {
    const input = ask().querySelector(".dr-request-row input");
    input.value = "these are the lower pins, measured from the bottom";
    await input.fire("keydown", { key: "Enter" });
    await P.settle();
  } finally { m.restore(); }
  assert.equal(m.calls, 1, "one model call");
  const sent = E.P.seen.bodies.find(([a]) => a === "proposeDrawingRule")[1];
  assert.deepEqual(sent.marks, [{ component_id: "c1", hole_id: "H7" }]);
  assert.equal(sent.thread_id, null); assert.equal(sent.stream, true);
  assert.ok(E.P.seen.calls.indexOf("applyDrawingTemplateOps") < E.P.seen.calls.indexOf("proposeDrawingRule"), "the marks are kept before the Send");
  const kept = T("drawing_template_marks").filter((x) => x.change_id === sb.id);
  assert.equal(kept.length, 1); assert.equal(kept[0].rule_id, null);
  assert.match(text(rail()), /Marks \(1\)/, "a kept mark and its pick are one mark");
  const turn = T("drawing_spec_turns").find((t) => t.change_id === sb.id);
  assert.equal(turn.thread_key, `change:${sb.id}`);
  // The answer stands; the probe is queued and the bar still runs: Add waits for the counts.
  assert.match(text(ask()), /these are the lower pins, measured from the bottom The lower pins\./);
  assert.match(text(card()), /^Lower pin Ø5, in the inside face, 105 from the front edge, within 60 of the bottom edge/);
  assert.equal(btn("Add", card()).disabled, true, "Add waits for the probe");
  assert.equal(ask().querySelector(".dr-request-row input").disabled, true, "one Send at a time");
  assert.ok(P.askTimer(), "the probe is polled");
  const probe1 = T("drawing_template_items").filter((x) => x.change_id === sb.id && x.request && x.request.probe_rule).at(-1);
  assert.equal(probe1.request.probe_rule.id, S.ask.rule.id, "the probe catches the standing rule");
  finishCatch(T, sb.id, { probe: true, summary: probeSummary(["H7"]) });
  await timers.turn(); await P.settle();
  assert.equal(P.askTimer(), null, "the probe's poll ended");
  // ---- the card: words, the terms as chips with ×, the members' counts, Add and Discard ----
  const c1 = text(card());
  assert.match(c1, /Takes 1 · 1 from Base default/);
  assert.deepEqual(card().querySelectorAll(".dtpl-ask-term").map(text), ["Ø5 ×", "in the inside face ×", "105 from the front edge ×", "within 60 of the bottom edge ×"]);
  assert.deepEqual(card().querySelectorAll(".dtpl-ask-parts")[0].querySelectorAll("span").map(text), ["RR-1 1", "RR-2 —"], "the type's members, the reference first; a part not read reads —");
  const groups = card().querySelectorAll(".dtpl-ask-parts");
  assert.equal(groups.length, 2);
  assert.equal(text(groups[1]), "Try on RR-3 —", "a Try-on part in its own group, never in the members' count");
  assert.ok(groups[1].classList.contains("muted"));
  assert.equal(btn("Add", card()).disabled, false);
  assert.equal(S.sel, "ask", "the proposal's catch is ringed");
  assert.equal(S.out.parts[0].rules.length, 0, "the probe is never the sandbox's own catch");

  // ---- × on a term: the rule as he left it, probed again ----
  await btn("×", card().querySelectorAll(".dtpl-ask-term")[2]).click(); await P.settle();
  assert.equal(S.ask.edited, true);
  assert.deepEqual(S.ask.rule.select.map((t) => t.t), ["dia", "drilled", "place"]);
  assert.equal(btn("Add", card()).disabled, true, "Add waits for the new probe");
  finishCatch(T, sb.id, { probe: true, summary: probeSummary(["H7", "H8"]) });
  await timers.turn(); await P.settle();
  assert.match(text(card()), /Takes 2 · 2 from Base default/);

  // ---- Add: one add_rule with the turn and the marks; the thread closes "added" ----
  await btn("Add", card()).click(); await P.settle();
  const add = E.P.seen.bodies.filter(([a]) => a === "applyDrawingTemplateOps").at(-1)[1];
  assert.equal(add.turn_id, turn.id);
  assert.deepEqual(add.ops.map((o) => o.op), ["add_rule"]);
  assert.equal(add.marks[0].rule_id, S.sb.body.rules[0].id);
  assert.equal(turn.thread_closed_reason, "added");
  assert.equal(S.sb.body.rules.length, 1);
  assert.deepEqual(S.sb.body.rules[0].select.map((t) => t.t), ["dia", "drilled", "place"], "the rule as he left it");
  assert.equal(card(), null, "the card leaves with the Add");
  assert.equal(text(host.querySelector(".dtpl-ask-h")), "Ask Added");
  assert.equal(S.picks.length, 0);
  assert.equal(T("drawing_template_marks").filter((x) => x.change_id === sb.id && x.rule_id == null).length, 0, "the kept mark is now the rule's");

  // ---- a second Send is a new thread; Discard closes it, the sandbox stays ----
  const m2 = Sim.installModel([{ answer: answer({ op: "none", rule_json: "", questions: ["Which edge are they measured from?"] }) }]);
  try {
    const input = ask().querySelector(".dr-request-row input");
    input.value = "and the upper ones";
    await btn("Send", ask()).click(); await P.settle();
  } finally { m2.restore(); }
  const sent2 = E.P.seen.bodies.filter(([a]) => a === "proposeDrawingRule").at(-1)[1];
  assert.equal(sent2.thread_id, null, "a new thread after Add");
  assert.match(text(card()), /Which edge are they measured from\?/);
  assert.equal(find(card(), "button", "Add").length, 0, "a question proposes nothing");
  assert.equal(text(host.querySelector(".dtpl-ask-h")), "Ask Open");
  const rev = S.sb.rev;
  await btn("Discard", card()).click(); await P.settle();
  assert.equal(text(host.querySelector(".dtpl-ask-h")), "Ask Closed");
  const t2 = T("drawing_spec_turns").filter((t) => t.change_id === sb.id && t.thread_seq === 1).at(-1);
  assert.equal(t2.thread_closed_reason, "discarded");
  assert.equal(S.sb.rev, rev, "the sandbox did not move");
  P.dtplStop();
  assert.equal(P.askTimer(), null);
});

test("a hand edit closes an open Ask 'moved'; the Ask is not offered on a put-forward sandbox", { skip }, async () => {
  const E = await env();
  const { P, dom, T } = E;
  const { text, find } = dom;
  const host = P.host;
  const sb = (await E.ok("createDrawingTemplateSandbox", { part_type_id: "T1", name: "pins" })).sandbox;
  await P.dtplOpenSandbox(sb.id); await P.settle();
  finishCatch(T, sb.id, { probe: false, summary: { parts: [{ key: "c1", status: "ok", holes: [HOLE], rules: [], base_default: ["H7"], overlaps: [] }], candidates: CANDS } });
  const m = Sim.installModel([{ answer: answer({ op: "none", rule_json: "", refusals: [{ request: "x", category: "house_style", detail: "the Base's" }] }) }]);
  try {
    const input = host.querySelector(".dtpl-ask .dr-request-row input");
    input.value = "make every tolerance ±0.1";
    await find(host, "button", "Send")[0].click(); await P.settle();
  } finally { m.restore(); }
  assert.match(text(host.querySelector(".dtpl-ask-card")), /house_style: the Base's/);
  assert.equal(text(host.querySelector(".dtpl-ask-h")), "Ask Open");
  const S = P.sandbox();
  // A hand edit (the hand row's Apply path): the server closes the thread, the page says so.
  await P.dtplOpenSandbox(sb.id, { keep: true }); await P.settle();
  const ok = await E.call("applyDrawingTemplateOps", { id: sb.id, rev: S.sb.rev, ops: [{ op: "add_rule", rule: RULE }] });
  assert.equal(ok.status, 200);
  await P.dtplOpenSandbox(sb.id, { keep: true }); await P.settle();
  assert.equal(text(host.querySelector(".dtpl-ask-h")), "Ask Closed");
  assert.equal(host.querySelector(".dtpl-ask-h .dr-level").title, "sandbox changed", "review fix: the chip's title is the cause the server names, not 'closed'");
  const t1 = T("drawing_spec_turns").find((t) => t.change_id === sb.id);
  assert.equal(t1.thread_closed_reason, "moved");
  // Put forward (set by hand here; Decide's own path is the phase 6 tests'): no Ask row.
  const row = T("drawing_template_changes").find((x) => x.id === sb.id);
  row.state = "put_forward";
  await P.dtplOpenSandbox(sb.id); await P.settle();
  assert.equal(host.querySelector(".dtpl-ask"), null, "no Ask on a put-forward sandbox");
  P.dtplStop();
});

test("Suggest types: haiku proposes, the rows stay unticked; a suggestion ticks its row and sets the type; Assign stays the owner's",
  { skip }, async () => {
  const E = await env();
  const { P, dom, T } = E;
  const { text, find } = dom;
  const host = P.host;
  await P.dtplUntypedList(); await P.settle();
  assert.deepEqual(host.querySelectorAll("th").map(text), ["", "Part number", "Name", "Suggested"]);
  const m = Sim.installMessage([{ answer: { suggestions: [{ ref: "P1", type: "side_panel", reason: "a side panel by its name" }] } }]);
  try { await find(host, "button", "Suggest types")[0].click(); await P.settle(); }
  finally { m.restore(); }
  assert.equal(m.calls, 1);
  assert.equal(m.requests[0].model, "claude-haiku-4-5-20251001");
  const sent = P.seen.bodies.find(([a]) => a === "suggestPartTypes")[1];
  assert.deepEqual(sent.component_ids, ["c3"]);
  const pill = find(host, "button", "Side panel")[0];
  assert.ok(pill, text(host));
  assert.equal(pill.title, "a side panel by its name");
  assert.equal(host.querySelector(".dtpl-pick").checked, false, "unticked until he takes it");
  assert.ok(!P.seen.calls.includes("setComponentPartType"), "nothing assigned");
  assert.equal(T("bom_components").find((c) => c.id === "c3").part_type_id, null);
  await pill.click(); await P.settle();
  assert.equal(host.querySelector(".dtpl-pick").checked, true);
  assert.match(text(host.querySelector(".cs-bulk")), /^1 selected Part type/);
  assert.equal(host.querySelector(".cs-bulk select").value, "T1", "the suggested type in the bulk bar");
  assert.equal(find(host, "button", "Suggest types")[0].disabled, true, "every part has its suggestion");
  assert.ok(!P.seen.calls.includes("setComponentPartType"), "still nothing assigned: Assign is his");
});

test("review fix: a stream that drops before its turn event gives the words back and leaves no pending exchange", { skip }, async () => {
  const E = await env();
  const { P, dom, T } = E;
  const { text, find } = dom;
  const host = P.host;
  const sb = (await E.ok("createDrawingTemplateSandbox", { part_type_id: "T1", name: "pins" })).sandbox;
  await P.dtplOpenSandbox(sb.id); await P.settle();
  finishCatch(T, sb.id, { probe: false, summary: { parts: [{ key: "c1", status: "ok", holes: [HOLE], rules: [], base_default: ["H7"], overlaps: [] }], candidates: CANDS } });
  const real = E.ai.proposeDrawingRule;
  E.ai.proposeDrawingRule = async () => { const e = new Error("The connection dropped; the answer may still come"); e.code = "dropped"; throw e; };
  try {
    const input = host.querySelector(".dtpl-ask .dr-request-row input");
    input.value = "these are the lower pins";
    await find(host, "button", "Send")[0].click(); await P.settle();
  } finally { E.ai.proposeDrawingRule = real; }
  const S = P.sandbox();
  assert.equal(host.querySelector(".dtpl-ask .dr-request-row input").value, "these are the lower pins", "the sentence is back in the box");
  assert.deepEqual(S.ask.turns.filter((t) => t.state === "pending"), [], "no exchange stuck pending");
  assert.equal(S.ask.busy, false);
  assert.match(text(host.querySelector(".dtpl-ask")), /The connection dropped/);
  // A page read with no open thread fails an exchange still pending on the page (it never resolves otherwise).
  S.ask.thread = { id: "tX", sends_left: null }; S.ask.turns = [{ id: "u9", prompt: "x", reply: null, state: "pending", error: null }];
  await P.dtplOpenSandbox(sb.id, { keep: true }); await P.settle();
  assert.equal(S.ask.turns[0].state, "failed");
  P.dtplStop();
});

test("review fix: a Suggest pill of another type starts a new selection, so Assign never gives a row a type it was not suggested", { skip }, async () => {
  const E = await env();
  const { P, dom, T } = E;
  const { find } = dom;
  const host = P.host;
  T("part_types").push({ organization_id: ORG, id: "T2", key: "shelf", name: "Shelf type", sort_order: 20, sheet_family: "flat", reference_component_id: null, retired_at: null });
  T("bom_components").push({ organization_id: ORG, id: "c4", part_number: "RR-4", name: "Shelf M", type: "part", part_type_id: null });
  await P.dtplUntypedList(); await P.settle();
  const m = Sim.installMessage([{ answer: { suggestions: [{ ref: "P1", type: "side_panel", reason: "a" }, { ref: "P2", type: "shelf", reason: "b" }] } }]);
  try { await find(host, "button", "Suggest types")[0].click(); await P.settle(); }
  finally { m.restore(); }
  const picks = () => host.querySelectorAll(".dtpl-pick").map((cb) => cb.checked);
  await find(host, "button", "Side panel")[0].click(); await P.settle();
  assert.deepEqual(picks(), [true, false]);
  assert.equal(host.querySelector(".cs-bulk select").value, "T1");
  await find(host, "button", "Shelf type")[0].click(); await P.settle();
  assert.deepEqual(picks(), [false, true], "the side panel row is unticked: one type per selection");
  assert.equal(host.querySelector(".cs-bulk select").value, "T2");
  assert.ok(!P.seen.calls.includes("setComponentPartType"), "still nothing assigned");
});

test("the Ask's statics: Base and put-forward sandboxes have no row; focus is kept; the timer is cleared; bars on every call; no confirm()", () => {
  const paint = body("dtplSbPaint");
  assert.match(paint, /const askOn = !isBase && !put && !!S\.ask;/);
  assert.match(paint, /S\.handSlot\.contains\(focused\) \|\| S\.askSlot\.contains\(focused\)/);
  assert.match(body("dtplStop"), /if \(_dtplAskTimer\) \{ clearTimeout\(_dtplAskTimer\); _dtplAskTimer = null; \}/);
  assert.match(body("dtplOpenSandbox"), /askSlot: el\("div", \{ class: "dtpl-ask-slot" \}\)/);
  const send = body("dtplAskSend");
  assert.match(send, /await drBusy\(k\.sendBtn, async \(\) => \{/);
  assert.match(send, /\{ slot: k\.barSlot, ms: 12000, label: "Asking" \}/);
  assert.match(send, /return await dtplAskProbe\(S\);/, "one bar until the answer and the probe's counts are both there");
  assert.match(body("dtplAskAdd"), /dtplSbApply\(S, \[\{ op: "add_rule", rule \}\], \{ btn, errEl: k\.cardMsg, marks, turnId: k\.newest\.turn_id \}\)/);
  assert.match(body("dtplAskDiscard"), /drBusy\(btn,/);
  assert.match(body("dtplAskReprobe"), /drBusy\(null, \(\) => dtplAskProbe\(S\), \{ slot: k\.barSlot/);
  assert.match(body("dtplUntypedList"), /drBusy\(suggestBtn,/);
  assert.match(body("dtplSbWatchCatch"), /if \(it\.request && it\.request\.probe_rule != null\) return;/, "the page's own catch is never a probe");
  // Review fix: the probe that takes S.sel = "ask" clears the Rules pane's row highlight too.
  assert.match(body("dtplSbRulesPane"), /S\.syncSel = syncSel;/);
  assert.match(body("dtplAskProbe"), /S\.sel = "ask";\n\s*if \(S\.syncSel\) S\.syncSel\(\);/);
  for (const f of ["dtplAskSend", "dtplAskCard", "dtplAskAdd", "dtplAskDiscard", "dtplUntypedList"]) assert.doesNotMatch(body(f), /\bconfirm\(/, f);
  assert.match(css, /\.dtpl-ask-h \{ display: flex;/);
});
