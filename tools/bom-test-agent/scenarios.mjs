// Scenario recipes: what a person does on the BOM screens, played through the
// real API, with what should happen written next to where the rule comes from.
// A new action without a recipe still gets the generic checks (probes.mjs) and
// is listed as "no scenario yet" in the report, so nothing is silently skipped.
//
// A recipe picks its parts from the data by shape (a generic with stocked
// variants, a part two assemblies hold …), never by id, so it keeps working as
// the BOM grows.
import { openLinks } from "./harness.mjs";

const ORG = (t) => `organization_id='${t.org}'`;
const n = (x) => Number(x);

// ---- Pickers ----------------------------------------------------------------------
/** A plain, not stocked assembly an active exact key points at. */
function plainKeyedAssembly(t, extra = "") {
  return t.one(`select c.id, c.name, m.source_type, m.source_key, m.id as mapping_id from planner_mappings m join bom_components c on c.id=m.target_component_id
    where m.${ORG(t)} and m.is_active and m.match='exact' and c.lifecycle_status='active' and c.type='sub_assembly' and not coalesce(c.is_stocked,false) and c.variant_of_id is null
      and not exists (select 1 from bom_components v where v.variant_of_id=c.id)
      and not exists (select 1 from bom_edges e where e.parent_id=c.id and e.effective_to is null and e.child_group_id is not null)
      and (select count(*) from bom_edges e where e.parent_id=c.id and e.effective_to is null) >= 2 ${extra}
    order by c.name limit 1`);
}
/** A generic whose active stocked variants all match it today. */
async function cleanGeneric(t) {
  const check = (await t.api("checkBomConsistency")).json || {};
  const drifting = new Set((check.variant_drift || []).map((d) => d.generic?.id));
  const rows = t.sql(`select g.id, g.name, (select count(*) from bom_components v where v.variant_of_id=g.id and v.lifecycle_status='active')::int as variants
    from bom_components g where g.${ORG(t)} and g.lifecycle_status='active' and exists (select 1 from bom_components v where v.variant_of_id=g.id and v.lifecycle_status='active') order by 3 desc, g.name`);
  return rows.find((r) => !drifting.has(r.id)) || null;
}
const variantsOf = (t, g) => t.sql(`select id, name from bom_components where variant_of_id='${g}' and lifecycle_status='active' order by name`);
async function newPart(t, name, type = "part") {
  const cat = t.one(`select id from part_categories where ${ORG(t)} order by name limit 1`);
  const body = { name, type, make_or_buy: type === "part" ? "purchased" : "assembled", force_create: true, ...(type === "part" ? { category_id: cat?.id } : {}) };
  const j = await t.must("addComponent", body, `A new ${type} is saved`);
  return { id: j.id, part_number: j.part_number, name };
}
const linkTo = (t, parent, child) => t.one(`select id, quantity::float as quantity, fitting_stage, effective_to, closed_reason from bom_edges where parent_id='${parent}' and child_id='${child}' and effective_to is null`);
const logAfter = (t, id) => t.sql(`select kind, component_id, source_key from bom_change_log where id > ${id} order by id`);
const logTop = (t) => n(t.one("select coalesce(max(id),0) as id from bom_change_log").id);

export const SCENARIOS = [
  // =============================== Product BOM tree ===============================
  {
    id: "tree.add_link", group: "BOM tree", title: "Add a part under an assembly a key points at",
    covers: ["addComponent", "addBomEdge", "getBom", "listBomChanges", "previewBomImpact"], source: "portal-api addBomEdge; migration 0084 (change log); docs/BOM_IMPACT.md",
    async run(t) {
      const a = plainKeyedAssembly(t); if (!a) t.skip("no plain assembly with an exact key in the data");
      const before = await t.resolve(a.source_type, a.source_key);
      const top = logTop(t);
      const cursor = (await t.svc("listBomChanges", { contract_version: 1, after_id: null })).json;
      const p = await newPart(t, "TEST AGENT bracket");
      const imp = await t.api("previewBomImpact", { component_id: a.id, change: { kind: "add" } });
      t.expect("The impact preview for the assembly names the key that reaches it", `keys include ${a.source_key}`, imp.status === 200 && JSON.stringify(imp.json).includes(a.source_key), `${imp.status} ${JSON.stringify(imp.json).slice(0, 200)}`, { action: "previewBomImpact", source: "CLAUDE.md: every BOM change shows its impact end to end" });
      await t.must("addBomEdge", { parent_id: a.id, child_id: p.id, quantity: 2 }, "The link is saved");
      const e = linkTo(t, a.id, p.id);
      t.expect("The assembly holds the new part with quantity 2", "one open link, quantity 2", !!e && e.quantity === 2, e);
      const log = logAfter(t, top);
      t.expect("The change log has a row for the link", "a bom_change_log row naming the assembly or the part", log.some((r) => r.component_id === a.id || r.component_id === p.id), log, { source: "migration 0084" });
      const after = await t.resolve(a.source_type, a.source_key);
      t.expect(`An order for ${a.source_key} now gets the new part`, `resolver lists 2 × ${p.part_number}`, after.lines.some((l) => l.startsWith("2 × " + p.part_number)), after.lines, { source: "docs/PLANNER_MAPPINGS.md resolver", severity: "critical" });
      t.allowKeys((d) => d.added.every((l) => l.includes(p.part_number)) && !d.removed.length, "the new part reaches these keys");
      const ch = await t.svc("listBomChanges", { contract_version: 1, after_id: cursor?.next_after_id ?? cursor?.after_id ?? top });
      t.expect("Order Operations is told which parts changed", "listBomChanges answers rows after the cursor, with the assembly among the touched parts", ch.status === 200 && JSON.stringify(ch.json).includes(a.id), `${ch.status} ${JSON.stringify(ch.json).slice(0, 220)}`, { action: "listBomChanges", source: "docs/BOM_IMPACT.md, Orders after a change" });
      // The same part twice, and a loop.
      await t.refused("addBomEdge", { parent_id: a.id, child_id: a.id, quantity: 1 }, "An assembly cannot hold itself", { because: "cycle" });
      const up = t.one(`select parent_id from bom_edges where child_id='${a.id}' and effective_to is null limit 1`);
      if (up) await t.refused("addBomEdge", { parent_id: a.id, child_id: up.parent_id, quantity: 1 }, "An assembly cannot hold the assembly that holds it", { because: "cycle" });
      await t.refused("addBomEdge", { parent_id: a.id, child_id: p.id, quantity: 0 }, "Quantity 0 is refused");
      await t.refused("addBomEdge", { parent_id: a.id, child_id: p.id, quantity: -1 }, "A negative quantity is refused");
      const dup = await t.api("addBomEdge", { parent_id: a.id, child_id: p.id, quantity: 1 });
      const open = t.sql(`select id from bom_edges where parent_id='${a.id}' and child_id='${p.id}' and effective_to is null`);
      t.expect("Adding the same part again does not make a second open link", "refused, or still one open link", open.length === 1, `${dup.status} ${JSON.stringify(dup.json).slice(0, 120)}; ${open.length} open links`, { severity: "medium", fix: "Refuse a second open link between the same two parts, or add to the quantity." });
    },
  },
  {
    id: "tree.quantity_stage", group: "BOM tree", title: "Change quantity and fitted stage on a row",
    covers: ["setEdgeQuantity", "setEdgeFittingStage", "getDirectChildren"], source: "portal-api setEdgeQuantity / setEdgeFittingStage; PROP-056",
    async run(t) {
      const a = plainKeyedAssembly(t); if (!a) t.skip("no plain assembly with an exact key");
      const row = t.one(`select e.id, e.quantity::float as quantity, c.part_number, c.name from bom_edges e join bom_components c on c.id=e.child_id where e.parent_id='${a.id}' and e.effective_to is null and c.type='part' and c.lifecycle_status='active' order by e.sort_order limit 1`);
      if (!row) t.skip("the assembly holds no part");
      const before = await t.resolve(a.source_type, a.source_key);
      const want = row.quantity + 3;
      await t.must("setEdgeQuantity", { edge_id: row.id, quantity: want }, "The quantity is saved");
      const open = t.sql(`select quantity::float as quantity from bom_edges where parent_id='${a.id}' and child_id=(select child_id from bom_edges where id='${row.id}') and effective_to is null`);
      t.expect("The row has the new quantity, once", `one open link, quantity ${want}`, open.length === 1 && open[0].quantity === want, open);
      const after = await t.resolve(a.source_type, a.source_key);
      const was = before.lines.find((l) => l.includes(row.part_number)); const is = after.lines.find((l) => l.includes(row.part_number));
      t.expect(`An order for ${a.source_key} gets the new quantity`, "the part's quantity in the resolver goes up by 3", !!was && !!is && n(is.split(" × ")[0]) === n(was.split(" × ")[0]) + 3, { was, is }, { severity: "critical", source: "docs/PLANNER_MAPPINGS.md resolver" });
      t.allowKeys((d) => [...d.added, ...d.removed].every((l) => l.includes(row.part_number)), "only this part's quantity changes");
      await t.refused("setEdgeQuantity", { edge_id: row.id, quantity: 0 }, "Quantity 0 is refused");
      await t.refused("setEdgeQuantity", { edge_id: row.id, quantity: "abc" }, "A quantity that is not a number is refused");
      const cur = t.one(`select id from bom_edges where parent_id='${a.id}' and child_id=(select child_id from bom_edges where id='${row.id}') and effective_to is null`);
      await t.must("setEdgeFittingStage", { edge_id: cur.id, fitting_stage: "site" }, "Fitted on site is saved");
      const st = t.one(`select fitting_stage from bom_edges where parent_id='${a.id}' and child_id=(select child_id from bom_edges where id='${row.id}') and effective_to is null`);
      t.expect("The row is fitted on site", "fitting_stage site", st?.fitting_stage === "site", st);
      await t.refused("setEdgeFittingStage", { edge_id: cur.id, fitting_stage: "garage" }, "An unknown stage is refused");
    },
  },
  {
    id: "tree.reorder", group: "BOM tree", title: "Move a row up",
    covers: ["reorderBomEdge"], source: "portal-api reorderBomEdge",
    async run(t) {
      const a = plainKeyedAssembly(t); if (!a) t.skip("no plain assembly with an exact key");
      const rows = t.sql(openLinks(a.id));
      const r = await t.api("reorderBomEdge", { edge_id: rows[1].id, direction: "up" });
      const now = t.sql(openLinks(a.id));
      t.expect("The second row is now first", "rows 1 and 2 swap, the rest stay", r.status === 200 && now[0].child_id === rows[1].child_id && now[1].child_id === rows[0].child_id && now.length === rows.length, `${r.status} ${JSON.stringify(r.json).slice(0, 100)}; order ${now.map((x) => x.name).slice(0, 3).join(", ")}`);
      t.expect("Quantities are untouched", "same quantities", now.map((x) => x.quantity).sort().join() === rows.map((x) => x.quantity).sort().join(), now.map((x) => x.quantity));
    },
  },
  {
    id: "tree.move", group: "BOM tree", title: "Move a part to another assembly",
    covers: ["moveComponentToParent", "listMoveTargets", "listParentsOf"], source: "portal-api moveComponentToParent",
    async run(t) {
      const a = plainKeyedAssembly(t); if (!a) t.skip("no plain assembly with an exact key");
      const b = plainKeyedAssembly(t, `and c.id <> '${a.id}'`); if (!b) t.skip("no second plain assembly");
      const p = await newPart(t, "TEST AGENT moved part");
      await t.must("addBomEdge", { parent_id: a.id, child_id: p.id, quantity: 4 });
      const e = linkTo(t, a.id, p.id);
      await t.must("setEdgeFittingStage", { edge_id: e.id, fitting_stage: "site" });
      const e2 = linkTo(t, a.id, p.id);
      await t.must("moveComponentToParent", { edge_id: e2.id, new_parent_id: b.id }, "The move is saved");
      const inA = linkTo(t, a.id, p.id), inB = linkTo(t, b.id, p.id);
      t.expect("The part left the first assembly", "no open link there", !inA, inA);
      t.expect("The part is in the second assembly with quantity and stage kept", "open link, quantity 4, stage site", !!inB && inB.quantity === 4 && inB.fitting_stage === "site", inB, { fix: "Carry quantity and fitting_stage over when a row moves." });
      const ra = await t.resolve(a.source_type, a.source_key), rb = await t.resolve(b.source_type, b.source_key);
      t.expect("Orders follow the move", `${b.source_key} gets 4 × the part, ${a.source_key} does not`, rb.lines.some((l) => l.startsWith("4 × " + p.part_number)) && !ra.lines.some((l) => l.includes(p.part_number)), { a: ra.lines.filter((l) => l.includes(p.part_number)), b: rb.lines.filter((l) => l.includes(p.part_number)) }, { severity: "critical" });
      t.allowKeys((d) => d.added.every((l) => l.includes(p.part_number)) && !d.removed.length, "the moved part");
      const self = t.one(`select e.id from bom_edges e where e.parent_id='${b.id}' and e.effective_to is null and e.child_id in (select parent_id from bom_edges where effective_to is null) limit 1`);
      if (self) { const child = t.one(`select child_id from bom_edges where id='${self.id}'`).child_id; const up = t.one(`select id from bom_edges where child_id='${b.id}' and effective_to is null limit 1`);
        if (up) await t.refused("moveComponentToParent", { edge_id: up.id, new_parent_id: child }, "An assembly cannot move under its own child", { because: "cycle" }); }
    },
  },
  {
    id: "tree.remove", group: "BOM tree", title: "Remove a row",
    covers: ["removeBomEdge"], source: "portal-api removeBomEdge; links close, they are never deleted",
    async run(t) {
      const a = plainKeyedAssembly(t); if (!a) t.skip("no plain assembly with an exact key");
      const row = t.one(`select e.id, e.child_id, c.part_number from bom_edges e join bom_components c on c.id=e.child_id where e.parent_id='${a.id}' and e.effective_to is null and c.type='part' and c.lifecycle_status='active' order by e.sort_order limit 1`);
      const top = logTop(t);
      await t.must("removeBomEdge", { edge_id: row.id }, "The row is removed");
      const e = t.one(`select effective_to from bom_edges where id='${row.id}'`);
      t.expect("The link is closed, not deleted", "the row is still there with an end date", !!e && !!e.effective_to, e, { source: "BOM history: effective_to" });
      const after = await t.resolve(a.source_type, a.source_key);
      t.expect(`An order for ${a.source_key} no longer gets the part`, "the part is gone from the resolver's answer", !after.lines.some((l) => l.includes(row.part_number)), after.lines.filter((l) => l.includes(row.part_number)), { severity: "critical" });
      t.expect("The change log has a row", "a bom_change_log row", logAfter(t, top).length > 0, logAfter(t, top), { source: "migration 0084" });
      t.allowKeys((d) => !d.added.length && d.removed.every((l) => l.includes(row.part_number)), "the removed part");
      const again = await t.api("removeBomEdge", { edge_id: row.id });
      t.expect("Removing it again says it is already gone", "404", again.status === 404, `${again.status} ${JSON.stringify(again.json)}`, { severity: "low" });
    },
  },

  // =========================== Variants follow their generic ===========================
  {
    id: "generic.sync", group: "Generic and stocked variants", title: "A change on a generic reaches every stocked variant",
    covers: ["addBomEdge", "setEdgeQuantity", "setEdgeFittingStage", "removeBomEdge", "checkBomConsistency"], source: "migration 0099; docs/PLANNER_MAPPINGS.md, Stocked variants follow their generic", severity: "critical",
    async run(t) {
      const g = await cleanGeneric(t); if (!g) t.skip("no generic whose stocked variants match it today");
      const vs = variantsOf(t, g.id);
      const p = await newPart(t, "TEST AGENT hinge cover");
      await t.must("addBomEdge", { parent_id: g.id, child_id: p.id, quantity: 3 }, "The link on the generic is saved");
      const have = (q, stage) => vs.filter((v) => { const e = linkTo(t, v.id, p.id); return e && e.quantity === q && (stage === undefined || e.fitting_stage === stage); });
      let ok = have(3);
      t.expect(`Add: all ${vs.length} stocked variants of ${g.name} hold the part`, `${vs.length} variants, quantity 3`, ok.length === vs.length, `${ok.length} of ${vs.length}`, { fix: "The 0099 trigger on bom_edges must copy a new link to each active stocked variant." });
      await t.must("setEdgeQuantity", { edge_id: linkTo(t, g.id, p.id).id, quantity: 5 });
      ok = have(5);
      t.expect("Quantity: every stocked variant follows", `${vs.length} variants, quantity 5`, ok.length === vs.length, `${ok.length} of ${vs.length}`);
      await t.must("setEdgeFittingStage", { edge_id: linkTo(t, g.id, p.id).id, fitting_stage: "site" });
      ok = have(5, "site");
      t.expect("Fitted stage: every stocked variant follows", `${vs.length} variants, stage site`, ok.length === vs.length, `${ok.length} of ${vs.length}`);
      const drift = ((await t.api("checkBomConsistency")).json?.variant_drift || []).filter((d) => d.generic?.id === g.id);
      t.expect("The BOM check finds no drift on this generic", "no variant_drift rows", drift.length === 0, drift.map((d) => d.variant?.name));
      await t.must("removeBomEdge", { edge_id: linkTo(t, g.id, p.id).id });
      const left = vs.filter((v) => linkTo(t, v.id, p.id));
      t.expect("Remove: the link closes in every stocked variant", "no variant holds the part", left.length === 0, left.map((v) => v.name));
    },
  },
  {
    id: "generic.variant_guard", group: "Generic and stocked variants", title: "A stocked variant cannot be given a variant group",
    covers: ["saveVariantChange", "previewVariantChange"], kinds: ["family_link_set"], dbFunctions: ["variant_set_family_link"], source: "migration 0099: a stocked variant never holds a variant group",
    async run(t) {
      const v = t.one(`select v.id, v.name from bom_components v where v.${ORG(t)} and v.variant_of_id is not null and v.lifecycle_status='active' order by v.name limit 1`);
      const row = v && t.one(`select e.id, e.child_id from bom_edges e where e.parent_id='${v.id}' and e.effective_to is null and e.child_id is not null and exists (select 1 from component_variant_members m where m.component_id=e.child_id) limit 1`);
      if (!row) t.skip("no stocked variant holds a part that is in a variant group");
      const grp = t.one(`select group_id from component_variant_members where component_id='${row.child_id}' limit 1`);
      const change = { kind: "family_link_set", parent_id: v.id, edge_id: row.id, group_id: grp.group_id, slot_sources: {} };
      const pv = await t.api("previewVariantChange", { change });
      const sv = await t.api("saveVariantChange", { change, fingerprint: pv.json?.fingerprint });
      const has = t.one(`select count(*)::int as n from bom_edges where parent_id='${v.id}' and effective_to is null and child_group_id is not null`).n;
      t.expect("Turning a stocked variant's row into a group link is refused", "refused, and the variant holds no variant group", sv.status >= 400 && has === 0, `preview ${pv.status}, save ${sv.status} ${JSON.stringify(sv.json).slice(0, 160)}; group links ${has}`, { severity: "critical", fix: "Refuse family_link_set when the parent has variant_of_id." });
    },
  },
  {
    id: "generic.match", group: "Generic and stocked variants", title: "Match the generic repairs a variant that drifted",
    covers: ["matchVariantToGeneric", "checkBomConsistency"], dbFunctions: ["variant_sync_from_generic"], source: "migration 0099, variant_sync_from_generic; docs/BOM_CONSISTENCY.md",
    async run(t) {
      const g = await cleanGeneric(t); if (!g) t.skip("no clean generic");
      const v = variantsOf(t, g.id)[0];
      const row = t.one(`select e.id, e.child_id, e.quantity::float as quantity from bom_edges e where e.parent_id='${v.id}' and e.effective_to is null and e.child_id in (select child_id from bom_edges where parent_id='${g.id}' and effective_to is null and child_id is not null) limit 1`);
      if (!row) t.skip("the variant shares no plain row with its generic");
      // Drift made the way it happened live: a row changed behind the sync.
      t.exec(`set session_replication_role = replica; update bom_edges set quantity = quantity + 7 where id='${row.id}'`);
      const before = ((await t.api("checkBomConsistency")).json?.variant_drift || []).filter((d) => d.variant?.id === v.id);
      t.expect("The BOM check lists the drifted variant", "one variant_drift row with a quantity difference", before.length === 1, before.map((d) => d.diffs), { action: "checkBomConsistency" });
      const r = await t.must("matchVariantToGeneric", { component_id: v.id }, "Match the generic is saved");
      const e = linkTo(t, v.id, row.child_id);
      t.expect("The variant's row has the generic's quantity again", `quantity ${row.quantity}`, !!e && e.quantity === row.quantity, e);
      const after = ((await t.api("checkBomConsistency")).json?.variant_drift || []).filter((d) => d.variant?.id === v.id);
      t.expect("The BOM check no longer lists it", "no variant_drift row", after.length === 0, after.map((d) => d.diffs));
      const g2 = await t.api("matchVariantToGeneric", { component_id: g.id });
      t.expect("Match the generic on a part that is not a stocked variant is refused", "4xx", g2.status >= 400 && g2.status < 500, `${g2.status} ${JSON.stringify(g2.json)}`, { severity: "low" });
    },
  },

  // ================================ Retire and restore ================================
  {
    id: "status.retire", group: "Retire and restore", title: "Retiring an assembly closes the links it holds",
    covers: ["setComponentStatus", "closeRetiredLinks", "getComponentHistory"], source: "migration 0083; docs/BOM_CONSISTENCY.md §6",
    async run(t) {
      const a = plainKeyedAssembly(t); if (!a) t.skip("no plain assembly with an exact key");
      const x = await newPart(t, "TEST AGENT sub", "sub_assembly");
      const p1 = await newPart(t, "TEST AGENT screw A"), p2 = await newPart(t, "TEST AGENT screw B");
      await t.must("addBomEdge", { parent_id: x.id, child_id: p1.id, quantity: 2 });
      await t.must("addBomEdge", { parent_id: x.id, child_id: p2.id, quantity: 6 });
      await t.must("addBomEdge", { parent_id: a.id, child_id: x.id, quantity: 1 });
      const before = await t.resolve(a.source_type, a.source_key);
      await t.refused("setComponentStatus", { component_id: x.id, lifecycle_status: "inactive", replacement_note: "test" }, "Retiring a part that a live assembly holds is refused", { because: "held", severity: "high", fix: "setComponentStatus must refuse inactive/replaced while a live assembly holds the part through an open link (retire-guard.ts): replace it everywhere or remove it first." });
      const same = await t.resolve(a.source_type, a.source_key);
      t.expect(`An order for ${a.source_key} gets the same parts after the refusal`, "unchanged", JSON.stringify(same.lines) === JSON.stringify(before.lines), same.lines.slice(0, 3), { severity: "high" });
      // A retired part still in a live assembly can only come from older data: the BOM check must list it.
      t.exec(`update bom_components set lifecycle_status='inactive' where id='${x.id}'`);
      const check = (await t.api("checkBomConsistency")).json || {};
      t.expect("The BOM check lists a retired assembly that is still in use", "retired.in_live names it", JSON.stringify(check.retired || {}).includes(x.id), JSON.stringify(check.retired || {}).slice(0, 200), { action: "checkBomConsistency", source: "docs/BOM_CONSISTENCY.md §6" });
      await t.must("setComponentStatus", { component_id: x.id, lifecycle_status: "active" }, "Active again is saved");
      await t.must("removeBomEdge", { edge_id: linkTo(t, a.id, x.id).id }, "The row that holds it is removed");
      await t.must("setComponentStatus", { component_id: x.id, lifecycle_status: "inactive", replacement_note: "test" }, "Inactive is saved once nothing live holds it");
      const held = t.sql(`select closed_reason from bom_edges where parent_id='${x.id}' and effective_to is null`);
      const closed = t.sql(`select closed_reason from bom_edges where parent_id='${x.id}' and effective_to is not null and closed_reason='retired'`);
      t.expect("The retired assembly holds no open links", "0 open, closed with reason retired", held.length === 0 && closed.length >= 2, { open: held.length, closed: closed.length });
      await t.must("setComponentStatus", { component_id: x.id, lifecycle_status: "active" }, "Active again is saved");
      const back = t.sql(`select e.quantity::float as quantity, e.closed_reason from bom_edges e where e.parent_id='${x.id}' and e.effective_to is null order by 1`);
      t.expect("Reactivating reopens the links it held", "2 open links, quantities 2 and 6", back.length === 2 && back[0].quantity === 2 && back[1].quantity === 6, back);
      t.allowKeys((d) => [...d.added, ...d.removed].every((l) => [x, p1, p2].some((c) => l.includes(c.part_number))), "the test assembly");
    },
  },
  {
    id: "delete.part", group: "Retire and restore", title: "Delete a part",
    covers: ["deleteComponent"], source: "portal-api deleteComponent; the server, not the screen, must be the guard; BOM history closes links, it does not delete them", severity: "critical",
    async run(t) {
      const a = plainKeyedAssembly(t);
      const used = t.one(`select c.id, c.name, c.part_number from bom_edges e join bom_components c on c.id=e.child_id where e.parent_id='${a.id}' and e.effective_to is null and c.type='part'
        and not exists (select 1 from planner_mappings m where m.target_component_id=c.id) order by e.sort_order limit 1`);
      if (!used) t.skip("the assembly holds no part without a key of its own");
      const hist = n(t.one(`select count(*) as n from bom_edges where child_id='${used.id}'`).n);
      const r = await t.api("deleteComponent", { component_id: used.id });
      const still = t.one(`select id from bom_components where id='${used.id}'`);
      const histNow = n(t.one(`select count(*) as n from bom_edges where child_id='${used.id}'`).n);
      t.expect("A part that live assemblies hold cannot be deleted", "refused: retire it or replace it first; the part and its links stay", r.status >= 400 && !!still && histNow === hist, `${r.status} ${JSON.stringify(r.json).slice(0, 120)}; part ${still ? "still there" : "deleted"}; ${hist - histNow} of ${hist} links deleted outright (history gone)`,
        { fix: "Refuse deleteComponent in the server while an open link, a variant group or an active key holds the part. Only a part nothing ever used may be deleted; everything else is retired." });
      const after = await t.resolve(a.source_type, a.source_key);
      t.expect(`An order for ${a.source_key} still gets the part`, "the part is in the resolver's answer", after.lines.some((l) => l.includes(used.part_number)), after.lines.some((l) => l.includes(used.part_number)) ? "still there" : `${used.part_number} ${used.name} is silently gone from the order`, { fix: "Same guard: a delete must never change what an order receives." });
      t.reset();
      const mapped = t.one(`select c.id, c.name, m.source_type, m.source_key from planner_mappings m join bom_components c on c.id=m.target_component_id where m.${ORG(t)} and m.is_active and m.match='exact' order by m.source_key limit 1`);
      const r2 = await t.api("deleteComponent", { component_id: mapped.id });
      const part = t.one(`select id from bom_components where id='${mapped.id}'`);
      const res = await t.resolve(mapped.source_type, mapped.source_key);
      t.expect("A part an active key points at cannot be deleted", "refused; the key still resolves", r2.status >= 400 && !!part && res.status === "ok", `${r2.status} ${JSON.stringify(r2.json).slice(0, 100)}; part ${part ? "there" : "deleted"}; key ${mapped.source_key} now ${res.status}`, { fix: "Refuse while an active mapping targets the part; the mapping and its revisions are history and must not be deleted with it." });
      t.reset();
      // A delete that fails half way must leave nothing half done.
      const both = t.one(`select c.id, c.name from bom_components c where c.${ORG(t)} and exists (select 1 from bom_edges e where e.child_id=c.id and e.effective_to is null) and exists (select 1 from planner_mappings m where m.target_component_id=c.id and not m.is_active) order by c.name limit 1`);
      if (both) {
        const links = n(t.one(`select count(*) as n from bom_edges where child_id='${both.id}' or parent_id='${both.id}'`).n);
        const r3 = await t.api("deleteComponent", { component_id: both.id });
        const linksNow = n(t.one(`select count(*) as n from bom_edges where child_id='${both.id}' or parent_id='${both.id}'`).n);
        const there = !!t.one(`select id from bom_components where id='${both.id}'`);
        t.expect("A delete either happens completely or not at all", "refused with everything intact, or done", (r3.status >= 400 && there && linksNow === links) || (r3.status === 200 && !there), `${r3.status} ${JSON.stringify(r3.json).slice(0, 110)}; part ${there ? "still there" : "deleted"}, ${links - linksNow} of ${links} links deleted`, { fix: "Do the delete in ONE database function (one transaction), like bom_replace_component." });
        t.reset();
      }
      const p = await newPart(t, "TEST AGENT throwaway");
      const r4 = await t.api("deleteComponent", { component_id: p.id });
      t.expect("A part nothing uses can be deleted", "200 and the part is gone", r4.status === 200 && !t.one(`select id from bom_components where id='${p.id}'`), `${r4.status} ${JSON.stringify(r4.json).slice(0, 140)}`, { severity: "low" });
      t.allowKeys(() => true, "judged above, key by key");
    },
  },

  // ================================ Replace everywhere ================================
  {
    id: "replace.everywhere", group: "Replace everywhere", title: "Replace a part everywhere it is used",
    covers: ["previewReplaceComponent", "replaceComponentEverywhere", "duplicateComponent"], dbFunctions: ["bom_replace_component"], source: "migration 0080, 0081, 0099; docs/BOM_CONSISTENCY.md §4-§7", severity: "critical",
    async run(t) {
      const old = t.one(`select c.id, c.name, c.part_number, count(*)::int as links from bom_edges e join bom_components c on c.id=e.child_id join bom_components p on p.id=e.parent_id
        where e.${ORG(t)} and e.effective_to is null and c.type='part' and c.lifecycle_status='active' and p.lifecycle_status='active'
          and not exists (select 1 from component_variant_members m where m.component_id=c.id)
        group by c.id having count(*) between 3 and 12 order by count(*) desc, c.name limit 1`);
      if (!old) t.skip("no plain part held by 3 to 12 assemblies");
      const before = t.sql(`select e.parent_id, e.quantity::float as quantity, e.fitting_stage from bom_edges e where e.child_id='${old.id}' and e.effective_to is null order by 1`);
      const neu = await t.must("duplicateComponent", { component_id: old.id, name: `${old.name} TEST AGENT v2` }, "The replacement part is made");
      const neuRow = t.one(`select lifecycle_status from bom_components where id='${neu.id}'`);
      if (neuRow.lifecycle_status !== "active") await t.api("setComponentStatus", { component_id: neu.id, lifecycle_status: "active" });
      const pv = (await t.must("previewReplaceComponent", { component_id: old.id, replacement_id: neu.id }, "The preview opens"));
      t.expect("The preview lists every link that holds the old part", `${before.length} rows`, (pv.rows || []).length === before.length, `${(pv.rows || []).length} rows`, { action: "previewReplaceComponent", fix: "Find holders by what they hold, not by name." });
      const edge_ids = (pv.rows || []).filter((r) => !r.blocked).map((r) => r.edge_id);
      const r = await t.must("replaceComponentEverywhere", { component_id: old.id, replacement_id: neu.id, edge_ids, mapping_ids: (pv.planner_mappings || []).map((m) => m.id), group_ids: [], renames: [] }, "Replace everywhere is saved");
      const left = t.one(`select count(*)::int as n from bom_edges e join bom_components p on p.id=e.parent_id where e.child_id='${old.id}' and e.effective_to is null and p.variant_of_id is null`).n;
      const leftVar = t.sql(`select p.name from bom_edges e join bom_components p on p.id=e.parent_id where e.child_id='${old.id}' and e.effective_to is null and p.variant_of_id is not null`);
      const after = t.sql(`select e.parent_id, e.quantity::float as quantity, e.fitting_stage from bom_edges e where e.child_id='${neu.id}' and e.effective_to is null order by 1`);
      t.expect("The old part is in no open link", "0 links left", left === 0 && leftVar.length === 0, `${left} in assemblies, ${leftVar.length} in stocked variants (${leftVar.slice(0, 2).map((x) => x.name).join("; ")})`, { fix: "Replace must also swap the part in the stocked variants of each generic it touches." });
      t.expect("The new part took every place with quantity and stage kept", "same parents, quantities and stages", JSON.stringify(after) === JSON.stringify(before), { before: before.length, after: after.length, firstDiff: after.find((x, i) => JSON.stringify(x) !== JSON.stringify(before[i])) || null });
      t.allowKeys((d) => d.added.every((l) => l.includes(neu.part_number)) && d.removed.every((l) => l.includes(old.part_number)) && d.added.length === d.removed.length, "old part swapped for the new one, line for line");
      const anyOld = Object.entries(await (await import("./harness.mjs")).resolveAll(t.cfg)).filter(([, v]) => v.lines.some((l) => l.includes(old.part_number))).map(([k]) => k);
      t.expect("No key resolves to the old part any more", "0 keys", anyOld.length === 0, anyOld.slice(0, 5), { source: "docs/BOM_CONSISTENCY.md §5: the dialog ends with a proof" });
      // More than ten links in one save, most of them in stocked variants the generic's change
      // reaches first (0109: the loop used to skip them and the save was refused).
      t.reset();
      const pA = await newPart(t, "TEST AGENT many links A"), pB = await newPart(t, "TEST AGENT many links B");
      const gid = "7e57a9e7-0109-4000-8000-000000000000";
      const vid = (i) => `7e57a9e7-0109-4000-8000-0000000001${String(i).padStart(2, "0")}`;
      const combos = t.sql(`select a.key, v.value from variant_attribute_values v join variant_attributes a on a.id=v.attribute_id where v.${ORG(t)} and v.retired_at is null order by a.key, v.value limit 11`);
      if (combos.length < 11) t.skip("fewer than eleven attribute values to make eleven stocked variants");
      const vs = Array.from({ length: 11 }, (_, i) => i + 1);
      t.exec(`insert into bom_components (id, organization_id, part_number, name, type, make_or_buy, unit_of_measure, lifecycle_status) values
        ('${gid}', '${t.org}', 'RR-TEST-0109G', 'Test Agent Many Links', 'sub_assembly', 'assembled', 'ea', 'active');
        insert into bom_edges (organization_id, parent_id, child_id, quantity, sort_order, fitting_stage) values ('${t.org}', '${gid}', '${pA.id}', 4, 20, 'site');
        insert into bom_components (id, organization_id, part_number, name, type, make_or_buy, unit_of_measure, lifecycle_status, variant_of_id, attributes) values
        ${vs.map((i) => `('${vid(i)}', '${t.org}', 'RR-TEST-0109V${i}', 'Test Agent Many Links - V${i}', 'sub_assembly', 'assembled', 'ea', 'active', '${gid}', '${JSON.stringify({ [combos[i - 1].key]: combos[i - 1].value })}')`).join(", ")};
        insert into bom_edges (organization_id, parent_id, child_id, quantity, sort_order, fitting_stage) values
        ${vs.map((i) => `('${t.org}', '${vid(i)}', '${pA.id}', 4, 20, 'site')`).join(", ")}`);
      const pv2 = await t.must("previewReplaceComponent", { component_id: pA.id, replacement_id: pB.id }, "The preview with twelve links opens");
      const ids2 = (pv2.rows || []).filter((r) => !r.blocked).map((r) => r.edge_id);
      const r12 = await t.api("replaceComponentEverywhere", { component_id: pA.id, replacement_id: pB.id, edge_ids: ids2, mapping_ids: [], group_ids: [], renames: [] });
      const onB = t.one(`select count(*)::int as n from bom_edges where child_id='${pB.id}' and effective_to is null`).n;
      const onA = t.one(`select count(*)::int as n from bom_edges where child_id='${pA.id}' and effective_to is null`).n;
      t.expect("Replace everywhere saves more than ten links at once", "200, twelve links on the new part, none on the old", ids2.length === 12 && r12.status === 200 && onB === 12 && onA === 0, `${ids2.length} chosen; ${r12.status} ${JSON.stringify(r12.json).slice(0, 120)}; ${onB} on the new part, ${onA} on the old`, { severity: "critical", fix: "bom_replace_component: lock and order the chosen links once, then walk the list (0109)." });
    },
  },
  {
    id: "replace.group_member", group: "Replace everywhere", title: "Replace a part that is a member of a variant group",
    covers: ["previewReplaceComponent", "replaceComponentEverywhere", "duplicateComponent"], kinds: ["part_attributes"], dbFunctions: ["bom_replace_component"], source: "migration 0099: the new part takes the old one's place in the chosen variant groups; docs/BOM_CONSISTENCY.md §4-§7: a replace must not leave anything behind", severity: "critical",
    async run(t) {
      const H = await import("./harness.mjs");
      const m = t.one(`select m.group_id, m.component_id, c.name, c.part_number, c.attributes, g.name as group_name from component_variant_members m join bom_components c on c.id=m.component_id join component_variant_groups g on g.id=m.group_id
        where m.${ORG(t)} and c.lifecycle_status='active' and exists (select 1 from bom_edges e where e.child_group_id=m.group_id and e.effective_to is null) order by c.name limit 1`);
      if (!m) t.skip("no variant group that a family link uses");
      const okBefore = Object.entries(await H.resolveAll(t.cfg)).filter(([, v]) => v.status === "ok").map(([k]) => k);
      const neu = await t.must("duplicateComponent", { component_id: m.component_id, name: `${m.name} TEST AGENT v2` });
      const copy = t.one(`select lifecycle_status, attributes from bom_components where id='${neu.id}'`);
      t.expect("A duplicate keeps the original's colour and type values", `attributes ${JSON.stringify(m.attributes)}`, JSON.stringify(copy.attributes || {}) === JSON.stringify(m.attributes || {}), copy.attributes, { action: "duplicateComponent", severity: "medium", fix: "cloneComponentRow should copy bom_components.attributes: the colour is read there, never from the name (0085)." });
      if (copy.lifecycle_status !== "active") await t.api("setComponentStatus", { component_id: neu.id, lifecycle_status: "active" });
      // 1. The careless way: tick "retire the old part" without swapping the group.
      const pv0 = await t.must("previewReplaceComponent", { component_id: m.component_id, replacement_id: neu.id });
      const r0 = await t.api("replaceComponentEverywhere", { component_id: m.component_id, replacement_id: neu.id, edge_ids: (pv0.rows || []).filter((x) => !x.blocked).map((x) => x.edge_id), mapping_ids: [], group_ids: [], renames: [], deactivate_old: true });
      const okNow = Object.entries(await H.resolveAll(t.cfg)).filter(([, v]) => v.status === "ok").map(([k]) => k);
      const lost = okBefore.filter((k) => !okNow.includes(k));
      t.expect("Retiring the old part while it is still a variant group's only article for live keys is refused", "refused, or every key that resolved still resolves", r0.status >= 400 || lost.length === 0, `${r0.status}; ${lost.length} keys stopped resolving (missing variant), for example ${lost.slice(0, 2).join(", ")}`,
        { fix: "bom_replace_component with p_deactivate must refuse (or swap the group) when the old part is a member of a variant group that an open family link uses. The preview already knows it (fallout)." });
      t.reset();
      // 2. The right way: give the new part the same values, then swap the group too.
      const neu2 = await t.must("duplicateComponent", { component_id: m.component_id, name: `${m.name} TEST AGENT v3` });
      await t.api("setComponentStatus", { component_id: neu2.id, lifecycle_status: "active" });
      const ch = { kind: "part_attributes", component_id: neu2.id, attributes: m.attributes || {} };
      const cp = await t.api("previewVariantChange", { change: ch });
      if (cp.status === 200 && !(cp.json.problems || []).length) await t.api("saveVariantChange", { change: ch, fingerprint: cp.json.fingerprint });
      const pv = await t.must("previewReplaceComponent", { component_id: m.component_id, replacement_id: neu2.id });
      const g = (pv.groups || []).find((x) => x.id === m.group_id);
      t.expect("With the same values, the preview offers the variant group", `group ${m.group_name}, not blocked`, !!g && !g.blocked, g || (pv.groups || []).map((x) => x.name), { action: "previewReplaceComponent" });
      const r = await t.api("replaceComponentEverywhere", { component_id: m.component_id, replacement_id: neu2.id, edge_ids: (pv.rows || []).filter((x) => !x.blocked).map((x) => x.edge_id), mapping_ids: [], group_ids: g && !g.blocked ? [m.group_id] : [], renames: [], deactivate_old: true });
      t.expect("Replace with the group ticked is saved", "200", r.status === 200, `${r.status} ${JSON.stringify(r.json).slice(0, 200)}`);
      const members = t.sql(`select component_id from component_variant_members where group_id='${m.group_id}'`).map((x) => x.component_id);
      t.expect("The new part is the group's member, the old one is not", "new in, old out", members.includes(neu2.id) && !members.includes(m.component_id), { new_in: members.includes(neu2.id), old_in: members.includes(m.component_id) });
      const okAfter = Object.entries(await H.resolveAll(t.cfg)).filter(([, v]) => v.status === "ok").map(([k]) => k);
      const lost2 = okBefore.filter((k) => !okAfter.includes(k));
      t.expect("Every key that resolved before still resolves", "no key lost", lost2.length === 0, `${lost2.length} lost: ${lost2.slice(0, 3).join(", ")}`, { fix: "After a member swap the stocked variants must hold the new member, or the resolver must pick it for the same values." });
      const drift = ((await t.api("checkBomConsistency")).json?.variant_drift || []);
      t.expect("Stocked variants hold the new part after the swap", "no new drift between a generic and its stocked variants", !drift.some((d) => JSON.stringify(d.diffs).includes("TEST AGENT")), drift.filter((d) => JSON.stringify(d.diffs).includes("TEST AGENT")).map((d) => d.variant?.name).slice(0, 3));
      t.allowKeys(() => true, "judged above, key by key");
    },
  },

  // ================================ Keys and the resolver ================================
  {
    id: "keys.lifecycle", group: "Planner keys and resolver", title: "Map a key, edit it, switch it off and on",
    covers: ["savePlannerMapping", "deactivatePlannerMapping", "activatePlannerMapping", "listPlannerMappings", "previewKeyImpact", "checkPlannerBomGaps"], source: "docs/PLANNER_MAPPINGS.md; portal-api savePlannerMapping",
    async run(t) {
      const a = plainKeyedAssembly(t); const key = { source_type: "interior", source_key: "test_agent_key_1" };
      const none = await t.resolve(key.source_type, key.source_key);
      t.expect("A key nobody mapped does not resolve", "missing_or_inactive_mapping", none.status === "missing_or_inactive_mapping", none.status);
      const pk = await t.api("previewKeyImpact", { ...key, target_component_id: a.id });
      t.expect("The key preview answers before the save", "200", pk.status === 200, `${pk.status} ${JSON.stringify(pk.json).slice(0, 160)}`, { action: "previewKeyImpact", source: "CLAUDE.md: every BOM change shows its impact before it is saved" });
      const s1 = await t.must("savePlannerMapping", { ...key, target_component_id: a.id, quantity_rule: "cart_quantity" }, "The mapping is saved");
      const m1 = t.one(`select id, mapping_revision, is_active from planner_mappings where ${ORG(t)} and source_key='${key.source_key}' and is_active`);
      const twin = await t.resolve(a.source_type, a.source_key), mine = await t.resolve(key.source_type, key.source_key, 3);
      t.expect("The new key resolves to the assembly, times the ordered quantity", "same parts as the assembly's own key, × 3", mine.status === "ok" && mine.lines.length === twin.lines.length && mine.lines.every((l, i) => n(l.split(" × ")[0]) === 3 * n(twin.lines.find((x) => x.split(" × ")[1] === l.split(" × ")[1])?.split(" × ")[0])), { status: mine.status, mine: mine.lines.slice(0, 3), twin: twin.lines.slice(0, 3) }, { severity: "critical" });
      await t.refused("savePlannerMapping", { ...key, target_component_id: a.id, quantity_rule: "cart_quantity" }, "A second active mapping for the same key is refused", { because: "one active mapping per key" });
      const b = plainKeyedAssembly(t, `and c.id <> '${a.id}'`);
      await t.must("savePlannerMapping", { ...key, mapping_id: m1.id, target_component_id: b.id, quantity_rule: "fixed", fixed_quantity: 2 }, "The edit is saved");
      const rows = t.sql(`select mapping_revision, is_active, supersedes_id, target_component_id from planner_mappings where ${ORG(t)} and source_key='${key.source_key}' order by mapping_revision`);
      t.expect("An edit makes revision 2 and keeps revision 1 as history", "two rows, only revision 2 active", rows.length === 2 && !rows[0].is_active && rows[1].is_active && rows[1].mapping_revision === 2 && rows[1].target_component_id === b.id, rows);
      const m2 = t.one(`select id from planner_mappings where ${ORG(t)} and source_key='${key.source_key}' and is_active`);
      await t.must("deactivatePlannerMapping", { mapping_id: m2.id });
      t.expect("Switched off, the key stops resolving", "missing_or_inactive_mapping", (await t.resolve(key.source_type, key.source_key)).status === "missing_or_inactive_mapping", (await t.resolve(key.source_type, key.source_key)).status, { severity: "critical" });
      await t.must("activatePlannerMapping", { mapping_id: m2.id });
      const on = await t.resolve(key.source_type, key.source_key, 5);
      const tb = await t.resolve(b.source_type, b.source_key);
      t.expect("Switched on, a fixed quantity ignores the ordered quantity", "the assembly's parts × 2, whatever is ordered", on.status === "ok" && on.lines.every((l) => n(l.split(" × ")[0]) === 2 * n(tb.lines.find((x) => x.split(" × ")[1] === l.split(" × ")[1])?.split(" × ")[0])), { status: on.status, on: on.lines.slice(0, 2), b: tb.lines.slice(0, 2) }, { severity: "critical" });
      await t.refused("savePlannerMapping", { source_type: "interior", source_key: "has space", target_component_id: a.id, quantity_rule: "cart_quantity" }, "A key with a space is refused");
      await t.refused("savePlannerMapping", { source_type: "sofa", source_key: "x", target_component_id: a.id, quantity_rule: "cart_quantity" }, "An unknown source type is refused");
      await t.refused("savePlannerMapping", { source_type: "interior", source_key: "test_agent_key_2", target_component_id: "00000000-0000-4000-8000-000000000000", quantity_rule: "cart_quantity" }, "A target that does not exist is refused");
      t.allowKeys((d) => d.key === "interior:test_agent_key_1", "the test key");
    },
  },
  {
    id: "keys.storefront_only", group: "Planner keys and resolver", title: "Storefront-only keys",
    covers: ["setStorefrontOnly", "listStorefrontKeys", "reportStorefrontKeys", "listPlannerCatalog"], source: "migration 0082; docs/PLANNER_MAPPINGS.md",
    async run(t) {
      const mapped = t.one(`select source_type, source_key from planner_mappings where ${ORG(t)} and is_active and match='exact' order by source_key limit 1`);
      await t.refused("setStorefrontOnly", { ...mapped, storefront_only: true, reason: "test" }, "A mapped key cannot be marked storefront only", { because: "mapped or storefront only, never both", severity: "critical" });
      const free = t.one(`select c.source_type, c.source_key from planner_catalog_entries c where c.${ORG(t)} and not c.storefront_only and not exists (select 1 from planner_mappings m where m.source_type=c.source_type and m.source_key=c.source_key and m.is_active) and c.source_key !~ '_color_' order by c.source_key limit 1`)
        || t.one(`select c.source_type, c.source_key from planner_catalog_entries c where c.${ORG(t)} and not c.storefront_only and not exists (select 1 from planner_mappings m where m.source_type=c.source_type and m.source_key=c.source_key and m.is_active) order by c.source_key limit 1`);
      if (!free) t.skip("every catalogue key is mapped");
      await t.refused("setStorefrontOnly", { ...free, storefront_only: true }, "Storefront only needs a reason");
      await t.must("setStorefrontOnly", { ...free, storefront_only: true, reason: "test agent: builds nothing" }, "The mark is saved");
      const r = await t.svc("resolvePlannerBom", { contract_version: 4, cost_currency: "SEK", requirements: [{ ...free, quantity: 1 }, { ...mapped, quantity: 1 }] });
      t.expect("The resolver leaves a storefront-only key out and resolves the rest", "resolved, and the key is not among the unresolved", r.status === 200 && r.json.status === "resolved" && !JSON.stringify(r.json.unresolved_requirements || []).includes(free.source_key), `${r.status} ${r.json?.status} ${JSON.stringify(r.json?.unresolved_requirements || r.json?.error).slice(0, 160)}`, { action: "resolvePlannerBom", severity: "critical" });
      const ls = await t.svc("listStorefrontKeys", { contract_version: 1 });
      t.expect("Order Operations can read the mark", "listStorefrontKeys names the key", ls.status === 200 && JSON.stringify(ls.json).includes(free.source_key), `${ls.status} ${JSON.stringify(ls.json).slice(0, 160)}`, { action: "listStorefrontKeys" });
      const a = plainKeyedAssembly(t);
      await t.refused("savePlannerMapping", { ...free, target_component_id: a.id, quantity_rule: "cart_quantity" }, "A storefront-only key cannot be mapped", { because: "mapped or storefront only, never both", severity: "critical" });
      await t.must("setStorefrontOnly", { ...free, storefront_only: false }, "The mark is taken off");
      t.allowKeys((d) => d.key === `${free.source_type}:${free.source_key}`, "the key that was marked");
    },
  },
  {
    id: "resolver.generic_kit", group: "Planner keys and resolver", title: "A generic Kit is one pick line: the kit article in the key's colour",
    covers: ["resolvePlannerBom"], source: "docs/PLANNER_MAPPINGS.md, Panels onto variant groups (0107)",
    async run(t) {
      // A variant group that varies by the panel colour only, with a White article.
      const g = t.one(`select g.id, g.name, m.component_id as white, g.organization_id as org from component_variant_groups g
        join component_variant_members m on m.group_id=g.id join bom_components c on c.id=m.component_id
        where g.${ORG(t)} and g.attributes = array['panel_colour'] and c.lifecycle_status='active' and c.attributes->>'panel_colour'='white'
        order by g.name limit 1`);
      if (!g) t.skip("no variant group that varies by the panel colour only");
      const screw = t.one(`select c.id from bom_components c where c.${ORG(t)} and c.type='part' and c.lifecycle_status='active' and c.attributes='{}'::jsonb and not exists (select 1 from bom_edges e where e.parent_id=c.id) order by c.name limit 1`);
      const kit = "7e57a9e7-0107-4000-8000-000000000001", white = "7e57a9e7-0107-4000-8000-000000000003", plain = "7e57a9e7-0107-4000-8000-000000000002";
      t.exec(`insert into bom_components (id, organization_id, part_number, name, type, make_or_buy, unit_of_measure, lifecycle_status) values
        ('${kit}', '${g.org}', 'RR-TEST-KIT0107A', 'Test Agent Colour Kit', 'phantom_assembly', 'assembled', 'ea', 'active'),
        ('${plain}', '${g.org}', 'RR-TEST-KIT0107B', 'Test Agent Plain Kit', 'phantom_assembly', 'assembled', 'ea', 'active');
        insert into bom_edges (organization_id, parent_id, child_id, child_group_id, slot_sources, quantity, sort_order) values
        ('${g.org}', '${kit}', null, '${g.id}', '{"panel_colour": {"key": "color"}}', 1, 10),
        ('${g.org}', '${kit}', '${screw.id}', null, null, 2, 20), ('${g.org}', '${plain}', '${screw.id}', null, null, 2, 10);
        insert into bom_components (id, organization_id, part_number, name, type, make_or_buy, unit_of_measure, lifecycle_status, variant_of_id, attributes) values
        ('${white}', '${g.org}', 'RR-TEST-KIT0107W', 'Test Agent Colour Kit - Snow White', 'phantom_assembly', 'assembled', 'ea', 'active', '${kit}', '{"panel_colour": "white"}');
        insert into bom_edges (organization_id, parent_id, child_id, quantity, sort_order) values
        ('${g.org}', '${white}', '${g.white}', 1, 10), ('${g.org}', '${white}', '${screw.id}', 2, 20)`);
      for (const key of ["test_agent_kit_color_white", "test_agent_kit_color_chinchilla_grey"]) {
        await t.must("savePlannerMapping", { source_type: "module", source_key: key, target_component_id: kit, quantity_rule: "cart_quantity" }, `${key} is mapped to the generic kit`);
      }
      await t.must("savePlannerMapping", { source_type: "module", source_key: "test_agent_plain_kit", target_component_id: plain, quantity_rule: "cart_quantity" }, "The plain kit's key is mapped");
      t.allowKeys((d) => d.key.includes(":test_agent_"), "the three test keys are new");
      const r = await t.resolve("module", "test_agent_kit_color_white");
      t.expect("A White key gets the White kit article, one line, never the kit's parts", "one line, RR-TEST-KIT0107W", r.status === "ok" && r.lines.length === 1 && r.lines[0].includes("RR-TEST-KIT0107W"), { status: r.status, lines: r.lines }, { severity: "critical", fix: "planner-resolver-core.mjs: a phantom_assembly that holds a variant group answers with its kit article for the key's values." });
      const m = await t.resolve("module", "test_agent_kit_color_chinchilla_grey");
      t.expect("A colour with no kit article holds the key", "missing_variant, naming the kit", m.status === "missing_variant" && m.raw?.unresolved_requirements?.[0]?.family_name === "Test Agent Colour Kit", { status: m.status, un: m.raw?.unresolved_requirements?.[0] }, { severity: "critical" });
      const p = await t.resolve("module", "test_agent_plain_kit");
      t.expect("A kit with no variant group stays one pick line", "one line, the kit", p.status === "ok" && p.lines.length === 1 && p.lines[0].includes("RR-TEST-KIT0107B"), { status: p.status, lines: p.lines }, { severity: "high" });
    },
  },
  {
    id: "resolver.contract", group: "Planner keys and resolver", title: "What Order Operations receives",
    covers: ["resolvePlannerBom", "resolveAssemblyInputs", "listStockedAssemblies", "resolveVariant", "getPreAssemblyEligibility"], source: "docs/PLANNER_MAPPINGS.md, Contract v4",
    async run(t) {
      const base = t.one(`select m.source_type, m.source_key, m.target_component_id from planner_mappings m where m.${ORG(t)} and m.is_active and m.match='base' and m.source_type='door' order by m.source_key limit 1`);
      if (!base) t.skip("no base mapping");
      const ok = t.one(`select c.source_key from planner_catalog_entries c where c.${ORG(t)} and c.source_key like '${base.source_key}_color_white_handle_cutout_color_silver' limit 1`);
      const full = ok?.source_key || `${base.source_key}_color_white_handle_cutout_color_silver`;
      const r = await t.resolve("door", full);
      const variants = t.sql(`select part_number from bom_components where variant_of_id='${base.target_component_id}' and lifecycle_status='active'`).map((x) => x.part_number);
      t.expect(`A base key picks the stocked variant for the colour and handle (${full})`, "one stocked line, a variant of the mapped generic", r.status === "ok" && r.lines.some((l) => variants.some((pn) => l.includes(pn)) && l.includes("(stocked)")), { status: r.status, lines: r.lines }, { severity: "critical" });
      // The copy may hold an article in every colour, so the gap is made here: the Cashmere
      // members leave the generic's variant groups, in the throwaway only.
      t.exec(`delete from component_variant_members m using bom_components c, bom_edges e where c.id=m.component_id and e.parent_id='${base.target_component_id}' and e.effective_to is null and e.child_group_id=m.group_id and c.attributes->>'panel_colour'='cashmere'`);
      const miss = await t.resolve("door", `${base.source_key}_color_cashmere_handle_knob_color_gold`);
      t.expect("A colour with no article blocks the key and says which variant is missing", "missing_variant with the group and the values", miss.status === "missing_variant" && !!miss.raw?.unresolved_requirements?.[0]?.attributes, { status: miss.status, un: miss.raw?.unresolved_requirements?.[0] }, { severity: "critical" });
      t.reset();
      for (const v of [1, 2, 3]) {
        const o = await t.resolve("door", full, 1, v);
        t.expect(`Contract v${v} still answers`, "ok, or a clear refusal for keys that need v4", o.status === "ok" || /http 4/.test(o.status) || o.status === "missing_variant" || o.status === "missing_or_inactive_mapping", o.status, { severity: "medium" });
      }
      const two = await t.svc("resolvePlannerBom", { contract_version: 4, cost_currency: "SEK", requirements: [{ source_type: "door", source_key: full, quantity: 2 }, { source_type: "door", source_key: full, quantity: 1 }] });
      t.expect("The same key twice in one request is refused", "400", two.status === 400, `${two.status} ${JSON.stringify(two.json).slice(0, 120)}`, { severity: "low" });
      const cost = await t.svc("resolvePlannerBom", { contract_version: 4, cost_currency: "SEK", requirements: [{ source_type: "door", source_key: full, quantity: 1 }] });
      const noCost = (cost.json?.bom_entries || []).filter((e) => !e.unit_cost || e.unit_cost.amount_minor == null);
      t.expect("Every line has a cost for costing", "unit_cost on every line", cost.status === 200 && noCost.length === 0, noCost.map((e) => e.part_number), { severity: "high", source: "Order Operations 0077 standard costs" });
      const st = await t.svc("listStockedAssemblies", { contract_version: 1 });
      t.expect("Order Operations can list the stocked assemblies", "200", st.status === 200, `${st.status} ${JSON.stringify(st.json).slice(0, 140)}`, { action: "listStockedAssemblies", severity: "medium" });
    },
  },

  // ================================ Names ================================
  {
    id: "names.lock", group: "Names", title: "A released article keeps its name",
    covers: ["updateComponent", "applyRenames", "previewRenameCascade", "copyAndChange", "getComponentNaming", "saveComponentNaming"], dbFunctions: ["component_is_released", "component_copy_and_change"], source: "migration 0097; docs/BOM_CONSISTENCY.md §10 Step 4",
    async run(t) {
      const rel = t.one(`select c.id, c.name from bom_components c where c.${ORG(t)} and c.lifecycle_status='active' and public.component_is_released(c.id) order by c.name limit 1`);
      if (!rel) t.skip("no released article");
      const r = await t.api("updateComponent", { component_id: rel.id, name: `${rel.name} X` });
      const now = t.one(`select name from bom_components where id='${rel.id}'`).name;
      t.expect("Renaming a released article is refused", "refused, the name stays", r.status >= 400 && now === rel.name, `${r.status} ${JSON.stringify(r.json).slice(0, 140)}; name "${now}"`, { severity: "critical", fix: "The 0097 trigger must refuse the rename." });
      const r2 = await t.api("applyRenames", { renames: [{ id: rel.id, name: `${rel.name} Y` }] });
      const now2 = t.one(`select name from bom_components where id='${rel.id}'`).name;
      t.expect("Rename from the BOM check skips a released article", "the name stays", now2 === rel.name, `${r2.status} ${JSON.stringify(r2.json).slice(0, 140)}; name "${now2}"`, { action: "applyRenames", severity: "critical" });
      const d = await newPart(t, "TEST AGENT draft name");
      await t.must("updateComponent", { component_id: d.id, name: "TEST AGENT draft renamed" }, "A draft part can be renamed");
      t.expect("The draft has its new name", "renamed", t.one(`select name from bom_components where id='${d.id}'`).name === "TEST AGENT draft renamed", t.one(`select name from bom_components where id='${d.id}'`).name);
      const pn = await t.api("updateComponent", { component_id: d.id, part_number: "RR-HACKED" });
      t.expect("A part number never changes", "refused", pn.status >= 400 && t.one(`select part_number from bom_components where id='${d.id}'`).part_number === d.part_number, `${pn.status} ${JSON.stringify(pn.json).slice(0, 100)}`, { severity: "critical" });
    },
  },

  // ================================ Variants pages ================================
  {
    id: "variants.register", group: "Variants", title: "Add a value to the register; a stale preview is refused",
    covers: ["previewVariantChange", "saveVariantChange", "listVariantModel"], kinds: ["value_add", "value_update"], source: "docs/PLANNER_MAPPINGS.md, Variants page; _shared/variant-change-core.mjs",
    async run(t) {
      const attr = t.one(`select key from variant_attributes where ${ORG(t)} and key='panel_colour'`) || t.one(`select key from variant_attributes where ${ORG(t)} order by key limit 1`);
      const change = { kind: "value_add", attribute_key: attr.key, value: "test_agent_teal", label: "Test Agent Teal" };
      const pv = await t.must("previewVariantChange", { change }, "The preview answers");
      const stale = await t.api("saveVariantChange", { change, fingerprint: "not-the-preview" });
      t.expect("A save with another preview's fingerprint is refused", "refused, nothing saved", stale.status >= 400 && !t.one(`select 1 as x from variant_attribute_values where value='test_agent_teal'`), `${stale.status} ${JSON.stringify(stale.json).slice(0, 120)}`, { severity: "high", fix: "Compare the fingerprint before writing." });
      const none = await t.api("saveVariantChange", { change });
      t.expect("A save with no preview is refused", "refused, nothing saved", none.status >= 400 && !t.one(`select 1 as x from variant_attribute_values where value='test_agent_teal'`), `${none.status} ${JSON.stringify(none.json).slice(0, 120)}`, { severity: "high" });
      await t.must("saveVariantChange", { change, fingerprint: pv.fingerprint }, "The value is saved");
      t.expect("The register has the value", "one row", t.sql(`select 1 from variant_attribute_values where value='test_agent_teal'`).length === 1, t.sql(`select value from variant_attribute_values where value like 'test_agent%'`));
      const again = await t.api("previewVariantChange", { change });
      t.expect("The same value twice is a problem in the preview", "problems, not savable", again.status >= 400 || (again.json?.problems || []).length > 0, `${again.status} ${JSON.stringify(again.json).slice(0, 160)}`, { severity: "medium" });
      const bad = await t.api("previewVariantChange", { change: { kind: "nonsense" } });
      t.expect("An unknown change kind is refused", "4xx", bad.status >= 400 && bad.status < 500, `${bad.status} ${JSON.stringify(bad.json).slice(0, 120)}`, { severity: "medium" });
    },
  },
  {
    id: "variants.family_colour", group: "Variants", title: "Add a colour to a product family, phase it out, retire it",
    covers: ["previewVariantChange", "saveVariantChange", "listProductFamilies", "listProductFamilyPage", "getProductFamilyGrid", "listVariantGaps", "listFamilyActions"], kinds: ["family_add_colour", "family_create_missing", "family_phase_out", "family_retire"], dbFunctions: ["variant_family_save", "variant_family_retire"], source: "migrations 0088-0090; docs/PLANNER_MAPPINGS.md, Variants at scale phase 3",
    async run(t) {
      const fam = t.one(`select id, code from product_families where ${ORG(t)} order by code limit 1`); if (!fam) t.skip("no product family");
      const reg = { kind: "value_add", attribute_key: "panel_colour", value: "test_agent_teal", label: "Test Agent Teal" };
      const rp = await t.must("previewVariantChange", { change: reg }); await t.must("saveVariantChange", { change: reg, fingerprint: rp.fingerprint }, "A new colour goes into the register");
      const val = t.one(`select v.id, v.value from variant_attribute_values v where v.${ORG(t)} and v.value='test_agent_teal'`);
      const save = async (change, who = "admin") => { const pv = await t.api("previewVariantChange", { change }, who); const sv = pv.status === 200 && !(pv.json.problems || []).length ? await t.api("saveVariantChange", { change, fingerprint: pv.json.fingerprint }, who) : pv; return { pv, sv }; };
      const add = { kind: "family_add_colour", family_id: fam.id, value_id: val.id, status: "planned", create: true };
      const asStaff = await save(add, "staff");
      t.expect("Add colour is for admins", "refused for staff who are not admin", asStaff.sv.status >= 400 && !t.one(`select 1 as x from product_family_offers where family_id='${fam.id}' and attribute_value_id='${val.id}'`), `preview ${asStaff.pv.status}, save ${asStaff.sv.status} ${JSON.stringify(asStaff.sv.json).slice(0, 120)}`, { severity: "high", source: "migration 0089: Add colour (admin)" });
      const partsBefore = n(t.one(`select count(*) as n from bom_components where ${ORG(t)}`).n);
      const a = await save(add);
      const offer = t.one(`select status from product_family_offers where family_id='${fam.id}' and attribute_value_id='${val.id}'`);
      const made = t.sql(`select name, lifecycle_status, attributes from bom_components where ${ORG(t)} and attributes->>'panel_colour'='${val.value}' and created_at > now() - interval '1 minute'`);
      t.expect(`Add colour ${val.value}: the family offers it and the articles are made`, "offer planned, one new article per row the family has", a.sv.status === 200 && offer?.status === "planned" && made.length > 0, `save ${a.sv.status} ${JSON.stringify(a.sv.json).slice(0, 160)}; offer ${offer?.status}; ${made.length} articles`, { severity: "high" });
      const names = made.map((m) => m.name);
      t.expect("Every new article has a name of its own", "no two articles share a name", new Set(names).size === names.length && !names.some((x) => t.sql(`select 1 from bom_components where name='${x.replace(/'/g, "''")}'`).length > 1), names.slice(0, 3), { severity: "medium", source: "docs/BOM_CONSISTENCY.md §10" });
      const gaps = await t.api("listVariantGaps", { family_id: fam.id });
      t.expect("Create missing has nothing left to make", "no cell without an article for the new colour", gaps.status === 200, `${gaps.status} ${JSON.stringify(gaps.json).slice(0, 140)}`, { action: "listVariantGaps", severity: "low" });
      const ret0 = await save({ kind: "family_retire", family_id: fam.id, value_id: val.id });
      t.expect("Retire is refused while the colour is not phasing out", "refused", ret0.sv.status >= 400 || (ret0.pv.json?.problems || []).length > 0, `preview ${ret0.pv.status} ${JSON.stringify(ret0.pv.json?.problems || ret0.pv.json?.error).slice(0, 140)}`, { source: "migration 0090: only from phasing_out", severity: "high" });
      const ph = await save({ kind: "family_phase_out", family_id: fam.id, value_id: val.id });
      const st = t.one(`select status from product_family_offers where family_id='${fam.id}' and attribute_value_id='${val.id}'`)?.status;
      t.expect("Phase out sets the offer to phasing out", "phasing_out", ph.sv.status === 200 && st === "phasing_out", `save ${ph.sv.status} ${JSON.stringify(ph.sv.json?.error || ph.pv.json?.problems || "").slice(0, 140)}; offer ${st}`);
      const ret = await save({ kind: "family_retire", family_id: fam.id, value_id: val.id });
      const st2 = t.one(`select status from product_family_offers where family_id='${fam.id}' and attribute_value_id='${val.id}'`)?.status;
      const needsOrders = JSON.stringify(ret.pv.json?.problems || "").includes("Order Operations");
      t.expect("Retire refuses when open orders cannot be checked", "refused: Order Operations must answer first (it is not connected in the test copy)", needsOrders && st2 === "phasing_out", `${JSON.stringify(ret.pv.json?.problems || ret.sv.json).slice(0, 160)}; offer ${st2}`, { source: "migration 0090: refused while an open order line has the colour" });
      const partsAfter = n(t.one(`select count(*) as n from bom_components where ${ORG(t)}`).n);
      t.expect("Nothing was deleted along the way", "at least as many articles as before", partsAfter >= partsBefore, { partsBefore, partsAfter });
      t.allowKeys((d) => /missing_variant|ok/.test(d.from) && /missing_variant|ok/.test(d.to) && d.key.includes(val.value), "keys in the new colour");
    },
  },

  // ================================ Copy and prepare ================================
  {
    id: "copy.assembly", group: "BOM tree", title: "Copy an assembly; mark an assembly as stocked",
    covers: ["copyAssembly", "setAssemblyStocked", "listAssemblies", "getComponentSummary", "listComponents"], source: "portal-api copyAssembly, setAssemblyStocked; docs/BOM_IMPACT.md change kind stocked",
    async run(t) {
      const a = plainKeyedAssembly(t); if (!a) t.skip("no plain assembly with an exact key");
      const rows = t.sql(openLinks(a.id));
      const dry = await t.api("copyAssembly", { component_id: a.id, dry_run: true, substitutions: {} });
      const count = n(t.one(`select count(*) as n from bom_components where ${ORG(t)}`).n);
      t.expect("The copy preview makes nothing", "200 and no new article", dry.status === 200 && count === n(t.one(`select count(*) as n from bom_components where ${ORG(t)}`).n), `${dry.status}`);
      const c = await t.must("copyAssembly", { component_id: a.id, name: `${a.name} TEST AGENT copy`, substitutions: {} }, "The copy is saved");
      const id = c.id || c.root_id || c.new_root_id || c.component?.id || t.one(`select id from bom_components where name='${a.name.replace(/'/g, "''")} TEST AGENT copy'`)?.id;
      const copied = id ? t.sql(openLinks(id)) : [];
      t.expect("The copy holds the same rows with the same quantities", `${rows.length} rows`, copied.length === rows.length && copied.map((x) => x.quantity).sort().join() === rows.map((x) => x.quantity).sort().join(), `${copied.length} rows`);
      t.expect("The original is untouched", "same rows", JSON.stringify(t.sql(openLinks(a.id))) === JSON.stringify(rows), "changed");
      const before = await t.resolve(a.source_type, a.source_key);
      await t.must("setAssemblyStocked", { component_id: a.id, is_stocked: true }, "Stocked is saved");
      const after = await t.resolve(a.source_type, a.source_key);
      t.expect(`Stocked: an order for ${a.source_key} gets the assembly as one line`, "one stocked line instead of its parts", after.status === "ok" && after.lines.length === 1 && after.lines[0].includes("(stocked)"), after.lines, { severity: "critical", source: "docs/PLANNER_MAPPINGS.md, listStockedAssemblies / pre-assembly" });
      await t.must("setAssemblyStocked", { component_id: a.id, is_stocked: false });
      const back = await t.resolve(a.source_type, a.source_key);
      t.expect("Not stocked again: the order gets the parts as before", "the same lines as at the start", back.lines.join("|") === before.lines.join("|"), back.lines.slice(0, 3));
    },
  },
  // ================================ Batch 1 of the uncovered (2026-12-10) ================================
  {
    id: "variants.make", group: "Generic and stocked variants", title: "Make variants makes the stocked combination that is missing",
    covers: ["previewVariantChange", "saveVariantChange", "checkBomConsistency"], kinds: ["make_variants"], dbFunctions: ["variant_make_variants", "variant_twin_edge", "variant_child_pick", "variant_pick_member"], source: "migrations 0087, 0090, 0108; docs/PLANNER_MAPPINGS.md, Variants page phase C and Retire and stocked-only Make variants",
    async run(t) {
      const g = await cleanGeneric(t); if (!g) t.skip("no clean generic");
      const list = await t.api("previewVariantChange", { change: { kind: "make_variants", generic_id: g.id } });
      const have = (list.json?.variants?.variants || []).filter((v) => v.exists);
      if (!have.length) t.skip("the generic has no stocked variant to make again");
      const count = () => n(t.one(`select count(*) as n from bom_components where ${ORG(t)}`).n);
      const c0 = count();
      t.expect("Without ticked combinations the preview lists them and offers no save", "a problem line, nothing made", list.status === 200 && (list.json.problems || []).length > 0 && count() === c0, `${list.status} ${JSON.stringify(list.json?.problems)}`);
      // One combination goes missing the way a new colour makes it missing: the generic has no variant for it.
      const old = have[0];
      const oldRows = t.sql(openLinks(old.existing.id));
      t.exec(`set session_replication_role = replica; update bom_components set variant_of_id = null where id='${old.existing.id}'`);
      const change = { kind: "make_variants", generic_id: g.id, codes: [old.code] };
      const pv = await t.api("previewVariantChange", { change });
      t.expect("The preview offers the missing combination", "no problems, one variant to make", pv.status === 200 && !(pv.json.problems || []).length && (pv.json.variants?.make || []).join() === old.code, `${pv.status} ${JSON.stringify(pv.json?.problems)} make ${JSON.stringify(pv.json?.variants?.make)}`, { severity: "high" });
      const stale = await t.api("saveVariantChange", { change, fingerprint: "stale" });
      t.expect("A save with another fingerprint than the preview's is refused", "refused, nothing made", stale.status >= 400 && count() === c0, `${stale.status}; ${count() - c0} new articles`, { severity: "high", source: "_shared/variant-change-core.mjs: the parity rule of 0086" });
      const sv = await t.api("saveVariantChange", { change, fingerprint: pv.json?.fingerprint });
      const made = t.one(`select id, name, lifecycle_status, is_stocked, attributes, part_number from bom_components where variant_of_id='${g.id}' and attributes = '${JSON.stringify(old.attributes).replace(/'/g, "''")}'::jsonb`);
      t.expect("Make variants is saved: one new active stocked variant with the combination", "200, a new article under the generic, active and stocked", sv.status === 200 && !!made && made.lifecycle_status === "active" && made.is_stocked === true && count() === c0 + 1, `${sv.status} ${JSON.stringify(sv.json).slice(0, 200)}; ${JSON.stringify(made)}; ${count() - c0} new articles`, { severity: "critical" });
      if (!made) return;
      const rows = t.sql(openLinks(made.id));
      const sig = (r) => r.map((x) => `${x.child_id}|${x.quantity}|${x.fitting_stage}`).sort().join(";");
      t.expect("The new variant holds the same parts as the variant that held the combination before", `${oldRows.length} rows: same parts, quantities and stages`, sig(rows) === sig(oldRows), rows.map((x) => `${x.quantity} × ${x.name} ${x.fitting_stage || ""}`), { severity: "critical", source: "migration 0099: a group link picks the variant's member; 0108: a variant holds the variants of what its generic holds" });
      t.expect("The new variant holds parts, never a variant group", "no group link", rows.every((x) => x.child_id && !x.child_group_id), rows.filter((x) => x.child_group_id).length, { severity: "critical", source: "migration 0099" });
      const drift = ((await t.api("checkBomConsistency")).json?.variant_drift || []).filter((d) => d.variant?.id === made.id);
      t.expect("The BOM check finds the new variant equal to its generic", "no variant_drift row", drift.length === 0, drift.map((d) => d.diffs));
      const again = await t.api("previewVariantChange", { change });
      t.expect("The same combination cannot be made twice", "the preview says the variant already holds it", (again.json?.problems || []).some((x) => /already holds/.test(x)), JSON.stringify(again.json?.problems), { severity: "high" });
      const bogus = await t.api("previewVariantChange", { change: { kind: "make_variants", generic_id: g.id, codes: ["panel_colour=test_agent_no_such_colour"] } });
      t.expect("A combination the variant groups do not make is refused", "a problem line", (bogus.json?.problems || []).length > 0, JSON.stringify(bogus.json?.problems));
      // A retired stocked variant: the screen must not offer a save the database then refuses.
      const ret = await t.api("setComponentStatus", { component_id: made.id, lifecycle_status: "inactive", replacement_note: "test agent" });
      if (ret.status === 200) {
        const p2 = await t.api("previewVariantChange", { change });
        const offers = p2.status === 200 && !(p2.json.problems || []).length;
        const s2 = offers ? await t.api("saveVariantChange", { change, fingerprint: p2.json.fingerprint }) : null;
        t.expect("After its variant is retired, the preview says to set it active again", "a problem line naming the retired variant, no save offered", !offers && (p2.json?.problems || []).some((x) => /retired/.test(x)), offers ? `the preview offers the save, the save answers ${s2.status} ${JSON.stringify(s2.json).slice(0, 200)}` : JSON.stringify(p2.json?.problems), { severity: "medium", source: "migration 0085: one article per combination under a generic, retired ones included", fix: "planVariants must name a retired variant that holds the combination instead of offering to make it again." });
      }
      await t.reset();
    },
  },
  {
    id: "generic.impact", group: "Generic and stocked variants", title: "A change on a generic names its stocked variants and the keys before it is saved",
    covers: ["previewBomImpact"], kinds: ["add", "quantity", "stage", "match_generic", "stocked"], dbFunctions: ["stocked_variants_of"], source: "CLAUDE.md: every BOM change shows its impact end to end; docs/PLANNER_MAPPINGS.md, Stocked variants follow their generic (Impact); docs/BOM_IMPACT.md",
    async run(t) {
      const g = await cleanGeneric(t); if (!g) t.skip("no clean generic");
      const vs = variantsOf(t, g.id);
      const keys = t.sql(`select source_key from planner_mappings where ${ORG(t)} and is_active and target_component_id='${g.id}'`).map((r) => r.source_key);
      for (const kind of ["add", "quantity", "stage", "match_generic"]) {
        const r = await t.api("previewBomImpact", { component_id: g.id, change: { kind, from: 1, to: 2 } });
        const named = new Set((r.json?.variants || []).map((v) => v.id));
        t.expect(`Impact of "${kind}" on ${g.name}: every active stocked variant is named`, `${vs.length} stocked variants`, r.status === 200 && vs.every((v) => named.has(v.id)), `${r.status}; ${named.size} named`, { severity: "high" });
        const got = JSON.stringify(r.json?.keys || []);
        t.expect(`Impact of "${kind}" on ${g.name}: the keys mapped to the generic are named`, keys.length ? `${keys.length} keys` : "no key maps to it", keys.every((k) => got.includes(k)), `${(r.json?.keys || []).length} keys in the answer`, { severity: "high" });
        t.expect(`Impact of "${kind}": open orders are answered honestly`, "orders.status says ok, not_connected or failed, never silently empty", ["ok", "not_connected", "failed"].includes(r.json?.orders?.status), JSON.stringify(r.json?.orders).slice(0, 120));
      }
      const a = plainKeyedAssembly(t);
      if (a) {
        const r = await t.api("previewBomImpact", { component_id: a.id, change: { kind: "stocked", to: true } });
        const k = (r.json?.keys || []).find((x) => x.source_key === a.source_key);
        t.expect(`Impact of "stocked" on ${a.name}: its key is named`, `${a.source_key}`, r.status === 200 && !!k, `${r.status} ${JSON.stringify(k).slice(0, 200)}`, { severity: "high", source: "docs/BOM_IMPACT.md change kind stocked" });
      }
      const none = await t.api("previewBomImpact", { component_id: "00000000-0000-4000-8000-000000000000", change: { kind: "add" } });
      t.expect("Impact for a part that does not exist is refused", "4xx", none.status >= 400 && none.status < 500, `${none.status}`, { severity: "low" });
    },
  },
  {
    id: "prepare.wrap", group: "BOM tree", title: "Wrap a part in a Prepared assembly",
    covers: ["wrapInPrepared"], dbFunctions: ["bom_wrap_in_prepared"], source: "migrations 0042-0044 bom_wrap_in_prepared; 0099 (variants follow their generic); 0104 (a retired part holds no open link)",
    async run(t) {
      const a = plainKeyedAssembly(t); if (!a) t.skip("no plain assembly with an exact key");
      const b = await newPart(t, "TEST AGENT wrap holder", "sub_assembly");
      const p = await newPart(t, "TEST AGENT wrap part");
      await t.must("addBomEdge", { parent_id: a.id, child_id: p.id, quantity: 3 });
      await t.must("setEdgeFittingStage", { edge_id: linkTo(t, a.id, p.id).id, fitting_stage: "hub" });
      await t.must("addBomEdge", { parent_id: b.id, child_id: p.id, quantity: 5 });
      const before = await t.resolve(a.source_type, a.source_key);
      t.allowKeys((d) => d.added.concat(d.removed).every((l) => l.includes(p.part_number)), "the test part reaches these keys");
      const w = await t.api("wrapInPrepared", { part_id: p.id, parent_id: a.id });
      const wrapper = w.json?.wrapper_id && t.one(`select id, name, type, lifecycle_status from bom_components where id='${w.json.wrapper_id}'`);
      t.expect("Wrap under one assembly is saved", "200, a new Prepared assembly, one link moved", w.status === 200 && !!wrapper && w.json.relinked === 1, `${w.status} ${JSON.stringify(w.json).slice(0, 200)}`, { severity: "high" });
      if (!wrapper) return;
      t.expect("The Prepared assembly is active", "active: an assembly that holds an open link is live", wrapper.lifecycle_status === "active", wrapper.lifecycle_status, { severity: "high", source: "migration 0104: a retired part cannot hold an open link; Matte 2026-12-09: a copy starts active", fix: "bom_wrap_in_prepared inserts the wrapper without a status, so it gets the column default (inactive). Insert it active." });
      const la = linkTo(t, a.id, wrapper.id), lb = linkTo(t, b.id, p.id), inner = linkTo(t, wrapper.id, p.id);
      t.expect("The chosen assembly now holds the Prepared assembly with the old quantity and stage", "quantity 3, hub, and no open link to the part itself", !!la && la.quantity === 3 && la.fitting_stage === "hub" && !linkTo(t, a.id, p.id), la);
      t.expect("The Prepared assembly holds the part once", "one open link, quantity 1", !!inner && inner.quantity === 1, inner);
      t.expect("The other assembly that holds the part is untouched", "still holds the part, quantity 5", !!lb && lb.quantity === 5 && !linkTo(t, b.id, wrapper.id), lb);
      const after = await t.resolve(a.source_type, a.source_key);
      t.expect(`An order for ${a.source_key} gets the same lines as before the wrap`, "unchanged: a Prepared assembly that is not stocked is opened", JSON.stringify(after.lines) === JSON.stringify(before.lines), after.lines.filter((l) => !before.lines.includes(l)).concat(after.status), { severity: "critical", source: "docs/PLANNER_MAPPINGS.md resolver" });
      await t.refused("wrapInPrepared", { part_id: b.id, parent_id: a.id }, "An assembly we build ourselves gets no Prepared assembly", { because: "only a part, or an assembly we buy complete" });
      // Everywhere, on a part a generic and its stocked variants hold: each ends with ONE Prepared row.
      const g = await cleanGeneric(t);
      const row = g && t.one(`select e.child_id, c.name from bom_edges e join bom_components c on c.id=e.child_id where e.parent_id='${g.id}' and e.effective_to is null and e.child_id is not null and c.type='part' and not e.is_reference
        and not exists (select 1 from component_variant_members m where m.component_id=e.child_id) order by c.name limit 1`);
      if (row) {
        const holders = t.sql(`select distinct e.parent_id from bom_edges e where e.child_id='${row.child_id}' and e.effective_to is null and not e.is_reference`).map((r) => r.parent_id);
        const w2 = await t.api("wrapInPrepared", { part_id: row.child_id, replace_everywhere: true });
        const wid = w2.json?.wrapper_id;
        const bad = !wid ? holders : holders.filter((h) => n(t.one(`select count(*) as n from bom_edges where parent_id='${h}' and child_id='${wid}' and effective_to is null`).n) !== 1 || linkTo(t, h, row.child_id));
        t.expect(`Wrap everywhere on ${row.name}: the generic, its stocked variants and every other holder get the Prepared assembly once`, `${holders.length} holders, each with one open link to the Prepared assembly and none to the part`, w2.status === 200 && bad.length === 0, `${w2.status} ${JSON.stringify(w2.json).slice(0, 160)}; ${bad.length} of ${holders.length} holders wrong`, { severity: "critical", source: "migration 0099: a link saved on a generic is made in each stocked variant in the same transaction", fix: "bom_wrap_in_prepared walks every holder's link, and the 0099 trigger has already moved the stocked variants' links when the generic's link moved. Walk generics first and skip links the sync already closed, as 0109 does for Replace everywhere." });
        const drift = ((await t.api("checkBomConsistency")).json?.variant_drift || []).filter((d) => d.generic?.id === g.id);
        t.expect("After the wrap the stocked variants still equal their generic", "no variant_drift row", drift.length === 0, drift.map((d) => `${d.variant?.name}: ${JSON.stringify(d.diffs).slice(0, 120)}`), { severity: "high" });
      }
      await t.reset();
    },
  },
  {
    id: "names.copy_and_change", group: "Names", title: "Copy and change makes a draft article; name fields on a released article stay",
    covers: ["copyAndChange", "saveComponentNaming", "getComponentNaming", "getNamingLists"], dbFunctions: ["component_copy_and_change", "component_is_released"], source: "migration 0097; docs/BOM_CONSISTENCY.md §10 Step 4",
    async run(t) {
      const lists = (await t.api("getNamingLists", {})).json || {};
      const rel = t.one(`select c.id, c.name, c.part_number, c.type, c.attributes, c.name_size_id, c.name_variant from bom_components c where c.${ORG(t)} and c.lifecycle_status='active' and public.component_is_released(c.id)
        and c.name_size_id is not null and c.name_variant is null and c.type='sub_assembly' and exists (select 1 from bom_edges e where e.parent_id=c.id and e.effective_to is null) order by c.name limit 1`)
        || t.one(`select c.id, c.name, c.part_number, c.type, c.attributes, c.name_size_id, c.name_variant from bom_components c where c.${ORG(t)} and c.lifecycle_status='active' and public.component_is_released(c.id) and c.name_size_id is not null and c.name_variant is null order by c.name limit 1`);
      if (!rel) t.skip("no released article with name fields");
      const other = (lists.sizes || []).find((s) => s.id !== rel.name_size_id);
      const r1 = await t.api("saveComponentNaming", { component_id: rel.id, fields: { name_size_id: other?.id } });
      const now = t.one(`select name, name_size_id from bom_components where id='${rel.id}'`);
      t.expect("Changing a filled name field on a released article is refused", "refused, the field and the name stay", r1.status >= 400 && now.name_size_id === rel.name_size_id && now.name === rel.name, `${r1.status} ${JSON.stringify(r1.json).slice(0, 160)}`, { severity: "critical" });
      const r2 = await t.api("saveComponentNaming", { component_id: rel.id, fields: { supplier_description: "TEST AGENT supplier words" } });
      t.expect("Filling an empty field on a released article is allowed", "200, saved, the name stays", r2.status === 200 && t.one(`select supplier_description as s, name from bom_components where id='${rel.id}'`).s === "TEST AGENT supplier words" && t.one(`select name from bom_components where id='${rel.id}'`).name === rel.name, `${r2.status} ${JSON.stringify(r2.json).slice(0, 160)}`, { source: "docs/BOM_CONSISTENCY.md §10: filling an empty field is allowed" });
      await t.refused("saveComponentNaming", { component_id: rel.id, fields: { main_component_id: rel.id } }, "An assembly cannot be its own main part");
      await t.refused("saveComponentNaming", { component_id: rel.id, fields: { module_depth_mm: -5 } }, "Millimetres below 1 are refused");
      const same = await t.api("copyAndChange", { component_id: rel.id, fields: {} });
      t.expect("Copy and change with nothing changed is refused", "refused: the new article would get the same name", same.status >= 400, `${same.status} ${JSON.stringify(same.json).slice(0, 140)}`);
      const rowsBefore = t.sql(openLinks(rel.id));
      const holdersBefore = t.sql(`select id from bom_edges where child_id='${rel.id}' and effective_to is null order by id`).map((r) => r.id).join();
      const keysBefore = t.sql(`select id from planner_mappings where target_component_id='${rel.id}' and is_active order by id`).map((r) => r.id).join();
      const cc = await t.api("copyAndChange", { component_id: rel.id, fields: { name_variant: "TA9" } });
      const cid = cc.json?.copy?.id || cc.json?.copy?.component_id || (typeof cc.json?.copy === "string" ? cc.json.copy : null);
      const copy = cid && t.one(`select id, name, part_number, type, attributes, lifecycle_status, name_variant, public.component_is_released(id) as released from bom_components where id='${cid}'`);
      t.expect("Copy and change makes a new article with the changed field in its name", "200, a new part number, a name that differs and holds TA9", cc.status === 200 && !!copy && copy.part_number !== rel.part_number && copy.name !== rel.name && copy.name.includes("TA9") && copy.name_variant === "TA9", `${cc.status} ${JSON.stringify(cc.json).slice(0, 220)}; ${JSON.stringify(copy)}`, { severity: "high" });
      if (!copy) return;
      t.expect("The copy is a draft: nothing uses it yet", "not released", copy.released === false, `released ${copy.released}, status ${copy.lifecycle_status}`);
      t.expect("The copy has the same type and attributes", `${rel.type} ${JSON.stringify(rel.attributes)}`, copy.type === rel.type && JSON.stringify(copy.attributes) === JSON.stringify(rel.attributes), `${copy.type} ${JSON.stringify(copy.attributes)}`, { severity: "high" });
      const sig = (r) => r.map((x) => `${x.child_id}|${x.child_group_id}|${x.quantity}|${x.fitting_stage}`).sort().join(";");
      const copyRows = t.sql(openLinks(copy.id));
      t.expect("The copy holds the same open links", `${rowsBefore.length} rows`, sig(copyRows) === sig(rowsBefore), `${copyRows.length} rows`, { severity: "high" });
      if (copyRows.length) t.expect("A copy that holds open links is active", "active", copy.lifecycle_status === "active", copy.lifecycle_status, { severity: "high", source: "migration 0104: a retired part cannot hold an open link" });
      const orig = t.one(`select name, name_variant from bom_components where id='${rel.id}'`);
      t.expect("The old article, its holders and its keys are untouched", "same name, same holders, same keys", orig.name === rel.name && orig.name_variant === null && sig(t.sql(openLinks(rel.id))) === sig(rowsBefore)
        && t.sql(`select id from bom_edges where child_id='${rel.id}' and effective_to is null order by id`).map((r) => r.id).join() === holdersBefore
        && t.sql(`select id from planner_mappings where target_component_id='${rel.id}' and is_active order by id`).map((r) => r.id).join() === keysBefore, orig, { severity: "critical", source: "docs/BOM_CONSISTENCY.md §10: nothing moves on its own" });
      const twice = await t.api("copyAndChange", { component_id: rel.id, fields: { name_variant: "TA9" } });
      t.expect("A second copy with the same name is refused", "refused: that name is taken, use the article", twice.status >= 400, `${twice.status} ${JSON.stringify(twice.json).slice(0, 140)}`, { severity: "medium" });
    },
  },
  {
    id: "keys.proposals", group: "Planner keys and resolver", title: "Proposed actions for unmapped keys",
    covers: ["proposeKeyActions", "applyKeyProposals"], source: "docs/PLANNER_MAPPINGS.md, Proposed actions; _shared/key-proposal-core.mjs",
    async run(t) {
      const pr = await t.api("proposeKeyActions", {});
      const all = pr.json?.proposals || [];
      t.expect("The proposals are listed", "200 and a list", pr.status === 200 && Array.isArray(pr.json?.proposals), `${pr.status}`);
      const mappedAlready = all.filter((p) => t.one(`select 1 as x from planner_mappings where source_type='${p.source_type}' and source_key='${p.source_key.replace(/'/g, "''")}' and is_active and match='exact'`));
      t.expect("No proposal is made for a key that is mapped", "none", mappedAlready.length === 0, mappedAlready.map((p) => p.source_key));
      const pick = all.find((p) => p.kind === "map") || all.find((p) => p.kind === "variant");
      const open = all.find((p) => p.kind === "open" || p.kind === "waits");
      const maps = () => n(t.one(`select count(*) as n from planner_mappings where ${ORG(t)} and is_active`).n);
      const parts = () => n(t.one(`select count(*) as n from bom_components where ${ORG(t)}`).n);
      if (open) {
        const m0 = maps(), c0 = parts();
        const r = await t.api("applyKeyProposals", { items: [{ source_type: open.source_type, source_key: open.source_key, fingerprint: open.fingerprint }] });
        t.expect(`A key with nothing proposed (${open.kind}) is skipped`, "skipped, nothing mapped or made", r.status === 200 && r.json.results?.[0]?.status === "skipped" && maps() === m0 && parts() === c0, `${r.status} ${JSON.stringify(r.json?.results).slice(0, 160)}`, { severity: "high" });
      }
      if (!pick) t.skip("no key has a map or copy proposal in this data");
      const m0 = maps(), c0 = parts();
      const stale = await t.api("applyKeyProposals", { items: [{ source_type: pick.source_type, source_key: pick.source_key, fingerprint: "stale" }] });
      t.expect("A proposal that changed since it was shown is not applied", "skipped, nothing mapped or made", stale.status === 200 && stale.json.results?.[0]?.status === "skipped" && maps() === m0 && parts() === c0, `${stale.status} ${JSON.stringify(stale.json?.results).slice(0, 160)}`, { severity: "critical" });
      const before = await t.resolve(pick.source_type, pick.source_key);
      const ap = await t.api("applyKeyProposals", { items: [{ source_type: pick.source_type, source_key: pick.source_key, fingerprint: pick.fingerprint }] });
      const res = ap.json?.results?.[0];
      const after = await t.resolve(pick.source_type, pick.source_key);
      t.expect(`Applying "${pick.kind}" for ${pick.source_key} maps the key`, "mapped, and the resolver answers ok where it did not before", ap.status === 200 && res?.status === "mapped" && before.status !== "ok" && after.status === "ok" && after.lines.length > 0, `${ap.status} ${JSON.stringify(res).slice(0, 200)}; before ${before.status}, after ${after.status}`, { severity: "critical" });
      const created = ap.json?.created || [];
      if (pick.kind === "variant") {
        const st = created.map((c) => t.one(`select lifecycle_status as s, (select count(*) from bom_edges e where e.parent_id=b.id and e.effective_to is null)::int as rows from bom_components b where id='${c.id}'`));
        t.expect("The parts a copy proposal makes are active and listed as needing a supplier and a cost", "each new part active and in needs_attention", created.length > 0 && st.every((x) => x.s === "active") && (ap.json.needs_attention || []).length === created.length, `${created.length} made; ${JSON.stringify(st)}`, { severity: "high" });
      } else {
        t.expect("A map proposal makes no new part", "no new article", parts() === c0 && created.length === 0, `${parts() - c0} new`);
      }
      const again = await t.api("applyKeyProposals", { items: [{ source_type: pick.source_type, source_key: pick.source_key, fingerprint: pick.fingerprint }] });
      const one = n(t.one(`select count(*) as n from planner_mappings where source_type='${pick.source_type}' and source_key='${pick.source_key.replace(/'/g, "''")}' and is_active`).n);
      t.expect("Applying it a second time maps nothing twice", "skipped, one active mapping", again.json?.results?.[0]?.status === "skipped" && one === 1, `${JSON.stringify(again.json?.results).slice(0, 140)}; ${one} active mappings`, { severity: "high" });
      const now = (await t.api("proposeKeyActions", {})).json?.proposals || [];
      t.expect("The key is no longer proposed", "gone from the list", !now.some((p) => p.source_type === pick.source_type && p.source_key === pick.source_key), "still listed");
      await t.refused("applyKeyProposals", { items: [] }, "Apply with nothing chosen is refused");
      t.allowKeys((d) => d.key.includes(pick.source_key), "the key that was mapped");
    },
  },
  {
    id: "tree.condition_and_retired", group: "BOM tree", title: "A link's condition; closing the links of a retired part",
    covers: ["setEdgeCondition", "closeRetiredLinks", "checkBomConsistency"], source: "portal-api setEdgeCondition (PROP-033); docs/BOM_CONSISTENCY.md §6 closeRetiredLinks",
    async run(t) {
      const x = await newPart(t, "TEST AGENT cond holder", "sub_assembly");
      const p1 = await newPart(t, "TEST AGENT cond part A"), p2 = await newPart(t, "TEST AGENT cond part B");
      await t.must("addBomEdge", { parent_id: x.id, child_id: p1.id, quantity: 1 });
      await t.must("addBomEdge", { parent_id: x.id, child_id: p2.id, quantity: 1 });
      const e = linkTo(t, x.id, p1.id);
      await t.must("setEdgeCondition", { edge_id: e.id, variant_condition: { colour: "white" } }, "A condition is saved on a link");
      t.expect("The link carries the condition", `{"colour":"white"}`, JSON.stringify(t.one(`select variant_condition as c from bom_edges where id='${e.id}'`).c) === `{"colour":"white"}`, t.one(`select variant_condition as c from bom_edges where id='${e.id}'`).c);
      await t.must("setEdgeCondition", { edge_id: e.id, variant_condition: null }, "The condition is taken off");
      t.expect("The link has no condition again", "null", t.one(`select variant_condition as c from bom_edges where id='${e.id}'`).c === null, t.one(`select variant_condition as c from bom_edges where id='${e.id}'`).c);
      await t.refused("setEdgeCondition", { variant_condition: { colour: "white" } }, "A condition without a link is refused");
      const v = t.one(`select e.id, v.name from bom_edges e join bom_components v on v.id=e.parent_id where v.${ORG(t)} and v.variant_of_id is not null and v.lifecycle_status='active' and e.effective_to is null and e.child_id is not null order by v.name, e.id limit 1`);
      if (v) {
        const r = await t.api("setEdgeCondition", { edge_id: v.id, variant_condition: { colour: "white" } });
        const c = t.one(`select variant_condition as c from bom_edges where id='${v.id}'`).c;
        t.expect("A stocked variant's link takes no condition", "refused, the link stays without one", r.status >= 400 && c === null, `${r.status} ${JSON.stringify(r.json).slice(0, 120)}; condition ${JSON.stringify(c)}`, { severity: "high", source: "_shared/variant-change-core.mjs planVariants: a stocked variant cannot hold a condition", fix: "Refuse setEdgeCondition when the link's parent is a stocked variant (variant_of_id) or a generic that has stocked variants." });
        const gl = t.one(`select e.id from bom_edges e where e.parent_id=(select variant_of_id from bom_components where id=(select parent_id from bom_edges where id='${v.id}')) and e.effective_to is null and e.child_id is not null order by e.id limit 1`);
        if (gl) await t.refused("setEdgeCondition", { edge_id: gl.id, variant_condition: { colour: "white" } }, "A generic with stocked variants takes no condition on a link either", { because: "stocked variant", severity: "high" });
        if (c !== null) t.exec(`set session_replication_role = replica; update bom_edges set variant_condition = null where id='${v.id}'`);
      }
      // Closing links: only a retired part's links, never an active assembly's.
      const live = await t.must("closeRetiredLinks", { component_ids: [x.id] }, "Close retired links answers for an active assembly");
      t.expect("An active assembly's links are never closed here", "0 closed, both links open", live.closed === 0 && t.sql(openLinks(x.id)).length === 2, `${live.closed} closed; ${t.sql(openLinks(x.id)).length} open`, { severity: "critical" });
      // A retired part that still holds links can only come from older data.
      t.exec(`set session_replication_role = replica; update bom_components set lifecycle_status='inactive' where id='${x.id}'`);
      const listed = ((await t.api("checkBomConsistency")).json?.retired_in_use || (await t.api("checkBomConsistency")).json?.retired || []);
      const cl = await t.must("closeRetiredLinks", { component_ids: [x.id] }, "Close retired links is saved");
      const left = t.sql(openLinks(x.id)).length;
      const reasons = t.sql(`select closed_reason from bom_edges where parent_id='${x.id}'`).map((r) => r.closed_reason);
      t.expect("The retired part's links are closed with the reason retired", "2 closed, none open, reason retired", cl.closed === 2 && left === 0 && reasons.every((r) => r === "retired"), `${cl.closed} closed, ${left} open, reasons ${reasons.join()}`, { severity: "high", source: "migration 0083: closed_reason retired, so restoring reopens them" });
      await t.must("setComponentStatus", { component_id: x.id, lifecycle_status: "active" }, "The part is set active again");
      t.expect("Restoring the part reopens the links that were closed", "2 open links", t.sql(openLinks(x.id)).length === 2, `${t.sql(openLinks(x.id)).length} open`, { severity: "high", source: "migration 0083: reactivating reopens them" });
      await t.refused("closeRetiredLinks", { component_ids: [] }, "Close with nothing chosen is refused");
      void listed;
    },
  },
  {
    id: "keys.report_seen", group: "Planner keys and resolver", title: "Order Operations reports the keys it sees",
    covers: ["reportStorefrontKeys", "listStorefrontKeys", "listPlannerCatalog"], dbFunctions: ["planner_catalog_report_seen"], source: "migration 0082; docs/PLANNER_MAPPINGS.md, Storefront-only keys",
    async run(t) {
      const cat = () => n(t.one(`select count(*) as n from planner_catalog_entries where ${ORG(t)}`).n);
      const known = t.one(`select source_type, source_key from planner_catalog_entries where ${ORG(t)} order by source_key limit 1`);
      if (!known) t.skip("the catalogue is empty");
      const fresh = { source_type: known.source_type, source_key: "test_agent_reported_key" };
      const c0 = cat();
      const user = await t.api("reportStorefrontKeys", { contract_version: 1, keys: [fresh] });
      t.expect("A signed-in person cannot report keys: it is Order Operations' call", "refused, nothing added", user.status >= 400 && cat() === c0, `${user.status}; ${cat() - c0} added`, { severity: "high" });
      const r = await t.svc("reportStorefrontKeys", { contract_version: 1, keys: [fresh, known, fresh] });
      const row = t.one(`select storefront_only from planner_catalog_entries where source_type='${fresh.source_type}' and source_key='${fresh.source_key}'`);
      t.expect("A key Order Operations sees for the first time is added to the catalogue once", "received 2, added 1, one new catalogue row, not storefront only", r.status === 200 && r.json.received === 2 && r.json.added === 1 && cat() === c0 + 1 && row?.storefront_only === false, `${r.status} ${JSON.stringify(r.json)}; ${cat() - c0} new rows`, { severity: "high" });
      const r2 = await t.svc("reportStorefrontKeys", { contract_version: 1, keys: [fresh] });
      t.expect("Reporting it again adds nothing", "added 0", r2.status === 200 && r2.json.added === 0 && cat() === c0 + 1, `${r2.status} ${JSON.stringify(r2.json)}`);
      const un = await t.resolve(fresh.source_type, fresh.source_key);
      t.expect("A reported key that nobody mapped does not resolve", "missing or inactive mapping", un.status !== "ok", un.status, { severity: "high" });
      const pr = (await t.api("proposeKeyActions", {})).json?.proposals || [];
      t.expect("The new key shows up for a person to act on", "listed among the proposals", pr.some((p) => p.source_key === fresh.source_key), `${pr.length} proposals, the key is not among them`, { severity: "medium", source: "docs/PLANNER_MAPPINGS.md, Proposed actions: every unmapped key gets map, copy, storefront only or open" });
      const marked = { source_type: known.source_type, source_key: "test_agent_marked_key", mark: { reason: "test agent: marked in Order Operations", by_name: "Test Agent", at: new Date().toISOString() } };
      const r3 = await t.svc("reportStorefrontKeys", { contract_version: 1, keys: [marked] });
      const mrow = t.one(`select storefront_only, storefront_only_reason from planner_catalog_entries where source_type='${marked.source_type}' and source_key='${marked.source_key}'`);
      t.expect("A key Order Operations had marked storefront only arrives with its mark", "storefront only, with the reason", r3.status === 200 && mrow?.storefront_only === true && /test agent/.test(mrow.storefront_only_reason || ""), `${r3.status} ${JSON.stringify(r3.json)}; ${JSON.stringify(mrow)}`, { source: "migration 0082: adopted marks" });
      const mappedKey = t.one(`select source_type, source_key from planner_mappings where ${ORG(t)} and is_active and match='exact' order by source_key limit 1`);
      if (mappedKey) {
        await t.svc("reportStorefrontKeys", { contract_version: 1, keys: [{ ...mappedKey, mark: { reason: "test agent: must not stick", at: new Date().toISOString() } }] });
        const both = t.one(`select storefront_only from planner_catalog_entries where source_type='${mappedKey.source_type}' and source_key='${mappedKey.source_key.replace(/'/g, "''")}'`);
        t.expect("A mark from Order Operations never lands on a mapped key", "not storefront only", !both || both.storefront_only === false, JSON.stringify(both), { severity: "critical", source: "migration 0082: mapped or storefront only, never both" });
      }
      const badv = await t.svc("reportStorefrontKeys", { contract_version: 99, keys: [fresh] });
      t.expect("Another contract version is refused", "4xx", badv.status >= 400 && badv.status < 500, `${badv.status}`);
      const badk = await t.svc("reportStorefrontKeys", { contract_version: 1, keys: [{ source_type: "no_such_type", source_key: "x" }] });
      t.expect("A key with an unknown type is refused", "4xx, nothing added", badk.status >= 400 && badk.status < 500 && cat() === c0 + 2, `${badk.status}`);
      t.allowKeys((d) => /test_agent_/.test(d.key), "the reported test keys");
    },
  },
];
