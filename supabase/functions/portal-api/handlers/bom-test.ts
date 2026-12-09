// The BOM test agent's side of the Gateway (migration 0100, docs/BOM_TEST_AGENT.md). Matte 2026-12-09.
// ============================================================================
// The agent (tools/bom-test-agent; GitHub Actions or by hand) runs every BOM action
// against a THROWAWAY copy, never this database. Here it only:
//   bomTestSnapshot     reads the BOM rows to copy (read only)
//   reportBomTestRun    writes what it expected and what happened, while it runs
//   reportBomFixRun     the fix agent (docs/BOM_FIX_AGENT.md, 0101) says what it is repairing
//   reportBomReview     the review agent (docs/BOM_REVIEW_AGENT.md, 0103) says what it decided
// Both take the agent's own key (BOM_TEST_AGENT_KEY), not a person's session and not
// Order Operations' key, so it can be revoked alone.
// People (Gateway screen BOM → Test agent):
//   listBomTestRuns     the latest runs
//   getBomTestRun       one run: its gaps, what has no scenario, what got fixed
//   markBomReviewDeployed  a person says the review agent's merges are deployed (admin)
//   bomAgentRuns        which of the three agents is running on GitHub (needs BOM_AGENT_GITHUB_TOKEN)
//   startBomAgent       start one agent's workflow on main (admin; refused while it runs)
import { json } from "../../_shared/http.ts";
import { db } from "../../_shared/env.ts";
import { RUSHROOM_ORG_ID } from "../../_shared/tenant.ts";
import { AGENT_WORKFLOWS, KEEP_RUNS, SNAPSHOT_TABLES, agentRunning, fixAnswer, gapTracks, pageAnswer, parseFixReport, parseReport, parseReview, reviewAnswer, runState } from "../../_shared/bom-test-core.mjs";

export const BOM_TEST_AGENT_ACTIONS = new Set(["bomTestSnapshot", "reportBomTestRun", "reportBomFixRun", "reportBomReview"]);
export const BOM_TEST_ACTIONS = new Set(["listBomTestRuns", "getBomTestRun", "markBomReviewDeployed", "bomAgentRuns", "startBomAgent"]);

type Tdb = (table: string) => any;
const MIN_KEY_LENGTH = 32;

function equal(actual: string, expected: string): boolean {
  const length = Math.max(actual.length, expected.length);
  let difference = actual.length ^ expected.length;
  for (let i = 0; i < length; i++) difference |= (actual.charCodeAt(i) || 0) ^ (expected.charCodeAt(i) || 0);
  return difference === 0;
}

function agentRefusal(req: Request): Response | null {
  const key = Deno.env.get("BOM_TEST_AGENT_KEY") ?? "";
  if (key.length < MIN_KEY_LENGTH) return json({ error: "The BOM test agent is not configured" }, 503);
  const supplied = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  return equal(supplied, key) ? null : json({ error: "Invalid test agent credential" }, 401);
}

async function allRows(table: string) {
  const key = table === "organizations" ? "id" : "organization_id";
  const rows: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from(table).select("*").eq(key, RUSHROOM_ORG_ID).range(from, from + 999);
    if (error) throw new Error(`${table}: ${error.message}`);
    rows.push(...(data || []));
    if (!data || data.length < 1000) return rows;
  }
}

/** The agent's two actions. Called before any session is read. */
export async function handleBomTestAgent(action: string, body: any, req: Request): Promise<Response> {
  const refusal = agentRefusal(req);
  if (refusal) return refusal;

  if (action === "bomTestSnapshot") {
    try {
      const lists = await Promise.all(SNAPSHOT_TABLES.map(allRows));
      return json({ taken_at: new Date().toISOString(), snapshot: Object.fromEntries(SNAPSHOT_TABLES.map((t: string, i: number) => [t, lists[i]])) });
    } catch (ex) { return json({ error: `The copy could not be read: ${(ex as Error).message}` }, 502); }
  }

  if (action === "reportBomFixRun") {
    const f = parseFixReport(body);
    if (f.error) return json({ error: f.error }, 400);
    const at = new Date().toISOString();
    const { data: have, error: e0 } = await db.from("bom_fix_runs").select("id, organization_id").eq("id", f.runId).maybeSingle();
    if (e0) return json({ error: e0.message }, 502);
    if (have && have.organization_id !== RUSHROOM_ORG_ID) return json({ error: "Not this organisation's run" }, 403);
    const { error } = have
      ? await db.from("bom_fix_runs").update({ ...f.row, heartbeat_at: at }).eq("id", f.runId)
      : await db.from("bom_fix_runs").insert({ id: f.runId, organization_id: RUSHROOM_ORG_ID, started_at: f.started_at || at, heartbeat_at: at, ...f.row });
    if (error) return json({ error: error.message }, 502);
    if (!have) {
      const { data: old } = await db.from("bom_fix_runs").select("id").eq("organization_id", RUSHROOM_ORG_ID).order("started_at", { ascending: false }).range(KEEP_RUNS, KEEP_RUNS + 200);
      if (old?.length) await db.from("bom_fix_runs").delete().in("id", old.map((r: any) => r.id));
    }
    return json({ ok: true, run_id: f.runId });
  }

  if (action === "reportBomReview") {
    const v = parseReview(body);
    if (v.error) return json({ error: v.error }, 400);
    if (v.rows!.length) {
      const { error } = await db.from("bom_review_decisions").upsert(v.rows!.map((r: any) => ({ ...r, organization_id: RUSHROOM_ORG_ID })), { onConflict: "organization_id,pull_number,head_sha" });
      if (error) return json({ error: error.message }, 502);
    }
    // A pull request left to Matte that is no longer open has been decided.
    if (v.open) {
      const { data: waiting } = await db.from("bom_review_decisions").select("id, pull_number").eq("organization_id", RUSHROOM_ORG_ID).eq("verdict", "needs_matte").is("resolved_at", null);
      const gone = (waiting || []).filter((w: any) => !v.open!.includes(w.pull_number)).map((w: any) => w.id);
      if (gone.length) await db.from("bom_review_decisions").update({ resolved_at: new Date().toISOString() }).in("id", gone);
    }
    return json({ ok: true, kept: v.rows!.length });
  }

  // reportBomTestRun
  const p = parseReport(body);
  if (p.error) return json({ error: p.error }, 400);
  const now = new Date().toISOString();
  const { data: existing, error: readErr } = await db.from("bom_test_runs").select("id, organization_id").eq("id", p.runId).maybeSingle();
  if (readErr) return json({ error: readErr.message }, 502);
  if (existing && existing.organization_id !== RUSHROOM_ORG_ID) return json({ error: "Not this organisation's run" }, 403);
  const row: Record<string, unknown> = { status: p.run!.status, phase: p.run!.phase, heartbeat_at: now };
  for (const k of ["commit_sha", "branch", "trigger", "run_url", "data_source", "finished_at"] as const) if (p.run![k] != null) row[k] = p.run![k];
  if (p.summary) row.summary = p.summary;
  if (p.inventory) row.inventory = p.inventory;
  if (!existing) {
    const { error } = await db.from("bom_test_runs").insert({ id: p.runId, organization_id: RUSHROOM_ORG_ID, started_at: p.run!.started_at || now, ...row });
    if (error) return json({ error: error.message }, 502);
    // Keep the latest runs only; results go with their run.
    const { data: old } = await db.from("bom_test_runs").select("id").eq("organization_id", RUSHROOM_ORG_ID).order("started_at", { ascending: false }).range(KEEP_RUNS, KEEP_RUNS + 200);
    if (old?.length) await db.from("bom_test_runs").delete().in("id", old.map((r: any) => r.id));
  } else {
    const { error } = await db.from("bom_test_runs").update(row).eq("id", p.runId);
    if (error) return json({ error: error.message }, 502);
  }
  if (p.results!.length) {
    const { error } = await db.from("bom_test_results")
      .upsert(p.results!.map((r: any) => ({ ...r, organization_id: RUSHROOM_ORG_ID, run_id: p.runId })), { onConflict: "run_id,result_key" });
    if (error) return json({ error: error.message }, 502);
  }
  return json({ ok: true, run_id: p.runId, kept: p.results!.length });
}

// The buttons (Matte 2026-12-09). A fine-grained GitHub token with Actions: write on this repository only, set as the
// secret BOM_AGENT_GITHUB_TOKEN. Without it the page's buttons open the workflow on GitHub, as before.
const AGENT_REPO = "rushroomvalcyra/rushroom-compliance-portal";
const AGENT_CACHE_MS = 8000;
let agentCache: { at: number; agents: Record<string, unknown> } | null = null;
async function github(path: string, init: RequestInit = {}): Promise<Response> {
  return await fetch(`https://api.github.com/repos/${AGENT_REPO}${path}`, { ...init, headers: { accept: "application/vnd.github+json", authorization: `Bearer ${Deno.env.get("BOM_AGENT_GITHUB_TOKEN")}`, "x-github-api-version": "2022-11-28", "user-agent": "ec-gateway", ...(init.body ? { "content-type": "application/json" } : {}) } });
}
async function agentRuns(fresh = false): Promise<Record<string, any>> {
  if (!fresh && agentCache && Date.now() - agentCache.at < AGENT_CACHE_MS) return agentCache.agents;
  const names = Object.keys(AGENT_WORKFLOWS);
  const lists = await Promise.all(names.map(async (n) => {
    const r = await github(`/actions/workflows/${(AGENT_WORKFLOWS as Record<string, string>)[n]}/runs?per_page=5`);
    if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
    return agentRunning(await r.json());
  }));
  const agents = Object.fromEntries(names.map((n, i) => [n, lists[i]]));
  agentCache = { at: Date.now(), agents };
  return agents;
}
async function handleAgentButtons(action: string, body: any, isAdmin: boolean): Promise<Response> {
  if ((Deno.env.get("BOM_AGENT_GITHUB_TOKEN") ?? "").length < 20) return action === "bomAgentRuns" ? json({ configured: false }) : json({ error: "Starting from the Gateway is not set up" }, 503);
  try {
    if (action === "bomAgentRuns") return json({ configured: true, can_start: isAdmin, agents: await agentRuns() });
    if (!isAdmin) return json({ error: "Admins only" }, 403);
    const agent = String(body?.agent || "");
    const file = Object.hasOwn(AGENT_WORKFLOWS, agent) ? (AGENT_WORKFLOWS as Record<string, string>)[agent] : null;
    if (!file) return json({ error: "Unknown agent" }, 400);
    const now = (await agentRuns(true))[agent];
    if (now?.running) return json({ error: "It is already running", url: now.url }, 409);
    const r = await github(`/actions/workflows/${file}/dispatches`, { method: "POST", body: JSON.stringify({ ref: "main" }) });
    if (r.status !== 204) return json({ error: `GitHub refused the start (${r.status})` }, 502);
    agentCache = null;
    return json({ ok: true, agent });
  } catch (ex) { return json({ error: `GitHub could not be reached: ${(ex as Error).message}` }, 502); }
}

const RUN_COLUMNS = "id, status, phase, started_at, heartbeat_at, finished_at, commit_sha, branch, trigger, run_url, data_source, summary";

/** The page's two actions. Rushroom only: the findings name parts and keys. */
export async function handleBomTest(action: string, body: any, ctx: { role: string; tdb: Tdb; isAdmin?: boolean; label?: string }): Promise<Response> {
  if (ctx.role !== "rushroom") return json({ error: "Rushroom only" }, 403);
  const { tdb } = ctx;
  if (action === "bomAgentRuns" || action === "startBomAgent") return await handleAgentButtons(action, body, !!ctx.isAdmin);

  if (action === "markBomReviewDeployed") {
    if (!ctx.isAdmin) return json({ error: "Admins only" }, 403);
    const { data, error } = await tdb("bom_review_decisions").update({ deployed_at: new Date().toISOString(), deployed_by: ctx.label || null }).eq("verdict", "merge").is("deployed_at", null).select("id");
    if (error) return json({ error: error.message }, 502);
    return json({ ok: true, marked: (data || []).length });
  }

  if (action === "listBomTestRuns") {
    const { data, error } = await tdb("bom_test_runs").select(RUN_COLUMNS).order("started_at", { ascending: false }).limit(KEEP_RUNS);
    if (error) return json({ error: error.message }, 502);
    return json({ runs: (data || []).map((r: any) => ({ id: r.id, state: runState(r), phase: r.phase, started_at: r.started_at, finished_at: r.finished_at, commit: r.commit_sha, branch: r.branch, trigger: r.trigger, summary: r.summary })) });
  }

  // getBomTestRun: run_id, or the latest
  let q = tdb("bom_test_runs").select(RUN_COLUMNS + ", inventory").order("started_at", { ascending: false }).limit(1);
  if (body?.run_id) q = tdb("bom_test_runs").select(RUN_COLUMNS + ", inventory").eq("id", String(body.run_id)).limit(1);
  const { data: runs, error } = await q;
  if (error) return json({ error: error.message }, 502);
  const run = runs?.[0];
  if (!run) return json({ run: null });
  // Passed checks are counted in the summary; the page lists only what needs someone.
  const rows: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error: e2 } = await tdb("bom_test_results").select("result_key, grp, action, scenario, title, expected, actual, status, severity, fix, source")
      .eq("run_id", run.id).neq("status", "pass").order("id").range(from, from + 999);
    if (e2) return json({ error: e2.message }, 502);
    rows.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  // The finished run before this one: what is new, what got fixed.
  const { data: before } = await tdb("bom_test_runs").select("id").eq("status", "done").lt("started_at", run.started_at).order("started_at", { ascending: false }).limit(1);
  let previous: string[] | null = null;
  if (before?.[0]) {
    const { data: prev } = await tdb("bom_test_results").select("result_key").eq("run_id", before[0].id).eq("status", "fail").limit(1000);
    previous = (prev || []).map((r: any) => r.result_key);
  }
  const answer = pageAnswer(run, rows, previous);
  // The summary's pass count comes from the agent: the page never loads passed rows.
  answer.summary = { ...answer.summary, pass: Number(run.summary?.pass ?? 0), total: Number(run.summary?.total ?? answer.summary.total) };
  // The fix agent's latest real run: what it left for a person. Missing before 0101 is live: then nothing.
  const { data: fixes } = await tdb("bom_fix_runs").select("id, status, phase, started_at, heartbeat_at, commit_sha, run_url, cases").eq("dry", false).order("started_at", { ascending: false }).limit(10);
  answer.fix = fixAnswer(fixes?.[0] || null);
  // The review agent: what Matte must decide, and what it merged that is not deployed. Missing before 0103 is live: then nothing.
  const { data: reviews } = await tdb("bom_review_decisions").select("id, title, pull_url, verdict, reasons, deploy, merged_sha, resolved_at, deployed_at").order("decided_at", { ascending: false }).limit(100);
  answer.review = reviewAnswer(reviews || []);
  // Where each finding's fix stands: the newest fix case with its key in the last runs, and the verdict on that pull request.
  const tracks = gapTracks(answer.gaps, fixes || [], reviews || []);
  answer.gaps = answer.gaps.map((g: any) => ({ ...g, track: tracks[g.id] || null }));
  return json(answer);
}
