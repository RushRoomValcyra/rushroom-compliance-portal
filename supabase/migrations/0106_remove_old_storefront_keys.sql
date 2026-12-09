-- Removes the 56 storefront key names the web store stopped sending
-- (Matte, 2026-12-09: "Delete keys and old carts"; sales have not opened).
--
-- The store renamed its keys in October and November (..._color_0, Hanger,
-- back_panel, skoutdrag_*, drawer_*_handle_color_*, door_*_handle_color_* and
-- ..._handle_bygel_*). No active mapping covers the old names, so they stood as
-- keys nothing resolves. planner_catalog_entries is the discovery list, not a
-- decision: a row is only "this key has been seen". The retired mappings of
-- these keys (planner_mappings history) are kept.
--
-- Order Operations must remove the same keys from its register first (its
-- migration 20261209210000_remove_old_storefront_keys), or its next report
-- (reportStorefrontKeys) puts them back here.
--
-- A key with an active mapping or a storefront-only mark is left alone.

DELETE FROM planner_catalog_entries e
USING (VALUES
  ('cover', 'Cover_color_0'),
  ('door', 'Left_door_380mm_color_0'),
  ('door', 'Left_door_388mm_color_0'),
  ('door', 'Left_door_389mm_color_0'),
  ('door', 'Left_door_397mm_color_0'),
  ('door', 'Left_door_580mm_color_0'),
  ('door', 'Left_door_588mm_color_0'),
  ('door', 'Right_door_380mm_color_0'),
  ('door', 'Right_door_388mm_color_0'),
  ('door', 'Right_door_389mm_color_0'),
  ('door', 'Right_door_397mm_color_0'),
  ('door', 'Right_door_580mm_color_0'),
  ('door', 'Right_door_588mm_color_0'),
  ('door', 'door_left_380mm_color_white_handle_color_silver'),
  ('door', 'door_left_388mm_color_white_handle_color_silver'),
  ('door', 'door_left_388mm_color_white_handle_color_white'),
  ('door', 'door_left_389mm_color_white_handle_bygel_color_gold'),
  ('door', 'door_left_389mm_color_white_handle_color_silver'),
  ('door', 'door_left_389mm_color_white_handle_color_white'),
  ('door', 'door_left_397mm_color_white_handle_bygel_color_gold'),
  ('door', 'door_left_397mm_color_white_handle_color_silver'),
  ('door', 'door_left_397mm_color_white_handle_color_white'),
  ('door', 'door_left_580mm_color_white_handle_color_silver'),
  ('door', 'door_left_580mm_color_white_handle_color_white'),
  ('door', 'door_left_588mm_color_white_handle_bygel_color_gold'),
  ('door', 'door_left_588mm_color_white_handle_color_silver'),
  ('door', 'door_right_388mm_color_white_handle_color_silver'),
  ('door', 'door_right_388mm_color_white_handle_color_white'),
  ('door', 'door_right_389mm_color_white_handle_bygel_color_gold'),
  ('door', 'door_right_389mm_color_white_handle_color_silver'),
  ('door', 'door_right_389mm_color_white_handle_color_white'),
  ('door', 'door_right_397mm_color_white_handle_bygel_color_gold'),
  ('door', 'door_right_397mm_color_white_handle_color_silver'),
  ('door', 'door_right_397mm_color_white_handle_color_white'),
  ('door', 'door_right_580mm_color_white_handle_color_silver'),
  ('door', 'door_right_580mm_color_white_handle_color_white'),
  ('door', 'door_right_588mm_color_white_handle_bygel_color_gold'),
  ('door', 'door_right_588mm_color_white_handle_color_silver'),
  ('interior', 'Cover_bottom_color_0'),
  ('interior', 'Drawer_600_color_0'),
  ('interior', 'Drawer_800_color_0'),
  ('interior', 'Hanger'),
  ('interior', 'Shelf_color_0'),
  ('interior', 'back_panel'),
  ('interior', 'drawer_l_color_white_handle_color_silver'),
  ('interior', 'drawer_l_color_white_handle_color_white'),
  ('interior', 'drawer_m_color_white_handle_color_silver'),
  ('interior', 'drawer_m_color_white_handle_color_white'),
  ('interior', 'skoutdrag_2'),
  ('interior', 'skoutdrag_3'),
  ('interior', 'skoutdrag_skenor_2'),
  ('interior', 'skoutdrag_skenor_3'),
  ('module', 'L_color_0'),
  ('side_panel', 'Side_left_color_0'),
  ('side_panel', 'side_middle_color_0'),
  ('side_panel', 'side_right_color_0')
) AS old(source_type, source_key)
WHERE e.source_type = old.source_type
  AND e.source_key = old.source_key
  AND e.storefront_only IS NOT TRUE
  AND NOT EXISTS (
    SELECT 1 FROM planner_mappings m
    WHERE m.organization_id = e.organization_id
      AND m.source_type = e.source_type
      AND m.source_key = e.source_key
      AND m.is_active);
