// Standard cost of delivery and installation (Order Operations' item 0077).
// ============================================================================
// Pure rules, shared by portal-api, the browser and the tests: the answer to
// Order Operations' listStandardCosts (contract v1), the per-order figure, and
// the check on a new version. No data access here.
//
// A version is in force from valid_from until the next version of the same
// currency. Versions are never changed (the table is insert-only); a version
// from a later date replaces the one in force from that date.

export const STANDARD_COSTS_CONTRACT_VERSION = 1;
export const STANDARD_COST_COLUMNS =
  "id, currency, valid_from, installer_hourly_rate_minor, installers_per_team, team_day_hours, installations_per_team_day";
export const STANDARD_COST_CURRENCIES = ["SEK", "EUR", "USD", "PLN"];
const MAX_RATE_MINOR = 10_000_000;   // 100,000 per hour: a typo, not a rate
const MAX_TEAM = 20;
const MAX_HOURS = 24;

const isDate = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))
  && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const isPositiveInt = (v, max) => Number.isInteger(v) && v > 0 && v <= max;

/** Today's date (YYYY-MM-DD) in Europe/Stockholm, the day Order Operations works in.
 *  Not the UTC date: between 00:00 and 01:00/02:00 Stockholm time that is still yesterday. */
export function stockholmToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Stockholm", year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(now);
  const part = (type) => parts.find((p) => p.type === type).value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** round(rate × installers × hours ÷ installations), half up, in whole minor units.
 *  Hours are NUMERIC(4,2): worked in hundredths so the arithmetic stays in integers. */
export function deliveryInstallationPerOrderMinor(v) {
  const hoursCenti = Math.round(Number(v.team_day_hours) * 100);
  const num = Number(v.installer_hourly_rate_minor) * Number(v.installers_per_team) * hoursCenti;
  const den = Number(v.installations_per_team_day) * 100;
  return Math.floor((2 * num + den) / (2 * den));
}

/** One version as the contract sends it. */
export function standardCostVersion(row) {
  return {
    id: row.id,
    currency: String(row.currency).trim(),
    valid_from: String(row.valid_from).slice(0, 10),
    installer_hourly_rate_minor: Number(row.installer_hourly_rate_minor),
    installers_per_team: Number(row.installers_per_team),
    team_day_hours: Number(row.team_day_hours),
    installations_per_team_day: Number(row.installations_per_team_day),
    delivery_installation_per_order_minor: deliveryInstallationPerOrderMinor(row),
  };
}

/** Sorted by valid_from ascending (then currency, so the order is stable). */
export function sortVersions(versions) {
  return [...versions].sort((a, b) => a.valid_from.localeCompare(b.valid_from) || a.currency.localeCompare(b.currency));
}

/** The request check for listStandardCosts: null when it is valid, else the 400 answer. */
export function listStandardCostsRefusal(body) {
  const extra = Object.keys(body || {}).filter((key) => key !== "action" && key !== "contract_version");
  if (extra.length) return { error: "listStandardCosts accepts only contract_version" };
  if (body.contract_version !== STANDARD_COSTS_CONTRACT_VERSION) return { error: "contract_version 1 is required" };
  return null;
}

/** The 200 answer for listStandardCosts, from the table's rows. */
export function listStandardCostsAnswer(rows) {
  return { contract_version: STANDARD_COSTS_CONTRACT_VERSION, versions: sortVersions((rows || []).map(standardCostVersion)) };
}

/** The version in force on a date for a currency, or null. */
export function versionInForce(versions, currency, onDate) {
  let found = null;
  for (const v of sortVersions(versions)) if (v.currency === currency && v.valid_from <= onDate) found = v;
  return found;
}

/** Check a new version against those already there. A date of today or earlier
 *  (today in Stockholm, stockholmToday()) would change the figure for orders
 *  already placed that day; one on or before the latest version of its currency
 *  would rewrite what was in force. Either is refused.
 *  Answers { error } or { row } (the columns to insert, without organization_id). */
export function checkNewVersion(input, existing, today) {
  const currency = String(input?.currency ?? "").trim().toUpperCase();
  if (!STANDARD_COST_CURRENCIES.includes(currency)) return { error: `Currency must be one of ${STANDARD_COST_CURRENCIES.join(", ")}` };
  const validFrom = input?.valid_from;
  if (!isDate(validFrom)) return { error: "Valid from must be a date (YYYY-MM-DD)" };
  if (validFrom <= today) return { error: "Valid from must be tomorrow or later" };
  const latest = sortVersions((existing || []).map((v) => ({ ...v, valid_from: String(v.valid_from).slice(0, 10), currency: String(v.currency).trim() })))
    .filter((v) => v.currency === currency).pop();
  if (latest && validFrom <= latest.valid_from) return { error: `Valid from must be after ${latest.valid_from}, the latest ${currency} version` };
  const rate = Number(input?.installer_hourly_rate_minor);
  if (!isPositiveInt(rate, MAX_RATE_MINOR)) return { error: "Rate per installer-hour must be above 0 and at most 100,000" };
  const installers = Number(input?.installers_per_team);
  if (!isPositiveInt(installers, MAX_TEAM)) return { error: `Installers per team must be a whole number from 1 to ${MAX_TEAM}` };
  const hours = Number(input?.team_day_hours);
  if (!(hours > 0 && hours <= MAX_HOURS) || Math.abs(Math.round(hours * 100) - hours * 100) > 1e-6) return { error: `Hours per team-day must be above 0 and at most ${MAX_HOURS}, in hundredths` };
  const installations = Number(input?.installations_per_team_day);
  if (!isPositiveInt(installations, MAX_TEAM)) return { error: `Installations per team-day must be a whole number from 1 to ${MAX_TEAM}` };
  return { row: { currency, valid_from: validFrom, installer_hourly_rate_minor: rate, installers_per_team: installers, team_day_hours: Math.round(hours * 100) / 100, installations_per_team_day: installations } };
}
