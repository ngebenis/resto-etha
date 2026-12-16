DELETE FROM print_jobs WHERE printer_id IN (SELECT id FROM printers WHERE transport = 'BLUETOOTH');
DELETE FROM printers WHERE transport = 'BLUETOOTH';
ALTER TABLE printers DROP CONSTRAINT printers_transport_fields;
DROP INDEX printers_owner_device_idx;
ALTER TABLE printers ALTER COLUMN host SET NOT NULL;
ALTER TABLE printers DROP COLUMN owner_device_id, DROP COLUMN transport;
