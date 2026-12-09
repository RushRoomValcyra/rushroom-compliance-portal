// BOM test agent — discovery (docs/BOM_TEST_AGENT.md "Discovery").
//
// Reads the code, never a hand-kept list: every action the portal functions
// dispatch on, every change kind the _shared core files export, every database
// function and trigger the migrations leave behind, and every place the
// frontend calls an action. A new action is found on the next run.
//
// Pure file reading; no network, no database.
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, resolve, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_DEFAULT = resolve(HERE, "../..");

/** The tables that ARE the BOM area. An action is in scope when it writes one
 *  of them, or calls a database function that does. Tables added by a new
 *  migration join automatically when their name matches BOM_TABLE_PATTERN. */
export const BOM_TABLE_PATTERN = /^(bom_edges|bom_components|bom_change_log|bom_component_history|bom_component_versions|component_metadata|planner_mappings|planner_catalog_entries|component_variant_(groups|members)|variant_attribute(s|_values)|product_famil(ies|y_groups|y_offers|y_members)|family_attribute(s|_values)|naming_(series|sizes|terms)|storefront_geometry_\w+|cad_geometry_exports|saved_configurations|component_routing_steps)$/;

/** Reads that belong to the BOM screens even though they write nothing. */
const BOM_READ_PATTERN = /(Bom|Components?$|ComponentSummary|ComponentHistory|ComponentChangelog|ParentCounts|previewDelete|Stocked|Planner|Variant|Family|Families|Storefront|Naming|Assembl|Children|Parents|MoveTargets|KeyProposal|KeyImpact|PreAssembly|resolve)/;

/** What the name promises: these change nothing. */
export const READ_NAME = /^(list|get|preview|check|resolve|propose|scan|lookup)/;

/** Writes to bom_components that belong to other areas (drawings, CAD, costs,
 *  suppliers, documents). Their action names say so. */
const OTHER_AREA = /(Drawing|Cad|Surgery|Supplier|Document|Passport|Standard|Directive|Cost|Image|Upload|Classification|Requirement|Template|PartType|Materials\b|ComponentMaterial|Operation|CustomSpec|Step$|^addStep|Render|Interpretation|Deviation|Clause|^org|^platform|^admin|^mfa|User$|Password|^login|billing)/i;

function blockEnd(src, openIdx) {
  // openIdx is at a "{" — return the index of its matching "}". Skips strings,
  // template literals, regex-ish slashes are rare enough in handler code that
  // strings + comments are what matter.
  let depth = 0, i = openIdx;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") { i = src.indexOf("\n", i); if (i < 0) return n; continue; }
    if (c === "/" && src[i + 1] === "*") { i = src.indexOf("*/", i) + 2; continue; }
    if (c === '"' || c === "'") { i++; while (i < n && src[i] !== c) { if (src[i] === "\\") i++; i++; } i++; continue; }
    if (c === "`") { i++; while (i < n && src[i] !== "`") { if (src[i] === "\\") i++; else if (src[i] === "$" && src[i + 1] === "{") { const e = blockEnd(src, i + 1); i = e; } i++; } i++; continue; }
    if (c === "{") depth++;
    else if (c === "}") { depth--; if (depth === 0) return i; }
    i++;
  }
  return n;
}
const lineOf = (src, idx) => src.slice(0, idx).split("\n").length;

let KNOWN_TABLES = new Set();
function tablesIn(text) {
  // Any client alias: tdb("x"), db.from("x"), sdb("x") … followed by its verb.
  const reads = new Set(), writes = new Set(), rpcs = new Set();
  const re = /\(\s*"([a-z_0-9]+)"\s*\)\s*\.\s*(select|insert|update|upsert|delete)\b/g;
  let m;
  while ((m = re.exec(text))) if (KNOWN_TABLES.has(m[1])) (m[2] === "select" ? reads : writes).add(m[1]);
  const rr = /\.rpc\(\s*"([a-z_0-9]+)"/g;
  while ((m = rr.exec(text))) rpcs.add(m[1]);
  // A function name handed over as a string (rpc(fn, …) with fn chosen by kind).
  const fr = /"((?:bom|variant|component|planner|storefront|naming)_[a-z_0-9]+)"/g;
  while ((m = fr.exec(text))) if (KNOWN_FUNCTIONS.has(m[1])) rpcs.add(m[1]);
  return { reads, writes, rpcs };
}
let KNOWN_FUNCTIONS = new Set();

function functionsOf(src) {
  // top-level (or exported) named functions and const arrows: name → body text
  const out = new Map();
  const re = /(?:^|\n)(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_]+)\s*\(|(?:^|\n)(?:export\s+)?const\s+([A-Za-z0-9_]+)\s*=\s*(?:async\s*)?\(/g;
  let m;
  while ((m = re.exec(src))) {
    const name = m[1] || m[2];
    const open = src.indexOf("{", src.indexOf(")", m.index + m[0].length - 1));
    if (open < 0) continue;
    const end = blockEnd(src, open);
    if (end - open < 200000) out.set(name, src.slice(open, end + 1));
  }
  return out;
}

function parseMigrations(repo) {
  const dir = join(repo, "supabase/migrations");
  const files = readdirSync(dir).filter((f) => /^\d+.*\.sql$/.test(f)).sort();
  const functions = new Map(), triggers = new Map(), tables = new Map(), dropped = new Set();
  for (const f of files) {
    const sqlText = readFileSync(join(dir, f), "utf8");
    let m;
    const fr = /create\s+(?:or\s+replace\s+)?function\s+(?:public\.)?([a-z_0-9]+)\s*\(([\s\S]*?)\)(\s*returns\b[\s\S]*?)\bas\s+(\$[a-z_]*\$)([\s\S]*?)\4/gi;
    while ((m = fr.exec(sqlText))) {
      const body = m[5];
      const writes = new Set(), reads = new Set();
      let t;
      const wr = /\b(?:insert\s+into|update|delete\s+from)\s+(?:only\s+)?(?:public\.)?([a-z_0-9]+)/gi;
      while ((t = wr.exec(body))) if (!/^(set|of|or)$/i.test(t[1])) writes.add(t[1].toLowerCase());
      const rd = /\b(?:from|join)\s+(?:public\.)?([a-z_0-9]+)/gi;
      while ((t = rd.exec(body))) reads.add(t[1].toLowerCase());
      const calls = new Set();
      const cr = /\b(?:public\.)?([a-z_0-9]{6,})\s*\(/gi;
      while ((t = cr.exec(body))) calls.add(t[1].toLowerCase());
      // An overload in the same file (an old signature kept as a wrapper) is the
      // same function to the agent: keep what either of them touches.
      const prev = functions.get(m[1].toLowerCase());
      if (prev && prev.migration === f) { for (const x of prev.writes) writes.add(x); for (const x of prev.reads) reads.add(x); for (const x of prev.calls) calls.add(x); }
      functions.set(m[1].toLowerCase(), {
        name: m[1].toLowerCase(), migration: f, args: (prev && prev.migration === f && prev.args.length > m[2].length ? prev.args : m[2]).replace(/\s+/g, " ").trim(),
        returns_trigger: /returns\s+trigger/i.test(m[3]), security_definer: /security\s+definer/i.test(m[3] + sqlText.slice(m.index + m[0].length, m.index + m[0].length + 120)),
        writes: [...writes], reads: [...reads], calls: [...calls],
        raises: [...new Set((body.match(/raise\s+exception\s+'([^']+)'/gi) || []).map((x) => x.replace(/raise\s+exception\s+'/i, "").replace(/'$/, "")))],
      });
    }
    const dr = /drop\s+function\s+(?:if\s+exists\s+)?(?:public\.)?([a-z_0-9]+)/gi;
    while ((m = dr.exec(sqlText))) { const n = m[1].toLowerCase(); if (!new RegExp(`create\\s+(or\\s+replace\\s+)?function\\s+(public\\.)?${n}\\b`, "i").test(sqlText.slice(m.index))) { functions.delete(n); dropped.add(n); } }
    const tr = /create\s+(?:or\s+replace\s+)?(?:constraint\s+)?trigger\s+([a-z_0-9]+)\s+((?:before|after|instead\s+of)[\s\S]*?)\s+on\s+(?:public\.)?([a-z_0-9]+)[\s\S]*?execute\s+(?:function|procedure)\s+(?:public\.)?([a-z_0-9]+)/gi;
    while ((m = tr.exec(sqlText))) triggers.set(`${m[3].toLowerCase()}.${m[1].toLowerCase()}`, { name: m[1].toLowerCase(), table: m[3].toLowerCase(), timing: m[2].replace(/\s+/g, " ").trim().toLowerCase(), fn: m[4].toLowerCase(), migration: f });
    const dt = /drop\s+trigger\s+(?:if\s+exists\s+)?([a-z_0-9]+)\s+on\s+(?:public\.)?([a-z_0-9]+)/gi;
    while ((m = dt.exec(sqlText))) { const k = `${m[2].toLowerCase()}.${m[1].toLowerCase()}`; if (!new RegExp(`create\\s+(or\\s+replace\\s+)?(constraint\\s+)?trigger\\s+${m[1]}\\b`, "i").test(sqlText.slice(m.index))) triggers.delete(k); }
    const ct = /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?([a-z_0-9]+)/gi;
    while ((m = ct.exec(sqlText))) if (!tables.has(m[1].toLowerCase())) tables.set(m[1].toLowerCase(), f);
  }
  return { files, functions, triggers, tables };
}

/** Everything a database function can write, following the functions it calls. */
function closeDbWrites(functions) {
  const memo = new Map();
  const walk = (name, seen) => {
    if (memo.has(name)) return memo.get(name);
    const f = functions.get(name); if (!f || seen.has(name)) return new Set();
    seen.add(name);
    const w = new Set(f.writes);
    for (const c of f.calls) if (functions.has(c) && c !== name) for (const x of walk(c, seen)) w.add(x);
    memo.set(name, w); return w;
  };
  for (const n of functions.keys()) walk(n, new Set());
  return memo;
}

export function discover(repo = REPO_DEFAULT) {
  const fnRoot = join(repo, "supabase/functions");
  const mig = parseMigrations(repo);
  const dbWrites = closeDbWrites(mig.functions);
  KNOWN_TABLES = new Set(mig.tables.keys());
  KNOWN_FUNCTIONS = new Set(mig.functions.keys());
  const isBomTable = (t) => BOM_TABLE_PATTERN.test(t);

  // --- 1. actions --------------------------------------------------------
  const sources = [];
  for (const fn of ["portal-api", "portal-ai", "portal-cellar"]) {
    const d = join(fnRoot, fn);
    if (!existsSync(d)) continue;
    const walk = (dir) => { for (const e of readdirSync(dir, { withFileTypes: true })) { const p = join(dir, e.name); if (e.isDirectory()) walk(p); else if (/\.ts$/.test(e.name)) sources.push({ fn, path: p, src: readFileSync(p, "utf8") }); } };
    walk(d);
  }
  const helpers = new Map(); // helper name → body (all function files + _shared .ts)
  for (const s of sources) for (const [k, v] of functionsOf(s.src)) if (!helpers.has(k)) helpers.set(k, v);
  for (const f of readdirSync(join(fnRoot, "_shared"))) if (/\.(ts|mjs)$/.test(f)) for (const [k, v] of functionsOf(readFileSync(join(fnRoot, "_shared", f), "utf8"))) if (!helpers.has(k)) helpers.set(k, v);

  const closure = (text) => {
    const acc = { reads: new Set(), writes: new Set(), rpcs: new Set(), helpers: new Set() };
    const seen = new Set();
    const visit = (t, depth) => {
      const x = tablesIn(t);
      for (const k of ["reads", "writes", "rpcs"]) for (const v of x[k]) acc[k].add(v);
      if (depth >= 3) return;
      const cr = /\b([A-Za-z_][A-Za-z0-9_]{3,})\s*\(/g; let m;
      while ((m = cr.exec(t))) { const h = m[1]; if (helpers.has(h) && !seen.has(h)) { seen.add(h); acc.helpers.add(h); visit(helpers.get(h), depth + 1); } }
    };
    visit(text, 0);
    return acc;
  };

  const actions = new Map();
  const sets = new Map(); // NAME_ACTIONS → [names], file
  for (const s of sources) {
    let m;
    const sr = /export\s+const\s+([A-Z_]+_ACTIONS)\s*=\s*new\s+Set\(\s*\[([\s\S]*?)\]\s*\)/g;
    while ((m = sr.exec(s.src))) sets.set(m[1], { names: [...m[2].matchAll(/"([A-Za-z0-9_]+)"/g)].map((x) => x[1]), file: relative(repo, s.path) });
    const ar = /if\s*\(\s*(?:action\s*===\s*"[A-Za-z0-9_]+"\s*(?:\|\|\s*)?)+[^)\n]*\)\s*(\{|return\b)/g;
    while ((m = ar.exec(s.src))) {
      const names = [...m[0].matchAll(/action\s*===\s*"([A-Za-z0-9_]+)"/g)].map((x) => x[1]);
      const braced = m[1] === "{";
      const open = m.index + m[0].length - 1;
      const end = braced ? blockEnd(s.src, open) : s.src.indexOf("\n", open);
      const text = s.src.slice(braced ? open : m.index, end + 1);
      for (const name of names) {
        const prev = actions.get(name);
        // An action can be mentioned twice (a service-key path ahead of the
        // session path). Keep the longest block, remember both.
        const entry = { name, fn: s.fn, file: relative(repo, s.path), line: lineOf(s.src, m.index), end_line: lineOf(s.src, end), text };
        if (!prev || text.length > prev.text.length) actions.set(name, { ...entry, also: prev ? [{ file: prev.file, line: prev.line }] : [] });
        else prev.also.push({ file: entry.file, line: entry.line });
      }
    }
  }
  // Actions served by a handler file: the handler's opening lines carry the
  // role check for all of them, and an action without a block of its own (the
  // last one, reached by falling through) is the rest of the handler.
  for (const [setName, s] of sets) {
    const src = readFileSync(join(repo, s.file), "utf8");
    const fns = [...functionsOf(src)].filter(([k]) => /^handle/.test(k));
    for (const n of s.names) {
      const h = fns.find(([, body]) => body.includes(`"${n}"`)) || fns[fns.length - 1];
      const body = h ? h[1] : "";
      const a = actions.get(n);
      if (a && a.file === s.file) { a.handler_head = body.slice(0, 700); a.set = setName; if (a.text.length < 160) a.text += "\n" + body; }
      else if (!a) {
        const i = h ? src.indexOf(body) : 0;
        actions.set(n, { name: n, fn: "portal-api", file: s.file, line: lineOf(src, i), end_line: lineOf(src, i + body.length), text: body, handler_head: body.slice(0, 700), also: [], set: setName, fallthrough: true });
      }
    }
  }

  // --- 2. UI callers -----------------------------------------------------
  const ui = new Map();
  const assets = join(repo, "assets");
  for (const f of readdirSync(assets)) {
    if (!/\.(js|mjs)$/.test(f)) continue;
    const src = readFileSync(join(assets, f), "utf8");
    const re = /(?:API|PortalAPI|api)\.(?:post|call|stream)\(\s*[A-Za-z_.]*\s*,\s*["']([A-Za-z0-9_]+)["']|\bapi\(\s*["']([A-Za-z0-9_]+)["']/g;
    let m;
    while ((m = re.exec(src))) { const n = m[1] || m[2]; if (!ui.has(n)) ui.set(n, []); ui.get(n).push(`assets/${f}:${lineOf(src, m.index)}`); }
  }

  // --- 3. describe + scope ----------------------------------------------
  // An admin check belongs to the action it stands under. In a handler that serves several actions, the check
  // after `action === "another"` is that other action's: getBomTestRun (reached by falling through) was read as
  // admin only because markBomReviewDeployed's check stands above it.
  const adminGate = (a) => {
    const m = /if\s*\(\s*!(?:ctx\.)?isAdmin\s*\)\s*return/.exec(a.text.slice(0, 900));
    if (!m) return false;
    const named = [...a.text.slice(0, m.index).matchAll(/action\s*===\s*"([A-Za-z0-9_]+)"/g)].map((x) => x[1]);
    return !named.length || named[named.length - 1] === a.name;
  };
  const list = [];
  for (const a of actions.values()) {
    const c = closure(a.text);
    const dbw = new Set();
    for (const r of c.rpcs) for (const w of dbWrites.get(r) || []) dbw.add(w);
    const writes = new Set([...c.writes, ...dbw]);
    const params = new Set();
    let m;
    const pr = /\b(?:body|b)\.([a-zA-Z_][a-zA-Z0-9_]*)/g;
    while ((m = pr.exec(a.text))) if (!["token", "action"].includes(m[1])) params.add(m[1]);
    const ds = /const\s*\{([^}]+)\}\s*=\s*(?:body|b)\b/g;
    while ((m = ds.exec(a.text))) for (const p of m[1].split(",")) { const k = p.split(/[:=]/)[0].trim(); if (/^[a-zA-Z_]\w*$/.test(k)) params.add(k); }
    const head = a.text.slice(0, 1500);
    const gateText = (a.handler_head || "") + a.text.slice(0, 2500);
    const gate = /operationsServiceRefusal|serviceRefusal/.test(head) ? "service_key"
      : adminGate(a) ? "admin"
      : /role\s*!==\s*"rushroom"/.test(gateText) ? "rushroom" : "session";
    const bomWrites = [...writes].filter(isBomTable).filter((t) => t !== "bom_component_history");
    const bomReads = [...c.reads].filter(isBomTable);
    const inSet = [...sets].find(([, s]) => s.names.includes(a.name));
    const otherArea = OTHER_AREA.test(a.name);
    const structural = bomWrites.some((t) => t !== "bom_components");
    let scope = null;
    if (a.fn !== "portal-api") scope = null;
    else if (structural && !otherArea) scope = `writes ${bomWrites.filter((t) => t !== "bom_components").slice(0, 3).join(", ")}`;
    else if (bomWrites.length && !otherArea) scope = `writes ${bomWrites.slice(0, 3).join(", ")}`;
    else if (inSet && /CONSISTENCY|IMPACT|REPLACE|VARIANT|KEY_PROPOSAL|NAMING|STOREFRONT_GEOMETRY/.test(inSet[0])) scope = `in ${inSet[0]}`;
    else if (bomReads.length && !otherArea && (BOM_READ_PATTERN.test(a.name) || bomReads.some((t) => !/^bom_component/.test(t) && t !== "component_metadata"))) scope = `reads ${bomReads.slice(0, 3).join(", ")}`;
    else if (!otherArea && READ_NAME.test(a.name) && /Bom|previewDelete|ComponentSummary/.test(a.name)) scope = "a BOM screen read";
    list.push({
      name: a.name, fn: a.fn, file: a.file, line: a.line, end_line: a.end_line,
      gate, params: [...params].sort(),
      reads: [...c.reads].sort(), writes: [...writes].sort(), rpcs: [...c.rpcs].sort(),
      kind: READ_NAME.test(a.name) ? "read" : "write",
      writes_while_reading: READ_NAME.test(a.name) ? [...writes].filter((t) => isBomTable(t) && t !== "bom_component_history") : [],
      ui: ui.get(a.name) || [],
      set: inSet ? inSet[0] : null,
      scope,
      errors: [...new Set([...a.text.matchAll(/json\(\{\s*error:\s*"([^"]{4,140})"/g)].map((x) => x[1]))].slice(0, 12),
    });
  }
  list.sort((x, y) => x.name.localeCompare(y.name));

  // --- 4. change kinds in the _shared cores -----------------------------
  const kinds = [];
  for (const f of readdirSync(join(fnRoot, "_shared")).sort()) {
    if (!/-core\.mjs$/.test(f) || !/^(bom|variant|family|key|naming|replace|storefront|planner|assembly)/.test(f)) continue;
    const src = readFileSync(join(fnRoot, "_shared", f), "utf8");
    let m;
    const kr = /export\s+const\s+([A-Z_]*KINDS?[A-Z_]*)\s*=\s*(\[[\s\S]*?\]|\{[\s\S]*?\n\}|new\s+Set\(\[[\s\S]*?\]\))/g;
    while ((m = kr.exec(src))) {
      const body = m[2];
      const vals = body.trim().startsWith("{")
        ? [...body.matchAll(/^\s*([a-z_]+)\s*:/gm)].map((x) => x[1])
        : [...body.matchAll(/["']([a-z_]+)["']/g)].map((x) => x[1]);
      if (vals.length) kinds.push({ file: `supabase/functions/_shared/${f}`, export: m[1], kinds: [...new Set(vals)] });
    }
  }

  // --- 5. database functions and triggers on BOM tables ------------------
  const dbFunctions = [...mig.functions.values()]
    .map((f) => ({ ...f, all_writes: [...(dbWrites.get(f.name) || [])].sort() }))
    .filter((f) => f.all_writes.some(isBomTable) || f.reads.some(isBomTable))
    .map(({ calls, ...f }) => ({ ...f, called_by: list.filter((a) => a.rpcs.includes(f.name)).map((a) => a.name) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const triggers = [...mig.triggers.values()].filter((t) => isBomTable(t.table)).sort((a, b) => (a.table + a.name).localeCompare(b.table + b.name));

  const bomActions = list.filter((a) => a.scope);
  return {
    generated_from: { migrations: mig.files.length, last_migration: mig.files[mig.files.length - 1] },
    actions: bomActions,
    // Found, and left to their own area's tests. Those that still write a BOM
    // table are named, so the choice can be seen and questioned.
    out_of_scope: list.filter((a) => !a.scope).map((a) => a.name),
    other_area_writes: list.filter((a) => !a.scope && a.fn === "portal-api" && a.writes.some((t) => isBomTable(t) && !/^bom_component/.test(t) && t !== "component_metadata")).map((a) => a.name),
    kinds, db_functions: dbFunctions, triggers,
    bom_tables: [...mig.tables.keys()].filter(isBomTable).sort(),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const inv = discover(process.argv[2] ? resolve(process.argv[2]) : undefined);
  if (process.argv.includes("--json")) console.log(JSON.stringify(inv, null, 1));
  else {
    console.log(`${inv.actions.length} BOM actions, ${inv.kinds.reduce((n, k) => n + k.kinds.length, 0)} change kinds, ${inv.db_functions.length} database functions, ${inv.triggers.length} triggers`);
    for (const a of inv.actions) console.log(`${a.kind === "write" ? "W" : "r"} ${a.gate.padEnd(11)} ${a.name.padEnd(34)} ${a.scope}${a.ui.length ? "" : "  [no button]"}`);
  }
}
