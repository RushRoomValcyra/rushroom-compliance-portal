/* Rushroom AB — Engineering & Compliance Platform: the drawing spec patch's
 * pure rules (docs/DYNAMIC_DRAWINGS.md §3.3, §4.4, §5).
 *
 * Pure functions, no DOM, no network, no Deno/Node-only APIs (sha256 goes
 * through globalThis.crypto.subtle, which Deno, Node ≥ 18 and the browser all
 * have). ONE file for four users, so the vocabulary cannot drift apart:
 *   - portal-api  (applyDrawingSpecOps: validateOps → applySpecOps, canonicalSha
 *                  for patch_sha256 / spec_body_sha256, touchedEntities)
 *   - portal-ai   (proposeDrawingSpecOps: the op enum of its JSON schema is
 *                  Object.keys(SPEC_VOCAB); the proposal is re-validated here)
 *   - the browser (diffDimensionLists for the compare strip)
 *   - the tests   (tests/drawing-spec-core.test.mjs)
 *
 * The one rule everything here enforces: NO FIELD CAN HOLD A PRINTED VALUE.
 * drawset prints what it measures in the STEP; a patch carries tolerances,
 * names, datum rules and selectors only. A bare number in a tolerance or name
 * field is refused; the only numbers admitted are the selectors and
 * thresholds drawset already owns (D, pos, only_at, cc, within, offset,
 * y_from_top_within, scale, y_range, *_shown, box, index, part).
 *
 * Ops in, snapshot out. An op carries intent and a reason (what the dialogue,
 * the audit and the diff speak); the snapshot is what the worker hands drawset
 * under `patch:` and what an issue cites by sha. The portal never merges the
 * patch into the template — drawset does (apply_patch), so there is one copy
 * of the derivation.
 *
 * Axes: drawset's hole axes are upper case (AX = 'XYZ'; feature_rule compares
 * them exactly), so hole/at/through axes are normalised to upper case here.
 * Datum axes (set_datum) are the lower-case keys datums.x / datums.y.
 */

// ---------------------------------------------------------------------------
// Closed sets
// ---------------------------------------------------------------------------
export const TOLERANCE_KINDS = [
  "general", "outline", "hole_position", "hole_depth", "edge_bore_depth",
  "pocket_depth", "groove_width", "groove_depth", "counterbore_depth",
  // DRAWING_CONTROLS §5 step 4: the board thickness (sections) and the edge
  // round (R measured from the STEP; the tolerance only). No default (§6 Q3).
  "thickness", "edge_round", "ctq_position",   // ctq_position: a family recipe's CTQ rows (side_panel); a type's rules never print it
];
/** Per-dimension override kinds that take a tolerance or a name, and two that
 *  speak for one hole's positions (DRAWING_CONTROLS §5 step 8, §6 Q13-Q16):
 *    pos  one hole's position TOLERANCE, on every position row of that hole
 *         (across, up and through the thickness; a rule's measure.tol.pos);
 *    cc   one c/c pair's tolerance (tol) and the side of the sheet its stack
 *         stands on (side), given on either hole of the pair.
 *  Both draw only on a drawing composed by a type's rules (contextRefusal). */
export const OVERRIDE_KINDS = ["dia", "depth", "groove_width", "groove_depth", "pocket_depth", "pos", "cc"];
/** The side of the SHEET (the paper as printed, after the hand) a height row's
 *  stack or a c/c stands on (step 8, §6 Q16): a hint, never a coordinate. */
export const SHEET_SIDES = ["left", "right"];
/** Per-dimension DATUM kinds (docs/DRAWING_DIALOGUE.md §4.2): `from` names the
 *  edge one hole's position is measured from; drawset prints the row as
 *  pos_y_top / pos_x_far when that edge is not the datum. No tol (a hole's
 *  position tolerance is kind pos), no name. pos_y also takes `side` (the side
 *  of the sheet that hole's height row stands on, step 8).
 *  pos_t (DRAWING_CONTROLS §5 step 4) takes a FACE (inside | outside), not a
 *  side: one edge bore's position through the thickness, on a composed drawing only.
 *  The row kinds drawset prints for a hole (ROW_KIND_WORDS below says each in
 *  words): pos, pos_x, pos_x_far, pos_y, pos_y_top, pos_t, pos_t_far (through
 *  the thickness, from the inside / the outside face: drawing templates phase
 *  4), cc, dia, depth, ctq (a relation in height), ctq_across (a relation across). */
export const POS_OVERRIDE_KINDS = ["pos_x", "pos_y", "pos_t"];
/** The override fields an override_dimension may clear with null, in an op of
 *  its own: { at, kind, side: null } takes the side away and keeps the entry
 *  where it stands in overrides[] (remove + add would move it last, and the
 *  engine picks a c/c tolerance by row order). Never stored: the handler deletes the key. */
export const OVERRIDE_CLEAR_KEYS = ["tol", "name", "from", "side"];
/** An override_dimension that only clears fields (a value null). */
export const isOverrideClear = (o) => o !== null && typeof o === "object" && OVERRIDE_CLEAR_KEYS.some((k) => o[k] === null);
export const FACE_ORDERS = ["top_down", "bottom_up"];
/** Where a change lives (DRAWING_DIALOGUE §3): the engineer's choice on the prompt row. */
export const LEVELS = ["callout", "drawing", "template"];
/** Why a proposal refuses an ask, and where the change actually lives (DYNAMIC_DRAWINGS §5.2, DRAWING_DIALOGUE §7). */
export const REFUSAL_CATEGORIES = ["needs_code", "house_style", "value_in_spec", "not_in_step", "ambiguous", "relation", "scope"];
export const LIVES_IN = ["drawset.py", "step2d.py", "door_dwg.py", "STEP", "house_rule", "portal", "base_house_style"];
export const VIEW_KINDS = ["edge", "section", "groove_section", "detail", "cup_section"];
export const SHEET_KINDS = ["overview", "face", "door_overview", "hinge_sheet", "part_sheet"];
/** House scales. 2:1 and 5:1 are the integers 2 and 5 (drawset prints n:1 when S ≥ 1 on a detail). */
export const SCALES = [1, 2, 5, 10, 20];
export const EDGES = ["x_min", "x_max", "y_min", "y_max", "z_min", "z_max"];
export const SIDES = ["min", "max"];
export const HOLE_AXES = ["X", "Y", "Z"];
export const DATUM_AXES = ["x", "y"];
export const ORIENTS = ["portrait", "landscape"];
export const FACES = ["inside", "outside"];
export const CTQ_COLUMNS = ["rearmost", "frontmost"];
/** Portal facts build_temp_spec writes; never a patch's business (§3.3). */
export const PORTAL_FACT_KEYS = ["title", "drawing_number", "issue", "date", "set_name"];
export const REASON_MAX = 160;
export const PATCH_SCHEMA_VERSION = 1;

// ---------------------------------------------------------------------------
// Argument types used by SPEC_VOCAB. An arg's type is either one of these
// strings or an array (an enum of admitted values).
//   tol        tolerance string in the house grammar (ISO 2768-x only for general)
//   text       free text, never a bare number (names, captions, labels)
//   text_null  text or null (clears an edge band)
//   number     finite number ≥ 0 (a selector or threshold drawset owns)
//   integer    finite integer ≥ 1 (a sheet number, a part index)
//   index      finite integer ≥ 0 (a view's groove / hole index)
//   scale      one of SCALES
//   at         a geometric address (§3.5)
//   only_at    [[x, y], …]
//   range      [a, b] numbers, a ≤ b
//   id         a view id (A, B-B, cup) — text, never a bare number
//   id_list    [id, …]
//   labels     { z_min?: text, z_max?: text }
//   through    { D, axis?, open_at?, index? } — the hole class a section cuts
//   around     { D, index? } — the hole a detail is drawn around
//   box        { x_from_datum, y_half } — a detail's window (selectors, not printed)
//   ctq_end    { D, column }
//   about      { D } — the hole class a pair sits symmetrically about
// ---------------------------------------------------------------------------
export const SPEC_VOCAB = Object.freeze({
  set_tolerance:     { args: { kind: TOLERANCE_KINDS, tol: "tol" }, required: ["kind", "tol"] },
  remove_tolerance:  { args: { kind: TOLERANCE_KINDS }, required: ["kind"] },
  set_inside_face:   { args: { side: SIDES }, required: ["side"] },
  set_datum:         { args: { axis: DATUM_AXES, side: SIDES }, required: ["axis", "side"] },
  set_from_top_rule: { args: { within: "number" }, required: ["within"] },
  name_edge:         { args: { edge: EDGES, name: "text" }, required: ["edge", "name"] },
  set_edge_band:     { args: { edge: EDGES, text: "text_null" }, required: ["edge", "text"] },
  set_hole_rule:     { args: { D: "number", axis: HOLE_AXES, name: "text", dia_tol: "tol", depth_tol: "tol", only_at: "only_at" }, required: ["D", "axis"] },
  remove_hole_rule:  { args: { D: "number", axis: HOLE_AXES, only_at: "only_at" }, required: ["D", "axis"] },
  set_sheet_plan:    { args: { face_order: FACE_ORDERS }, required: ["face_order"] },
  override_dimension:{ args: { at: "at", kind: [...OVERRIDE_KINDS, ...POS_OVERRIDE_KINDS], tol: "tol", name: "text", from: [...SIDES, ...FACES], side: SHEET_SIDES }, required: ["at", "kind"] },
  remove_override:   { args: { at: "at", kind: [...OVERRIDE_KINDS, ...POS_OVERRIDE_KINDS] }, required: ["at", "kind"] },
  add_pair:          { args: { D: "number", cc: "number", about: "about" }, required: ["D", "cc"] },
  remove_pair:       { args: { D: "number", cc: "number" }, required: ["D", "cc"] },
  add_ctq:           { args: { a: "ctq_end", b: "ctq_end", within: "number", label: "text" }, required: ["a", "b", "within", "label"] },
  remove_ctq:        { args: { label: "text" }, required: ["label"] },
  set_view:          { args: { id: "id", scale: "scale", caption: "text", y_max_shown: "number", y_min_shown: "number", x_shown: "number", labels: "labels" }, required: ["id"] },
  add_view:          { args: { kind: VIEW_KINDS, edge: EDGES, through: "through", normal: ["x"], groove: "index", around: "around", box: "box", scale: "scale", caption: "text", y_max_shown: "number", y_min_shown: "number", x_shown: "number", labels: "labels" }, required: ["kind"] },
  remove_view:       { args: { id: "id" }, required: ["id"] },
  set_sheet:         { args: { sheet: "integer", scale: "scale", orient: ORIENTS, y_range: "range", views: "id_list" }, required: ["sheet"] },
  add_sheet:         { args: { kind: SHEET_KINDS, orient: ORIENTS, scale: "scale", y_range: "range", views: "id_list", face: FACES, part: "index" }, required: ["kind"] },
  remove_sheet:      { args: { sheet: "integer" }, required: ["sheet"] },
});
export const OPS = Object.freeze(Object.keys(SPEC_VOCAB));

/** The level CEILING of each op (DRAWING_DIALOGUE §3): an override is one
 *  callout's business; views and sheets carry ids derived per part, so they
 *  stay on the drawing; the rest may be promoted into the template. The scope
 *  the engineer chooses is a ceiling, never a coercion: under Template an op
 *  with a lower ceiling stays on the drawing and the card says so. */
export const OP_LEVEL = Object.freeze({
  set_tolerance: "template", remove_tolerance: "drawing", set_inside_face: "template", set_datum: "template", set_from_top_rule: "template",
  name_edge: "template", set_edge_band: "template", set_hole_rule: "template", remove_hole_rule: "template",
  set_sheet_plan: "template", add_pair: "template", remove_pair: "template", add_ctq: "template", remove_ctq: "template",
  override_dimension: "callout", remove_override: "callout",
  set_view: "drawing", add_view: "drawing", remove_view: "drawing",
  set_sheet: "drawing", add_sheet: "drawing", remove_sheet: "drawing",
});
export const levelOf = (op) => OP_LEVEL[op && typeof op === "object" ? op.op : op] || null;
/** The template body's own keys a promotion may write (never overrides, views or sheets: derived per part). */
export const TEMPLATE_KEYS = Object.freeze(["tolerances", "datums", "plan", "edge_names", "edge_band", "features", "pairs", "ctq"]);

/** What each view kind must carry besides `kind` (drawset reads these without a default). */
export const VIEW_KIND_REQUIRED = Object.freeze({
  edge: ["edge"],
  section: ["through"],
  groove_section: ["groove"],
  detail: ["around", "box"],
  cup_section: ["through"],
});

/** The sheet kinds only a door is drawn on (drawset hinge_sheet / door_overview / part_sheet). */
export const DOOR_SHEET_KINDS = Object.freeze(["door_overview", "hinge_sheet", "part_sheet"]);
/** The view kinds that print their own caption ("SECTION B-B 1:2"): a caption there is never read. */
export const SECTION_VIEW_KINDS = Object.freeze(["section", "groove_section", "cup_section"]);

/** What each view kind may carry besides `kind`: the arguments drawset READS
 *  for that kind (DRAWING_CONTROLS.md §5 step 2). Anything else on an add_view
 *  would draw nothing, so it is refused.
 *    edge:           caption drawset.py:3571; drawn at its sheet's scale (step 2 item 4); labels never read
 *    section:        caption hard-coded :3717
 *    groove_section: caption hard-coded :3821
 *    detail:         caption :4008 (a door's hinge_sheet); labels never read
 *    cup_section:    labels :4053; caption hard-coded :4058-4059 */
export const VIEW_KIND_ARGS = Object.freeze({
  edge: Object.freeze(["edge", "caption"]),
  section: Object.freeze(["through", "normal", "y_max_shown", "y_min_shown", "scale", "labels"]),
  groove_section: Object.freeze(["groove", "x_shown", "scale", "labels"]),
  detail: Object.freeze(["around", "box", "scale", "caption"]),
  cup_section: Object.freeze(["through", "x_shown", "scale", "labels"]),
});

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const BARE_NUMBER = /^\s*[-+−]?\d+(?:[.,]\d+)?\s*(?:mm)?\s*$/i;
/** "12", " 0.5 ", "-3", "12 mm" — a value, not a tolerance or a name. */
export const isBareNumber = (v) => isNum(v) || (typeof v === "string" && BARE_NUMBER.test(v));
const near = (a, b, eps = 0.01) => isNum(a) && isNum(b) && Math.abs(a - b) < eps;
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

// ---------------------------------------------------------------------------
// Tolerance grammar — ±n | +n -n | +n -0 | 0 -n | ISO 2768-[fmcv]
// ---------------------------------------------------------------------------
const NUM = "\\d+(?:\\.\\d+)?";
const RE_SYM = new RegExp(`^(?:\\u00b1|\\+/-|\\+-)\\s*(${NUM})$`);
const RE_ASYM = new RegExp(`^(\\+?${NUM})\\s+[-\\u2212](${NUM})$`);
const RE_ISO = /^ISO\s*2768\s*-\s*([fmcv])$/i;

const stripNum = (s) => {
  // "0.50" → "0.5", "0.0" → "0", "1.0" → "1"; leaves "0.3" alone.
  if (!s.includes(".")) return s;
  const t = s.replace(/0+$/, "").replace(/\.$/, "");
  return t === "" ? "0" : t;
};

/**
 * parseTolerance("+0.3 -0") → { ok: true, form: "asym", text: "+0.3 -0" }
 * parseTolerance("±0.2")    → { ok: true, form: "sym",  text: "±0.2" }
 * parseTolerance("ISO 2768-m", { general: true }) → { ok: true, form: "iso", text: "ISO 2768-m" }
 * Anything else → { ok: false, reason }. A bare number is a value and is named as such.
 * `text` is the canonical spelling drawset prints (ASCII minus, no stray spaces).
 */
export function parseTolerance(str, opts = {}) {
  const general = !!(opts && opts.general);
  if (typeof str !== "string") {
    if (isNum(str)) return { ok: false, reason: `bare number ${str} is a value, not a tolerance; write ±n, +n -n, +n -0 or 0 -n` };
    return { ok: false, reason: "tolerance must be a string in the house grammar (±n, +n -n, +n -0, 0 -n)" };
  }
  const s = str.trim().replace(/−/g, "-");
  if (s === "") return { ok: false, reason: "tolerance is empty" };
  if (isBareNumber(s)) return { ok: false, reason: `bare number "${str.trim()}" is a value, not a tolerance; write ±n, +n -n, +n -0 or 0 -n` };
  let m = s.match(RE_SYM);
  if (m) return { ok: true, form: "sym", text: `±${stripNum(m[1])}` };
  m = s.match(RE_ASYM);
  if (m) {
    const plus = m[1].replace(/^\+/, "");
    const text = `${plus === "0" || stripNum(plus) === "0" ? "+0" : "+" + stripNum(plus)} -${stripNum(m[2])}`;
    return { ok: true, form: "asym", text };
  }
  m = s.match(RE_ISO);
  if (m) {
    if (!general) return { ok: false, reason: "ISO 2768 is the general tolerance only; a kind or a dimension takes ±n, +n -n, +n -0 or 0 -n" };
    return { ok: true, form: "iso", text: `ISO 2768-${m[1].toLowerCase()}` };
  }
  return { ok: false, reason: `"${str.trim()}" is not a tolerance; write ±n, +n -n, +n -0 or 0 -n${general ? " or ISO 2768-[fmcv]" : ""}` };
}

// ---------------------------------------------------------------------------
// Addresses (§3.5) — hole { type, axis, D, pos }, groove { type, axis, offset, edge? },
// pocket { type, at: [x, y] }. Matched ±0.01 mm like drawset's at_match.
// ---------------------------------------------------------------------------
export const AT_TYPES = ["hole", "groove", "pocket"];

function checkAt(at) {
  if (!isObj(at)) return "at must be an object { type, … }";
  if (!AT_TYPES.includes(at.type)) return `at.type must be one of ${AT_TYPES.join(", ")}`;
  const allowed = at.type === "hole" ? ["type", "axis", "D", "pos"]
    : at.type === "groove" ? ["type", "axis", "offset", "edge"]
    : ["type", "at"];
  for (const k of Object.keys(at)) if (!allowed.includes(k)) return `unknown key at.${k}`;
  if (at.type === "hole") {
    if (!isAxis(at.axis)) return "at.axis must be X, Y or Z";
    if (!isNum(at.D) || at.D <= 0) return "at.D must be a positive number";
    if (!Array.isArray(at.pos) || at.pos.length !== 2 || !at.pos.every(isNum)) return "at.pos must be [p0, p1]";
  } else if (at.type === "groove") {
    if (!isAxis(at.axis)) return "at.axis must be X, Y or Z";
    if (!isNum(at.offset)) return "at.offset must be a number";
    if (at.edge !== undefined && !SIDES.includes(at.edge)) return "at.edge must be min or max";
  } else if (!Array.isArray(at.at) || at.at.length !== 2 || !at.at.every(isNum)) {
    return "at.at must be [x, y] (the pocket's floor centre)";
  }
  return null;
}
const isAxis = (a) => typeof a === "string" && HOLE_AXES.includes(a.toUpperCase());
const normAt = (at) => {
  const o = clone(at);
  if (o.axis) o.axis = String(o.axis).toUpperCase();
  return o;
};

/** Two addresses point at the same feature (positions within 0.01 mm). */
export function atEquals(a, b) {
  if (!isObj(a) || !isObj(b) || a.type !== b.type) return false;
  const ax = (o) => String(o.axis || "").toUpperCase();
  if (a.type === "hole") {
    return ax(a) === ax(b) && near(a.D, b.D)
      && Array.isArray(a.pos) && Array.isArray(b.pos) && a.pos.length === 2 && b.pos.length === 2
      && near(a.pos[0], b.pos[0]) && near(a.pos[1], b.pos[1]);
  }
  if (a.type === "groove") {
    return ax(a) === ax(b) && near(a.offset, b.offset) && (a.edge == null || b.edge == null || a.edge === b.edge);
  }
  if (a.type === "pocket") {
    return Array.isArray(a.at) && Array.isArray(b.at) && a.at.length === 2 && b.at.length === 2
      && near(a.at[0], b.at[0]) && near(a.at[1], b.at[1]);
  }
  return false;
}

const onlyAtEquals = (a, b) => {
  if (a == null && b == null) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every((p, i) => near(p[0], b[i][0]) && near(p[1], b[i][1]));
};

// ---------------------------------------------------------------------------
// Validation (§3.3 rules) — one op in, { ok: op } or { reason } out
// ---------------------------------------------------------------------------
function checkArg(name, type, v, ctx) {
  // ctx = { op } so "tol" can know whether ISO is admitted.
  if (Array.isArray(type)) {
    if (type === HOLE_AXES) return isAxis(v) ? null : `${name} must be X, Y or Z`;
    return type.includes(v) ? null : `${name} must be one of ${type.join(", ")}`;
  }
  switch (type) {
    case "tol": {
      const general = ctx.op === "set_tolerance" && ctx.kind === "general";
      const p = parseTolerance(v, { general });
      return p.ok ? null : `${name}: ${p.reason}`;
    }
    case "text":
      if (typeof v !== "string") return isNum(v) ? `${name}: bare number ${v} is a value, not a name` : `${name} must be text`;
      if (isBareNumber(v)) return `${name}: bare number "${v.trim()}" is a value, not a name`;
      return null;
    case "text_null":
      if (v === null) return null;
      return checkArg(name, "text", v, ctx);
    case "id":
      if (typeof v !== "string" || v.trim() === "") return `${name} must be a view id`;
      if (isBareNumber(v)) return `${name}: "${v}" is not a view id`;
      return null;
    case "id_list":
      if (!Array.isArray(v)) return `${name} must be a list of view ids`;
      for (const x of v) { const r = checkArg(name + "[]", "id", x, ctx); if (r) return r; }
      return null;
    case "number":
      return isNum(v) && v >= 0 ? null : `${name} must be a number ≥ 0`;
    case "integer":
      return Number.isInteger(v) && v >= 1 ? null : `${name} must be an integer ≥ 1`;
    case "index":
      return Number.isInteger(v) && v >= 0 ? null : `${name} must be an integer ≥ 0`;
    case "scale":
      return SCALES.includes(v) ? null : `${name} must be one of ${SCALES.join(", ")} (2:1 and 5:1 are 2 and 5)`;
    case "at":
      return checkAt(v);
    case "only_at":
      if (!Array.isArray(v) || v.length === 0) return `${name} must be [[x, y], …]`;
      if (!v.every((p) => Array.isArray(p) && p.length === 2 && p.every(isNum))) return `${name} must be [[x, y], …]`;
      return null;
    case "range":
      if (!Array.isArray(v) || v.length !== 2 || !v.every(isNum) || v[0] > v[1]) return `${name} must be [a, b] with a ≤ b`;
      return null;
    case "labels": {
      if (!isObj(v)) return `${name} must be { z_min?, z_max? }`;
      for (const k of Object.keys(v)) {
        if (!["z_min", "z_max"].includes(k)) return `unknown key ${name}.${k}`;
        const r = checkArg(`${name}.${k}`, "text", v[k], ctx); if (r) return r;
      }
      return null;
    }
    case "through": {
      if (!isObj(v)) return `${name} must be { D, axis?, open_at?, index? }`;
      for (const k of Object.keys(v)) if (!["D", "axis", "open_at", "index"].includes(k)) return `unknown key ${name}.${k}`;
      if (!isNum(v.D) || v.D <= 0) return `${name}.D must be a positive number`;
      if (v.axis !== undefined && !isAxis(v.axis)) return `${name}.axis must be X, Y or Z`;
      if (v.open_at !== undefined && !SIDES.includes(v.open_at)) return `${name}.open_at must be min or max`;
      if (v.index !== undefined && !(Number.isInteger(v.index) && v.index >= 0)) return `${name}.index must be an integer ≥ 0`;
      return null;
    }
    case "around": {
      if (!isObj(v)) return `${name} must be { D, index? }`;
      for (const k of Object.keys(v)) if (!["D", "index"].includes(k)) return `unknown key ${name}.${k}`;
      if (!isNum(v.D) || v.D <= 0) return `${name}.D must be a positive number`;
      if (v.index !== undefined && !(Number.isInteger(v.index) && v.index >= 0)) return `${name}.index must be an integer ≥ 0`;
      return null;
    }
    case "box": {
      if (!isObj(v)) return `${name} must be { x_from_datum, y_half }`;
      for (const k of Object.keys(v)) if (!["x_from_datum", "y_half"].includes(k)) return `unknown key ${name}.${k}`;
      if (!isNum(v.x_from_datum) || !isNum(v.y_half)) return `${name} must be { x_from_datum, y_half } (numbers)`;
      return null;
    }
    case "ctq_end": {
      if (!isObj(v)) return `${name} must be { D, column }`;
      for (const k of Object.keys(v)) if (!["D", "column"].includes(k)) return `unknown key ${name}.${k}`;
      if (!isNum(v.D) || v.D <= 0) return `${name}.D must be a positive number`;
      if (!CTQ_COLUMNS.includes(v.column)) return `${name}.column must be ${CTQ_COLUMNS.join(" or ")}`;
      return null;
    }
    case "about": {
      if (!isObj(v)) return `${name} must be { D }`;
      for (const k of Object.keys(v)) if (k !== "D") return `unknown key ${name}.${k}`;
      if (!isNum(v.D) || v.D <= 0) return `${name}.D must be a positive number`;
      return null;
    }
    default:
      return `internal: unknown arg type ${type}`;
  }
}

// ---------------------------------------------------------------------------
// What draws nothing (DRAWING_CONTROLS.md §5 step 2): the words, one source
// for validateOp (a new op, context-free), contextRefusal (a new op, against
// the drawing) and inertInPatch / inertOp (a stored op, flagged at read time).
// ---------------------------------------------------------------------------
/** An `L-L` view id: drawset names every section-type view so (drawset.py:957, :2227). */
const SECTION_ID = /^([A-Z])-\1$/;
/** A single-letter view id: on a panel, an edge view (drawset.py:950-959, :2222-2223). */
const EDGE_ID = /^[A-Z]$/;
export const HONESTY_WORDS = Object.freeze({
  edge_scale: "an edge view is drawn at its sheet's scale; change the sheet's scale (set_sheet)",
  edge_labels: "an edge view prints no face labels; labels apply to sections",
  detail_labels: "a detail view prints no face labels; labels apply to sections",
  edge_range: "an edge view draws the whole edge; y_max_shown, y_min_shown and x_shown apply to sections",
  detail: "a panel has no hinge sheet; a detail view is drawn only on a door's hinge sheet",
  cup_section: "a panel has no cup to section; a cup section is drawn only on a door's hinge sheet",
  name_edge: "under the type's rules an edge is named by its word (front, rear, bottom, top); the name would not print",
  labels_composed: "under the type's rules a section's faces are named by their edge words; labels would not print",
  pos_t_not_composed: "this drawing is drawn without rules, so a position through the thickness is measured from the model's zero face; set Thickness from on the type's rule",
  pos_tol_not_composed: "this drawing is drawn without rules, so a hole's position tolerance is the Base's hole position tolerance; set Position on the type's rule or Hole positions for all",
  cc_tol_not_composed: "this drawing is drawn without rules, so a c/c prints no tolerance; a c/c tolerance applies on a drawing composed by a type's rules (set c/c on the type's rule)",
  side_not_composed: "this drawing is drawn without rules, so the side a height row or a c/c stands on is the engine's; a side applies on a drawing composed by a type's rules",
  // Step 11a (DRAWING_CONTROLS §5 step 11): what the engine cannot draw; it fails such a view by name.
  edge_front_rear: "a front- or rear-edge view is not built yet (step 11c)",
  edge_face: "z_min and z_max are the panel's faces, not edges",
  section_front_rear: "a section through a front- or rear-edge hole is not built yet (step 11c)",
  face_sheet_views: "{sheet} is a face sheet: it draws no views; list {ids} on an overview sheet",
  view_unlisted: "no sheet lists this view, so it is not drawn; list it on an overview sheet (set_sheet views or add_sheet views)",
});
/** The edges an edge view is not drawn on: x (front and rear) until step 11c, z (the faces) never. */
const FRONT_REAR_EDGES = ["x_min", "x_max"], FACE_EDGES = ["z_min", "z_max"];
/** sheet N (null: an added sheet) is a face sheet that lists views: HONESTY_WORDS.face_sheet_views filled in. */
const faceSheetViewsWhy = (sheet, ids) => HONESTY_WORDS.face_sheet_views.replace("{sheet}", sheet == null ? "the added sheet" : `sheet ${sheet}`).replace("{ids}", ids.join(", "));
const sectionKindCaptionWhy = (kind) => `a ${kind} view prints its own caption (SECTION and its scale); caption applies to edge and detail views`;
const sectionCaptionWhy = (id) => `${id} is a section; a section prints its own caption (SECTION ${id} and its scale); caption applies to edge and detail views`;
const doorSheetWhy = (kind) => `a ${kind} is a door sheet; a panel is drawn on overview and face sheets`;
const doorSheetInertWhy = (kind) => `a ${kind} is a door sheet; on a panel it switches the type's rules off and a hinge sheet without a detail view fails`;
/** Why an add_view of `kind` may not carry `k` (null: it may). */
function addViewArgWhy(kind, k) {
  if ((VIEW_KIND_ARGS[kind] || []).includes(k)) return null;
  if (k === "caption" && SECTION_VIEW_KINDS.includes(kind)) return sectionKindCaptionWhy(kind);
  if (k === "scale" && kind === "edge") return HONESTY_WORDS.edge_scale;
  if (k === "labels" && kind === "edge") return HONESTY_WORDS.edge_labels;
  if (k === "labels" && kind === "detail") return HONESTY_WORDS.detail_labels;
  return `${k} does not apply to ${/^[aeiou]/.test(kind) ? "an" : "a"} ${kind} view`;
}
/** The view-range knobs: drawset's edge_view never reads them (drawset.py:3489-3586). */
const RANGE_KNOBS = ["y_max_shown", "y_min_shown", "x_shown"];

/** Validate one op → { ok: normalisedOp } | { reason }. */
export function validateOp(raw) {
  if (!isObj(raw)) return { reason: "op must be an object" };
  const name = raw.op;
  if (typeof name !== "string" || !OPS.includes(name)) {
    return { reason: coverFaceInPatchWhy(raw) || recipeInPatchWhy(raw) || `unknown op ${JSON.stringify(name === undefined ? null : name)}; the vocabulary is ${OPS.join(", ")}` };
  }
  const def = SPEC_VOCAB[name];
  // Portal facts first, so the refusal says why rather than "unknown key".
  for (const k of Object.keys(raw)) {
    if (PORTAL_FACT_KEYS.includes(k)) return { reason: `${k} is a portal fact written at render time, not a patch field` };
  }
  for (const k of Object.keys(raw)) {
    if (k === "op" || k === "reason") continue;
    if (!(k in def.args)) return { reason: `unknown key ${k} for ${name}` };
  }
  if (!("reason" in raw) || typeof raw.reason !== "string") return { reason: `${name}: reason must be a string (may be empty)` };
  if (raw.reason.length > REASON_MAX) return { reason: `${name}: reason longer than ${REASON_MAX} characters` };
  for (const k of def.required) {
    if (raw[k] === undefined) return { reason: `${name}: ${k} is required` };
  }
  const out = { op: name, reason: raw.reason };
  const ctx = { op: name, kind: raw.kind };
  for (const [k, type] of Object.entries(def.args)) {
    if (raw[k] === undefined) continue;
    // override_dimension { at, kind, <field>: null } clears that field in place (see OVERRIDE_CLEAR_KEYS).
    if (raw[k] === null && name === "override_dimension" && OVERRIDE_CLEAR_KEYS.includes(k)) { out[k] = null; continue; }
    const r = checkArg(k, type, raw[k], ctx);
    if (r) return { reason: `${name}: ${r}` };
    let v = clone(raw[k]);
    if (type === "tol") v = parseTolerance(raw[k], { general: ctx.op === "set_tolerance" && ctx.kind === "general" }).text;
    else if (type === HOLE_AXES) v = String(v).toUpperCase();
    else if (type === "at") v = normAt(v);
    else if (type === "through" && v.axis) v.axis = String(v.axis).toUpperCase();
    out[k] = v;
  }
  // Cross-field rules
  switch (name) {
    case "override_dimension": {
      const cleared = OVERRIDE_CLEAR_KEYS.filter((k) => out[k] === null);
      if (cleared.length) {
        if (OVERRIDE_CLEAR_KEYS.some((k) => out[k] !== undefined && out[k] !== null)) return { reason: "override_dimension: a field is cleared (null) in an op of its own; give no other field with it" };
        for (const k of cleared) {
          const ok = k === "side" ? (out.kind === "pos_y" || out.kind === "cc")
            : k === "from" ? POS_OVERRIDE_KINDS.includes(out.kind)
            : k === "name" ? out.kind === "dia"
            : !POS_OVERRIDE_KINDS.includes(out.kind);
          if (!ok) return { reason: `override_dimension: kind ${out.kind} has no ${k} to clear` };
        }
        break;
      }
      const POS_TOL_WORDS = "a hole's position tolerance is kind pos; it applies to every position row of that hole";
      if (out.side !== undefined && out.kind !== "pos_y" && out.kind !== "cc") return { reason: "override_dimension: side applies to pos_y and cc only (the side of the sheet a height row or a c/c stands on)" };
      if (out.kind === "pos_t") {
        // A face per edge bore (DRAWING_CONTROLS §5 step 4): the words follow the hand.
        if (out.from === undefined || !FACES.includes(out.from)) return { reason: "override_dimension: kind pos_t takes from (inside or outside: the face the position through the thickness is measured from)" };
        if (out.tol !== undefined) return { reason: `override_dimension: kind pos_t takes no tol; ${POS_TOL_WORDS}` };
        if (out.name !== undefined) return { reason: "override_dimension: kind pos_t takes from only" };
        if (out.at.type !== "hole") return { reason: "override_dimension: kind pos_t needs a hole address" };
        if (out.at.axis === "Z") return { reason: "override_dimension: kind pos_t needs a hole drilled into an edge; a hole in a face has no position through the thickness" };
        break;
      }
      if (POS_OVERRIDE_KINDS.includes(out.kind)) {
        // A datum per dimension (DRAWING_DIALOGUE §4.2), and on pos_y the side of
        // its height row (step 8). The tolerance is the hole's: kind pos.
        const sideOk = out.kind === "pos_y";
        if (out.tol !== undefined) return { reason: `override_dimension: kind ${out.kind} takes no tol; ${POS_TOL_WORDS}` };
        if (out.name !== undefined) return { reason: `override_dimension: kind ${out.kind} takes ${sideOk ? "from or side" : "from"} only` };
        if (out.from !== undefined && !SIDES.includes(out.from)) return { reason: `override_dimension: kind ${out.kind} takes from (min or max: the edge the position is measured from)` };
        if (out.from === undefined && !(sideOk && out.side !== undefined)) return { reason: `override_dimension: kind ${out.kind} takes from (min or max: the edge the position is measured from)${sideOk ? " or side (left or right)" : ""}` };
        if (out.at.type !== "hole") return { reason: `override_dimension: kind ${out.kind} needs a hole address` };
        break;
      }
      if (out.from !== undefined) return { reason: "override_dimension: from applies to pos_x, pos_y and pos_t only" };
      if (out.kind === "pos") {
        // One hole's position tolerance (step 8, §6 Q13): every position row of the hole.
        if (out.name !== undefined) return { reason: "override_dimension: kind pos takes tol only (one hole's position tolerance)" };
        if (out.tol === undefined) return { reason: "override_dimension: kind pos takes tol (one hole's position tolerance)" };
        if (out.at.type !== "hole") return { reason: "override_dimension: kind pos needs a hole address" };
        break;
      }
      if (out.kind === "cc") {
        // One c/c pair, keyed on either hole (step 8, §6 Q14, Q16).
        if (out.name !== undefined) return { reason: "override_dimension: kind cc takes tol or side only (a c/c is a relation; it has no name)" };
        if (out.tol === undefined && out.side === undefined) return { reason: "override_dimension: kind cc takes tol (the pair's c/c tolerance) or side (left or right), or both" };
        if (out.at.type !== "hole") return { reason: "override_dimension: kind cc needs a hole address (either hole of the pair)" };
        break;
      }
      if (out.tol === undefined && out.name === undefined) return { reason: "override_dimension: give tol or name (or both)" };
      if (out.name !== undefined && out.kind !== "dia") return { reason: "override_dimension: name only with kind dia (the callout names the hole, not its depth)" };
      if ((out.kind === "groove_width" || out.kind === "groove_depth") && out.at.type !== "groove") return { reason: `override_dimension: kind ${out.kind} needs a groove address` };
      if (out.kind === "pocket_depth" && out.at.type !== "pocket") return { reason: "override_dimension: kind pocket_depth needs a pocket address" };
      if ((out.kind === "dia" || out.kind === "depth") && out.at.type !== "hole") return { reason: `override_dimension: kind ${out.kind} needs a hole address` };
      break;
    }
    case "set_hole_rule":
      if (out.name === undefined && out.dia_tol === undefined && out.depth_tol === undefined) return { reason: "set_hole_rule: give name, dia_tol or depth_tol" };
      break;
    case "add_view": {
      const need = VIEW_KIND_REQUIRED[out.kind] || [];
      for (const k of need) if (out[k] === undefined) return { reason: `add_view: a ${out.kind} view needs ${need.join(" and ")}` };
      // Only what drawset reads for the kind (VIEW_KIND_ARGS); the words say why.
      for (const k of Object.keys(out)) {
        if (k === "op" || k === "reason" || k === "kind") continue;
        const why = addViewArgWhy(out.kind, k);
        if (why) return { reason: `add_view: ${why}` };
      }
      break;
    }
    case "set_view":
      if (out.caption !== undefined && SECTION_ID.test(out.id)) return { reason: `set_view: ${sectionCaptionWhy(out.id)}` };
      break;
    case "add_sheet":
      if (out.kind === "face" && out.y_range === undefined) return { reason: "add_sheet: a face sheet needs y_range" };
      if (out.kind === "part_sheet" && out.part === undefined) return { reason: "add_sheet: a part_sheet needs part" };
      break;
    default:
      break;
  }
  return { ok: out };
}

/** validateOps(ops) → { ok: [normalised ops], rejected: [{ op, reason }] }. Never throws on bad input. */
export function validateOps(ops) {
  const ok = [], rejected = [];
  if (!Array.isArray(ops)) return { ok, rejected: [{ op: ops, reason: "ops must be an array" }] };
  for (const raw of ops) {
    const r = validateOp(raw);
    if (r.ok) ok.push(r.ok); else rejected.push({ op: raw, reason: r.reason });
  }
  return { ok, rejected };
}

// ---------------------------------------------------------------------------
// The drawing's context (DRAWING_CONTROLS.md §5 step 2). validateOp stays
// context-free; these read what the drawing is — a panel or a door, composed
// under a type's rules or not — and refuse a NEW op that would draw nothing
// there. A STORED op is never refused or rewritten: inertInPatch / inertOp
// name it at read time (getDrawingSpec honesty), and it renders as before.
// Unknown (null) never refuses.
// ---------------------------------------------------------------------------
const doorSheetIn = (sheets) => Array.isArray(sheets) && sheets.some((s) => isObj(s) && DOOR_SHEET_KINDS.includes(s.kind));
/** A body that carries a rule set: the first two RULE_BODY_KEYS, rules and edges,
 *  decide (drawset.py:2370 composes when rules or stated edges exist). */
const hasEdges = (b) => isObj(b) && isObj(b.edges) && Object.keys(b.edges).length > 0;
const rulesOf = (b) => (isObj(b) && Array.isArray(b.rules) ? b.rules.filter(isObj) : []);
/** Mirror of drawset.py compose_rules (:1245-1259) and :2311-2313: the Base's rules
 *  less those the type switches `off` (a type rule with a Base id replaces it), plus
 *  the type's rules; edges are the type's or else the Base's. With no type, the body's own. */
const hasRuleSet = (body, baseBody) => {
  if (!isObj(baseBody)) return rulesOf(body).length > 0 || hasEdges(body);
  if (rulesOf(body).length > 0 || hasEdges(body) || hasEdges(baseBody)) return true;
  const off = new Set(isObj(body) && Array.isArray(body.off) ? body.off : []);
  return rulesOf(baseBody).some((r) => !off.has(r.id));
};

/** viewContext({ version, baseBody, patch, job, dims }) → { panel, composed, composed_from, facts }
 *  version:  the drawing_spec_versions row the live head is on ({ id, kind, body })
 *  baseBody: the Base body when version is a type version, else null
 *  patch:    the live head's patch snapshot (or null)
 *  job:      the current issue's render job ({ spec_version_id, result }) or null; dims: its dimension rows (optional)
 *  panel: a template version, or a per-part spec with no door sheet (in its body or added by the patch).
 *  composed: the render's fact (result.layout, drawset.py:5380-5382) when that render is on
 *  the version; otherwise rules or stated edges in the type or Base body (drawset.py:2306-2370). */
export function viewContext({ version, baseBody, patch, job, dims } = {}) {
  if (!isObj(version)) return { panel: null, composed: null, composed_from: null };
  const body = isObj(version.body) ? version.body : {};
  const patchDoor = isObj(patch) && isObj(patch.sheets) && doorSheetIn(patch.sheets.add);
  const panel = version.kind === "template" ? true : !(doorSheetIn(body.sheets) || patchDoor);
  if (isObj(job) && isObj(job.result) && job.spec_version_id != null && job.spec_version_id === version.id) {
    return { panel, composed: job.result.layout != null, composed_from: "render", facts: viewFacts(version, patch, dims, panel) };
  }
  const composed = hasRuleSet(body, baseBody) && panel && !patchDoor;
  return { panel, composed, composed_from: "spec", facts: viewFacts(version, patch, dims, panel) };
}

const refusal = (op, why, category, lives_in) => ({ reason: `${op}: ${why}`, category, lives_in });

/** contextRefusal(op, ctx) → null | { reason, category, lives_in }. `op` is
 *  already normalised by validateOp. Only a NEW op meets this. */
export function contextRefusal(op, ctx) {
  if (!isObj(op) || !isObj(ctx)) return null;
  const panel = ctx.panel === true, composed = ctx.composed === true, step11a = viewRefusal(op, ctx); if (step11a) return step11a;
  switch (op.op) {
    case "override_dimension":
      // Known not composed only (null / unknown never refuses): the engine applies a
      // pos_t (step 4), a pos or cc tolerance and a side (step 8, §6 Q15) on a composed drawing only.
      if (ctx.composed === false) { const why = notComposedWhy(op); if (why) return refusal("override_dimension", why, "scope", "portal"); }
      return null;
    case "add_view":
      if (panel && op.kind === "detail") return refusal("add_view", HONESTY_WORDS.detail, "needs_code", "drawset.py");
      if (panel && op.kind === "cup_section") return refusal("add_view", HONESTY_WORDS.cup_section, "needs_code", "drawset.py");
      if (composed && op.labels !== undefined) return refusal("add_view", HONESTY_WORDS.labels_composed, "scope", "portal");
      return null;
    case "add_sheet":
      if (panel && DOOR_SHEET_KINDS.includes(op.kind)) return refusal("add_sheet", doorSheetWhy(op.kind), "needs_code", "drawset.py");
      return null;
    case "name_edge":
      if (composed) return refusal("name_edge", HONESTY_WORDS.name_edge, "scope", "portal");
      return null;
    case "set_view":
      if (composed && op.labels !== undefined) return refusal("set_view", HONESTY_WORDS.labels_composed, "scope", "portal");
      // Rule 4a: an edge view follows its sheet's scale (the engine pins it), so
      // its own scale draws nothing. A stored one is flagged (inertOp, inertInPatch).
      if (panel && EDGE_ID.test(String(op.id)) && op.scale !== undefined) return refusal("set_view", HONESTY_WORDS.edge_scale, "house_style", "house_rule");
      if (panel && EDGE_ID.test(String(op.id)) && op.labels !== undefined) return refusal("set_view", HONESTY_WORDS.edge_labels, "house_style", "house_rule");
      if (panel && EDGE_ID.test(String(op.id)) && RANGE_KNOBS.some((k) => op[k] !== undefined)) return refusal("set_view", HONESTY_WORDS.edge_range, "house_style", "house_rule");
      return null;
    default:
      return null;
  }
}

/** What a stored op draws nothing for, judged against the drawing as it stands
 *  now: validateOp's step-2 refusals (context-free), else contextRefusal. null: it draws. */
export function inertOp(op, ctx) {
  if (!isObj(op) || typeof op.op !== "string") return null;
  if (op.op === "add_view" && VIEW_KINDS.includes(op.kind) && !notBuiltViewWhy(op, isObj(ctx) && isObj(ctx.facts) ? ctx.facts.render : null)) {
    for (const k of ["caption", "scale", "labels"]) {
      const why = op[k] !== undefined ? addViewArgWhy(op.kind, k) : null;
      if (why) return why;
    }
  }
  if (op.op === "set_view" && op.caption !== undefined && SECTION_ID.test(String(op.id))) return sectionCaptionWhy(op.id);
  // A pos_y { from, side } on a drawing not composed: its datum still draws (only
  // the side does not, which inertInPatch keys as overrides[i].side), so the op is not inert.
  if (op.op === "override_dimension") { const d = drawableOverride(op, ctx); if (d && d !== op) return null; }
  const cr = contextRefusal(op, ctx);
  if (cr) return cr.reason.replace(/^[a-z_]+: /, "");
  return null;
}

/** inertInPatch(patch, ctx) → [{ key, why }]: what a stored snapshot carries
 *  that draws nothing on this drawing. Read only; nothing is removed. */
export function inertInPatch(patch, ctx) {
  const out = [];
  if (!isObj(patch)) return out;
  const c = isObj(ctx) ? ctx : {};
  const panel = c.panel === true, composed = c.composed === true;
  const views = isObj(patch.views) ? patch.views : {};
  const facts = isObj(c.facts) ? c.facts : null;
  const unlisted = new Set(unlistedAdds(patch, facts));
  (Array.isArray(views.add) ? views.add : []).forEach((v, i) => {
    if (!isObj(v)) return;
    if (panel && (v.kind === "detail" || v.kind === "cup_section")) { out.push({ key: `views.add[${i}]`, why: HONESTY_WORDS[v.kind] }); return; }
    // Step 11a: a view the engine does not draw (it fails the render by name), or one no sheet lists.
    const notBuilt = notBuiltViewWhy(v, facts?.render);
    if (notBuilt) { out.push({ key: `views.add[${i}]`, why: notBuilt }); return; }
    if (unlisted.has(i)) { out.push({ key: `views.add[${i}]`, why: HONESTY_WORDS.view_unlisted }); return; }
    if (v.caption !== undefined && SECTION_VIEW_KINDS.includes(v.kind)) out.push({ key: `views.add[${i}].caption`, why: sectionKindCaptionWhy(v.kind) });
    if (v.scale !== undefined && v.kind === "edge") out.push({ key: `views.add[${i}].scale`, why: HONESTY_WORDS.edge_scale });
    if (v.labels !== undefined) {
      if (v.kind === "edge" || v.kind === "detail") out.push({ key: `views.add[${i}].labels`, why: addViewArgWhy(v.kind, "labels") });
      else if (composed) out.push({ key: `views.add[${i}].labels`, why: HONESTY_WORDS.labels_composed });
    }
  });
  for (const [id, knobs] of Object.entries(isObj(views.set) ? views.set : {})) {
    if (!isObj(knobs)) continue;
    const edge = panel && EDGE_ID.test(id);
    if (knobs.caption !== undefined && SECTION_ID.test(id)) out.push({ key: `views.set.${id}.caption`, why: sectionCaptionWhy(id) });
    if (knobs.scale !== undefined && edge) out.push({ key: `views.set.${id}.scale`, why: HONESTY_WORDS.edge_scale });
    if (knobs.labels !== undefined && (edge || composed)) out.push({ key: `views.set.${id}.labels`, why: composed ? HONESTY_WORDS.labels_composed : HONESTY_WORDS.edge_labels });
    if (edge) for (const k of RANGE_KNOBS) if (knobs[k] !== undefined) out.push({ key: `views.set.${id}.${k}`, why: HONESTY_WORDS.edge_range });
    // Step 11a: a range knob the view's kind does not read (x_shown on a plain section), the kind
    // read from the drawing's views when known (the per-part body, else the render's rows).
    const kind = edge ? null : viewKindOf(facts, id, panel);
    if (kind) for (const k of RANGE_KNOBS) if (knobs[k] !== undefined && !VIEW_KIND_ARGS[kind].includes(k)) out.push({ key: `views.set.${id}.${k}`, why: kind === "edge" ? HONESTY_WORDS.edge_range : addViewArgWhy(kind, k) });
  }
  if (composed) for (const edge of Object.keys(isObj(patch.edge_names) ? patch.edge_names : {})) out.push({ key: `edge_names.${edge}`, why: HONESTY_WORDS.name_edge });
  if (c.composed === false) (Array.isArray(patch.overrides) ? patch.overrides : []).forEach((o, i) => {
    const why = notComposedWhy(o);
    // A side riding with a from (pos_y): only the side draws nothing; the datum still does.
    if (why) out.push({ key: o.kind === "pos_y" && o.from !== undefined ? `overrides[${i}].side` : `overrides[${i}]`, why });
  });
  const sheets = isObj(patch.sheets) ? patch.sheets : {};
  // Step 11a: views listed on a face sheet (a face sheet draws none; the engine fails it by name).
  for (const [n, knobs] of Object.entries(isObj(sheets.set) ? sheets.set : {})) {
    if (isObj(knobs) && Array.isArray(knobs.views) && knobs.views.length && sheetKindOf(facts, Number(n), patch) === "face") out.push({ key: `sheets.set.${n}.views`, why: faceSheetViewsWhy(Number(n), knobs.views) });
  }
  (Array.isArray(sheets.add) ? sheets.add : []).forEach((s, i) => {
    if (!isObj(s)) return;
    if (panel && DOOR_SHEET_KINDS.includes(s.kind)) out.push({ key: `sheets.add[${i}]`, why: doorSheetInertWhy(s.kind) });
    else if (s.kind === "face" && Array.isArray(s.views) && s.views.length) out.push({ key: `sheets.add[${i}].views`, why: faceSheetViewsWhy(null, s.views) });
  });
  return out;
}

/** Which HONESTY_WORDS a stored or new override_dimension meets on a drawing
 *  known NOT to be composed (step 4 pos_t; step 8 pos tol, cc tol, side). null: none. */
function notComposedWhy(o) {
  if (!isObj(o) || isOverrideClear(o)) return null;
  if (o.kind === "pos_t") return HONESTY_WORDS.pos_t_not_composed;
  if (o.kind === "pos" && o.tol !== undefined) return HONESTY_WORDS.pos_tol_not_composed;
  if (o.kind === "cc" && o.tol !== undefined) return HONESTY_WORDS.cc_tol_not_composed;
  if (o.side !== undefined) return HONESTY_WORDS.side_not_composed;
  return null;
}

// ---------------------------------------------------------------------------
// Step 11a (DRAWING_CONTROLS §5 step 11): what the engine cannot draw yet is
// refused in code, a stored one is flagged, and a view or sheet difference is
// judged against the drawing's own views and sheets when they are known.
// ---------------------------------------------------------------------------
/** The view letters drawset mints, in order: I and O never, and since step 11a
 *  never P, Q, R or S, the datum letters (drawset.py DATUM_LETTERS). */
export const VIEW_LETTERS = "ABCDEFGHJKLMNTUVWXYZ";

/** Why an add_view (new or stored) is not drawn by the engine at all: an edge view on a
 *  front/rear (x) edge or on a face (z); a section through a front/rear-edge hole. null: it may be.
 *  STEP x is the front/rear axis of every panel drawset draws (the front edge sits at x min or x max,
 *  drawset.py frame check), so a hole drilled along X enters a front or rear edge. A `through`
 *  without an axis is judged from the render's holes when they were read (`render`, renderFacts):
 *  every hole of that Ø along X, the section is through a front/rear-edge hole. */
function notBuiltViewWhy(v, render) {
  if (!isObj(v)) return null;
  if (v.kind === "edge" && FRONT_REAR_EDGES.includes(v.edge)) return HONESTY_WORDS.edge_front_rear;
  if (v.kind === "edge" && FACE_EDGES.includes(v.edge)) return HONESTY_WORDS.edge_face;
  if (v.kind === "section" && isObj(v.through)) {
    const axis = String(v.through.axis || "").toUpperCase();
    if (axis === "X") return HONESTY_WORDS.section_front_rear;
    if (!axis && isObj(render) && Array.isArray(render.holes)) {
      const cls = render.holes.filter((h) => near(h.D, Number(v.through.D)));
      if (cls.length && cls.every((h) => h.axis === "X")) return HONESTY_WORDS.section_front_rear;
    }
  }
  return null;
}
/** Where each of notBuiltViewWhy's words lives: a front/rear view is code (step 11c); z is never an edge (house rule). */
const notBuiltCategory = (why) => (why === HONESTY_WORDS.edge_face ? ["house_style", "house_rule"] : ["needs_code", "drawset.py"]);

/** The drawing's views and sheets as the render's dimension rows show them (labels
 *  "overview", "face N", "view A", "section B-B", "detail D"). null when there are no rows.
 *  A section's kind is read on a panel only: groove rows → groove_section, hole rows → section
 *  (a door's cup section is labelled apart and keeps no kind here). */
export function renderFacts(dims, panel) {
  const rows = (Array.isArray(dims) ? dims : []).filter(isObj);
  if (!rows.length) return null;
  const views = {}, sheets = {}, holes = [], rowTypes = {};
  let sheet_count = 0;
  for (const r of rows) {
    const n = Number(r.sheet);
    if (Number.isInteger(n) && n > 0) sheet_count = Math.max(sheet_count, n);
    const label = String(r.view ?? "");
    if (label === "overview") sheets[n] = sheets[n] || "overview";
    else if (/^face \d+$/.test(label)) sheets[n] = "face";
    const m = /^(view|section|detail) (\S+)$/.exec(label);
    if (m) {
      const id = m[2];
      if (!(id in views)) { views[id] = m[1] === "view" && panel === true ? "edge" : m[1] === "detail" ? "detail" : null; rowTypes[id] = new Set(); }
      if (isObj(r.at)) rowTypes[id].add(r.at.type);
      if (m[1] === "section" && panel === true) views[id] = rowTypes[id].has("groove") ? "groove_section" : rowTypes[id].has("hole") ? "section" : null;
    }
    if (isObj(r.at) && r.at.type === "hole" && isNum(Number(r.at.D))) holes.push({ D: Number(r.at.D), axis: String(r.at.axis || "").toUpperCase() });
  }
  return { views, sheets, sheet_count, holes };
}

/** The facts viewContext carries beside panel and composed: what the version itself says
 *  (a per-part body's views and sheets; a template's derived sheets: 1 overview, then face
 *  sheets), how many sheets the patch adds, and the render's rows when they were read. */
function viewFacts(version, patch, dims, panel) {
  const body = isObj(version?.body) ? version.body : {};
  const template = version?.kind === "template";
  const own = (list) => (!template && Array.isArray(list) ? list.filter(isObj) : null);
  const views = own(body.views), sheets = own(body.sheets);
  const adds = isObj(patch) && isObj(patch.sheets) && Array.isArray(patch.sheets.add) ? patch.sheets.add.length : 0;
  return {
    template,
    views: views ? Object.fromEntries(views.filter((v) => v.id != null).map((v) => [String(v.id), v.kind ?? null])) : null,
    sheets: sheets ? sheets.map((sh, i) => ({ sheet: Number(sh.sheet ?? i + 1), kind: sh.kind ?? null, views: Array.isArray(sh.views) ? sh.views.map(String) : [] })) : null,
    adds,
    render: renderFacts(dims, panel),
  };
}

/** The kind of sheet `n` as a stored or new set_sheet meets it (drawset applies a set to the
 *  sheets before the patch adds or removes any). null: not known. */
function sheetKindOf(facts, n, patch) {
  if (!isObj(facts) || !Number.isInteger(n)) return null;
  if (Array.isArray(facts.sheets)) return (facts.sheets.find((sh) => sh.sheet === n) || {}).kind ?? null;
  const adds = isObj(patch) && isObj(patch.sheets) && Array.isArray(patch.sheets.add) ? patch.sheets.add.length : facts.adds || 0;
  const r = facts.render;
  if (facts.template && n === 1) return "overview";
  // A template with no sheets added: 1 overview, then one or more face sheets (derive_template).
  // Sheet 2 always exists; a later number only up to the render's sheet count, else not known.
  if (facts.template && adds === 0) return n === 2 || (r && n <= r.sheet_count) ? "face" : null;
  return r && n <= r.sheet_count - adds ? r.sheets[n] ?? null : null;
}

/** The kind of view `id`: the per-part body's, else the render's (a panel's). null: not known. */
function viewKindOf(facts, id, panel) {
  if (!isObj(facts)) return null;
  if (isObj(facts.views) && facts.views[id]) return facts.views[id];
  const r = facts.render;
  return panel === true && r && VIEW_KINDS.includes(r.views[id]) ? r.views[id] : null;
}

/** The ids drawset would mint for the patch's added views (drawset.py apply_patch), or null
 *  when the drawing's own view ids are not known (a template: they are derived per part). */
function mintedIds(patch, facts) {
  if (!isObj(facts) || !isObj(facts.views)) return null;
  const used = new Set(Object.keys(facts.views));
  return (isObj(patch.views) && Array.isArray(patch.views.add) ? patch.views.add : []).map((v) => {
    const L = [...VIEW_LETTERS].find((c) => !used.has(c) && !used.has(`${c}-${c}`));
    const id = L === undefined ? null : isObj(v) && (v.kind === "edge" || v.kind === "detail") ? L : `${L}-${L}`;
    if (id) used.add(id);
    return id;
  });
}

/** The positions in views.add no sheet lists: drawset draws a view only where a sheet lists
 *  its id. Known for a per-part spec (its ids and sheets are in the body); for a template
 *  only when the patch lists no view on any sheet. Unknown gives none. */
function unlistedAdds(patch, facts) {
  const adds = isObj(patch?.views) && Array.isArray(patch.views.add) ? patch.views.add : [];
  if (!adds.length || !isObj(facts)) return [];
  const sh = isObj(patch.sheets) ? patch.sheets : {};
  const set = isObj(sh.set) ? sh.set : {};
  const listed = new Set();
  const take = (ids) => { if (Array.isArray(ids)) ids.forEach((x) => listed.add(String(x))); };
  if (Array.isArray(facts.sheets)) facts.sheets.forEach((s) => take(isObj(set[String(s.sheet)]) && Array.isArray(set[String(s.sheet)].views) ? set[String(s.sheet)].views : s.views));
  else Object.values(set).forEach((k) => take(isObj(k) ? k.views : null));
  (Array.isArray(sh.add) ? sh.add : []).forEach((s) => take(isObj(s) ? s.views : null));
  const minted = mintedIds(patch, facts);
  if (minted) {
    const removed = new Set((Array.isArray(patch.views.remove) ? patch.views.remove : []).map(String));
    return minted.map((id, i) => (id && !listed.has(id) && !removed.has(id) ? i : -1)).filter((i) => i >= 0);
  }
  return facts.template && listed.size === 0 ? adds.map((_, i) => i) : [];
}

/** contextRefusal's step-11a rules (a NEW op; the words are HONESTY_WORDS'). null: none. */
function viewRefusal(op, ctx) {
  const facts = isObj(ctx.facts) ? ctx.facts : null;
  switch (op.op) {
    case "add_view": {
      const why = notBuiltViewWhy(op, facts?.render);
      return why ? refusal("add_view", why, ...notBuiltCategory(why)) : null;
    }
    case "add_sheet":
      return op.kind === "face" && Array.isArray(op.views) && op.views.length ? refusal("add_sheet", faceSheetViewsWhy(null, op.views), "needs_code", "drawset.py") : null;
    case "set_sheet":
      return Array.isArray(op.views) && op.views.length && sheetKindOf(facts, op.sheet, null) === "face" ? refusal("set_sheet", faceSheetViewsWhy(op.sheet, op.views), "needs_code", "drawset.py") : null;
    case "set_view": {
      const panel = ctx.panel === true;
      if (panel && EDGE_ID.test(String(op.id))) return null;   // rule 4a's own words below
      const kind = viewKindOf(facts, String(op.id), panel);
      const k = kind ? RANGE_KNOBS.find((x) => op[x] !== undefined && !VIEW_KIND_ARGS[kind].includes(x)) : null;
      if (!k) return null;
      return kind === "edge" ? refusal("set_view", HONESTY_WORDS.edge_range, "house_style", "house_rule") : refusal("set_view", addViewArgWhy(kind, k), "needs_code", "portal");
    }
    default:
      return null;
  }
}

/** Whether judging `x` (a stored patch, or an array of new ops) needs the render's rows:
 *  a range knob on a view whose kind its id does not say (B-B: a section or a groove section);
 *  a section `through` with no axis (its holes say whether it is a front/rear-edge one); views
 *  listed on a sheet after 1 (whether it is a face sheet, once sheets are added or past sheet 2). */
export function needsRenderFacts(x) {
  const knob = (k) => isObj(k) && RANGE_KNOBS.some((r) => k[r] !== undefined);
  const noAxis = (v) => isObj(v) && v.kind === "section" && isObj(v.through) && !v.through.axis;
  const lists = (n, k) => Number(n) >= 2 && isObj(k) && Array.isArray(k.views) && k.views.length > 0;
  if (Array.isArray(x)) return x.some((op) => isObj(op) && ((op.op === "set_view" && !EDGE_ID.test(String(op.id)) && knob(op))
    || (op.op === "add_view" && noAxis(op)) || (op.op === "set_sheet" && lists(op.sheet, op))));
  const set = isObj(x) && isObj(x.views) && isObj(x.views.set) ? x.views.set : {};
  const add = isObj(x) && isObj(x.views) && Array.isArray(x.views.add) ? x.views.add : [];
  const sheets = isObj(x) && isObj(x.sheets) && isObj(x.sheets.set) ? x.sheets.set : {};
  return Object.entries(set).some(([id, k]) => !EDGE_ID.test(id) && knob(k)) || add.some(noAxis)
    || Object.entries(sheets).some(([n, k]) => lists(n, k));
}

/** ctx with the render's rows added to its facts (portal-ai reads them after viewContext). */
export function addRenderFacts(ctx, dims) {
  if (isObj(ctx) && isObj(ctx.facts)) ctx.facts.render = renderFacts(dims, ctx.panel);
  return ctx;
}

/** A stored override as it still draws on THIS drawing: on a drawing known NOT
 *  to be composed the parts notComposedWhy names draw nothing and a NEW op
 *  carrying them is refused whole (contextRefusal, §6 Q15), so the op that puts
 *  the entry back (× on a pending line, Revert) carries only what still draws.
 *  A pos_y keeps its `from` without its `side`; a pos_t, a pos or cc tol and a
 *  side alone give null (nothing to put back). Composed or unknown: unchanged. */
export function drawableOverride(o, ctx) {
  if (isOverrideClear(o)) return o;
  if (!isObj(o) || !isObj(ctx) || ctx.composed !== false || !notComposedWhy(o)) return o;
  if (o.kind === "pos_y" && o.from !== undefined) { const { side: _side, ...rest } = o; return rest; }
  return null;
}

// ---------------------------------------------------------------------------
// The snapshot (§3.3 schema 1)
// ---------------------------------------------------------------------------
export function emptyPatch(base) {
  return {
    v: PATCH_SCHEMA_VERSION,
    base: base === undefined ? null : clone(base),
    tolerances: {}, datums: {}, plan: {}, edge_names: {}, edge_band: {},
    features: [], pairs: [], ctq: [], overrides: [],
    views: { set: {}, add: [], remove: [] },
    sheets: { set: {}, add: [], remove: [] },
  };
}

/** A full copy of `patch` with every schema-1 key present (so handlers never test for undefined). */
function normalisePatch(patch) {
  const p = emptyPatch(patch && patch.base !== undefined ? patch.base : null);
  if (!isObj(patch)) return p;
  for (const k of ["tolerances", "datums", "plan", "edge_names", "edge_band"]) if (isObj(patch[k])) p[k] = clone(patch[k]);
  for (const k of ["features", "pairs", "ctq", "overrides"]) if (Array.isArray(patch[k])) p[k] = clone(patch[k]);
  for (const k of ["views", "sheets"]) {
    if (!isObj(patch[k])) continue;
    if (isObj(patch[k].set)) p[k].set = clone(patch[k].set);
    if (Array.isArray(patch[k].add)) p[k].add = clone(patch[k].add);
    if (Array.isArray(patch[k].remove)) p[k].remove = clone(patch[k].remove);
  }
  // Keys schema 1 does not know (a hand-written _note, say) travel along untouched.
  for (const k of Object.keys(patch)) if (!(k in p)) p[k] = clone(patch[k]);
  return p;
}

const stripOp = (op, ...drop) => {
  const o = {};
  for (const [k, v] of Object.entries(op)) if (k !== "op" && k !== "reason" && !drop.includes(k)) o[k] = v;
  return o;
};
const featureKey = (row, op) => near(row.D, op.D) && String(row.axis || "").toUpperCase() === String(op.axis || "").toUpperCase()
  && onlyAtEquals(row.only_at, op.only_at);
const pairKey = (row, op) => near(row.D, op.D) && near(row.cc, op.cc);

/** One handler per op. Each returns null (applied) or a reason string (rejected, patch unchanged). */
export const OP_HANDLERS = Object.freeze({
  set_tolerance(p, op) { p.tolerances[op.kind] = op.tol; return null; },
  // The patch stops saying anything about the kind; the template value applies again.
  remove_tolerance(p, op) { if (!(op.kind in p.tolerances)) return `no ${op.kind} tolerance in this patch`; delete p.tolerances[op.kind]; return null; },
  set_inside_face(p, op) { p.datums.inside_face = op.side; return null; },
  set_datum(p, op) { p.datums[op.axis] = op.side; return null; },
  set_from_top_rule(p, op) { p.datums.y_from_top_within = op.within; return null; },
  set_sheet_plan(p, op) { p.plan.face_order = op.face_order; return null; },
  name_edge(p, op) { p.edge_names[op.edge] = op.name; return null; },
  set_edge_band(p, op) { p.edge_band[op.edge] = op.text; return null; },
  set_hole_rule(p, op) {
    const row = stripOp(op);
    const i = p.features.findIndex((r) => featureKey(r, op));
    const prev = p.features[i];
    if (i < 0) p.features.push(row);
    else p.features[i] = { ...prev, ...row, D: prev.D, axis: prev.axis, ...(prev.only_at ? { only_at: prev.only_at } : {}) };
    return null;
  },
  remove_hole_rule(p, op) {
    const n = p.features.length;
    p.features = p.features.filter((r) => !featureKey(r, op));
    return p.features.length === n ? `no hole rule for Ø${op.D} ${op.axis}${op.only_at ? " at " + JSON.stringify(op.only_at) : ""} in this patch` : null;
  },
  override_dimension(p, op) {
    const row = stripOp(op);
    const i = p.overrides.findIndex((r) => r.kind === op.kind && atEquals(r.at, op.at));
    // A clear ({ <field>: null }) takes the field away IN PLACE: the entry keeps its
    // index, so a later-row-wins pick (the engine's c/c tolerance) is unchanged. Nothing left: the entry goes.
    if (isOverrideClear(op)) {
      if (i < 0) return `no ${op.kind} override at ${canonicalJson(op.at)} in this patch`;
      const next = { ...p.overrides[i] };
      for (const k of OVERRIDE_CLEAR_KEYS) if (row[k] === null) delete next[k];
      if (Object.keys(next).some((k) => k !== "at" && k !== "kind")) p.overrides[i] = next; else p.overrides.splice(i, 1);
      return null;
    }
    // The address that first registered the override stays the key; tol/name merge.
    if (i < 0) p.overrides.push(row); else p.overrides[i] = { ...p.overrides[i], ...row, at: p.overrides[i].at };
    return null;
  },
  remove_override(p, op) {
    const n = p.overrides.length;
    p.overrides = p.overrides.filter((r) => !(r.kind === op.kind && atEquals(r.at, op.at)));
    return p.overrides.length === n ? `no ${op.kind} override at ${canonicalJson(op.at)} in this patch` : null;
  },
  add_pair(p, op) {
    const row = stripOp(op);
    const i = p.pairs.findIndex((r) => pairKey(r, op));
    if (i < 0) p.pairs.push(row); else p.pairs[i] = { ...p.pairs[i], ...row };
    return null;
  },
  remove_pair(p, op) {
    const n = p.pairs.length;
    p.pairs = p.pairs.filter((r) => !pairKey(r, op));
    return p.pairs.length === n ? `no pair Ø${op.D} c/c ${op.cc} in this patch` : null;
  },
  add_ctq(p, op) {
    const row = stripOp(op);
    const i = p.ctq.findIndex((r) => r.label === op.label);
    if (i < 0) p.ctq.push(row); else p.ctq[i] = row;
    return null;
  },
  remove_ctq(p, op) {
    const n = p.ctq.length;
    p.ctq = p.ctq.filter((r) => r.label !== op.label);
    return p.ctq.length === n ? `no CTQ labelled "${op.label}" in this patch` : null;
  },
  set_view(p, op) {
    const knobs = stripOp(op, "id");
    if (Object.keys(knobs).length === 0) return "set_view: nothing to set";
    p.views.remove = p.views.remove.filter((id) => id !== op.id);
    p.views.set[op.id] = { ...(p.views.set[op.id] || {}), ...knobs };
    return null;
  },
  add_view(p, op) { p.views.add.push(stripOp(op)); return null; },
  remove_view(p, op) {
    delete p.views.set[op.id];
    if (!p.views.remove.includes(op.id)) p.views.remove.push(op.id);
    return null;
  },
  set_sheet(p, op) {
    const knobs = stripOp(op, "sheet");
    if (Object.keys(knobs).length === 0) return "set_sheet: nothing to set";
    const key = String(op.sheet);
    p.sheets.remove = p.sheets.remove.filter((n) => Number(n) !== op.sheet);
    p.sheets.set[key] = { ...(p.sheets.set[key] || {}), ...knobs };
    return null;
  },
  add_sheet(p, op) { p.sheets.add.push(stripOp(op)); return null; },
  remove_sheet(p, op) {
    delete p.sheets.set[String(op.sheet)];
    if (!p.sheets.remove.some((n) => Number(n) === op.sheet)) p.sheets.remove.push(op.sheet);
    return null;
  },
});

/**
 * applySpecOps(patch, ops) → { patch, rejected }. A new snapshot object (v: 1,
 * base kept); the input is never mutated. Ops are validated first; a rejected
 * op is reported with its reason and the rest are applied in order.
 */
export function applySpecOps(patch, ops) {
  const out = normalisePatch(patch);
  const { ok, rejected } = validateOps(ops);
  for (const op of ok) {
    const r = OP_HANDLERS[op.op](out, op);
    if (r) rejected.push({ op, reason: r });
  }
  return { patch: out, rejected };
}

// ---------------------------------------------------------------------------
// Promote (DRAWING_DIALOGUE §5): a template-scope turn writes a new template
// BODY. Only the body's own keys (TEMPLATE_KEYS) change, by the same key-level
// merge apply_patch does for them in drawset; views, sheets and overrides are
// derived per part and never land here. This is not an "effective spec": the
// result is a template body, itself an input, and drawset still derives
// everything from it.
// ---------------------------------------------------------------------------
/**
 * promoteTemplate(body, ops) → { body, promoted, kept, rejected }.
 *   promoted: the admitted template-level ops, applied to the new body
 *   kept:     admitted ops below the template ceiling (they stay on the drawing)
 *   rejected: what the validator or a handler refused
 * The input body is never mutated.
 */
export function promoteTemplate(body, ops) {
  const src = isObj(body) ? body : {};
  const out = clone(src);
  const { ok, rejected } = validateOps(ops);
  const promoted = [], kept = [];
  // Seed a patch with the body's own keys so the one handler set edits them in place.
  const seed = emptyPatch(null);
  for (const k of ["tolerances", "datums", "plan", "edge_names", "edge_band"]) if (isObj(src[k])) seed[k] = clone(src[k]);
  for (const k of ["features", "pairs", "ctq"]) if (Array.isArray(src[k])) seed[k] = clone(src[k]);
  for (const op of ok) {
    if (levelOf(op) !== "template") { kept.push(op); continue; }
    const r = OP_HANDLERS[op.op](seed, op);
    if (r) rejected.push({ op, reason: r }); else promoted.push(op);
  }
  for (const k of TEMPLATE_KEYS) {
    const v = seed[k];
    if (isObj(v) ? Object.keys(v).length || isObj(src[k]) : v.length || Array.isArray(src[k])) out[k] = clone(v);
  }
  return { body: out, promoted, kept, rejected };
}

/**
 * stripPromoted(patch, promotedOps) → a new patch without what the promotion
 * now carries in the body (so nothing is said twice when the drawing is
 * carried onto the new version). Only keys the ops set are removed.
 */
export function stripPromoted(patch, promotedOps) {
  const p = normalisePatch(patch);
  for (const op of Array.isArray(promotedOps) ? promotedOps : []) {
    if (!isObj(op)) continue;
    switch (op.op) {
      case "set_tolerance": delete p.tolerances[op.kind]; break;
      case "set_inside_face": delete p.datums.inside_face; break;
      case "set_datum": delete p.datums[op.axis]; break;
      case "set_from_top_rule": delete p.datums.y_from_top_within; break;
      case "set_sheet_plan": delete p.plan.face_order; break;
      case "name_edge": delete p.edge_names[op.edge]; break;
      case "set_edge_band": delete p.edge_band[op.edge]; break;
      case "set_hole_rule": case "remove_hole_rule": p.features = p.features.filter((r) => !featureKey(r, op)); break;
      case "add_pair": case "remove_pair": p.pairs = p.pairs.filter((r) => !pairKey(r, op)); break;
      case "add_ctq": case "remove_ctq": p.ctq = p.ctq.filter((r) => r.label !== op.label); break;
      default: break;
    }
  }
  return p;
}

// ---------------------------------------------------------------------------
// Canonical JSON and sha256
// ---------------------------------------------------------------------------
/** Keys sorted recursively, no whitespace, JSON.stringify semantics for values. Stable across runtimes. */
export function canonicalJson(v) {
  if (v === undefined) return undefined;
  return canon(v);
}
function canon(v) {
  if (Array.isArray(v)) return "[" + v.map((x) => { const s = canon(x); return s === undefined ? "null" : s; }).join(",") + "]";
  if (v !== null && typeof v === "object") {
    if (typeof v.toJSON === "function") return canon(v.toJSON());
    const parts = [];
    for (const k of Object.keys(v).sort()) {
      const s = canon(v[k]);
      if (s !== undefined) parts.push(JSON.stringify(k) + ":" + s);
    }
    return "{" + parts.join(",") + "}";
  }
  return JSON.stringify(v); // string, number (NaN/Infinity → null), boolean, null; undefined/function → undefined
}

/** sha256 hex. A string is hashed as given; anything else goes through canonicalJson first. */
export async function canonicalSha(v) {
  const text = typeof v === "string" ? v : canonicalJson(v);
  const bytes = new TextEncoder().encode(text === undefined ? "" : text);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------------------------------------------------------------------------
// Dimension lists — rows { sheet, feature, kind, value, text, tol, view, at }
// ---------------------------------------------------------------------------
/** The compare key: the geometric address when the row has one, else the feature id; plus the kind. */
export function dimKey(row) {
  const head = row && row.at != null ? canonicalJson(row.at) : String(row && row.feature);
  return head + "|" + (row && row.kind);
}

/** Rows by key. The same (at, kind) printed on two sheets gets #2, #3 … in (sheet, view) order. */
function indexDims(rows) {
  const groups = new Map();
  for (const r of rows || []) {
    const k = dimKey(r);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const m = new Map();
  for (const [k, list] of groups) {
    list.sort((a, b) => (Number(a.sheet) - Number(b.sheet)) || String(a.view || "").localeCompare(String(b.view || "")));
    list.forEach((r, i) => m.set(i === 0 ? k : `${k}#${i + 1}`, r));
  }
  return m;
}
const valueEq = (a, b) => near(Number(a), Number(b), 1e-6);
/** The row kinds one position moves between when it is measured from the other
 *  side: a per-dimension datum override (drawset prints the far edge as the
 *  second kind) and, through the thickness, a rule's "from the outside face". */
export const POS_SWAP = Object.freeze({ pos_x: ["pos_x", "pos_x_far"], pos_y: ["pos_y", "pos_y_top"], pos_t: ["pos_t", "pos_t_far"] });
/** The POS_SWAP families that are another FACE, not another edge (counted as face_swaps). */
const FACE_SWAP_FAMILIES = ["pos_t"];

/**
 * diffDimensionLists(a, b) → { added, removed, value_changed, tol_changed, text_changed, same, swaps, counts }.
 * Precedence per row: value > tol > text. Each entry carries the key and the
 * row(s): added/removed { key, row }, changes { key, feature, kind, at, sheet, before, after }.
 * swaps [{ at, from, to, before, after }]: one row gone and one new at the same
 * address under the other kind of a POS_SWAP pair (from / to are the kinds).
 */
export function diffDimensionLists(a, b) {
  const A = indexDims(a), B = indexDims(b);
  const out = { added: [], removed: [], value_changed: [], tol_changed: [], text_changed: [], same: [], swaps: [] };
  for (const [k, rb] of B) if (!A.has(k)) out.added.push({ key: k, row: rb });
  for (const [k, ra] of A) {
    const rb = B.get(k);
    if (!rb) { out.removed.push({ key: k, row: ra }); continue; }
    const e = { key: k, feature: rb.feature, kind: rb.kind, at: rb.at === undefined ? null : rb.at, sheet: rb.sheet, before: ra, after: rb };
    if (!valueEq(ra.value, rb.value)) out.value_changed.push(e);
    else if ((ra.tol || "") !== (rb.tol || "")) out.tol_changed.push(e);
    else if ((ra.text || "") !== (rb.text || "")) out.text_changed.push(e);
    else out.same.push(e);
  }
  // A per-dimension datum move prints the same hole from the other edge: one
  // row gone and one row new at the same address, kinds swapped (pos_y →
  // pos_y_top, pos_x → pos_x_far). Counted so the strip can say "measured
  // from the other edge" instead of leaving an added/removed pair to read.
  // The thickness pair (pos_t ↔ pos_t_far, a rule's "from the outside face")
  // is counted apart: it is another face, not another edge.
  let datum_swaps = 0, face_swaps = 0;
  const used = new Set();
  for (const rm of out.removed) {
    const at = rm.row && rm.row.at;
    if (!isObj(at)) continue;
    const family = Object.keys(POS_SWAP).find((f) => POS_SWAP[f].includes(rm.row.kind));
    if (!family) continue;
    const other = POS_SWAP[family].find((k) => k !== rm.row.kind);
    const match = (ad) => ad.row && ad.row.kind === other && atEquals(ad.row.at, at);
    // Each added row pairs with at most one removed row: a row that went
    // without a replacement stays removed and is said so.
    const hit = out.added.find((ad) => !used.has(ad) && match(ad));
    if (!hit) continue;
    used.add(hit);
    if (FACE_SWAP_FAMILIES.includes(family)) face_swaps++; else datum_swaps++;
    out.swaps.push({ at, from: rm.row.kind, to: other, before: rm.row, after: hit.row });
  }
  out.counts = {
    a: A.size, b: B.size,
    added: out.added.length, removed: out.removed.length,
    value_changed: out.value_changed.length, tol_changed: out.tol_changed.length,
    text_changed: out.text_changed.length, same: out.same.length, datum_swaps, face_swaps,
  };
  return out;
}

// ---------------------------------------------------------------------------
// Row kinds and a diff in words (DRAWING_TEMPLATES §4.4 Compare; the drawing
// surface's compare strip reads the same builders: one implementation)
// ---------------------------------------------------------------------------
/** A row kind in words; a key name is never printed (describeRowKind). */
export const ROW_KIND_WORDS = Object.freeze({
  pos: "position",
  pos_x: "from the front edge", pos_x_far: "from the rear edge",
  pos_y: "from the bottom edge", pos_y_top: "from the top edge",
  pos_t: "from the inside face", pos_t_far: "from the outside face",
  cc: "c/c", dia: "Ø", depth: "depth",
  ctq: "relation in height", ctq_across: "relation across",
  thickness: "board thickness", edge_round: "edge round",
});
/** The edge kinds: which axis a position row runs along and whether it is printed from the far edge. */
const EDGE_KINDS = Object.freeze({ pos_x: ["x", false], pos_x_far: ["x", true], pos_y: ["y", false], pos_y_top: ["y", true] });
/** The words of a row kind, "dimension" for a kind this file does not know.
 *  The engine prints pos_x / pos_y from the DATUM edge and pos_x_far /
 *  pos_y_top from the opposite one, so the edge a row starts from depends on
 *  the list it is in. `ctx` (optional) says which list:
 *    datums     { x, y } "min" | "max" — the effective datum sides;
 *    edge_names { "y_max": "hinge edge", … } — an edge's own name wins;
 *    composed   true for a render with rules: front / bottom ARE the datum
 *               edges there by definition, so the words never swap.
 *  With no context, or the datums at min, the words are ROW_KIND_WORDS'. On a
 *  list that is not composed with the y datum at max the pair reads the other
 *  way round (x = max is refused by the engine there, so x never swaps). */
export function describeRowKind(kind, ctx) {
  const k = String(kind);
  if (!Object.prototype.hasOwnProperty.call(ROW_KIND_WORDS, k)) return "dimension";
  const edge = EDGE_KINDS[k];
  if (edge && isObj(ctx)) {
    const [axis, far] = edge;
    const datum = isObj(ctx.datums) && ctx.datums[axis] === "max" ? "max" : "min";
    const side = far ? (datum === "max" ? "min" : "max") : datum;
    const name = isObj(ctx.edge_names) ? String(ctx.edge_names[`${axis}_${side}`] ?? "").trim() : "";
    if (name) return `from ${name}`;
    if (!ctx.composed && axis === "y" && datum === "max") return far ? ROW_KIND_WORDS.pos_y : ROW_KIND_WORDS.pos_y_top;
  }
  return ROW_KIND_WORDS[k];
}
const dimNum = (v) => (typeof v === "number" ? String(Math.round(v * 100) / 100) : String(v ?? ""));
/** An address in words: "Ø5 at (37, 58.5)", "groove X at 12", "pocket at (40, 300)"; "" for none. */
export function describeAt(at) {
  if (!at || typeof at !== "object") return "";
  if (at.type === "hole") return `Ø${dimNum(at.D)} at (${dimNum(at.pos?.[0])}, ${dimNum(at.pos?.[1])})`;
  if (at.type === "groove") return `groove ${String(at.axis || "").toUpperCase()} at ${dimNum(at.offset)}`;
  if (at.type === "pocket") return `pocket at (${dimNum(at.at?.[0])}, ${dimNum(at.at?.[1])})`;
  return "";
}
const pluralWord = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
/** n rows of a kind as a noun phrase: "3 c/c", "2 positions from the rear edge", "1 diameter", "4 dimensions". */
function kindCount(n, kind, ctx) {
  const w = describeRowKind(kind, ctx);
  if (w.startsWith("from ")) return `${pluralWord(n, "position")} ${w}`;
  if (w === "c/c") return `${n} c/c`;
  if (w === "Ø") return pluralWord(n, "diameter");
  if (w === "relation in height") return `${pluralWord(n, "relation")} in height`;
  if (w === "relation across") return `${pluralWord(n, "relation")} across`;
  return pluralWord(n, w);
}

/** The compare strip's head segments, in order: [{ text, warn }]. The same
 *  words the drawing surface printed inline before phase 5, plus the thickness
 *  pair ("measured from the other face"). */
export function describeDiffHead(diff) {
  const c = (diff && diff.counts) || {};
  const n = (v) => Number(v) || 0;
  const head = [
    { text: `${n(c.a)} → ${n(c.b)}`, warn: false },
    { text: `${pluralWord(n(c.tol_changed), "tolerance")} changed`, warn: false },
    { text: `${pluralWord(n(c.value_changed), "value")} changed`, warn: n(c.value_changed) > 0 },
  ];
  const swaps = n(c.datum_swaps), faces = n(c.face_swaps);
  if (swaps) head.push({ text: `${pluralWord(swaps, "dimension")} measured from the other edge`, warn: false });
  if (faces) head.push({ text: `${pluralWord(faces, "dimension")} measured from the other face`, warn: false });
  const added = n(c.added) - swaps - faces, removed = n(c.removed) - swaps - faces;
  if (added > 0 || removed > 0) head.push({ text: `+${added} added · ${removed} removed`, warn: true });
  return head;
}

/** The differing rows in words, grouped, the largest group first, at most
 *  `max` lines and then "and n more". Never a key name. `datums`, `edge_names`
 *  and `composed` are describeRowKind's context, of the AFTER list. */
export function describeDiffRows(diff, { max = 40, datums, edge_names, composed } = {}) {
  const ctx = datums || edge_names || composed ? { datums, edge_names, composed } : undefined;
  const d = diff || {};
  const swaps = Array.isArray(d.swaps) ? d.swaps : [];
  const swappedRows = new Set();
  for (const s of swaps) { swappedRows.add(s.before); swappedRows.add(s.after); }
  const groups = [];
  const tally = (list, keyOf, lineOf) => {
    const m = new Map();
    for (const x of list) { const k = keyOf(x); if (!m.has(k)) m.set(k, { n: 0, x }); m.get(k).n++; }
    for (const { n, x } of m.values()) groups.push({ n, line: lineOf(n, x) });
  };
  tally(swaps, (s) => String(s.to), (n, s) => `${pluralWord(n, "position")} now ${describeRowKind(s.to, ctx)}`);
  tally((d.added || []).filter((e) => !swappedRows.has(e.row)), (e) => String(e.row && e.row.kind),
    (n, e) => `${kindCount(n, e.row && e.row.kind, ctx)} added`);
  tally((d.removed || []).filter((e) => !swappedRows.has(e.row)), (e) => String(e.row && e.row.kind),
    (n, e) => `${kindCount(n, e.row && e.row.kind, ctx)} removed`);
  const tolOf = (r) => (r && r.tol ? String(r.tol) : "no tolerance");
  tally(d.tol_changed || [], (e) => `${e.kind}|${tolOf(e.before)}|${tolOf(e.after)}`,
    (n, e) => `${kindCount(n, e.kind, ctx)}: ${tolOf(e.before)} → ${tolOf(e.after)}`);
  groups.sort((x, y) => y.n - x.n);
  const lines = groups.map((g) => g.line);
  for (const e of d.value_changed || []) {
    const where = describeAt(e.at) || (e.at && e.at.type === "outline" ? "outline" : "");
    lines.push(`${where ? `${where} · ` : ""}${describeRowKind(e.kind, ctx)}: ${dimNum(e.before && e.before.value)} → ${dimNum(e.after && e.after.value)}`);
  }
  const texts = (d.text_changed || []).length;
  if (texts) lines.push(`${pluralWord(texts, "text")} changed`);
  const cap = Number.isInteger(max) && max > 0 ? max : 40;
  if (lines.length <= cap) return lines;
  return [...lines.slice(0, cap), `and ${lines.length - cap} more`];
}

/** The rows of the AFTER list a diff touched (added, swapped, changed), as
 *  [{ sheet, feature, kind }], deduped: what a viewer lights amber. */
export function diffTouchedKeys(diff) {
  const d = diff || {};
  const seen = new Set(), out = [];
  const add = (r) => {
    if (!r) return;
    const k = `${r.sheet}|${r.feature}|${r.kind}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ sheet: r.sheet, feature: r.feature, kind: r.kind });
  };
  for (const e of d.added || []) add(e.row);
  for (const k of ["value_changed", "tol_changed", "text_changed"]) for (const e of d[k] || []) add(e.after);
  return out;
}

/** movedRows(a, b) → n: the rows that are the same dimension in both lists
 *  (matched as a multiset on feature-or-address, kind, value, text and
 *  tolerance) and stand on another sheet or in another view. The diff above
 *  cannot see them: sheet and view are not part of a row's key. */
export function movedRows(a, b) {
  const idOf = (r) => [
    r && r.at != null ? canonicalJson(r.at) : String(r && r.feature), String(r && r.kind),
    String(Number.isFinite(Number(r && r.value)) ? Math.round(Number(r.value) * 1e6) / 1e6 : (r && r.value)),
    String((r && r.text) || ""), String((r && r.tol) || ""),
  ].join("|");
  const placeOf = (r) => `${r && r.sheet}|${(r && r.view) || ""}`;
  const pool = new Map();
  for (const r of Array.isArray(a) ? a : []) {
    const k = idOf(r);
    if (!pool.has(k)) pool.set(k, []);
    pool.get(k).push(placeOf(r));
  }
  const left = [];
  for (const r of Array.isArray(b) ? b : []) {
    const places = pool.get(idOf(r));
    if (!places || !places.length) continue;
    const i = places.indexOf(placeOf(r));
    // The same row in the same place is taken first, so a pair that only swapped order is not "moved".
    if (i >= 0) places.splice(i, 1); else left.push(r);
  }
  let moved = 0;
  for (const r of left) {
    const places = pool.get(idOf(r));
    if (places && places.length) { places.pop(); moved++; }
  }
  return moved;
}

// ---------------------------------------------------------------------------
// On and Live head (DRAWING_TEMPLATES §7): two questions one row used to answer.
//   On        which version is this drawing's file made with? The version
//             pinned on its current issue; for a draft, the base of its
//             accepted patch.
//   Live head what does the next change build on? The newest patch row of the
//             current issue that is not discarded or failed.
// ---------------------------------------------------------------------------
export const DEAD_PATCH_STATUSES = Object.freeze(["discarded", "failed"]);
const seqOf = (p) => Number(p && p.seq) || 0;
export const OPEN_PATCH_STATUSES = Object.freeze(["proposed", "candidate"]);
/** The newest patch row (by seq) that is not discarded or failed, else null. Input order is irrelevant.
 *  An OPEN row (proposed or candidate) counts only when it belongs to the
 *  current issue's chain — a step left open on an earlier issue (released past
 *  the amber warning, never Kept, never Discarded) is not what the next change
 *  builds on:
 *    accepted  the row drawings.spec_patch_id names: an open row at or below its seq is left over;
 *    since     the current issue's created_at: an open row made before it is left over.
 *  Rows of any other status are never filtered; with no options every live row counts. */
export function liveHead(patches, { accepted, since } = {}) {
  const floor = accepted ? seqOf(accepted) : null;
  const from = since ? Date.parse(since) : NaN;
  let best = null;
  for (const p of Array.isArray(patches) ? patches : []) {
    if (!p || DEAD_PATCH_STATUSES.includes(p.status)) continue;
    if (OPEN_PATCH_STATUSES.includes(p.status)) {
      if (floor != null && seqOf(p) <= floor) continue;
      const made = Date.parse(p.created_at);
      if (Number.isFinite(from) && Number.isFinite(made) && made < from) continue;
    }
    if (!best || seqOf(p) > seqOf(best)) best = p;
  }
  return best;
}
/** The row with the highest seq of ANY status, else null: seq numbering and the
 *  parent_seq guard read this (seq is unique per drawing, dead rows keep theirs). */
export function chainTail(patches) {
  let best = null;
  for (const p of Array.isArray(patches) ? patches : []) {
    if (!p) continue;
    if (!best || seqOf(p) > seqOf(best)) best = p;
  }
  return best;
}
/** On: the spec version id the drawing's file is made with, or null.
 *  `revision` { status, spec_version_id } | null (the current issue), `accepted`
 *  the patch row drawings.spec_patch_id names, `jobVersionId` the issue's render
 *  job's version, `catalogueVersionId` the current version of drawings.render_spec.
 *  A released or superseded issue is its pin: an accepted or open carry never moves it. */
export function onVersionId({ revision, jobVersionId, accepted, catalogueVersionId } = {}) {
  const rev = isObj(revision) ? revision : null;
  const draft = !rev || String(rev.status || "draft") === "draft";
  if (draft) return (accepted && accepted.spec_version_id) ?? (rev && rev.spec_version_id) ?? jobVersionId ?? catalogueVersionId ?? null;
  return rev.spec_version_id ?? jobVersionId ?? catalogueVersionId ?? null;
}
/** The version the next change builds on: the live head's base, else On. */
export function headVersionId({ head, on } = {}) {
  return (head && head.spec_version_id) ?? on ?? null;
}
/** The version a proposed or rendered step would move the drawing to, when it is not the one it is on; else null. */
export function pendingVersionId({ head, on } = {}) {
  if (!head || !["proposed", "candidate"].includes(head.status)) return null;
  const v = head.spec_version_id ?? null;
  return v && v !== (on ?? null) ? v : null;
}
/** How many drawings are On each version: { "<version>": n }.
 *  drawings [{ id, current_revision_id, spec_patch_id }], revisions { id: { status, spec_version_id } },
 *  accepted { patchId: { spec_version_id } }, versionNumbers { versionId: n }. A drawing on a version
 *  outside versionNumbers (or on none) is not counted. */
export function countOnVersions({ drawings, revisions, accepted, versionNumbers } = {}) {
  const revs = isObj(revisions) ? revisions : {};
  const acc = isObj(accepted) ? accepted : {};
  const nums = isObj(versionNumbers) ? versionNumbers : {};
  const counts = {};
  for (const d of Array.isArray(drawings) ? drawings : []) {
    if (!d) continue;
    const vid = onVersionId({
      revision: d.current_revision_id ? revs[d.current_revision_id] ?? null : null,
      accepted: d.spec_patch_id ? acc[d.spec_patch_id] ?? null : null,
    });
    if (!vid || !Object.prototype.hasOwnProperty.call(nums, vid)) continue;
    const k = String(nums[vid]);
    counts[k] = (counts[k] || 0) + 1;
  }
  return counts;
}

// ---------------------------------------------------------------------------
// touchedEntities — which dimension rows an op would change (the blast radius
// shown before the render job runs)
// ---------------------------------------------------------------------------
const THICKNESS_AXIS = "Z";
const isHoleRow = (r) => isObj(r.at) && r.at.type === "hole";
const holeAxis = (r) => String(r.at.axis || "").toUpperCase();
// ctq / ctq_across: a relation's row is a position row (the page opens the hole-position form for it).
const POS_KINDS = ["pos", "pos_x", "pos_x_far", "pos_y", "pos_y_top", "cc", "twin", "ends_in", "from", "to", "ctq", "ctq_across"];

/** Rows a kind-level tolerance governs. `general` governs the title block, not a row. */
function rowsForToleranceKind(kind, dims) {
  switch (kind) {
    case "general": return [];
    // A thickness row's feature is outline / outline:N too: it belongs to the thickness kind (step 4).
    case "outline": return dims.filter((r) => r.kind !== "thickness" && (r.feature === "outline" || /^outline:\d+$/.test(String(r.feature)) || (isObj(r.at) && r.at.type === "outline")));
    case "thickness": case "edge_round": return dims.filter((r) => r.kind === kind);
    case "hole_position": return dims.filter((r) => isHoleRow(r) && POS_KINDS.includes(r.kind));
    case "hole_depth": return dims.filter((r) => isHoleRow(r) && r.kind === "depth" && holeAxis(r) === THICKNESS_AXIS);
    case "edge_bore_depth": return dims.filter((r) => isHoleRow(r) && r.kind === "depth" && holeAxis(r) !== THICKNESS_AXIS);
    case "counterbore_depth": return dims.filter((r) => isHoleRow(r) && /cbore|counterbore/.test(String(r.kind)));
    case "pocket_depth": case "groove_width": case "groove_depth":
      return dims.filter((r) => r.kind === kind);
    default: return [];
  }
}

/** The row kinds an override kind reaches: a datum kind its POS_SWAP pair; kind
 *  pos (one hole's position tolerance, step 8) every position row of the hole. */
const OVERRIDE_ROW_KINDS = Object.freeze({ ...POS_SWAP, pos: ["pos", ...POS_SWAP.pos_x, ...POS_SWAP.pos_y, ...POS_SWAP.pos_t] });
/** The c/c rows of the pair a hole is in: a cc row carries ONE hole's address
 *  and names the other as its partner (a feature id), so the pair is found from
 *  either hole (step 8, §6 Q14). */
function ccRowsOf(at, dims) {
  const ids = new Set(dims.filter((r) => isObj(r.at) && atEquals(r.at, at)).map((r) => r.feature));
  return dims.filter((r) => r.kind === "cc" && (atEquals(r.at, at) || ids.has(r.feature) || (r.partner != null && ids.has(r.partner))));
}

function rowsForOp(op, dims) {
  switch (op.op) {
    case "override_dimension": case "remove_override": {
      if (op.kind === "cc") return ccRowsOf(op.at, dims);
      const kinds = OVERRIDE_ROW_KINDS[op.kind] || [op.kind];
      return dims.filter((r) => kinds.includes(r.kind) && atEquals(r.at, op.at));
    }
    case "set_sheet_plan":
      return []; // the bands move between sheets; no printed dimension changes
    case "set_tolerance": case "remove_tolerance":
      return rowsForToleranceKind(op.kind, dims);
    case "set_hole_rule": case "remove_hole_rule": {
      const kinds = op.op === "remove_hole_rule" ? ["dia", "depth"]
        : [...(op.name !== undefined || op.dia_tol !== undefined ? ["dia"] : []), ...(op.depth_tol !== undefined ? ["depth"] : [])];
      return dims.filter((r) => isHoleRow(r) && kinds.includes(r.kind) && near(r.at.D, op.D) && holeAxis(r) === String(op.axis).toUpperCase()
        && (!op.only_at || op.only_at.some((p) => near(p[0], r.at.pos[0]) && near(p[1], r.at.pos[1]))));
    }
    case "set_datum":
      return dims.filter((r) => isHoleRow(r) && (op.axis === "x" ? ["pos_x", "pos_x_far", "pos"] : ["pos_y", "pos_y_top", "pos"]).includes(r.kind));
    case "set_inside_face":
      return dims.filter((r) => isHoleRow(r) && r.kind === "depth");
    case "set_from_top_rule":
      return dims.filter((r) => isHoleRow(r) && ["pos_y", "pos_y_top"].includes(r.kind));
    case "set_view": case "remove_view":
      return dims.filter((r) => r.view === op.id || String(r.view || "").endsWith(" " + op.id));
    case "set_sheet": case "remove_sheet":
      return dims.filter((r) => Number(r.sheet) === op.sheet);
    default:
      return []; // name_edge, set_edge_band, pairs, ctq, add_view, add_sheet print nothing that exists yet
  }
}

/** touchedEntities(ops, dims) → [{ feature, kind, at, sheet }], deduped, in dimension-list order. */
export function touchedEntities(ops, dims) {
  const rows = Array.isArray(dims) ? dims : [];
  const { ok } = validateOps(Array.isArray(ops) ? ops : []);
  const seen = new Set(), out = [];
  for (const op of ok) {
    for (const r of rowsForOp(op, rows)) {
      const k = `${r.sheet}|${r.feature}|${r.kind}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ feature: r.feature, kind: r.kind, at: r.at === undefined ? null : r.at, sheet: r.sheet });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// A template body in words (docs/DRAWING_TEMPLATES.md §4.5, §6). The Base page
// and History never show YAML or a key name: each body is read into phrases
// { subject, value }, printed "subject value", and two bodies are compared by
// those phrases, not by keys.
// ---------------------------------------------------------------------------
export const TOLERANCE_WORDS = Object.freeze({
  outline: "Outline", hole_position: "Hole positions", hole_depth: "Depth of holes in the face",
  edge_bore_depth: "Depth of holes in an edge", pocket_depth: "Pocket depth",
  groove_width: "Groove width", groove_depth: "Groove depth", counterbore_depth: "Counterbore depth",
  thickness: "Board thickness", edge_round: "Edge round", ctq_position: "CTQ positions",
});
export const FACE_ORDER_WORDS = Object.freeze({ bottom_up: "bottom band first", top_down: "top band first" });
/** Keys a body carries that are per-render facts or later-phase content; they
 *  are neither described nor counted as "other settings". */
const TEMPLATE_META_KEYS = Object.freeze(["date", "issue", "group", "title", "set_name", "template", "parts", "change", "ctq", "pairs", "features"]);
/** Keys the phrases describe (plan only through face_order; style per key). */
const DESCRIBED_KEYS = Object.freeze(["owner", "designed_by", "tolerances", "plan", "style"]);

// ---------------------------------------------------------------------------
// House style on the Base (HOUSE_STYLE contract §1, docs/DRAWING_TEMPLATES.md
// "House style"): arrow size, text size and three line weights, in pt, the
// engine's own units. Absent = every default = today's drawings, exactly. Only
// the Base body carries it (set_house_style in a Base sandbox); a part type and
// a drawing's patch never do. The words below are shared with the engine
// (tests/fixtures/house-style-contract.json) and must not drift.
// ---------------------------------------------------------------------------
export const HOUSE_STYLE_KEYS = Object.freeze(["arrow", "line_hidden", "line_thin", "line_visible", "text"]);
export const HOUSE_STYLE_DEFAULTS = Object.freeze({ arrow: 5, text: 6.2, line_visible: 0.55, line_thin: 0.25, line_hidden: 0.25 });
export const HOUSE_STYLE_BOUNDS = Object.freeze({
  arrow: Object.freeze({ min: 3, max: 10, decimals: 1, unit: "pt" }),
  text: Object.freeze({ min: 5.0, max: 8.0, decimals: 1, unit: "pt" }),
  line_visible: Object.freeze({ min: 0.35, max: 1.0, decimals: 2, unit: "pt" }),
  line_thin: Object.freeze({ min: 0.13, max: 0.5, decimals: 2, unit: "pt" }),
  line_hidden: Object.freeze({ min: 0.13, max: 0.5, decimals: 2, unit: "pt" }),
});
export const HOUSE_STYLE_WORDS = Object.freeze({ arrow: "Arrow", text: "Text", line_visible: "Visible", line_thin: "Thin", line_hidden: "Hidden" });

// The 3D cover (COVER3D contract C1-C3, docs/DRAWING_TEMPLATES.md "House style"): one closed-choice key,
// style.cover_3d, "off" | "inside" | "outside". "off" (the default, and absent) draws today's set byte for byte;
// "inside" puts an unnumbered page in front with a 3D view of the inside face (the face that carries the
// machining), "outside" of the other face. Only the Base sets it, as every House style key; a part type and a
// drawing's patch never do. Kept apart from the five numbers: HOUSE_STYLE_KEYS, DEFAULTS, BOUNDS and
// effectiveHouseStyle stay numeric. Canonical storage omits "off", so a Base without the cover keeps its sha.
export const HOUSE_COVER_KEY = "cover_3d";
export const HOUSE_COVER_CHOICES = Object.freeze(["off", "inside", "outside"]);
export const HOUSE_COVER_DEFAULT = "off";
/** The Base sandbox's select options and the CHANGE lines. */
export const HOUSE_COVER_WORDS = Object.freeze({ off: "Off", inside: "Inside face", outside: "Outside face" });
// Its two errors, the engine's words verbatim (house_style.py E_COVER_TEXT, E_COVER_CHOICE): not text, then not a choice.
const HOUSE_COVER_TEXT_ERROR = "style: cover_3d must be text";
const HOUSE_COVER_ERROR = 'style: cover_3d must be "off", "inside" or "outside"';

/** effectiveHouseCover(styleObj) → "off" | "inside" | "outside" (anything else reads as "off"). */
export function effectiveHouseCover(styleObj) {
  const v = isObj(styleObj) ? styleObj[HOUSE_COVER_KEY] : undefined;
  return HOUSE_COVER_CHOICES.includes(v) ? v : HOUSE_COVER_DEFAULT;
}

// The 3D cover's face per part type (FACE contract F1-F5, docs/DRAWING_TEMPLATES.md "3D cover"): ONE key in a
// PART TYPE's body, cover_3d_face, "inside" | "outside". Absent = the type follows the Base. It is not in
// `style` (style stays the Base's alone) and it only chooses the face: the Base alone decides whether a cover
// is drawn at all, so a type under a Base with the cover off draws no cover whatever it says. Canonical
// storage omits the key when unset, so every type version saved before it keeps its sha. The Base body and a
// drawing's patch refuse it by name. The four refusals are the engine's words verbatim (drawset.py Set.__init__).
export const TYPE_COVER_FACE_KEY = "cover_3d_face";
export const TYPE_COVER_FACE_CHOICES = Object.freeze(["inside", "outside"]);
export const TYPE_COVER_FACE_IN_BASE_ERROR = "cover_3d_face: lives in a part type, not the Base";
export const TYPE_COVER_FACE_IN_PATCH_ERROR = "cover_3d_face: lives in a part type, not a drawing's patch";
export const TYPE_COVER_FACE_TEXT_ERROR = "cover_3d_face must be text";
export const TYPE_COVER_FACE_ERROR = 'cover_3d_face must be "inside" or "outside"';
/** The type sandbox's operation: { op: "set_cover_face", face: "inside" | "outside" | null }; null = as the Base. */
export const TYPE_COVER_FACE_OP = "set_cover_face";

/** A drawing's patch never takes the face (F3): the type's operation, or the key on an op the vocabulary does not
 *  know, is refused by name rather than as an unknown op. Read by validateOp (kept there on one line: the line
 *  anchors of docs/DRAWING_CONTROLS.md into this file stay where they are). */
function coverFaceInPatchWhy(raw) {
  return isObj(raw) && (raw.op === TYPE_COVER_FACE_OP || TYPE_COVER_FACE_KEY in raw) ? TYPE_COVER_FACE_IN_PATCH_ERROR : null;
}

/** typeCoverFaceError(v) → null | the engine's words: not text first, then not a choice. */
export function typeCoverFaceError(v) {
  if (typeof v !== "string") return TYPE_COVER_FACE_TEXT_ERROR;
  return TYPE_COVER_FACE_CHOICES.includes(v) ? null : TYPE_COVER_FACE_ERROR;
}

/** typeCoverFace(typeBody) → "inside" | "outside" | null (unset, or anything the engine would refuse). */
export function typeCoverFace(typeBody) {
  const v = isObj(typeBody) ? typeBody[TYPE_COVER_FACE_KEY] : undefined;
  return TYPE_COVER_FACE_CHOICES.includes(v) ? v : null;
}

/** effectiveCover(styleObj, typeBody) → "off" | "inside" | "outside": the cover a drawing gets (F1). The Base
 *  alone decides on or off; when it is on, the type's face stands in for the Base's. */
export function effectiveCover(styleObj, typeBody) {
  const base = effectiveHouseCover(styleObj);
  if (base === HOUSE_COVER_DEFAULT) return HOUSE_COVER_DEFAULT;
  return typeCoverFace(typeBody) || base;
}

// A part type's recipe (docs/DRAWING_TEMPLATES.md "Recipe"): ONE key in a PART TYPE's body, recipe, the name of
// a family recipe the engine holds (recipes/<name>.py). Present, the engine draws the part with that recipe
// instead of the type's rules; absent, nothing changes and every type version saved before it keeps its sha.
// The Base body and a drawing's patch refuse it by name. The first three refusals are the engine's words
// verbatim (drawset.py); the fourth is the portal's own list, since the engine only names what it holds.
// A new family = its name here and its words below, after the engine has the recipe.
export const TYPE_RECIPE_KEY = "recipe";
export const TYPE_RECIPE_CHOICES = Object.freeze(["plinth", "back_panel_removable", "back_panel_fixed", "loose_shelf_top_panel", "fixed_led_shelf", "bottom_panel", "drawer_front", "universal_plinth", "edge_drilled_shelf", "door", "side_panel", "side_panel_shared", "drawer_installation_panel"]);
export const TYPE_RECIPE_WORDS = Object.freeze({ plinth: "Plinth", back_panel_removable: "Removable back panel", back_panel_fixed: "Fixed back panel", loose_shelf_top_panel: "Loose shelf / top panel", fixed_led_shelf: "Fixed / LED shelf", bottom_panel: "Bottom panel", drawer_front: "Drawer front", universal_plinth: "Universal plinth", edge_drilled_shelf: "Edge-drilled shelf", door: "Door", side_panel: "Side panel", side_panel_shared: "Shared side panel", drawer_installation_panel: "Drawer installation panel" });
export const TYPE_RECIPE_NONE = "None";
export const TYPE_RECIPE_IN_BASE_ERROR = "recipe: lives in a part type, not the Base";
export const TYPE_RECIPE_IN_PATCH_ERROR = "recipe: lives in a part type, not a drawing's patch";
export const TYPE_RECIPE_TEXT_ERROR = "recipe must be text";
export const typeRecipeUnknownError = (v) => `recipe: no recipe named ${JSON.stringify(v)} (the portal has: ${TYPE_RECIPE_CHOICES.join(", ")})`;
/** The type sandbox's operation: { op: "set_recipe", recipe: "<name>" | null }; null = no recipe (the type's rules draw). */
export const TYPE_RECIPE_OP = "set_recipe";

/** A drawing's patch never takes a recipe: the type's operation, or the key on an op the vocabulary does not know,
 *  is refused by name rather than as an unknown op. Read by validateOp, beside coverFaceInPatchWhy. */
function recipeInPatchWhy(raw) {
  return isObj(raw) && (raw.op === TYPE_RECIPE_OP || TYPE_RECIPE_KEY in raw) ? TYPE_RECIPE_IN_PATCH_ERROR : null;
}

/** typeRecipeError(v) → null | why not: not text first (the engine's words), then not a recipe the portal has. */
export function typeRecipeError(v) {
  if (typeof v !== "string") return TYPE_RECIPE_TEXT_ERROR;
  return TYPE_RECIPE_CHOICES.includes(v) ? null : typeRecipeUnknownError(v);
}

/** typeRecipe(typeBody) → "<name>" | null (unset, or anything the portal would refuse). */
export function typeRecipe(typeBody) {
  const v = isObj(typeBody) ? typeBody[TYPE_RECIPE_KEY] : undefined;
  return TYPE_RECIPE_CHOICES.includes(v) ? v : null;
}

/** typeRecipeWords(name) → "Plinth" | … | "None". */
export const typeRecipeWords = (name) => TYPE_RECIPE_WORDS[name] || TYPE_RECIPE_NONE;

// The House style words (WORDS + LEGEND contract §1): a closed list of four printed
// words the Base may rename, and nothing more. They live in style.words, apart from
// the five numbers: HOUSE_STYLE_KEYS, DEFAULTS and BOUNDS stay numeric, and so does
// effectiveHouseStyle. A word never grows (at most its default's length), holds no
// digit or tolerance character, is no word the drawings already print, and two ids
// never print the same text. The engine draws a legend ("d = depth") on every sheet
// that prints a renamed word. Shared with the engine through the same fixture.
// Step 3 (DRAWING_CONTROLS §5, 2026-11-30): through, c/c and the count prefix join them. through and cc follow the
// same rules (cc is reachable as "c/c" only as its default: "/" is no word character); count is a closed choice,
// "x" or "×" (U+00D7), takes no part in E11 and prints no legend line. English only (Q2 "No Polish.").
export const HOUSE_WORD_KEYS = Object.freeze(["depth", "groove", "interrupted", "see_sheet", "through", "cc", "count"]);
export const HOUSE_WORD_DEFAULTS = Object.freeze({ depth: "depth", groove: "groove", interrupted: "interrupted", see_sheet: "see sheet", through: "through", cc: "c/c", count: "x" });
/** The ids that are words (E11 and the legend): every id but the count sign. */
export const HOUSE_WORD_LEGEND_KEYS = Object.freeze(HOUSE_WORD_KEYS.filter((k) => k !== "count"));
/** The count prefix's two signs: "4x Ø8" or "4× Ø8". */
export const HOUSE_COUNT_SIGNS = Object.freeze(["x", "\u00D7"]);
export const HOUSE_WORD_RESERVED = Object.freeze(["and", "at", "both", "bottom", "centre", "channel", "cl", "ctq", "datums", "depth", "detail", "drilling", "edge", "ends", "face", "faces", "from", "front", "full", "groove", "hinge", "in", "inside", "interrupted", "into", "left", "length", "open", "out", "outside", "pocket", "r", "rear", "right", "routing", "runs", "section", "see", "see sheet", "sheet", "slot", "the", "through", "to", "top", "view", "wide", "x", "y"]);
// A letter is a Unicode letter below U+0530 (Latin, IPA, Greek, Cyrillic): above it, which code points
// are letters depends on the Unicode version (this JS 17, the engine's Python 15.1), and the drawing
// font has none of them. "\u21A7" is out: the drawing font (Inter) has no glyph for it (engine words_glyph).
const HOUSE_WORD_CHARS = /^(?:(?=[\u0000-\u052F])\p{L}|\.| (?! ))+$/u;
/** A word as compared for E10 and E11: lower case, one trailing "." removed. */
const normalWord = (v) => { const l = v.toLowerCase(); return l.endsWith(".") ? l.slice(0, -1) : l; };

/** The first error of one word value (§1.4 checks 1-8), or null. Its own default is the default. */
function houseWordError(k, v) {
  const d = HOUSE_WORD_DEFAULTS[k];
  if (v === d) return null;
  if (typeof v !== "string") return `style: words.${k} must be text`;
  if (k === "count") return HOUSE_COUNT_SIGNS.includes(v) ? null : 'style: words.count must be "x" or "\u00D7"';
  if (v === "") return `style: words.${k} is empty`;
  if (v.startsWith(" ") || v.endsWith(" ")) return `style: words.${k} starts or ends with a space`;
  const n = [...d].length;
  if ([...v].length > n) return `style: words.${k} is longer than ${d} (at most ${n} characters)`;
  if (!HOUSE_WORD_CHARS.test(v)) return `style: words.${k} may hold only Latin, Greek or Cyrillic letters, single spaces and "."`;
  if (/[\u00D8\u00F8]/.test(v)) return `style: words.${k} must not hold \u00D8`;
  if (/^[A-Z]$/.test(v)) return `style: words.${k} "${v}" reads as a view or datum letter`;
  const norm = normalWord(v);
  if (norm !== d && HOUSE_WORD_RESERVED.includes(norm)) return `style: words.${k} "${v}" is a word the drawings already print`;
  return null;
}

/** Digits after the point of a number as JS writes it ("8.25" → 2, "1e-7" → 7). */
function decimalsOf(v) {
  const s = String(v);
  const m = s.match(/^-?(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i);
  if (!m) return Infinity;
  const frac = m[2] ? m[2].length : 0;
  const exp = m[3] ? Number(m[3]) : 0;
  return Math.max(0, frac - exp);
}

/** validateHouseStyle(obj, opts) → { ok: true, error: null } | { ok: false, error: <§1.4 words> }.
 *  null / undefined = absent = ok. Order: object → each key sorted (unknown → number →
 *  decimals → bounds) → relations on the effective values. The first error wins.
 *  opts.sameLater: skip E11 (two ids print the same word) — only for a word operation that
 *  another word operation directly follows in the same list (applyBaseOps), whose last one checks it. */
export function validateHouseStyle(obj, opts = {}) {
  if (obj === null || obj === undefined) return { ok: true, error: null };
  if (!isObj(obj)) return { ok: false, error: "style: not an object" };
  for (const k of Object.keys(obj).sort()) {
    if (k === "words") {
      // Sorts after every numeric key, so each numeric error comes first.
      const w = obj.words;
      if (!isObj(w)) return { ok: false, error: "style: words must be an object" };
      const ids = Object.keys(w).sort();
      for (const id of ids) if (!HOUSE_WORD_KEYS.includes(id)) return { ok: false, error: `style: unknown word ${id}` };
      for (const id of ids) { const err = houseWordError(id, w[id]); if (err) return { ok: false, error: err }; }
      continue;
    }
    if (k === HOUSE_COVER_KEY) {
      // A closed choice, like the count sign: no number, no bounds (sorts between arrow and line_hidden).
      if (typeof obj[k] !== "string") return { ok: false, error: HOUSE_COVER_TEXT_ERROR };
      if (!HOUSE_COVER_CHOICES.includes(obj[k])) return { ok: false, error: HOUSE_COVER_ERROR };
      continue;
    }
    if (!HOUSE_STYLE_KEYS.includes(k)) return { ok: false, error: `style: unknown key ${k}` };
    const v = obj[k];
    if (!isNum(v)) return { ok: false, error: `style: ${k} must be a number` };
    const b = HOUSE_STYLE_BOUNDS[k];
    if (decimalsOf(v) > b.decimals) return { ok: false, error: `style: ${k} takes at most ${b.decimals} decimals` };
    if (v < b.min || v > b.max) return { ok: false, error: `style: ${k} ${String(v)} is outside ${String(b.min)}\u2013${String(b.max)} pt` };
  }
  const e = effectiveHouseStyle(obj);
  if (e.line_thin > e.line_visible) return { ok: false, error: "style: line_thin must not be heavier than line_visible" };
  if (e.line_hidden > e.line_visible) return { ok: false, error: "style: line_hidden must not be heavier than line_visible" };
  // No two ids print the same text (E11), pairs in id order; <v> is the first id's value as written.
  if (isObj(opts) && opts.sameLater) return { ok: true, error: null };
  const w = effectiveHouseWords(obj);
  for (let i = 0; i < HOUSE_WORD_LEGEND_KEYS.length; i++) {
    for (let j = i + 1; j < HOUSE_WORD_LEGEND_KEYS.length; j++) {
      const a = HOUSE_WORD_LEGEND_KEYS[i], b = HOUSE_WORD_LEGEND_KEYS[j];
      if (normalWord(w[a]) === normalWord(w[b])) return { ok: false, error: `style: words.${a} and words.${b} both print "${w[a]}"` };
    }
  }
  return { ok: true, error: null };
}

/** effectiveHouseWords(styleObj) → all seven word ids, the defaults filled in (a value that is not text reads as its default). */
export function effectiveHouseWords(styleObj) {
  const src = isObj(styleObj) && isObj(styleObj.words) ? styleObj.words : {};
  const out = {};
  for (const k of HOUSE_WORD_KEYS) out[k] = typeof src[k] === "string" ? src[k] : HOUSE_WORD_DEFAULTS[k];
  return out;
}

/** houseWordLegend(styleObj) → one line per renamed id, in id order: ["d = depth", "s. = see sheet"]; [] when none.
 *  The count sign prints no legend line. */
export function houseWordLegend(styleObj) {
  const w = effectiveHouseWords(styleObj);
  return HOUSE_WORD_LEGEND_KEYS.filter((k) => w[k] !== HOUSE_WORD_DEFAULTS[k]).map((k) => `${w[k]} = ${HOUSE_WORD_DEFAULTS[k]}`);
}

/** effectiveHouseStyle(obj) → all five keys, the defaults filled in (a key that is not a number reads as its default). */
export function effectiveHouseStyle(obj) {
  const src = isObj(obj) ? obj : {};
  const out = {};
  for (const k of Object.keys(HOUSE_STYLE_DEFAULTS)) out[k] = isNum(src[k]) ? src[k] : HOUSE_STYLE_DEFAULTS[k];
  return out;
}

/** canonicalHouseStyle(obj) → the keys whose value differs from the default, sorted (cover_3d among
 *  them, only when not "off"), then words (the renamed ids, sorted) when any; null when none is left. */
export function canonicalHouseStyle(obj) {
  const e = { ...effectiveHouseStyle(obj), [HOUSE_COVER_KEY]: effectiveHouseCover(obj) };
  const dflt = { ...HOUSE_STYLE_DEFAULTS, [HOUSE_COVER_KEY]: HOUSE_COVER_DEFAULT };
  const out = {};
  for (const k of [...HOUSE_STYLE_KEYS, HOUSE_COVER_KEY].sort()) if (e[k] !== dflt[k]) out[k] = e[k];
  const w = effectiveHouseWords(obj);
  const words = {};
  for (const k of HOUSE_WORD_KEYS) if (w[k] !== HOUSE_WORD_DEFAULTS[k]) words[k] = w[k];
  if (Object.keys(words).length) out.words = words;
  return Object.keys(out).length ? out : null;
}

/** "House style · arrow 5 · text 6.2 pt · lines 0.55 / 0.25 / 0.25 pt" (effective values),
 *  then " · words d = depth, s. = see sheet" only when a word is renamed, " · count ×" when the count is ×,
 *  and " · 3D cover inside face" (or outside face) only when the cover is on. */
export function houseStyleWords(obj) {
  const e = effectiveHouseStyle(obj);
  const legend = houseWordLegend(obj);
  const count = effectiveHouseWords(obj).count;
  const cover = effectiveHouseCover(obj);
  return `House style · arrow ${String(e.arrow)} · text ${String(e.text)} pt · lines ${String(e.line_visible)} / ${String(e.line_thin)} / ${String(e.line_hidden)} pt`
    + (legend.length ? ` · words ${legend.join(", ")}` : "")
    + (count !== HOUSE_WORD_DEFAULTS.count ? ` · count ${count}` : "")
    + (cover !== HOUSE_COVER_DEFAULT ? ` · 3D cover ${HOUSE_COVER_WORDS[cover].toLowerCase()}` : "");
}

/** The Base page's House style line for a body (its Lines tab, after Sheets). Kept apart from
 *  describeTemplateBody so that function's five lines stay as pinned. */
export function describeHouseStyle(body) {
  return houseStyleWords(isObj(body) ? body.style : null);
}

/** One line per key whose effective value differs: "House style: Arrow 5 → 8", then one per
 *  renamed word: "House style: depth → d". Absent ↔ all-defaults: none. */
export function diffHouseStyle(fromStyle, toStyle) {
  const a = effectiveHouseStyle(fromStyle), b = effectiveHouseStyle(toStyle);
  const lines = [];
  for (const k of Object.keys(HOUSE_STYLE_DEFAULTS)) if (a[k] !== b[k]) lines.push(`House style: ${HOUSE_STYLE_WORDS[k]} ${String(a[k])} \u2192 ${String(b[k])}`);
  // The 3D cover, after the numbers: "House style: 3D cover Off → Inside face".
  const ca = effectiveHouseCover(fromStyle), cb = effectiveHouseCover(toStyle);
  if (ca !== cb) lines.push(`House style: 3D cover ${HOUSE_COVER_WORDS[ca]} \u2192 ${HOUSE_COVER_WORDS[cb]}`);
  // Then one line per word id whose effective word changed: "House style: depth → d".
  const wa = effectiveHouseWords(fromStyle), wb = effectiveHouseWords(toStyle);
  for (const k of HOUSE_WORD_KEYS) if (wa[k] !== wb[k]) lines.push(`House style: ${wa[k]} \u2192 ${wb[k]}`);
  return lines;
}

/** The keys of a rule body (a type's, and the Base's own rules): worded per rule by
 *  diffRuleBodies in template-rules-core.mjs, so diffTemplateBodies skips them. */
const RULE_BODY_KEYS = Object.freeze(["rules", "edges", "edge_band", "off", "cover_3d_face", "recipe"]);

/** "+a -b" → "+a / −b" (U+2212 minus); anything else as written. */
function tolWords(raw) {
  const s = String(raw).trim();
  const m = s.match(/^\+(\S+)\s+-(\S+)$/);
  return m ? `+${m[1]} / −${m[2]}` : s;
}
const filled = (v) => v !== null && v !== undefined && String(v).trim() !== "";

/** The phrases of a body, grouped: { title_block, tolerances, sheets, edges }. */
function templatePhrases(body) {
  const b = isObj(body) ? body : {};
  const tol = isObj(b.tolerances) ? b.tolerances : {};
  const plan = isObj(b.plan) ? b.plan : {};
  const title_block = [];
  if (filled(b.owner)) title_block.push({ subject: "Owner", value: String(b.owner).trim() });
  if (filled(b.designed_by)) title_block.push({ subject: "Designed by", value: String(b.designed_by).trim() });
  if (filled(tol.general)) title_block.push({ subject: "General tolerance", value: String(tol.general).trim() });
  const tolerances = [];
  for (const kind of TOLERANCE_KINDS) {
    if (kind === "general" || !filled(tol[kind])) continue;
    tolerances.push({ subject: TOLERANCE_WORDS[kind], value: tolWords(tol[kind]) });
  }
  const sheets = [];
  if (FACE_ORDER_WORDS[plan.face_order]) sheets.push({ subject: "Face sheets", value: FACE_ORDER_WORDS[plan.face_order] });
  sheets.push({ subject: "Views and scales per part", value: "" });
  // Phase 1: the edges are today's derivation for every body (§3.1 defaults).
  const edges = [{ subject: "Front edge", value: "as modelled" }, { subject: "Inside face", value: "most blind holes" }];
  // Always present: the effective house style (absent = today's defaults).
  const house_style = [{ subject: "House style", value: houseStyleWords(b.style).slice("House style · ".length) }];
  return { title_block, tolerances, sheets, edges, house_style };
}
const phraseText = (p) => (p.value ? `${p.subject} ${p.value}` : p.subject);
const joinPhrases = (list) => list.map(phraseText).join(" · ");

/** describeTemplateBody(body) → { title_block, tolerances, sheets, edges, rules }:
 *  four lines of words joined by " · ", and the rules (none in phase 1). */
export function describeTemplateBody(body) {
  const g = templatePhrases(body);
  return {
    title_block: joinPhrases(g.title_block),
    tolerances: joinPhrases(g.tolerances),
    sheets: joinPhrases(g.sheets),
    edges: joinPhrases(g.edges),
    rules: [],
  };
}

/** diffTemplateBodies(from, to) → string[]: "+ phrase", "− phrase",
 *  "subject a → b", then "<n> other settings changed" for top-level keys
 *  outside the described set (datums count here); ["No differences."] when
 *  nothing differs. */
export function diffTemplateBodies(fromBody, toBody) {
  const flat = (body) => { const g = templatePhrases(body); return [...g.title_block, ...g.tolerances, ...g.sheets, ...g.edges]; };
  const from = flat(fromBody), to = flat(toBody);
  const fromBy = new Map(from.map((p) => [p.subject, p]));
  const toBy = new Map(to.map((p) => [p.subject, p]));
  const lines = [];
  for (const p of to) {
    const was = fromBy.get(p.subject);
    if (!was) lines.push(`+ ${phraseText(p)}`);
    else if (was.value !== p.value) lines.push(`${p.subject} ${was.value} → ${p.value}`);
  }
  for (const p of from) if (!toBy.has(p.subject)) lines.push(`− ${phraseText(p)}`);
  const a = isObj(fromBody) ? fromBody : {}, b = isObj(toBody) ? toBody : {};
  // The house style per key, on effective values: absent and all-defaults read the same.
  lines.push(...diffHouseStyle(a.style, b.style));
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  let other = 0;
  for (const k of keys) {
    if (TEMPLATE_META_KEYS.includes(k)) continue;
    if (k === "plan") {
      // face_order is described; any other plan setting counts once.
      const rest = (v) => { const o = isObj(v) ? { ...v } : {}; delete o.face_order; return canonicalJson(o); };
      if (rest(a.plan) !== rest(b.plan)) other++;
      continue;
    }
    if (k === "tolerances") {
      // The kinds in TOLERANCE_KINDS are described; each other kind that differs counts.
      const ta = isObj(a.tolerances) ? a.tolerances : {}, tb = isObj(b.tolerances) ? b.tolerances : {};
      for (const kind of new Set([...Object.keys(ta), ...Object.keys(tb)])) {
        if (TOLERANCE_KINDS.includes(kind)) continue;
        if (canonicalJson(ta[kind] === undefined ? null : ta[kind]) !== canonicalJson(tb[kind] === undefined ? null : tb[kind])) other++;
      }
      continue;
    }
    if (DESCRIBED_KEYS.includes(k)) continue;
    // A rule body's own keys are worded by diffRuleBodies (template-rules-core.mjs), never counted here.
    if (RULE_BODY_KEYS.includes(k)) continue;
    if (canonicalJson(a[k] === undefined ? null : a[k]) !== canonicalJson(b[k] === undefined ? null : b[k])) other++;
  }
  if (other) lines.push(`${other} other settings changed`);
  return lines.length ? lines : ["No differences."];
}

// ---------------------------------------------------------------------------
// Drawing Templates phase 8 (docs/DRAWING_TEMPLATES.md §7): what a drawing
// says of its own, the rule behind a dimension row, the Drawings tab's chips.
// ---------------------------------------------------------------------------
/** Own settings (§7, decision D11): the leaves of a drawing's accepted patch.
 *  Every key but `v` and `base`: an array counts its length, a plain object its
 *  key count, any other non-null value 1. No patch → 0. */
export function ownSettingsCount(patch) {
  if (!isObj(patch)) return 0;
  let n = 0;
  for (const [k, v] of Object.entries(patch)) {
    if (k === "v" || k === "base" || v === null || v === undefined) continue;
    if (Array.isArray(v)) n += v.length;
    else if (isObj(v)) n += Object.keys(v).length;
    else n += 1;
  }
  return n;
}

const RULE_LEVEL_WORDS = Object.freeze({ type: "type", base: "Base", drawing: "drawing" });
/** The rule behind one dimension row of a composed render, in words:
 *  "from the bottom edge · Pin pairs, front · type". `row` a sidecar row
 *  ({ kind, level, rule }); `ruleNames` rule id → name (the job's result.rules).
 *  A row without `level` (a render before rules, a multi-part set) → null. */
export function ruleBehindRow(row, ruleNames) {
  if (!isObj(row) || row.level === undefined || row.level === null || row.level === "") return null;
  const level = String(row.level);
  const names = isObj(ruleNames) ? ruleNames : {};
  let rule;
  if (row.rule === null || row.rule === undefined || row.rule === "") rule = level === "drawing" ? "this drawing" : "Base default";
  else rule = String(names[row.rule] ?? row.rule);
  return [describeRowKind(row.kind, { composed: true }), rule, RULE_LEVEL_WORDS[level] ?? level].join(" · ");
}

/** The Drawings tab's chips over its rows (§7): { all, drafts_behind,
 *  released_behind, not_previewed, rebase_drafts }. `rows` [{ state, status,
 *  effect, can_rebase }] as getDrawingTemplate answers them. */
export function drawingStateChips(rows) {
  const list = (Array.isArray(rows) ? rows : []).filter(isObj);
  const draft = (r) => String(r.status || "draft") === "draft";
  const DRAFT_BEHIND = ["draft_behind", "draft_available_type", "base_behind"];
  const RELEASED_BEHIND = ["released_changes", "released_same"];
  return {
    all: list.length,
    drafts_behind: list.filter((r) => draft(r) && (DRAFT_BEHIND.includes(r.state) || r.state === "type_changed")).length,
    released_behind: list.filter((r) => !draft(r) && (RELEASED_BEHIND.includes(r.state) || r.state === "type_changed")).length,
    not_previewed: list.filter((r) => r.effect === "not_previewed").length,
    rebase_drafts: list.filter((r) => draft(r) && r.can_rebase === true).length,
  };
}

// ---------------------------------------------------------------------------
// Overlaps at Release (DRAWING_CONTROLS §5 step 7). The engine reports every
// pair of recorded texts whose ink boxes overlap by 0.3 mm on both axes as
// `text_overlaps` [{ sheet, a, b }] (b was drawn over a) and the count of all
// pairs as `text_overlaps_n`. A Draft shows them; Release refuses them. The
// words live here so the rail, the release modal and the server say the same.
// ---------------------------------------------------------------------------
export const OVERLAP_MAX_LINES = 40;
export const OVERLAP_MAX_TEXT = 300;

export const OVERLAP_WORDS = Object.freeze({
  line: (o) => `sheet ${o.sheet}: '${o.b}' prints over '${o.a}'`,
  more: (n) => `+${n} more`,
  unchecked: (L) => `Issue ${L} was drawn before overlap checks; render it again before release`,
  unreadable: (L) => `Issue ${L}'s render cannot be read; render it again before release`,
  gone: (L) => `Issue ${L}'s render record is gone; render it again before release`,
});

/** The distinct overlap entries of an engine list, in order: plain objects
 *  with a finite sheet, deduped on the exact (sheet, a, b), a and b cut to
 *  OVERLAP_MAX_TEXT. Not cut in number (the callers bound it). */
export function overlapEntries(list) {
  const out = [];
  const seen = new Set();
  for (const o of Array.isArray(list) ? list : []) {
    if (!isObj(o) || o.sheet === null || o.sheet === "" || typeof o.sheet === "boolean") continue;
    const sheet = Number(o.sheet);
    if (!Number.isFinite(sheet)) continue;
    const a = String(o.a ?? ""), b = String(o.b ?? "");
    const key = JSON.stringify([sheet, a, b]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ sheet, a: a.slice(0, OVERLAP_MAX_TEXT), b: b.slice(0, OVERLAP_MAX_TEXT) });
  }
  return out;
}

/** A render result's overlaps in words → { checked, lines, more }. checked:
 *  the render carries a list at all (absent = not checked, never "none").
 *  lines: at most OVERLAP_MAX_LINES. more: the distinct entries not kept plus
 *  the pairs the engine counted beyond the list it sent.
 *  The list is text_overlaps (step 7, every render). A render drawn before
 *  step 7 has none; when it ran the layout guard (composed, or a non-default
 *  House style) its layout.overlaps is read instead (owner decision
 *  2026-11-30): the same pairs from the same recorded texts, measured on the
 *  padded boxes, so it can only name more pairs than the ink test, never fewer.
 *  A count there is clearance only when it is 0; a count above 0 names no
 *  texts and stays unchecked. */
export function textOverlapLines(result) {
  if (!isObj(result)) return { checked: false, lines: [], more: 0 };
  let raw = result.text_overlaps;
  let nRaw = result.text_overlaps_n;
  if (!Array.isArray(raw) && raw === undefined && isObj(result.layout)) {
    const lo = result.layout.overlaps;
    if (Array.isArray(lo)) { raw = lo; nRaw = undefined; }
    else if (lo === 0) { raw = []; nRaw = 0; }
  }
  if (!Array.isArray(raw)) return { checked: false, lines: [], more: 0 };
  const entries = overlapEntries(raw);
  const kept = entries.slice(0, OVERLAP_MAX_LINES);
  const n = typeof nRaw === "number" && Number.isInteger(nRaw) && nRaw >= 0 ? nRaw : raw.length;
  return { checked: true, lines: kept.map(OVERLAP_WORDS.line), more: (entries.length - kept.length) + Math.max(0, n - raw.length) };
}

/** The Release refusal for overlaps: the first three lines joined with "; ",
 *  then " (+R more)" for every overlap not named. null when there is none. */
export function overlapRefusal({ lines, more } = {}) {
  const list = Array.isArray(lines) ? lines : [];
  if (!list.length) return null;
  const rest = Math.max(0, list.length - 3) + Math.max(0, Number(more) || 0);
  return list.slice(0, 3).join("; ") + (rest > 0 ? ` (${OVERLAP_WORDS.more(rest)})` : "");
}
