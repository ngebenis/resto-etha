DROP TABLE IF EXISTS print_jobs;
DROP TABLE IF EXISTS printers;
DELETE FROM permissions WHERE code IN ('printer.manage','print.reprint');
