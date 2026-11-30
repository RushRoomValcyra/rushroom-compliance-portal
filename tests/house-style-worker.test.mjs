// HOUSE STYLE contract §4.7: the worker needs no change. build_temp_spec copies the whole
// Base body (out = dict(spec)), so a Base's `style` reaches drawset as stored. Run against the
// real worker.py with python3; no network, no portal, no drawset. Skipped when python3 is absent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const DIR = fileURLToPath(new URL("../tools/drawing-worker/", import.meta.url));
const SCRIPT = `
import json, sys
sys.path.insert(0, ".")
import worker
style = {"arrow": 8, "line_visible": 0.7, "text": 7.5}
spec = {"template": "flat_panel", "parts": [], "tolerances": {"general": "ISO 2768-m"}, "style": style}
tb = {"drawing_number": "D-1", "issue": "A", "title": "Side panel"}
out = worker.build_temp_spec(spec, "/tmp/x.step", tb, "0" * 64, "2026-11-29")
plain = worker.build_temp_spec({k: v for k, v in spec.items() if k != "style"}, "/tmp/x.step", tb, "0" * 64, "2026-11-29")
print(json.dumps({"style": out.get("style"), "same_object": out.get("style") is style, "plain_has_style": "style" in plain}))
`;

test("build_temp_spec keeps a Base's style key as stored; a Base without one gets none", (t) => {
  const py = spawnSync("python3", ["--version"], { encoding: "utf8" });
  if (py.error) { t.skip("python3 not found"); return; }
  const r = spawnSync("python3", ["-c", SCRIPT], { encoding: "utf8", timeout: 60000, cwd: DIR });
  assert.equal(r.status, 0, `python exited ${r.status}\n${r.stdout}\n${r.stderr}`);
  const got = JSON.parse(r.stdout.trim().split("\n").pop());
  assert.deepEqual(got.style, { arrow: 8, line_visible: 0.7, text: 7.5 });
  assert.equal(got.plain_has_style, false, "absent stays absent (the engine's defaults)");
});

// The render's provenance: drawset imports door_dwg.py and house_style.py, so an uncommitted edit to either
// draws differently from HEAD and must stamp the version "-dirty" (as drawset.py and specs/ do).
const VERSION_SCRIPT = `
import json, os, subprocess, sys, tempfile
sys.path.insert(0, ".")
import worker
d = tempfile.mkdtemp(prefix="hs-version-")
os.makedirs(os.path.join(d, "specs"))
for f in ("drawset.py", "door_dwg.py", "house_style.py", "title_form.py", "drawstamp.py", "catch.py", "specs/flat_panel.yaml"):
    open(os.path.join(d, f), "w").write("# v1\\n")
g = lambda *a: subprocess.run(["git", "-C", d, "-c", "user.name=t", "-c", "user.email=t@t", *a], check=True, capture_output=True)
g("init", "-q"); g("add", "-A"); g("commit", "-q", "-m", "v1")
cfg = {"drawset_dir": d}
out = {"clean": worker.drawset_version(cfg)}
for f in ("house_style.py", "door_dwg.py", "drawset.py", "title_form.py", "drawstamp.py", "specs/flat_panel.yaml", "catch.py"):
    p = os.path.join(d, f)
    open(p, "w").write("# v2\\n")
    out[f] = worker.drawset_version(cfg)
    open(p, "w").write("# v1\\n")
print(json.dumps(out))
`;

test("drawset_version: an uncommitted edit to house_style.py or door_dwg.py stamps -dirty", (t) => {
  for (const bin of ["python3", "git"]) {
    const v = spawnSync(bin, ["--version"], { encoding: "utf8" });
    if (v.error) { t.skip(`${bin} not found`); return; }
  }
  const r = spawnSync("python3", ["-c", VERSION_SCRIPT], { encoding: "utf8", timeout: 60000, cwd: DIR });
  assert.equal(r.status, 0, `python exited ${r.status}\n${r.stdout}\n${r.stderr}`);
  const got = JSON.parse(r.stdout.trim().split("\n").pop());
  assert.match(got.clean, /^git [0-9a-f]+$/, "a clean checkout stamps the bare hash");
  // Step 3: title_form.py (the title block drawset draws) and drawstamp.py (the release facts) are render files too.
  for (const f of ["house_style.py", "door_dwg.py", "drawset.py", "title_form.py", "drawstamp.py", "specs/flat_panel.yaml"]) {
    assert.equal(got[f], `${got.clean}-dirty`, `${f} edited`);
  }
  assert.equal(got["catch.py"], got.clean, "catch.py counts only for the jobs that name it (also)");
});
