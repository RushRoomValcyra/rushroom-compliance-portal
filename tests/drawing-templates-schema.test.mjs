// Drawing Templates phase 1 — the migration (docs/DRAWING_TEMPLATES.md §10.1).
// Static, no network: 0070 creates part_types and drawing_template_items as
// tenant tables (organization_id NOT NULL → organizations, RLS on), widens the
// history CHECK with part_type_changed, gives the render job mode 'sandbox'
// and its shape, seeds the seven types and marks flat_panel the Base.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const FILE = "supabase/migrations/0070_part_types_and_template_items.sql";
const raw = () => readFileSync(join(root, FILE), "utf8");
// Comments stripped: a value named only in a comment is not in the schema.
const sql = () => raw().replace(/^\s*--.*$/gm, "").replace(/--.*$/gm, "");
const table = (src, name) => {
  const m = src.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${name} \\(([\\s\\S]*?)\\n\\);`));
  assert.ok(m, `${name} is not created (or its CREATE TABLE does not end with ");" on its own line)`);
  return m[1];
};

test("0070 exists", () => {
  assert.ok(existsSync(join(root, FILE)), `${FILE} is missing`);
});

test("both new tables are tenant tables with RLS on", () => {
  const src = sql();
  for (const name of ["part_types", "drawing_template_items"]) {
    assert.match(table(src, name), /organization_id\s+UUID NOT NULL REFERENCES organizations\(id\)/, `${name} lacks organization_id NOT NULL → organizations`);
    assert.match(src, new RegExp(`ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY;`), `${name} has no RLS`);
  }
});

test("the history CHECK carries all twelve change types, part_type_changed included", () => {
  const src = sql();
  const m = src.match(/ADD CONSTRAINT bom_component_history_change_type_check\s+CHECK \(change_type IN \(([\s\S]*?)\)\);/);
  assert.ok(m, "the history CHECK is not re-added");
  const values = [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
  assert.deepEqual(values.sort(), [
    "cad_deleted", "created", "document_linked", "document_revised", "drawing_adopted", "drawing_deleted",
    "drawing_linked", "drawing_released", "drawing_revised", "part_type_changed", "updated", "version_bumped",
  ]);
  // Widened FIRST, before anything that could write the new value.
  assert.ok(src.indexOf("bom_component_history_change_type_check") < src.indexOf("CREATE TABLE IF NOT EXISTS part_types"));
});

test("the render job gains mode sandbox and a CHECK per mode", () => {
  const src = sql();
  assert.match(src, /ADD CONSTRAINT drawing_render_jobs_mode_check\s+CHECK \(mode IN \('issue', 'iterate', 'sandbox'\)\);/);
  const shape = src.match(/ADD CONSTRAINT drawing_render_jobs_mode_shape CHECK \(([\s\S]*?)\n\);/);
  assert.ok(shape, "the mode shape CHECK is missing");
  assert.match(shape[1], /mode IN \('issue','iterate'\) AND issue IS NOT NULL AND spec IS NOT NULL AND template_item_id IS NULL/);
  for (const k of ["template_item_id IS NOT NULL", "drawing_id IS NULL", "created_drawing = FALSE", "issue IS NULL",
                   "spec_patch_id IS NULL", "replaces_revision_id IS NULL", "spec_version_id IS NOT NULL"]) {
    assert.ok(shape[1].includes(k), `the sandbox shape lacks ${k}`);
  }
  assert.match(src, /ALTER COLUMN issue DROP NOT NULL/);
  assert.match(src, /ALTER COLUMN spec\s+DROP NOT NULL/);
  assert.match(src, /ADD COLUMN IF NOT EXISTS template_item_id UUID REFERENCES drawing_template_items\(id\) ON DELETE CASCADE/);
});

test("the CAD file FKs point at cad_model_files (there is no cad_files table)", () => {
  const src = sql();
  assert.ok(!/REFERENCES cad_files\(/.test(src), "a FK names cad_files");
  assert.match(table(src, "part_types"), /reference_cad_file_id\s+UUID REFERENCES cad_model_files\(id\)/);
  assert.match(table(src, "drawing_template_items"), /cad_file_id\s+UUID REFERENCES cad_model_files\(id\) ON DELETE CASCADE/);
});

test("the seven types are seeded once per organisation", () => {
  const src = sql();
  const seed = src.slice(src.indexOf("INSERT INTO part_types"), src.indexOf("ON CONFLICT (organization_id, key) DO NOTHING;") + 50);
  assert.ok(seed.includes("ON CONFLICT (organization_id, key) DO NOTHING"), "the seed is not idempotent");
  for (const [key, name] of [["side_panel", "Side panel"], ["shelf", "Shelf"], ["door", "Door"], ["plinth", "Plinth"],
                             ["back_panel", "Back panel"], ["bottom", "Bottom"], ["top", "Top"]]) {
    assert.match(seed, new RegExp(`\\('${key}',\\s*'${name}'`), `${name} is not seeded`);
  }
  assert.match(seed, /\('door',\s*'Door',\s*'door',/, "Door is not the door sheet family");
});

test("flat_panel becomes the Base; one Base and one rule set per type per org", () => {
  const src = sql();
  assert.match(src, /UPDATE drawing_render_specs SET level = 'base' WHERE name = 'flat_panel';/);
  assert.match(src, /CREATE UNIQUE INDEX IF NOT EXISTS idx_drawing_render_specs_one_base\s+ON drawing_render_specs \(organization_id\) WHERE level = 'base';/);
  assert.match(src, /ADD COLUMN IF NOT EXISTS portal_owned BOOLEAN NOT NULL DEFAULT FALSE/);
  assert.match(src, /ADD COLUMN IF NOT EXISTS part_type_id UUID REFERENCES part_types\(id\);/, "bom_components lacks part_type_id");
});

// ---------------------------------------------------------------------------
// Phase 2 — 0071: sandboxes, marks, the feature cache, modes features / catch
// ---------------------------------------------------------------------------
const FILE_2 = "supabase/migrations/0071_template_sandboxes_and_catch.sql";
const sql2 = () => readFileSync(join(root, FILE_2), "utf8").replace(/^\s*--.*$/gm, "").replace(/--.*$/gm, "");

test("0071 exists", () => {
  assert.ok(existsSync(join(root, FILE_2)), `${FILE_2} is missing`);
});

test("0071: the three new tables are tenant tables with RLS on", () => {
  const src = sql2();
  for (const name of ["drawing_template_changes", "drawing_template_marks", "cad_feature_cache"]) {
    assert.match(table(src, name), /organization_id\s+UUID NOT NULL REFERENCES organizations\(id\)/, `${name} lacks organization_id NOT NULL → organizations`);
    assert.match(src, new RegExp(`ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY;`), `${name} has no RLS`);
  }
});

test("0071: the sandbox carries rev, state, origin, bodies and try parts", () => {
  const t = table(sql2(), "drawing_template_changes");
  assert.match(t, /part_type_id\s+UUID NOT NULL REFERENCES part_types\(id\)/);
  assert.match(t, /started_from_version_id\s+UUID REFERENCES drawing_spec_versions\(id\)/);
  assert.match(t, /start_body\s+JSONB NOT NULL/);
  assert.match(t, /operations\s+JSONB NOT NULL DEFAULT '\[\]'/);
  assert.match(t, /\bbody\s+JSONB NOT NULL/);
  assert.match(t, /rev\s+INTEGER NOT NULL DEFAULT 1/);
  assert.match(t, /try_component_ids\s+JSONB NOT NULL DEFAULT '\[\]'/);
  assert.match(t, /CHECK \(origin IN \('page', 'drawing', 'restore'\)\)/);
  assert.match(t, /CHECK \(state IN \('sandbox', 'put_forward', 'saved', 'discarded'\)\)/);
  assert.match(sql2(), /ON drawing_template_changes \(organization_id, part_type_id\) WHERE state = 'put_forward'/, "two put forward per rule set");
});

test("0071: marks cascade with their sandbox; the cache is unique per file, bytes and format", () => {
  const src = sql2();
  assert.match(table(src, "drawing_template_marks"), /change_id\s+UUID NOT NULL REFERENCES drawing_template_changes\(id\) ON DELETE CASCADE/);
  const c = table(src, "cad_feature_cache");
  assert.match(c, /cad_file_id\s+UUID NOT NULL REFERENCES cad_model_files\(id\) ON DELETE CASCADE/);
  assert.match(c, /UNIQUE \(cad_file_id, sha256, features_format\)/);
  assert.ok(!/REFERENCES cad_files\(/.test(src), "a FK names cad_files");
});

test("0071: template items gain change_id and request, and a shape per new purpose", () => {
  const src = sql2();
  assert.match(src, /ADD COLUMN IF NOT EXISTS change_id UUID REFERENCES drawing_template_changes\(id\) ON DELETE CASCADE/);
  assert.match(src, /ADD COLUMN IF NOT EXISTS request\s+JSONB/);
  const catchShape = src.match(/drawing_template_items_catch_shape CHECK \(([\s\S]*?)\n\);/);
  assert.ok(catchShape, "no catch shape");
  for (const k of ["change_id IS NOT NULL", "parts IS NOT NULL", "component_id IS NULL", "cad_file_id IS NULL", "drawing_id IS NULL"]) {
    assert.ok(catchShape[1].includes(k), `the catch item shape lacks ${k}`);
  }
  const featShape = src.match(/drawing_template_items_features_shape CHECK \(([\s\S]*?)\n\);/);
  assert.ok(featShape, "no features shape");
  for (const k of ["component_id IS NOT NULL", "cad_file_id IS NOT NULL", "cad_sha256 IS NOT NULL", "drawing_id IS NULL"]) {
    assert.ok(featShape[1].includes(k), `the features item shape lacks ${k}`);
  }
  assert.match(src, /DROP CONSTRAINT IF EXISTS drawing_template_items_catch_shape;/, "not re-runnable");
});

test("0071: the render job gains features and catch; part columns empty for catch only", () => {
  const src = sql2();
  assert.match(src, /ADD CONSTRAINT drawing_render_jobs_mode_check\s+CHECK \(mode IN \('issue', 'iterate', 'sandbox', 'features', 'catch'\)\);/);
  for (const c of ["component_id", "cad_model_revision_id", "cad_file_id"]) {
    assert.match(src, new RegExp(`ALTER COLUMN ${c}\\s+DROP NOT NULL`), `${c} stays NOT NULL`);
  }
  const shape = src.match(/ADD CONSTRAINT drawing_render_jobs_mode_shape CHECK \(([\s\S]*?)\n\);/);
  assert.ok(shape, "the mode shape CHECK is missing");
  const branches = shape[1].split(/\n\s*OR\s*\n/);
  assert.equal(branches.length, 4, "one branch per mode group");
  const PART = "component_id IS NOT NULL AND cad_model_revision_id IS NOT NULL AND cad_file_id IS NOT NULL";
  const norm = (s) => s.replace(/\s+/g, " ");
  for (const [i, mode] of [[0, "mode IN ('issue','iterate')"], [1, "mode = 'sandbox'"], [2, "mode = 'features'"]]) {
    assert.ok(norm(branches[i]).includes(mode), `branch ${i} is not ${mode}`);
    assert.ok(norm(branches[i]).includes(PART), `${mode} no longer requires its part and CAD`);
  }
  assert.ok(norm(branches[3]).includes("mode = 'catch'"));
  assert.ok(!norm(branches[3]).includes("component_id IS NOT NULL"), "catch requires a part");
  for (const k of ["template_item_id IS NOT NULL", "drawing_id IS NULL", "issue IS NULL", "spec IS NULL"]) {
    assert.ok(branches[2].includes(k) && branches[3].includes(k), `features / catch lack ${k}`);
  }
  // The phase 1 shapes are kept word for word.
  assert.match(branches[0], /issue IS NOT NULL AND spec IS NOT NULL AND template_item_id IS NULL/);
  assert.match(branches[1], /spec_version_id IS NOT NULL/);
});

// ---------------------------------------------------------------------------
// Phase 5 — 0072: a sandbox knows the Base version it was made on
// ---------------------------------------------------------------------------
const FILE_5 = "supabase/migrations/0072_template_sandbox_base.sql";
const raw5 = () => readFileSync(join(root, FILE_5), "utf8");
const sql5 = () => raw5().replace(/^\s*--.*$/gm, "").replace(/--.*$/gm, "");

test("0072 exists and creates no table (the count stays 35)", () => {
  assert.ok(existsSync(join(root, FILE_5)), `${FILE_5} is missing`);
  assert.doesNotMatch(sql5(), /CREATE TABLE/i);
  assert.doesNotMatch(sql5(), /DROP |DELETE /i, "nothing is removed");
});

test("0072: the sandbox gains base_version_id, a key to the spec versions", () => {
  assert.match(sql5(), /ALTER TABLE drawing_template_changes\s+ADD COLUMN IF NOT EXISTS base_version_id UUID REFERENCES drawing_spec_versions\(id\);/);
});

test("0072: existing sandboxes read as made on today's Base of their own organisation, once", () => {
  const src = sql5();
  assert.match(src, /UPDATE drawing_template_changes c SET base_version_id = s\.current_version_id\s+FROM drawing_render_specs s\s+WHERE s\.organization_id = c\.organization_id AND s\.level = 'base' AND c\.base_version_id IS NULL;/);
  assert.match(raw5(), /assumption/i, "the header states what the backfill assumes");
});

test("0072: the newest render per part of a sandbox is one index read", () => {
  assert.match(sql5(), /CREATE INDEX IF NOT EXISTS idx_drawing_template_items_try\s+ON drawing_template_items \(change_id, component_id, created_at DESC\) WHERE purpose = 'try';/);
});

test("0072 changes no CHECK: purpose try and status skipped were admitted in 0070, and a try item fits the part shape", () => {
  assert.doesNotMatch(sql5(), /CONSTRAINT|CHECK/i);
  const items = table(sql(), "drawing_template_items");
  assert.match(items, /purpose IN \('reference','features','catch','try','preview','rebase'\)/);
  assert.match(items, /status IN \('queued','running','done','failed','skipped','cancelled'\)/);
});

// ---------------------------------------------------------------------------
// Phase 6 — 0073: Decide and Save
// ---------------------------------------------------------------------------
const FILE_6 = "supabase/migrations/0073_template_decide_and_save.sql";
const raw6 = () => readFileSync(join(root, FILE_6), "utf8");
const sql6 = () => raw6().replace(/^\s*--.*$/gm, "").replace(/--.*$/gm, "");
const one = (s) => s.replace(/\s+/g, " ");

test("0073 exists, creates no table (the count stays 35) and says when to push it", () => {
  assert.ok(existsSync(join(root, FILE_6)), `${FILE_6} is missing`);
  assert.doesNotMatch(sql6(), /CREATE TABLE/i);
  assert.match(raw6(), /PUSH THIS BEFORE portal-api/);
});

test("0073: a version names its Base, its sandbox, who saved, the coverage and what it restored", () => {
  const src = one(sql6());
  for (const col of [
    "base_version_id UUID REFERENCES drawing_spec_versions(id)",
    "change_id UUID REFERENCES drawing_template_changes(id) ON DELETE SET NULL",
    "saved_by_label TEXT", "coverage JSONB",
    "restored_from_version_id UUID REFERENCES drawing_spec_versions(id)",
  ]) assert.ok(src.includes(`ADD COLUMN IF NOT EXISTS ${col}`), `drawing_spec_versions lacks ${col}`);
});

test("0073: two versions may hold one content: the content key is dropped by its columns and becomes a plain index", () => {
  const src = one(sql6());
  assert.match(src, /con\.conrelid = 'drawing_spec_versions'::regclass AND con\.contype = 'u'/);
  assert.ok(src.includes("= ARRAY['body_sha256','name','organization_id']"), "the key is found by its three columns, whatever its name");
  assert.ok(src.includes("EXECUTE format('ALTER TABLE drawing_spec_versions DROP CONSTRAINT %I', c)"));
  assert.ok(src.includes("CREATE INDEX IF NOT EXISTS idx_drawing_spec_versions_content ON drawing_spec_versions (organization_id, name, body_sha256);"));
  assert.doesNotMatch(src, /CREATE UNIQUE INDEX IF NOT EXISTS idx_drawing_spec_versions_content/);
  assert.ok(src.includes("CREATE INDEX IF NOT EXISTS idx_drawing_spec_versions_change ON drawing_spec_versions (change_id) WHERE change_id IS NOT NULL;"));
  // (organization_id, name, version) stays unique: 0068's, untouched here.
  assert.doesNotMatch(src, /'name','organization_id','version'/);
});

test("0073: the sandbox gains a level, Restore, put forward, saved, the sample and the seed; a Base sandbox has no part type", () => {
  const src = one(sql6());
  for (const col of [
    "level TEXT NOT NULL DEFAULT 'type' CHECK (level IN ('type', 'base'))",
    "restore_version_id UUID REFERENCES drawing_spec_versions(id)", "put_forward_at TIMESTAMPTZ",
    "saved_version_id UUID REFERENCES drawing_spec_versions(id)", "preview_sample JSONB", "seed_label TEXT",
  ]) assert.ok(src.includes(`ADD COLUMN IF NOT EXISTS ${col}`), `drawing_template_changes lacks ${col}`);
  assert.ok(src.includes("ALTER TABLE drawing_template_changes ALTER COLUMN part_type_id DROP NOT NULL;"));
  assert.ok(src.includes("DROP CONSTRAINT IF EXISTS drawing_template_changes_level_shape;"), "not re-runnable");
  assert.ok(src.includes("ADD CONSTRAINT drawing_template_changes_level_shape CHECK ((level = 'type' AND part_type_id IS NOT NULL) OR (level = 'base' AND part_type_id IS NULL));"));
  assert.ok(src.includes("CREATE UNIQUE INDEX IF NOT EXISTS idx_drawing_template_changes_one_base_put_forward ON drawing_template_changes (organization_id) WHERE state = 'put_forward' AND level = 'base';"));
});

test("0073: a preview item belongs to a sandbox and a Base version; a Skipped one needs no CAD file", () => {
  const src = one(sql6());
  assert.ok(src.includes("DROP CONSTRAINT IF EXISTS drawing_template_items_part_shape;"));
  assert.ok(src.includes("ADD CONSTRAINT drawing_template_items_part_shape CHECK ( purpose = 'catch' OR (purpose = 'preview' AND status = 'skipped' AND component_id IS NOT NULL) "
    + "OR (component_id IS NOT NULL AND cad_model_revision_id IS NOT NULL AND cad_file_id IS NOT NULL AND cad_sha256 IS NOT NULL));"));
  assert.ok(src.includes("DROP CONSTRAINT IF EXISTS drawing_template_items_preview_shape;"));
  assert.ok(src.includes("ADD CONSTRAINT drawing_template_items_preview_shape CHECK (purpose <> 'preview' OR (change_id IS NOT NULL AND spec_version_id IS NOT NULL));"));
  assert.ok(src.includes("CREATE INDEX IF NOT EXISTS idx_drawing_template_items_preview ON drawing_template_items (change_id, created_at DESC) WHERE purpose = 'preview';"));
  assert.ok(src.includes("CREATE INDEX IF NOT EXISTS idx_drawing_template_items_preview_drawing ON drawing_template_items (drawing_id) WHERE purpose = 'preview';"));
});

test("0073: the render job gains mode preview, in the sandbox arm of the shape", () => {
  const src = sql6();
  assert.match(src, /ADD CONSTRAINT drawing_render_jobs_mode_check CHECK \(mode IN \('issue', 'iterate', 'sandbox', 'features', 'catch', 'preview'\)\);/);
  const shape = src.match(/ADD CONSTRAINT drawing_render_jobs_mode_shape CHECK \(([\s\S]*?)\)\);/);
  assert.ok(shape, "the mode shape CHECK is missing");
  const arms = shape[1].split(/\n\s*OR /).map(one);
  assert.equal(arms.length, 4, "one arm per mode group");
  assert.ok(arms[0].includes("mode IN ('issue','iterate') AND issue IS NOT NULL AND spec IS NOT NULL AND template_item_id IS NULL"));
  assert.ok(arms[1].startsWith("(mode IN ('sandbox','preview') AND template_item_id IS NOT NULL AND drawing_id IS NULL"));
  for (const k of ["created_drawing = FALSE", "issue IS NULL", "spec_patch_id IS NULL", "replaces_revision_id IS NULL", "spec_version_id IS NOT NULL",
    "component_id IS NOT NULL AND cad_model_revision_id IS NOT NULL AND cad_file_id IS NOT NULL"]) {
    assert.ok(arms[1].includes(k), `the sandbox / preview arm lacks ${k}`);
  }
  assert.ok(arms[2].includes("mode = 'features'") && arms[3].includes("mode = 'catch'"));
  assert.ok(!arms[3].includes("component_id IS NOT NULL"), "catch requires a part");
});

test("0073: one Save is one function: it only writes and raises, and only the service role may call it", () => {
  const src = sql6();
  assert.match(src, /CREATE OR REPLACE FUNCTION drawing_template_save\(p_org UUID, p JSONB\) RETURNS JSONB\s+LANGUAGE plpgsql AS \$\$/);
  for (const text of ["TEMPLATE_SAVE: sandbox moved", "TEMPLATE_SAVE: pointer moved: %", "TEMPLATE_SAVE: name taken: %", "TEMPLATE_SAVE: base moved",
    "TEMPLATE_SAVE: types moved", "TEMPLATE_SAVE: crossed", "TEMPLATE_DECIDE: crossed"]) assert.ok(src.includes(`RAISE EXCEPTION '${text}'`), text);
  assert.equal((src.match(/RAISE EXCEPTION 'TEMPLATE_SAVE: pointer moved: %'/g) || []).length, 1, "a moved pointer only: a name that exists has its own text");
  assert.equal((src.match(/RAISE EXCEPTION/g) || []).length, 7);
  const body = one(src.slice(src.indexOf("CREATE OR REPLACE FUNCTION")));
  // Every Save of an organisation is serialised on the Base's catalogue row, so a type Save and a Base Save cannot cross.
  assert.ok(body.includes("WHERE organization_id = p_org AND level = 'base' AND current_version_id = (p->'change'->>'expect_base')::uuid FOR SHARE;"), "a type Save holds the Base row and is refused when the Base moved");
  assert.ok(body.includes("PERFORM 1 FROM drawing_render_specs WHERE organization_id = p_org AND level = 'base' FOR UPDATE;"), "a Base Save holds the Base row first");
  assert.ok(body.includes("s.level = 'type' AND s.current_version_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p->'versions') x WHERE x.value->>'name' = s.name)"), "a type with a version missing from the fan-out refuses the Base Save");
  assert.ok(body.includes("c.state = 'put_forward' AND c.id <> (p->'change'->>'id')::uuid AND c.level <> lvl"), "a sandbox of the other level put forward refuses the Save");
  // Decide: the lock, both rules, the write.
  const dec = one(src.slice(src.indexOf("CREATE OR REPLACE FUNCTION drawing_template_decide")));
  assert.match(src, /CREATE OR REPLACE FUNCTION drawing_template_decide\(p_org UUID, p_id UUID, p_rev INT\) RETURNS JSONB\s+LANGUAGE plpgsql AS \$\$/);
  assert.ok(dec.includes("PERFORM pg_advisory_xact_lock(hashtext('dtpl_decide:' || p_org::text));"), "Decides of one organisation queue");
  assert.ok(dec.includes("AND state = 'sandbox' AND rev = p_rev FOR UPDATE;"));
  assert.ok(dec.includes("AND (c.level <> lvl OR lvl = 'base' OR c.part_type_id = pt)"), "the same rule set, or the other level");
  assert.ok(dec.includes("SET state = 'put_forward', put_forward_at = NOW(), rev = rev + 1, updated_at = NOW()"));
  assert.match(src, /REVOKE ALL ON FUNCTION drawing_template_decide\(UUID, UUID, INT\) FROM PUBLIC, anon, authenticated;/);
  assert.match(src, /GRANT EXECUTE ON FUNCTION drawing_template_decide\(UUID, UUID, INT\) TO service_role;/);
  // A previewed drawing can still be deleted: the patch a preview row names is forgotten with the patch.
  assert.match(src, /ALTER TABLE drawing_template_items DROP CONSTRAINT IF EXISTS drawing_template_items_spec_patch_id_fkey;/);
  assert.match(src, /ADD CONSTRAINT drawing_template_items_spec_patch_id_fkey\s+FOREIGN KEY \(spec_patch_id\) REFERENCES drawing_spec_patches\(id\) ON DELETE SET NULL;/);
  assert.ok(body.includes("state = 'put_forward' AND rev = (p->'change'->>'rev')::int FOR UPDATE"), "the sandbox row is locked on its rev and state");
  assert.ok(body.includes("AND current_version_id = (v->>'expect_current')::uuid FOR UPDATE"), "the pointer is guarded on what the caller read");
  assert.ok(body.includes("INSERT INTO drawing_spec_versions (id, organization_id, name, version, kind, body, body_sha256, registered_by, origin, author_user_id, "
    + "parent_version_id, note, base_version_id, change_id, saved_by_label, coverage, restored_from_version_id)"));
  assert.ok(body.includes("TRUE, 'type', (v->>'part_type_id')::uuid, TRUE);"), "a type's catalogue row is born portal-owned at its first version");
  assert.ok(body.includes("UPDATE drawing_template_changes SET state = 'saved', saved_version_id = (p->'change'->>'saved_version_id')::uuid"));
  // The pointer move does not touch updated_at: that column is "worker last seen".
  assert.doesNotMatch(body, /UPDATE drawing_render_specs SET[^;]*updated_at/);
  assert.ok(body.includes("WHERE organization_id = p_org"), "every statement is scoped to the caller's organisation");
  assert.match(src, /REVOKE ALL ON FUNCTION drawing_template_save\(UUID, JSONB\) FROM PUBLIC, anon, authenticated;/);
  assert.match(src, /GRANT EXECUTE ON FUNCTION drawing_template_save\(UUID, JSONB\) TO service_role;/);
});
