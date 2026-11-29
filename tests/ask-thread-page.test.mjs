// The Ask thread, the page RUN (docs/ASK_THREAD.md §3.8, §4.1, §4.4, §5.4;
// DRAWINGS_TAB_UX.md §13.12). The Ask slot of the drawing surface (the block of
// assets/app.js between "begin: the Ask thread" and "end: the Ask thread") is
// evaluated under node on tests/helpers/mini-dom.mjs, over the real el(),
// setChildren, drBusy, drOpWords, drPatchStatusChip and postOps. Its API is the
// real assets/api.js (call() and callStream()), whose `fetch` is a fake server
// that answers JSON, or a stream delivered in pieces the test cuts at awkward
// places: inside an event, and between the two bytes of Ø.
//
// What this does NOT prove: layout, CSS, a browser's fetch and TextDecoder on a
// real network, the edge function delivering events as they are written
// (proof 14), the server's answers (they are scripted here; the server is
// tested by ask-thread-handler / ask-thread-api). drProgress is stood in for.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeDom, makeTimers } from "./helpers/mini-dom.mjs";
import { DIMS, HOLE8_LO, HOLE8_HI } from "./helpers/ask-thread-sim.mjs";
import * as SpecCore from "../supabase/functions/_shared/drawing-spec-core.mjs";

const app = readFileSync(new URL("../assets/app.js", import.meta.url), "utf8");
const apiSrc = readFileSync(new URL("../assets/api.js", import.meta.url), "utf8");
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
const BLOCK = between("    // ---- begin: the Ask thread", "    // ---- end: the Ask thread");
const AGAIN = between("    const again = _drSurfaceReopen.get(drawing.id);", "    return {\n      nodes:");

// ---- the fixture ----------------------------------------------------------
const enc = new TextEncoder();
const opOf = (at, tol, extra = {}) => ({ op: "override_dimension", at, kind: "depth", tol, reason: "tighter", level: "callout", above_scope: false, promotable: false, stays_on_drawing: false, targets: [], change: null, ...extra });
const RULE = { op: "set_hole_rule", D: 8, axis: "Z", depth_tol: "±0.1", reason: "class", level: "template", above_scope: false, promotable: true, stays_on_drawing: false, targets: [], change: null };
const answer = (o = {}) => ({
  thread: { id: "th1", seq: o.seq ?? 1, step: null, sends_left: 23, closed: o.closed ?? null, moved: o.moved ?? null },
  turn_id: o.turn_id ?? "t1", scope: o.scope ?? "drawing", reply: o.reply ?? "Both Ø8 depths are now +0.3 -0.1.",
  proposal: { summary: o.summary ?? "Tighten both Ø8 depths", operations: o.ops ?? [opOf(HOLE8_LO, "+0.3 -0.1"), opOf(HOLE8_HI, "+0.3 -0.1")], refusals: [], questions: o.questions ?? [], dropped: o.dropped ?? [] },
  usage: { model: "m", input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
});
const turnRow = (o) => ({ id: o.id, seq: o.seq, scope: o.scope ?? "drawing", prompt: o.prompt ?? "tighten depth", selection: o.selection ?? null, reply: o.reply ?? null, state: o.state ?? "answered", error: o.error ?? null, created_at: "2026-11-29T08:00:00Z", answered_at: null, created_by: "u1" });
/** threadView as getDrawingSpec paints it (contract §3.6). */
const threadOf = (o = {}) => ({
  id: "th1", key: "drawing:d1", created_at: "2026-11-29T08:00:00Z", created_by: "u1", closed: null, moved: null, sends_left: 22,
  step: o.step ?? null, turns: o.turns ?? [turnRow({ id: "t1", seq: 1, scope: o.scope ?? "drawing", reply: "Both Ø8 depths are now +0.3 -0.1." })],
  newest: o.newest === undefined ? { turn_id: "t1", scope: o.scope ?? "drawing", proposal: answer({ scope: o.scope }).proposal, applied: o.applied ?? null } : o.newest,
  request: o.request ?? null,
});
const baseSpec = (o = {}) => ({
  template: { name: "tplA", kind: "template", version: 3, current_version: 3 },
  template_scope: o.template_scope === undefined ? { open: true, code: null, reason: null } : o.template_scope,
  latest: { patch_id: "p2", seq: 2, status: "accepted", patch: {} }, head: { patch_id: "p2", seq: 2, status: "accepted", patch: {} },
  history: [], thread: o.thread ?? null, thread_last: o.thread_last ?? null, threads_closed: o.threads_closed ?? 0,
});

/** A body the test feeds: push(text | bytes), cut(text, at...) and end(). */
function pipe() {
  const q = []; let wake = null, ended = false;
  const kick = () => { if (wake) { const w = wake; wake = null; w(); } };
  return {
    push(x) { q.push(typeof x === "string" ? enc.encode(x) : x); kick(); },
    /** the text as bytes, cut at the given byte offsets */
    pushCut(textOrBytes, cuts) {
      const b = typeof textOrBytes === "string" ? enc.encode(textOrBytes) : textOrBytes;
      let at = 0;
      for (const c of [...cuts, b.length]) { if (c > at) this.push(b.slice(at, c)); at = c; }
    },
    end() { ended = true; kick(); },
    reader: {
      async read() {
        while (!q.length && !ended) await new Promise((r) => { wake = r; });
        if (q.length) return { value: q.shift(), done: false };
        return { value: undefined, done: true };
      },
      cancel() { ended = true; },
    },
  };
}
const ev = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;

/** The fake server behind fetch: scripted answers per action, getDrawingSpec from `spec`. */
function makeServer(spec) {
  const srv = { spec, calls: [], script: {} };
  srv.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    srv.calls.push({ url, action: body.action, body });
    const h = srv.script[body.action];
    let r = typeof h === "function" ? await h(body) : Array.isArray(h) ? h.shift() : h;
    if (!r) r = body.action === "getDrawingSpec" ? { json: srv.spec } : { json: {} };
    if (r.stream) {
      return { ok: true, status: 200, headers: { get: (k) => (/content-type/i.test(k) ? "text/event-stream; charset=utf-8" : null) },
        body: { getReader: () => r.stream.reader }, json: async () => { throw new Error("a stream"); } };
    }
    const status = r.status ?? 200;
    return { ok: status < 400, status, headers: { get: (k) => (/content-type/i.test(k) ? "application/json" : null) }, body: null, json: async () => r.json };
  };
  srv.of = (action) => srv.calls.filter((c) => c.action === action);
  return srv;
}

/** The Ask slot, alive. opts: spec, editable (default true), stream (default true). */
function mountAsk({ srv, dom, timers, stream = true, editable = true }) {
  const { document } = dom;
  const win = { PORTAL_CONFIG: { api: { functionUrl: "https://x.test/functions/v1/portal-api" } }, PortalSpecCore: SpecCore };
  const store = new Map();
  const ss = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  new Function("window", "fetch", "sessionStorage", "TextDecoder", apiSrc)(win, srv.fetch, ss, TextDecoder);
  const API = win.PortalAPI;
  const seen = { bars: [], modals: [], mounts: 0, inflight: 0 };
  const block = stream ? BLOCK : BLOCK.replace("const DR_ASK_STREAM = true;", "const DR_ASK_STREAM = false;");
  assert.notEqual(block, stream ? null : BLOCK, "the switch is one constant");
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
    // Stand-ins: a bar is its label and its state.
    function drProgress(opts = {}) {
      const node = el("span", { class: "bar" }, "[" + (opts.label || "") + "]");
      const p = { el: node, label: opts.label, state: "run", stage() {}, run() {}, done() { p.state = "done"; }, fail() { p.state = "fail"; }, jump() {}, stop() { p.state = "gone"; }, remove() { node.remove(); } };
      seen.bars.push(p);
      return p;
    }
    const drLoading = (text) => el("div", { class: "loading" }, text);
    function openModal(title, content) {
      const dialog = el("div", { class: "viewer-dialog" }, [el("h3", { class: "viewer-title" }, title), el("div", { class: "modal-body" }, content)]);
      document.body.appendChild(dialog); seen.modals.push(dialog);
      return () => { dialog.remove(); };
    }
    const _drSurfaceReopen = new Map();
    const host = el("div", { class: "rail" });
    document.body.appendChild(host);
    let current = null;
    async function reload() {
      const spec = await API.post("t", "getDrawingSpec", { drawing_id: "d1" });
      current = mount(spec);
    }
    function mount(spec) {
      seen.mounts++;
      const token = "t", drawing = { id: "d1", drawing_number: "DR-1" }, dims = DIMS;
      const editable = ${editable ? "true" : "false"};
      const core = specCore();
      const state = { latest: spec?.latest || null, head: spec?.head || null, history: [], sel: new Set(), region: null, sheets: null, scope: null, scopeChosen: false, touched: new Set() };
      const parentSeq = () => (state.latest ? Number(state.latest.seq) || 0 : 0);
      ${line("setMsg", "    ")}
      const markTouched = () => {}, paintPatch = () => {}, paintSpec = () => {}, syncRender = () => {};
      ${grab("postOps", "    ")}
      const promptSlot = el("div", {});
      const patchErr = el("div", { class: "dr-error", style: "display:none" });
      const rowEls = [], canOpen = () => false, openForm = () => {};
      host.replaceChildren(promptSlot, patchErr);
      ${block}
      paintPrompt();
      ${AGAIN}
      return { promptSlot, patchErr, state, ask, syncScope, send, threadLink };
    }
    return { host, mount: (spec) => (current = mount(spec)), reload, now: () => current };
  `;
  const page = new Function("API", "document", "window", "setTimeout", "clearTimeout", "seen", "DIMS", src)(
    API, document, win, timers.setTimeout, timers.clearTimeout, seen, DIMS);
  const settle = async (n = 60) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
  return { ...page, API, seen, settle };
}

function setup(spec, opts = {}) {
  const srv = makeServer(spec);
  const dom = makeDom();
  const timers = makeTimers();
  const P = mountAsk({ srv, dom, timers, ...opts });
  P.mount(spec);
  const { text, find } = dom;
  const root = () => P.now().promptSlot;
  const btn = (label, r = root()) => { const b = find(r, "button", label)[0]; assert.ok(b, `no button "${label}" in: ${text(r).slice(0, 500)}`); return b; };
  const noBtn = (label, r = root()) => assert.equal(find(r, "button", label).length, 0, `button "${label}" should not be there: ${text(r).slice(0, 300)}`);
  const field = () => root().querySelector("textarea");
  const card = () => root().querySelector(".dr-card-ops")?.closest(".dr-card") || root().querySelectorAll(".dr-card").find((c) => !c.classList.contains("dr-ask-me")) || null;
  const reqField = () => root().querySelector(".dr-request-row")?.querySelector("input") || null;
  const ticks = () => (card() ? card().querySelectorAll("input").filter((i) => i.attrs.type === "checkbox") : []);
  const conv = () => root().querySelector(".dr-ask");
  const scopeActive = () => root().querySelectorAll(".dr-scope-btn").filter((b) => b.classList.contains("is-active")).map(text);
  /** Type and press Send; waits for the whole Send (use startSend for a stream the test feeds). */
  const typeAndSend = async (words) => { field().value = words; const p = btn("Send").click(); await P.settle(); await p; await P.settle(); };
  /** Type and press Send; → { done } without waiting for the answer. */
  const startSend = async (words) => { field().value = words; const done = btn("Send").click(); await P.settle(); return { done }; };
  /** The chip with these words (the innermost node: the Scope row's slot has the same text). */
  const chip = (words) => root().querySelectorAll("span").filter((n) => text(n) === words).at(-1) || null;
  return { startSend, chip, srv, dom, timers, P, text, find, root, btn, noBtn, field, card, reqField, ticks, conv, scopeActive, typeAndSend };
}

// ---------------------------------------------------------------------------

test("a streamed Send: the words at once, the reply growing, the card only at answer, the bar from Send to answer; cut inside an event and inside Ø", async () => {
  const S = setup(baseSpec());
  const { srv, P, text, root, btn, card, conv } = S;
  // ---- the first Send opens the thread
  let s1 = pipe();
  srv.script.proposeDrawingSpecOps = () => ({ stream: s1 });
  S.field().value = "tighten depth on these";
  const sent = btn("Send").click();
  await P.settle();
  assert.match(text(conv()), /tighten depth on these drawing/, "the words and their scope stand before any event");
  assert.equal(S.field().value, "", "the words left the box for the conversation");
  assert.equal(P.seen.bars.at(-1).label, "Asking");
  assert.equal(P.seen.bars.at(-1).state, "run");
  assert.ok(btn("This drawing").disabled && btn("Send").disabled && S.field().disabled, "nothing else can be pressed");
  const body = srv.of("proposeDrawingSpecOps")[0].body;
  assert.deepEqual({ threaded: body.threaded, thread_id: body.thread_id, after_turn_id: body.after_turn_id, unticked: body.unticked, stream: body.stream, scope: body.scope },
    { threaded: true, thread_id: null, after_turn_id: null, unticked: [], stream: true, scope: "drawing" });
  assert.match(srv.of("proposeDrawingSpecOps")[0].url, /\/portal-ai$/, "HEAVY_ROUTES still routes it to portal-ai");

  // turn, then a reply cut in the middle of the event and between the two bytes of Ø
  s1.push(ev("turn", { thread_id: "th1", turn_id: "t1", seq: 1, scope: "drawing" }));
  const r1 = enc.encode(ev("reply", { text: "Both Ø8" }));
  const oAt = r1.indexOf(0xc3) + 1; // inside Ø (C3 98)
  s1.pushCut(r1, [5, oAt]);
  await P.settle();
  assert.match(text(conv()), /Both Ø8$/, "the reply so far, Ø whole");
  s1.push(": keep-alive\n\n");
  s1.pushCut(ev("reply", { text: "Both Ø8 depths are now" }), [3]);
  await P.settle();
  assert.match(text(conv()), /Both Ø8 depths are now$/);
  assert.equal(card(), null, "no card before the answer");
  assert.equal(P.seen.bars.at(-1).state, "run", "the bar does not stop when the reply starts");
  s1.pushCut(ev("answer", answer()), [40, 41, 200]);
  s1.end();
  await sent; await P.settle();
  assert.equal(P.seen.bars.at(-1).state, "done");
  assert.match(text(conv()), /Both Ø8 depths are now \+0\.3 -0\.1\./, "the stored reply replaces the streamed text");
  assert.ok(card(), "the card at answer");
  assert.match(text(card()), /^Operations drawing/, "the scope badge at the right of the first heading");
  assert.equal(S.reqField().value, "Tighten both Ø8 depths", "the Request line drafted from the summary");
  assert.ok(!btn("Apply").disabled);
  assert.match(text(root()), /Open/, "the chip of an open thread");
  assert.equal(srv.of("getDrawingSpec").length, 0, "the answer paints without a surface reload");

  // ---- a second Send in the same thread: the old card stays, its Apply disabled, until the answer
  const before = text(card()), cardNode = card();
  S.ticks()[1].checked = false; await S.ticks()[1].fire("change");
  let s2 = pipe();
  srv.script.proposeDrawingSpecOps = () => ({ stream: s2 });
  S.field().value = "only the lower one, and name it";
  const sent2 = btn("Send").click();
  await P.settle();
  const b2 = srv.of("proposeDrawingSpecOps")[1].body;
  assert.deepEqual({ thread_id: b2.thread_id, after_turn_id: b2.after_turn_id, unticked: b2.unticked }, { thread_id: "th1", after_turn_id: "t1", unticked: [1] });
  assert.ok(btn("Apply").disabled && btn("Discard", card()).disabled, "Apply and Discard wait while a Send is in flight");
  s2.push(ev("turn", { thread_id: "th1", turn_id: "t2", seq: 2, scope: "drawing" }));
  s2.push(ev("reply", { text: "Only H6" }));
  await P.settle();
  assert.equal(text(card()), before, "the card does not change before answer");
  assert.equal(card(), cardNode, "not even repainted");
  const a2 = answer({ turn_id: "t2", seq: 2, reply: "Only H6 now.", summary: "Tighten H6 depth", ops: [{ ...opOf(HOLE8_LO, "+0.2 -0.1"), change: "changed" }], dropped: [{ op: "override_dimension", at: HOLE8_HI, kind: "depth", tol: "+0.3 -0.1", reason: "tighter" }] });
  s2.push(ev("answer", a2)); s2.end();
  await sent2; await P.settle();
  assert.match(text(card()), /changed/, "what changed is marked on the card");
  assert.match(text(card()), /Dropped \(1\)/);
  assert.equal(S.ticks().length, 1, "the second answer replaces the card");
  assert.match(text(conv()), /Earlier \(1\)/, "Earlier counts the older exchanges");
  assert.doesNotMatch(text(conv()), /tighten depth on these/, "collapsed to the newest exchange");
  await btn("Earlier (1)").click();
  assert.match(text(conv()), /tighten depth on these drawing Both Ø8 depths are now \+0\.3 -0\.1\./);
});

test("an error event: the reply goes, the exchange is Failed, the words are back; the next Send names the thread", async () => {
  const S = setup(baseSpec());
  const { srv, P, text, btn, conv } = S;
  const s = pipe();
  srv.script.proposeDrawingSpecOps = () => ({ stream: s });
  const { done: sent } = await S.startSend("tighten depth");
  s.push(ev("turn", { thread_id: "th1", turn_id: "t1", seq: 1, scope: "drawing" }));
  s.push(ev("reply", { text: "Both" }));
  await P.settle();
  assert.match(text(conv()), /Both/);
  s.push(ev("error", { error: "AI request failed: overloaded", status: 502 })); s.end();
  await sent; await P.settle();
  assert.doesNotMatch(text(conv()), /Both/, "the partly written reply is removed");
  assert.match(text(conv()), /tighten depth drawing Failed/);
  assert.equal(S.field().value, "tighten depth", "the words back in the box");
  assert.match(text(S.root()), /AI request failed: overloaded/);
  assert.equal(P.seen.bars.at(-1).state, "fail");
  assert.ok(!btn("Send").disabled && !S.field().disabled);
  srv.script.proposeDrawingSpecOps = () => ({ json: answer() });
  await btn("Send").click(); await P.settle();
  const b = srv.of("proposeDrawingSpecOps")[1].body;
  assert.equal(b.thread_id, "th1", "the failed first Send opened the thread; the retry names it");
  assert.equal(b.after_turn_id, null, "no answered turn yet");
});

test("a stream that ends without answer: the page asks for the turn's state every 3 s, then reads the thread once", async () => {
  const S = setup(baseSpec());
  const { srv, P, text, timers, conv, card } = S;
  const s = pipe();
  srv.script.proposeDrawingSpecOps = () => ({ stream: s });
  const { done: sent } = await S.startSend("tighten depth");
  s.push(ev("turn", { thread_id: "th1", turn_id: "t1", seq: 1, scope: "drawing" }));
  s.push(ev("reply", { text: "Both Ø8" }));
  s.end();
  await P.settle();
  assert.equal(P.seen.bars.at(-1).state, "run", "the bar runs while it waits");
  srv.script.getDrawingSpecTurnState = [{ json: { turn_id: "t1", state: "pending" } }, { json: { turn_id: "t1", state: "answered" } }];
  assert.equal(timers.size, 1);
  await timers.turn(); await P.settle();
  assert.equal(srv.of("getDrawingSpecTurnState").length, 1);
  assert.deepEqual(srv.of("getDrawingSpecTurnState")[0].body, { action: "getDrawingSpecTurnState", token: "t", drawing_id: "d1", turn_id: "t1" });
  assert.equal(srv.of("getDrawingSpec").length, 0, "the surface is not repainted while it waits");
  srv.spec = baseSpec({ thread: threadOf() });
  await timers.turn(); await P.settle();
  await sent;
  assert.equal(srv.of("getDrawingSpecTurnState").length, 2);
  assert.equal(srv.of("getDrawingSpec").length, 1, "the thread is read once");
  assert.match(text(conv()), /Both Ø8 depths are now \+0\.3 -0\.1\./);
  assert.ok(card());
});

test("a page painted with a pending turn: the words, the bar, the poll; stops when the surface is left", async () => {
  const pending = threadOf({ turns: [turnRow({ id: "t1", seq: 1, reply: "Both Ø8 depths are now +0.3 -0.1." }), turnRow({ id: "t2", seq: 2, prompt: "and name it", state: "pending" })] });
  const S = setup(baseSpec({ thread: pending }));
  const { srv, P, text, timers, conv, btn } = S;
  await P.settle();
  assert.match(text(conv()), /and name it drawing/);
  assert.equal(P.seen.bars.at(-1).label, "Asking");
  assert.ok(btn("Send").disabled && btn("Apply").disabled, "the thread is busy");
  srv.script.getDrawingSpecTurnState = () => ({ json: { turn_id: "t2", state: "failed" } });
  srv.spec = baseSpec({ thread: threadOf({ turns: [pending.turns[0], { ...pending.turns[1], state: "failed", error: "no answer" }] }) });
  await timers.turn(); await P.settle();
  assert.equal(srv.of("getDrawingSpec").length, 1);
  assert.match(text(S.conv()), /and name it drawing Failed/);
  // A second pending page, left before the poll: it asks nothing.
  const S2 = setup(baseSpec({ thread: pending }));
  await S2.P.settle();
  S2.P.host.replaceChildren();
  await S2.timers.turn(); await S2.P.settle();
  assert.equal(S2.srv.of("getDrawingSpecTurnState").length, 0, "the asking stops when the surface is left");
});

test("the switch off: the same Send goes through call() and paints once", async () => {
  const S = setup(baseSpec(), { stream: false });
  const { srv, P, text, card, conv } = S;
  srv.script.proposeDrawingSpecOps = () => ({ json: answer() });
  await S.typeAndSend("tighten depth");
  const b = srv.of("proposeDrawingSpecOps")[0].body;
  assert.equal(b.stream, false);
  assert.equal(b.threaded, true);
  assert.match(text(conv()), /Both Ø8 depths are now/);
  assert.ok(card());
  assert.equal(P.seen.bars.at(-1).state, "done");
});

test("scope: never locked, moved in a thread only by a click; the card keeps the answer's scope; Promote only for a Template answer", async () => {
  const S = setup(baseSpec({ thread: threadOf({ scope: "callout" }) }));
  const { P, text, btn, card, scopeActive } = S;
  assert.deepEqual(scopeActive(), ["This callout"], "an open thread painted from the server sets the control to the newest answer's scope");
  assert.ok(!btn("This callout").disabled, "This callout stays offered while the run continues, nothing marked");
  assert.ok(!btn("This drawing").disabled && !btn("Template tplA v3").disabled, "the buttons stay enabled in an open thread");
  await btn("This drawing").click();
  assert.deepEqual(scopeActive(), ["This drawing"]);
  // marking a row does not move the control in a thread
  P.now().state.sel.add(`${DIMS[1].sheet}|${DIMS[1].feature}|${DIMS[1].kind}`); P.now().syncScope();
  assert.deepEqual(scopeActive(), ["This drawing"], "marking a row in an open thread does not move the control");
  assert.match(text(card()), /^Operations callout/, "the card's badge is the answer's scope, not the control's");
  assert.ok(btn("Apply", card()), "and its button");
  await btn("Template tplA v3").click();
  assert.ok(btn("Apply", card()), "clicking Template does not turn the card into a Promote");
  // A Template answer offers Promote.
  S.srv.script.proposeDrawingSpecOps = () => ({ json: answer({ turn_id: "t2", scope: "template", ops: [RULE] }) });
  await S.typeAndSend("make it the rule for every Ø8");
  assert.equal(S.srv.of("proposeDrawingSpecOps")[0].body.scope, "template");
  assert.ok(btn("Promote to tplA v4", card()));
  assert.match(text(card()), /^Operations template/);
  assert.match(text(S.conv()), /make it the rule for every Ø8 template/, "each exchange shows its scope");
  await btn("Earlier (1)").click();
  assert.match(text(S.conv()), /tighten depth callout/);
  // Promote carries the confirmed request.
  S.srv.script.promoteDrawingSpecOps = () => ({ json: { ok: true } });
  S.srv.spec = baseSpec({ thread_last: { id: "th1", closed: "applied", moved: null, closed_at: "2026-11-29T09:00:00Z", request: "Ø8 rule", step_seq: 3 }, threads_closed: 1 });
  await btn("Promote to tplA v4").click(); await P.settle();
  const pb = S.srv.of("promoteDrawingSpecOps")[0].body;
  assert.equal(pb.turn_id, "t2"); assert.equal(pb.after_turn_id, "t2"); assert.equal(pb.request, "Tighten both Ø8 depths"); assert.equal(pb.note, pb.request);
  assert.equal(pb.ops[0].op, "set_hole_rule"); assert.ok(!("promotable" in pb.ops[0]) && !("change" in pb.ops[0]), "no page field reaches the server");
  assert.match(text(S.root()), /Closed Threads \(1\)/, "after the repaint the thread is in Threads (n)");
  assert.equal(S.chip("Closed").getAttribute("title"), "promoted");
});

test("Template closed by the gate: disabled with the server's sentence; an older function reads spec.template as v479", () => {
  const S = setup(baseSpec({ template_scope: { open: false, code: "base", reason: "Change the Base on Drawing Templates" } }));
  const t = S.btn("Template");
  assert.ok(t.disabled);
  assert.equal(t.getAttribute("title"), "Change the Base on Drawing Templates");
  const old = baseSpec(); delete old.template_scope; delete old.thread; delete old.thread_last; delete old.threads_closed;
  const S2 = setup(old);
  assert.ok(!S2.btn("Template tplA v3").disabled, "v479: the Template button from spec.template");
  assert.doesNotMatch(S2.text(S2.root()), /Open|Threads/);
});

test("ticks and the Request line: unticking redrafts it from the ticked ops, Apply waits for a line; Apply sends the confirmed request and reloads", async () => {
  const S = setup(baseSpec({ thread: threadOf() }));
  const { srv, P, btn, ticks, reqField } = S;
  assert.equal(reqField().value, "Tighten both Ø8 depths");
  ticks()[1].checked = false; await ticks()[1].fire("change");
  const one = reqField().value;
  assert.ok(one && one !== "Tighten both Ø8 depths", "a different ticked set redrafts the line from the ticked ops");
  assert.ok(!btn("Apply").disabled, "the redrafted line is enough for Apply");
  ticks()[1].checked = true; await ticks()[1].fire("change");
  assert.equal(reqField().value, "Tighten both Ø8 depths", "back to the offered set: the summary again");
  ticks()[1].checked = false; await ticks()[1].fire("change");
  assert.equal(reqField().value, one);
  reqField().value = ""; await reqField().fire("input");
  assert.ok(btn("Apply").disabled, "Apply waits for a line");
  reqField().value = "Tighten the lower Ø8 depth"; await reqField().fire("input");
  assert.ok(!btn("Apply").disabled);
  srv.script.applyDrawingSpecOps = () => ({ json: { patch_id: "p3", seq: 3, patch: {}, touched: [], thread: { id: "th1", step: { patch_id: "p3", seq: 3 } } } });
  srv.spec = baseSpec({ thread: threadOf({ step: { patch_id: "p3", seq: 3, status: "proposed", job_id: null, turn_id: "t1" }, applied: { seq: 3, taken: [0], left: [1] }, request: "Tighten the lower Ø8 depth" }) });
  await btn("Apply").click(); await P.settle();
  const ab = srv.of("applyDrawingSpecOps")[0].body;
  assert.deepEqual({ origin: ab.origin, turn_id: ab.turn_id, after_turn_id: ab.after_turn_id, request: ab.request, prompt: ab.prompt, parent_seq: ab.parent_seq },
    { origin: "dialogue", turn_id: "t1", after_turn_id: "t1", request: "Tighten the lower Ø8 depth", prompt: "Tighten the lower Ø8 depth", parent_seq: 2 });
  assert.equal(ab.ops.length, 1);
  assert.ok(!("level" in ab.ops[0]) && !("change" in ab.ops[0]) && !("targets" in ab.ops[0]));
  assert.equal(srv.of("getDrawingSpec").length, 1, "reloaded after the Apply");
  // the repaint from the server: the left-out op unticked, the chip Applied #3, Apply disabled until the ticks change
  assert.deepEqual(S.ticks().map((c) => c.checked), [true, false], "after an Apply of part of a proposal the left-out op is painted unticked");
  assert.match(S.text(S.root()), /Applied #3/);
  assert.equal(S.reqField().value, "Tighten the lower Ø8 depth", "the confirmed request");
  assert.ok(S.btn("Apply").disabled);
  S.ticks()[1].checked = true; await S.ticks()[1].fire("change");
  assert.ok(S.reqField().value && S.reqField().value !== "Tighten the lower Ø8 depth", "redrafted for both ticked ops");
  assert.ok(!S.btn("Apply").disabled, "a change of ticks gives Apply something to apply");
});

test("v482: an op offered unticked (wider than the marked callout) — the offered line is drafted from the ticked ops, the hover says why; nothing ticked leaves the field plainly empty", async () => {
  const pr = answer({ scope: "callout", ops: [opOf(HOLE8_LO, "+0.3 -0.1"), { ...RULE, above_scope: true }] }).proposal;
  const S = setup(baseSpec({ thread: threadOf({ scope: "callout", newest: { turn_id: "t1", scope: "callout", proposal: pr, applied: null } }) }));
  const { btn, ticks, reqField } = S;
  assert.deepEqual(ticks().map((c) => c.checked), [true, false], "the wider op is offered unticked");
  const offered = reqField().value;
  assert.ok(offered && offered !== "Tighten both Ø8 depths", "the summary names both: not the offered line when an op is offered unticked");
  assert.equal(reqField().getAttribute("placeholder"), null, "no placeholder");
  assert.equal(ticks()[1].getAttribute("title"), "Wider than the marked callout — tick to include");
  assert.equal(ticks()[0].getAttribute("title"), null);
  assert.ok(!btn("Apply").disabled);
  ticks()[1].checked = true; await ticks()[1].fire("change");
  assert.ok(reqField().value.startsWith(offered + "; "), "ticking the wider op adds its words");
  ticks()[1].checked = false; await ticks()[1].fire("change");
  assert.equal(reqField().value, offered, "back to the offered set: the offered line");
  ticks()[0].checked = false; await ticks()[0].fire("change");
  assert.equal(reqField().value, "", "nothing ticked: empty");
  assert.equal(reqField().getAttribute("placeholder"), null, "and it looks empty");
  assert.ok(btn("Apply").disabled);
});

test("an answer that closes the thread (moved): no Apply, no Request row, the chip Closed; the next Send opens a new thread", async () => {
  const S = setup(baseSpec({ thread: threadOf() }));
  const { srv, P, text, card, noBtn } = S;
  srv.script.proposeDrawingSpecOps = () => ({ json: answer({ turn_id: "t2", closed: "moved", moved: "patch changed" }) });
  await S.typeAndSend("and the upper one");
  assert.ok(card());
  noBtn("Apply", card()); noBtn("Discard", card());
  assert.equal(S.reqField(), null);
  assert.ok(S.chip("Closed")); assert.equal(S.chip("Closed").getAttribute("title"), "patch changed");
  assert.match(text(S.conv()), /and the upper one drawing Both Ø8/, "the reply he watched stays");
  srv.script.proposeDrawingSpecOps = () => ({ json: answer({ turn_id: "t9" }) });
  await S.typeAndSend("start again");
  const b = srv.of("proposeDrawingSpecOps")[1].body;
  assert.deepEqual({ thread_id: b.thread_id, after_turn_id: b.after_turn_id }, { thread_id: null, after_turn_id: null });
  assert.doesNotMatch(text(S.conv()), /and the upper one/, "the closed thread left the rail");
  assert.match(text(S.root()), /Threads \(1\)/);
});

test("409s from Send: a full thread disables Send with the reason; any other repaints with the words back", async () => {
  const S = setup(baseSpec({ thread: threadOf() }));
  const { srv, P, btn } = S;
  srv.script.proposeDrawingSpecOps = () => ({ status: 409, json: { error: "This conversation has reached 24 Sends; apply or discard it", thread_full: "sends" } });
  await S.typeAndSend("once more");
  assert.ok(btn("Send").disabled);
  assert.equal(btn("Send").getAttribute("title"), "This conversation has reached 24 Sends; apply or discard it");
  assert.match(S.text(S.root()), /reached 24 Sends/);
  assert.equal(srv.of("getDrawingSpec").length, 0, "no reload");
  assert.ok(!btn("Apply").disabled, "the card is still in reach");
  // stale: the surface repaints and the words are back in the box, the sentence under it
  const S2 = setup(baseSpec({ thread: threadOf() }));
  S2.srv.script.proposeDrawingSpecOps = () => ({ status: 409, json: { error: "The conversation has a newer answer; reload", thread: threadOf() } });
  await S2.typeAndSend("tighter");
  await S2.P.settle();
  assert.equal(S2.srv.of("getDrawingSpec").length, 1);
  assert.equal(S2.field().value, "tighter");
  assert.match(S2.text(S2.root()), /The conversation has a newer answer; reload/);
  // a 400 before the stream: no turn stored, the line goes, the words back
  const S3 = setup(baseSpec());
  S3.srv.script.proposeDrawingSpecOps = () => ({ status: 400, json: { error: "This callout needs a marked dimension; mark one on the sheet or choose This drawing" } });
  await S3.typeAndSend("tighter");
  assert.equal(S3.conv(), null, "a refused Send leaves no exchange");
  assert.equal(S3.field().value, "tighter");
  assert.match(S3.text(S3.root()), /needs a marked dimension/);
});

test("Discard on the card names the thread and the answer, then repaints", async () => {
  const S = setup(baseSpec({ thread: threadOf() }));
  S.srv.script.discardDrawingSpecTurn = () => ({ json: { ok: true, discarded: true, thread_closed: "discarded" } });
  S.srv.spec = baseSpec({ thread_last: { id: "th1", closed: "discarded", moved: null, closed_at: "2026-11-29T09:00:00Z", request: null, step_seq: null }, threads_closed: 1 });
  await S.btn("Discard", S.card()).click(); await S.P.settle();
  assert.deepEqual(S.srv.of("discardDrawingSpecTurn")[0].body, { action: "discardDrawingSpecTurn", token: "t", drawing_id: "d1", turn_id: "t1", after_turn_id: "t1" });
  assert.equal(S.card(), null);
  assert.match(S.text(S.root()), /Closed Threads \(1\)/);
});

test("a released issue: the chip and Threads (n) are painted, the Ask row is not; Threads opens a thread read-only", async () => {
  const spec = baseSpec({ thread_last: { id: "th1", closed: "kept", moved: null, closed_at: "2026-11-29T09:00:00Z", request: "Tighten both Ø8 depths", step_seq: 3 }, threads_closed: 2 });
  const S = setup(spec, { editable: false });
  const { srv, P, text, root, btn } = S;
  assert.equal(S.field(), null, "no Ask field");
  assert.equal(root().querySelectorAll(".dr-scope-btn").length, 0);
  assert.equal(text(root()), "Kept #3 Threads (2)");
  srv.script.listDrawingSpecThreads = () => ({ json: { threads: [
    { ...threadOf({ step: { patch_id: "p3", seq: 3, status: "accepted", job_id: null, turn_id: "t1" } }), closed: "kept", closed_at: "2026-11-29T09:00:00Z", first_words: "tighten depth", step_seq: 3, request: "Tighten both Ø8 depths" },
    { ...threadOf(), id: "th0", closed: "moved", moved: "new issue", closed_at: "2026-11-28T09:00:00Z", first_words: "name the edge", step_seq: null, request: null },
  ] } });
  await btn("Threads (2)").click(); await P.settle();
  const modal = P.seen.modals.at(-1);
  assert.match(text(modal), /Threads/);
  assert.match(text(modal), /Tighten both Ø8 depths Kept #3/);
  assert.match(text(modal), /name the edge Closed/);
  await btn("Tighten both Ø8 depths", modal).click();
  assert.match(text(modal), /tighten depth drawing Both Ø8 depths are now/);
  S.noBtn("Apply", modal);
  assert.ok(modal.querySelectorAll("input").every((i) => i.disabled), "the last card is read-only");
});

test("api.js: a refusal is call()'s error; a JSON 200 resolves; a stream with neither answer nor error rejects as dropped", async () => {
  const run = async (resp) => {
    const win = { PORTAL_CONFIG: { api: { functionUrl: "https://x.test/functions/v1/portal-api" } } };
    const ss = { getItem: () => null, setItem() {}, removeItem() {} };
    new Function("window", "fetch", "sessionStorage", "TextDecoder", apiSrc)(win, async () => resp, ss, TextDecoder);
    const events = [];
    try { return { ok: await win.PortalAPI.postStream("t", "proposeDrawingSpecOps", {}, (n, d) => events.push([n, d])), events }; }
    catch (e) { return { e, events }; }
  };
  const jsonRes = (status, json) => ({ ok: status < 400, status, headers: { get: () => "application/json" }, json: async () => json });
  const r1 = await run(jsonRes(409, { error: "This drawing has an open conversation", thread: { id: "th1" } }));
  assert.equal(r1.e.message, "This drawing has an open conversation"); assert.equal(r1.e.status, 409); assert.equal(r1.e.body.thread.id, "th1");
  const r2 = await run(jsonRes(200, { turn_id: "t1" }));
  assert.deepEqual(r2.ok, { turn_id: "t1" });
  const p = pipe();
  const streamRes = { ok: true, status: 200, headers: { get: () => "text/event-stream; charset=utf-8" }, body: { getReader: () => p.reader } };
  p.pushCut("event: turn\r\ndata: {\"turn_id\":\"t1\"}\r\n\r\n: keep-alive\r\n\r\nevent: reply\r\ndata: {\"text\":\"Ø\"}\r\n\r\n", [10, 45, 90]);
  p.end();
  const r3 = await run(streamRes);
  assert.equal(r3.e.code, "dropped"); assert.equal(r3.e.status, 0); assert.equal(r3.e.message, "The connection was lost before the answer");
  assert.deepEqual(r3.events, [["turn", { turn_id: "t1" }], ["reply", { text: "Ø" }]], "CRLF, a comment and cuts anywhere give the same events");
  const p4 = pipe();
  p4.push(ev("error", { error: "no answer in time", status: 504 })); p4.end();
  const r4 = await run({ ...streamRes, body: { getReader: () => p4.reader } });
  assert.equal(r4.e.code, "stream"); assert.equal(r4.e.status, 504); assert.equal(r4.e.message, "no answer in time");
  assert.doesNotMatch(apiSrc.slice(apiSrc.indexOf("async function call("), apiSrc.indexOf("async function callStream(")), /getReader/, "call() is untouched");
});

// ---- review fixes (2026-11-29) --------------------------------------------------
test("a connection lost before the headers: the Send reads as dropped, the thread is read, and holds it or gives the words back", async () => {
  // The server stored it: the reload paints the pending turn and polls; the words are not put back.
  const S = setup(baseSpec());
  S.srv.script.proposeDrawingSpecOps = () => { throw new TypeError("Failed to fetch"); };
  const { done } = await S.startSend("tighten depth");
  assert.match(S.text(S.conv()), /tighten depth/, "the exchange stays while the thread is read");
  assert.equal(S.P.seen.bars.at(-1).state, "run");
  S.srv.spec = baseSpec({ thread: threadOf({ turns: [turnRow({ id: "t1", seq: 1, prompt: "tighten depth", state: "pending" })], newest: null }) });
  await S.timers.turn(); await S.P.settle(); await done;
  assert.equal(S.srv.of("getDrawingSpec").length, 1, "the thread is read once");
  assert.equal(S.field().value, "", "a stored Send is not offered again");
  assert.doesNotMatch(S.text(S.root()), /Failed to fetch/);
  assert.match(S.text(S.conv()), /tighten depth/);
  assert.equal(S.P.seen.bars.at(-1).state, "run", "the pending turn's bar and poll");
  // Not stored: the words come back with the reason.
  const S2 = setup(baseSpec());
  S2.srv.script.proposeDrawingSpecOps = () => { throw new TypeError("Failed to fetch"); };
  const r2 = await S2.startSend("tighten depth");
  await S2.timers.turn(); await S2.P.settle(); await r2.done;
  assert.equal(S2.field().value, "tighten depth");
  assert.match(S2.text(S2.root()), /Failed to fetch/);
});

test("after a moved answer, a refused Send of a new thread: Threads (1) is on the Scope row; the chip follows the new thread from its turn event", async () => {
  const S = setup(baseSpec({ thread: threadOf() }));
  S.srv.script.proposeDrawingSpecOps = () => ({ json: answer({ turn_id: "t2", closed: "moved", moved: "patch changed" }) });
  await S.typeAndSend("and the upper one");
  assert.ok(S.chip("Closed"));
  S.srv.script.proposeDrawingSpecOps = () => ({ status: 400, json: { error: "This callout needs a marked dimension; mark one on the sheet or choose This drawing" } });
  await S.typeAndSend("start again");
  assert.equal(S.chip("Closed"), null, "the closed thread's chip left with it");
  assert.match(S.text(S.root()), /Threads \(1\)/);
  // A Send of a new thread after a reload: the turn event turns the last thread's chip to Open.
  const S2 = setup(baseSpec({ thread_last: { id: "th0", closed: "kept", moved: null, closed_at: "2026-11-29T09:00:00Z", request: "x", step_seq: 3 }, threads_closed: 1 }));
  assert.ok(S2.chip("Kept #3"));
  const p = pipe();
  S2.srv.script.proposeDrawingSpecOps = () => ({ stream: p });
  const { done } = await S2.startSend("tighten depth");
  p.push(ev("turn", { thread_id: "th1", turn_id: "t1", seq: 1, scope: "drawing" }));
  await S2.P.settle();
  assert.equal(S2.chip("Kept #3"), null);
  assert.ok(S2.chip("Open"));
  p.push(ev("answer", answer())); p.end();
  await done; await S2.P.settle();
});

test("Earlier (n) opens newest first: the exchange before the newest sits right under it", async () => {
  const turns = [1, 2, 3].map((n) => turnRow({ id: `t${n}`, seq: n, prompt: `msg${n}`, reply: `reply${n}` }));
  const S = setup(baseSpec({ thread: threadOf({ turns, newest: { turn_id: "t3", scope: "drawing", proposal: answer().proposal, applied: null } }) }));
  await S.btn("Earlier (2)").click(); await S.P.settle();
  const order = S.text(S.conv()).match(/msg\d/g);
  assert.deepEqual(order, ["msg3", "msg2", "msg1"]);
});

test("Apply refused as not in the answer: the reasons, or the server's sentence when the list has none, under the card", async () => {
  for (const rejected of [[{ index: 0, reason: "An operation sent is not in the answer it names" }], [0]]) {
    const S = setup(baseSpec({ thread: threadOf() }));
    S.srv.script.applyDrawingSpecOps = () => ({ status: 400, json: { error: "An operation sent is not in the answer it names", rejected } });
    await S.btn("Apply", S.card()).click(); await S.P.settle();
    assert.match(S.text(S.card()), /An operation sent is not in the answer it names/, JSON.stringify(rejected));
  }
});

test("History: a dialogue step links to its closed thread and opens it; none for the thread on the rail; the slot is in the rail without a dimension list", async () => {
  const S = setup(baseSpec({ thread: threadOf(), threads_closed: 1 }));
  const page = S.P.now();
  assert.equal(page.threadLink({ origin: "click", turn_id: null }), null);
  assert.equal(page.threadLink({ origin: "dialogue", turn_id: "t1" }), null, "the open thread is on the rail");
  const link = page.threadLink({ origin: "dialogue", turn_id: "t0b" });
  assert.equal(S.text(link), "Thread");
  S.srv.script.listDrawingSpecThreads = () => ({ json: { threads: [
    { ...threadOf({ turns: [turnRow({ id: "t0a", seq: 1, prompt: "name the edge" }), turnRow({ id: "t0b", seq: 2, prompt: "and the back edge" })], newest: null }), id: "th0", closed: "kept", closed_at: "2026-11-28T09:00:00Z", first_words: "name the edge", step_seq: 2, request: "Edges" },
  ] } });
  await link.click(); await S.P.settle();
  const modal = S.P.seen.modals.at(-1);
  assert.match(S.text(modal), /name the edge drawing.*and the back edge drawing/, "the thread opened");
  // The History line and the History modal both carry it; promptSlot is in the rail when there are no dimensions.
  assert.match(app, /drPatchStatusChip\(h\.status\),\n      threadLink\(h\),\n    \]\.filter\(Boolean\)\);/);
  assert.match(app, /el\("td", \{\}, \[threadLink\(h\), action\]\.filter\(Boolean\)\)/);
  assert.match(app, /if \(!dims\.length\) dimsNodes\.push\(promptSlot, /);
});

test("api.js: a fetch that fails before the headers, and a 5xx that is not the function's JSON, reject as dropped; the function's 502 does not", async () => {
  const run = async (fetchImpl) => {
    const win = { PORTAL_CONFIG: { api: { functionUrl: "https://x.test/functions/v1/portal-api" } } };
    const ss = { getItem: () => null, setItem() {}, removeItem() {} };
    new Function("window", "fetch", "sessionStorage", "TextDecoder", apiSrc)(win, fetchImpl, ss, TextDecoder);
    try { return { ok: await win.PortalAPI.postStream("t", "proposeDrawingSpecOps", {}, () => {}) }; } catch (e) { return { e }; }
  };
  const r1 = await run(async () => { throw new TypeError("Failed to fetch"); });
  assert.deepEqual([r1.e.code, r1.e.status, r1.e.message], ["dropped", 0, "Failed to fetch"]);
  const r2 = await run(async () => ({ ok: false, status: 504, headers: { get: () => "text/html" }, json: async () => { throw new SyntaxError("not json"); } }));
  assert.deepEqual([r2.e.code, r2.e.message], ["dropped", "Request failed (HTTP 504)"]);
  const r3 = await run(async () => ({ ok: false, status: 502, headers: { get: () => "application/json" }, json: async () => ({ error: "The dimension list could not be read; try again" }) }));
  assert.deepEqual([r3.e.code, r3.e.status, r3.e.message], [undefined, 502, "The dimension list could not be read; try again"]);
});
