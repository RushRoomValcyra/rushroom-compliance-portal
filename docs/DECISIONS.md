# Rushroom — Architectural Decisions Log
_Append-only. Claude Code appends one entry here after every /ship._

---
**Date:** 2026-07-10
**Feature:** Dev system setup
**Decision:** Converted schema.sql to 6 numbered migration files in supabase/migrations/. Seeds moved to supabase/seed.sql. organization_id backfill removed from migration path — SET NOT NULL works because tables are empty at migration time, seeds insert with organization_id supplied directly.
**Why:** Fresh databases (new customers, local dev, CI) must apply migrations then seeds in order. Embedding seeds in migrations would insert dev data into customer databases on supabase db push.
**Files changed:** supabase/migrations/0001–0006, supabase/seed.sql, supabase/schema.sql

---
**Date:** 2026-07-10
**Feature:** Migration workflow verification
**Decision:** supabase db push --local confirmed working. All 6 migration files (0001–0006) apply cleanly to a fresh database. supabase db diff --local returns "No schema changes found" — local DB matches migrations exactly. All 25 tables present and correct.
**Why:** Needed to verify the documented workflow was proven, not just correct on paper. Local Docker + Supabase CLI used as test environment before touching production.
**Files changed:** none — verification only

---
**Date:** 2026-07-10
**Feature:** Production migration verification
**Decision:** Ran supabase migration repair --status applied 0001–0006 to register existing production schema under migration tracking. supabase db diff returns "No schema changes found" against production. NOTICE about trg_forbid_org_change is expected — trigger not yet applied (ships with PROP-012).
**Why:** Production DB was built via SQL Editor before migrations existed. Repair registers history without re-running SQL against live data.
**Files changed:** none — remote state change only

---
**Date:** 2026-07-10
**Feature:** Production migration verification — correction
**Decision:** Verified trg_forbid_org_change IS present on all 16 tenant tables in production (pg_trigger query returned all 16). Correcting the prior entry: the trigger is NOT pending — it shipped with PROP-012 Stage 5a (live 2026-07-09). The "NOTICE … trigger does not exist, skipping" seen during supabase db diff was the benign DROP TRIGGER IF EXISTS in migration 0006 firing against the throwaway shadow DB, not a signal about production. "No schema changes found" already implied prod matches the migrations (trigger included).
**Why:** Keep the append-only log accurate — the prior entry could leave the impression tenant-move protection is missing from prod, when it is in fact enforced on all 16 tenant tables.
**Files changed:** none — verification only

---
**Date:** 2026-08-25
**Feature:** PROP-013 — Product Information System (Vertical Integration Engine)
**Decision:** BOM display uses BFS in TypeScript (max_depth cap of 10); COGS rollup uses a server-side PostgreSQL recursive CTE via `db.rpc("compute_bom_cogs")`. The two are deliberately separate: BFS keeps the tree-render fast and depth-bounded; the SQL CTE handles multi-level cost aggregation with scenario overrides and landed-cost multipliers in one query. Cycle detection is a Postgres BEFORE INSERT trigger (not application code), so it fires regardless of how edges are inserted. Cost/pricing actions are gated by a `COST_ACTIONS` set that 403s supplier sessions before any data is read — no per-action role check needed. The `external_ref` field on `component_costs` is reserved as an ERP sync anchor for the future bought-platform financial thread.
**Why:** A single BFS-or-CTE approach would either be slow (deep recursive BFS per page load) or fragile (client-side cost rollup diverges from server truth under concurrency). Separating display and calculation keeps both correct. Trigger-based cycle detection avoids race conditions that application-level checks would miss under concurrent inserts.
**Files changed:** supabase/migrations/0007_product_information_system.sql, supabase/functions/portal-api/index.ts, assets/app.js, index.html

---
**Date:** 2026-08-25
**Feature:** BOM Tree UX redesign + API.post() generic escape hatch
**Decision:** Added `API.post(token, action, body)` as a thin generic wrapper on the private `call()` function inside `api.js`, rather than registering 22 named methods. BOM Tree now auto-loads via a new `listComponents` action that returns all components plus `root_ids` (components with no active parent edge), eliminating the UUID-paste flow. Tree renders client-side from a parallel `getBom` fetch per root, with ▶/▼ toggle, COGS heat-map border colours, and 2-level default expansion.
**Why:** Named methods on the API object would require 22 additions to `api.js` for every new action group; a generic escape hatch keeps `api.js` stable while new action groups are prototyped. The UUID-paste UX was a prototyping shortcut — auto-detecting roots server-side (edges table query) is a single cheap query and avoids burdening the user with internal IDs. Parallel `getBom` fetches per root keep each tree self-contained and independently expandable.
**Files changed:** assets/api.js, assets/app.js, supabase/functions/portal-api/index.ts, index.html

---
**Date:** 2026-08-26
**Feature:** BOM Tree — flat DFS renderer with position numbers and ASCII connectors
**Decision:** Replaced the nested-div recursive renderer with a flat DFS walk that builds a plain array of row objects, each carrying a hierarchical position number (root = "1", children = "1.1"/"1.2", grandchildren = "1.1.1"/"1.1.2"…) and an `ancestorLastFlags` array for connector computation. Rows render as a CSS-grid table (columns: Position | Component | Qty | Status | COGS% | Actions). Collapse/expand is a `Set` of collapsed posNums; hidden rows are filtered by prefix match. ASCII connectors (├─ / └─ / │ / spaces) are computed from `ancestorLastFlags` using a fixed 3-char-per-depth prefix, displayed in a `white-space:pre` monospace span.
**Why:** The previous nested-div approach caused uncontrolled horizontal overflow at depth ≥3 and had no position numbering. A flat array + grid layout renders identically at any depth (10, 20, 50 levels) without any overflow, because indentation is expressed as a text prefix inside a fixed grid column rather than actual DOM nesting. Position numbers let users unambiguously refer to nodes by number rather than name.
**Files changed:** assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/ROADMAP.md

---
**Date:** 2026-08-26
**Feature:** "+ New Product/Component" modal — mode picker + document upload + AI autofill
**Decision:** Replaced the bare `openAddComponent` form with a modal that mirrors the Standards & Regulations "Add standard" flow: optional drag-and-drop upload zone, AI reads the file via a new `suggestComponentMetadata` action (Claude with JSON-schema output; `COMPONENT_META_SCHEMA`) and fills part_number/name/type/unit_of_measure/description automatically. A mode toggle ("Parent — Product/Assembly" vs "Child — Component/Part") pre-sets the type field accordingly. Document upload is optional; users can skip it and fill fields manually. After `addComponent` creates the DB row, the uploaded file remains in the documents bucket and can be linked via the Details panel later.
**Why:** The bare form required the user to know all field values in advance. Uploading a datasheet and having the AI suggest the name/part-number is the same workflow already in use for standards, so reusing the uploadZone + AI-read pattern keeps the UX consistent and avoids a separate manual step. The mode picker makes the Parent/Child distinction explicit at creation time, since `type` (finished_good vs purchased_part) determines BOM tree role without a separate flag.
**Files changed:** assets/app.js, supabase/functions/portal-api/index.ts, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html

---
**Date:** 2026-08-26
**Feature:** BOM component delete — hard delete for admin use
**Decision:** `deleteComponent` action hard-deletes in dependency order: nulls product_passport FK → deletes scenario overrides → scenarios → COGS snapshots → component_documents links → costs → landed factors → materials → versions → all BOM edges (both parent and child directions) → component row. Children of the deleted node become top-level roots; their own sub-trees are untouched. The frontend Delete button shows a context-aware confirm dialog ("has N children → will become roots") before calling the action. No soft-delete / versioning applied at this stage as requested.
**Why:** Admin cleanup needed before the system has real data. Soft-delete would require filtering "deleted" rows everywhere and adds complexity before the data model is stable. Hard delete is simpler and reversible only via DB backup at this stage.
**Files changed:** assets/app.js, supabase/functions/portal-api/index.ts, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html

---
**Date:** 2026-08-26
**Feature:** BOM component model — OEM number, new type enum, auto-generated part numbers, UOM removed
**Decision:** Added `oem_number` column to `bom_components` (migration 0008). Type enum changed from `raw_material/purchased_part/sub_assembly/finished_good` → `Product/Component/SparePart/Refurb` — existing rows migrated. `unit_of_measure` made nullable and removed from the UI (column kept in DB for historical data). Part numbers are pre-generated client-side as `RR-YYYYMM-XXXXXXXX` (8 random chars from a 32-char unambiguous set) and can be overridden by the user or by the AI document scan; the server also generates one if the field arrives empty. `suggestComponentMetadata` now extracts `oem_number` from datasheets alongside the part number.
**Why:** OEM numbers are distinct from internal part numbers (a supplier's order code vs Rushroom's catalogue ID). Type labels needed to reflect Rushroom's actual product taxonomy rather than a generic BOM vocabulary. UOM has no practical use in this compliance context. Auto-generated part numbers remove a manual step while keeping the field editable — the format encodes creation date for rough chronological ordering.
**Files changed:** supabase/migrations/0008_bom_type_oem.sql, supabase/functions/portal-api/index.ts, assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html

---
**Date:** 2026-08-27
**Feature:** PROP-013 amendment — full compliance audit trail for bom_components
**Decision:** Added `bom_component_history` table (migration 0009) with two Postgres triggers: AFTER INSERT writes the initial creation snapshot; AFTER UPDATE fires only when tracked fields actually changed (WHEN clause on `IS DISTINCT FROM` for part_number, oem_number, name, description, type, lifecycle_status, notes). Each row stores the NEW (post-change) state — i.e. "from this timestamp, the component looked like this." The `component_id` column has no FK deliberately so history rows persist even after a component is hard-deleted; this is the regulatory evidence store. The `updateComponent` action now accepts type and part_number changes (both feed the trigger). The component detail panel fetches history via `getComponentChangelog` in a parallel Promise.all and renders field-level diffs (before → after) for every event, newest first.
**Why:** Regulatory compliance for a product that ships into the EU requires an immutable chain of evidence showing what the component looked like at every point in time — especially OEM number, part number, and type, which can change when a supplier revises their product. Trigger-based capture is the correct approach: it fires regardless of which code path mutates the row (API, future admin tools, migrations), whereas application-layer logging would silently miss out-of-band changes. Each history row answers "what did this component look like from changed_at onward?" making point-in-time reconstruction straightforward for auditors.
**Files changed:** supabase/migrations/0009_bom_component_history.sql, supabase/functions/portal-api/index.ts, assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/ROADMAP.md

---
**Date:** 2026-08-27
**Feature:** PROP-013 amendment — extend audit trail to revision bumps and document links
**Decision:** `bumpComponentVersion` and `addComponentDocument` never touch `bom_components`, so the AFTER UPDATE trigger never fires for them. Fixed by having both actions explicitly insert a row into `bom_component_history` after their primary write, using two new `change_type` values: `version_bumped` (notes = "Revision X: summary") and `document_linked` (notes = "Document linked: label (category)"). Migration 0010 widens the CHECK constraint on `change_type` to allow these values. The frontend Change Log renderer now handles all four event types with distinct coloured badges (green = created, blue = updated, purple = revision, amber = document) and shows the `notes` field as the change description for non-field events.
**Why:** Users expected every revision and every document attachment to appear in the change log — that is the complete audit story. The AFTER UPDATE trigger approach works only for `bom_components` field mutations; side-table events (versions, documents) require explicit application-layer writes. This is the correct split: DB triggers for field changes (catches all paths including future admin tools), application writes for associated-table events (where the semantic meaning of "what changed" must be constructed, not just captured).
**Files changed:** supabase/migrations/0010_bom_history_revision_docs.sql, supabase/functions/portal-api/index.ts, assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/ROADMAP.md

---
**Date:** 2026-08-28
**Feature:** PROP-013 amendment — unified Change Log from three canonical sources
**Decision:** `getComponentChangelog` was rewritten to merge three sources in a single Promise.all: (1) `bom_component_history` filtered to `created`/`updated` only — field-level trigger snapshots; (2) `bom_component_versions` — every revision ever bumped, including those that predate the audit trail; (3) `component_documents` — every document ever linked. All three are normalised to a common shape `{changed_at, changed_by, change_type, notes, …snapshot fields}` and sorted DESC by timestamp. The `bom_component_history` writes from `bumpComponentVersion` and `addComponentDocument` (added in 0010) are kept as a belt-and-suspenders raw audit store but are now superseded by canonical table reads in the API response.
**Why:** The trigger-only approach silently excluded history predating the trigger installation. A compliance audit trail must be complete regardless of when the system was instrumented — reading the canonical source tables (`bom_component_versions`, `component_documents`) guarantees no revision or document is ever missing from the log.
**Files changed:** supabase/functions/portal-api/index.ts, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/ROADMAP.md, docs/DECISIONS.md

---
**Date:** 2026-08-28
**Feature:** PROP-013 amendment — auto-incrementing revision numbering (A→B→…→Z→AA→AB…)
**Decision:** `bumpComponentVersion` no longer accepts a `revision` input. The server queries existing revisions for the component, finds the highest by a base-26 rank function (A=1, B=2, …, Z=26, AA=27, AB=28…), and computes the next one. The frontend shows a read-only "Next: X" preview badge computed with the same algorithm from the already-fetched version list; the server result is authoritative (the UNIQUE constraint on `(component_id, revision)` prevents races). The frontend bump form now only has a "What changed" summary field.
**Why:** Requiring the user to type the next revision letter was error-prone (skipping letters, reusing letters, wrong case). The revision sequence is mechanical and should be automatic. The server-side computation ensures correctness even if two sessions try to bump simultaneously — one succeeds, one gets a constraint error.
**Files changed:** supabase/functions/portal-api/index.ts, assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md

---
**Date:** 2026-08-28
**Feature:** PROP-013 amendment — guarantee Revision A in Change Log + unified canonical reads
**Decision:** Two changes shipped together. (1) `addComponent` now writes an explicit `version_bumped` history row for Revision A immediately after the initial version insert, so the component creation moment always appears in the Change Log even if `bom_component_history`'s INSERT trigger fired separately. (2) `getComponentChangelog` rewritten to merge three canonical sources in a single `Promise.all`: `bom_component_history` (field snapshots, created/updated only), `bom_component_versions` (all revisions ever), `component_documents` (all linked docs ever) — sorted by timestamp DESC. The canonical-table reads guarantee completeness regardless of when triggers were installed.
**Why:** Components created before migration 0009 (the audit trail migration) had no `bom_component_history` rows for their Revision A because the INSERT trigger wasn't yet live. Reading from `bom_component_versions` directly (the canonical revision source) ensures all revisions appear in the Change Log even for pre-trigger components. The belt-and-suspenders explicit write in `addComponent` closes any remaining gap for new components if the history insert were somehow slow or retried.
**Files changed:** supabase/functions/portal-api/index.ts, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/ROADMAP.md, docs/DECISIONS.md

---
**Date:** 2026-08-28
**Feature:** PROP-013 amendment — BOM unlimited depth via inline child creation
**Decision:** `openAddChildModal` (the `+ child` per-row button in the BOM tree) was rewritten with two tabs: "Link existing" (prior behavior — pick from the org's component list) and "Create new" (name + type + auto-generated part number; on submit, calls `addComponent` then `addBomEdge` in sequence). No new API actions; the existing `addComponent` + `addBomEdge` calls are composed client-side.
**Why:** The original modal only let you link already-existing components. To create a grandchild (1.1.1), users had to (1) create the component via the toolbar — which lands as a root — and then (2) locate it in a separate `+ child` modal. This two-step flow was non-obvious and felt like a depth limitation even though the backend supported unlimited depth. The inline "Create new" tab removes the intermediate step: click `+ child` on any node at any depth, pick "Create new", enter a name, and the component is created and linked in one round-trip pair.
**Files changed:** assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md

---
**Date:** 2026-08-28
**Feature:** PROP-013 amendment — parent picker in "New Component" modal for Child mode
**Decision:** When "Child — Component / Part" is selected in the "+ New Product/Component" toolbar modal, a searchable parent picker appears and is required before submission. The picker lazy-loads the component list via `listComponents` on first tab switch; on submit, `addComponent` is called first, then `addBomEdge(selectedParentId, newId, qty=1)`. No new API actions.
**Why:** Previously, "Child" mode only changed the default type field — the new component still landed as an orphan root, requiring the user to separately find it in a `+ child` modal and link it. This was confusing: selecting "Child" strongly implies the component will be attached to something. Making parent selection mandatory in this flow closes the gap and matches user expectation.
**Files changed:** assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md

---
**Date:** 2026-08-28
**Feature:** PROP-013 amendment — enforce BOM creation rules in UI
**Decision:** Removed the mode toggle ("Parent" / "Child") and parent picker from the `openAddComponent` toolbar modal. The toolbar button is now "+ New Product", the modal title is "New Product / Assembly", and a hint makes the rule explicit: top-level products/assemblies only. Child creation is exclusively via the `+ child` row button on any BOM tree node. No API changes; this is a frontend UX constraint only.
**Why:** Having two entry points for child creation (toolbar Child mode + per-row `+ child` button) caused confusion about where orphan components came from. The per-row `+ child` button already supports unlimited depth via the "Create new" tab added in the prior commit; making the toolbar button parents-only removes ambiguity and matches the mental model (toolbar = new top-level thing, row button = attach a subordinate).
**Files changed:** assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html

---
**Date:** 2026-08-28
**Feature:** PROP-013 amendment — close detail panel on empty BOM tree
**Decision:** `refreshTree` now hides and empties the component detail panel before returning early in both empty-state branches (no components at all, and no root_ids). The empty-state notice text was also corrected to reference "+ New Product" (matching the renamed toolbar button).
**Why:** After deleting the last component, the tree area showed "No components yet" but the previously-selected component's detail panel — history log, fields, actions — remained visible alongside it. This was visually inconsistent and could mislead a user into thinking data still existed.
**Files changed:** assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html

---
**Date:** 2026-08-28
**Feature:** PROP-015 — Configure-to-Order Variant BOM (Product Families)
**Decision:** Introduced a "Super BOM" model: one BOM tree per product family rather than thousands of duplicate trees per SKU. The key mechanism is a `variant_condition JSONB` column on `bom_edges` — `NULL` means always included; `{"Power":"50W"}` means the edge is active only when Power=50W is selected. A `resolveVariant` BFS walks the tree filtering edges by condition match against a `selections` object. Configuration space is defined via `family_attributes` + `family_attribute_values` tables; named resolved configurations (SKUs) are stored in `saved_configurations`. A new `product_family` node type was added to the existing CHECK constraint on `bom_components.type`.
**Why:** Alternatives considered: (1) separate BOM tree per SKU — O(N×depth) storage, every shared-component change requires updating all trees; (2) module composition (sub-assemblies per variant) — still requires separate trees and loses the "one view of the full family" benefit. The Super BOM approach stores each component once; a change to a shared node propagates to every configuration automatically. Backward compatibility is fully preserved: existing `Product`-type roots have `variant_condition = NULL` on all their edges and are unaffected by the resolver logic.
**Files changed:** supabase/migrations/0011_variant_bom.sql (new), supabase/functions/portal-api/index.ts (TENANT_TABLES, addComponent/updateComponent type lists, getBom edge select, addBomEdge, deleteComponent cleanup, 9 new action handlers), assets/app.js (product_family TYPE_OPTS, renderBomTree edge condition tag + FAMILY badge, openAddChildModal condition picker, openComponentDetail family config section, new openConfigureModal), index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/ROADMAP.md, docs/DECISIONS.md

---
**Date:** 2026-08-29
**Feature:** PROP-015 bugfix — type dropdown showed only first option
**Decision:** `el(tag, attrs, kids)` takes a single third parameter; spreading an array with `...` into it silently discards all elements after the first. Both `openAddComponent` and `openAddChildModal` called `el("select", …, ...TYPE_OPTS.map(…))`, so the type dropdown only ever rendered "Product". Fixed by passing the mapped array directly (without spread).
**Why:** The `el()` helper uses `[].concat(kids)` internally to flatten arrays, so an array argument is correct — the spread was unnecessary and destructive.
**Files changed:** assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md

---
**Date:** 2026-08-29
**Feature:** Edge function — CORS-safe error handling + null-guard inserts
**Decision:** Wrapped the entire `Deno.serve` handler body in a top-level try-catch that returns `json({ error: err.message }, 500)` — a CORS-compliant response — instead of letting Deno catch it and emit a raw 500 without CORS headers. Also null-guarded the two `maybeSingle()` inserts in `addComponent` (comp and ver): if either returns null with no error, the function now returns a 400 with a diagnostic message rather than throwing a `TypeError` on `.id`.
**Why:** Any unhandled exception in an action handler was producing a Deno-level 500 without `Access-Control-Allow-Origin`. Safari reports this as "Load failed"; Chrome as "Failed to fetch". The modal stayed open even though the DB write had already succeeded — the user saw an error but the component was silently created in the background. The outer try-catch ensures ALL future errors surface as readable JSON in the modal.
**Files changed:** supabase/functions/portal-api/index.ts, docs/DECISIONS.md

---
**Date:** 2026-08-29
**Feature:** BOM toolbar — rename labels to "+ New BOM Node" / "Create BOM Node"
**Decision:** Toolbar button renamed from "+ New Product" to "+ New BOM Node"; modal title to "New BOM Node"; submit button to "Create BOM Node"; empty-state hint updated to match. Cache bumped v125→v127.
**Why:** The original labels implied only products could be created at the root level, but the toolbar now supports Product, Component, SparePart, Refurb, and Product Family types.
**Files changed:** assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md

---
**Date:** 2026-08-29
**Feature:** Edge function — fix .catch() on tdb insert
**Decision:** The non-fatal `bom_component_history` write in `addComponent` used `.catch()` chained directly on `tdb().insert()`. Supabase query builders are thenable but not full Promises — they have no `.catch()` method, so this threw "is not a function" at runtime. Replaced with a `try { await ... } catch {}` block.
**Why:** Only became visible once the outer try-catch (previous commit) started surfacing errors as readable JSON instead of raw Deno 500s.
**Files changed:** supabase/functions/portal-api/index.ts, docs/DECISIONS.md

---
**Date:** 2026-08-29
**Feature:** Move Product tab into As Operated as "Product BOM" subtab
**Decision:** Removed the top-level Product tab and panel from `index.html`. Added a "Product BOM" subtab inside As Operated, rendered lazily via the existing `renderProduct()` function, positioned between "Labels and Instructions" and "Supplier uploads". Cache bumped v127→v128.
**Why:** The BOM is part of the as-operated product record, not a standalone section. Placing it inside As Operated keeps the top-level nav lean and groups product-related information in one place.
**Files changed:** assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md

---
**Date:** 2026-08-29
**Feature:** PROP-016 — BOM Tree sibling shortcut button
**Decision:** Added a `+sib` button to every non-root BOM row that opens `openAddChildModal` with the row's `parentNode` as the target, allowing the user to add a peer node without scrolling back to the parent. The `parentNode` reference is threaded through `walk()` via a new seventh parameter and stored on each row in `buildRows()`.
**Why:** Without the shortcut users had to scroll up to the parent row and click `+child` there — a high-friction workflow when building out multi-level trees. The sibling button eliminates that friction by passing the parent context down to the child row.
**Files changed:** assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-08-29
**Feature:** PROP-017 — BOM Tree UX Polish (always-show QTY, Expand All / Collapse All, sticky header, compact action labels)
**Decision:** Four targeted changes to `renderBomTree`: (1) QTY cell now always renders `×N` (was hidden when N=1). (2) "Expand all" and "Collapse all" buttons added above the column header inside `render()`, sharing the `collapsed` Set and `buildRows()` closure directly. (3) Column header div gets `position:sticky;top:0;z-index:1` so it stays visible while scrolling a long tree. (4) Action button labels compacted to `⚙`, `+sib`, `+child`, `Detail`, `Del` with `title` tooltip attributes, saving horizontal space. Cache bumped v129→v130.
**Why:** The previous UI was ambiguous (a missing QTY could mean "not set" or "= 1"), scroll-heavy (no way to expand/collapse the whole tree at once), and the action buttons were wide enough to push the tree off-screen on narrow viewports. No new data model, API, or DB changes — purely presentation.
**Files changed:** assets/app.js, index.html, CLAUDE.md, docs/DECISIONS.md

---
**Date:** 2026-08-29
**Feature:** BOM tree grid alignment fix + component cell redesign
**Decision:** Root cause of column misalignment: the actions column was `auto`-width, so rows with 3 buttons (root) vs 5 buttons (family non-root) resolved `1fr` differently, shifting every other column. Fixed by setting actions column to `12rem` in both header and row grid templates. Also: component cell redesigned — bold name is now on the first line with badges; part number drops to a second line in tiny monospace (previously the part number pushed the name right, making it hard to scan). COGS cells now show `—` instead of blank when no cost data. Rows highlight subtly on `mouseenter`. Cache bumped v130→v131.
**Why:** The `auto` column bug existed since the action button set was made conditional (sibling/configure buttons added in PROP-016/015). Each row is an independent CSS grid; `auto` resolves differently per row when content differs, so `1fr` is not the same width across rows — hence visual misalignment. Fixed-width column is the correct solution.
**Files changed:** assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md

---
**Date:** 2026-08-29
**Feature:** BOM tree column centering — QTY, Status, COGS
**Decision:** Header labels for QTY, Status, COGS columns now use `text-align:center` (applied by index in the map, indices 2–4). Data cells: QTY span uses `display:block;text-align:center`; Status badge wrapped in `display:flex;justify-content:center` div; COGS value wrapped in `display:flex;justify-content:center` div. Cache bumped v131→v132.
**Why:** The values were left-aligned within their narrow fixed-width columns, making them hard to read at a glance — centering aligns them under their headers and reduces visual noise.
**Files changed:** assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md

---
**Date:** 2026-08-29
**Feature:** BOM tree — propagate effective quantity down child paths
**Decision:** `walk()` now passes `qty * e.quantity` to children instead of `e.quantity`. This makes every displayed QTY the effective quantity from root to that node (e.g. if 1.1 is ×2 and 1.1.1 is ×3 per unit of 1.1, then 1.1.1 shows ×6). Cache bumped v132→v133.
**Why:** The previous behaviour showed only the edge quantity — the quantity on the single parent→child edge — which is meaningless to anyone reading the tree top-down. Effective quantity (accumulated product of all ancestor edge quantities) is what a BOM reader actually needs: it tells you how many of that part go into one unit of the root product.
**Files changed:** assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md

---
**Date:** 2026-08-29
**Feature:** Rename product_family → "Dynamic BOM" in UI; hide ⚙ Configure button
**Decision:** Renamed the `product_family` type label from "Product Family (CTO)" to "Dynamic BOM" in the type picker, the tree badge from "FAMILY" to "DYNAMIC BOM", and the detail panel heading accordingly. The ⚙ Configure button (which opened the variant-attribute modal from PROP-015) is hidden from the BOM tree row — it will return when the order-import integration (PROP-018) is built. The empty-state hint for saved configurations now references PROP-018 instead of pointing to the Configure button.
**Why:** The PROP-015 configure modal manages abstract variant attributes (Power: 50W, Size: L) — not the actual components in the BOM. Users expected ⚙ to let them pick which components belong to the Dynamic BOM; instead it opened an unrelated attribute system. The term "Dynamic BOM" is already used elsewhere in Rushroom's digital stack (order system, bulk render pipeline) and correctly describes what this node type is. Components are added via `+child` as in any other BOM node — no special button needed.
**Files changed:** assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md

---
**Date:** 2026-08-29
**Feature:** Dynamic BOM — restrict add-child UX (link-existing-only + block sub-child modifications)
**Decision:** In a Dynamic BOM tree (root node `type === "product_family"`): (1) `+child` and `+sib` on any node at depth > 0 are hidden — a Dynamic BOM picks existing BOM Nodes including their full sub-trees; you do not add or rearrange children inside those sub-trees from the Dynamic BOM context. (2) `+child` on the Dynamic BOM root (depth 0) passes `linkExistingOnly: true` to `openAddChildModal`, which hides the "Create new" tab — you can only link an existing component. (3) `+sib` on a direct child of the Dynamic BOM root (depth 1) is still visible and also passes `linkExistingOnly: true`. Cache bumped v134→v135.
**Why:** A Dynamic BOM is a pick-list of existing BOM Nodes. Creating new components from within the Dynamic BOM context would scatter master-data creation into an incidental workflow and break the rule that BOM Nodes are the single source of truth for component identity. Sub-tree management belongs on the component itself, not on a Dynamic BOM that happens to include it — otherwise the same component could have different children in different Dynamic BOMs, making compliance tracking impossible.
**Files changed:** assets/app.js, index.html, CLAUDE.md, docs/DECISIONS.md

---
**Date:** 2026-08-29
**Feature:** BOM Node always-visible + "Used in" detail panel
**Decision:** `listComponents` now returns every component ID in `root_ids` — no longer filtered to only those without parent edges. Every BOM Node is an independent registry entry and always renders as its own standalone tree, regardless of whether it also appears as a child inside another component's tree. New `listParentsOf` API action returns all active bom_edges where the given component is the child, joined with parent component metadata. The component detail panel now shows a "Used in" section with a table of parent assemblies (name, part#, qty, reference designator).
**Why:** Adding a component as a child to another assembly was removing it from the standalone list — a consequence of the `root_ids` filter. Components (BOM Nodes) are the source of truth for compliance tracking; their position in a parent assembly is a relationship, not an identity. A screw used in 12 assemblies must remain visible as its own entry and must show where it is used, so compliance impact of a change can be traced upward. This is the standard "where used" query in PLM/ERP systems.
**Files changed:** supabase/functions/portal-api/index.ts, assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md

---
**Date:** 2026-08-29
**Feature:** Link document to BOM Node from detail panel
**Decision:** Added `openAddDocModal()` inside `openComponentDetail` — a "+ Link document" button in the Documents section heading opens a modal that fetches the document library via the existing `data` action, lets the user pick a version + category + label + supplier-visible flag, and calls `addComponentDocument`. On success, the detail panel refreshes in-place. No new API actions — `addComponentDocument` was already implemented on the backend but had no UI. Cache bumped v146 → v147.
**Why:** Documents need to be added to components after initial creation (test reports arrive later, declarations are issued later). The `data` action already returns all document versions so no new endpoint was needed. Linking (not uploading) is the correct model — files are managed in the As Operated tab, components reference them.
**Files changed:** assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md

---
**Date:** 2026-08-29
**Feature:** Detail panel scroll-into-view on open
**Decision:** Added `panel.scrollIntoView({ behavior: "smooth", block: "nearest" })` immediately after `panel.style.display = ""` in `openComponentDetail`. Cache bumped v145 → v146.
**Why:** The detail panel sits below the BOM tree in DOM order. Opening it via double-click left it out of the viewport — users had to scroll manually to see it. `block: "nearest"` scrolls the minimum distance needed to make the panel fully visible without overshooting.
**Files changed:** assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md

---
**Date:** 2026-08-29
**Feature:** BOM row UX — × delete button + double-click for detail
**Decision:** Replaced the "Del" text button with a compact red "×" symbol. Removed the "Detail" button entirely; the component detail panel now opens on double-click of any BOM row. Cache bumped v144 → v145.
**Why:** "Del" next to "Detail" created visual noise and risk of misclick. A × is universally understood as delete and takes less space. Double-click for detail is a standard desktop pattern — it keeps the action bar minimal (just +sib, +child, ×) while preserving full detail access without an extra button per row.
**Files changed:** assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md

---
**Date:** 2026-08-29
**Feature:** PROP-020 fix — BOM tab grouping by hasChildren, not type field
**Decision:** Changed tab assignment from pure `type`-field matching to: `product_family` → Dynamic BOMs; `edges.length > 0` (has BOM children) OR `type === "Product"` → Assemblies; everything else → Components. Cache bumped v143 → v144.
**Why:** Nodes created before the type conventions were established (e.g., assemblies with `type: Component`) were landing in the wrong tab. A node with BOM children IS an assembly by structure regardless of how it was typed. Checking `edges.length` from the already-fetched tree data costs nothing extra and is structurally correct.
**Files changed:** assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md

---
**Date:** 2026-08-29
**Feature:** PROP-020 — BOM List Split by Type + Delete label
**Decision:** Replaced the flat mixed product list in `bomTreeView` with three client-side tabs keyed on `bom_components.type`: Components (Component / SparePart / Refurb), Assemblies (Product), Dynamic BOMs (product_family). After `+ New BOM Node`, the UI switches to the Components tab (default type). Tab switching re-renders from cached tree data — no extra API calls. Delete confirmation button label changed from "Delete forever" → "Delete Permanently". Cache bumped v142 → v143.
**Why:** The flat list mixed standalone parts, product assemblies, and family templates, making newly created components invisible at the bottom of a long mixed list. Splitting by the explicit `type` field (an already-present user intent signal) groups items predictably without any schema or API changes. Pure frontend — the simplest correct fix.
**Files changed:** assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md, docs/ROADMAP.md, docs/IDEAS.md

---
**Date:** 2026-08-29
**Feature:** PROP-019 — COGS Layer Removal
**Decision:** Removed the entire financial/COGS layer from the compliance portal: 5 DB tables (`component_costs`, `landed_cost_factors`, `cogs_snapshots`, `cost_scenarios`, `scenario_overrides`), 10 API actions (`getComponentCosts`, `upsertLandedCostFactor`, `computeCogs`, `compareCogs`, `createScenario`, `listScenarios`, `applyScenarioOverride`, `getScenarioResult`, `archiveScenario`, COST_ACTIONS gate), the Cost Canvas subtab, and the COGS column from the BOM tree grid.
**Why:** Financial analysis (COGS, cost scenarios, scenario simulation) belongs in ERP and financial tooling — not in a compliance portal. The BOM tree is the shared backbone that compliance, ERP, and the configurator all read from; adding financial logic to the compliance portal duplicated ERP responsibilities in the wrong layer. The BOM tree itself (bom_components, bom_edges, bom_component_versions, component_materials, component_documents, bom_component_history) is kept intact for compliance tracing, REACH/RoHS, and "where used" tracking. Cache bumped v140→v141.
**Files changed:** supabase/functions/portal-api/index.ts, assets/app.js, index.html, CLAUDE.md, supabase/migrations/0012_remove_cogs_layer.sql, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md, docs/ROADMAP.md

---
**Date:** 2026-08-29
**Feature:** PROP-021 Layer 1 — Component Document Upload & Link
**Decision:** Added a new `uploadAndLinkComponentDocument` backend action that creates the `documents` row, `document_versions` row, and `component_documents` link in a single round-trip, returning the version ID from Postgres directly (`.select("id").maybeSingle()`) rather than querying back after the fact. Auto-numbers the version label when blank using the existing count-based pattern from `insertDocumentVersion`. The `openAddDocModal` frontend function was refactored into a two-tab modal (Link existing / Upload & link) using nested `renderLinkTab()` / `renderUploadTab()` functions sharing a common `tabBar()` renderer, avoiding code duplication. The "Add document" button label replaces the old "Link document" label since the modal now covers both flows.
**Why:** `addDocument` existed but returned only `{ok, id}` (document ID) — not the `document_version_id` needed to call `addComponentDocument`. Modifying `addDocument` to also return the version ID would have broken any callers relying on that exact shape. A dedicated combined action is cleaner, more atomic, and easier to audit than two separate round-trips.
**Files changed:** supabase/functions/portal-api/index.ts, assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md, docs/ROADMAP.md

---
**Date:** 2026-08-30
**Feature:** PROP-022 — BOM List Performance & Search
**Decision:** Eliminated the O(N) getBom-per-root pattern by (a) adding `has_children` to `listComponents` via a single `DISTINCT parent_id` query against `bom_edges`, and (b) replacing the full-tree-per-item list with lazy ▶ expand rows. Search is client-side (filter on already-loaded component list) rather than server-side, which avoids a round-trip and is instant for hundreds of items. Pagination is also client-side (slice of in-memory list), since the listComponents payload is small (6 fields × N rows, no tree data).
**Why:** The previous design called getBom for every root component on every page load just to classify tabs — O(N) API calls. For 1000 components this would make the BOM page unusable. The `has_children` flag resolves this in a single indexed query. No DB migration needed.
**Files changed:** supabase/functions/portal-api/index.ts, assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/ROADMAP.md, docs/DECISIONS.md

---
**Date:** 2026-08-30
**Feature:** PROP-023 — Component Lifecycle Status Rebuild
**Decision:** Replaced the 6 engineering-stage values (concept/specified/sourcing/approved/released/obsolete) with 4 operational states (active/inactive/replaced/flagged). Added `replacement_note TEXT` and `flag_reason TEXT` columns rather than a separate junction table — these are 1:1 with the component row and only ever populated for one status value at a time, so a junction table would add join complexity for zero benefit. The backend clears the irrelevant aux field on every status save so stale data never leaks. The status edit block lives in the component detail panel (not the tree row) to avoid cluttering the compact list view.
**Why:** The old 6-stage model described an engineering workflow (concept → release) that doesn't match how Rushroom actually operates the product. The 4-state model maps to observable operational facts: is this component being sold (active), not yet / under review (inactive), retired by something else (replaced), or under investigation (flagged)? Data migration is deterministic: concept/specified/sourcing → inactive (not yet in operation), approved/released → active, obsolete → replaced.
**Files changed:** supabase/migrations/0013_lifecycle_status_rebuild.sql, supabase/functions/portal-api/index.ts, assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/ROADMAP.md, docs/DECISIONS.md

---
**Date:** 2026-08-30
**Feature:** Bug fix — Version history disappears after component version bump
**Decision:** Added an explicit application-level UPDATE (`SET is_current = FALSE WHERE component_id = ...`) in `bumpComponentVersion` before inserting the new version row, rather than relying solely on the Postgres trigger `fn_set_current_version`. Also changed the frontend bump form to `await openComponentDetail(componentId, token, panel, nodeData)` — passing `nodeData` and awaiting the refresh so the status section reads the actual component state.
**Why:** The `fn_set_current_version` AFTER INSERT trigger performs the same retire step, but does not fire reliably in Supabase's service-role RLS environment. When it failed silently, all version rows for the component had `is_current = TRUE` simultaneously — but `getComponentHistory` fetches with no `is_current` filter, so all rows should have appeared. The root issue turned out to be that the trigger was not reliably setting old rows to `is_current = FALSE`, leaving old rows invisible to queries that filtered on `is_current`. Doing the retire in application code (which runs as service role and always fires) resolves this. The missing `nodeData` arg caused the PROP-023 status section to always default to "inactive" on panel refresh after a bump.
**Files changed:** supabase/functions/portal-api/index.ts, assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/ROADMAP.md, docs/DECISIONS.md

---
**Date:** 2026-08-30
**Feature:** Bug fix — Component detail tables only showing first row (v152)
**Decision:** Removed the spread operator from all five `el("tbody", {}, ...rows)` calls in `openComponentDetail`, changing them to `el("tbody", {}, rows)`. No other changes.
**Why:** `el(tag, attrs, kids)` takes exactly three positional parameters; the spread operator was passing each row as a separate positional argument beyond the third, so only `rows[0]` was ever rendered. The data in the database was correct throughout — all version, document, material, used-in, and changelog rows existed. This was a pure frontend rendering bug. The v151 backend fix (explicit `is_current` retire) is also correct and harmless, but the missing rows were never a database problem.
**Files changed:** assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/ROADMAP.md, docs/DECISIONS.md

---
**Date:** 2026-08-30
**Feature:** Bug fix — "Can't find variable: role" in component detail panel (v153)
**Decision:** Added `role` as a second parameter to `bomTreeView(token, role)` and updated the single call site in `renderProduct` from `bomTreeView(token)` to `bomTreeView(token, role)`. The `openComponentDetail` function (defined inside `bomTreeView`) closes over `role` to gate the status-edit block behind `if (role === "rushroom")`.
**Why:** `renderProduct(role, mount)` received `role` correctly but passed only `token` to `bomTreeView`, so `role` was never in scope for the inner functions. The status edit block added in PROP-023 introduced the first use of `role` inside `bomTreeView`, exposing the missing parameter.
**Files changed:** assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/ROADMAP.md, docs/DECISIONS.md

---
**Date:** 2026-08-30
**Feature:** Bug fix — "Can't find variable: role" correct fix (v154)
**Decision:** Added `role` as an explicit 5th parameter to `openComponentDetail(componentId, token, panel, nodeData, role)` and updated all 7 call sites to pass it through. The two external entry points (`ondblclick` handlers inside `bomTreeView`) pass the `role` that `bomTreeView` now receives as its second param; the five internal recursive refresh calls forward `role` from the function's own parameter.
**Why:** `openComponentDetail` is a peer-level function inside the main app closure — the same scope level as `bomTreeView`, `statusOverviewView`, and `renderProduct`. It cannot close over `bomTreeView`'s local variables. The v153 fix incorrectly assumed nesting; this fix threads `role` as a value through the call chain instead, which works regardless of scope structure.
**Files changed:** assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/ROADMAP.md, docs/DECISIONS.md

---
**Date:** 2026-08-30
**Feature:** Bug fix — "Can't find variable: role" complete fix (v155)
**Decision:** Added `role` as the 8th parameter to `renderBomTree` and updated its single call site inside `bomTreeView` to pass `role`. Combined with the v154 fix (role as 5th param on `openComponentDetail`), all three peer functions that reference `role` — `bomTreeView`, `renderBomTree`, `openComponentDetail` — now receive it explicitly. The full chain is: `renderProduct(role)` → `bomTreeView(token, role)` → `renderBomTree(..., role)` → `openComponentDetail(..., role)`.
**Why:** All three functions are defined at the same scope level inside the main app closure. None can close over another's local variables. `role` must be threaded explicitly as a parameter through the entire call chain. The PROP-023 status edit block was the first code inside these functions to use `role`, which is why this was never caught before.
**Files changed:** assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/ROADMAP.md, docs/DECISIONS.md

---
**Date:** 2026-08-30
**Feature:** PROP-024 Component Version History — Full State Access Per Revision
**Decision:** Store version snapshot as JSONB on `bom_component_versions` rather than adding version-scoped FK columns to `component_documents` / `component_materials`.
**Why:** Adding `component_version_id FK` to the document and material tables would require migrating all existing rows and changing how documents are linked (to a version, not a component). The JSONB approach is additive-only: one new nullable column, no schema changes to existing linking tables, no migration of existing data. The tradeoff is that documents added after a bump but before the next are not captured — acceptable for MVP and documented in the UI as "snapshot as of version creation."
**Files changed:** supabase/migrations/0014_version_snapshot.sql, supabase/functions/portal-api/index.ts, assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-08-30
**Feature:** Bug fix — BOM tab classification type-only
**Decision:** Tab placement in `groupFiltered()` now uses only `c.type`; removed `|| c.has_children` from the Assemblies condition.
**Why:** `has_children` was added so that any component with children would surface in the Assemblies tab, but this caused Component-typed nodes to migrate tabs as soon as they got their first child — the wrong behaviour. Tab identity must be stable and reflect what the node *is* (its type), not what edges it has. `has_children` remains correct for driving the expand button.
**Files changed:** assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-08-30
**Feature:** PROP-025 Structural BOM Tab Classification + Meaningful Type Values
**Decision:** Tab classification uses `has_children` (structural) rather than the `type` field; component type values renamed from Component/Product/SparePart/Refurb to part/raw_material/sub_assembly/finished_good/spare_part.
**Why:** The old type values ("Component", "Product") clashed with tab names and led to visually contradictory states — a node typed "Component" appearing in the Components tab with an expand arrow because it had children. Structural routing means the UI reflects reality: if it has children it IS an assembly, regardless of what type label it carries. Renaming types to manufacturing categories makes the badge meaningful without conflicting with tab terminology.
**Files changed:** supabase/migrations/0015_rename_component_types.sql, supabase/functions/portal-api/index.ts, assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-08-30
**Feature:** PROP-026 Component Images — Paste, Drop, or Pick from Disk
**Decision:** Store component images in the existing `documents` bucket under a `component-images/` prefix rather than a dedicated `component-images` bucket.
**Why:** Creating a new bucket requires Supabase dashboard access and separate RLS bucket policies. Reusing the `documents` bucket with a path prefix achieves the same isolation at zero extra infra cost. Images are only exposed via 1-hour signed URLs (same as documents), keeping access control consistent.
**Files changed:** supabase/migrations/0016_component_images.sql, supabase/functions/portal-api/index.ts, assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-08-31
**Feature:** Bug fix — BOM Node tree arrows cannot collapse after initial expand
**Decision:** Changed open-state check from `display !== "none" && display !== ""` to `display !== "none"` in the outer BOM Node list expand button.
**Why:** A freshly-rendered expanded tree has `style.display = ""` (the browser default for visible). The extra `!== ""` condition made this evaluate to `false`, so every click went into the expand branch and never collapsed. Empty string means visible — only `"none"` means hidden.
**Files changed:** assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-08-31
**Feature:** Photos in New BOM Node creation modal
**Decision:** Queue images as `File` objects with local `createObjectURL` previews during the modal; upload them to Supabase Storage only after `addComponent` returns the new component ID. Upload failures are swallowed (best-effort) — the component was already created successfully.
**Why:** The signed upload URL requires a `component_id`, which doesn't exist until after creation. Queueing avoids a two-step UX while keeping the upload flow identical to the detail panel (`imageUploadUrl` → XHR PUT → `addComponentImage`). No new API actions needed.
**Files changed:** assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-08-31
**Feature:** Inline photo thumbnails on BOM Node list rows with hover preview
**Decision:** One `listComponentThumbnails` request fetches the first image per component for the whole org, rather than N per-component requests.
**Why:** Fetching images individually per row would fire N concurrent API calls on every list load — one org-wide query deduplicates in JS and generates signed URLs only for components that have images. A single shared tooltip div (pointer-events:none) is repositioned on mouseenter rather than creating one tooltip element per row.
**Files changed:** supabase/functions/portal-api/index.ts, assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-08-31
**Feature:** Bug fix — BOM thumbnail hover tooltip invisible (stacking context)
**Decision:** Moved the tooltip `<div>` from `wrap` to `document.body`; assigned `id="bom-thumb-tooltip"` so re-renders remove the previous element before creating a new one.
**Why:** `position:fixed` is only viewport-relative when no ancestor has a CSS `transform`, `filter`, `will-change`, or `perspective`. Any such ancestor creates a new containing block that traps the fixed element inside it. Appending to `document.body` (which has no such ancestor) guarantees true viewport positioning regardless of the page's CSS.
**Files changed:** assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-08-31
**Feature:** Click BOM list thumbnail to open full lightbox
**Decision:** Inline the lightbox overlay directly in the thumbnail's `onclick` handler rather than extracting the `openLightbox` helper from `openComponentDetail`.
**Why:** `openLightbox` is scoped inside `openComponentDetail` and extracting it would widen its scope for a single call site. The lightbox is three lines — duplicating it inline is the right call at this scale. `stopPropagation` prevents the row's `ondblclick` from firing; tooltip is hidden immediately on click to prevent visual overlap.
**Files changed:** assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-08-31
**Feature:** PROP-027 — Shared Component Awareness (BOM Tree Refresh & Usage Indicators)
**Decision:** Aggregate parent counts in JS rather than a Postgres GROUP BY via RPC; re-fetch all expanded BOM trees in `refreshTree()` rather than targeted invalidation.
**Why:** JS aggregation over `bom_edges` is simpler (no migration, no RPC function) and sufficient at Rushroom's scale. Re-fetching all expanded trees on refresh is O(N parallel getBom calls) but N is typically 0–3 in practice; it ensures no stale data without complex cache-invalidation bookkeeping. A targeted "invalidate this root only" approach would require threading `expandedTrees` through the entire `openAddChildModal` call chain — not worth the complexity for now.
**Files changed:** supabase/functions/portal-api/index.ts, assets/app.js, index.html, CLAUDE.md, docs/IDEAS.md

---
**Date:** 2026-08-31
**Feature:** Fix — input fields match button height everywhere
**Decision:** Single base `.up-text` CSS rule (`min-height:44px; box-sizing:border-box; padding:0.5rem 0.75rem`) rather than per-element inline height fixes.
**Why:** The root cause was structural — `.btn` sets `min-height:44px` globally but `.up-text` had zero base CSS. One rule fixes all 9 occurrences simultaneously. Per-element fixes would be brittle and easy to miss on new inputs. Box-sizing included because inputs default to content-box, which causes width surprises when padding is added.
**Files changed:** assets/styles.css, index.html, CLAUDE.md

---
**Date:** 2026-08-31
**Feature:** Multi-image lightbox navigation in component image gallery
**Decision:** Refactored `openLightbox(url)` → `openLightbox(images[], startIndex)` rather than a separate navigator wrapper. Keyboard events cleaned up via `removeEventListener` on close.
**Why:** The array-based signature is the minimal change that supports N images — no second overlay, no separate state object. Keyboard listener is attached to `document` and explicitly removed on close (both Escape and backdrop click) to avoid stale handlers accumulating across opens. Arrows are omitted entirely when `images.length === 1` so the single-image case is visually clean.
**Files changed:** assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-08-31
**Feature:** Multi-image lightbox in BOM list row thumbnails
**Decision:** Inline async fetch + duplicate multi-image lightbox code in `renderRootRow` onclick, rather than hoisting `openLightbox` to a shared scope.
**Why:** `openLightbox` is defined inside `openComponentDetail` — not accessible from `bomTreeView`/`renderRootRow`. Hoisting it to module scope would be a larger refactor with no other benefit yet. At this scale, duplicating ~30 lines of well-understood lightbox code is the safer, localised change; a future refactor can extract it when a third call site appears.
**Files changed:** assets/app.js, assets/config.js, index.html, CLAUDE.md

---
**Date:** 2026-08-31
**Feature:** Bug fix — deleteComponent blocked by component_images FK
**Decision:** Application-level cascade (fetch images → remove storage objects → delete DB rows) in `deleteComponent`, rather than adding `ON DELETE CASCADE` to the FK in a new migration.
**Why:** A DB-level cascade deletes the `component_images` rows but leaves the storage objects orphaned — the bucket accumulates unreachable files indefinitely. The application-level approach mirrors what `deleteComponentImage` already does for individual images. No schema change needed; the fix is one deploy of the edge function.
**Files changed:** supabase/functions/portal-api/index.ts

---
**Date:** 2026-08-31
**Feature:** Inline type editor in component detail panel
**Decision:** Reuse the existing `updateComponent` action (which already accepts `type`) rather than adding a dedicated `setComponentType` action. Mirror the lifecycle status editor pattern (dropdown + save button in the panel).
**Why:** `updateComponent` already validates the six valid type values server-side. A dedicated action would be dead weight. The status editor is the established pattern for inline field editing in the detail panel; mirroring it keeps the UI consistent and the code predictable.
**Files changed:** assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-08-31
**Feature:** Fix — +child button on BOM list rows + Assemblies tab routing
**Decision:** Add +child directly to the root list row rather than only inside the expanded tree; route sub_assembly and finished_good to Assemblies tab by type rather than by has_children.
**Why:** The expand arrow (▶) gating on has_children created a chicken-and-egg problem — no way to add a first child to a new leaf node. Adding +child to the row breaks the loop with minimal code. Tab routing by type is more predictable: the user declares intent (sub_assembly) and the tab reflects it immediately, not only after the node acquires children.
**Files changed:** assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-08-31
**Feature:** Fix — +child/+sib restricted to assembly types; type-only tab routing (v170–v172)
**Decision:** Type is the sole authority on tab placement and on whether a node can have children. part/raw_material/spare_part are always leaf nodes; sub_assembly/finished_good are always assembly containers. has_children plays no role in either decision.
**Why:** Allowing has_children to drive tab placement created a confusing mid-interaction jump (a part moved from Components to Assemblies the moment its first child was added). Restricting +child/+sib to assembly types enforces the intended BOM semantics in the UI: the user declares what something IS via the type field, and the system respects that declaration consistently.
**Files changed:** assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-08-31
**Feature:** Fix — duplicate root row in BOM tree expansion (v173)
**Decision:** `renderBomTree`'s `buildRows()` walk starts from the root's children (not the root itself), numbering them 1, 2, 3… with `parentNode` set to the root node.
**Why:** The assembly root is already rendered as the list-row header; starting the DFS walk at the root caused it to appear a second time as position "1" inside its own expanded tree. Setting `parentNode = nodeMap[rootId]` for depth-0 children ensures +sib on those children correctly targets the parent assembly.
**Files changed:** assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-08-31
**Feature:** Fix — assembly types visible in both Components and Assemblies tabs (v174)
**Decision:** `groupFiltered()` pushes `sub_assembly` and `finished_good` nodes into both `grouped.assemblies` and `grouped.components`, so they appear in both tabs simultaneously.
**Why:** A sub-assembly is still a component — it has a part number, lifecycle status, images, and a detail panel. Routing it exclusively to Assemblies made it invisible as a standalone record in the flat Components list. The correct model: Components tab is a universal flat list of every non-product-family node; Assemblies tab overlaps for assembly types to show the BOM tree view.
**Files changed:** assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-08-31
**Feature:** Revert — restore exclusive tab routing (v175)
**Decision:** Tab routing is strictly exclusive: `part`/`raw_material`/`spare_part` → Components only; `sub_assembly`/`finished_good` → Assemblies only; `product_family` → Dynamic BOMs only.
**Why:** v174 added sub_assembly/finished_good to both tabs, which was semantically wrong. A sub-assembly is not a standalone part — it is an aggregation of parts. The Components tab should list only items that exist independently as leaf-node parts. When a node's type changes from part → sub_assembly, moving it from Components to Assemblies is correct and intentional behavior.
**Files changed:** assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-09-01
**Feature:** PROP-028 — BOM Tree Terminology & Interaction Consistency
**Decision:** Rename "Components" tab → "Parts", "Component" column header → "Part", "+sib" button → "+part". The tooltip on +part retains "Add sibling" for precision.
**Why:** The tab that shows leaf-node types (part/raw_material/spare_part) should be called "Parts" — "Components" was ambiguous because sub-assemblies are also components of their parents in manufacturing terminology. "+sib" (sibling) is a computer-science tree term; "+part" describes the action in manufacturing vocabulary: add another part at the same level in the assembly.
**Files changed:** assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-09-01
**Feature:** PROP-029 — Simplified type system (part / sub_assembly / finished_good)
**Decision:** Three types only. `finished_good` is a leaf node (Parts tab, no +child) — it is a bought-in complete product, never assembled by Rushroom. `raw_material`, `spare_part`, `product_family` removed from all type pickers; existing DB rows untouched. `+sib` label restored.
**Why:** The previous six-type system mixed manufacturing categories with structural roles. The simplified model maps directly to what Rushroom actually does: make parts, assemble sub-assemblies from parts, buy finished goods. Dynamic BOM is a separate concept (not a node type) — product families are built from existing sub-assemblies and parts.
**Files changed:** assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-09-01
**Feature:** Fix — unlimited depth in Assemblies BOM tree (v178)
**Decision:** Within an Assemblies BOM tree, every row gets +child and +sib regardless of the node's type. Type controls only top-level tab placement, never child-add capability inside a tree.
**Why:** Restricting +child to sub_assembly/finished_good typed nodes made it impossible to build multi-level depth without first leaving the tree to change a node's type. The correct model: any node inside an assembly can have children; the tree is the place where structure is built freely. A new component created via +child is added to bom_components normally and appears in the Parts tab as a standalone record.
**Files changed:** assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-09-01
**Feature:** Fix — Parts tab flat rows only (v179)
**Decision:** Expand arrow in `renderRootRow` requires `comp.type === "sub_assembly" || comp.type === "product_family"` in addition to `has_children`. Leaf-type nodes (part, finished_good) never show BOM tree expansion in the flat Parts list.
**Why:** When a part is used as a child inside an assembly it gains has_children=true in the DB. Without the type gate it rendered a BOM tree in the Parts tab — the wrong context. The Parts tab is the flat catalog; BOM trees belong in Assemblies.
**Files changed:** assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-09-01
**Feature:** PLM dual-view — Parts = master catalog; Assemblies = has_children (v180)
**Decision:** Every non-product_family component appears in the Parts tab (master catalog). A component also appears in the Assemblies tab when has_children=true. The `type` field is a manufacturing-classification attribute only — it no longer determines tab placement. +child available on every component row (rushroom role). groupFiltered() pushes all to components; those with has_children also to assemblies.
**Why:** Standard PLM practice — every item is a part first (it has a part number and identity). Some parts also have a BOM (they are assemblies). These are not mutually exclusive. Routing by type forced users to choose one identity; routing by has_children lets the system reflect reality: a component naturally becomes an assembly the moment it gets its first child.
**Files changed:** assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-09-01
**Feature:** Fix — Parts tab catalog-only; +child removed; sub_assembly always in Assemblies tab (v183)
**Decision:** `+child` in `renderRootRow` gated on `allowExpand` (false in Parts tab). `groupFiltered()` routes `sub_assembly` typed nodes to the Assemblies tab regardless of `has_children`.
**Why:** Adding a child to a part from the flat catalog was modifying an existing BOM structure without the user intending to — Parts tab is a read-only catalog, not a place to build structure. Removing `+child` from the Parts tab enforces this. The `groupFiltered` change is necessary to close the chicken-and-egg loop: a freshly created `sub_assembly` node has no children yet, so without the type-based route it would never appear in the Assemblies tab, leaving the user with no way to build it out. By routing on `type === "sub_assembly"` (regardless of `has_children`), the node is immediately available in Assemblies after creation, where `+child`/`+sib` work correctly.
**Files changed:** assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-09-01
**Feature:** Fix — Parts tab tree-state restore guard (v182)
**Decision:** Added `allowExpand &&` to the `expandedTrees` restore condition inside `renderRootRow`. The expand-button suppression (v181) was correct but incomplete — the restore block that re-renders cached tree state on `renderAll()` had no corresponding guard, so a component expanded in the Assemblies tab would still show its full BOM tree when the Parts tab re-rendered (e.g. after `refreshTree()` fires post-child-add).
**Why:** `expandedTrees` is a shared in-memory map across all tabs. Suppressing the expand button prevents the user from manually expanding in Parts tab, but `refreshTree()` re-fetches BOM data for all previously-expanded ids and calls `renderAll()` — the restore block then fires unconditionally, undoing the v181 fix. The correct invariant is: the tree body never renders in Parts tab, not just the expand button. One `allowExpand &&` guard enforces it at the only place where `expandedTrees` state is consumed during render.
**Files changed:** assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-09-01
**Feature:** Fix — Parts tab always flat; no BOM tree expansion (v181)
**Decision:** `renderRootRow` gains an `allowExpand` parameter (default `false`). `renderAll` passes `allowExpand = activeTab !== "components"`. The expand arrow is only rendered when `allowExpand && comp.has_children`. Parts tab is always flat regardless of `has_children` or `type`.
**Why:** The v180 PLM dual-view correctly placed all components in the Parts tab as a master catalog, but the has_children-based expand gate made some parts render BOM trees inside the flat catalog — e.g. a component typed "part" with has_children=true showed its entire assembly tree in the Parts tab. This made it impossible to find the isolated part without seeing structural context that belongs only in the Assemblies view. The `allowExpand` context parameter decouples the "is this component also an assembly?" question from "should this view show tree expansion?" — the Parts tab never needs tree expansion; its purpose is the flat catalog where you pick individual parts.
**Files changed:** assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-09-02
**Feature:** PROP-030 — Manufacturing BOM: Postponement Routing & Work Orders (v184)
**Decision:** Routing lives on the product_family (not on individual components), steps are atomic physical actions with instruction_text + reference_document_id (not operation type alone), and variant_condition on steps uses the same JSONB containment pattern as bom_edges so different configurations trigger entirely different operation sequences. Work orders are per-order snapshots — immutable at creation time so routing definition changes never affect in-flight orders. Pull list split into "Pull & process" (components with processing steps) and "Pull & pack" (straight pick). Built as a separate "Manufacturing BOM" tab to protect the working Product BOM view.
**Why:** Rushroom operates a postponement manufacturing model (buy semi-finished panels generically, finalize to customer order). No ERP/MES licensing — full-stack IP ownership means MES-layer concepts belong in this system. Atomic steps with free-text instructions are needed because operations are dynamic and complex (one panel: drill + mill + insert two fasteners; another: CNC routing only). The snapshot model prevents in-flight work orders from being affected by routing definition changes.
**Files changed:** supabase/migrations/0017_manufacturing_bom.sql, supabase/functions/portal-api/index.ts, assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-09-02
**Feature:** PROP-030 Schema Correction — component_routing_steps replaces family_routing_steps (v186)
**Decision:** Manufacturing steps are owned by a component scoped to a product family — compound scope (component_id, family_id) — not owned by the family. A purchased component can appear in multiple product families with entirely different manufacturing operations per family. `family_routing_steps` (family-scoped, with optional `applies_to_component_id` annotation) is replaced by `component_routing_steps` (compound scope: both columns NOT NULL, UNIQUE on (component_id, family_id, step_number)). `work_order_steps.applies_to_component_id` is replaced by `component_id`. UI flow changes from family→flat step list to family→component card grid (step counts per component per family)→per-component step editor. New action `listFamilyRoutingOverview` returns step counts for all components in a family in one query. `createWorkOrder` now iterates resolved components, fetches their steps from `component_routing_steps` WHERE component_id=comp AND family_id=family, and assigns flat global step numbers.
**Why:** The original schema modelled steps as "belonging to a product family, optionally annotated with a component". The user clarified that the correct model is the inverse: steps are owned by a component and only make sense within a particular family context. The same panel component SKU can be purchased generically and used in multiple product families — its drilling pattern for Family A differs from Family B. Family-scoped steps with `applies_to_component_id` as an annotation cannot enforce this — the same component can only have one set of steps globally. Migration 0018 drops and recreates all 0017 tables (no production data was present). No frontend API contract breakage — the old actions kept their names with updated signatures.
**Files changed:** supabase/migrations/0018_fix_routing_schema.sql, supabase/functions/portal-api/index.ts, assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/ROADMAP.md

---
**Date:** 2026-09-02
**Feature:** PROP-030 architecture correction — product_family is not a BOM node type (v189)
**Decision:** Product families are a separate entity dimension, not a BOM component type. A product family = a named set of parts/assemblies (e.g. "LED Panel Series A"). The same component (e.g. "M4 screw") can belong to multiple families and have different manufacturing steps per family. This means: (1) a new `product_families` table independent of `bom_components`; (2) a `product_family_members` many-to-many table linking components to families; (3) `component_routing_steps.family_id` will FK to `product_families` rather than `bom_components`. The `product_family` BOM node type (used for Configure-to-Order variant BOMs) is a separate concept and stays — but is no longer creatable via the New BOM Node type picker and the PLM tab reverts to "Dynamic BOMs".
**Why:** The original PROP-030 implementation reused the existing `product_family` BOM node type as the scope for routing steps. This was wrong: Rushroom's postponement model requires that a purchased component (one article number, shared across families) can have different in-house operations depending on which product family it ends up in. That dependency is on the family concept, not on the Configure-to-Order BOM root node. Using the BOM root as the scope would mean only components directly in that BOM tree can have steps defined — breaking cross-family sharing of purchased components.
**Files changed:** assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/ROADMAP.md

---
**Date:** 2026-09-02
**Feature:** PROP-030 migration 0019 — product_families + product_family_members tables; component family tagging (v190)
**Decision:** Completed the architecture correction: `product_families` and `product_family_members` tables are live. `component_routing_steps.family_id` now references `product_families` (not `bom_components`). `work_orders.family_id` references `product_families`; `selections JSONB` column removed from `work_orders`. Work order pull list sourced directly from `product_family_members` — no BFS BOM resolution needed. Component detail panel gains a product family tagging section (multi-family chips with × remove + assign picker). Manufacturing Steps tab loads component card grid from `listFamilyMembers` instead of a BOM tree walk. Eight new API actions for product family CRUD and membership management.
**Why:** Finalises the PROP-030 schema so that (a) routing steps are correctly scoped to (component, product_family) where product_family is a first-class entity rather than a BOM node type, and (b) users can tag any part or assembly to one or more product families directly from the component detail panel — supporting Rushroom's postponement model where the same purchased SKU participates in multiple product families with different in-house processing. Removing `selections` simplifies the work order model — the pull list is deterministic from family membership, so variant configuration at work-order creation time is not needed.
**Files changed:** supabase/migrations/0019_product_families.sql, supabase/functions/portal-api/index.ts, assets/app.js, index.html, CLAUDE.md, docs/SYSTEM_OVERVIEW.html, docs/ROADMAP.md

---
**Date:** 2026-09-13
**Feature:** PROP-031 — Rich Part Data Record (component_metadata)
**Decision:** One dedicated `component_metadata` table (UNIQUE on component_id) holding 28 nullable columns across 5 sections. Metadata is version-snapshotted into `bom_component_versions.version_snapshot` at every `bumpComponentVersion` call — no separate `component_metadata_versions` table needed. All future AI-extracted spec data (drawings, datasheets) writes to this same table, not a parallel structure. Overflow goes to a `custom_specs JSONB` column rather than schema additions.
**Why:** A single row per component avoids the fan-out query complexity of a key-value metadata store and keeps the 5-section schema explicit for DPP/ESPR Article 7 compliance. Snapshotting into the existing version_snapshot JSONB is zero-migration version control: the bump mechanism already runs; augmenting its payload adds no new tables. Separating compliance fields (WEEE, conflict minerals, recycled content, carbon footprint) as first-class columns — not freeform text — means DPP generation can be purely a query, not an NLP parse.
**Files changed:** supabase/migrations/0020_component_metadata.sql, supabase/functions/portal-api/index.ts, assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-09-13
**Feature:** PROP-032 — make_or_buy sourcing field
**Decision:** `make_or_buy TEXT NOT NULL DEFAULT 'purchased' CHECK (…)` column on `bom_components` with four values: purchased / manufactured / assembled / subcontracted. Field is informational only — it does not gate BOM inclusion, MBOM membership, or manufacturing routing scope. Validated in `updateComponent` at the edge function (not a DB CHECK alone) so the error message is user-readable.
**Why:** Rushroom needs to see at a glance which parts arrive from suppliers vs which are built in-house. The four values map to Rushroom's actual procurement patterns (buy finished, make from raw, assemble sub-assemblies, subcontract to third party). Keeping it informational avoids gating logic that would need constant updating as sourcing decisions change; the field is the data, not the policy.
**Files changed:** supabase/migrations/0021_make_or_buy.sql, supabase/functions/portal-api/index.ts, assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-09-13
**Feature:** Fix — deleteComponent FK cascade cleanup
**Decision:** `deleteComponent` now explicitly deletes rows in `work_order_components`, `component_routing_steps`, and `product_family_members` before the final `bom_components` delete. No ON DELETE CASCADE was added to the migration-defined FKs.
**Why:** ON DELETE CASCADE on manufacturing tables would silently wipe work order history when a component is deleted — an audit-trail concern. Explicit cleanup in application code makes the deletion sequence visible and auditable, and allows future hardening (e.g. blocking delete if an active work order references the component).
**Files changed:** supabase/functions/portal-api/index.ts

---
**Date:** 2026-09-13
**Feature:** Fix — type-only tab routing in groupFiltered()
**Decision:** `sub_assembly` typed components route exclusively to the Assemblies tab; all other types route to the Parts tab. `has_children` is no longer used as a tab-routing signal anywhere in `groupFiltered()`.
**Why:** The original `has_children`-based routing caused two bugs simultaneously: a freshly created `sub_assembly` with no children yet would appear in Parts (because has_children=false), and a `part`-typed component that happened to have children (gained via +child in the Assemblies tree) would spill into Assemblies. Type is a stable, user-assigned classification; `has_children` is derived structural state that changes as the tree is edited. Routing on type alone makes tab placement deterministic and immune to tree edits.
**Files changed:** assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-09-13
**Feature:** PROP-033 — Stocked Assembly Variants
**Decision:** Materialised stocked variants are first-class `bom_components` (type=sub_assembly), not a separate entity. Back-references (`source_family_id`, `source_config_id`) on `bom_components` link each variant to its origin. The `bom_edges` unique constraint is relaxed to a partial index (unconditional edges only) so variant-conditional edge pairs can coexist.
**Why:** Saved configurations are ephemeral records of attribute selections — they have no part number, lifecycle status, or orderable identity. Manufacturing, procurement, and order management all need a real component SKU. Making the materialised variant a standard `sub_assembly` means it participates in all existing workflows (BOM trees, work orders, product family membership) with zero special-casing. The partial unique index preserves the duplicate-edge guard for the common case (unconditional edges) while unlocking variant-conditional multiplicity needed for PROP-015-style multi-quantity scenarios.
**Files changed:** supabase/migrations/0022_stocked_variants.sql, supabase/functions/portal-api/index.ts, assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-09-13
**Feature:** PROP-034 — Manufacturer vs Supplier
**Decision:** Added two columns (`manufacturer_name`, `manufacturer_part_number`) to `component_metadata` rather than creating a separate manufacturers table or a generic contacts table.
**Why:** The Rushroom use-case is a BOM-line-level annotation ("this part is made by X, bought from Y"), not a CRM-style company registry. A dedicated join table would add 2–3 extra queries per component load with no benefit at this scale. The simple column approach keeps `upsertComponentMetadata` as the single write surface for all procurement metadata and requires only one migration file (0023).
**Files changed:** supabase/migrations/0023_manufacturer_fields.sql, supabase/functions/portal-api/index.ts, assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-09-13
**Feature:** PROP-035 — Component Variant Groups + Inline Name Editor
**Decision:** Each colour/finish/size variant is a distinct `bom_component` SKU; variant groups link siblings via a new many-to-many join (`component_variant_groups` + `component_variant_members`) without modifying the BOM tree structure.
**Why:** Alternatives considered: (a) a single abstract "panel" component with a colour attribute — rejected because it conflates the BOM tree node with a product catalogue concept and makes part numbers ambiguous; (b) an attribute column on `bom_components` — rejected because a single attribute can't express multi-dimensional variation (colour × size). The join-table approach keeps every variant as a first-class, stockable, orderable component while making sibling relationships navigable from the Overview tab. Stock/reorder tracking intentionally deferred to a future PROP — the group structure is the prerequisite, not the inventory numbers.
**Files changed:** supabase/migrations/0024_component_variant_groups.sql, supabase/functions/portal-api/index.ts, assets/app.js, index.html, CLAUDE.md

---
**Date:** 2026-09-13
**Feature:** Inline Name / Part no. / OEM no. editor (UX fix)
**Decision:** Exposed `name`, `part_number`, and `oem_number` as editable fields in the Overview tab of the component detail panel, calling the existing `updateComponent` action.
**Why:** The BOM history trigger on `bom_components` already records every field change; renaming a node was previously impossible without delete-and-recreate, which would orphan all history, edge references, and document links. Surfacing the editor in the Overview tab (Rushroom-only) gives operators a safe in-place correction path. No new API action or migration needed.
**Files changed:** assets/app.js, index.html

---
**Date:** 2026-09-14
**Feature:** Bug fix — BOM tree `×` destroyed components instead of unlinking
**Decision:** The unlink-vs-delete branch keys on `parentNode`, not on `depth`. Registry deletion is reachable only from the card-header `×` (with its danger modal); the `×` inside a tree always unlinks.
**Why:** The tree deliberately does not render its own root — the root is the list-row header — so `buildRows()` seeds the root's direct children at `depth 0`. Branching on `depth > 0` therefore sent every *direct* child of an assembly down the destroy path, calling `deleteComponent` and cascading through `component_documents`, `component_materials`, `bom_component_versions`, component images (storage objects included) and routing rows; only grandchildren unlinked correctly. Re-indexing the walk to start at depth 1 was rejected: `depth` also drives the ASCII connector maths and the Dynamic BOM button rules, so shifting it would have moved a destructive bug into two cosmetic/behavioural ones. `parentNode` is the semantically correct discriminator — a row inside a tree has a parent by construction, so it can never be a registry root — and it is already computed and passed for every row. Seeded with an `{ id: rootId }` fallback so a missing root node cannot silently re-open the destructive path. `removeBomEdge` was never at fault: it soft-closes the edge via `effective_to` and does not touch `bom_components`.
**Files changed:** assets/app.js

---
**Date:** 2026-09-14
**Feature:** Cache-bust location correction + page version sync
**Decision:** `?v=N` is documented as living on the asset tags in `index.html`. CLAUDE.md and `.claude/commands/ship.md` corrected, and /ship Step 5 now enumerates the six asset tags. supplier.html, reset.html and verify.html synced to the current version.
**Why:** Both CLAUDE.md and the /ship command said the cache bust lived in `assets/config.js`, which carries no version string at all — a /ship run following that instruction would have bumped nothing and shipped stale assets. Enumerating the tags prevents the follow-on failure of bumping one tag and missing five. The three secondary pages had drifted to v105 and v72 while index.html was at v201, all loading the same shared `config.js` / `api.js` / `app.js`; since `?v` is only a browser cache key (Pages serves current assets at any `?v`), this stranded returning visitors on old cached copies rather than withholding code from new ones. Syncing converges them. Verified before bumping that supplier.js's `window.Portal` contract (`apiEnabled`, `renderApi`, `setupApiGate`, `wireTabs`) is still satisfied by app.js.
**Files changed:** CLAUDE.md, .claude/commands/ship.md, supplier.html, reset.html, verify.html

---
**Date:** 2026-09-14
**Feature:** PROP-036 — BOM Tree Editable Structure (depth semantics, shared-edit warning, stable order, move)
**Decision:** Four choices, each deliberate. **(1)** Permission guards in the tree renderer are named booleans, never `depth` comparisons. **(2)** Dynamic BOMs accept sub-tree edits and the blast radius is surfaced ("allow + warn"), reversing the previously documented restriction. **(3)** Sibling position is a stored `sort_order` on `bom_edges`, backfilled in gaps of 10. **(4)** Move is edge-scoped and keyed on `edge_id`, committing as close-then-insert.
**Why:** **(1)** The tree does not render its own root, so `buildRows()` seeds the root's children at `depth 0` and any guard written as `depth > 0` is one level off from intent — that mismatch destroyed a component in v202. Re-indexing the walk to start at 1 was rejected because `depth` also drives `connector()`'s ASCII maths and the Dynamic BOM button rules, which would have converted one destructive bug into two cosmetic ones. **(2)** The alternative — forbid the edit and send the user to the component's own tree — was rejected as not matching how the tree is read; but the edit cannot be made local, because there is no per-Dynamic-BOM copy of a sub-assembly and `+child` necessarily writes to the shared component. Permitting it while naming the other affected assemblies (via the existing `listParentsOf`) keeps editing where users expect it and makes sharing visible at the moment it matters instead of discovered later. Note the deliberate asymmetry with Move: Move genuinely touches only the assembly on screen, whereas `+child` is inherently global — same warning surface, different blast radius, and the wording must not conflate them. **(3)** `getBom` had no `ORDER BY` at all, so the "Pos." column was the array index of an unordered result and could reshuffle between loads; a BOM whose line numbers move on their own is unusable as a build instruction. Gaps of 10 allow an insert between neighbours without renumbering the sibling set. **(4)** Edge-scoping is the user's explicit rule and matches `removeBomEdge`'s existing behaviour. Keying on `edge_id` is not a preference but a requirement: PROP-033 replaced the unique constraint with a partial index covering unconditional edges only, so several conditional edges may legally exist between one pair and any pair-keyed action hits all of them — which is exactly the latent bug found in `removeBomEdge` and fixed here. Close-then-insert is required because `trg_check_bom_cycle` (migration 0007) is a `BEFORE INSERT` trigger: it must evaluate against the post-move ancestor set, or a legitimate re-parent inside the same branch is falsely rejected. The old edge is re-opened if the insert fails so a child is never left detached. Cycle detection was not rebuilt — the trigger already exists, contrary to an earlier reading of the migrations.
**Files changed:** supabase/migrations/0025_bom_edge_ordering.sql, supabase/functions/portal-api/index.ts, assets/app.js, index.html, supplier.html, reset.html, verify.html, CLAUDE.md
**Status:** deployed 2026-09-15 (migrations 0025 + 0026 applied, `portal-api` redeployed). Add / remove / re-add and reordering confirmed working 2026-09-15. Reordering needed three fixes first: the guard hid the controls on single-child assemblies (v204); `el()` set `disabled="false"`, which disables a button, so all of them were inert (v205); and the Move picker was rebuilt for legibility (v208). Move confirmed against production 2026-09-15: three completed moves, each closing the old edge and inserting a new active one with quantity preserved and a fresh sort_order, each audited in `bom_component_history`. Live integrity checks returned 0 duplicate active unconditional pairs and 0 NULL sort_order. The rollback branch remains unexercised because no move has failed.

---
**Date:** 2026-09-14
**Feature:** Fix — cannot re-add a child removed the same day (migration 0026)
**Decision:** `bom_edges_unconditional_unique` is redefined from `(parent_id, child_id, effective_from) WHERE variant_condition IS NULL` to `(parent_id, child_id) WHERE variant_condition IS NULL AND effective_to IS NULL`. The invariant enforced is now "at most one *active* unconditional edge per parent→child pair".
**Why:** The old index covered every unconditional row, closed ones included. Removal soft-closes an edge (`effective_to = today`) but leaves the row with its original `effective_from`, so re-adding the same child to the same parent on the same day collided with the edge that had just been removed — and succeeded the following day, which made it look intermittent. Alternatives considered: (a) hard-delete the edge row on removal — rejected, it destroys the BOM history that `effective_from`/`effective_to` exist to preserve; (b) stamp the new edge with a later `effective_from` to dodge the collision — rejected as writing a false date into a time-versioned table purely to satisfy an index; (c) keep the key and catch the error in the UI — rejected, it leaves a legitimate operation permanently blocked for the rest of the day. Once closed edges are excluded, `effective_from` is unnecessary in the key: the real rule is about what is active now. The migration closes any pre-existing duplicate active edges (keeping the most recent) before creating the stricter index, because the old definition permitted two active edges between one pair when their `effective_from` differed and leftover data would otherwise fail index creation. **Provenance worth recording:** this was a second-order defect of the v202 delete fix. Removing a direct child previously hard-deleted the component and took its edges with it, so the collision could not arise; making removal correctly unlink is what left the closed row behind to block the re-add. The v202 fix was correct — this is what it uncovered.
**Files changed:** supabase/migrations/0026_bom_edge_active_unique.sql, supabase/functions/portal-api/index.ts
**Status:** deployed 2026-09-15 (migrations 0025 + 0026 applied, `portal-api` redeployed). Add / remove / re-add and reordering confirmed working 2026-09-15. Reordering needed three fixes first: the guard hid the controls on single-child assemblies (v204); `el()` set `disabled="false"`, which disables a button, so all of them were inert (v205); and the Move picker was rebuilt for legibility (v208). Move confirmed against production 2026-09-15: three completed moves, each closing the old edge and inserting a new active one with quantity preserved and a fresh sort_order, each audited in `bom_component_history`. Live integrity checks returned 0 duplicate active unconditional pairs and 0 NULL sort_order. The rollback branch remains unexercised because no move has failed.

---
**Date:** 2026-09-15
**Feature:** PROP-037 — Editable BOM quantity
**Decision:** Quantity is edited in place on the QTY cell via a new `setEdgeQuantity` action keyed on `edge_id`, audited in `bom_component_history`. The cell edits the *edge's own* quantity while continuing to display the rolled-up total beneath it when the two differ.
**Why:** Quantity was write-once: settable when a child was linked, unchangeable afterwards. The only correction available was unlink-and-re-add — exactly the delete-and-recreate pattern PROP-036 existed to eliminate, and the pattern that met the v202 delete bug. Keying on `edge_id` rather than `(parent_id, child_id)` follows PROP-036's rule and is required for the same reason: PROP-033 permits several conditional edges between one pair, so a pair-keyed patch would rewrite all of them. Edge-scoping is the substantive choice — a quantity belongs to a parent's *use* of a component, not to the component, so changing it must not touch other assemblies that happen to use the same part; this matches Move and `removeBomEdge`. **The non-obvious part is the display.** The QTY column has always rendered the rolled-up quantity (`qty × e.quantity` accumulated down the tree), not the edge's own value — an assembly using 2 of a part that itself uses 2 of a child shows ×4 at that depth. Binding an editor to the number on screen would therefore have silently written the roll-up back as the edge quantity, corrupting the BOM in a way that looks right on the next render. The walk now carries `edgeQty` separately: the cell edits `edgeQty` and shows `= N` underneath when the roll-up differs, so the number being edited is visibly distinct from the number being displayed. A rejected alternative was to make the column show edge quantity only — cleaner to implement, but it discards the roll-up, which is the figure that matters when reading a BOM as a pull list.
**Files changed:** supabase/functions/portal-api/index.ts, assets/app.js, index.html, supplier.html, reset.html, verify.html, CLAUDE.md
**Status:** confirmed against production 2026-09-15 — six quantity changes audited in `bom_component_history`, including edits at nested depth where the rolled-up figure differs from the edge value. The recorded old→new pairs are edge quantities (e.g. "Adjustable Legs … from 2 to 4"), not roll-ups, which is the specific corruption the `edgeQty` split was there to prevent.

---
**Date:** 2026-09-15
**Feature:** PROP-038 — Part categories
**Decision:** Categories are a managed, org-scoped table (`part_categories`) referenced by a nullable `bom_components.category_id`, surfaced as clickable chips with counts under the Parts tab. A category is **required on create** for any type that lands in the Parts tab, enforced in `addComponent` rather than only in the UI. Existing parts keep `category_id NULL` and appear under an `Uncategorised` chip.
**Why:** The Parts tab was a flat list whose only navigation was the search box. At the thousands of parts this range is heading for that is not a minor annoyance: it forces a hand off the mouse and a typed query for what should be one click, which is the specific complaint that prompted this. Chips with live counts make the structure visible and clickable. **Managed list over a CHECK constraint:** a fixed enum of the four starting categories would have been less code, but a growing furniture range will want Packaging, Textiles, Lighting — and each would then be a migration plus an edge-function deploy, for what is really a piece of data. Free-text tags were rejected for the opposite reason: multiple tags per part make chip counts ambiguous, and typos silently split a group in two, which defeats reliable clickable navigation. **Required on create, enforced server-side:** a UI-only rule would be bypassed by the add-child path and by any future caller, and the whole value of the feature collapses the moment a meaningful share of parts is untagged. **Existing rows are not backfilled** into a default category — that would assert classifications nobody made, producing wrong data that looks right; they stay NULL and the `Uncategorised` chip makes the backlog visible and clickable until it is worked through, then disappears on its own. **Deleting a category in use is refused** rather than nulling its parts, since silently dumping a group into Uncategorised loses the information about what they were.
**Files changed:** supabase/migrations/0027_part_categories.sql, supabase/functions/portal-api/index.ts, assets/app.js, index.html, supplier.html, reset.html, verify.html, CLAUDE.md
**Status note:** built and statically checked; migration 0027 not yet applied, `portal-api` not yet redeployed, nothing exercised against the live database.

---
**Date:** 2026-09-15
**Feature:** Fix — one paste uploaded an image to two components (v212, then v213)
**Decision:** A document-level `paste` handler must yield to any modal stacked above it. Every full-screen overlay carries `data-modal-overlay`, and the component detail panel's image-paste handler returns early whenever one is present in the DOM.
**Why:** Two handlers were bound to `document` at once — the detail panel's, for its Images tab, and `openAddComponent`'s, for the New BOM Node photo queue. One Cmd+V fired both, so the image was queued onto the part being created *and* uploaded to whichever component's panel was still open behind the modal. Every duplicate pair in the data is exactly (open component, just-created component), 1.5–5 seconds apart. **v212 was a wrong diagnosis, kept because it fixed a real defect anyway:** the panel stored its unregister function in a single per-panel slot, so a second registration orphaned the first. That leak was real, but it was not this bug, and the v212 guard (`openDetailComponentId !== componentId`) could never have caught it — the panel legitimately *is* the open panel. The lesson worth keeping: the recurrence was only distinguishable from a false alarm by checking the deployed artifact (`index.html` served `?v=212` and the live `app.js` contained the guard), which ruled out "not deployed yet" and forced a second look at the diagnosis rather than a third patch on the same theory. Alternatives rejected: `stopImmediatePropagation` in the modal handler, which depends on registration order and the panel registers first; a counter of open modals, which needs every close path to decrement and there are four; checking `ev.defaultPrevented`, which is false when the panel's handler runs first. A DOM marker is order-independent and self-cleaning, since the attribute disappears with the overlay. **Rule for future modals:** any full-screen overlay must carry `data-modal-overlay`, or a paste meant for it will also reach the panel underneath.
**Files changed:** assets/app.js, .claude/commands/frontend.md (the documented Pages URL was wrong, which made the first deployment check return a 9KB stub and prove nothing)
**Status:** confirmed against production 2026-09-15 — the first upload after v213 produced a single row (12:41 UTC) where every prior paste produced a pair; `component_images` now holds 5 rows, one per component, with no duplicate pairs. The exact modal-over-panel path has not been deliberately re-run, so this is strong evidence rather than a targeted test.

---
**Date:** 2026-09-15
**Feature:** PROP-039 — AI field extraction into the component spec fields
**Decision:** `extractComponentSpecs` reads a datasheet, drawing or pasted screenshot and returns proposals — value, value *as printed* with its unit, verbatim evidence, and a confidence — which the user reviews and applies. The action never writes. Confident readings of *empty* fields are pre-ticked; a field the user has already filled is never pre-selected. Values with no matching column come back as `unmapped` and are stored in `custom_specs`.
**Why:** The spec record is ~28 fields per part and every one was being retyped from a datasheet that already stated it, which is slow and is exactly where transcription errors enter compliance data. Auto-applying was rejected outright: a wrong flame-retardant class or WEEE category is worse than an empty one, because it looks authoritative and gets exported into a DPP, and an extraction that is right 90% of the time silently corrupts one field in ten. Review-with-evidence keeps the speed while leaving the judgement where it belongs — the verbatim quote means a value can be checked without reopening the document. Pre-ticking only empty fields follows from the same principle: the system may offer to fill a gap, never to overrule a human. Units carry the highest risk of a plausible-looking error — a sheet quoting 1.2 kg against a `weight_g` column is a factor-of-1000 mistake that passes review unnoticed — so the model must return the printed form alongside the converted one, and coercion happens server-side so what is approved is exactly what is written. The `unmapped` list is the deliberate second half of the feature: information a document states but the schema cannot hold was previously discarded silently, and recurring homeless keys are the strongest available signal for which columns are actually missing. **Prerequisite fixed:** `fileBlock()` branched on extension and routed anything that was not pdf/docx/xlsx through `TextDecoder`, so a PNG became garbage text and the model was asked to read it — it did not error, it simply returned nothing useful. Screenshots are the primary source here, so a `type:"image"` block was a precondition, not an enhancement. **Bug found in passing:** `upsertComponentMetadata`'s whitelist never included `manufacturer_name` or `manufacturer_part_number`, so both PROP-034 fields had been silently discarded on every save since the day they shipped — the form accepted them, the columns existed, and nothing was written.
**Files changed:** supabase/functions/portal-api/index.ts, assets/app.js, index.html, supplier.html, reset.html, verify.html, CLAUDE.md
**Status note:** built and statically checked; `portal-api` not yet redeployed and nothing exercised against a real datasheet.

---
**Date:** 2026-09-15
**Feature:** PROP-040 — Promote a custom spec to a standard field
**Decision:** Promotion writes a row to an org-scoped `custom_spec_fields` catalogue rather than adding a column to `component_metadata`. Values stay in the existing `custom_specs` JSONB; the catalogue only decides how a key is labelled, typed, grouped and ordered. The prompt appears once a key is carried by 3+ components.
**Why:** A real typed column is the textbook answer and was rejected on operational grounds: every promotion would be a migration plus an edge-function deploy, so noticing "Diameter keeps appearing" while entering data could not be acted on in the moment — it would become a ticket, and the observation would be lost. The catalogue makes promotion a data operation with no deploy, which is the same trade already made for `part_categories`. It also makes promotion reversible: because values never move, demoting removes one row and the key simply renders as a custom spec again, where a column would have to be dropped and its data migrated back. The cost is real and worth stating: promoted fields are not typed or indexable at the database level and cannot be queried in SQL as first-class columns, so if a field later needs constraints, joins or reporting, it should graduate to a genuine column through a normal migration — the catalogue is where a field proves it deserves that, not a permanent substitute. **The 3+ threshold** is the point of the feature: a key on one part is a datasheet quirk, a key on three is a dimension of the data. Prompting on every captured value would train the user to dismiss the prompt, which is worse than not asking. Below the threshold the usage count is still shown, so the evidence is visible without an interruption.
**Files changed:** supabase/migrations/0028_custom_spec_fields.sql, supabase/functions/portal-api/index.ts, assets/app.js, index.html, supplier.html, reset.html, verify.html, CLAUDE.md
**Status note:** built and statically checked; migration 0028 unapplied and `portal-api` not redeployed.

---
**Date:** 2026-09-15
**Feature:** Fix — two columns, one "OEM number" label
**Decision:** `component_metadata.manufacturer_part_number` is the single OEM number. The Overview tab, the Create BOM Node modal and AI fill all read and write it. `bom_components.oem_number` is retired from the UI, and its column is kept.
**Why:** Both columns were labelled "OEM number" on different tabs of the same panel, so a number entered in one place was invisible in the other and neither screen was wrong. AI fill made it visible by writing the metadata column while the Overview box stayed empty, but the divergence predated it — anything typed into Overview had been landing somewhere Procurement never showed. The metadata column wins because it preserves PROP-034's pairing: Manufacturer with their part number, Supplier with theirs. Making the component column canonical would have been less plumbing — it is older, and appears in `listComponents` — but it would leave "Manufacturer" sitting beside a number stored on a different table, which is the confusion that caused this. Keeping both with distinct labels was rejected: one identifier per part is the truth, and two boxes would go on diverging quietly. **The column is kept rather than dropped.** It holds what was entered before the reconciliation, and a migration that destroys the only record of a divergence removes the evidence of what happened. Migration 0029 backfills the metadata column from it, inserting a metadata row where none existed, and never overwrites a metadata value that is already set — where the two disagreed, the value shown in Procurement is the one that survives.
**Files changed:** supabase/migrations/0029_unify_oem_number.sql, assets/app.js, index.html, supplier.html, reset.html, verify.html, CLAUDE.md
**Status note:** built and statically checked; migration 0029 unapplied.

---
**Date:** 2026-09-15
**Feature:** Component detail panel — Relations tab
**Decision:** The Overview tab holds only the Properties card. A new Relations tab (second in the bar, with a count) collects Variant Group, Dynamic BOM configurations, Product families and Used in.
**Why:** Overview had accumulated five stacked sections, one per relationship feature shipped, so opening any component meant scrolling past the card you came to edit — and the problem was structural: every future relationship feature would land on the same tab and make it worse. Separating by *kind of question* fixes it durably: Overview answers "what is this part", Relations answers "what is it connected to". Two alternatives were rejected. A tab each for Variants, Families and Used in would reach twelve tabs, wrapping the bar on a laptop and turning a vertical hunt into a horizontal one. Collapsible sections would leave four headers still stacked above the fold and require remembering collapse state per component, which is fiddly to get right and annoying when wrong. The count on the tab label is the part that makes the move safe: hiding content behind a tab normally costs discoverability, and `Relations (3)` restores it without opening anything. The source callout stays on Overview deliberately — it is a warning about the component itself, not a relationship.
**Files changed:** assets/app.js, index.html, supplier.html, reset.html, verify.html, CLAUDE.md
**Status note:** built and statically checked; not yet exercised.

---
**Date:** 2026-09-15
**Feature:** Component detail panel opens as a centred overlay
**Decision:** The panel is mounted in a fixed, centred overlay appended to `document.body` rather than inline beneath the component list. Backdrop click and Escape close it. The overlay is deliberately **not** tagged `data-modal-overlay`, and Escape is ignored while any element carrying that attribute is present.
**Why:** Mounted inline, the panel sat below the list, so opening a component meant scrolling past every row — and the distance grew with the list, which is heading for thousands of parts. This is the second attempt at the problem: the Relations tab (v220) reorganised what was *inside* the panel, which helped, but the panel's position was the actual cause and no amount of internal tidying could reach it. **The two guards are the load-bearing part.** `data-modal-overlay` means "a modal is stacked above the detail panel, so the panel must not consume the paste" (v213); tagging the panel itself would have satisfied the letter of the pattern while silently breaking pasting into its own Images tab, because the panel would have been treated as a modal above itself. Escape is ignored while a real modal is open for the same reason in reverse — AI fill, Move and the category manager all sit above the panel, and a single Escape should dismiss the thing on top, not the surface beneath it. `openComponentDetail` retains the previous inline behaviour when a caller passes a panel without the overlay hooks, so the other mount points keep working unchanged rather than being migrated in the same commit.
**Files changed:** assets/app.js, index.html, supplier.html, reset.html, verify.html, CLAUDE.md
**Status note:** built and statically checked; not yet exercised.

---
**Date:** 2026-09-15
**Feature:** Component list scrolls in its own region
**Decision:** `treeArea` is an independent scroll region whose `max-height` is measured after every render and on resize. The toolbar, type tabs and category chips sit outside it and therefore stay in place without `position: sticky`.
**Why:** The page scrolled as one document, so the filters scrolled away with the list — at 21 parts a nuisance, at the thousands PROP-038 was built for it makes the filters unreachable exactly when they are needed. `position: sticky` on the controls was the obvious alternative and was rejected: it fails silently when any ancestor has `overflow` or a `transform`, and this file already carries a comment about that breaking the thumbnail tooltip, so it would be a fragile choice in this specific DOM. Taking the list out of page flow instead makes the controls stay put as a structural consequence rather than a CSS effect that has to keep holding. **The height is measured, not calculated in CSS,** because the category chips row exists only on the Parts tab: a hard-coded `calc(100vh - Npx)` would be correct there and wrong on Assemblies and Dynamic BOMs, and would drift again the next time a control is added above the list. The resize listener replaces any left by a previous mount — document- and window-level listeners have leaked twice in this file already this session, so registering defensively is now the house pattern rather than an afterthought.
**Files changed:** assets/app.js, index.html, supplier.html, reset.html, verify.html, CLAUDE.md
**Status note:** built and statically checked; not yet exercised.

---
**Date:** 2026-09-15
**Feature:** Detail panel — pinned header and tab bar, scrolling content
**Decision:** The panel is a flex column with `overflow:hidden`; the title row and tab bar are `flex-shrink:0`; the tab content sits in a wrapper carrying `flex:1; min-height:0; overflow-y:auto`.
**Why:** The whole panel scrolled, so on a long tab — Specifications with custom specs, or Change Log — the tab bar and the Close button scrolled out of reach, and returning meant scrolling back up through content just read. This is the same structural move as the component list (v222): take the scrolling region out of flow rather than pinning the controls with `position: sticky`, which fails silently when an ancestor has `overflow` or a `transform` — and this panel now *is* inside an overflow-hidden flex parent, so sticky would have been actively wrong here rather than merely fragile. **`min-height: 0` is the load-bearing line.** A flex child defaults to `min-height: auto` and refuses to shrink below its content, so without it the wrapper grows to fit, `overflow-y: auto` never has anything to clip, and the scroll silently lands on the page instead — the layout renders correctly and behaves exactly as it did before, which makes the omission hard to spot in review. Recorded because it will look like a redundant line to anyone tidying this CSS later.
**Files changed:** assets/app.js, index.html, supplier.html, reset.html, verify.html, CLAUDE.md
**Status note:** built and statically checked; not yet exercised.

---
**Date:** 2026-09-15
**Feature:** PROP-041 — Category-specific spec fields
**Decision:** Extend `custom_spec_fields` with `category_id` (NULL = all categories) and `options JSONB` plus a `choice` data type, rather than adding a per-category field mechanism. Migration 0030 seeds Head diameter, Thread / tube diameter, Head slot type and Head type against Fittings & Fasteners.
**Why:** Different part families genuinely need different attributes, and the alternative — every field on every part — produces a Specifications tab that is mostly dashes, which is the same dilution the category chips were built to prevent in the list. The catalogue already existed and already stored values in `custom_specs`, so scoping is two columns rather than a second system; a part-type-specific table would have duplicated the promotion, rendering and editing paths that PROP-040 just established. `choice` matters more than it looks: Head slot type is exactly the field where free text degrades into PZ2, Pz2 and "pozi 2" as separate values, which makes the data useless for filtering later — the same argument that rejected free-text tags for part categories in PROP-038. **Values persist in `custom_specs` independent of the category**, so re-categorising a part hides the rows without discarding what was recorded and moving it back restores them; the category controls display, never storage, which keeps a mis-categorisation from being destructive. A useful consequence of the PROP-039 design falls out for free: an AI-extracted `head_diameter_mm` arrives as unmapped, is accepted into `custom_specs`, and then renders as the labelled Head diameter field without any further work.
**Files changed:** supabase/migrations/0030_category_scoped_fields.sql, supabase/functions/portal-api/index.ts, assets/app.js, index.html, supplier.html, reset.html, verify.html, CLAUDE.md
**Status note:** built and statically checked; migration 0030 unapplied, `portal-api` not redeployed.

---
**Date:** 2026-09-16
**Feature:** PROP-042 — Duplicate a component
**Decision:** `duplicateComponent` copies the component row and its entire `component_metadata` row, and nothing else. No BOM children, no documents, no images. The part number is regenerated, the name gets " - copy", and `lifecycle_status` is forced to `inactive`.
**Why:** The real case is copying EURO Screw 13mm to make the 27.5mm — the value is in the spec record, which is the expensive part to re-enter, and everything else would have to be un-linked afterwards. **Documents and images are deliberately excluded**, and this is the load-bearing choice rather than a scope cut: a test report or supplier datasheet is evidence issued about one specific part, so duplicating those links would put a compliance document on a part it was never issued for — the kind of error that looks like diligence until someone relies on it. **The part number is always regenerated rather than derived** (no "-COPY" suffix) because it is unique per organization and is the string people scan and quote; a copy that resembles its source is a copy that will eventually be ordered by mistake. **Always inactive** because a copy has been reviewed by nobody, whatever the source's status — inheriting "active" would launder approval from one part to another. BOM children were considered and left out: for a plain part it changes nothing, and for an assembly it raises whether children are shared or themselves copied, which is a different feature (PROP-033 already materialises structure). The copy opens immediately after creation, since duplicating exists in order to change something.
**Files changed:** supabase/functions/portal-api/index.ts, assets/app.js, index.html, supplier.html, reset.html, verify.html, CLAUDE.md
**Status note:** built and statically checked; `portal-api` not redeployed.

---
**Date:** 2026-09-16
**Feature:** Performance — CORS preflight caching
**Decision:** `portal-api` sends `Access-Control-Max-Age: 86400`.
**Why:** Loads and saves had degraded to 10–14 seconds. The cause was that every request was preceded by an OPTIONS preflight, and on Supabase Edge Functions a preflight is a full invocation: the module is loaded and its imports resolved before execution reaches the `OPTIONS` short-circuit on the handler's first line. Measured over three hours: **302 OPTIONS at p50 1200 ms, p95 8820 ms, max 19.7 s**, against 669 POSTs at p50 535 ms. Half the traffic was preflights, and they were the slower half — a four-call list load was really eight invocations, four of them paying boot. `Access-Control-Max-Age` lets the browser reuse one preflight rather than repeating it per call. **What this episode is really about is method.** Three fixes preceded it, each addressing something genuinely wrong — per-image signed-URL round trips, a redundant action, full-size thumbnails decoded on first paint — and none of them touched the dominant cost, because none had been measured against the actual traffic. The answer only appeared after grouping the logs by HTTP method, which nothing in the code review would have suggested: the expensive requests were the ones carrying no application logic at all. Cold start was a plausible theory and was refuted by the data (requests after a >60 s gap were the *fastest* bucket), which is worth recording precisely because it sounded right.
**Files changed:** supabase/functions/portal-api/index.ts
**Status note:** deployed and re-measured? Not yet — needs a function deploy, then the same log query to confirm OPTIONS volume collapses.

---
**Date:** 2026-09-16
**Feature:** Correction — the slowdown is platform-side, not application code
**Decision:** The preceding entry claimed CORS preflights were the cause of the 10–15 second loads. That was wrong and is corrected here. Preflight caching is kept because it halves invocation count, but it is not the cause.
**Why:** Isolating the function from the application settles it. A POST carrying no valid token — rejected with 401 before any database or application work — takes **2.0 to 21.2 seconds** to first byte, measured with curl from a different machine and network than the user's. On the same project, at the same moment, the REST API answers an equivalent 401 in **39 ms**. Supporting measurements: the runtime reports `booted (time: 43ms)`, every PostgREST query the function makes completes in 9–66 ms at origin, and `function_logs` contains no errors at all — only boots and shutdowns, roughly one isolate per request. So the function is not doing slow work; it is slow to be given the chance to work. That is Edge Functions scheduling, not our code. **Why the earlier diagnosis was wrong, and it matters for next time:** the preflight finding was real — 302 OPTIONS against 669 POSTs, and preflights genuinely doubled the request count — but I attributed their latency to module boot without checking boot time, which turned out to be 43 ms. Half a correct observation plus an unverified mechanism reads exactly like a root cause. The check that settled it was the cheapest one available and should have come first: time the endpoint directly, from outside the application, and compare it against another service on the same project.
**Files changed:** none — this entry corrects the record
**Status — confirmed by Supabase (2026-09-16).** The cause is on their side; no application change was needed or made.

**Evidence:** Supabase's status page shows **API Gateway: Degraded Performance** for 2026-09-16. Edge Functions are served through that gateway, which matches the measurements exactly: the `/functions/v1/` route degraded from 2–3 s to **8.7–18.8 s** over twenty minutes while `/rest/v1/` on the same host held at 37–44 ms throughout. Nothing in this repository can fix it. The one thing that helps meanwhile is reducing how often the portal crosses that route — which is what the preflight caching does, halving invocations, and why it is kept despite not being the cause.

---
**Date:** 2026-09-16
**Feature:** Edge function split — portal-api / portal-ai / portal-cellar with a shared core
**Decision:** Split the single 5,624-line `portal-api` by *workload weight* rather than by domain. `portal-api` keeps 158 hot-path actions and depends only on `supabase-js`; `portal-ai` takes the 11 Anthropic actions plus the document parsing they need (`jszip`, `pdf-lib`); `portal-cellar` takes the 3 CELLAR actions and the SPARQL client. Cross-cutting concerns live once in `supabase/functions/_shared/`. The browser routes on action name from a table in `assets/api.js`, deriving sibling URLs from the single configured one.
**Why:** The single function loaded every dependency on every request — `createCellarService` was instantiated at *module scope*, so a login paid for the CELLAR client. Splitting by weight rather than by domain keeps the boundary meaningful: the question "does this action need a heavy dependency" has one answer per action, whereas a domain split would have put AI document extraction and plain component CRUD in the same function because both concern components. Routing client-side rather than proxying server-side avoids an extra hop — a proxy would have kept the hot path paying for a request it only forwards. **Moved actions return 421 with `moved_to` rather than disappearing**, because the alternative is a cached client posting to `portal-api` and being told "Unknown action", which reads as a bug in the feature rather than a stale page. The gate order in `_shared/handler.ts` reproduces the original exactly — OPTIONS, POST-only, TOKEN_SECRET, JSON parse, auth — since the tests assert that a protected action is rejected *before* dispatch, and tenancy stays session-derived so a body `organization_id` remains inert. **Honest limitation, recorded because the request was framed around it:** this does not fix the 4–10 s latency observed the same day. That is a Supabase API Gateway degradation, confirmed by Supabase — a 401 touching no database took 2–21 s while REST on the same host answered in 39 ms, and module boot measures 43 ms, so dependency weight was never the bottleneck. The split is justified by what it prevents rather than what it fixes today: `portal-api` can no longer grow a parsing dependency by accident, and `tests/routing-static.test.mjs` fails the build if it does.
**Files changed:** supabase/functions/_shared/{env,http,auth,tenant,domain,timing,handler}.ts, supabase/functions/portal-api/index.ts, supabase/functions/portal-ai/index.ts, supabase/functions/portal-cellar/{index,cellar-service}.ts, assets/api.js, tests/routing.test.mjs, tests/routing-static.test.mjs, CLAUDE.md
**Status note:** built; 63 tests / 27 pass / 0 fail / 36 skipped locally. Not deployed — the new functions do not exist in production yet.

---
**Date:** 2026-09-16
**Feature:** Sortable part list
**Decision:** A Sort bar under the category chips, one control per visible field, sorting the filtered set on a copy.
**Why:** The list is card rows rather than a table, so there is no column header to click and a bar is the honest equivalent. Sorting the *filtered* set means the order shown is the order of what is listed; sorting a **copy** matters because `items` can be the same array held in `allComponents`, and sorting in place would silently reorder the source for the other tabs. Empty values sort last in *both* directions — an unset category is missing rather than ordered before "A", and reversing should not parade blanks to the top. Ties break on part number so equal rows keep a stable order between renders, which is the same instability that made `getBom`'s unordered edge query a real bug in PROP-036.
**Files changed:** assets/app.js, index.html, supplier.html, reset.html, verify.html, CLAUDE.md
**Status note:** built and statically checked; not yet exercised.

---
**Date:** 2026-09-16
**Feature:** `listAssemblies` — external endpoint for Product BOM assemblies
**Decision:** A `listAssemblies` action on `portal-api` returning `{assemblies:[{id,name}], count}`, name-sorted, **including inactive assemblies** by default. Tokens may now also be presented as `Authorization: Bearer`, in addition to the existing body `token`.
**Why:** **Including inactive is the substantive choice, and it was checked rather than assumed.** The Assemblies tab groups purely on `type === "sub_assembly"` with no lifecycle filter (`groupFiltered` in `assets/app.js`), and all three assemblies in production currently carry `lifecycle_status = 'inactive'`. Filtering them out would return an empty list while the tab shows three — an endpoint quietly disagreeing with the screen it is named after, which is worse than either behaviour chosen deliberately. `include_inactive: false` narrows it for callers who want that, so the default follows the UI and the exception is explicit. **Only `id` and `name` are returned**: a narrow contract does not break integrations when columns are added to `bom_components`, and this table has gained five columns in the last week alone. **The Bearer header is additive, not a replacement** — the body token stays the primary path so nothing existing changes, but Postman and most integration tooling reach for a header first, and the endpoint was asked for precisely to be called that way. Tenancy is unchanged and untouchable: `tdb()` scopes every query to the organization on the signed session, so a body `organization_id` remains inert here as everywhere.
**Files changed:** supabase/functions/portal-api/index.ts, supabase/functions/_shared/handler.ts, assets/api.js, tests/assemblies.test.mjs, docs/API.md
**Status note:** built and statically checked; the unauthenticated tests pass against production, the credentialed ones skip without secrets. Needs a `portal-api` deploy.


---
**Date:** 2026-09-16
**Feature:** PROP-043 — Complete the BOM node audit trail

**Decision:** Document revisions become first-class BOM node events, but only a
`drawing` revision raises the node's revision number. Every other category
(datasheet, certificate, declaration) is audited without a bump. Approval and
release state stay out of scope.

**Why:** The Change Log advertised three sources and delivered two — not a missing
feature but a false claim, since the screen asserts "this is everything that
happened." Two causes, both silent. `getComponentChangelog` selected `created_at`
from `component_documents`, which has `uploaded_at`; only `histRes.error` was
checked, so PostgREST's rejection was discarded and the merge continued with zero
document rows. Every source now reports its own failure and the handler returns
`partial: true` with `sources_failed`, which the panel renders as a warning — an
audit trail that under-reports invisibly is more dangerous than one that admits a
gap. Separately, `addDocumentVersion` wrote only to `document_versions`, so a new
drawing revision left every node referencing it untouched.

The drawing-only bump is the substantive choice. Bumping on every category would
inflate revision numbers with events that are not changes to our part — a supplier
reissuing their datasheet is a change to their document. Bumping on none would
lose the link that matters most for compliance: which drawing revision a given
component revision was built against. Drawings define the physical part; that is
the line.

Migration 0031 must be applied *before* the deploy. The history insert is
deliberately non-fatal — an audit write must never block the upload it records —
so an unwidened CHECK would reject `document_revised` inside the try/catch and the
rows would vanish silently, recreating exactly the defect being removed.

Approval workflow was declined deliberately: `document_versions` has no status
column, and designing draft/review/released is its own proposal. Holding a
one-line column fix hostage to that design would have left the trail broken.

**Files changed:** supabase/migrations/0031_audit_document_revisions.sql,
supabase/functions/portal-api/index.ts (getComponentChangelog,
bumpComponentRevision extracted, recordDocumentRevision added, addDocumentVersion),
assets/app.js (document_revised badge, partial-source warning),
docs/SYSTEM_OVERVIEW.html, docs/ROADMAP.md, index.html, supplier.html,
reset.html, verify.html, CLAUDE.md (v233 → v234)

---
**Date:** 2026-09-16
**Feature:** PROP-044 — Revise a drawing from the part

**Decision:** The part's Documents tab becomes the single screen for a drawing's
whole life — attach, see its revision, revise it. The Documents library stays as
the shared store, but is no longer a required stop. When a revision is uploaded
from a part, only *that* part's link advances to the new revision; other parts
linking the same document keep theirs and display a "newer revision available"
marker.

**Why:** The user could not find where to upload drawings. That was not a gap in
their understanding — production held zero `component_documents` rows, so the
flow had never been completed by anyone. Attaching happened on the part and
revising happened in a different top-level tab, with neither screen referencing
the other, and PROP-043's audit trail hung entirely off the unreachable half.

The link-advance rule is the substantive choice. Advancing every linked part
would silently change which drawing a part is built against, for parts whose
owner never asked — the failure mode is invisible and lands in a compliance
record. Advancing none would show the row as stale the instant the user revised
it from that very row, which reads as a bug. Advancing only the originating part
follows the one intent that is unambiguous, and turns the others into a visible
decision rather than a silent substitution.

Consequences are stated before the upload, not after. The drawing-only bump from
PROP-043 is only defensible if the user sees it coming at the moment it applies;
a rule that surprises people after the fact is indistinguishable from a bug. For
the same reason the outcome replaces the modal instead of firing a toast — a
revision bump changes the part's identity and should not vanish on a timer.

**Two PROP-043 defects fixed here:** `addDocumentVersion` passed `body.version`
to the audit, which is empty whenever the version is auto-numbered — the default
path — so every auto-numbered note read `v2 → new revision`. And the prior
revision was read from an unordered query filtered by version label, so an
arbitrary row was named as superseded, and a repeated label would drop the real
predecessor along with the new row. `insertDocumentVersion` now returns the
resolved label and the new row id; the lookup is ordered by `created_at` and
matched by id.

**Files changed:** supabase/functions/portal-api/index.ts (insertDocumentVersion,
addDocumentVersion, recordDocumentRevision, getComponentDocuments),
assets/app.js (panel Documents tab: revision column, shared-with column,
New revision modal, instructive empty state, tab count),
docs/SYSTEM_OVERVIEW.html, docs/ROADMAP.md, index.html, supplier.html,
reset.html, verify.html, CLAUDE.md (v234 → v235)

---
**Date:** 2026-09-16
**Feature:** PROP-045 — Drawings as a first-class domain

**Decision:** Drawings get four tables, a top-level DRAWINGS tab, letter
revisions and an approval state. They do **not** reuse `document_versions`.
Suppliers can read drawings by default, gated through a single choke point.
`drawing` is removed from the component-document categories.

**Why not reuse `document_versions`:** the IDEAS entry proposed exactly that,
and reading the code showed it was wrong. `documents` drives the Documents
Library list, so a shared table would put every drawing back into the library
this carve-out exists to empty. It would also create two version chains over
one file — the drift risk the entry flagged and then walked into. What is
genuinely shared is the upload mechanism: same storage bucket, same signed-URL
action. Sharing the mechanism is not sharing the model. Drawing revisions are
letters, so `v1`/`v2` auto-numbering was never a saving either.

**Why suppliers see drawings, and how to take it back:** manufacturing partners
cannot build from a drawing they cannot open, so `is_supplier_visible` defaults
TRUE. The design constraint was the stated next step — selective access per
supplier — so every drawing read goes through `supplierDrawingScope`. Making it
selective is one function rather than an audit of every query for a forgotten
filter, which is the shape these mistakes actually take. Three levels of
switch-off, in descending cost: one constant kills the feature, one column
withholds one drawing with no deploy, and the future per-supplier table changes
one function. `drawingFileUrl` re-checks the parent drawing, because checking
only the revision row would serve the bytes of a drawing the supplier cannot
see listed. A withheld drawing answers 404, not 403 — a 403 confirms it exists.

**Why the old path is deleted rather than deprecated:** leaving `drawing` in the
document categories would let the weaker record be created by accident, and
muscle memory beats advice. Removing the option removes the failure.

**Why `drawing_dimensions` ships empty:** the AI extraction is imminent, and
this way it adds behaviour instead of schema. More importantly a tolerance
stack-up is an ordered path across dimensions on several drawings for several
parts — it needs a row type to reference at all. That requirement is precisely
what the 2026-09-02 entry did not anticipate when it concluded "drawing
intelligence is NOT a new tab or module", and it is why that conclusion no
longer holds.

**Found while building:** a table missing from `TENANT_TABLES` passes through
`makeTdb` unscoped — every tenant reads every row, and nothing errors. There was
no guard. `tests/tenant-tables.test.mjs` now asserts every migration-created
table carrying `organization_id` is listed; on its first run it flagged nine,
of which six were tables dropped by later migrations and three are account
tables that cross the tenant boundary by design, now allowlisted with reasons.

**Files changed:** supabase/migrations/0032_drawings_domain.sql,
supabase/functions/_shared/tenant.ts, supabase/functions/portal-api/index.ts
(8 actions + supplierDrawingScope, nextRevisionLetter, writeBomHistory,
recordDrawingEvent), assets/app.js (renderDrawings, openDrawingDetail,
addDrawingRevisionModal, newDrawingModal, part-panel Drawings tab, changelog
badges, drawing removed from CATS), index.html, supplier.html,
tests/tenant-tables.test.mjs, tests/drawings.test.mjs,
docs/SYSTEM_OVERVIEW.html, docs/ROADMAP.md, reset.html, verify.html,
CLAUDE.md (v235 → v236)

---
**Date:** 2026-09-17
**Feature:** PROP-046 — Node-first drawings, system-owned identity

**Decision:** The drawing creation flow starts from the BOM node (or an explicit
"free drawing"), takes the file in the same modal, and has the system assign both
the drawing number and the revision letter. The supplier's number, revision and
file name are recorded alongside, and nothing keys off them.

**Why:** PROP-045's modal asked the user to type a drawing number before it would
accept a file. Two consequences, both structural rather than cosmetic. Our
record's identity became whatever the supplier called the drawing, so changing
supplier meant carrying a dead supplier's numbering forever or renumbering and
breaking the trail. And the BOM node — the thing the entire compliance trail
hangs from — was reached last, after the drawing already existed.

Inverting it makes the first question the one that matters, and makes the
identity fields disappear from the form entirely. This is not a new pattern:
`bom_components` has always generated `part_number` and recorded `oem_number`
as the supplier's. Drawings were the outlier. Applying the same split one level
down means the team already understands it.

**Why adoption refuses an owned drawing:** re-homing a controlled drawing from
one part to another rewrites what a released revision was built against. That is
a real operation with real consequences and it deserves its own deliberate path;
letting it happen quietly inside "adopt" would make a destructive change look
like a tidy-up.

**Why AI cannot be load-bearing here:** `extractDrawingMeta`'s key enum has no
entry for our drawing number or our revision, so it is structurally incapable of
setting them — a misread is a typo, never a broken trail. The flow also
completes with zero extracted fields, which is the property that matters most:
drawings arrive as scans often enough that an AI-dependent modal would block
work outright. Extraction makes saving faster; it is never the reason saving is
possible.

**Why haiku:** reading a title block is exactly the metadata task CLAUDE.md says
opus must not be used for. Introducing `META_MODEL` also surfaced that *every*
AI call in the codebase has been running on opus, including several the same
rule covers. Those are recorded in ROADMAP rather than retrofitted here, because
changing five call sites while building a sixth is how two changes become one
unreviewable diff.

**On the existing row:** one drawing was created while testing PROP-045, with a
hand-typed number. The migration preserves that number as
`supplier_drawing_number` and makes it a free drawing rather than deleting it.
Discarding a user's row to tidy a migration is not a trade this system should
make, even for obvious test data.

**Files changed:** supabase/migrations/0033_drawing_ownership.sql,
supabase/functions/_shared/env.ts (META_MODEL),
supabase/functions/portal-ai/index.ts (extractDrawingMeta),
supabase/functions/portal-api/index.ts (createDrawingWithRevision, adoptDrawing,
generateDrawingNumber, listDrawings, moved-action guard),
assets/api.js (HEAVY_ROUTES), assets/app.js (three-step newDrawingModal,
adoptDrawingModal, register free filter + owner/supplier columns, detail
identity block, part-panel entry point, drawing_adopted badge),
tests/drawings.test.mjs, docs/SYSTEM_OVERVIEW.html, docs/ROADMAP.md,
index.html, supplier.html, reset.html, verify.html, CLAUDE.md (v236 → v237)

---
**Date:** 2026-09-17
**Feature:** PROP-047 — Drawing viewing, one surface, file first

**Decision:** A drawing opened from a part replaces that part's panel rather
than opening over it, with a breadcrumb back. The file renders inside the
portal, taking the column that grows, and selecting a revision swaps it in
place. `viewer.js` gained `render(target, doc)` so one renderer serves both the
Library modal and the embedded surface.

**Why replace instead of stack:** three surfaces existed for one object — the
part panel, a drawing dialog over it, and the file in a browser tab outside the
portal. Each was full-screen, so closing one dropped the user into another they
had forgotten was open. Stacking is only coherent when the thing on top is
subordinate to the thing beneath; a drawing is not subordinate to a part, it is
a different subject, so it takes the surface and offers a way back.

**Why the file gets the space:** a drawing is mostly its drawing. The previous
layout gave a full screen to fields and put the file one more click away, in
another tab — which is backwards for a record whose entire content is the
image. The metadata became a 300px rail, collapsing below the drawing under
900px, because a fixed rail beside a shrinking viewer leaves neither usable.

**Why `render()` returns its disposer rather than storing it:** `viewer.js`
keeps a module-level `cleanup` slot on the assumption of one viewer at a time.
An embedded render writing to that slot would mean closing the Library modal
revokes the embedded drawing's blob URL, and the drawing goes blank with no
error. Returning the disposer lets both exist, and lets the surface dispose the
previous revision on every swap instead of leaking a blob per revision viewed.

**Image support was not an extra:** png/jpg/tiff fell through to "no inline
preview". Supplier drawings arrive as scans and photographs at least as often
as PDFs, so the format most likely to need a preview was the one that had none.

**Deliberately excluded:** row thumbnails. They need generation and caching — an
A0 assembly PDF is tens of megabytes, and a naive per-row render would fetch
every drawing on every list paint. Doing them properly means a migration and a
cache; doing them badly would make the list slower than the problem they solve.

**Files changed:** assets/viewer.js (render extracted, images, both exported),
assets/app.js (openDrawingSurface replaces openDrawingDetail; part panel mounts
it in place with a breadcrumb; register opens it standalone; row action renamed
to View), assets/styles.css (.drawing-surface and rail, .viewer-image),
tests/drawing-viewing.test.mjs, docs/SYSTEM_OVERVIEW.html, docs/ROADMAP.md,
index.html, supplier.html, reset.html, verify.html, CLAUDE.md (v246 → v247)

---
**Date:** 2026-09-21
**Feature:** PROP-049 — Parts workbook with pictures
**Decision:** Add ExcelJS as a second, lazy-loaded Excel writer for the parts catalogue export, and keep SheetJS for the flat/structure exports.

**Why:** The request was pictures in the Excel export. SheetJS cannot write images — not at 0.18.5, not at any version of the community build — so this was never a matter of passing another option to the existing writer. The choices were ExcelJS (948 KB), hand-assembling the xlsx zip with drawing XML, or `=IMAGE()` formulas.

`=IMAGE()` was ruled out first: it is Excel 365 only and needs a publicly reachable URL, while component images live in a private bucket behind signed URLs that expire in an hour. A workbook of dead links after lunch is worse than no pictures. Hand-assembling the zip would avoid the dependency but puts the OOXML drawing relationships in our maintenance path for one feature.

ExcelJS is 948 KB, which is not free — but it is fetched only when the button is pressed, from the same CDN pattern as the four libraries already lazy-loaded here, so it costs nothing on page load and nothing for anyone who never exports. Both writers coexist deliberately: the catalogue export is *a list of parts*, where each part is a thing with a photo; the Status Overview export is *a structure*, one row per occurrence, where a component used four times would carry its photo four times.

Two things were settled by running the code rather than reading the API. Sheet naming is the fragile part — Excel rejects the entire workbook for one illegal, blank, over-31-character or duplicated name, and a 64-part export is 64 chances to produce one — so `uniqueSheetName` was exercised against every forbidden character, blanks, nulls, 60-character names, repeated duplicates and the reserved name "History", and those cases are now tests. And reading a generated workbook back showed `wb.addImage()` appending a fresh media entry per call: embedding per sheet put identical bytes in the file twice. Registering each picture once and referencing the id from both sheets halved it.

`BOM_DETAIL_COLUMNS` exists as a separate seam from `BOM_EXPORT_COLUMNS` so per-part detail can grow without widening the Summary sheet — but it is deliberately limited to fields `listComponents` already returns, because a label with nothing behind it reads as "this part has no supplier" rather than "the export never carried that field". Specs, drawings and documents need a batched `getComponentDetail` action first; that is recorded in ROADMAP.

**Files changed:** assets/app.js, tests/export.test.mjs, docs/ROADMAP.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md, index.html, reset.html, verify.html, supplier.html, CLAUDE.md

---
**Date:** 2026-09-24
**Feature:** PROP-050 — Add-child picker: pictures and a resizable dialog
**Decision:** Promote `thumbMap` to module scope and give the dialog CSS `resize: both` with a flex layout, rather than passing thumbnails in as an argument or building a custom drag handle.

**Why:** Both halves of this had an obvious heavy answer and a cheaper correct one.

For the pictures, `thumbMap` was declared inside `bomTreeView`, and `openAddChildModal` is a sibling function rather than a nested one — so it could not see it. This codebase has already hit and solved exactly this, twice: `parentCountMap` and `partCategories` are module-scoped with a comment saying why. Threading thumbnails through the call site would have made a third pattern for the same problem. A test now pins the single declaration, because a re-introduced local would shadow the shared map and the picker would silently show no pictures at all — working code, empty result.

For the resizing, the native CSS handle is free and behaves the way people expect, so the work was not the dragging but making the extra height go somewhere useful: the dialog is a flex column, the picker is `flex: 1` instead of `max-height: 200px`, and the header and buttons are pinned. Dragging the dialog taller now lengthens the list rather than adding whitespace. One trap: `syncTabs` toggled the section with `style.display = ""`, which clears the property and drops it back to `block` — switching to *Create new* and back would have quietly broken the stretch. It sets `"flex"` explicitly, and that is a test.

Size is remembered in `localStorage` — a per-viewer convenience, which is what that store is for — with every read and write guarded, because it throws outright in a private window or with site data blocked, and an unguarded read would stop the dialog opening at all. The `ResizeObserver` disconnects when the dialog leaves the document.

`thumbBox()` also handles the case nobody would have reported until it looked broken: these are signed URLs that expire after an hour, so a page left open overnight would have shown a column of broken-image glyphs. The box is drawn first and the image placed inside it, so the fallback is the same cell either way.

**Files changed:** assets/app.js, tests/dialog-chrome.test.mjs, docs/ROADMAP.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md, index.html, supplier.html, reset.html, verify.html, CLAUDE.md

---
**Date:** 2026-09-24
**Feature:** PROP-051 — Add several children at once
**Decision:** Multi-select with a per-part tray carrying its own quantity and reference designator; validate the whole batch before writing anything; write the edges sequentially.

**Why:** Three choices in this, and each had a tempting cheaper version.

*Per-part quantity.* The obvious implementation keeps the existing single Quantity box and applies it to everything selected. That is wrong for the actual work: two legs and eight screws under the same panel is the normal case, and a shared quantity would have made multi-select produce incorrect BOMs rather than merely limited ones. Quantity and reference designator describe the **edge**, not the part, so they moved into the tray rows. The shared pair still exists, but now belongs to the *Create new* tab alone — two quantity boxes disagreeing about one edge is worse than one in an awkward place.

*Validate everything first.* A loop that validates each row as it writes would create three edges and then reject the fourth for a blank quantity, leaving the tree half-changed with the dialog still open over it and no clear way to tell what happened. The batch is now checked in full before the first request.

*Sequential writes.* This is correctness, not taste, and it was worth reading the server to establish: `addBomEdge` derives `sort_order` by selecting the current maximum among siblings and adding ten. `Promise.all` would have every call read the same maximum and land several children on the same position. Sequential writing also means children appear in the order they were picked.

Partial failure is reported rather than swallowed: the dialog says how many of how many were added, names the one that failed, and removes the successful ones from the tray — otherwise the natural retry (press the button again) duplicates every edge that already succeeded.

`submitBtn` moved above its old position beside the footer, because `paintTray()` sets its label during setup and a `const` used before its declaration throws. That ordering is a test; this file has hit the temporal dead zone three times.

Still open, recorded in ROADMAP: the picker offers parts that are already children of this parent. The server rejects the duplicate edge and the per-row error now surfaces it, but marking them unpickable needs the parent's current edges, which the modal is not given.

**Files changed:** assets/app.js, tests/dialog-chrome.test.mjs, docs/ROADMAP.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md, index.html, supplier.html, reset.html, verify.html, CLAUDE.md

---
**Date:** 2026-09-24
**Feature:** PROP-052 — One definition of how a BOM list is grouped and ordered
**Decision:** Extract the tab definitions, sort columns, grouping, comparator and chip to module scope and have both the BOM list and the add-child picker consume them, rather than giving the picker its own copy.

**Why:** The request was to sort and filter the picker the way the main list does. The fast answer is to write a second set of tabs, chips and a comparator inside the modal. This repository has a long record of what that produces — two screens that agree until one is changed — and the duplication would have been of the exact logic most likely to change next (categories are user-managed and already grow).

So the pure pieces moved out: `BOM_TAB_DEFS`, `BOM_SORT_COLS`, `bomTabOf` / `bomGroupByType`, `bomSortComparator` as a factory, and `bomChip`. `bomTreeView` now consumes all five, which means the refactor's blast radius is the main BOM list and not only the new feature — stated plainly in ROADMAP so it gets checked first. The comparator and the grouper are now lifted and *executed* by tests (numeric ordering, empty-last in both directions, stable tiebreak, a row with no `type` landing in Parts rather than vanishing) instead of pattern-matched.

Two consequences that needed deciding rather than defaulting:

*The picker was one flat list and is now tabbed,* which means its default Parts tab hides assemblies that used to be visible. Matching the main list is what was asked, and the tab counts are right there — but a search for an assembly from the Parts tab would otherwise return "no match" while five rows sat one tab away. The empty state therefore names the filter that is hiding things and offers the way out as a clickable count, for the category chips as well as the tabs.

*Selections survive a tab change,* so one batch can mix parts and sub-assemblies. The tray is what makes that safe: the picks stay visible even when the current filter would hide them.

The category manager is deliberately **not** offered in the picker's chip row, though the main list has it there — opening it would stack a second modal over this one, which is the problem PROP-047 was raised to remove.

One defect was introduced and caught during this change: a file-wide replace of `buildList(searchInput.value)` also hit the *move-child* modal, which has its own `buildList(filter)`, silently disabling its search. Restored, and a test now pins that modal's wiring because the two functions share a name and differ in signature.

**Files changed:** assets/app.js, tests/dialog-chrome.test.mjs, docs/ROADMAP.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md, index.html, supplier.html, reset.html, verify.html, CLAUDE.md

---
**Date:** 2026-09-24
**Feature:** PROP-053 — Planner keys show whether they are mapped
**Decision:** Give the saved-key list and the mappings table one shared state, and render the mapped state, the target and the counts on the key rows themselves.

**Why:** The two sections were loaded by two independent requests that never met, so the key list had no idea any of its keys were mapped. Module S was mapped and looked identical to every unmapped key above it. That is this codebase's most persistent failure mode in a new form — the data was correct, written, and displayed on a screen you had to go and find.

Three things follow from joining them, and only the first was the request:

*The badge names the target, not just the state.* "Mapped" on its own would still send someone to the table below to find out what it resolves to, which is the scroll the change exists to remove.

*"Mapped" means an **active** mapping,* deliberately independent of the *Show inactive* toggle beneath. A deactivated mapping is not a mapping, and letting the toggle change what the badge says would make the key list disagree with the resolver.

*A mapped key now offers "Edit mapping".* This turned out to fix a real dead end rather than just relabel a button: `planner_mappings_one_active_source` is a partial unique index, so *Map this item* on an already-mapped key opened a blank form, took a target and a release note, and then returned a 409 after it was all filled in.

Counts are computed from the whole catalogue rather than the filtered view, or the All/Mapped/Unmapped chips would report on themselves. `catalogLoaded` guards the empty state: `reload()` now repaints the key list, and it can resolve before the catalogue request does — without the flag, "No planner keys have been imported yet" would flash on a screen that has forty-seven of them.

**Files changed:** assets/app.js, tests/planner-mappings.test.mjs, docs/ROADMAP.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md, index.html, supplier.html, reset.html, verify.html, CLAUDE.md

---
**Date:** 2026-09-24
**Feature:** PROP-054 — The top menus stay put while you scroll
**Decision:** Pin each row of top chrome below the one above it, with offsets measured into CSS custom properties rather than hard-coded, and re-measured only at the four moments that change them.

**Why:** The header and main tab bar were already sticky; the sub-tab rows were not, so scrolling slid them under the nav where they rendered as a half-clipped row of buttons — worse than either pinning them or letting them scroll away cleanly.

Three choices inside that.

*Measured, not hard-coded.* `.browser-nav` already carried `calc(var(--header-h) + 3.6rem)` — a magic number standing in for the tab bar's height. Every one of these rows wraps to a second line on a narrow window, and a fixed offset overlaps or leaves a gap exactly when the screen is smallest. `--tabs-h` and `--subtabs-h` join `--header-h`, and `.browser-nav` now uses them instead of its constant.

*The sticky element is a wrapper, not the pill group.* `.subtabs` is `inline-flex`, so sticking it directly would pin the pills but let content scroll visibly past either side of them. The alternative — a full-bleed `::before` — paints above the element's own background and border inside its stacking context, which would have covered the pill group. A plain block wrapper is simpler and correct.

*No DOM-wide MutationObserver.* An observer on the document was the obvious way to catch sub-tab bars appearing and panels toggling `[hidden]`, and it was the first implementation. But `offsetHeight` forces layout, and this app replaces hundreds of rows at a time; even gated to one measurement per animation frame, that is a forced reflow per frame during a BOM render, paid for nothing. Exactly four things change the pinned chrome — unlocking the gate, a tab switch, a sub-tab switch, a resize — and each now calls `scheduleChromeMeasure()` directly. The test asserts the observer has not come back.

Below 780px of viewport height the innermost row reverts to scrolling: a header and three pinned rows leave too little of a short window for the content they exist to navigate.

The per-page inline copies of the header measurement were removed from `index.html` and `supplier.html`. They measured only the header, so keeping them would have left two half-correct duplicates of something that now measures three things.

**Files changed:** assets/app.js, assets/styles.css, index.html, supplier.html, reset.html, verify.html, tests/sticky-chrome.test.mjs, docs/ROADMAP.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md, CLAUDE.md

---
**Date:** 2026-09-24
**Feature:** PROP-055 — Changing a quantity no longer opens the part panel
**Decision:** Guard the row's double-click handler once, at the row, against events originating in its own controls — rather than adding a `dblclick` stopper to each control.

**Why:** A BOM row opens the component detail panel on `ondblclick`. Every control inside it already called `stopPropagation` on `click` — the quantity input, the reorder arrows, the row buttons. But `dblclick` is a separate event with its own propagation, and pressing a number input's spinner twice to get from 10 to 12 *is* a double-click. It bubbled to the row and opened the detail panel over the field being edited.

Fixing it control by control would have meant a second handler on each, and the next control added to a row would arrive without one — the bug is structural, not local to the quantity cell. `hitRowControl(ev)` checks `ev.target.closest("input, button, select, textarea, a, [data-row-control]")` at the one place that opens the panel, and the same helper now guards the Parts list row, which had the identical defect on its expand arrow and its thumbnail.

`data-row-control` exists for the two interactive parts that are not form elements: the quantity cell (spans with a click-to-edit handler) and the list thumbnail (an `img` that opens a lightbox). Marking them is explicit about what is a control; widening the selector to `img` or `span` would have caught decorative elements and quietly disabled opening the panel from most of the row.

The existing `click` and `keydown` stoppers on the quantity input stay and are now pinned by tests — removing them would put the single-click paths back on the row.

**Files changed:** assets/app.js, tests/row-controls.test.mjs, index.html, supplier.html, reset.html, verify.html, docs/ROADMAP.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md, CLAUDE.md

---
**Date:** 2026-09-26
**Feature:** PROP-056 — Where a part is fitted (hub or site)
**Decision:** A `fitting_stage` column on `bom_edges`, with NULL as a meaningful third state, rather than a column on `bom_components` or a reuse of `component_routing_steps`.

**Why:** Three candidates, and the first two were wrong for reasons worth writing down.

*Not `component_routing_steps`.* That table exists and models operations during postponement manufacturing — ordered steps with instruction text, a reference document and a variant condition, scoped to a `family_id`. It answers "what work is performed on this panel for this configuration". The question here is different and much smaller: for one parent→child link, where does the joining happen. Routing steps also require a product family, and there are none — the machinery is unused, and bending it to this would have made both concepts harder to read.

*Not a component column.* The same screw is hub-fitted under one panel and site-fitted under another. A column on `bom_components` cannot express that at all; it would force a single global answer for a part used in six places.

*So: the edge.* That is where `quantity`, `reference_designator`, `sort_order` and `variant_condition` already live, all of them facts about the occurrence rather than the thing. It also means the answer survives a part being reused somewhere with a different arrangement.

`NULL` is a third state and deliberately not defaulted. Every edge that exists today is unset, and a default would invent a decision nobody made. More importantly the counts strip names it out loud — `n not set` — because an unanswered question that renders like an answer is how a part gets left in the van. That is the same discipline as distinguishing "ran, found nothing" from "never ran".

The tally counts **edges, not rendered rows**. `buildRows()` stops at collapsed nodes, so counting rows would make the totals change when someone collapses a sub-assembly that still ships — the strip would be describing the screen rather than the delivery.

A `CHECK` rather than a Postgres enum type, because widening it is one statement and this schema has already widened `bom_component_history.change_type` twice. `factory` (already joined on arrival) and `either` (installer's choice) are the likely additions; the user chose to start with the two stages they actually named.

The change is audited as `change_type: "updated"` with a descriptive note, matching `setEdgeQuantity`. A new change type would have needed both the CHECK widened *and* `HISTORY_EVENTS` in `getComponentChangelog` extended — and this repo has twice written audit rows that the query displaying them filtered out.

**Deployment has a hard order.** `getBom` selects the new column, so deploying `portal-api` before the migration makes every BOM tree fail to load rather than degrade.

**Files changed:** supabase/migrations/0036_edge_fitting_stage.sql, supabase/functions/portal-api/index.ts, assets/app.js, tests/fitting-stage.test.mjs, index.html, supplier.html, reset.html, verify.html, docs/ROADMAP.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md, CLAUDE.md

---
**Date:** 2026-09-26
**Feature:** PROP-057 — Hide the menus while working in the BOM
**Decision:** An explicit toggle that hides the header and both sub-tab rows, keeping the main section tabs, cleared by navigation and remembered as a preference.

**Why:** The obvious implementation was scroll-direction auto-hide — header out on scroll down, back on scroll up. It cannot work here, and the reason is worth recording: `treeArea` sets its own `maxHeight` to `innerHeight - its top - 24` and scrolls internally, so the window never scrolls and there is no gesture to listen for. That also restates the problem precisely — every pinned row above the tree is height the tree does not get, which is why PROP-054's stack, correct in itself, made this screen worse.

*The main tab bar stays.* The only toggle lives in the BOM toolbar, so hiding the section tabs as well would leave no way off the screen except reloading. Keeping them costs ~50px of the ~290px available and removes the trap entirely.

*Navigation clears the mode.* Otherwise a user could hide the chrome, switch to Drawings, and find the header gone with no control anywhere to restore it. `wireTabs` and `subTabs` both clear it — and `subTabs` clears it *before* building the new view, so a view that wants focus mode can re-apply it as it mounts. The BOM tree does exactly that.

*The preference persists, the state does not.* Clearing on navigation and persisting the choice are not in conflict: the class is page state, the localStorage flag is what the user asked for. Both reads and writes are guarded, because localStorage throws outright in a private window.

*`display: none`, not a transform.* A translated sticky element still occupies its sticky slot, so the rows below would keep their offsets and leave a gap. Removing them from layout also means `measureChrome()` reads them as zero with no special case — the single change needed was making a hidden header measure `0` instead of falling through to the 64px first-paint fallback.

**Files changed:** assets/app.js, assets/styles.css, tests/sticky-chrome.test.mjs, index.html, supplier.html, reset.html, verify.html, docs/ROADMAP.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md, CLAUDE.md

---
**Date:** 2026-09-26
**Feature:** PROP-058 — Phantom assemblies
**Decision:** A new value in the existing `type` CHECK, not a boolean flag; grouped with assemblies everywhere; excluded from `listAssemblies` unless asked for.

**Why:** The user proposed it as a type and that is right for this codebase specifically. Five screens already branch on `type` — the tab grouping, the Status Overview picker, the category requirement, the type badges, the three type pickers. A parallel `is_phantom BOOLEAN` would have to be remembered at each of them, and the one that forgot would be the one nobody noticed. One CHECK widening reaches all of them.

Adding the type exposed a latent defect rather than creating one. The Status Overview picker bucketed its "Parts" group by *exclusion* — `type !== 'sub_assembly' && type !== 'product_family'` — so any type added later falls silently into Parts. It now groups through `bomTabOf`, the same function the list tabs use. The server's two `validTypes` array literals were also independent copies; they are now one `COMPONENT_TYPES`.

*Grouped with assemblies, badged in the tree.* On a root row the type badge already names the type, so a phantom is identifiable there. Inside a tree it would be indistinguishable from a sub-assembly, which is exactly where the difference matters, so it carries a dashed `PHANTOM` badge — the same treatment `DYNAMIC BOM` already has.

*`listAssemblies` excludes them by default.* The endpoint is documented as mirroring the Assemblies tab, and this is the one place it deliberately does not. An integration asking for "the assemblies" and acting on the answer must not be handed a node that cannot be built. `include_phantom: true` opts in and adds a `type` field; without it the response is byte-identical to what every existing caller receives.

**The gap that is not implemented, deliberately.** In every other PLM a phantom is *blow-through*: exploding a BOM skips the phantom level and attaches its children to the phantom's parent, so nothing ever tries to pick or build it. Nothing here flattens phantoms — `getBom`, the tree, the exports and the roll-up quantities all treat one as an ordinary level. That is correct while a phantom is only a grouping label for storefront logic, and becomes wrong the moment anything explodes a BOM to pick from. Recorded in the migration, in ROADMAP and in a test that fails if half-built blow-through logic appears.

**Files changed:** supabase/migrations/0037_phantom_assembly_type.sql, supabase/functions/portal-api/index.ts, assets/app.js, tests/phantom-assembly.test.mjs, tests/dialog-chrome.test.mjs, tests/fitting-stage.test.mjs, docs/API.md, docs/ROADMAP.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md, index.html, supplier.html, reset.html, verify.html, CLAUDE.md

---
**Date:** 2026-09-26
**Feature:** PROP-059 — Copy an assembly with its structure
**Decision:** Clone the root and every descendant that holds children; reuse the leaves. Preview through the same action under `dry_run`. One clone path shared with the single-node ⧉.

**Why:** `duplicateComponent` copied a row and no edges, so copying an assembly produced an empty shell — the opposite of useful for the job people actually do, which is "the same thing with two parts swapped".

Three ways to define "the sub-structure follows", and the split matters:

*Share everything* — one new component whose children point at the originals. Instant and adds nothing to the registry, but the copy's sub-assemblies **are** the originals, so editing inside one changes both. That is precisely the blast radius the add-child dialog already warns about, and it breaks the stated workflow of deleting a child from the copy.

*Clone everything* — a second Confirmat Screw, a second shelf pin, in a registry people scan by part number. Clutter with no benefit: nobody edits a screw.

*Clone what holds structure, reuse the leaves* — chosen. The copy is independently editable wherever editing is plausible, and the catalogue stays clean.

The rule is **structural, not type-based**, and that distinction is load-bearing here: `S Plinth - White` is typed `part` and holds two children. Deciding on type would have shared it, and the first edit to the copy would have silently changed the original.

The preview dialog runs the same action with `dry_run: true` rather than computing its own plan in the browser. Two implementations of "what will this do" is the shape of defect this repo keeps finding; here it would be a preview that disagrees with the result while writing real registry rows.

`cloneComponentRow()` was extracted so the deep copy and the single-node ⧉ produce identical components — part number, spec record, revision A, audit row. Two clone paths would drift, and the one that drifted would be the rarely-used one.

Two refusals rather than a silently wrong copy: more than 300 nodes, and deeper than 12 levels. The depth one matters most — a node discovered at the limit has no children fetched, so it would look like a leaf and be *reused* despite holding structure.

Known gap, recorded rather than hidden: this is not transactional. Components are written, then the edges in one insert; if that insert fails the components exist and the error says how many, but nothing cleans them up. Supabase's REST client has no multi-statement transaction — doing it properly means a Postgres function.

**Files changed:** supabase/functions/portal-api/index.ts, assets/app.js, tests/copy-assembly.test.mjs, index.html, supplier.html, reset.html, verify.html, docs/ROADMAP.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md, CLAUDE.md

---
**Date:** 2026-09-26
**Feature:** PROP-060 — Replace parts while copying an assembly
**Decision:** Substitute during the copy rather than replace after it, applied server-side as the edges are written, previewed through the same `dry_run` path.

**Why:** The request allowed either — replace in the copy dialog, or replace in the tree afterwards. During is strictly better for the job described, and the reason is not convenience:

**A replaced branch is never cloned.** Copying the S assembly and then swapping the S plinth for the M plinth leaves an `S Plinth - White - copy` behind, along with clones of everything under it. On an S→M→L workflow that is three or four discarded components per copy, in a registry people scan by part number. Declaring the swap up front means those rows are never written. The screenshot that prompted this showed exactly that litter: `S Plinth - White - copy`, `Seat to Door Switch - White - copy`, `S Prepared LED Shelf - White - copy`, all about to be replaced.

It also means the replaced branch's *children* never follow. Replacing afterwards would have cloned two levels of S structure and then orphaned them under a component nobody points at any more.

*Substitution is keyed by component, not by edge.* One choice swaps every occurrence, which is what "this is the M version" means. Per-edge substitution would be more precise and much more tedious, and nothing in the stated workflow needs it.

*The preview re-plans through the same action.* Every swap re-runs `copyAssembly` with `dry_run: true` and the current substitutions. The alternative — recomputing the plan in the browser — is two implementations of "what will this do", disagreeing while real registry rows get written. A typed name survives the re-plan; the suggested one does not overwrite it.

`pickComponentModal` was written as a general single-select picker rather than folded into the dialog: it reuses `BOM_TAB_DEFS`, `BOM_SORT_COLS`, `bomGroupByType`, `bomSortComparator` and `bomChip` (PROP-052), so it offers the same tabs, chips and ordering as every other list, and the replace-in-tree feature that is still missing already has its UI.

**Files changed:** supabase/functions/portal-api/index.ts, assets/app.js, tests/copy-assembly.test.mjs, index.html, supplier.html, reset.html, verify.html, docs/ROADMAP.md, docs/SYSTEM_OVERVIEW.html, docs/DECISIONS.md, CLAUDE.md

---
**Date:** 2026-09-26
**Feature:** PROP-061 — The copy dialog tells the truth about a part
**Decision:** Title from what the node is, collapse the preview when there is nothing to preview, never offer Replace on the root, and stop empty status panels from rendering.

**Why:** Copying a plain part exposed four things at once, all of them the same mistake — a dialog designed for the interesting case behaving as if every case were interesting.

*The title.* "Copy assembly" over a signal cable. Decided by `has_children || ASSEMBLY_TYPES.includes(type)` rather than type alone, because both edge cases are real here: a node typed `part` that holds children genuinely is copied as an assembly (that is PROP-059's whole rule), and an empty sub-assembly is still an assembly.

*Replace on the root.* The server already refuses to substitute the component being copied, so the button could only ever produce an error — a control whose sole outcome is a rejection.

*The preview for a leaf.* One row under "copied", an empty "reused", "0 links", and a Replace button pointing at itself. Every element was accurate and the whole was noise. A single sentence replaces it.

*The dashed box.* `.empty`, `.loading` and `.error` share a rule carrying `1.25rem` padding and a dashed border, so an `.error` element rendered empty — the normal state of an inline validation slot — draws a large blank box. Fixed both locally (the slot is no longer that class) and globally with `:empty { display: none }`, since an empty status panel is never wanted anywhere.

The last one is worth noting as a class: this dialog was built by reusing a class whose *visible* behaviour was only ever seen with text in it.

**Files changed:** assets/app.js, assets/styles.css, tests/copy-assembly.test.mjs, index.html, supplier.html, reset.html, verify.html, docs/ROADMAP.md, docs/DECISIONS.md, CLAUDE.md

---
**Date:** 2026-09-27
**Feature:** PROP-062 — Expand all / Collapse all on the BOM list
**Decision:** A pair of buttons scoped to the rendered page, hidden when nothing can expand; and `allowExpand` split from `allowAddChild`.

**Why:** The per-assembly Expand all already existed one level down. Opening fifteen assemblies one arrow at a time was the same work it removes, left undone at the level above.

*Scoped to what is on screen.* The list pages at 50 rows. "Expand all" over 86 parts behind a Load more would be a slow surprise; over what you can see it is predictable. Fetches run in one `Promise.all` rather than in sequence — fifteen assemblies is otherwise fifteen round trips of waiting — and a failure on one row marks that row, not the batch.

*Hidden when nothing can expand, disabled when it would do nothing.* A control with no effect is the defect this project keeps producing; the Parts tab used to be exactly that case.

The change also settled something older. The Parts tab was flat because `allowExpand` was `activeTab !== "components"` — written when a part could not hold structure. One now can: `S Plinth - White` is typed `part` and holds two children, which PROP-059 depends on. Keeping the tab flat meant that structure had no door on the tab where the part actually lives. Expansion is already gated per row on `comp.has_children`, so allowing it changes nothing for the other 80-odd parts.

But `allowExpand` was doing two jobs: it also gated the `+child` button. Reusing it would have put a structure-editing control on all 86 catalogue rows as a side effect of making them expandable. They are now two flags, and the Parts tab keeps exactly the buttons it had. Whether that tab *should* offer `+child` is a separate question, recorded rather than answered.

**Files changed:** assets/app.js, tests/expand-all.test.mjs, index.html, supplier.html, reset.html, verify.html, docs/ROADMAP.md, docs/DECISIONS.md, CLAUDE.md

---
**Date:** 2026-09-27
**Feature:** Documentation audit — PROP-047 to PROP-064
**Decision:** Establish what is live by querying production rather than by reading the roadmap, and rewrite the roadmap from the answer.

**Why:** The **Built — Awaiting Deploy** section had become a graveyard. It still instructed a `supabase db push` for migrations 0036 and 0037, a `portal-api` deploy, and a `git push` — all of which had already happened. It also listed the edge-function split, `listAssemblies`, PROP-041, PROP-042 and the drawings domain as pending, years of a feature's life after they went live. A list of outstanding work that contains finished work is worse than no list: everything on it stops being read.

So the audit was done against production, not against memory:

- `bom_edges.fitting_stage` exists, **48 edges carry a stage**, **30 audit rows** record the changes — PROP-056 is not merely deployed, it is in daily use, and the Change Log path works.
- The type CHECK includes `phantom_assembly` and **3 components use it** — PROP-058.
- **51 `Copied from…` history rows** — PROP-059/060, and PROP-042 with them, since the deep copy and the single-node ⧉ share one clone path.
- **6 active planner mappings** — PROP-053/064.
- **2 drawings, 1 revision, 2 part links, 3 `drawing_*` audit rows** — PROP-045/046.
- `custom_spec_fields.category_id` with 4 fields across 6 categories — PROP-041.
- All three edge functions answer `health` — the function split.
- `origin/main` is at v277 with nothing unpushed.

Eleven entries moved to **Shipped** with the evidence that proved each one, and the section was renamed **Built — Awaiting Verification**, because nothing there is waiting on a command any more — only on someone looking at it. Ten entries stayed, all of them frontend behaviour that leaves no trace in the database: the exports, the drawing surface, the picker changes, the spinner fix, the banding. Their lines no longer carry deploy instructions that would be no-ops.

Also brought up to date: Section 2 gained `planner_mappings` and `planner_catalog_entries` (never inventoried, though the user's own migrations 0034/0035 created them) plus the two schema changes of this cycle under *Enums & constraints*; Section 9 gained `setEdgeFittingStage`, `copyAssembly` and the five planner actions; Section 14 gained cards for PROP-048 through PROP-064, each marked with whether production confirms it or verification is still pending.

**No cache bump.** Nothing under `assets/` changed, and forcing every client to re-download the bundle to publish a documentation edit would be a cost with no purpose. The `?v=277` recorded in Section 0 stays accurate because of it.

**Files changed:** docs/SYSTEM_OVERVIEW.html, docs/ROADMAP.md, docs/DECISIONS.md

---

**Date:** 2026-09-30
**Feature:** PROP-066 Warehouse Management System — database layer (Order Operations)

**Decision 1 — Warehouse layout is protected by invariants, not by a role.**
Deleting or re-pointing a stock location can silently corrupt every derived stock figure, so the obvious move was a `warehouse_admin` tier above `admin`. We did the opposite: no new role, and the dangerous operations were made structurally impossible instead. Layout is never deleted (a `before delete` trigger always raises; retire with `is_active = false`), `location_code` freezes once a bin has ledger history, a bin can never change zone, and a zone's `purpose` freezes once anything in it has moved.

**Why:** A permission tier can be granted to the wrong person; an invariant cannot be talked around. It also keeps one gate (`is_admin()`) rather than creating a second key to manage, consistent with the standing preference against role granularity. The deeper reason is that `stock_levels` reads zone purpose *as of now* and joins it onto immutable ledger rows — so a mutable layout edit retroactively reinterprets history with no event recording it. Freezing the fields that feed the view is the only way the append-only ledger stays meaningful.

**Decision 2 — Stock can never move *into* an inactive bin, but can always move *out* of one.**
The `stock_ledger` guard checks `to_location_id` for `is_active` and deliberately does not check `from_location_id`.

**Why:** Symmetry here would be a trap. If stock ever lands in an inactive bin through a migration, a fixup or a bug, blocking the exit would strand it permanently — and an append-only ledger has no undo. Always leave an escape route from a state you can reach.

**Decision 3 — Generated bins start inactive and are commissioned by scanning their own label.**
`generate_storage_locations()` can create 2000 bins in one call, long before the shelves exist or the labels are stuck on. Bins are therefore created `is_active = false` and activated only through `commission_storage_location(code)`.

**Why:** A bin that exists in the database but not in the building is somewhere stock can be "put" that has no physical reality. Scanning the label is the cheapest possible proof of the opposite: it cannot be done from a desk, and it establishes in one action that the label exists, decodes correctly, and is on the shelf it names. The function is `SECURITY DEFINER` because `storage_locations` is admin-write while the person walking the aisle with a roll of labels is an operator — scoped so it can only ever set `is_active` true, only on a bin currently false, and touches no other column.

**Decision 4 — `stock_levels` is `security_invoker = on`.**
Caught by `supabase advisors`, not by review. A Postgres view runs as its owner unless told otherwise, so the view returned the whole stock position to any authenticated caller, straight past the `is_active_workforce()` policies on the tables beneath it.

**Why:** RLS on a base table is not inherited by a view over it. Any view over a protected table must opt in explicitly. Recorded in ROADMAP under *Discovered While Building* because it generalises beyond this feature.

**Status — deployed, not verified.** All four migrations are live on the Supabase staging project and every object was confirmed present by query. Every guard was proven against a **local** database; none has been exercised on staging, where all seven WMS tables hold zero rows. The feature is unusable until the location build-up UI exists, because all five write paths are still stubs.

**Files changed:** Order Operations — `supabase/migrations/20261001000000_wms_core.sql`, `20261001010000_wms_structure_guards.sql`, `20261001020000_stock_levels_security_invoker.sql`, `20261001030000_bins_commissioned_when_labelled.sql`, `server/warehouse/*.ts`, `features/warehouse/presentation.ts`, `app/(workforce)/warehouse/**`, `app/(workforce)/workforce-nav.tsx`, `types/database.generated.ts`. Digital Builds — `docs/IDEAS.md`, `docs/ROADMAP.md`, `docs/DECISIONS.md`.

---

**Date:** 2026-10-01
**Feature:** Operations → PIM planner BOM resolver (service-to-service)

**Decision — Service key authentication ahead of the browser session gate.**
The resolver is a machine-to-machine call from Order Operations, not a browser session. Placing it before the session auth gate means the call never needs a signed JWT or a user context. The key is compared with a constant-time equality function to prevent timing-based enumeration.

**Why:** A browser session cannot be shared between two backend services without re-implementing login on the calling side. A shared secret is the standard pattern for service-to-service calls, and the endpoint is pinned to the Rushroom org — there is no tenant to derive from a session anyway. The gate returns 503 if the secret is unset (not 401), which makes an undeployed secret visible as a configuration failure rather than an auth failure.

**Decision — Resolver accepts only derived requirements, never cart or order data.**
The payload schema enforces this with an allowlist of three keys (`action`, `contract_version`, `requirements`). Any extra key returns 400. Order Operations sends planner source types and keys; all commerce context stays on that side.

**Why:** PIM resolves *what a configuration maps to in the component registry*. That is the one thing it knows. Sending order IDs, customer names or addresses would require PIM to store and process data it has no schema for and no business owning.

**Files changed:** `supabase/functions/_shared/planner-resolver-core.mjs`, `supabase/functions/portal-api/index.ts`, `tests/planner-resolver.test.mjs`, `docs/PLANNER_MAPPINGS.md`, `docs/ROADMAP.md`, `docs/DECISIONS.md`, `docs/SYSTEM_OVERVIEW.html`.

---

**Date:** 2026-10-06
**Feature:** BOM structure rules — what may hold children, and what children mean

Worked through with the team on `docs/BOM_LOGIC_REVIEW.html`, using real production cases. Industry practice (SAP, PTC Windchill, automotive directed-buy) was used as a check, not a template; where Rushroom differs it is stated below. These rules stand until real work shows one is wrong, then they are corrected.

**Decision 1 — Buy unit = BOM line.**
One thing we order and stock is one BOM line, however many pieces arrive in the box. *L LED Profile including milky cover* is one supplier article delivered as profile + cover + 2 clips; it is one `part`, `purchased`, with no children.

**Why:** The planner resolver sends Order Operations leaves only. Four children would become four pick lines for items that cannot be ordered or stocked on their own.

**Decision 2 — A purchased part never holds children; the work done to it lives in its "Prepared …" sub-assembly.**
The Prepared wrapper is a `sub_assembly`, `assembled`, holding the bought part ×1 plus everything fitted to it, with Hub/Site on each link.

**Why:** The part stays exactly what we buy, so its supplier documents, drawings and material declarations stay true. The wrapper is where our work is, so Hub/Site sits on an Assembled parent — the only place it means something. Production had 24 parts holding 42 links (built through `+child` before 2026-10-05 and spread by the copy dialog); **migration 0038** moved them all, created 10 wrappers and retired 5 unused copies plus 3 unused ×2 back-panel wrappers. Tested on a local copy of production first; both guards in the migration (no part-parents left; no planner quantity changed) passed. Side effect: 18 panels, shelves and plinths that had been missing from resolved planner BOMs — because a part with children is not a leaf — now reach Order Operations.

**Decision 3 — What we do to an item is an operation; what it is made of is materials. Neither is structure.**
Customer holes in predrilled panels (2–10 per order, anywhere), fitting a cover, attaching clips → steps on the work order (`drill`, `attach`, …). Aluminium, plastic, zinc-plated steel → `component_materials`.

**Why:** Per-order customisation as new part numbers would flood the catalogue with one-offs; as children it would put things on the pick list that cannot be picked.

**Decision 4 — Phantoms are pick groups and are never dissolved. Shown as "Kit".**
Never built or stocked as one thing, but its children are drawn from stock and picked together under it. Stored value stays `phantom_assembly`; the UI says **Kit**.

**Why:** Rushroom uses the grouping for stock withdrawal and the pick list. This deliberately differs from SAP/PTC, where a phantom is "blown through". Supersedes the open question in ROADMAP (*Phantoms are not blow-through*). Note: the resolver still emits leaves only, so the Kit grouping does not yet reach Order Operations as a group.

**Decision 5 — Type says whether a component may have children; Sourcing says what those children mean.**
Purchased → none (Decision 2). Manufactured → inputs we consume. Assembled → what we put together. Subcontracted → what the supplier builds from. A child of a Purchased or Subcontracted parent marked Hub/Site is a contradiction to flag.

**Why:** Sourcing already existed on every component and was unused by logic. **Not yet built:** the flag-don't-block check on `+child` / move / copy (review page §5b, open question 10). Yesterday's hard block in `addBomEdge` (assemblies only) is still live and also blocks Dynamic BOMs and manufactured parts.

**Status:** Decisions 2 and 4 are in production — 0038 applied (verified by query: 0 part-parents, 10 wrappers); Kit label pushed with cache v282, not yet checked in the UI. Decisions 1 and 3 are data-entry rules. Decision 5 is designed, not built.

**Files changed:** `supabase/migrations/0038_prepared_wrappers.sql`, `tests/prepared-wrappers.test.mjs`, `tests/fitting-stage.test.mjs`, `tests/phantom-assembly.test.mjs`, `assets/app.js`, `index.html`, `supplier.html`, `reset.html`, `verify.html`, `docs/BOM_LOGIC_REVIEW.html`, `docs/DECISIONS.md`, `docs/IDEAS.md`, `docs/ROADMAP.md`.

---

## 2026-10-27 — This portal defines; Order Operations executes and owns stock

**Decision:** The E&C portal defines the product: articles, BOMs and dynamic BOMs, which assemblies are eligible to be built ahead of orders (`is_stocked`), and the manufacturing operations a part or variant needs (routing steps). Order Operations executes everything to do with orders and owns all stock: receiving, stock levels, pre-assembly work orders, running order operations, how much to keep on hand, picking and dispatch. Recorded on the Order Operations side as its decision 0012.

**Why:** The line had blurred: this portal had a "Stock" tab, a target of days of stock to hold, and work orders for customer orders, while Order Operations already held all stock. Stock policy depends on sales pace, space and capital, which Order Operations knows.

**Consequences:** The Stock tab is renamed **Pre-assembly eligibility** and `target_stock_days` moves to Order Operations (migration 0051). The work orders (PROP-030 `work_orders`, `work_order_steps`, `work_order_components` and their actions) are retired once Order Operations runs order operations (its item 0039); the routing steps stay here. PROP-066 is tracked in Order Operations.

**Files changed:** `index.html`, `assets/app.js`, `supabase/functions/portal-api/index.ts`, `supabase/migrations/0051_target_days_to_operations.sql`, `tests/pre-assemblies.test.mjs`, `docs/PLANNER_MAPPINGS.md`, `docs/ROADMAP.md`, `docs/DECISIONS.md`.

---

## 2026-10-28 — A separate service key for local development

**Decision:** Order Operations' service actions (`resolvePlannerBom`, `lookupArticle`, `listStockedAssemblies`, `resolveAssemblyInputs`) accept `OPERATIONS_PIM_RESOLVER_KEY` (staging and production) or `OPERATIONS_PIM_RESOLVER_LOCAL_KEY` (developers' machines, at least 32 characters), checked in one helper, `operationsServiceRefusal`.

**Why:** The staging key is a Netlify secret and cannot be read back, and a laptop should not carry the key staging uses: with two keys, a leaked local key is revoked without touching staging (ziirvass, 2026-10-28).

**Consequences:** the local key is generated on a developer's machine, written to Order Operations' `.env.local` and set as a Supabase secret without being shown. Revoking it is `supabase secrets unset OPERATIONS_PIM_RESOLVER_LOCAL_KEY`.

**Files changed:** `supabase/functions/portal-api/index.ts`, `tests/planner-resolver.test.mjs`, `tests/article-lookup.test.mjs`, `tests/assembly-inputs.test.mjs`, `docs/PLANNER_MAPPINGS.md`, `docs/DECISIONS.md`.

## 2026-10-27 — Operations belong to the component; Order Operations runs them per order

**Decision:** What we do to a component (drill holes, route a cut-out, fit a cover) is an **operation on the component**, with where it is done (Hub or Site), **when it applies** in the planner's terms (the face of a side panel, the neighbouring module's size and interior; ziirvass 2026-10-28: about 90% of holes come predrilled from the supplier, the hub adds the rest per module setting) and the **drawing** that shows the pattern. It is no longer scoped to a product family. The order resolver's contract v2 returns each node's operations and keeps stocked pre-assemblies whole. Order Operations runs the Hub operations for each customer order, with the positions the wardrobe planner sends (Order Operations' item 0039). The Manufacturing BOM screen's family routing and work orders are retired in a later pull request.

**Why:** Per-order panel work (customer holes, routed cut-outs) must be done for one customer order, before or alongside picking, not by building stock (ziirvass, 2026-10-27). Product families were a named set unrelated to the planner and the dynamic BOM, so an order could never reach their steps; production held 0 routing steps and 1 empty work order.

**Consequences:** (2026-10-28) the Manufacturing BOM screen and its ten family-routing and work-order actions are retired; the actions answer 410 with a pointer. Migration 0052 (`family_id` optional, `stage`, `drawing_id`, `variant_condition` as the condition), an Operations section in each component's card, the actions `listComponentOperations`, `saveComponentOperation`, `deleteComponentOperation` and `moveComponentOperation`, and `resolvePlannerBom` v2 (`docs/PLANNER_MAPPINGS.md`), which also carries the operations of parts inside a stocked pre-assembly. v1 is unchanged. The cases are worked out first in `docs/hub-operations-matrix.xlsx`.

**Files changed:** `supabase/migrations/0052_operations_on_components.sql`, `supabase/functions/_shared/planner-resolver-core.mjs`, `supabase/functions/portal-api/index.ts`, `assets/app.js`, `index.html`, `tests/planner-resolver.test.mjs`, `tests/operations.test.mjs`, `tests/bom-structure-rules.test.mjs`, `docs/hub-operations-matrix.xlsx`, `tools/build-hub-operations-matrix.py`, `docs/PLANNER_MAPPINGS.md`, `docs/DECISIONS.md`, `docs/ROADMAP.md`, `CLAUDE.md`.

## 2026-10-27 — Fitted at Hub makes a component eligible for pre-assembly

**Decision:** A part or assembly is eligible to be built ahead of orders when something is fitted into it at the **Hub** (a real BOM link into it with `fitting_stage = 'hub'`). Others are marked by hand with a checkbox in the component's own card (`is_stocked`). Kits, Dynamic BOMs and replaced components are never eligible. The separate eligibility tab is removed.

**Why:** Fitting at Hub already says the component is put together in the hub and not at the customer, so marking it again was double work, and a separate tab to search in was slower than ticking a box where the component is edited (ziirvass, 2026-10-27).

**Consequences:** `listStockedAssemblies` returns every eligible component, parts included, with contract v1 unchanged; `resolveAssemblyInputs` takes any eligible child from the shelf as one unit, Hub-derived ones included. The rule lives in `preAssemblyEligibility` in `_shared/assembly-inputs-core.mjs`.

**Files changed:** `index.html`, `assets/app.js`, `supabase/functions/portal-api/index.ts`, `supabase/functions/_shared/assembly-inputs-core.mjs`, `tests/pre-assemblies.test.mjs`, `tests/assembly-inputs.test.mjs`, `docs/PLANNER_MAPPINGS.md`, `docs/ROADMAP.md`, `docs/DECISIONS.md`, `CLAUDE.md`.

---

## 2026-11-25 — The change-order path is tested on the real registry, from inside the portal

**Decision:** The portal carries a test agent (robot button, Drawings tab) that runs one engineering change order end to end on production data: a one-line sketch on a chosen part in Fusion, a new Fusion version, stamp, STEP export, send, and then twelve checks on naming, versioning, status, supplier visibility and the Change Log. The Fusion add-in polls the portal for requested runs (`cad_test_runs`); the browser never talks to Fusion. The run never releases and never touches a released letter.

**Why:** Every defect in the CAD path so far — files named from the root component instead of the hub name, a resend minting Rev B instead of replacing the draft, a release stamping every file — sat on the seam between Fusion, the add-in and the portal, where no unit test looks. The supplier builds from what the portal shows them, so a wrong name or letter is a production defect, not a cosmetic one. A test that exercises the seam itself, with the result visible where the engineer already works, catches a regression before a supplier does.

**Consequences:** `cad_test_runs` (migration 0061, org-scoped, in `TENANT_TABLES`); seven portal-api actions (`requestCadTestRun`, `getCadTestRun`, `listCadTestRuns`, `cancelCadTestRun`, `pollCadTestRun`, `reportCadTestStep`, `finishCadTestRun`); the pure checks live in `_shared/test-agent-core.mjs` and are unit-tested. The part under test gains one Fusion version and one `PIM test agent` sketch per run (replaced, never accumulated). The STATUS_MODEL drop migration moves from 0061 to 0062. One run at a time per organization.

**Files changed:** `docs/TEST_AGENT.md`, `supabase/migrations/0061_cad_test_runs.sql`, `supabase/functions/_shared/tenant.ts`, `supabase/functions/_shared/test-agent-core.mjs`, `supabase/functions/portal-api/index.ts`, `assets/app.js`, `index.html`, `supplier.html`, `fusion-addin/RushroomPIM/lib/test_agent.py`, `fusion-addin/RushroomPIM/lib/test_agent_poller.py`, `fusion-addin/RushroomPIM/commands/test_agent_cmd.py`, `fusion-addin/RushroomPIM/RushroomPIM.py`, `tests/cad-test-agent.test.mjs`, `docs/ROADMAP.md`, `docs/STATUS_MODEL.md`, `docs/SYSTEM_OVERVIEW.html`.

---

---

## 2026-11-25 — The tab is called what it holds: CAD & Drawings, and the CAD register is where a part's coherence shows

**Decision:** The top-level tab "Drawings" becomes **CAD & Drawings**, with one sub-tab bar in data-flow order: CAD Models · Drawings · Surgery Templates. The CAD Models register carries, per part, the depicting drawings with their released issue, the §5.4 coherence warnings and what the supplier sees; the Drawings register carries the part (name and number) and what the supplier sees. The supplier shell keeps the name "Drawings" and shows only that register. "Engineering" is the intended name once the Product BOM leaves As Operated; Product Definition was weighed and set aside as abstract to a supplier; Technical Documentation was rejected because in a CE portal it means the Annex IV file.

**Why:** The tab held four things and was named for one. Three stacked tab bars repeated the word before the first row. The two registers never met, so "is the released drawing made from the released CAD" was unanswerable on the tab that STATUS_MODEL §5.4 says should answer it, and the warnings the page received were thrown away. A supplier could click five controls that only failed. The field the supplier knows a drawing by had three names.

**Consequences:** `listCadModels` returns `drawings`, `warnings`, `supplier_sees`, `updated_at`, `current_revision_id`; `listDrawings` returns `owner_part_number` and `supplier_sees`; `getDrawing` returns `source_cad` per issue. The type bar Engineering / Surgery Templates / All is gone; Surgery Templates is a sub-tab. Explanatory notices are removed from the tab; the amber class is for warnings. The release discipline (modal with facts, Release out of the main row, zero-file refusal) is a separate step (D).

**Files changed:** `index.html`, `supplier.html`, `assets/app.js`, `supabase/functions/portal-api/index.ts`, `tests/cad-drawings-tab.test.mjs`, `docs/DRAWINGS_TAB_UX.md`, `docs/ROADMAP.md`, `docs/DECISIONS.md`, `docs/SYSTEM_OVERVIEW.html`, `CLAUDE.md`.

---

---

## 2026-11-25 — A drawing is rendered from a named CAD revision, by a worker on the engineer's Mac

**Decision:** Drawings are generated from the STEP of a named CAD revision through the portal: a render job (`drawing_render_jobs`) carries the part, the CAD revision, its STEP file, the target drawing and the drawset spec; a worker on the Mac that has the geometry kernel polls the portal, renders with `drawset.py`, verifies, uploads and registers the issue with `source_cad_file_id` and `source_sha256`. The worker publishes its spec catalogue so the portal can offer specs. One part per job.

**Why:** The status model already treats a drawing as derived from a CAD revision and warns when the released drawing was not made from the released CAD, but no screen could produce that fact: drawings were rendered by hand and uploaded as files, and "made from" stayed empty. Edge functions cannot run OCP; the Mac can, and the test agent proved on the same day that a poller on the Mac is a dependable seam. Reading the sidecar on upload (option 1) would have recorded the fact without guaranteeing it; Fusion's own drawings (option 3) would have meant rebuilding the house drawing standard inside Fusion.

**Consequences:** Migration 0062 (`drawing_render_jobs`, `drawing_render_specs`, `drawings.render_spec`); the STATUS_MODEL drop migration becomes 0063. Nine Rushroom-only actions; `addDrawingRevision` and `finishDrawingRender` share `insertDrawingRevision`. A drawing created by a job that fails with no issue is deleted again, so no half-made drawing is left. Multi-part drawing sets (Door M Left/Right + Middle on one PDF) are out of scope until the job carries one STEP per spec part.

**Files changed:** `docs/DRAWING_RENDER.md`, `supabase/migrations/0062_drawing_render_jobs.sql`, `supabase/functions/_shared/tenant.ts`, `supabase/functions/portal-api/index.ts`, `assets/app.js`, `index.html`, `supplier.html`, `tools/drawing-worker/*`, `tests/drawing-render.test.mjs`, `docs/ROADMAP.md`, `docs/DECISIONS.md`, `docs/SYSTEM_OVERVIEW.html`, `docs/STATUS_MODEL.md`, `CLAUDE.md`.

---

---

## 2026-11-25 — A release shows its consequences before the click, and never happens on a revision without a file

**Decision:** Every release of a CAD revision or a drawing issue goes through one modal fed by `previewRelease`, which computes with the release rule itself: whether this revision may be released and why not, what it supersedes, the part's drawings or CAD, the coherence warnings as they would stand afterwards, and what the supplier will see. Release leaves the CAD register's main row and sits in the revision group as a plain button; the Drawings register gets the same expandable issue group and the same transitions. The server refuses to release a revision that has no file. CAD keeps draft → released (the Fusion flow has no checker).

**Why:** A green primary Release on every one of 51 draft rows behind a native confirm was the most prominent control on the register and the one with the largest consequence. The consequence was invisible: nothing said which drawing issue was released against this CAD, that a letter would become superseded, or that the supplier's package would change. The two registers released in different ways, one click against three screens. A revision with no file could be released, which is a record asserting something that does not exist.

**Consequences:** `previewRelease { kind, revision_id }` (Rushroom only); `releaseCheck` shared by the preview and `releaseRevisionRow`; `releasedView` in `status-core.mjs` for the after-state; zero-file refusal on every release path. No `confirm()` in the CAD and drawings code. Step E (the New drawing modal) remains.

**Files changed:** `docs/DRAWINGS_TAB_UX.md`, `supabase/functions/portal-api/index.ts`, `supabase/functions/_shared/status-core.mjs`, `assets/app.js`, `index.html`, `supplier.html`, `tests/release-discipline.test.mjs`, `tests/status-model.test.mjs`, `docs/ROADMAP.md`, `docs/DECISIONS.md`, `docs/SYSTEM_OVERVIEW.html`, `CLAUDE.md`.

---

---

## 2026-11-25 — Three revision states: Draft, Released, Superseded

**Decision:** A drawing issue and a CAD revision have three states, Draft → Released → Superseded, on both sides alike. Checked and Approved are retired as states; the enum keeps the words and the `checked_*` / `approved_*` columns stay, unwritten, until the clean-up migration. If a second engineer one day reviews another's drawing, that is a "Reviewed by" stamp on the issue, not a state. With the same change the New drawing modal becomes one review row (Title · Supplier drawing no. · Supplier issue · Supplier) and stops collecting projection angle, sheet size and scale, which no screen displayed.

**Why:** Rushroom is a startup with one engineer, not a corporate with a checker and an approver. Five states gave three clicks by the same person and no control a reader could audit; the first time the middle states were used, a draft issue read "Approved · Checked" after being put back to draft. The controls that actually stop a bad release are the release modal with the facts, the refusal of a revision without a file, the released-by stamp and the Change Log. "As few statuses as possible, without losing control" (ziirvass, 2026-11-25).

**Consequences:** `TRANSITIONS` in `status-core.mjs` is the three-state table for both kinds; the transition actions refuse the retired words; registers, groups, surface and release modal lose Mark checked / Mark approved / Back to draft and the stamps; filter chips are All · Draft · Released · Superseded; `extractDrawingMeta` no longer reads the three fields; STATUS_MODEL §5.1 rewritten.

**Files changed:** `docs/DRAWINGS_TAB_UX.md`, `docs/STATUS_MODEL.md`, `supabase/functions/_shared/status-core.mjs`, `supabase/functions/portal-api/index.ts`, `supabase/functions/portal-ai/index.ts`, `assets/app.js`, `index.html`, `supplier.html`, `tests/*.test.mjs`, `docs/ROADMAP.md`, `docs/DECISIONS.md`, `docs/SYSTEM_OVERVIEW.html`, `CLAUDE.md`.

---

---

## 2026-11-25 — One source of truth for status and letter: the legacy columns are dropped

**Decision:** The dual-written columns kept since 0060 are removed: `drawings.status`, `cad_models.status`, `cad_models.current_revision`, `cad_model_files.revision`, `cad_model_files.released_at`, plus the retired `checked_*` / `approved_*` stamps, `projection_angle` / `sheet_size` / `scale` on drawings, and the enum words `checked` / `approved`. The revision row is the only place a status or a letter lives. It is done in two migrations around one function deploy, because a function cannot stop writing a NOT NULL column that still exists.

**Why:** Dual-writes were a rollback insurance for one release; every day they stay they are a second place a status can be read from and a trap for the next reader (the test agent compared the two for a day). The three-state decision of the same day made the stamps and the two enum words dead weight. The release discipline work showed the derived facts are what every screen reads.

**Consequences:** `syncDrawingStatus` / `syncCadModel` only maintain `current_revision_id`; `registerCadRevision` writes no letter on the file row; the alias actions `releaseCadModel` and `setDrawingStatus` are gone (no client called them); the test agent's snapshot has no `model_status`. After 0064 the previous function cannot be redeployed.

**Files changed:** `supabase/migrations/0063_release_legacy_columns.sql`, `supabase/migrations/0064_drop_legacy_columns.sql`, `supabase/functions/portal-api/index.ts`, `supabase/functions/_shared/test-agent-core.mjs`, `tests/*.test.mjs`, `docs/STATUS_MODEL.md`, `docs/ROADMAP.md`, `docs/DECISIONS.md`, `docs/SYSTEM_OVERVIEW.html`.

---

---

## 2026-11-25 — A supplier is a company with personal accounts, and sees exactly the parts assigned to it

**Decision:** Suppliers are companies (`suppliers`) with personal user accounts (`users.supplier_id`); access is assigned per part (`supplier_components`, drawings on by default, CAD opt-in); every file a supplier fetches is logged (`supplier_file_events`); the shared supplier password is retired; an admin can view the portal as any supplier through a 30-minute impersonation session; and the supplier tier is deny-by-default in portal-api: an explicit allowlist of actions, everything else 403. The supplier page becomes one Parts & files table of released drawing issues and, where allowed, the released STEP with the same 3D preview the engineer has. First supplier: Postęp sp. z o.o., all 51 parts, CAD on.

**Why:** Until today a supplier was a shared password and one global per-drawing flag: every supplier saw every supplier-visible drawing of every part, nothing recorded what was fetched, the admin preview showed the admin's data in supplier clothing, and a supplier token could reach a number of ungated actions. A manufacturing partner must get exactly the files Rushroom intends, provably, with a trail; and the engineer must be able to see what the partner sees.

**Consequences:** Migration 0065; `supplierHome`, `supplierFileUrl`, scoped `listDrawings` / `getDrawing` / `drawingFileUrl` / `listSupplierComponents` / `getBom`; admin actions `listSuppliers`, `saveSupplier`, `setSupplierParts`, `getSupplier`, `addSupplierUser`, `removeSupplierUser`, `adminViewAsSupplier`; `login` refuses the supplier role; `loginUser` carries `sid`. The `is_supplier_visible` flag stays as a second gate. Design: `docs/SUPPLIER_PORTAL.md`.

**Files changed:** `docs/SUPPLIER_PORTAL.md`, `supabase/migrations/0065_suppliers.sql`, `supabase/functions/_shared/tenant.ts`, `supabase/functions/portal-api/index.ts`, `supabase/functions/portal-ai/index.ts`, `supplier.html`, `assets/supplier.js`, `assets/app.js`, `index.html`, `tests/supplier-portal.test.mjs`, `docs/ROADMAP.md`, `docs/DECISIONS.md`, `docs/SYSTEM_OVERVIEW.html`, `CLAUDE.md`.

---

## 2026-11-26 — CAD and drawings can be deleted by an admin, with rules by state and a trace

**Feature:** `previewDelete` / `deleteObject { kind: drawing | drawing_revision | cad_model | cad_revision, id, confirm }` and a Delete dialog on the issue group, the revision group, the CAD model and the drawing surface.
**Decision:** Deletion is admin-only. A draft goes on a click; a released or superseded revision, or one a supplier has fetched, goes only after its letter is typed back (the drawing number for a whole drawing, DELETE for a whole model). The storage objects are removed first, the current pointer is handed on by the release rule, and one `platform_audit` row plus one history line per part record every letter, file name and sha. A whole drawing a surgery template points at is refused.
**Why:** Until today nothing could be deleted and every removal was SQL by hand. The status model treated a released revision as immutable because it is what the supplier holds; that is right with auditors and wrong for a company of one in its first month. The typed letter keeps the pause where it matters and the audit keeps the trace the immutability was protecting; the preview states what the supplier will see afterwards so the retraction is a decision, not an accident.
**Consequences:** Migration 0067 widens `bom_component_history_change_type_check` with the two events (the insert is non-fatal, so the CHECK goes first, as 0031-0033 warned). `docs/STATUS_MODEL.md` §5.5. The supplier's file events survive the file (FK SET NULL). A drawing issue made from a deleted CAD file keeps its issue and loses its "Made from" pointer, which the dialog says before the click.
**Files changed:** `supabase/migrations/0067_delete_history_events.sql`, `supabase/functions/portal-api/index.ts`, `assets/app.js` (v466), `tests/cad-drawing-delete.test.mjs`, `docs/STATUS_MODEL.md`, `docs/ROADMAP.md`.

---

## 2026-11-26 — Dynamic drawings: the eleven open decisions, settled as recommended

**Decision:** ziirvass took every recommendation of `docs/DYNAMIC_DRAWINGS.md` §9 as decided ("Yes, all eleven"): (1) layer-1 edits are staged into one patch seq and rendered on an explicit Render, the pending count visible, the seq shown as `proposed`; (2) views and sheets are addressed by the derived id in v1, validated against the last render's `derived`, with class matching later; (3) hole-position tolerance stays per kind — the house rule — and a per-hole ask is a refusal until it recurs; (4) `drawing_dimensions` stays unwritten, the sidecar is the dimension record until a consumer exists; (5) the legacy per-part specs migrate to `flat_panel` + patch one at a time, each at its next issue; (6) template versions are immutable registrations with no Draft/Released of their own; (7) a release while an iteration is open is warned, not blocked; (8) template drift at release is an amber fact, not a block; (9) `--png-dpi` is added and the portal uses 150 only if Phase 4 shows misses; (10) any Rushroom user may accept an iteration until roles exist; (11) the model pin follows CLAUDE.md (claude-opus-4-8) and is not a drawing-engine decision.

**Why:** Each recommendation keeps the smallest surface that still holds the invariant the design rests on — the spec holds no value, drawset verifies every render, the engineer decides last — and defers what has no consumer or no second person yet (a dimensions table nobody reads, template approval in a company of one, per-hole position tolerance that would change the stack layout).

**Consequences:** Phase 1 (drawset: patch, overrides, sidecars) starts; Phase 0 was built the same day (fusion_scripts under git, `DRAWSET_SUMMARY`, exit 3, `geometry_sha256`). Decision 5 means Side Panel Left's next issue is the proof case of §7 Phase 1 (e).

**Files changed:** `docs/DYNAMIC_DRAWINGS.md` (§9 marked decided), `docs/ROADMAP.md`, `docs/DECISIONS.md`.

---

## 2026-11-26 — An iterated draft keeps its letter: the file moves, the identity does not

**Decision:** A render in mode `iterate` targets the drawing's current issue, which must be `draft`, and produces a **candidate**; nothing on `drawing_revisions` changes until the engineer presses Keep. Keep calls `replaceDraftRevisionFile` — the second and last writer of a `drawing_revisions` row's file beside `insertDrawingRevision` — which re-checks draft and current, swaps `storage_path`, `file_name`, `source_cad_file_id`, `source_sha256` and the pins, and writes audit `drawing_draft_file_replaced`. The letter stays. The source facts move with the file: a draft rendered from CAD Rev B may be re-rendered from Rev C and "Made from" then says Rev C. On a released or superseded issue the only action is New issue from CAD → next letter, carrying the accepted patch (DYNAMIC_DRAWINGS §3.7).

**Why:** A letter is release-facing identity; a patch seq is editing history. Minting a letter per iteration would give the supplier-facing register twenty drafts for one drawing and leave non-current orphans that §5.1 could never release. Rendering straight into the draft was rejected too: the draft row is what the release modal, the BOM history and "Made from" describe, and a verification-passing but wrong proposal must never be "the drawing", even for the twenty seconds before the engineer looks. One extra click buys a row that is never half-true and a previous file that survives a wrong patch. It is the drawing counterpart of STATUS_MODEL §5.2 bullet 4 (a draft CAD revision's file is replaced by the next send).

**Consequences:** `drawing_render_jobs.mode` (`issue` · `iterate`), `replaces_revision_id`; `acceptDrawingIteration` / `discardDrawingIteration`; `tests/drawing-render.test.mjs` asserts statically that iterate never inserts a letter and that exactly two helpers write a revision's file. STATUS_MODEL §5.2 gains the bullet. A release while an iteration is open is a warning, not a block (§9 decision 7).

**Files changed:** `docs/DYNAMIC_DRAWINGS.md`, `docs/STATUS_MODEL.md`, `docs/DRAWING_RENDER.md`, `supabase/migrations/0068_drawing_spec_governance.sql`, `supabase/functions/portal-api/index.ts`, `tests/drawing-render.test.mjs`, `docs/DECISIONS.md`.

---

## 2026-11-26 — Spec truth lives in the portal: immutable template versions plus an append-only patch

**Decision:** The portal owns the drawing spec as a governed document; the Mac owns only the function that renders it. Every distinct YAML body the worker registers is kept as an immutable row of `drawing_spec_versions` (name, version, body, body_sha256; no UPDATE path), and the catalogue row only points at what the Mac offers now (`current_version_id`). The per-drawing edits are an overlay stored as a snapshot per step in `drawing_spec_patches` (`seq`, `parent_id`, `operations`, `patch`, `patch_sha256`, `origin`, `status`), linear per drawing, never a full spec; `drawings.spec_patch_id` is the accepted one. A render job is handed the body and the patch from these rows — never a name — and the issue pins `spec_version_id`, `spec_patch_id`, `render_job_id`, `dimension_list_sha256` and `geometry_sha256`. The patch is composed in the portal and merged in drawset; the portal never materialises an effective spec. A new template version never moves a drawing by itself: Rebase is an explicit `carry` row per drawing.

**Why:** The YAML was on one laptop, not in git, and `registerDrawingSpecs` deletes catalogue rows the Mac stops offering — a controlled document needs an owner with history, tenancy and audit, which the portal already has and the Mac does not. OCP cannot run in an edge function, so drawset stays on the Mac. Materialising the merge in JavaScript would be a second copy of `derive_template` and `feature_rule` that drifts. A template edit is a potential mass change across 51 drawings and must be a visible decision, not a side effect of restarting the worker. The stale-worker guard follows from the same rule: a worker that cannot echo `patch_sha256` renders the unpatched template as a silent no-op, so `finishDrawingRender` fails such a job with "worker predates spec patches; restart it".

**Consequences:** Migration 0068 (three tables, pins on revisions and jobs, `current_version_id` / `template` on the catalogue); `_shared/drawing-spec-core.mjs` (`validateOps`, `applySpecOps`, `canonicalSha`, `parseTolerance`, `diffDimensionLists`, `touchedEntities`) shared by portal-api, portal-ai and the tests; `registerDrawingSpecs` carries bodies; `pollDrawingRenderJob` hands canonical JSON strings and their shas, the worker echoes them. Template versions have no Draft/Released of their own (§9 decision 6). Artefacts live under `drawings/<drawing_id>/renders/<job_id>/` in `DOC_BUCKET`.

**Files changed:** `docs/DYNAMIC_DRAWINGS.md`, `docs/DRAWING_RENDER.md`, `supabase/migrations/0068_drawing_spec_governance.sql`, `supabase/functions/_shared/tenant.ts`, `supabase/functions/_shared/drawing-spec-core.mjs`, `supabase/functions/portal-api/index.ts`, `tools/drawing-worker/worker.py`, `tests/drawing-spec-core.test.mjs`, `tests/tenant-tables.test.mjs`, `docs/DECISIONS.md`.

---

## 2026-11-26 — One template plus a patch per drawing, not one spec per part

**Decision:** Every new drawing is `flat_panel` (or a later template) at a pinned version plus a patch that holds only what that drawing differs in; the legacy per-part specs (`side_panel_left`, `_right`, `_shared`) register as versions with `kind = part_spec`, keep working untouched, and migrate to template + patch one at a time, each at its next issue (§9 decision 5). A patch may hold no printed value: tolerance fields are strings in the house grammar (`±n`, `+n -n`, `+n -0`, `0 -n`; `ISO 2768-[fmcv]` for `general`), a bare number in a tolerance or name field is refused, unknown keys are refused by name, and `title` / `drawing_number` / `issue` / `date` / `set_name` are portal facts the patch may not carry. The only numbers allowed are selectors and thresholds drawset already owns (`D`, `pos`, `only_at`, `cc`, `within`, `offset`, `scale`, `y_range` …); drawset prints what it measures in the STEP. Ops in, snapshot out: the operations are what the dialogue, the audit and the diff speak; the snapshot is what the worker needs and what an issue cites by sha; ops are never replayed.

**Why:** "The spec should be a simple template, one per part is unreasonable" (ziirvass, 2026-11-26, after the Spec box offered side_panel_left to a fixed back panel). A full spec per drawing is 51 copies of the house content that drift apart; a patch is the diff an engineer actually means and a reviewer can read in one screen. Keeping values out of the patch keeps the invariant the whole engine rests on: drawset verifies every dimension against the STEP, so there is no field in which a wrong number could be typed and printed. `side_panel_left.patch.json` over `flat_panel` already equals the legacy spec in `geometry_sha256` with zero value changes (Phase 1 proof e).

**Consequences:** `drawing_render_specs.template`; `SPEC_VOCAB` in `drawing-spec-core.mjs` is the closed set of operations the validator admits and the AI schema's enum is generated from; `OVERRIDE_KINDS` = dia, depth, groove_width, groove_depth, pocket_depth (no per-hole position tolerance in v1, §9 decision 3); scales ∈ {1, 2, 5, 10, 20}. A render modal offers templates to every part, marked "(template)".

**Files changed:** `docs/DYNAMIC_DRAWINGS.md`, `docs/DRAWING_RENDER.md`, `supabase/functions/_shared/drawing-spec-core.mjs`, `supabase/migrations/0068_drawing_spec_governance.sql`, `tests/drawing-spec-core.test.mjs`, `docs/DECISIONS.md`.

---

## 2026-11-26 — A dimension is addressed by its geometry, never by its index

**Decision:** "Change the tolerance on one certain measurement" needs an address for one dimension, and `H12` is not one: it is a TopExp enumeration index that renumbers when the CAD changes. The address is geometric, the convention `features[].only_at` already uses — hole `{ type: "hole", axis, D, pos: [p0, p1] }` matched ±0.01 mm, groove `{ type: "groove", axis, offset }`, pocket `{ type: "pocket", at: [x, y] }` (floor centre) — plus a `kind`. drawset emits `at` on every dimension-list row and every entity in the sidecar; the browser resolves a clicked row or box to an address without ever showing `H12`; `diffDimensionLists` keys rows by `(at, kind)`. An override whose feature is no longer where it was is **reported as unmatched and the render still succeeds**. `at` travels in the sidecars, not in the hashed fields: `dimension_list_sha256` over the seven existing fields is unchanged (Issue B's a38c2186 stays the regression oracle), and `geometry_sha256` over sorted `(feature, kind, value)` is written beside it so "same geometry, different annotation" is a claim the diff can make.

**Why:** A patch must survive a CAD revision as long as the feature is still there, and must say so plainly when it is not — after a CAD change the first render has to produce a new dimension list so the engineer has something to re-target against; failing the render there would leave nothing to click. Two fingerprints are needed because tol and text are hashed in the first, so it stops meaning "same drawing" the moment a tolerance is edited.

**Consequences:** `dimensions.json` and `entities.json` sidecars on every render, uploaded by the worker and pinned via `render_job_id`; `unmatched_overrides` on the job result and, in Phase 6, on the release preview; `drawing_dimensions` stays unwritten (§9 decision 4) — the sidecar is the dimension record until a consumer exists; `touchedEntities(ops, dims)` shows the blast radius of a patch before the job runs.

**Files changed:** `docs/DYNAMIC_DRAWINGS.md`, `docs/DRAWING_RENDER.md`, `supabase/functions/_shared/drawing-spec-core.mjs`, `supabase/functions/portal-api/index.ts`, `tools/drawing-worker/worker.py`, `docs/DECISIONS.md`.

---

## 2026-11-27 — The drawing dialogue: the engineer chooses the scope; a template change is a promoted version proved on one drawing first; the Mac file is a mirror

**Decision:** ziirvass took every recommendation of `docs/DRAWING_DIALOGUE.md` §9, one by one: (1) the portal holds the current template body and the worker mirrors it into `specs/<name>.yaml` (`.bak` kept); a hand edit on the Mac still registers as a new version; (2) after a promotion every other drawing on that template rebases one at a time, each a candidate with a diff and a Keep, the count per version visible in the register — no batch; (3) the per-callout datum `override_dimension { from }` covers `pos_x` and `pos_y` from the start; (4) with something marked, the scope row preselects *This callout*; (5) the prompt row sits under the selection chips in the Dimensions section; (6) a drawing on a legacy `part_spec` cannot use Template scope — it migrates to `flat_panel` first; (7) any Rushroom user may promote, as Keep and Release today. With them the design itself: the scope of a turn (this callout · this drawing · the template) is a control the engineer sets, never an inference the model makes; `set_sheet_plan { face_order }` is a derivation knob, not three hand ranges; a dimension measured from the other edge is a different dimension (`pos_y_top`, `pos_x_far`), so the diff and the geometry hash say so; a template-scope Apply writes a new immutable `drawing_spec_versions` row (`origin = portal`) and carries the asking drawing onto it before any other drawing sees "v2 available".

**Why:** Whether fifty drawings change is not something a model should guess, and asking on every turn would be the same cost in the other direction. Promote inverts nothing decided on 2026-11-26 — truth already lived in the portal; the file on the Mac had stayed the author only because no one had asked to edit the template from the portal. Per-hole *position tolerance* stays code because it changes the stack layout; per-hole *datum* is a lookup into the from-top stack drawset already keeps, so the earlier exclusion was right for the one and wrong for the other. One rebase at a time because each is a verified, release-facing change to a document a supplier may hold.

**Consequences:** Phase 5 grows from 3 to 5 days (drawset `plan` and `from`, migration 0069, `promoteDrawingSpecOps`, the worker mirror, the prompt row with its scope control; eleven proofs in DRAWING_DIALOGUE §8); the §10 out-of-scope line on template editing is struck; `OP_LEVEL` joins `SPEC_VOCAB` as a tested constant.

**Files changed:** `docs/DRAWING_DIALOGUE.md`, `docs/DYNAMIC_DRAWINGS.md`, `docs/ROADMAP.md`, `docs/DECISIONS.md`.

---

## 2026-11-28 — Drawing templates: a shared Base and a rule set per part type, authored on a reference CAD and tried in a sandbox

**Decision:** A drawing template is a shared Base (title block, general tolerance, sheet layout, standard hole names) plus one rule set per part type (side panel, door, shelf, plinth, back panel, bottom, top …). A rule is a group of features plus how they are measured: datum per direction, c/c "can be" or "shall be", tolerances. Rules are added, edited and deleted on a reference drawing whose CAD the user picks from any part, and tried in a sandbox before they become the type's version through the preview across the type's drawings. Precedence: drawing > type > Base; within a type, list order (the later rule wins). Size variants and mirror images are one type. The eight follow-up questions were answered as recommended: per part type; a broken "shall be" c/c fails the drawing; vertical pairs first; tolerance per rule and per c/c; datum triangles with letters; a Base change moves every type in one preview and one Save; list order wins; Side Panel Left joins the type once its dimension list is proved equal.

**Why:** Tolerance chains differ per part type, and datums differ within one panel, so one rule set with one datum per panel (the 2026-11-27 design, decision 10) cannot express how a side panel or a door is measured. The owner's words: "it is not one for all, and rules for parts are different due to tolerance chain effects. it has to be dynamic."

**Consequences:** About 66.5 days in nine phases, 26.5 of them renderer work. Rules can be authored and their catch seen from phase 2; the sheets are drawn from them from phase 5. The 2026-11-27 test-part sandbox (decision 5) is replaced by a working copy on real CAD; the single-datum decision (10) is superseded. Design: `docs/DRAWING_TEMPLATES.md`.

**Files changed:** `docs/DRAWING_TEMPLATES.md` (new), `docs/DECISIONS.md`.

---

## 2026-11-28 — Drawing template rules: one evaluator in the engine, "in a face" as a selector word, the feature cache keyed by format

**Decision:** (1) Which holes a rule takes is computed only by the engine (`fusion_scripts/catch.py`), as a small job on the worker with no render; the browser and the API check shapes and words (`_shared/template-rules-core.mjs`) and never evaluate a selector. (2) "Drilled in" gains the value **in a face** (any hole in a face, whichever way it opens). (3) `cad_feature_cache` is keyed by CAD file, STEP sha and a features format number (`FEATURES_FORMAT`, the same constant in catch.py and render-job-core.mjs), not by the engine version. (4) The inside-face test "most blind holes" counts the raw features, before two-sided holes are merged.

**Why:** (1) A second evaluator in the browser would answer faster and drift from the one that draws; a catch is about 1.2 s on the worker. (2) Without it the design's own seed rule 5, "any hole in a face within 60 of the top edge", also took the two Ø2 in the rear edge: 5 holes, not 3. With it the seven seed rules give exactly the design's counts on Side Panel Left Rev B (8, 9, 9, 4, 3, 1, 2; base default 19), pinned in `proofs/run_catch.py`. (3) Keyed by engine version, every engine commit would empty the cache and re-read every STEP. (4) Counted after the merge, Side Panel Shared reads 2 / 0 and passes silently; raw it reads 40 / 38 and fails by name, which is what §3.1 asks for.

**Consequences:** A catch waits for the worker's poll (up to 5 s) and shows a bar. A change to what `step2d.features` returns must bump `FEATURES_FORMAT` in both places (a test compares them). Grooves, pockets and relations are not selectable yet.

**Files changed:** `supabase/functions/_shared/template-rules-core.mjs`, `fusion_scripts/catch.py`, `docs/DRAWING_TEMPLATES.md`.

---

## 2026-11-29 — Order Operations gets a unit cost per planner BOM entry (resolver contract v3)

**Decision:** `resolvePlannerBom` v3 sends one `unit_cost` per BOM entry — amount in minor units of the currency Order Operations asks for, the currency and `actual`/`estimated` — computed exactly as the BOM cost view computes it (`cost-math.mjs`: landed cost; an assembly kept as one line is the sum of its children; actual before estimate; today's rates). Nothing else of a cost leaves this portal: no supplier, quote, evidence, transport or customs detail. Costs still never reach the supplier page.

**Why:** Mathias (2026-11-29): the BOM now carries costs, and each order Order Operations builds should show its COGS. Order Operations keeps the figure with its BOM snapshot, so an order's COGS stays as it was when its BOM was resolved. The portal owns costs and rates, so it converts; Order Operations does no currency arithmetic. This replaces the earlier rule that costs never reach Order Operations, which `listSupplierArticles` (contract v1, supplier prices for purchase orders) had already relaxed without a decision of its own.

**Consequences:** `tests/cost-api.test.mjs` now guards the narrower rule: the resolver core does no cost work, and a v3 unit cost carries only `amount_minor`, `currency` and `kind`. A part without a cost or a rate gives `null`, which Order Operations shows as incomplete COGS rather than a wrong figure. A change to `landed()` or the roll-up changes the COGS of BOMs resolved afterwards, never of earlier ones.

**Files changed:** `supabase/functions/_shared/bom-entry-costs-core.mjs`, `supabase/functions/_shared/planner-resolver-core.mjs`, `supabase/functions/portal-api/index.ts`, `supabase/functions/portal-api/handlers/costs.ts`, `docs/PLANNER_MAPPINGS.md`, `tests/bom-entry-costs.test.mjs`, `tests/planner-resolver.test.mjs`, `tests/cost-api.test.mjs`.

---

## 2026-11-26 — One supplier register, in the Gateway

**Decision (Matte, 2026-11-26):** The Gateway's `suppliers` table is the one supplier register. It holds who a supplier is (name, organisation number, country, currency), how it takes orders (email, web shop or other, with the address), its usual lead time and payment terms, and its contact; the portal logins of 0065 hang off the same row. A part's supplier (`component_metadata.preferred_supplier_id`) and a price's supplier (`component_costs.supplier_id`) point at it and are picked from a list with "+ New supplier…", never typed. Order Operations reads the register through the service action `listSupplierRegister` and keeps a copy for its purchase orders; it no longer adds or edits suppliers.

**Why:** A supplier lived in four places: typed on each part, typed on each price, this register (logins only) and Order Operations' register (purchasing terms). They were matched by name, so "GQK" and "XIAMEN GQK Technology" were two suppliers, and Italiana Ferramenta was in SEK in Order Operations while its BOM price is in EUR. The Gateway defines the product and who it is bought from; Order Operations executes purchasing (decisions 0006 and 0012 there).

**Consequences:** Migration 0076. Typed names stay on the rows: on a part the name follows the register, on a price it keeps what was typed (cost history is append-only). Names typed before the register are listed on Accounts → Suppliers for an admin to link once; the typed name becomes an alias so the quote reader, AI fill and cost import link it themselves next time. `listSupplierArticles` carries `supplier_id`. New actions: `listSupplierOptions`, `addSupplier`, `listTypedSupplierNames`, `linkTypedSupplierName`, `listSupplierRegister`.

**Files changed:** `supabase/migrations/0076_supplier_register.sql`, `supabase/functions/_shared/supplier-register-core.mjs`, `supabase/functions/_shared/supplier-articles-core.mjs`, `supabase/functions/portal-api/index.ts`, `supabase/functions/portal-api/handlers/costs.ts`, `assets/supplier-picker.js`, `assets/app.js`, `assets/cost-forms.js`, `assets/cost-view.js`, `index.html`, `supplier.html`, `docs/PLANNER_MAPPINGS.md`, `tests/supplier-register.test.mjs`, `CLAUDE.md`.

---

## 2026-11-30 — One hole's position tolerance, a c/c's tolerance and a side hint at drawing level (Drawing Controls step 8); supersedes 2026-11-26 decision 3

**Decision (ziirvass, 2026-11-30, "Yes, as recommended"; DRAWING_CONTROLS §6 Q13-Q18):** 2026-11-26 decision 3 ("hole-position tolerance stays per kind — the house rule — and a per-hole ask is a refusal until it recurs") is superseded. (Q13) `override_dimension {at, kind: "pos", tol}` sets ONE hole's position tolerance at level drawing, on every position row of that hole (across, up, through the thickness); it maps 1:1 onto a rule's `measure.tol.pos`; no per-direction slot. (Q14) `override_dimension {at, kind: "cc", tol}` on either hole of a c/c pair sets the pair's tolerance; a CTQ keeps the Base `hole_position`. (Q15) Composed drawings only: on a drawing known not to be composed a `pos` tol, a `cc` tol and any `side` are refused in context, a stored one is flagged and never removed, and the engine names it in `unmatched_overrides` on a legacy render. (Q16) A side hint `side: left | right` (the side of the sheet as printed) on `kind pos_y` and `kind cc`; no column number, no `beyond`; the engine's column allocation and layout guard still run. (Q17) No relocation ("on sheet N") in step 8; revisit with step 11. (Q18) No reference flag in step 8; moved to step 10.

**Why:** The recurrence decision 3 waited for came: a per-hole position tolerance is "the first thing a hinge or connector supplier asks for" (DRAWING_CONTROLS §3), and a type rule could already set one (`tol.pos`) while a drawing could not. The reason it stayed code, that it changes the stack layout, holds no longer: the engine groups each stack row by (distance, tolerance) already, and Release refuses any overlap since step 7. Per hole rather than per row because a rule holds one `tol.pos` per hole and Promote (step 9) must carry a drawing's choice onto a rule without inventing a slot. Composed only because a legacy render is never verified row by row, so a tolerance there could print unchecked. A side and nothing finer because the engine's columns and guard are the protection; a column number would be a coordinate in another name.

**Consequences:** `OVERRIDE_KINDS` gains `pos` and `cc`; `override_dimension` gains `side`; `pos_x` / `pos_y` / `pos_t` refuse `tol` with words naming kind `pos`. The sidecar's position and c/c rows gain `tol_level` / `tol_rule` / `tol_source` (not hashed, so no existing `dl` moves), and "kept by this drawing" reads `tol_level`. The Ask maps "tighten the hinge-cup position to ±0.2" to kind `pos` and "put the c/c on the other side" to kind `cc` with a side; moving any other text, suppressing a dimension and one dimension on another sheet stay refusals. Before step 8, the engine fixed the `pos_t` outside-face leader overprint (Q11). Deploy order: engine and worker, then portal-ai, portal-cellar, portal-api (the core is `_shared/`), then the frontend (v497). Two engine rules came out of review and bind the portal: (1) where both holes of one c/c pair carry a cc tol, the later row of `overrides[]` sets the pair and the earlier is reported ("the other hole of this c/c sets its tolerance, in a later row of the overrides: one c/c prints one tolerance"); a cc ask on the middle hole of a chain addresses both its pairs (engine `cc_targets`). (2) An unmatched entry may carry `field` (`side`, `tol` or `from`) when only one field of a multi-field row did nothing; the rest of the row still draws, so the portal's Drop removes that field alone and keeps the row.

**Files changed:** `supabase/functions/_shared/drawing-spec-core.mjs`, `supabase/functions/_shared/template-rules-core.mjs`, `supabase/functions/portal-ai/handlers/drawing-spec.ts`, `assets/app.js`, `index.html`, `supplier.html`, `CLAUDE.md`, `docs/DRAWING_CONTROLS.md`, `docs/DRAWINGS_TAB_UX.md`, `docs/ROADMAP.md`, `docs/DECISIONS.md`, `tests/drawing-controls-step8.test.mjs`, `tests/drawing-spec-core.test.mjs`, `tests/drawing-dialogue.test.mjs`, `tests/drawing-honesty.test.mjs`, `tests/phase8-page.test.mjs`, `tests/drawing-progress.test.mjs`; the engine (`fusion_scripts/drawset.py`, proofs) in its own repository.

---

## 2026-12-01 — Ask on Drawing Templates is the Ask thread, guarded in millimetres and counted by a probe catch before Add (Drawing Controls step 9 = DRAWING_TEMPLATES phase 7)

**Decision (ziirvass, 2026-12-01, "Yes, as recommended"; DRAWING_CONTROLS §6 Q19-Q26):** A rule is asked for on a type's sandbox through the Ask thread of a drawing (ASK_THREAD §7), keyed `change:<sandbox id>`: one open thread per sandbox, the same transport, limits and metering, `claude-opus-4-8` for `proposeDrawingRule`. (Q19) Every length the model puts in the rule's selector, `cc.pitch` or `relation.within` must equal, within 0.05 mm, a value of a marked hole as the server read it, a figure of the engine's candidates, or a number in one of the engineer's own turns, never a reply; otherwise it is refused `not_a_hole_value`. (Q20) The census is one line per hole group with a count per part, refused above 40 lines before the model, never sampled. (Q21) The card counts the type's members; Try-on parts stand apart. (Q22) Add closes the thread `added`; a second rule is a new thread. (Q23) Add only; `set_rule` from the Ask is refused. (Q24) Promoting a drawing's `pos` / `cc` tolerance to a rule is the next small step, not step 9. (Q25) `suggestPartTypes` on haiku proposes a type or none per untyped part from its name, description and part number; nothing is assigned until the owner presses Assign. (Q26) Edge holes stay marked at their mouth on the face view. The counts before Add come from a probe catch (the proposed rule appended last), queued by the page after the answer; the answer does not wait for it. The model never picks a level or scope and never mints the rule's id. No plan cap: `ASK_LIMITS` only (portal-ai enforces none; `PLANS` is unused).

**Why:** The owner called the one-shot Ask one-way; a selector that takes four holes too many is corrected by saying so, which is the thread already built on the drawing (decision 10 (a)). A rule reaches every part of a type, so the protection must be mechanical: the guard stops the model from inventing geometry (with the candidates admitted, or the guard refuses the engine's own `ceil5` selector), and the probe gives "Takes n · m from Base default" and the overlaps net of every earlier rule, which candidate counts cannot. Try-on parts are what-ifs and must not make a member's count read short. Closing on Add keeps one standing rule per thread.

**Consequences:** Migration 0079: `drawing_spec_turns.change_id` (FK, nullable, an index), a CHECK tying it to `thread_key`, the close reason `added`; the 0074 trigger knows `change:` keys. No new table, so no `TENANT_TABLES` entry. A catch item with `request.probe_rule` is never the sandbox's own catch: `getDrawingTemplateSandbox`, the queued-catch cancel, the Save check and the page leave it out. A hand edit, a removed change, Bring up, Decide, To sandbox and the sandbox's Discard close an open thread. A Send keeps its marks first (`rule_id` null), so the Discard dialog counts them (DT live proof 12). Not built: a Threads (n) list for sandbox threads, amending a rule from the Ask, the Q24 promote, a plan cap.

**Files changed:** `supabase/migrations/0079_sandbox_ask.sql`, `supabase/functions/_shared/sandbox-ask-core.mjs`, `supabase/functions/_shared/ask-thread-core.mjs`, `supabase/functions/_shared/template-rules-core.mjs`, `supabase/functions/portal-ai/handlers/drawing-rule.ts`, `supabase/functions/portal-ai/handlers/part-type-suggest.ts`, `supabase/functions/portal-ai/handlers/ask-thread.ts`, `supabase/functions/portal-ai/index.ts`, `supabase/functions/portal-api/index.ts`, `assets/api.js`, `assets/app.js`, `assets/styles.css`, `index.html`, `supplier.html`, `CLAUDE.md`, `docs/DRAWING_TEMPLATES.md`, `docs/DRAWING_CONTROLS.md`, `docs/ASK_THREAD.md`, `docs/DRAWINGS_TAB_UX.md`, `docs/ROADMAP.md`, `docs/DECISIONS.md`, `tests/sandbox-ask-core.test.mjs`, `tests/sandbox-ask-handler.test.mjs`, `tests/sandbox-ask-api.test.mjs`, `tests/sandbox-ask-page.test.mjs`, `tests/migration-0079.test.mjs`, `tests/helpers/ask-thread-sim.mjs`, `tests/helpers/mini-dom.mjs`, and pins in `tests/drawing-progress.test.mjs`, `tests/drawing-templates-phase2-api.test.mjs`, `tests/drawing-templates-phase2-ui.test.mjs`, `tests/drawing-templates-phase5-ui.test.mjs`, `tests/migration-0078.test.mjs`.

---

## 2026-12-01 — New views come in seven steps; what the engine cannot draw is refused by name; relocation is a view that owns its feature (Drawing Controls step 11, 11a built)

**Decision (ziirvass, 2026-12-01, "as recommended"; DRAWING_CONTROLS §6 D1-D12):** (D1) Step 11 is split into 11a groundwork, 11b groove cut position, 11c y-sections and front/rear edge views, 11d panel detail and blind-hole section, 11e Q17 as owning views, 11f type views by hand and 11g type views from the Ask; iso is deferred. (D2) What the engine cannot draw is refused in code now, not only in the prompt: a front/rear (`x_*`) edge view, a `z_*` "edge" view and a section through a front/rear-edge hole. The engine fails each by name (kind `view`, exit 4, no file); the portal refuses a new one in context and flags a stored one, never removing it. 11c lifts the x refusals; z stays refused. (D6) "A section through the Ø35 cup across all 51 parts" is rescoped: in step 11 it means a section through a selected blind hole on the members of a panel type; door sheets from a type are a separate step. (D7) Q17 is answered: relocation exists only as a view on a named sheet that owns the feature, and the face then says "see sheet N / detail X"; moving a single row stays refused. (D8) Every new view kind and every type view works on composed drawings only; elsewhere it is refused in context and a stored one is flagged.

**Why:** Three traps sat under every later view: view letters could reach the datum letters P-S, views the engine could not draw crashed it (OCC errors, `ValueError`, `StopIteration`) or vanished in silence, and a front/rear-edge c/c along and across the thickness raised a `KeyError`. Fixing them first moves no proof pin, so each later sub-step stands on named failures. The cup is a door feature and doors stay on `doors_m`, so the old unlock was not reachable in step 11. A row moved on its own would be a coordinate in another name; a view that owns the feature keeps every number findable by verify. Composed only, because only composed renders are verified row by row and legacy pins are frozen (Q10).

**Consequences:** 11a (built 2026-12-01, not deployed): the engine's `VIEW_LETTERS` skip P-S in both letter loops; `Set.check_views` turns every view it cannot draw into a named failure, after the parts load and before any view is drawn; a missing `normal` is drawn as x and a `through` without `axis` matches any; the `KeyError` is gone on composed renders (`_pairs_edge` skips the front/rear axis there; legacy renders are unchanged, including the lost "c/c 8 at 1532"). The portal says the same things in its own words (`HONESTY_WORDS`, "not built yet"), flags a view listed on a face sheet, an `add_view` no sheet lists and a range knob the view's kind does not read, and the Ask's address check refuses a view, sheet or hole class not on the drawing. A stored op the engine now fails by name stops rendering where it used to render; the read-only production count of such patches waits for the owner's OK. Deploy order: the engine patch, then portal-ai, portal-cellar and portal-api (`_shared/` changed), then the frontend (v500). No migration.

**Files changed:** `supabase/functions/_shared/drawing-spec-core.mjs`, `supabase/functions/_shared/ask-thread-core.mjs`, `supabase/functions/portal-ai/handlers/drawing-spec.ts`, `supabase/functions/portal-api/index.ts`, `assets/app.js`, `index.html`, `supplier.html`, `CLAUDE.md`, `docs/DRAWING_CONTROLS.md`, `docs/ROADMAP.md`, `docs/DECISIONS.md`, `tests/drawing-controls-step11a.test.mjs`, and pins in `tests/drawing-honesty.test.mjs`, `tests/ask-thread-core.test.mjs`, `tests/drawing-progress.test.mjs`, `tests/drawing-phase6.test.mjs`, `tests/drawing-dialogue.test.mjs`; the engine (`fusion_scripts/drawset.py`, `proofs/`) in its own repository, as `engine-step11a.patch`.

---

## 2026-12-03 — A 3D cover is a Base House style key and an unnumbered page in front; the portal reads features format 2 (COVER3D C1, C2, C8)

**Decision (ziirvass, 2026-12-03, "Yes, add it"; COVER3D contract C1, C2, C8):** (C1) The 3D view of a part is one House style key on the Base, `style.cover_3d`, a closed choice `"off"` (default) | `"inside"` (the inside face, the one that carries the machining) | `"outside"`. Only the Base sets it, through `set_house_style` in a Base sandbox; a part type and a drawing's patch cannot. Canonical storage omits `"off"`, so a Base without it keeps its sha (the production flat_panel v3 stays `2dd96de4…`). A per-type face override is a later step. (C2) The cover is an unnumbered page in front: PDF page 1, with the normal title block whose sheet field reads "3D". Plan sheets keep their numbers, so `sheet` in patches, sidecars, `see sheet N`, the Ask and `set_sheet` are unchanged; "sheet n of m" counts plan sheets only; its PNG, if any, is `<set>_s3d.png`, never `_s0` or `_s1`. (C8) The portal reads the merged engine's features format 2: `FEATURES_FORMAT = 2` in `_shared/render-job-core.mjs`.

**Why:** The Rev G drawings carried hand-made Fusion viewport captures pasted onto sheet 1; the engine can draw the same view from the STEP for every family, and a Base key gives every drawing on the Base the same front page without a per-part step. Numbering the cover would have re-addressed every stored patch, sidecar row and Ask turn that names a sheet; an unnumbered page in front changes none of them, and dimensions, geometry and verification stay identical with the cover on or off (C5). Format 2 because the merged engine refuses format 1 cache rows by name (pockets would otherwise be measured from the inside face): no migration, since every cache read and the features queue filter on the format, so format 1 rows are simply not found and the next catch re-reads each part (`queueFeatureItems`).

**Consequences:** The worker needs no change: it passes the Base's `style` through as stored, and takes the sheet PNGs from drawset's `summary.artifacts.pngs`, which the engine keeps to numbered sheets, naming the cover PNG apart as `artifacts.cover_png` (the viewer files PNG *i* as sheet *i* + 1; the worker's glob fallback `<set>_s*.png` would pick up `_s3d.png` first, and is only reached when that list is empty). The worker's `pages` counts PDF pages, cover included, so the sandbox render panel counts the uploaded sheet PNGs and says "+ 3D cover" for the extra page. Ship order (ROADMAP v505): portal-ai, portal-cellar, portal-api (`_shared/` changed), then the frontend; only once that is live, the engine patches (engine-revg.patch, then engine-cover3d.patch) applied to fusion_scripts, which puts them live at once; then a catch per type sandbox to re-read features. If the order slips, both directions fail by name and nothing is drawn wrong; but each features read refused in the window holds its part back for the 10-minute retry cooldown (a STEP sent queues one by itself, so the window collects them), so the window is kept short and the re-queue catch comes 10 minutes after the engine is applied. A format refusal is not counted toward the 3-in-24-h block, since it says the engine's version and not the STEP. A Base preview reads each side's cover from what the pump asked on, because the cover is in neither the sheet PNGs nor the dimension list that its "no difference" compares. Close-up details (hinge cup, grip, groove end) are the next step.

**Files changed:** `supabase/functions/_shared/drawing-spec-core.mjs`, `supabase/functions/_shared/template-rules-core.mjs`, `supabase/functions/_shared/render-job-core.mjs`, `assets/app.js`, `index.html`, `supplier.html`, `CLAUDE.md`, `docs/DRAWING_TEMPLATES.md`, `docs/DRAWING_CONTROLS.md`, `docs/ROADMAP.md`, `docs/DECISIONS.md`, `tests/cover3d-house-style.test.mjs`, `tests/fixtures/base-flat-panel-v3.json`, and pins in `tests/drawing-templates-phase2-api.test.mjs`, `tests/drawing-templates-phase6-page.test.mjs`, `tests/drawing-progress.test.mjs`; the engine (`fusion_scripts/house_style.py`, `cover3d.py`, `drawset.py`, proofs) in its own repository, as `engine-cover3d.patch` on `engine-revg.patch`.

---

## 2026-12-03 — The 3D cover's camera matches the Rev G Fusion captures, not a true isometric (COVER3D C3)

**Decision (ziirvass, 2026-12-03, "Yes, match Rev G"; COVER3D contract C3):** The 3D cover is seen the way the Rev G Fusion captures (`_build/*_iso.png`) were: orthographic, near-frontal on the chosen face, from its left and from below. In the face view's frame (E toward the viewer, R paper right, U paper up) the direction toward the viewer is d = E·cos 15°·cos 20° − R·cos 15°·sin 20° − U·sin 15° ≈ 0.9077 E − 0.3304 R − 0.2588 U, normalised (`CAMERA_AZ_DEG = 20`, `CAMERA_EL_DEG = 15` in the engine's `cover3d.camera`, the one function that holds the convention). Image up is U seen along d, image right `ya × d`; the bottom edge of the face view is nearest the viewer; `outside` uses −E and −R, so the outside face is also seen from its left and below. It replaces the first build's true isometric, d = (E + R − U)/√3 (front, right, below). Projection stays orthographic (no perspective).

**Why:** The cover replaces the Fusion captures pasted onto Rev G sheet 1, so it should read as they did; an isometric from the right showed every part from the other side of what the workshop has seen on Rev G. The angles were fitted to the captures, and the engine's visual sweep (47 side-by-side pages, Rev G `_compare/cover3d/`) found the same side as Fusion on every door, drawer part, back panel and the BB Narrow Shelf. The top and bottom panels and the shelves were captured lying flat in Fusion, so they cannot be compared.

**Consequences:** Engine only: `cover3d.camera`, its two constants, the light, the docstrings, the camera proof (`run_style.py` `cover_camera`) and the hand-pinned `cover3d_*` PNG pins (re-pinned after two separate processes gave identical bytes); no base case, dimension list, geometry or sheet PNG pin moved, and the five suites pass. The portal is unchanged apart from these docs (it never states the camera in code). The face choice is not part of this: five parts show the other face in Fusion (Plinth S, M, L, BB Universal Plinth, Drawer Installation Panel UNIVERSAL), which is the per-type face override (ROADMAP, a later step). The light moved with the camera: the first light (from above) back-lit the bottom edge, which is now nearest the viewer, and drew it dark where Fusion draws it pale; `cover3d.light` now comes nearly along the view from a little left and below, and `DIFFUSE` is 0.85, so the left edge, the face and the bottom edge read 0.97 / 0.92 / 0.83 of full, as on the Drawer Front L capture (`cover_camera` asserts left edge > face > bottom edge > 0.8).

**Files changed:** `docs/DRAWING_TEMPLATES.md` (§5.6 "3D cover", C3), `docs/ROADMAP.md` (the per-type face override entry names the five other-face parts the sweep found), `docs/DECISIONS.md`; engine: `engine-cover3d.patch` (`cover3d.py` camera, light and `DIFFUSE`, `drawset.py` and `house_style.py` docstrings, `proofs/run_style.py`, `proofs/README.md`, `proofs/cases.json` cover pins).

---

## 2026-12-03 — A part type chooses the face its 3D cover shows; the Base alone decides whether there is a cover (FACE F1-F11)

**Decision (ziirvass, 2026-12-03, "Add the per-type face override for the plinths"):** (F1) ONE key in a part type's body, `cover_3d_face`, `"inside"` or `"outside"`; absent means the type follows the Base. It is not inside `style`, which stays the Base's alone. It only chooses the face: with the Base's `style.cover_3d` off or absent no cover is drawn whatever the type says, and the render is byte for byte as today; with the Base on, a type that says a face shows that face, and a type that says nothing shows the Base's. (F2) The key is omitted when unset, so every existing type version keeps its sha. (F3) The Base body and a drawing's patch refuse it by name ("cover_3d_face: lives in a part type, not the Base" / "… not a drawing's patch"); a value that is not text, or not one of the two, is refused ("cover_3d_face must be text" / `cover_3d_face must be "inside" or "outside"`); portal and engine use the same words. (F4) The engine's older refusal of a top-level `cover_3d` in a type stays. (F5) The caption and the summary follow the face drawn; the summary says where it came from (`face_from`: base | type). (F6) Dimensions, geometry, sidecars and plan sheets are untouched; the camera is the existing one and its existing mirror. (F7) One select in a type sandbox, **3D cover face** (As the Base · Inside face · Outside face), through the sandbox's own operations and ONE Save. (F8) A preview names the change: the effective cover of each side (Base on/off + type face) is what is compared. (F9) No migration. (F10) The engine ships first. (F11) Turning it on for the real plinth types is the owner's own Set and Save; close-up details and a face per drawing are not in this step.

**Why:** The Rev G sweep found five parts whose Fusion capture shows the other face than the engine's inside: Plinth S, M and L, BB Universal Plinth and Drawer Installation Panel UNIVERSAL. For a plinth the face worth showing is the counterbore face, which the engine calls outside. Which face tells the story is a fact of the kind of part, so it belongs on the part type, said once, and not on fifty drawings one by one; a per-drawing face would also be one more thing a drawing says of its own that a rebase must carry. Whether a drawing set has a front page at all must be the same for every drawing a supplier receives, so that stays one Base decision: a type cannot switch the cover on or off, only turn the part round. A key of its own rather than `style.cover_3d` in a type keeps the rule that `style` is Base-only (and its existing refusals) whole. Omitting the key when unset means no type version changes its fingerprint by this build, so nothing reads as changed and no drawing reads as behind.

**Consequences:** `normaliseRuleBody` now carries the key (it kept only rules, edges and edge_band, and would have dropped the face on every apply); the operation is `set_cover_face` in `RULE_OPS`, refused first in a Base sandbox and by `validateOp` in a patch. `effectiveCover(style, typeBody)` replaces `effectiveHouseCover` in the preview pump, for both sides, so a Base preview reads each row's own type: a Base face change does not show as a change on a type that says its own face. No migration and no worker change (the worker hands the type body to the engine as stored). Ship order is reversed against v505: the engine first, because an engine that does not know the key ignores it and would silently draw the Base's face; then portal-ai, portal-cellar, portal-api, then main (v506). The F2 proof is on `tools/drawing-worker/fixtures/seed_from_left_patch.json` and the empty type body, because `tests/fixtures` holds no type body. The portal refuses the operation only: a Base body registered from the Mac with the key, or a hand-written stored patch with it, is refused by the engine at render (ROADMAP, Discovered While Building).

**Files changed:** `supabase/functions/_shared/drawing-spec-core.mjs`, `supabase/functions/_shared/template-rules-core.mjs`, `supabase/functions/_shared/render-job-core.mjs` (a comment), `supabase/functions/portal-api/index.ts`, `assets/app.js`, `index.html`, `supplier.html`, `CLAUDE.md`, `docs/DRAWING_TEMPLATES.md`, `docs/DRAWING_CONTROLS.md`, `docs/ROADMAP.md`, `docs/DECISIONS.md`, `tests/cover3d-type-face.test.mjs` (new), and tests in `tests/drawing-templates-phase6-page.test.mjs`, `tests/drawing-templates-phase6-api.test.mjs`, `tests/drawing-templates-phase2-api.test.mjs`, `tests/cover3d-house-style.test.mjs`, `tests/drawing-progress.test.mjs`; the engine (`fusion_scripts/drawset.py`, proofs) in its own repository, as `engine-face.patch` on 3773707.

---

## 2026-12-03 — Storefront-only keys are decided here, next to the planner mappings (0082)

**Decision (ziirvass, 2026-12-03, decision card "Flytta beslutet till Gateway"):** Whether a storefront key builds something is one decision made in the Gateway. A key is mapped, storefront only (with a reason) or not reviewed; never mapped and storefront only at once. Order Operations, which held the mark since its item 0083 (2026-12-02), reports the keys it sees here and copies the marks back; its database trigger still strips storefront-only keys from an order line before the line is stored.

**Why:** There were two registers of the same keys. The Gateway's BOM Mapping Check did not see Order Operations' mark and listed storefront-only keys as gaps; Order Operations did not see the mappings, so a mapped key could be marked and its BOM line would disappear without a word. The Gateway already mints the keys (PLANNER-KEY-FLOW D1) and owns the mappings. Same pattern as the supplier register (0076): the Gateway owns it, Order Operations keeps a copy.

**Consequences:** Columns on `planner_catalog_entries`, no new table. The resolver leaves storefront-only keys out, so older order lines and a copy a few minutes old still resolve right. A key marked here is stripped from new order lines only after Order Operations' next copy. Order Operations' four marks on staging (`wardrobe_empty`, `Wardrobe_empty`, `drill_holes`, `Drill_holes`) arrive with its first report and are adopted once. Ship order: `supabase db push` (0082), deploy portal-api, merge this, then merge Order Operations' side and push its migration. Order Operations' open nightly key check (its PR 173) is overtaken: the BOM Mapping Check now lists keys seen in orders.

**Files changed:** `supabase/migrations/0082_storefront_only_keys.sql`, `supabase/functions/_shared/storefront-only-core.mjs`, `supabase/functions/portal-api/index.ts`, `assets/app.js`, `index.html`, `supplier.html`, `CLAUDE.md`, `docs/PLANNER_MAPPINGS.md`, `docs/DECISIONS.md`, `docs/DRAWING_CONTROLS.md` (line anchors), `tests/storefront-only-keys.test.mjs` (new), pins in `tests/drawing-progress.test.mjs`, `tests/planner-resolver.test.mjs`, `tests/storefront-keys.test.mjs`.

---

## 2026-12-05 — A family recipe per part type draws its parts; the one general template is no longer the only way

**Decision (ziirvass, 2026-12-04 "Yes, plinths first", "Yes, back panels"; 2026-12-05 "Yes, start the portal wiring"):** A part type may carry `recipe: "<name>"`. The engine then draws the type's parts with `recipes/<name>.py` on a shared kit instead of the type's rules. Three layers: the core (reads the STEP, verifies every number, stamps, releases), the kit (the shared drawing moves, the only way a recipe prints a figure), the recipe (which sheets and views exist and what is dimensioned, per family).

**Why:** The Rev G drawings were made family by family, each new rule applied from the start on the next family. A count found the general template fully follows 17 of the 163 rules the Rev G scripts follow, so its drawings lost the look the owner had arrived at. Plinths and removable back panels were ported as a trial and match Rev G in content.

**Consequences:** Off by default: a type without the key renders byte for byte as before and no proof pin moved. A recipe refuses a part it does not fit by name rather than drawing it wrong. The checks stop mistakes, not a recipe written to cheat on purpose (it runs in the engine's own process). Each further family is a recipe of its own. The Ask does not know recipes; a type has no tolerances of its own yet.

**Files changed:** `supabase/functions/_shared/drawing-spec-core.mjs`, `supabase/functions/_shared/template-rules-core.mjs`, `supabase/functions/portal-api/index.ts`, `assets/app.js`, `index.html`, `supplier.html`, `tools/drawing-worker/worker.py` (`RENDER_FILES`), `CLAUDE.md`, `docs/DRAWING_TEMPLATES.md`, `docs/ROADMAP.md`, `docs/DECISIONS.md`, `tests/type-recipe.test.mjs` (new), pins in `tests/drawing-progress.test.mjs`, `tests/cover3d-type-face.test.mjs`, `tests/drawing-templates-phase2-api.test.mjs`, `tests/drawing-templates-phase6-page.test.mjs`. Engine: fusion_scripts branch `engine/recipe-plinth`.

---

## 2026-12-05 — Order Operations learns about BOM changes from a log the database writes (0084)

**Context:** Matte's coverage audit found six BOM edits with no impact preview, and that an order line kept its resolved BOM forever: nothing told Order Operations the Gateway had changed.

**Decision:** A change log written only by AFTER triggers, read by Order Operations with a cursor through the existing service key. Each row carries the changed part's ancestors, so Order Operations can match lines that hold an assembly above it. Order Operations flags and re-resolves the open lines; a released line is flagged, never re-resolved by itself. Every BOM and key edit in the browser goes through `confirmBomChange` or `confirmKeyChange`, which show the impact panel first.

**Consequences:** No edit path can skip the log, including SQL run by hand. Order Operations sees a change within about five minutes; a Gateway that is down does not stop its sweep. The first read sets the cursor to now, so changes made before the deploy flag nothing. Low stock for retired parts is still not checked: Order Operations gets no lifecycle data.

**Files changed:** `supabase/migrations/0084_bom_change_log.sql`, `_shared/bom-change-log-core.mjs` (new), `_shared/bom-impact-core.mjs`, `_shared/bom-consistency-core.mjs`, `_shared/tenant.ts`, `portal-api/index.ts`, `portal-api/handlers/bom-impact.ts`, `portal-api/handlers/bom-consistency.ts`, `assets/app.js`, `index.html`, `supplier.html`, `CLAUDE.md`, `docs/BOM_IMPACT.md`, `docs/BOM_CONSISTENCY.md`, `docs/DRAWING_CONTROLS.md` (line anchors), tests.

---

## 2026-12-06 — Unmapped keys get a proposal each; a person approves

**Context:** Matte, 2026-12-06: "why should I sort this? … why cannot the database + AI suggest what to do?" 244 storefront keys were unmapped: older spellings, new colours (Cashmere, Chinchilla Grey), an S wire basket, and keys the storefront dropped.

**Decision:** Rules, not the AI, propose for the cases a rule can decide: an older key name maps where its current name maps; a key that differs from a mapped one only in panel colour or size gets a copy of that assembly, with every part named after the colour or size copied and renamed down the tree; a key the storefront dropped and no order held for 30 days is storefront only. The AI stays for the rest. Nothing is applied without a person ticking it, after the impact on open orders is shown, and each approval carries a fingerprint of what was shown.

**Consequences:** No migration. New parts are created active, so the resolver uses them at once; they have no supplier or cost until someone adds them, and the result lists them. A part's colour is read from its name, so a part named without its colour is shared by the copy (the white cut-out handle on a Cashmere door is right; a white part not named "White" would be wrong). The nightly agent may list but not apply.

**Files changed:** `supabase/functions/_shared/key-proposal-core.mjs` (new), `supabase/functions/portal-api/handlers/key-proposals.ts` (new), `portal-api/handlers/bom-impact.ts`, `portal-api/index.ts`, `assets/app.js`, `index.html`, `supplier.html`, `CLAUDE.md`, `docs/PLANNER_MAPPINGS.md`, `docs/ROADMAP.md`, `docs/DECISIONS.md`, `docs/DRAWING_CONTROLS.md` (line anchors), `tests/key-proposals.test.mjs` (new), pins in `tests/drawing-progress.test.mjs`, `tests/planner-resolver.test.mjs`.

---

## 2026-12-06 — Colours are not copied: unmapped colour keys wait for the variant model (phase 0)

**Context:** Matte, 2026-12-06: colour in every part and assembly name "is really messy". He approved the design "BOM variant model: colours without copied assemblies": every purchased article keeps one article number per colour, every part has a colour role (panel, handle, grip, back panel, wire, hardware), assemblies stay generic, and the resolver picks the colour per order. The proposal rules from the entry above would have created 187 colour-copied parts for 188 keys.

**Decision:** Phase 0 of the rollout. A key that differs from a mapped key only in panel colour gets the proposal **waits**: nothing is copied, it cannot be applied (the server skips it and the page cannot tick it), and a colour-named assembly made by hand is not proposed either. Size copies stay, since S, M and L remain separate assemblies.

**Consequences:** No migration, no data change. Cashmere and Chinchilla Grey keys stay unmapped until phase 2 resolves them through families and slots. `listKeyProposals` reports them as `waits`. `variantPlan` keeps its colour logic for now; phase 1 removes it with the colour-in-name reading.

**Files changed:** `supabase/functions/_shared/key-proposal-core.mjs`, `supabase/functions/portal-api/handlers/key-proposals.ts`, `assets/app.js`, `index.html`, `supplier.html`, `CLAUDE.md`, `docs/PLANNER_MAPPINGS.md`, `docs/DECISIONS.md`, `docs/DRAWING_CONTROLS.md` (line anchors), `tests/key-proposals.test.mjs`, pin in `tests/drawing-progress.test.mjs`.

---

## 2026-12-06 — Colour variant model, phase 1: register, families, family links, resolver v4

**Context:** Matte approved the design "BOM colour variant model" (https://claude.ai/artifact/TmN1HHPtKyxawiFTDwfaeF) and marked the colour sheet (https://claude.ai/artifact/Sg2T9wN89TrgPwNHGzYNhb) the same day. His decisions: S, M and L stay separate assemblies; a cutout door and a flat door are different articles; stocked per colour for now are side panels, LED shelves, loose shelves, fixed shelves, doors and drawers; RR- numbers stay random; one drawing per geometry; Silver, not Grey, in names. At 16:05: flat doors are needed for every other handle.

**Decision:** Migration 0085 adds an attribute register, attributes on every part, families with attributes, family links whose slots take their value from the key, a fixed value, a rule or the parent, base-key mappings (exact wins) and stocked variants. Resolver contract v4 reads them and holds an unbuildable combination as `missing_variant`. Additive only: no link, mapping or assembly changes, and v1–v3 answer as before. The change log (0084) also logs family links, membership and attribute changes, after the seed so the seed flags no order.

**Consequences:** White resolves as before until phase 2 converts it behind a parity check (renames to Silver, flat door articles per colour, the "No handle" door assemblies kept). Until the flat doors exist, a knob or bar door in a family link gives `missing_variant`. Order Operations may ask v4 when it is ready (phase 3); it gets nothing new until phase 2 creates families.

**Files changed:** `supabase/migrations/0085_colour_variant_model.sql` (new), `_shared/variant-core.mjs` (new), `_shared/planner-resolver-core.mjs`, `_shared/tenant.ts`, `portal-api/index.ts`, `CLAUDE.md`, `docs/PLANNER_MAPPINGS.md`, `docs/ROADMAP.md`, `docs/DECISIONS.md`, `docs/DRAWING_CONTROLS.md` (line anchors), `tests/variant-model.test.mjs` (new), pins in `tests/planner-resolver.test.mjs`, `tests/bom-entry-costs.test.mjs`, `tests/bom-structure-rules.test.mjs`.

---

## 2026-12-06 — Colour variants phase 2: White onto families behind a parity check

**Decision:** Migration 0086 renames Grey handle and grip parts to Silver, creates a White flat door per width (Matte's decision card: "Create them now"), puts door panels, door handles, drawer fronts and grips into families, and makes one generic assembly per door width and drawer size. The existing White assemblies become stocked variants of their generic, and 14 base mappings replace 76 exact ones.

**Why:** Matte, "ok push phase 2". Keeping White as stocked variants means every order line keeps its article numbers, so the change is invisible to picking and costing. A new colour then needs only articles in its family, not a copied tree.

**Consequences:** Order Operations must ask for contract v4 before 0086 runs (v3 leaves 76 keys unresolved on the new data). Every place that asked "is this key mapped?" now uses `mappingLookup`, so a base mapping counts. The BOM check shows "No article in this colour". The generic's cost view leaves out its family parts; they are costed per order. The L silver drawer set held one "Excluding Front" where the others hold two; 0086 sets it to two (Matte: "we only sell them 2 and 2. so should be 2"). The order line picks the set as one pre-assembled article, so its pick line is unchanged; the hub build and the set's cost now count two boxes.

**Files changed:** `supabase/migrations/0086_white_onto_families.sql` (new), `portal-api/handlers/variant-coverage.ts` (new), `_shared/variant-core.mjs`, `_shared/bom-impact-core.mjs`, `_shared/assembly-inputs-core.mjs`, `portal-api/index.ts` and handlers, five portal-ai handlers, `assets/app.js`, `index.html`, `supplier.html`, `CLAUDE.md`, docs, tests.

---

## 2026-12-09 — A used part is retired, never deleted; a copy starts active

**Decision:** `deleteComponent` and a BEFORE DELETE trigger on `bom_components` (0105) refuse a part that any link holds or held as a child, an active planner mapping targets, or a variant group has. A trigger on `bom_edges` (0104) refuses an open link under an inactive or replaced parent. `cloneComponentRow` (Copy an assembly, Duplicate a part) creates the copy as `active`.

**Why:** Matte's two answers to the BOM review agent's questions on the fix agent's pull requests 73 and 76: "A part may be retired, and move to some archive (which we can build later)" and "start as active". The test agent had shown that delete removed parts live assemblies and keys depended on, and that a copied assembly was inactive while holding open links.

**Consequences:** The "always inactive" rule for a duplicate (above, the duplicateComponent decision) no longer holds. The × on a used part answers BOM_RULE; the archive for retired parts is not built. An older row whose retired parent still holds an open link cannot be edited until it is closed (the BOM check's "retired assemblies that still hold links" closes them).

**Files changed:** `supabase/migrations/0104_bom_edge_refuse_retired_parent.sql`, `supabase/migrations/0105_delete_component_guard.sql` (the fix agent's 0102, renumbered), `portal-api/index.ts`, `docs/BOM_CONSISTENCY.md` §4, `docs/BOM_IMPACT.md`, `docs/DRAWING_CONTROLS.md` (line anchors).

---
