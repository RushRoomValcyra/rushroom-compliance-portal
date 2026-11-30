#!/usr/bin/env python3
"""Sandbox mode of the drawing worker (docs/DRAWING_TEMPLATES.md §4, phase 1).

    python3 tools/drawing-worker/test_worker_sandbox.py

Standard library only. No network, no portal, no real drawset: the portal is a
recorder, the STEP is a file:// URL, the YAML writer is json.dumps and drawset
is a small script that writes a PDF, a PNG, the sidecars and a DRAWSET_SUMMARY
line, then exits with FAKE_DRAWSET_EXIT (0 or 3).

Phase 5 (a sandbox's own render, DRAWING_TEMPLATES.md §4.4, §5.3): the fake
engine takes --type, echoes the sha256 of the file's BYTES as type_body_sha256
and adds the per-rule keys; FAKE_DRAWSET_EXIT=4 is the engine's named failure
(a summary with `failure`, nothing written). It leaves what it was run with in
seen.json beside itself. The real engine: test_worker_type.py.
"""
from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
import textwrap
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import worker  # noqa: E402

FAKE_DRAWSET = textwrap.dedent('''
    import hashlib, json, os, sys
    spec_path = sys.argv[1]
    out = sys.argv[sys.argv.index("--out") + 1]
    png = sys.argv[sys.argv.index("--png") + 1]
    spec = json.load(open(spec_path, encoding="utf-8"))   # the test writes the temp spec as JSON
    step = spec["parts"][0]["step"]
    sha = hashlib.sha256(open(step, "rb").read()).hexdigest()
    name = spec["set_name"]
    code = int(os.environ.get("FAKE_DRAWSET_EXIT", "0"))
    type_path = sys.argv[sys.argv.index("--type") + 1] if "--type" in sys.argv else None
    type_raw = open(type_path, "rb").read() if type_path else None
    type_sha = os.environ.get("FAKE_TYPE_ECHO") or (hashlib.sha256(type_raw).hexdigest() if type_raw is not None else None)
    json.dump({"argv": sys.argv[1:], "type_path": type_path, "type_hex": type_raw.hex() if type_raw is not None else None},
              open("seen.json", "w"))
    if code == 4:
        why = "cannot tell the inside face: 40 / 38"
        print("EDGES FAILED: " + why)
        print("=== FAIL ===")
        if not os.environ.get("FAKE_NO_SUMMARY"):
            print("DRAWSET_SUMMARY " + json.dumps({"pass": False, "failure": why, "failure_kind": "edges", "edges": {"error": why},
                                                   "rule_findings": [why], "type_body_sha256": type_sha}, sort_keys=True))
        sys.stderr.write("Traceback: something long\\n")
        sys.exit(4)
    pdf = os.path.join(out, "VALCYRA_Rev%s_%s.pdf" % (spec["issue"], name))
    open(pdf, "wb").write(b"%PDF-1.4 /Type /Page /Type /Page")
    json.dump({"dimension_list_sha256": "d" * 64, "geometry_sha256": "g" * 64,
               "steps": [{"sha256": sha, "product_id": "P"}]}, open(pdf + ".sources.json", "w"))
    json.dump([], open(os.path.join(out, "%s_dimensions.json" % name), "w"))
    json.dump([], open(os.path.join(out, "%s_entities.json" % name), "w"))
    open(os.path.join(png, "%s_s1.png" % name), "wb").write(b"PNG")
    ok = code == 0
    summary = {"pass": ok, "regression": "OK" if ok else "FAIL",
               "round_trip": {"n": 10, "mismatches": 0 if ok else 2}, "completeness_missing": [], "wall_flags": []}
    if type_raw is not None:
        finding = os.environ.get("FAKE_RULE_FINDING")
        summary.update({
            "type_body_sha256": type_sha,
            "rules": [{"id": "r_pinfront", "name": "Pin pairs, front", "level": "type", "count": 8, "at_least": 2, "short": bool(finding),
                       "taken": ["H22", "H23"], "places": [], "pairs": [["H23", "H22"]]}],
            "base_default": 19, "base_default_holes": ["H1"], "rule_findings": [finding] if finding else [],
            "overlaps": [], "lost_partners": [], "not_drawn_yet": [],
            "edges": {"front": "x_min", "rear": "x_max", "bottom": "y_min", "top": "y_max", "inside": "z_max", "outside": "z_min"},
            "layout": {"sheets": [{"sheet": 2, "fits": True}], "overlaps": []}, "bands_moved": [],
            "rule_rows": {"n": 12, "mismatches": []}, "shall_be": {"rules": 0, "findings": []}, "misprints": [],
            "text_overlaps": [], "text_overlaps_n": 0})
        if finding:
            summary.update({"regression": "OK", "round_trip": {"n": 10, "mismatches": 0}})
    if os.environ.get("FAKE_TEXT_OVERLAPS"):   # step 7: the engine's overlaps, on every render after the patch
        summary["text_overlaps"] = json.loads(os.environ["FAKE_TEXT_OVERLAPS"])
        summary["text_overlaps_n"] = int(os.environ.get("FAKE_TEXT_OVERLAPS_N", len(summary["text_overlaps"])))
    print("PDF: " + pdf)
    print("DRAWSET_SUMMARY " + json.dumps(summary, sort_keys=True))
    sys.exit(code)
''')

SPEC_BODY = json.dumps({"template": "flat_panel", "sheets": [{"views": ["front"]}]}, sort_keys=True, separators=(",", ":"))
# A sandbox's working copy as the portal sends it: a canonical JSON string. The "Ø" and the 32.0-free numbers are
# there to catch a worker that re-serialises it (json.dumps would write \u00d8 and other separators).
TYPE_BODY = ('{"edges":{"bottom":{"test":"as_modelled"},"front":{"test":"as_modelled"},"inside":{"test":"most_blind"}},'
             '"rules":[{"at_least":2,"id":"r_pinfront","measure":{"across":"front","cc":{"dir":"up","must":"can","pitch":32}},'
             '"name":"Pin pairs Ø5, front","select":[{"D":5,"t":"dia"}]}]}')


class FakePortal:
    def __init__(self):
        self.calls: list[tuple[str, dict]] = []

    def call(self, action: str, **kwargs) -> dict:
        self.calls.append((action, kwargs))
        if action == "drawingRenderUploadUrl":
            return {"signedUrl": "https://example.invalid/put", "path":
                    "drawing-templates/items/ITEM/renders/%s/%s" % (kwargs["job_id"], kwargs["file_name"])}
        if action == "docUploadUrl":
            return {"signedUrl": "https://example.invalid/doc", "path": "docs/x.pdf"}
        if action == "finishDrawingRender":
            return {"job": {"status": "done"}} if "error" not in kwargs else {"job": {"status": "failed"}}
        return {}

    def actions(self) -> list[str]:
        return [a for a, _ in self.calls]

    def steps(self) -> list[tuple[str, str]]:
        return [(k["key"], k["status"]) for a, k in self.calls if a == "reportDrawingRenderStep"]

    def finish(self) -> dict:
        return [k for a, k in self.calls if a == "finishDrawingRender"][-1]


class SandboxTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="worker-sandbox-test-")
        self.drawset_dir = os.path.join(self.dir, "drawset")
        os.makedirs(self.drawset_dir)
        with open(os.path.join(self.drawset_dir, "drawset.py"), "w", encoding="utf-8") as f:
            f.write(FAKE_DRAWSET)
        self.step = os.path.join(self.dir, "part.step")
        with open(self.step, "wb") as f:
            f.write(b"ISO-10303-21; fake")
        self.step_sha = worker.sha256_of(self.step)
        self.cfg = dict(worker.DEFAULTS, drawset_dir=self.drawset_dir, python=sys.executable)
        self._saved = (worker.dump_yaml, worker.put_file, worker.tempfile.mkdtemp)
        self.puts: list[str] = []
        worker.dump_yaml = lambda data, cfg: json.dumps(data, default=str)
        worker.put_file = lambda url, path, ct: self.puts.append(url)
        made = []
        real_mkdtemp = self._saved[2]   # worker.tempfile is this module's tempfile: keep the real one

        def mkdtemp(prefix=""):
            d = real_mkdtemp(prefix=prefix, dir=self.dir)
            made.append(d)
            return d
        worker.tempfile.mkdtemp = mkdtemp
        self.made = made

    def tearDown(self):
        worker.dump_yaml, worker.put_file, worker.tempfile.mkdtemp = self._saved
        for k in ("FAKE_DRAWSET_EXIT", "FAKE_TYPE_ECHO", "FAKE_RULE_FINDING", "FAKE_NO_SUMMARY", "FAKE_TEXT_OVERLAPS",
                  "FAKE_TEXT_OVERLAPS_N"):
            os.environ.pop(k, None)
        shutil.rmtree(self.dir, ignore_errors=True)

    def seen(self) -> dict:
        """What the fake engine was run with (it writes seen.json in its folder)."""
        with open(os.path.join(self.drawset_dir, "seen.json"), encoding="utf-8") as f:
            return json.load(f)

    def typed(self, **over) -> dict:
        """The poll fields of a sandbox's own render: the working copy as a string and its fingerprint."""
        j = {"purpose": "try", "type_body": TYPE_BODY, "type_body_sha256": worker.sha256_text(TYPE_BODY)}
        j.update(over)
        return j

    def job(self, **over) -> dict:
        j = {"id": "11111111-2222-3333-4444-555555555555", "mode": "sandbox", "template_item_id": "ITEM",
             "spec": "flat_panel", "spec_body": SPEC_BODY, "spec_body_sha256": worker.sha256_text(SPEC_BODY),
             "spec_patch": None, "title_block": {"drawing_number": "SANDBOX", "issue": "S", "title": "Side Panel Left"},
             "step_url": "file://" + self.step, "step_file_name": "part.step", "cad_sha256": self.step_sha,
             "drawing_id": None, "issue": None}
        j.update(over)
        return j

    def run_sandbox(self, code: int, **over) -> FakePortal:
        os.environ["FAKE_DRAWSET_EXIT"] = str(code)
        portal = FakePortal()
        worker.run_job(self.job(**over), portal, self.cfg)
        return portal

    def test_pass_uploads_sandbox_pdf_and_never_doc_upload(self):
        p = self.run_sandbox(0)
        self.assertNotIn("docUploadUrl", p.actions())
        self.assertEqual(p.steps(), [("download", "running"), ("download", "passed"), ("render", "running"),
                                     ("render", "passed"), ("verify", "running"), ("verify", "passed"),
                                     ("upload", "running"), ("upload", "passed")])
        names = [k["file_name"] for a, k in p.calls if a == "drawingRenderUploadUrl"]
        self.assertEqual(names[0], "sandbox.pdf")
        self.assertIn("dimensions.json", names)
        self.assertIn("entities.json", names)
        fin = p.finish()
        self.assertNotIn("error", fin)
        self.assertEqual(fin["file_name"], "sandbox.pdf")
        self.assertEqual(fin["storage_path"], fin["result"]["artifacts"]["pdf"])
        self.assertTrue(fin["storage_path"].endswith("/sandbox.pdf"))
        r = fin["result"]
        self.assertIs(r["verify_ok"], True)
        for k in ("pages", "dimension_list_sha256", "spec_sha256", "drawset_version", "verify_ok", "verify",
                  "artifacts", "source_sha256"):
            self.assertIn(k, r)
        self.assertEqual(r["spec_sha256"], worker.sha256_text(SPEC_BODY))
        self.assertEqual(r["source_sha256"], self.step_sha)
        self.assertNotIn(("register", "running"), p.steps())

    def test_exit_3_reports_verify_failed_and_still_uploads(self):
        p = self.run_sandbox(3)
        steps = p.steps()
        self.assertIn(("verify", "failed"), steps)
        self.assertNotIn(("verify", "passed"), steps)
        self.assertIn(("upload", "passed"), steps)
        verify_failed = [k for a, k in p.calls if a == "reportDrawingRenderStep" and k["key"] == "verify" and k["status"] == "failed"][0]
        self.assertIn("round trip", verify_failed["detail"])
        self.assertNotIn("docUploadUrl", p.actions())
        fin = p.finish()
        self.assertNotIn("error", fin)
        self.assertIs(fin["result"]["verify_ok"], False)
        self.assertEqual(fin["result"]["verify"]["regression"], "FAIL")
        self.assertTrue(fin["result"]["artifacts"]["pngs"])
        self.assertNotIn("register", [s for s, _ in steps])

    def test_exit_3_still_fails_an_issue_job(self):
        os.environ["FAKE_DRAWSET_EXIT"] = "3"
        p = FakePortal()
        worker.run_job(self.job(mode="issue", title_block={"drawing_number": "DRW-0001", "issue": "A", "title": "T"}),
                       p, self.cfg)
        self.assertNotIn(("verify", "passed"), p.steps())
        self.assertIn("round trip", p.finish()["error"])
        self.assertNotIn(("upload", "running"), p.steps())

    # ---- Drawing Controls step 7: the engine's overlaps travel to the portal on an issue --------------------

    def issue_result(self) -> dict:
        os.environ["FAKE_DRAWSET_EXIT"] = "0"
        p = FakePortal()
        worker.run_job(self.job(mode="issue", title_block={"drawing_number": "DRW-0001", "issue": "A", "title": "T"}),
                       p, self.cfg)
        fin = p.finish()
        self.assertNotIn("error", fin)
        return fin["result"]

    def test_issue_result_copies_text_overlaps_from_the_summary(self):
        pairs = [{"sheet": 3, "a": "c/c 96", "b": "35 \u00b10.2"}]
        os.environ["FAKE_TEXT_OVERLAPS"] = json.dumps(pairs)
        os.environ["FAKE_TEXT_OVERLAPS_N"] = "7"
        r = self.issue_result()
        self.assertEqual(r["text_overlaps"], pairs)
        self.assertEqual(r["text_overlaps_n"], 7)

    def test_issue_result_copies_an_empty_list_as_checked(self):
        os.environ["FAKE_TEXT_OVERLAPS"] = "[]"
        r = self.issue_result()
        self.assertEqual(r["text_overlaps"], [])
        self.assertEqual(r["text_overlaps_n"], 0)

    def test_issue_result_lacks_text_overlaps_when_the_engine_sent_none(self):
        r = self.issue_result()
        self.assertNotIn("text_overlaps", r, "absent means not checked: never filled in")
        self.assertNotIn("text_overlaps_n", r)

    def test_unknown_mode_fails_before_download(self):
        # "preview" was the unknown mode here until phase 6 built it (test_worker_preview.py)
        p = self.run_sandbox(0, mode="rebase")
        self.assertEqual(p.actions(), ["finishDrawingRender"])
        self.assertEqual(p.finish()["error"], "Unknown mode rebase")

    def test_patch_refused(self):
        p = self.run_sandbox(0, spec_patch=json.dumps({"ops": []}), patch_sha256="x" * 64)
        self.assertEqual(p.actions(), ["finishDrawingRender"])
        self.assertEqual(p.finish()["error"], "Sandbox takes no patch")

    def test_spec_body_required(self):
        p = self.run_sandbox(0, spec_body=None)
        self.assertEqual(p.actions(), ["finishDrawingRender"])
        self.assertEqual(p.finish()["error"], "Sandbox needs a spec_body")

    def test_missing_png_still_fails_sandbox(self):
        # a non-verdict failure (no sheet PNGs) fails the job as today
        src = FAKE_DRAWSET.replace('open(os.path.join(png, "%s_s1.png" % name), "wb").write(b"PNG")', "pass")
        with open(os.path.join(self.drawset_dir, "drawset.py"), "w", encoding="utf-8") as f:
            f.write(src)
        p = self.run_sandbox(3)
        self.assertIn("PNG", p.finish()["error"])
        self.assertNotIn(("upload", "running"), p.steps())

    # ---- phase 5: a sandbox's own render (the type body) ------------------------------------------------------

    def test_no_type_body_runs_exactly_todays_command(self):
        p = self.run_sandbox(0, purpose="reference", type_body=None, type_body_sha256=None)
        argv = self.seen()["argv"]
        # what follows "python drawset.py": <temp spec> --out <dir> --png <dir>, as before phase 5
        self.assertEqual(len(argv), 5)
        self.assertTrue(argv[0].endswith("flat_panel.yaml"))
        self.assertEqual([argv[1], argv[3]], ["--out", "--png"])
        self.assertNotIn("--type", argv)
        r = p.finish()["result"]
        self.assertNotIn("type_body_sha256", r)
        self.assertNotIn("rules", r)

    def test_type_body_is_written_as_received_outside_specs_and_passed_as_type(self):
        p = self.run_sandbox(0, **self.typed())
        seen = self.seen()
        argv = seen["argv"]
        self.assertEqual(argv[-2], "--type")
        self.assertEqual([argv[1], argv[3]], ["--out", "--png"])
        self.assertEqual(len(argv), 7, "the command is today's plus --type <file>, nothing else")
        self.assertNotIn("--no-regression", argv)
        self.assertNotIn("--plan-out", argv)
        path = seen["type_path"]
        self.assertEqual(os.path.basename(path), "type.json")
        job_tmp = os.path.realpath(self.made[-1])
        self.assertEqual(os.path.dirname(os.path.realpath(path)), job_tmp, "in the job's temp folder")
        specs = os.path.realpath(worker.specs_dir(self.cfg))
        self.assertFalse(os.path.realpath(path).startswith(specs + os.sep), "never under specs/")
        self.assertFalse(os.path.exists(specs), "nothing was written to specs/")
        self.assertEqual(bytes.fromhex(seen["type_hex"]), TYPE_BODY.encode("utf-8"), "byte for byte the poll's string")
        self.assertIn("Ø".encode("utf-8"), bytes.fromhex(seen["type_hex"]))
        fin = p.finish()
        self.assertNotIn("error", fin)
        r = fin["result"]
        self.assertEqual(r["type_body_sha256"], worker.sha256_text(TYPE_BODY))
        for k in worker.RULE_SUMMARY_KEYS:
            self.assertIn(k, r)
        self.assertEqual(r["rules"][0]["count"], 8)
        self.assertEqual(r["rules"][0]["pairs"], [["H23", "H22"]], "the full rules travel in the finish result")
        self.assertEqual(r["base_default"], 19)
        self.assertIs(r["verify_ok"], True)
        self.assertTrue(fin["storage_path"].endswith("/sandbox.pdf"))
        verify = [k for a, k in p.calls if a == "reportDrawingRenderStep" and k["key"] == "verify" and k["status"] == "passed"][0]
        self.assertEqual({k: verify["data"][k] for k in ("rules", "base_default", "findings")}, {"rules": 1, "base_default": 19, "findings": 0})
        self.assertNotIn("places", json.dumps(verify["data"]), "the step data carries counts, not the rules")
        render = [k for a, k in p.calls if a == "reportDrawingRenderStep" and k["key"] == "render" and k["status"] == "passed"][0]
        self.assertEqual(render["data"]["type_body_sha256"], worker.sha256_text(TYPE_BODY))
        self.assertFalse(os.path.exists(job_tmp), "the temp folder (and the type body in it) is removed after the job")

    def test_wrong_fingerprint_fails_before_drawset_runs(self):
        p = self.run_sandbox(0, **self.typed(type_body_sha256="0" * 64))
        self.assertEqual(p.finish()["error"], "type body differs from its fingerprint")
        self.assertFalse(os.path.exists(os.path.join(self.drawset_dir, "seen.json")), "drawset did not run")
        self.assertNotIn(("verify", "running"), p.steps())
        self.assertNotIn("drawingRenderUploadUrl", p.actions())

    def test_type_body_that_is_not_an_object_fails_before_drawset_runs(self):
        body = "[1,2]"
        p = self.run_sandbox(0, **self.typed(type_body=body, type_body_sha256=worker.sha256_text(body)))
        self.assertEqual(p.finish()["error"], "type body is not a JSON object")
        self.assertFalse(os.path.exists(os.path.join(self.drawset_dir, "seen.json")))

    def test_engine_echoing_another_fingerprint_fails(self):
        os.environ["FAKE_TYPE_ECHO"] = "f" * 64
        p = self.run_sandbox(0, **self.typed())
        self.assertEqual(p.finish()["error"], "the engine drew another type body")
        self.assertNotIn(("upload", "running"), p.steps())
        self.assertNotIn("drawingRenderUploadUrl", p.actions())

    def test_exit_4_in_a_sandbox_is_a_result_with_no_file(self):
        p = self.run_sandbox(4, **self.typed())
        self.assertEqual(p.steps(), [("download", "running"), ("download", "passed"), ("render", "running"),
                                     ("render", "failed"), ("verify", "skipped"), ("upload", "skipped")])
        failed = [k for a, k in p.calls if a == "reportDrawingRenderStep" and k["status"] == "failed"][0]
        self.assertEqual(failed["detail"], "cannot tell the inside face: 40 / 38")
        self.assertNotIn("drawingRenderUploadUrl", p.actions())
        self.assertNotIn("docUploadUrl", p.actions())
        self.assertEqual(self.puts, [], "nothing was uploaded")
        self.assertEqual(p.actions().count("finishDrawingRender"), 1)
        fin = p.finish()
        self.assertNotIn("error", fin)
        for k in ("storage_path", "file_name", "sha256"):
            self.assertNotIn(k, fin)
        self.assertEqual(fin["source_sha256"], self.step_sha)
        r = fin["result"]
        self.assertEqual(sorted(r), sorted(["failure", "failure_kind", "rule_findings", "edges", "type_body_sha256", "spec_sha256",
                                            "spec_body_sha256", "source_sha256", "drawset_version", "verify_ok", "artifacts"]))
        self.assertEqual(r["failure"], "cannot tell the inside face: 40 / 38")
        self.assertEqual(r["failure_kind"], "edges")
        self.assertEqual(r["rule_findings"], ["cannot tell the inside face: 40 / 38"])
        self.assertEqual(r["edges"], {"error": "cannot tell the inside face: 40 / 38"})
        self.assertEqual(r["type_body_sha256"], worker.sha256_text(TYPE_BODY))
        self.assertEqual(r["spec_sha256"], worker.sha256_text(SPEC_BODY))
        self.assertEqual(r["spec_body_sha256"], worker.sha256_text(SPEC_BODY))
        self.assertEqual(r["source_sha256"], self.step_sha)
        self.assertIs(r["verify_ok"], False)
        self.assertIsNone(r["artifacts"])
        self.assertFalse(os.path.exists(self.made[-1]), "the temp folder is removed")

    def test_exit_4_echoing_another_fingerprint_is_an_error_not_a_result(self):
        os.environ["FAKE_TYPE_ECHO"] = "f" * 64
        p = self.run_sandbox(4, **self.typed())
        self.assertEqual(p.finish()["error"], "the engine drew another type body")

    def test_exit_4_on_a_reference_render_fails_with_the_reason_and_no_result(self):
        # No type body: the reference on the Base alone. A named failure there is an
        # ERROR in words (the item fails), never a done result without sheets.
        p = self.run_sandbox(4)
        self.assertEqual(p.actions().count("finishDrawingRender"), 1)
        fin = p.finish()
        self.assertEqual(fin["error"], "cannot tell the inside face: 40 / 38")
        self.assertNotIn("result", fin)
        self.assertNotIn("Traceback", fin["error"])
        self.assertNotIn("drawingRenderUploadUrl", p.actions())
        self.assertEqual(self.puts, [], "nothing was uploaded")

    def test_exit_4_in_mode_issue_is_an_error_in_words(self):
        os.environ["FAKE_DRAWSET_EXIT"] = "4"
        p = FakePortal()
        worker.run_job(self.job(mode="issue", title_block={"drawing_number": "DRW-0001", "issue": "A", "title": "T"}), p, self.cfg)
        self.assertEqual(p.finish()["error"], "cannot tell the inside face: 40 / 38")
        self.assertNotIn("Traceback", p.finish()["error"])
        self.assertNotIn(("verify", "running"), p.steps())
        self.assertNotIn("drawingRenderUploadUrl", p.actions())

    def test_exit_4_without_a_summary_fails_with_todays_tail(self):
        os.environ["FAKE_NO_SUMMARY"] = "1"
        p = self.run_sandbox(4, **self.typed())
        self.assertTrue(p.finish()["error"].startswith("drawset exit 4: "))

    def test_exit_3_with_a_type_uploads_and_the_reason_is_the_rule_finding(self):
        os.environ["FAKE_RULE_FINDING"] = "Pin pairs, front: found 8, at least 99"
        p = self.run_sandbox(3, **self.typed())
        steps = p.steps()
        self.assertIn(("verify", "failed"), steps)
        self.assertIn(("upload", "passed"), steps)
        failed = [k for a, k in p.calls if a == "reportDrawingRenderStep" and k["key"] == "verify" and k["status"] == "failed"][0]
        self.assertEqual(failed["detail"], "Pin pairs, front: found 8, at least 99")
        fin = p.finish()
        self.assertNotIn("error", fin)
        r = fin["result"]
        self.assertIs(r["verify_ok"], False)
        self.assertEqual(r["rule_findings"], ["Pin pairs, front: found 8, at least 99"])
        self.assertIs(r["rules"][0]["short"], True)
        self.assertTrue(r["artifacts"]["pngs"])
        self.assertEqual(r["type_body_sha256"], worker.sha256_text(TYPE_BODY))

    def test_type_body_on_a_job_that_does_not_draw_is_refused_at_claim(self):
        # phase 6: an issue or iterate job of a drawing on a type version carries a type body too
        # (test_worker_preview.py); a features or catch job still takes none
        for mode in ("features", "catch"):
            p = FakePortal()
            worker.run_job(self.job(mode=mode, **self.typed()), p, self.cfg)
            self.assertEqual(p.actions(), ["finishDrawingRender"])
            self.assertEqual(p.finish()["error"], "%s takes no type body" % mode.capitalize())

    def test_type_body_that_is_not_a_string_is_refused_at_claim(self):
        p = self.run_sandbox(0, **self.typed(type_body=json.loads(TYPE_BODY)))
        self.assertEqual(p.actions(), ["finishDrawingRender"])
        self.assertEqual(p.finish()["error"], "Type body without its fingerprint")

    def test_type_body_without_its_fingerprint_is_refused_at_claim(self):
        for sha in (None, "", "null"):
            p = self.run_sandbox(0, **self.typed(type_body_sha256=sha))
            self.assertEqual(p.actions(), ["finishDrawingRender"])
            self.assertEqual(p.finish()["error"], "Type body without its fingerprint")

    def test_claim_line_names_the_type(self):
        line = worker.claim_line(self.job(**self.typed()), "sandbox")
        self.assertIn(" + type %s" % worker.sha256_text(TYPE_BODY)[:8], line)
        self.assertNotIn(" + type", worker.claim_line(self.job(), "sandbox"))


class SummaryReasonTest(unittest.TestCase):
    """_summary_reason: the one line shown for a failed verdict; what a type's rules add comes before the regression line."""
    BASE = {"round_trip": {"n": 10, "mismatches": 0}, "completeness_missing": [], "duplicate_callouts": {}, "fusion": [], "regression": "OK"}

    def test_the_first_rule_finding(self):
        s = dict(self.BASE, rule_findings=["Pin pairs, front: found 8, at least 99", "another"], regression="FAIL")
        self.assertEqual(worker._summary_reason(s), "Pin pairs, front: found 8, at least 99")

    def test_rows_that_differ_from_what_the_rules_resolve(self):
        self.assertEqual(worker._summary_reason(dict(self.BASE, rule_rows={"n": 9, "mismatches": ["ROW a", "ROW b"]})),
                         "2 rows differ from what the rules resolve")
        self.assertEqual(worker._summary_reason(dict(self.BASE, rule_rows={"n": 9, "mismatches": ["ROW a"]})),
                         "1 row differs from what the rules resolve")

    def test_shall_be_and_misprints(self):
        self.assertEqual(worker._summary_reason(dict(self.BASE, shall_be={"rules": 1, "findings": ["Sixes: c/c 32 not met"]})),
                         "Sixes: c/c 32 not met")
        self.assertEqual(worker._summary_reason(dict(self.BASE, misprints=[{}, {}, {}])), "3 misprints")
        self.assertEqual(worker._summary_reason(dict(self.BASE, misprints=[{}])), "1 misprint")

    def test_order_and_the_lines_from_before(self):
        self.assertEqual(worker._summary_reason(dict(self.BASE, round_trip={"n": 10, "mismatches": 2}, rule_findings=["x"])),
                         "round trip: 2 of 10 dimensions differ from the STEP", "the round trip still comes first")
        self.assertEqual(worker._summary_reason(dict(self.BASE, rule_findings=["x"], rule_rows={"mismatches": ["r"]}, misprints=[{}])), "x")
        self.assertEqual(worker._summary_reason(dict(self.BASE, regression="FAIL")),
                         "regression: the same STEP rendered twice gave different dimension lists")
        self.assertEqual(worker._summary_reason(dict(self.BASE)), "verification failed")
        self.assertEqual(worker._summary_reason(dict(self.BASE, rule_findings=[], rule_rows={"mismatches": []}, shall_be={"findings": []},
                                                     misprints=[])), "verification failed")


if __name__ == "__main__":
    unittest.main(verbosity=2)
