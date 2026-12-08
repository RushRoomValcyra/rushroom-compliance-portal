"""Geometry worker without the portal: a fake portal, a file:// STEP and file:// GLBs.

    python3 -m unittest test_geometry_worker      (needs OCP in GEOMETRY_PYTHON for the conversion test)
"""
import json
import os
import shutil
import struct
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import glbmeasure  # noqa: E402
import worker  # noqa: E402


def glb_bytes(gltf):
    j = json.dumps(gltf).encode()
    j += b" " * (-len(j) % 4)
    return b"glTF" + struct.pack("<II", 2, 12 + 8 + len(j)) + struct.pack("<II", len(j), 0x4E4F534A) + j


SHELF = {
    "nodes": [{"name": "Wardrobe empty", "children": [1], "scale": [1, 1, 1]},
              {"name": "Shelf_5", "mesh": 0, "scale": [1, 1, 0.9649415]},
              {"name": "Left_door 389mm", "mesh": 1, "translation": [0.4, 0, 0]}],
    "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "material": 0}]},
               {"primitives": [{"attributes": {"POSITION": 1}, "material": 0}, {"attributes": {"POSITION": 1}, "material": 1}]}],
    "accessors": [{"type": "VEC3", "min": [-0.382, -0.018, -0.3], "max": [0.382, 0, 0.3]},
                  {"type": "VEC3", "min": [0, -2.269, -0.018], "max": [0.389, 0, 0]}],
    "materials": [{"name": "CCL Laminated Panel"}, {"name": "Drill_holes"}],
    "animations": [{"channels": [{"target": {"node": 2, "path": "rotation"}}]}],
}


class FakePortal:
    def __init__(self):
        self.calls = []

    def call(self, action, **kw):
        self.calls.append((action, kw))
        if action == "geometryUploadUrl":
            return {"signedUrl": "unused", "path": "cad/org/geometry/rev/1.glb"}
        return {"ok": True, "nodes": len(kw.get("nodes") or {})}


class MeasureTest(unittest.TestCase):
    def test_sizes_through_parents_scale_and_materials(self):
        out = glbmeasure.measure(SHELF)
        self.assertEqual(out["Shelf_5"]["extents_mm"], [764.0, 18.0, 579.0])
        door = out["Left_door 389mm"]
        self.assertEqual(door["extents_mm"], [389.0, 2269.0, 18.0])
        self.assertTrue(door["animated"])
        self.assertEqual(door["materials"], ["CCL Laminated Panel", "Drill_holes"])
        self.assertFalse(out["Shelf_5"]["animated"])

    def test_not_a_glb(self):
        with self.assertRaises(ValueError):
            glbmeasure.read_gltf(b"nope" * 10)

    def test_report_only_when_the_file_changed(self):
        tmp = tempfile.mkdtemp()
        try:
            os.makedirs(os.path.join(tmp, "models", "Wardrobe"))
            with open(os.path.join(tmp, "models", "Wardrobe", "Wardrobe_800mm.glb"), "wb") as f:
                f.write(glb_bytes(SHELF))
            cfg = dict(worker.DEFAULTS, storefront_base="file://" + tmp, module_files=["Wardrobe_800mm", "Wardrobe_600mm"])
            p, seen = FakePortal(), {}
            worker.measure_storefront(p, cfg, seen)
            worker.measure_storefront(p, cfg, seen)       # same sha: nothing sent
            reports = [c for c in p.calls if c[0] == "reportStorefrontNodes"]
            self.assertEqual(len(reports), 1)
            self.assertEqual(reports[0][1]["module_file"], "Wardrobe_800mm")
            self.assertIn("Shelf_5", reports[0][1]["nodes"])
        finally:
            shutil.rmtree(tmp)


@unittest.skipUnless(os.environ.get("GEOMETRY_PYTHON"), "set GEOMETRY_PYTHON to a python with OCP")
class ConvertTest(unittest.TestCase):
    def test_step_to_glb_and_back(self):
        tmp = tempfile.mkdtemp()
        try:
            step = os.path.join(tmp, "shelf.step")
            import subprocess
            subprocess.run([os.environ["GEOMETRY_PYTHON"], "-c", (
                "from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox as B;"
                "from OCP.STEPControl import STEPControl_Writer as W, STEPControl_AsIs as A;"
                "w=W();w.Transfer(B(764,512,18).Shape(),A);w.Write(%r)" % step)], check=True, capture_output=True)
            p = FakePortal()
            uploaded = {}
            orig = worker.dw.put_file
            worker.dw.put_file = lambda url, path, ct: uploaded.update(data=open(path, "rb").read())
            try:
                cfg = dict(worker.DEFAULTS, python=os.environ["GEOMETRY_PYTHON"])
                worker.run_export({"export_id": "e1", "step_url": "file://" + step, "name": "L Shelf", "revision": "B"}, p, cfg)
            finally:
                worker.dw.put_file = orig
            finish = [kw for a, kw in p.calls if a == "finishGeometryExport"][0]
            self.assertTrue(finish["ok"], finish)
            self.assertEqual(finish["extents_mm"], [764.0, 512.0, 18.0])
            # The GLB the storefront would get, measured the storefront's way: 764 × 18 × 512, Y up.
            mesh = list(glbmeasure.measure(glbmeasure.read_gltf(uploaded["data"])).values())[0]
            self.assertEqual(mesh["extents_mm"], [764.0, 18.0, 512.0])
        finally:
            shutil.rmtree(tmp)

    def test_bad_step_is_reported_as_failed(self):
        tmp = tempfile.mkdtemp()
        try:
            bad = os.path.join(tmp, "bad.step")
            open(bad, "w").write("not a step file")
            p = FakePortal()
            worker.run_export({"export_id": "e2", "step_url": "file://" + bad, "name": "X", "revision": "A"},
                              p, dict(worker.DEFAULTS, python=os.environ["GEOMETRY_PYTHON"]))
            finish = [kw for a, kw in p.calls if a == "finishGeometryExport"][0]
            self.assertFalse(finish["ok"])
            self.assertIn("could not be read", finish["error"])
        finally:
            shutil.rmtree(tmp)


class SandboxPlanTest(unittest.TestCase):
    def test_axis_map_turns_never_mirrors(self):
        import sandbox_plan as sp
        # a shelf converted lying flat (x 764, y 512, z 18) against a node (x 764, y 18, z 512)
        m, amb = sp.axis_map([764, 512, 18], [764, 18, 512])
        self.assertFalse(amb)
        self.assertEqual(sp._det(m), 1)
        new = [sum(abs(m[r][c]) * [764, 512, 18][c] for c in range(3)) for r in range(3)]
        self.assertEqual(new, [764, 18, 512])

    def test_square_part_is_ambiguous(self):
        import sandbox_plan as sp
        self.assertTrue(sp.axis_map([400, 400, 18], [400, 400.2, 18])[1])

    def test_plan_sends_multi_material_and_missing_glb_to_a_person(self):
        import sandbox_plan as sp
        items = [
            {"name": "Shelf", "module_file": "Wardrobe_800mm", "node_name": "Shelf_1", "glb_url": "u", "cad_extents_mm": [764, 18, 512]},
            {"name": "Side", "module_file": "Wardrobe_800mm", "node_name": "Side_left", "glb_url": "u", "cad_extents_mm": [2300, 18, 580]},
            {"name": "Door", "module_file": "Wardrobe_800mm", "node_name": "Left_door 389mm", "glb_url": None, "cad_extents_mm": [389, 2269, 18]},
        ]
        nodes = {
            ("Wardrobe_800mm", "Shelf_1"): {"extents_mm": [764, 18, 512], "materials": ["Panel"]},
            ("Wardrobe_800mm", "Side_left"): {"extents_mm": [18, 2314, 580], "materials": ["Panel", "Drill_holes"]},
            ("Wardrobe_800mm", "Left_door 389mm"): {"extents_mm": [389, 2269, 18], "materials": ["Panel"]},
        }
        p = sp.plan(items, nodes)
        self.assertEqual([i["node_name"] for i in p["swaps"]["Wardrobe_800mm"]], ["Shelf_1"])
        self.assertEqual(sorted(i["node_name"] for i, _ in p["by_hand"]), ["Left_door 389mm", "Side_left"])


if __name__ == "__main__":
    unittest.main()
