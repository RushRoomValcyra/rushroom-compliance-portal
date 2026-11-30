#!/usr/bin/env python3
"""Preview mode of the drawing worker (docs/DRAWING_TEMPLATES.md §5.3, phase 6).

    python3 tools/drawing-worker/test_worker_preview.py

Standard library only. No network, no portal, no real drawset. The portal is a
recorder whose answers are built from the phase-6 contract (the poll answer of a
preview job, the upload path, the finish), the STEP is a file:// URL, the YAML
writer is json.dumps, sheets_identical is replaced (it shells out to the drawing
venv; the real one runs in test_worker_preview_real.py) and drawset is a small
script that appends what it was run with to runs.jsonl beside itself.

The fake engine decides its exit per side from the folder its temp spec is in
(<temp>/before/ or <temp>/candidate/): FAKE_EXIT_BEFORE, FAKE_EXIT_CANDIDATE
(0 drawn, 3 drawn and verification failed, 4 a named failure before any sheet).
FAKE_TYPE_ECHO makes it echo another type fingerprint than the file it read.
"""
from __future__ import annotations

import json
import logging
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
    side = os.path.basename(os.path.dirname(spec_path))     # the folder the worker made for this run
    spec = json.load(open(spec_path, encoding="utf-8"))     # the test writes the temp spec as JSON
    step = spec["parts"][0]["step"]
    sha = hashlib.sha256(open(step, "rb").read()).hexdigest()
    name = spec["set_name"]
    code = int(os.environ.get("FAKE_EXIT_" + side.upper(), os.environ.get("FAKE_DRAWSET_EXIT", "0")))
    type_path = sys.argv[sys.argv.index("--type") + 1] if "--type" in sys.argv else None
    type_raw = open(type_path, "rb").read() if type_path else None
    type_sha = os.environ.get("FAKE_TYPE_ECHO") or (hashlib.sha256(type_raw).hexdigest() if type_raw is not None else None)
    with open("runs.jsonl", "a") as f:
        f.write(json.dumps({"side": side, "argv": sys.argv[1:], "spec_path": spec_path, "type_path": type_path,
                            "type_hex": type_raw.hex() if type_raw is not None else None, "spec": spec, "step_sha": sha}) + "\\n")
    if code == 9:
        sys.stderr.write("Traceback: boom\\n")
        sys.exit(1)
    if code == 4:
        why = "cannot tell the inside face: 40 / 38"
        print("EDGES FAILED: " + why)
        print("DRAWSET_SUMMARY " + json.dumps({"pass": False, "failure": why, "failure_kind": "edges", "edges": {"error": why},
                                               "rule_findings": [why], "type_body_sha256": type_sha}, sort_keys=True))
        sys.exit(4)
    pdf = os.path.join(out, "VALCYRA_Rev%s_%s.pdf" % (spec["issue"], name))
    open(pdf, "wb").write(b"%PDF-1.4 /Type /Page /Type /Page " + side.encode())
    dl = ("b" if side == "before" else "c") * 64
    json.dump({"dimension_list_sha256": dl, "geometry_sha256": "9" * 64,
               "steps": [{"sha256": sha, "product_id": "P"}]}, open(pdf + ".sources.json", "w"))
    json.dump([{"side": side}], open(os.path.join(out, "%s_dimensions.json" % name), "w"))
    json.dump([], open(os.path.join(out, "%s_entities.json" % name), "w"))
    for n in (1, 2):
        open(os.path.join(png, "%s_s%d.png" % (name, n)), "wb").write(b"PNG " + side.encode())
    ok = code == 0
    summary = {"pass": ok, "regression": "OK", "sheets": 2, "unlinked_rows": 0, "unmatched_overrides": [], "unmatched_rules": [],
               "round_trip": {"n": 233, "mismatches": 0 if ok else 2}, "completeness_missing": [], "wall_flags": ["thin wall at H1"],
               "misprints": []}
    if type_raw is not None:
        summary.update({
            "type_body_sha256": type_sha,
            "rules": [{"id": "r_lowerpair", "name": "Lower pair", "level": "type", "count": 2, "at_least": 2, "short": False,
                       "taken": ["H0", "H1"]}],
            "base_default": 19, "base_default_holes": ["H9"], "rule_findings": [], "overlaps": [], "lost_partners": [],
            "not_drawn_yet": [], "edges": {"front": "x_min"}, "layout": {"sheets": [], "overlaps": []}, "bands_moved": [],
            "rule_rows": {"n": 12, "mismatches": []}, "shall_be": {"rules": 0, "findings": []}})
    print("PDF: " + pdf)
    print("DRAWSET_SUMMARY " + json.dumps(summary, sort_keys=True))
    sys.exit(code)
''')


def canonical(obj) -> str:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


BASE_V3 = canonical({"template": "flat_panel", "sheets": [{"views": ["front"]}], "tolerances": {"outline": "+0 / -0.5"}})
LEGACY = canonical({"title": "Side Panel Left", "parts": [{"step": "step/left.step", "label": "Left"}], "sheets": [{"views": ["front"]}]})
# canonical JSON with a non-ASCII letter: a worker that re-serialises it would write other bytes
TYPE_BODY = ('{"edges":{"bottom":{"test":"as_modelled"},"front":{"test":"as_modelled"},"inside":{"test":"most_blind"}},'
             '"rules":[{"at_least":2,"id":"r_lowerpair","measure":{"across":"front"},"name":"Lower pair Ø5","select":[{"D":5,"t":"dia"}]}]}')
OLD_TYPE = '{"edges":{},"rules":[]}'
PATCH = canonical({"v": 1, "base": {"name": "flat_panel", "version": 3}, "datums": {"y_from_top_within": 60}})
PREFIX = "drawing-templates/items/ITEM/renders/"


class FakePortal:
    """The portal as the phase-6 contract answers it (§3.5): signed upload URLs under the item's folder, flat."""

    def __init__(self, register_answer=None):
        self.calls: list[tuple[str, dict]] = []
        self.register_answer = register_answer or {}

    def call(self, action: str, **kwargs) -> dict:
        self.calls.append((action, kwargs))
        if action == "drawingRenderUploadUrl":
            return {"signedUrl": "https://example.invalid/put/" + kwargs["file_name"],
                    "path": "%s%s/%s" % (PREFIX, kwargs["job_id"], kwargs["file_name"])}
        if action == "docUploadUrl":
            return {"signedUrl": "https://example.invalid/doc", "path": "docs/x.pdf"}
        if action == "finishDrawingRender":
            return {"job": {"status": "done"}} if "error" not in kwargs else {"job": {"status": "failed"}}
        if action == "registerDrawingSpecs":
            return self.register_answer
        if action == "getDrawingSpecVersion":
            return {"version": {"body": {"template": "flat_panel", "sheets": []}, "body_sha256": "c" * 64, "version": 3,
                                "origin": "portal", "created_at": "2026-11-28T10:00:00Z"}}
        return {}

    def actions(self) -> list[str]:
        return [a for a, _ in self.calls]

    def steps(self) -> list[tuple[str, str]]:
        return [(k["key"], k["status"]) for a, k in self.calls if a == "reportDrawingRenderStep"]

    def step(self, key: str) -> dict:
        return [k for a, k in self.calls if a == "reportDrawingRenderStep" and k["key"] == key][-1]

    def uploads(self) -> list[str]:
        return [k["file_name"] for a, k in self.calls if a == "drawingRenderUploadUrl"]

    def finish(self) -> dict:
        return [k for a, k in self.calls if a == "finishDrawingRender"][-1]


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="worker-preview-test-")
        self.drawset_dir = os.path.join(self.dir, "drawset")
        os.makedirs(os.path.join(self.drawset_dir, "specs"))
        with open(os.path.join(self.drawset_dir, "drawset.py"), "w", encoding="utf-8") as f:
            f.write(FAKE_DRAWSET)
        self.step = os.path.join(self.dir, "part.step")
        with open(self.step, "wb") as f:
            f.write(b"ISO-10303-21; fake")
        self.step_sha = worker.sha256_of(self.step)
        self.cfg = dict(worker.DEFAULTS, drawset_dir=self.drawset_dir, python=sys.executable)
        self._saved = (worker.dump_yaml, worker.put_file, worker.tempfile.mkdtemp, worker.sheets_identical)
        self.puts: list[tuple[str, bytes]] = []
        worker.dump_yaml = lambda data, cfg: json.dumps(data, default=str)

        def put(url, path, ct):
            with open(path, "rb") as f:
                self.puts.append((url.rsplit("/", 1)[-1], f.read()))
        worker.put_file = put
        self.compared: list[tuple[list, list]] = []

        def compare(cfg, before_pngs, after_pngs):
            self.compared.append((list(before_pngs or []), list(after_pngs or [])))
            if not before_pngs or not after_pngs:
                return {"identical": None, "sheets": []}
            return {"identical": True, "sheets": [{"sheet": i + 1, "same": True, "differing_px": 0, "masked_px": 40}
                                                   for i in range(len(after_pngs))]}
        worker.sheets_identical = compare
        real_mkdtemp = self._saved[2]
        self.made: list[str] = []

        def mkdtemp(prefix=""):
            d = real_mkdtemp(prefix=prefix, dir=self.dir)
            self.made.append(d)
            return d
        worker.tempfile.mkdtemp = mkdtemp

    def tearDown(self):
        worker.dump_yaml, worker.put_file, worker.tempfile.mkdtemp, worker.sheets_identical = self._saved
        for k in ("FAKE_DRAWSET_EXIT", "FAKE_EXIT_BEFORE", "FAKE_EXIT_CANDIDATE", "FAKE_TYPE_ECHO"):
            os.environ.pop(k, None)
        self.assertEqual(os.listdir(os.path.join(self.drawset_dir, "specs")), [], "nothing was written under specs/")
        shutil.rmtree(self.dir, ignore_errors=True)

    def runs(self) -> list[dict]:
        """Every engine run, in order (the fake appends to runs.jsonl in its folder)."""
        path = os.path.join(self.drawset_dir, "runs.jsonl")
        if not os.path.exists(path):
            return []
        with open(path, encoding="utf-8") as f:
            return [json.loads(line) for line in f if line.strip()]

    def side(self, spec_body: str, type_body, template, **tb) -> dict:
        title = {"drawing_number": "RR-D-202611-X4VLYLQY", "issue": "B", "title": "Side Panel Left",
                 "part_number": "RR-202609-G26N4P8A", "part_name": "Side Panel Left", "cad_revision": "B",
                 "cad_sha8": self.step_sha[:8], "date": "2026-11-28"}
        if template is not None:
            title["template"] = template
        title.update(tb)
        return {"spec_body": spec_body, "spec_body_sha256": worker.sha256_text(spec_body), "type_body": type_body,
                "type_body_sha256": worker.sha256_text(type_body) if type_body is not None else None, "title_block": title}

    def job(self, before="legacy", patch=PATCH, **over) -> dict:
        """The poll answer of a preview job (contract §3.5). before: "legacy" (a drawing on a per-part spec),
        "typed" (a drawing on a type version), None (a part without a drawing)."""
        cand = self.side(BASE_V3, TYPE_BODY, "Side panel v2 · Base v3")
        b = None
        if before == "legacy":
            b = self.side(LEGACY, None, None)
        elif before == "typed":
            b = self.side(BASE_V3, OLD_TYPE, "Side panel v1 · Base v3")
        else:
            cand["title_block"] = {"drawing_number": "PREVIEW", "issue": "P", "title": "Side Panel Left", "cad_revision": "B",
                                   "template": "Side panel v2 · Base v3"}
            patch = None
        j = {"id": "aaaaaaaa-1111-2222-3333-444444444444", "status": "running", "mode": "preview", "purpose": "preview",
             "template_item_id": "ITEM", "component_id": "C", "cad_model_revision_id": "R", "cad_file_id": "F",
             "step_url": "file://" + self.step, "step_file_name": "part.step", "step_sha256": self.step_sha,
             "cad_sha256": self.step_sha, "spec": "flat_panel",
             "spec_patch": patch, "patch_sha256": worker.sha256_text(patch) if patch is not None else None,
             "before": b, "candidate": cand,
             "spec_body": cand["spec_body"], "spec_body_sha256": cand["spec_body_sha256"],
             "type_body": cand["type_body"], "type_body_sha256": cand["type_body_sha256"],
             "title_block": cand["title_block"], "drawing_id": None, "issue": None, "png": True}
        j.update(over)
        return j

    def run_preview(self, job=None, before_exit=0, candidate_exit=0) -> FakePortal:
        os.environ["FAKE_EXIT_BEFORE"] = str(before_exit)
        os.environ["FAKE_EXIT_CANDIDATE"] = str(candidate_exit)
        p = FakePortal()
        self.returned = worker.run_job(job if job is not None else self.job(), p, self.cfg)
        return p


class PreviewJobTest(Base):
    def test_a_drawing_is_drawn_twice_in_two_folders_each_with_its_own_type(self):
        p = self.run_preview(self.job(before="typed"))
        runs = self.runs()
        self.assertEqual([r["side"] for r in runs], ["before", "candidate"], "the current side first, then the candidate")
        tmp = self.made[0]
        for r in runs:
            folder = os.path.join(tmp, r["side"])
            self.assertEqual(os.path.dirname(r["spec_path"]), folder)
            self.assertEqual(r["type_path"], os.path.join(folder, "type.json"))
            self.assertEqual(r["argv"][1:5], ["--out", os.path.join(folder, "out"), "--png", os.path.join(folder, "png")])
            self.assertEqual(r["argv"][5:], ["--type", os.path.join(folder, "type.json")])
            self.assertEqual(r["spec"]["parts"][0]["step"], os.path.join(tmp, "part.step"), "both sides read the one downloaded STEP")
            self.assertEqual(r["step_sha"], self.step_sha)
        self.assertEqual(bytes.fromhex(runs[0]["type_hex"]), OLD_TYPE.encode("utf-8"))
        self.assertEqual(bytes.fromhex(runs[1]["type_hex"]), TYPE_BODY.encode("utf-8"), "byte for byte, never re-serialised")
        self.assertEqual(p.steps(), [("download", "running"), ("download", "passed"), ("render", "running"), ("render", "passed"),
                                     ("verify", "running"), ("verify", "passed"), ("upload", "running"), ("upload", "passed")])
        self.assertRegex(p.step("render")["detail"], r"^before \d+ s · candidate \d+ s$")
        self.assertFalse(os.path.exists(tmp), "the folder is removed when the portal took the result")

    def test_a_drawing_on_a_legacy_spec_runs_its_current_side_without_a_type(self):
        p = self.run_preview()
        runs = self.runs()
        self.assertIsNone(runs[0]["type_path"])
        self.assertNotIn("--type", runs[0]["argv"])
        self.assertEqual(runs[0]["spec"]["title"], "Side Panel Left")
        self.assertIn("--type", runs[1]["argv"])
        r = p.finish()["result"]
        self.assertIsNone(r["before"]["type_body_sha256"], "no type was sent: null comes back")
        self.assertEqual(r["before"]["spec_body_sha256"], worker.sha256_text(LEGACY))
        self.assertIsNone(r["before"]["rules"], "every rule key is present, null when the engine named none")

    def test_the_patch_reaches_both_runs_and_is_echoed_on_both_sides(self):
        p = self.run_preview()
        runs = self.runs()
        self.assertEqual(runs[0]["spec"]["patch"], json.loads(PATCH))
        self.assertEqual(runs[1]["spec"]["patch"], json.loads(PATCH))
        r = p.finish()["result"]
        sha = worker.sha256_text(PATCH)
        self.assertEqual([r["before"]["patch_sha256"], r["candidate"]["patch_sha256"], r["patch_sha256"]], [sha, sha, sha])

    def test_a_patch_in_a_body_is_not_drawn(self):
        body = canonical({"template": "flat_panel", "sheets": [], "patch": {"smuggled": True}})
        j = self.job(before=None)
        j["candidate"].update({"spec_body": body, "spec_body_sha256": worker.sha256_text(body)})
        self.run_preview(j)
        self.assertNotIn("patch", self.runs()[0]["spec"])

    def test_a_part_without_a_drawing_runs_once(self):
        p = self.run_preview(self.job(before=None))
        runs = self.runs()
        self.assertEqual([r["side"] for r in runs], ["candidate"])
        self.assertNotIn("patch", runs[0]["spec"])
        self.assertEqual(runs[0]["spec"]["drawing_number"], "PREVIEW")
        fin = p.finish()
        r = fin["result"]
        self.assertIsNone(r["before"])
        self.assertIsNone(r["artifacts"]["before"])
        self.assertIsNone(r["sheets_identical"])
        self.assertIsNone(r["geometry_same"])
        self.assertIsNone(r["patch_sha256"])
        self.assertIsNone(r["candidate"]["patch_sha256"])
        self.assertEqual(self.compared, [], "nothing to compare with")
        self.assertEqual(p.uploads(), ["preview.pdf", "PREVIEW_s1.png", "PREVIEW_s2.png", "dimensions.json", "entities.json"])
        self.assertRegex(p.step("render")["detail"], r"^candidate \d+ s$")

    def test_the_finish_payload(self):
        p = self.run_preview()
        fin = p.finish()
        self.assertNotIn("error", fin)
        self.assertEqual(sorted(fin), ["file_name", "job_id", "result", "sha256", "source_sha256", "storage_path"])
        job_folder = PREFIX + "aaaaaaaa-1111-2222-3333-444444444444/"
        self.assertEqual(fin["storage_path"], job_folder + "preview.pdf")
        self.assertEqual(fin["file_name"], "preview.pdf")
        self.assertEqual(fin["source_sha256"], self.step_sha)
        pdf = [data for name, data in self.puts if name == "preview.pdf"][0]
        self.assertTrue(pdf.endswith(b"candidate"), "the PDF is the candidate's")
        import hashlib
        self.assertEqual(fin["sha256"], hashlib.sha256(pdf).hexdigest())
        r = fin["result"]
        self.assertEqual(sorted(r), sorted(["mode", "drawset_version", "source_sha256", "verify_ok", "sheets_identical", "sheets_compare",
                                            "geometry_same", "spec_body_sha256", "type_body_sha256", "patch_sha256", "before",
                                            "candidate", "artifacts"]))
        self.assertEqual(r["mode"], "preview")
        self.assertEqual(r["source_sha256"], self.step_sha)
        self.assertIs(r["verify_ok"], True)
        self.assertIs(r["sheets_identical"], True)
        self.assertEqual([s["sheet"] for s in r["sheets_compare"]], [1, 2])
        self.assertIs(r["geometry_same"], True)
        self.assertEqual(r["spec_body_sha256"], worker.sha256_text(BASE_V3))
        self.assertEqual(r["type_body_sha256"], worker.sha256_text(TYPE_BODY))
        side_keys = ["exit", "verify_ok", "failure", "failure_kind", "spec_body_sha256", "type_body_sha256", "patch_sha256",
                     "dimension_list_sha256", "geometry_sha256", "sheets", "n", "verify", "unmatched_overrides", "unmatched_rules",
                     "misprints", "unlinked_rows"] + list(worker.RULE_SUMMARY_KEYS)
        for name in ("before", "candidate"):
            for k in side_keys:
                self.assertIn(k, r[name], "%s lacks %s" % (name, k))
        c = r["candidate"]
        self.assertEqual([c["exit"], c["verify_ok"], c["failure"], c["failure_kind"]], [0, True, None, None])
        self.assertEqual([c["sheets"], c["n"], c["unlinked_rows"]], [2, 233, 0])
        self.assertEqual(c["dimension_list_sha256"], "c" * 64)
        self.assertEqual(r["before"]["dimension_list_sha256"], "b" * 64)
        self.assertEqual(sorted(c["verify"]), ["completeness_missing", "regression", "round_trip", "wall_flags"])
        self.assertEqual(c["verify"]["wall_flags"], ["thin wall at H1"])
        self.assertEqual(c["rules"][0]["id"], "r_lowerpair")
        self.assertEqual(c["base_default"], 19)
        self.assertEqual(r["artifacts"], {
            "before": {"pngs": [job_folder + "before_RR-D-202611-X4VLYLQY_s1.png", job_folder + "before_RR-D-202611-X4VLYLQY_s2.png"],
                       "dimensions": job_folder + "before_dimensions.json"},
            "candidate": {"pdf": job_folder + "preview.pdf",
                          "pngs": [job_folder + "RR-D-202611-X4VLYLQY_s1.png", job_folder + "RR-D-202611-X4VLYLQY_s2.png"],
                          "dimensions": job_folder + "dimensions.json", "entities": job_folder + "entities.json"}})

    def test_before_names_and_never_doc_upload(self):
        p = self.run_preview()
        self.assertNotIn("docUploadUrl", p.actions())
        self.assertEqual(p.uploads(), ["preview.pdf", "RR-D-202611-X4VLYLQY_s1.png", "RR-D-202611-X4VLYLQY_s2.png", "dimensions.json",
                                       "entities.json", "before_RR-D-202611-X4VLYLQY_s1.png", "before_RR-D-202611-X4VLYLQY_s2.png",
                                       "before_dimensions.json"])
        sent = dict(self.puts)
        self.assertEqual(sent["before_RR-D-202611-X4VLYLQY_s1.png"], b"PNG before", "the current side's own sheet")
        self.assertEqual(sent["RR-D-202611-X4VLYLQY_s1.png"], b"PNG candidate")
        self.assertEqual(json.loads(sent["before_dimensions.json"]), [{"side": "before"}])
        self.assertEqual(json.loads(sent["dimensions.json"]), [{"side": "candidate"}])
        self.assertNotIn("before_preview.pdf", p.uploads())
        self.assertNotIn("before_entities.json", p.uploads())
        # the two sets of sheets handed to the compare: the current side's, then the candidate's
        self.assertEqual(len(self.compared), 1)
        self.assertTrue(all(os.sep + "before" + os.sep in x for x in self.compared[0][0]))
        self.assertTrue(all(os.sep + "candidate" + os.sep in x for x in self.compared[0][1]))

    def test_candidate_exit_3_uploads_and_finishes_with_verify_ok_false(self):
        p = self.run_preview(candidate_exit=3)
        self.assertEqual(p.steps()[-4:], [("verify", "running"), ("verify", "failed"), ("upload", "running"), ("upload", "passed")])
        self.assertEqual(p.step("verify")["detail"], "round trip: 2 of 233 dimensions differ from the STEP")
        fin = p.finish()
        self.assertNotIn("error", fin)
        r = fin["result"]
        self.assertIs(r["verify_ok"], False)
        self.assertEqual([r["candidate"]["exit"], r["candidate"]["verify_ok"], r["candidate"]["failure"]], [3, False, None])
        self.assertEqual(r["candidate"]["reason"], "round trip: 2 of 233 dimensions differ from the STEP")
        self.assertIs(r["before"]["verify_ok"], True)
        self.assertEqual(len(r["artifacts"]["candidate"]["pngs"]), 2)
        self.assertTrue(fin["storage_path"].endswith("/preview.pdf"))
        self.assertIn("preview.pdf", p.uploads())

    def test_candidate_exit_4_finishes_with_no_candidate_files(self):
        p = self.run_preview(candidate_exit=4)
        self.assertEqual(p.steps(), [("download", "running"), ("download", "passed"), ("render", "running"), ("render", "failed"),
                                     ("verify", "running"), ("verify", "failed"), ("upload", "running"), ("upload", "passed")])
        self.assertRegex(p.step("render")["detail"], r"^before \d+ s · candidate not drawn: cannot tell the inside face: 40 / 38$")
        self.assertEqual(p.step("verify")["detail"], "cannot tell the inside face: 40 / 38")
        fin = p.finish()
        self.assertNotIn("error", fin)
        self.assertIsNone(fin["storage_path"])
        self.assertIsNone(fin["sha256"])
        r = fin["result"]
        c = r["candidate"]
        self.assertEqual([c["exit"], c["verify_ok"], c["failure"], c["failure_kind"]], [4, False, "cannot tell the inside face: 40 / 38", "edges"])
        self.assertEqual([c["sheets"], c["n"], c["verify"], c["dimension_list_sha256"]], [None, None, None, None])
        self.assertEqual(c["type_body_sha256"], worker.sha256_text(TYPE_BODY), "what was asked is echoed though nothing was drawn")
        self.assertEqual(c["rule_findings"], ["cannot tell the inside face: 40 / 38"])
        self.assertEqual(r["artifacts"]["candidate"], {"pdf": None, "pngs": [], "dimensions": None, "entities": None})
        self.assertEqual(len(r["artifacts"]["before"]["pngs"]), 2, "the current side was drawn and is uploaded")
        self.assertIsNone(r["sheets_identical"])
        self.assertIs(r["verify_ok"], False)
        self.assertEqual(p.uploads(), ["before_RR-D-202611-X4VLYLQY_s1.png", "before_RR-D-202611-X4VLYLQY_s2.png", "before_dimensions.json"])

    def test_a_part_whose_candidate_is_not_drawn_uploads_nothing(self):
        p = self.run_preview(self.job(before=None), candidate_exit=4)
        self.assertEqual(p.steps()[-3:], [("verify", "running"), ("verify", "failed"), ("upload", "skipped")])
        self.assertEqual(p.uploads(), [])
        self.assertEqual(self.puts, [])
        fin = p.finish()
        self.assertNotIn("error", fin)
        self.assertEqual(fin["result"]["artifacts"], {"before": None, "candidate": {"pdf": None, "pngs": [], "dimensions": None, "entities": None}})
        self.assertEqual(fin["result"]["candidate"]["failure"], "cannot tell the inside face: 40 / 38")

    def test_before_exit_4_is_recorded_and_the_candidate_still_drawn(self):
        p = self.run_preview(before_exit=4)
        self.assertEqual([r["side"] for r in self.runs()], ["before", "candidate"])
        self.assertEqual(p.steps()[-1], ("upload", "passed"))
        self.assertRegex(p.step("render")["detail"], r"^before not drawn: cannot tell the inside face: 40 / 38 · candidate \d+ s$")
        self.assertEqual(p.steps()[3], ("render", "passed"), "the candidate drew")
        fin = p.finish()
        self.assertNotIn("error", fin)
        r = fin["result"]
        self.assertEqual([r["before"]["exit"], r["before"]["failure"]], [4, "cannot tell the inside face: 40 / 38"])
        self.assertEqual(r["artifacts"]["before"], {"pngs": [], "dimensions": None})
        self.assertIs(r["candidate"]["verify_ok"], True)
        self.assertIs(r["verify_ok"], True)
        self.assertIsNone(r["sheets_identical"], "a named failure on either side: no verdict")
        self.assertEqual(self.compared, [])
        self.assertEqual(p.uploads(), ["preview.pdf", "RR-D-202611-X4VLYLQY_s1.png", "RR-D-202611-X4VLYLQY_s2.png", "dimensions.json",
                                       "entities.json"])

    def test_before_exit_3_is_a_result_too(self):
        p = self.run_preview(before_exit=3)
        r = p.finish()["result"]
        self.assertEqual([r["before"]["exit"], r["before"]["verify_ok"]], [3, False])
        self.assertIs(r["verify_ok"], True, "the verdict is the candidate's")
        self.assertEqual(p.step("verify")["status"], "passed")
        self.assertEqual(len(r["artifacts"]["before"]["pngs"]), 2)

    def test_an_echo_mismatch_is_an_error(self):
        os.environ["FAKE_TYPE_ECHO"] = "0" * 64
        p = self.run_preview()
        fin = p.finish()
        self.assertEqual(fin["error"], "candidate: the engine drew another type body")
        self.assertEqual(p.uploads(), [])
        self.assertNotIn(("render", "passed"), p.steps())
        self.assertTrue(os.path.isdir(self.made[0]), "the folder is kept for a look")

    def test_an_echo_mismatch_on_a_named_failure_is_an_error_too(self):
        os.environ["FAKE_TYPE_ECHO"] = "0" * 64
        p = self.run_preview(candidate_exit=4)
        self.assertEqual(p.finish()["error"], "candidate: the engine drew another type body")

    def test_a_type_body_that_differs_from_its_fingerprint_is_an_error_before_any_run(self):
        j = self.job(before=None)
        j["candidate"]["type_body_sha256"] = "1" * 64
        p = self.run_preview(j)
        self.assertEqual(p.finish()["error"], "type body differs from its fingerprint")
        self.assertEqual(self.runs(), [])

    def test_a_crash_fails_the_job(self):
        p = self.run_preview(candidate_exit=9)
        self.assertTrue(p.finish()["error"].startswith("candidate: drawset exit 1: "), p.finish()["error"])
        self.assertEqual(p.uploads(), [])

    def test_a_step_sha_other_than_the_registry_fails_at_download(self):
        p = self.run_preview(self.job(cad_sha256="f" * 64))
        self.assertEqual(p.finish()["error"], "STEP sha differs from the registry")
        self.assertEqual(self.runs(), [])

    def test_a_compare_that_cannot_run_fails_the_job(self):
        def boom(cfg, b, a):
            raise RuntimeError("No module named 'PIL'")
        worker.sheets_identical = boom
        p = self.run_preview()
        self.assertEqual(p.finish()["error"], "the sheets could not be compared: No module named 'PIL'")

    def test_sheets_that_differ_are_a_result(self):
        worker.sheets_identical = lambda cfg, b, a: {"identical": False, "sheets": [
            {"sheet": 1, "same": True, "differing_px": 0, "masked_px": 9}, {"sheet": 2, "same": False, "differing_px": 812, "masked_px": 9}]}
        p = self.run_preview()
        r = p.finish()["result"]
        self.assertIs(r["sheets_identical"], False)
        self.assertEqual(r["sheets_compare"][1]["differing_px"], 812)
        self.assertIn("sheets differ (1 of 2)", p.step("verify")["detail"])
        self.assertIs(r["verify_ok"], True)

    def test_the_title_block_of_each_side_names_its_own_template(self):
        self.run_preview(self.job(before="typed"))
        runs = self.runs()
        self.assertEqual(runs[0]["spec"]["change"][1], "Side panel v1 · Base v3")
        self.assertEqual(runs[1]["spec"]["change"][1], "Side panel v2 · Base v3")
        self.assertEqual(runs[0]["spec"]["drawing_number"], runs[1]["spec"]["drawing_number"])


class ClaimTest(Base):
    def refusal(self, **over) -> str:
        p = FakePortal()
        j = self.job(before="typed")
        j.update(over)
        worker.run_job(j, p, self.cfg)
        self.assertEqual(p.actions(), ["finishDrawingRender"], "refused before download")
        self.assertEqual(self.runs(), [])
        return p.finish()["error"]

    def test_preview_needs_a_candidate(self):
        self.assertEqual(self.refusal(candidate=None), "Preview needs a candidate")
        self.assertEqual(self.refusal(candidate={"spec_body": None}), "Preview needs a candidate")
        self.assertEqual(self.refusal(candidate="x"), "Preview needs a candidate")

    def test_preview_needs_an_item_and_a_step(self):
        self.assertEqual(self.refusal(template_item_id=None), "Preview needs a template_item_id")
        self.assertEqual(self.refusal(step_url=""), "Preview needs a step_url")

    def test_a_current_side_without_a_body(self):
        self.assertEqual(self.refusal(before={"spec_body": None}), "Preview's current side has no spec_body")

    def test_a_sides_type_body_without_its_fingerprint(self):
        j = self.job(before="typed")
        before = dict(j["before"], type_body_sha256=None)
        self.assertEqual(self.refusal(before=before), "Type body without its fingerprint")
        cand = dict(j["candidate"], type_body=json.loads(TYPE_BODY))
        self.assertEqual(self.refusal(candidate=cand, type_body=None), "Type body without its fingerprint")
        self.assertEqual(self.refusal(type_body_sha256=""), "Type body without its fingerprint")

    def test_a_job_that_does_not_draw_takes_no_type_body(self):
        self.assertEqual(worker.claim_refusal({"type_body": "{}", "type_body_sha256": "a", "template_item_id": "I", "step_url": "u"},
                                              "features"), "Features takes no type body")
        self.assertEqual(worker.claim_refusal({"mode": "rebase"}, "rebase"), "Unknown mode rebase")

    def test_a_good_preview_is_not_refused(self):
        self.assertIsNone(worker.claim_refusal(self.job(), "preview"))
        self.assertIsNone(worker.claim_refusal(self.job(before=None), "preview"))
        self.assertIn("preview", worker.MODES)

    def test_the_claim_line_names_both_sides(self):
        line = worker.claim_line(self.job(before="typed"), "preview")
        self.assertIn("mode preview", line)
        self.assertIn("(Side panel v1 · Base v3) -> ", line)
        self.assertIn(" + type %s (Side panel v2 · Base v3)" % worker.sha256_text(TYPE_BODY)[:8], line)
        self.assertIn(" + patch", line)
        self.assertIn("no drawing -> ", worker.claim_line(self.job(before=None), "preview"))


class TypedIssueTest(Base):
    """Decision 8: a real render of a drawing on a type version carries the type's rules beside the Base."""

    def issue_job(self, mode="iterate", **over) -> dict:
        j = {"id": "bbbbbbbb-1111-2222-3333-444444444444", "mode": mode, "spec": "flat_panel",
             "spec_body": BASE_V3, "spec_body_sha256": worker.sha256_text(BASE_V3),
             "type_body": TYPE_BODY, "type_body_sha256": worker.sha256_text(TYPE_BODY),
             "spec_patch": PATCH, "patch_sha256": worker.sha256_text(PATCH),
             "title_block": {"drawing_number": "RR-D-202611-X4VLYLQY", "issue": "B", "title": "Side Panel Left", "cad_revision": "B",
                             "template": "Side panel v1 · Base v3"},
             "step_url": "file://" + self.step, "step_file_name": "part.step", "cad_sha256": self.step_sha,
             "drawing_id": "D", "issue": "B", "png": True}
        j.update(over)
        return j

    def test_an_iterate_job_with_a_type_body_is_taken_and_echoes_the_fingerprint(self):
        p = FakePortal()
        worker.run_job(self.issue_job(), p, self.cfg)
        fin = p.finish()
        self.assertNotIn("error", fin)
        run = self.runs()[0]
        self.assertEqual(run["type_path"], os.path.join(self.made[0], "type.json"))
        self.assertEqual(bytes.fromhex(run["type_hex"]), TYPE_BODY.encode("utf-8"))
        self.assertEqual(fin["result"]["type_body_sha256"], worker.sha256_text(TYPE_BODY))
        self.assertEqual(fin["result"]["spec_body_sha256"], worker.sha256_text(BASE_V3))
        self.assertEqual(fin["result"]["patch_sha256"], worker.sha256_text(PATCH))
        self.assertEqual(run["spec"]["change"][:2], ["From CAD Rev B · %s" % self.step_sha[:8], "Side panel v1 · Base v3"])
        self.assertNotIn("docUploadUrl", p.actions())

    def test_an_issue_job_with_a_type_body_is_taken(self):
        p = FakePortal()
        worker.run_job(self.issue_job(mode="issue", spec_patch=None, patch_sha256=None), p, self.cfg)
        fin = p.finish()
        self.assertNotIn("error", fin)
        self.assertEqual(fin["result"]["type_body_sha256"], worker.sha256_text(TYPE_BODY))
        self.assertIn("docUploadUrl", p.actions())
        self.assertEqual(fin["file_name"], "RR-D-202611-X4VLYLQY Issue B.pdf")

    def test_a_named_failure_on_a_real_render_fails_the_job_with_the_reason(self):
        os.environ["FAKE_DRAWSET_EXIT"] = "4"
        p = FakePortal()
        worker.run_job(self.issue_job(), p, self.cfg)
        self.assertEqual(p.finish()["error"], "cannot tell the inside face: 40 / 38")

    def test_a_real_render_whose_engine_echoes_another_type_fails(self):
        os.environ["FAKE_TYPE_ECHO"] = "0" * 64
        p = FakePortal()
        worker.run_job(self.issue_job(), p, self.cfg)
        self.assertEqual(p.finish()["error"], "the engine drew another type body")

    def test_the_claim_line_of_a_real_render_names_the_type(self):
        self.assertIn(" + type %s + patch" % worker.sha256_text(TYPE_BODY)[:8], worker.claim_line(self.issue_job(), "iterate"))
        self.assertNotIn(" + type", worker.claim_line(self.issue_job(type_body=None), "iterate"))


class TemplateLineTest(unittest.TestCase):
    def test_absent_or_blank_prints_no_line(self):
        for tb in ({}, {"template": None}, {"template": ""}, {"template": "   "}, {"template": 3}, None):
            self.assertEqual(worker.template_lines(tb), [])

    def test_short_is_one_line(self):
        self.assertEqual(worker.template_lines({"template": "Side panel v2 · Base v3"}), ["Side panel v2 · Base v3"])
        self.assertEqual(worker.template_lines({"template": "x" * 28}), ["x" * 28])

    def test_untyped_names_the_base_alone(self):
        self.assertEqual(worker.template_lines({"template": "Base v3"}), ["Base v3"])

    def test_long_is_split_at_the_dot_and_each_line_cut(self):
        self.assertEqual(worker.template_lines({"template": "Kitchen side panel v12 · Base v10"}), ["Kitchen side panel v12", "Base v10"])
        lines = worker.template_lines({"template": "A part type with a very long name indeed v2 · Base v3"})
        self.assertEqual(lines, ["A part type with a very… v2", "Base v3"], "the name is cut, the version kept")
        self.assertTrue(all(len(x) <= 28 for x in lines))
        for text, version, base in (("Adjustable shelf with pin rows v12 · Base v3", " v12", "Base v3"),
                                    ("Door S/M/L with handle groove v3 · Base v10", " v3", "Base v10"),
                                    ("N" * 80 + " v123 · Base v45", " v123", "Base v45")):
            lines = worker.template_lines({"template": text})
            self.assertEqual(len(lines), 2)
            self.assertTrue(lines[0].endswith(version), lines[0])
            self.assertIn("…", lines[0])
            self.assertLessEqual(len(lines[0]), 28)
            self.assertEqual(lines[1], base)
        self.assertEqual(worker.template_lines({"template": "Adjustable shelf with pin rows v12 · Base v3"})[0], "Adjustable shelf with p… v12")
        # a part that ends in no version keeps the plain cut
        self.assertEqual(worker.template_lines({"template": "x" * 40 + " · Base v3"}), ["x" * 27 + "…", "Base v3"])
        self.assertEqual(len(worker.template_lines({"template": " · ".join(["segment number %02d of a line" % i for i in range(9)])})), 4)

    def test_the_temp_specs_change_lines(self):
        spec = {"template": "flat_panel", "sheets": []}
        tb = {"drawing_number": "DRW-1", "issue": "B", "title": "T", "cad_revision": "B", "cad_sha8": "b5dcc866", "date": "2026-11-28"}
        legacy = worker.build_temp_spec(spec, "/tmp/x.step", tb, "0" * 64, "2026-11-28")
        self.assertEqual(legacy["change"], ["From CAD Rev B · b5dcc866", "Rendered by drawset", "2026-11-28"], "no template named: as before")
        typed = worker.build_temp_spec(spec, "/tmp/x.step", dict(tb, template="Side panel v2 · Base v3"), "0" * 64, "2026-11-28")
        self.assertEqual(typed["change"], ["From CAD Rev B · b5dcc866", "Side panel v2 · Base v3", "Rendered by drawset", "2026-11-28"])
        long = worker.build_temp_spec(spec, "/tmp/x.step", dict(tb, template="Kitchen side panel v12 · Base v10"), "0" * 64, "2026-11-28")
        self.assertEqual(long["change"], ["From CAD Rev B · b5dcc866", "Kitchen side panel v12", "Base v10", "Rendered by drawset", "2026-11-28"])
        self.assertLessEqual(len(long["change"]), 7, "the block draws seven lines")


class SheetsIdenticalTest(unittest.TestCase):
    """What needs no pixels (the pixels: test_worker_preview_real.py)."""

    def test_no_side_no_verdict(self):
        cfg = dict(worker.DEFAULTS, python="/nonexistent/python")
        self.assertEqual(worker.sheets_identical(cfg, [], ["a.png"]), {"identical": None, "sheets": []})
        self.assertEqual(worker.sheets_identical(cfg, None, ["a.png"]), {"identical": None, "sheets": []})
        self.assertEqual(worker.sheets_identical(cfg, ["a.png"], []), {"identical": None, "sheets": []})

    def test_another_number_of_sheets_differs_without_reading_a_pixel(self):
        cfg = dict(worker.DEFAULTS, python="/nonexistent/python")
        self.assertEqual(worker.sheets_identical(cfg, ["a", "b", "c"], ["a", "b", "c", "d"]),
                         {"identical": False, "sheets": [], "before": 3, "after": 4})


class RegistrationTest(Base):
    """One way in (decision 8): the portal makes no Base version from the Mac's file; the worker says so and
    the mirror writes the portal's current version back."""

    def setUp(self):
        super().setUp()
        self._yaml = worker.load_yaml
        worker.load_yaml = lambda path, cfg: json.load(open(path, encoding="utf-8"))
        self.spec_path = os.path.join(self.drawset_dir, "specs", "flat_panel.yaml")
        with open(self.spec_path, "w", encoding="utf-8") as f:
            json.dump({"template": "flat_panel", "sheets": [], "hand": "edit"}, f)
        self.records: list[logging.LogRecord] = []
        self.handler = logging.Handler()
        self.handler.emit = self.records.append
        worker.log.addHandler(self.handler)
        self._level = worker.log.level
        worker.log.setLevel(logging.DEBUG)

    def tearDown(self):
        worker.load_yaml = self._yaml
        worker.log.removeHandler(self.handler)
        worker.log.setLevel(self._level)
        for name in os.listdir(os.path.join(self.drawset_dir, "specs")):
            os.remove(os.path.join(self.drawset_dir, "specs", name))
        super().tearDown()

    def answer(self, sent: str) -> dict:
        return {"ok": True, "sent": {"flat_panel": sent},
                "refused": [{"name": "flat_panel", "reason": "Change the Base on Drawing Templates"}],
                "templates": [{"name": "flat_panel", "body_sha256": "c" * 64, "version": 3, "origin": "portal"}]}

    def lines(self, level: int) -> list[str]:
        return [r.getMessage() for r in self.records if r.levelno == level]

    def test_a_hand_edit_is_refused_aloud_and_the_file_is_put_back(self):
        p = FakePortal(self.answer("e" * 64))
        mirror = worker.Mirror()
        mirror.after_register(p, self.cfg, worker.register_specs(p, self.cfg, "agent"))
        self.assertIn("flat_panel: change the Base on Drawing Templates; the file is put back", self.lines(logging.WARNING))
        sent = [k for a, k in p.calls if a == "registerDrawingSpecs"][0]
        self.assertEqual(sent["specs"][0]["body"]["hand"], "edit", "registration from the files is unchanged")
        self.assertIn("getDrawingSpecVersion", p.actions())
        with open(self.spec_path, encoding="utf-8") as f:
            text = f.read()
        header, body = text.split("\n", 2)[:2], text.split("\n", 2)[2]
        self.assertTrue(header[0].startswith("# Mirror of the portal's flat_panel v3 (portal, 2026-11-28T10:00:00)."))
        self.assertIn("changed on Drawing Templates in the portal", header[0])
        self.assertIn("makes no version and is overwritten", header[1])
        self.assertNotIn("Edit here", text)
        self.assertEqual(json.loads(body), {"template": "flat_panel", "sheets": []}, "the portal's current body, the hand edit gone")
        self.assertTrue(os.path.exists(self.spec_path + ".bak"), "the edited file is kept beside it")
        self.assertEqual(mirror.known["flat_panel"], "c" * 64)

    def test_an_unedited_file_is_refused_quietly_and_left_alone(self):
        p = FakePortal(self.answer("c" * 64))
        mirror = worker.Mirror()
        mirror.after_register(p, self.cfg, worker.register_specs(p, self.cfg, "agent"))
        self.assertEqual([x for x in self.lines(logging.WARNING) if "flat_panel" in x], [])
        self.assertIn("flat_panel: change the Base on Drawing Templates", self.lines(logging.DEBUG))
        self.assertNotIn("getDrawingSpecVersion", p.actions())
        self.assertFalse(os.path.exists(self.spec_path + ".bak"))

    def test_refused_lines(self):
        self.assertEqual(worker.refused_lines({}), [])
        self.assertEqual(worker.refused_lines({"refused": [{"name": "flat_panel", "reason": "Change the Base on Drawing Templates"}]}),
                         [("flat_panel: change the Base on Drawing Templates; the file is put back", True)])
        self.assertEqual(worker.refused_lines(self.answer("c" * 64)), [("flat_panel: change the Base on Drawing Templates", False)])
        self.assertEqual(worker.refused_lines({"refused": ["x", {"reason": "y"}]}), [])

    def test_an_answer_without_refused_registers_as_before(self):
        p = FakePortal({"ok": True, "sent": {"flat_panel": "c" * 64}, "templates": [{"name": "flat_panel", "body_sha256": "c" * 64}]})
        r = worker.register_specs(p, self.cfg, "agent")
        self.assertEqual(r["sent"], {"flat_panel": "c" * 64})
        self.assertEqual(self.lines(logging.WARNING), [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
