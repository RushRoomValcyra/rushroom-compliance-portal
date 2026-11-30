/* Rushroom AB — Engineering & Compliance Platform: release facts on paper
 * (DRAWING_CONTROLS §5 step 3, STEP3 contract §1, §3, §4, §8.2).
 *
 * Pure functions, no DOM, no network, no Deno/Node APIs. ONE file for two users:
 *   - portal-api (pollDrawingRenderJob's `stamp`, setDrawingRevisionStatus's
 *     release plan, finishDrawingRender's release guard, previewRelease)
 *   - the tests (tests/release-stamp-core.test.mjs)
 *
 * The engine draws a sheet once, while its issue is Draft. drawstamp.py writes
 * the release facts onto a COPY of that PDF: DRAFT and the static facts at
 * render, Approved at release (one release, one person: Q5 "ONE approval.
 * Dot."), SUPERSEDED on a copy of the issue a release replaces. The facts are
 * frozen at render: the release stamps what was reviewed.
 */
import { OVERLAP_WORDS, overlapRefusal, textOverlapLines } from "./drawing-spec-core.mjs";

/** The portal's address. The QR on a sheet opens the check line of its issue. */
export const PORTAL_ORIGIN = "https://engineeringcompliance.netlify.app";

/** The URL a sheet's QR carries: the drawing (its id survives renumbering) and
 *  the issue letter. Never a session, a token or a name. */
export function issueUrl(drawingId, letter) {
  const d = String(drawingId ?? "").trim();
  const i = String(letter ?? "").trim().toUpperCase();
  if (!d || !i) return null;
  return `${PORTAL_ORIGIN}/?d=${encodeURIComponent(d)}&i=${encodeURIComponent(i)}`;
}

/** The longest "why" printed, in code points. */
export const WHY_MAX = 200;

/** A line cut to at most WHY_MAX code points: when cut, at the last space at
 *  or before code point 199, ending with "…". */
export function cutWhy(line) {
  const t = String(line ?? "").trim().replace(/\s+/g, " ");
  if (!t) return null;
  const cps = [...t];
  if (cps.length <= WHY_MAX) return t;
  const head = cps.slice(0, WHY_MAX - 1);
  const sp = head.lastIndexOf(" ");
  const kept = (sp > 0 ? head.slice(0, sp) : head).join("").trimEnd();
  return `${kept}…`;
}

/** The patch rows from `startId` up parent_id, newest first, stopping BEFORE
 *  `stopId` (the previous issue's patch). A cycle or a missing parent ends the
 *  walk. `patches` is every row of the drawing (id, parent_id, …). */
export function whyChain(patches, startId, stopId) {
  const byId = new Map();
  for (const p of Array.isArray(patches) ? patches : []) if (p && p.id) byId.set(p.id, p);
  const out = [];
  const seen = new Set();
  let id = startId || null;
  while (id && id !== stopId && !seen.has(id) && byId.has(id)) {
    seen.add(id);
    const row = byId.get(id);
    out.push(row);
    id = row.parent_id || null;
  }
  return out;
}

/** A confirmed REQUEST line: a dialogue row with a prompt, not discarded or failed. */
const countsAsWhy = (r) => !!r && r.origin === "dialogue" && typeof r.prompt === "string" && r.prompt.trim() !== ""
  && r.status !== "discarded" && r.status !== "failed";

/** The issue's "why" (contract §3.1). chainRows = whyChain(...), newest first.
 *  versionRequest = drawing_template_changes.request of the job's version's
 *  change, passed ONLY when the job's spec_version_id differs from the previous
 *  issue's (else null). → { why: string | null, why_more: int }. */
export function issueWhy(chainRows, versionRequest) {
  const rows = (Array.isArray(chainRows) ? chainRows : []).filter(countsAsWhy);
  if (rows.length) return { why: cutWhy(rows[0].prompt), why_more: rows.length - 1 };
  const req = typeof versionRequest === "string" ? cutWhy(versionRequest) : null;
  return { why: req, why_more: 0 };
}

const HANDS = ["left", "right"];

/** The `stamp` object of an issue or iterate poll (contract §3.2): what the
 *  sheet prints beside the title block, frozen at render. A missing fact is
 *  null: the stamp prints nothing for it. twin = the twin drawing's number,
 *  only when the drawing has a hand. */
export function stampFacts({ component, drawing, twin, why, issue } = {}) {
  const article = component && typeof component.part_number === "string" && component.part_number.trim()
    ? component.part_number.trim() : null;
  const hand = drawing && HANDS.includes(drawing.hand) ? drawing.hand : null;
  const twinNumber = hand && twin && typeof twin.drawing_number === "string" && twin.drawing_number.trim()
    ? twin.drawing_number.trim() : null;
  const w = why && typeof why === "object" ? why : {};
  const line = typeof w.why === "string" && w.why.trim() ? cutWhy(w.why) : null;
  return {
    article, hand, twin: twinNumber,
    why: line, why_more: line ? Math.max(0, Number(w.why_more) || 0) : 0,
    url: drawing && drawing.id ? issueUrl(drawing.id, issue) : null,
  };
}

/** The printed hand line, as drawstamp prints it: "Left", "Right, mirror RR-D-13". */
export function handLine(hand, twin) {
  if (!HANDS.includes(hand)) return null;
  const word = hand === "left" ? "Left" : "Right";
  return twin ? `${word}, mirror ${twin}` : word;
}

export const APPROVER_MISSING = "The releasing user has no name or email";

/** The Approved cell: the releasing user's name (else email) and the UTC day of
 *  the release, the same YYYY-MM-DD form titleBlock() prints. */
export function approvedLine(user, releasedAt) {
  const name = user && typeof user.name === "string" && user.name.trim() ? user.name.trim()
    : user && typeof user.email === "string" && user.email.trim() ? user.email.trim() : "";
  if (!name) return { error: APPROVER_MISSING };
  const when = typeof releasedAt === "number" ? new Date(releasedAt) : new Date(releasedAt ?? Date.now());
  if (!Number.isFinite(when.getTime())) return { error: "The release has no date" };
  return { name, date: when.toISOString().slice(0, 10) };
}

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const HEX64 = /^[0-9a-f]{64}$/i;

/** Whether `rev`'s file came from a render that stamped its facts (title-block form 2) and kept its clean PDF:
 *  `renderJob` is the row rev.render_job_id names. Such a file prints the release facts (DRAFT, later Approved). */
export function stampedRender(rev, renderJob) {
  const r = isObj(renderJob) ? renderJob : null;
  const res = r && isObj(r.result) ? r.result : null;
  return !!rev && !!rev.render_job_id && !!r && r.id === rev.render_job_id && r.status === "done"
    && !!res && res.title_block_form === 2 && isObj(res.stamp)
    && isObj(res.artifacts) && typeof res.artifacts.pdf === "string" && res.artifacts.pdf !== ""
    && HEX64.test(String(res.pdf_clean_sha256 ?? ""));
}

const isPdf = (row) => !!row && typeof row.storage_path === "string" && /\.pdf$/i.test(row.storage_path);

/** Whether this issue's file can be stamped at release (contract §8.2):
 *  → { plan: "job", supersede } when the revision's render_job_id names a
 *  done render of title-block form 2 that stamped its facts and kept its clean
 *  PDF; supersede = the prior released row when it has a .pdf storage_path,
 *  else null. → { plan: "flip", supersede } otherwise: today's synchronous
 *  release (hand uploads, issues rendered before step 3). A flip still owes the
 *  prior issue its SUPERSEDED copy when that issue's own file was stamped
 *  (priorRenderJob = the render prior.render_job_id names): it prints Approved
 *  and no watermark, so unmarked it reads as current. supersede = that prior,
 *  else null (an unstamped prior flips as before). */
export function releasePlan({ rev, renderJob, prior, priorRenderJob } = {}) {
  if (!stampedRender(rev, renderJob)) {
    return { plan: "flip", supersede: isPdf(prior) && stampedRender(prior, priorRenderJob) ? prior : null };
  }
  return { plan: "job", supersede: isPdf(prior) ? prior : null };
}

/** The last check before a release job flips the row (contract §8.2): the issue
 *  must still be the drawing's current issue, still a draft, and hold the file
 *  and render the release was asked on. → { ok: true } | { error }. */
export function releaseFinishGuard({ row, currentId, job } = {}) {
  const letter = row && row.revision ? row.revision : (job && job.issue) || "?";
  if (!row || !currentId || currentId !== row.id) return { error: `Issue ${letter} is no longer the current issue` };
  if (row.status !== "draft") return { error: `Issue ${letter} is no longer a draft` };
  const p = job && isObj(job.params) ? job.params : {};
  if ((row.storage_path ?? null) !== (p.storage_path ?? null) || (row.render_job_id ?? null) !== (p.render_job_id ?? null)) {
    return { error: `Issue ${letter} changed while it was being released; release it again` };
  }
  return { ok: true };
}

/** The facts a release stamp would print that moved since the render froze
 *  them (contract §3.2): previewRelease warns `stamp_facts_changed` with these
 *  keys. Information, never a block. */
export function stampFactsChanged(frozen, now) {
  const a = isObj(frozen) ? frozen : {};
  const b = isObj(now) ? now : {};
  return ["article", "hand", "twin"].filter((k) => (a[k] ?? null) !== (b[k] ?? null));
}

/** A storage path under a release job's own folder (drawings/<drawing>/renders/<job>/). */
export function releasePathOk(path, drawingId, jobId) {
  const p = String(path ?? "");
  const prefix = `drawings/${drawingId}/renders/${jobId}/`;
  return !!drawingId && !!jobId && p.startsWith(prefix) && p.length > prefix.length && !p.includes("..");
}

/** One release result file ({ storage_path, sha256, file_name }) checked: → the
 *  normalised file or { error }. */
export function releaseFile(raw, drawingId, jobId, what) {
  if (!isObj(raw)) return { error: `the release result has no ${what} file` };
  const sha = String(raw.sha256 ?? "").trim().toLowerCase();
  const name = String(raw.file_name ?? "").trim();
  if (!releasePathOk(raw.storage_path, drawingId, jobId)) return { error: `the ${what} file is not under this release's folder` };
  if (!HEX64.test(sha)) return { error: `the ${what} file has no sha256` };
  if (!name) return { error: `the ${what} file has no name` };
  return { storage_path: String(raw.storage_path), sha256: sha, file_name: name.slice(0, 200) };
}

/** The check line a QR opens (contract §4): "RR-D-12 · Issue F · Released 2026-11-30 · current issue G ·
 *  dl 1a2b3c4d · PDF 3f9a0c1e". A missing part is left out. Status words of STATUS_MODEL §7. */
export function checkLine(a) {
  const x = isObj(a) ? a : {};
  const word = { draft: "Draft", released: "Released", superseded: "Superseded" }[x.status] || null;
  const parts = [x.drawing_number || null, x.issue ? `Issue ${x.issue}` : null,
    word ? (x.status === "released" && x.released_at ? `${word} ${String(x.released_at).slice(0, 10)}` : word) : null,
    x.current_issue && x.current_issue !== x.issue ? `current issue ${x.current_issue}` : null,
    x.dimension_list_sha8 ? `dl ${x.dimension_list_sha8}` : null,
    x.pdf_sha8 ? `PDF ${x.pdf_sha8}` : null];
  return parts.filter(Boolean).join(" · ");
}

/** Whether an issue may be released as its sheets were drawn (DRAWING_CONTROLS §5 step 7): an engine-drawn
 *  issue whose sheets print one text over another is refused, a Draft never. `rev` carries revision,
 *  render_job_id and the pins dimension_list_sha256, geometry_sha256, spec_version_id; `renderJob` is the row
 *  rev.render_job_id names (never a fallback by letter). In this order:
 *    no render and no pins          → { skip: true }   a hand upload: not checked
 *    no render, a pin set           → gone             the render record was deleted
 *    job missing / other / not done / no result → unreadable
 *    no text_overlaps on the result → unchecked        drawn before step 7
 *    none                           → { ok: true, state: "ok" }
 *    some                           → overlaps, with the lines
 *  Unknown is a refusal, never a pass. */
export function layoutGate({ rev, renderJob } = {}) {
  const r = isObj(rev) ? rev : {};
  const L = r.revision || "?";
  const pinned = ["dimension_list_sha256", "geometry_sha256", "spec_version_id"].some((k) => r[k] !== null && r[k] !== undefined && r[k] !== "");
  if (!r.render_job_id) {
    if (!pinned) return { skip: true };
    return { error: OVERLAP_WORDS.gone(L), state: "gone" };
  }
  const j = isObj(renderJob) ? renderJob : null;
  if (!j || j.id !== r.render_job_id || j.status !== "done" || !isObj(j.result)) {
    return { error: OVERLAP_WORDS.unreadable(L), state: "unreadable" };
  }
  const o = textOverlapLines(j.result);
  if (!o.checked) return { error: OVERLAP_WORDS.unchecked(L), state: "unchecked" };
  if (!o.lines.length) return { ok: true, state: "ok" };
  return { error: overlapRefusal(o), state: "overlaps", lines: o.lines, more: o.more };
}
