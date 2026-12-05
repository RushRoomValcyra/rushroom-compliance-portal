// Drawing Templates phase 2 — the rule vocabulary of a part type
// (docs/DRAWING_TEMPLATES.md §3, §4.4, §10.2). One file for portal-api, the
// tests and the browser (index.html imports it as window.PortalRulesCore).
//
// A rule = a selector (terms that must all hold, no "or") + a measure + "at
// least". The engine (fusion_scripts/catch.py) evaluates selectors; this file
// only checks shapes, words and operations. Edge words are the part's own
// ("front", "rear", "bottom", "top", "inside", "outside"): the type's edge
// tests find them per part, so mirror parts read the same.
//
// Nothing here knows coordinates, STEP axes or hole ids: they are not legal
// in a type's rules (§3.2, "left out on purpose").

import {
  parseTolerance, promoteTemplate, diffTemplateBodies, diffDimensionLists, describeRowKind, describeAt, atEquals, POS_SWAP,
  HOUSE_STYLE_KEYS, HOUSE_STYLE_DEFAULTS, validateHouseStyle, canonicalHouseStyle, effectiveHouseStyle,
  HOUSE_WORD_KEYS, HOUSE_WORD_DEFAULTS, effectiveHouseWords, HOUSE_COVER_KEY, effectiveHouseCover, TYPE_COVER_FACE_KEY, TYPE_COVER_FACE_OP, TYPE_COVER_FACE_IN_BASE_ERROR, typeCoverFace, typeCoverFaceError, TYPE_RECIPE_KEY, TYPE_RECIPE_OP, TYPE_RECIPE_IN_BASE_ERROR, typeRecipe, typeRecipeError, typeRecipeWords,
} from "./drawing-spec-core.mjs";

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------
export const EDGE_WORDS = Object.freeze(["front", "rear", "bottom", "top"]);
export const FACE_WORDS = Object.freeze(["inside", "outside"]);
export const ACROSS_EDGES = Object.freeze(["front", "rear"]);
export const UP_EDGES = Object.freeze(["bottom", "top"]);
/** How each edge word is found on a part (§3.1). The opposite word follows. */
export const EDGE_TESTS = Object.freeze({
  front: Object.freeze(["as_modelled", "nearest_class", "away_from_groove"]),
  bottom: Object.freeze(["as_modelled"]),
  inside: Object.freeze(["most_blind", "as_modelled", "opens_class"]),
});
export const EDGE_TEST_NEEDS_D = Object.freeze(["nearest_class", "opens_class"]);
export const DEFAULT_EDGES = Object.freeze({
  front: Object.freeze({ test: "as_modelled" }),
  bottom: Object.freeze({ test: "as_modelled" }),
  inside: Object.freeze({ test: "most_blind" }),
});
/** "Drilled in" (§3.2): from the opening after two-sided holes are merged, never the engine's face field. */
/** "face" = any hole in a face, whichever way it opens (Top fixing, §3.7 rule 5: the buried Ø2 opens on neither). */
export const DRILLED = Object.freeze(["face", "inside", "outside", "both", "through", "neither", "edge"]);
export const TERM_KINDS = Object.freeze(["dia", "drilled", "through", "place", "column", "row", "spacing", "near", "feature"]);
/** The feature kinds a feature term names (GROOVES contract A1). "pocket" is reserved and refused. */
export const FEATURE_KINDS = Object.freeze(["groove"]);
export const PLACE_OPS = Object.freeze(["at", "within", "between"]);
/** A place "at" a distance matches within this (mm): a system line, not a range. */
export const PLACE_AT_TOL = 0.05;
export const CC_DIRS = Object.freeze(["up", "along", "thickness"]);
export const CC_MUST = Object.freeze(["can", "shall"]);
export const SPACING_DIRS = Object.freeze(["up", "across"]);
export const TOL_KEYS = Object.freeze(["pos", "cc", "dia", "depth"]);
/** The tolerances a groove rule takes (§3.3): depth here is the groove's depth, not a hole's. */
export const GROOVE_TOL_KEYS = Object.freeze(["width", "depth", "offset"]);
/** The measure keys that belong to holes only: refused on a groove rule. */
const HOLE_ONLY_MEASURE = ["across", "up", "cc", "callout", "relation"];
/** A relation to another group (§3.3, today's CTQ) is a difference in ONE named direction, never a distance in the plane. */
export const RELATION_DIRS = Object.freeze(["up", "across"]);
export const RELATION_LABEL = "CTQ";
export const RULE_OPS = Object.freeze(["add_rule", "set_rule", "remove_rule", "reorder_rules", "set_edges", "set_edge_band", "set_cover_face", "set_recipe"]);
export const RULE_ID = /^r_[a-z0-9]{6,24}$/;
export const NAME_MAX = 60;
export const TEXT_MAX = 400;
export const MAX_RULES = 60;
export const MAX_TERMS = 8;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isPos = (v) => isNum(v) && v > 0;
const isNonNeg = (v) => isNum(v) && v >= 0;
const isInt = (v) => Number.isInteger(v);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const str = (v) => (typeof v === "string" ? v.trim() : "");

/** 37 → "37", 12.5 → "12.5", 0.333 → "0.33". */
export function mm(v) {
  if (!isNum(v)) return "?";
  const r = Math.round(v * 100) / 100;
  return String(Object.is(r, -0) ? 0 : r);
}
const ordinal = (n) => {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th");
  return `${n}${s}`;
};

// ---------------------------------------------------------------------------
// Edges
// ---------------------------------------------------------------------------
/** The edges of a body with every missing key at its default. */
export function normaliseEdges(edges) {
  const e = isObj(edges) ? edges : {};
  const out = {};
  for (const key of Object.keys(EDGE_TESTS)) {
    const v = isObj(e[key]) ? e[key] : DEFAULT_EDGES[key];
    const t = { test: v.test };
    if (EDGE_TEST_NEEDS_D.includes(v.test) && v.D !== undefined) t.D = v.D;
    out[key] = t;
  }
  return out;
}

/** Errors in an edges object, [] when it holds. */
export function checkEdges(edges) {
  const errors = [];
  if (!isObj(edges)) return ["edges must be an object"];
  for (const k of Object.keys(edges)) {
    if (!EDGE_TESTS[k]) { errors.push(`unknown edge "${k}": front, bottom or inside`); continue; }
    const v = edges[k];
    if (!isObj(v) || !EDGE_TESTS[k].includes(v.test)) { errors.push(`${k}: test must be one of ${EDGE_TESTS[k].join(", ")}`); continue; }
    if (EDGE_TEST_NEEDS_D.includes(v.test) && !isPos(v.D)) errors.push(`${k}: ${v.test} needs the diameter of the class`);
    const extra = Object.keys(v).filter((x) => x !== "test" && !(x === "D" && EDGE_TEST_NEEDS_D.includes(v.test)));
    if (extra.length) errors.push(`${k}: unknown keys ${extra.join(", ")}`);
  }
  return errors;
}

const EDGE_TEST_WORDS = {
  as_modelled: () => "as modelled",
  nearest_class: (v) => `nearest the Ø${mm(v.D)} holes`,
  away_from_groove: () => "opposite the groove",
  most_blind: () => "most blind holes",
  opens_class: (v) => `where the Ø${mm(v.D)} holes open`,
};
const EDGE_LABEL = { front: "Front edge", bottom: "Bottom edge", inside: "Inside face" };

/** [{ key, label, test, words }] — the EDGES rows of the type page. */
export function describeEdges(edges) {
  const e = normaliseEdges(edges);
  return Object.keys(EDGE_TESTS).map((key) => ({
    key, label: EDGE_LABEL[key], test: e[key].test, words: (EDGE_TEST_WORDS[e[key].test] || (() => e[key].test))(e[key]),
  }));
}

// ---------------------------------------------------------------------------
// Terms
// ---------------------------------------------------------------------------
const edgeName = (w) => (FACE_WORDS.includes(w) ? `${w} face` : `${w} edge`);

/** Errors in one selector term. */
export function checkTerm(t) {
  if (!isObj(t) || !TERM_KINDS.includes(t.t)) return [`term must be one of ${TERM_KINDS.join(", ")}`];
  const e = [];
  const only = (keys) => {
    const extra = Object.keys(t).filter((k) => k !== "t" && !keys.includes(k));
    if (extra.length) e.push(`${t.t}: unknown keys ${extra.join(", ")}`);
  };
  switch (t.t) {
    case "dia":
      if (!isPos(t.D)) e.push("dia: D must be a diameter above 0");
      only(["D"]); break;
    case "drilled":
      if (!DRILLED.includes(t.v)) e.push(`drilled: v must be one of ${DRILLED.join(", ")}`);
      if (t.v === "edge" && !EDGE_WORDS.includes(t.edge)) e.push(`drilled into an edge names the edge: ${EDGE_WORDS.join(", ")}`);
      if (t.v !== "edge" && t.edge !== undefined) e.push("drilled: edge only with v edge");
      only(["v", "edge"]); break;
    case "through":
      if (!["through", "blind"].includes(t.v)) e.push("through: v must be through or blind");
      only(["v"]); break;
    case "place":
      if (!EDGE_WORDS.includes(t.edge)) e.push(`place: edge must be one of ${EDGE_WORDS.join(", ")}`);
      if (!PLACE_OPS.includes(t.op)) e.push(`place: op must be one of ${PLACE_OPS.join(", ")}`);
      if (!isNonNeg(t.v)) e.push("place: v must be a distance of 0 or more");
      if (t.op === "between") {
        if (!isNonNeg(t.v2) || !(t.v2 > t.v)) e.push("place: between needs v2 above v");
      } else if (t.v2 !== undefined) e.push("place: v2 only with between");
      if (t.op === "within" && !(t.v > 0)) e.push("place: within needs a distance above 0");
      only(["edge", "op", "v", "v2"]); break;
    case "column":
      if (!ACROSS_EDGES.includes(t.edge)) e.push("column: ranked from the front or the rear edge");
      if (!isInt(t.rank) || t.rank < 1 || t.rank > 20) e.push("column: rank 1 to 20");
      only(["edge", "rank"]); break;
    case "row":
      if (!UP_EDGES.includes(t.edge)) e.push("row: ranked from the bottom or the top edge");
      if (!isInt(t.rank) || t.rank < 1 || t.rank > 50) e.push("row: rank 1 to 50");
      only(["edge", "rank"]); break;
    case "spacing":
      if (!isPos(t.pitch)) e.push("spacing: pitch above 0");
      if (!SPACING_DIRS.includes(t.dir)) e.push("spacing: dir up or across");
      only(["pitch", "dir"]); break;
    case "near":
      if (!isPos(t.D)) e.push("near: D must be a diameter above 0");
      if (!isPos(t.within)) e.push("near: within must be a distance above 0");
      only(["D", "within"]); break;
    case "feature":
      if (!FEATURE_KINDS.includes(t.v)) e.push("feature: v must be groove");
      if (!EDGE_WORDS.includes(t.edge)) e.push(`feature: the groove names its edge: ${EDGE_WORDS.join(", ")}`);
      only(["v", "edge"]); break;
  }
  return e;
}

/** A groove rule: its select holds a feature term (GROOVES contract A2). */
export function isGrooveRule(rule) {
  return isObj(rule) && Array.isArray(rule.select) && rule.select.some((t) => isObj(t) && t.t === "feature");
}

/** One term in words: "Ø5", "37 from the front edge", "in the inside face" … */
export function describeTerm(t) {
  if (!isObj(t)) return "?";
  switch (t.t) {
    case "dia": return `Ø${mm(t.D)}`;
    case "drilled":
      return ({
        face: "in a face", inside: "in the inside face", outside: "in the outside face", both: "from both faces",
        through: "through", neither: "opening on neither face",
        edge: `into the ${t.edge} edge`,
      })[t.v] || "?";
    case "through": return t.v === "blind" ? "blind" : "through";
    case "place":
      if (t.op === "at") return `${mm(t.v)} from the ${edgeName(t.edge)}`;
      if (t.op === "within") return `within ${mm(t.v)} of the ${edgeName(t.edge)}`;
      return `between ${mm(t.v)} and ${mm(t.v2)} from the ${edgeName(t.edge)}`;
    case "column": return t.rank === 1 ? `in the column nearest the ${t.edge} edge` : `in the ${ordinal(t.rank)} column from the ${t.edge} edge`;
    case "row": return t.rank === 1 ? `in the row nearest the ${t.edge} edge` : `in the ${ordinal(t.rank)} row from the ${t.edge} edge`;
    case "spacing": return `spaced ${mm(t.pitch)} apart, ${t.dir}`;
    case "near": return `within ${mm(t.within)} of a Ø${mm(t.D)}`;
    case "feature": return `the groove in the ${t.edge} edge`;
    default: return "?";
  }
}

/** A selector in words: "Ø5, 37 from the front edge". "any hole" when empty. */
export function describeSelect(select) {
  const terms = Array.isArray(select) ? select : [];
  return terms.length ? terms.map(describeTerm).join(", ") : "any hole";
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------
/** Errors in one rule ([] when it holds). The edges are the type's. */
export function checkRule(rule, edges) {
  const e = [];
  if (!isObj(rule)) return ["rule must be an object"];
  if (!RULE_ID.test(String(rule.id || ""))) e.push("rule id must look like r_xxxxxx");
  const name = str(rule.name);
  if (!name) e.push("a rule needs a name");
  else if (name.length > NAME_MAX) e.push(`name at most ${NAME_MAX} characters`);
  for (const k of ["specifics", "mates_with"]) {
    if (rule[k] !== undefined && (typeof rule[k] !== "string" || rule[k].length > TEXT_MAX)) e.push(`${k}: text of at most ${TEXT_MAX} characters`);
  }
  if (!Array.isArray(rule.select)) e.push("select must be a list of terms");
  else {
    if (rule.select.length > MAX_TERMS) e.push(`at most ${MAX_TERMS} terms`);
    rule.select.forEach((t, i) => { for (const x of checkTerm(t)) e.push(`term ${i + 1}: ${x}`); });
    const kinds = rule.select.map((t) => t && t.t);
    for (const k of ["dia", "drilled", "through"]) if (kinds.filter((x) => x === k).length > 1) e.push(`one ${k} term at most`);
    if (kinds.includes("feature") && rule.select.length > 1) e.push("a groove rule takes one term: the groove and its edge");
  }
  const groove = isGrooveRule(rule);
  const tolKeys = groove ? GROOVE_TOL_KEYS : TOL_KEYS;
  if (rule.at_least !== undefined && (!isInt(rule.at_least) || rule.at_least < 0 || rule.at_least > 999)) e.push("at least: a whole number 0 to 999");
  const m = rule.measure;
  if (m !== undefined && !isObj(m)) e.push("measure must be an object");
  if (isObj(m)) {
    const extra = Object.keys(m).filter((k) => !["across", "up", "thickness", "cc", "tol", "callout", "relation"].includes(k));
    if (extra.length) e.push(`measure: unknown keys ${extra.join(", ")}`);
    if (groove) for (const k of HOLE_ONLY_MEASURE) if (m[k] !== undefined) e.push(`groove rule: ${k} is for holes`);
    if (m.across !== undefined && !ACROSS_EDGES.includes(m.across)) e.push("across from the front or the rear edge");
    if (m.up !== undefined && !UP_EDGES.includes(m.up)) e.push("up from the bottom or the top edge");
    if (m.thickness !== undefined && !FACE_WORDS.includes(m.thickness)) e.push("thickness from the inside or the outside face");
    if (m.callout !== undefined && (typeof m.callout !== "string" || !m.callout.trim() || m.callout.length > NAME_MAX)) e.push(`callout name: 1 to ${NAME_MAX} characters`);
    if (m.cc !== undefined) {
      const c = m.cc;
      if (!isObj(c)) e.push("c/c must be an object");
      else {
        if (c.dir === "across") e.push("c/c across on a face is not built yet (Open decision 3)");
        else if (!CC_DIRS.includes(c.dir)) e.push(`c/c direction: ${CC_DIRS.join(", ")}`);
        if (!CC_MUST.includes(c.must)) e.push("c/c is: can be or shall be");
        if (c.pitch !== undefined && c.pitch !== null && !isPos(c.pitch)) e.push("c/c pitch above 0, or empty for as modelled");
        // One way per direction (§3.6): "shall be" c/c up leaves no hole to the up datum.
        if (c.must === "shall" && c.dir === "up" && m.up !== undefined) e.push("c/c up shall be and up from an edge: one or the other");
        const extra2 = Object.keys(c).filter((k) => !["dir", "must", "pitch"].includes(k));
        if (extra2.length) e.push(`c/c: unknown keys ${extra2.join(", ")}`);
      }
    }
    if (m.relation !== undefined) {
      // "The Ø8 column to the nearest Ø5, within 60 in height, CTQ" (§3.3): a second selector, a distance and a
      // named direction. The engine takes, for each hole of the rule, the nearest hole of `to` within that
      // difference along the direction.
      const r = m.relation;
      if (!isObj(r)) e.push("relation must be an object");
      else {
        if (!Array.isArray(r.to) || !r.to.length) e.push("relation: to needs at least one term (the other group)");
        else {
          if (r.to.length > MAX_TERMS) e.push(`relation: at most ${MAX_TERMS} terms`);
          r.to.forEach((t, i) => { for (const x of checkTerm(t)) e.push(`relation term ${i + 1}: ${x}`); });
          if (r.to.some((t) => isObj(t) && t.t === "feature")) e.push("relation: to takes holes, not a groove");
        }
        if (!isPos(r.within)) e.push("relation: within must be a distance above 0");
        if (!RELATION_DIRS.includes(r.dir)) e.push("relation: dir up (in height) or across");
        if (r.label !== undefined && (typeof r.label !== "string" || !r.label.trim() || r.label.length > NAME_MAX)) e.push(`relation label: 1 to ${NAME_MAX} characters`);
        const extra3 = Object.keys(r).filter((k) => !["to", "within", "dir", "label"].includes(k));
        if (extra3.length) e.push(`relation: unknown keys ${extra3.join(", ")}`);
      }
    }
    if (m.tol !== undefined) {
      if (!isObj(m.tol)) e.push("tolerances must be an object");
      else for (const [k, v] of Object.entries(m.tol)) {
        if (!tolKeys.includes(k)) {
          e.push(groove ? `tolerance "${k}" on a groove: ${GROOVE_TOL_KEYS.join(", ")}` : `tolerance "${k}": ${TOL_KEYS.join(", ")}`);
          continue;
        }
        const p = parseTolerance(v);
        if (!p.ok) e.push(`${k} tolerance: ${p.reason}`);
      }
    }
  }
  // Edge words exist by construction (the type's tests always yield all six);
  // the edges themselves must hold.
  if (edges !== undefined) for (const x of checkEdges(edges)) e.push(`edges: ${x}`);
  return e;
}

/** A rule with its fields in canonical form (trimmed, tolerances spelt as drawset prints). */
export function normaliseRule(rule) {
  const r = clone(rule);
  r.name = str(r.name);
  for (const k of ["specifics", "mates_with"]) { if (r[k] !== undefined) { r[k] = str(r[k]); if (!r[k]) delete r[k]; } }
  r.select = Array.isArray(r.select) ? r.select : [];
  r.at_least = isInt(r.at_least) ? r.at_least : 0;
  r.measure = isObj(r.measure) ? r.measure : {};
  if (isObj(r.measure.tol)) {
    for (const [k, v] of Object.entries(r.measure.tol)) { const p = parseTolerance(v); if (p.ok) r.measure.tol[k] = p.text; }
    if (!Object.keys(r.measure.tol).length) delete r.measure.tol;
  }
  if (isObj(r.measure.cc) && (r.measure.cc.pitch === undefined || r.measure.cc.pitch === "")) r.measure.cc.pitch = null;
  if (typeof r.measure.callout === "string") r.measure.callout = r.measure.callout.trim();
  if (isObj(r.measure.relation)) r.measure.relation.label = str(r.measure.relation.label) || RELATION_LABEL;
  return r;
}

const TOL_WORDS = { pos: "position", cc: "c/c", dia: "diameter", depth: "depth" };
const GROOVE_TOL_WORDS = { width: "width", depth: "depth", offset: "offset" };
/** Every tolerance key a rule may carry (hole and groove), in the order diffs list them. */
const ALL_TOL_KEYS = [...TOL_KEYS, ...GROOVE_TOL_KEYS.filter((k) => !TOL_KEYS.includes(k))];
const ALL_TOL_WORDS = { ...TOL_WORDS, ...GROOVE_TOL_WORDS };

/** { name, takes, measured, specifics } — a rule in words, the same on every page (§4.3). */
export function describeRule(rule) {
  const r = isObj(rule) ? rule : {};
  const takes = describeSelect(r.select) + (isInt(r.at_least) && r.at_least > 0 ? ` · at least ${r.at_least}` : "");
  const m = isObj(r.measure) ? r.measure : {};
  const parts = [];
  if (m.across) parts.push(`across from the ${m.across} edge`);
  if (m.up) parts.push(`up from the ${m.up} edge`);
  if (m.thickness) parts.push(`from the ${m.thickness} face`);
  if (isObj(m.cc)) {
    const pitch = isNum(m.cc.pitch) ? ` ${mm(m.cc.pitch)}` : " as modelled";
    parts.push(`c/c${pitch} ${m.cc.dir}, pairs, ${m.cc.must === "shall" ? "shall be" : "can be"}`);
  }
  if (isGrooveRule(r)) {
    // Thickness, then width, depth, offset (GROOVES contract B).
    if (isObj(m.tol)) for (const k of GROOVE_TOL_KEYS) if (m.tol[k]) parts.push(`${GROOVE_TOL_WORDS[k]} ${m.tol[k]}`);
  } else if (isObj(m.tol)) for (const k of TOL_KEYS) if (m.tol[k]) parts.push(`${TOL_WORDS[k]} ${m.tol[k]}`);
  if (m.callout) parts.push(`name "${m.callout}"`);
  if (isObj(m.relation)) {
    const dir = m.relation.dir === "across" ? "across" : "in height";
    parts.push(`${str(m.relation.label) || RELATION_LABEL} to the nearest ${describeSelect(m.relation.to)}, within ${mm(m.relation.within)} ${dir}`);
  }
  if (r.mates_with) parts.push(`mates with ${r.mates_with}`);
  return { name: str(r.name) || "Rule", takes, measured: parts.length ? parts.join(" · ") : "from the Base default", specifics: r.specifics || "" };
}

/** A hole from the engine's catch output in words, by place, never by coordinates:
 *  "Ø5 · 105 from the front edge · 59 up". Edge holes name their edge. */
export function describeHole(hole) {
  if (!isObj(hole)) return "?";
  const f = isObj(hole.from) ? hole.from : {};
  const pick = (a, b) => (isNum(f[a]) && isNum(f[b]) ? (f[a] <= f[b] ? a : b) : (isNum(f[a]) ? a : (isNum(f[b]) ? b : null)));
  const out = [`Ø${mm(hole.D)}`];
  if (hole.drilled === "edge" && hole.edge) {
    out.push(`into the ${hole.edge} edge`);
    const along = UP_EDGES.includes(hole.edge) ? pick("front", "rear") : pick("bottom", "top");
    if (along) out.push(`${mm(f[along])} from the ${along} edge`);
    return out.join(" · ");
  }
  const a = pick("front", "rear");
  if (a) out.push(`${mm(f[a])} from the ${a} edge`);
  const u = pick("bottom", "top");
  if (u) out.push(u === "bottom" ? `${mm(f[u])} up` : `${mm(f[u])} from the top edge`);
  if (hole.drilled === "neither") out.push("opening on neither face");
  return out.join(" · ");
}

/** A groove from the engine's catch output in words (GROOVES contract B):
 *  "groove in the rear edge · width 6 · depth 6 · 6 from the inside face". */
export function describeFeature(rec) {
  if (!isObj(rec)) return "?";
  const out = [`${rec.kind || "groove"} in the ${rec.edge || "?"} edge`];
  if (isNum(rec.width)) out.push(`width ${mm(rec.width)}`);
  if (isNum(rec.depth)) out.push(`depth ${mm(rec.depth)}`);
  const off = isObj(rec.offset) ? rec.offset : {};
  if (isNum(off.inside)) out.push(`${mm(off.inside)} from the inside face`);
  return out.join(" · ");
}

// ---------------------------------------------------------------------------
// Bodies and operations
// ---------------------------------------------------------------------------
/** { rules: [], edges } — the part of a type body phase 2 edits. */
export function emptyRuleBody() {
  return { rules: [], edges: normaliseEdges(null) };
}

/** The edge words an edge band may be keyed by in a type body (the engine draws the band on that edge, either hand). */
export const BAND_EDGES = ["front", "rear", "bottom", "top"];

export function normaliseRuleBody(body) {
  const b = isObj(body) ? body : {};
  const out = { rules: Array.isArray(b.rules) ? clone(b.rules) : [], edges: normaliseEdges(b.edges) };
  // A type body may carry its edge bands keyed by edge word (DRAWING_TEMPLATES §12, the version body; the engine reads
  // body.edge_band). Carried through as it is, so apply and undo do not drop it; a body without it keeps exactly
  // the keys { rules, edges }. No operation sets it yet.
  if (isObj(b.edge_band)) {
    const eb = {};
    for (const k of BAND_EDGES) {
      if (typeof b.edge_band[k] === "string" && b.edge_band[k].trim()) eb[k] = b.edge_band[k].trim();
    }
    if (Object.keys(eb).length) out.edge_band = eb;
  }
  // The 3D cover's face (FACE contract F1-F2): carried when it is one of the two choices, so apply, answer and
  // undo keep it; absent stays absent, so a body without it keeps its keys and its sha.
  const face = typeCoverFace(b);
  if (face) out[TYPE_COVER_FACE_KEY] = face;
  // The type's recipe: carried when it is one the portal has; absent stays absent (the same sha as before the key).
  const recipe = typeRecipe(b);
  if (recipe) out[TYPE_RECIPE_KEY] = recipe;
  return out;
}

/** Errors in one operation, [] when its shape holds (not yet against a body). */
export function checkRuleOp(op) {
  if (!isObj(op) || !RULE_OPS.includes(op.op)) return [`op must be one of ${RULE_OPS.join(", ")}`];
  const extra = (keys) => Object.keys(op).filter((k) => k !== "op" && k !== "marks" && !keys.includes(k));
  const e = [];
  switch (op.op) {
    case "add_rule": case "set_rule":
      e.push(...checkRule(op.rule));
      if (extra(["rule"]).length) e.push(`${op.op}: unknown keys ${extra(["rule"]).join(", ")}`);
      break;
    case "remove_rule":
      if (!RULE_ID.test(String(op.id || ""))) e.push("remove_rule: id");
      if (extra(["id"]).length) e.push(`remove_rule: unknown keys ${extra(["id"]).join(", ")}`);
      break;
    case "reorder_rules":
      if (!Array.isArray(op.ids) || op.ids.some((x) => !RULE_ID.test(String(x)))) e.push("reorder_rules: ids");
      if (extra(["ids"]).length) e.push(`reorder_rules: unknown keys ${extra(["ids"]).join(", ")}`);
      break;
    case "set_edges":
      e.push(...checkEdges(op.edges));
      if (extra(["edges"]).length) e.push(`set_edges: unknown keys ${extra(["edges"]).join(", ")}`);
      break;
    case "set_edge_band":
      // The band of one edge, by the edge's word (the engine draws it on that edge, either hand); null takes it off.
      if (!BAND_EDGES.includes(op.edge)) e.push(`set_edge_band: edge must be one of ${BAND_EDGES.join(", ")}`);
      if (op.text !== null && (typeof op.text !== "string" || !op.text.trim() || op.text.trim().length > NAME_MAX)) {
        e.push(`set_edge_band: text of 1 to ${NAME_MAX} characters, or empty to remove`);
      }
      if (extra(["edge", "text"]).length) e.push(`set_edge_band: unknown keys ${extra(["edge", "text"]).join(", ")}`);
      break;
    case "set_cover_face": {
      // The face a type's 3D cover shows; null = as the Base (the key leaves the body). The engine's two words.
      const why = op.face === null ? null : typeCoverFaceError(op.face);
      if (why) e.push(why);
      if (extra(["face"]).length) e.push(`set_cover_face: unknown keys ${extra(["face"]).join(", ")}`);
      break;
    }
    case "set_recipe": {
      // The family recipe that draws the type's parts; null = none (the key leaves the body, the rules draw).
      const why = op.recipe === null ? null : typeRecipeError(op.recipe);
      if (why) e.push(why);
      if (extra(["recipe"]).length) e.push(`set_recipe: unknown keys ${extra(["recipe"]).join(", ")}`);
      break;
    }
  }
  if (op.marks !== undefined && !Array.isArray(op.marks)) e.push("marks must be a list");
  return e;
}

/**
 * applyRuleOps(body, ops) → { ok: true, body } | { ok: false, errors: [{ index, error }] }.
 * All or nothing: one bad operation leaves the body as it was. Operations
 * name rules by id, so a sandbox replays mechanically on a new version (§4.4).
 */
export function applyRuleOps(body, ops) {
  let b = normaliseRuleBody(body);
  const errors = [];
  (Array.isArray(ops) ? ops : []).forEach((op, index) => {
    const shape = checkRuleOp(op);
    if (shape.length) { for (const error of shape) errors.push({ index, error }); return; }
    const has = (id) => b.rules.some((r) => r.id === id);
    switch (op.op) {
      case "add_rule":
        if (has(op.rule.id)) { errors.push({ index, error: `rule ${op.rule.id} exists` }); return; }
        if (b.rules.length >= MAX_RULES) { errors.push({ index, error: `at most ${MAX_RULES} rules` }); return; }
        b.rules.push(normaliseRule(op.rule)); break;
      case "set_rule":
        if (!has(op.rule.id)) { errors.push({ index, error: `no rule ${op.rule.id}` }); return; }
        b.rules = b.rules.map((r) => (r.id === op.rule.id ? normaliseRule(op.rule) : r)); break;
      case "remove_rule":
        if (!has(op.id)) { errors.push({ index, error: `no rule ${op.id}` }); return; }
        b.rules = b.rules.filter((r) => r.id !== op.id); break;
      case "reorder_rules": {
        const ids = b.rules.map((r) => r.id);
        const same = op.ids.length === ids.length && new Set(op.ids).size === ids.length && op.ids.every((x) => ids.includes(x));
        if (!same) { errors.push({ index, error: "reorder_rules must list every rule once" }); return; }
        const by = new Map(b.rules.map((r) => [r.id, r]));
        b.rules = op.ids.map((x) => by.get(x)); break;
      }
      case "set_edges":
        b.edges = normaliseEdges({ ...b.edges, ...op.edges }); break;
      case "set_edge_band": {
        const eb = { ...(b.edge_band || {}) };
        if (op.text === null) delete eb[op.edge]; else eb[op.edge] = op.text.trim();
        // A body without a band keeps exactly the keys { rules, edges } (normaliseRuleBody).
        if (Object.keys(eb).length) b.edge_band = Object.fromEntries(BAND_EDGES.filter((k) => eb[k]).map((k) => [k, eb[k]]));
        else delete b.edge_band;
        break;
      }
      case "set_cover_face":
        // Unset = no key: the body is then exactly what it was before the key existed (F2).
        if (op.face === null) delete b[TYPE_COVER_FACE_KEY]; else b[TYPE_COVER_FACE_KEY] = op.face;
        break;
      case "set_recipe":
        if (op.recipe === null) delete b[TYPE_RECIPE_KEY]; else b[TYPE_RECIPE_KEY] = op.recipe;
        break;
    }
  });
  if (errors.length) return { ok: false, errors };
  return { ok: true, body: b };
}

/** One CHANGE line per operation (§4.4): "+ Lower pair", "− Top fixing",
 *  "Pin pairs, front changed", "Rules reordered", "Inside face · most blind holes". */
export function describeRuleOp(op, before) {
  const rules = normaliseRuleBody(before).rules;
  const nameOf = (id) => (rules.find((r) => r.id === id) || {}).name || "a rule";
  if (!isObj(op)) return "?";
  switch (op.op) {
    case "add_rule": return `+ ${str(op.rule && op.rule.name) || "Rule"}`;
    case "set_rule": return `${str(op.rule && op.rule.name) || nameOf(op.rule && op.rule.id)} changed`;
    case "remove_rule": return `− ${nameOf(op.id)}`;
    case "reorder_rules": return "Rules reordered";
    case "set_edges": return describeEdges({ ...normaliseRuleBody(before).edges, ...(op.edges || {}) })
      .filter((row) => isObj(op.edges) && op.edges[row.key]).map((row) => `${row.label} · ${row.words}`).join(" · ") || "Edges";
    case "set_edge_band": return op.text === null || op.text === undefined || !String(op.text).trim()
      ? `Edge band on the ${op.edge} edge removed` : `Edge band on the ${op.edge} edge: ${String(op.text).trim()}`;
    case "set_cover_face": return `3D cover face ${coverFaceWords(op.face)}`;
    case "set_recipe": return `Recipe ${typeRecipeWords(op.recipe)}`;
    default: return "?";
  }
}

/** The CHANGE list: each op described against the body it was applied to. */
export function describeRuleOps(startBody, ops) {
  let b = normaliseRuleBody(startBody);
  const lines = [];
  for (const op of Array.isArray(ops) ? ops : []) {
    lines.push(describeRuleOp(op, b));
    const r = applyRuleOps(b, [op]);
    if (r.ok) b = r.body;
  }
  return lines;
}

/**
 * replayRuleOps(startBody, ops, oldStartBody) → { body, kept: number[], blocked: [{ index, line, error }] }.
 * Bring up (§4.4): a sandbox's operations replayed one at a time on another
 * start body. An operation that no longer fits (its rule is gone, its id is
 * taken, a reorder that no longer lists every rule) is skipped and listed with
 * its CHANGE line, worded against the body so far; the ones after it still apply.
 * `kept` are the indexes of the operations that applied, in order.
 * `oldStartBody` is the start the operations were made on. A set_rule replaces
 * the whole rule, so replaying one over a rule the new start ALSO changed would
 * take that change back out without a word: such an operation (and a
 * remove_rule of that rule) is listed instead. An add_rule whose id the new
 * start already holds is listed, and so is every later operation on that id —
 * it would act on the other side's rule. A set_cover_face is listed when the
 * new start changed the face as well, unless it asks for the very face the new
 * start chose (it then applies, changing nothing). With no old start, or the
 * same one, nothing more is listed.
 */
export function replayRuleOps(startBody, ops, oldStartBody = null) {
  let body = normaliseRuleBody(startBody);
  const kept = [], blocked = [];
  const tainted = new Map();   // rule id → why an operation on it is listed
  if (oldStartBody != null) {
    const stable = (v) => (Array.isArray(v) ? `[${v.map(stable).join(",")}]`
      : isObj(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`
      : JSON.stringify(v ?? null));
    const sig = (b) => new Map(normaliseRuleBody(b).rules.map((r) => [r.id, stable(r)]));
    const was = sig(oldStartBody), now = sig(body);
    for (const [id, j] of was) if (now.has(id) && now.get(id) !== j) tainted.set(id, "changed in the newer version as well");
  }
  // The 3D cover's face the newer start changed as well conflicts, as the Base's cover does (replayBaseOps).
  const faceMoved = oldStartBody != null && typeCoverFace(oldStartBody) !== typeCoverFace(startBody);
  const recipeMoved = oldStartBody != null && typeRecipe(oldStartBody) !== typeRecipe(startBody);   // the recipe, the same way
  const ruleIdOf = (op) => (!isObj(op) ? null
    : op.op === "set_rule" || op.op === "add_rule" ? (isObj(op.rule) ? op.rule.id : null)
    : op.op === "remove_rule" ? op.id : null);
  (Array.isArray(ops) ? ops : []).forEach((op, index) => {
    const id = ruleIdOf(op);
    const block = (error) => blocked.push({ index, line: describeRuleOp(op, body), error });
    if (id != null && tainted.has(id) && (op.op === "set_rule" || op.op === "remove_rule")) { block(tainted.get(id)); return; }
    // ...unless the operation asks for the face the body already shows: both sides said the same, nothing to settle.
    if (faceMoved && isObj(op) && op.op === TYPE_COVER_FACE_OP && (op.face ?? null) !== typeCoverFace(body)) { block("changed in the newer version as well"); return; }
    if (recipeMoved && isObj(op) && op.op === TYPE_RECIPE_OP && (op.recipe ?? null) !== typeRecipe(body)) { block("changed in the newer version as well"); return; }
    const r = applyRuleOps(body, [op]);
    if (r.ok) { body = r.body; kept.push(index); return; }
    if (op && op.op === "add_rule" && id != null && body.rules.some((x) => x.id === id)) tainted.set(id, "the newer version has a rule of its own here");
    block(r.errors.map((e) => e.error).join("; "));
  });
  return { body, kept, blocked };
}

/**
 * sandboxBehind(...) → null | { base: { from, to } | null, type: { from, to } | null }.
 * A sandbox is behind when the Base it was started on, or the type version it
 * started from, has a newer current version (§4.4 "Behind vN"). from / to are
 * { id, version }. `baseVersionId` null (a sandbox from before it was recorded)
 * is not behind; a type with no version is never behind on the type.
 * `baseVersion` / `startedFromVersion` are the version NUMBERS of the two ids
 * the sandbox holds, when the caller knows them.
 */
export function sandboxBehind({ baseVersionId, baseVersion, baseCurrent, startedFromVersionId, startedFromVersion, typeCurrent } = {}) {
  const cur = (v) => (isObj(v) && v.id ? { id: v.id, version: v.version ?? null } : null);
  const bc = cur(baseCurrent), tc = cur(typeCurrent);
  const base = baseVersionId && bc && bc.id !== baseVersionId
    ? { from: { id: baseVersionId, version: baseVersion ?? null }, to: bc } : null;
  const type = tc && tc.id !== (startedFromVersionId ?? null)
    ? { from: { id: startedFromVersionId ?? null, version: startedFromVersion ?? null }, to: tc } : null;
  return base || type ? { base, type } : null;
}

/** A fresh rule id from 6+ random characters (the caller supplies the randomness). */
export function ruleIdFrom(seed) {
  const s = String(seed || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12);
  return s.length >= 6 ? `r_${s}` : null;
}

// ---------------------------------------------------------------------------
// The catch (what the engine answers) — small readers the page and API share
// ---------------------------------------------------------------------------
/** Counts per rule id on one part of a catch output, plus "base_default". */
export function catchCounts(part) {
  const out = { base_default: 0 };
  if (!isObj(part) || part.status !== "ok") return null;
  for (const r of Array.isArray(part.rules) ? part.rules : []) out[r.id] = Array.isArray(r.taken) ? r.taken.length : 0;
  out.base_default = Array.isArray(part.base_default) ? part.base_default.length : 0;
  return out;
}

/** Phase 7 (the Ask's card before Add): what a PROBE rule takes on one part of a probe catch, the rule having been
 *  appended last to the sandbox's rules (so it wins every overlap, as Add would make it). → null unless the part
 *  was read; else { taken, ids, from_base_default, from_rules: { <rule id>: n }, at_least, short }. */
export function probeCounts(part, probeId) {
  if (!isObj(part) || part.status !== "ok") return null;
  const r = (Array.isArray(part.rules) ? part.rules : []).find((x) => isObj(x) && x.id === probeId);
  if (!r) return null;
  const ids = Array.isArray(r.taken) ? r.taken.map(String) : [];
  const from_rules = {};
  const fromOthers = new Set();
  for (const o of Array.isArray(part.overlaps) ? part.overlaps : []) {
    if (!isObj(o) || !Array.isArray(o.rules) || !o.rules.includes(probeId)) continue;
    fromOthers.add(String(o.hole ?? o.feature));
    for (const id of o.rules) if (id !== probeId) from_rules[id] = (from_rules[id] || 0) + 1;
  }
  return {
    taken: ids.length, ids, from_base_default: ids.filter((h) => !fromOthers.has(h)).length,
    from_rules, at_least: isInt(r.at_least) ? r.at_least : 0, short: r.short === true,
  };
}

/** The card's line for one part: "Takes 4 · 4 from Base default", "Takes 4 · 2 from Base default · 2 from Lower pair". */
export function probeLine(c, rules) {
  if (!isObj(c)) return "not read";
  const nameOf = (id) => ((Array.isArray(rules) ? rules : []).find((r) => r && r.id === id) || {}).name || id;
  const out = [`Takes ${c.taken}`];
  if (c.from_base_default) out.push(`${c.from_base_default} from Base default`);
  for (const [id, n] of Object.entries(c.from_rules || {})) out.push(`${n} from ${nameOf(id)}`);
  if (c.short) out.push(`at least ${c.at_least}`);
  return out.join(" · ");
}

/** Overlap lines on one part (§3.6): "loses 1 hole to Top fixing", keyed by the losing rule.
 *  The later rule in the list wins (Open decision 7, proposed). */
export function overlapLines(part, rules) {
  const out = {};
  if (!isObj(part) || !Array.isArray(part.overlaps)) return out;
  const order = (Array.isArray(rules) ? rules : []).map((r) => r.id);
  const nameOf = (id) => ((Array.isArray(rules) ? rules : []).find((r) => r.id === id) || {}).name || id;
  // Holes and grooves are tallied apart: a groove overlap is {feature, rules} (GROOVES contract A4).
  const tally = { hole: {}, groove: {} };
  for (const o of part.overlaps) {
    if (!isObj(o)) continue;
    const t = tally[o.feature !== undefined ? "groove" : "hole"];
    const ids = (o.rules || []).slice().sort((a, b) => order.indexOf(a) - order.indexOf(b));
    const winner = ids[ids.length - 1];
    for (const loser of ids.slice(0, -1)) {
      t[loser] = t[loser] || {};
      t[loser][winner] = (t[loser][winner] || 0) + 1;
    }
  }
  for (const [what, plural] of [["hole", "holes"], ["groove", "grooves"]]) {
    for (const [loser, by] of Object.entries(tally[what])) {
      (out[loser] = out[loser] || []).push(...Object.entries(by).map(([w, n]) => `loses ${n} ${n === 1 ? what : plural} to ${nameOf(w)}`));
    }
  }
  return out;
}

// ---- Phase 5: a sandbox render as the page reads it (§4.4 Render, Try on) ----
// The server answers a render's state when the page was loaded; the page holds
// the sandbox's fingerprint as it is NOW (an Apply moves it), so the last word
// on fresh / stale is said here, by one function, for the line, the Try on
// cell, the Rules counts and Compare alike.

/** "none" | "queued" | "running" | "fresh" | "stale" | "failed" for a render of
 *  getDrawingTemplateSandbox against the sandbox's fingerprint and Base now. */
export function renderStateNow(render, { bodySha, baseVersionId } = {}) {
  if (!isObj(render)) return "none";
  const s = String(render.state || "");
  if (!["queued", "running", "fresh", "stale", "failed"].includes(s)) return "none";
  if (s !== "fresh") return s;
  if (bodySha && render.body_sha256 && render.body_sha256 !== bodySha) return "stale";
  const on = isObj(render.summary) ? render.summary.base_version_id : null;
  if (baseVersionId && on && on !== baseVersionId) return "stale";
  return "fresh";
}

/** A render that left sheets: drawn, whether its verification passed or not. */
export function renderHasSheets(render) {
  return isObj(render) && !!render.job_id && (render.verdict === "pass" || render.verdict === "fail");
}

/** The verdict of a render in words, or null when there is nothing to say yet
 *  (none, stale, queued, running): "PASS · 28/11 10:14", "FAIL · …" (amber),
 *  the named failure (amber), the item's error (amber). `when` is the stamp. */
export function renderVerdictWords(render, state, when) {
  if (!isObj(render)) return null;
  if (state === "failed") return { text: String(render.error || "Failed"), warn: true };
  if (state !== "fresh") return null;
  const at = when ? ` · ${when}` : "";
  if (render.verdict === "pass") return { text: `PASS${at}`, warn: false };
  if (render.verdict === "fail") return { text: `FAIL${at}`, warn: true };
  if (render.verdict === "failure") return { text: String(render.failure || "Not drawn"), warn: true };
  return null;
}

/** Compare's words (§4.4), each from its own source. The caption of the right
 *  pane describes the render it SHOWS (`shown`, the server's pick: the newest
 *  render of the reference with sheets, state fresh | stale); the line above
 *  describes the NEWEST render (`newest` with `state` = renderStateNow): its
 *  error or the engine's named failure in words, "Not rendered" when the rules
 *  moved on or nothing was drawn, nothing when the render shown is the newest
 *  and fresh. `empty` is what the right pane says when there is nothing to show.
 *  → { cap, line: { text, warn } | null, empty }. */
export function compareWords(shown, newest, state, when) {
  const sh = isObj(shown) ? shown : null;
  const shownFresh = !!sh && sh.state === "fresh";
  const cap = sh && sh.state === "stale" ? "Sandbox · before the last change" : "Sandbox";
  const words = renderVerdictWords(newest, state, when);
  const refused = state === "failed" || (state === "fresh" && isObj(newest) && newest.verdict === "failure");
  let line = null;
  if (refused && words) line = { text: words.text, warn: true };
  else if (!(shownFresh && state === "fresh")) line = { text: "Not rendered", warn: true };
  const empty = !sh && refused && words && state !== "failed" ? words.text : "Not rendered";
  return { cap, line, empty };
}

/** What a render's summary adds to the Rules tab: per rule the count as text
 *  ("8", or "9 → 8" where the drawing differs from the catch), the lines under
 *  a rule, the lines that belong to no rule, and what is not drawn yet.
 *  `caught` = catchCounts(part) or null. */
export function renderRuleNotes(summary, rules, caught) {
  const out = { counts: {}, base: null, below: {}, lines: [], not_drawn: [] };
  if (!isObj(summary)) return out;
  const list = Array.isArray(rules) ? rules : [];
  const drawnOf = new Map((Array.isArray(summary.rules) ? summary.rules : []).filter(isObj).map((r) => [r.id, r.count]));
  const cell = (c, d) => {
    const has = (v) => typeof v === "number" && Number.isFinite(v);
    if (!has(d)) return has(c) ? { text: String(c), differs: false } : null;
    if (!has(c) || c === d) return { text: String(d), differs: false };
    return { text: `${c} → ${d}`, differs: true };
  };
  for (const r of list) {
    const c = cell(caught ? caught[r.id] : null, drawnOf.get(r.id));
    if (c) out.counts[r.id] = c;
  }
  out.base = cell(caught ? caught.base_default : null, summary.base_default);
  const under = (id, text) => { if (text) (out.below[id] = out.below[id] || []).push(String(text)); };
  for (const f of Array.isArray(summary.rule_findings) ? summary.rule_findings : []) {
    const text = String(f || "");
    if (!text) continue;
    // The engine starts a rule's finding with the rule's name; the longest name wins.
    const owner = list.filter((r) => r.name && text.startsWith(`${r.name}:`)).sort((a, b) => b.name.length - a.name.length)[0];
    if (owner) under(owner.id, text); else out.lines.push(text);
  }
  for (const l of Array.isArray(summary.lost_partners) ? summary.lost_partners : []) {
    if (!isObj(l) || !l.text) continue;
    if (list.some((r) => r.id === l.rule)) under(l.rule, l.text); else out.lines.push(String(l.text));
  }
  // An overlap is worded with rule names: one that names a rule the page does not hold is left out, never printed by id.
  const known = new Set(list.map((r) => r.id));
  const overlaps = (Array.isArray(summary.overlaps) ? summary.overlaps : [])
    .filter((o) => isObj(o) && Array.isArray(o.rules) && o.rules.every((id) => known.has(id)));
  for (const [id, lines] of Object.entries(overlapLines({ overlaps }, list))) for (const l of lines) under(id, l);
  const edges = isObj(summary.edges) ? summary.edges : null;
  if (edges && edges.error) out.lines.push(String(edges.error));
  for (const f of Array.isArray(summary.shall_be_findings) ? summary.shall_be_findings : []) if (f) out.lines.push(String(f));
  const mism = Number(summary.rule_rows_mismatches) || 0;
  if (mism) out.lines.push(`${mism} ${mism === 1 ? "row differs" : "rows differ"} from what the rules resolve`);
  const mis = Number(summary.misprints) || 0;
  if (mis) out.lines.push(`${mis} ${mis === 1 ? "misprint" : "misprints"}`);
  for (const n of Array.isArray(summary.not_drawn_yet) ? summary.not_drawn_yet : []) if (isObj(n) && n.text) out.not_drawn.push(String(n.text));
  return out;
}

// ===========================================================================
// Drawing Templates phase 6 — Decide and Save (docs/DRAWING_TEMPLATES.md §5, §6,
// §9). A Base sandbox's operations, two bodies compared in words per rule, the
// Effect column of the preview, the fan-out of a Base Save, and today's rule
// forms read into rules (legacyToRules).
// ===========================================================================

/** The spec operations a Base sandbox takes beside the rule operations (§10.2):
 *  a tolerance line and the face-sheet order. Every other key of the Base body
 *  is the Mac's own and no operation here writes it. */
export const BASE_SPEC_OPS = Object.freeze(["set_tolerance", "set_sheet_plan"]);
/** The Base's House style (HOUSE_STYLE contract §4.3): one key per operation,
 *  {op: "set_house_style", key, value: <number> | null, reason}; null = back to the
 *  default. A word is the dotted key "words.<id>" (WORDS + LEGEND contract §4.2) with a
 *  string value, or null for its default. The 3D cover is the key "cover_3d" with "off",
 *  "inside" or "outside", or null for "off" (COVER3D contract C1). Kept apart from
 *  BASE_SPEC_OPS: it never goes through promoteTemplate. */
export const BASE_STYLE_OPS = Object.freeze(["set_house_style"]);
const NOT_A_BASE_CHANGE = "Not a change the Base takes";
/** Which key of a body a rule operation writes. */
const RULE_OP_KEY = Object.freeze({
  add_rule: "rules", set_rule: "rules", remove_rule: "rules", reorder_rules: "rules", set_edges: "edges", set_edge_band: "edge_band",
});   // set_cover_face has no key here on purpose: the Base refuses it before this map is read.
const stableJson = (v) => (Array.isArray(v) ? `[${v.map(stableJson).join(",")}]`
  : isObj(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(",")}}`
  : JSON.stringify(v ?? null));

/** A word operation: set_house_style on a "words.<id>" key. */
const isWordOp = (op) => isObj(op) && op.op === "set_house_style" && typeof op.key === "string" && op.key.startsWith("words.");
/** E11 (two ids print the same word) is checked at the end of a run of word operations, not
 *  inside it: the page sends one operation per changed box, in id order, so a word moved from
 *  one id to another (or two swapped) passes through a state where both ids print it. Every
 *  other check runs on every operation; the run's last operation checks the whole style. */
const sameLaterAt = (list, index) => isWordOp(list[index]) && isWordOp(list[index + 1]);

/** One operation on a whole Base body → { body } | { error }. opts.sameLater: see sameLaterAt. */
function applyBaseOp(body, op, opts = {}) {
  const src = isObj(body) ? body : {};
  // The 3D cover's face is a part type's (FACE contract F3): the Base says whether a cover is drawn and which
  // face by default (style.cover_3d). First, so the rule path below never sees an operation it has no key for.
  if (isObj(op) && (op.op === TYPE_COVER_FACE_OP || TYPE_COVER_FACE_KEY in op)) return { error: TYPE_COVER_FACE_IN_BASE_ERROR };
  if (isObj(op) && (op.op === TYPE_RECIPE_OP || TYPE_RECIPE_KEY in op)) return { error: TYPE_RECIPE_IN_BASE_ERROR };   // a recipe is a part type's too
  if (isObj(op) && RULE_OPS.includes(op.op)) {
    const r = applyRuleOps({ rules: src.rules, edges: src.edges, edge_band: src.edge_band }, [op]);
    if (!r.ok) return { error: r.errors.map((e) => e.error).join("; ") };
    // Only the key the operation writes goes back: every other key of the body stays as stored, byte for byte.
    const out = clone(src);
    const key = RULE_OP_KEY[op.op];
    if (key === "edge_band") {
      // A band keyed by the edge's word; whatever else the stored key holds stays.
      const eb = isObj(src.edge_band) ? clone(src.edge_band) : {};
      if (op.text === null) delete eb[op.edge]; else eb[op.edge] = String(op.text).trim();
      if (Object.keys(eb).length || isObj(src.edge_band)) out.edge_band = eb;
    } else out[key] = clone(r.body[key]);
    return { body: out };
  }
  if (isObj(op) && BASE_SPEC_OPS.includes(op.op)) {
    const pro = promoteTemplate(src, [op]);
    if (pro.promoted.length !== 1) {
      const why = pro.rejected && pro.rejected[0] ? pro.rejected[0].reason : null;
      return { error: why ? String(why) : NOT_A_BASE_CHANGE };
    }
    return { body: pro.body };
  }
  if (isObj(op) && BASE_STYLE_OPS.includes(op.op)) {
    const key = op.key;
    let style;
    if (typeof key === "string" && key.startsWith("words.")) {
      const id = key.slice("words.".length);
      if (!HOUSE_WORD_KEYS.includes(id)) return { error: `style: unknown word ${id}` };
      const value = op.value === null || op.value === undefined ? HOUSE_WORD_DEFAULTS[id] : op.value;
      style = { ...effectiveHouseStyle(src.style), [HOUSE_COVER_KEY]: effectiveHouseCover(src.style), words: { ...effectiveHouseWords(src.style), [id]: value } };
    } else if (key === HOUSE_COVER_KEY) {
      // The 3D cover: null = "off"; the stored numbers and words ride along.
      const value = op.value === null || op.value === undefined ? "off" : op.value;
      style = { ...effectiveHouseStyle(src.style), words: effectiveHouseWords(src.style), [HOUSE_COVER_KEY]: value };
    } else {
      if (typeof key !== "string" || !HOUSE_STYLE_KEYS.includes(key)) return { error: `style: unknown key ${String(key)}` };
      const value = op.value === null || op.value === undefined ? HOUSE_STYLE_DEFAULTS[key] : op.value;
      // The stored words and the 3D cover ride along: a numeric Set never erases them.
      style = { ...effectiveHouseStyle(src.style), [HOUSE_COVER_KEY]: effectiveHouseCover(src.style), words: effectiveHouseWords(src.style), [key]: value };
    }
    const v = validateHouseStyle(style, { sameLater: !!(isObj(opts) && opts.sameLater) });
    if (!v.ok) return { error: v.error };
    // Only the style key moves; every other key stays as stored, byte for byte. All defaults = no key.
    const out = clone(src);
    const canon = canonicalHouseStyle(style);
    if (canon) out.style = canon; else delete out.style;
    return { body: out };
  }
  return { error: NOT_A_BASE_CHANGE };
}

/** applyBaseOps(body, ops) → { body } | { error, index }. All or nothing; the input is never mutated. */
export function applyBaseOps(body, ops) {
  let b = isObj(body) ? clone(body) : {};
  const list = Array.isArray(ops) ? ops : [];
  for (let index = 0; index < list.length; index++) {
    const r = applyBaseOp(b, list[index], { sameLater: sameLaterAt(list, index) });
    if (r.error) return { error: r.error, index };
    b = r.body;
  }
  return { body: b };
}

/** One CHANGE line per operation of a Base sandbox: a rule operation in
 *  describeRuleOp's words, a tolerance or the sheet order as the difference it makes. */
export function describeBaseOps(startBody, ops) {
  let b = isObj(startBody) ? clone(startBody) : {};
  const lines = [];
  const list = Array.isArray(ops) ? ops : [];
  for (let index = 0; index < list.length; index++) {
    const op = list[index];
    const r = applyBaseOp(b, op, { sameLater: sameLaterAt(list, index) });
    if (isObj(op) && RULE_OPS.includes(op.op)) lines.push(describeRuleOp(op, { rules: b.rules, edges: b.edges, edge_band: b.edge_band }));
    else if (r.body) {
      const d = diffTemplateBodies(b, r.body).filter((l) => l !== "No differences.");
      lines.push(d.length ? d.join(" · ") : "No change");
    } else lines.push("?");
    if (r.body) b = r.body;
  }
  return lines;
}

/** replayBaseOps(startBody, ops, oldStartBody) → { body, kept, blocked } — Bring up
 *  for a Base sandbox, as replayRuleOps: an operation that no longer fits, or that
 *  would take back what the newer Base changed in the same place, is listed. */
export function replayBaseOps(startBody, ops, oldStartBody = null) {
  // A run of word operations checks E11 at its end (sameLaterAt); if an operation of a run is
  // blocked and the replayed style is left with two ids printing one word, replay op by op instead.
  const r = replayBaseOpsOnce(startBody, ops, oldStartBody, true);
  return validateHouseStyle(r.body.style).ok ? r : replayBaseOpsOnce(startBody, ops, oldStartBody, false);
}

function replayBaseOpsOnce(startBody, ops, oldStartBody, runs) {
  let body = isObj(startBody) ? clone(startBody) : {};
  const list = Array.isArray(ops) ? ops : [];
  const kept = [], blocked = [];
  const tainted = new Map();
  const old = isObj(oldStartBody) ? oldStartBody : null;
  const ALSO = "changed in the newer version as well";
  if (old) {
    const sig = (b) => new Map((Array.isArray(b.rules) ? b.rules : []).filter(isObj).map((r) => [r.id, stableJson(r)]));
    const was = sig(old), now = sig(body);
    for (const [id, j] of was) if (now.has(id) && now.get(id) !== j) tainted.set(id, ALSO);
  }
  const ruleIdOf = (op) => (!isObj(op) ? null
    : op.op === "set_rule" || op.op === "add_rule" ? (isObj(op.rule) ? op.rule.id : null)
    : op.op === "remove_rule" ? op.id : null);
  const lineOf = (op) => describeBaseOps(body, [op])[0] || "?";
  (Array.isArray(ops) ? ops : []).forEach((op, index) => {
    const id = ruleIdOf(op);
    const block = (error) => blocked.push({ index, line: lineOf(op), error });
    if (id != null && tainted.has(id) && (op.op === "set_rule" || op.op === "remove_rule")) { block(tainted.get(id)); return; }
    if (old && isObj(op) && op.op === "set_tolerance") {
      const a = (isObj(old.tolerances) ? old.tolerances : {})[op.kind], b = (isObj(startBody.tolerances) ? startBody.tolerances : {})[op.kind];
      if (stableJson(a) !== stableJson(b)) { block(ALSO); return; }
    }
    if (old && isObj(op) && op.op === "set_house_style" && HOUSE_STYLE_KEYS.includes(op.key)) {
      // A House style key the newer Base changed as well conflicts, as a tolerance line does.
      if (effectiveHouseStyle(old.style)[op.key] !== effectiveHouseStyle(startBody.style)[op.key]) { block(ALSO); return; }
    }
    if (old && isObj(op) && op.op === "set_house_style" && op.key === HOUSE_COVER_KEY) {
      // The 3D cover the newer Base changed as well conflicts the same way.
      if (effectiveHouseCover(old.style) !== effectiveHouseCover(startBody.style)) { block(ALSO); return; }
    }
    if (old && isObj(op) && op.op === "set_house_style" && typeof op.key === "string" && op.key.startsWith("words.")) {
      // A word the newer Base renamed as well conflicts the same way.
      const id = op.key.slice("words.".length);
      if (HOUSE_WORD_KEYS.includes(id) && effectiveHouseWords(old.style)[id] !== effectiveHouseWords(startBody.style)[id]) { block(ALSO); return; }
    }
    if (old && isObj(op) && op.op === "set_sheet_plan") {
      const a = (isObj(old.plan) ? old.plan : {}).face_order, b = (isObj(startBody.plan) ? startBody.plan : {}).face_order;
      if (stableJson(a) !== stableJson(b)) { block(ALSO); return; }
    }
    const r = applyBaseOp(body, op, { sameLater: runs && sameLaterAt(list, index) });
    if (r.body) { body = r.body; kept.push(index); return; }
    if (op && op.op === "add_rule" && id != null && (Array.isArray(body.rules) ? body.rules : []).some((x) => x && x.id === id)) {
      tainted.set(id, "the newer version has a rule of its own here");
    }
    block(r.error);
  });
  return { body, kept, blocked };
}

/** The 3D cover's face in a type's own words (FACE contract F7): the select's options without "face", null = as the Base.
 *  Down here, not beside RULE_OPS, so the line anchors of docs/DRAWING_CONTROLS.md into the top of this file stay. */
export const COVER_FACE_WORDS = Object.freeze({ inside: "Inside", outside: "Outside" });
export const COVER_FACE_AS_BASE = "As the Base";
export const coverFaceWords = (face) => COVER_FACE_WORDS[face] || COVER_FACE_AS_BASE;

// ---- Two bodies compared in words, per rule (§6 Compare) --------------------
const measureWords = (rule) => {
  const m = isObj(rule && rule.measure) ? { ...rule.measure } : {};
  delete m.tol;
  return describeRule({ ...rule, measure: m, mates_with: undefined }).measured;
};
const DESCRIBED_RULE_KEYS = ["id", "name", "select", "at_least", "measure", "specifics"];

/** diffRuleBodies(from, to) → [{ text, kind }], kind added | removed | changed |
 *  reordered | edges. Over every key of a rule; never throws; [] when equal. */
export function diffRuleBodies(from, to) {
  try {
    const A = normaliseRuleBody(from), B = normaliseRuleBody(to);
    const rulesOf = (b) => b.rules.filter((r) => isObj(r) && r.id != null);
    const a = rulesOf(A), b = rulesOf(B);
    const aBy = new Map(a.map((r) => [r.id, r])), bBy = new Map(b.map((r) => [r.id, r]));
    const out = [];
    const nameOf = (r) => str(r.name) || "Rule";
    for (const r of b) {
      if (aBy.has(r.id)) continue;
      const d = describeRule(r);
      out.push({ text: `+ ${d.name}  ${d.takes} · ${d.measured}`, kind: "added" });
    }
    for (const r of a) if (!bBy.has(r.id)) out.push({ text: `− ${nameOf(r)}`, kind: "removed" });
    for (const rb of b) {
      const ra = aBy.get(rb.id);
      if (!ra || stableJson(ra) === stableJson(rb)) continue;
      const name = nameOf(rb);
      const line = (text) => out.push({ text: `${name}  ${text}`, kind: "changed" });
      if (nameOf(ra) !== name) line(`name ${nameOf(ra)} → ${name}`);
      if (stableJson(ra.select) !== stableJson(rb.select)) line(`takes ${describeSelect(ra.select)} → ${describeSelect(rb.select)}`);
      const least = (r) => (isInt(r.at_least) ? r.at_least : 0);
      if (least(ra) !== least(rb)) line(`at least ${least(ra)} → ${least(rb)}`);
      const ma = isObj(ra.measure) ? ra.measure : {}, mb = isObj(rb.measure) ? rb.measure : {};
      const noTol = (m) => { const o = { ...m }; delete o.tol; return o; };
      if (stableJson(noTol(ma)) !== stableJson(noTol(mb))) line(`measured ${measureWords(ra)} → ${measureWords(rb)}`);
      const ta = isObj(ma.tol) ? ma.tol : {}, tb = isObj(mb.tol) ? mb.tol : {};
      for (const k of ALL_TOL_KEYS) {
        if ((ta[k] ?? null) !== (tb[k] ?? null)) line(`${ALL_TOL_WORDS[k]} ${ta[k] || "—"} → ${tb[k] || "—"}`);
      }
      if (str(ra.specifics) !== str(rb.specifics)) line("specifics changed");
      let other = 0;
      for (const k of new Set([...Object.keys(ra), ...Object.keys(rb)])) {
        if (DESCRIBED_RULE_KEYS.includes(k)) continue;
        if (stableJson(ra[k]) !== stableJson(rb[k])) other++;
      }
      for (const k of new Set([...Object.keys(ta), ...Object.keys(tb)])) {
        if (!ALL_TOL_KEYS.includes(k) && stableJson(ta[k]) !== stableJson(tb[k])) other++;
      }
      if (other) out.push({ text: `${name}: ${other} other ${other === 1 ? "setting" : "settings"} changed`, kind: "changed" });
    }
    // The order of the rules both hold (the later rule wins a hole two rules take, §3.6).
    const common = (list, other) => list.filter((r) => other.has(r.id)).map((r) => r.id);
    const oa = common(a, bBy), ob = common(b, aBy);
    if (oa.join("|") !== ob.join("|")) {
      out.push({ text: `Order: ${ob.map((id) => nameOf(bBy.get(id))).join(" before ")}`, kind: "reordered" });
    }
    const ea = describeEdges(A.edges), eb = describeEdges(B.edges);
    eb.forEach((row, i) => { if (ea[i].words !== row.words) out.push({ text: `${row.label}: ${ea[i].words} → ${row.words}`, kind: "edges" }); });
    const ba = A.edge_band || {}, bb = B.edge_band || {};
    for (const k of BAND_EDGES) {
      if ((ba[k] || "") !== (bb[k] || "")) out.push({ text: `Edge band on the ${k} edge: ${ba[k] || "—"} → ${bb[k] || "—"}`, kind: "edges" });
    }
    const fa = typeCoverFace(A), fb = typeCoverFace(B);
    if (fa !== fb) out.push({ text: `3D cover face ${coverFaceWords(fa)} → ${coverFaceWords(fb)}`, kind: "cover" });
    const ra = typeRecipe(A), rb = typeRecipe(B);
    if (ra !== rb) out.push({ text: `Recipe ${typeRecipeWords(ra)} → ${typeRecipeWords(rb)}`, kind: "recipe" });
    return out;
  } catch {
    return [];
  }
}

/** Two version bodies compared in words: the lines of the body's own settings
 *  (diffTemplateBodies), then one line per rule, or ["No differences."]. */
export function compareTemplateVersions(fromBody, toBody) {
  const lines = [
    ...diffTemplateBodies(fromBody, toBody).filter((l) => l !== "No differences."),
    ...diffLegacyRows(fromBody, toBody),
    ...diffRuleBodies(fromBody, toBody).map((l) => l.text),
  ];
  return lines.length ? lines : ["No differences."];
}

/** One row of the Base's measuring rules in today's form, in words. */
function legacyRowWords(key, row) {
  const r = isObj(row) ? row : {};
  const d = (v) => (isPos(Number(v)) ? `Ø${mm(Number(v))}` : "a hole");
  if (key === "pairs") {
    return `pair ${d(r.D)}${isPos(Number(r.cc)) ? ` c/c ${mm(Number(r.cc))}` : ""}${isObj(r.about) ? ` about ${d(r.about.D)}` : ""}${r.on === "face" ? " in a face" : ""}`;
  }
  if (key === "features") return `hole class ${d(r.D)}${str(r.name) ? ` ${str(r.name)}` : ""}`;
  const side = (x) => (isObj(x) ? d(x.D) : "a hole");
  return `relation ${str(r.label) || RELATION_LABEL} ${side(r.a)} to ${side(r.b)}${isPos(Number(r.within)) ? ` within ${mm(Number(r.within))}` : ""}`;
}

/** The body's keys diffTemplateBodies and diffRuleBodies leave unsaid, so that
 *  a Compare is over every key (§6): the Base's measuring rules in today's form
 *  (pairs, features, ctq: a row added or removed, a changed row as both) and
 *  the Base rules a body switches off. Lines of plain words. */
export function diffLegacyRows(fromBody, toBody) {
  const a = isObj(fromBody) ? fromBody : {}, b = isObj(toBody) ? toBody : {};
  const out = [];
  for (const key of ["pairs", "features", "ctq"]) {
    const la = Array.isArray(a[key]) ? a[key] : [], lb = Array.isArray(b[key]) ? b[key] : [];
    const left = la.map(stableJson);
    const added = [];
    for (const row of lb) {
      const i = left.indexOf(stableJson(row));
      if (i >= 0) left[i] = null; else added.push(row);
    }
    const removed = la.filter((_, i) => left[i] !== null);
    for (const row of added) out.push(`+ ${legacyRowWords(key, row)}`);
    for (const row of removed) out.push(`− ${legacyRowWords(key, row)}`);
    if (!added.length && !removed.length && stableJson(la) !== stableJson(lb)) out.push(`${key === "pairs" ? "Pairs" : key === "features" ? "Hole classes" : "Relations"} in another order`);
  }
  const offA = new Set(Array.isArray(a.off) ? a.off : []), offB = new Set(Array.isArray(b.off) ? b.off : []);
  const nameOf = (id) => {
    for (const body of [b, a]) for (const r of (Array.isArray(body.rules) ? body.rules : [])) if (isObj(r) && r.id === id && str(r.name)) return str(r.name);
    return null;
  };
  for (const id of offB) if (!offA.has(id)) out.push(`Base rule ${nameOf(id) || "(unnamed)"} switched off`);
  for (const id of offA) if (!offB.has(id)) out.push(`Base rule ${nameOf(id) || "(unnamed)"} switched on again`);
  return out;
}

/** A type's saved rules as its page reads them, composed on its Base as the
 *  engine does (compose_rules): a Base rule the type does not replace reads
 *  from "base"; a type rule with a Base rule's id stands in its place and
 *  overrides it; the type's other rules follow.
 *  → { rules: [{ name, takes, measured, specifics, id, from, overrides }], edges, edge_band: [{ edge, text }],
 *      cover_face: "inside" | "outside" | null, recipe: "<name>" | null }. cover_face is the type's own key
 *      (null = as the Base); recipe is the family recipe that draws the type's parts (null = the rules draw). */
export function describeRuleBody(body, baseBody) {
  const own = normaliseRuleBody(body);
  const baseRules = (isObj(baseBody) && Array.isArray(baseBody.rules) ? baseBody.rules : []).filter(isObj);
  const off = new Set(isObj(body) && Array.isArray(body.off) ? body.off : []);
  const byId = new Map(own.rules.filter(isObj).map((r) => [r.id, r]));
  const replaced = new Set();
  const rules = [];
  const row = (r, from, overrides) => ({ ...describeRule(r), id: r.id ?? null, from, overrides });
  for (const r of baseRules) {
    if (byId.has(r.id)) { rules.push(row(byId.get(r.id), "type", true)); replaced.add(r.id); }
    else if (!off.has(r.id)) rules.push(row(r, "base", false));
  }
  for (const r of own.rules) if (isObj(r) && !replaced.has(r.id)) rules.push(row(r, "type", false));
  const eb = own.edge_band || {};
  return { rules, edges: describeEdges(own.edges), edge_band: BAND_EDGES.filter((k) => eb[k]).map((k) => ({ edge: k, text: eb[k] })), cover_face: typeCoverFace(own), recipe: typeRecipe(own) };
}

// ---- The Effect column of the preview (§5.1) -------------------------------
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** ruleEffects(beforeRows, afterRows, rules) → per rule of the candidate render
 *  what the change did where that rule now speaks: an entry of the diff belongs
 *  to the rule its AFTER row names. `now` groups the rows that changed what they
 *  are measured as (a position printed from the other edge or face, a position
 *  that became a c/c) by the words of the after kind. `rules` the render's own
 *  rule rows [{ id, name, count, at_least, short }].
 *  → [{ id, name, now: [{ words, n }], tolerances, added, takes, at_least, short, datum_swaps, face_swaps, rekinded }]. */
export function ruleEffects(beforeRows, afterRows, rules) {
  const diff = diffDimensionLists(Array.isArray(beforeRows) ? beforeRows : [], Array.isArray(afterRows) ? afterRows : []);
  const list = (Array.isArray(rules) ? rules : []).filter((r) => isObj(r) && r.id != null);
  const swapped = new Set();
  for (const s of diff.swaps) { swapped.add(s.before); swapped.add(s.after); }
  const gone = diff.removed.filter((e) => !swapped.has(e.row)).map((e) => e.row);
  const usedGone = new Set();
  return list.map((r) => {
    const mine = (row) => isObj(row) && row.rule === r.id;
    const groups = new Map();
    const bump = (kind) => { const w = describeRowKind(kind, { composed: true }); groups.set(w, (groups.get(w) || 0) + 1); };
    let datum_swaps = 0, face_swaps = 0, rekinded = 0;
    for (const s of diff.swaps) {
      if (!mine(s.after)) continue;
      bump(s.to);
      if (POS_SWAP.pos_t.includes(s.to)) face_swaps++; else datum_swaps++;
    }
    let added = 0;
    for (const e of diff.added) {
      if (swapped.has(e.row) || !mine(e.row)) continue;
      // The same hole lost a row of another kind: it is measured another way now, not one row more.
      const was = isObj(e.row.at) ? gone.find((g) => !usedGone.has(g) && g.kind !== e.row.kind && isObj(g.at) && atEquals(g.at, e.row.at)) : null;
      if (was) { usedGone.add(was); bump(e.row.kind); rekinded++; } else added++;
    }
    const count = Number.isFinite(Number(r.count)) ? Number(r.count) : (Array.isArray(r.taken) ? r.taken.length : 0);
    return {
      id: r.id, name: str(r.name) || "Rule",
      now: [...groups].map(([words, n]) => ({ words, n })),
      tolerances: diff.tol_changed.filter((e) => mine(e.after)).length,
      added, takes: count, at_least: isInt(r.at_least) ? r.at_least : 0, short: r.short === true,
      // What `now` already says of the diff's own counts, so the rest of the diff is not said twice.
      datum_swaps, face_swaps, rekinded,
    };
  });
}

/** The row kinds a rule's measure sets on the features it takes. A groove rule
 *  (GROOVES contract A2) sets the groove section's rows: thickness and the
 *  offset tolerance the offset, width and depth their own. */
function kindsARuleSets(measure, groove = false) {
  const m = isObj(measure) ? measure : {};
  const kinds = new Set();
  if (groove) {
    const t = isObj(m.tol) ? m.tol : {};
    if (m.thickness || t.offset) kinds.add("groove_offset");
    if (t.width) kinds.add("groove_width");
    if (t.depth) kinds.add("groove_depth");
    return kinds;
  }
  if (m.across) for (const k of POS_SWAP.pos_x) kinds.add(k);
  if (m.up) for (const k of POS_SWAP.pos_y) kinds.add(k);
  if (m.thickness) for (const k of POS_SWAP.pos_t) kinds.add(k);
  if (isObj(m.cc)) kinds.add("cc");
  if (isObj(m.tol) && m.tol.dia) kinds.add("dia");
  if (isObj(m.tol) && m.tol.depth) kinds.add("depth");
  return kinds;
}
/** The row kinds whose TOLERANCE a rule's measure sets apart from their datum
 *  (DRAWING_CONTROLS §5 step 8): tol.pos every position row of the hole, tol.cc
 *  its c/c. The sidecar says where such a tolerance came from in tol_level. */
function tolKindsARuleSets(measure) {
  const t = isObj(measure) && isObj(measure.tol) ? measure.tol : {};
  const kinds = new Set();
  if (t.pos) for (const k of ["pos", ...POS_SWAP.pos_x, ...POS_SWAP.pos_y, ...POS_SWAP.pos_t]) kinds.add(k);
  if (t.cc) kinds.add("cc");
  return kinds;
}

/** shadowedBy(afterRows, rules) → [{ rule_id, rule, at, kind, text }]: what the
 *  drawing keeps (§5.1 "kept by this drawing"). A row the drawing's own override
 *  set (level "drawing") on a hole a rule takes, of a kind that rule sets: the
 *  rule has no effect there. A position or c/c row whose TOLERANCE the drawing
 *  set (tol_level "drawing", step 8) is kept where the rule sets tol.pos / tol.cc. `rules` [{ id, name, taken: feature ids, measure,
 *  feature? ("groove": the engine's word for a groove rule) }]. */
export function shadowedBy(afterRows, rules) {
  const out = [];
  const list = (Array.isArray(rules) ? rules : []).filter((r) => isObj(r) && Array.isArray(r.taken));
  for (const row of Array.isArray(afterRows) ? afterRows : []) {
    if (!isObj(row) || (row.level !== "drawing" && row.tol_level !== "drawing")) continue;
    // The later rule wins a hole two rules take: it is the one the drawing stands in for.
    for (let i = list.length - 1; i >= 0; i--) {
      const r = list[i];
      const groove = r.feature === "groove" || isGrooveRule(r);
      if (!r.taken.includes(row.feature)) continue;
      const byDatum = row.level === "drawing" && kindsARuleSets(r.measure, groove).has(row.kind);
      const byTol = !groove && row.tol_level === "drawing" && tolKindsARuleSets(r.measure).has(row.kind);
      if (!byDatum && !byTol) continue;
      const where = describeAt(row.at);
      const words = describeRowKind(row.kind, { composed: true });
      const value = row.text != null && String(row.text) !== "" ? String(row.text) : mm(Number(row.value));
      out.push({
        rule_id: r.id ?? null, rule: str(r.name) || "Rule", at: isObj(row.at) ? row.at : null, kind: String(row.kind),
        text: `${where ? `${where} · ` : ""}${words === "Ø" ? value : `${words} ${value}`}`,
      });
      break;
    }
  }
  return out;
}

/** effectWords(facts) → [{ text, tone: "" | "warn" | "muted", title? }]: the
 *  Effect cell of one preview row, in a fixed order. A named failure stands
 *  alone; "No difference" is followed only by what the drawing keeps. */
export function effectWords({
  verdict, failure, noDifference, effects, diffHead, moved, sheets, baseDefault, unmatchedNew, wallFlags, shadowed, shallBe, sheetsIdentical, cover,
} = {}) {
  if (verdict === "failure") return [{ text: str(failure) || "Not drawn", tone: "warn" }];
  const kept = (Array.isArray(shadowed) ? shadowed : []).filter(isObj);
  const keptSeg = kept.length
    ? [{ text: `kept by this drawing ${kept.length}`, tone: "", title: kept.map((s) => String(s.text || "")).filter(Boolean).join("; ") }]
    : [];
  if (noDifference === true) return [{ text: "No difference", tone: "muted" }, ...keptSeg];
  const out = [];
  // The 3D cover switched (previewSummary's words): the one change a cover-only Base change makes.
  if (str(cover)) out.push({ text: str(cover), tone: "" });
  const rules = (Array.isArray(effects) ? effects : []).filter(isObj);
  for (const r of rules) {
    for (const g of Array.isArray(r.now) ? r.now : []) if (g && g.n > 0) out.push({ text: `${r.name}: ${g.n} now ${g.words}`, tone: "" });
    if (r.takes === 0) out.push({ text: `${r.name}: takes 0`, tone: r.at_least > 0 ? "warn" : "" });
    else if (r.short === true) out.push({ text: `${r.name}: takes ${r.takes}, at least ${r.at_least}`, tone: "warn" });
  }
  for (const f of Array.isArray(shallBe) ? shallBe : []) {
    const text = str(f);
    if (text) out.push({ text, tone: "warn" });
  }
  // The rest of the diff: the compare strip's head without its row count and without what counts nothing.
  (Array.isArray(diffHead) ? diffHead : []).forEach((h, i) => {
    if (i === 0 || !isObj(h) || !str(h.text) || /^0 /.test(h.text)) return;
    out.push({ text: h.text, tone: h.warn ? "warn" : "" });
  });
  if (Number(moved) > 0) out.push({ text: `${Number(moved)} moved`, tone: "" });
  if (isObj(sheets) && isNum(sheets.before) && isNum(sheets.after) && sheets.before !== sheets.after) {
    out.push({ text: `${sheets.before} → ${sheets.after} sheets`, tone: "" });
  }
  if (sheetsIdentical === false && !out.length) out.push({ text: "Sheet layout differs", tone: "" });
  if (Number(baseDefault) > 0) out.push({ text: `base default ${Number(baseDefault)}`, tone: "" });
  if (Number(unmatchedNew) > 0) out.push({ text: `${Number(unmatchedNew)} unmatched`, tone: "warn" });
  if (isObj(wallFlags) && isNum(wallFlags.before) && isNum(wallFlags.after) && wallFlags.after > wallFlags.before) {
    out.push({ text: `+${wallFlags.after - wallFlags.before} wall flags`, tone: "warn" });
  }
  return [...out, ...keptSeg];
}

/** Does what was drawn differ from what the catch said, on one part: a rule
 *  whose drawn count is not its caught count. False when the part is not in the
 *  catch (nothing to compare with). `summaryRules` [{ id, count }], `caughtPart`
 *  one part of a catch output. */
export function catchDiffers(summaryRules, caughtPart) {
  const caught = catchCounts(caughtPart);
  if (!caught) return false;
  for (const r of Array.isArray(summaryRules) ? summaryRules : []) {
    if (!isObj(r) || r.id == null || !(r.id in caught)) continue;
    if (isNum(Number(r.count)) && Number(r.count) !== caught[r.id]) return true;
  }
  return false;
}

// ---- A change to the Base (§5.5) -------------------------------------------
const ruleIdsOf = (body) => (isObj(body) && Array.isArray(body.rules) ? body.rules : []).filter(isObj).map((r) => r.id);

/** A type rule that stands in for a Base rule the change removes (same id).
 *  `typeBodies` [{ part_type_id, name, body }]. → [{ part_type_id, type, rule_id, rule }]. */
export function overridesOfRemovedBaseRules(baseBefore, baseAfter, typeBodies) {
  const after = new Set(ruleIdsOf(baseAfter));
  const removed = new Set(ruleIdsOf(baseBefore).filter((id) => !after.has(id)));
  const out = [];
  if (!removed.size) return out;
  for (const t of Array.isArray(typeBodies) ? typeBodies : []) {
    if (!isObj(t)) continue;
    for (const r of (isObj(t.body) && Array.isArray(t.body.rules) ? t.body.rules : [])) {
      if (isObj(r) && removed.has(r.id)) out.push({ part_type_id: t.part_type_id ?? null, type: str(t.name) || "Type", rule_id: r.id, rule: str(r.name) || "Rule" });
    }
  }
  return out;
}

/** A rule body without the rules named: → { body (a copy), dropped: how many went }.
 *  The one place an override of a removed Base rule leaves a type's body: the
 *  preview draws the type with it and Save's fan-out writes it, so what is
 *  saved is what was rendered. */
export function withoutRules(body, ruleIds) {
  const out = clone(isObj(body) ? body : {});
  const gone = ruleIds instanceof Set ? ruleIds : new Set(Array.isArray(ruleIds) ? ruleIds : []);
  let dropped = 0;
  if (gone.size && Array.isArray(out.rules)) {
    const keep = out.rules.filter((r) => !(isObj(r) && gone.has(r.id)));
    dropped = out.rules.length - keep.length;
    out.rules = keep;
  }
  return { body: out, dropped };
}

/** The fan-out of a Base Save: the next version of every type that HAS a
 *  version, its body unchanged (minus the overrides dropped), its note
 *  "Base v3 → v4". A type without a version gets nothing: it has no rule set
 *  to pin a Base. `types` [{ part_type_id, name, title, current: { id, version, body } | null }],
 *  `drop` [{ part_type_id, rule_id }], baseFrom / baseTo the version numbers. */
export function fanOutPlan({ baseFrom, baseTo, types, drop } = {}) {
  const dropOf = new Map();
  for (const d of Array.isArray(drop) ? drop : []) {
    if (!isObj(d) || !d.part_type_id || !d.rule_id) continue;
    if (!dropOf.has(d.part_type_id)) dropOf.set(d.part_type_id, new Set());
    dropOf.get(d.part_type_id).add(d.rule_id);
  }
  const out = [];
  for (const t of Array.isArray(types) ? types : []) {
    if (!isObj(t) || !isObj(t.current) || !t.current.id) continue;
    const { body, dropped } = withoutRules(t.current.body, dropOf.get(t.part_type_id) || []);
    out.push({
      part_type_id: t.part_type_id, name: t.name, title: t.title ?? null,
      from: { id: t.current.id, version: t.current.version },
      version: (Number(t.current.version) || 0) + 1, body,
      note: `Base v${baseFrom} → v${baseTo}${dropped ? ` · ${plural(dropped, "override")} dropped` : ""}`,
    });
  }
  return out;
}

// ---- Today's rule forms read into rules (§9 M3) ----------------------------
/** A short stable id out of a rule's content: the same input gives the same id. */
function contentId(v) {
  const text = stableJson(v);
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + c, 0x85ebca6b) >>> 0;
    h2 = (h2 ^ (h2 >>> 13)) >>> 0;
  }
  return ruleIdFrom((h1.toString(36) + h2.toString(36)).padEnd(12, "0"));
}

/**
 * legacyToRules(src, { sides }) → { ops, dropped: [{ what, why }] }.
 * `src` a drawing's patch or a legacy per-part spec body (features, pairs, ctq,
 * datums, edge_names, edge_band). `sides` the model side → edge word of the part
 * it was written for ({ x_min: "front", x_max: "rear", y_min: "bottom", y_max:
 * "top" }, as sidesFromEdges gives it), or absent. One to one and class-wide
 * (§9 M3): each row becomes one rule that says what the row said, for every
 * hole of its class; nothing is bound to a place the row did not name. What a
 * rule cannot say is listed, never guessed:
 *   - whether a hole class is drilled in a face or into an edge is decided by
 *     the part's thickness axis (the model letter no edge word lies on), never
 *     by the letter Z; without the part's edges every class row is listed;
 *   - a datum x / y is the part's first / second in-plane model axis, as the
 *     engine reads it; the band near the far edge lies at the edge that is NOT
 *     the up datum;
 *   - a pair about another hole is no rule yet; a pair that does not say
 *     `on: face` also pairs holes in an edge, which the face rule does not;
 *   - every key of a row, and every key of the source, that no rule says.
 * Every op holds against checkRuleOp and applies on emptyRuleBody().
 * `trace` (phase 8, stripForType): each op and each dropped entry also names
 * the source entry it was read from (`from`: "pairs[0]", "features[2]",
 * "datums.y_from_top_within", "edge_band.x_min", a key) and each op its words
 * (`what`); a row said twice names the rule it repeats (`twice_of`). Without
 * it the answer is exactly as before.
 */
export function legacyToRules(src, { sides, trace = false } = {}) {
  const s = isObj(src) ? src : {};
  const ops = [], dropped = [];
  let at = null;   // the source entry being read (trace only)
  const drop = (what, why, extra) => dropped.push({ what: String(what), why: String(why), ...(trace ? { from: at, ...(extra || {}) } : {}) });
  const push = (op, what) => ops.push(trace ? { ...op, from: at, what: String(what) } : op);
  const wordOf = (side) => (isObj(sides) && BAND_EDGES.includes(sides[side]) ? sides[side] : null);
  const NO_SIDES = "edges not known for this part";
  const others = (keys, known) => keys.filter((k) => !known.includes(k)).length;
  // The part's frame out of its edges: the two in-plane model letters in model order, and the thickness letter.
  const frame = (() => {
    if (!isObj(sides)) return null;
    const letterOf = (word) => { const k = Object.keys(sides).find((x) => sides[x] === word && /^[xyz]_(min|max)$/.test(x)); return k ? k[0] : null; };
    const across = letterOf("front"), up = letterOf("bottom");
    if (!across || !up || across === up || letterOf("rear") !== across || letterOf("top") !== up) return null;
    return { ip: ["x", "y", "z"].filter((l) => l === across || l === up), thickness: ["x", "y", "z"].find((l) => l !== across && l !== up) };
  })();
  const seen = new Set();
  const addRule = (rule, what) => {
    const id = contentId(rule);
    const full = normaliseRule({ id, ...rule });
    if (!id || seen.has(id)) { if (id) drop(what, "said twice", { twice_of: id }); return; }
    if (checkRule(full).length) { drop(what, "not a rule the type can hold"); return; }
    seen.add(id);
    push({ op: "add_rule", rule: full }, what);
  };
  const dia = (D) => `Ø${mm(Number(D))}`;

  // Pair rows: any hole Ø D in a face, c/c up, pairs, can be.
  for (const [pi, p] of (Array.isArray(s.pairs) ? s.pairs : []).entries()) {
    at = `pairs[${pi}]`;
    if (!isObj(p) || !isPos(Number(p.D)) || !isPos(Number(p.cc))) { drop("a pair row", "not read"); continue; }
    const what = `${dia(p.D)} c/c ${mm(Number(p.cc))}`;
    // "Two holes about a third" is another thing than "every such pair": a wider rule would be a guess.
    if (p.about !== undefined && p.about !== null) {
      drop(`${what} about ${isObj(p.about) && isPos(Number(p.about.D)) ? dia(p.about.D) : "another hole"}`, "a pair about another hole is not a rule yet");
      continue;
    }
    if (p.on !== undefined && p.on !== null && p.on !== "face") { drop(what, "not read"); continue; }
    const extra = others(Object.keys(p), ["D", "cc", "on", "about"]);
    if (extra) drop(`${what}: ${plural(extra, "other setting")}`, "not read");
    addRule({
      name: what, at_least: 0,
      select: [{ t: "dia", D: Number(p.D) }, { t: "drilled", v: "face" }],
      measure: { cc: { dir: "up", pitch: Number(p.cc), must: "can" } },
    }, what);
    // A row that does not say "in a face" also pairs holes in an edge today.
    if (p.on !== "face") drop(`${what} in an edge`, "the rule pairs holes in a face only");
  }

  // Hole classes: Ø D drilled in a face (along the thickness) or into an edge (else), with the callout name and tolerances.
  for (const [fi, f] of (Array.isArray(s.features) ? s.features : []).entries()) {
    at = `features[${fi}]`;
    if (!isObj(f) || !isPos(Number(f.D))) { drop("a hole class", "not read"); continue; }
    const axis = String(f.axis || "").toLowerCase();
    const what = `${dia(f.D)} holes${str(f.name) ? ` "${str(f.name)}"` : ""}`;
    if (f.only_at !== undefined) { drop(what, "one hole by coordinate"); continue; }
    const measure = {};
    if (str(f.name)) measure.callout = str(f.name).slice(0, NAME_MAX);
    const tol = {};
    for (const [k, from] of [["dia", "dia_tol"], ["depth", "depth_tol"]]) {
      if (f[from] === undefined || f[from] === null || f[from] === "") continue;
      if (parseTolerance(f[from]).ok) tol[k] = f[from]; else drop(`${what}: ${TOL_WORDS[k]} tolerance`, "not read");
    }
    if (Object.keys(tol).length) measure.tol = tol;
    const extra = others(Object.keys(f), ["D", "axis", "name", "dia_tol", "depth_tol"]);
    if (extra) drop(`${what}: ${plural(extra, "other setting")}`, "not read");
    if (!Object.keys(measure).length) { drop(what, "nothing a rule says"); continue; }
    if (!["x", "y", "z"].includes(axis)) { drop(what, "not read"); continue; }
    // Face or edge is the part's thickness axis, which only its edges tell.
    if (!frame) { drop(what, NO_SIDES); continue; }
    const label = str(f.name) ? str(f.name).charAt(0).toUpperCase() + str(f.name).slice(1) : dia(f.D);
    if (axis === frame.thickness) {
      addRule({ name: label.slice(0, NAME_MAX), at_least: 0, select: [{ t: "dia", D: Number(f.D) }, { t: "drilled", v: "face" }], measure }, what);
      continue;
    }
    // A hole along an in-plane axis opens in one of the two edges across it: one rule per edge, by the edge's word.
    const words = [wordOf(`${axis}_min`), wordOf(`${axis}_max`)];
    if (!words[0] || !words[1]) { drop(what, NO_SIDES); continue; }
    for (const w of words) {
      addRule({
        name: `${label}, ${w} edge`.slice(0, NAME_MAX), at_least: 0,
        select: [{ t: "dia", D: Number(f.D) }, { t: "drilled", v: "edge", edge: w }], measure: clone(measure),
      }, `${what}, ${w} edge`);
    }
  }

  // Datums: the band near the far edge; a datum side by the word of that edge; the inside face is found per part.
  const d = isObj(s.datums) ? s.datums : {};
  // x / y of a patch are the part's first / second in-plane MODEL axis (the engine's reading), whatever their letters.
  const datumSide = (k, end) => (frame ? `${frame.ip[k === "x" ? 0 : 1]}_${end}` : null);
  const measureFrom = (w) => (ACROSS_EDGES.includes(w) ? { across: w } : { up: w });
  for (const k of Object.keys(d)) {
    at = `datums.${k}`;
    if (k === "y_from_top_within") {
      const n = Number(d[k]);
      if (!(n > 0)) continue;
      // The band lies at the edge that is NOT the up datum, and its holes are measured from that edge.
      if (d.y !== undefined && d.y !== null && d.y !== "min" && d.y !== "max") { drop(`holes within ${mm(n)} of the far edge`, "not read"); continue; }
      const side = datumSide("y", d.y === "max" ? "min" : "max");
      const far = (side ? wordOf(side) : null) ?? (!frame && d.y !== "max" ? "top" : null);
      if (!far) { drop(`holes within ${mm(n)} of the far edge`, NO_SIDES); continue; }
      addRule({
        name: `Within ${mm(n)} of the ${far} edge`, at_least: 0,
        select: [{ t: "drilled", v: "face" }, { t: "place", edge: far, op: "within", v: n }],
        measure: measureFrom(far),
      }, `holes within ${mm(n)} of the ${far} edge`);
    } else if (k === "inside_face") drop("the inside face", "found per part");
    else if (k === "x" || k === "y") {
      const what = `the ${k === "x" ? "across" : "up"} datum`;
      if (d[k] !== "min" && d[k] !== "max") { drop(what, "not read"); continue; }
      const side = datumSide(k, d[k]);
      const w = side ? wordOf(side) : null;
      if (!w) { drop(what, NO_SIDES); continue; }
      // Front and bottom are where a rule measures from when it says nothing: only the other edge needs a rule.
      if (w === "front" || w === "bottom") continue;
      addRule({ name: `From the ${w} edge`, at_least: 0, select: [{ t: "drilled", v: "face" }], measure: measureFrom(w) }, what);
    } else drop("a datum setting", "not read");
  }

  // CTQ rows: a relation in height between two classes, each by its column.
  const colTerm = (c) => (c === "rearmost" ? { t: "column", edge: "rear", rank: 1 } : c === "frontmost" ? { t: "column", edge: "front", rank: 1 } : null);
  for (const [ci, c] of (Array.isArray(s.ctq) ? s.ctq : []).entries()) {
    at = `ctq[${ci}]`;
    const a = isObj(c) && isObj(c.a) ? c.a : null, b = isObj(c) && isObj(c.b) ? c.b : null;
    const label = str(c && c.label) || RELATION_LABEL;
    if (!a || !b || !isPos(Number(a.D)) || !isPos(Number(b.D)) || !isPos(Number(c.within))) { drop(`${label} row`, "not read"); continue; }
    const sel = (x) => {
      const terms = [{ t: "dia", D: Number(x.D) }];
      if (x.column !== undefined) { const t = colTerm(x.column); if (!t) return null; terms.push(t); }
      return terms;
    };
    const sa = sel(a), sb = sel(b);
    const what = `${label} ${dia(a.D)} to ${dia(b.D)}`;
    if (!sa || !sb) { drop(what, "not read"); continue; }
    const extra = others(Object.keys(c), ["a", "b", "within", "label"]) + others(Object.keys(a), ["D", "column"]) + others(Object.keys(b), ["D", "column"]);
    if (extra) drop(`${what}: ${plural(extra, "other setting")}`, "not read");
    addRule({
      name: what.slice(0, NAME_MAX), at_least: 0, select: sa,
      measure: { relation: { to: sb, within: Number(c.within), dir: "up", label: label.slice(0, NAME_MAX) } },
    }, what);
  }

  // Edge names: a type names an edge by its word, never by a text of its own.
  at = "edge_names";
  if (isObj(s.edge_names) && Object.keys(s.edge_names).length) drop("edge names", "an edge is named by its word");

  // Edge bands: by model side in a patch, by the edge's word in a type.
  const eb = isObj(s.edge_band) ? s.edge_band : {};
  for (const side of Object.keys(eb).sort()) {
    at = `edge_band.${side}`;
    const text = str(eb[side]);
    if (!text) continue;
    const what = `edge band ${text}`;
    if (BAND_EDGES.includes(side)) { push({ op: "set_edge_band", edge: side, text: text.slice(0, NAME_MAX) }, what); continue; }
    if (!/^[xyz]_(min|max)$/.test(side) || (frame && side[0] === frame.thickness)) { drop(what, "not on an edge a type names"); continue; }
    const w = wordOf(side);
    if (!w) { drop(what, NO_SIDES); continue; }
    push({ op: "set_edge_band", edge: w, text: text.slice(0, NAME_MAX) }, what);
  }

  // Everything else the source holds: each key that is not a rule above and not the sheet's own bookkeeping is listed.
  const READ = ["features", "pairs", "ctq", "datums", "edge_names", "edge_band"];
  const BOOKKEEPING = ["v", "base", "_note", "title", "subtitle", "set_name", "group", "drawing_number", "issue", "change", "designed_by", "owner", "date", "parts", "template"];
  const isPatch = s.base !== undefined || s.v !== undefined;
  const sizeOf = (v) => (Array.isArray(v) ? v.length
    : isObj(v) ? (["set", "add", "remove"].some((x) => x in v)
      ? ["set", "add", "remove"].reduce((t, x) => t + (Array.isArray(v[x]) ? v[x].length : isObj(v[x]) ? Object.keys(v[x]).length : 0), 0)
      : Object.keys(v).length)
    : v === undefined || v === null || v === "" ? 0 : 1);
  let unknown = 0;
  for (const k of Object.keys(s)) {
    if (READ.includes(k) || BOOKKEEPING.includes(k)) continue;
    at = k;
    const n = sizeOf(s[k]);
    if (!n) continue;
    if (k === "overrides") drop(`${plural(n, "override")} of the drawing`, "stays on the drawing");
    else if (k === "views") drop(`${n} view settings of the drawing`, "stays on the drawing");
    else if (k === "sheets") drop(`${n} sheet settings of the drawing`, "stays on the drawing");
    else if (k === "tolerances") drop(plural(n, "tolerance line"), isPatch ? "stays on the drawing" : "set on the Base");
    else if (k === "tables") drop(plural(n, "variant table"), "not read");
    else if (k === "plan") drop(plural(n, "sheet plan setting"), "not read");
    else unknown++;
  }
  at = null;
  if (unknown) drop(plural(unknown, "other setting"), "not read");
  return { ops, dropped };
}

/**
 * stripForType(patch, typeBody, { sides }) → { patch, stripped: [{ path, rule_id, words }] }
 * (DRAWING_TEMPLATES phase 8, decision D2). When a drawing crosses onto a part
 * type's rule set, its carried patch loses what the type now says: an entry of
 * the patch is removed only when legacyToRules reads it, as a whole, into
 * rules the type already holds — `add_rule` a rule of the same id and equal
 * content, `set_edge_band` the same band on that edge word — and nothing of the
 * entry was left unsaid (a dropped part keeps it). Everything else stays: the
 * drawing's own wins (decision 9), so a strip never changes a sheet by losing an
 * override. `sides` unknown → nothing is stripped. Pure and idempotent.
 * `baseBody` (the Base version the type pins): the type is read composed on it,
 * as describeRuleBody and the engine compose it — a Base rule the type neither
 * replaces nor switches `off` is a rule the type says too.
 */
export function stripForType(patch, typeBody, { sides, baseBody } = {}) {
  const src = isObj(patch) ? patch : {};
  const out = clone(src) || {};
  if (!isObj(patch) || !sidesFromEdges(Object.fromEntries(Object.entries(isObj(sides) ? sides : {}).map(([k, v]) => [v, k])))) return { patch: out, stripped: [] };
  const read = legacyToRules(src, { sides, trace: true });
  const body = normaliseRuleBody(typeBody);
  const off = new Set(isObj(typeBody) && Array.isArray(typeBody.off) ? typeBody.off : []);
  const inherited = (isObj(baseBody) && Array.isArray(baseBody.rules) ? baseBody.rules : []).filter((r) => isObj(r) && !off.has(r.id));
  const ruleById = new Map([...inherited.map((r) => [r.id, r]), ...body.rules.filter(isObj).map((r) => [r.id, r])]);
  const inType = (op) => {
    if (op.op === "add_rule") {
      const have = ruleById.get(op.rule.id);
      return !!have && stableJson(normaliseRule(have)) === stableJson(normaliseRule(op.rule));
    }
    if (op.op === "set_edge_band") return isObj(body.edge_band) && body.edge_band[op.edge] === op.text;
    return false;
  };
  const byFrom = new Map();
  const entry = (from) => { if (!byFrom.has(from)) byFrom.set(from, { ops: [], dropped: [] }); return byFrom.get(from); };
  for (const op of read.ops) if (op.from) entry(op.from).ops.push(op);
  for (const d of read.dropped) if (d.from) entry(d.from).dropped.push(d);
  const said = (from) => {
    const e = byFrom.get(from);
    if (!e) return false;
    // A row said twice is said by the type when the rule it repeats is there; any other drop keeps the row.
    if (e.dropped.some((d) => !(d.twice_of && ruleById.has(d.twice_of)))) return false;
    if (!e.ops.length && !e.dropped.length) return false;
    return e.ops.every(inType);
  };
  const strip = [...byFrom.keys()].filter(said);
  // The y datum decides which edge the far band lies at: it goes only with the band (or when there is none).
  const keepY = (f) => f === "datums.y" && isObj(src.datums) && src.datums.y_from_top_within !== undefined && !strip.includes("datums.y_from_top_within");
  const go = strip.filter((f) => !keepY(f));
  const stripped = [];
  const arrays = new Map();
  for (const from of go) {
    const e = byFrom.get(from);
    const rule = e.ops.find((o) => o.op === "add_rule");
    const band = e.ops.find((o) => o.op === "set_edge_band");
    const twice = e.dropped.find((d) => d.twice_of);
    stripped.push({
      path: from, rule_id: rule ? rule.rule.id : twice ? twice.twice_of : null,
      words: rule ? rule.rule.name : band ? `Edge band on the ${band.edge} edge: ${band.text}` : String(twice ? twice.what : from),
    });
    const m = /^(pairs|features|ctq)\[(\d+)\]$/.exec(from);
    if (m) { if (!arrays.has(m[1])) arrays.set(m[1], []); arrays.get(m[1]).push(Number(m[2])); continue; }
    const k = /^(datums|edge_band)\.(.+)$/.exec(from);
    if (k && isObj(out[k[1]])) delete out[k[1]][k[2]];
  }
  for (const [key, idx] of arrays) {
    if (!Array.isArray(out[key])) continue;
    const gone = new Set(idx);
    out[key] = out[key].filter((_, i) => !gone.has(i));
  }
  return { patch: out, stripped };
}

/** The model side → edge word of one part, from the `edges` a render's summary
 *  holds ({ front: "x_min", rear: "x_max", bottom: "y_min", top: "y_max",
 *  inside: "z_max" }): what legacyToRules reads a patch's sides with. The part
 *  need not lie in XY: front / rear share one model letter, bottom / top
 *  another, and the third is its thickness (a part modelled upright reads
 *  bottom: "z_min"). Null when the four are not all there, when they do not
 *  make such a frame, or when `inside` names another letter than the third. */
export function sidesFromEdges(edges) {
  if (!isObj(edges)) return null;
  const out = {};
  for (const w of BAND_EDGES) {
    const side = str(edges[w]);
    if (!/^[xyz]_(min|max)$/.test(side) || out[side]) return null;
    out[side] = w;
  }
  const letter = (w) => str(edges[w])[0];
  const across = letter("front"), up = letter("bottom");
  if (across === up || letter("rear") !== across || letter("top") !== up) return null;
  const thickness = ["x", "y", "z"].find((l) => l !== across && l !== up);
  for (const w of ["inside", "outside"]) {
    const side = str(edges[w]);
    if (side && !new RegExp(`^${thickness}_(min|max)$`).test(side)) return null;
  }
  return out;
}
