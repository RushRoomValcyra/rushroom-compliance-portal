// The Ask thread, the general part (docs/ASK_THREAD.md §3.6, §3.8, §5.2).
//
// What is not about drawings: load a thread, record its dead turns, close it,
// build the conversation from stored text, call the model with the stream and
// put its events together, pass the reply on while it is written, complete or
// fail a turn on the condition that it is still pending, and keep the task
// alive after the response. drawing-spec.ts holds everything about drawings
// and hands it in.
//
// It imports only the envelope and the pure cores, never env.ts, so node can
// load it in the tests.
import { json, sse } from "../../_shared/http.ts";
import {
  ASK_ERRORS, TURN_FIELDS, deadTurnIds, answerForModel, sseSplitter, messageAccumulator,
} from "../../_shared/ask-thread-core.mjs";

type Timer = Parameters<typeof sse>[1];

export const MODEL_URL = "https://api.anthropic.com/v1/messages";

/** The runtime's waitUntil when there is one (Supabase Edge Runtime), else a no-op. */
export function defaultWaitUntil(): (p: Promise<unknown>) => void {
  const rt = (globalThis as any).EdgeRuntime;
  const w = rt?.waitUntil?.bind(rt);
  return typeof w === "function" ? w : (_p: Promise<unknown>) => {};
}

/** A timer that writes nothing, for a caller that has none. */
export const NO_TIMER: Timer = { mark: () => {}, track: async (_ph, _l, p) => await p, done: () => {} };

// ---------------------------------------------------------------------------
// Threads
// ---------------------------------------------------------------------------
/** The open thread of a key: its first turn and all its turns, or { first: null, turns: [] }. */
export async function loadOpenThread(tdb: (t: string) => any, key: string): Promise<{ first: any; turns: any[] }> {
  const { data: first } = await tdb("drawing_spec_turns").select(TURN_FIELDS)
    .eq("thread_key", key).eq("thread_seq", 1).is("thread_closed_at", null).maybeSingle();
  if (!first) return { first: null, turns: [] };
  return { first, turns: await loadTurns(tdb, first.id, key) };
}
export async function loadTurns(tdb: (t: string) => any, threadId: string, key: string): Promise<any[]> {
  const { data } = await tdb("drawing_spec_turns").select(TURN_FIELDS)
    .eq("thread_id", threadId).eq("thread_key", key).order("thread_seq", { ascending: true });
  return data || [];
}
/** A thread by id and key (open or closed), or null. */
export async function loadThreadById(tdb: (t: string) => any, id: string, key: string): Promise<any | null> {
  const { data } = await tdb("drawing_spec_turns").select(TURN_FIELDS)
    .eq("id", id).eq("thread_key", key).eq("thread_seq", 1).maybeSingle();
  return data || null;
}
/** Record "no answer" on pending turns past the 180 s rule; returns the turns as they now read. */
export async function markDead(tdb: (t: string) => any, turns: any[], nowMs: number, pendingMs: number): Promise<any[]> {
  const ids = deadTurnIds(turns, nowMs, pendingMs);
  if (!ids.length) return turns;
  await tdb("drawing_spec_turns").update({ error: ASK_ERRORS.dead }).in("id", ids).is("answered_at", null).is("error", null);
  return turns.map((t) => (ids.includes(t.id) ? { ...t, error: ASK_ERRORS.dead } : t));
}
/** The thread's close as stored now: { reason, moved }, or null while it is open. */
export async function threadClosedNow(tdb: (t: string) => any, id: string, key: string): Promise<{ reason: string; moved: string | null } | null> {
  const { data } = await tdb("drawing_spec_turns").select("thread_closed_at, thread_closed_reason, thread_moved")
    .eq("id", id).eq("thread_key", key).maybeSingle();
  if (!data?.thread_closed_at) return null;
  return { reason: data.thread_closed_reason || "moved", moved: data.thread_moved ?? null };
}
/** Close an open thread; only an open one is touched. */
export async function closeThread(tdb: (t: string) => any, first: { id: string; thread_key: string }, reason: string, words: string | null, nowIso: string): Promise<void> {
  await tdb("drawing_spec_turns").update({ thread_closed_at: nowIso, thread_closed_reason: reason, thread_moved: words })
    .eq("id", first.id).eq("thread_key", first.thread_key).is("thread_closed_at", null);
}

// ---------------------------------------------------------------------------
// The conversation, from stored text (§3.4)
// ---------------------------------------------------------------------------
/** history: the answered turns in order ({ sent, reply, proposal }). The opening
 *  context leads the first user message; three cache marks: the system block
 *  (the caller's), after the context, at the end of the newest message.
 *  asModel: a stored answer in the model's own shape (the drawing's by default;
 *  the sandbox Ask passes its rule shape, ruleAnswerForModel). */
export function buildMessages({ context, history, sent, asModel = answerForModel }: { context: string; history: { sent: string; reply: string; proposal: any }[]; sent: string; asModel?: (reply: string, proposal: any) => string }) {
  const users = [...history.map((h) => String(h.sent ?? "")), sent];
  const messages: any[] = [];
  users.forEach((u, i) => {
    const content: any[] = [];
    if (i === 0) content.push({ type: "text", text: context, cache_control: { type: "ephemeral", ttl: "1h" } });
    content.push(i === users.length - 1
      ? { type: "text", text: u, cache_control: { type: "ephemeral", ttl: "1h" } }
      : { type: "text", text: u });
    messages.push({ role: "user", content });
    if (i < history.length) messages.push({ role: "assistant", content: [{ type: "text", text: asModel(history[i].reply, history[i].proposal) }] });
  });
  return messages;
}
/** The characters of one request: system, context, the replayed history, this message. */
export function requestChars(system: string, messages: any[]): number {
  let n = system.length;
  for (const m of messages) for (const b of m.content) n += String(b.text ?? "").length;
  return n;
}

// ---------------------------------------------------------------------------
// The model, always streamed (§3.8)
// ---------------------------------------------------------------------------
export type ModelResult =
  | { ok: true; message: any; started: true; startUsage: any }
  | { ok: false; status: number; error: string; started: boolean; startUsage: any; model: string | null };

/** POST the request with stream: true, read its events, stop at callMs.
 *  onText(piece) is called with each new piece of text while the call is live. */
export async function streamModel(o: { apiKey: string; request: any; callMs: number; onText?: (piece: string) => void }): Promise<ModelResult> {
  const ac = new AbortController();
  const acc = messageAccumulator();
  let timedOut = false;
  let tid: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<"timeout">((resolve) => {
    tid = setTimeout(() => { timedOut = true; try { ac.abort(); } catch { /* already gone */ } resolve("timeout"); }, o.callMs);
  });
  const work = (async (): Promise<{ http: number; error?: string }> => {
    const res = await fetch(MODEL_URL, {
      method: "POST",
      headers: { "x-api-key": o.apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ ...o.request, stream: true }),
      signal: ac.signal,
    });
    if (!res.ok) {
      let msg = "";
      try { const j = await res.json(); msg = j?.error?.message || ""; } catch { /* not JSON */ }
      return { http: res.status, error: msg || `HTTP ${res.status}` };
    }
    if (!res.body) return { http: res.status, error: "the model sent no body" };
    const reader = res.body.getReader();
    const dec = new TextDecoder("utf-8");
    const split = sseSplitter();
    const feed = (events: any[]) => {
      for (const ev of events) {
        const before = acc.text.length;
        acc.add(ev);
        const after = acc.text.length;
        if (after > before && !timedOut && o.onText) {
          try { o.onText(acc.text.slice(before)); } catch { /* a listener never breaks the call */ }
        }
      }
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      feed(split.push(dec.decode(value, { stream: true })));
      if (acc.done || acc.error) { try { await reader.cancel(); } catch { /* closed */ } break; }
    }
    feed(split.push(dec.decode()));
    feed(split.end());
    return { http: res.status };
  })();
  let r: any;
  try { r = await Promise.race([work, timeout]); }
  catch (e) { r = { thrown: e }; }
  finally { if (tid) clearTimeout(tid); }
  const fail = (status: number, error: string): ModelResult => ({
    ok: false, status, error, started: acc.started, startUsage: acc.startUsage, model: acc.message().model,
  });
  if (r === "timeout" || timedOut) { work.catch(() => {}); return fail(504, ASK_ERRORS.timeout); }
  if (r?.thrown) return fail(502, `${ASK_ERRORS.call}: ${String(r.thrown?.message ?? r.thrown)}`);
  if (r?.error) return fail(502, `${ASK_ERRORS.call}: ${r.error}`);
  if (acc.error) return fail(502, `${ASK_ERRORS.call}: ${String(acc.error.message || acc.error.type || "the model sent an error")}`);
  if (!acc.done) return fail(502, `${ASK_ERRORS.call}: the stream ended before the answer`);
  return { ok: true, message: acc.message(), started: true, startUsage: acc.startUsage };
}

/** reply events at most every `everyMs`; the newest text is sent when the wait is over. */
export function replyPump(send: (event: string, data: unknown) => void, everyMs: number) {
  let last = -Infinity;
  let pending: string | null = null;
  let sent: string | null = null;
  let t: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const flush = () => {
    t = null;
    if (stopped || pending == null) return;
    const text = pending;
    pending = null;
    try { send("reply", { text }); } catch { /* the reader is gone; the task goes on */ }
    sent = text;
    last = Date.now();
  };
  return {
    push(text: string) {
      if (stopped || text == null || text === sent) return;
      pending = text;
      const wait = last + everyMs - Date.now();
      if (wait <= 0) flush();
      else if (!t) t = setTimeout(flush, wait);
    },
    stop() { stopped = true; if (t) clearTimeout(t); t = null; },
  };
}

// ---------------------------------------------------------------------------
// The turn: completed or failed once (§3.6)
// ---------------------------------------------------------------------------
const tokenFields = (u: any) => (u ? {
  input_tokens: u.input_tokens ?? null, output_tokens: u.output_tokens ?? null,
  cache_read_input_tokens: u.cache_read_input_tokens ?? null, cache_creation_input_tokens: u.cache_creation_input_tokens ?? null,
} : {});
/** Write the error on a turn that is still pending; with the counts the API reported, if any. */
export async function failTurn(tdb: (t: string) => any, id: string, error: string, usage: any | null): Promise<void> {
  await tdb("drawing_spec_turns").update({ error, ...tokenFields(usage) }).eq("id", id).is("answered_at", null).is("error", null);
}
/** Complete a turn that is still pending. → null when stored, else the row's error (or the timeout). */
export async function completeTurn(tdb: (t: string) => any, id: string, fields: Record<string, unknown>): Promise<string | null> {
  const { data, error } = await tdb("drawing_spec_turns").update(fields).eq("id", id).is("answered_at", null).is("error", null).select("id");
  if (!error && Array.isArray(data) && data.length) return null;
  const { data: row } = await tdb("drawing_spec_turns").select("id, error").eq("id", id).maybeSingle();
  return row?.error || (error ? `${ASK_ERRORS.call}: ${error.message}` : ASK_ERRORS.timeout);
}

// ---------------------------------------------------------------------------
// The response: one JSON body, or the four events (§5.5)
// ---------------------------------------------------------------------------
export type TaskResult = { status: number; body: any };
/** Run `task` once. stream: the four events through sse(); otherwise one JSON body.
 *  Either way the task's promise is handed to waitUntil, so it finishes without the reader. */
export function respond(o: {
  stream: boolean; turn: Record<string, unknown>; timer: Timer | undefined;
  waitUntil: (p: Promise<unknown>) => void;
  task: (send: ((event: string, data: unknown) => void) | null) => Promise<TaskResult>;
}): Response | Promise<Response> {
  if (o.stream) {
    return sse(async (send) => {
      send("turn", o.turn);
      const p = o.task(send);
      o.waitUntil(p);
      const r = await p;
      if (r.status === 200) send("answer", r.body);
      else send("error", { error: r.body?.error ?? "error", status: r.status });
    }, o.timer ?? NO_TIMER);
  }
  const p = o.task(null);
  o.waitUntil(p);
  return p.then((r) => json(r.body, r.status));
}
