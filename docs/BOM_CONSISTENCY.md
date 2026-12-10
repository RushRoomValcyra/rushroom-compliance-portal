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

A generic and its own stocked variants are never listed together: while a variant group has one member they hold the same parts, and merging them would take the stocked variant away (2026-12-09).

## 4. Retired parts (2026-12-05)

Matte, 2026-12-05: "it is still assemblies with the old door, but with other handles inside."
Seven assemblies set to *replaced* or *inactive* still held the door through open links, so
where-used listed them, Replace everywhere offered them, and nothing said they were retired.
Their 24 links were closed by hand the same day (kept in history).

- **Retiring closes the links the part holds** (migration 0083, a trigger on
  `bom_components.lifecycle_status`), whatever sets the status: Properties, Replace everywhere
  with *retire the old part*, a script. The closed rows get `closed_reason = 'retired'`.
  Properties says so before Save.
- **Reactivating reopens them**: active or flagged again opens the set the latest retirement
  closed, as new rows, and marks the old ones `restored`. A link someone added again by hand
  meanwhile is not doubled. A link that breaks a structure rule or makes a loop stops the
  status change with the rule's message.
- **A part a live assembly holds is not retired** (Matte's go 2026-12-09, `handlers/retire-guard.ts`): setting a
  part inactive or replaced is refused while an active assembly holds it through an open link, or while it is
  the only live article for its values in a variant group that an open family link uses. Replace it everywhere
  (the links and groups ticked there do not count) or remove it first. So an order never gets a retired part
  through its holder. Retire a colour (0090) keeps its own rule.
- Older data can still have an active assembly holding a retired part: that is a BOM check finding (*Retired
  parts still in active assemblies*, with Replace everywhere). 0083 itself does not touch links that hold the part.
- The BOM check also lists *retired assemblies that still hold links* (older data), with one
  button that closes them (`closeRetiredLinks`, retired parts only).
- Replace everywhere refuses a row whose assembly is retired.
- **A used part is retired, never deleted** (Matte, 2026-12-09: "A part may be retired, and move to
  some archive (which we can build later)"). Delete is only for a part nothing ever used: no link
  holds or held it as a child, no active key points at it, no variant group has it. The server
  (`deleteComponent`) and a trigger on `bom_components` (migration 0105) both refuse with BOM_RULE.
  The archive is not built.
- **A retired part cannot hold an open link** (migration 0104, a trigger on `bom_edges`): 0083 closes
  the links when the status changes, 0104 refuses a new or changed open link under a parent that is
  already inactive or replaced.
- **A copy starts active** (Matte, 2026-12-09: "start as active"): Copy an assembly and Duplicate a
  part both make an active article (`cloneComponentRow`). Before, a copy was inactive while it held
  open links, so its keys did not resolve. This replaces "always inactive" in DECISIONS.md (PROP-033 era).

## 5. Finding every holder, whatever its name

Replace everywhere always found holders by structure (the links to the part), never by name.
What went wrong was the **names**: the rename suggestion only matched the part's current name,
exactly. Now (`findLoose`, `suggestRenameLoose` in `_shared/replace-part-core.mjs`):

- Case, spacing, punctuation (`/` or `-`), word order and bare numbers like `388` do not
  matter. Every other word of the part's name must be there, next to each other.
- The part's **earlier names** count (from `bom_component_history`), so an assembly named
  before the part was renamed still gets a suggestion.
- The ending stays: `Prepared Door S Left-Right / L Middle 388 - White - Black Knob Handle`
  becomes `Prepared S Left-Right / L Middle Door - White - Black Knob Handle`. A segment that
  repeats the one before it is dropped (`… - White - White`).
- A row whose name mentions the part under none of its names says so: it was found by what it
  holds, and its name will not follow the swap.
- The rename cascade after a Properties save (§1) uses the same loose match.

**Handle families.** The holders are grouped into families: the same contents, the old part
aside, but for at most one link swapped, added or taken away (the same door with another
handle, or none). When only some of a family are ticked, the dialog names the ones left out:
splitting a family is how the 388 / 389 doors came about.

## 6. A swap that makes a copy

On 2026-12-02 Replace turned six assemblies into exact copies of existing ones and offered to
rename them. Now the preview computes each holder's contents after the swap
(`replaceFallout`). If they equal another active assembly's, or another chosen holder's, the
row says so and offers no rename, and the proof (§7) has **Merge into …** for each, which opens
Replace everywhere with the twin chosen and *retire* ticked (§3).

## 7. Proof after a replace, and names against contents

- **Proof.** Replace everywhere ends on a summary instead of closing: the old part is in N
  active links (named), N storefront keys still reach it, N open order lines in Order
  Operations hold it (press Resolve again on them), and the copies to merge. Read from
  `previewBomImpact` after the save, so it is what the database says, not what was asked.
- **Names against contents.** The BOM check lists active *Prepared* assemblies whose name
  mentions none of the parts they hold, under any name those parts have had. When the name
  carries an earlier name of one of them, **Rename** puts in the part's name now. Otherwise
  rename it in its Properties. Only names starting with *Prepared* are checked: other
  assemblies are not named after their parts. On 2026-12-05 the check found two: *Prepared
  Wide Left/Right Door - White* (holds the M Left/Right door) and *Prepared Mid Panel - White*
  (holds the Shared (Middle) Side Panel).
- **Variant-aware names (2026-12-08).** After the colour variant model (0085-0087) the check
  flagged 26 of 47 assemblies whose names were right: *Prepared L Left/Right Door - White -
  Black Bar Handle* holds *L Left/Right Flat Door - White* (the name says the handle, not
  "Flat"), and the generic *Prepared L Left/Right Door* holds whole variant groups on purpose.
  Now (`nameSays`): a part's own attribute values (colour, door type, handle type, as code or
  register label) are left out of its name before the loose match; a plain link must still
  have its colour or finish in the assembly's name, so a *White* name holding a Cashmere
  door is flagged; a family link only needs the members' shared name. On live data 26 → 1:
  *Prepared Mid Panel - White* (holds the Shared (Middle) Side Panel), as on 2026-12-05.

**Not done:** names are not *built* from the contents (a door × handle × fittings matrix that
generates assemblies, names and keys). That is the next step if names keep drifting.

### More than ten links in one save (2026-12-09, migration 0109)

A replace that took more than ten links, with stocked variants among them, was refused with "a link changed since the
preview". The function walked the chosen links with a locking cursor, which reads ten rows at a time. Closing a generic's
link also moves the link in each stocked variant (0099), and the cursor silently skipped those rows in its later reads,
so the count never matched. `bom_replace_component()` now locks the chosen links once and walks them as a list, generics
first. Found by the test agent on a part held by 12 links; its replace scenario builds a twelve-link case of its own.

### Wrap in Prepared, conditions and retired variants (2026-12-10, migration 0110)

Found by the test agent's first scenarios for actions that had none:

- **Wrap in Prepared was refused every time.** `bom_wrap_in_prepared()` made the Prepared assembly without a
  status, so it got the column default (inactive), and since 0104 a retired part cannot hold an open link. 0110
  makes it active. With "everywhere" the function now lists the links once, generics first, and counts a link the
  0099 sync already moved as done, so a stocked variant gets the Prepared assembly once.
- **A stocked variant's link takes no condition.** `setEdgeCondition` refuses a condition when the link's parent is
  a stocked variant or a generic with stocked variants: the variant is picked whole, so the condition would never
  be read, and Make variants already refuses a generic that has one.
- **A retired variant keeps its combination.** One article per combination under a generic (0085), retired ones
  included. Make variants now says "… holds … and is retired. Set it active again" instead of offering a save the
  database refuses.
- **End to end:** keys, mappings, the resolver, picking and costing are untouched by the three fixes. A wrap moves
  links only for the part chosen; an order gets the same lines, because a Prepared assembly that is not stocked is
  opened by the resolver.
- **Checked:** the test agent on a copy of the live rows (scenarios `prepare.wrap`, `tree.condition_and_retired`,
  `variants.make`). Not run against the hosted Gateway.

### Group links, naming words and product families (2026-12-10, migration 0111)

Found by the test agent's second batch of scenarios. None of these changes a key, a mapping or an order line.

- **Removing a variant group link** (Variants page) was refused every time with `record "fam" is not assigned yet`. `variant_set_family_link()` now keeps the group's name in a plain variable. The link is closed with an end date, as before.
- **Retiring or restoring a naming word** was refused every time with `record "new" has no field "width_mm"`. The guard `fn_naming_word_immutable()` compares the size fields only for `naming_sizes`. A word is still never renamed.
- **Delete a product family** removed the family's variant group rows and offered colours with it (the foreign keys cascade). `deleteProductFamily` refuses (409) while the family holds either. A family in use is retired by status.
- **Dynamic BOM** (retired in 0088): `saveConfiguration` saved a configuration on any assembly, and `materialiseConfiguration` then made an empty retired article, because 0104 refuses its links. Both answer 410 unless the node is a `product_family`, which the type CHECK refuses.
- **setComponentCategory** answers 404 for a part that does not exist (it answered ok).

## 8. Keys that point at a retired part (2026-12-05)

An active key whose target is inactive or replaced still resolves, so new orders get the retired part. The BOM check lists them (`retiredTargets`), with Replace everywhere, which moves the keys. On 2026-12-05 there were two: `wire_basket_m_color_dark_grey` and `wire_basket_set_m_color_dark_grey`, on the inactive "M Wire Basket - Grey".

## 9. Links with a condition

`bom_edges.variant_condition` is stored, but the planner resolver does not read it: a link with a condition is always picked. The BOM check lists such links (`conditionalLinks`) so nobody relies on one. None existed on 2026-12-05.

## 10. Names built from fields (2026-12-08, migration 0093)

Matte 2026-12-08: names must be rock solid, built from fields, not matched loosely. Design:
https://claude.ai/artifact/XWPM8wN7p8PNrQXDZsCVH3. Step 1 adds the fields and the exact check; it renames
nothing and changes no BOM data.

- **A part's name** = Series code · Size · Position · Type · Item · off-standard dims · Variant, then
  " - " and the colour values in register order ("Snow White"). The default series has no code. D380 / H2100
  appear only when `module_depth_mm` / `module_height_mm` differ from the size's standard.
- **A Prepared assembly** marks its main part (`main_component_id`, one of its children). Name =
  "Prepared " + main part's words + " - " + main part's values + " - " + handle ending ("Gold Knob Handle",
  "No Handle"). A generic (holds a variant group link) leaves out the Type word, the values and the ending.
- **The lists** (`naming_series`, `naming_sizes`, `naming_terms` for Position and Type) live on
  BOM → Variants → Name lists (admins). A word is never renamed and a size never re-measured (triggers);
  a word can be retired. Item = the part's drawing template (`part_types`; `drawn` marks types that make no drawing).
- **Release state** (computed, not stored): released when a drawing of the part has a released revision; an
  undrawn part is released at first use in an active assembly; else draft. The Name fields dialog warns on a
  released part. Refusing a name change on a released part is step 4 (0097), where the rule moved into the database.
- **The BOM check** lists, for parts whose fields are filled: two parts that build the same name, missing
  fields, and names that differ from their fields (Rename, Rename all). Parts with no fields keep the loose
  check of §7. The part card's Overview shows the built name with Rename and Edit.
- **End to end:** a rename changes `bom_components.name` only. Keys, mappings and Order Ops read ids and part
  numbers, so nothing re-resolves. The change log (0084) does not log names or naming fields, so open order
  lines are not flagged; they show the old name until they are resolved again. Costing and picking unchanged.
- **Code:** `_shared/naming-core.mjs` (builder, findings, release state; tests/naming.test.mjs), portal-api
  `handlers/naming.ts` (getNamingLists, getComponentNaming, saveComponentNaming, saveNamingWord).
- **Not done:** Drawing Templates still list every part
  type, `drawn` or not.

### Step 2: the clean sheet (2026-12-09, migration 0095)

Matte 2026-12-09, "Apply as recommended" on the rename sheet (https://claude.ai/artifact/UFXrYyKyKmCQgeVMWPKHnw),
after the staging orders were wiped (Dec 8).

- **34 main parts** get Size, Position, Type and Item, and the built name. White is said Snow White (the register's
  label). Doors with the cutout say Cutout. The 388 door is "S Left/Right Cutout Door (L Middle)": the Variant word
  may now carry parentheses (CHECK widened). Part types Back panel / Side panel are said Back Panel / Side Panel.
- **56 Prepared assemblies** get their main part and the built name. The five No Handle doors get
  `handle_type: none`, so their name says it. A generic keeps a Type word that no variant group of its own picks
  (a generic drawer front stays "Cutout"), and an assembly with a part type of its own uses it as the Item
  ("Prepared L Drawer Box"): two builder rules added in naming-core.mjs.
- **hanger_s / _m / _l** point at the Rod Seat and Rod Assemblies (hanger ×1 + EURO 10.5 ×4), new mapping
  revision each. The kits are "Module Common Parts Kit - Snow White" (free names). The panel-only door
  RR-202609-H7EEGK5Z (no key, nothing holds it) is retired.
- **Resolver:** a retired stocked variant is no longer taken from the shelf (planner-resolver-core.mjs); the
  generic builds instead. Needed when the old drawer sets are retired.
- **End to end:** keys unchanged except the three hanger keys, which now bring 4 EURO 10.5 screws each to the
  order, the pick list and the cost. Every other key resolves to the same articles; names only change in display.
  No open orders on staging. The 33 panels get a part type; only Side Panel has a template, so the Middle Side
  Panel joins it at the next render and the others keep the Base.
- **Checked:** the names in 0095 against the builder (tests/assembly-names.test.mjs); 0095 run on a local
  database; every precondition (one component per suffix, main part held, words and types present, hanger
  targets, H7EEGK5Z unused) read on live before the PR.
- **Deployed** 2026-12-09 08:18 UTC by Matte (0095 live; portal-ai v96, portal-cellar v57, portal-api v299).

### Step 3: drawers follow the door pattern (2026-12-09, migration 0096)

Approved with the rename sheet (Matte 2026-12-09 07:54 UTC). Drawers are a stocked **box** and a stocked **front
with its grip**, combined at the hub, like the doors. Bottom and back are variant groups from the start, though
only Snow White exists: they will come in three colours.

| Assembly | Holds | Stage |
|---|---|---|
| Prepared L Drawer Box (generic) | Hettich side profile set ×1, bottom group ×1 and back group ×1 (fixed Snow White), panhead ×6 | hub |
| Prepared L Drawer Box - Snow White | the same, plain links; variant of the box | hub |
| Prepared L Cutout Drawer Front (generic) | front group ×1 (key colour), grip group ×1 (cutout, colour by grip_from_handle), Hospa ×3 (M ×6), Hettich front fastener set ×1 | hub |
| Prepared L Cutout Drawer Front - Snow White - Silver / White Cutout Handle | the same, plain links; variants of the front | hub |
| Prepared Left / Right Drawer Runner Panel (shared by L and M) | universal installation panel ×1, Hettich runner L or R ×2, EURO ×6 | site |
| Prepared L Drawer Set (the key's target, same id) | box ×2 and front ×2 (no stage), Left and Right runner panel ×1 (site), panel fixing screw ×8 (site) | |

- **New parts:** Drawer Side Profile Set 9255307 (alt. 9353406) €19.08, Drawer Runner - Left 9256872 (alt.
  9303780) €9.53, Right 9256873 (alt. 9303781) €9.53, Drawer Front Fastener Set 9255838 €1.36. OEM number in
  `manufacturer_part_number`, the alternative in `custom_specs.alternative_order_no`, cost EUR ex VAT, not landed.
- **The grip group** varies by handle_type and handle_colour (was grip_colour); the grips are cutout. So a front
  variant reads "… - Silver Cutout Handle" like a door.
- **Part types** Drawer Front, Drawer Back, Drawer Bottom (drawn), Drawer Box, Drawer Set (not drawn). Drawer Back and
  Drawer Bottom are their own types, since "L Bottom - Snow White" already is the carcass bottom.
- **Generic:** an assembly that holds a generic is generic too (`genericAssemblies` in naming-core.mjs), so the set
  is named "Prepared L Drawer Set", not "… - Snow White".
- **Retired** (0083 closes their links): the four COMPLETE Drawer Set variants, the two "Prepared Drawer Set
  Excluding Front" assemblies and the two purchased "Drawer Set ex Front" parts.
- **ASSUMED:** Hospa screws per front = half the old set's (L 3, M 6); bottom and back fixed Snow White (switch the
  slot to the key's colour when they come in more); box and front links on the set have no stage, so the set is
  never one pick article. The new bottom and back groups are not added to the Wardrobe product family yet: their slot
  is fixed, so a Cashmere bottom would show as missing in the grid without any key needing it.
- **End to end:** the keys drawer_set_l / _m still point at the same set ids. A key now takes 2 boxes and 2 fronts
  off the shelf (two pre-assembly articles instead of one), and on site the 2 installation panels, 4 runners (2 L,
  2 R), 12 EURO and 8 panel fixing screws. The 500 SEK purchased "Drawer Set ex Front" leaves the cost; the Hettich
  parts come in. A colour with no front yet (Cashmere) blocks the key as before. No open orders on staging. The
  grip column in the family grid moves to handle colour, so black and gold show as Not created there, as for the door
  cutout handle row.
- **Checked:** 0096 on a local copy with the live drawer rows: before, each key took the old COMPLETE set variant;
  after, the articles above, the BOM check lists no name finding, and only the six box and front variants are
  pre-assemblies. tests/drawer-restructure.test.mjs.

### Step 4: released names locked (2026-12-09, migration 0097)

Matte 2026-12-08: a released article's name never changes; changing a naming field makes a new article, and the
old one stays for stock and open orders. Matte 2026-12-09 ("Build as planned"): an assembly a storefront key maps to
counts as released.

- **The rule, in one place:** `component_is_released(id)`, a database function. Released when a drawing that
  depicts the part has a released revision. A part with no such drawing is released when an assembly that is not
  retired holds it (directly, or through a variant group it is a member of), or an active planner mapping points at
  it. Screens and handlers read it through `component_released_ids()` (`releasedIds` in handlers/naming.ts); there
  is no copy of the rule in JavaScript.
- **The lock:** a trigger on `bom_components` refuses, on a released article, a new name, a changed or emptied
  naming field, a changed Item when the name is built from fields, and a removed or changed colour attribute
  (`BOM_RULE: … is released, so its … cannot change. Use Copy and change …`). Filling an empty field and adding an
  attribute are allowed, so a released article with no fields can still get them. Drafts are free. A migration
  that must rename turns the lock off for its transaction: `SET LOCAL app.name_lock = 'off'`.
- **Copy and change:** on a released part, the Name fields dialog's Save becomes Copy and change when a naming field
  or the Item changed. `copyAndChange` builds the new name (it must be complete, differ from the old, and not be
  another active article's name), and `component_copy_and_change()` makes a new draft article: new part number,
  the same type, unit, category, attributes and open links, the changed fields, revision A, history. Drawings,
  costs, supplier data and variant membership are not copied. Replace everywhere then opens with the copy chosen,
  so holders and keys move with the usual preview and proof; the old article stays.
- **Renames:** the BOM check gives a released row Copy and change instead of Rename (Rename all covers the rest);
  a released assembly whose name misses its contents gets no Rename. The rename cascade and Replace everywhere do
  not offer to rename a released assembly, and `replaceComponentEverywhere` refuses it.
- **End to end:** nothing moves on its own. Keys, mappings, the resolver, picking and costing read ids and part
  numbers. A Copy and change only creates a draft; holders and keys move through Replace everywhere, which shows
  its impact before Save as before.
- **Checked:** 0097 on a local copy of the live rows: renaming a released part is refused, the same name and a
  draft rename pass, filling an empty field passes, changing a filled field or removing an attribute is refused,
  the bypass works, and a copy of a drawer set carries its 5 links. tests/name-lock.test.mjs.

## End to end

| | rename cascade | key finding | merge | retiring a part (0083) |
|---|---|---|---|---|
| storefront keys | unchanged | shown, fixed by editing the mapping | moved to the keeper, new revision each | unchanged: a key on a retired part is shown in the impact panel before Save, and in the BOM Mapping Check |
| Order Ops order lines | unchanged | open orders that resolved through the wrong key still hold the wrong part: press Resolve again on the order | open orders keep their resolution until resolved again | open orders keep their resolution; a new resolve of a key on the retired assembly finds no parts below it |
| BOM resolver | reads names only for display | resolves the corrected key after the fix | resolves the keeper | walks only open links, so the retired part's contents drop out |
| picking | names on pick lists follow after the next resolve | as resolver | as resolver | as resolver |
| costing | unchanged | the corrected part's cost after the next resolve | the keeper's cost; identical contents, so the same rolled-up cost | the retired assembly rolls up to nothing; nothing active holds it (else a BOM check finding) |

## Not done

- Keys other than doors have no family check. Their keys still show up in §8 when the target is retired.
- The check does not run on a schedule. It runs when Planner mappings is opened, and with
  every impact preview.
