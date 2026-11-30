// Standard cost of delivery and installation (Order Operations' item 0077).
// No network, no credentials. The contract (listStandardCosts v1) is worked by
// hand against the shared core; the service boundary, the admin gate and the
// insert-only table are checked in the sources and the migration. There is no
// database test setup in this repository, so the trigger is checked as SQL, not run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  STANDARD_COST_COLUMNS, checkNewVersion, deliveryInstallationPerOrderMinor,
  listStandardCostsAnswer, listStandardCostsRefusal, stockholmToday, versionInForce,
} from "../supabase/functions/_shared/standard-costs-core.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const api = read("supabase/functions/portal-api/index.ts");
const handler = read("supabase/functions/portal-api/handlers/standard-costs.ts");
const sqlRaw = read("supabase/migrations/0077_standard_cost_versions.sql");
const sql = sqlRaw.replace(/--.*$/gm, "");

const row = (over = {}) => ({
  id: "00000000-0000-4000-8000-000000000001", currency: "SEK", valid_from: "2026-01-01",
  installer_hourly_rate_minor: 70000, installers_per_team: 2, team_day_hours: "8.00", installations_per_team_day: 2, ...over,
});

// ---------------------------------------------------------------------------
// The answer
// ---------------------------------------------------------------------------
test("listStandardCosts v1: the contract's shape, exactly, with the seed version at 5,600 SEK per order", () => {
  const answer = listStandardCostsAnswer([row()]);
  assert.deepEqual(answer, {
    contract_version: 1,
    versions: [{
      id: "00000000-0000-4000-8000-000000000001", currency: "SEK", valid_from: "2026-01-01",
      installer_hourly_rate_minor: 70000, installers_per_team: 2, team_day_hours: 8, installations_per_team_day: 2,
      delivery_installation_per_order_minor: 560000,
    }],
  });
  for (const v of answer.versions) {
    for (const k of ["installer_hourly_rate_minor", "installers_per_team", "installations_per_team_day", "delivery_installation_per_order_minor"]) {
      assert.ok(Number.isInteger(v[k]), `${k} is an integer`);
    }
    assert.equal(typeof v.team_day_hours, "number", "team_day_hours is a JSON number, not PostgREST's numeric string");
  }
});

test("versions come oldest first, whatever order the table answers in", () => {
  const answer = listStandardCostsAnswer([
    row({ id: "c", valid_from: "2027-03-01" }), row({ id: "a", valid_from: "2026-01-01" }), row({ id: "b", valid_from: "2026-12-01", currency: "EUR" }),
  ]);
  assert.deepEqual(answer.versions.map((v) => v.id), ["a", "b", "c"]);
  assert.deepEqual(listStandardCostsAnswer([]), { contract_version: 1, versions: [] });
});

test("per order: round(rate × installers × hours ÷ installations), half up, in integers", () => {
  assert.equal(deliveryInstallationPerOrderMinor(row()), 560000);                                                     // 70000 × 2 × 8 ÷ 2
  assert.equal(deliveryInstallationPerOrderMinor(row({ installations_per_team_day: 3 })), 373333);                    // 373333.33 → down
  assert.equal(deliveryInstallationPerOrderMinor(row({ installer_hourly_rate_minor: 70001, installers_per_team: 1, installations_per_team_day: 3 })), 186669); // 186669.33 → down
  assert.equal(deliveryInstallationPerOrderMinor(row({ installer_hourly_rate_minor: 1, installers_per_team: 1, team_day_hours: "1.50", installations_per_team_day: 1 })), 2); // 1.5 → up
  assert.equal(deliveryInstallationPerOrderMinor(row({ installer_hourly_rate_minor: 1, installers_per_team: 1, team_day_hours: "2.50", installations_per_team_day: 1 })), 3); // 2.5 → up, not to even
  assert.equal(deliveryInstallationPerOrderMinor(row({ installer_hourly_rate_minor: 70000, team_day_hours: "7.50", installations_per_team_day: 4 })), 262500);
  assert.equal(deliveryInstallationPerOrderMinor(row({ installer_hourly_rate_minor: 33333, installers_per_team: 3, team_day_hours: "7.33", installations_per_team_day: 7 })), 104713); // 104713.24 → down
});

test("an unsupported contract_version, a missing one, or any other key gets 400 with { error }", () => {
  assert.equal(listStandardCostsRefusal({ action: "listStandardCosts", contract_version: 1 }), null);
  for (const body of [
    { action: "listStandardCosts", contract_version: 2 },
    { action: "listStandardCosts", contract_version: "1" },
    { action: "listStandardCosts" },
    { action: "listStandardCosts", contract_version: 1, currency: "SEK" },
  ]) {
    const refusal = listStandardCostsRefusal(body);
    assert.ok(refusal && typeof refusal.error === "string" && refusal.error.length > 0, JSON.stringify(body));
    assert.deepEqual(Object.keys(refusal), ["error"]);
  }
  assert.match(handler, /const refusal = listStandardCostsRefusal\(body\);\s*if \(refusal\) return json\(refusal, 400\);/);
});

test("the version in force on a date is the latest of its currency on or before it", () => {
  const { versions } = listStandardCostsAnswer([
    row({ id: "a" }), row({ id: "b", valid_from: "2026-12-01" }), row({ id: "e", currency: "EUR", valid_from: "2026-06-01" }),
  ]);
  assert.equal(versionInForce(versions, "SEK", "2026-11-30").id, "a");
  assert.equal(versionInForce(versions, "SEK", "2026-12-01").id, "b");
  assert.equal(versionInForce(versions, "EUR", "2026-05-31"), null);
});

// ---------------------------------------------------------------------------
// A new version
// ---------------------------------------------------------------------------
const input = (over = {}) => ({ currency: "SEK", valid_from: "2026-12-01", installer_hourly_rate_minor: 75000, installers_per_team: 2, team_day_hours: 8, installations_per_team_day: 2, ...over });

test("a new version from a later date is accepted; the one in force is never rewritten", () => {
  const existing = [row()];
  assert.deepEqual(checkNewVersion(input(), existing, "2026-11-30").row, {
    currency: "SEK", valid_from: "2026-12-01", installer_hourly_rate_minor: 75000, installers_per_team: 2, team_day_hours: 8, installations_per_team_day: 2,
  });
  // From today would change the figure for orders already placed today: tomorrow is the earliest.
  assert.match(checkNewVersion(input({ valid_from: "2026-11-30" }), existing, "2026-11-30").error, /tomorrow or later/);
  assert.match(checkNewVersion(input({ valid_from: "2026-11-29" }), existing, "2026-11-30").error, /tomorrow or later/);
  assert.match(checkNewVersion(input({ valid_from: "2026-12-01" }), [row(), row({ valid_from: "2026-12-01" })], "2026-11-30").error, /after 2026-12-01/);
  assert.ok(checkNewVersion(input({ currency: "EUR", valid_from: "2026-12-01" }), [row({ valid_from: "2027-01-01" })], "2026-11-30").row, "another currency has its own dates");
});

test("today is the Stockholm date, not the UTC one, summer and winter", () => {
  assert.equal(stockholmToday(new Date("2026-11-29T22:59:00Z")), "2026-11-29");   // 23:59 CET
  assert.equal(stockholmToday(new Date("2026-11-29T23:00:00Z")), "2026-11-30");   // 00:00 CET, UTC still on the 29th
  assert.equal(stockholmToday(new Date("2026-06-29T21:59:00Z")), "2026-06-29");   // 23:59 CEST
  assert.equal(stockholmToday(new Date("2026-06-29T22:30:00Z")), "2026-06-30");   // 00:30 CEST
  assert.equal(stockholmToday(new Date("2026-12-31T23:30:00Z")), "2027-01-01");
  // Just after midnight in Stockholm, the UTC date's day has passed there: a version from it is refused.
  const t = stockholmToday(new Date("2026-11-29T23:30:00Z"));
  assert.match(checkNewVersion(input({ valid_from: "2026-11-29" }), [], t).error, /tomorrow or later/);
  assert.match(checkNewVersion(input({ valid_from: "2026-11-30" }), [], t).error, /tomorrow or later/);
  assert.ok(checkNewVersion(input({ valid_from: "2026-12-01" }), [], t).row);
  assert.match(handler, /const today = \(\) => stockholmToday\(\);/);
  assert.ok(!/toISOString\(\)\.slice\(0, 10\)/.test(handler), "the handler takes no UTC date");
  assert.ok(read("assets/standard-costs.js").includes('timeZone: "Europe/Stockholm"'), "the form's default date is tomorrow in Stockholm");
});

test("a new version's inputs are checked", () => {
  const t = "2026-11-30";
  for (const [over, re] of [
    [{ currency: "XYZ" }, /Currency/], [{ valid_from: "2026-02-30" }, /date/], [{ valid_from: "1/12/2026" }, /date/],
    [{ installer_hourly_rate_minor: 0 }, /Rate/], [{ installer_hourly_rate_minor: 700.5 }, /Rate/],
    [{ installers_per_team: 0 }, /Installers/], [{ installers_per_team: 1.5 }, /Installers/],
    [{ team_day_hours: 0 }, /Hours/], [{ team_day_hours: 25 }, /Hours/], [{ team_day_hours: 7.333 }, /Hours/],
    [{ installations_per_team_day: 0 }, /Installations/],
  ]) assert.match(checkNewVersion(input(over), [], t).error || "", re, JSON.stringify(over));
  assert.equal(checkNewVersion(input({ team_day_hours: 7.33 }), [], t).row.team_day_hours, 7.33);
  assert.equal(checkNewVersion(input({ currency: "sek" }), [], t).row.currency, "SEK");
});

// ---------------------------------------------------------------------------
// The boundary
// ---------------------------------------------------------------------------
test("listStandardCosts takes Order Operations' key before the session check and reads the seed organisation", () => {
  const head = 'if (action === "listStandardCosts") {';
  const at = api.indexOf(head);
  assert.ok(at > 0, "portal-api does not dispatch listStandardCosts");
  assert.ok(at < api.indexOf("const session = await verifySession("), "listStandardCosts must be answered before the browser session check");
  const block = api.slice(at, at + 400);
  assert.match(block, /const refusal = operationsServiceRefusal\(req, "Standard costs are not configured"\);\s*if \(refusal\) return refusal;\s*return await handleListStandardCosts\(body, makeTdb\(RUSHROOM_ORG_ID\)\);/);
});

test("the form's actions are for the platform owner, first thing, and read and add in the seed organisation", () => {
  const fn = handler.slice(handler.indexOf("export async function handleStandardCostAction"));
  const lines = fn.split("\n");
  assert.match(lines[1], /if \(ctx\.role !== "rushroom" \|\| !ctx\.isPlatformOwner\) return json\(\{ error: "Platform operators only" \}, 403\);/);
  // The same organisation listStandardCosts answers from, never the caller's own:
  // an admin of another organisation would otherwise add versions Order Operations never reads.
  assert.match(lines[2], /const tdb = makeTdb\(RUSHROOM_ORG_ID\);/);
  assert.ok(!/ctx\.tdb|isAdmin/.test(handler), "the handler takes no caller-scoped tdb and no plain admin flag");
  assert.match(api, /const isPlatformOwner = isAdmin && organizationId === RUSHROOM_ORG_ID;/);
  assert.match(api, /if \(STANDARD_COST_ACTIONS\.has\(action\)\) \{\s*return await handleStandardCostAction\(action, body, \{ role, isPlatformOwner, uid:/);
  assert.ok(api.indexOf("STANDARD_COST_ACTIONS.has(action)") > api.indexOf("const isPlatformOwner = "));
  assert.ok(!/\bdb\.from\(/.test(handler), "the handler bypasses the tenant-scoped tdb");
  assert.ok(!/\.update\(|\.delete\(|\.upsert\(/.test(handler), "a version is only ever inserted");
  assert.equal(STANDARD_COST_COLUMNS.split(", ").length, 7);
});

test("the page offers the form to the platform owner only, and never on supplier.html", () => {
  const app = read("assets/app.js");
  assert.match(app, /const standardCostsBtn = role === "rushroom" && API\.isAdmin\(\) && window\.PortalCost && window\.PortalCost\.openStandardCosts \? el\("button", \{\s*class: "btn btn-sm", type: "button", hidden: true,/);
  assert.match(app, /if \(standardCostsBtn\) API\.orgContext\(token\)\.then\(\(ctx\) => \{ if \(ctx && ctx\.platform_owner\) standardCostsBtn\.hidden = false; \}\)/);
  assert.equal((app.match(/standardCostsBtn\.hidden = false/g) || []).length, 1, "nothing else shows it");
  assert.match(read("index.html"), /assets\/standard-costs\.js\?v=491/);
  assert.ok(!/standard-costs/.test(read("supplier.html")));
  const page = read("assets/standard-costs.js");
  assert.ok(page.includes('"listStandardCostVersions"') && page.includes('"addStandardCostVersion"'));
  assert.ok(!/update|delete/i.test(page.replace(/\/\*[\s\S]*?\*\//, "")), "the form offers no edit or delete");
});

// ---------------------------------------------------------------------------
// The table (0077)
// ---------------------------------------------------------------------------
test("0077: the table, tenant-scoped, unique per currency and date, RLS on", () => {
  assert.match(sql, /CREATE TABLE IF NOT EXISTS standard_cost_versions \([\s\S]*?organization_id\s+UUID NOT NULL REFERENCES organizations\(id\)/);
  for (const c of [
    /installer_hourly_rate_minor INTEGER NOT NULL CHECK \(installer_hourly_rate_minor > 0\)/,
    /installers_per_team\s+INTEGER NOT NULL CHECK \(installers_per_team > 0/,
    /team_day_hours\s+NUMERIC\(4,2\) NOT NULL CHECK \(team_day_hours > 0/,
    /installations_per_team_day\s+INTEGER NOT NULL CHECK \(installations_per_team_day > 0/,
    /currency\s+CHAR\(3\) NOT NULL/, /valid_from\s+DATE NOT NULL/, /created_by\s+UUID REFERENCES users\(id\)/, /created_at\s+TIMESTAMPTZ NOT NULL DEFAULT now\(\)/,
    /UNIQUE \(organization_id, currency, valid_from\)/,
  ]) assert.match(sql, c);
  assert.ok(sql.includes("ALTER TABLE standard_cost_versions ENABLE ROW LEVEL SECURITY;"));
  assert.doesNotMatch(sql, /CREATE POLICY/i, "deny-all, like every table: the browser never reads it");
  assert.ok(read("supabase/functions/_shared/tenant.ts").includes('"standard_cost_versions"'));
});

test("0077: insert-only, a trigger refuses update and delete (except the organisation's cascade)", () => {
  assert.match(sql, /CREATE TRIGGER standard_cost_versions_insert_only BEFORE UPDATE OR DELETE ON standard_cost_versions\s+FOR EACH ROW EXECUTE FUNCTION standard_cost_versions_insert_only\(\);/);
  const fn = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION standard_cost_versions_insert_only()"), sql.indexOf("DROP TRIGGER"));
  assert.match(fn, /IF TG_OP = 'DELETE' AND pg_trigger_depth\(\) > 1 THEN RETURN OLD; END IF;\s*IF TG_OP = 'UPDATE'[\s\S]*?END IF;\s*RAISE EXCEPTION/);
});

test("0077: deleting a user who added a version is not refused; only created_by may be nulled, and only by the cascade", () => {
  // created_by is ON DELETE SET NULL: deleting the user runs a nested UPDATE on this
  // table. Without this branch the trigger raises and adminDeleteUser fails.
  assert.match(sql, /created_by\s+UUID REFERENCES users\(id\) ON DELETE SET NULL/);
  const fn = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION standard_cost_versions_insert_only()"), sql.indexOf("DROP TRIGGER"));
  const branch = fn.match(/IF TG_OP = 'UPDATE'([\s\S]*?)THEN RETURN NEW; END IF;/);
  assert.ok(branch, "the trigger lets no UPDATE through");
  const cond = branch[1].replace(/\s+/g, " ").trim();
  assert.equal(cond, "AND pg_trigger_depth() > 1 AND NEW.created_by IS NULL AND (to_jsonb(NEW) - 'created_by') = (to_jsonb(OLD) - 'created_by')",
    "only a nested UPDATE that nulls created_by and leaves every other column as it was");
  assert.equal((fn.match(/RETURN NEW/g) || []).length, 1, "no other path returns NEW");
});

test("0077: seeds 2026-01-01 SEK 700 × 2 × 8 ÷ 2 for the seed organisation, once", () => {
  assert.match(sql, /SELECT o\.id, 'SEK', DATE '2026-01-01', 70000, 2, 8, 2\s+FROM organizations o\s+WHERE o\.id = '11111111-1111-4111-8111-111111111111'\s+ON CONFLICT \(organization_id, currency, valid_from\) DO NOTHING;/);
  assert.match(sqlRaw, /supabase db push --remote/);
});
