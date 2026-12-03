/* Rushroom AB — Engineering & Compliance Platform: the drawing render job's
 * pure rules (docs/DRAWING_RENDER.md).
 *
 * Pure functions, no DOM, no network, no Deno/Node APIs. ONE file for two
 * users, so the step list the portal writes and the one the tests expect
 * cannot drift apart (the test-agent-core.mjs pattern):
 *   - portal-api (requestDrawingRender … finishDrawingRender)
 *   - the tests (tests/drawing-render.test.mjs)
 *
 * The helpers have the same shapes as test-agent-core's (newSteps, setStep,
 * skipRemaining, normaliseSteps, timeoutPatch) but are keyed to the six render
 * steps. They are a separate module rather than a parameterised test-agent
 * core: each core stays one page that can be read whole, and the two step
 * lists have different owners (the add-in, the drawing worker).
 */

import { diffDimensionLists, describeDiffHead, describeRowKind, movedRows, liveHead as chainLiveHead, overlapEntries, HOUSE_COVER_CHOICES, HOUSE_COVER_WORDS } from "./drawing-spec-core.mjs";
import { ruleEffects, shadowedBy, effectWords } from "./template-rules-core.mjs";

// ---------------------------------------------------------------------------
// Steps — fixed order, fixed keys (DRAWING_RENDER.md §2)
// ---------------------------------------------------------------------------
export const STEPS = [
  { key: "claim",    label: "Claim" },
  { key: "download", label: "Download STEP" },
  { key: "render",   label: "Render" },
  { key: "verify",   label: "Verify" },
  // Step 3 (DRAWING_CONTROLS §5): the release facts are stamped onto a copy of the drawn PDF (drawstamp.py).
  { key: "stamp",    label: "Stamp" },
  { key: "upload",   label: "Upload PDF" },
  { key: "register", label: "Register issue" },
];
export const STEP_KEYS = STEPS.map((s) => s.key);
/** Reported by the worker with reportDrawingRenderStep (steps 2–6). */
export const WORKER_STEP_KEYS = ["download", "render", "verify", "stamp", "upload"];
/** The modes whose sheets are stamped (issue, iterate) or that only stamp (release). */
export const STAMP_MODES = ["issue", "iterate", "release"];
/** What a release job does not do, and why (its steps start skipped with these words). */
export const RELEASE_SKIPPED = Object.freeze({ render: "a release draws nothing", verify: "the issue was verified when it was drawn" });
export const NOT_STAMPED = "only an issue is stamped";
/** Set by the portal: `claim` by the poll, `register` by finishDrawingRender. */
export const PORTAL_STEP_KEYS = ["claim", "register"];
export const STEP_STATUSES = ["pending", "running", "passed", "failed", "skipped"];

/** Job statuses (drawing_render_jobs.status CHECK). */
export const JOB_STATUSES = ["requested", "running", "done", "failed", "timed_out", "cancelled"];
export const OPEN_STATUSES = ["requested", "running"];

/** A job not claimed within this many ms of requested_at → timed_out. */
export const CLAIM_TIMEOUT_MS = 120_000;
/** A job running for longer than this since claimed_at → failed. */
export const RUN_TIMEOUT_MS = 900_000;
export const CLAIM_TIMEOUT_ERROR = "no drawing worker picked the job up";
export const RUN_TIMEOUT_ERROR = "worker stopped reporting";

/** All seven steps in contract order, pending. With a mode: a job that is not stamped (sandbox, preview,
 *  features, catch) has `stamp` skipped from the start, and a release job has `render` and `verify` skipped, so
 *  no step stays pending on a finished job. No mode = every step pending. */
export function newSteps(mode) {
  const skip = !mode ? {} : mode === "release" ? RELEASE_SKIPPED : STAMP_MODES.includes(mode) ? {} : { stamp: NOT_STAMPED };
  return STEPS.map((s) => s.key in skip
    ? { key: s.key, label: s.label, status: "skipped", detail: skip[s.key], at: null, data: null }
    : { key: s.key, label: s.label, status: "pending", detail: null, at: null, data: null });
}

/** A step list that may be missing or partial brought to the full six, in
 *  order, keeping what was recorded. */
export function normaliseSteps(steps) {
  const byKey = new Map();
  for (const s of Array.isArray(steps) ? steps : []) if (s && s.key) byKey.set(s.key, s);
  return STEPS.map((s) => {
    const have = byKey.get(s.key);
    return {
      key: s.key, label: s.label,
      status: have && STEP_STATUSES.includes(have.status) ? have.status : "pending",
      detail: have && have.detail != null ? String(have.detail) : null,
      at: have && have.at ? have.at : null,
      // Structured facts the worker attached (the verify step's sha256s, the
      // render step's drawset version).
      data: have && have.data && typeof have.data === "object" ? have.data : null,
    };
  });
}

/** New list with one step changed. `at` is an ISO string the caller supplies
 *  (the function keeps no clock of its own). Unknown key → list unchanged. */
export function setStep(steps, key, status, detail, at, data) {
  return normaliseSteps(steps).map((s) => s.key === key
    ? { ...s, status, detail: detail == null ? s.detail : String(detail).slice(0, 2000), at: at ?? s.at,
        data: data && typeof data === "object" && !Array.isArray(data) ? { ...(s.data || {}), ...data } : s.data }
    : s);
}

/** Every step still pending or running among `keys` (default: all) → skipped. */
export function skipRemaining(steps, keys = STEP_KEYS, at) {
  return normaliseSteps(steps).map((s) =>
    keys.includes(s.key) && (s.status === "pending" || s.status === "running")
      ? { ...s, status: "skipped", at: at ?? s.at }
      : s);
}

/** The step the worker is on: the running one, else the first pending one. */
export function activeStep(steps) {
  const list = normaliseSteps(steps);
  return list.find((s) => s.status === "running") || list.find((s) => s.status === "pending") || null;
}

/** Close a job as failed: the active step fails with the reason, the rest are
 *  skipped. Returns the patch to write (status, error, finished_at, steps). */
export function failPatch(steps, error, at) {
  const reason = String(error ?? "render failed").slice(0, 2000);
  let list = normaliseSteps(steps);
  const active = activeStep(list);
  if (active) list = setStep(list, active.key, "failed", reason, at);
  return { status: "failed", error: reason, finished_at: at, steps: skipRemaining(list, STEP_KEYS, at) };
}

/** The lazy timeouts (DRAWING_RENDER.md §3, last paragraph). Pure: the caller
 *  passes the clock. Returns the patch to write, or null when the job is fine
 *  as it stands. */
export function timeoutPatch(job, nowMs) {
  if (!job) return null;
  const now = typeof nowMs === "number" ? nowMs : Date.parse(String(nowMs));
  const at = new Date(now).toISOString();
  if (job.status === "requested") {
    const requested = Date.parse(job.requested_at);
    if (Number.isFinite(requested) && now - requested > CLAIM_TIMEOUT_MS) {
      return { status: "timed_out", error: CLAIM_TIMEOUT_ERROR, finished_at: at, steps: skipRemaining(job.steps, STEP_KEYS, at) };
    }
    return null;
  }
  if (job.status === "running") {
    const claimed = Date.parse(job.claimed_at || job.requested_at);
    if (Number.isFinite(claimed) && now - claimed > RUN_TIMEOUT_MS) {
      return failPatch(job.steps, RUN_TIMEOUT_ERROR, at);
    }
    return null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Title block — what the worker writes on the sheet (DRAWING_RENDER.md §4, poll)
// ---------------------------------------------------------------------------
/** First eight characters of a sha256, lower case, or null. */
export const sha8 = (sha) => sha ? String(sha).trim().toLowerCase().slice(0, 8) : null;

/** { drawing_number, issue, title, part_number, part_name, cad_revision,
 *    cad_sha8, date } — date is YYYY-MM-DD of `at` (ISO string or ms). */
export function titleBlock({ drawing, job, component, revision, file, at, template } = {}) {
  const when = typeof at === "number" ? new Date(at) : new Date(at ?? Date.now());
  return {
    // The template the sheet is drawn with (DRAWING_TEMPLATES decision 11), only when the caller names one:
    // a drawing on a legacy per-part spec prints no such line, and the key is then absent.
    ...(template ? { template: String(template) } : {}),
    drawing_number: drawing ? drawing.drawing_number ?? null : null,
    issue: job ? String(job.issue ?? "").toUpperCase() || null : null,
    title: drawing ? drawing.title ?? null : null,
    part_number: component ? component.part_number ?? null : null,
    part_name: component ? component.name ?? null : null,
    cad_revision: revision ? String(revision.revision ?? "").toUpperCase() || null : null,
    cad_sha8: sha8(file ? file.sha256 : null),
    date: Number.isFinite(when.getTime()) ? when.toISOString().slice(0, 10) : null,
  };
}

/** A spec name as the worker registers it: the YAML file stem — letters,
 *  digits, "-_." only, at most 120 characters. Returns null when unusable. */
export function normaliseSpecName(name) {
  const s = String(name ?? "").trim();
  return s && s.length <= 120 && /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(s) ? s : null;
}

/** One registered spec row from what the worker sent, or null when the name
 *  is unusable. part_numbers keeps strings only; parts a non-negative integer.
 *  Since DYNAMIC_DRAWINGS §3.2 the worker also sends `template` (the YAML is
 *  a template, not a per-part spec) and `body` (the parsed YAML). `template`
 *  is kept as a boolean; `body` is kept only when it is a plain object — it is
 *  NOT a column of drawing_render_specs (registerDrawingSpecs lifts it into
 *  drawing_spec_versions and drops it before the upsert). */
export function normaliseSpec(spec) {
  const name = normaliseSpecName(spec && spec.name);
  if (!name) return null;
  const partsN = Number(spec.parts);
  const part_numbers = Array.isArray(spec.part_numbers)
    ? [...new Set(spec.part_numbers.map((p) => String(p ?? "").trim().toUpperCase()).filter(Boolean))].slice(0, 200)
    : [];
  const out = {
    name,
    title: spec.title != null ? String(spec.title).slice(0, 200) : null,
    parts: Number.isInteger(partsN) && partsN >= 0 ? partsN : null,
    part_numbers,
  };
  // Only when the worker sent them: a worker from before §3.2 registers the
  // same row it always did.
  if (spec.template !== undefined) out.template = spec.template === true;
  if (spec.body !== undefined) {
    out.body = spec.body && typeof spec.body === "object" && !Array.isArray(spec.body) ? spec.body : null;
  }
  return out;
}

/** The newest updated_at among the spec rows a WORKER registers, or null. A
 *  row the portal owns (a type's rule set, born at its first Save) is not a
 *  sign of a worker: it is skipped. */
export function lastSeen(specs) {
  let best = null;
  for (const s of specs || []) {
    if (s && s.portal_owned === true) continue;
    const t = s && s.updated_at ? Date.parse(s.updated_at) : NaN;
    if (Number.isFinite(t) && (best == null || t > best)) best = t;
  }
  return best == null ? null : new Date(best).toISOString();
}

// ---------------------------------------------------------------------------
// Template items — the queue of portal-born renders that write no drawing
// (docs/DRAWING_TEMPLATES.md §5.2). The poll is the pump: it takes an item only
// when no real job is requested, so real renders always go first.
// ---------------------------------------------------------------------------
/** The pump's order across purposes: lower index first. */
export const ITEM_PUMP_ORDER = ["features", "catch", "preview", "rebase", "reference", "try"];

/** The next queued item to hand out, or null. Within a purpose the oldest
 *  created_at goes first, then the lower id (a stable tie-break). Items in any
 *  other status, or with a purpose outside the order, are never picked. */
export function pickNextItem(items) {
  const rank = (p) => ITEM_PUMP_ORDER.indexOf(p);
  const queued = (Array.isArray(items) ? items : []).filter((it) => it && it.status === "queued" && rank(it.purpose) >= 0);
  if (!queued.length) return null;
  const time = (it) => { const t = Date.parse(it.created_at); return Number.isFinite(t) ? t : Infinity; };
  queued.sort((a, b) =>
    rank(a.purpose) - rank(b.purpose)
    || time(a) - time(b)
    || String(a.id ?? "").localeCompare(String(b.id ?? "")));
  return queued[0];
}

/** The title block of a sandbox render: build_temp_spec requires a drawing
 *  number and an issue, and a fixed value makes a stray sheet recognisable. */
export function sandboxTitleBlock(partName, cadRevision) {
  const tb = { drawing_number: "SANDBOX", issue: "S", title: partName || "Reference" };
  // The sheet's change line reads "From CAD Rev <letter>" (worker build_temp_spec).
  if (cadRevision) tb.cad_revision = String(cadRevision);
  return tb;
}

/** An item claimed by the pump that still has no job after this long was
 *  orphaned (the function died between claim and insert): the pump fails it. */
export const ITEM_CLAIM_STALE_MS = 120_000;

/** setComponentPartType's rule for one part (DRAWING_TEMPLATES §4.6):
 *  `comp` the part row or null, `targetId` the type asked for (null = clear),
 *  `refType` the part type whose reference this part is, or null.
 *  → { kind: "refused", reason } | { kind: "unchanged" } | { kind: "change", from }. */
export function partTypeChange(comp, targetId, refType) {
  if (!comp) return { kind: "refused", reason: "Part not found" };
  const from = comp.part_type_id ?? null;
  const to = targetId ?? null;
  if (from === to) return { kind: "unchanged" };
  if (refType && refType.id !== to) return { kind: "refused", reason: `Reference of part type ${refType.name}` };
  return { kind: "change", from };
}

/** The checks a finished sandbox job must pass before its item is done:
 *  the STEP it drew is the item's, the template body is the pinned version's,
 *  and a PDF plus at least one sheet were uploaded. A failed verify is a
 *  result, not a failure (verify_ok false).
 *  Phase 5 (a sandbox's own render, purpose try): `wantTypeSha` is the
 *  fingerprint of the working copy the item was asked on; a result that does
 *  not echo it was drawn without the sandbox's rules (a worker from before
 *  phase 5 ignores the type body) and is refused. A result that carries a
 *  named failure (the engine's exit 4: no sheet was drawn) skips the sheets
 *  check and answers failure: true.
 *  `purpose` the item's: a named failure on any purpose but try is an error
 *  (the reason in words), never a result.
 *  → { error } | { source, verify_ok, verify } | { source, verify_ok: false, verify: null, failure: true }. */
export function sandboxFinishCheck({ result, bodySourceSha, itemCadSha, versionSha, sheets, wantTypeSha, purpose }) {
  const res = result && typeof result === "object" && !Array.isArray(result) ? result : {};
  const hex = (v) => /^[0-9a-f]{64}$/i.test(String(v ?? "")) ? String(v).toLowerCase() : null;
  if (wantTypeSha) {
    const echoed = hex(res.type_body_sha256);
    if (!echoed || echoed !== String(wantTypeSha).toLowerCase()) return { error: SANDBOX_OLD_WORKER_ERROR };
  }
  const source = hex(res.source_sha256) ?? hex(bodySourceSha);
  if (!source || source !== String(itemCadSha ?? "").toLowerCase()) return { error: "STEP changed while drawing" };
  const specSha = hex(res.spec_sha256) ?? hex(res.spec_body_sha256);
  if (!versionSha || !specSha || specSha !== String(versionSha).toLowerCase()) return { error: "Template changed while drawing" };
  if (typeof res.failure === "string" && res.failure.trim()) {
    // Only a sandbox's own render (purpose try) ends as a result without
    // sheets. A reference render the engine refuses by name FAILS, with the
    // reason: a done item with no sheets must never stand as the type's
    // reference or as Compare's saved side.
    if (purpose !== undefined && purpose !== "try") return { error: String(res.failure).trim().slice(0, 600) };
    return { source, verify_ok: false, verify: null, failure: true };
  }
  if (!sheets || !sheets.pdf || !Array.isArray(sheets.pngs) || !sheets.pngs.length) return { error: "No sheets uploaded" };
  const verify = res.verify && typeof res.verify === "object" && !Array.isArray(res.verify) ? res.verify : null;
  const verify_ok = res.verify_ok !== false && !(verify && String(verify.regression ?? "OK").toUpperCase() === "FAIL");
  return { source, verify_ok, verify };
}
/** What a sandbox render answers when the worker did not echo the working copy's fingerprint. */
export const SANDBOX_OLD_WORKER_ERROR = "The worker drew without the sandbox's rules; restart the worker";

// ---------------------------------------------------------------------------
// Drawing Templates phase 5 — a sandbox's own render (§4.4 Render, Try on)
// ---------------------------------------------------------------------------
/** Where a sandbox render stands against the sandbox NOW. `item` the newest
 *  try item of one part (or null); a done render is fresh only when it was
 *  drawn from this working copy (request.body_sha256), on this Base version
 *  (spec_version_id) and from these STEP bytes (cad_sha256).
 *  → "none" | "queued" | "running" | "fresh" | "stale" | "failed". */
export function sandboxRenderState(item, { bodySha, baseVersionId, cadSha } = {}) {
  if (!item || typeof item !== "object") return "none";
  if (item.status === "queued" || item.status === "running") return item.status;
  if (["failed", "cancelled", "skipped"].includes(item.status)) return "failed";
  if (item.status !== "done") return "none";
  const low = (v) => String(v ?? "").toLowerCase();
  const same = !!bodySha && low(item.request && item.request.body_sha256) === low(bodySha)
    && !!baseVersionId && item.spec_version_id === baseVersionId
    && !!cadSha && low(item.cad_sha256) === low(cadSha);
  return same ? "fresh" : "stale";
}

/** The render of one part the page reads, out of that part's try items
 *  NEWEST FIRST. An item that never drew (cancelled; skipped because the
 *  sandbox moved on before the worker took it) or that failed for another
 *  working copy must not hide a render that matches the sandbox as it is now:
 *  the newest item that is queued, running, fresh, or a failed attempt at
 *  THIS working copy (same rules, Base and STEP) is the answer; when there is
 *  none, the newest item that is not cancelled, as it stands. → item | null. */
export function pickSandboxRender(items, { bodySha, baseVersionId, cadSha } = {}) {
  const rows = (Array.isArray(items) ? items : []).filter((it) => it && typeof it === "object" && it.status !== "cancelled");
  if (!rows.length) return null;
  const low = (v) => String(v ?? "").toLowerCase();
  const mine = (it) => !!bodySha && low(it.request && it.request.body_sha256) === low(bodySha)
    && !!baseVersionId && it.spec_version_id === baseVersionId
    && !!cadSha && low(it.cad_sha256) === low(cadSha);
  for (const it of rows) {
    const state = sandboxRenderState(it, { bodySha, baseVersionId, cadSha });
    if (state === "queued" || state === "running" || state === "fresh") return it;
    if (it.status === "failed" && mine(it)) return it;
  }
  return rows[0];
}

/** Compare's saved side (§4.4): out of a type's done reference items NEWEST
 *  FIRST, the first that left sheets — it has a job, is not a named failure and
 *  holds a PDF. A phase 1 item has no verdict but has its sheets. → item | null. */
export function pickSavedRender(items) {
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || typeof it !== "object" || it.status !== "done" || !it.job_id) continue;
    const sum = it.summary && typeof it.summary === "object" ? it.summary : null;
    if (!sum || sum.verdict === "failure") continue;
    if (!sum.artifacts || typeof sum.artifacts !== "object" || !sum.artifacts.pdf) continue;
    return it;
  }
  return null;
}

/** Compare's two sides may be diffed only when they are drawn on the SAME Base
 *  version and both dimension lists were read (null = not read; [] is a list).
 *  → { diff: true } | { diff: false, rows_missing: "saved" | "sandbox" | "both" | null }. */
export function compareSides({ savedRows, sandboxRows, savedBaseId, sandboxBaseId } = {}) {
  const a = Array.isArray(savedRows), b = Array.isArray(sandboxRows);
  if (!a || !b) return { diff: false, rows_missing: !a && !b ? "both" : !a ? "saved" : "sandbox" };
  if (!savedBaseId || !sandboxBaseId || savedBaseId !== sandboxBaseId) return { diff: false, rows_missing: null };
  return { diff: true };
}

/** What the engine resolved and did not draw, by its property, in words. */
const NOT_DRAWN_WORDS = Object.freeze({
  across: "across", up: "up", thickness: "thickness", cc: "c/c", "cc.must": "c/c shall be", callout: "name",
  "tol.pos": "position tolerance", "tol.cc": "c/c tolerance", "tol.dia": "diameter tolerance", "tol.depth": "depth tolerance",
  relation: "relation", "relation.none": "relation", groove: "section",
});
export const SUMMARY_MAX_RULES = 60;
export const SUMMARY_MAX_LINES = 40;
export const SUMMARY_MAX_TEXT = 300;

/** The overlaps an issue or iterate render keeps on its job (DRAWING_CONTROLS §5 step 7): the engine's
 *  text_overlaps deduped on the exact (sheet, a, b), at most SUMMARY_MAX_LINES, a and b at most
 *  SUMMARY_MAX_TEXT; n = the engine's text_overlaps_n when it is a whole number, else the list's length.
 *  → null when the result has no list: absent means "not checked", never [] ("checked, none"). */
export function boundTextOverlaps(result) {
  const raw = plainObj(result) ? result.text_overlaps : undefined;
  if (!Array.isArray(raw)) return null;
  const list = overlapEntries(raw).slice(0, SUMMARY_MAX_LINES)
    .map((o) => ({ sheet: o.sheet, a: o.a.slice(0, SUMMARY_MAX_TEXT), b: o.b.slice(0, SUMMARY_MAX_TEXT) }));
  const nRaw = result.text_overlaps_n;
  const n = typeof nRaw === "number" && Number.isInteger(nRaw) && nRaw >= 0 ? nRaw : raw.length;
  return { list, n };
}

/** The short form of a sandbox render's result the item stores (the engine's
 *  full `rules`, with places, taken and pairs, stays on the job's result).
 *  Every key tolerates its absence: a render with no rule keys gives rules []
 *  and nulls. verdict: "failure" (a named failure, no sheets) | "pass" | "fail". */
export function sandboxRenderSummary(result) {
  const res = plainObj(result) ? result : {};
  const text = (v) => String(v ?? "").slice(0, SUMMARY_MAX_TEXT);
  const lines = (v) => (Array.isArray(v) ? v : []).filter((x) => typeof x === "string" && x.trim()).slice(0, SUMMARY_MAX_LINES).map(text);
  const int = (v) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Number(v) : null);
  const failure = typeof res.failure === "string" && res.failure.trim() ? text(res.failure.trim()) : null;
  const verify = plainObj(res.verify) ? res.verify : null;
  const verify_ok = !failure && res.verify_ok !== false && !(verify && String(verify.regression ?? "OK").toUpperCase() === "FAIL");
  const rules = (Array.isArray(res.rules) ? res.rules : []).filter(plainObj).slice(0, SUMMARY_MAX_RULES).map((r) => ({
    id: r.id != null ? String(r.id).slice(0, 40) : null,
    name: r.name != null ? String(r.name).slice(0, 80) : null,
    level: r.level != null ? String(r.level).slice(0, 20) : null,
    count: int(r.count) ?? (Array.isArray(r.taken) ? r.taken.length : 0),
    at_least: int(r.at_least) ?? 0,
    short: r.short === true,
  }));
  const nameOf = (id) => (rules.find((r) => r.id === id) || {}).name || "Base default";
  const n = (v) => (Array.isArray(v) ? v.length : int(v) ?? 0);
  const edges = plainObj(res.edges) ? (() => {
    const e = {};
    for (const k of ["front", "rear", "bottom", "top", "inside", "outside", "error"]) e[k] = res.edges[k] != null ? text(res.edges[k]) : null;
    // How each edge was found, in the engine's words ("most blind holes · 48 / 0").
    const reads = plainObj(res.edges.reads) ? res.edges.reads : null;
    e.reads = reads ? Object.fromEntries(["front", "bottom", "inside"].filter((k) => reads[k] != null).map((k) => [k, text(reads[k])])) : null;
    return e;
  })() : null;
  const layout = plainObj(res.layout) ? {
    sheets: (Array.isArray(res.layout.sheets) ? res.layout.sheets : []).filter(plainObj).slice(0, 50)
      .map((x) => ({ sheet: int(x.sheet), fits: x.fits !== false })),
    overlaps: n(res.layout.overlaps),
  } : null;
  return {
    verdict: failure ? "failure" : verify_ok ? "pass" : "fail",
    verify_ok, verify, pages: int(res.pages),
    failure, failure_kind: failure && res.failure_kind != null ? String(res.failure_kind).slice(0, 40) : null,
    rules,
    base_default: Array.isArray(res.base_default) ? res.base_default.length : int(res.base_default),
    rule_findings: lines(res.rule_findings),
    overlaps: (Array.isArray(res.overlaps) ? res.overlaps : []).filter(plainObj).slice(0, SUMMARY_MAX_LINES)
      .map((o) => {
        // A groove overlap is {feature, rules} (GROOVES contract A4): the key says which, so it is kept as it came.
        const rules = (Array.isArray(o.rules) ? o.rules : []).slice(0, 10).map((x) => String(x).slice(0, 40));
        return o.feature !== undefined ? { feature: o.feature != null ? String(o.feature).slice(0, 40) : null, rules }
          : { hole: o.hole != null ? String(o.hole).slice(0, 40) : null, rules };
      }),
    lost_partners: (Array.isArray(res.lost_partners) ? res.lost_partners : []).filter(plainObj).slice(0, SUMMARY_MAX_LINES)
      .map((x) => ({ rule: x.rule ?? null, to: x.to ?? null, n: int(x.n) ?? 0, drawn_cc: int(x.drawn_cc) ?? 0, text: text(x.text) })),
    not_drawn_yet: (Array.isArray(res.not_drawn_yet) ? res.not_drawn_yet : []).filter(plainObj).slice(0, SUMMARY_MAX_LINES).map((x) => {
      const holes = n(x.holes);
      const what = NOT_DRAWN_WORDS[String(x.property)] || "measure";
      const reason = text(x.reason);
      // A groove rule's entry lists G ids under `holes` (the engine's one shape): counted as grooves.
      const noun = String(x.property) === "groove" ? ["groove", "grooves"] : ["hole", "holes"];
      return {
        rule: x.rule ?? null, name: nameOf(x.rule), what, holes, reason,
        text: text(`${nameOf(x.rule)} · ${what} · ${holes} ${holes === 1 ? noun[0] : noun[1]}${reason ? `: ${reason}` : ""}`),
      };
    }),
    edges, layout,
    rule_rows_mismatches: plainObj(res.rule_rows) ? n(res.rule_rows.mismatches) : 0,
    shall_be_findings: lines(plainObj(res.shall_be) ? res.shall_be.findings : null),
    misprints: n(res.misprints),
    type_body_sha256: hex64(res.type_body_sha256),
  };
}

// ---------------------------------------------------------------------------
// Drawing Templates phase 2 — the feature cache and the catch (§3, §5.2, §5.3)
// ---------------------------------------------------------------------------
/** The raw-features format the portal caches under. MUST equal
 *  fusion_scripts/catch.py's FEATURES_FORMAT: a cache row of another format is
 *  never handed to the engine. 2 since v505 (the Rev G engine merge, merge_handover
 *  §7.4): format 2 adds `cones`, `round_max` and `open_at` on every floor, and the
 *  merged engine refuses a format 1 row by name. No migration: every cache read is
 *  filtered on this number, so the format 1 rows are simply not found, and the next
 *  catch (or a STEP sent) queues a format 2 read per part (queueFeatureItems). */
export const FEATURES_FORMAT = 2;

const hex64 = (v) => /^[0-9a-f]{64}$/i.test(String(v ?? "")) ? String(v).toLowerCase() : null;
const plainObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** The checks a finished `features` job must pass before its cache row is
 *  written: the STEP it read is the item's, the format is the portal's, and
 *  features is an object. → { error } | { features_format, features, cad_sha256, drawset_version }. */
export function featuresFinishCheck({ result, itemCadSha }) {
  const res = plainObj(result) ? result : {};
  const sha = hex64(res.cad_sha256);
  if (!sha || sha !== String(itemCadSha ?? "").toLowerCase()) return { error: "STEP changed while reading its features" };
  const format = Number(res.features_format);
  if (format !== FEATURES_FORMAT) {
    return { error: `features format ${Number.isFinite(format) ? format : "missing"}; the portal reads format ${FEATURES_FORMAT}` };
  }
  if (!plainObj(res.features)) return { error: "No features returned" };
  return {
    features_format: FEATURES_FORMAT, features: res.features, cad_sha256: sha,
    drawset_version: res.drawset_version != null ? String(res.drawset_version).slice(0, 80) : null,
  };
}

/** A features read that failed is not asked again at once: a STEP that cannot
 *  be read would otherwise be downloaded and failed ahead of every catch.
 *  One (file, sha) waits FEATURES_RETRY_COOLDOWN_MS after a failure, and after
 *  FEATURES_MAX_FAILS failures inside FEATURES_FAIL_WINDOW_MS it waits until
 *  the oldest of them leaves the window. A cache row or new bytes (another
 *  sha) are not held back by any of this. */
export const FEATURES_RETRY_COOLDOWN_MS = 10 * 60_000;
export const FEATURES_MAX_FAILS = 3;
export const FEATURES_FAIL_WINDOW_MS = 24 * 3_600_000;

/** The key a STEP's features are cached and queued under. */
export const featureKey = (cadFileId, sha) => `${cadFileId}:${String(sha ?? "").toLowerCase()}`;

const itemTime = (it) => {
  const t = Date.parse(it && (it.finished_at || it.created_at));
  return Number.isFinite(t) ? t : NaN;
};

/** A features read refused because the engine writes another format than the portal reads
 *  (featuresFinishCheck's words). It says the engine's version, not the STEP: between the portal
 *  deploy and the engine's (ROADMAP v505) every read fails this way. */
export const FEATURES_FORMAT_REFUSAL = /^features format (\d+|missing); the portal reads format \d+$/;

/** The (file, sha) keys whose features must not be queued again now.
 *  `items` features items [{ cad_file_id, cad_sha256, status, error, finished_at, created_at }]
 *  (other statuses are ignored), `nowMs` the clock. → Set of featureKey.
 *  A format refusal (FEATURES_FORMAT_REFUSAL) holds the key for the cooldown like any failure,
 *  but is not counted toward FEATURES_MAX_FAILS: it is no fault of the STEP, so once the
 *  engine is brought level a catch reads the part again after the cooldown, not after 24 h. */
export function featureRetryBlocked(items, nowMs) {
  const fails = new Map();
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || it.status !== "failed" || !it.cad_file_id || !it.cad_sha256) continue;
    const t = itemTime(it);
    if (!Number.isFinite(t) || nowMs - t > FEATURES_FAIL_WINDOW_MS) continue;
    const k = featureKey(it.cad_file_id, it.cad_sha256);
    const f = fails.get(k) || { count: 0, newest: -Infinity };
    if (!FEATURES_FORMAT_REFUSAL.test(String(it.error ?? ""))) f.count++;
    if (t > f.newest) f.newest = t;
    fails.set(k, f);
  }
  const blocked = new Set();
  for (const [k, f] of fails) {
    if (f.count >= FEATURES_MAX_FAILS || nowMs - f.newest < FEATURES_RETRY_COOLDOWN_MS) blocked.add(k);
  }
  return blocked;
}

/** Why a STEP has no features: per (file, sha), the error of its newest
 *  features item when that item failed. A newer queued, running or done item
 *  means the read is under way or made, so that key has no entry.
 *  `items` [{ cad_file_id, cad_sha256, status, error, created_at }]. → Map featureKey → error. */
export function featureErrors(items) {
  const newest = new Map();
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || !it.cad_file_id || !it.cad_sha256) continue;
    const t = Date.parse(it.created_at);
    const at = Number.isFinite(t) ? t : -Infinity;
    const k = featureKey(it.cad_file_id, it.cad_sha256);
    const cur = newest.get(k);
    if (!cur || at > cur.at) newest.set(k, { at, it });
  }
  const out = new Map();
  for (const [k, { it }] of newest) if (it.status === "failed") out.set(k, String(it.error || "Failed"));
  return out;
}

/** The checks a finished `catch` job must pass: an output with a parts list,
 *  one row per part the item asked for. → { error } | { catch, drawset_version }. */
export function catchFinishCheck({ result, itemParts }) {
  const res = plainObj(result) ? result : {};
  const out = res.catch;
  if (!plainObj(out) || !Array.isArray(out.parts)) return { error: "No catch returned" };
  const asked = new Set((Array.isArray(itemParts) ? itemParts : []).map((p) => p && p.component_id).filter(Boolean));
  const got = new Set(out.parts.map((p) => p && p.key).filter(Boolean));
  const missing = [...asked].filter((k) => !got.has(k));
  if (missing.length) return { error: `The catch has no answer for ${missing.length} of ${asked.size} parts` };
  return { catch: out, drawset_version: res.drawset_version != null ? String(res.drawset_version).slice(0, 80) : null };
}

/** The engine's catch input (fusion_scripts/catch.py, contract §1) from what the
 *  portal holds: the Base's datums, the sandbox's rules and edges, the item's
 *  parts and the cached features (null when missing: the engine answers
 *  "no_features" for that part), and the mark.
 *  `cache` maps `${cad_file_id}:${sha256}` → features; `labels` component id → name. */
export function buildCatchInput({ datums, rules, edges, parts, cache, labels, mark }) {
  const d = plainObj(datums) ? datums : {};
  const base = { datums: {} };
  // Base datums: x and y are the as-modelled answer of the front and bottom edge tests; inside_face is read only by an as_modelled inside test; without rules or stated edges the derivation decides all three (only y_from_top_within is read).
  // (Marked, not removed: DRAWING_CONTROLS.md §5 step 2 item 7, decision D8.)
  for (const k of ["x", "y", "inside_face"]) if (d[k] !== undefined) base.datums[k] = d[k];
  const c = cache instanceof Map ? cache : new Map(Object.entries(cache || {}));
  const l = labels instanceof Map ? labels : new Map(Object.entries(labels || {}));
  return {
    base,
    edges: plainObj(edges) ? edges : {},
    rules: Array.isArray(rules) ? rules : [],
    parts: (Array.isArray(parts) ? parts : []).map((p) => ({
      key: p.component_id,
      label: l.get(p.component_id) ?? null,
      cad_sha256: p.cad_sha256 ?? null,
      features: c.get(`${p.cad_file_id}:${String(p.cad_sha256 ?? "").toLowerCase()}`) ?? null,
    })),
    mark: plainObj(mark) && mark.component_id && mark.hole_id
      ? { key: String(mark.component_id), hole_id: String(mark.hole_id) }
      : null,
  };
}

/** A part's STEP for the sandbox (DRAWING_TEMPLATES §4.4, Try on): of the
 *  released revisions that have a STEP with a sha, the highest letter.
 *  `revs` [{ id, revision }], `stepOf` revision id → { id, sha256 }, `compare`
 *  the revision comparator. → { cad_model_revision_id, revision, cad_file_id, cad_sha256 } | null. */
export function newestReleasedStep(revs, stepOf, compare) {
  const withStep = (Array.isArray(revs) ? revs : []).filter((r) => r && stepOf.get(r.id) && stepOf.get(r.id).sha256);
  if (!withStep.length) return null;
  withStep.sort((a, b) => compare(b.revision, a.revision));
  const r = withStep[0];
  const f = stepOf.get(r.id);
  return { cad_model_revision_id: r.id, revision: r.revision, cad_file_id: f.id, cad_sha256: String(f.sha256).toLowerCase() };
}

// ===========================================================================
// Drawing Templates phase 6 — Decide and Save (docs/DRAWING_TEMPLATES.md §5,
// §6). The preview's rows, their fingerprint and states, the finish check and
// the stored summary of a preview job, the counts and coverage a Save records,
// and Save's five steps as one function over facts.
// ===========================================================================

/** Above this many rows the page names the time and offers a sample (§5.1). */
export const PREVIEW_ASK_ABOVE = 12;
/** What one row costs on a serial worker, seconds (§5.3). */
export const PREVIEW_SECONDS = Object.freeze({ drawing: 22, part: 12 });
/** The title block of a part without a drawing in a preview (as SANDBOX / S for a sandbox render). */
export const PREVIEW_TITLE = Object.freeze({ drawing_number: "PREVIEW", issue: "P" });
/** What a preview row answers when the worker has no preview mode. */
export const PREVIEW_OLD_WORKER_ERROR = "The worker is from before previews; restart the worker";
export const FINGERPRINT_KEYS = Object.freeze([
  "body_sha256", "base_version_id", "type_version_id", "on_version_id", "drawing_revision_id", "patch_sha256", "cad_sha256",
]);

const low = (v) => (v == null || v === "" ? null : String(v).toLowerCase());
const getOf = (m, k) => (m instanceof Map ? m.get(k) : m && typeof m === "object" ? m[k] : undefined) ?? null;
const pluralN = (n, one, many) => `${n} ${n === 1 ? one : many ?? `${one}s`}`;

/** The line a sheet's title block names its template with (decision 11):
 *  "Side panel v2 · Base v3" for a type version, "Base v3" for the Base,
 *  null for a legacy per-part spec or when no version is known. */
export function templateLine({ kind, level, typeName, version, baseVersion } = {}) {
  if (version == null || kind === "part_spec") return null;
  if (level === "base") return `Base v${version}`;
  if (level === "type") {
    const own = `${String(typeName || "Type").trim() || "Type"} v${version}`;
    return baseVersion != null ? `${own} · Base v${baseVersion}` : own;
  }
  return null;
}

/** The two bodies a version is drawn with. A version that names a Base
 *  version is a type version: the Base's body is the spec, its own the type
 *  body. Any other version is drawn from its own body alone. */
export function versionSides({ version, baseVersion } = {}) {
  if (version && version.base_version_id) return { spec: baseVersion ? baseVersion.body ?? null : null, type: version.body ?? null };
  return { spec: version ? version.body ?? null : null, type: null };
}

/**
 * The rows of a preview (§5.1, §5.5), pure over what the caller read.
 *   level "type" | "base"; typeId the type of a type-level change
 *   types      [{ id, name, reference_component_id }]
 *   parts      [{ component_id, part_number, part_type_id, step: { cad_model_revision_id, revision, cad_file_id, cad_sha256 } | null }]
 *              (for the Base: every typed part and every untyped panel part)
 *   drawings   [{ id, component_id, current_revision_id, spec_patch_id }]
 *   revisions  drawing_revisions.id → { id, revision, status, source_cad_file_id, source_sha256 }
 *   files      cad_model_files.id → { id, sha256, cad_model_revision_id, cad_revision }
 *   patches    drawing_spec_patches.id → { id, patch_sha256 }
 *   on         drawing id → the version id the drawing is On
 *   specs      version id → { id, kind, parts } (parts: how many parts its catalogue row has)
 * A drawing is drawn from the bytes its issue was made from; a part without a
 * drawing from its newest released STEP. A row that cannot be drawn carries
 * `skip`, the reason in words.
 */
export function previewRows({ level, typeId, types, parts, drawings, revisions, files, patches, on, specs } = {}) {
  const typeList = (Array.isArray(types) ? types : []).filter((t) => t && t.id);
  const typeOf = new Map(typeList.map((t) => [t.id, t]));
  const partOf = new Map((Array.isArray(parts) ? parts : []).filter((p) => p && p.component_id).map((p) => [p.component_id, p]));
  const isBase = level === "base";
  const inScope = (p) => (isBase ? (p.part_type_id ? typeOf.has(p.part_type_id) : true) : p.part_type_id === typeId);
  const rows = [];
  const drawn = new Set();
  for (const d of Array.isArray(drawings) ? drawings : []) {
    if (!d || !d.id) continue;
    const p = partOf.get(d.component_id);
    if (!p || !inScope(p)) continue;
    drawn.add(p.component_id);
    const rev = d.current_revision_id ? getOf(revisions, d.current_revision_id) : null;
    const onId = getOf(on, d.id);
    const spec = onId ? getOf(specs, onId) : null;
    // A drawing on a legacy per-part spec is not reached by the Base (decision 7).
    if (isBase && spec && spec.kind === "part_spec") continue;
    const letter = rev ? String(rev.revision ?? "").toUpperCase() : "";
    const file = rev && rev.source_cad_file_id ? getOf(files, rev.source_cad_file_id) : null;
    const patch = d.spec_patch_id ? getOf(patches, d.spec_patch_id) : null;
    let skip = null;
    if (!rev) skip = "No issue";
    else if (!onId || !spec) skip = `No template recorded on Issue ${letter}`;
    else if (Number(spec.parts) > 1) skip = "Two-part set";
    else if (!rev.source_cad_file_id && !rev.source_sha256) skip = "No CAD";
    else if (!file) skip = `CAD file of Issue ${letter} is gone`;
    else if (!rev.source_sha256 || low(rev.source_sha256) !== low(file.sha256)) skip = `CAD file changed since Issue ${letter}`;
    rows.push({
      key: `d:${d.id}`, kind: "drawing", component_id: p.component_id, part_type_id: p.part_type_id ?? null,
      drawing_id: d.id, drawing_revision_id: rev ? rev.id : null, issue: letter || null, issue_status: rev ? rev.status ?? null : null,
      on_version_id: onId, spec_patch_id: patch ? patch.id : null, patch_sha256: patch ? low(patch.patch_sha256) : null,
      cad_model_revision_id: file ? file.cad_model_revision_id ?? null : null, cad_file_id: file ? file.id : null,
      cad_sha256: file ? low(file.sha256) : null, cad_revision: file ? file.cad_revision ?? null : null,
      is_reference: !!p.part_type_id && typeOf.get(p.part_type_id)?.reference_component_id === p.component_id,
      skip,
    });
  }
  for (const p of partOf.values()) {
    if (!inScope(p) || drawn.has(p.component_id) || !p.step || !p.step.cad_sha256 || !p.step.cad_file_id) continue;
    rows.push({
      key: `p:${p.component_id}`, kind: "part", component_id: p.component_id, part_type_id: p.part_type_id ?? null,
      drawing_id: null, drawing_revision_id: null, issue: null, issue_status: null, on_version_id: null,
      spec_patch_id: null, patch_sha256: null,
      cad_model_revision_id: p.step.cad_model_revision_id ?? null, cad_file_id: p.step.cad_file_id, cad_sha256: low(p.step.cad_sha256),
      cad_revision: p.step.revision ?? null,
      is_reference: !!p.part_type_id && typeOf.get(p.part_type_id)?.reference_component_id === p.component_id,
      skip: null,
    });
  }
  const typeName = (r) => (r.part_type_id ? String(typeOf.get(r.part_type_id)?.name ?? "") : null);
  const number = (r) => String(partOf.get(r.component_id)?.part_number ?? "");
  return rows.sort((a, b) => {
    const ta = typeName(a), tb = typeName(b);
    // The group "No part type" last.
    if ((ta === null) !== (tb === null)) return ta === null ? 1 : -1;
    return (ta === null ? 0 : ta.localeCompare(tb))
      || (a.kind === b.kind ? 0 : a.kind === "drawing" ? -1 : 1)
      || number(a).localeCompare(number(b), undefined, { numeric: true })
      || a.key.localeCompare(b.key);
  });
}

/** The default sample of a Base preview (§5.5): per type the reference's row
 *  (its drawing, else its part row), else the type's first row; in the group
 *  without a type every drawing and the first `parts` part rows. A skipped
 *  row is never in a sample. → key[] in the rows' order. */
export function stratifiedSample(rows, { parts = 2 } = {}) {
  const live = (Array.isArray(rows) ? rows : []).filter((r) => r && !r.skip);
  const keys = new Set();
  const byType = new Map();
  for (const r of live) {
    const k = r.part_type_id ?? null;
    if (!byType.has(k)) byType.set(k, []);
    byType.get(k).push(r);
  }
  for (const [type, list] of byType) {
    if (type === null) {
      let n = 0;
      for (const r of list) {
        if (r.kind === "drawing") keys.add(r.key);
        else if (n < parts) { keys.add(r.key); n++; }
      }
      continue;
    }
    const ref = list.find((r) => r.is_reference && r.kind === "drawing") || list.find((r) => r.is_reference) || list[0];
    if (ref) keys.add(ref.key);
  }
  return live.filter((r) => keys.has(r.key)).map((r) => r.key);
}

/** What the rows cost on a serial worker: 22 s a drawing, 12 s a part, nothing for a skipped row. */
export function previewEstimateSeconds(rows) {
  let s = 0;
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || r.skip) continue;
    s += r.kind === "drawing" ? PREVIEW_SECONDS.drawing : PREVIEW_SECONDS.part;
  }
  return s;
}
export const previewMinutes = (seconds) => Math.max(1, Math.ceil((Number(seconds) || 0) / 60));

/** What one preview row was asked on: seven values. A row is fresh only while
 *  all seven hold (§5.1 "a preview of other content proves nothing").
 *  `typeVersionId` the current version of the row's type, on a Base change. */
export function previewFingerprint({ change, row, typeVersionId } = {}) {
  const c = change || {}, r = row || {};
  return {
    body_sha256: low(c.body_sha256), base_version_id: c.base_version_id ?? null,
    type_version_id: c.level === "base" ? typeVersionId ?? null : null,
    on_version_id: r.on_version_id ?? null, drawing_revision_id: r.drawing_revision_id ?? null,
    patch_sha256: low(r.patch_sha256), cad_sha256: low(r.cad_sha256),
  };
}
const sameFingerprint = (a, b) => !!a && !!b && FINGERPRINT_KEYS.every((k) => (low(a[k]) ?? null) === (low(b[k]) ?? null));

/** Where a row stands: `item` its newest preview item (request = the
 *  fingerprint it was asked on) against the row's fingerprint NOW. An item
 *  asked on other content says nothing about this row, except a done one:
 *  that reads stale (the rows mute). */
export function previewRowState(item, fingerprint) {
  if (!item || typeof item !== "object") return "not_previewed";
  const same = sameFingerprint(item.request, fingerprint);
  if (item.status === "done") return same ? "fresh" : "stale";
  if (!same) return "not_previewed";
  if (["queued", "running", "failed", "skipped", "cancelled"].includes(item.status)) return item.status;
  return "not_previewed";
}

/** The checks a finished preview job must pass before its item is done. A
 *  failed verify and a named failure are results, never errors.
 *  `want` { before: { spec, type, patch } | null, candidate: { spec, type, patch } } (shas);
 *  `sheets` normalisePreviewArtifacts' answer. → { error } | { ok: true, verdict }. */
export function previewFinishCheck({ result, want, itemCadSha, hasBefore, sheets } = {}) {
  const res = plainObj(result) ? result : {};
  const cand = plainObj(res.candidate) ? res.candidate : null;
  if (!cand) return { error: PREVIEW_OLD_WORKER_ERROR };
  if (!hex64(res.source_sha256) || hex64(res.source_sha256) !== low(itemCadSha)) return { error: "STEP differs from the one the preview asked for" };
  const sideOk = (side, w) => !w || (
    low(side.spec_body_sha256) === low(w.spec) && low(side.type_body_sha256) === low(w.type) && low(side.patch_sha256) === low(w.patch));
  const before = plainObj(res.before) ? res.before : null;
  const w = plainObj(want) ? want : {};
  if (!sideOk(cand, w.candidate || {}) || (before && !sideOk(before, w.before || {}))) {
    return { error: "The worker drew other rules than the preview asked for" };
  }
  if (hasBefore && !before) return { error: "The preview has no current side" };
  const pngs = sheets && sheets.candidate && Array.isArray(sheets.candidate.pngs) ? sheets.candidate.pngs : [];
  if ((cand.exit === 0 || cand.exit === 3) && !pngs.length) return { error: "No sheets from the candidate" };
  const failure = typeof cand.failure === "string" && cand.failure.trim();
  return { ok: true, verdict: failure ? "failure" : cand.verify_ok === true ? "pass" : "fail" };
}

/** The artefact paths of a preview job, kept only when each sits flat in the
 *  job's own folder; the current side's files are named before_*. */
export function normalisePreviewArtifacts(prefix, raw) {
  const a = plainObj(raw) ? raw : {};
  const pre = String(prefix || "");
  const name = (p) => (typeof p === "string" && pre && p.startsWith(pre) && !p.includes("..") && !p.slice(pre.length).includes("/") && p.length > pre.length
    ? p.slice(pre.length) : null);
  const side = (v, wantBefore) => {
    const s = plainObj(v) ? v : {};
    const ok = (p) => { const n = name(p); return n !== null && n.startsWith("before_") === wantBefore ? p : null; };
    return {
      pdf: ok(s.pdf), dimensions: ok(s.dimensions), entities: ok(s.entities),
      pngs: (Array.isArray(s.pngs) ? s.pngs : []).map(ok).filter(Boolean).slice(0, 50),
    };
  };
  const c = side(a.candidate, false);
  const b = plainObj(a.before) ? side(a.before, true) : null;
  return { before: b ? { pngs: b.pngs, dimensions: b.dimensions } : null, candidate: c };
}

/**
 * The summary a done preview item stores (§5.3; about 3 kB a row, no hole
 * places: the engine's whole answer for both sides stays on the job's result).
 *   result         the worker's answer { before | null, candidate, sheets_identical, geometry_same, drawset_version }
 *   beforeRows / afterRows   the two dimension lists, null when one was not read
 *   fingerprint    what the item was asked on
 *   changeRuleIds  the ids of the rules of the change's own level ("takes 0" is said of those only)
 *   artifacts      normalisePreviewArtifacts' answer
 *   rules          the rules the candidate was drawn with [{ id, measure }] (what the drawing keeps is read against them)
 *   cover          { before, after }: each side's effective 3D cover ("off" | "inside" | "outside"): the Base's
 *                  House style cover_3d, with a part type's cover_3d_face standing in for the face when the Base
 *                  has the cover on (effectiveCover), as the pump wrote it on want; null when not known (an item asked before the cover existed). The
 *                  cover is an unnumbered PDF page outside the sheet PNGs and the dimension list, so neither
 *                  sheets_identical nor the two lists can see it: a side whose cover differs is a difference.
 */
export function previewSummary({ result, beforeRows, afterRows, fingerprint, changeRuleIds, artifacts, rules, cover } = {}) {
  const res = plainObj(result) ? result : {};
  const cand = plainObj(res.candidate) ? res.candidate : {};
  const before = plainObj(res.before) ? res.before : null;
  const text = (v) => String(v ?? "").slice(0, SUMMARY_MAX_TEXT);
  const int = (v) => (v !== null && v !== "" && v !== undefined && Number.isFinite(Number(v)) ? Number(v) : null);
  const count = (v) => (Array.isArray(v) ? v.length : int(v) ?? 0);
  const failure = typeof cand.failure === "string" && cand.failure.trim() ? text(cand.failure.trim()) : null;
  const verdict = failure ? "failure" : cand.verify_ok === true ? "pass" : "fail";
  const a = Array.isArray(beforeRows) ? beforeRows : null, b = Array.isArray(afterRows) ? afterRows : null;
  const sheets_identical = res.sheets_identical === true ? true : res.sheets_identical === false ? false : null;
  const geometry_same = res.geometry_same === true ? true : res.geometry_same === false ? false : null;
  const dlBefore = before ? hex64(before.dimension_list_sha256) : null, dlAfter = hex64(cand.dimension_list_sha256);
  const coverOf = (v) => (HOUSE_COVER_CHOICES.includes(v) ? v : null);
  const coverBefore = plainObj(cover) && before ? coverOf(cover.before) : null, coverAfter = plainObj(cover) ? coverOf(cover.after) : null;
  const cover_changed = !!coverBefore && !!coverAfter && coverBefore !== coverAfter;
  // Two sides compared; a part without a drawing has one side and nothing to compare: null, never "changed".
  const no_difference = before ? (!failure && !cover_changed && sheets_identical === true && !!dlBefore && dlBefore === dlAfter) : null;
  const diff = before && a && b ? diffDimensionLists(a, b) : null;
  const moved = diff ? movedRows(a, b) : 0;
  const swaps = diff ? diff.counts.datum_swaps + diff.counts.face_swaps : 0;
  const counts = diff ? {
    changed: diff.counts.value_changed, tolerances: diff.counts.tol_changed,
    added: diff.counts.added - swaps, removed: diff.counts.removed - swaps, moved,
    datum_swaps: diff.counts.datum_swaps, face_swaps: diff.counts.face_swaps,
  } : null;
  // What is new on the candidate's side, each as one line.
  const lineOf = (x) => (typeof x === "string" ? x : plainObj(x) && x.D != null && x.cc != null
    ? `Ø${x.D} c/c ${x.cc}${x.reason ? `: ${x.reason}` : ""}` : JSON.stringify(x ?? null));
  const fresh = (now, was) => {
    const old = new Set((Array.isArray(was) ? was : []).map(lineOf));
    return (Array.isArray(now) ? now : []).map(lineOf).filter((l) => !old.has(l)).slice(0, SUMMARY_MAX_LINES).map(text);
  };
  const unmatched = {
    rules: fresh(cand.unmatched_rules, before ? before.unmatched_rules : []),
    overrides: fresh(cand.unmatched_overrides, before ? before.unmatched_overrides : []),
  };
  const flags = (side) => (side && plainObj(side.verify) && Array.isArray(side.verify.wall_flags) ? side.verify.wall_flags.map(String) : []);
  const fb = flags(before), fa = flags(cand);
  const wall_flags = { before: before ? fb.length : null, after: fa.length, new: before ? fresh(fa, fb) : [] };
  const engineRules = (Array.isArray(cand.rules) ? cand.rules : []).filter(plainObj);
  const measureOf = new Map((Array.isArray(rules) ? rules : []).filter(plainObj).map((r) => [r.id, r.measure]));
  const shadowed = b ? shadowedBy(b, engineRules.map((r) => ({ id: r.id, name: r.name, taken: r.taken, feature: r.feature, measure: measureOf.get(r.id) ?? (r.cc ? { cc: r.cc } : {}) })))
    .slice(0, SUMMARY_MAX_LINES) : [];
  const shall_be = (plainObj(cand.shall_be) && Array.isArray(cand.shall_be.findings) ? cand.shall_be.findings : [])
    .filter((x) => typeof x === "string" && x.trim()).slice(0, SUMMARY_MAX_LINES).map(text);
  const POS = ["pos_x", "pos_x_far", "pos_y", "pos_y_top", "pos_t", "pos_t_far"];
  const ruleRows = engineRules.slice(0, SUMMARY_MAX_RULES).map((r) => {
    const mine = (b || []).filter((row) => row && row.rule === r.id);
    const datums = [...new Set(mine.filter((row) => POS.includes(row.kind)).map((row) => describeRowKind(row.kind, { composed: true })))];
    const name = r.name != null ? String(r.name).slice(0, 80) : null;
    const broken = !!name && shall_be.some((f) => f.startsWith(`${name}:`));
    const hasCc = plainObj(r.cc) || mine.some((row) => row.kind === "cc");
    return {
      id: r.id != null ? String(r.id).slice(0, 40) : null, name,
      level: r.level != null ? String(r.level).slice(0, 20) : null,
      count: int(r.count) ?? (Array.isArray(r.taken) ? r.taken.length : 0),
      at_least: int(r.at_least) ?? 0, short: r.short === true,
      datums, cc: !hasCc ? null : broken ? "broken" : "met",
    };
  });
  const own = Array.isArray(changeRuleIds) ? new Set(changeRuleIds) : null;
  const effects = ruleEffects(diff ? a : [], diff ? b : [], ruleRows)
    // "takes 0" is said of the change's own rules; what another level's rule takes is not this change's news.
    .map((e) => (own && !own.has(e.id) ? { ...e, takes: null, short: false } : e));
  const base_default = Array.isArray(cand.base_default) ? cand.base_default.length : int(cand.base_default);
  // The rest of the diff: its head without what the rules' own segments already say (a swap or a
  // row measured another way under a rule is one fact, said once, with the rule's name).
  const restHead = () => {
    const said = effects.reduce((t, e) => ({ d: t.d + e.datum_swaps, f: t.f + e.face_swaps, k: t.k + e.rekinded }), { d: 0, f: 0, k: 0 });
    const c = diff.counts;
    return describeDiffHead({ counts: {
      ...c, datum_swaps: c.datum_swaps - said.d, face_swaps: c.face_swaps - said.f,
      added: c.added - said.d - said.f - said.k, removed: c.removed - said.d - said.f - said.k,
    } });
  };
  const sheets = { before: before ? int(before.sheets) : null, after: int(cand.sheets) };
  const effect = effectWords({
    verdict, failure, noDifference: no_difference, effects, diffHead: diff ? restHead() : [], moved,
    sheets, baseDefault: base_default, unmatchedNew: unmatched.rules.length + unmatched.overrides.length,
    wallFlags: wall_flags, shadowed, shallBe: shall_be, sheetsIdentical: sheets_identical,
    cover: cover_changed ? `3D cover ${HOUSE_COVER_WORDS[coverBefore]} \u2192 ${HOUSE_COVER_WORDS[coverAfter]}` : null,
  });
  const verify = plainObj(cand.verify) ? {
    round_trip: cand.verify.round_trip ?? null,
    completeness_missing: Array.isArray(cand.verify.completeness_missing) ? cand.verify.completeness_missing.slice(0, SUMMARY_MAX_LINES) : cand.verify.completeness_missing ?? null,
    wall_flags: fa.length, regression: cand.verify.regression ?? null,
  } : null;
  return {
    v: 1, verdict, failure, failure_kind: failure && cand.failure_kind != null ? String(cand.failure_kind).slice(0, 40) : null,
    sheets_identical, geometry_same, no_difference,
    rows: { before: before ? (a ? a.length : int(before.n)) : null, after: b ? b.length : int(cand.n) },
    sheets, counts, unmatched,
    cover: { before: coverBefore, after: coverAfter, changed: cover_changed },
    misprints: count(cand.misprints), unlinked: count(cand.unlinked_rows), wall_flags, shadowed,
    rules: ruleRows, base_default, shall_be, effect,
    before: before ? {
      verify_ok: before.verify_ok === true, exit: int(before.exit), dimension_list_sha256: dlBefore,
      failure: typeof before.failure === "string" && before.failure.trim() ? text(before.failure.trim()) : null,
    } : null,
    candidate: { verify_ok: cand.verify_ok === true, exit: int(cand.exit), dimension_list_sha256: dlAfter, verify },
    artifacts: artifacts ?? null,
    fingerprint: fingerprint ?? null,
    drawset_version: res.drawset_version != null ? String(res.drawset_version).slice(0, 80) : null,
  };
}

/** The counts of a preview over its rows [{ state, verdict, kind, no_difference }].
 *  previewed = the fresh rows; a row that is queued or running counts as
 *  running; whatever is neither previewed, skipped nor running is not previewed.
 *  changed / no_difference count drawings only: a part without a drawing has
 *  one side, so it is counted under no_drawing and under neither of the two. */
export function previewCounts(rows) {
  const c = { rows: 0, previewed: 0, drawings: 0, parts: 0, pass: 0, fail: 0, failure: 0, skipped: 0, not_previewed: 0, running: 0, changed: 0, no_difference: 0, no_drawing: 0 };
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r) continue;
    c.rows++;
    if (r.kind === "part") c.no_drawing++;
    if (r.state === "fresh") {
      c.previewed++;
      if (r.kind === "drawing") c.drawings++; else c.parts++;
      if (r.verdict === "pass") c.pass++; else if (r.verdict === "failure") c.failure++; else c.fail++;
      if (r.kind !== "part") { if (r.no_difference === true) c.no_difference++; else if (r.no_difference === false) c.changed++; }
    } else if (r.state === "skipped") c.skipped++;
    else if (r.state === "queued" || r.state === "running") c.running++;
    else c.not_previewed++;
  }
  return c;
}

/** A version's Proof in one line, from the coverage its Save recorded and not
 *  from the rows that happen to be stored: a row that was never asked has no
 *  item, so a count over the items would read a sampled proof as a whole one.
 *  → { text: "1 of 2 · 1 PASS · 1 not previewed", warn } | null without coverage. */
export function proofSummaryLine(cov) {
  if (!cov || typeof cov !== "object") return null;
  const n = (v) => Number(v) || 0;
  const bad = n(cov.fail) + n(cov.failure);
  const parts = [`${n(cov.previewed)} of ${n(cov.rows)}`];
  if (n(cov.pass)) parts.push(`${n(cov.pass)} PASS`);
  if (bad) parts.push(`${bad} FAIL`);
  const left = n(cov.rows) - n(cov.previewed);
  if (left > 0) parts.push(`${left} not previewed`);
  return { text: parts.join(" · "), warn: bad > 0 || left > 0 };
}

/** What becomes of a template item that reads "running" beside a job that is
 *  closed (the two are written one after the other; the second write can be
 *  lost). → null (leave it) | the patch that closes it as failed, so the row
 *  is offered for preview again. `job` null = the job row is gone. */
export function orphanItemPatch(item, job, now, graceMs = 60000) {
  if (!item || item.status !== "running" || !item.job_id) return null;
  if (job && (job.status === "requested" || job.status === "running")) return null;
  // The finish that closed the job writes the item a moment later: it is given that moment.
  const closed = job && job.finished_at ? Date.parse(job.finished_at) : NaN;
  const t = now ? Date.parse(now) : Date.now();
  if (Number.isFinite(closed) && Number.isFinite(t) && t - closed < graceMs) return null;
  return {
    status: "failed", error: String((job && job.error) || "the result was not recorded").slice(0, 2000),
    finished_at: (job && job.finished_at) || now || new Date().toISOString(),
  };
}

/** The coverage a Save records on the version (§5.4 step 4): what was proved, on how much. */
export function coverageOf({ rows, counts, groups, sampled, confirm, baseVersion, drafts, released, at } = {}) {
  const c = counts || previewCounts(rows);
  return {
    v: 1, rows: c.rows, previewed: c.previewed, drawings: c.drawings, parts: c.parts,
    pass: c.pass, fail: c.fail, failure: c.failure, skipped: c.skipped, not_previewed: c.not_previewed, changed: c.changed,
    sampled: sampled === true,
    groups: (Array.isArray(groups) ? groups : []).map((g) => ({
      part_type_id: g.part_type_id ?? null, name: g.name ?? null, rows: Number(g.rows) || 0, previewed: Number(g.previewed) || 0, fail: Number(g.fail) || 0,
    })),
    confirm: Array.isArray(confirm) ? confirm.map(String) : [],
    base_version: baseVersion ?? null, drafts: Number(drafts) || 0, released: Number(released) || 0,
    at: at ?? null,
  };
}
/** "3 of 3" — a version's Proof cell. */
export const coverageWords = (c) => (c ? `${Number(c.previewed) || 0} of ${Number(c.rows) || 0}` : null);
/** "3 of 3 · 2 drawings · 1 part without a drawing" (+ " · No part type 4 of 9" when the coverage has that group). */
export function previewedWords(c) {
  if (!c) return "";
  const out = [coverageWords(c)];
  if (c.drawings) out.push(pluralN(c.drawings, "drawing"));
  if (c.parts) out.push(`${c.parts} ${c.parts === 1 ? "part" : "parts"} without a drawing`);
  const none = (Array.isArray(c.groups) ? c.groups : []).find((g) => g && g.part_type_id == null);
  if (none && none.rows) out.push(`No part type ${none.previewed} of ${none.rows}`);
  return out.join(" · ");
}

/** The cases in which Save asks for the name (§5.4, decisions 7a and 7b), in a fixed order.
 *  `nothing` the rules taking nothing ([{ id, name }]); `catchDiffers` how many parts. */
export function saveConfirmReasons({ counts, nothing, catchDiffers } = {}) {
  const c = counts || {};
  const out = [];
  if ((Number(c.fail) || 0) + (Number(c.failure) || 0) > 0) out.push("fail");
  if ((Number(c.previewed) || 0) < (Number(c.rows) || 0)) out.push("not_all");
  if (Array.isArray(nothing) ? nothing.length : nothing) out.push("takes_nothing");
  if (Number(catchDiffers) > 0 || catchDiffers === true) out.push("catch_differs");
  return out;
}
/** One confirm reason in words. ctx { counts, nothing: [{ name }], catchDiffers: n }. */
export function confirmReasonWords(reason, ctx = {}) {
  const c = ctx.counts || {};
  if (reason === "fail") { const n = (Number(c.fail) || 0) + (Number(c.failure) || 0); return `${n} ${n === 1 ? "row fails" : "rows fail"}`; }
  if (reason === "not_all") return `${Number(c.previewed) || 0} of ${Number(c.rows) || 0} previewed`;
  if (reason === "takes_nothing") {
    const names = (Array.isArray(ctx.nothing) ? ctx.nothing : []).map((r) => r && r.name).filter(Boolean);
    return names.length ? `${names.join(", ")} ${names.length === 1 ? "takes" : "take"} nothing` : "A rule takes nothing";
  }
  if (reason === "catch_differs") { const n = Number(ctx.catchDiffers) || 1; return `Catch differs on ${pluralN(n, "part")}`; }
  return String(reason);
}

/** The rules of the change's own level that take nothing on ANY fresh row.
 *  `freshSummaries` the stored summaries of the fresh rows; `rules` [{ id, name }].
 *  None when there is no fresh row, and a rule no row reports is not judged. */
export function rulesTakingNothing(freshSummaries, rules) {
  const sums = (Array.isArray(freshSummaries) ? freshSummaries : []).filter(plainObj);
  if (!sums.length) return [];
  const out = [];
  for (const r of Array.isArray(rules) ? rules : []) {
    if (!plainObj(r) || r.id == null) continue;
    let seen = 0, taken = 0;
    for (const s of sums) {
      const row = (Array.isArray(s.rules) ? s.rules : []).find((x) => x && x.id === r.id);
      if (!row) continue;
      seen++;
      taken += Number(row.count) || 0;
    }
    if (seen && !taken) out.push({ id: r.id, name: String(r.name ?? "Rule") });
  }
  return out;
}

export const SANDBOX_CONFLICT_ERROR = "The sandbox changed meanwhile; reload it";

/**
 * Save's steps as one function over facts (§5.4); the first failure wins.
 *   sandbox      { state, rev, body_sha256, level }
 *   askedRev     the rev the page holds
 *   rebuiltSha   the fingerprint of start + operations, rebuilt by the server (step 1)
 *   pointers     { type, base } the current version ids NOW (step 2)
 *   started      { type, base } the version ids the sandbox stands on
 *   currentBodySha  the fingerprint of the rule set's current content, null when it has no version
 *   emptyBody    the content holds no rule and no setting of its own
 *   counts       previewCounts over the rows; running; rowsTotal = the rows that
 *                CAN be drawn (step 3: at least one fresh row unless no row can
 *                be drawn; a preview whose rows are all Skipped goes on to the
 *                Confirm row, "0 of N previewed")
 *   confirmName / confirmGiven / reasons   the Confirm row
 *   typeName     the type's name (the Base reads "The Base")
 * → { ok: true } | { no_change: true } | { status, error, reason?, conflict? }.
 */
export function saveChecks(f = {}) {
  const sb = f.sandbox || {};
  const isBase = sb.level === "base";
  if (sb.state !== "put_forward") return { status: 409, error: "The sandbox is not put forward" };
  if (Number(f.askedRev) !== Number(sb.rev)) return { status: 409, error: SANDBOX_CONFLICT_ERROR, conflict: true };
  if (!f.rebuiltSha || low(f.rebuiltSha) !== low(sb.body_sha256)) {
    return { status: 409, error: "Preview again", reason: "The rules changed after they were built" };
  }
  const now = f.pointers || {}, was = f.started || {};
  if (!isBase && (now.type ?? null) !== (was.type ?? null)) {
    return { status: 409, error: "Preview again", reason: `${String(f.typeName || "The type")} has a newer version` };
  }
  if ((now.base ?? null) !== (was.base ?? null)) return { status: 409, error: "Preview again", reason: "The Base has a newer version" };
  if (f.currentBodySha ? low(f.currentBodySha) === low(sb.body_sha256) : f.emptyBody === true) return { no_change: true };
  if (Number(f.running) > 0) return { status: 409, error: "The preview is still running" };
  const c = f.counts || {};
  if (Number(f.rowsTotal) > 0 && !(Number(c.previewed) > 0)) return { status: 409, error: "Preview first" };
  if (Array.isArray(f.reasons) && f.reasons.length && String(f.confirmGiven ?? "") !== String(f.confirmName ?? "")) {
    return { status: 400, error: `Type ${f.confirmName} to confirm` };
  }
  return { ok: true };
}

/** The next version number of a rule set: the highest + 1 (current = the highest, §6). */
export function nextVersionNumber(versions) {
  let max = 0;
  for (const v of Array.isArray(versions) ? versions : []) {
    const n = Number(v && typeof v === "object" ? v.version : v);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return max + 1;
}

/** One way in (§5.5, decision 8): what a worker's registration may do with a
 *  name. Any spec but the Base is the Mac's: "open". The Base before it has a
 *  version is seeded from the Mac's file once: "seed". After that the Base is
 *  changed on Drawing Templates only: "closed". */
export function baseRegistration({ level, hasVersions } = {}) {
  if (level !== "base") return "open";
  return hasVersions ? "closed" : "seed";
}
export const BASE_CLOSED_REASON = "Change the Base on Drawing Templates";
/** The same door for a part type's rule set: no version of it is made from a drawing. */
export const TYPE_CLOSED_REASON = "Change the part type on Drawing Templates";
/** The Base's catalogue name. portal-api keeps its own literal (pinned by a test);
 *  tests/ask-thread-gate.test.mjs holds the two equal. */
export const BASE_SPEC_NAME = "flat_panel";
/** Can Template scope execute from a drawing (docs/ASK_THREAD.md §4.1 rule 6)?
 *  One test for Promote, getDrawingSpec and every Send naming Template; each
 *  caller makes the two reads and picks its own status.
 *  version: { name, kind, base_version_id } | null (the live head's version);
 *  catalogue: { level, portal_owned } | null (drawing_render_specs by that name).
 *  → { open, code: null | "none" | "per_part" | "type" | "base", reason }. */
export function templateScopeGate({ version, catalogue } = {}) {
  if (!version) return { open: false, code: "none", reason: "The drawing has no governed spec yet; render an issue from a registered template first" };
  const name = String(version.name ?? "");
  if (version.kind !== "template") return { open: false, code: "per_part", reason: `${name} is a per-part spec, not a template; migrate the drawing to flat_panel first` };
  const cat = catalogue || null;
  if (cat?.level === "type" || cat?.portal_owned === true || version.base_version_id) return { open: false, code: "type", reason: TYPE_CLOSED_REASON };
  if (cat?.level === "base" || (!cat && name === BASE_SPEC_NAME)) return { open: false, code: "base", reason: BASE_CLOSED_REASON };
  return { open: true, code: null, reason: null };
}

/** What a worker's registration must leave alone and put back (§5.5). Once the
 *  Base has a version its catalogue row is the portal's: a registration that
 *  does not name it (a file that did not parse, another host, an empty folder)
 *  never deletes it, and a row that is gone is made again at the Base's highest
 *  version. A Base without a version still follows the Mac's file.
 *  → { spare: names the delete must not take, recreate: the row must be made }. */
export function registrationBaseGuard({ baseName, baseHasVersions, baseRowExists } = {}) {
  const closed = baseRegistration({ level: "base", hasVersions: !!baseHasVersions }) === "closed";
  return { closed, spare: closed && baseName ? [String(baseName)] : [], recreate: closed && !baseRowExists };
}

/** Where a version came from, in words, for History's Origin cell.
 *  ctx { versionNumbers: id → n, change: the sandbox it was saved from
 *  ({ origin, seed_label, from_drawing_id }) or null }. */
export function versionOriginWords(v, ctx = {}) {
  const ver = v || {};
  if (ver.restored_from_version_id) {
    const n = getOf(ctx.versionNumbers, ver.restored_from_version_id);
    return n != null ? `restored from v${n}` : "restored";
  }
  const note = String(ver.note ?? "");
  if (/^Base v\d+ → v\d+/.test(note) && ver.base_version_id) return note;
  const ch = ctx.change || null;
  if (ch && ch.origin === "drawing") {
    const label = String(ch.seed_label ?? "").trim();
    if (label) return ch.from_drawing_id ? `from …${label.slice(-8)}` : `from ${label}`;
    return "from a drawing";
  }
  if (!ver.origin || ver.origin === "mac") return "Mac";
  if (ver.change_id) return "Drawing Templates";
  if (ver.promoted_from_drawing_id) return "from a drawing";
  return "Drawing Templates";
}

/** The item a preview row reads, out of that row's preview items NEWEST FIRST:
 *  the first that says something about the row as it is now (fresh, queued,
 *  running, skipped or failed on this fingerprint); else the newest done one
 *  (it reads stale); else null. A cancelled item never hides an older answer. */
export function pickPreviewItem(items, fingerprint) {
  const rows = (Array.isArray(items) ? items : []).filter((it) => it && typeof it === "object");
  for (const it of rows) {
    const s = previewRowState(it, fingerprint);
    if (["fresh", "queued", "running", "skipped", "failed"].includes(s)) return it;
  }
  return rows.find((it) => it.status === "done") ?? null;
}

// ===========================================================================
// Drawing Templates phase 8 (docs/DRAWING_TEMPLATES.md §7, §8): effectivity.
// Where a drawing stands against the rule set it should be on, in one
// function every reader uses (the Drawings tab, the register's Template
// column, the rail, the release modal, Rebase drafts). Pure over what the
// caller read; portal-api only loads rows.
// ===========================================================================

const isPerPart = (on, cat) => !on || on.kind !== "template" || !cat || cat.level === "legacy";
/** The name a rule set is called by: "Base", the type's name, or the spec's own name. */
function ruleSetLabel(version, cat) {
  if (!version) return null;
  if (cat && cat.level === "base") return "Base";
  if (cat && cat.level === "type") return String(cat.type_name || cat.title || version.name || "Type");
  return String(version.name ?? "");
}

/**
 * The rebase target (S1, "rebase across names"): a drawing on a template moves
 * to the current version of its part's type; with no type, or a type with no
 * version, to the current Base. A per-part (legacy) spec keeps today's rule:
 * the current version of its own name, and never moves to a type (R6, phase 9).
 *   on              the version the drawing is On { id, name, version, kind }
 *   onCatalogue     drawing_render_specs of on.name { level, part_type_id } | null
 *   partType        the part's type { id, name } | null
 *   typeCurrent     that type's current version | null
 *   baseCurrent     the Base's current version | null
 *   sameNameCurrent the current version of on.name | null
 * → { target: version | null, across: bool, refusal: null | "per_part_to_type" }.
 */
export function rebaseTarget({ on, onCatalogue, partType, typeCurrent, baseCurrent, sameNameCurrent } = {}) {
  if (!on) return { target: null, across: false, refusal: null };
  if (isPerPart(on, onCatalogue)) {
    const target = sameNameCurrent || null;
    const newer = !!target && target.id !== on.id;
    return { target, across: false, refusal: partType && !newer ? "per_part_to_type" : null };
  }
  const target = (partType && typeCurrent) ? typeCurrent : baseCurrent || null;
  return { target, across: !!target && String(target.name) !== String(on.name), refusal: null };
}

/** The effect of the target on this drawing, from the stored preview rows of
 *  the target's change (§2.2): the newest done row of THAT change for this
 *  drawing whose request still matches the drawing on its four drawing-side
 *  keys. → "no_difference" | "changes" | "not_previewed". */
export function previewEffect({ items, changeId, onId, issueId, patchSha, cadSha } = {}) {
  if (!changeId) return "not_previewed";
  const same = (a, b) => (low(a) ?? null) === (low(b) ?? null);
  const hit = (Array.isArray(items) ? items : [])
    .filter((it) => plainObj(it) && it.change_id === changeId && it.status === "done" && plainObj(it.request))
    .filter((it) => same(it.request.on_version_id, onId) && same(it.request.drawing_revision_id, issueId)
      && same(it.request.patch_sha256, patchSha) && same(it.request.cad_sha256, cadSha))
    .sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")))[0];
  if (!hit) return "not_previewed";
  const s = plainObj(hit.summary) ? hit.summary : {};
  const dlBefore = plainObj(s.before) ? low(s.before.dimension_list_sha256) : null;
  const dlAfter = plainObj(s.candidate) ? low(s.candidate.dimension_list_sha256) : null;
  // A 3D cover switched on or off shows in neither the sheets nor the lists (previewSummary's cover).
  const coverChanged = plainObj(s.cover) && s.cover.changed === true;
  const same_lists = !coverChanged && (s.no_difference === true || (s.sheets_identical === true && !!dlBefore && dlBefore === dlAfter));
  return same_lists && s.verdict !== "failure" ? "no_difference" : "changes";
}

/**
 * Where one drawing stands (§7, the state table of §2.3). Inputs:
 *   issue          the current issue { id, revision, status, source_sha256 } | null
 *   on             the version it is On { id, name, version, kind, change_id } | null
 *   onCatalogue    drawing_render_specs of on.name { level, part_type_id, title, type_name } | null
 *   partType       the part's type { id, name } | null
 *   typeCurrent    that type's current version (with change_id) | null; typeName its name
 *   baseCurrent    the Base's current version | null
 *   sameNameCurrent the current version of on.name | null
 *   acceptedSha    the accepted patch's sha | null
 *   previewItems   the drawing's done preview items [{ change_id, status, request, summary, created_at }]
 *   kept           { at, part_type_id } | null (drawings.type_kept_at / type_kept_part_type_id)
 *   history        the part's part_type_changed rows [{ changed_at }]
 *   openJob        an open render job on the drawing { id, status } | null
 *   liveHead       the live head patch row { id, status, spec_version_id, job_id } | null, with headJob { id, status } | null;
 *                  or `patches` (the drawing's chain) with `accepted` and `since`, from which the live head is read here
 *                  (drawing-spec-core liveHead: the one rule for it)
 * → { state, tone, on, target, effect, type_changed, no_part_type, candidate, can_rebase, rebase_blocked, on_words, across, refusal, head }.
 */
export function drawingTemplateState(f = {}) {
  const { issue, on, onCatalogue, partType, typeCurrent, baseCurrent, sameNameCurrent, acceptedSha, previewItems, kept, history, openJob, headJob } = f;
  const head = Array.isArray(f.patches) ? chainLiveHead(f.patches, { accepted: f.accepted ?? null, since: f.since ?? null }) : f.liveHead ?? null;
  const cat = onCatalogue || null;
  const T = partType && partType.id ? partType : null;
  const typeCat = T ? { level: "type", type_name: f.typeName ?? T.name } : null;
  const blank = { state: "no_spec", tone: null, on: null, target: null, effect: null, type_changed: false, no_part_type: !T, candidate: null, can_rebase: false, rebase_blocked: null, on_words: "—", across: false, refusal: null };
  if (!on) return { ...blank, head: head || null };
  const perPart = isPerPart(on, cat);
  const { target, across, refusal } = rebaseTarget({ on, onCatalogue: cat, partType: T, typeCurrent, baseCurrent, sameNameCurrent });
  const onLabel = ruleSetLabel(on, cat);
  const tgtCat = !target ? null : target.id === typeCurrent?.id ? typeCat : target.id === baseCurrent?.id ? { level: "base" } : cat;
  const targetLabel = target ? ruleSetLabel(target, tgtCat) : null;
  const onOut = { name: on.name, label: onLabel, version: on.version ?? null, id: on.id };
  const targetOut = target ? { name: target.name, label: targetLabel, version: target.version ?? null, id: target.id } : null;
  const behind = !!target && target.id !== on.id;
  const draft = !!issue && String(issue.status || "draft") === "draft";
  const released = !!issue && !draft;
  // Type changed: on a type's rule set that is not the part's type now, unless kept on it since.
  const keptHolds = !!(kept && kept.at) && (kept.part_type_id ?? null) === (T ? T.id : null)
    && !(Array.isArray(history) ? history : []).some((h) => h && String(h.changed_at ?? h.created_at ?? "") > String(kept.at));
  const type_changed = !perPart && cat?.level === "type" && (cat.part_type_id ?? null) !== (T ? T.id : null) && !keptHolds;
  const no_part_type = !T && !perPart;
  const effect = behind ? previewEffect({
    items: previewItems, changeId: target.change_id ?? null, onId: on.id, issueId: issue?.id ?? null,
    patchSha: acceptedSha ?? null, cadSha: issue?.source_sha256 ?? null,
  }) : null;
  // The live head: a carry onto the target not yet kept is pending; any other open step blocks a rebase.
  const open = !!head && ["proposed", "candidate"].includes(head.status);
  const pending = open && !!target && head.spec_version_id === target.id && head.spec_version_id !== on.id;
  const candidate = pending ? { job_id: head.job_id ?? null, status: headJob?.status ?? null, patch_id: head.id } : null;
  const rebase_blocked = openJob ? "job open" : open && !pending ? "iteration open" : null;
  const can_rebase = draft && behind && !pending && !rebase_blocked && !refusal;
  const v = (n) => `v${n ?? "?"}`;
  const full = (label, n) => `${label} ${v(n)}`;
  const moveWords = (word) => (across ? `${full(onLabel, on.version)} · ${full(targetLabel, target.version)} ${word}` : `${v(on.version)} · ${v(target.version)} ${word}`);
  const toneOf = (e) => (e === "changes" ? "warn" : "muted");
  let state, tone = null, on_words;
  if (perPart) {
    state = "per_part"; tone = "muted";
    on_words = `${on.name} ${v(on.version)}${behind ? ` · ${v(target.version)} available` : ""}`;
  } else if (draft && pending) {
    // A carry onto the target not yet kept wins over Type changed: after a Rebase
    // from Type changed the row's acts are the carry's Keep / Discard (§2.3).
    state = "draft_pending"; on_words = moveWords("pending");
  } else if (type_changed) {
    state = "type_changed"; tone = "warn"; on_words = "Type changed";
  } else if (draft && behind) {
    const onBase = cat?.level === "base";
    if (onBase && T && typeCurrent && target.id === typeCurrent.id) { state = "draft_available_type"; tone = "warn"; on_words = moveWords("available"); }
    else {
      state = onBase ? "base_behind" : "draft_behind"; tone = toneOf(effect);
      // Base behind names its rule set: "Base v3 · v4 available" (§2.3).
      const words = onBase && !across ? `${full(onLabel, on.version)} · ${v(target.version)} available` : moveWords("available");
      on_words = words + (effect === "not_previewed" ? " · not previewed" : "");
    }
  } else if (released && behind) {
    const short = across ? full(onLabel, on.version) : v(on.version);
    if (effect === "no_difference") { state = "released_same"; tone = "muted"; on_words = short; }
    else if (effect === "changes") { state = "released_changes"; tone = "warn"; on_words = short; }
    else { state = "not_previewed"; tone = "muted"; on_words = `${short} · not previewed`; }
  } else if (!T) {
    state = "no_part_type"; tone = "warn"; on_words = "No part type";
  } else {
    state = "current"; on_words = full(onLabel, on.version);
  }
  return {
    state, tone, on: onOut, target: behind ? targetOut : null, effect, type_changed, no_part_type, candidate,
    can_rebase: perPart ? can_rebase && !refusal : can_rebase, rebase_blocked, on_words, across: behind && across, refusal,
    head: head || null,
  };
}

/**
 * The Template scope of a drawing's Ask (§3.4, S11): templateScopeGate's
 * answer, plus where a Template step goes. A drawing governed by Drawing
 * Templates (the Base or a type's rule set) whose part has a type sends its
 * Template steps "To sandbox" of that type; any other drawing keeps the gate's
 * answer, with `to: "promote"` when Promote is open. templateScopeGate itself
 * does not change.
 *   version { name, kind, base_version_id }, catalogue { level, portal_owned }, partType { id, name } | null
 * → { open, code, reason, to: "promote" | "sandbox" | null, type: { id, name } | null }.
 */
export function drawingScopeGate({ version, catalogue, partType } = {}) {
  const gate = templateScopeGate({ version, catalogue });
  const governed = gate.code === "type" || gate.code === "base";
  if (governed && partType && partType.id) {
    return { open: true, code: null, reason: null, to: "sandbox", type: { id: partType.id, name: String(partType.name ?? "") } };
  }
  return { ...gate, to: gate.open ? "promote" : null, type: null };
}
