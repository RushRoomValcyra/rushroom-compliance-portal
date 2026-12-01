// Test helper: portal-api run under node against an in-memory database.
// Used by tests/drawing-templates-phase6-sim.test.mjs. Not a model of Postgres:
// no CHECK, no foreign key, and only the unique keys the phase 6 code leans on.
import { randomUUID } from "node:crypto";

// ---------------------------------------------------------------------------
// A small stand-in for the supabase-js client: enough of the query builder for
// portal-api's Drawing Templates actions. Projection is honoured (a column
// that was not selected is not on the row), so a read of an unselected column
// shows up here as it would in production.
// ---------------------------------------------------------------------------

export function makeDb({ cap = null } = {}) {
  // `cap`: the most rows one select answers (PostgREST's 1000), so a read that is not paged shows as cut short.
  const tables = new Map();
  const files = new Map();       // storage path → text
  const log = [];
  const T = (name) => { if (!tables.has(name)) tables.set(name, []); return tables.get(name); };
  let clock = Date.parse("2026-11-28T10:00:00Z");
  const now = () => new Date((clock += 1000)).toISOString();
  const DEFAULTS = {
    drawing_template_changes: () => ({ level: "type", origin: "page", state: "sandbox", rev: 1, operations: [], try_component_ids: [], created_at: now(), updated_at: now() }),
    drawing_template_items: () => ({ status: "queued", created_at: now(), job_id: null, summary: null, error: null, taken_at: null, finished_at: null }),
    drawing_render_jobs: () => ({ created_at: now(), requested_at: now(), result: null, error: null, finished_at: null }),
    drawing_spec_versions: () => ({ created_at: now(), origin: "mac" }),
    drawing_render_specs: () => ({ updated_at: now(), level: "legacy", portal_owned: false, template: false }),
    platform_audit: () => ({ created_at: now() }),
    // The Ask thread (0074): real time, so the 180 s rule reads a fresh turn as pending.
    drawing_spec_turns: () => ({ created_at: new Date().toISOString(), accepted: null, answered_at: null, error: null, thread_closed_at: null, thread_closed_reason: null, thread_step_id: null, thread_moved: null }),
  };
  const unique = (table, row, self) => {
    if (table === "drawing_template_changes" && row.state === "put_forward") {
      const clash = T(table).find((r) => r !== self && r.state === "put_forward" && r.organization_id === row.organization_id
        && (row.level === "base" ? r.level === "base" : r.level !== "base" && r.part_type_id === row.part_type_id));
      if (clash) return 'duplicate key value violates unique constraint "idx_drawing_template_changes_one_put_forward"';
    }
    if (table === "drawing_spec_turns" && row.thread_id != null) {
      const place = T(table).find((r) => r !== self && r.organization_id === row.organization_id && r.thread_id === row.thread_id && Number(r.thread_seq) === Number(row.thread_seq));
      if (place) return 'duplicate key value violates unique constraint "idx_drawing_spec_turns_place"';
      const open = (r) => r.thread_key != null && Number(r.thread_seq) === 1 && (r.thread_closed_at ?? null) === null;
      if (open(row) && T(table).find((r) => r !== self && r.organization_id === row.organization_id && r.thread_key === row.thread_key && open(r))) {
        return 'duplicate key value violates unique constraint "idx_drawing_spec_turns_one_open"';
      }
    }
    if (table === "drawing_spec_versions") {
      const clash = T(table).find((r) => r !== self && r.organization_id === row.organization_id && r.name === row.name && Number(r.version) === Number(row.version));
      if (clash) return 'duplicate key value violates unique constraint "drawing_spec_versions_organization_id_name_version_key"';
    }
    return null;
  };

  const pathOf = (r, c) => {
    const m = /^([a-z_0-9]+)->>?([a-z_0-9]+)$/i.exec(c);
    if (!m) return r[c];
    const o = r[m[1]];
    return o && typeof o === "object" ? o[m[2]] : null;
  };
  class Q {
    constructor(table) { this.table = table; this.filters = []; this.op = "select"; this.cols = "*"; this.orders = []; this.max = null; this.single = false; this.opts = {}; this.returning = false; }
    select(cols = "*", opts = {}) { if (this.op === "select") { this.cols = cols; this.opts = opts; } else { this.returning = true; this.cols = cols; } return this; }
    insert(rows) { this.op = "insert"; this.rows = Array.isArray(rows) ? rows : [rows]; return this; }
    upsert(rows, opts) { this.op = "upsert"; this.rows = Array.isArray(rows) ? rows : [rows]; this.conflict = String(opts?.onConflict || "id").split(","); return this; }
    update(patch) { this.op = "update"; this.patch = patch; return this; }
    delete() { this.op = "delete"; return this; }
    eq(c, v) { this.filters.push((r) => r[c] === v); return this; }
    neq(c, v) { this.filters.push((r) => r[c] !== v); return this; }
    in(c, vs) { this.filters.push((r) => vs.includes(r[c])); return this; }
    // A JSON path "col->key" / "col->>key" reads one key of a jsonb column (->> as text: a JSON null is NULL).
    is(c, v) { this.filters.push((r) => (pathOf(r, c) ?? null) === v); return this; }
    lt(c, v) { this.filters.push((r) => r[c] != null && r[c] < v); return this; }
    gte(c, v) { this.filters.push((r) => r[c] != null && r[c] >= v); return this; }
    gt(c, v) { this.filters.push((r) => r[c] != null && r[c] > v); return this; }
    lte(c, v) { this.filters.push((r) => r[c] != null && r[c] <= v); return this; }
    not(c, op, v) {
      if (op === "is") this.filters.push((r) => (pathOf(r, c) ?? null) !== v);
      else if (op === "in") { const set = String(v).replace(/^\(|\)$/g, "").split(",").map((x) => x.replace(/^"|"$/g, "")); this.filters.push((r) => !set.includes(r[c])); }
      else throw new Error(`fake db: not ${op}`);
      return this;
    }
    order(c, o = {}) { this.orders.push([c, o.ascending !== false]); return this; }
    limit(n) { this.max = n; return this; }
    range(from, to) { this.from = from; this.to = to; return this; }
    maybeSingle() { this.single = true; return this; }
    project(r) {
      if (this.cols === "*" || !this.cols) return { ...r };
      const out = {};
      for (const c of String(this.cols).split(",").map((x) => x.trim()).filter(Boolean)) out[c] = r[c] === undefined ? null : r[c];
      return out;
    }
    run() {
      const rows = T(this.table);
      const match = (r) => this.filters.every((f) => f(r));
      log.push(`${this.op} ${this.table}`);
      if (this.op === "insert" || this.op === "upsert") {
        const made = [];
        for (const raw of this.rows) {
          let existing = null;
          if (this.op === "upsert") existing = rows.find((r) => this.conflict.every((k) => r[k] === raw[k])) || null;
          if (existing) { Object.assign(existing, raw); made.push(existing); continue; }
          const row = { id: randomUUID(), ...(DEFAULTS[this.table]?.() || {}), ...raw };
          const err = unique(this.table, row, null);
          if (err) return { data: null, error: { message: err, code: "23505" } };
          rows.push(row); made.push(row);
        }
        const out = made.map((r) => this.project(r));
        return { data: this.returning ? (this.single ? out[0] ?? null : out) : null, error: null };
      }
      if (this.op === "update") {
        // A test may make one update answer an error, as supabase-js does (it never throws): db.failWrite(table, patch) → message | null.
        const forced = typeof db.failWrite === "function" ? db.failWrite(this.table, this.patch) : null;
        if (forced) return { data: null, error: { message: forced } };
        const hit = rows.filter(match);
        for (const r of hit) {
          const err = unique(this.table, { ...r, ...this.patch }, r);
          if (err) return { data: null, error: { message: err, code: "23505" } };
        }
        for (const r of hit) Object.assign(r, this.patch);
        const out = hit.map((r) => this.project(r));
        return { data: this.returning ? (this.single ? out[0] ?? null : out) : null, error: null };
      }
      if (this.op === "delete") {
        const hit = rows.filter(match);
        tables.set(this.table, rows.filter((r) => !hit.includes(r)));
        return { data: this.returning ? hit.map((r) => this.project(r)) : null, error: null };
      }
      // A test may make one read answer an error, as supabase-js does (it never throws): db.failRead(table, cols) → message | null.
      const forcedRead = typeof db.failRead === "function" ? db.failRead(this.table, this.cols) : null;
      if (forcedRead) return { data: null, error: { message: forcedRead } };
      let hit = rows.filter(match);
      for (const [c, asc] of [...this.orders].reverse()) {
        hit = [...hit].sort((a, b) => (a[c] === b[c] ? 0 : (a[c] ?? "") < (b[c] ?? "") ? -1 : 1) * (asc ? 1 : -1));
      }
      if (this.opts.head) return { data: null, count: hit.length, error: null };
      if (this.from != null) hit = hit.slice(this.from, this.to + 1);
      if (this.max != null) hit = hit.slice(0, this.max);
      if (cap != null) hit = hit.slice(0, cap);
      const out = hit.map((r) => this.project(r));
      if (this.single) return out.length > 1 ? { data: null, error: { message: "JSON object requested, multiple (or no) rows returned" } } : { data: out[0] ?? null, error: null };
      return { data: out, error: null, count: out.length };
    }
    // The query runs when it is awaited (as before); `.then(fn)` answers a promise, as supabase-js's builder does (phase 8: previewRelease chains one).
    then(res, rej) { let out; try { out = this.run(); } catch (e) { return Promise.reject(e).then(res, rej); } return Promise.resolve(out).then(res, rej); }
  }

  const db = {
    from: (table) => new Q(table),
    storage: {
      from: () => ({
        createSignedUrl: async (path) => ({ data: { signedUrl: `https://signed.example/${path}` }, error: null }),
        createSignedUploadUrl: async (path) => ({ data: { signedUrl: `https://upload.example/${path}`, token: "t" }, error: null }),
        download: async (path) => (files.has(path) ? { data: { text: async () => files.get(path) }, error: null } : { data: null, error: { message: "not found" } }),
        list: async (prefix) => ({ data: [...files.keys()].filter((p) => p.startsWith(`${prefix}/`)).map((p) => ({ name: p.slice(prefix.length + 1) })) }),
        remove: async (paths) => { for (const p of paths) files.delete(p); return { error: null }; },
      }),
    },
    // drawing_template_decide and drawing_template_save (0073), statement for statement, in JS.
    rpc: async (name, { p_org, p, p_id, p_rev }) => {
      if (name === "drawing_template_decide") {
        const me = T("drawing_template_changes").find((c) => c.id === p_id && c.organization_id === p_org && c.state === "sandbox" && c.rev === Number(p_rev));
        if (!me) return { data: { ok: false }, error: null };
        const clash = T("drawing_template_changes").find((c) => c.organization_id === p_org && c.state === "put_forward" && c.id !== p_id
          && (c.level !== me.level || me.level === "base" || c.part_type_id === me.part_type_id));
        if (clash) return { data: null, error: { message: "TEMPLATE_DECIDE: crossed" } };
        Object.assign(me, { state: "put_forward", put_forward_at: now(), rev: me.rev + 1, updated_at: now() });
        return { data: { ok: true }, error: null };
      }
      if (name !== "drawing_template_save") return { data: null, error: { message: `fake db: rpc ${name}` } };
      const snapshot = JSON.stringify([...tables]);
      const raise = (m) => { tables.clear(); for (const [k, v] of JSON.parse(snapshot)) tables.set(k, v); return { data: null, error: { message: m } }; };
      const ch = T("drawing_template_changes").find((c) => c.id === p.change.id && c.organization_id === p_org && c.state === "put_forward" && c.rev === Number(p.change.rev));
      if (!ch) return raise("TEMPLATE_SAVE: sandbox moved");
      const specs = () => T("drawing_render_specs").filter((s) => s.organization_id === p_org);
      if (ch.level === "base") {
        if (specs().some((s) => s.level === "type" && s.current_version_id != null && !p.versions.some((x) => x.name === s.name))) return raise("TEMPLATE_SAVE: types moved");
      } else if (!specs().some((s) => s.level === "base" && s.current_version_id === (p.change.expect_base ?? null))) return raise("TEMPLATE_SAVE: base moved");
      if (T("drawing_template_changes").some((c) => c.organization_id === p_org && c.state === "put_forward" && c.id !== ch.id && c.level !== ch.level)) return raise("TEMPLATE_SAVE: crossed");
      for (const v of p.versions) {
        const spec = T("drawing_render_specs").find((s) => s.organization_id === p_org && s.name === v.name);
        if (v.expect_current != null) { if (!spec || spec.current_version_id !== v.expect_current) return raise(`TEMPLATE_SAVE: pointer moved: ${v.name}`); }
        else if (spec) return raise(`TEMPLATE_SAVE: name taken: ${v.name}`);
        const row = {
          id: v.id, organization_id: p_org, name: v.name, version: Number(v.version), kind: "template", body: v.body, body_sha256: v.body_sha256,
          registered_by: v.registered_by, origin: "portal", author_user_id: v.author_user_id ?? null, parent_version_id: v.parent_version_id ?? null,
          note: v.note ?? null, base_version_id: v.base_version_id ?? null, change_id: p.change.id, saved_by_label: v.saved_by_label ?? null,
          coverage: v.coverage ?? null, restored_from_version_id: v.restored_from_version_id ?? null, created_at: now(), promoted_from_drawing_id: null,
        };
        const err = unique("drawing_spec_versions", row, null);
        if (err) return raise(err);
        T("drawing_spec_versions").push(row);
        if (v.expect_current != null) Object.assign(spec, { current_version_id: v.id, template: true });
        else T("drawing_render_specs").push({ organization_id: p_org, name: v.name, title: v.title, part_numbers: [], agent: "portal", current_version_id: v.id, template: true, level: "type", part_type_id: v.part_type_id, portal_owned: true, parts: null, updated_at: now() });
      }
      Object.assign(ch, { state: "saved", saved_version_id: p.change.saved_version_id, request: p.change.request ?? null, rev: ch.rev + 1, updated_at: now() });
      return { data: { ok: true }, error: null };
    },
  };
  return { db, tables, T, files, log, now };
}

// ---------------------------------------------------------------------------
// portal-api under node: the function's files copied to a temp folder (node
// strips the types itself), with the Supabase client and the session stubbed.
// ---------------------------------------------------------------------------
import { readFileSync, writeFileSync, mkdirSync, readdirSync, copyFileSync, mkdtempSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";

/** Whether this node can import a .ts file (type stripping, node 22.18 / 23.6 and later). */
export const canRunTs = !!(process.features && process.features.typescript);

/** Load portal-api against `db` with `session` as every request's session. → call(action, body) → { ...answer, status }. */
export async function loadPortalApi(db, session) {
  const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "supabase", "functions");
  const OUT = mkdtempSync(join(tmpdir(), "portal-api-sim-"));
  writeFileSync(join(OUT, "package.json"), JSON.stringify({ type: "module" }));
  for (const dir of ["_shared", "portal-api", "portal-api/handlers"]) {
    mkdirSync(join(OUT, dir), { recursive: true });
    for (const f of readdirSync(join(SRC, dir))) {
      const p = join(SRC, dir, f);
      if (f.endsWith(".mjs")) { copyFileSync(p, join(OUT, dir, f)); continue; }
      if (!f.endsWith(".ts")) continue;
      let src = readFileSync(p, "utf8");
      if (dir === "_shared" && f === "env.ts") {
        src = src.replace(/import \{ createClient \}[^\n]*\n/, "").replace(/export const db = createClient\([^\n]*\n/, "export const db = (globalThis as any).__portalDb;\n");
      }
      if (dir === "_shared" && f === "auth.ts") {
        src = src.replace("export async function verifySession", "async function _verifySession")
          + "\nexport async function verifySession(_t?: any) { return (globalThis as any).__portalSession; }\n";
      }
      // index.ts imports two names it also declares (Supabase's bundler lets that pass; node does not).
      if (dir === "portal-api" && f === "index.ts") src = src.replace("  ANTHROPIC_API_KEY, SCAN_MODEL, db, enc,", "  db, enc,");
      writeFileSync(join(OUT, dir, f), src);
    }
  }
  let handler = null;
  globalThis.Deno = { env: { get: (k) => (k === "TOKEN_SECRET" ? "secret" : "x") }, serve: (h) => { handler = h; } };
  globalThis.__portalDb = db;
  globalThis.__portalSession = session;
  await import(pathToFileURL(join(OUT, "portal-api", "index.ts")).href);
  return async (action, body = {}) => {
    const res = await handler(new Request("http://portal.test/", { method: "POST", body: JSON.stringify({ action, token: "t", ...body }) }));
    return { ...(await res.json()), status: res.status };
  };
}
