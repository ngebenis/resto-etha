DROP TABLE IF EXISTS goods_receipt_items, goods_receipts, purchase_order_items, purchase_orders, suppliers, stock_opnames, stock_movements, inventory_balances, ingredient_units, ingredients, inventory_categories CASCADE;
DROP FUNCTION IF EXISTS stock_movements_immutable();
DELETE FROM permissions WHERE code IN ('inventory.view','inventory.manage','inventory.waste','inventory.approve');
