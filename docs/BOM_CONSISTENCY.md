# BOM consistency: keeping the chain right without hand work

Matte, 2026-12-03: "otherwise the user has to do a hell of a job to get the whole chain
right. Better we spend time building it right from the start than panic later when we
don't understand what isn't working."

Found the same day. The 388 mm S outer door and the 389 mm L middle door are the same door,
but they were built as two parts with two families of Prepared assemblies. Three storefront
keys pointed at the wrong Prepared assembly, one of them at an M door. Assembly names had
been typed by hand, so they still carried the part's old name after the part was renamed.
Nothing showed any of this. The data was fixed by hand. These three checks keep it from
happening again.

Code: `supabase/functions/_shared/bom-consistency-core.mjs` (rules),
`portal-api/handlers/bom-consistency.ts` (actions), `assets/app.js`. Tests:
`tests/bom-consistency.test.mjs`.

## 1. A rename follows up the tree

An assembly's name is stored text, not derived from its parts. After a part's name is saved
in its Properties, `previewRenameCascade` finds every assembly above it, through any number
of levels, whose name contains the old name. If there are any, a dialog lists them with the
old name swapped for the new one, all ticked. **Rename** runs `applyRenames`, and the update
trigger writes each assembly's history. Only the names change: links, keys and orders are
not touched. If nothing above carries the old name, no dialog is shown.

## 2. Storefront keys against their family

Door keys name their door and handle: `door_left_389mm_color_white_handle_knob_color_gold`.
Each key belongs to two families: its door (`389 mm white doors`, width and colour) and,
when the key names a handle type, its handle (`gold knob handles`). A part is *expected* in
a family when at least half of the family's keys reach it, but not all of them, and when
those keys differ in the other dimension: two handle types in a door family, two widths in a
handle family. So a cut-out part, which only cut-out keys hold, is never expected of a knob
door, and a door is never expected of a handle. A key whose BOM does not reach an expected
part is a finding: "The other 580 mm white doors keys hold “M Middle Door - White”; this
key's BOM (Prepared M Left/Right Door - White - Black Knob Handle) does not."

- Families need at least three keys (`MIN_FAMILY`). With fewer, one odd key out proves nothing.
- Half, not two thirds (`EXPECTED_SHARE`): on 2026-12-03 the twelve 580 mm keys were split
  6 / 4 / 2 between the M middle door, the M outer door and the S middle door.
- Only door keys are checked. Module, interior and cover keys have no family in their names.
- The thresholds are ASSUMED (Claude), not Matte's. Too many findings means raise them.

Run against the live data on 2026-12-03 (after the 388/389 fix), the check found 7 keys: six
580 mm keys (the middle door) on outer or S doors, and one 588 mm key (the outer door) on the
middle door. No identical assemblies were left. Matte said yes to fixing them the same day: two new
assemblies (Prepared M Middle Door - White - Black / Gold Knob Handle, copied from the
Left/Right ones with the middle door) and seven keys moved, each as a new revision. No order
in Order Ops had resolved through those keys. The check then found nothing.

The findings show in two places:
- **BOM check** on Planner mappings, for every key. Fix a finding with Edit on that key's mapping.
- **The impact panel** (docs/BOM_IMPACT.md), on each key the change reaches, so a change
  is not shipped on top of a key that is already wrong.

## 3. Identical assemblies

Two active assemblies whose active links are the same (child, quantity, fitting stage,
reference flag and variant condition) are one part twice. The BOM check lists each set, with
the assembly holding the most keys first, marked *keep*. **Merge…** on another opens Replace
everywhere with the keeper already chosen and *retire the old part* ticked. That moves its
links and its keys to the keeper in one transaction (`bom_replace_component()`), and the
impact panel in the same dialog shows what it reaches.

A Prepared assembly usually sits in nothing: only keys point at it. Replace everywhere used to
refuse with no links chosen. Since migration 0081 it accepts keys alone.

## End to end

| | rename cascade | key finding | merge |
|---|---|---|---|
| storefront keys | unchanged | shown, fixed by editing the mapping | moved to the keeper, new revision each |
| Order Ops order lines | unchanged | open orders that resolved through the wrong key still hold the wrong part: press Resolve again on the order | open orders keep their resolution until resolved again |
| BOM resolver | reads names only for display | resolves the corrected key after the fix | resolves the keeper |
| picking | names on pick lists follow after the next resolve | as resolver | as resolver |
| costing | unchanged | the corrected part's cost after the next resolve | the keeper's cost; identical contents, so the same rolled-up cost |

## Not done

- Keys other than doors have no family check.
- The check does not run on a schedule. It runs when Planner mappings is opened, and with
  every impact preview.
