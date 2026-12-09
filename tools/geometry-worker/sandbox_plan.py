"""Sandbox plan: the pure part of the mesh swap (docs/STOREFRONT_GEOMETRY.md §6).

No Blender and no network here, so the rules are tested in CI (test_geometry_worker.py):

  axis_map(new, old)     which axis of the new mesh lies along which axis of the old one
  refusals(item, node)   why an approved change must not be swapped by code
  plan(items, nodes)     the swaps per module file, and the ones a person must do
"""

AMBIGUOUS_MM = 0.5  # two sides this close cannot tell the axes apart (a square panel)


def axis_map(new_ext, old_ext):
    """Rotation that lays the new mesh's sides along the old mesh's sides, by size order.

    new_ext, old_ext: three extents in the same unit. Returns (matrix, ambiguous), matrix a
    3×3 list (rows = old axes) with one ±1 per row and determinant +1, so the mesh is turned,
    never mirrored. ambiguous is True when two sides of either box are within AMBIGUOUS_MM
    (in mm, so pass mm), because then the size order cannot say which way the part lies.
    """
    rank_new = sorted(range(3), key=lambda i: -new_ext[i])
    rank_old = sorted(range(3), key=lambda i: -old_ext[i])
    m = [[0, 0, 0] for _ in range(3)]
    for r in range(3):
        m[rank_old[r]][rank_new[r]] = 1
    if _det(m) < 0:
        # An odd permutation: flip the shortest axis (the board's thickness) so the result is a
        # rotation. A flat part looks the same from both faces; a part with drilling does not,
        # which is why drilled and multi-material meshes go to a person (refusals()).
        row = rank_old[2]
        m[row] = [-v for v in m[row]]
    s_new, s_old = sorted(new_ext), sorted(old_ext)
    ambiguous = any(abs(s[i] - s[i + 1]) < AMBIGUOUS_MM for s in (s_new, s_old) for i in range(2))
    return m, ambiguous


def _det(m):
    return (m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
            - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
            + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]))


def refusals(item, node):
    """Reasons code must not swap this mesh. Empty = it may."""
    out = []
    node = node or {}
    if len(node.get("materials") or []) > 1:
        out.append("The mesh has several materials (drill holes or an edge); the new one would lose them")
    if not item.get("glb_url"):
        out.append("No converted GLB to download")
    ext_cad, ext_node = item.get("cad_extents_mm"), node.get("extents_mm")
    if ext_cad and ext_node and axis_map(ext_cad, ext_node)[1]:
        out.append("Two sides are the same length, so the part's orientation cannot be told from its size")
    return out


def plan(items, nodes):
    """items: listGeometrySandbox; nodes: {(module_file, node_name): measured node}.

    Returns {"swaps": {module_file: [item…]}, "by_hand": [(item, reasons)…]}.
    """
    swaps, by_hand = {}, []
    for it in items:
        node = nodes.get((it.get("module_file"), it.get("node_name")))
        why = refusals(it, node)
        if why:
            by_hand.append((it, why))
        else:
            swaps.setdefault(it["module_file"], []).append(it)
    return {"swaps": swaps, "by_hand": by_hand}
