-- Buku rekening bank, mutasi bank, rekonsiliasi saldo, dan uang masuk laci (cash-in).

CREATE TABLE bank_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id),
  name text NOT NULL,                       -- mis. "BCA Operasional"
  bank_name text,
  account_hint text,                        -- 4 digit terakhir saja, bukan nomor lengkap
  opening_balance numeric(14,2) NOT NULL,   -- saldo menurut mutasi bank pada opening_date
  opening_date date NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, name)
);

CREATE TABLE bank_entries (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES stores(id),
  bank_account_id uuid NOT NULL REFERENCES bank_accounts(id),
  entry_date date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('QRIS_SETTLEMENT','TRANSFER_IN','OTHER_IN','ATM_WITHDRAWAL','BANK_FEE','TRANSFER_OUT','OTHER_OUT')),
  direction text NOT NULL CHECK (direction IN ('IN','OUT')),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  description text NOT NULL,
  reference text,
  status text NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED','VOIDED')),
  void_reason text,
  voided_by uuid REFERENCES users(id),
  voided_at timestamptz,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bank_entries_direction CHECK ((kind IN ('QRIS_SETTLEMENT','TRANSFER_IN','OTHER_IN') AND direction='IN') OR (kind IN ('ATM_WITHDRAWAL','BANK_FEE','TRANSFER_OUT','OTHER_OUT') AND direction='OUT')),
  CONSTRAINT bank_entries_void_fields CHECK (status <> 'VOIDED' OR (void_reason IS NOT NULL AND voided_by IS NOT NULL))
);
CREATE INDEX bank_entries_account_date_idx ON bank_entries(bank_account_id, entry_date);

CREATE TABLE bank_reconciliations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id),
  bank_account_id uuid NOT NULL REFERENCES bank_accounts(id),
  statement_date date NOT NULL,
  statement_balance numeric(14,2) NOT NULL,   -- saldo akhir menurut mutasi bank
  book_balance numeric(14,2) NOT NULL,        -- saldo menurut catatan aplikasi pada tanggal itu
  difference numeric(14,2) NOT NULL,          -- statement - book
  note text,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bank_recon_note CHECK (difference = 0 OR note IS NOT NULL)
);
CREATE INDEX bank_recon_idx ON bank_reconciliations(bank_account_id, statement_date DESC, created_at DESC);

CREATE TABLE cash_movements (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES stores(id),
  cash_session_id uuid NOT NULL REFERENCES cash_sessions(id),
  kind text NOT NULL CHECK (kind IN ('ATM_WITHDRAWAL','OWNER_CAPITAL','OTHER_IN')),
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
  CONSTRAINT cash_movements_atm_link CHECK ((kind = 'ATM_WITHDRAWAL') = (bank_entry_id IS NOT NULL)),
  CONSTRAINT cash_movements_void_fields CHECK (status <> 'VOIDED' OR (void_reason IS NOT NULL AND voided_by IS NOT NULL))
);
CREATE INDEX cash_movements_session_idx ON cash_movements(cash_session_id);

INSERT INTO permissions(code) VALUES ('cash.movement'),('bank.view'),('bank.manage') ON CONFLICT DO NOTHING;
