-- Printer Bluetooth: terpasang pada satu tablet kasir (perangkat pemilik). Hanya untuk struk.
-- Pekerjaan cetak tetap dibuat dan dicatat server; tablet pemilik mengambil (claim) lalu melaporkan hasilnya.
ALTER TABLE printers
  ADD COLUMN transport text NOT NULL DEFAULT 'LAN' CHECK (transport IN ('LAN','BLUETOOTH')),
  ADD COLUMN owner_device_id uuid REFERENCES devices(id);
ALTER TABLE printers ALTER COLUMN host DROP NOT NULL;
ALTER TABLE printers ADD CONSTRAINT printers_transport_fields CHECK (
  (transport = 'LAN' AND host IS NOT NULL AND owner_device_id IS NULL)
  OR (transport = 'BLUETOOTH' AND host IS NULL AND owner_device_id IS NOT NULL AND role = 'RECEIPT'));
CREATE INDEX printers_owner_device_idx ON printers(owner_device_id) WHERE owner_device_id IS NOT NULL;
