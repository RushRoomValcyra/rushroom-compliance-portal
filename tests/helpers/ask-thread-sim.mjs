// Test helper: portal-ai's proposeDrawingSpecOps (and the general ask-thread.ts)
// run under node against the in-memory database of portal-api-sim, with the
// model's stream recorded, not called. No network: `fetch` is replaced for the
// duration of a test (installModel / restoreFetch).
//
// The handler files are copied to a temp folder with {"type":"module"}, as
// portal-api-sim does: _shared/*.mjs, http.ts, timing.ts, and the two handlers.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, copyFileSync, mkdtempSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { makeDb, canRunTs } from "./portal-api-sim.mjs";

export { makeDb, canRunTs };

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "supabase", "functions");

/** → { proposeDrawingSpecOps, PROPOSAL_SCHEMA, DRAWING_SPEC_PROMPT_V2, ask (ask-thread.ts), http (http.ts),
 *      rule (drawing-rule.ts: proposeDrawingRule), suggest (part-type-suggest.ts: suggestPartTypes) } */
export async function loadAskHandlers() {
  const OUT = mkdtempSync(join(tmpdir(), "ask-thread-sim-"));
  writeFileSync(join(OUT, "package.json"), JSON.stringify({ type: "module" }));
  mkdirSync(join(OUT, "_shared"), { recursive: true });
  mkdirSync(join(OUT, "portal-ai", "handlers"), { recursive: true });
  for (const f of readdirSync(join(SRC, "_shared"))) {
    if (f.endsWith(".mjs") || f === "http.ts" || f === "timing.ts") copyFileSync(join(SRC, "_shared", f), join(OUT, "_shared", f));
  }
  // Step 9 (DT phase 7): the sandbox Ask and suggestPartTypes, which import no env.ts either.
  for (const f of ["drawing-spec.ts", "ask-thread.ts", "drawing-rule.ts", "part-type-suggest.ts"]) {
    writeFileSync(join(OUT, "portal-ai", "handlers", f), readFileSync(join(SRC, "portal-ai", "handlers", f), "utf8"));
  }
  const spec = await import(pathToFileURL(join(OUT, "portal-ai", "handlers", "drawing-spec.ts")).href);
  const ask = await import(pathToFileURL(join(OUT, "portal-ai", "handlers", "ask-thread.ts")).href);
  const http = await import(pathToFileURL(join(OUT, "_shared", "http.ts")).href);
  const rule = await import(pathToFileURL(join(OUT, "portal-ai", "handlers", "drawing-rule.ts")).href);
  const suggest = await import(pathToFileURL(join(OUT, "portal-ai", "handlers", "part-type-suggest.ts")).href);
  return { ...spec, ask, http, rule, suggest };
}

/** The tenant-scoped query builder of _shared/tenant.ts, over the fake db. */
export function tdbOf(db, orgId) {
  const stamp = (rows) => (Array.isArray(rows) ? rows.map((r) => ({ ...r, organization_id: orgId })) : { ...rows, organization_id: orgId });
  return (table) => {
    const b = db.from(table);
    return {
      select: (...a) => b.select(...a).eq("organization_id", orgId),
      insert: (rows) => b.insert(stamp(rows)),
      upsert: (rows, o) => b.upsert(stamp(rows), o),
      update: (p) => b.update(p).eq("organization_id", orgId),
      delete: () => b.delete().eq("organization_id", orgId),
    };
  };
}

// ---------------------------------------------------------------------------
// A drawing to talk about
// ---------------------------------------------------------------------------
export const ORG = "00000000-0000-4000-8000-000000000001";
export const HOLE8_LO = { type: "hole", axis: "Z", D: 8, pos: [569, 811] };
export const HOLE8_HI = { type: "hole", axis: "Z", D: 8, pos: [569, 2163] };
export const HOLE5 = { type: "hole", axis: "Z", D: 5, pos: [41, 1319] };
export const DIMS = [
  { sheet: 1, feature: "outline", kind: "width", value: 600, text: "600", view: "face 1", at: { type: "outline" } },
  { sheet: 2, feature: "H6", kind: "depth", value: 13, text: "13 +0.3 -0", tol: "+0.3 -0", view: "face 2", at: HOLE8_LO },
  { sheet: 2, feature: "H6", kind: "pos_y", value: 811, text: "811", view: "face 2", at: HOLE8_LO },
  { sheet: 2, feature: "H9", kind: "depth", value: 13, text: "13 +0.3 -0", tol: "+0.3 -0", view: "face 2", at: HOLE8_HI },
  { sheet: 2, feature: "H9", kind: "pos_y", value: 2163, text: "2163", view: "face 2", at: HOLE8_HI },
  { sheet: 3, feature: "H21", kind: "pos_y", value: 1319, text: "1319 ±0.2", tol: "±0.2", view: "face 3", at: HOLE5 },
  { sheet: 3, feature: "H21", kind: "dia", value: 5, text: "Ø5", view: "face 3", at: HOLE5 },
];
export const mark = (row) => ({ sheet: row.sheet, feature: row.feature, kind: row.kind, value: row.value, text: row.text, tol: row.tol, view: row.view, at: row.at, relation: false });

/** One drawing, a draft issue rendered with a dimension list, a template version.
 *  spec: "base" (flat_panel, the Base), "tpl" (a template that may be promoted), "part" (a per-part spec). */
export function seedDrawing(db, files, { spec = "tpl", dims = DIMS, dimsPath = "drawings/D1/renders/J1/dims.json" } = {}) {
  const T = (n) => db.from(n);
  const ids = { drawing: "d0000000-0000-4000-8000-000000000001", rev: "r0000000-0000-4000-8000-000000000001", job: "j0000000-0000-4000-8000-000000000001",
    version: "v0000000-0000-4000-8000-000000000001", base: "v0000000-0000-4000-8000-0000000000b1" };
  const name = spec === "base" ? "flat_panel" : spec === "part" ? "side_panel_left" : "shelf_tpl";
  const rows = [];
  rows.push(["drawing_spec_versions", { id: ids.version, organization_id: ORG, name, version: 3, kind: spec === "part" ? "per_part" : "template", body: { tolerances: { general: "ISO 2768-m" } }, base_version_id: null }]);
  rows.push(["drawing_render_specs", { organization_id: ORG, name, level: spec === "base" ? "base" : "legacy", portal_owned: false, current_version_id: ids.version }]);
  rows.push(["drawing_render_jobs", { id: ids.job, organization_id: ORG, drawing_id: ids.drawing, spec_version_id: ids.version, result: { artifacts: { dimensions: dimsPath } } }]);
  rows.push(["drawing_revisions", { id: ids.rev, organization_id: ORG, drawing_id: ids.drawing, revision: "A", status: "draft", render_job_id: ids.job, spec_version_id: ids.version, created_at: "2026-11-20T10:00:00Z" }]);
  rows.push(["drawings", { id: ids.drawing, organization_id: ORG, drawing_number: "RR-0001", title: "Side panel", render_spec: name, current_revision_id: ids.rev, spec_patch_id: null }]);
  return Promise.all(rows.map(([t, r]) => T(t).insert(r))).then(() => {
    if (dims !== null) files.set(dimsPath, JSON.stringify(dims));
    return { ...ids, name, dimsPath };
  });
}

// ---------------------------------------------------------------------------
// The model's stream, recorded
// ---------------------------------------------------------------------------
export const START_USAGE = { input_tokens: 40, cache_creation_input_tokens: 9000, cache_read_input_tokens: 0, output_tokens: 1 };
/** The SSE text the Messages API sends for one answer (`text` is the whole JSON text). */
export function modelEvents(text, { model = "claude-opus-4-8", usage = START_USAGE, output = 321, stop_reason = "end_turn", piece = 7, breakAfter = null, errorAfter = null, thinking = true } = {}) {
  const ev = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
  const out = [];
  out.push(ev("message_start", { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage } }));
  let index = 0;
  if (thinking) {
    out.push(ev("content_block_start", { type: "content_block_start", index, content_block: { type: "thinking", thinking: "" } }));
    out.push(ev("content_block_delta", { type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: "weighing the rows" } }));
    out.push(ev("content_block_stop", { type: "content_block_stop", index }));
    index++;
  }
  out.push(ev("content_block_start", { type: "content_block_start", index, content_block: { type: "text", text: "" } }));
  out.push("event: ping\ndata: {\"type\": \"ping\"}\n\n");
  const pieces = [];
  for (let i = 0; i < text.length; i += piece) pieces.push(text.slice(i, i + piece));
  for (let k = 0; k < pieces.length; k++) {
    if (breakAfter !== null && k === breakAfter) return out.join("");
    if (errorAfter !== null && k === errorAfter) { out.push(ev("error", { type: "error", error: { type: "overloaded_error", message: "Overloaded" } })); return out.join(""); }
    out.push(ev("content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text: pieces[k] } }));
  }
  out.push(ev("content_block_stop", { type: "content_block_stop", index }));
  out.push(ev("message_delta", { type: "message_delta", delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: output } }));
  out.push(ev("message_stop", { type: "message_stop" }));
  return out.join("");
}
/** The unstreamed message the same answer would have been (the fields the handler reads). */
export function unstreamedMessage(text, { model = "claude-opus-4-8", usage = START_USAGE, output = 321, stop_reason = "end_turn" } = {}) {
  return { model, stop_reason, usage: { input_tokens: usage.input_tokens, output_tokens: output, cache_read_input_tokens: usage.cache_read_input_tokens, cache_creation_input_tokens: usage.cache_creation_input_tokens }, content: [{ type: "text", text }] };
}

/** A Response whose body is `sse` cut into byte chunks of `chunk`; hang: never ends (until aborted). */
function streamResponse(sse, { chunk = 23, hang = false, signal, status = 200, delayMs = 0 } = {}) {
  const bytes = new TextEncoder().encode(sse);
  let i = 0;
  const body = new ReadableStream({
    async pull(c) {
      if (signal?.aborted) { c.error(new DOMException("aborted", "AbortError")); return; }
      if (i >= bytes.length) {
        if (!hang) { c.close(); return; }
        await new Promise((res) => { if (signal) signal.addEventListener("abort", res, { once: true }); });
        c.error(new DOMException("aborted", "AbortError"));
        return;
      }
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      c.enqueue(bytes.slice(i, i + chunk));
      i += chunk;
    },
  });
  return new Response(body, { status, headers: { "content-type": "text/event-stream" } });
}

/** Replace fetch: each call to the Messages API takes the next entry of `script`.
 *  An entry: { answer?: object, text?: string, ...modelEvents options, chunk, hang, status, error, before(req) }.
 *  → { requests: parsed bodies, calls } */
export function installModel(script) {
  const real = globalThis.fetch;
  const rec = { requests: [], calls: 0, restore: () => { globalThis.fetch = real; } };
  globalThis.fetch = async (url, init = {}) => {
    if (!String(url).startsWith("https://api.anthropic.com/")) throw new Error(`test: unexpected fetch ${url}`);
    const body = JSON.parse(init.body);
    rec.requests.push(body);
    const s = script[Math.min(rec.calls, script.length - 1)] || {};
    rec.calls++;
    if (s.before) await s.before(body);
    if (s.status && s.status !== 200) return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: s.error || "bad request" } }), { status: s.status, headers: { "content-type": "application/json" } });
    const text = s.text ?? JSON.stringify(s.answer ?? { reply: "Nothing to change.", summary: "Nothing", operations: [], refusals: [], questions: [] });
    return streamResponse(modelEvents(text, s), { chunk: s.chunk, hang: s.hang, signal: init.signal, delayMs: s.delayMs });
  };
  return rec;
}

/** Replace fetch for a one-shot (unstreamed) call: each call to the Messages API answers the next entry
 *  { answer?: object, text?: string, status?, error?, stop_reason?, model?, usage? } as one JSON message.
 *  Any other URL throws. → { requests, calls, restore } */
export function installMessage(script) {
  const real = globalThis.fetch;
  const rec = { requests: [], calls: 0, restore: () => { globalThis.fetch = real; } };
  globalThis.fetch = async (url, init = {}) => {
    if (!String(url).startsWith("https://api.anthropic.com/")) throw new Error(`test: unexpected fetch ${url}`);
    const body = JSON.parse(init.body);
    if (body.stream) throw new Error("test: this stub answers unstreamed calls only");
    rec.requests.push(body);
    const s = script[Math.min(rec.calls, script.length - 1)] || {};
    rec.calls++;
    if (s.status && s.status !== 200) return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: s.error || "bad request" } }), { status: s.status, headers: { "content-type": "application/json" } });
    const text = s.text ?? JSON.stringify(s.answer ?? {});
    return new Response(JSON.stringify(unstreamedMessage(text, { model: s.model ?? "claude-haiku-4-5-20251001", stop_reason: s.stop_reason ?? "end_turn", usage: s.usage ?? { input_tokens: 500, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }, output: s.output ?? 120 })), { status: 200, headers: { "content-type": "application/json" } });
  };
  return rec;
}

/** One proposal op in the model's shape. */
export const modelOp = (op, args, reason = "as asked", targets = []) => ({ op, args_json: JSON.stringify(args), reason, targets });

/** Read a streamed Response into [{event, data}] (with the core's own splitter). */
export async function readEvents(res, splitter) {
  const s = splitter();
  const out = [];
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    out.push(...s.push(dec.decode(value, { stream: true })));
  }
  out.push(...s.end());
  return out;
}
