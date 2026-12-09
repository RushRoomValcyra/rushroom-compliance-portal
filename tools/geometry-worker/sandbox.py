"""Sandbox: put the approved geometry changes into a COPY of the storefront's modules.

docs/STOREFRONT_GEOMETRY.md §6. Johan runs this, on the Mac with the module files. It never
touches the original .blend files, valcyra-site main, or the live storefront.

    python3 sandbox.py                 # dry run: what would be swapped, and what needs a person
    python3 sandbox.py --build         # swap in copies, export GLBs, compare node by node
    python3 sandbox.py --build --push  # and push valcyra-site branch geometry-sandbox/<date>
                                       # (a Netlify preview), then mark the decisions in_sandbox

Publishing is not here. When Johan has looked at the preview he merges the branch the way
the site always ships (valcyra-site CLAUDE.md, "Kärnan och renderaren — tågordningen") and
marks the decisions published in the Gateway, or withdraws them.

Config (config.json beside this file), beyond the worker's:
  "modules_dir":   the module .blend files to COPY from (default ~/valcyra-render/moduler)
  "blender":       the Blender binary
  "export_script": the site's GLB export (exportera_modul_glb.py)
  "site_dir":      a valcyra-site checkout used only for the sandbox branch
"""
import argparse
import datetime
import json
import os
import shutil
import subprocess
import sys
import tempfile
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import glbmeasure  # noqa: E402
import worker  # noqa: E402  (config, token, portal client)
from sandbox_plan import plan  # noqa: E402

SANDBOX_DEFAULTS = {
    "modules_dir": "~/valcyra-render/moduler",
    "blender": "/Applications/Blender.app/Contents/MacOS/Blender",
    "export_script": "~/valcyra-render/blender/exportera_modul_glb.py",
    "site_dir": "~/valcyra-sandbox",
}
TOLERANCE_MM = 0.5


def cfg_path(cfg, key):
    return os.path.expanduser(cfg.get(key) or SANDBOX_DEFAULTS[key])


def run(cmd, **kw):
    print("$", " ".join(cmd))
    return subprocess.run(cmd, check=True, text=True, capture_output=True, **kw).stdout


def result_line(out, tag):
    for line in out.splitlines():
        if line.startswith(tag + " "):
            return json.loads(line[len(tag) + 1:])
    raise RuntimeError(f"{tag} missing from Blender's output")


def measured_nodes(portal):
    data = portal.call("listStorefrontGeometry")
    return {(n["module_file"], n["node_name"]): n for n in data.get("nodes", [])}


def build(cfg, portal, swaps, work):
    """Per module: copy, swap, export, compare. Returns (glb paths, report)."""
    report, glbs = [], {}
    for module, items in swaps.items():
        src = os.path.join(cfg_path(cfg, "modules_dir"), module + ".blend")
        copy = os.path.join(work, module + ".source-copy.blend")
        shutil.copy2(src, copy)  # the original is never opened for writing
        entries = []
        for it in items:
            glb = os.path.join(work, f"{it['cad_model_revision_id']}.glb")
            urllib.request.urlretrieve(it["glb_url"], glb)
            if it.get("glb_sha256") and worker.dw.sha256_of(glb) != it["glb_sha256"]:
                raise RuntimeError(f"{it['name']}: the GLB is not the one that was approved")
            entries.append({"node_name": it["node_name"], "glb_path": glb, "cad_extents_mm": it["cad_extents_mm"]})
        plan_path = os.path.join(work, module + ".plan.json")
        with open(plan_path, "w") as f:
            json.dump(entries, f)
        swapped = os.path.join(work, module + ".blend")
        out = run([cfg_path(cfg, "blender"), "-b", copy, "--python", os.path.join(HERE, "sandbox_swap.py"), "--", plan_path, swapped])
        results = result_line(out, "SANDBOX_RESULT")
        glb_out = os.path.join(work, module + ".glb")
        run([cfg_path(cfg, "blender"), "-b", swapped, "--python", cfg_path(cfg, "export_script"), "--", glb_out])
        with open(glb_out, "rb") as f:
            after = glbmeasure.measure(glbmeasure.read_gltf(f.read()))
        report.append(compare(module, items, results, after, portal_nodes=measured_nodes(portal)))
        glbs[module] = glb_out
    return glbs, report


def compare(module, items, results, after, portal_nodes):
    """Every swapped node must have the part's size; every other node must be unchanged."""
    want = {it["node_name"]: sorted(it["cad_extents_mm"]) for it in items}
    lines, ok = [], True
    for r in results:
        if not r.get("ok"):
            ok = False
            lines.append(f"FAILED {r['node_name']}: {r['error']}")
    for name, node in after.items():
        got = sorted(node["extents_mm"])
        if name in want:
            d = max(abs(a - b) for a, b in zip(got, want[name]))
            ok &= d <= TOLERANCE_MM
            lines.append(f"{'ok' if d <= TOLERANCE_MM else 'WRONG'} {name}: {got} (part {want[name]})")
        else:
            before = portal_nodes.get((module, name))
            if before and max(abs(a - b) for a, b in zip(got, sorted(before["extents_mm"]))) > TOLERANCE_MM:
                ok = False
                lines.append(f"MOVED {name}: {sorted(before['extents_mm'])} -> {got} (not in the plan)")
    missing = {k for (m, k) in portal_nodes if m == module} - set(after)
    for name in sorted(missing):
        ok = False
        lines.append(f"GONE {name}")
    return {"module": module, "ok": ok, "lines": lines}


def push(cfg, glbs, items, portal):
    site = cfg_path(cfg, "site_dir")
    branch = "geometry-sandbox/" + datetime.date.today().isoformat()
    run(["git", "-C", site, "fetch", "origin", "main"])
    run(["git", "-C", site, "checkout", "-B", branch, "origin/main"])
    for module, path in glbs.items():
        shutil.copy2(path, os.path.join(site, "public", "models", "Wardrobe", module + ".glb"))
    run(["git", "-C", site, "add", "public/models/Wardrobe"])
    names = ", ".join(sorted({it["name"] for it in items}))
    run(["git", "-C", site, "commit", "-m", f"Geometry sandbox: {names}\n\nFrom the E&C Gateway's approved decisions. Not for main without Johan."])
    run(["git", "-C", site, "push", "-u", "origin", branch])
    res = portal.call("recordGeometrySandbox", status="in_sandbox", ref=branch,
                      decision_ids=[it["decision_id"] for it in items])
    print(f"Pushed {branch}. Open a draft pull request for the Netlify preview. Marked {res.get('updated')} in the Gateway.")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--build", action="store_true")
    ap.add_argument("--push", action="store_true")
    args = ap.parse_args()
    cfg = {**SANDBOX_DEFAULTS, **worker.load_config()}
    portal = worker.dw.Portal(cfg)
    items = portal.call("listGeometrySandbox").get("items", [])
    p = plan(items, measured_nodes(portal))
    for it, why in p["by_hand"]:
        print(f"BY HAND {it['name']} -> {it['module_file']} › {it['node_name']}: {'; '.join(why)}")
    for module, its in p["swaps"].items():
        for it in its:
            print(f"SWAP {it['name']} -> {module} › {it['node_name']}")
    if not args.build or not p["swaps"]:
        return
    work = tempfile.mkdtemp(prefix="geometry-sandbox-")
    glbs, report = build(cfg, portal, p["swaps"], work)
    for r in report:
        print(f"\n{r['module']}: {'ok' if r['ok'] else 'NOT OK'}")
        print("\n".join("  " + line for line in r["lines"]))
    print(f"\nFiles in {work}")
    if args.push:
        if not all(r["ok"] for r in report):
            raise SystemExit("Not pushed: the comparison above is not clean.")
        push(cfg, glbs, [it for its in p["swaps"].values() for it in its], portal)


if __name__ == "__main__":
    main()
