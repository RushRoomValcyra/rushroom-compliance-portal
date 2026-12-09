# The end-to-end impact of a BOM change

Matte, 2026-12-02: "if we change something in BOM functionality, we have to always review the mapping keys etc. The impact must always be understood end to end."

That afternoon Replace everywhere swapped a door in six assemblies. The dialog listed the storefront keys that point straight at the door, and there were none. The live keys point at the Prepared doors one level up, so six keys changed and nothing on screen said so. Nor could anything say which open orders held the door.

## What is shown

Before Save, every BOM change shows one panel, **Impact, end to end**:

- **Storefront keys.** Every active planner mapping whose BOM reaches the part, directly or through any number of assemblies, with the chain (`Module L → Prepared Door … → the door`) and what the key's BOM gets after the change.
- **Open orders.** The open order lines in Order Operations whose selected BOM holds the part or any assembly above it, with a link to each order, what the line holds and what happens to it.

| Change | Where | Key outcomes |
|---|---|---|
| Replace everywhere | the dialog, after choosing the replacement | gets the new part · partly · still uses the old part · moves (a direct key ticked) |
| Remove from assembly (unlink) | the × on a child row | loses the part · has fewer · (others are not shown) |
| Delete from registry | the × on a root or list row | Only a part nothing ever used (2026-12-09, migration 0105). A part an assembly holds or held, an active key points at, or a variant group has is refused with BOM_RULE: it is retired instead |
| Set inactive or replaced | Lifecycle status in Properties | still resolves to this part |
| Add a part (2026-12-05) | Add child, on the assembly that gains it | gets the part. Shown before the link is saved; a part created in the same dialog is new, so nothing holds it yet |
| Quantity | the quantity cell | quantity changes |
| Fitting stage | the stage cell | fitting stage changes |
| Move to another assembly | drag or Move | two panels: the old assembly loses the part, the new one gains it |
| Pre-assembly on / off | the stocked toggle | picked as one pre-assembly · picked as its loose parts |
| A key's mapping | Assign / Remove on a part card, Save / Deactivate / Activate in Planner mappings, Storefront only | starts resolving · moves to a new part · stops resolving. Shows what the key points at today and the open orders that hold it |

Add, quantity, stage and pre-assembly change what an assembly holds, so every key and order line that reaches the assembly is touched (`ASSEMBLY_KINDS`). A key's mapping is previewed with **`previewKeyImpact`** `{ source_type, source_key }`; Order Operations finds the lines with `source_keys` on `/api/v1/bom-usage` (its item 0089).

Not shown: AI suggestions saved as inactive (they change nothing), and creating a mapping for a key that has none from the gap list (no order line holds a BOM from it yet).

Replace also warns, when "Set inactive afterwards" is ticked, how many keys will still resolve to the part.

## How

- `supabase/functions/_shared/bom-impact-core.mjs`: `ancestorsOf` walks up the active edges and records, for each assembly, which of the part's own links it reaches the part through. `keysReaching` finds the mappings whose target is the part or one of those assemblies. `keyOutcome` and `ordersTouched` decide what one change does. One file for portal-api, the browser (`window.PortalBomImpact`, index.html only) and `tests/bom-impact.test.mjs`.
- `portal-api` action **`previewBomImpact`** `{ component_id }` (`handlers/bom-impact.ts`), Rushroom role only. Writes nothing.
- The orders come from Order Operations, **`POST /api/v1/bom-usage`** (its item 0086), with the part and every assembly above it, nearest first, at most 200. A stocked pre-assembly is a leaf in an order's BOM, so the part inside it never appears there by itself: that is why the whole chain is sent.
- Gateway secrets: `ORDER_OPERATIONS_URL` (already set for the surgery rules) and **`ORDER_OPERATIONS_BOM_USAGE_KEY`**, the same value as `BOM_USAGE_READ_KEY` in Order Operations' Netlify. Without them the panel says "Open orders: not checked, Order Operations is not connected yet." and the keys are still shown.

## Orders after a change

Order Operations keeps the BOM each line resolved. Since 2026-12-05 (migration 0084, Order Operations item 0089) it also follows the change:

- Every change to `bom_edges`, `bom_components` (name, lifecycle, type, stocked), `component_routing_steps`, `planner_mappings` and a key's storefront-only mark writes a row to **`bom_change_log`** (AFTER triggers). Nothing writes it by hand.
- **`listBomChanges`** `{ after_id, limit }` (service key, like `resolvePlannerBom`) returns the rows after a cursor, each with the changed part's assemblies above it, nearest first.
- Order Operations reads it every 5 minutes, flags the open lines whose BOM holds a touched part or key, and resolves them again on its next sweep. A line that is already released is flagged but not resolved again by itself: staff choose "Resolve again after release". Picking shows what to put back in stock.

The panel's "after" text says this (`ORDERS_AFTER` in app.js).

## Adding a BOM action

Give it a change kind in `keyOutcome` and `ordersTouched` (and in `ASSEMBLY_KINDS` when it changes what an assembly holds), confirm with `confirmBomChange` (a part) or `confirmKeyChange` (a key) so the panel is shown, show `bomImpactPanel(impact, change)` in its confirmation, and add a case to `tests/bom-impact.test.mjs`. CLAUDE.md makes this a rule.
