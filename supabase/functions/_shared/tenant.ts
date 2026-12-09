// Multi-tenant scoping. makeTdb() wraps the service-role client so every query
// against a tenant table is filtered by organization_id and every insert is
// stamped with it. Tenancy is ALWAYS derived from the session, never from the
// request body — the same rule in every function.
import { db } from "./env.ts";

export const RUSHROOM_ORG_ID = "11111111-1111-4111-8111-111111111111";
// A user's assigned role → their per-organization membership role.
const MEMBERSHIP_ROLE: Record<string, string> = {
  admin: "org_admin", internal: "manager", reviewer: "reviewer", supplier: "collaborator", installer: "collaborator",
};
export const membershipRoleFor = (assigned: string) => MEMBERSHIP_ROLE[assigned] || "collaborator";

// --- Stage 2: central tenant scoping (module-level factory) ----------------
// Tenant tables carry organization_id; reads are filtered and writes are stamped
// with the caller's org. Global/account tables (users, eu_directives,
// directive_relations, cellar_cache, organizations, memberships) pass straight
// through. Build a per-request instance with makeTdb(orgId) — never a shared
// mutable global — so scoping can't race across concurrent requests. Use
// tdb(table) exactly like db.from(table) for tenant data.
export const TENANT_TABLES = new Set([
  // The BOM test agent's runs and what it found (migration 0100, docs/BOM_TEST_AGENT.md).
  "bom_test_runs", "bom_test_results", "bom_fix_runs", "bom_review_decisions",
  // Storefront geometry (migration 0098, docs/STOREFRONT_GEOMETRY.md): which storefront mesh a
  // part is, the measured meshes, the STEP → GLB conversions and the approve/reject decisions.
  "storefront_geometry_links", "storefront_geometry_nodes", "cad_geometry_exports", "storefront_geometry_decisions",
  // PROP-038: part categories (migration 0027)
  "part_categories",
  // Colour variant model (migration 0085): the attribute register
  "variant_attributes", "variant_attribute_values",
  // Names built from fields (migration 0093): size series, sizes, Position/Type words
  "naming_series", "naming_sizes", "naming_terms",
  // PROP-040: promoted custom spec fields (migration 0028)
  "custom_spec_fields",
  "steps", "documents", "document_versions", "uploads", "standards", "standard_versions",
  "deviation_scans", "deviation_findings", "standard_clauses", "as_operates_interpretations",
  "product_passports", "passport_interpretation_links", "product_directive_applicability",
  "classification_log", "requirement_links", "document_statements",
  // PROP-013: Product Information System
  "bom_components", "bom_component_versions", "bom_edges", "bom_component_history",
  "component_materials", "component_documents",
  // PROP-015: Configure-to-Order Variant BOM
  "family_attributes", "family_attribute_values", "saved_configurations",
  // PROP-026: Component image gallery
  "component_images",
  // PROP-030: Manufacturing BOM + product families (migration 0019)
  "product_families", "product_family_members", "product_family_groups", "product_family_offers",
  "component_routing_steps", "work_orders", "work_order_steps", "work_order_components",
  // PROP-031: Component metadata (migration 0020)
  "component_metadata",
  // PROP-035: Component variant groups (migration 0024)
  "component_variant_groups", "component_variant_members",
  // PROP-045: Drawings domain (migration 0032). A table missing from this set
  // passes through makeTdb UNSCOPED — every tenant sees every row and nothing
  // errors. tests/tenant-tables.test.mjs guards the omission.
  "drawings", "drawing_revisions", "drawing_components", "drawing_dimensions",
  // PIM-owned planner source catalog + planner → PIM BOM registry (0034/0035)
  "planner_mappings", "planner_catalog_entries",
  // PROP-072: BOM cost simulation (migration 0046)
  "component_costs", "currency_rates", "cost_baselines",
  // PROP-073: full BOM cost reviews (migration 0047)
  "cost_reviews",
  // Order Operations 0077: standard cost of delivery and installation (migration 0077)
  "standard_cost_versions",
  // Every cost save, append-only (migration 0049)
  "component_cost_history",
  // PROP-0059: surgery template register (migration 0054)
  // PROP-075: versioning ledger (migration 0056)
  "surgery_templates", "surgery_template_faces", "surgery_template_face_events",
  // Phase 1.2: CAD file registry (migration 0059)
  "cad_models", "cad_model_files",
  // One status model: the CAD revision is the controlled object (migration 0060)
  "cad_model_revisions",
  // CAD change-order test agent: one row per robot-button run (migration 0061,
  // docs/TEST_AGENT.md). The add-in polls it per org, so it must be scoped.
  "cad_test_runs",
  // Drawings rendered from CAD by a worker on the engineer's Mac (migration
  // 0062, docs/DRAWING_RENDER.md): the job log the worker polls per org, and
  // the spec catalogue it registers.
  "drawing_render_jobs", "drawing_render_specs",
  // Dynamic drawings (migration 0068, docs/DYNAMIC_DRAWINGS.md §5.5): the
  // template bodies, the per-drawing patch chain, and every dialogue turn.
  "drawing_spec_versions", "drawing_spec_patches", "drawing_spec_turns",
  // Supplier portal (migration 0065, docs/SUPPLIER_PORTAL.md): the supplier
  // company, its per-part access, and the audit of every file URL it was given.
  "suppliers", "supplier_components", "supplier_file_events",
  // Drawing Templates phase 1 (migration 0070, docs/DRAWING_TEMPLATES.md §10.1):
  // the part types and the queue of portal-born renders that write no drawing.
  "part_types", "drawing_template_items",
  // Drawing Templates phase 2 (migration 0071): the sandbox of a type's rules,
  // the holes marked on parts, and the STEP feature cache the catch reads.
  "drawing_template_changes", "drawing_template_marks", "cad_feature_cache",
  // Every change that can alter an order BOM (migration 0084, docs/BOM_IMPACT.md):
  // Order Operations reads it per org with listBomChanges to flag open lines.
  "bom_change_log",
]);
export function makeTdb(orgId: string) {
  const stamp = (rows: any) => Array.isArray(rows)
    ? rows.map((r) => ({ ...r, organization_id: orgId }))
    : { ...rows, organization_id: orgId };
  return function tdb(table: string): any {
    const b = db.from(table);
    if (!TENANT_TABLES.has(table)) return b;
    return {
      select: (...args: any[]) => (b.select as any)(...args).eq("organization_id", orgId),
      insert: (rows: any) => b.insert(stamp(rows)),
      upsert: (rows: any, opts?: any) => b.upsert(stamp(rows), opts),
      update: (patch: any) => b.update(patch).eq("organization_id", orgId),
      delete: () => b.delete().eq("organization_id", orgId),
    };
  };
}
