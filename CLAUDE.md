# Rushroom Engineering & Compliance Platform — Claude Code Context

## What this is
Compliance portal for Rushroom AB's LED furniture product.
- Frontend: Netlify, https://engineeringcompliance.netlify.app (static, no build step, `netlify.toml`; cache-busted via ?v=N on the asset tags in index.html). Every pull request gets a deploy preview; `main` is production. The old github.io address forwards there.
- Backend: Three Supabase Edge Functions (Deno, --no-verify-jwt), sharing `supabase/functions/_shared/`:
  - `portal-api`    — auth, CRUD, tenants, accounts, BOM (the hot path; no heavy deps)
  - `portal-ai`     — every Anthropic action + document parsing (jszip, pdf-lib)
  - `portal-cellar` — EU CELLAR SPARQL + relation inference
- DB: Supabase Postgres (37 tables). Schema in supabase/migrations/*.sql
- AI: ALL calls use `claude-opus-4-8` via api.anthropic.com/v1/messages

## Commands I use to deploy
Deploy edge functions: supabase functions deploy portal-ai --no-verify-jwt --use-api
                       supabase functions deploy portal-cellar --no-verify-jwt --use-api
                       supabase functions deploy portal-api --no-verify-jwt --use-api
                       (heavy functions FIRST — the frontend routes to them once pushed;
                        a _shared/ change requires redeploying all three;
                        --use-api bundles server-side: without it the CLI waits on Docker,
                        which is usually not running here; from an agent add --yes)
Apply DB migration:    supabase db push --remote   (the bare command targets the local stack; from an agent add --yes)
Deploy frontend:       merge to main (Netlify publishes it; pull requests get a deploy preview)
Bump cache:            increment ?v=N on every asset tag in index.html (and supplier.html if present)

## Architecture rules — always follow these
- ALL business logic goes through an edge function. Browser never touches DB directly.
- Heavy work (AI, document parsing, CELLAR) belongs in portal-ai / portal-cellar, never portal-api.
  portal-api must not import jszip, pdf-lib or cellar-service — that is enforced by tests/routing-static.test.mjs.
- RLS is deny-all on every table. Service-role key only in edge function.
- Every new table MUST have: organization_id UUID NOT NULL FK → organizations,
  AND be added to TENANT_TABLES in _shared/tenant.ts — a table missing from that set
  passes through makeTdb unscoped, so every tenant reads every row and nothing errors.
  tests/tenant-tables.test.mjs guards this.
- Every new API action dispatches on body.action in the function that owns it.
  If it is AI or document work, add it to portal-ai and to HEAVY_ROUTES in assets/api.js.
- Schema changes = new migration file in supabase/migrations/ (never paste into SQL editor)
- AI responses MUST use JSON schema structured output (no free-form text parsing)
- Never use claude-opus-4-8 for cheap tasks (classification, metadata) — use haiku instead
- Every BOM change shows its impact end to end BEFORE it is saved (Matte, 2026-12-02): the
  storefront keys that reach the part through ANY number of assemblies, and the open orders
  in Order Operations that hold it. Use previewBomImpact + bomImpactPanel() with a change kind
  from _shared/bom-impact-core.mjs (replace, unlink, delete, inactive; add a kind for a new
  action). A key that points straight at the part is not enough: the live keys point at
  Prepared assemblies above it. docs/BOM_IMPACT.md; tests/bom-impact.test.mjs.
- The chain must stay right without hand work (Matte, 2026-12-03): renaming a part offers to
  rename the assemblies named after it (previewRenameCascade / applyRenames), and the BOM check
  on Planner mappings lists keys that miss what their family holds and identical active
  assemblies, with Merge (Replace everywhere, keys alone allowed since 0081). The impact panel
  shows the same key findings. docs/BOM_CONSISTENCY.md; tests/bom-consistency.test.mjs.
- A replace must not miss or leave anything behind (Matte, 2026-12-05): holders are found by
  what they hold, names matched loosely and under the part's earlier names; a handle family
  only partly ticked is flagged; a row that would become a copy of another assembly offers
  Merge instead of a rename; the dialog ends with a proof (old part in N links, N keys, N open
  order lines). Retiring a part closes the links it holds (0083 trigger; reactivating reopens
  them). The BOM check lists retired parts still in use and Prepared names that miss their
  contents. docs/BOM_CONSISTENCY.md §4-§7; tests/replace-guardrails.test.mjs.

## How to end a reply — always
Every reply that changes code or docs ends with a **Next steps** block: numbered commands
in dependency order, then one specific thing to verify. Never bury ordering in prose.

Deploy order is always: `supabase db push` → `supabase functions deploy portal-api
--no-verify-jwt` → `git push origin main`. Only list the steps the change actually needs.

Committed / pushed / deployed / verified are four different states. Do not conflate them,
and never describe unexercised code as working. Run `/status` to see where everything sits.

## Key files
- portal-api/index.ts       — hot-path actions (auth, CRUD, tenants, BOM)
- portal-ai/index.ts        — AI + document parsing actions
- portal-cellar/index.ts    — CELLAR actions
- _shared/                  — auth, tenancy, CORS/JSON, env+client, timing, request envelope
- portal-api/cellar-service.ts — EU CELLAR SPARQL integration
- assets/app.js             — all frontend logic (no framework, vanilla JS)
- assets/config.js          — API URL + Google OAuth client ID (no ?v= here)
- index.html                — page shell + the ?v=N cache-bust on all asset tags
- docs/SYSTEM_OVERVIEW.html — living system documentation (always update with /ship)
- docs/IDEAS.md             — raw feature ideas (Claude reads this before /build)
- docs/ROADMAP.md           — lifecycle state: Backlog → Next → Now → Built (awaiting deploy) → Shipped
                              plus "Discovered While Building" for ideas found mid-build
- docs/DECISIONS.md         — architectural decisions log (Claude appends after /ship)

## Database — 37 tables across 7 domains
Action plan: steps
Documents: documents, document_versions, uploads
Standards: standards, standard_versions
Deviation: deviation_scans, deviation_findings
Users: users
Level 2: standard_clauses, as_operates_interpretations,
         product_passports, passport_interpretation_links
CELLAR: eu_directives, directive_relations,
        product_directive_applicability, cellar_cache
Classification: classification_log
SaaS (PROP-012 IN PROGRESS): organizations, memberships,
        invitations, platform_audit, ai_usage_events
Links (PROP-011): requirement_links, document_statements
Categories (PROP-038): part_categories
Drawings (PROP-045): drawings, drawing_revisions,
        drawing_components, drawing_dimensions
Spec governance (dynamic drawings, 0068): drawing_spec_versions,
        drawing_spec_patches, drawing_spec_turns
        (docs/DYNAMIC_DRAWINGS.md; template + patch pinned on every issue;
         an iterated draft keeps its letter, STATUS_MODEL §5.2)
Drawing templates (0070-0071, docs/DRAWING_TEMPLATES.md): part_types,
        drawing_template_items (the queue: reference, features, catch),
        drawing_template_changes (a type's sandbox), drawing_template_marks,
        cad_feature_cache (raw STEP features per file + sha)
Decide and Save (0073, no new table; docs/DRAWING_TEMPLATES.md §5-§6): a type's versions live in
        drawing_spec_versions (base_version_id pins the Base; change_id, saved_by_label, coverage,
        restored_from_version_id); a preview row is a drawing_template_items row of purpose preview;
        one Save is ONE database function, drawing_template_save(); the Base is changed only on
        Drawing Templates (the Mac's flat_panel file and Promote at Template scope make no version)
Ask on Drawing Templates (0079, no new table; docs/DRAWING_TEMPLATES.md phase 7, ASK_THREAD §7):
        a sandbox's Ask turns are drawing_spec_turns rows with change_id (thread_key change:<id>,
        scope null); close reason "added" (Add) beside kept/applied/discarded/moved/legacy; a probe
        catch is a catch item with request.probe_rule, never read as the sandbox's own catch
Replace everywhere (0080, no new table): one Save is ONE database function, bom_replace_component():
        chosen links close (effective_to = today) and reopen on the new part with quantity, stage,
        condition and In-the-box kept; planner mappings get a new revision; history on every part touched
Keys-only replace (0081, no new table): bom_replace_component() also takes zero links when
        mappings are chosen, so merging an assembly nothing holds moves only its keys
Retire closes links (0083, no new table): bom_edges.closed_reason (retired / restored). Setting a
        part inactive or replaced closes the links it holds (trigger on bom_components); setting it
        active or flagged again reopens the latest closed set as new rows. Links that hold it are not touched
BOM change log (0084, one new table; docs/BOM_IMPACT.md "Orders after a change"): bom_change_log, written
        only by AFTER triggers on bom_edges, bom_components, component_routing_steps, planner_mappings and
        storefront_only; listBomChanges (service key) gives Order Operations the rows after a cursor with each
        part's ancestors, and it flags and re-resolves the open lines they touch (its item 0089)
Colour variants (0085, two new tables; docs/PLANNER_MAPPINGS.md "Contract v4"): variant_attributes,
        variant_attribute_values (the register, never renamed); bom_components.attributes (read the colour
        here, never from the name) and variant_of_id (a stocked variant); component_variant_groups.attributes;
        bom_edges.child_group_id + slot_sources (a family link, child_id null); planner_mappings.match
        exact | base (exact wins). Resolver contract v4 picks the member and blocks with missing_variant
        People read "variant group" for component_variant_groups (Matte 2026-12-07); "family" means a
        product family only. Code names (family_link_set, family_name) stay
White onto families (0086, no new table; docs/PLANNER_MAPPINGS.md "Phase 2"): generic doors and drawer sets hold
        family links; the White assemblies are their stocked variants; 14 base mappings replace 76 exact ones.
        Ask "is this key mapped?" with mappingLookup (variant-core.mjs), never an exact-key set. Order Operations
        must be on contract v4 before 0086 runs. A generic's cost roll-up leaves out its family parts
Family links and Make variants (0087, functions only; docs/PLANNER_MAPPINGS.md "Variants page, phase C"): one save is ONE
        database function: variant_set_family_link() (close the link, open the family link; or remove it) and
        variant_make_variants() (stocked variants of a generic, every combination its families make, Matte decision 4).
        Kinds family_link_set / family_link_remove / make_variants in _shared/variant-change-core.mjs, previewed per key
Product families at scale (0088, two new tables; docs/PLANNER_MAPPINGS.md "Variants at scale"): a PRODUCT FAMILY is a range
        of finished products (product_families, code never renamed, status draft/active/phasing_out/retired);
        product_family_groups (family ↔ variant group = one geometry) and product_family_offers (family × attribute value,
        planned/active/phasing_out/retired). component_variant_groups gains code, name_template, part_type_id,
        column_attribute. Screens read ONE paged function each (variant_family_list / _grid / variant_gap_list, never a
        whole-register load); "needed now" (listVariantNeeds) runs the resolver beside the page. The BOM node type
        product_family (Dynamic BOM) is retired: the type CHECK refuses it. Matte's 9 decisions 2026-12-07; Make variants
        becomes stocked combinations only (replaces decision 4 of 2026-12-06) when phase 3 builds it
Family colour actions (0089, function only; docs/PLANNER_MAPPINGS.md "Variants at scale, phase 3"): Add colour (admin),
        Create missing, Phase out (admin), kinds family_add_colour / family_create_missing / family_phase_out in
        _shared/family-change-core.mjs; one save is ONE database function, variant_family_save() (offer + new articles
        copied from the row's sibling). A cell = a row a live member has × an offered value; never a new row
Retire a colour (0090, function only; docs/PLANNER_MAPPINGS.md "Retire and stocked-only Make variants"): kind
        family_retire (admin), one database function variant_family_retire(); only from phasing_out, refused while an
        open order line or a plain-link holder has the colour; articles go inactive (0083 closes their links).
        make_variants now takes codes: stocked combinations only (Matte decision 5 of 2026-12-07)
Ready to buy (0091, functions only): an article in a variant group is ready with an OEM number
        (component_metadata.manufacturer_part_number) OR a supplier part number, and a cost (Matte 2026-12-08);
        variant_article_facts and variant_family_list read both. The screens say "Needs OEM no."
Names from fields (0093, three new tables; docs/BOM_CONSISTENCY.md §10): naming_series, naming_sizes, naming_terms
        (Position/Type words, never renamed); bom_components.name_series_id, name_size_id, name_position_id, name_type_id,
        module_depth_mm, module_height_mm, name_variant, main_component_id, supplier_description; part_types.drawn. The name
        is built in _shared/naming-core.mjs; the BOM check compares it exactly for parts whose fields are filled
Assembly names, step 2 (0095, no new table; docs/BOM_CONSISTENCY.md §10 "Step 2"): 34 main parts and 56 Prepared
        assemblies carry their fields and the built name (White is said Snow White); hanger_* keys map to the Rod Seat
        assemblies; a retired stocked variant is never picked by the resolver
Drawers as box + front (0096, no new table; docs/BOM_CONSISTENCY.md §10 "Step 3"): the drawer set holds a generic box
        (profile set, bottom and back groups, panhead) and a generic front (front and grip groups); each resolves to a
        stocked variant combined at the hub; Left/Right runner panels go on site; the grip group varies by handle_type,
        handle_colour; an assembly that holds a generic is generic (genericAssemblies); 4 Hettich parts with costs
Released names locked (0097, no new table; docs/BOM_CONSISTENCY.md §10 "Step 4"): component_is_released() is the ONE
        release rule (a released drawing; with no drawing, used in a live assembly or by an active key). A trigger
        refuses a released article's name, filled naming fields, Item (when the name is built) and colour attributes
        (BOM_RULE); filling an empty field is allowed; migrations bypass with SET LOCAL app.name_lock = 'off'.
        Copy and change = component_copy_and_change(): a new draft article with the changed fields and the same links,
        then Replace everywhere. Renames and the rename cascade skip released assemblies
Variants follow their generic (0099, no new table; docs/PLANNER_MAPPINGS.md "Stocked variants follow their generic"):
        a link saved on a generic (add, quantity, stage, order, close) is made in each active stocked variant in the same
        transaction (trigger on bom_edges; a group link picks the variant's member; bypass SET LOCAL app.variant_sync = 'off');
        a stocked variant never holds a variant group (trigger refuses). variant_sync_from_generic() = Match the generic (BOM
        check lists drift, variantDrift in bom-consistency-core.mjs). bom_replace_component() takes p_groups: the new part takes
        the old one's place in the chosen variant groups (same values on the group's attributes). Retire/restore (0083) keeps
        family links. Previews name the stocked variants that change, and orders holding them
Proposed actions for unmapped keys (no migration; docs/PLANNER_MAPPINGS.md "Proposed actions"): the rules in
        _shared/key-proposal-core.mjs propose per unmapped key: map (an older key name), copy a sibling's assembly in the
        new colour or size and map it, storefront only (dropped by the storefront, quiet 30 days), or open (the AI and a
        person). proposeKeyActions / applyKeyProposals (fingerprint per item) in portal-api; listKeyProposals (service key)
        for a nightly agent, read only. tests/key-proposals.test.mjs
BOM test agent (0100, two new tables; docs/BOM_TEST_AGENT.md): tools/bom-test-agent reads every BOM action, change kind,
        database function and trigger from the code, runs them against a THROWAWAY Gateway (never the hosted one) loaded
        with a copy of the live rows, and reports to Product BOM → Test agent while it runs (bom_test_runs, bom_test_results;
        reportBomTestRun / bomTestSnapshot with BOM_TEST_AGENT_KEY; listBomTestRuns / getBomTestRun). The three buttons start the
        workflows on main themselves with the secret BOM_AGENT_GITHUB_TOKEN (startBomAgent admin, bomAgentRuns); without it they open GitHub. Every finding says whose move closes it (Next: You / Agent / Developer, nextAction in the page; docs "What closes a finding"). A new BOM action is
        found by itself; a business rule gets a recipe in tools/bom-test-agent/scenarios.mjs in the same PR; a new BOM
        table goes into SNAPSHOT_TABLES (_shared/bom-test-core.mjs). tests/bom-test-agent.test.mjs
BOM fix agent (0101, one new table; docs/BOM_FIX_AGENT.md): tools/bom-fix-agent takes the code gaps the test agent found, lets Claude Code
        repair each in a branch of its own (at most 3 cases a run, 3 rounds a case), and the TEST AGENT decides: every gap of the case closed,
        nothing that passed fails, no new unit-test failure. Then a DRAFT pull request (bom-fix/<case>-<sha>); it never merges, deploys or
        touches data, and never edits the test agent, itself, workflows, sign-in or tenancy (guard.mjs, tests/bom-fix-agent.test.mjs).
        bom_fix_runs + reportBomFixRun (the test agent's key); getBomTestRun answers fix {review, needs_person, working}. Off switch:
        repository variable BOM_FIX_AGENT=off. All three agents start ONLY from their buttons (Matte 2026-12-09): no schedule, no start on a push, a pull request or another agent's run. A new guardrail = a rule in guard.mjs and a test in the same PR
BOM review agent (0103, one new table; docs/BOM_REVIEW_AGENT.md): tools/bom-review-agent judges the fix agent's draft pull requests: merge (server code,
        tests and docs only, small, proven again on main, a second model agrees it enforces a written rule), needs Matte (a migration, a page, a new
        rule, unsure) or reject (closed, reasons into the fix agent's next brief). Two jobs: judge (read-only, runs the pull request's code) and act
        (main's code only, checks the files again, at most one merge a run). It never deploys. bom_review_decisions + reportBomReview (the test agent's
        key), markBomReviewDeployed (admin); getBomTestRun answers review {decide, deploy} and a track on every gap (found, fix, review, merged, deployed; gapTracks). Repository variable BOM_REVIEW_AGENT=off | advise (advise reports its verdicts, touches nothing).
        A new rule = rules.mjs and a test in the same PR
Retire only what nothing live holds (no migration; docs/BOM_CONSISTENCY.md §4; handlers/retire-guard.ts): setComponentStatus and Replace
        everywhere (retire the old part) refuse while a live assembly holds the part through a link that is not being moved, or while it is the
        only live article for its values in a variant group an open family link uses. Duplicate keeps bom_components.attributes
Retire, never delete (0104-0105, no new table; docs/BOM_CONSISTENCY.md §4; Matte 2026-12-09): a part any link holds or held, an active key
        points at or a variant group has is retired, never deleted (deleteComponent + a trigger on bom_components refuse with BOM_RULE; the
        archive is not built); a retired part cannot hold an open link (trigger on bom_edges); a copy (Copy an assembly, Duplicate) starts active
Panels onto variant groups (0107-0108, no new table; docs/PLANNER_MAPPINGS.md "Panels onto variant groups"): covers, shelves, side panels,
        bottoms, LED shelves, fixed back panels and plinths are variant groups by panel_colour in the wardrobe family; their Prepared
        assemblies have a generic with the Snow White one as stocked variant. One kit article per colour (Matte 2026-12-09): the module
        and BeautyBox kits have a generic, and resolver v4 answers a Kit that holds a variant group with its kit article for the key's
        values (one pick line; none = missing_variant; never the kit's parts). A variant holds the variants of what its generic holds
        (variant_child_pick; Make variants makes the missing ones, variant_child_materialise)
Replace with more than ten links (0109, function only; docs/BOM_CONSISTENCY.md §7): bom_replace_component() locks the chosen links once and walks
        them as a list, generics first. A locking cursor fetched ten rows at a time and skipped the stocked variants' links the 0099 sync had
        already moved, so a save with more than ten links was refused ("a link changed since the preview")
Wrap in Prepared works again (0110, function only; docs/BOM_CONSISTENCY.md §7): bom_wrap_in_prepared() makes the Prepared assembly active (it got the default
        inactive, and since 0104 a retired part holds no open link, so every wrap was refused) and walks the links as a list, generics first, so a stocked
        variant gets the Prepared assembly once. setEdgeCondition refuses a condition on a stocked variant's link or its generic's; Make variants names a
        retired variant that holds the combination (set it active again) instead of offering to make it twice
Group link removal and naming words work again (0111, functions only; docs/BOM_CONSISTENCY.md §7): variant_set_family_link() refused every removal of a
        variant group link, and the naming guard refused every retire/restore of a Position/Type word (both read a record field plpgsql could not
        evaluate). deleteProductFamily refuses a family that holds variant groups or offered colours (the delete cascades; a family in use is retired by
        status). The Dynamic BOM writes saveConfiguration / materialiseConfiguration answer 410 unless the node is a product_family (none can exist)
Geometry link refused cleanly, dead cost function dropped (0112; docs/STOREFRONT_GEOMETRY.md): linkStorefrontGeometry checks that no other part holds the mesh BEFORE it
        closes the part's "not on the storefront" note (a refused link used to drop the note). compute_bom_cogs() (0007) is dropped: 0012 removed the tables it
        reads and nothing calls it
Storefront-only keys (0082, no new table; docs/PLANNER_MAPPINGS.md): planner_catalog_entries.storefront_only
        with a reason; a key is mapped OR storefront only, never both (triggers). The resolver leaves
        them out; Order Operations reports the keys it sees (reportStorefrontKeys) and copies the marks
        (listStorefrontKeys); its trigger strips them from new order lines
Family recipes (v508, no new table; docs/DRAWING_TEMPLATES.md "Recipe"): a part type's body may carry
        recipe: "<name>" (plinth, back_panel_removable, back_panel_fixed, loose_shelf_top_panel, fixed_led_shelf, bottom_panel, drawer_front, universal_plinth, edge_drilled_shelf, door, side_panel, side_panel_shared); the engine then draws the type's parts with
        recipes/<name>.py on recipe_kit.py instead of the type's rules. Set in the type sandbox, one Save.
        The Base and a drawing's patch refuse the key. A new family = the engine's recipe first, then its
        name in TYPE_RECIPE_CHOICES (_shared/drawing-spec-core.mjs)
Storefront geometry (0098, four new tables; docs/STOREFRONT_GEOMETRY.md): storefront_geometry_links (part ↔
        module mesh, or not on the storefront), storefront_geometry_nodes (the live GLBs measured by the geometry
        worker), cad_geometry_exports (STEP → GLB per released revision), storefront_geometry_decisions (approved /
        rejected, pinned to the storefront GLB's sha; sandbox approved → in_sandbox → published | withdrawn).
        Nothing here writes to the storefront: tools/geometry-worker/sandbox.py pushes a preview branch for Johan
Custom fields (PROP-040): custom_spec_fields
Standard costs (Order Operations 0077): standard_cost_versions
        (insert-only, dated; listStandardCosts v1 for Order Operations, docs/PLANNER_MAPPINGS.md)
Manufacturing (PROP-030): family_routing_steps, work_orders,
        work_order_steps, work_order_components

Fitting stage (PROP-056): bom_edges.fitting_stage (hub / site / NULL)
Revision states (2026-11-25): a drawing issue and a CAD revision are Draft → Released →
        Superseded only (docs/STATUS_MODEL.md §5.1). Since 0064 the revision row is the ONLY
        place a status or letter lives: drawings and cad_models carry current_revision_id, nothing else
Component types (PROP-058): part | raw_material | sub_assembly |
        phantom_assembly (structural only) | finished_good | spare_part | product_family

## Current state
Frontend cache version: ?v=549 (app.js, viewer.js, styles.css; bom-test-agent.js ?v=553; api.js ?v=434; bom-impact-core.mjs ?v=543; variant-core.mjs ?v=525; family-actions-core.mjs ?v=535; drawing-spec-core.mjs ?v=542, template-rules-core.mjs ?v=508; standard-costs.js ?v=491; naming-core.mjs ?v=541; storefront-geometry.js ?v=542)
Last SYSTEM_OVERVIEW audit: 2026-09-24
PROP-012 (multi-tenant SaaS): IN PROGRESS — do not break organization_id logic