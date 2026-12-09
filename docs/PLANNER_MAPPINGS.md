# Planner mappings (PIM-owned)

This is the PIM registry that maps a stable Website planner source key to an
existing PIM component or sub-assembly ID. It deliberately does not read a
Website cart, call Operations, create orders, or hold credentials.

## Current Website cart fields

| Source type | Cart field | Example stable keys |
| --- | --- | --- |
| module | `modules[].module` | `S`, `M`, `L` |
| interior | `modules[].interior[]` | `Drawer_600_color_2` |
| side panel | `sides.panels[]` | `side_left_color_0`, `side_middle_color_0`, `side_right_color_0` |
| feet | `sides.feet` | `Foot` |
| door | `doors[]` | Exact emitted door mesh name with `_color_#` suffix — inspect to obtain it |
| cover | `covers[]` | Exact emitted cover mesh name with `_color_#` suffix — inspect to obtain it |
| back cover | `backCovers` | `BackCover` |

The key must be the source system's stable identifier, never a display name.
Side panel names are emitted through the Website's color helper, including
`side_left_color_#`, `side_middle_color_#`, and `side_right_color_#` where `#`
is `0` through `4`. Interior, door, and cover names can carry the same suffix.
Door and cover mesh names are dynamic, so do not guess a generic key: the
inspector's exact emitted key is authoritative. The suffix is part of the
current source key. Wildcards are stored as data but are **not resolved** in
this MVP; the inspector neither creates nor resolves a wildcard.

## Saved PIM planner catalog

`planner_catalog_entries` (migration `0035`) is a tenant-scoped PIM catalog of
source keys and labels. It is separate from `planner_mappings`: catalog entries
identify available planner keys; mappings identify the PIM `target_component_id`
for one of those keys.

On a normal **Product BOM → Planner mappings** visit, PIM loads the saved catalog
and groups keys by source type. The user can select **Map this item** without
pasting anything. To seed or update the catalog, **Import/update planner keys**
opens a local paste modal that accepts one cart item containing
`{ configuration: { ... } }` or the configuration object. The browser derives
the supported exact source keys, shows a preview, and sends only derived
`source_type`, `source_key`, and `label` items to PIM.

PIM never receives the raw cart JSON or cart quantities, and it does not call
Website or Operations. Imports are Rushroom-only, bounded to 2,000 source items,
and upsert the catalog per tenant/source type/key. Multiplicity remains
cart-derived in this MVP for a future Operations resolver.

## PIM editor and API

Rushroom users open **Product BOM → Planner mappings**. They can create a
mapping, select an existing PIM component or sub-assembly, save a new revision,
and deactivate a mapping. Source type and key are immutable after creation so a
source identity cannot quietly change its meaning. The database/API retain
quantity-rule support for future advanced use, but this MVP editor always saves
identity mappings with `cart_quantity`.

Actions on `portal-api`:

- `listPlannerMappings` — latest revision per source key by default; pass
  `include_history: true` for all revisions.
- `listPlannerCatalog` — lists the authenticated tenant's saved source keys.
- `importPlannerCatalog` — Rushroom-only upsert of bounded, derived source
  keys and labels; raw cart data is rejected by the API contract.
- `savePlannerMapping` — creates a mapping or a new revision of an active
  mapping. `mapping_id` is required for an edit.
- `deactivatePlannerMapping` — stops an active mapping from being resolved.

All actions require a Rushroom session. `organization_id` is derived only from
the signed session and `planner_mappings` is tenant-scoped through `makeTdb`.

## Storefront-only keys (migration 0082)

Decided by Matte 2026-12-03. Some keys exist only for the storefront: the 3D
view, a price rule, a choice that builds nothing (`interior:wardrobe_empty`).
Each key in `planner_catalog_entries` is in one of three states:

- **mapped**: an active `planner_mappings` row points it at a BOM node;
- **storefront only**: `storefront_only` is set, with a reason, by whom and when.
  It builds nothing and never reaches an order line, a BOM, a pick list or a cost;
- **not reviewed**: neither. The BOM Mapping Check lists it under No mapping.

Never mapped and storefront only at once: a trigger on each table refuses it
(`planner_key_storefront_only`, `planner_key_mapped`). In the BOM Mapping Check,
**Storefront only…** on a No mapping row asks for the reason and marks the key
(`setStorefrontOnly`); the marked keys are listed apart, each with **Include
again**. A gap tagged **in orders** has been seen by Order Operations in an
order line or a website cart. `storefront_only_at` and `_by_name` record the
latest decision, including Include again.

The resolver leaves storefront-only keys out before resolving, so they are
neither a BOM line nor a gap; a request with nothing else answers 422.

Order Operations (its item 0083, moved here 2026-12-03) keeps the trigger that
strips storefront-only keys from an order line before the line is stored, fed
by its copy of the marks. Two service actions, with the resolver's key and seed
organization:

`reportStorefrontKeys`, `{ "action": "reportStorefrontKeys", "contract_version": 1, "keys": [...] }`,
at most 2,000 keys, each `{ source_type, source_key, first_seen_at, last_seen_at, mark }`.
A key the catalog lacks is added (label = the key); first and last seen in
orders only widen. `mark` (`{ reason, by_name, at }` or null) carries a mark
Order Operations made before 0082. It is adopted once, only for a key nobody
has decided here and that has no active mapping; afterwards it is ignored.
Answers `{ contract_version: 1, received, added, adopted }`.

`listStorefrontKeys`, `{ "action": "listStorefrontKeys", "contract_version": 1 }`,
answers every catalog key: `{ source_type, source_key, state, reason,
changed_by_name, changed_at }`, `state` being `mapped`, `storefront_only` or
`not_reviewed`.

## Proposed actions for unmapped keys

Asked for by Matte 2026-12-06: "why should I sort this? … why cannot the
database + AI suggest what to do? create new parts/assemblies, map them to
store keys". The BOM Mapping Check opens with **Proposed actions**: for every
key that is neither mapped nor storefront only, the rules in
`_shared/key-proposal-core.mjs` propose one of five things, and a person ticks
and applies.

- **map**: the key is an older name of a mapped key (`color_0` → `color_white`,
  `Left_door_` → `door_left_`, a door's `handle_color_` → `handle_cutout_color_`,
  `handle_bygel_` → `handle_bar_`), or its new colour or size already exists
  under the expected name. Map it to that assembly.
- **variant**: a mapped sibling differs in the size (S, M, L) only. Copy the
  sibling's assembly with every part named after that size copied and renamed,
  all the way down, and map the key to the copy. A part that already has the new
  name is used, not copied. The middle size is copied first. Each swapped part
  can be unticked ("kept as it is"), and the plan is worked out again. New parts
  are created **active** with their links copied (quantity, stage, condition,
  In-the-box) and listed as needing a supplier and a cost.
- **waits**: a mapped sibling differs in the panel colour (white, cashmere,
  chinchilla grey). Nothing is copied and the key cannot be applied. Since
  2026-12-06 colours come from the colour variant model (Matte approved
  "BOM variant model: colours without copied assemblies", phase 0): purchased
  articles keep one article number per colour, assemblies stay generic and the
  resolver picks the colour per order. A colour-named assembly made by hand is
  not mapped to either. From phase 2 these keys resolve through the model.
- **storefront only**: the storefront no longer emits the key, no rule matches
  it, and no order has held it for 30 days (`QUIET_DAYS`). Proposed only when
  the storefront's key list was read.
- **open**: no rule matches. The table below the proposals has the AI's
  suggestion for each (`suggestPlannerMappings`, `suggestPlannerComponent`).

**Apply** first shows the impact, end to end: the open order lines that hold
any of the keys (`previewKeyImpact` with `keys`), and the parts to be created.
`applyKeyProposals` takes at most 40 keys per call; the browser sends the left
and right keys of a door in the same turn. Each item carries the fingerprint of
the proposal that was shown. The proposals are worked out again on the server,
and an item whose proposal changed is skipped ("check again"). The fingerprint
is built from the outcome (the name of the assembly the key maps to), so a key
still matches after an earlier turn created the shared assembly. Mappings are
`cart_quantity`, labelled "Proposed actions · date · email". Nothing is undone
on a failure: each key is reported mapped, storefront only, skipped or failed.

`listKeyProposals`, `{ "action": "listKeyProposals" }` with the resolver's
service key, answers the same list (`proposals`, `new_parts`, `summary`,
`storefront`) for a nightly agent. It writes nothing: approving stays a person's.

On 2026-12-06 the rules gave, for the live data: 244 unmapped keys; map 29,
copy in a new colour or size 188 (187 new parts), storefront only 22, open 5.
None of the colour copies were applied; since phase 0 those keys are **waits**.

## Operations → PIM resolver contract (Stage 1)

`resolvePlannerBom` is a dedicated service-to-service `portal-api` action for a
future Order Operations caller. It does not accept a browser session, cart JSON,
customer data, addresses, prices, or order IDs. It is pinned to the Rushroom
organization and requires the Edge Function environment variable named
`OPERATIONS_PIM_RESOLVER_KEY` (no value is stored in this repository). The
caller sends it as standard `Authorization: Bearer <key>`; PIM compares it in
constant time. An unset key returns `503`; an invalid key returns `401`.

Developers' own machines use a second key, `OPERATIONS_PIM_RESOLVER_LOCAL_KEY`
(at least 32 characters), so staging and production keep theirs and either can
be revoked alone (2026-10-28). Every service action checks both through one
helper, `operationsServiceRefusal`, which compares every configured key.

The complete request body is:

```json
{
  "action": "resolvePlannerBom",
  "contract_version": 1,
  "include_assembly_tree": true,
  "requirements": [
    { "source_type": "module", "source_key": "M", "quantity": 2 }
  ]
}
```

Requirements are limited to 250 unique source identities and require positive,
finite numeric quantities. Duplicate identities and any unrecognised top-level
field are rejected. PIM resolves only active mappings. `cart_quantity` applies
the requested quantity; `fixed` applies the mapping's `fixed_quantity`.

Every valid response has these top-level fields. `assembly_tree` is returned only
when the caller explicitly sets `include_assembly_tree: true`, keeping existing
service consumers compatible:

```json
{
  "contract_version": 1,
  "status": "resolved | partially_resolved | needs_mapping | failed",
  "resolved_at": "ISO timestamp or null",
  "mapping_evidence": { "records": [] },
  "unresolved_requirements": [],
  "bom_entries": [],
  "assembly_tree": []
}
```

`status: "resolved"` has a non-null `resolved_at`, no
`unresolved_requirements`, and at least one `bom_entries` row.
`partially_resolved` has `resolved_at: null`, at least one returned BOM row, and
one or more missing/inactive mappings. It is an incomplete working list, not a
released pick list. `needs_mapping` means no requirement could be resolved;
`failed` is a PIM data or graph blocker, such as a missing target, cycle,
too-deep expansion, or invalid edge. Component lifecycle does not block an
explicitly active planner mapping. Each unresolved requirement carries its exact
`source_type`, `source_key`, requested `quantity`, and machine-readable reason.
Active `bom_edges` are expanded recursively with depth/expansion bounds; a leaf
target stays a leaf and entries aggregate by PIM component. The active mapping,
not the component lifecycle field, controls whether a planner key resolves.
When requested, `assembly_tree` preserves the unaggregated tree for each mapped
planner requirement. Every node carries its resolved quantity and children, so
an assembly and every nested sub-assembly remain visible alongside the flat
inventory pick list.

### Contract v2: operations and stocked pre-assemblies (2026-10-27)

Order Operations (its item 0039) asks with `"contract_version": 2`. The request
and every v1 field stay the same; `contract_version` in the answer is `2`, and:

- Every `assembly_tree` node carries `operations`: the component's own
  operations (`component_routing_steps` with no product family, migration
  0052), in step order, each
  `{ "id", "operation_type", "stage": "hub" | "site" | null, "instruction_text", "condition", "drawing": { "drawing_number", "title", "revision" } | null, "pim_component_id", "part_number", "component_name" }`.
  An empty list means nothing is done to it. `condition` says when it applies,
  in the planner's terms: `{ "face": "left" | "right", "size": "S" | "M" | "L", "interior": <planner interior code>, "contains": <item kind> }`,
  each key optional, `null` meaning always. Order Operations matches it against
  the module next to each face of the panel in the customer's configuration.
  `contains` is an item the module holds, its planner key without size and
  colour: `drawer_set`, `shelf`, `hanger`, `led_ramp`, `beautybox` or
  `removable_panel_back_full` (migration 0053). Prefer it to `interior`: one
  rule covers every preset that holds the item.
- A **stocked pre-assembly** (eligible: something fitted into it at Hub, or its
  checkbox ticked; the same rule as `listStockedAssemblies`) is not expanded.
  Its node has `"pre_assembly": true` and no children, and its `bom_entries` row
  has `"pre_assembly": true`: it is taken from the shelf as one unit. Its
  `operations` include those of every part inside it (each names its part), so
  a side panel taken from the shelf as its Prepared panel is still drilled.

A v1 request is answered exactly as before. Operations decide nothing about the
BOM: a drilled panel is the same article. Which panel needs which pattern is
worked out in `docs/hub-operations-matrix.xlsx` (face × module size × interior;
generated by `tools/build-hub-operations-matrix.py` from the planner's spec).

### Contract v3: a unit cost on each BOM entry (2026-11-29)

Order Operations (its item 0076) asks with `"contract_version": 3` and
`"cost_currency"`, the order's currency (`SEK`, `EUR`, `USD` or `PLN`). v3 is
v2 plus one field on every `bom_entries` row, so it can show an order's COGS
and keep it as it was when the BOM was resolved:

```json
"unit_cost": { "amount_minor": 983, "currency": "SEK", "kind": "actual" }
```

- What **one unit** of the entry costs, in minor units of `cost_currency`,
  as the BOM cost view computes it (`_shared/cost-math.mjs`): a part's landed
  cost (unit price × the latest rate on or before today, plus transport % and
  customs %); a stocked pre-assembly or a Kit kept as one line costs the sum of
  its children (a cost entered on it is ignored). In-the-box children are never
  followed; they are inside their parent's price.
- Each part uses its actual cost first, then its estimate. `kind` is
  `estimated` when any estimate went into the figure.
- `"unit_cost": null` when a part has no cost, or no rate for its currency or
  for `cost_currency`. It is never guessed.
- `cost_currency` is required with v3 and refused with v1 and v2 (400).
  Order Operations stores nothing else of a cost: no supplier, quote, evidence,
  transport or customs detail is sent (decided 2026-11-29, `docs/DECISIONS.md`).

Code: `_shared/bom-entry-costs-core.mjs`, called from `resolvePlannerBom` in
`portal-api` for v3 only. Tests: `tests/bom-entry-costs.test.mjs`.

### Contract v4: colour variants (2026-12-06, migration 0085)

Decided by Matte 2026-12-06 (Claude Doc "BOM colour variant model",
https://claude.ai/artifact/TmN1HHPtKyxawiFTDwfaeF). Colour stops being copied
into assemblies: an article number exists for each thing we buy or hold on a
shelf, and an assembly links to a **family** of parts. v4 is v3 (same
`cost_currency`) plus the variant model below. v1–v3 answer exactly as before:
they never read a base mapping or a family link, and a test proves v4 equals v3
for a BOM without variants.

**The register** (`variant_attributes`, `variant_attribute_values`): the
attributes a part can carry and their values. A key or value is never renamed
(trigger); a value is retired and a new one added instead.

| attribute | values |
|---|---|
| `panel_colour` | white, cashmere, chinchilla_grey |
| `handle_colour` | silver, white, black, gold |
| `grip_colour` | silver, white |
| `back_panel_colour` | light_grey |
| `wire_colour` | dark_grey |
| `hardware_finish` | silver, aluminium, white, opal, polished_steel |
| `handle_type` | cutout, knob, bar, none |
| `door_type` | cutout, flat |

**Each part's attributes** (`bom_components.attributes`, e.g.
`{"panel_colour": "white", "door_type": "cutout"}`), checked against the
register. 0085 gives the 86 parts on the colour sheet Matte marked on
2026-12-06 their values (https://claude.ai/artifact/Sg2T9wN89TrgPwNHGzYNhb).
Code reads the colour from here, never from the name.

**Families** (`component_variant_groups.attributes`): what a family varies by.
Each member's `variant_value` is set by trigger to the code of its attributes
(`door_type=cutout;panel_colour=white`), so two members never share one.

**Family links** (`bom_edges.child_group_id` + `slot_sources`, `child_id` null):
each family attribute takes its value from one source.

| source | meaning |
|---|---|
| `{"key": "color"}` | the key's colour token (`handle_type`, `handle_color` likewise) |
| `{"fixed": "polished_steel"}` | always this value |
| `{"rule": "door_type_from_handle"}` | cutout handle → cutout door; knob, bar or none → flat door |
| `{"rule": "grip_from_handle"}` | the drawer grip follows a cutout handle's colour, else silver |
| `{"parent": "panel_colour"}` | the value resolved above this link |

A link's `variant_condition` (`{"handle_type": "none"}` or a list) is now
honoured in v4, against the key's tokens and the values above.

**Base mappings** (`planner_mappings.match = 'base'`): the key without its
colour and handle tokens (`door_l_left_397mm` for
`door_l_left_397mm_color_cashmere_handle_knob_color_gold`). An exact mapping
always wins. Storefront only (0082) concerns exact keys only.

**Stocked variants** (`bom_components.variant_of_id`): an assembly built ahead
in one combination points at its generic assembly. When the generic resolves to
exactly that combination and the variant is a stocked pre-assembly, it is taken
from the shelf as one line (`variant_of`, `attributes`, `variant_code` on the
node).

**What v4 adds to the answer:**

- every `mapping_evidence.records` row and tree entry has `match`
  (`exact` | `base`); tree entries carry `key_attributes`;
- a node picked from a family has `family` and `attributes`; an assembly has
  the `attributes` and `variant_code` resolved below it;
- a combination no member holds blocks the key with reason
  **`missing_variant`**, `family_id`, `family_name`, `attributes` (and
  `missing_attributes` when a source gave nothing). It is held like a missing
  mapping: the rest of the order resolves (`partially_resolved`), and the key
  adds nothing to the pick list. A retired member is never picked.
- `unit_cost` rolls up through the members picked.

Known limits, for phase 2 and 3: a Kit holding a family link was one pick line
by part number (since 0107 a generic kit answers with its kit article per colour,
see "Panels onto variant groups"); Order Operations
matches change-log rows on exact keys only until it learns base mappings;
a stocked variant nested inside another dry walk is not substituted.

Code: `_shared/variant-core.mjs` (key parser, slot rules, codes),
`_shared/planner-resolver-core.mjs`. Tests: `tests/variant-model.test.mjs`.

### Phase 2: White onto families (2026-12-06, migration 0086)

0086 moves the White doors and drawer sets onto the model. Order Operations
must ask for contract v4 before it runs: v1-v3 ignore base mappings, and on
the new data v3 leaves 76 keys unresolved.

- **Names:** "Grey" becomes "Silver" where it is a handle or grip colour, and
  "Dark Grey" for the wire baskets. Light Grey back panels keep their name.
- **Flat doors:** one "… Flat Door - White" per door width. Knob and bar door
  assemblies hold the flat door; only the cutout handle goes into a cutout door.
- **Families:** the door panel per width (panel_colour, door_type), the door
  handle (handle_type, handle_colour), the L and M drawer front (panel_colour)
  and the drawer grip (grip_colour).
- **Generics:** one assembly per door width and drawer size, holding family
  links. A generic is never pre-assembly eligible.
- **Stocked variants:** the White assemblies become variants of their generic
  (`variant_of_id` + attributes), so every order line keeps the article numbers
  it had.
- **Mappings:** 14 base mappings (12 door bases, 2 drawer bases) replace 76
  exact ones; 47 mappings are active afterwards.
- **L silver drawer set:** it held one "L Prepared Drawer Set Excluding Front"; 0086 sets it to two, like the other sets (Matte: "we only sell them 2 and 2"). The key picks the set as one pre-assembled article, so its pick list is unchanged; the hub build and the cost count two boxes.
- **Parity:** all 109 keys that resolved before resolve to the same pick list
  with v4 after (v3 before against v4 after, on a copy of the live data).

What changed with it in the portal:

- A key is mapped when an exact mapping or a base mapping covers it
  (`mappingLookup` in `variant-core.mjs`): the BOM Mapping Check, storefront
  keys, Proposed actions and the AI suggestions all ask the same question.
- The BOM Mapping Check has a new status, **No article in this colour**
  (`missing_variant`): a base mapping covers the key, but no member of a family
  holds its combination.
- The BOM tree shows a family link as a FAMILY row with its members ("or").
- The change log and the impact preview follow family links and stocked
  variants (`plainEdges`), so a change to a member or to a White variant
  reaches the keys above it.
- A family link cannot be moved; remove it and add it under the other assembly.
- Known limit: the generic's cost roll-up leaves out its family parts; they are
  costed per order, when the member is picked.

### Variants page, phase A: read only (2026-12-06, no migration)

Product BOM → **Variants**, next to the Studio BOM link. Design: Claude Doc
"Variants settings in the Gateway: design"
(https://claude.ai/artifact/N6jcSxhjBgE336YVwuEDVj). Matte 2026-12-06: only
admins change the register; the page sits under Product BOM; the old Variant
groups card is read only now and goes when the Families tab covers it (gone
2026-12-07, see "Old Variant groups card removed" below); **Make a
variant creates every colour at once** (the warehouse is not set up yet); phase A
first.

- `listVariantModel` (portal-api, Rushroom only) returns the register, each
  family with members, the assemblies that link it and a coverage cell per
  combination of its attributes, and each generic with its stocked variants.
  Built by `_shared/variant-model-core.mjs` (pure; `tests/variants-page.test.mjs`).
- A coverage cell is the member the resolver would pick (`pickMember`), **needed**
  when a key blocks on it (`missing_variant` for a key a base mapping covers,
  from the saved catalog and the storefront's keys, storefront-only keys left
  out), or open when nobody asks for it (not sold yet, or a combination no one
  sells, like a silver knob).
- The part panel's Overview shows the part's attributes, its families with each
  sibling's values, and the generic a stocked variant belongs to
  (`listComponentVariants` now returns `component`). The old free-text create,
  join, add and remove controls are gone from the UI; their actions remain in
  portal-api, unused.
- Nothing on the page writes. Values, attributes and families are still changed
  by a migration until phase B.

### Variants page, phase B: maintain it (2026-12-06, no migration)

Matte 2026-12-06: "go for phase B". Every change on the page is one change kind
in `_shared/variant-change-core.mjs` (pure; `tests/variant-change.test.mjs`):

| kind | where | who |
|---|---|---|
| `value_add` | Attributes: Add value | admin |
| `value_update` | Attributes: Edit (label, order), Retire / Restore | admin |
| `part_attributes` | the part panel: Edit attributes | editor |
| `family_create` | Families: New family | editor |
| `family_attributes` | Families: Varies by | editor |
| `family_add_member`, `family_remove_member` | Families: Add member, Remove | editor |
| `mapping_all_colours` | Planner mappings: All colours | editor |

- **Check impact before Save.** `previewVariantChange` loads the live graph,
  applies the change in memory and resolves every live storefront key (the saved
  catalog plus the storefront's keys, storefront-only keys left out) before and
  after. It lists each key that changes: builds now, will wait for an article,
  gets other parts, or same parts in another colour. It also lists the open order
  lines in Order Operations that hold those keys (`gatherKeysImpact`).
- **A key that would get parts in another colour is a problem**, and Save stays
  off. So is any broken rule: a value that is not `^[a-z][a-z_]*$`, a duplicate,
  retiring a value an active part or a fixed slot still uses, an attribute
  value that is not in the register, a stocked variant without a unique
  combination, a member missing the family's attributes, or two members with the
  same code. Changing what a family varies by is refused while an assembly links
  it (that is phase C).
- **Save** (`saveVariantChange`) sends the preview's fingerprint; the server
  recomputes it and answers 409 if anything moved. The writes run one by one and
  are undone in reverse on a failure. A part's attributes are written to
  `bom_component_history` ("Attributes: a → b"). All colours supersedes the exact
  mapping with a base mapping at the next revision ("All colours (Variants page)").
  The 0085 triggers still enforce the register and the family rules underneath.
- Family links and stocked variants (Make a variant) are still made in a
  migration until phase C.

### Variants page, phase C: build with it (2026-12-07, migration 0087)

Matte 2026-12-07: "build phase C". Three more change kinds in
`_shared/variant-change-core.mjs` (`tests/variant-build.test.mjs`), previewed
like every phase B change (every live key before and after, open orders, a
fingerprint the save must match). Each save is ONE database function in
0087, so it is one transaction:

| kind | where | function |
|---|---|---|
| `family_link_set` | BOM editor: **fam** on a part link, **Edit** on a FAMILY row; part panel: **Link a family** | `variant_set_family_link()` |
| `family_link_remove` | BOM editor: **×** on a FAMILY row | `variant_set_family_link()` with no family |
| `make_variants` | part panel of a generic: **Make variants** | `variant_make_variants()` |

- **A family link** names, per attribute of the family, where the value comes
  from: the key (`color`, `handle_type`, `handle_color`), always one value, a rule
  (`door_type_from_handle`, `grip_from_handle`) or the assembly above. The old
  link closes (kept in history) and the family link opens in its place, with the
  same quantity, stage, sort order and In-the-box unless changed. Refused: a
  source the family does not have, a retired or unknown value, a second
  unconditional link to the same family, a member that sits above the assembly
  (a loop). The 0085 slot trigger checks the same underneath.
- **Make variants** (Matte, decision 4: every colour at once; replaced on 2026-12-07 by stocked
  combinations only, see *Retire and stocked-only Make variants* below) tries every value
  of the key tokens the generic's family links read (and the parent attributes
  they name), resolves each link with the resolver's own rules, and keeps one
  entry per distinct combination. A combination with no family member waits and
  is listed; nothing is made for it. Each missing combination becomes a
  sub-assembly with a new RR- number, `variant_of_id` = the generic, its
  attributes and `is_stocked`, holding a copy of the generic's links with each
  family resolved to its member. The preview lists the keys that then take it
  from the shelf. Refused for a generic with a conditional link, or holding a
  child that varies too (a stocked variant holds fixed parts only).
- On today's data every generic (5 doors, 2 drawer sets) already has a variant
  for each combination it can make (6 per door, 2 per drawer set), so Make
  variants says "Nothing to make" until a Cashmere or Chinchilla Grey member is
  added to a family.
- **Not done:** warehouse places from Order Operations beside existing variants.

## Operations → PIM article lookup (contract v1)

Order Operations' receiving identifies each delivered article by its article number (its `docs/integrations/gateway-article-lookup.md` is the same contract seen from the caller). `lookupArticle` uses the same endpoint, key and boundary as the resolver above: `POST` to `portal-api` with `Authorization: Bearer <key>` checked against `OPERATIONS_PIM_RESOLVER_KEY`; it does not accept a browser session, and it always looks in the seed Rushroom organization.

Request, with no other keys:

```json
{ "action": "lookupArticle", "contract_version": 1, "article_number": "RR-LED-30W" }
```

- The article number is matched exactly, ignoring case and surrounding spaces.
- Product families (dynamic BOMs) and phantom assemblies are not articles and are never returned.

Answers, status 200:

```json
{ "contract_version": 1, "status": "found",
  "article": { "pim_component_id": "<bom_components.id>", "article_number": "RR-LED-30W", "name": "LED strip 30 W", "unit": "ea" } }
```

```json
{ "contract_version": 1, "status": "not_found" }
```

- `article_number` is the spelling stored here, `name` falls back to the article number when empty, and `unit` falls back to `ea` when `unit_of_measure` is empty.
- 400 for any other request shape, 401 for a wrong key, 503 when the key is not configured, 409 when two components share the number in different case, 502 when the data cannot be read.
- The matching rules live in `supabase/functions/_shared/article-lookup-core.mjs` and are tested by `tests/article-lookup.test.mjs`.

## Panels onto variant groups (2026-12-09, migration 0107)

Matte 2026-12-09 ("yes. do it."): covers, shelves, side panels and modules were
White only, so a Chinchilla Grey or Cashmere key for them had no mapping and no
way to get one. They now follow the wardrobe's colour like doors and drawers.

- **28 variant groups**, one per panel geometry (`panel_colour`), each with its
  Snow White article, in the product family VALCYRA Wardrobe: the S/M/L shelf,
  bottom, LED shelf, fixed back panel and plinth, the three side panels, the L
  fixed shelf, the two BeautyBox panels and the seven cover panels. **Variants →
  Create missing** makes the articles in the other colours; the migration makes
  none.
- **16 Prepared assemblies got a generic above them** (shelf, side panel, LED
  shelf, fixed back panel, plinth, L fixed shelf): the same links, the panel
  through its variant group with the colour from the key. The Snow White assembly
  is its stocked variant and keeps its number, its links and the keys that point
  straight at it (`led_ramp_*`, `removable_panel_back_full_*`: those keys carry
  no wardrobe colour and are not moved).
- **One kit article per colour** (Matte 2026-12-09). Each of the four module
  kits (S, M, L, BeautyBox) got a generic above it. The Snow White kit is the
  generic's kit article and keeps its number, name and links. **Contract v4: a
  Kit that holds a variant group answers with the kit article for the key's
  values, one pick line; with no such article the key waits
  (`missing_variant`, naming the kit). A kit is never opened into its parts.**
  A Kit with no variant group is one pick line as before.
- **A variant holds the variants of what its generic holds** (migration 0108).
  A kit holds Prepared assemblies that are generic themselves, so a kit article
  holds their variant in the same colour. The BOM check, the sync and Match the
  generic compare on that rule. **Make variants on a kit makes the kit article
  and, where missing, the Prepared assemblies in that colour, in one save.** It
  refuses while a panel has no article in the colour (Create missing first). A
  variant has its generic's type: a Kit's variant is a Kit and is not marked
  stocked.
- **Each cover panel has an assembly of one link** (its variant group), because
  a mapping points at a component, never at a group. It is an assembly, not a
  Kit, so the panel itself lands on the order.
- **17 base mappings** replace the 17 exact White keys: `cover_top`,
  `cover_bottom` (cover and interior), `cover_side_left/right`,
  `cover_depth_left/right`, `shelf_s/m/l`, `side_left/middle/right`,
  `module_s/m/l`, `beautybox`.

Run on a copy of the live rows (2026-12-09): all 119 keys that resolved before
resolve to the same pick lines, the four module keys included. A grey or
cashmere key for a cover, shelf or side panel is `missing_variant` until Create
missing has run for the colour (40 articles each), and then lands as the
generic's parts, since no Prepared assembly is stocked in that colour yet. A
grey or cashmere module key waits for its kit article: Make variants on the
four kits, both colours ticked. After those steps 123 of 129 keys resolve; the
rest are the two wire basket S keys and four storefront-only keys.

Assumed, to confirm: every panel with a colour follows the wardrobe's colour,
the fixed back panel and the BeautyBox panels included; hardware (shelf inserts,
the door switch seat) stays as it is.

Tests: `tests/variant-model.test.mjs` (the kit rule), `tests/variant-build.test.mjs`
(a child that varies), the test agent's `resolver.generic_kit`.

## Stocked variants follow their generic

Matte 2026-12-09, after a review of the BOM tree row actions: an edit made on a generic
never reached its stocked variants, and orders resolve to the stocked variants (they are
taken off the shelf whole). Migration 0099:

- **One save, generic and variants.** A trigger on `bom_edges` makes every link change on
  a generic in each active stocked variant (`variant_of_id`), in the same transaction:
  a new link, quantity, stage, In the box, order, close. A family link on the generic
  becomes the variant's own member (`variant_pick_member`, the member whose values match
  the variant's attributes); no member that fits refuses the save. A retired generic, or
  one with no active variants, is left alone. Migrations bypass it with
  `SET LOCAL app.variant_sync = 'off'`.
- **A stocked variant holds parts, never a variant group.** The guard trigger refuses it;
  the tree does not offer "Pick from a variant group" on a stocked variant's rows.
- **Drift.** `variantDrift()` (`_shared/bom-consistency-core.mjs`) compares each active
  stocked variant with its generic: missing, extra, another part, quantity, stage, In the
  box, no member. The BOM check lists them, and **Match the generic** runs
  `variant_sync_from_generic()` after the impact preview (orders that hold the variant).
  Live on 2026-12-09: the 6 door variants have the mounting plate unset where the generic
  says Site.
- **Replace everywhere and variant groups.** The preview lists the variant groups the old
  part is a member of; ticked, the new part takes its place (`bom_replace_component(...,
  p_groups)`), only when it has the same values on the group's attributes and is not a
  member already. A stocked variant's row is swapped with its generic's.
- **Retire and restore (0083)** now reopen family links too.
- **Impact.** A change on a generic's link names the stocked variants that change with
  it, and the open orders holding them.

## Operations → PIM supplier article list (contract v1)

Order Operations' purchase order form offers the articles bought from the supplier chosen on the order, so nobody types article numbers from memory (its `docs/integrations/gateway-article-lookup.md` describes the caller's side). Same endpoint, key and boundary as `lookupArticle`.

Request, with no other keys:

```json
{ "action": "listSupplierArticles", "contract_version": 1 }
```

Answer, status 200: every article that names at least one supplier, sorted by article number.

```json
{ "contract_version": 1,
  "articles": [
    { "pim_component_id": "<bom_components.id>", "article_number": "RR-202609-EHA3V7FH", "name": "Adjustable Legs - Rekord TECH", "unit": "pcs",
      "suppliers": [
        { "supplier_id": "<suppliers.id or null>", "name": "Italiana Ferramenta s.r.l.", "preferred": false, "supplier_article_number": null,
          "price": { "amount": 0.76, "currency": "EUR", "kind": "actual" } } ] } ] }
```

- A supplier counts when it is the part's preferred supplier (`component_metadata.preferred_supplier_name`, with `supplier_part_number` as `supplier_article_number`) or the supplier of a price on file (`component_costs.supplier_name`). The two are one entry when their names match ignoring case; the preferred supplier is listed first.
- `price` is the actual price when there is one, otherwise the estimate, as entered (unit cost before transport and customs), or null.
- `supplier_id` is the supplier in the Gateway's register (0076) when the part or price points at one, or its typed name matches a register name or alias; its `name` is then the register's. A supplier typed before the register and not linked yet has `supplier_id` null and its name as typed. Order Operations matches by `supplier_id` first and by name only for those; nothing about its orders is sent here.
- Product families, phantom assemblies and components without an article number are never listed.
- 400 for any other request shape, 401 for a wrong key, 503 when the key is not configured, 502 when the data cannot be read.
- The rules live in `supabase/functions/_shared/supplier-articles-core.mjs` and are tested by `tests/supplier-articles.test.mjs`.

## Operations → PIM supplier register (contract v1)

The Gateway keeps the one supplier register (0076, decided 2026-11-26): who each supplier is, how it takes orders and its terms. Parts and prices point at it. Order Operations reads it, keeps a copy for its purchase orders and never edits it. Same endpoint, key and boundary as `lookupArticle`.

Request, with no other keys:

```json
{ "action": "listSupplierRegister", "contract_version": 1 }
```

Answer, status 200: every supplier, active or not, sorted by name.

```json
{ "contract_version": 1,
  "suppliers": [
    { "id": "<suppliers.id>", "name": "Italiana Ferramenta s.r.l.", "active": true,
      "org_number": null, "country": "IT", "currency": "EUR",
      "ordering_method": "email", "order_email": "orders@example.it", "web_shop_url": null,
      "contact_name": null, "contact_email": null, "phone": null,
      "lead_time_days": 21, "payment_terms_days": 30, "notes": null } ] }
```

- `ordering_method` is `email`, `web_shop`, `other` or null (not set). When it is `email` there is an `order_email`; when `web_shop` a `web_shop_url`.
- `currency` and `country` may be null until someone fills them in.
- 400 for any other request shape, 401 for a wrong key, 503 when the key is not configured, 502 when the data cannot be read.
- The rules live in `supabase/functions/_shared/supplier-register-core.mjs` and are tested by `tests/supplier-register.test.mjs`.

## Operations → PIM pre-assemblies (contract v1)

Order Operations builds eligible components ahead of orders (its item 0018). Two service actions, with the same endpoint, key and boundary as `lookupArticle`:

`listStockedAssemblies`, request `{ "action": "listStockedAssemblies", "contract_version": 1 }`, answers every component eligible for pre-assembly: something is fitted into it at the Hub (a real link with `fitting_stage = 'hub'`), or its card's checkbox is ticked (`is_stocked = true`). Parts count as well as assemblies; Kits, Dynamic BOMs and replaced components never do. How many to hold on hand is not kept here; Order Operations owns it (its decision 0012):

```json
{ "contract_version": 1, "assemblies": [
  { "pim_component_id": "<id>", "article_number": "RR-DOOR-L", "name": "Door left, handle fitted", "unit": "ea" } ] }
```

`resolveAssemblyInputs`, request `{ "action": "resolveAssemblyInputs", "contract_version": 1, "article_number": "RR-DOOR-L" }`, answers what **one unit** is made of:

```json
{ "contract_version": 1, "status": "resolved",
  "assembly": { "pim_component_id": "<id>", "article_number": "RR-DOOR-L", "name": "Door left, handle fitted", "unit": "ea" },
  "inputs": [ { "pim_component_id": "<id>", "article_number": "RR-HANDLE", "name": "Handle", "unit": "ea", "quantity": 1 } ] }
```

- Real BOM links only (no "In the box", none ended), expanded until a part or another eligible component, which is taken from the shelf as one unit. Kits (phantom assemblies) are expanded to their parts. Quantities are summed per component.
- `{ "contract_version": 1, "status": "not_found" }` for an unknown article number; 422 when it is a Kit or Dynamic BOM, has no inputs, or its BOM cannot be expanded (cycle, too deep); 409 when two components share the number.
- The eligibility rule and the expansion live in `supabase/functions/_shared/assembly-inputs-core.mjs` and is tested by `tests/assembly-inputs.test.mjs`.

## Operations → standard cost of delivery and installation (contract v1)

Order Operations' item 0077 (its decision 0019: what things should cost lives here). One service action, with the same endpoint, key and boundary as `lookupArticle`.

`listStandardCosts`, request `{ "action": "listStandardCosts", "contract_version": 1 }`, answers every version of the seed organisation, sorted by `valid_from` ascending, at most one per currency and date:

```json
{ "contract_version": 1, "versions": [
  { "id": "<uuid>", "currency": "SEK", "valid_from": "2026-01-01",
    "installer_hourly_rate_minor": 70000, "installers_per_team": 2, "team_day_hours": 8,
    "installations_per_team_day": 2, "delivery_installation_per_order_minor": 560000 } ] }
```

- A version is in force from `valid_from` until the next version of the same currency. Amounts are excl. VAT, in minor units.
- `delivery_installation_per_order_minor` = round(rate × installers × hours ÷ installations), half up.
- Any other key, or a `contract_version` other than 1, gets 400 with `{ "error": string }`.
- Versions are kept in `standard_cost_versions` (migration 0077), insert-only. The platform owner (an admin of the seed organisation) adds one on the BOM toolbar's **Standard costs**, from tomorrow (Europe/Stockholm) or later and after the latest version of its currency; a version in force is never edited.
- The rules live in `supabase/functions/_shared/standard-costs-core.mjs`, tested by `tests/standard-costs.test.mjs`.

## Version and release metadata

Every edit creates a new row with a higher `mapping_revision`, `supersedes_id`,
`release_label`, timestamp, and creator. The prior revision is retained but no
longer active. Deactivation retains the row with an explicit timestamp and
actor. A future authenticated Operations → PIM resolver should consume only
active latest mappings, then resolve `target_component_id` in its own tenant.

### Old Variant groups card removed (2026-12-07, no migration)

Matte 2026-12-07: "remove the old variants group card". Every PROP-035 group was
already a family with registered attributes (9 groups, 22 members, checked live),
so the Families tab covers them all.

- portal-api: `createVariantGroup`, `listVariantGroups`, `deleteVariantGroup`,
  `addVariantMember` and `removeVariantMember` are removed. They wrote a free-text
  value the resolver never reads, and skipped the impact preview. Families now change
  only through `previewVariantChange` / `saveVariantChange`.
- The part Overview's Variants section no longer falls back to the free-text
  `variant_attribute`; it shows the family's registered attributes.
- The `variant_attribute` column stays (the variant change core still fills it), so
  no migration. `listComponentVariants` stays: the Overview section reads it.
- `tests/variants-page.test.mjs` fails if an action or the fallback comes back. v521.

### "Variant group", not "family" (2026-12-07, no migration)

Matte 2026-12-07: "A family is a PRODUCT FAMILY. That means a common group of products that has the
same expression and or features. What we are looking at is for me a GROUP. Which can have members."
Approved by Matte ("yes").

- Everything a person reads now says **variant group**: the Variants page (tab, New variant group,
  intro, summary), the part card, the BOM editor (the GROUP badge, the `group` button, Link a variant
  group), the impact and save messages from `variant-change-core.mjs`, `variant-core.mjs` and
  `variant-edit.ts`, the BOM Mapping Check, the AI BOM review's labels and prompt (variant groups
  of same-pattern names), and the BOM check's key groups.
- **"Family" is kept for product families** (the `product_family` component type and Dynamic BOM).
- Tables, columns, change kinds and JSON fields keep their names (`component_variant_groups`,
  `family_link_set`, `family_name` …), so no data changes and Order Operations' contract is the same.
- The Variants page intro no longer says links "are made in a migration until phase C".
- `tests/variants-page.test.mjs` fails if the old words come back. v525.


### Variants at scale: product families (2026-12-07, migration 0088)

Matte 2026-12-07: "UI/UX must be prepared for SCALE" (about 100 product families, about 1,000
geometries, about 10 colours: some 10,000 articles). Design: https://claude.ai/artifact/NC1hM4AHeC6J2JwX4RjMmq.
Matte approved all nine recommendations ("Approve, start phases 1 and 2"). This is phases 1 and 2:
the data and the read-only screens. Nothing here changes a link, a mapping, an article's attributes
or the resolver.

**Data (0088).**
- `product_families` is reused for a range of finished products. The test rows Model A and Model B
  (with their member, routing step and work order) are deleted, by name. Each family gains `code`
  (a slug of the name, never renamed: trigger), `status` (draft, active, phasing_out, retired),
  `sort_order` and `updated_at`.
- `product_family_groups`: which variant groups (one geometry each) belong to a family.
- `product_family_offers`: which attribute values (colours) a family offers, as planned, active,
  phasing_out or retired. A trigger keeps family, group, offer and value in one organisation.
- `component_variant_groups` gains `code` (never renamed), `name_template` (for generated names in
  phase 3), `part_type_id` and `column_attribute` (the attribute the family grid uses as columns;
  a trigger checks it is one of the group's attributes).
- Indexes for search (trigram on name and part number), attributes (GIN) and the joins.
- Seed: one family per organisation that has groups, **VALCYRA Wardrobe** (`wardrobe`, active), with
  every group linked, every value a live member carries offered as active, and Cashmere and
  Chinchilla Grey offered as planned.
- The BOM node type `product_family` (Dynamic BOM) is retired: the type CHECK no longer accepts it,
  and the migration stops if any component still has it (none live).

**Reads.** One database function per screen, paged and counted in SQL, closed to the browser roles:
`variant_family_list` (50 a page, 200 at most), `variant_family_grid` (one family: offers,
geometries, members with supplier-number and cost flags), `variant_gap_list` (100 a page, 500 at
most) and `variant_article_facts`. portal-api actions, Rushroom only: `listProductFamilyPage`,
`getProductFamilyGrid`, `listVariantGaps`, and `listVariantNeeds`, which runs the resolver (contract
v4) over the keys a base mapping covers and returns the combinations a live key waits for, per
group and per family. It is the slow part, so the page asks for it beside the list, not before.

Measured on a local copy: live data gives the same `bom_components`, members and groups before
and after 0088 (md5), 9 geometries and 14 offers (12 active, 2 planned) in VALCYRA Wardrobe, and
20 articles in the gaps list (all 20 without a supplier article number, 5 without cost). On a copy
grown to 18,216 components: family list 35–57 ms, one family's grid 6 ms, gaps list 7–172 ms.

**Screens (BOM → Variants).**
- **Product families** (first tab): search, status, "only families with gaps", 50 a page. Columns:
  geometries, colours (offered + planned), articles, no supplier no., no cost, needed now.
- **The family grid**: one table per column attribute (panels by panel colour, handles by handle
  colour); a row per geometry, split by its other attributes; a column per offered value. A cell is
  the article (green: ready; amber: no supplier no. or no cost; dimmed: retired), "Needed now" (red,
  a live key waits for it), "Planned" or "—". 200 rows, then "Show more". A cell opens the part in
  a new tab (`?part=`).
- **Gaps** (replaces Coverage): articles in a variant group without a supplier article number or a
  cost, 100 a page, with search.
- **Variant groups** and **Attributes** are as before; they load the whole variant model only when
  opened.

**Not built (phase 3 onwards).** Adding a colour to a family, Create missing, Phase out, Retire,
generated names, the supplier import. Valid combinations per row: today a row lists the
combinations its members have, so a column a geometry should never have (a knob in silver, say)
shows "—", not a rule. Phase 3 needs a rule for which combinations a geometry may have.

**Impact.** Storefront keys and planner mappings: none (no mapping or link touched; parity checked).
Order lines and the resolver: none (the resolver reads none of the new columns or tables). Picking
and costing: none. Order Operations: no contract change.

### Variants at scale, phase 3: Add colour, Create missing, Phase out (2026-12-07, migration 0089)

Matte 2026-12-07 ("go"). Three actions on the family grid, each previewed over every live key with
the resolver (contract v4) and the open orders, and saved by one database function,
`variant_family_save` (0089), so an action is one transaction. The save recomputes the preview and
refuses a different fingerprint (409), as every Variants change does.

| Action | Who | What it saves |
|---|---|---|
| **Add colour** (button above the grid) | admins (decision 8) | the family offers the value as planned or offered, and, unless unticked, the missing articles in it |
| **Create missing** (button, and one per column head) | anyone at Rushroom | one new article per empty cell of an offered or planned value |
| **Phase out** (× on an offer chip) | admins | the offer becomes phasing out; nothing else |

**Which cells a geometry has (the open question from phase 2).** A row is a combination of the
geometry's other attributes that a live member already has; a cell is that row in a value the family
offers (planned or active). So Cashmere on a door panel that comes as cutout and flat makes a cutout
and a flat Cashmere door, and a geometry never gets a row nobody made. A value no geometry of the
family varies by is refused ("No geometry in … varies by Hardware finish").

**A new article** is a copy of its row's sibling (`template_id`, the lowest part number in the row):
description, type, make or buy, unit, category, part type and stocking are copied; attributes are the
sibling's with the new value; lifecycle active, revision A, a new RR- number, member of the
geometry's variant group, and a note naming the family and the sibling. No supplier article number
and no cost: it lands on the Gaps tab. Its name: the geometry's `name_template` (`{panel_colour}` →
the value's label) when set; otherwise the sibling's name with its colour swapped, by label or by the
value in words ("M Left/Right Door - White" → "M Left/Right Door - Cashmere"); otherwise the base
before " - " and the new label.

**The database checks again** (a stale or hand-made call cannot break the rules): the geometry is in
the family, the sibling is a live member, only attributes the geometry varies by differ, every value
is offered (planned or active), the 0085 triggers (register, one member per combination). No link,
mapping or existing article changes; nothing is deleted.

**Wrong colour check.** A part linked on its own keeps the colour it was given (Matte 2026-12-06:
drawer back and bottom stay white), so `wrongColours` only reports a part a variant group picks by
that role. Before, a Cashmere drawer set was refused for its white back and bottom.

**Measured on live data (Dec 7, read only; storefront Cashmere and Chinchilla keys made from the
White ones, since the Gateway's key list holds White only):** Create missing for Cashmere plans 12
articles (5 door panels × cutout and flat, L and M drawer fronts), 76 keys go from waiting to
building, none blocks, none changes parts or colour, 311 unchanged. 0089 on a copy of live data
made the same 12 articles with these names and attributes, refused a second run (one member per
combination), an attribute the geometry does not vary by, an empty save and a value phased out.

**Impact, end to end.**
- *Storefront keys / planner mappings*: no mapping changes. Keys in the new colour that waited
  (`missing_variant`) build once the articles exist; the preview lists each with the articles it gets.
  Phase out changes no key: the preview lists the keys that still build the colour, and the storefront
  must stop selling it (valcyra-site `spec/panelfarger.json`, `sold: false`).
- *Order lines*: open lines hold White today; none changes. New articles reach Order Operations through
  `bom_change_log` like any component; a line that waited on a Cashmere key re-resolves there.
- *Resolver*: unchanged code; it picks the new member by its attributes (contract v4).
- *Picking*: the new articles are not stocked and have no bin, so a Cashmere order picks the door panel
  as a bought article until the warehouse is set up.
- *Costing*: no cost until one is entered; the roll-up counts them as zero and the Gaps tab lists them.

**Later, not built:** choosing single cells on screen (the server already takes `cells`), the supplier
import. Retire and stocked-only Make variants are built, see below.

### Retire and stocked-only Make variants (2026-12-07, migration 0090)

Matte's decisions 5 and 7 of 2026-12-07.

**Retire** (admins, kind `family_retire`, button on a phased-out colour chip in the family grid). One
Save is ONE database function, `variant_family_retire()`:
- Allowed only from *phasing out* (an active colour is refused: phase it out first, so the storefront
  stops selling it). A retired colour cannot be added back yet.
- The articles that go inactive: live members of the family's variant groups in the colour, and live
  stocked variants in the colour whose generic links one of those groups. An article another product
  family still sells in the colour (planned, active or phasing out) stays live and is listed as kept.
- Refused while a live assembly outside the list holds an article by a plain link (replace it there
  first), and while Order Operations has an open line holding an article or a key in the colour. If
  Order Operations cannot answer, Retire is refused too. The order check runs in portal-api on preview
  and on Save; the function checks the rest again.
- Setting the articles inactive fires 0083: the links they hold close with `closed_reason` retired.
  History is written by 0009; `bom_change_log` (0084) carries every row to Order Operations.

**Make variants, stocked only** (kind `make_variants` now needs `codes`): the dialog lists every
combination the generic makes, and the person ticks the ones the warehouse stocks. Nothing is made
without a tick. Colours come from the product family's offers (planned or active) when a family uses the
group; otherwise from the register.

End-to-end impact:
- *Storefront keys and mappings*: Retire changes no mapping. Every key in the colour that built before
  now waits (`missing_variant`); the preview lists them. Make variants changes no key: base mappings
  already resolve, a stocked variant only gives a combination a fixed article number.
- *Order lines*: Retire is refused while any open line holds the colour, so no open line changes. Lines
  created later for a key in the colour block at intake. Make variants changes no open line.
- *Resolver*: no code change. Inactive members are not picked; stocked variants are picked as before.
- *Picking*: retired articles leave the pick lists for new orders only. Stocked variants are picked as
  one article once the warehouse has a bin for them.
- *Costing*: retired articles drop out of the roll-up of live assemblies; their cost rows stay. A new
  stocked variant has no cost of its own; it rolls up from its links.

Checked on a copy of live data (local Postgres, 0089 and 0090 applied): an active colour, a wrong
colour and a plain-link holder are refused; with the holders replaced, retiring White (after phase
out) set 46 articles inactive and closed 152 links they hold; a second retire is refused; the browser
roles cannot call the function. Today retiring White would be refused: 6 assemblies hold White doors
by a plain link.

### The redesigned pages (2026-12-07, v530, no migration)

Matte called the first family grid unacceptable (stacked tab rows, mixed chips with ×, RR numbers in
every cell, Create missing on every column). The pages were redrawn from his approved mockup
(https://claude.ai/artifact/B8vd86Jai6sQooaDRnYj5G). Only the screens changed: every button opens the
same preview and saves through the same database function as before.

- **Navigation.** A breadcrumb (Product BOM › Variants › Product families › family) replaces the
  Variants sub-tab row. Variant groups, Attributes and Articles that need work (the old Gaps tab) sit
  under More. The page last open is remembered (`paneSubTab.variants`, same ids as the old tabs).
- **Product families.** Find a family, Needs work / Active / Draft / All, 25 per page. Needs work is
  `gaps_only`. The Needs work column fills "N needed now" from the resolver after the page is drawn.
  New product family creates a draft (`createProductFamily`): no parts, no colours, nothing reaches a
  key or an order. "Choices" counts every attribute's offers, not panel colours only (the list
  function does not split them).
- **A family.** One primary button, Add a colour (admins). Four numbers: parts made in the sold
  colour; articles to create for the colour with most empty cells (Create them); articles without a
  supplier number (Show them switches the grid to Needs work); storefront keys waiting for a missing
  article (from the resolver; keys, not orders). What this family sells is one row per attribute; a
  choice with an action is a button with a menu: Phase out, Retire (from phasing out), Create the
  missing articles. There is no × anywhere.
- **The grid.** One column attribute at a time (Columns select), rows are geometries with their other
  attributes in words ("with handle cutout", "flat"), Needs work | All parts, Find a part. A cell
  says Ready, Needs supplier no., Needs cost, Not created (or "Not created · N keys waiting" once the
  resolver answers) or Retired; a cell with an article opens it in a new tab. Columns of a value no
  offer sells only show articles that exist; their empty cells are not work.
- Tests: `tests/variant-families.test.mjs` pins the wiring and the words.


### What to fix, for people and agents (2026-12-08, v535, no migration)

Matte 2026-12-08: "I want this to be ACTION oriented, i.e. the user or Agents need to act on
something that is breaking the end to end process", and the same day: remove all filler text
from the Variants screens.

- The family page's four numbers are gone ("parts made in Snow White" and the rest). In their
  place, **To fix**: one row per thing that breaks a step, the step it breaks, and the button
  that fixes it. Nothing is listed when nothing breaks.

  | kind | when | step it breaks | fix |
  |---|---|---|---|
  | `keys_waiting` | a live storefront key resolves to no article in a colour | orders of those keys can't be built | Create them (`family_create_missing`) |
  | `missing` | a **planned** colour has no article for a part | the colour can't go live | Create them |
  | `no_oem` | a live article has no OEM or supplier part no. | purchasing | the articles, Show in the grid |
  | `no_cost` | a live article has no cost | costing | the articles, Show in the grid |

  A colour in use with an empty cell that no key asks for (a cutout handle in black) is not
  listed: nothing breaks.
- The rules are `_shared/family-actions-core.mjs` (`familyGrids`, `familyActions`), the same
  file for the page (`window.PortalFamilyActions`) and portal-api.
- **`listFamilyActions`** `{ family_id?, limit?, offset? }` → `{ families: [{ family, items }],
  total, keys_checked, storefront_ok }`. Signed in (Rushroom), or with Order Operations' service
  key for an agent. Without `family_id`: a page of the families that are not retired, keeping
  those with something to fix. Read only.
- The resolver check shows its state: "Checking which storefront keys can't resolve…", or that
  it failed with Try again (30 s limit), instead of a bare "…".
- Wording: no sales words ("Sold" → "In use", "What this family sells" → "Colours and options").
  The family description is not shown and not asked for. Dialog intros, hints and footers on the
  Variants screens are removed or cut to the consequence; the families list drops the Parts column.
