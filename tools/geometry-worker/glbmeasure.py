"""Sizes of the storefront's meshes, read from its GLB with the standard library.

docs/STOREFRONT_GEOMETRY.md §3. No geometry kernel and no decoding: glTF
requires min/max on every POSITION accessor (also under Draco), so a node's box
is those corners carried through the node's transform and every parent's.

    python3 glbmeasure.py <file.glb>      prints the nodes as JSON
"""
import json
import math
import struct
import sys


def read_gltf(data: bytes) -> dict:
    """The JSON chunk of a binary glTF."""
    if data[:4] != b"glTF":
        raise ValueError("not a binary glTF (.glb) file")
    length, kind = struct.unpack("<II", data[12:20])
    if kind != 0x4E4F534A:  # 'JSON'
        raise ValueError("the first chunk of the GLB is not JSON")
    return json.loads(data[20:20 + length])


def _mul(a, b):
    """4x4 column-major (glTF's order) a·b."""
    return [sum(a[k * 4 + r] * b[c * 4 + k] for k in range(4)) for c in range(4) for r in range(4)]


IDENTITY = [1.0 if r == c else 0.0 for c in range(4) for r in range(4)]


def local_matrix(node: dict) -> list:
    if "matrix" in node:
        return [float(x) for x in node["matrix"]]
    tx, ty, tz = node.get("translation", [0, 0, 0])
    qx, qy, qz, qw = node.get("rotation", [0, 0, 0, 1])
    sx, sy, sz = node.get("scale", [1, 1, 1])
    r = [
        1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy + qz * qw), 2 * (qx * qz - qy * qw), 0,
        2 * (qx * qy - qz * qw), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz + qx * qw), 0,
        2 * (qx * qz + qy * qw), 2 * (qy * qz - qx * qw), 1 - 2 * (qx * qx + qy * qy), 0,
        0, 0, 0, 1,
    ]
    s = [sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, sz, 0, 0, 0, 0, 1]
    t = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, tx, ty, tz, 1]
    return _mul(t, _mul(r, s))


def _apply(m, p):
    x, y, z = p
    return [m[r] * x + m[4 + r] * y + m[8 + r] * z + m[12 + r] for r in range(3)]


def measure(gltf: dict) -> dict:
    """{node name: {extents_mm, size_frame, primitives, materials, animated}} for every
    named node with a mesh. extents_mm is the box in the module's frame (metres → mm),
    rounded to 0.1 mm. A node name used twice is reported once with duplicate: true."""
    nodes = gltf.get("nodes", [])
    parent = {}
    for i, n in enumerate(nodes):
        for c in n.get("children", []):
            parent[c] = i

    def world(i):
        m = local_matrix(nodes[i])
        while i in parent:
            i = parent[i]
            m = _mul(local_matrix(nodes[i]), m)
        return m

    animated = set()
    for anim in gltf.get("animations", []):
        for ch in anim.get("channels", []):
            t = ch.get("target", {}).get("node")
            if t is not None:
                animated.add(t)
    materials = [m.get("name", "") for m in gltf.get("materials", [])]
    accessors = gltf.get("accessors", [])

    out = {}
    for i, n in enumerate(nodes):
        if "mesh" not in n or not n.get("name"):
            continue
        mesh = gltf["meshes"][n["mesh"]]
        m = world(i)
        lo = [math.inf] * 3
        hi = [-math.inf] * 3
        mats = []
        for p in mesh.get("primitives", []):
            a = accessors[p["attributes"]["POSITION"]]
            if "min" not in a or "max" not in a:
                continue
            amin, amax = a["min"], a["max"]
            for cx in (amin[0], amax[0]):
                for cy in (amin[1], amax[1]):
                    for cz in (amin[2], amax[2]):
                        q = _apply(m, (cx, cy, cz))
                        lo = [min(lo[k], q[k]) for k in range(3)]
                        hi = [max(hi[k], q[k]) for k in range(3)]
            if "material" in p:
                mats.append(materials[p["material"]])
        if lo[0] == math.inf:
            continue
        row = {
            "extents_mm": [round((hi[k] - lo[k]) * 1000, 1) for k in range(3)],
            "primitives": len(mesh.get("primitives", [])),
            "materials": sorted(set(mats)),
            "animated": i in animated or any(a in animated for a in _ancestors(i, parent)),
        }
        name = n["name"]
        if name in out:
            out[name]["duplicate"] = True
        else:
            out[name] = row
    return out


def _ancestors(i, parent):
    while i in parent:
        i = parent[i]
        yield i


if __name__ == "__main__":
    with open(sys.argv[1], "rb") as f:
        print(json.dumps(measure(read_gltf(f.read())), indent=1, sort_keys=True))
