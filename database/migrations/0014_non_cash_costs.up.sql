-- Biaya tanpa uang keluar (makan malam karyawan, makanan free charge, bahan terbuang), dicatat bernilai Rupiah.
-- TIDAK memengaruhi kas laci, rekening, maupun total pengeluaran uang; dilaporkan terpisah.
CREATE TABLE non_cash_costs (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES stores(id),
  cost_date date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('EMPLOYEE_MEAL','FREE_CHARGE','FOOD_WASTE')),
  description text NOT NULL,
  quantity integer CHECK (quantity IS NULL OR quantity > 0),     -- jumlah porsi/unit (opsional)
  amount numeric(14,2) NOT NULL CHECK (amount > 0),              -- nilai Rupiah yang diinput pencatat
  basis text NOT NULL CHECK (basis IN ('SELLING_PRICE','MANUAL')),
  product_id uuid REFERENCES products(id),                        -- bila diisi dari menu (harga jual saat itu)
  status text NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED','VOIDED')),
  void_reason text,
  voided_by uuid REFERENCES users(id),
  voided_at timestamptz,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT non_cash_void_fields CHECK (status <> 'VOIDED' OR (void_reason IS NOT NULL AND voided_by IS NOT NULL))
);
CREATE INDEX non_cash_costs_date_idx ON non_cash_costs(store_id, cost_date);
