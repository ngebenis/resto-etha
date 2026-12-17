-- Lampiran bukti pengeluaran (foto nota / PDF). Disimpan di PostgreSQL agar ikut backup.
CREATE TABLE expense_attachments (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES stores(id),
  expense_id uuid NOT NULL REFERENCES expenses(id),
  filename text NOT NULL,
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg','image/png','image/webp','application/pdf')),
  size_bytes integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 3145728),
  data bytea NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  removed_by uuid REFERENCES users(id),
  remove_reason text,
  CHECK ((removed_at IS NULL) = (removed_by IS NULL))
);
CREATE INDEX expense_attachments_expense_idx ON expense_attachments(expense_id);
