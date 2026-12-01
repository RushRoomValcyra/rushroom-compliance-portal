// Ask on Drawing Templates (DRAWING_TEMPLATES phase 7 = Drawing Controls step 9;
// docs/ASK_THREAD.md §7; STEP 9 contract, owner decisions Q19-Q26).
//
// The pure part, read by portal-ai (proposeDrawingRule, suggestPartTypes) and
// by the tests. No I/O, no Deno, no fetch. The page does not load this file:
// what it shows of a proposal comes from the server's answer and from
// template-rules-core (describeRule, probeCounts).
//
//   - the refusal list of the sandbox Ask (a closed list, never value_in_spec);
//   - the census: the type's hole groups, one line each, at most 40, never cut;
//   - the millimetre guard: every length the model puts in a rule must be a
//     value of a marked hole as the server read it, a figure of the engine's
//     candidates, or a number the engineer typed (never one of the replies); a figure in the rule's
//     words (name, callout, relation label, specifics, mates_with) as well;
//   - the answer's JSON schema and the shaping of what the model answered;
//   - suggestPartTypes' schema and the check of its answer against the enum.
import {
  PLACE_AT_TOL, DRILLED, describeTerm, describeRule, checkRule, normaliseRule, mm, EDGE_WORDS,
} from "./template-rules-core.mjs";

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const str = (v) => (typeof v === "string" ? v.trim() : "");

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
/** Why the sandbox Ask proposes nothing (D12). A closed list: the schema's enum. */
export const SANDBOX_REFUSAL_CATEGORIES = Object.freeze([
  "not_a_hole_value", "house_style", "needs_code", "ambiguous", "across_cc", "shall_and_up",
]);
/** The census is refused above this many lines (Q20). */
export const CENSUS_MAX_LINES = 40;
/** suggestPartTypes reads at most this many parts per call (Q25). */
export const SUGGEST_MAX_PARTS = 60;
/** The one op the Ask proposes (Q23); set_rule is refused, none proposes nothing. */
export const ASK_RULE_OPS = Object.freeze(["add_rule", "set_rule", "none"]);
/** The keys of a rule the model may fill. Never id, level or scope: the server mints the id. */
export const ASK_RULE_KEYS = Object.freeze(["name", "specifics", "mates_with", "select", "at_least", "measure"]);
/** The sandbox Ask's 4xx sentences and refusal details. */
export const SANDBOX_ASK_SENTENCES = Object.freeze({
  base: "A Base change has no Ask: a rule is asked on a type's sandbox",
  put_forward: "The sandbox is put forward; take it back to the sandbox to ask",
  closed_state: "The sandbox is no longer in play",
  open_elsewhere: "This sandbox has an open conversation",
  moved: "The sandbox changed; the conversation is closed",
  no_catch: "The catch has not run on this sandbox yet; wait for it",
  mark_unread: "A marked hole has not been read by a catch yet; wait for the catch",
  set_rule: "changing a rule from the Ask is not built; edit the rule's row",
  unreadable_rule: "The proposed rule could not be read",
  not_added: "Add takes the one rule of the newest answer",
  no_types: "There is no part type to suggest",
});
/** "the parts of this type hold n hole groups, more than 40; mark fewer holes or narrow the sentence" */
export const censusRefusal = (n) => `the parts of this type hold ${n} hole groups, more than ${CENSUS_MAX_LINES}; mark fewer holes or narrow the sentence`;
/** The refusal detail of a figure the guard does not find. */
export const notAHoleValue = (fig, where) => `${mm(fig)} (${where}) is not a value of a marked hole, a figure of the candidates or a number the engineer typed`;

// ---------------------------------------------------------------------------
// The census (Q20): the type's holes folded into hole groups
// ---------------------------------------------------------------------------
const near = (f, a, b) => (isNum(f?.[a]) && isNum(f?.[b]) ? (f[a] <= f[b] ? a : b) : isNum(f?.[a]) ? a : isNum(f?.[b]) ? b : null);
const roundD = (d) => (isNum(d) ? Math.round(d * 10) / 10 : null);

/** The group a hole record belongs to: Ø (0.1), drilled (and its edge), through or blind, the edges it lies nearer. */
export function holeGroup(h) {
  if (!isObj(h)) return null;
  const f = isObj(h.from) ? h.from : {};
  return {
    D: roundD(h.D),
    drilled: DRILLED.includes(h.drilled) ? h.drilled : "neither",
    edge: h.drilled === "edge" && EDGE_WORDS.includes(h.edge) ? h.edge : null,
    through: h.through === true || h.drilled === "through",
    across: near(f, "front", "rear"),
    up: near(f, "bottom", "top"),
  };
}
const groupKey = (g) => [g.D, g.drilled, g.edge || "", g.through ? "t" : "b", g.across || "", g.up || ""].join("|");

/** One census line in words: "Ø5 · in the inside face · blind · nearer the front and bottom edges". */
export function groupWords(g) {
  const out = [`Ø${mm(g.D)}`, describeTerm({ t: "drilled", v: g.drilled, ...(g.edge ? { edge: g.edge } : {}) })];
  if (g.drilled !== "through") out.push(g.through ? "through" : "blind");
  const edges = [g.across, g.up].filter(Boolean);
  if (edges.length) out.push(`nearer the ${edges.join(" and ")} edge${edges.length > 1 ? "s" : ""}`);
  return out.join(" · ");
}

/** parts: the catch's parts ({ key, status, holes }), in the order to report them; labels: key → "RR-1".
 *  → { lines: [{ group, words, counts: { key: n } }], parts: [{ key, label, read }], refused: sentence | null }.
 *  Every part is counted on every line (0 included); a part the catch could not read is listed as unread.
 *  More than CENSUS_MAX_LINES lines is refused, never cut or sampled. */
export function censusOf(parts, labels = {}) {
  const list = (Array.isArray(parts) ? parts : []).filter((p) => isObj(p) && p.key != null);
  const groups = new Map();
  for (const p of list) {
    if (p.status !== "ok" || !Array.isArray(p.holes)) continue;
    for (const h of p.holes) {
      const g = holeGroup(h);
      if (!g || g.D == null) continue;
      const k = groupKey(g);
      if (!groups.has(k)) groups.set(k, { group: g, counts: {} });
      const line = groups.get(k);
      line.counts[p.key] = (line.counts[p.key] || 0) + 1;
    }
  }
  const keys = list.map((p) => p.key);
  const lines = [...groups.values()]
    .map((l) => ({ group: l.group, words: groupWords(l.group), counts: Object.fromEntries(keys.map((k) => [k, l.counts[k] || 0])) }))
    .sort((a, b) => (a.group.D - b.group.D) || a.words.localeCompare(b.words));
  return {
    lines,
    parts: list.map((p) => ({ key: p.key, label: labels[p.key] ?? String(p.key), read: p.status === "ok" })),
    refused: lines.length > CENSUS_MAX_LINES ? censusRefusal(lines.length) : null,
  };
}

/** The census as the model reads it: one line per group, the count on each part by its label. */
export function censusText(census) {
  if (!census || !Array.isArray(census.lines)) return "CENSUS: none";
  const unread = census.parts.filter((p) => !p.read).map((p) => p.label);
  const head = `CENSUS (${census.lines.length} hole groups over ${census.parts.length} parts of the type${unread.length ? `; not read: ${unread.join(", ")}` : ""}):`;
  const body = census.lines.map((l) => `- ${l.words} · ${census.parts.filter((p) => p.read).map((p) => `${p.label} ${l.counts[p.key]}`).join(" · ")}`);
  return [head, ...body].join("\n");
}

// ---------------------------------------------------------------------------
// The millimetre guard (Q19, D11)
// ---------------------------------------------------------------------------
/** The figures of one marked hole as the server read it: D, the from.* and t_from.* distances, depth. */
export function holeFigures(hole, label = "marked hole") {
  const out = [];
  if (!isObj(hole)) return out;
  if (isNum(hole.D)) out.push({ v: hole.D, source: `${label} Ø` });
  for (const k of ["front", "rear", "bottom", "top"]) if (isNum(hole.from?.[k])) out.push({ v: hole.from[k], source: `${label} from the ${k} edge` });
  for (const k of ["inside", "outside"]) if (isNum(hole.t_from?.[k])) out.push({ v: hole.t_from[k], source: `${label} from the ${k} face` });
  if (isNum(hole.depth)) out.push({ v: hole.depth, source: `${label} depth` });
  return out;
}

const LENGTH_KEYS = ["D", "v", "v2", "pitch", "within"];
/** Every length in the engine's candidates (ranks are indices, not lengths). */
export function candidateFigures(candidates) {
  const out = [];
  for (const c of Array.isArray(candidates) ? candidates : []) {
    for (const t of Array.isArray(c?.select) ? c.select : []) {
      if (!isObj(t)) continue;
      for (const k of LENGTH_KEYS) if (isNum(t[k])) out.push({ v: t[k], source: "a candidate" });
    }
  }
  return out;
}

/** The numbers in a text the engineer typed: "37", "37.5", "37,5" → 37.5 (a Swedish decimal, never 37 and 5),
 *  "Ø5", "±0.2" → 0.2. A list is written with a space after the comma ("5, 8"), and reads as two numbers. */
export function numbersIn(text) {
  const out = [];
  const s = String(text ?? "");
  // A leading-dot decimal (".5") is 0.5, never 5; the lookbehind keeps "1.5" one number.
  for (const m of s.matchAll(/(?<![\d.,])[.,]?\d+(?:[.,]\d+)?/g)) {
    let raw = m[0];
    if (raw[0] === "." || raw[0] === ",") raw = `0.${raw.slice(1)}`;
    // A comma between digits is the decimal comma only: "37,5" is 37.5. Reading 37 and 5 as well would let a
    // length the model invented pass as his (review fix: Q19(c), a number in a USER turn).
    out.push(Number(raw.replace(",", ".")));
  }
  return out.filter((n) => Number.isFinite(n));
}

/** What a length may equal: every marked hole's figures, the newest mark's candidates, the numbers of the USER turns.
 *  marks: [{ hole, label? }]; userTexts: the prompts of this thread (never a reply). */
export function guardSources({ marks = [], candidates = [], userTexts = [] } = {}) {
  const out = [];
  (Array.isArray(marks) ? marks : []).forEach((m, i) => out.push(...holeFigures(m?.hole, m?.label || `mark ${i + 1}`)));
  out.push(...candidateFigures(candidates));
  for (const t of Array.isArray(userTexts) ? userTexts : []) for (const v of numbersIn(t)) out.push({ v, source: "your words" });
  return out;
}

/** The lengths of one selector's terms (dia D, place v/v2, spacing pitch, near D/within), labelled with `label`. */
function termLengths(terms, label, out) {
  (Array.isArray(terms) ? terms : []).forEach((t, i) => {
    if (!isObj(t)) return;
    const at = `${label} ${i + 1}`;
    if (t.t === "dia" && isNum(t.D)) out.push({ v: t.D, where: `${at} Ø` });
    if (t.t === "place") {
      if (isNum(t.v)) out.push({ v: t.v, where: `${at} distance` });
      if (isNum(t.v2)) out.push({ v: t.v2, where: `${at} second distance` });
    }
    if (t.t === "spacing" && isNum(t.pitch)) out.push({ v: t.pitch, where: `${at} spacing` });
    if (t.t === "near") {
      if (isNum(t.D)) out.push({ v: t.D, where: `${at} Ø` });
      if (isNum(t.within)) out.push({ v: t.within, where: `${at} within` });
    }
  });
}

/** Every length a rule carries where the guard looks (Q19): the select terms (dia D, place v/v2, spacing pitch,
 *  near D/within), measure.cc.pitch, measure.relation.within, and the terms of measure.relation.to (a second
 *  selector in the same language, so the same invented-geometry risk). Tolerance texts, at_least and ranks are exempt. */
export function ruleLengths(rule) {
  const out = [];
  if (!isObj(rule)) return out;
  termLengths(rule.select, "term", out);
  const m = isObj(rule.measure) ? rule.measure : {};
  if (isObj(m.cc) && isNum(m.cc.pitch)) out.push({ v: m.cc.pitch, where: "c/c pitch" });
  if (isObj(m.relation)) {
    termLengths(m.relation.to, "relation term", out);
    if (isNum(m.relation.within)) out.push({ v: m.relation.within, where: "relation within" });
  }
  return out;
}

/** The rule's words that reach the sheet or the rule's row: name and measure.callout are printed on the drawing
 *  (DT:738), relation.label names the relation, specifics and mates_with are his sentence. A figure in them is
 *  guarded like a length (review fix), so an invented "Ø9×14" never reaches paper through the words. */
export function ruleWordFigures(rule) {
  const out = [];
  if (!isObj(rule)) return out;
  const m = isObj(rule.measure) ? rule.measure : {};
  const texts = [["name", rule.name], ["callout", m.callout], ["relation label", isObj(m.relation) ? m.relation.label : null],
    ["specifics", rule.specifics], ["mates with", rule.mates_with]];
  for (const [where, t] of texts) if (typeof t === "string") for (const v of numbersIn(t)) out.push({ v, where });
  return out;
}

/** What a figure in the rule's words may also equal: the rule's own lengths (each is guarded itself), its at_least
 *  and the figures of its tolerance texts (exempt from the guard as lengths, so a callout may repeat them). */
function ownWordSources(rule) {
  const out = ruleLengths(rule).map((x) => x.v);
  if (isNum(rule?.at_least)) out.push(rule.at_least);
  const tol = isObj(rule?.measure?.tol) ? rule.measure.tol : {};
  for (const t of Object.values(tol)) if (typeof t === "string") out.push(...numbersIn(t));
  return out;
}

/** A value as one string with its object keys sorted, so two rules compare by content, never key order. */
const canon = (v) => {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (isObj(v)) return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
};

/** Is `rule` the proposal with select terms REMOVED only (ASK_THREAD §7: the chips' × is the one hand edit)?
 *  Every other key (id, name, specifics, mates_with, at_least, measure) must equal the proposal's, and each
 *  select term must equal a term of the proposal, in the proposal's order, each used once. Add holds this on
 *  the server, so a figure no guard saw never reaches the sandbox through the Ask (review fix). */
export function isTrimmedProposal(rule, proposal) {
  if (!isObj(rule) || !isObj(proposal)) return false;
  const a = normaliseRule(rule);
  const b = normaliseRule(proposal);
  const { select: sa, ...ra } = a;
  const { select: sb, ...rb } = b;
  if (canon(ra) !== canon(rb)) return false;
  const want = sb.map(canon);
  let j = 0;
  for (const t of sa.map(canon)) {
    while (j < want.length && want[j] !== t) j++;
    if (j >= want.length) return false;
    j++;
  }
  return true;
}

/** The lengths of `rule` that equal no source within tol (PLACE_AT_TOL, 0.05 mm). [] when the rule holds. */
export function guardRule(rule, sources, tol = PLACE_AT_TOL) {
  const vals = (Array.isArray(sources) ? sources : []).map((s) => (isObj(s) ? s.v : s)).filter(isNum);
  const ok = (vs) => (x) => !vs.some((v) => Math.abs(v - x.v) <= tol + 1e-9);
  const bad = ruleLengths(rule).filter(ok(vals));
  return [...bad, ...ruleWordFigures(rule).filter(ok([...vals, ...ownWordSources(rule)]))];
}

// ---------------------------------------------------------------------------
// The answer (structured output) and its shaping
// ---------------------------------------------------------------------------
/** The JSON schema of proposeDrawingRule's answer. No level, no scope, no id: the server owns them. */
export function ruleAnswerSchema() {
  return {
    type: "object",
    additionalProperties: false,
    properties: {
      reply: { type: "string", description: "Your words to the engineer: what the rule takes and why, what changed since your last answer, or what you need to know. At most 600 characters." },
      op: { type: "string", enum: [...ASK_RULE_OPS], description: "add_rule: one new rule. set_rule: he asks to change a rule that exists (it is refused). none: no rule (a question or a refusal)." },
      rule_json: { type: "string", description: "The rule as one JSON object with the keys name, specifics, mates_with, select, at_least, measure; an empty string when op is none." },
      refusals: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            request: { type: "string" },
            category: { type: "string", enum: [...SANDBOX_REFUSAL_CATEGORIES] },
            detail: { type: "string" },
          },
          required: ["request", "category", "detail"],
        },
      },
      questions: { type: "array", items: { type: "string" } },
    },
    required: ["reply", "op", "rule_json", "refusals", "questions"],
  };
}

const cut = (v, n) => String(v ?? "").slice(0, n);

/** A rule as the model or the page wrote it → the rule the server stands behind: only ASK_RULE_KEYS, the minted id, normalised.
 *  → { rule } | { error } */
export function ruleFromJson(raw, id) {
  let o = raw;
  if (typeof raw === "string") {
    try { o = JSON.parse(raw); } catch { return { error: SANDBOX_ASK_SENTENCES.unreadable_rule }; }
  }
  if (!isObj(o)) return { error: SANDBOX_ASK_SENTENCES.unreadable_rule };
  const r = { id };
  for (const k of ASK_RULE_KEYS) if (o[k] !== undefined && o[k] !== null) r[k] = o[k];
  // A model writing a JSON object string often spells an absent measure key as null ("up": null). The language
  // reads a present key as set, so a null is dropped here: no up is no up (review fix).
  if (isObj(r.measure)) r.measure = Object.fromEntries(Object.entries(r.measure).filter(([, v]) => v !== null));
  return { rule: normaliseRule(r) };
}

/** The language's own refusals, said before checkRule's words: c/c across (DT:1724) and shall + up from (DT:1863). */
function languageRefusal(rule) {
  const m = isObj(rule?.measure) ? rule.measure : {};
  if (isObj(m.cc) && m.cc.dir === "across") return { category: "across_cc", detail: "c/c across on a face is not built yet" };
  if (isObj(m.cc) && m.cc.must === "shall" && m.cc.dir === "up" && m.up != null) return { category: "shall_and_up", detail: "c/c up shall be and up from an edge: one or the other" };
  return null;
}

/** The model's answer → { reply, proposal }. proposal = { op, rule | null, words | null, refusals, questions, summary }.
 *  o: { edges (the type's), sources (guardSources), id (minted by the server), replyChars, prompt }.
 *  A question proposes nothing (D12); set_rule is refused (Q23); a rule that fails checkRule or the guard is refused. */
export function shapeRuleAnswer(parsed, o = {}) {
  const p = isObj(parsed) ? parsed : {};
  const request = cut(o.prompt, 200);
  const refusals = (Array.isArray(p.refusals) ? p.refusals : []).filter(isObj).map((x) => ({
    request: cut(x.request, 200),
    category: SANDBOX_REFUSAL_CATEGORIES.includes(x.category) ? x.category : "needs_code",
    detail: cut(x.detail, 300),
  }));
  const questions = (Array.isArray(p.questions) ? p.questions : []).map((q) => cut(q, 300)).filter(Boolean).slice(0, 5);
  const op = ASK_RULE_OPS.includes(p.op) ? p.op : (str(p.rule_json) ? "add_rule" : "none");
  let rule = null;
  if (questions.length) {
    // A question proposes nothing: the rule waits for the answer (D12).
  } else if (op === "set_rule") {
    refusals.push({ request, category: "needs_code", detail: SANDBOX_ASK_SENTENCES.set_rule });
  } else if (op === "add_rule" && str(p.rule_json)) {
    const got = ruleFromJson(p.rule_json, o.id);
    if (got.error) refusals.push({ request, category: "ambiguous", detail: got.error });
    else {
      const lang = languageRefusal(got.rule);
      const errs = lang ? [] : checkRule(got.rule, o.edges);
      const bad = lang || errs.length ? [] : guardRule(got.rule, o.sources);
      if (lang) refusals.push({ request, ...lang });
      else if (errs.length) refusals.push({ request, category: "needs_code", detail: cut(errs.join("; "), 300) });
      else if (bad.length) for (const b of bad) refusals.push({ request, category: "not_a_hole_value", detail: notAHoleValue(b.v, b.where) });
      else rule = got.rule;
    }
  }
  const words = rule ? describeRule(rule) : null;
  return {
    reply: String(p.reply ?? ""),
    proposal: { op: rule ? "add_rule" : null, rule, words, refusals, questions, summary: rule ? cut(rule.name, 200) : "" },
  };
}

/** A stored answer in the model's own shape, for the replayed history (the id stays out: the model never mints it). */
export function ruleAnswerForModel(reply, proposal) {
  const p = isObj(proposal) ? proposal : {};
  let ruleJson = "";
  if (isObj(p.rule)) { const { id: _id, ...rest } = p.rule; ruleJson = JSON.stringify(rest); }
  return JSON.stringify({
    reply: String(reply ?? ""),
    op: isObj(p.rule) ? "add_rule" : "none",
    rule_json: ruleJson,
    refusals: Array.isArray(p.refusals) ? p.refusals : [],
    questions: Array.isArray(p.questions) ? p.questions : [],
  });
}

// ---------------------------------------------------------------------------
// suggestPartTypes (Q25): one type or none per untyped part, from the enum
// ---------------------------------------------------------------------------
/** suggestPartTypes' "no type" answer. Uppercase, so no part type key can equal it (0070: key ~ '^[a-z][a-z0-9_]{0,59}$');
 *  "none" is a legal key and would collide (review fix). */
export const NO_TYPE = "NONE";
/** The schema of one call: refs are the call's own ("P1".."Pn"), types the non-retired keys plus NO_TYPE. */
export function partTypeSuggestSchema(typeKeys) {
  return {
    type: "object",
    additionalProperties: false,
    properties: {
      suggestions: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            ref: { type: "string" },
            type: { type: "string", enum: [...(Array.isArray(typeKeys) ? typeKeys : []), NO_TYPE] },
            reason: { type: "string" },
          },
          required: ["ref", "type", "reason"],
        },
      },
    },
    required: ["suggestions"],
  };
}

/** The model's suggestions → [{ component_id, part_type_id | null, part_type_name | null, reason }], one per part, in
 *  the parts' order. A ref the call did not send, a second answer for a ref and a type outside the enum are dropped;
 *  a part with no answer reads as no type. parts: [{ ref, id }]; types: [{ id, key, name }]. */
export function shapeTypeSuggestions(parsed, parts, types) {
  const byKey = new Map((Array.isArray(types) ? types : []).map((t) => [t.key, t]));
  const got = new Map();
  for (const s of Array.isArray(parsed?.suggestions) ? parsed.suggestions : []) {
    if (!isObj(s) || got.has(s.ref)) continue;
    if (!(Array.isArray(parts) ? parts : []).some((p) => p.ref === s.ref)) continue;
    if (s.type !== NO_TYPE && !byKey.has(s.type)) continue;
    got.set(s.ref, s);
  }
  return (Array.isArray(parts) ? parts : []).map((p) => {
    const s = got.get(p.ref);
    const t = s && s.type !== NO_TYPE ? byKey.get(s.type) : null;
    return { component_id: p.id, part_type_id: t?.id ?? null, part_type_name: t?.name ?? null, reason: s ? cut(s.reason, 160) : "" };
  });
}
