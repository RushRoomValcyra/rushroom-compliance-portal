"""Blender side of the sandbox (docs/STOREFRONT_GEOMETRY.md §6). Runs INSIDE Blender:

    blender -b <COPY of Wardrobe_800mm.blend> --python sandbox_swap.py -- <plan.json> <out.blend>

plan.json: [{"node_name", "glb_path", "cad_extents_mm"}…] for this module file only
(sandbox.py writes it). Never point it at the original module: sandbox.py copies first.

Per item, following valcyra-site CLAUDE.md "Ändra i källmodulerna":
- keep the carrier object, replace only object.data (transform, name, collections, NLA
  actions and parenting stay);
- build the new mesh in world space, turned so its sides lie along the old mesh's sides
  (sandbox_plan.axis_map) and centred on the old mesh's centre, then bring it into the
  carrier's local space with matrix_world.inverted() after view_layer.update();
- give it the old mesh's materials, and swap every object that shares the old mesh;
- measure on data.vertices, not bound_box.
Prints SANDBOX_RESULT {json} with each node's old and new world extents in mm.
Saves to out.blend only; reopen it to verify (never trust the session's own numbers).
"""
import json
import os
import sys

import bpy
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sandbox_plan import axis_map  # noqa: E402


def world_box(obj):
    mw = obj.matrix_world
    pts = [mw @ v.co for v in obj.data.vertices]
    lo = Vector((min(p[i] for p in pts) for i in range(3)))
    hi = Vector((max(p[i] for p in pts) for i in range(3)))
    return lo, hi


def import_mesh(glb_path):
    """Import the converted GLB and return one joined mesh datablock in world coordinates."""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=glb_path)
    new = [o for o in bpy.data.objects if o not in before]
    meshes = [o for o in new if o.type == "MESH"]
    if not meshes:
        raise RuntimeError("the GLB has no mesh")
    bpy.context.view_layer.update()
    data = bpy.data.meshes.new("sandbox_tmp")
    verts, faces = [], []
    for o in meshes:
        base = len(verts)
        verts += [tuple(o.matrix_world @ v.co) for v in o.data.vertices]
        faces += [tuple(base + i for i in p.vertices) for p in o.data.polygons]
    data.from_pydata(verts, [], faces)
    for o in new:
        bpy.data.objects.remove(o, do_unlink=True)
    return data


def swap(item):
    obj = bpy.data.objects.get(item["node_name"])
    if obj is None or obj.type != "MESH":
        raise RuntimeError("no mesh object with that name")
    bpy.context.view_layer.update()
    old_lo, old_hi = world_box(obj)
    old_ext = [(old_hi[i] - old_lo[i]) * 1000 for i in range(3)]
    me = import_mesh(item["glb_path"])
    xs = [v.co for v in me.vertices]
    lo = Vector((min(p[i] for p in xs) for i in range(3)))
    hi = Vector((max(p[i] for p in xs) for i in range(3)))
    new_ext = [(hi[i] - lo[i]) * 1000 for i in range(3)]
    rot, ambiguous = axis_map(new_ext, old_ext)
    if ambiguous:
        raise RuntimeError("two sides are the same length; place it by hand")
    r = Matrix(rot).to_4x4()
    centre_new, centre_old = (lo + hi) / 2, (old_lo + old_hi) / 2
    me.transform(Matrix.Translation(centre_old) @ r @ Matrix.Translation(-centre_new))
    me.transform(obj.matrix_world.inverted())
    for mat in obj.data.materials:
        me.materials.append(mat)
    old_name = obj.data.name
    old_data = obj.data
    # The smooth-door copies (…_slat) share the mesh with the original: swap every user, or
    # the knob door keeps the old size.
    for o in [o for o in bpy.data.objects if o.data is old_data]:
        o.data = me
    if old_data.users == 0:
        bpy.data.meshes.remove(old_data)
    me.name = old_name
    bpy.context.view_layer.update()
    lo2, hi2 = world_box(obj)
    return {"node_name": item["node_name"], "old_extents_mm": [round(v, 2) for v in old_ext],
            "new_extents_mm": [round((hi2[i] - lo2[i]) * 1000, 2) for i in range(3)]}


def main():
    argv = sys.argv[sys.argv.index("--") + 1:]
    plan_path, out_path = argv[0], argv[1]
    if os.path.abspath(out_path) == os.path.abspath(bpy.data.filepath):
        raise SystemExit("out.blend must be a new file, not the one open")
    with open(plan_path) as f:
        items = json.load(f)
    results = []
    for it in items:
        try:
            results.append({"ok": True, **swap(it)})
        except Exception as e:  # one bad part must not stop the others
            results.append({"ok": False, "node_name": it.get("node_name"), "error": str(e)})
    bpy.ops.wm.save_as_mainfile(filepath=out_path, copy=True)
    print("SANDBOX_RESULT " + json.dumps(results))


if __name__ == "__main__":
    main()
