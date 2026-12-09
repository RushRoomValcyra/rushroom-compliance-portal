"""Geometry worker: released CAD → GLB, and the storefront's meshes measured.

docs/STOREFRONT_GEOMETRY.md §3. Runs on the Mac beside the drawing worker and uses
its token (the Fusion add-in's config.json, or PORTAL_TOKEN) and its venv.

    cd tools/geometry-worker
    cp config.example.json config.json        # once
    python3 worker.py                         # Ctrl-C stops after the job in hand
    python3 worker.py --measure-only          # report the storefront's meshes once and exit

Every poll_seconds: pollGeometryExport → download the STEP → convert.py in the venv
(STEP → GLB, the STEP's box) → geometryUploadUrl → upload → finishGeometryExport.
On start and every measure_minutes: download each live storefront GLB, and when its sha
changed since last time, measure its meshes (glbmeasure.py) → reportStorefrontNodes.

It writes nothing outside its temp folders and nothing to the storefront.
"""
import argparse
import hashlib
import importlib.util
import json
import logging
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import glbmeasure  # noqa: E402  (beside this file)

# The drawing worker's client: same token, same portal, same upload. Loaded by path because
# both files are called worker.py.
_spec = importlib.util.spec_from_file_location("drawing_worker", os.path.join(HERE, "..", "drawing-worker", "worker.py"))
dw = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(dw)

CONFIG_FILE = os.path.join(HERE, "config.json")
DEFAULTS = {
    "portal_url": "https://iwoqujpwhsoywudjtsnj.supabase.co/functions/v1/portal-api",
    "token_file": "../../fusion-addin/RushroomPIM/config.json",
    "python": "~/.venvs/valcyra-draw/bin/python",
    # The live storefront. A Netlify preview of the sandbox branch can be measured instead.
    "storefront_base": "https://www.valcyra.com",
    "module_files": ["Wardrobe_400mm", "Wardrobe_600mm", "Wardrobe_800mm"],
    "poll_seconds": 10,
    "measure_minutes": 30,
}
CONVERT_TIMEOUT_S = 300
STEP_MAX_BYTES = 200 * 1024 * 1024

log = logging.getLogger("geometry-worker")


def load_config(path=CONFIG_FILE):
    cfg = dict(DEFAULTS)
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            cfg.update(json.load(f))
    cfg["token_file"] = os.path.abspath(os.path.join(HERE, os.path.expanduser(str(cfg["token_file"]))))
    cfg["python"] = os.path.expanduser(str(cfg["python"]))
    cfg["poll_seconds"] = max(2, int(cfg["poll_seconds"]))
    return cfg


def agent_name(cfg):
    _, tcfg = dw.read_token(cfg)
    who = tcfg.get("name") or tcfg.get("email") or "geometry worker"
    return "%s · geometry worker · %s" % (who, socket.gethostname())


def glb_url(cfg, module_file):
    return "%s/models/Wardrobe/%s.glb" % (str(cfg["storefront_base"]).rstrip("/"), module_file)


# ----------------------------------------------------------------- the storefront's meshes

def measure_storefront(portal, cfg, last_sha):
    """Report each module file whose sha changed. last_sha is updated in place."""
    for mf in cfg["module_files"]:
        url = glb_url(cfg, mf)
        try:
            with urllib.request.urlopen(urllib.request.Request(url), timeout=dw.DOWNLOAD_TIMEOUT_S) as resp:
                data = resp.read()
        except Exception as exc:
            log.warning("%s: download failed: %s", mf, exc)
            continue
        sha = hashlib.sha256(data).hexdigest()
        if last_sha.get(mf) == sha:
            continue
        try:
            nodes = glbmeasure.measure(glbmeasure.read_gltf(data))
            r = portal.call("reportStorefrontNodes", module_file=mf, glb_sha256=sha, glb_url=url, nodes=nodes)
            last_sha[mf] = sha
            log.info("%s: %d meshes reported (sha %s, %d gone)", mf, r.get("nodes", 0), sha[:8], r.get("removed", 0))
        except Exception as exc:
            log.warning("%s: measuring or reporting failed: %s", mf, exc)


# ----------------------------------------------------------------- one conversion

def parse_summary(stdout):
    for line in reversed((stdout or "").splitlines()):
        if line.startswith("GEOMETRY_SUMMARY "):
            try:
                return json.loads(line[len("GEOMETRY_SUMMARY "):])
            except ValueError:
                return None
    return None


def run_export(job, portal, cfg):
    eid = job["export_id"]
    label = "%s rev %s" % (job.get("part_number") or job.get("name"), job.get("revision"))
    log.info("converting %s", label)

    def fail(reason):
        log.warning("%s: %s", label, reason)
        try:
            portal.call("finishGeometryExport", export_id=eid, ok=False, error=reason[:1000])
        except Exception as exc:
            log.warning("could not report the failure: %s", exc)

    with tempfile.TemporaryDirectory(prefix="geometry-") as tmp:
        step = os.path.join(tmp, "part.step")
        glb = os.path.join(tmp, "part.glb")
        try:
            _, n = dw.download_file(job["step_url"], step)
        except Exception as exc:
            return fail("STEP download failed: %s" % exc)
        if n > STEP_MAX_BYTES:
            return fail("STEP is %d MB, more than %d MB" % (n // 1048576, STEP_MAX_BYTES // 1048576))
        try:
            proc = subprocess.run([cfg["python"], "-I", os.path.join(HERE, "convert.py"), step, glb],
                                  capture_output=True, text=True, timeout=CONVERT_TIMEOUT_S, cwd=tmp)
        except subprocess.TimeoutExpired:
            return fail("conversion took more than %d s" % CONVERT_TIMEOUT_S)
        except FileNotFoundError:
            return fail("the geometry venv is missing: %s" % cfg["python"])
        summary = parse_summary(proc.stdout)
        if not summary or not summary.get("ok"):
            reason = (summary or {}).get("reason") or dw._tail(proc.stderr) or "convert.py exited %d" % proc.returncode
            return fail(reason)
        if not os.path.exists(glb) or os.path.getsize(glb) == 0:
            return fail("convert.py reported success but wrote no GLB")
        try:
            up = portal.call("geometryUploadUrl", export_id=eid)
            dw.put_file(up["signedUrl"], glb, "model/gltf-binary")
            portal.call("finishGeometryExport", export_id=eid, ok=True, glb_storage_path=up["path"],
                        glb_sha256=dw.sha256_of(glb), extents_mm=summary["extents_mm"], solids=summary.get("solids"))
        except Exception as exc:
            return fail("upload failed: %s" % exc)
        log.info("%s: done, %s mm", label, " × ".join(str(v) for v in summary["extents_mm"]))


# ----------------------------------------------------------------- loop

def main_loop(cfg, measure_only=False):
    portal = dw.Portal(cfg)
    tok, _ = dw.read_token(cfg)
    if not tok:
        log.error("no portal token: Connect to Portal in Fusion or set PORTAL_TOKEN")
        return 2
    agent = agent_name(cfg)
    last_sha = {}
    if measure_only:
        measure_storefront(portal, cfg, last_sha)
        return 0
    log.info("geometry worker started as %s", agent)
    stop = threading.Event()
    next_measure = 0.0
    last_error = None
    try:
        while not stop.is_set():
            if time.time() >= next_measure:
                measure_storefront(portal, cfg, last_sha)
                next_measure = time.time() + 60 * float(cfg["measure_minutes"])
            job = None
            try:
                job = (portal.call("pollGeometryExport", agent=agent) or {}).get("job")
                last_error = None
            except Exception as exc:
                if str(exc) != last_error:
                    log.warning("poll failed: %s", exc)
                    last_error = str(exc)
            if job:
                run_export(job, portal, cfg)
                continue
            stop.wait(cfg["poll_seconds"])
    except KeyboardInterrupt:
        pass
    log.info("stopped")
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description="Geometry worker (docs/STOREFRONT_GEOMETRY.md)")
    ap.add_argument("--config", default=CONFIG_FILE)
    ap.add_argument("--measure-only", action="store_true", help="report the storefront's meshes once and exit")
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    return main_loop(load_config(a.config), a.measure_only)


if __name__ == "__main__":
    sys.exit(main())
