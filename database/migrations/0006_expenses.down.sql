DROP INDEX IF EXISTS cash_sessions_closed_idx;
DROP INDEX IF EXISTS orders_closed_idx;
DROP TABLE IF EXISTS expenses;
DROP TABLE IF EXISTS expense_categories;
ALTER TABLE stores DROP COLUMN IF EXISTS expense_approval_limit;
DELETE FROM permissions WHERE code IN ('expense.create','expense.approve');
