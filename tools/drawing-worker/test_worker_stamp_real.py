#!/usr/bin/env python3
"""Release facts on paper through the worker with the REAL engine (DRAWING_CONTROLS.md §5 step 3, STEP3 §8.6).

    VALCYRA_DRAWSET_DIR=<scratch engine> python3 tools/drawing-worker/test_worker_stamp_real.py

The portal is a recorder and every file a file:// URL; drawset.py and drawstamp.py are the ones in the engine
folder (VALCYRA_DRAWSET_DIR when set, else the live one), run with the drawing venv as the live worker runs them.
Skipped when the venv, the engine's drawset.py, title_form.py or drawstamp.py, the Base spec or the STEP is not
there, or when segno (drawstamp's QR library, a new dependency) is not installed in the venv.

One real render of Side Panel Left Rev B on the Base, stamped DRAFT; then a release from that render's clean PDF,
stamped with Approved and no watermark. The PDF text is read with PyMuPDF in the venv.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import worker  # noqa: E402
from test_worker_release import FakePortal  # noqa: E402

DRAWSET = os.environ.get("VALCYRA_DRAWSET_DIR") or worker.DEFAULTS["drawset_dir"]
VENV = worker.DEFAULTS["python"]
BASE_SPEC = os.path.join(DRAWSET, "specs", "flat_panel.yaml")
LEFT_B = os.path.join(DRAWSET, "step", "VALCYRA_RevB_Side_Panel_Left_RR-202609-G26N4P8A.step")
NEEDED = [VENV, os.path.join(DRAWSET, "drawset.py"), os.path.join(DRAWSET, "title_form.py"),
          os.path.join(DRAWSET, "drawstamp.py"), BASE_SPEC, LEFT_B]
FACTS = {"article": "RR-202609-G26N4P8A", "hand": "left", "twin": "RR-D-13", "why": "Move the pin row 32 up",
         "why_more": 1, "url": "https://engineeringcompliance.netlify.app/?d=00000000-0000-4000-8000-0000000000d1&i=B"}
APPROVED = {"name": "Test Person", "date": "2026-11-30"}


def venv_has(module: str) -> bool:
    if not os.path.exists(VENV):
        return False
    return subprocess.run([VENV, "-c", "import %s" % module], capture_output=True).returncode == 0


def pdf_text(path: str) -> str:
    code = "import sys, fitz\nd = fitz.open(sys.argv[1])\nprint('\\n'.join(p.get_text('text') for p in d))"
    return subprocess.run([VENV, "-c", code, path], capture_output=True, text=True, check=True).stdout


READY = all(os.path.exists(p) for p in NEEDED) and venv_has("segno") and venv_has("fitz")


@unittest.skipUnless(READY, "the drawing venv (with segno and PyMuPDF), the engine's drawstamp.py / title_form.py, the Base or the STEP is not on this machine")
class RealStampTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cfg = dict(worker.DEFAULTS, drawset_dir=DRAWSET, python=VENV)
        cls.spec_body = json.dumps(worker.jsonable(worker.load_yaml(BASE_SPEC, cls.cfg)), sort_keys=True,
                                   separators=(",", ":"), ensure_ascii=False)
        cls.dir = tempfile.mkdtemp(prefix="worker-stamp-real-")
        cls.uploads = os.path.join(cls.dir, "uploads")
        os.makedirs(cls.uploads)
        cls._saved = worker.put_file
        worker.put_file = lambda url, path, ct: shutil.copyfile(path, os.path.join(cls.uploads, url.rsplit("/", 1)[-1]))
        cls.render = FakePortal()
        worker.run_job({
            "id": "99999999-aaaa-bbbb-cccc-0000000000b1", "mode": "issue", "spec": "flat_panel",
            "spec_body": cls.spec_body, "spec_body_sha256": worker.sha256_text(cls.spec_body), "spec_patch": None,
            "title_block": {"drawing_number": "RR-D-12", "issue": "B", "title": "Side Panel Left", "cad_revision": "B",
                            "part_number": FACTS["article"], "part_name": "Side Panel Left"},
            "step_url": "file://" + LEFT_B, "step_file_name": os.path.basename(LEFT_B), "cad_sha256": worker.sha256_of(LEFT_B),
            "drawing_id": "00000000-0000-4000-8000-0000000000d1", "png": True, "stamp": dict(FACTS)}, cls.render, cls.cfg)
        # kept apart: the release below uploads a file of the same name
        cls.clean = os.path.join(cls.dir, "clean_B.pdf")
        cls.draft = os.path.join(cls.dir, "draft_B.pdf")
        for src, dst in (("RR-D-12 Issue B.pdf", cls.clean), ("RR-D-12 Issue B.draft.pdf", cls.draft)):
            if os.path.exists(os.path.join(cls.uploads, src)):
                shutil.copyfile(os.path.join(cls.uploads, src), dst)

    @classmethod
    def tearDownClass(cls):
        worker.put_file = cls._saved
        shutil.rmtree(cls.dir, ignore_errors=True)

    def test_render_stamps_draft_with_the_facts(self):
        fin = self.render.finish()
        self.assertNotIn("error", fin, fin.get("error"))
        r = fin["result"]
        self.assertEqual(r["title_block_form"], 2)
        self.assertIn(("stamp", "passed"), self.render.steps())
        draft = pdf_text(self.draft)
        clean = pdf_text(self.clean)
        for s in ("DRAFT", FACTS["article"], "Left, mirror RR-D-13", "Why: Move the pin row 32 up (+1 earlier)",
                  "dl " + r["dimension_list_sha256"][:8]):
            self.assertIn(s, draft)
        self.assertNotIn("DRAFT", clean, "the clean PDF stays clean")
        for s in ("Article no.", "Approved", "Hand", "STEP is the CNC master, PDF the contract"):
            self.assertIn(s, clean, "title-block form 2")

    def test_release_from_the_clean_pdf_prints_approved_and_no_draft(self):
        r = self.render.finish()["result"]
        clean = self.clean
        self.assertEqual(worker.sha256_of(clean), r["pdf_clean_sha256"])
        p = FakePortal()
        worker.run_job({
            "id": "99999999-aaaa-bbbb-cccc-0000000000b2", "mode": "release", "drawing_id": "D1", "revision_id": "R2",
            "issue": "B", "file_name": "RR-D-12 Issue B.pdf",
            "base": {"url": "file://" + clean, "sha256": r["pdf_clean_sha256"]},
            "stamp": {**r["stamp"], "status": "released", "approved": dict(APPROVED)}, "supersede": None}, p, self.cfg)
        fin = p.finish()
        self.assertNotIn("error", fin, fin.get("error"))
        released = os.path.join(self.uploads, "RR-D-12 Issue B.pdf")     # the release's upload under its own job folder
        text = pdf_text(released)
        self.assertIn("Test Person, 2026-11-30", text)
        self.assertNotIn("DRAFT", text)
        self.assertIn(FACTS["article"], text, "the facts frozen at render")


if __name__ == "__main__":
    unittest.main(verbosity=1)
