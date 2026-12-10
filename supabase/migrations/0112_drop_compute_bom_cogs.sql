-- compute_bom_cogs() (0007) reads component cost tables that 0012 removed
-- (scenario_overrides, landed_cost_factors, the old component_costs columns), so
-- any call fails. Nothing calls it. Found by the BOM test agent, 2026-12-10.
DROP FUNCTION IF EXISTS compute_bom_cogs(uuid, uuid, uuid);
