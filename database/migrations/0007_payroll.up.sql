-- Fase 9b: karyawan, absensi harian, bonus, dan pembayaran upah harian.
-- Aturan (dari owner): upah harian; bonus ekstra harian bila ada; TIDAK ada lembur; bonus Sabtu & Minggu; sebagian orang
-- mendapat bonus per pekerjaan ekstra. Nominal TIDAK di-seed: diisi manajer per karyawan.
CREATE TABLE employees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id),
  user_id uuid REFERENCES users(id),                 -- opsional: karyawan yang juga punya akun
  full_name text NOT NULL CHECK (char_length(btrim(full_name)) >= 2),
  position text,
  daily_wage numeric(14,2) NOT NULL DEFAULT 0 CHECK (daily_wage >= 0),
  weekend_bonus numeric(14,2) NOT NULL DEFAULT 0 CHECK (weekend_bonus >= 0),   -- per hari hadir pada Sabtu/Minggu
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX employees_name_ci ON employees(store_id, lower(btrim(full_name)));

CREATE TABLE payroll_payouts (
  id uuid PRIMARY KEY,                                -- dibuat client => kirim ulang idempotent
  store_id uuid NOT NULL REFERENCES stores(id),
  employee_id uuid NOT NULL REFERENCES employees(id),
  paid_date date NOT NULL,                            -- tanggal bisnis pembayaran
  up_to_date date NOT NULL,                           -- membayar semua item belum dibayar dengan tanggal kerja <= ini
  wage_total numeric(14,2) NOT NULL CHECK (wage_total >= 0),
  weekend_total numeric(14,2) NOT NULL CHECK (weekend_total >= 0),
  daily_bonus_total numeric(14,2) NOT NULL CHECK (daily_bonus_total >= 0),
  extra_total numeric(14,2) NOT NULL CHECK (extra_total >= 0),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  source text NOT NULL CHECK (source IN ('CASH_DRAWER','OTHER')),
  cash_session_id uuid REFERENCES cash_sessions(id),
  status text NOT NULL DEFAULT 'PAID' CHECK (status IN ('PAID','VOIDED')),
  paid_by uuid NOT NULL REFERENCES users(id),
  void_reason text,
  voided_by uuid REFERENCES users(id),
  voided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payouts_total_sum CHECK (amount = wage_total + weekend_total + daily_bonus_total + extra_total),
  CONSTRAINT payouts_drawer_session CHECK (source <> 'CASH_DRAWER' OR cash_session_id IS NOT NULL),
  CONSTRAINT payouts_other_no_session CHECK (source <> 'OTHER' OR cash_session_id IS NULL),
  CONSTRAINT payouts_void_fields CHECK (status <> 'VOIDED' OR (void_reason IS NOT NULL AND voided_by IS NOT NULL))
);
CREATE INDEX payouts_session_idx ON payroll_payouts(cash_session_id) WHERE cash_session_id IS NOT NULL;
CREATE INDEX payouts_employee_idx ON payroll_payouts(employee_id, paid_date);

CREATE TABLE attendance_days (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES stores(id),
  employee_id uuid NOT NULL REFERENCES employees(id),
  work_date date NOT NULL,
  -- snapshot saat dicatat: perubahan upah/bonus nanti tidak mengubah hari yang sudah tercatat
  wage numeric(14,2) NOT NULL CHECK (wage >= 0),
  weekend_bonus numeric(14,2) NOT NULL DEFAULT 0 CHECK (weekend_bonus >= 0),
  daily_bonus numeric(14,2) NOT NULL DEFAULT 0 CHECK (daily_bonus >= 0),
  daily_bonus_note text,
  note text,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','CANCELLED')),
  cancel_reason text,
  payout_id uuid REFERENCES payroll_payouts(id),
  recorded_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT attendance_bonus_note CHECK (daily_bonus = 0 OR char_length(btrim(coalesce(daily_bonus_note,''))) >= 3),
  CONSTRAINT attendance_cancel_reason CHECK (status <> 'CANCELLED' OR cancel_reason IS NOT NULL),
  CONSTRAINT attendance_cancelled_unpaid CHECK (status <> 'CANCELLED' OR payout_id IS NULL)
);
CREATE UNIQUE INDEX attendance_one_active_per_day ON attendance_days(employee_id, work_date) WHERE status = 'ACTIVE';
CREATE INDEX attendance_date_idx ON attendance_days(store_id, work_date);
CREATE INDEX attendance_unpaid_idx ON attendance_days(employee_id, work_date) WHERE payout_id IS NULL AND status = 'ACTIVE';

CREATE TABLE extra_job_bonuses (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES stores(id),
  employee_id uuid NOT NULL REFERENCES employees(id),
  work_date date NOT NULL,
  description text NOT NULL CHECK (char_length(btrim(description)) >= 3),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','CANCELLED')),
  cancel_reason text,
  payout_id uuid REFERENCES payroll_payouts(id),
  recorded_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT extra_cancel_reason CHECK (status <> 'CANCELLED' OR cancel_reason IS NOT NULL),
  CONSTRAINT extra_cancelled_unpaid CHECK (status <> 'CANCELLED' OR payout_id IS NULL)
);
CREATE INDEX extra_bonus_date_idx ON extra_job_bonuses(store_id, work_date);
CREATE INDEX extra_bonus_unpaid_idx ON extra_job_bonuses(employee_id, work_date) WHERE payout_id IS NULL AND status = 'ACTIVE';

INSERT INTO permissions(code) VALUES ('hr.view'),('hr.manage'),('payroll.pay') ON CONFLICT DO NOTHING;
