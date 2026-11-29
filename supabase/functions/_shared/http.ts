// CORS + JSON responses. Identical headers across every portal function so the
// browser sees one contract regardless of which function served the action.
import type { Timer } from "./timing.ts";

export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type",
  // Without this the browser re-runs a preflight before EVERY request, and each
  // preflight is a full edge-function invocation. Measured 2026-09-16: 302
  // OPTIONS at p50 1200ms against 669 POSTs — half the traffic, the slower half.
  "Access-Control-Max-Age": "86400",
};

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

export function preflight(req: Request): Response | null {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  return null;
}

// ---------------------------------------------------------------------------
// A streamed answer (docs/ASK_THREAD.md §3.8): server-sent events, read by the
// page with fetch. One helper, so the CORS headers stay the same as json()'s.
// ---------------------------------------------------------------------------
/** A response built by sse(): serve() leaves its timing line to it. */
export function isEventStream(res: Response): boolean {
  return (res.headers.get("Content-Type") ?? "").startsWith("text/event-stream");
}

const KEEP_ALIVE_MS = 15000;

/** Run `run` with a `send(event, data)` that never throws. A throw from `run`
 *  becomes an `error` event. The timing line is written when `run` has
 *  settled, not when the response is returned and not when the reader goes. */
export function sse(run: (send: (event: string, data: unknown) => void) => Promise<void>, timer: Timer): Response {
  const encoder = new TextEncoder();
  const t0 = performance.now();
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  let readerGone = false;
  let closed = false;
  let firstReplyMs: number | null = null;
  let keepAlive: ReturnType<typeof setTimeout> | null = null;

  const write = (text: string) => {
    if (closed || readerGone || !controller) return;
    try { controller.enqueue(encoder.encode(text)); } catch { readerGone = true; }
  };
  const arm = () => {
    if (keepAlive) clearTimeout(keepAlive);
    keepAlive = setTimeout(() => { write(": keep-alive\n\n"); arm(); }, KEEP_ALIVE_MS);
  };
  const send = (event: string, data: unknown) => {
    try {
      if (event === "reply" && firstReplyMs === null) firstReplyMs = Math.round(performance.now() - t0);
      write(`event: ${event}\ndata: ${JSON.stringify(data ?? null)}\n\n`);
      arm();
    } catch { readerGone = true; }
  };

  const stream = new ReadableStream<Uint8Array>({
    start(c) { controller = c; },
    cancel() { readerGone = true; },
  });
  arm();
  (async () => {
    let status = 200;
    try {
      await run(send);
    } catch (e) {
      status = 500;
      send("error", { error: String((e as Error)?.message ?? e), status: 500 });
    } finally {
      if (keepAlive) clearTimeout(keepAlive);
      keepAlive = null;
      try { timer?.done(status, { stream: true, first_reply_ms: firstReplyMs, reader_gone: readerGone }); } catch { /* timing never breaks a stream */ }
      closed = true;
      try { controller?.close(); } catch { /* the reader is gone */ }
    }
  })();

  return new Response(stream, {
    status: 200,
    headers: { ...CORS, "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform" },
  });
}
