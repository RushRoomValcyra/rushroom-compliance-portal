// ============================================================================
// Rushroom Engineering & Compliance Platform — API gateway (Supabase Edge Function)
//
// The browser talks ONLY to this function; it never touches the database or
// storage directly. This function authenticates the role password server-side,
// issues a short-lived signed token, and enforces what each role may do:
//   • rushroom — read everything, edit any step, upload, list uploads
//   • supplier — read only supplier-tagged steps/docs, edit status of those
//                steps, upload files
//
// Required Edge Function secrets (Project → Edge Functions → Manage secrets):
//   RUSHROOM_PW_HASH  SHA-256 hex of the Rushroom password
//   SUPPLIER_PW_HASH  SHA-256 hex of the supplier password
//   TOKEN_SECRET      any long random string (signs session tokens)
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected automatically.
//
// Deploy with JWT verification OFF (we do our own auth):
//   supabase functions deploy portal-api --no-verify-jwt
// ============================================================================
import { CORS, json } from "../_shared/http.ts";
import {
  BUCKET, DOC_BUCKET, STD_BUCKET, TOKEN_TTL_SECONDS,
  SUPABASE_URL, SERVICE_KEY, TOKEN_SECRET, PW_HASH,
  ANTHROPIC_API_KEY, SCAN_MODEL, db, enc,
} from "../_shared/env.ts";
import {
  ab, toHex, b64url, b64urlDecode, sha256Hex, hmacKey, eq,
  issueSession, verifySession, hashPassword, verifyPassword,
} from "../_shared/auth.ts";
import { RUSHROOM_ORG_ID, TENANT_TABLES, makeTdb, membershipRoleFor } from "../_shared/tenant.ts";
import { usagePeriod, buildComplianceGraph, loadClassificationItems, coverageForDirective, LIFECYCLE_PHASES, COMPLIANCE_SCOPES, isUuid } from "../_shared/domain.ts";
import { startTimer } from "../_shared/timing.ts";
import { resolvePlannerGraph } from "../_shared/planner-resolver-core.mjs";
import { bomEntryUnitCosts, componentsBelow, COST_CURRENCIES, latestRates } from "../_shared/bom-entry-costs-core.mjs";
import { ARTICLE_LOOKUP_MAX_LENGTH, exactIlikePattern, matchArticle, normaliseArticleNumber } from "../_shared/article-lookup-core.mjs";
import { supplierArticles } from "../_shared/supplier-articles-core.mjs";
import { STOREFRONT_KEYS_CONTRACT_VERSION, STOREFRONT_REASON_MAX, parseStorefrontReport, storefrontKeyForOperations, withoutStorefrontOnly } from "../_shared/storefront-only-core.mjs";
import { orderingAddressMissing, supplierForOperations, supplierForTypedName, supplierPatch, typedSupplierNames } from "../_shared/supplier-register-core.mjs";
import { articleOf, canBeEligibleType, expandAssemblyInputs, preAssemblyEligibility } from "../_shared/assembly-inputs-core.mjs";
import { sidePanelRole } from "../_shared/side-panel-role-core.mjs";
import { BOM_CHANGES_PAGE, bomChangesAnswer, parseBomChangesRequest } from "../_shared/bom-change-log-core.mjs";
import {
  approvedLine, checkLine, handLine, issueWhy, layoutGate, releaseFile, releaseFinishGuard, releasePlan, stampFacts, stampFactsChanged,
  whyChain,
} from "../_shared/release-stamp-core.mjs";
import {
  canTransition, compareRevision, deriveObject, nextRevisionLetter as nextLetterCore,
  releaseCheck, releasedView, statusSummary,
} from "../_shared/status-core.mjs";
import {
  FUSION_STEP_KEYS, STEP_KEYS, STEP_STATUSES, applyResults, buildSnapshot, expectedOutcome,
  newSteps, normaliseSteps, setStep, skipRemaining, snapshotSupplierView, timeoutPatch, verifyRun,
} from "../_shared/test-agent-core.mjs";
import {
  STEP_KEYS as RENDER_STEP_KEYS, WORKER_STEP_KEYS as RENDER_WORKER_STEP_KEYS,
  failPatch as renderFailPatch, lastSeen as specsLastSeen, newSteps as newRenderSteps,
  normaliseSpec, normaliseSteps as normaliseRenderSteps, setStep as setRenderStep,
  skipRemaining as skipRemainingRenderSteps, timeoutPatch as renderTimeoutPatch, titleBlock,
  pickNextItem, sandboxTitleBlock, ITEM_PUMP_ORDER, ITEM_CLAIM_STALE_MS, partTypeChange, sandboxFinishCheck,
  FEATURES_FORMAT, featuresFinishCheck, catchFinishCheck, buildCatchInput, newestReleasedStep,
  FEATURES_FAIL_WINDOW_MS, featureKey, featureRetryBlocked, featureErrors,
  sandboxRenderState, sandboxRenderSummary, pickSandboxRender, pickSavedRender, compareSides,
  templateLine, versionSides, previewRows, stratifiedSample, previewEstimateSeconds, previewFingerprint, previewRowState,
  pickPreviewItem, previewFinishCheck, normalisePreviewArtifacts, previewSummary, previewCounts, coverageOf, coverageWords,
  previewedWords, saveConfirmReasons, confirmReasonWords, rulesTakingNothing, saveChecks, nextVersionNumber, baseRegistration,
  versionOriginWords, proofSummaryLine, orphanItemPatch, PREVIEW_ASK_ABOVE, PREVIEW_TITLE, PREVIEW_OLD_WORKER_ERROR, BASE_CLOSED_REASON, TYPE_CLOSED_REASON, registrationBaseGuard,
  templateScopeGate, rebaseTarget, drawingTemplateState, drawingScopeGate, boundTextOverlaps,
} from "../_shared/render-job-core.mjs";
import {
  applyRuleOps, describeRuleOps, describeEdges, emptyRuleBody, normaliseRuleBody, DEFAULT_EDGES, RULE_ID,
  replayRuleOps, sandboxBehind,
  applyBaseOps, describeBaseOps, replayBaseOps, compareTemplateVersions, describeRuleBody, catchDiffers,
  overridesOfRemovedBaseRules, fanOutPlan, withoutRules, legacyToRules, sidesFromEdges, stripForType, describeRule,
  checkRule, normaliseRule,
} from "../_shared/template-rules-core.mjs";
import { isTrimmedProposal } from "../_shared/sandbox-ask-core.mjs";
import {
  applySpecOps, canonicalJson, canonicalSha, diffDimensionLists, emptyPatch, touchedEntities, validateOps,
  promoteTemplate, stripPromoted, TEMPLATE_KEYS, describeTemplateBody, describeHouseStyle, diffTemplateBodies,
  liveHead, chainTail, onVersionId, headVersionId, pendingVersionId, countOnVersions,
  describeDiffHead, describeDiffRows, diffTouchedKeys, ownSettingsCount,
  viewContext, contextRefusal, inertInPatch, inertOp, OVERLAP_WORDS, needsRenderFacts, effectiveCover, typeCoverFace, typeRecipe,
} from "../_shared/drawing-spec-core.mjs";
import {
  ASK_LIMITS, ASK_ERRORS, ASK_SENTENCES, TURN_FIELDS, threadKey, turnState, deadTurnIds, newestAnswered, pendingTurn,
  baseFacts, compareBase, threadStep, opsSubset, threadView,
  changeThreadKey, sandboxFacts, compareSandboxBase, SANDBOX_MOVED_WORDS,
} from "../_shared/ask-thread-core.mjs";
import { bomChildRule, bomRuleError, wrapInPrepared } from "./handlers/bom-structure.ts";
import { REPLACE_ACTIONS, handleReplaceAction } from "./handlers/replace-component.ts";
import { IMPACT_ACTIONS, handleImpactAction } from "./handlers/bom-impact.ts";
import { VARIANT_EDIT_ACTIONS, handleVariantEdit, liveKeys } from "./handlers/variant-edit.ts";
import { VARIANT_FAMILY_ACTIONS, familyActionList, handleVariantFamilyAction } from "./handlers/variant-families.ts";
import { buildRegister } from "../_shared/variant-model-core.mjs";
import { KEY_PROPOSAL_ACTIONS, handleKeyProposalAction, listProposals } from "./handlers/key-proposals.ts";
import { STOREFRONT_GEOMETRY_ACTIONS, handleStorefrontGeometry } from "./handlers/storefront-geometry.ts";
import { CONSISTENCY_ACTIONS, handleConsistencyAction } from "./handlers/bom-consistency.ts";
import { NAMING_ACTIONS, handleNamingAction } from "./handlers/naming.ts";
import { BOM_TEST_ACTIONS, BOM_TEST_AGENT_ACTIONS, handleBomTest, handleBomTestAgent } from "./handlers/bom-test.ts";
import { loadVariantModel, missingVariants } from "./handlers/variant-coverage.ts";
import { mappingLookup, plainEdges } from "../_shared/variant-core.mjs";
import { COST_ACTIONS, handleCostAction } from "./handlers/costs.ts";
import { retireRefusal } from "./handlers/retire-guard.ts";
import { COST_REVIEW_ACTIONS, handleCostReviewAction } from "./handlers/cost-review.ts";
import { STANDARD_COST_ACTIONS, handleListStandardCosts, handleStandardCostAction } from "./handlers/standard-costs.ts";

const PLANNER_SOURCE_TYPES = ["module", "interior", "side_panel", "feet", "door", "cover", "back_cover"];

// Every article key the storefront planner can emit, published by valcyra-site
// (lib/experience/utils/artikelnycklar.js). checkPlannerBomGaps checks these as well
// as the saved catalog. If the list can't be fetched the check still runs on the
// catalog alone and says so.
const STOREFRONT_KEYS_URL = Deno.env.get("STOREFRONT_KEYS_URL") ?? "https://www.valcyra.com/se/artikelnycklar.json";
type StorefrontKey = { source_type: string; source_key: string };
async function fetchStorefrontKeys(): Promise<{ ok: boolean; keys: StorefrontKey[]; core_version: string | null; error: string | null }> {
  try {
    const res = await fetch(STOREFRONT_KEYS_URL, { signal: AbortSignal.timeout(5000), headers: { accept: "application/json" } });
    if (!res.ok) return { ok: false, keys: [], core_version: null, error: `HTTP ${res.status}` };
    const body = await res.json();
    if (!Array.isArray(body?.keys) || body.keys.length > 5000) return { ok: false, keys: [], core_version: null, error: "Unexpected response" };
    const keys: StorefrontKey[] = [];
    for (const k of body.keys) {
      const source_type = String(k?.source_type ?? "");
      const source_key = plannerSourceKey(k?.source_key);
      if (PLANNER_SOURCE_TYPES.includes(source_type) && plannerKeyValid(source_key)) keys.push({ source_type, source_key });
    }
    return { ok: true, keys, core_version: typeof body.core_version === "string" ? body.core_version.slice(0, 40) : null, error: null };
  } catch (ex) {
    return { ok: false, keys: [], core_version: null, error: ex instanceof Error ? ex.message : String(ex) };
  }
}
const PLANNER_RESOLVER_MAX_REQUIREMENTS = 250;
const PLANNER_RESOLVER_MAX_DEPTH = 20;
const PLANNER_RESOLVER_MAX_EXPANSIONS = 5_000;
// What can be done to a component (CHECK on component_routing_steps).
const OPERATION_TYPES = ["drill", "route", "insert", "attach", "cut", "surface_treat", "inspect", "other"];
// The planner's interior item kinds (valcyra-site partKeys.js): what a module
// holds, read by Order Operations from each item's key.
const ITEM_KINDS = ["drawer_set", "shelf", "hanger", "led_ramp", "beautybox", "removable_panel_back_full"];
// When an operation applies, in the planner's terms (migrations 0052, 0053): the
// face of a side panel as seen from the front, the neighbouring module's size,
// its interior code and an item it holds. Returns null for "always", undefined
// when invalid.
function operationCondition(raw: unknown): Record<string, unknown> | null | undefined {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value === null || value === undefined || value === "") continue;
    if (key === "face" && (value === "left" || value === "right")) out.face = value;
    else if (key === "size" && ["S", "M", "L"].includes(value as string)) out.size = value;
    else if (key === "interior" && Number.isInteger(Number(value)) && Number(value) >= 0 && Number(value) <= 20) out.interior = Number(value);
    else if (key === "contains" && ITEM_KINDS.includes(value as string)) out.contains = value;
    else return undefined;
  }
  return Object.keys(out).length ? out : null;
}
const plannerSourceKey = (value: unknown) => String(value ?? "").trim();
const plannerKeyValid = (key: string) => /^[A-Za-z0-9][A-Za-z0-9._:*\/-]{0,159}$/.test(key);

// Every part number is generated here, never typed: RR-YYYYMM- plus 8
// characters from an alphabet without 0/O/1/I. The number is stamped into CAD,
// Blender, supplier files and order snapshots, which is why no create path
// accepts one from the client and updateComponent refuses to change it.
const normalisePartNumber = (value: unknown) => String(value ?? "").trim().toUpperCase();
function newPartNumber(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const rand = new Uint8Array(8);
  crypto.getRandomValues(rand);
  const d = new Date();
  return `RR-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}-${Array.from(rand).map((b) => chars[b % chars.length]).join("")}`;
}

// Unlike a straight string comparison, this walks the longest input even when
// lengths differ. It is deliberately used for service-to-service credentials.
function constantTimeSecretEqual(actual: string, expected: string): boolean {
  const length = Math.max(actual.length, expected.length);
  let difference = actual.length ^ expected.length;
  for (let i = 0; i < length; i++) difference |= (actual.charCodeAt(i) || 0) ^ (expected.charCodeAt(i) || 0);
  return difference === 0;
}

// Order Operations' service key, for the actions it calls server to server.
// Staging and production use OPERATIONS_PIM_RESOLVER_KEY; developers' own
// machines use OPERATIONS_PIM_RESOLVER_LOCAL_KEY, so either can be revoked
// alone. Every configured key is compared, so the time taken never tells which
// one came close. Returns the refusal, or null when the caller may go on.
const MIN_LOCAL_KEY_LENGTH = 32;
function operationsServiceRefusal(req: Request, notConfigured: string): Response | null {
  const serviceKey = Deno.env.get("OPERATIONS_PIM_RESOLVER_KEY") ?? "";
  const localKey = Deno.env.get("OPERATIONS_PIM_RESOLVER_LOCAL_KEY") ?? "";
  const keys = [serviceKey, localKey.length >= MIN_LOCAL_KEY_LENGTH ? localKey : ""].filter(Boolean);
  if (!keys.length) return json({ error: notConfigured }, 503);
  const suppliedKey = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  let accepted = false;
  for (const key of keys) accepted = constantTimeSecretEqual(suppliedKey, key) || accepted;
  return accepted ? null : json({ error: "Invalid resolver credential" }, 401);
}




// ---- Stage 5: TOTP multi-factor auth (RFC 6238, base32 secret) -----------
const B32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Decode(s: string): Uint8Array {
  const clean = String(s || "").toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0, value = 0; const out: number[] = [];
  for (const ch of clean) { value = (value << 5) | B32_ALPHABET.indexOf(ch); bits += 5; if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; } }
  return new Uint8Array(out);
}
function base32Encode(bytes: Uint8Array): string {
  let bits = 0, value = 0, out = "";
  for (const b of bytes) { value = (value << 8) | b; bits += 8; while (bits >= 5) { out += B32_ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}
function newTotpSecret(): string { const b = new Uint8Array(20); crypto.getRandomValues(b); return base32Encode(b); }
async function totpAt(secretB32: string, counter: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", ab(base32Decode(secretB32)), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const msg = new Uint8Array(8); let c = counter;
  for (let i = 7; i >= 0; i--) { msg[i] = c & 0xff; c = Math.floor(c / 256); }
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, ab(msg)));
  const off = sig[sig.length - 1] & 0x0f;
  const bin = ((sig[off] & 0x7f) << 24) | (sig[off + 1] << 16) | (sig[off + 2] << 8) | sig[off + 3];
  return String(bin % 1_000_000).padStart(6, "0");
}
async function totpVerify(secretB32: string, code: string): Promise<boolean> {
  const c = String(code || "").trim();
  if (!secretB32 || !/^\d{6}$/.test(c)) return false;
  const t = Math.floor(Date.now() / 30000);
  for (const w of [-1, 0, 1]) { if ((await totpAt(secretB32, t + w)) === c) return true; } // ±30s clock skew
  return false;
}

const isSupplierStep = (audience: string[] | null) => Array.isArray(audience) && audience.includes("supplier");
const safeName = (n: string) => (n || "file").replace(/[^\w.\-]+/g, "_").slice(-120);

// ---- user accounts: registration, verification, admin --------------------
const APP_BASE = (Deno.env.get("APP_BASE_URL") ?? "https://engineeringcompliance.netlify.app").replace(/\/+$/, "");
// PROP-056: where an occurrence is fitted. Kept in step with the CHECK in
// migration 0036 — a value accepted here that the constraint rejects would
// surface as a raw Postgres error rather than a usable message.
// PROP-058: phantom_assembly is structural only — never built, stocked or
// picked. Declared once; the two call sites used to carry their own copies.
// Kept in step with the CHECK in migration 0037.
// 0088 retired product_family as a BOM node type: a product family is now a
// range of finished products (product_families), not a node in the tree.
const COMPONENT_TYPES = ["part", "raw_material", "sub_assembly", "phantom_assembly", "finished_good", "spare_part"];
// Types with no physical identity of their own, so no part category applies.
const CATEGORYLESS_TYPES = ["sub_assembly", "phantom_assembly"];
const FITTING_STAGES = ["hub", "site"];
const FITTING_STAGE_LABEL: Record<string, string> = {
  hub: "at the logistics hub", site: "on site during installation",
};
const USER_ROLES = ["supplier", "reviewer", "installer", "internal"]; // roles a user may REQUEST at registration
const ASSIGNABLE_ROLES = ["admin", "internal", "reviewer", "supplier", "installer"]; // roles an admin may ASSIGN
const USER_STATUSES = ["pending", "verified", "approved", "rejected", "disabled"];
const emailOk = (e: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);
// Map an assigned user role to an access tier the portal enforces.
// Full-access roles see everything; supplier/installer get the limited view.
const roleTier = (r: string): "rushroom" | "supplier" =>
  ["admin", "internal", "reviewer"].includes(r) ? "rushroom" : "supplier";


// HMAC-sign an arbitrary payload (used for email-verification links).
async function signData(obj: unknown): Promise<string> {
  const payload = b64url(enc.encode(JSON.stringify(obj)));
  const sig = b64url(new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(), ab(enc.encode(payload)))));
  return `${payload}.${sig}`;
}
async function readSigned(token: string): Promise<any | null> {
  if (!token || !token.includes(".")) return null;
  const [payload, sig] = token.split(".");
  try {
    const ok = await crypto.subtle.verify("HMAC", await hmacKey(), ab(b64urlDecode(sig)), ab(enc.encode(payload)));
    if (!ok) return null;
    return JSON.parse(new TextDecoder().decode(b64urlDecode(payload)));
  } catch { return null; }
}
const verifyLinkFor = async (uid: string) =>
  `${APP_BASE}/verify.html?token=${encodeURIComponent(await signData({ uid, purpose: "verify", exp: Math.floor(Date.now() / 1000) + 7 * 24 * 3600 }))}`;
// `to` names the page the person belongs on afterwards: a supplier user lands
// on supplier.html, everyone else on the portal.
// A reset for an account that already signs in lives an hour. An invitation —
// the first link of an account with no password yet — lives a week: it goes to
// a person outside the company who reads mail at their own pace (Postęp's
// contact missed the one-hour link on 2026-11-25 and had no way back in).
const RESET_TTL = 3600;
const INVITE_TTL = 7 * 24 * 3600;
// An invitation token carries invite: true, and setPassword refuses it once the
// account has a password: a week-long link must not stay a bearer credential
// after the first use (a forwarded mail or the admin's copy could otherwise
// overwrite the password for the rest of the week).
const resetLinkFor = async (uid: string, to: "supplier" | null = null, ttl: number = RESET_TTL, invite = false) =>
  `${APP_BASE}/reset.html?token=${encodeURIComponent(await signData({ uid, purpose: "setpw", exp: Math.floor(Date.now() / 1000) + ttl, ...(invite ? { invite: true } : {}) }))}`
  + (to === "supplier" ? "&to=supplier" : "");
const ttlText = (ttl: number) => ttl >= 24 * 3600 ? `${Math.round(ttl / 86400)} days` : `${Math.round(ttl / 3600)} hour${ttl >= 7200 ? "s" : ""}`;

// Best-effort transactional email via Resend (optional — set RESEND_API_KEY).
async function sendEmail(to: string, subject: string, html: string): Promise<boolean> {
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) return false;
  const from = Deno.env.get("MAIL_FROM") || "Rushroom Compliance <onboarding@resend.dev>";
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to, subject, html }),
    });
    return res.ok;
  } catch { return false; }
}
const sendVerificationEmail = (to: string, name: string, url: string) =>
  sendEmail(to, "Verify your Rushroom Engineering & Compliance Platform registration",
    `<p>Hi ${name || "there"},</p><p>Thanks for registering for the Rushroom AB Engineering & Compliance Platform. Please confirm your email address:</p><p><a href="${url}">Verify my email</a></p><p>This link expires in 7 days. If you didn't request this, you can ignore it.</p>`);
const sendPasswordEmail = (to: string, name: string, url: string, expires: string = "1 hour") =>
  sendEmail(to, "Set your Rushroom Engineering & Compliance Platform password",
    `<p>Hi ${name || "there"},</p><p>Use the link below to set a new password for the Rushroom AB Engineering & Compliance Platform:</p><p><a href="${url}">Set my password</a></p><p>This link expires in ${expires}. If you didn't request this, you can ignore it.</p>`);

// ---- AI deviation monitoring (Claude) ----
// Insert a document_versions row, tolerating the optional provenance columns
// (source_document_version_id / source_standard_version_ids) not existing yet —
// if the DB doesn't have them, retry without them so publishing still works.
async function insertDocumentVersion(tdb: any, row: Record<string, unknown>) {
  // Auto-number the version (v1, v2, v3 …) when no label was supplied.
  if (!String(row.version ?? "").trim() && row.document_id) {
    const { count } = await tdb("document_versions").select("id", { count: "exact", head: true }).eq("document_id", row.document_id as string);
    row.version = `v${(count ?? 0) + 1}`;
  }
  // The resolved label and the new row's id are returned, not just the error.
  // Callers that audit the revision need to name it, and the auto-numbered case
  // is the common one — reading body.version there yields an empty string.
  let res = await tdb("document_versions").insert(row).select("id").maybeSingle();
  if (res.error && /source_(document|standard)_version_ids?/.test(res.error.message || "")) {
    const clean = { ...row };
    delete clean.source_document_version_id;
    delete clean.source_standard_version_ids;
    res = await tdb("document_versions").insert(clean).select("id").maybeSingle();
  }
  return { ...res, version: String(row.version ?? ""), versionId: res.data?.id ?? null };
}

// The drawings attached to operations, for the resolver's v2 answer: number,
// title and current revision, never a storage path.
async function operationDrawings(tdb: any, ops: Array<{ drawing_id?: string | null }>) {
  const ids = [...new Set(ops.map((op) => op.drawing_id).filter(Boolean))] as string[];
  const drawings = new Map<string, { drawing_number: string; title: string; revision: string | null }>();
  if (!ids.length) return drawings;
  const { data: rows } = await tdb("drawings").select("id, drawing_number, title, current_revision_id").in("id", ids);
  const revIds = (rows || []).map((d: any) => d.current_revision_id).filter(Boolean);
  const { data: revs } = revIds.length ? await tdb("drawing_revisions").select("id, revision").in("id", revIds) : { data: [] };
  const revisionOf = new Map((revs || []).map((r: any) => [r.id, r.revision]));
  for (const d of rows || []) drawings.set(d.id, { drawing_number: d.drawing_number, title: d.title, revision: revisionOf.get(d.current_revision_id) ?? null });
  return drawings;
}

const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const SCAN_MODEL = "claude-opus-4-8";
// Token usage from a Claude response — surfaced in the UI so the team can see
// how much AI each operation costs (front-end turns tokens into an estimate).
const usageOf = (j: any) => ({
  model: j?.model || SCAN_MODEL,
  input_tokens: j?.usage?.input_tokens ?? 0,
  output_tokens: j?.usage?.output_tokens ?? 0,
  cache_read_input_tokens: j?.usage?.cache_read_input_tokens ?? 0,
});
const addUsage = (a: any, b: any) => ({
  model: a.model || b?.model || SCAN_MODEL,
  input_tokens: (a.input_tokens || 0) + (b?.input_tokens ?? 0),
  output_tokens: (a.output_tokens || 0) + (b?.output_tokens ?? 0),
  cache_read_input_tokens: (a.cache_read_input_tokens || 0) + (b?.cache_read_input_tokens ?? 0),
});

// --- Stage 4: plan entitlements, feature gating & AI metering --------------
// Plans are code-defined (operator config). A tenant's plan is organizations.plan.
// The seed/operator org uses 'internal' = every feature, no AI cap.
const PLANS: Record<string, { label: string; features: string[]; aiTokensPerMonth: number | null; maxSeats: number | null }> = {
  trial:        { label: "Trial",        features: ["core"], aiTokensPerMonth: 100_000, maxSeats: 3 },
  starter:      { label: "Starter",      features: ["core", "deviation"], aiTokensPerMonth: 1_000_000, maxSeats: 10 },
  professional: { label: "Professional", features: ["core", "deviation", "level2", "links", "classification"], aiTokensPerMonth: 5_000_000, maxSeats: 30 },
  enterprise:   { label: "Enterprise",   features: ["core", "deviation", "level2", "links", "classification", "cellar"], aiTokensPerMonth: null, maxSeats: null },
  internal:     { label: "Operator",     features: ["core", "deviation", "level2", "links", "classification", "cellar"], aiTokensPerMonth: null, maxSeats: null },
};
const PLAN_IDS = Object.keys(PLANS);
const planOf = (p: string) => PLANS[p] || PLANS.trial;

// Which paywalled feature (if any) an action requires. Unlisted actions = core.
const FEATURE_FOR_ACTION: Record<string, string> = {
  runDeviationScan: "deviation", deviations: "deviation",
  extractStandardClauses: "level2", getClausesForStandard: "level2", generateInterpretations: "level2",
  saveInterpretation: "level2", getInterpretations: "level2", complianceMatrix: "level2",
  listProductPassports: "level2", getProductPassport: "level2", createProductPassport: "level2",
  updateProductPassport: "level2", deleteProductPassport: "level2", linkPassportInterpretation: "level2",
  unlinkPassportInterpretation: "level2", exportProductPassport: "level2",
  listRequirementLinks: "links", listRequirementLinksForClauses: "links", listRequirementLinksForDocumentVersions: "links",
  listRequirementLinksForStatements: "links", createRequirementLink: "links", setRequirementLinkStatus: "links",
  deleteRequirementLink: "links", listRequirementLinksQueue: "links", suggestRequirementLinks: "links",
  detectClauseCitations: "links", listDocumentStatements: "links", saveDocumentStatements: "links",
  listDirectives: "cellar", addDirective: "cellar", syncDirectiveRelations: "cellar",
  inferDirectiveRelations: "cellar", analyseComplianceGraph: "cellar", setDirectiveApplicability: "cellar",
  getComplianceCoverage: "cellar", generateComplianceNarrative: "cellar",
};
// Actions that spend Anthropic tokens (metered + capped).
const AI_ACTIONS = new Set([
  "suggestDocumentVersion", "suggestStandardMetadata", "suggestFileMetadata", "suggestComponentMetadata", "runDeviationScan",
  "extractStandardClauses", "generateInterpretations", "suggestRequirementLinks",
  "inferDirectiveRelations", "generateComplianceNarrative", "suggestClassifications",
]);
// Monthly AI token usage for an org (sum of the append-only ledger; best-effort).
async function aiTokensUsed(orgId: string, period: string): Promise<number> {
  try {
    const { data } = await db.from("ai_usage_events").select("input_tokens, output_tokens").eq("organization_id", orgId).eq("period", period);
    return (data ?? []).reduce((n: number, r: any) => n + (r.input_tokens || 0) + (r.output_tokens || 0), 0);
  } catch { return 0; }
}

const TEXT_CAP = 40000; // per-file char cap fed to the model
// The AI output schemas (and SEVERITIES) live in ../_shared/ai-schemas.ts.

// NOTE: document parsing (jszip/pdf-lib) and the AI file helpers that used it
// moved to supabase/functions/portal-ai/ on 2026-09-16. portal-api no longer
// parses documents, so it no longer carries those dependencies.

// ---- EU directive graph helpers -------------------------------------------
const DIRECTIVE_RELATION_TYPES = ["requires", "supplements", "implements", "amends", "supersedes", "references", "conflicts_with", "defines_terms_for"];
const APPLICABILITY_STATUSES = ["applicable", "not_applicable", "partial", "under_review"];

// coverageForDirective is imported from ../_shared/domain.ts (the graph builder there needs it too).

// Derive a CELEX number from a standards-register code, e.g. "2014/35/EU" →
// 32014L0035, "(EU) 2023/1542" → 32023R1542, "(EC) No 765/2008" → 32008R0765.
// Returns null when the code can't be parsed confidently.
function celexFromCode(code: string, regType: string): string | null {
  const c = String(code || "").toUpperCase().replace(/\s+/g, "");
  // Directive: YYYY/NN/EU|EC|EEC
  let m = /(\d{4})\/(\d{1,4})\/(EU|EC|EEC)/.exec(c);
  if (m) return `3${m[1]}L${m[2].padStart(4, "0")}`;
  // Regulation post-2015: (EU)YYYY/NNNN
  m = /\((?:EU|EC)\)(?:NO)?(\d{4})\/(\d{1,4})/.exec(c);
  if (m) return `3${m[1]}R${m[2].padStart(4, "0")}`;
  // Regulation pre-2015: (EU|EC)No NNN/YYYY
  m = /\((?:EU|EC|EEC)\)NO(\d{1,4})\/(\d{4})/.exec(c);
  if (m) return `3${m[2]}R${m[1].padStart(4, "0")}`;
  // Only treat as a regulation if the register says so (avoid matching EN standard codes).
  if (/EU Regulation/i.test(regType || "")) {
    m = /(\d{4})\/(\d{1,4})/.exec(c);
    if (m) return `3${m[1]}R${m[2].padStart(4, "0")}`;
  }
  return null;
}

// Pre-load the directive registry from the Standards & Regulations register: any
// standard classed as an EU Directive/Regulation whose code yields a CELEX and that
// isn't already tracked gets added to eu_directives. Idempotent; best-effort.
async function importDirectivesFromStandards(tdb: any): Promise<number> {
  try {
    const { data: stds } = await tdb("standards").select("code, title, reg_type, category");
    if (!stds || !stds.length) return 0;
    const { data: existing } = await db.from("eu_directives").select("celex_number");
    const have = new Set((existing || []).map((d: any) => String(d.celex_number).toUpperCase()));
    const rows: Record<string, unknown>[] = [];
    for (const s of stds) {
      if (!/EU Directive|EU Regulation/i.test(s.reg_type || "")) continue;
      const celex = celexFromCode(s.code || "", s.reg_type || "");
      if (!celex || have.has(celex)) continue;
      have.add(celex);
      rows.push({
        celex_number: celex,
        short_name: String(s.category || s.code || celex).slice(0, 40),
        official_title: s.title || null,
        directive_type: celex.charAt(4) === "R" ? "regulation" : "directive",
        eur_lex_url: `https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:${celex}`,
        applies_to_company: true,
      });
    }
    if (rows.length) await db.from("eu_directives").upsert(rows, { onConflict: "celex_number", ignoreDuplicates: true });
    return rows.length;
  } catch { return 0; }
}

// Build the directive relationship graph for a scope: nodes (directives + coverage),
// edges (relations between in-scope directives) and gaps (referenced directives not
// in scope / not in the portal). scope: "all" (whole registry) | "company" | "product".

// ---- Compliance Status classification (lifecycle phase × scope) ------------
// LIFECYCLE_PHASES and COMPLIANCE_SCOPES are imported from ../_shared/domain.ts.
const CLASS_STATUSES = ["compliant", "deviation", "not_applicable", "pending"];

// Apply one classification change and append to the audit log. phase/scope may be
// null (unclassify). When set to pre_launch, monitoring fields are nulled to keep
// the CHECK constraint satisfied.
async function applyClassification(tdb: any, entityType: string, id: string, phase: string | null, scope: string | null, aiGenerated: boolean, changedBy: string | null): Promise<{ ok: boolean; error?: string }> {
  if (entityType === "step") {
    // Steps have an integer PK and no classified_at/by columns; log via entity_step.
    const stepNo = Number(id);
    if (!stepNo) return { ok: false, error: "invalid step" };
    const { data: cur } = await tdb("steps").select("lifecycle_phase, scope").eq("step", stepNo).maybeSingle();
    if (!cur) return { ok: false, error: "not found" };
    const { error } = await tdb("steps").update({ lifecycle_phase: phase, scope, classification_ai_generated: !!aiGenerated, updated_at: new Date().toISOString(), updated_by: "classification" }).eq("step", stepNo);
    if (error) return { ok: false, error: error.message };
    await tdb("classification_log").insert({ entity_type: "step", entity_step: stepNo, entity_id: null, old_lifecycle_phase: cur.lifecycle_phase ?? null, new_lifecycle_phase: phase ?? null, old_scope: cur.scope ?? null, new_scope: scope ?? null, changed_by: changedBy || null, ai_generated: !!aiGenerated });
    return { ok: true };
  }
  const table = entityType === "interpretation" ? "as_operates_interpretations" : "documents";
  const { data: cur } = await db.from(table).select("lifecycle_phase, scope").eq("id", id).maybeSingle();
  if (!cur) return { ok: false, error: "not found" };
  const patch: Record<string, unknown> = { lifecycle_phase: phase, scope, classification_ai_generated: !!aiGenerated, classified_at: new Date().toISOString(), classified_by: changedBy || null };
  if (phase === "pre_launch") { patch.monitoring_frequency = null; patch.next_due_at = null; patch.last_verified_at = null; }
  const { error } = await db.from(table).update(patch).eq("id", id);
  if (error) return { ok: false, error: error.message };
  await tdb("classification_log").insert({
    entity_type: entityType, entity_id: id,
    old_lifecycle_phase: cur.lifecycle_phase ?? null, new_lifecycle_phase: phase ?? null,
    old_scope: cur.scope ?? null, new_scope: scope ?? null,
    changed_by: changedBy || null, ai_generated: !!aiGenerated,
  });
  return { ok: true };
}

// Load every classifiable item (documents + interpretations) with its own and
// EFFECTIVE classification (interpretations inherit their parent document's
// classification when their own is unset — overridable per row).

// ---- component revision bump (PROP-043) ------------------------------------
// Extracted from the bumpComponentVersion action so a document revision can
// raise a component revision without duplicating the numbering, the retire-old
// step, or the snapshot. One implementation means the two paths cannot drift.
async function bumpComponentRevision(
  tdb: any, session: any, component_id: string, spec_summary: string | null,
): Promise<{ version_id: string; revision: string }> {
    // Auto-compute next revision from existing versions (server is authoritative)
    function revRank(r: string): number {
      let n = 0;
      for (const ch of r.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
      return n;
    }
    function nextRev(revisions: string[]): string {
      const max = revisions.length ? revisions.reduce((m, r) => revRank(r) > revRank(m) ? r : m) : "";
      let num = 0;
      for (const ch of max.toUpperCase()) num = num * 26 + (ch.charCodeAt(0) - 64);
      num++;
      let result = "";
      while (num > 0) { num--; result = String.fromCharCode(65 + num % 26) + result; num = Math.floor(num / 26); }
      return result;
    }
    const { data: existing } = await tdb("bom_component_versions")
      .select("id, revision").eq("component_id", component_id);
    const revision = nextRev((existing || []).map((r: any) => r.revision));

    // Explicitly retire old versions before inserting the new one.
    // The trigger fn_set_current_version does the same but may not fire
    // reliably in all Supabase RLS configurations, so we do it here too.
    if ((existing || []).length > 0) {
      await tdb("bom_component_versions")
        .update({ is_current: false }).eq("component_id", component_id);
    }

    // Fetch component fields for snapshot + audit trail
    const { data: comp } = await tdb("bom_components")
      .select("organization_id, part_number, oem_number, name, description, notes, type, make_or_buy, lifecycle_status, replacement_note, flag_reason")
      .eq("id", component_id).maybeSingle();

    // Build version snapshot: capture documents + materials as they exist right now
    const { data: snapDocs } = await tdb("component_documents")
      .select("id, category, label, document_version_id").eq("component_id", component_id);
    let snapDocNames: Record<string, string> = {};
    if ((snapDocs || []).length) {
      const dvIds = (snapDocs || []).map((d: any) => d.document_version_id);
      const { data: dvs } = await tdb("document_versions").select("id, document_id").in("id", dvIds);
      const docIds = (dvs || []).map((v: any) => v.document_id);
      if (docIds.length) {
        const { data: docRows } = await tdb("documents").select("id, name").in("id", docIds);
        const nameMap: Record<string, string> = {};
        (docRows || []).forEach((d: any) => { nameMap[d.id] = d.name; });
        (dvs || []).forEach((v: any) => { snapDocNames[v.id] = nameMap[v.document_id] || ""; });
      }
    }
    const { data: snapMats } = await tdb("component_materials")
      .select("substance_name, cas_number, percentage_w_w, reach_svhc, rohs_restricted")
      .eq("component_id", component_id);
    const { data: snapMeta } = await tdb("component_metadata")
      .select("weight_g,length_mm,width_mm,height_mm,base_material,surface_treatment,color_specification,incoming_inspection_method,country_of_origin,hs_code,recycled_content_pct,carbon_footprint_kgco2e,carbon_footprint_source,weee_category,conflict_minerals_free,recycled_content_pct")
      .eq("component_id", component_id).maybeSingle();
    const version_snapshot = comp ? {
      description:      comp.description      || null,
      notes:            comp.notes            || null,
      lifecycle_status: comp.lifecycle_status,
      make_or_buy:      comp.make_or_buy      || "purchased",
      replacement_note: comp.replacement_note || null,
      flag_reason:      comp.flag_reason      || null,
      documents: (snapDocs || []).map((d: any) => ({
        doc_name: snapDocNames[d.document_version_id] || "",
        category: d.category,
        label:    d.label || null,
      })),
      materials: (snapMats || []).map((m: any) => ({
        substance_name:  m.substance_name,
        cas_number:      m.cas_number      || null,
        percentage_w_w:  m.percentage_w_w  ?? null,
        reach_svhc:      m.reach_svhc,
        rohs_restricted: m.rohs_restricted,
      })),
      metadata: snapMeta || null,
    } : null;

    const { data: ver, error } = await tdb("bom_component_versions").insert({
      component_id, revision, spec_summary: spec_summary || null,
      is_current: true, created_by: session.uid || null,
      version_snapshot,
    }).select("id").maybeSingle();
    if (error) throw new Error(error.message);

    // Write audit trail — trigger doesn't fire because bom_components isn't touched
    if (comp) {
      await tdb("bom_component_history").insert({
        organization_id: comp.organization_id,
        component_id,
        changed_at: new Date().toISOString(),
        changed_by: session.uid || null,
        change_type: "version_bumped",
        part_number: comp.part_number,
        oem_number: comp.oem_number,
        name: comp.name,
        description: comp.description,
        type: comp.type,
        lifecycle_status: comp.lifecycle_status,
        notes: `Revision ${revision}${spec_summary ? ": " + spec_summary : ""}`,
      });
    }
    return { version_id: ver.id, revision };
}

// ---- document revision -> BOM node events (PROP-043) -----------------------
// A new version of a document is a change to every component that links it.
// Drawings additionally raise the component revision: a dimension change is a
// change to the part. A supplier reissuing a datasheet is not, so other
// categories record history without bumping.
async function recordDocumentRevision(
  tdb: any, session: any, documentId: string, newVersion: string, newVersionId?: string | null,
): Promise<{ audited: number; bumped: string[] }> {
  const bumped: string[] = [];
  let audited = 0;
  try {
    // Which components link ANY version of this document, and under what category.
    // Ordered: the "previous revision" in the audit note is positional, so an
    // unordered read would name an arbitrary row as the one being superseded.
    const { data: versions } = await tdb("document_versions")
      .select("id, version, created_at").eq("document_id", documentId)
      .order("created_at", { ascending: true });
    const versionIds = (versions || []).map((v: any) => v.id);
    if (!versionIds.length) return { audited, bumped };

    const { data: links } = await tdb("component_documents")
      .select("component_id, category, label, document_version_id")
      .in("document_version_id", versionIds);
    if (!links?.length) return { audited, bumped };

    const { data: doc } = await tdb("documents").select("name").eq("id", documentId).maybeSingle();
    const docName = doc?.name || "document";

    // The revision this document carried before the one just added. Identify
    // the new row by id where we have it: two revisions may share a label
    // (nothing forbids uploading "Rev B" twice), so matching on the string
    // would drop the real predecessor along with the new row.
    const ordered = versions || [];
    const newIdx = newVersionId
      ? ordered.findIndex((v: any) => v.id === newVersionId)
      : ordered.map((v: any) => v.version).lastIndexOf(newVersion);
    const priorRow = newIdx > 0 ? ordered[newIdx - 1]
      : (newIdx === -1 && ordered.length ? ordered[ordered.length - 1] : null);
    const from = priorRow?.version || "—";

    // One component may link the document more than once; audit each node once.
    const seen = new Set<string>();
    for (const link of links) {
      if (seen.has(link.component_id)) continue;
      seen.add(link.component_id);

      const { data: comp } = await tdb("bom_components")
        .select("organization_id, part_number, oem_number, name, description, type, lifecycle_status")
        .eq("id", link.component_id).maybeSingle();
      if (!comp) continue;   // tdb() scopes by org, so a foreign component simply is not found

      try {
        await tdb("bom_component_history").insert({
          organization_id: comp.organization_id,
          component_id: link.component_id,
          changed_at: new Date().toISOString(),
          changed_by: session?.uid || null,
          change_type: "document_revised",
          part_number: comp.part_number, oem_number: comp.oem_number,
          name: comp.name, description: comp.description,
          type: comp.type, lifecycle_status: comp.lifecycle_status,
          notes: `${link.category === "drawing" ? "Drawing" : "Document"} revised: ${docName}${link.label ? ` (${link.label})` : ""} ${from} → ${newVersion || "new revision"}`,
        });
        audited++;
      } catch { /* non-fatal: the document version itself is already saved */ }

      if (link.category === "drawing") {
        try {
          const r = await bumpComponentRevision(
            tdb, session, link.component_id,
            `Drawing revised: ${docName} ${from} → ${newVersion || "new revision"}`,
          );
          bumped.push(`${comp.name} ${r.revision}`);
        } catch { /* a failed bump must not lose the uploaded revision */ }
      }
    }
  } catch { /* auditing must never break the upload it describes */ }
  return { audited, bumped };
}

/**
 * PROP-046: the system's own drawing number, never the supplier's.
 * Same alphabet as part_number — no I, O, 0 or 1 — because these get read off a
 * printed sheet and typed back in. Retries on the (vanishingly unlikely) clash
 * rather than trusting 32^8 blindly; the unique index is per organization.
 */
async function generateDrawingNumber(tdb: any): Promise<string> {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const d = new Date();
  const ym = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    const rand = new Uint8Array(8);
    crypto.getRandomValues(rand);
    const candidate = `RR-DWG-${ym}-${Array.from(rand).map((b) => chars[b % chars.length]).join("")}`;
    const { data } = await tdb("drawings").select("id").eq("drawing_number", candidate);
    if (!(data || []).length) return candidate;
  }
  return `RR-DWG-${ym}-${Date.now().toString(36).toUpperCase()}`;
}

// ---- PROP-045: drawings helpers -------------------------------------------

/**
 * THE supplier visibility choke point.
 *
 * Manufacturing partners need drawings, so the default is that they see them.
 * Every drawing read passes through here, which is the point: making visibility
 * selective per supplier — the expected next step — means changing this one
 * function instead of auditing every query for a forgotten filter. Turning
 * supplier access off entirely is the constant below; withholding a single
 * drawing is its is_supplier_visible column, which needs no deploy.
 */
const SUPPLIER_DRAWINGS_ENABLED = true;
const NIL_UUID = "00000000-0000-0000-0000-000000000000";
/** Per-supplier selectivity landed (docs/SUPPLIER_PORTAL.md): a supplier
 *  session sees the drawings of its assigned parts and nothing else, so the
 *  caller passes the ids supplierScope resolved. No ids given = the old
 *  per-drawing rule alone (is_supplier_visible, never a surgery template). */
function supplierDrawingScope(q: any, role: string, drawingIds?: string[]) {
  if (role !== "supplier") return q;
  if (!SUPPLIER_DRAWINGS_ENABLED) return q.eq("id", NIL_UUID);
  q = q.eq("is_supplier_visible", true).neq("drawing_type", "surgery_template");
  if (drawingIds) q = drawingIds.length ? q.in("id", drawingIds) : q.eq("id", NIL_UUID);
  return q;
}
/** The per-drawing half of the rule, for rows already loaded. */
const supplierMaySeeDrawing = (d: any) =>
  d.is_supplier_visible !== false && (d.drawing_type || "engineering") !== "surgery_template";

/**
 * A → B → … → Z → AA → AB. Drawing revisions are letters, not v1/v2, which is
 * one reason they do not share document_versions' auto-numbering.
 * Hand-entered labels are respected; this only fills the blank.
 */
function nextRevisionLetter(existing: string[]): string {
  // One alphabet for CAD letters and drawing issues: _shared/status-core.mjs
  // owns the rule so the browser, the add-in dialog and this function agree.
  return nextLetterCore(existing);
}

// ---------------------------------------------------------------------------
// Status model (docs/STATUS_MODEL.md): the revision is the controlled object,
// the drawing / CAD model only REPORTS what its revisions say. Every status an
// object shows is derived here. The object-level columns that once carried a
// copy — drawings.status, cad_models.status, cad_models.current_revision,
// cad_model_files.revision, cad_model_files.released_at — and the retired
// checked_* / approved_* stamps are gone (0063 released them, 0064 drops them):
// nothing in this function reads or writes them, and tests/legacy-cleanup
// guards that. The one pointer an object keeps is current_revision_id.
// ---------------------------------------------------------------------------

// storage_path is selected so the release rule can refuse an issue without a
// file (DRAWINGS_TAB_UX §11); getDrawing strips it again before answering.
const DRAWING_REV_FIELDS =
  "id, drawing_id, revision, status, file_name, storage_path, notes, released_at, released_by, "
  + "source_cad_file_id, source_sha256, supplier_revision, created_at";

// Named columns instead of select("*"), so a read never asks for a column
// 0064 drops and what an action answers with is what it names here.
const DRAWING_FIELDS =
  "id, organization_id, drawing_number, title, current_revision_id, is_supplier_visible, created_at, created_by, "
  + "owner_component_id, node_sequence, supplier_drawing_number, drawing_type, render_spec, hand, twin_drawing_id";
const CAD_MODEL_FIELDS =
  "id, component_id, fusion_document_id, fusion_document_name, fusion_project_id, notes, current_revision_id, "
  + "created_at, created_by";

/** Revisions of many drawings in one query, grouped and letter-sorted. */
async function loadDrawingRevisions(tdb: any, drawingIds: string[]): Promise<Record<string, any[]>> {
  const byDrawing: Record<string, any[]> = {};
  if (!drawingIds.length) return byDrawing;
  const { data } = await tdb("drawing_revisions").select(DRAWING_REV_FIELDS).in("drawing_id", drawingIds);
  for (const r of (data || []) as any[]) (byDrawing[r.drawing_id] ||= []).push(r);
  for (const id of Object.keys(byDrawing)) {
    byDrawing[id].sort((a: any, b: any) => compareRevision(a.revision, b.revision));
  }
  return byDrawing;
}

/** Points drawings.current_revision_id at the current (highest) issue and
 *  returns the derived facts. The name is historical: it once mirrored the
 *  derived status into drawings.status as well; that column is gone (0064), so
 *  the pointer is the only thing a drawing row remembers about its issues. */
async function syncDrawingStatus(tdb: any, drawingId: string, revisions?: any[]): Promise<any> {
  const revs = revisions ?? (await loadDrawingRevisions(tdb, [drawingId]))[drawingId] ?? [];
  const derived = deriveObject(revs);
  if (derived.current?.id) {
    await tdb("drawings").update({ current_revision_id: derived.current.id }).eq("id", drawingId);
  }
  return derived;
}

/** Letter-sorted cad_model_revisions of one model, each with its files. */
async function loadCadRevisions(tdb: any, cadModelId: string): Promise<any[]> {
  const [{ data: revRows }, { data: fileRows }] = await Promise.all([
    tdb("cad_model_revisions").select("*").eq("cad_model_id", cadModelId),
    tdb("cad_model_files")
      .select("id, cad_model_revision_id, format, file_name, fusion_version, sha256, storage_path, created_at")
      .eq("cad_model_id", cadModelId).order("format"),
  ]);
  const filesByRev: Record<string, any[]> = {};
  for (const f of (fileRows || []) as any[]) (filesByRev[f.cad_model_revision_id] ||= []).push(f);
  return ((revRows || []) as any[])
    .map((r) => ({ ...r, files: filesByRev[r.id] || [] }))
    .sort((a, b) => compareRevision(a.revision, b.revision));
}

/** Points cad_models.current_revision_id at the current (highest) revision
 *  and returns the derived facts. The name is historical: it once mirrored the
 *  derived status and letter into cad_models.status / current_revision as
 *  well; those columns are gone (0064). */
async function syncCadModel(tdb: any, cadModelId: string, revisions?: any[]): Promise<any> {
  const revs = revisions ?? await loadCadRevisions(tdb, cadModelId);
  const derived = deriveObject(revs);
  await tdb("cad_models").update({ current_revision_id: derived.current?.id ?? null }).eq("id", cadModelId);
  return derived;
}

/** The who/when a transition stamps on the revision row (§5.1, three states
 *  since 2026-11-25): released carries released_at/by; nothing else is stamped.
 *  The retired checked_* / approved_* columns are dropped by 0064. */
function transitionStamp(to: string, session: any, when?: { at?: string | null; by?: string | null }): Record<string, unknown> {
  // Step 3: a release job's row flips when the job finishes, stamped with the REQUEST's time and person
  // (`when`), so the printed Approved date equals the row.
  if (to === "released") return { status: to, released_at: when?.at || new Date().toISOString(), released_by: when ? (when.by ?? null) : (session?.uid || null) };
  return { status: to };
}

/**
 * Release one revision — the same rule on both sides. Only the current (highest)
 * revision may be released; it must carry a file; the previously released one
 * is superseded; released_at/by land on this revision only. The rule itself is
 * releaseCheck in status-core.mjs, so previewRelease can answer with the exact
 * refusal before anything is written. Returns the {error, status} to answer
 * with, or what was superseded.
 */
async function releaseRevisionRow(
  tdb: any, session: any, table: "drawing_revisions" | "cad_model_revisions",
  kind: "drawing" | "cad", revisions: any[], rev: any,
  opts: { at?: string | null; by?: string | null; extra?: Record<string, unknown> } | null = null,
): Promise<{ error: string; status: number } | { superseded: number; superseded_revision: string | null; superseded_ids?: string[]; already?: boolean }> {
  const check = releaseCheck(kind, revisions, rev);
  if ("error" in check) return { error: check.error, status: 400 };
  if (check.already) return { superseded: 0, superseded_revision: null, already: true };
  const prior = revisions.filter((r) => r.status === "released" && r.id !== rev.id);
  const priorIds = prior.map((r) => r.id);
  // The letter that was released before this one — the add-in and the page
  // say "Rev F superseded" from it.
  const supersededLetter = prior.length ? deriveObject(prior).current?.revision ?? null : null;
  if (priorIds.length) await tdb(table).update({ status: "superseded" }).in("id", priorIds);
  // A release job (step 3) also swaps in the stamped file in the same write: the row never says released
  // while it still holds the DRAFT copy.
  const stamp = { ...transitionStamp("released", session, opts ? { at: opts.at ?? null, by: opts.by ?? null } : undefined), ...(opts?.extra || {}) };
  const { error } = await tdb(table).update(stamp).eq("id", rev.id);
  if (error) return { error: error.message, status: 400 };
  // Reflect the change in the in-memory list so callers can derive from it.
  for (const r of revisions) {
    if (r.id === rev.id) Object.assign(r, stamp);
    else if (priorIds.includes(r.id)) r.status = "superseded";
  }
  return { superseded: priorIds.length, superseded_revision: supersededLetter, superseded_ids: priorIds };
}

/** One audit row on one component. Non-fatal by design: an audit write must
 *  never block the change it records. Migration 0032 widens the CHECK that
 *  would otherwise reject the new change_types — silently, inside this catch. */
async function writeBomHistory(
  tdb: any, session: any, componentId: string, changeType: string, notes: string,
): Promise<boolean> {
  try {
    const { data: comp } = await tdb("bom_components")
      .select("organization_id, part_number, oem_number, name, description, type, lifecycle_status")
      .eq("id", componentId).maybeSingle();
    if (!comp) return false;
    await tdb("bom_component_history").insert({
      organization_id: comp.organization_id,
      component_id: componentId,
      changed_at: new Date().toISOString(),
      changed_by: session?.uid || null,
      change_type: changeType,
      part_number: comp.part_number, oem_number: comp.oem_number,
      name: comp.name, description: comp.description,
      type: comp.type, lifecycle_status: comp.lifecycle_status,
      notes,
    });
    return true;
  } catch { return false; }
}

// ---------------------------------------------------------------------------
// Supplier portal (docs/SUPPLIER_PORTAL.md). A supplier session carries sid,
// the suppliers.id of the company. What it may see is the assignment set in
// supplier_components, resolved once per request by supplierScope; every
// supplier-facing read and the one file gate (issueSupplierFile) go through it.
// ---------------------------------------------------------------------------
type SupplierScope = {
  sid: string;
  /** component_id → access flags, every assigned part. */
  parts: Map<string, { drawings: boolean; cad: boolean }>;
  partIds: string[];
  /** The drawings a supplier may see listed: linked (owner or drawing_components)
   *  to an assigned part with drawings on, supplier-visible, not a surgery
   *  template. Released-only is applied on the issues by every caller, as
   *  everywhere a supplier reads drawings. */
  drawingIds: string[];
  drawingParts: Map<string, string[]>;
};
const supplierNotLinked = () =>
  json({ error: "Your account is not linked to a supplier yet. Contact Rushroom." }, 403);
async function supplierScope(tdb: any, session: any): Promise<SupplierScope | null> {
  const sid = typeof session?.sid === "string" && session.sid ? session.sid : "";
  if (!sid) return null;
  // Liveness, per request (§6): the company must still be active and, for a
  // person's session, the account still approved and still linked to this
  // company. The admin's preview (imp: true) carries the admin's uid, so only
  // the company is checked for it. Any miss is the same 403 as no sid.
  const imp = session?.imp === true;
  const uid = typeof session?.uid === "string" && session.uid ? session.uid : "";
  if (!imp && !uid) return null;
  const [{ data: supplierRow }, { data: userRow }] = await Promise.all([
    tdb("suppliers").select("id, status").eq("id", sid).maybeSingle(),
    imp ? Promise.resolve({ data: null }) : db.from("users").select("id, status, supplier_id").eq("id", uid).maybeSingle(),
  ]);
  if (!supplierRow || supplierRow.status !== "active") return null;
  if (!imp && (!userRow || userRow.status !== "approved" || userRow.supplier_id !== sid)) return null;
  const { data: rows } = await tdb("supplier_components").select("component_id, drawings, cad").eq("supplier_id", sid);
  const parts = new Map<string, { drawings: boolean; cad: boolean }>();
  for (const r of (rows || []) as any[]) parts.set(r.component_id, { drawings: r.drawings !== false, cad: r.cad === true });
  const partIds = [...parts.keys()];
  const drawingPartIds = partIds.filter((id) => parts.get(id)!.drawings);
  const drawingParts = new Map<string, string[]>();
  if (drawingPartIds.length) {
    const [{ data: links }, { data: owned }] = await Promise.all([
      tdb("drawing_components").select("drawing_id, component_id").in("component_id", drawingPartIds),
      tdb("drawings").select("id, owner_component_id").in("owner_component_id", drawingPartIds),
    ]);
    const add = (drawingId: string, componentId: string) => {
      const list = drawingParts.get(drawingId) || [];
      if (!list.includes(componentId)) list.push(componentId);
      drawingParts.set(drawingId, list);
    };
    for (const l of (links || []) as any[]) add(l.drawing_id, l.component_id);
    for (const d of (owned || []) as any[]) add(d.id, d.owner_component_id);
    const candidateIds = [...drawingParts.keys()];
    if (candidateIds.length) {
      const { data: drws } = await tdb("drawings").select("id, is_supplier_visible, drawing_type").in("id", candidateIds);
      const visible = new Set(((drws || []) as any[]).filter(supplierMaySeeDrawing).map((d) => d.id));
      for (const id of candidateIds) if (!visible.has(id)) drawingParts.delete(id);
    }
  }
  return { sid, parts, partIds, drawingIds: [...drawingParts.keys()], drawingParts };
}

/**
 * What a supplier could be shown for these parts: per part the released issue
 * of every supplier-visible engineering drawing linked to it (one row per
 * drawing, by drawing number) and the released CAD revision's STEP file. The
 * access flags are applied by the caller — supplierHome honours them, the
 * admin's getSupplier shows what each flag would open. Whole-set queries.
 */
async function supplierPartFiles(tdb: any, partIds: string[]) {
  const drawingsByPart = new Map<string, any[]>();
  const cadByPart = new Map<string, any>();
  if (!partIds.length) return { drawingsByPart, cadByPart };
  const [{ data: links }, { data: owned }, { data: models }] = await Promise.all([
    tdb("drawing_components").select("drawing_id, component_id").in("component_id", partIds),
    tdb("drawings").select("id, owner_component_id").in("owner_component_id", partIds),
    tdb("cad_models").select("id, component_id").in("component_id", partIds),
  ]);
  const partsOfDrawing = new Map<string, Set<string>>();
  const link = (drawingId: string, componentId: string) => {
    if (!partsOfDrawing.has(drawingId)) partsOfDrawing.set(drawingId, new Set());
    partsOfDrawing.get(drawingId)!.add(componentId);
  };
  for (const l of (links || []) as any[]) link(l.drawing_id, l.component_id);
  for (const d of (owned || []) as any[]) link(d.id, d.owner_component_id);
  const drawingIds = [...partsOfDrawing.keys()];
  if (drawingIds.length) {
    const [{ data: drws }, revsByDrawing] = await Promise.all([
      tdb("drawings").select("id, drawing_number, title, supplier_drawing_number, is_supplier_visible, drawing_type").in("id", drawingIds),
      loadDrawingRevisions(tdb, drawingIds),
    ]);
    for (const d of (drws || []) as any[]) {
      if (!supplierMaySeeDrawing(d)) continue;
      const released = deriveObject(revsByDrawing[d.id] || []).released;
      if (!released) continue;
      const row = {
        drawing_id: d.id, drawing_number: d.drawing_number, title: d.title,
        issue: released.revision, released_at: released.released_at ?? null,
        file_name: released.file_name, drawing_revision_id: released.id,
        supplier_drawing_number: d.supplier_drawing_number || "",
      };
      for (const c of partsOfDrawing.get(d.id)!) {
        if (!drawingsByPart.has(c)) drawingsByPart.set(c, []);
        drawingsByPart.get(c)!.push(row);
      }
    }
    for (const list of drawingsByPart.values()) {
      list.sort((a, b) => a.drawing_number.localeCompare(b.drawing_number, undefined, { numeric: true, sensitivity: "base" }));
    }
  }
  const modelIds = ((models || []) as any[]).map((m) => m.id);
  if (modelIds.length) {
    const [{ data: revs }, { data: files }] = await Promise.all([
      tdb("cad_model_revisions").select("id, cad_model_id, revision, status, released_at").in("cad_model_id", modelIds),
      tdb("cad_model_files").select("id, cad_model_id, cad_model_revision_id, file_name, fusion_version, sha256, format, created_at")
        .in("cad_model_id", modelIds).eq("format", "step").order("created_at", { ascending: true }),
    ]);
    const revsByModel = new Map<string, any[]>();
    for (const r of (revs || []) as any[]) {
      if (!revsByModel.has(r.cad_model_id)) revsByModel.set(r.cad_model_id, []);
      revsByModel.get(r.cad_model_id)!.push(r);
    }
    const stepByRev = new Map<string, any>();
    for (const f of (files || []) as any[]) if (!stepByRev.has(f.cad_model_revision_id)) stepByRev.set(f.cad_model_revision_id, f);
    for (const m of (models || []) as any[]) {
      if (!m.component_id) continue;
      const released = deriveObject(revsByModel.get(m.id) || []).released;
      const step = released ? stepByRev.get(released.id) : null;
      if (!released || !step) continue;
      cadByPart.set(m.component_id, {
        cad_model_revision_id: released.id, revision: released.revision, released_at: released.released_at ?? null,
        file_name: step.file_name, fusion_version: step.fusion_version ?? null,
        sha8: String(step.sha256 || "").slice(0, 8), cad_file_id: step.id,
      });
    }
  }
  return { drawingsByPart, cadByPart };
}

/**
 * The one gate between a supplier session and a file (SUPPLIER_PORTAL §6.1):
 * the revision/file must belong to a part assigned to the supplier with the
 * matching flag, be released, and (drawings) be supplier-visible and not a
 * surgery template. Every check that fails answers 404 — never 403, which
 * would confirm the file exists. A URL is issued only after one
 * supplier_file_events row is written; the audit is not best-effort here.
 */
async function issueSupplierFile(
  tdb: any, session: any, scope: SupplierScope, kind: string, id: string, opts: { inline?: boolean } = {},
): Promise<{ url: string; file_name: string; expires_in: number } | { error: string; status: number }> {
  const notFound = { error: "File not found", status: 404 };
  if (!id) return notFound;
  let storagePath = "", fileName = "";
  const event: Record<string, unknown> = { supplier_id: scope.sid, user_id: session.uid ?? null, kind };
  if (kind === "drawing") {
    const { data: revs } = await tdb("drawing_revisions")
      .select("id, drawing_id, storage_path, file_name, status").eq("id", id);
    const rev = (revs || [])[0];
    if (!rev) return notFound;
    if (rev.status !== "released") return notFound;
    // Assignment, drawings flag, is_supplier_visible and drawing type in one
    // set: the drawings supplierScope resolved for this session.
    if (!scope.drawingParts.has(rev.drawing_id)) return notFound;
    // And the parent drawing re-read through the choke point, so the file is
    // reached the way the listing is (tests/drawings: one rule, every read).
    const { data: allowed } = await supplierDrawingScope(
      tdb("drawings").select("id").eq("id", rev.drawing_id), "supplier", scope.drawingIds);
    if (!(allowed || []).length) return notFound;
    storagePath = rev.storage_path; fileName = rev.file_name; event.drawing_revision_id = rev.id;
  } else if (kind === "cad") {
    const { data: files } = await tdb("cad_model_files")
      .select("id, cad_model_id, cad_model_revision_id, format, storage_path, file_name").eq("id", id);
    const f = (files || [])[0];
    if (!f) return notFound;
    // The supplier is given the STEP, never the Fusion archive or the preview.
    if (String(f.format || "").toLowerCase() !== "step") return notFound;
    const { data: revs } = await tdb("cad_model_revisions").select("id, status").eq("id", f.cad_model_revision_id);
    if ((revs || [])[0]?.status !== "released") return notFound;
    const { data: models } = await tdb("cad_models").select("id, component_id").eq("id", f.cad_model_id);
    const model = (models || [])[0];
    if (!model?.component_id) return notFound;
    if (!scope.parts.get(model.component_id)?.cad) return notFound;
    storagePath = f.storage_path; fileName = f.file_name; event.cad_file_id = f.id;
  } else {
    return notFound;
  }
  if (!storagePath) return notFound;
  event.file_name = fileName;
  const { error: auditErr } = await tdb("supplier_file_events").insert(event);
  if (auditErr) return { error: "The download could not be recorded. Try again.", status: 500 };
  // A Download is served as an attachment (the download option sets
  // Content-Disposition); the viewer asks for inline and gets the plain URL.
  const { data: signed, error } = await db.storage.from(DOC_BUCKET)
    .createSignedUrl(storagePath, 600, opts.inline ? undefined : { download: fileName });
  if (error || !signed?.signedUrl) return notFound;
  return { url: signed.signedUrl, file_name: fileName, expires_in: 600 };
}

// ---------------------------------------------------------------------------
// CAD change-order test agent (docs/TEST_AGENT.md). The rules live in
// _shared/test-agent-core.mjs; this section only loads rows and writes runs.
// ---------------------------------------------------------------------------

/**
 * The registry as the portal sees one part: the facts verifyRun compares before
 * and after a run. Mirrors getComponentCad (drawings through drawing_components,
 * CAD through loadCadRevisions) and adds the supplier view and the history count.
 * Returns null when the part does not exist; model is null when it has no CAD.
 */
async function cadTestSnapshot(tdb: any, componentId: string): Promise<{ snapshot: any; model: any; component: any } | null> {
  const { data: component } = await tdb("bom_components").select("id, part_number, name").eq("id", componentId).maybeSingle();
  if (!component) return null;

  const { data: dlinks } = await tdb("drawing_components").select("drawing_id, role").eq("component_id", componentId);
  const drawingIds = [...new Set(((dlinks || []) as any[]).map((l) => l.drawing_id))];
  let drawings: any[] = [];
  if (drawingIds.length) {
    const { data: drws } = await tdb("drawings").select("id, drawing_number, is_supplier_visible").in("id", drawingIds);
    const revsByDrawing = await loadDrawingRevisions(tdb, drawingIds);
    const roleOf: Record<string, string> = {};
    for (const l of (dlinks || []) as any[]) {
      if (!roleOf[l.drawing_id] || l.role === "depicts") roleOf[l.drawing_id] = l.role;
    }
    drawings = ((drws || []) as any[]).map((d) => ({
      id: d.id, drawing_number: d.drawing_number, role: roleOf[d.id] || "depicts",
      is_supplier_visible: d.is_supplier_visible !== false,
      revisions: (revsByDrawing[d.id] || []).map((r: any) => ({
        id: r.id, revision: r.revision, status: r.status, source_sha256: r.source_sha256 || null,
        source_cad_file_id: r.source_cad_file_id || null,
      })),
    }));
  }

  const { data: modelRows } = await tdb("cad_models").select(CAD_MODEL_FIELDS).eq("component_id", componentId);
  const model = (modelRows || [])[0] || null;
  const revisions = model ? await loadCadRevisions(tdb, model.id) : [];

  const { count } = await tdb("bom_component_history")
    .select("id", { count: "exact", head: true }).eq("component_id", componentId);

  const summary = statusSummary({
    drawings,
    cad: model ? { revisions: revisions.map((r) => ({
      id: r.id, revision: r.revision, status: r.status,
      files: r.files.map((f: any) => ({ id: f.id, format: f.format, sha256: f.sha256 ?? null })),
    })) } : null,
  });
  const snapshot = buildSnapshot({
    at: new Date().toISOString(), component, model, revisions, drawings,
    historyCount: count ?? 0, warnings: summary.warnings,
  });
  return { snapshot, model, component };
}

/** Apply the lazy timeouts to every open run of the org before anyone reads
 *  them. Cheap: one indexed select; writes only when a run actually expired. */
async function expireCadTestRuns(tdb: any): Promise<any[]> {
  const { data: open } = await tdb("cad_test_runs")
    .select("id, status, requested_at, claimed_at, steps").in("status", ["requested", "running"])
    .order("requested_at", { ascending: true });
  const now = Date.now();
  const still: any[] = [];
  for (const run of (open || []) as any[]) {
    const patch = timeoutPatch(run, now);
    if (patch) await tdb("cad_test_runs").update(patch).eq("id", run.id).eq("status", run.status);
    else still.push(run);
  }
  // The runs still open, oldest first — the poll and the one-at-a-time check
  // read this list instead of selecting again (one query on the idle path).
  return still;
}

/** The run as the panel and the add-in read it: part and Fusion document
 *  attached, steps normalised to the twelve. */
async function withCadTestContext(tdb: any, runs: any[]): Promise<any[]> {
  const rows = (runs || []).filter(Boolean);
  if (!rows.length) return [];
  const compIds = [...new Set(rows.map((r) => r.component_id).filter(Boolean))];
  const modelIds = [...new Set(rows.map((r) => r.cad_model_id).filter(Boolean))];
  const [{ data: comps }, { data: models }] = await Promise.all([
    compIds.length ? tdb("bom_components").select("id, part_number, name").in("id", compIds) : { data: [] },
    modelIds.length ? tdb("cad_models").select("id, fusion_document_id, fusion_document_name").in("id", modelIds) : { data: [] },
  ]);
  const compMap: Record<string, any> = {};
  for (const c of (comps || []) as any[]) compMap[c.id] = c;
  const modelMap: Record<string, any> = {};
  for (const m of (models || []) as any[]) modelMap[m.id] = m;
  return rows.map((r) => {
    const c = compMap[r.component_id] || {};
    const m = modelMap[r.cad_model_id] || {};
    return {
      ...r,
      steps: normaliseSteps(r.steps),
      part_number: c.part_number ?? r.before?.part_number ?? null,
      component_name: c.name ?? r.before?.component_name ?? null,
      fusion_document_id: m.fusion_document_id ?? r.before?.fusion_document_id ?? null,
      fusion_document_name: m.fusion_document_name ?? r.before?.fusion_document_name ?? null,
    };
  });
}

// ---------------------------------------------------------------------------
// One rule for "a new issue on a drawing" (the releaseRevisionRow pattern):
// addDrawingRevision (the upload modal) and finishDrawingRender (the worker)
// both go through here, so the letter check, the source-CAD facts, the
// current-revision pointer and the audit fan-out
// cannot drift between a hand upload and a rendered issue.
// ---------------------------------------------------------------------------

/**
 * Insert one issue on `drawing` ({ id, drawing_number, title }).
 *  opts.revision     — the letter; blank → nextRevisionLetter of the existing ones.
 *                      A letter below the current issue is refused (§5.2); a
 *                      letter that already exists is refused by the unique index.
 *  opts.storage_path, opts.file_name — the PDF already in DOC_BUCKET.
 *  opts.notes, opts.source_cad_file_id, opts.source_sha256 — optional facts.
 *  opts.supplier_revision, opts.supplier_file_name — a hand upload's facts
 *                      (createDrawingWithRevision, Issue A of a new drawing).
 * Returns { id, revision, audit } or { error, status } to answer with.
 */
async function insertDrawingRevision(
  tdb: any, session: any, drawing: any,
  opts: { revision?: string; storage_path: string; file_name: string; notes?: string | null;
          source_cad_file_id?: string | null; source_sha256?: string | null;
          supplier_revision?: string | null; supplier_file_name?: string | null; pdf_sha256?: string | null;
          pins?: { spec_version_id?: string | null; spec_patch_id?: string | null; render_job_id?: string | null;
                   dimension_list_sha256?: string | null; geometry_sha256?: string | null } },
): Promise<{ id: string; revision: string; audit: { audited: number; bumped: string[] } } | { error: string; status: number }> {
  const drawing_id = String(drawing.id);
  const existing = (await loadDrawingRevisions(tdb, [drawing_id]))[drawing_id] || [];
  const priorLabels = existing.map((r: any) => r.revision);
  const current = deriveObject(existing).current;
  const revision = String(opts.revision ?? "").trim().toUpperCase().slice(0, 10)
    || nextRevisionLetter(priorLabels);
  // Letters are chosen, not counted, but a new issue must sort after every
  // existing one (§5.2) — an out-of-order letter is refused, not reshuffled.
  if (current && compareRevision(revision, current.revision) < 0) {
    return { error: `Issue ${revision} is below the current ${current.revision}`, status: 400 };
  }
  const from = current ? current.revision : "—";

  const { data: inserted, error } = await tdb("drawing_revisions").insert({
    drawing_id, revision, storage_path: opts.storage_path, file_name: String(opts.file_name).slice(0, 200),
    notes: opts.notes ? String(opts.notes).slice(0, 1000) : null,
    // The STEP this drawing was made from (drawset.py writes its sha256 into
    // .sources.json) — lets statusSummary say "not from the released CAD".
    source_cad_file_id: String(opts.source_cad_file_id ?? "").trim() || null,
    source_sha256: opts.source_sha256 ? String(opts.source_sha256).trim().toLowerCase().slice(0, 64) : null,
    supplier_revision: opts.supplier_revision ? String(opts.supplier_revision).slice(0, 40) : null,
    supplier_file_name: opts.supplier_file_name ? String(opts.supplier_file_name).slice(0, 500) : null,
    // Step 3: the sha of the stored file (a rendered issue's stamped PDF); a hand upload sends none.
    ...(opts.pdf_sha256 && /^[0-9a-f]{64}$/i.test(String(opts.pdf_sha256)) ? { pdf_sha256: String(opts.pdf_sha256).toLowerCase() } : {}),
    // A rendered issue's pins (§3.4) go in with the row, never after it: the row is current from this insert on,
    // and a Release asked for before a later write would read an engine-drawn issue as a hand upload (step 7).
    ...(opts.pins ? {
      spec_version_id: opts.pins.spec_version_id ?? null, spec_patch_id: opts.pins.spec_patch_id ?? null,
      render_job_id: opts.pins.render_job_id ?? null,
      dimension_list_sha256: opts.pins.dimension_list_sha256 ?? null, geometry_sha256: opts.pins.geometry_sha256 ?? null,
    } : {}),
    created_by: session.uid || null,
  }).select("id").maybeSingle();
  if (error) {
    if (/duplicate key|unique/i.test(error.message)) {
      return { error: `Revision ${revision} already exists on this drawing`, status: 400 };
    }
    return { error: error.message, status: 400 };
  }
  // The new issue is draft and current, so the drawing now reports
  // "F released · G draft" instead of lying "released" (the §1 fault).
  await tdb("drawings").update({ current_revision_id: inserted?.id }).eq("id", drawing_id);
  await syncDrawingStatus(tdb, drawing_id);

  // A drawing revision is a change to every BOM node that shows it — the same
  // rule PROP-043 established, now on the drawings chain.
  const audit = await recordDrawingEvent(tdb, session, drawing_id, "drawing_revised",
    `Drawing revised: ${drawing.drawing_number} ${drawing.title} ${from} → ${revision}`,
    { bump: true, bumpSummary: `Drawing revised: ${drawing.drawing_number} ${from} → ${revision}` });

  return { id: inserted?.id, revision, audit };
}

/**
 * The ONLY other writer of a drawing_revisions row's file (DYNAMIC_DRAWINGS
 * §3.7): an iterated draft keeps its letter and takes the candidate's file.
 * Re-checks here, not at request, that the issue is still `draft` AND still
 * the drawing's current one — the release modal and "Made from" describe this
 * row, so it is never half-true. Swaps storage_path, file_name, the source-CAD
 * facts and the spec pins; writes platform_audit `drawing_draft_file_replaced`
 * and one bom_component_history line per linked part (no revision bump: the
 * letter did not move, STATUS_MODEL §5.2).
 * Returns { id, revision, previous_storage_path, audit } or { error, status }.
 */
async function replaceDraftRevisionFile(
  tdb: any, session: any, drawing: any, revision: any,
  opts: { storage_path: string; file_name: string; source_cad_file_id?: string | null; source_sha256?: string | null;
          pins: { spec_version_id?: string | null; spec_patch_id?: string | null; render_job_id?: string | null;
                  dimension_list_sha256?: string | null; geometry_sha256?: string | null };
          reason?: string | null; pdf_sha256?: string | null },
): Promise<{ id: string; revision: string; previous_storage_path: string | null; audit: { audited: number; bumped: string[] } } | { error: string; status: number }> {
  const drawing_id = String(drawing.id);
  const existing = (await loadDrawingRevisions(tdb, [drawing_id]))[drawing_id] || [];
  const fresh = existing.find((r: any) => r.id === revision.id);
  if (!fresh) return { error: `Issue ${revision.revision ?? "?"} no longer exists`, status: 404 };
  if (fresh.status !== "draft") return { error: `Issue ${fresh.revision} is ${fresh.status}; only a draft takes a new file`, status: 409 };
  const current = deriveObject(existing).current;
  if (!current || current.id !== fresh.id) {
    return { error: `Issue ${fresh.revision} is not the current issue (${current?.revision ?? "none"} is)`, status: 409 };
  }
  const patch: Record<string, unknown> = {
    storage_path: opts.storage_path, file_name: String(opts.file_name).slice(0, 200),
    source_cad_file_id: String(opts.source_cad_file_id ?? "").trim() || null,
    source_sha256: opts.source_sha256 ? String(opts.source_sha256).trim().toLowerCase().slice(0, 64) : null,
    spec_version_id: opts.pins.spec_version_id ?? null,
    spec_patch_id: opts.pins.spec_patch_id ?? null,
    render_job_id: opts.pins.render_job_id ?? null,
    dimension_list_sha256: opts.pins.dimension_list_sha256 ?? null,
    geometry_sha256: opts.pins.geometry_sha256 ?? null,
    // Step 3: the sha of the file the draft now holds (the candidate's stamped copy); null when the worker sent none.
    pdf_sha256: opts.pdf_sha256 && /^[0-9a-f]{64}$/i.test(String(opts.pdf_sha256)) ? String(opts.pdf_sha256).toLowerCase() : null,
  };
  // Guarded by status = draft once more at the write, so two Keeps or a release
  // racing this one cannot both win.
  const { data: upd, error } = await tdb("drawing_revisions").update(patch)
    .eq("id", fresh.id).eq("status", "draft").select("id");
  if (error) return { error: error.message, status: 400 };
  if (!upd?.length) return { error: `Issue ${fresh.revision} changed under this request; reload`, status: 409 };
  try {
    await db.from("platform_audit").insert({
      actor_user_id: session.uid ?? null, actor_email: session.email ?? null,
      action: "drawing_draft_file_replaced", target_organization_id: (session.org as string) || RUSHROOM_ORG_ID,
      detail: {
        drawing_id, drawing_number: drawing.drawing_number, issue: fresh.revision,
        previous: { storage_path: fresh.storage_path, file_name: fresh.file_name, source_cad_file_id: fresh.source_cad_file_id ?? null, source_sha256: fresh.source_sha256 ?? null },
        next: patch, reason: opts.reason ?? null,
      },
    });
  } catch { /* the history line below is the second trace */ }
  // The same fan-out as a new issue, without the bump: the drawing's file
  // changed, the letter did not. change_type stays within the 0067 CHECK.
  const audit = await recordDrawingEvent(tdb, session, drawing_id, "drawing_revised",
    `Drawing ${drawing.drawing_number} ${drawing.title} Issue ${fresh.revision} (draft) re-rendered: file replaced${opts.reason ? ` — ${opts.reason}` : ""}`,
    { bump: false });
  return { id: fresh.id, revision: fresh.revision, previous_storage_path: fresh.storage_path ?? null, audit };
}

// ---------------------------------------------------------------------------
// Drawing spec governance (docs/DYNAMIC_DRAWINGS.md §3, §5.1): the template
// body is a versioned row, the per-drawing patch an append-only chain. The
// pure rules (vocabulary, validation, canonical form, hashing) live in
// _shared/drawing-spec-core.mjs; this section only loads and writes rows.
// ---------------------------------------------------------------------------

const SPEC_PATCH_FIELDS =
  "id, drawing_id, seq, parent_id, spec_version_id, patch, patch_sha256, operations, origin, prompt, selection, proposal, "
  + "turn_id, status, job_id, created_by, created_at";
const SPEC_VERSION_FIELDS = "id, name, version, kind, body, body_sha256, registered_by, created_at, origin, author_user_id, parent_version_id, promoted_from_drawing_id, note";
const SPEC_PATCH_ORIGINS = ["click", "dialogue", "carry", "hand"];
const RENDER_ARTIFACT_KEYS = ["pdf", "dimensions", "entities"];

/** Where a job's render artefacts live in DOC_BUCKET (every artefact kind).
 *  A sandbox job has no drawing: its folder keys on the template item
 *  (DRAWING_TEMPLATES phase 1). A preview job (phase 6) the same. */
const renderArtifactPrefix = (job: { drawing_id: string | null; id: string; mode?: string | null; template_item_id?: string | null }) =>
  (job.mode === "sandbox" || job.mode === "preview" || job.mode === "features" || job.mode === "catch") && job.template_item_id
    ? `drawing-templates/items/${job.template_item_id}/renders/${job.id}/`
    : `drawings/${job.drawing_id}/renders/${job.id}/`;

/** The patch chain of one drawing, seq ascending. */
async function loadSpecPatches(tdb: any, drawingId: string): Promise<any[]> {
  const { data } = await tdb("drawing_spec_patches").select(SPEC_PATCH_FIELDS)
    .eq("drawing_id", drawingId).order("seq", { ascending: true });
  return (data || []) as any[];
}

/** One spec version row, or null. */
async function loadSpecVersion(tdb: any, versionId: string | null | undefined): Promise<any | null> {
  if (!versionId) return null;
  const { data } = await tdb("drawing_spec_versions").select(SPEC_VERSION_FIELDS).eq("id", versionId).maybeSingle();
  return data || null;
}

/** result.artifacts as the worker reported it, kept only when every path sits
 *  under this job's render folder — a path elsewhere could name another
 *  drawing's file and a later discard would remove it. */
function normaliseRenderArtifacts(job: any, raw: unknown): { pdf: string | null; pngs: string[]; dimensions: string | null; entities: string | null; pdf_draft?: string } {
  const prefix = renderArtifactPrefix(job);
  const ok = (p: unknown) => typeof p === "string" && p.startsWith(prefix) && !p.includes("..") ? p : null;
  const a = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  // Step 3: an issue or iterate render also keeps the stamped copy (DRAFT and the facts) beside the clean PDF.
  // Only when the worker sent one, so the sandbox, preview and older shapes stay exactly as they were.
  const draft = ["issue", "iterate"].includes(job?.mode || "issue") ? ok(a.pdf_draft) : null;
  return {
    pdf: ok(a.pdf), dimensions: ok(a.dimensions), entities: ok(a.entities),
    pngs: Array.isArray(a.pngs) ? a.pngs.map(ok).filter((p): p is string => !!p).slice(0, 50) : [],
    ...(draft ? { pdf_draft: draft } : {}),
  };
}

/** Signed URLs (1 h) for a finished job's artefacts; a missing artefact is null. */
async function signRenderArtifacts(result: any): Promise<{ pdf: string | null; pngs: string[]; dimensions: string | null; entities: string | null; expires_in: number }> {
  const a = result && result.artifacts && typeof result.artifacts === "object" ? result.artifacts : {};
  const sign = async (path: unknown): Promise<string | null> => {
    if (!path || typeof path !== "string") return null;
    const { data } = await db.storage.from(DOC_BUCKET).createSignedUrl(path, 3600);
    return data?.signedUrl ?? null;
  };
  const pngs: string[] = [];
  for (const p of Array.isArray(a.pngs) ? a.pngs : []) { const u = await sign(p); if (u) pngs.push(u); }
  return { pdf: await sign(a.pdf), pngs, dimensions: await sign(a.dimensions), entities: await sign(a.entities), expires_in: 3600 };
}

/** getDrawingSpec's artefact block in the shape §5.1 names (dimensions_url,
 *  entities_url, png_urls[], plus pdf_url and expires_in); null → every url
 *  null. getDrawingRenderArtifacts keeps the storage-key names (pdf, pngs,
 *  dimensions, entities) since its caller reads paths beside the urls. */
function specArtifactUrls(signed: { pdf: string | null; pngs: string[]; dimensions: string | null; entities: string | null; expires_in: number } | null) {
  return {
    pdf_url: signed?.pdf ?? null, png_urls: signed?.pngs ?? [],
    dimensions_url: signed?.dimensions ?? null, entities_url: signed?.entities ?? null,
    expires_in: signed?.expires_in ?? 0,
  };
}

/** The dimension rows of a finished job's sidecar (artifacts.dimensions) —
 *  the sidecar is a list, or an object holding one under `rows` /
 *  `dimensions` — or NULL when no list was read (no sidecar named, a storage
 *  error, a file that does not parse). Null is not an empty list: a reader
 *  that diffs must tell the two apart (Compare). */
async function readJobDimensions(result: any): Promise<any[] | null> {
  const path = result?.artifacts?.dimensions;
  if (!path || typeof path !== "string") return null;
  try {
    const { data, error } = await db.storage.from(DOC_BUCKET).download(path);
    if (error || !data) return null;
    const parsed = JSON.parse(await data.text());
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === "object") {
      if (Array.isArray(parsed.rows)) return parsed.rows;
      if (Array.isArray(parsed.dimensions)) return parsed.dimensions;
    }
  } catch { /* not read */ }
  return null;
}
/** As readJobDimensions, with [] for "not read": for a reader that only counts
 *  (an unreadable sidecar means no blast radius there, not a failure). */
async function loadJobDimensions(result: any): Promise<any[]> {
  return (await readJobDimensions(result)) ?? [];
}

/** Every object under a job's render folder removed (best effort; the paths
 *  the result names are always included even when the listing fails). */
async function removeRenderArtifacts(job: any): Promise<number> {
  const prefix = renderArtifactPrefix(job);
  const paths = new Set<string>();
  const a = job?.result?.artifacts;
  if (a && typeof a === "object") {
    for (const k of RENDER_ARTIFACT_KEYS) if (typeof a[k] === "string" && a[k].startsWith(prefix)) paths.add(a[k]);
    for (const p of Array.isArray(a.pngs) ? a.pngs : []) if (typeof p === "string" && p.startsWith(prefix)) paths.add(p);
  }
  try {
    const { data: listed } = await db.storage.from(DOC_BUCKET).list(prefix.slice(0, -1), { limit: 200 });
    for (const o of (listed || []) as any[]) if (o?.name) paths.add(prefix + o.name);
  } catch { /* fall back to the named paths */ }
  if (!paths.size) return 0;
  const { error } = await db.storage.from(DOC_BUCKET).remove([...paths]);
  return error ? 0 : paths.size;
}

/** On (DRAWING_TEMPLATES §7): the spec version this drawing's file is made
 *  with — the version pinned on its current issue; for a draft, the base of
 *  its accepted patch; else the issue's render job's version, else the
 *  catalogue's current version of drawings.render_spec. An open carry or a
 *  dead row never moves it (onVersionId, _shared/drawing-spec-core.mjs).
 *  Null when the drawing has no governed spec. */
async function resolveDrawingSpecVersion(tdb: any, drawing: any, patches: any[]): Promise<any | null> {
  return (await resolveDrawingOn(tdb, drawing, patches)).on;
}
/** On, with what it was read from: the current issue's row (its created_at
 *  bounds the live head, liveHead's `since`) and the accepted patch row. */
async function resolveDrawingOn(tdb: any, drawing: any, patches: any[]): Promise<{ on: any | null; revision: any | null; accepted: any | null }> {
  let revision: any = null;
  if (drawing.current_revision_id) {
    const { data: rev } = await tdb("drawing_revisions").select("id, status, spec_version_id, render_job_id, created_at").eq("id", drawing.current_revision_id).maybeSingle();
    revision = rev || null;
  }
  const accepted = drawing.spec_patch_id ? (patches || []).find((p) => p.id === drawing.spec_patch_id) || null : null;
  // The job and the catalogue are read only when nothing nearer answers.
  let on = onVersionId({ revision, accepted });
  if (!on && revision?.render_job_id) {
    const { data: job } = await tdb("drawing_render_jobs").select("spec_version_id").eq("id", revision.render_job_id).maybeSingle();
    on = onVersionId({ revision, accepted, jobVersionId: job?.spec_version_id ?? null });
  }
  if (!on && drawing.render_spec) {
    const { data: specRow } = await tdb("drawing_render_specs").select("current_version_id").eq("name", drawing.render_spec).maybeSingle();
    on = onVersionId({ revision, accepted, catalogueVersionId: specRow?.current_version_id ?? null });
  }
  return { on: on ? await loadSpecVersion(tdb, on) : null, revision, accepted };
}

/** Live head (DRAWING_TEMPLATES §7): what the next change builds on — the
 *  newest patch row of the current issue that is not discarded or failed, and
 *  the version it is based on (On's when the drawing has no live row). A step
 *  left open on an earlier issue is not it (liveHead's accepted / since).
 *  `tail` is the highest seq of any status: seq numbering and the parent_seq
 *  guard read that. */
async function resolveLiveHead(tdb: any, drawing: any, patches: any[]): Promise<{ head: any | null; tail: any | null; on: any | null; version: any | null; revision: any | null }> {
  const { on, revision, accepted } = await resolveDrawingOn(tdb, drawing, patches);
  const head = liveHead(patches, { accepted, since: revision?.created_at ?? null });
  const tail = chainTail(patches);
  const vid = headVersionId({ head, on: on?.id ?? null });
  const version = !vid ? null : on && on.id === vid ? on : await loadSpecVersion(tdb, vid);
  return { head, tail, on, version, revision };
}

/** The catalogue with each row's current version attached (version,
 *  body_sha256, kind) — what the modal and the rail show. */
async function listSpecsWithVersions(tdb: any): Promise<any[]> {
  const { data: specs } = await tdb("drawing_render_specs").select("*").order("name");
  const rows = (specs || []) as any[];
  const ids = [...new Set(rows.map((r) => r.current_version_id).filter(Boolean))];
  const byId: Record<string, any> = {};
  if (ids.length) {
    const { data: versions } = await tdb("drawing_spec_versions").select("id, name, version, kind, body_sha256, created_at, origin").in("id", ids);
    for (const v of (versions || []) as any[]) byId[v.id] = v;
  }
  return rows.map((r) => {
    const v = r.current_version_id ? byId[r.current_version_id] : null;
    return { ...r, template: r.template === true, version: v?.version ?? null, body_sha256: v?.body_sha256 ?? null, kind: v?.kind ?? null, origin: v?.origin ?? null };
  });
}

/** The templates and their CURRENT version — what the worker mirrors into
 *  specs/<name>.yaml (DRAWING_DIALOGUE §5): name, version, body sha, origin. */
async function templateList(tdb: any): Promise<{ name: string; version: number | null; body_sha256: string | null; origin: string | null }[]> {
  const rows = await listSpecsWithVersions(tdb);
  // The Base alone (DRAWING_TEMPLATES §5.3): the Mac mirror writes a file for
  // every template listed, and must never write a type body to specs/.
  return rows.filter((r) => r.level === "base" && r.template && r.current_version_id)
    .map((r) => ({ name: r.name, version: r.version, body_sha256: r.body_sha256, origin: r.origin }));
}

/** How many drawings are On each version of a template (DRAWING_TEMPLATES
 *  §7): the version pinned on the current issue, overridden only by a DRAFT's
 *  accepted patch (countOnVersions). A carry not yet kept, or a discarded or
 *  failed row, counts for nothing. For the rail's "flat_panel: 3 on v2,
 *  48 on v1" (DRAWING_DIALOGUE §5). */
async function drawingsPerVersion(tdb: any, name: string): Promise<Record<string, number>> {
  const { data: versions } = await tdb("drawing_spec_versions").select("id, version").eq("name", name);
  const versionNumbers: Record<string, number> = {};
  for (const v of (versions || []) as any[]) versionNumbers[v.id] = Number(v.version);
  if (!Object.keys(versionNumbers).length) return {};
  const { data: drawingRows } = await tdb("drawings").select("id, current_revision_id, spec_patch_id").eq("render_spec", name);
  const drawings = (drawingRows || []) as any[];
  if (!drawings.length) return {};
  const revIds = drawings.map((d) => d.current_revision_id).filter(Boolean);
  const patchIds = drawings.map((d) => d.spec_patch_id).filter(Boolean);
  const [{ data: revs }, { data: acc }] = await Promise.all([
    revIds.length ? tdb("drawing_revisions").select("id, status, spec_version_id").in("id", revIds) : { data: [] },
    patchIds.length ? tdb("drawing_spec_patches").select("id, spec_version_id").in("id", patchIds) : { data: [] },
  ]);
  const revisions: Record<string, any> = {};
  for (const r of (revs || []) as any[]) revisions[r.id] = { status: r.status, spec_version_id: r.spec_version_id };
  const accepted: Record<string, any> = {};
  for (const p of (acc || []) as any[]) accepted[p.id] = { spec_version_id: p.spec_version_id };
  return countOnVersions({ drawings, revisions, accepted, versionNumbers });
}

/** The render job behind a drawing's current issue (render_job_id on the
 *  revision, else the newest done issue-mode job for that letter), or null. */
async function currentIssueRenderJob(tdb: any, drawing: any): Promise<any | null> {
  if (!drawing?.current_revision_id) return null;
  const { data: rev } = await tdb("drawing_revisions").select("id, revision, render_job_id").eq("id", drawing.current_revision_id).maybeSingle();
  if (!rev) return null;
  if (rev.render_job_id) {
    const { data: job } = await tdb("drawing_render_jobs").select("*").eq("id", rev.render_job_id).maybeSingle();
    if (job) return job;
  }
  const { data: jobs } = await tdb("drawing_render_jobs").select("*").eq("drawing_id", drawing.id).eq("status", "done")
    .eq("mode", "issue").eq("issue", rev.revision).order("finished_at", { ascending: false }).limit(1);
  return (jobs || [])[0] || null;
}

/** Overlaps at Release (DRAWING_CONTROLS §5 step 7): the revision's pins and the render its render_job_id
 *  names (never currentIssueRenderJob's fallback by letter), judged by layoutGate. A read that throws is
 *  "cannot be read", never a pass. → layoutGate's answer. */
async function releaseLayoutGate(tdb: any, revisionId: string, letter: string | null): Promise<any> {
  try {
    const { data: pin } = await tdb("drawing_revisions")
      .select("id, revision, render_job_id, dimension_list_sha256, geometry_sha256, spec_version_id").eq("id", revisionId).maybeSingle();
    if (!pin) return { error: OVERLAP_WORDS.unreadable(letter || "?"), state: "unreadable" };
    const { data: renderJob } = pin.render_job_id
      ? await tdb("drawing_render_jobs").select("id, status, result").eq("id", pin.render_job_id).maybeSingle()
      : { data: null };
    return layoutGate({ rev: { ...pin, revision: pin.revision ?? letter }, renderJob });
  } catch {
    return { error: OVERLAP_WORDS.unreadable(letter || "?"), state: "unreadable" };
  }
}

// ---------------------------------------------------------------------------
// Release facts on paper (DRAWING_CONTROLS §5 step 3; pure rules in
// _shared/release-stamp-core.mjs). An issue or iterate poll carries `stamp`:
// the facts the worker stamps beside the title block, frozen at render. The
// release job stamps from the same frozen object plus Approved.
// ---------------------------------------------------------------------------

/** The twin drawing of a handed drawing, { id, drawing_number } or null. */
async function loadTwin(tdb: any, drawing: any): Promise<any | null> {
  if (!drawing?.twin_drawing_id) return null;
  const { data } = await tdb("drawings").select("id, drawing_number").eq("id", drawing.twin_drawing_id).maybeSingle();
  return data || null;
}

/** The issue's "why" for a job (contract §3.1): the confirmed REQUEST lines on
 *  the patch chain since the previous issue, else the template change's request
 *  when the job moved to another version. Never throws: a failed read is no why. */
async function jobWhy(tdb: any, job: any): Promise<{ why: string | null; why_more: number }> {
  try {
    const { data: revs } = await tdb("drawing_revisions").select("id, revision, spec_patch_id, spec_version_id").eq("drawing_id", job.drawing_id);
    const letter = String(job.issue ?? "");
    const earlier = ((revs || []) as any[]).filter((r) => r.id !== job.replaces_revision_id && r.revision !== letter
      && compareRevision(r.revision, letter) < 0).sort((a, b) => compareRevision(b.revision, a.revision));
    const prevPatch = earlier.find((r) => r.spec_patch_id)?.spec_patch_id ?? null;
    const prevVersion = earlier[0]?.spec_version_id ?? null;
    const chain = job.spec_patch_id ? whyChain(await loadSpecPatches(tdb, job.drawing_id), job.spec_patch_id, prevPatch) : [];
    let request: string | null = null;
    if (job.spec_version_id && job.spec_version_id !== prevVersion) {
      const { data: v } = await tdb("drawing_spec_versions").select("id, change_id").eq("id", job.spec_version_id).maybeSingle();
      if (v?.change_id) {
        const { data: ch } = await tdb("drawing_template_changes").select("id, request").eq("id", v.change_id).maybeSingle();
        request = typeof ch?.request === "string" ? ch.request : null;
      }
    }
    return issueWhy(chain, request);
  } catch {
    return { why: null, why_more: 0 };
  }
}

/** The article, hand and twin a stamp would print now (previewRelease compares them with the frozen ones). */
function stampFactsNow(component: any, drawing: any, twin: any) {
  const f = stampFacts({ component, drawing, twin, why: null, issue: null });
  return { article: f.article, hand: f.hand, twin: f.twin };
}

/** The poll's `stamp` object for an issue or iterate job (contract §3.2). */
async function jobStampFacts(tdb: any, job: any, component: any): Promise<any> {
  const { data: drawing } = await tdb("drawings").select("id, hand, twin_drawing_id").eq("id", job.drawing_id).maybeSingle();
  const [twin, why] = await Promise.all([loadTwin(tdb, drawing), jobWhy(tdb, job)]);
  return stampFacts({ component, drawing, twin, why, issue: job.issue });
}

// ---------------------------------------------------------------------------
// The Ask thread (docs/ASK_THREAD.md §3.2, §3.3, §5.3): Apply, Promote and
// Discard on a turn of a thread, and the reads the page paints a thread from.
// The rules are in _shared/ask-thread-core.mjs, the same ones portal-ai's Send
// reads; this section only loads and writes rows. A turn that is unknown, or
// whose thread is `legacy` (a turn of the page of v479, or from before 0074),
// is not a thread: its caller takes today's path unchanged.
// ---------------------------------------------------------------------------

type AskThread = { key: string; turn: any; first: any; turns: any[] };

/** Every turn of a thread, thread_seq ascending. */
async function loadAskTurns(tdb: any, first: any): Promise<any[]> {
  const { data } = await tdb("drawing_spec_turns").select(TURN_FIELDS)
    .eq("thread_id", first.id).eq("thread_key", first.thread_key).order("thread_seq", { ascending: true });
  return (data || []) as any[];
}

/** The thread of a turn, read only; null when the turn is unknown or its thread is legacy.
 *  `key` narrows the read to one drawing's threads when the caller knows the drawing. */
async function loadAskThread(tdb: any, turnId: string, key: string | null): Promise<AskThread | null> {
  let q = tdb("drawing_spec_turns").select(TURN_FIELDS).eq("id", turnId);
  if (key) q = q.eq("thread_key", key);
  const { data: turn } = await q.maybeSingle();
  if (!turn || !turn.thread_id || !turn.thread_key) return null;
  let first = turn;
  if (turn.thread_id !== turn.id) {
    const { data: f } = await tdb("drawing_spec_turns").select(TURN_FIELDS)
      .eq("id", turn.thread_id).eq("thread_key", turn.thread_key).eq("thread_seq", 1).maybeSingle();
    if (!f) return null;
    first = f;
  }
  if (first.thread_closed_reason === "legacy") return null;
  const turns = await loadAskTurns(tdb, first);
  return { key: first.thread_key, turn: turns.find((t) => t.id === turn.id) ?? turn, first, turns };
}

/** Record "no answer" on the thread's pending turns past the 180 s rule (§3.6). */
async function markAskDead(tdb: any, th: AskThread, nowMs: number): Promise<void> {
  const dead = deadTurnIds(th.turns, nowMs);
  if (!dead.length) return;
  await tdb("drawing_spec_turns").update({ error: ASK_ERRORS.dead }).in("id", dead).is("answered_at", null).is("error", null);
  th.turns = th.turns.map((t) => (dead.includes(t.id) ? { ...t, error: ASK_ERRORS.dead } : t));
  th.turn = th.turns.find((t) => t.id === th.turn.id) ?? th.turn;
}

/** The sent operations that are not in the answer, in the shape of every other `rejected`: { index, op, reason }. */
function notInAnswer(ops: any[], bad: number[]) {
  return bad.map((i) => ({ index: i, op: ops[i] ?? null, reason: ASK_SENTENCES.not_in_answer }));
}

/** The checks every act on a thread makes first, in order: closed, pending, stale. A Response, or null.
 *  turnId (Apply, Promote) and afterTurnId (when given) must each be the newest answered turn. */
async function askThreadRefusal(tdb: any, th: AskThread, drawingId: string, nowMs: number, turnId: string | null, afterTurnId: string | null): Promise<Response | null> {
  if (th.first.thread_closed_at) {
    return json({ error: ASK_SENTENCES.closed, thread_closed: th.first.thread_closed_reason ?? null, moved: th.first.thread_moved ?? null }, 409);
  }
  const view = async () => threadView({ first: th.first, turns: th.turns, patches: await loadSpecPatches(tdb, drawingId), nowMs });
  if (pendingTurn(th.turns, nowMs)) return json({ error: ASK_SENTENCES.pending, thread: await view() }, 409);
  const newestId = newestAnswered(th.turns, nowMs)?.id ?? null;
  if ((turnId != null && turnId !== newestId) || (afterTurnId != null && afterTurnId !== newestId)) {
    return json({ error: ASK_SENTENCES.stale, thread: await view() }, 409);
  }
  return null;
}

/** The thread's turn ids (the first turn always among them). */
function askTurnIds(first: any, turns: any[]): string[] {
  const ids = (turns || []).map((t: any) => String(t.id));
  if (first?.id && !ids.includes(String(first.id))) ids.push(String(first.id));
  return ids;
}

/** The six facts now (§3.3), as portal-ai's Send reads them. */
function askFactsNow(drawing: any, live: { head: any; tail: any; on: any; revision: any }) {
  return baseFacts({
    currentRevisionId: drawing.current_revision_id, revision: live.revision, head: live.head, tail: live.tail,
    versionId: headVersionId({ head: live.head, on: live.on?.id ?? null }),
  });
}

/** What of the state is the thread's own (§3.3, the own-step table). */
function askOwn(turnIds: string[], live: { head: any; tail: any }, patches: any[]) {
  return {
    turnIds, headTurnId: live.head?.turn_id ?? null, tailTurnId: live.tail?.turn_id ?? null,
    kept: (patches || []).some((p: any) => p.status === "accepted" && p.turn_id != null && turnIds.includes(String(p.turn_id))),
  };
}

/** Close an open thread; a thread already closed is not touched. */
async function closeAskThread(tdb: any, th: { first: any; key: string }, reason: string, words: string | null, extra: Record<string, unknown> = {}): Promise<void> {
  await tdb("drawing_spec_turns").update({ thread_closed_at: new Date().toISOString(), thread_closed_reason: reason, thread_moved: words, ...extra })
    .eq("id", th.first.id).eq("thread_key", th.key).is("thread_closed_at", null);
}

/** The state moved under the thread: it is closed with the reason and the words, and the act is refused (409). Else null. */
async function askMovedRefusal(tdb: any, th: AskThread, drawing: any, live: any, patches: any[]): Promise<Response | null> {
  const cmp: any = compareBase(th.first.thread_base, askFactsNow(drawing, live), askOwn(askTurnIds(th.first, th.turns), live, patches));
  if (!cmp.moved) return null;
  await closeAskThread(tdb, th, cmp.reason, cmp.words);
  return json({ error: ASK_SENTENCES.moved, thread_closed: cmp.reason, moved: cmp.words }, 409);
}

/** Whether the thread's step has a render requested or running (stale jobs are timed out first, as Discard does). */
async function askStepRendering(tdb: any, session: any, step: any): Promise<boolean> {
  if (!step?.job_id) return false;
  const busy = async () => {
    const { data: job } = await tdb("drawing_render_jobs").select("id, status").eq("id", step.job_id).maybeSingle();
    return !!job && (job.status === "requested" || job.status === "running");
  };
  if (!(await busy())) return false;
  await expireDrawingRenderJobs(tdb, session);
  return await busy();
}

/** The thread's step replaced (§3.2 step 8): its row discarded, guarded by status, and its candidate's files removed.
 *  discardDrawingIteration's flip and removal, without its holder check: a kept step has closed the thread. → an error, or null. */
async function discardThreadStep(tdb: any, step: any): Promise<string | null> {
  const { data: moved, error } = await tdb("drawing_spec_patches").update({ status: "discarded" }).eq("id", step.id).in("status", ["proposed", "candidate", "failed"]).select("id");
  if (error) return error.message;
  if (!moved?.length) return ASK_SENTENCES.step_moved;
  if (step.job_id) {
    const { data: job } = await tdb("drawing_render_jobs").select("*").eq("id", step.job_id).maybeSingle();
    if (job && job.mode === "iterate" && job.drawing_id) await removeRenderArtifacts(job);
  }
  return null;
}

/** The patch the thread's step is noted as, else its highest-seq step of any status; null when it made none. */
function askStepSeq(first: any, turns: any[], patches: any[]): number | null {
  const named = first?.thread_step_id ? (patches || []).find((p: any) => p.id === first.thread_step_id) : null;
  if (named) return Number(named.seq);
  const ids = new Set(askTurnIds(first, turns));
  const mine = (patches || []).filter((p: any) => p.turn_id != null && ids.has(String(p.turn_id)));
  return mine.length ? Math.max(...mine.map((p: any) => Number(p.seq))) : null;
}

/** The drawing's open thread as a read finds it (nothing written, §3.3 and §3.6): its view, or, when the
 *  state has moved under it, no view and the closure the next act will write. */
async function readOpenAskThread(tdb: any, drawing: any, patches: any[], live: { head: any; tail: any; on: any; revision: any }, nowMs: number) {
  const key = threadKey(drawing.id);
  const { data: first } = await tdb("drawing_spec_turns").select(TURN_FIELDS)
    .eq("thread_key", key).eq("thread_seq", 1).is("thread_closed_at", null).maybeSingle();
  if (!first || first.thread_closed_reason === "legacy") return null;
  const turns = await loadAskTurns(tdb, first);
  const cmp: any = compareBase(first.thread_base, askFactsNow(drawing, live), askOwn(askTurnIds(first, turns), live, patches));
  return { first, turns, moved: cmp.moved ? cmp : null, view: cmp.moved ? null : threadView({ first, turns, patches, nowMs }) };
}

/** The closed threads of a drawing that are not legacy, newest first. */
async function closedAskThreads(tdb: any, drawingId: string, limit: number): Promise<any[]> {
  const { data } = await tdb("drawing_spec_turns").select(TURN_FIELDS)
    .eq("thread_key", threadKey(drawingId)).eq("thread_seq", 1).not("thread_closed_at", "is", null).neq("thread_closed_reason", "legacy")
    .order("created_at", { ascending: false }).limit(limit);
  return (data || []) as any[];
}

/** One thread as the Threads list and thread_last show it; closed/moved override the stored ones. */
function askThreadSummary(first: any, turns: any[], patches: any[], nowMs: number, closed?: string, moved?: string | null) {
  const view = threadView({ first, turns, patches, nowMs, closed, moved });
  return {
    ...view, closed_at: closed !== undefined ? null : first.thread_closed_at ?? null,
    first_words: String(first.prompt ?? "").replace(/\s+/g, " ").trim().slice(0, 80),
    step_seq: askStepSeq(first, turns, patches),
  };
}

// ---------------------------------------------------------------------------
// Drawing from CAD — render jobs (docs/DRAWING_RENDER.md). The step rules live
// in _shared/render-job-core.mjs; this section only loads rows and writes jobs.
// The helpers mirror the test agent's (expireCadTestRuns, withCadTestContext)
// rather than generalising them: the two logs have different owners and the
// render job carries a drawing the test run does not.
// ---------------------------------------------------------------------------

const RENDER_JOB_LIST_FIELDS =
  "id, component_id, cad_model_revision_id, cad_file_id, drawing_id, created_drawing, spec, issue, status, "
  + "mode, spec_version_id, spec_patch_id, replaces_revision_id, template_item_id, "
  + "requested_by, requested_at, claimed_at, claimed_by, finished_at, steps, result, error, created_at";

/** A patch row this job was rendering, closed with the job: `candidate` when
 *  the render verified, `failed` otherwise. Only a row still `proposed` moves
 *  (an accepted or discarded row is history). */
async function closeJobPatch(tdb: any, job: any, status: "candidate" | "failed" | "accepted"): Promise<void> {
  if (!job?.spec_patch_id) return;
  await tdb("drawing_spec_patches").update({ status }).eq("id", job.spec_patch_id).in("status", ["proposed", "candidate"]);
}

/** A drawing this job created that still has no issue is deleted again, so
 *  no half-made drawing is left (DRAWING_RENDER.md §3). drawing_id on the job
 *  goes to NULL through the FK, so the failed job stays readable. Returns the
 *  deleted drawing's number, or null when nothing was deleted. */
async function removeEmptyRenderDrawing(tdb: any, session: any, job: any): Promise<string | null> {
  if (!job || !job.created_drawing || !job.drawing_id) return null;
  const { data: issues } = await tdb("drawing_revisions").select("id").eq("drawing_id", job.drawing_id).limit(1);
  if ((issues || []).length) return null;
  const { data: drw } = await tdb("drawings").select("id, drawing_number, title").eq("id", job.drawing_id).maybeSingle();
  if (!drw) return null;
  const { error } = await tdb("drawings").delete().eq("id", drw.id);
  if (error) return null;
  await writeBomHistory(tdb, session, job.component_id, "updated",
    `Drawing ${drw.drawing_number} ${drw.title} removed: render from CAD ended with no issue`);
  return drw.drawing_number;
}

/** Apply the lazy timeouts to every open render job of the org before anyone
 *  reads them. Cheap: one indexed select; writes only when a job expired. A
 *  job that expires cleans up the drawing it created, as a failure does. */
async function expireDrawingRenderJobs(tdb: any, session: any): Promise<any[]> {
  const { data: open } = await tdb("drawing_render_jobs")
    .select("id, status, requested_at, claimed_at, steps, drawing_id, created_drawing, component_id, mode, spec_patch_id, template_item_id")
    .in("status", ["requested", "running"]).order("requested_at", { ascending: true });
  const now = Date.now();
  const still: any[] = [];
  for (const job of (open || []) as any[]) {
    const patch = renderTimeoutPatch(job, now);
    if (!patch) { still.push(job); continue; }
    const { data: upd } = await tdb("drawing_render_jobs").update(patch).eq("id", job.id).eq("status", job.status).select("id");
    if (upd?.length) {
      await removeEmptyRenderDrawing(tdb, session, job);
      // The patch the job was rendering did not become a candidate.
      await closeJobPatch(tdb, job, "failed");
      // A reference render that timed out fails its item with the same words;
      // so does a sandbox's own render and a preview row (mode "preview"):
      // every job of a template item, whatever its mode.
      if (job.template_item_id) {
        await tdb("drawing_template_items").update({ status: "failed", error: patch.error, finished_at: patch.finished_at })
          .eq("id", job.template_item_id).in("status", ["queued", "running"]);
      }
    }
  }
  // The jobs still open, oldest first — the poll and the one-per-drawing check
  // read this list instead of selecting again (one query on the idle path).
  return still;
}

/** The job as the panel and the worker read it: drawing number, part and CAD
 *  letter attached, steps normalised to the six. */
async function withRenderJobContext(tdb: any, jobs: any[]): Promise<any[]> {
  const rows = (jobs || []).filter(Boolean);
  if (!rows.length) return [];
  const compIds = [...new Set(rows.map((r) => r.component_id).filter(Boolean))];
  const drawingIds = [...new Set(rows.map((r) => r.drawing_id).filter(Boolean))];
  const revIds = [...new Set(rows.map((r) => r.cad_model_revision_id).filter(Boolean))];
  const [{ data: comps }, { data: drws }, { data: revs }] = await Promise.all([
    compIds.length ? tdb("bom_components").select("id, part_number, name").in("id", compIds) : { data: [] },
    drawingIds.length ? tdb("drawings").select("id, drawing_number, title").in("id", drawingIds) : { data: [] },
    revIds.length ? tdb("cad_model_revisions").select("id, revision").in("id", revIds) : { data: [] },
  ]);
  const compMap: Record<string, any> = {};
  for (const c of (comps || []) as any[]) compMap[c.id] = c;
  const drwMap: Record<string, any> = {};
  for (const d of (drws || []) as any[]) drwMap[d.id] = d;
  const revMap: Record<string, any> = {};
  for (const r of (revs || []) as any[]) revMap[r.id] = r;
  return rows.map((r) => {
    const c = compMap[r.component_id] || {};
    const d = drwMap[r.drawing_id] || {};
    const v = revMap[r.cad_model_revision_id] || {};
    return {
      ...r,
      steps: normaliseRenderSteps(r.steps),
      drawing_number: d.drawing_number ?? null,
      drawing_title: d.title ?? null,
      part_number: c.part_number ?? null,
      component_name: c.name ?? null,
      cad_revision: v.revision ?? null,
    };
  });
}

// ---------------------------------------------------------------------------
// Drawing Templates phase 1 (docs/DRAWING_TEMPLATES.md §4, §5.2, §10): part
// types, the reference render and the Base in words. The pure rules (pump
// order, sandbox title block, a body in words) live in _shared/; this section
// only loads rows and writes them.
// ---------------------------------------------------------------------------

/** Who did it, as the page shows it (DRAWING_TEMPLATES §11): the user's email;
 *  "shared login" for the shared Rushroom password (a session with no uid);
 *  "support · <operator email>" for a support session inside a tenant. */
function actorLabel(session: any): string {
  if (session?.imp === true) return `support · ${session.actor ?? "operator"}`;
  if (!session?.uid) return "shared login";
  return String(session.email || session.uid);
}

const PART_TYPE_FIELDS =
  "id, key, name, sheet_family, sort_order, reference_component_id, reference_cad_model_revision_id, "
  + "reference_cad_file_id, reference_sha256, reference_set_at, reference_set_by, retired_at, retired_by, created_at";
const TEMPLATE_ITEM_FIELDS =
  "id, purpose, part_type_id, spec_version_id, component_id, cad_model_revision_id, cad_file_id, cad_sha256, "
  + "status, job_id, summary, error, requested_by_label, created_at, taken_at, finished_at";
/** The component types a panel template applies to: only these are "untyped". */
const PANEL_COMPONENT_TYPES = ["part", "raw_material"];

/** id → email for the given user ids (users is an account table, not tenant-scoped). */
async function userEmails(ids: (string | null | undefined)[]): Promise<Record<string, string>> {
  const want = [...new Set(ids.filter(Boolean))] as string[];
  const out: Record<string, string> = {};
  if (!want.length) return out;
  const { data } = await db.from("users").select("id, email").in("id", want);
  for (const u of (data || []) as any[]) if (u.email) out[u.id] = u.email;
  return out;
}

/** A spec version's "By": the author's email, the portal registrar, or null for a Mac body. */
function versionByLabel(v: any, emails: Record<string, string>): string | null {
  if (!v || v.origin !== "portal") return null;
  if (v.author_user_id && emails[v.author_user_id]) return emails[v.author_user_id];
  const reg = v.registered_by ? String(v.registered_by) : "";
  return reg && reg !== "portal" ? reg : "shared login";
}

/** Every part type of the org in the PartType shape (DRAWING_TEMPLATES phase 1
 *  contract §3.1), with the counts, the reference and the newest reference
 *  item, plus the facts the pages reuse (the parts, their drawings). */
async function loadPartTypeView(tdb: any, opts: { includeRetired?: boolean; ids?: string[] } = {}): Promise<{
  part_types: any[]; untyped_count: number; comps: any[]; drawingsOfComp: Map<string, Set<string>>;
}> {
  let tq = tdb("part_types").select(PART_TYPE_FIELDS);
  if (opts.ids) tq = tq.in("id", opts.ids.length ? opts.ids : ["00000000-0000-0000-0000-000000000000"]);
  if (!opts.includeRetired) tq = tq.is("retired_at", null);
  const [{ data: typeRows }, { data: compRows }, { data: drawingRows }, { data: linkRows }] = await Promise.all([
    tq,
    tdb("bom_components").select("id, part_number, name, type, part_type_id"),
    tdb("drawings").select("id, owner_component_id"),
    tdb("drawing_components").select("drawing_id, component_id").eq("role", "depicts"),
  ]);
  const types = (typeRows || []) as any[];
  const comps = (compRows || []) as any[];
  const compById = new Map(comps.map((c) => [c.id, c]));
  const drawingsOfComp = new Map<string, Set<string>>();
  const addDrawing = (cid: string | null, did: string) => {
    if (!cid) return;
    if (!drawingsOfComp.has(cid)) drawingsOfComp.set(cid, new Set());
    drawingsOfComp.get(cid)!.add(did);
  };
  for (const d of (drawingRows || []) as any[]) addDrawing(d.owner_component_id, d.id);
  for (const l of (linkRows || []) as any[]) addDrawing(l.component_id, l.drawing_id);
  const typeIds = types.map((t) => t.id);
  const refRevIds = types.map((t) => t.reference_cad_model_revision_id).filter(Boolean);
  const [{ data: itemRows }, { data: revRows }] = await Promise.all([
    typeIds.length
      ? tdb("drawing_template_items").select(TEMPLATE_ITEM_FIELDS).eq("purpose", "reference").in("part_type_id", typeIds)
          .order("created_at", { ascending: false }).limit(500)
      : { data: [] },
    refRevIds.length ? tdb("cad_model_revisions").select("id, revision").in("id", refRevIds) : { data: [] },
  ]);
  const lastItem = new Map<string, any>();
  for (const it of (itemRows || []) as any[]) if (!lastItem.has(it.part_type_id)) lastItem.set(it.part_type_id, it);
  const revById = new Map(((revRows || []) as any[]).map((r) => [r.id, r]));
  const emails = await userEmails(types.map((t) => t.reference_set_by));
  const part_types = types.map((t) => {
    const parts = comps.filter((c) => c.part_type_id === t.id);
    const drawings = new Set<string>();
    for (const p of parts) for (const d of drawingsOfComp.get(p.id) || []) drawings.add(d);
    const refComp = t.reference_component_id ? compById.get(t.reference_component_id) : null;
    const item = lastItem.get(t.id) || null;
    return {
      id: t.id, key: t.key, name: t.name, sheet_family: t.sheet_family, sort_order: t.sort_order,
      retired_at: t.retired_at ?? null, parts: parts.length, drawings: drawings.size,
      reference: t.reference_component_id ? {
        component_id: t.reference_component_id,
        part_number: refComp?.part_number ?? null, name: refComp?.name ?? null,
        cad_model_revision_id: t.reference_cad_model_revision_id,
        revision: revById.get(t.reference_cad_model_revision_id)?.revision ?? null,
        cad_file_id: t.reference_cad_file_id, sha256: t.reference_sha256,
        set_at: t.reference_set_at ?? null,
        set_by_label: (t.reference_set_by && emails[t.reference_set_by]) || item?.requested_by_label || null,
      } : null,
      version: null,
      last_item: item,
    };
  }).sort((a, b) => (a.sort_order - b.sort_order) || String(a.name).localeCompare(String(b.name)));
  const untyped_count = comps.filter((c) => !c.part_type_id && PANEL_COMPONENT_TYPES.includes(c.type)).length;
  return { part_types, untyped_count, comps, drawingsOfComp };
}

/** The Base: the catalogue row with level 'base' and its current version, in
 *  the BaseRow shape; null when the org has none. */
async function loadBaseRow(tdb: any): Promise<{ row: any; spec: any; version: any } | null> {
  const { data: spec } = await tdb("drawing_render_specs").select("name, title, current_version_id, level").eq("level", "base").maybeSingle();
  if (!spec) return null;
  const version = await loadSpecVersion(tdb, spec.current_version_id);
  const [{ count }, emails] = await Promise.all([
    tdb("drawings").select("id", { count: "exact", head: true }).eq("render_spec", spec.name),
    userEmails([version?.author_user_id]),
  ]);
  return {
    spec, version,
    row: {
      name: spec.name, title: spec.title ?? null,
      version_id: version?.id ?? null, version: version?.version ?? null, origin: version?.origin ?? null,
      saved_at: version?.created_at ?? null, saved_by_label: versionByLabel(version, emails),
      drawings: count ?? 0,
    },
  };
}

/** drawing_revisions.id → the Template column's cell for every drawing's
 *  current issue (phase 8, §7): { label, state, tone }, the label being the
 *  On cell's words ("Side panel v1", "v1 · v2 available", "Type changed",
 *  "No part type", "side_panel_left v4"), read from On (a draft's accepted
 *  patch's version), not the issue's pin alone. One batch of reads for the
 *  whole register (loadTemplateStates), none per row. */
async function templateLabelsByRevision(tdb: any): Promise<Map<string, { label: string | null; state: string | null; tone: string | null }>> {
  const drawings = await allRows(() => tdb("drawings").select(TEMPLATE_STATE_DRAWING_COLS).not("current_revision_id", "is", null));
  const states = await loadTemplateStates(tdb, drawings);
  const out = new Map<string, { label: string | null; state: string | null; tone: string | null }>();
  for (const d of drawings) {
    const st = states.get(d.id);
    if (!st || !d.current_revision_id || !st.state?.on) continue;
    out.set(d.current_revision_id, { label: st.state.on_words ?? null, state: st.state.state ?? null, tone: st.state.tone ?? null });
  }
  return out;
}

/** A free key for a new part type: the name in lower snake case, letters
 *  first, at most 60 characters, suffixed _2, _3 … when taken. */
function partTypeKey(name: string, taken: Set<string>): string {
  let base = name.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (!/^[a-z]/.test(base)) base = base ? `type_${base}` : "type";
  base = base.slice(0, 56).replace(/_+$/, "") || "type";
  let key = base, n = 2;
  while (taken.has(key)) key = `${base}_${n++}`;
  return key;
}

// ---------------------------------------------------------------------------
// Drawing Templates phase 2 (docs/DRAWING_TEMPLATES.md §3, §4.4, §5.2): the
// sandbox of a type's rules, the feature cache and the catch. The rule
// vocabulary and its operations live in _shared/template-rules-core.mjs; the
// finish checks and the catch input in _shared/render-job-core.mjs.
// ---------------------------------------------------------------------------
const TEMPLATE_CHANGE_FIELDS =
  "id, part_type_id, name, started_from_version_id, base_version_id, start_body, operations, body, body_sha256, request, origin, "
  + "from_drawing_id, state, rev, try_component_ids, created_by, created_by_label, created_at, updated_at, "
  + "level, restore_version_id, put_forward_at, saved_version_id, preview_sample, seed_label";
/** One template item as the page reads it, with the sandbox it belongs to and what was asked (no part list). */
const TEMPLATE_RENDER_FIELDS = `${TEMPLATE_ITEM_FIELDS}, change_id, request`;
const TEMPLATE_CATCH_FIELDS = `${TEMPLATE_ITEM_FIELDS}, change_id, request, parts`;
const TEMPLATE_MARK_FIELDS = "id, change_id, rule_id, component_id, cad_sha256, hole_id, description, paper, created_by, created_at";
const SANDBOX_MAX_TRY_PARTS = 20;
const SANDBOX_MAX_OPS = 200;
const SANDBOX_MAX_MARKS = 50;

/** A sandbox as every sandbox action answers it: the CHANGE list in words.
 *  A Base sandbox (level base, phase 6) holds the WHOLE Base body: it is
 *  answered as stored, never normalised to rules and edges. `decide_refusal`
 *  and `target` are filled by sandboxAnswer (they need the register). */
function sandboxView(row: any): any {
  const operations = Array.isArray(row.operations) ? row.operations : [];
  const isBase = row.level === "base";
  return {
    id: row.id, part_type_id: row.part_type_id ?? null, level: isBase ? "base" : "type", name: row.name, state: row.state, rev: row.rev,
    by_label: row.created_by_label ?? null, created_at: row.created_at, updated_at: row.updated_at,
    operations,
    body: isBase ? (row.body && typeof row.body === "object" ? row.body : {}) : normaliseRuleBody(row.body),
    body_sha256: row.body_sha256 ?? null,
    changes: isBase ? describeBaseOps(row.start_body, operations) : describeRuleOps(row.start_body, operations),
    try_component_ids: Array.isArray(row.try_component_ids) ? row.try_component_ids : [],
    // The Base version it was made on (0072) and the version of its own rule set it started from.
    base_version_id: row.base_version_id ?? null, started_from_version_id: row.started_from_version_id ?? null,
    put_forward_at: row.put_forward_at ?? null, origin: row.origin ?? "page", restore_version_id: row.restore_version_id ?? null,
    request: row.request ?? null,
    decide_refusal: null, target: null,
  };
}

/** The 409 every sandbox write answers when the page's rev is not the row's. */
function sandboxConflict(row: any) {
  return json({ error: "The sandbox changed meanwhile; reload it", rev: row?.rev ?? null }, 409);
}

/** Write a sandbox guarded by its rev and state: one UPDATE, rev + 1. Returns
 *  the new row, or null when another write got there first. A sandbox is
 *  written while it is in play AND while it is put forward (phase 6: a change
 *  made then mutes the preview's rows); `states` narrows that for the writes
 *  that are only right from one state. A write that moves the working copy
 *  cancels the queued preview rows asked on the old one. */
async function writeSandbox(tdb: any, row: any, patch: Record<string, unknown>, states: string[] = SANDBOX_OPEN): Promise<any | null> {
  const { data } = await tdb("drawing_template_changes")
    .update({ ...patch, rev: row.rev + 1, updated_at: new Date().toISOString() })
    .eq("id", row.id).eq("rev", row.rev).in("state", states).select(TEMPLATE_CHANGE_FIELDS);
  const next = (data || [])[0] ?? null;
  if (next && patch.body_sha256 !== undefined && (next.body_sha256 ?? null) !== (row.body_sha256 ?? null)) {
    await cancelQueuedPreviewItems(tdb, row.id);
  }
  return next;
}

/** The sandbox row by id, or null. */
async function loadSandbox(tdb: any, id: string): Promise<any | null> {
  if (!id) return null;
  const { data } = await tdb("drawing_template_changes").select(TEMPLATE_CHANGE_FIELDS).eq("id", id).maybeSingle();
  return data || null;
}

/** The parts a sandbox catches on (§4.4): the reference (its pinned STEP),
 *  every part of the type and the try parts, each with its newest RELEASED
 *  CAD revision's STEP (listPartTypeReferenceCandidates' rule). A part with
 *  none is listed with cad_sha256 null. */
async function loadSandboxParts(tdb: any, partType: any, tryIds: string[]): Promise<any[]> {
  const ref = partType?.reference ?? null;
  const { data: typed } = await tdb("bom_components").select("id, part_number, name, part_type_id").eq("part_type_id", partType.id);
  const tryList = [...new Set((tryIds || []).filter(Boolean))];
  const { data: tried } = tryList.length
    ? await tdb("bom_components").select("id, part_number, name, part_type_id").in("id", tryList)
    : { data: [] };
  const byId = new Map<string, any>();
  for (const c of [...((typed || []) as any[]), ...((tried || []) as any[])]) byId.set(c.id, c);
  if (ref && !byId.has(ref.component_id)) {
    const { data: rc } = await tdb("bom_components").select("id, part_number, name, part_type_id").eq("id", ref.component_id).maybeSingle();
    if (rc) byId.set(rc.id, rc);
  }
  const ids = [...byId.keys()];
  const { data: models } = ids.length ? await tdb("cad_models").select("id, component_id").in("component_id", ids) : { data: [] };
  const compOfModel = new Map(((models || []) as any[]).map((m) => [m.id, m.component_id]));
  const { data: revRows } = compOfModel.size
    ? await tdb("cad_model_revisions").select("id, cad_model_id, revision, status").eq("status", "released").in("cad_model_id", [...compOfModel.keys()])
    : { data: [] };
  const revs = (revRows || []) as any[];
  const { data: fileRows } = revs.length
    ? await tdb("cad_model_files").select("id, cad_model_revision_id, sha256").eq("format", "step").in("cad_model_revision_id", revs.map((r) => r.id))
    : { data: [] };
  const stepOf = new Map<string, any>();
  for (const f of (fileRows || []) as any[]) if (f.sha256 && !stepOf.has(f.cad_model_revision_id)) stepOf.set(f.cad_model_revision_id, f);
  const revsOf = new Map<string, any[]>();
  for (const r of revs) {
    const cid = compOfModel.get(r.cad_model_id);
    if (!revsOf.has(cid)) revsOf.set(cid, []);
    revsOf.get(cid)!.push(r);
  }
  const rows: any[] = [];
  for (const c of byId.values()) {
    const isRef = !!ref && ref.component_id === c.id;
    const step = isRef
      ? { cad_model_revision_id: ref.cad_model_revision_id, revision: ref.revision ?? null, cad_file_id: ref.cad_file_id, cad_sha256: String(ref.sha256 || "").toLowerCase() || null }
      : newestReleasedStep(revsOf.get(c.id) || [], stepOf, compareRevision);
    rows.push({
      component_id: c.id, part_number: c.part_number, name: c.name,
      cad_revision: step?.revision ?? null, cad_model_revision_id: step?.cad_model_revision_id ?? null,
      cad_file_id: step?.cad_file_id ?? null, cad_sha256: step?.cad_sha256 ?? null,
      has_features: false, features_error: null, is_reference: isRef, of_type: c.part_type_id === partType.id,
      is_try: tryList.includes(c.id),
    });
  }
  const fileIds = [...new Set(rows.map((r) => r.cad_file_id).filter(Boolean))];
  if (fileIds.length) {
    const [{ data: cached }, { data: asked }] = await Promise.all([
      tdb("cad_feature_cache").select("cad_file_id, sha256").in("cad_file_id", fileIds).eq("features_format", FEATURES_FORMAT),
      tdb("drawing_template_items").select("cad_file_id, cad_sha256, status, error, created_at").eq("purpose", "features")
        .in("cad_file_id", fileIds).order("created_at", { ascending: false }).limit(500),
    ]);
    const have = new Set(((cached || []) as any[]).map((r) => featureKey(r.cad_file_id, r.sha256)));
    // A part without features whose newest read failed says why (featureErrors).
    const failed = featureErrors((asked || []) as any[]);
    for (const r of rows) {
      const key = r.cad_file_id ? featureKey(r.cad_file_id, r.cad_sha256) : null;
      r.has_features = !!key && have.has(key);
      r.features_error = key && !r.has_features ? failed.get(key) ?? null : null;
    }
  }
  // The reference first, then the type's parts, then the try parts.
  const rank = (r: any) => (r.is_reference ? 0 : r.of_type ? 1 : 2);
  return rows.sort((a, b) => rank(a) - rank(b)
    || String(a.part_number).localeCompare(String(b.part_number), undefined, { numeric: true }));
}

/** A sandbox's marks, oldest first: what getDrawingTemplateSandbox answers and
 *  what a write that adds or drops marks answers beside its sandbox. */
async function loadSandboxMarks(tdb: any, changeId: string): Promise<any[]> {
  const { data } = await tdb("drawing_template_marks").select(TEMPLATE_MARK_FIELDS).eq("change_id", changeId).order("created_at", { ascending: true });
  return (data || []) as any[];
}

// ---------------------------------------------------------------------------
// Drawing Templates phase 7 (Drawing Controls step 9; ASK_THREAD §7): the
// sandbox's Ask thread, keyed change:<id>, and the probe catch. portal-ai's
// proposeDrawingRule asks the model; this side keeps the thread honest when
// the sandbox moves (Add closes it "added"; a hand edit, Bring up, Decide or
// Discard closes it), answers it with the sandbox, and catches a proposed
// rule appended last (request.probe_rule) without the readers of the
// sandbox's own catch ever seeing it.
// ---------------------------------------------------------------------------
/** A catch item that counts a proposed rule (D5): never the sandbox's own catch. */
const isProbeCatch = (it: any) => it?.request?.probe_rule != null;
/** The newest catch items of a sandbox, probes left out (the readers' rule, D5). The probes are left out IN the
 *  query, before the limit: every Send and every × queues one, so a window read first and filtered after fills up
 *  with probes and loses the sandbox's own catch (review fix). `->>` reads a JSON null as SQL NULL, as isProbeCatch does. */
async function newestOwnCatches(tdb: any, changeId: string, extra: (q: any) => any = (q) => q, fields = TEMPLATE_CATCH_FIELDS): Promise<any[]> {
  const { data } = await extra(tdb("drawing_template_items").select(fields).eq("change_id", changeId).eq("purpose", "catch").is("request->>probe_rule", null))
    .order("created_at", { ascending: false }).limit(1);
  return ((data || []) as any[]).filter((it) => !isProbeCatch(it));
}
/** Cancel the queued catches of one kind: a probe replaces probes, the sandbox's own catch its own (D5). */
async function cancelQueuedCatches(tdb: any, changeId: string, probes: boolean, at: string): Promise<void> {
  const { data } = await tdb("drawing_template_items").select("id, request").eq("change_id", changeId).eq("purpose", "catch").eq("status", "queued");
  const ids = ((data || []) as any[]).filter((it) => isProbeCatch(it) === probes).map((it) => it.id);
  if (ids.length) await tdb("drawing_template_items").update({ status: "cancelled", finished_at: at }).in("id", ids).eq("status", "queued");
}
/** The five facts of a sandbox thread now (ask-thread-core sandboxFacts). */
async function sandboxAskFacts(tdb: any, row: any): Promise<any> {
  const [{ data: pt }, { data: spec }, { data: base }] = await Promise.all([
    row.part_type_id ? tdb("part_types").select("id, reference_sha256").eq("id", row.part_type_id).maybeSingle() : { data: null },
    row.part_type_id ? tdb("drawing_render_specs").select("name, current_version_id").eq("part_type_id", row.part_type_id).maybeSingle() : { data: null },
    tdb("drawing_render_specs").select("name, current_version_id").eq("level", "base").maybeSingle(),
  ]);
  return sandboxFacts({ sandbox: row, typeVersionId: spec?.current_version_id, baseVersionId: base?.current_version_id, referenceSha: pt?.reference_sha256 });
}
/** The sandbox's open thread: its first turn and turns, or null. */
async function openSandboxThread(tdb: any, changeId: string): Promise<{ first: any; turns: any[]; key: string } | null> {
  const key = changeThreadKey(changeId);
  const { data: first } = await tdb("drawing_spec_turns").select(TURN_FIELDS)
    .eq("thread_key", key).eq("thread_seq", 1).is("thread_closed_at", null).maybeSingle();
  if (!first) return null;
  return { first, turns: await loadAskTurns(tdb, first), key };
}
/** Close the sandbox's open thread, if it has one (a closed one is never touched). */
async function closeSandboxThread(tdb: any, changeId: string, reason: string, words: string | null): Promise<void> {
  await tdb("drawing_spec_turns").update({ thread_closed_at: new Date().toISOString(), thread_closed_reason: reason, thread_moved: words })
    .eq("thread_key", changeThreadKey(changeId)).eq("thread_seq", 1).is("thread_closed_at", null);
}
/** The sandbox's Ask as the page paints it (read only): the open thread's view, or, when the sandbox has
 *  moved under it, no view and the words the next act will close it with. */
async function readSandboxAsk(tdb: any, row: any): Promise<{ thread: any | null; moved: string | null; closed?: any }> {
  const open = await openSandboxThread(tdb, row.id);
  if (!open) {
    // The newest closed thread's cause, so a page that still shows it closed by Bring up, Decide or an edit says
    // why (UX §18: the cause as the chip's title). The page takes it only for its own thread id (review fix).
    const { data: f } = await tdb("drawing_spec_turns").select("id, thread_closed_reason, thread_moved")
      .eq("thread_key", changeThreadKey(row.id)).eq("thread_seq", 1).not("thread_closed_at", "is", null)
      .order("thread_closed_at", { ascending: false }).limit(1).maybeSingle();
    return { thread: null, moved: null, closed: f ? { thread_id: f.id, reason: f.thread_closed_reason ?? null, moved: f.thread_moved ?? null } : null };
  }
  const cmp: any = compareSandboxBase(open.first.thread_base, await sandboxAskFacts(tdb, row));
  if (cmp.moved) return { thread: null, moved: cmp.words };
  return { thread: threadView({ first: open.first, turns: open.turns, patches: [], nowMs: Date.now() }), moved: null };
}
/** Marks as a write sends them → the rows to insert, or the 4xx Response. One check for every writer of marks. */
async function sandboxMarkRows(tdb: any, session: any, row: any, rawMarks: any[]): Promise<any[] | Response> {
  if (rawMarks.length > SANDBOX_MAX_MARKS) return json({ error: `At most ${SANDBOX_MAX_MARKS} marks at once` }, 400);
  const markRows: any[] = [];
  for (const m of rawMarks) {
    const component_id = String(m?.component_id ?? "").trim();
    const cad_sha256 = String(m?.cad_sha256 ?? "").trim().toLowerCase();
    const hole_id = String(m?.hole_id ?? "").trim();
    const rule_id = m?.rule_id == null || m.rule_id === "" ? null : String(m.rule_id);
    if (!component_id || !hole_id || hole_id.length > 40) return json({ error: "A mark names a part and a hole" }, 400);
    if (!/^[0-9a-f]{64}$/.test(cad_sha256)) return json({ error: "A mark names the STEP bytes it was made on" }, 400);
    if (rule_id !== null && !RULE_ID.test(rule_id)) return json({ error: "A mark's rule id must look like r_xxxxxx" }, 400);
    const description = m?.description == null ? null : String(m.description).slice(0, 400);
    const paper = m?.paper && typeof m.paper === "object" && !Array.isArray(m.paper) ? m.paper : null;
    markRows.push({ change_id: row.id, rule_id, component_id, cad_sha256, hole_id, description, paper, created_by: session.uid ?? null });
  }
  if (markRows.length) {
    const want = [...new Set(markRows.map((m) => m.component_id))];
    const { data: found } = await tdb("bom_components").select("id").in("id", want);
    if (((found || []) as any[]).length !== want.length) return json({ error: "A marked part was not found" }, 404);
  }
  return markRows;
}
/** Phase 7: marks kept before a rule exists (rule_id null; DT live proof 12). The sandbox row is not written: its
 *  rules, rev and catch stay, so an open Ask thread does not move. A mark of the same part, STEP and hole that is
 *  already kept without a rule is not kept twice. */
async function keepSandboxMarks(tdb: any, session: any, row: any, rawMarks: any[]): Promise<Response> {
  const checked = await sandboxMarkRows(tdb, session, row, rawMarks.map((m: any) => ({ ...(m || {}), rule_id: null })));
  if (checked instanceof Response) return checked;
  const have = await loadSandboxMarks(tdb, row.id);
  const key = (m: any) => `${m.component_id}|${m.cad_sha256}|${m.hole_id}`;
  const kept = new Set(have.filter((m) => m.rule_id == null).map(key));
  const fresh = checked.filter((m) => !kept.has(key(m)) && (kept.add(key(m)), true));
  if (have.length + fresh.length > SANDBOX_MAX_MARKS * 4) return json({ error: "This sandbox holds too many marks" }, 400);
  if (fresh.length) {
    const { error } = await tdb("drawing_template_marks").insert(fresh);
    if (error) return json({ error: `Marks not saved: ${error.message}` }, 500);
  }
  return json({ sandbox: await sandboxAnswer(tdb, row), marks: await loadSandboxMarks(tdb, row.id) });
}
/** A line of the sandbox's request: what the engineer asked, appended (D13). */
function appendRequest(request: string | null, line: string): string {
  const l = String(line || "").replace(/\s+/g, " ").trim().slice(0, 400);
  if (!l) return request ?? "";
  return request ? `${request}\n${l}` : l;
}

// ---------------------------------------------------------------------------
// Drawing Templates phase 5 (docs/DRAWING_TEMPLATES.md §4.4): the sandbox
// draws. A render is a `try` item of the sandbox; its fingerprint is the
// working copy (request.body_sha256), the Base version (spec_version_id) and
// the STEP bytes (cad_sha256). The states, the short summary and the finish
// checks live in _shared/render-job-core.mjs; Bring up's replay in
// _shared/template-rules-core.mjs; the compare words in drawing-spec-core.mjs.
// ---------------------------------------------------------------------------

/** The current version of a part type's own rule set, or null. No type has a
 *  version before phase 6 (Save), so this answers null until then. */
async function loadTypeVersion(tdb: any, partTypeId: string): Promise<any | null> {
  const { data: spec } = await tdb("drawing_render_specs").select("name, current_version_id").eq("part_type_id", partTypeId).maybeSingle();
  return spec?.current_version_id ? await loadSpecVersion(tdb, spec.current_version_id) : null;
}

/** Where a sandbox stands against what it was made on: the Base version it
 *  holds, the current Base and type versions, whether it is behind, and its
 *  operations replayed on the start Bring up would give it. */
async function sandboxStanding(tdb: any, row: any, partType: any): Promise<{
  base: any | null; baseCurrent: any | null; typeCurrent: any | null; behind: any | null;
  targetStart: any; replay: { body: any; kept: number[]; blocked: any[] };
}> {
  const isBaseLevel = row.level === "base";
  const [baseRow, typeCurrent] = await Promise.all([loadBaseRow(tdb), isBaseLevel ? null : loadTypeVersion(tdb, row.part_type_id)]);
  const baseCurrent = baseRow?.version ?? null;
  const ops = Array.isArray(row.operations) ? row.operations : [];
  if (isBaseLevel) {
    // A Base sandbox stands on one version only: the Base it was started from.
    const base = !row.base_version_id ? null
      : baseCurrent && baseCurrent.id === row.base_version_id ? baseCurrent : await loadSpecVersion(tdb, row.base_version_id);
    const isBehind = !!baseCurrent && !!row.base_version_id && baseCurrent.id !== row.base_version_id;
    const restored = row.origin === "restore";
    const targetStart = restored || !baseCurrent ? row.start_body : baseCurrent.body;
    const replay: any = restored ? { body: row.body, kept: ops.map((_: any, i: number) => i), blocked: [] } : replayBaseOps(targetStart, ops, row.start_body);
    const lab = (v: any) => (v?.version != null ? `Base v${v.version}` : "Base");
    const behind = isBehind ? {
      base: { from: { id: row.base_version_id, version: base?.version ?? null, label: lab(base) }, to: { id: baseCurrent.id, version: baseCurrent.version, label: lab(baseCurrent) } },
      type: null, blocked: replay.blocked,
    } : null;
    return { base, baseCurrent, typeCurrent: null, behind, targetStart, replay };
  }
  const base = !row.base_version_id ? null
    : baseCurrent && baseCurrent.id === row.base_version_id ? baseCurrent : await loadSpecVersion(tdb, row.base_version_id);
  const startedFrom = !row.started_from_version_id ? null
    : typeCurrent && typeCurrent.id === row.started_from_version_id ? typeCurrent : await loadSpecVersion(tdb, row.started_from_version_id);
  const raw: any = sandboxBehind({
    baseVersionId: row.base_version_id ?? null, baseVersion: base?.version ?? null, baseCurrent,
    startedFromVersionId: row.started_from_version_id ?? null, startedFromVersion: startedFrom?.version ?? null, typeCurrent,
  });
  // A Restore holds the restored content as its start: Bring up moves the two
  // versions it stands on and leaves the content as it is.
  const restored = row.origin === "restore";
  const targetStart = restored ? row.start_body : typeCurrent ? normaliseRuleBody(typeCurrent.body) : row.start_body;
  // The old start goes with it: an operation on a rule the newer version also
  // changed is listed, never replayed over that change.
  const replay: any = restored ? { body: row.body, kept: ops.map((_: any, i: number) => i), blocked: [] }
    : replayRuleOps(targetStart, ops, row.start_body);
  const typeName = partType?.name ?? "Type";
  const label = (name: string, v: any) => (v?.version != null ? `${name} v${v.version}` : name);
  const behind = raw ? {
    base: raw.base ? { from: { ...raw.base.from, label: label("Base", raw.base.from) }, to: { ...raw.base.to, label: label("Base", raw.base.to) } } : null,
    type: raw.type ? {
      from: { ...raw.type.from, label: raw.type.from.id ? label(typeName, raw.type.from) : "Base alone" },
      to: { ...raw.type.to, label: label(typeName, raw.type.to) },
    } : null,
    blocked: replay.blocked,
  } : null;
  return { base, baseCurrent, typeCurrent, behind, targetStart, replay };
}

/** The saved state a sandbox is compared with (§4.4 Compare): the type's
 *  newest DONE reference render WITH SHEETS, made from the reference's pinned
 *  STEP on the Base version the sandbox is on — the reference on the Base
 *  alone, since no type has a version before phase 6. A render on another Base
 *  version is not it: Compare would read that Base's own changes as the
 *  sandbox's. A reference item the engine refused (no sheets) is not it either
 *  (pickSavedRender). `baseVersionId` null (a sandbox from before the Base was
 *  recorded) takes the newest on any version.
 *  → { label: "Base v3", base_version_id, item_id, job_id, finished_at, verify_ok } | null. */
async function loadSavedRender(tdb: any, partType: any, baseVersionId: string | null): Promise<any | null> {
  const sha = String(partType?.reference?.sha256 ?? "").toLowerCase();
  if (!partType?.id || !sha) return null;
  let q = tdb("drawing_template_items").select(TEMPLATE_ITEM_FIELDS)
    .eq("part_type_id", partType.id).eq("purpose", "reference").eq("status", "done").eq("cad_sha256", sha);
  if (baseVersionId) q = q.eq("spec_version_id", baseVersionId);
  const { data: rows } = await q.order("created_at", { ascending: false }).limit(20);
  const it: any = pickSavedRender((rows || []) as any[]);
  if (!it) return null;
  const v = await loadSpecVersion(tdb, it.spec_version_id);
  return {
    label: v?.version != null ? `Base v${v.version}` : "Base",
    base_version_id: it.spec_version_id ?? null,
    item_id: it.id, job_id: it.job_id, finished_at: it.finished_at ?? null,
    verify_ok: it.summary?.verify_ok !== false,
  };
}

/** Whether the type's reference is being drawn on this Base version right now
 *  (a reference item queued or running for the pinned STEP). */
async function savedRenderPending(tdb: any, partType: any, baseVersionId: string | null): Promise<boolean> {
  const sha = String(partType?.reference?.sha256 ?? "").toLowerCase();
  if (!partType?.id || !sha || !baseVersionId) return false;
  const { data: rows } = await tdb("drawing_template_items").select("id")
    .eq("part_type_id", partType.id).eq("purpose", "reference").in("status", ["queued", "running"])
    .eq("cad_sha256", sha).eq("spec_version_id", baseVersionId).limit(1);
  return ((rows || []) as any[]).length > 0;
}

/** The render of each part of a sandbox, as the page reads it: per part the
 *  item pickSandboxRender chooses out of its try items, newest first. An item
 *  that never drew (cancelled, or skipped because the sandbox moved on) or
 *  that failed for another working copy does not hide a render that matches
 *  the sandbox as it is now.
 *  `parts` loadSandboxParts' rows (the STEP each part has NOW). */
async function loadSandboxRenders(tdb: any, row: any, parts: any[]): Promise<any[]> {
  const { data: rows } = await tdb("drawing_template_items").select(TEMPLATE_RENDER_FIELDS)
    .eq("change_id", row.id).eq("purpose", "try").neq("status", "cancelled")
    .order("created_at", { ascending: false }).limit(400);
  const partOf = new Map<string, any>((parts || []).map((p: any) => [p.component_id, p]));
  const byPart = new Map<string, any[]>();
  for (const it of (rows || []) as any[]) {
    if (!it.component_id) continue;
    if (!byPart.has(it.component_id)) byPart.set(it.component_id, []);
    byPart.get(it.component_id)!.push(it);
  }
  const out: any[] = [];
  for (const [componentId, list] of byPart) {
    const part = partOf.get(componentId) ?? null;
    const now = { bodySha: row.body_sha256, baseVersionId: row.base_version_id, cadSha: part?.cad_sha256 ?? null };
    const it: any = pickSandboxRender(list, now);
    if (!it) continue;
    const sum = it.summary && typeof it.summary === "object" ? it.summary : null;
    out.push({
      item_id: it.id, component_id: it.component_id, is_reference: it.request?.is_reference === true,
      status: it.status,
      state: sandboxRenderState(it, now),
      error: it.error ?? null, verdict: sum?.verdict ?? null, failure: sum?.failure ?? null,
      finished_at: it.finished_at ?? null, job_id: it.job_id ?? null,
      body_sha256: it.request?.body_sha256 ?? null, base_version: it.request?.base_version ?? null,
      cad_revision: it.request?.cad_revision ?? null,
      summary: sum,
    });
  }
  return out;
}

/** A render asked of the sandbox as it WAS is no longer wanted once its rules
 *  change: the queued try items are cancelled (as Bring up does), so the next
 *  Render is first in line and the rows read "not rendered", not "skipped".
 *  One the worker has already taken finishes and reads stale. */
async function cancelQueuedTryItems(tdb: any, before: any, after: any): Promise<void> {
  if ((before?.body_sha256 ?? null) === (after?.body_sha256 ?? null)) return;
  await tdb("drawing_template_items").update({ status: "cancelled", finished_at: new Date().toISOString() })
    .eq("change_id", before.id).eq("purpose", "try").eq("status", "queued");
}

/** The reference drawn on the Base alone is what Compare sets a sandbox
 *  beside, and it must be on the Base version the sandbox is on. It is only
 *  drawn when the reference is pinned, so after the Base moved there is none:
 *  a sandbox render of the reference asks for it as well — one reference item
 *  on the CURRENT Base, when the sandbox is on that version and no such item is
 *  done, queued or running. A sandbox that is behind asks for nothing (Bring up
 *  comes first; the type's reference render stays the current Base's).
 *  → true when an item was queued. */
async function queueReferenceOnBase(tdb: any, session: any, partType: any, row: any): Promise<boolean> {
  const ref = partType?.reference;
  const sha = String(ref?.sha256 ?? "").toLowerCase();
  if (!partType?.id || !ref?.component_id || !ref?.cad_model_revision_id || !ref?.cad_file_id || !sha || !row?.base_version_id) return false;
  const base = await loadBaseRow(tdb);
  if (!base?.spec?.current_version_id || base.spec.current_version_id !== row.base_version_id) return false;
  if (await loadSavedRender(tdb, partType, row.base_version_id)) return false;
  if (await savedRenderPending(tdb, partType, row.base_version_id)) return false;
  const { error } = await tdb("drawing_template_items").insert({
    purpose: "reference", part_type_id: partType.id, spec_version_id: row.base_version_id,
    component_id: ref.component_id, cad_model_revision_id: ref.cad_model_revision_id, cad_file_id: ref.cad_file_id, cad_sha256: sha,
    status: "queued", requested_by: session?.uid ?? null, requested_by_label: actorLabel(session),
  });
  return !error;
}

/** Queue a `features` item for every STEP whose (file, sha, format) has no
 *  cache row, no open features item and no recent failed read (§5.2;
 *  featureRetryBlocked holds the cooldown). Returns how many were queued.
 *  `parts` [{ component_id, cad_model_revision_id, cad_file_id, cad_sha256 }]. */
async function queueFeatureItems(tdb: any, session: any, parts: any[]): Promise<number> {
  const want = (parts || []).filter((p) => p && p.component_id && p.cad_model_revision_id && p.cad_file_id && p.cad_sha256);
  if (!want.length) return 0;
  const fileIds = [...new Set(want.map((p) => p.cad_file_id))];
  const now = Date.now();
  const [{ data: cached }, { data: open }, { data: failed }] = await Promise.all([
    tdb("cad_feature_cache").select("cad_file_id, sha256").in("cad_file_id", fileIds).eq("features_format", FEATURES_FORMAT),
    tdb("drawing_template_items").select("cad_file_id, cad_sha256").eq("purpose", "features")
      .in("status", ["queued", "running"]).in("cad_file_id", fileIds),
    // A read that failed a moment ago is not asked again on every catch.
    tdb("drawing_template_items").select("cad_file_id, cad_sha256, status, error, finished_at, created_at").eq("purpose", "features")
      .eq("status", "failed").in("cad_file_id", fileIds)
      .gte("created_at", new Date(now - FEATURES_FAIL_WINDOW_MS).toISOString()),
  ]);
  const have = new Set<string>();
  for (const r of (cached || []) as any[]) have.add(featureKey(r.cad_file_id, r.sha256));
  for (const r of (open || []) as any[]) have.add(featureKey(r.cad_file_id, r.cad_sha256));
  for (const k of featureRetryBlocked((failed || []) as any[], now)) have.add(k);
  const rows: any[] = [];
  for (const p of want) {
    const key = featureKey(p.cad_file_id, p.cad_sha256);
    if (have.has(key)) continue;
    have.add(key);
    rows.push({
      purpose: "features", component_id: p.component_id, cad_model_revision_id: p.cad_model_revision_id,
      cad_file_id: p.cad_file_id, cad_sha256: String(p.cad_sha256).toLowerCase(),
      status: "queued", requested_by: session?.uid ?? null, requested_by_label: actorLabel(session),
    });
  }
  if (!rows.length) return 0;
  const { error } = await tdb("drawing_template_items").insert(rows);
  return error ? 0 : rows.length;
}

/** The pump's half for `features` and `catch` items (§5.2, §5.3): no render.
 *  features: one STEP, signed, read by catch.py. catch: the sandbox's rules
 *  and edges, the Base's datums and every part's cached features. */
async function pumpRuleItem(tdb: any, item: any, agent: string, at: string, failItem: (reason: string) => Promise<void>): Promise<any | null | typeof PUMP_CLOSED> {
  const isCatch = item.purpose === "catch";
  const skipItem = async (reason: string) => {
    await tdb("drawing_template_items").update({ status: "skipped", error: reason.slice(0, 2000), finished_at: at })
      .eq("id", item.id).eq("status", "running");
    return PUMP_CLOSED;
  };
  let catch_input: any = null;
  let stepFile: any = null;
  if (isCatch) {
    const change = await loadSandbox(tdb, item.change_id);
    if (!change) { await failItem("the sandbox no longer exists"); return PUMP_CLOSED; }
    if (!SANDBOX_OPEN.includes(change.state)) return await skipItem(`the sandbox is ${change.state}`);
    if (item.request?.body_sha256 && item.request.body_sha256 !== change.body_sha256) {
      return await skipItem("the sandbox changed after the catch was asked");
    }
    const parts = Array.isArray(item.parts) ? item.parts : [];
    const fileIds = [...new Set(parts.map((p: any) => p.cad_file_id).filter(Boolean))] as string[];
    const compIds = [...new Set(parts.map((p: any) => p.component_id).filter(Boolean))] as string[];
    const [{ data: cached }, { data: comps }, base] = await Promise.all([
      fileIds.length
        ? tdb("cad_feature_cache").select("cad_file_id, sha256, features").in("cad_file_id", fileIds).eq("features_format", FEATURES_FORMAT)
        : { data: [] },
      compIds.length ? tdb("bom_components").select("id, name").in("id", compIds) : { data: [] },
      loadBaseRow(tdb),
    ]);
    const cache = new Map<string, any>();
    for (const r of (cached || []) as any[]) cache.set(`${r.cad_file_id}:${String(r.sha256).toLowerCase()}`, r.features);
    const labels = new Map<string, any>(((comps || []) as any[]).map((c) => [c.id, c.name]));
    const rb = normaliseRuleBody(change.body);
    // A probe (phase 7, D5): the proposed rule appended LAST, where add_rule puts it, so the counts are net of
    // every earlier rule and the overlaps are the ones Add would make. Checked when it was asked, on this body.
    const probe = item.request?.probe_rule ?? null;
    catch_input = buildCatchInput({
      datums: base?.version?.body?.datums ?? {}, rules: probe ? [...rb.rules, probe] : rb.rules, edges: rb.edges,
      parts, cache, labels, mark: item.request?.mark ?? null,
    });
  } else {
    const { data: f } = await tdb("cad_model_files").select("id, file_name, sha256, storage_path").eq("id", item.cad_file_id).maybeSingle();
    if (!f) { await failItem("the STEP file no longer exists"); return PUMP_CLOSED; }
    if (String(f.sha256 ?? "").toLowerCase() !== String(item.cad_sha256 ?? "").toLowerCase()) {
      return await skipItem("the STEP changed after it was queued");
    }
    stepFile = f;
  }
  const { data: job, error } = await tdb("drawing_render_jobs").insert({
    mode: item.purpose, template_item_id: item.id,
    component_id: isCatch ? null : item.component_id,
    cad_model_revision_id: isCatch ? null : item.cad_model_revision_id,
    cad_file_id: isCatch ? null : item.cad_file_id,
    spec_version_id: null, spec: null, issue: null,
    drawing_id: null, created_drawing: false,
    status: "running", claimed_at: at, claimed_by: agent,
    requested_by: item.requested_by ?? null,
    steps: setRenderStep(newRenderSteps(item.purpose), "claim", "passed", agent, at),
  }).select("*").maybeSingle();
  if (error || !job) {
    // As the reference path: once back to the queue, a second failure fails the item.
    const reason = `the ${item.purpose} job could not be created: ${error?.message || "no row"}`;
    if (item.error) { await failItem(reason); return PUMP_CLOSED; }
    await tdb("drawing_template_items").update({ status: "queued", taken_at: null, error: reason.slice(0, 2000) })
      .eq("id", item.id).eq("status", "running");
    return null;
  }
  await tdb("drawing_template_items").update({ job_id: job.id, error: null }).eq("id", item.id);
  const [out] = await withRenderJobContext(tdb, [job]);
  if (isCatch) {
    return { ...out, mode: "catch", id: job.id, template_item_id: item.id, catch_input, drawing_id: null, issue: null };
  }
  const { data: signed, error: signErr } = await db.storage.from(DOC_BUCKET).createSignedUrl(stepFile.storage_path, 3600);
  if (signErr || !signed?.signedUrl) {
    const reason = `STEP could not be signed: ${signErr?.message || "no url"}`;
    await tdb("drawing_render_jobs").update(renderFailPatch(job.steps, reason, at)).eq("id", job.id).eq("status", "running");
    await failItem(reason);
    return PUMP_CLOSED;
  }
  return {
    ...out, mode: "features", id: job.id, template_item_id: item.id,
    component_id: item.component_id, cad_model_revision_id: item.cad_model_revision_id, cad_file_id: item.cad_file_id,
    step_url: signed.signedUrl, step_file_name: stepFile.file_name,
    step_sha256: item.cad_sha256, cad_sha256: item.cad_sha256, features_format: FEATURES_FORMAT,
    drawing_id: null, issue: null,
  };
}

/** What pumpOneTemplateItem answers when it CLOSED the item it took (skipped
 *  or failed it before a job was handed out): the pump takes the next one in
 *  the same poll instead of answering "no job". */
const PUMP_CLOSED = Symbol("pump closed an item");
/** How many items one poll may close before it answers "no job" all the same. */
const PUMP_MAX_CLOSED = 25;

/** The pump (DRAWING_TEMPLATES §5.2): called by the poll only when no real job
 *  is requested, so real work always goes first. Takes the next queued item
 *  with a guarded claim, inserts its job already running for this worker, and
 *  answers the job in the poll's shape — or null for "no job". An item that is
 *  closed instead of drawn (its sandbox moved on, its STEP was resent) does not
 *  cost the worker a poll cycle: the next item is taken at once, at most
 *  PUMP_MAX_CLOSED times. An empty queue, a lost claim and an item put back in
 *  the queue end the poll, so the loop never spins on one item. */
async function pumpTemplateItem(tdb: any, agent: string): Promise<any | null> {
  const at = new Date().toISOString();
  // An item claimed but never given a job (the function died between the claim
  // and the insert) would read "Waiting for the worker" forever: close it.
  await tdb("drawing_template_items")
    .update({ status: "failed", error: "worker stopped reporting", finished_at: at })
    .eq("status", "running").is("job_id", null).lt("taken_at", new Date(Date.now() - ITEM_CLAIM_STALE_MS).toISOString());
  // And one that has a job, but a closed one (the item's own write was lost).
  await closeOrphanTemplateItems(tdb);
  for (let i = 0; i <= PUMP_MAX_CLOSED; i++) {
    const r = await pumpOneTemplateItem(tdb, agent, at);
    if (r !== PUMP_CLOSED) return r;
  }
  return null;
}

/** One turn of the pump: → the job | null (nothing handed out, stop) | PUMP_CLOSED (the item was closed, take the next). */
async function pumpOneTemplateItem(tdb: any, agent: string, at: string): Promise<any | null | typeof PUMP_CLOSED> {
  // The oldest 50 hold every queued item in the common case; a full window may
  // hide a higher purpose behind older lower ones, so then each purpose's
  // oldest is read on its own and pickNextItem orders those.
  let { data: queued } = await tdb("drawing_template_items").select("*").eq("status", "queued")
    .order("created_at", { ascending: true }).limit(50);
  if ((queued || []).length >= 50) {
    const heads = await Promise.all(ITEM_PUMP_ORDER.map((purpose) =>
      tdb("drawing_template_items").select("*").eq("status", "queued").eq("purpose", purpose)
        .order("created_at", { ascending: true }).limit(1)));
    queued = heads.flatMap((h: any) => h.data || []);
  }
  const next = pickNextItem(queued || []);
  if (!next) return null;
  const { data: taken } = await tdb("drawing_template_items").update({ status: "running", taken_at: at })
    .eq("id", next.id).eq("status", "queued").select("*");
  if (!taken?.length) return null;
  const item = taken[0];
  const failItem = async (reason: string) => {
    await tdb("drawing_template_items").update({ status: "failed", error: reason.slice(0, 2000), finished_at: at })
      .eq("id", item.id).eq("status", "running");
  };
  // Phase 2: a features item reads one STEP, a catch item runs the rules; neither renders.
  if (item.purpose === "features" || item.purpose === "catch") return await pumpRuleItem(tdb, item, agent, at, failItem);
  // Phase 6: a preview item draws one row of a put-forward sandbox, on what the drawing is on and on the candidate.
  if (item.purpose === "preview") return await pumpPreviewItem(tdb, item, agent, at, failItem);
  // Phase 8: a rebase item writes its drawing's carry and hands over to an ordinary iterate job (D7).
  if (item.purpose === "rebase") return await pumpRebaseItem(tdb, item, at, failItem);
  // A reference item renders the type's reference on the Base alone; a try
  // item (phase 5) renders one part with the sandbox's working copy as the
  // type body. Any other purpose is not built.
  if (item.purpose !== "reference" && item.purpose !== "try") { await failItem(`Purpose ${item.purpose} is not built yet`); return PUMP_CLOSED; }
  const skipItem = async (reason: string) => {
    await tdb("drawing_template_items").update({ status: "skipped", error: reason.slice(0, 2000), finished_at: at })
      .eq("id", item.id).eq("status", "running");
    return PUMP_CLOSED;
  };
  // A try item is drawn only for the sandbox as it was when the render was
  // asked: the working copy and the Base version are its fingerprint.
  let change: any = null;
  if (item.purpose === "try") {
    change = await loadSandbox(tdb, item.change_id);
    if (!change) { await failItem("the sandbox no longer exists"); return PUMP_CLOSED; }
    if (!SANDBOX_OPEN.includes(change.state)) return await skipItem("the sandbox was closed");
    if ((item.request?.body_sha256 ?? null) !== (change.body_sha256 ?? null) || item.spec_version_id !== change.base_version_id) {
      return await skipItem("the sandbox changed after the render was asked");
    }
  }
  const version = await loadSpecVersion(tdb, item.spec_version_id);
  if (!version) { await failItem("the template version no longer exists"); return PUMP_CLOSED; }
  const { data: job, error } = await tdb("drawing_render_jobs").insert({
    mode: "sandbox", template_item_id: item.id,
    component_id: item.component_id, cad_model_revision_id: item.cad_model_revision_id, cad_file_id: item.cad_file_id,
    spec_version_id: item.spec_version_id, spec: version.name, issue: null,
    drawing_id: null, created_drawing: false,
    status: "running", claimed_at: at, claimed_by: agent,
    requested_by: item.requested_by ?? null,
    steps: setRenderStep(newRenderSteps("sandbox"), "claim", "passed", agent, at),
  }).select("*").maybeSingle();
  if (error || !job) {
    // Once back to the queue (a blip); a second failure fails the item with
    // the insert error instead of flapping queued ↔ running on every poll.
    const reason = `the render job could not be created: ${error?.message || "no row"}`;
    if (item.error) { await failItem(reason); return PUMP_CLOSED; }
    await tdb("drawing_template_items").update({ status: "queued", taken_at: null, error: reason.slice(0, 2000) })
      .eq("id", item.id).eq("status", "running");
    return null;
  }
  await tdb("drawing_template_items").update({ job_id: job.id, error: null }).eq("id", item.id);
  const closeAs = async (reason: string) => {
    await tdb("drawing_render_jobs").update(renderFailPatch(job.steps, reason, at)).eq("id", job.id).eq("status", "running");
    await failItem(reason);
    return PUMP_CLOSED;
  };
  const [{ data: component }, { data: stepFile }] = await Promise.all([
    tdb("bom_components").select("id, part_number, name").eq("id", item.component_id).maybeSingle(),
    tdb("cad_model_files").select("id, file_name, sha256, storage_path").eq("id", item.cad_file_id).maybeSingle(),
  ]);
  if (!stepFile) return await closeAs("the STEP file no longer exists");
  // A resend from Fusion replaces a file row's bytes in place: the item was
  // queued for other bytes, so it is not drawn (its fingerprint names them).
  if (stepFile.sha256 && String(stepFile.sha256).toLowerCase() !== String(item.cad_sha256 ?? "").toLowerCase()) {
    const reason = "the STEP changed after it was queued";
    await tdb("drawing_render_jobs").update(renderFailPatch(job.steps, reason, at)).eq("id", job.id).eq("status", "running");
    return await skipItem(reason);
  }
  const { data: signed, error: signErr } = await db.storage.from(DOC_BUCKET).createSignedUrl(stepFile.storage_path, 3600);
  if (signErr || !signed?.signedUrl) return await closeAs(`STEP could not be signed: ${signErr?.message || "no url"}`);
  const spec_body = canonicalJson(version.body);
  const spec_body_sha256 = await canonicalSha(spec_body);
  if (version.body_sha256 && spec_body_sha256 !== version.body_sha256) {
    return await closeAs(`spec body ${version.name} v${version.version} does not hash to its stored sha`);
  }
  // The type body (DRAWING_TEMPLATES §5.3): the sandbox's working copy as a
  // canonical JSON STRING with its fingerprint, beside the Base body, never
  // inside it. The worker writes it to a temp file outside specs/ and hands it
  // to the engine as --type; it hashes the string as received. If the jsonb
  // round trip ever changed the canonical form the item fails here, by name.
  let type_body: string | null = null, type_body_sha256: string | null = null;
  if (change) {
    type_body = canonicalJson(change.body);
    type_body_sha256 = await canonicalSha(type_body);
    if (type_body_sha256 !== change.body_sha256) return await closeAs("the sandbox's rules do not hash to their fingerprint");
  }
  const [out] = await withRenderJobContext(tdb, [job]);
  return {
    ...out,
    mode: "sandbox", template_item_id: item.id, purpose: item.purpose, type_body, type_body_sha256,
    component_id: item.component_id, cad_model_revision_id: item.cad_model_revision_id, cad_file_id: item.cad_file_id,
    spec: version.name, spec_body, spec_body_sha256, spec_patch: null, patch_sha256: null,
    title_block: sandboxTitleBlock(component?.name ?? null, out?.cad_revision ?? null),
    step_url: signed.signedUrl, step_file_name: stepFile.file_name,
    step_sha256: item.cad_sha256, cad_sha256: item.cad_sha256,
    drawing_id: null, issue: null, png: true,
  };
}

// ---------------------------------------------------------------------------
// Drawing Templates phase 6 (docs/DRAWING_TEMPLATES.md §5, §6): Decide and
// Save. A sandbox is put forward; a preview draws one item per row through the
// pump (purpose `preview`, job mode `preview`); Save writes the version in one
// database function. The rows, fingerprints, states, checks and words live in
// _shared/render-job-core.mjs and _shared/template-rules-core.mjs; this
// section only loads and writes rows.
// ---------------------------------------------------------------------------
/** A version with the columns 0073 adds. Used ONLY by the Drawing Templates
 *  code: SPEC_VERSION_FIELDS stays as it was, so every loadSpecVersion keeps
 *  working on a database that has not had 0073 yet. */
const TEMPLATE_VERSION_FIELDS = `${SPEC_VERSION_FIELDS}, base_version_id, change_id, saved_by_label, coverage, restored_from_version_id`;
/** The states in which a sandbox is still worked on. */
const SANDBOX_OPEN = ["sandbox", "put_forward"];
/** A sandbox's state as a refusal reads it: plain words, never the stored name. */
const SANDBOX_STATE_WORDS: Record<string, string> = { sandbox: "in play", put_forward: "put forward", saved: "saved", discarded: "discarded" };
const sandboxStateRefusal = (state: string) => `The sandbox is ${SANDBOX_STATE_WORDS[state] ?? "closed"}`;
const SANDBOX_DISCARDED_REASON = "the sandbox was discarded";
/** Whether a job draws for a sandbox that has been discarded (its files are not kept, §5.4). */
async function templateJobDiscarded(tdb: any, job: any): Promise<boolean> {
  if (!job?.template_item_id || (job.mode !== "sandbox" && job.mode !== "preview")) return false;
  const { data: it } = await tdb("drawing_template_items").select("id, change_id").eq("id", job.template_item_id).maybeSingle();
  if (!it?.change_id) return false;
  const { data: ch } = await tdb("drawing_template_changes").select("id, state").eq("id", it.change_id).maybeSingle();
  return ch?.state === "discarded";
}
/** Items left "running" beside a job that is closed (the job and its item are
 *  two writes; the second can be lost) are closed as failed, so the row is
 *  offered again and Save is not held on "still running" for ever. → how many. */
async function closeOrphanTemplateItems(tdb: any): Promise<number> {
  const { data: its } = await tdb("drawing_template_items").select("id, status, job_id").eq("status", "running").not("job_id", "is", null).limit(50);
  const items = (its || []) as any[];
  if (!items.length) return 0;
  const { data: jobs } = await tdb("drawing_render_jobs").select("id, status, error, finished_at").in("id", items.map((i) => i.job_id));
  const jobById = new Map<string, any>(((jobs || []) as any[]).map((j) => [j.id, j]));
  const now = new Date().toISOString();
  let n = 0;
  for (const it of items) {
    const patch = orphanItemPatch(it, jobById.get(it.job_id) ?? null, now);
    if (!patch) continue;
    const { data: upd } = await tdb("drawing_template_items").update(patch).eq("id", it.id).eq("status", "running").select("id");
    if (upd?.length) n++;
  }
  return n;
}
/** Every name the catalogue or a stored version bears, the Base's included: a
 *  part type's key, and the name its rule set is born under, avoid them all
 *  (the catalogue is one namespace an organisation, whatever the level). */
async function takenSpecNames(tdb: any): Promise<Set<string>> {
  const [cat, vers] = await Promise.all([
    allRows(() => tdb("drawing_render_specs").select("name"), ["name"]),
    allRows(() => tdb("drawing_spec_versions").select("id, name")),
  ]);
  return new Set<string>([BASE_SPEC_NAME, ...cat.map((r: any) => String(r.name)), ...vers.map((r: any) => String(r.name))]);
}
/** The Base's catalogue name, and what a registration is told when the Mac's file bears a name a part type's rule set holds. */
const BASE_SPEC_NAME = "flat_panel";
const SPEC_NAME_TAKEN_REASON = "That name belongs to a part type on Drawing Templates; rename the file";
const BASE_SANDBOX_REFUSAL = "A Base change is drawn by its preview";
const PREVIEW_STALE_REASON = "The sandbox changed after the preview was asked";
const PREVIEW_ITEM_FIELDS = `${TEMPLATE_ITEM_FIELDS}, change_id, request, drawing_id, drawing_revision_id, spec_patch_id, patch_sha256`;

/** One version with its template columns, or null. */
async function loadTemplateVersion(tdb: any, versionId: string | null | undefined): Promise<any | null> {
  if (!versionId) return null;
  const { data } = await tdb("drawing_spec_versions").select(TEMPLATE_VERSION_FIELDS).eq("id", versionId).maybeSingle();
  return data || null;
}

/** The Base version a pinned version is drawn on, when it is a type version;
 *  null for any other version — and null on a database from before 0073 (the
 *  column is not there: the read answers an error, not a row). */
async function typeVersionBase(tdb: any, version: any): Promise<any | null> {
  if (!version?.id) return null;
  const { data, error } = await tdb("drawing_spec_versions").select("id, base_version_id").eq("id", version.id).maybeSingle();
  if (error || !data?.base_version_id) return null;
  return await loadSpecVersion(tdb, data.base_version_id);
}

/** The rule sets Drawing Templates owns: the Base and every type that has a
 *  catalogue row, each with its current version (the template columns). */
async function loadRuleSets(tdb: any): Promise<{ base: { spec: any; version: any | null } | null; types: Map<string, { spec: any; version: any | null }> }> {
  const { data: specs } = await tdb("drawing_render_specs").select("name, title, level, part_type_id, current_version_id").in("level", ["base", "type"]);
  const rows = (specs || []) as any[];
  const ids = [...new Set(rows.map((r) => r.current_version_id).filter(Boolean))];
  const { data: versions } = ids.length ? await tdb("drawing_spec_versions").select(TEMPLATE_VERSION_FIELDS).in("id", ids) : { data: [] };
  const vById = new Map<string, any>(((versions || []) as any[]).map((v) => [v.id, v]));
  let base: { spec: any; version: any | null } | null = null;
  const types = new Map<string, { spec: any; version: any | null }>();
  for (const s of rows) {
    const entry = { spec: s, version: s.current_version_id ? vById.get(s.current_version_id) ?? null : null };
    if (s.level === "base") base = entry;
    else if (s.part_type_id) types.set(s.part_type_id, entry);
  }
  return { base, types };
}

/** "Base v3" | "Side panel v2 · Base v3" | "side_panel_left v4": a version as a row's On cell reads it.
 *  `meta` { name, version, kind, base_version_id }, `cat` its catalogue row, `baseNumbers` version id → number. */
function versionLabel(meta: any, cat: any, baseNumbers: Map<string, number>): string | null {
  if (!meta || meta.version == null) return null;
  if (cat?.level === "base") return `Base v${meta.version}`;
  if (cat?.level === "type") {
    const own = `${cat.title || meta.name} v${meta.version}`;
    const b = meta.base_version_id ? baseNumbers.get(meta.base_version_id) : null;
    return b != null ? `${own} · Base v${b}` : own;
  }
  return `${cat?.title || meta.name} v${meta.version}`;
}

const SELECT_PAGE = 1000;   // PostgREST answers at most 1000 rows a request
const IN_CHUNK = 200;       // ids in one .in(): the list travels in the URL

/** Every row of a select, a page at a time in a fixed order, so a register
 *  past 1000 rows is never silently cut short. `build` makes the query afresh
 *  for each page; an error is thrown, not dropped. */
async function allRows(build: () => any, orderBy: string[] = ["id"]): Promise<any[]> {
  const out: any[] = [];
  for (let from = 0; ; from += SELECT_PAGE) {
    let q = build();
    for (const col of orderBy) q = q.order(col);
    const { data, error } = await q.range(from, from + SELECT_PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...((data || []) as any[]));
    if (!data || data.length < SELECT_PAGE) return out;
  }
}
/** Every row whose `col` is among `ids`: the ids in chunks, each chunk paged. */
async function rowsIn(build: () => any, col: string, ids: string[], orderBy: string[] = ["id"]): Promise<any[]> {
  const out: any[] = [];
  const uniq = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < uniq.length; i += IN_CHUNK) {
    const chunk = uniq.slice(i, i + IN_CHUNK);
    out.push(...await allRows(() => build().in(col, chunk), orderBy));
  }
  return out;
}

/**
 * Everything a preview of one sandbox is made of, read once: the rows
 * (previewRows), their fingerprints and the lookups the answer words them
 * with. A type-level change reads its type's parts; a Base change every typed
 * part and every untyped panel part.
 */
async function loadPreviewScope(tdb: any, change: any): Promise<any> {
  const isBase = change.level === "base";
  // Every read here is paged or narrowed by an id list (rowsIn): a Base change
  // reaches the whole register, and a select cut at 1000 rows would leave parts
  // and drawings out of the proof without a word.
  const [typeRows, compRows, sets] = await Promise.all([
    allRows(() => tdb("part_types").select("id, key, name, reference_component_id, retired_at")),
    allRows(() => (isBase
      ? tdb("bom_components").select("id, part_number, name, type, part_type_id")
      : tdb("bom_components").select("id, part_number, name, type, part_type_id").eq("part_type_id", change.part_type_id))),
    loadRuleSets(tdb),
  ]);
  const types = (typeRows || []) as any[];
  const typeById = new Map<string, any>(types.map((t) => [t.id, t]));
  const comps = ((compRows || []) as any[]).filter((c) => c.part_type_id || PANEL_COMPONENT_TYPES.includes(c.type));
  const compById = new Map<string, any>(comps.map((c) => [c.id, c]));
  const compIds = comps.map((c) => c.id);
  const DRAWING_COLS = "id, drawing_number, title, owner_component_id, current_revision_id, spec_patch_id, render_spec";
  const [models, owned, links, catRows] = await Promise.all([
    rowsIn(() => tdb("cad_models").select("id, component_id"), "component_id", compIds),
    rowsIn(() => tdb("drawings").select(DRAWING_COLS), "owner_component_id", compIds),
    rowsIn(() => tdb("drawing_components").select("drawing_id, component_id").eq("role", "depicts"), "component_id", compIds, ["drawing_id", "component_id"]),
    allRows(() => tdb("drawing_render_specs").select("name, title, level, parts, part_type_id, current_version_id"), ["name"]),
  ]);
  const catByName = new Map<string, any>(((catRows || []) as any[]).map((c) => [c.name, c]));
  // Each part's newest RELEASED revision with a STEP (the sandbox's rule for a part).
  const compOfModel = new Map<string, string>(((models || []) as any[]).filter((m) => compById.has(m.component_id)).map((m) => [m.id, m.component_id]));
  const relRows = await rowsIn(() => tdb("cad_model_revisions").select("id, cad_model_id, revision, status").eq("status", "released"), "cad_model_id", [...compOfModel.keys()]);
  const released = ((relRows || []) as any[]).filter((r) => compOfModel.has(r.cad_model_id));
  const stepRows = await rowsIn(() => tdb("cad_model_files").select("id, cad_model_revision_id, sha256").eq("format", "step"), "cad_model_revision_id", released.map((r) => r.id));
  const stepOf = new Map<string, any>();
  for (const f of (stepRows || []) as any[]) if (f.sha256 && !stepOf.has(f.cad_model_revision_id)) stepOf.set(f.cad_model_revision_id, f);
  const revsOf = new Map<string, any[]>();
  for (const r of released) {
    const cid = compOfModel.get(r.cad_model_id)!;
    if (!revsOf.has(cid)) revsOf.set(cid, []);
    revsOf.get(cid)!.push(r);
  }
  const parts = comps.map((c) => ({
    component_id: c.id, part_number: c.part_number, name: c.name, part_type_id: c.part_type_id ?? null,
    step: newestReleasedStep(revsOf.get(c.id) || [], stepOf, compareRevision),
  }));
  // The drawings of those parts: by owner, else by a depicts link (one row a drawing).
  const drawingRows = new Map<string, any>();
  for (const d of (owned || []) as any[]) if (compById.has(d.owner_component_id)) drawingRows.set(d.id, { ...d, component_id: d.owner_component_id });
  const linked = ((links || []) as any[]).filter((l) => compById.has(l.component_id) && !drawingRows.has(l.drawing_id));
  if (linked.length) {
    const want = [...new Set(linked.map((l) => l.drawing_id))];
    const more = await rowsIn(() => tdb("drawings").select(DRAWING_COLS), "id", want);
    for (const d of (more || []) as any[]) {
      if (drawingRows.has(d.id)) continue;
      const link = linked.find((l) => l.drawing_id === d.id);
      drawingRows.set(d.id, { ...d, component_id: link.component_id });
    }
  }
  const drawings = [...drawingRows.values()];
  const revIds = drawings.map((d) => d.current_revision_id).filter(Boolean);
  const patchIds = drawings.map((d) => d.spec_patch_id).filter(Boolean);
  const [revRows, patchRows] = await Promise.all([
    rowsIn(() => tdb("drawing_revisions").select("id, drawing_id, revision, status, source_cad_file_id, source_sha256, spec_version_id, render_job_id, created_at"), "id", revIds),
    rowsIn(() => tdb("drawing_spec_patches").select("id, patch_sha256, spec_version_id, status"), "id", patchIds),
  ]);
  const revisions = new Map<string, any>(((revRows || []) as any[]).map((r) => [r.id, r]));
  const patches = new Map<string, any>(((patchRows || []) as any[]).map((p) => [p.id, p]));
  const srcFileIds = [...new Set([...revisions.values()].map((r) => r.source_cad_file_id).filter(Boolean))];
  const srcRows = await rowsIn(() => tdb("cad_model_files").select("id, sha256, cad_model_revision_id"), "id", srcFileIds as string[]);
  const srcRevIds = [...new Set(((srcRows || []) as any[]).map((f) => f.cad_model_revision_id).filter(Boolean))];
  const letterRows = await rowsIn(() => tdb("cad_model_revisions").select("id, revision"), "id", srcRevIds as string[]);
  const letterOf = new Map<string, any>(((letterRows || []) as any[]).map((r) => [r.id, r.revision]));
  const files = new Map<string, any>(((srcRows || []) as any[]).map((f) => [f.id, { ...f, cad_revision: letterOf.get(f.cad_model_revision_id) ?? null }]));
  // On (§7), in one pass: the issue's pin, a draft's accepted patch, else the job's version, else the catalogue's.
  const jobIds = drawings.map((d) => revisions.get(d.current_revision_id)?.render_job_id).filter(Boolean);
  const jobRows = await rowsIn(() => tdb("drawing_render_jobs").select("id, spec_version_id"), "id", jobIds);
  const jobVersion = new Map<string, any>(((jobRows || []) as any[]).map((j) => [j.id, j.spec_version_id]));
  const on = new Map<string, string>();
  for (const d of drawings) {
    const revision = d.current_revision_id ? revisions.get(d.current_revision_id) ?? null : null;
    const accepted = d.spec_patch_id ? patches.get(d.spec_patch_id) ?? null : null;
    const v = onVersionId({
      revision, accepted, jobVersionId: revision?.render_job_id ? jobVersion.get(revision.render_job_id) ?? null : null,
      catalogueVersionId: d.render_spec ? catByName.get(d.render_spec)?.current_version_id ?? null : null,
    });
    if (v) on.set(d.id, v);
  }
  const versionIds = [...new Set([...on.values(), change.base_version_id, change.started_from_version_id].filter(Boolean))] as string[];
  const metaRows = await rowsIn(() => tdb("drawing_spec_versions").select("id, name, version, kind, base_version_id"), "id", versionIds);
  const versionMeta = new Map<string, any>(((metaRows || []) as any[]).map((v) => [v.id, v]));
  const baseIds = [...new Set([...versionMeta.values()].map((v) => v.base_version_id).filter((id) => id && !versionMeta.has(id)))] as string[];
  if (baseIds.length) {
    const more = await rowsIn(() => tdb("drawing_spec_versions").select("id, name, version, kind, base_version_id"), "id", baseIds);
    for (const v of (more || []) as any[]) versionMeta.set(v.id, v);
  }
  const baseNumbers = new Map<string, number>([...versionMeta.values()].map((v) => [v.id, Number(v.version)]));
  const specs = new Map<string, any>();
  for (const v of versionMeta.values()) specs.set(v.id, { id: v.id, kind: v.kind, parts: Number(catByName.get(v.name)?.parts) || 1 });
  const rows: any[] = previewRows({
    level: isBase ? "base" : "type", typeId: change.part_type_id ?? null,
    types, parts, drawings, revisions, files, patches, on, specs,
  });
  // The version this change would be saved as, and the label each row's candidate carries.
  const baseCurrent = sets.base?.version ?? null;
  const typeCurrent = isBase ? null : sets.types.get(change.part_type_id)?.version ?? null;
  const baseOn = change.base_version_id ? versionMeta.get(change.base_version_id) ?? null : null;
  const typeName = isBase ? null : typeById.get(change.part_type_id)?.name ?? "Type";
  // A saved change (Preview the rest, phase 8) is measured against the version it saved: no number is added.
  const bump = change.saved_version_id ? 0 : 1;
  const nextNumber = (isBase ? Number(baseCurrent?.version) || 0 : Number(typeCurrent?.version) || 0) + bump;
  const typeVersionOf = (typeId: string | null) => (typeId ? sets.types.get(typeId)?.version ?? null : null);
  const fingerprintOf = (row: any) => previewFingerprint({ change, row, typeVersionId: isBase ? typeVersionOf(row.part_type_id)?.id ?? null : null });
  const candidateLabel = (row: any) => {
    if (!isBase) return templateLine({ kind: "template", level: "type", typeName, version: nextNumber, baseVersion: baseOn?.version ?? null });
    const tv = typeVersionOf(row.part_type_id);
    return tv ? templateLine({ kind: "template", level: "type", typeName: typeById.get(row.part_type_id)?.name, version: Number(tv.version) + bump, baseVersion: nextNumber })
      : templateLine({ kind: "template", level: "base", version: nextNumber });
  };
  const onLabel = (row: any) => {
    const meta = row.on_version_id ? versionMeta.get(row.on_version_id) : null;
    return meta ? versionLabel(meta, catByName.get(meta.name), baseNumbers) : null;
  };
  return {
    isBase, rows, types, typeById, compById, drawingById: drawingRows, versionMeta, catByName, baseNumbers, sets,
    baseCurrent, typeCurrent, baseOn, typeName, nextNumber, typeVersionOf, fingerprintOf, candidateLabel, onLabel,
  };
}

/** A sandbox's preview items, newest first, by row key. */
async function loadPreviewItems(tdb: any, changeId: string): Promise<Map<string, any[]>> {
  const data = await allRows(() => tdb("drawing_template_items").select(PREVIEW_ITEM_FIELDS)
    .eq("change_id", changeId).eq("purpose", "preview").order("created_at", { ascending: false }).order("id"), []);
  const byKey = new Map<string, any[]>();
  for (const it of (data || []) as any[]) {
    const key = it.request?.key;
    if (!key) continue;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key)!.push(it);
  }
  return byKey;
}

/** One preview row as the page reads it: the row, the item it reads and where it stands. */
function previewRowView(scope: any, row: any, item: any, state: string, sample: Set<string> | null): any {
  const comp = scope.compById.get(row.component_id) ?? {};
  const drawing = row.drawing_id ? scope.drawingById.get(row.drawing_id) ?? {} : null;
  const sum = item && item.status === "done" && item.summary && typeof item.summary === "object" ? item.summary : null;
  const shown = state === "fresh" || state === "stale";
  const failedWords = String(item?.error || "Failed").startsWith("Unknown mode") ? PREVIEW_OLD_WORKER_ERROR : String(item?.error || "Failed");
  let verify: string | null = null, reason: string | null = null;
  let effect: any[] = [];
  if (shown && sum) {
    verify = sum.verdict === "pass" ? "PASS" : sum.verdict === "fail" ? "FAIL" : String(sum.failure || "Not drawn");
    effect = Array.isArray(sum.effect) ? sum.effect : [];
  } else if (state === "skipped") {
    verify = "Skipped";
    reason = String(row.skip || item?.error || "Skipped");
    effect = [{ text: reason, tone: "warn" }];
  } else if (state === "failed") {
    verify = failedWords; reason = failedWords;
    effect = [{ text: failedWords, tone: "warn" }];
  } else if (state === "not_previewed" || state === "cancelled") verify = "Not previewed";
  return {
    key: row.key, item_id: item?.id ?? null, part_type_id: row.part_type_id ?? null,
    part_number: comp.part_number ?? null, name: comp.name ?? null, cad_revision: row.cad_revision ?? null,
    drawing_number: drawing?.drawing_number ?? null, issue: row.issue ?? null, issue_status: row.issue_status ?? null,
    on_label: scope.onLabel(row), kind: row.kind,
    dimensions: { before: shown && sum ? sum.rows?.before ?? null : null, after: shown && sum ? sum.rows?.after ?? null : null },
    effect, verdict: shown && sum ? sum.verdict ?? null : null, verify,
    state: state === "cancelled" ? "not_previewed" : state, reason,
    // Three states: true / false for a drawing compared on two sides, null when there is nothing to compare (a part without a drawing).
    no_difference: shown && sum && row.kind !== "part" ? (sum.no_difference === true ? true : sum.no_difference === false ? false : null) : null,
    sampled: sample ? sample.has(row.key) : false, is_reference: row.is_reference === true,
  };
}

/** "3 of 3 · 3 PASS" and whether it is amber. */
function previewSummaryLine(counts: any): { text: string; warn: boolean } {
  const bad = counts.fail + counts.failure;
  const parts = [`${counts.previewed} of ${counts.rows}`];
  if (counts.pass) parts.push(`${counts.pass} PASS`);
  if (bad) parts.push(`${bad} FAIL`);
  return { text: parts.join(" · "), warn: bad > 0 || counts.previewed < counts.rows };
}
/** "3 PASS" | "2 PASS · 1 FAIL" | "—". */
function previewVerifyWords(counts: any): { text: string; warn: boolean } {
  const bad = counts.fail + counts.failure;
  const parts: string[] = [];
  if (counts.pass) parts.push(`${counts.pass} PASS`);
  if (bad) parts.push(`${bad} FAIL`);
  return { text: parts.join(" · ") || "—", warn: bad > 0 };
}

/** Whether a rule body holds nothing of its own: no rule, the default edges, no band. */
function isEmptyRuleBody(body: any): boolean {
  return canonicalJson(normaliseRuleBody(body)) === canonicalJson(emptyRuleBody());
}

/** The version a sandbox would be saved as: { label, version, from }. */
function sandboxTarget(scope: { isBase: boolean; typeName: string | null; nextNumber: number; baseOn: any; baseCurrent: any; typeCurrent: any }): any {
  const cur = scope.isBase ? scope.baseCurrent : scope.typeCurrent;
  return {
    label: scope.isBase
      ? templateLine({ kind: "template", level: "base", version: scope.nextNumber })
      : templateLine({ kind: "template", level: "type", typeName: scope.typeName, version: scope.nextNumber, baseVersion: scope.baseOn?.version ?? null }),
    version: scope.nextNumber, from: cur?.version != null ? `v${cur.version}` : null,
  };
}

/** The lines above the preview table: what the change does, in words. A
 *  Restore has no operations: it reads as the difference from the current version. */
function sandboxChangeLines(row: any, current: any): string[] {
  const view = sandboxView(row);
  if (row.origin === "restore") {
    const lines = compareTemplateVersions(current?.body ?? {}, row.body ?? {}) as string[];
    return [...(lines.length === 1 && lines[0] === "No differences." ? [] : lines), ...view.changes];
  }
  return view.changes;
}

/**
 * The whole preview of a sandbox as getDrawingTemplatePreview answers it
 * (contract §3.3): rows with their state, the counts, the groups of a Base
 * change, the default ticks and whether Save is allowed.
 */
async function previewAnswer(tdb: any, change: any): Promise<any> {
  const scope = await loadPreviewScope(tdb, change);
  const items = await loadPreviewItems(tdb, change.id);
  const sample = Array.isArray(change.preview_sample) ? new Set<string>(change.preview_sample.map(String)) : null;
  let stale = 0;
  const summaries = new Map<string, any>();
  const rows = scope.rows.map((row: any) => {
    const fp = scope.fingerprintOf(row);
    const item: any = pickPreviewItem(items.get(row.key) || [], fp);
    // A row that cannot be drawn reads Skipped whether or not it was asked.
    const state = row.skip ? "skipped" : previewRowState(item, fp);
    if (state === "stale") stale++;
    if (state === "fresh" && item?.summary) summaries.set(row.key, item.summary);
    return previewRowView(scope, row, row.skip && item?.status !== "skipped" ? null : item, state, sample);
  });
  const counts: any = previewCounts(rows);
  const line = previewSummaryLine(counts);
  const pending = scope.rows.filter((r: any, i: number) => !r.skip && !["fresh", "queued", "running"].includes(rows[i].state));
  const groups = !scope.isBase ? null : (() => {
    const order: (string | null)[] = [];
    for (const r of rows) if (!order.includes(r.part_type_id ?? null)) order.push(r.part_type_id ?? null);
    return order.map((tid) => {
      const mine = rows.filter((r: any) => (r.part_type_id ?? null) === tid);
      const c: any = previewCounts(mine);
      const bad = c.fail + c.failure;
      const all = c.previewed === c.rows;
      const words = [`${c.rows} ${c.rows === 1 ? "row" : "rows"}`];
      if (all && c.changed === 0 && !bad) words.push("no difference");
      else {
        if (c.changed) words.push(`${c.changed} changed`);
        if (bad) words.push(`${bad} FAIL`);
        if (!all) words.push(`${c.previewed} of ${c.rows} previewed`);
      }
      return {
        part_type_id: tid, name: tid ? scope.typeById.get(tid)?.name ?? "Type" : "No part type",
        rows: c.rows, previewed: c.previewed, fail: bad, line: words.join(" · "), warn: bad > 0 || !all,
      };
    });
  })();
  const current = scope.isBase ? scope.baseCurrent : scope.typeCurrent;
  // The rows that CAN be drawn. A row the register stops (no issue, a two-part
  // set, a CAD file that moved) can never be fresh: when every row is such a
  // row "Preview first" would hold for ever, so Save goes on to its Confirm row.
  // A row the pump skipped at run time is still drawable and is counted here.
  const drawable = scope.rows.filter((r: any) => !r.skip).length;
  const noChange = current ? current.body_sha256 === change.body_sha256 : !scope.isBase && isEmptyRuleBody(change.body);
  const why = change.state !== "put_forward" ? "The sandbox is not put forward"
    : noChange ? "No change"
    : counts.running > 0 ? "The preview is still running"
    : counts.previewed === 0 && stale > 0 ? "Changed after the preview"
    : drawable > 0 && counts.previewed === 0 ? "Preview first" : null;
  return {
    scope, summaries, stale, drawable,
    answer: {
      target: sandboxTarget(scope), changes: sandboxChangeLines(change, current),
      counts, summary_line: line.text, warn: line.warn,
      estimate_seconds: previewEstimateSeconds(pending), ask: rows.length > PREVIEW_ASK_ABOVE,
      groups, rows, stale: stale > 0,
      sample: scope.isBase ? stratifiedSample(scope.rows) : scope.rows.filter((r: any) => !r.skip).map((r: any) => r.key),
      save: { allowed: why === null, why },
    },
  };
}

/**
 * Queue preview items for a put-forward sandbox (contract §3.3). `only` the
 * keys asked for (a sample), `rest` every row that is not fresh, neither: every
 * row. A row with a fresh, queued or running item of this fingerprint is not
 * queued again; queued items of another fingerprint are cancelled; a row that
 * cannot be drawn is stored Skipped with its reason.
 */
async function queuePreviewItems(tdb: any, session: any, change: any, opts: { only?: string[] | null; rest?: boolean } = {}): Promise<{ queued: number; skipped: number; estimate_seconds: number }> {
  const scope = await loadPreviewScope(tdb, change);
  const items = await loadPreviewItems(tdb, change.id);
  const at = new Date().toISOString();
  const only = Array.isArray(opts.only) ? new Set(opts.only.map(String)) : null;
  const stale: string[] = [];
  const inserts: any[] = [];
  const drawn: any[] = [];
  let skipped = 0;
  for (const row of scope.rows as any[]) {
    const fp: any = scope.fingerprintOf(row);
    const mine = items.get(row.key) || [];
    for (const it of mine) if (it.status === "queued" && previewRowState(it, fp) !== "queued") stale.push(it.id);
    if (only && !only.has(row.key)) continue;
    const state = previewRowState(pickPreviewItem(mine, fp), fp);
    if (state === "fresh" || state === "queued" || state === "running") continue;
    if (row.skip && state === "skipped") continue;
    const base = {
      purpose: "preview", change_id: change.id, part_type_id: row.part_type_id ?? null, spec_version_id: change.base_version_id,
      component_id: row.component_id, cad_model_revision_id: row.cad_model_revision_id ?? null, cad_file_id: row.cad_file_id ?? null,
      cad_sha256: row.cad_sha256 ?? null, drawing_id: row.drawing_id ?? null, drawing_revision_id: row.drawing_revision_id ?? null,
      spec_patch_id: row.spec_patch_id ?? null, patch_sha256: row.patch_sha256 ?? null,
      request: {
        ...fp, key: row.key, kind: row.kind, issue: row.issue ?? null, cad_revision: row.cad_revision ?? null,
        on_label: scope.onLabel(row), candidate_label: scope.candidateLabel(row), sampled: !!only,
      },
      requested_by: session?.uid ?? null, requested_by_label: actorLabel(session),
    };
    if (row.skip) { inserts.push({ ...base, status: "skipped", error: row.skip, finished_at: at }); skipped++; }
    else { inserts.push({ ...base, status: "queued", error: null, finished_at: null }); drawn.push(row); }
  }
  if (stale.length) {
    await tdb("drawing_template_items").update({ status: "cancelled", finished_at: at }).in("id", stale).eq("status", "queued");
  }
  if (inserts.length) {
    const { error } = await tdb("drawing_template_items").insert(inserts);
    if (error) throw new Error(error.message);
  }
  return { queued: drawn.length, skipped, estimate_seconds: previewEstimateSeconds(drawn) };
}

/** A sandbox's queued preview items cancelled (one the worker has taken finishes). → how many. */
async function cancelQueuedPreviewItems(tdb: any, changeId: string): Promise<number> {
  const { data } = await tdb("drawing_template_items").update({ status: "cancelled", finished_at: new Date().toISOString() })
    .eq("change_id", changeId).eq("purpose", "preview").eq("status", "queued").select("id");
  return ((data || []) as any[]).length;
}

/**
 * Why a sandbox may not be put forward now, in words, or null (§5.1). Read on
 * every sandbox answer, so the button says it before it is pressed.
 */
async function decideRefusal(tdb: any, row: any, standing: any, typeName: string | null): Promise<string | null> {
  if (row.state !== "sandbox") return null;
  if (!standing.baseCurrent) return "No Base";
  if (standing.behind?.base) return `Behind ${standing.behind.base.to.label}`;
  if (standing.behind?.type) return `Behind ${standing.behind.type.to.label}`;
  const { data: put } = await tdb("drawing_template_changes").select("id, name, level, part_type_id, put_forward_at").eq("state", "put_forward");
  return crossRefusal(tdb, row, ((put || []) as any[]).filter((c) => c.id !== row.id), typeName);
}
/** The one-put-forward rules over the other put-forward sandboxes (§5.1, §5.5). */
async function crossRefusal(tdb: any, row: any, others: any[], _typeName: string | null): Promise<string | null> {
  if (!others.length) return null;
  const isBase = row.level === "base";
  const same = others.find((c) => (isBase ? c.level === "base" : c.level !== "base" && c.part_type_id === row.part_type_id));
  if (same) return `"${same.name}" is put forward`;
  if (!isBase) {
    const base = others.find((c) => c.level === "base");
    return base ? `A Base change is put forward: "${base.name}"` : null;
  }
  const other = others.find((c) => c.level !== "base");
  if (!other) return null;
  const { data: pt } = await tdb("part_types").select("name").eq("id", other.part_type_id).maybeSingle();
  return `"${other.name}" on ${pt?.name ?? "a part type"} is put forward`;
}

/** A sandbox as every phase 6 answer carries it: sandboxView plus the Base it
 *  is on, whether it is behind, why Decide is refused and what it would save as. */
async function sandboxAnswer(tdb: any, row: any): Promise<any> {
  const view = sandboxView(row);
  const { data: pt } = row.part_type_id ? await tdb("part_types").select("id, name").eq("id", row.part_type_id).maybeSingle() : { data: null };
  const standing = await sandboxStanding(tdb, row, pt);
  view.base = standing.base ? { version_id: standing.base.id, version: standing.base.version, label: `Base v${standing.base.version}` } : null;
  view.behind = standing.behind;
  view.decide_refusal = await decideRefusal(tdb, row, standing, pt?.name ?? null);
  const isBase = row.level === "base";
  view.target = sandboxTarget({
    isBase, typeName: pt?.name ?? null, baseOn: standing.base, baseCurrent: standing.baseCurrent, typeCurrent: standing.typeCurrent,
    nextNumber: (Number((isBase ? standing.baseCurrent : standing.typeCurrent)?.version) || 0) + 1,
  });
  return view;
}

/** applyDrawingTemplateOps for a Base sandbox: all or nothing on the whole Base body, rev-guarded. */
async function applyBaseSandboxOps(tdb: any, row: any, prior: any[], ops: any[]): Promise<Response> {
  const done: any = applyBaseOps(row.body, ops);
  if (done.error) return json({ error: `change ${done.index + 1}: ${done.error}`, errors: [{ index: done.index, error: done.error }] }, 400);
  const kept = ops.map((op: any) => { const { marks: _marks, ...rest } = op || {}; return rest; });
  const next = await writeSandbox(tdb, row, { operations: [...prior, ...kept], body: done.body, body_sha256: await canonicalSha(done.body) });
  if (!next) return sandboxConflict(await loadSandbox(tdb, row.id));
  return json({ sandbox: await sandboxAnswer(tdb, next), marks: [] });
}
/** removeDrawingTemplateOp for a Base sandbox: the rest replayed from the start. */
async function removeBaseSandboxOp(tdb: any, row: any, prior: any[], index: number): Promise<Response> {
  const rest = prior.filter((_: any, i: number) => i !== index);
  const redone: any = applyBaseOps(row.start_body, rest);
  if (redone.error) {
    const lines = describeBaseOps(row.start_body, prior);
    const broken = redone.index >= index ? redone.index + 1 : redone.index;
    return json({ error: `Taking out "${lines[index]}" breaks change ${broken + 1} "${lines[broken]}": ${redone.error}` }, 400);
  }
  const next = await writeSandbox(tdb, row, { operations: rest, body: redone.body, body_sha256: await canonicalSha(redone.body) });
  if (!next) return sandboxConflict(await loadSandbox(tdb, row.id));
  return json({ sandbox: await sandboxAnswer(tdb, next), marks: [] });
}

/** The files of a sandbox's own renders and previews removed (Discard, §5.4). → how many jobs had files. */
async function removeSandboxRenders(tdb: any, changeId: string): Promise<number> {
  const { data: its } = await tdb("drawing_template_items").select("id, job_id").eq("change_id", changeId).in("purpose", ["try", "preview"]).not("job_id", "is", null);
  const jobIds = ((its || []) as any[]).map((i) => i.job_id);
  if (!jobIds.length) return 0;
  const { data: jobs } = await tdb("drawing_render_jobs").select("id, drawing_id, mode, template_item_id, result").in("id", jobIds);
  let n = 0;
  for (const j of (jobs || []) as any[]) {
    // A preview job names its files per side: both lists are handed to the one remover.
    const a = j.result?.artifacts;
    const flat = a && (a.candidate || a.before) ? {
      pdf: a.candidate?.pdf ?? null, dimensions: a.candidate?.dimensions ?? null, entities: a.candidate?.entities ?? null,
      pngs: [...(Array.isArray(a.candidate?.pngs) ? a.candidate.pngs : []), ...(Array.isArray(a.before?.pngs) ? a.before.pngs : []), ...(a.before?.dimensions ? [a.before.dimensions] : [])],
    } : a;
    try { if (await removeRenderArtifacts({ ...j, result: { ...(j.result || {}), artifacts: flat } })) n++; } catch { /* best effort: the row is the record */ }
  }
  return n;
}

/** How many renders a sandbox holds (its own and its preview's) — the Discard modal's row. */
async function countSandboxRenders(tdb: any, changeId: string): Promise<number> {
  const { count } = await tdb("drawing_template_items").select("id", { count: "exact", head: true })
    .eq("change_id", changeId).in("purpose", ["try", "preview"]).eq("status", "done").not("job_id", "is", null);
  return count ?? 0;
}

/** The model side → edge word of one part, from its newest done render that says so; null when none does. */
async function partSides(tdb: any, componentId: string | null): Promise<any | null> {
  if (!componentId) return null;
  const { data } = await tdb("drawing_template_items").select("summary").eq("component_id", componentId).eq("status", "done")
    .in("purpose", ["reference", "try"]).order("created_at", { ascending: false }).limit(10);
  for (const it of (data || []) as any[]) {
    const s = sidesFromEdges(it.summary?.edges);
    if (s) return s;
  }
  return null;
}

/**
 * Everything Save decides on, read fresh (§5.4 steps 1 to 3): the content
 * rebuilt from the start and the operations, the pointers now, the preview's
 * counts over the fresh rows, the reasons a name is asked for, and for a Base
 * change the types it fans out to. previewDrawingTemplateSave words it;
 * saveDrawingTemplateChange acts on it.
 */
async function saveFacts(tdb: any, row: any): Promise<any> {
  const isBase = row.level === "base";
  const ops = Array.isArray(row.operations) ? row.operations : [];
  // Step 1: what is saved is what was rendered. A sandbox with no operation holds its start as stored.
  let rebuilt: any = null;
  if (!ops.length) rebuilt = row.start_body;
  else if (isBase) { const r: any = applyBaseOps(row.start_body, ops); rebuilt = r.body ?? null; }
  else { const r: any = applyRuleOps(row.start_body, ops); rebuilt = r.ok ? r.body : null; }
  const rebuiltSha = rebuilt ? await canonicalSha(rebuilt) : null;
  const pv = await previewAnswer(tdb, row);
  const scope = pv.scope;
  const baseNow = scope.baseCurrent, typeNow = scope.typeCurrent;
  const counts = pv.answer.counts;
  const own = isBase ? (Array.isArray(rebuilt?.rules) ? rebuilt.rules : []) : normaliseRuleBody(rebuilt).rules;
  const fresh = [...pv.summaries.values()];
  const nothing: any[] = rulesTakingNothing(fresh, own.map((r: any) => ({ id: r.id, name: r.name })));
  // Catch differs (decision 7a): the newest catch of THIS content against what each fresh row drew.
  let catchN = 0;
  if (!isBase) {
    // The sandbox's own catch: a probe of a proposed rule has the same body sha and one rule more (D5).
    const c = (await newestOwnCatches(tdb, row.id, (q) => q.eq("status", "done"), "summary, request"))[0];
    if (c && c.request?.body_sha256 === row.body_sha256 && Array.isArray(c.summary?.parts)) {
      for (const r of scope.rows as any[]) {
        const sum = pv.summaries.get(r.key);
        if (sum && catchDiffers(sum.rules, c.summary.parts.find((p: any) => p?.key === r.component_id))) catchN++;
      }
    }
  }
  const reasons: string[] = saveConfirmReasons({ counts, nothing, catchDiffers: catchN });
  const confirmName = isBase ? "Base" : String(scope.typeName ?? "");
  const drafts = (scope.rows as any[]).filter((r) => r.kind === "drawing" && String(r.issue_status || "draft") === "draft").length;
  const released = (scope.rows as any[]).filter((r) => r.kind === "drawing" && r.issue_status === "released").length;
  // A Base change: every type with a version gets its next one; an override of a removed rule is listed.
  let typeSets: any[] = [];
  let overrides: any[] = [];
  if (isBase) {
    typeSets = (scope.types as any[]).filter((t) => scope.sets.types.get(t.id)?.version).map((t) => {
      const e = scope.sets.types.get(t.id);
      return { part_type_id: t.id, name: e.spec.name, title: t.name, current: { id: e.version.id, version: e.version.version, body: e.version.body } };
    });
    overrides = rebuilt && baseNow ? overridesOfRemovedBaseRules(baseNow.body, rebuilt, typeSets.map((t) => ({ part_type_id: t.part_type_id, name: t.title, body: t.current.body }))) : [];
  }
  const checksWith = (askedRev: unknown, confirmGiven: unknown) => saveChecks({
    sandbox: { state: row.state, rev: row.rev, body_sha256: row.body_sha256, level: isBase ? "base" : "type" },
    askedRev, rebuiltSha,
    pointers: { type: isBase ? null : typeNow?.id ?? null, base: baseNow?.id ?? null },
    started: { type: isBase ? null : row.started_from_version_id ?? null, base: row.base_version_id ?? null },
    currentBodySha: (isBase ? baseNow : typeNow)?.body_sha256 ?? null,
    emptyBody: !isBase && isEmptyRuleBody(rebuilt),
    counts, running: counts.running, rowsTotal: pv.drawable,
    confirmName, confirmGiven, reasons, typeName: scope.typeName,
  });
  return {
    isBase, rebuilt, rebuiltSha, pv, scope, baseNow, typeNow, counts, nothing, catchN, reasons, confirmName,
    drafts, released, typeSets, overrides, checksWith, target: pv.answer.target,
  };
}

/** One side of a preview as the worker draws it: the bodies as canonical JSON
 *  STRINGS with their fingerprints (the worker hashes what it receives). */
async function previewSide(specBody: any, typeBody: any | null, title_block: any): Promise<any> {
  const spec_body = canonicalJson(specBody);
  const type_body = typeBody == null ? null : canonicalJson(typeBody);
  return {
    spec_body, spec_body_sha256: await canonicalSha(spec_body),
    type_body, type_body_sha256: type_body == null ? null : await canonicalSha(type_body),
    title_block,
  };
}

/** The pump's half for a `preview` item (§5.2, §5.3): one row of a put-forward
 *  sandbox, drawn on the version the drawing is on and on the candidate (a part
 *  without a drawing on the candidate alone). Everything the item was asked on
 *  is read again; a row that moved is closed Skipped with the reason. */
async function pumpPreviewItem(tdb: any, item: any, agent: string, at: string, failItem: (reason: string) => Promise<void>): Promise<any | null | typeof PUMP_CLOSED> {
  const skipItem = async (reason: string) => {
    await tdb("drawing_template_items").update({ status: "skipped", error: reason.slice(0, 2000), finished_at: at })
      .eq("id", item.id).eq("status", "running");
    return PUMP_CLOSED;
  };
  // Phase 8, Preview the rest: a saved change whose version is still current is drawn as it was put forward (admitSavedChange).
  const change = await admitSavedChange(tdb, await loadSandbox(tdb, item.change_id));
  if (!change) { await failItem("the sandbox no longer exists"); return PUMP_CLOSED; }
  if (change.state !== "put_forward") return await skipItem(PREVIEW_STALE_REASON);
  const asked = item.request || {};
  if ((asked.body_sha256 ?? null) !== (change.body_sha256 ?? null) || (asked.base_version_id ?? null) !== (change.base_version_id ?? null)) {
    return await skipItem(PREVIEW_STALE_REASON);
  }
  // The issue, the patch and the file are read again (the STEP is identified by its bytes, §5.2).
  const scope = await loadPreviewScope(tdb, change);
  const row = (scope.rows as any[]).find((r) => r.key === asked.key);
  if (!row) return await skipItem("The drawing changed after the preview was asked");
  if (row.skip) return await skipItem(row.skip);
  const now: any = scope.fingerprintOf(row);
  if (previewRowState({ status: "queued", request: asked }, now) !== "queued") {
    return await skipItem((asked.cad_sha256 ?? null) !== (now.cad_sha256 ?? null)
      ? "The CAD file changed after the preview was asked" : "The drawing changed after the preview was asked");
  }
  const isBase = scope.isBase;
  // The candidate: a type change is the Base it is on + the sandbox; a Base change is the sandbox + the row's type as it stands.
  const baseOn = isBase ? null : await loadTemplateVersion(tdb, change.base_version_id);
  if (!isBase && !baseOn) { await failItem("the Base version no longer exists"); return PUMP_CLOSED; }
  const rowType = isBase ? scope.typeVersionOf(row.part_type_id) : null;
  const drawing = row.drawing_id ? scope.drawingById.get(row.drawing_id) ?? null : null;
  const comp = scope.compById.get(row.component_id) ?? null;
  // The side the drawing is on now (none for a part without a drawing).
  let onVersion: any = null, onBase: any = null;
  if (row.kind === "drawing") {
    onVersion = await loadTemplateVersion(tdb, row.on_version_id);
    if (!onVersion) return await skipItem(`No template recorded on Issue ${row.issue}`);
    onBase = onVersion.base_version_id ? await loadTemplateVersion(tdb, onVersion.base_version_id) : null;
    if (onVersion.base_version_id && !onBase) { await failItem("the Base version the drawing is on no longer exists"); return PUMP_CLOSED; }
  }
  let spec_patch: string | null = null, patch_sha256: string | null = null;
  if (row.spec_patch_id) {
    const { data: pr } = await tdb("drawing_spec_patches").select("id, patch, patch_sha256").eq("id", row.spec_patch_id).maybeSingle();
    if (!pr) return await skipItem("The drawing changed after the preview was asked");
    spec_patch = canonicalJson(pr.patch);
    patch_sha256 = await canonicalSha(spec_patch);
    if (pr.patch_sha256 && patch_sha256 !== String(pr.patch_sha256).toLowerCase()) { await failItem("the patch does not hash to its stored sha"); return PUMP_CLOSED; }
  }
  const tb = (template: string | null) => (drawing
    ? titleBlock({
      drawing, job: { issue: row.issue }, component: comp, revision: { revision: row.cad_revision }, file: { sha256: row.cad_sha256 }, at, template,
    })
    : { ...PREVIEW_TITLE, title: comp?.name || "Part", ...(row.cad_revision ? { cad_revision: String(row.cad_revision) } : {}), ...(template ? { template } : {}) });
  // A Base change that removes a rule takes a type's override of it along: the
  // row is drawn on the type body Save's fan-out writes (withoutRules, the same
  // helper), so what is saved for the type is what was rendered (§5.4 step 1).
  const rowTypeBody = !isBase || rowType?.body == null ? null : withoutRules(rowType.body,
    (overridesOfRemovedBaseRules(scope.baseCurrent?.body ?? {}, change.body, [{ part_type_id: row.part_type_id, name: "", body: rowType.body }]) as any[])
      .map((o) => o.rule_id)).body;
  const candidateSpec = isBase ? change.body : baseOn.body;
  const candidate = await previewSide(candidateSpec, isBase ? rowTypeBody : change.body, tb(scope.candidateLabel(row)));
  const own = isBase ? candidate.spec_body_sha256 : candidate.type_body_sha256;
  if (own !== change.body_sha256) { await failItem("the sandbox's rules do not hash to their fingerprint"); return PUMP_CLOSED; }
  let before: any = null, beforeCover: string | null = null;
  if (onVersion) {
    const sides: any = versionSides({ version: onVersion, baseVersion: onBase });
    beforeCover = effectiveCover(sides.spec?.style, sides.type);
    const onCat = scope.catByName.get(onVersion.name);
    before = await previewSide(sides.spec, sides.type, tb(templateLine({
      kind: onVersion.kind, level: onCat?.level ?? "legacy", typeName: onCat?.title ?? onVersion.name,
      version: onVersion.version, baseVersion: onBase?.version ?? null,
    })));
  }
  // The 3D cover of each side as drawn (effectiveCover: the Base's style.cover_3d says on or off, a type's cover_3d_face the face
  // when on): the sheet PNGs and the dimension list do not show it (an unnumbered PDF page), so the finish reads it from here.
  const want = {
    before: before ? { spec: before.spec_body_sha256, type: before.type_body_sha256, patch: patch_sha256, cover: beforeCover } : null,
    candidate: { spec: candidate.spec_body_sha256, type: candidate.type_body_sha256, patch: patch_sha256, cover: effectiveCover(candidateSpec?.style, isBase ? rowTypeBody : change.body) },
  };
  const specName = isBase ? scope.sets.base?.spec?.name ?? "flat_panel" : baseOn.name;
  const { data: job, error } = await tdb("drawing_render_jobs").insert({
    mode: "preview", template_item_id: item.id,
    component_id: item.component_id, cad_model_revision_id: item.cad_model_revision_id, cad_file_id: item.cad_file_id,
    spec_version_id: item.spec_version_id, spec: specName, issue: null,
    drawing_id: null, created_drawing: false,
    status: "running", claimed_at: at, claimed_by: agent,
    requested_by: item.requested_by ?? null,
    steps: setRenderStep(newRenderSteps("preview"), "claim", "passed", agent, at),
  }).select("*").maybeSingle();
  if (error || !job) {
    const reason = `the render job could not be created: ${error?.message || "no row"}`;
    if (item.error) { await failItem(reason); return PUMP_CLOSED; }
    await tdb("drawing_template_items").update({ status: "queued", taken_at: null, error: reason.slice(0, 2000) })
      .eq("id", item.id).eq("status", "running");
    return null;
  }
  await tdb("drawing_template_items").update({ job_id: job.id, error: null, request: { ...asked, want } }).eq("id", item.id);
  const closeAs = async (reason: string) => {
    await tdb("drawing_render_jobs").update(renderFailPatch(job.steps, reason, at)).eq("id", job.id).eq("status", "running");
    await failItem(reason);
    return PUMP_CLOSED;
  };
  const { data: stepFile } = await tdb("cad_model_files").select("id, file_name, sha256, storage_path").eq("id", item.cad_file_id).maybeSingle();
  if (!stepFile) return await closeAs("the STEP file no longer exists");
  const { data: signed, error: signErr } = await db.storage.from(DOC_BUCKET).createSignedUrl(stepFile.storage_path, 3600);
  if (signErr || !signed?.signedUrl) return await closeAs(`STEP could not be signed: ${signErr?.message || "no url"}`);
  const [out] = await withRenderJobContext(tdb, [job]);
  return {
    ...out,
    mode: "preview", template_item_id: item.id, purpose: "preview",
    component_id: item.component_id, cad_model_revision_id: item.cad_model_revision_id, cad_file_id: item.cad_file_id,
    step_url: signed.signedUrl, step_file_name: stepFile.file_name,
    step_sha256: item.cad_sha256, cad_sha256: item.cad_sha256,
    spec: specName, spec_patch, patch_sha256,
    before, candidate,
    // The candidate's again at the top, so logs and the checks of an older reader read on.
    spec_body: candidate.spec_body, spec_body_sha256: candidate.spec_body_sha256,
    type_body: candidate.type_body, type_body_sha256: candidate.type_body_sha256,
    title_block: candidate.title_block,
    drawing_id: null, issue: null, png: true,
  };
}

/**
 * Fan a drawing event out to every BOM node the drawing depicts, optionally
 * raising each node's revision. Mirrors recordDocumentRevision: a drawing
 * change IS a change to the parts built from it, and the trail must say so.
 */
async function recordDrawingEvent(
  tdb: any, session: any, drawingId: string, changeType: string, notes: string,
  opts: { bump: boolean; bumpSummary?: string },
): Promise<{ audited: number; bumped: string[] }> {
  const bumped: string[] = [];
  let audited = 0;
  try {
    const { data: links } = await tdb("drawing_components")
      .select("component_id").eq("drawing_id", drawingId);
    const seen = new Set<string>();
    for (const link of links || []) {
      if (seen.has(link.component_id)) continue;
      seen.add(link.component_id);
      if (await writeBomHistory(tdb, session, link.component_id, changeType, notes)) audited++;
      if (opts.bump) {
        try {
          const { data: comp } = await tdb("bom_components").select("name").eq("id", link.component_id).maybeSingle();
          const r = await bumpComponentRevision(tdb, session, link.component_id, opts.bumpSummary || notes);
          bumped.push(`${comp?.name || "part"} ${r.revision}`);
        } catch { /* a failed bump must not lose the revision just uploaded */ }
      }
    }
  } catch { /* auditing must never break the change it describes */ }
  return { audited, bumped };
}

// ---------------------------------------------------------------------------
// Drawing Templates phase 8 (docs/DRAWING_TEMPLATES.md §7, §8): where each
// drawing stands against the rule set it should be on, and the moves that
// follow (Rebase across names, Rebase drafts, Keep on Type changed, To
// sandbox, the carry after a Save). The judgement is drawingTemplateState in
// _shared/render-job-core.mjs; this section loads its rows and writes the
// carry rows, items and jobs.
// ---------------------------------------------------------------------------
const OPEN_RENDER_JOB_STATUSES = ["requested", "running"];
/** The drawing columns a state is read from. */
const TEMPLATE_STATE_DRAWING_COLS = "id, drawing_number, title, owner_component_id, current_revision_id, spec_patch_id, render_spec";
const TEMPLATE_STATE_VERSION_COLS = "id, name, version, kind, base_version_id, change_id";

/**
 * The state of many drawings in one batch of reads (none per drawing): On,
 * the part's type, the target, the effect from the stored preview rows, Type
 * changed, the live head and an open job. → Map drawing id → { state (the
 * drawingTemplateState answer), part_type, issue, head, accepted, on, target,
 * type_current, base_current, own_settings }.
 */
async function loadTemplateStates(tdb: any, drawingsIn: any[]): Promise<Map<string, any>> {
  const out = new Map<string, any>();
  const drawings = (drawingsIn || []).filter((d) => d && d.id);
  if (!drawings.length) return out;
  const ids = drawings.map((d) => d.id);
  const revIds = drawings.map((d) => d.current_revision_id).filter(Boolean);
  const ownerIds = drawings.map((d) => d.owner_component_id).filter(Boolean);
  const acceptedIds = drawings.map((d) => d.spec_patch_id).filter(Boolean);
  // Two reads tolerate a database without 0075 (the Keep columns) and a history table that refuses: they read as none.
  const tolerant = (p: Promise<any[]>) => p.catch(() => [] as any[]);
  const keptRead = tolerant(rowsIn(() => tdb("drawings").select("id, type_kept_at, type_kept_part_type_id"), "id", ids));
  const [revRows, patchRows, acceptedRows, openRows, catRows, compRows, typeRows, keptRows, histRows, itemRows] = await Promise.all([
    rowsIn(() => tdb("drawing_revisions").select("id, drawing_id, revision, status, spec_version_id, render_job_id, source_sha256, created_at"), "id", revIds),
    rowsIn(() => tdb("drawing_spec_patches").select("id, drawing_id, seq, status, spec_version_id, job_id, patch_sha256, origin, created_at"), "drawing_id", ids),
    rowsIn(() => tdb("drawing_spec_patches").select("id, patch"), "id", acceptedIds),
    rowsIn(() => tdb("drawing_render_jobs").select("id, drawing_id, status, mode").in("status", OPEN_RENDER_JOB_STATUSES), "drawing_id", ids),
    allRows(() => tdb("drawing_render_specs").select("name, title, level, part_type_id, current_version_id, portal_owned"), ["name"]),
    rowsIn(() => tdb("bom_components").select("id, part_type_id"), "id", ownerIds),
    allRows(() => tdb("part_types").select("id, key, name")),
    keptRead,
    tolerant(rowsIn(() => tdb("bom_component_history").select("id, component_id, changed_at").eq("change_type", "part_type_changed"), "component_id", ownerIds)),
    rowsIn(() => tdb("drawing_template_items").select("id, drawing_id, change_id, status, request, summary, created_at").eq("purpose", "preview").eq("status", "done"), "drawing_id", ids),
  ]);
  const group = (rows: any[], key: string) => {
    const m = new Map<string, any[]>();
    for (const r of rows) { if (!m.has(r[key])) m.set(r[key], []); m.get(r[key])!.push(r); }
    return m;
  };
  const revById = new Map<string, any>(revRows.map((r) => [r.id, r]));
  const patchesOf = group(patchRows, "drawing_id");
  const acceptedBody = new Map<string, any>(acceptedRows.map((p) => [p.id, p.patch]));
  const openOf = group(openRows, "drawing_id");
  const catByName = new Map<string, any>(catRows.map((c) => [c.name, c]));
  const compById = new Map<string, any>(compRows.map((c) => [c.id, c]));
  const typeById = new Map<string, any>(typeRows.map((t) => [t.id, t]));
  const keptOf = new Map<string, any>(keptRows.map((k) => [k.id, k]));
  const histOf = group(histRows, "component_id");
  const itemsOf = group(itemRows, "drawing_id");
  const baseCat = catRows.find((c) => c.level === "base") ?? null;
  const typeCatOf = new Map<string, any>(catRows.filter((c) => c.level === "type" && c.part_type_id).map((c) => [c.part_type_id, c]));
  // On, in one pass (resolveDrawingOn's order): the issue's pin, a draft's accepted patch, the job's version, the catalogue's.
  const ctx = drawings.map((d) => {
    const revision = d.current_revision_id ? revById.get(d.current_revision_id) ?? null : null;
    const patches = patchesOf.get(d.id) || [];
    const accepted = d.spec_patch_id ? patches.find((p) => p.id === d.spec_patch_id) ?? null : null;
    return { d, revision, patches, accepted };
  });
  // Every job a state may name: the issue's (On's fallback) and any job on the chain (the live head's, read in drawingTemplateState).
  const jobIds = [...ctx.map((c) => c.revision?.render_job_id), ...ctx.flatMap((c) => c.patches.map((p) => p.job_id))].filter(Boolean) as string[];
  const jobRows = await rowsIn(() => tdb("drawing_render_jobs").select("id, spec_version_id, status"), "id", jobIds);
  const jobById = new Map<string, any>(jobRows.map((j) => [j.id, j]));
  const onIdOf = new Map<string, string | null>();
  for (const c of ctx) {
    onIdOf.set(c.d.id, onVersionId({
      revision: c.revision, accepted: c.accepted,
      jobVersionId: c.revision?.render_job_id ? jobById.get(c.revision.render_job_id)?.spec_version_id ?? null : null,
      catalogueVersionId: c.d.render_spec ? catByName.get(c.d.render_spec)?.current_version_id ?? null : null,
    }));
  }
  const versionIds = [...onIdOf.values(), ...catRows.map((c) => c.current_version_id)].filter(Boolean) as string[];
  const versionRows = await rowsIn(() => tdb("drawing_spec_versions").select(TEMPLATE_STATE_VERSION_COLS), "id", versionIds);
  const vById = new Map<string, any>(versionRows.map((v) => [v.id, v]));
  const baseCurrent = baseCat?.current_version_id ? vById.get(baseCat.current_version_id) ?? null : null;
  for (const c of ctx) {
    const d = c.d;
    const onMeta = vById.get(onIdOf.get(d.id) ?? "") ?? null;
    const onCat = onMeta ? catByName.get(onMeta.name) ?? null : null;
    const comp = d.owner_component_id ? compById.get(d.owner_component_id) ?? null : null;
    const pt = comp?.part_type_id ? typeById.get(comp.part_type_id) ?? null : null;
    const typeCat = pt ? typeCatOf.get(pt.id) ?? null : null;
    const typeCurrent = typeCat?.current_version_id ? vById.get(typeCat.current_version_id) ?? null : null;
    const sameNameCurrent = onCat?.current_version_id ? vById.get(onCat.current_version_id) ?? null : null;
    const kept = keptOf.get(d.id);
    const openJob = (openOf.get(d.id) || [])[0] ?? null;
    const onCatalogue = onCat ? {
      ...onCat, type_name: onCat.level === "type" ? typeById.get(onCat.part_type_id)?.name ?? onCat.title ?? null : null,
    } : null;
    const state = drawingTemplateState({
      issue: c.revision ? { id: c.revision.id, revision: c.revision.revision, status: c.revision.status, source_sha256: c.revision.source_sha256 ?? null } : null,
      on: onMeta, onCatalogue, partType: pt ? { id: pt.id, name: pt.name } : null, typeCurrent, typeName: pt?.name ?? null,
      baseCurrent, sameNameCurrent, acceptedSha: c.accepted?.patch_sha256 ?? null,
      previewItems: itemsOf.get(d.id) || [],
      kept: kept?.type_kept_at ? { at: kept.type_kept_at, part_type_id: kept.type_kept_part_type_id ?? null } : null,
      history: comp ? (histOf.get(comp.id) || []) : [],
      openJob, patches: c.patches, accepted: c.accepted, since: c.revision?.created_at ?? null,
    });
    // The head's job, read after the state names the head: its status is the candidate's.
    const headJob = state.head?.job_id ? jobById.get(state.head.job_id) ?? null : null;
    if (state.candidate) state.candidate.status = headJob?.status ?? null;
    const target = state.target ? vById.get(state.target.id) ?? null : null;
    out.set(d.id, {
      state, drawing: d, part_type: pt ? { id: pt.id, name: pt.name, key: pt.key } : null,
      issue: c.revision, head: state.head, accepted: c.accepted, on: onMeta, on_catalogue: onCatalogue, target,
      type_current: typeCurrent, base_current: baseCurrent,
      own_settings: c.accepted ? ownSettingsCount(acceptedBody.get(c.accepted.id) ?? null) : 0,
    });
  }
  return out;
}

/** The state of one drawing by id (getDrawingSpec, the pump, the Keep): null when the drawing is gone. */
async function loadTemplateState(tdb: any, drawingId: string): Promise<any | null> {
  const { data: d } = await tdb("drawings").select(TEMPLATE_STATE_DRAWING_COLS).eq("id", drawingId).maybeSingle();
  if (!d) return null;
  return (await loadTemplateStates(tdb, [d])).get(d.id) ?? null;
}

/** getDrawingSpec's phase 8 keys (§3.2): the part's type, the state, the Base's current version, the own settings,
 *  where a Template step goes (drawingScopeGate, on the live head's version) and the rule names of the job behind the rows. */
async function specGroupFacts(tdb: any, drawingId: string, a: { headVersion: any; issueJob: any; head: any; patches: any[] }): Promise<any> {
  const st = await loadTemplateState(tdb, drawingId);
  let scope_gate: any = drawingScopeGate({ version: null });
  if (a.headVersion) {
    const [{ data: hvPin }, { data: hvCat }] = await Promise.all([
      tdb("drawing_spec_versions").select("id, base_version_id").eq("id", a.headVersion.id).maybeSingle(),
      tdb("drawing_render_specs").select("name, level, portal_owned").eq("name", a.headVersion.name).maybeSingle(),
    ]);
    scope_gate = drawingScopeGate({
      version: { name: a.headVersion.name, kind: a.headVersion.kind, base_version_id: hvPin?.base_version_id ?? null },
      catalogue: hvCat ?? null, partType: st?.part_type ?? null,
    });
  }
  // The rule names: the open head's job when it has rendered, else the issue's job.
  let ruleJob: any = a.issueJob;
  if (a.head?.job_id && ["proposed", "candidate"].includes(a.head.status)) {
    const { data: hj } = await tdb("drawing_render_jobs").select("id, status, result").eq("id", a.head.job_id).maybeSingle();
    if (hj?.status === "done") ruleJob = hj;
  }
  const rule_names: Record<string, string> = {};
  for (const r of Array.isArray(ruleJob?.result?.rules) ? ruleJob.result.rules : []) {
    if (r && typeof r === "object" && r.id && r.name) rule_names[String(r.id)] = String(r.name);
  }
  return {
    part_type: st?.part_type ?? null,
    template_state: st?.state ?? null,
    base: st?.base_current ? { version: st.base_current.version, id: st.base_current.id } : null,
    own_settings: st?.own_settings ?? 0,
    scope_gate, rule_names,
  };
}

/** The model sides of a drawing's part, from its issue job's summary (the edges it was drawn with), else from the part's renders. */
async function drawingSides(tdb: any, drawing: any): Promise<any | null> {
  const job = await currentIssueRenderJob(tdb, drawing);
  return sidesFromEdges(job?.result?.edges) ?? await partSides(tdb, drawing.owner_component_id ?? null);
}

/** A rule set's name in words: "Base", the type's name, or the spec's own name. */
async function ruleSetWords(tdb: any, version: any): Promise<string> {
  if (!version) return "";
  const { data: cat } = await tdb("drawing_render_specs").select("name, title, level, part_type_id").eq("name", version.name).maybeSingle();
  if (cat?.level === "base") return "Base";
  if (cat?.level === "type" && cat.part_type_id) {
    const { data: pt } = await tdb("part_types").select("name").eq("id", cat.part_type_id).maybeSingle();
    return String(pt?.name ?? cat.title ?? version.name);
  }
  return String(version.name);
}

/**
 * The carry of a Rebase (S1, S2), written as one `carry` row on the drawing's
 * chain: the live head's patch on the target's base, less what the target
 * type now says when the target is a type's rule set (stripForType). Used by
 * rebaseDrawingSpec across names, by the rebase pump and by the carry after a
 * Save. → { row, patch, patch_sha256, stripped, from } | { error, status }.
 */
async function writeRebaseCarry(tdb: any, session: any, drawing: any, opts: { target: any; sides?: any | null }): Promise<any> {
  const target = opts.target;
  const patches = await loadSpecPatches(tdb, drawing.id);
  const tail = chainTail(patches);
  const latestSeq = tail ? Number(tail.seq) : 0;
  const { head, version: from } = await resolveLiveHead(tdb, drawing, patches);
  const { data: tgtCat } = await tdb("drawing_render_specs").select("name, level").eq("name", target.name).maybeSingle();
  const full = await loadSpecVersion(tdb, target.id);
  if (!full) return { error: "The target version no longer exists", status: 409 };
  let carried: any = { ...((head ? head.patch : null) || emptyPatch(null)) };
  let stripped: any[] = [];
  if (tgtCat?.level === "type") {
    // Against the composed type body: the type's own rules on the Base it pins (§3.2).
    const { data: pin } = await tdb("drawing_spec_versions").select("id, base_version_id").eq("id", target.id).maybeSingle();
    const pinnedBase = pin?.base_version_id ? await loadSpecVersion(tdb, pin.base_version_id) : null;
    const s: any = stripForType(carried, full.body ?? {}, { sides: opts.sides ?? null, baseBody: pinnedBase?.body ?? null });
    carried = s.patch; stripped = s.stripped;
  }
  const patch = { ...carried, v: 1, base: { name: target.name, version: target.version } };
  const patch_sha256 = await canonicalSha(patch);
  const [fromWords, toWords] = await Promise.all([ruleSetWords(tdb, from), ruleSetWords(tdb, full)]);
  const { data: row, error } = await tdb("drawing_spec_patches").insert({
    drawing_id: drawing.id, seq: latestSeq + 1, parent_id: head?.id ?? null, spec_version_id: target.id,
    patch, patch_sha256, operations: [], origin: "carry",
    prompt: `rebase ${fromWords || from?.name || "?"} v${from?.version ?? "?"} → ${toWords} v${target.version}`,
    status: "proposed", created_by: session?.uid || null,
  }).select(SPEC_PATCH_FIELDS).maybeSingle();
  if (error) {
    if (/duplicate key|unique/i.test(error.message)) return { error: `seq ${latestSeq + 1} was taken meanwhile; reload the drawing`, status: 409, latest_seq: latestSeq };
    return { error: error.message, status: 400 };
  }
  return { row, patch, patch_sha256, stripped, from };
}

/** The refusal words of a Rebase from a drawing's state, or null (R2, R4, R5, R6). */
function rebaseRefusal(st: any): { error: string; status: number } | null {
  const s = st.state;
  if (s.refusal === "per_part_to_type") {
    return { error: `${s.on?.name} is a per-part spec; moving it to ${st.part_type?.name ?? "its type"} is M5 (phase 9)`, status: 409 };
  }
  if (s.rebase_blocked === "job open") return { error: "A render is open on this drawing; wait for it or cancel it", status: 409 };
  if (s.candidate) return { error: `v${s.target?.version ?? "?"} is pending; Keep or Discard it first`, status: 409 };
  if (!s.target) return { error: `${s.on?.label ?? s.on?.name} v${s.on?.version} is the current version; nothing to rebase onto`, status: 409 };
  return null;
}

/** The rows of a Drawings tab (§7, S5): one per drawing, with its state, words and candidate. */
async function templateDrawingRows(tdb: any, drawingIds: string[]): Promise<any[]> {
  if (!drawingIds.length) return [];
  const rows = await rowsIn(() => tdb("drawings").select(TEMPLATE_STATE_DRAWING_COLS), "id", drawingIds);
  const states = await loadTemplateStates(tdb, rows);
  const compIds = [...new Set(rows.map((d) => d.owner_component_id).filter(Boolean))] as string[];
  const comps = await rowsIn(() => tdb("bom_components").select("id, part_number, name"), "id", compIds);
  const compOf = new Map<string, any>(comps.map((c) => [c.id, c]));
  // The candidate's words: the diff of its dimension list against the issue's, for done candidates, at most 20 a load.
  const doneJobs = [...states.values()].map((st) => st.state.candidate).filter((c) => c && c.job_id && c.status === "done").slice(0, 20);
  const words = new Map<string, string | null>();
  if (doneJobs.length) {
    const jobRows = await rowsIn(() => tdb("drawing_render_jobs").select("id, result"), "id", doneJobs.map((c) => c.job_id));
    const jobById = new Map<string, any>(jobRows.map((j) => [j.id, j]));
    for (const st of states.values()) {
      const cand = st.state.candidate;
      if (!cand?.job_id || !jobById.has(cand.job_id)) continue;
      const issueJob = await currentIssueRenderJob(tdb, st.drawing);
      const [a, b] = await Promise.all([loadJobDimensions(issueJob?.result), loadJobDimensions(jobById.get(cand.job_id)?.result)]);
      words.set(cand.job_id, (a.length || b.length) ? describeDiffHead(diffDimensionLists(a, b)) : null);
    }
  }
  return rows.map((d) => {
    const st = states.get(d.id);
    const s = st?.state ?? {};
    const comp = d.owner_component_id ? compOf.get(d.owner_component_id) ?? null : null;
    return {
      drawing_id: d.id, drawing_number: d.drawing_number, title: d.title,
      part: comp ? { id: comp.id, part_number: comp.part_number, name: comp.name } : null,
      issue: st?.issue?.revision ?? null, status: st?.issue?.status ?? null,
      template_label: s.on_words ?? null, state: s.state ?? null, tone: s.tone ?? null, on_words: s.on_words ?? null,
      effect: s.effect ?? null, own_settings: st?.own_settings ?? 0,
      candidate: s.candidate ? { job_id: s.candidate.job_id, status: s.candidate.status, patch_id: s.candidate.patch_id, words: s.candidate.job_id ? words.get(s.candidate.job_id) ?? null : null } : null,
      can_rebase: !!s.can_rebase, rebase_blocked: s.rebase_blocked ?? null,
      type_name: st?.part_type?.name ?? null, part_type_id: st?.part_type?.id ?? null,
      target: s.target ?? null,
    };
  }).sort((a, b) => String(a.drawing_number).localeCompare(String(b.drawing_number), undefined, { numeric: true }));
}

/** The states a Rebase drafts picks (§3.3). */
const REBASE_DRAFT_STATES = ["draft_behind", "draft_available_type", "base_behind", "type_changed"];

/** Why a drawing is not queued by Rebase drafts, or null when it is (§3.3's reasons).
 *  On a type or the Base (`scope`), a released issue (or a drawing with no issue)
 *  that is not behind reads "current", so it is not listed. */
function rebaseDraftSkip(st: any, opts: { scope?: boolean } = {}): string | null {
  const s = st.state;
  if (!st.issue || (st.issue.status || "draft") !== "draft") {
    if (opts.scope && !s.target && s.state !== "type_changed") return "current";
    return "released";
  }
  if (s.state === "per_part") return "per-part spec";
  if (s.rebase_blocked === "job open") return "job open";
  if (s.rebase_blocked === "iteration open" || s.candidate) return "iteration open";
  if (!REBASE_DRAFT_STATES.includes(s.state) || !s.can_rebase || !s.target) return "current";
  return null;
}

/** One rebase item queued for a drawing (§3.3): the head, the target and the issue's CAD, as the pump re-checks them. */
async function queueRebaseItem(tdb: any, session: any, st: any): Promise<{ item_id?: string; reason?: string }> {
  const issueJob = await currentIssueRenderJob(tdb, st.drawing);
  const sha = st.issue?.source_sha256 ?? null;
  if (!issueJob?.component_id || !issueJob.cad_model_revision_id || !issueJob.cad_file_id || !sha) return { reason: "no CAD" };
  const { data: item, error } = await tdb("drawing_template_items").insert({
    purpose: "rebase", drawing_id: st.drawing.id, drawing_revision_id: st.issue.id,
    spec_patch_id: st.head?.id ?? null, patch_sha256: st.head?.patch_sha256 ?? null,
    spec_version_id: st.target.id, change_id: st.target.change_id ?? null,
    part_type_id: st.part_type?.id ?? null,
    component_id: issueJob.component_id, cad_model_revision_id: issueJob.cad_model_revision_id, cad_file_id: issueJob.cad_file_id, cad_sha256: sha,
    request: { on_version_id: st.on?.id ?? null, target_version_id: st.target.id, head_id: st.head?.id ?? null },
    status: "queued", requested_by: session?.uid ?? null, requested_by_label: actorLabel(session),
  }).select("id").maybeSingle();
  if (error || !item) return { reason: error?.message || "not queued" };
  return { item_id: item.id };
}

/**
 * The pump's rebase item (§3.3, D7): the drawing is read again (still a draft
 * on the same issue, the head unchanged, the target still current, no open
 * job), then the carry is written and an ordinary iterate job is inserted, as
 * requestDrawingRender's iterate does; the item is done once the job exists.
 * The job is a real render of the drawing: a later poll hands it out.
 */
async function pumpRebaseItem(tdb: any, item: any, at: string, failItem: (reason: string) => Promise<void>): Promise<null | typeof PUMP_CLOSED> {
  const skip = async (reason: string) => {
    await tdb("drawing_template_items").update({ status: "skipped", error: reason, finished_at: at }).eq("id", item.id).eq("status", "running");
    return PUMP_CLOSED;
  };
  if (!item.drawing_id) { await failItem("the drawing no longer exists"); return PUMP_CLOSED; }
  const st = await loadTemplateState(tdb, item.drawing_id);
  if (!st) { await failItem("the drawing no longer exists"); return PUMP_CLOSED; }
  if (!st.issue || st.issue.id !== item.drawing_revision_id) return await skip("the drawing moved");
  if ((st.issue.status || "draft") !== "draft") return await skip("released");
  if ((st.head?.id ?? null) !== (item.spec_patch_id ?? null) || (st.head?.patch_sha256 ?? null) !== (item.patch_sha256 ?? null)) return await skip("the drawing moved");
  if (st.state.rebase_blocked === "job open") return await skip("job open");
  if (!st.target || st.target.id !== item.spec_version_id) return await skip("target moved");
  if (!st.state.can_rebase) return await skip("the drawing moved");
  const carry = await writeRebaseCarry(tdb, { uid: item.requested_by ?? null }, st.drawing, { target: st.target, sides: await drawingSides(tdb, st.drawing) });
  if ("error" in carry) { await failItem(carry.error); return PUMP_CLOSED; }
  const { data: job, error } = await tdb("drawing_render_jobs").insert({
    component_id: item.component_id, cad_model_revision_id: item.cad_model_revision_id, cad_file_id: item.cad_file_id,
    drawing_id: st.drawing.id, created_drawing: false, spec: st.target.name, issue: st.issue.revision, status: "requested",
    mode: "iterate", spec_version_id: st.target.id, spec_patch_id: carry.row.id, replaces_revision_id: st.issue.id,
    requested_by: item.requested_by ?? null, steps: newRenderSteps("iterate"),
  }).select("id").maybeSingle();
  if (error || !job) {
    // The carry has nothing to render without its job: it goes, as requestDrawingRender's insert-error path does.
    await tdb("drawing_spec_patches").delete().eq("id", carry.row.id).eq("status", "proposed");
    if (/duplicate key|unique/i.test(error?.message ?? "")) return await skip("job open");
    await failItem(error?.message || "The render job was not written");
    return PUMP_CLOSED;
  }
  await tdb("drawing_spec_patches").update({ job_id: job.id }).eq("id", carry.row.id);
  await tdb("drawing_template_items").update({ status: "done", job_id: job.id, spec_patch_id: carry.row.id, finished_at: at, summary: { stripped: carry.stripped } })
    .eq("id", item.id).eq("status", "running");
  // The poll ends here: the iterate job is real work, and the next poll hands it out first.
  return null;
}

/** A saved change admitted by the preview pump as it was put forward (Preview the rest, §3.6): its saved version is still current. */
async function admitSavedChange(tdb: any, change: any): Promise<any | null> {
  if (!change || change.state !== "saved" || !change.saved_version_id) return change;
  const q = tdb("drawing_render_specs").select("current_version_id");
  const { data: cat } = change.level === "base" ? await q.eq("level", "base").maybeSingle() : await q.eq("part_type_id", change.part_type_id).maybeSingle();
  return cat?.current_version_id === change.saved_version_id ? { ...change, state: "put_forward" } : change;
}

/**
 * Preview the rest (S7, §3.6): a saved version that is still current, its
 * not-previewed drawings queued under the change that saved it. No new
 * version; the version's coverage is not rewritten (D8).
 */
async function previewTheRest(tdb: any, session: any, versionId: string): Promise<Response> {
  const { data: version } = await tdb("drawing_spec_versions").select(TEMPLATE_STATE_VERSION_COLS).eq("id", versionId).maybeSingle();
  if (!version) return json({ error: "Version not found" }, 404);
  const { data: cat } = await tdb("drawing_render_specs").select("name, level, part_type_id, current_version_id").eq("name", version.name).maybeSingle();
  if (!cat || cat.current_version_id !== version.id) return json({ error: `v${version.version} is no longer current` }, 409);
  const change = version.change_id ? await loadSandbox(tdb, version.change_id) : null;
  if (!change || change.state !== "saved") return json({ error: `v${version.version} was not saved through a sandbox; nothing to measure it against` }, 409);
  const admitted = await admitSavedChange(tdb, change);
  if (admitted.state !== "put_forward") return json({ error: `v${version.version} is no longer current` }, 409);
  // The drawings that read "not previewed" against this version.
  const scope = await loadPreviewScope(tdb, admitted);
  const drawingIds = [...new Set((scope.rows as any[]).filter((r) => r.kind === "drawing" && r.drawing_id).map((r) => r.drawing_id))] as string[];
  const rows = await rowsIn(() => tdb("drawings").select(TEMPLATE_STATE_DRAWING_COLS), "id", drawingIds);
  const states = await loadTemplateStates(tdb, rows);
  // The version and its fan-out siblings (a Base Save's type versions carry its change_id): the Base change's rows decide for them (§2.2).
  const { data: siblings } = await tdb("drawing_spec_versions").select("id").eq("change_id", version.change_id);
  const targets = new Set<string>([version.id, ...((siblings || []) as any[]).map((v) => v.id)]);
  const only = [...states.values()].filter((st) => targets.has(st.state.target?.id) && st.state.effect === "not_previewed").map((st) => `d:${st.drawing.id}`);
  if (!only.length) return json({ error: "Nothing is left to preview" }, 409);
  let done: any;
  try { done = await queuePreviewItems(tdb, session, admitted, { only, rest: true }); }
  catch (e) { return json({ error: `Preview not queued: ${(e as Error).message}` }, 400); }
  if (!done.queued && !done.skipped) return json({ error: "Nothing is left to preview" }, 409);
  return json({ queued: done.queued, skipped: done.skipped, estimate_seconds: done.estimate_seconds, change_id: change.id, version_id: version.id, rows: only.length });
}

/**
 * The carry after a Save (S12, D9): the sandbox came from a drawing (origin
 * drawing, from_drawing_id); that drawing gets its carry onto the saved
 * version when it is still a draft of this type with nothing open. Not atomic
 * with the Save: the answer says whether it was written and why not.
 */
async function carryAfterSave(tdb: any, session: any, row: any, savedVersionId: string): Promise<any> {
  if (row.origin !== "drawing" || !row.from_drawing_id) return null;
  const out = (written: boolean, reason: string | null) => ({ drawing_id: row.from_drawing_id, written, reason });
  try {
    const st = await loadTemplateState(tdb, row.from_drawing_id);
    if (!st) return out(false, "not of this type");
    if (!st.issue || (st.issue.status || "draft") !== "draft") return out(false, "released");
    // A per-part spec never moves to a type here: that is M5 (phase 9), refused as Rebase refuses it (R6).
    if (st.state.state === "per_part" || st.state.refusal) return out(false, "per-part spec");
    if (row.level !== "base" && st.part_type?.id !== row.part_type_id) return out(false, "not of this type");
    if (st.state.rebase_blocked === "job open") return out(false, "job open");
    if (st.state.rebase_blocked || st.state.candidate) return out(false, "iteration open");
    const target = await loadSpecVersion(tdb, savedVersionId);
    if (!target) return out(false, "not of this type");
    // A Base Save carries the drawing onto its own rule set's new version: the type's (fan-out) or the Base's.
    const goal = row.level === "base" && st.part_type ? (st.type_current ?? target) : target;
    if (st.on?.id === goal.id) return out(false, "current");
    const carry = await writeRebaseCarry(tdb, session, st.drawing, { target: goal, sides: await drawingSides(tdb, st.drawing) });
    if ("error" in carry) return { ...out(false, carry.error), stripped: [] };
    return { ...out(true, null), patch_id: carry.row.id, seq: carry.row.seq, stripped: carry.stripped };
  } catch (e) {
    return out(false, (e as Error).message);
  }
}

/** Whether a part has a type (a typed part's issue needs no spec named). */
async function partHasType(tdb: any, componentId: string): Promise<boolean> {
  const { data } = await tdb("bom_components").select("id, part_type_id").eq("id", componentId).maybeSingle();
  return !!data?.part_type_id;
}

/**
 * The spec a new issue of a part takes (S15): a typed part's type's current
 * version, else the Base; an untyped part sent with `part_type_id` takes that
 * type's. Nothing is written here: the type the untyped part is to get comes
 * back as `assign`, and requestDrawingRender assigns it only once the request
 * has passed every check (assignPartTypeForIssue), so a refused request never
 * types the part. → null (today's rule: an untyped part, a legacy spec named,
 * or the part's own type named, which keeps its refusal) | { spec, assign } | { error, status };
 * `spec` is null where today's rule picks the spec.
 */
async function issueTypeSpec(tdb: any, session: any, organizationId: string, componentId: string, spec: string, partTypeIdIn: unknown): Promise<null | { spec: string | null; assign: string | null } | { error: string; status: number }> {
  const { data: comp } = await tdb("bom_components").select("id, part_type_id").eq("id", componentId).maybeSingle();
  if (!comp) return null;
  let typeId: string | null = comp.part_type_id ?? null;
  const asked = partTypeIdIn == null || partTypeIdIn === "" ? null : String(partTypeIdIn).trim();
  let assign: string | null = null;
  if (!typeId && asked) {
    const refused = await assignPartTypeForIssue(tdb, session, organizationId, componentId, asked, { check: true });
    if (refused) return { error: refused, status: refused === "Part type not found" ? 404 : 409 };
    typeId = asked; assign = asked;
  }
  const keep = assign ? { spec: null, assign } : null; // today's rule picks the spec; the part is still typed
  if (!typeId) return null;
  const { data: pt } = await tdb("part_types").select("id, name").eq("id", typeId).maybeSingle();
  if (!pt) return keep;
  const { data: want } = spec ? await tdb("drawing_render_specs").select("name, level, part_type_id").eq("name", spec).maybeSingle() : { data: null };
  if (want?.level === "legacy") return keep;
  const sets = await loadRuleSets(tdb);
  const own = sets.types.get(pt.id) ?? null;
  if (want?.level === "type") {
    if (want.part_type_id === pt.id) return keep;
    const takes = own?.version ? `${pt.name} v${own.version.version}` : sets.base?.version ? `Base v${sets.base.version.version}` : pt.name;
    return { error: `The part is ${pt.name}; its issue takes ${takes}`, status: 409 };
  }
  if (own?.version && own.spec?.name) return { spec: own.spec.name, assign };
  if (sets.base?.spec?.name) return { spec: sets.base.spec.name, assign };
  return keep;
}

/**
 * Assign a type to an untyped part as setComponentPartType does (S15): the
 * part row, then the history row it is the only record of; the part goes back
 * if the history cannot be written. → null | the refusal.
 */
async function assignPartTypeForIssue(tdb: any, session: any, organizationId: string, componentId: string, partTypeId: string, opts: { check?: boolean } = {}): Promise<string | null> {
  const { data: t } = await tdb("part_types").select("id, name, retired_at, reference_component_id").eq("id", partTypeId).maybeSingle();
  if (!t) return "Part type not found";
  if (t.retired_at) return "Part type is retired";
  const { data: comp } = await tdb("bom_components").select("id, part_number, oem_number, name, description, type, lifecycle_status, part_type_id").eq("id", componentId).maybeSingle();
  const { data: refOf } = await tdb("part_types").select("id, name").eq("reference_component_id", componentId).maybeSingle();
  const decision: any = partTypeChange(comp ?? null, partTypeId, refOf ?? null);
  if (decision.kind === "refused") return decision.reason;
  if (decision.kind === "unchanged" || opts.check) return null;
  const { data: fromType } = decision.from ? await tdb("part_types").select("name").eq("id", decision.from).maybeSingle() : { data: null };
  const { error: uErr } = await tdb("bom_components").update({ part_type_id: partTypeId }).eq("id", componentId);
  if (uErr) return bomRuleError(uErr.message) ?? uErr.message;
  const { error: hErr } = await tdb("bom_component_history").insert({
    organization_id: organizationId, component_id: componentId,
    changed_at: new Date().toISOString(), changed_by: session.uid ?? null,
    change_type: "part_type_changed",
    part_number: comp.part_number, oem_number: comp.oem_number, name: comp.name, description: comp.description,
    type: comp.type, lifecycle_status: comp.lifecycle_status,
    notes: `Part type: ${fromType?.name ?? "none"} → ${t.name}`,
  });
  if (hErr) {
    await tdb("bom_components").update({ part_type_id: decision.from }).eq("id", componentId);
    return "History not written";
  }
  return null;
}

/** promoteDrawingSpecOps with `to: "sandbox"`: the gate decides (drawingScopeGate); a drawing it does not send To sandbox is answered as Promote would be. */
async function promoteToSandboxAt(tdb: any, session: any, a: { drawing: any; version: any; promoted: any[]; kept?: any[]; rejected?: any[]; selection: any; catalogue: any; pin: any }): Promise<Response> {
  const { data: d } = await tdb("drawings").select("id, owner_component_id").eq("id", a.drawing.id).maybeSingle();
  const { data: comp } = d?.owner_component_id ? await tdb("bom_components").select("id, part_type_id").eq("id", d.owner_component_id).maybeSingle() : { data: null };
  const { data: pt } = comp?.part_type_id ? await tdb("part_types").select("id, name").eq("id", comp.part_type_id).maybeSingle() : { data: null };
  const gate: any = drawingScopeGate({
    version: { name: a.version.name, kind: a.version.kind, base_version_id: a.pin?.base_version_id ?? null },
    catalogue: a.catalogue ?? null, partType: pt ?? null,
  });
  if (gate.to !== "sandbox") {
    return json({ error: gate.open ? "This drawing's template takes a Promote, not a sandbox" : gate.reason, code: gate.code ?? null, page: "drawing_templates" }, gate.code === "per_part" ? 400 : 409);
  }
  return await promoteToSandbox(tdb, session, { drawing: a.drawing, version: a.version, promoted: a.promoted, kept: a.kept, rejected: a.rejected, selection: a.selection, partType: gate.type });
}

/**
 * To sandbox (S11, §3.4): a Template step on a typed drawing goes to a
 * sandbox of the part's type, named after the drawing, as rules
 * (legacyToRules, no AI). Nothing is written to the drawing: no patch row,
 * no version, no turn update. A mark and a catch on this drawing's part when
 * one feature is marked and the STEP is still the one the issue was drawn on.
 */
async function promoteToSandbox(tdb: any, session: any, a: {
  drawing: any; version: any; promoted: any[]; kept?: any[]; rejected?: any[]; selection: any; partType: { id: string; name: string };
}): Promise<Response> {
  const { drawing, version, partType } = a;
  const { data: full } = await tdb("drawings").select("id, drawing_number, owner_component_id").eq("id", drawing.id).maybeSingle();
  const componentId = full?.owner_component_id ?? null;
  const sides = await drawingSides(tdb, { ...drawing, owner_component_id: componentId });
  // The ops as today's template-level ops, on an empty patch on the head's base, read into rules.
  const mini = applySpecOps(emptyPatch({ name: version.name, version: version.version }), a.promoted);
  const read: any = legacyToRules(mini.patch, { sides });
  // Every op asked that does not become a rule is said: the template-level ones the
  // check refused, the drawing-level ones (nothing is written to the drawing here),
  // and what legacyToRules does not read. "Stays on the drawing" is not true on this
  // path (no patch row is written), so those entries say what they are not.
  const opWhat = (r: any) => String(r?.op?.op ?? r?.op ?? "operation");
  const not_carried = [
    ...[...(a.rejected || []), ...(mini.rejected || [])].map((r: any) => ({ what: opWhat(r), why: String(r.error ?? r.reason ?? "not applied") })),
    ...(a.kept || []).map((op: any) => ({ what: String(op?.op ?? "operation"), why: "drawing-level; not a rule" })),
    ...((read.dropped || []) as any[]).map((d: any) => ({ what: String(d.what ?? d.from ?? "entry"),
      why: d.why === "stays on the drawing" ? `not a rule of ${partType.name}` : String(d.why ?? "not a rule") })),
  ];
  const ruleOps = (read.ops as any[]) || [];
  if (!ruleOps.length) return json({ error: `Nothing here can be a rule of ${partType.name}`, not_carried }, 422);
  // The newest open sandbox this drawing started on the type, else a new one named after the drawing.
  const { data: mine } = await tdb("drawing_template_changes").select(TEMPLATE_CHANGE_FIELDS)
    .eq("part_type_id", partType.id).eq("origin", "drawing").eq("from_drawing_id", drawing.id).eq("state", "sandbox")
    .order("created_at", { ascending: false }).limit(1);
  let row: any = ((mine || []) as any[])[0] ?? null;
  let created = false;
  if (!row) {
    const typeCurrent = await loadTypeVersion(tdb, partType.id);
    const start = typeCurrent ? normaliseRuleBody(typeCurrent.body) : emptyRuleBody();
    const baseNow = await loadBaseRow(tdb);
    const name = String(full?.drawing_number ?? drawing.drawing_number ?? "From a drawing").slice(0, 80);
    const { data: ins, error } = await tdb("drawing_template_changes").insert({
      level: "type", part_type_id: partType.id, name, started_from_version_id: typeCurrent?.id ?? null, base_version_id: baseNow?.spec?.current_version_id ?? null,
      start_body: start, operations: [], body: start, body_sha256: await canonicalSha(start),
      origin: "drawing", from_drawing_id: drawing.id, seed_label: name, state: "sandbox", rev: 1, try_component_ids: [],
      created_by: session.uid ?? null, created_by_label: actorLabel(session),
    }).select(TEMPLATE_CHANGE_FIELDS).maybeSingle();
    if (error || !ins) return json({ error: error?.message || "Sandbox not created" }, 400);
    row = ins; created = true;
  }
  // A rule the sandbox already holds (the same content gives the same id) is not added twice.
  const have = new Set(((normaliseRuleBody(row.body).rules || []) as any[]).map((r) => r.id));
  const ops = ruleOps.filter((op) => !(op.op === "add_rule" && have.has(op.rule.id)));
  const prior = Array.isArray(row.operations) ? row.operations : [];
  if (prior.length + ops.length > SANDBOX_MAX_OPS) return json({ error: `At most ${SANDBOX_MAX_OPS} changes in one sandbox` }, 400);
  let next = row;
  if (ops.length) {
    const applied: any = applyRuleOps(row.body, ops);
    if (!applied.ok) return json({ error: (applied.errors as any[]).map((e) => e.error).join("; "), not_carried }, 400);
    next = await writeSandbox(tdb, row, { operations: [...prior, ...ops], body: applied.body, body_sha256: await canonicalSha(applied.body) });
    if (!next) return sandboxConflict(await loadSandbox(tdb, row.id));
    // A change from a drawing is a hand edit of the sandbox: its open Ask thread is closed (ASK_THREAD §7).
    await closeSandboxThread(tdb, next.id, "moved", SANDBOX_MOVED_WORDS.rev);
  }
  const ruleWords = (rule: any) => { const w: any = describeRule(rule) || {}; return [w.name || rule.name, w.takes, w.measured].filter(Boolean).join(" · "); };
  const rules = ruleOps.filter((op) => op.op === "add_rule").map((op) => ({ id: op.rule.id, words: ruleWords(op.rule) }));
  const bands = ruleOps.filter((op) => op.op === "set_edge_band").map((op) => ({ id: null, words: `Edge band on the ${op.edge} edge: ${op.text}` }));
  // The mark and the catch: one feature marked, on the STEP the issue was drawn on, still the part's released one.
  let catchOut: any = null, catch_refused: string | null = null;
  const entities: any[] = Array.isArray(a.selection?.entities) ? a.selection.entities : [];
  const features = [...new Set(entities.map((e) => String(e?.feature ?? "")).filter(Boolean))];
  if (features.length === 1 && componentId && rules.length) {
    const issueJob = await currentIssueRenderJob(tdb, { ...drawing, owner_component_id: componentId });
    const drawnSha = String(issueJob?.result?.source_sha256 ?? issueJob?.source_sha256 ?? "").toLowerCase() || null;
    const { data: issueRev } = drawing.current_revision_id ? await tdb("drawing_revisions").select("source_sha256").eq("id", drawing.current_revision_id).maybeSingle() : { data: null };
    const issueSha = String(issueRev?.source_sha256 ?? drawnSha ?? "").toLowerCase() || null;
    const parts = await loadSandboxParts(tdb, { id: partType.id, reference: null }, [componentId]);
    const part = parts.find((p) => p.component_id === componentId) ?? null;
    if (!part?.cad_sha256 || !issueSha || String(part.cad_sha256).toLowerCase() !== issueSha) {
      catch_refused = "The STEP changed since this issue was drawn";
    } else {
      const { error: mErr } = await tdb("drawing_template_marks").insert({
        change_id: next.id, rule_id: rules[0].id, component_id: componentId, cad_sha256: issueSha, hole_id: features[0].slice(0, 40),
        description: null, paper: a.selection?.sheet != null ? { sheet: Number(a.selection.sheet) } : null, created_by: session.uid ?? null,
      });
      if (!mErr) {
        const all = await loadSandboxParts(tdb, { id: partType.id, reference: null }, []);
        const catchParts = all.filter((p) => p.cad_sha256 && p.cad_file_id && p.cad_model_revision_id);
        if (catchParts.length) {
          await queueFeatureItems(tdb, session, catchParts);
          const at = new Date().toISOString();
          await cancelQueuedCatches(tdb, next.id, false, at);
          const { data: item } = await tdb("drawing_template_items").insert({
            purpose: "catch", part_type_id: partType.id, change_id: next.id,
            parts: catchParts.map((p) => ({ component_id: p.component_id, cad_model_revision_id: p.cad_model_revision_id, cad_file_id: p.cad_file_id, cad_sha256: p.cad_sha256 })),
            request: { body_sha256: next.body_sha256 ?? null, mark: { component_id: componentId, hole_id: features[0].slice(0, 40) } },
            status: "queued", requested_by: session.uid ?? null, requested_by_label: actorLabel(session),
          }).select("id").maybeSingle();
          if (item) catchOut = { item_id: item.id };
        }
      }
    }
  }
  return json({
    to: "sandbox", change_id: next.id, sandbox: { id: next.id, name: next.name, created, rev: next.rev }, part_type_id: partType.id,
    rules: [...rules, ...bands], not_carried, catch: catchOut, catch_refused,
  });
}

/**
 * Decide what a copy clones and what it reuses (PROP-059).
 *
 * Cloned: the root only.
 * Shared: every other descendant, including sub-assemblies.
 * Replaced: nodes explicitly listed in subs (substitution map).
 *
 * Only the root is cloned because a copy is typically a variant: same
 * structure, one or two parts swapped. Sub-assemblies that the user did not
 * touch should be re-linked, not duplicated — a copy of "Complete Drawer Set -
 * Grey Handle" and the original "- White Handle" should both point to the same
 * "Prepared Drawer Set Excluding Front". Use substitutions (subs) to swap
 * specific children; everything else is shared.
 *
 * The execution code maps shared nodes to themselves (idMap[id] = id), so
 * recreated edges from the new root automatically point at the originals.
 *
 * Deliberately annotation-free plain JavaScript so tests/copy-assembly.test.mjs
 * can lift and run it against real tree shapes rather than pattern-match it.
 */
function planAssemblyCopy(rootId, childrenOf, visited, subs) {
  subs = subs || {};
  const clones = new Set([rootId]);
  const shared = [];
  const replaced = [];
  for (const id of visited) {
    if (id === rootId) continue;
    if (subs[id]) { replaced.push(id); continue; }
    shared.push(id);
  }
  // Only edges whose PARENT is cloned are recreated. Edges under shared nodes
  // already exist there; recreating them would duplicate the original's structure.
  let edgeCount = 0;
  for (const id of clones) edgeCount += (childrenOf[id] || []).length;
  return { clones, shared, replaced, edgeCount };
}

/**
 * Clone one bom_components row: new part number, "- copy" name unless one is
 * given, spec record carried across, fresh revision A, audited.
 *
 * Extracted for PROP-059 so a deep assembly copy produces components
 * indistinguishable from ones made by the single-node ⧉ — two clone paths
 * would drift, and the one that drifted would be the rarely-used one.
 */
async function cloneComponentRow(tdb: any, session: any, srcId: string, nameOverride?: string) {
  const { data: src } = await tdb("bom_components")
    .select("part_number, oem_number, name, description, type, unit_of_measure, notes, make_or_buy, category_id, attributes")
    .eq("id", srcId).maybeSingle();
  if (!src) return { error: "Component not found" };

  // Always a fresh number: part_number is unique per org and is the thing
  // people scan for, so a copy must never be mistakable for the original.
  const part_number = newPartNumber();
  const name = String(nameOverride && nameOverride.trim() ? nameOverride.trim() : `${src.name} - copy`).slice(0, 255);

  const { data: comp, error: ce } = await tdb("bom_components").insert({
    part_number, name, type: src.type,
    oem_number: src.oem_number, description: src.description,
    unit_of_measure: src.unit_of_measure, notes: src.notes,
    make_or_buy: src.make_or_buy, category_id: src.category_id, attributes: src.attributes ?? null,
    lifecycle_status: "active",
    created_by: session?.uid || null,
  }).select("id").maybeSingle();
  if (ce || !comp) return { error: ce?.message ?? "Copy failed" };

  const { data: ver, error: ve } = await tdb("bom_component_versions").insert({
    component_id: comp.id, revision: "A",
    spec_summary: `Initial revision — copied from ${src.part_number}`,
    is_current: true, created_by: session?.uid || null,
  }).select("id").maybeSingle();
  if (ve || !ver) return { error: ve?.message ?? "Version insert returned no data" };

  // The whole point of the feature: carry the spec record across.
  const { data: meta } = await tdb("component_metadata").select("*").eq("component_id", srcId).maybeSingle();
  if (meta) {
    const copy: Record<string, unknown> = { ...meta };
    delete copy.id; delete copy.component_id; delete copy.organization_id;
    delete copy.created_at; delete copy.updated_at;
    try { await tdb("component_metadata").insert({ ...copy, component_id: comp.id }); }
    catch { /* non-fatal: the component exists, specs can be re-entered */ }
  }

  try {
    await tdb("bom_component_history").insert({
      component_id: comp.id, changed_at: new Date().toISOString(),
      changed_by: session?.uid || null, change_type: "created",
      part_number, oem_number: src.oem_number, name,
      description: src.description, type: src.type, lifecycle_status: "active",
      notes: `Copied from ${src.name} (${src.part_number})`,
    });
  } catch { /* non-fatal */ }

  return { id: comp.id as string, part_number, name, type: src.type as string };
}

// ---- request handler -------------------------------------------------------
// A named handler, so getComponentSummary can run the card's reads through it
// in the same invocation (each one passes every gate as if it came on its own).
const handleRequest = async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  if (!TOKEN_SECRET) return json({ error: "Server not configured (TOKEN_SECRET missing)" }, 500);

  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const action = String(body.action || "");

  // Health: no session, no database, no work. Exists so cold-start and gateway
  // latency can be measured on their own — if this is slow, nothing downstream
  // of it is the explanation. Deliberately ahead of the auth gate.
  const timer = startTimer("portal-api", action);
  if (action === "health") {
    timer.done(200);
    return json({ ok: true, fn: "portal-api", ts: Date.now() });
  }

  // Outer safety net: catch any uncaught exception inside an action handler and
  // return it as a CORS-compliant JSON error so the browser never sees a raw 500.
  try {

  // --- login: password -> token -------------------------------------------
  if (action === "login") {
    const role = body.role === "rushroom" || body.role === "supplier" ? body.role : null;
    // The shared supplier password is retired (docs/SUPPLIER_PORTAL.md §2): a
    // supplier signs in with a personal account linked to its company.
    if (role === "supplier") return json({ error: "Supplier access is by personal account." }, 403);
    const expected = role ? PW_HASH[role] : undefined;
    if (!role || !expected) return json({ error: "Unknown role" }, 400);
    const got = await sha256Hex(String(body.password ?? ""));
    if (!eq(got, expected)) return json({ error: "Incorrect password" }, 401);
    // The shared Rushroom password is the bootstrap admin; supplier is limited.
    // Bootstrap logins belong to the seed organization (Stage 1).
    return json({ token: await issueSession({ role, admin: role === "rushroom", org: RUSHROOM_ORG_ID }), role, admin: role === "rushroom", organization_id: RUSHROOM_ORG_ID });
  }

  // --- login: individual email + password ---------------------------------
  if (action === "loginUser") {
    const email = String(body.email ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");
    if (!emailOk(email) || !password) return json({ error: "Enter your email and password." }, 400);
    const { data: u } = await db.from("users").select("*").eq("email", email).maybeSingle();
    const bad = json({ error: "Incorrect email or password." }, 401); // generic — no user enumeration
    if (!u || !(await verifyPassword(password, u.password ?? null))) return bad;
    if (!u.email_verified) return json({ error: "Please verify your email first — check your inbox for the link." }, 403);
    if (u.status !== "approved") {
      const msg = (u.status === "rejected" || u.status === "disabled")
        ? "Your account isn't active. Please contact the administrator."
        : "Your account is awaiting administrator approval.";
      return json({ error: msg }, 403);
    }
    // Stage 5: second factor. Only enforced for accounts that enrolled in MFA,
    // so existing users are unaffected. A missing code signals the UI to prompt.
    if (u.mfa_enabled) {
      const code = String(body.mfaCode ?? "").trim();
      if (!code) return json({ error: "Enter your authenticator code.", code: "mfa_required" }, 401);
      if (!(await totpVerify(u.mfa_secret ?? "", code))) return json({ error: "That authenticator code isn't valid.", code: "mfa_invalid" }, 401);
    }
    const assigned = String(u.role || u.requested_role || "supplier");
    const tier = roleTier(assigned);
    const admin = assigned === "admin";
    // Stage 1: resolve the user's active organization membership so the session
    // is tenant-aware. Wrapped in try/catch so login still works before the
    // memberships table exists (falls back to the seed org — backward compatible).
    let orgId = RUSHROOM_ORG_ID, orgName = "", mRole = membershipRoleFor(assigned);
    try {
      const { data: ms } = await db.from("memberships")
        .select("organization_id, role, organizations(name)")
        .eq("user_id", u.id).eq("status", "active").order("created_at").limit(1);
      const m = ms && ms[0];
      if (m && m.organization_id) { orgId = m.organization_id; mRole = m.role || mRole; orgName = (m as any).organizations?.name || ""; }
    } catch { /* memberships not set up yet → default org */ }
    // Supplier portal (docs/SUPPLIER_PORTAL.md §2): a supplier user belongs to a
    // company, and the session carries it as sid. The company decides the
    // tenant — its organization_id wins over the membership lookup above, so a
    // supplier never lands in the wrong org through a missing membership.
    let supplier: { id: string; name: string } | null = null;
    if (assigned === "supplier") {
      const sid = (u as any).supplier_id as string | null;
      if (!sid) return supplierNotLinked();
      const { data: s } = await db.from("suppliers").select("id, name, status, organization_id").eq("id", sid).maybeSingle();
      if (!s) return supplierNotLinked();
      if (s.status !== "active") return json({ error: "Your supplier account is inactive. Contact Rushroom." }, 403);
      orgId = s.organization_id;
      supplier = { id: s.id, name: s.name };
    }
    const payload: Record<string, unknown> = { role: tier, admin, uid: u.id, email: u.email, urole: assigned, org: orgId, mrole: mRole };
    if (supplier) payload.sid = supplier.id;
    const token = await issueSession(payload);
    return json({ token, role: tier, admin, urole: assigned, name: u.name, organization_id: orgId, organization_name: orgName, supplier });
  }

  // --- public: request a password-reset / set-password link ---------------
  if (action === "requestPasswordReset") {
    const email = String(body.email ?? "").trim().toLowerCase();
    if (emailOk(email)) {
      const { data: u } = await db.from("users").select("id,name,email,role").eq("email", email).maybeSingle();
      if (u) { const url = await resetLinkFor(u.id, (u as any).role === "supplier" ? "supplier" : null); await sendPasswordEmail(u.email, u.name, url); }
    }
    // Generic — never reveal whether the email is registered.
    return json({ ok: true, message: "If that email is registered, a password-reset link has been sent." });
  }

  // --- public: set a new password from a signed link ----------------------
  if (action === "setPassword") {
    const data = await readSigned(String(body.token ?? ""));
    const now = Math.floor(Date.now() / 1000);
    if (!data || data.purpose !== "setpw" || (typeof data.exp === "number" && data.exp < now)) {
      return json({ error: "This link is invalid or has expired. Request a new one." }, 400);
    }
    const password = String(body.password ?? "");
    if (password.length < 8) return json({ error: "Choose a password of at least 8 characters." }, 400);
    // An invitation is single-use: once a password exists, the week-long link
    // is dead and the way back in is "Forgot password?" (a one-hour link).
    if (data.invite === true) {
      const { data: u } = await db.from("users").select("password").eq("id", data.uid).maybeSingle();
      if (!u) return json({ error: "This link is invalid or has expired. Request a new one." }, 400);
      if (u.password) return json({ error: "This invitation has already been used. Use “Forgot password?” on the sign-in page to get a new link." }, 400);
    }
    const hash = await hashPassword(password);
    // Receiving the emailed link also proves the address, so confirm it.
    const { error } = await db.from("users").update({ password: hash, email_verified: true, updated_at: new Date().toISOString() }).eq("id", data.uid);
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }

  // --- public: self-registration (creates a pending user + emails a link) --
  if (action === "registerUser") {
    const name = String(body.name ?? "").trim().slice(0, 120);
    const email = String(body.email ?? "").trim().toLowerCase().slice(0, 200);
    const phone = String(body.phone ?? "").trim().slice(0, 40);
    const whatsapp = String(body.whatsapp ?? "").trim().slice(0, 40);
    const requested_role = USER_ROLES.includes(String(body.role)) ? String(body.role) : "supplier";
    const password = String(body.password ?? "");
    if (!name || !emailOk(email)) return json({ error: "Please provide your name and a valid email address." }, 400);
    const { data: existing } = await db.from("users").select("id,status").eq("email", email).maybeSingle();
    let uid = existing?.id as string | undefined;
    if (existing) {
      // Refresh contact details only. Never touch the password or status of an
      // existing account from a public request (prevents account takeover).
      await db.from("users").update({ name, phone, whatsapp, requested_role, updated_at: new Date().toISOString() }).eq("id", uid);
    } else {
      if (password.length < 8) return json({ error: "Choose a password of at least 8 characters." }, 400);
      const password_hash = await hashPassword(password);
      const { data: inserted, error } = await db.from("users")
        .insert({ name, email, phone, whatsapp, requested_role, password: password_hash }).select("id").maybeSingle();
      if (error) return json({ error: (/does not exist|schema cache|Could not find the table/i.test(error.message)) ? "The users table isn't set up yet — run the account SQL first." : error.message }, 500);
      uid = inserted?.id;
    }
    if (uid) { const url = await verifyLinkFor(uid); await sendVerificationEmail(email, name, url); }
    // Generic response — never leak whether the email already existed or the link itself.
    return json({ ok: true, message: "Thanks! If your details are valid, a verification link has been sent to your email. An administrator will review your access." });
  }

  // --- public: verify an email from the link ------------------------------
  if (action === "verifyUser") {
    const data = await readSigned(String(body.token ?? ""));
    const now = Math.floor(Date.now() / 1000);
    if (!data || data.purpose !== "verify" || (typeof data.exp === "number" && data.exp < now)) {
      return json({ error: "This verification link is invalid or has expired." }, 400);
    }
    const { data: u } = await db.from("users").select("id,email,name,status").eq("id", data.uid).maybeSingle();
    if (!u) return json({ error: "We couldn't find this registration." }, 404);
    const status = u.status === "pending" ? "verified" : u.status;
    await db.from("users").update({ email_verified: true, status, updated_at: new Date().toISOString() }).eq("id", u.id);
    return json({ ok: true, name: u.name, email: u.email });
  }

  // --- Stage 4: billing webhook (provider callback; no session) -----------
  // Provider-agnostic: a billing system posts { secret, organizationId, plan?,
  // status? } to move a tenant between plans/statuses. Guarded by a shared
  // secret; disabled entirely when BILLING_WEBHOOK_SECRET is unset.
  if (action === "billingWebhook") {
    const secret = Deno.env.get("BILLING_WEBHOOK_SECRET");
    if (!secret) return json({ error: "Billing webhook is not configured." }, 404);
    if (String(body.secret ?? "") !== secret) return json({ error: "Forbidden" }, 403);
    const orgId = String(body.organizationId ?? "");
    if (!orgId) return json({ error: "organizationId required" }, 400);
    const patch: Record<string, unknown> = {};
    if (body.plan !== undefined) { if (!PLAN_IDS.includes(String(body.plan))) return json({ error: "Unknown plan" }, 400); patch.plan = String(body.plan); }
    if (body.status !== undefined) { if (!["trial", "active", "past_due", "suspended", "cancelled"].includes(String(body.status))) return json({ error: "Invalid status" }, 400); patch.status = String(body.status); }
    if (!Object.keys(patch).length) return json({ error: "Nothing to update" }, 400);
    const { error } = await db.from("organizations").update(patch).eq("id", orgId);
    if (error) return json({ error: error.message }, 500);
    await db.from("platform_audit").insert({ actor_email: "billing_webhook", action: "billing_update", target_organization_id: orgId, detail: patch });
    return json({ ok: true });
  }

  // --- Operations → PIM planner BOM resolver (service authentication only) --
  // This is intentionally ahead of browser session authentication. The caller
  // may submit derived planner requirements only; PIM neither receives nor
  // stores cart/customer/order data, and always resolves the seed Rushroom org.
  if (action === "resolvePlannerBom") {
    const refusal = operationsServiceRefusal(req, "Planner BOM resolver is not configured");
    if (refusal) return refusal;
    const allowedKeys = new Set(["action", "contract_version", "requirements", "include_assembly_tree", "cost_currency"]);
    if (Object.keys(body).some((key) => !allowedKeys.has(key))) return json({ error: "Resolver accepts only contract_version and derived requirements" }, 400);
    if (body.include_assembly_tree !== undefined && typeof body.include_assembly_tree !== "boolean") return json({ error: "include_assembly_tree must be a boolean when provided" }, 400);
    // v2 (Order Operations' item 0039): operations on each node, and stocked
    // pre-assemblies kept whole. v3 (its item 0076): v2 plus each BOM entry's
    // unit cost in cost_currency. v4 (0085, docs/PLANNER_MAPPINGS.md
    // "Variants"): v3 plus base-key mappings, family links picked from the
    // key's colour and handle, and missing_variant. v1 is answered as before.
    if (![1, 2, 3, 4].includes(body.contract_version) || !Array.isArray(body.requirements) || body.requirements.length === 0 || body.requirements.length > PLANNER_RESOLVER_MAX_REQUIREMENTS) {
      return json({ error: `contract_version 1, 2, 3 or 4 and between 1 and ${PLANNER_RESOLVER_MAX_REQUIREMENTS} requirements are required` }, 400);
    }
    const contractVersion = body.contract_version;
    if (contractVersion >= 3 ? !COST_CURRENCIES.includes(body.cost_currency) : body.cost_currency !== undefined) {
      return json({ error: `contract_version 3 and 4 need cost_currency (${COST_CURRENCIES.join(", ")}); earlier versions take none` }, 400);
    }

    const requirements: Array<{ source_type: string; source_key: string; quantity: number }> = [];
    const seenRequirements = new Set<string>();
    for (const requirement of body.requirements) {
      const source_type = String(requirement?.source_type ?? "");
      const source_key = plannerSourceKey(requirement?.source_key);
      const quantity = requirement?.quantity;
      if (!PLANNER_SOURCE_TYPES.includes(source_type) || !plannerKeyValid(source_key) || typeof quantity !== "number" || !Number.isFinite(quantity) || quantity <= 0) {
        return json({ error: "Every requirement needs a valid source_type, source_key, and positive finite numeric quantity" }, 400);
      }
      const identity = `${source_type}:${source_key}`;
      if (seenRequirements.has(identity)) return json({ error: `Duplicate planner requirement: ${identity}` }, 400);
      seenRequirements.add(identity); requirements.push({ source_type, source_key, quantity });
    }

    const resolverTdb = makeTdb(RUSHROOM_ORG_ID);
    // Storefront-only keys (0082) build nothing: they are left out before
    // resolving, so they are neither a BOM line nor a gap. Order Operations
    // strips them from new order lines too; this covers older lines and a
    // copy of the marks that is a few minutes old.
    const onlyRes = await resolverTdb("planner_catalog_entries").select("source_type, source_key").eq("storefront_only", true);
    if (onlyRes.error) return json({ error: "PIM resolver data is unavailable" }, 502);
    const { kept: buildable } = withoutStorefrontOnly(requirements, onlyRes.data || []);
    if (!buildable.length) return json({ error: "Every requirement is a storefront-only key; there is nothing to resolve" }, 422);
    requirements.splice(0, requirements.length, ...buildable);
    const [mappingRes, componentRes, edgeRes] = await Promise.all([
      resolverTdb("planner_mappings").select("id, source_type, source_key, match, target_component_id, quantity_rule, fixed_quantity, mapping_revision").eq("is_active", true),
      resolverTdb("bom_components").select("id, part_number, name, type, unit_of_measure, lifecycle_status, is_stocked, attributes, variant_of_id"),
      // PROP-067/068: In-the-box children come with their parent's order line,
      // never on their own — skipping them keeps that item a leaf, one pick line.
      // A family link (0085) has child_group_id and slot_sources instead of child_id.
      resolverTdb("bom_edges").select("parent_id, child_id, child_group_id, slot_sources, variant_condition, quantity, fitting_stage").is("effective_to", null).eq("is_reference", false).order("parent_id").order("child_id"),
    ]);
    if (mappingRes.error || componentRes.error || edgeRes.error) return json({ error: "PIM resolver data is unavailable" }, 502);
    // Plain part-to-part links: what every earlier helper walks.
    const partEdges = (edgeRes.data || []).filter((edge: any) => edge.child_id);
    let families: any[] = [];
    let handleTypes: string[] | undefined;
    if (contractVersion >= 4) {
      const [groupRes, memberRes, handleRes] = await Promise.all([
        resolverTdb("component_variant_groups").select("id, name, attributes"),
        resolverTdb("component_variant_members").select("group_id, component_id"),
        resolverTdb("variant_attributes").select("key, variant_attribute_values(value)").eq("key", "handle_type"),
      ]);
      if (groupRes.error || memberRes.error || handleRes.error) return json({ error: "PIM variant data is unavailable" }, 502);
      const componentOf = new Map((componentRes.data || []).map((c: any) => [c.id, c]));
      families = (groupRes.data || []).map((group: any) => ({
        id: group.id, name: group.name, attributes: group.attributes || [],
        // A retired member is never picked: its combination is a missing_variant.
        members: (memberRes.data || [])
          .filter((m: any) => m.group_id === group.id)
          .map((m: any) => componentOf.get(m.component_id))
          .filter((c: any) => c && !["inactive", "replaced"].includes(c.lifecycle_status))
          .map((c: any) => ({ component_id: c.id, attributes: c.attributes || {} })),
      }));
      const values = (handleRes.data?.[0]?.variant_attribute_values || []).map((v: any) => v.value);
      if (values.length) handleTypes = values;
    }
    if ((edgeRes.data || []).length > PLANNER_RESOLVER_MAX_EXPANSIONS) return json({ error: "PIM BOM graph exceeds resolver traversal limit" }, 422);

    let preAssemblyIds = new Set<string>();
    const operationsByComponent = new Map<string, unknown[]>();
    if (contractVersion >= 2) {
      // Family links go in too: they mark a generic assembly, never built ahead.
      preAssemblyIds = new Set(preAssemblyEligibility({ components: componentRes.data || [], edges: edgeRes.data || [] }).keys());
      const opsRes = await resolverTdb("component_routing_steps")
        .select("id, component_id, step_number, operation_type, stage, instruction_text, variant_condition, drawing_id")
        .is("family_id", null).order("component_id").order("step_number");
      if (opsRes.error) return json({ error: "PIM operations data is unavailable" }, 502);
      const drawings = await operationDrawings(resolverTdb, opsRes.data || []);
      const componentOf = new Map((componentRes.data || []).map((c: any) => [c.id, c]));
      for (const op of opsRes.data || []) {
        const part = componentOf.get(op.component_id);
        const list = operationsByComponent.get(op.component_id) || [];
        list.push({
          id: op.id, operation_type: op.operation_type, stage: op.stage ?? null, instruction_text: op.instruction_text,
          condition: op.variant_condition ?? null,
          drawing: op.drawing_id ? drawings.get(op.drawing_id) ?? null : null,
          pim_component_id: op.component_id, part_number: part?.part_number ?? null, component_name: part?.name ?? "",
        });
        operationsByComponent.set(op.component_id, list);
      }
    }

    const resolution = resolvePlannerGraph({
      requirements, mappings: mappingRes.data || [], components: componentRes.data || [], edges: edgeRes.data || [],
      maxDepth: PLANNER_RESOLVER_MAX_DEPTH, maxExpansions: PLANNER_RESOLVER_MAX_EXPANSIONS,
      contractVersion, preAssemblyIds, operationsByComponent, families, handleTypes,
    });
    const { assembly_tree, _slot_edges, ...response } = resolution as any;
    if (contractVersion >= 3) {
      // Unit cost per entry, as the BOM cost view computes it, at today's rates.
      // v4: the members picked for family links count as the links they stood for.
      const today = new Date().toISOString().slice(0, 10);
      const costEdges = [...partEdges, ...(_slot_edges || [])];
      const costed = componentsBelow(response.bom_entries, costEdges);
      const [costRes, rateRes] = await Promise.all([
        costed.length
          ? resolverTdb("component_costs").select("component_id, kind, unit_cost, unit_currency, transport_pct, customs_pct").in("component_id", costed)
          : Promise.resolve({ data: [], error: null }),
        resolverTdb("currency_rates").select("currency, valid_on, rate_to_sek").lte("valid_on", today),
      ]);
      if (costRes.error || rateRes.error) return json({ error: "PIM cost data is unavailable" }, 502);
      const unitCosts = bomEntryUnitCosts({
        entries: response.bom_entries, edges: costEdges, costs: costRes.data || [],
        rates: latestRates(rateRes.data || [], today), currency: body.cost_currency, maxDepth: PLANNER_RESOLVER_MAX_DEPTH,
      });
      response.bom_entries = response.bom_entries.map((entry: any) => ({ ...entry, unit_cost: unitCosts.get(entry.pim_component_id) ?? null }));
    }
    return json({
      ...response,
      ...(body.include_assembly_tree ? { assembly_tree } : {}),
      resolved_at: resolution.status === "resolved" ? new Date().toISOString() : null,
    });
  }

  // --- Operations → PIM single-article lookup (service authentication only) --
  // Order Operations' receiving looks up one article number at a time (contract
  // v1, docs/PLANNER_MAPPINGS.md). Same key and seed org as the resolver above;
  // nothing about the caller's deliveries or orders is sent or stored here.
  if (action === "lookupArticle") {
    const refusal = operationsServiceRefusal(req, "Article lookup is not configured");
    if (refusal) return refusal;
    const allowedKeys = new Set(["action", "contract_version", "article_number"]);
    if (Object.keys(body).some((key) => !allowedKeys.has(key))) return json({ error: "Article lookup accepts only contract_version and article_number" }, 400);
    const articleNumber = normaliseArticleNumber(body.article_number);
    if (body.contract_version !== 1 || !articleNumber || articleNumber.length > ARTICLE_LOOKUP_MAX_LENGTH) {
      return json({ error: `contract_version 1 and an article_number of 1 to ${ARTICLE_LOOKUP_MAX_LENGTH} characters are required` }, 400);
    }

    const lookupTdb = makeTdb(RUSHROOM_ORG_ID);
    const { data, error } = await lookupTdb("bom_components")
      .select("id, part_number, name, type, unit_of_measure")
      .ilike("part_number", exactIlikePattern(articleNumber))
      .limit(5);
    if (error) return json({ error: "PIM article data is unavailable" }, 502);

    const result = matchArticle(data || [], articleNumber);
    if (result.status === "ambiguous") return json({ error: `More than one component has article number ${articleNumber}` }, 409);
    return json(result.status === "found"
      ? { contract_version: 1, status: "found", article: result.article }
      : { contract_version: 1, status: "not_found" });
  }

  // --- Operations → PIM supplier article list (service authentication only) -
  // Order Operations' purchase order form offers the chosen supplier's
  // articles: every article whose preferred supplier or price on file names a
  // supplier, with the supplier's article number and that price (contract v1,
  // docs/PLANNER_MAPPINGS.md). Same key and seed org as lookupArticle; the
  // caller matches its own supplier names, nothing is sent back or stored here.
  if (action === "listSupplierArticles") {
    const refusal = operationsServiceRefusal(req, "Supplier article list is not configured");
    if (refusal) return refusal;
    const allowedKeys = new Set(["action", "contract_version"]);
    if (Object.keys(body).some((key) => !allowedKeys.has(key))) return json({ error: "listSupplierArticles accepts only contract_version" }, 400);
    if (body.contract_version !== 1) return json({ error: "contract_version 1 is required" }, 400);
    const supTdb = makeTdb(RUSHROOM_ORG_ID);
    const [componentRes, metaRes, costRes, supplierRes] = await Promise.all([
      supTdb("bom_components").select("id, part_number, name, type, unit_of_measure"),
      supTdb("component_metadata").select("component_id, preferred_supplier_id, preferred_supplier_name, supplier_part_number"),
      supTdb("component_costs").select("component_id, supplier_id, supplier_name, unit_cost, unit_currency, kind"),
      supTdb("suppliers").select("id, name, aliases"),
    ]);
    if (componentRes.error || metaRes.error || costRes.error || supplierRes.error) return json({ error: "PIM supplier data is unavailable" }, 502);
    return json({
      contract_version: 1,
      articles: supplierArticles({ components: componentRes.data || [], metadata: metaRes.data || [], costs: costRes.data || [], suppliers: supplierRes.data || [] }),
    });
  }

  // --- Operations → PIM supplier register (service authentication only) ----
  // The one supplier register (0076, decided by Matte 2026-11-26). Order
  // Operations keeps a copy for its purchase orders and never edits it; who a
  // supplier is, how it takes orders and its terms are edited here (contract
  // v1, docs/PLANNER_MAPPINGS.md). Inactive suppliers are included, marked.
  if (action === "listSupplierRegister") {
    const refusal = operationsServiceRefusal(req, "Supplier register is not configured");
    if (refusal) return refusal;
    const allowedKeys = new Set(["action", "contract_version"]);
    if (Object.keys(body).some((key) => !allowedKeys.has(key))) return json({ error: "listSupplierRegister accepts only contract_version" }, 400);
    if (body.contract_version !== 1) return json({ error: "contract_version 1 is required" }, 400);
    const { data, error } = await makeTdb(RUSHROOM_ORG_ID)("suppliers")
      .select("id, name, status, org_number, country, currency, ordering_method, order_email, web_shop_url, contact_name, contact_email, phone, lead_time_days, payment_terms_days, notes")
      .order("name");
    if (error) return json({ error: "PIM supplier register is unavailable" }, 502);
    return json({ contract_version: 1, suppliers: (data || []).map(supplierForOperations) });
  }

  // --- Operations → PIM storefront keys (service authentication only) -----
  // Storefront-only keys (0082, decided by Matte 2026-12-03). Order
  // Operations reports every key it sees in an order line or cart, so the
  // BOM Mapping Check knows them, and copies each key's state back: its
  // trigger strips storefront-only keys from an order line before it is
  // stored. The marks are made here, on Product BOM → Planner mappings.
  if (action === "reportStorefrontKeys" || action === "listStorefrontKeys") {
    const refusal = operationsServiceRefusal(req, "Storefront keys are not configured");
    if (refusal) return refusal;
    const allowedKeys = new Set(action === "reportStorefrontKeys" ? ["action", "contract_version", "keys"] : ["action", "contract_version"]);
    if (Object.keys(body).some((key) => !allowedKeys.has(key))) return json({ error: `${action} accepts only ${[...allowedKeys].filter((k) => k !== "action").join(" and ")}` }, 400);
    if (body.contract_version !== STOREFRONT_KEYS_CONTRACT_VERSION) return json({ error: `contract_version ${STOREFRONT_KEYS_CONTRACT_VERSION} is required` }, 400);
    const keyTdb = makeTdb(RUSHROOM_ORG_ID);
    if (action === "reportStorefrontKeys") {
      const parsed = parseStorefrontReport(body, { sourceTypes: PLANNER_SOURCE_TYPES, keyValid: plannerKeyValid });
      if (parsed.error) return json({ error: parsed.error }, 400);
      if (!parsed.items.length) return json({ contract_version: STOREFRONT_KEYS_CONTRACT_VERSION, received: 0, added: 0, adopted: 0 });
      const { data, error } = await db.rpc("planner_catalog_report_seen", { p_org: RUSHROOM_ORG_ID, p_items: parsed.items });
      if (error) return json({ error: "PIM storefront keys could not be saved" }, 502);
      const row = Array.isArray(data) ? data[0] : data;
      return json({ contract_version: STOREFRONT_KEYS_CONTRACT_VERSION, received: parsed.items.length, added: Number(row?.added ?? 0), adopted: Number(row?.adopted ?? 0) });
    }
    const [catalogRes, mappedRes] = await Promise.all([
      keyTdb("planner_catalog_entries").select("source_type, source_key, storefront_only, storefront_only_reason, storefront_only_by_name, storefront_only_at").order("source_type").order("source_key"),
      keyTdb("planner_mappings").select("source_type, source_key, match").eq("is_active", true),
    ]);
    if (catalogRes.error || mappedRes.error) return json({ error: "PIM storefront keys are unavailable" }, 502);
    // A key is mapped by its own mapping or (0085) by the base mapping that covers it.
    const covers = mappingLookup(mappedRes.data || []);
    const mapped = new Set((catalogRes.data || []).filter((row: any) => covers(row.source_type, row.source_key)).map((row: any) => `${row.source_type}:${row.source_key}`));
    return json({ contract_version: STOREFRONT_KEYS_CONTRACT_VERSION, keys: (catalogRes.data || []).map((row: any) => storefrontKeyForOperations(row, mapped)) });
  }

  // The BOM test agent (0100, docs/BOM_TEST_AGENT.md): a read-only copy of the BOM rows
  // for its throwaway database, and its findings while it runs. Its own key.
  if (BOM_TEST_AGENT_ACTIONS.has(action)) return await handleBomTestAgent(action, body, req);


  // --- Operations → the BOM change log (service authentication only) -------
  // Migration 0084: one row per change that can alter an order's BOM. Order
  // Operations asks for what came after the last id it saw, and flags the open
  // lines that hold a changed part (or an assembly above it) or a changed key.
  // after_id null answers no rows and the id to start from, so a first run does
  // not flag every order for the whole history.
  if (action === "listBomChanges") {
    const refusal = operationsServiceRefusal(req, "The BOM change log is not configured");
    if (refusal) return refusal;
    const parsed = parseBomChangesRequest(body);
    if (parsed.error) return json({ error: parsed.error }, 400);
    const logTdb = makeTdb(RUSHROOM_ORG_ID);
    if (parsed.afterId === null) {
      const { data, error } = await logTdb("bom_change_log").select("id").order("id", { ascending: false }).limit(1);
      if (error) return json({ error: "The BOM change log is unavailable" }, 502);
      return json(bomChangesAnswer([], [], Number(data?.[0]?.id ?? 0)));
    }
    const { data: rows, error } = await logTdb("bom_change_log")
      .select("id, changed_at, kind, component_id, source_type, source_key")
      .gt("id", parsed.afterId).order("id").limit(BOM_CHANGES_PAGE);
    if (error) return json({ error: "The BOM change log is unavailable" }, 502);
    let edges: any[] = [];
    if ((rows || []).some((r: any) => r.component_id)) {
      // A family link (0085) reaches every member of its family, and a stocked
      // variant sits under its generic assembly, so a change to a member or a
      // variant flags the lines that hold the generic too.
      const [edgeRes, memberRes, variantRes] = await Promise.all([
        logTdb("bom_edges").select("id, parent_id, child_id, child_group_id").is("effective_to", null).eq("is_reference", false),
        logTdb("component_variant_members").select("group_id, component_id"),
        logTdb("bom_components").select("id, variant_of_id").not("variant_of_id", "is", null),
      ]);
      if (edgeRes.error || memberRes.error || variantRes.error) return json({ error: "PIM BOM data is unavailable" }, 502);
      edges = plainEdges(edgeRes.data || [], memberRes.data || [], variantRes.data || []);
    }
    return json(bomChangesAnswer(rows || [], edges, parsed.afterId));
  }

  // What the rules propose for every unmapped storefront key, for a nightly
  // agent (docs/PLANNER_MAPPINGS.md, "Proposed actions"). Read only: a person
  // approves in the BOM Mapping Check.
  if (action === "listKeyProposals") {
    const refusal = operationsServiceRefusal(req, "Key proposals are not configured");
    if (refusal) return refusal;
    try {
      const { proposals, new_parts, summary, storefront } = await listProposals(makeTdb(RUSHROOM_ORG_ID), fetchStorefrontKeys);
      return json({ proposals, new_parts, summary, storefront });
    } catch (e: any) {
      return json({ error: "Key proposals are unavailable" }, 502);
    }
  }

  // What each product family needs someone to act on, for agents (Matte
  // 2026-12-08: "the user or Agents need to act on something that is breaking
  // the end to end process"). Read only; the same list as the family page.
  // A signed-in person reaches the same action through handleVariantFamilyAction.
  // The service key decides: a session token (in the body or as the bearer) goes on to the signed-in path.
  if (action === "listFamilyActions" && !body.token && operationsServiceRefusal(req, "") === null) {
    const fid = typeof body.family_id === "string" ? body.family_id : null;
    if (fid && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(fid)) return json({ error: "family_id is not an id" }, 400);
    const num = (v: unknown, d: number, max: number) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : d; };
    try {
      return json(await familyActionList(makeTdb(RUSHROOM_ORG_ID), RUSHROOM_ORG_ID, fetchStorefrontKeys,
        { familyId: fid, limit: num(body.limit, 25, 100), offset: num(body.offset, 0, 1_000_000) }));
    } catch {
      return json({ error: "Family actions are unavailable" }, 502);
    }
  }

  // --- Operations → PIM pre-assemblies (service authentication only) ------
  // Order Operations builds components ahead of orders (its item 0018): it
  // lists what is eligible here (fitted at Hub, or marked by hand), and asks
  // what one unit is made of. Same key and seed org as the resolver; nothing
  // is sent back or stored here.
  if (action === "listStockedAssemblies" || action === "resolveAssemblyInputs") {
    const refusal = operationsServiceRefusal(req, "Pre-assembly actions are not configured");
    if (refusal) return refusal;
    const allowedKeys = new Set(action === "listStockedAssemblies"
      ? ["action", "contract_version"]
      : ["action", "contract_version", "article_number"]);
    if (Object.keys(body).some((key) => !allowedKeys.has(key))) return json({ error: `${action} accepts only ${[...allowedKeys].slice(1).join(" and ")}` }, 400);
    if (body.contract_version !== 1) return json({ error: "contract_version 1 is required" }, 400);
    const preTdb = makeTdb(RUSHROOM_ORG_ID);
    const [componentRes, edgeRes] = await Promise.all([
      preTdb("bom_components").select("id, part_number, name, type, unit_of_measure, is_stocked, lifecycle_status, variant_of_id"),
      preTdb("bom_edges").select("parent_id, child_id, child_group_id, quantity, fitting_stage").is("effective_to", null).eq("is_reference", false),
    ]);
    if (componentRes.error || edgeRes.error) return json({ error: "PIM assembly data is unavailable" }, 502);
    const components = componentRes.data || [];
    // A family link (0085) marks its parent as generic, which is never built
    // ahead; its stocked variants are, and they hold plain links only.
    const allEdges = edgeRes.data || [];
    const familyParents = allEdges.filter((edge: any) => edge.child_group_id).map((edge: any) => ({ parent_id: edge.parent_id, child_group_id: edge.child_group_id }));
    const edges = allEdges.filter((edge: any) => edge.child_id);

    if (action === "listStockedAssemblies") {
      const eligible = preAssemblyEligibility({ components, edges: [...edges, ...familyParents] });
      return json({
        contract_version: 1,
        assemblies: components
          .filter((row) => eligible.has(row.id) && String(row.part_number ?? "").trim())
          .map(articleOf)
          .sort((a, b) => a.article_number.localeCompare(b.article_number)),
      });
    }

    const articleNumber = normaliseArticleNumber(body.article_number);
    if (!articleNumber || articleNumber.length > ARTICLE_LOOKUP_MAX_LENGTH) {
      return json({ error: `an article_number of 1 to ${ARTICLE_LOOKUP_MAX_LENGTH} characters is required` }, 400);
    }
    const match = matchArticle(components, articleNumber);
    if (match.status === "ambiguous") return json({ error: `More than one component has article number ${articleNumber}` }, 409);
    if (match.status === "not_found") return json({ contract_version: 1, status: "not_found" });
    const root = components.find((row) => row.id === match.article.pim_component_id);
    if (!canBeEligibleType(root.type)) return json({ error: `${articleNumber} cannot be built ahead of orders` }, 422);
    if (familyParents.some((edge: any) => edge.parent_id === root.id) || components.some((row: any) => row.variant_of_id === root.id)) {
      return json({ error: `${articleNumber} is a generic assembly: build one of its stocked variants instead` }, 422);
    }
    const expanded = expandAssemblyInputs({ rootId: root.id, components, edges });
    if (expanded.error) return json({ error: `The BOM of ${articleNumber} cannot be expanded: ${expanded.error}` }, 422);
    if (!expanded.inputs.length) return json({ error: `${articleNumber} has no inputs in its BOM` }, 422);
    return json({ contract_version: 1, status: "resolved", assembly: articleOf(root), inputs: expanded.inputs });
  }

  // --- Operations → standard cost of delivery and installation -----------
  // Order Operations' item 0077: every dated version of the seed org, oldest
  // first, contract v1 (handlers/standard-costs.ts). Same key as the resolver.
  if (action === "listStandardCosts") {
    const refusal = operationsServiceRefusal(req, "Standard costs are not configured");
    if (refusal) return refusal;
    return await handleListStandardCosts(body, makeTdb(RUSHROOM_ORG_ID));
  }

  // --- Surgery template register (PROP-0059, service authentication only) ---
  // Order Operations reads templates + faces to know which physical template is
  // required for each surgery step. The Gateway owns the register; OO never
  // edits it. Retired templates / faces are excluded so callers only see what
  // is currently in use on the shop floor.
  if (action === "listSurgeryTemplates") {
    const refusal = operationsServiceRefusal(req, "Surgery template register is not configured");
    if (refusal) return refusal;
    const allowedKeys = new Set(["action", "contract_version"]);
    if (Object.keys(body).some((k) => !allowedKeys.has(k))) return json({ error: "listSurgeryTemplates accepts only contract_version" }, 400);
    if (body.contract_version !== 1) return json({ error: "contract_version 1 is required" }, 400);

    const regTdb = makeTdb(RUSHROOM_ORG_ID);
    const [tplRes, faceRes] = await Promise.all([
      regTdb("surgery_templates")
        .select("id, code, name, drawing_id, status")
        .eq("status", "active"),
      regTdb("surgery_template_faces")
        .select("id, template_id, face_code, label, rule_id, status")
        .eq("status", "active"),
    ]);
    if (tplRes.error || faceRes.error) return json({ error: "Surgery template register is unavailable" }, 502);

    // Attach drawing number + revision from the denormalised pointer.
    const drawingIds = [...new Set((tplRes.data || []).map((t: any) => t.drawing_id).filter(Boolean))];
    const drawingMap = new Map<string, { number: string; revision: string | null }>();
    if (drawingIds.length) {
      const { data: dwgs, error: dwgErr } = await regTdb("drawings")
        .select("id, drawing_number, current_revision_id")
        .in("id", drawingIds);
      if (dwgErr) return json({ error: "Surgery drawing data is unavailable" }, 502);
      const revIds = (dwgs || []).map((d: any) => d.current_revision_id).filter(Boolean);
      const revMap = new Map<string, string>();
      if (revIds.length) {
        const { data: revs, error: revErr } = await regTdb("drawing_revisions")
          .select("id, revision")
          .in("id", revIds);
        if (revErr) return json({ error: "Surgery drawing revisions are unavailable" }, 502);
        for (const r of revs || []) revMap.set(r.id, r.revision);
      }
      for (const d of dwgs || []) {
        drawingMap.set(d.id, {
          number: d.drawing_number,
          revision: d.current_revision_id ? revMap.get(d.current_revision_id) ?? null : null,
        });
      }
    }

    const facesByTemplate = new Map<string, any[]>();
    for (const f of faceRes.data || []) {
      const list = facesByTemplate.get(f.template_id) || [];
      list.push({ face_code: f.face_code, label: f.label, rule_id: f.rule_id });
      facesByTemplate.set(f.template_id, list);
    }

    const templates = (tplRes.data || []).map((t: any) => ({
      code: t.code,
      name: t.name,
      drawing: t.drawing_id ? drawingMap.get(t.drawing_id) ?? null : null,
      faces: facesByTemplate.get(t.id) || [],
    }));

    return json({ contract_version: 1, templates });
  }

  // --- everything else requires a valid token -----------------------------
  // The browser sends the token in the body (unchanged). External callers —
  // Postman, integrations — can use `Authorization: Bearer <token>` instead,
  // which is what those tools default to. Body wins if both are present.
  const bearer = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  const session = await verifySession(body.token || bearer || undefined);
  if (!session) return json({ error: "Not authenticated" }, 401);
  const role = session.role as string;      // access tier: "rushroom" | "supplier"
  const isAdmin = session.admin === true;    // account-management privilege
  // Stage 1: the caller's tenant, taken ONLY from the signed session (never the
  // request body). Legacy tokens without an org fall back to the seed org.
  const organizationId = (session.org as string) || RUSHROOM_ORG_ID;
  // Stage 3: a "platform owner" is an admin of the seed (operator) organization
  // — the only role allowed to see cross-tenant/global surfaces (all users, the
  // tenant list, impersonation). A tenant's own Org Admin manages only its org.
  const isPlatformOwner = isAdmin && organizationId === RUSHROOM_ORG_ID;

  // --- Stage 2: central tenant scoping (per-request instance) -------------
  const tdb = makeTdb(organizationId);
  // Org-namespaced storage prefix for newly generated upload paths.
  const orgPrefix = `${organizationId}/`;
  const mrole = (session.mrole as string) ?? "";

  // --- Supplier tier: deny by default (docs/SUPPLIER_PORTAL.md §6) ----------
  // A supplier session reaches the actions the supplier page and its
  // Documents/Standards tabs call, and nothing else: an action that is not in
  // this set is refused before its own gate is reached. The admin's preview
  // (adminViewAsSupplier, imp: true) gets the reads only.
  const SUPPLIER_ACTIONS = new Set([
    "orgContext", "supplierHome", "supplierFileUrl", "supplierBatchFileUrls", "listDrawings", "getDrawing", "drawingFileUrl",
    "checkDrawingIssue",
    "listSupplierComponents", "getSupplierBomRoots", "getBom", "getComponentDocuments",
    "data", "standards", "uploads", "listRequirementLinksForDocumentVersions",
    "setStatus", "uploadUrl", "recordUpload", "docUploadUrl", "addDocument",
    "mfaStatus", "mfaEnrollStart", "mfaEnrollVerify", "mfaDisable",
  ]);
  // The writes and the account's own MFA: a person's, never the admin's preview.
  const SUPPLIER_WRITES = new Set([
    "setStatus", "uploadUrl", "recordUpload", "docUploadUrl", "addDocument",
    "mfaStatus", "mfaEnrollStart", "mfaEnrollVerify", "mfaDisable",
  ]);
  if (role === "supplier" && (!SUPPLIER_ACTIONS.has(action) || (session.imp === true && SUPPLIER_WRITES.has(action)))) {
    return json({ error: "Not available to supplier accounts" }, 403);
  }
  // A supplier session is only as good as the account and the company behind
  // it, on every request: a removed user or an inactive supplier loses the
  // documents, standards and uploads too, not only the parts (one query).
  if (role === "supplier" && action !== "orgContext") {
    const sid = session.sid ? String(session.sid) : "";
    if (!sid) return json({ error: "Your account is not linked to a supplier yet. Contact Rushroom." }, 403);
    const [{ data: sup }, userRow] = await Promise.all([
      tdb("suppliers").select("id, status").eq("id", sid).maybeSingle(),
      session.imp === true || !session.uid
        ? Promise.resolve({ data: null })
        : db.from("users").select("id, status, supplier_id").eq("id", session.uid).maybeSingle(),
    ]);
    if (!sup || sup.status !== "active") return json({ error: "Your supplier account is inactive. Contact Rushroom." }, 403);
    if (session.imp !== true) {
      const u = (userRow as any)?.data;
      if (!u || u.status !== "approved" || u.supplier_id !== sid) {
        return json({ error: "Your account is not linked to a supplier yet. Contact Rushroom." }, 403);
      }
    }
  }

  // --- tenant context for the caller (Stage 1; read-only, session-derived) --
  if (action === "orgContext") {
    let organizationName = "";
    try {
      const { data: o } = await db.from("organizations").select("name").eq("id", organizationId).maybeSingle();
      organizationName = o?.name || "";
    } catch { /* organizations table not set up yet */ }
    // The supplier page shows the company it signed in as (SUPPLIER_PORTAL §3).
    let supplier: { id: string; name: string } | null = null;
    if (role === "supplier" && typeof session.sid === "string" && session.sid) {
      const { data: s } = await tdb("suppliers").select("id, name").eq("id", session.sid).maybeSingle();
      if (s) supplier = { id: s.id, name: s.name };
    }
    return json({
      organization_id: organizationId, organization_name: organizationName,
      role, urole: session.urole ?? null, admin: isAdmin, membership_role: session.mrole ?? null,
      platform_owner: isPlatformOwner, impersonating: session.imp === true,
      supplier, actor: session.imp === true ? (session.actor ?? null) : null,
    });
  }

  // --- The part card's reads in one call (2026-12-07, card review phase 4) --
  // The card made ten or more calls on open, each a round trip through the
  // gateway. This runs the same actions here, in one invocation, through the
  // same handler, so each one passes its own gates exactly as it would alone.
  // The answer per action is its own JSON, or { error, status } if it failed.
  if (action === "getComponentSummary") {
    const componentId = String(body.component_id || "");
    if (!componentId) return json({ error: "component_id is required" }, 400);
    const token = body.token || bearer;
    const SUMMARY_READS: Record<string, Record<string, unknown>> = {
      getComponentHistory: { component_id: componentId },
      getComponentDocuments: { component_id: componentId },
      getComponentMaterials: { component_id: componentId },
      getComponentChangelog: { component_id: componentId },
      listParentsOf: { component_id: componentId },
      listComponentImages: { component_id: componentId },
      getComponentMetadata: { component_id: componentId },
      listComponentVariants: { component_id: componentId },
      listDrawings: { component_id: componentId },
      listCustomSpecFields: {},
      ...(role === "rushroom" ? { getComponentCad: { component_id: componentId }, listPartTypes: {} } : {}),
    };
    const entries = await Promise.all(Object.entries(SUMMARY_READS).map(async ([a, extra]) => {
      try {
        const res = await handleRequest(new Request("http://portal-api.internal/", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...extra, action: a, token }),
        }));
        const out = await res.json().catch(() => ({ error: "No JSON answer" }));
        return [a, res.ok ? out : { error: out?.error || `HTTP ${res.status}`, status: res.status }];
      } catch (e: any) {
        return [a, { error: e?.message || "Failed", status: 500 }];
      }
    }));
    return json({ component_id: componentId, reads: Object.fromEntries(entries) });
  }

  // --- Stage 4: plan entitlements, feature gating & AI metering -----------
  // Plan resolved lazily and cached per request (only when a gate needs it), so
  // non-gated actions pay no extra query. The seed org is 'internal' = unlimited.
  let _plan: string | null = null;
  const getPlan = async (): Promise<string> => {
    if (_plan === null) {
      try { const { data } = await db.from("organizations").select("plan").eq("id", organizationId).maybeSingle(); _plan = (data?.plan as string) || "internal"; }
      catch { _plan = "internal"; }
    }
    return _plan;
  };
  // Feature gate: block paywalled modules the plan doesn't include.
  const requiredFeature = FEATURE_FOR_ACTION[action];
  if (requiredFeature) {
    const p = planOf(await getPlan());
    if (!p.features.includes(requiredFeature)) {
      return json({ error: "Your plan doesn't include this feature — upgrade to use it.", code: "feature_locked", feature: requiredFeature }, 402);
    }
  }
  // AI cap: refuse new AI work once the monthly token budget is spent.
  if (AI_ACTIONS.has(action)) {
    const limit = planOf(await getPlan()).aiTokensPerMonth;
    if (limit !== null) {
      const used = await aiTokensUsed(organizationId, usagePeriod());
      if (used >= limit) return json({ error: "Monthly AI limit reached for your plan — upgrade to continue.", code: "ai_limit", used, limit }, 402);
    }
  }
  // Record one AI call's token usage (append-only ledger; best-effort, non-fatal).
  const meterAi = async (aj: any) => {
    try {
      const u = usageOf(aj);
      if (!((u.input_tokens || 0) + (u.output_tokens || 0))) return;
      await db.from("ai_usage_events").insert({ organization_id: organizationId, period: usagePeriod(), action, input_tokens: u.input_tokens || 0, output_tokens: u.output_tokens || 0 });
    } catch { /* metering must never break an action */ }
  };

  // --- Stage 5: MFA (TOTP) self-service for individual accounts -----------
  if (action === "mfaStatus") {
    if (!session.uid) return json({ enabled: false, available: false });
    const { data: u } = await db.from("users").select("mfa_enabled").eq("id", session.uid).maybeSingle();
    return json({ enabled: !!u?.mfa_enabled, available: true });
  }
  if (action === "mfaEnrollStart") {
    if (!session.uid) return json({ error: "MFA is available for individual accounts, not the shared login." }, 400);
    const secret = newTotpSecret();
    const { error } = await db.from("users").update({ mfa_pending_secret: secret }).eq("id", session.uid);
    if (error) return json({ error: error.message }, 500);
    const label = encodeURIComponent(`Rushroom Portal:${session.email || session.uid}`);
    const otpauth = `otpauth://totp/${label}?secret=${secret}&issuer=Rushroom%20Portal&period=30&digits=6`;
    return json({ ok: true, secret, otpauth });
  }
  if (action === "mfaEnrollVerify") {
    if (!session.uid) return json({ error: "Not available" }, 400);
    const { data: u } = await db.from("users").select("mfa_pending_secret").eq("id", session.uid).maybeSingle();
    if (!u?.mfa_pending_secret) return json({ error: "Start MFA setup first." }, 400);
    if (!(await totpVerify(u.mfa_pending_secret, String(body.code ?? "")))) return json({ error: "That code isn't valid — check the time on your device and try again." }, 400);
    const { error } = await db.from("users").update({ mfa_enabled: true, mfa_secret: u.mfa_pending_secret, mfa_pending_secret: null }).eq("id", session.uid);
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }
  if (action === "mfaDisable") {
    if (!session.uid) return json({ error: "Not available" }, 400);
    const { data: u } = await db.from("users").select("mfa_secret, mfa_enabled").eq("id", session.uid).maybeSingle();
    if (!u?.mfa_enabled) return json({ ok: true });
    if (!(await totpVerify(u.mfa_secret ?? "", String(body.code ?? "")))) return json({ error: "Enter a valid code to turn MFA off." }, 400);
    const { error } = await db.from("users").update({ mfa_enabled: false, mfa_secret: null, mfa_pending_secret: null }).eq("id", session.uid);
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }

  // --- admin account management (requires the admin privilege) ------------
  if (action === "adminListUsers") {
    if (!isPlatformOwner) return json({ error: "Admin only" }, 403);
    const { data, error } = await db.from("users").select("*").order("created_at", { ascending: false });
    if (error) return json({ error: (/does not exist|schema cache|Could not find the table/i.test(error.message)) ? "The users table isn't set up yet — run the account SQL first." : error.message }, 500);
    // Strip the password hash before returning; surface email-delivery status.
    const users = (data ?? []).map(({ password: _pw, ...u }) => u);
    return json({ users, emailConfigured: !!Deno.env.get("RESEND_API_KEY"), mailFrom: Deno.env.get("MAIL_FROM") || "" });
  }
  if (action === "adminSendTestEmail") {
    if (!isPlatformOwner) return json({ error: "Admin only" }, 403);
    const to = String(body.to ?? session.email ?? "").trim().toLowerCase();
    if (!emailOk(to)) return json({ error: "Enter a valid recipient email address." }, 400);
    if (!Deno.env.get("RESEND_API_KEY")) return json({ error: "Email is not configured yet — set RESEND_API_KEY in the function secrets." }, 400);
    const emailed = await sendEmail(to, "Rushroom Engineering & Compliance Platform — test email",
      `<p>This is a test email from the Rushroom AB Engineering & Compliance Platform.</p><p>If you can read this, email delivery is working — verification and password links will now reach users automatically.</p>`);
    if (!emailed) return json({ error: "Resend rejected the send — check the API key and that the MAIL_FROM domain is verified." }, 502);
    return json({ ok: true, emailed: true, to });
  }
  if (action === "adminUpdateUser") {
    if (!isPlatformOwner) return json({ error: "Admin only" }, 403);
    const id = String(body.id ?? "");
    if (!id) return json({ error: "id required" }, 400);
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (body.role !== undefined) { if (!ASSIGNABLE_ROLES.includes(String(body.role))) return json({ error: "Invalid role" }, 400); patch.role = String(body.role); }
    if (body.status !== undefined) { if (!USER_STATUSES.includes(String(body.status))) return json({ error: "Invalid status" }, 400); patch.status = String(body.status); }
    if (body.name !== undefined) patch.name = String(body.name).slice(0, 120);
    if (body.phone !== undefined) patch.phone = String(body.phone).slice(0, 40);
    if (body.whatsapp !== undefined) patch.whatsapp = String(body.whatsapp).slice(0, 40);
    if (body.notes !== undefined) patch.notes = String(body.notes).slice(0, 1000);
    const { error } = await db.from("users").update(patch).eq("id", id);
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }
  if (action === "adminDeleteUser") {
    if (!isPlatformOwner) return json({ error: "Admin only" }, 403);
    const id = String(body.id ?? "");
    if (!id) return json({ error: "id required" }, 400);
    const { error } = await db.from("users").delete().eq("id", id);
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }
  if (action === "adminUserVerifyLink") {
    if (!isPlatformOwner) return json({ error: "Admin only" }, 403);
    const id = String(body.id ?? "");
    if (!id) return json({ error: "id required" }, 400);
    const { data: u } = await db.from("users").select("id,email,name").eq("id", id).maybeSingle();
    if (!u) return json({ error: "User not found" }, 404);
    const url = await verifyLinkFor(u.id);
    const emailed = await sendVerificationEmail(u.email, u.name, url);
    return json({ ok: true, verifyUrl: url, emailed });
  }
  if (action === "adminUserResetLink") {
    if (!isPlatformOwner) return json({ error: "Admin only" }, 403);
    const id = String(body.id ?? "");
    if (!id) return json({ error: "id required" }, 400);
    const { data: u } = await db.from("users").select("id,email,name,role").eq("id", id).maybeSingle();
    if (!u) return json({ error: "User not found" }, 404);
    const url = await resetLinkFor(u.id, (u as any).role === "supplier" ? "supplier" : null);
    const emailed = await sendPasswordEmail(u.email, u.name, url);
    return json({ ok: true, resetUrl: url, emailed });
  }

  // The register as a pick list for parts and prices (0076). Everyone at
  // Rushroom picks a supplier; adding and editing one is the admin's.
  if (action === "listSupplierOptions") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { data, error } = await tdb("suppliers").select("id, name, currency, status").order("name");
    if (error) return json({ error: error.message }, 500);
    return json({ suppliers: data || [] });
  }

  // "+ New supplier" right where a part or price needs one: a name and the
  // currency it invoices in. Everything else is filled in on the Suppliers tab.
  if (action === "addSupplier") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const checked = supplierPatch({ name: body.name, currency: body.currency ?? "", country: body.country ?? "" });
    if ("error" in checked) return json({ error: checked.error }, 400);
    const { data, error } = await tdb("suppliers").insert({ ...checked.patch, created_by: session.uid ?? null })
      .select("id, name, currency, status").maybeSingle();
    if (error) {
      const isDup = /duplicate key|unique/i.test(error.message || "");
      return json({ error: isDup ? `${checked.patch.name} is already in the register. Pick it from the list.` : error.message }, isDup ? 409 : 500);
    }
    return json({ supplier: data });
  }

  // ================= Supplier portal: the admin side ========================
  // docs/SUPPLIER_PORTAL.md §3 (Rushroom role). Gate: isAdmin — the platform
  // owner or a tenant's own org admin, each inside their own organization
  // (tdb scopes every read and write). The users list on the Accounts tab is
  // platform-owner-only because users are global; suppliers are tenant rows,
  // so the broader Stage 3 org-admin gate is the right one here.
  const SUPPLIER_FIELDS = "id, name, contact_name, contact_email, notes, status, created_at, created_by, "
    + "org_number, country, currency, ordering_method, order_email, web_shop_url, phone, lead_time_days, payment_terms_days, aliases, updated_at";
  const supplierInOrg = async (id: string) => {
    if (!id) return null;
    const { data } = await tdb("suppliers").select(SUPPLIER_FIELDS).eq("id", id).maybeSingle();
    return data || null;
  };
  const stripUser = ({ password: _pw, mfa_secret: _ms, mfa_pending_secret: _mp, ...u }: any) => u;

  if (action === "listSuppliers") {
    if (!isAdmin) return json({ error: "Admin only" }, 403);
    const { data: rows, error } = await tdb("suppliers").select(SUPPLIER_FIELDS).order("name");
    if (error) return json({ error: (/does not exist|schema cache|Could not find/i.test(error.message)) ? "The supplier tables aren't set up yet — apply migration 0065 first." : error.message }, 500);
    const list = (rows || []) as any[];
    const ids = list.map((s) => s.id);
    let users: any[] = [], parts: any[] = [];
    if (ids.length) {
      const [u, p] = await Promise.all([
        db.from("users").select("id, name, email, status, email_verified, supplier_id").in("supplier_id", ids).order("name"),
        tdb("supplier_components").select("supplier_id").in("supplier_id", ids),
      ]);
      users = u.data || []; parts = p.data || [];
    }
    // Suppliers are few; one newest-event query per supplier is cheaper than
    // scanning the whole audit to find each one's last row.
    const lastActivity = await Promise.all(ids.map(async (sid) => {
      const { data } = await tdb("supplier_file_events").select("at").eq("supplier_id", sid).order("at", { ascending: false }).limit(1);
      return (data || [])[0]?.at ?? null;
    }));
    const partsCount: Record<string, number> = {};
    for (const p of parts) partsCount[p.supplier_id] = (partsCount[p.supplier_id] || 0) + 1;
    const suppliers = list.map((s, i) => ({
      ...s,
      users: users.filter((u) => u.supplier_id === s.id).map(({ supplier_id: _s, ...u }) => u),
      parts_count: partsCount[s.id] || 0, last_activity_at: lastActivity[i], created_at: s.created_at,
    }));
    return json({ suppliers });
  }

  if (action === "saveSupplier") {
    if (!isAdmin) return json({ error: "Admin only" }, 403);
    const id = String(body.id ?? "").trim();
    const checked = supplierPatch({ ...body, id });
    if ("error" in checked) return json({ error: checked.error }, 400);
    const patch: Record<string, unknown> = { ...checked.patch, updated_at: new Date().toISOString() };
    const before = id ? await supplierInOrg(id) : null;
    if (id && !before) return json({ error: "Supplier not found" }, 404);
    const missing = orderingAddressMissing({ ...(before || {}), ...patch });
    if (missing) return json({ error: missing }, 400);
    const name = String(patch.name ?? before?.name ?? "");
    const dup = (e: any) => /duplicate key|unique/i.test(e?.message || "");
    if (id) {
      const { data, error } = await tdb("suppliers").update(patch).eq("id", id).select(SUPPLIER_FIELDS).maybeSingle();
      if (error) return json({ error: dup(error) ? `Supplier ${name} already exists` : error.message }, dup(error) ? 409 : 500);
      // Parts show their supplier's name: a rename follows on every linked part.
      if (patch.name && patch.name !== before.name) {
        await tdb("component_metadata").update({ preferred_supplier_name: patch.name }).eq("preferred_supplier_id", id);
      }
      return json({ supplier: data });
    }
    const { data, error } = await tdb("suppliers").insert({ ...patch, created_by: session.uid ?? null }).select(SUPPLIER_FIELDS).maybeSingle();
    if (error) return json({ error: dup(error) ? `Supplier ${name} already exists` : error.message }, dup(error) ? 409 : 500);
    return json({ supplier: data });
  }

  // Supplier names typed on parts and prices before the register (0076), not
  // linked to a supplier yet, with a suggestion for each.
  if (action === "listTypedSupplierNames") {
    if (!isAdmin) return json({ error: "Admin only" }, 403);
    const [metaRes, costRes, supRes] = await Promise.all([
      tdb("component_metadata").select("component_id, preferred_supplier_id, preferred_supplier_name").not("preferred_supplier_name", "is", null),
      tdb("component_costs").select("component_id, supplier_id, supplier_name, unit_currency").not("supplier_name", "is", null),
      tdb("suppliers").select("id, name, aliases"),
    ]);
    const err = metaRes.error || costRes.error || supRes.error;
    if (err) return json({ error: err.message }, 500);
    return json({ names: typedSupplierNames({ metadata: metaRes.data || [], costs: costRes.data || [], suppliers: supRes.data || [] }) });
  }

  // Links one typed name to a supplier, new or existing: every part and price
  // carrying exactly that name points at the supplier, and the name becomes an
  // alias so a later save with it (AI fill, quote reader) links itself. Prices
  // keep the name as typed; it is part of their history.
  if (action === "linkTypedSupplierName") {
    if (!isAdmin) return json({ error: "Admin only" }, 403);
    const typed = String(body.typed_name ?? "").trim();
    if (!typed) return json({ error: "typed_name required" }, 400);
    let supplier: any = null;
    if (body.supplier_id) {
      supplier = await supplierInOrg(String(body.supplier_id));
      if (!supplier) return json({ error: "Supplier not found" }, 404);
    } else {
      const checked = supplierPatch({ name: body.new_name, currency: body.currency ?? "", country: body.country ?? "" });
      if ("error" in checked) return json({ error: checked.error }, 400);
      const { data, error } = await tdb("suppliers").insert({ ...checked.patch, created_by: session.uid ?? null }).select(SUPPLIER_FIELDS).maybeSingle();
      if (error) {
        const isDup = /duplicate key|unique/i.test(error.message || "");
        return json({ error: isDup ? `Supplier ${checked.patch.name} already exists. Pick it from the list instead.` : error.message }, isDup ? 409 : 500);
      }
      supplier = data;
    }
    const aliases: string[] = Array.isArray(supplier.aliases) ? supplier.aliases : [];
    if (typed !== supplier.name && !aliases.includes(typed)) {
      const { error } = await tdb("suppliers").update({ aliases: [...aliases, typed].slice(-50), updated_at: new Date().toISOString() }).eq("id", supplier.id);
      if (error) return json({ error: error.message }, 500);
    }
    const [metaRes, costRes] = await Promise.all([
      tdb("component_metadata").update({ preferred_supplier_id: supplier.id, preferred_supplier_name: supplier.name, updated_at: new Date().toISOString() })
        .eq("preferred_supplier_name", typed).is("preferred_supplier_id", null).select("component_id"),
      tdb("component_costs").update({ supplier_id: supplier.id }).eq("supplier_name", typed).is("supplier_id", null).select("component_id"),
    ]);
    if (metaRes.error || costRes.error) return json({ error: (metaRes.error || costRes.error).message }, 500);
    for (const row of (metaRes.data || []) as any[]) {
      await writeBomHistory(tdb, session, row.component_id, "updated", `Supplier "${typed}" linked to ${supplier.name} in the supplier register`);
    }
    return json({ ok: true, supplier_id: supplier.id, parts: (metaRes.data || []).length, prices: (costRes.data || []).length });
  }

  if (action === "setSupplierParts") {
    if (!isAdmin) return json({ error: "Admin only" }, 403);
    const supplier_id = String(body.supplier_id ?? "");
    const supplier = await supplierInOrg(supplier_id);
    if (!supplier) return json({ error: "Supplier not found" }, 404);
    if (!Array.isArray(body.parts)) return json({ error: "parts required" }, 400);
    // The wanted set, one entry per part (the last one wins on a duplicate).
    const wanted = new Map<string, { drawings: boolean; cad: boolean }>();
    for (const p of body.parts) {
      const cid = String(p?.component_id ?? "");
      if (cid) wanted.set(cid, { drawings: p.drawings !== false, cad: p.cad === true });
    }
    // Every part must be one of this organization's.
    const wantedIds = [...wanted.keys()];
    if (wantedIds.length) {
      const { data: comps } = await tdb("bom_components").select("id").in("id", wantedIds);
      const known = new Set(((comps || []) as any[]).map((c) => c.id));
      const unknown = wantedIds.filter((id) => !known.has(id));
      if (unknown.length) return json({ error: `${unknown.length} part(s) not found` }, 400);
    }
    const { data: existingRows, error: exErr } = await tdb("supplier_components")
      .select("id, component_id, drawings, cad").eq("supplier_id", supplier_id);
    if (exErr) return json({ error: exErr.message }, 500);
    const existing = new Map<string, any>(((existingRows || []) as any[]).map((r) => [r.component_id, r]));
    const flagsText = (f: { drawings: boolean; cad: boolean }) =>
      [f.drawings ? "drawings" : "", f.cad ? "CAD" : ""].filter(Boolean).join(", ") || "none";
    const toInsert: any[] = [], toUpdate: Array<{ id: string; flags: { drawings: boolean; cad: boolean } }> = [];
    for (const [cid, flags] of wanted) {
      const cur = existing.get(cid);
      if (!cur) toInsert.push({ supplier_id, component_id: cid, drawings: flags.drawings, cad: flags.cad, created_by: session.uid ?? null });
      else if ((cur.drawings !== false) !== flags.drawings || (cur.cad === true) !== flags.cad) toUpdate.push({ id: cur.id, flags });
    }
    const toDelete = [...existing.values()].filter((r) => !wanted.has(r.component_id));
    if (toInsert.length) {
      const { error } = await tdb("supplier_components").insert(toInsert);
      if (error) return json({ error: error.message }, 500);
    }
    for (const u of toUpdate) {
      const { error } = await tdb("supplier_components").update({ drawings: u.flags.drawings, cad: u.flags.cad }).eq("id", u.id);
      if (error) return json({ error: error.message }, 500);
    }
    if (toDelete.length) {
      const { error } = await tdb("supplier_components").delete().in("id", toDelete.map((r) => r.id));
      if (error) return json({ error: error.message }, 500);
    }
    // The part's history carries who may build it (§3). A flag change is an
    // access change too, so it is written as well — one line per part.
    for (const r of toInsert) {
      await writeBomHistory(tdb, session, r.component_id, "updated", `Supplier ${supplier.name} given access (${flagsText(r)})`);
    }
    for (const u of toUpdate) {
      const cid = [...existing.values()].find((r) => r.id === u.id)?.component_id;
      if (cid) await writeBomHistory(tdb, session, cid, "updated", `Supplier ${supplier.name} access changed (${flagsText(u.flags)})`);
    }
    for (const r of toDelete) {
      await writeBomHistory(tdb, session, r.component_id, "updated", `Supplier ${supplier.name} access removed`);
    }
    return json({ ok: true, count: wanted.size, added: toInsert.length, changed: toUpdate.length, removed: toDelete.length });
  }

  if (action === "getSupplier") {
    if (!isAdmin) return json({ error: "Admin only" }, 403);
    const supplier = await supplierInOrg(String(body.supplier_id ?? ""));
    if (!supplier) return json({ error: "Supplier not found" }, 404);
    const [{ data: userRows }, { data: assignRows }, { data: eventRows }] = await Promise.all([
      db.from("users").select("id, name, email, status, email_verified, created_at, password").eq("supplier_id", supplier.id).order("name"),
      tdb("supplier_components").select("id, component_id, drawings, cad, notes, created_at").eq("supplier_id", supplier.id),
      tdb("supplier_file_events").select("id, user_id, kind, drawing_revision_id, cad_file_id, file_name, at")
        .eq("supplier_id", supplier.id).order("at", { ascending: false }).limit(100),
    ]);
    const assignments = (assignRows || []) as any[];
    const partIds = assignments.map((a) => a.component_id);
    const [{ data: comps }, files] = await Promise.all([
      partIds.length ? tdb("bom_components").select("id, part_number, name, description").in("id", partIds) : Promise.resolve({ data: [] }),
      supplierPartFiles(tdb, partIds),
    ]);
    const compById = new Map<string, any>(((comps || []) as any[]).map((c) => [c.id, c]));
    const parts = assignments.map((a) => {
      const c = compById.get(a.component_id) || {};
      return {
        component_id: a.component_id, part_number: c.part_number || "", name: c.name || "",
        drawings: a.drawings !== false, cad: a.cad === true,
        released_drawings: (files.drawingsByPart.get(a.component_id) || []).length,
        released_cad: files.cadByPart.get(a.component_id)?.revision ?? null,
      };
    }).sort((a, b) => a.part_number.localeCompare(b.part_number, undefined, { numeric: true, sensitivity: "base" }));
    // Name the people and the parts on the audit rows.
    const events = (eventRows || []) as any[];
    const userIds = [...new Set(events.map((e) => e.user_id).filter(Boolean))];
    const revIds = [...new Set(events.map((e) => e.drawing_revision_id).filter(Boolean))];
    const fileIds = [...new Set(events.map((e) => e.cad_file_id).filter(Boolean))];
    const [{ data: eventUsers }, { data: eventRevs }, { data: eventFiles }] = await Promise.all([
      userIds.length ? db.from("users").select("id, name, email").in("id", userIds) : Promise.resolve({ data: [] }),
      revIds.length ? tdb("drawing_revisions").select("id, drawing_id, revision").in("id", revIds) : Promise.resolve({ data: [] }),
      // The letter lives on the revision (0064 dropped cad_model_files.revision).
      fileIds.length ? tdb("cad_model_files").select("id, cad_model_id, cad_model_revision_id").in("id", fileIds) : Promise.resolve({ data: [] }),
    ]);
    const drawingIds = [...new Set(((eventRevs || []) as any[]).map((r) => r.drawing_id))];
    const modelIds = [...new Set(((eventFiles || []) as any[]).map((f) => f.cad_model_id))];
    const cadRevIds = [...new Set(((eventFiles || []) as any[]).map((f) => f.cad_model_revision_id).filter(Boolean))];
    const [{ data: eventDrawings }, { data: eventModels }, { data: eventCadRevs }, { data: eventLinks }] = await Promise.all([
      drawingIds.length ? tdb("drawings").select("id, drawing_number, owner_component_id").in("id", drawingIds) : Promise.resolve({ data: [] }),
      modelIds.length ? tdb("cad_models").select("id, component_id").in("id", modelIds) : Promise.resolve({ data: [] }),
      cadRevIds.length ? tdb("cad_model_revisions").select("id, revision").in("id", cadRevIds) : Promise.resolve({ data: [] }),
      drawingIds.length ? tdb("drawing_components").select("drawing_id, component_id, linked_at").in("drawing_id", drawingIds).order("linked_at", { ascending: true }) : Promise.resolve({ data: [] }),
    ]);
    const userById = new Map(((eventUsers || []) as any[]).map((u) => [u.id, u]));
    const revById = new Map(((eventRevs || []) as any[]).map((r) => [r.id, r]));
    const cadLetter = new Map(((eventCadRevs || []) as any[]).map((r) => [r.id, r.revision]));
    const fileById = new Map(((eventFiles || []) as any[]).map((f) => [f.id, { ...f, revision: cadLetter.get(f.cad_model_revision_id) ?? "" }]));
    const drawingById = new Map(((eventDrawings || []) as any[]).map((d) => [d.id, d]));
    const modelById = new Map(((eventModels || []) as any[]).map((m) => [m.id, m]));
    // A drawing without an owner is named by the first assigned part linked to it.
    const linkedPart = new Map<string, string>();
    for (const l of (eventLinks || []) as any[]) {
      if (compById.has(l.component_id) && !linkedPart.has(l.drawing_id)) linkedPart.set(l.drawing_id, l.component_id);
    }
    const partLabel = (cid: string | null) => {
      const c = cid ? compById.get(cid) : null;
      return c ? `${c.part_number} ${c.name}`.trim() : "";
    };
    const eventsOut = events.map((e) => {
      const u = userById.get(e.user_id);
      let part = "", object = "";
      if (e.kind === "drawing") {
        const r = revById.get(e.drawing_revision_id); const d = r ? drawingById.get(r.drawing_id) : null;
        object = d ? `${d.drawing_number} Issue ${r.revision}` : "";
        part = d ? (partLabel(d.owner_component_id ?? null) || partLabel(linkedPart.get(d.id) ?? null)) : "";
      } else {
        const f = fileById.get(e.cad_file_id); const m = f ? modelById.get(f.cad_model_id) : null;
        object = f ? `STEP Rev ${f.revision}` : ""; part = partLabel(m?.component_id ?? null);
      }
      return {
        id: e.id, at: e.at, kind: e.kind, file_name: e.file_name, object, part,
        user_id: e.user_id, user_name: u?.name || "", user_email: u?.email || "",
        drawing_revision_id: e.drawing_revision_id, cad_file_id: e.cad_file_id,
      };
    });
    // Whether a password is set — the hash itself never leaves the function.
    const users = ((userRows || []) as any[]).map(({ password, ...u }) => ({ ...u, has_password: !!password }));
    return json({ supplier, users, parts, events: eventsOut });
  }

  if (action === "addSupplierUser") {
    if (!isAdmin) return json({ error: "Admin only" }, 403);
    const supplier = await supplierInOrg(String(body.supplier_id ?? ""));
    if (!supplier) return json({ error: "Supplier not found" }, 404);
    const email = String(body.email ?? "").trim().toLowerCase().slice(0, 200);
    const name = String(body.name ?? "").trim().slice(0, 120);
    if (!emailOk(email)) return json({ error: "Enter a valid email address." }, 400);
    const { data: existing } = await db.from("users").select("*").eq("email", email).maybeSingle();
    let user: any;
    if (existing) {
      const assigned = String(existing.role || existing.requested_role || "");
      if (assigned !== "supplier") return json({ error: "That email belongs to an account with another role." }, 409);
      if (existing.supplier_id && existing.supplier_id !== supplier.id) return json({ error: "That account is already linked to another supplier." }, 409);
      const patch: Record<string, unknown> = {
        supplier_id: supplier.id, role: "supplier", status: "approved", updated_at: new Date().toISOString(),
      };
      if (name) patch.name = name;
      const { data, error } = await db.from("users").update(patch).eq("id", existing.id).select("*").maybeSingle();
      if (error) return json({ error: error.message }, 500);
      user = data;
    } else {
      if (!name) return json({ error: "Enter the person's name." }, 400);
      // The admin's invitation is the approval and the address is theirs to
      // prove through the set-password link, which also confirms the email.
      const { data, error } = await db.from("users").insert({
        name, email, requested_role: "supplier", role: "supplier", status: "approved",
        email_verified: true, supplier_id: supplier.id,
      }).select("*").maybeSingle();
      if (error) return json({ error: error.message }, 500);
      user = data;
    }
    // A membership in this organization, so seats and the org members list
    // know the account. The session's tenant itself comes from the supplier.
    const mem = await db.from("memberships").upsert(
      { organization_id: organizationId, user_id: user.id, role: membershipRoleFor("supplier"), status: "active", updated_at: new Date().toISOString() },
      { onConflict: "organization_id,user_id" });
    if (mem.error) return json({ error: mem.error.message }, 500);
    // No password yet = an invitation (a week, single-use); an account that
    // already signs in gets a one-hour reset instead.
    const invite = !user.password;
    const ttl = invite ? INVITE_TTL : RESET_TTL;
    const set_password_url = await resetLinkFor(user.id, "supplier", ttl, invite);
    const emailed = await sendPasswordEmail(user.email, user.name, set_password_url, ttlText(ttl));
    return json({ user: stripUser(user), emailed, set_password_url, invite, expires: ttlText(ttl) });
  }

  // A fresh set-password link for a supplier user, from the Users modal: the
  // first link was missed (it lived an hour until 2026-11-26) or has expired.
  // No password yet = still an invitation → a week; a reset otherwise → an
  // hour. The link is always returned so the admin can forward it by hand.
  if (action === "supplierUserResetLink") {
    if (!isAdmin) return json({ error: "Admin only" }, 403);
    const user_id = String(body.user_id ?? "");
    if (!user_id) return json({ error: "user_id required" }, 400);
    const { data: u } = await db.from("users").select("id, name, email, role, status, supplier_id, password").eq("id", user_id).maybeSingle();
    // Only a supplier user of THIS organization's supplier; anything else is "not found".
    if (!u || u.role !== "supplier" || !u.supplier_id || !(await supplierInOrg(u.supplier_id))) return json({ error: "User not found" }, 404);
    if (u.status === "disabled") return json({ error: "That account is disabled — add the user again to re-enable it." }, 409);
    const invite = !u.password;
    const ttl = invite ? INVITE_TTL : RESET_TTL;
    const set_password_url = await resetLinkFor(u.id, "supplier", ttl, invite);
    const emailed = await sendPasswordEmail(u.email, u.name, set_password_url, ttlText(ttl));
    return json({ ok: true, set_password_url, emailed, invite, expires: ttlText(ttl) });
  }

  if (action === "removeSupplierUser") {
    if (!isAdmin) return json({ error: "Admin only" }, 403);
    const user_id = String(body.user_id ?? "");
    if (!user_id) return json({ error: "user_id required" }, 400);
    const { data: u } = await db.from("users").select("id, supplier_id").eq("id", user_id).maybeSingle();
    // The user must belong to a supplier of THIS organization; anything else is
    // "not found", so one tenant's admin learns nothing about another's accounts.
    if (!u || !u.supplier_id || !(await supplierInOrg(u.supplier_id))) return json({ error: "User not found" }, 404);
    const { error } = await db.from("users").update({ supplier_id: null, status: "disabled", updated_at: new Date().toISOString() }).eq("id", user_id);
    if (error) return json({ error: error.message }, 500);
    // The seat goes too: the membership is suspended the way orgUpdateMember does it.
    const mem = await db.from("memberships").update({ status: "suspended", updated_at: new Date().toISOString() })
      .eq("user_id", user_id).eq("organization_id", organizationId);
    if (mem.error) return json({ error: mem.error.message }, 500);
    return json({ ok: true });
  }

  if (action === "adminViewAsSupplier") {
    if (!isAdmin) return json({ error: "Admin only" }, 403);
    const supplier = await supplierInOrg(String(body.supplier_id ?? ""));
    if (!supplier) return json({ error: "Supplier not found" }, 404);
    // The platformImpersonate pattern: time-boxed, least privilege (role
    // supplier, no admin), the actor on the token. uid stays the admin's so
    // the file events this session causes carry the admin's user_id.
    const IMP_TTL = 30 * 60;
    const expIso = new Date((Math.floor(Date.now() / 1000) + IMP_TTL) * 1000).toISOString();
    const token = await issueSession({
      role: "supplier", admin: false, org: organizationId, sid: supplier.id, imp: true,
      actor: session.email ?? session.uid ?? "admin", uid: session.uid ?? null, email: session.email ?? null,
      urole: "supplier", mrole: membershipRoleFor("supplier"),
    }, IMP_TTL);
    try {
      await db.from("platform_audit").insert({ actor_user_id: session.uid ?? null, actor_email: session.email ?? null, action: "supplier_view_as", target_organization_id: organizationId, detail: { supplier_id: supplier.id, supplier_name: supplier.name, expires_at: expIso } });
    } catch { /* the audit of the preview is best-effort; the file events are not */ }
    return json({ token, supplier: { id: supplier.id, name: supplier.name }, expires_at: expIso });
  }

  // ================= Stage 3: Organization management ====================
  // Org Admins manage their OWN organization's members / invitations /
  // settings; "platform owner" = an admin of the seed (operator) organization.
  const MEMBERSHIP_ROLES = ["org_admin", "manager", "reviewer", "collaborator"];

  if (action === "orgMembers") {
    if (!isAdmin) return json({ error: "Admin only" }, 403);
    const { data, error } = await db.from("memberships")
      .select("id, role, status, created_at, user:user_id(id, name, email, status)")
      .eq("organization_id", organizationId).order("created_at");
    if (error) return json({ error: (/does not exist|schema cache|Could not find/i.test(error.message)) ? "The membership tables aren't set up yet — run the Stage 1 SQL first." : error.message }, 500);
    const members = (data ?? []).map((m: any) => ({
      membership_id: m.id, role: m.role, status: m.status, created_at: m.created_at,
      user_id: m.user?.id, name: m.user?.name || "", email: m.user?.email || "", account_status: m.user?.status || "",
    }));
    return json({ members });
  }

  if (action === "orgInviteMember") {
    if (!isAdmin) return json({ error: "Admin only" }, 403);
    const email = String(body.email ?? "").trim().toLowerCase();
    const role = String(body.role ?? "collaborator");
    if (!emailOk(email)) return json({ error: "Enter a valid email address." }, 400);
    if (!MEMBERSHIP_ROLES.includes(role)) return json({ error: "Invalid role" }, 400);
    // Global user identity — reuse an existing account, or create one. The org
    // admin's invite IS the approval (status=approved); the invitee still sets a
    // password (email_verified stays false until they do).
    let { data: u } = await db.from("users").select("id,email,name,status").eq("email", email).maybeSingle();
    let created = false;
    if (!u) {
      const assignedRole = role === "org_admin" ? "admin" : role === "manager" ? "internal" : role === "reviewer" ? "reviewer" : "supplier";
      const ins = await db.from("users").insert({ name: email.split("@")[0], email, requested_role: assignedRole, role: assignedRole, status: "approved", email_verified: false }).select("id,email,name").maybeSingle();
      if (ins.error) return json({ error: ins.error.message }, 500);
      u = ins.data as any; created = true;
    }
    const up = await db.from("memberships").upsert({ organization_id: organizationId, user_id: u!.id, role, status: "active", updated_at: new Date().toISOString() }, { onConflict: "organization_id,user_id" });
    if (up.error) return json({ error: up.error.message }, 500);
    await db.from("invitations").upsert({ organization_id: organizationId, email, role, status: "pending", invited_by: session.uid ?? null }, { onConflict: "organization_id,email" });
    let emailed = false, setUrl = "";
    if (created) { setUrl = await resetLinkFor(u!.id); emailed = await sendPasswordEmail(u!.email, u!.name, setUrl); }
    return json({ ok: true, created, emailed, setUrl: emailed ? "" : setUrl, role });
  }

  if (action === "orgUpdateMember") {
    if (!isAdmin) return json({ error: "Admin only" }, 403);
    const membershipId = String(body.membershipId ?? "");
    if (!membershipId) return json({ error: "membershipId required" }, 400);
    const { data: m } = await db.from("memberships").select("id, user_id, organization_id").eq("id", membershipId).maybeSingle();
    if (!m || m.organization_id !== organizationId) return json({ error: "Member not found" }, 404); // no cross-tenant edits
    if (m.user_id && m.user_id === session.uid) return json({ error: "You can't change your own membership here." }, 400);
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (body.role !== undefined) { if (!MEMBERSHIP_ROLES.includes(String(body.role))) return json({ error: "Invalid role" }, 400); patch.role = String(body.role); }
    if (body.status !== undefined) { if (!["active", "suspended", "invited"].includes(String(body.status))) return json({ error: "Invalid status" }, 400); patch.status = String(body.status); }
    const { error } = await db.from("memberships").update(patch).eq("id", membershipId).eq("organization_id", organizationId);
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }

  if (action === "orgSettings") {
    if (!isAdmin) return json({ error: "Admin only" }, 403);
    const { data: o } = await db.from("organizations").select("id,name,slug,status,plan,created_at").eq("id", organizationId).maybeSingle();
    const { count } = await db.from("memberships").select("id", { count: "exact", head: true }).eq("organization_id", organizationId).eq("status", "active");
    return json({ organization: o || null, activeMembers: count ?? 0 });
  }

  if (action === "orgUpdateSettings") {
    if (!isAdmin) return json({ error: "Admin only" }, 403);
    const patch: Record<string, unknown> = {};
    if (body.name !== undefined) patch.name = String(body.name).slice(0, 160);
    if (!Object.keys(patch).length) return json({ error: "Nothing to update" }, 400);
    const { error } = await db.from("organizations").update(patch).eq("id", organizationId);
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }

  // ================= Stage 3: Internal Admin Console + impersonation ======
  if (action === "platformTenants") {
    if (!isPlatformOwner) return json({ error: "Platform operators only" }, 403);
    const { data: orgs, error } = await db.from("organizations").select("id,name,slug,status,plan,created_at").order("created_at");
    if (error) return json({ error: error.message }, 500);
    const { data: mem } = await db.from("memberships").select("organization_id, status");
    const counts: Record<string, number> = {};
    for (const m of mem ?? []) if (m.status === "active") counts[m.organization_id] = (counts[m.organization_id] || 0) + 1;
    const tenants = (orgs ?? []).map((o: any) => ({ ...o, active_members: counts[o.id] || 0, is_seed: o.id === RUSHROOM_ORG_ID }));
    return json({ tenants });
  }

  if (action === "platformSetTenantStatus") {
    if (!isPlatformOwner) return json({ error: "Platform operators only" }, 403);
    const orgId = String(body.organizationId ?? "");
    const status = String(body.status ?? "");
    if (!orgId || !["trial", "active", "past_due", "suspended", "cancelled"].includes(status)) return json({ error: "Valid organizationId and status required" }, 400);
    if (orgId === RUSHROOM_ORG_ID) return json({ error: "The operator organization can't be suspended." }, 400);
    const { error } = await db.from("organizations").update({ status }).eq("id", orgId);
    if (error) return json({ error: error.message }, 500);
    await db.from("platform_audit").insert({ actor_user_id: session.uid ?? null, actor_email: session.email ?? null, action: "tenant_status_change", target_organization_id: orgId, detail: { status } });
    return json({ ok: true });
  }

  if (action === "platformImpersonate") {
    if (!isPlatformOwner) return json({ error: "Platform operators only" }, 403);
    const orgId = String(body.organizationId ?? "");
    const reason = String(body.reason ?? "").slice(0, 300);
    if (!orgId) return json({ error: "organizationId required" }, 400);
    const { data: o } = await db.from("organizations").select("id,name,status").eq("id", orgId).maybeSingle();
    if (!o) return json({ error: "Organization not found" }, 404);
    const IMP_TTL = 30 * 60; // time-boxed: 30 minutes
    const expIso = new Date((Math.floor(Date.now() / 1000) + IMP_TTL) * 1000).toISOString();
    // Least privilege: act as a non-admin member of the target tenant.
    const token = await issueSession({ role: "rushroom", admin: false, org: orgId, imp: true, actor: session.email ?? session.uid ?? "operator", urole: "support" }, IMP_TTL);
    await db.from("platform_audit").insert({ actor_user_id: session.uid ?? null, actor_email: session.email ?? null, action: "impersonate_start", target_organization_id: orgId, detail: { reason, expires_at: expIso } });
    return json({ ok: true, token, organization: { id: o.id, name: o.name }, expires_at: expIso });
  }

  if (action === "platformAudit") {
    if (!isPlatformOwner) return json({ error: "Platform operators only" }, 403);
    const limit = Math.min(2000, Math.max(1, Number(body.limit) || 100)); // higher for export
    const { data, error } = await db.from("platform_audit")
      .select("id, actor_email, action, target_organization_id, detail, created_at")
      .order("created_at", { ascending: false }).limit(limit);
    if (error) return json({ error: error.message }, 500);
    return json({ entries: data ?? [] });
  }

  // --- Stage 4: plan & usage for the caller's org (Org Admin) -------------
  if (action === "orgBilling") {
    if (!isAdmin) return json({ error: "Admin only" }, 403);
    const plan = await getPlan();
    const p = planOf(plan);
    const period = usagePeriod();
    const used = await aiTokensUsed(organizationId, period);
    let seats = 0;
    try { const { count } = await db.from("memberships").select("id", { count: "exact", head: true }).eq("organization_id", organizationId).eq("status", "active"); seats = count ?? 0; } catch { /* memberships absent */ }
    return json({
      plan, plan_label: p.label, features: p.features, period,
      ai: { used, limit: p.aiTokensPerMonth },
      seats: { used: seats, limit: p.maxSeats },
      plans: PLAN_IDS.map((id) => ({ id, label: PLANS[id].label, features: PLANS[id].features, aiTokensPerMonth: PLANS[id].aiTokensPerMonth, maxSeats: PLANS[id].maxSeats })),
    });
  }

  // --- Stage 4: set a tenant's plan (Platform operator) ------------------
  if (action === "platformSetTenantPlan") {
    if (!isPlatformOwner) return json({ error: "Platform operators only" }, 403);
    const orgId = String(body.organizationId ?? "");
    const plan = String(body.plan ?? "");
    if (!orgId || !PLAN_IDS.includes(plan)) return json({ error: "Valid organizationId and plan required" }, 400);
    const { error } = await db.from("organizations").update({ plan }).eq("id", orgId);
    if (error) return json({ error: error.message }, 500);
    await db.from("platform_audit").insert({ actor_user_id: session.uid ?? null, actor_email: session.email ?? null, action: "tenant_plan_change", target_organization_id: orgId, detail: { plan } });
    return json({ ok: true });
  }

  if (action === "data") {
    const [{ data: steps }, { data: documents }] = await Promise.all([
      tdb("steps").select("*").order("step"),
      tdb("documents").select("*").order("sort").order("category"),
    ]);
    const s = role === "supplier" ? (steps ?? []).filter((r) => isSupplierStep(r.audience)) : (steps ?? []);
    const d = role === "supplier" ? (documents ?? []).filter((r) => isSupplierStep(r.audience)) : (documents ?? []);
    // Attach an "open" link: a short-lived signed URL for files stored here, or
    // the external URL for legacy/Drive-linked documents.
    const docs = await Promise.all(d.map(async (doc) => {
      // Documents are version-managed: attach the version history (newest first)
      // with signed links, and use the latest as the current file.
      let versions: any[] = [];
      const { data: vs } = await tdb("document_versions").select("*").eq("document_id", doc.id).order("created_at", { ascending: false });
      versions = await Promise.all((vs ?? []).map(async (v) => {
        const { data: s } = await db.storage.from(DOC_BUCKET).createSignedUrl(v.storage_path, 60 * 60);
        return { ...v, open_url: s?.signedUrl ?? "" };
      }));
      let open_url = "";
      if (versions.length) open_url = versions[0].open_url;
      else if (doc.storage_path) { const { data: s } = await db.storage.from(DOC_BUCKET).createSignedUrl(doc.storage_path, 60 * 60); open_url = s?.signedUrl ?? ""; }
      else open_url = doc.url || "";
      return { ...doc, open_url, versions };
    }));

    const allStandardVersionIds = docs.flatMap((doc) => (doc.versions || []).flatMap((v: any) => Array.isArray(v.source_standard_version_ids) ? v.source_standard_version_ids : []));
    const allSourceDocumentVersionIds = docs.flatMap((doc) => (doc.versions || []).map((v: any) => v.source_document_version_id).filter(Boolean));
    const standardVersionMap = new Map<string, any>();
    if (allStandardVersionIds.length) {
      const uniq = [...new Set(allStandardVersionIds)];
      const { data: vs } = await tdb("standard_versions").select("*, standard:standard_id(code,title)").in("id", uniq);
      for (const v of vs ?? []) standardVersionMap.set(v.id, v);
    }
    const sourceVersionMap = new Map<string, any>();
    if (allSourceDocumentVersionIds.length) {
      const uniq = [...new Set(allSourceDocumentVersionIds)];
      const { data: sv } = await tdb("document_versions").select("id,document_id,version,file_name,created_at").in("id", uniq);
      for (const v of sv ?? []) sourceVersionMap.set(v.id, v);
    }
    const enrichedDocs = docs.map((doc) => ({
      ...doc,
      versions: (doc.versions || []).map((v: any) => ({
        ...v,
        source_standard_versions: (Array.isArray(v.source_standard_version_ids) ? v.source_standard_version_ids : []).map((id: string) => standardVersionMap.get(id)).filter(Boolean),
        source_document_version: v.source_document_version_id ? sourceVersionMap.get(v.source_document_version_id) : null,
      })),
    }));

    return json({ role, steps: s, documents: enrichedDocs });
  }

  if (action === "setStatus") {
    const step = Number(body.step);
    const status = String(body.status ?? "").trim();
    if (!step || !status) return json({ error: "step and status required" }, 400);
    const { data: row } = await tdb("steps").select("audience").eq("step", step).maybeSingle();
    if (!row) return json({ error: "Unknown step" }, 404);
    if (role === "supplier" && !isSupplierStep(row.audience)) return json({ error: "Not allowed for this step" }, 403);
    // A supplier's change names the company and the account, not a typed label.
    let by = "rushroom";
    if (role === "supplier") {
      const { data: sup } = typeof session.sid === "string" && session.sid
        ? await tdb("suppliers").select("name").eq("id", session.sid).maybeSingle() : { data: null };
      const who = [sup?.name, session.email].filter(Boolean).join(" · ");
      by = who ? `supplier (${who.slice(0, 120)})` : "supplier";
    }
    const { error } = await tdb("steps").update({ status, updated_at: new Date().toISOString(), updated_by: by }).eq("step", step);
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true, step, status });
  }

  // --- action-plan management (Rushroom only) -----------------------------
  if (action === "addStep") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    // NB: the step's action text travels as `actionText` to avoid colliding with
    // the request router field `action`.
    const action_ = String(body.actionText ?? "").trim();
    if (!action_) return json({ error: "action text required" }, 400);
    const { data: maxRow } = await tdb("steps").select("step").order("step", { ascending: false }).limit(1).maybeSingle();
    const step = (maxRow?.step ?? 0) + 1;
    const audience = Array.isArray(body.audience) && body.audience.length ? body.audience.map((a: unknown) => String(a)) : ["internal"];
    const lp = body.lifecyclePhase && LIFECYCLE_PHASES.includes(String(body.lifecyclePhase)) ? String(body.lifecyclePhase) : null;
    const sc = body.scope && COMPLIANCE_SCOPES.includes(String(body.scope)) ? String(body.scope) : null;
    const row: Record<string, unknown> = {
      step,
      phase: String(body.phase ?? "Unphased").slice(0, 120) || "Unphased",
      action: action_.slice(0, 1000),
      owner: String(body.owner ?? "").slice(0, 200),
      where_how: String(body.where ?? "").slice(0, 300),
      evidence: String(body.evidence ?? "").slice(0, 400),
      folder: String(body.folder ?? "").slice(0, 80),
      priority: String(body.priority ?? "").slice(0, 80),
      status: String(body.status ?? "Open").slice(0, 80) || "Open",
      audience,
      lifecycle_phase: lp, scope: sc,
      updated_by: "rushroom",
    };
    let res = await tdb("steps").insert(row);
    if (res.error && /lifecycle_phase|scope|classification/i.test(res.error.message || "")) {
      const clean = { ...row }; delete clean.lifecycle_phase; delete clean.scope;
      res = await tdb("steps").insert(clean);
    }
    if (res.error) return json({ error: res.error.message }, 500);
    return json({ ok: true, step });
  }

  if (action === "updateStep") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const step = Number(body.step);
    if (!step) return json({ error: "step required" }, 400);
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString(), updated_by: "rushroom" };
    const limits: Record<string, number> = { phase: 120, owner: 200, priority: 80, status: 80, evidence: 400, folder: 80 };
    for (const k of Object.keys(limits)) if (body[k] !== undefined) patch[k] = String(body[k]).slice(0, limits[k]);
    if (body.actionText !== undefined) patch.action = String(body.actionText).slice(0, 1000);
    if (body.where !== undefined) patch.where_how = String(body.where).slice(0, 300);
    if (Array.isArray(body.audience)) patch.audience = body.audience.length ? body.audience.map((a: unknown) => String(a)) : ["internal"];
    if (body.lifecyclePhase !== undefined) patch.lifecycle_phase = body.lifecyclePhase && LIFECYCLE_PHASES.includes(String(body.lifecyclePhase)) ? String(body.lifecyclePhase) : null;
    if (body.scope !== undefined) patch.scope = body.scope && COMPLIANCE_SCOPES.includes(String(body.scope)) ? String(body.scope) : null;
    let res = await tdb("steps").update(patch).eq("step", step);
    if (res.error && /lifecycle_phase|scope|classification/i.test(res.error.message || "")) {
      const clean = { ...patch }; delete clean.lifecycle_phase; delete clean.scope;
      res = await tdb("steps").update(clean).eq("step", step);
    }
    if (res.error) return json({ error: res.error.message }, 500);
    return json({ ok: true, step });
  }

  if (action === "deleteStep") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const step = Number(body.step);
    if (!step) return json({ error: "step required" }, 400);
    const { error } = await tdb("steps").delete().eq("step", step);
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }

  if (action === "uploadUrl") {
    const path = `${orgPrefix}${role}/${Date.now()}-${safeName(String(body.fileName ?? "file"))}`;
    const { data, error } = await db.storage.from(BUCKET).createSignedUploadUrl(path);
    if (error) return json({ error: error.message }, 500);
    return json({ signedUrl: data.signedUrl, token: data.token, path });
  }

  if (action === "recordUpload") {
    const path = String(body.path ?? "");
    const fileName = String(body.fileName ?? "");
    if (!path || !fileName) return json({ error: "path and fileName required" }, 400);
    // Defence-in-depth: a recorded file must live under this tenant's prefix.
    if (!path.startsWith(orgPrefix)) return json({ error: "Invalid upload path for this organization" }, 400);
    // Who sent it comes from the signed session (migration 0066), never from
    // the free-text "Your company" label — that stays as what the sender typed.
    const { error } = await tdb("uploads").insert({
      step: body.step ? Number(body.step) : null,
      uploaded_role: role,
      supplier_label: String(body.supplierLabel ?? "").slice(0, 120),
      supplier_id: role === "supplier" && typeof session.sid === "string" && session.sid ? session.sid : null,
      user_id: typeof session.uid === "string" && session.uid ? session.uid : null,
      file_path: path,
      file_name: fileName.slice(0, 200),
      note: String(body.note ?? "").slice(0, 500),
    });
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }

  // --- document library management (Rushroom only) ------------------------
  if (action === "docUploadUrl") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const path = `${orgPrefix}${Date.now()}-${safeName(String(body.fileName ?? "file"))}`;
    const { data, error } = await db.storage.from(DOC_BUCKET).createSignedUploadUrl(path);
    if (error) return json({ error: error.message }, 500);
    return json({ signedUrl: data.signedUrl, token: data.token, path });
  }

  if (action === "addDocument") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const name = String(body.name ?? "").trim();
    if (!name) return json({ error: "name required" }, 400);
    const audience = Array.isArray(body.audience) && body.audience.length
      ? body.audience.map((a: unknown) => String(a)) : ["internal"];
    const kind = body.kind === "operational" ? "operational" : "template";
    const storagePath = String(body.storagePath ?? "").slice(0, 400);
    const lp = body.lifecyclePhase && LIFECYCLE_PHASES.includes(String(body.lifecyclePhase)) ? String(body.lifecyclePhase) : null;
    const sc = body.scope && COMPLIANCE_SCOPES.includes(String(body.scope)) ? String(body.scope) : null;
    const docRow: Record<string, unknown> = {
      category: (String(body.category ?? "").trim() || "Uncategorised").slice(0, 80),
      name: name.slice(0, 200),
      url: String(body.url ?? "").slice(0, 1000),
      storage_path: storagePath,
      kind,
      audience,
      lifecycle_phase: lp, scope: sc,
      classification_ai_generated: false,
    };
    let ins = await tdb("documents").insert(docRow).select("id").maybeSingle();
    if (ins.error && /lifecycle_phase|scope|classification/i.test(ins.error.message || "")) {
      const clean = { ...docRow }; delete clean.lifecycle_phase; delete clean.scope; delete clean.classification_ai_generated;
      ins = await tdb("documents").insert(clean).select("id").maybeSingle();
    }
    const doc = ins.data; const error = ins.error;
    if (error) return json({ error: error.message }, 500);
    // All documents are version-managed from the first upload onward.
    if (doc?.id) {
      const versionLabel = String(body.version ?? "").slice(0, 80);
      const fileName = String(body.fileName ?? "file").slice(0, 200);
      if (storagePath || versionLabel || fileName) {
        await insertDocumentVersion(tdb, {
          document_id: doc.id, version: versionLabel,
          file_name: fileName, storage_path: storagePath,
          notes: String(body.notes ?? "").slice(0, 1000), uploaded_by: "rushroom",
        });
      }
    }
    return json({ ok: true, id: doc?.id });
  }

  if (action === "createOperationalDocumentFromTemplate") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const templateDocumentId = String(body.templateDocumentId ?? "");
    if (!templateDocumentId) return json({ error: "templateDocumentId required" }, 400);

    const { data: templateDoc, error: templateErr } = await tdb("documents").select("id,name,category,url,storage_path,audience").eq("id", templateDocumentId).maybeSingle();
    if (templateErr || !templateDoc) return json({ error: "Template not found" }, 404);

    const { data: latestTemplateVersion } = await tdb("document_versions").select("id").eq("document_id", templateDocumentId).order("created_at", { ascending: false }).limit(1).maybeSingle();
    const sourceDocumentVersionId = latestTemplateVersion?.id || null;

    const name = String(body.name ?? "").trim() || `${templateDoc.name || "Template"} — As Operated`;
    const audience = Array.isArray(templateDoc.audience) && templateDoc.audience.length ? templateDoc.audience : ["internal"];
    const { data: doc, error } = await tdb("documents").insert({
      category: String(templateDoc.category ?? "Uncategorised").slice(0, 80),
      name: name.slice(0, 200),
      url: String(templateDoc.url ?? "").slice(0, 1000),
      storage_path: String(templateDoc.storage_path ?? "").slice(0, 400),
      kind: "operational",
      audience,
    }).select("id").maybeSingle();
    if (error) return json({ error: error.message }, 500);

    const version = String(body.version ?? "v1").trim() || "v1";
    const notes = String(body.notes ?? "").slice(0, 1000);
    if (doc?.id && templateDoc.storage_path) {
      await insertDocumentVersion(tdb, {
        document_id: doc.id,
        version: version.slice(0, 80),
        file_name: String(templateDoc.name || "template").slice(0, 200),
        storage_path: templateDoc.storage_path,
        notes,
        uploaded_by: "rushroom",
        source_document_version_id: sourceDocumentVersionId,
      });
    }
    return json({ ok: true, id: doc?.id });
  }

  if (action === "suggestDocumentVersion") {
    // Moved to portal-ai (2026-09-16). A client still posting it here is stale.
    return json({ error: "Action 'suggestDocumentVersion' moved to portal-ai. Refresh the page to pick up the new client.", moved_to: "portal-ai" }, 421);
  }

  if (action === "publishDocumentDraft") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const document_id = String(body.documentId ?? "").trim();
    const path = String(body.path ?? "");
    const draftText = String(body.draftText ?? "");
    const fileName = String(body.fileName ?? "draft.md");
    if (!path || !draftText.trim()) return json({ error: "path and draftText required" }, 400);

    const approvedChanges = Array.isArray(body.approvedChanges) ? body.approvedChanges : [];
    const noteText = [String(body.notes ?? "").slice(0, 1000), approvedChanges.length ? `Approved changes: ${approvedChanges.join(", ")}` : ""].filter(Boolean).join("\n");
    const sourceStandardVersionIds = Array.isArray(body.sourceStandardVersionIds) ? body.sourceStandardVersionIds.filter((v: unknown) => String(v ?? "").trim()) : [];
    let sourceDocumentVersionId = String(body.sourceDocumentVersionId ?? "").trim() || "";

    let targetDocumentId = document_id;
    if (!targetDocumentId) {
      const name = String(body.newDocumentName ?? "").trim() || "New As Operated";
      const templateDocumentId = String(body.templateDocumentId ?? "").trim();
      const category = String(body.category ?? "").trim() || (templateDocumentId ? "Uncategorised" : "Uncategorised");
      const audience = Array.isArray(body.audience) && body.audience.length ? body.audience.map((a: unknown) => String(a)) : ["internal"];
      let templateDoc: any = null;
      if (templateDocumentId) {
        const { data: found } = await tdb("documents").select("id,category,audience,storage_path").eq("id", templateDocumentId).maybeSingle();
        templateDoc = found;
      }
      const { data: doc, error: insertErr } = await tdb("documents").insert({
        category: String(templateDoc?.category ?? category).slice(0, 80),
        name: name.slice(0, 200),
        url: "",
        storage_path: path,
        kind: "operational",
        audience: Array.isArray(templateDoc?.audience) && templateDoc.audience.length ? templateDoc.audience : audience,
      }).select("id").maybeSingle();
      if (insertErr) return json({ error: insertErr.message }, 500);
      targetDocumentId = doc?.id || "";
      if (!sourceDocumentVersionId && templateDocumentId) {
        const { data: latestTemplateVersion } = await tdb("document_versions").select("id").eq("document_id", templateDocumentId).order("created_at", { ascending: false }).limit(1).maybeSingle();
        sourceDocumentVersionId = latestTemplateVersion?.id || "";
      }
    }
    if (!targetDocumentId) return json({ error: "documentId or newDocumentName required" }, 400);
    if (!sourceDocumentVersionId && document_id) {
      const { data: latestSourceVersion } = await tdb("document_versions").select("id").eq("document_id", document_id).order("created_at", { ascending: false }).limit(1).maybeSingle();
      sourceDocumentVersionId = latestSourceVersion?.id || "";
    }

    const { error: insertErr } = await insertDocumentVersion(tdb, {
      document_id: targetDocumentId,
      version: String(body.version ?? "AI draft").slice(0, 80),
      file_name: fileName.slice(0, 200),
      storage_path: path,
      notes: noteText.slice(0, 1000),
      uploaded_by: "rushroom",
      source_document_version_id: sourceDocumentVersionId || null,
      source_standard_version_ids: sourceStandardVersionIds.length ? sourceStandardVersionIds : [],
    });
    if (insertErr) return json({ error: insertErr.message }, 500);
    await tdb("documents").update({ storage_path: path }).eq("id", targetDocumentId);
    return json({ ok: true, id: targetDocumentId });
  }

  if (action === "addDocumentVersion") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const document_id = String(body.documentId ?? "");
    const path = String(body.path ?? "");
    const fileName = String(body.fileName ?? "");
    const sourceStandardVersionIds = Array.isArray(body.sourceStandardVersionIds) ? body.sourceStandardVersionIds.filter((v: unknown) => String(v ?? "").trim()) : [];
    const sourceDocumentVersionId = String(body.sourceDocumentVersionId ?? "").trim() || null;
    if (!document_id || !path || !fileName) return json({ error: "documentId, path, fileName required" }, 400);
    const { error, version: newVersion, versionId } = await insertDocumentVersion(tdb, {
      document_id, version: String(body.version ?? "").slice(0, 80),
      file_name: fileName.slice(0, 200), storage_path: path,
      notes: String(body.notes ?? "").slice(0, 1000), uploaded_by: "rushroom",
      source_document_version_id: sourceDocumentVersionId,
      source_standard_version_ids: sourceStandardVersionIds.length ? sourceStandardVersionIds : [],
    });
    if (error) return json({ error: error.message }, 500);
    await tdb("documents").update({ storage_path: path }).eq("id", document_id); // keep current pointer in sync

    // PROP-043: a document revision is a change to every BOM node that links
    // it. Previously this action touched document_versions and nothing else, so
    // uploading Rev C of a drawing left the component's Change Log unchanged.
    // newVersion is the RESOLVED label — body.version is blank whenever the
    // version was auto-numbered, which is the default path from the UI.
    const audit = await recordDocumentRevision(tdb, session, document_id, newVersion, versionId);

    // PROP-044: when the revision is uploaded from a part's Documents tab, that
    // part's link follows the new revision — the user's intent is "this part now
    // uses the new drawing", and leaving it pointing at the old one would show
    // the row as stale the instant they uploaded it. Only the part they are
    // standing on advances; the others keep their link and surface a "newer
    // revision available" marker, which is the signal their owner needs rather
    // than a silent substitution.
    let advanced = false;
    const advanceFor = String(body.advance_component_id ?? "").trim();
    if (advanceFor && versionId) {
      const { data: priorVers } = await tdb("document_versions").select("id").eq("document_id", document_id);
      const priorIds = (priorVers || []).map((v: any) => v.id).filter((id: string) => id !== versionId);
      if (priorIds.length) {
        const { error: advErr } = await tdb("component_documents")
          .update({ document_version_id: versionId })
          .eq("component_id", advanceFor).in("document_version_id", priorIds);
        advanced = !advErr;
      }
    }
    return json({ ok: true, version: newVersion, advanced, ...audit });
  }

  if (action === "updateDocument") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const id = String(body.id ?? "");
    if (!id) return json({ error: "id required" }, 400);
    const patch: Record<string, unknown> = {};
    if (body.kind !== undefined) patch.kind = body.kind === "operational" ? "operational" : "template";
    if (body.name !== undefined) patch.name = String(body.name).slice(0, 200);
    if (body.category !== undefined) patch.category = String(body.category).slice(0, 80);
    if (Array.isArray(body.audience)) patch.audience = body.audience.length ? body.audience.map((a: unknown) => String(a)) : ["internal"];
    if (!Object.keys(patch).length) return json({ error: "nothing to update" }, 400);
    const { error } = await tdb("documents").update(patch).eq("id", id);
    if (error) return json({ error: error.message }, 500);
    // Moving a single-file template into the versioned operational track: seed v1.
    if (patch.kind === "operational") {
      const { data: doc } = await tdb("documents").select("storage_path").eq("id", id).maybeSingle();
      const { count } = await tdb("document_versions").select("id", { count: "exact", head: true }).eq("document_id", id);
      if (doc?.storage_path && !count) {
        await tdb("document_versions").insert({
          document_id: id, version: "v1", file_name: (doc.storage_path.split("/").pop() || "file"),
          storage_path: doc.storage_path, uploaded_by: "rushroom",
        });
      }
    }
    return json({ ok: true });
  }

  // Permanently delete a document + all its versions and stored files.
  // Documents are normally immutable; deletion is a super-user (admin) power.
  // Accepts a single { id } or bulk { ids: [...] }. Removes the files from the
  // documents bucket via the Storage API, then deletes the row (which cascades
  // to document_versions → as_operates_interpretations → passport links).
  if (action === "deleteDocument") {
    if (!isAdmin) return json({ error: "Only an administrator can delete documents." }, 403);
    const ids = Array.isArray(body.ids) ? body.ids.map((x: unknown) => String(x)) : (body.id ? [String(body.id)] : []);
    if (!ids.length) return json({ error: "id or ids required" }, 400);
    let deletedDocs = 0, deletedFiles = 0;
    const errors: any[] = [];
    for (const id of ids) {
      const { data: doc } = await tdb("documents").select("id, storage_path").eq("id", id).maybeSingle();
      if (!doc) { errors.push({ id, error: "not found" }); continue; }
      const { data: vers } = await tdb("document_versions").select("storage_path").eq("document_id", id);
      const paths = [doc.storage_path, ...((vers ?? []).map((v: any) => v.storage_path))].filter((p: unknown): p is string => typeof p === "string" && p.trim() !== "");
      if (paths.length) { try { const { error: rmErr } = await db.storage.from(DOC_BUCKET).remove(paths); if (!rmErr) deletedFiles += paths.length; } catch { /* file cleanup best-effort */ } }
      const { error } = await tdb("documents").delete().eq("id", id);
      if (error) { errors.push({ id, error: error.message }); continue; }
      deletedDocs++;
    }
    return json({ ok: true, deletedDocuments: deletedDocs, deletedFiles, errors });
  }

  // --- Standards & Regulations register -----------------------------------
  if (action === "standards") {
    const { data: stds } = await tdb("standards").select("*").order("code");
    const list = role === "supplier" ? (stds ?? []).filter((s) => isSupplierStep(s.audience)) : (stds ?? []);
    const ids = list.map((s) => s.id);
    let versions: any[] = [];
    if (ids.length) {
      const { data: vs } = await tdb("standard_versions").select("*").in("standard_id", ids).order("created_at", { ascending: false });
      versions = vs ?? [];
    }
    const withUrls = await Promise.all(versions.map(async (v) => {
      const { data: signed } = await db.storage.from(STD_BUCKET).createSignedUrl(v.storage_path, 60 * 60);
      return { ...v, open_url: signed?.signedUrl ?? "" };
    }));
    const byStd: Record<string, any[]> = {};
    for (const v of withUrls) (byStd[v.standard_id] ||= []).push(v);
    const result = list.map((s) => ({ ...s, versions: byStd[s.id] ?? [] }));
    return json({ role, standards: result });
  }

  if (action === "addStandard") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const code = String(body.code ?? "").trim();
    const title = String(body.title ?? "").trim();
    if (!code && !title) return json({ error: "code or title required" }, 400);
    const audience = Array.isArray(body.audience) && body.audience.length ? body.audience.map((a: unknown) => String(a)) : ["internal"];
    const row: Record<string, unknown> = {
      code: code.slice(0, 120), title: title.slice(0, 300), category: String(body.category ?? "").slice(0, 80), audience,
      reg_type: String(body.regType ?? "").slice(0, 60),
      jurisdiction: String(body.jurisdiction ?? "").slice(0, 60),
    };
    let res = await tdb("standards").insert(row).select("id").maybeSingle();
    // Self-heal if the optional reg_type / jurisdiction columns aren't added yet.
    if (res.error && /reg_type|jurisdiction/.test(res.error.message || "")) {
      const { reg_type: _r, jurisdiction: _j, ...base } = row;
      res = await tdb("standards").insert(base).select("id").maybeSingle();
    }
    if (res.error) return json({ error: res.error.message }, 500);
    return json({ ok: true, id: res.data?.id });
  }

  if (action === "updateStandard") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const id = String(body.id ?? "");
    if (!id) return json({ error: "id required" }, 400);
    const patch: Record<string, unknown> = {};
    if (body.code !== undefined) patch.code = String(body.code).slice(0, 120);
    if (body.title !== undefined) patch.title = String(body.title).slice(0, 300);
    if (body.category !== undefined) patch.category = String(body.category).slice(0, 80);
    if (body.regType !== undefined) patch.reg_type = String(body.regType).slice(0, 60);
    if (body.jurisdiction !== undefined) patch.jurisdiction = String(body.jurisdiction).slice(0, 60);
    if (Array.isArray(body.audience)) patch.audience = body.audience.length ? body.audience.map((a: unknown) => String(a)) : ["internal"];
    if (!Object.keys(patch).length) return json({ error: "nothing to update" }, 400);
    let res = await tdb("standards").update(patch).eq("id", id);
    if (res.error && /reg_type|jurisdiction/.test(res.error.message || "")) {
      const { reg_type: _r, jurisdiction: _j, ...base } = patch;
      res = await tdb("standards").update(base).eq("id", id);
    }
    if (res.error) return json({ error: res.error.message }, 500);
    return json({ ok: true });
  }

  if (action === "deleteStandard") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const id = String(body.id ?? "");
    if (!id) return json({ error: "id required" }, 400);
    const { data: vs } = await tdb("standard_versions").select("storage_path").eq("standard_id", id);
    const paths = (vs ?? []).map((v) => v.storage_path).filter(Boolean);
    if (paths.length) await db.storage.from(STD_BUCKET).remove(paths);
    const { error } = await tdb("standards").delete().eq("id", id); // cascade removes version rows
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }

  if (action === "stdUploadUrl") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const path = `${orgPrefix}${Date.now()}-${safeName(String(body.fileName ?? "file"))}`;
    const { data, error } = await db.storage.from(STD_BUCKET).createSignedUploadUrl(path);
    if (error) return json({ error: error.message }, 500);
    return json({ signedUrl: data.signedUrl, token: data.token, path });
  }

  if (action === "addStandardVersion") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const standard_id = String(body.standardId ?? "");
    const path = String(body.path ?? "");
    const fileName = String(body.fileName ?? "");
    if (!standard_id || !path || !fileName) return json({ error: "standardId, path, fileName required" }, 400);
    let versionLabel = String(body.version ?? "").slice(0, 80);
    if (!versionLabel.trim()) {
      const { count } = await tdb("standard_versions").select("id", { count: "exact", head: true }).eq("standard_id", standard_id);
      versionLabel = `v${(count ?? 0) + 1}`;
    }
    const { error } = await tdb("standard_versions").insert({
      standard_id,
      version: versionLabel,
      effective_date: String(body.effectiveDate ?? "").slice(0, 40),
      notes: String(body.notes ?? "").slice(0, 1000),
      storage_path: path, file_name: fileName.slice(0, 200), uploaded_by: "rushroom",
    });
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }

  if (action === "suggestStandardMetadata") {
    // Moved to portal-ai (2026-09-16). A client still posting it here is stale.
    return json({ error: "Action 'suggestStandardMetadata' moved to portal-ai. Refresh the page to pick up the new client.", moved_to: "portal-ai" }, 421);
  }

  if (action === "suggestComponentMetadata") {
    // Moved to portal-ai (2026-09-16). A client still posting it here is stale.
    return json({ error: "Action 'suggestComponentMetadata' moved to portal-ai. Refresh the page to pick up the new client.", moved_to: "portal-ai" }, 421);
  }

  if (action === "suggestFileMetadata") {
    // Moved to portal-ai (2026-09-16). A client still posting it here is stale.
    return json({ error: "Action 'suggestFileMetadata' moved to portal-ai. Refresh the page to pick up the new client.", moved_to: "portal-ai" }, 421);
  }

  if (action === "extractCostsFromDocument") {
    // PROP-073: served by portal-ai (document reading). A client posting it here is stale.
    return json({ error: "Action 'extractCostsFromDocument' is served by portal-ai. Refresh the page to pick up the new client.", moved_to: "portal-ai" }, 421);
  }

  if (action === "importPartCosts") {
    // PROP-074: served by portal-ai (global cost import). A client posting it here is stale.
    return json({ error: "Action 'importPartCosts' is served by portal-ai. Refresh the page to pick up the new client.", moved_to: "portal-ai" }, 421);
  }

  if (action === "extractDrawingMeta") {
    // Never lived here, but answered anyway: if portal-ai is behind the frontend
    // during a deploy, "served elsewhere" is a far more useful reply than
    // "unknown action", which reads as a bug in the client.
    return json({ error: "Action 'extractDrawingMeta' is served by portal-ai. Refresh the page to pick up the new client.", moved_to: "portal-ai" }, 421);
  }

  if (action === "deleteStandardVersion") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const id = String(body.id ?? "");
    if (!id) return json({ error: "id required" }, 400);
    const { data: v } = await tdb("standard_versions").select("storage_path").eq("id", id).maybeSingle();
    if (v?.storage_path) await db.storage.from(STD_BUCKET).remove([v.storage_path]);
    const { error } = await tdb("standard_versions").delete().eq("id", id);
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }

  // --- AI deviation monitoring (Rushroom only) ----------------------------
  if (action === "deviations") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    // Fetch the latest scan and the one before it, so we can flag findings that
    // are new since the previous scan (yellow-marked in the UI).
    const { data: scans } = await tdb("deviation_scans").select("*").order("created_at", { ascending: false }).limit(2);
    const scan = scans?.[0];
    const prevScan = scans?.[1];
    if (!scan) return json({ scan: null, findings: [] });
    const sigOf = (f: any) => `${f.severity}|${String(f.title || "").trim().toLowerCase()}|${String(f.document || "").trim().toLowerCase()}|${String(f.standard || "").trim().toLowerCase()}`;
    let prevSet: Set<string> | null = null;
    if (prevScan) {
      const { data: prevFindings } = await tdb("deviation_findings").select("severity,title,document,standard").eq("scan_id", prevScan.id);
      prevSet = new Set((prevFindings ?? []).map(sigOf));
    }
    const { data: findings } = await tdb("deviation_findings").select("*").eq("scan_id", scan.id);
    const withNew = (findings ?? []).map((f) => ({ ...f, is_new: prevSet ? !prevSet.has(sigOf(f)) : false }));
    return json({ scan, findings: withNew, hasPrevious: !!prevScan });
  }

  if (action === "runDeviationScan") {
    // Moved to portal-ai (2026-09-16). A client still posting it here is stale.
    return json({ error: "Action 'runDeviationScan' moved to portal-ai. Refresh the page to pick up the new client.", moved_to: "portal-ai" }, 421);
  }

  if (action === "deleteUpload") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const id = String(body.id ?? "");
    if (!id) return json({ error: "id required" }, 400);
    const { data: u } = await tdb("uploads").select("file_path").eq("id", id).maybeSingle();
    if (u?.file_path) await db.storage.from(BUCKET).remove([u.file_path]);
    const { error } = await tdb("uploads").delete().eq("id", id);
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }

  if (action === "uploads") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const { data, error } = await tdb("uploads").select("*").order("created_at", { ascending: false }).limit(200);
    if (error) return json({ error: error.message }, 500);
    // Name the sender: the supplier row and the account behind the upload (0066).
    const supIds = [...new Set((data ?? []).map((u) => u.supplier_id).filter(Boolean))];
    const userIds = [...new Set((data ?? []).map((u) => u.user_id).filter(Boolean))];
    const supNames = new Map<string, string>();
    if (supIds.length) {
      const { data: sups } = await tdb("suppliers").select("id, name").in("id", supIds);
      for (const x of sups ?? []) supNames.set(x.id, x.name);
    }
    const userEmails = new Map<string, string>();
    if (userIds.length) {
      const { data: us } = await db.from("users").select("id, email").in("id", userIds);
      for (const x of us ?? []) userEmails.set(x.id, x.email);
    }
    // Attach short-lived signed download links
    const withUrls = await Promise.all((data ?? []).map(async (u) => {
      const { data: signed } = await db.storage.from(BUCKET).createSignedUrl(u.file_path, 60 * 30);
      return { ...u, download_url: signed?.signedUrl ?? "", supplier_name: supNames.get(u.supplier_id) ?? "", uploaded_by_email: userEmails.get(u.user_id) ?? "" };
    }));
    return json({ uploads: withUrls });
  }

  // ---- LEVEL 2: Structured Clause-Level Interpretations ----

  if (action === "extractStandardClauses") {
    // Moved to portal-ai (2026-09-16). A client still posting it here is stale.
    return json({ error: "Action 'extractStandardClauses' moved to portal-ai. Refresh the page to pick up the new client.", moved_to: "portal-ai" }, 421);
  }

  if (action === "generateInterpretations") {
    // Moved to portal-ai (2026-09-16). A client still posting it here is stale.
    return json({ error: "Action 'generateInterpretations' moved to portal-ai. Refresh the page to pick up the new client.", moved_to: "portal-ai" }, 421);
  }

  if (action === "saveInterpretation") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const id = String(body.id ?? "").trim();
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };

    if (body.interpretationText !== undefined) patch.interpretation_text = String(body.interpretationText).slice(0, 4000);
    if (body.complianceStatus !== undefined) {
      if (!["compliant", "deviation", "not_applicable", "pending"].includes(String(body.complianceStatus))) {
        return json({ error: "Invalid complianceStatus" }, 400);
      }
      patch.compliance_status = String(body.complianceStatus);
    }
    if (body.rationale !== undefined) patch.rationale = String(body.rationale).slice(0, 2000);
    if (body.deviationDescription !== undefined) patch.deviation_description = String(body.deviationDescription).slice(0, 2000);
    if (body.deviationAcceptedBy !== undefined && String(body.deviationAcceptedBy).trim()) {
      patch.deviation_accepted_by = String(body.deviationAcceptedBy).slice(0, 120);
      patch.deviation_accepted_at = new Date().toISOString();
    }
    if (body.reviewedBy !== undefined && String(body.reviewedBy).trim()) {
      patch.reviewed_by = String(body.reviewedBy).slice(0, 120);
      patch.reviewed_at = new Date().toISOString();
    }

    if (!id || !Object.keys(patch).length) return json({ error: "id and at least one field required" }, 400);

    // When the interpretation text changes, snapshot the prior text so the UI can
    // show a version-to-version diff. Optional column — self-heals if absent.
    if (patch.interpretation_text !== undefined) {
      const { data: cur } = await tdb("as_operates_interpretations").select("interpretation_text").eq("id", id).maybeSingle();
      const prior = cur?.interpretation_text ?? "";
      if (prior && prior !== patch.interpretation_text) patch.previous_interpretation_text = prior;
    }
    let upd = await tdb("as_operates_interpretations").update(patch).eq("id", id);
    if (upd.error && /previous_interpretation_text/.test(upd.error.message || "")) {
      const { previous_interpretation_text: _p, ...noPrev } = patch;
      upd = await tdb("as_operates_interpretations").update(noPrev).eq("id", id);
    }
    if (upd.error) return json({ error: upd.error.message }, 500);
    return json({ ok: true });
  }

  if (action === "getInterpretations") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const documentVersionId = String(body.documentVersionId ?? "").trim();
    if (!documentVersionId) return json({ error: "documentVersionId required" }, 400);

    // `*` includes the optional previous_interpretation_text column when present
    // (and simply omits it otherwise — no schema-cache error).
    const { data: interps, error } = await tdb("as_operates_interpretations")
      .select(`
        *,
        clause:clause_id(id,standard_version_id,clause_ref,clause_title,clause_text,requirement_type,
          standard:standard_version_id(standard:standard_id(code,title)))
      `).eq("document_version_id", documentVersionId).order("updated_at", { ascending: false });

    if (error) return json({ error: error.message }, 500);
    return json({ interpretations: interps ?? [] });
  }

  if (action === "getClausesForStandard") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const standardVersionId = String(body.standardVersionId ?? "").trim();
    if (!standardVersionId) return json({ error: "standardVersionId required" }, 400);

    const { data: clauses, error } = await tdb("standard_clauses")
      .select("*").eq("standard_version_id", standardVersionId).order("sort_order").order("clause_ref");

    if (error) return json({ error: error.message }, 500);
    return json({ clauses: clauses ?? [] });
  }

  if (action === "complianceMatrix") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    // Returns: [document_version rows] × [clause rows] with interpretation status cells
    const documentVersionIds = Array.isArray(body.documentVersionIds) ? body.documentVersionIds.filter((v: unknown) => String(v ?? "").trim()) : [];
    const standardVersionIds = Array.isArray(body.standardVersionIds) ? body.standardVersionIds.filter((v: unknown) => String(v ?? "").trim()) : [];

    if (!documentVersionIds.length && !standardVersionIds.length) {
      return json({ error: "Provide documentVersionIds or standardVersionIds" }, 400);
    }

    let docsQ = tdb("document_versions").select("id,version,file_name,document_id,document:document_id(name)");
    if (documentVersionIds.length) {
      docsQ = docsQ.in("id", documentVersionIds);
    } else {
      docsQ = docsQ.limit(50); // default limit
    }
    const { data: docs } = await docsQ;

    let clausesQ = tdb("standard_clauses").select("id,standard_version_id,clause_ref,clause_title");
    if (standardVersionIds.length) {
      clausesQ = clausesQ.in("standard_version_id", standardVersionIds);
    } else {
      clausesQ = clausesQ.limit(100); // default limit
    }
    const { data: clauses } = await clausesQ.order("sort_order").order("clause_ref");

    const docIds = (docs ?? []).map((d) => d.id);
    const clauseIds = (clauses ?? []).map((c) => c.id);

    let matrix: any[] = [];
    if (docIds.length && clauseIds.length) {
      const { data: interps } = await tdb("as_operates_interpretations")
        .select("clause_id,document_version_id,compliance_status,reviewed_by,ai_generated")
        .in("document_version_id", docIds)
        .in("clause_id", clauseIds);

      // Build matrix: each cell is { clause_id, doc_id, status, reviewed, ai_gen }
      matrix = clauseIds.flatMap((cid) =>
        docIds.map((did) => {
          const interp = (interps ?? []).find((i) => i.clause_id === cid && i.document_version_id === did);
          return {
            clause_id: cid,
            document_version_id: did,
            status: interp?.compliance_status ?? "pending",
            reviewed_by: interp?.reviewed_by ?? null,
            ai_generated: interp?.ai_generated ?? false,
          };
        })
      );
    }

    return json({ docs: docs ?? [], clauses: clauses ?? [], matrix });
  }

  // --- Requirement links: cross-document clause/text linking (Rushroom only) ---
  // Endpoints are (type, id) pairs: 'clause' -> standard_clauses, or
  // 'document_version' -> document_versions. Links are bidirectional in the UI.
  {
    const RL_ENDPOINT_TYPES = ["clause", "document_version", "statement"];
    const RL_LINK_TYPES = ["same_clause", "citation", "implements", "similar_intent", "defines_terms_for", "supersedes", "conflicts_with"];
    const RL_STATUSES = ["proposed", "accepted", "rejected", "flagged", "archived"];

    // Resolve a plain-language label for each (type,id) endpoint referenced by a set of links.
    const labelEndpoints = async (links: any[]) => {
      const clauseIds = new Set<string>(), docVerIds = new Set<string>(), stmtIds = new Set<string>();
      const add = (t: string, id: string) => { if (t === "clause") clauseIds.add(id); else if (t === "document_version") docVerIds.add(id); else if (t === "statement") stmtIds.add(id); };
      for (const l of links) { add(l.from_type, l.from_id); add(l.to_type, l.to_id); }
      const clauseMap = new Map<string, any>(), docMap = new Map<string, any>(), stmtMap = new Map<string, any>();
      if (clauseIds.size) {
        const { data } = await tdb("standard_clauses")
          .select("id,clause_ref,clause_title,standard_version:standard_version_id(version,standard:standard_id(code,title))")
          .in("id", [...clauseIds]);
        for (const c of data ?? []) {
          const std = (c as any).standard_version?.standard;
          const code = std?.code || std?.title || "Standard";
          clauseMap.set(c.id, { type: "clause", id: c.id, ref: c.clause_ref, label: `${code} ${c.clause_ref}`, title: c.clause_title || "" });
        }
      }
      if (docVerIds.size) {
        const { data } = await tdb("document_versions")
          .select("id,version,document:document_id(name)").in("id", [...docVerIds]);
        for (const v of data ?? []) {
          const name = (v as any).document?.name || "Document";
          docMap.set(v.id, { type: "document_version", id: v.id, ref: v.version || "", label: `${name}${v.version ? " " + v.version : ""}`, title: "" });
        }
      }
      if (stmtIds.size) {
        const { data } = await tdb("document_statements")
          .select("id,seq,text,document_version:document_version_id(version,document:document_id(name))").in("id", [...stmtIds]);
        for (const s of data ?? []) {
          const dv = (s as any).document_version;
          const name = dv?.document?.name || "Document";
          const para = `¶${(Number(s.seq) || 0) + 1}`;
          stmtMap.set(s.id, { type: "statement", id: s.id, ref: para, label: `${name}${dv?.version ? " " + dv.version : ""} ${para}`, title: String(s.text || "").slice(0, 160) });
        }
      }
      const resolve = (t: string, id: string) => (t === "clause" ? clauseMap.get(id) : t === "document_version" ? docMap.get(id) : t === "statement" ? stmtMap.get(id) : null) || { type: t, id, ref: "", label: "(removed)", title: "" };
      return links.map((l) => ({ ...l, from: resolve(l.from_type, l.from_id), to: resolve(l.to_type, l.to_id) }));
    };

    if (action === "listRequirementLinks") {
      if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
      const entityType = String(body.entityType ?? "").trim();
      const entityId = String(body.entityId ?? "").trim();
      if (!RL_ENDPOINT_TYPES.includes(entityType) || !isUuid(entityId)) return json({ error: "Valid entityType and entityId required" }, 400);
      // Links where the entity is on either side (bidirectional). Two queries, merged.
      const [a, b] = await Promise.all([
        tdb("requirement_links").select("*").eq("from_type", entityType).eq("from_id", entityId),
        tdb("requirement_links").select("*").eq("to_type", entityType).eq("to_id", entityId),
      ]);
      if (a.error) return json({ error: a.error.message }, 500);
      if (b.error) return json({ error: b.error.message }, 500);
      const seen = new Set<string>(), merged: any[] = [];
      for (const l of [...(a.data ?? []), ...(b.data ?? [])]) { if (!seen.has(l.id)) { seen.add(l.id); merged.push(l); } }
      merged.sort((x, y) => String(y.created_at).localeCompare(String(x.created_at)));
      return json({ links: await labelEndpoints(merged) });
    }

    if (action === "createRequirementLink") {
      if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
      const fromType = String(body.fromType ?? "").trim(), toType = String(body.toType ?? "").trim();
      const fromId = String(body.fromId ?? "").trim(), toId = String(body.toId ?? "").trim();
      const linkType = String(body.linkType ?? "same_clause").trim();
      if (!RL_ENDPOINT_TYPES.includes(fromType) || !RL_ENDPOINT_TYPES.includes(toType)) return json({ error: "Invalid endpoint type" }, 400);
      if (!isUuid(fromId) || !isUuid(toId)) return json({ error: "Invalid endpoint id" }, 400);
      if (!RL_LINK_TYPES.includes(linkType)) return json({ error: "Invalid linkType" }, 400);
      if (fromType === toType && fromId === toId) return json({ error: "A text unit can't link to itself" }, 400);
      const row: Record<string, unknown> = {
        from_type: fromType, from_id: fromId, to_type: toType, to_id: toId, link_type: linkType,
        source: "manual", status: "accepted", confidence: 1.0,
        rationale: body.rationale !== undefined ? String(body.rationale).slice(0, 2000) : null,
        evidence_from: body.evidenceFrom !== undefined ? String(body.evidenceFrom).slice(0, 2000) : null,
        evidence_to: body.evidenceTo !== undefined ? String(body.evidenceTo).slice(0, 2000) : null,
        created_by: body.createdBy !== undefined ? String(body.createdBy).slice(0, 120) : (session.urole || "rushroom"),
        reviewed_by: body.createdBy !== undefined ? String(body.createdBy).slice(0, 120) : (session.urole || "rushroom"),
        reviewed_at: new Date().toISOString(),
      };
      const { data, error } = await tdb("requirement_links").insert(row).select("id").maybeSingle();
      if (error) {
        if (/duplicate key|unique/i.test(error.message)) return json({ error: "That exact link already exists." }, 409);
        return json({ error: error.message }, 500);
      }
      return json({ ok: true, id: data?.id });
    }

    if (action === "setRequirementLinkStatus") {
      if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
      const id = String(body.id ?? "").trim();
      const status = String(body.status ?? "").trim();
      if (!isUuid(id) || !RL_STATUSES.includes(status)) return json({ error: "Valid id and status required" }, 400);
      const patch: Record<string, unknown> = { status, updated_at: new Date().toISOString() };
      if (status === "accepted" || status === "rejected") {
        patch.reviewed_by = body.reviewedBy !== undefined ? String(body.reviewedBy).slice(0, 120) : (session.urole || "rushroom");
        patch.reviewed_at = new Date().toISOString();
      }
      const { error } = await tdb("requirement_links").update(patch).eq("id", id);
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true });
    }

    if (action === "deleteRequirementLink") {
      if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
      const id = String(body.id ?? "").trim();
      if (!isUuid(id)) return json({ error: "Valid id required" }, 400);
      const { error } = await tdb("requirement_links").delete().eq("id", id);
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true });
    }

    // Batch: every link touching any of the given clauses (for inline chips).
    if (action === "listRequirementLinksForClauses") {
      if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
      const clauseIds = (Array.isArray(body.clauseIds) ? body.clauseIds : []).map((v: unknown) => String(v ?? "")).filter(isUuid);
      if (!clauseIds.length) return json({ links: [] });
      const [a, b] = await Promise.all([
        tdb("requirement_links").select("*").eq("from_type", "clause").in("from_id", clauseIds),
        tdb("requirement_links").select("*").eq("to_type", "clause").in("to_id", clauseIds),
      ]);
      if (a.error) return json({ error: a.error.message }, 500);
      if (b.error) return json({ error: b.error.message }, 500);
      const seen = new Set<string>(), merged: any[] = [];
      for (const l of [...(a.data ?? []), ...(b.data ?? [])]) { if (!seen.has(l.id)) { seen.add(l.id); merged.push(l); } }
      return json({ links: await labelEndpoints(merged) });
    }

    // Batch: every link touching any of the given document versions OR any of
    // their paragraphs (statements), so the document-side view rolls both up.
    if (action === "listRequirementLinksForDocumentVersions") {
      if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
      const verIds = (Array.isArray(body.documentVersionIds) ? body.documentVersionIds : []).map((v: unknown) => String(v ?? "")).filter(isUuid);
      if (!verIds.length) return json({ links: [] });
      // Statements belonging to these versions (paragraph-level links).
      const { data: stmts } = await tdb("document_statements").select("id").in("document_version_id", verIds);
      const stmtIds = (stmts ?? []).map((s: any) => s.id);
      const queries = [
        tdb("requirement_links").select("*").eq("from_type", "document_version").in("from_id", verIds),
        tdb("requirement_links").select("*").eq("to_type", "document_version").in("to_id", verIds),
      ];
      if (stmtIds.length) {
        queries.push(tdb("requirement_links").select("*").eq("from_type", "statement").in("from_id", stmtIds));
        queries.push(tdb("requirement_links").select("*").eq("to_type", "statement").in("to_id", stmtIds));
      }
      const results = await Promise.all(queries);
      for (const r of results) if (r.error) return json({ error: r.error.message }, 500);
      const seen = new Set<string>(), merged: any[] = [];
      for (const r of results) for (const l of (r.data ?? [])) { if (!seen.has(l.id)) { seen.add(l.id); merged.push(l); } }
      return json({ links: await labelEndpoints(merged) });
    }

    // AI: propose semantic links from a clause to clauses in OTHER standards.
    // Proposals land as status='proposed' (source='ai_assisted') for human review.
  if (action === "suggestRequirementLinks") {
    // Moved to portal-ai (2026-09-16). A client still posting it here is stale.
    return json({ error: "Action 'suggestRequirementLinks' moved to portal-ai. Refresh the page to pick up the new client.", moved_to: "portal-ai" }, 421);
  }

    // Review queue: all links in the given statuses (default proposed + flagged),
    // labelled and newest-first, for one-screen triage across every clause.
    if (action === "listRequirementLinksQueue") {
      if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
      const wanted = (Array.isArray(body.statuses) ? body.statuses : []).map((s: unknown) => String(s)).filter((s: string) => RL_STATUSES.includes(s));
      const statuses = wanted.length ? wanted : ["proposed", "flagged"];
      const { data, error } = await tdb("requirement_links").select("*")
        .in("status", statuses).order("created_at", { ascending: false }).limit(200);
      if (error) return json({ error: error.message }, 500);
      return json({ links: await labelEndpoints(data ?? []) });
    }

    // Deterministic citation detection: parse a standard version's clause text for
    // explicit references ("clause 4.11.6", "EN 62471 4.3") and, where the target
    // clause exists, create exact 'citation' links (source='cited', accepted).
    if (action === "detectClauseCitations") {
      if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
      const standardVersionId = String(body.standardVersionId ?? "").trim();
      if (!isUuid(standardVersionId)) return json({ error: "Valid standardVersionId required" }, 400);

      const { data: srcClauses, error: scErr } = await tdb("standard_clauses")
        .select("id,clause_ref,clause_text").eq("standard_version_id", standardVersionId);
      if (scErr) return json({ error: scErr.message }, 500);
      if (!srcClauses || !srcClauses.length) return json({ ok: true, created: 0, scanned: 0, matched: 0 });

      const normRef = (s: unknown) => String(s ?? "").replace(/^\s*(?:clause|subclause|§|point)\s+/i, "").replace(/[^\d.]/g, "").replace(/\.+$/, "");
      const normCode = (s: unknown) => String(s ?? "").toUpperCase().replace(/\s+/g, " ").replace(/\s*:\s*\d{4}.*$/, "").trim();
      // Clause number requires at least one dot (e.g. "4.11") to keep precision high.
      const CROSS_RE = /\b((?:EN|IEC|ISO|EN\s?ISO|EN\s?IEC|CISPR)\s?\d{3,5}(?:-\d+)*)(?::\d{4}(?:\+A\d+(?::\d{4})?)?)?[,\s]+(?:clause\s+|subclause\s+|§\s*)?(\d+(?:\.\d+)+)\b/gi;
      const INTRA_RE = /\b(?:clause|subclause|§)\s+(\d+(?:\.\d+)+)\b/gi;

      const selfRef = new Map<string, string>();
      for (const c of srcClauses) selfRef.set(normRef(c.clause_ref), c.id);

      const crossRefs: { src: string; code: string; ref: string }[] = [];
      const intraRefs: { src: string; ref: string }[] = [];
      const codesNeeded = new Set<string>();
      for (const c of srcClauses) {
        const text = String(c.clause_text || "");
        for (const m of text.matchAll(CROSS_RE)) { const code = normCode(m[1]); const ref = normRef(m[2]); if (code && ref) { crossRefs.push({ src: c.id, code, ref }); codesNeeded.add(code); } }
        for (const m of text.matchAll(INTRA_RE)) { const ref = normRef(m[1]); if (ref) intraRefs.push({ src: c.id, ref }); }
      }

      // Resolve referenced standard codes → their clauses (any version).
      const crossLookup = new Map<string, string>(); // `${code}::${ref}` -> target clause id
      if (codesNeeded.size) {
        const { data: allStds } = await tdb("standards").select("id,code,standard_versions(id)");
        const versionIds: string[] = [];
        const versionToCode = new Map<string, string>();
        for (const s of allStds ?? []) {
          const code = normCode(s.code);
          if (!codesNeeded.has(code)) continue;
          for (const v of ((s as any).standard_versions ?? [])) { versionIds.push(v.id); versionToCode.set(v.id, code); }
        }
        if (versionIds.length) {
          const { data: tgt } = await tdb("standard_clauses").select("id,standard_version_id,clause_ref").in("standard_version_id", versionIds);
          for (const tc of tgt ?? []) {
            const code = versionToCode.get(tc.standard_version_id); if (!code) continue;
            const key = `${code}::${normRef(tc.clause_ref)}`;
            if (!crossLookup.has(key)) crossLookup.set(key, tc.id);
          }
        }
      }

      const seen = new Set<string>();
      const now = new Date().toISOString();
      const rows: any[] = [];
      const pushLink = (srcId: string, tgtId: string | undefined) => {
        if (!tgtId || tgtId === srcId) return;
        const k = `${srcId}->${tgtId}`; if (seen.has(k)) return; seen.add(k);
        rows.push({ from_type: "clause", from_id: srcId, to_type: "clause", to_id: tgtId, link_type: "citation", source: "cited", status: "accepted", confidence: 1.0, rationale: "Detected from a citation in the clause text.", created_by: "Citation", reviewed_by: "Citation", reviewed_at: now, created_at: now, updated_at: now });
      };
      for (const r of intraRefs) pushLink(r.src, selfRef.get(r.ref));
      for (const r of crossRefs) pushLink(r.src, crossLookup.get(`${r.code}::${r.ref}`));

      let created = 0;
      if (rows.length) {
        const { data: ins, error } = await tdb("requirement_links")
          .upsert(rows, { onConflict: "from_type,from_id,to_type,to_id,link_type", ignoreDuplicates: true }).select("id");
        if (error) return json({ error: error.message }, 500);
        created = (ins ?? []).length;
      }
      return json({ ok: true, created, scanned: srcClauses.length, matched: rows.length });
    }

    // As-Operated statements (addressable paragraphs of a document version).
    if (action === "listDocumentStatements") {
      if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
      const dv = String(body.documentVersionId ?? "").trim();
      if (!isUuid(dv)) return json({ error: "Valid documentVersionId required" }, 400);
      const { data, error } = await tdb("document_statements").select("*").eq("document_version_id", dv).order("seq");
      if (error) return json({ error: error.message }, 500);
      return json({ statements: data ?? [] });
    }

    // Replace the paragraph set for a version (segmented client-side from the file).
    if (action === "saveDocumentStatements") {
      if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
      const dv = String(body.documentVersionId ?? "").trim();
      if (!isUuid(dv)) return json({ error: "Valid documentVersionId required" }, 400);
      const input = Array.isArray(body.statements) ? body.statements : [];
      const rows = input.map((s: any, i: number) => ({
        document_version_id: dv,
        seq: Number.isInteger(s?.seq) ? s.seq : i,
        text: String(s?.text ?? "").slice(0, 8000),
        anchor: s?.anchor != null ? String(s.anchor).slice(0, 300) : null,
      })).filter((r: any) => r.text.trim());
      // Re-segmenting replaces this version's paragraphs. Delete links that point at
      // the old statements first, so no requirement_link is left dangling.
      const { data: oldStmts } = await tdb("document_statements").select("id").eq("document_version_id", dv);
      const oldIds = (oldStmts ?? []).map((r: any) => r.id);
      let removedLinks = 0;
      if (oldIds.length) {
        const [rf, rt] = await Promise.all([
          tdb("requirement_links").delete().eq("from_type", "statement").in("from_id", oldIds).select("id"),
          tdb("requirement_links").delete().eq("to_type", "statement").in("to_id", oldIds).select("id"),
        ]);
        removedLinks = (rf.data?.length ?? 0) + (rt.data?.length ?? 0);
      }
      const del = await tdb("document_statements").delete().eq("document_version_id", dv);
      if (del.error) return json({ error: del.error.message }, 500);
      if (rows.length) {
        const { error } = await tdb("document_statements").insert(rows);
        if (error) return json({ error: error.message }, 500);
      }
      return json({ ok: true, count: rows.length, removedLinks });
    }

    // Batch: every link touching any of the given statements (for the paragraph view).
    if (action === "listRequirementLinksForStatements") {
      if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
      const stmtIds = (Array.isArray(body.statementIds) ? body.statementIds : []).map((v: unknown) => String(v ?? "")).filter(isUuid);
      if (!stmtIds.length) return json({ links: [] });
      const [a, b] = await Promise.all([
        tdb("requirement_links").select("*").eq("from_type", "statement").in("from_id", stmtIds),
        tdb("requirement_links").select("*").eq("to_type", "statement").in("to_id", stmtIds),
      ]);
      if (a.error) return json({ error: a.error.message }, 500);
      if (b.error) return json({ error: b.error.message }, 500);
      const seen = new Set<string>(), merged: any[] = [];
      for (const l of [...(a.data ?? []), ...(b.data ?? [])]) { if (!seen.has(l.id)) { seen.add(l.id); merged.push(l); } }
      return json({ links: await labelEndpoints(merged) });
    }
  }

  if (action === "exportProductPassport") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const passportId = String(body.passportId ?? "").trim();
    const format = String(body.format ?? "json").toLowerCase();
    if (!passportId) return json({ error: "passportId required" }, 400);
    if (!["json", "json-ld", "pdf-data"].includes(format)) return json({ error: "format must be json|json-ld|pdf-data" }, 400);

    const { data: passport } = await tdb("product_passports").select("*").eq("id", passportId).maybeSingle();
    if (!passport) return json({ error: "Passport not found" }, 404);

    // Fetch all linked interpretations
    const { data: links } = await tdb("passport_interpretation_links")
      .select("interpretation:interpretation_id(*, clause:clause_id(*, standard:standard_version_id(*, standard:standard_id(code,title))))")
      .eq("passport_id", passportId);

    const applicableStandards = (passport.applicable_standards || []) as any[];
    const sustainabilityData = (passport.sustainability_data || {}) as Record<string, unknown>;

    if (format === "json-ld") {
      // schema.org/Product + ESPR extensions
      const jsonLd = {
        "@context": "https://schema.org",
        "@type": "Product",
        name: passport.product_name,
        model: passport.product_model || undefined,
        manufacturer: {
          "@type": "Organization",
          name: passport.manufacturer,
        },
        gtin: passport.gtin || undefined,
        description: `EU Product Passport for ${passport.product_name}`,
        conformity: {
          "@context": "https://espr.example.org",
          "declaration_of_conformity_ref": passport.declaration_of_conformity_ref || "",
          "applicable_standards": applicableStandards,
        },
        sustainability: sustainabilityData,
        compliance_interpretations: (links ?? []).map((l: any) => {
          const i = l.interpretation;
          const c = i?.clause;
          return {
            clause_ref: c?.clause_ref,
            standard: c?.standard?.code,
            status: i?.compliance_status,
            interpretation: i?.interpretation_text,
            reviewed_by: i?.reviewed_by,
          };
        }),
        dateModified: passport.updated_at,
        datePublished: passport.valid_from,
        validUntil: passport.valid_to,
      };
      return json({ format: "json-ld", data: jsonLd });
    }

    if (format === "pdf-data") {
      // Simple JSON that can be embedded in PDF metadata
      return json({
        format: "pdf-data",
        product: {
          name: passport.product_name,
          model: passport.product_model,
          manufacturer: passport.manufacturer,
          gtin: passport.gtin,
          doc_ref: passport.declaration_of_conformity_ref,
        },
        standards: applicableStandards,
        sustainability: sustainabilityData,
        valid_from: passport.valid_from,
        valid_to: passport.valid_to,
      });
    }

    // Default: json
    return json({
      format: "json",
      passport: {
        id: passport.id,
        product_name: passport.product_name,
        product_model: passport.product_model,
        manufacturer: passport.manufacturer,
        gtin: passport.gtin,
        applicable_standards: applicableStandards,
        sustainability_data: sustainabilityData,
        status: passport.passport_status,
        valid_from: passport.valid_from,
        valid_to: passport.valid_to,
      },
      compliance_data: (links ?? []).length > 0 ? (links ?? []).map((l: any) => {
        const i = l.interpretation;
        const c = i?.clause;
        return {
          clause: c?.clause_ref,
          standard: c?.standard?.code,
          status: i?.compliance_status,
          interpretation: i?.interpretation_text,
        };
      }) : "No interpretations linked",
    });
  }

  // --- Product passports: management (Rushroom only) ----------------------
  if (action === "listProductPassports") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const { data, error } = await tdb("product_passports").select("*").order("created_at", { ascending: false });
    if (error) return json({ error: (/does not exist|schema cache|Could not find the table/i.test(error.message)) ? "The Level 2 tables aren't set up yet — run the account/Level-2 SQL first." : error.message }, 500);
    // Attach a link count so the list can show how many interpretations each carries.
    const ids = (data ?? []).map((p) => p.id);
    const counts: Record<string, number> = {};
    if (ids.length) {
      const { data: links } = await tdb("passport_interpretation_links").select("passport_id").in("passport_id", ids);
      for (const l of links ?? []) counts[l.passport_id] = (counts[l.passport_id] || 0) + 1;
    }
    return json({ passports: (data ?? []).map((p) => ({ ...p, link_count: counts[p.id] || 0 })) });
  }
  if (action === "getProductPassport") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const id = String(body.id ?? "").trim();
    if (!id) return json({ error: "id required" }, 400);
    const { data: passport } = await tdb("product_passports").select("*").eq("id", id).maybeSingle();
    if (!passport) return json({ error: "Passport not found" }, 404);
    const { data: links } = await tdb("passport_interpretation_links")
      .select("id, relevance_note, interpretation:interpretation_id(id, compliance_status, interpretation_text, document_version_id, clause:clause_id(clause_ref, clause_title, standard:standard_version_id(standard:standard_id(code,title))))")
      .eq("passport_id", id);
    return json({ passport, links: links ?? [] });
  }
  if (action === "createProductPassport") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const product_name = String(body.productName ?? "").trim();
    if (!product_name) return json({ error: "productName required" }, 400);
    const row: Record<string, unknown> = {
      product_name: product_name.slice(0, 300),
      product_model: String(body.productModel ?? "").slice(0, 200),
      manufacturer: (String(body.manufacturer ?? "").trim() || "Rushroom AB").slice(0, 200),
      gtin: String(body.gtin ?? "").slice(0, 60),
      declaration_of_conformity_ref: String(body.declarationOfConformityRef ?? "").slice(0, 300),
    };
    const { data, error } = await tdb("product_passports").insert(row).select("id").maybeSingle();
    if (error) return json({ error: (/does not exist|schema cache|Could not find the table/i.test(error.message)) ? "The Level 2 tables aren't set up yet — run the SQL first." : error.message }, 500);
    return json({ ok: true, id: data?.id });
  }
  if (action === "updateProductPassport") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const id = String(body.id ?? "").trim();
    if (!id) return json({ error: "id required" }, 400);
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (body.productName !== undefined) patch.product_name = String(body.productName).slice(0, 300);
    if (body.productModel !== undefined) patch.product_model = String(body.productModel).slice(0, 200);
    if (body.manufacturer !== undefined) patch.manufacturer = String(body.manufacturer).slice(0, 200);
    if (body.gtin !== undefined) patch.gtin = String(body.gtin).slice(0, 60);
    if (body.declarationOfConformityRef !== undefined) patch.declaration_of_conformity_ref = String(body.declarationOfConformityRef).slice(0, 300);
    if (body.passportStatus !== undefined) {
      if (!["draft", "active", "superseded"].includes(String(body.passportStatus))) return json({ error: "Invalid passportStatus" }, 400);
      patch.passport_status = String(body.passportStatus);
    }
    if (body.validFrom !== undefined) patch.valid_from = String(body.validFrom).slice(0, 40) || null;
    if (body.validTo !== undefined) patch.valid_to = String(body.validTo).slice(0, 40) || null;
    if (body.sustainabilityData !== undefined && typeof body.sustainabilityData === "object") patch.sustainability_data = body.sustainabilityData;
    if (body.applicableStandards !== undefined && Array.isArray(body.applicableStandards)) patch.applicable_standards = body.applicableStandards;
    const { error } = await tdb("product_passports").update(patch).eq("id", id);
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }
  if (action === "deleteProductPassport") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const id = String(body.id ?? "").trim();
    if (!id) return json({ error: "id required" }, 400);
    const { error } = await tdb("product_passports").delete().eq("id", id);
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }
  if (action === "linkPassportInterpretation") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const passport_id = String(body.passportId ?? "").trim();
    const interpretation_id = String(body.interpretationId ?? "").trim();
    if (!passport_id || !interpretation_id) return json({ error: "passportId and interpretationId required" }, 400);
    const { error } = await tdb("passport_interpretation_links")
      .upsert({ passport_id, interpretation_id, relevance_note: String(body.relevanceNote ?? "").slice(0, 500) }, { onConflict: "passport_id,interpretation_id", ignoreDuplicates: true });
    if (error && error.code !== "23505") return json({ error: error.message }, 500);
    return json({ ok: true });
  }
  if (action === "unlinkPassportInterpretation") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const passport_id = String(body.passportId ?? "").trim();
    const interpretation_id = String(body.interpretationId ?? "").trim();
    if (!passport_id || !interpretation_id) return json({ error: "passportId and interpretationId required" }, 400);
    const { error } = await tdb("passport_interpretation_links").delete().eq("passport_id", passport_id).eq("interpretation_id", interpretation_id);
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }

  // ==========================================================================
  // EU DIRECTIVE RELATIONSHIP ANALYSER (CELLAR)
  // ==========================================================================
  if (action === "listDirectives") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const { data, error } = await db.from("eu_directives").select("*").order("short_name", { ascending: true });
    if (error) return json({ error: (/does not exist|schema cache|Could not find the table/i.test(error.message)) ? "The directive tables aren't set up yet — run the directive SQL first." : error.message }, 500);
    let applicability: any[] = [];
    const passportId = String(body.passportId ?? "").trim();
    if (passportId) { const { data: appl } = await tdb("product_directive_applicability").select("*").eq("passport_id", passportId); applicability = appl || []; }
    return json({ ok: true, directives: data || [], applicability });
  }

  if (action === "addDirective") {
    // Moved to portal-cellar (2026-09-16). A client still posting it here is stale.
    return json({ error: "Action 'addDirective' moved to portal-cellar. Refresh the page to pick up the new client.", moved_to: "portal-cellar" }, 421);
  }

  if (action === "syncDirectiveRelations") {
    // Moved to portal-cellar (2026-09-16). A client still posting it here is stale.
    return json({ error: "Action 'syncDirectiveRelations' moved to portal-cellar. Refresh the page to pick up the new client.", moved_to: "portal-cellar" }, 421);
  }

  // On-demand AI inference of implicit relations (never runs automatically — cost control).
  if (action === "inferDirectiveRelations") {
    // Moved to portal-cellar (2026-09-16). A client still posting it here is stale.
    return json({ error: "Action 'inferDirectiveRelations' moved to portal-cellar. Refresh the page to pick up the new client.", moved_to: "portal-cellar" }, 421);
  }

  if (action === "analyseComplianceGraph") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const scope = body.scope === "product" ? "product" : body.scope === "company" ? "company" : "all";
    const passportId = String(body.passportId ?? "").trim() || null;
    if (scope === "product" && !passportId) return json({ error: "passportId required for product scope" }, 400);
    try {
      // Pre-load any EU directives/regulations already catalogued in the standards register.
      if (scope !== "product") await importDirectivesFromStandards(tdb);
      const graph = await buildComplianceGraph(tdb, scope, passportId);
      return json({ ok: true, scope, passportId, ...graph });
    } catch (e) {
      if (/does not exist|schema cache|Could not find the table/i.test((e as Error).message)) return json({ error: "The directive tables aren't set up yet — run the directive SQL first." }, 500);
      return json({ error: (e as Error).message }, 500);
    }
  }

  if (action === "setDirectiveApplicability") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const passport_id = String(body.passportId ?? "").trim();
    const directive_id = String(body.directiveId ?? "").trim();
    const status = String(body.status ?? "applicable");
    if (!passport_id || !directive_id) return json({ error: "passportId and directiveId required" }, 400);
    if (!APPLICABILITY_STATUSES.includes(status)) return json({ error: "Invalid status" }, 400);
    const { error } = await tdb("product_directive_applicability").upsert({
      passport_id, directive_id, applicability_status: status,
      rationale: String(body.rationale ?? "").slice(0, 2000),
      assessed_by: session.email || session.urole || "rushroom", assessed_at: new Date().toISOString(),
    }, { onConflict: "passport_id,directive_id" });
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }

  if (action === "getComplianceCoverage") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const directiveId = String(body.directiveId ?? "").trim();
    if (!directiveId) return json({ error: "directiveId required" }, 400);
    const { data: dir } = await db.from("eu_directives").select("*").eq("id", directiveId).maybeSingle();
    if (!dir) return json({ error: "Directive not found" }, 404);
    const cov = await coverageForDirective(tdb, dir);
    return json({ ok: true, ...cov });
  }

  if (action === "generateComplianceNarrative") {
    // Moved to portal-ai (2026-09-16). A client still posting it here is stale.
    return json({ error: "Action 'generateComplianceNarrative' moved to portal-ai. Refresh the page to pick up the new client.", moved_to: "portal-ai" }, 421);
  }

  // ==========================================================================
  // COMPLIANCE STATUS DIMENSION — lifecycle phase × scope classification
  // ==========================================================================
  // Set/update classification on one or many documents/interpretations (bulk).
  if (action === "setClassification") {
    if (role !== "rushroom") return json({ error: "Rushroom or Reviewer only" }, 403);
    const entityType = ["interpretation", "step"].includes(body.entityType) ? body.entityType : "document";
    const ids = Array.isArray(body.ids) ? body.ids.map((x: unknown) => String(x)) : (body.id ? [String(body.id)] : []);
    if (!ids.length) return json({ error: "ids required" }, 400);
    const rawPhase = body.lifecyclePhase;
    const rawScope = body.scope;
    const phase = rawPhase == null || rawPhase === "" ? null : String(rawPhase);
    const scope = rawScope == null || rawScope === "" ? null : String(rawScope);
    if (phase && !LIFECYCLE_PHASES.includes(phase)) return json({ error: "Invalid lifecyclePhase" }, 400);
    if (scope && !COMPLIANCE_SCOPES.includes(scope)) return json({ error: "Invalid scope" }, 400);
    const changedBy = (session.uid && /^[0-9a-f-]{36}$/i.test(String(session.uid))) ? String(session.uid) : null;
    let updated = 0; const errors: any[] = [];
    for (const id of ids) {
      const r = await applyClassification(tdb, entityType, id, phase, scope, body.aiGenerated === true, changedBy);
      if (r.ok) updated++; else errors.push({ id, error: r.error });
    }
    if (!updated && errors.length) {
      const msg = errors[0].error || "";
      if (/does not exist|schema cache|Could not find|column|type/i.test(msg)) return json({ error: "The classification columns aren't set up yet — run the classification SQL first." }, 500);
    }
    return json({ ok: true, updated, errors });
  }

  // Aggregated 2×2 matrix counts (pure aggregation, no LLM).
  if (action === "getComplianceMatrix") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    let items: any[];
    try { items = await loadClassificationItems(tdb); }
    catch (e) { if (/does not exist|schema cache|Could not find|column/i.test((e as Error).message)) return json({ error: "The classification columns aren't set up yet — run the classification SQL first." }, 500); return json({ error: (e as Error).message }, 500); }
    const typeKey = (t: string) => t === "interpretation" ? "interpretations" : t === "step" ? "steps" : "documents";
    const blank = () => ({ total: 0, steps: 0, documents: 0, interpretations: 0, statuses: { compliant: 0, deviation: 0, not_applicable: 0, pending: 0 }, statusable: 0 });
    const quadKeys = ["pre_launch|company", "pre_launch|product_services", "monitoring|company", "monitoring|product_services"];
    const quadrants: Record<string, any> = {}; for (const k of quadKeys) quadrants[k] = blank();
    const unclassified = { total: 0, steps: 0, documents: 0, interpretations: 0 };
    let classified = 0;
    for (const it of items) {
      if (!it.effective_phase || !it.effective_scope) {
        unclassified.total++; unclassified[typeKey(it.entityType)]++;
        continue;
      }
      classified++;
      const q = quadrants[`${it.effective_phase}|${it.effective_scope}`];
      if (!q) continue;
      q.total++; q[typeKey(it.entityType)]++;
      if (it.compliance_status && q.statuses[it.compliance_status] !== undefined) { q.statuses[it.compliance_status]++; q.statusable++; }
    }
    // Attach a coverage % + colour per quadrant.
    for (const k of quadKeys) {
      const q = quadrants[k];
      q.pct_compliant = q.statusable ? Math.round((q.statuses.compliant / q.statusable) * 100) : null;
      q.colour = (q.total === 0 || q.statusable === 0) ? "grey" : q.pct_compliant >= 80 ? "green" : q.pct_compliant >= 40 ? "amber" : "red";
      const [phase, scope] = k.split("|");
      q.lifecycle_phase = phase; q.scope = scope;
    }
    return json({
      ok: true, quadrants,
      unclassified,
      totals: { total: items.length, classified, unclassified: unclassified.total, steps: items.filter((i) => i.entityType === "step").length, documents: items.filter((i) => i.entityType === "document").length, interpretations: items.filter((i) => i.entityType === "interpretation").length },
    });
  }

  // List classifiable items with optional lifecycle_phase / scope / unclassified filters.
  if (action === "listClassificationItems") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    let items: any[];
    try { items = await loadClassificationItems(tdb); }
    catch (e) { if (/does not exist|schema cache|Could not find|column/i.test((e as Error).message)) return json({ error: "The classification columns aren't set up yet — run the classification SQL first." }, 500); return json({ error: (e as Error).message }, 500); }
    const fPhase = body.lifecyclePhase ? String(body.lifecyclePhase) : null;
    const fScope = body.scope ? String(body.scope) : null;
    const onlyUnclassified = body.unclassified === true;
    const entityFilter = body.entityType === "document" || body.entityType === "interpretation" ? body.entityType : null;
    const filtered = items.filter((it) => {
      if (entityFilter && it.entityType !== entityFilter) return false;
      if (onlyUnclassified) return !it.effective_phase || !it.effective_scope;
      if (fPhase && it.effective_phase !== fPhase) return false;
      if (fScope && it.effective_scope !== fScope) return false;
      return true;
    });
    return json({ ok: true, items: filtered, total: items.length });
  }

  // AI proposes classifications for unclassified items — returns proposals only,
  // never writes. Accepted proposals go through setClassification (aiGenerated=true).
  if (action === "suggestClassifications") {
    // Moved to portal-ai (2026-09-16). A client still posting it here is stale.
    return json({ error: "Action 'suggestClassifications' moved to portal-ai. Refresh the page to pick up the new client.", moved_to: "portal-ai" }, 421);
  }

  // ==========================================================================
  // PROP-013 · Product Information System — Vertical Integration Engine
  // ==========================================================================

  // --- BOM: list all components + identify roots (no active parent edge) -----
  // --- BOM: assemblies only, minimal shape ----------------------------------
  // A small, stable endpoint for external integrations (Postman, scripts). It
  // deliberately returns id + name only: a narrow contract is one that will not
  // break callers when columns are added to bom_components.
  //
  // INACTIVE ASSEMBLIES ARE INCLUDED, and that is a decision, not an oversight:
  // the Assemblies tab groups purely on `type === "sub_assembly"` with no
  // lifecycle filter (groupFiltered in assets/app.js), so every assembly in the
  // portal today shows `inactive` and is still listed. Filtering here would make
  // the endpoint disagree with the screen it mirrors. Pass
  // `include_inactive: false` to narrow it explicitly.
  //
  // PHANTOM ASSEMBLIES ARE EXCLUDED by default (PROP-058), and that is also a
  // decision. A phantom is structural only — never built, stocked or picked —
  // so an integration asking for "the assemblies" and acting on the answer
  // should not be handed one. The portal's Assemblies tab does show them, so
  // this is the one place the endpoint deliberately differs from that screen;
  // pass `include_phantom: true` to get both.
  if (action === "listAssemblies") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    // tdb() scopes to the caller's organization, which comes from the signed
    // session — a body organization_id has no effect here or anywhere else.
    let q = tdb("bom_components")
      .select("id, name, type")
      .order("name", { ascending: true });
    q = body.include_phantom === true
      ? (q as any).in("type", ["sub_assembly", "phantom_assembly"])
      : q.eq("type", "sub_assembly");
    if (body.include_inactive === false) q = q.neq("lifecycle_status", "inactive");
    const { data, error } = await q;
    if (error) return json({ error: error.message }, 400);
    // Still id + name only when phantoms are not asked for, so the existing
    // contract is byte-identical for every caller that predates PROP-058.
    const assemblies = (data ?? []).map((a: any) =>
      body.include_phantom === true ? { id: a.id, name: a.name, type: a.type } : { id: a.id, name: a.name });
    return json({ assemblies, count: assemblies.length });
  }

  // --- PIM Planner Mapping registry (migration 0034) ------------------------
  // This PIM-owned registry maps Website cart source keys to PIM BOM IDs. It
  // never reads the Website cart and does not resolve an order; Operations will
  // consume this stable contract later.
  async function plannerTarget(targetId: string) {
    const { data } = await tdb("bom_components")
      .select("id, name, part_number, type")
      .eq("id", targetId).maybeSingle();
    if (!data || data.type === "product_family") return null;
    return data;
  }

  // PIM owns this saved source catalog. Import receives derived source keys and
  // labels only — never raw Website cart JSON, Website credentials, or orders.
  if (action === "listPlannerCatalog") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const { data, error } = await tdb("planner_catalog_entries")
      .select("id, source_type, source_key, label, created_at, updated_at, storefront_only, storefront_only_reason, storefront_only_by_name, storefront_only_at, first_seen_in_orders_at, last_seen_in_orders_at")
      .order("source_type").order("source_key");
    if (error) return json({ error: error.message }, 400);
    return json({ catalog: data || [], count: (data || []).length });
  }

  // Mark a key storefront only, with the reason, or include it again (0082).
  // A mapped key cannot be marked: deactivate its mapping first. The key is
  // added to the catalog if it is not there yet (a storefront key no cart or
  // order has shown).
  if (action === "setStorefrontOnly") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const sourceType = String(body.source_type ?? "");
    const sourceKey = plannerSourceKey(body.source_key);
    const storefrontOnly = body.storefront_only === true;
    const reason = String(body.reason ?? "").trim();
    if (!PLANNER_SOURCE_TYPES.includes(sourceType) || !plannerKeyValid(sourceKey)) return json({ error: "A valid source_type and source_key are required" }, 400);
    if (typeof body.storefront_only !== "boolean") return json({ error: "storefront_only must be true or false" }, 400);
    if (storefrontOnly && (!reason || reason.length > STOREFRONT_REASON_MAX)) return json({ error: `Say why the key is storefront only (1 to ${STOREFRONT_REASON_MAX} characters)` }, 400);
    if (storefrontOnly) {
      const { data: active, error: activeErr } = await tdb("planner_mappings")
        .select("target_component_id").eq("source_type", sourceType).eq("source_key", sourceKey).eq("match", "exact").eq("is_active", true).maybeSingle();
      if (activeErr) return json({ error: activeErr.message }, 400);
      if (active) {
        const holder = await plannerTarget(active.target_component_id);
        return json({ error: `This key is mapped to ${holder ? `"${holder.name}"` : "a component"}. Deactivate the mapping first if the key builds nothing.` }, 409);
      }
    }
    const now = new Date().toISOString();
    const { data: who } = session.uid ? await db.from("users").select("name").eq("id", session.uid).maybeSingle() : { data: null };
    const mark = {
      storefront_only: storefrontOnly, storefront_only_reason: storefrontOnly ? reason : null,
      storefront_only_by: session.uid ?? null, storefront_only_by_name: (who as any)?.name || session.email || null,
      storefront_only_at: now, updated_at: now, updated_by: session.uid ?? null,
    };
    const columns = "source_type, source_key, label, storefront_only, storefront_only_reason, storefront_only_by_name, storefront_only_at";
    // Update first, so a label set on import is kept; insert a key the catalog does not have.
    let { data, error } = await tdb("planner_catalog_entries").update(mark)
      .eq("source_type", sourceType).eq("source_key", sourceKey).select(columns).maybeSingle();
    if (!error && !data) {
      ({ data, error } = await tdb("planner_catalog_entries")
        .insert({ source_type: sourceType, source_key: sourceKey, label: sourceKey, created_by: session.uid ?? null, ...mark })
        .select(columns).maybeSingle());
    }
    if (error) {
      if (/planner_key_mapped/.test(error.message)) return json({ error: "This key has an active mapping. Deactivate the mapping first if the key builds nothing." }, 409);
      return json({ error: error.message }, 400);
    }
    return json({ ok: true, entry: data });
  }

  if (action === "importPlannerCatalog") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    if (!Array.isArray(body.items) || body.items.length > 2_000) return json({ error: "items must be an array of at most 2,000 derived planner source entries" }, 400);
    const seen = new Set<string>();
    const now = new Date().toISOString();
    const items: any[] = [];
    for (const item of body.items) {
      const sourceType = String(item?.source_type ?? "");
      const sourceKey = plannerSourceKey(item?.source_key);
      const label = String(item?.label ?? sourceKey).trim().slice(0, 160);
      if (!PLANNER_SOURCE_TYPES.includes(sourceType) || !plannerKeyValid(sourceKey) || !label) {
        return json({ error: "Every catalog item needs a valid source_type, source_key, and label" }, 400);
      }
      const identity = `${sourceType}:${sourceKey}`;
      if (!seen.has(identity)) {
        seen.add(identity);
        items.push({ source_type: sourceType, source_key: sourceKey, label, updated_at: now, created_by: session.uid ?? null, updated_by: session.uid ?? null });
      }
    }
    if (!items.length) return json({ ok: true, imported: 0, catalog: [] });
    const { data, error } = await tdb("planner_catalog_entries")
      .upsert(items, { onConflict: "organization_id,source_type,source_key" })
      .select("id, source_type, source_key, label, created_at, updated_at");
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true, imported: items.length, catalog: data || [] });
  }

  // Catalog keys are disposable discovery records. Do not allow an active
  // resolver mapping to be orphaned: deactivate that mapping first, which
  // preserves the resolver/audit history, then the obsolete key may be removed.
  if (action === "deletePlannerCatalogEntry") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const sourceType = String(body.source_type ?? "");
    const sourceKey = plannerSourceKey(body.source_key);
    if (!PLANNER_SOURCE_TYPES.includes(sourceType) || !plannerKeyValid(sourceKey)) {
      return json({ error: "A valid source_type and source_key are required" }, 400);
    }
    const { data: activeMapping, error: mappingError } = await tdb("planner_mappings")
      .select("id").eq("source_type", sourceType).eq("source_key", sourceKey).eq("match", "exact").eq("is_active", true).maybeSingle();
    if (mappingError) return json({ error: mappingError.message }, 400);
    if (activeMapping) return json({ error: "Deactivate the active mapping before removing this planner key" }, 409);
    const { error } = await tdb("planner_catalog_entries")
      .delete().eq("source_type", sourceType).eq("source_key", sourceKey);
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  if (action === "listPlannerMappings") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const includeHistory = body.include_history === true;
    const { data, error } = await tdb("planner_mappings")
      .select("id, source_type, source_key, match, target_component_id, quantity_rule, fixed_quantity, is_active, mapping_revision, release_label, supersedes_id, created_at, superseded_at, deactivated_at")
      .order("source_type").order("source_key").order("mapping_revision", { ascending: false });
    if (error) return json({ error: error.message }, 400);
    const rows = data || [];
    const targetIds = [...new Set(rows.map((r: any) => r.target_component_id))];
    const targetMap: Record<string, any> = {};
    if (targetIds.length) {
      const { data: targets } = await tdb("bom_components").select("id, name, part_number, type").in("id", targetIds);
      for (const target of targets || []) targetMap[target.id] = target;
    }
    const latest = includeHistory ? rows : rows.filter((row: any, i: number) =>
      i === rows.findIndex((other: any) => other.source_type === row.source_type && other.source_key === row.source_key && (other.match ?? "exact") === (row.match ?? "exact")));
    const mappings = latest.map((row: any) => ({ ...row, target: targetMap[row.target_component_id] ?? null }));
    return json({ mappings, count: mappings.length, include_history: includeHistory });
  }

  if (action === "getComponentPlannerKeys") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const componentId = String(body.component_id ?? "");
    if (!componentId) return json({ error: "component_id required" }, 400);
    const { data, error } = await tdb("planner_mappings")
      .select("id, source_type, source_key, match, quantity_rule, fixed_quantity, mapping_revision")
      .eq("target_component_id", componentId)
      .eq("is_active", true)
      .order("source_type").order("source_key");
    if (error) return json({ error: error.message }, 400);
    return json({ keys: data || [] });
  }

  if (action === "savePlannerMapping") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const sourceType = String(body.source_type ?? "");
    const sourceKey = plannerSourceKey(body.source_key);
    const targetId = String(body.target_component_id ?? "");
    const quantityRule = body.quantity_rule === "cart_quantity" ? "cart_quantity" : body.quantity_rule === "fixed" ? "fixed" : "";
    const fixedQuantity = quantityRule === "fixed" ? Number(body.fixed_quantity) : null;
    const releaseLabel = body.release_label == null ? null : String(body.release_label).trim().slice(0, 160) || null;
    if (!PLANNER_SOURCE_TYPES.includes(sourceType)) return json({ error: "Invalid source_type" }, 400);
    if (!plannerKeyValid(sourceKey)) return json({ error: "source_key must be a stable key with no spaces (letters, numbers, . _ : * / - only)" }, 400);
    if (!targetId || !await plannerTarget(targetId)) return json({ error: "Choose an existing PIM component or sub-assembly" }, 400);
    if (!quantityRule || (quantityRule === "fixed" && (!Number.isFinite(fixedQuantity) || fixedQuantity! <= 0))) {
      return json({ error: "Choose a quantity rule and enter a fixed quantity greater than zero when required" }, 400);
    }

    const mappingId = String(body.mapping_id ?? "");
    let prior: any = null;
    if (mappingId) {
      const { data } = await tdb("planner_mappings").select("*").eq("id", mappingId).maybeSingle();
      if (!data) return json({ error: "Mapping not found" }, 404);
      if (!data.is_active) return json({ error: "Inactive mappings cannot be edited; create a new mapping instead" }, 400);
      prior = data;
      if (prior.source_type !== sourceType || prior.source_key !== sourceKey) {
        return json({ error: "Source type and source key are immutable; deactivate this mapping and create a new stable source key" }, 400);
      }
      const { error: closeError } = await tdb("planner_mappings")
        .update({ is_active: false, superseded_at: new Date().toISOString() }).eq("id", prior.id);
      if (closeError) return json({ error: closeError.message }, 400);
    } else {
      // No mapping_id: this is a new mapping. Guard against a silent duplicate:
      // if an active mapping already exists for this source key, refuse clearly
      // rather than letting a constraint violation surface a cryptic DB error.
      const { data: existingActive } = await tdb("planner_mappings")
        .select("id, target_component_id")
        .eq("source_type", sourceType).eq("source_key", sourceKey).eq("match", "exact").eq("is_active", true)
        .maybeSingle();
      if (existingActive) {
        // Reached from both the gap-check modal and the component panel, so name the holder rather than a dialog.
        const sameTarget = existingActive.target_component_id === targetId;
        const holder = sameTarget ? null : await plannerTarget(existingActive.target_component_id);
        const error = sameTarget
          ? "This planner key is already assigned to this component."
          : `This planner key is already mapped to ${holder ? `"${holder.name}"` : "another component"}. Remove it there first, or use a different key.`;
        return json({ error }, 409);
      }
    }

    // Use max existing revision + 1 so a re-attempt after a partial failure
    // never collides with the unique index on (source_type, source_key, revision).
    const { data: maxRevRow } = await tdb("planner_mappings")
      .select("mapping_revision")
      .eq("source_type", sourceType).eq("source_key", sourceKey).eq("match", "exact")
      .order("mapping_revision", { ascending: false }).limit(1).maybeSingle();
    // An edit keeps the mapping's match (0085): a base mapping stays a base mapping.
    const match = prior?.match ?? "exact";
    const nextRevision = prior
      ? Number(prior.mapping_revision) + 1
      : maxRevRow ? Number(maxRevRow.mapping_revision) + 1 : 1;

    const startInactive = body.start_inactive === true && !prior;
    const fullLabel = startInactive
      ? [`AI suggested`, new Date().toISOString().slice(0, 10), session.email ?? null].filter(Boolean).join(" · ").slice(0, 160)
      : releaseLabel;
    const { data: created, error } = await tdb("planner_mappings").insert({
      source_type: sourceType, source_key: sourceKey, match, target_component_id: targetId,
      quantity_rule: quantityRule, fixed_quantity: fixedQuantity,
      mapping_revision: nextRevision,
      is_active: !startInactive,
      release_label: fullLabel, supersedes_id: prior?.id ?? null, created_by: session.uid ?? null,
    }).select("id, mapping_revision").maybeSingle();
    if (error) {
      // An edit is append-only. If the new revision cannot be written, restore
      // the prior resolver entry so a transient DB failure never creates a gap.
      if (prior) await tdb("planner_mappings").update({ is_active: true, superseded_at: null }).eq("id", prior.id);
      if (/planner_key_storefront_only/.test(error.message)) return json({ error: "This key is marked storefront only. Include it again in the BOM Mapping Check before mapping it." }, 409);
      if (/planner_mappings_one_active_source/i.test(error.message)) return json({ error: "An active mapping already exists for this source key. Edit or deactivate it first." }, 409);
      if (/planner_mappings_revision_unique/i.test(error.message)) return json({ error: "A mapping at this revision already exists for this source key. Re-run the BOM gap check to see the current state." }, 409);
      return json({ error: error.message }, 400);
    }
    // Keep catalog in sync: a mapped key must always appear in the catalog so
    // the OO resolver's "Saved in the Gateway's list" check stays accurate.
    // ignoreDuplicates preserves any richer label the user set via the import modal.
    await tdb("planner_catalog_entries").upsert(
      { source_type: sourceType, source_key: sourceKey, label: sourceKey, updated_at: new Date().toISOString(), updated_by: session.uid ?? null },
      { onConflict: "organization_id,source_type,source_key", ignoreDuplicates: true },
    );
    return json({ ok: true, id: created?.id, mapping_revision: created?.mapping_revision });
  }

  // Website planner v2 made the door handle style explicit. For a cutout
  // handle, `..._handle_color_white` became
  // `..._handle_cutout_color_white`. This is a controlled vocabulary rename,
  // not a generic source-key editor: mappings are otherwise immutable so the
  // resolver's audit trail remains trustworthy.
  if (action === "migrateLegacyCutoutDoorMappings") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const dryRun = body.dry_run === true;
    const legacyPattern = /^door_.+_handle_color_(white|silver)$/;
    const renamed = (key: string) => key.replace(/_handle_color_(white|silver)$/, "_handle_cutout_color_$1");
    const { data: activeRows, error: activeError } = await tdb("planner_mappings")
      .select("id, source_type, source_key, target_component_id, quantity_rule, fixed_quantity, release_label, mapping_revision")
      .eq("source_type", "door").eq("is_active", true);
    if (activeError) return json({ error: activeError.message }, 400);
    const legacy = (activeRows || []).filter((row: any) => legacyPattern.test(row.source_key));
    if (!legacy.length) return json({ ok: true, dry_run: dryRun, candidates: [], skipped: [] });

    const newKeys = [...new Set(legacy.map((row: any) => renamed(row.source_key)))];
    const { data: newRows, error: newRowsError } = await tdb("planner_mappings")
      .select("id, source_key, target_component_id, is_active, mapping_revision")
      .eq("source_type", "door").in("source_key", newKeys);
    if (newRowsError) return json({ error: newRowsError.message }, 400);

    const byNewKey = new Map<string, any[]>();
    for (const row of newRows || []) byNewKey.set(row.source_key, [...(byNewKey.get(row.source_key) || []), row]);
    const candidates: any[] = [];
    const skipped: any[] = [];
    for (const old of legacy) {
      const source_key = renamed(old.source_key);
      const rows = byNewKey.get(source_key) || [];
      const active = rows.find((row: any) => row.is_active);
      if (active && active.target_component_id !== old.target_component_id) {
        skipped.push({ from: old.source_key, to: source_key, reason: "new_key_has_different_active_target" });
      } else {
        candidates.push({ old, source_key, existing: active || null, next_revision: Math.max(0, ...rows.map((row: any) => Number(row.mapping_revision) || 0)) + 1 });
      }
    }
    if (dryRun) return json({ ok: true, dry_run: true, candidates: candidates.map((row) => ({ from: row.old.source_key, to: row.source_key })), skipped });

    const now = new Date().toISOString();
    const catalogItems = candidates.map((row) => ({
      source_type: "door", source_key: row.source_key, label: row.source_key,
      updated_at: now, created_by: session.uid ?? null, updated_by: session.uid ?? null,
    }));
    if (catalogItems.length) {
      const { error } = await tdb("planner_catalog_entries")
        .upsert(catalogItems, { onConflict: "organization_id,source_type,source_key" });
      if (error) return json({ error: error.message }, 400);
    }

    let migrated = 0;
    for (const row of candidates) {
      if (!row.existing) {
        const release = [row.old.release_label, "Planner key rename: handle_cutout"].filter(Boolean).join(" · ").slice(0, 160);
        const { error } = await tdb("planner_mappings").insert({
          source_type: "door", source_key: row.source_key, target_component_id: row.old.target_component_id,
          quantity_rule: row.old.quantity_rule, fixed_quantity: row.old.fixed_quantity,
          mapping_revision: row.next_revision, release_label: release || null,
          supersedes_id: row.old.id, created_by: session.uid ?? null,
        });
        if (error) return json({ error: error.message, migrated, skipped }, 400);
      }
      const { error: closeError } = await tdb("planner_mappings")
        .update({ is_active: false, superseded_at: now }).eq("id", row.old.id).eq("is_active", true);
      if (closeError) return json({ error: closeError.message, migrated, skipped }, 400);
      const { error: catalogError } = await tdb("planner_catalog_entries")
        .delete().eq("source_type", "door").eq("source_key", row.old.source_key);
      if (catalogError) return json({ error: catalogError.message, migrated, skipped }, 400);
      migrated += 1;
    }
    return json({ ok: true, migrated, skipped });
  }

  if (action === "deactivatePlannerMapping") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const mappingId = String(body.mapping_id ?? "");
    if (!mappingId) return json({ error: "mapping_id required" }, 400);
    const { error } = await tdb("planner_mappings")
      .update({ is_active: false, deactivated_at: new Date().toISOString(), deactivated_by: session.uid ?? null })
      .eq("id", mappingId).eq("is_active", true);
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  if (action === "checkPlannerBomGaps") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const [{ data: catalogRows, error: catalogErr }, { data: mappingRows, error: mappingErr }, storefront] = await Promise.all([
      tdb("planner_catalog_entries").select("source_type, source_key, label, storefront_only, storefront_only_reason, storefront_only_by_name, storefront_only_at, last_seen_in_orders_at").order("source_type").order("source_key"),
      tdb("planner_mappings").select("id, source_type, source_key, match, target_component_id, mapping_revision, release_label").eq("is_active", true),
      fetchStorefrontKeys(),
    ]);
    if (catalogErr) return json({ error: catalogErr.message }, 400);
    if (mappingErr) return json({ error: mappingErr.message }, 400);
    // Check the union of the saved catalog (keys seen in pasted carts) and every key the
    // storefront can emit, so a key no cart has shown yet is still caught.
    const storefrontIds = new Set(storefront.keys.map((k) => `${k.source_type}:${k.source_key}`));
    const catalogIds = new Set((catalogRows || []).map((r: any) => `${r.source_type}:${r.source_key}`));
    // Storefront-only keys (0082) build nothing, so they are no gap: they are
    // listed apart, each with its reason, and can be included again.
    const storefrontOnly = (catalogRows || []).filter((r: any) => r.storefront_only).map((r: any) => ({
      source_type: r.source_type, source_key: r.source_key, reason: r.storefront_only_reason,
      by_name: r.storefront_only_by_name, at: r.storefront_only_at, in_orders: !!r.last_seen_in_orders_at,
    }));
    const catalog: any[] = [
      ...(catalogRows || []).filter((r: any) => !r.storefront_only).map((r: any) => ({ ...r, in_catalog: true, in_storefront: storefrontIds.has(`${r.source_type}:${r.source_key}`), in_orders: !!r.last_seen_in_orders_at })),
      ...storefront.keys
        .filter((k) => !catalogIds.has(`${k.source_type}:${k.source_key}`))
        .map((k) => ({ ...k, label: k.source_key, in_catalog: false, in_storefront: true })),
    ];
    const mappings: any[] = mappingRows || [];
    // The key's own mapping, else (0085) the base mapping for the key without
    // its colour and handle. A base-covered key still needs an article in its
    // colour: the resolver says which family has none (missing_variant).
    const covers = mappingLookup(mappings);
    const variantGaps = await missingVariants(tdb, catalog.filter((entry: any) => covers(entry.source_type, entry.source_key)?.match === "base"));
    const targetIds = [...new Set(mappings.map((m: any) => m.target_component_id).filter(Boolean))];
    const compMap: Record<string, any> = {};
    if (targetIds.length) {
      const { data: comps } = await tdb("bom_components").select("id, name, part_number, type, lifecycle_status").in("id", targetIds);
      for (const c of comps || []) compMap[c.id] = c;
    }
    const gaps: any[] = [];
    let okCount = 0;
    for (const entry of catalog) {
      const key = `${entry.source_type}:${entry.source_key}`;
      const covered = covers(entry.source_type, entry.source_key);
      const mapping = covered?.mapping;
      if (!mapping) {
        gaps.push({ source_type: entry.source_type, source_key: entry.source_key, label: entry.label, in_catalog: entry.in_catalog, in_storefront: entry.in_storefront, in_orders: entry.in_orders === true, status: "no_mapping" });
        continue;
      }
      const comp = compMap[mapping.target_component_id];
      if (!comp) {
        gaps.push({ source_type: entry.source_type, source_key: entry.source_key, label: entry.label, in_catalog: entry.in_catalog, in_storefront: entry.in_storefront, status: "missing_target", target_component_id: mapping.target_component_id });
        continue;
      }
      if (comp.lifecycle_status === "replaced" || comp.lifecycle_status === "flagged") {
        gaps.push({ source_type: entry.source_type, source_key: entry.source_key, label: entry.label, in_catalog: entry.in_catalog, in_storefront: entry.in_storefront, status: comp.lifecycle_status === "replaced" ? "obsolete_target" : "flagged_target", target: { id: comp.id, name: comp.name, part_number: comp.part_number, lifecycle_status: comp.lifecycle_status } });
        continue;
      }
      const missing = variantGaps.get(key);
      if (missing) {
        gaps.push({
          source_type: entry.source_type, source_key: entry.source_key, label: entry.label, in_catalog: entry.in_catalog, in_storefront: entry.in_storefront, in_orders: entry.in_orders === true,
          status: "missing_variant", match: "base", base_key: mapping.source_key,
          target: { id: comp.id, name: comp.name, part_number: comp.part_number, lifecycle_status: comp.lifecycle_status },
          family_name: missing.family_name ?? null, attributes: missing.attributes ?? null,
        });
        continue;
      }
      okCount++;
    }
    const order: Record<string, number> = { missing_target: 0, obsolete_target: 1, flagged_target: 2, missing_variant: 3, no_mapping: 4 };
    gaps.sort((a: any, b: any) => (order[a.status] ?? 9) - (order[b.status] ?? 9));
    // Saved keys the storefront no longer emits: not gaps, but candidates for clean-up.
    const notEmitted = storefront.ok
      ? (catalogRows || []).filter((r: any) => !storefrontIds.has(`${r.source_type}:${r.source_key}`)).map((r: any) => ({ source_type: r.source_type, source_key: r.source_key }))
      : [];
    return json({
      gaps, ok_count: okCount, total: catalog.length,
      storefront: { ok: storefront.ok, url: STOREFRONT_KEYS_URL, count: storefront.keys.length, core_version: storefront.core_version, error: storefront.error },
      not_emitted: notEmitted,
      storefront_only: storefrontOnly,
    });
  }

  if (action === "activatePlannerMapping") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const mappingId = String(body.mapping_id ?? "");
    if (!mappingId) return json({ error: "mapping_id required" }, 400);
    const { data: mapping, error: fetchErr } = await tdb("planner_mappings")
      .select("id, source_type, source_key, match, is_active").eq("id", mappingId).maybeSingle();
    if (fetchErr || !mapping) return json({ error: "Mapping not found" }, 404);
    if (mapping.is_active) return json({ error: "Already active" }, 400);
    const { data: conflict } = await tdb("planner_mappings")
      .select("id").eq("source_type", mapping.source_type).eq("source_key", mapping.source_key).eq("match", mapping.match ?? "exact").eq("is_active", true).maybeSingle();
    if (conflict) return json({ error: "An active mapping already exists for this key. Deactivate it first." }, 409);
    const { error } = await tdb("planner_mappings")
      .update({ is_active: true, deactivated_at: null, deactivated_by: null }).eq("id", mappingId);
    if (error && /planner_key_storefront_only/.test(error.message)) return json({ error: "This key is marked storefront only. Include it again in the BOM Mapping Check before activating its mapping." }, 409);
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  if (action === "listComponents") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    // Fetch the set of component IDs that are active BOM parents in one indexed query.
    // This lets the frontend classify tabs without N×getBom calls.
    const { data: parentRows } = await db.from("bom_edges")
      .select("parent_id, is_reference")
      .eq("organization_id", organizationId)
      .is("effective_to", null);
    const parentIdSet = new Set((parentRows || []).map((r: any) => r.parent_id));
    // PROP-070: how many In-the-box items each component holds, so the list can
    // show a bought part's contents apart from an assembly's structure, and
    // filter on it.
    const boxCount: Record<string, number> = {};
    (parentRows || []).forEach((r: any) => { if (r.is_reference) boxCount[r.parent_id] = (boxCount[r.parent_id] || 0) + 1; });
    const search = body.search ? String(body.search).trim() : null;
    let q = tdb("bom_components")
      .select("id, part_number, oem_number, name, type, make_or_buy, lifecycle_status, replacement_note, flag_reason, source_family_id, source_config_id, category_id, part_type_id, description")
      .order("name");
    if (search) q = (q as any).or(`name.ilike.*${search}*,part_number.ilike.*${search}*`);
    const [{ data: comps, error: ce }, { data: metaRows }, { data: cadRows }] = await Promise.all([
      q,
      // PROP-029: manufacturer_part_number is the canonical OEM field; oem_number on
      // bom_components is legacy. Fetch in parallel and merge below.
      tdb("component_metadata").select("component_id, manufacturer_part_number, preferred_supplier_name"),
      // Phase 1.2: which components have a CAD model registered (for "Parts without CAD" filter).
      tdb("cad_models").select("component_id").not("component_id", "is", null),
    ]);
    if (ce) return json({ error: ce.message }, 400);
    const metaByComp: Record<string, { oem?: string; supplier?: string }> = {};
    for (const m of (metaRows || [])) {
      metaByComp[m.component_id] = {
        oem: m.manufacturer_part_number || undefined,
        supplier: m.preferred_supplier_name || undefined,
      };
    }
    const cadSet = new Set((cadRows || []).map((r: any) => r.component_id));
    const components = (comps || []).map((c: any) => ({
      ...c,
      oem_number: metaByComp[c.id]?.oem || c.oem_number || null,
      supplier_name: metaByComp[c.id]?.supplier || null,
      has_children: parentIdSet.has(c.id),
      box_count: boxCount[c.id] || 0,
      has_cad: cadSet.has(c.id),
    }));
    return json({ components, root_ids: components.map((c: any) => c.id) });
  }

  // --- Part categories (PROP-038) -------------------------------------------
  // A managed list, not a CHECK constraint: a growing range will want new
  // groupings and each one would otherwise be a migration plus a deploy.
  if (action === "listPartCategories") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { data, error } = await tdb("part_categories")
      .select("id, name, sort_order").order("sort_order").order("name");
    if (error) return json({ error: error.message }, 400);
    return json({ categories: data || [] });
  }

  if (action === "createPartCategory") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const name = String(body.name ?? "").trim();
    if (!name) return json({ error: "name required" }, 400);
    const { data: last } = await tdb("part_categories")
      .select("sort_order").order("sort_order", { ascending: false }).limit(1);
    const sort_order = body.sort_order != null ? Number(body.sort_order) : (((last && last[0]?.sort_order) ?? 0) + 10);
    const { data, error } = await tdb("part_categories")
      .insert({ name, sort_order, created_by: session.uid || null }).select("id").maybeSingle();
    if (error) {
      if (String(error.message).includes("part_categories_organization_id_name_key")) {
        return json({ error: `A category named "${name}" already exists.` }, 400);
      }
      return json({ error: error.message }, 400);
    }
    return json({ id: data.id, name, sort_order });
  }

  if (action === "updatePartCategory") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { category_id } = body;
    if (!category_id) return json({ error: "category_id required" }, 400);
    const patch: Record<string, unknown> = {};
    if (body.name !== undefined) {
      const nm = String(body.name).trim();
      if (!nm) return json({ error: "name cannot be empty" }, 400);
      patch.name = nm;
    }
    if (body.sort_order !== undefined) patch.sort_order = Number(body.sort_order);
    if (!Object.keys(patch).length) return json({ error: "nothing to update" }, 400);
    const { error } = await tdb("part_categories").update(patch).eq("id", category_id);
    if (error) {
      if (String(error.message).includes("part_categories_organization_id_name_key")) {
        return json({ error: `A category named "${patch.name}" already exists.` }, 400);
      }
      return json({ error: error.message }, 400);
    }
    return json({ ok: true });
  }

  // Refuses while parts still reference it. Silently orphaning them would drop
  // those parts into Uncategorised with no trace of what they used to be.
  if (action === "deletePartCategory") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { category_id } = body;
    if (!category_id) return json({ error: "category_id required" }, 400);
    const { data: inUse } = await tdb("bom_components").select("id").eq("category_id", category_id).limit(25);
    if (inUse?.length) {
      return json({ error: `${inUse.length >= 25 ? "25+" : inUse.length} part${inUse.length === 1 ? " is" : "s are"} still in this category. Move them first, then delete it.` }, 400);
    }
    const { error } = await tdb("part_categories").delete().eq("id", category_id);
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  if (action === "setComponentCategory") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { component_id, category_id } = body;
    if (!component_id) return json({ error: "component_id required" }, 400);
    if (category_id) {
      const { data: cat } = await tdb("part_categories").select("id").eq("id", category_id).maybeSingle();
      if (!cat) return json({ error: "Category not found" }, 404);
    }
    const { data, error } = await tdb("bom_components")
      .update({ category_id: category_id || null, updated_at: new Date().toISOString(), updated_by: session.uid || null })
      .eq("id", component_id).select("id");
    if (error || !(data || []).length) return json({ error: error?.message || "Part not found" }, error ? 400 : 404);
    return json({ ok: true });
  }

  // --- BOM: add a new component (creates the node + first version "A") ------
  if (action === "addComponent") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { name, type, oem_number, description, notes, category_id, make_or_buy } = body;
    if (!name || !type) return json({ error: "name and type are required" }, 400);

    // Name-collision guard: block accidental duplicates before they are created.
    // If any existing component scores >= 0.85 trigram similarity and the caller
    // has not explicitly confirmed, return 409 so the UI can surface the matches.
    if (!body.force_create) {
      try {
        const { data: sim } = await db.rpc("find_similar_bom_components", {
          p_org_id: organizationId, p_name: String(name).trim(), p_threshold: 0.85, p_max_results: 5,
        });
        if (sim && sim.length > 0) {
          return json({
            error: "Similar components already exist",
            code: "name_collision",
            matches: sim.map((r: any) => ({
              id: r.id, name: r.name, part_number: r.part_number,
              type: r.type, lifecycle_status: r.lifecycle_status,
              score: Math.round(r.score * 100) / 100,
            })),
          }, 409);
        }
      } catch { /* non-fatal — if the check fails, let the create proceed */ }
    }
    const validTypes = COMPONENT_TYPES;
    if (!validTypes.includes(type)) return json({ error: "Invalid type" }, 400);
    // PROP-067 (question 8): Sourcing is chosen, never defaulted. The silent
    // 'purchased' default is why 90 of 91 parts said Purchased without anyone
    // deciding it. A finished good is always bought (CHECK in 0040); a Kit is
    // never bought or built as one thing, and a Dynamic BOM is a configuration,
    // so neither is asked.
    const MAKE_OR_BUY = ["purchased", "manufactured", "assembled", "subcontracted"];
    let sourcing: string | null = null;
    if (type === "finished_good") sourcing = "purchased";
    else if (type === "phantom_assembly") sourcing = "assembled";
    else if (type !== "product_family") {
      if (!MAKE_OR_BUY.includes(make_or_buy)) {
        return json({ error: "Choose its Sourcing: purchased, manufactured, assembled or subcontracted." }, 400);
      }
      sourcing = make_or_buy;
    }
    // PROP-038: a category is required for anything that lands in the Parts tab.
    // Assemblies and Dynamic BOMs are grouped by their own tabs and are exempt.
    const needsCategory = !CATEGORYLESS_TYPES.includes(type);
    if (needsCategory && !category_id) {
      return json({ error: "A category is required for parts. Pick one, or add a new category first." }, 400);
    }
    if (category_id) {
      const { data: cat } = await tdb("part_categories").select("id").eq("id", category_id).maybeSingle();
      if (!cat) return json({ error: "Category not found" }, 404);
    }
    const part_number = newPartNumber();
    const { data: comp, error: ce } = await tdb("bom_components").insert({
      part_number, name: String(name), type,
      oem_number: oem_number ? String(oem_number).trim() : null,
      description: description || null, notes: notes || null,
      category_id: category_id || null,
      lifecycle_status: "active",
      ...(sourcing ? { make_or_buy: sourcing } : {}),
      created_by: session.uid || null,
    }).select("id").maybeSingle();
    if (ce || !comp) return json({ error: ce?.message ?? "Component insert returned no data" }, 400);
    const { data: ver, error: ve } = await tdb("bom_component_versions").insert({
      component_id: comp.id, revision: "A", spec_summary: "Initial revision",
      is_current: true, created_by: session.uid || null,
    }).select("id").maybeSingle();
    if (ve || !ver) return json({ error: ve?.message ?? "Version insert returned no data" }, 400);
    // The INSERT trigger on bom_components writes the 'created' field snapshot.
    // Also write an explicit version_bumped row so Revision A always appears in
    // the Change Log timeline alongside later bumps (B, C, …).
    try {
      await tdb("bom_component_history").insert({
        component_id: comp.id,
        changed_at: new Date().toISOString(),
        changed_by: session.uid || null,
        change_type: "version_bumped",
        part_number: String(part_number).trim(),
        oem_number: oem_number ? String(oem_number).trim() : null,
        name: String(name),
        description: description || null,
        type,
        lifecycle_status: null,
        notes: "Revision A: Initial revision",
      });
    } catch { /* non-fatal — main insert already succeeded */ }
    return json({ id: comp.id, part_number, version_id: ver.id });
  }

  // --- BOM: duplicate a component (PROP-042) ---------------------------------
  // Specs only: the new part carries every component_metadata field but none of
  // the source's children, documents or images. A test report or datasheet is
  // evidence about a specific part — copying those links would make a
  // compliance document appear on a part it was never issued for.
  if (action === "duplicateComponent") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { component_id } = body;
    if (!component_id) return json({ error: "component_id required" }, 400);
    const r = await cloneComponentRow(tdb, session, component_id, body.name);
    if ((r as any).error) return json({ error: (r as any).error }, (r as any).error === "Component not found" ? 404 : 400);
    return json({ id: (r as any).id, part_number: (r as any).part_number, name: (r as any).name });
  }

  // --- BOM: copy an assembly (PROP-059) -------------------------------------
  // Building an assembly by hand is slow; the usual job is "the same thing with
  // one or two parts swapped" — a colour or handle variant.
  //
  // Only the root is cloned. All other nodes (including sub-assemblies) are
  // shared: the copy and the original point to the same child assemblies. Use
  // substitutions (body.substitutions) to swap specific children; shared nodes
  // that need independent edits later can be forked with the ⧉ button at that
  // point, without burdening every copy with pre-emptive clones.
  if (action === "copyAssembly") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { component_id, dry_run } = body;
    if (!component_id) return json({ error: "component_id required" }, 400);

    const MAX_NODES = 300;
    const MAX_DEPTH = 12;

    // PROP-060: { sourceComponentId: replacementComponentId }. Applied while
    // the copy is written, so a replaced branch is never cloned in the first
    // place — copying S and swapping the S parts afterwards would leave the
    // clones behind as litter. Substitution is by component, so a part used in
    // four places is swapped in all four.
    const subsIn = body.substitutions && typeof body.substitutions === "object" ? body.substitutions : {};
    const subs: Record<string, string> = {};
    for (const [from, to] of Object.entries(subsIn)) {
      if (!from || !to || typeof to !== "string") continue;
      if (from === to) continue;                       // a no-op, not an error
      if (from === component_id) {
        return json({ error: "The assembly being copied cannot be replaced by another one." }, 400);
      }
      subs[from] = to;
    }
    if (Object.keys(subs).length) {
      // Every replacement must exist in this tenant. tdb scopes the query, so a
      // component id from another organization simply will not be found.
      const wanted = [...new Set(Object.values(subs))];
      const { data: found } = await tdb("bom_components").select("id").in("id", wanted);
      const ok = new Set((found || []).map((c: any) => c.id));
      const missing = wanted.filter((id) => !ok.has(id));
      if (missing.length) return json({ error: "A replacement component no longer exists." }, 400);
    }

    // Breadth-first over ACTIVE edges only. A closed edge is history, not
    // structure, and copying it would resurrect a part someone removed.
    const nodeMap: Record<string, any> = {};
    const childrenOf: Record<string, any[]> = {};
    const visited = new Set<string>();
    let queue = [component_id as string];
    for (let depth = 0; depth < MAX_DEPTH && queue.length; depth++) {
      const ids = queue.filter((id) => !visited.has(id));
      if (!ids.length) break;
      ids.forEach((id) => visited.add(id));
      if (visited.size > MAX_NODES) {
        return json({ error: `This assembly has more than ${MAX_NODES} nodes. Copy it in parts.` }, 400);
      }
      const { data: comps } = await tdb("bom_components")
        .select("id, name, part_number, type").in("id", ids);
      (comps || []).forEach((c: any) => { nodeMap[c.id] = c; });
      const { data: edges } = await tdb("bom_edges")
        .select("id, parent_id, child_id, child_group_id, slot_sources, quantity, reference_designator, sort_order, fitting_stage, variant_condition, is_reference")
        .in("parent_id", ids).is("effective_to", null)
        .order("sort_order", { ascending: true });
      const next: string[] = [];
      (edges || []).forEach((e: any) => {
        (childrenOf[e.parent_id] ||= []).push(e);
        // A family link (0085) is copied as it is: the family is shared, never cloned.
        if (!e.child_id) return;
        // A replaced child is still recorded (the preview names it) but never
        // expanded — whatever sits under it is not coming with this copy.
        if (!visited.has(e.child_id) && !subs[e.child_id]) next.push(e.child_id);
      });
      // A replaced child is never enqueued, so its row is fetched here — after
      // this batch's edges are known — or the preview would show a blank line
      // where the thing being replaced should be named.
      const namedSubs = [...new Set((edges || [])
        .map((e: any) => e.child_id).filter((cid: string) => subs[cid] && !nodeMap[cid]))];
      if (namedSubs.length) {
        const { data: extra } = await tdb("bom_components").select("id, name, part_number, type").in("id", namedSubs);
        (extra || []).forEach((c: any) => { nodeMap[c.id] = c; visited.add(c.id); });
      }
      queue = next;
    }
    if (!nodeMap[component_id]) return json({ error: "Component not found" }, 404);
    // A node discovered at the depth limit has no entry in childrenOf, so it
    // would be treated as a leaf and REUSED even though it holds structure —
    // a silently wrong copy. Refuse instead.
    if (queue.length) {
      return json({ error: `This assembly is deeper than ${MAX_DEPTH} levels. Copy an inner assembly first, then the outer one.` }, 400);
    }

    const { clones, shared, replaced, edgeCount } = planAssemblyCopy(component_id, childrenOf, visited, subs);
    // Names for the components being substituted IN — they are outside the
    // walked tree, so nothing has fetched them.
    const targetIds = [...new Set(replaced.map((id: string) => subs[id]))];
    const targetMap: Record<string, any> = {};
    if (targetIds.length) {
      const { data: tgts } = await tdb("bom_components").select("id, name, part_number, type").in("id", targetIds);
      (tgts || []).forEach((c: any) => { targetMap[c.id] = c; });
    }

    const describe = (id: string) => ({
      id, name: nodeMap[id]?.name ?? "", part_number: nodeMap[id]?.part_number ?? "", type: nodeMap[id]?.type ?? "",
    });
    if (dry_run) {
      return json({
        dry_run: true,
        will_clone: [...clones].map(describe),
        will_share: shared.map(describe),
        will_replace: replaced.map((id: string) => ({
          ...describe(id),
          with: targetMap[subs[id]]
            ? { id: subs[id], name: targetMap[subs[id]].name, part_number: targetMap[subs[id]].part_number, type: targetMap[subs[id]].type }
            : { id: subs[id], name: "(no longer exists)", part_number: "", type: "" },
        })),
        edge_count: edgeCount,
        suggested_name: `${nodeMap[component_id].name} - copy`,
      });
    }

    // Clone every structural node first, so every edge has both ends by the
    // time it is written. Root first, so its name override lands on the right one.
    const idMap: Record<string, string> = {};
    [...visited].forEach((id) => { idMap[id] = id; });   // shared nodes map to themselves
    Object.entries(subs).forEach(([from, to]) => { idMap[from] = to; });   // replaced nodes point at their substitute
    const ordered = [component_id as string, ...[...clones].filter((id) => id !== component_id)];
    const created: any[] = [];
    for (const srcId of ordered) {
      const r: any = await cloneComponentRow(tdb, session, srcId, srcId === component_id ? body.name : undefined);
      if (r.error) return json({ error: `Copying "${nodeMap[srcId]?.name ?? srcId}" failed: ${r.error}` }, 400);
      idMap[srcId] = r.id;
      created.push(r);
    }

    // One insert rather than one per edge: a 40-row assembly is 40 round trips
    // otherwise, inside a single function invocation.
    const rows: any[] = [];
    for (const parentId of clones) {
      for (const e of (childrenOf[parentId] || [])) {
        rows.push({
          parent_id: idMap[parentId], child_id: e.child_id ? idMap[e.child_id] : null,
          ...(e.child_id ? {} : { child_group_id: e.child_group_id, slot_sources: e.slot_sources }),
          quantity: e.quantity, reference_designator: e.reference_designator,
          sort_order: e.sort_order ?? 0, fitting_stage: e.fitting_stage ?? null,
          variant_condition: e.variant_condition ?? null,
          is_reference: e.is_reference === true,   // PROP-067
        });
      }
    }
    if (rows.length) {
      const { error: ee } = await tdb("bom_edges").insert(rows);
      // The components are already written; say so rather than implying nothing
      // happened, or the user copies again and gets a second set of orphans.
      if (ee) return json({ error: `Copied ${created.length} components, but the structure failed: ${ee.message}` }, 400);
    }

    const rootClone = created[0];
    return json({
      id: rootClone.id, part_number: rootClone.part_number, name: rootClone.name,
      cloned: created.length, shared: shared.length, replaced: replaced.length, edges: rows.length,
    });
  }

  // --- BOM: update component metadata ---------------------------------------
  // Type and Sourcing may change, but not into a combination the children it
  // already holds would break — trg_bom_component_structure (0040) refuses it.
  if (action === "updateComponent") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { component_id, name, description, notes, oem_number, part_number, type: newType, make_or_buy } = body;
    if (!component_id) return json({ error: "component_id required" }, 400);
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString(), updated_by: session.uid || null };
    if (name        !== undefined) patch.name        = String(name);
    if (description !== undefined) patch.description = description;
    if (notes       !== undefined) patch.notes       = notes;
    if (oem_number  !== undefined) patch.oem_number  = oem_number ? String(oem_number).trim() : null;
    if (part_number !== undefined) {
      const { data: cur } = await tdb("bom_components").select("part_number").eq("id", component_id).maybeSingle();
      if (cur && normalisePartNumber(part_number) !== cur.part_number) {
        return json({ error: "The part number cannot be changed: it identifies this part in CAD, Blender, supplier files and orders. Create a new part instead." }, 400);
      }
    }
    if (newType     !== undefined) {
      const validTypes = COMPONENT_TYPES;
      if (!validTypes.includes(newType)) return json({ error: "Invalid type" }, 400);
      patch.type = newType;
    }
    if (make_or_buy !== undefined) {
      const validMOB = ["purchased", "manufactured", "assembled", "subcontracted"];
      if (!validMOB.includes(make_or_buy)) return json({ error: "Invalid make_or_buy" }, 400);
      patch.make_or_buy = make_or_buy;
    }
    const { error } = await tdb("bom_components").update(patch).eq("id", component_id);
    if (error) return json({ error: bomRuleError(error.message) ?? error.message }, 400);
    return json({ ok: true });
  }

  // --- BOM: advance lifecycle status ----------------------------------------
  if (action === "setComponentStatus") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const validStatuses = ["active", "inactive", "replaced", "flagged"];
    const { component_id, lifecycle_status, replacement_note, flag_reason } = body;
    if (!component_id || !lifecycle_status) return json({ error: "component_id and lifecycle_status required" }, 400);
    if (!validStatuses.includes(lifecycle_status)) return json({ error: "Invalid lifecycle_status" }, 400);
    const patch: any = { lifecycle_status, updated_at: new Date().toISOString(), updated_by: session.uid || null };
    if (lifecycle_status === "replaced") {
      patch.replacement_note = replacement_note ? String(replacement_note).slice(0, 1000) : null;
      patch.flag_reason = null;
    } else if (lifecycle_status === "flagged") {
      patch.flag_reason = flag_reason ? String(flag_reason).slice(0, 1000) : null;
      patch.replacement_note = null;
    } else {
      patch.replacement_note = null;
      patch.flag_reason = null;
    }
    if (lifecycle_status === "inactive" || lifecycle_status === "replaced") {
      const { data: now } = await tdb("bom_components").select("lifecycle_status").eq("id", component_id).maybeSingle();
      const refusal = now && !["inactive", "replaced"].includes(now.lifecycle_status) ? await retireRefusal(tdb, component_id) : null;
      if (refusal) return json({ error: refusal }, 400);
    }
    const { error } = await tdb("bom_components").update(patch).eq("id", component_id);
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  // --- BOM: create a new component version (revision auto-computed A→B→…→Z→AA→AB…) --
  if (action === "bumpComponentVersion") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { component_id, spec_summary } = body;
    if (!component_id) return json({ error: "component_id required" }, 400);
    try {
      const r = await bumpComponentRevision(tdb, session, component_id, spec_summary || null);
      return json(r);
    } catch (e: any) {
      return json({ error: e?.message ?? "Bump failed" }, 400);
    }
  }

  // --- BOM: version history for a component ---------------------------------
  if (action === "getComponentHistory") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { component_id } = body;
    if (!component_id) return json({ error: "component_id required" }, 400);
    const { data, error } = await tdb("bom_component_versions").select("id, revision, spec_summary, is_current, created_at, version_snapshot")
      .eq("component_id", component_id).order("created_at", { ascending: false });
    if (error) return json({ error: error.message }, 400);
    return json({ history: data });
  }

  // --- BOM: full field-level change log (trigger-sourced, immutable) ---------
  if (action === "getComponentChangelog") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { component_id } = body;
    if (!component_id) return json({ error: "component_id required" }, 400);

    // Three canonical sources merged into one unified timeline:
    // (1) bom_component_history — field snapshots AND the event rows that have no
    //     canonical source of their own
    // (2) bom_component_versions — all revisions ever, including pre-audit-trail ones
    // (3) component_documents — all linked docs ever, including pre-audit-trail ones
    //
    // Which history rows to read is the subtle part. version_bumped and
    // document_linked are deliberately excluded: sources (2) and (3) already
    // reconstruct those events from the canonical tables, so reading both would
    // double every revision and every document.
    //
    // Everything else must be read here, because nothing else reconstructs it.
    // The filter was ["created","updated"], which silently dropped every drawing
    // event and every document_revised row — they were written correctly and then
    // excluded by the query that displays them. PROP-043 fixed the document
    // SOURCE and missed this; the trail still under-reported, which for an audit
    // trail is the failure that matters most because it looks like nothing
    // happened. Any change_type added in future must be listed here or it will
    // vanish the same way.
    const HISTORY_EVENTS = [
      "created", "updated",
      "document_revised",
      "drawing_linked", "drawing_revised", "drawing_released", "drawing_adopted",
      "drawing_deleted", "cad_deleted",   // §5.5: a retraction is an event in the part's life
      "part_type_changed",                // DRAWING_TEMPLATES §4.6: written by setComponentPartType
    ];
    const [histRes, verRes, docRes] = await Promise.all([
      tdb("bom_component_history")
        .select("id, changed_at, changed_by, change_type, part_number, oem_number, name, description, type, lifecycle_status, notes")
        .eq("component_id", component_id)
        .in("change_type", HISTORY_EVENTS),
      tdb("bom_component_versions")
        .select("id, revision, spec_summary, created_at, created_by")
        .eq("component_id", component_id),
      tdb("component_documents")
        // `uploaded_at`, not `created_at`. Selecting the wrong name made
        // PostgREST reject this query, and because only histRes.error was
        // checked the merge proceeded with zero document entries — the trail
        // looked complete and had never included a single document.
        .select("id, category, label, uploaded_at, uploaded_by")
        .eq("component_id", component_id),
    ]);
    // Check EVERY source. A parallel fetch whose error goes unchecked degrades
    // to an empty list, which is indistinguishable from "nothing happened" — in
    // an audit trail that is the worst possible failure mode. A source that
    // fails is reported, not hidden.
    if (histRes.error) return json({ error: histRes.error.message }, 400);
    const sourcesFailed: string[] = [];
    if (verRes.error) sourcesFailed.push("revisions");
    if (docRes.error) sourcesFailed.push("documents");

    const versionEntries = (verRes.data || []).map((v: any) => ({
      id: v.id,
      changed_at: v.created_at,
      changed_by: v.created_by,
      change_type: "version_bumped",
      notes: `Revision ${v.revision}${v.spec_summary ? ": " + v.spec_summary : ""}`,
    }));

    const docEntries = (docRes.data || []).map((d: any) => ({
      id: d.id,
      changed_at: d.uploaded_at,
      changed_by: d.uploaded_by,
      change_type: "document_linked",
      notes: `Document linked: ${d.label || d.category} (${d.category})`,
    }));

    const changelog = [...(histRes.data || []), ...versionEntries, ...docEntries]
      .sort((a: any, b: any) => new Date(b.changed_at).getTime() - new Date(a.changed_at).getTime());

    // `partial` lets the panel say so out loud rather than render a short list.
    return json(sourcesFailed.length
      ? { changelog, partial: true, sources_failed: sourcesFailed }
      : { changelog });
  }

  // --- BOM: component list for the supplier portal (no cost / sourcing) ------
  // Returns the active components plus their supplier-visible drawings in one
  // round trip. A supplier session gets its assigned parts only
  // (docs/SUPPLIER_PORTAL.md §3); a Rushroom session the whole register.
  if (action === "listSupplierComponents") {
    if (role !== "rushroom" && role !== "supplier") return json({ error: "Not authorised" }, 403);
    const scope = role === "supplier" ? await supplierScope(tdb, session) : null;
    if (role === "supplier" && !scope) return supplierNotLinked();
    let compQ = tdb("bom_components")
      .select("id, part_number, name, type, lifecycle_status, category_id, unit_of_measure, description")
      .not("lifecycle_status", "in", '("replaced","inactive")')
      .order("name");
    if (scope) compQ = scope.partIds.length ? compQ.in("id", scope.partIds) : compQ.eq("id", NIL_UUID);
    let drawQ = tdb("drawings")
      .select("id, drawing_number, title, current_revision_id, owner_component_id, supplier_drawing_number, drawing_type")
      .eq("is_supplier_visible", true)
      .neq("drawing_type", "surgery_template");
    if (scope) drawQ = scope.drawingIds.length ? drawQ.in("id", scope.drawingIds) : drawQ.eq("id", NIL_UUID);
    const [
      { data: comps, error: ce },
      { data: drawingRows },
      { data: cadRows },
      { data: catRows },
    ] = await Promise.all([
      compQ,
      drawQ,
      tdb("cad_models").select("component_id").not("component_id", "is", null),
      tdb("part_categories").select("id, name").order("sort_order").order("name"),
    ]);
    if (ce) return json({ error: ce.message }, 400);

    // Status and letters come from the revisions (docs/STATUS_MODEL.md), so a
    // supplier sees the same "Issue F released · G draft" the portal does.
    const drawingIds = (drawingRows || []).map((d: any) => d.id);
    const revsByDrawing = await loadDrawingRevisions(tdb, drawingIds);
    const compLinks: Record<string, any[]> = {};
    if (drawingIds.length) {
      const { data: links } = await tdb("drawing_components").select("drawing_id, component_id").in("drawing_id", drawingIds);
      const drawById: Record<string, any> = {};
      (drawingRows || []).forEach((d: any) => {
        const derived = deriveObject(revsByDrawing[d.id] || []);
        // Released issue only, as everywhere a supplier reads drawings (§6).
        if (!derived.released) return;
        drawById[d.id] = {
          id: d.id, drawing_number: d.drawing_number, title: d.title, status: "released",
          revision: derived.released.revision,
          released_revision: derived.released?.revision ?? null,
          owner_component_id: d.owner_component_id || null,
          supplier_drawing_number: d.supplier_drawing_number || "",
          drawing_type: d.drawing_type || "engineering",
        };
      });
      (links || []).forEach((l: any) => {
        (compLinks[l.component_id] ||= []).push(drawById[l.drawing_id]);
      });
    }
    const cadSet = new Set((cadRows || []).map((r: any) => r.component_id));
    const components = (comps || []).map((c: any) => ({
      ...c, has_cad: cadSet.has(c.id),
      drawings: (compLinks[c.id] || []).filter(Boolean).sort((a: any, b: any) =>
        a.drawing_number.localeCompare(b.drawing_number, undefined, { numeric: true, sensitivity: "base" })),
    }));
    return json({ components, categories: catRows || [] });
  }

  // --- Supplier portal: the whole page in one call (docs/SUPPLIER_PORTAL.md §3)
  if (action === "supplierHome") {
    if (role !== "supplier") return json({ error: "Supplier only" }, 403);
    const scope = await supplierScope(tdb, session);
    if (!scope) return supplierNotLinked();
    const { data: supplier } = await tdb("suppliers").select("id, name, contact_name, contact_email, status").eq("id", scope.sid).maybeSingle();
    if (!supplier) return supplierNotLinked();
    if (supplier.status !== "active") return json({ error: "Your supplier account is inactive. Contact Rushroom." }, 403);
    const [{ data: userRow }, { data: comps }, files, { count: documents_count }] = await Promise.all([
      session.uid ? db.from("users").select("name, email").eq("id", session.uid).maybeSingle() : Promise.resolve({ data: null }),
      scope.partIds.length
        ? tdb("bom_components").select("id, part_number, name, description").in("id", scope.partIds)
        : Promise.resolve({ data: [] }),
      supplierPartFiles(tdb, scope.partIds),
      tdb("documents").select("id", { count: "exact", head: true }).contains("audience", ["supplier"]),
    ]);
    let newest: string | null = null;
    const later = (a: string | null, b: string | null) => (!a ? b : !b ? a : (a > b ? a : b));
    const parts = ((comps || []) as any[]).map((c) => {
      const flags = scope.parts.get(c.id)!;
      const drawings = flags.drawings ? (files.drawingsByPart.get(c.id) || []) : [];
      const cad = flags.cad ? (files.cadByPart.get(c.id) ?? null) : null;
      let updated_at: string | null = null;
      for (const d of drawings) updated_at = later(updated_at, d.released_at);
      if (cad) updated_at = later(updated_at, cad.released_at);
      newest = later(newest, updated_at);
      return { component_id: c.id, part_number: c.part_number, name: c.name, description: c.description || "", drawings, cad, updated_at };
    }).sort((a, b) => String(a.part_number).localeCompare(String(b.part_number), undefined, { numeric: true, sensitivity: "base" }));
    return json({
      supplier: { id: supplier.id, name: supplier.name, contact_name: supplier.contact_name, contact_email: supplier.contact_email },
      user: { name: userRow?.name || "", email: userRow?.email || session.email || "" },
      parts, documents_count: documents_count ?? 0, updated_at: newest,
      viewing_as: session.imp === true ? (session.actor ?? null) : null,
    });
  }

  // --- Supplier portal: a signed URL for one file, through the one gate ------
  if (action === "supplierFileUrl") {
    if (role !== "supplier") return json({ error: "Supplier only" }, 403);
    const scope = await supplierScope(tdb, session);
    if (!scope) return supplierNotLinked();
    const kind = String(body.kind ?? "");
    const id = String(body.id ?? "");
    const inline = body.inline === true;   // Open/Preview; a Download leaves it unset
    const r = await issueSupplierFile(tdb, session, scope, kind, id, { inline });
    if ("error" in r) return json({ error: r.error }, r.status);
    return json(r);
  }

  // --- Supplier portal: every released file of one kind, through the same gate.
  //     Asked for by Postęp 2026-11-26: one download for all 51 STEPs. The
  //     browser zips; the server only issues URLs — one issueSupplierFile call,
  //     one supplier_file_events row, per file, exactly as a single Download.
  if (action === "supplierBatchFileUrls") {
    if (role !== "supplier") return json({ error: "Supplier only" }, 403);
    const scope = await supplierScope(tdb, session);
    if (!scope) return supplierNotLinked();
    const kind = String(body.kind ?? "cad");
    if (kind !== "cad" && kind !== "drawing") return json({ error: "kind must be cad or drawing" }, 400);
    const [{ data: comps }, files] = await Promise.all([
      scope.partIds.length
        ? tdb("bom_components").select("id, part_number, name").in("id", scope.partIds)
        : Promise.resolve({ data: [] }),
      supplierPartFiles(tdb, scope.partIds),
    ]);
    const parts = ((comps || []) as any[])
      .sort((a, b) => String(a.part_number).localeCompare(String(b.part_number), undefined, { numeric: true, sensitivity: "base" }));
    const out: any[] = [];
    let skipped = 0;
    // A drawing linked to several assigned parts is one file: issued once,
    // audited once, listed under the first part in part-number order.
    const issued = new Set<string>();
    for (const c of parts) {
      const flags = scope.parts.get(c.id)!;
      const wanted = kind === "cad"
        ? (flags.cad && files.cadByPart.get(c.id) ? [{ id: files.cadByPart.get(c.id).cad_file_id, rev: files.cadByPart.get(c.id).revision }] : [])
        : (flags.drawings ? (files.drawingsByPart.get(c.id) || []).map((d: any) => ({ id: d.drawing_revision_id, rev: d.issue, number: d.drawing_number })) : []);
      for (const w of wanted) {
        if (issued.has(w.id)) continue;
        issued.add(w.id);
        const r = await issueSupplierFile(tdb, session, scope, kind, w.id, { inline: true });
        if ("error" in r) { skipped++; continue; }
        out.push({ part_number: c.part_number, name: c.name, revision: w.rev, drawing_number: (w as any).number ?? null, file_name: r.file_name, url: r.url });
      }
    }
    return json({ kind, files: out, skipped, expires_in: 600 });
  }

  // --- BOM: roots visible to suppliers (product_family / sub_assembly not yet
  //     a child of anything else in this org). No cost or sourcing data returned.
  //     A supplier session gets its assigned parts only.
  if (action === "getSupplierBomRoots") {
    if (role !== "rushroom" && role !== "supplier") return json({ error: "Not authorised" }, 403);
    const scope = role === "supplier" ? await supplierScope(tdb, session) : null;
    if (role === "supplier" && !scope) return supplierNotLinked();
    const { data: childRows } = await tdb("bom_edges")
      .select("child_id").is("effective_to", null).eq("is_reference", false);
    const childSet = new Set((childRows || []).map((r: any) => r.child_id));
    let q = tdb("bom_components")
      .select("id, part_number, name, type, description, lifecycle_status, unit_of_measure")
      .in("type", ["product_family", "sub_assembly", "phantom_assembly"])
      .order("name");
    if (scope) q = scope.partIds.length ? q.in("id", scope.partIds) : q.eq("id", NIL_UUID);
    const { data: comps, error } = await q;
    if (error) return json({ error: error.message }, 400);
    const roots = (comps || []).filter((c: any) => !childSet.has(c.id));
    return json({ roots });
  }

  // --- BOM: get tree (BFS, max_depth levels deep) ---------------------------
  if (action === "getBom") {
    const { root_component_id, max_depth, scenario_id } = body;
    if (!root_component_id) return json({ error: "root_component_id required" }, 400);
    const depthLimit = Math.min(Number(max_depth) || 4, 10);
    // A supplier walks its assigned parts only, never the structure above them
    // (docs/SUPPLIER_PORTAL.md §3): the root must be assigned, and every node
    // and edge outside the assignment is dropped from the answer.
    const scope = role === "supplier" ? await supplierScope(tdb, session) : null;
    if (role === "supplier" && !scope) return supplierNotLinked();
    if (scope && !scope.parts.has(String(root_component_id))) return json({ error: "Component not found" }, 404);
    // BFS: fetch children level by level
    const nodeMap: Record<string, any> = {};
    const edges: Array<{ parent_id: string; child_id: string; quantity: number; reference_designator: string | null; sort_order?: number; fitting_stage?: string | null; is_reference?: boolean }> = [];
    const queue: Array<{ id: string; depth: number }> = [{ id: root_component_id, depth: 0 }];
    const visited = new Set<string>();
    // Supplier role gets a reduced field set: no internal notes or sourcing strategy.
    const nodeFields = role === "supplier"
      ? "id, part_number, name, type, category_id, unit_of_measure, lifecycle_status, description"
      : "id, part_number, name, type, make_or_buy, category_id, unit_of_measure, lifecycle_status, notes, description, part_type_id, variant_of_id";
    while (queue.length > 0) {
      const batch = queue.splice(0, queue.length);
      const ids = batch.map((n) => n.id).filter((id) => !visited.has(id));
      if (!ids.length) break;
      ids.forEach((id) => visited.add(id));
      const { data: comps } = await tdb("bom_components").select(nodeFields).in("id", ids);
      (comps || []).forEach((c: any) => { nodeMap[c.id] = c; });
      const currentDepth = batch[0].depth;
      if (currentDepth >= depthLimit) continue;
      const { data: childEdges } = await db.from("bom_edges").select("id, parent_id, child_id, child_group_id, slot_sources, quantity, reference_designator, variant_condition, sort_order, fitting_stage, is_reference")
        .in("parent_id", ids).is("effective_to", null).eq("organization_id", organizationId)
        .order("sort_order", { ascending: true }).order("id", { ascending: true });
      // A family link (0085) points at a family, not a part: the tree shows the
      // family as a node of its own ("family:<id>"), with its members under it.
      const familyIds = [...new Set((childEdges || []).filter((e: any) => !e.child_id && e.child_group_id).map((e: any) => e.child_group_id))]
        .filter((g) => !nodeMap[`family:${g}`]);
      if (familyIds.length && !scope) {
        const [{ data: groups }, { data: members }] = await Promise.all([
          tdb("component_variant_groups").select("id, name, attributes").in("id", familyIds),
          tdb("component_variant_members").select("group_id, component_id").in("group_id", familyIds),
        ]);
        for (const g of groups || []) {
          const id = `family:${g.id}`;
          nodeMap[id] = { id, family_id: g.id, part_number: null, name: g.name, type: "variant_family", attributes: g.attributes || [], lifecycle_status: "active" };
          (members || []).filter((m: any) => m.group_id === g.id).forEach((m: any, i: number) => {
            edges.push({ id: `${id}:${m.component_id}`, parent_id: id, child_id: m.component_id, quantity: 1, reference_designator: null, sort_order: (i + 1) * 10, fitting_stage: null, is_reference: false, family_member: true } as any);
            if (!visited.has(m.component_id)) queue.push({ id: m.component_id, depth: currentDepth + 1 });
          });
        }
      }
      (childEdges || []).forEach((e: any) => {
        if (!e.child_id) {
          if (scope || !e.child_group_id) return;   // a supplier sees parts, never a family
          edges.push({ ...e, child_id: `family:${e.child_group_id}` });
          return;
        }
        if (scope && !scope.parts.has(e.child_id)) return;   // outside the assignment
        edges.push(e);
        if (!visited.has(e.child_id)) queue.push({ id: e.child_id, depth: currentDepth + 1 });
      });
    }
    const nodes = Object.values(nodeMap).filter((n: any) => !scope || scope.parts.has(n.id));
    return json({ nodes, edges });
  }

  // --- BOM: add an edge (child under parent) --------------------------------
  // Turn Postgres constraint noise into something a user can act on.
  function bomEdgeError(raw: string): string {
    const rule = bomRuleError(raw);   // PROP-067: the structure rules (migration 0040)
    if (rule) return rule;
    if (raw.includes("bom_edges_unconditional_unique")) {
      return "That component is already a child of this assembly. Remove the existing link first, or add it with a variant condition.";
    }
    if (raw.includes("BOM cycle detected")) {
      return "That would create a loop: the component is already an ancestor of this assembly.";
    }
    if (raw.includes("no_self_loop")) return "A component cannot be its own child.";
    return raw;
  }

  if (action === "addBomEdge") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { parent_id, child_id, quantity, reference_designator, effective_from, variant_condition, is_reference } = body;
    if (!parent_id || !child_id || !quantity) return json({ error: "parent_id, child_id and quantity required" }, 400);
    // PROP-067: which parent may hold which child is decided by the database
    // (trg_bom_edge_structure, migration 0040) — for this path and every other
    // one that opens a link. Its refusal comes back through bomEdgeError.
    try {
      // PROP-036: new children land at the end of the sibling list.
      const { data: sibs } = await tdb("bom_edges").select("sort_order")
        .eq("parent_id", parent_id).is("effective_to", null)
        .order("sort_order", { ascending: false }).limit(1);
      const nextOrder = ((sibs && sibs[0]?.sort_order) ?? 0) + 10;
      const { data, error } = await tdb("bom_edges").insert({
        parent_id, child_id, quantity: Number(quantity),
        reference_designator: reference_designator || null,
        effective_from: effective_from || new Date().toISOString().slice(0, 10),
        variant_condition: variant_condition ?? null,
        sort_order: nextOrder,
        is_reference: is_reference === true,
      }).select("id").maybeSingle();
      if (error) return json({ error: bomEdgeError(error.message) }, 400);
      return json({ id: data.id });
    } catch (e: any) {
      return json({ error: bomEdgeError(String(e?.message || "")) }, 400);
    }
  }

  // --- PROP-075: Copy direct children from a template assembly into a new one --
  // Used by the create-from-gap flow after the user reviews the structure preview.
  if (action === "copyChildrenInto") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { source_id, target_id, substitutions } = body;
    if (!source_id || !target_id) return json({ error: "source_id and target_id are required" }, 400);

    const subsIn = substitutions && typeof substitutions === "object" ? substitutions : {};
    const subs: Record<string, string> = {};
    for (const [from, to] of Object.entries(subsIn)) {
      if (from && to && typeof to === "string" && from !== to) subs[from] = to;
    }

    // Fetch current active direct children of the source.
    const { data: edges, error: edgesErr } = await tdb("bom_edges")
      .select("child_id, child_group_id, slot_sources, quantity, sort_order, fitting_stage, variant_condition, reference_designator, is_reference")
      .eq("parent_id", source_id)
      .is("effective_to", null)
      .eq("is_reference", false)
      .order("sort_order");
    if (edgesErr) return json({ error: edgesErr.message }, 400);
    if (!edges || !edges.length) return json({ inserted: 0 });

    const today = new Date().toISOString().slice(0, 10);
    let inserted = 0;
    const errors: string[] = [];
    for (const e of edges) {
      // A family link (0085) is copied as a family link: same family, same slots.
      const childId = e.child_id ? subs[e.child_id] ?? e.child_id : null;
      const { error: insErr } = await tdb("bom_edges").insert({
        parent_id: target_id,
        child_id: childId,
        ...(childId ? {} : { child_group_id: e.child_group_id, slot_sources: e.slot_sources }),
        quantity: e.quantity,
        sort_order: e.sort_order,
        fitting_stage: e.fitting_stage || null,
        variant_condition: e.variant_condition ?? null,
        reference_designator: e.reference_designator || null,
        is_reference: false,
        effective_from: today,
      });
      if (insErr) {
        errors.push(`${childId}: ${insErr.message}`);
      } else {
        inserted++;
      }
    }
    if (errors.length && inserted === 0) return json({ error: errors[0] }, 400);
    return json({ inserted, errors });
  }

  // --- PROP-075: Fetch direct children of an assembly for structure preview ---
  if (action === "getDirectChildren") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { component_id } = body;
    if (!component_id) return json({ error: "component_id is required" }, 400);

    const { data: edges, error: edgesErr } = await tdb("bom_edges")
      .select("child_id, quantity, sort_order")
      .eq("parent_id", component_id)
      .is("effective_to", null)
      .eq("is_reference", false)
      .not("child_id", "is", null)
      .order("sort_order");
    if (edgesErr) return json({ error: edgesErr.message }, 400);
    if (!edges || !edges.length) return json({ children: [] });

    const childIds = edges.map((e: any) => e.child_id);
    const { data: comps, error: compsErr } = await tdb("bom_components")
      .select("id, name, part_number, type")
      .in("id", childIds);
    if (compsErr) return json({ error: compsErr.message }, 400);

    const compMap: Record<string, any> = {};
    (comps || []).forEach((c: any) => { compMap[c.id] = c; });

    const children = edges.map((e: any) => {
      const comp = compMap[e.child_id] || {};
      return { id: e.child_id, name: comp.name || "Unknown", part_number: comp.part_number || null, type: comp.type || null, quantity: e.quantity, sort_order: e.sort_order };
    });
    return json({ children });
  }

  // --- BOM cost simulation (PROP-072) — role-checked inside the handler ------
  if (COST_ACTIONS.has(action)) {
    return await handleCostAction(action, body, { role, tdb, uid: (session.uid as string) || null });
  }
  if (COST_REVIEW_ACTIONS.has(action)) {
    return await handleCostReviewAction(action, body, { role, tdb, uid: (session.uid as string) || null });
  }
  // Standard cost of delivery and installation (Order Operations' 0077) — admins of the Rushroom role.
  if (STANDARD_COST_ACTIONS.has(action)) {
    return await handleStandardCostAction(action, body, { role, isPlatformOwner, uid: (session.uid as string) || null });
  }

  // --- BOM: replace a part everywhere it is used (0080) — role-checked inside --
  if (REPLACE_ACTIONS.has(action)) {
    return await handleReplaceAction(action, body, { role, tdb, organizationId, uid: (session.uid as string) || null });
  }

  // --- BOM: the end-to-end impact of a change, keys and orders — role-checked inside --
  if (IMPACT_ACTIONS.has(action)) {
    return await handleImpactAction(action, body, { role, tdb });
  }

  // --- The Variants page, phase B: one change, previewed then saved — role-checked inside --
  if (VARIANT_EDIT_ACTIONS.has(action)) {
    return await handleVariantEdit(action, body, { role, isAdmin, tdb, session, organizationId, fetchStorefrontKeys });
  }

  // --- Variants at scale (0088): product families, the family grid, the gaps list — read only, paged in SQL --
  if (VARIANT_FAMILY_ACTIONS.has(action)) {
    return await handleVariantFamilyAction(action, body, { role, tdb, organizationId, fetchStorefrontKeys });
  }

  // --- BOM test agent: its runs and gaps, for BOM → Test agent (0100, docs/BOM_TEST_AGENT.md) --
  if (BOM_TEST_ACTIONS.has(action)) {
    return await handleBomTest(action, body, { role, tdb, isAdmin, label: actorLabel(session) });
  }

  // --- Storefront geometry: released CAD → the storefront's meshes (0098, docs/STOREFRONT_GEOMETRY.md) --
  if (STOREFRONT_GEOMETRY_ACTIONS.has(action)) {
    return await handleStorefrontGeometry(action, body, { role, isAdmin, tdb, uid: (session.uid as string) || null, orgPrefix });
  }

  // --- BOM: proposed actions for unmapped storefront keys — role-checked inside --
  if (KEY_PROPOSAL_ACTIONS.has(action)) {
    const { data: who } = session.uid ? await db.from("users").select("name").eq("id", session.uid).maybeSingle() : { data: null };
    return await handleKeyProposalAction(action, body, {
      role, tdb, uid: (session.uid as string) || null, email: session.email ?? null, userName: (who as any)?.name ?? null,
      fetchStorefrontKeys, cloneComponentRow,
    });
  }

  // --- BOM: consistency — keys against their family, identical assemblies, renames (docs/BOM_CONSISTENCY.md) --
  if (CONSISTENCY_ACTIONS.has(action)) {
    return await handleConsistencyAction(action, body, { role, tdb, organizationId, uid: (session.uid as string) || null });
  }

  // --- BOM: names built from fields — lists, fields per part (docs/BOM_CONSISTENCY.md §8) --
  if (NAMING_ACTIONS.has(action)) {
    return await handleNamingAction(action, body, { role, isAdmin, tdb, organizationId, uid: (session.uid as string) || null });
  }

  // --- BOM: wrap a bought part in a Prepared sub-assembly (PROP-067) --------
  if (action === "wrapInPrepared") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    return await wrapInPrepared(body, { organizationId, uid: (session.uid as string) || null });
  }

  // --- BOM: close an edge (soft-delete, sets effective_to = today) ----------
  if (action === "removeBomEdge") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { edge_id, parent_id, child_id } = body;
    const today = new Date().toISOString().slice(0, 10);
    // PROP-036: prefer edge_id. PROP-033 relaxed the unique constraint so several
    // variant-conditional edges may exist between the same (parent, child) pair —
    // a pair-keyed close would shut all of them, not the one the user clicked.
    if (edge_id) {
      const { data, error } = await db.from("bom_edges").update({ effective_to: today })
        .eq("id", edge_id).is("effective_to", null)
        .eq("organization_id", organizationId).select("id");
      if (error) return json({ error: error.message }, 400);
      if (!data?.length) return json({ error: "Edge not found or already removed" }, 404);
      return json({ ok: true, closed: data.length });
    }
    // Deprecated pair form, kept for older callers. Closes every active edge
    // between the pair — see the note above before relying on it.
    if (!parent_id || !child_id) return json({ error: "edge_id (preferred) or parent_id and child_id required" }, 400);
    const { data, error } = await db.from("bom_edges").update({ effective_to: today })
      .eq("parent_id", parent_id).eq("child_id", child_id).is("effective_to", null)
      .eq("organization_id", organizationId).select("id");
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true, closed: data?.length ?? 0 });
  }

  // --- BOM: swap a child with its neighbour in the sibling order (PROP-036) --
  if (action === "reorderBomEdge") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { edge_id, direction } = body;
    if (!edge_id || (direction !== "up" && direction !== "down")) {
      return json({ error: "edge_id and direction ('up'|'down') required" }, 400);
    }
    const { data: edge } = await tdb("bom_edges")
      .select("id, parent_id, sort_order").eq("id", edge_id).is("effective_to", null).maybeSingle();
    if (!edge) return json({ error: "Edge not found" }, 404);
    // Nearest active sibling on the chosen side, ordered so the first row wins.
    const q = tdb("bom_edges").select("id, sort_order")
      .eq("parent_id", edge.parent_id).is("effective_to", null).neq("id", edge_id);
    const { data: neighbours } = direction === "up"
      ? await q.lte("sort_order", edge.sort_order ?? 0).order("sort_order", { ascending: false }).limit(1)
      : await q.gte("sort_order", edge.sort_order ?? 0).order("sort_order", { ascending: true }).limit(1);
    const neighbour = neighbours?.[0];
    if (!neighbour) return json({ ok: true, moved: false });  // already at the end
    // Straight swap. Equal values (possible after a backfill) are nudged apart
    // so the swap is still a real reorder rather than a no-op.
    let a = edge.sort_order ?? 0, b = neighbour.sort_order ?? 0;
    if (a === b) { if (direction === "up") a = b + 1; else b = a + 1; }
    await tdb("bom_edges").update({ sort_order: b }).eq("id", edge.id);
    await tdb("bom_edges").update({ sort_order: a }).eq("id", neighbour.id);
    return json({ ok: true, moved: true });
  }

  // --- BOM: legal destinations for moving a child (PROP-036) ----------------
  // Walks the moving node's descendants so a move can never create a cycle,
  // mirroring what trg_check_bom_cycle enforces at INSERT time.
  async function bomDescendantIds(rootId: string): Promise<Set<string>> {
    const seen = new Set<string>([rootId]);
    let frontier = [rootId];
    while (frontier.length) {
      const { data: rows } = await db.from("bom_edges").select("child_id")
        .in("parent_id", frontier).is("effective_to", null)
        .eq("organization_id", organizationId);
      const next = (rows || []).map((r: any) => r.child_id).filter((id: string) => id && !seen.has(id));
      next.forEach((id: string) => seen.add(id));
      frontier = next;
    }
    return seen;
  }

  if (action === "listMoveTargets") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { edge_id } = body;
    if (!edge_id) return json({ error: "edge_id required" }, 400);
    const { data: edge } = await tdb("bom_edges")
      .select("id, parent_id, child_id, variant_condition, is_reference").eq("id", edge_id).is("effective_to", null).maybeSingle();
    if (!edge) return json({ error: "Edge not found" }, 404);
    if (!edge.child_id) return json({ error: "A family link cannot be moved. Remove it and add it under the other assembly." }, 400);

    // (1) never itself, never one of its own descendants — that is the cycle rule
    const blocked = await bomDescendantIds(edge.child_id);
    // (4) a parent that already holds this child unconditionally would be
    //     rejected by PROP-033's partial unique index, so hide it up front
    if (!edge.variant_condition) {
      const { data: existing } = await db.from("bom_edges").select("parent_id")
        .eq("child_id", edge.child_id).is("effective_to", null).is("variant_condition", null)
        .eq("organization_id", organizationId);
      (existing || []).forEach((e: any) => blocked.add(e.parent_id));
    }
    const { data: comps } = await tdb("bom_components")
      .select("id, part_number, name, type, make_or_buy, lifecycle_status").order("name");
    // (2) Every parent that can take the child in SOME form. `takes` says
    //     which: a part takes only In the box, so moving onto one asks — In the
    //     box, or a Prepared assembly built in its place (2026-10-07). Finished
    //     goods take nothing and drop out here.
    const targets = (comps || [])
      .map((c: any) => ({
        ...c,
        takes: {
          fitted: bomChildRule(c.type, c.make_or_buy, false) === null,
          box: bomChildRule(c.type, c.make_or_buy, true) === null,
        },
      }))
      .filter((c: any) =>
        !blocked.has(c.id) &&
        (c.takes.fitted || c.takes.box) &&
        c.id !== edge.parent_id          // already its parent — nothing to do
      );
    return json({ targets, current_parent_id: edge.parent_id });
  }

  // --- BOM: move a child to a different parent (PROP-036) -------------------
  // Edge-scoped by design: a component used in several assemblies moves only in
  // the assembly being viewed. Every other parent link is left untouched.
  if (action === "moveComponentToParent") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { edge_id, new_parent_id, as_reference } = body;
    if (!edge_id || !new_parent_id) return json({ error: "edge_id and new_parent_id required" }, 400);
    const today = new Date().toISOString().slice(0, 10);

    const { data: edge } = await tdb("bom_edges")
      .select("id, parent_id, child_id, quantity, reference_designator, variant_condition, fitting_stage, is_reference")
      .eq("id", edge_id).is("effective_to", null).maybeSingle();
    if (!edge) return json({ error: "Edge not found" }, 404);
    if (!edge.child_id) return json({ error: "A family link cannot be moved. Remove it and add it under the other assembly." }, 400);
    if (new_parent_id === edge.parent_id) return json({ ok: true, new_edge_id: edge.id, moved: false });

    // Re-validate server-side: a filtered picker is a suggestion, not a permission.
    const blocked = await bomDescendantIds(edge.child_id);
    if (blocked.has(new_parent_id)) {
      return json({ error: "That destination is the component itself or one of its own descendants — the move would create a cycle." }, 400);
    }
    const { data: target } = await tdb("bom_components")
      .select("id, type, name").eq("id", new_parent_id).maybeSingle();
    if (!target) return json({ error: "Destination not found" }, 404);
    if (target.type === "finished_good") {
      return json({ error: "A finished good is bought and passed on untouched — it never holds children." }, 400);
    }

    // Close first, insert second. trg_check_bom_cycle is BEFORE INSERT, so it
    // must see the post-move ancestor set — inserting first can reject a
    // legitimate re-parent inside the same branch.
    const { error: closeErr } = await tdb("bom_edges").update({ effective_to: today }).eq("id", edge.id);
    if (closeErr) return json({ error: closeErr.message }, 400);

    try {
      const { data: sibs } = await tdb("bom_edges").select("sort_order")
        .eq("parent_id", new_parent_id).is("effective_to", null)
        .order("sort_order", { ascending: false }).limit(1);
      const nextOrder = ((sibs && sibs[0]?.sort_order) ?? 0) + 10;
      const { data: created, error: insErr } = await tdb("bom_edges").insert({
        parent_id: new_parent_id, child_id: edge.child_id,
        quantity: edge.quantity, reference_designator: edge.reference_designator,
        variant_condition: edge.variant_condition ?? null,
        // A move keeps where the part is fitted and what kind of link it is.
        // Before PROP-067 the stage was silently dropped on every move.
        // as_reference lets a move also change the kind of link: onto a part,
        // the user chooses In the box (true); out of a box into an assembly,
        // it becomes a real child (false). Absent = keep what it was.
        fitting_stage: edge.fitting_stage ?? null,
        is_reference: typeof as_reference === "boolean" ? as_reference : edge.is_reference === true,
        effective_from: today, sort_order: nextOrder,
      }).select("id").maybeSingle();
      if (insErr || !created) throw new Error(insErr?.message || "Edge insert returned no data");

      // Audit: snapshot the moved component so the Change Log records the move.
      const { data: comp } = await tdb("bom_components")
        .select("part_number, oem_number, name, description, type, lifecycle_status")
        .eq("id", edge.child_id).maybeSingle();
      if (comp) {
        try {
          await tdb("bom_component_history").insert({
            component_id: edge.child_id, changed_at: new Date().toISOString(),
            changed_by: session.uid || null, change_type: "updated",
            part_number: comp.part_number, oem_number: comp.oem_number,
            name: comp.name, description: comp.description,
            type: comp.type, lifecycle_status: comp.lifecycle_status,
            notes: `Moved to assembly "${target.name}"`,
          });
        } catch { /* non-fatal — the move itself already succeeded */ }
      }
      return json({ ok: true, new_edge_id: created.id, moved: true });
    } catch (e: any) {
      // Never leave the child detached: re-open the edge we just closed.
      await tdb("bom_edges").update({ effective_to: null }).eq("id", edge.id);
      const msg = String(e?.message || "");
      return json({ error: msg ? bomEdgeError(msg) : "Move failed" }, 400);
    }
  }

  // --- BOM: list all parent assemblies that include a given component --------
  if (action === "listParentsOf") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { component_id } = body;
    if (!component_id) return json({ error: "component_id required" }, 400);
    const { data: edges, error: ee } = await tdb("bom_edges")
      .select("parent_id, quantity, reference_designator, is_reference")
      .eq("child_id", component_id)
      .is("effective_to", null);
    if (ee) return json({ error: ee.message }, 400);
    // A family member (0085) is held through its family: the assemblies whose
    // family link may pick it are listed too, with the family's name.
    const { data: memberOf } = await tdb("component_variant_members").select("group_id").eq("component_id", component_id);
    const groupIds = (memberOf || []).map((m: any) => m.group_id);
    const [{ data: famEdges }, { data: groups }] = groupIds.length
      ? await Promise.all([
        tdb("bom_edges").select("parent_id, quantity, reference_designator, is_reference, child_group_id").in("child_group_id", groupIds).is("effective_to", null),
        tdb("component_variant_groups").select("id, name").in("id", groupIds),
      ])
      : [{ data: [] }, { data: [] }];
    const all = [...(edges || []), ...(famEdges || [])];
    const parentIds = [...new Set(all.map((e: any) => e.parent_id))];
    if (!parentIds.length) return json({ parents: [] });
    const { data: parents } = await tdb("bom_components")
      .select("id, part_number, name, type, make_or_buy, lifecycle_status")   // make_or_buy: PROP-067 wrap dialog
      .in("id", parentIds);
    const result = all.map((e: any) => ({
      parent_id: e.parent_id,
      quantity: e.quantity,
      reference_designator: e.reference_designator,
      is_reference: e.is_reference === true,
      parent: (parents || []).find((p: any) => p.id === e.parent_id) || null,
      ...(e.child_group_id ? { via_family: (groups || []).find((g: any) => g.id === e.child_group_id)?.name ?? "a variant group" } : {}),
    }));
    return json({ parents: result });
  }

  // --- Delete a component and all its related data --------------------------
  // Children of the deleted component become top-level roots (their edges to
  // this component are deleted; their own subtrees are untouched).
  if (action === "deleteComponent") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { component_id } = body;
    if (!component_id) return json({ error: "component_id required" }, 400);
    const { data: comp } = await tdb("bom_components").select("id").eq("id", component_id).maybeSingle();
    if (!comp) return json({ error: "Component not found" }, 404);
    // A part type's reference cannot go (DRAWING_TEMPLATES §4.7), checked before any write.
    const { data: refTypes } = await tdb("part_types").select("name").eq("reference_component_id", component_id).limit(1);
    if ((refTypes || []).length) return json({ error: `Reference of part type ${refTypes![0].name}` }, 409);

    // Server guard: refuse if any BOM edge holds this part as a child (open or historical),
    // any active mapping targets it, or it is in a variant group.
    // Only a part nothing ever used may be deleted; everything else must be retired.
    const { count: heldEdges } = await tdb("bom_edges")
      .select("*", { count: "exact", head: true })
      .eq("child_id", component_id);
    if (heldEdges && heldEdges > 0)
      return json({ error: "BOM_RULE: retire it or replace it first; the part and its links stay" }, 409);
    const { count: activeKeys } = await tdb("planner_mappings")
      .select("*", { count: "exact", head: true })
      .eq("target_component_id", component_id).eq("is_active", true);
    if (activeKeys && activeKeys > 0)
      return json({ error: "BOM_RULE: an active key points at this part; retire or remap it first" }, 409);
    const { count: inVariantGroup } = await tdb("component_variant_members")
      .select("*", { count: "exact", head: true })
      .eq("component_id", component_id);
    if (inVariantGroup && inVariantGroup > 0)
      return json({ error: "BOM_RULE: this part is in a variant group; remove it first" }, 409);

    // Null out any product_passport root references (nullable FK)
    await tdb("product_passports").update({ root_component_id: null }).eq("root_component_id", component_id);

    // PROP-015: if this is a product_family, delete its attribute values, attributes, and saved configurations
    const { data: famAttrs } = await tdb("family_attributes").select("id").eq("family_id", component_id);
    if (famAttrs?.length) {
      const attrIds = famAttrs.map((a: any) => a.id);
      await tdb("family_attribute_values").delete().in("attribute_id", attrIds);
    }
    await tdb("family_attributes").delete().eq("family_id", component_id);
    await tdb("saved_configurations").delete().eq("family_id", component_id);

    // Delete component-level data
    await tdb("component_documents").delete().eq("component_id", component_id);
    await tdb("component_materials").delete().eq("component_id", component_id);
    await tdb("bom_component_versions").delete().eq("component_id", component_id);

    // Delete component images: remove storage objects then DB rows
    const { data: imgs } = await tdb("component_images").select("storage_path").eq("component_id", component_id);
    if (imgs?.length) {
      const paths = (imgs as Array<{ storage_path: string }>).map((i) => i.storage_path).filter(Boolean);
      if (paths.length) await db.storage.from(DOC_BUCKET).remove(paths);
      await tdb("component_images").delete().eq("component_id", component_id);
    }

    // Delete manufacturing routing: work_order_components and routing steps referencing this component
    await tdb("work_order_components").delete().eq("component_id", component_id);
    await tdb("component_routing_steps").delete().eq("component_id", component_id);
    await tdb("product_family_members").delete().eq("component_id", component_id);

    // Delete planner mappings that target this component
    await tdb("planner_mappings").delete().eq("target_component_id", component_id);

    // Delete all BOM edges where this component is parent or child (both directions)
    await tdb("bom_edges").delete().eq("parent_id", component_id);
    await tdb("bom_edges").delete().eq("child_id", component_id);

    // Finally delete the component itself
    const { error: delErr } = await tdb("bom_components").delete().eq("id", component_id);
    if (delErr) return json({ error: delErr.message }, 400);
    return json({ ok: true });
  }

  // --- Materials: get for a component ---------------------------------------
  if (action === "getComponentMaterials") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { component_id } = body;
    if (!component_id) return json({ error: "component_id required" }, 400);
    const { data, error } = await tdb("component_materials").select("*").eq("component_id", component_id).order("substance_name");
    if (error) return json({ error: error.message }, 400);
    return json({ materials: data });
  }

  // --- Materials: upsert one substance row ----------------------------------
  if (action === "upsertComponentMaterial") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { component_id, substance_name, cas_number, percentage_w_w, reach_svhc, rohs_restricted, svhc_threshold_exceeded, notes } = body;
    if (!component_id || !substance_name) return json({ error: "component_id and substance_name required" }, 400);
    const row: Record<string, unknown> = {
      component_id, substance_name: String(substance_name), updated_at: new Date().toISOString(),
    };
    if (cas_number !== undefined) row.cas_number = cas_number;
    if (percentage_w_w !== undefined) row.percentage_w_w = Number(percentage_w_w);
    if (reach_svhc !== undefined) row.reach_svhc = Boolean(reach_svhc);
    if (rohs_restricted !== undefined) row.rohs_restricted = Boolean(rohs_restricted);
    if (svhc_threshold_exceeded !== undefined) row.svhc_threshold_exceeded = Boolean(svhc_threshold_exceeded);
    if (notes !== undefined) row.notes = notes;
    const { error } = await tdb("component_materials").upsert(row, { onConflict: "organization_id,component_id,substance_name" });
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  // --- Documents: get for a component (supplier sees is_supplier_visible=true only) --
  if (action === "getComponentDocuments") {
    const { component_id } = body;
    if (!component_id) return json({ error: "component_id required" }, 400);
    // A supplier reads the documents of its assigned parts only; an unassigned
    // part is "not found" (docs/SUPPLIER_PORTAL.md §6.2).
    if (role === "supplier") {
      const scope = await supplierScope(tdb, session);
      if (!scope) return supplierNotLinked();
      if (!scope.parts.has(String(component_id))) return json({ error: "Component not found" }, 404);
    }
    let q = tdb("component_documents").select("id, category, label, is_supplier_visible, uploaded_at, document_version_id")
      .eq("component_id", component_id).order("uploaded_at", { ascending: false });
    if (role === "supplier") q = q.eq("is_supplier_visible", true);
    const { data: docs, error } = await q;
    if (error) return json({ error: error.message }, 400);
    // Attach document names via document_versions → documents.
    // PROP-044 also returns document_id, the linked revision label, whether a
    // newer revision exists, and how many components share the document — the
    // panel cannot offer "New version" or warn about the blast radius without
    // them, and having to open the Documents library to find out was the whole
    // reason drawings were unreachable from the part.
    const dvIds = (docs || []).map((d: any) => d.document_version_id);
    const meta: Record<string, { name: string; document_id: string; version: string }> = {};
    const latestOf: Record<string, string> = {};   // document_id → newest version label
    const sharedWith: Record<string, number> = {}; // document_id → distinct components linking it
    if (dvIds.length) {
      const { data: dvs } = await tdb("document_versions").select("id, document_id, version").in("id", dvIds);
      const docIds = [...new Set((dvs || []).map((v: any) => v.document_id))];
      if (docIds.length) {
        const { data: docRows } = await tdb("documents").select("id, name").in("id", docIds);
        const docNameMap: Record<string, string> = {};
        (docRows || []).forEach((d: any) => { docNameMap[d.id] = d.name; });
        (dvs || []).forEach((v: any) => {
          meta[v.id] = { name: docNameMap[v.document_id] || "", document_id: v.document_id, version: v.version || "" };
        });

        // Every revision of these documents, so the panel can say "Rev v2 —
        // v3 available" instead of silently showing a stale link.
        const { data: allVers } = await tdb("document_versions")
          .select("id, document_id, version, created_at").in("document_id", docIds)
          .order("created_at", { ascending: true });
        (allVers || []).forEach((v: any) => { latestOf[v.document_id] = v.version || latestOf[v.document_id] || ""; });

        const { data: allLinks } = await tdb("component_documents")
          .select("component_id, document_version_id")
          .in("document_version_id", (allVers || []).map((v: any) => v.id));
        const byDoc: Record<string, Set<string>> = {};
        const verDoc: Record<string, string> = {};
        (allVers || []).forEach((v: any) => { verDoc[v.id] = v.document_id; });
        (allLinks || []).forEach((l: any) => {
          const did = verDoc[l.document_version_id];
          if (!did) return;
          (byDoc[did] ||= new Set()).add(l.component_id);
        });
        Object.entries(byDoc).forEach(([did, set]) => { sharedWith[did] = set.size; });
      }
    }
    const result = (docs || []).map((d: any) => {
      const m = meta[d.document_version_id];
      const documentId = m?.document_id || null;
      const linkedVersion = m?.version || "";
      const latest = documentId ? (latestOf[documentId] || linkedVersion) : linkedVersion;
      return {
        ...d,
        document_name: m?.name || "",
        document_id: documentId,
        version: linkedVersion,
        latest_version: latest,
        outdated: Boolean(latest && linkedVersion && latest !== linkedVersion),
        shared_with: documentId ? (sharedWith[documentId] || 1) : 1,
      };
    });
    return json({ documents: result });
  }

  // --- Documents: attach an existing document_version to a component --------
  if (action === "addComponentDocument") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { component_id, document_version_id, category, label, is_supplier_visible } = body;
    if (!component_id || !document_version_id || !category) return json({ error: "component_id, document_version_id and category required" }, 400);
    const validCats = ["datasheet", "drawing", "test_report", "declaration", "quality_cert", "other"];
    if (!validCats.includes(category)) return json({ error: "Invalid category" }, 400);
    const { data, error } = await tdb("component_documents").insert({
      component_id, document_version_id, category, label: label || null,
      is_supplier_visible: Boolean(is_supplier_visible),
      uploaded_by: session.uid || null,
    }).select("id").maybeSingle();
    if (error) return json({ error: error.message }, 400);
    // Write audit trail — trigger doesn't fire because bom_components isn't touched
    const { data: comp } = await tdb("bom_components")
      .select("organization_id, part_number, oem_number, name, description, type, lifecycle_status")
      .eq("id", component_id).maybeSingle();
    if (comp) {
      const displayLabel = label || category;
      await tdb("bom_component_history").insert({
        organization_id: comp.organization_id,
        component_id,
        changed_at: new Date().toISOString(),
        changed_by: session.uid || null,
        change_type: "document_linked",
        part_number: comp.part_number,
        oem_number: comp.oem_number,
        name: comp.name,
        description: comp.description,
        type: comp.type,
        lifecycle_status: comp.lifecycle_status,
        notes: `Document linked: ${displayLabel} (${category})`,
      });
    }
    return json({ id: data.id });
  }

  // PROP-021 Layer 1 — upload a new document and link it to a BOM component in one round-trip.
  if (action === "uploadAndLinkComponentDocument") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const { component_id, storage_path, file_name, doc_name, doc_category, version, notes, comp_category, label, is_supplier_visible } = body;
    if (!component_id || !storage_path || !file_name || !doc_name)
      return json({ error: "component_id, storage_path, file_name, doc_name required" }, 400);
    const VALID_COMP_CATS = ["datasheet","drawing","test_report","declaration","quality_cert","other"];
    const compCat = VALID_COMP_CATS.includes(String(comp_category ?? "")) ? String(comp_category) : "other";
    const docName = String(doc_name).trim().slice(0, 200);
    const docCategory = (String(doc_category ?? "").trim() || "Uncategorised").slice(0, 80);
    const storagePath = String(storage_path).slice(0, 400);
    const fileName = String(file_name).slice(0, 200);
    // 1. Create document row
    const { data: doc, error: docErr } = await tdb("documents").insert({
      name: docName, category: docCategory, storage_path: storagePath,
      kind: "operational", audience: ["internal"],
    }).select("id").maybeSingle();
    if (docErr || !doc) return json({ error: docErr?.message ?? "Failed to create document" }, 500);
    // 2. Auto-number version label when none supplied
    let versionLabel = String(version ?? "").trim();
    if (!versionLabel) {
      const { count } = await tdb("document_versions").select("id", { count: "exact", head: true }).eq("document_id", doc.id);
      versionLabel = `v${(count ?? 0) + 1}`;
    }
    // 3. Create document_versions row and get back its ID
    const { data: ver, error: verErr } = await tdb("document_versions").insert({
      document_id: doc.id, version: versionLabel.slice(0, 80),
      file_name: fileName, storage_path: storagePath,
      notes: String(notes ?? "").slice(0, 1000), uploaded_by: "rushroom",
    }).select("id").maybeSingle();
    if (verErr || !ver) return json({ error: verErr?.message ?? "Failed to create version" }, 500);
    // 4. Link version to component
    const { error: linkErr } = await tdb("component_documents").insert({
      component_id, document_version_id: ver.id, category: compCat,
      label: label ? String(label).slice(0, 200) : null,
      is_supplier_visible: Boolean(is_supplier_visible),
    });
    if (linkErr) return json({ error: linkErr.message }, 400);
    // 5. Audit trail
    const { data: comp } = await tdb("bom_components")
      .select("organization_id, part_number, oem_number, name, description, type, lifecycle_status")
      .eq("id", component_id).maybeSingle();
    if (comp) {
      await tdb("bom_component_history").insert({
        organization_id: comp.organization_id, component_id,
        changed_at: new Date().toISOString(), changed_by: session.uid || null,
        change_type: "document_linked",
        part_number: comp.part_number, oem_number: comp.oem_number,
        name: comp.name, description: comp.description,
        type: comp.type, lifecycle_status: comp.lifecycle_status,
        notes: `Document uploaded & linked: ${docName} (${compCat})`,
      });
    }
    // version_id: PROP-073 links the costs read from a quote to the quote itself.
    return json({ ok: true, document_id: doc.id, version_id: ver.id });
  }


  // ==========================================================================
  // Pre-assembly eligibility — whether a component may be built ahead of
  // orders. Automatic when something is fitted into it at the Hub; otherwise
  // marked by hand with the checkbox in the component panel (is_stocked).
  // Stock and how much to hold live in Order Operations (its decision 0012).
  // ==========================================================================

  if (action === "getPreAssemblyEligibility") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { component_id } = body;
    if (!component_id) return json({ error: "component_id required" }, 400);
    const [compRes, edgeRes] = await Promise.all([
      tdb("bom_components").select("id, type, is_stocked, lifecycle_status").eq("id", component_id).single(),
      tdb("bom_edges").select("child_id").eq("parent_id", component_id).eq("fitting_stage", "hub")
        .is("effective_to", null).eq("is_reference", false),
    ]);
    if (compRes.error || !compRes.data) return json({ error: "Component not found" }, 404);
    if (edgeRes.error) return json({ error: edgeRes.error.message }, 400);
    const childIds = [...new Set((edgeRes.data || []).map((e) => e.child_id).filter(Boolean))];
    let hubFitted: string[] = [];
    if (childIds.length) {
      const { data: children, error: childErr } = await tdb("bom_components").select("name").in("id", childIds).order("name");
      if (childErr) return json({ error: childErr.message }, 400);
      hubFitted = (children || []).map((c) => c.name);
    }
    return json({
      can_be_eligible: canBeEligibleType(compRes.data.type) && compRes.data.lifecycle_status !== "replaced",
      is_stocked: compRes.data.is_stocked === true,
      hub_fitted: hubFitted,
    });
  }

  if (action === "setAssemblyStocked") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { component_id, is_stocked: flag } = body;
    if (!component_id || typeof flag !== "boolean") return json({ error: "component_id and is_stocked required" }, 400);
    const { data: comp, error: fetchErr } = await tdb("bom_components")
      .select("id, type")
      .eq("id", component_id)
      .single();
    if (fetchErr || !comp) return json({ error: "Component not found" }, 404);
    if (flag && !canBeEligibleType(comp.type))
      return json({ error: "A Kit or Dynamic BOM cannot be built ahead of orders" }, 422);
    const patch: Record<string, unknown> = { is_stocked: flag, updated_at: new Date().toISOString(), updated_by: session.uid || null };
    const { error: updErr } = await tdb("bom_components").update(patch).eq("id", component_id);
    if (updErr) return json({ error: updErr.message }, 400);
    return json({ ok: true });
  }

  // --- Order Surgery on a side panel's part card (Order Operations' 0043) ---
  // What the hub does to a side panel for each interior next to it lives in
  // Order Operations' code; the card shows it read-only. Asked here, server
  // side, so the key never reaches the browser.
  if (action === "getSidePanelSurgery") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    if (!body.component_id) return json({ error: "component_id required" }, 400);
    const { data: mappings, error: mappingError } = await tdb("planner_mappings")
      .select("source_key, target_component_id").eq("source_type", "side_panel").eq("is_active", true);
    if (mappingError) return json({ error: "The planner mappings could not be read" }, 502);
    const targets = [...new Set((mappings || []).map((m: any) => m.target_component_id))];
    const { data: edges, error: edgeError } = targets.length
      ? await tdb("bom_edges").select("parent_id, child_id").in("parent_id", targets).is("effective_to", null).eq("is_reference", false)
      : { data: [], error: null };
    if (edgeError) return json({ error: "The side panels' parts could not be read" }, 502);
    const ids = [...new Set([...targets, ...(edges || []).map((e: any) => e.child_id)])];
    const { data: rows, error: componentError } = ids.length
      ? await tdb("bom_components").select("id, name, part_number").in("id", ids)
      : { data: [], error: null };
    if (componentError) return json({ error: "The side panels' parts could not be read" }, 502);
    const found = sidePanelRole(body.component_id, {
      mappings: mappings || [],
      edges: edges || [],
      components: new Map((rows || []).map((r: any) => [r.id, r])),
    });
    if (!found) return json({ role: null });
    if (!found.worked) return json({ role: found.role, worked: false, panel: found.panel });

    const base = (Deno.env.get("ORDER_OPERATIONS_URL") ?? "").replace(/\/+$/, "");
    const key = Deno.env.get("ORDER_OPERATIONS_SURGERY_KEY") ?? "";
    if (!base || !key) return json({ role: found.role, worked: true, error: "Order Operations is not connected yet." });
    try {
      const res = await fetch(`${base}/api/v1/surgery-rules?panel=${found.role}`, {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`Order Operations answered ${res.status}`);
      const rules = await res.json();
      if (!rules || !Array.isArray(rules.interiors) || !Array.isArray(rules.faces)) throw new Error("Unexpected answer from Order Operations");
      // Build a map of rule_id → template drawing for the sidebar.
      const allRuleIds: string[] = [];
      for (const interior of rules.interiors as any[]) {
        for (const faceRules of Object.values(interior.faces ?? {}) as any[][]) {
          for (const rule of faceRules) { if (rule.id) allRuleIds.push(rule.id); }
        }
      }
      const template_map: Record<string, { drawing_number: string; revision: string | null; drawing_status: string }> = {};
      if (allRuleIds.length) {
        const { data: stFaces } = await tdb("surgery_template_faces")
          .select("rule_id, template_id").in("rule_id", allRuleIds).eq("status", "active");
        if (stFaces && (stFaces as any[]).length) {
          const tplIds = [...new Set((stFaces as any[]).map((f: any) => f.template_id))];
          const { data: tpls } = await tdb("surgery_templates").select("id, drawing_id").in("id", tplIds);
          const drawingIds = [...new Set(((tpls || []) as any[]).map((t: any) => t.drawing_id).filter(Boolean))];
          if (drawingIds.length) {
            const { data: drws } = await tdb("drawings").select("id, drawing_number, current_revision_id").in("id", drawingIds);
            // Status lives on the revision (docs/STATUS_MODEL.md): the template's
            // status is its current revision's, never drawings.status.
            const revsByDrawing = await loadDrawingRevisions(tdb, drawingIds);
            const drawingMap: Record<string, { drawing_number: string; revision: string | null; drawing_status: string }> = {};
            for (const d of (drws || []) as any[]) {
              const derived = deriveObject(revsByDrawing[d.id] || []);
              drawingMap[d.id] = { drawing_number: d.drawing_number, drawing_status: derived.status, revision: derived.current?.revision ?? null };
            }
            const tplMap: Record<string, string> = {};
            for (const t of (tpls || []) as any[]) tplMap[t.id] = t.drawing_id;
            for (const f of stFaces as any[]) {
              const drawingId = tplMap[f.template_id];
              const drw = drawingId ? drawingMap[drawingId] : null;
              if (drw) template_map[f.rule_id] = drw;
            }
          }
        }
      }
      return json({ role: found.role, worked: true, rules, template_map });
    } catch (e) {
      console.error("getSidePanelSurgery", e);
      return json({ role: found.role, worked: true, error: "Order Operations could not be reached. Try again in a moment." });
    }
  }

  // --- Operations on a component (migration 0052, Order Operations' 0039) ---
  // What we do to a component — drill a customer's holes, route a cut-out —
  // and where (Hub or Site). Owned by the component (family_id is null);
  // Order Operations runs the Hub operations for each customer order.
  if (["listComponentOperations", "saveComponentOperation", "deleteComponentOperation", "moveComponentOperation"].includes(action)) {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const opColumns = "id, component_id, step_number, operation_type, stage, instruction_text, variant_condition, drawing_id";
    const listOps = async (componentId: string) => {
      const { data, error } = await tdb("component_routing_steps").select(opColumns)
        .eq("component_id", componentId).is("family_id", null).order("step_number");
      if (error) throw new Error(error.message);
      return data || [];
    };
    // Step numbers are unique per component, so a reorder parks rows on high
    // numbers first and then writes 1..n, as reorderFamilyRoutingSteps does.
    const renumber = async (ids: string[]) => {
      for (let i = 0; i < ids.length; i++) await tdb("component_routing_steps").update({ step_number: 10000 + i + 1 }).eq("id", ids[i]);
      for (let i = 0; i < ids.length; i++) await tdb("component_routing_steps").update({ step_number: i + 1 }).eq("id", ids[i]);
    };
    try {
      if (action === "listComponentOperations") {
        if (!body.component_id) return json({ error: "component_id required" }, 400);
        // Drawings that show this part: owned by it, or linked to it.
        const [owned, linked] = await Promise.all([
          tdb("drawings").select("id").eq("owner_component_id", body.component_id),
          tdb("drawing_components").select("drawing_id").eq("component_id", body.component_id),
        ]);
        const drawingIds = [...new Set([...(owned.data || []).map((d: any) => d.id), ...(linked.data || []).map((d: any) => d.drawing_id)])];
        const drawings = await operationDrawings(tdb, drawingIds.map((id) => ({ drawing_id: id })));
        return json({
          operations: await listOps(body.component_id),
          drawings: [...drawings.entries()].map(([id, d]) => ({ id, ...d })).sort((a, b) => a.drawing_number.localeCompare(b.drawing_number)),
        });
      }
      if (action === "saveComponentOperation") {
        const { id: opId, component_id, operation_type, stage } = body;
        const instruction = String(body.instruction_text ?? "").trim();
        if (!component_id || !OPERATION_TYPES.includes(operation_type) || !instruction)
          return json({ error: "component_id, an operation type and an instruction are required" }, 400);
        if (stage !== null && stage !== undefined && !["hub", "site"].includes(stage))
          return json({ error: "Where must be Hub, Site or empty" }, 400);
        if (instruction.length > 2000) return json({ error: "Keep the instruction under 2000 characters" }, 400);
        const condition = operationCondition(body.condition);
        if (condition === undefined) return json({ error: `The condition takes a face (left, right), a size (S, M, L), an interior code (0–20) and an item the module holds (${ITEM_KINDS.join(", ")}), each optional` }, 400);
        const drawingId = body.drawing_id || null;
        if (drawingId) {
          const { data: drawing } = await tdb("drawings").select("id").eq("id", drawingId).maybeSingle();
          if (!drawing) return json({ error: "Drawing not found" }, 404);
        }
        const row = { operation_type, stage: stage ?? null, instruction_text: instruction, variant_condition: condition, drawing_id: drawingId };
        if (opId) {
          const { error } = await tdb("component_routing_steps").update(row).eq("id", opId).eq("component_id", component_id).is("family_id", null);
          if (error) return json({ error: error.message }, 400);
        } else {
          const existing = await listOps(component_id);
          const { error } = await tdb("component_routing_steps").insert({ ...row, component_id, family_id: null, step_number: existing.length + 1 });
          if (error) return json({ error: error.message }, 400);
        }
        return json({ ok: true, operations: await listOps(component_id) });
      }
      const { id: opId, component_id } = body;
      if (!opId || !component_id) return json({ error: "id and component_id required" }, 400);
      const ops = await listOps(component_id);
      const index = ops.findIndex((op: any) => op.id === opId);
      if (index < 0) return json({ error: "Operation not found" }, 404);
      if (action === "deleteComponentOperation") {
        const { error } = await tdb("component_routing_steps").delete().eq("id", opId);
        if (error) return json({ error: error.message }, 400);
        await renumber(ops.filter((op: any) => op.id !== opId).map((op: any) => op.id));
      } else {
        const target = body.direction === "up" ? index - 1 : index + 1;
        if (target < 0 || target >= ops.length) return json({ ok: true, operations: ops });
        const ids = ops.map((op: any) => op.id);
        [ids[index], ids[target]] = [ids[target], ids[index]];
        await renumber(ids);
      }
      return json({ ok: true, operations: await listOps(component_id) });
    } catch (ex) {
      return json({ error: (ex as Error).message }, 400);
    }
  }

  // ==========================================================================
  // PROP-045: Drawings — a first-class domain, not a document category.
  // Writes are rushroom-only. Reads are open to manufacturing partners through
  // ONE choke point (supplierDrawingScope) so that making visibility selective
  // per supplier later changes a single function rather than every query.
  // ==========================================================================

  if (action === "listDrawings") {
    if (role !== "rushroom" && role !== "supplier") return json({ error: "Not authorised" }, 403);
    // A supplier lists the drawings of its assigned parts (SUPPLIER_PORTAL §3).
    const scope = role === "supplier" ? await supplierScope(tdb, session) : null;
    if (role === "supplier" && !scope) return supplierNotLinked();
    let q = tdb("drawings").select(
      "id, drawing_number, title, current_revision_id, is_supplier_visible, created_at, "
      + "owner_component_id, node_sequence, supplier_drawing_number, drawing_type");
    q = supplierDrawingScope(q, role, scope?.drawingIds);
    if (body.drawing_type) q = q.eq("drawing_type", String(body.drawing_type));
    const { data: rows, error } = await q;
    if (error) return json({ error: error.message }, 400);

    let drawings = rows || [];

    // Status is derived from the revisions (docs/STATUS_MODEL.md §2): the
    // current issue's status, plus the released issue if there is one. The
    // status filter therefore applies here, not in the query.
    const revsByDrawing = await loadDrawingRevisions(tdb, drawings.map((d: any) => d.id));
    const derivedOf = (d: any) => deriveObject(revsByDrawing[d.id] || []);
    if (body.status) {
      const want = String(body.status);
      drawings = drawings.filter((d: any) => derivedOf(d).status === want);
    }

    // Scope to one part when asked — the panel's Drawings tab.
    const componentId = String(body.component_id ?? "").trim();
    const { data: allLinks } = await tdb("drawing_components").select("drawing_id, component_id, role");
    const links = allLinks || [];
    if (componentId) {
      const ids = new Set(links.filter((l: any) => l.component_id === componentId).map((l: any) => l.drawing_id));
      drawings = drawings.filter((d: any) => ids.has(d.id));
    }

    const partsCount: Record<string, number> = {};
    links.forEach((l: any) => { partsCount[l.drawing_id] = (partsCount[l.drawing_id] || 0) + 1; });

    // PROP-046: free drawings must be findable, or "free" becomes where drawings
    // go to be forgotten.
    if (body.free_only === true) drawings = drawings.filter((d: any) => !d.owner_component_id);

    const ownerIds = [...new Set(drawings.map((d: any) => d.owner_component_id).filter(Boolean))];
    const ownerMap: Record<string, any> = {};
    if (ownerIds.length) {
      const { data: owners } = await tdb("bom_components").select("id, name, part_number").in("id", ownerIds);
      (owners || []).forEach((c: any) => { ownerMap[c.id] = c; });
    }

    // A supplier builds from the released issue only (docs/STATUS_MODEL.md §6):
    // no released issue, no drawing; and the released issue is the one shown.
    if (role === "supplier") drawings = drawings.filter((d: any) => derivedOf(d).released);
    // The Template column (DRAWING_TEMPLATES §5.8), Rushroom only: which
    // template version the current issue is pinned to.
    const labelOf = role === "rushroom" ? await templateLabelsByRevision(tdb) : null;
    const result = drawings.map((d: any) => {
      const derived = derivedOf(d);
      const shown = role === "supplier" ? derived.released : derived.current;
      // A supplier is told the owner only when the owner is one of its parts (§6.2).
      const ownerShown = !!d.owner_component_id && (!scope || scope.parts.has(d.owner_component_id));
      const tpl = labelOf && derived.current ? labelOf.get(derived.current.id) ?? null : null;
      return {
      id: d.id, drawing_number: d.drawing_number, title: d.title, status: shown?.status ?? derived.status,
      revision: shown?.revision ?? "",
      released_revision: derived.released?.revision ?? null,
      is_supplier_visible: d.is_supplier_visible,
      drawing_type: d.drawing_type || "engineering",
      parts_count: partsCount[d.id] || 0,
      owner_component_id: ownerShown ? d.owner_component_id : null,
      owner_name: ownerShown ? (ownerMap[d.owner_component_id]?.name || "") : "",
      owner_part_number: ownerShown ? (ownerMap[d.owner_component_id]?.part_number || "") : "",
      node_sequence: d.node_sequence || null,
      supplier_drawing_number: d.supplier_drawing_number || "",
      is_free: !d.owner_component_id,
      // What a supplier may build from: the released issue, and only when the
      // drawing is shown to suppliers at all (docs/DRAWINGS_TAB_UX.md §10).
      supplier_sees: d.is_supplier_visible && derived.released ? derived.released.revision : null,
      // Phase 8: the On cell's words, the state and its tone (§7).
      ...(labelOf ? { template_label: tpl?.label ?? null, template_state: tpl?.state ?? null, template_tone: tpl?.tone ?? null } : {}),
      };
    }).sort((a: any, b: any) => a.drawing_number.localeCompare(b.drawing_number, undefined, { numeric: true, sensitivity: "base" }));

    return json({ drawings: result, count: result.length });
  }

  if (action === "getDrawing") {
    if (role !== "rushroom" && role !== "supplier") return json({ error: "Not authorised" }, 403);
    const drawing_id = String(body.drawing_id ?? "");
    if (!drawing_id) return json({ error: "drawing_id required" }, 400);

    const scope = role === "supplier" ? await supplierScope(tdb, session) : null;
    if (role === "supplier" && !scope) return supplierNotLinked();
    let q = tdb("drawings").select(DRAWING_FIELDS).eq("id", drawing_id);
    q = supplierDrawingScope(q, role, scope?.drawingIds);
    const { data: rows, error } = await q;
    if (error) return json({ error: error.message }, 400);
    const drawing = (rows || [])[0];
    // A supplier asking for a withheld drawing gets "not found", not "forbidden":
    // a 403 would confirm the drawing exists.
    if (!drawing) return json({ error: "Drawing not found" }, 404);

    const { data: revisions, error: revErr } = await tdb("drawing_revisions")
      .select(DRAWING_REV_FIELDS)
      .eq("drawing_id", drawing_id).order("created_at", { ascending: false });

    // The drawing reports what its revisions say (docs/STATUS_MODEL.md): status
    // is the current issue's, released_revision the one a supplier may build from.
    const derived = deriveObject(revisions || []);
    drawing.status = derived.status;
    drawing.released_revision = derived.released?.revision ?? null;
    // Suppliers see the released issue only, and open on it (§6).
    let shownRevisions = revisions || [];
    if (role === "supplier") {
      if (!derived.released) return json({ error: "Drawing not found" }, 404);
      shownRevisions = shownRevisions.filter((r: any) => r.status === "released");
      drawing.status = "released";
      drawing.current_revision_id = derived.released.id;
    }

    const { data: linkRows, error: linkErr } = await tdb("drawing_components")
      .select("id, component_id, role, linked_at").eq("drawing_id", drawing_id);
    // A supplier is told of its own parts on the drawing, no other (§6.2).
    const links = scope ? (linkRows || []).filter((l: any) => scope.parts.has(l.component_id)) : (linkRows || []);

    // Name the parts, so the panel can say which BOM nodes a revision affects.
    let components: any[] = [];
    if (links.length) {
      const { data: comps } = await tdb("bom_components")
        .select("id, name, part_number").in("id", links.map((l: any) => l.component_id));
      const byId: Record<string, any> = {};
      (comps || []).forEach((c: any) => { byId[c.id] = c; });
      components = links.map((l: any) => ({
        link_id: l.id, component_id: l.component_id, role: l.role,
        name: byId[l.component_id]?.name || "", part_number: byId[l.component_id]?.part_number || "",
      }));
    }

    // "Made from" (docs/DRAWINGS_TAB_UX.md §10): the CAD file each issue was
    // drawn from — by source_cad_file_id first, else by the STEP's sha256 that
    // drawset.py records — resolved to its CAD Rev letter. Three queries for
    // the whole drawing, never one per revision.
    const SRC_FILE_FIELDS = "id, cad_model_revision_id, file_name, sha256";
    const srcIds = [...new Set(shownRevisions.map((r: any) => r.source_cad_file_id).filter(Boolean))];
    const srcShas = [...new Set(shownRevisions.map((r: any) => r.source_sha256).filter(Boolean))];
    const srcFileById: Record<string, any> = {};
    const srcFileBySha: Record<string, any> = {};
    if (srcIds.length) {
      const { data } = await tdb("cad_model_files").select(SRC_FILE_FIELDS).in("id", srcIds);
      for (const f of (data || []) as any[]) srcFileById[f.id] = f;
    }
    if (srcShas.length) {
      // A resend of unchanged geometry gives two files one sha: the drawing
      // was made from the one that existed first, so the oldest wins.
      const { data } = await tdb("cad_model_files").select(SRC_FILE_FIELDS + ", created_at")
        .in("sha256", srcShas).order("created_at", { ascending: true });
      for (const f of (data || []) as any[]) if (f.sha256 && !srcFileBySha[f.sha256]) srcFileBySha[f.sha256] = f;
    }
    const srcRevIds = [...new Set([...Object.values(srcFileById), ...Object.values(srcFileBySha)]
      .map((f: any) => f.cad_model_revision_id).filter(Boolean))];
    const cadLetterOf: Record<string, string> = {};
    if (srcRevIds.length) {
      const { data } = await tdb("cad_model_revisions").select("id, revision").in("id", srcRevIds);
      for (const r of (data || []) as any[]) cadLetterOf[r.id] = r.revision;
    }
    const sourceCadOf = (r: any) => {
      const f = (r.source_cad_file_id && srcFileById[r.source_cad_file_id])
        || (r.source_sha256 && srcFileBySha[r.source_sha256]) || null;
      if (!f) return null;
      return {
        cad_revision: cadLetterOf[f.cad_model_revision_id] ?? null,
        file_name: f.file_name ?? null,
        sha_short: String(f.sha256 || "").slice(0, 8),
      };
    };
    // The file is reached through drawingFileUrl (a signed URL), never by its
    // storage path: the path stays on the server.
    shownRevisions = shownRevisions.map(({ storage_path: _path, ...r }: any) => r);
    // The CAD registry is Rushroom-only everywhere else (listCadModels,
    // getComponentCad answer suppliers 403): a supplier gets no source_cad.
    shownRevisions = shownRevisions.map((r: any) => ({ ...r, source_cad: role === "rushroom" ? sourceCadOf(r) : null }));

    // Same rule as PROP-043's changelog: a source that fails is reported, never
    // silently rendered as an empty list.
    const failed: string[] = [];
    if (revErr) failed.push("revisions");
    if (linkErr) failed.push("components");
    // A supplier gets the drawing's identity, never the row: no owner outside
    // the assignment, no created_by, no render spec, no organization.
    const drawingOut = role === "supplier"
      ? {
          id: drawing.id, drawing_number: drawing.drawing_number, title: drawing.title,
          drawing_type: drawing.drawing_type || "engineering", current_revision_id: drawing.current_revision_id,
          supplier_drawing_number: drawing.supplier_drawing_number ?? null,
          owner_component_id: scope && drawing.owner_component_id && scope.parts.has(drawing.owner_component_id) ? drawing.owner_component_id : null,
        }
      : drawing;
    // Step 3: the twin drawing's number beside its id (Rushroom; a supplier's drawingOut carries neither).
    if (role === "rushroom") drawing.twin_drawing_number = (await loadTwin(tdb, drawing))?.drawing_number ?? null;
    const payload: any = { drawing: drawingOut, revisions: shownRevisions, components };
    if (failed.length) { payload.partial = true; payload.sources_failed = failed; }
    return json(payload);
  }

  // Step 3 (STEP3 contract §5): the hand of a handed part's drawing and its mirror drawing. A stored fact,
  // never derived from part names. Setting A's twin to B writes both rows: B's twin is A and B's hand the
  // opposite of A's. Clearing A's twin clears B's. A hand of null clears the twin on both rows.
  if (action === "setDrawingHand") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const drawing_id = String(body.drawing_id ?? "").trim();
    const hand = body.hand === "left" || body.hand === "right" ? body.hand : body.hand == null || body.hand === "" ? null : "?";
    const twin_id = String(body.twin_drawing_id ?? "").trim() || null;
    if (!drawing_id) return json({ error: "drawing_id required" }, 400);
    if (hand === "?") return json({ error: "hand must be left, right or empty" }, 400);
    const { data: a } = await tdb("drawings").select("id, drawing_number, hand, twin_drawing_id").eq("id", drawing_id).maybeSingle();
    if (!a) return json({ error: "Drawing not found" }, 404);
    if (twin_id && twin_id === a.id) return json({ error: "A drawing is not its own mirror" }, 400);
    if (twin_id && !hand) return json({ error: "A mirror needs a hand" }, 400);
    let b: any = null;
    if (twin_id) {
      const { data: tb } = await tdb("drawings").select("id, drawing_number, hand, twin_drawing_id").eq("id", twin_id).maybeSingle();
      if (!tb) return json({ error: "Drawing not found" }, 404);
      if (tb.twin_drawing_id && tb.twin_drawing_id !== a.id) {
        const { data: other } = await tdb("drawings").select("id, drawing_number").eq("id", tb.twin_drawing_id).maybeSingle();
        return json({ error: `${tb.drawing_number} is already the mirror of ${other?.drawing_number ?? "another drawing"}` }, 409);
      }
      b = tb;
    }
    // A's old twin, when it is not the new one, lets go of A (it keeps its hand).
    if (a.twin_drawing_id && a.twin_drawing_id !== twin_id) {
      const { error } = await tdb("drawings").update({ twin_drawing_id: null }).eq("id", a.twin_drawing_id).eq("twin_drawing_id", a.id);
      if (error) return json({ error: error.message }, 400);
    }
    // B's mirror is cleared first, so the CHECK never sees a twin without a hand.
    const { error: aErr } = await tdb("drawings").update({ hand, twin_drawing_id: b ? b.id : null }).eq("id", a.id);
    if (aErr) return json({ error: aErr.message }, 400);
    if (b) {
      const { error: bErr } = await tdb("drawings").update({ hand: hand === "left" ? "right" : "left", twin_drawing_id: a.id }).eq("id", b.id);
      if (bErr) return json({ error: bErr.message }, 400);
    }
    return json({ ok: true, drawing_id: a.id, hand, twin_drawing_id: b ? b.id : null, twin_drawing_number: b ? b.drawing_number : null });
  }

  // Step 3 (STEP3 contract §4, §8.3): what a sheet's QR opens. The issue's status and its hashes, never a
  // file. A supplier is answered within its scope (the gate of issueSupplierFile) and, for a draft or a
  // superseded issue, its status and the current issue only. Anything else is "Not found".
  if (action === "checkDrawingIssue") {
    if (role !== "rushroom" && role !== "supplier") return json({ error: "Not found" }, 404);
    const drawing_id = String(body.drawing_id ?? "").trim();
    const issue = String(body.issue ?? "").trim().toUpperCase().slice(0, 10);
    if (!drawing_id || !issue || !isUuid(drawing_id)) return json({ error: "Not found" }, 404);
    let q = tdb("drawings").select("id, drawing_number, title, current_revision_id").eq("id", drawing_id);
    if (role === "supplier") {
      const scope = await supplierScope(tdb, session);
      if (!scope) return json({ error: "Not found" }, 404);
      q = supplierDrawingScope(q, "supplier", scope.drawingIds);
    }
    const { data: drows } = await q;
    const d = (drows || [])[0];
    if (!d) return json({ error: "Not found" }, 404);
    const { data: revs } = await tdb("drawing_revisions")
      .select("id, revision, status, released_at, dimension_list_sha256, pdf_sha256").eq("drawing_id", d.id);
    const list = ((revs || []) as any[]).sort((x, y) => compareRevision(x.revision, y.revision));
    const r = list.find((x) => String(x.revision).toUpperCase() === issue);
    if (!r) return json({ error: "Not found" }, 404);
    const derived = deriveObject(list);
    const current_issue = role === "supplier" ? derived.released?.revision ?? null
      : list.find((x) => x.id === d.current_revision_id)?.revision ?? derived.current?.revision ?? null;
    if (role === "supplier" && r.status !== "released") {
      return json({ issue: r.revision, status: r.status, current_issue });
    }
    const sha8 = (v: unknown) => (v ? String(v).trim().toLowerCase().slice(0, 8) : null);
    const out: any = {
      drawing_id: d.id, revision_id: r.id, drawing_number: d.drawing_number, title: d.title, issue: r.revision, status: r.status,
      released_at: r.released_at ?? null, current_issue,
      dimension_list_sha8: sha8(r.dimension_list_sha256), pdf_sha8: sha8(r.pdf_sha256),
      pdf_sha256: r.pdf_sha256 ? String(r.pdf_sha256).trim().toLowerCase() : null,
    };
    out.line = checkLine(out);
    return json(out);
  }

  if (action === "createDrawing") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const drawing_number = String(body.drawing_number ?? "").trim();
    const title = String(body.title ?? "").trim();
    if (!drawing_number) return json({ error: "drawing_number required" }, 400);
    if (!title) return json({ error: "title required" }, 400);
    const { data, error } = await tdb("drawings").insert({
      drawing_number: drawing_number.slice(0, 80), title: title.slice(0, 200),
      // projection_angle, sheet_size and scale are no longer taken from the body
      // (DRAWINGS_TAB_UX.md §12, step E); the columns are dropped by 0064.
      is_supplier_visible: body.is_supplier_visible === false ? false : true,
      created_by: session.uid || null,
    }).select("id").maybeSingle();
    if (error) {
      // The unique index is per organization, so this is a duplicate number.
      if (/duplicate key|unique/i.test(error.message)) {
        return json({ error: `Drawing ${drawing_number} already exists` }, 400);
      }
      return json({ error: error.message }, 400);
    }
    return json({ ok: true, id: data?.id });
  }

  if (action === "addDrawingRevision") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const drawing_id = String(body.drawing_id ?? "");
    const storage_path = String(body.storage_path ?? "");
    const file_name = String(body.file_name ?? "");
    if (!drawing_id || !storage_path || !file_name) {
      return json({ error: "drawing_id, storage_path and file_name required" }, 400);
    }
    const { data: drawRows } = await tdb("drawings").select("id, drawing_number, title").eq("id", drawing_id);
    const drawing = (drawRows || [])[0];
    if (!drawing) return json({ error: "Drawing not found" }, 404);

    // The whole rule lives in insertDrawingRevision, shared with
    // finishDrawingRender (a rendered issue follows the same rule): a letter
    // that "is below the current" issue is refused, the new issue becomes
    // current (the drawing's pointer is moved with
    // syncDrawingStatus(tdb, drawing_id)), source_cad_file_id / source_sha256
    // are recorded, and the change fans out to every part the drawing depicts.
    const r = await insertDrawingRevision(tdb, session, drawing, {
      revision: body.revision, storage_path, file_name,
      notes: body.notes ? String(body.notes) : null,
      source_cad_file_id: body.source_cad_file_id, source_sha256: body.source_sha256,
    });
    if ("error" in r) return json({ error: r.error }, r.status);
    return json({ ok: true, id: r.id, revision: r.revision, ...r.audit });
  }

  if (action === "linkDrawingToComponent") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const drawing_id = String(body.drawing_id ?? "");
    const component_id = String(body.component_id ?? "");
    const linkRole = String(body.role ?? "depicts");
    if (!drawing_id || !component_id) return json({ error: "drawing_id and component_id required" }, 400);
    if (!["depicts", "installation", "wiring"].includes(linkRole)) {
      return json({ error: "role must be depicts, installation or wiring" }, 400);
    }
    const { data: drawRows } = await tdb("drawings").select("id, drawing_number, title").eq("id", drawing_id);
    const drawing = (drawRows || [])[0];
    if (!drawing) return json({ error: "Drawing not found" }, 404);

    const { error } = await tdb("drawing_components").insert({
      drawing_id, component_id, role: linkRole, linked_by: session.uid || null,
    });
    if (error) {
      if (/duplicate key|unique/i.test(error.message)) {
        return json({ error: "That drawing is already linked to this part in that role" }, 400);
      }
      return json({ error: error.message }, 400);
    }
    await writeBomHistory(tdb, session, component_id, "drawing_linked",
      `Drawing linked: ${drawing.drawing_number} ${drawing.title} (${linkRole})`);
    return json({ ok: true });
  }

  if (action === "unlinkDrawingFromComponent") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const drawing_id = String(body.drawing_id ?? "");
    const component_id = String(body.component_id ?? "");
    if (!drawing_id || !component_id) return json({ error: "drawing_id and component_id required" }, 400);
    // Removes the link only. The drawing itself is never deleted here — losing a
    // released drawing because a link was tidied up is not a recoverable mistake.
    let q = tdb("drawing_components").delete().eq("drawing_id", drawing_id).eq("component_id", component_id);
    if (body.role) q = q.eq("role", String(body.role));
    const { error } = await q;
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  // Status is a property of the revision (docs/STATUS_MODEL.md §5.1): the body
  // names the revision. The drawing-level alias setDrawingStatus is gone with
  // the 0063/0064 clean-up — no client called it, and an unknown action
  // already answers "unknown action".
  if (action === "setDrawingRevisionStatus") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const status = String(body.status ?? "");
    const revision_id = String(body.drawing_revision_id ?? "");
    if (!revision_id || !status) return json({ error: "drawing_revision_id and status required" }, 400);
    const { data: revRows } = await tdb("drawing_revisions").select("id, drawing_id").eq("id", revision_id);
    const found = (revRows || [])[0];
    if (!found) return json({ error: "Revision not found" }, 404);
    const drawing_id = String(found.drawing_id);

    const { data: drawRows } = await tdb("drawings")
      .select("id, drawing_number, title, current_revision_id").eq("id", drawing_id);
    const drawing = (drawRows || [])[0];
    if (!drawing) return json({ error: "Drawing not found" }, 404);

    const revisions = (await loadDrawingRevisions(tdb, [drawing_id]))[drawing_id] || [];
    const rev = revisions.find((r: any) => r.id === found.id);
    if (!rev) return json({ error: "This drawing has no revision to set a status on" }, 400);

    let superseded = 0;
    let supersedeOnly: any = null;
    let supersedeJob: string | null = null;
    if (status === "released") {
      // Step 3 (STEP3 contract §1, §8.3): an issue whose render stamped its facts (title-block form 2) is
      // released by a short `release` job that stamps Approved onto the clean PDF; the row flips when that job
      // finishes. Hand uploads and issues rendered before step 3 flip here, as before.
      const check = releaseCheck("drawing", revisions, rev);
      if (!("error" in check) && !check.already) {
        const { data: pin, error: pinErr } = await tdb("drawing_revisions")
          .select("id, storage_path, render_job_id, dimension_list_sha256, geometry_sha256, spec_version_id").eq("id", rev.id).maybeSingle();
        // The pins decide whether the issue is checked at all: a read that fails is "cannot be read", never a
        // hand upload (rev, from DRAWING_REV_FIELDS, carries no pins to fall back on).
        if (pinErr || !pin) return json({ error: OVERLAP_WORDS.unreadable(rev.revision || "?") }, 409);
        const { data: renderJob } = pin?.render_job_id
          ? await tdb("drawing_render_jobs").select("id, status, result, component_id").eq("id", pin.render_job_id).maybeSingle()
          : { data: null };
        // Step 7: an engine-drawn issue whose sheets print one text over another is not released (a hand
        // upload is not checked). Before the plan, the job and the flip: nothing is stamped, nothing moves.
        const gate = layoutGate({ rev: { ...rev, ...pin, render_job_id: pin.render_job_id ?? null }, renderJob });
        if ("error" in gate) return json({ error: gate.error }, 409);
        const prior = deriveObject(revisions.filter((r: any) => r.status === "released" && r.id !== rev.id)).current ?? null;
        // The prior issue's own render: a flip that replaces a stamped issue (it prints Approved) still owes it its
        // SUPERSEDED copy, made by a release job that stamps that copy only (supersede_only).
        const { data: priorPin } = prior
          ? await tdb("drawing_revisions").select("id, storage_path, render_job_id").eq("id", prior.id).maybeSingle()
          : { data: null };
        const { data: priorRenderJob } = priorPin?.render_job_id
          ? await tdb("drawing_render_jobs").select("id, status, result").eq("id", priorPin.render_job_id).maybeSingle()
          : { data: null };
        const plan = releasePlan({ rev: { ...rev, render_job_id: pin?.render_job_id ?? null }, renderJob,
          prior: prior ? { ...prior, storage_path: priorPin?.storage_path ?? prior.storage_path ?? null, render_job_id: priorPin?.render_job_id ?? null } : null,
          priorRenderJob });
        if (plan.plan === "job" || plan.supersede) {
          await expireDrawingRenderJobs(tdb, session);
          const { data: open } = await tdb("drawing_render_jobs").select("id, mode, issue, status")
            .eq("drawing_id", drawing_id).in("status", ["requested", "running"]).limit(1);
          if ((open || []).length) {
            if (open![0].mode === "release") return json({ error: `Issue ${open![0].issue} is being released`, job_id: open![0].id }, 409);
            return json({ error: "A render of this drawing is running; release it after that", job_id: open![0].id }, 409);
          }
        }
        if (plan.plan === "flip" && plan.supersede) supersedeOnly = plan.supersede;
        if (plan.plan === "job") {
          const at = new Date().toISOString();
          const { data: who } = session.uid
            ? await db.from("users").select("id, name, email").eq("id", session.uid).maybeSingle()
            : { data: null };
          const approved = approvedLine(who, at);
          if ("error" in approved) return json({ error: approved.error }, 400);
          const { data: queued, error: qErr } = await tdb("drawing_render_jobs").insert({
            mode: "release", drawing_id, revision_id: rev.id, issue: rev.revision, status: "requested",
            component_id: renderJob?.component_id ?? null, created_drawing: false,
            requested_by: session.uid || null, requested_at: at, steps: newRenderSteps("release"),
            params: { storage_path: pin?.storage_path ?? null, render_job_id: pin?.render_job_id ?? null,
                      prior_revision_id: plan.supersede?.id ?? null, approved },
          }).select("id").maybeSingle();
          if (qErr) {
            if (/duplicate key|unique/i.test(qErr.message)) return json({ error: `Issue ${rev.revision} is being released` }, 409);
            return json({ error: qErr.message }, 400);
          }
          // The row is not touched: it stays a draft until the job finishes.
          return json({ ok: true, queued: true, job_id: queued?.id, status: "draft", revision: rev.revision, revision_id: rev.id });
        }
      }
      const r = await releaseRevisionRow(tdb, session, "drawing_revisions", "drawing", revisions, rev);
      if ("error" in r) return json({ error: r.error }, r.status);
      superseded = r.superseded;
      if (r.already) {
        await syncDrawingStatus(tdb, drawing_id, revisions);
        return json({ ok: true, already: true, status, revision: rev.revision, superseded: 0, audited: 0, bumped: [] });
      }
      // The flip replaced a stamped issue: queue the job that stamps its SUPERSEDED copy (nothing else). The
      // release itself is done; a copy that is never made leaves the prior issue's released file served, as before.
      if (supersedeOnly && (r.superseded_ids || []).includes(supersedeOnly.id)) {
        const { data: queued } = await tdb("drawing_render_jobs").insert({
          mode: "release", drawing_id, revision_id: rev.id, issue: rev.revision, status: "requested",
          component_id: null, created_drawing: false,
          requested_by: session.uid || null, requested_at: new Date().toISOString(), steps: newRenderSteps("release"),
          params: { supersede_only: true, prior_revision_id: supersedeOnly.id },
        }).select("id").maybeSingle();
        supersedeJob = queued?.id ?? null;
      }
    } else {
      // Three states (§5.1): draft → released is the one hand move, so every
      // other word lands here and is refused with the table's answer —
      // "Cannot go from draft to checked". The write below stays for the day
      // the table grows an entry; today nothing reaches it.
      if (!canTransition("drawing", rev.status, status)) {
        return json({ error: `Cannot go from ${rev.status} to ${status}` }, 400);
      }
      const stamp = transitionStamp(status, session);
      const { error } = await tdb("drawing_revisions").update(stamp).eq("id", rev.id);
      if (error) return json({ error: error.message }, 400);
      Object.assign(rev, stamp);
    }
    // The drawing's current_revision_id follows its issues.
    await syncDrawingStatus(tdb, drawing_id, revisions);

    const audit = status === "released"
      ? await recordDrawingEvent(tdb, session, drawing_id, "drawing_released",
          `Drawing released: ${drawing.drawing_number} ${drawing.title} Issue ${rev.revision}`, { bump: false })
      : { audited: 0, bumped: [] };

    return json({ ok: true, status, revision: rev.revision, revision_id: rev.id, superseded,
      ...(supersedeJob ? { superseded_copy_job_id: supersedeJob } : {}), ...audit });
  }

  if (action === "setDrawingSupplierVisibility") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const drawing_id = String(body.drawing_id ?? "");
    if (!drawing_id) return json({ error: "drawing_id required" }, 400);
    const visible = body.is_supplier_visible !== false;
    const { error } = await tdb("drawings").update({ is_supplier_visible: visible }).eq("id", drawing_id);
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true, is_supplier_visible: visible });
  }

  if (action === "drawingFileUrl") {
    if (role !== "rushroom" && role !== "supplier") return json({ error: "Not authorised" }, 403);
    const revision_id = String(body.drawing_revision_id ?? "");
    if (!revision_id) return json({ error: "drawing_revision_id required" }, 400);
    // A supplier goes through the one file gate (SUPPLIER_PORTAL §6.1): the
    // assignment, the drawings flag, released, supplier-visible — 404 on any
    // miss — and the download is logged, exactly as supplierFileUrl does.
    if (role === "supplier") {
      const scope = await supplierScope(tdb, session);
      if (!scope) return supplierNotLinked();
      const r = await issueSupplierFile(tdb, session, scope, "drawing", revision_id, { inline: true });
      if ("error" in r) return json({ error: r.error }, r.status);
      return json(r);
    }
    const { data: revs } = await tdb("drawing_revisions")
      .select("id, drawing_id, storage_path, file_name, status, superseded_storage_path").eq("id", revision_id);
    const rev = (revs || [])[0];
    if (!rev) return json({ error: "Revision not found" }, 404);
    // Step 3: a superseded issue that has its stamped SUPERSEDED copy is served that copy (Rushroom only;
    // a supplier is served released issues only). Its released file is never rewritten.
    const superseded = rev.status === "superseded" && rev.superseded_storage_path;
    const path = superseded ? rev.superseded_storage_path : rev.storage_path;
    const fileName = superseded ? String(rev.file_name || "drawing.pdf").replace(/(\.pdf)?$/i, " SUPERSEDED.pdf") : rev.file_name;
    const { data: signed, error } = await db.storage.from(DOC_BUCKET).createSignedUrl(path, 60 * 60);
    if (error) return json({ error: error.message }, 500);
    return json({ url: signed?.signedUrl, file_name: fileName, expires_in: 60 * 60 });
  }


  // PROP-046: the whole New-drawing modal in one action.
  //
  // The node comes first and the file comes with it, so a drawing cannot exist
  // half-made. The system assigns BOTH the drawing number and the revision
  // letter — neither is accepted from the request, because an identity the
  // caller can choose is an identity that collides, drifts, and ends up being
  // the supplier's rather than ours.
  if (action === "createDrawingWithRevision") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const storage_path = String(body.storage_path ?? "");
    const file_name = String(body.file_name ?? "");
    const title = String(body.title ?? "").trim();
    if (!storage_path || !file_name) return json({ error: "storage_path and file_name required" }, 400);
    if (!title) return json({ error: "title required" }, 400);

    // drawing_type: 'engineering' (default) or 'surgery_template'. Surgery
    // template drawings are always internal (not supplier-visible) and always
    // free (no owner_component_id — they serve many parts, not one).
    const drawingType = body.drawing_type === "surgery_template" ? "surgery_template" : "engineering";

    // Free drawing = no owner. Explicit, not a default: the modal makes the
    // user choose, so an unattached drawing is a decision, not an oversight.
    // Surgery template drawings are always free — they belong to no single part.
    const ownerId = drawingType === "surgery_template" ? null : (String(body.owner_component_id ?? "").trim() || null);
    let owner: any = null;
    if (ownerId) {
      const { data: comps } = await tdb("bom_components").select("id, name, part_number").eq("id", ownerId);
      owner = (comps || [])[0];
      if (!owner) return json({ error: "That part was not found" }, 404);
    }

    // Same alphabet as part_number: no I, O, 0 or 1, because these numbers get
    // read off a printed drawing and typed back in.
    const drawing_number = await generateDrawingNumber(tdb);

    // "Drawing 2 of this part" — a handle a human can hold. Per owner; free
    // drawings have none, since there is nothing to be the second of.
    let node_sequence: number | null = null;
    if (ownerId) {
      const { data: siblings } = await tdb("drawings").select("node_sequence").eq("owner_component_id", ownerId);
      const used = (siblings || []).map((d: any) => d.node_sequence || 0);
      node_sequence = (used.length ? Math.max(...used) : 0) + 1;
    }

    const { data: created, error } = await tdb("drawings").insert({
      drawing_number, title: title.slice(0, 200),
      drawing_type: drawingType,
      owner_component_id: ownerId, node_sequence,
      supplier_drawing_number: body.supplier_drawing_number ? String(body.supplier_drawing_number).slice(0, 120) : null,
      // projection_angle, sheet_size and scale are no longer taken from the body
      // (DRAWINGS_TAB_UX.md §12, step E); the columns are dropped by 0064.
      // Surgery template drawings are internal — never share jig geometry with suppliers.
      is_supplier_visible: drawingType === "surgery_template" ? false : (body.is_supplier_visible === false ? false : true),
      created_by: session.uid || null,
    }).select("id").maybeSingle();
    if (error) return json({ error: error.message }, 400);
    const drawingId = created?.id;

    // Issue A goes through insertDrawingRevision like every other issue
    // (DYNAMIC_DRAWINGS §5.1: two file writers only) — the letter rule, the
    // current-revision pointer and syncDrawingStatus cannot drift from a
    // hand-added or rendered issue. The audit fan-out finds no linked part
    // yet; the "Drawing created" line below is this action's own trace.
    const drawing = { id: drawingId, drawing_number, title };
    const rev = await insertDrawingRevision(tdb, session, drawing, {
      revision: "A", storage_path, file_name,
      notes: body.notes ? String(body.notes) : null,
      supplier_revision: body.supplier_revision ? String(body.supplier_revision) : null,
      supplier_file_name: file_name,
    });
    if ("error" in rev) {
      // The drawing row without its file is worse than nothing — it is a record
      // that looks complete and is not. Roll it back rather than leave a stub.
      await tdb("drawings").delete().eq("id", drawingId);
      return json({ error: rev.error }, rev.status);
    }

    let audited = 0;
    if (ownerId) {
      // The owner is also a link, so every existing query that walks
      // drawing_components sees it without knowing about ownership.
      await tdb("drawing_components").insert({
        drawing_id: drawingId, component_id: ownerId, role: "depicts", linked_by: session.uid || null,
      });
      if (await writeBomHistory(tdb, session, ownerId, "drawing_linked",
        `Drawing created: ${drawing_number} ${title} Rev A`)) audited++;
    }

    return json({ ok: true, id: drawingId, drawing_number, revision: "A", node_sequence, audited });
  }

  // A development drawing becoming a controlled one. An event, not a quiet edit.
  if (action === "adoptDrawing") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const drawing_id = String(body.drawing_id ?? "");
    const component_id = String(body.component_id ?? "");
    if (!drawing_id || !component_id) return json({ error: "drawing_id and component_id required" }, 400);

    const { data: rows } = await tdb("drawings")
      .select("id, drawing_number, title, owner_component_id").eq("id", drawing_id);
    const drawing = (rows || [])[0];
    if (!drawing) return json({ error: "Drawing not found" }, 404);
    // Re-homing a drawing that already belongs to a part rewrites what a
    // released revision was built against. That is a different and riskier
    // operation and must not hide inside adoption.
    if (drawing.owner_component_id) {
      return json({ error: "That drawing already belongs to a part. Re-homing an owned drawing is not supported here." }, 400);
    }

    const { data: comps } = await tdb("bom_components").select("id, name").eq("id", component_id);
    if (!(comps || []).length) return json({ error: "That part was not found" }, 404);

    const { data: siblings } = await tdb("drawings").select("node_sequence").eq("owner_component_id", component_id);
    const used = (siblings || []).map((d: any) => d.node_sequence || 0);
    const node_sequence = (used.length ? Math.max(...used) : 0) + 1;

    const { error } = await tdb("drawings")
      .update({ owner_component_id: component_id, node_sequence }).eq("id", drawing_id);
    if (error) return json({ error: error.message }, 400);

    // Adopting also links, unless the link is somehow already there.
    const { data: existing } = await tdb("drawing_components")
      .select("id").eq("drawing_id", drawing_id).eq("component_id", component_id);
    if (!(existing || []).length) {
      await tdb("drawing_components").insert({
        drawing_id, component_id, role: "depicts", linked_by: session.uid || null,
      });
    }
    const audited = await writeBomHistory(tdb, session, component_id, "drawing_adopted",
      `Drawing adopted: ${drawing.drawing_number} ${drawing.title} (was a free drawing)`) ? 1 : 0;

    return json({ ok: true, node_sequence, audited });
  }

  // PROP-019: COGS/cost action blocks removed — financial analysis belongs in ERP, not compliance portal.

  // ==========================================================================
  // Phase 1.2: CAD file registry — cad_models + cad_model_files
  //
  // CAD and drawings are separate domains: CAD answers "what is the geometry",
  // drawings answer "what are the instructions". The connection is indirect:
  // component → cad_models (1:1) and component → drawing_components (1:N).
  // Multiple formats per revision (f3z / step / glb) are separate rows in
  // cad_model_files, each hanging off a cad_model_revisions row (migration
  // 0060). Status lives on the revision — docs/STATUS_MODEL.md.
  // ==========================================================================

  if (action === "cadUploadUrl") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const fileName = String(body.fileName ?? "file");
    // CAD files live in DOC_BUCKET under cad/<org>/ — same bucket as drawings,
    // separate prefix so they can be scoped independently if needed later.
    const path = `cad/${orgPrefix}${Date.now()}-${safeName(fileName)}`;
    const { data, error } = await db.storage.from(DOC_BUCKET).createSignedUploadUrl(path);
    if (error) return json({ error: error.message }, 500);
    return json({ signedUrl: data.signedUrl, token: data.token, path });
  }

  if (action === "linkCadDocument") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const component_id = String(body.component_id ?? "").trim() || null;
    const fusion_document_id   = String(body.fusion_document_id ?? "").trim().slice(0, 400) || null;
    const fusion_project_id    = String(body.fusion_project_id ?? "").trim().slice(0, 200) || null;
    const fusion_document_name = String(body.fusion_document_name ?? "").trim().slice(0, 400) || null;
    const notes = body.notes ? String(body.notes).slice(0, 1000) : null;
    if (!component_id && !fusion_document_id) {
      return json({ error: "component_id or fusion_document_id required" }, 400);
    }
    // Check the component exists when supplied.
    if (component_id) {
      const { data: comp } = await tdb("bom_components").select("id").eq("id", component_id).maybeSingle();
      if (!comp) return json({ error: "Component not found" }, 404);
    }
    // Upsert: one CAD model per component. If already linked, update the Fusion metadata.
    const { data: existing } = component_id
      ? await tdb("cad_models").select("id").eq("component_id", component_id).maybeSingle()
      : { data: null };
    if (existing) {
      const patch: Record<string, unknown> = {};
      if (fusion_project_id    !== null) patch.fusion_project_id    = fusion_project_id;
      if (fusion_document_id   !== null) patch.fusion_document_id   = fusion_document_id;
      if (fusion_document_name !== null) patch.fusion_document_name = fusion_document_name;
      if (notes                !== null) patch.notes                = notes;
      if (Object.keys(patch).length) {
        await tdb("cad_models").update(patch).eq("id", existing.id);
      }
      if (component_id) {
        await writeBomHistory(tdb, session, component_id, "updated",
          `CAD document linked: ${fusion_document_name || fusion_document_id || "(no name)"}`);
      }
      return json({ ok: true, id: existing.id, updated: true });
    }
    const { data, error } = await tdb("cad_models").insert({
      component_id, fusion_project_id, fusion_document_id, fusion_document_name,
      notes, created_by: session.uid || null,
    }).select("id").maybeSingle();
    if (error) {
      if (/duplicate key|unique/i.test(error.message)) {
        return json({ error: "A CAD model is already registered for this component" }, 409);
      }
      return json({ error: error.message }, 400);
    }
    if (component_id) {
      await writeBomHistory(tdb, session, component_id, "updated",
        `CAD document linked: ${fusion_document_name || fusion_document_id || "(no name)"}`);
    }
    return json({ ok: true, id: data?.id, updated: false });
  }

  if (action === "registerCadRevision") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const cad_model_id  = String(body.cad_model_id ?? "");
    const storage_path  = String(body.storage_path ?? "");
    const file_name     = String(body.file_name ?? "");
    const format        = String(body.format ?? "").toLowerCase().slice(0, 10);
    if (!cad_model_id || !storage_path || !file_name) {
      return json({ error: "cad_model_id, storage_path and file_name required" }, 400);
    }
    const FORMATS = ["f3z", "step", "glb", "dxf"];
    if (!FORMATS.includes(format)) {
      return json({ error: `format must be one of: ${FORMATS.join(", ")}` }, 400);
    }
    const { data: modelRows } = await tdb("cad_models").select("id, component_id").eq("id", cad_model_id);
    const model = (modelRows || [])[0];
    if (!model) return json({ error: "CAD model not found" }, 404);

    // Letter policy (docs/STATUS_MODEL.md §5.3): the engineer chooses the letter;
    // the default is the RevX label in the Fusion document name when it sorts
    // after everything registered, else the next letter as before.
    const revisions = await loadCadRevisions(tdb, cad_model_id);
    const current = deriveObject(revisions).current;
    const existingLetters = revisions.map((r) => r.revision);
    const fusionLabel = String(body.fusion_revision_label ?? "").trim().slice(0, 20) || null;
    const fusionVersion = body.fusion_version ? Number(body.fusion_version) : null;
    const sha256 = body.sha256 ? String(body.sha256).trim().toLowerCase().slice(0, 64) : null;
    // The portal assigns the letter: one step per send, whatever Fusion's save
    // counter did in between (v11 → Rev A, v14 → Rev B; v12 and v13 never left
    // the engineer's machine). The RevX label in the document name is the
    // product generation, stored as metadata, never used for the letter (§5.3).
    let revision = String(body.revision ?? "").trim().toUpperCase().slice(0, 10);
    if (revision) {
      if (current && compareRevision(revision, current.revision) < 0) {
        return json({ error: `Rev ${revision} is below the current ${current.revision}` }, 400);
      }
    } else if (current && current.status !== "released" && current.status !== "superseded") {
      // A send while the current revision is still in work lands on that same
      // letter and replaces its files (§5.2): v15 overwrites v14 on Rev B.
      revision = current.revision;
    } else {
      revision = nextRevisionLetter(existingLetters);
    }

    // Find or create the revision row — a new letter is a DRAFT revision and
    // becomes current; the model then reports "F released · G draft" (§5.2).
    let rev = revisions.find((r) => r.revision === revision) || null;
    let created = false;
    if (!rev) {
      const { data: ins, error: revErr } = await tdb("cad_model_revisions").insert({
        cad_model_id, revision, status: "draft",
        fusion_revision_label: fusionLabel, fusion_version: fusionVersion,
        notes: body.notes ? String(body.notes).slice(0, 1000) : null,
        created_by: session.uid || null,
      }).select("*").maybeSingle();
      if (revErr) return json({ error: revErr.message }, 400);
      rev = { ...ins, files: [] };
      revisions.push(rev);
      revisions.sort((a, b) => compareRevision(a.revision, b.revision));
      created = true;
    } else if (rev.status === "released" || rev.status === "superseded") {
      // Exporting again onto a released letter would rewrite what a supplier
      // may already be building from. The fix gets the next letter.
      return json({ error: `Rev ${revision} is ${rev.status}; register the next letter` }, 409);
    }

    // Same format on a draft revision replaces the file: exporting again after
    // a fix is the normal Fusion workflow (§5.2).
    const priorFile = rev.files.find((f: any) => f.format === format) || null;
    const fileRow: Record<string, unknown> = {
      storage_path, file_name: file_name.slice(0, 400),
      fusion_version: fusionVersion, sha256,
    };
    let fileId: string | null = null;
    if (priorFile) {
      const { error } = await tdb("cad_model_files").update({ ...fileRow, created_by: session.uid || null }).eq("id", priorFile.id);
      if (error) return json({ error: error.message }, 400);
      fileId = priorFile.id;
      Object.assign(priorFile, fileRow);
    } else {
      const { data: inserted, error } = await tdb("cad_model_files").insert({
        ...fileRow, cad_model_id, cad_model_revision_id: rev.id, format,
        created_by: session.uid || null,
      }).select("id").maybeSingle();
      if (error) {
        if (/duplicate key|unique/i.test(error.message)) {
          return json({ error: `Format ${format} at revision ${revision} already registered` }, 409);
        }
        return json({ error: error.message }, 400);
      }
      fileId = inserted?.id ?? null;
      rev.files.push({ id: fileId, format, ...fileRow });
    }

    // A STEP's raw features are read once per bytes (DRAWING_TEMPLATES §5.2),
    // so a catch needs no download later: queue a features item for the new
    // file, or for new bytes on a replaced one. Never fatal to the send; a
    // catch queues a missing one again.
    if (format === "step" && sha256 && fileId && model.component_id) {
      try {
        await queueFeatureItems(tdb, session, [{
          component_id: model.component_id, cad_model_revision_id: rev.id, cad_file_id: fileId, cad_sha256: sha256,
        }]);
      } catch { /* requestDrawingTemplateCatch queues it again */ }
    }

    // The model's current_revision_id follows the revisions.
    await syncCadModel(tdb, cad_model_id, revisions);

    if (model.component_id) {
      await writeBomHistory(tdb, session, model.component_id, "updated",
        `CAD revision ${revision} ${priorFile ? "re-registered" : "registered"} (${format})`
        + (fusionLabel ? ` from ${fusionLabel}` : ""));
    }

    // release: true releases THIS revision at the end, under the same rule as
    // releaseCadRevision — the Fusion flow has no checker, so draft → released
    // is allowed for CAD (§5.1).
    let superseded = 0;
    let superseded_revision: string | null = null;
    if (body.release === true) {
      const r = await releaseRevisionRow(tdb, session, "cad_model_revisions", "cad", revisions, rev);
      if ("error" in r) return json({ error: r.error }, r.status);
      superseded = r.superseded;
      superseded_revision = r.superseded_revision;
      await syncCadModel(tdb, cad_model_id, revisions);
      if (model.component_id && !r.already) {
        await writeBomHistory(tdb, session, model.component_id, "updated", `CAD revision ${revision} released`);
      }
    }

    return json({
      ok: true, id: fileId, revision, revision_id: rev.id, status: rev.status,
      replaced: Boolean(priorFile), created, format, superseded, superseded_revision,
    });
  }

  if (action === "getComponentCad") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const component_id = String(body.component_id ?? "");
    if (!component_id) return json({ error: "component_id required" }, 400);

    // The part's drawings and their revisions, for the §5.4 coherence summary
    // even when the part has no CAD model (cad_missing).
    const { data: dlinks } = await tdb("drawing_components").select("drawing_id, role").eq("component_id", component_id);
    const drawingIds = [...new Set(((dlinks || []) as any[]).map((l) => l.drawing_id))];
    let summaryDrawings: any[] = [];
    if (drawingIds.length) {
      const { data: drws } = await tdb("drawings").select("id, drawing_number").in("id", drawingIds);
      const revsByDrawing = await loadDrawingRevisions(tdb, drawingIds);
      const roleOf: Record<string, string> = {};
      for (const l of (dlinks || []) as any[]) {
        // A drawing linked in several roles counts as depicting when any link does.
        if (!roleOf[l.drawing_id] || l.role === "depicts") roleOf[l.drawing_id] = l.role;
      }
      summaryDrawings = ((drws || []) as any[]).map((d) => ({
        id: d.id, drawing_number: d.drawing_number, role: roleOf[d.id] || "depicts",
        revisions: (revsByDrawing[d.id] || []).map((r: any) => ({
          id: r.id, revision: r.revision, status: r.status, source_sha256: r.source_sha256 || null,
          source_cad_file_id: r.source_cad_file_id || null,
        })),
      }));
    }

    const { data: modelRows } = await tdb("cad_models").select(CAD_MODEL_FIELDS).eq("component_id", component_id);
    const model = (modelRows || [])[0] || null;
    if (!model) {
      return json({ cad_model: null, revisions: [], files: [],
        summary: statusSummary({ drawings: summaryDrawings, cad: null }) });
    }

    const revisions = await loadCadRevisions(tdb, model.id);
    const derived = deriveObject(revisions);

    // One signed URL per file, generated once and shared by both shapes below.
    const sign = async (f: any) => {
      const { data: signed } = await db.storage.from(DOC_BUCKET).createSignedUrl(f.storage_path, 60 * 60);
      return signed?.signedUrl || null;
    };
    const revOut = await Promise.all(revisions.map(async (r) => ({
      id: r.id, revision: r.revision, status: r.status,
      fusion_revision_label: r.fusion_revision_label ?? null, fusion_version: r.fusion_version ?? null,
      released_at: r.released_at ?? null, released_by: r.released_by ?? null,
      created_at: r.created_at, notes: r.notes ?? null,
      files: await Promise.all(r.files.map(async (f: any) => ({
        id: f.id, format: f.format, file_name: f.file_name, fusion_version: f.fusion_version ?? null,
        sha256: f.sha256 ?? null, storage_path: f.storage_path, created_at: f.created_at,
        download_url: await sign(f),
      }))),
    })));
    // Flat list kept for compatibility; each file carries its revision's facts.
    const files = revOut.flatMap((r) => r.files.map((f) => ({
      ...f, revision: r.revision, status: r.status, released_at: r.released_at,
    })));

    const cad_model = {
      ...model,
      status: derived.status,
      current_revision: derived.current?.revision ?? null,
      released_revision: derived.released?.revision ?? null,
    };
    const summary = statusSummary({
      drawings: summaryDrawings,
      cad: { revisions: revisions.map((r) => ({
        id: r.id, revision: r.revision, status: r.status,
        files: r.files.map((f: any) => ({ id: f.id, format: f.format, sha256: f.sha256 ?? null })),
      })) },
    });
    return json({ cad_model, revisions: revOut, files, summary });
  }

  // Step D (docs/DRAWINGS_TAB_UX.md §11): the facts the release modal lays out,
  // computed with the rule the release itself uses (releaseCheck) and the same
  // loaders getComponentCad / cadTestSnapshot read with. Nothing is written:
  // "after" is releasedView over the loaded rows, fed to statusSummary and the
  // supplier view.
  // ================= Deleting CAD and drawings (admin) ======================
  // docs/STATUS_MODEL.md §5.5 (2026-11-26). Nothing could be deleted before;
  // every removal was done by hand in SQL. The rules: an admin only; a draft
  // goes freely; a released or superseded revision, or one a supplier has
  // fetched, goes only after the admin types its letter; nothing goes
  // silently — one platform_audit row with every file name and sha, one
  // history line per part, the storage objects removed in the same call.
  // previewDelete computes the facts with the rules deleteObject applies, so
  // the dialog shows what will happen (the previewRelease pattern).
  const DELETE_KINDS = ["drawing", "drawing_revision", "cad_model", "cad_revision"];
  const describeDeletion = async (kind: string, id: string): Promise<any | null> => {
    const sha8 = (v: unknown) => (v ? String(v).slice(0, 8) : null);
    const out: any = {
      kind, id, object: {}, revisions: [], parts: [], files: 0, storage_paths: [] as string[],
      supplier_fetches: { count: 0, last_at: null as string | null, suppliers: [] as string[] },
      made_from: [] as any[], render_jobs: 0, current_goes: false, after: { released_revision: null as string | null },
      warnings: [] as string[], confirm_with: null as string | null, blocked: null as string | null,
    };
    let partIds: string[] = [];
    let eventFilter: { column: string; ids: string[] } = { column: "drawing_revision_id", ids: [] };
    if (kind === "drawing" || kind === "drawing_revision") {
      let drawingId = id;
      if (kind === "drawing_revision") {
        const { data: rv } = await tdb("drawing_revisions").select("id, drawing_id").eq("id", id).maybeSingle();
        if (!rv) return null;
        drawingId = rv.drawing_id;
      }
      const { data: d } = await tdb("drawings").select("id, drawing_number, title, current_revision_id, owner_component_id, drawing_type").eq("id", drawingId).maybeSingle();
      if (!d) return null;
      const all = ((await loadDrawingRevisions(tdb, [d.id]))[d.id] || []).slice();
      const going = kind === "drawing" ? all : all.filter((r: any) => r.id === id);
      if (kind === "drawing_revision" && !going.length) return null;
      const staying = all.filter((r: any) => !going.some((g: any) => g.id === r.id));
      out.object = {
        drawing_id: d.id, drawing_number: d.drawing_number, title: d.title,
        label: kind === "drawing" ? `${d.drawing_number} ${d.title || ""}`.trim() : `${d.drawing_number} Issue ${going[0].revision}`,
      };
      out.revisions = going.map((r: any) => ({
        id: r.id, revision: r.revision, status: r.status, released_at: r.released_at ?? null,
        // A drawing PDF carries no sha of its own (source_sha256 is the CAD it was made from).
        files: r.storage_path ? [{ format: "pdf", file_name: r.file_name, sha8: null, made_from_sha8: sha8(r.source_sha256), storage_path: r.storage_path }] : [],
      }));
      out.current_goes = kind === "drawing" || going.some((r: any) => r.id === d.current_revision_id);
      out.after.released_revision = deriveObject(staying).released?.revision ?? null;
      const { data: links } = await tdb("drawing_components").select("component_id").eq("drawing_id", d.id);
      partIds = [...new Set([d.owner_component_id, ...((links || []) as any[]).map((l) => l.component_id)].filter(Boolean))] as string[];
      eventFilter = { column: "drawing_revision_id", ids: going.map((r: any) => r.id) };
      if (kind === "drawing") {
        const { data: tpl } = await tdb("surgery_templates").select("id, code").eq("drawing_id", d.id);
        if ((tpl || []).length) out.blocked = `Surgery template ${(tpl as any[]).map((t) => t.code).join(", ")} points at this drawing. Delete the template first.`;
        const { data: jobs } = await tdb("drawing_render_jobs").select("id").eq("drawing_id", d.id);
        out.render_jobs = (jobs || []).length;
      }
    } else if (kind === "cad_model" || kind === "cad_revision") {
      let modelId = id;
      if (kind === "cad_revision") {
        const { data: rv } = await tdb("cad_model_revisions").select("id, cad_model_id").eq("id", id).maybeSingle();
        if (!rv) return null;
        modelId = rv.cad_model_id;
      }
      const { data: m } = await tdb("cad_models").select("id, component_id, fusion_document_name, current_revision_id").eq("id", modelId).maybeSingle();
      if (!m) return null;
      const all = await loadCadRevisions(tdb, m.id);
      const going = kind === "cad_model" ? all : all.filter((r: any) => r.id === id);
      if (kind === "cad_revision" && !going.length) return null;
      const staying = all.filter((r: any) => !going.some((g: any) => g.id === r.id));
      // A part type's reference revision cannot go (DRAWING_TEMPLATES §4.7).
      if (going.length) {
        const { data: refTypes } = await tdb("part_types").select("name").in("reference_cad_model_revision_id", going.map((r: any) => r.id)).limit(1);
        if ((refTypes || []).length) out.blocked = `Reference of part type ${(refTypes as any[])[0].name}`;
      }
      out.object = {
        cad_model_id: m.id, fusion_document_name: m.fusion_document_name || "",
        label: kind === "cad_model" ? (m.fusion_document_name || "CAD model") : `${m.fusion_document_name || "CAD"} Rev ${going[0].revision}`,
      };
      out.revisions = going.map((r: any) => ({
        id: r.id, revision: r.revision, status: r.status, released_at: r.released_at ?? null,
        files: (r.files || []).map((f: any) => ({ id: f.id, format: f.format, file_name: f.file_name, sha8: sha8(f.sha256), sha256: f.sha256 || null, storage_path: f.storage_path })),
      }));
      out.current_goes = kind === "cad_model" || going.some((r: any) => r.id === m.current_revision_id);
      out.after.released_revision = deriveObject(staying).released?.revision ?? null;
      partIds = m.component_id ? [m.component_id] : [];
      const fileIds = going.flatMap((r: any) => (r.files || []).map((f: any) => f.id));
      eventFilter = { column: "cad_file_id", ids: fileIds };
      // Drawings made from these files lose their "made from" pointer (SET NULL).
      if (fileIds.length) {
        const { data: made } = await tdb("drawing_revisions").select("id, drawing_id, revision, status").in("source_cad_file_id", fileIds);
        const madeRows = (made || []) as any[];
        if (madeRows.length) {
          const { data: dws } = await tdb("drawings").select("id, drawing_number").in("id", [...new Set(madeRows.map((x) => x.drawing_id))]);
          const num = new Map(((dws || []) as any[]).map((x) => [x.id, x.drawing_number]));
          out.made_from = madeRows.map((x) => ({ drawing_number: num.get(x.drawing_id) || "", revision: x.revision, status: x.status }));
        }
        const { data: jobs } = await tdb("drawing_render_jobs").select("id").in("cad_file_id", fileIds).is("template_item_id", null);
        out.render_jobs = (jobs || []).length;
      }
    } else {
      return null;
    }
    out.storage_paths = out.revisions.flatMap((r: any) => r.files.map((f: any) => f.storage_path)).filter(Boolean);
    out.files = out.storage_paths.length;
    if (partIds.length) {
      const { data: comps } = await tdb("bom_components").select("id, organization_id, part_number, oem_number, name, description, type, lifecycle_status").in("id", partIds);
      out.parts = (comps || []) as any[];
    }
    if (eventFilter.ids.length) {
      const { data: ev } = await tdb("supplier_file_events").select("supplier_id, at").in(eventFilter.column, eventFilter.ids);
      const rows = (ev || []) as any[];
      if (rows.length) {
        const supIds = [...new Set(rows.map((e) => e.supplier_id).filter(Boolean))];
        const { data: sups } = supIds.length ? await tdb("suppliers").select("id, name").in("id", supIds) : { data: [] };
        out.supplier_fetches = {
          count: rows.length,
          last_at: rows.map((e) => e.at).sort().pop() ?? null,
          suppliers: ((sups || []) as any[]).map((x) => x.name),
        };
      }
    }
    // The rules. A draft goes freely; anything released or superseded, or
    // fetched by a supplier, needs the letter typed back.
    const governed = out.revisions.some((r: any) => r.status === "released" || r.status === "superseded");
    if (governed || out.supplier_fetches.count) {
      out.confirm_with = kind === "drawing" ? String(out.object.drawing_number || "") : kind === "cad_model" ? "DELETE" : String(out.revisions[0]?.revision || "");
    }
    if (out.supplier_fetches.count) out.warnings.push(`${out.supplier_fetches.suppliers.join(", ") || "A supplier"} downloaded this ${out.supplier_fetches.count} time${out.supplier_fetches.count === 1 ? "" : "s"}.`);
    if (governed && out.revisions.some((r: any) => r.status === "released")) out.warnings.push("A released revision is what the supplier builds from.");
    if (out.current_goes && (kind === "drawing_revision" || kind === "cad_revision")) {
      out.warnings.push(out.after.released_revision
        ? `${kind === "cad_revision" ? "Rev" : "Issue"} ${out.after.released_revision} stays released and the supplier keeps it.`
        : "No released revision remains: the supplier will see nothing for this part until the next release.");
    }
    if (out.made_from.length) out.warnings.push(`${out.made_from.map((x: any) => `${x.drawing_number} Issue ${x.revision}`).join(", ")} ${out.made_from.length === 1 ? "was" : "were"} made from this CAD; their "Made from" goes blank.`);
    if (out.render_jobs) out.warnings.push(kind === "drawing"
      ? `${out.render_jobs} render job${out.render_jobs === 1 ? "" : "s"} keep${out.render_jobs === 1 ? "s" : ""} its record and loses the drawing.`
      : `${out.render_jobs} render job${out.render_jobs === 1 ? "" : "s"} referencing these files will be removed.`);
    return out;
  };

  if (action === "previewDelete") {
    if (!isAdmin) return json({ error: "Admin only" }, 403);
    const kind = String(body.kind ?? ""), id = String(body.id ?? "");
    if (!DELETE_KINDS.includes(kind) || !id) return json({ error: "kind (drawing | drawing_revision | cad_model | cad_revision) and id required" }, 400);
    const facts = await describeDeletion(kind, id);
    if (!facts) return json({ error: "Not found" }, 404);
    const { storage_paths: _sp, ...shown } = facts;
    shown.revisions = shown.revisions.map((r: any) => ({ ...r, files: r.files.map(({ storage_path: _p, ...f }: any) => f) }));
    return json(shown);
  }

  if (action === "deleteObject") {
    if (!isAdmin) return json({ error: "Admin only" }, 403);
    const kind = String(body.kind ?? ""), id = String(body.id ?? "");
    if (!DELETE_KINDS.includes(kind) || !id) return json({ error: "kind (drawing | drawing_revision | cad_model | cad_revision) and id required" }, 400);
    const facts = await describeDeletion(kind, id);
    if (!facts) return json({ error: "Not found" }, 404);
    if (facts.blocked) return json({ error: facts.blocked }, 409);
    if (facts.confirm_with && String(body.confirm ?? "").trim() !== facts.confirm_with) {
      return json({ error: `Type ${facts.confirm_with} to confirm.` }, 400);
    }
    // 1. The storage objects first: a row without its file is worse than a
    //    file without its row (the audit below names every path either way).
    let files_removed = 0;
    // A part type's earlier reference renders made from these files go with
    // them (the FK cascade drops item and job rows; their sheets would stay).
    if (kind === "cad_model" || kind === "cad_revision") {
      const fileIds = facts.revisions.flatMap((r: any) => r.files.map((f: any) => f.id)).filter(Boolean);
      if (fileIds.length) {
        const { data: sandboxJobs } = await tdb("drawing_render_jobs").select("id, drawing_id, mode, template_item_id, result")
          .in("cad_file_id", fileIds).not("template_item_id", "is", null);
        for (const j of (sandboxJobs || []) as any[]) {
          try { files_removed += await removeRenderArtifacts(j); } catch { /* best effort: the rows still go */ }
        }
      }
    }
    if (facts.storage_paths.length) {
      const { error: rmErr } = await db.storage.from(DOC_BUCKET).remove(facts.storage_paths);
      if (rmErr) return json({ error: `Could not remove the files: ${rmErr.message}` }, 500);
      files_removed += facts.storage_paths.length;
    }
    // 2. The rows. A revision that is current hands the pointer to the one
    //    that remains (the same rule syncCadModel applies), then goes.
    if (kind === "drawing") {
      const { error } = await tdb("drawings").delete().eq("id", facts.object.drawing_id);
      if (error) return json({ error: error.message }, 500);
    } else if (kind === "drawing_revision") {
      if (facts.current_goes) {
        const all = ((await loadDrawingRevisions(tdb, [facts.object.drawing_id]))[facts.object.drawing_id] || []).filter((r: any) => r.id !== id);
        const next = deriveObject(all).current;
        const { error: e1 } = await tdb("drawings").update({ current_revision_id: next?.id ?? null }).eq("id", facts.object.drawing_id);
        if (e1) return json({ error: e1.message }, 500);
      }
      const { error } = await tdb("drawing_revisions").delete().eq("id", id);
      if (error) return json({ error: error.message }, 500);
    } else if (kind === "cad_model") {
      const { error } = await tdb("cad_models").delete().eq("id", facts.object.cad_model_id);
      if (error) return json({ error: error.message }, 500);
    } else {
      const { error } = await tdb("cad_model_revisions").delete().eq("id", id);
      if (error) return json({ error: error.message }, 500);
      await syncCadModel(tdb, facts.object.cad_model_id);
    }
    // 3. The trace: who, when, what — every letter, file name and sha.
    const summary = facts.revisions.map((r: any) => `${kind.startsWith("cad") ? "Rev" : "Issue"} ${r.revision} (${r.status}${r.files.length ? `, ${r.files.map((f: any) => `${f.format.toUpperCase()}${f.sha8 ? " " + f.sha8 : ""}`).join(" ")}` : ""})`).join(", ");
    const fetched = facts.supplier_fetches.count ? ` — ${facts.supplier_fetches.suppliers.join(", ") || "a supplier"} had downloaded it ${facts.supplier_fetches.count} time${facts.supplier_fetches.count === 1 ? "" : "s"}` : "";
    try {
      await db.from("platform_audit").insert({
        actor_user_id: session.uid ?? null, actor_email: session.email ?? null,
        action: kind.startsWith("cad") ? "cad_deleted" : "drawing_deleted", target_organization_id: organizationId,
        detail: { kind, id, label: facts.object.label, revisions: facts.revisions, supplier_fetches: facts.supplier_fetches, made_from: facts.made_from, render_jobs: facts.render_jobs, files_removed, confirm: facts.confirm_with },
      });
    } catch { /* the history line below is the second trace */ }
    const history_errors: string[] = [];
    for (const c of facts.parts) {
      const { error: hErr } = await tdb("bom_component_history").insert({
        organization_id: c.organization_id, component_id: c.id, changed_at: new Date().toISOString(), changed_by: session.uid || null,
        change_type: kind.startsWith("cad") ? "cad_deleted" : "drawing_deleted",   // CHECK widened by 0067
        part_number: c.part_number, oem_number: c.oem_number, name: c.name, description: c.description, type: c.type, lifecycle_status: c.lifecycle_status,
        notes: `Deleted ${facts.object.label}: ${summary}${fetched}`,
      });
      if (hErr) history_errors.push(`${c.part_number}: ${hErr.message}`);
    }
    return json({ ok: true, kind, label: facts.object.label, revisions: facts.revisions.length, files_removed, after: facts.after, history_errors });
  }

  if (action === "previewRelease") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const kind = body.kind === "cad" || body.kind === "drawing" ? body.kind as "cad" | "drawing" : "";
    const revision_id = String(body.revision_id ?? "");
    if (!kind || !revision_id) return json({ error: "kind (cad | drawing) and revision_id required" }, 400);
    const word = kind === "cad" ? "Rev" : "Issue";
    const sha8 = (s: unknown) => (s ? String(s).slice(0, 8) : null);

    // The part's drawings with their issues: the getComponentCad shape plus
    // title and visibility (the supplier view reads is_supplier_visible).
    const loadPartDrawings = async (componentId: string): Promise<any[]> => {
      const { data: dlinks } = await tdb("drawing_components").select("drawing_id, role").eq("component_id", componentId);
      const drawingIds = [...new Set(((dlinks || []) as any[]).map((l) => l.drawing_id))];
      if (!drawingIds.length) return [];
      const { data: drws } = await tdb("drawings").select("id, drawing_number, title, is_supplier_visible").in("id", drawingIds);
      const revsByDrawing = await loadDrawingRevisions(tdb, drawingIds);
      const roleOf: Record<string, string> = {};
      for (const l of (dlinks || []) as any[]) {
        // A drawing linked in several roles counts as depicting when any link does.
        if (!roleOf[l.drawing_id] || l.role === "depicts") roleOf[l.drawing_id] = l.role;
      }
      return ((drws || []) as any[]).map((d) => ({
        id: d.id, drawing_number: d.drawing_number, title: d.title ?? null, role: roleOf[d.id] || "depicts",
        is_supplier_visible: d.is_supplier_visible !== false,
        revisions: (revsByDrawing[d.id] || []).map((r: any) => ({
          id: r.id, revision: r.revision, status: r.status, source_sha256: r.source_sha256 || null,
          source_cad_file_id: r.source_cad_file_id || null,
        })),
      })).sort((a, b) => (a.role === "depicts" ? 0 : 1) - (b.role === "depicts" ? 0 : 1)
        || String(a.drawing_number).localeCompare(String(b.drawing_number), undefined, { numeric: true, sensitivity: "base" }));
    };
    // What statusSummary wants of the CAD side.
    const summaryCad = (cadRevs: any[]) => ({ revisions: cadRevs.map((r) => ({
      id: r.id, revision: r.revision, status: r.status,
      files: (r.files || []).map((f: any) => ({ id: f.id, format: f.format, sha256: f.sha256 ?? null })),
    })) });
    // "Made from": the CAD file an issue records (by id, else by the STEP's
    // sha256, oldest file first) → its CAD Rev letter. The files are already
    // on the loaded CAD revisions, so no further query.
    const madeFromOf = (cadRevs: any[], issue: any) => {
      if (!issue) return null;
      let hit: { rev: any; file: any } | null = null;
      if (issue.source_cad_file_id) {
        for (const r of cadRevs) for (const f of r.files || []) if (f.id === issue.source_cad_file_id) hit = { rev: r, file: f };
      }
      if (!hit && issue.source_sha256) {
        const all = cadRevs.flatMap((r) => (r.files || []).map((f: any) => ({ rev: r, file: f })))
          .filter((x) => x.file.sha256 === issue.source_sha256)
          .sort((a, b) => String(a.file.created_at ?? "").localeCompare(String(b.file.created_at ?? "")));
        hit = all[0] || null;
      }
      return hit ? { cad_revision: hit.rev.revision, sha8: sha8(hit.file.sha256) } : null;
    };
    const revisionOut = (r: any, files: any[]) => ({
      id: r.id, revision: r.revision, status: r.status, created_at: r.created_at ?? null, files,
    });
    // The released revision this one would supersede (the one releaseRevisionRow names).
    const supersedesOf = (revisions: any[], rev: any) => {
      const p = deriveObject(revisions.filter((r) => r.status === "released" && r.id !== rev.id)).current;
      return p ? { id: p.id, revision: p.revision, released_at: p.released_at ?? null } : null;
    };
    const verdict = (revisions: any[], rev: any) => {
      const check = releaseCheck(kind, revisions, rev);
      if ("error" in check) return { can_release: false, refusal: check.error };
      // Releasing a released revision is a no-op on the server; the modal has nothing to offer.
      if (check.already) return { can_release: false, refusal: `${word} ${rev.revision} is already released` };
      return { can_release: true, refusal: null };
    };
    const loadPart = async (componentId: string | null) => {
      if (!componentId) return null;
      const { data } = await tdb("bom_components").select("id, part_number, name").eq("id", componentId).maybeSingle();
      return data || null;
    };

    if (kind === "cad") {
      const { data: rr } = await tdb("cad_model_revisions").select("id, cad_model_id").eq("id", revision_id);
      if (!(rr || []).length) return json({ error: "CAD revision not found" }, 404);
      const cad_model_id = (rr as any[])[0].cad_model_id;
      const { data: modelRows } = await tdb("cad_models").select("id, component_id").eq("id", cad_model_id);
      const model = (modelRows || [])[0];
      if (!model) return json({ error: "CAD model not found" }, 404);
      const [revisions, component, drawings] = await Promise.all([
        loadCadRevisions(tdb, cad_model_id),
        loadPart(model.component_id ?? null),
        model.component_id ? loadPartDrawings(model.component_id) : Promise.resolve([] as any[]),
      ]);
      const rev = revisions.find((r) => r.id === revision_id);
      if (!rev) return json({ error: "CAD revision not found" }, 404);
      const after = releasedView(revisions, rev.id);
      return json({
        kind, word,
        object: { id: model.id, part_number: component?.part_number ?? null, component_name: component?.name ?? null },
        revision: revisionOut(rev, (rev.files || []).map((f: any) => ({
          format: f.format, file_name: f.file_name ?? null, sha8: sha8(f.sha256), fusion_version: f.fusion_version ?? null,
        }))),
        ...verdict(revisions, rev),
        supersedes: supersedesOf(revisions, rev),
        related: { drawings: drawings.map((d) => {
          const dd = deriveObject(d.revisions);
          return {
            id: d.id, drawing_number: d.drawing_number, title: d.title, role: d.role,
            current_revision: dd.current?.revision ?? null, current_status: dd.status,
            released_revision: dd.released?.revision ?? null,
            made_from: madeFromOf(revisions, dd.released),
          };
        }) },
        warnings_now: statusSummary({ drawings, cad: summaryCad(revisions) }).warnings,
        warnings_after: statusSummary({ drawings, cad: summaryCad(after) }).warnings,
        supplier_now: snapshotSupplierView({ cadRevisions: revisions, drawings }),
        supplier_after: snapshotSupplierView({ cadRevisions: after, drawings }),
      });
    }

    // kind === "drawing"
    const { data: rr } = await tdb("drawing_revisions").select("id, drawing_id").eq("id", revision_id);
    if (!(rr || []).length) return json({ error: "Revision not found" }, 404);
    const drawing_id = (rr as any[])[0].drawing_id;
    const { data: drawRows } = await tdb("drawings")
      .select("id, drawing_number, title, owner_component_id, is_supplier_visible").eq("id", drawing_id);
    const drawing = (drawRows || [])[0];
    if (!drawing) return json({ error: "Drawing not found" }, 404);
    const owner: string | null = drawing.owner_component_id || null;
    const [revisions, component, ownerDrawings, modelRows] = await Promise.all([
      loadDrawingRevisions(tdb, [drawing_id]).then((m) => m[drawing_id] || []),
      loadPart(owner),
      owner ? loadPartDrawings(owner) : Promise.resolve([] as any[]),
      owner ? tdb("cad_models").select("id, component_id").eq("component_id", owner).then((r: any) => r.data || []) : Promise.resolve([]),
    ]);
    const rev = revisions.find((r: any) => r.id === revision_id);
    if (!rev) return json({ error: "Revision not found" }, 404);
    const model = (modelRows as any[])[0] || null;
    const cadRevs: any[] = model ? await loadCadRevisions(tdb, model.id) : [];
    // The part's drawings, this one included even when its link row is missing.
    const thisAsSummary = {
      id: drawing.id, drawing_number: drawing.drawing_number, title: drawing.title ?? null, role: "depicts",
      is_supplier_visible: drawing.is_supplier_visible !== false,
      revisions: revisions.map((r: any) => ({
        id: r.id, revision: r.revision, status: r.status, source_sha256: r.source_sha256 || null,
        source_cad_file_id: r.source_cad_file_id || null,
      })),
    };
    const drawingsNow = ownerDrawings.some((d) => d.id === drawing.id) ? ownerDrawings : [thisAsSummary, ...ownerDrawings];
    const drawingsAfter = drawingsNow.map((d) => d.id === drawing.id ? { ...d, revisions: releasedView(d.revisions, rev.id) } : d);
    // A free drawing has no part to be coherent with: no warnings either way.
    const warningsOf = (drawings: any[]) =>
      owner ? statusSummary({ drawings, cad: model ? summaryCad(cadRevs) : null }).warnings : [];
    const cadDerived = model ? deriveObject(cadRevs) : null;
    const extMatch = /\.([A-Za-z0-9]+)$/.exec(String(rev.file_name || ""));
    // The spec facts (DYNAMIC_DRAWINGS §5.1): what template version and patch
    // this issue was rendered with, how its dimension list differs from the
    // issue it supersedes, whether the geometry moved. A legacy name-only
    // render warns `spec_not_recorded`; an open proposed/candidate row warns
    // `iteration_open`. Neither blocks the release.
    const specFacts: Record<string, unknown> = { spec: null, dimensions_vs_superseded: null, geometry_same: null, unmatched_overrides: [], unmatched_rules: [], warnings: [] as string[] };
    try {
      const specWarnings = specFacts.warnings as string[];
      const { data: pins } = await tdb("drawing_revisions")
        .select("id, spec_version_id, spec_patch_id, render_job_id, dimension_list_sha256, geometry_sha256").eq("id", rev.id).maybeSingle();
      const sup = supersedesOf(revisions, rev);
      const { data: supPins } = sup ? await tdb("drawing_revisions")
        .select("id, render_job_id, dimension_list_sha256, geometry_sha256").eq("id", sup.id).maybeSingle() : { data: null };
      if (pins?.spec_version_id) {
        const version = await loadSpecVersion(tdb, pins.spec_version_id);
        const { data: pr } = pins.spec_patch_id ? await tdb("drawing_spec_patches").select("id, seq, operations, origin").eq("id", pins.spec_patch_id).maybeSingle() : { data: null };
        specFacts.spec = version ? {
          template: `${version.name}@${version.version}`, name: version.name, version: version.version, kind: version.kind,
          patch_seq: pr?.seq ?? null, patch_ops: Array.isArray(pr?.operations) ? pr.operations.length : 0, patch_origin: pr?.origin ?? null,
          dimension_list_sha8: sha8(pins.dimension_list_sha256), geometry_sha8: sha8(pins.geometry_sha256),
        } : null;
      } else if (rev.storage_path) {
        specWarnings.push("spec_not_recorded");
      }
      if (pins?.render_job_id) {
        const { data: job } = await tdb("drawing_render_jobs").select("id, result").eq("id", pins.render_job_id).maybeSingle();
        const unmatched = job?.result?.unmatched_overrides;
        if (Array.isArray(unmatched)) specFacts.unmatched_overrides = unmatched;
        // Pair rules that met no two holes, when drawset reports them apart
        // from the overrides (the release modal reads both lists).
        const unmatchedRules = job?.result?.unmatched_rules;
        if (Array.isArray(unmatchedRules)) specFacts.unmatched_rules = unmatchedRules;
        if (supPins?.render_job_id) {
          const { data: supJob } = await tdb("drawing_render_jobs").select("id, result").eq("id", supPins.render_job_id).maybeSingle();
          const [a, b] = await Promise.all([loadJobDimensions(supJob?.result), loadJobDimensions(job?.result)]);
          if (a.length || b.length) specFacts.dimensions_vs_superseded = diffDimensionLists(a, b).counts ?? null;
        }
      }
      if (pins?.geometry_sha256 && supPins?.geometry_sha256) specFacts.geometry_same = pins.geometry_sha256 === supPins.geometry_sha256;
      const { data: openPatches } = await tdb("drawing_spec_patches").select("id").eq("drawing_id", drawing.id).in("status", ["proposed", "candidate"]).limit(1);
      if ((openPatches || []).length) specWarnings.push("iteration_open");
      // The template moved since this issue was rendered: an amber fact, not a
      // block (§9 decision 8) — the issue was verified against the version that
      // rendered it.
      // Phase 8 (S16): behind is judged by effect — the stored preview row of the target's change
      // (drawingTemplateState). "template changed since" only when the target changes the sheets;
      // not previewed, No part type and Type changed are facts beside it. Never a gate.
      const tpl = (await loadTemplateState(tdb, drawing.id))?.state ?? null;
      if (pins?.spec_version_id && specFacts.spec) {
        const sp = specFacts.spec as Record<string, unknown>;
        const { data: cat } = await tdb("drawing_render_specs").select("current_version_id").eq("name", String(sp.name)).maybeSingle();
        if (cat?.current_version_id && cat.current_version_id !== pins.spec_version_id) {
          const curV = await loadSpecVersion(tdb, cat.current_version_id);
          sp.current_version = curV?.version ?? null;
        }
        if (tpl?.target && tpl.effect === "changes") specWarnings.push("template_drift");
      }
      if (tpl?.target && tpl.effect === "not_previewed") specWarnings.push("template_not_previewed");
      if (tpl?.no_part_type) specWarnings.push("no_part_type");
      if (tpl?.type_changed) specWarnings.push("type_changed");
      specFacts.template_effect = tpl ? { state: tpl.state, effect: tpl.effect, target: tpl.target ? { label: tpl.target.label, version: tpl.target.version } : null } : null;
    } catch { /* the spec facts never block a release */ }
    // Step 3: how this release will be made ("job": a release job stamps Approved onto the issue's clean PDF;
    // "flip": today's row flip, for hand uploads and issues rendered before step 3) and what the paper prints.
    const stampOut: Record<string, unknown> = { stamp: "flip", printed: null, stamp_facts_changed: [] };
    let approverRefusal: string | null = null;
    try {
      const { data: pin } = await tdb("drawing_revisions").select("id, render_job_id").eq("id", rev.id).maybeSingle();
      const { data: renderJob } = pin?.render_job_id
        ? await tdb("drawing_render_jobs").select("id, status, result, component_id").eq("id", pin.render_job_id).maybeSingle()
        : { data: null };
      const prior = deriveObject(revisions.filter((r: any) => r.status === "released" && r.id !== rev.id)).current ?? null;
      const plan = releasePlan({ rev: { ...rev, render_job_id: pin?.render_job_id ?? null }, renderJob, prior });
      if (plan.plan === "job") {
        const frozen = renderJob.result.stamp;
        const { data: who } = session.uid ? await db.from("users").select("id, name, email").eq("id", session.uid).maybeSingle() : { data: null };
        const approved = approvedLine(who, new Date().toISOString());
        if ("error" in approved) approverRefusal = approved.error;
        stampOut.stamp = "job";
        stampOut.printed = {
          article: frozen.article ?? null, hand: frozen.hand ?? null, twin: frozen.twin ?? null,
          hand_line: handLine(frozen.hand, frozen.twin), why: frozen.why ?? null, why_more: Number(frozen.why_more) || 0,
          approved: "error" in approved ? null : approved,
        };
        // The facts as they stand now: the part's number, the drawing's hand and twin.
        const [{ data: comp }, { data: hd }] = await Promise.all([
          renderJob.component_id ? tdb("bom_components").select("id, part_number").eq("id", renderJob.component_id).maybeSingle() : Promise.resolve({ data: null }),
          tdb("drawings").select("id, hand, twin_drawing_id").eq("id", drawing.id).maybeSingle(),
        ]);
        const now = stampFactsNow(comp, hd, await loadTwin(tdb, hd));
        const changed = stampFactsChanged(frozen, now);
        stampOut.stamp_facts_changed = changed;
        if (changed.length) (specFacts.warnings as string[]).push("stamp_facts_changed");
      }
    } catch { /* the stamp facts never block a release */ }
    const verdictNow = verdict(revisions, rev);
    // Step 7: the overlap gate, outside the never-block reads above. A read that fails refuses.
    const layout = await releaseLayoutGate(tdb, rev.id, rev.revision ?? null);
    const finalVerdict = verdictNow.can_release === false ? verdictNow
      : layout.error ? { can_release: false, refusal: layout.error }
      : approverRefusal ? { can_release: false, refusal: approverRefusal }
      : verdictNow;
    return json({
      kind, word,
      object: {
        id: drawing.id, part_number: component?.part_number ?? null, component_name: component?.name ?? null,
        drawing_number: drawing.drawing_number, title: drawing.title ?? null,
      },
      ...specFacts,
      ...stampOut,
      revision: revisionOut(rev, rev.storage_path
        ? [{ format: extMatch ? extMatch[1].toLowerCase() : null, file_name: rev.file_name ?? null, sha8: null, fusion_version: null }]
        : []),
      ...finalVerdict,
      supersedes: supersedesOf(revisions, rev),
      related: { cad: cadDerived ? {
        current_revision: cadDerived.current?.revision ?? null, current_status: cadDerived.status,
        released_revision: cadDerived.released?.revision ?? null,
        this_issue_made_from: madeFromOf(cadRevs, rev),
      } : null },
      warnings_now: warningsOf(drawingsNow),
      warnings_after: warningsOf(drawingsAfter),
      supplier_now: snapshotSupplierView({ cadRevisions: cadRevs, drawings: drawingsNow }),
      supplier_after: snapshotSupplierView({ cadRevisions: cadRevs, drawings: drawingsAfter }),
    });
  }

  // Release and the other transitions — on the revision, never on the model.
  // The model-level alias releaseCadModel is gone with the 0063/0064 clean-up —
  // no client called it, and an unknown action already answers "unknown action".
  if (action === "releaseCadRevision" || action === "setCadRevisionStatus") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const status = action === "setCadRevisionStatus" ? String(body.status ?? "") : "released";
    if (!status) return json({ error: "cad_model_revision_id and status required" }, 400);

    const revision_id = String(body.cad_model_revision_id ?? "");
    if (!revision_id) return json({ error: "cad_model_revision_id required" }, 400);
    const { data: rr } = await tdb("cad_model_revisions").select("id, cad_model_id").eq("id", revision_id);
    if (!(rr || []).length) return json({ error: "CAD revision not found" }, 404);
    const cad_model_id = (rr as any[])[0].cad_model_id as string;
    const { data: modelRows } = await tdb("cad_models").select("id, component_id").eq("id", cad_model_id);
    const model = (modelRows || [])[0];
    if (!model) return json({ error: "CAD model not found" }, 404);

    const revisions = await loadCadRevisions(tdb, cad_model_id);
    const rev = revisions.find((r) => r.id === revision_id);
    if (!rev) return json({ error: "This CAD model has no revision to release" }, 400);

    let superseded = 0;
    let superseded_revision: string | null = null;
    let already = false;
    if (status === "released") {
      const r = await releaseRevisionRow(tdb, session, "cad_model_revisions", "cad", revisions, rev);
      if ("error" in r) return json({ error: r.error }, r.status);
      superseded = r.superseded;
      superseded_revision = r.superseded_revision;
      already = Boolean(r.already);
    } else {
      // Three states (§5.1): the same refusal as on the drawing side —
      // "Cannot go from draft to checked"; the write is reached by nothing today.
      if (!canTransition("cad", rev.status, status)) {
        return json({ error: `Cannot go from ${rev.status} to ${status}` }, 400);
      }
      const stamp = transitionStamp(status, session);
      const { error } = await tdb("cad_model_revisions").update(stamp).eq("id", rev.id);
      if (error) return json({ error: error.message }, 400);
      Object.assign(rev, stamp);
    }
    await syncCadModel(tdb, cad_model_id, revisions);

    if (model.component_id && status === "released" && !already) {
      await writeBomHistory(tdb, session, model.component_id, "updated", `CAD revision ${rev.revision} released`);
    }
    return json({ ok: true, status, revision: rev.revision, revision_id: rev.id, superseded, superseded_revision, ...(already ? { already } : {}) });
  }

  if (action === "listCadModels") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);

    const { data: models, error } = await tdb("cad_models")
      .select("id, component_id, fusion_document_id, fusion_document_name, fusion_project_id, notes, created_at")
      .order("created_at", { ascending: false });

    if (error) return json({ error: error.message }, 500);
    if (!models?.length) return json({ cad_models: [] });

    const compIds = (models as any[]).map((m) => m.component_id).filter(Boolean);
    const compMap: Record<string, { name: string; part_number: string; part_type_id: string | null }> = {};
    // Phase 8 (S15): each part's type, so "Drawing from Rev X" names it as the drawing's own page does.
    const typeMap: Record<string, { id: string; name: string }> = {};
    if (compIds.length) {
      const { data: comps } = await tdb("bom_components")
        .select("id, name, part_number, part_type_id")
        .in("id", compIds);
      for (const c of (comps || []) as any[]) compMap[c.id] = { name: c.name, part_number: c.part_number, part_type_id: c.part_type_id ?? null };
      const typeIds = [...new Set(Object.values(compMap).map((c) => c.part_type_id).filter(Boolean))] as string[];
      if (typeIds.length) {
        const { data: pts } = await tdb("part_types").select("id, name").in("id", typeIds);
        for (const t of (pts || []) as any[]) typeMap[t.id] = { id: t.id, name: t.name };
      }
    }

    // Revisions and files for every model in two queries, not N round-trips.
    const modelIds = (models as any[]).map((m) => m.id);
    const [{ data: allRevs }, { data: allFiles }] = await Promise.all([
      tdb("cad_model_revisions").select("id, cad_model_id, revision, status, fusion_version, released_at, created_at").in("cad_model_id", modelIds),
      tdb("cad_model_files").select("id, cad_model_id, cad_model_revision_id, format, storage_path, file_name, fusion_version, sha256, created_at")
        .in("cad_model_id", modelIds).order("format"),
    ]);
    const filesByRev: Record<string, any[]> = {};
    for (const f of (allFiles || []) as any[]) (filesByRev[f.cad_model_revision_id] ||= []).push(f);
    const revsByModel: Record<string, any[]> = {};
    for (const r of (allRevs || []) as any[]) {
      (revsByModel[r.cad_model_id] ||= []).push({ ...r, files: filesByRev[r.id] || [] });
    }

    // The parts' drawings and the §5.4 warnings (docs/DRAWINGS_TAB_UX.md §10):
    // three queries for the whole register — drawing_components for every
    // component, drawings for those ids, drawing_revisions for those ids —
    // never one per model. Same input shape as getComponentCad builds.
    const linksByComp: Record<string, any[]> = {};
    const drawingById: Record<string, any> = {};
    let drawingRevs: Record<string, any[]> = {};
    if (compIds.length) {
      const { data: dlinks } = await tdb("drawing_components")
        .select("drawing_id, component_id, role").in("component_id", compIds);
      for (const l of (dlinks || []) as any[]) (linksByComp[l.component_id] ||= []).push(l);
      const drawingIds = [...new Set(((dlinks || []) as any[]).map((l) => l.drawing_id))];
      if (drawingIds.length) {
        const { data: drws } = await tdb("drawings")
          .select("id, drawing_number, title, is_supplier_visible, render_spec").in("id", drawingIds);
        for (const d of (drws || []) as any[]) drawingById[d.id] = d;
        drawingRevs = await loadDrawingRevisions(tdb, drawingIds);
      }
    }
    const summaryDrawingsOf = (componentId: string): any[] => {
      const roleOf: Record<string, string> = {};
      for (const l of linksByComp[componentId] || []) {
        // A drawing linked in several roles counts as depicting when any link does.
        if (!roleOf[l.drawing_id] || l.role === "depicts") roleOf[l.drawing_id] = l.role;
      }
      return Object.keys(roleOf).map((id) => drawingById[id]).filter(Boolean).map((d: any) => ({
        id: d.id, drawing_number: d.drawing_number, title: d.title, role: roleOf[d.id] || "depicts",
        is_supplier_visible: d.is_supplier_visible,
        revisions: (drawingRevs[d.id] || []).map((r: any) => ({
          id: r.id, revision: r.revision, status: r.status, source_sha256: r.source_sha256 || null,
          source_cad_file_id: r.source_cad_file_id || null,
        })),
      }));
    };
    const byDepictingThenNumber = (a: any, b: any) =>
      (a.role === "depicts" ? 0 : 1) - (b.role === "depicts" ? 0 : 1)
      || String(a.drawing_number).localeCompare(String(b.drawing_number), undefined, { numeric: true, sensitivity: "base" });
    const newest = (rows: any[]): string | null => rows.reduce<string | null>((max, r) => {
      const t = r?.created_at ? String(r.created_at) : null;
      return t && (!max || t > max) ? t : max;
    }, null);

    const enriched = await Promise.all((models as any[]).map(async (m) => {
      const revisions = (revsByModel[m.id] || []).sort((a, b) => compareRevision(a.revision, b.revision));
      const derived = deriveObject(revisions);
      const current = derived.current;
      const formats = current ? [...new Set(current.files.map((f: any) => f.format as string))] : [];

      const summaryDrawings = m.component_id ? summaryDrawingsOf(m.component_id) : [];
      const summary = statusSummary({
        drawings: summaryDrawings,
        cad: { revisions: revisions.map((r) => ({
          id: r.id, revision: r.revision, status: r.status,
          files: r.files.map((f: any) => ({ id: f.id, format: f.format, sha256: f.sha256 ?? null })),
        })) },
      });
      const drawings = summaryDrawings.map((d) => {
        const dd = deriveObject(d.revisions);
        return {
          id: d.id, drawing_number: d.drawing_number, title: d.title, role: d.role,
          current_revision: dd.current?.revision ?? null,
          current_status: dd.status,
          released_revision: dd.released?.revision ?? null,
          is_supplier_visible: d.is_supplier_visible,
          render_spec: d.render_spec ?? null,
        };
      }).sort(byDepictingThenNumber);
      // Newest created_at among the model's revisions and files, else the model's.
      const updated_at = newest([...revisions, ...revisions.flatMap((r) => r.files)]) ?? m.created_at;
      // Preview from the released revision when there is one (what a supplier
      // sees), else the current. STEP first for the viewer, GLB as fallback.
      const previewRev = derived.released ?? current;
      const previewFiles = previewRev ? previewRev.files : [];
      const previewRaw = previewFiles.find((f: any) => f.format === "step") ?? previewFiles.find((f: any) => f.format === "glb");
      let preview_file = null;
      if (previewRaw) {
        const { data: signed } = await db.storage.from(DOC_BUCKET).createSignedUrl(previewRaw.storage_path, 60 * 60);
        preview_file = {
          format: previewRaw.format,
          revision: previewRev.revision,
          status: previewRev.status,
          file_name: previewRaw.file_name,
          fusion_version: previewRaw.fusion_version ?? null,
          download_url: signed?.signedUrl ?? null,
        };
      }
      return {
        ...m,
        component_name: m.component_id ? (compMap[m.component_id]?.name ?? null) : null,
        part_number:    m.component_id ? (compMap[m.component_id]?.part_number ?? null) : null,
        part_type:      m.component_id && compMap[m.component_id] ? (typeMap[compMap[m.component_id].part_type_id ?? ""] ?? null) : null,
        current_revision: current?.revision ?? null,
        current_revision_id: current?.id ?? null,
        status: derived.status,
        current_status: derived.status,
        released_revision: derived.released?.revision ?? null,
        revision_count: revisions.length,
        formats,
        preview_file,
        drawings,
        warnings: summary.warnings,
        supplier_sees: derived.released?.revision ?? null,
        updated_at,
      };
    }));

    return json({ cad_models: enriched });
  }

  // ==========================================================================
  // CAD change-order test agent (docs/TEST_AGENT.md). Rushroom only. Every
  // action answers { run } (or { runs }); the add-in and the panel read the
  // same shape. The rules are in _shared/test-agent-core.mjs.
  // ==========================================================================

  // --- request: snapshot the part, predict the outcome, queue the run --------
  if (action === "requestCadTestRun") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const component_id = String(body.component_id ?? "").trim();
    if (!component_id) return json({ error: "component_id required" }, 400);
    // One at a time per org: the add-in executes on Fusion's main thread, and
    // two runs on one document would race each other's save. The partial
    // unique index idx_cad_test_runs_one_open holds the rule when two requests
    // arrive together (mapped to the same 400 below).
    const open = await expireCadTestRuns(tdb);
    if (open.length) {
      return json({ error: `A test run is already ${open[0].status}`, run_id: open[0].id }, 400);
    }
    const snap = await cadTestSnapshot(tdb, component_id);
    if (!snap) return json({ error: "Component not found" }, 404);
    if (!snap.model) return json({ error: "The part has no CAD model" }, 404);
    if (!snap.model.fusion_document_id) return json({ error: "The CAD model has no Fusion document id" }, 404);
    const { data: run, error } = await tdb("cad_test_runs").insert({
      component_id, cad_model_id: snap.model.id, status: "requested",
      requested_by: session.uid || null,
      before: snap.snapshot, expected: expectedOutcome(snap.snapshot), steps: newSteps(),
    }).select("*").maybeSingle();
    if (error) {
      if (/duplicate key|unique/i.test(error.message)) return json({ error: "A test run is already requested or running" }, 400);
      return json({ error: error.message }, 400);
    }
    const [out] = await withCadTestContext(tdb, [run]);
    return json({ run: out });
  }

  // --- read one run (the panel's 2 s poll) ----------------------------------
  if (action === "getCadTestRun") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const run_id = String(body.run_id ?? "").trim();
    if (!run_id) return json({ error: "run_id required" }, 400);
    await expireCadTestRuns(tdb);
    const { data: run } = await tdb("cad_test_runs").select("*").eq("id", run_id).maybeSingle();
    if (!run) return json({ error: "Test run not found" }, 404);
    const [out] = await withCadTestContext(tdb, [run]);
    return json({ run: out });
  }

  // --- the last N runs, newest first ----------------------------------------
  if (action === "listCadTestRuns") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const limit = Math.min(Math.max(Number(body.limit) || 10, 1), 50);
    await expireCadTestRuns(tdb);
    const { data: runs, error } = await tdb("cad_test_runs")
      .select("id, component_id, cad_model_id, status, requested_by, requested_at, claimed_at, claimed_by, finished_at, expected, send, steps, error, before")
      .order("requested_at", { ascending: false }).limit(limit);
    if (error) return json({ error: error.message }, 500);
    // The list carries the identity facts, not the full snapshots.
    const out = (await withCadTestContext(tdb, runs || [])).map(({ before: _b, ...r }) => r);
    return json({ runs: out });
  }

  // --- cancel a run the add-in has not picked up ----------------------------
  if (action === "cancelCadTestRun") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const run_id = String(body.run_id ?? "").trim();
    if (!run_id) return json({ error: "run_id required" }, 400);
    await expireCadTestRuns(tdb);
    const { data: run } = await tdb("cad_test_runs").select("*").eq("id", run_id).maybeSingle();
    if (!run) return json({ error: "Test run not found" }, 404);
    if (run.status !== "requested") return json({ error: `Run is ${run.status}; only a requested run can be cancelled` }, 409);
    const at = new Date().toISOString();
    const { data: upd, error } = await tdb("cad_test_runs")
      .update({ status: "cancelled", finished_at: at, steps: skipRemaining(run.steps, STEP_KEYS, at) })
      .eq("id", run_id).eq("status", "requested").select("*");
    if (error) return json({ error: error.message }, 400);
    if (!upd?.length) return json({ error: "Run was claimed before it could be cancelled" }, 409);
    const [out] = await withCadTestContext(tdb, upd);
    return json({ run: out });
  }

  // --- the add-in asks for work (every 5 s while connected) -----------------
  if (action === "pollCadTestRun") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const agent = String(body.agent ?? "").trim().slice(0, 200) || "Fusion add-in";
    // One indexed select on the idle path: the open runs, timeouts applied.
    const open = await expireCadTestRuns(tdb);
    const target = open.find((r) => r.status === "requested");
    if (!target) return json({ run: null });
    const at = new Date().toISOString();
    // The claim is one UPDATE guarded by status = 'requested': of two Fusion
    // instances polling at once only one touches the row; the other gets no
    // row back and answers run: null, the same as "nothing waiting".
    const { data: claimed, error } = await tdb("cad_test_runs")
      .update({ status: "running", claimed_at: at, claimed_by: agent, steps: setStep(target.steps, "claim", "passed", agent, at) })
      .eq("id", target.id).eq("status", "requested").select("*");
    if (error) return json({ error: error.message }, 400);
    if (!claimed?.length || claimed[0].claimed_by !== agent) return json({ run: null });
    const [out] = await withCadTestContext(tdb, claimed);
    return json({ run: out });
  }

  // --- the add-in reports a Fusion-side step as it happens ------------------
  if (action === "reportCadTestStep") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const run_id = String(body.run_id ?? "").trim();
    const key = String(body.key ?? "").trim();
    const status = String(body.status ?? "").trim();
    if (!run_id || !key || !status) return json({ error: "run_id, key and status required" }, 400);
    if (!FUSION_STEP_KEYS.includes(key)) return json({ error: `key must be one of: ${FUSION_STEP_KEYS.join(", ")}` }, 400);
    if (!["running", "passed", "failed", "skipped"].includes(status) || !STEP_STATUSES.includes(status)) {
      return json({ error: "status must be running, passed, failed or skipped" }, 400);
    }
    await expireCadTestRuns(tdb);
    const { data: run } = await tdb("cad_test_runs").select("id, status, steps, send").eq("id", run_id).maybeSingle();
    if (!run) return json({ error: "Test run not found" }, 404);
    if (run.status !== "running") return json({ error: `Run is ${run.status}, not running` }, 409);
    const at = new Date().toISOString();
    const detail = body.detail != null ? String(body.detail).slice(0, 2000) : null;
    const data = body.data && typeof body.data === "object" && !Array.isArray(body.data) ? body.data : null;
    // Structured facts ride on the step (the save step's version_before /
    // version_after feed the versioning verdict); the send step's answer is
    // also kept as the run's `send` record.
    const patch: Record<string, unknown> = { steps: setStep(run.steps, key, status, detail, at, data) };
    if (key === "send" && data) patch.send = { ...(run.send || {}), ...data };
    const { data: upd, error } = await tdb("cad_test_runs").update(patch).eq("id", run_id).eq("status", "running").select("*");
    if (error) return json({ error: error.message }, 400);
    if (!upd?.length) return json({ error: "Run is no longer running" }, 409);
    const [out] = await withCadTestContext(tdb, upd);
    return json({ run: out });
  }

  // --- the add-in is done: after snapshot, steps 8–12, verdict -------------
  if (action === "finishCadTestRun") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const run_id = String(body.run_id ?? "").trim();
    if (!run_id) return json({ error: "run_id required" }, 400);
    await expireCadTestRuns(tdb);
    const { data: run } = await tdb("cad_test_runs").select("*").eq("id", run_id).maybeSingle();
    if (!run) return json({ error: "Test run not found" }, 404);
    if (run.status !== "running") return json({ error: `Run is ${run.status}, not running` }, 409);
    const at = new Date().toISOString();
    let steps = normaliseSteps(run.steps);
    // A Fusion step the add-in never reported as passed is a Fusion failure:
    // the portal cannot verify a send that did not demonstrably happen.
    for (const k of FUSION_STEP_KEYS) {
      const s = steps.find((x) => x.key === k);
      if (s && (s.status === "pending" || s.status === "running")) steps = setStep(steps, k, "failed", "not reported by the add-in", at);
    }
    const failedFusion = FUSION_STEP_KEYS.map((k) => steps.find((x) => x.key === k)).find((s) => s && s.status === "failed");
    const patch: Record<string, unknown> = { finished_at: at };
    if (failedFusion) {
      patch.status = "failed";
      patch.error = failedFusion.detail || `${failedFusion.label} failed`;
      patch.steps = skipRemaining(steps, STEP_KEYS, at);
    } else {
      const snap = await cadTestSnapshot(tdb, run.component_id);
      if (!snap) {
        patch.status = "failed";
        patch.error = "the part under test no longer exists";
        patch.steps = skipRemaining(steps, STEP_KEYS, at);
      } else {
        const { data: historyRows } = await tdb("bom_component_history").select("id, changed_at, notes")
          .eq("component_id", run.component_id).gt("changed_at", run.requested_at).order("changed_at", { ascending: true });
        const verdict = verifyRun({
          before: run.before, after: snap.snapshot, expected: run.expected, send: run.send || {}, steps,
          historyRows: historyRows || [], requestedAt: run.requested_at, at,
        });
        patch.after = snap.snapshot;
        patch.steps = applyResults(steps, verdict.steps);
        patch.status = verdict.passed ? "passed" : "failed";
        patch.error = verdict.passed ? null : (verdict.steps.find((s) => s.status === "failed")?.detail ?? "verification failed");
      }
    }
    const { data: upd, error } = await tdb("cad_test_runs").update(patch).eq("id", run_id).eq("status", "running").select("*");
    if (error) return json({ error: error.message }, 400);
    if (!upd?.length) return json({ error: "Run is no longer running" }, 409);
    const [out] = await withCadTestContext(tdb, upd);
    return json({ run: out });
  }

  // ==========================================================================
  // Drawing from CAD — render jobs (docs/DRAWING_RENDER.md). Rushroom only.
  // Every action answers { job } (or { jobs }, { specs }); the worker and the
  // panel read the same shape. Steps: claim · download · render · verify ·
  // upload · register — the worker reports 2–5, the portal sets claim and
  // register. The rules are in _shared/render-job-core.mjs.
  // ==========================================================================

  // --- request: validate part / CAD rev / STEP / spec / drawing, queue the job
  // mode `issue` (default) reserves the next letter as before; mode `iterate`
  // (DYNAMIC_DRAWINGS §3.7) re-renders the drawing's current DRAFT issue with a
  // proposed patch and mints no letter — the candidate waits for Keep.
  if (action === "requestDrawingRender") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const component_id = String(body.component_id ?? "").trim();
    const cad_model_revision_id = String(body.cad_model_revision_id ?? "").trim();
    let spec = String(body.spec ?? "").trim();
    const wantDrawingId = String(body.drawing_id ?? "").trim();
    const title = String(body.title ?? "").trim();
    const mode = body.mode === "iterate" ? "iterate" : "issue";
    const wantPatchId = String(body.spec_patch_id ?? "").trim();
    if (!component_id || !cad_model_revision_id || (!spec && mode === "issue" && !body.part_type_id && !(await partHasType(tdb, component_id)))) {
      return json({ error: "component_id, cad_model_revision_id and spec required" }, 400);
    }
    if (mode === "issue" && !wantDrawingId && !title) return json({ error: "drawing_id or title required" }, 400);
    if (mode === "iterate" && (!wantDrawingId || !wantPatchId)) return json({ error: "iterate needs drawing_id and spec_patch_id" }, 400);
    // Phase 8 (S15): a new issue of a typed part takes its type's current version (the Base when
    // the type has none); an untyped part sent with a type is typed first, as setComponentPartType
    // does. A legacy per-part spec named stays as today.
    // Nothing is written yet: the part is typed below, once the request has passed its checks.
    const typedIssue = mode === "issue" && component_id ? await issueTypeSpec(tdb, session, organizationId, component_id, spec, body.part_type_id) : null;
    if (typedIssue && "error" in typedIssue) return json({ error: typedIssue.error }, typedIssue.status);
    const typedSpec = typedIssue && !("error" in typedIssue) ? typedIssue.spec : null;
    const assignType = typedIssue && !("error" in typedIssue) ? typedIssue.assign : null;
    if (typedSpec) spec = typedSpec;

    const { data: component } = await tdb("bom_components").select("id, part_number, name").eq("id", component_id).maybeSingle();
    if (!component) return json({ error: "Component not found" }, 404);
    const { data: modelRows } = await tdb("cad_models").select("id").eq("component_id", component_id);
    const model = (modelRows || [])[0];
    if (!model) return json({ error: "The part has no CAD model" }, 404);
    const { data: rev } = await tdb("cad_model_revisions").select("id, cad_model_id, revision, status")
      .eq("id", cad_model_revision_id).maybeSingle();
    if (!rev) return json({ error: "CAD revision not found" }, 404);
    if (rev.cad_model_id !== model.id) return json({ error: `Rev ${rev.revision} does not belong to this part's CAD model` }, 400);
    const { data: stepFiles } = await tdb("cad_model_files").select("id, file_name, sha256, storage_path")
      .eq("cad_model_revision_id", rev.id).eq("format", "step");
    const stepFile = (stepFiles || [])[0];
    if (!stepFile) return json({ error: `Rev ${rev.revision} has no STEP file` }, 400);

    // An iteration renders the base its patch was composed on — the patch row
    // names the version; the spec name follows from it.
    let patchRow: any = null;
    let specVersion: any = null;
    if (mode === "iterate") {
      const { data: pr } = await tdb("drawing_spec_patches").select(SPEC_PATCH_FIELDS).eq("id", wantPatchId).maybeSingle();
      if (!pr) return json({ error: "Patch not found" }, 404);
      if (pr.drawing_id !== wantDrawingId) return json({ error: "The patch belongs to another drawing" }, 400);
      if (pr.status !== "proposed") return json({ error: `Patch seq ${pr.seq} is ${pr.status}; only a proposed patch renders` }, 409);
      patchRow = pr;
      specVersion = await loadSpecVersion(tdb, pr.spec_version_id);
      if (!specVersion) return json({ error: "The patch's spec version no longer exists" }, 400);
      if (spec && spec !== specVersion.name) return json({ error: `Patch seq ${pr.seq} is on ${specVersion.name}, not ${spec}` }, 400);
      spec = specVersion.name;
    }

    // The spec must be one a worker has registered; a multi-part spec is
    // refused here rather than by the worker, so no job is queued that cannot
    // be drawn (a render job draws one part, §6). Since §3.2 the job is handed
    // the body of a stored version, never a name: a catalogue row without one
    // comes from a worker that predates bodies.
    const { data: specRow } = await tdb("drawing_render_specs").select("name, parts, current_version_id, template, level").eq("name", spec).maybeSingle();
    if (!specRow) return json({ error: `Spec ${spec} is not registered by any drawing worker` }, 400);
    // A type's rule set is not chosen for a new issue: a drawing reaches it by Rebase (DRAWING_TEMPLATES §7, phase 8).
    if (!typedSpec) {
      if (mode === "issue" && specRow.level === "type") return json({ error: "Rebase moves a drawing to a part type" }, 400);
    }
    if (Number(specRow.parts) > 1) return json({ error: `Spec ${spec} has ${specRow.parts} parts; a render job draws one part` }, 400);
    if (mode === "issue") {
      specVersion = await loadSpecVersion(tdb, specRow.current_version_id);
      if (!specVersion) return json({ error: `Spec ${spec} has no stored body yet — restart the drawing worker so it registers one` }, 400);
    }

    // Timeouts first, so a stale open job does not block the drawing.
    await expireDrawingRenderJobs(tdb, session);

    let drawing: any = null;
    let created_drawing = false;
    if (wantDrawingId) {
      const { data: drw } = await tdb("drawings").select("id, drawing_number, title, owner_component_id, drawing_type, current_revision_id, spec_patch_id")
        .eq("id", wantDrawingId).maybeSingle();
      if (!drw) return json({ error: "Drawing not found" }, 404);
      // The drawing must depict the part: the owner link or a depicts link.
      let depicts = drw.owner_component_id === component_id;
      if (!depicts) {
        const { data: links } = await tdb("drawing_components").select("id")
          .eq("drawing_id", drw.id).eq("component_id", component_id).eq("role", "depicts").limit(1);
        depicts = (links || []).length > 0;
      }
      if (!depicts) return json({ error: `Drawing ${drw.drawing_number} does not depict ${component.part_number}` }, 400);
      const { data: openJobs } = await tdb("drawing_render_jobs").select("id, status, mode, issue")
        .eq("drawing_id", drw.id).in("status", ["requested", "running"]).limit(1);
      if ((openJobs || []).length) {
        // Step 3: a release job stamps the current issue's file; nothing else is drawn on the drawing meanwhile.
        if (openJobs![0].mode === "release") return json({ error: `Issue ${openJobs![0].issue} is being released`, job_id: openJobs![0].id }, 409);
        return json({ error: `A render is already ${openJobs![0].status} for drawing ${drw.drawing_number}`, job_id: openJobs![0].id }, 400);
      }
      drawing = drw;
    }
    // The request passed its checks: an untyped part sent with a type is typed now (S15).
    if (assignType) {
      const refused = await assignPartTypeForIssue(tdb, session, organizationId, component_id, assignType);
      if (refused) return json({ error: refused }, refused === "Part type not found" ? 404 : 409);
    }
    if (!drawing) {
      // A new drawing, created now WITHOUT an issue (the file comes from the
      // worker): the same row createDrawingWithRevision makes — engineering,
      // owner = the part, number assigned here, node_sequence per owner, the
      // owner link — plus render_spec. A job that ends with no issue deletes
      // it again (removeEmptyRenderDrawing).
      const drawing_number = await generateDrawingNumber(tdb);
      const { data: siblings } = await tdb("drawings").select("node_sequence").eq("owner_component_id", component_id);
      const used = (siblings || []).map((d: any) => d.node_sequence || 0);
      const node_sequence = (used.length ? Math.max(...used) : 0) + 1;
      const { data: createdRow, error: cErr } = await tdb("drawings").insert({
        drawing_number, title: title.slice(0, 200), drawing_type: "engineering",
        owner_component_id: component_id, node_sequence,
        is_supplier_visible: true, render_spec: spec,
        created_by: session.uid || null,
      }).select("id, drawing_number, title").maybeSingle();
      if (cErr || !createdRow) return json({ error: cErr?.message || "Drawing could not be created" }, 400);
      await tdb("drawing_components").insert({
        drawing_id: createdRow.id, component_id, role: "depicts", linked_by: session.uid || null,
      });
      await writeBomHistory(tdb, session, component_id, "drawing_linked",
        `Drawing created: ${drawing_number} ${title} · render from CAD Rev ${rev.revision} requested`);
      drawing = createdRow;
      created_drawing = true;
    }

    const existing = (await loadDrawingRevisions(tdb, [drawing.id]))[drawing.id] || [];
    let issue: string;
    let replaces_revision_id: string | null = null;
    let spec_patch_id: string | null = null;
    if (mode === "iterate") {
      // The target is the current issue and it must be a draft: a released or
      // superseded issue only ever gets "New issue from CAD" (§3.7).
      const current = deriveObject(existing).current;
      if (!current) return json({ error: `Drawing ${drawing.drawing_number} has no issue to iterate; render an issue first` }, 400);
      if (current.status !== "draft") return json({ error: `Issue ${current.revision} is ${current.status}; only a draft issue can be iterated — make a new issue instead` }, 409);
      issue = current.revision;
      replaces_revision_id = current.id;
      spec_patch_id = patchRow.id;
    } else {
      // The letter is reserved now: A for a new drawing, else the next one.
      issue = nextRevisionLetter(existing.map((r: any) => r.revision));
      // A drawing with an accepted patch carries it onto this base as a new
      // `carry` row (§3.2: a new template version never moves a drawing by
      // itself; this request is the explicit act).
      if (drawing.spec_patch_id) {
        const patches = await loadSpecPatches(tdb, drawing.id);
        const accepted = patches.find((p) => p.id === drawing.spec_patch_id);
        if (accepted) {
          const carried = { ...(accepted.patch || emptyPatch(null)), v: 1, base: { name: specVersion.name, version: specVersion.version } };
          const seq = (patches.length ? Math.max(...patches.map((p) => Number(p.seq) || 0)) : 0) + 1;
          const { data: carry, error: carryErr } = await tdb("drawing_spec_patches").insert({
            drawing_id: drawing.id, seq, parent_id: accepted.id, spec_version_id: specVersion.id,
            patch: carried, patch_sha256: await canonicalSha(carried), operations: [],
            origin: "carry", status: "proposed", created_by: session.uid || null,
          }).select("id").maybeSingle();
          if (carryErr) return json({ error: `The accepted patch could not be carried: ${carryErr.message}` }, 400);
          spec_patch_id = carry?.id ?? null;
        }
      }
    }

    const { data: job, error } = await tdb("drawing_render_jobs").insert({
      component_id, cad_model_revision_id: rev.id, cad_file_id: stepFile.id,
      drawing_id: drawing.id, created_drawing, spec, issue, status: "requested",
      mode, spec_version_id: specVersion.id, spec_patch_id, replaces_revision_id,
      requested_by: session.uid || null, steps: newRenderSteps(mode),
    }).select("*").maybeSingle();
    if (error) {
      // The partial unique index holds one-per-drawing when two requests arrive together.
      if (created_drawing) await tdb("drawings").delete().eq("id", drawing.id);
      // A carry row made for this job has nothing to render; it goes with the job.
      if (mode === "issue" && spec_patch_id) await tdb("drawing_spec_patches").delete().eq("id", spec_patch_id).eq("status", "proposed");
      if (/duplicate key|unique/i.test(error.message)) return json({ error: `A render is already requested or running for drawing ${drawing.drawing_number}` }, 400);
      return json({ error: error.message }, 400);
    }
    // The patch row says which job is rendering it (the CHECK has no
    // `rendering` status; the job id carries that fact, §5.5).
    if (spec_patch_id) await tdb("drawing_spec_patches").update({ job_id: job.id }).eq("id", spec_patch_id);
    const [out] = await withRenderJobContext(tdb, [job]);
    return json({ job: out });
  }

  // --- read one job (the panel's 2 s poll) ----------------------------------
  if (action === "getDrawingRenderJob") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const job_id = String(body.job_id ?? "").trim();
    if (!job_id) return json({ error: "job_id required" }, 400);
    await expireDrawingRenderJobs(tdb, session);
    const { data: job } = await tdb("drawing_render_jobs").select("*").eq("id", job_id).maybeSingle();
    if (!job) return json({ error: "Render job not found" }, 404);
    const [out] = await withRenderJobContext(tdb, [job]);
    return json({ job: out });
  }

  // --- the last N jobs, newest first; optionally one drawing's or one part's -
  if (action === "listDrawingRenderJobs") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const limit = Math.min(Math.max(Number(body.limit) || 10, 1), 100);
    await expireDrawingRenderJobs(tdb, session);
    // Template item jobs (reference renders) never reach a person's list.
    let q = tdb("drawing_render_jobs").select(RENDER_JOB_LIST_FIELDS).is("template_item_id", null);
    if (body.drawing_id) q = q.eq("drawing_id", String(body.drawing_id));
    if (body.component_id) q = q.eq("component_id", String(body.component_id));
    const { data: jobs, error } = await q.order("requested_at", { ascending: false }).limit(limit);
    if (error) return json({ error: error.message }, 500);
    return json({ jobs: await withRenderJobContext(tdb, jobs || []) });
  }

  // --- cancel a job no worker has picked up ---------------------------------
  if (action === "cancelDrawingRenderJob") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const job_id = String(body.job_id ?? "").trim();
    if (!job_id) return json({ error: "job_id required" }, 400);
    await expireDrawingRenderJobs(tdb, session);
    const { data: job } = await tdb("drawing_render_jobs").select("*").eq("id", job_id).maybeSingle();
    if (!job) return json({ error: "Render job not found" }, 404);
    if (job.mode === "sandbox") return json({ error: "Reference renders cannot be cancelled" }, 409);
    // A preview row's job is born running (the pump claims it): the preview is cancelled on Drawing Templates.
    if (job.mode === "preview") return json({ error: "Cancel the preview on Drawing Templates" }, 409);
    if (job.status !== "requested") return json({ error: `Job is ${job.status}; only a requested job can be cancelled` }, 409);
    const at = new Date().toISOString();
    const { data: upd, error } = await tdb("drawing_render_jobs")
      .update({ status: "cancelled", finished_at: at, steps: skipRemainingRenderSteps(job.steps, RENDER_STEP_KEYS, at) })
      .eq("id", job_id).eq("status", "requested").select("*");
    if (error) return json({ error: error.message }, 400);
    if (!upd?.length) return json({ error: "Job was claimed before it could be cancelled" }, 409);
    // A drawing the job created with no issue goes with it.
    const removed = await removeEmptyRenderDrawing(tdb, session, upd[0]);
    // The patch row the job was rendering is closed with it, as the fail path
    // and the timeouts do: a carry row made for this request (origin carry, no
    // operations) has nothing left to render and is deleted, as the insert-
    // error path of requestDrawingRender does; any other row goes to `failed`
    // so neither previewRelease nor getDrawingSpec keeps it open forever.
    if (upd[0].spec_patch_id) {
      const { data: pr } = await tdb("drawing_spec_patches").select("id, origin, operations, status").eq("id", upd[0].spec_patch_id).maybeSingle();
      const emptyCarry = pr && pr.origin === "carry" && pr.status === "proposed" && (!Array.isArray(pr.operations) || pr.operations.length === 0);
      if (emptyCarry) await tdb("drawing_spec_patches").delete().eq("id", pr.id).eq("status", "proposed");
      else await closeJobPatch(tdb, upd[0], "failed");
    }
    const [out] = await withRenderJobContext(tdb, [{ ...upd[0], drawing_id: removed ? null : upd[0].drawing_id }]);
    return json({ job: removed ? { ...out, drawing_number: removed } : out });
  }

  // --- the worker asks for work (every 5 s while it runs) -------------------
  if (action === "pollDrawingRenderJob") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const agent = String(body.agent ?? "").trim().slice(0, 200) || "drawing worker";
    // One indexed select on the idle path: the open jobs, timeouts applied.
    const open = await expireDrawingRenderJobs(tdb, session);
    const target = open.find((j) => j.status === "requested");
    // The worker mirrors specs/<name>.yaml from the current template version
    // (DRAWING_DIALOGUE §5): the idle answer carries the list so a promotion
    // reaches the Mac on the next poll.
    // No real job waiting: the poll is the pump (DRAWING_TEMPLATES §5.2) and
    // hands out the next template item, so real work always goes first.
    if (!target) {
      const pumped = await pumpTemplateItem(tdb, agent);
      if (!pumped) return json({ job: null, templates: await templateList(tdb) });
      return json({ job: pumped, templates: await templateList(tdb) });
    }
    const at = new Date().toISOString();
    // The claim is one UPDATE guarded by status = 'requested': of two workers
    // polling at once only one touches the row; the other gets no row back
    // and answers job: null, the same as "nothing waiting".
    const { data: claimed, error } = await tdb("drawing_render_jobs")
      .update({ status: "running", claimed_at: at, claimed_by: agent, steps: setRenderStep(target.steps, "claim", "passed", agent, at) })
      .eq("id", target.id).eq("status", "requested").select("*");
    if (error) return json({ error: error.message }, 400);
    if (!claimed?.length || claimed[0].claimed_by !== agent) return json({ job: null });
    const job = claimed[0];

    // Step 3: a release job draws nothing. It stamps the clean PDF of the issue's render with the facts frozen
    // at render plus Approved, and SUPERSEDED onto a copy of the issue it replaces (contract §8.3).
    if (job.mode === "release") {
      const failRelease = async (reason: string) => {
        await tdb("drawing_render_jobs").update(renderFailPatch(job.steps, reason, at)).eq("id", job.id).eq("status", "running");
        return json({ job: null });
      };
      const params = job.params && typeof job.params === "object" ? job.params : {};
      const { data: drawing } = await tdb("drawings").select("id, drawing_number").eq("id", job.drawing_id).maybeSingle();
      // A flip that replaced a stamped issue: only the SUPERSEDED copy of that issue is stamped.
      if (params.supersede_only === true) {
        const { data: prior } = params.prior_revision_id
          ? await tdb("drawing_revisions").select("id, revision, status, storage_path, pdf_sha256").eq("id", params.prior_revision_id).maybeSingle()
          : { data: null };
        if (!drawing || !prior || prior.status !== "superseded" || !/\.pdf$/i.test(String(prior.storage_path ?? ""))) {
          return await failRelease("the superseded issue no longer has a file to mark");
        }
        const { data: priorSigned } = await db.storage.from(DOC_BUCKET).createSignedUrl(prior.storage_path, 3600);
        if (!priorSigned?.signedUrl) return await failRelease(`Issue ${prior.revision}'s file could not be signed`);
        const [out] = await withRenderJobContext(tdb, [job]);
        return json({
          job: {
            ...out, mode: "release", supersede_only: true, job_id: job.id, drawing_id: job.drawing_id, revision_id: job.revision_id,
            issue: job.issue, file_name: null, base: null, stamp: null,
            supersede: {
              revision_id: prior.id, issue: prior.revision, url: priorSigned.signedUrl,
              sha256: prior.pdf_sha256 ? String(prior.pdf_sha256).trim().toLowerCase() : null,
              file_name: `${drawing.drawing_number} Issue ${prior.revision} SUPERSEDED.pdf`,
            },
          },
          templates: await templateList(tdb),
        });
      }
      const { data: renderJob } = params.render_job_id
        ? await tdb("drawing_render_jobs").select("id, status, result").eq("id", params.render_job_id).maybeSingle()
        : { data: null };
      const { data: rev } = await tdb("drawing_revisions")
        .select("id, revision, render_job_id, dimension_list_sha256, geometry_sha256, spec_version_id").eq("id", job.revision_id).maybeSingle();
      const res = renderJob?.result || null;
      if (!drawing || !rev) return await failRelease("the issue no longer exists");
      // Step 7, again at the claim (a job queued before the gate, or data that moved): before any URL is signed.
      const gate = layoutGate({ rev: { ...rev, render_job_id: params.render_job_id ?? null }, renderJob });
      if ("error" in gate) return await failRelease(gate.error as string);
      if (!res?.stamp || !res?.artifacts?.pdf || !res?.pdf_clean_sha256) return await failRelease("the issue's render kept no clean PDF to stamp");
      const { data: baseSigned } = await db.storage.from(DOC_BUCKET).createSignedUrl(res.artifacts.pdf, 3600);
      if (!baseSigned?.signedUrl) return await failRelease("the issue's clean PDF could not be signed");
      let supersede: any = null;
      if (params.prior_revision_id) {
        const { data: prior } = await tdb("drawing_revisions").select("id, revision, storage_path, file_name, pdf_sha256").eq("id", params.prior_revision_id).maybeSingle();
        if (prior?.storage_path && /\.pdf$/i.test(prior.storage_path)) {
          const { data: priorSigned } = await db.storage.from(DOC_BUCKET).createSignedUrl(prior.storage_path, 3600);
          if (!priorSigned?.signedUrl) return await failRelease(`Issue ${prior.revision}'s file could not be signed`);
          supersede = {
            revision_id: prior.id, issue: prior.revision, url: priorSigned.signedUrl,
            sha256: prior.pdf_sha256 ? String(prior.pdf_sha256).trim().toLowerCase() : null,
            file_name: `${drawing.drawing_number} Issue ${prior.revision} SUPERSEDED.pdf`,
          };
        }
      }
      const [out] = await withRenderJobContext(tdb, [job]);
      return json({
        job: {
          ...out, mode: "release", job_id: job.id, drawing_id: job.drawing_id, revision_id: job.revision_id, issue: rev.revision,
          file_name: `${drawing.drawing_number} Issue ${rev.revision}.pdf`,
          base: { url: baseSigned.signedUrl, sha256: String(res.pdf_clean_sha256).toLowerCase() },
          stamp: { ...res.stamp, status: "released", approved: params.approved ?? null },
          supersede,
        },
        templates: await templateList(tdb),
      });
    }

    // Everything the worker needs: the STEP (signed, 1 h), its sha, and the
    // title-block facts. Loaded here, not stored on the job: the drawing's
    // title or the part's name may be corrected before the next render.
    const [{ data: component }, { data: drawing }, { data: rev }, { data: stepFile }] = await Promise.all([
      tdb("bom_components").select("id, part_number, name").eq("id", job.component_id).maybeSingle(),
      tdb("drawings").select("id, drawing_number, title").eq("id", job.drawing_id).maybeSingle(),
      tdb("cad_model_revisions").select("id, revision").eq("id", job.cad_model_revision_id).maybeSingle(),
      tdb("cad_model_files").select("id, file_name, sha256, storage_path").eq("id", job.cad_file_id).maybeSingle(),
    ]);
    if (!stepFile || !drawing) {
      // The source or the target vanished between request and claim: close the
      // job rather than hand the worker a job it cannot finish.
      const reason = !stepFile ? "the STEP file no longer exists" : "the drawing no longer exists";
      const patch = renderFailPatch(job.steps, reason, at);
      const { data: failed } = await tdb("drawing_render_jobs").update(patch).eq("id", job.id).eq("status", "running").select("*");
      if (failed?.length) await removeEmptyRenderDrawing(tdb, session, failed[0]);
      return json({ job: null });
    }
    const { data: signed, error: signErr } = await db.storage.from(DOC_BUCKET).createSignedUrl(stepFile.storage_path, 3600);
    if (signErr || !signed?.signedUrl) {
      const patch = renderFailPatch(job.steps, `STEP could not be signed: ${signErr?.message || "no url"}`, at);
      const { data: failed } = await tdb("drawing_render_jobs").update(patch).eq("id", job.id).eq("status", "running").select("*");
      if (failed?.length) await removeEmptyRenderDrawing(tdb, session, failed[0]);
      return json({ job: null });
    }
    // The spec body and the patch travel as canonical JSON STRINGS (DYNAMIC_
    // DRAWINGS §5.3): the worker hashes exactly the strings it received and
    // echoes the shas; it never computes a canonical form. The sha of the
    // string sent must be the sha the row was stored under — if the jsonb
    // round trip ever changed the canonical form the job fails here, loudly,
    // instead of the finish guard blaming the worker.
    let spec_body: string | null = null, spec_body_sha256: string | null = null;
    let spec_patch: string | null = null, patch_sha256: string | null = null;
    // A drawing on a type version (DRAWING_TEMPLATES §5.3) is drawn from two
    // bodies: the Base version that type version names, and the type's own
    // rules beside it. The sheet names both (decision 11).
    let type_body: string | null = null, type_body_sha256: string | null = null;
    let template_line: string | null = null;
    const closeAs = async (reason: string) => {
      const patch = renderFailPatch(job.steps, reason, at);
      const { data: failed } = await tdb("drawing_render_jobs").update(patch).eq("id", job.id).eq("status", "running").select("*");
      if (failed?.length) { await removeEmptyRenderDrawing(tdb, session, failed[0]); await closeJobPatch(tdb, job, "failed"); }
      return json({ job: null });
    };
    if (job.spec_version_id) {
      const version = await loadSpecVersion(tdb, job.spec_version_id);
      if (!version) return await closeAs("the spec version no longer exists");
      const baseOfType = await typeVersionBase(tdb, version);
      const sides: any = versionSides({ version: baseOfType ? { ...version, base_version_id: baseOfType.id } : version, baseVersion: baseOfType });
      spec_body = canonicalJson(sides.spec);
      spec_body_sha256 = await canonicalSha(spec_body);
      const specOf = baseOfType ?? version;
      if (specOf.body_sha256 && spec_body_sha256 !== specOf.body_sha256) {
        return await closeAs(`spec body ${specOf.name} v${specOf.version} does not hash to its stored sha`);
      }
      if (baseOfType) {
        type_body = canonicalJson(sides.type);
        type_body_sha256 = await canonicalSha(type_body);
        if (version.body_sha256 && type_body_sha256 !== version.body_sha256) {
          return await closeAs(`type body ${version.name} v${version.version} does not hash to its stored sha`);
        }
      }
      const { data: cat } = await tdb("drawing_render_specs").select("name, title, level").eq("name", version.name).maybeSingle();
      template_line = templateLine({
        kind: version.kind, level: cat?.level ?? "legacy", typeName: cat?.title ?? version.name,
        version: version.version, baseVersion: baseOfType?.version ?? null,
      });
    }
    if (job.spec_patch_id) {
      const { data: pr } = await tdb("drawing_spec_patches").select("id, patch, patch_sha256, status").eq("id", job.spec_patch_id).maybeSingle();
      if (!pr) return await closeAs("the patch no longer exists");
      spec_patch = canonicalJson(pr.patch);
      patch_sha256 = await canonicalSha(spec_patch);
      if (pr.patch_sha256 && patch_sha256 !== pr.patch_sha256) return await closeAs("the patch does not hash to its stored sha");
    }
    const [out] = await withRenderJobContext(tdb, [job]);
    return json({
      job: {
        ...out,
        step_url: signed.signedUrl,
        step_file_name: stepFile.file_name,
        cad_sha256: stepFile.sha256 ?? null,
        title_block: titleBlock({ drawing, job, component, revision: rev, file: stepFile, at, template: template_line }),
        // Step 3: the release facts the worker stamps beside the title block, frozen here (contract §3.2).
        ...((job.mode || "issue") === "issue" || job.mode === "iterate" ? { stamp: await jobStampFacts(tdb, job, component) } : {}),
        spec: job.spec,
        mode: job.mode || "issue",
        drawing_id: job.drawing_id,
        spec_body, spec_body_sha256, spec_patch, patch_sha256,
        // Only for a drawing on a type version; absent otherwise, so a worker from before phase 6 reads the job it always read.
        ...(type_body !== null ? { type_body, type_body_sha256 } : {}),
        png: true,
      },
      templates: await templateList(tdb),
    });
  }

  // --- the worker fetches a template's current body to mirror it ------------
  if (action === "getDrawingSpecVersion") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const name = String(body.name ?? "").trim();
    const version_id = String(body.version_id ?? "").trim();
    if (!name && !version_id) return json({ error: "name or version_id required" }, 400);
    let row: any = null;
    if (version_id) row = await loadSpecVersion(tdb, version_id);
    else {
      const { data: cat } = await tdb("drawing_render_specs").select("name, current_version_id").eq("name", name).maybeSingle();
      row = cat?.current_version_id ? await loadSpecVersion(tdb, cat.current_version_id) : null;
      if (!row) {
        const { data: newest } = await tdb("drawing_spec_versions").select(SPEC_VERSION_FIELDS).eq("name", name).order("version", { ascending: false }).limit(1);
        row = (newest || [])[0] || null;
      }
    }
    if (!row) return json({ error: "No stored version for that template" }, 404);
    return json({ version: row });
  }

  // --- the worker asks where to put an artefact (pdf, png, the two sidecars) -
  // Every artefact of a job lives under drawings/<drawing_id>/renders/<job_id>/
  // in DOC_BUCKET (§5.3), so a discard can remove the folder and nothing else.
  // The issue PDF of a mode=issue job is ALSO uploaded through docUploadUrl as
  // today; that path stays the revision's storage_path.
  if (action === "drawingRenderUploadUrl") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const job_id = String(body.job_id ?? "").trim();
    const file_name = safeName(String(body.file_name ?? "").trim());
    if (!job_id || !body.file_name) return json({ error: "job_id and file_name required" }, 400);
    await expireDrawingRenderJobs(tdb, session);
    const { data: job } = await tdb("drawing_render_jobs").select("id, status, drawing_id, mode, template_item_id").eq("id", job_id).maybeSingle();
    if (!job) return json({ error: "Render job not found" }, 404);
    if (job.status !== "running") return json({ error: `Job is ${job.status}, not running` }, 409);
    // A sandbox job has no drawing by design; its folder keys on its item.
    if (job.mode !== "sandbox" && job.mode !== "preview" && !job.drawing_id) return json({ error: "the drawing no longer exists" }, 409);
    // A discarded sandbox keeps no file: nothing more is uploaded for it.
    if (await templateJobDiscarded(tdb, job)) return json({ error: SANDBOX_DISCARDED_REASON }, 409);
    const path = `${renderArtifactPrefix(job)}${file_name}`;
    const { data, error } = await db.storage.from(DOC_BUCKET).createSignedUploadUrl(path);
    if (error) return json({ error: error.message }, 500);
    return json({ signedUrl: data.signedUrl, token: data.token, path });
  }

  // --- the worker reports a step as it happens (download · render · verify · upload)
  if (action === "reportDrawingRenderStep") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const job_id = String(body.job_id ?? "").trim();
    const key = String(body.key ?? "").trim();
    const status = String(body.status ?? "").trim();
    if (!job_id || !key || !status) return json({ error: "job_id, key and status required" }, 400);
    if (!RENDER_WORKER_STEP_KEYS.includes(key)) return json({ error: `key must be one of: ${RENDER_WORKER_STEP_KEYS.join(", ")}` }, 400);
    if (!["running", "passed", "failed", "skipped"].includes(status)) {
      return json({ error: "status must be running, passed, failed or skipped" }, 400);
    }
    await expireDrawingRenderJobs(tdb, session);
    const { data: job } = await tdb("drawing_render_jobs").select("id, status, steps").eq("id", job_id).maybeSingle();
    if (!job) return json({ error: "Render job not found" }, 404);
    if (job.status !== "running") return json({ error: `Job is ${job.status}, not running` }, 409);
    const at = new Date().toISOString();
    const detail = body.detail != null ? String(body.detail).slice(0, 2000) : null;
    const data = body.data && typeof body.data === "object" && !Array.isArray(body.data) ? body.data : null;
    const { data: upd, error } = await tdb("drawing_render_jobs")
      .update({ steps: setRenderStep(job.steps, key, status, detail, at, data) })
      .eq("id", job_id).eq("status", "running").select("*");
    if (error) return json({ error: error.message }, 400);
    if (!upd?.length) return json({ error: "Job is no longer running" }, 409);
    const [out] = await withRenderJobContext(tdb, upd);
    return json({ job: out });
  }

  // --- the worker is done: register the issue (or record the failure) -------
  // mode=issue registers the reserved letter through insertDrawingRevision and
  // pins the spec version, patch, job and both fingerprints on it. mode=iterate
  // touches no drawing_revisions row: the artefacts and hashes go on the job,
  // the patch row becomes a `candidate`, and Keep (acceptDrawingIteration)
  // moves the file (DYNAMIC_DRAWINGS §3.7, §5.1).
  if (action === "finishDrawingRender") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const job_id = String(body.job_id ?? "").trim();
    if (!job_id) return json({ error: "job_id required" }, 400);
    await expireDrawingRenderJobs(tdb, session);
    const { data: job } = await tdb("drawing_render_jobs").select("*").eq("id", job_id).maybeSingle();
    if (!job) return json({ error: "Render job not found" }, 404);
    // A sandbox discarded while its row was being drawn (§5.4: no file left):
    // whatever was uploaded in the meantime is swept here, whether Discard
    // already failed the job or this finish got in first.
    const discarded = await templateJobDiscarded(tdb, job);
    if (job.status !== "running") {
      if (discarded) { try { await removeRenderArtifacts({ ...job, result: null }); } catch { /* best effort */ } }
      return json({ error: `Job is ${job.status}, not running` }, 409);
    }
    const at = new Date().toISOString();
    if (discarded) {
      await tdb("drawing_render_jobs").update(renderFailPatch(job.steps, SANDBOX_DISCARDED_REASON, at)).eq("id", job_id).eq("status", "running");
      await tdb("drawing_template_items").update({ status: "cancelled", finished_at: at }).eq("id", job.template_item_id).in("status", ["queued", "running"]);
      try { await removeRenderArtifacts({ ...job, result: null }); } catch { /* best effort */ }
      return json({ error: SANDBOX_DISCARDED_REASON }, 409);
    }

    // One path closes a job as failed: the step the worker was on fails with
    // the reason, the rest are skipped, a drawing this job created and that
    // has no issue is deleted again, and the patch the job was rendering is
    // marked failed (the draft keeps its file and pins).
    const fail = async (reason: string, steps: any[] = job.steps) => {
      const patch = renderFailPatch(steps, reason, at);
      const { data: upd, error } = await tdb("drawing_render_jobs").update(patch).eq("id", job_id).eq("status", "running").select("*");
      if (error) return json({ error: error.message }, 400);
      if (!upd?.length) return json({ error: "Job is no longer running" }, 409);
      const removed = await removeEmptyRenderDrawing(tdb, session, upd[0]);
      await closeJobPatch(tdb, job, "failed");
      // A reference render's item fails with the job, with the same words.
      if (job.template_item_id) {
        await tdb("drawing_template_items").update({ status: "failed", error: patch.error, finished_at: at })
          .eq("id", job.template_item_id).in("status", ["queued", "running"]);
      }
      const [out] = await withRenderJobContext(tdb, [{ ...upd[0], drawing_id: removed ? null : upd[0].drawing_id }]);
      return json({ job: removed ? { ...out, drawing_number: removed } : out });
    };

    if (body.error != null && body.error !== "") return await fail(String(body.error));

    // mode=features and mode=catch (DRAWING_TEMPLATES phase 2): no render, no
    // drawing, no file. features fills the cache; catch stores the engine's
    // answer on its item. Checked in _shared/render-job-core.mjs.
    if (job.mode === "features" || job.mode === "catch") {
      const res = body.result && typeof body.result === "object" && !Array.isArray(body.result) ? body.result : {};
      const { data: item } = await tdb("drawing_template_items").select("*").eq("id", job.template_item_id).maybeSingle();
      if (!item) return await fail("the template item no longer exists");
      let summary: any = null;
      let jobResult: any = null;
      let words = "";
      if (job.mode === "features") {
        const check: any = featuresFinishCheck({ result: res, itemCadSha: item.cad_sha256 });
        if (check.error) return await fail(check.error);
        const { error: cErr } = await tdb("cad_feature_cache").upsert({
          cad_file_id: item.cad_file_id, sha256: check.cad_sha256, features_format: check.features_format,
          features: check.features,
        }, { onConflict: "cad_file_id,sha256,features_format" });
        if (cErr) return await fail(`the features could not be cached: ${cErr.message}`);
        const holes = Array.isArray(check.features.holes) ? check.features.holes.length : null;
        summary = { features_format: check.features_format, cad_sha256: check.cad_sha256, drawset_version: check.drawset_version, holes };
        jobResult = { mode: "features", ...summary };
        words = "Features cached · no drawing written";
      } else {
        const check: any = catchFinishCheck({ result: res, itemParts: item.parts });
        if (check.error) return await fail(check.error);
        summary = check.catch;
        jobResult = { mode: "catch", drawset_version: check.drawset_version, parts: check.catch.parts.length };
        words = "Catch stored · no drawing written";
      }
      const steps = setRenderStep(job.steps, "register", "passed", words, at);
      const { data: upd, error } = await tdb("drawing_render_jobs").update({
        status: "done", finished_at: at, error: null, steps, result: jobResult,
      }).eq("id", job_id).eq("status", "running").select("id");
      if (error) return json({ error: error.message }, 400);
      if (!upd?.length) return json({ error: "Job is no longer running" }, 409);
      await tdb("drawing_template_items").update({ status: "done", finished_at: at, error: null, summary })
        .eq("id", item.id).in("status", ["queued", "running"]);
      return json({ ok: true });
    }

    // mode=sandbox (DRAWING_TEMPLATES phase 1, the reference render; phase 5, a
    // sandbox's own render): no drawing, revision, document, history or
    // supplier row is touched. Checked BEFORE the verification guard below: a
    // failed verify is a result here — the sheets show the engine's output,
    // failures too. A NAMED failure (the engine's exit 4: an edge test that
    // cannot tell, a rule it cannot evaluate) is a result as well FOR A
    // SANDBOX'S OWN RENDER (purpose try): the item is done with the reason in
    // words and no sheets. A reference render refused by name fails, with the
    // reason (sandboxFinishCheck): a done item without sheets must never be
    // the type's reference or Compare's saved side.
    if (job.mode === "sandbox") {
      const res = body.result && typeof body.result === "object" && !Array.isArray(body.result) ? body.result : {};
      const hex = (v: unknown) => /^[0-9a-f]{64}$/i.test(String(v ?? "")) ? String(v).toLowerCase() : null;
      const { data: item } = await tdb("drawing_template_items").select("*").eq("id", job.template_item_id).maybeSingle();
      if (!item) return await fail("the template item no longer exists");
      const version = await loadSpecVersion(tdb, job.spec_version_id);
      const sheets = normaliseRenderArtifacts(job, res.artifacts);
      // A sandbox's render must come back with the fingerprint of the working
      // copy it was asked on: a worker from before phase 5 ignores the type
      // body and draws the Base alone, which must never be shown as the sandbox's.
      const wantTypeSha = item.purpose === "try" ? (item.request?.body_sha256 ?? null) : null;
      if (item.purpose === "try" && !wantTypeSha) return await fail("the render lost the fingerprint it was asked on");
      // The checks (type fingerprint, STEP, template, sheets) and verify_ok: _shared/render-job-core.mjs.
      const check: any = sandboxFinishCheck({
        result: res, bodySourceSha: body.source_sha256, itemCadSha: item.cad_sha256,
        versionSha: version?.body_sha256 ?? null, sheets, wantTypeSha, purpose: item.purpose,
      });
      if ("error" in check) return await fail(check.error);
      const { source, verify_ok, verify: verifyFacts } = check;
      const failed = check.failure === true;
      const short = sandboxRenderSummary({ ...res, verify_ok, verify: verifyFacts });
      const summary = {
        ...short,
        drawset_version: res.drawset_version ?? null,
        dimension_list_sha256: hex(res.dimension_list_sha256), artifacts: failed ? null : sheets,
        body_sha256: item.request?.body_sha256 ?? null, base_version_id: item.spec_version_id ?? null,
      };
      const words = failed ? `Not drawn · ${short.failure}`.slice(0, 600)
        : item.purpose === "try" ? "Sandbox drawn · no drawing written" : "Reference drawn · no drawing written";
      const steps = setRenderStep(job.steps, "register", "passed", words, at);
      const { data: upd, error } = await tdb("drawing_render_jobs").update({
        status: "done", finished_at: at, error: null, steps,
        // The engine's full answer stays here (the rules with their places and pairs); the item holds the short form.
        result: failed ? {
          ...res, mode: "sandbox", verify_ok: false, verify: null, artifacts: null, source_sha256: source,
          storage_path: null, file_name: null, sha256: null,
        } : {
          ...res, mode: "sandbox", verify_ok, verify: verifyFacts, artifacts: sheets, source_sha256: source,
          storage_path: sheets.pdf, file_name: String(body.file_name ?? "").trim() || null,
          sha256: String(body.sha256 ?? "").trim().toLowerCase() || null,
        },
      }).eq("id", job_id).eq("status", "running").select("id");
      if (error) return json({ error: error.message }, 400);
      if (!upd?.length) return json({ error: "Job is no longer running" }, 409);
      await tdb("drawing_template_items").update({ status: "done", finished_at: at, error: null, summary })
        .eq("id", item.id).in("status", ["queued", "running"]);
      return json({ ok: true });
    }

    // mode=release (DRAWING_CONTROLS §5 step 3, contract §8.3): the stamped files are uploaded under
    // renders/<this job>/; the row flips to released now, with the request's time and person, and takes the
    // released file. The issue it supersedes keeps its released file and gets the SUPERSEDED copy beside it.
    if (job.mode === "release") {
      const res = body.result && typeof body.result === "object" && !Array.isArray(body.result) ? body.result : {};
      const params = job.params && typeof job.params === "object" ? job.params : {};
      // supersede_only: the release flipped already; this job only brings the replaced issue's SUPERSEDED copy.
      if (params.supersede_only === true) {
        if (res.released != null) return await fail("a released file came back for a job that only marks the superseded issue");
        const copy: any = releaseFile(res.superseded, job.drawing_id, job.id, "superseded");
        if ("error" in copy) return await fail(copy.error);
        const { data: prior } = await tdb("drawing_revisions").select("id, revision, status").eq("id", params.prior_revision_id ?? "").maybeSingle();
        if (!prior || prior.status !== "superseded") return await fail("the issue to mark is no longer superseded");
        await tdb("drawing_revisions").update({ superseded_storage_path: copy.storage_path, superseded_pdf_sha256: copy.sha256 }).eq("id", prior.id);
        const steps = setRenderStep(job.steps, "register", "passed", `Issue ${prior.revision} SUPERSEDED · ${copy.file_name}`, at,
          { superseded_revision_id: prior.id });
        const { data: upd, error } = await tdb("drawing_render_jobs").update({
          status: "done", finished_at: at, error: null, steps,
          result: { mode: "release", supersede_only: true, released: null, superseded: copy, superseded_revision: prior.revision,
                    drawset_version: res.drawset_version ?? null },
        }).eq("id", job_id).eq("status", "running").select("*");
        if (error) return json({ error: error.message }, 400);
        if (!upd?.length) return json({ error: "Job is no longer running" }, 409);
        const [out] = await withRenderJobContext(tdb, upd);
        return json({ job: out });
      }
      const released: any = releaseFile(res.released, job.drawing_id, job.id, "released");
      if ("error" in released) return await fail(released.error);
      let superseded: any = null;
      if (res.superseded != null) {
        if (!params.prior_revision_id) return await fail("a superseded copy came back for a release that supersedes nothing");
        superseded = releaseFile(res.superseded, job.drawing_id, job.id, "superseded");
        if ("error" in superseded) return await fail(superseded.error);
      }
      const { data: drawing } = await tdb("drawings").select("id, drawing_number, title").eq("id", job.drawing_id).maybeSingle();
      if (!drawing) return await fail("the drawing no longer exists");
      const revisions = (await loadDrawingRevisions(tdb, [drawing.id]))[drawing.id] || [];
      const row = revisions.find((r: any) => r.id === job.revision_id) || null;
      const { data: pin } = row
        ? await tdb("drawing_revisions").select("id, render_job_id, dimension_list_sha256, geometry_sha256, spec_version_id").eq("id", row.id).maybeSingle()
        : { data: null };
      const guard: any = releaseFinishGuard({
        row: row ? { ...row, render_job_id: pin?.render_job_id ?? null } : null,
        currentId: deriveObject(revisions).current?.id ?? null, job,
      });
      if (guard.error) return await fail(guard.error);
      // Step 7, a third time, before the flip: a job claimed before the gate was deployed (or under data that
      // moved since the claim) does not release an issue whose sheets were never checked. The stamped files
      // under renders/<job>/ stay unused; the row stays a draft.
      {
        const { data: layoutJob } = params.render_job_id
          ? await tdb("drawing_render_jobs").select("id, status, result").eq("id", params.render_job_id).maybeSingle()
          : { data: null };
        const gate = layoutGate({ rev: { ...(pin || {}), revision: row.revision, render_job_id: params.render_job_id ?? null }, renderJob: layoutJob });
        if ("error" in gate) return await fail(gate.error as string);
      }
      let steps = setRenderStep(job.steps, "register", "running", null, at);
      const by = job.requested_by ?? null;
      const flip = await releaseRevisionRow(tdb, session, "drawing_revisions", "drawing", revisions, row, {
        at: job.requested_at, by,
        extra: { storage_path: released.storage_path, file_name: released.file_name, pdf_sha256: released.sha256 },
      });
      if ("error" in flip) return await fail(flip.error, steps);
      if (superseded && (flip.superseded_ids || []).includes(params.prior_revision_id)) {
        await tdb("drawing_revisions").update({
          superseded_storage_path: superseded.storage_path, superseded_pdf_sha256: superseded.sha256,
        }).eq("id", params.prior_revision_id);
      }
      await syncDrawingStatus(tdb, drawing.id, revisions);
      const audit = await recordDrawingEvent(tdb, { ...session, uid: by ?? session.uid }, drawing.id, "drawing_released",
        `Drawing released: ${drawing.drawing_number} ${drawing.title} Issue ${row.revision}`, { bump: false });
      steps = setRenderStep(steps, "register", "passed", `Issue ${row.revision} released · ${released.file_name}`, at,
        { drawing_revision_id: row.id, superseded: flip.superseded_revision ?? null });
      const { data: upd, error } = await tdb("drawing_render_jobs").update({
        status: "done", finished_at: at, error: null, steps,
        result: {
          mode: "release", drawing_revision_id: row.id, released, superseded,
          superseded_revision: flip.superseded_revision ?? null, drawset_version: res.drawset_version ?? null,
          // The worker could not mark the replaced issue (its file is not a PDF the stamp can read): the release
          // stands, and that issue is served its released file, as before step 3.
          superseded_error: superseded == null && params.prior_revision_id && typeof res.superseded_error === "string"
            ? res.superseded_error.slice(0, 300) : null,
        },
      }).eq("id", job_id).eq("status", "running").select("*");
      if (error) return json({ error: error.message }, 400);
      if (!upd?.length) return json({ error: "Job is no longer running" }, 409);
      const [out] = await withRenderJobContext(tdb, upd);
      return json({ job: { ...out, ...audit } });
    }

    // mode=preview (DRAWING_TEMPLATES phase 6, §5.3): one row of a put-forward
    // sandbox, drawn on what the drawing is on and on the candidate. No drawing,
    // revision, document, history or supplier row is touched. A failed verify
    // and a named failure are RESULTS: the item is done with its summary
    // whatever the verdict. Only a check error fails the job and the item.
    if (job.mode === "preview") {
      const res = body.result && typeof body.result === "object" && !Array.isArray(body.result) ? body.result : {};
      const { data: item } = await tdb("drawing_template_items").select("*").eq("id", job.template_item_id).maybeSingle();
      if (!item) return await fail("the template item no longer exists");
      const want = item.request?.want ?? null;
      if (!want?.candidate) return await fail("the preview lost what it was asked on");
      const sheets: any = normalisePreviewArtifacts(renderArtifactPrefix(job), res.artifacts);
      const check: any = previewFinishCheck({
        result: { ...res, source_sha256: res.source_sha256 ?? body.source_sha256 }, want,
        itemCadSha: item.cad_sha256, hasBefore: !!want.before, sheets,
      });
      if (check.error) return await fail(check.error);
      // Both dimension lists, read from storage; null = not read (the row says so, never "every row added").
      const [beforeRows, afterRows] = await Promise.all([
        sheets.before?.dimensions ? readJobDimensions({ artifacts: { dimensions: sheets.before.dimensions } }) : null,
        sheets.candidate.dimensions ? readJobDimensions({ artifacts: { dimensions: sheets.candidate.dimensions } }) : null,
      ]);
      const change = await loadSandbox(tdb, item.change_id);
      const ownRules = (Array.isArray(change?.body?.rules) ? change.body.rules : []).filter((r: any) => r && typeof r === "object");
      const { want: _want, key: _key, kind: _kind, issue: _issue, cad_revision: _rev, on_label: _on, candidate_label: _cand, sampled: _sampled, ...fingerprint } = item.request || {};
      const summary: any = previewSummary({
        result: res, beforeRows, afterRows, fingerprint, artifacts: sheets,
        cover: { before: want.before?.cover ?? null, after: want.candidate?.cover ?? null },
        changeRuleIds: ownRules.map((r: any) => r.id), rules: ownRules.map((r: any) => ({ id: r.id, measure: r.measure })),
      });
      const words = summary.verdict === "failure" ? `Not drawn · ${summary.failure}`.slice(0, 600)
        : `Preview drawn · ${summary.verdict === "pass" ? "PASS" : "FAIL"} · no drawing written`;
      const steps = setRenderStep(job.steps, "register", "passed", words, at);
      const { data: upd, error } = await tdb("drawing_render_jobs").update({
        status: "done", finished_at: at, error: null, steps,
        // The engine's whole answer for both sides stays here; the item holds the compact summary.
        result: {
          ...res, mode: "preview", artifacts: sheets, storage_path: sheets.candidate.pdf,
          file_name: String(body.file_name ?? "").trim() || null, sha256: String(body.sha256 ?? "").trim().toLowerCase() || null,
        },
      }).eq("id", job_id).eq("status", "running").select("id");
      if (error) return json({ error: error.message }, 400);
      if (!upd?.length) return json({ error: "Job is no longer running" }, 409);
      // The job is closed; the row must follow. One retry, and what is still lost is closed by closeOrphanTemplateItems.
      const closeItem = () => tdb("drawing_template_items").update({ status: "done", finished_at: at, error: null, summary })
        .eq("id", item.id).in("status", ["queued", "running"]);
      const { error: iErr } = await closeItem();
      if (iErr) await closeItem();
      return json({ ok: true });
    }

    const mode = job.mode === "iterate" ? "iterate" : "issue";
    const result = body.result && typeof body.result === "object" && !Array.isArray(body.result) ? body.result : {};
    const artifacts = normaliseRenderArtifacts(job, result.artifacts);
    // Step 3: a worker or an engine from before the stamp reports no `stamp` step; it is closed as skipped,
    // so no step stays pending on a done job.
    const stampLeft = (steps: any[]) => normaliseRenderSteps(steps).find((x: any) => x.key === "stamp")?.status === "pending"
      ? setRenderStep(steps, "stamp", "skipped", "not stamped", at) : steps;
    // mode=iterate has no docUploadUrl copy: the candidate PDF under renders/ is the file.
    const storage_path = String(body.storage_path ?? "").trim() || (mode === "iterate" ? artifacts.pdf ?? "" : "");
    const file_name = String(body.file_name ?? "").trim();
    const sha256 = String(body.sha256 ?? "").trim().toLowerCase();
    // The STEP sha the worker actually rendered from (it verified the download
    // against the value the poll handed it). A resend from Fusion while the job
    // ran replaces the file row's sha in place (§5.3), so the row is not the truth.
    const renderedFrom = String(body.source_sha256 ?? "").trim().toLowerCase().slice(0, 64) || null;
    if (!storage_path || !file_name || !sha256) {
      return json({ error: "storage_path, file_name and sha256 required (or error)" }, 400);
    }

    // Guard: a job that carried a patch must come back with that patch's sha.
    // An old worker renders the unpatched template as a silent no-op; the
    // echoed sha is the only proof the patch reached drawset.
    const hex64 = (v: unknown) => /^[0-9a-f]{64}$/i.test(String(v ?? "")) ? String(v).toLowerCase() : null;
    const echoedPatchSha = hex64(result.patch_sha256);
    const echoedBodySha = hex64(result.spec_body_sha256);
    if (job.spec_patch_id) {
      const { data: pr } = await tdb("drawing_spec_patches").select("id, patch_sha256").eq("id", job.spec_patch_id).maybeSingle();
      if (!echoedPatchSha || !pr || echoedPatchSha !== String(pr.patch_sha256).toLowerCase()) {
        return await fail("worker predates spec patches; restart it");
      }
    }
    if (job.spec_version_id) {
      const version = await loadSpecVersion(tdb, job.spec_version_id);
      // A drawing on a type version was handed two bodies: the Base's is the
      // spec body, the type's rules travel beside it and must come back by
      // their fingerprint (a worker from before phase 6 ignores them on an
      // issue and would draw the Base alone).
      const baseOfType = await typeVersionBase(tdb, version);
      const specOf = baseOfType ?? version;
      if (echoedBodySha && specOf?.body_sha256 && echoedBodySha !== String(specOf.body_sha256).toLowerCase()) {
        return await fail(`worker rendered another body of ${specOf.name} than v${specOf.version}`);
      }
      if (baseOfType && hex64(result.type_body_sha256) !== String(version.body_sha256 ?? "").toLowerCase()) {
        return await fail("The worker drew without the type's rules; restart the worker");
      }
    }
    // drawset's own verdict (exit 3 → the worker reports error; this is the
    // belt to that brace).
    const verify = result.verify && typeof result.verify === "object" && !Array.isArray(result.verify) ? result.verify : null;
    if (result.verify_ok === false || (verify && String(verify.regression ?? "OK").toUpperCase() === "FAIL")) {
      return await fail("drawset verification failed");
    }
    const unmatched = Array.isArray(result.unmatched_overrides) ? result.unmatched_overrides.slice(0, 200) : [];
    const facts = {
      ...result, file_name, sha256, mode, storage_path,
      dimension_list_sha256: hex64(result.dimension_list_sha256),
      geometry_sha256: hex64(result.geometry_sha256),
      spec_body_sha256: echoedBodySha, patch_sha256: echoedPatchSha,
      verify, unmatched_overrides: unmatched, artifacts,
      // The STEP this render was made from travels with the result (§3.7: the
      // source facts move WITH the file on Keep) — acceptDrawingIteration pins
      // it on the draft; the file row's sha fills in below when the worker
      // sent none.
      source_sha256: renderedFrom ?? hex64(result.source_sha256),
    };
    // Step 7: the overlaps the engine found, bounded. Absent from the worker's result → absent here (not checked).
    const overlapsKept = boundTextOverlaps(result);
    if (overlapsKept) { (facts as any).text_overlaps = overlapsKept.list; (facts as any).text_overlaps_n = overlapsKept.n; }
    else { delete (facts as any).text_overlaps; delete (facts as any).text_overlaps_n; }

    const [{ data: drawing }, { data: rev }, { data: stepFile }] = await Promise.all([
      tdb("drawings").select("id, drawing_number, title").eq("id", job.drawing_id).maybeSingle(),
      tdb("cad_model_revisions").select("id, revision").eq("id", job.cad_model_revision_id).maybeSingle(),
      tdb("cad_model_files").select("id, sha256").eq("id", job.cad_file_id).maybeSingle(),
    ]);
    if (!drawing) return await fail("the drawing no longer exists");
    let steps = setRenderStep(stampLeft(job.steps), "register", "running", null, at);
    // A STEP registered before shas were recorded gets the worker's: the
    // drawing's "made from" and the file now agree.
    if (stepFile && !stepFile.sha256 && renderedFrom) {
      await tdb("cad_model_files").update({ sha256: renderedFrom }).eq("id", stepFile.id);
    }
    if (!facts.source_sha256 && stepFile?.sha256) facts.source_sha256 = hex64(stepFile.sha256);

    if (mode === "iterate") {
      // No revision change. The draft this candidate would replace must still
      // be there; Keep re-checks draft + current when the engineer decides.
      const { data: target } = await tdb("drawing_revisions").select("id, revision, status").eq("id", job.replaces_revision_id).maybeSingle();
      if (!target) return await fail("the draft issue this iteration targets no longer exists", steps);
      await closeJobPatch(tdb, job, "candidate");
      steps = setRenderStep(steps, "register", "passed", `Candidate for Issue ${target.revision} · ${file_name} (awaiting Keep)`, at,
        { drawing_revision_id: target.id, candidate: true });
      const patch = { status: "done", finished_at: at, error: null, steps, result: { ...facts, drawing_revision_id: target.id, candidate: true } };
      const { data: upd, error } = await tdb("drawing_render_jobs").update(patch).eq("id", job_id).eq("status", "running").select("*");
      if (error) return json({ error: error.message }, 400);
      if (!upd?.length) return json({ error: "Job is no longer running" }, 409);
      const [out] = await withRenderJobContext(tdb, upd);
      return json({ job: out });
    }

    // The same rule addDrawingRevision uses: letter = the one reserved at
    // request. An issue added meanwhile makes that letter a duplicate (or
    // below the current) and the insert is refused — the job fails with it.
    const r = await insertDrawingRevision(tdb, session, drawing, {
      revision: job.issue, storage_path, file_name,
      notes: `Rendered from CAD Rev ${rev?.revision ?? "?"} by drawset`,
      source_cad_file_id: job.cad_file_id,
      source_sha256: renderedFrom ?? stepFile?.sha256 ?? null,
      // The sha of the stored file: the stamped copy when the worker stamped, else the engine's PDF.
      pdf_sha256: sha256,
      // The pins (§3.4): which template version, which patch, which job, both
      // fingerprints. A released issue is immutable with them. Written by the
      // insert itself (step 7): the new row is never current without them.
      pins: {
        spec_version_id: job.spec_version_id ?? null, spec_patch_id: job.spec_patch_id ?? null, render_job_id: job.id,
        dimension_list_sha256: facts.dimension_list_sha256, geometry_sha256: facts.geometry_sha256,
      },
    });
    if ("error" in r) return await fail(r.error, steps);
    // A step left open on the issue before this one (proposed or rendered,
    // never Kept, never Discarded) is not this issue's: it is closed here, so
    // it neither reads as pending on the new issue nor is built on (liveHead
    // guards the read side as well).
    {
      let q = tdb("drawing_spec_patches").update({ status: "discarded" }).eq("drawing_id", drawing.id).in("status", ["proposed", "candidate"]);
      if (job.spec_patch_id) q = q.neq("id", job.spec_patch_id);
      await q;
    }
    // A carry row rendered into a new issue is the drawing's accepted patch now.
    if (job.spec_patch_id) {
      await closeJobPatch(tdb, job, "accepted");
      await tdb("drawings").update({ render_spec: job.spec, spec_patch_id: job.spec_patch_id }).eq("id", drawing.id);
    } else {
      await tdb("drawings").update({ render_spec: job.spec }).eq("id", drawing.id);
    }
    steps = setRenderStep(steps, "register", "passed", `Issue ${r.revision} · ${file_name}`, at, { drawing_revision_id: r.id });
    const patch = {
      status: "done", finished_at: at, error: null, steps,
      result: { ...facts, drawing_revision_id: r.id },
    };
    const { data: upd, error } = await tdb("drawing_render_jobs").update(patch).eq("id", job_id).eq("status", "running").select("*");
    if (error) return json({ error: error.message }, 400);
    if (!upd?.length) return json({ error: "Job is no longer running" }, 409);
    const [out] = await withRenderJobContext(tdb, upd);
    return json({ job: { ...out, ...r.audit } });
  }

  // --- the worker registers its spec catalogue (on start, every 10 min) -----
  // Since DYNAMIC_DRAWINGS §3.2 each spec comes with its parsed YAML body: a
  // body the portal has not seen becomes an immutable drawing_spec_versions
  // row (version = max + 1 per name) and the catalogue row points at it. The
  // catalogue delete rule is unchanged; versions are never deleted — a job is
  // handed a body, never a name, so a removed catalogue row orphans nothing.
  if (action === "registerDrawingSpecs") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const agent = String(body.agent ?? "").trim().slice(0, 200) || "drawing worker";
    if (!Array.isArray(body.specs)) return json({ error: "specs must be a list" }, 400);
    const at = new Date().toISOString();
    const rows: any[] = [];
    const seen = new Set<string>();
    const versions_added: string[] = [];
    // The sha of the body each file carried, so the worker knows whether its
    // file already matches the current version (DRAWING_DIALOGUE §5).
    const sent: Record<string, string> = {};
    // Rows the portal owns (a type's rule set, phase 6) are never written or
    // deleted by a worker's registration (DRAWING_TEMPLATES §10.2).
    const { data: ownedRows } = await tdb("drawing_render_specs").select("name").eq("portal_owned", true);
    const owned = new Set(((ownedRows || []) as any[]).map((r) => r.name));
    // One way in (DRAWING_TEMPLATES §5.5, decision 8): once the Base has a
    // version it is changed on Drawing Templates only. The Mac's file no longer
    // makes a Base version and never moves the Base pointer; the row stays (its
    // title and "last seen" are still the worker's) and the worker is told.
    const refused: { name: string; reason: string }[] = [];
    const keep: string[] = [];
    // The Base's row is the portal's once the Base has a version: this call
    // neither deletes it nor leaves it missing (registrationBaseGuard).
    const { data: baseCat } = await tdb("drawing_render_specs").select("name").eq("level", "base").maybeSingle();
    const baseName = baseCat?.name ?? BASE_SPEC_NAME;
    const { data: baseTopRows } = await tdb("drawing_spec_versions").select("id, version, body").eq("name", baseName)
      .order("version", { ascending: false }).limit(1);
    const baseTop = ((baseTopRows || []) as any[])[0] ?? null;
    const baseGuard = registrationBaseGuard({ baseName, baseHasVersions: !!baseTop, baseRowExists: !!baseCat });
    let baseRowThere = !!baseCat;
    // The Base's row made again from the stored versions, never from the Mac's body: one way in still holds.
    const restoreBaseRow = async (from: any): Promise<string | null> => {
      const { error } = await tdb("drawing_render_specs").insert({
        name: baseName, title: from?.title ?? baseTop?.body?.title ?? null, parts: from?.parts ?? null, part_numbers: from?.part_numbers ?? [],
        agent, updated_at: at, level: "base", template: true, portal_owned: false, current_version_id: baseTop.id,
      });
      // Another registration made it in the same moment: the row is there, which is all that was wanted.
      if (error && !/duplicate key|unique/i.test(error.message)) return error.message;
      baseRowThere = true;
      return null;
    };
    for (const s of body.specs) {
      const n = normaliseSpec(s);
      if (!n || seen.has(n.name)) continue;
      seen.add(n.name);
      // A name a part type's rule set already holds is the portal's: the Mac's file is not registered, and the worker is told.
      if (owned.has(n.name)) { refused.push({ name: n.name, reason: SPEC_NAME_TAKEN_REASON }); continue; }
      const { body: specBody, template, ...row } = n as any;
      // flat_panel is the Base; every other Mac spec is a legacy per-part spec.
      const level = n.name === baseName ? "base" : "legacy";
      const out: any = { ...row, agent, updated_at: at, level };
      if (template !== undefined) out.template = template === true;
      keep.push(n.name);
      if (level === "base") {
        if (baseRegistration({ level, hasVersions: !!baseTop }) === "closed") {
          if (specBody) sent[n.name] = await canonicalSha(specBody);
          refused.push({ name: n.name, reason: BASE_CLOSED_REASON });
          // Its own UPDATE, never the upsert below: the pointer is not among the columns written.
          const touch: any = { title: row.title ?? null, agent, updated_at: at };
          if (row.parts !== undefined) touch.parts = row.parts;
          if (row.part_numbers !== undefined) touch.part_numbers = row.part_numbers;
          const { data: touched, error: tErr } = await tdb("drawing_render_specs").update(touch).eq("name", n.name).select("name");
          if (tErr) return json({ error: tErr.message }, 400);
          // The row was lost (a registration before this guard, or another host): made again, pointing at the highest version.
          if (!((touched || []) as any[]).length) {
            const rErr = await restoreBaseRow(row);
            if (rErr) return json({ error: rErr }, 400);
          }
          continue;
        }
      }
      if (specBody) {
        const kind = template === true ? "template" : "part_spec";
        const body_sha256 = await canonicalSha(specBody);
        // Two versions may hold one content since 0073 (a Restore): the newest of them is the one a known body means.
        const known = async () => {
          const { data: rows } = await tdb("drawing_spec_versions").select("id, version").eq("name", n.name).eq("body_sha256", body_sha256)
            .order("version", { ascending: false }).limit(1);
          return ((rows || []) as any[])[0] ?? null;
        };
        let have: any = await known();
        if (!have) {
          const { data: latest } = await tdb("drawing_spec_versions").select("version").eq("name", n.name).order("version", { ascending: false }).limit(1);
          const version = (Number((latest || [])[0]?.version) || 0) + 1;
          const { data: ins, error: vErr } = await tdb("drawing_spec_versions").insert({
            name: n.name, version, kind, body: specBody, body_sha256, registered_by: agent,
          }).select("id, version").maybeSingle();
          if (vErr) {
            // Two workers registering the same body at once: the unique key
            // holds; the row the other one made is the one to point at.
            if (!/duplicate key|unique/i.test(vErr.message)) return json({ error: vErr.message }, 400);
            have = await known();
          } else {
            have = ins;
            versions_added.push(`${n.name} v${version}`);
          }
        }
        sent[n.name] = body_sha256;
        if (have) {
          // A body the portal already holds never moves the pointer BACK: a
          // version promoted from a drawing (origin portal) stays current until
          // the worker's mirror has caught the file up (DRAWING_DIALOGUE §5).
          // An unknown body is a hand edit on the Mac and became max + 1 above.
          const { data: newest } = await tdb("drawing_spec_versions").select("id, version").eq("name", n.name).order("version", { ascending: false }).limit(1);
          const top = (newest || [])[0];
          out.current_version_id = top && Number(top.version) > Number(have.version) ? top.id : have.id;
        }
      }
      rows.push(out);
    }
    if (rows.length) {
      const { error } = await tdb("drawing_render_specs").upsert(rows, { onConflict: "organization_id,name" });
      if (error) return json({ error: error.message }, 400);
    }
    // A closed Base the worker did not name at all and whose row is gone: made again here too.
    if (baseGuard.recreate && !baseRowThere) {
      const rErr = await restoreBaseRow(null);
      if (rErr) return json({ error: rErr }, 400);
    }
    // Specs no longer in the worker's list are gone for this org: legacy per-part
    // specs only. A type's row is the portal's, and so is the Base's once it has a version.
    let dq = tdb("drawing_render_specs").delete().eq("portal_owned", false);
    for (const spared of baseGuard.spare) dq = dq.neq("name", spared);
    // `keep` is every name the worker sent, the closed Base included: it is not in `rows` and must not be deleted.
    if (keep.length) dq = dq.not("name", "in", `(${keep.map((name) => `"${name.replace(/"/g, "")}"`).join(",")})`);
    const { data: removed, error: dErr } = await dq.select("name");
    if (dErr) return json({ error: dErr.message }, 400);
    const specs = await listSpecsWithVersions(tdb);
    return json({
      ok: true, specs, last_seen: specsLastSeen(specs), removed: (removed || []).map((r: any) => r.name), versions_added,
      sent, refused, templates: await templateList(tdb),
    });
  }

  // --- the modal's spec list ------------------------------------------------
  if (action === "listDrawingSpecs") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const specs = await listSpecsWithVersions(tdb);
    return json({ specs, last_seen: specsLastSeen(specs) });
  }

  // --- what governs one drawing: template version, accepted patch, chain -----
  if (action === "getDrawingSpec") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const drawing_id = String(body.drawing_id ?? "").trim();
    if (!drawing_id) return json({ error: "drawing_id required" }, 400);
    const { data: drawing } = await tdb("drawings").select("id, drawing_number, title, render_spec, current_revision_id, spec_patch_id")
      .eq("id", drawing_id).maybeSingle();
    if (!drawing) return json({ error: "Drawing not found" }, 404);
    const patches = await loadSpecPatches(tdb, drawing_id);
    const accepted = patches.find((p) => p.id === drawing.spec_patch_id) || null;
    // `latest` keeps its meaning (the highest seq of any status): pages and
    // parent_seq read it. `head` is what the next change builds on, `pinned`
    // is On: what the drawing's file is made with (DRAWING_TEMPLATES §7).
    const latest = chainTail(patches);
    const { on: pinned, revision: onRevision } = await resolveDrawingOn(tdb, drawing, patches);
    // The live head of the CURRENT issue: a step left open on an earlier issue is not it.
    const head = liveHead(patches, { accepted, since: onRevision?.created_at ?? null });
    const pendingId = pendingVersionId({ head, on: pinned?.id ?? null });
    const pendingVersion = pendingId ? await loadSpecVersion(tdb, pendingId) : null;
    // The body's own keys (never views or sheets: derived per part).
    const templateBodyKeys = (v: any) => {
      const out: Record<string, unknown> = {};
      for (const k of TEMPLATE_KEYS as readonly string[]) if (v?.body && v.body[k] !== undefined) out[k] = v.body[k];
      return out;
    };
    let template: any = null;
    if (pinned) {
      const { data: cat } = await tdb("drawing_render_specs").select("name, current_version_id, template").eq("name", pinned.name).maybeSingle();
      const currentVersion = cat?.current_version_id ? await loadSpecVersion(tdb, cat.current_version_id) : null;
      const bodyKeys = templateBodyKeys(pinned);
      template = {
        name: pinned.name, version: pinned.version, kind: pinned.kind, body_sha256: pinned.body_sha256, spec_version_id: pinned.id,
        origin: pinned.origin ?? "mac", note: pinned.note ?? null, parent_version_id: pinned.parent_version_id ?? null,
        current_version: currentVersion?.version ?? null, current_version_id: currentVersion?.id ?? null,
        current_origin: currentVersion?.origin ?? null,
        drift: !!currentVersion && currentVersion.id !== pinned.id,
        registered: !!cat,
        // The body's own keys (never views or sheets: derived per part) and
        // how many drawings sit on each version (DRAWING_DIALOGUE §5, §6).
        body: bodyKeys,
        on_versions: pinned.kind === "template" ? await drawingsPerVersion(tdb, pinned.name) : {},
      };
    }
    const issueJob = await currentIssueRenderJob(tdb, drawing);
    const patchOut = (p: any) => p ? ({
      patch_id: p.id, seq: p.seq, patch: p.patch, patch_sha256: p.patch_sha256, status: p.status, origin: p.origin, job_id: p.job_id,
      spec_version_id: p.spec_version_id,
    }) : null;
    // Ask (ASK_THREAD §4.1 rule 6, §5.3): whether Template can execute, on the version the
    // live head resolves to; the open thread as the comparison finds it; the last closed one.
    // Read only: a thread found moved is reported closed, and nothing is written.
    const headVid = headVersionId({ head, on: pinned?.id ?? null });
    const headVersion = !headVid ? null : pinned?.id === headVid ? pinned : pendingVersion?.id === headVid ? pendingVersion : await loadSpecVersion(tdb, headVid);
    let template_scope: any = templateScopeGate({ version: null });
    let headBaseBody: any = null;
    if (headVersion) {
      const [{ data: hvPin }, { data: hvCat }] = await Promise.all([
        tdb("drawing_spec_versions").select("id, base_version_id").eq("id", headVersion.id).maybeSingle(),
        tdb("drawing_render_specs").select("name, level, portal_owned").eq("name", headVersion.name).maybeSingle(),
      ]);
      template_scope = templateScopeGate({ version: { name: headVersion.name, kind: headVersion.kind, base_version_id: hvPin?.base_version_id ?? null }, catalogue: hvCat ?? null });
      if (hvPin?.base_version_id) headBaseBody = (await loadSpecVersion(tdb, hvPin.base_version_id))?.body ?? null;
    }
    // Honesty (DRAWING_CONTROLS §5 step 2): what the live head's snapshot carries that
    // draws nothing on this drawing. Read only: a stored op is flagged, never refused or removed.
    const viewCtx = viewContext({ version: headVersion, baseBody: headBaseBody, patch: head?.patch ?? null, job: issueJob, dims: needsRenderFacts(head?.patch) ? await readJobDimensions(issueJob?.result) : null });
    const honesty = {
      panel: viewCtx.panel, composed: viewCtx.composed, composed_from: viewCtx.composed_from,
      inert: inertInPatch(head?.patch ?? null, viewCtx),
    };
    // Each history row's ops judged against the drawing as it stands NOW (not as it was then).
    const inertOps = (ops: any) => (Array.isArray(ops) ? ops : []).map((op: any, index: number) => ({ index, why: inertOp(op, viewCtx) })).filter((x: any) => x.why);
    const askNow = Date.now();
    const open = await readOpenAskThread(tdb, drawing, patches, { head, tail: latest, on: pinned, revision: onRevision }, askNow);
    const lastClosed = (await closedAskThreads(tdb, drawing.id, 1))[0] ?? null;
    let thread_last: any = null;
    if (open?.moved) {
      const m = askThreadSummary(open.first, open.turns, patches, askNow, open.moved.reason, open.moved.words);
      thread_last = { id: m.id, closed: m.closed, moved: m.moved, closed_at: null, request: m.request, step_seq: m.step_seq };
    } else if (lastClosed) {
      const m = askThreadSummary(lastClosed, await loadAskTurns(tdb, lastClosed), patches, askNow);
      thread_last = { id: m.id, closed: m.closed, moved: m.moved, closed_at: m.closed_at, request: m.request, step_seq: m.step_seq };
    }
    const { count: closedCount } = await tdb("drawing_spec_turns").select("id", { count: "exact", head: true })
      .eq("thread_key", threadKey(drawing.id)).eq("thread_seq", 1).not("thread_closed_at", "is", null).neq("thread_closed_reason", "legacy");
    // Phase 8 (S10, S11, S13): where the drawing stands, the Spec group's facts and where a Template step goes.
    const p8 = await specGroupFacts(tdb, drawing.id, { headVersion, issueJob, head, patches });
    // Step 7: whether the current draft could be released as drawn — from its render_job_id, not issueJob.
    let release_layout: any = null;
    if (drawing.current_revision_id) {
      const { data: cur } = await tdb("drawing_revisions").select("id, revision, status").eq("id", drawing.current_revision_id).maybeSingle();
      if (cur && cur.status === "draft") {
        const g = await releaseLayoutGate(tdb, cur.id, cur.revision ?? null);
        if (!g.skip) release_layout = { state: g.state, refusal: g.error ?? null, lines: g.lines ?? [], more: g.more ?? 0 };
      }
    }
    return json({
      drawing: { id: drawing.id, drawing_number: drawing.drawing_number, title: drawing.title, render_spec: drawing.render_spec ?? null },
      template,
      on: pinned ? { spec_version_id: pinned.id, name: pinned.name, version: pinned.version } : null,
      // The body the live head is based on, when that is not On's (an open
      // carry after a Promote or a Rebase): what the page's forms read their
      // current values from — the next change builds on it. Null: the head is on On.
      head_template: pendingVersion ? {
        name: pendingVersion.name, version: pendingVersion.version, spec_version_id: pendingVersion.id,
        body: templateBodyKeys(pendingVersion),
      } : null,
      head: patchOut(head),
      pending: pendingId ? { spec_version_id: pendingId, name: pendingVersion?.name ?? null, version: pendingVersion?.version ?? null } : null,
      patch: patchOut(accepted),
      latest: patchOut(latest),
      open: patches.filter((p) => p.status === "proposed" || p.status === "candidate").map(patchOut),
      history: patches.map((p) => {
        const inert = inertOps(p.operations);
        return {
          patch_id: p.id, seq: p.seq, origin: p.origin, status: p.status, operations: p.operations, patch_sha256: p.patch_sha256,
          spec_version_id: p.spec_version_id, created_by: p.created_by, created_at: p.created_at, job_id: p.job_id, turn_id: p.turn_id,
          // A dialogue step's confirmed request: the History line's hover (ASK_THREAD §5.4).
          prompt: p.origin === "dialogue" ? (p.prompt ?? null) : null,
          // Only when non-empty: [{ index, why }], positions in operations that draw nothing now.
          ...(inert.length ? { inert } : {}),
        };
      }),
      issue_job: issueJob ? { id: issueJob.id, issue: issueJob.issue, status: issueJob.status, result: issueJob.result ?? null } : null,
      artifacts: specArtifactUrls(issueJob?.result ? await signRenderArtifacts(issueJob.result) : null),
      template_scope,
      honesty,
      part_type: p8.part_type, template_state: p8.template_state, base: p8.base, own_settings: p8.own_settings,
      scope_gate: p8.scope_gate, rule_names: p8.rule_names,
      thread: open?.view ?? null,
      thread_last,
      threads_closed: (Number(closedCount) || 0) + (open?.moved ? 1 : 0),
      release_layout,
    });
  }

  // --- ops in, snapshot out: one new patch row on the drawing's chain -------
  if (action === "applyDrawingSpecOps") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const drawing_id = String(body.drawing_id ?? "").trim();
    const ops = Array.isArray(body.ops) ? body.ops : null;
    const origin = String(body.origin ?? "click").trim();
    const turn_id = String(body.turn_id ?? "").trim() || null;
    if (!drawing_id || !ops) return json({ error: "drawing_id and ops[] required" }, 400);
    if (!SPEC_PATCH_ORIGINS.includes(origin)) return json({ error: `origin must be one of: ${SPEC_PATCH_ORIGINS.join(", ")}` }, 400);
    if (!ops.length) return json({ error: "ops is empty" }, 400);
    if (ops.length > 200) return json({ error: "at most 200 ops per step" }, 400);
    const { data: drawing } = await tdb("drawings").select("id, drawing_number, title, render_spec, current_revision_id, spec_patch_id")
      .eq("id", drawing_id).maybeSingle();
    if (!drawing) return json({ error: "Drawing not found" }, 404);
    // A released issue is immutable with its pins (§3.4): the next letter is
    // where an edit goes, and "New issue from CAD" carries the accepted patch.
    if (drawing.current_revision_id) {
      const { data: cur } = await tdb("drawing_revisions").select("id, revision, status").eq("id", drawing.current_revision_id).maybeSingle();
      if (cur && (cur.status || "draft") !== "draft") return json({ error: `Issue ${cur.revision} is ${cur.status}; render the next letter from CAD and edit that` }, 409);
    }
    // A turn of an Ask thread (ASK_THREAD §5.3): the confirmed request, the thread's
    // checks, and the stored answer. No turn, an unknown one or a legacy one: today's path.
    const th = turn_id ? await loadAskThread(tdb, turn_id, threadKey(drawing_id)) : null;
    let request: string | null = null;
    if (th) {
      request = String(body.request ?? "").replace(/\s+/g, " ").trim();
      if (!request || request.length > ASK_LIMITS.request_line) return json({ error: ASK_SENTENCES.request_required }, 400);
      const nowMs = Date.now();
      await markAskDead(tdb, th, nowMs);
      const refused = await askThreadRefusal(tdb, th, drawing_id, nowMs, turn_id, body.after_turn_id != null && body.after_turn_id !== "" ? String(body.after_turn_id) : null);
      if (refused) return refused;
    }

    // The validator admits; nothing outside the vocabulary gets a row.
    const checked = validateOps(ops);
    const rejected: any[] = [...(checked.rejected || [])];
    if (!checked.ok.length) return json({ error: "no operation was admitted", rejected }, 400);

    // Linear chain: the caller names the seq it built on; a stale parent is a
    // second engineer on the same draft, not something to merge silently.
    const patches = await loadSpecPatches(tdb, drawing_id);
    // The seq numbers and the guard read the chain's tail (any status: seq is
    // unique per drawing); the step itself builds on the LIVE head, so a
    // discarded or failed row is never built on (DRAWING_TEMPLATES §7).
    const tail = chainTail(patches);
    const latestSeq = tail ? Number(tail.seq) : 0;
    // Required, never defaulted: a caller that omits it would always append to
    // the head and the 409 below would guard nothing (§5.1).
    if (body.parent_seq == null || body.parent_seq === "") {
      return json({ error: "parent_seq required: the seq this step builds on (0 when the drawing has no patch yet)", latest_seq: latestSeq }, 400);
    }
    const parent_seq = Number(body.parent_seq);
    if (!Number.isInteger(parent_seq) || parent_seq !== latestSeq) {
      return json({ error: `parent_seq ${body.parent_seq} is not the latest (${latestSeq}); reload the drawing`, latest_seq: latestSeq }, 409);
    }
    const live = await resolveLiveHead(tdb, drawing, patches);
    let { head, version } = live;
    if (!version) return json({ error: "The drawing has no governed spec yet; render an issue from a registered template first" }, 400);
    // The thread: the state has not moved; only operations of the answer named; a
    // Template answer's promotable operation is a Promote; the step is not rendering.
    // Everything that can refuse comes before anything is discarded (§5.3).
    let step: any = null;
    if (th) {
      const moved = await askMovedRefusal(tdb, th, drawing, live, patches);
      if (moved) return moved;
      const stored: any[] = Array.isArray(th.turn.proposal?.operations) ? th.turn.proposal.operations : [];
      const sub: any = opsSubset(ops, stored);
      if (!sub.ok) return json({ error: ASK_SENTENCES.not_in_answer, rejected: notInAnswer(ops, sub.bad) }, 400);
      if (th.turn.scope === "template" && sub.positions.some((i: number) => stored[i]?.promotable === true)) return json({ error: ASK_SENTENCES.is_promote }, 400);
      step = threadStep(th.first, th.turns, patches);
      if (step && await askStepRendering(tdb, session, step)) return json({ error: ASK_SENTENCES.rendering }, 409);
      // A new step replaces the thread's step: it stands on that step's parent, the base's live head.
      if (step) {
        head = patches.find((p) => p.id === step.parent_id) ?? null;
        version = (await loadSpecVersion(tdb, headVersionId({ head, on: live.on?.id ?? null }))) ?? version;
      }
    }
    // What the drawing is (a panel or a door; composed under a type's rules or not)
    // refuses a NEW op that would draw nothing here (DRAWING_CONTROLS §5 step 2).
    // Stored ops are not judged here: applySpecOps validates only these new ones.
    const issueJob = await currentIssueRenderJob(tdb, drawing);
    const typeBase = await typeVersionBase(tdb, version);
    const viewCtx = viewContext({ version, baseBody: typeBase?.body ?? null, patch: head?.patch ?? null, job: issueJob, dims: needsRenderFacts(checked.ok) ? await readJobDimensions(issueJob?.result) : null });
    const admittedOps: any[] = [];
    for (const op of checked.ok) {
      const cr = contextRefusal(op, viewCtx);
      if (cr) rejected.push({ op, reason: cr.reason }); else admittedOps.push(op);
    }
    if (!admittedOps.length) return json({ error: th ? ASK_SENTENCES.rejected : "no operation was admitted", rejected }, 400);
    const basePatch = head ? head.patch : emptyPatch({ name: version.name, version: version.version });
    const applied = applySpecOps(basePatch, admittedOps);
    for (const r of applied.rejected || []) rejected.push(r);
    // On a thread the record is exactly what the patch contains: a rejection writes nothing.
    if (th && rejected.length) return json({ error: ASK_SENTENCES.rejected, rejected }, 400);
    if (th && step) {
      const gone = await discardThreadStep(tdb, step);
      if (gone) return json({ error: gone }, 409);
    }
    const patch = applied.patch;
    const patch_sha256 = await canonicalSha(patch);
    const { data: row, error } = await tdb("drawing_spec_patches").insert({
      drawing_id, seq: latestSeq + 1, parent_id: head?.id ?? null, spec_version_id: version.id,
      patch, patch_sha256, operations: admittedOps, origin, turn_id,
      // On a thread: the confirmed request, and the answer and marks as stored on the turn.
      prompt: th ? request : body.prompt != null ? String(body.prompt).slice(0, 4000) : null,
      selection: th ? th.turn.selection ?? null : body.selection && typeof body.selection === "object" ? body.selection : null,
      proposal: th ? th.turn.proposal ?? null : body.proposal && typeof body.proposal === "object" ? body.proposal : null,
      status: "proposed", created_by: session.uid || null,
    }).select(SPEC_PATCH_FIELDS).maybeSingle();
    if (error) {
      if (/duplicate key|unique/i.test(error.message)) return json({ error: `seq ${latestSeq + 1} was taken meanwhile; reload the drawing`, latest_seq: latestSeq }, 409);
      return json({ error: error.message }, 400);
    }
    // A dialogue turn whose ops were applied is accepted (DRAWING_DIALOGUE §6).
    if (turn_id) await tdb("drawing_spec_turns").update({ accepted: true }).eq("id", turn_id).eq("drawing_id", drawing_id);
    // The step noted on the thread; a missed note is adopted by the next comparison (§3.3).
    if (th && row?.id) await tdb("drawing_spec_turns").update({ thread_step_id: row.id }).eq("id", th.first.id).eq("thread_key", th.key);
    // The blast radius before the 20 s job: the rows of the current issue's
    // dimension list these ops would change.
    const dims = issueJob?.result?.artifacts?.dimensions ? await loadJobDimensions(issueJob.result) : [];
    const touched = dims.length ? touchedEntities(admittedOps, dims) : [];
    return json({
      patch_id: row?.id, seq: row?.seq, patch, patch_sha256, rejected, touched, base: { name: version.name, version: version.version },
      ...(th ? { thread: { id: th.first.id, step: { patch_id: row?.id ?? null, seq: row?.seq ?? null } } } : {}),
    });
  }

  // --- Promote: a template-scope turn writes a NEW template version and carries
  // this drawing onto it (docs/DRAWING_DIALOGUE.md §5). Only the body's own
  // keys change (promoteTemplate); the drawing's patch loses what the body now
  // carries (stripPromoted) and gains the ops below the template ceiling; the
  // new seq is a `carry` row on the new base, rendered and kept like any
  // other step. No other drawing moves: each shows "vN available · Rebase".
  if (action === "promoteDrawingSpecOps") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const drawing_id = String(body.drawing_id ?? "").trim();
    const ops = Array.isArray(body.ops) ? body.ops : null;
    const turn_id = String(body.turn_id ?? "").trim() || null;
    let note = body.note != null ? String(body.note).slice(0, 400) : null;
    if (!drawing_id || !ops) return json({ error: "drawing_id and ops[] required" }, 400);
    if (!ops.length) return json({ error: "ops is empty" }, 400);
    if (ops.length > 200) return json({ error: "at most 200 ops per step" }, 400);
    const { data: drawing } = await tdb("drawings").select("id, drawing_number, title, render_spec, current_revision_id, spec_patch_id")
      .eq("id", drawing_id).maybeSingle();
    if (!drawing) return json({ error: "Drawing not found" }, 404);
    if (drawing.current_revision_id) {
      const { data: rev } = await tdb("drawing_revisions").select("id, revision, status").eq("id", drawing.current_revision_id).maybeSingle();
      if (rev && (rev.status || "draft") !== "draft") return json({ error: `Issue ${rev.revision} is ${rev.status}; render the next letter before changing the template from it` }, 409);
    }
    // A turn of an Ask thread (ASK_THREAD §5.3): Apply's checks, and the turn must be Template's.
    const th = turn_id ? await loadAskThread(tdb, turn_id, threadKey(drawing_id)) : null;
    let request: string | null = null;
    if (th) {
      request = String(body.request ?? "").replace(/\s+/g, " ").trim();
      if (!request || request.length > ASK_LIMITS.request_line) return json({ error: ASK_SENTENCES.request_required }, 400);
      const nowMs = Date.now();
      await markAskDead(tdb, th, nowMs);
      const refused = await askThreadRefusal(tdb, th, drawing_id, nowMs, turn_id, body.after_turn_id != null && body.after_turn_id !== "" ? String(body.after_turn_id) : null);
      if (refused) return refused;
      note = request;
    }
    const patches = await loadSpecPatches(tdb, drawing_id);
    const tail = chainTail(patches);
    const latestSeq = tail ? Number(tail.seq) : 0;
    if (body.parent_seq == null || body.parent_seq === "") {
      return json({ error: "parent_seq required: the seq this step builds on (0 when the drawing has no patch yet)", latest_seq: latestSeq }, 400);
    }
    const parent_seq = Number(body.parent_seq);
    if (!Number.isInteger(parent_seq) || parent_seq !== latestSeq) {
      return json({ error: `parent_seq ${body.parent_seq} is not the latest (${latestSeq}); reload the drawing`, latest_seq: latestSeq }, 409);
    }
    // The version promoted from and the patch carried are the LIVE head's (§7).
    const live = await resolveLiveHead(tdb, drawing, patches);
    let { head, version } = live;
    if (!version) return json({ error: "The drawing has no governed spec yet; render an issue from a registered template first" }, 400);
    // The thread: not moved, a Template answer, only its operations. With a step, every
    // refusal below is worked out on the step's parent and its version (§5.3).
    let step: any = null;
    if (th) {
      const moved = await askMovedRefusal(tdb, th, drawing, live, patches);
      if (moved) return moved;
      if (th.turn.scope !== "template") return json({ error: ASK_SENTENCES.not_template }, 400);
      const sub: any = opsSubset(ops, Array.isArray(th.turn.proposal?.operations) ? th.turn.proposal.operations : []);
      if (!sub.ok) return json({ error: ASK_SENTENCES.not_in_answer, rejected: notInAnswer(ops, sub.bad) }, 400);
      step = threadStep(th.first, th.turns, patches);
      if (step) {
        head = patches.find((p) => p.id === step.parent_id) ?? null;
        version = (await loadSpecVersion(tdb, headVersionId({ head, on: live.on?.id ?? null }))) ?? version;
      }
    }
    if (version.kind !== "template") return json({ error: `${version.name} is a per-part spec, not a template; migrate the drawing to flat_panel first` }, 400);
    const pro = promoteTemplate(version.body, ops);
    const rejected: any[] = [...(pro.rejected || [])];
    if (!pro.promoted.length) return json({ error: "no operation is template-level; nothing to promote", rejected, kept: pro.kept }, 400);
    // One way in (DRAWING_TEMPLATES §5.5, decision 8): the Base is changed on
    // Drawing Templates, through a preview, and no other way. Answered before
    // any version, pointer or patch row is written.
    // The same holds for a part type's rule set: its versions are made by Save,
    // after a preview, pinned to a Base version; never from a drawing. Neither
    // answer leans on the catalogue row being there.
    // One gate with the Send and getDrawingSpec (render-job-core templateScopeGate, ASK_THREAD §4.1 rule 6).
    const { data: promoCat } = await tdb("drawing_render_specs").select("name, level, portal_owned").eq("name", version.name).maybeSingle();
    const { data: promoPin } = await tdb("drawing_spec_versions").select("id, base_version_id").eq("id", version.id).maybeSingle();
    const gate = templateScopeGate({ version: { name: version.name, kind: version.kind, base_version_id: promoPin?.base_version_id ?? null }, catalogue: promoCat ?? null });
    // Phase 8 (S11, §3.4): on a typed drawing the Base or its type governs, a Template step goes To sandbox of that type.
    if (body.to === "sandbox") return await promoteToSandboxAt(tdb, session, { drawing, version, promoted: pro.promoted, kept: pro.kept, rejected: pro.rejected, selection: body.selection, catalogue: promoCat, pin: promoPin });
    if (!gate.open) return json({ error: gate.reason, page: "drawing_templates" }, gate.code === "per_part" ? 400 : 409);
    // The drawing-level ops ride on the carry row as NEW ops: the same context
    // refusal as applyDrawingSpecOps (DRAWING_CONTROLS §5 step 2), worked out on
    // the version promoted from, before any version or patch row is written.
    const issueJob = await currentIssueRenderJob(tdb, drawing);
    const promoTypeBase = await typeVersionBase(tdb, version);
    const promoCtx = viewContext({ version, baseBody: promoTypeBase?.body ?? null, patch: head?.patch ?? null, job: issueJob, dims: needsRenderFacts(pro.kept) ? await readJobDimensions(issueJob?.result) : null });
    const kept: any[] = [];
    for (const op of pro.kept) {
      const cr = contextRefusal(op, promoCtx);
      if (cr) rejected.push({ op, reason: cr.reason }); else kept.push(op);
    }
    if (th && step) {
      if (await askStepRendering(tdb, session, step)) return json({ error: ASK_SENTENCES.rendering }, 409);
      const gone = await discardThreadStep(tdb, step);
      if (gone) return json({ error: gone }, 409);
    }
    const body_sha256 = await canonicalSha(pro.body);
    // The same body under the same name is found again, newest first (two versions may hold one content since 0073).
    const knownVersion = async () => {
      const { data: rows } = await tdb("drawing_spec_versions").select(SPEC_VERSION_FIELDS).eq("name", version.name).eq("body_sha256", body_sha256)
        .order("version", { ascending: false }).limit(1);
      return ((rows || []) as any[])[0] ?? null;
    };
    let have: any = await knownVersion();
    if (!have) {
      const { data: newest } = await tdb("drawing_spec_versions").select("version").eq("name", version.name).order("version", { ascending: false }).limit(1);
      const nextVersion = (Number((newest || [])[0]?.version) || 0) + 1;
      const { data: ins, error: vErr } = await tdb("drawing_spec_versions").insert({
        name: version.name, version: nextVersion, kind: "template", body: pro.body, body_sha256,
        registered_by: session.email || session.uid || "portal", origin: "portal", author_user_id: session.uid || null,
        parent_version_id: version.id, promoted_from_drawing_id: drawing_id, note,
      }).select(SPEC_VERSION_FIELDS).maybeSingle();
      if (vErr) {
        if (!/duplicate key|unique/i.test(vErr.message)) return json({ error: vErr.message }, 400);
        have = await knownVersion();
      } else have = ins;
    }
    if (!have) return json({ error: "The new version could not be written" }, 400);
    // The catalogue points at what is current; the worker mirrors it (§5).
    await tdb("drawing_render_specs").update({ current_version_id: have.id, template: true }).eq("name", version.name);
    // This drawing onto the new base: the accepted-or-latest patch minus what
    // the body now says, plus the ops below the template ceiling.
    const basePatch = head ? head.patch : emptyPatch({ name: version.name, version: version.version });
    const stripped = stripPromoted(basePatch, pro.promoted);
    const applied = kept.length ? applySpecOps(stripped, kept) : { patch: stripped, rejected: [] };
    for (const r of applied.rejected || []) rejected.push(r);
    const patch = { ...applied.patch, base: { name: version.name, version: have.version } };
    const patch_sha256 = await canonicalSha(patch);
    const operations = [...pro.promoted.map((o: any) => ({ ...o, promoted_to: `${version.name} v${have.version}` })), ...kept];
    const { data: row, error } = await tdb("drawing_spec_patches").insert({
      drawing_id, seq: latestSeq + 1, parent_id: head?.id ?? null, spec_version_id: have.id,
      patch, patch_sha256, operations, origin: "carry", turn_id,
      prompt: th ? request : body.prompt != null ? String(body.prompt).slice(0, 4000) : note,
      selection: th ? th.turn.selection ?? null : body.selection && typeof body.selection === "object" ? body.selection : null,
      proposal: th ? th.turn.proposal ?? null : body.proposal && typeof body.proposal === "object" ? body.proposal : null,
      status: "proposed", created_by: session.uid || null,
    }).select(SPEC_PATCH_FIELDS).maybeSingle();
    if (error) {
      if (/duplicate key|unique/i.test(error.message)) return json({ error: `seq ${latestSeq + 1} was taken meanwhile; reload the drawing`, latest_seq: latestSeq }, 409);
      return json({ error: error.message }, 400);
    }
    if (turn_id) await tdb("drawing_spec_turns").update({ accepted: true }).eq("id", turn_id).eq("drawing_id", drawing_id);
    // A Promote that succeeds closes the thread as applied, on its carry row (§5.3).
    if (th && row?.id) await closeAskThread(tdb, th, "applied", null, { thread_step_id: row.id });
    try {
      await db.from("platform_audit").insert({
        actor_user_id: session.uid ?? null, actor_email: session.email ?? null,
        action: "drawing_template_promoted", target_organization_id: (session.org as string) || RUSHROOM_ORG_ID,
        detail: { name: version.name, from_version: version.version, to_version: have.version, version_id: have.id, drawing_id, drawing_number: drawing.drawing_number, ops: pro.promoted, note },
      });
    } catch { /* the version row and the patch row are the record */ }
    const dims = issueJob?.result?.artifacts?.dimensions ? await loadJobDimensions(issueJob.result) : [];
    const touched = dims.length ? touchedEntities([...pro.promoted, ...kept], dims) : [];
    return json({
      version: { id: have.id, name: have.name, version: have.version, body_sha256: have.body_sha256, origin: have.origin ?? "portal" },
      previous_version: version.version,
      patch_id: row?.id, seq: row?.seq, patch, patch_sha256, promoted: pro.promoted, kept, rejected, touched,
      base: { name: version.name, version: have.version },
      ...(th ? { thread: { id: th.first.id, step: { patch_id: row?.id ?? null, seq: row?.seq ?? null }, closed: "applied" } } : {}),
    });
  }

  // --- Rebase: the drawing moves to the template's CURRENT version by an
  // explicit act (DYNAMIC_DRAWINGS §3.2, §6; Phase 6): a `carry` row with the
  // latest snapshot on the new base, rendered as a candidate and diffed like
  // any other step. A new template version never moves a drawing by itself.
  if (action === "rebaseDrawingSpec") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const drawing_id = String(body.drawing_id ?? "").trim();
    if (!drawing_id) return json({ error: "drawing_id required" }, 400);
    const { data: drawing } = await tdb("drawings").select("id, drawing_number, title, render_spec, current_revision_id, spec_patch_id")
      .eq("id", drawing_id).maybeSingle();
    if (!drawing) return json({ error: "Drawing not found" }, 404);
    if (drawing.current_revision_id) {
      const { data: cur } = await tdb("drawing_revisions").select("id, revision, status").eq("id", drawing.current_revision_id).maybeSingle();
      if (cur && (cur.status || "draft") !== "draft") return json({ error: `Issue ${cur.revision} is ${cur.status}; New issue from CAD renders the next letter on the current template` }, 409);
    }
    const patches = await loadSpecPatches(tdb, drawing_id);
    const tail = chainTail(patches);
    const latestSeq = tail ? Number(tail.seq) : 0;
    if (body.parent_seq == null || body.parent_seq === "") {
      return json({ error: "parent_seq required: the seq this step builds on (0 when the drawing has no patch yet)", latest_seq: latestSeq }, 400);
    }
    const parent_seq = Number(body.parent_seq);
    if (!Number.isInteger(parent_seq) || parent_seq !== latestSeq) {
      return json({ error: `parent_seq ${body.parent_seq} is not the latest (${latestSeq}); reload the drawing`, latest_seq: latestSeq }, 409);
    }
    // From the LIVE head's version (§7): a discarded carry no longer reads as
    // "already on the current version". The target rule is unchanged (by name).
    const { head, version: pinned } = await resolveLiveHead(tdb, drawing, patches);
    if (!pinned) return json({ error: "The drawing has no governed spec yet; render an issue from a registered template first" }, 400);
    // Phase 8 (S1, S2): the target is the part's type's current version, else the Base's
    // (rebaseTarget); across names the carry loses what the type now says. A per-part spec
    // keeps the by-name rule below and never moves to a type (R6).
    const st = await loadTemplateState(tdb, drawing_id);
    if (st?.state?.on) {
      if (st.state.rebase_blocked === "job open" || st.state.refusal || st.state.candidate || (!st.state.target && st.state.state !== "per_part")) {
        const refused = rebaseRefusal(st);
        if (refused) return json({ error: refused.error }, refused.status);
      }
      if (st.state.across && st.target) {
        const carry = await writeRebaseCarry(tdb, session, drawing, { target: st.target, sides: await drawingSides(tdb, { ...drawing, owner_component_id: st.drawing.owner_component_id }) });
        if ("error" in carry) return json({ error: carry.error, ...(carry.latest_seq != null ? { latest_seq: carry.latest_seq } : {}) }, carry.status);
        return json({
          patch_id: carry.row?.id, seq: carry.row?.seq, patch: carry.patch, patch_sha256: carry.patch_sha256,
          from: { name: pinned.name, version: pinned.version, id: pinned.id, label: st.state.on.label },
          to: { name: st.target.name, version: st.target.version, id: st.target.id, origin: "portal", label: st.state.target?.label ?? null },
          base: { name: st.target.name, version: st.target.version }, across: true, stripped: carry.stripped,
        });
      }
    }
    const { data: cat } = await tdb("drawing_render_specs").select("name, current_version_id").eq("name", pinned.name).maybeSingle();
    const target = cat?.current_version_id ? await loadSpecVersion(tdb, cat.current_version_id) : null;
    if (!target) return json({ error: `${pinned.name} has no current version registered` }, 400);
    if (target.id === pinned.id) return json({ error: `${pinned.name} v${pinned.version} is the current version; nothing to rebase onto` }, 409);
    const base = head ? head.patch : emptyPatch(null);
    const patch = { ...(base || emptyPatch(null)), v: 1, base: { name: target.name, version: target.version } };
    const patch_sha256 = await canonicalSha(patch);
    const { data: row, error } = await tdb("drawing_spec_patches").insert({
      drawing_id, seq: latestSeq + 1, parent_id: head?.id ?? null, spec_version_id: target.id,
      patch, patch_sha256, operations: [], origin: "carry",
      prompt: `rebase ${pinned.name} v${pinned.version} → v${target.version}`,
      status: "proposed", created_by: session.uid || null,
    }).select(SPEC_PATCH_FIELDS).maybeSingle();
    if (error) {
      if (/duplicate key|unique/i.test(error.message)) return json({ error: `seq ${latestSeq + 1} was taken meanwhile; reload the drawing`, latest_seq: latestSeq }, 409);
      return json({ error: error.message }, 400);
    }
    return json({
      patch_id: row?.id, seq: row?.seq, patch, patch_sha256,
      from: { name: pinned.name, version: pinned.version, id: pinned.id }, to: { name: target.name, version: target.version, id: target.id, origin: target.origin ?? "mac" },
      base: { name: target.name, version: target.version }, across: false, stripped: [],
    });
  }

  // --- a proposal the engineer did not take ---------------------------------
  if (action === "discardDrawingSpecTurn") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const turn_id = String(body.turn_id ?? "").trim();
    if (!turn_id) return json({ error: "turn_id required" }, 400);
    // A turn of an Ask thread (ASK_THREAD §5.3): the card's Discard ends the conversation
    // it is looking at. An unknown or a legacy turn takes today's path below.
    const th = await loadAskThread(tdb, turn_id, null);
    if (th) {
      const drawing_id = String(body.drawing_id ?? "").trim();
      if (!drawing_id) return json({ error: "drawing_id required" }, 400);
      if (th.key !== threadKey(drawing_id)) return json({ error: ASK_SENTENCES.not_found }, 404);
      const after = String(body.after_turn_id ?? "").trim();
      if (!after) return json({ error: ASK_SENTENCES.after_required }, 400);
      const nowMs = Date.now();
      await markAskDead(tdb, th, nowMs);
      const refused = await askThreadRefusal(tdb, th, drawing_id, nowMs, null, after);
      if (refused) return refused;
      const patches = await loadSpecPatches(tdb, drawing_id);
      const step = threadStep(th.first, th.turns, patches);
      if (step) {
        if (await askStepRendering(tdb, session, step)) return json({ error: ASK_SENTENCES.rendering }, 409);
        const gone = await discardThreadStep(tdb, step);
        if (gone) return json({ error: gone }, 409);
      }
      // The answer standing on the card is declined; an applied turn keeps its true.
      const newest = newestAnswered(th.turns, nowMs);
      if (newest) await tdb("drawing_spec_turns").update({ accepted: false }).eq("id", newest.id).eq("thread_key", th.key).is("accepted", null);
      await closeAskThread(tdb, th, "discarded", null);
      return json({ ok: true, discarded: true, thread_closed: "discarded" });
    }
    const { data, error } = await tdb("drawing_spec_turns").update({ accepted: false }).eq("id", turn_id).is("accepted", null).select("id");
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true, discarded: !!(data && data.length) });
  }

  // --- Keep: the candidate becomes the draft's file; the letter stays -------
  if (action === "acceptDrawingIteration") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const job_id = String(body.job_id ?? "").trim();
    if (!job_id) return json({ error: "job_id required" }, 400);
    const { data: job } = await tdb("drawing_render_jobs").select("*").eq("id", job_id).maybeSingle();
    if (!job) return json({ error: "Render job not found" }, 404);
    if (job.mode !== "iterate") return json({ error: "Only an iterate job has a candidate to keep" }, 400);
    if (job.status !== "done") return json({ error: `Job is ${job.status}; only a done job has a candidate` }, 409);
    if (!job.spec_patch_id || !job.replaces_revision_id || !job.drawing_id) return json({ error: "The job lost its patch, its target issue or its drawing" }, 409);
    const result = job.result || {};
    // Step 3: the draft takes the candidate's stamped copy (DRAFT and the facts) when the worker made one; the
    // clean PDF stays the render's artefact, the one a release stamps.
    const storage_path = String(result.artifacts?.pdf_draft ?? result.artifacts?.pdf ?? result.storage_path ?? "").trim();
    if (!storage_path) return json({ error: "The job has no candidate PDF" }, 409);
    {
      const { data: releasing } = await tdb("drawing_render_jobs").select("id, issue")
        .eq("drawing_id", job.drawing_id).eq("mode", "release").in("status", ["requested", "running"]).limit(1);
      if ((releasing || []).length) return json({ error: `Issue ${releasing![0].issue} is being released` }, 409);
    }
    const { data: pr } = await tdb("drawing_spec_patches").select(SPEC_PATCH_FIELDS).eq("id", job.spec_patch_id).maybeSingle();
    if (!pr) return json({ error: "Patch not found" }, 404);
    if (pr.status !== "candidate") return json({ error: `Patch seq ${pr.seq} is ${pr.status}, not a candidate` }, 409);
    // A later patch accepted since would be undone by this one: refused.
    const { data: drawing } = await tdb("drawings").select("id, drawing_number, title, spec_patch_id, current_revision_id").eq("id", job.drawing_id).maybeSingle();
    if (!drawing) return json({ error: "Drawing not found" }, 404);
    const patches = await loadSpecPatches(tdb, drawing.id);
    const laterAccepted = patches.find((p) => p.status === "accepted" && Number(p.seq) > Number(pr.seq));
    if (laterAccepted) return json({ error: `Patch seq ${laterAccepted.seq} was accepted after this candidate (seq ${pr.seq}); render it again on the new base` }, 409);
    const { data: target } = await tdb("drawing_revisions").select(DRAWING_REV_FIELDS).eq("id", job.replaces_revision_id).maybeSingle();
    if (!target) return json({ error: "The draft issue this candidate targets no longer exists" }, 404);
    // The patch row moves FIRST, guarded by status = candidate: of a Keep and a
    // Discard racing on one candidate only one flips the row, and the loser
    // stops here before any file moves. The file swap follows; if it is
    // refused the row goes back to candidate so revision, patch and the
    // drawing's pointer never disagree.
    const { data: flipped, error: pErr } = await tdb("drawing_spec_patches").update({ status: "accepted" }).eq("id", pr.id).eq("status", "candidate").select("id");
    if (pErr) return json({ error: pErr.message }, 400);
    if (!flipped?.length) return json({ error: `Patch seq ${pr.seq} changed under this request (discarded or kept meanwhile); reload the drawing` }, 409);
    const r = await replaceDraftRevisionFile(tdb, session, drawing, target, {
      storage_path, file_name: String(result.file_name ?? target.file_name ?? "drawing.pdf"),
      source_cad_file_id: job.cad_file_id, source_sha256: result.source_sha256 ?? null,
      pins: {
        spec_version_id: job.spec_version_id ?? null, spec_patch_id: pr.id, render_job_id: job.id,
        dimension_list_sha256: result.dimension_list_sha256 ?? null, geometry_sha256: result.geometry_sha256 ?? null,
      },
      reason: `patch seq ${pr.seq} (${pr.origin}) kept`,
      pdf_sha256: result.sha256 ?? null,
    });
    if ("error" in r) {
      await tdb("drawing_spec_patches").update({ status: "candidate" }).eq("id", pr.id).eq("status", "accepted");
      return json({ error: r.error }, r.status);
    }
    // Phase 8 (S1): a Keep onto another rule set's version moves the drawing's name with it, and
    // ends a Keep on Type changed (0075). The letter stays; the status lives on the revision row only.
    const keptVersion = job.spec_version_id ? await loadSpecVersion(tdb, job.spec_version_id) : null;
    const { data: named } = await tdb("drawings").select("id, render_spec").eq("id", drawing.id).maybeSingle();
    const moveName = keptVersion && named && keptVersion.name !== named.render_spec ? { render_spec: keptVersion.name } : {};
    // supabase-js answers { error } and never throws: each write is checked. The revision is
    // already replaced, so a failed write is said (500) rather than left as a quiet mismatch.
    const { error: ptrErr } = await tdb("drawings").update({ spec_patch_id: pr.id, ...moveName }).eq("id", drawing.id);
    if (ptrErr) return json({ error: `Issue ${target.revision} was kept, but the drawing's pointer was not moved: ${ptrErr.message}; reload the drawing` }, 500);
    if ("render_spec" in moveName) {
      const { error: keptErr } = await tdb("drawings").update({ type_kept_at: null, type_kept_part_type_id: null }).eq("id", drawing.id);
      // A database without 0075 has no Keep to end (the column is not there); any other error is said.
      if (keptErr && !/type_kept_\w+/.test(keptErr.message)) {
        return json({ error: `Issue ${target.revision} was kept, but its Keep on Type changed was not ended: ${keptErr.message}; reload the drawing` }, 500);
      }
    }
    // A step of an open Ask thread kept: the thread is closed as kept (ASK_THREAD §5.3). If
    // this write is missed, the next comparison sees the render job changed and closes it so.
    if (pr.turn_id) {
      const { data: kt } = await tdb("drawing_spec_turns").select("id, thread_id").eq("id", pr.turn_id).maybeSingle();
      if (kt?.thread_id) {
        await tdb("drawing_spec_turns").update({ thread_closed_at: new Date().toISOString(), thread_closed_reason: "kept", thread_step_id: pr.id })
          .eq("id", kt.thread_id).eq("thread_key", threadKey(drawing.id)).is("thread_closed_at", null);
      }
    }
    // The file the draft had before is orphaned now unless another issue still
    // names it (a hand upload reused) or it is the artefact of another job.
    let previous_file_removed = false;
    if (r.previous_storage_path && r.previous_storage_path !== storage_path && !/\/renders\//.test(r.previous_storage_path)) {
      const { data: others } = await tdb("drawing_revisions").select("id").eq("storage_path", r.previous_storage_path).limit(1);
      if (!(others || []).length) {
        const { error: rmErr } = await db.storage.from(DOC_BUCKET).remove([r.previous_storage_path]);
        previous_file_removed = !rmErr;
      }
    }
    return json({ ok: true, revision_id: r.id, revision: r.revision, patch_id: pr.id, seq: pr.seq, previous_file_removed, ...r.audit });
  }

  // --- Discard: the candidate's files go, the row stays as history ---------
  if (action === "discardDrawingIteration") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const job_id = String(body.job_id ?? "").trim();
    if (!job_id) return json({ error: "job_id required" }, 400);
    await expireDrawingRenderJobs(tdb, session);
    const { data: job } = await tdb("drawing_render_jobs").select("*").eq("id", job_id).maybeSingle();
    if (!job) return json({ error: "Render job not found" }, 404);
    if (job.mode !== "iterate") return json({ error: "Only an iterate job has a candidate to discard" }, 400);
    if (job.status === "requested" || job.status === "running") return json({ error: `Job is ${job.status}; cancel it or wait for it` }, 409);
    if (!job.spec_patch_id) return json({ error: "The job has no patch row" }, 409);
    const { data: pr } = await tdb("drawing_spec_patches").select("id, seq, status").eq("id", job.spec_patch_id).maybeSingle();
    if (!pr) return json({ error: "Patch not found" }, 404);
    if (pr.status === "accepted") return json({ error: `Patch seq ${pr.seq} was kept; it cannot be discarded` }, 409);
    // The candidate's folder is the draft's file once Keep has run: an issue
    // that names this job, or whose file sits under the job's renders folder,
    // makes the files un-removable whatever the patch row says.
    if (job.drawing_id) {
      const prefix = renderArtifactPrefix(job);
      const { data: issues } = await tdb("drawing_revisions").select("id, revision, storage_path, render_job_id").eq("drawing_id", job.drawing_id);
      const holder = ((issues || []) as any[]).find((r) => r.render_job_id === job.id || String(r.storage_path ?? "").startsWith(prefix));
      if (holder) return json({ error: `Issue ${holder.revision} carries this candidate's file; it was kept and cannot be discarded` }, 409);
    }
    // Only the request that moved the row (or a row already discarded) removes
    // the files: a Keep that flipped the row meanwhile matches zero rows here
    // and the draft's new file stays.
    if (pr.status !== "discarded") {
      const { data: moved, error } = await tdb("drawing_spec_patches").update({ status: "discarded" }).eq("id", pr.id).in("status", ["proposed", "candidate", "failed"]).select("id");
      if (error) return json({ error: error.message }, 400);
      if (!moved?.length) return json({ error: `Patch seq ${pr.seq} changed under this request (kept meanwhile?); reload the drawing` }, 409);
    }
    const files_removed = job.drawing_id ? await removeRenderArtifacts(job) : 0;
    return json({ ok: true, patch_id: pr.id, seq: pr.seq, status: "discarded", files_removed });
  }

  // --- the artefacts of one job, signed for an hour -------------------------
  if (action === "getDrawingRenderArtifacts") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const job_id = String(body.job_id ?? "").trim();
    if (!job_id) return json({ error: "job_id required" }, 400);
    const { data: job } = await tdb("drawing_render_jobs").select("id, status, mode, drawing_id, issue, result").eq("id", job_id).maybeSingle();
    if (!job) return json({ error: "Render job not found" }, 404);
    const signed = await signRenderArtifacts(job.result);
    return json({ job_id: job.id, status: job.status, mode: job.mode, issue: job.issue, ...signed, paths: job.result?.artifacts ?? null });
  }

  // --- Ask: one turn's state, for the page that lost the stream (ASK_THREAD §3.8) ---
  // One row, the 180 s rule applied, nothing written: what the page repeats every 3 s.
  if (action === "getDrawingSpecTurnState") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const drawing_id = String(body.drawing_id ?? "").trim();
    // A sandbox's thread (phase 7) is named by its change instead of a drawing.
    const change_id = String(body.change_id ?? "").trim();
    const turn_id = String(body.turn_id ?? "").trim();
    if ((!drawing_id && !change_id) || !turn_id) return json({ error: "drawing_id and turn_id required" }, 400);
    const { data: turn } = await tdb("drawing_spec_turns").select("id, created_at, answered_at, error")
      .eq("id", turn_id).eq("thread_key", drawing_id ? threadKey(drawing_id) : changeThreadKey(change_id)).maybeSingle();
    if (!turn) return json({ error: ASK_SENTENCES.not_found }, 404);
    return json({ turn_id: turn.id, state: turnState(turn, Date.now()) });
  }

  // --- Ask: the closed conversations of a drawing, for Threads (n) (ASK_THREAD §5.3) ---
  // Newest first, at most 50, legacy turns left out; an open thread the state has moved
  // under is listed as the next act will close it. Read only.
  if (action === "listDrawingSpecThreads") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const drawing_id = String(body.drawing_id ?? "").trim();
    if (!drawing_id) return json({ error: "drawing_id required" }, 400);
    const { data: drawing } = await tdb("drawings").select("id, drawing_number, title, render_spec, current_revision_id, spec_patch_id")
      .eq("id", drawing_id).maybeSingle();
    if (!drawing) return json({ error: "Drawing not found" }, 404);
    const patches = await loadSpecPatches(tdb, drawing_id);
    const live = await resolveLiveHead(tdb, drawing, patches);
    const nowMs = Date.now();
    const open = await readOpenAskThread(tdb, drawing, patches, live, nowMs);
    const firsts = await closedAskThreads(tdb, drawing_id, 50);
    const ids = firsts.map((f) => f.id);
    const byThread = new Map<string, any[]>();
    for (let from = 0; ids.length; from += 1000) {
      const { data: rows } = await tdb("drawing_spec_turns").select(TURN_FIELDS).eq("thread_key", threadKey(drawing_id)).in("thread_id", ids)
        .order("thread_seq", { ascending: true }).range(from, from + 999);
      for (const t of (rows || []) as any[]) byThread.set(t.thread_id, [...(byThread.get(t.thread_id) || []), t]);
      if (!rows || rows.length < 1000) break;
    }
    const threads = firsts.map((f) => askThreadSummary(f, byThread.get(f.id) || [f], patches, nowMs));
    if (open?.moved) threads.unshift(askThreadSummary(open.first, open.turns, patches, nowMs, open.moved.reason, open.moved.words));
    return json({ threads: threads.slice(0, 50) });
  }

  // ==========================================================================
  // Drawing Templates phase 1 (docs/DRAWING_TEMPLATES.md §4, §6, §10.2).
  // Rushroom only, every action; none is a supplier action. Part types, the
  // part type on parts, the reference pin and its render item, the register
  // and the pages in words. The shapes are the phase 1 contract's §3.1.
  // ==========================================================================

  // --- the part types, with counts, reference and newest reference item -----
  if (action === "listPartTypes") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const view = await loadPartTypeView(tdb, { includeRetired: body.include_retired === true });
    return json({ part_types: view.part_types, untyped_count: view.untyped_count });
  }

  // --- a new part type: a name in, a key made from it -----------------------
  if (action === "createPartType") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const name = String(body.name ?? "").trim().replace(/\s+/g, " ");
    if (!name) return json({ error: "Name required" }, 400);
    if (name.length > 80) return json({ error: "Name too long" }, 400);
    const { data: all } = await tdb("part_types").select("id, key, name, sort_order");
    const rows = (all || []) as any[];
    if (rows.some((t) => String(t.name).toLowerCase() === name.toLowerCase())) {
      return json({ error: "A part type with that name exists" }, 409);
    }
    // A key never equals a name the catalogue or a stored version bears (a Mac
    // file's stem, the Base): the type's rule set is saved under its key.
    const key = partTypeKey(name, new Set<string>([...rows.map((t) => String(t.key)), ...await takenSpecNames(tdb)]));
    const sort_order = (rows.length ? Math.max(...rows.map((t) => Number(t.sort_order) || 0)) : 0) + 10;
    const { data: ins, error } = await tdb("part_types").insert({
      key, name, sort_order, created_by: session.uid ?? null,
    }).select("id").maybeSingle();
    if (error) {
      if (/duplicate key|unique/i.test(error.message)) return json({ error: "A part type with that name exists" }, 409);
      return json({ error: error.message }, 400);
    }
    try {
      await db.from("platform_audit").insert({
        actor_user_id: session.uid ?? null, actor_email: session.email ?? null, action: "part_type_created",
        target_organization_id: organizationId, detail: { id: ins.id, key, name },
      });
    } catch { /* the row itself is the record */ }
    const view = await loadPartTypeView(tdb, { includeRetired: true, ids: [ins.id] });
    return json({ part_type: view.part_types[0] ?? null });
  }

  // --- rename: the key never changes ----------------------------------------
  if (action === "renamePartType") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const id = String(body.id ?? "").trim();
    const name = String(body.name ?? "").trim().replace(/\s+/g, " ");
    const { data: cur } = id ? await tdb("part_types").select("id, name").eq("id", id).maybeSingle() : { data: null };
    if (!cur) return json({ error: "Part type not found" }, 404);
    if (!name) return json({ error: "Name required" }, 400);
    if (name.length > 80) return json({ error: "Name too long" }, 400);
    const { data: all } = await tdb("part_types").select("id, name");
    if (((all || []) as any[]).some((t) => t.id !== id && String(t.name).toLowerCase() === name.toLowerCase())) {
      return json({ error: "A part type with that name exists" }, 409);
    }
    if (name !== cur.name) {
      const { error } = await tdb("part_types").update({ name }).eq("id", id);
      if (error) {
        if (/duplicate key|unique/i.test(error.message)) return json({ error: "A part type with that name exists" }, 409);
        return json({ error: error.message }, 400);
      }
      // The type's rule set carries the name as its title (it has a catalogue row from its first version on).
      await tdb("drawing_render_specs").update({ title: name }).eq("part_type_id", id);
      try {
        await db.from("platform_audit").insert({
          actor_user_id: session.uid ?? null, actor_email: session.email ?? null, action: "part_type_renamed",
          target_organization_id: organizationId, detail: { id, from: cur.name, to: name },
        });
      } catch { /* the row itself is the record */ }
    }
    const view = await loadPartTypeView(tdb, { includeRetired: true, ids: [id] });
    return json({ part_type: view.part_types[0] ?? null });
  }

  // --- retire / restore: a type with parts cannot be retired ----------------
  if (action === "retirePartType") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const id = String(body.id ?? "").trim();
    const retired = body.retired === true;
    const { data: cur } = id ? await tdb("part_types").select("id, name, retired_at").eq("id", id).maybeSingle() : { data: null };
    if (!cur) return json({ error: "Part type not found" }, 404);
    if (retired) {
      const { count } = await tdb("bom_components").select("id", { count: "exact", head: true }).eq("part_type_id", id);
      if ((count ?? 0) > 0) return json({ error: "Part type has parts" }, 409);
    }
    const patch = retired
      ? { retired_at: cur.retired_at ?? new Date().toISOString(), retired_by: session.uid ?? null }
      : { retired_at: null, retired_by: null };
    const { error } = await tdb("part_types").update(patch).eq("id", id);
    if (error) return json({ error: error.message }, 400);
    try {
      await db.from("platform_audit").insert({
        actor_user_id: session.uid ?? null, actor_email: session.email ?? null, action: "part_type_retired",
        target_organization_id: organizationId, detail: { id, name: cur.name, retired },
      });
    } catch { /* the row itself is the record */ }
    const view = await loadPartTypeView(tdb, { includeRetired: true, ids: [id] });
    return json({ part_type: view.part_types[0] ?? null });
  }

  // --- the part type of one part or many; one history row per changed part --
  if (action === "setComponentPartType") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const raw = Array.isArray(body.component_ids) ? body.component_ids : (body.component_id != null ? [body.component_id] : []);
    const ids = [...new Set(raw.map((v: unknown) => String(v ?? "").trim()).filter(Boolean))] as string[];
    if (!ids.length) return json({ error: "No parts" }, 400);
    if (ids.length > 200) return json({ error: "Too many parts" }, 400);
    const targetId = body.part_type_id == null || body.part_type_id === "" ? null : String(body.part_type_id).trim();
    const { data: typeRows } = await tdb("part_types").select("id, name, retired_at, reference_component_id");
    const types = (typeRows || []) as any[];
    const typeById = new Map(types.map((t) => [t.id, t]));
    if (targetId) {
      const t = typeById.get(targetId);
      if (!t) return json({ error: "Part type not found" }, 404);
      if (t.retired_at) return json({ error: "Part type is retired" }, 409);
    }
    const { data: compRows } = await tdb("bom_components")
      .select("id, part_number, oem_number, name, description, type, lifecycle_status, part_type_id").in("id", ids);
    const compById = new Map(((compRows || []) as any[]).map((c) => [c.id, c]));
    const refOf = new Map<string, any>();
    for (const t of types) if (t.reference_component_id) refOf.set(t.reference_component_id, t);
    let changed = 0, unchanged = 0;
    const refused: { component_id: string; reason: string }[] = [];
    const nameOf = (tid: string | null) => (tid && typeById.get(tid)?.name) || "none";
    for (const cid of ids) {
      const comp = compById.get(cid);
      const decision = partTypeChange(comp ?? null, targetId, refOf.get(cid) ?? null);
      if (decision.kind === "refused") { refused.push({ component_id: cid, reason: decision.reason }); continue; }
      if (decision.kind === "unchanged") { unchanged++; continue; }
      const from = decision.from;
      const { error: uErr } = await tdb("bom_components").update({ part_type_id: targetId }).eq("id", cid);
      if (uErr) { refused.push({ component_id: cid, reason: bomRuleError(uErr.message) ?? uErr.message }); continue; }
      // Written here, not through writeBomHistory (which swallows errors), and
      // checked: the 0009 trigger does not fire on part_type_id, so this row is
      // the only record of the change.
      const { error: hErr } = await tdb("bom_component_history").insert({
        organization_id: organizationId, component_id: cid,
        changed_at: new Date().toISOString(), changed_by: session.uid ?? null,
        change_type: "part_type_changed",
        part_number: comp.part_number, oem_number: comp.oem_number, name: comp.name, description: comp.description,
        type: comp.type, lifecycle_status: comp.lifecycle_status,
        notes: `Part type: ${nameOf(from)} → ${nameOf(targetId)}`,
      });
      if (hErr) {
        await tdb("bom_components").update({ part_type_id: from }).eq("id", cid);
        refused.push({ component_id: cid, reason: "History not written" });
        continue;
      }
      changed++;
    }
    return json({ changed, unchanged, refused });
  }

  // --- what may be a type's reference: released CAD revisions with a STEP ---
  if (action === "listPartTypeReferenceCandidates") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const part_type_id = String(body.part_type_id ?? "").trim();
    const { data: pt } = part_type_id ? await tdb("part_types").select("id").eq("id", part_type_id).maybeSingle() : { data: null };
    if (!pt) return json({ error: "Part type not found" }, 404);
    const compQ = tdb("bom_components").select("id, part_number, name, type, part_type_id");
    const modelQ = tdb("cad_models").select("id, component_id").not("component_id", "is", null);
    const revQ = tdb("cad_model_revisions").select("id, cad_model_id, revision, status, released_at").eq("status", "released");
    const [{ data: compRows }, { data: modelRows }, { data: revRows }] = await Promise.all([compQ, modelQ, revQ]);
    // A part of this type, or an untyped panel (the pin types it, §3.3 step 6).
    const eligible = new Map(((compRows || []) as any[])
      .filter((c) => c.part_type_id === part_type_id || (!c.part_type_id && PANEL_COMPONENT_TYPES.includes(c.type)))
      .map((c) => [c.id, c]));
    const modelComp = new Map(((modelRows || []) as any[]).filter((m) => eligible.has(m.component_id)).map((m) => [m.id, m.component_id]));
    const revs = ((revRows || []) as any[]).filter((r) => modelComp.has(r.cad_model_id));
    const { data: fileRows } = revs.length
      ? await tdb("cad_model_files").select("id, cad_model_revision_id, file_name, sha256").eq("format", "step").in("cad_model_revision_id", revs.map((r) => r.id))
      : { data: [] };
    const stepOf = new Map<string, any>();
    for (const f of (fileRows || []) as any[]) if (f.sha256 && !stepOf.has(f.cad_model_revision_id)) stepOf.set(f.cad_model_revision_id, f);
    const candidates = revs.filter((r) => stepOf.has(r.id)).map((r) => {
      const c = eligible.get(modelComp.get(r.cad_model_id));
      const f = stepOf.get(r.id);
      return {
        component_id: c.id, part_number: c.part_number, name: c.name, part_type_id: c.part_type_id ?? null,
        cad_model_revision_id: r.id, revision: r.revision, cad_file_id: f.id, file_name: f.file_name,
        sha256: f.sha256, released_at: r.released_at ?? null,
      };
    }).sort((a, b) => String(a.part_number).localeCompare(String(b.part_number), undefined, { numeric: true })
      || compareRevision(a.revision, b.revision));
    return json({ candidates });
  }

  // --- pin a type's reference and queue its render on the Base --------------
  if (action === "setPartTypeReference") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const part_type_id = String(body.part_type_id ?? "").trim();
    const cad_model_revision_id = String(body.cad_model_revision_id ?? "").trim();
    // 1. The type.
    const { data: pt } = part_type_id ? await tdb("part_types").select(PART_TYPE_FIELDS).eq("id", part_type_id).maybeSingle() : { data: null };
    if (!pt) return json({ error: "Part type not found" }, 404);
    if (pt.retired_at) return json({ error: "Part type is retired" }, 409);
    // 2. A released revision of this org.
    const { data: rev } = cad_model_revision_id
      ? await tdb("cad_model_revisions").select("id, cad_model_id, revision, status").eq("id", cad_model_revision_id).maybeSingle()
      : { data: null };
    if (!rev || rev.status !== "released") return json({ error: "Choose a released revision" }, 409);
    // 3. Its STEP, as requestDrawingRender finds it, with its bytes' sha.
    const { data: stepFiles } = await tdb("cad_model_files").select("id, file_name, sha256, storage_path")
      .eq("cad_model_revision_id", rev.id).eq("format", "step");
    const stepFile = (stepFiles || [])[0];
    if (!stepFile || !stepFile.sha256) return json({ error: "Revision has no STEP file" }, 409);
    // 4. The part is untyped or of this type.
    const { data: model } = await tdb("cad_models").select("id, component_id").eq("id", rev.cad_model_id).maybeSingle();
    const { data: comp } = model?.component_id
      ? await tdb("bom_components").select("id, part_number, oem_number, name, description, type, lifecycle_status, part_type_id").eq("id", model.component_id).maybeSingle()
      : { data: null };
    if (!comp) return json({ error: "Choose a released revision" }, 409);
    if (comp.part_type_id && comp.part_type_id !== pt.id) {
      const { data: other } = await tdb("part_types").select("name").eq("id", comp.part_type_id).maybeSingle();
      return json({ error: `Part is of part type ${other?.name ?? "another type"}` }, 409);
    }
    // 5. A Base with a current version to render on.
    const base = await loadBaseRow(tdb);
    if (!base || !base.spec.current_version_id || !base.version) return json({ error: "No Base template" }, 409);
    const at = new Date().toISOString();
    // 6. An untyped part becomes this type, with its history row.
    if (!comp.part_type_id) {
      const { error: uErr } = await tdb("bom_components").update({ part_type_id: pt.id }).eq("id", comp.id);
      if (uErr) return json({ error: uErr.message }, 400);
      const { error: hErr } = await tdb("bom_component_history").insert({
        organization_id: organizationId, component_id: comp.id, changed_at: at, changed_by: session.uid ?? null,
        change_type: "part_type_changed",
        part_number: comp.part_number, oem_number: comp.oem_number, name: comp.name, description: comp.description,
        type: comp.type, lifecycle_status: comp.lifecycle_status,
        notes: `Part type: none → ${pt.name}`,
      });
      if (hErr) {
        await tdb("bom_components").update({ part_type_id: null }).eq("id", comp.id);
        return json({ error: "History not written" }, 500);
      }
    }
    // 7. The pin.
    const { error: pErr } = await tdb("part_types").update({
      reference_component_id: comp.id, reference_cad_model_revision_id: rev.id,
      reference_cad_file_id: stepFile.id, reference_sha256: stepFile.sha256,
      reference_set_at: at, reference_set_by: session.uid ?? null,
    }).eq("id", pt.id);
    if (pErr) return json({ error: pErr.message }, 400);
    // 8. A queued reference item of this type is replaced; a running one finishes.
    await tdb("drawing_template_items").update({ status: "cancelled", finished_at: at })
      .eq("part_type_id", pt.id).eq("purpose", "reference").eq("status", "queued");
    // 9. The item, on the Base's current version.
    const { data: item, error: iErr } = await tdb("drawing_template_items").insert({
      purpose: "reference", part_type_id: pt.id, spec_version_id: base.spec.current_version_id,
      component_id: comp.id, cad_model_revision_id: rev.id, cad_file_id: stepFile.id, cad_sha256: stepFile.sha256,
      status: "queued", requested_by: session.uid ?? null, requested_by_label: actorLabel(session),
    }).select(TEMPLATE_ITEM_FIELDS).maybeSingle();
    if (iErr) return json({ error: iErr.message }, 400);
    // 10. The audit.
    try {
      await db.from("platform_audit").insert({
        actor_user_id: session.uid ?? null, actor_email: session.email ?? null, action: "part_type_reference_set",
        target_organization_id: organizationId,
        detail: { id: pt.id, name: pt.name, component_id: comp.id, cad_model_revision_id: rev.id, sha256: stepFile.sha256 },
      });
    } catch { /* the pin and the item are the record */ }
    const view = await loadPartTypeView(tdb, { includeRetired: true, ids: [pt.id] });
    return json({ part_type: view.part_types[0] ?? null, item });
  }

  // --- the register: the Base, every type, the legacy per-part specs --------
  if (action === "listDrawingTemplates") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const [base, view, { data: specRows }, { data: drawingRows }] = await Promise.all([
      loadBaseRow(tdb),
      loadPartTypeView(tdb, { includeRetired: true }),
      tdb("drawing_render_specs").select("name, title, level").eq("level", "legacy").order("name"),
      tdb("drawings").select("id, render_spec").not("render_spec", "is", null),
    ]);
    const perSpec: Record<string, number> = {};
    for (const d of (drawingRows || []) as any[]) perSpec[d.render_spec] = (perSpec[d.render_spec] || 0) + 1;
    // Phase 6: a type's version, the Base it pins, and whether that Base is still the current one.
    const sets = await loadRuleSets(tdb);
    const pinned = [...new Set([...sets.types.values()].map((e) => e.version?.base_version_id).filter(Boolean))] as string[];
    const { data: pinRows } = pinned.length ? await tdb("drawing_spec_versions").select("id, version").in("id", pinned) : { data: [] };
    const pinNumber = new Map<string, number>(((pinRows || []) as any[]).map((v) => [v.id, Number(v.version)]));
    for (const pt of view.part_types as any[]) {
      const tv = sets.types.get(pt.id)?.version ?? null;
      pt.version = tv?.version ?? null;
      pt.base_version = tv?.base_version_id ? pinNumber.get(tv.base_version_id) ?? null : null;
      pt.saved_at = tv?.created_at ?? null;
      pt.behind = !!tv && !!sets.base?.version && tv.base_version_id !== sets.base.version.id;
    }
    return json({
      base: base?.row ?? null,
      part_types: view.part_types,
      untyped_count: view.untyped_count,
      legacy: ((specRows || []) as any[]).map((s) => ({ name: s.name, title: s.title ?? null, drawings: perSpec[s.name] || 0 })),
    });
  }

  // --- one page: the Base, or a type (which renders on the Base) ------------
  // ==========================================================================
  // Drawing Templates phase 8 (docs/DRAWING_TEMPLATES.md §7, §8): Rebase
  // drafts, its poll, and Keep on Type changed. The states are
  // drawingTemplateState's (loadTemplateStates); a released issue is never moved.
  // ==========================================================================

  // --- Rebase drafts (n): one rebase item per draft behind; the pump writes each carry and its iterate job ---
  if (action === "rebaseDrawingTemplateDrafts") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const byType = body.part_type_id != null && body.part_type_id !== "";
    const byBase = body.base === true;
    const byIds = Array.isArray(body.drawing_ids);
    if ([byType, byBase, byIds].filter(Boolean).length !== 1) return json({ error: "One of part_type_id, base or drawing_ids" }, 400);
    let drawingIds: string[] = [];
    if (byIds) {
      drawingIds = [...new Set((body.drawing_ids as unknown[]).map((v) => String(v ?? "").trim()).filter(Boolean))];
      if (!drawingIds.length) return json({ error: "No drawings" }, 400);
      if (drawingIds.length > 500) return json({ error: "Too many drawings" }, 400);
    } else if (byType) {
      const ptId = String(body.part_type_id).trim();
      const { data: pt } = await tdb("part_types").select("id").eq("id", ptId).maybeSingle();
      if (!pt) return json({ error: "Part type not found" }, 404);
      const comps = await allRows(() => tdb("bom_components").select("id").eq("part_type_id", ptId));
      const owned = await rowsIn(() => tdb("drawings").select("id, owner_component_id"), "owner_component_id", comps.map((c) => c.id));
      drawingIds = owned.map((d) => d.id);
    } else {
      const sets = await loadRuleSets(tdb);
      const names = [sets.base?.spec?.name, ...[...sets.types.values()].map((t) => t.spec?.name)].filter(Boolean) as string[];
      const onSets = await rowsIn(() => tdb("drawings").select("id, render_spec"), "render_spec", names);
      drawingIds = onSets.map((d) => d.id);
    }
    await expireDrawingRenderJobs(tdb, session);
    const rows = await rowsIn(() => tdb("drawings").select(TEMPLATE_STATE_DRAWING_COLS), "id", drawingIds);
    if (byIds && rows.length !== drawingIds.length) return json({ error: "Drawing not found" }, 404);
    const states = await loadTemplateStates(tdb, rows);
    // A rebase item already waiting for a drawing is not queued twice.
    const waiting = await rowsIn(() => tdb("drawing_template_items").select("id, drawing_id").eq("purpose", "rebase").in("status", ["queued", "running"]), "drawing_id", rows.map((d) => d.id));
    const waitingOf = new Set(waiting.map((w) => w.drawing_id));
    const queued: any[] = [], skipped: any[] = [];
    for (const d of rows) {
      const st = states.get(d.id);
      if (!st) continue;
      const why = waitingOf.has(d.id) ? "job open" : rebaseDraftSkip(st, { scope: !byIds });
      // On the Base and type pages "current" drawings are simply not listed; named drawings say why.
      if (why) { if (byIds || why !== "current") skipped.push({ drawing_id: d.id, reason: why }); continue; }
      const q = await queueRebaseItem(tdb, session, st);
      if (q.item_id) queued.push({ drawing_id: d.id, item_id: q.item_id });
      else skipped.push({ drawing_id: d.id, reason: q.reason });
    }
    if (!queued.length && !skipped.length) return json({ error: "No draft is behind" }, 409);
    return json({ queued, skipped });
  }

  // --- the Rebase drafts bar's poll: each item, its job and the candidate's words ---
  if (action === "getDrawingTemplateRebase") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const ids = Array.isArray(body.item_ids) ? [...new Set((body.item_ids as unknown[]).map((v) => String(v ?? "").trim()).filter(Boolean))] : [];
    if (!ids.length) return json({ error: "item_ids required" }, 400);
    if (ids.length > 500) return json({ error: "Too many items" }, 400);
    await expireDrawingRenderJobs(tdb, session);
    const items = await rowsIn(() => tdb("drawing_template_items").select("id, purpose, drawing_id, status, error, job_id"), "id", ids);
    const rebaseItems = items.filter((it) => it.purpose === "rebase");
    const jobs = await rowsIn(() => tdb("drawing_render_jobs").select("id, status, drawing_id, result"), "id", rebaseItems.map((it) => it.job_id).filter(Boolean));
    const jobById = new Map<string, any>(jobs.map((j) => [j.id, j]));
    const out: any[] = [];
    for (const it of rebaseItems) {
      const job = it.job_id ? jobById.get(it.job_id) ?? null : null;
      let words: string | null = null;
      if (job?.status === "done" && job.drawing_id) {
        const { data: d } = await tdb("drawings").select("id, current_revision_id").eq("id", job.drawing_id).maybeSingle();
        const issueJob = d ? await currentIssueRenderJob(tdb, d) : null;
        const [a, b] = await Promise.all([loadJobDimensions(issueJob?.result), loadJobDimensions(job.result)]);
        words = (a.length || b.length) ? describeDiffHead(diffDimensionLists(a, b)) : null;
      }
      out.push({ item_id: it.id, drawing_id: it.drawing_id, status: it.status, error: it.error ?? null, job_id: it.job_id ?? null, job_status: job?.status ?? null, words });
    }
    return json({ items: out });
  }

  // --- Keep on Type changed: the draft stays on its rule set; the fact holds while the part keeps its type ---
  if (action === "keepDrawingType") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const drawing_id = String(body.drawing_id ?? "").trim();
    if (!drawing_id) return json({ error: "drawing_id required" }, 400);
    const st = await loadTemplateState(tdb, drawing_id);
    if (!st) return json({ error: "Drawing not found" }, 404);
    if (st.issue && (st.issue.status || "draft") !== "draft") {
      const takes = st.type_current ? `${st.part_type?.name} v${st.type_current.version}` : st.base_current ? `Base v${st.base_current.version}` : "the current rule set";
      return json({ error: `Issue ${st.issue.revision} is ${st.issue.status}; the next issue takes ${takes}` }, 409);
    }
    if (st.state.state !== "type_changed") return json({ error: "The drawing is not Type changed" }, 409);
    const { error } = await tdb("drawings").update({ type_kept_at: new Date().toISOString(), type_kept_part_type_id: st.part_type?.id ?? null }).eq("id", drawing_id);
    if (error) return json({ error: error.message }, 400);
    await recordDrawingEvent(tdb, session, drawing_id, "updated", `Kept on ${st.state.on?.label ?? st.state.on?.name} v${st.state.on?.version} after a type change`, { bump: false });
    const after = await loadTemplateState(tdb, drawing_id);
    return json({ ok: true, state: after?.state ?? null });
  }

  if (action === "getDrawingTemplate") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const isBase = body.base === true;
    const part_type_id = String(body.part_type_id ?? "").trim();
    if (!isBase && !part_type_id) return json({ error: "Base or part type required" }, 400);
    const base = await loadBaseRow(tdb);
    let view: any = null;
    let part_type: any = null;
    if (!isBase) {
      view = await loadPartTypeView(tdb, { includeRetired: true, ids: [part_type_id] });
      part_type = view.part_types[0] ?? null;
      if (!part_type) return json({ error: "Part type not found" }, 404);
    }
    if (!base) return json({ error: "No Base template" }, 404);
    const describe = describeTemplateBody(base.version?.body ?? {});
    // The Base's House style (always present; absent = today's defaults), shown after Sheets.
    const lines = { title_block: describe.title_block, tolerances: describe.tolerances, sheets: describe.sheets, house_style: describeHouseStyle(base.version?.body ?? {}), edges: describe.edges, rules: describe.rules };
    // History (§6): the versions of this rule set, newest first; current = the highest number.
    const sets = await loadRuleSets(tdb);
    const typeSet = isBase ? null : sets.types.get(part_type.id) ?? null;
    const setName = isBase ? base.spec.name : typeSet?.spec?.name ?? null;
    let history: any[] = [];
    if (setName) {
      const { data: versions } = await tdb("drawing_spec_versions")
        .select("id, version, origin, author_user_id, registered_by, created_at, note, promoted_from_drawing_id, base_version_id, change_id, saved_by_label, coverage, restored_from_version_id, body")
        .eq("name", setName).order("version", { ascending: false });
      const vs = (versions || []) as any[];
      const changeIds = [...new Set(vs.map((v) => v.change_id).filter(Boolean))] as string[];
      const baseIds = [...new Set(vs.map((v) => v.base_version_id).filter(Boolean))] as string[];
      const [emails, { data: changeRows }, { data: baseRows }] = await Promise.all([
        userEmails(vs.map((v) => v.author_user_id)),
        changeIds.length ? tdb("drawing_template_changes").select("id, origin, seed_label, from_drawing_id").in("id", changeIds) : { data: [] },
        baseIds.length ? tdb("drawing_spec_versions").select("id, version").in("id", baseIds) : { data: [] },
      ]);
      const changeOf = new Map<string, any>(((changeRows || []) as any[]).map((c) => [c.id, c]));
      const baseNumber = new Map<string, number>(((baseRows || []) as any[]).map((v) => [v.id, Number(v.version)]));
      const versionNumbers = new Map<string, number>(vs.map((v) => [v.id, Number(v.version)]));
      const top = vs.length ? vs[0].id : null;
      history = vs.map((v) => {
        const by = v.saved_by_label || versionByLabel(v, emails);
        const cov = v.coverage && typeof v.coverage === "object" ? v.coverage : null;
        const baseN = v.base_version_id ? baseNumber.get(v.base_version_id) ?? null : null;
        return {
          id: v.id, version_id: v.id, version: v.version,
          base: baseN != null ? `Base v${baseN}` : null, base_version: baseN,
          origin: versionOriginWords(v, { versionNumbers, change: v.change_id ? changeOf.get(v.change_id) ?? null : null }),
          by, by_label: by, saved_at: v.created_at, request: v.note ?? null,
          proof: cov ? coverageWords(cov) : null, proof_warn: !!cov && Number(cov.previewed) < Number(cov.rows),
          // How many rules the version holds: the Restore modal's fact (the body itself is not answered).
          rules: Array.isArray(v.body?.rules) ? v.body.rules.length : 0,
          recipe: typeRecipe(v.body),   // the family recipe a type version draws with (null = its rules)
          // The face a type version says for its 3D cover (null = as the Base): History's Restore modal names it.
          cover_face: typeCoverFace(v.body),
          current: v.id === top,
        };
      });
    }
    // The drawings: on the Base by render_spec; on a type, those of its parts.
    let parts: any[] = [];
    let drawingIds: string[] = [];
    if (isBase) {
      // Phase 8: every drawing on the Base or on a type's rule set (they move with a Base Save).
      const names = [base.spec.name, ...[...sets.types.values()].map((t) => t.spec?.name).filter(Boolean)] as string[];
      const rows = await rowsIn(() => tdb("drawings").select("id, render_spec"), "render_spec", names);
      drawingIds = rows.map((d) => d.id);
    } else {
      const typed = (view.comps as any[]).filter((c) => c.part_type_id === part_type.id);
      const ids = new Set<string>();
      parts = typed.map((c) => {
        const ds = view.drawingsOfComp.get(c.id) || new Set();
        for (const d of ds) ids.add(d);
        return { component_id: c.id, part_number: c.part_number, name: c.name, has_drawing: ds.size > 0 };
      }).sort((a, b) => String(a.part_number).localeCompare(String(b.part_number), undefined, { numeric: true }));
      drawingIds = [...ids];
    }
    // Phase 8 (S5): each drawing with where it stands (§7): its On words, tone, effect, own settings and
    // candidate. The Base page's rows are grouped by type, "No part type" last; the chips are counted
    // from the rows (drawingStateChips, _shared/drawing-spec-core.mjs).
    let drawings: any[] = await templateDrawingRows(tdb, drawingIds);
    if (isBase) {
      drawings = drawings.sort((a, b) => (a.type_name == null ? 1 : 0) - (b.type_name == null ? 1 : 0)
        || String(a.type_name ?? "").localeCompare(String(b.type_name ?? ""))
        || String(a.drawing_number).localeCompare(String(b.drawing_number), undefined, { numeric: true }));
    }
    // The sandboxes of this rule set that are in play or put forward, newest first.
    let sq = tdb("drawing_template_changes")
      .select("id, name, state, level, created_by_label, created_at, updated_at, operations, base_version_id, started_from_version_id, origin")
      .in("state", SANDBOX_OPEN).order("created_at", { ascending: false });
    sq = isBase ? sq.eq("level", "base") : sq.eq("part_type_id", part_type.id);
    const { data: sbx } = await sq;
    const typeCurrent = typeSet?.version ?? null;
    const sandboxes = ((sbx || []) as any[]).map((c) => ({
      id: c.id, name: c.name, state: c.state, by_label: c.created_by_label ?? null,
      created_at: c.created_at, updated_at: c.updated_at, ops: Array.isArray(c.operations) ? c.operations.length : 0,
      behind: !!sandboxBehind({
        baseVersionId: c.base_version_id ?? null, baseCurrent: base.version,
        startedFromVersionId: c.started_from_version_id ?? null, typeCurrent: isBase ? null : typeCurrent,
      }),
    }));
    if (isBase) {
      // The Base page: its own sandboxes and the types that have a version (they move with a Base Save).
      const { data: typeRows } = await tdb("part_types").select("id, name, sort_order");
      const types = ((typeRows || []) as any[]).filter((t) => sets.types.get(t.id)?.version)
        .sort((a, b) => (a.sort_order - b.sort_order) || String(a.name).localeCompare(String(b.name)))
        .map((t) => ({ id: t.id, name: t.name, version: sets.types.get(t.id)!.version.version }));
      return json({ level: "base", base: base.row, part_type, lines, history, parts, drawings, sandboxes, types });
    }
    // A type's saved rules in words, composed on the Base version it pins; none and the default edges before its first version.
    let rules: any[] = [];
    let edges: any = describeEdges(DEFAULT_EDGES);
    let edge_band: any[] = [];
    let cover_face: string | null = null;   // the type's own 3D cover face; null = as the Base
    let recipe: string | null = null;       // the family recipe that draws the type's parts; null = its rules
    if (typeCurrent) {
      const pinnedBase = typeCurrent.base_version_id === base.version?.id ? base.version : await loadSpecVersion(tdb, typeCurrent.base_version_id);
      const described: any = describeRuleBody(typeCurrent.body, pinnedBase?.body ?? {});
      rules = described.rules; edges = described.edges; edge_band = described.edge_band; cover_face = described.cover_face ?? null; recipe = described.recipe ?? null;
      const emails = await userEmails([typeCurrent.author_user_id]);
      part_type.version = {
        id: typeCurrent.id, version: typeCurrent.version, base_version: pinnedBase?.version ?? null, saved_at: typeCurrent.created_at,
        by: typeCurrent.saved_by_label || versionByLabel(typeCurrent, emails), coverage: typeCurrent.coverage ?? null,
        label: templateLine({ kind: "template", level: "type", typeName: part_type.name, version: typeCurrent.version, baseVersion: pinnedBase?.version ?? null }),
        behind: !!base.version && typeCurrent.base_version_id !== base.version.id,
      };
    }
    return json({ level: "type", base: base.row, part_type, lines, history, parts, drawings, sandboxes, edges, rules, edge_band, cover_face, recipe });
  }

  // --- one template item and its job (the page polls this every 3 s) --------
  if (action === "getDrawingTemplateItem") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const id = String(body.id ?? "").trim();
    if (!id) return json({ error: "Item not found" }, 404);
    await expireDrawingRenderJobs(tdb, session);
    const { data: item } = await tdb("drawing_template_items").select(TEMPLATE_RENDER_FIELDS).eq("id", id).maybeSingle();
    if (!item) return json({ error: "Item not found" }, 404);
    let job: any = null;
    if (item.job_id) {
      const { data: row } = await tdb("drawing_render_jobs").select(RENDER_JOB_LIST_FIELDS).eq("id", item.job_id).maybeSingle();
      if (row) [job] = await withRenderJobContext(tdb, [row]);
    }
    return json({ item, job: job ?? null });
  }

  // ==========================================================================
  // Drawing Templates phase 2 — sandboxes of a type's rules and the catch
  // (docs/DRAWING_TEMPLATES.md §3, §4.4, §10.2). Every write is guarded by the
  // sandbox's rev: a stale page gets 409 { error, rev } and reloads.
  // ==========================================================================

  // --- a new sandbox: on a type (from its current version, or from no rules),
  // on the Base ({ base: true }: the whole Base body), or on a type seeded from
  // a drawing's own patch or a legacy per-part spec (legacyToRules, §9 M3).
  if (action === "createDrawingTemplateSandbox") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const wantBase = body.base === true;
    const part_type_id = String(body.part_type_id ?? "").trim();
    const name = String(body.name ?? "").trim().replace(/\s+/g, " ");
    const from_drawing_id = String(body.from_drawing_id ?? "").trim();
    const from_spec = String(body.from_spec ?? "").trim();
    const baseNow = await loadBaseRow(tdb);
    if (wantBase) {
      if (!name) return json({ error: "Name required" }, 400);
      if (name.length > 80) return json({ error: "Name too long" }, 400);
      if (!baseNow?.version) return json({ error: "No Base" }, 409);
      // The WHOLE Base body, as stored: a Base sandbox is never normalised to rules and edges.
      const start = baseNow.version.body ?? {};
      const { data: row, error } = await tdb("drawing_template_changes").insert({
        level: "base", part_type_id: null, name, started_from_version_id: baseNow.version.id, base_version_id: baseNow.version.id,
        start_body: start, operations: [], body: start, body_sha256: await canonicalSha(start),
        origin: "page", state: "sandbox", rev: 1, try_component_ids: [],
        created_by: session.uid ?? null, created_by_label: actorLabel(session),
      }).select(TEMPLATE_CHANGE_FIELDS).maybeSingle();
      if (error || !row) return json({ error: error?.message || "Sandbox not created" }, 400);
      return json({ sandbox: await sandboxAnswer(tdb, row), dropped: [] });
    }
    const { data: pt } = part_type_id ? await tdb("part_types").select("id, name, retired_at").eq("id", part_type_id).maybeSingle() : { data: null };
    if (!pt) return json({ error: "Part type not found" }, 404);
    if (pt.retired_at) return json({ error: "Part type is retired" }, 409);
    if (!name) return json({ error: "Name required" }, 400);
    if (name.length > 80) return json({ error: "Name too long" }, 400);
    // It starts from the type's current version when it has one (phase 6), else from no rules.
    const typeCurrent = await loadTypeVersion(tdb, pt.id);
    const start = typeCurrent ? normaliseRuleBody(typeCurrent.body) : emptyRuleBody();
    // A seed: today's rule forms of one drawing (its accepted patch) or of a legacy per-part spec, read into rules.
    let operations: any[] = [];
    let seeded: any = start;
    let dropped: any[] = [];
    let origin = "page", seed_label: string | null = null, seedDrawing: string | null = null;
    if (from_drawing_id || from_spec) {
      let src: any = null, componentId: string | null = null;
      if (from_drawing_id) {
        const { data: d } = await tdb("drawings").select("id, drawing_number, owner_component_id, spec_patch_id").eq("id", from_drawing_id).maybeSingle();
        if (!d) return json({ error: "Drawing not found" }, 404);
        if (d.spec_patch_id) {
          const { data: pr } = await tdb("drawing_spec_patches").select("patch").eq("id", d.spec_patch_id).maybeSingle();
          src = pr?.patch ?? null;
        }
        componentId = d.owner_component_id ?? null;
        seed_label = d.drawing_number ?? null; seedDrawing = d.id;
      } else {
        const { data: cat } = await tdb("drawing_render_specs").select("name, level, current_version_id").eq("name", from_spec).maybeSingle();
        if (!cat || cat.level !== "legacy") return json({ error: "Nothing to seed from" }, 400);
        src = (await loadSpecVersion(tdb, cat.current_version_id))?.body ?? null;
        const { data: ds } = await tdb("drawings").select("owner_component_id").eq("render_spec", cat.name).not("owner_component_id", "is", null).limit(1);
        componentId = ((ds || []) as any[])[0]?.owner_component_id ?? null;
        seed_label = cat.name;
      }
      if (!src || typeof src !== "object") return json({ error: "Nothing to seed from" }, 400);
      const read: any = legacyToRules(src, { sides: await partSides(tdb, componentId) });
      if (!read.ops.length) return json({ error: "Nothing to seed from", dropped: read.dropped }, 400);
      // A rule the type already holds (the same content gives the same id) is not added twice.
      const have = new Set((start.rules as any[]).map((r) => r.id));
      operations = (read.ops as any[]).filter((op) => !(op.op === "add_rule" && have.has(op.rule.id)));
      const applied: any = applyRuleOps(start, operations);
      if (!applied.ok) return json({ error: (applied.errors as any[]).map((e) => e.error).join("; ") }, 400);
      seeded = applied.body; dropped = read.dropped; origin = "drawing";
    }
    // The Base version it is made on (0072): what its renders are drawn on and
    // what "Behind vN" is measured against. Null only for an org with no Base.
    const { data: row, error } = await tdb("drawing_template_changes").insert({
      level: "type", part_type_id: pt.id, name, started_from_version_id: typeCurrent?.id ?? null, base_version_id: baseNow?.spec?.current_version_id ?? null,
      start_body: start, operations, body: seeded, body_sha256: await canonicalSha(seeded),
      origin, from_drawing_id: seedDrawing, seed_label, state: "sandbox", rev: 1, try_component_ids: [],
      created_by: session.uid ?? null, created_by_label: actorLabel(session),
    }).select(TEMPLATE_CHANGE_FIELDS).maybeSingle();
    if (error || !row) return json({ error: error?.message || "Sandbox not created" }, 400);
    return json({ sandbox: await sandboxAnswer(tdb, row), dropped });
  }

  // --- one sandbox: its rules, the type, the parts it catches on, the catch --
  if (action === "getDrawingTemplateSandbox") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const row = await loadSandbox(tdb, String(body.id ?? "").trim());
    if (!row) return json({ error: "Sandbox not found" }, 404);
    await expireDrawingRenderJobs(tdb, session);
    const counts = { renders: await countSandboxRenders(tdb, row.id) };
    // A Base sandbox has no type, no reference and no catch: it is drawn by its preview (decision 5).
    if (row.level === "base") {
      return json({ sandbox: await sandboxAnswer(tdb, row), part_type: null, parts: [], catch: null, marks: [], renders: [], saved: null, counts, ask: { thread: null, moved: null } });
    }
    const view = await loadPartTypeView(tdb, { includeRetired: true, ids: [row.part_type_id] });
    const part_type = view.part_types[0] ?? null;
    if (!part_type) return json({ error: "Part type not found" }, 404);
    const sandbox = sandboxView(row);
    const [parts, items, marks, standing, saved, ask] = await Promise.all([
      loadSandboxParts(tdb, part_type, sandbox.try_component_ids),
      // The sandbox's own newest catch: a probe of a proposed rule is never it (D5).
      newestOwnCatches(tdb, row.id),
      loadSandboxMarks(tdb, row.id),
      sandboxStanding(tdb, row, part_type),
      loadSavedRender(tdb, part_type, row.base_version_id ?? null),
      readSandboxAsk(tdb, row),
    ]);
    // Phase 5: the Base it is on, whether it is behind, its renders and the saved state beside it.
    sandbox.base = standing.base ? { version_id: standing.base.id, version: standing.base.version, label: `Base v${standing.base.version}` } : null;
    sandbox.behind = standing.behind;
    // Phase 6: why Decide is refused (the button says it before it is pressed) and what it would be saved as.
    sandbox.decide_refusal = await decideRefusal(tdb, row, standing, part_type.name);
    sandbox.target = sandboxTarget({
      isBase: false, typeName: part_type.name, baseOn: standing.base, baseCurrent: standing.baseCurrent, typeCurrent: standing.typeCurrent,
      nextNumber: (Number(standing.typeCurrent?.version) || 0) + 1,
    });
    const renders = await loadSandboxRenders(tdb, row, parts);
    const it = items[0] ?? null;
    const caught = it ? {
      item_id: it.id, status: it.status, error: it.error ?? null,
      body_sha256: it.request?.body_sha256 ?? null, mark: it.request?.mark ?? null, summary: it.summary ?? null,
    } : null;
    return json({ sandbox, part_type, parts, catch: caught, marks: marks || [], renders, saved, counts, ask });
  }

  // --- operations on the sandbox's rules: all or nothing, rev-guarded --------
  if (action === "applyDrawingTemplateOps") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const row = await loadSandbox(tdb, String(body.id ?? "").trim());
    if (!row) return json({ error: "Sandbox not found" }, 404);
    if (!SANDBOX_OPEN.includes(row.state)) return json({ error: sandboxStateRefusal(row.state) }, 409);
    if (Number(body.rev) !== row.rev) return sandboxConflict(row);
    const ops = Array.isArray(body.ops) ? body.ops : [];
    // Phase 7: marks alone (rule_id null) are kept before a rule exists, so a reload and the Discard dialog see them;
    // the sandbox's rules, rev and catch do not move.
    const marksOnly = !ops.length && Array.isArray(body.marks) && body.marks.length > 0 && body.turn_id == null;
    if (!ops.length && !marksOnly) return json({ error: "No operations" }, 400);
    const prior = Array.isArray(row.operations) ? row.operations : [];
    if (prior.length + ops.length > SANDBOX_MAX_OPS) return json({ error: `At most ${SANDBOX_MAX_OPS} changes in one sandbox` }, 400);
    // A Base sandbox takes rule operations, a tolerance line and the sheet order, on the whole Base body (decision 5).
    if (row.level === "base") {
      if (marksOnly || body.turn_id != null) return json({ error: BASE_SANDBOX_REFUSAL }, 409);
      return await applyBaseSandboxOps(tdb, row, prior, ops);
    }
    // Add from the Ask (phase 7, Q22): the one rule of the thread's newest answer, as the engineer left it.
    // The rule passes checkRule below like any hand row's; Add closes the thread "added" (a second rule is a new thread).
    let addTurn: { open: any; newest: any } | null = null;
    if (body.turn_id != null) {
      const turnId = String(body.turn_id);
      const open = await openSandboxThread(tdb, row.id);
      if (!open) {
        const { data: t } = await tdb("drawing_spec_turns").select("id, thread_id").eq("id", turnId).eq("thread_key", changeThreadKey(row.id)).maybeSingle();
        if (!t) return json({ error: ASK_SENTENCES.not_found }, 404);
        const { data: f } = await tdb("drawing_spec_turns").select("thread_closed_reason, thread_moved").eq("id", t.thread_id).maybeSingle();
        return json({ error: ASK_SENTENCES.closed, thread_closed: f?.thread_closed_reason ?? null, moved: f?.thread_moved ?? null }, 409);
      }
      const nowMs = Date.now();
      if (pendingTurn(open.turns, nowMs)) return json({ error: ASK_SENTENCES.pending }, 409);
      const newest = newestAnswered(open.turns, nowMs);
      if (!newest || newest.id !== turnId) return json({ error: ASK_SENTENCES.stale }, 409);
      const cmp: any = compareSandboxBase(open.first.thread_base, await sandboxAskFacts(tdb, row));
      if (cmp.moved) {
        await closeSandboxThread(tdb, row.id, cmp.reason, cmp.words);
        return json({ error: "The sandbox changed; the conversation is closed", thread_closed: cmp.reason, moved: cmp.words }, 409);
      }
      const want = newest.proposal?.rule?.id ?? null;
      // The rule itself, not only its id: the proposal with select terms removed (the chips' ×), nothing added or
      // changed, so every figure in it is one the guard passed (Q19; review fix).
      if (!want || ops.length !== 1 || ops[0]?.op !== "add_rule" || ops[0]?.rule?.id !== want || !isTrimmedProposal(ops[0]?.rule, newest.proposal.rule)) {
        return json({ error: "Add takes the one rule of the newest answer" }, 400);
      }
      addTurn = { open, newest };
    }
    if (marksOnly) return await keepSandboxMarks(tdb, session, row, body.marks);
    const applied: any = applyRuleOps(row.body, ops);
    if (!applied.ok) {
      const errors = applied.errors as any[];
      return json({ error: errors.map((e) => `change ${e.index + 1}: ${e.error}`).join("; "), errors }, 400);
    }
    // Marks travel on their op (rule_id = the op's rule) or beside the ops.
    const rawMarks: any[] = [];
    for (const op of ops) {
      if (Array.isArray(op?.marks)) for (const m of op.marks) rawMarks.push({ ...(m || {}), rule_id: m?.rule_id ?? op?.rule?.id ?? null });
    }
    if (Array.isArray(body.marks)) rawMarks.push(...body.marks);
    const checked = await sandboxMarkRows(tdb, session, row, rawMarks);
    if (checked instanceof Response) return checked;
    const markRows = checked;
    const stored = ops.map((op: any) => { const { marks: _marks, ...rest } = op || {}; return rest; });
    // The marks go in first: if they cannot be stored nothing is written and
    // the page's rev still holds; if the guarded write then loses, they are
    // taken out again. The sandbox is never ahead of its marks.
    let markIds: string[] = [];
    if (markRows.length) {
      const { data: ins, error: mErr } = await tdb("drawing_template_marks").insert(markRows).select("id");
      if (mErr) return json({ error: `Marks not saved: ${mErr.message}` }, 500);
      markIds = ((ins || []) as any[]).map((r) => r.id);
    }
    // Add carries the thread's sentences into the sandbox's request (D13): his words of every Send, one line.
    const askLine = addTurn ? addTurn.open.turns.filter((t: any) => t.answered_at && !t.error).map((t: any) => String(t.prompt ?? "").trim()).filter(Boolean).join(" / ") : "";
    const next = await writeSandbox(tdb, row, {
      operations: [...prior, ...stored], body: applied.body, body_sha256: await canonicalSha(applied.body),
      ...(addTurn ? { request: appendRequest(row.request ?? null, askLine) } : {}),
    });
    if (!next && markIds.length) await tdb("drawing_template_marks").delete().in("id", markIds);
    if (!next) return sandboxConflict(await loadSandbox(tdb, row.id));
    // A mark kept before its rule existed (rule_id null, phase 7) is the same mark now carried by its rule: one row.
    const ruled = markRows.filter((m) => m.rule_id != null).map((m) => `${m.component_id}|${m.cad_sha256}|${m.hole_id}`);
    if (ruled.length) {
      const { data: loose } = await tdb("drawing_template_marks").select("id, component_id, cad_sha256, hole_id").eq("change_id", row.id).is("rule_id", null);
      const drop = ((loose || []) as any[]).filter((m) => ruled.includes(`${m.component_id}|${m.cad_sha256}|${m.hole_id}`)).map((m) => m.id);
      if (drop.length) await tdb("drawing_template_marks").delete().in("id", drop);
    }
    if (addTurn) {
      await closeSandboxThread(tdb, row.id, "added", null);
      await tdb("drawing_spec_turns").update({ accepted: true }).eq("id", addTurn.newest.id).eq("thread_key", addTurn.open.key).is("accepted", null);
    } else {
      // A hand edit moves the rules under an open Ask: its thread is closed (ASK_THREAD §7, Q22).
      await closeSandboxThread(tdb, row.id, "moved", SANDBOX_MOVED_WORDS.rev);
    }
    await cancelQueuedTryItems(tdb, row, next);
    return json({ sandbox: await sandboxAnswer(tdb, next), marks: await loadSandboxMarks(tdb, row.id), ...(addTurn ? { thread_closed: "added" } : {}) });
  }

  // --- take one change back out: the rest replayed from the start ------------
  if (action === "removeDrawingTemplateOp") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const row = await loadSandbox(tdb, String(body.id ?? "").trim());
    if (!row) return json({ error: "Sandbox not found" }, 404);
    if (!SANDBOX_OPEN.includes(row.state)) return json({ error: sandboxStateRefusal(row.state) }, 409);
    if (Number(body.rev) !== row.rev) return sandboxConflict(row);
    const prior = Array.isArray(row.operations) ? row.operations : [];
    const index = Number(body.index);
    if (!Number.isInteger(index) || index < 0 || index >= prior.length) return json({ error: "No such change" }, 400);
    const rest = prior.filter((_: any, i: number) => i !== index);
    if (row.level === "base") return await removeBaseSandboxOp(tdb, row, prior, index);
    const replay: any = applyRuleOps(row.start_body, rest);
    if (!replay.ok) {
      const lines = describeRuleOps(row.start_body, prior);
      const first = (replay.errors as any[])[0];
      // first.index counts in the list without the removed op; name it in the CHANGE list as shown.
      const broken = first.index >= index ? first.index + 1 : first.index;
      return json({
        error: `Taking out "${lines[index]}" breaks change ${broken + 1} "${lines[broken]}": ${first.error}`,
        errors: replay.errors,
      }, 400);
    }
    const next = await writeSandbox(tdb, row, {
      operations: rest, body: replay.body, body_sha256: await canonicalSha(replay.body),
    });
    if (!next) return sandboxConflict(await loadSandbox(tdb, row.id));
    // A mark whose rule is gone no longer says where a rule came from.
    const live = new Set((replay.body.rules as any[]).map((r) => r.id));
    const { data: ruled } = await tdb("drawing_template_marks").select("id, rule_id").eq("change_id", row.id).not("rule_id", "is", null);
    const gone = ((ruled || []) as any[]).filter((m) => !live.has(m.rule_id)).map((m) => m.id);
    if (gone.length) await tdb("drawing_template_marks").delete().in("id", gone);
    // A hand edit moves the rules under an open Ask: its thread is closed (ASK_THREAD §7, Q22).
    await closeSandboxThread(tdb, row.id, "moved", SANDBOX_MOVED_WORDS.rev);
    await cancelQueuedTryItems(tdb, row, next);
    return json({ sandbox: await sandboxAnswer(tdb, next), marks: await loadSandboxMarks(tdb, row.id) });
  }

  // --- rename a sandbox --------------------------------------------------------
  if (action === "renameDrawingTemplateSandbox") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const row = await loadSandbox(tdb, String(body.id ?? "").trim());
    if (!row) return json({ error: "Sandbox not found" }, 404);
    if (!SANDBOX_OPEN.includes(row.state)) return json({ error: sandboxStateRefusal(row.state) }, 409);
    if (Number(body.rev) !== row.rev) return sandboxConflict(row);
    const name = String(body.name ?? "").trim().replace(/\s+/g, " ");
    if (!name) return json({ error: "Name required" }, 400);
    if (name.length > 80) return json({ error: "Name too long" }, 400);
    const next = await writeSandbox(tdb, row, { name });
    if (!next) return sandboxConflict(await loadSandbox(tdb, row.id));
    return json({ sandbox: await sandboxAnswer(tdb, next) });
  }

  // --- the parts beside the type's own that the catch also runs on -----------
  if (action === "setDrawingTemplateTryParts") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const row = await loadSandbox(tdb, String(body.id ?? "").trim());
    if (!row) return json({ error: "Sandbox not found" }, 404);
    if (!SANDBOX_OPEN.includes(row.state)) return json({ error: sandboxStateRefusal(row.state) }, 409);
    if (row.level === "base") return json({ error: BASE_SANDBOX_REFUSAL }, 409);
    if (Number(body.rev) !== row.rev) return sandboxConflict(row);
    const raw = Array.isArray(body.component_ids) ? body.component_ids : [];
    const ids = [...new Set(raw.map((v: unknown) => String(v ?? "").trim()).filter(Boolean))] as string[];
    if (ids.length > SANDBOX_MAX_TRY_PARTS) return json({ error: `At most ${SANDBOX_MAX_TRY_PARTS} parts to try on` }, 400);
    if (ids.length) {
      const { data: found } = await tdb("bom_components").select("id").in("id", ids);
      if (((found || []) as any[]).length !== ids.length) return json({ error: "Part not found" }, 404);
    }
    const next = await writeSandbox(tdb, row, { try_component_ids: ids });
    if (!next) return sandboxConflict(await loadSandbox(tdb, row.id));
    return json({ sandbox: await sandboxAnswer(tdb, next) });
  }

  // --- discard: the sandbox stays as a record; its queued work is cancelled --
  if (action === "discardDrawingTemplateChange") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const row = await loadSandbox(tdb, String(body.id ?? "").trim());
    if (!row) return json({ error: "Sandbox not found" }, 404);
    if (!SANDBOX_OPEN.includes(row.state)) return json({ error: sandboxStateRefusal(row.state) }, 409);
    if (Number(body.rev) !== row.rev) return sandboxConflict(row);
    const next = await writeSandbox(tdb, row, { state: "discarded" });
    if (!next) return sandboxConflict(await loadSandbox(tdb, row.id));
    await closeSandboxThread(tdb, row.id, "discarded", null);
    // A row the worker is drawing now: its job is failed first, so the worker's
    // next step, upload or finish is refused and nothing more is written for it.
    const discardedAt = new Date().toISOString();
    const { data: live } = await tdb("drawing_template_items").select("id, job_id").eq("change_id", row.id)
      .in("status", ["queued", "running"]).not("job_id", "is", null);
    const liveJobIds = ((live || []) as any[]).map((i) => i.job_id);
    if (liveJobIds.length) {
      const { data: liveJobs } = await tdb("drawing_render_jobs").select("id, steps, status").in("id", liveJobIds).eq("status", "running");
      for (const j of (liveJobs || []) as any[]) {
        await tdb("drawing_render_jobs").update(renderFailPatch(j.steps, SANDBOX_DISCARDED_REASON, discardedAt)).eq("id", j.id).eq("status", "running");
      }
    }
    await tdb("drawing_template_items").update({ status: "cancelled", finished_at: discardedAt })
      .eq("change_id", row.id).in("status", ["queued", "running"]);
    // Its renders go (its own and its preview's); no version number is consumed; the row stays as the record that it was tried (§5.4).
    const renders = await removeSandboxRenders(tdb, row.id);
    return json({ ok: true, renders });
  }

  // --- phase 7: the sandbox Ask's Discard: the thread ends, the sandbox does not move ----
  // { id, after_turn_id? } → { ok, thread_closed: "discarded" }. Refused while an answer is being written,
  // or when the page's newest answer is not the thread's (stale).
  if (action === "discardDrawingRuleThread") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const row = await loadSandbox(tdb, String(body.id ?? "").trim());
    if (!row) return json({ error: "Sandbox not found" }, 404);
    const open = await openSandboxThread(tdb, row.id);
    if (!open) return json({ error: ASK_SENTENCES.closed, thread_closed: null }, 409);
    const nowMs = Date.now();
    const dead = deadTurnIds(open.turns, nowMs);
    if (dead.length) {
      await tdb("drawing_spec_turns").update({ error: ASK_ERRORS.dead }).in("id", dead).is("answered_at", null).is("error", null);
      open.turns = open.turns.map((t) => (dead.includes(t.id) ? { ...t, error: ASK_ERRORS.dead } : t));
    }
    if (pendingTurn(open.turns, nowMs)) return json({ error: ASK_SENTENCES.pending }, 409);
    const newest = newestAnswered(open.turns, nowMs);
    if (body.after_turn_id != null && String(body.after_turn_id) !== (newest?.id ?? null)) return json({ error: ASK_SENTENCES.stale }, 409);
    if (newest) await tdb("drawing_spec_turns").update({ accepted: false }).eq("id", newest.id).eq("thread_key", open.key).is("accepted", null);
    await closeSandboxThread(tdb, row.id, "discarded", null);
    return json({ ok: true, thread_closed: "discarded" });
  }

  // --- ask the engine which holes each rule takes, on every part -------------
  if (action === "requestDrawingTemplateCatch") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const row = await loadSandbox(tdb, String(body.id ?? "").trim());
    if (!row) return json({ error: "Sandbox not found" }, 404);
    if (!SANDBOX_OPEN.includes(row.state)) return json({ error: sandboxStateRefusal(row.state) }, 409);
    if (row.level === "base") return json({ error: BASE_SANDBOX_REFUSAL }, 409);
    const view = await loadPartTypeView(tdb, { includeRetired: true, ids: [row.part_type_id] });
    const part_type = view.part_types[0] ?? null;
    if (!part_type) return json({ error: "Part type not found" }, 404);
    const all = await loadSandboxParts(tdb, part_type, Array.isArray(row.try_component_ids) ? row.try_component_ids : []);
    const parts = all.filter((p) => p.cad_sha256 && p.cad_file_id && p.cad_model_revision_id);
    if (!parts.length) return json({ error: "No part with a released STEP" }, 409);
    let mark: any = null;
    if (body.mark != null) {
      const component_id = String(body.mark?.component_id ?? "").trim();
      const hole_id = String(body.mark?.hole_id ?? "").trim();
      if (!component_id || !hole_id || hole_id.length > 40) return json({ error: "A mark names a part and a hole" }, 400);
      if (!parts.some((p) => p.component_id === component_id)) return json({ error: "The marked part is not in this sandbox" }, 400);
      mark = { component_id, hole_id };
    }
    // Phase 7 (D5): a probe counts a proposed rule appended last to the sandbox's rules, before Add. It is
    // checked as Add would check it (checkRule on the type's edges, an id the rules do not hold); nothing is written
    // to the sandbox, and no reader of the sandbox's own catch sees it.
    let probe_rule: any = null;
    if (body.probe_rule != null) {
      if (row.state !== "sandbox") return json({ error: sandboxStateRefusal(row.state) }, 409);
      if (!body.probe_rule || typeof body.probe_rule !== "object" || Array.isArray(body.probe_rule)) return json({ error: "probe_rule must be a rule" }, 400);
      const rule = normaliseRule(body.probe_rule);
      const rb = normaliseRuleBody(row.body);
      const errs = checkRule(rule, rb.edges);
      if (errs.length) return json({ error: errs.join("; ") }, 400);
      if (rb.rules.some((r: any) => r.id === rule.id)) return json({ error: "The sandbox already holds a rule with this id" }, 400);
      probe_rule = rule;
    }
    // Features first: the pump hands out features before catches, so a part
    // read for the first time is cached before this catch runs.
    const queued_features = await queueFeatureItems(tdb, session, parts);
    const at = new Date().toISOString();
    // The newest catch is the one the page waits on: an older queued one OF THE SAME KIND is replaced
    // (a probe replaces probes, the sandbox's catch its own; D5).
    await cancelQueuedCatches(tdb, row.id, probe_rule != null, at);
    const { data: item, error } = await tdb("drawing_template_items").insert({
      purpose: "catch", part_type_id: row.part_type_id, change_id: row.id,
      parts: parts.map((p) => ({
        component_id: p.component_id, cad_model_revision_id: p.cad_model_revision_id,
        cad_file_id: p.cad_file_id, cad_sha256: p.cad_sha256,
      })),
      request: { body_sha256: row.body_sha256 ?? null, mark, ...(probe_rule ? { probe_rule } : {}) },
      status: "queued", requested_by: session.uid ?? null, requested_by_label: actorLabel(session),
    }).select("id").maybeSingle();
    if (error || !item) return json({ error: error?.message || "Catch not queued" }, 400);
    return json({ item_id: item.id, queued_features, probe: probe_rule != null });
  }

  // --- one catch and its job (the page polls this every 1.5 s) ---------------
  if (action === "getDrawingTemplateCatch") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const id = String(body.item_id ?? "").trim();
    if (!id) return json({ error: "Catch not found" }, 404);
    await expireDrawingRenderJobs(tdb, session);
    const { data: item } = await tdb("drawing_template_items").select(TEMPLATE_CATCH_FIELDS).eq("id", id).maybeSingle();
    if (!item || item.purpose !== "catch") return json({ error: "Catch not found" }, 404);
    let job: any = null;
    if (item.job_id) {
      const { data: jr } = await tdb("drawing_render_jobs").select(RENDER_JOB_LIST_FIELDS).eq("id", item.job_id).maybeSingle();
      if (jr) [job] = await withRenderJobContext(tdb, [jr]);
    }
    return json({ item, job: job ?? null });
  }

  // ==========================================================================
  // Drawing Templates phase 5 — the sandbox draws (docs/DRAWING_TEMPLATES.md
  // §4.4: Render, Try on, Compare, Bring up). Rushroom only; none is a
  // supplier action and none is heavy (the render is the worker's).
  // ==========================================================================

  // --- Render: the reference alone, or the parts named, with the working copy
  // as the type body. One `try` item per part through the pump; the item holds
  // the fingerprint it was asked on, so it reads stale after the next change.
  if (action === "requestDrawingTemplateSandboxRender") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    let row = await loadSandbox(tdb, String(body.id ?? "").trim());
    if (!row) return json({ error: "Sandbox not found" }, 404);
    if (!SANDBOX_OPEN.includes(row.state)) return json({ error: sandboxStateRefusal(row.state) }, 409);
    if (row.level === "base") return json({ error: BASE_SANDBOX_REFUSAL }, 409);
    if (body.rev != null && body.rev !== "" && Number(body.rev) !== row.rev) return sandboxConflict(row);
    const view = await loadPartTypeView(tdb, { includeRetired: true, ids: [row.part_type_id] });
    const part_type = view.part_types[0] ?? null;
    if (!part_type) return json({ error: "Part type not found" }, 404);
    if (!part_type.reference) return json({ error: "No reference" }, 409);
    // The Base it is drawn on: the version the sandbox was made on. A sandbox
    // from before that was recorded is given today's Base here, in a write
    // guarded on the column still being empty (its rev does not move).
    if (!row.base_version_id) {
      const baseNow = await loadBaseRow(tdb);
      if (!baseNow?.spec?.current_version_id || !baseNow.version) return json({ error: "No Base" }, 409);
      await tdb("drawing_template_changes").update({ base_version_id: baseNow.spec.current_version_id })
        .eq("id", row.id).in("state", SANDBOX_OPEN).is("base_version_id", null);
      row = await loadSandbox(tdb, row.id);
      if (!row || !SANDBOX_OPEN.includes(row.state)) return json({ error: "Sandbox not found" }, 404);
    }
    const baseVersion = await loadSpecVersion(tdb, row.base_version_id);
    if (!baseVersion) return json({ error: "No Base" }, 409);
    if (!row.body_sha256) return json({ error: "The sandbox has no fingerprint; change a rule and render again" }, 409);
    const raw = Array.isArray(body.component_ids) ? body.component_ids : [];
    let ids = [...new Set(raw.map((v: unknown) => String(v ?? "").trim()).filter(Boolean))] as string[];
    if (!ids.length) ids = [part_type.reference.component_id];
    if (ids.length > SANDBOX_MAX_TRY_PARTS + 1) return json({ error: `At most ${SANDBOX_MAX_TRY_PARTS + 1} parts in one render` }, 400);
    const all = await loadSandboxParts(tdb, part_type, Array.isArray(row.try_component_ids) ? row.try_component_ids : []);
    const partOf = new Map<string, any>(all.map((p) => [p.component_id, p]));
    if (ids.some((cid) => !partOf.has(cid))) return json({ error: "Part is not on this sandbox" }, 400);
    const skipped: any[] = [];
    const want: any[] = [];
    for (const cid of ids) {
      const p = partOf.get(cid);
      if (!p.cad_sha256 || !p.cad_file_id || !p.cad_model_revision_id) skipped.push({ component_id: cid, reason: "No CAD" });
      else want.push(p);
    }
    const items: any[] = [];
    if (want.length) {
      const at = new Date().toISOString();
      const wantIds = want.map((p) => p.component_id);
      // A queued render of the same part is replaced; one already running for
      // this very fingerprint is the answer (the worker is on it).
      await tdb("drawing_template_items").update({ status: "cancelled", finished_at: at })
        .eq("change_id", row.id).eq("purpose", "try").eq("status", "queued").in("component_id", wantIds);
      const { data: running } = await tdb("drawing_template_items").select("id, component_id, spec_version_id, cad_sha256, request")
        .eq("change_id", row.id).eq("purpose", "try").eq("status", "running").in("component_id", wantIds);
      const rows: any[] = [];
      for (const p of want) {
        const same = ((running || []) as any[]).find((it) => it.component_id === p.component_id
          && it.request?.body_sha256 === row.body_sha256 && it.spec_version_id === row.base_version_id
          && String(it.cad_sha256 ?? "").toLowerCase() === p.cad_sha256);
        if (same) { items.push({ item_id: same.id, component_id: p.component_id }); continue; }
        rows.push({
          purpose: "try", part_type_id: row.part_type_id, change_id: row.id, spec_version_id: row.base_version_id,
          component_id: p.component_id, cad_model_revision_id: p.cad_model_revision_id, cad_file_id: p.cad_file_id, cad_sha256: p.cad_sha256,
          request: { body_sha256: row.body_sha256, base_version: baseVersion.version, is_reference: p.is_reference === true, cad_revision: p.cad_revision ?? null },
          status: "queued", requested_by: session.uid ?? null, requested_by_label: actorLabel(session),
        });
      }
      if (rows.length) {
        const { data: ins, error } = await tdb("drawing_template_items").insert(rows).select("id, component_id");
        if (error) return json({ error: error.message }, 400);
        for (const it of (ins || []) as any[]) items.push({ item_id: it.id, component_id: it.component_id });
      }
      // In the order asked.
      items.sort((a, b) => ids.indexOf(a.component_id) - ids.indexOf(b.component_id));
      // Compare's saved side: the reference on this Base alone, drawn once.
      if (wantIds.includes(part_type.reference.component_id)) await queueReferenceOnBase(tdb, session, part_type, row);
    }
    return json({ items, skipped });
  }

  // --- Compare: the saved state beside the sandbox on the reference, and the
  // differing rows in words. The diff is the drawing surface's (one
  // implementation, _shared/drawing-spec-core.mjs). Reads only.
  if (action === "getDrawingTemplateSandboxCompare") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const row = await loadSandbox(tdb, String(body.id ?? "").trim());
    if (!row) return json({ error: "Sandbox not found" }, 404);
    if (row.level === "base") return json({ error: BASE_SANDBOX_REFUSAL }, 409);
    const view = await loadPartTypeView(tdb, { includeRetired: true, ids: [row.part_type_id] });
    const part_type = view.part_types[0] ?? null;
    if (!part_type) return json({ error: "Part type not found" }, 404);
    // The saved side is the reference on the Base version the sandbox is on:
    // never a render on another Base (its differences are not the sandbox's).
    const [saved, baseOn] = await Promise.all([
      loadSavedRender(tdb, part_type, row.base_version_id ?? null),
      row.base_version_id ? loadSpecVersion(tdb, row.base_version_id) : null,
    ]);
    const saved_base = baseOn?.version != null ? `Base v${baseOn.version}` : "Base";
    const saved_pending = saved ? false : await savedRenderPending(tdb, part_type, row.base_version_id ?? null);
    // The sandbox's side: its newest render of the reference that has sheets
    // (a pass or a failed verify), whatever its state — the page words a stale one.
    let sandbox: any = null;
    if (part_type.reference) {
      const { data: rows } = await tdb("drawing_template_items").select(TEMPLATE_RENDER_FIELDS)
        .eq("change_id", row.id).eq("purpose", "try").eq("status", "done").eq("component_id", part_type.reference.component_id)
        .order("created_at", { ascending: false }).limit(20);
      const it = ((rows || []) as any[]).find((r) => r.job_id && (r.summary?.verdict === "pass" || r.summary?.verdict === "fail"));
      if (it) {
        sandbox = {
          item_id: it.id, job_id: it.job_id,
          state: sandboxRenderState(it, { bodySha: row.body_sha256, baseVersionId: row.base_version_id, cadSha: part_type.reference.sha256 }),
          verdict: it.summary.verdict, finished_at: it.finished_at ?? null,
          base_version_id: it.spec_version_id ?? null,
        };
      }
    }
    const savedOut = saved ? { label: saved.label, job_id: saved.job_id, finished_at: saved.finished_at, verify_ok: saved.verify_ok } : null;
    const empty = { saved: savedOut, saved_base, saved_pending, sandbox, head: [], lines: [], touched: [], counts: null, rows_missing: null };
    if (!saved || !sandbox) return json(empty);
    const { data: jobs, error: jErr } = await tdb("drawing_render_jobs").select("id, result").in("id", [saved.job_id, sandbox.job_id]);
    if (jErr) return json({ error: jErr.message }, 400);
    const resultOf = new Map<string, any>(((jobs || []) as any[]).map((j) => [j.id, j.result]));
    // null = the list was not read (never an empty list: that would read as every row added or removed).
    const [savedRows, sandboxRows] = await Promise.all([
      readJobDimensions(resultOf.get(saved.job_id)), readJobDimensions(resultOf.get(sandbox.job_id)),
    ]);
    const sides: any = compareSides({
      savedRows, sandboxRows, savedBaseId: saved.base_version_id ?? null,
      // The sandbox's render says which Base it was drawn on; a stale one may be on an earlier Base.
      sandboxBaseId: sandbox.base_version_id ?? null,
    });
    if (!sides.diff) return json({ ...empty, rows_missing: sides.rows_missing });
    const diff = diffDimensionLists(savedRows, sandboxRows);
    return json({
      ...empty,
      // A sandbox render is composed: front and bottom are the datum edges by definition.
      head: describeDiffHead(diff), lines: describeDiffRows(diff, { composed: true }), touched: diffTouchedKeys(diff), counts: diff.counts,
    });
  }

  // --- Bring up: the sandbox's operations replayed on the newer version (the
  // Base's, or the type's once a type has one). An operation that no longer
  // fits is listed; nothing is written until every one of those is dropped.
  if (action === "bringUpDrawingTemplateSandbox") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const row = await loadSandbox(tdb, String(body.id ?? "").trim());
    if (!row) return json({ error: "Sandbox not found" }, 404);
    if (row.state !== "sandbox") return json({ error: sandboxStateRefusal(row.state) }, 409);
    if (Number(body.rev) !== row.rev) return sandboxConflict(row);
    const isBaseLevel = row.level === "base";
    const { data: pt } = isBaseLevel ? { data: null } : await tdb("part_types").select("id, name").eq("id", row.part_type_id).maybeSingle();
    const standing = await sandboxStanding(tdb, row, pt);
    if (!standing.behind) return json({ error: "Nothing to bring up" }, 409);
    const drop = new Set((Array.isArray(body.drop) ? body.drop : []).map((v: unknown) => Number(v)).filter((v: number) => Number.isInteger(v)));
    const blocked = standing.replay.blocked as any[];
    const left = blocked.filter((b) => !drop.has(b.index));
    if (left.length) {
      return json({ error: `${left.length} ${left.length === 1 ? "change no longer fits" : "changes no longer fit"}`, blocked }, 409);
    }
    const prior = Array.isArray(row.operations) ? row.operations : [];
    const next = await writeSandbox(tdb, row, {
      start_body: standing.targetStart, operations: standing.replay.kept.map((i) => prior[i]),
      body: standing.replay.body, body_sha256: await canonicalSha(standing.replay.body),
      base_version_id: standing.baseCurrent?.id ?? row.base_version_id ?? null,
      // A Base sandbox starts from the Base itself; a type's from its type's current version.
      started_from_version_id: isBaseLevel ? standing.baseCurrent?.id ?? row.started_from_version_id ?? null : standing.typeCurrent?.id ?? null,
    }, ["sandbox"]);
    if (!next) return sandboxConflict(await loadSandbox(tdb, row.id));
    // A mark whose rule is gone no longer says where a rule came from (as removeDrawingTemplateOp).
    const live = new Set(((Array.isArray(standing.replay.body?.rules) ? standing.replay.body.rules : []) as any[]).map((r) => r.id));
    const { data: ruled } = await tdb("drawing_template_marks").select("id, rule_id").eq("change_id", row.id).not("rule_id", "is", null);
    const gone = ((ruled || []) as any[]).filter((m) => !live.has(m.rule_id)).map((m) => m.id);
    if (gone.length) await tdb("drawing_template_marks").delete().in("id", gone);
    // What was asked of the sandbox as it was is no longer wanted (its probes too), nor the Ask on it (Q22).
    await tdb("drawing_template_items").update({ status: "cancelled", finished_at: new Date().toISOString() })
      .eq("change_id", row.id).in("purpose", ["try", "catch"]).eq("status", "queued");
    await closeSandboxThread(tdb, row.id, "moved", SANDBOX_MOVED_WORDS.rev);
    return json({ sandbox: await sandboxAnswer(tdb, next), marks: await loadSandboxMarks(tdb, row.id), dropped: blocked.map((b) => b.line) });
  }

  // --- two versions of one template, compared in words ----------------------
  if (action === "compareDrawingTemplateVersions") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const [from, to] = await Promise.all([
      loadSpecVersion(tdb, String(body.from_version_id ?? "").trim() || null),
      loadSpecVersion(tdb, String(body.to_version_id ?? "").trim() || null),
    ]);
    if (!from || !to) return json({ error: "Version not found" }, 404);
    if (from.name !== to.name) return json({ error: "Versions of different templates" }, 400);
    return json({
      from: { id: from.id, version: from.version }, to: { id: to.id, version: to.version },
      // In words per rule over every key of the two bodies (§6): never refuses, never lists operations.
      lines: compareTemplateVersions(from.body, to.body),
    });
  }

  // ==========================================================================
  // Drawing Templates phase 6 — Decide and Save (docs/DRAWING_TEMPLATES.md §5,
  // §6). Rushroom only, every action; none is a supplier action and none is
  // heavy (the renders are the worker's). A sandbox is put forward, its
  // preview draws one row per drawing and per part without one, and Save
  // writes the version in one database function.
  // ==========================================================================

  // --- Decide: put the sandbox forward (§5.1). Refused with the reason while
  // it is behind, or while another sandbox of the same rule set, or of the
  // Base, is put forward. At most 12 rows: the whole preview is queued at once.
  if (action === "decideDrawingTemplateSandbox") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const row = await loadSandbox(tdb, String(body.id ?? "").trim());
    if (!row) return json({ error: "Sandbox not found" }, 404);
    if (row.state !== "sandbox") return json({ error: sandboxStateRefusal(row.state) }, 409);
    if (Number(body.rev) !== row.rev) return sandboxConflict(row);
    const { data: pt } = row.part_type_id ? await tdb("part_types").select("id, name").eq("id", row.part_type_id).maybeSingle() : { data: null };
    // A sandbox from before its Base was recorded (0072) is given today's Base, as its first Render does: a
    // preview row names the Base version it is asked on. Guarded on the column still being empty; the rev does not move.
    if (!row.base_version_id) {
      const baseNow = await loadBaseRow(tdb);
      if (!baseNow?.version) return json({ error: "No Base" }, 409);
      await tdb("drawing_template_changes").update({ base_version_id: baseNow.version.id }).eq("id", row.id).eq("state", "sandbox").is("base_version_id", null);
      row.base_version_id = baseNow.version.id;
    }
    const standing = await sandboxStanding(tdb, row, pt);
    const refusal = await decideRefusal(tdb, row, standing, pt?.name ?? null);
    if (refusal) return json({ error: refusal }, 409);
    // One act in the database (drawing_template_decide, 0073): under the
    // organisation's lock the put-forward sandboxes are read again, both rules
    // are judged (one of a rule set; never a Base change and a type change
    // together) and the state moves. Two Decides can no longer cross: the
    // cross rule has no index, and a stamp taken here is not commit order.
    const { data: decided, error: mErr } = await db.rpc("drawing_template_decide", { p_org: organizationId, p_id: row.id, p_rev: row.rev });
    if (mErr) {
      const msg = String(mErr.message || "");
      if (!/TEMPLATE_DECIDE: crossed|duplicate key|unique/i.test(msg)) return json({ error: msg || "Not put forward" }, 400);
      const { data: put } = await tdb("drawing_template_changes").select("id, name, level, part_type_id, put_forward_at").eq("state", "put_forward");
      const why = await crossRefusal(tdb, row, ((put || []) as any[]).filter((c) => c.id !== row.id), pt?.name ?? null);
      return json({ error: why || "Another sandbox is put forward" }, 409);
    }
    const next = (decided as any)?.ok === true ? await loadSandbox(tdb, row.id) : null;
    if (!next || next.state !== "put_forward") return sandboxConflict(await loadSandbox(tdb, row.id));
    // Put forward, the sandbox takes no Ask (D17): an open thread on it is closed (Q22).
    await closeSandboxThread(tdb, row.id, "moved", SANDBOX_MOVED_WORDS.state);
    let pv = await previewAnswer(tdb, next);
    if (pv.answer.rows.length <= PREVIEW_ASK_ABOVE) {
      try { await queuePreviewItems(tdb, session, next); } catch (e) { return json({ error: `Preview not queued: ${(e as Error).message}` }, 400); }
      pv = await previewAnswer(tdb, next);
    }
    const sandbox = await sandboxAnswer(tdb, next);
    return json({ sandbox, preview: { sandbox, ...pv.answer } });
  }

  // --- Back to sandbox: returns to play and keeps the record (the done rows stay) ---
  if (action === "returnDrawingTemplateSandbox") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const row = await loadSandbox(tdb, String(body.id ?? "").trim());
    if (!row) return json({ error: "Sandbox not found" }, 404);
    if (row.state !== "put_forward") return json({ error: "The sandbox is not put forward" }, 409);
    if (Number(body.rev) !== row.rev) return sandboxConflict(row);
    const next = await writeSandbox(tdb, row, { state: "sandbox", put_forward_at: null }, ["put_forward"]);
    if (!next) return sandboxConflict(await loadSandbox(tdb, row.id));
    await cancelQueuedPreviewItems(tdb, row.id);
    return json({ sandbox: await sandboxAnswer(tdb, next) });
  }

  // --- the preview: one item per row through the pump. `only` is a sample
  // (stored on the sandbox), `rest` every row that is not fresh, neither: all.
  if (action === "requestDrawingTemplatePreview") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    // Phase 8 (S7): Preview the rest of a saved version that is still current.
    if (body.version_id != null && body.version_id !== "") return await previewTheRest(tdb, session, String(body.version_id).trim());
    let row = await loadSandbox(tdb, String(body.id ?? "").trim());
    if (!row) return json({ error: "Sandbox not found" }, 404);
    if (row.state !== "put_forward") return json({ error: "The sandbox is not put forward" }, 409);
    if (body.rev != null && body.rev !== "" && Number(body.rev) !== row.rev) return sandboxConflict(row);
    const only = Array.isArray(body.only) ? [...new Set(body.only.map((k: unknown) => String(k ?? "").trim()).filter(Boolean))] as string[] : null;
    if (only && only.length > 2000) return json({ error: "Too many rows in one sample" }, 400);
    if (only) {
      // The sample is the sandbox's own fact (its rev does not move: nothing the page holds changed).
      await tdb("drawing_template_changes").update({ preview_sample: only }).eq("id", row.id).eq("state", "put_forward");
      row = (await loadSandbox(tdb, row.id)) ?? row;
    } else if (body.rest !== true && row.preview_sample != null) {
      // Every row asked: the sample is what was LAST asked, so an older one is
      // forgotten ("Preview the rest" keeps it: the sample was still what was asked).
      await tdb("drawing_template_changes").update({ preview_sample: null }).eq("id", row.id).eq("state", "put_forward");
      row = (await loadSandbox(tdb, row.id)) ?? row;
    }
    let done: any;
    try { done = await queuePreviewItems(tdb, session, row, { only, rest: body.rest === true }); }
    catch (e) { return json({ error: `Preview not queued: ${(e as Error).message}` }, 400); }
    const pv = await previewAnswer(tdb, row);
    return json({ queued: done.queued, skipped: done.skipped, estimate_seconds: done.estimate_seconds, preview: { sandbox: await sandboxAnswer(tdb, row), ...pv.answer } });
  }

  // --- cancel what is still queued of a preview (a row the worker has taken finishes) ---
  if (action === "cancelDrawingTemplatePreview") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const row = await loadSandbox(tdb, String(body.id ?? "").trim());
    if (!row) return json({ error: "Sandbox not found" }, 404);
    return json({ cancelled: await cancelQueuedPreviewItems(tdb, row.id) });
  }

  // --- the preview as the page reads it (polled while it runs); with
  // version_id: the Proof of a saved version, read only (§6).
  if (action === "getDrawingTemplatePreview") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const version_id = String(body.version_id ?? "").trim();
    if (version_id) {
      const version = await loadTemplateVersion(tdb, version_id);
      if (!version) return json({ error: "Version not found" }, 404);
      const change = version.change_id ? await loadSandbox(tdb, version.change_id) : null;
      if (!change) return json({ error: "No proof recorded for this version" }, 404);
      const { data: cat } = await tdb("drawing_render_specs").select("name, title, level, part_type_id").eq("name", version.name).maybeSingle();
      // The rows of that Save: the items of its sandbox asked on the content that was saved. A
      // type version made by a Base Save reads the rows of its own type in the Base's preview.
      let iq = tdb("drawing_template_items").select(PREVIEW_ITEM_FIELDS).eq("change_id", change.id).eq("purpose", "preview")
        .in("status", ["done", "skipped"]).order("created_at", { ascending: false }).limit(1000);
      if (change.level === "base" && cat?.level === "type" && cat.part_type_id) iq = iq.eq("part_type_id", cat.part_type_id);
      const { data: itemRows } = await iq;
      const newest = new Map<string, any>();
      for (const it of (itemRows || []) as any[]) {
        const key = it.request?.key;
        if (!key || newest.has(key) || (it.request?.body_sha256 ?? null) !== (change.body_sha256 ?? null)) continue;
        newest.set(key, it);
      }
      const its = [...newest.values()];
      const compIds = [...new Set(its.map((it) => it.component_id).filter(Boolean))];
      const drawingIds = [...new Set(its.map((it) => it.drawing_id).filter(Boolean))];
      const [{ data: comps }, { data: drws }] = await Promise.all([
        compIds.length ? tdb("bom_components").select("id, part_number, name").in("id", compIds) : { data: [] },
        drawingIds.length ? tdb("drawings").select("id, drawing_number").in("id", drawingIds) : { data: [] },
      ]);
      const compOf = new Map<string, any>(((comps || []) as any[]).map((c) => [c.id, c]));
      const drwOf = new Map<string, any>(((drws || []) as any[]).map((d) => [d.id, d]));
      const rows = its.map((it) => {
        const sum = it.status === "done" && it.summary && typeof it.summary === "object" ? it.summary : null;
        const reason = it.status === "skipped" ? String(it.error || "Skipped") : null;
        const kind = it.request?.kind ?? (it.drawing_id ? "drawing" : "part");
        return {
          key: it.request.key, item_id: it.id, part_type_id: it.part_type_id ?? null,
          part_number: compOf.get(it.component_id)?.part_number ?? null, name: compOf.get(it.component_id)?.name ?? null,
          cad_revision: it.request?.cad_revision ?? null, drawing_number: it.drawing_id ? drwOf.get(it.drawing_id)?.drawing_number ?? null : null,
          // issue_status stays null on purpose: the status read today is not the status at that Save.
          issue: it.request?.issue ?? null, issue_status: null, on_label: it.request?.on_label ?? null, kind,
          dimensions: { before: sum?.rows?.before ?? null, after: sum?.rows?.after ?? null },
          effect: sum ? (Array.isArray(sum.effect) ? sum.effect : []) : [{ text: reason, tone: "warn" }],
          verdict: sum?.verdict ?? null,
          verify: sum ? (sum.verdict === "pass" ? "PASS" : sum.verdict === "fail" ? "FAIL" : String(sum.failure || "Not drawn")) : "Skipped",
          state: sum ? "fresh" : "skipped", reason,
          no_difference: sum && kind !== "part" ? (sum.no_difference === true ? true : sum.no_difference === false ? false : null) : null,
          sampled: it.request?.sampled === true, is_reference: false,
        };
      }).sort((a, b) => String(a.part_number ?? "").localeCompare(String(b.part_number ?? ""), undefined, { numeric: true }));
      const counts: any = previewCounts(rows);
      // The figure is the coverage the Save recorded, never a count over the
      // rows that happen to be stored: a row that was not asked has no item, and
      // a sampled Save would read here as a whole proof. A type version made by
      // a Base Save has no coverage of its own: its group in the Base version's.
      let cov: any = version.coverage && typeof version.coverage === "object" ? version.coverage : null;
      const baseCov: any = !cov && version.base_version_id ? (await loadTemplateVersion(tdb, version.base_version_id))?.coverage ?? null : null;
      if (!cov && change.level === "base" && cat?.level === "type" && Array.isArray(baseCov?.groups)) {
        const g = baseCov.groups.find((x: any) => x && x.part_type_id === cat.part_type_id);
        if (g) cov = { rows: g.rows, previewed: g.previewed, pass: counts.pass, fail: g.fail, failure: 0 };
      }
      const line = proofSummaryLine(cov) ?? previewSummaryLine(counts);
      // A Base version's Proof is grouped as its preview was, from the stored groups.
      const proofGroups = cat?.level === "base" && Array.isArray(cov?.groups) && cov.groups.length ? cov.groups.map((g: any) => {
        const n = Number(g.rows) || 0, done = Number(g.previewed) || 0, bad = Number(g.fail) || 0;
        const words = [`${n} ${n === 1 ? "row" : "rows"}`];
        if (bad) words.push(`${bad} FAIL`);
        if (done < n) words.push(`${done} of ${n} previewed`);
        return { part_type_id: g.part_type_id ?? null, name: g.name ?? (g.part_type_id ? "Type" : "No part type"), rows: n, previewed: done, fail: bad, line: words.join(" · "), warn: bad > 0 || done < n };
      }) : null;
      const baseN = version.base_version_id ? (await loadSpecVersion(tdb, version.base_version_id))?.version ?? null : null;
      const label = cat?.level === "base" ? templateLine({ kind: "template", level: "base", version: version.version })
        : templateLine({ kind: "template", level: "type", typeName: cat?.title ?? version.name, version: version.version, baseVersion: baseN });
      return json({
        version: { id: version.id, version: version.version, label, coverage: version.coverage ?? null },
        target: { label, version: version.version, from: null }, changes: version.note ? [String(version.note)] : [],
        counts, summary_line: line.text, warn: line.warn, estimate_seconds: 0, ask: false, groups: proofGroups, rows, stale: false,
        sample: [], save: { allowed: false, why: null }, read_only: true,
      });
    }
    const row = await loadSandbox(tdb, String(body.id ?? "").trim());
    if (!row) return json({ error: "Sandbox not found" }, 404);
    await expireDrawingRenderJobs(tdb, session);
    await closeOrphanTemplateItems(tdb);
    const pv = await previewAnswer(tdb, row);
    return json({ sandbox: await sandboxAnswer(tdb, row), ...pv.answer });
  }

  // --- one row of a preview, opened: the current sheets beside the candidate's,
  // the verify lines and the changed rows in words. Reads only.
  if (action === "getDrawingTemplatePreviewRow") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const item_id = String(body.item_id ?? "").trim();
    const { data: item } = item_id ? await tdb("drawing_template_items").select(PREVIEW_ITEM_FIELDS).eq("id", item_id).maybeSingle() : { data: null };
    if (!item || item.purpose !== "preview") return json({ error: "Row not found" }, 404);
    const { data: job } = item.job_id ? await tdb("drawing_render_jobs").select("id, mode, result").eq("id", item.job_id).maybeSingle() : { data: null };
    const res = job?.result && typeof job.result === "object" ? job.result : {};
    const a = res.artifacts && typeof res.artifacts === "object" ? res.artifacts : {};
    const [bSigned, cSigned] = await Promise.all([
      a.before ? signRenderArtifacts({ artifacts: a.before }) : null,
      signRenderArtifacts({ artifacts: a.candidate ?? {} }),
    ]);
    const ask = item.request || {};
    const cand = res.candidate && typeof res.candidate === "object" ? res.candidate : {};
    const verifyFacts = cand.verify && typeof cand.verify === "object" && !Array.isArray(cand.verify) ? cand.verify : null;
    const findings: string[] = [];
    if (typeof cand.failure === "string" && cand.failure.trim()) findings.push(cand.failure.trim());
    for (const f of Array.isArray(cand.rule_findings) ? cand.rule_findings : []) if (f && !findings.includes(String(f))) findings.push(String(f));
    for (const f of Array.isArray(cand.shall_be?.findings) ? cand.shall_be.findings : []) if (f) findings.push(String(f));
    const sum = item.summary && typeof item.summary === "object" ? item.summary : null;
    for (const f of [...(sum?.unmatched?.rules ?? []), ...(sum?.unmatched?.overrides ?? [])]) findings.push(`Unmatched: ${f}`);
    for (const f of sum?.wall_flags?.new ?? []) findings.push(`Wall flag: ${f}`);
    let head: any[] = [], lines: string[] = [], touched: any[] = [];
    if (a.before) {
      const [beforeRows, afterRows] = await Promise.all([
        a.before.dimensions ? readJobDimensions({ artifacts: { dimensions: a.before.dimensions } }) : null,
        a.candidate?.dimensions ? readJobDimensions({ artifacts: { dimensions: a.candidate.dimensions } }) : null,
      ]);
      if (!beforeRows || !afterRows) lines = ["Rows not read"];
      else {
        const diff = diffDimensionLists(beforeRows, afterRows);
        // A candidate is composed: front and bottom are the datum edges by definition.
        head = describeDiffHead(diff); lines = describeDiffRows(diff, { composed: true }); touched = diffTouchedKeys(diff);
      }
    }
    return json({
      item_id: item.id, key: ask.key ?? null, item_status: item.status,
      before: bSigned ? { caption: [ask.issue ? `Issue ${ask.issue}` : null, ask.on_label].filter(Boolean).join(" · "), pngs: bSigned.pngs } : null,
      candidate: { caption: ask.candidate_label ?? "Candidate", pdf: cSigned.pdf, pngs: cSigned.pngs, entities: cSigned.entities, dimensions: cSigned.dimensions },
      // Read by drVerifyLines either way: the facts themselves, and under `verify` as a job result holds them.
      verify: verifyFacts ? { ...verifyFacts, verify: verifyFacts } : null,
      findings, head, lines, touched,
    });
  }

  // --- the facts of a Save, for its modal (§5.4): what would be written, on what proof ---
  if (action === "previewDrawingTemplateSave") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const row = await loadSandbox(tdb, String(body.id ?? "").trim());
    if (!row) return json({ error: "Sandbox not found" }, 404);
    const f = await saveFacts(tdb, row);
    // The page's own rev and the name as typed: what is left is what Save itself would answer.
    const check: any = f.checksWith(row.rev, f.confirmName);
    const word = f.isBase ? "Base" : String(f.scope.typeName ?? "");
    const baseLabel = f.isBase ? null : (f.scope.baseOn?.version != null ? `Base v${f.scope.baseOn.version}` : "Base");
    const from = f.target.from;
    const verify = previewVerifyWords(f.counts);
    const cover: any = coverageOf({ counts: f.counts, groups: f.pv.answer.groups ?? [] });
    const plan: any[] = f.isBase ? fanOutPlan({ baseFrom: f.baseNow?.version ?? null, baseTo: f.target.version, types: f.typeSets }) : [];
    return json({
      title: `Save ${word} v${f.target.version}`, word,
      rule_set: f.isBase ? `Base ${from ? `${from} → ` : ""}v${f.target.version}` : `${word} ${from ? `${from} → ` : ""}v${f.target.version} · ${baseLabel}`,
      changes: f.pv.answer.changes,
      previewed: previewedWords(cover), previewed_warn: f.counts.previewed < f.counts.rows,
      verify: verify.text, verify_warn: verify.warn,
      drafts: f.drafts ? `${f.drafts} · v${f.target.version} available` : "0", released: String(f.released),
      request: row.request ?? "",
      restored: row.restore_version_id ? await (async () => { const v = await loadSpecVersion(tdb, row.restore_version_id); return v ? `v${v.version}` : null; })() : null,
      refusal: check.no_change ? "No change" : check.ok ? null : String(check.error),
      refusal_reason: check.reason ?? null,
      confirm: f.reasons.length ? { word: f.confirmName, reasons: f.reasons.map((r: string) => confirmReasonWords(r, { counts: f.counts, nothing: f.nothing, catchDiffers: f.catchN })) } : null,
      fan_out: f.isBase ? plan.map((p) => ({ part_type_id: p.part_type_id, name: p.title ?? p.name, from: `v${p.from.version}`, to: `v${p.version}` })) : null,
      dropped_overrides: f.overrides,
      version: f.target.version, rev: row.rev,
    });
  }

  // --- Save (§5.4): steps 1 to 3 over facts read fresh (saveChecks), step 4 in
  // ONE database function (drawing_template_save, 0073): the version rows, the
  // catalogue pointers guarded on what was read here, and the sandbox's state.
  // For a Base: the Base's next version and, in the same act, the next version
  // of every type with its body unchanged. After Save no drawing has moved.
  // Step 5 (the carry on the drawing a sandbox came from) waits for phase 8.
  if (action === "saveDrawingTemplateChange") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const row = await loadSandbox(tdb, String(body.id ?? "").trim());
    if (!row) return json({ error: "Sandbox not found" }, 404);
    const request = body.request == null ? null : String(body.request).trim().slice(0, 400) || null;
    const f = await saveFacts(tdb, row);
    const check: any = f.checksWith(body.rev, String(body.confirm ?? "").trim());
    if (check.no_change) return json({ no_change: true });
    if (!check.ok) {
      if (check.conflict) return sandboxConflict(row);
      return json({ error: check.error, ...(check.reason ? { reason: check.reason } : {}) }, check.status);
    }
    // What the page sends is its acknowledgement, never the list that is acted
    // on: the only rules a Base Save takes out of a type are the overrides of
    // the Base rules it removes, as the server reads them (f.overrides), and the
    // preview drew every type without them. Anything else asked is refused.
    const asked = (Array.isArray(body.drop) ? body.drop : [])
      .map((d: any) => ({ part_type_id: String(d?.part_type_id ?? ""), rule_id: String(d?.rule_id ?? "") })).filter((d: any) => d.part_type_id && d.rule_id);
    const isOverride = (d: any) => (f.overrides as any[]).some((o) => String(o.part_type_id) === d.part_type_id && String(o.rule_id) === d.rule_id);
    if (f.isBase) {
      if (asked.some((d: any) => !isOverride(d))) return json({ error: "Only an override of a removed rule can be dropped" }, 400);
      const left = (f.overrides as any[]).filter((o) => !asked.some((d: any) => d.part_type_id === String(o.part_type_id) && d.rule_id === String(o.rule_id)));
      if (left.length) return json({ error: "Drop the overrides of removed rules first", dropped_overrides: left }, 409);
    }
    const drop = f.isBase ? (f.overrides as any[]).map((o) => ({ part_type_id: o.part_type_id, rule_id: o.rule_id })) : [];
    const at = new Date().toISOString();
    const who = { registered_by: String(session.email || session.uid || "portal"), author_user_id: session.uid ?? null, saved_by_label: actorLabel(session) };
    const coverage: any = coverageOf({
      counts: f.counts, groups: f.pv.answer.groups ?? [], sampled: Array.isArray(row.preview_sample) && f.counts.previewed < f.counts.rows,
      confirm: f.reasons, baseVersion: f.isBase ? f.target.version : f.scope.baseOn?.version ?? null,
      drafts: f.drafts, released: f.released, at,
    });
    const mainId = crypto.randomUUID();
    const versions: any[] = [];
    let fanOut: any[] = [];
    if (f.isBase) {
      const baseName = f.scope.sets.base?.spec?.name;
      if (!baseName || !f.baseNow) return json({ error: "No Base" }, 409);
      const { data: all } = await tdb("drawing_spec_versions").select("version").eq("name", baseName);
      versions.push({
        id: mainId, name: baseName, version: nextVersionNumber((all || []) as any[]), body: f.rebuilt, body_sha256: f.rebuiltSha, ...who,
        parent_version_id: row.started_from_version_id ?? f.baseNow.id, note: request, base_version_id: null, coverage,
        restored_from_version_id: row.restore_version_id ?? null, expect_current: f.baseNow.id, title: null, part_type_id: null,
      });
      // The same act: every type with a version moves to its next one, its body unchanged, on the new Base.
      fanOut = fanOutPlan({ baseFrom: f.baseNow.version, baseTo: versions[0].version, types: f.typeSets, drop });
      for (const t of fanOut) {
        versions.push({
          id: crypto.randomUUID(), name: t.name, version: t.version, body: t.body, body_sha256: await canonicalSha(t.body), ...who,
          parent_version_id: t.from.id, note: t.note, base_version_id: mainId, coverage: null,
          restored_from_version_id: null, expect_current: t.from.id, title: t.title, part_type_id: t.part_type_id,
        });
      }
    } else {
      const { data: pt } = await tdb("part_types").select("id, key, name, retired_at").eq("id", row.part_type_id).maybeSingle();
      if (!pt) return json({ error: "Part type not found" }, 404);
      if (pt.retired_at) return json({ error: "Part type is retired" }, 409);
      if (!row.base_version_id) return json({ error: "No Base" }, 409);
      // The rule set's name is born at the first version and kept after it: the
      // type's key, or the key suffixed when the catalogue or a stored version
      // already bears it (a Mac file named like the type, the Base's own name).
      // A bare key would meet that row for ever ("has a newer version" on every
      // Save) and number the type's versions after the other spec's.
      const setName = f.scope.sets.types.get(pt.id)?.spec?.name ?? partTypeKey(pt.key, await takenSpecNames(tdb));
      const { data: all } = await tdb("drawing_spec_versions").select("version").eq("name", setName);
      versions.push({
        id: mainId, name: setName, version: nextVersionNumber((all || []) as any[]), body: f.rebuilt, body_sha256: f.rebuiltSha, ...who,
        parent_version_id: row.started_from_version_id ?? null, note: request, base_version_id: row.base_version_id, coverage,
        restored_from_version_id: row.restore_version_id ?? null, expect_current: f.typeNow?.id ?? null, title: pt.name, part_type_id: pt.id,
      });
    }
    // expect_base: a type Save is refused in the database when the Base moved under it (drawing_template_save, 0073).
    const p = { change: { id: row.id, rev: row.rev, saved_version_id: mainId, request, expect_base: f.isBase ? null : row.base_version_id }, versions };
    const { data: saved, error: sErr } = await db.rpc("drawing_template_save", { p_org: organizationId, p });
    if (sErr) {
      const msg = String(sErr.message || "");
      if (/TEMPLATE_SAVE: sandbox moved/.test(msg)) return sandboxConflict(await loadSandbox(tdb, row.id));
      // A name another row took between the read above and the write: nothing to preview again, the next Save picks a free one.
      if (/TEMPLATE_SAVE: name taken/.test(msg)) return json({ error: "Not saved", reason: "That template name was taken meanwhile; save again" }, 409);
      if (/TEMPLATE_SAVE: crossed/.test(msg)) {
        const { data: put } = await tdb("drawing_template_changes").select("id, name, level, part_type_id, put_forward_at").eq("state", "put_forward");
        const why = await crossRefusal(tdb, row, ((put || []) as any[]).filter((c) => c.id !== row.id), f.scope.typeName ?? null);
        return json({ error: "Not saved", reason: why || "Another sandbox is put forward" }, 409);
      }
      if (/TEMPLATE_SAVE: base moved/.test(msg)) return json({ error: "Preview again", reason: "The Base has a newer version" }, 409);
      if (/TEMPLATE_SAVE: types moved/.test(msg)) return json({ error: "Preview again", reason: "A part type has a newer version" }, 409);
      if (/TEMPLATE_SAVE: pointer moved|duplicate key|unique/i.test(msg)) {
        return json({ error: "Preview again", reason: f.isBase ? "The Base has a newer version" : `${f.scope.typeName} has a newer version` }, 409);
      }
      return json({ error: msg || "Not saved" }, 400);
    }
    if (!saved || (saved as any).ok !== true) return sandboxConflict(await loadSandbox(tdb, row.id));
    const main = versions[0];
    const label = f.isBase ? templateLine({ kind: "template", level: "base", version: main.version })
      : templateLine({ kind: "template", level: "type", typeName: f.scope.typeName, version: main.version, baseVersion: f.scope.baseOn?.version ?? null });
    try {
      await db.from("platform_audit").insert({
        actor_user_id: session.uid ?? null, actor_email: session.email ?? null, action: "drawing_template_saved",
        target_organization_id: organizationId,
        detail: {
          rule_set: main.name, level: f.isBase ? "base" : "type", from: f.target.from, to: main.version, version_id: main.id,
          base_version: coverage.base_version, change_id: row.id, coverage, confirm: f.reasons,
          fan_out: fanOut.map((t) => ({ name: t.name, from: t.from.version, to: t.version, note: t.note })),
          restored_from_version_id: row.restore_version_id ?? null,
        },
      });
    } catch { /* the version row itself is the record */ }
    // Phase 8 (S12, D9): the drawing this sandbox came from gets its carry onto the saved version,
    // after the Save and not atomic with it; the answer says whether it was written.
    const carry = await carryAfterSave(tdb, session, row, main.id);
    return json({
      version: { id: main.id, version: main.version, label },
      fan_out: fanOut.map((t) => ({ part_type_id: t.part_type_id, name: t.title ?? t.name, version: t.version })),
      carry,
    });
  }

  // --- Restore vN (§6): a sandbox holding vN's content copied as stored. It
  // goes through Decide like any change and saves as the next number.
  if (action === "restoreDrawingTemplateVersion") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const version = await loadTemplateVersion(tdb, String(body.version_id ?? "").trim() || null);
    if (!version) return json({ error: "Version not found" }, 404);
    const { data: cat } = await tdb("drawing_render_specs").select("name, level, part_type_id, current_version_id").eq("name", version.name).maybeSingle();
    if (!cat || (cat.level !== "base" && cat.level !== "type")) return json({ error: "Not a template of Drawing Templates" }, 400);
    if (cat.current_version_id === version.id) return json({ error: `v${version.version} is the current version` }, 409);
    const baseNow = await loadBaseRow(tdb);
    if (!baseNow?.version) return json({ error: "No Base" }, 409);
    if (cat.level === "type") {
      const { data: pt } = await tdb("part_types").select("id, retired_at").eq("id", cat.part_type_id).maybeSingle();
      if (!pt) return json({ error: "Part type not found" }, 404);
      if (pt.retired_at) return json({ error: "Part type is retired" }, 409);
    }
    const name = (String(body.name ?? "").trim().replace(/\s+/g, " ") || `Restore v${version.version}`).slice(0, 80);
    const content = version.body ?? {};
    const { data: row, error } = await tdb("drawing_template_changes").insert({
      level: cat.level, part_type_id: cat.level === "type" ? cat.part_type_id : null, name,
      started_from_version_id: cat.current_version_id ?? null, base_version_id: baseNow.version.id,
      start_body: content, operations: [], body: content, body_sha256: await canonicalSha(content),
      origin: "restore", restore_version_id: version.id, state: "sandbox", rev: 1, try_component_ids: [],
      created_by: session.uid ?? null, created_by_label: actorLabel(session),
    }).select(TEMPLATE_CHANGE_FIELDS).maybeSingle();
    if (error || !row) return json({ error: error?.message || "Sandbox not created" }, 400);
    return json({ sandbox: await sandboxAnswer(tdb, row) });
  }

  // ==========================================================================
  // PROP-015: Configure-to-Order Variant BOM actions
  // ==========================================================================

  // --- Family: add a configuration attribute to a product_family component ---
  if (action === "addFamilyAttribute") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { family_id, name, display_name, is_required, sort_order } = body;
    if (!family_id || !name || !display_name) return json({ error: "family_id, name and display_name required" }, 400);
    const { data: fam } = await tdb("bom_components").select("type").eq("id", family_id).maybeSingle();
    if (!fam || fam.type !== "product_family") return json({ error: "Component is not a product_family" }, 400);
    const { data, error } = await tdb("family_attributes").insert({
      family_id, name: String(name).trim(), display_name: String(display_name).trim(),
      is_required: is_required !== false,
      sort_order: Number(sort_order) || 0,
    }).select("id").maybeSingle();
    if (error) return json({ error: error.message }, 400);
    return json({ id: data.id });
  }

  // --- Family: list attributes (with values nested) for a family ------------
  if (action === "listFamilyAttributes") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { family_id } = body;
    if (!family_id) return json({ error: "family_id required" }, 400);
    const { data: attrs, error: ae } = await tdb("family_attributes")
      .select("id, name, display_name, is_required, sort_order")
      .eq("family_id", family_id).order("sort_order").order("created_at");
    if (ae) return json({ error: ae.message }, 400);
    if (!attrs?.length) return json({ attributes: [] });
    const attrIds = attrs.map((a: any) => a.id);
    const { data: vals } = await tdb("family_attribute_values")
      .select("id, attribute_id, value, label, sort_order")
      .in("attribute_id", attrIds).order("sort_order").order("created_at");
    const valsByAttr: Record<string, any[]> = {};
    (vals || []).forEach((v: any) => {
      if (!valsByAttr[v.attribute_id]) valsByAttr[v.attribute_id] = [];
      valsByAttr[v.attribute_id].push(v);
    });
    const attributes = attrs.map((a: any) => ({ ...a, values: valsByAttr[a.id] || [] }));
    return json({ attributes });
  }

  // --- Family: add a value to an attribute ----------------------------------
  if (action === "addFamilyAttributeValue") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { attribute_id, value, label, sort_order } = body;
    if (!attribute_id || !value || !label) return json({ error: "attribute_id, value and label required" }, 400);
    const { data, error } = await tdb("family_attribute_values").insert({
      attribute_id, value: String(value).trim(), label: String(label).trim(),
      sort_order: Number(sort_order) || 0,
    }).select("id").maybeSingle();
    if (error) return json({ error: error.message }, 400);
    return json({ id: data.id });
  }

  // --- Family: delete an attribute value ------------------------------------
  if (action === "deleteFamilyAttributeValue") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { value_id } = body;
    if (!value_id) return json({ error: "value_id required" }, 400);
    const { error } = await tdb("family_attribute_values").delete().eq("id", value_id);
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  // --- Family: delete an attribute (and all its values) --------------------
  if (action === "deleteFamilyAttribute") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { attribute_id } = body;
    if (!attribute_id) return json({ error: "attribute_id required" }, 400);
    await tdb("family_attribute_values").delete().eq("attribute_id", attribute_id);
    const { error } = await tdb("family_attributes").delete().eq("id", attribute_id);
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  // --- Family: set or clear variant_condition on an existing edge -----------
  // --- BOM: change the quantity on one edge (PROP-037) ----------------------
  // Edge-scoped like every other edge operation: this changes how many of the
  // child this ONE parent uses. Other assemblies using the same component keep
  // their own quantities.
  if (action === "setEdgeQuantity") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { edge_id, quantity } = body;
    if (!edge_id) return json({ error: "edge_id required" }, 400);
    const qty = Number(quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      return json({ error: "Quantity must be a number greater than zero." }, 400);
    }
    const { data: edge } = await tdb("bom_edges")
      .select("id, parent_id, child_id, quantity").eq("id", edge_id).is("effective_to", null).maybeSingle();
    if (!edge) return json({ error: "Edge not found or no longer active" }, 404);
    if (Number(edge.quantity) === qty) return json({ ok: true, changed: false });

    const { error } = await tdb("bom_edges").update({ quantity: qty }).eq("id", edge_id);
    if (error) return json({ error: error.message }, 400);

    // Audit the change against the child component, matching how moves are logged.
    const { data: comp } = await tdb("bom_components")
      .select("part_number, oem_number, name, description, type, lifecycle_status")
      .eq("id", edge.child_id).maybeSingle();
    const { data: parent } = await tdb("bom_components").select("name").eq("id", edge.parent_id).maybeSingle();
    if (comp) {
      try {
        await tdb("bom_component_history").insert({
          component_id: edge.child_id, changed_at: new Date().toISOString(),
          changed_by: session.uid || null, change_type: "updated",
          part_number: comp.part_number, oem_number: comp.oem_number,
          name: comp.name, description: comp.description,
          type: comp.type, lifecycle_status: comp.lifecycle_status,
          notes: `Quantity changed from ${edge.quantity} to ${qty} in "${parent?.name ?? "assembly"}"`,
        });
      } catch { /* non-fatal — the quantity is already saved */ }
    }
    return json({ ok: true, changed: true, quantity: qty });
  }

  // PROP-056: where this occurrence is actually fitted. Edge-scoped, because
  // the same part can be hub-fitted under one parent and site-fitted under
  // another. null clears it back to "not decided".
  if (action === "setEdgeFittingStage") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { edge_id } = body;
    if (!edge_id) return json({ error: "edge_id required" }, 400);
    const raw = body.fitting_stage;
    const stage = raw === null || raw === undefined || raw === "" ? null : String(raw);
    if (stage !== null && !FITTING_STAGES.includes(stage)) {
      return json({ error: `fitting_stage must be one of ${FITTING_STAGES.join(", ")}, or null` }, 400);
    }
    const { data: edge } = await tdb("bom_edges")
      .select("id, parent_id, child_id, fitting_stage").eq("id", edge_id).is("effective_to", null).maybeSingle();
    if (!edge) return json({ error: "Edge not found or no longer active" }, 404);
    // PROP-068: an In-the-box child may carry Hub/Site too — the LED profile's
    // clips come loose in the box and are fitted on site.
    if ((edge.fitting_stage ?? null) === stage) return json({ ok: true, changed: false, fitting_stage: stage });

    const { error } = await tdb("bom_edges").update({ fitting_stage: stage }).eq("id", edge_id);
    if (error) return json({ error: error.message }, 400);

    // Audited against the child, the same way a quantity change is — moving a
    // part from hub to site changes what ships loose, which is exactly the kind
    // of decision someone will later need to trace.
    const { data: comp } = await tdb("bom_components")
      .select("part_number, oem_number, name, description, type, lifecycle_status")
      .eq("id", edge.child_id).maybeSingle();
    const { data: parent } = await tdb("bom_components").select("name").eq("id", edge.parent_id).maybeSingle();
    if (comp) {
      try {
        await tdb("bom_component_history").insert({
          component_id: edge.child_id, changed_at: new Date().toISOString(),
          changed_by: session.uid || null, change_type: "updated",
          part_number: comp.part_number, oem_number: comp.oem_number,
          name: comp.name, description: comp.description,
          type: comp.type, lifecycle_status: comp.lifecycle_status,
          // "—" means nothing is done to it — picked as is (decided 2026-10-07).
          notes: `Fitted ${FITTING_STAGE_LABEL[stage as string] ?? "as is (nothing done)"} (was ${FITTING_STAGE_LABEL[edge.fitting_stage as string] ?? "as is (nothing done)"}) in "${parent?.name ?? "assembly"}"`,
        });
      } catch { /* non-fatal — the stage is already saved */ }
    }
    return json({ ok: true, changed: true, fitting_stage: stage });
  }

  if (action === "setEdgeCondition") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { edge_id, variant_condition } = body;
    if (!edge_id) return json({ error: "edge_id required" }, 400);
    if (variant_condition != null) {
      // A stocked variant is taken off the shelf whole, so a condition on one of its
      // links is never read; and a generic's variants follow it (0099).
      const { data: link } = await tdb("bom_edges").select("parent_id").eq("id", edge_id).maybeSingle();
      if (!link) return json({ error: "Link not found" }, 404);
      const [{ data: parent }, { data: kids }] = await Promise.all([
        tdb("bom_components").select("name, variant_of_id").eq("id", link.parent_id).maybeSingle(),
        tdb("bom_components").select("id").eq("variant_of_id", link.parent_id).not("lifecycle_status", "in", "(inactive,replaced)").limit(1),
      ]);
      if (parent?.variant_of_id || (kids || []).length) {
        return json({ error: `${parent?.name ?? "This assembly"} is ${parent?.variant_of_id ? "a stocked variant" : "a generic with stocked variants"}: a stocked variant cannot hold a condition.` }, 400);
      }
    }
    const { error } = await db.from("bom_edges")
      .update({ variant_condition: variant_condition ?? null })
      .eq("id", edge_id).eq("organization_id", organizationId);
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  // --- Family: resolve a variant — BFS filtered by variant_condition --------
  // Only edges where variant_condition IS NULL or ALL condition keys match selections
  // are traversed. Returns {nodes, edges} in the same shape as getBom.
  if (action === "resolveVariant") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { family_id, selections } = body;
    if (!family_id || !selections) return json({ error: "family_id and selections required" }, 400);
    const nodeMap: Record<string, any> = {};
    const resultEdges: any[] = [];
    const queue: Array<{ id: string; depth: number }> = [{ id: family_id, depth: 0 }];
    const visited = new Set<string>();
    while (queue.length > 0) {
      const batch = queue.splice(0, queue.length);
      const ids = batch.map((n: any) => n.id).filter((id: string) => !visited.has(id));
      if (!ids.length) break;
      ids.forEach((id: string) => visited.add(id));
      const { data: comps } = await tdb("bom_components")
        .select("id, part_number, name, type, lifecycle_status").in("id", ids);
      (comps || []).forEach((c: any) => { nodeMap[c.id] = c; });
      const currentDepth = batch[0].depth;
      if (currentDepth >= 10) continue;
      const { data: childEdges } = await db.from("bom_edges")
        .select("id, parent_id, child_id, quantity, reference_designator, variant_condition, is_reference")
        .in("parent_id", ids).is("effective_to", null).eq("organization_id", organizationId);
      (childEdges || []).forEach((e: any) => {
        const cond = e.variant_condition;
        const included = !cond || Object.entries(cond as Record<string, string>).every(([k, v]) => selections[k] === v);
        if (included) {
          resultEdges.push(e);
          if (!visited.has(e.child_id)) queue.push({ id: e.child_id, depth: currentDepth + 1 });
        }
      });
    }
    // Its routing lookup (PROP-030) was removed on 2026-10-28: it queried by the
    // BOM node id after 0019 moved routing to product families, so it never matched.
    return json({ nodes: Object.values(nodeMap), edges: resultEdges });
  }

  // --- Configurations: save a named configuration for a family --------------
  if (action === "saveConfiguration") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { family_id, name, selections, description, part_number } = body;
    if (!family_id || !name || !selections) return json({ error: "family_id, name and selections required" }, 400);
    // Dynamic BOM is retired (0088): only a product_family node takes a configuration, and none can be made.
    const { data: famNode } = await tdb("bom_components").select("type").eq("id", family_id).maybeSingle();
    if (!famNode || famNode.type !== "product_family") return json({ error: "Dynamic BOM is retired. Use variant groups and stocked variants on the Variants page." }, 410);
    // Validate required attributes are present
    const { data: requiredAttrs } = await tdb("family_attributes")
      .select("name, display_name").eq("family_id", family_id).eq("is_required", true);
    for (const attr of (requiredAttrs || [])) {
      if (!selections[attr.name]) return json({ error: `${attr.display_name} is required` }, 400);
    }
    const { data, error } = await tdb("saved_configurations").insert({
      family_id, name: String(name).trim(), selections,
      description: description || null,
      part_number: part_number ? String(part_number).trim() : null,
      created_by: session.uid || null,
    }).select("id").maybeSingle();
    if (error) return json({ error: error.message }, 400);
    return json({ id: data.id });
  }

  // --- Configurations: list saved configurations for a family ---------------
  if (action === "listConfigurations") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { family_id } = body;
    if (!family_id) return json({ error: "family_id required" }, 400);
    const { data, error } = await tdb("saved_configurations")
      .select("id, name, part_number, description, selections, created_at")
      .eq("family_id", family_id).order("created_at");
    if (error) return json({ error: error.message }, 400);
    return json({ configurations: data || [] });
  }

  // --- Configurations: delete a saved configuration -------------------------
  if (action === "deleteConfiguration") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { configuration_id } = body;
    if (!configuration_id) return json({ error: "configuration_id required" }, 400);
    const { error } = await tdb("saved_configurations").delete().eq("id", configuration_id);
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  // --- PROP-033: Materialise a saved configuration as a stocked SKU ---------
  if (action === "materialiseConfiguration") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { saved_configuration_id, name: requestedName, notes } = body;
    if (!saved_configuration_id) return json({ error: "saved_configuration_id required" }, 400);

    // Fetch the saved configuration (validates org ownership via tdb)
    const { data: cfg, error: cfgErr } = await tdb("saved_configurations")
      .select("id, family_id, name, selections, part_number, description")
      .eq("id", saved_configuration_id).maybeSingle();
    if (cfgErr || !cfg) return json({ error: cfgErr?.message ?? "Configuration not found" }, 404);
    // Dynamic BOM is retired (0088). A configuration on anything else made an empty retired article (0104 refuses its links).
    const { data: cfgFam } = await tdb("bom_components").select("type").eq("id", cfg.family_id).maybeSingle();
    if (!cfgFam || cfgFam.type !== "product_family") return json({ error: "Dynamic BOM is retired. Use Make variants on the Variants page." }, 410);

    // Derive part number and name from the request or fall back to config defaults
    const part_number = newPartNumber();
    const name = requestedName ? String(requestedName).trim() : String(cfg.name).trim();

    // Create the stocked variant as a sub_assembly bom_component
    const { data: comp, error: ce } = await tdb("bom_components").insert({
      part_number,
      name,
      type: "sub_assembly",
      make_or_buy: "assembled",
      lifecycle_status: "inactive",
      description: cfg.description || null,
      notes: notes ? String(notes).trim() : null,
      source_family_id: cfg.family_id,
      source_config_id: cfg.id,
      created_by: session.uid || null,
    }).select("id").maybeSingle();
    if (ce || !comp) return json({ error: ce?.message ?? "Component insert returned no data" }, 400);

    // Create Rev A version
    const { data: ver, error: ve } = await tdb("bom_component_versions").insert({
      component_id: comp.id, revision: "A",
      spec_summary: `Materialised from configuration "${cfg.name}"`,
      is_current: true, created_by: session.uid || null,
    }).select("id").maybeSingle();
    if (ve || !ver) return json({ error: ve?.message ?? "Version insert returned no data" }, 400);

    // Write history row
    try {
      await tdb("bom_component_history").insert({
        component_id: comp.id,
        changed_at: new Date().toISOString(),
        changed_by: session.uid || null,
        change_type: "version_bumped",
        part_number,
        name,
        type: "sub_assembly",
        lifecycle_status: "inactive",
        notes: `Revision A: Materialised from Dynamic BOM configuration "${cfg.name}"`,
      });
    } catch { /* non-fatal */ }

    // Resolve the BOM for this configuration using the same BFS logic as resolveVariant
    const selections = cfg.selections as Record<string, string>;
    const nodeMap: Record<string, any> = {};
    const resultEdges: any[] = [];
    const queue: Array<{ id: string; depth: number }> = [{ id: cfg.family_id, depth: 0 }];
    const visited = new Set<string>();
    while (queue.length > 0) {
      const batch = queue.splice(0, queue.length);
      const ids = batch.map((n: any) => n.id).filter((id: string) => !visited.has(id));
      if (!ids.length) break;
      ids.forEach((id: string) => visited.add(id));
      const { data: comps } = await tdb("bom_components")
        .select("id, part_number, name, type, lifecycle_status").in("id", ids);
      (comps || []).forEach((c: any) => { nodeMap[c.id] = c; });
      const currentDepth = batch[0].depth;
      if (currentDepth >= 10) continue;
      const { data: childEdges } = await db.from("bom_edges")
        .select("id, parent_id, child_id, quantity, reference_designator, variant_condition, is_reference")
        .in("parent_id", ids).is("effective_to", null).eq("organization_id", organizationId);
      (childEdges || []).forEach((e: any) => {
        const cond = e.variant_condition;
        const included = !cond || Object.entries(cond as Record<string, string>).every(([k, v]) => selections[k] === v);
        if (included) {
          resultEdges.push(e);
          if (!visited.has(e.child_id)) queue.push({ id: e.child_id, depth: currentDepth + 1 });
        }
      });
    }

    // Remove edges whose parent is the family root — the materialised SKU is the new root
    const directChildEdges = resultEdges.filter((e: any) => e.parent_id === cfg.family_id);
    // Remap direct children to point to the new materialised component; copy all other edges
    const today = new Date().toISOString().slice(0, 10);
    const edgesForInsert: any[] = directChildEdges.map((e: any) => ({
      parent_id: comp.id,
      child_id: e.child_id,
      quantity: e.quantity,
      reference_designator: e.reference_designator || null,
      effective_from: today,
      variant_condition: null,
      is_reference: e.is_reference === true,   // PROP-067
    }));
    // Copy deeper edges (non-root parents) as-is, unconditional
    const deeperEdges = resultEdges.filter((e: any) => e.parent_id !== cfg.family_id);
    for (const e of deeperEdges) {
      // Only insert if we haven't already copied this edge (dedup by parent+child)
      if (!edgesForInsert.find((x: any) => x.parent_id === e.parent_id && x.child_id === e.child_id)) {
        edgesForInsert.push({
          parent_id: e.parent_id,
          child_id: e.child_id,
          quantity: e.quantity,
          reference_designator: e.reference_designator || null,
          effective_from: today,
          variant_condition: null,
          is_reference: e.is_reference === true,   // PROP-067
        });
      }
    }
    if (edgesForInsert.length) {
      // PROP-036: give materialised edges a real position per parent, otherwise
      // they all land on the DEFAULT 0 and sibling order falls back to id.
      const nextByParent: Record<string, number> = {};
      edgesForInsert.forEach((e: any) => {
        nextByParent[e.parent_id] = (nextByParent[e.parent_id] ?? 0) + 10;
        e.sort_order = nextByParent[e.parent_id];
      });
      await tdb("bom_edges").insert(edgesForInsert);
    }

    return json({ id: comp.id, part_number, version_id: ver.id });
  }

  // --- PROP-033: List all materialised variants for a Dynamic BOM family -----
  if (action === "listVariantsByFamily") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { family_id } = body;
    if (!family_id) return json({ error: "family_id required" }, 400);
    const { data, error } = await tdb("bom_components")
      .select("id, part_number, name, type, make_or_buy, lifecycle_status, source_family_id, source_config_id, created_at")
      .eq("source_family_id", family_id)
      .order("created_at");
    if (error) return json({ error: error.message }, 400);
    // Enrich with config selections by joining saved_configurations
    const configIds = (data || []).map((c: any) => c.source_config_id).filter(Boolean);
    let configMap: Record<string, any> = {};
    if (configIds.length) {
      const { data: cfgs } = await tdb("saved_configurations")
        .select("id, name, selections").in("id", configIds);
      (cfgs || []).forEach((c: any) => { configMap[c.id] = c; });
    }
    const variants = (data || []).map((c: any) => ({
      ...c,
      config_name: configMap[c.source_config_id]?.name ?? null,
      config_selections: configMap[c.source_config_id]?.selections ?? null,
    }));
    return json({ variants });
  }

  // PROP-035's free-text group actions (createVariantGroup, listVariantGroups,
  // deleteVariantGroup, addVariantMember, removeVariantMember) are gone since
  // 2026-12-07 (Matte): families are changed on the Variants page, through
  // previewVariantChange / saveVariantChange, which show the impact first.

  // The Variants page, phase A (read only; docs/PLANNER_MAPPINGS.md "Variants
  // page", decided by Matte 2026-12-06). Coverage marks a gap red when a key the
  // storefront emits, or a cart has shown, blocks on it (missing_variant).
  if (action === "listVariantModel") {
    if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
    const [{ data: mappingRows, error: mappingErr }, live] = await Promise.all([
      tdb("planner_mappings").select("id, source_type, source_key, match, target_component_id").eq("is_active", true),
      liveKeys(tdb, fetchStorefrontKeys),
    ]);
    if (mappingErr) return json({ error: mappingErr.message }, 400);
    const storefront = { ok: live.storefront_ok };
    const covers = mappingLookup(mappingRows || []);
    const keys = live.keys.filter((k: any) => covers(k.source_type, k.source_key)?.match === "base");
    try {
      const model = await loadVariantModel(tdb, keys);
      // Phase B: the register is changed by admins only (Matte 2026-12-06).
      return json({ ...model, keys_checked: keys.length, storefront_ok: storefront.ok, can_edit_register: isAdmin });
    } catch (ex) {
      return json({ error: ex instanceof Error ? ex.message : String(ex) }, 400);
    }
  }

  if (action === "listComponentVariants") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { component_id } = body;
    if (!component_id) return json({ error: "component_id required" }, 400);
    // Find all groups this component belongs to
    const { data: myMemberships, error: me } = await tdb("component_variant_members")
      .select("group_id, variant_value").eq("component_id", component_id);
    if (me) return json({ error: me.message }, 400);
    // The part's own attributes and generic (0085), for the read-only Variants card.
    const { data: selfRow } = await tdb("bom_components").select("id, part_number, name, attributes, variant_of_id").eq("id", component_id).maybeSingle();
    let variantOf = null;
    if (selfRow?.variant_of_id) {
      const { data: g } = await tdb("bom_components").select("id, part_number, name").eq("id", selfRow.variant_of_id).maybeSingle();
      variantOf = g || null;
    }
    // Phase C: a generic (it holds a family link) offers Make variants, and lists its variants.
    const [{ count: familyLinks }, { data: variantRows }] = await Promise.all([
      tdb("bom_edges").select("id", { count: "exact", head: true }).eq("parent_id", component_id).is("effective_to", null).not("child_group_id", "is", null),
      tdb("bom_components").select("id, part_number, name, attributes, lifecycle_status").eq("variant_of_id", component_id).order("name"),
    ]);
    const component = selfRow ? {
      id: selfRow.id, attributes: selfRow.attributes || {}, variant_of: variantOf,
      is_generic: (familyLinks || 0) > 0, variants: variantRows || [],
    } : null;
    // The register, so the card can edit the part's attributes (phase B).
    const [{ data: regAttrs }, { data: regValues }] = await Promise.all([
      tdb("variant_attributes").select("id, key, label, kind, sort_order"),
      tdb("variant_attribute_values").select("id, attribute_id, value, label, sort_order, retired_at"),
    ]);
    const register = buildRegister(regAttrs || [], regValues || []);
    if (!myMemberships || myMemberships.length === 0) return json({ memberships: [], component, register });
    const groupIds = myMemberships.map((m: any) => m.group_id);
    // Fetch group metadata
    const { data: groups } = await tdb("component_variant_groups")
      .select("id, name, variant_attribute, attributes").in("id", groupIds);
    const groupMap: Record<string, any> = {};
    (groups || []).forEach((g: any) => { groupMap[g.id] = g; });
    // Fetch all siblings for each group
    const { data: allMembers } = await tdb("component_variant_members")
      .select("group_id, component_id, variant_value, sort_order")
      .in("group_id", groupIds).order("sort_order");
    const siblingIds = [...new Set((allMembers || []).map((m: any) => m.component_id))];
    const { data: siblingComps } = await tdb("bom_components")
      .select("id, part_number, name, lifecycle_status, attributes").in("id", siblingIds);
    const compMap: Record<string, any> = {};
    (siblingComps || []).forEach((c: any) => { compMap[c.id] = c; });
    const memberships = myMemberships.map((mm: any) => ({
      group: groupMap[mm.group_id],
      my_variant_value: mm.variant_value,
      siblings: (allMembers || [])
        .filter((m: any) => m.group_id === mm.group_id)
        .map((m: any) => ({ ...compMap[m.component_id], variant_value: m.variant_value, sort_order: m.sort_order }))
        .filter((m: any) => m.id),
    }));
    return json({ memberships, component, register });
  }

  // ==========================================================================
  // PROP-026: Component image gallery — paste, drop, or pick from disk
  // ==========================================================================

  if (action === "imageUploadUrl") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { component_id, fileName, contentType } = body;
    if (!component_id || !fileName) return json({ error: "component_id and fileName required" }, 400);
    const path = `component-images/${orgPrefix}${component_id}/${Date.now()}-${safeName(String(fileName))}`;
    const { data, error } = await db.storage.from(DOC_BUCKET).createSignedUploadUrl(path);
    if (error) return json({ error: error.message }, 500);
    return json({ signedUrl: data.signedUrl, token: data.token, path });
  }

  // PROP-074 — temporary upload for global cost import (no component scope).
  if (action === "importUploadUrl") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { fileName } = body;
    if (!fileName) return json({ error: "fileName required" }, 400);
    const path = `imports/${orgPrefix}${Date.now()}-${safeName(String(fileName))}`;
    const { data, error } = await db.storage.from(DOC_BUCKET).createSignedUploadUrl(path);
    if (error) return json({ error: error.message }, 500);
    return json({ signedUrl: data.signedUrl, token: data.token, path });
  }

  if (action === "addComponentImage") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { component_id, storage_path, file_name, content_type } = body;
    if (!component_id || !storage_path || !file_name) return json({ error: "component_id, storage_path, file_name required" }, 400);
    const { data, error } = await tdb("component_images").insert({
      component_id: String(component_id),
      storage_path: String(storage_path).slice(0, 400),
      file_name: String(file_name).slice(0, 200),
      content_type: String(content_type ?? "image/png").slice(0, 100),
      uploaded_by: session.uid || null,
    }).select("id").maybeSingle();
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true, id: data?.id });
  }

  if (action === "listComponentImages") {
    const { component_id } = body;
    if (!component_id) return json({ error: "component_id required" }, 400);
    const { data, error } = await tdb("component_images")
      .select("id, storage_path, file_name, content_type, uploaded_at")
      .eq("component_id", component_id)
      .order("uploaded_at", { ascending: true });
    if (error) return json({ error: error.message }, 500);
    const rows = data ?? [];
    let imgSigned: Record<string, string> = {};
    if (rows.length) {
      const { data: signed } = await db.storage.from(DOC_BUCKET)
        .createSignedUrls(rows.map((r: any) => r.storage_path), 60 * 60);
      imgSigned = Object.fromEntries((signed ?? []).map((x: any) => [x.path, x.signedUrl]));
    }
    const images = rows.map((img: any) => ({ ...img, url: imgSigned[img.storage_path] ?? "" }));
    return json({ images });
  }

  if (action === "deleteComponentImage") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { image_id } = body;
    if (!image_id) return json({ error: "image_id required" }, 400);
    const { data: img } = await tdb("component_images")
      .select("storage_path").eq("id", image_id).maybeSingle();
    if (img?.storage_path) {
      await db.storage.from(DOC_BUCKET).remove([img.storage_path]);
    }
    const { error } = await tdb("component_images").delete().eq("id", image_id);
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  // --- Component metadata (PROP-031) ---------------------------------------
  if (action === "getComponentMetadata") {
    const { component_id } = body;
    if (!component_id) return json({ error: "component_id required" }, 400);
    const { data, error } = await tdb("component_metadata")
      .select("*").eq("component_id", component_id).maybeSingle();
    if (error) return json({ error: error.message }, 500);
    return json({ metadata: data || null });
  }

  // --- PROP-040: custom spec field catalogue ---------------------------------
  // Promotion is a data operation, not a migration: values stay in
  // component_metadata.custom_specs and the catalogue decides how they render.
  if (action === "listCustomSpecFields") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { data, error } = await tdb("custom_spec_fields")
      .select("id, field_key, label, unit, data_type, section, sort_order, category_id, options")
      .order("section").order("sort_order").order("label");
    if (error) return json({ error: error.message }, 400);
    // Usage counts ship with the fields: the detail panel needs both on every
    // open, and two actions meant two round trips for one screen.
    const { data: metaRows } = await tdb("component_metadata").select("custom_specs");
    const counts: Record<string, number> = {};
    (metaRows || []).forEach((r: any) => {
      if (r.custom_specs && typeof r.custom_specs === "object") {
        Object.keys(r.custom_specs).forEach((k) => { counts[k] = (counts[k] || 0) + 1; });
      }
    });
    const usage = Object.entries(counts).map(([field_key, count]) => ({ field_key, count }));
    return json({ fields: data || [], usage });
  }

  // How many components already carry each custom key. Drives both the
  // "used on N parts" counts and the promotion prompt at 3+.
  if (action === "listCustomSpecUsage") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { data, error } = await tdb("component_metadata").select("component_id, custom_specs");
    if (error) return json({ error: error.message }, 400);
    const counts: Record<string, number> = {};
    (data || []).forEach((r: any) => {
      const cs = r.custom_specs;
      if (cs && typeof cs === "object") {
        Object.keys(cs).forEach((k) => { counts[k] = (counts[k] || 0) + 1; });
      }
    });
    const usage = Object.entries(counts)
      .map(([field_key, count]) => ({ field_key, count }))
      .sort((a, b) => b.count - a.count || a.field_key.localeCompare(b.field_key));
    return json({ usage });
  }

  if (action === "createCustomSpecField") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const field_key = String(body.field_key ?? "").trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
    const label = String(body.label ?? "").trim();
    if (!field_key) return json({ error: "field_key required" }, 400);
    if (!label) return json({ error: "label required" }, 400);
    const data_type = ["text", "number", "boolean", "choice"].includes(body.data_type) ? body.data_type : "text";
    // A choice field without options is a text field with extra steps.
    const options = Array.isArray(body.options) && body.options.length
      ? body.options.map((o: any) => String(o).trim()).filter(Boolean) : null;
    if (data_type === "choice" && !options) return json({ error: "A choice field needs at least one option." }, 400);
    // null category_id = the field applies to every category.
    let category_id: string | null = null;
    if (body.category_id) {
      const { data: cat } = await tdb("part_categories").select("id").eq("id", body.category_id).maybeSingle();
      if (!cat) return json({ error: "Category not found" }, 404);
      category_id = body.category_id;
    }
    const section = ["physical", "material", "procurement", "quality", "regulatory"].includes(body.section) ? body.section : "physical";
    const { data: last } = await tdb("custom_spec_fields")
      .select("sort_order").eq("section", section).order("sort_order", { ascending: false }).limit(1);
    const sort_order = (((last && last[0]?.sort_order) ?? 0) + 10);
    const { data, error } = await tdb("custom_spec_fields").insert({
      field_key, label, unit: body.unit ? String(body.unit).trim() : null,
      data_type, section, sort_order, category_id, options,
      created_by: session.uid || null,
    }).select("id").maybeSingle();
    if (error) {
      if (String(error.message).includes("custom_spec_fields_organization_id_field_key_key")) {
        return json({ error: `"${field_key}" is already a standard field.` }, 400);
      }
      return json({ error: error.message }, 400);
    }
    return json({ id: data.id, field_key, label, data_type, section });
  }

  if (action === "updateCustomSpecField") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { field_id } = body;
    if (!field_id) return json({ error: "field_id required" }, 400);
    const patch: Record<string, unknown> = {};
    if (body.label !== undefined) {
      const l = String(body.label).trim();
      if (!l) return json({ error: "label cannot be empty" }, 400);
      patch.label = l;
    }
    if (body.unit !== undefined) patch.unit = body.unit ? String(body.unit).trim() : null;
    if (body.section !== undefined && ["physical","material","procurement","quality","regulatory"].includes(body.section)) patch.section = body.section;
    if (body.data_type !== undefined && ["text","number","boolean","choice"].includes(body.data_type)) patch.data_type = body.data_type;
    if (body.options !== undefined) {
      patch.options = Array.isArray(body.options) && body.options.length
        ? body.options.map((o: any) => String(o).trim()).filter(Boolean) : null;
    }
    if (body.category_id !== undefined) patch.category_id = body.category_id || null;
    if (body.sort_order !== undefined) patch.sort_order = Number(body.sort_order);
    if (!Object.keys(patch).length) return json({ error: "nothing to update" }, 400);
    const { error } = await tdb("custom_spec_fields").update(patch).eq("id", field_id);
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  // Demoting only removes the catalogue entry. Values stay in custom_specs, so
  // nothing is lost and the key simply renders as a custom spec again.
  if (action === "deleteCustomSpecField") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { field_id } = body;
    if (!field_id) return json({ error: "field_id required" }, 400);
    const { error } = await tdb("custom_spec_fields").delete().eq("id", field_id);
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  // --- PROP-039: read a datasheet / drawing / screenshot into the spec fields --
  // Extraction only. It never writes: the client reviews and applies, because a
  // wrong flame-retardant class or WEEE category is worse than an empty one —
  // it looks authoritative and ends up exported into a DPP.
  if (action === "extractComponentSpecs") {
    // Moved to portal-ai (2026-09-16). A client still posting it here is stale.
    return json({ error: "Action 'extractComponentSpecs' moved to portal-ai. Refresh the page to pick up the new client.", moved_to: "portal-ai" }, 421);
  }

  if (action === "suggestPlannerMappings") {
    // PROP-075: served by portal-ai. A client still posting it here is stale.
    return json({ error: "Action 'suggestPlannerMappings' moved to portal-ai. Refresh the page to pick up the new client.", moved_to: "portal-ai" }, 421);
  }

  if (action === "suggestPlannerComponent") {
    // PROP-075: served by portal-ai. A client still posting it here is stale.
    return json({ error: "Action 'suggestPlannerComponent' moved to portal-ai. Refresh the page to pick up the new client.", moved_to: "portal-ai" }, 421);
  }

  if (action === "suggestPlannerKey") {
    return json({ error: "Action 'suggestPlannerKey' moved to portal-ai. Refresh the page to pick up the new client.", moved_to: "portal-ai" }, 421);
  }

  if (action === "scanBomAnomalies") {
    // PROP-076: served by portal-ai. A client still posting it here is stale.
    return json({ error: "Action 'scanBomAnomalies' moved to portal-ai. Refresh the page to pick up the new client.", moved_to: "portal-ai" }, 421);
  }
  if (action === "proposeDrawingSpecOps") {
    // Served by portal-ai (DRAWING_DIALOGUE §7); the guard keeps a stale client honest.
    return json({ error: "Action 'proposeDrawingSpecOps' is served by portal-ai. Refresh the page to pick up the new client.", moved_to: "portal-ai" }, 421);
  }
  if (action === "proposeDrawingRule") {
    // Served by portal-ai (DRAWING_TEMPLATES phase 7, ASK_THREAD §7); the guard keeps a stale client honest.
    return json({ error: "Action 'proposeDrawingRule' is served by portal-ai. Refresh the page to pick up the new client.", moved_to: "portal-ai" }, 421);
  }
  if (action === "suggestPartTypes") {
    // Served by portal-ai (DRAWING_TEMPLATES §4.6, haiku); the guard keeps a stale client honest.
    return json({ error: "Action 'suggestPartTypes' is served by portal-ai. Refresh the page to pick up the new client.", moved_to: "portal-ai" }, 421);
  }

  if (action === "batchSuggestComponents") {
    // PROP-075: served by portal-ai. A client still posting it here is stale.
    return json({ error: "Action 'batchSuggestComponents' moved to portal-ai. Refresh the page to pick up the new client.", moved_to: "portal-ai" }, 421);
  }

  if (action === "upsertComponentMetadata") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { component_id, ...fields } = body;
    if (!component_id) return json({ error: "component_id required" }, 400);
    // Verify component belongs to this org
    const { data: comp } = await tdb("bom_components")
      .select("id").eq("id", component_id).maybeSingle();
    if (!comp) return json({ error: "Component not found" }, 404);
    const allowed = [
      "weight_g","length_mm","width_mm","height_mm",
      "base_material","surface_treatment","color_specification","flame_retardant_class",
      "manufacturer_name","manufacturer_part_number",
      "preferred_supplier_name","supplier_part_number","lead_time_days","moq",
      "country_of_origin","hs_code",
      "incoming_inspection_method","inspection_sample_size","critical_to_quality","has_cpk_requirement",
      "weee_category","battery_regulation_applicable","conflict_minerals_free",
      "recycled_content_pct","carbon_footprint_kgco2e","carbon_footprint_source",
      "end_of_life_instruction","repair_spare_part_available","custom_specs",
    ];
    const payload: Record<string, any> = { component_id, organization_id: organizationId, updated_at: new Date().toISOString() };
    for (const k of allowed) { if (k in fields) payload[k] = fields[k]; }
    // The part's supplier (0076): picked from the register by id, and the name
    // follows the register. A typed name (AI fill, an older client) links
    // itself when it matches a register name or alias, else it stays typed for
    // an admin to link on the Suppliers tab.
    if ("preferred_supplier_id" in fields || "preferred_supplier_name" in fields) {
      const sid = typeof fields.preferred_supplier_id === "string" ? fields.preferred_supplier_id.trim() : "";
      if (sid) {
        const { data: sup } = await tdb("suppliers").select("id, name").eq("id", sid).maybeSingle();
        if (!sup) return json({ error: "Supplier not found" }, 404);
        payload.preferred_supplier_id = sup.id;
        payload.preferred_supplier_name = sup.name;
      } else {
        const typed = typeof fields.preferred_supplier_name === "string" ? fields.preferred_supplier_name.trim().slice(0, 200) : "";
        if (typed) {
          const { data: register } = await tdb("suppliers").select("id, name, aliases");
          const match = supplierForTypedName(typed, register || []);
          payload.preferred_supplier_id = match?.id ?? null;
          payload.preferred_supplier_name = match ? match.name : typed;
        } else {
          payload.preferred_supplier_id = null;
          payload.preferred_supplier_name = null;
        }
      }
    }
    const { error } = await tdb("component_metadata")
      .upsert(payload, { onConflict: "component_id" });
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  if (action === "listComponentThumbnails") {
    // Returns the first uploaded image per component — for inline thumbnail previews on the BOM list.
    const { data, error } = await tdb("component_images")
      .select("component_id, storage_path")
      .order("uploaded_at", { ascending: true });
    if (error) return json({ error: error.message }, 500);
    const seen = new Set<string>();
    const firsts: Array<{ component_id: string; storage_path: string }> = [];
    for (const row of (data ?? [])) {
      if (!seen.has(row.component_id)) { seen.add(row.component_id); firsts.push(row); }
    }
    // One batched signing call. This previously issued one storage request per
    // component with an image, inside a single function invocation — with a
    // couple of dozen parts that is a couple of dozen sequential round trips,
    // and it is called on every list load.
    let signedByPath: Record<string, string> = {};
    if (firsts.length) {
      const { data: signed } = await db.storage.from(DOC_BUCKET)
        .createSignedUrls(firsts.map((r) => r.storage_path), 60 * 60);
      signedByPath = Object.fromEntries((signed ?? []).map((x: any) => [x.path, x.signedUrl]));
    }
    const thumbnails = firsts.map((row) => ({
      component_id: row.component_id, url: signedByPath[row.storage_path] ?? "",
    }));
    return json({ thumbnails });
  }

  if (action === "listParentCounts") {
    const { data, error } = await tdb("bom_edges")
      .select("child_id, parent_id")
      .is("effective_to", null);
    if (error) return json({ error: error.message }, 500);
    const counts: Record<string, Set<string>> = {};
    for (const row of (data ?? [])) {
      if (!row.child_id) continue;   // a family link (0085)
      if (!counts[row.child_id]) counts[row.child_id] = new Set();
      counts[row.child_id].add(row.parent_id);
    }
    const parentCounts = Object.entries(counts)
      .filter(([, s]) => s.size > 1)
      .map(([component_id, s]) => ({ component_id, parent_count: s.size }));
    return json({ parentCounts });
  }

  // ==========================================================================
  // PROP-030: Manufacturing BOM — Routing & Work Orders
  // ==========================================================================

  // --- Product Families CRUD -----------------------------------------------
  if (action === "listProductFamilies") {
    const { data, error } = await tdb("product_families").select("id, name, description, created_at").order("name");
    if (error) return json({ error: error.message }, 500);
    const families = data || [];
    const ids = families.map((f: any) => f.id);
    const memberCounts: Record<string, number> = {};
    if (ids.length) {
      const { data: members } = await tdb("product_family_members").select("family_id").in("family_id", ids);
      (members || []).forEach((m: any) => { memberCounts[m.family_id] = (memberCounts[m.family_id] || 0) + 1; });
    }
    return json({ families: families.map((f: any) => ({ ...f, member_count: memberCounts[f.id] || 0 })) });
  }

  if (action === "createProductFamily") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { name, description } = body;
    if (!name?.trim()) return json({ error: "name required" }, 400);
    // 0088: every family has a code that is never renamed; derived from the name.
    const code = String(body.code || name).toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);
    if (!/^[a-z][a-z0-9_]{0,59}$/.test(code)) return json({ error: "The name must start with a letter" }, 400);
    const { data, error } = await tdb("product_families")
      .insert({ name: name.trim(), code, description: description?.trim() || null }).select("id").maybeSingle();
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true, id: data.id });
  }

  if (action === "updateProductFamily") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { id, name, description } = body;
    if (!id || !name?.trim()) return json({ error: "id and name required" }, 400);
    const { error } = await tdb("product_families")
      .update({ name: name.trim(), description: description?.trim() || null }).eq("id", id);
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  if (action === "deleteProductFamily") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { id } = body;
    if (!id) return json({ error: "id required" }, 400);
    // The delete cascades to the family's variant groups and offered colours (0088): a family in use is retired by status, never deleted.
    const [{ count: nGroups }, { count: nOffers }] = await Promise.all([
      tdb("product_family_groups").select("id", { count: "exact", head: true }).eq("family_id", id),
      tdb("product_family_offers").select("id", { count: "exact", head: true }).eq("family_id", id),
    ]);
    if ((nGroups || 0) + (nOffers || 0) > 0) {
      return json({ error: `This product family holds ${nGroups || 0} variant group${nGroups === 1 ? "" : "s"} and ${nOffers || 0} offered colour${nOffers === 1 ? "" : "s"}. A family in use is retired, never deleted.` }, 409);
    }
    const { error } = await tdb("product_families").delete().eq("id", id);
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  // --- Product Family membership --------------------------------------------
  if (action === "addFamilyMember") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { family_id, component_id } = body;
    if (!family_id || !component_id) return json({ error: "family_id and component_id required" }, 400);
    const { error } = await tdb("product_family_members")
      .upsert({ family_id, component_id }, { onConflict: "family_id,component_id", ignoreDuplicates: true });
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  if (action === "removeFamilyMember") {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);
    const { family_id, component_id } = body;
    if (!family_id || !component_id) return json({ error: "family_id and component_id required" }, 400);
    const { error } = await tdb("product_family_members").delete()
      .eq("family_id", family_id).eq("component_id", component_id);
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  if (action === "listFamilyMembers") {
    const { family_id } = body;
    if (!family_id) return json({ error: "family_id required" }, 400);
    const { data, error } = await tdb("product_family_members").select("component_id").eq("family_id", family_id);
    if (error) return json({ error: error.message }, 500);
    const compIds = (data || []).map((m: any) => m.component_id);
    if (!compIds.length) return json({ components: [] });
    const { data: comps } = await tdb("bom_components")
      .select("id, name, part_number, type, lifecycle_status").in("id", compIds).order("name");
    return json({ components: comps || [] });
  }

  if (action === "listComponentFamilies") {
    const { component_id } = body;
    if (!component_id) return json({ error: "component_id required" }, 400);
    const { data, error } = await tdb("product_family_members").select("family_id").eq("component_id", component_id);
    if (error) return json({ error: error.message }, 500);
    const famIds = (data || []).map((m: any) => m.family_id);
    if (!famIds.length) return json({ families: [] });
    const { data: fams } = await tdb("product_families").select("id, name").in("id", famIds).order("name");
    return json({ families: fams || [] });
  }

  // --- Retired 2026-10-28 (Order Operations' item 0039) -----------------------
  // Operations moved from product families to each part (migration 0052, the
  // part card's Manufacturing tab), and work orders run in Order Operations.
  // The old actions answer 410 with where the work lives now; their tables are
  // dropped in a later migration once nothing reads them.
  // --- Surgery templates management (PROP-0059, Rushroom role) ---------------
  if (["listSurgeryTemplatesPage", "createSurgeryTemplate", "updateSurgeryTemplate",
       "addSurgeryTemplateFace", "retireSurgeryTemplateFace", "listAllSurgeryRules",
       "listSurgeryTemplateFaceHistory"].includes(action)) {
    if (role !== "rushroom") return json({ error: "Not authorised" }, 403);

    if (action === "listSurgeryTemplatesPage") {
      const [tplRes, faceRes] = await Promise.all([
        tdb("surgery_templates").select("id, code, name, drawing_id, status, supersedes_id").order("name"),
        tdb("surgery_template_faces").select("id, template_id, face_code, label, rule_id, status").order("label"),
      ]);
      if (tplRes.error || faceRes.error) return json({ error: "Could not load surgery templates" }, 502);
      const drawingIds = [...new Set((tplRes.data || []).map((t: any) => t.drawing_id).filter(Boolean))];
      const drawingMap = new Map<string, { id: string; number: string; revision: string | null }>();
      if (drawingIds.length) {
        const { data: dwgs, error: dwgErr } = await tdb("drawings")
          .select("id, drawing_number, current_revision_id").in("id", drawingIds);
        if (dwgErr) return json({ error: "Could not load drawing data" }, 502);
        const revIds = (dwgs || []).map((d: any) => d.current_revision_id).filter(Boolean);
        const revMap = new Map<string, string>();
        if (revIds.length) {
          const { data: revs, error: revErr } = await tdb("drawing_revisions").select("id, revision").in("id", revIds);
          if (revErr) return json({ error: "Could not load drawing revisions" }, 502);
          for (const r of revs || []) revMap.set(r.id, r.revision);
        }
        for (const d of dwgs || []) drawingMap.set(d.id, { id: d.id, number: d.drawing_number, revision: d.current_revision_id ? revMap.get(d.current_revision_id) ?? null : null });
      }
      const facesByTemplate = new Map<string, any[]>();
      for (const f of faceRes.data || []) {
        const list = facesByTemplate.get(f.template_id) || [];
        list.push({ id: f.id, face_code: f.face_code, label: f.label, rule_id: f.rule_id, status: f.status });
        facesByTemplate.set(f.template_id, list);
      }
      const templates = (tplRes.data || []).map((t: any) => ({
        id: t.id, code: t.code, name: t.name, status: t.status,
        supersedes_id: t.supersedes_id ?? null,
        drawing: t.drawing_id ? drawingMap.get(t.drawing_id) ?? null : null,
        faces: facesByTemplate.get(t.id) || [],
      }));
      return json({ templates });
    }

    if (action === "createSurgeryTemplate") {
      let code = String(body.code || "").trim();
      const name = String(body.name || "").trim();
      const drawing_id = String(body.drawing_id || "").trim();
      const supersedes_id = body.supersedes_id ? String(body.supersedes_id).trim() : null;
      if (!name || name.length > 200) return json({ error: "name must be 1–200 characters" }, 400);
      if (!drawing_id) return json({ error: "drawing_id is required — every template must have a controlled drawing" }, 400);
      const { data: dwg } = await tdb("drawings").select("id, drawing_type, drawing_number").eq("id", drawing_id).maybeSingle();
      if (!dwg) return json({ error: "Drawing not found" }, 404);
      if (dwg.drawing_type !== "surgery_template") return json({ error: "The drawing must be of type surgery_template" }, 400);
      if (!code) code = String((dwg as any).drawing_number || "").trim();
      if (!code || code.length > 40) return json({ error: "could not auto-assign a template code — provide one explicitly" }, 400);
      if (supersedes_id) {
        const { data: prev } = await tdb("surgery_templates").select("id").eq("id", supersedes_id).maybeSingle();
        if (!prev) return json({ error: "Superseded template not found" }, 404);
      }
      const { data, error } = await tdb("surgery_templates")
        .insert({ code, name, drawing_id, supersedes_id, created_by: session?.uid ?? null })
        .select("id, code, name, drawing_id, status, supersedes_id").single();
      if (error) return json({ error: error.code === "23505" ? `A template with code "${code}" already exists` : error.message }, 409);
      return json(data);
    }

    if (action === "updateSurgeryTemplate") {
      if (!body.id) return json({ error: "id required" }, 400);
      const patch: Record<string, unknown> = {};
      if (body.name !== undefined) {
        const name = String(body.name || "").trim();
        if (!name || name.length > 200) return json({ error: "name must be 1–200 characters" }, 400);
        patch.name = name;
      }
      if (body.drawing_id !== undefined) {
        if (body.drawing_id) {
          const { data: dwg } = await tdb("drawings").select("id, drawing_type").eq("id", String(body.drawing_id)).maybeSingle();
          if (!dwg) return json({ error: "Drawing not found" }, 404);
          if (dwg.drawing_type !== "surgery_template") return json({ error: "The drawing must be of type surgery_template" }, 400);
        }
        patch.drawing_id = body.drawing_id || null;
      }
      if (body.status !== undefined) {
        if (!["active", "retired"].includes(body.status)) return json({ error: "status must be active or retired" }, 400);
        patch.status = body.status;
      }
      if (!Object.keys(patch).length) return json({ error: "Nothing to update" }, 400);
      const { error } = await tdb("surgery_templates").update(patch).eq("id", body.id);
      if (error) return json({ error: error.message }, 500);
      // Cascade: retiring a template retires all its active faces and writes an
      // event for each so the history log reflects the cascade accurately.
      if (patch.status === "retired") {
        const { data: activeFaces } = await tdb("surgery_template_faces")
          .select("id, organization_id")
          .eq("template_id", body.id)
          .eq("status", "active");
        if (activeFaces && activeFaces.length) {
          await tdb("surgery_template_faces")
            .update({ status: "retired" })
            .eq("template_id", body.id)
            .eq("status", "active");
          await tdb("surgery_template_face_events").insert(
            activeFaces.map((f: any) => ({
              organization_id: f.organization_id,
              face_id: f.id,
              event_type: "retired",
              actor_id: session?.uid ?? null,
              reason: "Template retired",
            }))
          );
        }
      }
      return json({ ok: true });
    }

    if (action === "addSurgeryTemplateFace") {
      const template_id = String(body.template_id || "").trim();
      const face_code = String(body.face_code || "").trim();
      const label = String(body.label || "").trim();
      const rule_id = String(body.rule_id || "").trim();
      if (!template_id) return json({ error: "template_id required" }, 400);
      if (!face_code || face_code.length > 40) return json({ error: "face_code must be 1–40 characters" }, 400);
      if (!label || label.length > 200) return json({ error: "label must be 1–200 characters" }, 400);
      if (!rule_id || rule_id.length > 200) return json({ error: "rule_id must be 1–200 characters" }, 400);
      // Guardrail: face_code suffix must match the carcass direction in rule_id.
      // OO's `face` key is the physical template face — the mirror of the carcass
      // position — so we read direction from rule_id, not from the face key.
      const rIdLower = rule_id.toLowerCase();
      const expectedSuffix = rIdLower.includes("right") ? "-R" : rIdLower.includes("left") ? "-L" : null;
      if (expectedSuffix && !face_code.endsWith(expectedSuffix))
        return json({ error: `Rule "${rule_id}" is for the ${expectedSuffix === "-R" ? "right" : "left"} side — face code must end in ${expectedSuffix}` }, 400);
      const { data, error } = await tdb("surgery_template_faces")
        .insert({ template_id, face_code, label, rule_id }).select("id").single();
      if (error) return json({ error: error.code === "23505" ? (error.message.includes("unique_active_rule") ? `Rule "${rule_id}" already has an active face` : `Face code "${face_code}" is already in use`) : error.message }, 409);
      await tdb("surgery_template_face_events").insert({
        face_id: data.id, event_type: "created", actor_id: session?.uid ?? null,
      });
      return json({ id: data.id });
    }

    if (action === "retireSurgeryTemplateFace") {
      if (!body.id) return json({ error: "id required" }, 400);
      const { error } = await tdb("surgery_template_faces").update({ status: "retired" }).eq("id", body.id);
      if (error) return json({ error: error.message }, 500);
      await tdb("surgery_template_face_events").insert({
        face_id: body.id, event_type: "retired",
        actor_id: session?.uid ?? null,
        reason: body.reason ? String(body.reason).trim() : null,
      });
      return json({ ok: true });
    }

    if (action === "listSurgeryTemplateFaceHistory") {
      if (!body.template_id) return json({ error: "template_id required" }, 400);
      // Fetch all events for every face on this template, joined to the face
      // for display fields and to users for the actor email.
      const { data: faces, error: fErr } = await tdb("surgery_template_faces")
        .select("id, face_code, label, rule_id")
        .eq("template_id", String(body.template_id));
      if (fErr) return json({ error: fErr.message }, 500);
      if (!faces || !faces.length) return json({ events: [] });
      const faceIds = (faces as any[]).map((f: any) => f.id);
      const faceMap = new Map((faces as any[]).map((f: any) => [f.id, f]));
      const { data: evts, error: eErr } = await tdb("surgery_template_face_events")
        .select("id, face_id, event_type, actor_id, reason, created_at")
        .in("face_id", faceIds)
        .order("created_at", { ascending: false })
        .limit(200);
      if (eErr) return json({ error: eErr.message }, 500);
      // Resolve actor emails in one query.
      const actorIds = [...new Set((evts || []).map((e: any) => e.actor_id).filter(Boolean))];
      const actorMap = new Map<string, string>();
      if (actorIds.length) {
        const { data: actors } = await db.from("users").select("id, email").in("id", actorIds);
        for (const a of actors || []) actorMap.set(a.id, a.email);
      }
      const events = (evts || []).map((e: any) => {
        const face = faceMap.get(e.face_id) as any;
        return {
          id: e.id, face_id: e.face_id,
          face_code: face?.face_code ?? null,
          label: face?.label ?? null,
          rule_id: face?.rule_id ?? null,
          event_type: e.event_type,
          actor_email: e.actor_id ? (actorMap.get(e.actor_id) ?? null) : null,
          reason: e.reason,
          created_at: e.created_at,
        };
      });
      return json({ events });
    }

    if (action === "listAllSurgeryRules") {
      const base = (Deno.env.get("ORDER_OPERATIONS_URL") ?? "").replace(/\/+$/, "");
      const key = Deno.env.get("ORDER_OPERATIONS_SURGERY_KEY") ?? "";
      if (!base || !key) return json({ rules: [], warning: "Order Operations is not connected" });
      try {
        // The OO endpoint is per-panel — query all three and merge unique rules.
        const panels = ["left_end", "mid", "right_end"];
        const responses = await Promise.all(
          panels.map((p) =>
            fetch(`${base}/api/v1/surgery-rules?panel=${p}`, {
              headers: { Authorization: `Bearer ${key}` },
              signal: AbortSignal.timeout(6000),
            }).then((r) => { if (!r.ok) throw new Error(`OO answered ${r.status} for panel=${p}`); return r.json(); })
          )
        );
        const seen = new Set<string>();
        const rules: object[] = [];
        for (const pd of responses) {
          for (const interior of (pd.interiors ?? [])) {
            for (const [face, faceRules] of Object.entries(interior.faces ?? {})) {
              for (const rule of (faceRules as any[])) {
                if (!seen.has(rule.id)) {
                  seen.add(rule.id);
                  rules.push({ ...rule, interior_code: interior.code, interior_name: interior.name, face });
                }
              }
            }
          }
        }
        return json({ rules });
      } catch (e: any) {
        console.error("listAllSurgeryRules", e);
        return json({ rules: [], warning: "Order Operations could not be reached" });
      }
    }
  }


  const RETIRED_ACTIONS: Record<string, string> = {
    listFamilyRoutingSteps: "Operations are now set on each part's Manufacturing tab.",
    listFamilyRoutingOverview: "Operations are now set on each part's Manufacturing tab.",
    upsertFamilyRoutingStep: "Operations are now set on each part's Manufacturing tab.",
    deleteFamilyRoutingStep: "Operations are now set on each part's Manufacturing tab.",
    reorderFamilyRoutingSteps: "Operations are now set on each part's Manufacturing tab.",
    createWorkOrder: "Work orders now run in Order Operations: release the customer order to production there.",
    listWorkOrders: "Work orders now run in Order Operations.",
    getWorkOrder: "Work orders now run in Order Operations.",
    updateWorkOrderStepStatus: "Work orders now run in Order Operations.",
    updateWorkOrderStatus: "Work orders now run in Order Operations.",
  };
  if (Object.hasOwn(RETIRED_ACTIONS, action)) return json({ error: RETIRED_ACTIONS[action], retired: true }, 410);

  // ==========================================================================

  timer.done(400, { unknown_action: true });
  return json({ error: `Unknown action: ${action}` }, 400);
  } catch (err: any) {
    // Error text only — never the request body, token, or any row data.
    console.error(`[portal-api] unhandled error in action=${action}:`, err?.message ?? err);
    timer.done(500);
    return json({ error: err?.message ?? "Internal server error" }, 500);
  }
};
Deno.serve(handleRequest);
