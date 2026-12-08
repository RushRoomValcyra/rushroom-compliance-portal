-- 0092: the variant group for the S Left-Right / L Middle door was named
-- "Door panel 388/389 (...)" by 0086, built from the keys it serves
-- (door_*_388mm and door_*_389mm). The door is 388 since Matte's replace on
-- 2026-12-03. Name only: the code is never renamed, and the four key mappings,
-- members, links, order lines and costs are untouched.
update public.component_variant_groups
   set name = 'Door panel 388 (S Left-Right, L Middle)'
 where id = '1b2e59c7-aed5-444b-a72f-34b053d0b2a8'
   and name = 'Door panel 388/389 (S Left-Right, L Middle)';
