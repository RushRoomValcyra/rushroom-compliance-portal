#!/usr/bin/env node
// Ask thread, Phase 0 (docs/ASK_THREAD.md §11.2, decision 11 (a)).
//
// One real three-turn conversation about one drawing, sent the way the thread
// will send it: user / assistant / user, the assistant turns being OUR JSON
// (the proposal as the engineer saw it) and not the model's raw turn with its
// thinking; strict JSON schema with the new first field "reply"; adaptive
// thinking; three cache marks with the one-hour lifetime (§3.4); every one of
// the three sent with stream: true, as the build will send them (decision 9 (b),
// §3.4, §8.3); the scope stated at the head of each user message and changed on
// the second (decision 7 (b), §3.4). Then today's single-mark request twice
// (§3.4: "whether today's single mark produces cache reads at all").
//
// Nothing here is a copy that can drift: the system prompt, the output schema,
// the row wording and the request parameters are read out of
// supabase/functions/portal-ai/handlers/drawing-spec.ts as text, the vocabulary
// is imported from _shared/drawing-spec-core.mjs, and the script stops if any
// of it cannot be found.
//
// Run by the owner on the Mac with ANTHROPIC_API_KEY in his own shell. It
// writes to no database, deploys nothing, and is NOT recorded in
// ai_usage_events. `--dry` builds everything and makes no network call.
//
// Node 20+, no dependencies.

import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { dirname, resolve, join, basename } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import * as nodeModule from "node:module";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../..");
const HANDLER = join(REPO, "supabase/functions/portal-ai/handlers/drawing-spec.ts");
const CORE = join(REPO, "supabase/functions/_shared/drawing-spec-core.mjs");
const ENV_TS = join(REPO, "supabase/functions/_shared/env.ts");
const FUSION = "/Users/famqvick/Documents/Claude/Projects/VALCYRA Interiors/fusion_scripts";
const BASE_DEFAULT = join(FUSION, "specs/flat_panel.yaml");
const API_URL = "https://api.anthropic.com/v1/messages";
// For testing this script's own plumbing against a stand-in server on this Mac.
// Only a 127.0.0.1 address is taken, and the real key is never sent to it.
const MOCK_URL = process.env.ASK_PHASE0_MOCK_URL || "";
if (MOCK_URL && !/^http:\/\/127\.0\.0\.1:\d+\/[\w\/]*$/.test(MOCK_URL)) throw new Error("ASK_PHASE0_MOCK_URL must be http://127.0.0.1:<port>/…");

// Decisions and limits taken from docs/ASK_THREAD.md, not from the code.
const DOC = {
  max_tokens: 16000,            // §3.7: 4000 → 16000
  ttl: "1h",                    // §3.4: the marks ask for the one-hour lifetime
  reply_max: 600,               // §3.5, decision 8
  request_line_max: 200,        // §3.5
  stop_seconds: 120,            // §3.6: the function fails the turn itself at 120 s
};
// Decision 11: "the seconds come near 120 → the token ceiling is lowered". The
// document does not say how near is near; three quarters of it is THIS SCRIPT'S
// line, printed as such, so that the number is flagged and a reader decides.
const NEAR_STOP_SECONDS = 90;
// List price of claude-opus-4-8 per million tokens (the Claude API reference
// bundled with Claude Code, cached 2026-11-03): cache read 0.1×, 5-minute
// write 1.25×, one-hour write 2×. Used only to print an estimate.
const PRICE = { "claude-opus-4-8": { input: 5, output: 25 } };

class Stop extends Error {}
const die = (msg) => { throw new Stop(msg); };

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const a = { dry: false, stream: true, today: true, strip: "auto", scope: "callout,drawing,drawing", saveBodies: false };
  const val = (i) => (i + 1 < argv.length ? argv[i + 1] : die(`${argv[i]} needs a value`));
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--dry") a.dry = true;
    else if (k === "--no-stream") a.stream = false;
    else if (k === "--skip-today") a.today = false;
    else if (k === "--only-today") a.onlyToday = true;
    else if (k === "--save-bodies") a.saveBodies = true;
    else if (k === "--help" || k === "-h") a.help = true;
    else if (k === "--dims") a.dims = val(i++);
    else if (k === "--base") a.base = val(i++);
    else if (k === "--out") a.out = val(i++);
    else if (k === "--max-tokens") a.maxTokens = Number(val(i++));
    else if (k === "--strip") a.strip = val(i++);          // auto | native | regex
    else if (k === "--scope") a.scope = val(i++);
    else if (k === "--number") a.number = val(i++);
    else if (k === "--title") a.title = val(i++);
    else if (k === "--template-version") a.templateVersion = val(i++);
    else if (k === "--mark") a.mark = val(i++).split(",").map((s) => s.trim()).filter(Boolean);
    else if (k === "--ask1") a.ask1 = val(i++);
    else if (k === "--ask2") a.ask2 = val(i++);
    else if (k === "--ask3") a.ask3 = val(i++);
    else die(`unknown argument ${k} (see --help)`);
  }
  return a;
}

const HELP = `Ask thread, Phase 0: one real three-turn conversation (docs/ASK_THREAD.md §11.2).

  ANTHROPIC_API_KEY=… node tools/ask-thread-phase0/run.mjs        the run (5 calls)
  node tools/ask-thread-phase0/run.mjs --dry                      build and print the requests, no network

  --dims <path>          a <set>_dimensions.json written by drawset.py (default: searched, see README)
  --base <path>          the Base spec, YAML or JSON (default: fusion_scripts/specs/flat_panel.yaml)
  --mark H6,H9           the two features to mark (default: the first two Ø8 depth rows of one sheet)
  --scope a,b,c          the scope each of the three Sends carries: callout | drawing | template
                         (default callout,drawing,drawing: changed on the second, §11.2; one value = all three)
  --ask1/--ask2/--ask3   the engineer's three messages
  --max-tokens <n>       the answer ceiling (default 16000, §3.7)
  --no-stream            send the three turns unstreamed (decision 9 (b) is then NOT measured)
  --skip-today           leave out the two calls shaped as today's handler
  --only-today           send only those two (for when the full run could not show today's mark, see README)
  --out <path>           results file (default: phase0-results-<time>.json next to this script)
  --save-bodies          also write the full request bodies into the results file
  --strip native|regex   how the handler's TypeScript is read (default: native when Node has it)
`;

// ---------------------------------------------------------------------------
// Reading the handler: the prompt, the schema and the row wording, as code
// ---------------------------------------------------------------------------
/** Drop the type arguments after `new Map` / `new Set` (balanced angle brackets). */
function dropNewGenerics(code) {
  let out = "", i = 0;
  const re = /new (Map|Set)</g;
  let m;
  while ((m = re.exec(code))) {
    out += code.slice(i, m.index) + `new ${m[1]}`;
    let depth = 1, j = re.lastIndex;
    while (j < code.length && depth > 0) { if (code[j] === "<") depth++; else if (code[j] === ">") depth--; j++; }
    if (depth) die("handler: unbalanced generic after new Map/Set");
    i = j; re.lastIndex = j;
  }
  return out + code.slice(i);
}

/** The fallback for Node without module.stripTypeScriptTypes: only the annotations this slice uses. */
function stripTypesRegex(code) {
  let c = dropNewGenerics(code);
  c = c.replace(/ as Record<[^>]*>/g, "").replace(/ as any\b/g, "");
  c = c.replace(/\)!(?=[;.\s])/g, ")");
  c = c.replace(/(const|let) (\w+): (?:Record<[^>]*>|\w+(?:\[\])?) =/g, "$1 $2 =");
  c = c.replace(/\): (?:Promise<[^>]*>|string|number|boolean|any(?:\[\])?) \{/g, ") {");
  c = c.replace(/([(,]\s*\w+): (?:any\[\]|string\[\]|any|string|unknown|number)(?=\s*[,)])/g, "$1");
  return c;
}

function loadHandler(src, core, how) {
  const from = src.indexOf("const PROMPT_MAX");
  const to = src.indexOf("export async function proposeDrawingSpecOps");
  if (from < 0 || to < 0 || to < from) die(`${HANDLER}: could not find the block between "const PROMPT_MAX" and proposeDrawingSpecOps`);
  // loadDims reads production storage; it is not needed here and is left out of the evaluated block.
  let slice = src.slice(from, to).replace(/async function loadDims\([\s\S]*?\n}\n/, "");
  if (/async function loadDims/.test(slice)) die("handler: loadDims could not be cut out");
  const literal = (code) => {
    const m = /DRAWING_SPEC_PROMPT_V1 = `([\s\S]*?)`;\n/.exec(code);
    return m ? m[1] : die("handler: the DRAWING_SPEC_PROMPT_V1 template literal was not found");
  };
  const before = literal(slice);
  const native = typeof nodeModule.stripTypeScriptTypes === "function";
  const mode = how === "auto" ? (native ? "native" : "regex") : how;
  let js;
  if (mode === "native") {
    if (!native) die("--strip native: this Node has no module.stripTypeScriptTypes (needs 22.13+); use --strip regex");
    js = nodeModule.stripTypeScriptTypes(slice);
  } else if (mode === "regex") {
    js = stripTypesRegex(slice);
  } else die(`--strip ${how}: use auto, native or regex`);
  if (literal(js) !== before) die("handler: removing the TypeScript annotations changed the prompt text; refusing to go on");
  js = js.replace(/^export /gm, "");
  const names = Object.keys(core);
  const want = ["PROMPT_MAX", "DIMS_MAX", "DRAWING_SPEC_PROMPT_V1", "PROPOSAL_SCHEMA", "rowWords", "sheetSummary", "partSummary", "dimsForModel", "pick"];
  let got;
  try {
    got = new Function(...names, `"use strict";\n${js}\nreturn { ${want.join(", ")} };`)(...names.map((n) => core[n]));
  } catch (e) {
    die(`handler: the extracted block did not evaluate (${mode}): ${e.message}`);
  }
  for (const w of want) if (got[w] === undefined) die(`handler: ${w} missing after extraction`);
  if (typeof got.DRAWING_SPEC_PROMPT_V1 !== "string" || got.DRAWING_SPEC_PROMPT_V1.length < 3000) die("handler: the prompt is implausibly short");
  if (/\$\{/.test(got.DRAWING_SPEC_PROMPT_V1)) die("handler: the prompt still holds an unevaluated ${…}");
  for (const op of core.OPS) if (!got.DRAWING_SPEC_PROMPT_V1.includes(`- ${op}(`)) die(`handler: the vocabulary card in the prompt lacks ${op}`);
  const s = got.PROPOSAL_SCHEMA;
  const enumOps = s?.properties?.operations?.items?.properties?.op?.enum;
  if (s?.type !== "object" || !Array.isArray(s.required) || !Array.isArray(enumOps)) die("handler: PROPOSAL_SCHEMA has an unexpected shape");
  if (JSON.stringify(enumOps) !== JSON.stringify([...core.OPS])) die("handler: the schema's op enum is not the core's OPS");
  return { ...got, strip: mode };
}

/** What the handler sends today, read from its fetch call. */
function loadCallFacts(src, envSrc) {
  const from = src.indexOf("export async function proposeDrawingSpecOps");
  const body = src.slice(from);
  const need = (re, what, text = body) => { const m = re.exec(text); return m ? m : die(`${what} not found in the code; the handler changed, update this script`); };
  const model = need(/export const SCAN_MODEL = "([^"]+)"/, "SCAN_MODEL in _shared/env.ts", envSrc)[1];
  need(/model: SCAN_MODEL, docBucket/, "portal-ai/index.ts handing SCAN_MODEL to the handlers", readFileSync(join(REPO, "supabase/functions/portal-ai/index.ts"), "utf8"));
  const facts = {
    model,
    max_tokens_today: Number(need(/max_tokens: (\d+),/, "max_tokens")[1]),
    thinking: { type: need(/thinking: \{ type: "(\w+)" \}/, "thinking")[1] },
    effort: need(/output_config: \{ effort: "(\w+)", format: \{ type: "json_schema", schema: PROPOSAL_SCHEMA \} \}/, "output_config")[1],
    format_type: "json_schema",
    anthropic_version: need(/"anthropic-version": "([^"]+)"/, "anthropic-version header")[1],
    system_mark_today: { type: need(/system: \[\{ type: "text", text: DRAWING_SPEC_PROMPT_V1, cache_control: \{ type: "(\w+)" \} \}\]/, "today's system cache mark")[1] },
    body_keys: JSON.parse(need(/const bodyKeys = (\[[^\]]*\]);/, "bodyKeys")[1]),
    marks_max: Number(need(/selection\.entities\.slice\(0, (\d+)\)/, "the marks cap")[1]),
  };
  need(new RegExp(`fetch\\("${API_URL.replace(/[.\/]/g, "\\$&")}"`), "the endpoint");
  // The section labels of the user block: this script writes the same ones.
  for (const label of ["`DRAWING: ${", "`SCOPE CHOSEN BY THE ENGINEER: ${", "`TEMPLATE ${version.name} v${version.version} (${version.kind}):\\n", "`PATCH NOW (seq ${",
    "`SHEETS:\\n", "`PART:\\n", "`MARKED ROWS (${entities.length}):\\n", "`DIMENSION ROWS:\\n", "`REQUEST:\\n"]) {
    if (!body.includes(label)) die(`the user block's label ${label} is not in the handler any more; update buildOpeningContext`);
  }
  if (facts.model !== "claude-opus-4-8") console.error(`note: SCAN_MODEL is ${facts.model}; CLAUDE.md names claude-opus-4-8`);
  return facts;
}

// ---------------------------------------------------------------------------
// The local context: the Base spec and a dimension list the engine wrote
// ---------------------------------------------------------------------------
/** flat_panel.yaml is flat maps one level deep with scalars; anything else stops the run. */
function parseSimpleYaml(text, path) {
  const scalar = (s) => {
    const v = s.trim();
    if (v === "[]") return [];
    if (v === "{}") return {};
    if (v === "null" || v === "~" || v === "") return null;
    if (v === "true") return true;
    if (v === "false") return false;
    if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
    if (/^(["']).*\1$/.test(v)) return v.slice(1, -1);
    if (/^[\[{|>&*!]/.test(v)) die(`${path}: "${v}" is YAML this reader does not take; pass --base <file.json>`);
    return v;
  };
  const out = {};
  let cur = null;
  for (const raw of text.split("\n")) {
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    const m = /^(\s*)([^:#\s][^:]*):(.*)$/.exec(raw);
    if (!m || raw.trim().startsWith("- ")) die(`${path}: line "${raw}" is YAML this reader does not take; pass --base <file.json>`);
    const [, ind, key, rest] = m;
    if (!ind.length) {
      if (rest.trim() === "") { cur = {}; out[key] = cur; } else { cur = null; out[key] = scalar(rest); }
    } else {
      if (!cur || ind.length !== 2) die(`${path}: nesting deeper than one level at "${raw}"; pass --base <file.json>`);
      cur[key] = scalar(rest);
    }
  }
  // A key written `key:` with nothing under it is null, not {}.
  for (const [k, v] of Object.entries(out)) if (v && typeof v === "object" && !Array.isArray(v) && !Object.keys(v).length && !new RegExp(`^${k}:\\s*\\{\\}`, "m").test(text)) out[k] = null;
  return out;
}

function loadBase(path, args) {
  if (!existsSync(path)) die(`Base spec not found: ${path}`);
  const text = readFileSync(path, "utf8");
  const body = /\.json$/i.test(path) ? JSON.parse(text) : parseSimpleYaml(text, path);
  if (!body.tolerances || !body.datums) die(`${path}: no tolerances/datums; this is not the Base`);
  const v = /flat_panel v(\d+)/.exec(text);
  return {
    path, body, sha256: createHash("sha256").update(text).digest("hex"),
    name: body.template || basename(path).replace(/\.\w+$/, ""),
    version: args.templateVersion || (v ? v[1] : "?"),
  };
}

function findDims(explicit) {
  if (explicit) return existsSync(explicit) ? resolve(explicit) : die(`--dims ${explicit}: no such file`);
  const hits = [];
  const walk = (dir, depth) => {
    let names;
    try { names = readdirSync(dir); } catch { return; }
    for (const n of names) {
      const p = join(dir, n);
      let st; try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) { if (depth > 0 && n !== "__pycache__" && n !== "node_modules") walk(p, depth - 1); }
      else if (/_dimensions\.json$/.test(n)) hits.push({ p, t: st.mtimeMs, template: n === "template_dimensions.json" });
    }
  };
  if (process.env.ASK_PHASE0_DIMS) return findDims(process.env.ASK_PHASE0_DIMS);
  walk("/tmp/ask-thread-phase0", 1);      // where the README's drawset command writes
  walk(join(FUSION, "proofs"), 3);        // a kept proofs run (--keep / --work)
  walk("/private/tmp/proof", 1);          // the template render of 2026-11-26, if the Mac has not restarted since
  if (!hits.length) return null;
  hits.sort((a, b) => (Number(b.template) - Number(a.template)) || (b.t - a.t));
  return hits[0].p;
}

const HOW_TO_DIMS = `No dimension list was found. Write one with the engine (about half a minute, nothing leaves the Mac):

  cd "${FUSION}"
  /Users/famqvick/.venvs/valcyra-draw/bin/python drawset.py specs/flat_panel.yaml \\
    --step step/VALCYRA_RevB_Side_Panel_Left_RR-202609-G26N4P8A.step \\
    --title "Side Panel Left" --number RR-202609-G26N4P8A \\
    --out /tmp/ask-thread-phase0 --png /tmp/ask-thread-phase0

It writes /tmp/ask-thread-phase0/template_dimensions.json, which this script finds by itself;
or pass any <set>_dimensions.json with --dims <path>.`;

function loadDimsFile(path) {
  let parsed;
  try { parsed = JSON.parse(readFileSync(path, "utf8")); } catch (e) { die(`${path}: not JSON (${e.message})`); }
  // The same three shapes the handler's loadDims accepts.
  const rows = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.rows) ? parsed.rows : Array.isArray(parsed?.dimensions) ? parsed.dimensions : null;
  if (!rows || !rows.length) die(`${path}: no dimension rows`);
  if (!rows.some((r) => r && r.at && typeof r.at === "object")) die(`${path}: rows carry no address (at); this list is from before addresses, render again`);
  return rows;
}

// ---------------------------------------------------------------------------
// The conversation
// ---------------------------------------------------------------------------
/** As the page's selectionPayload sends a marked row (assets/app.js). */
const asEntity = (r) => ({ sheet: r.sheet, feature: r.feature, kind: r.kind, value: r.value, text: r.text, tol: r.tol, view: r.view, at: r.at ?? null, relation: !!r.relation });

function pickMarks(dims, wanted) {
  const depthRows = dims.filter((r) => r.kind === "depth" && r.at?.type === "hole" && r.tol && !r.relation);
  if (wanted) {
    const rows = wanted.map((f) => depthRows.find((r) => String(r.feature) === f) || die(`--mark ${f}: no depth row with a tolerance for that feature`));
    return rows;
  }
  const by = new Map();
  for (const r of depthRows) {
    if (Number(r.at.D) !== 8) continue;
    const k = `${r.sheet}|${r.at.pos[0]}`;       // two holes of one column on one sheet: "upper" then has one meaning
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(r);
  }
  for (const rows of by.values()) if (rows.length >= 2) return rows.slice(0, 2);
  die("no two Ø8 depth rows in one column of one sheet in this dimension list; name two features with --mark H6,H9");
}

function buildScenario(args, H, facts, base, dims, dimsPath) {
  const marks = pickMarks(dims, args.mark);
  const sheet = Number(marks[0].sheet);
  const entities = marks.map(asEntity).slice(0, facts.marks_max);
  const selection = { sheet, entities, region_model: null };
  const upper = [...marks].sort((a, b) => b.at.pos[1] - a.at.pos[1])[0];
  const lower = marks.find((r) => r !== upper);
  const where = (r) => `Ø${r.at.D} at (${r.at.pos[0]}, ${r.at.pos[1]})`;
  const asks = [
    args.ask1 || "tighten depth on these to +0.3/-0.1",
    args.ask2 || `no, only the upper one, the ${where(upper)}`,
    args.ask3 || `and can you move that hole 1 mm further in from the edge? keep the depth tolerance as it stands`,
  ];
  for (const a of asks) if (a.length > H.PROMPT_MAX) die(`a message is longer than ${H.PROMPT_MAX} characters`);
  let scopes = String(args.scope).split(",").map((x) => x.trim()).filter(Boolean);
  if (scopes.length === 1) scopes = [scopes[0], scopes[0], scopes[0]];
  if (scopes.length !== 3 || scopes.some((x) => !["callout", "drawing", "template"].includes(x))) die("--scope: three of callout, drawing, template, comma-separated (or one for all three)");
  const number = args.number || "PHASE0-LOCAL";
  const title = args.title || `${basename(dimsPath).replace(/_dimensions\.json$/, "")} (local render, ${dims.length} rows)`;

  // The opening context: today's block (AI:309-321) WITHOUT its SCOPE line, the
  // marks and the request, which the thread sends per message (§3.4, decision
  // 7 (b)). Built once, replayed byte for byte.
  const openingContext = [
    `DRAWING: ${number} — ${title} · Issue A (draft)`,
    `TEMPLATE ${base.name} v${base.version} (template):\n${JSON.stringify(H.pick(base.body, facts.body_keys))}`,
    `PATCH NOW (seq 0):\n${JSON.stringify(H.pick({}, [...facts.body_keys, "overrides"]))}`,
    `SHEETS:\n${H.sheetSummary(dims)}`,
    `PART:\n${H.partSummary(dims)}`,
    `DIMENSION ROWS:\n${H.dimsForModel(dims, selection)}`,
    `EARLIER REQUESTS: none`,
  ].join("\n\n");
  const marked = entities.length ? `MARKED ROWS (${entities.length}):\n${entities.map(H.rowWords).join("\n")}` : "MARKED ROWS: none";
  if (/SCOPE CHOSEN BY THE ENGINEER/.test(openingContext)) die("the opening context holds a SCOPE line; §3.4 keeps the scope out of it");
  // "this Send" (§3.4): first the SCOPE line, the scope this Send carries, on every
  // Send; when it differs from the scope of the previous answer a second line saying
  // from what to what; then the marks now on the sheet; then the engineer's words.
  // The SCOPE label is today's (AI:311). The wording of the "changed" line is this
  // script's: prompt version 2, which will name it, does not exist yet.
  const scopeLines = (i) => [
    `SCOPE CHOSEN BY THE ENGINEER: ${scopes[i]}`,
    ...(i > 0 && scopes[i] !== scopes[i - 1] ? [`THE SCOPE CHANGED SINCE YOUR LAST ANSWER: from ${scopes[i - 1]} to ${scopes[i]}`] : []),
  ].join("\n");
  const sends = asks.map((a, i) => `${scopeLines(i)}\n\n${marked}\n\nREQUEST:\n${a}`);
  const scopeChangedOn = scopes.map((x, i) => (i > 0 && x !== scopes[i - 1] ? i + 1 : 0)).filter(Boolean);   // turn numbers
  // Today's single user block, exactly the handler's order (AI:309-321), for the
  // two calls shaped as the handler is now; it carries the first Send's scope.
  const ctx = openingContext.split("\n\n");
  const todayUser = [
    ctx[0], `SCOPE CHOSEN BY THE ENGINEER: ${scopes[0]}`, ...ctx.slice(1, 5), marked,
    `DIMENSION ROWS:\n${H.dimsForModel(dims, selection)}`,
    `REQUEST:\n${asks[0]}`,
  ].join("\n\n");
  if (ctx.length !== 7 || !ctx[5].startsWith("DIMENSION ROWS:") || !ctx[4].startsWith("PART:")) die("the opening context is not in the order this script splits it by");
  return { marks, upper, lower, sheet, selection, asks, scopes, scopeChangedOn, openingContext, sends, todayUser, number, title };
}

/** The schema with the new field: required, first (§3.5). */
function threadSchema(schema) {
  const s = JSON.parse(JSON.stringify(schema));
  if (s.properties.reply) die("PROPOSAL_SCHEMA already has reply; Phase 1 has landed, this script is done with");
  s.properties = {
    reply: { type: "string", description: `Your words to the engineer: what changed in the proposal since your last answer and why, the answer to a question he asked, or what is needed. At most ${DOC.reply_max} characters.` },
    ...s.properties,
  };
  s.required = ["reply", ...s.required];
  return s;
}

/** A small validator for exactly the JSON Schema keywords the proposal uses. */
function validate(schema, v, at = "$") {
  const errs = [];
  const t = schema.type;
  if (t === "object") {
    if (!v || typeof v !== "object" || Array.isArray(v)) return [`${at}: not an object`];
    for (const k of schema.required || []) if (!(k in v)) errs.push(`${at}.${k}: missing`);
    for (const k of Object.keys(v)) {
      if (!schema.properties?.[k]) { if (schema.additionalProperties === false) errs.push(`${at}.${k}: not in the schema`); }
      else errs.push(...validate(schema.properties[k], v[k], `${at}.${k}`));
    }
  } else if (t === "array") {
    if (!Array.isArray(v)) return [`${at}: not an array`];
    v.forEach((x, i) => errs.push(...validate(schema.items, x, `${at}[${i}]`)));
  } else if (t === "string") {
    if (typeof v !== "string") return [`${at}: not a string`];
    if (schema.enum && !schema.enum.includes(v)) errs.push(`${at}: "${v}" not in the enum`);
  } else errs.push(`${at}: schema type ${t} not handled by this validator`);
  return errs;
}

/** Cut at the end of the last whole sentence (decision 8). */
function cutReply(s) {
  if (s.length <= DOC.reply_max) return s;
  const head = s.slice(0, DOC.reply_max);
  const end = Math.max(head.lastIndexOf(". "), head.lastIndexOf("? "), head.lastIndexOf("! "));
  return end > 0 ? head.slice(0, end + 1) : head;
}

/**
 * The answer as the engineer would see it, written back in the answer's own
 * JSON shape (§3.4): operations that pass the validator AND the address check
 * (§3.5, 1), the refusals including the portal's own, the questions, the reply
 * and the request line. No thinking.
 */
function asShown(parsed, core, dims) {
  const refusals = (parsed.refusals || []).map((r) => ({ request: String(r.request).slice(0, 300), category: r.category, lives_in: r.lives_in, detail: String(r.detail).slice(0, 400) }));
  const operations = [];
  let rejected = 0, unmatched = 0;
  for (const o of parsed.operations || []) {
    let args = null;
    try { args = JSON.parse(String(o.args_json ?? "{}")); } catch { /* below */ }
    const why = String(o.reason ?? "").slice(0, core.REASON_MAX);
    // The two portal refusals as the handler writes them today (AI:366-377).
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      rejected++;
      refusals.push({ request: `${o.op} ${String(o.reason ?? "")}`.trim().slice(0, 300), category: "ambiguous", lives_in: "portal", detail: "the proposed arguments were not an object" });
      continue;
    }
    const v = core.validateOps([{ ...args, op: o.op, reason: why }]);
    if (!v.ok.length) {
      rejected++;
      const reason = v.rejected[0]?.reason || "refused";
      const bare = /bare number/.test(reason) || core.isBareNumber(args.tol) || core.isBareNumber(args.name);
      refusals.push({ request: `${o.op}: ${why || JSON.stringify(args).slice(0, 120)}`.slice(0, 300), category: bare ? "value_in_spec" : "needs_code", lives_in: "portal", detail: String(reason).slice(0, 400) });
      continue;
    }
    // §3.5, 1: an operation that carries an address must match at least one row of
    // the issue's dimension list, by the matching Apply's "touched" uses. The one
    // exception (remove_override of an override in the patch) cannot arise here:
    // the patch of this conversation is empty. The document gives the refusal's
    // words; its category is this script's choice ("ambiguous").
    if (v.ok[0].at !== undefined && !core.touchedEntities([v.ok[0]], dims).length) {
      unmatched++;
      refusals.push({ request: `${o.op}: ${why || JSON.stringify(args).slice(0, 120)}`.slice(0, 300), category: "ambiguous", lives_in: "portal", detail: "the address matches no row of this issue" });
      continue;
    }
    operations.push({ op: o.op, args_json: String(o.args_json), reason: String(o.reason ?? "").slice(0, core.REASON_MAX), targets: (o.targets || []).map(String).slice(0, 50) });
  }
  const shown = {
    reply: cutReply(String(parsed.reply ?? "")),
    summary: String(parsed.summary ?? "").slice(0, DOC.request_line_max),
    operations, refusals,
    questions: (parsed.questions || []).map((q) => String(q).slice(0, 300)).slice(0, 5),
  };
  return { shown, text: JSON.stringify(shown), ops_offered: (parsed.operations || []).length, ops_rejected_by_validator: rejected, ops_with_no_matching_row: unmatched };
}

/** A stand-in answer in the same shape: for --dry, and for replay when a call gave nothing usable. */
function syntheticAnswer(turn, sc) {
  const op = (r) => ({ op: "override_dimension", args_json: JSON.stringify({ at: r.at, kind: "depth", tol: "+0.3 -0.1" }), reason: "depth tightened on the marked hole", targets: [String(r.feature)] });
  if (turn === 1) return { reply: "Both marked Ø8 depths get +0.3 -0.1.", summary: "Tighten the depth of the two marked Ø8 holes to +0.3 -0.1", operations: sc.marks.map(op), refusals: [], questions: [] };
  return { reply: "Only the upper hole now; the lower one is left as the template has it.", summary: `Tighten the depth of the upper Ø8 hole to +0.3 -0.1`, operations: [op(sc.upper)], refusals: [], questions: [] };
}

function buildThreadRequest(k, sc, shownTexts, facts, H, schema, maxTokens, stream) {
  const mark = { type: "ephemeral", ttl: DOC.ttl };
  const messages = [];
  for (let i = 0; i < k; i++) {
    const content = [];
    if (i === 0) content.push({ type: "text", text: sc.openingContext, cache_control: mark });          // mark 2: after the opening context
    content.push({ type: "text", text: sc.sends[i], ...(i === k - 1 ? { cache_control: mark } : {}) }); // mark 3: the end of the newest message
    messages.push({ role: "user", content });
    if (i < k - 1) messages.push({ role: "assistant", content: [{ type: "text", text: shownTexts[i] }] });
  }
  return {
    model: facts.model,
    max_tokens: maxTokens,
    thinking: facts.thinking,
    output_config: { effort: facts.effort, format: { type: facts.format_type, schema } },
    system: [{ type: "text", text: H.DRAWING_SPEC_PROMPT_V1, cache_control: mark }],                    // mark 1: after the system block
    messages,
    ...(stream ? { stream: true } : {}),
  };
}

/** Exactly today's request (AI:326-337): one mark, the default lifetime, no reply field, 4000. */
function buildTodayRequest(sc, facts, H) {
  return {
    model: facts.model,
    max_tokens: facts.max_tokens_today,
    thinking: facts.thinking,
    output_config: { effort: facts.effort, format: { type: facts.format_type, schema: H.PROPOSAL_SCHEMA } },
    system: [{ type: "text", text: H.DRAWING_SPEC_PROMPT_V1, cache_control: facts.system_mark_today }],
    messages: [{ role: "user", content: [{ type: "text", text: sc.todayUser }] }],
  };
}

const withoutMarks = (body) => JSON.parse(JSON.stringify({ system: body.system, messages: body.messages }), (k, v) => (k === "cache_control" ? undefined : v));
/** Does request b begin with all of request a (marks aside)? What the cache needs (§3.4). */
function extendsPrefix(a, b) {
  const x = withoutMarks(a), y = withoutMarks(b);
  if (JSON.stringify(x.system) !== JSON.stringify(y.system)) return false;
  // a's last user message must be b's message at the same place, block for block.
  return JSON.stringify(y.messages.slice(0, x.messages.length)) === JSON.stringify(x.messages);
}

const tok = (chars) => Math.round(chars / 3.5);
function describeBody(name, body) {
  const json = JSON.stringify(body);
  const lines = [];
  let chars = body.system.reduce((n, b) => n + b.text.length, 0);
  const markWord = (b) => (b.cache_control ? `  ← cache mark ${JSON.stringify(b.cache_control)}` : "");
  lines.push(`${name}: ${Buffer.byteLength(json)} bytes · model ${body.model} · max_tokens ${body.max_tokens} · thinking ${JSON.stringify(body.thinking)} · effort ${body.output_config.effort} · format ${body.output_config.format.type}${body.stream ? " · stream" : ""}`);
  lines.push(`  schema: properties [${Object.keys(body.output_config.format.schema.properties).join(", ")}] · required [${body.output_config.format.schema.required.join(", ")}] · ${JSON.stringify(body.output_config.format.schema).length} chars`);
  body.system.forEach((b, i) => lines.push(`  system[${i}] text ${b.text.length} chars (~${tok(b.text.length)} tokens)${markWord(b)}`));
  body.messages.forEach((m, i) => m.content.forEach((b, j) => {
    chars += b.text.length;
    lines.push(`  messages[${i}] ${m.role.padEnd(9)} block ${j} text ${String(b.text.length).padStart(6)} chars (~${tok(b.text.length)} tokens)${markWord(b)}`);
  }));
  const marks = [...body.system, ...body.messages.flatMap((m) => m.content)].filter((b) => b.cache_control).length;
  lines.push(`  roles: ${body.messages.map((m) => m.role).join(" / ")} · ${marks} cache mark${marks === 1 ? "" : "s"} · text in all ${chars} chars (~${tok(chars)} tokens at 3.5 chars a token; an estimate, §8.1)`);
  return { text: lines.join("\n"), bytes: Buffer.byteLength(json), chars, marks, sha256: createHash("sha256").update(json).digest("hex") };
}

// ---------------------------------------------------------------------------
// The network: one POST, plain or streamed
// ---------------------------------------------------------------------------
const secs = (ms) => Math.round(ms / 10) / 100;
const scrub = (s, key) => (key ? String(s).split(key).join("[key]") : String(s));

/**
 * The reply as far as it can be read from an unfinished JSON text whose first
 * key is "reply". Returns { found, text, done }.
 */
function readReplySoFar(buf) {
  const m = /^\s*\{\s*"reply"\s*:\s*"/.exec(buf);
  if (!m) return { found: false, text: "", done: false };
  let out = "";
  for (let i = m[0].length; i < buf.length; i++) {
    const c = buf[i];
    if (c === '"') return { found: true, text: out, done: true };
    if (c !== "\\") { out += c; continue; }
    if (i + 1 >= buf.length) break;                          // the escape is not complete yet
    const e = buf[i + 1];
    if (e === "u") {
      if (i + 6 > buf.length) break;
      out += String.fromCharCode(parseInt(buf.slice(i + 2, i + 6), 16)); i += 5;
    } else { out += ({ n: "\n", t: "\t", r: "\r", b: "\b", f: "\f" })[e] ?? e; i += 1; }
  }
  // The first half of a character JSON writes in two halves is held back (§3.8).
  const last = out.charCodeAt(out.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) out = out.slice(0, -1);
  return { found: true, text: out, done: false };
}

async function post(body, facts, key) {
  return fetch(MOCK_URL || API_URL, {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": facts.anthropic_version, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(600000),
  });
}

async function callPlain(body, facts, key) {
  const t0 = performance.now();
  const rec = { accepted: false, http_status: null, error: null, seconds: null, stop_reason: null, usage: null, model: null, text: null };
  try {
    const res = await post(body, facts, key);
    const raw = await res.text();
    rec.seconds = secs(performance.now() - t0);
    rec.http_status = res.status;
    rec.request_id = res.headers.get("request-id");
    if (!res.ok) { rec.error = scrub(raw, key); return rec; }       // the API's error, verbatim
    const j = JSON.parse(raw);
    rec.accepted = true;
    rec.stop_reason = j.stop_reason; rec.usage = j.usage || null; rec.model = j.model;
    rec.block_types = (j.content || []).map((b) => b.type);
    rec.text = (j.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
  } catch (e) {
    rec.seconds = secs(performance.now() - t0);
    rec.error = scrub(`${e?.name || "Error"}: ${e?.message || e}`, key);
  }
  return rec;
}

async function callStream(body, facts, key) {
  const t0 = performance.now();
  const at = () => secs(performance.now() - t0);
  const rec = { accepted: false, http_status: null, error: null, seconds: null, stop_reason: null, usage: null, model: null, text: null,
    stream: { first_event_s: null, first_text_delta_s: null, first_reply_char_s: null, last_reply_piece_s: null, reply_complete_s: null,
      reply_pieces: 0, reply_span_s: null, reply_key_first: null, reply_so_far_only_grew: true,
      text_deltas: 0, thinking_deltas: 0, events: {}, timeline: [] } };
  const st = rec.stream;
  try {
    const res = await post(body, facts, key);
    rec.http_status = res.status;
    rec.request_id = res.headers.get("request-id");
    if (!res.ok) { rec.error = scrub(await res.text(), key); rec.seconds = at(); return rec; }
    rec.accepted = true;
    const usage = {};
    let text = "", pending = "", lastReplyLen = 0, lastReply = "", replyDone = false;
    const types = [];
    const onEvent = (ev) => {
      if (st.first_event_s === null) st.first_event_s = at();
      st.events[ev.type] = (st.events[ev.type] || 0) + 1;
      if (ev.type === "message_start") { rec.model = ev.message?.model; Object.assign(usage, ev.message?.usage || {}); }
      else if (ev.type === "content_block_start") types.push(ev.content_block?.type);
      else if (ev.type === "content_block_delta") {
        if (ev.delta?.type === "thinking_delta") st.thinking_deltas++;
        if (ev.delta?.type !== "text_delta") return;
        st.text_deltas++;
        if (st.first_text_delta_s === null) st.first_text_delta_s = at();
        text += ev.delta.text;
        if (replyDone) return;
        const r = readReplySoFar(text);
        // What replySoFar returns must only ever grow: each value a beginning of the next (§3.8).
        if (!r.text.startsWith(lastReply)) st.reply_so_far_only_grew = false;
        lastReply = r.text;
        if (r.text.length > lastReplyLen) {
          // One "piece": one text event that made the readable reply longer.
          st.reply_pieces++;
          if (st.first_reply_char_s === null) st.first_reply_char_s = at();
          st.last_reply_piece_s = at();
          lastReplyLen = r.text.length;
          if (st.timeline.length < 400) st.timeline.push([at(), r.text.length]);
        }
        if (r.done) { replyDone = true; st.reply_complete_s = at(); st.reply_as_streamed = r.text; }
      } else if (ev.type === "message_delta") { rec.stop_reason = ev.delta?.stop_reason ?? rec.stop_reason; Object.assign(usage, ev.usage || {}); }
      else if (ev.type === "error") rec.error = scrub(JSON.stringify(ev), key);     // an error sent inside the stream, verbatim
    };
    const dec = new TextDecoder();
    for await (const chunk of res.body) {
      pending += dec.decode(chunk, { stream: true }).replace(/\r\n/g, "\n");
      let cut;
      while ((cut = pending.indexOf("\n\n")) >= 0) {
        const frame = pending.slice(0, cut); pending = pending.slice(cut + 2);
        const data = frame.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
        if (!data) continue;
        let ev; try { ev = JSON.parse(data); } catch { continue; }
        onEvent(ev);
      }
    }
    rec.seconds = at();
    rec.text = text; rec.usage = usage; rec.block_types = types;
    st.reply_chars = lastReplyLen;
    st.reply_key_first = text.trim() ? readReplySoFar(text).found : null;
    if (!replyDone) st.reply_as_streamed = lastReply;
    st.reply_span_s = st.first_reply_char_s === null ? null : secs((st.last_reply_piece_s - st.first_reply_char_s) * 1000);
    st.seconds_after_reply_complete = st.reply_complete_s === null ? null : secs((rec.seconds - st.reply_complete_s) * 1000);
  } catch (e) {
    rec.seconds = at();
    rec.error = scrub(`${e?.name || "Error"}: ${e?.message || e}`, key);
  }
  return rec;
}

function costOf(model, u) {
  const p = PRICE[model] || PRICE[String(model || "").replace(/-\d{8}$/, "")];
  if (!p || !u) return null;
  const w = u.cache_creation || {};
  const w1h = w.ephemeral_1h_input_tokens ?? 0, w5m = w.ephemeral_5m_input_tokens ?? 0;
  const wOther = Math.max(0, (u.cache_creation_input_tokens ?? 0) - w1h - w5m);        // no breakdown given: priced as one-hour, the dearer
  const usd = ((u.input_tokens ?? 0) * p.input + w5m * p.input * 1.25 + (w1h + wOther) * p.input * 2 + (u.cache_read_input_tokens ?? 0) * p.input * 0.1 + (u.output_tokens ?? 0) * p.output) / 1e6;
  return Math.round(usd * 10000) / 10000;
}

function digest(rec, schema, core, dims) {
  const u = rec.usage || {};
  const d = {
    accepted: rec.accepted, http_status: rec.http_status, error: rec.error, request_id: rec.request_id ?? null,
    stop_reason: rec.stop_reason, model: rec.model, seconds: rec.seconds,
    input_tokens: u.input_tokens ?? null, output_tokens: u.output_tokens ?? null,
    cache_creation_input_tokens: u.cache_creation_input_tokens ?? null, cache_read_input_tokens: u.cache_read_input_tokens ?? null,
    cache_creation: u.cache_creation ?? null,
    prompt_tokens_in_all: rec.usage ? (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) : null,
    block_types: rec.block_types ?? null,
    estimated_usd: costOf(rec.model, rec.usage),
    valid: false, schema_errors: null, reply_first: null, answer: null,
  };
  if (!rec.accepted) return d;
  if (rec.stop_reason === "refusal") { d.schema_errors = ["the model declined (stop_reason refusal)"]; return d; }
  if (rec.stop_reason === "max_tokens") { d.schema_errors = ["cut off at max_tokens; the JSON is incomplete"]; return d; }
  let parsed;
  try { parsed = JSON.parse(rec.text); } catch (e) { d.schema_errors = [`the answer is not JSON: ${e.message}`]; return d; }
  const errs = validate(schema, parsed);
  d.valid = !errs.length; d.schema_errors = errs.length ? errs : null;
  d.reply_first = Object.keys(parsed)[0] === "reply";
  d.answer = parsed;
  if ("reply" in parsed) d.reply_chars = String(parsed.reply).length;
  if (d.valid) {
    const s = asShown(parsed, core, dims);
    d.ops_offered = s.ops_offered; d.ops_rejected_by_validator = s.ops_rejected_by_validator; d.ops_with_no_matching_row = s.ops_with_no_matching_row;
  }
  // replySoFar over the real pieces (§11.2): what was read while it came is the final reply, or a beginning of it.
  if (rec.stream && rec.stream.reply_key_first && typeof parsed.reply === "string") {
    const got = rec.stream.reply_as_streamed ?? "";
    rec.stream.reply_so_far_matches_final = rec.stream.reply_so_far_only_grew && (rec.stream.reply_complete_s !== null ? got === parsed.reply : parsed.reply.startsWith(got));
  }
  return d;
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(HELP); return 0; }

  const core = await import(pathToFileURL(CORE).href);
  const src = readFileSync(HANDLER, "utf8");
  const H = loadHandler(src, core, args.strip);
  const facts = loadCallFacts(src, readFileSync(ENV_TS, "utf8"));
  const base = loadBase(args.base || BASE_DEFAULT, args);
  const dimsPath = findDims(args.dims);
  if (!dimsPath) { console.error(HOW_TO_DIMS); return 2; }
  const dims = loadDimsFile(dimsPath);
  const sc = buildScenario(args, H, facts, base, dims, dimsPath);
  const schema = threadSchema(H.PROPOSAL_SCHEMA);
  const maxTokens = args.maxTokens || DOC.max_tokens;
  const key = MOCK_URL ? "mock-key" : (process.env.ANTHROPIC_API_KEY || "");

  console.log(`Ask thread, Phase 0${args.dry ? " — DRY (no network call)" : MOCK_URL ? ` — MOCK (${MOCK_URL}; not the API, the numbers mean nothing)` : ""}`);
  console.log(`  handler     ${HANDLER.replace(REPO + "/", "")} (sha256 ${createHash("sha256").update(src).digest("hex").slice(0, 12)}; TypeScript read: ${H.strip})`);
  console.log(`  prompt      DRAWING_SPEC_PROMPT_V1, ${H.DRAWING_SPEC_PROMPT_V1.length} chars, ${core.OPS.length} operations on the card`);
  console.log(`  schema      PROPOSAL_SCHEMA + reply (first, required): [${schema.required.join(", ")}]`);
  console.log(`  from code   model ${facts.model} · thinking ${JSON.stringify(facts.thinking)} · effort ${facts.effort} · anthropic-version ${facts.anthropic_version} · max_tokens today ${facts.max_tokens_today}`);
  console.log(`  from doc    max_tokens ${maxTokens} · three cache marks, ttl ${DOC.ttl} · ${args.stream ? "stream: true on the three turns" : "NOT streamed (--no-stream)"} · scope at the head of each Send`);
  console.log(`  Base        ${base.path} → ${base.name} v${base.version}`);
  console.log(`  dimensions  ${dimsPath} (${dims.length} rows)`);
  console.log(`  marked      ${sc.marks.map((r) => `${r.feature} Ø${r.at.D} at (${r.at.pos.join(", ")}) depth ${r.text} ${r.tol}`).join(" · ")} · sheet ${sc.sheet} in view`);
  sc.asks.forEach((a, i) => console.log(`  turn ${i + 1}      [${sc.scopes[i]}${sc.scopeChangedOn.includes(i + 1) ? `, changed from ${sc.scopes[i - 1]}` : ""}] "${a}"`));
  if (!sc.scopeChangedOn.length) console.log("  note        the scope is the same on all three Sends; §11.2 asks for a change on the second, so that part is not exercised");
  console.log("");

  const ctx = {
    when: new Date().toISOString(), dry: args.dry, mock: MOCK_URL || undefined, node: process.version,
    handler_sha256: createHash("sha256").update(src).digest("hex"), strip: H.strip,
    prompt_chars: H.DRAWING_SPEC_PROMPT_V1.length, from_code: facts, from_doc: { ...DOC, max_tokens: maxTokens },
    base: { path: base.path, sha256: base.sha256, name: base.name, version: base.version },
    dimensions: { path: dimsPath, rows: dims.length, sha256: createHash("sha256").update(readFileSync(dimsPath)).digest("hex") },
    marked: sc.marks.map((r) => r.feature), sheet: sc.sheet, scopes: sc.scopes, scope_changed_on_turns: sc.scopeChangedOn, streamed: args.stream, asks: sc.asks,
    opening_context_chars: sc.openingContext.length,
  };

  // ---- dry: build the same bodies with stand-in answers, print, stop -----------
  if (args.dry) {
    const stand = [1, 2].map((t) => { const a = syntheticAnswer(t, sc); const e = validate(schema, a); if (e.length) die(`the stand-in answer does not fit the schema: ${e.join("; ")}`); return asShown(a, core, dims); });
    for (const s of stand) if (s.ops_rejected_by_validator || s.ops_with_no_matching_row) die("the stand-in answer's operations did not pass validateOps and the address check");
    const texts = stand.map((s) => s.text);
    const bodies = [1, 2, 3].map((k) => buildThreadRequest(k, sc, texts, facts, H, schema, maxTokens, args.stream));
    const named = args.onlyToday ? [] : [1, 2, 3].map((k) => [`call ${k} (turn ${k}, scope ${sc.scopes[k - 1]}${args.stream ? ", streamed" : ""})`, bodies[k - 1]]);
    if (args.onlyToday) { const t = buildTodayRequest(sc, facts, H); named.push(["call 1 (today's shape)", t], ["call 2 (today's shape, the same again)", t]); }
    else if (args.today) { const t = buildTodayRequest(sc, facts, H); named.push(["call 4 (today's shape)", t], ["call 5 (today's shape, the same again)", t]); }
    const described = named.map(([n, b]) => ({ name: n, ...describeBody(n, b) }));
    console.log("In a real run the assistant turns are the model's own answers, cut and written back as the engineer would see them; here they are stand-ins of the same shape.\n");
    for (const d of described) console.log(d.text + "\n");
    const p12 = extendsPrefix(bodies[0], bodies[1]), p23 = extendsPrefix(bodies[1], bodies[2]);
    console.log(`prefix check (marks aside): call 2 begins with all of call 1: ${p12 ? "yes" : "NO"} · call 3 begins with all of call 2: ${p23 ? "yes" : "NO"}`);
    if (!p12 || !p23) die("the requests do not extend each other; the cache could not hold");
    const sys = tok(H.DRAWING_SPEC_PROMPT_V1.length), open = tok(sc.openingContext.length);
    console.log(`estimate before the run: system ~${sys} + opening context ~${open} tokens; about ${named.length} calls of ~${sys + open + 600} input tokens. With the cache holding, well under one dollar in all (see README).`);
    console.log(`\nfirst 600 characters of the opening context:\n${sc.openingContext.slice(0, 600)}\n…\n\nthe first Send:\n${sc.sends[0]}\n\nthe head of the second Send:\n${sc.sends[1].split("\n\n")[0]}\n\nthe head of the third Send:\n${sc.sends[2].split("\n\n")[0]}\n\nthe second assistant-side stand-in:\n${texts[1]}`);
    console.log("\nNo network call was made. Nothing was written.");
    if (args.out) { writeFileSync(args.out, JSON.stringify({ ...ctx, requests: described.map(({ text, ...r }) => r), bodies: args.saveBodies ? named.map(([n, b]) => ({ name: n, body: b })) : undefined }, null, 1)); console.log(`dry report: ${resolve(args.out)}`); }
    return 0;
  }

  // ---- the run -------------------------------------------------------------------
  if (!key) { console.error("ANTHROPIC_API_KEY is not set in this shell. Set it and run again, or use --dry. (The key is never printed or written.)"); return 2; }
  const calls = [], bodiesOut = [];
  const shownTexts = [];
  const show = (name, d) => {
    const head = d.accepted ? `accepted · ${d.stop_reason}` : `NOT accepted${d.http_status ? ` (HTTP ${d.http_status})` : ""}`;
    console.log(`${name}: ${head} · ${d.seconds} s · in ${d.input_tokens ?? "—"} · cache write ${d.cache_creation_input_tokens ?? "—"} · cache read ${d.cache_read_input_tokens ?? "—"} · out ${d.output_tokens ?? "—"} · schema ${d.valid ? "valid" : "INVALID"}${d.estimated_usd != null ? ` · ~$${d.estimated_usd}` : ""}`);
    if (d.error) console.log(`  error, verbatim: ${d.error}`);
    if (d.schema_errors) console.log(`  ${d.schema_errors.slice(0, 6).join("\n  ")}`);
    if (d.answer) {
      if ("reply" in d.answer) console.log(`  reply: ${JSON.stringify(d.answer.reply)}`);
      console.log(`  request line: ${JSON.stringify(d.answer.summary)}`);
      console.log(`  operations ${d.answer.operations?.length ?? 0}${d.ops_rejected_by_validator ? ` (${d.ops_rejected_by_validator} refused by validateOps)` : ""}${d.ops_with_no_matching_row ? ` (${d.ops_with_no_matching_row} with an address that matches no row)` : ""}: ${(d.answer.operations || []).map((o) => `${o.op} ${o.args_json}`).join(" | ") || "—"}`);
      if (d.answer.refusals?.length) console.log(`  refusals: ${d.answer.refusals.map((r) => `${r.category}/${r.lives_in}: ${r.detail}`).join(" | ")}`);
      if (d.answer.questions?.length) console.log(`  questions: ${d.answer.questions.join(" | ")}`);
    }
  };

  const yes = (b) => (b === null || b === undefined ? "not measured" : b ? "YES" : "NO");
  // Today's request as the handler sends it now: unstreamed, one mark, the default lifetime.
  const runToday = async () => {
    const today = [];
    const body = buildTodayRequest(sc, facts, H);
    for (let i = 1; i <= 2; i++) {
      const rec = await callPlain(body, facts, key);
      const d = digest(rec, H.PROPOSAL_SCHEMA, core, dims);
      d.name = `call ${calls.length + 1} (today's shape, ${i} of 2)`; d.kind = "today"; d.request = describeBody(d.name, body); delete d.request.text;
      show(d.name, d);
      today.push(d); calls.push(d);
    }
    if (args.saveBodies) bodiesOut.push({ name: "today's shape", body });
    return today;
  };
  // Today's single mark. In the full run the thread calls marked the same system text minutes
  // before, so a read on the FIRST of today's two calls means the entry was already there and
  // nothing is shown about today's own mark. YES only when the first call wrote and read
  // nothing and the second read: the mark's own write, read back.
  const todayVerdict = (today) => {
    const [t1, t2] = today;
    const measured = today.length === 2 && t1.accepted && t2.accepted;
    const confounded = measured && (t1.cache_read_input_tokens ?? 0) > 0;
    const v = {
      todays_single_mark_first_call: measured ? { cache_write: t1.cache_creation_input_tokens ?? 0, cache_read: t1.cache_read_input_tokens ?? 0 } : null,
      todays_single_mark_second_call: measured ? { cache_write: t2.cache_creation_input_tokens ?? 0, cache_read: t2.cache_read_input_tokens ?? 0 } : null,
      todays_single_mark_confounded: measured ? confounded : null,
      todays_single_mark_writes_and_reads: !measured || confounded ? null : (t1.cache_creation_input_tokens ?? 0) > 0 && (t2.cache_read_input_tokens ?? 0) > 0,
    };
    const nums = measured ? `first call wrote ${t1.cache_creation_input_tokens ?? 0}, read ${t1.cache_read_input_tokens ?? 0}; second wrote ${t2.cache_creation_input_tokens ?? 0}, read ${t2.cache_read_input_tokens ?? 0}` : "a call was not accepted";
    const lines = [`  today's single mark writes on a first call and reads on a second: ${confounded ? "NOT SHOWN" : yes(v.todays_single_mark_writes_and_reads)}  (${nums})`];
    if (confounded) lines.push("    the first of the two already read, so the entry was there before it (the thread calls mark the same system text, or an earlier run did) and this says nothing about today's own mark. To settle it: wait an hour and run with --only-today.");
    return { v, lines };
  };
  const writeResults = (verdicts) => {
    const stamp = ctx.when.replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
    const out = args.out || join(HERE, `phase0-results-${stamp}.json`);
    const text = JSON.stringify({ ...ctx, verdicts, calls, bodies: args.saveBodies ? bodiesOut : undefined }, null, 1);
    if (key && text.includes(key)) die("the results would contain the key; nothing written");
    writeFileSync(out, text);
    console.log(`\nresults: ${out}`);
    console.log("Nothing was written to production and nothing was recorded in ai_usage_events.");
  };

  if (args.onlyToday) {
    const tv = todayVerdict(await runToday());
    console.log("\nVERDICT (docs/ASK_THREAD.md §3.4; only today's two calls were sent)");
    for (const l of tv.lines) console.log(l);
    writeResults({ only_today: true, ...tv.v });
    return tv.v.todays_single_mark_first_call ? 0 : 1;
  }

  let prev = null;
  for (let k = 1; k <= 3; k++) {
    const body = buildThreadRequest(k, sc, shownTexts, facts, H, schema, maxTokens, args.stream);
    const prefix_extends_previous = prev ? extendsPrefix(prev, body) : null;
    prev = body;
    const rec = args.stream ? await callStream(body, facts, key) : await callPlain(body, facts, key);
    const d = digest(rec, schema, core, dims);
    d.name = `call ${k} (turn ${k}, scope ${sc.scopes[k - 1]}${args.stream ? ", streamed" : ""})`; d.kind = "thread"; d.turn = k;
    d.scope = sc.scopes[k - 1]; d.scope_changed = sc.scopeChangedOn.includes(k);
    d.request = describeBody(d.name, body); delete d.request.text;
    d.prefix_extends_previous = prefix_extends_previous;
    d.assistant_turns_replayed = k - 1;
    if (rec.stream) d.stream = rec.stream;
    if (!d.valid) d.raw_text = rec.text;
    show(d.name, d);
    if (rec.stream && d.accepted) {
      const s = rec.stream;
      console.log(`  stream: first event ${s.first_event_s} s · first text ${s.first_text_delta_s} s · reply from ${s.first_reply_char_s} s to ${s.reply_complete_s} s in ${s.reply_pieces} piece${s.reply_pieces === 1 ? "" : "s"} (${s.reply_span_s} s from the first to the last) · end ${d.seconds} s · ${s.text_deltas} text events, ${s.thinking_deltas} thinking events · reply the first key: ${s.reply_key_first === null ? "no text" : s.reply_key_first ? "yes" : "NO"}`);
    }
    if (k < 3) {
      // What is replayed next: the answer as shown, or a stand-in if this call gave nothing usable,
      // so that the next call still tests whether our JSON is accepted as an assistant turn.
      if (d.valid) { shownTexts.push(asShown(d.answer, core, dims).text); d.replayed_as = "the answer as shown"; }
      else { shownTexts.push(asShown(syntheticAnswer(k, sc), core, dims).text); d.replayed_as = "a stand-in (this call gave no valid answer)"; console.log("  a stand-in answer is replayed in its place"); }
    }
    calls.push(d); if (args.saveBodies) bodiesOut.push({ name: d.name, body });
  }

  const today = args.today ? await runToday() : [];
  const tv = today.length ? todayVerdict(today) : null;

  // ---- verdicts ---------------------------------------------------------------------
  const [c1, c2, c3] = calls;
  const thread = [c1, c2, c3];
  const per = (f) => thread.map((c) => { const v = f(c); return v === null || v === undefined ? "—" : v; }).join(" / ");
  const threadSecs = thread.filter((c) => c.accepted).map((c) => c.seconds);
  const longest = threadSecs.length ? Math.max(...threadSecs) : null;
  // "reply is the first key": from the finished JSON when there is one, else from the streamed text.
  const replyFirst = (c) => (c.reply_first !== null ? c.reply_first : c.stream?.reply_key_first ?? null);
  const firsts = thread.map(replyFirst);
  const streamedOk = thread.filter((c) => c.stream && c.accepted);
  const withReply = streamedOk.filter((c) => c.stream.reply_complete_s !== null);
  // The call under the changed scope (§11.2).
  const cs = sc.scopeChangedOn.length ? calls[sc.scopeChangedOn[0] - 1] : null;
  const csOps = cs?.answer?.operations?.length ?? null;
  const verdicts = {
    assistant_json_turns_accepted: c2.accepted && c3.accepted,
    assistant_turns_were_real_answers: [c1, c2].every((c) => c.replayed_as === "the answer as shown"),
    answers_valid_against_schema: { call_1: c1.valid, call_2: c2.valid, call_3: c3.valid },
    reply_is_first_key: firsts.some((x) => x === false) ? false : firsts.every((x) => x === true) ? true : null,
    reply_is_first_key_per_call: firsts,
    scopes: sc.scopes,
    scope_changed_on_turn: sc.scopeChangedOn[0] ?? null,
    answer_under_changed_scope_valid: cs ? cs.valid : null,
    answer_under_changed_scope_operations: csOps,
    // A word search, not a judgement: whether the reply says what the scope did is for a reader.
    reply_under_changed_scope_names_the_scope: cs?.answer ? /\bscope\b|this drawing|whole drawing|this callout|\bcallout\b|\btemplate\b/i.test(String(cs.answer.reply ?? "")) : null,
    cache_write_on_call_1: c1.accepted ? (c1.cache_creation_input_tokens ?? 0) > 0 : null,
    // > 0 means entries of an earlier run (within the hour) were still there: call 1 then proves no write.
    cache_read_on_call_1: c1.accepted ? (c1.cache_read_input_tokens ?? 0) > 0 : null,
    cache_read_on_call_2: c2.accepted ? (c2.cache_read_input_tokens ?? 0) > 0 : null,
    cache_read_on_call_3: c3.accepted ? (c3.cache_read_input_tokens ?? 0) > 0 : null,
    cache_read_reaches_into_thread_on_call_3: c3.accepted && c2.accepted ? (c3.cache_read_input_tokens ?? 0) > (c2.cache_read_input_tokens ?? 0) : null,
    seconds_per_thread_call: thread.map((c) => c.seconds),
    median_seconds: threadSecs.length === 3 ? median(threadSecs) : null,
    longest_seconds: longest,
    stop_seconds: DOC.stop_seconds,
    longest_under_the_stop: longest === null ? null : longest < DOC.stop_seconds,
    longest_near_the_stop: longest === null ? null : longest >= NEAR_STOP_SECONDS,      // this script's line, see NEAR_STOP_SECONDS
    streamed: args.stream,
    streaming_accepted: args.stream ? thread.every((c) => c.accepted) : null,
    seconds_to_first_text_per_call: args.stream ? thread.map((c) => c.stream?.first_text_delta_s ?? null) : null,
    reply_pieces_per_call: args.stream ? thread.map((c) => c.stream?.reply_pieces ?? null) : null,
    reply_span_seconds_per_call: args.stream ? thread.map((c) => c.stream?.reply_span_s ?? null) : null,
    seconds_after_reply_complete_per_call: args.stream ? thread.map((c) => c.stream?.seconds_after_reply_complete ?? null) : null,
    // gradually = more than one piece on every call whose reply was read to its end; a lump = one piece.
    reply_arrives_in_pieces: !args.stream || !withReply.length ? null : withReply.every((c) => c.stream.reply_pieces > 1),
    reply_readable_before_the_end: !args.stream || !withReply.length ? null : withReply.every((c) => c.stream.seconds_after_reply_complete > 0.5),
    reply_so_far_matches_final: !args.stream || !streamedOk.some((c) => c.stream.reply_so_far_matches_final !== undefined) ? null : streamedOk.every((c) => c.stream.reply_so_far_matches_final !== false),
    ...(tv ? tv.v : {}),
    estimated_usd_in_all: calls.every((c) => c.estimated_usd != null || !c.accepted) ? Math.round(calls.reduce((n, c) => n + (c.estimated_usd || 0), 0) * 10000) / 10000 : null,
  };
  // What decision 11 names as a reason to stop or redesign before Phase 1, as far as a script can tell.
  const stops = [];
  if (!verdicts.assistant_json_turns_accepted) stops.push("our JSON as the assistant turns was not accepted (decision 11: the transcript form, designed before Phase 1)");
  if (args.stream && verdicts.streaming_accepted === false) stops.push("a streamed call with the strict schema and adaptive thinking was not accepted (decision 11: the build stops before Phase 1)");
  if (verdicts.reply_is_first_key === false) stops.push("reply was not the first key of an answer (decision 11: the build stops before Phase 1)");
  if (verdicts.reply_arrives_in_pieces === false) stops.push("the reply arrived in one lump (decision 11: the build stops before Phase 1)");
  if (verdicts.reply_so_far_matches_final === false) stops.push("what was read of the reply while it came is not a beginning of the final reply (this script's reader, or the stream, is wrong)");
  if (verdicts.longest_under_the_stop === false) stops.push(`a call took ${longest} s, past the ${DOC.stop_seconds}-second stop (decision 11: the token ceiling is lowered before Phase 1)`);
  verdicts.stop_before_phase_1 = stops;

  console.log("\nVERDICTS (docs/ASK_THREAD.md decision 11, §8.3, §11.2 Phase 0, §12)");
  console.log(`  our JSON accepted as the assistant turns (calls 2 and 3): ${yes(verdicts.assistant_json_turns_accepted)}${verdicts.assistant_turns_were_real_answers ? "" : "  (a stand-in was replayed for at least one turn)"}`);
  console.log(`  every answer valid against the schema:                    ${yes(Object.values(verdicts.answers_valid_against_schema).every(Boolean))}  ${JSON.stringify(verdicts.answers_valid_against_schema)}`);
  console.log(`  reply is the first key of every answer:                   ${yes(verdicts.reply_is_first_key)}  (per call: ${firsts.map((x) => (x === null ? "—" : x ? "yes" : "NO")).join(" / ")})`);
  if (cs) {
    console.log(`  the answer under the changed scope (turn ${cs.turn}, ${sc.scopes[cs.turn - 2]} → ${cs.scope}): schema ${cs.valid ? "valid" : "INVALID"} · ${csOps ?? "—"} operation${csOps === 1 ? "" : "s"} · the reply names the scope (a word search): ${yes(verdicts.reply_under_changed_scope_names_the_scope)}`);
    console.log("    whether that is the WHOLE proposal and whether the reply says what the scope did is for a reader; prompt version 1 does not ask for either.");
  } else console.log("  the answer under a changed scope:                         not measured (the scope was the same on all three Sends)");
  console.log(`  cache write on call 1:                                    ${yes(verdicts.cache_write_on_call_1)}  (wrote ${c1.cache_creation_input_tokens ?? "—"}, read ${c1.cache_read_input_tokens ?? "—"}${verdicts.cache_read_on_call_1 ? "; a read here is an earlier run's entry, still alive within the hour" : ""})`);
  console.log(`  cache reads > 0 on call 2:                                ${yes(verdicts.cache_read_on_call_2)}  (${c2.cache_read_input_tokens ?? "—"} of ${c2.prompt_tokens_in_all ?? "—"} prompt tokens)`);
  console.log(`  cache reads > 0 on call 3:                                ${yes(verdicts.cache_read_on_call_3)}  (${c3.cache_read_input_tokens ?? "—"} of ${c3.prompt_tokens_in_all ?? "—"})`);
  console.log(`  call 3 read more than call 2 (the thread itself is cached): ${yes(verdicts.cache_read_reaches_into_thread_on_call_3)}`);
  console.log(`  seconds to the end, per call: ${per((c) => c.seconds)} · median ${verdicts.median_seconds ?? "—"} s · longest ${longest ?? "—"} s`);
  console.log(`  the longest is under the ${DOC.stop_seconds}-second stop (§3.6):               ${yes(verdicts.longest_under_the_stop)}${verdicts.longest_near_the_stop ? `  NEAR IT: ${longest} s is at or past ${NEAR_STOP_SECONDS} s (this script's line; decision 11 says the ceiling is then lowered)` : ""}`);
  if (args.stream) {
    console.log(`  streamed with the strict schema and adaptive thinking, accepted: ${yes(verdicts.streaming_accepted)}`);
    console.log(`  seconds to the first piece of text, per call (the silent part): ${per((c) => c.stream?.first_text_delta_s)}`);
    console.log(`  the reply, per call: pieces ${per((c) => c.stream?.reply_pieces)} · seconds from its first to its last piece ${per((c) => c.stream?.reply_span_s)} · seconds from the reply complete to the end ${per((c) => c.stream?.seconds_after_reply_complete)}`);
    console.log(`  the reply arrives in pieces, not in a lump:               ${yes(verdicts.reply_arrives_in_pieces)}`);
    console.log(`  the reply is complete before the answer ends (> 0.5 s):   ${yes(verdicts.reply_readable_before_the_end)}`);
    console.log(`  the reply read while it came is the final reply:          ${yes(verdicts.reply_so_far_matches_final)}`);
  } else console.log("  streaming (decision 9 (b)):                               not measured (--no-stream)");
  if (tv) for (const l of tv.lines) console.log(l);
  console.log(`  estimated cost of this run: ${verdicts.estimated_usd_in_all != null ? "$" + verdicts.estimated_usd_in_all : "not computed"} (list price; an estimate, not an invoice)`);
  console.log(stops.length ? `  BEFORE PHASE 1 (decision 11):\n    - ${stops.join("\n    - ")}` : "  Nothing that decision 11 names as a reason to stop before Phase 1 was seen by this script.");
  console.log("  Whether the answers stay as good (§12) is for a reader: the replies, request lines and operations are printed above and are in the results file.");

  writeResults(verdicts);
  return stops.length ? 1 : 0;
}

main().then((code) => { process.exitCode = code; }, (e) => {
  if (e instanceof Stop) console.error(`STOPPED: ${e.message}`); else console.error(e);
  process.exitCode = 2;
});
