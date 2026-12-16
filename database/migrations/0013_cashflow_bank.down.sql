DELETE FROM role_permissions WHERE permission_code IN ('cash.movement','bank.view','bank.manage');
DELETE FROM permissions WHERE code IN ('cash.movement','bank.view','bank.manage');
DROP TABLE cash_movements;
DROP TABLE bank_reconciliations;
DROP TABLE bank_entries;
DROP TABLE bank_accounts;
