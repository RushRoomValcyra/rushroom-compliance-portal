-- 0098 — Storefront geometry: released CAD → the storefront's 3D modules, checked and approved
-- before anything moves (docs/STOREFRONT_GEOMETRY.md).
-- ============================================================================
-- Matte, 2026-12-08: "connect the STEPs to the Blender files and push every change in those
-- STEPs to the Blender file, which is used in our storefront? of course with guardrails", and:
-- the mapping, guardrails and management live in the E&C Gateway; build everything up to the
-- push, which goes to a sandbox first and needs Johan's consent.
--
-- Four tables, every one with organization_id and in TENANT_TABLES (_shared/tenant.ts):
--   storefront_geometry_links      which storefront mesh (module file + node) a part IS, or a
--                                  note that the part is not drawn on the storefront
--   storefront_geometry_nodes      the storefront's meshes as the worker measured them in the
--                                  live GLBs (size, materials, animated), with the file's sha
--   cad_geometry_exports           one STEP → GLB conversion per released CAD revision, done by
--                                  the geometry worker on the Mac (tools/geometry-worker)
--   storefront_geometry_decisions  a person's approve / reject of one part revision on one mesh,
--                                  pinned to the storefront file it was compared with, and what
--                                  happened in the sandbox afterwards
-- Nothing here writes to the storefront. The sandbox step is a separate tool run by hand.

CREATE TABLE IF NOT EXISTS storefront_geometry_links (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id    uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  component_id       uuid NOT NULL REFERENCES bom_components(id) ON DELETE CASCADE,
  module_file        text CHECK (module_file IN ('Wardrobe_400mm', 'Wardrobe_600mm', 'Wardrobe_800mm')),
  node_name          text,
  -- A part the storefront never draws (a drawer back, a screw): node null, a reason, and it
  -- leaves the action list.
  not_in_storefront  boolean NOT NULL DEFAULT false,
  reason             text,
  is_active          boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid REFERENCES users(id),
  CHECK (
    (not_in_storefront AND module_file IS NULL AND node_name IS NULL AND reason IS NOT NULL)
    OR (NOT not_in_storefront AND module_file IS NOT NULL AND node_name IS NOT NULL)
  )
);
-- One active part per mesh: a mesh is one geometry, as a part is one geometry.
CREATE UNIQUE INDEX IF NOT EXISTS storefront_geometry_links_node
  ON storefront_geometry_links (organization_id, module_file, node_name) WHERE is_active AND NOT not_in_storefront;
CREATE UNIQUE INDEX IF NOT EXISTS storefront_geometry_links_none
  ON storefront_geometry_links (organization_id, component_id) WHERE is_active AND not_in_storefront;
CREATE INDEX IF NOT EXISTS storefront_geometry_links_component
  ON storefront_geometry_links (organization_id, component_id);
ALTER TABLE storefront_geometry_links ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS storefront_geometry_nodes (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  module_file      text NOT NULL CHECK (module_file IN ('Wardrobe_400mm', 'Wardrobe_600mm', 'Wardrobe_800mm')),
  node_name        text NOT NULL,
  extents_mm       jsonb NOT NULL,          -- [x, y, z] in the module's frame, mm
  primitives       integer NOT NULL DEFAULT 1,
  materials        text[] NOT NULL DEFAULT '{}',
  animated         boolean NOT NULL DEFAULT false,
  glb_sha256       text NOT NULL,           -- the storefront file the size came from
  glb_url          text NOT NULL,
  measured_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, module_file, node_name)
);
ALTER TABLE storefront_geometry_nodes ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS cad_geometry_exports (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  cad_model_revision_id  uuid NOT NULL REFERENCES cad_model_revisions(id) ON DELETE CASCADE,
  step_file_id           uuid NOT NULL REFERENCES cad_model_files(id) ON DELETE CASCADE,
  status                 text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'failed')),
  claimed_by             text,
  claimed_at             timestamptz NOT NULL DEFAULT now(),
  finished_at            timestamptz,
  glb_storage_path       text,
  glb_sha256             text,
  extents_mm             jsonb,             -- the STEP's own box, mm
  solids                 integer,
  error                  text,
  UNIQUE (organization_id, cad_model_revision_id)
);
ALTER TABLE cad_geometry_exports ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS storefront_geometry_decisions (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  link_id                uuid NOT NULL REFERENCES storefront_geometry_links(id) ON DELETE CASCADE,
  cad_model_revision_id  uuid NOT NULL REFERENCES cad_model_revisions(id) ON DELETE CASCADE,
  export_id              uuid NOT NULL REFERENCES cad_geometry_exports(id) ON DELETE CASCADE,
  decision               text NOT NULL CHECK (decision IN ('approved', 'rejected')),
  -- What was compared, frozen: a decision made against an older storefront file is not a
  -- decision about the current one.
  node_glb_sha256        text NOT NULL,
  cad_extents_mm         jsonb NOT NULL,
  node_extents_mm        jsonb NOT NULL,
  note                   text,
  decided_at             timestamptz NOT NULL DEFAULT now(),
  decided_by             uuid REFERENCES users(id),
  -- The sandbox (a storefront branch with its own preview). Written by the sandbox tool;
  -- only an approved decision can get one.
  sandbox_status         text CHECK (sandbox_status IN ('in_sandbox', 'published', 'withdrawn')),
  sandbox_ref            text,
  sandbox_at             timestamptz,
  CHECK (sandbox_status IS NULL OR decision = 'approved'),
  UNIQUE (organization_id, link_id, cad_model_revision_id)
);
ALTER TABLE storefront_geometry_decisions ENABLE ROW LEVEL SECURITY;
