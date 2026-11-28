// Drawing Templates phase 5 — "The sandbox draws": the portal-api surface
// (docs/DRAWING_TEMPLATES.md §4.4, §5.3, §7, §10.2, §12 row 5). Static over
// index.ts like the phase 1 and 2 api tests; the pure rules behind it are
// proven in tests/drawing-template-core, template-rules-core, drawing-spec-core
// and spec-head-core. No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import * as R from "../supabase/functions/_shared/render-job-core.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const src = read("supabase/functions/portal-api/index.ts");
const ai = read("supabase/functions/portal-ai/handlers/drawing-spec.ts");

const NEW_ACTIONS = ["requestDrawingTemplateSandboxRender", "getDrawingTemplateSandboxCompare", "bringUpDrawingTemplateSandbox"];
function block(action) {
  const at = src.indexOf(`if (action === "${action}") {`);
  assert.ok(at >= 0, `portal-api does not implement ${action}`);
  const next = src.indexOf("if (action === ", at + 10);
  return src.slice(at, next > 0 ? next : undefined);
}
const between = (a, b) => {
  const i = src.indexOf(a);
  assert.ok(i >= 0, `${a} not found`);
  const j = src.indexOf(b, i);
  assert.ok(j > i, `${b} not found after ${a}`);
  return src.slice(i, j);
};

test("each new action starts with the Rushroom tier line; none is a supplier action, a supplier write or a heavy route", () => {
  const supplier = src.match(/const SUPPLIER_ACTIONS = new Set\(\[([\s\S]*?)\]\);/)[1];
  const writes = src.match(/const SUPPLIER_WRITES = new Set\(\[([\s\S]*?)\]\);/)[1];
  const heavy = read("assets/api.js").match(/const HEAVY_ROUTES = \{([\s\S]*?)\n  \};/)[1];
  for (const a of NEW_ACTIONS) {
    const first = block(a).split("\n")[1].trim();
    assert.equal(first, 'if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);', `${a} does not start with the tier line`);
    assert.ok(!supplier.includes(`"${a}"`), `${a} is in SUPPLIER_ACTIONS`);
    assert.ok(!writes.includes(`"${a}"`), `${a} is in SUPPLIER_WRITES`);
    assert.ok(!heavy.includes(a), `${a} is a heavy route`);
  }
  for (const f of ["supabase/functions/portal-ai/index.ts", "supabase/functions/portal-cellar/index.ts"]) {
    const other = read(f);
    for (const a of NEW_ACTIONS) assert.ok(!other.includes(`"${a}"`), `${a} is also handled in ${f}`);
  }
});

test("a sandbox knows its Base: the field is read, shown and set when the sandbox is created", () => {
  assert.match(between("const TEMPLATE_CHANGE_FIELDS =", "const TEMPLATE_CATCH_FIELDS"), /base_version_id/);
  assert.match(between("function sandboxView(", "/** The 409 every sandbox write"), /base_version_id: row\.base_version_id \?\? null/);
  const create = block("createDrawingTemplateSandbox");
  assert.match(create, /const baseNow = await loadBaseRow\(tdb\);/);
  assert.match(create, /base_version_id: baseNow\?\.spec\?\.current_version_id \?\? null/);
});

test("Render: a sandbox only, a reference and a Base required, one try item per part with its fingerprint; rev does not move", () => {
  const b = block("requestDrawingTemplateSandboxRender");
  assert.match(b, /if \(!row\) return json\(\{ error: "Sandbox not found" \}, 404\);/);
  assert.match(b, /if \(!SANDBOX_OPEN\.includes\(row\.state\)\) return json\(\{ error: sandboxStateRefusal\(row\.state\) \}, 409\);/);
  assert.match(b, /if \(body\.rev != null && body\.rev !== "" && Number\(body\.rev\) !== row\.rev\) return sandboxConflict\(row\);/, "a rev that is given is checked");
  assert.match(b, /if \(!part_type\.reference\) return json\(\{ error: "No reference" \}, 409\);/);
  assert.equal((b.match(/return json\(\{ error: "No Base" \}, 409\);/g) || []).length, 2);
  assert.match(b, /if \(!ids\.length\) ids = \[part_type\.reference\.component_id\];/, "no ids = the reference alone");
  assert.match(b, /ids\.length > SANDBOX_MAX_TRY_PARTS \+ 1/);
  assert.match(b, /return json\(\{ error: "Part is not on this sandbox" \}, 400\);/);
  assert.match(b, /skipped\.push\(\{ component_id: cid, reason: "No CAD" \}\);/);
  // a sandbox from before 0072 is given today's Base without its rev moving
  assert.match(b, /\.update\(\{ base_version_id: baseNow\.spec\.current_version_id \}\)\s*\.eq\("id", row\.id\)\.in\("state", SANDBOX_OPEN\)\.is\("base_version_id", null\);/);
  assert.ok(!b.includes("writeSandbox("), "Render does not bump the sandbox's rev");
  // queued renders of the same parts are replaced; one running for the same fingerprint is the answer
  assert.match(b, /\.update\(\{ status: "cancelled", finished_at: at \}\)\s*\.eq\("change_id", row\.id\)\.eq\("purpose", "try"\)\.eq\("status", "queued"\)\.in\("component_id", wantIds\);/);
  assert.match(b, /it\.request\?\.body_sha256 === row\.body_sha256 && it\.spec_version_id === row\.base_version_id/);
  assert.match(b, /purpose: "try", part_type_id: row\.part_type_id, change_id: row\.id, spec_version_id: row\.base_version_id,/);
  assert.match(b, /request: \{ body_sha256: row\.body_sha256, base_version: baseVersion\.version, is_reference: p\.is_reference === true/);
  assert.match(b, /return json\(\{ items, skipped \}\);/);
});

test("the pump: try renders beside reference; a closed or changed sandbox and a changed STEP are skipped by name", () => {
  const pump = between("async function pumpTemplateItem(", "async function recordDrawingEvent(");
  assert.match(pump, /if \(item\.purpose !== "reference" && item\.purpose !== "try"\) \{ await failItem\(`Purpose \$\{item\.purpose\} is not built yet`\); return PUMP_CLOSED; \}/);
  assert.match(pump, /if \(!change\) \{ await failItem\("the sandbox no longer exists"\); return PUMP_CLOSED; \}/);
  // Phase 6: a sandbox that is put forward still draws its own renders.
  assert.match(pump, /if \(!SANDBOX_OPEN\.includes\(change\.state\)\) return await skipItem\("the sandbox was closed"\);/);
  assert.match(pump, /\(item\.request\?\.body_sha256 \?\? null\) !== \(change\.body_sha256 \?\? null\) \|\| item\.spec_version_id !== change\.base_version_id/);
  assert.match(pump, /return await skipItem\("the sandbox changed after the render was asked"\);/);
  assert.match(pump, /const reason = "the STEP changed after it was queued";/);
  assert.match(pump, /status: "skipped"/);
  // the sandbox checks come before the job row is made
  assert.ok(pump.indexOf("the sandbox changed after the render was asked") < pump.indexOf('mode: "sandbox", template_item_id: item.id,\n    component_id'), "a try item is checked before its job is inserted");
  // the job row is the reference render's: mode sandbox on the Base version (the 0071 shape CHECK)
  assert.match(pump, /mode: "sandbox", template_item_id: item\.id,\s*\n\s*component_id: item\.component_id, cad_model_revision_id: item\.cad_model_revision_id, cad_file_id: item\.cad_file_id,\s*\n\s*spec_version_id: item\.spec_version_id, spec: version\.name, issue: null,/);
});

test("the poll answer of a sandbox job carries the purpose and the type body as a canonical string with its fingerprint", () => {
  const pump = between("async function pumpTemplateItem(", "async function recordDrawingEvent(");
  assert.match(pump, /type_body = canonicalJson\(change\.body\);/);
  assert.match(pump, /type_body_sha256 = await canonicalSha\(type_body\);/);
  assert.match(pump, /if \(type_body_sha256 !== change\.body_sha256\) return await closeAs\("the sandbox's rules do not hash to their fingerprint"\);/);
  assert.match(pump, /mode: "sandbox", template_item_id: item\.id, purpose: item\.purpose, type_body, type_body_sha256,/);
  assert.match(pump, /let type_body: string \| null = null, type_body_sha256: string \| null = null;/, "a reference render carries none");
  // the Base body still travels alone, and the mirror list is the Base alone
  assert.match(pump, /spec: version\.name, spec_body, spec_body_sha256, spec_patch: null, patch_sha256: null,/);
  assert.match(between("async function templateList(", "async function drawingsPerVersion("), /r\.level === "base"/);
});

test("finish, mode sandbox: the wanted fingerprint goes into the check, the short summary onto the item, a named failure is a result", () => {
  const fin = block("finishDrawingRender");
  const sb = fin.slice(fin.indexOf('if (job.mode === "sandbox") {'), fin.indexOf("const artifacts = normaliseRenderArtifacts(job, result.artifacts);"));
  assert.match(sb, /const wantTypeSha = item\.purpose === "try" \? \(item\.request\?\.body_sha256 \?\? null\) : null;/);
  assert.match(sb, /versionSha: version\?\.body_sha256 \?\? null, sheets, wantTypeSha,/);
  assert.match(sb, /if \("error" in check\) return await fail\(check\.error\);/);
  assert.match(sb, /const short = sandboxRenderSummary\(\{ \.\.\.res, verify_ok, verify: verifyFacts \}\);/);
  assert.match(sb, /\.\.\.short,/);
  assert.match(sb, /artifacts: failed \? null : sheets,/);
  assert.match(sb, /body_sha256: item\.request\?\.body_sha256 \?\? null, base_version_id: item\.spec_version_id \?\? null,/);
  assert.match(sb, /`Not drawn · \$\{short\.failure\}`/);
  assert.match(sb, /"Sandbox drawn · no drawing written"/);
  assert.match(sb, /"Reference drawn · no drawing written"/);
  assert.match(sb, /storage_path: null, file_name: null, sha256: null,/, "a named failure registers no file");
  assert.match(sb, /\.update\(\{ status: "done", finished_at: at, error: null, summary \}\)/, "the item is done in every result case");
  // the sandbox branch still sits before the verification guard: a failed verify is a result
  assert.ok(fin.indexOf('if (job.mode === "sandbox") {') < fin.indexOf('return await fail("drawset verification failed");'));
});

test("getDrawingTemplateSandbox answers the Base, behind, the renders and the saved state; the item answer carries its request", () => {
  const b = block("getDrawingTemplateSandbox");
  assert.match(b, /sandboxStanding\(tdb, row, part_type\)/);
  assert.match(b, /loadSavedRender\(tdb, part_type, row\.base_version_id \?\? null\)/, "the saved state is the reference on the sandbox's Base");
  assert.match(b, /sandbox\.base = standing\.base \? \{ version_id: standing\.base\.id, version: standing\.base\.version, label: `Base v\$\{standing\.base\.version\}` \} : null;/);
  assert.match(b, /sandbox\.behind = standing\.behind;/);
  assert.match(b, /const renders = await loadSandboxRenders\(tdb, row, parts\);/);
  const renders = between("async function loadSandboxRenders(", "/** Queue a `features` item");
  assert.match(renders, /\.eq\("change_id", row\.id\)\.eq\("purpose", "try"\)\.neq\("status", "cancelled"\)/);
  assert.match(renders, /const now = \{ bodySha: row\.body_sha256, baseVersionId: row\.base_version_id, cadSha: part\?\.cad_sha256 \?\? null \};/);
  assert.match(renders, /const it: any = pickSandboxRender\(list, now\);/, "the render of a part is chosen by state, not the newest row");
  assert.match(renders, /state: sandboxRenderState\(it, now\),/);
  for (const k of ["item_id", "component_id", "is_reference", "status", "state", "error", "verdict", "failure", "finished_at", "job_id", "body_sha256", "base_version", "summary"]) {
    assert.match(renders, new RegExp(`\\b${k}\\b`), `renders lack ${k}`);
  }
  const saved = between("async function loadSavedRender(", "/** Whether the type's reference is being drawn");
  assert.match(saved, /if \(baseVersionId\) q = q\.eq\("spec_version_id", baseVersionId\);/, "never a render on another Base version");
  assert.match(saved, /\.limit\(20\);\s*\n\s*const it: any = pickSavedRender\(\(rows \|\| \[\]\) as any\[\]\);/, "the newest WITH SHEETS, not the newest row");
  assert.match(saved, /base_version_id: it\.spec_version_id \?\? null,/);
  assert.match(saved, /\.eq\("purpose", "reference"\)\.eq\("status", "done"\)\.eq\("cad_sha256", sha\)/, "saved = the reference render made from the pinned STEP");
  assert.match(saved, /label: v\?\.version != null \? `Base v\$\{v\.version\}` : "Base",/);
  const standing = between("async function sandboxStanding(", "/** The saved state a sandbox is compared with");
  assert.match(standing, /sandboxBehind\(\{/);
  assert.match(standing, /replayRuleOps\(targetStart, /);
  assert.match(standing, /const targetStart = restored \? row\.start_body : typeCurrent \? normaliseRuleBody\(typeCurrent\.body\) : row\.start_body;/);
  assert.match(standing, /blocked: replay\.blocked,/);
  assert.match(block("getDrawingTemplateItem"), /select\(TEMPLATE_RENDER_FIELDS\)/);
  assert.match(src, /const TEMPLATE_RENDER_FIELDS = `\$\{TEMPLATE_ITEM_FIELDS\}, change_id, request`;/);
});

test("Compare reads only: both lists through the shared diff and its words", () => {
  const b = block("getDrawingTemplateSandboxCompare");
  assert.match(b, /loadSavedRender\(tdb, part_type, row\.base_version_id \?\? null\),/);
  assert.match(b, /r\.summary\?\.verdict === "pass" \|\| r\.summary\?\.verdict === "fail"/, "the sandbox's side is a render with sheets");
  assert.match(b, /const empty = \{ saved: savedOut, saved_base, saved_pending, sandbox, head: \[\], lines: \[\], touched: \[\], counts: null, rows_missing: null \};\s*\n\s*if \(!saved \|\| !sandbox\) return json\(empty\);/);
  // A list that was not read is null, never []: the diff is not run on it.
  assert.match(b, /readJobDimensions\(resultOf\.get\(saved\.job_id\)\), readJobDimensions\(resultOf\.get\(sandbox\.job_id\)\),/);
  assert.ok(!b.includes("loadJobDimensions("), "Compare never reads a list as [] when it was not read");
  assert.match(b, /if \(jErr\) return json\(\{ error: jErr\.message \}, 400\);/);
  const guard = b.indexOf("if (!sides.diff) return json({ ...empty, rows_missing: sides.rows_missing });");
  assert.ok(guard > 0 && guard < b.indexOf("const diff = diffDimensionLists(savedRows, sandboxRows);"), "the same-Base / lists-read check comes before the diff");
  assert.match(b, /compareSides\(\{\s*\n\s*savedRows, sandboxRows, savedBaseId: saved\.base_version_id \?\? null,/);
  assert.match(b, /const diff = diffDimensionLists\(savedRows, sandboxRows\);/);
  assert.match(b, /head: describeDiffHead\(diff\), lines: describeDiffRows\(diff, \{ composed: true \}\), touched: diffTouchedKeys\(diff\), counts: diff\.counts,/);
  const reader = between("async function readJobDimensions(", "/** Every object under a job's render folder");
  assert.equal((reader.match(/return null;/g) || []).length, 3, "no sidecar, a storage error and an unreadable file are null");
  assert.match(reader, /return \(await readJobDimensions\(result\)\) \?\? \[\];/, "the counting reader keeps its [] through the wrapper");
  for (const w of [".insert(", ".update(", ".delete(", ".upsert(", "writeSandbox("]) assert.ok(!b.includes(w), `Compare writes (${w})`);
});

test("Bring up: rev-guarded, refused when not behind or while a lost change is not dropped, then one guarded write", () => {
  const b = block("bringUpDrawingTemplateSandbox");
  const check = b.indexOf("if (Number(body.rev) !== row.rev) return sandboxConflict(row);");
  const write = b.indexOf("await writeSandbox(tdb, row, {");
  assert.ok(check > 0 && write > check, "the rev is checked before the write");
  // Bring up is from play only (phase 6: not while put forward), and its write is narrowed to that state.
  assert.match(b, /if \(row\.state !== "sandbox"\) return json\(\{ error: sandboxStateRefusal\(row\.state\) \}, 409\);/);
  assert.match(b, /\}, \["sandbox"\]\);/);
  assert.match(b, /if \(!standing\.behind\) return json\(\{ error: "Nothing to bring up" \}, 409\);/);
  assert.match(b, /const left = blocked\.filter\(\(b\) => !drop\.has\(b\.index\)\);/);
  assert.match(b, /return json\(\{ error: `\$\{left\.length\} \$\{left\.length === 1 \? "change no longer fits" : "changes no longer fit"\}`, blocked \}, 409\);/);
  assert.ok(b.indexOf("no longer fit") < write, "nothing is written while a lost change is not dropped");
  assert.match(b, /start_body: standing\.targetStart, operations: standing\.replay\.kept\.map\(\(i\) => prior\[i\]\),/);
  assert.match(b, /base_version_id: standing\.baseCurrent\?\.id \?\? row\.base_version_id \?\? null,/);
  assert.match(b, /started_from_version_id: isBaseLevel \? standing\.baseCurrent\?\.id \?\? row\.started_from_version_id \?\? null : standing\.typeCurrent\?\.id \?\? null,/);
  assert.match(b, /if \(!next\) return sandboxConflict\(await loadSandbox\(tdb, row\.id\)\);/);
  assert.match(b, /drawing_template_marks"\)\.delete\(\)\.in\("id", gone\)/, "marks of rules that are gone are pruned");
  assert.match(b, /\.eq\("change_id", row\.id\)\.in\("purpose", \["try", "catch"\]\)\.eq\("status", "queued"\)/, "queued renders and catches are cancelled");
  assert.match(b, /dropped: blocked\.map\(\(b\) => b\.line\)/);
});

test("§7: Apply, Promote and Rebase build on the live head; the seq and its guard read the chain's tail", () => {
  for (const a of ["applyDrawingSpecOps", "promoteDrawingSpecOps", "rebaseDrawingSpec"]) {
    const b = block(a);
    assert.match(b, /await resolveLiveHead\(tdb, drawing, patches\)/, `${a} does not read the live head`);
    assert.ok(!b.includes("latest.patch") && !b.includes("latest?.id"), `${a} still builds on the last row`);
    assert.match(b, /const tail = chainTail\(patches\);\s*\n\s*const latestSeq = tail \? Number\(tail\.seq\) : 0;/, `${a}: the seq is the tail's`);
    assert.match(b, /parent_id: head\?\.id \?\? null/, `${a}: the parent is the live head`);
    assert.match(b, /seq: latestSeq \+ 1/);
  }
  assert.match(block("applyDrawingSpecOps"), /const basePatch = head \? head\.patch : emptyPatch\(/);
  assert.match(block("promoteDrawingSpecOps"), /const basePatch = head \? head\.patch : emptyPatch\(/);
  assert.match(block("rebaseDrawingSpec"), /const base = head \? head\.patch : emptyPatch\(null\);/);
  const rlh = between("async function resolveLiveHead(", "/** The catalogue with each row's current version attached");
  assert.match(rlh, /const head = liveHead\(patches, \{ accepted, since: revision\?\.created_at \?\? null \}\);/);
  assert.match(rlh, /headVersionId\(\{ head, on: on\?\.id \?\? null \}\)/);
});

test("§7: resolveDrawingSpecVersion and drawingsPerVersion answer On; getDrawingSpec adds on, head and pending and keeps latest", () => {
  const on = between("async function resolveDrawingSpecVersion(", "/** Live head (DRAWING_TEMPLATES §7)");
  assert.match(on, /select\("id, status, spec_version_id, render_job_id, created_at"\)/, "the issue's status decides");
  assert.match(on, /return \(await resolveDrawingOn\(tdb, drawing, patches\)\)\.on;/);
  assert.match(on, /const accepted = drawing\.spec_patch_id \? \(patches \|\| \[\]\)\.find\(\(p\) => p\.id === drawing\.spec_patch_id\) \|\| null : null;/);
  assert.equal((on.match(/onVersionId\(/g) || []).length, 3);
  const per = between("async function drawingsPerVersion(", "/** The render job behind a drawing's current issue");
  assert.match(per, /return countOnVersions\(\{ drawings, revisions, accepted, versionNumbers \}\);/);
  assert.ok(!per.includes('order("seq"'), "the count no longer lets the last patch row win");
  const g = block("getDrawingSpec");
  assert.match(g, /const latest = chainTail\(patches\);/);
  assert.match(g, /const head = liveHead\(patches, \{ accepted, since: onRevision\?\.created_at \?\? null \}\);/);
  assert.match(g, /on: pinned \? \{ spec_version_id: pinned\.id, name: pinned\.name, version: pinned\.version \} : null,/);
  assert.match(g, /head: patchOut\(head\),/);
  assert.match(g, /pending: pendingId \? \{/);
  assert.match(g, /latest: patchOut\(latest\),/);
  assert.match(g, /drift: !!currentVersion && currentVersion\.id !== pinned\.id,/);
});

test("the AI handler proposes against the live head and names phase 4's row kinds", () => {
  assert.match(ai, /const head = liveHead\(chain, \{ accepted, since: rev\?\.created_at \?\? null \}\);/);
  assert.match(ai, /const patchNow = head\?\.patch \|\| \{\};/);
  assert.match(ai, /const versionId: string \| null = headVersionId\(\{ head, on: onId \}\);/);
  assert.match(ai, /PATCH NOW \(seq \$\{tail\?\.seq \?\? 0\}\)/);
  assert.match(ai, /pos_t_far/);
  assert.match(ai, /ctq_across/);
});

test("guards that must not move: portal-api stays light, no table was added", () => {
  for (const heavy of ["jszip", "pdf-lib", "cellar-service"]) {
    const imports = src.split("\n").filter((l) => /^import /.test(l) || /^\} from /.test(l)).join("\n");
    assert.ok(!imports.includes(heavy), `portal-api imports ${heavy}`);
  }
  const tenant = read("supabase/functions/_shared/tenant.ts");
  assert.match(tenant, /"drawing_template_changes"/);
  assert.doesNotMatch(read("supabase/migrations/0072_template_sandbox_base.sql").replace(/--.*$/gm, ""), /CREATE TABLE/);
});

// ---- the fixes after review: the picks, the pump's loop, cancel on change, the saved side ----
const fp = { bodySha: "a".repeat(64), baseVersionId: "v3", cadSha: "c".repeat(64) };
const tryItem = (id, status, o = {}) => ({
  id, status, spec_version_id: o.base ?? "v3", cad_sha256: o.cad ?? "c".repeat(64), job_id: o.job ?? (status === "done" ? `j${id}` : null),
  request: { body_sha256: o.body ?? "a".repeat(64) }, summary: status === "done" ? { verdict: o.verdict ?? "pass" } : null, error: o.error ?? null,
});

test("pickSandboxRender: an item that never drew, or failed for other rules, does not hide a render that is fresh now", () => {
  const A = tryItem("A", "done");                                   // fresh for the sandbox as it is now
  const other = "b".repeat(64);
  // newest first
  assert.equal(R.pickSandboxRender([tryItem("B", "skipped", { body: other }), A], fp).id, "A", "skipped over fresh");
  assert.equal(R.pickSandboxRender([tryItem("B", "failed", { body: other }), A], fp).id, "A", "failed for other rules over fresh");
  assert.equal(R.pickSandboxRender([tryItem("B", "failed"), A], fp).id, "B", "a failed attempt at THIS working copy is the newest word");
  const stale = tryItem("S", "done", { body: other });
  assert.equal(R.pickSandboxRender([tryItem("B", "skipped", { body: other }), stale], fp).id, "B", "skipped over stale: the skip is shown");
  assert.equal(R.pickSandboxRender([tryItem("B", "failed", { body: other }), stale], fp).id, "B", "failed over stale");
  assert.equal(R.pickSandboxRender([tryItem("C", "queued"), A], fp).id, "C", "queued over fresh");
  assert.equal(R.pickSandboxRender([tryItem("C", "running"), tryItem("B", "skipped"), A], fp).id, "C");
  assert.equal(R.pickSandboxRender([tryItem("X", "cancelled"), A], fp).id, "A", "cancelled is passed over");
  assert.equal(R.pickSandboxRender([tryItem("X", "cancelled")], fp), null);
  assert.equal(R.pickSandboxRender([], fp), null);
  assert.equal(R.pickSandboxRender(null, fp), null);
  // the state the page is told is the picked item's
  assert.equal(R.sandboxRenderState(R.pickSandboxRender([tryItem("B", "skipped", { body: other }), A], fp), fp), "fresh");
});

test("pickSavedRender: the newest reference render WITH SHEETS; a refused one is passed over, a phase 1 item counts", () => {
  const ref = (id, summary, o = {}) => ({ id, status: o.status ?? "done", job_id: o.job === undefined ? `j${id}` : o.job, summary });
  const sheets = { pdf: "x.pdf", pngs: ["1.png"] };
  const refused = ref("N", { verdict: "failure", failure: "cannot tell the inside face: 40 / 38", artifacts: null });
  const good = ref("G", { verdict: "pass", artifacts: sheets });
  const phase1 = ref("P", { verify_ok: true, artifacts: sheets });   // no verdict before phase 5
  assert.equal(R.pickSavedRender([refused, good]).id, "G", "an older good render is used");
  assert.equal(R.pickSavedRender([refused]), null);
  assert.equal(R.pickSavedRender([phase1]).id, "P");
  assert.equal(R.pickSavedRender([ref("X", { verdict: "pass", artifacts: sheets }, { job: null }), good]).id, "G", "no job, no sheets");
  assert.equal(R.pickSavedRender([ref("X", { verdict: "pass", artifacts: { pngs: [] } }), good]).id, "G", "no PDF");
  assert.equal(R.pickSavedRender([ref("X", { verdict: "pass", artifacts: sheets }, { status: "failed" }), good]).id, "G");
  assert.equal(R.pickSavedRender([ref("X", null), good]).id, "G");
  assert.equal(R.pickSavedRender([]), null);
  assert.equal(R.pickSavedRender(null), null);
});

test("compareSides: no diff across Base versions, none on a list that was not read", () => {
  const rows = [{ feature: "h", kind: "dia" }];
  assert.deepEqual(R.compareSides({ savedRows: rows, sandboxRows: rows, savedBaseId: "v4", sandboxBaseId: "v4" }), { diff: true });
  assert.deepEqual(R.compareSides({ savedRows: [], sandboxRows: [], savedBaseId: "v4", sandboxBaseId: "v4" }), { diff: true }, "an empty list IS a list");
  assert.deepEqual(R.compareSides({ savedRows: rows, sandboxRows: rows, savedBaseId: "v3", sandboxBaseId: "v4" }), { diff: false, rows_missing: null });
  assert.deepEqual(R.compareSides({ savedRows: rows, sandboxRows: rows, savedBaseId: null, sandboxBaseId: "v4" }), { diff: false, rows_missing: null });
  assert.deepEqual(R.compareSides({ savedRows: null, sandboxRows: rows, savedBaseId: "v4", sandboxBaseId: "v4" }), { diff: false, rows_missing: "saved" });
  assert.deepEqual(R.compareSides({ savedRows: rows, sandboxRows: null, savedBaseId: "v4", sandboxBaseId: "v4" }), { diff: false, rows_missing: "sandbox" });
  assert.deepEqual(R.compareSides({ savedRows: null, sandboxRows: undefined, savedBaseId: "v4", sandboxBaseId: "v4" }), { diff: false, rows_missing: "both" });
  assert.deepEqual(R.compareSides(), { diff: false, rows_missing: "both" });
});

test("sandboxFinishCheck: a named failure is a result for a sandbox's own render only; a reference render fails with the reason", () => {
  const sha = "c".repeat(64), spec = "d".repeat(64), type = "a".repeat(64);
  const refused = { failure: "cannot tell the inside face: 40 / 38", source_sha256: sha, spec_sha256: spec, type_body_sha256: type };
  const base = { result: refused, itemCadSha: sha, versionSha: spec, sheets: null };
  assert.deepEqual(R.sandboxFinishCheck({ ...base, wantTypeSha: type, purpose: "try" }), { source: sha, verify_ok: false, verify: null, failure: true });
  assert.deepEqual(R.sandboxFinishCheck({ ...base, result: { ...refused, type_body_sha256: null }, wantTypeSha: null, purpose: "reference" }),
    { error: "cannot tell the inside face: 40 / 38" }, "the reference item fails, in the engine's words");
  // a reference render that drew is unchanged
  const drew = R.sandboxFinishCheck({ result: { source_sha256: sha, spec_sha256: spec, verify_ok: true }, itemCadSha: sha, versionSha: spec, sheets: { pdf: "a.pdf", pngs: ["1.png"] }, wantTypeSha: null, purpose: "reference" });
  assert.equal(drew.verify_ok, true); assert.ok(!("error" in drew));
  assert.match(block("finishDrawingRender"), /versionSha: version\?\.body_sha256 \?\? null, sheets, wantTypeSha, purpose: item\.purpose,/);
});

test("the pump walks past an item it closes: a stale item costs no poll cycle, an empty queue or a lost claim ends the poll", async () => {
  const pump = between("async function pumpTemplateItem(", "/** One turn of the pump");
  const loop = pump.match(/for \(let i = 0; i <= PUMP_MAX_CLOSED; i\+\+\) \{\s*\n\s*const r = await pumpOneTemplateItem\(tdb, agent, at\);\s*\n\s*if \(r !== PUMP_CLOSED\) return r;\s*\n\s*\}\s*\n\s*return null;/);
  assert.ok(loop, "the pump loops over closed items");
  assert.match(src, /const PUMP_MAX_CLOSED = 25;/);
  assert.ok(pump.indexOf('.is("job_id", null).lt("taken_at"') < pump.indexOf("for (let i = 0;"), "the stale-claim sweep runs once, outside the loop");
  const one = between("async function pumpOneTemplateItem(", "async function recordDrawingEvent(");
  assert.match(one, /if \(!next\) return null;/, "an empty queue ends the poll");
  assert.match(one, /if \(!taken\?\.length\) return null;/, "a lost claim ends the poll");
  assert.match(one, /status: "queued", taken_at: null, error: reason\.slice\(0, 2000\) \}\)\s*\n\s*\.eq\("id", item\.id\)\.eq\("status", "running"\);\s*\n\s*return null;/, "an item put back in the queue ends the poll (never a spin on one item)");
  const skip = one.match(/const skipItem = async \(reason: string\) => \{[\s\S]*?\n  \};/)[0];
  assert.match(skip, /status: "skipped"[\s\S]*return PUMP_CLOSED;/);
  const rule = between("async function pumpRuleItem(", "/** What pumpOneTemplateItem answers");
  assert.match(rule.match(/const skipItem = async \(reason: string\) => \{[\s\S]*?\n  \};/)[0], /return PUMP_CLOSED;/);
  // The loop itself, run: 20 closed items then a job is ONE poll; it stops at the bound.
  const run = async (answers) => {
    const PUMP_CLOSED = Symbol("closed"), PUMP_MAX_CLOSED = 25;
    let calls = 0;
    const pumpOneTemplateItem = async () => { const a = answers[calls++]; return a === "closed" ? PUMP_CLOSED : a ?? null; };
    const f = new Function("PUMP_CLOSED", "PUMP_MAX_CLOSED", "pumpOneTemplateItem", "tdb", "agent", "at", `return (async () => { ${loop[0]} })();`);
    return { out: await f(PUMP_CLOSED, PUMP_MAX_CLOSED, pumpOneTemplateItem, null, "w", "t"), calls };
  };
  assert.deepEqual(await run([...Array(20).fill("closed"), { id: "job" }]), { out: { id: "job" }, calls: 21 });
  assert.deepEqual(await run(["closed", null, { id: "never" }]), { out: null, calls: 2 }, "null ends the poll");
  assert.deepEqual(await run(Array(100).fill("closed")), { out: null, calls: 26 }, "bounded");
});

test("a change to the rules cancels the renders asked of the sandbox as it was", () => {
  const cancel = between("async function cancelQueuedTryItems(", "/** The reference drawn on the Base alone");
  assert.match(cancel, /if \(\(before\?\.body_sha256 \?\? null\) === \(after\?\.body_sha256 \?\? null\)\) return;/, "only when the fingerprint moved");
  assert.match(cancel, /update\(\{ status: "cancelled", finished_at: new Date\(\)\.toISOString\(\) \}\)\s*\n\s*\.eq\("change_id", before\.id\)\.eq\("purpose", "try"\)\.eq\("status", "queued"\);/);
  for (const a of ["applyDrawingTemplateOps", "removeDrawingTemplateOp"]) {
    const b = block(a);
    const write = b.indexOf("await writeSandbox(tdb, row, {");
    const lost = b.indexOf("if (!next) return sandboxConflict(await loadSandbox(tdb, row.id));");
    const c = b.indexOf("await cancelQueuedTryItems(tdb, row, next);");
    assert.ok(write > 0 && lost > write && c > lost, `${a} cancels after its guarded write succeeded`);
  }
});

test("Compare's saved side: the reference on the sandbox's Base, asked for with the sandbox's render when the current Base has none", () => {
  const q = between("async function queueReferenceOnBase(", "/** Queue a `features` item");
  assert.match(q, /if \(!base\?\.spec\?\.current_version_id \|\| base\.spec\.current_version_id !== row\.base_version_id\) return false;/, "a sandbox that is behind asks for nothing");
  assert.match(q, /if \(await loadSavedRender\(tdb, partType, row\.base_version_id\)\) return false;/);
  assert.match(q, /if \(await savedRenderPending\(tdb, partType, row\.base_version_id\)\) return false;/, "never two at once");
  assert.match(q, /purpose: "reference", part_type_id: partType\.id, spec_version_id: row\.base_version_id,/);
  assert.match(block("requestDrawingTemplateSandboxRender"), /if \(wantIds\.includes\(part_type\.reference\.component_id\)\) await queueReferenceOnBase\(tdb, session, part_type, row\);/);
  const c = block("getDrawingTemplateSandboxCompare");
  assert.match(c, /const saved_base = baseOn\?\.version != null \? `Base v\$\{baseOn\.version\}` : "Base";/);
  assert.match(c, /base_version_id: it\.spec_version_id \?\? null,/, "the sandbox's render says which Base it was drawn on");
  for (const w of [".insert(", ".update(", ".delete(", "writeSandbox(", "queueReferenceOnBase("]) assert.ok(!c.includes(w), `Compare writes (${w})`);
});

test("Bring up replays with the old start: an operation on a rule the newer version also changed is listed", () => {
  const standing = between("async function sandboxStanding(", "/** The saved state a sandbox is compared with");
  assert.match(standing, /const ops = Array\.isArray\(row\.operations\) \? row\.operations : \[\];/);
  assert.match(standing, /: replayRuleOps\(targetStart, ops, row\.start_body\);/);
});
