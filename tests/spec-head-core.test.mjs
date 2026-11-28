// On and Live head (docs/DRAWING_TEMPLATES.md §7) — the two questions one row
// used to answer, as pure functions of _shared/drawing-spec-core.mjs, and the
// static proof that both chain readers (portal-api, the AI handler) use them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import * as M from "../supabase/functions/_shared/drawing-spec-core.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const P = (seq, status, v, extra = {}) => ({ id: `p${seq}`, seq, status, spec_version_id: v, patch: { v: 1, seq }, ...extra });
const draft = (v) => ({ status: "draft", spec_version_id: v });

test("DEAD_PATCH_STATUSES: discarded and failed, frozen", () => {
  assert.deepEqual([...M.DEAD_PATCH_STATUSES], ["discarded", "failed"]);
  assert.ok(Object.isFrozen(M.DEAD_PATCH_STATUSES));
});

test("liveHead skips a discarded tail and a failed tail; chainTail does not", () => {
  const disc = [P(1, "accepted", "v1"), P(2, "discarded", "v1")];
  assert.equal(M.liveHead(disc).id, "p1");
  assert.equal(M.chainTail(disc).id, "p2");
  const failed = [P(1, "accepted", "v1"), P(2, "accepted", "v1"), P(3, "failed", "v2")];
  assert.equal(M.liveHead(failed).id, "p2");
  assert.equal(M.chainTail(failed).seq, 3);
  // a dead row in the middle changes nothing
  assert.equal(M.liveHead([P(1, "accepted", "v1"), P(2, "failed", "v1"), P(3, "proposed", "v1")]).id, "p3");
});

test("no patches, all rows dead, unsorted input, junk", () => {
  assert.equal(M.liveHead([]), null);
  assert.equal(M.chainTail([]), null);
  assert.equal(M.liveHead(null), null);
  assert.equal(M.chainTail(undefined), null);
  const dead = [P(1, "discarded", "v1"), P(2, "failed", "v1")];
  assert.equal(M.liveHead(dead), null);
  assert.equal(M.chainTail(dead).id, "p2");
  const unsorted = [P(3, "discarded", "v2"), P(1, "accepted", "v1"), null, P(4, "failed", "v2"), P(2, "candidate", "v2")];
  assert.equal(M.liveHead(unsorted).id, "p2");
  assert.equal(M.chainTail(unsorted).id, "p4");
});

test("a candidate carry on a draft: On v1, head v2, pending v2", () => {
  const patches = [P(1, "accepted", "v1"), P(2, "candidate", "v2", { origin: "carry" })];
  const on = M.onVersionId({ revision: draft("v1"), accepted: patches[0] });
  const head = M.liveHead(patches);
  assert.equal(on, "v1");
  assert.equal(M.headVersionId({ head, on }), "v2");
  assert.equal(M.pendingVersionId({ head, on }), "v2");
  // a carry only proposed (not rendered yet) is pending too
  assert.equal(M.pendingVersionId({ head: P(2, "proposed", "v2"), on }), "v2");
});

test("a kept carry: On v2, nothing pending", () => {
  const patches = [P(1, "accepted", "v1"), P(2, "accepted", "v2", { origin: "carry" })];
  const on = M.onVersionId({ revision: draft("v1"), accepted: patches[1] });
  assert.equal(on, "v2", "for a draft the accepted patch's base wins over the issue's pin");
  assert.equal(M.pendingVersionId({ head: M.liveHead(patches), on }), null);
  assert.equal(M.headVersionId({ head: M.liveHead(patches), on }), "v2");
});

test("a released issue is its pin: an open carry or an accepted patch on another version never moves it", () => {
  const rel = { status: "released", spec_version_id: "v1" };
  assert.equal(M.onVersionId({ revision: rel, accepted: null }), "v1");
  assert.equal(M.onVersionId({ revision: rel, accepted: P(2, "accepted", "v2") }), "v1");
  assert.equal(M.onVersionId({ revision: { status: "superseded", spec_version_id: "v1" }, accepted: P(2, "accepted", "v2") }), "v1");
  // the head still says what the next change would build on
  const patches = [P(1, "accepted", "v1"), P(2, "proposed", "v2")];
  assert.equal(M.pendingVersionId({ head: M.liveHead(patches), on: "v1" }), "v2");
  // a released issue with no pin falls to its job, then the catalogue
  assert.equal(M.onVersionId({ revision: { status: "released", spec_version_id: null }, jobVersionId: "vj", accepted: P(1, "accepted", "v9") }), "vj");
  assert.equal(M.onVersionId({ revision: { status: "released" }, catalogueVersionId: "vc" }), "vc");
});

test("no revision, no patches: the job's version, then the catalogue's, then null", () => {
  assert.equal(M.onVersionId({ revision: null, jobVersionId: null, accepted: null, catalogueVersionId: "vc" }), "vc");
  assert.equal(M.onVersionId({ revision: null, accepted: P(1, "accepted", "v3"), catalogueVersionId: "vc" }), "v3");
  assert.equal(M.onVersionId({ revision: { spec_version_id: null }, jobVersionId: "vj", catalogueVersionId: "vc" }), "vj", "a missing status reads draft");
  assert.equal(M.onVersionId({}), null);
  assert.equal(M.onVersionId(), null);
  assert.equal(M.headVersionId({ head: null, on: "v1" }), "v1");
  assert.equal(M.headVersionId({}), null);
  assert.equal(M.pendingVersionId({ head: null, on: "v1" }), null);
  assert.equal(M.pendingVersionId({ head: P(1, "accepted", "v2"), on: "v1" }), null, "an accepted head is not pending");
  assert.equal(M.pendingVersionId({ head: P(1, "proposed", "v1"), on: "v1" }), null, "a step on the same version is not pending");
});

test("countOnVersions over a mix: the pin, overridden only by a DRAFT's accepted patch", () => {
  const counts = M.countOnVersions({
    drawings: [
      { id: "d1", current_revision_id: "r1", spec_patch_id: null },   // released on v1
      { id: "d2", current_revision_id: "r2", spec_patch_id: "pa" },   // draft pinned v1, accepted on v2 → v2
      { id: "d3", current_revision_id: "r3", spec_patch_id: "pa" },   // released pinned v1, accepted names v2 → v1
      { id: "d4", current_revision_id: "r4", spec_patch_id: null },   // draft on v2
      { id: "d5", current_revision_id: null, spec_patch_id: null },   // nothing: not counted
      { id: "d6", current_revision_id: "r6", spec_patch_id: null },   // on a version of another template: not counted
      { id: "d7", current_revision_id: "r7", spec_patch_id: "gone" }, // draft, accepted row missing → its pin
    ],
    revisions: {
      r1: { status: "released", spec_version_id: "v1" }, r2: { status: "draft", spec_version_id: "v1" },
      r3: { status: "released", spec_version_id: "v1" }, r4: { status: "draft", spec_version_id: "v2" },
      r6: { status: "draft", spec_version_id: "other" }, r7: { status: "draft", spec_version_id: "v2" },
    },
    accepted: { pa: { spec_version_id: "v2" } },
    versionNumbers: { v1: 1, v2: 2 },
  });
  assert.deepEqual(counts, { "1": 2, "2": 3 });
  assert.deepEqual(M.countOnVersions({}), {});
  assert.deepEqual(M.countOnVersions(), {});
});

test("static: portal-api and the AI handler read the live head from the core; no reader takes the last row", () => {
  const api = read("supabase/functions/portal-api/index.ts");
  const ai = read("supabase/functions/portal-ai/handlers/drawing-spec.ts");
  for (const [name, src] of [["portal-api", api], ["drawing-spec.ts", ai]]) {
    const imp = src.match(/import \{[^}]*\} from "[^"]*_shared\/drawing-spec-core\.mjs";/gs) || [];
    assert.ok(imp.some((i) => /\bliveHead\b/.test(i)), `${name} imports liveHead from the spec core`);
  }
  assert.ok(!ai.includes("chain[chain.length - 1]"), "the handler no longer takes the last row of the chain");
  assert.match(ai, /liveHead\(chain, \{ accepted, since: rev\?\.created_at \?\? null \}\)/);
  assert.match(api, /liveHead\(patches, \{ accepted, since: revision\?\.created_at \?\? null \}\)/, "resolveLiveHead bounds the head to the current issue");
  assert.match(api, /liveHead\(patches, \{ accepted, since: onRevision\?\.created_at \?\? null \}\)/, "and so does getDrawingSpec");
  assert.equal((api.match(/\bliveHead\(/g) || []).length, 2, "no reader calls liveHead without the issue's bounds");
  assert.match(ai, /chainTail\(chain\)/);
  assert.match(ai, /onVersionId\(/);
  assert.ok(!api.includes("patches[patches.length - 1]"), "portal-api no longer takes the last row of the chain");
});

// ---- the live head is the CURRENT issue's (a step left open on an earlier issue is not built on) ----
test("liveHead: an open row left over from an earlier issue is not the head", () => {
  const since = "2026-11-20T10:00:00Z";
  for (const status of ["proposed", "candidate"]) {
    const left = { id: "p1", seq: 1, status, spec_version_id: "v1", created_at: "2026-11-10T09:00:00Z" };
    // Issue B: a draft pinned v2, no accepted patch, P1 made on Issue A.
    const head = M.liveHead([left], { accepted: null, since });
    assert.equal(head, null, status);
    const on = M.onVersionId({ revision: { status: "draft", spec_version_id: "v2" }, accepted: null });
    assert.equal(on, "v2");
    assert.equal(M.headVersionId({ head, on }), "v2", "the next change builds on the issue's version");
    assert.equal(M.pendingVersionId({ head, on }), null, "nothing reads as pending");
    // with no bounds the function is as it was
    assert.equal(M.liveHead([left]).id, "p1");
  }
});

test("liveHead: an open row made on the current issue is the head; so is a carry above a leftover", () => {
  const since = "2026-11-20T10:00:00Z";
  const left = { id: "p1", seq: 1, status: "proposed", spec_version_id: "v1", created_at: "2026-11-10T09:00:00Z" };
  const mine = { id: "p2", seq: 2, status: "proposed", spec_version_id: "v2", created_at: "2026-11-21T09:00:00Z" };
  assert.equal(M.liveHead([left, mine], { since }).id, "p2");
  assert.equal(M.liveHead([mine], { since }).id, "p2");
  // a carry row (accepted when the issue registered, made just BEFORE the issue row) outranks the leftover
  const carry = { id: "c", seq: 3, status: "accepted", spec_version_id: "v2", created_at: "2026-11-20T09:59:00Z" };
  assert.equal(M.liveHead([left, carry], { accepted: carry, since }).id, "c", "an accepted row is never filtered");
  // an open row at or below the accepted row's seq is left over, whatever its date
  const stray = { id: "s", seq: 2, status: "candidate", spec_version_id: "v1", created_at: "2026-11-25T09:00:00Z" };
  assert.equal(M.liveHead([stray, carry], { accepted: carry, since }).id, "c");
  // the step after the accepted row is the head
  const next = { id: "n", seq: 4, status: "candidate", spec_version_id: "v2", created_at: "2026-11-22T09:00:00Z" };
  assert.equal(M.liveHead([left, carry, next], { accepted: carry, since }).id, "n");
  // dead rows are still skipped; unreadable dates filter nothing
  assert.equal(M.liveHead([{ id: "d", seq: 9, status: "discarded" }, mine], { since }).id, "p2");
  assert.equal(M.liveHead([{ id: "u", seq: 1, status: "proposed" }], { since }).id, "u");
});

test("an open carry: pending is the head's base and the form's datum is read from the head's body, not On's", () => {
  // Draft on v1 (accepted), a datum promoted to v2, the carry (proposed) holds no datum of its own.
  const acc = { id: "a", seq: 1, status: "accepted", spec_version_id: "v1", patch: { datums: {} } };
  const carry = { id: "c", seq: 2, status: "proposed", spec_version_id: "v2", patch: { datums: {} }, created_at: "2026-11-22T09:00:00Z" };
  const on = M.onVersionId({ revision: { status: "draft", spec_version_id: "v1" }, accepted: acc });
  const head = M.liveHead([acc, carry], { accepted: acc, since: "2026-11-20T10:00:00Z" });
  assert.equal(on, "v1");
  assert.equal(M.pendingVersionId({ head, on }), "v2");
  const bodies = { v1: { datums: { x: "min" } }, v2: { datums: { x: "max" } } };
  const headBody = bodies[M.pendingVersionId({ head, on })];
  const datumSide = (axis) => (head.patch.datums || {})[axis] || (headBody.datums || {})[axis] || "min";
  assert.equal(datumSide("x"), "max", "what the candidate is drawn with");
});

test("static: getDrawingSpec sends the head's body beside On's; registering an issue closes the earlier issue's open rows", () => {
  const api = read("supabase/functions/portal-api/index.ts");
  assert.match(api, /head_template: pendingVersion \? \{\s*\n\s*name: pendingVersion\.name, version: pendingVersion\.version, spec_version_id: pendingVersion\.id,\s*\n\s*body: templateBodyKeys\(pendingVersion\),/);
  assert.match(api, /update\(\{ status: "discarded" \}\)\.eq\("drawing_id", drawing\.id\)\.in\("status", \["proposed", "candidate"\]\);\s*\n\s*if \(job\.spec_patch_id\) q = q\.neq\("id", job\.spec_patch_id\);/);
  assert.match(api, /select\("id, status, spec_version_id, render_job_id, created_at"\)/, "the issue's created_at bounds the head");
  assert.match(api, /"turn_id, status, job_id, created_by, created_at"/, "the patch rows carry created_at");
});
