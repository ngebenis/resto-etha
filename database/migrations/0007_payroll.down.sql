DELETE FROM role_permissions WHERE permission_code IN ('hr.view','hr.manage','payroll.pay');
DELETE FROM permissions WHERE code IN ('hr.view','hr.manage','payroll.pay');
DROP TABLE IF EXISTS extra_job_bonuses;
DROP TABLE IF EXISTS attendance_days;
DROP TABLE IF EXISTS payroll_payouts;
DROP TABLE IF EXISTS employees;
