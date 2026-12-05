#!/usr/bin/env python3
"""
Drawing worker — renders the portal's drawing jobs with drawset.py
(docs/DRAWING_RENDER.md §5).

    python3 worker.py                      run until Ctrl-C
    python3 worker.py --catalogue          print the spec catalogue (no network)
    python3 worker.py --dry-spec NAME      print the temp spec that NAME would
                                           render with (no network)

Every poll_seconds: pollDrawingRenderJob. On a job, in order, each step
reported running before and passed after:

  download  GET step_url to a temp dir as step_file_name; sha256 == cad_sha256
  render    the job's spec_body (the template/spec body the portal holds as a
            JSON string; specs/<spec>.yaml only for a portal without it) ->
            temp spec with the absolute STEP path, the portal's title-block
            facts and the job's spec_patch under "patch:" -> drawset.py --png
            The exact spec_body / spec_patch strings are sha256-hashed and
            echoed; the worker never canonicalises anything itself.
  verify    drawset's DRAWSET_SUMMARY line (exit 3 = rendered, verification
            failed), falling back to the prose block. In mode sandbox a
            failed verdict is a result: the step is reported failed with
            the reason and the job goes on to upload with verify_ok false;
            missing sidecars or files still fail the job. The .sources.json
            sidecar carries the dimension-list sha, the geometry sha and the
            STEP sha (must equal cad_sha256); summary.artifacts names the
            local pdf, pngs, dimensions.json, entities.json
  upload    mode issue:   docUploadUrl "<drawing_number> Issue <L>.pdf" + PUT
                          (the revision's file, as today) AND every artefact
                          through drawingRenderUploadUrl { job_id, file_name }
            mode iterate: drawingRenderUploadUrl only (a candidate, no issue)
            mode sandbox: drawingRenderUploadUrl only, the PDF as sandbox.pdf
                          (a part type's reference render, or a sandbox's own
                          render: no drawing, no issue, DRAWING_TEMPLATES.md
                          §4; register is the portal's, written in
                          finishDrawingRender)
  finishDrawingRender { storage_path, file_name, sha256, result }
            result carries dimension_list_sha256, geometry_sha256,
            spec_body_sha256, patch_sha256, verify, unmatched_overrides,
            unmatched_rules (pair rules that paired no holes) and artifacts { pdf, pngs[], dimensions, entities } (storage paths)

A sandbox's own render (DRAWING_TEMPLATES.md §4.4, §5.3; mode sandbox, the poll's purpose "try"):
  the poll carries type_body (the sandbox's working copy: a canonical JSON STRING) and type_body_sha256
  beside the Base's spec_body. The string is hashed as received (it must equal the fingerprint), written
  byte for byte to <temp>/type.json — never under specs/, never re-serialised, never YAML — and handed
  to drawset as --type; the engine composes Base + type. The engine's echo of the fingerprint must equal
  it, and the finish result carries it with the per-rule keys of DRAWSET_SUMMARY (rules, base_default,
  rule_findings, overlaps, lost_partners, not_drawn_yet, edges, layout, bands_moved, rule_rows,
  shall_be, misprints). A type body on any other mode is refused at claim.
  drawset exit 4 = a NAMED failure before any sheet (an edge test that cannot tell, a rule the selector
  cannot evaluate; `failure` and `failure_kind` in the summary). In mode sandbox that is a RESULT:
  render is reported failed with the reason, verify and upload skipped, nothing is uploaded, and
  finishDrawingRender { job_id, source_sha256, result: { failure, failure_kind, rule_findings, edges,
  type_body_sha256, spec_sha256, spec_body_sha256, source_sha256, drawset_version, verify_ok: false,
  artifacts: null } } carries no file. In any other mode exit 4 fails the job with the reason in words.

A type body on a real render (DRAWING_TEMPLATES.md §5.5, decision 8): an issue or iterate job of a drawing that
  is on a type version carries type_body + type_body_sha256 too (spec_body is then the Base's). It is drawn the
  same way (--type from the job's temp folder), the engine's echo is checked and the finish result carries
  type_body_sha256. There exit 4 fails the job with the reason in words.

The title block names the template (decision 11): title_block.template ("Side panel v2 · Base v3", "Base v3";
  absent for a legacy per-part spec) is printed in the change column under "From CAD Rev …" by the temp spec's
  `change` lines. No engine flag: the line is text the spec already carries.

Mode preview (DRAWING_TEMPLATES.md §5.3; one row of a put-forward sandbox, the poll's purpose "preview"):
  the poll carries `candidate` { spec_body, spec_body_sha256, type_body | null, type_body_sha256 | null,
  title_block } and, for a row that has a drawing, `before` (the same five: what the drawing is on now);
  ONE spec_patch for both sides (the drawing's own). Both sides are drawn from the same STEP bytes, each in
  its own folder (<temp>/before/, <temp>/candidate/) with its own temp spec and its own type.json.
  download  as above
  render    before (when present), then candidate. Exit 0, 3 and 4 are results; a crash, a timeout or an
            engine that echoes another type fingerprint fails the job
  verify    per side the summary, the sidecar and the STEP sha; the two sets of sheet PNGs compared pixel by
            pixel with the title block rectangle masked (sheets_identical); geometry_same. Reported passed
            when the candidate passes, else failed with its reason, and the job goes on
  upload    whatever the verdict, nothing from a side that exited 4: the candidate's preview.pdf,
            <set>_sN.png, dimensions.json, entities.json; the current side's before_<set>_sN.png and
            before_dimensions.json. drawingRenderUploadUrl only
  finishDrawingRender { job_id, source_sha256, storage_path: <candidate pdf | null>, file_name, sha256,
            result: { mode: "preview", drawset_version, source_sha256, verify_ok, sheets_identical,
            sheets_compare, geometry_same, spec_body_sha256, type_body_sha256, patch_sha256, before: side | null,
            candidate: side, artifacts: { before: { pngs, dimensions } | null, candidate: { pdf, pngs,
            dimensions, entities } } } }
  Nothing is registered: no drawing, no issue, no document.

Release facts on paper (DRAWING_CONTROLS.md §5 step 3, title-block form 2):
  stamp     modes issue and iterate, between verify and upload: when the poll carries `stamp` (the facts the
            portal froze: article, hand, twin, why, why_more, url) and the sidecar says title_block_form 2,
            drawstamp.py writes DRAFT, the facts, the QR and "dl <8 hex>" onto a COPY of the PDF
            (<name>.draft.pdf). The stamped copy is the stored file (issue: docUploadUrl; iterate: storage_path);
            the clean PDF stays artifacts.pdf and the copy is artifacts.pdf_draft. sha256 is the stored file's,
            pdf_clean_sha256 the clean one's; the result carries title_block_form and stamp (what was stamped,
            minus status). Otherwise the step is skipped with the reason and nothing changes.
  release   a short job: download the issue's clean PDF (base.url, sha checked) and the superseded issue's file
            (supersede.url) -> stamp released (the frozen facts plus Approved, no watermark) and SUPERSEDED onto a
            copy of the prior file -> upload both under renders/<job>/ -> finishDrawingRender { job_id,
            mode: "release", result: { released: { storage_path, sha256, file_name }, superseded: {…} | null,
            superseded_error, drawset_version } }. The portal flips the revision row to released only then.
            A prior file the stamp refuses (it cannot read it) does not stop the release: superseded is null and
            superseded_error says why.
            supersede_only (a hand upload or a form-1 issue released by a flip replaced a stamped issue): base and
            stamp are null; only the SUPERSEDED copy is made and uploaded; result.released is null.

Modes features and catch (DRAWING_TEMPLATES.md §3.9; a part type's template item, no drawing, no render):
  features  download (as above, sha checked) -> render = catch.py features STEP -> verify, upload skipped;
            finishDrawingRender { job_id, result: { mode, features_format, features, cad_sha256, drawset_version } }
  catch     download skipped -> render = catch.py catch <the poll's catch_input> -> verify, upload skipped;
            finishDrawingRender { job_id, result: { mode, catch, drawset_version } }
  No regression pass, no PDF, no upload, nothing written to specs/.

Any failure -> finishDrawingRender { job_id, error }; the portal marks the
running step failed and the rest skipped. A 409 from a report means the
portal closed the job (cancelled, timed out): the worker stops that job and
does not finish it. On start and every 5 min: registerDrawingSpecs from
specs/*.yaml, each with its parsed body (the portal versions the bodies,
DYNAMIC_DRAWINGS.md §3.2). The Base (flat_panel) is the portal's alone once it
has a version there (decision 8): the portal answers `refused` for it, makes no
version from the Mac's file, and the mirror puts the file back.

The loop runs on the system python3 with the standard library only. The
venv python (OCP, matplotlib, pyyaml ...) is shelled out to for drawset and,
when pyyaml is not importable here, for reading and writing YAML.

Token: PORTAL_TOKEN in the environment, else "token" in the add-in's
config.json (token_file). Read again on every call, so a reconnect in Fusion
is picked up without restarting the worker. No password is ever stored.
"""
from __future__ import annotations

import argparse
import datetime
import glob
import hashlib
import json
import logging
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG_FILE = os.path.join(HERE, "config.json")
LOG_FILE = os.path.join(HERE, "worker.log")

# config.example.json, verbatim: config.json overrides key by key.
DEFAULTS = {
    "portal_url": "https://iwoqujpwhsoywudjtsnj.supabase.co/functions/v1/portal-api",
    "token_file": "../../fusion-addin/RushroomPIM/config.json",
    "drawset_dir": "/Users/famqvick/Documents/Claude/Projects/VALCYRA Interiors/fusion_scripts",
    "python": "/Users/famqvick/.venvs/valcyra-draw/bin/python",
    "poll_seconds": 5,
}

STEPS = ("download", "render", "verify", "upload")   # claim and register are the portal's
# an issue or iterate render stamps its release facts onto a copy of the PDF between verify and upload
# (DRAWING_CONTROLS §5 step 3, drawstamp.py); sandbox, preview, features and catch keep STEPS
STAMPED_STEPS = ("download", "render", "verify", "stamp", "upload")
# release: no render, no verify (the portal skips both when it queues the job); stamp the issue's clean PDF
RELEASE_STEPS = ("download", "stamp", "upload")
STAMP_MODES = ("issue", "iterate")
TITLE_BLOCK_FORM = 2            # the sidecar's title_block_form a stamp needs; absent = form 1, never stamped
DRAWSTAMP_TIMEOUT_S = 120
# features / catch: a template item's catch.py run, no render, no PDF, no upload (DRAWING_TEMPLATES.md §3.9, §10.3 item 13)
TEMPLATE_MODES = ("features", "catch")
# sandbox: a template item's render, no drawing (DRAWING_TEMPLATES.md §4); preview: one row of a put-forward sandbox (§5.3)
MODES = ("issue", "iterate", "sandbox") + ("preview",) + TEMPLATE_MODES + ("release",)
TYPED_MODES = ("sandbox", "preview", "issue", "iterate")    # the modes that draw, and so may carry a type body
SANDBOX_PDF = "sandbox.pdf"
PREVIEW_PDF = "preview.pdf"     # a preview row's candidate; the current side uploads sheets and rows only, named before_*
TEMPLATE_LINE_MAX = 28          # characters of one line in the title block's change column (29 mm at 5.3 pt)
TEMPLATE_LINES_MAX = 4          # the block draws 7 lines; three are the CAD revision, "Rendered by drawset" and the date
TYPE_BODY_FILE = "type.json"    # a sandbox's working copy, in the job's temp folder only (never under specs/)
# the keys of DRAWSET_SUMMARY copied into the finish result (rule keys of a composed render; text_overlaps on every render)
RULE_SUMMARY_KEYS = ("rules", "base_default", "base_default_holes", "rule_findings", "overlaps", "lost_partners",
                     "not_drawn_yet", "edges", "layout", "bands_moved", "rule_rows", "shall_be", "misprints",
                     "text_overlaps", "text_overlaps_n")
PART_NUMBER = re.compile(r"RR-\d{6}-[A-Z0-9]{8}")
REGISTER_EVERY_S = 300          # registerDrawingSpecs on start and every 5 min (the portal calls a worker absent after 10)
REGISTER_RETRY_S = 60           # after a failed registration
DOWNLOAD_TIMEOUT_S = 120
DRAWSET_TIMEOUT_S = 600         # the portal fails a running job after 15 min; leave room for upload
PREVIEW_TIMEOUT_S = 300         # one side of a preview (two runs in one job, about 10 s each)
CATCH_TIMEOUT_S = 180           # catch.py: about 1 s to start, 0.1 s a STEP, milliseconds a part for a catch
UPLOAD_TIMEOUT_S = 180
CALL_TIMEOUT_S = 60
DETAIL_MAX = 600
_CLOSED = ("not running", "not found", "no longer running")

log = logging.getLogger("drawing-worker")


# ----------------------------------------------------------------- config, token

def load_config(path: str = CONFIG_FILE) -> dict:
    cfg = dict(DEFAULTS)
    cfg["_config_file"] = None
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            cfg.update(json.load(f))
        cfg["_config_file"] = path
    cfg["token_file"] = os.path.abspath(os.path.join(HERE, os.path.expanduser(str(cfg["token_file"]))))
    cfg["drawset_dir"] = os.path.abspath(os.path.expanduser(str(cfg["drawset_dir"])))
    cfg["python"] = os.path.expanduser(str(cfg["python"]))
    cfg["poll_seconds"] = max(1, int(cfg.get("poll_seconds") or DEFAULTS["poll_seconds"]))
    return cfg


def read_token(cfg: dict) -> tuple[str, dict]:
    """(token, add-in config). PORTAL_TOKEN wins; else the add-in's config.json.
    An expired add-in token counts as none."""
    env = os.environ.get("PORTAL_TOKEN", "").strip()
    if env:
        return env, {}
    try:
        with open(cfg["token_file"], encoding="utf-8") as f:
            tcfg = json.load(f)
    except Exception:
        return "", {}
    token = str(tcfg.get("token") or "").strip()
    expires = tcfg.get("token_expires_at")
    if token and expires and time.time() >= float(expires):
        return "", tcfg
    return token, tcfg


def agent_name(cfg: dict) -> str:
    """"Mathias · drawing worker · MacBook" — what the portal stores as claimed_by."""
    _, tcfg = read_token(cfg)
    who = tcfg.get("name") or tcfg.get("email") or "drawing worker"
    return "%s · drawing worker · %s" % (who, socket.gethostname())


# ----------------------------------------------------------------- portal client

class PortalError(RuntimeError):
    def __init__(self, message: str, status: int = 0):
        super().__init__(message)
        self.status = status


class Portal:
    """urllib POST {action, token, ...} to portal-api, the add-in's lib/portal.py shape."""

    def __init__(self, cfg: dict):
        self.cfg = cfg
        self.url = str(cfg["portal_url"])

    def token(self) -> str:
        tok, _ = read_token(self.cfg)
        if not tok:
            raise PortalError("no portal token: Connect to Portal in Fusion or set PORTAL_TOKEN", 401)
        return tok

    def call(self, action: str, **kwargs) -> dict:
        payload = {"action": action, "token": self.token(), **kwargs}
        req = urllib.request.Request(
            self.url, data=json.dumps(payload, default=str).encode("utf-8"),
            headers={"Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=CALL_TIMEOUT_S) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            body = {}
            try:
                body = json.loads(exc.read().decode("utf-8"))
            except Exception:
                pass
            raise PortalError(str(body.get("error") or "HTTP %d" % exc.code), exc.code)
        except urllib.error.URLError as exc:
            raise PortalError("portal unreachable: %s" % exc.reason)


def put_file(signed_url: str, path: str, content_type: str) -> None:
    with open(path, "rb") as f:
        data = f.read()
    req = urllib.request.Request(signed_url, data=data, headers={"Content-Type": content_type}, method="PUT")
    try:
        with urllib.request.urlopen(req, timeout=UPLOAD_TIMEOUT_S) as resp:
            if resp.status not in (200, 201):
                raise RuntimeError("upload returned HTTP %d" % resp.status)
    except urllib.error.HTTPError as exc:
        raise RuntimeError("upload failed: HTTP %d" % exc.code)


def sha256_of(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def sha256_text(text: str) -> str:
    """sha256 of a string exactly as received (utf-8). The portal hands the
    spec body and the patch as canonical JSON strings and compares this hash
    with its own; the worker must not re-serialise them."""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def jsonable(obj):
    """The object as json.dumps(default=str) would send it: YAML dates become
    strings, tuples lists. What registerDrawingSpecs carries as `body`."""
    return json.loads(json.dumps(obj, default=str))


def job_json(job: dict, key: str, sha_key: str):
    """(parsed, sha) for a poll field that is a canonical JSON string (spec_body,
    spec_patch), or (None, None) when the field is absent or null.

    The contract is a string: it is hashed byte for byte. A portal that sends
    the object instead cannot be hashed faithfully here, so its own sha
    (sha_key) is echoed and a warning is logged."""
    raw = job.get(key)
    if raw is None:
        return None, None
    if isinstance(raw, str):
        text = raw.strip()
        if not text or text == "null":
            return None, None
        try:
            parsed = json.loads(text)
        except ValueError as exc:
            raise StepFailed("%s is not JSON: %s" % (key, exc))
        if parsed is None:
            return None, None
        return parsed, sha256_text(raw)
    log.warning("%s arrived as %s, not a string: echoing the portal's %s", key, type(raw).__name__, sha_key)
    return raw, (str(job.get(sha_key) or "") or None)


# ----------------------------------------------------------------- yaml via venv

_YAML_LOAD = (
    "import json, sys, yaml\n"
    "d = yaml.safe_load(open(sys.argv[1], encoding='utf-8'))\n"
    "sys.stdout.write(json.dumps(d, default=str))\n"
)
_YAML_DUMP = (
    "import json, sys, yaml\n"
    "d = json.load(sys.stdin)\n"
    "sys.stdout.write(yaml.safe_dump(d, sort_keys=False, allow_unicode=True, width=120))\n"
)


def _venv(cfg: dict, code: str, args: list[str], stdin: str | None = None) -> str:
    # start_new_session: a Ctrl-C in the terminal must reach the worker only,
    # which finishes the running job before it stops; the child must not die.
    r = subprocess.run([cfg["python"], "-c", code] + args, input=stdin, capture_output=True, text=True, timeout=60,
                       start_new_session=True)
    if r.returncode != 0:
        raise RuntimeError((r.stderr or r.stdout).strip().splitlines()[-1] if (r.stderr or r.stdout).strip() else "venv python exit %d" % r.returncode)
    return r.stdout


def load_yaml(path: str, cfg: dict) -> dict:
    try:
        import yaml  # type: ignore
    except ImportError:
        return json.loads(_venv(cfg, _YAML_LOAD, [path])) or {}
    with open(path, encoding="utf-8") as f:
        return yaml.safe_load(f) or {}


def dump_yaml(data: dict, cfg: dict) -> str:
    try:
        import yaml  # type: ignore
    except ImportError:
        return _venv(cfg, _YAML_DUMP, [], stdin=json.dumps(data, default=str))
    return yaml.safe_dump(json.loads(json.dumps(data, default=str)), sort_keys=False, allow_unicode=True, width=120)


# ----------------------------------------------------------------- spec catalogue

def specs_dir(cfg: dict) -> str:
    return os.path.join(cfg["drawset_dir"], "specs")


def spec_catalogue(cfg: dict) -> list[dict]:
    """[{ name, title, parts, part_numbers, template, body }] for specs/*.yaml —
    the registerDrawingSpecs body. `body` is the parsed YAML as a JSON object:
    the portal keeps every distinct body as an immutable drawing_spec_versions
    row and computes body_sha256 itself (canonical JSON is the portal's, not
    ours). A spec that does not parse is logged and left out."""
    out = []
    for path in sorted(glob.glob(os.path.join(specs_dir(cfg), "*.yaml"))):
        name = os.path.splitext(os.path.basename(path))[0]
        try:
            spec = load_yaml(path, cfg)
        except Exception as exc:
            log.warning("spec %s skipped: %s", name, exc)
            continue
        parts = spec.get("parts") or []
        numbers: list[str] = []
        for p in parts:
            step = str(p.get("step", "")) if isinstance(p, dict) else ""
            for m in PART_NUMBER.findall(os.path.basename(step)):
                if m not in numbers:
                    numbers.append(m)
        title = spec.get("title")
        # a template (template: <kind>, no parts) is registered with no part numbers: it applies to any part
        out.append({"name": name, "title": str(title) if title is not None else None,
                    "parts": len(parts), "part_numbers": numbers, "template": bool(spec.get("template")),
                    "body": jsonable(spec)})
    return out


def register_specs(portal: Portal, cfg: dict, agent: str) -> dict:
    if not os.path.isdir(specs_dir(cfg)):
        log.error("specs folder missing, nothing registered: %s", specs_dir(cfg))
        return {}
    specs = spec_catalogue(cfg)
    r = portal.call("registerDrawingSpecs", agent=agent, specs=specs)
    log.info("registered %d specs (with bodies): %s", len(specs), ", ".join(s["name"] for s in specs) or "-")
    r = r if isinstance(r, dict) else {}
    for line, edited in refused_lines(r):
        # one way in (decision 8): the portal made no version from this file. Said aloud when the file differs
        # from the portal's current version (a hand edit; the mirror puts it back), quietly otherwise.
        log.log(logging.WARNING if edited else logging.DEBUG, "%s", line)
    return r


def refused_lines(answer: dict) -> list[tuple[str, bool]]:
    """[(line, edited)] for registerDrawingSpecs' `refused` list: "flat_panel: change the Base on Drawing Templates".
    edited = the body this worker sent is not the portal's current version of that name."""
    out = []
    answer = answer if isinstance(answer, dict) else {}
    sent = answer.get("sent") if isinstance(answer.get("sent"), dict) else {}
    current = {str(t.get("name")): str(t.get("body_sha256") or "") for t in (answer.get("templates") or []) if isinstance(t, dict)}
    for x in answer.get("refused") or []:
        if not isinstance(x, dict) or not x.get("name"):
            continue
        name = str(x["name"])
        reason = str(x.get("reason") or "not registered").strip()
        edited = name not in sent or name not in current or str(sent[name]) != current[name]
        out.append(("%s: %s%s" % (name, reason[:1].lower() + reason[1:], "; the file is put back" if edited else ""), edited))
    return out


# ----------------------------------------------------------------- template mirror

class Mirror:
    """specs/<name>.yaml mirrors the portal's CURRENT template version (docs/DRAWING_DIALOGUE.md §5): a
    template-scope turn promotes a new version in the portal, and the file on this Mac follows it. `known`
    holds, per template name, the body sha the file is believed to carry: what registerDrawingSpecs hashed
    for the body this worker sent, or the version last written here. The poll answer's `templates` list
    names the current sha per template; a difference means fetch and write (the previous file kept as
    .bak). Since Drawing Templates phase 6 (decision 8) the Base has one way in: a hand edit of its file on
    the Mac registers nothing (the portal answers `refused` and still says which sha was sent), so the
    difference shows here and the file is written back from the portal's current version."""

    def __init__(self):
        self.known: dict[str, str] = {}

    def after_register(self, portal: Portal, cfg: dict, answer: dict) -> None:
        for name, sha in (answer.get("sent") or {}).items():
            self.known[str(name)] = str(sha)
        self.sync(portal, cfg, answer.get("templates") or [])

    def sync(self, portal: Portal, cfg: dict, templates: list) -> None:
        for t in templates or []:
            if not isinstance(t, dict) or not t.get("name") or not t.get("body_sha256"):
                continue
            name = str(t["name"]); sha = str(t["body_sha256"])
            if self.known.get(name) == sha:
                continue
            try:
                self.write(portal, cfg, name, sha, t.get("version"), t.get("origin"))
            except Exception as exc:
                log.warning("template mirror %s: %s", name, exc)

    def write(self, portal: Portal, cfg: dict, name: str, sha: str, version, origin) -> None:
        r = portal.call("getDrawingSpecVersion", name=name)
        v = r.get("version") if isinstance(r, dict) else None
        if not isinstance(v, dict) or not isinstance(v.get("body"), dict):
            raise RuntimeError("no body for %s" % name)
        if str(v.get("body_sha256") or "") != sha:
            sha = str(v.get("body_sha256") or sha)
        path = os.path.join(specs_dir(cfg), name + ".yaml")
        if os.path.exists(path):
            shutil.copyfile(path, path + ".bak")
        text = dump_yaml(v["body"], cfg)
        header = "# Mirror of the portal's %s v%s (%s, %s). Written by the drawing worker; it is changed on Drawing Templates in the portal.\n# An edit of this file makes no version and is overwritten at the next registration (docs/DRAWING_TEMPLATES.md §5.5).\n" % (
            name, v.get("version", version or "?"), v.get("origin", origin or "?"), str(v.get("created_at") or "")[:19])
        with open(path, "w", encoding="utf-8") as f:
            f.write(header + text)
        self.known[name] = sha
        log.info("%s.yaml <- v%s (%s)", name, v.get("version", version or "?"), v.get("origin", origin or "portal"))


# ----------------------------------------------------------------- temp spec

class StepFailed(Exception):
    """Raised inside a step body with the detail the portal should show."""


class JobClosed(Exception):
    """The portal no longer has this job as running (409): nothing more is
    reported or finished on its behalf."""


def safe_set_name(number: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "_", number).strip("_") or "drawing"


def template_lines(tb: dict) -> list[str]:
    """The title block's line naming the template a sheet was drawn with (decision 11): title_block.template,
    "Side panel v2 · Base v3" or "Base v3". Absent or blank (a legacy per-part spec): no line. One line when it
    fits the change column, else one line per " · " part, each cut to the column with its version kept."""
    raw = (tb or {}).get("template")
    text = " ".join(raw.split()) if isinstance(raw, str) else ""
    if not text:
        return []
    if len(text) <= TEMPLATE_LINE_MAX:
        return [text]
    parts = [p.strip() for p in text.split(" · ") if p.strip()]
    return [_cut_template_part(p) for p in parts][:TEMPLATE_LINES_MAX]


def _cut_template_part(part: str) -> str:
    """One part of the template line cut to the column. The NAME is shortened, never the version it ends in:
    "Adjustable shelf with pin rows v12" reads "Adjustable shelf with p… v12", so the sheet still names the version."""
    if len(part) <= TEMPLATE_LINE_MAX:
        return part
    m = re.match(r"^(.*\S)\s+(v\d+)$", part)
    if m and len(m.group(2)) + 3 <= TEMPLATE_LINE_MAX:
        keep = TEMPLATE_LINE_MAX - len(m.group(2)) - 2      # the ellipsis and the space before the version
        return m.group(1)[:keep].rstrip() + "… " + m.group(2)
    return part[:TEMPLATE_LINE_MAX - 1].rstrip() + "…"


def build_temp_spec(spec: dict, step_path: str, title_block: dict, cad_sha256: str, today: str) -> dict:
    """The spec drawset renders: the original with parts[0].step = the
    downloaded STEP and the title-block facts from the portal. Multi-part
    specs are refused — a render job draws one part."""
    parts = spec.get("parts") or []
    template = bool(spec.get("template"))
    if template:
        # a template names no part: the job's STEP is the part, the job's title block names it
        if parts:
            raise StepFailed("template %s must not list parts" % spec.get("template"))
    elif len(parts) != 1:
        raise StepFailed("spec has %d parts; a render job draws one part" % len(parts))
    tb = title_block or {}
    number = str(tb.get("drawing_number") or "").strip()
    issue = str(tb.get("issue") or "").strip()
    if not number or not issue:
        raise StepFailed("title_block lacks drawing_number or issue")
    date = str(tb.get("date") or today)[:10]
    sha8 = str(tb.get("cad_sha8") or cad_sha256[:8])
    rev = str(tb.get("cad_revision") or "?")
    out = dict(spec)
    part = dict(parts[0]) if parts else {"label": str(tb.get("part_name") or tb.get("part_number") or "Part")}
    part["step"] = os.path.abspath(step_path)
    out["parts"] = [part]
    if template or not out.get("title"):
        title = str(tb.get("title") or tb.get("part_name") or tb.get("part_number") or "").strip()
        if not title:
            raise StepFailed("template render: title_block lacks title and part_name")
        out["title"] = title
    out["drawing_number"] = number
    out["issue"] = issue
    out["date"] = date
    out["set_name"] = safe_set_name(number)
    out["change"] = ["From CAD Rev %s · %s" % (rev, sha8)] + template_lines(tb) + ["Rendered by drawset", date]
    # a spec's title stays what the spec says; a template takes the job's drawing title (else the
    # part name); title_block (when the spec has none) is built by drawset from title + the part's size
    return out


# the engine files every render runs: drawset.py imports door_dwg.py (the drawing primitives), house_style.py
# (the Base's House style, which sets door_dwg's and drawset's globals) and title_form.py (the title block's
# cells), so an edit to any draws differently; drawstamp.py writes the release facts onto the drawn PDF
RENDER_FILES = ("drawset.py", "door_dwg.py", "house_style.py", "specs", "title_form.py", "drawstamp.py", "recipe_kit.py", "recipes")


def drawset_version(cfg: dict, also: tuple = ()) -> str:
    """git short hash (+ "-dirty" when a RENDER_FILES file differs from HEAD) when the drawset folder is itself a repo, else drawset.py's mtime.
    also: further engine files a job ran (features / catch: catch.py, step2d.py), checked for -dirty too."""
    d = cfg["drawset_dir"]
    try:
        r = subprocess.run(["git", "-C", d, "rev-parse", "--show-toplevel", "--short", "HEAD"],
                           capture_output=True, text=True, timeout=10)
        lines = r.stdout.strip().splitlines()
        if r.returncode == 0 and len(lines) == 2 and os.path.realpath(lines[0]) == os.path.realpath(d):
            # uncommitted renderer code draws differently from HEAD: say so, or an issue traces to the wrong renderer
            st = subprocess.run(["git", "-C", d, "status", "--porcelain", "--"] + list(RENDER_FILES) + list(also),
                                capture_output=True, text=True, timeout=10)
            dirty = st.returncode != 0 or bool(st.stdout.strip())
            return "git " + lines[1] + ("-dirty" if dirty else "")
    except Exception:
        pass
    try:
        m = os.path.getmtime(os.path.join(d, "drawset.py"))
        return "mtime " + datetime.datetime.fromtimestamp(m).isoformat(timespec="seconds")
    except Exception:
        return "unknown"


def count_pdf_pages(path: str) -> int:
    """Page objects in the PDF (matplotlib writes them uncompressed); 0 when none found."""
    try:
        with open(path, "rb") as f:
            data = f.read()
        return len(re.findall(rb"/Type\s*/Page(?![s/\w])", data))
    except Exception:
        return 0


# ----------------------------------------------------------------- the release stamp (DRAWING_CONTROLS §5 step 3)

STAMP_KEYS = ("article", "hand", "twin", "why", "why_more", "url")      # the poll's frozen facts (contract §3.2)


def stamp_json(job_stamp: dict, status: str, dl_sha8, approved=None) -> dict:
    """The stamp.json drawstamp.py reads (contract §7.3): the poll's facts, the dimension list's first 8 hex from
    the sidecar, the status and, for a released issue only, Approved."""
    src = job_stamp if isinstance(job_stamp, dict) else {}
    out = {"status": status, "approved": approved if status == "released" else None}
    for k in STAMP_KEYS:
        out[k] = src.get(k)
    out["why_more"] = int(out.get("why_more") or 0)
    out["dl_sha8"] = dl_sha8
    return out


def run_drawstamp(cfg: dict, in_pdf: str, out_pdf: str, stamp: dict, folder: str) -> dict:
    """python drawstamp.py --in <pdf> --out <pdf> --stamp <stamp.json> in the drawset folder. The input is never
    modified; the output is a new file. → the DRAWSTAMP answer ({pages, sha256, form, qr_version, font}).
    A refusal (exit 4, DRAWSTAMP_FAILURE) fails the step with the stamp's own words."""
    if not os.path.exists(os.path.join(cfg["drawset_dir"], "drawstamp.py")):
        raise StepFailed("drawstamp.py not found in %s; update the drawset folder" % cfg["drawset_dir"])
    stamp_path = os.path.join(folder, "stamp.%s.json" % stamp.get("status", "x"))
    with open(stamp_path, "w", encoding="utf-8") as f:
        json.dump(stamp, f, ensure_ascii=False)
    cmd = [cfg["python"], "drawstamp.py", "--in", in_pdf, "--out", out_pdf, "--stamp", stamp_path]
    log.info("%s (cwd %s)", " ".join(cmd), cfg["drawset_dir"])
    try:
        proc = subprocess.run(cmd, cwd=cfg["drawset_dir"], capture_output=True, text=True, timeout=DRAWSTAMP_TIMEOUT_S,
                              start_new_session=True)
    except subprocess.TimeoutExpired:
        raise StepFailed("drawstamp did not finish within %d s" % DRAWSTAMP_TIMEOUT_S)
    out = proc.stdout or ""
    for line in out.splitlines():
        if line.startswith("DRAWSTAMP_FAILURE "):
            try:
                failure = json.loads(line[len("DRAWSTAMP_FAILURE "):]).get("failure")
            except ValueError:
                failure = None
            raise StepFailed(str(failure or "stamp: refused"))
    if proc.returncode != 0:
        raise StepFailed("drawstamp exit %d: %s" % (proc.returncode, _tail(proc.stderr or out)))
    answer = None
    for line in out.splitlines():
        if line.startswith("DRAWSTAMP "):
            try:
                answer = json.loads(line[len("DRAWSTAMP "):])
            except ValueError:
                answer = None
    if not isinstance(answer, dict) or not os.path.exists(out_pdf):
        raise StepFailed("drawstamp wrote no stamped PDF: %s" % _tail(proc.stderr or out))
    got = sha256_of(out_pdf)
    if str(answer.get("sha256") or "").lower() != got:
        raise StepFailed("the stamped PDF differs from what drawstamp reported")
    return answer


def download_file(url: str, path: str) -> tuple[str, int]:
    """GET url to path; (sha256, bytes)."""
    h = hashlib.sha256()
    n = 0
    with urllib.request.urlopen(urllib.request.Request(url), timeout=DOWNLOAD_TIMEOUT_S) as resp, open(path, "wb") as f:
        for chunk in iter(lambda: resp.read(1024 * 1024), b""):
            f.write(chunk)
            h.update(chunk)
            n += len(chunk)
    return h.hexdigest(), n


def _tail(text: str, n: int = 5) -> str:
    lines = [l for l in (text or "").strip().splitlines() if l.strip()]
    return " | ".join(l.strip() for l in lines[-n:])


ARTIFACT_KINDS = ("pdf", "dimensions", "entities")      # one file each; "pngs" is a list


def local_artifacts(summary, pdf_path: str, set_name: str, png_dir: str) -> dict:
    """{ pdf, pngs: [...], dimensions, entities } as local paths: drawset's
    summary.artifacts when it carries them, else the files drawset writes
    beside the PDF (<set>_dimensions.json, <set>_entities.json, <set>_s<N>.png
    in the --png folder). Only files that exist are listed; the PDF always is."""
    out: dict = {"pdf": pdf_path, "pngs": [], "dimensions": None, "entities": None}
    art = (summary or {}).get("artifacts") if isinstance(summary, dict) else None
    if isinstance(art, dict):
        for k in ("dimensions", "entities"):
            p = art.get(k)
            if p and os.path.exists(str(p)):
                out[k] = str(p)
        out["pngs"] = [str(p) for p in (art.get("pngs") or []) if p and os.path.exists(str(p))]
        if art.get("pdf") and os.path.exists(str(art["pdf"])):
            out["pdf"] = str(art["pdf"])
    out_dir = os.path.dirname(pdf_path)
    if not out["dimensions"]:
        p = os.path.join(out_dir, "%s_dimensions.json" % set_name)
        out["dimensions"] = p if os.path.exists(p) else None
    if not out["entities"]:
        p = os.path.join(out_dir, "%s_entities.json" % set_name)
        out["entities"] = p if os.path.exists(p) else None
    if not out["pngs"] and png_dir and os.path.isdir(png_dir):
        pngs = glob.glob(os.path.join(png_dir, "%s_s*.png" % glob.escape(set_name)))

        def sheet_no(p: str) -> int:
            m = re.search(r"_s(\d+)\.png$", p)
            return int(m.group(1)) if m else 0

        out["pngs"] = sorted(pngs, key=sheet_no)
    return out


def _parse_summary(stdout: str):
    """drawset's machine-readable verdict (Phase 0 of DYNAMIC_DRAWINGS.md): the last DRAWSET_SUMMARY line, or None."""
    for line in reversed(stdout.splitlines()):
        if line.startswith("DRAWSET_SUMMARY "):
            try:
                return json.loads(line[len("DRAWSET_SUMMARY "):])
            except ValueError:
                return None
    return None


def _summary_reason(summary: dict) -> str:
    """The one line to show for a failed verdict, from the summary itself."""
    rt = summary.get("round_trip") or {}
    if rt.get("mismatches"):
        return "round trip: %d of %d dimensions differ from the STEP" % (rt["mismatches"], rt.get("n", 0))
    missing = summary.get("completeness_missing") or []
    if missing:
        shown = ", ".join("%s %s" % (m[0], m[1]) for m in missing[:4])
        return "completeness: %d features without a dimension (%s%s)" % (len(missing), shown, ", …" if len(missing) > 4 else "")
    dup = summary.get("duplicate_callouts") or {}
    if dup:
        return "holes with other than one callout: %s" % ", ".join(sorted(dup))
    for f in summary.get("fusion") or []:
        if not f.get("ok", True):
            return "Fusion cross-check (%s): %d differences" % (f.get("part"), len(f.get("differences") or []))
    # what a type's rules add (drawing templates phases 3 and 4): the first finding in the engine's own words
    findings = summary.get("rule_findings") or []
    if findings:
        return str(findings[0])
    rows = (summary.get("rule_rows") or {}).get("mismatches") or []
    if rows:
        return "%d row%s from what the rules resolve" % (len(rows), " differs" if len(rows) == 1 else "s differ")
    shall = (summary.get("shall_be") or {}).get("findings") or []
    if shall:
        return str(shall[0])
    misprints = summary.get("misprints") or []
    if misprints:
        return "%d misprint%s" % (len(misprints), "" if len(misprints) == 1 else "s")
    if summary.get("regression") != "OK":
        return "regression: the same STEP rendered twice gave different dimension lists"
    return "verification failed"


def _verify_reason(stdout: str) -> str:
    """The line to show for a FAIL: the first failing check line, else the summary."""
    lines = stdout.splitlines()
    fails = [l.strip() for l in lines if "FAIL" in l]
    for l in fails:
        if not l.startswith("==="):
            return l
    for l in lines:
        m = re.search(r"(\d+) mismatches|(\d+) features without a dimension|(\d+) differences", l)
        if m and int(next(g for g in m.groups() if g)) > 0:
            return l.strip()
    return fails[0] if fails else "verification failed"


# ----------------------------------------------------------------- the two sides of a preview, as pixels

# Run with the venv python (numpy, PIL): the loop itself stays standard library only. stdin = [[before, after], ...].
# The title block's CHANGE COLUMN is masked, and nothing else of it: that column carries the line naming the
# template, which differs between the sides by design. The rest of the block is compared: the general tolerance,
# the scale and the sheet count are printed there and nowhere else, so a Base change to the general tolerance must
# read as a difference. drawset.title_block draws the block 255 x 56 mm, 10 mm from the right and the bottom edge
# of the sheet; the column is its first 37 mm (x0 .. x0 + 37); 1 mm padding for the frame lines
# (test_worker_preview_real.py guards this copy against the engine). A template line longer than the column
# would count as a difference, never as "no difference".
_SHEETS_COMPARE = (
    "import json, math, sys\n"
    "import numpy as np\n"
    "from PIL import Image\n"
    "out = []\n"
    "for i, (a, b) in enumerate(json.load(sys.stdin)):\n"
    "    A = np.asarray(Image.open(a).convert('RGB')); B = np.asarray(Image.open(b).convert('RGB'))\n"
    "    if A.shape != B.shape:\n"
    "        out.append({'sheet': i + 1, 'same': False, 'differing_px': None, 'masked_px': None}); continue\n"
    "    h, w = A.shape[:2]\n"
    "    W = 420.0 if w > h else 297.0\n"
    "    s = w / W\n"
    "    x0 = max(0, int(math.floor((W - 266.0) * s))); x1 = min(w, int(math.ceil((W - 227.0) * s)))\n"
    "    y0 = max(0, int(math.floor(h - 67.0 * s))); y1 = min(h, int(math.ceil(h - 9.0 * s)))\n"
    "    d = (A != B).any(axis=2)\n"
    "    inside = int(d[y0:y1, x0:x1].sum())\n"
    "    d[y0:y1, x0:x1] = False\n"
    "    n = int(d.sum())\n"
    "    out.append({'sheet': i + 1, 'same': n == 0, 'differing_px': n, 'masked_px': inside})\n"
    "sys.stdout.write(json.dumps(out))\n"
)


def sheets_identical(cfg: dict, before_pngs, after_pngs) -> dict:
    """{ identical: True | False | None, sheets: [{ sheet, same, differing_px, masked_px }] }: the current side's
    sheets against the candidate's, pixel by pixel, the title block's change column left out. None when a side has no
    sheets (a part without a drawing, a named failure); False when the number of sheets or a sheet's size differs.
    differing_px counts pixels outside the rectangle, masked_px those inside it."""
    if not before_pngs or not after_pngs:
        return {"identical": None, "sheets": []}
    if len(before_pngs) != len(after_pngs):
        return {"identical": False, "sheets": [], "before": len(before_pngs), "after": len(after_pngs)}
    pairs = [[str(b), str(a)] for b, a in zip(before_pngs, after_pngs)]
    sheets = json.loads(_venv(cfg, _SHEETS_COMPARE, [], stdin=json.dumps(pairs)))
    return {"identical": all(s.get("same") is True for s in sheets), "sheets": sheets}


# ----------------------------------------------------------------- one job

def _present(raw) -> bool:
    """A poll field that carries a value: not absent, null, empty or the string "null"."""
    if raw is None:
        return False
    if isinstance(raw, str):
        return raw.strip() not in ("", "null")
    return True


def claim_refusal(job: dict, mode: str) -> str | None:
    """Why a claimed job is refused before download, or None. A mode this worker
    does not know fails at once; a sandbox job needs a spec_body and takes no patch;
    a preview needs a candidate, a template item and a STEP."""
    if mode not in MODES:
        return "Unknown mode %s" % mode
    # a type body (a sandbox's working copy, or a type version's rules) travels as a string with its fingerprint,
    # to a job that draws: a sandbox render, a preview, and an issue or iteration of a drawing on a type version
    if job.get("type_body") is not None:
        if mode not in TYPED_MODES:
            return "%s takes no type body" % mode.capitalize()
        if not isinstance(job.get("type_body"), str) or not _present(job.get("type_body")) \
                or not _present(job.get("type_body_sha256")):
            return "Type body without its fingerprint"
    if mode == "preview":
        cand = job.get("candidate")
        if not isinstance(cand, dict) or not _present(cand.get("spec_body")):
            return "Preview needs a candidate"
        if not _present(job.get("template_item_id")):
            return "Preview needs a template_item_id"
        if not _present(job.get("step_url")):
            return "Preview needs a step_url"
        before = job.get("before")
        if before is not None and (not isinstance(before, dict) or not _present(before.get("spec_body"))):
            return "Preview's current side has no spec_body"
        for side in (before, cand):
            if side is not None and side.get("type_body") is not None and (
                    not isinstance(side.get("type_body"), str) or not _present(side.get("type_body"))
                    or not _present(side.get("type_body_sha256"))):
                return "Type body without its fingerprint"
    if mode == "sandbox":
        if not _present(job.get("spec_body")):
            return "Sandbox needs a spec_body"
        if _present(job.get("spec_patch")):
            return "Sandbox takes no patch"
    if mode in TEMPLATE_MODES:
        if not _present(job.get("template_item_id")):
            return "%s needs a template_item_id" % mode.capitalize()
        if _present(job.get("spec_patch")):
            return "%s takes no patch" % mode.capitalize()
    if mode == "features" and not _present(job.get("step_url")):
        return "Features needs a step_url"
    if mode == "release":
        sup = job.get("supersede")
        if job.get("supersede_only") is True:
            if not isinstance(sup, dict) or not _present(sup.get("url")) or not _present(sup.get("file_name")):
                return "Release's superseded issue has no file"
            return None
        base = job.get("base")
        if not isinstance(base, dict) or not _present(base.get("url")) or not _present(base.get("sha256")):
            return "Release needs the issue's clean PDF"
        stamp = job.get("stamp")
        if not isinstance(stamp, dict) or stamp.get("status") != "released" or not isinstance(stamp.get("approved"), dict):
            return "Release needs its stamp"
        if not _present(job.get("file_name")):
            return "Release needs a file name"
        if sup is not None and (not isinstance(sup, dict) or not _present(sup.get("url")) or not _present(sup.get("file_name"))):
            return "Release's superseded issue has no file"
        return None
    if mode == "catch":
        raw = job.get("catch_input")
        if isinstance(raw, str):
            try:
                raw = json.loads(raw) if raw.strip() else None
            except ValueError:
                return "Catch input is not JSON"
        if not isinstance(raw, dict):
            return "Catch needs a catch_input"
    return None


def part_label(job: dict) -> str:
    """The part a job is about, for the log: the title block's part number or name, else the job's component."""
    tb = job.get("title_block") or {}
    for v in (tb.get("part_number"), tb.get("part_name"), tb.get("title"), job.get("part_number"), job.get("part_name"),
              job.get("component_id")):
        if v not in (None, ""):
            return str(v)
    return "?"


def claim_line(job: dict, mode: str) -> str:
    """The "claimed" log line, worded per mode: an issue names its drawing and letter; a template job has
    neither, so it names the part (sandbox, features) or the parts (catch) and the template item."""
    tb = job.get("title_block") or {}
    short = str(job.get("id") or "")[:8]
    item = str(job.get("template_item_id") or "?")[:8]
    if mode == "catch":
        ci = job.get("catch_input")
        if isinstance(ci, str):
            try:
                ci = json.loads(ci)
            except ValueError:
                ci = None
        ci = ci if isinstance(ci, dict) else {}
        parts = ci.get("parts") or []
        mark = ci.get("mark") or None
        return "job %s: claimed · mode catch · template item %s · %d part%s · %d rule%s%s" % (
            short, item, len(parts), "" if len(parts) == 1 else "s", len(ci.get("rules") or []),
            "" if len(ci.get("rules") or []) == 1 else "s",
            " · mark %s" % mark.get("hole_id") if isinstance(mark, dict) else "")
    if mode == "features":
        return "job %s: claimed · mode features · %s · template item %s · %s" % (
            short, part_label(job), item, os.path.basename(str(job.get("step_file_name") or "")) or "?")
    if mode == "sandbox":
        type_sha = str(job.get("type_body_sha256") or "")
        return "job %s: claimed · mode sandbox · %s · template item %s · spec %s%s · from CAD Rev %s" % (
            short, part_label(job), item, job.get("spec"),
            " + type %s" % type_sha[:8] if job.get("type_body") is not None else "", tb.get("cad_revision") or "?")
    if mode == "preview":
        def side_words(side) -> str:
            if not isinstance(side, dict):
                return "no drawing"
            line = str((side.get("title_block") or {}).get("template") or "").strip()
            return "%s%s%s" % (str(side.get("spec_body_sha256") or "?")[:8],
                               " + type %s" % str(side.get("type_body_sha256") or "?")[:8] if side.get("type_body") is not None else "",
                               " (%s)" % line if line else "")
        return "job %s: claimed · mode preview · %s · template item %s · %s -> %s%s · from CAD Rev %s" % (
            short, part_label(job), item, side_words(job.get("before")), side_words(job.get("candidate")),
            " + patch" if _present(job.get("spec_patch")) else "", tb.get("cad_revision") or "?")
    if mode == "release":
        sup = job.get("supersede") if isinstance(job.get("supersede"), dict) else None
        if job.get("supersede_only") is True:
            return "job %s: claimed · mode release · Issue %s SUPERSEDED only" % (short, (sup or {}).get("issue") or "?")
        return "job %s: claimed · mode release · %s · %s%s" % (
            short, job.get("file_name") or "?", ((job.get("stamp") or {}).get("approved") or {}).get("name") or "?",
            " · supersedes Issue %s" % sup.get("issue") if sup else "")
    number = str(tb.get("drawing_number") or "").strip()
    issue = str(tb.get("issue") or job.get("issue") or "").strip()
    return "job %s: claimed · mode %s · %s Issue %s · %s · spec %s%s%s · from CAD Rev %s" % (
        short, mode, number or "?", issue or "?", part_label(job), job.get("spec"),
        " + type %s" % str(job.get("type_body_sha256") or "?")[:8] if job.get("type_body") is not None else "",
        " + patch" if job.get("spec_patch") not in (None, "", "null") else "", tb.get("cad_revision") or "?")


def run_job(job: dict, portal: Portal, cfg: dict) -> dict:
    """Execute one claimed job and close it with finishDrawingRender. Never
    raises except KeyboardInterrupt (after finishing the job with an error)."""
    job_id = str(job.get("id") or "")
    tb = job.get("title_block") or {}
    number = str(tb.get("drawing_number") or "").strip()
    issue = str(tb.get("issue") or job.get("issue") or "").strip()
    short = job_id[:8]
    mode = str(job.get("mode") or "issue").strip().lower()
    legacy_portal = "spec_body" not in job      # a portal before DYNAMIC_DRAWINGS Phase 2: no body, no patch, no artefact uploads
    tmp = tempfile.mkdtemp(prefix="drawing-worker-")
    st: dict = {}
    log.info("%s", claim_line(job, mode))

    def report(key: str, status: str, detail=None, data=None) -> None:
        kwargs = {"job_id": job_id, "key": key, "status": status}
        if detail is not None:
            kwargs["detail"] = str(detail)[:DETAIL_MAX]
        if data is not None:
            kwargs["data"] = data
        last = None
        for attempt in range(3):
            try:
                portal.call("reportDrawingRenderStep", **kwargs)
                return
            except PortalError as exc:
                if exc.status == 409 or any(m in str(exc).lower() for m in _CLOSED):
                    raise JobClosed(str(exc))
                last = exc
                log.warning("job %s: report %s/%s failed (%d): %s", short, key, status, attempt + 1, exc)
                time.sleep(2)
            except (TimeoutError, OSError) as exc:
                # A slow or dropped connection (urlopen raises TimeoutError, not
                # URLError, on a read timeout) is retried like any other failure.
                last = exc
                log.warning("job %s: report %s/%s timed out (%d): %s", short, key, status, attempt + 1, exc)
                time.sleep(2)
        raise RuntimeError("report %s lost: %s" % (key, last))

    # ---- step bodies -------------------------------------------------------
    def step_download():
        url = str(job.get("step_url") or "")
        name = os.path.basename(str(job.get("step_file_name") or "")) or "part.step"
        want = str(job.get("cad_sha256") or "").lower()
        st["want_sha"] = want
        if not url:
            raise StepFailed("job carries no step_url")
        # A STEP registered before the portal recorded shas has none: the
        # download's sha becomes the fact, and finishDrawingRender backfills it.
        path = os.path.join(tmp, name)
        h = hashlib.sha256()
        n = 0
        try:
            with urllib.request.urlopen(urllib.request.Request(url), timeout=DOWNLOAD_TIMEOUT_S) as resp, open(path, "wb") as f:
                for chunk in iter(lambda: resp.read(1024 * 1024), b""):
                    f.write(chunk)
                    h.update(chunk)
                    n += len(chunk)
        except urllib.error.HTTPError as exc:
            raise StepFailed("STEP download failed: HTTP %d" % exc.code)
        except urllib.error.URLError as exc:
            raise StepFailed("STEP download failed: %s" % exc.reason)
        got = h.hexdigest()
        if want and got != want:
            raise StepFailed("STEP sha differs from the registry")
        st["step_path"], st["step_sha256"], st["want_sha"] = path, got, got
        note = "" if want else " · registry had no sha, recorded"
        return "%s · %d bytes · %s%s" % (name, n, got[:8], note), {"file_name": name, "bytes": n, "sha256": got}

    def step_render():
        spec_name = str(job.get("spec") or "").strip()
        if not spec_name or spec_name != os.path.basename(spec_name) or spec_name.startswith("."):
            raise StepFailed("job carries no valid spec name")
        # The spec body: the portal's copy (drawing_spec_versions, a canonical JSON
        # string) when the poll carries one; the Mac's specs/<name>.yaml only for a
        # portal that predates spec governance. The string is hashed as received.
        spec, body_sha = job_json(job, "spec_body", "spec_body_sha256")
        if spec is not None:
            if not isinstance(spec, dict):
                raise StepFailed("spec_body is not a JSON object")
            st["spec_body_sha256"] = body_sha
            st["spec_sha256"] = body_sha
            source = "portal body %s" % ((body_sha or "?")[:8])
        else:
            if not legacy_portal:
                raise StepFailed("job carries no spec_body (spec %s has no stored version)" % spec_name)
            spec_path = os.path.join(specs_dir(cfg), spec_name + ".yaml")
            if not os.path.exists(spec_path):
                raise StepFailed("spec %s.yaml not found in %s" % (spec_name, specs_dir(cfg)))
            spec = load_yaml(spec_path, cfg)
            st["spec_sha256"] = sha256_of(spec_path)
            source = "specs/%s.yaml" % spec_name
        patch, patch_sha = job_json(job, "spec_patch", "patch_sha256")
        if patch is not None:
            if not isinstance(patch, dict):
                raise StepFailed("spec_patch is not a JSON object")
            st["patch_sha256"] = patch_sha
        # A sandbox's working copy (DRAWING_TEMPLATES.md §5.3): the string is hashed as received, must be the
        # fingerprint the portal sent, and is written byte for byte to the job's temp folder for --type.
        # Never under specs/ (the next registration would read it back as a Mac spec), never re-serialised.
        type_path = None
        type_body = job.get("type_body")
        if type_body is not None:
            if not isinstance(type_body, str):
                raise StepFailed("type body is not a string")
            type_sha = sha256_text(type_body)
            if type_sha != str(job.get("type_body_sha256") or "").strip().lower():
                raise StepFailed("type body differs from its fingerprint")
            try:
                parsed_type = json.loads(type_body)
            except ValueError as exc:
                raise StepFailed("type body is not JSON: %s" % exc)
            if not isinstance(parsed_type, dict):
                raise StepFailed("type body is not a JSON object")
            type_path = os.path.join(tmp, TYPE_BODY_FILE)
            specs_real = os.path.realpath(specs_dir(cfg))
            if os.path.commonpath([os.path.realpath(type_path), specs_real]) == specs_real:
                raise StepFailed("a type body is never written under specs/")
            with open(type_path, "wb") as f:
                f.write(type_body.encode("utf-8"))
            st["type_body_sha256"] = type_sha
            source += " + type %s" % type_sha[:8]
        today = datetime.date.today().isoformat()
        temp = build_temp_spec(spec, st["step_path"], tb, st["step_sha256"], today)
        temp.pop("patch", None)             # the body must not smuggle one; the job's patch is the only patch
        if patch is not None:
            temp["patch"] = patch           # merged by drawset after derive_template (DYNAMIC_DRAWINGS.md §3.3, §5.4)
        temp_path = os.path.join(tmp, (safe_set_name(spec_name) or "spec") + ".yaml")
        with open(temp_path, "w", encoding="utf-8") as f:
            f.write(dump_yaml(temp, cfg))
        out_dir = os.path.join(tmp, "out")
        png_dir = os.path.join(tmp, "png")
        os.makedirs(out_dir, exist_ok=True)
        os.makedirs(png_dir, exist_ok=True)
        st["png_dir"] = png_dir
        # --png always: the sheet PNGs are an artefact the portal shows (poll says png: true)
        cmd = [cfg["python"], "drawset.py", temp_path, "--out", out_dir, "--png", png_dir]
        if type_path: cmd += ["--type", type_path]
        log.info("job %s: %s (cwd %s)", short, " ".join(cmd), cfg["drawset_dir"])
        t0 = time.time()
        try:
            proc = subprocess.run(cmd, cwd=cfg["drawset_dir"], capture_output=True, text=True, timeout=DRAWSET_TIMEOUT_S,
                                  start_new_session=True)
        except subprocess.TimeoutExpired:
            raise StepFailed("drawset did not finish within %d s" % DRAWSET_TIMEOUT_S)
        elapsed = time.time() - t0
        st["stdout"], st["stderr"] = proc.stdout or "", proc.stderr or ""
        with open(os.path.join(tmp, "drawset.stdout.txt"), "w", encoding="utf-8") as f:
            f.write(st["stdout"])
        with open(os.path.join(tmp, "drawset.stderr.txt"), "w", encoding="utf-8") as f:
            f.write(st["stderr"])
        log.debug("job %s: drawset stdout\n%s", short, st["stdout"])
        if st["stderr"].strip():
            log.debug("job %s: drawset stderr\n%s", short, st["stderr"])
        st["returncode"] = proc.returncode
        # exit 3 = rendered but the verification failed: the PDF exists, the verify step says why
        # exit 4 = a named failure before any sheet (an edge test that cannot tell, a rule that cannot be
        # evaluated): nothing was written. For a sandbox's OWN render (mode sandbox WITH a type body) that
        # is a result, carried to the drive loop. A reference render (no type body) fails with the reason
        # in words: a done item without sheets must never stand as a type's reference.
        if proc.returncode not in (0, 3):
            failed = _parse_summary(st["stdout"])
            reason = str(failed.get("failure") or "").strip() if isinstance(failed, dict) else ""
            if proc.returncode == 4 and mode == "sandbox" and reason and st.get("type_body_sha256"):
                echoed = str(failed.get("type_body_sha256") or "").lower()
                if echoed != st["type_body_sha256"]:
                    raise StepFailed("the engine drew another type body")
                st["named_failure"] = {"failure": reason, "failure_kind": failed.get("failure_kind"),
                                       "rule_findings": list(failed.get("rule_findings") or []),
                                       "edges": failed.get("edges"), "type_body_sha256": st.get("type_body_sha256")}
                return reason, {"failure": reason, "failure_kind": failed.get("failure_kind"), "seconds": round(elapsed, 1),
                                "spec_source": source}
            if reason:
                raise StepFailed(reason)
            raise StepFailed("drawset exit %d: %s" % (proc.returncode, _tail(st["stderr"] or st["stdout"])))
        pdf = None
        for line in st["stdout"].splitlines():
            if line.startswith("PDF:"):
                pdf = line[4:].strip()
                break
        if not pdf:
            pdf = os.path.join(out_dir, "VALCYRA_Rev%s_%s.pdf" % (temp["issue"], temp["set_name"]))
        if not os.path.exists(pdf):
            raise StepFailed("drawset produced no PDF: %s" % _tail(st["stdout"]))
        pages = count_pdf_pages(pdf) or len(spec.get("sheets") or [])
        st["pdf_path"], st["pages"], st["temp_spec"] = pdf, pages, temp
        data = {"pdf": os.path.basename(pdf), "pages": pages, "seconds": round(elapsed, 1), "set_name": temp["set_name"],
                "spec_source": source}
        if st.get("spec_body_sha256"):
            data["spec_body_sha256"] = st["spec_body_sha256"]
        if patch is not None:
            data["patch_sha256"] = st.get("patch_sha256")
            data["patch"] = True
        if st.get("type_body_sha256"):
            data["type_body_sha256"] = st["type_body_sha256"]
        return ("%s · %d pages · %.0f s · %s%s" % (os.path.basename(pdf), pages, elapsed, source,
                                                  " · patch %s" % ((st.get("patch_sha256") or "?")[:8]) if patch is not None else ""),
                data)

    def verdict_failed(reason: str) -> None:
        """A failed verification verdict: fatal for issue / iterate; for sandbox a
        result, kept to report the verify step failed and carried on to upload."""
        if mode != "sandbox":
            raise StepFailed(reason)
        st.setdefault("verify_fail", reason)

    def step_verify():
        out = st["stdout"]
        summary = _parse_summary(out)
        st["summary"] = summary
        if summary is None and st.get("patch_sha256"):
            # A drawset before Phase 0 prints no summary and before Phase 1 ignores
            # "patch:": it would render the unpatched template as a silent no-op.
            raise StepFailed("drawset predates spec patches (no DRAWSET_SUMMARY); update the drawset folder")
        if st.get("type_body_sha256"):
            # the only proof the sandbox's rules reached the engine: its own hash of the file it read
            echoed = str((summary or {}).get("type_body_sha256") or "").lower() if isinstance(summary, dict) else ""
            if echoed != st["type_body_sha256"]:
                raise StepFailed("the engine drew another type body")
        if summary is not None:
            if st.get("returncode") == 3 or not summary.get("pass"):
                verdict_failed(_summary_reason(summary))
            elif summary.get("regression") == "FAIL":
                verdict_failed(_summary_reason(summary))
            elif summary.get("regression") != "OK":
                raise StepFailed("no regression verdict in the summary")
        else:
            # a drawset that predates DRAWSET_SUMMARY: read the prose
            if "=== VERIFICATION ===" not in out:
                raise StepFailed("drawset printed no verification block: %s" % _tail(out))
            regression = next((l.strip() for l in out.splitlines() if l.startswith("5 regression")), "")
            if any("FAIL" in l for l in out.splitlines()):
                verdict_failed(_verify_reason(out))
            elif not regression.endswith("OK"):
                raise StepFailed("no regression verdict: %s" % (regression or _tail(out)))
            elif "=== PASS ===" not in out:
                verdict_failed("verification did not pass: %s" % _tail(out))
        sidecar = st["pdf_path"] + ".sources.json"
        if not os.path.exists(sidecar):
            raise StepFailed("no sources sidecar: %s" % os.path.basename(sidecar))
        with open(sidecar, encoding="utf-8") as f:
            src = json.load(f)
        dl = str(src.get("dimension_list_sha256") or "")
        if not dl:
            raise StepFailed("sidecar has no dimension_list_sha256")
        steps = src.get("steps") or []
        shas = [str(s.get("sha256") or "").lower() for s in steps]
        if len(steps) != 1 or shas[0] != st["step_sha256"]:
            raise StepFailed("sidecar STEP sha differs from the registry")
        st["dimension_list_sha256"] = dl
        st["geometry_sha256"] = str(src.get("geometry_sha256") or "")
        # the title-block form the engine drew (step 3): 2 has the Approved, Article no. and Hand cells a stamp fills
        st["title_block_form"] = src.get("title_block_form")
        st["product_id"] = steps[0].get("product_id")
        # the artefacts (local paths) and the unmatched overrides, from the summary when it has them
        st["local_artifacts"] = local_artifacts(summary, st["pdf_path"], st["temp_spec"]["set_name"], st.get("png_dir") or "")
        st["unmatched_overrides"] = list((summary or {}).get("unmatched_overrides") or []) if isinstance(summary, dict) else []
        # pair rules (spec pairs, add_pair) that paired no two holes anywhere: [{rule, D, cc, reason}]
        st["unmatched_rules"] = list((summary or {}).get("unmatched_rules") or []) if isinstance(summary, dict) else []
        if not legacy_portal:
            missing = [k for k in ("dimensions", "entities") if not st["local_artifacts"].get(k)]
            if missing:
                raise StepFailed("drawset wrote no %s sidecar beside the PDF; update the drawset folder" % " / ".join(missing))
            if not st["local_artifacts"]["pngs"]:
                raise StepFailed("drawset wrote no sheet PNGs in the --png folder")
        data = {"dimension_list_sha256": dl, "step_sha256": shas[0], "product_id": st["product_id"],
                "pngs": len(st["local_artifacts"]["pngs"]), "unmatched_overrides": st["unmatched_overrides"],
                "unmatched_rules": st["unmatched_rules"]}
        if st["geometry_sha256"]:
            data["geometry_sha256"] = st["geometry_sha256"]
        if summary is not None:
            data["verify"] = {"round_trip": summary.get("round_trip"), "completeness_missing": summary.get("completeness_missing"),
                              "wall_flags": summary.get("wall_flags"), "regression": summary.get("regression")}
            if isinstance(summary.get("rules"), list):
                # a composed render: the counts only (the full rules go in the finish result)
                data["rules"] = len(summary["rules"])
                data["base_default"] = summary.get("base_default")
                data["findings"] = len(summary.get("rule_findings") or [])
        if st.get("verify_fail"):
            # sandbox only: reported failed by the drive loop, the job goes on
            data["verify_ok"] = False
            return st["verify_fail"], data
        unmatched = " · %d unmatched override%s" % (len(st["unmatched_overrides"]), "" if len(st["unmatched_overrides"]) == 1 else "s") \
            if st["unmatched_overrides"] else ""
        if st["unmatched_rules"]:
            unmatched += " · %d unmatched rule%s" % (len(st["unmatched_rules"]), "" if len(st["unmatched_rules"]) == 1 else "s")
        return ("PASS · dimension list %s · geometry %s · STEP %s · %d PNG%s" % (
            dl[:8], (st["geometry_sha256"] or "—")[:8], shas[0][:8], len(st["local_artifacts"]["pngs"]), unmatched), data)

    def step_stamp():
        """Step 3: the release facts onto a COPY of the drawn PDF (drawstamp.py), status draft: DRAFT, Article no.,
        Hand, the why, the QR and the dimension list's hash. Skipped, with the reason, when the poll carries no
        facts (a portal from before step 3) or the engine drew title-block form 1 (an engine from before it)."""
        js = job.get("stamp")
        if not isinstance(js, dict):
            st["stamp_skip"] = "not stamped: the portal sent no release facts"
            return st["stamp_skip"], None
        form = st.get("title_block_form")
        if form != TITLE_BLOCK_FORM:
            st["stamp_skip"] = "not stamped: the engine drew title-block form %s" % (form or 1)
            return st["stamp_skip"], None
        stamp = stamp_json(js, "draft", st["dimension_list_sha256"][:8])
        base = os.path.splitext(os.path.basename(st["pdf_path"]))[0]
        out = os.path.join(os.path.dirname(st["pdf_path"]), base + ".draft.pdf")
        t0 = time.time()
        answer = run_drawstamp(cfg, st["pdf_path"], out, stamp, tmp)
        st["draft_pdf"] = out
        st["stamped"] = {k: v for k, v in stamp.items() if k != "status"}
        return ("DRAFT · %d page%s · dl %s · %.1f s" % (int(answer.get("pages") or 0), "" if answer.get("pages") == 1 else "s",
                                                       stamp["dl_sha8"], time.time() - t0),
                {"sha256": answer.get("sha256"), "pages": answer.get("pages"), "form": answer.get("form"),
                 "qr_version": answer.get("qr_version"), "status": "draft"})

    def upload_artifact(file_name: str, path: str, content_type: str) -> str:
        """One render artefact into drawings/<drawing_id>/renders/<job_id>/<file_name> (sandbox:
        drawing-templates/items/<item>/renders/<job_id>/, the portal picks the prefix); the storage path."""
        r = portal.call("drawingRenderUploadUrl", job_id=job_id, file_name=file_name)
        if not r.get("signedUrl") or not r.get("path"):
            raise StepFailed("drawingRenderUploadUrl answered without signedUrl/path for %s" % file_name)
        put_file(r["signedUrl"], path, content_type)
        return str(r["path"])

    def step_upload():
        if not number or not issue:
            raise StepFailed("title_block lacks drawing_number or issue")
        if mode not in MODES:
            raise StepFailed("unknown job mode %r" % mode)
        # sandbox: a reference render, no issue; never docUploadUrl
        file_name = SANDBOX_PDF if mode == "sandbox" else "%s Issue %s.pdf" % (number, issue)
        st["file_name"] = file_name
        # step 3: the stored file is the stamped copy when there is one; the clean PDF stays the render's artefact
        stored = st.get("draft_pdf") or st["pdf_path"]
        st["pdf_clean_sha256"] = sha256_of(st["pdf_path"])
        st["pdf_sha256"] = sha256_of(stored)
        size = os.path.getsize(stored)
        data = {"file_name": file_name, "bytes": size, "sha256": st["pdf_sha256"], "mode": mode}
        if st.get("draft_pdf"):
            data["pdf_clean_sha256"] = st["pdf_clean_sha256"]
        if mode == "issue":
            # the revision's file, as today: docUploadUrl path = drawing_revisions.storage_path
            r = portal.call("docUploadUrl", fileName=file_name)
            if not r.get("signedUrl") or not r.get("path"):
                raise StepFailed("docUploadUrl answered without signedUrl/path")
            put_file(r["signedUrl"], stored, "application/pdf")
            st["storage_path"] = r["path"]
            data["storage_path"] = r["path"]
        if legacy_portal:
            # a portal without drawingRenderUploadUrl: the issue PDF is the only upload
            if mode != "issue":
                raise StepFailed("mode iterate from a portal without spec_body")
            return ("%s · %d bytes · %s" % (file_name, size, st["pdf_sha256"][:8]), data)
        # every artefact under renders/<job_id>/ — the PDF, each sheet PNG, the two sidecars
        local = st["local_artifacts"]
        art = {"pdf": upload_artifact(file_name, local["pdf"], "application/pdf"), "pngs": [],
               "dimensions": None, "entities": None}
        for p in local["pngs"]:
            art["pngs"].append(upload_artifact(os.path.basename(p), p, "image/png"))
        art["dimensions"] = upload_artifact("dimensions.json", local["dimensions"], "application/json")
        art["entities"] = upload_artifact("entities.json", local["entities"], "application/json")
        if st.get("draft_pdf"):
            # the stamped copy beside the clean one: Keep moves it onto the draft (iterate); a release stamps the clean
            art["pdf_draft"] = upload_artifact("%s Issue %s.draft.pdf" % (number, issue), st["draft_pdf"], "application/pdf")
        st["artifacts"] = art
        if mode in ("iterate", "sandbox"):
            # iterate: a candidate, the renders/ PDF is the file Keep (acceptDrawingIteration) moves onto the draft;
            # sandbox: the artefact PDF is the only copy (drawing-templates/items/<item>/renders/<job>/)
            st["storage_path"] = art.get("pdf_draft") or art["pdf"]
            data["storage_path"] = st["storage_path"]
        data["artifacts"] = art
        return ("%s · %d bytes · %s · %d PNGs + sidecars under renders/%s" % (file_name, size, st["pdf_sha256"][:8], len(art["pngs"]), short),
                data)

    # ---- features / catch: catch.py, no render (DRAWING_TEMPLATES.md §3.9) ----
    def run_catch_py(args: list[str], out_path: str) -> dict:
        """catch.py <args> --out out_path in the drawset folder; the JSON it wrote."""
        if not os.path.exists(os.path.join(cfg["drawset_dir"], "catch.py")):
            raise StepFailed("catch.py not found in %s; update the drawset folder" % cfg["drawset_dir"])
        cmd = [cfg["python"], "catch.py"] + args + ["--out", out_path]
        log.info("job %s: %s (cwd %s)", short, " ".join(cmd), cfg["drawset_dir"])
        try:
            proc = subprocess.run(cmd, cwd=cfg["drawset_dir"], capture_output=True, text=True, timeout=CATCH_TIMEOUT_S,
                                  start_new_session=True)
        except subprocess.TimeoutExpired:
            raise StepFailed("catch.py did not finish within %d s" % CATCH_TIMEOUT_S)
        if proc.stderr.strip():
            log.debug("job %s: catch.py stderr\n%s", short, proc.stderr)
        if proc.returncode != 0:
            raise StepFailed("catch.py exit %d: %s" % (proc.returncode, _tail(proc.stderr or proc.stdout)))
        try:
            with open(out_path, encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError) as exc:
            raise StepFailed("catch.py wrote no JSON: %s" % exc)

    def step_features():
        t0 = time.time()
        out = run_catch_py(["features", st["step_path"]], os.path.join(tmp, "features.json"))
        if str(out.get("sha256") or "").lower() != st["step_sha256"]:
            raise StepFailed("catch.py read a STEP whose sha differs from the download")
        fmt = out.get("features_format")
        if not isinstance(fmt, int) or not isinstance(out.get("features"), dict):
            raise StepFailed("catch.py features answered without features_format / features")
        st["features"] = out
        f = out["features"]
        return ("features format %d · %d holes · %d walls · %d floors · %.1f s" % (
            fmt, len(f.get("holes") or []), len(f.get("walls") or []), len(f.get("floors") or []), time.time() - t0),
            {"features_format": fmt, "holes": len(f.get("holes") or []), "sha256": out["sha256"],
             "seconds": round(time.time() - t0, 1)})

    def step_catch():
        t0 = time.time()
        ci = job.get("catch_input")
        if isinstance(ci, str):
            ci = json.loads(ci)
        in_path = os.path.join(tmp, "catch_input.json")
        with open(in_path, "w", encoding="utf-8") as f:
            json.dump(ci, f)
        out = run_catch_py(["catch", in_path], os.path.join(tmp, "catch.json"))
        if not isinstance(out.get("parts"), list):
            raise StepFailed("catch.py catch answered without parts")
        st["catch"] = out
        by = {}
        for p in out["parts"]:
            by[p.get("status")] = by.get(p.get("status"), 0) + 1
        words = " · ".join("%d %s" % (n, k) for k, n in sorted(by.items())) or "no parts"
        return ("%s · %d rule%s · %d candidate%s · %.1f s" % (
            words, len(ci.get("rules") or []), "" if len(ci.get("rules") or []) == 1 else "s",
            len(out.get("candidates") or []), "" if len(out.get("candidates") or []) == 1 else "s", time.time() - t0),
            {"parts": len(out["parts"]), "status": by, "candidates": len(out.get("candidates") or []),
             "seconds": round(time.time() - t0, 1)})

    def run_template_job() -> dict:
        """features: download -> render (catch.py features) -> verify, upload skipped.
        catch: download skipped -> render (catch.py catch) -> verify, upload skipped.
        Then finishDrawingRender { job_id, result } with no file: nothing is uploaded, nothing written to specs/."""
        plan = {"download": step_download if mode == "features" else None,
                "render": step_features if mode == "features" else step_catch, "verify": None, "upload": None}
        why = {"download": "the catch reads the cached features, no STEP",
               "verify": "a %s job has no dimension list to verify" % mode,
               "upload": "a %s job uploads nothing: the result is the answer" % mode}
        for key in STEPS:
            body = plan[key]
            if body is None:
                report(key, "skipped", why[key])
                continue
            report(key, "running")
            t0 = time.time()
            try:
                out = body()
            except (StepFailed, JobClosed, KeyboardInterrupt):
                raise
            except Exception:
                tb_text = traceback.format_exc()
                log.error("job %s: %s raised\n%s", short, key, tb_text)
                raise StepFailed(tb_text.strip().splitlines()[-1][:300])
            detail, data = out
            report(key, "passed", detail, data)
            log.info("job %s: %s passed in %.1f s — %s", short, key, time.time() - t0, detail)
        version = drawset_version(cfg, ("catch.py", "step2d.py"))
        if mode == "features":
            result = {"mode": "features", "features_format": st["features"]["features_format"],
                      "features": st["features"]["features"], "cad_sha256": st["step_sha256"], "drawset_version": version}
        else:
            result = {"mode": "catch", "catch": st["catch"], "drawset_version": version}
        fin = portal.call("finishDrawingRender", job_id=job_id, result=result)
        j = fin.get("job") if isinstance(fin, dict) else None
        if j and j.get("status") != "done":
            log.error("job %s: the portal did not accept the %s — %s; files kept in %s",
                      short, mode, j.get("error") or j.get("status"), tmp)
            return fin
        if mode == "features":
            log.info("job %s: done — features of %s (%s) for template item %s",
                     short, part_label(job), st["step_sha256"][:8], str(job.get("template_item_id") or "?")[:8])
        else:
            log.info("job %s: done — catch for template item %s · %d parts", short,
                     str(job.get("template_item_id") or "?")[:8], len(st["catch"]["parts"]))
        shutil.rmtree(tmp, ignore_errors=True)
        return fin

    # ---- preview: one row of a put-forward sandbox, both sides (DRAWING_TEMPLATES.md §5.3) ----
    def render_once(side: str, folder: str, body: dict, type_body, title_block: dict) -> dict:
        """One engine run for one side of a preview, everything under `folder` (<temp>/<side>/): its own temp
        spec, its own type.json (never under specs/), its own out/ and png/. Returns { exit, summary, pdf,
        png_dir, seconds, set_name, failure, failure_kind }. Exit 0 (drawn), 3 (drawn, verification failed) and
        4 (a named failure before any sheet) are returned, never raised. A crash, a timeout, an exit 4 without
        its reason or an engine that echoes another type fingerprint than the one written fail the job."""
        spec_name = str(job.get("spec") or "").strip()
        if not spec_name or spec_name != os.path.basename(spec_name) or spec_name.startswith("."):
            raise StepFailed("job carries no valid spec name")
        os.makedirs(folder, exist_ok=True)
        type_path = type_sha = None
        if type_body is not None:
            if not isinstance(type_body, str):
                raise StepFailed("type body is not a string")
            try:
                parsed_type = json.loads(type_body)
            except ValueError as exc:
                raise StepFailed("type body is not JSON: %s" % exc)
            if not isinstance(parsed_type, dict):
                raise StepFailed("type body is not a JSON object")
            type_sha = sha256_text(type_body)
            type_path = os.path.join(folder, TYPE_BODY_FILE)
            specs_real = os.path.realpath(specs_dir(cfg))
            if os.path.commonpath([os.path.realpath(type_path), specs_real]) == specs_real:
                raise StepFailed("a type body is never written under specs/")
            with open(type_path, "wb") as f:
                f.write(type_body.encode("utf-8"))      # byte for byte, as received
        today = datetime.date.today().isoformat()
        temp = build_temp_spec(body, st["step_path"], title_block, st["step_sha256"], today)
        temp.pop("patch", None)             # the body must not smuggle one; the job's patch is the only patch
        if st.get("patch") is not None:
            temp["patch"] = st["patch"]     # the drawing's own patch, the same on both sides
        temp_path = os.path.join(folder, (safe_set_name(spec_name) or "spec") + ".yaml")
        with open(temp_path, "w", encoding="utf-8") as f:
            f.write(dump_yaml(temp, cfg))
        out_dir = os.path.join(folder, "out")
        png_dir = os.path.join(folder, "png")
        os.makedirs(out_dir, exist_ok=True)
        os.makedirs(png_dir, exist_ok=True)
        run = [cfg["python"], "drawset.py", temp_path, "--out", out_dir, "--png", png_dir]
        if type_path:
            run += ["--type", type_path]
        log.info("job %s: %s: %s (cwd %s)", short, side, " ".join(run), cfg["drawset_dir"])
        t0 = time.time()
        try:
            proc = subprocess.run(run, cwd=cfg["drawset_dir"], capture_output=True, text=True, timeout=PREVIEW_TIMEOUT_S,
                                  start_new_session=True)
        except subprocess.TimeoutExpired:
            raise StepFailed("%s: drawset did not finish within %d s" % (side, PREVIEW_TIMEOUT_S))
        seconds = time.time() - t0
        stdout, stderr = proc.stdout or "", proc.stderr or ""
        with open(os.path.join(folder, "drawset.stdout.txt"), "w", encoding="utf-8") as f:
            f.write(stdout)
        with open(os.path.join(folder, "drawset.stderr.txt"), "w", encoding="utf-8") as f:
            f.write(stderr)
        log.debug("job %s: %s: drawset stdout\n%s", short, side, stdout)
        if stderr.strip():
            log.debug("job %s: %s: drawset stderr\n%s", short, side, stderr)
        summary = _parse_summary(stdout)
        if proc.returncode not in (0, 3, 4):
            raise StepFailed("%s: drawset exit %d: %s" % (side, proc.returncode, _tail(stderr or stdout)))
        failure = str(summary.get("failure") or "").strip() if isinstance(summary, dict) else ""
        if proc.returncode == 4 and not failure:
            raise StepFailed("%s: drawset exit 4: %s" % (side, _tail(stderr or stdout)))
        if not isinstance(summary, dict):
            raise StepFailed("%s: drawset printed no DRAWSET_SUMMARY; update the drawset folder" % side)
        if type_sha is not None and str(summary.get("type_body_sha256") or "").lower() != type_sha:
            # the only proof this side's rules reached the engine: its own hash of the file it read
            raise StepFailed("%s: the engine drew another type body" % side)
        out = {"exit": proc.returncode, "summary": summary, "pdf": None, "png_dir": png_dir, "seconds": seconds,
               "set_name": temp["set_name"], "failure": failure or None,
               "failure_kind": summary.get("failure_kind") if failure else None}
        if proc.returncode == 4:
            return out
        pdf = None
        for line in stdout.splitlines():
            if line.startswith("PDF:"):
                pdf = line[4:].strip()
                break
        if not pdf:
            pdf = os.path.join(out_dir, "VALCYRA_Rev%s_%s.pdf" % (temp["issue"], temp["set_name"]))
        if not os.path.exists(pdf):
            raise StepFailed("%s: drawset produced no PDF: %s" % (side, _tail(stdout)))
        out["pdf"] = pdf
        return out

    def run_preview_job() -> dict:
        """download -> render (the current side when the row has a drawing, then the candidate; the same STEP
        bytes and the same patch) -> verify (per side; the sheets compared with the title block masked) ->
        upload (whatever the verdict; nothing from a side that was not drawn) -> finishDrawingRender with both
        sides. A failed verify and a named failure are results. Never docUploadUrl; nothing under specs/."""
        sides = [("before", job["before"])] if isinstance(job.get("before"), dict) else []
        sides.append(("candidate", job["candidate"]))
        runs: dict = {}

        def drew(r) -> bool:
            return r is not None and r["exit"] != 4

        def stage(key: str, body) -> None:
            report(key, "running")
            t0 = time.time()
            try:
                detail, data, ok = body()
            except (StepFailed, JobClosed, KeyboardInterrupt):
                raise
            except Exception:
                tb_text = traceback.format_exc()
                log.error("job %s: %s raised\n%s", short, key, tb_text)
                raise StepFailed(tb_text.strip().splitlines()[-1][:300])
            report(key, "passed" if ok else "failed", detail, data)
            if ok:
                log.info("job %s: %s passed in %.1f s — %s", short, key, time.time() - t0, detail)
            else:
                log.warning("job %s: %s failed in %.1f s — %s; a preview goes on", short, key, time.time() - t0, detail)

        def preview_download():
            detail, data = step_download()
            return detail, data, True

        def preview_render():
            patch, patch_sha = job_json(job, "spec_patch", "patch_sha256")
            if patch is not None and not isinstance(patch, dict):
                raise StepFailed("spec_patch is not a JSON object")
            st["patch"], st["patch_sha256"] = patch, patch_sha
            words, data = [], {"patch": patch is not None}
            for name, sd in sides:
                body, body_sha = job_json(sd, "spec_body", "spec_body_sha256")
                if not isinstance(body, dict):
                    raise StepFailed("%s: spec_body is not a JSON object" % name)
                type_body = sd.get("type_body")
                type_sha = None
                if type_body is not None:
                    if not isinstance(type_body, str):
                        raise StepFailed("type body is not a string")
                    type_sha = sha256_text(type_body)
                    if type_sha != str(sd.get("type_body_sha256") or "").strip().lower():
                        raise StepFailed("type body differs from its fingerprint")
                r = render_once(name, os.path.join(tmp, name), body, type_body, sd.get("title_block") or {})
                r.update({"spec_body_sha256": body_sha, "type_body_sha256": type_sha, "patch_sha256": patch_sha})
                runs[name] = r
                words.append("%s %.0f s" % (name, r["seconds"]) if drew(r) else "%s not drawn: %s" % (name, r["failure"]))
                data[name] = {"exit": r["exit"], "seconds": round(r["seconds"], 1), "spec_body_sha256": body_sha,
                              "type_body_sha256": type_sha, "failure": r["failure"]}
            return " · ".join(words), data, drew(runs["candidate"])

        def verify_side(name: str, r: dict) -> None:
            summary = r["summary"]
            if not drew(r):
                r["verify_ok"], r["reason"] = False, r["failure"]
                return
            if r["exit"] == 3 or not summary.get("pass") or summary.get("regression") == "FAIL":
                r["verify_ok"], r["reason"] = False, _summary_reason(summary)
            elif summary.get("regression") != "OK":
                raise StepFailed("%s: no regression verdict in the summary" % name)
            else:
                r["verify_ok"], r["reason"] = True, None
            sidecar = r["pdf"] + ".sources.json"
            if not os.path.exists(sidecar):
                raise StepFailed("%s: no sources sidecar: %s" % (name, os.path.basename(sidecar)))
            with open(sidecar, encoding="utf-8") as f:
                src = json.load(f)
            dl = str(src.get("dimension_list_sha256") or "")
            if not dl:
                raise StepFailed("%s: sidecar has no dimension_list_sha256" % name)
            steps = src.get("steps") or []
            shas = [str(s.get("sha256") or "").lower() for s in steps]
            if len(steps) != 1 or shas[0] != st["step_sha256"]:
                raise StepFailed("%s: sidecar STEP sha differs from the registry" % name)
            r["dimension_list_sha256"] = dl
            r["geometry_sha256"] = str(src.get("geometry_sha256") or "") or None
            r["local"] = local_artifacts(summary, r["pdf"], r["set_name"], r["png_dir"])
            missing = [k for k in ("dimensions", "entities") if not r["local"].get(k)]
            if missing:
                raise StepFailed("%s: drawset wrote no %s sidecar beside the PDF; update the drawset folder" % (name, " / ".join(missing)))
            if not r["local"]["pngs"]:
                raise StepFailed("%s: drawset wrote no sheet PNGs in the --png folder" % name)

        def preview_verify():
            for name, _ in sides:
                verify_side(name, runs[name])
            cand, before = runs["candidate"], runs.get("before")
            compare, geometry = {"identical": None, "sheets": []}, None
            if drew(before) and drew(cand):
                try:
                    compare = sheets_identical(cfg, before["local"]["pngs"], cand["local"]["pngs"])
                except Exception as exc:
                    raise StepFailed("the sheets could not be compared: %s" % exc)
                if before.get("geometry_sha256") and cand.get("geometry_sha256"):
                    geometry = before["geometry_sha256"] == cand["geometry_sha256"]
            st["compare"], st["geometry_same"] = compare, geometry
            data = {"verify_ok": bool(cand.get("verify_ok")), "sheets_identical": compare["identical"], "geometry_same": geometry,
                    "dimension_list_sha256": cand.get("dimension_list_sha256"),
                    "before_dimension_list_sha256": before.get("dimension_list_sha256") if before else None,
                    "pngs": len(cand["local"]["pngs"]) if drew(cand) else 0}
            if not cand.get("verify_ok"):
                return cand.get("reason") or "verification failed", data, False
            differ = [s for s in compare["sheets"] if not s.get("same")]
            sheets = {True: " · sheets identical", None: ""}.get(
                compare["identical"], " · sheets differ (%d of %d)" % (len(differ), len(compare["sheets"])) if compare["sheets"]
                else " · %s -> %s sheets" % (compare.get("before"), compare.get("after")))
            same_rows = before is not None and before.get("dimension_list_sha256") == cand["dimension_list_sha256"]
            return ("PASS · dimension list %s%s%s · %d PNG" % (
                cand["dimension_list_sha256"][:8], " (as the current)" if same_rows else "", sheets, len(cand["local"]["pngs"])),
                data, True)

        def preview_upload():
            cand, before = runs["candidate"], runs.get("before")
            art: dict = {"before": None, "candidate": {"pdf": None, "pngs": [], "dimensions": None, "entities": None}}
            n = 0
            if drew(cand):
                local = cand["local"]
                st["pdf_sha256"] = sha256_of(local["pdf"])
                art["candidate"]["pdf"] = upload_artifact(PREVIEW_PDF, local["pdf"], "application/pdf")
                for p in local["pngs"]:
                    art["candidate"]["pngs"].append(upload_artifact(os.path.basename(p), p, "image/png"))
                art["candidate"]["dimensions"] = upload_artifact("dimensions.json", local["dimensions"], "application/json")
                art["candidate"]["entities"] = upload_artifact("entities.json", local["entities"], "application/json")
                n += 3 + len(local["pngs"])
            if before is not None:
                art["before"] = {"pngs": [], "dimensions": None}
                if drew(before):
                    local = before["local"]
                    for p in local["pngs"]:
                        art["before"]["pngs"].append(upload_artifact("before_" + os.path.basename(p), p, "image/png"))
                    art["before"]["dimensions"] = upload_artifact("before_dimensions.json", local["dimensions"], "application/json")
                    n += 1 + len(local["pngs"])
            st["artifacts"] = art
            return ("%d files under renders/%s · candidate %d PNG%s" % (
                n, short, len(art["candidate"]["pngs"]),
                " · current %d PNG" % len(art["before"]["pngs"]) if art["before"] is not None else ""),
                {"artifacts": art, "mode": mode}, True)

        def side_result(r):
            """What finishDrawingRender carries for one side; every key present whatever the exit."""
            if r is None:
                return None
            sm = r["summary"] if isinstance(r["summary"], dict) else {}
            drawn = drew(r)
            out = {
                "exit": r["exit"], "verify_ok": bool(r.get("verify_ok")), "failure": r.get("failure"),
                "failure_kind": r.get("failure_kind"), "reason": r.get("reason"),
                "spec_body_sha256": r.get("spec_body_sha256"), "type_body_sha256": r.get("type_body_sha256"),
                "patch_sha256": r.get("patch_sha256"),
                "dimension_list_sha256": r.get("dimension_list_sha256"), "geometry_sha256": r.get("geometry_sha256"),
                "sheets": (sm["sheets"] if isinstance(sm.get("sheets"), int) else len(r["local"]["pngs"])) if drawn else None,
                "n": (sm.get("round_trip") or {}).get("n") if drawn else None,
                "verify": {"round_trip": sm.get("round_trip"), "completeness_missing": sm.get("completeness_missing"),
                           "wall_flags": sm.get("wall_flags"), "regression": sm.get("regression")} if drawn else None,
                "unmatched_overrides": list(sm.get("unmatched_overrides") or []),
                "unmatched_rules": list(sm.get("unmatched_rules") or []),
                "unlinked_rows": sm.get("unlinked_rows") if drawn else None,
                "seconds": round(r["seconds"], 1),
            }
            for k in RULE_SUMMARY_KEYS:
                out[k] = sm.get(k)
            out["misprints"] = list(sm.get("misprints") or [])
            return out

        stage("download", preview_download)
        stage("render", preview_render)
        stage("verify", preview_verify)
        cand, before = runs["candidate"], runs.get("before")
        if drew(cand) or drew(before):
            stage("upload", preview_upload)
        else:
            report("upload", "skipped", "nothing was drawn")
            st["artifacts"] = {"before": {"pngs": [], "dimensions": None} if before is not None else None,
                               "candidate": {"pdf": None, "pngs": [], "dimensions": None, "entities": None}}
        result = {
            "mode": "preview", "drawset_version": drawset_version(cfg), "source_sha256": st["want_sha"],
            "verify_ok": bool(cand.get("verify_ok")),
            "sheets_identical": st["compare"]["identical"], "sheets_compare": st["compare"]["sheets"],
            "geometry_same": st["geometry_same"],
            "spec_body_sha256": cand.get("spec_body_sha256"), "type_body_sha256": cand.get("type_body_sha256"),
            "patch_sha256": cand.get("patch_sha256"),
            "before": side_result(before), "candidate": side_result(cand), "artifacts": st["artifacts"],
        }
        fin = portal.call("finishDrawingRender", job_id=job_id, source_sha256=st["want_sha"],
                          storage_path=st["artifacts"]["candidate"]["pdf"], file_name=PREVIEW_PDF,
                          sha256=st.get("pdf_sha256") if drew(cand) else None, result=result)
        j = fin.get("job") if isinstance(fin, dict) else None
        if j and j.get("status") != "done":
            log.error("job %s: the portal did not accept the preview — %s; files kept in %s",
                      short, j.get("error") or j.get("status"), tmp)
            return fin
        verdict = "not drawn: %s" % cand["failure"] if not drew(cand) else "PASS" if cand.get("verify_ok") else "FAIL: %s" % cand.get("reason")
        log.info("job %s: done — preview for template item %s · %s%s; no drawing written", short,
                 str(job.get("template_item_id") or "?")[:8], verdict,
                 "" if st["compare"]["identical"] is None else " · sheets %s" % ("identical" if st["compare"]["identical"] else "differ"))
        shutil.rmtree(tmp, ignore_errors=True)
        return fin

    # ---- release: stamp Approved onto the issue's clean PDF, SUPERSEDED onto the issue it replaces (step 3) ----
    def run_release_job() -> dict:
        """download (the clean PDF of the issue's render, sha checked; the superseded issue's file) -> stamp
        (released: the facts frozen at render plus Approved, no watermark; superseded: SUPERSEDED on a copy) ->
        upload (both under renders/<this job>/) -> finishDrawingRender { job_id, mode: release, result }.
        Nothing is drawn: render and verify are skipped by the portal when it queues the job."""
        only = job.get("supersede_only") is True
        base = job.get("base")
        sup = job.get("supersede") if isinstance(job.get("supersede"), dict) else None
        file_name = None if only else os.path.basename(str(job.get("file_name")))
        out_dir = os.path.join(tmp, "out")
        os.makedirs(out_dir, exist_ok=True)

        def rel_download():
            data = {}
            got, n = None, 0
            if not only:
                path = os.path.join(tmp, "clean.pdf")
                try:
                    got, n = download_file(str(base["url"]), path)
                except (urllib.error.URLError, OSError) as exc:
                    raise StepFailed("the issue's clean PDF could not be downloaded: %s" % getattr(exc, "reason", exc))
                if got != str(base.get("sha256") or "").strip().lower():
                    raise StepFailed("the issue's clean PDF differs from its render")
                st["base_pdf"] = path
                data = {"sha256": got, "bytes": n}
            if sup:
                ppath = os.path.join(tmp, "superseded.pdf")
                try:
                    got2, n2 = download_file(str(sup["url"]), ppath)
                except (urllib.error.URLError, OSError) as exc:
                    raise StepFailed("the superseded issue's file could not be downloaded: %s" % getattr(exc, "reason", exc))
                want = str(sup.get("sha256") or "").strip().lower()
                if want and got2 != want:
                    raise StepFailed("the superseded issue's file differs from its record")
                st["prior_pdf"] = ppath
                data["superseded_sha256"] = got2
            if only:
                return ("Issue %s's file %s · %d bytes" % (sup.get("issue"), data["superseded_sha256"][:8], n2), data)
            return ("clean PDF %s · %d bytes%s" % (got[:8], n, " · Issue %s's file" % sup.get("issue") if sup else ""), data)

        def rel_stamp():
            data, words = {}, []
            if not only:
                js = job["stamp"]
                stamp = stamp_json(js, "released", js.get("dl_sha8"), js.get("approved"))
                st["released_pdf"] = os.path.join(out_dir, file_name)
                answer = run_drawstamp(cfg, st["base_pdf"], st["released_pdf"], stamp, tmp)
                data = {"sha256": answer.get("sha256"), "pages": answer.get("pages"), "status": "released"}
                words.append("Approved %s, %s" % (stamp["approved"].get("name"), stamp["approved"].get("date")))
            if sup:
                st["superseded_pdf"] = os.path.join(out_dir, os.path.basename(str(sup["file_name"])))
                try:
                    answer2 = run_drawstamp(cfg, st["prior_pdf"], st["superseded_pdf"], {"status": "superseded"}, tmp)
                except StepFailed as exc:
                    # The replaced issue's own file (a hand upload) is one the stamp cannot read: the release is not
                    # held for it. That issue keeps being served its released file, as before step 3.
                    if only:
                        raise
                    st["superseded_pdf"] = None
                    st["superseded_error"] = str(exc)[:300]
                    data["superseded_error"] = st["superseded_error"]
                    words.append("Issue %s not marked SUPERSEDED: %s" % (sup.get("issue"), st["superseded_error"]))
                else:
                    data["superseded_sha256"] = answer2.get("sha256")
                    words.append("Issue %s SUPERSEDED" % sup.get("issue"))
            return " · ".join(words), data

        def rel_upload():
            up = {"released": None, "superseded": None}
            if not only:
                up["released"] = {"storage_path": upload_artifact(file_name, st["released_pdf"], "application/pdf"),
                                  "sha256": sha256_of(st["released_pdf"]), "file_name": file_name}
            if sup and st.get("superseded_pdf"):
                name = os.path.basename(st["superseded_pdf"])
                up["superseded"] = {"storage_path": upload_artifact(name, st["superseded_pdf"], "application/pdf"),
                                    "sha256": sha256_of(st["superseded_pdf"]), "file_name": name}
            st["release_files"] = up
            names = [f["file_name"] for f in (up["released"], up["superseded"]) if f]
            first = up["released"] or up["superseded"]
            return ("%s under renders/%s" % (" + ".join(names), short),
                    {"storage_path": first["storage_path"], "sha256": first["sha256"]})

        plan = {"download": rel_download, "stamp": rel_stamp, "upload": rel_upload}
        for key in RELEASE_STEPS:
            report(key, "running")
            t0 = time.time()
            try:
                detail, data = plan[key]()
            except (StepFailed, JobClosed, KeyboardInterrupt):
                raise
            except Exception:
                tb_text = traceback.format_exc()
                log.error("job %s: %s raised\n%s", short, key, tb_text)
                raise StepFailed(tb_text.strip().splitlines()[-1][:300])
            report(key, "passed", detail, data)
            log.info("job %s: %s passed in %.1f s — %s", short, key, time.time() - t0, detail)
        result = {"released": st["release_files"]["released"], "superseded": st["release_files"]["superseded"],
                  "drawset_version": drawset_version(cfg)}
        if st.get("superseded_error"):
            result["superseded_error"] = st["superseded_error"]
        fin = portal.call("finishDrawingRender", job_id=job_id, mode="release", result=result)
        j = fin.get("job") if isinstance(fin, dict) else None
        if j and j.get("status") != "done":
            log.error("job %s: the portal did not accept the release — %s; files kept in %s", short, j.get("error") or j.get("status"), tmp)
            return fin
        if only:
            log.info("job %s: done — Issue %s SUPERSEDED copy", short, sup.get("issue"))
        else:
            log.info("job %s: done — %s released%s", short, file_name, " · Issue %s superseded" % sup.get("issue") if sup else "")
        shutil.rmtree(tmp, ignore_errors=True)
        return fin

    bodies = {"download": step_download, "render": step_render, "verify": step_verify, "stamp": step_stamp,
              "upload": step_upload}

    def finish_error(error: str) -> None:
        try:
            portal.call("finishDrawingRender", job_id=job_id, error=error[:2000])
        except Exception as exc:
            log.error("job %s: finishDrawingRender(error) failed: %s", short, exc)

    def finish_named_failure() -> dict:
        """A sandbox render the engine refused by name (exit 4): a result with the reason and no file.
        Nothing was drawn, so nothing is uploaded; the portal marks the item done with the words."""
        nf = st["named_failure"]
        result = {
            "failure": nf["failure"], "failure_kind": nf.get("failure_kind"), "rule_findings": nf.get("rule_findings") or [],
            "edges": nf.get("edges"), "type_body_sha256": nf.get("type_body_sha256"),
            "spec_sha256": st.get("spec_sha256"), "spec_body_sha256": st.get("spec_body_sha256"),
            "source_sha256": st.get("want_sha"), "drawset_version": drawset_version(cfg),
            "verify_ok": False, "artifacts": None,
        }
        fin = portal.call("finishDrawingRender", job_id=job_id, source_sha256=st.get("want_sha"), result=result)
        j = fin.get("job") if isinstance(fin, dict) else None
        if j and j.get("status") != "done":
            log.error("job %s: the portal did not accept the named failure — %s; files kept in %s",
                      short, j.get("error") or j.get("status"), tmp)
            return fin
        log.info("job %s: done — not drawn for template item %s: %s", short,
                 str(job.get("template_item_id") or "?")[:8], nf["failure"])
        shutil.rmtree(tmp, ignore_errors=True)
        return fin

    # ---- drive -------------------------------------------------------------
    refusal = claim_refusal(job, mode)
    if refusal:
        log.error("job %s: refused at claim — %s", short, refusal)
        finish_error(refusal)
        shutil.rmtree(tmp, ignore_errors=True)
        return {"error": refusal}
    try:
        if mode in TEMPLATE_MODES:
            return run_template_job()
        if mode == "preview":
            return run_preview_job()
        if mode == "release":
            return run_release_job()
        for key in (STAMPED_STEPS if mode in STAMP_MODES else STEPS):
            report(key, "running")
            t0 = time.time()
            try:
                out = bodies[key]()
            except (StepFailed, JobClosed, KeyboardInterrupt):
                raise
            except Exception:
                tb_text = traceback.format_exc()
                log.error("job %s: %s raised\n%s", short, key, tb_text)
                raise StepFailed(tb_text.strip().splitlines()[-1][:300])
            detail, data = out if isinstance(out, tuple) else (out, None)
            if key == "stamp" and st.get("stamp_skip"):
                # a portal or an engine from before step 3: the issue keeps the engine's PDF, unstamped
                report(key, "skipped", detail)
                log.info("job %s: stamp skipped — %s", short, detail)
                continue
            if key == "render" and st.get("named_failure"):
                # sandbox: the engine refused by name before any sheet; that is the result
                report(key, "failed", detail, data)
                report("verify", "skipped", "nothing was drawn")
                report("upload", "skipped", "nothing was drawn")
                log.warning("job %s: not drawn — %s", short, detail)
                return finish_named_failure()
            if key == "verify" and st.get("verify_fail"):
                # sandbox: the failed verdict is the result; the sheets are still uploaded
                report(key, "failed", detail, data)
                log.warning("job %s: verify failed in %.1f s — %s; sandbox goes on to upload", short, time.time() - t0, detail)
                continue
            report(key, "passed", detail, data)
            log.info("job %s: %s passed in %.1f s — %s", short, key, time.time() - t0, detail)
        result = {
            "pages": st["pages"],
            "dimension_list_sha256": st["dimension_list_sha256"],
            "spec_sha256": st["spec_sha256"],
            "drawset_version": drawset_version(cfg),
            "verify_ok": not st.get("verify_fail"),
        }
        if st.get("geometry_sha256"):
            result["geometry_sha256"] = st["geometry_sha256"]
        # echoed hashes: the portal compares them with its own and fails a patched
        # job whose worker echoes none ("worker predates spec patches")
        if st.get("spec_body_sha256"):
            result["spec_body_sha256"] = st["spec_body_sha256"]
        if st.get("patch_sha256"):
            result["patch_sha256"] = st["patch_sha256"]
        if st.get("summary") is not None:
            sm = st["summary"]
            result["verify"] = {"round_trip": sm.get("round_trip"), "completeness_missing": sm.get("completeness_missing"),
                                "wall_flags": sm.get("wall_flags"), "regression": sm.get("regression")}
        result["unmatched_overrides"] = st.get("unmatched_overrides") or []
        result["unmatched_rules"] = st.get("unmatched_rules") or []
        # a sandbox's own render: the fingerprint of the type body that was drawn, and what its rules did
        if st.get("type_body_sha256"):
            result["type_body_sha256"] = st["type_body_sha256"]
        if isinstance(st.get("summary"), dict):
            for k in RULE_SUMMARY_KEYS:
                if k in st["summary"]:
                    result[k] = st["summary"][k]
        if st.get("artifacts"):
            result["artifacts"] = st["artifacts"]
        # step 3: exactly what was stamped (minus status), the form it was stamped on and the clean PDF's sha
        if st.get("stamped"):
            result["title_block_form"] = TITLE_BLOCK_FORM
            result["stamp"] = st["stamped"]
            result["pdf_clean_sha256"] = st["pdf_clean_sha256"]
        # the STEP sha this render was made from, inside result as well as the
        # top-level source_sha256: Keep pins it on the draft from the job's result
        if st.get("want_sha"):
            result["source_sha256"] = st["want_sha"]
        fin = portal.call("finishDrawingRender", job_id=job_id, storage_path=st["storage_path"],
                          file_name=st["file_name"], sha256=st["pdf_sha256"], result=result,
                          source_sha256=st.get("want_sha"))
        j = fin.get("job") if isinstance(fin, dict) else None
        if j and j.get("status") != "done":
            # The portal refused the result (a letter added meanwhile, a vanished
            # drawing, a stale-worker guard): nothing was registered. Keep the folder for a look.
            log.error("job %s: the portal did not accept the %s — %s; files kept in %s",
                      short, {"iterate": "candidate", "sandbox": "reference render"}.get(mode, "issue"),
                      j.get("error") or j.get("status"), tmp)
            return fin
        if mode == "sandbox":
            log.info("job %s: done — %s for template item %s%s; no drawing written",
                     short, "sandbox render (type %s)" % st["type_body_sha256"][:8] if st.get("type_body_sha256") else "reference render",
                     str(job.get("template_item_id") or "?")[:8],
                     " (verification failed: %s)" % st["verify_fail"] if st.get("verify_fail") else "")
        elif mode == "iterate":
            log.info("job %s: done — candidate for %s Issue %s rendered (patch %s); the draft is untouched until Keep",
                     short, number, issue, (st.get("patch_sha256") or "none")[:8])
        else:
            log.info("job %s: done — %s Issue %s registered", short, number, issue)
        shutil.rmtree(tmp, ignore_errors=True)
        return fin
    except JobClosed as exc:
        log.warning("job %s: the portal closed the job (%s); stopped, nothing finished", short, exc)
        shutil.rmtree(tmp, ignore_errors=True)
        return {"error": str(exc), "closed": True}
    except KeyboardInterrupt:
        log.warning("job %s: stopped by hand", short)
        finish_error("worker stopped by hand")
        raise
    except StepFailed as exc:
        log.error("job %s: failed — %s (files kept in %s)", short, exc, tmp)
        finish_error(str(exc))
        return {"error": str(exc)}
    except Exception as exc:
        log.error("job %s: failed — %s (files kept in %s)\n%s", short, exc, tmp, traceback.format_exc())
        finish_error(str(exc)[:600])
        return {"error": str(exc)}


# ----------------------------------------------------------------- the loop

def setup_logging(console: bool = True) -> None:
    log.setLevel(logging.DEBUG)
    fmt = logging.Formatter("%(asctime)s %(levelname)-7s %(message)s", "%Y-%m-%d %H:%M:%S")
    fh = logging.FileHandler(LOG_FILE, encoding="utf-8")
    fh.setLevel(logging.DEBUG)
    fh.setFormatter(fmt)
    log.addHandler(fh)
    if console:
        sh = logging.StreamHandler(sys.stdout)
        sh.setLevel(logging.INFO)
        sh.setFormatter(fmt)
        log.addHandler(sh)


def check_start(cfg: dict) -> list[str]:
    problems = []
    token, _ = read_token(cfg)
    if not token:
        problems.append("no portal token: Connect to Portal in Fusion (writes %s) or set PORTAL_TOKEN" % cfg["token_file"])
    if not os.path.exists(os.path.join(cfg["drawset_dir"], "drawset.py")):
        problems.append("drawset.py not found in drawset_dir %s" % cfg["drawset_dir"])
    if not os.path.exists(cfg["python"]):
        problems.append("python not found: %s" % cfg["python"])
    return problems


def main_loop(cfg: dict) -> int:
    problems = check_start(cfg)
    if problems:
        for p in problems:
            log.error(p)
        return 2
    portal = Portal(cfg)
    agent = agent_name(cfg)
    stop = threading.Event()
    interrupts = [0]

    def on_signal(signum, frame):
        interrupts[0] += 1
        if interrupts[0] == 1:
            stop.set()
            log.info("stopping: the current job finishes first (Ctrl-C again aborts it)")
        else:
            raise KeyboardInterrupt

    signal.signal(signal.SIGINT, on_signal)
    signal.signal(signal.SIGTERM, on_signal)
    log.info("drawing worker · %s · %s · every %d s · specs %s · config %s",
             agent, portal.url, cfg["poll_seconds"], specs_dir(cfg), cfg["_config_file"] or "defaults")
    next_register = 0.0
    last_poll_error = None
    mirror = Mirror()
    try:
        while not stop.is_set():
            now = time.time()
            if now >= next_register:
                try:
                    mirror.after_register(portal, cfg, register_specs(portal, cfg, agent))
                    next_register = now + REGISTER_EVERY_S
                except Exception as exc:
                    log.warning("registerDrawingSpecs failed: %s", exc)
                    next_register = now + REGISTER_RETRY_S
            job = None
            try:
                r = portal.call("pollDrawingRenderJob", agent=agent)
                job = r.get("job") if isinstance(r, dict) else None
                last_poll_error = None
                if isinstance(r, dict) and r.get("templates"):
                    mirror.sync(portal, cfg, r.get("templates"))
            except Exception as exc:
                msg = str(exc)
                if msg != last_poll_error:
                    log.warning("poll failed: %s", msg)
                    last_poll_error = msg
            if job:
                run_job(job, portal, cfg)
                continue        # look for the next job at once
            stop.wait(cfg["poll_seconds"])
    except KeyboardInterrupt:
        pass
    log.info("stopped")
    return 0


# ----------------------------------------------------------------- dry runs

def dry_spec(cfg: dict, name: str, step: str | None) -> str:
    """The temp spec `name` would render with, for a sample title block. No network."""
    spec_path = os.path.join(specs_dir(cfg), name + ".yaml")
    spec = load_yaml(spec_path, cfg)
    parts = spec.get("parts") or []
    if not step:
        step = os.path.join(cfg["drawset_dir"], str(parts[0].get("step", ""))) if parts else "part.step"
    today = datetime.date.today().isoformat()
    sample_tb = {"drawing_number": "DRW-0000", "issue": "A", "title": spec.get("title"),
                 "part_number": ", ".join(PART_NUMBER.findall(os.path.basename(step))) or None,
                 "cad_revision": "B", "cad_sha8": "0123abcd", "date": today}
    temp = build_temp_spec(spec, step, sample_tb, "0123abcd" + "0" * 56, today)
    return dump_yaml(temp, cfg)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Rushroom drawing worker (docs/DRAWING_RENDER.md §5)")
    ap.add_argument("--config", default=CONFIG_FILE, help="config file (default: config.json beside worker.py)")
    ap.add_argument("--catalogue", action="store_true", help="print the spec catalogue as JSON and exit (no network)")
    ap.add_argument("--dry-spec", metavar="NAME", help="print the temp spec NAME would render with and exit (no network)")
    ap.add_argument("--step", metavar="PATH", help="with --dry-spec: the STEP path to put in the temp spec")
    a = ap.parse_args(argv)
    cfg = load_config(a.config)
    if a.catalogue:
        logging.basicConfig(level=logging.WARNING, format="%(levelname)s %(message)s")
        print(json.dumps(spec_catalogue(cfg), indent=1, ensure_ascii=False))
        return 0
    if a.dry_spec:
        logging.basicConfig(level=logging.WARNING, format="%(levelname)s %(message)s")
        try:
            sys.stdout.write(dry_spec(cfg, a.dry_spec, a.step))
        except StepFailed as exc:
            print("would fail at render: %s" % exc)
            return 1
        return 0
    setup_logging()
    return main_loop(cfg)


if __name__ == "__main__":
    sys.exit(main())
