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
| Delete from registry | the × on a root or list row | loses the part · the key's mapping is deleted, so it stops resolving |
| Set inactive or replaced | Lifecycle status in Properties | still resolves to this part |

Replace also warns, when "Set inactive afterwards" is ticked, how many keys will still resolve to the part.

## How

- `supabase/functions/_shared/bom-impact-core.mjs`: `ancestorsOf` walks up the active edges and records, for each assembly, which of the part's own links it reaches the part through. `keysReaching` finds the mappings whose target is the part or one of those assemblies. `keyOutcome` and `ordersTouched` decide what one change does. One file for portal-api, the browser (`window.PortalBomImpact`, index.html only) and `tests/bom-impact.test.mjs`.
- `portal-api` action **`previewBomImpact`** `{ component_id }` (`handlers/bom-impact.ts`), Rushroom role only. Writes nothing.
- The orders come from Order Operations, **`POST /api/v1/bom-usage`** (its item 0086), with the part and every assembly above it, nearest first, at most 200. A stocked pre-assembly is a leaf in an order's BOM, so the part inside it never appears there by itself: that is why the whole chain is sent.
- Gateway secrets: `ORDER_OPERATIONS_URL` (already set for the surgery rules) and **`ORDER_OPERATIONS_BOM_USAGE_KEY`**, the same value as `BOM_USAGE_READ_KEY` in Order Operations' Netlify. Without them the panel says "Open orders: not checked, Order Operations is not connected yet." and the keys are still shown.

## Orders after a change

Order Operations keeps the BOM each line resolved. A change in the Gateway reaches a line only when its BOM is resolved again. The panel says so, and counts open lines with no BOM yet: they get the BOM as it is when they are resolved. Resolving the touched lines again from the Gateway is left out for now.

## Adding a BOM action

Give it a change kind in `keyOutcome` and `ordersTouched`, show `bomImpactPanel(impact, change)` in its confirmation, and add a case to `tests/bom-impact.test.mjs`. CLAUDE.md makes this a rule.
