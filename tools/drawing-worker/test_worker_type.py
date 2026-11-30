#!/usr/bin/env python3
"""A sandbox's own render through the worker with the REAL engine (docs/DRAWING_TEMPLATES.md §4.4, §5.3; phase 5).

    python3 tools/drawing-worker/test_worker_type.py

The portal is a recorder and the STEP a file:// URL (test_worker_sandbox's FakePortal); drawset.py is the one in
the drawset folder, run with the drawing venv exactly as the live worker runs it, with the type body the poll
would carry (a canonical JSON string and its sha256). Skipped when the venv, drawset.py, the seed type body or a
STEP is not on this machine. Four renders, about a minute.

What is asserted is what a rule draws and says (counts, words, the verdict), never a hash of the Base: the live
worker's mirror may rewrite specs/flat_panel.yaml at any time, and the Base body is read from that file here.
Nothing is written into the drawset folder: every file goes to a temp folder, removed afterwards.
"""
from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import worker  # noqa: E402
from test_worker_sandbox import FakePortal  # noqa: E402

# the engine folder: VALCYRA_DRAWSET_DIR when set (a scratch engine under test), else the live one
DRAWSET = os.environ.get("VALCYRA_DRAWSET_DIR") or worker.DEFAULTS["drawset_dir"]
VENV = worker.DEFAULTS["python"]
BASE_SPEC = os.path.join(DRAWSET, "specs", "flat_panel.yaml")
SEED = os.path.join(DRAWSET, "proofs", "types", "side_panel_seed.json")
LEFT_B = os.path.join(DRAWSET, "step", "VALCYRA_RevB_Side_Panel_Left_RR-202609-G26N4P8A.step")
SHARED_F = os.path.join(DRAWSET, "step", "VALCYRA_RevF_Side_Panel_Shared_RR-202609-53YLCR7D.step")
NEEDED = [VENV, os.path.join(DRAWSET, "drawset.py"), BASE_SPEC, SEED, LEFT_B, SHARED_F]
# What a new sandbox holds before any rule (template-rules-core emptyRuleBody), as the portal's canonical JSON.
EMPTY_BODY = '{"edges":{"bottom":{"test":"as_modelled"},"front":{"test":"as_modelled"},"inside":{"test":"most_blind"}},"rules":[]}'


def canonical(obj) -> str:
    """Sorted keys, no whitespace, UTF-8 as it is: the shape of the portal's canonicalJson."""
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


@unittest.skipUnless(all(os.path.exists(p) for p in NEEDED), "drawing venv, drawset.py, the seed type body or a STEP is not on this machine")
class RealTypeRenderTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cfg = dict(worker.DEFAULTS, drawset_dir=DRAWSET, python=VENV)
        # the Base body as the portal would hold it: the parsed YAML as a canonical JSON string
        cls.spec_body = canonical(worker.jsonable(worker.load_yaml(BASE_SPEC, cls.cfg)))
        with open(SEED, encoding="utf-8") as f:
            cls.seed = json.load(f)

    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="worker-type-real-")
        self._saved = (worker.put_file, worker.tempfile.mkdtemp)
        self.puts: list[str] = []
        worker.put_file = lambda url, path, ct: self.puts.append(os.path.basename(path))
        real = self._saved[1]
        self.made: list[str] = []

        def mkdtemp(prefix=""):
            d = real(prefix=prefix, dir=self.dir)
            self.made.append(d)
            return d
        worker.tempfile.mkdtemp = mkdtemp
        self.specs_before = sorted(os.listdir(worker.specs_dir(self.cfg)))

    def tearDown(self):
        worker.put_file, worker.tempfile.mkdtemp = self._saved
        self.assertEqual(sorted(os.listdir(worker.specs_dir(self.cfg))), self.specs_before, "nothing was written to specs/")
        shutil.rmtree(self.dir, ignore_errors=True)

    def render(self, step: str, type_body: str, title: str) -> FakePortal:
        p = FakePortal()
        worker.run_job({
            "id": "99999999-aaaa-bbbb-cccc-000000000001", "mode": "sandbox", "purpose": "try", "template_item_id": "ITEM",
            "spec": "flat_panel", "spec_body": self.spec_body, "spec_body_sha256": worker.sha256_text(self.spec_body),
            "spec_patch": None, "patch_sha256": None,
            "type_body": type_body, "type_body_sha256": worker.sha256_text(type_body),
            "title_block": {"drawing_number": "SANDBOX", "issue": "S", "title": title, "cad_revision": "B"},
            "step_url": "file://" + step, "step_file_name": os.path.basename(step), "cad_sha256": worker.sha256_of(step),
            "drawing_id": None, "issue": None, "png": True}, p, self.cfg)
        return p

    def test_seed_on_left_rev_b_draws_what_the_catch_counts(self):
        body = canonical(self.seed)
        p = self.render(LEFT_B, body, "Side Panel Left")
        fin = p.finish()
        self.assertNotIn("error", fin)
        r = fin["result"]
        self.assertEqual([x["count"] for x in r["rules"]], [8, 9, 9, 4, 3, 1, 2])
        self.assertEqual([x["name"] for x in r["rules"]][:2], ["Pin pairs, front", "Shelf supports, front"])
        self.assertEqual(r["base_default"], 19)
        self.assertEqual(len(r["artifacts"]["pngs"]), 3)
        self.assertIs(r["verify_ok"], True)
        self.assertEqual(r["type_body_sha256"], worker.sha256_text(body), "the engine drew the string the poll carried")
        self.assertEqual(r["rule_findings"], [])
        self.assertEqual(r["edges"]["reads"]["inside"], "most blind holes · 48 / 0")
        self.assertEqual(r["pages"], 3)
        self.assertEqual(p.steps()[-1], ("upload", "passed"))
        self.assertIn("sandbox.pdf", [k["file_name"] for a, k in p.calls if a == "drawingRenderUploadUrl"])

    def test_seed_on_shared_rev_f_fails_by_name_with_no_upload(self):
        p = self.render(SHARED_F, canonical(self.seed), "Side Panel Shared")
        fin = p.finish()
        self.assertNotIn("error", fin)
        r = fin["result"]
        self.assertEqual(r["failure"], "cannot tell the inside face: 40 / 38")
        self.assertEqual(r["failure_kind"], "edges")
        self.assertIsNone(r["artifacts"])
        self.assertIs(r["verify_ok"], False)
        self.assertEqual(r["type_body_sha256"], worker.sha256_text(canonical(self.seed)))
        self.assertNotIn("drawingRenderUploadUrl", p.actions())
        self.assertEqual(self.puts, [])
        self.assertNotIn("storage_path", fin)
        self.assertEqual(p.steps()[-3:], [("render", "failed"), ("verify", "skipped"), ("upload", "skipped")])

    def test_at_least_not_met_is_a_failed_verify_with_the_rule_named_and_the_sheets_uploaded(self):
        seed = json.loads(json.dumps(self.seed))
        self.assertEqual(seed["rules"][0]["name"], "Pin pairs, front")
        seed["rules"][0]["at_least"] = 99
        p = self.render(LEFT_B, canonical(seed), "Side Panel Left")
        fin = p.finish()
        self.assertNotIn("error", fin)
        r = fin["result"]
        self.assertIs(r["verify_ok"], False)
        self.assertIn("Pin pairs, front: found 8, at least 99", r["rule_findings"])
        failed = [k for a, k in p.calls if a == "reportDrawingRenderStep" and k["key"] == "verify" and k["status"] == "failed"][0]
        self.assertEqual(failed["detail"], "Pin pairs, front: found 8, at least 99")
        self.assertEqual(len(r["artifacts"]["pngs"]), 3)
        self.assertEqual(p.steps()[-1], ("upload", "passed"))

    def test_the_empty_sandbox_body_is_a_result(self):
        # A new sandbox states the default edge tests and no rule. What the engine does with that is recorded
        # (printed), not prescribed: the contract only requires that it is a result and never a job error.
        p = self.render(LEFT_B, EMPTY_BODY, "Side Panel Left")
        fin = p.finish()
        self.assertNotIn("error", fin, "the empty sandbox body must be a result")
        r = fin["result"]
        self.assertEqual(r["type_body_sha256"], worker.sha256_text(EMPTY_BODY))
        if r.get("failure"):
            outcome = "named failure (%s): %s" % (r.get("failure_kind"), r["failure"])
            self.assertIsNone(r["artifacts"])
        else:
            outcome = "drawn · verify_ok %s · %d rules · base default %s · %d pages · %d PNGs · layout %s · findings %s · edges %s" % (
                r["verify_ok"], len(r.get("rules") or []), r.get("base_default"), r["pages"], len(r["artifacts"]["pngs"]),
                "composed" if r.get("layout") else "not composed", r.get("rule_findings"), (r.get("edges") or {}).get("reads"))
            self.assertTrue(r["artifacts"]["pngs"])
        sys.stderr.write("\nEMPTY SANDBOX BODY on Side Panel Left Rev B: %s\n" % outcome)


if __name__ == "__main__":
    unittest.main(verbosity=2)
