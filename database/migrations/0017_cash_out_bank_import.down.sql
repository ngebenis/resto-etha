DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM cash_outs) OR EXISTS (SELECT 1 FROM bank_entries WHERE kind IN ('CASH_DEPOSIT','OWNER_WITHDRAWAL') OR source='IMPORT') THEN
    RAISE EXCEPTION 'Tidak bisa rollback 0017: sudah ada setor/penarikan owner atau mutasi impor';
  END IF;
END $$;
DROP TABLE cash_outs;
DROP INDEX bank_entries_import_hash_uq;
ALTER TABLE bank_entries DROP COLUMN import_hash;
ALTER TABLE bank_entries DROP COLUMN source;
ALTER TABLE bank_entries DROP CONSTRAINT bank_entries_kind_check;
ALTER TABLE bank_entries DROP CONSTRAINT bank_entries_direction;
ALTER TABLE bank_entries ADD CONSTRAINT bank_entries_kind_check CHECK (kind IN ('QRIS_SETTLEMENT','TRANSFER_IN','OTHER_IN','ATM_WITHDRAWAL','BANK_FEE','TRANSFER_OUT','OTHER_OUT'));
ALTER TABLE bank_entries ADD CONSTRAINT bank_entries_direction CHECK ((kind IN ('QRIS_SETTLEMENT','TRANSFER_IN','OTHER_IN') AND direction='IN') OR (kind IN ('ATM_WITHDRAWAL','BANK_FEE','TRANSFER_OUT','OTHER_OUT') AND direction='OUT'));
ALTER TABLE stores DROP COLUMN cash_approval_limit;
DELETE FROM role_permissions WHERE permission_code = 'cash.approve';
DELETE FROM permissions WHERE code='cash.approve';
