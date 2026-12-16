-- Titipan: barang milik pihak lain (mis. krupuk) yang dibayar pelanggan lewat QRIS restoran di luar tagihan POS.
-- Uang yang masuk BUKAN penjualan restoran; restoran berutang ke penitip sampai dibayar tunai dari laci.
CREATE TABLE consignment_vendors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id),
  name text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX consignment_vendors_name_ci ON consignment_vendors(store_id, lower(btrim(name)));

CREATE TABLE consignment_entries (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES stores(id),
  vendor_id uuid NOT NULL REFERENCES consignment_vendors(id),
  kind text NOT NULL CHECK (kind IN ('QRIS_RECEIVED','CASH_PAID')),
  entry_date date NOT NULL,
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  note text,
  reference text,                                   -- bukti QRIS / tanda terima penitip
  cash_session_id uuid REFERENCES cash_sessions(id), -- wajib untuk CASH_PAID (mengurangi kas laci)
  status text NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED','VOIDED')),
  void_reason text,
  voided_by uuid REFERENCES users(id),
  voided_at timestamptz,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT consignment_paid_session CHECK ((kind = 'CASH_PAID') = (cash_session_id IS NOT NULL)),
  CONSTRAINT consignment_void_fields CHECK (status <> 'VOIDED' OR (void_reason IS NOT NULL AND voided_by IS NOT NULL))
);
CREATE INDEX consignment_entries_vendor_idx ON consignment_entries(vendor_id, entry_date);
CREATE INDEX consignment_entries_session_idx ON consignment_entries(cash_session_id) WHERE cash_session_id IS NOT NULL;

INSERT INTO permissions(code) VALUES ('consignment.record'),('consignment.manage') ON CONFLICT DO NOTHING;
