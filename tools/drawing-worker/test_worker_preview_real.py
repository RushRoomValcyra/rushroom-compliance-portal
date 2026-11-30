#!/usr/bin/env python3
"""A preview row through the worker with the REAL engine and the real pixel compare (docs/DRAWING_TEMPLATES.md §5.3; phase 6).

    python3 tools/drawing-worker/test_worker_preview_real.py

The portal is a recorder (test_worker_preview's FakePortal: answers built from the phase-6 contract) and the STEP a
file:// URL; drawset.py is the one in the drawset folder, run with the drawing venv exactly as the live worker runs it;
sheets_identical is the worker's own (numpy + PIL in the venv). Skipped when the venv, drawset.py, a type body or a STEP
is not on this machine. Nine renders, about three minutes.

What is asserted is what the two sides say about each other (equal lists, equal sheets outside the title block, the
rows that differ), never a hash of the Base: the live worker's mirror may rewrite specs/flat_panel.yaml at any time,
and the Base body is read from that file here. Nothing is written into the drawset folder: every file goes to a temp
folder, removed afterwards.

(d) is M3 offline, and it records a FINDING rather than the wished result: a type seeded from the left patch does not
read "No difference" on Side Panel Left, because composing Base + type itself moves ten rows (see the test).
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import worker  # noqa: E402
from test_worker_preview import FakePortal  # noqa: E402

# the engine folder: VALCYRA_DRAWSET_DIR when set (a scratch engine under test), else the live one
DRAWSET = os.environ.get("VALCYRA_DRAWSET_DIR") or worker.DEFAULTS["drawset_dir"]
VENV = worker.DEFAULTS["python"]
BASE_SPEC = os.path.join(DRAWSET, "specs", "flat_panel.yaml")
LEFT_PATCH = os.path.join(DRAWSET, "specs", "side_panel_left.patch.json")
SEED = os.path.join(DRAWSET, "proofs", "types", "side_panel_seed.json")
TWO_DATUMS = os.path.join(DRAWSET, "proofs", "types", "side_panel_two_datums.json")
SEED_FROM_LEFT = os.path.join(HERE, "fixtures", "seed_from_left_patch.json")
LEFT_B = os.path.join(DRAWSET, "step", "VALCYRA_RevB_Side_Panel_Left_RR-202609-G26N4P8A.step")
SHARED_F = os.path.join(DRAWSET, "step", "VALCYRA_RevF_Side_Panel_Shared_RR-202609-53YLCR7D.step")
NEEDED = [VENV, os.path.join(DRAWSET, "drawset.py"), BASE_SPEC, LEFT_PATCH, SEED, TWO_DATUMS, SEED_FROM_LEFT, LEFT_B, SHARED_F]
# What a new sandbox holds before any rule (template-rules-core emptyRuleBody), as the portal's canonical JSON.
EMPTY_BODY = '{"edges":{"bottom":{"test":"as_modelled"},"front":{"test":"as_modelled"},"inside":{"test":"most_blind"}},"rules":[]}'
HASHED = ("sheet", "feature", "kind", "value", "text", "tol", "view")      # drawset.HASHED: the fields the list's sha covers
NUMBER = "RR-D-202611-X4VLYLQY"


def canonical(obj) -> str:
    """Sorted keys, no whitespace, UTF-8 as it is: the shape of the portal's canonicalJson."""
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def row_key(r: dict) -> tuple:
    return tuple(json.dumps(r.get(k), sort_keys=True) for k in HASHED)


def differing(before: list, after: list) -> tuple[list, list]:
    """(rows only in before, rows only in after) over the hashed fields, as multisets."""
    b, a = [row_key(r) for r in before], [row_key(r) for r in after]
    only_b, rest = [], list(a)
    for k in b:
        if k in rest:
            rest.remove(k)
        else:
            only_b.append(k)
    return ([dict(zip(HASHED, map(json.loads, k))) for k in only_b], [dict(zip(HASHED, map(json.loads, k))) for k in rest])


@unittest.skipUnless(all(os.path.exists(p) for p in NEEDED), "drawing venv, drawset.py, a type body, the left patch or a STEP is not on this machine")
class RealPreviewTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cfg = dict(worker.DEFAULTS, drawset_dir=DRAWSET, python=VENV)
        # the Base body as the portal would hold it: the parsed YAML as a canonical JSON string
        cls.base = canonical(worker.jsonable(worker.load_yaml(BASE_SPEC, cls.cfg)))
        with open(LEFT_PATCH, encoding="utf-8") as f:
            cls.patch = canonical(json.load(f))

    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="worker-preview-real-")
        self.kept = os.path.join(self.dir, "uploaded")
        os.makedirs(self.kept)
        self._saved = (worker.put_file, worker.tempfile.mkdtemp)
        # what the worker uploads is kept under the name it was uploaded as
        worker.put_file = lambda url, path, ct: shutil.copyfile(path, os.path.join(self.kept, url.rsplit("/", 1)[-1]))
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

    def side(self, type_body, template, number=NUMBER, issue="B") -> dict:
        tb = {"drawing_number": number, "issue": issue, "title": "Side Panel Left", "cad_revision": "B", "date": "2026-11-28"}
        if template:
            tb["template"] = template
        return {"spec_body": self.base, "spec_body_sha256": worker.sha256_text(self.base), "type_body": type_body,
                "type_body_sha256": worker.sha256_text(type_body) if type_body is not None else None, "title_block": tb}

    def preview(self, step: str, before, candidate, patch=True) -> tuple[FakePortal, dict]:
        p = FakePortal()
        text = self.patch if patch else None
        worker.run_job({
            "id": "99999999-aaaa-bbbb-cccc-000000000006", "mode": "preview", "purpose": "preview", "template_item_id": "ITEM",
            "spec": "flat_panel", "spec_patch": text, "patch_sha256": worker.sha256_text(text) if text else None,
            "before": before, "candidate": candidate,
            "spec_body": candidate["spec_body"], "spec_body_sha256": candidate["spec_body_sha256"],
            "type_body": candidate["type_body"], "type_body_sha256": candidate["type_body_sha256"],
            "title_block": candidate["title_block"],
            "step_url": "file://" + step, "step_file_name": os.path.basename(step), "cad_sha256": worker.sha256_of(step),
            "drawing_id": None, "issue": None, "png": True}, p, self.cfg)
        fin = p.finish()
        self.assertNotIn("error", fin, "a preview is a result")
        return p, fin["result"]

    def rows(self, name: str) -> list:
        with open(os.path.join(self.kept, name), encoding="utf-8") as f:
            return json.load(f)

    def pdf_text(self) -> list[str]:
        """The text of every page of the uploaded candidate PDF (pymupdf in the drawing venv)."""
        code = ("import json, sys, warnings\nwarnings.simplefilter('ignore')\nimport pymupdf\n"
                "sys.stdout.write(json.dumps([p.get_text() for p in pymupdf.open(sys.argv[1])]))\n")
        r = subprocess.run([VENV, "-c", code, os.path.join(self.kept, "preview.pdf")], capture_output=True, text=True, timeout=60)
        self.assertEqual(r.returncode, 0, r.stderr)
        return json.loads(r.stdout)

    # (a) and (e): the same rules on both sides, another title block line
    def test_a_title_line_alone_is_no_difference_and_differs_only_inside_the_title_block(self):
        p, r = self.preview(LEFT_B, self.side(None, None), self.side(None, "Side panel v2 · Base v3"))
        self.assertEqual(r["before"]["dimension_list_sha256"], r["candidate"]["dimension_list_sha256"], "the list names no title")
        self.assertIs(r["sheets_identical"], True)
        self.assertIs(r["geometry_same"], True)
        self.assertEqual(len(r["sheets_compare"]), 3)
        for s in r["sheets_compare"]:
            self.assertEqual(s["differing_px"], 0, "nothing differs outside the rectangle")
            self.assertGreater(s["masked_px"], 0, "the line is drawn, inside the rectangle, on every sheet")
        self.assertIs(r["verify_ok"], True)
        self.assertEqual([r["before"]["exit"], r["candidate"]["exit"]], [0, 0])
        self.assertEqual([r["before"]["sheets"], r["candidate"]["sheets"]], [3, 3])
        self.assertEqual(r["before"]["n"], r["candidate"]["n"])
        self.assertEqual(r["candidate"]["n"], len(self.rows("dimensions.json")), "n is the number of rows of the list")
        self.assertEqual(self.rows("before_dimensions.json"), self.rows("dimensions.json"))
        self.assertIsNone(r["candidate"]["type_body_sha256"])
        self.assertEqual(r["candidate"]["patch_sha256"], worker.sha256_text(self.patch))
        self.assertEqual(sorted(os.listdir(self.kept)), sorted(
            ["preview.pdf", "dimensions.json", "entities.json", "before_dimensions.json"]
            + ["%s_s%d.png" % (NUMBER, n) for n in (1, 2, 3)] + ["before_%s_s%d.png" % (NUMBER, n) for n in (1, 2, 3)]))
        # (e) the sheet names the template it was drawn with: under the CAD line of the title block, on every sheet.
        # The contract looked for it in entities.json; that sidecar holds dimension texts only, so the PDF's text is read.
        pages = self.pdf_text()
        self.assertEqual(len(pages), 3)
        for text in pages:
            self.assertRegex(text, r"From CAD Rev B · [0-9a-f]{8}\nSide panel v2 · Base v3\nRendered by drawset\n2026-11-28")
        self.assertNotIn("Base v3", json.dumps(self.rows("entities.json"), ensure_ascii=False))
        self.assertEqual(p.steps()[-1], ("upload", "passed"))
        self.assertRegex(p.step("verify")["detail"], r"^PASS · dimension list [0-9a-f]{8} \(as the current\) · sheets identical · 3 PNG$")

    # A Base change to the general tolerance moves nothing but one cell of the title block: it is a difference.
    def test_a_general_tolerance_alone_is_a_difference(self):
        body = json.loads(self.base)
        self.assertNotEqual((body.get("tolerances") or {}).get("general"), "ISO 2768-f")
        body.setdefault("tolerances", {})["general"] = "ISO 2768-f"
        cand = self.side(None, "Base v4")
        cand["spec_body"] = canonical(body)
        cand["spec_body_sha256"] = worker.sha256_text(cand["spec_body"])
        p, r = self.preview(LEFT_B, self.side(None, "Base v3"), cand)
        self.assertEqual(r["before"]["dimension_list_sha256"], r["candidate"]["dimension_list_sha256"], "the list holds no general tolerance")
        self.assertIs(r["sheets_identical"], False, "the sheet states another general tolerance")
        for s in r["sheets_compare"]:
            self.assertGreater(s["differing_px"], 0, "on every sheet, outside the change column")

    # the copy of the title block's place in worker._SHEETS_COMPARE against the engine that draws it
    def test_the_mask_is_the_engines_title_block(self):
        with open(os.path.join(DRAWSET, "drawset.py"), encoding="utf-8") as f:
            src = f.read()
        block = src[src.index("def title_block("):]
        block = block[:block.index("\ndef ", 10)]
        # form 2 (DRAWING_CONTROLS step 3): the lines live in title_form.frame, which drawset and drawstamp both read
        self.assertIn("title_form.frame(W)", block, "drawset draws the box from title_form.frame")
        sys.path.insert(0, DRAWSET)
        try:
            import title_form
        finally:
            sys.path.remove(DRAWSET)
        f = title_form.frame(420.0)
        self.assertEqual((f["x1"], f["x0"], f["y0"]), (410.0, 155.0, 10.0), "255 mm wide, 10 mm from the right and the bottom")
        self.assertIn("Rectangle((x0, y0), x1 - x0, 56,", block, "56 mm high")
        self.assertIn("(420.0, 297.0) if orient == 'landscape' else (297.0, 420.0)", src, "A3, either way up")
        self.assertIn("(W - 266.0) * s", worker._SHEETS_COMPARE)
        # only the change column is left out (x0 .. x0 + 37, 1 mm padding): the general tolerance cell is compared
        self.assertEqual(f["gx"], f["x0"] + 37, "the change column ends 37 mm in")
        self.assertIn("(W - 227.0) * s", worker._SHEETS_COMPARE)
        self.assertNotIn("(W - 9.0) * s", worker._SHEETS_COMPARE, "the whole block is no longer masked")
        self.assertIn("cell(d1, y0, 'General tolerance'", block, "the general tolerance is printed in the block, outside that column")
        self.assertIn("h - 67.0 * s", worker._SHEETS_COMPARE)
        self.assertIn("h - 9.0 * s", worker._SHEETS_COMPARE)
        self.assertIn("W = 420.0 if w > h else 297.0", worker._SHEETS_COMPARE)

    # (b) a type that measures from other edges: the sheets differ. The contract expected geometry_same true here;
    # the engine's geometry sha covers (feature, kind, value) of every row, so a hole measured from another edge is
    # another triple: geometry_same says "the same numbers of the same kinds", not "the same part" (the STEP sha does).
    def test_b_two_datums_differ_on_the_sheets_and_in_what_is_measured(self):
        with open(TWO_DATUMS, encoding="utf-8") as f:
            body = canonical(json.load(f))
        p, r = self.preview(LEFT_B, self.side(None, "Base v3"), self.side(body, "Side panel v2 · Base v3"))
        self.assertIs(r["sheets_identical"], False)
        self.assertIs(r["geometry_same"], False, "rows measured from other edges are other (feature, kind, value) triples")
        self.assertEqual(r["source_sha256"], worker.sha256_of(LEFT_B), "one STEP for both sides")
        self.assertNotEqual(r["before"]["dimension_list_sha256"], r["candidate"]["dimension_list_sha256"])
        self.assertTrue(any(s["differing_px"] for s in r["sheets_compare"]) or len(r["sheets_compare"]) == 0)
        self.assertEqual(r["candidate"]["type_body_sha256"], worker.sha256_text(body), "the engine drew the string the poll carried")
        self.assertIsNone(r["before"]["type_body_sha256"])
        self.assertIsNone(r["before"]["rules"], "the current side is not composed: no rule key from the engine")
        self.assertTrue(r["candidate"]["rules"], "the candidate names its rules")
        self.assertIn("preview.pdf", p.uploads())
        self.assertTrue(any(n.startswith("before_") and n.endswith(".png") for n in p.uploads()))
        sys.stderr.write("\n(b) two datums on Left Rev B: verify_ok %s · sheets %s -> %s · rows %s -> %s · %s\n" % (
            r["verify_ok"], r["before"]["sheets"], r["candidate"]["sheets"], r["before"]["n"], r["candidate"]["n"],
            [(s["sheet"], s["differing_px"]) for s in r["sheets_compare"]]))

    # (c) a part without a drawing whose candidate the engine refuses by name
    def test_c_a_part_without_a_drawing_runs_once_and_a_named_failure_is_its_result(self):
        with open(SEED, encoding="utf-8") as f:
            body = canonical(json.load(f))
        cand = self.side(body, "Side panel v2 · Base v3", number="PREVIEW", issue="P")
        p, r = self.preview(SHARED_F, None, cand, patch=False)
        self.assertIsNone(r["before"])
        c = r["candidate"]
        self.assertEqual([c["exit"], c["failure"], c["failure_kind"]], [4, "cannot tell the inside face: 40 / 38", "edges"])
        self.assertIs(c["verify_ok"], False)
        self.assertEqual(c["type_body_sha256"], worker.sha256_text(body))
        self.assertIsNone(r["sheets_identical"])
        self.assertIsNone(r["geometry_same"])
        self.assertEqual(r["artifacts"], {"before": None, "candidate": {"pdf": None, "pngs": [], "dimensions": None, "entities": None}})
        self.assertEqual(os.listdir(self.kept), [], "nothing was drawn, nothing uploaded")
        self.assertEqual(p.uploads(), [])
        self.assertEqual(p.steps(), [("download", "running"), ("download", "passed"), ("render", "running"), ("render", "failed"),
                                     ("verify", "running"), ("verify", "failed"), ("upload", "skipped")])
        self.assertEqual(p.step("render")["detail"], "candidate not drawn: cannot tell the inside face: 40 / 38")

    # (d) M3 offline. The wished result is "No difference"; what the engine does today is recorded here.
    def test_d_m3_offline_a_type_seeded_from_the_left_patch(self):
        with open(SEED_FROM_LEFT, encoding="utf-8") as f:
            seed = canonical(json.load(f))
        # 1. the drawing as it is today (the Base + its patch, not composed) against Base + the seeded type + the patch
        p, r = self.preview(LEFT_B, self.side(None, "Base v3"), self.side(seed, "Side panel v1 · Base v3"))
        self.assertIs(r["verify_ok"], True, "the seeded type draws and verifies")
        only_before, only_after = differing(self.rows("before_dimensions.json"), self.rows("dimensions.json"))
        same = r["before"]["dimension_list_sha256"] == r["candidate"]["dimension_list_sha256"]
        lines = ["  - %(sheet)s %(feature)s %(kind)s %(text)s [%(tol)s] %(view)s" % x for x in only_before] + \
                ["  + %(sheet)s %(feature)s %(kind)s %(text)s [%(tol)s] %(view)s" % x for x in only_after]
        sys.stderr.write("\n(d) M3 offline, Left Rev B, Base + left patch -> Base + seed_from_left_patch + left patch: dl %s -> %s · "
                         "sheets_identical %s · %d rows differ\n%s\n" % (
                             r["before"]["dimension_list_sha256"][:8], r["candidate"]["dimension_list_sha256"][:8],
                             r["sheets_identical"], len(only_after), "\n".join(lines)))
        if same and r["sheets_identical"] is True:
            return      # the wished result: M3 reads "No difference". Nothing more to record.
        # THE FINDING (not a result to bend): composing Base + type moves rows on this drawing whatever the type holds.
        self.assertFalse(same)
        self.assertIs(r["geometry_same"], False, "5 <-> 13 are other values: the geometry sha moves with them")
        self.assertEqual(len(only_before), len(only_after), "the same rows, drawn another way; none added, none lost")
        cc = [(b, a) for b in only_before for a in only_after
              if b["kind"] == "cc" and a["kind"] == "cc" and (b["sheet"], b["feature"], b["value"]) == (a["sheet"], a["feature"], a["value"])]
        self.assertEqual(len(cc), 8, "eight c/c rows")
        for b, a in cc:
            self.assertEqual([b["tol"], a["tol"]], ["", "±0.2"], "a c/c row gains the Base's position tolerance when composed")
        rest_b = [x for x in only_before if x["kind"] != "cc"]
        rest_a = [x for x in only_after if x["kind"] != "cc"]
        self.assertEqual(len(rest_a), 2, "and two more")
        self.assertEqual(sorted(x["feature"] for x in rest_b), sorted(x["feature"] for x in rest_a), "on the same two holes")
        self.assertEqual(sorted(x["value"] for x in rest_b), [5.0, 13.0])
        self.assertEqual(sorted(x["value"] for x in rest_a), [5.0, 13.0], "the two Ø2 in the top edge, measured from the other face")
        for x in rest_b:
            other = [y for y in rest_a if y["feature"] == x["feature"]][0]
            self.assertNotEqual(x["value"], other["value"], "5 <-> 13 on each hole")

    def test_d2_the_seed_draws_exactly_what_an_empty_type_draws(self):
        # 2. so the ten rows are the engine's composed mode, not the seed: the seed against a type with no rule at all
        with open(SEED_FROM_LEFT, encoding="utf-8") as f:
            seed = canonical(json.load(f))
        p, r = self.preview(LEFT_B, self.side(EMPTY_BODY, "Side panel v1 · Base v3"), self.side(seed, "Side panel v1 · Base v3"))
        self.assertEqual(r["before"]["dimension_list_sha256"], r["candidate"]["dimension_list_sha256"])
        self.assertIs(r["sheets_identical"], True)
        self.assertEqual([s["differing_px"] for s in r["sheets_compare"]], [0, 0, 0])
        self.assertEqual([s["masked_px"] for s in r["sheets_compare"]], [0, 0, 0], "the same title block too")
        self.assertEqual(r["before"]["type_body_sha256"], worker.sha256_text(EMPTY_BODY))
        self.assertEqual(r["candidate"]["type_body_sha256"], worker.sha256_text(seed))


if __name__ == "__main__":
    unittest.main(verbosity=2)
