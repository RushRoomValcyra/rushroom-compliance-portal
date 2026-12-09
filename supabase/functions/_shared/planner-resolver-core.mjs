import { parseStorefrontKey, resolveSlotValues, pickMember, conditionHolds, variantCode, DEFAULT_HANDLE_TYPES } from "./variant-core.mjs";

// Pure resolver core: no HTTP, secrets, database, or tenant access. Keeping
// this separate makes the Operations contract executable with fixture tests.
//
// Contract v2 (Order Operations' item 0039) adds two things and changes nothing
// else: each tree node carries the operations defined on its component, and a
// stocked pre-assembly (preAssemblyIds, the same eligibility as
// listStockedAssemblies) is not expanded, because it is taken from the shelf
// as one unit; it carries the operations of every part inside it, since a side
// panel taken from the shelf as its Prepared panel is still drilled for the
// order. Each operation names the part it is done on. v1 answers stay exactly
// as before. Contract v3 (Order Operations' item 0076) is v2 plus a unit cost on
// each BOM entry, which portal-api adds (bom-entry-costs-core.mjs); the graph is
// walked exactly as for v2.
//
// Contract v4 (colour variant model, phase 1; docs/PLANNER_MAPPINGS.md
// "Variants") is v3 plus variants, and answers exactly as v3 for a BOM without
// them:
//  * a key with no exact mapping may match a base mapping (match = 'base') on
//    the key with its colour and handle tokens removed; an exact mapping wins;
//  * a link may point at a family (child_group_id) instead of a part: the
//    member is picked from the attribute values the link's sources give (the
//    key, a fixed value, a rule, or a value resolved further up). No member for
//    those values blocks the key as missing_variant, held like a missing
//    mapping, never substituted;
//  * a link's variant_condition is honoured (v1-v3 ignore it, as before);
//  * a generic assembly with a stocked materialised variant (variant_of_id)
//    for the resolved combination is taken from the shelf as that variant;
//  * nodes reached through a family carry family and attributes, and an
//    assembly whose subtree resolved attributes carries them and a variant code.
export function resolvePlannerGraph({ requirements, mappings, components, edges, maxDepth, maxExpansions, contractVersion = 1, preAssemblyIds = new Set(), operationsByComponent = new Map(), families = [], handleTypes = DEFAULT_HANDLE_TYPES }) {
  const v2 = contractVersion >= 2;
  const v4 = contractVersion >= 4;
  const exactMappings = mappings.filter((row) => (row.match ?? "exact") === "exact");
  const mappingBySource = new Map(exactMappings.map((row) => [`${row.source_type}:${row.source_key}`, row]));
  const baseMappingBySource = new Map(v4 ? mappings.filter((row) => row.match === "base").map((row) => [`${row.source_type}:${row.source_key}`, row]) : []);
  const componentById = new Map(components.map((row) => [row.id, row]));
  const familyById = new Map(families.map((f) => [f.id, f]));
  // Materialised variants (v4): generic assembly id → its stocked variants.
  const variantsOf = new Map();
  // A retired stocked variant is never taken from the shelf (0095: the old drawer sets).
  if (v4) for (const c of components) {
    if (c.variant_of_id && !["inactive", "replaced"].includes(c.lifecycle_status)) variantsOf.set(c.variant_of_id, [...(variantsOf.get(c.variant_of_id) || []), c]);
  }
  const children = new Map();
  for (const edge of edges) {
    if (!v4 && !edge.child_id) continue; // a family link means nothing before v4
    children.set(edge.parent_id, [...(children.get(edge.parent_id) || []), edge]);
  }
  // A Kit that holds a variant group, itself or through a generic assembly below
  // it, cannot be one pick line: its part number says nothing about the colour.
  // Such a kit is walked like any assembly, so its parts land on the order (v4).
  const operationsWithin = (componentId, seen = new Set()) => {
    if (seen.has(componentId)) return [];
    seen.add(componentId);
    return [
      ...(operationsByComponent.get(componentId) || []),
      ...(children.get(componentId) || []).filter((edge) => edge.child_id).flatMap((edge) => operationsWithin(edge.child_id, seen)),
    ];
  };
  const operationsInTree = (node) => [...(node.operations || []), ...node.children.flatMap(operationsInTree)];
  const unresolvedByIdentity = new Map();
  const block = (source, quantity, reason, detail = null) => {
    const key = `${source.source_type}:${source.source_key}`;
    if (!unresolvedByIdentity.has(key)) unresolvedByIdentity.set(key, { ...source, quantity, reason, ...(detail || {}) });
  };
  const slotEdges = [];
  const records = [], leaves = new Map(), assembly_tree = []; let expansions = 0;
  for (const requirement of [...requirements].sort((a, b) => `${a.source_type}:${a.source_key}`.localeCompare(`${b.source_type}:${b.source_key}`))) {
    const source = { source_type: requirement.source_type, source_key: requirement.source_key };
    const parsed = v4 ? parseStorefrontKey(source.source_key, { handleTypes }) : null;
    const keyTokens = parsed?.attributes || {};
    let mapping = mappingBySource.get(`${source.source_type}:${source.source_key}`);
    let match = "exact";
    if (!mapping && parsed) { mapping = baseMappingBySource.get(`${source.source_type}:${parsed.base}`); match = "base"; }
    if (!mapping) { block(source, requirement.quantity, "missing_or_inactive_mapping"); continue; }
    const rootQuantity = mapping.quantity_rule === "fixed" ? Number(mapping.fixed_quantity) : requirement.quantity;
    records.push({ mapping_id: mapping.id, mapping_revision: mapping.mapping_revision, source, target_component_id: mapping.target_component_id, requested_quantity: requirement.quantity, resolved_quantity: Number.isFinite(rootQuantity) ? rootQuantity : null, ...(v4 ? { match } : {}) });
    let blocked = false;
    // Preserve the exploded structure as a separate view of the same graph.
    // The flat leaf list below remains the inventory pick list; this tree is
    // for production to see which assemblies and sub-assemblies produced it.
    // `sink` collects the leaves; a dry walk (a generic assembly that may be
    // taken from the shelf as a materialised variant) uses its own.
    // `inherited` holds the attributes resolved above this node (v4).
    const walk = (componentId, quantity, depth, path, inherited = {}, sink = leaves, dry = false) => {
      expansions++;
      if (expansions > maxExpansions) { block(source, requirement.quantity, "traversal_limit"); return null; }
      if (depth > maxDepth) { block(source, requirement.quantity, "max_depth_exceeded"); return null; }
      if (path.has(componentId)) { block(source, requirement.quantity, "bom_cycle"); return null; }
      const component = componentById.get(componentId);
      if (!component) { block(source, requirement.quantity, "missing_target"); return null; }
      // The active planner mapping is the publishing decision for this
      // integration. Component lifecycle remains PIM metadata and must not
      // prevent an explicitly mapped planner part from being exploded.
      const childEdges = children.get(componentId) || [];
      const node = {
        pim_component_id: componentId,
        part_number: component.part_number,
        component_name: component.name,
        component_type: component.type ?? "component",
        unit: component.unit_of_measure,
        quantity,
        children: [],
      };
      if (v2) node.operations = operationsByComponent.get(componentId) || [];
      if (v2 && preAssemblyIds.has(componentId)) {
        node.pre_assembly = true;
        node.operations = operationsWithin(componentId);
        sink.set(componentId, (sink.get(componentId) || 0) + quantity); return node;
      }
      // phantom_assembly (Kit) is a pick group — stop here so it appears as one
      // line in the pick list. Its children are picked together under it; Order
      // Operations fetches their identities separately when building the list.
      // A generic Kit (it holds a variant group; kit articles per combination, 0107) is one line
      // too: the kit article for the values its variant groups read from the
      // key. With no such article the key waits (missing_variant); a kit is
      // never opened into its parts.
      if (v4 && component.type === "phantom_assembly" && childEdges.some((edge) => edge.child_group_id)) {
        const wanted = {};
        const missingHere = [];
        for (const edge of childEdges) {
          const family = edge.child_group_id ? familyById.get(edge.child_group_id) : null;
          if (!family) continue;
          const { values, missing } = resolveSlotValues(family.attributes, edge.slot_sources, { key: keyTokens, parent: inherited });
          Object.assign(wanted, values); missingHere.push(...missing);
        }
        const kit = missingHere.length ? null : (variantsOf.get(componentId) || []).find((c) => c.type === "phantom_assembly"
          && Object.keys(c.attributes || {}).length
          && variantCode(c.attributes) === variantCode(wanted, Object.keys(c.attributes)));
        if (!kit) {
          block(source, requirement.quantity, "missing_variant", {
            family_id: null, family_name: component.name, generic_id: componentId, attributes: wanted,
            ...(missingHere.length ? { missing_attributes: [...new Set(missingHere)] } : {}),
          });
          blocked = true; return null;
        }
        sink.set(kit.id, (sink.get(kit.id) || 0) + quantity);
        return {
          pim_component_id: kit.id, part_number: kit.part_number, component_name: kit.name,
          component_type: kit.type, unit: kit.unit_of_measure, quantity, children: [],
          ...(v2 ? { operations: operationsByComponent.get(kit.id) || [] } : {}),
          variant_of: componentId, attributes: wanted, variant_code: variantCode(wanted),
        };
      }
      if (!childEdges.length || component.type === "phantom_assembly") {
        sink.set(componentId, (sink.get(componentId) || 0) + quantity); return node;
      }
      // A generic assembly with stocked variants: walk it dry, and if a variant
      // holds exactly the combination it resolved to, take that from the shelf.
      if (v4 && !dry && variantsOf.has(componentId)) {
        const dryLeaves = new Map();
        const generic = walk(componentId, quantity, depth, path, inherited, dryLeaves, true);
        expansions--;
        if (!generic) return null;
        const resolved = generic.attributes || {};
        const stocked = (variantsOf.get(componentId) || []).find((c) => preAssemblyIds.has(c.id)
          && Object.keys(c.attributes || {}).length
          && variantCode(c.attributes) === variantCode(resolved, Object.keys(c.attributes)));
        if (!stocked) { for (const [id, q] of dryLeaves) sink.set(id, (sink.get(id) || 0) + q); return generic; }
        sink.set(stocked.id, (sink.get(stocked.id) || 0) + quantity);
        return {
          pim_component_id: stocked.id, part_number: stocked.part_number, component_name: stocked.name,
          component_type: stocked.type ?? "component", unit: stocked.unit_of_measure, quantity, children: [],
          operations: [...(operationsByComponent.get(stocked.id) || []), ...operationsInTree(generic)],
          pre_assembly: true, variant_of: componentId, attributes: resolved, variant_code: variantCode(resolved),
        };
      }
      const nextPath = new Set(path); nextPath.add(componentId);
      const resolvedHere = {};
      for (const edge of childEdges) {
        const edgeQuantity = Number(edge.quantity);
        if (!Number.isFinite(edgeQuantity) || edgeQuantity <= 0) { block(source, requirement.quantity, "invalid_edge_quantity"); continue; }
        if (v4 && !conditionHolds(edge.variant_condition ?? null, { ...inherited, ...keyTokens })) continue;
        let childId = edge.child_id;
        let familyNote = null;
        let below = inherited;
        if (v4 && !childId && edge.child_group_id) {
          const family = familyById.get(edge.child_group_id);
          if (!family) { block(source, requirement.quantity, "missing_target"); blocked = true; continue; }
          const { values, missing } = resolveSlotValues(family.attributes, edge.slot_sources, { key: keyTokens, parent: inherited });
          const member = missing.length ? null : pickMember(family.members, family.attributes, values);
          if (!member) {
            block(source, requirement.quantity, "missing_variant", {
              family_id: family.id, family_name: family.name, attributes: values,
              ...(missing.length ? { missing_attributes: missing } : {}),
            });
            blocked = true; continue;
          }
          childId = member.component_id;
          familyNote = { family: { id: family.id, name: family.name }, attributes: values };
          below = { ...inherited, ...values };
          Object.assign(resolvedHere, values);
          slotEdges.push({ parent_id: componentId, child_id: childId, quantity: edge.quantity, fitting_stage: edge.fitting_stage ?? null });
        }
        if (!childId) { block(source, requirement.quantity, "missing_target"); continue; }
        const child = walk(childId, quantity * edgeQuantity, depth + 1, nextPath, below, sink, dry);
        if (child) {
          if (familyNote) Object.assign(child, familyNote);
          if (child.attributes) Object.assign(resolvedHere, child.attributes);
          node.children.push(child);
        }
      }
      if (v4 && Object.keys(resolvedHere).length) { node.attributes = resolvedHere; node.variant_code = variantCode(resolvedHere); }
      return node;
    };
    if (!Number.isFinite(rootQuantity) || rootQuantity <= 0) { block(source, requirement.quantity, "invalid_mapping_quantity"); continue; }
    // A key that stops on a missing variant contributes nothing to the pick
    // list: half a door is worse than none. Its leaves go to a sink of their own
    // and are added only when the whole key resolved.
    const keySink = v4 ? new Map() : leaves;
    const root = walk(mapping.target_component_id, rootQuantity, 0, new Set(), {}, keySink);
    if (v4 && !blocked) for (const [id, q] of keySink) leaves.set(id, (leaves.get(id) || 0) + q);
    if (root && !(v4 && blocked)) assembly_tree.push({
      source, mapping_id: mapping.id, mapping_revision: mapping.mapping_revision,
      requested_quantity: requirement.quantity, resolved_quantity: rootQuantity, root,
      ...(v4 ? { match, key_attributes: keyTokens } : {}),
    });
  }
  const unresolved_requirements = [...unresolvedByIdentity.values()].sort((a, b) => `${a.source_type}:${a.source_key}`.localeCompare(`${b.source_type}:${b.source_key}`));
  const bom_entries = [...leaves.entries()].map(([id, quantity]) => {
    const component = componentById.get(id);
    const entry = { pim_component_id: id, part_number: component.part_number, component_name: component.name, unit: component.unit_of_measure, type: component.type, quantity };
    return v2 && preAssemblyIds.has(id) ? { ...entry, pre_assembly: true } : entry;
  }).sort((a, b) => `${a.part_number || ""}:${a.component_name}:${a.pim_component_id}`.localeCompare(`${b.part_number || ""}:${b.component_name}:${b.pim_component_id}`));
  // missing_variant is held like a missing mapping: the rest of the order can
  // still be picked, and the key waits for its article.
  const onlyMissingMappings = unresolved_requirements.length > 0
    && unresolved_requirements.every((item) => item.reason === "missing_or_inactive_mapping" || item.reason === "missing_variant");
  // A partial result is intentionally limited to missing mappings. Graph/data
  // failures must remain failed rather than returning a potentially misleading
  // production pick list.
  const status = !unresolved_requirements.length && bom_entries.length
    ? "resolved"
    : onlyMissingMappings && bom_entries.length
      ? "partially_resolved"
      : onlyMissingMappings
        ? "needs_mapping"
        : "failed";
  return {
    contract_version: v2 ? contractVersion : 1,
    status,
    resolved_at: null,
    mapping_evidence: { records },
    unresolved_requirements,
    bom_entries: status === "resolved" || status === "partially_resolved" ? bom_entries : [],
    assembly_tree: status === "resolved" || status === "partially_resolved" ? assembly_tree : [],
    // Not part of the answer: the links a family slot resolved to, so portal-api
    // can roll up costs below a pre-assembly. portal-api removes it.
    ...(v4 ? { _slot_edges: slotEdges } : {}),
  };
}
