// Drawing Templates phase 6 — "Decide and Save": portal-api, read as text
// (the phase 5 file's style). What the actions DO is run in
// tests/drawing-templates-phase6-sim.test.mjs; this file pins the guards that
// must not move: the tier line, the exact words, the order of the branches.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const src = read("supabase/functions/portal-api/index.ts");
const block = (action) => {
  const at = src.indexOf(`if (action === "${action}") {`);
  assert.ok(at >= 0, `portal-api does not implement ${action}`);
  const next = src.indexOf("if (action === ", at + 10);
  return src.slice(at, next > 0 ? next : undefined);
};
const between = (a, b) => {
  const i = src.indexOf(a);
  assert.ok(i >= 0, `${a} not found`);
  const j = src.indexOf(b, i);
  assert.ok(j > i, `${b} not found after ${a}`);
  return src.slice(i, j);
};

const NEW_ACTIONS = [
  "decideDrawingTemplateSandbox", "returnDrawingTemplateSandbox", "requestDrawingTemplatePreview", "cancelDrawingTemplatePreview",
  "getDrawingTemplatePreview", "getDrawingTemplatePreviewRow", "previewDrawingTemplateSave", "saveDrawingTemplateChange",
  "restoreDrawingTemplateVersion",
];

test("every new action starts with the Rushroom tier line, is no supplier action, is not heavy and lives in portal-api alone", () => {
  const supplier = src.match(/const SUPPLIER_ACTIONS = new Set\(\[([\s\S]*?)\]\);/)[1];
  const writes = src.match(/const SUPPLIER_WRITES = new Set\(\[([\s\S]*?)\]\);/)[1];
  const heavy = read("assets/api.js").match(/HEAVY_ROUTES[\s\S]*?\}\)?;/)[0];
  for (const a of NEW_ACTIONS) {
    assert.equal(block(a).split("\n")[1].trim(), 'if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);', `${a} does not start with the tier line`);
    assert.ok(!supplier.includes(`"${a}"`) && !writes.includes(`"${a}"`), `${a} is a supplier action`);
    assert.ok(!heavy.includes(a), `${a} is in HEAVY_ROUTES`);
    for (const f of ["supabase/functions/portal-ai/index.ts", "supabase/functions/portal-cellar/index.ts"]) {
      assert.ok(!read(f).includes(`"${a}"`), `${a} is also handled in ${f}`);
    }
  }
});

test("portal-api stays light and gained no table", () => {
  const imports = src.split("\n").filter((l) => /^import /.test(l) || /^\} from /.test(l)).join("\n");
  for (const heavy of ["jszip", "pdf-lib", "cellar-service"]) assert.ok(!imports.includes(heavy), `portal-api imports ${heavy}`);
  assert.doesNotMatch(read("supabase/migrations/0073_template_decide_and_save.sql").replace(/--.*$/gm, ""), /CREATE TABLE/i);
});

test("the exact words", () => {
  for (const text of [
    "The sandbox is not put forward", "A Base change is drawn by its preview", "Nothing to seed from", "No Base",
    "Drop the overrides of removed rules first", "Preview again", "is the current version`", "Rebase moves a drawing to a part type",
    "The worker drew without the type's rules; restart the worker", "The sandbox changed after the preview was asked",
    "Changed after the preview", "The preview is still running", "Preview first", "No change", "Rows not read",
    "the preview lost what it was asked on", "Not a template of Drawing Templates",
  ]) assert.ok(src.includes(text), `portal-api lacks: ${text}`);
  // The reasons Decide is refused with (§5.1), built in one place.
  const cross = between("async function crossRefusal(", "/** A sandbox as every phase 6 answer carries it");
  assert.match(cross, /return `"\$\{same\.name\}" is put forward`;/);
  assert.match(cross, /`A Base change is put forward: "\$\{base\.name\}"`/);
  assert.match(cross, /return `"\$\{other\.name\}" on \$\{pt\?\.name \?\? "a part type"\} is put forward`;/);
  const refusal = between("async function decideRefusal(", "/** The one-put-forward rules");
  assert.match(refusal, /if \(row\.state !== "sandbox"\) return null;/);
  assert.match(refusal, /if \(!standing\.baseCurrent\) return "No Base";/);
  assert.match(refusal, /return `Behind \$\{standing\.behind\.base\.to\.label\}`;/);
  assert.match(refusal, /return `Behind \$\{standing\.behind\.type\.to\.label\}`;/);
  // The words the cores own are read from them, not spelt a second time here.
  for (const text of ["The worker is from before previews", "Change the Base on Drawing Templates"]) assert.ok(!src.includes(text), `${text} is spelt in portal-api`);
  for (const name of ["PREVIEW_OLD_WORKER_ERROR", "BASE_CLOSED_REASON"]) assert.ok((src.match(new RegExp(name, "g")) || []).length >= 2, `${name} is not used`);
});

test("a sandbox is written in play and while put forward; a write that moves the working copy cancels the queued preview", () => {
  assert.match(src, /const SANDBOX_OPEN = \["sandbox", "put_forward"\];/);
  const ws = between("async function writeSandbox(", "/** The sandbox row by id");
  assert.match(ws, /states: string\[\] = SANDBOX_OPEN/);
  assert.match(ws, /\.in\("state", states\)/);
  assert.match(ws, /patch\.body_sha256 !== undefined && \(next\.body_sha256 \?\? null\) !== \(row\.body_sha256 \?\? null\)/);
  assert.match(ws, /await cancelQueuedPreviewItems\(tdb, row\.id\);/);
  for (const a of ["applyDrawingTemplateOps", "removeDrawingTemplateOp", "renameDrawingTemplateSandbox", "setDrawingTemplateTryParts",
    "discardDrawingTemplateChange", "requestDrawingTemplateCatch", "requestDrawingTemplateSandboxRender"]) {
    assert.match(block(a), /if \(!SANDBOX_OPEN\.includes\(row\.state\)\) return json\(\{ error: sandboxStateRefusal\(row\.state\) \}, 409\);/, `${a} does not admit a put-forward sandbox`);
  }
  // Bring up and Decide are from play only.
  for (const a of ["bringUpDrawingTemplateSandbox", "decideDrawingTemplateSandbox"]) {
    assert.match(block(a), /if \(row\.state !== "sandbox"\) return json\(\{ error: sandboxStateRefusal\(row\.state\) \}, 409\);/, a);
  }
  // A refusal says the state in plain words: the stored name (put_forward) never reaches the page.
  assert.ok(!/error: `[^`]*\$\{row\.state\}/.test(src), "a refusal interpolates the stored state name");
  assert.match(src, /const SANDBOX_STATE_WORDS: Record<string, string> = \{ sandbox: "in play", put_forward: "put forward", saved: "saved", discarded: "discarded" \};/);
  assert.match(src, /const sandboxStateRefusal = \(state: string\) => `The sandbox is \$\{SANDBOX_STATE_WORDS\[state\] \?\? "closed"\}`;/);
  for (const a of ["setDrawingTemplateTryParts", "requestDrawingTemplateCatch", "requestDrawingTemplateSandboxRender", "getDrawingTemplateSandboxCompare"]) {
    assert.match(block(a), /if \(row\.level === "base"\) return json\(\{ error: BASE_SANDBOX_REFUSAL \}, 409\);/, `${a} runs on a Base sandbox`);
  }
  const view = between("function sandboxView(", "/** The 409 every sandbox write");
  assert.match(view, /body: isBase \? \(row\.body && typeof row\.body === "object" \? row\.body : \{\}\) : normaliseRuleBody\(row\.body\),/, "a Base body is normalised");
  for (const k of ["level", "put_forward_at", "origin", "restore_version_id", "decide_refusal", "target"]) assert.match(view, new RegExp(`\\b${k}\\b`), `sandboxView lacks ${k}`);
});

test("Decide: refused with the reason, then ONE act in the database (both one-put-forward rules and the write), the whole preview queued up to 12 rows", () => {
  const b = block("decideDrawingTemplateSandbox");
  const check = b.indexOf("if (Number(body.rev) !== row.rev) return sandboxConflict(row);");
  const refuse = b.indexOf("if (refusal) return json({ error: refusal }, 409);");
  const write = b.indexOf('await db.rpc("drawing_template_decide", { p_org: organizationId, p_id: row.id, p_rev: row.rev });');
  assert.ok(check > 0 && refuse > check && write > refuse, "rev, then the refusal, then the write");
  assert.ok(!/tdb\("drawing_template_changes"\)\s*\.update\(\{ state: "put_forward"/.test(b), "the state is moved outside the function: two Decides could cross");
  assert.ok(!b.includes("put_forward_at: at"), "a stamp taken in the function is not commit order");
  assert.match(b, /if \(!\/TEMPLATE_DECIDE: crossed\|duplicate key\|unique\/i\.test\(msg\)\) return json\(\{ error: msg \|\| "Not put forward" \}, 400\);/);
  assert.match(b, /const why = await crossRefusal\(tdb, row, \(\(put \|\| \[\]\) as any\[\]\)\.filter\(\(c\) => c\.id !== row\.id\), pt\?\.name \?\? null\);/, "the refusal is worded from the rows that are put forward");
  assert.match(b, /if \(!next \|\| next\.state !== "put_forward"\) return sandboxConflict\(await loadSandbox\(tdb, row\.id\)\);/);
  assert.match(b, /if \(pv\.answer\.rows\.length <= PREVIEW_ASK_ABOVE\) \{/);
  assert.match(b, /return json\(\{ sandbox, preview: \{ sandbox, \.\.\.pv\.answer \} \}\);/);
  const back = block("returnDrawingTemplateSandbox");
  assert.match(back, /writeSandbox\(tdb, row, \{ state: "sandbox", put_forward_at: null \}, \["put_forward"\]\)/);
  assert.match(back, /await cancelQueuedPreviewItems\(tdb, row\.id\);/);
  assert.ok(!back.includes(".delete()"), "Back to sandbox keeps the record");
});

test("the preview: one item per row with its fingerprint; a row that cannot be drawn is stored Skipped; nothing is drawn twice", () => {
  const q = between("async function queuePreviewItems(", "/** A sandbox's queued preview items cancelled");
  assert.match(q, /purpose: "preview", change_id: change\.id, part_type_id: row\.part_type_id \?\? null, spec_version_id: change\.base_version_id,/);
  assert.match(q, /\.\.\.fp, key: row\.key, kind: row\.kind, issue: row\.issue \?\? null, cad_revision: row\.cad_revision \?\? null,/);
  assert.match(q, /on_label: scope\.onLabel\(row\), candidate_label: scope\.candidateLabel\(row\), sampled: !!only,/);
  assert.match(q, /if \(state === "fresh" \|\| state === "queued" \|\| state === "running"\) continue;/);
  assert.match(q, /inserts\.push\(\{ \.\.\.base, status: "skipped", error: row\.skip, finished_at: at \}\);/);
  assert.match(q, /if \(it\.status === "queued" && previewRowState\(it, fp\) !== "queued"\) stale\.push\(it\.id\);/, "queued items of another fingerprint are cancelled");
  const r = block("requestDrawingTemplatePreview");
  assert.match(r, /if \(row\.state !== "put_forward"\) return json\(\{ error: "The sandbox is not put forward" \}, 409\);/);
  assert.match(r, /\.update\(\{ preview_sample: only \}\)\.eq\("id", row\.id\)\.eq\("state", "put_forward"\);/);
  assert.ok(!r.includes("writeSandbox("), "a preview does not move the sandbox's rev");
  assert.match(block("cancelDrawingTemplatePreview"), /return json\(\{ cancelled: await cancelQueuedPreviewItems\(tdb, row\.id\) \}\);/);
  const cancel = between("async function cancelQueuedPreviewItems(", "/**\n * Why a sandbox may not be put forward");
  assert.match(cancel, /\.eq\("change_id", changeId\)\.eq\("purpose", "preview"\)\.eq\("status", "queued"\)/, "a row the worker has taken finishes");
  const view = between("function previewRowView(", "/** \"3 of 3 · 3 PASS\"");
  assert.match(view, /String\(item\?\.error \|\| "Failed"\)\.startsWith\("Unknown mode"\) \? PREVIEW_OLD_WORKER_ERROR/);
  const g = block("getDrawingTemplatePreview");
  assert.match(g, /read_only: true,/);
  assert.match(g, /\(it\.request\?\.body_sha256 \?\? null\) !== \(change\.body_sha256 \?\? null\)\) continue;/, "Proof reads the rows of the content that was saved");
});

test("the pump: a preview item is taken before the not-built line; the sandbox, the issue, the patch and the file are read again", () => {
  const pump = between("async function pumpOneTemplateItem(", "// ---------------------------------------------------------------------------\n// Drawing Templates phase 6");
  const pv = pump.indexOf('if (item.purpose === "preview") return await pumpPreviewItem(tdb, item, agent, at, failItem);');
  const notBuilt = pump.indexOf("is not built yet");
  assert.ok(pv > 0 && pv < notBuilt, "preview is handled before the purposes that are not built");
  assert.match(pump, /if \(item\.purpose !== "reference" && item\.purpose !== "try"\) \{ await failItem\(`Purpose \$\{item\.purpose\} is not built yet`\); return PUMP_CLOSED; \}/, "rebase stays unbuilt");
  const p = between("async function pumpPreviewItem(", "/**\n * Fan a drawing event out");
  assert.match(p, /if \(change\.state !== "put_forward"\) return await skipItem\(PREVIEW_STALE_REASON\);/);
  assert.match(p, /if \(row\.skip\) return await skipItem\(row\.skip\);/);
  assert.match(p, /mode: "preview", template_item_id: item\.id,\s*\n\s*component_id: item\.component_id,/);
  assert.match(p, /drawing_id: null, created_drawing: false,/, "a preview job names no drawing");
  assert.ok(!/spec_patch_id:/.test(p.slice(p.indexOf('tdb("drawing_render_jobs").insert('), p.indexOf("}).select(\"*\").maybeSingle();"))), "the patch is never on a preview job: a failed preview must not fail the drawing's patch");
  assert.match(p, /request: \{ \.\.\.asked, want \}/, "what the worker must echo is written on the item");
  assert.match(p, /before: before \? \{ spec: before\.spec_body_sha256, type: before\.type_body_sha256, patch: patch_sha256, cover: beforeCover \} : null,/);
  assert.match(p, /candidate: \{ spec: candidate\.spec_body_sha256, type: candidate\.type_body_sha256, patch: patch_sha256, cover: effectiveCover\(candidateSpec\?\.style, isBase \? rowTypeBody : change\.body\) \},/,
    "each side's 3D cover is written on the item: the sheet PNGs and the dimension list do not show it");
  assert.match(p, /beforeCover = effectiveCover\(sides\.spec\?\.style, sides\.type\);/);
  assert.match(p, /const candidateSpec = isBase \? change\.body : baseOn\.body;\s*\n\s*const candidate = await previewSide\(candidateSpec, isBase \? rowTypeBody : change\.body,/, "a type change is drawn on its Base; a Base change with the row's type");
  // ... the type as the fan-out will write it: without its overrides of the Base rules the change removes.
  assert.match(p, /const rowTypeBody = !isBase \|\| rowType\?\.body == null \? null : withoutRules\(rowType\.body,\s*\n\s*\(overridesOfRemovedBaseRules\(scope\.baseCurrent\?\.body \?\? \{\}, change\.body,/);
  assert.match(p, /if \(own !== change\.body_sha256\) \{ await failItem\("the sandbox's rules do not hash to their fingerprint"\); return PUMP_CLOSED; \}/);
  assert.match(p, /\{ \.\.\.PREVIEW_TITLE, title: comp\?\.name \|\| "Part",/);
  for (const k of ["step_url", "step_file_name", "cad_sha256", "spec_patch", "patch_sha256", "before", "candidate", "spec_body", "spec_body_sha256", "type_body", "type_body_sha256", "title_block"]) {
    assert.match(p.slice(p.lastIndexOf("return {")), new RegExp(`\\b${k}\\b`), `the poll answer lacks ${k}`);
  }
  const sideFn = between("async function previewSide(", "/** The pump's half for a `preview` item");
  assert.match(sideFn, /const spec_body = canonicalJson\(specBody\);/, "bodies travel as canonical JSON strings");
});

test("the four mode helpers name preview", () => {
  assert.match(src, /\(job\.mode === "sandbox" \|\| job\.mode === "preview" \|\| job\.mode === "features" \|\| job\.mode === "catch"\) && job\.template_item_id/);
  assert.match(block("drawingRenderUploadUrl"), /job\.mode !== "sandbox" && job\.mode !== "preview" && !job\.drawing_id/);
  assert.match(block("cancelDrawingRenderJob"), /if \(job\.mode === "preview"\) return json\(\{ error: "Cancel the preview on Drawing Templates" \}, 409\);/);
  const exp = between("async function expireDrawingRenderJobs(", "/** The job as the panel and the worker read it");
  assert.match(exp, /mode "preview"/);
  assert.match(exp, /if \(job\.template_item_id\) \{/, "a timed-out preview job fails its item");
});

test("finish: the preview branch sits above the issue fallthrough; a failed verify is a result; a check error fails job and item", () => {
  const fin = block("finishDrawingRender");
  const pv = fin.indexOf('if (job.mode === "preview") {');
  const fall = fin.indexOf('const mode = job.mode === "iterate" ? "iterate" : "issue";');
  assert.ok(pv > 0 && fall > pv, "a preview job would be registered as an issue");
  assert.equal((fin.match(/const mode = job\.mode === "iterate"/g) || []).length, 1);
  const b = fin.slice(pv, fall);
  assert.match(b, /const sheets: any = normalisePreviewArtifacts\(renderArtifactPrefix\(job\), res\.artifacts\);/);
  assert.match(b, /const check: any = previewFinishCheck\(\{/);
  assert.match(b, /if \(check\.error\) return await fail\(check\.error\);/);
  assert.match(b, /readJobDimensions\(\{ artifacts: \{ dimensions: sheets\.before\.dimensions \} \}\)/, "both lists are read from storage");
  assert.match(b, /const summary: any = previewSummary\(\{/);
  assert.match(b, /\.update\(\{ status: "done", finished_at: at, error: null, summary \}\)/, "the item is done whatever the verdict");
  assert.ok(!b.includes("drawset verification failed"), "a failed verify fails a preview");
  for (const t of ["insertDrawingRevision", 'tdb("drawings")', 'tdb("drawing_revisions")', "writeBomHistory", "docUploadUrl"]) assert.ok(!b.includes(t), `the preview branch touches ${t}`);
  assert.ok(fin.indexOf('if (job.mode === "preview") {') < fin.indexOf('return await fail("drawset verification failed");'));
  // An issue on a type version must come back with the type's fingerprint.
  assert.match(fin, /if \(baseOfType && hex64\(result\.type_body_sha256\) !== String\(version\.body_sha256 \?\? ""\)\.toLowerCase\(\)\) \{/);
});

test("a real render composes too: the Base body, the type's rules beside it, the line in the title block", () => {
  const poll = block("pollDrawingRenderJob");
  assert.match(poll, /const baseOfType = await typeVersionBase\(tdb, version\);/);
  assert.match(poll, /template_line = templateLine\(\{/);
  assert.match(poll, /title_block: titleBlock\(\{ drawing, job, component, revision: rev, file: stepFile, at, template: template_line \}\),/);
  assert.match(poll, /\.\.\.\(type_body !== null \? \{ type_body, type_body_sha256 \} : \{\}\),/, "a drawing on the Base gets the answer it always got");
  const tvb = between("async function typeVersionBase(", "/** The rule sets Drawing Templates owns");
  assert.match(tvb, /if \(error \|\| !data\?\.base_version_id\) return null;/, "a database from before 0073 reads as no type version");
  assert.ok(!tvb.includes("TEMPLATE_VERSION_FIELDS"));
  assert.match(block("requestDrawingRender"), /if \(mode === "issue" && specRow\.level === "type"\) return json\(\{ error: "Rebase moves a drawing to a part type" \}, 400\);/);
});

test("Save: checks over facts, then ONE database function; no version row is inserted from here", () => {
  const b = block("saveDrawingTemplateChange");
  const facts = b.indexOf("const f = await saveFacts(tdb, row);");
  const checks = b.indexOf("const check: any = f.checksWith(body.rev, String(body.confirm ?? \"\").trim());");
  const rpc = b.indexOf('await db.rpc("drawing_template_save", { p_org: organizationId, p });');
  const audit = b.indexOf('action: "drawing_template_saved"');
  assert.ok(facts > 0 && checks > facts && rpc > checks && audit > rpc, "facts, checks, the one write, the audit row");
  assert.equal((b.match(/db\.rpc\(/g) || []).length, 1);
  assert.ok(!/tdb\("drawing_spec_versions"\)\s*\.insert\(/.test(b) && !/\.insert\(/.test(b.slice(0, rpc)), "Save writes a version outside the function");
  assert.ok(!/tdb\("drawing_render_specs"\)\s*\.(update|insert|upsert)\(/.test(b), "Save moves a pointer outside the function");
  assert.match(b, /if \(check\.no_change\) return json\(\{ no_change: true \}\);/);
  assert.match(b, /if \(check\.conflict\) return sandboxConflict\(row\);/);
  assert.match(b, /if \(left\.length\) return json\(\{ error: "Drop the overrides of removed rules first", dropped_overrides: left \}, 409\);/);
  assert.match(b, /if \(\/TEMPLATE_SAVE: sandbox moved\/\.test\(msg\)\) return sandboxConflict\(await loadSandbox\(tdb, row\.id\)\);/);
  assert.match(b, /if \(\/TEMPLATE_SAVE: pointer moved\|duplicate key\|unique\/i\.test\(msg\)\) \{\s*\n\s*return json\(\{ error: "Preview again",/);
  // The other raises each have their own true answer; a taken name is never "has a newer version".
  assert.match(b, /if \(\/TEMPLATE_SAVE: name taken\/\.test\(msg\)\) return json\(\{ error: "Not saved", reason: "That template name was taken meanwhile; save again" \}, 409\);/);
  assert.match(b, /if \(\/TEMPLATE_SAVE: base moved\/\.test\(msg\)\) return json\(\{ error: "Preview again", reason: "The Base has a newer version" \}, 409\);/);
  assert.match(b, /if \(\/TEMPLATE_SAVE: types moved\/\.test\(msg\)\) return json\(\{ error: "Preview again", reason: "A part type has a newer version" \}, 409\);/);
  assert.match(b, /if \(\/TEMPLATE_SAVE: crossed\/\.test\(msg\)\) \{/);
  assert.match(b, /expect_base: f\.isBase \? null : row\.base_version_id \}, versions \};/, "a type Save names the Base it was previewed on");
  // The drop list acted on is the server's own; the page's is an acknowledgement, and anything else in it is refused.
  assert.match(b, /if \(asked\.some\(\(d: any\) => !isOverride\(d\)\)\) return json\(\{ error: "Only an override of a removed rule can be dropped" \}, 400\);/);
  assert.match(b, /const drop = f\.isBase \? \(f\.overrides as any\[\]\)\.map\(\(o\) => \(\{ part_type_id: o\.part_type_id, rule_id: o\.rule_id \}\)\) : \[\];/);
  assert.ok(b.indexOf("const drop = f.isBase") < b.indexOf("fanOut = fanOutPlan("), "the fan-out takes the validated list");
  // A type's rule set is born under a name nothing else bears.
  assert.match(b, /const setName = f\.scope\.sets\.types\.get\(pt\.id\)\?\.spec\?\.name \?\? partTypeKey\(pt\.key, await takenSpecNames\(tdb\)\);/);
  assert.match(b, /expect_current: f\.baseNow\.id,/);
  assert.match(b, /expect_current: f\.typeNow\?\.id \?\? null, title: pt\.name, part_type_id: pt\.id,/, "a type's first version creates its catalogue row");
  assert.match(b, /fanOut = fanOutPlan\(\{ baseFrom: f\.baseNow\.version, baseTo: versions\[0\]\.version, types: f\.typeSets, drop \}\);/);
  assert.match(b, /base_version_id: mainId, coverage: null,/, "a fanned-out type version pins the new Base");
  assert.match(b, /saved_by_label: actorLabel\(session\)/);
  for (const t of ['tdb("drawings")', 'tdb("drawing_spec_patches")', "requestDrawingRender"]) assert.ok(!b.includes(t), `Save touches ${t}: after Save no drawing has moved`);
  const sf = between("async function saveFacts(", "/** One side of a preview as the worker draws it");
  assert.match(sf, /if \(!ops\.length\) rebuilt = row\.start_body;/, "a Restore is saved as stored");
  assert.match(sf, /const r: any = applyBaseOps\(row\.start_body, ops\);/);
  assert.match(sf, /const r: any = applyRuleOps\(row\.start_body, ops\);/);
  assert.match(sf, /started: \{ type: isBase \? null : row\.started_from_version_id \?\? null, base: row\.base_version_id \?\? null \},/);
  const pre = block("previewDrawingTemplateSave");
  for (const k of ["title", "word", "rule_set", "changes", "previewed", "previewed_warn", "verify", "verify_warn", "drafts", "released", "request", "restored", "refusal", "confirm", "fan_out", "dropped_overrides"]) {
    assert.match(pre, new RegExp(`\\b${k}\\b`), `the Save facts lack ${k}`);
  }
  assert.ok(!pre.includes("db.rpc(") && !/\.(insert|update|upsert|delete)\(/.test(pre), "the facts read only");
});

test("Restore: a sandbox holding the version's content as stored, from the rule set's current version on the current Base", () => {
  const b = block("restoreDrawingTemplateVersion");
  assert.match(b, /if \(cat\.current_version_id === version\.id\) return json\(\{ error: `v\$\{version\.version\} is the current version` \}, 409\);/);
  assert.match(b, /start_body: content, operations: \[\], body: content, body_sha256: await canonicalSha\(content\),/);
  assert.match(b, /origin: "restore", restore_version_id: version\.id, state: "sandbox", rev: 1,/);
  assert.match(b, /started_from_version_id: cat\.current_version_id \?\? null, base_version_id: baseNow\.version\.id,/);
  assert.match(b, /`Restore v\$\{version\.version\}`/);
  assert.ok(!b.includes('tdb("drawing_spec_versions")'), "Restore writes no version: it goes through Decide");
});

test("One way in: registration makes no Base version once one exists; Promote answers before any write", () => {
  const reg = block("registerDrawingSpecs");
  assert.match(reg, /if \(baseRegistration\(\{ level, hasVersions: !!baseTop \}\) === "closed"\) \{/);
  // The closed Base's row is the portal's: spared by the delete whether or not the worker named it, and made again when it is gone.
  assert.match(reg, /const baseGuard = registrationBaseGuard\(\{ baseName, baseHasVersions: !!baseTop, baseRowExists: !!baseCat \}\);/);
  assert.match(reg, /for \(const spared of baseGuard\.spare\) dq = dq\.neq\("name", spared\);/);
  assert.match(reg, /\.update\(touch\)\.eq\("name", n\.name\)\.select\("name"\);/, "the touch says whether the row was there");
  assert.match(reg, /if \(!\(\(touched \|\| \[\]\) as any\[\]\)\.length\) \{\s*\n\s*const rErr = await restoreBaseRow\(row\);/);
  assert.match(reg, /if \(baseGuard\.recreate && !baseRowThere\) \{\s*\n\s*const rErr = await restoreBaseRow\(null\);/);
  assert.match(reg, /level: "base", template: true, portal_owned: false, current_version_id: baseTop\.id,/, "the pointer is the stored highest version, never the Mac's body");
  assert.match(reg, /if \(owned\.has\(n\.name\)\) \{ refused\.push\(\{ name: n\.name, reason: SPEC_NAME_TAKEN_REASON \}\); continue; \}/, "a Mac file named like a type's rule set is told so");
  assert.match(reg, /refused\.push\(\{ name: n\.name, reason: BASE_CLOSED_REASON \}\);/);
  const closed = reg.slice(reg.indexOf('=== "closed") {'), reg.indexOf("if (specBody) {\n        const kind"));
  assert.ok(!closed.includes("current_version_id") && !closed.includes('tdb("drawing_spec_versions").insert'), "the closed Base gets a version or a pointer");
  assert.ok(!reg.includes('tdb("drawing_spec_versions").insert({\n            name: baseName'), "a Base version from the registration");
  assert.match(closed, /sent\[n\.name\] = await canonicalSha\(specBody\);/, "the worker still learns its file is not the current version");
  assert.match(closed, /continue;/);
  assert.match(reg, /keep\.push\(n\.name\);/);
  assert.match(reg, /if \(keep\.length\) dq = dq\.not\("name", "in", `\(\$\{keep\.map\(/, "the closed Base is kept by the delete");
  assert.match(reg, /sent, refused, templates: await templateList\(tdb\),/);
  // Two versions may hold one content since 0073: no lookup by content expects one row.
  assert.ok(!/\.eq\("body_sha256", [^)]*\)\s*\.maybeSingle\(\)/.test(src), "a lookup by body_sha256 still uses maybeSingle");
  const pro = block("promoteDrawingSpecOps");
  // The Base and a part type's rule set are closed by the one gate the Send and getDrawingSpec read
  // (templateScopeGate, ASK_THREAD §4.1 rule 6): its versions are made by Save, pinned to a Base.
  const gateAt = pro.indexOf('const gate = templateScopeGate({ version: { name: version.name, kind: version.kind, base_version_id: promoPin?.base_version_id ?? null }, catalogue: promoCat ?? null });');
  assert.ok(gateAt > 0, "Promote does not ask the gate");
  const refuse = pro.indexOf('if (!gate.open) return json({ error: gate.reason, page: "drawing_templates" }, gate.code === "per_part" ? 400 : 409);');
  assert.ok(refuse > gateAt, "Promote on the Base or a type's rule set is not refused");
  assert.ok(!/BASE_CLOSED_REASON|TYPE_CLOSED_REASON/.test(pro), "no second copy of the gate in Promote");
  for (const w of ['tdb("drawing_spec_versions").insert(', 'tdb("drawing_render_specs").update(', 'tdb("drawing_spec_patches").insert(']) {
    assert.ok(pro.indexOf(w) > refuse, `Promote writes (${w}) before it refuses`);
  }
});

test("TEMPLATE_VERSION_FIELDS is used only by the Drawing Templates code; SPEC_VERSION_FIELDS is as it was", () => {
  assert.match(src, /const SPEC_VERSION_FIELDS = "id, name, version, kind, body, body_sha256, registered_by, created_at, origin, author_user_id, parent_version_id, promoted_from_drawing_id, note";/);
  const lsv = between("async function loadSpecVersion(", "/** result.artifacts as the worker reported it");
  assert.match(lsv, /\.select\(SPEC_VERSION_FIELDS\)/);
  const first = src.indexOf("const TEMPLATE_VERSION_FIELDS =");
  const uses = [...src.matchAll(/TEMPLATE_VERSION_FIELDS/g)].map((m) => m.index).filter((i) => i !== first + "const ".length);
  assert.ok(uses.length >= 2);
  const fnAt = (i) => { const head = src.lastIndexOf("\nasync function ", i); return src.slice(head + 1, src.indexOf("(", head)); };
  assert.deepEqual([...new Set(uses.map(fnAt))].sort(), ["async function loadRuleSets", "async function loadTemplateVersion"]);
  assert.match(src, /\+ "level, restore_version_id, put_forward_at, saved_version_id, preview_sample, seed_label";/);
});

test("the pages: a type's version, rules and history; the Base's sandboxes and types; compare in words per rule", () => {
  const g = block("getDrawingTemplate");
  assert.match(g, /origin: versionOriginWords\(v, \{ versionNumbers, change: v\.change_id \? changeOf\.get\(v\.change_id\) \?\? null : null \}\),/);
  assert.match(g, /proof: cov \? coverageWords\(cov\) : null, proof_warn: !!cov && Number\(cov\.previewed\) < Number\(cov\.rows\),/);
  assert.match(g, /current: v\.id === top,/);
  assert.match(g, /const described: any = describeRuleBody\(typeCurrent\.body, pinnedBase\?\.body \?\? \{\}\);/);
  assert.match(g, /return json\(\{ level: "base", base: base\.row, part_type, lines, history, parts, drawings, sandboxes, types \}\);/);
  const l = block("listDrawingTemplates");
  assert.match(l, /pt\.behind = !!tv && !!sets\.base\?\.version && tv\.base_version_id !== sets\.base\.version\.id;/);
  assert.match(block("compareDrawingTemplateVersions"), /lines: compareTemplateVersions\(from\.body, to\.body\),/);
  assert.match(block("renamePartType"), /await tdb\("drawing_render_specs"\)\.update\(\{ title: name \}\)\.eq\("part_type_id", id\);/);
  const d = block("discardDrawingTemplateChange");
  assert.match(d, /const renders = await removeSandboxRenders\(tdb, row\.id\);/);
  assert.ok(!d.includes(".delete()"), "Discard keeps the row as a record");
  assert.match(block("getDrawingTemplateSandbox"), /const counts = \{ renders: await countSandboxRenders\(tdb, row\.id\) \};/);
});

// ---- the guards run in tests/drawing-templates-phase6-guards.test.mjs, pinned here as wiring ----
test("the preview's scope is read in pages or by id lists: no select that 1000 rows could cut short", () => {
  const scope = between("async function loadPreviewScope(", "\n}\n");
  // Every table read goes through allRows (paged, ordered) or rowsIn (ids in chunks, each chunk paged).
  const reads = [...scope.matchAll(/tdb\("([a-z_]+)"\)/g)].map((m) => [m[1], scope.slice(Math.max(0, m.index - 80), m.index)]);
  assert.ok(reads.length >= 12, `reads found: ${reads.length}`);
  for (const [table, before] of reads) assert.match(before, /(allRows|rowsIn)\(\(\) => (\(isBase\s*\?\s*)?$|\n\s*: $/, `${table} is read without paging`);
  assert.ok(!/const scoped = /.test(scope), "the bare query for a Base change is gone");
  assert.ok(!/await tdb\(/.test(scope), "a read is awaited directly");
  const pager = between("async function allRows(", "\n}\n");
  assert.match(pager, /for \(const col of orderBy\) q = q\.order\(col\);/, "a fixed order, so the pages do not overlap");
  assert.match(pager, /await q\.range\(from, from \+ SELECT_PAGE - 1\);/);
  assert.match(pager, /if \(error\) throw new Error\(error\.message\);/, "an error is not dropped");
  assert.match(src, /const SELECT_PAGE = 1000;/);
  assert.match(between("async function loadPreviewItems(", "\n}\n"), /await allRows\(\(\) => tdb\("drawing_template_items"\)/);
});

test("Save is not held on a preview that cannot be made: Preview first is judged on the rows that can be drawn", () => {
  const pa = between("async function previewAnswer(", "\n}\n");
  assert.match(pa, /const drawable = scope\.rows\.filter\(\(r: any\) => !r\.skip\)\.length;/, "by the row's own reason, not by the skipped count (a row the pump skipped can be drawn)");
  assert.match(pa, /: drawable > 0 && counts\.previewed === 0 \? "Preview first" : null;/);
  assert.match(between("async function saveFacts(", "\n}\n"), /counts, running: counts\.running, rowsTotal: pv\.drawable,/);
});

test("a torn finish is closed: the orphan sweep runs in the pump and on the preview's read", () => {
  assert.match(between("async function pumpTemplateItem(", "\n}\n"), /await closeOrphanTemplateItems\(tdb\);/);
  const get = block("getDrawingTemplatePreview");
  assert.ok(get.indexOf("await closeOrphanTemplateItems(tdb);") > get.indexOf("await expireDrawingRenderJobs(tdb, session);"), "after the timeouts, before the answer");
  const sweep = between("async function closeOrphanTemplateItems(", "\n}\n");
  assert.match(sweep, /\.eq\("status", "running"\)\.not\("job_id", "is", null\)/);
  assert.match(sweep, /const patch = orphanItemPatch\(it, jobById\.get\(it\.job_id\) \?\? null, now\);/);
  assert.match(sweep, /\.update\(patch\)\.eq\("id", it\.id\)\.eq\("status", "running"\)/, "guarded on the row still running");
  const fin = block("finishDrawingRender");
  assert.match(fin, /const \{ error: iErr \} = await closeItem\(\);\s*\n\s*if \(iErr\) await closeItem\(\);/, "the item's own write is read and tried again");
});

test("Discard leaves no file: running jobs are failed first, a discarded sandbox gets no upload and a finish sweeps", () => {
  const d = block("discardDrawingTemplateChange");
  const fail = d.indexOf("renderFailPatch(j.steps, SANDBOX_DISCARDED_REASON, discardedAt)");
  assert.ok(fail > 0 && fail < d.indexOf("await removeSandboxRenders(tdb, row.id);"), "the jobs are failed before the files are removed");
  assert.match(d, /\.eq\("change_id", row\.id\)\.in\("status", \["queued", "running"\]\);/, "the row at the worker is cancelled too");
  assert.match(block("drawingRenderUploadUrl"), /if \(await templateJobDiscarded\(tdb, job\)\) return json\(\{ error: SANDBOX_DISCARDED_REASON \}, 409\);/);
  const fin = block("finishDrawingRender");
  assert.match(fin, /if \(job\.status !== "running"\) \{\s*\n\s*if \(discarded\) \{ try \{ await removeRenderArtifacts\(\{ \.\.\.job, result: null \}\); \}/);
  assert.match(fin, /if \(discarded\) \{\s*\n\s*await tdb\("drawing_render_jobs"\)\.update\(renderFailPatch\(job\.steps, SANDBOX_DISCARDED_REASON, at\)\)/);
  assert.match(fin, /\.update\(\{ status: "cancelled", finished_at: at \}\)\.eq\("id", job\.template_item_id\)/, "never done under a discarded sandbox");
});

test("the sample is what was last asked; a version's Proof reads its stored coverage", () => {
  const req = block("requestDrawingTemplatePreview");
  assert.match(req, /\} else if \(body\.rest !== true && row\.preview_sample != null\) \{/);
  assert.match(req, /\.update\(\{ preview_sample: null \}\)\.eq\("id", row\.id\)\.eq\("state", "put_forward"\);/);
  const get = block("getDrawingTemplatePreview");
  assert.match(get, /const line = proofSummaryLine\(cov\) \?\? previewSummaryLine\(counts\);/);
  assert.match(get, /groups: proofGroups, rows, stale: false,/);
  assert.match(get, /if \(g\) cov = \{ rows: g\.rows, previewed: g\.previewed, pass: counts\.pass, fail: g\.fail, failure: 0 \};/, "a type version a Base Save made reads its group");
});

test("a new part type's key avoids every name the catalogue or a stored version bears", () => {
  assert.match(block("createPartType"), /partTypeKey\(name, new Set<string>\(\[\.\.\.rows\.map\(\(t\) => String\(t\.key\)\), \.\.\.await takenSpecNames\(tdb\)\]\)\);/);
  const taken = between("async function takenSpecNames(", "\n}\n");
  assert.match(taken, /tdb\("drawing_render_specs"\)\.select\("name"\)/);
  assert.match(taken, /tdb\("drawing_spec_versions"\)\.select\("id, name"\)/, "a name whose catalogue row is gone but whose versions remain");
  assert.match(taken, /new Set<string>\(\[BASE_SPEC_NAME,/);
});
