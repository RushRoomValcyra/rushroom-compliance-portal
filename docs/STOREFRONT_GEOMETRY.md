# Storefront geometry: released CAD against the storefront's meshes

Matte 2026-12-08: build everything up to pushing changes to the storefront. The push needs
Johan's consent and monitoring, so it ends in a sandbox (a valcyra-site branch with a Netlify
preview). The mapping, the guardrails and the decisions live here in the Gateway.

Nothing in this feature writes to the storefront, to valcyra-site `main` or to the module
`.blend` files.

## 1. The chain

1. A CAD revision is released with its STEP file (Fusion add-in).
2. The geometry worker converts the STEP to a GLB and records the part's size.
3. The worker measures the live storefront's three module GLBs, mesh by mesh.
4. Each part is linked to the meshes that show it, or marked "not on the storefront". A mesh belongs to one part: linking a mesh another part holds is refused, and the part keeps its links and its "not on the storefront" mark.
5. The Storefront geometry tab compares the two sizes. Only what someone must act on is listed.
6. A person approves the new size for the sandbox, or keeps the storefront as it is.
7. Johan runs the sandbox tool. It swaps the approved meshes in copies of the modules,
   exports, compares, and pushes a `geometry-sandbox/<date>` branch for a preview.
8. Johan publishes the way the site always ships (valcyra-site CLAUDE.md, "tågordningen"),
   then marks the decisions published, or withdraws them.

## 2. Tables (migration 0098, all tenant-scoped)

| table | holds |
|---|---|
| `storefront_geometry_links` | part ↔ (module file, mesh name), or `not_in_storefront` with a reason |
| `storefront_geometry_nodes` | each storefront mesh's size, materials, whether it animates, and the GLB's sha256 |
| `cad_geometry_exports` | one conversion per released revision: status, the GLB in storage, its size |
| `storefront_geometry_decisions` | approved / rejected per link and revision, pinned to the storefront GLB's sha; sandbox state |

## 3. The geometry worker (tools/geometry-worker)

Runs on the Mac beside the drawing worker, with its token and venv (OCP, `cadquery-ocp`).

- `convert.py`: STEP → GLB with Open CASCADE (mm, Z up → m, glTF Y up). Refuses a file with
  no solids. Prints the box, the solid count and the volume.
- `glbmeasure.py`: each node's size from the POSITION accessor, through every parent's
  transform. Standard library only, so it works on Draco-compressed GLBs.
- `worker.py`: polls `pollGeometryExport` (the insert is the claim), uploads, and calls
  `finishGeometryExport`. Measures the storefront on start and every 30 minutes, and reports
  only when a GLB's sha changed.

## 4. Rules (`_shared/storefront-geometry-core.mjs`)

- Sizes are compared sorted, so the axes the CAD and Blender use do not matter.
- Within 0.5 mm is a match and is not listed. Over 10 mm is a large change.
- An unlinked part gets proposals: meshes within 1.5 mm that no other part has.
- Listed kinds: conversion failed, conversion stuck (30 min), released without a STEP, mesh
  gone from the storefront, size differs, not linked, approved, in the sandbox.
- The worker is "away" after 60 minutes without a poll. The tab says so only while work waits.

## 5. Guardrails on a decision

- Only an admin approves. Anyone on the Rushroom side can keep the storefront.
- A decision carries the storefront GLB's sha. If the file changed since the page loaded, it is refused.
- A large change needs a note.
- A decision made against an older storefront file is shown with the new comparison, never reused.
- A mesh with several materials (drill holes) or one that animates (doors, drawers) carries a warning.
- Sandbox state moves one way: approved → in_sandbox → published or withdrawn, admin only, with a branch or PR as reference.

## 6. The sandbox tool (built, not run)

`python3 sandbox.py` lists what it would swap and what a person must place by hand.
`--build` and `--push` do the work. It:

- copies each module `.blend` from `modules_dir` (the render repo's copy by default) and never opens the original for writing;
- downloads each approved GLB and checks its sha against the approved one;
- in Blender (`sandbox_swap.py`), keeps the carrier object and replaces only its mesh, for every object that shares it (the smooth-door copies). The new mesh is turned so its sides lie along the old ones, then centred on the old mesh. The old materials stay;
- sends to a person: meshes with several materials, missing GLBs, and parts with two equal sides (their orientation cannot be told from size);
- exports with the site's export script, measures the result, and refuses to push unless every swapped mesh has the part's size and every other mesh is unchanged;
- with `--push`, commits the GLBs on `geometry-sandbox/<date>` from `origin/main` in `site_dir`, pushes, and marks the decisions in_sandbox.

**Not verified:**

- No part of it has run against the real `.blend` files.
- The export script's arguments (`-- <out.glb>`) are assumed.
- UVs: OCP's GLB has none, so a textured material would render wrong. Panel colour is set in code today, so this is untested rather than known to break.
- The core-package version bump and RENDER_VERSION are not handled. That stays Johan's step in the site's tågordning.
