// Drawing Templates phase 6 — the worker's preview mode, the title block line and one way in
// (docs/DRAWING_TEMPLATES.md §5.3, §5.5, decisions 8 and 11; the phase-6 contract §4).
// Static guards over tools/drawing-worker/worker.py; the behaviour is exercised by
// tools/drawing-worker/test_worker_preview.py (a fake engine) and test_worker_preview_real.py
// (the real engine and the real pixel compare), both run from here. No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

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
// a module-level def: from its line to the next line that starts a def, a class or a banner
function top(name) {
  const start = w.indexOf(`\ndef ${name}(`);
  assert.ok(start >= 0, `def ${name}`);
  const rest = w.slice(start + 1);
  const end = rest.search(/\n(?:def |class |# -{10,})/);
  return rest.slice(0, end < 0 ? undefined : end);
}

test("the worker knows mode preview and runs it after the claim check, before the issue steps", () => {
  assert.match(w, /MODES = \("issue", "iterate", "sandbox"\) \+ \("preview",\) \+ TEMPLATE_MODES/);
  assert.match(w, /PREVIEW_PDF = "preview\.pdf"/);
  const drive = w.slice(w.indexOf("# ---- drive"));
  const at = drive.indexOf('if mode == "preview":\n            return run_preview_job()');
  assert.ok(at > 0, "the drive loop hands a preview to run_preview_job");
  assert.ok(drive.indexOf("claim_refusal(job, mode)") < at, "after the refusal");
  assert.ok(at < drive.indexOf("for key in (STAMPED_STEPS if mode in STAMP_MODES else STEPS)"), "before the issue steps");
});

test("a preview is refused at claim without a candidate, an item or a STEP", () => {
  const refusal = top("claim_refusal");
  for (const words of ["Preview needs a candidate", "Preview needs a template_item_id", "Preview needs a step_url",
    "Preview's current side has no spec_body", "Type body without its fingerprint"]) {
    assert.ok(refusal.includes(`return "${words}"`), words);
  }
  assert.match(refusal, /for side in \(before, cand\):/, "each side's type body needs its fingerprint");
});

test("each side is drawn in its own folder with its own type.json, never under specs/, never re-serialised", () => {
  const once = inner("render_once");
  assert.match(once, /def render_once\(side: str, folder: str, body: dict, type_body, title_block: dict\) -> dict:/);
  assert.match(once, /type_path = os\.path\.join\(folder, TYPE_BODY_FILE\)/);
  assert.match(once, /temp_path = os\.path\.join\(folder, /);
  assert.match(once, /out_dir = os\.path\.join\(folder, "out"\)\s*\n\s*png_dir = os\.path\.join\(folder, "png"\)/);
  assert.match(once, /raise StepFailed\("a type body is never written under specs\/"\)/);
  assert.match(once, /with open\(type_path, "wb"\) as f:\s*\n\s*f\.write\(type_body\.encode\("utf-8"\)\)/, "written in binary, as received");
  assert.doesNotMatch(once, /dump_yaml\(parsed_type|json\.dump\(parsed_type|json\.dumps\(parsed_type/);
  assert.match(once, /run = \[cfg\["python"\], "drawset\.py", temp_path, "--out", out_dir, "--png", png_dir\]\s*\n\s*if type_path:\s*\n\s*run \+= \["--type", type_path\]/);
  assert.match(once, /temp\.pop\("patch", None\)/, "a body cannot smuggle a patch");
  assert.match(once, /temp\["patch"\] = st\["patch"\]/, "the job's one patch, on whichever side is drawn");
  // exit 0, 3 and 4 are returned; anything else, a 4 without its reason, and a wrong echo fail the job
  assert.match(once, /if proc\.returncode not in \(0, 3, 4\):\s*\n\s*raise StepFailed/);
  assert.match(once, /if proc\.returncode == 4 and not failure:\s*\n\s*raise StepFailed/);
  assert.match(once, /if type_sha is not None and str\(summary\.get\("type_body_sha256"\) or ""\)\.lower\(\) != type_sha:\s*\n(?:\s*#.*\n)*\s*raise StepFailed\("%s: the engine drew another type body" % side\)/);
  assert.ok(once.indexOf("the engine drew another type body") < once.indexOf('if proc.returncode == 4:\n            return out'),
    "the echo is checked on a named failure too");
  assert.match(once, /timeout=PREVIEW_TIMEOUT_S/);
  assert.doesNotMatch(w, /--no-regression/, "no engine flag was added (contract decision 3)");
});

test("run_preview_job: the current side first, both from the one STEP; a failed verify is a result; never docUploadUrl", () => {
  const job = inner("run_preview_job");
  assert.match(job, /sides = \[\("before", job\["before"\]\)\] if isinstance\(job\.get\("before"\), dict\) else \[\]\s*\n\s*sides\.append\(\("candidate", job\["candidate"\]\)\)/);
  assert.match(job, /r = render_once\(name, os\.path\.join\(tmp, name\), body, type_body, sd\.get\("title_block"\) or \{\}\)/);
  assert.match(job, /if type_sha != str\(sd\.get\("type_body_sha256"\) or ""\)\.strip\(\)\.lower\(\):\s*\n\s*raise StepFailed\("type body differs from its fingerprint"\)/);
  assert.match(job, /patch, patch_sha = job_json\(job, "spec_patch", "patch_sha256"\)/, "one patch, the job's");
  assert.match(job, /report\(key, "passed" if ok else "failed", detail, data\)/, "a failed step is reported and the job goes on");
  assert.match(job, /if len\(steps\) != 1 or shas\[0\] != st\["step_sha256"\]:\s*\n\s*raise StepFailed\("%s: sidecar STEP sha differs from the registry" % name\)/);
  assert.match(job, /compare = sheets_identical\(cfg, before\["local"\]\["pngs"\], cand\["local"\]\["pngs"\]\)/);
  assert.match(job, /if drew\(before\) and drew\(cand\):/, "compared only when both sides drew");
  assert.doesNotMatch(job, /portal\.call\("docUploadUrl"/);
  assert.doesNotMatch(inner("render_once"), /portal\.call\(/, "a render calls nothing on the portal");
  assert.match(job, /upload_artifact\(PREVIEW_PDF, local\["pdf"\], "application\/pdf"\)/);
  assert.match(job, /upload_artifact\("before_" \+ os\.path\.basename\(p\), p, "image\/png"\)/);
  assert.match(job, /upload_artifact\("before_dimensions\.json", local\["dimensions"\], "application\/json"\)/);
  assert.doesNotMatch(job, /before_entities|before_preview/, "the current side uploads its sheets and its rows only");
  assert.match(job, /report\("upload", "skipped", "nothing was drawn"\)/);
});

test("the finish payload of a preview: both sides with every key, the candidate's fingerprints on top", () => {
  const job = inner("run_preview_job");
  for (const k of ["mode", "drawset_version", "source_sha256", "verify_ok", "sheets_identical", "sheets_compare", "geometry_same",
    "spec_body_sha256", "type_body_sha256", "patch_sha256", "before", "candidate", "artifacts"]) {
    assert.match(job.slice(job.indexOf("        result = {")), new RegExp(`"${k}": `), `result lacks ${k}`);
  }
  const side = job.slice(job.indexOf("        def side_result(r):"), job.indexOf('        stage("download", preview_download)'));
  for (const k of ["exit", "verify_ok", "failure", "failure_kind", "spec_body_sha256", "type_body_sha256", "patch_sha256",
    "dimension_list_sha256", "geometry_sha256", "sheets", "n", "verify", "unmatched_overrides", "unmatched_rules", "unlinked_rows", "misprints"]) {
    assert.match(side, new RegExp(`"${k}"`), `a side lacks ${k}`);
  }
  assert.match(side, /for k in RULE_SUMMARY_KEYS:\s*\n\s*out\[k\] = sm\.get\(k\)/, "every rule key present, null when the engine named none");
  assert.match(job, /portal\.call\("finishDrawingRender", job_id=job_id, source_sha256=st\["want_sha"\],\s*\n\s*storage_path=st\["artifacts"\]\["candidate"\]\["pdf"\], file_name=PREVIEW_PDF,/);
});

test("sheets_identical masks the title block's change column and runs in the venv; the loop stays standard library only", () => {
  const fn = top("sheets_identical");
  assert.match(fn, /if not before_pngs or not after_pngs:\s*\n\s*return \{"identical": None, "sheets": \[\]\}/);
  assert.match(fn, /if len\(before_pngs\) != len\(after_pngs\):\s*\n\s*return \{"identical": False,/);
  assert.match(fn, /_venv\(cfg, _SHEETS_COMPARE, \[\], stdin=json\.dumps\(pairs\)\)/);
  for (const s of ["W = 420.0 if w > h else 297.0", "(W - 266.0) * s", "(W - 227.0) * s", "h - 67.0 * s", "h - 9.0 * s", "d[y0:y1, x0:x1] = False"]) {
    assert.ok(w.includes(s), s);
  }
  assert.doesNotMatch(w, /^import (numpy|PIL)|^from (numpy|PIL)/m, "numpy and PIL are the venv's, never imported by the loop");
  // The rest of the title block is compared: the general tolerance is printed there and in no dimension row.
  assert.ok(!w.includes("(W - 9.0) * s"), "the whole title block is masked: a general tolerance change would read as no difference");
});

test("the title block names the template: one line under the CAD line, only when the portal sends it", () => {
  assert.match(w, /out\["change"\] = \["From CAD Rev %s · %s" % \(rev, sha8\)\] \+ template_lines\(tb\) \+ \["Rendered by drawset", date\]/);
  const fn = top("template_lines");
  assert.match(fn, /raw = \(tb or \{\}\)\.get\("template"\)/);
  assert.match(fn, /if not text:\s*\n\s*return \[\]/, "a legacy per-part spec prints no line");
  assert.match(fn, /if len\(text\) <= TEMPLATE_LINE_MAX:\s*\n\s*return \[text\]/);
  assert.match(fn, /text\.split\(" · "\)/);
  // A part too long for the column: the name is cut, the version kept.
  assert.match(fn, /return \[_cut_template_part\(p\) for p in parts\]\[:TEMPLATE_LINES_MAX\]/);
  assert.match(top("_cut_template_part"), /return m\.group\(1\)\[:keep\]\.rstrip\(\) \+ "… " \+ m\.group\(2\)/);
  assert.match(w, /TEMPLATE_LINE_MAX = 28/);
});

test("a type body travels on every job that draws; an issue of a drawing on a type version echoes it", () => {
  assert.match(w, /TYPED_MODES = \("sandbox", "preview", "issue", "iterate"\)/);
  const drive = w.slice(w.indexOf("# ---- drive"));
  assert.match(drive, /if st\.get\("type_body_sha256"\):\s*\n\s*result\["type_body_sha256"\] = st\["type_body_sha256"\]/);
});

test("one way in: registration says what the portal refused, and the mirror header no longer invites an edit", () => {
  const reg = top("register_specs");
  assert.match(reg, /for line, edited in refused_lines\(r\):/);
  assert.match(reg, /log\.log\(logging\.WARNING if edited else logging\.DEBUG, "%s", line\)/);
  assert.match(top("refused_lines"), /answer\.get\("refused"\) or \[\]/);
  assert.doesNotMatch(w, /Edit here and restart the worker/);
  assert.match(w, /it is changed on Drawing Templates in the portal/);
  assert.match(w, /An edit of this file makes no version and is overwritten at the next registration/);
  assert.match(w, /def spec_catalogue/, "registration from the files is unchanged: the portal decides");
});

test("test_worker_preview.py passes", (t) => {
  const py = spawnSync("python3", ["--version"], { encoding: "utf8" });
  if (py.error) { t.skip("python3 not found"); return; }
  const script = fileURLToPath(new URL("../tools/drawing-worker/test_worker_preview.py", import.meta.url));
  const r = spawnSync("python3", [script], { encoding: "utf8", timeout: 180000, cwd: fileURLToPath(new URL("../tools/drawing-worker/", import.meta.url)) });
  assert.equal(r.status, 0, `test_worker_preview.py exited ${r.status}\n${r.stdout}\n${r.stderr}`);
});

test("test_worker_preview_real.py passes (the real engine, nine renders; skipped inside when the venv, drawset or a STEP is missing)", (t) => {
  const py = spawnSync("python3", ["--version"], { encoding: "utf8" });
  if (py.error) { t.skip("python3 not found"); return; }
  const script = fileURLToPath(new URL("../tools/drawing-worker/test_worker_preview_real.py", import.meta.url));
  const r = spawnSync("python3", [script], { encoding: "utf8", timeout: 900000, cwd: fileURLToPath(new URL("../tools/drawing-worker/", import.meta.url)) });
  assert.equal(r.status, 0, `test_worker_preview_real.py exited ${r.status}\n${r.stdout}\n${r.stderr}`);
});
