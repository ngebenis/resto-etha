-- Fase 7: printer ESC/POS (LAN) dan antrean pekerjaan cetak.
CREATE TABLE printers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id),
  name text NOT NULL,
  role text NOT NULL CHECK (role IN ('RECEIPT','KITCHEN')),
  station_id uuid REFERENCES kitchen_stations(id),          -- hanya untuk role KITCHEN
  host text NOT NULL,
  port integer NOT NULL DEFAULT 9100 CHECK (port BETWEEN 1 AND 65535),
  paper_width_mm integer NOT NULL DEFAULT 80 CHECK (paper_width_mm IN (58, 80)),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, name),
  CONSTRAINT printers_station_only_kitchen CHECK (station_id IS NULL OR role = 'KITCHEN')
);

CREATE TABLE print_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id),
  printer_id uuid NOT NULL REFERENCES printers(id),
  kind text NOT NULL CHECK (kind IN ('RECEIPT','KITCHEN','TEST')),
  order_id uuid REFERENCES orders(id),
  ticket_id uuid REFERENCES kitchen_tickets(id),
  payment_id uuid REFERENCES payments(id),
  content bytea NOT NULL,                                   -- byte ESC/POS (snapshot saat dibuat)
  preview text NOT NULL DEFAULT '',
  -- SENT = byte terkirim penuh ke printer. Printer ESC/POS tidak memberi konfirmasi kertas keluar.
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','PRINTING','SENT','FAILED')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  is_reprint boolean NOT NULL DEFAULT false,
  reprint_reason text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  CONSTRAINT print_jobs_reprint_reason CHECK (NOT is_reprint OR reprint_reason IS NOT NULL)
);
CREATE INDEX print_jobs_queue_idx ON print_jobs(status, next_attempt_at);
CREATE INDEX print_jobs_order_idx ON print_jobs(order_id, created_at);
-- Event realtime/replay tidak boleh mencetak dua kali pekerjaan otomatis yang sama.
CREATE UNIQUE INDEX print_jobs_auto_ticket_uq ON print_jobs(ticket_id, printer_id) WHERE ticket_id IS NOT NULL AND NOT is_reprint;
CREATE UNIQUE INDEX print_jobs_auto_payment_uq ON print_jobs(payment_id, printer_id) WHERE payment_id IS NOT NULL AND NOT is_reprint;

-- Izin baru; pemberian ke role dilakukan seed (idempotent).
INSERT INTO permissions(code) VALUES ('printer.manage'),('print.reprint') ON CONFLICT DO NOTHING;
