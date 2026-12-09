// The throwaway Gateway the BOM test agent runs against (docs/BOM_TEST_AGENT.md).
//
// A fresh Postgres database built from supabase/migrations, PostgREST in front
// of it, and the REAL portal-api served by Deno. Nothing here can reach the
// hosted project: SUPABASE_URL points at 127.0.0.1 and the agent refuses any
// other host (assertLocal).
import { spawn, execFileSync } from "node:child_process";
import { createServer, request } from "node:http";
import { createHmac, createHash, randomBytes } from "node:crypto";
import { readdirSync, mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = resolve(HERE, "../..");

const b64u = (b) => Buffer.from(b).toString("base64url");
function jwt(payload, secret) {
  const h = b64u(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const p = b64u(JSON.stringify(payload));
  return `${h}.${p}.${createHmac("sha256", secret).update(`${h}.${p}`).digest("base64url")}`;
}

export function assertLocal(url) {
  const host = new URL(url).hostname;
  if (host !== "127.0.0.1" && host !== "localhost") throw new Error(`BOM test agent refuses a non-local target: ${host}`);
}

function findBin(name, candidates) {
  for (const c of candidates) if (c && existsSync(c)) return c;
  try { return execFileSync("which", [name], { encoding: "utf8" }).trim(); } catch { return null; }
}

async function waitFor(fn, what, ms = 60000) {
  const end = Date.now() + ms; let last;
  while (Date.now() < end) {
    try { if (await fn()) return; } catch (e) { last = e; }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${what} did not come up${last ? `: ${last.message}` : ""}`);
}

export function psql(cfg, db, args, input) {
  return execFileSync(cfg.psql, ["-h", "127.0.0.1", "-p", String(cfg.pgPort), "-U", "postgres", "-d", db, "-v", "ON_ERROR_STOP=1", "-q", ...args],
    { encoding: "utf8", input, maxBuffer: 256 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"] });
}

/** One SQL statement → rows (json). */
export function sql(cfg, query) {
  const out = psql(cfg, cfg.db, ["-At", "-c", `select coalesce(json_agg(t), '[]'::json) from (${query}) t`]);
  return JSON.parse(out || "[]");
}
export function exec(cfg, query) { return psql(cfg, cfg.db, ["-c", query]); }

export async function startStack(opts = {}) {
  const pgBinDir = opts.pgBin || process.env.BOM_TEST_PG_BIN || ["/usr/lib/postgresql/17/bin", "/usr/lib/postgresql/16/bin", "/usr/lib/postgresql/15/bin", "/opt/homebrew/opt/postgresql@16/bin", "/opt/homebrew/bin"].find((d) => existsSync(join(d, "initdb")));
  if (!pgBinDir) throw new Error("Postgres binaries not found (set BOM_TEST_PG_BIN)");
  const base = Number(opts.portBase || process.env.BOM_TEST_PORT_BASE || 54339);
  const cfg = {
    psql: join(pgBinDir, "psql"),
    pgPort: base, restPort: base + 1, proxyPort: base + 2, fnPort: base + 3,
    db: "gateway_bom_test",
    jwtSecret: randomBytes(32).toString("hex"),
    tokenSecret: randomBytes(32).toString("hex"),
    password: randomBytes(12).toString("hex"),
    opsKey: randomBytes(16).toString("hex"),
    agentKey: opts.agentKey || randomBytes(24).toString("hex"),
    children: [],
  };
  cfg.serviceKey = jwt({ role: "service_role", iss: "bom-test", exp: Math.floor(Date.now() / 1000) + 86400 }, cfg.jwtSecret);
  cfg.url = `http://127.0.0.1:${cfg.proxyPort}`;
  cfg.fnUrl = `http://127.0.0.1:${cfg.fnPort}`;
  assertLocal(cfg.url); assertLocal(cfg.fnUrl);
  const log = opts.log || (() => {});

  // 1. Postgres: a private cluster in a temp dir.
  const dataDir = mkdtempSync(join(tmpdir(), "bom-test-pg-"));
  const asPg = process.getuid && process.getuid() === 0;
  const run = (cmd, args) => asPg
    ? execFileSync("su", ["pg", "-c", [cmd, ...args].map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(" ")], { stdio: "pipe" })
    : execFileSync(cmd, args, { stdio: "pipe" });
  if (asPg) { try { execFileSync("useradd", ["-m", "pg"], { stdio: "pipe" }); } catch { /* exists */ } execFileSync("chown", ["pg", dataDir]); }
  run(join(pgBinDir, "initdb"), ["-D", dataDir, "-U", "postgres", "-A", "trust"]);
  run(join(pgBinDir, "pg_ctl"), ["-D", dataDir, "-w", "-l", join(dataDir, "log"), "-o", `-p ${cfg.pgPort} -c listen_addresses=127.0.0.1 -c unix_socket_directories=${dataDir} -c fsync=off -c synchronous_commit=off -c full_page_writes=off`, "start"]);
  cfg.stopPg = () => { try { run(join(pgBinDir, "pg_ctl"), ["-D", dataDir, "-m", "immediate", "stop"]); } catch { /* gone */ } };
  cfg.stop = () => {
    for (const c of cfg.children) { try { c.kill("SIGKILL"); } catch { /* gone */ } }
    try { cfg.proxy?.close(); } catch { /* closed */ }
    cfg.stopPg();
  };
  log("postgres up");

  // 2. The roles Supabase provides, then every migration in order.
  psql(cfg, "postgres", ["-c", `create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create role authenticator login noinherit; grant anon, authenticated, service_role to authenticator;`]);
  psql(cfg, "postgres", ["-c", `create database ${cfg.db}`]);
  psql(cfg, cfg.db, ["-c", "create schema if not exists extensions; create schema if not exists storage; create schema if not exists auth;"]);
  const migDir = join(REPO, "supabase/migrations");
  const files = readdirSync(migDir).filter((f) => /^\d+.*\.sql$/.test(f)).sort();
  cfg.migrations = files;
  for (const f of files) {
    try { psql(cfg, cfg.db, ["-1", "-f", join(migDir, f)]); }
    catch (e) { throw new Error(`migration ${f} does not apply to an empty database: ${String(e.stderr || e.message).split("\n").find((l) => /ERROR/.test(l)) || e.message}`); }
  }
  psql(cfg, cfg.db, ["-c", `grant usage on schema public to anon, authenticated, service_role;
    grant all on all tables in schema public to service_role; grant all on all sequences in schema public to service_role;
    grant execute on all functions in schema public to service_role;`]);
  log(`${files.length} migrations applied`);

  // 3. PostgREST + a proxy that gives it Supabase's /rest/v1 prefix.
  const postgrest = opts.postgrest || process.env.BOM_TEST_POSTGREST || findBin("postgrest", ["/tmp/tools/postgrest"]);
  if (!postgrest) throw new Error("postgrest not found (set BOM_TEST_POSTGREST)");
  const conf = join(dataDir, "postgrest.conf");
  writeFileSync(conf, `db-uri = "postgres://authenticator@127.0.0.1:${cfg.pgPort}/${cfg.db}"\ndb-schemas = "public"\ndb-anon-role = "anon"\njwt-secret = "${cfg.jwtSecret}"\nserver-host = "127.0.0.1"\nserver-port = ${cfg.restPort}\ndb-max-rows = 100000\n`);
  const pr = spawn(postgrest, [conf], { stdio: ["ignore", "pipe", "pipe"] });
  let prLog = ""; pr.stdout.on("data", (b) => { prLog = (prLog + b).slice(-3000); }); pr.stderr.on("data", (b) => { prLog = (prLog + b).slice(-3000); });
  cfg.children.push(pr);
  const proxy = createServer((req, res) => {
    if (!req.url.startsWith("/rest/v1")) { res.writeHead(404, { "content-type": "application/json" }); res.end('{"error":"not available in the BOM test stack"}'); return; }
    const up = request({ host: "127.0.0.1", port: cfg.restPort, path: req.url.slice(8) || "/", method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    up.on("error", (e) => { res.writeHead(502); res.end(String(e.message)); });
    req.pipe(up);
  }).listen(cfg.proxyPort, "127.0.0.1");
  cfg.proxy = proxy;
  await waitFor(async () => (await fetch(`${cfg.url}/rest/v1/organizations?select=id&limit=1`, { headers: { apikey: cfg.serviceKey, authorization: `Bearer ${cfg.serviceKey}` } })).ok, "PostgREST")
    .catch((e) => { cfg.stop(); throw new Error(`${e.message}\n${prLog}`); });
  log("postgrest up");

  // 4. The real portal-api.
  const deno = opts.deno || process.env.BOM_TEST_DENO || findBin("deno", ["/tmp/tools/node_modules/.bin/deno"]);
  if (!deno) throw new Error("deno not found (set BOM_TEST_DENO)");
  const fnDir = mkdtempSync(join(tmpdir(), "bom-test-fn-"));
  const entry = join(fnDir, "serve.ts");
  // Deno.serve's port comes from the flag; the function file is imported as is.
  writeFileSync(entry, `import ${JSON.stringify(join(REPO, "supabase/functions/portal-api/index.ts"))};\n`);
  const args = ["run", "-A", "--no-check", "--quiet"];
  if (process.env.BOM_TEST_NPM_IMPORTS !== "0") {
    // esm.sh may be unreachable; npm: is the same package.
    const im = join(fnDir, "imports.json");
    writeFileSync(im, JSON.stringify({ imports: {
      "https://esm.sh/@supabase/supabase-js@2": "npm:@supabase/supabase-js@2",
      "https://esm.sh/jszip@3.10.1": "npm:jszip@3.10.1",
      "https://esm.sh/pdf-lib@1.17.1": "npm:pdf-lib@1.17.1",
    } }));
    args.push("--import-map", im);
  }
  args.push(entry);
  const env = { ...process.env,
    DENO_SERVE_ADDRESS: `tcp:127.0.0.1:${cfg.fnPort}`,
    SUPABASE_URL: cfg.url, SUPABASE_SERVICE_ROLE_KEY: cfg.serviceKey, TOKEN_SECRET: cfg.tokenSecret,
    RUSHROOM_PW_HASH: createHash("sha256").update(cfg.password).digest("hex"),
    OPERATIONS_PIM_RESOLVER_KEY: cfg.opsKey, OPERATIONS_PIM_RESOLVER_LOCAL_KEY: "", BOM_TEST_AGENT_KEY: cfg.agentKey,
    // No outside world: Order Operations and the storefront are not called.
    ORDER_OPERATIONS_URL: "", ORDER_OPERATIONS_BOM_USAGE_KEY: "", ANTHROPIC_API_KEY: "", RESEND_API_KEY: "",
    STOREFRONT_KEYS_URL: `http://127.0.0.1:${cfg.proxyPort}/storefront-keys-not-available`,
  };
  if (existsSync("/root/.ccr/ca-bundle.crt")) env.DENO_CERT = "/root/.ccr/ca-bundle.crt";
  cfg.fnLog = [];
  const fn = spawn(deno, args, { env, cwd: fnDir, stdio: ["ignore", "pipe", "pipe"] });
  const keep = (b) => { cfg.fnLog.push(String(b)); if (cfg.fnLog.length > 400) cfg.fnLog.shift(); };
  fn.stdout.on("data", keep); fn.stderr.on("data", keep);
  cfg.children.push(fn);
  await waitFor(async () => (await (await fetch(cfg.fnUrl, { method: "POST", body: '{"action":"health"}' })).json()).ok === true, "portal-api", 180000)
    .catch((e) => { cfg.stop(); throw new Error(`${e.message}\n${cfg.fnLog.join("").slice(-2000)}`); });
  log("portal-api up");

  return cfg;
}

/** POST one action to the local portal-api. Never throws on a non-2xx. */
export async function call(cfg, action, body = {}, { token, headers } = {}) {
  assertLocal(cfg.fnUrl);
  const t0 = Date.now();
  const res = await fetch(cfg.fnUrl, { method: "POST", headers: { "content-type": "application/json", ...(headers || {}) }, body: JSON.stringify({ action, ...(token ? { token } : {}), ...body }) });
  let j = null; const text = await res.text();
  try { j = JSON.parse(text); } catch { j = { raw: text.slice(0, 500) }; }
  return { status: res.status, json: j, ms: Date.now() - t0 };
}
