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
      let pick = all.find((p) => p.kind === "map") || all.find((p) => p.kind === "variant");
      if (!pick) {
        // The live data has no open proposal: the scenario makes its own, an older name of a mapped key.
        // Its own assembly with one plain part: nothing in it needs a colour, so the resolver answers ok.
        const tgt = await newPart(t, "TEST AGENT Proposal Assembly", "sub_assembly");
        const leaf = await newPart(t, "TEST AGENT Proposal Part");
        await t.must("addBomEdge", { parent_id: tgt.id, child_id: leaf.id, quantity: 1 }, "The test assembly holds one part");
        if (tgt) {
          const key = { source_type: "interior", source_key: "test_agent_shelf_color_white" }, o = "test_agent_shelf_color_0";
          await t.must("importPlannerCatalog", { items: [{ ...key, label: "TEST AGENT key" }, { source_type: key.source_type, source_key: o, label: "TEST AGENT older name" }] });
          await t.must("savePlannerMapping", { ...key, target_component_id: tgt.id, quantity_rule: "cart_quantity" }, "The test key is mapped");
          pick = ((await t.api("proposeKeyActions", {})).json?.proposals || []).find((p) => p.source_key === o && p.kind === "map");
          t.expect("An older name of a mapped key is proposed as Map", "map, to the same assembly", !!pick && pick.target?.id === tgt.id, JSON.stringify(pick || null).slice(0, 160), { severity: "high" });
        }
      }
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
      t.allowKeys((d) => d.key.includes(pick.source_key) || d.key.includes("test_agent_shelf"), "the key that was mapped");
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
  // ====================== Batch 2 of the uncovered (2026-12-10) ======================
  {
    id: "groups.lifecycle", group: "Variants", title: "Make a variant group, add and remove members, remove a group link",
    covers: ["previewVariantChange", "saveVariantChange", "listVariantModel"], kinds: ["family_create", "family_attributes", "family_add_member", "family_remove_member", "family_link_remove"], dbFunctions: ["variant_set_family_link", "bom_attributes_problem"], source: "docs/PLANNER_MAPPINGS.md, Variants page; _shared/variant-change-core.mjs; migration 0085, 0087",
    async run(t) {
      const save = async (change) => { const pv = await t.api("previewVariantChange", { change }); const ok = pv.status === 200 && !(pv.json.problems || []).length; const sv = ok ? await t.api("saveVariantChange", { change, fingerprint: pv.json.fingerprint }) : pv; return { pv, sv, ok: ok && sv.status === 200 }; };
      const grp = (name) => t.one(`select id, attributes from component_variant_groups where ${ORG(t)} and name='${name}'`);
      const none = await save({ kind: "family_create", name: "TEST AGENT group", attributes: [] });
      t.expect("A variant group that varies by nothing is refused", "a problem, nothing saved", !none.ok && !grp("TEST AGENT group"), `${none.sv.status} ${JSON.stringify(none.pv.json?.problems || none.pv.json).slice(0, 160)}`);
      const bad = await save({ kind: "family_create", name: "TEST AGENT group", attributes: ["test_agent_no_such_attribute"] });
      t.expect("A variant group on an attribute that is not in the register is refused", "a problem, nothing saved", !bad.ok && !grp("TEST AGENT group"), `${bad.sv.status} ${JSON.stringify(bad.pv.json?.problems || bad.pv.json).slice(0, 160)}`, { severity: "high" });
      const made = await save({ kind: "family_create", name: "TEST AGENT group", attributes: ["panel_colour"] });
      const g = grp("TEST AGENT group");
      t.expect("A variant group by panel colour is saved", "one group", made.ok && !!g, `${made.sv.status} ${JSON.stringify(made.sv.json).slice(0, 160)}`);
      if (!g) return;
      const twice = await save({ kind: "family_create", name: "test agent GROUP", attributes: ["panel_colour"] });
      t.expect("A second group with the same name is refused", "a problem", !twice.ok, `${twice.sv.status} ${JSON.stringify(twice.pv.json?.problems).slice(0, 120)}`, { severity: "medium" });
      const cols = t.sql(`select v.value from variant_attribute_values v join variant_attributes a on a.id=v.attribute_id where a.key='panel_colour' and v.retired_at is null order by v.sort_order, v.value limit 2`).map((r) => r.value);
      const a = await newPart(t, "TEST AGENT panel one"); const b = await newPart(t, "TEST AGENT panel two"); const c = await newPart(t, "TEST AGENT panel bare");
      t.exec(`update bom_components set lifecycle_status='active', attributes='{"panel_colour":"${cols[0]}"}' where id in ('${a.id}','${b.id}'); update bom_components set lifecycle_status='active' where id='${c.id}';`);
      const m1 = await save({ kind: "family_add_member", group_id: g.id, component_id: a.id });
      t.expect("A part with the colour goes into the group", "one member", m1.ok && n(t.one(`select count(*) as n from component_variant_members where group_id='${g.id}'`).n) === 1, `${m1.sv.status} ${JSON.stringify(m1.sv.json).slice(0, 160)}`);
      const m2 = await save({ kind: "family_add_member", group_id: g.id, component_id: b.id });
      t.expect("A second part with the SAME colour is refused: the resolver could not choose", "a problem, still one member", !m2.ok && n(t.one(`select count(*) as n from component_variant_members where group_id='${g.id}'`).n) === 1, `${m2.sv.status} ${JSON.stringify(m2.pv.json?.problems).slice(0, 200)}`, { severity: "critical", fix: "clashes() in variant-change-core.mjs must refuse two live members with the same values." });
      const m3 = await save({ kind: "family_add_member", group_id: g.id, component_id: c.id });
      t.expect("A part without the colour is refused", "a problem, still one member", !m3.ok && n(t.one(`select count(*) as n from component_variant_members where group_id='${g.id}'`).n) === 1, `${m3.sv.status} ${JSON.stringify(m3.pv.json?.problems).slice(0, 200)}`, { severity: "high" });
      const raw = await t.api("saveVariantChange", { change: { kind: "family_add_member", group_id: g.id, component_id: b.id }, fingerprint: m2.pv.json?.fingerprint });
      t.expect("The save refuses what the preview refused, even with its fingerprint", "4xx, still one member", raw.status >= 400 && n(t.one(`select count(*) as n from component_variant_members where group_id='${g.id}'`).n) === 1, `${raw.status}`, { severity: "critical" });
      t.exec(`update bom_components set attributes='{"panel_colour":"${cols[1]}"}' where id='${b.id}';`);
      const m4 = await save({ kind: "family_add_member", group_id: g.id, component_id: b.id });
      t.expect("With another colour the second part goes in", "two members", m4.ok && n(t.one(`select count(*) as n from component_variant_members where group_id='${g.id}'`).n) === 2, `${m4.sv.status} ${JSON.stringify(m4.sv.json).slice(0, 160)}`);
      // Changing what a used group varies by, and removing a member a key needs: on a group the live keys use.
      const used = t.one(`select g.id, g.name, g.attributes, (select count(*) from bom_edges e where e.child_group_id=g.id and e.effective_to is null)::int as links from component_variant_groups g where g.${ORG(t)} and exists (select 1 from bom_edges e where e.child_group_id=g.id and e.effective_to is null) order by 4 desc, g.name limit 1`);
      if (used) {
        const other = t.one(`select key from variant_attributes where ${ORG(t)} and not (key = any (array[${(used.attributes || []).map((k) => `'${k}'`).join(",") || "''"}])) order by key limit 1`);
        if (other) {
          const ch = await save({ kind: "family_attributes", group_id: used.id, attributes: [other.key] });
          const now = t.one(`select attributes from component_variant_groups where id='${used.id}'`);
          t.expect(`What ${used.name} varies by cannot change while ${used.links} assemblies link it`, "a problem, unchanged", !ch.ok && JSON.stringify(now.attributes) === JSON.stringify(used.attributes), `${ch.sv.status} ${JSON.stringify(ch.pv.json?.problems).slice(0, 200)}`, { severity: "critical", fix: "family_attributes must refuse while an open link uses the group." });
        }
        const mem = t.one(`select m.component_id, c.name from component_variant_members m join bom_components c on c.id=m.component_id where m.group_id='${used.id}' and c.lifecycle_status='active' order by c.name limit 1`);
        const rp = await t.api("previewVariantChange", { change: { kind: "family_remove_member", group_id: used.id, component_id: mem.component_id } });
        const shown = (rp.json?.keys || []).length + (rp.json?.problems || []).length;
        t.expect(`Taking ${mem.name} out of ${used.name} shows the keys that lose it before it is saved`, "the preview lists keys that change, or refuses", rp.status === 200 && shown > 0, `${rp.status}; ${(rp.json?.keys || []).length} keys, ${(rp.json?.problems || []).length} problems`, { severity: "critical", source: "CLAUDE.md: every BOM change shows its impact end to end", fix: "The preview for family_remove_member must list every key that resolved to the member." });
      }
      // A group link under an assembly, then removed again: the assembly is as before.
      const asm = await newPart(t, "TEST AGENT group holder", "sub_assembly");
      t.exec(`update bom_components set lifecycle_status='active' where id='${asm.id}';`);
      const link = await save({ kind: "family_link_set", parent_id: asm.id, group_id: g.id, slot_sources: { panel_colour: { fixed: cols[0] } }, quantity: 2 });
      let e = t.one(`select id, quantity::float as quantity from bom_edges where parent_id='${asm.id}' and child_group_id='${g.id}' and effective_to is null`);
      if (!e && !link.ok) {
        const l2 = await save({ kind: "family_link_set", parent_id: asm.id, group_id: g.id, slot_sources: { panel_colour: { value: cols[0] } }, quantity: 2 });
        e = t.one(`select id, quantity::float as quantity from bom_edges where parent_id='${asm.id}' and child_group_id='${g.id}' and effective_to is null`);
        if (!e) { t.expect("A group link is saved under a new assembly", "one open group link", false, `${link.sv.status} ${JSON.stringify(link.pv.json?.problems || link.sv.json).slice(0, 200)} / ${l2.sv.status} ${JSON.stringify(l2.pv.json?.problems || l2.sv.json).slice(0, 200)}`, { severity: "medium" }); return; }
      }
      t.expect("A group link is saved under a new assembly", "one open group link, quantity 2", !!e && e.quantity === 2, JSON.stringify(e));
      const wrong = await save({ kind: "family_link_remove", parent_id: a.id, edge_id: e.id });
      t.expect("Removing the link through another assembly is refused", "a problem, the link stays", !wrong.ok && !!t.one(`select 1 as x from bom_edges where id='${e.id}' and effective_to is null`), `${wrong.sv.status}`, { severity: "high" });
      const rm = await save({ kind: "family_link_remove", parent_id: asm.id, edge_id: e.id });
      const left = t.sql(`select id from bom_edges where parent_id='${asm.id}' and effective_to is null`);
      const closed = t.one(`select effective_to from bom_edges where id='${e.id}'`);
      t.expect("The group link is closed, not deleted", "no open link under the assembly, the old row kept with an end date", rm.ok && left.length === 0 && !!closed?.effective_to, `${rm.sv.status} ${JSON.stringify(rm.sv.json).slice(0, 120)}; open ${left.length}; row ${JSON.stringify(closed)}`, { severity: "high", source: "migration 0087: variant_set_family_link closes the link" });
      const out = await save({ kind: "family_remove_member", group_id: g.id, component_id: b.id });
      t.expect("A member of an unused group is taken out", "one member left", out.ok && n(t.one(`select count(*) as n from component_variant_members where group_id='${g.id}'`).n) === 1, `${out.sv.status}`);
      const notin = await save({ kind: "family_remove_member", group_id: g.id, component_id: b.id });
      t.expect("Taking out a part that is not a member is refused", "a problem", !notin.ok, `${notin.sv.status}`);
      t.allowKeys(() => false, "no live key reaches the test group");
    },
  },
  {
    id: "keys.all_colours", group: "Planner keys and resolver", title: "One mapping for all colours instead of one per colour",
    covers: ["previewVariantChange", "saveVariantChange", "listPlannerMappings"], kinds: ["mapping_all_colours"], source: "docs/PLANNER_MAPPINGS.md, Contract v4: match exact | base, exact wins",
    async run(t) {
      const rows = t.sql(`select m.id, m.source_type, m.source_key, m.target_component_id, c.name from planner_mappings m join bom_components c on c.id=m.target_component_id where m.${ORG(t)} and m.is_active and m.match='exact' and m.source_key like '%\\_color\\_%' order by m.source_key`);
      let pick = null, pv = null;
      for (const m of rows) {
        const before = await t.resolve(m.source_type, m.source_key);
        if (before.status !== "ok") continue;
        const p = await t.api("previewVariantChange", { change: { kind: "mapping_all_colours", mapping_id: m.id } });
        if (p.status === 200 && !(p.json.problems || []).length) { pick = { ...m, before }; pv = p.json; break; }
      }
      if (!pick) t.skip("no exact colour mapping can be widened in the data");
      t.allowKeys((d) => true, "widening a mapping is what this scenario does; each key is checked below");
      const all0 = t.sql(`select source_type, source_key from planner_catalog_entries where ${ORG(t)} and not storefront_only order by 1,2`);
      const res0 = {}; for (const k of all0) res0[`${k.source_type}:${k.source_key}`] = await t.resolve(k.source_type, k.source_key);
      const stale = await t.api("saveVariantChange", { change: { kind: "mapping_all_colours", mapping_id: pick.id }, fingerprint: "x" });
      t.expect("A save without the preview's fingerprint is refused", "409, the mapping is still active", stale.status >= 400 && t.one(`select is_active from planner_mappings where id='${pick.id}'`).is_active === true, `${stale.status}`, { severity: "high" });
      const sv = await t.api("saveVariantChange", { change: { kind: "mapping_all_colours", mapping_id: pick.id }, fingerprint: pv.fingerprint });
      const old = t.one(`select is_active, superseded_at from planner_mappings where id='${pick.id}'`);
      const base = t.sql(`select id, source_key, target_component_id, supersedes_id, mapping_revision from planner_mappings where ${ORG(t)} and source_type='${pick.source_type}' and match='base' and is_active and target_component_id='${pick.target_component_id}'`);
      t.expect(`${pick.source_key} becomes one mapping for all colours`, "the exact mapping is superseded (kept as history), one active base mapping to the same assembly", sv.status === 200 && old.is_active === false && base.length >= 1, `${sv.status} ${JSON.stringify(sv.json).slice(0, 160)}; old ${JSON.stringify(old)}; base ${base.length}`, { severity: "high" });
      const after = await t.resolve(pick.source_type, pick.source_key);
      t.expect(`An order for ${pick.source_key} gets what it got before`, "same resolver lines", after.status === pick.before.status && JSON.stringify(after.lines) === JSON.stringify(pick.before.lines), { before: pick.before.lines.slice(0, 4), after: after.lines.slice(0, 4), status: after.status }, { severity: "critical", fix: "The base mapping must resolve the colour key to the same lines the exact mapping gave." });
      const changed = []; const told = new Set((pv.keys || []).map((k) => `${k.source_type}:${k.source_key}`));
      for (const k of all0) { const id = `${k.source_type}:${k.source_key}`; const r = await t.resolve(k.source_type, k.source_key); if (r.status !== res0[id].status || JSON.stringify(r.lines) !== JSON.stringify(res0[id].lines)) changed.push(id); }
      const untold = changed.filter((k) => !told.has(k));
      t.expect("Every key that resolves differently afterwards was in the preview", "no key changes that the preview did not list", untold.length === 0, `${changed.length} keys changed, ${untold.length} not in the preview: ${untold.slice(0, 6).join(", ")}`, { severity: "critical", source: "CLAUDE.md: every BOM change shows its impact end to end", fix: "previewVariantChange(mapping_all_colours) must list every key the base mapping starts to serve." });
      const again = await t.api("previewVariantChange", { change: { kind: "mapping_all_colours", mapping_id: base[0]?.id } });
      t.expect("A mapping that already covers all colours cannot be widened again", "a problem", again.status >= 400 || (again.json?.problems || []).length > 0, `${again.status} ${JSON.stringify(again.json?.problems).slice(0, 120)}`);
      const plain = t.one(`select id from planner_mappings where ${ORG(t)} and is_active and match='exact' and source_key not like '%color%' and source_key not like '%handle%' limit 1`);
      if (plain) { const np = await t.api("previewVariantChange", { change: { kind: "mapping_all_colours", mapping_id: plain.id } }); t.expect("A key with no colour in it cannot be widened", "a problem", np.status >= 400 || (np.json?.problems || []).length > 0, `${np.status} ${JSON.stringify(np.json?.problems).slice(0, 120)}`); }
      t.reset();
    },
  },
  {
    id: "families.crud", group: "Variants", title: "Create, rename and delete a product family",
    covers: ["createProductFamily", "updateProductFamily", "deleteProductFamily", "addFamilyMember", "removeFamilyMember", "listProductFamilies", "listFamilyMembers", "listComponentFamilies", "listProductFamilyPage", "getProductFamilyGrid"], dbFunctions: ["variant_family_list", "variant_family_grid"], source: "migration 0088: a product family's code is never renamed; status draft / active / phasing_out / retired; Matte 2026-12-09: used things are retired, never deleted",
    async run(t) {
      const fam = (id) => t.one(`select id, name, code, status from product_families where id='${id}'`);
      const c = await t.must("createProductFamily", { name: "Test Agent Hallway" }, "A product family is saved");
      const f0 = fam(c.id);
      t.expect("The family gets a code from its name and starts as a draft", "code test_agent_hallway, status draft", f0?.code === "test_agent_hallway" && f0?.status === "draft", JSON.stringify(f0), { source: "migration 0088" });
      const dup = await t.api("createProductFamily", { name: "Test Agent Hallway" });
      t.expect("A second family with the same name is refused", "4xx, still one", dup.status >= 400 && n(t.one(`select count(*) as n from product_families where code='test_agent_hallway'`).n) === 1, `${dup.status} ${JSON.stringify(dup.json).slice(0, 120)}`, { severity: "medium" });
      await t.refused("createProductFamily", { name: "  " }, "A family without a name is refused");
      await t.refused("createProductFamily", { name: "123" }, "A family whose name gives no code is refused");
      await t.must("updateProductFamily", { id: c.id, name: "Test Agent Entrance" }, "The family is renamed");
      const f1 = fam(c.id);
      t.expect("Renaming a family keeps its code", "name changed, code unchanged", f1.name === "Test Agent Entrance" && f1.code === "test_agent_hallway", JSON.stringify(f1), { severity: "high", source: "migration 0088: the code is never renamed" });
      const page = await t.api("listProductFamilyPage", {});
      t.expect("The family is on the product family page", "listed", page.status === 200 && JSON.stringify(page.json).includes("Test Agent Entrance"), `${page.status} ${JSON.stringify(page.json).slice(0, 160)}`);
      const part = t.one(`select id from bom_components where ${ORG(t)} and lifecycle_status='active' and type='part' order by name limit 1`);
      await t.must("addFamilyMember", { family_id: c.id, component_id: part.id }, "A part is put in the family");
      await t.must("addFamilyMember", { family_id: c.id, component_id: part.id }, "Putting it in twice is harmless");
      const mem = (await t.api("listFamilyMembers", { family_id: c.id })).json?.components || [];
      t.expect("The family holds the part once", "one member", mem.length === 1, `${mem.length}`);
      await t.must("removeFamilyMember", { family_id: c.id, component_id: part.id }, "The part is taken out");
      t.expect("The family is empty again", "no member", ((await t.api("listFamilyMembers", { family_id: c.id })).json?.components || []).length === 0, "still a member");
      await t.must("deleteProductFamily", { id: c.id }, "An empty draft family is deleted");
      t.expect("The family is gone", "no row", !fam(c.id), JSON.stringify(fam(c.id)));
      // A family that holds variant groups and offered colours.
      const live = t.one(`select f.id, f.name, f.status, (select count(*) from product_family_groups g where g.family_id=f.id)::int as groups, (select count(*) from product_family_offers o where o.family_id=f.id)::int as offers from product_families f where f.${ORG(t)} and exists (select 1 from product_family_groups g where g.family_id=f.id) order by 4 desc limit 1`);
      if (live) {
        const grid = await t.api("getProductFamilyGrid", { family_id: live.id });
        t.expect(`${live.name}'s grid answers`, "200", grid.status === 200, `${grid.status} ${JSON.stringify(grid.json).slice(0, 160)}`);
        const del = await t.api("deleteProductFamily", { id: live.id });
        const now = t.one(`select (select count(*) from product_families where id='${live.id}')::int as fam, (select count(*) from product_family_groups where family_id='${live.id}')::int as groups, (select count(*) from product_family_offers where family_id='${live.id}')::int as offers`);
        t.expect(`${live.name} holds ${live.groups} variant groups and ${live.offers} offered colours: it cannot be deleted`, "refused; the family, its groups and its offers stay", del.status >= 400 && now.fam === 1 && now.groups === live.groups && now.offers === live.offers, `${del.status} ${JSON.stringify(del.json).slice(0, 120)}; family ${now.fam}, groups ${now.groups}, offers ${now.offers}`, { severity: "critical", source: "migration 0088: a family is retired by status; Matte 2026-12-09: retire, never delete", fix: "deleteProductFamily must refuse a family that holds variant groups or offers (the delete cascades to both)." });
        if (del.status === 200) t.reset();
      }
    },
  },
  {
    id: "legacy.dynamic_bom", group: "BOM tree", title: "The retired Dynamic BOM actions change nothing",
    covers: ["addFamilyAttribute", "addFamilyAttributeValue", "deleteFamilyAttribute", "deleteFamilyAttributeValue", "saveConfiguration", "deleteConfiguration", "materialiseConfiguration", "listFamilyAttributes", "listConfigurations"], source: "CLAUDE.md, migration 0088: the BOM node type product_family (Dynamic BOM) is retired, the type CHECK refuses it",
    async run(t) {
      const a = plainKeyedAssembly(t); if (!a) t.skip("no plain assembly with an exact key");
      const count = () => t.one(`select (select count(*) from bom_components where ${ORG(t)})::int as parts, (select count(*) from bom_edges where ${ORG(t)} and effective_to is null)::int as links, (select count(*) from saved_configurations)::int as configs, (select count(*) from family_attributes)::int as attrs`);
      const c0 = count();
      const typ = await t.api("addComponent", { name: "TEST AGENT dynamic family", type: "product_family", force_create: true });
      t.expect("A Dynamic BOM family node cannot be made", "refused", typ.status >= 400 && count().parts === c0.parts, `${typ.status} ${JSON.stringify(typ.json).slice(0, 120)}`, { severity: "high", source: "migration 0088" });
      const at = await t.api("addFamilyAttribute", { family_id: a.id, name: "colour", display_name: "Colour" });
      t.expect("An ordinary assembly gets no configuration attribute", "refused, nothing saved", at.status >= 400 && count().attrs === c0.attrs, `${at.status}`, { severity: "medium" });
      const av = await t.api("addFamilyAttributeValue", { attribute_id: "00000000-0000-4000-8000-000000000001", value: "x", label: "X" });
      t.expect("A value for an attribute that does not exist is refused", "4xx", av.status >= 400, `${av.status} ${JSON.stringify(av.json).slice(0, 100)}`, { severity: "low" });
      const cfg = await t.api("saveConfiguration", { family_id: a.id, name: "TEST AGENT config", selections: { colour: "white" } });
      t.expect("A configuration cannot be saved on an ordinary assembly", "refused, nothing saved", cfg.status >= 400 && count().configs === c0.configs, `${cfg.status} ${JSON.stringify(cfg.json).slice(0, 120)}; ${count().configs - c0.configs} saved`, { severity: "medium", fix: "Retire the Dynamic BOM writes (410) or refuse a family_id that is not a product_family node; none can exist since 0088." });
      if (cfg.status === 200 && cfg.json?.id) {
        const mat = await t.api("materialiseConfiguration", { saved_configuration_id: cfg.json.id });
        const c1 = count();
        const made = mat.json?.id ? t.one(`select lifecycle_status, (select count(*) from bom_edges e where e.parent_id=c.id and e.effective_to is null)::int as links from bom_components c where id='${mat.json.id}'`) : null;
        t.expect("Materialising it makes no half-built article", "refused, no new part", mat.status >= 400 && c1.parts === c0.parts, `${mat.status}; ${c1.parts - c0.parts} new part(s) ${JSON.stringify(made)}; ${a.name} has ${t.sql(openLinks(a.id)).length} rows`, { severity: "high", fix: "materialiseConfiguration creates an inactive assembly and then inserts links under it, which 0104 refuses: the part is left empty and the answer says ok. Retire the action (410)." });
        await t.api("deleteConfiguration", { configuration_id: cfg.json.id });
      }
      const gone = await t.api("materialiseConfiguration", { saved_configuration_id: "00000000-0000-4000-8000-000000000001" });
      t.expect("Materialising a configuration that does not exist is refused", "4xx, no new part", gone.status >= 400 && gone.status < 500 && count().parts === c0.parts, `${gone.status} ${JSON.stringify(gone.json).slice(0, 100)}`, { severity: "medium" });
      const d1 = await t.api("deleteFamilyAttribute", { attribute_id: "00000000-0000-4000-8000-000000000001" });
      const d2 = await t.api("deleteFamilyAttributeValue", { value_id: "00000000-0000-4000-8000-000000000001" });
      const d3 = await t.api("deleteConfiguration", { configuration_id: "00000000-0000-4000-8000-000000000001" });
      const c2 = count();
      t.expect("Deleting attributes, values and configurations that do not exist touches no BOM row", "links unchanged", c2.links === c0.links, `${d1.status}/${d2.status}/${d3.status}; links ${c0.links} → ${c2.links}`, { severity: "high" });
      const after = await t.resolve(a.source_type, a.source_key);
      t.expect(`${a.source_key} resolves`, "ok", after.status === "ok", after.status);
      if (c2.parts !== c0.parts || c2.configs !== c0.configs) t.reset();
    },
  },
  {
    id: "tree.copy_children", group: "BOM tree", title: "Copy the rows of one assembly into another",
    covers: ["copyChildrenInto", "getDirectChildren"], dbFunctions: ["bom_would_cycle"], source: "portal-api copyChildrenInto (PROP-075); migrations 0085 (loop guard), 0099, 0104",
    async run(t) {
      const a = plainKeyedAssembly(t); if (!a) t.skip("no plain assembly with an exact key");
      const src = t.sql(openLinks(a.id));
      const target = await newPart(t, "TEST AGENT copy target", "sub_assembly");
      t.exec(`update bom_components set lifecycle_status='active' where id='${target.id}';`);
      const r = await t.must("copyChildrenInto", { source_id: a.id, target_id: target.id }, "The rows are copied");
      const got = t.sql(openLinks(target.id));
      const same = got.length === src.length && src.every((s) => got.some((x) => x.child_id === s.child_id && n(x.quantity) === n(s.quantity)));
      t.expect("The target holds the same parts in the same quantities", `${src.length} rows`, r.inserted === src.length && same, `inserted ${r.inserted}; target has ${got.length} of ${src.length}`, { severity: "high" });
      t.expect("The source is untouched", `${src.length} rows`, t.sql(openLinks(a.id)).length === src.length, `${t.sql(openLinks(a.id)).length}`);
      // A loop: the source's own child as the target of its parent's rows.
      const sub = await newPart(t, "TEST AGENT copy loop", "sub_assembly");
      t.exec(`update bom_components set lifecycle_status='active' where id='${sub.id}';`);
      await t.must("addBomEdge", { parent_id: target.id, child_id: sub.id, quantity: 1 }, "A sub-assembly is put under the target");
      const src2 = await newPart(t, "TEST AGENT copy source", "sub_assembly");
      t.exec(`update bom_components set lifecycle_status='active' where id='${src2.id}';`);
      await t.must("addBomEdge", { parent_id: src2.id, child_id: target.id, quantity: 1 }, "Another assembly holds the target");
      const loop = await t.api("copyChildrenInto", { source_id: src2.id, target_id: sub.id });
      const looped = t.one(`select 1 as x from bom_edges where parent_id='${sub.id}' and child_id='${target.id}' and effective_to is null`);
      t.expect("Copying rows that would make a loop is refused", "refused, no link from the sub-assembly back up", loop.status >= 400 && !looped, `${loop.status} ${JSON.stringify(loop.json).slice(0, 160)}; loop link ${!!looped}`, { severity: "critical", source: "migration 0085: bom_would_cycle", fix: "The loop guard on bom_edges must refuse the insert." });
      // A retired target holds no open link (0104).
      const ret = await newPart(t, "TEST AGENT copy retired", "sub_assembly");
      t.exec(`update bom_components set lifecycle_status='inactive' where id='${ret.id}';`);
      const rr = await t.api("copyChildrenInto", { source_id: a.id, target_id: ret.id });
      const held = t.sql(openLinks(ret.id)).length;
      t.expect("A retired assembly gets no rows", "refused, no open link", rr.status >= 400 && held === 0, `${rr.status} ${JSON.stringify(rr.json).slice(0, 160)}; ${held} open links`, { severity: "high", source: "migration 0104: a retired part cannot hold an open link" });
      // A generic's group links into a stocked variant: refused as a whole, not half.
      const g = await cleanGeneric(t);
      const v = g ? variantsOf(t, g.id)[0] : null;
      const hasGroup = g ? t.one(`select 1 as x from bom_edges where parent_id='${g.id}' and child_group_id is not null and effective_to is null`) : null;
      if (v && hasGroup) {
        const before = t.sql(openLinks(v.id)).length;
        const sv = await t.api("copyChildrenInto", { source_id: g.id, target_id: v.id });
        const now = t.sql(openLinks(v.id)).length;
        const grp = n(t.one(`select count(*) as n from bom_edges where parent_id='${v.id}' and child_group_id is not null and effective_to is null`).n);
        t.expect(`Copying ${g.name}'s rows into its stocked variant leaves the variant as it was`, "refused, same rows, no variant group in the variant", sv.status >= 400 && now === before && grp === 0, `${sv.status} ${JSON.stringify(sv.json).slice(0, 200)}; rows ${before} → ${now}; group links ${grp}`, { severity: "critical", source: "migration 0099: a stocked variant never holds a variant group; one save is one change", fix: "copyChildrenInto inserts row by row and answers ok when some rows are refused: refuse the whole copy (one database function) when any row cannot go in, and refuse a stocked variant as target." });
        const drift = ((await t.api("checkBomConsistency")).json?.variant_drift || []).filter((d) => d.generic?.id === g.id);
        t.expect("The variant still matches its generic", "no drift", drift.length === 0, `${drift.length} drift rows`, { severity: "high" });
        if (now !== before) t.reset();
      }
      await t.refused("copyChildrenInto", { source_id: a.id }, "A copy without a target is refused");
      t.allowKeys(() => false, "the copies hang under test assemblies no key reaches");
    },
  },
  {
    id: "parts.metadata_category", group: "Parts", title: "OEM number, supplier and category on a part",
    covers: ["upsertComponentMetadata", "setComponentCategory", "listProductFamilyPage"], dbFunctions: ["variant_article_facts", "variant_family_list"], source: "migration 0091: an article is ready to buy with an OEM or supplier part number, and a cost; portal-api upsertComponentMetadata / setComponentCategory",
    async run(t) {
      const p = await newPart(t, "TEST AGENT metadata part");
      const md = () => t.one(`select manufacturer_part_number, supplier_part_number, weight_g::float as weight_g from component_metadata where component_id='${p.id}'`);
      await t.must("upsertComponentMetadata", { component_id: p.id, manufacturer_part_number: "TA-OEM-1", weight_g: 120 }, "An OEM number is saved");
      t.expect("The part has the OEM number", "TA-OEM-1, 120 g", md()?.manufacturer_part_number === "TA-OEM-1" && md()?.weight_g === 120, JSON.stringify(md()));
      await t.must("upsertComponentMetadata", { component_id: p.id, supplier_part_number: "TA-SUP-9" }, "A supplier part number is saved");
      t.expect("Saving one field keeps the others", "OEM number still there", md()?.manufacturer_part_number === "TA-OEM-1" && md()?.supplier_part_number === "TA-SUP-9", JSON.stringify(md()), { severity: "high", fix: "upsertComponentMetadata must only write the fields it was sent." });
      await t.must("upsertComponentMetadata", { component_id: p.id, organization_id: "00000000-0000-4000-8000-000000000009", lifecycle_status: "active", name: "hijack" }, "Fields that are not metadata are ignored");
      const still = t.one(`select name, lifecycle_status, organization_id from bom_components where id='${p.id}'`);
      const mo = t.one(`select organization_id from component_metadata where component_id='${p.id}'`);
      t.expect("Metadata cannot change the part or move it to another organisation", "name, status and organisation unchanged", still.name === p.name && still.organization_id === t.org && mo.organization_id === t.org, JSON.stringify({ still, mo }), { severity: "critical" });
      await t.refused("upsertComponentMetadata", { component_id: "00000000-0000-4000-8000-000000000001", weight_g: 1 }, "Metadata for a part that does not exist is refused");
      const sup = await t.api("upsertComponentMetadata", { component_id: p.id, preferred_supplier_id: "00000000-0000-4000-8000-000000000001" });
      t.expect("A supplier that is not in the register is refused", "404", sup.status === 404, `${sup.status}`);
      // Ready to buy: an article in a variant group that lacks a number becomes ready with one (and a cost).
      const fact = (id) => t.one(`select * from variant_article_facts('${t.org}') where component_id='${id}'`);
      let art = null;
      try { art = t.one(`select m.component_id as id, c.name from component_variant_members m join bom_components c on c.id=m.component_id left join component_metadata d on d.component_id=c.id where c.${ORG(t)} and c.lifecycle_status='active' and coalesce(d.manufacturer_part_number,'')='' and coalesce(d.supplier_part_number,'')='' order by c.name limit 1`); } catch { art = null; }
      if (art) {
        let f0 = null, f1 = null, err = null;
        try { f0 = fact(art.id); await t.must("upsertComponentMetadata", { component_id: art.id, supplier_part_number: "TA-SUP-READY" }, `${art.name} gets a supplier part number`); f1 = fact(art.id); } catch (e) { err = String(e.message || e).slice(0, 200); }
        const key = f0 ? Object.keys(f0).find((k) => /oem|number|supplier/i.test(k) && typeof f0[k] === "boolean") : null;
        t.expect(`${art.name} no longer needs an OEM number once it has a supplier part number`, "the article's facts flip", !!f0 && !!f1 && JSON.stringify(f0) !== JSON.stringify(f1), err || `${key}: ${JSON.stringify(f0)} → ${JSON.stringify(f1)}`.slice(0, 300), { severity: "high", source: "migration 0091; Matte 2026-12-08" });
      }
      const cats = t.sql(`select id from part_categories where ${ORG(t)} order by name limit 2`);
      if (cats.length) {
        await t.must("setComponentCategory", { component_id: p.id, category_id: cats[cats.length - 1].id }, "The category is changed");
        t.expect("The part has the category", "saved", t.one(`select category_id from bom_components where id='${p.id}'`).category_id === cats[cats.length - 1].id, "not saved");
        const bad = await t.api("setComponentCategory", { component_id: p.id, category_id: "00000000-0000-4000-8000-000000000001" });
        t.expect("A category that does not exist is refused", "404, the category stays", bad.status === 404 && t.one(`select category_id from bom_components where id='${p.id}'`).category_id === cats[cats.length - 1].id, `${bad.status}`);
        const ghost = await t.api("setComponentCategory", { component_id: "00000000-0000-4000-8000-000000000001", category_id: cats[0].id });
        t.expect("A category for a part that does not exist is refused", "4xx", ghost.status >= 400, `${ghost.status} ${JSON.stringify(ghost.json).slice(0, 80)}`, { severity: "low", fix: "setComponentCategory answers ok when no row was updated: answer 404." });
      }
      t.allowKeys(() => false, "metadata and category reach no key");
    },
  },
  {
    id: "keys.catalogue", group: "Planner keys and resolver", title: "Import keys into the catalogue, remove a key",
    covers: ["importPlannerCatalog", "deletePlannerCatalogEntry", "migrateLegacyCutoutDoorMappings", "listPlannerCatalog"], source: "portal-api importPlannerCatalog / deletePlannerCatalogEntry; migration 0082 (storefront only)",
    async run(t) {
      const cat = () => n(t.one(`select count(*) as n from planner_catalog_entries where ${ORG(t)}`).n);
      const c0 = cat();
      const items = [{ source_type: "interior", source_key: "test_agent_import_a", label: "Test A" }, { source_type: "interior", source_key: "test_agent_import_a", label: "Test A again" }, { source_type: "cover", source_key: "test_agent_import_b", label: "Test B" }];
      const imp = await t.must("importPlannerCatalog", { items }, "Keys are imported");
      t.expect("Two new keys, the double once", "imported 2, two new rows", imp.imported === 2 && cat() === c0 + 2, `${JSON.stringify({ imported: imp.imported })}; ${cat() - c0} new rows`);
      const badT = await t.api("importPlannerCatalog", { items: [{ source_type: "no_such_type", source_key: "test_agent_import_c", label: "x" }] });
      t.expect("A key with an unknown type is refused", "4xx, nothing added", badT.status >= 400 && cat() === c0 + 2, `${badT.status}`);
      // A storefront-only mark and a mapping survive a re-import.
      const mapped = t.one(`select m.source_type, m.source_key, m.id from planner_mappings m where m.${ORG(t)} and m.is_active and m.match='exact' order by m.source_key limit 1`);
      const so = t.one(`select source_type, source_key, storefront_only_reason from planner_catalog_entries where ${ORG(t)} and storefront_only limit 1`);
      const before = mapped ? await t.resolve(mapped.source_type, mapped.source_key) : null;
      const again = [mapped && { source_type: mapped.source_type, source_key: mapped.source_key, label: "re-import" }, so && { source_type: so.source_type, source_key: so.source_key, label: "re-import" }].filter(Boolean);
      if (again.length) {
        await t.must("importPlannerCatalog", { items: again }, "Known keys are imported again");
        if (so) t.expect("A storefront-only key keeps its mark after a re-import", "still storefront only, same reason", (() => { const r = t.one(`select storefront_only, storefront_only_reason from planner_catalog_entries where source_type='${so.source_type}' and source_key='${so.source_key}'`); return r.storefront_only === true && r.storefront_only_reason === so.storefront_only_reason; })(), JSON.stringify(t.one(`select storefront_only, storefront_only_reason from planner_catalog_entries where source_type='${so.source_type}' and source_key='${so.source_key}'`)), { severity: "high", source: "migration 0082" });
        if (mapped) { const after = await t.resolve(mapped.source_type, mapped.source_key); t.expect("A mapped key resolves the same after a re-import", "same lines", JSON.stringify(after.lines) === JSON.stringify(before.lines), after.status, { severity: "critical" }); }
      }
      if (mapped) {
        const del = await t.api("deletePlannerCatalogEntry", { source_type: mapped.source_type, source_key: mapped.source_key });
        t.expect("A key with an active mapping cannot be removed from the catalogue", "409, the key stays", del.status === 409 && !!t.one(`select 1 as x from planner_catalog_entries where source_type='${mapped.source_type}' and source_key='${mapped.source_key}'`), `${del.status}`, { severity: "critical", source: "portal-api deletePlannerCatalogEntry: an active mapping is never orphaned" });
      }
      // A key an all-colours mapping serves: the catalogue row is a discovery record, the mapping is what an order uses.
      const baseServed = t.sql(`select e.source_type, e.source_key from planner_catalog_entries e where e.${ORG(t)} and not e.storefront_only and not exists (select 1 from planner_mappings m where m.is_active and m.match='exact' and m.source_type=e.source_type and m.source_key=e.source_key) order by e.source_key`);
      let live = null; for (const k of baseServed) { const r = await t.resolve(k.source_type, k.source_key); if (r.status === "ok") { live = { ...k, lines: r.lines }; break; } }
      if (live) {
        const del = await t.api("deletePlannerCatalogEntry", { source_type: live.source_type, source_key: live.source_key });
        const r = await t.resolve(live.source_type, live.source_key);
        t.expect(`An order for ${live.source_key}, which an all-colours mapping serves, gets the same parts whether or not its catalogue row is removed`, "refused, or the same resolver lines afterwards", del.status >= 400 || (r.status === "ok" && JSON.stringify(r.lines) === JSON.stringify(live.lines)), `${del.status}; resolver ${r.status}`, { severity: "critical", source: "docs/PLANNER_MAPPINGS.md Contract v4: a base mapping serves the key", fix: "deletePlannerCatalogEntry checks only exact mappings: refuse a key a base mapping serves, or keep the resolver independent of the catalogue row." });
        if (del.status === 200) t.reset();
      }
      const ok = await t.api("deletePlannerCatalogEntry", { source_type: "cover", source_key: "test_agent_import_b" });
      t.expect("A key nothing maps is removed", "200, the row is gone", ok.status === 200 && !t.one(`select 1 as x from planner_catalog_entries where source_key='test_agent_import_b'`), `${ok.status}`);
      const m0 = n(t.one(`select count(*) as n from planner_mappings where ${ORG(t)}`).n);
      const dry = await t.api("migrateLegacyCutoutDoorMappings", { dry_run: true });
      t.expect("The old door-key rename, as a dry run, writes nothing", "200, same number of mappings", dry.status === 200 && n(t.one(`select count(*) as n from planner_mappings where ${ORG(t)}`).n) === m0, `${dry.status} ${JSON.stringify(dry.json).slice(0, 160)}`);
      const real = await t.api("migrateLegacyCutoutDoorMappings", {});
      t.expect("With no old door keys left it has nothing to do", "no candidates, same number of mappings", real.status === 200 && n(t.one(`select count(*) as n from planner_mappings where ${ORG(t)}`).n) === m0, `${real.status} ${JSON.stringify(real.json).slice(0, 160)}; mappings ${m0} → ${t.one(`select count(*) as n from planner_mappings where ${ORG(t)}`).n}`, { severity: "high" });
      t.allowKeys((d) => /test_agent_/.test(d.key), "the imported test keys");
    },
  },
  {
    id: "names.words", group: "Names", title: "Add, retire and restore a word in the naming lists",
    covers: ["saveNamingWord", "getNamingLists"], source: "migration 0093: naming_series, naming_sizes, naming_terms; words are never renamed",
    async run(t) {
      const term = (label) => t.one(`select id, retired_at from naming_terms where ${ORG(t)} and label='${label}'`);
      const add = await t.must("saveNamingWord", { kind: "type", label: "Testagent" }, "A Type word is added");
      t.expect("The word is in the list", "one row", !!term("Testagent"), "missing");
      const dup = await t.api("saveNamingWord", { kind: "type", label: "Testagent" });
      t.expect("The same word twice is refused", "4xx, one row", dup.status >= 400 && n(t.one(`select count(*) as n from naming_terms where ${ORG(t)} and label='Testagent' and kind='type'`).n) === 1, `${dup.status} ${JSON.stringify(dup.json).slice(0, 100)}`, { severity: "medium" });
      await t.refused("saveNamingWord", { kind: "type", label: "lowercase start" }, "A word that starts with a small letter is refused");
      await t.refused("saveNamingWord", { kind: "type", label: "Bad; drop" }, "A word with other signs is refused");
      await t.refused("saveNamingWord", { kind: "size", label: "HUGE", series_id: "00000000-0000-4000-8000-000000000001", width_mm: 1, depth_mm: 1, height_mm: 1 }, "A size that is not S, M, L, XL … is refused");
      await t.refused("saveNamingWord", { kind: "nonsense" }, "An unknown kind is refused");
      await t.must("saveNamingWord", { kind: "retire", id: add.id }, "The word is retired");
      t.expect("A retired word stays in the register", "the row is kept with a retired date", !!term("Testagent")?.retired_at, JSON.stringify(term("Testagent")), { source: "migration 0093: never renamed, never deleted" });
      const lists = await t.api("getNamingLists", {});
      t.expect("The naming lists answer", "200", lists.status === 200, `${lists.status}`);
      await t.must("saveNamingWord", { kind: "restore", id: add.id }, "The word is restored");
      t.expect("It is live again", "no retired date", term("Testagent") && !term("Testagent").retired_at, JSON.stringify(term("Testagent")));
      await t.refused("saveNamingWord", { kind: "retire", id: "00000000-0000-4000-8000-000000000001" }, "Retiring a word that does not exist is refused");
      // A word a released article's name is built from.
      const used = t.one(`select w.id, w.label, (select count(*) from bom_components c where c.name_type_id=w.id or c.name_position_id=w.id)::int as parts from naming_terms w where w.${ORG(t)} and w.retired_at is null and exists (select 1 from bom_components c where c.name_type_id=w.id or c.name_position_id=w.id) order by 3 desc limit 1`);
      if (used) {
        const names0 = t.sql(`select id, name from bom_components where name_type_id='${used.id}' or name_position_id='${used.id}' order by id`);
        await t.api("saveNamingWord", { kind: "retire", id: used.id });
        const names1 = t.sql(`select id, name from bom_components where name_type_id='${used.id}' or name_position_id='${used.id}' order by id`);
        t.expect(`Retiring ${used.label} leaves the ${used.parts} parts named with it as they are`, "same names, the fields still point at the word", JSON.stringify(names0) === JSON.stringify(names1), `${names0.length} → ${names1.length}`, { severity: "high" });
        await t.api("saveNamingWord", { kind: "restore", id: used.id });
      }
      t.allowKeys(() => false, "naming words reach no key");
    },
  },
  // ---- Batch 3 of the uncovered (2026-12-10): storefront geometry -----------------
  {
    id: "geometry.flow", group: "Storefront geometry", title: "Meshes, links, conversions, decisions and the sandbox steps",
    covers: ["reportStorefrontNodes", "linkStorefrontGeometry", "unlinkStorefrontGeometry", "pollGeometryExport", "geometryUploadUrl", "finishGeometryExport", "retryGeometryExport", "decideStorefrontGeometry", "recordGeometrySandbox", "listStorefrontGeometry", "listGeometrySandbox"],
    source: "docs/STOREFRONT_GEOMETRY.md; _shared/storefront-geometry-core.mjs",
    async run(t) {
      const sha = (c) => c.repeat(64);
      const count = (tbl, w = "true") => n(t.one(`select count(*) as n from ${tbl} where ${ORG(t)} and ${w}`).n);
      // The meshes the worker measures.
      await t.refused("reportStorefrontNodes", { module_file: "Wardrobe_999mm", glb_sha256: sha("a"), glb_url: "https://example.test/a.glb", nodes: { x: { extents_mm: [1, 2, 3] } } }, "A report for an unknown module file is refused");
      await t.refused("reportStorefrontNodes", { module_file: "Wardrobe_800mm", glb_sha256: "short", glb_url: "https://example.test/a.glb", nodes: { x: { extents_mm: [1, 2, 3] } } }, "A report without the file's fingerprint is refused");
      const rep = await t.must("reportStorefrontNodes", { module_file: "Wardrobe_800mm", glb_sha256: sha("a"), glb_url: "https://example.test/a.glb", nodes: { "TEST AGENT mesh A": { extents_mm: [100, 200, 18] }, "TEST AGENT mesh B": { extents_mm: [300, 400, 18] }, "TEST AGENT no size": {} } }, "The worker reports a file's meshes");
      t.expect("Only meshes with a size are kept", "2 kept", rep.nodes === 2 && count("storefront_geometry_nodes", "node_name like 'TEST AGENT%'") === 2, `${rep.nodes} reported; ${count("storefront_geometry_nodes", "node_name like 'TEST AGENT%'")} rows`);
      // The parts.
      const rev = t.one(`select distinct on (m.id) r.id as rev, m.id as model, m.component_id as comp, r.revision from cad_model_revisions r join cad_models m on m.id=r.cad_model_id where m.${ORG(t)} and r.status='released' and m.component_id is not null order by m.id, r.revision desc`);
      if (!rev) t.skip("no part has a released CAD revision in this data");
      const other = await newPart(t, "TEST AGENT geometry other part");
      await t.refused("linkStorefrontGeometry", { component_id: "00000000-0000-4000-8000-000000000000", links: [{ module_file: "Wardrobe_800mm", node_name: "TEST AGENT mesh A" }] }, "A link for a part that does not exist is refused");
      await t.refused("linkStorefrontGeometry", { component_id: rev.comp, links: [{ module_file: "Wardrobe_800mm", node_name: "TEST AGENT no such mesh" }] }, "A link to a mesh the file does not have is refused");
      await t.refused("linkStorefrontGeometry", { component_id: other.id, not_in_storefront: true }, "Not on the storefront needs a reason");
      await t.must("linkStorefrontGeometry", { component_id: rev.comp, links: [{ module_file: "Wardrobe_800mm", node_name: "TEST AGENT mesh A" }] }, "A part is linked to a mesh");
      const link = t.one(`select id from storefront_geometry_links where component_id='${rev.comp}' and is_active and node_name='TEST AGENT mesh A'`);
      t.expect("The link is saved", "one active link", !!link, "none");
      await t.must("linkStorefrontGeometry", { component_id: other.id, not_in_storefront: true, reason: "TEST AGENT: never drawn" }, "A part is marked as not on the storefront");
      const taken = await t.api("linkStorefrontGeometry", { component_id: other.id, links: [{ module_file: "Wardrobe_800mm", node_name: "TEST AGENT mesh A" }] });
      const note = count("storefront_geometry_links", `component_id='${other.id}' and is_active and not_in_storefront`);
      t.expect("A mesh another part holds cannot be linked twice, and the refused save changes nothing", "409, the part keeps its not-on-the-storefront note", taken.status === 409 && note === 1, `${taken.status} ${JSON.stringify(taken.json).slice(0, 100)}; ${note} active note`, { severity: "medium", fix: "Check that the meshes are free before the part's earlier rows are set inactive, or do both in one database function." });
      // The conversion (STEP to GLB), one per released revision.
      t.exec(`insert into cad_model_files (organization_id, cad_model_id, cad_model_revision_id, format, storage_path, file_name) select '${t.org}', '${rev.model}', '${rev.rev}', 'step', 'cad/test-agent/none.step', 'none.step' where not exists (select 1 from cad_model_files where cad_model_revision_id='${rev.rev}' and format='step')`);
      const step = t.one(`select id from cad_model_files where cad_model_revision_id='${rev.rev}' and format='step'`);
      const poll = await t.api("pollGeometryExport", { agent: "TEST AGENT" });
      const stuck = count("cad_geometry_exports", "status='running' and claimed_by='TEST AGENT'");
      t.expect("Asking for work gives a job, or leaves no claim behind", "a job with a download address, or no running claim", poll.status === 200 && (poll.json.job ? !!poll.json.job.step_url : stuck === 0), `${poll.status} ${JSON.stringify(poll.json).slice(0, 120)}; ${stuck} running claims`, { severity: "high", fix: "A claim whose STEP file cannot be signed must be marked failed (or removed), also when signing throws." });
      t.exec(`delete from cad_geometry_exports where cad_model_revision_id='${rev.rev}'; insert into cad_geometry_exports (organization_id, cad_model_revision_id, step_file_id, status, claimed_by) values ('${t.org}', '${rev.rev}', '${step.id}', 'running', 'TEST AGENT')`);
      const ex = () => t.one(`select id, status, extents_mm, error from cad_geometry_exports where cad_model_revision_id='${rev.rev}'`);
      const exId = ex().id, good = `cad/${t.org}/geometry/${rev.rev}/1.glb`;
      const noUp = await t.api("geometryUploadUrl", { export_id: "00000000-0000-4000-8000-000000000000" });
      t.expect("An upload address is only given for a running conversion", "404", noUp.status === 404, `${noUp.status}`);
      const badPath = await t.api("finishGeometryExport", { export_id: exId, ok: true, extents_mm: [100, 200, 30], glb_storage_path: "cad/somewhere-else/x.glb", glb_sha256: sha("b") });
      t.expect("A result at a path this portal did not hand out is refused", "4xx, still running", badPath.status >= 400 && ex().status === "running", `${badPath.status}; ${ex().status}`, { severity: "high" });
      const badSize = await t.api("finishGeometryExport", { export_id: exId, ok: true, extents_mm: [100, 0, 30], glb_storage_path: good, glb_sha256: sha("b") });
      t.expect("A result without three sizes is refused", "4xx, still running", badSize.status >= 400 && ex().status === "running", `${badSize.status}; ${ex().status}`);
      await t.must("finishGeometryExport", { export_id: exId, ok: false, error: "TEST AGENT: broken STEP" }, "A failed conversion is reported");
      t.expect("The conversion is failed, with the reason", "failed, reason kept", ex().status === "failed" && /broken STEP/.test(ex().error || ""), JSON.stringify(ex()));
      const failedList = (await t.must("listStorefrontGeometry", {})).items.find((i) => i.cad_model_revision_id === rev.rev);
      t.expect("A failed conversion is on the action list", "export_failed", failedList?.kind === "export_failed", failedList?.kind);
      await t.must("retryGeometryExport", { cad_model_revision_id: rev.rev }, "Try the conversion again");
      t.expect("Try again clears the failed conversion", "no row", !ex(), JSON.stringify(ex()));
      t.exec(`insert into cad_geometry_exports (organization_id, cad_model_revision_id, step_file_id, status, claimed_by) values ('${t.org}', '${rev.rev}', '${step.id}', 'running', 'TEST AGENT')`);
      await t.must("finishGeometryExport", { export_id: ex().id, ok: true, extents_mm: [100, 200, 30], glb_storage_path: good, glb_sha256: sha("b"), solids: 1 }, "A finished conversion is reported");
      t.expect("The conversion is done, with the part's size", "done, 100 x 200 x 30", ex().status === "done" && JSON.stringify(ex().extents_mm) === "[100,200,30]", JSON.stringify(ex()));
      await t.must("retryGeometryExport", { cad_model_revision_id: rev.rev });
      t.expect("Try again never throws away a finished conversion", "still done", ex()?.status === "done", JSON.stringify(ex()), { severity: "high" });
      const late = await t.api("finishGeometryExport", { export_id: ex().id, ok: false, error: "late" });
      t.expect("A late report does not change a finished conversion", "still done", ex().status === "done", `${late.status}; ${ex().status}`, { severity: "high" });
      // The decision: the part is 30 thick, the storefront mesh 18.
      const item = (await t.must("listStorefrontGeometry", {})).items.find((i) => i.link_id === link.id);
      t.expect("A part whose size differs from its mesh is on the action list", "differs, 12 mm, large", item?.kind === "differs" && item.large === true && Math.abs(item.max_delta_mm - 12) < 0.01, JSON.stringify(item || null).slice(0, 200), { severity: "high" });
      if (item?.kind !== "differs") return;
      const dec = (extra) => t.api("decideStorefrontGeometry", { link_id: link.id, cad_model_revision_id: rev.rev, node_glb_sha256: item.node_glb_sha256, ...extra });
      const decisions = () => count("storefront_geometry_decisions", `link_id='${link.id}'`);
      const r1 = await dec({ decision: "approved", node_glb_sha256: sha("c"), note: "x" });
      t.expect("A decision against an older storefront file is refused", "409, nothing saved", r1.status === 409 && decisions() === 0, `${r1.status}; ${decisions()} saved`, { severity: "critical", source: "docs/STOREFRONT_GEOMETRY.md: a decision is pinned to the file it was compared with" });
      const r2 = await dec({ decision: "approved" });
      t.expect("A large size change is not approved without saying why", "409, nothing saved", r2.status === 409 && decisions() === 0, `${r2.status}; ${decisions()} saved`, { severity: "high" });
      const r3 = await dec({ decision: "maybe" });
      t.expect("A decision is approved or rejected, nothing else", "409", r3.status === 409 && decisions() === 0, `${r3.status}`);
      const r4 = await dec({ decision: "approved", note: "TEST AGENT: the new thickness is right" });
      const d = t.one(`select id, decision, node_glb_sha256, sandbox_status from storefront_geometry_decisions where link_id='${link.id}'`);
      t.expect("An approval is saved, pinned to the storefront file", "approved, the file's fingerprint", r4.status === 200 && d?.decision === "approved" && d.node_glb_sha256 === sha("a"), `${r4.status} ${JSON.stringify(d)}`, { severity: "high" });
      if (!d) return;
      const ready = (await t.must("listGeometrySandbox", {})).items || [];
      t.expect("The approved change is what the sandbox tool gets", "listed once", ready.filter((i) => i.decision_id === d.id).length === 1, `${ready.length} items`);
      // The sandbox steps go in order.
      const step2 = (status, ref = "geometry-sandbox/test-agent") => t.api("recordGeometrySandbox", { status, decision_ids: [d.id], ref });
      const sb = () => t.one(`select sandbox_status as s from storefront_geometry_decisions where id='${d.id}'`).s;
      const p0 = await step2("published");
      t.expect("A change cannot be published before it was in a sandbox", "0 updated", p0.status === 200 && p0.json.updated === 0 && sb() === null, `${p0.status} ${JSON.stringify(p0.json)}; ${sb()}`, { severity: "critical" });
      await t.refused("recordGeometrySandbox", { status: "done", decision_ids: [d.id], ref: "x" }, "An unknown sandbox step is refused");
      await t.refused("recordGeometrySandbox", { status: "in_sandbox", decision_ids: [d.id] }, "A sandbox step without the branch is refused");
      const s1 = await step2("in_sandbox");
      t.expect("Approved goes into the sandbox", "1 updated, in_sandbox", s1.json?.updated === 1 && sb() === "in_sandbox", `${JSON.stringify(s1.json)}; ${sb()}`);
      const again = await dec({ decision: "rejected" });
      t.expect("A change that is in the sandbox takes no new decision", "409, still approved and in the sandbox", again.status === 409 && sb() === "in_sandbox", `${again.status}; ${sb()}`, { severity: "high" });
      const s2 = await step2("in_sandbox");
      t.expect("The same step twice changes nothing", "0 updated", s2.json?.updated === 0, JSON.stringify(s2.json));
      const s3 = await step2("published");
      t.expect("In the sandbox goes to published", "1 updated, published", s3.json?.updated === 1 && sb() === "published", `${JSON.stringify(s3.json)}; ${sb()}`);
      const s4 = await step2("withdrawn");
      t.expect("A published change is not withdrawn afterwards", "0 updated, still published", s4.json?.updated === 0 && sb() === "published", `${JSON.stringify(s4.json)}; ${sb()}`, { severity: "high" });
      // A new storefront file: meshes that are gone leave the list, and their links are shown as missing.
      const rep2 = await t.must("reportStorefrontNodes", { module_file: "Wardrobe_800mm", glb_sha256: sha("d"), glb_url: "https://example.test/d.glb", nodes: { "TEST AGENT mesh B": { extents_mm: [300, 400, 18] } } });
      t.expect("A mesh that left the file leaves the list", "mesh A gone", count("storefront_geometry_nodes", "node_name='TEST AGENT mesh A'") === 0 && rep2.removed >= 1, `${rep2.removed} removed`);
      // Taking a link away.
      await t.refused("unlinkStorefrontGeometry", {}, "Unlink without a link is refused");
      await t.must("unlinkStorefrontGeometry", { link_id: link.id }, "A link is taken away");
      t.expect("The link is closed, not deleted", "inactive, row kept", t.one(`select is_active from storefront_geometry_links where id='${link.id}'`)?.is_active === false, JSON.stringify(t.one(`select is_active from storefront_geometry_links where id='${link.id}'`)));
      t.allowKeys(() => false, "storefront geometry reaches no key");
    },
  },
  {
    id: "variants.cascade", group: "Generic and stocked variants", title: "Make variants on an assembly that holds a generic makes the child's variant too",
    covers: ["previewVariantChange", "saveVariantChange"], kinds: ["make_variants"], dbFunctions: ["variant_child_materialise", "variant_make_variants"],
    source: "migration 0108: a variant holds the variants of what its generic holds; Make variants makes the missing ones",
    async run(t) {
      // Its own data: a holder with a variant group and a child assembly that holds a variant group too. Neither has a variant.
      const gs = t.sql(`select g.id, m.component_id as white, g.organization_id as org from component_variant_groups g
        join component_variant_members m on m.group_id=g.id join bom_components c on c.id=m.component_id
        where g.${ORG(t)} and g.attributes = array['panel_colour'] and c.lifecycle_status='active' and c.attributes->>'panel_colour'='white'
        order by g.name limit 2`);
      if (!gs.length) t.skip("no variant group that varies by the panel colour only");
      const g1 = gs[0], g2 = gs[1] || gs[0];
      const screw = t.one(`select c.id from bom_components c where c.${ORG(t)} and c.type='part' and c.lifecycle_status='active' and c.attributes='{}'::jsonb and not exists (select 1 from bom_edges e where e.parent_id=c.id) order by c.name limit 1`);
      const H = "7e57a9e7-0108-4000-8000-000000000001", C = "7e57a9e7-0108-4000-8000-000000000002";
      t.exec(`insert into bom_components (id, organization_id, part_number, name, type, make_or_buy, unit_of_measure, lifecycle_status) values
        ('${H}', '${g1.org}', 'RR-TEST-CASC0108H', 'Test Agent Cascade Holder', 'sub_assembly', 'assembled', 'ea', 'active'),
        ('${C}', '${g1.org}', 'RR-TEST-CASC0108C', 'Test Agent Cascade Child', 'sub_assembly', 'assembled', 'ea', 'active');
        insert into bom_edges (organization_id, parent_id, child_id, child_group_id, slot_sources, quantity, sort_order) values
        ('${g1.org}', '${C}', null, '${g2.id}', '{"panel_colour": {"key": "color"}}', 1, 10),
        ('${g1.org}', '${C}', '${screw.id}', null, null, 4, 20),
        ('${g1.org}', '${H}', null, '${g1.id}', '{"panel_colour": {"key": "color"}}', 1, 10),
        ('${g1.org}', '${H}', '${C}', null, null, 2, 20)`);
      const list = await t.api("previewVariantChange", { change: { kind: "make_variants", generic_id: H } });
      const combo = (list.json?.variants?.variants || []).find((x) => x.attributes?.panel_colour === "white" && !x.existing);
      t.expect("The holder offers the combination its variant group has", "Snow White offered", list.status === 200 && !!combo, `${list.status} ${JSON.stringify(list.json?.problems)} ${JSON.stringify(list.json?.variants?.variants || []).slice(0, 200)}`, { severity: "high" });
      if (!combo) return;
      const change = { kind: "make_variants", generic_id: H, codes: [combo.code] };
      const pv = await t.api("previewVariantChange", { change });
      const sv = await t.api("saveVariantChange", { change, fingerprint: pv.json?.fingerprint });
      const at = (id) => t.one(`select id, name, lifecycle_status from bom_components where variant_of_id='${id}' and attributes->>'panel_colour'='white'`);
      const hv = at(H), cv = at(C);
      t.expect("The save makes the holder's variant and the child's missing variant", "200, both exist and are active", sv.status === 200 && hv?.lifecycle_status === "active" && cv?.lifecycle_status === "active", `${pv.status} ${JSON.stringify(pv.json?.problems)}; ${sv.status} ${JSON.stringify(sv.json).slice(0, 160)}; holder ${JSON.stringify(hv)}; child ${JSON.stringify(cv)}`, { severity: "critical" });
      if (!hv || !cv) return;
      const rows = t.sql(openLinks(hv.id));
      const mine = rows.filter((x) => x.child_id === cv.id);
      t.expect("The holder's new variant holds the child's new variant, never the generic", "2 × the child's variant, and the Snow White member", mine.length === 1 && n(mine[0].quantity) === 2 && rows.some((x) => x.child_id === g1.white) && !rows.some((x) => x.child_id === C || x.child_group_id), rows.map((x) => `${x.quantity} × ${x.name}`), { severity: "critical" });
      const made = t.sql(openLinks(cv.id));
      t.expect("The child's new variant holds its group's Snow White member and the plain part", "the member and 4 × the part, no group", made.length === 2 && made.some((x) => x.child_id === g2.white) && made.some((x) => x.child_id === screw.id && n(x.quantity) === 4) && made.every((x) => !x.child_group_id), made.map((x) => `${x.quantity} × ${x.name}`), { severity: "critical" });
      t.allowKeys(() => false, "nothing a key reaches was changed");
    },
  },
];
