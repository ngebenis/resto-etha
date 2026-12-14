-- Fase 9: pengeluaran operasional. Laporan dibaca langsung dari tabel transaksi sumber (tidak ada tabel agregat).
ALTER TABLE stores ADD COLUMN expense_approval_limit numeric(14,2) CHECK (expense_approval_limit IS NULL OR expense_approval_limit >= 0);
COMMENT ON COLUMN stores.expense_approval_limit IS 'NULL = tanpa persetujuan. Pengeluaran di atas nilai ini oleh non-approver menunggu persetujuan.';

CREATE TABLE expense_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id),
  name text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  is_sample boolean NOT NULL DEFAULT false,     -- kategori contoh dari pembahasan, belum final
  UNIQUE (store_id, name)
);

CREATE UNIQUE INDEX expense_categories_name_ci ON expense_categories(store_id, lower(btrim(name)));

CREATE TABLE expenses (
  id uuid PRIMARY KEY,                           -- dibuat client => kirim ulang idempotent
  store_id uuid NOT NULL REFERENCES stores(id),
  expense_date date NOT NULL,                    -- tanggal bisnis (zona waktu toko)
  category_id uuid NOT NULL REFERENCES expense_categories(id),
  description text NOT NULL CHECK (char_length(btrim(description)) >= 3),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  source text NOT NULL CHECK (source IN ('CASH_DRAWER','OTHER')),   -- CASH_DRAWER mengurangi kas shift; OTHER = sumber lain (kas besar/transfer)
  cash_session_id uuid REFERENCES cash_sessions(id),
  receipt_ref text,                              -- nomor nota/keterangan bukti; unggah lampiran belum ada
  status text NOT NULL CHECK (status IN ('PENDING_APPROVAL','APPROVED','REJECTED','VOIDED')),
  created_by uuid NOT NULL REFERENCES users(id),
  approved_by uuid REFERENCES users(id),
  approved_at timestamptz,
  reject_reason text,
  void_reason text,
  voided_by uuid REFERENCES users(id),
  voided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT expenses_drawer_session CHECK (source <> 'CASH_DRAWER' OR cash_session_id IS NOT NULL),
  CONSTRAINT expenses_other_no_session CHECK (source <> 'OTHER' OR cash_session_id IS NULL),
  CONSTRAINT expenses_reject_reason CHECK (status <> 'REJECTED' OR reject_reason IS NOT NULL),
  CONSTRAINT expenses_void_reason CHECK (status <> 'VOIDED' OR (void_reason IS NOT NULL AND voided_by IS NOT NULL)),
  CONSTRAINT expenses_approved_fields CHECK (status <> 'APPROVED' OR approved_by IS NOT NULL)
);
CREATE INDEX expenses_date_idx ON expenses(store_id, expense_date);
CREATE INDEX expenses_session_idx ON expenses(cash_session_id) WHERE cash_session_id IS NOT NULL;

CREATE INDEX orders_closed_idx ON orders(store_id, closed_at) WHERE status = 'PAID';
CREATE INDEX cash_sessions_closed_idx ON cash_sessions(store_id, closed_at) WHERE status = 'CLOSED';

INSERT INTO permissions(code) VALUES ('expense.create'),('expense.approve') ON CONFLICT DO NOTHING;
