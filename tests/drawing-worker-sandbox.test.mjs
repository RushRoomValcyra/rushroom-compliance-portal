// Drawing Templates phase 1 — the worker's sandbox mode (docs/DRAWING_TEMPLATES.md §4,
// the phase-1 contract §4.5). Static guards over tools/drawing-worker/worker.py; the
// behaviour (exit 3 still uploads, unknown mode and patch refused before download) is
// exercised by tools/drawing-worker/test_worker_sandbox.py. No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const w = read("tools/drawing-worker/worker.py");

// the body of a nested def inside run_job: from its line to the next def at the same indent
function inner(name) {
  const start = w.indexOf(`    def ${name}(`);
  assert.ok(start >= 0, `def ${name}`);
  const rest = w.slice(start + 1);
  const end = rest.search(/\n    def |\n    bodies = /);
  return rest.slice(0, end < 0 ? undefined : end);
}

test("worker accepts mode sandbox and refuses an unknown mode at claim, before download", () => {
  assert.match(w, /MODES = \("issue", "iterate", "sandbox"\)/);
  assert.match(w, /return "Unknown mode %s" % mode/);
  assert.match(w, /return "Sandbox takes no patch"/);
  const drive = w.slice(w.indexOf("# ---- drive"));
  // Step 3: issue and iterate run STAMPED_STEPS (stamp between verify and upload); sandbox keeps STEPS.
  assert.ok(drive.indexOf("claim_refusal(job, mode)") < drive.indexOf("for key in (STAMPED_STEPS if mode in STAMP_MODES else STEPS)"), "the refusal comes before the first step");
});

test("sandbox never calls docUploadUrl and uploads its PDF as sandbox.pdf", () => {
  assert.match(w, /SANDBOX_PDF = "sandbox\.pdf"/);
  const up = inner("step_upload");
  assert.match(up, /file_name = SANDBOX_PDF if mode == "sandbox"/);
  const calls = up.match(/portal\.call\("docUploadUrl"/g) || [];
  assert.equal(calls.length, 1, "one docUploadUrl call");
  const guard = up.slice(0, up.indexOf('portal.call("docUploadUrl"'));
  assert.match(guard, /if mode == "issue":\s*\n(?:\s*#.*\n)*\s*r = $/, "docUploadUrl only under mode issue");
  // Step 3: an iterate's candidate is its DRAFT-stamped copy when stamped; a sandbox has none, so its own PDF.
  assert.match(up, /if mode in \("iterate", "sandbox"\):\s*\n(?:\s*#.*\n)*\s*st\["storage_path"\] = art\.get\("pdf_draft"\) or art\["pdf"\]/, "storage_path is the artefact PDF");
});

test("a failed verdict is a result in sandbox: verify reported failed, the job goes on, verify_ok false", () => {
  assert.match(inner("verdict_failed"), /if mode != "sandbox":\s*\n\s*raise StepFailed\(reason\)/);
  assert.match(w, /if key == "verify" and st\.get\("verify_fail"\):\s*\n(?:\s*#.*\n)*\s*report\(key, "failed", detail, data\)/);
  assert.match(w, /"verify_ok": not st\.get\("verify_fail"\)/);
});

test("the worker never reports register and runs drawset with no new flag", () => {
  assert.match(w, /STEPS = \("download", "render", "verify", "upload"\)/);
  assert.doesNotMatch(w, /report\("register"/);
  assert.doesNotMatch(w, /--no-regression/);
  assert.match(w, /cmd = \[cfg\["python"\], "drawset\.py", temp_path, "--out", out_dir, "--png", png_dir\]/);
});

test("build_temp_spec still requires drawing_number and issue", () => {
  assert.match(w, /raise StepFailed\("title_block lacks drawing_number or issue"\)/);
});

// The behaviour itself: tools/drawing-worker/test_worker_sandbox.py, run here so
// `node --test tests/` fails when it does. Skipped when python3 is not on PATH.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
test("test_worker_sandbox.py passes", (t) => {
  const py = spawnSync("python3", ["--version"], { encoding: "utf8" });
  if (py.error) { t.skip("python3 not found"); return; }
  const script = fileURLToPath(new URL("../tools/drawing-worker/test_worker_sandbox.py", import.meta.url));
  const r = spawnSync("python3", [script], { encoding: "utf8", timeout: 120000, cwd: fileURLToPath(new URL("../tools/drawing-worker/", import.meta.url)) });
  assert.equal(r.status, 0, `test_worker_sandbox.py exited ${r.status}\n${r.stdout}\n${r.stderr}`);
});

// Phase 2: the features and catch modes (tools/drawing-worker/test_worker_catch.py).
test("test_worker_catch.py passes", (t) => {
  const py = spawnSync("python3", ["--version"], { encoding: "utf8" });
  if (py.error) { t.skip("python3 not found"); return; }
  const script = fileURLToPath(new URL("../tools/drawing-worker/test_worker_catch.py", import.meta.url));
  const r = spawnSync("python3", [script], { encoding: "utf8", timeout: 180000, cwd: fileURLToPath(new URL("../tools/drawing-worker/", import.meta.url)) });
  assert.equal(r.status, 0, `test_worker_catch.py exited ${r.status}\n${r.stdout}\n${r.stderr}`);
});

// Phase 5: a sandbox's own render. The static guards, then the real engine (tools/drawing-worker/test_worker_type.py).
test("a type body reaches drawset as --type from the job's temp folder; the pinned command line is not edited", () => {
  const render = inner("step_render");
  const cmdAt = render.indexOf('cmd = [cfg["python"], "drawset.py", temp_path, "--out", out_dir, "--png", png_dir]');
  assert.ok(cmdAt > 0);
  assert.equal(render.slice(cmdAt).split("\n")[1].trim(), 'if type_path: cmd += ["--type", type_path]', "--type is added on the next line");
  assert.match(render, /type_path = os\.path\.join\(tmp, TYPE_BODY_FILE\)/);
  assert.match(w, /TYPE_BODY_FILE = "type\.json"/);
  assert.match(render, /if type_sha != str\(job\.get\("type_body_sha256"\) or ""\)\.strip\(\)\.lower\(\):\s*\n\s*raise StepFailed\("type body differs from its fingerprint"\)/);
  assert.match(render, /with open\(type_path, "wb"\) as f:\s*\n\s*f\.write\(type_body\.encode\("utf-8"\)\)/, "written in binary, as received");
  assert.match(render, /specs_real = os\.path\.realpath\(specs_dir\(cfg\)\)/);
  assert.match(render, /raise StepFailed\("a type body is never written under specs\/"\)/);
  assert.ok(render.indexOf("type body differs from its fingerprint") < cmdAt, "the fingerprint is checked before drawset runs");
  assert.doesNotMatch(render, /dump_yaml\(parsed_type|json\.dump\(parsed_type|json\.dumps\(parsed_type/, "the type body is never re-serialised");
  assert.doesNotMatch(w, /--plan-out/);
});

test("a type body is refused at claim on a job that does not draw, or without its fingerprint", () => {
  const refusal = w.slice(w.indexOf("def claim_refusal("), w.indexOf("def part_label("));
  // phase 6 (decision 8): a preview, and an issue or iteration of a drawing on a type version, carry one too
  assert.match(w, /TYPED_MODES = \("sandbox", "preview", "issue", "iterate"\)/);
  assert.match(refusal, /if mode not in TYPED_MODES:\s*\n\s*return "%s takes no type body" % mode\.capitalize\(\)/);
  assert.match(refusal, /return "Type body without its fingerprint"/);
  assert.match(refusal, /not isinstance\(job\.get\("type_body"\), str\)/);
});

test("exit 4 is a result in mode sandbox only; the engine's echo of the type fingerprint is checked", () => {
  const render = inner("step_render");
  // Only a sandbox's OWN render (a type body was sent) ends as a result; a reference render fails with the reason.
  assert.match(render, /if proc\.returncode == 4 and mode == "sandbox" and reason and st\.get\("type_body_sha256"\):/);
  assert.match(render, /if reason:\s*\n\s*raise StepFailed\(reason\)/, "any other mode fails with the reason in words");
  assert.match(inner("step_verify"), /raise StepFailed\("the engine drew another type body"\)/);
  const named = w.slice(w.indexOf("    def finish_named_failure("), w.indexOf("# ---- drive"));
  assert.match(named, /portal\.call\("finishDrawingRender", job_id=job_id, source_sha256=st\.get\("want_sha"\), result=result\)/);
  assert.doesNotMatch(named, /upload_artifact|docUploadUrl|drawingRenderUploadUrl|storage_path/);
  assert.match(named, /"verify_ok": False, "artifacts": None,/);
  const drive = w.slice(w.indexOf("# ---- drive"));
  assert.match(drive, /if key == "render" and st\.get\("named_failure"\):\s*\n(?:\s*#.*\n)*\s*report\(key, "failed", detail, data\)\s*\n\s*report\("verify", "skipped", "nothing was drawn"\)\s*\n\s*report\("upload", "skipped", "nothing was drawn"\)/);
  assert.match(drive, /for k in RULE_SUMMARY_KEYS:/);
  // Step 7: text_overlaps and its count travel on every render (DRAWING_CONTROLS §5 step 7).
  for (const k of ["rules", "base_default", "rule_findings", "overlaps", "lost_partners", "not_drawn_yet", "edges", "layout", "bands_moved", "rule_rows", "shall_be", "misprints", "text_overlaps", "text_overlaps_n"]) {
    assert.match(w.slice(w.indexOf("RULE_SUMMARY_KEYS = ("), w.indexOf("PART_NUMBER = ")), new RegExp(`"${k}"`), `the finish result lacks ${k}`);
  }
});

test("test_worker_type.py passes (the real engine; skipped inside when the venv, drawset or a STEP is missing)", (t) => {
  const py = spawnSync("python3", ["--version"], { encoding: "utf8" });
  if (py.error) { t.skip("python3 not found"); return; }
  const script = fileURLToPath(new URL("../tools/drawing-worker/test_worker_type.py", import.meta.url));
  const r = spawnSync("python3", [script], { encoding: "utf8", timeout: 300000, cwd: fileURLToPath(new URL("../tools/drawing-worker/", import.meta.url)) });
  assert.equal(r.status, 0, `test_worker_type.py exited ${r.status}\n${r.stdout}\n${r.stderr}`);
});
