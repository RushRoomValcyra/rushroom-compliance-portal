#!/usr/bin/env python3
"""Release facts on paper, the worker's side (DRAWING_CONTROLS.md §5 step 3, STEP3 contract §7, §8.4).

    python3 tools/drawing-worker/test_worker_release.py

Standard library only. No network, no portal, no real engine. The portal is a recorder; the STEP and the PDFs
are file:// URLs; drawset.py and drawstamp.py are small fakes in a temp folder. The fake drawset writes the
sidecar's title_block_form from FAKE_FORM (absent = form 1); the fake drawstamp copies its input with a marker
naming the status, records every stamp.json it read in stamps.jsonl, and refuses (exit 4, DRAWSTAMP_FAILURE)
when FAKE_STAMP_FAIL is set.
"""
from __future__ import annotations

import hashlib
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
    spec = json.load(open(sys.argv[1], encoding="utf-8"))
    out = sys.argv[sys.argv.index("--out") + 1]
    png = sys.argv[sys.argv.index("--png") + 1]
    sha = hashlib.sha256(open(spec["parts"][0]["step"], "rb").read()).hexdigest()
    name = spec["set_name"]
    pdf = os.path.join(out, "VALCYRA_Rev%s_%s.pdf" % (spec["issue"], name))
    open(pdf, "wb").write(b"%PDF-1.4 /Type /Page clean")
    side = {"dimension_list_sha256": "d8471e84" + "0" * 56, "geometry_sha256": "9" * 64, "steps": [{"sha256": sha, "product_id": "P"}]}
    if os.environ.get("FAKE_FORM"):
        side["title_block_form"] = int(os.environ["FAKE_FORM"])
    json.dump(side, open(pdf + ".sources.json", "w"))
    json.dump([], open(os.path.join(out, "%s_dimensions.json" % name), "w"))
    json.dump([], open(os.path.join(out, "%s_entities.json" % name), "w"))
    open(os.path.join(png, "%s_s1.png" % name), "wb").write(b"PNG")
    print("PDF: " + pdf)
    print("DRAWSET_SUMMARY " + json.dumps({"pass": True, "regression": "OK", "round_trip": {"n": 1, "mismatches": 0},
                                           "completeness_missing": [], "wall_flags": []}))
''')

FAKE_DRAWSTAMP = textwrap.dedent('''
    import hashlib, json, os, sys
    a = sys.argv
    src, dst, stamp_path = a[a.index("--in") + 1], a[a.index("--out") + 1], a[a.index("--stamp") + 1]
    stamp = json.load(open(stamp_path, encoding="utf-8"))
    with open("stamps.jsonl", "a", encoding="utf-8") as f:
        f.write(json.dumps({"in": src, "out": dst, "stamp": stamp, "in_sha": hashlib.sha256(open(src, "rb").read()).hexdigest()}) + "\\n")
    if os.environ.get("FAKE_STAMP_FAIL"):
        print("DRAWSTAMP_FAILURE " + json.dumps({"kind": "stamp", "failure": os.environ["FAKE_STAMP_FAIL"]}))
        sys.exit(4)
    if os.environ.get("FAKE_SUPERSEDED_FAIL") and stamp["status"] == "superseded":
        print("DRAWSTAMP_FAILURE " + json.dumps({"kind": "stamp", "failure": os.environ["FAKE_SUPERSEDED_FAIL"]}))
        sys.exit(4)
    data = open(src, "rb").read() + (" stamped " + stamp["status"]).encode()
    open(dst, "wb").write(data)
    print("DRAWSTAMP " + json.dumps({"pages": 1, "sha256": hashlib.sha256(data).hexdigest(), "form": 2,
                                     "qr_version": 3 if stamp.get("url") else None, "font": "/x/Inter-Regular.ttf"}))
''')

SPEC_BODY = json.dumps({"template": "flat_panel", "sheets": [{"views": ["front"]}]}, sort_keys=True, separators=(",", ":"))
FACTS = {"article": "RR-000123-ABCDEFGH", "hand": "left", "twin": "RR-D-13", "why": "Move the pin row 32 up",
         "why_more": 1, "url": "https://engineeringcompliance.netlify.app/?d=D1&i=B"}
APPROVED = {"name": "Mathias Q", "date": "2026-11-30"}


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def read(path: str) -> bytes:
    with open(path, "rb") as f:
        return f.read()


class FakePortal:
    def __init__(self):
        self.calls: list[tuple[str, dict]] = []

    def call(self, action: str, **kwargs) -> dict:
        self.calls.append((action, kwargs))
        if action == "drawingRenderUploadUrl":
            return {"signedUrl": "https://example.invalid/put/" + kwargs["file_name"],
                    "path": "drawings/D1/renders/%s/%s" % (kwargs["job_id"], kwargs["file_name"])}
        if action == "docUploadUrl":
            return {"signedUrl": "https://example.invalid/doc", "path": "docs/%s" % kwargs["fileName"]}
        if action == "finishDrawingRender":
            return {"job": {"status": "done"}} if "error" not in kwargs else {"job": {"status": "failed"}}
        return {}

    def actions(self) -> list[str]:
        return [a for a, _ in self.calls]

    def steps(self) -> list[tuple[str, str]]:
        return [(k["key"], k["status"]) for a, k in self.calls if a == "reportDrawingRenderStep"]

    def finish(self) -> dict:
        return [k for a, k in self.calls if a == "finishDrawingRender"][-1]


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="worker-release-test-")
        self.drawset_dir = os.path.join(self.dir, "drawset")
        os.makedirs(self.drawset_dir)
        for name, body in (("drawset.py", FAKE_DRAWSET), ("drawstamp.py", FAKE_DRAWSTAMP)):
            with open(os.path.join(self.drawset_dir, name), "w", encoding="utf-8") as f:
                f.write(body)
        self.step = os.path.join(self.dir, "part.step")
        with open(self.step, "wb") as f:
            f.write(b"ISO-10303-21; fake")
        self.cfg = dict(worker.DEFAULTS, drawset_dir=self.drawset_dir, python=sys.executable)
        self._saved = (worker.dump_yaml, worker.put_file)
        self.puts: list[tuple[str, bytes]] = []
        worker.dump_yaml = lambda data, cfg: json.dumps(data, default=str)
        worker.put_file = lambda url, path, ct: self.puts.append((url, read(path)))

    def tearDown(self):
        worker.dump_yaml, worker.put_file = self._saved
        for k in ("FAKE_FORM", "FAKE_STAMP_FAIL", "FAKE_SUPERSEDED_FAIL"):
            os.environ.pop(k, None)
        shutil.rmtree(self.dir, ignore_errors=True)

    def stamps(self) -> list[dict]:
        p = os.path.join(self.drawset_dir, "stamps.jsonl")
        if not os.path.exists(p):
            return []
        with open(p, encoding="utf-8") as f:
            return [json.loads(l) for l in f if l.strip()]

    def put(self, name: str) -> bytes:
        return [d for u, d in self.puts if u.endswith("/" + name)][-1]


class StampAtRender(Base):
    """Modes issue and iterate: the stamp step between verify and upload."""

    def job(self, **over) -> dict:
        j = {"id": "aaaaaaaa-2222-3333-4444-555555555555", "mode": "issue", "spec": "flat_panel",
             "spec_body": SPEC_BODY, "spec_body_sha256": worker.sha256_text(SPEC_BODY), "spec_patch": None,
             "title_block": {"drawing_number": "RR-D-12", "issue": "B", "title": "Side Panel Left"},
             "step_url": "file://" + self.step, "step_file_name": "part.step", "cad_sha256": worker.sha256_of(self.step),
             "drawing_id": "D1", "stamp": dict(FACTS)}
        j.update(over)
        return j

    def go(self, **over) -> FakePortal:
        p = FakePortal()
        worker.run_job(self.job(**over), p, self.cfg)
        return p

    def test_issue_is_stamped_draft_and_stores_the_stamped_copy(self):
        os.environ["FAKE_FORM"] = "2"
        p = self.go()
        self.assertEqual(p.steps(), [("download", "running"), ("download", "passed"), ("render", "running"), ("render", "passed"),
                                     ("verify", "running"), ("verify", "passed"), ("stamp", "running"), ("stamp", "passed"),
                                     ("upload", "running"), ("upload", "passed")])
        [s] = self.stamps()
        self.assertEqual(s["stamp"], {"status": "draft", "approved": None, **FACTS, "dl_sha8": "d8471e84"})
        fin = p.finish()
        self.assertNotIn("error", fin)
        r = fin["result"]
        # the stored file (docUploadUrl) is the stamped copy; the clean PDF is artifacts.pdf, the copy artifacts.pdf_draft
        stored = self.put("doc")
        self.assertTrue(stored.endswith(b"stamped draft"))
        self.assertEqual(fin["sha256"], sha(stored))
        self.assertEqual(r["pdf_clean_sha256"], sha(b"%PDF-1.4 /Type /Page clean"))
        self.assertEqual(self.put("RR-D-12 Issue B.pdf"), b"%PDF-1.4 /Type /Page clean")
        self.assertTrue(self.put("RR-D-12 Issue B.draft.pdf").endswith(b"stamped draft"))
        self.assertTrue(r["artifacts"]["pdf_draft"].endswith("/RR-D-12 Issue B.draft.pdf"))
        self.assertTrue(r["artifacts"]["pdf"].endswith("/RR-D-12 Issue B.pdf"))
        self.assertEqual(r["title_block_form"], 2)
        self.assertEqual(r["stamp"], {"approved": None, **FACTS, "dl_sha8": "d8471e84"}, "exactly what was stamped, minus status")
        self.assertEqual(fin["storage_path"], "docs/RR-D-12 Issue B.pdf")

    def test_iterate_points_storage_path_at_the_stamped_copy(self):
        os.environ["FAKE_FORM"] = "2"
        p = self.go(mode="iterate", spec_patch=None)
        fin = p.finish()
        self.assertNotIn("docUploadUrl", p.actions())
        self.assertEqual(fin["storage_path"], fin["result"]["artifacts"]["pdf_draft"])
        self.assertEqual(fin["sha256"], sha(self.put("RR-D-12 Issue B.draft.pdf")))

    def test_form_1_engine_skips_the_stamp_and_changes_nothing(self):
        p = self.go()
        self.assertIn(("stamp", "skipped"), p.steps())
        self.assertEqual(self.stamps(), [])
        fin = p.finish()
        for k in ("title_block_form", "stamp", "pdf_clean_sha256"):
            self.assertNotIn(k, fin["result"])
        self.assertNotIn("pdf_draft", fin["result"]["artifacts"])
        self.assertEqual(fin["sha256"], sha(b"%PDF-1.4 /Type /Page clean"))
        skipped = [k for a, k in p.calls if a == "reportDrawingRenderStep" and k["key"] == "stamp" and k["status"] == "skipped"][0]
        self.assertEqual(skipped["detail"], "not stamped: the engine drew title-block form 1")

    def test_a_portal_without_facts_skips_the_stamp(self):
        os.environ["FAKE_FORM"] = "2"
        job = self.job()
        del job["stamp"]
        p = FakePortal()
        worker.run_job(job, p, self.cfg)
        self.assertIn(("stamp", "skipped"), p.steps())
        self.assertNotIn("stamp", p.finish()["result"])

    def test_a_stamp_refusal_fails_the_job_with_its_words(self):
        os.environ["FAKE_FORM"] = "2"
        os.environ["FAKE_STAMP_FAIL"] = 'stamp: the Article no. cell cannot hold "X"'
        p = self.go()
        self.assertEqual(p.finish()["error"], 'stamp: the Article no. cell cannot hold "X"')
        self.assertNotIn(("upload", "running"), p.steps())

    def test_render_files_name_the_stamp_and_the_form(self):
        self.assertIn("title_form.py", worker.RENDER_FILES)
        self.assertIn("drawstamp.py", worker.RENDER_FILES)


class ReleaseJob(Base):
    """Mode release: download the clean PDF, stamp released (and SUPERSEDED), upload both, finish."""

    def setUp(self):
        super().setUp()
        self.clean = os.path.join(self.dir, "clean.pdf")
        with open(self.clean, "wb") as f:
            f.write(b"%PDF-1.4 clean of B")
        self.prior = os.path.join(self.dir, "prior.pdf")
        with open(self.prior, "wb") as f:
            f.write(b"%PDF-1.4 released A")

    def job(self, supersede=True, **over) -> dict:
        frozen = {"approved": None, **FACTS, "dl_sha8": "d8471e84"}
        j = {"id": "bbbbbbbb-2222-3333-4444-555555555555", "mode": "release", "job_id": "bbbbbbbb-2222-3333-4444-555555555555",
             "drawing_id": "D1", "revision_id": "R2", "issue": "B", "file_name": "RR-D-12 Issue B.pdf",
             "base": {"url": "file://" + self.clean, "sha256": worker.sha256_of(self.clean)},
             "stamp": {**frozen, "status": "released", "approved": dict(APPROVED)},
             "supersede": {"revision_id": "R1", "issue": "A", "url": "file://" + self.prior, "sha256": worker.sha256_of(self.prior),
                           "file_name": "RR-D-12 Issue A SUPERSEDED.pdf"} if supersede else None}
        j.update(over)
        return j

    def test_release_stamps_the_frozen_facts_plus_approved_and_supersedes_a_copy(self):
        p = FakePortal()
        worker.run_job(self.job(), p, self.cfg)
        self.assertEqual(p.steps(), [("download", "running"), ("download", "passed"), ("stamp", "running"), ("stamp", "passed"),
                                     ("upload", "running"), ("upload", "passed")])
        released, superseded = self.stamps()
        self.assertEqual(released["stamp"], {"status": "released", "approved": APPROVED, **FACTS, "dl_sha8": "d8471e84"})
        self.assertEqual(released["in_sha"], worker.sha256_of(self.clean), "the clean PDF of the render, never the DRAFT copy")
        self.assertEqual(superseded["stamp"], {"status": "superseded"})
        self.assertEqual(read(self.prior), b"%PDF-1.4 released A", "the released file of A is never rewritten")
        fin = p.finish()
        self.assertEqual(fin["mode"], "release")
        r = fin["result"]
        self.assertEqual(sorted(r), ["drawset_version", "released", "superseded"])
        self.assertEqual(r["released"]["file_name"], "RR-D-12 Issue B.pdf")
        self.assertEqual(r["released"]["storage_path"], "drawings/D1/renders/%s/RR-D-12 Issue B.pdf" % self.job()["id"])
        self.assertEqual(r["released"]["sha256"], sha(b"%PDF-1.4 clean of B stamped released"))
        self.assertEqual(r["superseded"]["file_name"], "RR-D-12 Issue A SUPERSEDED.pdf")
        self.assertEqual(r["superseded"]["sha256"], sha(b"%PDF-1.4 released A stamped superseded"))
        self.assertNotIn("docUploadUrl", p.actions(), "a release uploads under its own renders/ folder only")

    def test_no_prior_issue_is_a_null_superseded(self):
        p = FakePortal()
        worker.run_job(self.job(supersede=False), p, self.cfg)
        self.assertEqual(len(self.stamps()), 1)
        self.assertIsNone(p.finish()["result"]["superseded"])

    def test_a_clean_pdf_that_moved_fails_by_name(self):
        p = FakePortal()
        worker.run_job(self.job(base={"url": "file://" + self.clean, "sha256": "0" * 64}), p, self.cfg)
        self.assertEqual(p.finish()["error"], "the issue's clean PDF differs from its render")
        self.assertEqual(self.stamps(), [])

    def test_a_superseded_file_that_moved_fails_by_name(self):
        j = self.job()
        j["supersede"]["sha256"] = "1" * 64
        p = FakePortal()
        worker.run_job(j, p, self.cfg)
        self.assertEqual(p.finish()["error"], "the superseded issue's file differs from its record")

    def test_release_without_its_stamp_is_refused_at_claim(self):
        p = FakePortal()
        worker.run_job(self.job(stamp={"status": "released", "approved": None}), p, self.cfg)
        self.assertEqual(p.actions(), ["finishDrawingRender"])
        self.assertEqual(p.finish()["error"], "Release needs its stamp")

    def test_a_stamp_refusal_fails_the_release_with_its_words(self):
        os.environ["FAKE_STAMP_FAIL"] = 'stamp: the Approved cell cannot hold "X"'
        p = FakePortal()
        worker.run_job(self.job(), p, self.cfg)
        self.assertEqual(p.finish()["error"], 'stamp: the Approved cell cannot hold "X"')
        self.assertNotIn(("upload", "running"), p.steps())

    def test_a_prior_file_the_stamp_cannot_read_does_not_hold_the_release(self):
        # A hand-uploaded prior the stamp refuses (unreadable, encrypted): the release goes on, unmarked prior.
        os.environ["FAKE_SUPERSEDED_FAIL"] = "stamp: cannot read the PDF (x)"
        p = FakePortal()
        worker.run_job(self.job(), p, self.cfg)
        self.assertNotIn("error", p.finish())
        r = p.finish()["result"]
        self.assertEqual(r["released"]["file_name"], "RR-D-12 Issue B.pdf")
        self.assertIsNone(r["superseded"])
        self.assertEqual(r["superseded_error"], "stamp: cannot read the PDF (x)")
        self.assertEqual([u.rsplit("/", 1)[-1] for u, _ in self.puts], ["RR-D-12 Issue B.pdf"])

    def test_supersede_only_marks_the_replaced_issue_alone(self):
        # A flip released a hand upload over a stamped issue: only that issue's SUPERSEDED copy is made.
        p = FakePortal()
        worker.run_job(self.job(supersede_only=True, base=None, stamp=None, file_name=None), p, self.cfg)
        self.assertEqual(p.steps(), [("download", "running"), ("download", "passed"), ("stamp", "running"), ("stamp", "passed"),
                                     ("upload", "running"), ("upload", "passed")])
        (only,) = self.stamps()
        self.assertEqual(only["stamp"], {"status": "superseded"})
        r = p.finish()["result"]
        self.assertIsNone(r["released"])
        self.assertEqual(r["superseded"]["file_name"], "RR-D-12 Issue A SUPERSEDED.pdf")
        self.assertEqual(r["superseded"]["sha256"], sha(b"%PDF-1.4 released A stamped superseded"))
        self.assertEqual(read(self.prior), b"%PDF-1.4 released A")

    def test_supersede_only_needs_its_file_and_fails_on_a_refusal(self):
        p = FakePortal()
        worker.run_job(self.job(supersede=False, supersede_only=True, base=None, stamp=None, file_name=None), p, self.cfg)
        self.assertEqual(p.finish()["error"], "Release's superseded issue has no file")
        os.environ["FAKE_SUPERSEDED_FAIL"] = "stamp: cannot read the PDF (x)"
        p = FakePortal()
        worker.run_job(self.job(supersede_only=True, base=None, stamp=None, file_name=None), p, self.cfg)
        self.assertEqual(p.finish()["error"], "stamp: cannot read the PDF (x)")


if __name__ == "__main__":
    unittest.main(verbosity=1)
