-- 0082 — Storefront-only keys live here, next to the planner mappings.
-- ============================================================================
-- Decided by Matte 2026-12-03: whether a storefront key builds something is
-- one decision, made in one place. A key is either
--   * mapped      — an active planner_mappings row points it at a BOM node,
--   * storefront only — the store needs it (3D view, a price rule, a choice
--                   that builds nothing) and it must never reach an order, or
--   * not reviewed — neither yet; the BOM Mapping Check lists it as a gap.
-- Never both mapped and storefront only: the triggers below refuse it.
--
-- Order Operations used to keep this mark itself (its item 0083). It now
-- reports the keys it sees in orders and carts here (reportStorefrontKeys)
-- and copies the marks back (listStorefrontKeys); its trigger still strips
-- marked keys from an order line before the line is stored.
--
-- No new table: the marks are columns on planner_catalog_entries, which is
-- already tenant-scoped and in TENANT_TABLES.

ALTER TABLE planner_catalog_entries
  ADD COLUMN storefront_only         boolean NOT NULL DEFAULT false,
  ADD COLUMN storefront_only_reason  text,
  ADD COLUMN storefront_only_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN storefront_only_by_name text,
  ADD COLUMN storefront_only_at      timestamptz,
  -- When Order Operations first and last saw the key in an order line or cart.
  ADD COLUMN first_seen_in_orders_at timestamptz,
  ADD COLUMN last_seen_in_orders_at  timestamptz,
  ADD CONSTRAINT planner_catalog_entries_reason_when_storefront_only
    CHECK (NOT storefront_only OR length(btrim(coalesce(storefront_only_reason, ''))) BETWEEN 1 AND 500);

CREATE INDEX planner_catalog_entries_storefront_only
  ON planner_catalog_entries (organization_id, source_type, source_key) WHERE storefront_only;

-- A key marked storefront only gets no active mapping ...
CREATE OR REPLACE FUNCTION planner_mappings_not_storefront_only()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.is_active AND EXISTS (
    SELECT 1 FROM planner_catalog_entries c
    WHERE c.organization_id = NEW.organization_id
      AND c.source_type = NEW.source_type AND c.source_key = NEW.source_key
      AND c.storefront_only
  ) THEN
    RAISE EXCEPTION 'planner_key_storefront_only: % % is marked storefront only; include it again before mapping it', NEW.source_type, NEW.source_key
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER planner_mappings_not_storefront_only
  BEFORE INSERT OR UPDATE OF is_active ON planner_mappings
  FOR EACH ROW EXECUTE FUNCTION planner_mappings_not_storefront_only();

-- ... and a mapped key is not marked storefront only.
CREATE OR REPLACE FUNCTION planner_catalog_storefront_only_unmapped()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.storefront_only AND EXISTS (
    SELECT 1 FROM planner_mappings m
    WHERE m.organization_id = NEW.organization_id
      AND m.source_type = NEW.source_type AND m.source_key = NEW.source_key
      AND m.is_active
  ) THEN
    RAISE EXCEPTION 'planner_key_mapped: % % has an active mapping; deactivate it before marking the key storefront only', NEW.source_type, NEW.source_key
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER planner_catalog_storefront_only_unmapped
  BEFORE INSERT OR UPDATE OF storefront_only ON planner_catalog_entries
  FOR EACH ROW EXECUTE FUNCTION planner_catalog_storefront_only_unmapped();

-- Order Operations' report of the keys it has seen. Adds a key the catalog
-- does not have (label = the key), and widens first/last seen on the rest.
-- A mark Order Operations made before 0082 is adopted once, and only for a
-- key nobody has decided here yet (not marked, never marked, not mapped).
-- One call, one statement per step; p_items is
--   [{ source_type, source_key, first_seen_at, last_seen_at,
--      mark: { reason, by_name, at } | null }]
CREATE OR REPLACE FUNCTION planner_catalog_report_seen(p_org uuid, p_items jsonb)
RETURNS TABLE (added int, adopted int)
LANGUAGE plpgsql AS $$
DECLARE
  n_added   int := 0;
  n_adopted int := 0;
BEGIN
  WITH items AS (
    SELECT DISTINCT ON (i->>'source_type', btrim(i->>'source_key'))
      i->>'source_type' AS source_type,
      btrim(i->>'source_key') AS source_key,
      nullif(i->>'first_seen_at', '')::timestamptz AS first_seen,
      nullif(i->>'last_seen_at', '')::timestamptz AS last_seen
    FROM jsonb_array_elements(p_items) AS i
  ), ins AS (
    INSERT INTO planner_catalog_entries AS c
      (organization_id, source_type, source_key, label, first_seen_in_orders_at, last_seen_in_orders_at)
    SELECT p_org, items.source_type, items.source_key, items.source_key, items.first_seen, items.last_seen
    FROM items
    ON CONFLICT (organization_id, source_type, source_key) DO UPDATE
      SET first_seen_in_orders_at = least(coalesce(c.first_seen_in_orders_at, excluded.first_seen_in_orders_at), excluded.first_seen_in_orders_at),
          last_seen_in_orders_at  = greatest(coalesce(c.last_seen_in_orders_at, excluded.last_seen_in_orders_at), excluded.last_seen_in_orders_at)
    RETURNING (xmax = 0) AS inserted
  )
  SELECT count(*) FILTER (WHERE inserted) INTO n_added FROM ins;

  WITH marks AS (
    SELECT i->>'source_type' AS source_type, btrim(i->>'source_key') AS source_key,
           btrim(i#>>'{mark,reason}') AS reason, nullif(btrim(i#>>'{mark,by_name}'), '') AS by_name,
           coalesce(nullif(i#>>'{mark,at}', '')::timestamptz, now()) AS at
    FROM jsonb_array_elements(p_items) AS i
    WHERE jsonb_typeof(i->'mark') = 'object' AND length(btrim(coalesce(i#>>'{mark,reason}', ''))) BETWEEN 1 AND 500
  ), upd AS (
    UPDATE planner_catalog_entries c
       SET storefront_only = true, storefront_only_reason = marks.reason,
           storefront_only_by = NULL,
           storefront_only_by_name = coalesce(marks.by_name, 'Order Operations') || ' (in Order Operations)',
           storefront_only_at = marks.at, updated_at = now()
      FROM marks
     WHERE c.organization_id = p_org AND c.source_type = marks.source_type AND c.source_key = marks.source_key
       AND NOT c.storefront_only AND c.storefront_only_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM planner_mappings m
         WHERE m.organization_id = p_org AND m.source_type = c.source_type AND m.source_key = c.source_key AND m.is_active)
    RETURNING 1
  )
  SELECT count(*) INTO n_adopted FROM upd;

  RETURN QUERY SELECT n_added, n_adopted;
END $$;
