DELETE FROM role_permissions WHERE permission_code = 'inventory.costing';
DELETE FROM permissions WHERE code = 'inventory.costing';
ALTER TABLE item_consumptions DROP COLUMN returned_unknown_qty, DROP COLUMN returned_cost_value, DROP COLUMN cost_unknown_qty, DROP COLUMN cost_value;
ALTER TABLE stock_movements DROP COLUMN cost_unknown_qty, DROP COLUMN cost_value, DROP COLUMN cost_method;
DROP TABLE stock_cost_layers;
ALTER TABLE inventory_balances DROP COLUMN avg_cost;
ALTER TABLE stores DROP COLUMN costing_changed_at, DROP COLUMN costing_method;
