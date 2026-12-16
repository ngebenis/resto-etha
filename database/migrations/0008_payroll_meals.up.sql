-- Revisi aturan gaji (owner): bonus Sabtu/Minggu BUKAN otomatis per orang, melainkan sukarela untuk semua karyawan
-- (dicatat manual, nominal bebas). Ditambah uang makan: 2x sehari (siang & sore); setengah hari = upah 1 hari penuh, uang makan 1x.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM attendance_days WHERE weekend_bonus > 0) OR EXISTS (SELECT 1 FROM employees WHERE weekend_bonus > 0)
     OR EXISTS (SELECT 1 FROM payroll_payouts WHERE weekend_total > 0) THEN
    RAISE EXCEPTION 'Ada data bonus akhir pekan otomatis (0007); konversi manual dahulu sebelum migrasi 0008';
  END IF;
END $$;

ALTER TABLE employees DROP COLUMN weekend_bonus;
ALTER TABLE employees ADD COLUMN meal_allowance numeric(14,2) NOT NULL DEFAULT 0 CHECK (meal_allowance >= 0);  -- per kali makan
COMMENT ON COLUMN employees.meal_allowance IS 'Uang makan per kali makan (siang/sore). Sehari penuh = 2x.';

ALTER TABLE attendance_days DROP COLUMN weekend_bonus;
ALTER TABLE attendance_days ADD COLUMN day_type text NOT NULL DEFAULT 'FULL' CHECK (day_type IN ('FULL','HALF'));
ALTER TABLE attendance_days ADD COLUMN meal_count integer NOT NULL DEFAULT 2 CHECK (meal_count BETWEEN 0 AND 2);
ALTER TABLE attendance_days ADD COLUMN meal_allowance numeric(14,2) NOT NULL DEFAULT 0 CHECK (meal_allowance >= 0);  -- snapshot per kali makan
COMMENT ON COLUMN attendance_days.wage IS 'Upah satu hari penuh, juga untuk setengah hari (aturan owner).';

ALTER TABLE extra_job_bonuses ADD COLUMN kind text NOT NULL DEFAULT 'EXTRA_JOB' CHECK (kind IN ('EXTRA_JOB','WEEKEND'));
CREATE UNIQUE INDEX extra_weekend_once ON extra_job_bonuses(employee_id, work_date) WHERE kind = 'WEEKEND' AND status = 'ACTIVE';

ALTER TABLE payroll_payouts ADD COLUMN meal_total numeric(14,2) NOT NULL DEFAULT 0 CHECK (meal_total >= 0);
ALTER TABLE payroll_payouts DROP CONSTRAINT payouts_total_sum;
ALTER TABLE payroll_payouts ADD CONSTRAINT payouts_total_sum CHECK (amount = wage_total + meal_total + weekend_total + daily_bonus_total + extra_total);
COMMENT ON COLUMN payroll_payouts.weekend_total IS 'Jumlah bonus akhir pekan sukarela (extra_job_bonuses.kind=WEEKEND)';
COMMENT ON COLUMN payroll_payouts.extra_total IS 'Jumlah bonus pekerjaan ekstra (kind=EXTRA_JOB)';
