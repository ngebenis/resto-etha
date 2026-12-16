ALTER TABLE payroll_payouts DROP CONSTRAINT payouts_total_sum;
UPDATE payroll_payouts SET wage_total = wage_total + meal_total, meal_total = 0 WHERE meal_total > 0;  -- down: uang makan dilebur ke upah agar total tetap konsisten
ALTER TABLE payroll_payouts ADD CONSTRAINT payouts_total_sum CHECK (amount = wage_total + weekend_total + daily_bonus_total + extra_total);
ALTER TABLE payroll_payouts DROP COLUMN meal_total;
DROP INDEX IF EXISTS extra_weekend_once;
ALTER TABLE extra_job_bonuses DROP COLUMN kind;
ALTER TABLE attendance_days DROP COLUMN meal_allowance, DROP COLUMN meal_count, DROP COLUMN day_type;
ALTER TABLE attendance_days ADD COLUMN weekend_bonus numeric(14,2) NOT NULL DEFAULT 0 CHECK (weekend_bonus >= 0);
ALTER TABLE employees DROP COLUMN meal_allowance;
ALTER TABLE employees ADD COLUMN weekend_bonus numeric(14,2) NOT NULL DEFAULT 0 CHECK (weekend_bonus >= 0);
