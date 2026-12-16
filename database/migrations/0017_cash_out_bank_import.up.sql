-- Setor tunai ke rekening, penarikan owner dari laci, batas cash-in besar, dan impor mutasi bank.

ALTER TABLE stores ADD COLUMN cash_approval_limit numeric(14,2) CHECK (cash_approval_limit IS NULL OR cash_approval_limit >= 0);
COMMENT ON COLUMN stores.cash_approval_limit IS 'NULL = tanpa batas. Cash-in/setor/penarikan owner di atas nilai ini hanya boleh dicatat user dengan izin cash.approve.';

-- Jenis mutasi bank baru: CASH_DEPOSIT (masuk, dari setor tunai laci) dan OWNER_WITHDRAWAL (keluar, penarikan owner dari rekening).
ALTER TABLE bank_entries DROP CONSTRAINT bank_entries_kind_check;
ALTER TABLE bank_entries DROP CONSTRAINT bank_entries_direction;
ALTER TABLE bank_entries ADD CONSTRAINT bank_entries_kind_check CHECK (kind IN ('QRIS_SETTLEMENT','TRANSFER_IN','OTHER_IN','CASH_DEPOSIT','ATM_WITHDRAWAL','BANK_FEE','TRANSFER_OUT','OTHER_OUT','OWNER_WITHDRAWAL'));
ALTER TABLE bank_entries ADD CONSTRAINT bank_entries_direction CHECK (
  (kind IN ('QRIS_SETTLEMENT','TRANSFER_IN','OTHER_IN','CASH_DEPOSIT') AND direction='IN') OR
  (kind IN ('ATM_WITHDRAWAL','BANK_FEE','TRANSFER_OUT','OTHER_OUT','OWNER_WITHDRAWAL') AND direction='OUT'));
ALTER TABLE bank_entries ADD COLUMN source text NOT NULL DEFAULT 'MANUAL' CHECK (source IN ('MANUAL','IMPORT'));
ALTER TABLE bank_entries ADD COLUMN import_hash text;
CREATE UNIQUE INDEX bank_entries_import_hash_uq ON bank_entries(bank_account_id, import_hash) WHERE import_hash IS NOT NULL;

-- Uang keluar dari laci selain pengeluaran/gaji: setor ke rekening atau penarikan owner.
CREATE TABLE cash_outs (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES stores(id),
  cash_session_id uuid NOT NULL REFERENCES cash_sessions(id),
  kind text NOT NULL CHECK (kind IN ('BANK_DEPOSIT','OWNER_WITHDRAWAL')),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  description text NOT NULL,
  reference text,
  bank_entry_id uuid UNIQUE REFERENCES bank_entries(id),
  status text NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED','VOIDED')),
  void_reason text,
  voided_by uuid REFERENCES users(id),
  voided_at timestamptz,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cash_outs_deposit_link CHECK ((kind = 'BANK_DEPOSIT') = (bank_entry_id IS NOT NULL)),
  CONSTRAINT cash_outs_void_fields CHECK (status <> 'VOIDED' OR (void_reason IS NOT NULL AND voided_by IS NOT NULL))
);
CREATE INDEX cash_outs_session_idx ON cash_outs(cash_session_id);

INSERT INTO permissions(code) VALUES ('cash.approve') ON CONFLICT DO NOTHING;
